/**
 * Screenshot mode (development builds only, `npm run shots`): runs the script handed over by
 * `src-tauri/src/shots.rs` in the main window. Each step changes the app's state through its own
 * APIs (workspace, settings, link groups, IPC) or DOM events inside this page — never through
 * input of the operating system — then waits until the page has settled and asks Rust to
 * snapshot the window.
 */
import { translate, type UiLang } from '../i18n';
import { useLinks, useSettings, type LinkGroup } from '../store';
import { getDockApi } from '../workspaceApi';
import { panelDef } from '../../panels/registry';
import { runAction } from '../actions';
import { setHtmlMenus } from '../contextmenu/open';
import * as ipc from '../../ipc/api';
import { modulesApi } from '../../ipc/modules';
import { bookmarksApi } from '../../ipc/bookmarks';
import { searchesApi } from '../../ipc/searches';
import { highlightsApi } from '../../ipc/highlights';
import { booksApi } from '../../ipc/books';
import * as bookbuilder from '../../ipc/bookbuilder';
import { logApi } from '../../ipc/log';
import { currentLabel } from '../../ipc/windows';
import { PLATFORM } from '../platform';
import { shotsCapture, shotsLog, shotsQuick, shotsQuit, shotsScript } from '../../ipc/shots';
import { parseScript, pickEntry, resolveVars, selectShots, stepKind, type PanelSpec, type Shot, type Step } from './script';
import type { ThemeMode } from '../../theme/theme';
import './shots.css';

const sleep = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));

/** IPC calls still running (the page has not settled while any is open). */
let pending = 0;
/** Names of the IPC calls still running (logged when a page does not settle). */
const running = new Map<string, number>();
const begin = (cmd: string) => running.set(cmd, (running.get(cmd) ?? 0) + 1);
const end = (cmd: string) => {
  const n = (running.get(cmd) ?? 1) - 1;
  if (n > 0) running.set(cmd, n);
  else running.delete(cmd);
};

/** Counts running IPC calls; false if the Tauri bridge cannot be wrapped (then DOM quiet only). */
function trackInvokes(): boolean {
  const internals = (window as unknown as { __TAURI_INTERNALS__?: { invoke: (...a: unknown[]) => Promise<unknown> } }).__TAURI_INTERNALS__;
  if (!internals) return false;
  const original = internals.invoke.bind(internals);
  const wrapped = (...args: unknown[]) => {
    const cmd = String(args[0]);
    pending += 1;
    begin(cmd);
    return original(...args).finally(() => {
      pending -= 1;
      end(cmd);
    });
  };
  try {
    Object.defineProperty(internals, 'invoke', { value: wrapped, configurable: true, writable: true });
    if (internals.invoke === wrapped) return true;
  } catch {
    /* frozen bridge: count its requests instead */
  }
  // The bridge posts every call as a request to the IPC protocol (`ipc://` / `http://ipc.localhost`).
  const fetchOriginal = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!/^(ipc:|http:\/\/ipc\.localhost)/.test(url)) return fetchOriginal(input, init);
    const cmd = url.replace(/^(ipc:\/\/localhost|http:\/\/ipc\.localhost)\//, '');
    pending += 1;
    begin(cmd);
    return fetchOriginal(input, init).finally(() => {
      pending -= 1;
      end(cmd);
    });
  };
  return false;
}

/** One frame, or 100 ms if frames do not come (a covered window). */
const frame = () => Promise.race([new Promise<void>((r) => requestAnimationFrame(() => r())), sleep(100)]);

/** Waits until no IPC call runs, nothing is busy and the DOM has been quiet for `quietMs`. */
async function settle(maxMs = 15000, quietMs = 700): Promise<boolean> {
  await Promise.race([document.fonts.ready, sleep(3000)]);
  const start = performance.now();
  let last = performance.now();
  const observer = new MutationObserver(() => {
    last = performance.now();
  });
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  try {
    while (performance.now() - start < maxMs) {
      await sleep(100);
      if (pending > 0 || document.querySelector('[aria-busy="true"], .panel-loading')) {
        last = performance.now();
        continue;
      }
      if (performance.now() - last >= quietMs) return true;
    }
    return false;
  } finally {
    observer.disconnect();
    await frame();
    await frame();
  }
}

function find(selector: string, text?: string, nth = 0): HTMLElement {
  const all = [...document.querySelectorAll<HTMLElement>(selector)].filter((el) => !text || (el.textContent ?? '').includes(text));
  const el = all[nth];
  if (!el) throw new Error(`no element ${selector}${text ? ` with "${text}"` : ''}`);
  return el;
}

async function waitFor(selector: string, text?: string, timeout = 15000): Promise<HTMLElement> {
  const start = performance.now();
  for (;;) {
    try {
      return find(selector, text);
    } catch (e) {
      if (performance.now() - start > timeout) throw e;
      await sleep(100);
    }
  }
}

function setValue(el: HTMLElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function buildLayout(specs: PanelSpec[], maximize?: number): void {
  const dock = getDockApi();
  if (!dock) throw new Error('no workspace');
  dock.clear();
  const lang = useSettings.getState().uiLang;
  const ids = specs.map((_, i) => `shot-${Date.now()}-${i}`);
  specs.forEach((spec, i) => {
    const def = panelDef(spec.kind);
    if (!def) throw new Error(`unknown panel ${spec.kind}`);
    const ref = spec.ref ?? i - 1;
    dock.addPanel({
      id: ids[i]!,
      component: spec.kind,
      title: translate(lang, def.titleKey),
      params: { group: def.linkable ? 'A' : null, ...(spec.params ?? {}) },
      position: i > 0 ? { referencePanel: ids[ref]!, direction: spec.dir ?? 'right' } : undefined,
    });
  });
  specs.forEach((spec, i) => {
    const panel = dock.getPanel(ids[i]!);
    if (!panel) return;
    if (spec.width != null || spec.height != null) {
      panel.group.api.setSize({ ...(spec.width != null ? { width: spec.width } : {}), ...(spec.height != null ? { height: spec.height } : {}) });
    }
  });
  specs.forEach((spec, i) => {
    if (spec.active) dock.getPanel(ids[i]!)?.api.setActive();
  });
  if (maximize != null) dock.getPanel(ids[maximize]!)?.api.maximize();
}

/** Panel stores a script may change (loaded on demand, like their panels). */
const STORES: Record<string, () => Promise<unknown>> = {
  slides: () => import('../../panels/slides/store').then((m) => m.useSlides),
  rail: () => import('../../panels/context/railStore').then((m) => m.useRail),
  ui: () => import('../ui').then((m) => m.useUi),
  // The one-time report hint (V031 P2): `{ store: 'reportHint', state: { pending: true }, fn: 'focus' }`
  // also tells it the window has the focus, which shot windows never get.
  reportHint: () =>
    import('../log/hintState').then(({ useReportHint }) => ({
      getState: () => ({ ...useReportHint.getState(), focus: () => window.dispatchEvent(new Event('focus')) }),
      setState: useReportHint.setState,
    })),
};

function ipcFunction(path: string): (...args: unknown[]) => Promise<unknown> {
  // `modulesApi` lives outside api.ts; scripts import demo modules with it (`modulesApi.stage`).
  // Like every `call`, only reachable in development builds run with `SOZZINI_SHOTS` (main.tsx
  // loads this module under `import.meta.env.DEV`; release bundles do not contain it).
  let target: unknown = { ...ipc, modulesApi, bookmarksApi, searchesApi, highlightsApi, booksApi, logApi, ...bookbuilder };
  for (const key of path.split('.')) {
    target = target != null && typeof target === 'object' ? (target as Record<string, unknown>)[key] : undefined;
  }
  if (typeof target !== 'function') throw new Error(`no IPC function ${path}`);
  return target as (...args: unknown[]) => Promise<unknown>;
}

async function runStep(raw: Step, vars: Record<string, unknown>): Promise<void> {
  const step = resolveVars(raw, vars) as Step;
  const settings = useSettings.getState();
  if ('theme' in step) settings.setThemeMode(step.theme as ThemeMode);
  else if ('lang' in step) settings.setUiLang(step.lang as UiLang);
  else if ('settings' in step) useSettings.setState(step.settings);
  else if ('layout' in step) buildLayout(step.layout, step.maximize);
  else if ('passage' in step) {
    const { group = 'A', ...p } = step.passage;
    useLinks.getState().setPassage(group as LinkGroup, p);
  } else if ('word' in step) {
    const { group = 'A', ...w } = step.word;
    useLinks.getState().setWord(group as LinkGroup, w);
  } else if ('call' in step) {
    const result = await ipcFunction(step.call)(...(step.args ?? []));
    if (step.as) vars[step.as] = step.pick ? pickEntry(result, step.pick) : result;
  } else if ('store' in step) {
    const store = (await STORES[step.store]?.()) as { getState: () => Record<string, unknown>; setState: (s: Record<string, unknown>) => void } | undefined;
    if (!store) throw new Error(`unknown store ${step.store}`);
    if (step.state) store.setState(step.state);
    if (step.fn) {
      const fn = store.getState()[step.fn];
      if (typeof fn !== 'function') throw new Error(`no ${step.fn} in store ${step.store}`);
      await (fn as (...a: unknown[]) => unknown)(...(step.args ?? []));
    }
  } else if ('action' in step) runAction(step.action);
  else if ('click' in step) find(step.click, step.text, step.nth).click();
  else if ('hover' in step) find(step.hover, step.text, step.nth).dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
  else if ('input' in step) setValue(find(step.input, undefined, step.nth), step.value);
  else if ('key' in step) find(step.on).dispatchEvent(new KeyboardEvent('keydown', { key: step.key, bubbles: true, cancelable: true }));
  else if ('scroll' in step) find(step.scroll, step.text, step.nth).scrollIntoView({ block: step.block ?? 'start' });
  else if ('scrollTop' in step) find(step.scrollTop).scrollTop = step.to;
  else if ('wait' in step) await waitFor(step.wait, step.text, step.timeout);
  else if ('sleep' in step) await sleep(step.sleep);
  else if ('quick' in step) await shotsQuick(step.quick);
  else if ('capture' in step) await capture(step.capture, step.window ?? 'main', step.crop);
  else if ('text' in step) {
    const els = [...document.querySelectorAll<HTMLElement>(step.text)];
    const text = els.map((el) => el.innerText.replace(/\n{2,}/g, '\n').slice(0, step.max ?? 1500)).join('\n---\n');
    await shotsLog(`text ${step.text} (${els.length}): ${text}`);
  } else if ('fire' in step) {
    if (step.soft && !document.querySelector(step.fire)) return;
    const el = find(step.fire, step.has, step.nth);
    const r = el.getBoundingClientRect();
    const init = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: step.type === 'contextmenu' ? 2 : 0 };
    el.dispatchEvent(step.type.startsWith('key') ? new KeyboardEvent(step.type, { bubbles: true, cancelable: true, key: step.k ?? '' }) : new MouseEvent(step.type, init));
  } else if ('expect' in step) await waitFor(step.expect, step.has, step.timeout ?? 4000);
  else throw new Error(`unknown step ${stepKind(step)}`);
  // Settle after every state change (captures settle before they snap).
  if (!('capture' in step) && !('sleep' in step) && !('wait' in step)) await settle();
}

/** Blank or black images (a window WebKit did not paint) are retried after a forced repaint. */
const MIN_SPREAD = 4;

async function capture(name: string, label: string, crop?: string): Promise<void> {
  if (label === 'main' && !(await settle())) {
    const busy = document.querySelector('[aria-busy="true"], .panel-loading');
    const why = [running.size ? `IPC ${[...running.keys()].join(', ')}` : '', busy ? `busy ${busy.className}` : ''].filter(Boolean).join('; ') || 'DOM kept changing';
    void shotsLog(`${name}: page did not settle (${why}), capturing anyway`);
  }
  let rect: [number, number, number, number] | null = null;
  if (crop) {
    const r = find(crop).getBoundingClientRect();
    rect = [r.left, r.top, r.width, r.height];
  }
  for (let attempt = 1; attempt <= 3; attempt++) {
    const shot = await shotsCapture(label, name, rect, window.innerWidth);
    if (shot.spread < 0 || shot.spread >= MIN_SPREAD) {
      await shotsLog(`${name}: ${shot.width}×${shot.height}, spread ${shot.spread.toFixed(1)}`);
      return;
    }
    await shotsLog(`${name}: blank (spread ${shot.spread.toFixed(1)}), repainting (attempt ${attempt})`);
    document.body.style.transform = 'translateZ(0)';
    await frame();
    document.body.style.transform = '';
    await sleep(800);
  }
  throw new Error(`${name}: still blank after 3 attempts`);
}

async function runShot(shot: Shot, vars: Record<string, unknown>): Promise<void> {
  for (const step of shot.steps) {
    const t0 = performance.now();
    await runStep(step, vars);
    // Audit aid: a step that kept the page busy noticeably longer than the settle quiet time.
    const ms = performance.now() - t0 - 700;
    if (ms > 1000 && !('sleep' in step) && !('capture' in step)) await shotsLog(`slow ${Math.round(ms)} ms: ${JSON.stringify(step).slice(0, 120)}`);
  }
}

/** Audit aid: page errors and console errors/warnings go to the shots log. */
function trackErrors(): void {
  const log = (kind: string, args: unknown[]) =>
    void shotsLog(`! ${kind}: ${args.map((a) => (a instanceof Error ? `${a.message}\n${a.stack ?? ''}` : typeof a === 'string' ? a : JSON.stringify(a))).join(' ').slice(0, 600)}`).catch(() => {});
  for (const level of ['error', 'warn'] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      original(...args);
      log(`console.${level}`, args);
    };
  }
  window.addEventListener('error', (e) => log('error', [e.error ?? e.message]));
  window.addEventListener('unhandledrejection', (e) => log('unhandledrejection', [e.reason]));
}

/** Starts the mode if Rust handed over a script; otherwise does nothing. */
export async function startShots(): Promise<void> {
  const raw = await shotsScript().catch(() => null);
  if (raw == null) return;
  document.documentElement.classList.add('shots');
  // No report hint in screenshots unless a script asks for one (`store: reportHint`).
  void import('../log/hintState').then((m) => m.useReportHint.setState({ muted: true }));
  // Native menus are not part of a window snapshot (and would wait for input): use the HTML menu.
  setHtmlMenus(true);
  // Other workspace windows only get the window buttons; the main window runs the script.
  if (currentLabel() !== 'main') return;
  const failures: string[] = [];
  trackErrors();
  try {
    const tracked = trackInvokes();
    await shotsLog(tracked ? 'IPC calls tracked' : 'IPC calls tracked through fetch');
    const script = parseScript(raw);
    // Another window chrome: the page reads `?platform=` once when it loads, so load it again with it.
    if (script.platform && script.platform !== PLATFORM) {
      await shotsLog(`reloading with ?platform=${script.platform}`);
      location.replace(`${location.pathname}?platform=${script.platform}`);
      return;
    }
    const only = (raw as { only?: string }).only;
    // The workspace restores itself first (fresh profile: the study layout).
    await shotsLog(`page ${document.visibilityState}, waiting for the workspace`);
    for (let i = 0; i < 100 && !getDockApi()?.panels.length; i++) await sleep(100);
    const settled = await settle();
    await shotsLog(`workspace ${settled ? 'settled' : 'not settled'} (${getDockApi()?.panels.length ?? 0} panels)`);
    const vars: Record<string, unknown> = {};
    for (const step of script.setup ?? []) await runStep(step, vars);
    const shots = selectShots(script.shots, only);
    for (const shot of shots) {
      await shotsLog(`→ ${shot.name}`);
      try {
        await runShot(shot, vars);
      } catch (e) {
        failures.push(shot.name);
        await shotsLog(`✗ ${shot.name}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    await shotsLog(`done: ${shots.length - failures.length}/${shots.length} shots${failures.length ? `, failed: ${failures.join(', ')}` : ''}`);
  } catch (e) {
    failures.push('script');
    await shotsLog(`✗ ${e instanceof Error ? e.message : String(e)}`);
  }
  await shotsQuit(failures.length ? 1 : 0);
}
