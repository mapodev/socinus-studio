// @vitest-environment happy-dom
/**
 * Release guard: no panel keeps a one-shot request in the parameters the workspace saves.
 *
 * Panel parameters are saved with the layout (`sozzini.layout.current`), in session files and by
 * the sync, and handed back to the panel at every start. 0.3.1 kept the shelf's requests there
 * (`drop` = absolute paths of dropped files, `add` = open the file dialog, `paste` = book from the
 * clipboard): every start imported old drops again, opened the dialog by itself and turned the
 * clipboard into a book (ADR 0009). Two layers:
 *
 * 1. a scan of every `openPanel(…)` / `updateParameters(…)` call with an object literal, so a new
 *    panel that hands over a request, a nonce or a file path through its parameters fails here
 *    unless it is listed below with a reason;
 * 2. the real workspace (dockview) with the real shelf: a 0.3.1 session is restored, files are
 *    dropped and "Add file …" is chosen from the menu, and the layout as it would be saved holds
 *    no absolute path and no one-shot key, and nothing runs again after a restart.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { act, cleanup, render } from '@testing-library/react';
import { DockviewReact, type DockviewApi, type SerializedDockview } from 'dockview-react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { timingScale } from '../testing/budget';

// ---------------------------------------------------------------------------------------------
// 1. Static scan of the call sites

const SRC = join(process.cwd(), 'src');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

interface ParamEntry {
  where: string;
  fn: 'openPanel' | 'updateParameters';
  /** Panel kind of an `openPanel('<kind>', …)` call, else null. */
  kind: string | null;
  key: string;
  value: string;
}

/** Index after the bracket that closes the one at `open` (strings, templates and comments skipped). */
function closing(src: string, open: number): number {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i]!;
    if (c === '"' || c === "'" || c === '`') {
      for (i++; i < src.length && src[i] !== c; i++) if (src[i] === '\\') i++;
    } else if (c === '/' && src[i + 1] === '/') {
      i = src.indexOf('\n', i);
      if (i < 0) return src.length;
    } else if (c === '(' || c === '{' || c === '[') depth++;
    else if (c === ')' || c === '}' || c === ']') {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return src.length;
}

/** Splits `s` at commas outside brackets and strings. */
function topLevel(s: string): string[] {
  const parts: string[] = [];
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === '(' || c === '{' || c === '[' || c === '"' || c === "'" || c === '`') {
      i = c === '"' || c === "'" || c === '`' ? closingQuote(s, i) : closing(s, i) - 1;
    } else if (c === ',') {
      parts.push(s.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(s.slice(start));
  return parts.map((p) => p.trim()).filter(Boolean);
}

function closingQuote(s: string, i: number): number {
  const q = s[i];
  for (i++; i < s.length && s[i] !== q; i++) if (s[i] === '\\') i++;
  return i;
}

/** Keys and values of an object literal (`{ a, b: x }`); spreads are left out. */
function objectEntries(literal: string): { key: string; value: string }[] {
  return topLevel(literal.slice(1, -1))
    .filter((p) => !p.startsWith('...'))
    .map((p) => {
      const m = /^['"]?([A-Za-z_$][\w$]*)['"]?\s*(?::\s*([\s\S]*))?$/.exec(p);
      return m ? { key: m[1]!, value: (m[2] ?? m[1]!).trim() } : null;
    })
    .filter((e): e is { key: string; value: string } => e !== null);
}

/**
 * The object literals an argument expression can evaluate to: `{ … }` itself, or the branches of
 * `c ? { … } : { … }` / `x ?? { … }` — not literals passed into a call (`f({ … })`).
 */
function literals(expr: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < expr.length; i++) {
    const c = expr[i]!;
    if (c === '"' || c === "'" || c === '`') i = closingQuote(expr, i);
    else if (c === '(' || c === '[') i = closing(expr, i) - 1;
    else if (c === '{') {
      const end = closing(expr, i);
      out.push(expr.slice(i, end));
      i = end - 1;
    }
  }
  return out;
}

/** Every key an `openPanel` (2nd argument) or `updateParameters` (1st argument) call passes as a literal. */
function paramEntries(src: string, file: string): ParamEntry[] {
  const out: ParamEntry[] = [];
  for (const m of src.matchAll(/\b(openPanel|updateParameters)\(/g)) {
    const fn = m[1] as ParamEntry['fn'];
    const open = m.index! + m[0].length - 1;
    const args = topLevel(src.slice(open + 1, closing(src, open) - 1));
    if (fn === 'openPanel' && /^function\b|^kind: string/.test(args[0] ?? '')) continue;
    const arg = fn === 'openPanel' ? args[1] : args[0];
    if (!arg) continue;
    const kind = fn === 'openPanel' ? (/^'([\w-]+)'$/.exec(args[0] ?? '')?.[1] ?? null) : null;
    const where = `${file}:${src.slice(0, m.index).split('\n').length}`;
    for (const literal of literals(arg)) for (const e of objectEntries(literal)) out.push({ where, fn, kind, ...e });
  }
  return out;
}

/** Keys that name a request to do something once (import, open a dialog, read the clipboard …). */
const ONE_SHOT_KEY = /^(drop|drops|dropped|add|paste|pick|picked|import|imports|file|files|paths|upload|clipboard|request|requests)$/i;
/** Keys that hold a file system path. */
const PATH_KEY = /^(path|filePath|folder|dir|directory)$|(Path|File|Folder|Dir)$/;
/** A value that changes on every call: a trigger that makes a panel act again. */
const NONCE_VALUE = /^(Date\.now\(\)|performance\.now\(\)|Math\.random\(\)|crypto\.randomUUID\(\)|\+?new Date\(\))$/;

/**
 * Triggers that may stay in saved parameters, because running them again only shows the same
 * place again (no file read, no dialog, no clipboard, nothing written).
 */
const ALLOWED_NONCES: Record<string, string> = {
  nav: 'navigation nonce: shows the given work / book / entity / document / search again; showing the same place twice is harmless',
  grammarAt: 'switches the search panel to its grammar tab; showing the tab again is harmless',
  report: 'the palette\'s "report G26": shows the word study\'s report view of the panel\'s word (read-only, nothing exported); the panel clears it once handled and ignores a stale one',
};

/** Files that clear a parameter after use (`{ x: undefined }`), with the reason it is safe. */
const CLEARS_PARAMS: Record<string, string> = {
  'panels/mybooks/MyBooksPanel.tsx': 'removes the drop/add/paste/nav keys saved by 0.3.x; it never reads them (ADR 0009)',
  'panels/search/saved/SavedSearches.tsx': '`savedRun` only runs a saved search again (no file, dialog or clipboard); cleared so it does not overwrite later input',
};

/** File paths kept in parameters, with the reason. */
const PATH_PARAMS: Record<string, string> = {
  'panels/refaudit/RefAuditPanel.tsx#path':
    'the reference auditor reopens the manuscript it showed; after a restart Rust no longer has it approved, so the panel offers "choose again" ([audit:pick]) — no dialog opens by itself. Still a user path in the saved session (reported with the release tests).',
};

const relFile = (where: string) => where.replace(/:\d+$/, '');

function scan(): ParamEntry[] {
  return sources(SRC).flatMap((f) => paramEntries(readFileSync(f, 'utf8'), relative(SRC, f).split('\\').join('/')));
}

describe('panel parameters at every call site (static scan)', () => {
  const entries = scan();

  it('finds the call sites (the scan is not silently empty)', () => {
    expect(entries.filter((e) => e.fn === 'openPanel').length).toBeGreaterThan(100);
    expect(entries.filter((e) => e.fn === 'updateParameters').length).toBeGreaterThan(30);
    expect(entries).toContainEqual(expect.objectContaining({ fn: 'openPanel', kind: 'work', key: 'workId' }));
  });

  it('no panel is handed a one-shot request (drop, add, paste, files …) as a parameter', () => {
    const found = entries.filter((e) => ONE_SHOT_KEY.test(e.key) && !(e.value === 'undefined' && relFile(e.where) in CLEARS_PARAMS));
    expect(found.map((e) => `${e.where} ${e.key}: ${e.value}`)).toEqual([]);
  });

  it('no parameter is a trigger nonce other than the harmless navigation ones', () => {
    const found = entries.filter((e) => NONCE_VALUE.test(e.value) && !(e.key in ALLOWED_NONCES));
    expect(found.map((e) => `${e.where} ${e.key}: ${e.value}`)).toEqual([]);
  });

  it('no panel consumes a parameter and clears it afterwards unless listed with a reason', () => {
    const found = entries.filter((e) => e.value === 'undefined' && !(relFile(e.where) in CLEARS_PARAMS));
    expect(found.map((e) => `${e.where} ${e.key}`)).toEqual([]);
  });

  it('no file path is kept in panel parameters unless listed with a reason', () => {
    const found = entries.filter((e) => PATH_KEY.test(e.key) && !(`${relFile(e.where)}#${e.key}` in PATH_PARAMS));
    expect(found.map((e) => `${e.where} ${e.key}: ${e.value}`)).toEqual([]);
  });

  it('every exception is still needed (no stale entries)', () => {
    const nonceKeys = new Set(entries.filter((e) => NONCE_VALUE.test(e.value)).map((e) => e.key));
    const clearing = new Set(entries.filter((e) => e.value === 'undefined').map((e) => relFile(e.where)));
    const paths = new Set(entries.filter((e) => PATH_KEY.test(e.key)).map((e) => `${relFile(e.where)}#${e.key}`));
    expect(Object.keys(ALLOWED_NONCES).filter((k) => !nonceKeys.has(k))).toEqual([]);
    expect(Object.keys(CLEARS_PARAMS).filter((f) => !clearing.has(f))).toEqual([]);
    expect(Object.keys(PATH_PARAMS).filter((p) => !paths.has(p))).toEqual([]);
  });

  it('the scan flags the call sites of 0.3.1 that broke the import', () => {
    // Verbatim from v0.3.1: src/panels/modules/ModuleDrop.tsx:43 and src/app/menu/menuActions.ts:203/204.
    const v031 = [
      "if (books.length > 0) openPanel('mybooks', { drop: books, nav: Date.now() }, { reuse: true });",
      "menuAction('new-book', () => openPanel('mybooks', { add: Date.now() }, { reuse: true }), { item: 'import-book' });",
      "menuAction('book-from-clipboard', () => openPanel('mybooks', { paste: Date.now() }, { reuse: true }), { item: 'import-book-clip' });",
    ].join('\n');
    const e = paramEntries(v031, 'v031.ts');
    expect(e.filter((x) => ONE_SHOT_KEY.test(x.key)).map((x) => x.key)).toEqual(['drop', 'add', 'paste']);
    expect(e.filter((x) => NONCE_VALUE.test(x.value) && !(x.key in ALLOWED_NONCES)).map((x) => x.key)).toEqual(['add', 'paste']);
    expect(e.every((x) => x.kind === 'mybooks')).toBe(true);
  });

  it('the scan reads both branches of a conditional parameter object', () => {
    const e = paramEntries("openPanel('mybooks', r.kind === 'files' ? { drop: r.paths } : { add: Date.now() }, { reuse: true });", 'x.ts');
    expect(e.map((x) => x.key)).toEqual(['drop', 'add']);
  });

  it('the scan reads shorthand keys, nested values and clears', () => {
    const e = paramEntries("p.api.updateParameters({ ...p.params, savedRun: undefined, version, grammar: f({ a: 1, b }), path: x ?? '' });", 'x.ts');
    expect(e.map((x) => [x.key, x.value])).toEqual([
      ['savedRun', 'undefined'],
      ['version', 'version'],
      ['grammar', 'f({ a: 1, b })'],
      ['path', "x ?? ''"],
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// 2. The real workspace with the real shelf (only the Tauri boundary is replaced)

type Handler = (args: Record<string, unknown> | undefined) => unknown;
const ipc = vi.hoisted(() => ({
  handlers: {} as Record<string, Handler>,
  invoke: vi.fn(),
  /** The web view's drag-and-drop listener (`getCurrentWebview().onDragDropEvent`). */
  dropListener: null as null | ((e: { payload: { type: string; paths?: string[] } }) => void),
}));
vi.mock('@tauri-apps/api/core', async (orig) => ({
  ...(await orig<typeof import('@tauri-apps/api/core')>()),
  invoke: ipc.invoke,
}));
vi.mock('@tauri-apps/api/event', async (orig) => ({
  ...(await orig<typeof import('@tauri-apps/api/event')>()),
  listen: vi.fn(async () => () => undefined),
}));
vi.mock('@tauri-apps/api/webview', async (orig) => ({
  ...(await orig<typeof import('@tauri-apps/api/webview')>()),
  getCurrentWebview: () => ({
    onDragDropEvent: async (cb: NonNullable<typeof ipc.dropListener>) => {
      ipc.dropListener = cb;
      return () => {
        if (ipc.dropListener === cb) ipc.dropListener = null;
      };
    },
  }),
}));

const ONE_SHOT_COMMANDS = ['books_create', 'books_pick', 'books_pick_many', 'books_from_clipboard'];
const LEGACY_KEYS = ['drop', 'add', 'paste', 'nav'];
const DROPPED = '/Users/t/ARTIEKLN UND BÜCHER/Trinität/NT Die Formen des Gestzes.docx'.normalize('NFD');

/** A 0.3.1 layout as `saveCurrent` wrote it: one shelf with a saved drop, dialog and paste request. */
const LEGACY_LAYOUT = {
  grid: {
    root: { type: 'branch', data: [{ type: 'leaf', data: { views: ['mybooks-1'], activeView: 'mybooks-1', id: '1' }, size: 800 }], size: 600 },
    width: 800,
    height: 600,
    orientation: 'HORIZONTAL',
  },
  panels: {
    'mybooks-1': {
      id: 'mybooks-1',
      contentComponent: 'mybooks',
      title: 'Eigene Bücher',
      params: { group: null, drop: [DROPPED], nav: 1765400000000, add: 1765400000001, paste: 1765400000002 },
    },
  },
  activeGroup: '1',
};

/** Absolute file system paths anywhere in a value (POSIX, Windows drive, UNC, file URL). */
function absolutePaths(v: unknown): string[] {
  if (typeof v === 'string') return /^(\/[^/\s][^/]*\/|[A-Za-z]:[\\/]|\\\\|file:\/\/)/.test(v) ? [v] : [];
  if (Array.isArray(v)) return v.flatMap(absolutePaths);
  if (v && typeof v === 'object') return Object.values(v).flatMap(absolutePaths);
  return [];
}

/** Keys of one-shot requests in the saved parameters of any panel. */
function oneShotKeys(layout: SerializedDockview): string[] {
  return Object.values(layout.panels).flatMap((p) =>
    Object.keys(p.params ?? {})
      .filter((k) => ONE_SHOT_KEY.test(k) || (p.contentComponent === 'mybooks' && LEGACY_KEYS.includes(k)))
      .map((k) => `${p.contentComponent}.${k}`),
  );
}

let modules: Awaited<ReturnType<typeof load>>;
async function load() {
  Object.assign(window, { __TAURI_INTERNALS__: {} });
  const [{ setDockApi }, layouts, { useSettings }, { MyBooksPanel }, { ModuleDrop }, { claimDrops }, { runAction }, { installMenuActions }, { useShelfRequests }] = await Promise.all([
    import('./workspaceApi'),
    import('./layouts'),
    import('./store'),
    import('../panels/mybooks/MyBooksPanel'),
    import('../panels/modules/ModuleDrop'),
    import('./dropClaims'),
    import('./actions'),
    import('./menu/menuActions'),
    import('../panels/mybooks/requests'),
  ]);
  return { setDockApi, layouts, useSettings, MyBooksPanel, ModuleDrop, claimDrops, runAction, installMenuActions, useShelfRequests };
}

beforeAll(async () => {
  modules = await load();
  modules.installMenuActions();
}, 30_000 * timingScale());

const callsOf = (cmd: string) => ipc.invoke.mock.calls.filter(([c]) => c === cmd).map(([, a]) => a as Record<string, unknown>);
const oneShotCalls = () => ipc.invoke.mock.calls.filter(([c]) => ONE_SHOT_COMMANDS.includes(c as string)).map(([c]) => c);

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
  }
}

/** Starts a workspace window like `App` does: dockview with the panels, its api set for `openPanel`. */
async function startWindow(): Promise<DockviewApi> {
  let api: DockviewApi | null = null;
  const Book = () => <div>book</div>;
  const { MyBooksPanel, ModuleDrop, setDockApi } = modules;
  render(
    <div style={{ width: 800, height: 600 }}>
      <ModuleDrop />
      <DockviewReact
        components={{ mybooks: MyBooksPanel, book: Book }}
        onReady={(e) => {
          api = e.api;
          setDockApi(e.api);
        }}
      />
    </div>,
  );
  await settle();
  if (!api) throw new Error('dockview did not start');
  return api;
}

/** What `saveCurrent` writes for the workspace (`sozzini.layout.current`). */
function saved(api: DockviewApi): SerializedDockview {
  modules.layouts.saveCurrent(api);
  return JSON.parse(localStorage.getItem('sozzini.layout.current')!) as SerializedDockview;
}

const KNOWN = new Set(['mybooks', 'book']);

beforeEach(() => {
  localStorage.clear();
  modules.useSettings.setState({ uiLang: 'de' });
  modules.useShelfRequests.getState().take();
  let id = 100;
  ipc.handlers = {
    books_list: () => [],
    books_create: () => ({ id: ++id, title: 'Buch', stats: { truncated: 0 } }),
    books_pick: () => null,
    books_pick_many: () => ['/Users/t/Gewählt/Predigt.docx'],
    books_from_clipboard: () => ({ id: ++id, title: 'Clip', stats: { truncated: 0 } }),
  };
  ipc.invoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => ipc.handlers[cmd]?.(args) ?? null);
});
afterEach(() => {
  cleanup();
  modules.setDockApi(null);
  modules.useShelfRequests.getState().take();
  vi.clearAllMocks();
});

describe('the saved workspace (real dockview, real shelf)', () => {
  it('a 0.3.1 session starts without importing, opening the dialog or reading the clipboard', async () => {
    localStorage.setItem('sozzini.layout.current', JSON.stringify(LEGACY_LAYOUT));
    const api = await startWindow();
    let restored = false;
    act(() => void (restored = modules.layouts.restoreCurrent(api, KNOWN)));
    expect(restored).toBe(true);
    await settle();
    expect(api.getPanel('mybooks-1')).toBeTruthy();
    expect(oneShotCalls()).toEqual([]);
  });

  it('the layout saved after starting a 0.3.1 session no longer holds the requests or the dropped path', async () => {
    localStorage.setItem('sozzini.layout.current', JSON.stringify(LEGACY_LAYOUT));
    const api = await startWindow();
    act(() => void modules.layouts.restoreCurrent(api, KNOWN));
    await settle();
    const layout = saved(api);
    expect(oneShotKeys(layout)).toEqual([]);
    expect(absolutePaths(layout)).toEqual([]);
    expect(layout.panels['mybooks-1']!.params).toEqual({ group: null });
  });

  it('a second start from that saved layout runs nothing either', async () => {
    localStorage.setItem('sozzini.layout.current', JSON.stringify(LEGACY_LAYOUT));
    const first = await startWindow();
    act(() => void modules.layouts.restoreCurrent(first, KNOWN));
    await settle();
    saved(first);
    cleanup();
    const again = await startWindow();
    let restored = false;
    act(() => void (restored = modules.layouts.restoreCurrent(again, KNOWN)));
    expect(restored).toBe(true);
    await settle();
    expect(oneShotCalls()).toEqual([]);
  });

  it('files dropped onto the window become books once and leave no path in the saved layout', async () => {
    const api = await startWindow();
    const manuscript = '/Users/t/Manuskripte/Vortrag.md';
    const unclaim = modules.claimDrops((paths) => paths.filter((p) => p === manuscript));
    try {
      act(() => ipc.dropListener!({ payload: { type: 'drop', paths: [DROPPED, manuscript] } }));
      await settle();
    } finally {
      unclaim();
    }
    expect(callsOf('books_create').map((a) => a.path)).toStrictEqual([DROPPED]);
    const layout = saved(api);
    expect(Object.values(layout.panels).map((p) => p.contentComponent)).toContain('mybooks');
    expect(oneShotKeys(layout)).toEqual([]);
    expect(absolutePaths(layout)).toEqual([]);

    // Restart with what was saved: nothing is imported again.
    cleanup();
    ipc.invoke.mockClear();
    const again = await startWindow();
    act(() => void modules.layouts.restoreLayout(again, layout, KNOWN));
    await settle();
    expect(oneShotCalls()).toEqual([]);
  });

  it('a drop while the shelf is already open is imported once and not kept in its parameters', async () => {
    const api = await startWindow();
    act(() => api.addPanel({ id: 'mybooks-1', component: 'mybooks', params: { group: null } }));
    await settle();
    act(() => ipc.dropListener!({ payload: { type: 'drop', paths: [DROPPED] } }));
    await settle();
    expect(callsOf('books_create').map((a) => a.path)).toStrictEqual([DROPPED]);
    expect(api.getPanel('mybooks-1')!.params).toEqual({ group: null });
    expect(absolutePaths(saved(api))).toEqual([]);
  });

  it('"Add file …" from the menu opens the dialog once and is not saved as a request', async () => {
    const api = await startWindow();
    act(() => modules.runAction('new-book'));
    await settle();
    expect(callsOf('books_pick_many')).toHaveLength(1);
    expect(callsOf('books_create').map((a) => a.path)).toEqual(['/Users/t/Gewählt/Predigt.docx']);
    const layout = saved(api);
    expect(oneShotKeys(layout)).toEqual([]);
    expect(absolutePaths(layout)).toEqual([]);

    cleanup();
    ipc.invoke.mockClear();
    const again = await startWindow();
    act(() => void modules.layouts.restoreLayout(again, layout, KNOWN));
    await settle();
    expect(oneShotCalls()).toEqual([]);
  });

  it('"New book from clipboard" from the menu reads the clipboard once and not again after a restart', async () => {
    const api = await startWindow();
    act(() => modules.runAction('book-from-clipboard'));
    await settle();
    expect(callsOf('books_from_clipboard')).toHaveLength(1);
    const layout = saved(api);
    expect(oneShotKeys(layout)).toEqual([]);

    cleanup();
    ipc.invoke.mockClear();
    const again = await startWindow();
    act(() => void modules.layouts.restoreLayout(again, layout, KNOWN));
    await settle();
    expect(oneShotCalls()).toEqual([]);
  });

  it('the path check recognises the paths 0.3.1 saved', () => {
    expect(absolutePaths(LEGACY_LAYOUT)).toEqual([DROPPED]);
    expect(absolutePaths({ a: ['C:\\Users\\t\\a.docx', '\\\\server\\share\\b.odt', 'file:///x/y.txt', 'Joh 3,16', '1/2'] })).toEqual([
      'C:\\Users\\t\\a.docx',
      '\\\\server\\share\\b.odt',
      'file:///x/y.txt',
    ]);
  });
});
