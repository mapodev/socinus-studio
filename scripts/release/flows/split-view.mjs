/**
 * Split view of the reader (plan 1.0.0 §3.4 acceptance, §3.5 versification test set; ADR 0012),
 * in the real app with the release content:
 *
 *  - modules: a synthetic MyBible Bible with its own numbering (Malachi 3 with 24 verses, Joel with
 *    four chapters, as Luther counts) and a synthetic MyBible commentary on John 3, written here with
 *    `node:sqlite` and dropped onto the window (the QA hook's Finder drop approves them).
 *  - layouts: presets, up to six panes, rotate, sashes by pointer and keyboard, the minimum-size
 *    flip (render-only: the saved layout never changes).
 *  - coupled scrolling in a row (LUT1912 · KJV · Nestle 1904, John 3), a column (LUT1912 · KJV ·
 *    Septuagint, Psalm 119/118) and a mixed 2 × 3 grid (LUT1912 · KJV · Nestle 1904 over PLBG · the
 *    imported module · ELB1905, John 3): the leader is scrolled once per animation frame (frame
 *    interval, follower lag, stalled frames, against a one-pane baseline), then 20 rests per layout,
 *    each with the top verse of every coupled pane compared with the leader's.
 *  - versification (§3.5): each case aligns to the expected verse or holds the pane still.
 *  - decoupling, "Synchronise all panes", leader rules, primary-pane ownership, labels and
 *    announcements, the aligned parallel grid as primary pane, a commentary pane.
 *  - persistence: the split state survives a restart.
 *  - differences (plan 1.0.0 §5.3 acceptance 2, CW1b): LUT1912 | ELB1905 | RNT1630 with LUT1912 as base
 *    marks the other panes word by word (all three are German); another language (KJV) marks by
 *    original word; the options, the pane menu and View › Mark Differences change it; the aligned
 *    parallel mode marks its columns the same way; screenshots light and dark. Run this flow alone
 *    with SOZZINI_UI_FLOW=differences.
 *  - work panes (plan 1.0.0 §3.4 acceptance 13, PC4): "Work…" in the source picker makes a pane show
 *    the Socinian work that cites Romans most; "follow verse" through Romans for three minutes of
 *    scrolling and resting, every `get_work_section` call of the app counted (at most one per rest,
 *    none while the leader scrolls, below the read throttle); copying from the pane goes through
 *    `cite_work_quote` (the export guard, ≤ 1,200 characters) and never through the web view; the
 *    "not marked" badge with differences on; screenshots light and dark. Only lengths and counts
 *    leave the page, never work text. Run this flow alone with SOZZINI_UI_FLOW=work.
 *
 * Measurements are printed (`split-view: …` lines) with the load average of the machine.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { loadavg } from 'node:os';
import { join } from 'node:path';
import { sleep } from './lib.mjs';

const MAC = ['darwin'];
/** Milliseconds a split view's frame interval may lie over the single reader's: one more frame on GitHub's virtual machines, which draw without a GPU. */
const FRAME_SLACK = process.env.GITHUB_ACTIONS === 'true' ? 17 : 1;

// ---- Synthetic MyBible modules ------------------------------------------------------------

/** MyBible book numbers. */
const JOEL = 360;
const MALACHI = 460;
const JOHN = 500;
/** Verses per chapter of the synthetic Bible (Luther's numbering of Joel and Malachi). */
const SYN_CHAPTERS = {
  [JOEL]: [20, 27, 5, 21],
  [MALACHI]: [14, 17, 24],
  [JOHN]: [51, 25, 36, 54, 47],
};
const SYN_TITLE = 'Synthetic split-view Bible';
const CMT_TITLE = 'Synthetic split-view commentary';

function nodeSqlite() {
  try {
    return createRequire(import.meta.url)('node:sqlite');
  } catch {
    return null;
  }
}

/** Writes the two module files; null when this Node has no `node:sqlite`. */
function writeModules(dir) {
  const sqlite = nodeSqlite();
  if (!sqlite) return null;
  mkdirSync(dir, { recursive: true });
  const bible = join(dir, 'SYNSPLIT.SQLite3');
  const cmt = join(dir, 'SYNSPLIT.commentaries.SQLite3');
  for (const f of [bible, cmt]) rmSync(f, { force: true });
  const b = new sqlite.DatabaseSync(bible);
  b.exec(`CREATE TABLE info (name TEXT, value TEXT);
          CREATE TABLE books (book_number NUMERIC, short_name TEXT, long_name TEXT, book_color TEXT);
          CREATE TABLE verses (book_number INTEGER, chapter INTEGER, verse INTEGER, text TEXT);`);
  const info = b.prepare('INSERT INTO info VALUES (?, ?)');
  for (const [k, v] of [['description', SYN_TITLE], ['language', 'de'], ['detailed_info', 'Synthetic test text, public domain']]) info.run(k, v);
  const book = b.prepare('INSERT INTO books VALUES (?, ?, ?, ?)');
  book.run(JOEL, 'Joel', 'Joel', '');
  book.run(MALACHI, 'Mal', 'Maleachi', '');
  book.run(JOHN, 'Joh', 'Johannes', '');
  const verse = b.prepare('INSERT INTO verses VALUES (?, ?, ?, ?)');
  for (const [bk, counts] of Object.entries(SYN_CHAPTERS)) {
    counts.forEach((n, i) => {
      for (let v = 1; v <= n; v++) verse.run(Number(bk), i + 1, v, `Synthetischer Vers ${i + 1},${v}: ein Satz zum Testen der geteilten Ansicht, lang genug für eine zweite Zeile im schmalen Fenster.`);
    });
  }
  b.close();
  const c = new sqlite.DatabaseSync(cmt);
  c.exec(`CREATE TABLE info (name TEXT, value TEXT);
          CREATE TABLE commentaries (book_number NUMERIC, chapter_number_from NUMERIC, verse_number_from NUMERIC, chapter_number_to NUMERIC, verse_number_to NUMERIC, marker TEXT, text TEXT);`);
  c.prepare('INSERT INTO info VALUES (?, ?)').run('description', CMT_TITLE);
  const row = c.prepare('INSERT INTO commentaries VALUES (?, ?, ?, ?, ?, ?, ?)');
  row.run(JOHN, 3, 0, 3, 0, null, '<p>Introduction to chapter 3 (synthetic).</p>');
  row.run(JOHN, 3, 1, 3, 8, '1', '<p>Synthetic note on verses 1 to 8.</p>'.repeat(6));
  row.run(JOHN, 3, 9, 3, 15, '2', '<p>Synthetic note on verses 9 to 15.</p>'.repeat(6));
  row.run(JOHN, 3, 16, 3, 16, '3', '<p>Synthetic note on verse 16.</p>'.repeat(6));
  row.run(JOHN, 3, 17, 3, 19, '4', '<p>Synthetic note on verses 17 to 19.</p>'.repeat(6));
  row.run(JOHN, 4, 1, 4, 1, null, '<p>Synthetic note on chapter 4.</p>');
  c.close();
  return { bible, cmt };
}

// ---- Layout trees -------------------------------------------------------------------------

const pane = (id) => ({ kind: 'pane', id });
const split = (dir, children, sizes) => ({ kind: 'split', dir, children, sizes: sizes ?? children.map(() => 1 / children.length) });
const panes = (entries) => Object.fromEntries(entries.map(([id, source, extra]) => [id, { source, mode: 'read', coupled: true, ...extra }]));

/** Page helpers of this flow (in scope of every `ctx.page` body below, after lib.mjs's). */
const SV = String.raw`
  const svRoot = () => document.querySelector('.sv-root');
  const mainScroll = () => svRoot()?.parentElement?.querySelector('.rd-scrollwrap > .rd-scroll') ?? null;
  const paneEl = (id) => document.querySelector('.sv-pane[data-pane="' + id + '"]');
  const paneScroll = (id) => (id === 'main' ? mainScroll() : paneEl(id)?.querySelector('.sv-scroll') ?? null);
  const paneIds = () => [...document.querySelectorAll('.sv-pane[data-pane]')].map((e) => e.dataset.pane);
  const rowsOf = (sc) => {
    if (!sc) return [];
    const grid = sc.querySelector('.rd-parallel');
    if (grid) return [...grid.querySelectorAll(':scope > .rd-par-cell[id]')].map((el) => ({ el, key: Number((/-c(\d+)$/.exec(el.id) || [])[1]) }));
    return [...sc.querySelectorAll('[data-ctx="verse"][data-canon]')].map((el) => ({ el, key: Number(el.dataset.canon) }));
  };
  /**
   * Verses as the coupler sees them (geometry.ts): a verse runs from the top of its first line box to
   * the top of the next verse, tops never going back (in running text several verses share a line).
   */
  const spans = (sc) => {
    const out = [];
    let floor = -Infinity;
    for (const { el, key } of rowsOf(sc)) {
      const rect = el.getClientRects()[0];
      if (rect) floor = Math.max(floor, rect.top);
      const last = out[out.length - 1];
      if (last && last.key === key) last.el = el;
      else out.push({ key, top: floor, el });
    }
    return out.filter((v) => v.top > -Infinity);
  };
  /**
   * Keys (first KJV canon id) of the verses starting on the pane's top line, in the coupler's terms:
   * usually one; several when short verses share that line (a wide pane), and then each is "the top".
   */
  const topKeys = (sc) => {
    if (!sc) return [];
    const y = sc.getBoundingClientRect().top + 1;
    const all = spans(sc);
    let top = null;
    for (const v of all) if (v.top <= y) top = v.top;
    if (top == null) return all.length > 0 ? [all[0].key] : [];
    return all.filter((v) => Math.abs(v.top - top) < 1).map((v) => v.key);
  };
  /** The top verse; \`want\` when it is one of the verses starting on the top line. */
  const topKey = (sc, want) => {
    const keys = topKeys(sc);
    return want != null && keys.includes(want) ? want : (keys[keys.length - 1] ?? null);
  };
  const keysOf = (sc) => [...new Set(rowsOf(sc).map((r) => r.key))];
  /** A wheel event without movement: the pane becomes the leader (ADR 0012 point 5). */
  const touch = (sc) => sc.dispatchEvent(new WheelEvent('wheel', { deltaY: 1, bubbles: true, cancelable: true }));
  /** Scrolls so that the verse \`key\` crosses the top line at \`frac\` of its height. */
  const scrollToKey = (sc, key, frac = 0.4) => {
    const all = spans(sc);
    const i = all.findIndex((v) => v.key === key);
    if (i < 0) return false;
    const rects = all[i].el.getClientRects();
    const end = i + 1 < all.length ? all[i + 1].top : rects.length > 0 ? rects[rects.length - 1].bottom : all[i].top;
    sc.scrollTop += all[i].top - sc.getBoundingClientRect().top + Math.max(0, end - all[i].top) * frac;
    return true;
  };
  const leaderId = () => document.querySelector('.sv-pane.sv-lead')?.dataset.pane ?? null;
  const stats = (xs) => {
    const s = [...xs].sort((a, b) => a - b);
    const r = (x) => (x == null ? null : Math.round(x * 10) / 10);
    return { n: s.length, p50: r(s[Math.floor(0.5 * (s.length - 1))]), p95: r(s[Math.floor(0.95 * (s.length - 1))]), max: r(s[s.length - 1]) };
  };
  /** Closes everything and opens one reader with these parameters; waits for \`count\` panes. */
  const openReader = async (params, count) => {
    const q = await qa();
    if (q.settings().uiLang !== 'en') { q.run('lang-en'); await waitFor(() => document.documentElement.lang === 'en', 5000, 'English UI'); }
    q.closeAll();
    await sleep(250);
    const { passage, ...rest } = params;
    q.setPassage('A', passage);
    const id = q.open('reader', rest);
    if (count > 1) await waitFor(() => document.querySelectorAll('.sv-pane[data-pane]').length === count, 20000, count + ' panes');
    await settle(20000, 800);
    return id;
  };
  /**
   * Scrolls the leader by \`step\` px once per animation frame for \`frames\` frames: frame intervals,
   * time from each leader scroll event to each follower scroll event (lag), frames in which a coupled
   * follower did not move although the leader did (stalled).
   */
  const drive = async (leaderPane, followerPanes, frames, step) => {
    // A hidden window (screen locked) or a throttled one (screen off) gets no animation frames:
    // nothing to measure (and the frame loop below would never end).
    if (document.hidden || !(await new Promise((done) => { requestAnimationFrame(() => done(true)); setTimeout(() => done(false), 1500); }))) return null;
    const leader = paneScroll(leaderPane);
    const followers = followerPanes.map((id) => [id, paneScroll(id)]).filter(([, el]) => el);
    touch(leader);
    await sleep(50);
    const intervals = [];
    const lags = [];
    let lastLeaderEvent = null;
    const onLeader = () => { lastLeaderEvent = performance.now(); };
    const onFollower = () => { if (lastLeaderEvent != null) lags.push(performance.now() - lastLeaderEvent); };
    leader.addEventListener('scroll', onLeader, { passive: true });
    for (const [, el] of followers) el.addEventListener('scroll', onFollower, { passive: true });
    let stalled = 0;
    let held = 0;
    // A follower in running text stands still by design while the leader passes a verse that
    // starts on the same line as the next one there (syncOffset.ts: equal tops): no stall.
    const sharesLine = (el) => { const keys = topKeys(el); return keys.length > 1 && keys.includes(topKey(leader)); };
    let prevTop = leader.scrollTop;
    let prevF = followers.map(([, el]) => el.scrollTop);
    let last = null;
    const t0 = performance.now();
    await new Promise((done) => {
      let n = 0;
      const tick = (t) => {
        if (last != null) intervals.push(t - last);
        last = t;
        // The previous frame's leader movement must have reached every follower by now.
        if (n > 1 && leader.scrollTop !== prevTop) {
          const now = followers.map(([, el]) => el.scrollTop);
          const still = followers.filter((f, i) => now[i] === prevF[i]);
          if (still.some(([, el]) => !sharesLine(el))) stalled += 1;
          else if (still.length > 0) held += 1;
          prevF = now;
        } else prevF = followers.map(([, el]) => el.scrollTop);
        prevTop = leader.scrollTop;
        if (n++ >= frames || performance.now() - t0 > 60000) return done();
        leader.scrollTop += step;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    leader.removeEventListener('scroll', onLeader);
    for (const [, el] of followers) el.removeEventListener('scroll', onFollower);
    return { frames: intervals.length, interval: stats(intervals), lag: stats(lags), stalled, held };
  };
  /**
   * Rests: the leader is put on \`keys\` one after the other (alternating leaders when several are
   * given); after each rest the top verse of every coupled pane must be the leader's.
   */
  const rests = async (leaders, keys, others) => {
    const out = [];
    for (let i = 0; i < keys.length; i++) {
      const lead = leaders[i % leaders.length];
      const sc = paneScroll(lead);
      touch(sc);
      scrollToKey(sc, keys[i], 0.35 + 0.3 * ((i * 7) % 10) / 10);
      await sleep(1200);
      const want = topKey(sc, keys[i]);
      const got = Object.fromEntries(others.filter((id) => id !== lead).map((id) => [id, topKey(paneScroll(id), want)]));
      out.push({ lead, key: keys[i], want, got, ok: want === keys[i] && Object.values(got).every((k) => k === want) });
    }
    return out;
  };
`;

/** Page helpers of the differences flow (CW1b), after SV. */
const DIFF = String.raw`
  /** The difference badge in a pane's bar, or a parallel column's head. */
  const badge = (id) => paneEl(id)?.querySelector('.sv-bar .rd-diff-badge')?.textContent ?? null;
  const headBadge = (code) => document.querySelector('.rd-par-head .rd-diff-badge') && [...document.querySelectorAll('.rd-par-head')].find((h) => h.firstChild?.textContent === code)?.querySelector('.rd-diff-badge')?.textContent;
  const countOf = (b) => Number((/^≠ (\d+)$/.exec(b ?? '') || [])[1] ?? NaN);
  /** The painted marks: text, kind, and where (pane id; parallel column). */
  const marked = () => {
    const out = [];
    for (const [name, kind] of [['sz-diff-word', 'word'], ['sz-diff-lemma', 'lemma']]) {
      const h = CSS.highlights.get(name);
      if (!h) continue;
      for (const r of h) {
        const el = r.startContainer.parentElement;
        const pane = el?.closest('.sv-pane[data-pane]')?.dataset.pane ?? (mainScroll()?.contains(el) ? 'main' : null);
        out.push({ kind, text: r.toString(), pane, column: el?.closest('.rd-par-cell')?.dataset.version ?? null, inVerse: !!el?.closest('[data-ctx="verse"]') });
      }
    }
    return out;
  };
  const summary = (list, by) => {
    const out = {};
    for (const m of list) {
      const k = (m[by] ?? '?') + ':' + m.kind;
      (out[k] ??= []).push(m.text);
    }
    return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, { n: v.length, first: v.slice(0, 6) }]));
  };
  /** Clicks the HTML menu entry whose text starts with the label. */
  const pick = async (label) => {
    const menu = await waitFor(() => document.querySelector('[role="menu"]'), 8000, 'the menu');
    await sleep(250);
    const item = [...menu.querySelectorAll('[role^="menuitem"]')].find((e) => (e.textContent || '').trim().startsWith(label));
    if (!item) throw new Error('no menu entry ' + label + ' in ' + [...menu.querySelectorAll('[role^="menuitem"]')].map((e) => e.textContent).join(' | '));
    click(item);
    await sleep(600);
  };
  const paramsOf = async (id) => (await qa()).panels().find((p) => p.id === id)?.params ?? {};
`;

/**
 * Page helpers of the work pane flow (PC4), after SV: every `get_work_section` call of the app is
 * recorded (time, section), `cite_work_quote` results by length, and `clipboard_write` is answered
 * by the QA bridge (`ipcWatch`, lengths recorded) so that no work text reaches the system pasteboard.
 */
const WORK = String.raw`
  // The app's IPC as the QA bridge watches it (src/ipc/invoke.ts): reads, quotes and copies by
  // length; a copy is answered there and never reaches the system pasteboard. The page cannot patch
  // Tauri's own invoke: the app's modules hold their own reference.
  const watch = async () => {
    const L = (await qa()).ipcWatch(true);
    if (!L) throw new Error('the app\'s IPC cannot be watched in this build');
    if (!L.scrolls) L.scrolls = [];
    return L;
  };
  const unwatch = async () => {
    (await qa()).ipcWatch(false);
  };
  /**
   * Continuous scroll of the main pane: the leader then runs on through Romans and a verse near a
   * chapter's end reaches the top (one chapter alone ends first). Returns whether it was on.
   */
  const continuous = async (on) => {
    const isOn = () => mainScroll()?.classList.contains('rd-continuous') ?? false;
    const was = isOn();
    if (was !== on) {
      const q = await qa();
      q.run('continuous-scroll');
      await waitFor(() => isOn() === on, 10000, 'continuous scroll ' + (on ? 'on' : 'off'));
      // Its notice would cover the panes (screenshots, pointer positions).
      q.clearNotice();
      await settle(10000, 800);
    }
    return was;
  };
  const strip = () => paneEl('p2')?.querySelector('.sv-work-cite') ?? null;
  const stripKey = () => Number(strip()?.dataset.key ?? NaN);
  const workRows = () => [...(paneEl('p2')?.querySelectorAll('.sv-work .wb-row') ?? [])];
`;

/** The number of panes and coupled follower ids of a layout. */
function ids(tree) {
  return tree.kind === 'pane' ? [tree.id] : tree.children.flatMap(ids);
}

/** 20 verse keys of a chapter, spread over its middle (continuous scroll leaves the edges alone). */
function spread(book, chapter, first, last, n = 20) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(book * 1_000_000 + chapter * 1000 + Math.round(first + ((last - first) * i) / (n - 1)));
  return out;
}

function load() {
  return loadavg()
    .map((x) => x.toFixed(2))
    .join(' ');
}

function report(label, value) {
  console.log(`split-view: ${label}: ${typeof value === 'string' ? value : JSON.stringify(value)}`);
}

/** Snapshot of the main window through the QA hook (macOS), into SOZZINI_SPLIT_SHOTS if set. */
async function snap(ctx, name) {
  const dir = process.env.SOZZINI_SPLIT_SHOTS;
  if (!dir) return null;
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${name}.png`);
  rmSync(file, { force: true });
  writeFileSync(join(ctx.qa, 'snap.txt'), `${file}\n`);
  for (let i = 0; i < 40 && !existsSync(file); i++) await sleep(250);
  return existsSync(file) ? file : null;
}

/** Edition codes of the run: built-in editions by code, the imported module by its title. */
async function editions(ctx) {
  if (ctx.shared.splitEditions) return ctx.shared.splitEditions;
  const r = await ctx.page(`
    const versions = await invoke('list_versions');
    const mods = await invoke('modules_list');
    return { codes: versions.map((v) => v.code), mods: mods.map((m) => ({ id: m.id, code: m.code, kind: m.kind, title: m.title })) };
  `);
  const has = (c) => r.codes.includes(c);
  const syn = r.mods.find((m) => m.kind === 'bible' && m.title === SYN_TITLE)?.code ?? null;
  const cmt = r.mods.find((m) => m.kind === 'commentary' && m.title === CMT_TITLE)?.id ?? null;
  const lxx = r.codes.find((c) => /^M_LXXG/.test(c)) ?? null;
  const e = { has, syn, cmt, lxx, codes: r.codes };
  if (syn && cmt != null) ctx.shared.splitEditions = e;
  return e;
}

const ROW = (e) => ({
  name: 'row',
  passage: { book: 43, chapter: 3 },
  version: 'LUT1912',
  tree: split('row', [pane('main'), pane('p2'), pane('p3')]),
  panes: panes([['p2', 'KJV'], ['p3', 'NES1904']]),
  keys: spread(43, 3, 4, 24),
  leaders: ['main', 'p2', 'main', 'p3'],
  e,
});
const COLUMN = (e) => ({
  name: 'column',
  passage: { book: 19, chapter: 119 },
  version: 'LUT1912',
  tree: split('column', [pane('main'), pane('p2'), pane('p3')]),
  panes: panes([['p2', 'KJV'], ['p3', e.lxx ?? 'VULG']]),
  keys: spread(19, 119, 20, 150),
  leaders: ['main', 'p2', 'main', 'p3'],
  e,
});
const MIXED = (e) => ({
  name: 'mixed 2 × 3',
  passage: { book: 43, chapter: 3 },
  version: 'LUT1912',
  tree: split('column', [split('row', [pane('main'), pane('p2'), pane('p3')]), split('row', [pane('p4'), pane('p5'), pane('p6')])]),
  panes: panes([['p2', 'KJV'], ['p3', 'NES1904'], ['p4', 'PLBG'], ['p5', e.syn ?? 'BSB'], ['p6', 'ELB1905']]),
  keys: spread(43, 3, 4, 24),
  leaders: ['main', 'p5', 'main', 'p4'],
  e,
});

/** Page snippet: opens `layout` and scrolls it, led by the main pane and then by a companion: `mainLeads`, `paneLeads`. */
const DRIVES = (layout, all) => `
    await openReader(${JSON.stringify({ passage: layout.passage, version: layout.version, split: { tree: layout.tree, panes: layout.panes } })}, ${all.length});
    const all = ${JSON.stringify(all)};
    const shown = Object.fromEntries(all.map((id) => [id, keysOf(paneScroll(id)).length]));
    mainScroll().scrollTop = 0;
    await sleep(700);
    const mainLeads = await drive('main', all.filter((id) => id !== 'main'), 240, 9);
    await sleep(700);
    // The companion drive starts at the top of the passage's chapter, not of the companion (which
    // shows the previous chapter above it): from there the one-chapter main pane would first load
    // the previous chapter and stand still meanwhile (QA2: 4–25 stalled frames, longer frames).
    if (mainLeads) { mainScroll().scrollTop = 0; await sleep(700); }
    const paneLeads = await drive('${layout.leaders[1]}', all.filter((id) => id !== '${layout.leaders[1]}'), 120, 9);
    if (paneLeads) await sleep(700);
`;

/** Scrolls `layout` again and returns the timings only (a limit was missed: see 'coupled scrolling'). */
async function drivesAgain(ctx, layout) {
  const r = await ctx.page(`${SV}${DRIVES(layout, ids(layout.tree))} return { mainLeads, paneLeads };`, 180000);
  report(`${layout.name}: measured again (load ${load()})`, r);
  return r;
}

/** One coupled-scrolling layout: per-frame drive (main, then a companion leads), then 20 rests. */
async function coupledLayout(ctx, layout) {
  const all = ids(layout.tree);
  const r = await ctx.page(
    `${SV}${DRIVES(layout, all)}
    // A drive may take the one-chapter main pane into a neighbour chapter (a companion shows its
    // neighbours, and main follows its leader across a chapter end): the rests start from the
    // layout's passage again, or main has none of their verses (QA2: 1 of 20 rests missed).
    if (mainLeads || paneLeads) await openReader(${JSON.stringify({ passage: layout.passage, version: layout.version, split: { tree: layout.tree, panes: layout.panes } })}, ${all.length});
    const checks = await rests(${JSON.stringify(layout.leaders)}, ${JSON.stringify(layout.keys)}, all);
    return { shown, mainLeads, paneLeads, checks };
  `,
    420000,
  );
  report(`${layout.name}: verses per pane`, r.shown);
  report(`${layout.name}: main leads (load ${load()})`, r.mainLeads ?? 'not measured: the window is hidden (screen locked), it gets no animation frames');
  report(`${layout.name}: ${layout.leaders[1]} leads`, r.paneLeads ?? 'not measured');
  const okCount = r.checks.filter((c) => c.ok).length;
  report(`${layout.name}: rests`, `${okCount} of ${r.checks.length} verse-exact`);
  ctx.check(`${layout.name}: every pane shows verses`, Object.values(r.shown).every((n) => n > 0), r.shown);
  ctx.check(`${layout.name}: top verse of every coupled pane = leader's at rest, 20 of 20`, okCount === r.checks.length && r.checks.length === 20, r.checks.filter((c) => !c.ok).slice(0, 4));
  if (r.mainLeads && r.paneLeads) ctx.check(`${layout.name}: followers move in every frame while the leader is scrolled`, r.mainLeads.stalled === 0 && r.paneLeads.stalled === 0, { main: r.mainLeads.stalled, pane: r.paneLeads.stalled });
  return r;
}

export default {
  area: 'split-view',
  covers: { panels: [], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'modules',
      platforms: MAC,
      steps: [
        {
          name: 'import a module with its own numbering and a commentary',
          async run(ctx) {
            const files = writeModules(join(ctx.work, 'split-modules'));
            if (!ctx.check('node:sqlite writes the synthetic modules', files != null)) return;
            await ctx.page('await qa(); return true;');
            writeFileSync(join(ctx.qa, 'drop.txt'), `${files.bible}\n${files.cmt}\n`);
            const r = await ctx.page(
              `
              const paths = ${JSON.stringify([files.bible, files.cmt])};
              const titles = ${JSON.stringify([SYN_TITLE, CMT_TITLE])};
              const installed = async () => (await invoke('modules_list')).filter((m) => titles.includes(m.title)).map((m) => m.title);
              // The drop approved both files (ADR 0009) and queued them in the module manager; install
              // what it has not installed yet, as its Install button does.
              await sleep(1500);
              const out = [];
              for (const [i, path] of paths.entries()) {
                if ((await installed()).includes(titles[i])) { out.push({ path: i, via: 'module manager' }); continue; }
                let staged = null;
                for (let k = 0; k < 40 && !staged; k++) {
                  try { staged = await invoke('modules_stage', { path }); } catch { await sleep(250); }
                }
                if (!staged) { out.push({ path: i, error: 'not staged' }); continue; }
                try {
                  const m = await invoke('modules_commit', { token: staged.token, index: 0 });
                  out.push({ path: i, code: m.code });
                } catch (e) {
                  out.push({ path: i, error: String(e && e.message || e).slice(0, 80) });
                  await invoke('modules_discard', { token: staged.token }).catch(() => undefined);
                }
              }
              (await qa()).closeAll();
              return { out, installed: await installed() };
            `,
              60000,
            );
            const e = await editions(ctx);
            ctx.check('the synthetic Bible is installed', e.syn != null, r);
            ctx.check('the synthetic commentary is installed', e.cmt != null, r);
            report('editions', { syn: e.syn, cmt: e.cmt, lxx: e.lxx, nes: e.has('NES1904'), rp: e.has('RP2018'), wlc: e.has('WLC'), tr: e.has('TR1550') });
          },
        },
      ],
    },
    {
      name: 'layouts',
      steps: [
        {
          name: 'split right and down up to six panes, presets, rotate',
          async run(ctx) {
            const r = await ctx.page(
              `${SV}
              const id = await openReader({ passage: { book: 43, chapter: 3 }, version: 'KJV' }, 1);
              const q = await qa();
              const count = () => document.querySelectorAll('.sv-pane[data-pane]').length;
              const counts = [];
              for (let i = 0; i < 6; i++) { await runAction(i % 2 ? 'split-down' : 'split-right'); await sleep(400); counts.push(count()); }
              const boxes = () => paneIds().map((p) => { const el = paneEl(p); return { p, x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight }; });
              const presets = {};
              for (const name of ['row2', 'row3', 'column2', 'grid4', 'oneTwo']) {
                await runAction('split-preset-' + name);
                await sleep(500);
                presets[name] = boxes();
              }
              await runAction('split-preset-row2');
              await sleep(400);
              const before = boxes();
              await runAction('split-rotate');
              await sleep(400);
              const after = boxes();
              const params = q.panels().find((p) => p.id === id)?.params;
              return { counts, presets, before, after, dir: params?.split?.tree?.dir };
            `,
              240000,
            );
            ctx.check('split right / down adds a pane each time, at most six', JSON.stringify(r.counts) === JSON.stringify([2, 3, 4, 5, 6, 6]), r.counts);
            const same = (xs, k) => xs.every((b) => Math.abs(b[k] - xs[0][k]) <= 1);
            const p = r.presets;
            ctx.check('preset 2 side by side', p.row2.length === 2 && same(p.row2, 'y') && p.row2[1].x > p.row2[0].x, p.row2);
            ctx.check('preset 3 side by side', p.row3.length === 3 && same(p.row3, 'y') && same(p.row3, 'h'), p.row3);
            ctx.check('preset 2 stacked', p.column2.length === 2 && same(p.column2, 'x') && p.column2[1].y > p.column2[0].y, p.column2);
            ctx.check('preset 2 × 2', p.grid4.length === 4 && new Set(p.grid4.map((b) => b.x)).size === 2 && new Set(p.grid4.map((b) => b.y)).size === 2, p.grid4);
            const [whole, a, b] = p.oneTwo;
            ctx.check('preset 1 + 2 stacked', p.oneTwo.length === 3 && whole.h > a.h && a.x === b.x && a.x > whole.x && a.y !== b.y, p.oneTwo);
            ctx.check('rotate turns side by side into stacked', same(r.before, 'y') && same(r.after, 'x') && r.dir === 'column', { before: r.before, after: r.after });
          },
        },
        {
          name: 'sashes move with pointer and keyboard; the minimum-size flip is render-only',
          async run(ctx) {
            const r = await ctx.page(
              `${SV}
              const id = await openReader({ passage: { book: 43, chapter: 3 }, version: 'KJV', split: ${JSON.stringify({ tree: split('row', [pane('main'), pane('p2'), pane('p3')]), panes: panes([['p2', 'LUT1912'], ['p3', 'PLBG']]) })} }, 3);
              const q = await qa();
              const sizes = () => q.panels().find((p) => p.id === id)?.params?.split?.tree?.sizes?.map((s) => Math.round(s * 1000) / 1000);
              const sash = document.querySelector('.sv-sash');
              const s0 = sizes();
              const r = sash.getBoundingClientRect();
              const x = r.left + r.width / 2, y = r.top + r.height / 2;
              const ev = (type, dx) => sash.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: x + dx, clientY: y, button: 0, buttons: type === 'pointerup' ? 0 : 1 }));
              ev('pointerdown', 0); ev('pointermove', 40); ev('pointermove', 80); ev('pointerup', 80);
              await sleep(400);
              const s1 = sizes();
              sash.focus();
              key(sash, 'ArrowLeft', { code: 'ArrowLeft' });
              key(sash, 'ArrowLeft', { code: 'ArrowLeft' });
              await sleep(400);
              const s2 = sizes();
              const label = sash.getAttribute('aria-label'), role = sash.getAttribute('role'), tab = sash.tabIndex;
              // Narrow the view below three minimum widths: the row shows stacked, the saved tree stays a row.
              const root = svRoot();
              const saved = JSON.stringify(q.panels().find((p) => p.id === id)?.params?.split);
              const ys = () => paneIds().map((p) => paneEl(p).offsetTop);
              const level = (a) => new Set(a).size === 1;
              // The view measures itself with a ResizeObserver, which runs only in rendering updates:
              // a hidden window (screen locked) has none, a throttled one (screen off) gets no frame.
              const painting = !document.hidden && (await new Promise((done) => { requestAnimationFrame(() => done(true)); setTimeout(() => done(false), 1500); }));
              if (!painting) return { s0, s1, s2, label, role, tab, hidden: true };
              const wide = ys();
              // The view itself, not its parent: the parent also holds the docked context rail (320 px),
              // which left the view 40 px, less than one pane (the row then stays a row by design).
              root.style.maxWidth = '360px';
              // Observer and render take a while on a loaded machine: wait for the flip, not a fixed time.
              await waitFor(() => !level(ys()), 8000, 'the stacked row').catch(() => null);
              const narrow = ys();
              const savedNarrow = JSON.stringify(q.panels().find((p) => p.id === id)?.params?.split);
              root.style.maxWidth = '';
              await waitFor(() => level(ys()), 8000, 'the row again').catch(() => null);
              const back = ys();
              return { s0, s1, s2, label, role, tab, wide, narrow, back, sameSaved: saved === savedNarrow };
            `,
              240000,
            );
            ctx.check('a sash drag moves the border and is saved', r.s1 && r.s0 && r.s1[0] > r.s0[0], { before: r.s0, after: r.s1 });
            ctx.check('arrow keys on a focused sash move it', r.s2 && r.s2[0] < r.s1[0], { before: r.s1, after: r.s2 });
            ctx.check('sashes are labelled separators in the tab order', r.role === 'separator' && !!r.label && r.tab >= 0, { role: r.role, label: r.label, tab: r.tab });
            if (r.hidden) {
              report('minimum-size flip', 'not checked: the window gets no rendering updates (screen locked or off), it runs no ResizeObserver');
              return;
            }
            const flat = (ys) => new Set(ys).size === 1;
            ctx.check('narrowed below the minimum widths, the row shows stacked', flat(r.wide) && !flat(r.narrow), { wide: r.wide, narrow: r.narrow });
            ctx.check('widened again, the saved orientation returns', flat(r.back), r.back);
            ctx.check('the flip never changes the saved layout', r.sameSaved === true);
          },
        },
      ],
    },
    {
      name: 'coupled scrolling',
      steps: [
        {
          name: 'one-pane baseline',
          async run(ctx) {
            const r = await ctx.page(
              `${SV}
              await openReader({ passage: { book: 43, chapter: 3 }, version: 'LUT1912' }, 1);
              const sc = document.querySelector('.rd-scrollwrap > .rd-scroll');
              if (document.hidden) return { split: !!document.querySelector('.sv-root'), interval: null };
              sc.scrollTop = 0;
              await sleep(600);
              const intervals = [];
              let last = null;
              await new Promise((done) => { let n = 0; const tick = (t) => { if (last != null) intervals.push(t - last); last = t; if (n++ >= 240) return done(); sc.scrollTop += 9; requestAnimationFrame(tick); }; requestAnimationFrame(tick); });
              return { split: !!document.querySelector('.sv-root'), interval: stats(intervals) };
            `,
              90000,
            );
            ctx.shared.splitBaseline = r.interval;
            report(`one pane baseline (load ${load()})`, r.interval ?? 'not measured: the window is hidden (screen locked), it gets no animation frames');
            ctx.check('one pane: no split view in the DOM', r.split === false);
          },
        },
        ...['row', 'column', 'mixed'].map((which) => ({
          name: `${which} layout`,
          async run(ctx) {
            const e = await editions(ctx);
            const layout = which === 'row' ? ROW(e) : which === 'column' ? COLUMN(e) : MIXED(e);
            const r = await coupledLayout(ctx, layout);
            const base = ctx.shared.splitBaseline;
            const frame = 1000 / 60;
            if (!r.mainLeads || !r.paneLeads) return;
            // Frame intervals: the split view adds no dropped frames a single reader does not have
            // (ADR 0012 spike method); lag: followers move within one frame of the leader's scroll event.
            // Other work on the machine only ever makes a frame longer: a drive over a limit is
            // measured up to twice more, and its best result counts. A slow split view stays slow.
            const limit = Math.max(base?.p95 ?? 0, frame) + FRAME_SLACK;
            const sides = [['main leads', 'mainLeads'], [`${layout.leaders[1]} leads`, 'paneLeads']];
            const runs = [r];
            const best = (side, value) => Math.min(...runs.map((x) => value(x[side]) ?? Infinity));
            const interval = (m) => m?.interval.p95;
            const lag = (m) => (m && m.lag.n > 0 ? m.lag.p95 : null);
            const over = () => sides.some(([, side]) => best(side, interval) > limit || best(side, lag) > frame);
            while (over() && runs.length < 3) runs.push(await drivesAgain(ctx, layout));
            for (const [who, side] of sides) {
              const p95 = best(side, interval);
              const behind = best(side, lag);
              ctx.check(`${layout.name}, ${who}: frame interval p95 within the one-pane baseline (+${FRAME_SLACK} ms)`, base && p95 <= limit, { runs: runs.map((x) => x[side]?.interval), baseline: base }, { p95, limit, baseline: base?.p95, runs: runs.length });
              ctx.check(`${layout.name}, ${who}: follower lag p95 ≤ one frame`, behind <= frame, runs.map((x) => x[side]?.lag), { lag: behind, frame, runs: runs.length });
            }
          },
        })),
      ],
    },
    {
      name: 'versification',
      steps: [
        {
          name: '§3.5 cases align to the counterpart or hold the pane still',
          async run(ctx) {
            const e = await editions(ctx);
            // [leader key at rest, follower top verse expected] (KJV canon ids; plan §3.5, PC1 table
            // src/core/split/versification.test.ts). The Septuagint has no verse_map rows for KJV
            // Psalms 9/10/51/114–116/147 (content finding of ADR 0012): those cases use the Vulgate.
            const cases = [
              { name: 'Psalm 51 title: LUT1912 1–2 = KJV superscription', version: 'LUT1912', passage: { book: 19, chapter: 51 }, follower: 'KJV', rests: [[19051000, 19051000], [19051001, 19051001]] },
              { name: 'Malachi 3:19–24 LUT1912 = 4:1–6 KJV', version: 'LUT1912', passage: { book: 39, chapter: 3 }, follower: 'KJV', rests: [[39004002, 39004002]] },
              { name: 'Malachi 4 KJV = 3:19–24 LUT1912', version: 'KJV', passage: { book: 39, chapter: 4 }, follower: 'LUT1912', rests: [[39004003, 39004003]] },
              { name: '3 John 14/15: two LUT1912 verses on one KJV key', version: 'LUT1912', passage: { book: 64, chapter: 1 }, follower: 'KJV', rests: [[64001014, 64001014]] },
              { name: 'Romans 16:25–27 after 14:23 (RP2018): KJV holds at 14:23', version: 'RP2018', passage: { book: 45, chapter: 14 }, follower: 'KJV', rests: [[45016026, 45014023]] },
              { name: '1 John 5:7–8 TR1550 = NES1904', version: 'TR1550', passage: { book: 62, chapter: 5 }, follower: 'NES1904', rests: [[62005007, 62005007], [62005008, 62005008]] },
              { name: 'Acts 8:37 absent in NES1904: it holds at 8:36', version: 'KJV', passage: { book: 44, chapter: 8 }, follower: 'NES1904', rests: [[44008037, 44008036], [44008038, 44008038]] },
              { name: 'Septuagint Psalm 11 = 10', version: 'KJV', passage: { book: 19, chapter: 11 }, follower: e.lxx ?? 'VULG', rests: [[19011004, 19011004]] },
              { name: 'Vulgate Psalm 9 = KJV Psalm 10', version: 'KJV', passage: { book: 19, chapter: 10 }, follower: 'VULG', rests: [[19010005, 19010005]] },
              { name: 'Vulgate Psalms 114–115 = KJV Psalm 116', version: 'KJV', passage: { book: 19, chapter: 116 }, follower: 'VULG', rests: [[19116010, 19116010]] },
              { name: 'Joel 2:28–32 KJV = WLC 3:1–5', version: 'KJV', passage: { book: 29, chapter: 2 }, follower: 'WLC', rests: [[29002030, 29002030]] },
              ...(e.syn
                ? [
                    { name: 'imported module with its own numbering: Malachi', version: 'KJV', passage: { book: 39, chapter: 4 }, follower: e.syn, rests: [[39004002, 39004002]] },
                    { name: 'imported module with its own numbering: Joel', version: 'KJV', passage: { book: 29, chapter: 2 }, follower: e.syn, rests: [[29002030, 29002030]] },
                  ]
                : []),
            ];
            for (const c of cases) {
              if (!e.has(c.version) || (!e.has(c.follower) && !String(c.follower).startsWith('U_'))) {
                ctx.check(`${c.name}: editions present`, false, { leader: c.version, follower: c.follower });
                continue;
              }
              // The leader and the follower are companion panes: they scroll on through the neighbour
              // chapters, where the main pane (its chapter only) stops at the chapter's end.
              const r = await ctx.page(
                `${SV}
                await openReader(${JSON.stringify({ passage: c.passage, version: c.version, split: { tree: split('row', [pane('main'), pane('p2'), pane('p3')]), panes: panes([['p2', c.version], ['p3', c.follower]]) } })}, 3);
                await waitFor(() => keysOf(paneScroll('p2')).length > 0 && keysOf(paneScroll('p3')).length > 0, 20000, 'leader and follower show verses');
                await sleep(1500);
                const out = [];
                for (const [key, want] of ${JSON.stringify(c.rests)}) {
                  const sc = paneScroll('p2');
                  touch(sc);
                  const found = scrollToKey(sc, key, 0.5);
                  await sleep(1800);
                  out.push({ key, want, found, leader: topKey(sc, key), got: topKey(paneScroll('p3'), want), lead: leaderId() });
                }
                return out;
              `,
                180000,
              );
              for (const x of r) ctx.check(`${c.name}: ${x.key} → ${x.want}`, x.found && x.leader === x.key && x.got === x.want, x);
            }
            const gap = await ctx.page(
              `${SV}
              await openReader(${JSON.stringify({ passage: { book: 19, chapter: 23 }, version: 'KJV', split: { tree: split('row', [pane('main'), pane('p2')]), panes: panes([['p2', 'NES1904']]) } })}, 2);
              await sleep(1500);
              return paneEl('p2').querySelector('.sv-missing')?.textContent ?? null;
            `,
              120000,
            );
            ctx.check('a pane without the chapter says "Not in this edition"', /not in this edition/i.test(gap ?? ''), gap);
          },
        },
      ],
    },
    {
      name: 'decoupling, leader, primary pane, labels',
      steps: [
        {
          name: 'decouple, jump, re-couple, synchronise all; leader rules; ownership; announcements',
          async run(ctx) {
            const r = await ctx.page(
              `${SV}
              const id = await openReader(${JSON.stringify({ passage: { book: 43, chapter: 3 }, version: 'LUT1912', split: { tree: split('row', [pane('main'), pane('p2'), pane('p3')]), panes: panes([['p2', 'KJV'], ['p3', 'PLBG']]) } })}, 3);
              const q = await qa();
              const out = {};
              const live = () => (svRoot().querySelector('[aria-live="polite"]')?.textContent ?? '').replace(/\u200b/g, '');
              out.labels = Object.fromEntries(paneIds().map((p) => [p, paneEl(p).getAttribute('aria-label')]));
              out.mainLabel = mainScroll().getAttribute('aria-label');
              // Decouple pane 3 with its chain button.
              const chain = (p) => paneEl(p).querySelector('.sv-chain');
              click(chain('p3'));
              await sleep(1200);
              out.p3Pressed = chain('p3').getAttribute('aria-pressed');
              out.announceDecoupled = live();
              out.p3Label = paneEl('p3').getAttribute('aria-label');
              // The leader moves: pane 2 follows, pane 3 holds.
              const p3Top = paneScroll('p3').scrollTop;
              touch(mainScroll());
              scrollToKey(mainScroll(), 43003020, 0.5);
              await sleep(1500);
              out.followsWhileDecoupled = { p2: topKey(paneScroll('p2')), p3Held: paneScroll('p3').scrollTop === p3Top };
              // Pane 3 changes chapter on its own: the link group and the other panes stay.
              click(paneEl('p3').querySelector('button[aria-label="Next chapter in this pane"]'));
              await sleep(2500);
              const place = (p) => paneEl(p).querySelector('.sv-place')?.textContent ?? '';
              out.ownChapter = { group: q.passage('A'), place: place('p3'), mainTop: topKey(mainScroll()) };
              // A passage jump from another panel (the lexicon, the palette) moves the coupled panes only.
              q.setPassage('A', { book: 43, chapter: 5 });
              await sleep(3000);
              out.jump = { main: place('main'), p2: place('p2'), p3: place('p3') };
              // Re-coupling aligns pane 3 once (the main pane rests on a verse inside John 5).
              touch(mainScroll());
              scrollToKey(mainScroll(), 43005010, 0.5);
              await sleep(1500);
              click(chain('p3'));
              await sleep(3000);
              out.recoupled = { pressed: chain('p3').getAttribute('aria-pressed'), announce: live(), main: topKey(mainScroll()), p3: topKey(paneScroll('p3')) };
              // "Synchronise all panes" couples every pane.
              click(chain('p2'));
              click(chain('p3'));
              await sleep(1500);
              touch(mainScroll());
              scrollToKey(mainScroll(), 43005014, 0.5);
              await sleep(1500);
              await runAction('split-sync-all');
              await sleep(3000);
              out.syncAll = { p2: chain('p2').getAttribute('aria-pressed'), p3: chain('p3').getAttribute('aria-pressed'), announce: live(), main: topKey(mainScroll()), t2: topKey(paneScroll('p2')), t3: topKey(paneScroll('p3')) };
              // Leader rules: wheel, keyboard, pointer, a find match; programmatic scrolls never lead.
              touch(paneScroll('p2'));
              await sleep(300);
              out.wheel = leaderId();
              paneScroll('p3').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', bubbles: true }));
              await sleep(300);
              out.keyboard = leaderId();
              mainScroll().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 3 }));
              await sleep(300);
              out.pointer = leaderId();
              paneScroll('p2').scrollTop += 120;
              paneScroll('p3').scrollTop += 160;
              await sleep(1500);
              out.programmatic = leaderId();
              enter(paneScroll('p2'));
              await sleep(300);
              await runAction('find-in-panel');
              const input = await waitFor(() => paneEl('p2').querySelector('.find-bar input'), 10000, 'the find bar of pane 2');
              setValue(input, 'Jesus');
              await sleep(800);
              key(input, 'Enter', { code: 'Enter' });
              await sleep(1500);
              out.find = { leader: leaderId(), inPane: !!paneEl('p2').querySelector('.find-bar'), mainBar: !!document.querySelector('.rd-scrollwrap .find-bar') };
              key(input, 'Escape', { code: 'Escape' });
              await sleep(500);
              // Only the primary pane writes the link group and history.
              const params0 = q.panels().find((p) => p.id === id)?.params;
              const group0 = q.passage('A');
              click(chain('p3'));
              await sleep(800);
              click(paneEl('p3').querySelector('button[aria-label="Next chapter in this pane"]'));
              await sleep(2500);
              const params1 = q.panels().find((p) => p.id === id)?.params;
              out.ownership = { group: JSON.stringify(q.passage('A')) === JSON.stringify(group0), history: JSON.stringify(params0?.history ?? null) === JSON.stringify(params1?.history ?? null) };
              // Keyboard: F6 / ⌥⌘] cycles the panes (focus and the active mark), ⌥⌘L toggles coupling.
              enter(mainScroll());
              await runAction('split-next-pane');
              await sleep(600);
              out.cycle = { active: document.querySelector('.sv-pane.sv-active')?.dataset.pane, focus: document.activeElement === paneScroll('p2') };
              await runAction('split-toggle-coupling');
              await sleep(1200);
              out.toggleKey = { pressed: chain('p2').getAttribute('aria-pressed'), announce: live() };
              return out;
            `,
              420000,
            );
            ctx.check('panes are labelled "Pane n of 3, edition, coupled"', /^Pane 2 of 3, KJV.*, coupled$/.test(r.labels.p2 ?? '') && /^Pane 3 of 3, PLBG.*, coupled$/.test(r.labels.p3 ?? ''), r.labels);
            ctx.check('the main pane is labelled with its place in the split view', /^Main pane, Pane 1 of 3, LUT1912/.test(r.mainLabel ?? ''), r.mainLabel);
            ctx.check('the chain button decouples and says so (aria-pressed, announcement, label)', r.p3Pressed === 'false' && r.announceDecoupled === 'Pane 3 decoupled' && /decoupled$/.test(r.p3Label ?? ''), { pressed: r.p3Pressed, announce: r.announceDecoupled, label: r.p3Label });
            ctx.check('a decoupled pane holds while the coupled ones follow', r.followsWhileDecoupled.p2 === 43003020 && r.followsWhileDecoupled.p3Held, r.followsWhileDecoupled);
            ctx.check('a decoupled pane changes chapter on its own; link group and main pane stay', r.ownChapter.group.chapter === 3 && / 4$/.test(r.ownChapter.place) && r.ownChapter.mainTop === 43003020, r.ownChapter);
            // Book names come in each pane's edition language ("John 5", "Jana 4"): the chapter decides.
            ctx.check('a passage jump moves only the coupled panes', / 5$/.test(r.jump.main) && / 5$/.test(r.jump.p2) && / 4$/.test(r.jump.p3), r.jump);
            ctx.check('re-coupling aligns the pane once and says so', r.recoupled.pressed === 'true' && r.recoupled.announce === 'Pane 3 coupled' && r.recoupled.p3 === r.recoupled.main, r.recoupled);
            ctx.check('"Synchronise all panes" couples and aligns every pane', r.syncAll.p2 === 'true' && r.syncAll.p3 === 'true' && r.syncAll.announce === 'All panes synchronised' && r.syncAll.t2 === r.syncAll.main && r.syncAll.t3 === r.syncAll.main, r.syncAll);
            ctx.check('the leader is the pane touched last: wheel, keyboard, pointer', r.wheel === 'p2' && r.keyboard === 'p3' && r.pointer === 'main', { wheel: r.wheel, keyboard: r.keyboard, pointer: r.pointer });
            ctx.check('programmatic scrolls never make a follower the leader', r.programmatic === 'main', r.programmatic);
            ctx.check('⌘F in a pane opens its own find bar; a find match makes it the leader', r.find.inPane && !r.find.mainBar && r.find.leader === 'p2', r.find);
            ctx.check('a decoupled pane writes neither the link group nor the history', r.ownership.group && r.ownership.history, r.ownership);
            ctx.check('the pane cycle key moves focus and the active mark to the next pane', r.cycle.active === 'p2' && r.cycle.focus, r.cycle);
            ctx.check('the coupling key toggles the active pane and announces it', r.toggleKey.pressed === 'false' && r.toggleKey.announce === 'Pane 2 decoupled', r.toggleKey);
          },
        },
        {
          name: 'context menu of a pane: its edition, the pane entries',
          async run(ctx) {
            const r = await ctx.page(
              `${SV}
              await openReader(${JSON.stringify({ passage: { book: 43, chapter: 3 }, version: 'LUT1912', split: { tree: split('row', [pane('main'), pane('p2')]), panes: panes([['p2', 'KJV']]) } })}, 2);
              // The HTML menu: a native one would block the window until it is dismissed.
              (await qa()).htmlMenus(true);
              const verse = paneScroll('p2').querySelector('[data-ctx="verse"][data-canon="43003016"]');
              const rect = verse.getClientRects()[0];
              verse.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect.left + 4, clientY: rect.top + 4, button: 2 }));
              const menu = await waitFor(() => document.querySelector('[role="menu"]'), 8000, 'the context menu');
              await sleep(300);
              const items = [...menu.querySelectorAll('[role^="menuitem"]')].map((e) => (e.textContent || '').trim());
              key(menu, 'Escape', { code: 'Escape' });
              await sleep(300);
              (await qa()).htmlMenus(false);
              return items;
            `,
              120000,
            );
            ctx.check('the menu of a pane verse offers the pane entries', ['Coupled to the other panes', 'Synchronise this pane', 'Maximise pane', 'Close pane'].every((t) => r.some((x) => x.includes(t))), r);
            ctx.check('the parallel mode is not offered in a pane', !r.some((x) => /parallel/i.test(x) && /mode|show/i.test(x)), r);
          },
        },
        {
          name: 'native menus: the split button and the pane menu run their entries',
          async run(ctx) {
            const r = await ctx.page(
              `${SV}
              await openReader({ passage: { book: 43, chapter: 3 }, version: 'KJV' }, 1);
              const q = await qa();
              const count = () => document.querySelectorAll('.sv-pane[data-pane]').length;
              // Native menus built for real (Tauri resources) and clicked through the action handed to
              // Tauri; not shown, a native menu would block the window. These entries have no run
              // function of their own: the menu's handler must still get the click (QA round 1, finding 1).
              q.nativeMenus(true);
              click(document.querySelector('.rd-split-btn'));
              await waitFor(() => q.nativeMenu(), 8000, 'the native split menu');
              const entries = q.nativeMenu().filter((e) => e !== 'separator').map((e) => ({ text: e.text, action: e.action }));
              q.nativeMenuPick(['Split right']);
              await waitFor(() => count() === 2, 8000, 'two panes');
              const afterSplit = count();
              const other = paneIds().find((p) => p !== 'main');
              q.nativeMenus(true);
              click(paneEl(other).querySelector('.sv-bar button[aria-label="Pane menu"]'));
              await waitFor(() => q.nativeMenu(), 8000, 'the native pane menu');
              q.nativeMenuPick(['Close pane']);
              await waitFor(() => count() < 2, 8000, 'the pane closed');
              q.nativeMenus(false);
              return { entries, afterSplit, afterClose: count() };
            `,
              120000,
            );
            ctx.check('every entry of the native split menu has an action', r.entries.length > 0 && r.entries.every((e) => e.action), r.entries);
            ctx.check('"Split right" of the native split menu adds a pane', r.afterSplit === 2, r);
            ctx.check('"Close pane" of the native pane menu closes it', r.afterClose < 2, r);
          },
        },
      ],
    },
    {
      name: 'parallel primary and commentary pane',
      platforms: MAC,
      steps: [
        {
          name: 'the aligned parallel grid as main pane and a Nestle 1904 pane follow each other',
          async run(ctx) {
            const r = await ctx.page(
              `${SV}
              await openReader(${JSON.stringify({ passage: { book: 43, chapter: 3 }, version: 'LUT1912', mode: 'parallel', parallel: ['LUT1912', 'RNT1630', 'KJV'], split: { tree: split('row', [pane('main'), pane('p2')], [0.66, 0.34]), panes: panes([['p2', 'NES1904']]) } })}, 2);
              await waitFor(() => rowsOf(mainScroll()).length > 0, 20000, 'the parallel grid');
              touch(mainScroll());
              scrollToKey(mainScroll(), 43003016, 0.5);
              await sleep(1500);
              const a = { main: topKey(mainScroll()), p2: topKey(paneScroll('p2')) };
              touch(paneScroll('p2'));
              scrollToKey(paneScroll('p2'), 43003024, 0.5);
              await sleep(1500);
              const b = { main: topKey(mainScroll()), p2: topKey(paneScroll('p2')) };
              return { a, b };
            `,
              180000,
            );
            ctx.check('pane 2 follows the grid’s top row verse-exactly', r.a.main === 43003016 && r.a.p2 === 43003016, r.a);
            ctx.check('the grid follows pane 2 when it leads', r.b.p2 === 43003024 && r.b.main === 43003024, r.b);
          },
        },
        {
          name: 'a commentary pane follows the leader’s verse',
          async run(ctx) {
            const e = await editions(ctx);
            if (!ctx.check('the synthetic commentary is there', e.cmt != null)) return;
            const r = await ctx.page(
              `${SV}
              await openReader(${JSON.stringify({ passage: { book: 43, chapter: 3 }, version: 'KJV', split: { tree: split('row', [pane('main'), pane('p2')]), panes: panes([['p2', `cmt:${e.cmt}`]]) } })}, 2);
              const cmt = () => paneEl('p2').querySelector('.sv-cmt');
              await waitFor(() => cmt()?.querySelector('[data-entry]'), 20000, 'the commentary entries');
              const at = async (key) => {
                touch(mainScroll());
                scrollToKey(mainScroll(), key, 0.5);
                await sleep(2500);
                const f = cmt().querySelector('.sv-cmt-item.focus');
                return { leader: topKey(mainScroll()), from: f ? Number(f.dataset.from) : null, to: f ? Number(f.dataset.to) : null, offset: f ? Math.round(f.getBoundingClientRect().top - cmt().getBoundingClientRect().top) : null, missing: paneEl('p2').querySelector('.sv-missing')?.textContent ?? null };
              };
              const v16 = await at(43003016);
              const v5 = await at(43003005);
              const v25 = await at(43003025);
              const option = [...paneEl('p2').querySelectorAll('select.sv-source optgroup option')].map((o) => o.value);
              const label = paneEl('p2').getAttribute('aria-label');
              // Decoupled, it keeps its place.
              click(paneEl('p2').querySelector('.sv-chain'));
              await sleep(1200);
              const top = cmt().scrollTop;
              const v12 = await at(43003012);
              return { v16, v5, v25, option, label, held: cmt().scrollTop === top && v12.from === null };
            `,
              240000,
            );
            ctx.check('the comment on the leader’s verse comes to the top', r.v16.leader === 43003016 && r.v16.from === 43003016 && r.v16.offset != null && Math.abs(r.v16.offset) <= 24, r.v16);
            ctx.check('a verse inside a passage comment: that comment', r.v5.from === 43003001 && r.v5.to === 43003008, r.v5);
            ctx.check('"No comment on this verse" where the module has none', r.v25.from === null && r.v25.missing === 'No comment on this verse', r.v25);
            ctx.check('commentary modules are offered as pane sources', r.option.includes(`cmt:${e.cmt}`), r.option);
            ctx.check('the commentary pane is labelled with its module', /^Pane 2 of 2, .*coupled$/.test(r.label ?? ''), r.label);
            ctx.check('decoupled, the commentary pane keeps its place', r.held, r);
          },
        },
      ],
    },
    {
      name: 'persistence and screenshots',
      platforms: MAC,
      steps: [
        {
          name: 'screenshots (light, dark)',
          async run(ctx) {
            const e = await editions(ctx);
            const shot = async (theme) => {
              await ctx.page(
                `${SV}
                const q = await qa();
                q.run('theme-${theme}');
                await openReader(${JSON.stringify({ passage: { book: 43, chapter: 3 }, version: 'LUT1912', split: { tree: split('row', [pane('main'), pane('p2'), pane('p3')]), panes: panes([['p2', 'KJV'], ['p3', e.cmt != null ? `cmt:${e.cmt}` : 'NES1904']]) } })}, 3);
                touch(mainScroll());
                scrollToKey(mainScroll(), 43003016, 0.1);
                await sleep(2500);
                enter(paneScroll('p2'));
                // Screenshots only: a hidden window keeps animations at their first frame.
                const st = document.createElement('style');
                st.id = 'qa-no-motion';
                st.textContent = '*, *::before, *::after { animation: none !important; transition: none !important; }';
                document.head.appendChild(st);
                await sleep(800);
                return true;
              `,
                180000,
              );
              const file = await snap(ctx, `split-view-${theme}`);
              await ctx.page(`document.getElementById('qa-no-motion')?.remove(); return true;`);
              return file;
            };
            const light = await shot('light');
            const dark = await shot('dark');
            if (light || dark) report('screenshots', { light, dark });
            await ctx.page(`(await qa()).run('theme-light'); return true;`);
          },
        },
        {
          name: 'layout, sources, modes, coupling and places survive a restart',
          async run(ctx) {
            const before = await ctx.page(
              `${SV}
              const id = await openReader(${JSON.stringify({ passage: { book: 43, chapter: 3 }, version: 'KJV', split: { tree: split('column', [pane('main'), split('row', [pane('p2'), pane('p3')])]), panes: panes([['p2', 'LUT1912'], ['p3', 'NES1904', { mode: 'interlinear' }]]) } })}, 3);
              click(paneEl('p2').querySelector('.sv-chain'));
              await sleep(1200);
              click(paneEl('p2').querySelector('button[aria-label="Next chapter in this pane"]'));
              await sleep(3000);
              const q = await qa();
              return JSON.stringify(q.panels().find((p) => p.id === id)?.params?.split ?? null);
            `,
              180000,
            );
            await sleep(2500);
            await ctx.restart('split view');
            const after = await ctx.page(
              `${SV}
              const q = await qa();
              await waitFor(() => document.querySelectorAll('.sv-pane[data-pane]').length === 3, 30000, 'three panes after the restart');
              await settle(20000, 800);
              const reader = q.panels().find((p) => p.kind === 'reader');
              return { split: JSON.stringify(reader?.params?.split ?? null), p2: paneEl('p2')?.querySelector('.sv-place')?.textContent ?? null, il: !!paneEl('p3')?.querySelector('.sv-scroll .rd-il, .sv-scroll [class*="il-"]') };
            `,
              180000,
            );
            const parsed = JSON.parse(before);
            ctx.check('the decoupled pane saved its own place', parsed?.panes?.p2?.coupled === false && parsed?.panes?.p2?.place?.chapter === 4, parsed?.panes?.p2);
            // The store writes the keys in its own order: compare the values.
            const canonical = (v) => (Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])])) : v);
            const same = JSON.stringify(canonical(JSON.parse(after.split))) === JSON.stringify(canonical(parsed));
            ctx.check('the split state is the same after the restart', same, { before, after: after.split });
            ctx.check('the decoupled pane shows its own place after the restart', /4$/.test(after.p2 ?? ''), after.p2);
          },
        },
      ],
    },
    {
      // Plan 1.0.0 §5.3 acceptance 2 (CW1b).
      name: 'differences against a base pane and column (CW1b)',
      platforms: MAC,
      steps: [
        {
          name: 'split view LUT1912 | ELB1905 | RNT1630 with LUT1912 as base marks the other panes',
          async run(ctx) {
            const r = await ctx.page(
              `${SV}${DIFF}
              const id = await openReader(${JSON.stringify({ passage: { book: 43, chapter: 1 }, version: 'LUT1912', diffBase: 'LUT1912', split: { tree: split('row', [pane('main'), pane('p2'), pane('p3')]), panes: panes([['p2', 'ELB1905'], ['p3', 'RNT1630']]) } })}, 3);
              await waitFor(() => badge('main') && badge('p2') && badge('p3'), 20000, 'the difference badges');
              await sleep(1000);
              const list = marked();
              const p3 = paneEl('p3').querySelector('.sv-bar .rd-diff-badge');
              return { id, badges: { main: badge('main'), p2: badge('p2'), p3: badge('p3') }, p3Kind: p3?.className ?? null, p3Title: p3?.getAttribute('title') ?? null, marks: summary(list, 'pane'), outside: list.filter((m) => !m.inVerse || !m.pane).length, base: (await paramsOf(id)).diffBase ?? null };
            `,
              180000,
            );
            report('differences in the split view', { badges: r.badges, marks: r.marks, p3: r.p3Kind });
            const m = (k) => r.marks[k]?.n ?? 0;
            ctx.check('the base pane says it is the base', r.badges.main === 'base', r.badges);
            ctx.check('ELB1905 marks words that differ from LUT1912', /^≠ \d+$/.test(r.badges.p2 ?? '') && m('p2:word') > 0, { badge: r.badges.p2, marks: r.marks['p2:word'] });
            // RNT1630 is the German Racovian New Testament: the same language, compared word by word.
            ctx.check('RNT1630 marks words that differ from LUT1912', /\bword\b/.test(r.p3Kind ?? '') && m('p3:word') > 0, { badge: r.badges.p3, kind: r.p3Kind, title: r.p3Title, marks: r.marks['p3:word'] });
            ctx.check('nothing is marked in the base pane', m('main:word') + m('main:lemma') === 0, r.marks);
            ctx.check('every mark lies inside a verse of a pane', r.outside === 0, r.outside);
            ctx.check('the base is saved in the panel parameters', r.base === 'LUT1912', r.base);
            ctx.shared.diffReader = r.id;
          },
        },
        {
          name: 'the options change the marks; the pane menu picks another base; View › Mark Differences toggles it',
          async run(ctx) {
            const r = await ctx.page(
              `${SV}${DIFF}
              const q = await qa();
              const id = ${JSON.stringify(ctx.shared.diffReader ?? null)} ?? q.panels().find((p) => p.kind === 'reader')?.id;
              q.activate(id);
              const loose = countOf(badge('p2'));
              q.updateParams(id, { diffOptions: { ignoreCase: false, ignorePunct: false, ignoreAccents: false, byLemma: false } });
              await waitFor(() => countOf(badge('p2')) !== loose, 8000, 'the count with case and punctuation');
              const strict = countOf(badge('p2'));
              q.updateParams(id, { diffOptions: undefined });
              await waitFor(() => countOf(badge('p2')) === loose, 8000, 'the count back');
              // The pane menu as the NATIVE menu: built with its Tauri resources and clicked through the
              // action handed to Tauri (not shown: a native menu would block the window). Entries without
              // a run function of their own must still reach the pane's handler (QA round 1, finding 1).
              q.nativeMenus(true);
              click(paneEl('p2').querySelector('.sv-bar button[aria-label="Pane menu"]'));
              await waitFor(() => q.nativeMenu(), 8000, 'the native pane menu');
              q.nativeMenuPick(['Mark differences against ELB1905']);
              await waitFor(() => badge('p2') === 'base', 8000, 'ELB1905 as base');
              await sleep(600);
              const swapped = { base: (await paramsOf(id)).diffBase, main: badge('main'), p2: badge('p2'), marks: summary(marked(), 'pane') };
              // A submenu entry: Comparison options › Ignore case (off: case now counts).
              q.nativeMenus(true);
              click(paneEl('p2').querySelector('.sv-bar button[aria-label="Pane menu"]'));
              await waitFor(() => q.nativeMenu(), 8000, 'the native pane menu');
              q.nativeMenuPick(['Comparison options', 'Ignore case']);
              await waitFor(() => (q.panels().find((p) => p.id === id)?.params.diffOptions ?? {}).ignoreCase === false, 8000, 'Ignore case off');
              const optionOff = { ignoreCase: q.panels().find((p) => p.id === id)?.params.diffOptions?.ignoreCase ?? null };
              q.updateParams(id, { diffOptions: undefined });
              q.nativeMenus(false);
              q.run('reader-diff-toggle');
              await waitFor(() => !document.querySelector('.rd-diff-badge'), 8000, 'marking off');
              await sleep(300);
              const off = { base: (await paramsOf(id)).diffBase ?? null, marks: marked().length };
              q.run('reader-diff-toggle');
              await waitFor(() => badge('main') === 'base', 8000, 'marking on against the primary edition');
              await sleep(600);
              const on = { base: (await paramsOf(id)).diffBase ?? null, p2: badge('p2'), marks: marked().length };
              return { loose, strict, swapped, optionOff, off, on };
            `,
              120000,
            );
            report('differences: options and menus', r);
            ctx.check('case and punctuation count when not ignored', r.strict > r.loose, { loose: r.loose, strict: r.strict });
            ctx.check('the native pane menu\'s submenu entry switches an option', r.optionOff.ignoreCase === false, r.optionOff);
            ctx.check('the pane menu makes ELB1905 the base', r.swapped.base === 'ELB1905' && r.swapped.p2 === 'base' && /^≠ \d+$/.test(r.swapped.main ?? '') && (r.swapped.marks['main:word']?.n ?? 0) > 0, r.swapped);
            ctx.check('View › Mark Differences switches the marking off', r.off.base === null && r.off.marks === 0, r.off);
            ctx.check('and on again, against the primary edition', r.on.base === 'LUT1912' && /^≠ \d+$/.test(r.on.p2 ?? '') && r.on.marks > 0, r.on);
          },
        },
        {
          name: 'the aligned parallel mode marks its columns against a base column',
          async run(ctx) {
            const r = await ctx.page(
              `${SV}${DIFF}
              const q = await qa();
              const id = await openReader(${JSON.stringify({ passage: { book: 43, chapter: 1 }, version: 'LUT1912', mode: 'parallel', parallel: ['LUT1912', 'ELB1905', 'RNT1630'], diffBase: 'LUT1912' })}, 1);
              await waitFor(() => document.querySelectorAll('.rd-par-head .rd-diff-badge').length === 3, 20000, 'three column badges');
              await sleep(1000);
              const heads = { LUT1912: headBadge('LUT1912'), ELB1905: headBadge('ELB1905'), RNT1630: headBadge('RNT1630') };
              const before = summary(marked(), 'column');
              // The column menu, native as well (built for real, clicked through its Tauri action).
              q.nativeMenus(true);
              const head = [...document.querySelectorAll('.rd-par-head')].find((h) => h.firstChild?.textContent === 'ELB1905');
              click(head.querySelector('.rd-diff-btn'));
              await waitFor(() => q.nativeMenu(), 8000, 'the native column menu');
              q.nativeMenuPick(['Mark differences against ELB1905']);
              await waitFor(() => headBadge('ELB1905') === 'base', 8000, 'ELB1905 as base');
              await sleep(600);
              q.nativeMenus(false);
              const after = { heads: { LUT1912: headBadge('LUT1912'), ELB1905: headBadge('ELB1905') }, marks: summary(marked(), 'column'), base: (await paramsOf(id)).diffBase };
              q.updateParams(id, { diffBase: 'LUT1912' });
              await waitFor(() => headBadge('LUT1912') === 'base', 8000, 'LUT1912 as base again');
              return { heads, before, after };
            `,
              120000,
            );
            report('differences in the parallel mode', r);
            const n = (k) => r.before[k]?.n ?? 0;
            ctx.check('the base column says it is the base', r.heads.LUT1912 === 'base', r.heads);
            ctx.check('ELB1905 marks words that differ from LUT1912', /^≠ \d+$/.test(r.heads.ELB1905 ?? '') && n('ELB1905:word') > 0, { head: r.heads.ELB1905, marks: r.before['ELB1905:word'] });
            ctx.check('RNT1630 marks words that differ from LUT1912', /^≠ \d+$/.test(r.heads.RNT1630 ?? '') && n('RNT1630:word') > 0, { head: r.heads.RNT1630, marks: r.before['RNT1630:word'] });
            ctx.check('nothing is marked in the base column', n('LUT1912:word') + n('LUT1912:lemma') === 0, r.before);
            ctx.check('the column menu makes ELB1905 the base', r.after.base === 'ELB1905' && r.after.heads.ELB1905 === 'base' && (r.after.marks['LUT1912:word']?.n ?? 0) > 0, r.after);
          },
        },
        {
          name: 'another language (KJV against LUT1912) marks by original word, in a pane and a column',
          async run(ctx) {
            const r = await ctx.page(
              `${SV}${DIFF}
              await openReader(${JSON.stringify({ passage: { book: 43, chapter: 1 }, version: 'LUT1912', diffBase: 'LUT1912', split: { tree: split('row', [pane('main'), pane('p2')]), panes: panes([['p2', 'KJV']]) } })}, 2);
              await waitFor(() => badge('p2'), 20000, 'the KJV badge');
              await sleep(1000);
              const pane = { badge: badge('p2'), kind: paneEl('p2').querySelector('.sv-bar .rd-diff-badge')?.className ?? null, marks: summary(marked(), 'pane') };
              await openReader(${JSON.stringify({ passage: { book: 43, chapter: 1 }, version: 'LUT1912', mode: 'parallel', parallel: ['LUT1912', 'KJV'], diffBase: 'LUT1912' })}, 1);
              await waitFor(() => headBadge('KJV'), 20000, 'the KJV column badge');
              await sleep(1000);
              return { pane, column: { badge: headBadge('KJV'), marks: summary(marked(), 'column') } };
            `,
              120000,
            );
            report('differences across languages', r);
            ctx.check('a KJV pane marks by original word against LUT1912', /\blemma\b/.test(r.pane.kind ?? '') && (r.pane.marks['p2:lemma']?.n ?? 0) > 0 && !r.pane.marks['p2:word'], r.pane);
            ctx.check('a KJV column marks by original word against LUT1912', /^≠ \d+$/.test(r.column.badge ?? '') && (r.column.marks['KJV:lemma']?.n ?? 0) > 0 && !r.column.marks['KJV:word'], r.column);
          },
        },
        {
          name: 'screenshots, light and dark (split view and parallel mode)',
          async run(ctx) {
            const shot = async (theme, params, count, name) => {
              await ctx.page(
                `${SV}${DIFF}
                const q = await qa();
                q.run('theme-${theme}');
                await openReader(${JSON.stringify(params)}, ${count});
                await waitFor(() => document.querySelectorAll('.rd-diff-badge').length >= 3, 20000, 'the difference badges');
                // Screenshots only: a hidden window keeps animations at their first frame.
                const st = document.createElement('style');
                st.id = 'qa-no-motion';
                st.textContent = '*, *::before, *::after { animation: none !important; transition: none !important; }';
                document.head.appendChild(st);
                await sleep(1200);
                return true;
              `,
                120000,
              );
              const file = await snap(ctx, `${name}-${theme}`);
              await ctx.page(`document.getElementById('qa-no-motion')?.remove(); return true;`);
              return file;
            };
            const splitParams = { passage: { book: 43, chapter: 1 }, version: 'LUT1912', diffBase: 'LUT1912', split: { tree: split('row', [pane('main'), pane('p2'), pane('p3')]), panes: panes([['p2', 'ELB1905'], ['p3', 'RNT1630']]) } };
            const parallelParams = { passage: { book: 43, chapter: 1 }, version: 'LUT1912', mode: 'parallel', parallel: ['LUT1912', 'ELB1905', 'RNT1630'], diffBase: 'LUT1912' };
            const files = {};
            for (const theme of ['light', 'dark']) {
              files[`split-${theme}`] = await shot(theme, splitParams, 3, 'differences-split');
              files[`parallel-${theme}`] = await shot(theme, parallelParams, 1, 'differences-parallel');
            }
            if (Object.values(files).some(Boolean)) report('difference screenshots', files);
            await ctx.page(`(await qa()).run('theme-light'); return true;`);
          },
        },
      ],
    },
    {
      // Plan 1.0.0 §3.4 acceptance 13 (PC4).
      name: 'work pane (PC4)',
      platforms: MAC,
      steps: [
        {
          name: '"Work…" in the source picker opens a work in the pane, saved in the split state',
          async run(ctx) {
            // The work that cites Romans in the most places (ids and verse ranges only, no text).
            const found = await ctx.page(
              `
              const works = await invoke('list_works');
              let best = null;
              for (const w of works) {
                const index = await invoke('get_work_ref_index', { workId: w.id });
                const rom = index.filter((e) => Math.floor(e.canonFrom / 1e6) === 45 && Math.floor(e.canonTo / 1000) - Math.floor(e.canonFrom / 1000) <= 1);
                if (!best || rom.length > best.n) {
                  // The most-cited single verse (chapter references start at verse 0).
                  const top = rom.filter((e) => e.canonFrom % 1000 > 0).sort((a, b) => b.locations.length - a.locations.length)[0];
                  best = { id: w.id, lang: w.lang, n: rom.length, verses: new Set(rom.map((e) => e.canonFrom)).size, key: top?.canonFrom ?? null, at: top?.locations.length ?? 0 };
                }
              }
              return { works: works.length, best };
            `,
              180000,
            );
            report('work citing Romans most', found);
            if (!ctx.check('a work cites Romans', (found.best?.n ?? 0) > 0, found)) return;
            ctx.shared.pc4 = found.best;
            const r = await ctx.page(
              `${SV}${WORK}
              const id = await openReader(${JSON.stringify({ passage: { book: 45, chapter: 3 }, version: 'KJV', split: { tree: split('row', [pane('main'), pane('p2')]), panes: panes([['p2', 'KJV']]) } })}, 2);
              const select = paneEl('p2').querySelector('select.sv-source');
              const offered = [...select.querySelectorAll('option')].map((o) => o.value).includes('work:choose');
              setValue(select, 'work:choose');
              const chooser = await waitFor(() => paneEl('p2').querySelector('.sv-work-chooser .sv-work-item'), 20000, 'the work chooser');
              const all = [...paneEl('p2').querySelectorAll('.sv-work-lang')].find((b) => b.textContent === 'All');
              if (all) click(all);
              await sleep(300);
              const item = await waitFor(() => paneEl('p2').querySelector('.sv-work-item[id$="-${found.best.id}"]'), 8000, 'the work in the chooser');
              const listed = paneEl('p2').querySelectorAll('.sv-work-item').length;
              click(item);
              // Following Romans 3:1: its passages, or the note that none cites it.
              await waitFor(() => strip()?.dataset.key && !paneEl('p2').querySelector('.sv-work-scroll[aria-busy="true"]'), 30000, 'the work pane following the verse');
              await sleep(1500);
              const q = await qa();
              const saved = q.panels().find((p) => p.id === id)?.params?.split?.panes?.p2 ?? null;
              return { offered, chooser: !!chooser, listed, saved, label: paneEl('p2').getAttribute('aria-label'), rows: workRows().length, strip: !!strip() };
            `,
              180000,
            );
            ctx.check('"Work…" is offered in the pane’s source picker', r.offered, r);
            ctx.check('the chooser lists the works of the library', r.chooser && r.listed > 1, r.listed);
            ctx.check('the pane shows the chosen work and follows the verse', r.saved?.source === `work:${found.best.id}` && r.saved?.coupled === true && r.strip, r.saved);
            ctx.check('the pane is labelled as following the verse', /follows the verse$/.test(r.label ?? ''), { label: r.label, rows: r.rows });
          },
        },
        {
          name: 'follow verse through Romans: at most one section read per rest, none while scrolling, below the throttle',
          async run(ctx) {
            const w = ctx.shared.pc4;
            if (!ctx.check('the work of the previous step', w != null)) return;
            const MINUTES = Number(process.env.SOZZINI_PC4_MINUTES || 3);
            const r = await ctx.page(
              `${SV}${WORK}
              await openReader(${JSON.stringify({ passage: { book: 45, chapter: 1 }, version: 'KJV', split: { tree: split('row', [pane('main'), pane('p2')]), panes: panes([['p2', `work:${w.id}`]]) } })}, 2);
              await waitFor(() => strip(), 20000, 'the citations strip');
              const wasContinuous = await continuous(true);
              await sleep(2500);
              const sc = mainScroll();
              const L = await watch();
              L.reads.length = 0;
              L.scrolls.length = 0;
              const onScroll = () => L.scrolls.push(performance.now());
              sc.addEventListener('scroll', onScroll, { passive: true });
              touch(sc);
              await sleep(300);
              const phases = [];
              const t0 = performance.now();
              let i = 0;
              const hidden = document.hidden;
              while (performance.now() - t0 < ${MINUTES} * 60000) {
                // Scroll 1.2–4 s (wheel-like, one step per frame), then rest 0.5–3 s.
                const driveMs = 1200 + ((i * 7919) % 2800);
                const restMs = 500 + ((i * 4241) % 2500);
                const d0 = performance.now();
                await new Promise((done) => {
                  const tick = () => {
                    if (performance.now() - d0 >= driveMs) return done();
                    sc.scrollTop += 4;
                    setTimeout(tick, 16);
                  };
                  tick();
                });
                const r0 = performance.now();
                await sleep(restMs);
                const keys = topKeys(sc);
                phases.push({ d0, r0, r1: performance.now(), keys, strip: stripKey() });
                i += 1;
              }
              sc.removeEventListener('scroll', onScroll);
              const reads = L.reads.slice();
              const scrolls = L.scrolls.slice();
              // Time since the leader's last scroll event before each read.
              const sinceScroll = reads.map((rd) => {
                let lo = 0, hi = scrolls.length - 1, at = -1;
                while (lo <= hi) { const mid = (lo + hi) >> 1; if (scrolls[mid] <= rd.t) { at = mid; lo = mid + 1; } else hi = mid - 1; }
                return at < 0 ? Infinity : rd.t - scrolls[at];
              });
              const perRest = phases.map((ph, k) => reads.filter((rd) => rd.t >= ph.r0 && rd.t < (phases[k + 1]?.d0 ?? Infinity)).length);
              const inDrive = phases.map((ph) => reads.filter((rd) => rd.t >= ph.d0 + 20 && rd.t < ph.r0).length).reduce((a, b) => a + b, 0);
              let perMinute = 0;
              for (let a = 0, b = 0; a < reads.length; a++) {
                while (reads[a].t - reads[b].t >= 60000) b += 1;
                perMinute = Math.max(perMinute, a - b + 1);
              }
              const followed = phases.filter((ph) => ph.keys.includes(ph.strip)).length;
              const last = topKey(sc);
              if (!wasContinuous) await continuous(false);
              return {
                hidden,
                minutes: Math.round((performance.now() - t0) / 600) / 100,
                rests: phases.length,
                scrollEvents: scrolls.length,
                reads: reads.length,
                sections: new Set(reads.map((rd) => rd.section)).size,
                maxPerRest: Math.max(0, ...perRest),
                inDrive,
                minSinceScroll: reads.length ? Math.round(Math.min(...sinceScroll)) : null,
                perMinute,
                followed,
                lastKey: last,
                notice: paneEl('p2').querySelector('.sv-work-notice')?.textContent ?? null,
              };
            `,
              (MINUTES * 60 + 240) * 1000,
            );
            report('follow verse through Romans', { ...r, load: load() });
            if (r.hidden) report('note', 'the window was hidden (screen locked): timers are throttled, the counts still hold');
            ctx.check('the leader scrolled through Romans', r.scrollEvents > 500 && r.rests >= 20 && Math.floor((r.lastKey ?? 0) / 1e6) >= 45, { rests: r.rests, scrollEvents: r.scrollEvents, lastKey: r.lastKey });
            ctx.check('the pane read sections while following', r.reads >= 3, r.reads);
            ctx.check('at most one section read per rest', r.maxPerRest <= 1 && r.reads <= r.rests, { maxPerRest: r.maxPerRest, reads: r.reads, rests: r.rests });
            ctx.check('no section read while the leader scrolled', r.inDrive === 0 && (r.minSinceScroll == null || r.minSinceScroll >= 140), { inDrive: r.inDrive, minSinceScroll: r.minSinceScroll });
            ctx.check('below the follow caps of all panes (20 a minute, 300 an hour; the guard allows 40 and 600)', r.perMinute <= 20 && r.reads <= 300, { perMinute: r.perMinute, reads: r.reads });
            ctx.check('the strip names the leader’s top verse after most rests', r.followed >= Math.ceil(r.rests * 0.8), { followed: r.followed, rests: r.rests });
            ctx.check('no reading pause was hit', r.notice == null || !/pause/i.test(r.notice), r.notice);
          },
        },
        {
          name: 'copying from the pane goes through the export guard; the web view copies nothing',
          async run(ctx) {
            const w = ctx.shared.pc4;
            if (!ctx.check('the work of the first step', w != null && w.key != null)) return;
            const r = await ctx.page(
              `${SV}${DIFF}${WORK}
              await openReader(${JSON.stringify({ passage: { book: 45, chapter: Math.floor((w.key % 1e6) / 1000) }, version: 'KJV', split: { tree: split('row', [pane('main'), pane('p2')]), panes: panes([['p2', `work:${w.id}`]]) } })}, 2);
              const wasContinuous = await continuous(true);
              touch(mainScroll());
              scrollToKey(mainScroll(), ${w.key}, 0.3);
              await waitFor(() => stripKey() === ${w.key} && paneEl('p2').querySelector('.sv-work .wb-row.target'), 20000, 'the citing paragraph');
              await sleep(800);
              const L = await watch();
              L.quotes.length = 0;
              L.clips.length = 0;
              // The longest paragraph of the section shown (by length only).
              const rows = workRows();
              const row = rows.reduce((a, b) => ((b.textContent?.length ?? 0) > (a.textContent?.length ?? 0) ? b : a), rows[0]);
              const rowLen = row.textContent?.length ?? 0;
              const block = Number((/-b([0-9]+)$/.exec(row.id) || [])[1]);
              const ev = new ClipboardEvent('copy', { bubbles: true, cancelable: true });
              row.querySelector('.wb').dispatchEvent(ev);
              const cut = new ClipboardEvent('cut', { bubbles: true, cancelable: true });
              row.querySelector('.wb').dispatchEvent(cut);
              const userSelect = getComputedStyle(row.querySelector('.wb')).webkitUserSelect || getComputedStyle(row.querySelector('.wb')).userSelect;
              // The paragraph's context menu: Copy with Source.
              const q = await qa();
              q.htmlMenus(true);
              const box = row.querySelector('.wb').getBoundingClientRect();
              row.querySelector('.wb').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: box.left + 20, clientY: box.top + 8 }));
              await pick('Copy with Source');
              await waitFor(() => L.clips.length >= 1, 15000, 'the copy through the guard');
              document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
              q.htmlMenus(false);
              await sleep(500);
              // The paragraph's tools in the margin: the copy menu, with citation.
              click(row.querySelector('.wb-mark-btn'));
              const item = await waitFor(() => [...document.querySelectorAll('.cite-menu-item')].find((b) => b.textContent === 'With citation'), 8000, 'the copy menu');
              click(item);
              await waitFor(() => L.clips.length >= 2, 15000, 'the second copy through the guard');
              document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
              await sleep(400);
              const out = { rowLen, block, copyPrevented: ev.defaultPrevented, cutPrevented: cut.defaultPrevented, userSelect, quotes: L.quotes.slice(), clips: L.clips.slice() };
              await unwatch();
              if (!wasContinuous) await continuous(false);
              return out;
            `,
              180000,
            );
            report('copy from the work pane', r);
            ctx.check('the web view’s copy and cut are refused, the text cannot be selected', r.copyPrevented && r.cutPrevented && r.userSelect === 'none', r);
            ctx.check('both copies loaded the paragraph through cite_work_quote', r.quotes.length === 2 && r.quotes.every((x) => x.blockId === r.block), r.quotes);
            ctx.check('the guard’s limit holds: at most 1,200 characters, a longer paragraph cut and flagged', r.quotes.every((x) => x.len <= 1200 && (r.rowLen <= 1300 || x.truncated)), { rowLen: r.rowLen, quotes: r.quotes });
            ctx.check('the clipboard got the quote with its citation, nothing longer', r.clips.length === 2 && r.clips.every((c) => c.plain > 0 && c.plain <= 1200 + 600), r.clips);
          },
        },
        {
          name: 'a selection across the work pane is neither dragged nor copied; one in a Bible pane drags its verses only (QA2 #1)',
          async run(ctx) {
            const w = ctx.shared.pc4;
            if (!ctx.check('the work of the first step', w != null && w.key != null)) return;
            const r = await ctx.page(
              `${SV}${WORK}
              await openReader(${JSON.stringify({ passage: { book: 45, chapter: Math.floor((w.key % 1e6) / 1000) }, version: 'KJV', split: { tree: split('row', [pane('main'), pane('p2'), pane('p3')]), panes: panes([['p2', `work:${w.id}`], ['p3', 'KJV']]) } })}, 3);
              const wasContinuous = await continuous(true);
              touch(mainScroll());
              scrollToKey(mainScroll(), ${w.key}, 0.3);
              await waitFor(() => stripKey() === ${w.key} && paneEl('p2').querySelector('.sv-work .wb-row.target') && rowsOf(paneScroll('p3')).length > 2, 20000, 'the citing paragraph and the third pane');
              await sleep(1000);
              const textOf = (el) => {
                const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement?.closest('button, sup') || n.data.trim().length < 8 ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
                return walker.nextNode();
              };
              // Rows shown whole; a low window (small screen) shows long verses only in part.
              const within = (sc, part) => rowsOf(sc).filter(({ el }) => { const b = el.getBoundingClientRect(), p = sc.getBoundingClientRect(); return part ? b.bottom > p.top && b.top < p.bottom : b.top >= p.top && b.bottom <= p.bottom; });
              const visible = (sc) => { const whole = within(sc, false); return whole.length >= 2 ? whole : within(sc, true); };
              const mainRows = visible(mainScroll());
              const p3Rows = visible(paneScroll('p3'));
              const from = textOf(mainRows[0].el);
              const to = textOf(p3Rows[1].el);
              // The work's paragraphs, by their opening words only (never returned).
              const workHeads = workRows().map((row) => (row.textContent || '').trim().slice(0, 40)).filter((x) => x.length >= 20);
              const hasWork = (text) => workHeads.some((h) => (text || '').includes(h));
              const sel = getSelection();
              const select = (a, ao, b, bo) => { const range = document.createRange(); range.setStart(a, ao); range.setEnd(b, bo); sel.removeAllRanges(); sel.addRange(range); return range; };
              const drag = (target) => {
                const dt = new DataTransfer();
                const ev = new DragEvent('dragstart', { dataTransfer: dt, bubbles: true, cancelable: true });
                target.dispatchEvent(ev);
                const types = Array.from(dt.types);
                const data = types.map((t) => dt.getData(t));
                return { prevented: ev.defaultPrevented, types, work: data.some(hasWork), plain: dt.getData('text/plain').length, live: types.includes('application/x-socinus-live-item') };
              };
              // Main pane → over the work pane → into the third pane.
              const across = select(from, 2, to, 6);
              const spansWork = across.intersectsNode(paneEl('p2').querySelector('.sv-work .wb-row'));
              const selectionHasWork = hasWork(sel.toString());
              const acrossDrag = drag(from.parentElement);
              const copy = new ClipboardEvent('copy', { bubbles: true, cancelable: true });
              from.parentElement.dispatchEvent(copy);
              // Inside the third pane only: its verses go along, as text and as Live cards.
              const a = textOf(p3Rows[0].el);
              const inPane = select(a, 1, to, 6);
              const verseText = inPane.toString().length;
              const paneDrag = drag(a.parentElement);
              const paneCopy = new ClipboardEvent('copy', { bubbles: true, cancelable: true });
              a.parentElement.dispatchEvent(paneCopy);
              sel.removeAllRanges();
              if (!wasContinuous) await continuous(false);
              return { works: workHeads.length, spansWork, selectionHasWork, acrossDrag, copyPrevented: copy.defaultPrevented, verseText, paneDrag, paneCopyPrevented: paneCopy.defaultPrevented };
            `,
              120000,
            );
            report('selection across the work pane', r);
            if (!ctx.check('the selection spans the work pane', r.spansWork && r.works > 0, r)) return;
            ctx.check('its drag is refused and carries no work text', r.acrossDrag.prevented && !r.acrossDrag.work && !r.acrossDrag.live, r.acrossDrag);
            ctx.check('its copy is refused', r.copyPrevented, r.copyPrevented);
            ctx.check('a selection in a Bible pane drags its verses as text and Live cards, without HTML', !r.paneDrag.prevented && r.paneDrag.live && r.paneDrag.plain > 0 && !r.paneDrag.types.includes('text/html') && !r.paneDrag.work, r.paneDrag);
            ctx.check('a selection in a Bible pane copies as before', !r.paneCopyPrevented, r.paneCopyPrevented);
          },
        },
        {
          name: 'differences on: the work pane is "not marked"; screenshots light and dark',
          async run(ctx) {
            const w = ctx.shared.pc4;
            if (!ctx.check('the work of the first step', w != null && w.key != null)) return;
            const badge = await ctx.page(
              `${SV}${WORK}
              await openReader(${JSON.stringify({ passage: { book: 45, chapter: 3 }, version: 'LUT1912', diffBase: 'LUT1912', split: { tree: split('row', [pane('main'), pane('p2'), pane('p3')]), panes: panes([['p2', 'ELB1905'], ['p3', `work:${w.id}`]]) } })}, 3);
              await waitFor(() => paneEl('p3')?.querySelector('.rd-diff-badge'), 20000, 'the badge of the work pane');
              const b = paneEl('p3').querySelector('.rd-diff-badge');
              return { text: b.textContent, title: b.getAttribute('title'), p2: paneEl('p2').querySelector('.rd-diff-badge')?.textContent ?? null };
            `,
              120000,
            );
            ctx.check('the work pane says "not marked" with differences on', badge.text === 'not marked' && /not compared/.test(badge.title ?? ''), badge);
            const chapter = Math.floor((w.key % 1e6) / 1000);
            let wasContinuous = null;
            const shot = async (theme) => {
              const was = await ctx.page(
                `${SV}${WORK}
                const q = await qa();
                q.run('theme-${theme}');
                await openReader(${JSON.stringify({ passage: { book: 45, chapter }, version: 'KJV', split: { tree: split('row', [pane('main'), pane('p2')], [0.45, 0.55]), panes: panes([['p2', `work:${w.id}`]]) } })}, 2);
                const was = await continuous(true);
                touch(mainScroll());
                scrollToKey(mainScroll(), ${w.key}, 0.3);
                await waitFor(() => stripKey() === ${w.key} && paneEl('p2').querySelector('.sv-work .wb-row.target'), 20000, 'the citing paragraph');
                // Screenshots only: a hidden window keeps animations at their first frame.
                const st = document.createElement('style');
                st.id = 'qa-no-motion';
                st.textContent = '*, *::before, *::after { animation: none !important; transition: none !important; }';
                document.head.appendChild(st);
                await sleep(1200);
                return was;
              `,
                120000,
              );
              wasContinuous ??= was;
              const paneShot = await snap(ctx, `work-pane-${theme}`);
              await ctx.page(
                `${SV}${WORK}
                setValue(paneEl('p2').querySelector('select.sv-source'), 'work:choose');
                await waitFor(() => paneEl('p2').querySelector('.sv-work-chooser .sv-work-item'), 20000, 'the work chooser');
                await sleep(600);
                return true;
              `,
                60000,
              );
              const chooser = await snap(ctx, `work-chooser-${theme}`);
              await ctx.page(`document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); document.getElementById('qa-no-motion')?.remove(); return true;`);
              return { pane: paneShot, chooser };
            };
            const files = { light: await shot('light'), dark: await shot('dark') };
            if (files.light.pane || files.dark.pane) report('work pane screenshots', files);
            await ctx.page(`${SV}${WORK} (await qa()).run('theme-light'); ${wasContinuous === false ? 'await continuous(false);' : ''} return true;`);
          },
        },
      ],
    },
  ],
};
