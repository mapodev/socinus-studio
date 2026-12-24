/**
 * Test bridge of the release tests, stage `ui` (`scripts/release/ui-flows.mjs`, docs/RELEASE.md
 * "Release tests"). The flows run as scripts in this window through the QA hook of debug builds
 * (`src-tauri/src/qahook.rs`); with this bridge they reach the workspace the way the app's own
 * menus and palette do (open a panel, run an action, set the passage of a link group) and read
 * back what the window shows.
 *
 * Only in QA builds: `main.tsx` imports this module behind the compile-time constant `__SOZZINI_QA__`,
 * true only for SOZZINI_QA_BUILD=1 in a debug build (vite.config.ts; `npm run test:release ui` sets
 * it), so release bundles contain neither this module nor its `sozzini-qa` listener
 * (scripts/release/flows/qaBuild.test.mjs checks both builds). In a QA build it is loaded when a
 * page script dispatches the DOM event `sozzini-qa`; it calls the same functions the menus call, and
 * every IPC command keeps its own checks in Rust, the export guard included.
 */
import { listActions, runAction } from '../actions';
import { useLinks, useSettings, type LinkGroup, type Passage, type WordFocus } from '../store';
import { useUi } from '../ui';
import { getDockApi, openPanel } from '../workspaceApi';
import { PANELS, type PanelParams } from '../../panels/registry';
import { resetWordHover } from '../../panels/reader/hover';
import { escBlockers } from '../appearance/focusMode';
import { setHtmlMenus } from '../contextmenu/open';
import { nativeMenuQa, type NativeEntry } from '../contextmenu/native';
import { speechQa, silentVoices, type SpeechProbeEvent } from '../speech/wordHighlight';
import { ipcQa } from '../../ipc/invoke';

/** What `ipcWatch` saw since it was switched on (lengths only, never text). */
export interface QaIpcLog {
  reads: { t: number; section: number | null }[];
  quotes: { blockId: number | null; len: number; truncated: boolean }[];
  clips: { plain: number; html: number }[];
}

export interface QaPanel {
  id: string;
  kind: string;
  title: string;
  active: boolean;
  params: Record<string, unknown>;
}

/** Plain (JSON) copy of panel parameters: no functions, no cycles. */
function plain(params: unknown): Record<string, unknown> {
  try {
    return JSON.parse(JSON.stringify(params ?? {})) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function dock() {
  const d = getDockApi();
  if (!d) throw new Error('qa bridge: no workspace');
  return d;
}

export interface QaBridge {
  /** Ids of every registered panel kind (`src/panels/registry.tsx`). */
  panelKinds(): string[];
  /** Panels open in this window, in dock order. */
  panels(): QaPanel[];
  /** Opens a panel like the palette and menus do; returns the id of the panel that shows it. */
  open(kind: string, params?: PanelParams, opts?: { reuse?: boolean; position?: 'right' | 'below' | 'within' }): string | null;
  /** The root element of a panel's content. */
  element(id: string): HTMLElement | null;
  activate(id: string): void;
  close(id: string): void;
  /** Moves a panel into a floating group, as a layout or a drag can (the theme flow checks its colours). */
  float(id: string): void;
  /** Closes every panel of this window. */
  closeAll(): void;
  updateParams(id: string, params: PanelParams): void;
  passage(group?: LinkGroup): Passage;
  setPassage(group: LinkGroup, p: Passage): void;
  /** The word (Strong number) of a link group, as a click on a word in the reader sets it. */
  word(group?: LinkGroup): WordFocus | null;
  setWord(group: LinkGroup, w: WordFocus | null): void;
  /** Forgets the last hovered or clicked reader word (what Instant Details shows). */
  resetWordHover(): void;
  /** What Esc would close before it leaves focus mode (one word each: class, role or tag). */
  escBlockers(): string[];
  settings(): Record<string, unknown>;
  /** Ids of the registered actions (menus, palette, shortcuts). */
  actions(): string[];
  run(action: string): void;
  /** The notice line at the bottom of the window (text, error), or null. */
  notice(): { text: string; error: boolean } | null;
  clearNotice(): void;
  /** Presses the button of the notice line (e.g. "Open link"); false when it has none. */
  noticeAction(): boolean;
  palette(): { open: boolean; query: string };
  settingsTab(): string | null;
  /** Context menus as the HTML menu instead of the native one (a native menu would block the window). */
  htmlMenus(on: boolean): void;
  /**
   * Native context menus built for real (Tauri resources, actions) but not shown: `nativeMenu` reads
   * the last one, `nativeMenuPick` clicks an entry by its texts (submenus first) through the action
   * handed to Tauri. Throws when the entry is missing, disabled or has no action.
   */
  nativeMenus(on: boolean): void;
  nativeMenu(): QaMenuEntry[] | null;
  nativeMenuPick(path: string[]): void;
  /** Read aloud (AB8): boundary events, utterance ends and painted words since the last clear, with times in ms. */
  speechLog(clear?: boolean): (SpeechProbeEvent & { t: number })[];
  /** Utterance volume 0–1 for silent checks (null = the system's); voices heard without word boundaries. */
  speechVolume(v: number | null): void;
  speechSilentVoices(): string[];
  /**
   * Watches the app's IPC calls (`src/ipc/invoke.ts`): work section reads with their times, work
   * quotes and clipboard writes, by length only; a clipboard write is answered here and never reaches
   * the system pasteboard. Returns the live log (the same object until switched off); `false` stops.
   */
  ipcWatch(on: boolean): QaIpcLog | null;
}

export type QaMenuEntry = 'separator' | { text: string; enabled: boolean; checked?: boolean; action: boolean; items?: QaMenuEntry[] };

const plainEntries = (entries: NativeEntry[]): QaMenuEntry[] =>
  entries.map((e) => (e === 'separator' ? e : { text: e.text, enabled: e.enabled, ...(e.checked != null ? { checked: e.checked } : {}), action: e.action != null, ...(e.items ? { items: plainEntries(e.items) } : {}) }));

export function installQaBridge(): QaBridge {
  let lastNative: NativeEntry[] | null = null;
  let ipcLog: QaIpcLog | null = null;
  const speechLog: (SpeechProbeEvent & { t: number })[] = [];
  speechQa.probe = (e) => {
    speechLog.push({ ...e, t: Math.round(performance.now()) });
    if (speechLog.length > 2000) speechLog.shift();
  };
  const bridge: QaBridge = {
    panelKinds: () => PANELS.map((p) => p.id),
    panels: () => {
      const d = dock();
      const active = d.activePanel?.id;
      return d.panels.map((p) => ({ id: p.id, kind: p.api.component, title: p.title ?? '', active: p.id === active, params: plain(p.params) }));
    },
    open: (kind, params = {}, opts = {}) => {
      const d = dock();
      const before = new Set(d.panels.map((p) => p.id));
      openPanel(kind, params, opts);
      const added = d.panels.find((p) => !before.has(p.id) && p.api.component === kind);
      if (added) return added.id;
      return d.activePanel?.api.component === kind ? d.activePanel.id : (d.panels.find((p) => p.api.component === kind)?.id ?? null);
    },
    element: (id) => {
      const p = dock().getPanel(id) as unknown as { view?: { content?: { element?: HTMLElement } } } | undefined;
      return p?.view?.content?.element ?? null;
    },
    activate: (id) => dock().getPanel(id)?.api.setActive(),
    close: (id) => dock().getPanel(id)?.api.close(),
    float: (id) => {
      const p = dock().getPanel(id);
      if (p) dock().addFloatingGroup(p, { x: 160, y: 120, width: 460, height: 320 });
    },
    closeAll: () => {
      for (const p of [...dock().panels]) p.api.close();
    },
    updateParams: (id, params) => {
      const p = dock().getPanel(id);
      p?.api.updateParameters({ ...(p.params ?? {}), ...params });
    },
    passage: (group = 'A') => ({ ...useLinks.getState().passage[group] }),
    setPassage: (group, p) => useLinks.getState().setPassage(group, p),
    word: (group = 'A') => {
      const w = useLinks.getState().word[group];
      return w ? { ...w } : null;
    },
    setWord: (group, w) => useLinks.getState().setWord(group, w),
    resetWordHover: () => resetWordHover(),
    escBlockers: () => escBlockers(),
    settings: () => plain(useSettings.getState()),
    actions: () => listActions().map(([id]) => id),
    run: (action) => runAction(action),
    notice: () => {
      const n = useUi.getState().notice;
      return n ? { text: n.text, error: n.error === true } : null;
    },
    clearNotice: () => useUi.getState().showNotice(null),
    noticeAction: () => {
      const n = useUi.getState().notice;
      if (!n?.action) return false;
      n.action.run();
      return true;
    },
    palette: () => ({ ...useUi.getState().palette }),
    settingsTab: () => useUi.getState().settings,
    htmlMenus: (on) => setHtmlMenus(on),
    nativeMenus: (on) => {
      setHtmlMenus(false);
      lastNative = null;
      nativeMenuQa.capture = on
        ? (entries) => {
            lastNative = entries;
          }
        : null;
    },
    nativeMenu: () => (lastNative ? plainEntries(lastNative) : null),
    nativeMenuPick: (path) => {
      let list = lastNative;
      let hit: Exclude<NativeEntry, 'separator'> | undefined;
      for (const text of path) {
        // Native texts double "&" (mnemonics); flows name entries as the user reads them.
        hit = list?.find((e): e is Exclude<NativeEntry, 'separator'> => e !== 'separator' && e.text.replaceAll('&&', '&') === text);
        if (!hit) throw new Error(`qa bridge: no native menu entry "${path.join(' › ')}"`);
        list = hit.items ?? null;
      }
      if (!hit?.enabled) throw new Error(`qa bridge: native menu entry "${path.join(' › ')}" is disabled`);
      if (!hit.action) throw new Error(`qa bridge: native menu entry "${path.join(' › ')}" has no action`);
      hit.action();
    },
    speechLog: (clear = false) => {
      const out = speechLog.map((e) => ({ ...e }));
      if (clear) speechLog.length = 0;
      return out;
    },
    speechVolume: (v) => {
      speechQa.volume = v == null ? null : Math.min(1, Math.max(0, v));
    },
    speechSilentVoices: () => silentVoices(),
    ipcWatch: (on) => {
      if (!on) {
        ipcQa.wrap = null;
        ipcLog = null;
        return null;
      }
      if (ipcLog) return ipcLog;
      const log: QaIpcLog = { reads: [], quotes: [], clips: [] };
      ipcLog = log;
      ipcQa.wrap = <T,>(command: string, args: unknown, run: () => Promise<T>): Promise<T> => {
        const a = (args ?? {}) as { sectionId?: number | null; blockId?: number | null; content?: { plain?: string; html?: string } };
        if (command === 'get_work_section') log.reads.push({ t: performance.now(), section: a.sectionId ?? null });
        if (command === 'clipboard_write') {
          log.clips.push({ plain: a.content?.plain?.length ?? 0, html: a.content?.html?.length ?? 0 });
          return Promise.resolve(['text', 'html'] as T);
        }
        const r = run();
        if (command !== 'cite_work_quote') return r;
        return r.then((q) => {
          const quote = q as { text?: string; truncated?: boolean } | null;
          log.quotes.push({ blockId: a.blockId ?? null, len: quote?.text?.length ?? 0, truncated: quote?.truncated === true });
          return q;
        });
      };
      return log;
    },
  };
  (window as unknown as { __sozziniQa?: QaBridge }).__sozziniQa = bridge;
  return bridge;
}
