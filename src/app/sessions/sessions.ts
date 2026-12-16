/**
 * Sessions in the shell: every window hosts one session — its own link groups A/B/C, dock layout,
 * back/forward history (inside its reader panels), name and timestamps. Settings stay global.
 *
 * - Start: `beginSession` takes the session the window got from Rust (`window_start`), applies
 *   its link groups and puts the link sync on the session's channel.
 * - Saving: link groups are saved with the session shortly after they change (the layout is
 *   saved by `windows/workspace.ts`).
 * - Name: the first passage read and the first search name the session ("Johannes 1 – Logos")
 *   until the user renames it.
 * - Linking: `linkWith` joins another session's link channel (its groups take over and move
 *   together from then on), `unlink` returns to the own channel.
 * - New windows: clean session, duplicate, or a passage/search/word "in a new session".
 */
import { create } from 'zustand';
import { inTauri } from '../../ipc/api';
import { listenAll, SESSIONS_CHANGED, WINDOWS_CHANGED, sessionsApi, windowsApi, type PanelTransfer, type SessionSeed, type SessionStart, type SessionSummary } from '../../ipc/windows';
import { panelDef } from '../../panels/registry';
import { trackSave } from '../autosave';
import { translate } from '../i18n';
import { errorTextNow } from '../userData';
import { FIRST_PASSAGE } from '../firstRun';
import { LEGACY_LINKS_KEY, useLinks, useSettings, type Passage, type WordFocus } from '../store';
import { useUi } from '../ui';
import { getDockApi } from '../workspaceApi';
import type { StateSync } from '../windows/sync';
import { recordUi, setUndoSession } from '../undo';
import { autoName, channelOf, linksAt, nextParts, parseLinks, parseMeta, passageTitle, type LinksData, type NamePart, type SessionMeta } from './model';
import './texts';

const tr = (key: string, vars?: Record<string, string | number>) => translate(useSettings.getState().uiLang, key, vars);
const fail = (e: unknown) => useUi.getState().showNotice({ text: tr('session.failed', { error: errorTextNow(e) }), error: true });

export interface SessionState {
  /** Session id; `local` outside Tauri (browser preview). */
  id: string;
  name: string;
  renamed: boolean;
  created: number;
  lastUsed: number;
  /** Link channel joined (another session's id); null = independent. */
  linkedTo: string | null;
  meta: SessionMeta;
  /** Every session (open and archived), most recent first. */
  list: SessionSummary[];
}

export const useSession = create<SessionState>()(() => ({
  id: 'local',
  name: '',
  renamed: false,
  created: Date.now(),
  lastUsed: Date.now(),
  linkedTo: null,
  meta: { parts: [] },
  list: [],
}));

/** The link groups of this window as plain data. */
export function currentLinks(): LinksData {
  const { passage, word } = useLinks.getState();
  return { passage, word };
}

// --- Link channel -----------------------------------------------------------------------------

let linkSync: StateSync | null = null;
let wanted: { channel: string; adopt: boolean } | null = null;

/** The channel the links store should start on (before the session is known: nobody's). */
export function initialLinkChannel(label: string): string {
  return wanted?.channel ?? `pending:${label}`;
}

/** Called by the window sync once it runs; applies a channel chosen before. */
export function attachLinkSync(sync: StateSync | null): void {
  linkSync = sync;
  if (sync && wanted && sync.channel('links') !== wanted.channel) sync.setChannel('links', wanted.channel, wanted.adopt);
}

function setLinkChannel(channel: string, adopt: boolean): void {
  wanted = { channel, adopt };
  linkSync?.setChannel('links', channel, adopt);
}

// --- Start and saving -------------------------------------------------------------------------

let linksTimer: number | undefined;
let pendingLinks = false;
/** Link groups are being set from the saved session (not a step of the user). */
let restoring = false;

/** Saves the link groups now (also on unload). */
export function flushSession(): void {
  flushMeta();
  window.clearTimeout(linksTimer);
  if (!pendingLinks || !inTauri()) return;
  pendingLinks = false;
  void trackSave(sessionsApi.update({ links: currentLinks() })).catch(() => undefined);
}

function scheduleLinksSave(): void {
  pendingLinks = true;
  window.clearTimeout(linksTimer);
  linksTimer = window.setTimeout(flushSession, 500);
}

/** Link groups saved before sessions existed (local storage, shared by all windows). */
function legacyLinks(): LinksData | null {
  try {
    const raw = localStorage.getItem(LEGACY_LINKS_KEY);
    if (!raw) return null;
    localStorage.removeItem(LEGACY_LINKS_KEY);
    return parseLinks(JSON.parse(raw), { ...FIRST_PASSAGE });
  } catch {
    return null;
  }
}

/**
 * Takes over the session this window shows: link groups (the main window also takes those of
 * older versions), name, link channel. Call before the dock is restored, so panels open on the
 * session's passages.
 */
export function beginSession(start: SessionStart, label: string): void {
  let links = parseLinks(start.links, { ...FIRST_PASSAGE });
  if (!links && label === 'main') {
    links = legacyLinks();
    if (links) pendingLinks = true;
  }
  if (links) {
    restoring = true;
    try {
      useLinks.setState(links);
    } finally {
      restoring = false;
    }
  }
  useSession.setState({
    id: start.id,
    name: start.name,
    renamed: start.renamed,
    created: start.created,
    lastUsed: start.lastUsed,
    linkedTo: start.linkedTo,
    meta: parseMeta(start.meta),
  });
  // Undo in this window sees the steps of this session (and the global ones).
  setUndoSession(start.id);
  // Linked sessions find their group again; the peers' next change brings it in step.
  setLinkChannel(channelOf(start.id, start.linkedTo), false);
  if (pendingLinks) scheduleLinksSave();
}

/** Records a step that may name the session (until the user renames it). */
export function noteSessionEvent(event: NamePart): void {
  const s = useSession.getState();
  if (s.renamed) return;
  const parts = nextParts(s.meta.parts, event);
  const name = autoName(parts);
  if (name === s.name && parts.length === s.meta.parts.length) return;
  const meta = { ...s.meta, parts };
  useSession.setState({ name, meta });
  if (inTauri()) void sessionsApi.update({ name, meta }).catch(() => undefined);
}

let metaTimer: number | undefined;
let pendingMeta = false;

function flushMeta(): void {
  window.clearTimeout(metaTimer);
  if (!pendingMeta || !inTauri()) return;
  pendingMeta = false;
  void trackSave(sessionsApi.update({ meta: useSession.getState().meta })).catch(() => undefined);
}

/**
 * Sets the task checklist of this session (`src/app/tasks/`); null removes it. Saved with the
 * session shortly after (several ticks in a row are one write).
 */
export function setSessionTask(task: object | null): void {
  const meta: SessionMeta = { ...useSession.getState().meta };
  if (task) meta.task = task;
  else delete meta.task;
  useSession.setState({ meta });
  if (!inTauri()) return;
  pendingMeta = true;
  window.clearTimeout(metaTimer);
  metaTimer = window.setTimeout(flushMeta, 300);
}

/** A search was run in this window (search panel, one box). */
export function noteSessionSearch(query: string): void {
  const q = query.trim();
  if (q.length >= 2) noteSessionEvent({ kind: 'search', text: q });
}

export async function refreshSessions(): Promise<void> {
  if (!inTauri()) return;
  try {
    const list = await sessionsApi.list();
    const me = useSession.getState();
    const own = list.find((s) => s.id === me.id);
    // Renamed elsewhere (start page of another window): take the name over. The automatic title
    // is made here, so a list that is older than it never takes it back.
    const renamedElsewhere = own?.renamed && own.name !== me.name;
    useSession.setState(renamedElsewhere ? { list, name: own.name, renamed: true } : { list });
  } catch {
    // Keep the last list.
  }
}

/** Saving, naming and the session list while the window runs. Returns the cleanup. */
export function startSession(): () => void {
  const unsubLinks = useLinks.subscribe((s, prev) => {
    if (restoring) return;
    if (s.passage !== prev.passage || s.word !== prev.word) scheduleLinksSave();
    const a = s.passage.A;
    const b = prev.passage.A;
    if (a.book !== b.book || a.chapter !== b.chapter) noteSessionEvent({ kind: 'passage', text: passageTitle(a, useSettings.getState().uiLang) });
  });
  window.addEventListener('beforeunload', flushSession);
  const stops: Promise<() => void>[] = [];
  if (inTauri()) {
    void refreshSessions();
    stops.push(listenAll(SESSIONS_CHANGED, () => void refreshSessions()), listenAll(WINDOWS_CHANGED, () => void refreshSessions()));
  }
  return () => {
    unsubLinks();
    window.removeEventListener('beforeunload', flushSession);
    stops.forEach((p) => void p.then((u) => u()));
  };
}

// --- Actions ----------------------------------------------------------------------------------

/** Renames a session (empty = automatic title again); an undoable step. */
export function renameSession(id: string, name: string): void {
  const s = useSession.getState();
  const old = id === s.id ? s : s.list.find((x) => x.id === id);
  if (old && (old.renamed ? old.name : '') !== name.trim()) {
    recordUi({
      type: 'session.rename',
      labelKey: 'undo.session.rename',
      args: { name: name.trim() || old.name },
      scope: 'app',
      undo: { id, name: old.renamed ? old.name : '' },
      redo: { id, name: name.trim() },
    });
  }
  applyRename(id, name);
}

/** Renames without recording a step (undo/redo). */
export function applyRename(id: string, name: string): void {
  const s = useSession.getState();
  if (id === s.id) {
    const clean = name.trim();
    useSession.setState(clean ? { name: clean, renamed: true } : { renamed: false, name: autoName(s.meta.parts) });
  }
  if (inTauri()) void sessionsApi.rename(id, name).then(() => {
    // Back to the automatic title: store it again.
    if (id === s.id && !name.trim()) void sessionsApi.update({ name: autoName(s.meta.parts) });
  }).catch(fail);
}

/** Asks for a new name of this window's session (or another one). */
export function promptRename(id = useSession.getState().id, current = useSession.getState().name): void {
  useUi.getState().openPrompt({ title: tr('session.renameTitle'), value: current, onSubmit: (v) => renameSession(id, v) });
}

export function deleteSession(id: string): void {
  if (!inTauri()) return;
  void sessionsApi.remove(id).then(refreshSessions).catch(fail);
}

export function openSession(id: string): void {
  if (inTauri()) void sessionsApi.open(id).catch(fail);
}

/** A clean session in a new window (start page with the one box). */
export function newSessionWindow(): void {
  if (inTauri()) void windowsApi.open().catch(fail);
}

/** A copy of this session in a new window; independent from then on. */
export function duplicateSession(): void {
  const dock = getDockApi();
  if (!inTauri() || !dock) return;
  const s = useSession.getState();
  const seed: SessionSeed = {
    name: s.name ? `${s.name} (${tr('session.copy')})` : undefined,
    renamed: s.renamed,
    layout: dock.toJSON(),
    links: currentLinks(),
    meta: s.meta,
  };
  void windowsApi.open([], false, seed).catch(fail);
}

/** Joins the link groups of another session (by its channel); an undoable step. */
export function linkWith(channel: string): void {
  const s = useSession.getState();
  if (channel === s.id) return unlink();
  recordLink(s.linkedTo, channel);
  applyLink(channel);
}

/** Own link groups again (keeps the current passages); an undoable step. */
export function unlink(): void {
  recordLink(useSession.getState().linkedTo, null);
  applyLink(null);
}

/** Joins `channel` (null = own link groups) without recording a step (undo/redo). */
export function applyLink(channel: string | null): void {
  const s = useSession.getState();
  if (channel && channel !== s.id) {
    setLinkChannel(channel, true);
    useSession.setState({ linkedTo: channel });
    if (inTauri()) void sessionsApi.update({ linkedTo: channel }).catch(() => undefined);
    return;
  }
  setLinkChannel(s.id, false);
  useSession.setState({ linkedTo: null });
  if (inTauri()) void sessionsApi.update({ linkedTo: '' }).catch(() => undefined);
}

function recordLink(from: string | null, to: string | null): void {
  if (from === to) return;
  const name = to ? (useSession.getState().list.find((x) => x.id === to)?.name ?? '') : '';
  recordUi({ type: 'session.link', labelKey: to ? 'undo.session.link' : 'undo.session.unlink', args: { name }, scope: 'session', undo: { channel: from }, redo: { channel: to } });
}

// --- "Open … in new session" ----------------------------------------------------------------

export type NewSessionTarget =
  | { kind: 'passage'; passage: Passage; version?: string }
  | { kind: 'search'; query: string; version?: string }
  | { kind: 'word'; word: WordFocus; passage?: Passage };

function panel(component: string, params: Record<string, unknown>): PanelTransfer {
  const def = panelDef(component);
  return { id: `${component}-${Date.now()}`, component, title: def ? tr(def.titleKey) : component, params: { group: 'A', ...params } };
}

/** What a new session for a target starts with: panels and seed (pure apart from texts). */
export function newSessionPlan(target: NewSessionTarget, lang = useSettings.getState().uiLang): { panels: PanelTransfer[]; seed: SessionSeed } {
  switch (target.kind) {
    case 'passage': {
      const text = passageTitle(target.passage, lang);
      return {
        panels: [panel('reader', target.version ? { version: target.version } : {})],
        seed: { name: text, links: linksAt(target.passage), meta: { parts: [{ kind: 'passage', text }] } },
      };
    }
    case 'search': {
      const text = target.query.trim();
      return {
        panels: [panel('search', { query: text, tab: 'bible', ...(target.version ? { version: target.version } : {}) })],
        seed: { name: text, links: currentLinks(), meta: { parts: [{ kind: 'search', text }] } },
      };
    }
    case 'word': {
      const w = target.word;
      const text = `${w.testament === 'OT' ? 'H' : 'G'}${w.strong}`;
      const at = target.passage ?? useLinks.getState().passage.A;
      return {
        panels: [panel('lexicon', {}), panel('wordstudy', {})],
        seed: { name: text, links: linksAt(at, w), meta: { parts: [{ kind: 'word', text }] } },
      };
    }
  }
}

export function openInNewSession(target: NewSessionTarget): void {
  if (!inTauri()) return;
  const { panels, seed } = newSessionPlan(target);
  void windowsApi.open(panels, false, seed).catch(fail);
}
