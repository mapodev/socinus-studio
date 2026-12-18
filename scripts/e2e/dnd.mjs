#!/usr/bin/env node
/**
 * Tab drag and drop in the real frontend (`npm run e2e:dnd`): Vite serves the app, Playwright drives
 * headless WebKit (the engine of the macOS app) and Chromium (close to WebView2) with real mouse
 * gestures — in their own browser processes, never on the desktop. Tauri is mocked in the page
 * (`__TAURI_INTERNALS__`): every IPC call is logged, window commands answer as the test says.
 *
 * Each case runs per browser and drag strategy: `?platform=macos` (HTML5 drag and drop, as on
 * macOS and Linux) and `?platform=windows` (pointer events, as on Windows; `windows/tabDrag.ts`),
 * by default in the pairs the app ships (`SHIPPED`).
 *
 *   npm run e2e:dnd                       # the shipped engine × strategy pairs
 *   npm run e2e:dnd -- --browser webkit   # one browser, both strategies
 *   npm run e2e:dnd -- --platform macos   # one drag strategy (macos = HTML5, windows = pointer)
 *   npm run e2e:dnd -- --only <text>      # cases whose title contains <text>
 *   npm run e2e:dnd -- --shots <dir>      # screenshots of every case's end state
 *
 * Needs the browsers once: `npx playwright install webkit chromium`.
 */
import { createServer as netServer } from 'node:net';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
/**
 * The engine × strategy pairs the app ships: WebKit with HTML5 (macOS; Linux has WebKitGTK) and
 * with pointer events, Chromium (WebView2) with pointer events (Windows). `--browser` and
 * `--platform` pick from all pairs instead.
 */
const SHIPPED = [
  ['webkit', 'macos'],
  ['webkit', 'windows'],
  ['chromium', 'windows'],
];
const BROWSERS = opt('browser', 'webkit,chromium').split(',');
const PLATFORMS = opt('platform', 'macos,windows').split(',');
const PAIRS = args.includes('--browser') || args.includes('--platform') ? BROWSERS.flatMap((b) => PLATFORMS.map((p) => [b, p])) : SHIPPED;
const ONLY = opt('only', '');
const SHOTS = opt('shots', '');
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

/**
 * Where the run is before and between its cases. A run that dies outside a case (no browser, no
 * server, a page that never loads) says so in one `e2e:dnd:` line, which the public CI log keeps
 * (`publicLines` in scripts/release-tests.mjs): the stage, the error type and a known cause, never
 * the message itself (it may quote the page).
 */
let stage = 'import playwright';

/** Known causes of a startup failure, by their message (the message itself is never printed). */
const CAUSES = [
  [/Executable doesn't exist|playwright install/i, 'browser not installed'],
  [/missing dependencies|missing libraries|shared libraries/i, 'system libraries missing'],
  [/EMFILE|too many open files/i, 'too many open files'],
  [/EADDRINUSE|address already in use/i, 'port in use'],
  [/ECONNREFUSED|ERR_CONNECTION_REFUSED|Could not connect/i, 'server not reachable'],
  [/Timeout \d+ms exceeded/i, 'timeout'],
  [/has been closed|disconnected|crash/i, 'browser closed or crashed'],
  [/Cannot find (module|package)/i, 'module missing'],
  [/Execution context was destroyed|because of a navigation/i, 'the page navigated during the call'],
  [/Importing a module script failed|dynamically imported module/i, 'a module import in the page failed'],
];

/**
 * Error type, Playwright call, the type of an error thrown by the page script (`page.evaluate:
 * TypeError: …`), system error code and known cause of `e` (no message text).
 */
function cause(e) {
  const msg = String(e?.message ?? e ?? '');
  const parts = [e?.name ?? typeof e];
  const call = /^([a-z][a-zA-Z]*\.[a-zA-Z]+):/.exec(msg)?.[1];
  if (call) parts.push(`in ${call}`);
  const thrown = /^[a-z][a-zA-Z]*\.[a-zA-Z]+: ([A-Z][a-zA-Z]*Error)\b/.exec(msg)?.[1];
  if (thrown) parts.push(`(page threw ${thrown})`);
  if (typeof e?.code === 'string' && /^[A-Z_]+$/.test(e.code)) parts.push(e.code);
  const known = CAUSES.find(([re]) => re.test(msg))?.[1];
  if (known) parts.push(`(${known})`);
  return parts.join(' ');
}

const stopped = (e) => {
  console.log(`e2e:dnd: stopped at ${stage}: ${cause(e)}${e?.seen ? `; ${e.seen}` : ''}`);
  if (process.env.E2E_VERBOSE) console.error(e);
};
// An error outside the awaited chain (a server or browser event) ends the run with the same line.
process.on('uncaughtException', (e) => {
  stopped(e);
  process.exit(1);
});
process.on('unhandledRejection', (e) => {
  stopped(e);
  process.exit(1);
});

let playwright;
try {
  playwright = await import('playwright');
} catch (e) {
  stopped(e);
  console.error('e2e:dnd: Playwright is missing (npm ci; npx playwright install webkit chromium)');
  process.exit(2);
}
stage = 'import vite';
const { createServer } = await import('vite');

const freePort = () =>
  new Promise((ok, fail) => {
    const s = netServer().once('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });

/**
 * Tauri in the page: IPC calls go to `window.__e2e.calls`; window, event and undo commands answer
 * as the test says, every other command fails (as without Tauri: no content is needed here).
 */
function tauriMock(layout) {
  // Like Rust's answer for a release inside the window; the out-of-window cases change it.
  const e2e = { calls: [], undo: [], dropTarget: { kind: 'inside' }, nextCallback: 1 };
  window.__e2e = e2e;
  const callbacks = new Map();
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => undefined };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main', windowLabel: 'main' } },
    transformCallback: (cb) => {
      const id = e2e.nextCallback++;
      callbacks.set(id, cb);
      return id;
    },
    unregisterCallback: (id) => callbacks.delete(id),
    convertFileSrc: (p) => p,
    invoke: async (cmd, args) => {
      e2e.calls.push({ cmd, args: args === undefined ? null : JSON.parse(JSON.stringify(args ?? null)) });
      switch (cmd) {
        case 'plugin:event|listen':
          return e2e.nextCallback++;
        case 'window_list':
        case 'session_list':
          return [];
        case 'window_start':
          // The window's session layout, as Rust hands it over on start.
          return { label: 'main', layout, panels: [] };
        case 'window_drop_target':
          return e2e.dropTarget;
        case 'window_new':
          return 'w-new';
        case 'undo_record_ui':
          e2e.undo.push(args.entry);
          return e2e.undo.length;
        case 'plugin:window|is_maximized':
        case 'plugin:window|is_fullscreen':
          return false;
        case 'plugin:event|emit':
        case 'plugin:event|emit_to':
        case 'plugin:event|unlisten':
        case 'window_save_layout':
        case 'window_set_title':
        case 'window_send_panels':
        case 'window_focus':
          return null;
        default:
          // As without Tauri: the app copes with failing commands (no content in this test).
          throw new Error(`e2e: no ${cmd}`);
      }
    },
  };
}

// Wide enough for the reader's docked context rail (half the window ≥ RAIL_MIN_PANEL_WIDTH).
const VIEWPORT = { width: 2000, height: 900 };

const PANELS = [
  ['reader-1', 'reader', 'Bibel', { group: 'A' }],
  ['home-1', 'home', 'Start', {}],
  ['dossier-1', 'dossier', 'Streitstellen', {}],
  ['lexicon-1', 'lexicon', 'Lexikon', { group: 'A' }],
];

/**
 * Left group: Bibel, Start; right group: Streitstellen, Lexikon (built once, without Tauri). A
 * failed first load is tried once more on a fresh page (a cold Vite server may still reload the
 * page); the stop line then also says how often the page loaded and which error types it threw.
 */
async function buildLayout(browser, base) {
  for (let attempt = 1; ; attempt++) {
    const page = await browser.newPage({ viewport: VIEWPORT });
    let loads = 0;
    const thrown = new Set();
    page.on('framenavigated', (f) => {
      if (f === page.mainFrame()) loads += 1;
    });
    page.on('pageerror', (e) => thrown.add(e?.name || 'Error'));
    try {
      await page.goto(`${base}?lang=de`, { timeout: LOAD_TIMEOUT });
      await waitForDock(page);
      const layout = await page.evaluate(async (panels) => {
        const { getDockApi } = await import('/src/app/workspaceApi.ts');
        const api = getDockApi();
        api.clear();
        const [[a, ac, at, ap], [b, bc, bt, bp], [c, cc, ct, cp], [d, dc, dt, dp]] = panels;
        api.addPanel({ id: a, component: ac, title: at, params: ap });
        api.addPanel({ id: b, component: bc, title: bt, params: bp, position: { referencePanel: a, direction: 'within' } });
        api.addPanel({ id: c, component: cc, title: ct, params: cp, position: { referencePanel: a, direction: 'right' } });
        api.addPanel({ id: d, component: dc, title: dt, params: dp, position: { referencePanel: c, direction: 'within' } });
        api.getPanel(c).api.setActive();
        api.getPanel(a).api.setActive();
        return api.toJSON();
      }, PANELS);
      return layout;
    } catch (e) {
      const seen = `${loads} page load(s), page errors: ${[...thrown].join(', ') || 'none'}`;
      if (attempt >= 2) throw Object.assign(e, { seen });
      console.log(`e2e:dnd: first page load failed (${cause(e)}; ${seen}), trying once more`);
    } finally {
      await page.close().catch(() => undefined);
    }
  }
}

/**
 * Page loads get far more time than the gestures (6 s): on a cold Vite server the first loads
 * transform and pre-bundle on demand (and Vite may reload the page for newly found deps), which
 * can take over 6 s on a slow runner (seen locally on a fresh checkout: `page.reload` timed out).
 */
const LOAD_TIMEOUT = 60_000;

const waitForDock = (page) =>
  page.waitForFunction(
    async () => {
      const { getDockApi } = await import('/src/app/workspaceApi.ts');
      return (getDockApi()?.panels.length ?? 0) > 0;
    },
    undefined,
    { timeout: LOAD_TIMEOUT },
  );

/** A fresh start of the window with the test layout. */
async function setup(page) {
  await page.reload({ timeout: LOAD_TIMEOUT });
  await waitForDock(page);
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    window.__e2e.calls.length = 0;
    window.__e2e.undo.length = 0;
  });
}

/** Tab titles per group, groups from left to right (then top to bottom). */
const layout = (page) =>
  page.evaluate(async () => {
    const { getDockApi } = await import('/src/app/workspaceApi.ts');
    const api = getDockApi();
    return api.groups
      .map((g) => ({ r: g.element.getBoundingClientRect(), tabs: g.panels.map((p) => p.title) }))
      .sort((x, y) => x.r.left - y.r.left || x.r.top - y.r.top)
      .map((g) => g.tabs);
  });

const tab = (page, title) => page.locator(`.dv-tab[aria-label="${title}"]`).first();
const box = async (loc) => {
  const b = await loc.boundingBox();
  if (!b) throw new Error('element not visible');
  return b;
};

/** A real mouse drag (press, move in steps, release). */
async function drag(page, from, to, onHold) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 6, from.y + 3, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: 24 });
  // Linger over the target (a busy machine delivers drag-over late): the strip must have
  // opened its gap before the release.
  for (let i = 0; i < 4; i++) {
    await page.waitForTimeout(90);
    await page.mouse.move(to.x + (i % 2 ? -1 : 1), to.y, { steps: 2 });
  }
  if (onHold) await onHold();
  await page.mouse.up();
  await page.waitForTimeout(450);
}

const centre = (b) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });

/**
 * Does the browser's mouse land where Playwright points it? True, or why not. Playwright WebKit
 * on a Mac with several displays was seen to deliver every mouse event far off the page (scaled
 * and shifted by the display layout): then every drag case fails for the browser, not the app.
 */
async function mouseLands(page) {
  const at = { x: 150, y: 150 };
  await page.evaluate(() => {
    window.__e2eMouse = null;
    addEventListener('mousemove', (e) => (window.__e2eMouse = [e.clientX, e.clientY]), { capture: true, once: true });
  });
  await page.mouse.move(at.x, at.y);
  const got = await page.waitForFunction(() => window.__e2eMouse, undefined, { timeout: 2000 }).then((h) => h.jsonValue(), () => null);
  await page.mouse.move(0, 0);
  if (!got) return `no mouse event reached the page at (${at.x}, ${at.y}): this browser misplaces mouse input here (off the page), so its drag cases cannot pass`;
  if (Math.abs(got[0] - at.x) > 2 || Math.abs(got[1] - at.y) > 2) {
    return `the mouse moved to (${at.x}, ${at.y}) arrived at (${Math.round(got[0])}, ${Math.round(got[1])}): this browser misplaces mouse input here, so its drag cases cannot pass`;
  }
  return true;
}

/** Runs the undo / redo handler of an entry the app recorded (what Edit › Undo does with it). */
const runUndo = (page, which, i) =>
  page.evaluate(
    async ([which, i]) => {
      const { undoHandler } = await import('/src/app/undo/index.ts');
      const e = window.__e2e.undo[i];
      await undoHandler(e.type)[which](e[which]);
      return e.type;
    },
    [which, i],
  );

const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The layout once `done(layout)` holds, or as it is after `ms`: a slow engine (WebKit on a Windows
 * runner) applies an HTML5 drop a little after the release the drag waited for.
 */
async function settled(page, done, ms = 3000) {
  const end = Date.now() + ms;
  let got = await layout(page);
  while (!(await done(got)) && Date.now() < end) {
    await page.waitForTimeout(100);
    got = await layout(page);
  }
  return got;
}
let lastPage = null;
async function expectLayout(got, want, what) {
  if (eq(got, want)) return;
  const calls = lastPage ? await lastPage.evaluate(() => window.__e2e.calls.map((c) => c.cmd).filter((c) => c.startsWith('window_') || c.startsWith('undo_'))) : [];
  throw new Error(`${what}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)} (calls: ${calls.join(', ') || 'none'})`);
}

const CASES = {
  async 'tab onto another tab bar joins it at the gap (Chrome)'(page, { browser, strategy }) {
    // Held by its middle, the tab's middle is the cursor: just left of the middle of "Start".
    const start = await box(tab(page, 'Start'));
    const hold = SHOTS ? () => page.screenshot({ path: join(SHOTS, `${browser}-${strategy}-mid-drag.png`), clip: { x: 0, y: 0, width: 1400, height: 160 } }) : undefined;
    await drag(page, centre(await box(tab(page, 'Streitstellen'))), { x: start.x + start.width * 0.3, y: start.y + start.height / 2 }, hold);
    await expectLayout(await layout(page), [['Bibel', 'Streitstellen', 'Start'], ['Lexikon']], 'after the drag');
    const types = await page.evaluate(() => window.__e2e.undo.map((e) => e.type));
    if (!eq(types, ['panel.relocate'])) throw new Error(`undo entries ${JSON.stringify(types)}`);
    await runUndo(page, 'undo', 0);
    await expectLayout(await layout(page), [['Bibel', 'Start'], ['Streitstellen', 'Lexikon']], 'after undo');
    await runUndo(page, 'redo', 0);
    await expectLayout(await layout(page), [['Bibel', 'Streitstellen', 'Start'], ['Lexikon']], 'after redo');
  },

  async 'tabs reorder within their bar'(page) {
    const bibel = await box(tab(page, 'Bibel'));
    await drag(page, centre(await box(tab(page, 'Start'))), { x: bibel.x + 3, y: bibel.y + bibel.height / 2 });
    await expectLayout(await layout(page), [['Start', 'Bibel'], ['Streitstellen', 'Lexikon']], 'after the drag');
    await runUndo(page, 'undo', 0);
    await expectLayout(await layout(page), [['Bibel', 'Start'], ['Streitstellen', 'Lexikon']], 'after undo');
  },

  async 'the emptied group closes; undo builds it again'(page) {
    for (const [i, title] of ['Streitstellen', 'Lexikon'].entries()) {
      const start = await box(tab(page, 'Start'));
      await drag(page, centre(await box(tab(page, title))), { x: start.x + start.width - 2, y: start.y + start.height / 2 });
      await page.waitForFunction((n) => document.querySelectorAll('.dv-groupview')[0]?.querySelectorAll('.dv-tab').length === n, 3 + i, { timeout: 3000 }).catch(() => undefined);
    }
    const after = await layout(page);
    if (after.length !== 1 || after[0].length !== 4) throw new Error(`expected one group of 4 tabs, got ${JSON.stringify(after)}`);
    await runUndo(page, 'undo', 1);
    const back = await layout(page);
    if (back.length !== 2 || !eq(back[1], ['Lexikon'])) throw new Error(`undo: expected Lexikon in a group of its own on the right, got ${JSON.stringify(back)}`);
  },

  async 'tab onto a group area splits it'(page) {
    const right = await box(page.locator('.dv-groupview').nth(1).locator('.dv-content-container'));
    await drag(page, centre(await box(tab(page, 'Bibel'))), { x: right.x + right.width - 25, y: right.y + right.height / 2 });
    await expectLayout(await layout(page), [['Start'], ['Streitstellen', 'Lexikon'], ['Bibel']], 'after the drag');
    await runUndo(page, 'undo', 0);
    await expectLayout(await layout(page), [['Bibel', 'Start'], ['Streitstellen', 'Lexikon']], 'after undo');
  },

  async 'a whole group moves by its empty tab bar space; undo puts it back'(page) {
    const voidSpace = await box(page.locator('.dv-groupview').nth(1).locator('.dv-void-container'));
    const left = await box(page.locator('.dv-groupview').nth(0).locator('.dv-content-container'));
    await drag(page, { x: voidSpace.x + voidSpace.width / 2, y: voidSpace.y + voidSpace.height / 2 }, { x: left.x + 25, y: left.y + left.height / 2 });
    await expectLayout(await layout(page), [['Streitstellen', 'Lexikon'], ['Bibel', 'Start']], 'after the drag');
    const types = await page.evaluate(() => window.__e2e.undo.map((e) => e.type));
    if (!eq(types, ['layout.snapshot'])) throw new Error(`undo entries ${JSON.stringify(types)}`);
    await runUndo(page, 'undo', 0);
    await expectLayout(await layout(page), [['Bibel', 'Start'], ['Streitstellen', 'Lexikon']], 'after undo');
  },

  async 'tab released outside the window opens a new window at the cursor'(page) {
    await page.evaluate(() => {
      window.__e2e.dropTarget = { kind: 'outside' };
    });
    const vp = page.viewportSize();
    const from = centre(await box(tab(page, 'Streitstellen')));
    await drag(page, from, { x: vp.width + 40, y: from.y + 60 });
    await page.waitForTimeout(500);
    const calls = await page.evaluate(() => window.__e2e.calls.map((c) => c.cmd));
    const open = await page.evaluate(() => window.__e2e.calls.find((c) => c.cmd === 'window_new'));
    if (!calls.includes('window_drop_target') || !open) throw new Error(`no new window (calls: ${calls.filter((c) => c.startsWith('window')).join(', ')})`);
    if (!open.args.atCursor || open.args.panels?.[0]?.component !== 'dossier') throw new Error(`window_new ${JSON.stringify(open.args)}`);
    await expectLayout(await layout(page), [['Bibel', 'Start'], ['Lexikon']], 'here afterwards');
  },

  async 'tab released over another Studio window moves there'(page) {
    await page.evaluate(() => {
      window.__e2e.dropTarget = { kind: 'window', label: 'w2' };
    });
    const vp = page.viewportSize();
    const from = centre(await box(tab(page, 'Lexikon')));
    await drag(page, from, { x: vp.width + 40, y: from.y });
    await page.waitForTimeout(500);
    const sent = await page.evaluate(() => window.__e2e.calls.find((c) => c.cmd === 'window_send_panels'));
    if (!sent || sent.args.target !== 'w2' || sent.args.panels?.[0]?.component !== 'lexicon') throw new Error(`window_send_panels ${JSON.stringify(sent)}`);
  },

  async 'tab dragged from another window joins where it is dropped'(page, { strategy }) {
    if (strategy !== 'html5') return 'HTML5 only';
    // What WebKit delivers when a tab of window w2 is dropped here (dockview's own drag data is
    // only in w2, so this window sees the PANEL_MIME payload).
    const target = await box(tab(page, 'Bibel'));
    const ok = await page.evaluate(
      ({ x, y }) => {
        const dt = new DataTransfer();
        dt.setData('application/x-socinus-panel', JSON.stringify({ from: 'w2', panel: { id: 'notes-9', component: 'notes', title: 'Notizen', params: {} } }));
        const el = document.elementFromPoint(x, y);
        for (const type of ['dragenter', 'dragover', 'drop']) el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt }));
        return true;
      },
      { x: target.x + target.width - 3, y: target.y + target.height / 2 },
    );
    if (!ok) throw new Error('no drop');
    await page.waitForTimeout(200);
    const got = await layout(page);
    if (!got[0].includes('Notizen')) throw new Error(`not added: ${JSON.stringify(got)}`);
    const adopted = await page.evaluate(() => window.__e2e.calls.find((c) => c.cmd === 'plugin:event|emit_to' && c.args?.event === 'windows:panel-adopted'));
    if (!adopted) throw new Error('the source window was not told');
  },

  async 'the context rail of the reader becomes a panel (button)'(page) {
    await tab(page, 'Bibel').click();
    const pop = page.locator('.rd-rail .cx-detach');
    await pop.waitFor({ timeout: 5000 });
    await pop.click();
    await page.waitForTimeout(300);
    const got = await layout(page);
    if (!got.flat().includes('Kontext')) throw new Error(`no context panel: ${JSON.stringify(got)}`);
    if ((await page.locator('.rd-rail').count()) !== 0) throw new Error('the rail is still open');
    const params = await page.evaluate(async () => {
      const { getDockApi } = await import('/src/app/workspaceApi.ts');
      return getDockApi().panels.find((p) => p.api.component === 'context')?.params;
    });
    if (params?.group !== 'A') throw new Error(`context panel not linked to the reader's group: ${JSON.stringify(params)}`);
    // The rail opens again for the next test.
    await page.evaluate(async () => {
      const { useRail } = await import('/src/panels/context/railStore.ts');
      useRail.getState().setOpen(true);
    });
  },

  async 'the context rail is dragged by its head onto a tab bar'(page, { strategy }) {
    if (strategy !== 'html5') return 'HTML5 only';
    await tab(page, 'Bibel').click();
    const head = page.locator('.rd-rail .cx-head');
    const grip = head.locator('.cx-grip');
    await grip.waitFor({ timeout: 5000 });
    // The rail lays out after the reader's tab became active: drag from where it finally stands.
    await page.waitForTimeout(200);
    const lex = await box(tab(page, 'Lexikon'));
    await drag(page, centre(await box(grip)), { x: lex.x + lex.width - 2, y: lex.y + lex.height / 2 });
    const want = ['Streitstellen', 'Lexikon', 'Kontext'];
    const got = await settled(page, async (l) => eq(l[1], want) && (await page.locator('.rd-rail').count()) === 0);
    if (!eq(got[1], want)) throw new Error(`expected Kontext after Lexikon: ${JSON.stringify(got)}`);
    if ((await page.locator('.rd-rail').count()) !== 0) throw new Error('the rail is still open beside the reader');
    await page.evaluate(async () => {
      const { useRail } = await import('/src/panels/context/railStore.ts');
      useRail.getState().setOpen(true);
    });
  },
};

stage = 'vite server';
// On 127.0.0.1, not `localhost` (which may resolve to ::1 for the server and 127.0.0.1 for a
// browser, or the other way round), and without a file watcher: the run edits no file, and
// watching the whole checkout can exhaust the small file-descriptor limit of a macOS runner.
const HOST = '127.0.0.1';
const PORT = await freePort();
let server;
try {
  server = await createServer({
    root: ROOT,
    configFile: join(ROOT, 'vite.config.ts'),
    server: { host: HOST, port: PORT, strictPort: true, watch: null },
    logLevel: 'silent',
  });
  await server.listen();
} catch (e) {
  stopped(e);
  process.exit(1);
}
const base = `http://${HOST}:${PORT}/`;

let failed = 0;
let passed = 0;
let skipped = 0;
const t0 = Date.now();
let fatal = false;
try {
  for (const name of [...new Set(PAIRS.map(([b]) => b))]) {
    stage = `${name} launch`;
    const browser = await playwright[name].launch();
    stage = `${name} first page load`;
    const layout = await buildLayout(browser, base);
    for (const platform of PAIRS.filter(([b]) => b === name).map(([, p]) => p)) {
      const strategy = platform === 'windows' ? 'pointer' : 'html5';
      stage = `${name}/${strategy} page load`;
      const context = await browser.newContext({ viewport: VIEWPORT });
      await context.addInitScript(tauriMock, layout);
      await context.addInitScript(() => localStorage.setItem('sozzini.contextRail', JSON.stringify({ state: { open: true }, version: 0 })));
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(`${base}?platform=${platform}&lang=de`, { timeout: LOAD_TIMEOUT });
      await waitForDock(page);
      page.setDefaultTimeout(6000);
      const lands = await mouseLands(page);
      if (lands !== true) console.log(`e2e:dnd: ${name}/${strategy}: ${lands}`);
      stage = `${name}/${strategy} cases`;
      for (const [title, run] of Object.entries(CASES)) {
        if (ONLY && !title.includes(ONLY)) continue;
        const label = `${name}/${strategy}: ${title}`;
        try {
          lastPage = page;
          await setup(page);
          const note = await run(page, { strategy, browser: name });
          if (note) {
            console.log(`skip  ${label} — ${note}`);
            skipped += 1;
          } else {
            console.log(`ok    ${label}`);
            passed += 1;
          }
        } catch (e) {
          failed += 1;
          // The reason goes on an `e2e:dnd:` line, which the public CI log keeps (scripts/release-tests.mjs
          // publicLines): this test runs on a mock without content, its messages hold tab titles and calls.
          console.log(`FAIL  ${label}\n${process.env.E2E_VERBOSE ? `      ${String(e.stack ?? e)}` : `e2e:dnd:   ${String(e.message ?? e).split('\n')[0].slice(0, 180)}`}`);
        } finally {
          if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}-${strategy}-${title.replace(/[^a-z0-9]+/gi, '-')}.png`) });
          await page.mouse.up().catch(() => undefined);
        }
      }
      const fatal = errors.filter((m) => !/__TAURI|invoke|Cannot read properties of null|null is not an object/.test(m));
      if (fatal.length) console.log(`note  ${name}/${strategy}: page errors: ${[...new Set(fatal)].slice(0, 3).join(' | ')}`);
      await context.close();
    }
    await browser.close();
  }
} catch (e) {
  // Outside a case: the run cannot go on (cases catch their own errors).
  fatal = true;
  stopped(e);
} finally {
  await server.close().catch(() => undefined);
}
if (!fatal) console.log(`e2e:dnd: ${passed} passed, ${failed} failed, ${skipped} skipped (${Math.round((Date.now() - t0) / 1000)}s)`);
process.exit(failed || fatal ? 1 : 0);
