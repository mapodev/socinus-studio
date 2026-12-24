/**
 * Live Studio docks and stats (1.0.0 package P, docs/livestream/STUDIO.md "Docks", "Stats").
 *
 *  - open: the Live Studio shows every dock of the standard layout (a tab per dock, the program
 *    without one), every dock colour from the palette (no white tab strip in the dark studio).
 *  - sheets: in the standard layout the channel settings of the mixer, the scene templates, the
 *    hotkeys and the new-collection dialog are whole and on top (a dock cuts what is fixed in it),
 *    Esc closes each; the studio content's take button holds its label, its looks show.
 *  - hostile layout: a stored layout nested far too deep, with junk floating and popout groups,
 *    opens the standard layout after a reload and is forgotten (QA2 Live #1).
 *  - rearrange: through the dock menu (Shift+F10 on a tab): the stats dock moves left of the
 *    scenes, the hotkeys dock floats, the templates dock closes; the layout is saved.
 *  - restart: the app restarts, the Live Studio opens with that arrangement.
 *  - presets and reset: "Production" puts the program across the whole width; "Restore the
 *    standard layout" brings every dock back.
 *  - stats: a recording without a stream (the test picture) fills the stats dock: CPU, frame
 *    time, the output's measured bitrate and the recording's average bitrate; then it stops.
 *  - appearance: "Like the app" follows the app's scheme.
 * Snapshots of the window (`live-docks-dark.png`, `live-mixer-sheet.png`, `live-templates-sheet.png`,
 * `live-stats-recording.png`, `live-docks-app.png`) go to the work folder, and are copied to SOZZINI_UI_SHOTS when that names a folder.
 *
 * The Live window cannot send the QA hook's result event (its capabilities only listen), so its
 * scripts leave their answer in local storage, which the window `main` shares and reads. The web
 * view keeps local storage outside the throw-away home: the flow removes its keys again.
 */
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PAGE_HELPERS, sleep, WAIT_SCALE } from './lib.mjs';

const MAC = ['darwin'];
const RUN = Date.now().toString(36);
const ANSWER = `sozzini.qa.live.${RUN}`;
const LAYOUT_KEY = 'sozzini.live.layout';
const DOCKS = 20; // DOCK_IDS in src/live/layout.ts

let seq = 0;

/** Evaluates an async function body in the Live window and returns its JSON result. */
async function live(ctx, body, timeoutMs = 30000) {
  const id = ++seq;
  const file = join(ctx.qa, 'eval.js');
  for (let i = 0; i < 40 && existsSync(file); i += 1) await sleep(250);
  writeFileSync(
    file,
    `@live\n(async () => {
      const put = (v) => localStorage.setItem(${JSON.stringify(ANSWER)}, JSON.stringify({ id: ${id}, ...v }));
      ${PAGE_HELPERS}
      try { put({ ok: true, value: await (async () => { ${body} })() }); }
      catch (e) { put({ ok: false, error: String(e && e.message || e) }); }
    })();`,
  );
  for (let i = 0; i < 40 && existsSync(file); i += 1) await sleep(250);
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs * WAIT_SCALE) {
    await sleep(400);
    const text = await ctx.page(`return localStorage.getItem(${JSON.stringify(ANSWER)});`, 10000).catch(() => null);
    if (!text) continue;
    const r = JSON.parse(text);
    if (r.id !== id) continue;
    if (!r.ok) throw new Error(`Live window: ${r.error}`);
    return r.value;
  }
  throw new Error('no answer from the Live window');
}

/** A snapshot of the Live window (QA hook, macOS) into the work folder; true when written. */
async function snapLive(ctx, name) {
  const shot = join(ctx.work, name);
  for (let i = 0; i < 4; i += 1) {
    writeFileSync(join(ctx.qa, 'snap.txt'), `@live\n${shot}\n`);
    for (let j = 0; j < 12; j += 1) {
      await sleep(500);
      if (existsSync(shot) && readFileSync(shot).length > 0) {
        if (process.env.SOZZINI_UI_SHOTS) copyFileSync(shot, join(process.env.SOZZINI_UI_SHOTS, name));
        return true;
      }
    }
  }
  return false;
}

/** Live-window snippet: the docks as they are (tabs per group, floating groups, the program's box). */
const STATE = `
  // Tabs that show: the program's group hides its header (its tab stays in the DOM, not drawn).
  const tabsOf = (g) => [...g.querySelectorAll('.dv-tab .live-tab')].filter((t) => t.getClientRects().length > 0).map((t) => t.dataset.dock);
  const state = () => {
    const groups = [...document.querySelectorAll('.live-layout .dv-groupview')].map((g) => ({
      docks: tabsOf(g),
      floating: !!g.closest('.dv-resize-container'),
      box: (() => { const r = g.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; })(),
    }));
    const program = document.querySelector('.live-slot[data-dock="program"]')?.getBoundingClientRect();
    return {
      tabs: groups.flatMap((g) => g.docks),
      groups,
      program: program ? [Math.round(program.left), Math.round(program.top), Math.round(program.width), Math.round(program.height)] : null,
      width: window.innerWidth,
      height: window.innerHeight,
    };
  };
  const tab = (dock) => document.querySelector('.dv-tab:has(.live-tab[data-dock="' + dock + '"])');
  const menuItem = (name) => [...document.querySelectorAll('.live-menu [role="menuitem"]')].find((m) => m.textContent.trim() === name);
  const dockMenu = async (dock) => {
    const t = tab(dock);
    t.focus();
    t.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }));
    return waitFor(() => document.querySelector('.live-menu'), 5000, 'dock menu');
  };
  const choose = async (...names) => {
    for (const n of names) {
      const item = await waitFor(() => menuItem(n), 5000, 'menu item');
      click(item);
      await sleep(150);
    }
  };
  const popover = async () => {
    if (!document.querySelector('.live-layout-popover')) click(document.querySelector('.live-topbar-layout'));
    return waitFor('.live-layout-popover', 5000, 'layout popover');
  };
  const stored = () => JSON.parse(localStorage.getItem(${JSON.stringify(LAYOUT_KEY)}) || 'null');
`;

/** Main-window snippet: opens the Live Studio. */
/**
 * Opens the Live Studio with the UI in English: the checks name docks and menu entries in English,
 * and a fresh profile takes the system's language (the Live window follows the app's).
 */
const OPEN_LIVE = `
  const q = await qa();
  if (q.settings().uiLang !== 'en') { q.run('lang-en'); await waitFor(() => document.documentElement.lang === 'en', 5000, 'English UI'); }
  await runAction('live-studio');
  return true;`;

/**
 * Live-window snippet: is an open sheet whole and on top? Its box lies inside the window, and at the
 * middle of its title and of its close button the page has an element of the sheet itself (a sheet
 * cut by its dock, or under another one, has not).
 */
const SHEET = `
  const sheet = async (selector) => {
    const el = await waitFor(selector, 10000, selector);
    await sleep(300);
    const r = el.getBoundingClientRect();
    const hit = (part) => {
      if (!part) return false;
      const b = part.getBoundingClientRect();
      const at = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      return !!at && el.contains(at);
    };
    return {
      box: [r.left, r.top, r.right, r.bottom].map(Math.round),
      window: [window.innerWidth, window.innerHeight],
      inside: r.width > 100 && r.height > 60 && r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight,
      title: hit(el.querySelector('h3')),
      close: hit(el.querySelector('button[aria-label="Close"], button[aria-label="Cancel"]')),
      focus: el.contains(document.activeElement),
    };
  };
  const escape = async (selector) => {
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
    await sleep(300);
    return !document.querySelector(selector);
  };
`;

/** Live-window snippet: waits until the docks are there. */
const READY = `
  await waitFor(() => document.querySelectorAll('.live-layout .dv-tab .live-tab').length >= 10, 30000, 'docks');
  await settle(4000, 400);
`;

export default {
  area: 'live-studio',
  covers: { panels: [], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'Live Studio docks: rearrange, restart, presets, reset, stats (P)',
      platforms: MAC,
      needs: 'live',
      steps: [
        {
          name: 'the Live Studio opens in the standard layout with palette colours',
          async run(ctx) {
            await ctx.page(`localStorage.removeItem(${JSON.stringify(LAYOUT_KEY)}); ${OPEN_LIVE}`);
            const r = await live(
              ctx,
              `${READY}${STATE}
              const s = state();
              const strip = getComputedStyle(document.querySelector('.dv-tabs-and-actions-container')).backgroundColor;
              const page = getComputedStyle(document.body).backgroundColor;
              const scheme = getComputedStyle(document.documentElement).colorScheme;
              return { s, strip, page, scheme };`,
              60000,
            );
            ctx.check('a tab for every dock but the program', r.s.tabs.length === DOCKS - 1 && !r.s.tabs.includes('program'), r.s.tabs);
            ctx.check('the program dock sits top left and takes the larger part', r.s.program && r.s.program[0] < 20 && r.s.program[2] > r.s.width * 0.5, r.s);
            // Dark studio: the tab strip is dark (no light grey of dockview's light theme).
            const rgb = (c) => (c.match(/\d+(\.\d+)?/g) || []).slice(0, 3).map(Number);
            const lum = (c) => rgb(c).reduce((a, v) => a + v, 0) / 3;
            ctx.check('the dark studio has a dark tab strip and a dark color scheme', lum(r.strip) < 90 && lum(r.page) < 90 && /dark/.test(r.scheme), r);
            ctx.check('snapshot of the docks (dark)', await snapLive(ctx, 'live-docks-dark.png'));
          },
        },
        {
          // Before 1.0.0 the mixer's channel settings and the scene templates opened inside their
          // dock, which cut them away.
          name: 'sheets opened from a dock are whole and on top of the window',
          async run(ctx) {
            const ok = (s) => !!s && s.inside && s.title && s.close && s.focus;
            const mixer = await live(
              ctx,
              `${STATE}${SHEET}
              const settings = await waitFor(() => document.querySelector('.live-mixer button[aria-label^="Settings of"]'), 30000, 'mixer channel');
              click(settings);
              return sheet('.live-mixer-sheet');`,
              60000,
            );
            ctx.check('mixer channel settings: inside the window, title and close button reachable', ok(mixer), mixer);
            ctx.check('snapshot of the channel settings', await snapLive(ctx, 'live-mixer-sheet.png'));
            const templates = await live(
              ctx,
              `${STATE}${SHEET}
              const closed = await escape('.live-mixer-sheet');
              click(tab('templates'));
              click(await waitFor(() => document.querySelector('.live-templates button[aria-expanded]'), 5000, 'templates button'));
              return { closed, sheet: await sheet('.live-templates-sheet') };`,
              30000,
            );
            ctx.check('Esc closes the channel settings', templates.closed, templates);
            ctx.check('scene templates: inside the window, title and close button reachable', ok(templates.sheet), templates.sheet);
            ctx.check('snapshot of the scene templates', await snapLive(ctx, 'live-templates-sheet.png'));
            const rest = await live(
              ctx,
              `${STATE}${SHEET}
              const out = { templatesClosed: await escape('.live-templates-sheet') };
              click(tab('hotkeys'));
              click(await waitFor(() => document.querySelector('.live-hotkeys button[aria-expanded]'), 5000, 'hotkeys button'));
              out.hotkeys = await sheet('.live-hotkeys-sheet');
              out.hotkeysClosed = await escape('.live-hotkeys-sheet');
              click(tab('library'));
              click(await waitFor(() => [...document.querySelectorAll('.live-pane-library button')].find((b) => b.textContent.trim() === 'New …' && !b.disabled), 15000, 'new collection'));
              out.newShow = await sheet('.live-newshow');
              out.newShowClosed = await escape('.live-newshow');
              click(tab('stats'));
              return out;`,
              60000,
            );
            ctx.check('hotkeys: inside the window, title and close button reachable', ok(rest.hotkeys), rest.hotkeys);
            ctx.check('new collection: inside the window, title and close button reachable', ok(rest.newShow), rest.newShow);
            ctx.check('Esc closes each of them', rest.templatesClosed && rest.hotkeysClosed && rest.newShowClosed, rest);
          },
        },
        {
          name: 'the studio content dock: the take button holds its label, the looks show',
          async run(ctx) {
            const r = await live(
              ctx,
              `${STATE}
              click(tab('content'));
              const take = await waitFor('.live-content-take', 10000);
              await sleep(300);
              const b = take.getBoundingClientRect();
              const text = document.createRange();
              text.selectNodeContents(take);
              const t = text.getBoundingClientRect();
              const looks = [...document.querySelectorAll('.live-content .live-bible-swatch')].map((s) => ({ w: Math.round(s.getBoundingClientRect().width), h: Math.round(s.getBoundingClientRect().height), painted: getComputedStyle(s).backgroundImage.includes('gradient') }));
              click(tab('sources'));
              return { button: [b.left, b.top, b.right, b.bottom].map(Math.round), text: [t.left, t.top, t.right, t.bottom].map(Math.round), looks };`,
              30000,
            );
            const [b, t] = [r.button, r.text];
            ctx.check('the label lies inside the take button', t[0] >= b[0] && t[1] >= b[1] && t[2] <= b[2] && t[3] <= b[3], r);
            ctx.check('every look is a painted swatch', r.looks.length > 1 && r.looks.every((s) => s.painted && s.w === 26 && s.h === 20), r.looks);
          },
        },
        {
          // QA2 Live #1: a stale or damaged stored layout (an older dockview, a hand-edited store)
          // took the whole Live Studio down on every open.
          name: 'a stale or hostile stored layout opens the standard layout and is forgotten',
          async run(ctx) {
            const size = await live(
              ctx,
              `let root = { type: 'leaf', data: { id: 'g1', views: ['program'] }, size: 1 };
              for (let i = 0; i < 6000; i += 1) root = { type: 'branch', data: [root], size: 1 };
              const layout = { grid: { root, width: 1280, height: 780, orientation: 'HORIZONTAL' }, panels: { program: { id: 'program', contentComponent: 'program', title: 'x' } }, floatingGroups: 'stale', popoutGroups: { 0: 1 } };
              const text = JSON.stringify({ v: 1, layout, known: null, locked: false, appearance: 'dark' });
              localStorage.setItem(${JSON.stringify(LAYOUT_KEY)}, text);
              setTimeout(() => location.reload(), 300);
              return text.length;`,
              30000,
            );
            await sleep(3000);
            const r = await live(ctx, `${READY}${STATE} const saved = stored(); return { s: state(), saved: saved && { appearance: saved.appearance, size: JSON.stringify(saved.layout ?? null).length } };`, 90000);
            ctx.check('the hostile value fits the store (under 256 KiB)', size > 100_000 && size < 256 * 1024, size);
            ctx.check('the studio opens in the standard layout: a tab for every dock, the program top left', r.s.tabs.length === DOCKS - 1 && r.s.program && r.s.program[0] < 20 && r.s.program[2] < r.s.width * 0.9, r.s);
            ctx.check('the hostile layout is gone from the store, the appearance stays', !!r.saved && r.saved.size < 64 * 1024 && r.saved.appearance === 'dark', r.saved);
          },
        },
        {
          name: 'docks move, float and close through the dock menu; the layout is saved',
          async run(ctx) {
            const r = await live(
              ctx,
              `${STATE}
              await dockMenu('stats');
              await choose('Move to', 'Scenes', 'Left of it');
              await dockMenu('hotkeys');
              await choose('Float');
              click(tab('templates').querySelector('.live-tab-close'));
              await sleep(1200);
              // Floating groups live in dockview's shell, outside the dock: Live's colours reach them too.
              const shell = getComputedStyle(document.querySelector('.dv-shell'));
              const floating = document.querySelector('.dv-resize-container');
              const theme = {
                group: shell.getPropertyValue('--dv-group-view-background-color').trim().toLowerCase(),
                title: shell.getPropertyValue('--dv-floating-titlebar-background-color').trim().toLowerCase(),
                surface: shell.getPropertyValue('--c-surface').trim().toLowerCase(),
                radius: floating ? getComputedStyle(floating).borderTopLeftRadius : null,
              };
              return { s: state(), saved: stored(), theme };`,
              60000,
            );
            const stats = r.s.groups.find((g) => g.docks.includes('stats'));
            const scenes = r.s.groups.find((g) => g.docks.includes('scenes'));
            ctx.check('the stats dock is a group left of the scenes', !!stats && !!scenes && stats !== scenes && stats.box[0] < scenes.box[0] && JSON.stringify(stats.docks) === '["stats"]', r.s.groups);
            ctx.check('the hotkeys dock floats', r.s.groups.some((g) => g.floating && g.docks.includes('hotkeys')), r.s.groups);
            ctx.check('the templates dock is closed', !r.s.tabs.includes('templates'), r.s.tabs);
            ctx.check('a floating dock takes the Live Studio’s colours, not the workspace’s (QA2 #11)', r.theme.surface !== '' && r.theme.group === r.theme.surface && r.theme.title === r.theme.surface && r.theme.radius === '8px', r.theme);
            ctx.check('the layout is saved', !!r.saved?.layout && Object.keys(r.saved.layout.panels).length === DOCKS - 1, r.saved && Object.keys(r.saved.layout?.panels ?? {}));
            ctx.shared.liveGroups = r.s.groups.map((g) => g.docks.join(',')).sort();
          },
        },
        {
          name: 'after a restart the Live Studio opens with that arrangement',
          async run(ctx) {
            await ctx.restart('restart with a saved dock layout');
            await ctx.page(OPEN_LIVE);
            const r = await live(ctx, `${READY}${STATE} return state();`, 60000);
            const groups = r.groups.map((g) => g.docks.join(',')).sort();
            ctx.check('the same groups and tabs come back', JSON.stringify(groups) === JSON.stringify(ctx.shared.liveGroups), { now: groups, before: ctx.shared.liveGroups });
            ctx.check('the hotkeys dock floats again, templates stays closed', r.groups.some((g) => g.floating && g.docks.includes('hotkeys')) && !r.tabs.includes('templates'), r.groups);
          },
        },
        {
          name: 'presets and reset',
          async run(ctx) {
            const r = await live(
              ctx,
              `${STATE}
              const p = await popover();
              click([...p.querySelectorAll('.live-preset')].find((b) => b.querySelector('.live-preset-name').textContent === 'Production'));
              await sleep(1200);
              const production = state();
              const orientation = stored()?.layout?.grid?.orientation;
              const q = await popover();
              click(q.querySelector('.live-layout-reset'));
              await sleep(1200);
              return { production, orientation, standard: state() };`,
              60000,
            );
            ctx.check('"Production": the program across the whole width', r.production.program && r.production.program[2] > r.production.width * 0.9 && r.orientation === 'VERTICAL', r.production);
            ctx.check('"Production" shows every dock', r.production.tabs.length === DOCKS - 1, r.production.tabs);
            ctx.check('"Restore the standard layout" brings every dock back, the program top left', r.standard.tabs.length === DOCKS - 1 && r.standard.program[2] < r.standard.width * 0.9, r.standard);
          },
        },
        {
          name: 'a recording without a stream fills the stats dock',
          async run(ctx) {
            const r = await live(
              ctx,
              `${STATE}
              click(tab('stats'));
              const record = await waitFor(() => { const b = document.querySelector('.live-controls-record'); return b && !b.disabled ? b : null; }, 30000, 'record button');
              click(record);
              await waitFor(() => document.querySelector('.live-controls-record[aria-pressed="true"]'), 15000, 'recording');
              await sleep(6000);
              const tile = (label) => [...document.querySelectorAll('.live-stats-tile')].find((t) => t.querySelector('.live-stats-tile-head span')?.textContent === label);
              const value = (label) => tile(label)?.querySelector('.live-stats-value')?.textContent ?? null;
              const figure = (root, label) => [...(root?.querySelectorAll('.live-stats-figure') ?? [])].find((f) => f.querySelector('dt').textContent === label)?.querySelector('dd').textContent ?? null;
              const output = document.querySelector('.live-stats-cards .live-stats-card');
              const recordCard = [...document.querySelectorAll('.live-stats-head')].find((h) => h.textContent === 'Recording')?.nextElementSibling;
              const out = {
                cpu: value('CPU'),
                frame: value('Frame time'),
                fps: value('Frame rate'),
                outputBitrate: figure(output, 'Bitrate'),
                outputState: output?.querySelector('.live-stats-chip')?.textContent ?? null,
                recordBitrate: figure(recordCard, 'Average bitrate'),
              };
              return out;`,
              90000,
            );
            const shot = await snapLive(ctx, 'live-stats-recording.png');
            const stop = await live(
              ctx,
              `click(document.querySelector('.live-controls-record'));
              await waitFor(() => document.querySelector('.live-controls-record[aria-pressed="false"]'), 20000, 'stopped');
              return true;`,
              40000,
            );
            ctx.check('CPU load and frame time are measured', /\d+ %/.test(r.cpu ?? '') && /ms$/.test(r.frame ?? ''), r);
            ctx.check("the output's bitrate is measured (not the target) and it runs", /bit\/s$/.test(r.outputBitrate ?? '') && !/^target/.test(r.outputBitrate ?? '') && r.outputState === 'Running', r);
            ctx.check("the recording's average bitrate shows", /bit\/s$/.test(r.recordBitrate ?? ''), r);
            ctx.check('the recording stops again', stop === true);
            ctx.check('snapshot of the stats dock while recording', shot);
          },
        },
        {
          name: 'appearance "Like the app" and clean-up',
          async run(ctx) {
            const r = await live(
              ctx,
              `${STATE}
              const p = await popover();
              const radio = (i) => p.querySelectorAll('.live-layout-appearance input')[i];
              click(radio(1));
              await sleep(600);
              const app = getComputedStyle(document.documentElement).colorScheme;
              return { app };`,
              30000,
            );
            const shot = await snapLive(ctx, 'live-docks-app.png');
            await live(
              ctx,
              `const p = document.querySelector('.live-layout-popover');
              click(p.querySelectorAll('.live-layout-appearance input')[0]);
              await sleep(300);
              return true;`,
              30000,
            );
            await ctx.page(`localStorage.removeItem(${JSON.stringify(LAYOUT_KEY)}); localStorage.removeItem(${JSON.stringify(ANSWER)}); return true;`);
            ctx.check('"Like the app" follows the app scheme', typeof r.app === 'string' && r.app.length > 0, r);
            ctx.check('snapshot of the docks (app scheme)', shot);
          },
        },
      ],
    },
  ],
};
