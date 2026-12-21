/**
 * Audiobooks (plan 1.0.0 AB3): import by drop, the book page, the player with "now playing" in the
 * top bar, the Playback menu's actions, bookmarks with notes, and the panel's other views. The QA
 * hook drops files only on macOS (src-tauri/src/qahook.rs) and the import reads only dropped or
 * picked files (commands::approved), so these flows run there. The synthetic fixture
 * `chapters.m4b` (10 s, three chapters: "Ansage", "Kapitel 1: Über die Kirche", "Kapitel 2 –
 * Schluss"; src-tauri/tests/fixtures/audio/make.sh) is the book. Run with `SOZZINI_AUDIO_NULL=1`
 * for silence: debug builds then play into a null output at real time.
 *
 *  - import: the fixture dropped from a folder written decomposed (NFD, as Finder does) opens the
 *    panel with the import preview (new book, three chapters); "Import" adds it, the summary opens
 *    its page with the chapters.
 *  - play: a click on chapter 2 plays from 0:03; "now playing" appears in the top bar with the
 *    title and runs on; Pause, skip back, faster/normal speed and the sleep timer go through the
 *    Playback menu's actions and reach the player.
 *  - bookmarks: Playback › Add Bookmark sets one at the playing place; the notice's "Show" opens
 *    the bookmarks tab; a note is stored on leaving the field; deleting it and the notice's "Undo"
 *    bring it back.
 *  - views: the shelf shows the book with its progress, the catalogue and statistics tabs show
 *    their content; Stop clears "now playing"; the book is deleted again (IPC: the app asks with a
 *    native dialog the hook cannot answer) and no app-log errors were written.
 *
 * Only ids, counts, positions in milliseconds and the fixture's own titles reach the runner.
 */
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAC = ['darwin'];
const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'src-tauri', 'tests', 'fixtures', 'audio', 'chapters.m4b');
const TITLE = 'Testbuch Kapitelspur';

const PRE = `
  const q = await qa();
  const panelOf = () => q.panels().find((x) => x.kind === 'audiobooks');
  const el = () => { const p = panelOf(); return p ? q.element(p.id) : null; };
  const pill = () => document.querySelector('.np');
  const state = () => invoke('audiobook_player_state');
  const bookOf = async () => (await invoke('audiobooks_list')).find((b) => b.title === ${JSON.stringify(TITLE)});
  const byLabel = (root, label) => root?.querySelector('[aria-label="' + label.replace(/"/g, '\\\\"') + '"]') ?? null;
  const tab = (name) => [...(el()?.querySelectorAll('[role=tab]') ?? [])].find((t) => t.textContent.trim() === name) ?? null;
`;

export default {
  area: 'audiobooks',
  covers: { panels: ['audiobooks'], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'import by drop',
      platforms: MAC,
      steps: [
        {
          name: 'drop and import',
          async run(ctx) {
            const folder = join(ctx.home, 'Documents', 'Hörbücher', 'Socinus').normalize('NFD');
            mkdirSync(folder, { recursive: true });
            const file = join(folder, 'Kapitelspur – Test.m4b'.normalize('NFD'));
            copyFileSync(FIXTURE, file);
            await ctx.page(`await resetLayout(); window.__qaAudioSeq = await logSeq(); return true;`);
            writeFileSync(join(ctx.qa, 'drop.txt'), `${file}\n`);
            const r = await ctx.page(`
              ${PRE}
              const dialog = await waitFor(() => document.querySelector('.ab-import[role=dialog]'), 15000, 'import dialog');
              const row = await waitFor(() => dialog.querySelector('.ab-staged-row'), 20000, 'staged book');
              const preview = { title: row.querySelector('.ab-staged-title')?.textContent ?? '', meta: row.querySelector('.ab-staged-meta')?.textContent ?? '', panel: !!panelOf() };
              const go = await waitFor(() => [...dialog.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Import' && !b.disabled), 5000, 'import button');
              click(go);
              const summary = await waitFor(() => dialog.querySelector('.ab-summary-text'), 20000, 'summary');
              const added = summary.textContent.trim();
              click(await waitFor(() => [...dialog.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Open audiobook'), 5000, 'open button'));
              await waitFor(() => !document.querySelector('.ab-import'), 5000, 'dialog closed');
              const heading = await waitFor(() => el()?.querySelector('.ab-hero-title'), 10000, 'book page');
              const chapters = await waitFor(() => { const n = el().querySelectorAll('.ab-ch-btn'); return n.length ? n : null; }, 10000, 'chapters');
              const b = await bookOf();
              return { preview, added, heading: heading.textContent, chapters: chapters.length, stored: b ? { chapters: b.chapters, totalMs: b.totalMs, missing: b.missing } : null };
            `);
            ctx.check('a dropped audio file opens the audiobooks panel with the import preview', r.preview.panel === true && r.preview.title.includes(TITLE), r.preview.panel);
            ctx.check('the preview names the chapters', /3 chapters/.test(r.preview.meta), null);
            ctx.check('the summary says one audiobook was added', r.added === '1 audiobook added.', r.added === '1 audiobook added.');
            ctx.check('the book is stored with three chapters and its length', r.stored?.chapters === 3 && Math.abs((r.stored?.totalMs ?? 0) - 10000) < 300 && r.stored?.missing === false, r.stored);
            ctx.check('"Open audiobook" shows its page with the chapters', r.heading === TITLE && r.chapters === 3, r.chapters);
          },
        },
      ],
    },
    {
      name: 'play, now playing and the Playback menu',
      platforms: MAC,
      steps: [
        {
          name: 'play from a chapter',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const btn = await waitFor(() => byLabel(el(), 'Play chapter 2: Kapitel 1: Über die Kirche'), 10000, 'chapter 2');
              click(btn);
              const s = await waitFor(async () => { const s = await state(); return s.status === 'playing' ? s : null; }, 10000, 'playing');
              const np = await waitFor(() => pill(), 5000, 'now playing');
              await sleep(1200);
              const later = await state();
              await waitFor(() => btn.closest('li')?.querySelector('[aria-current=true]') || el().querySelector('.ab-ch-btn[aria-current=true]'), 5000, 'current chapter').catch(() => null);
              return { start: s.positionMs, later: later.positionMs, chapter: later.chapterIndex, pill: np.textContent.includes(${JSON.stringify(TITLE)}), current: el().querySelector('.ab-ch-btn[aria-current=true]')?.getAttribute('aria-label') ?? null };
            `);
            ctx.check('a click on a chapter plays from its start', r.start >= 3000 && r.start < 4500, r.start);
            ctx.check('the position runs on', r.later > r.start + 600, { start: r.start, later: r.later });
            ctx.check('"now playing" in the top bar shows the book', r.pill === true);
            ctx.check('the book page marks the playing chapter', r.chapter === 1 && r.current === 'Play chapter 2: Kapitel 1: Über die Kirche', r.chapter);
          },
        },
        {
          name: 'Playback menu',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const out = {};
              click(byLabel(pill(), 'Pause'));
              out.paused = (await waitFor(async () => { const s = await state(); return s.status === 'paused' ? s : null; }, 5000, 'paused').catch(() => null)) !== null;
              out.playLabel = !!byLabel(pill(), 'Play');
              await runAction('audiobook-skip-back');
              out.back = (await waitFor(async () => { const s = await state(); return s.positionMs < 1000 ? s : null; }, 5000, 'skipped back').catch(() => state())).positionMs;
              await runAction('audiobook-faster');
              out.faster = (await waitFor(async () => { const s = await state(); return s.rate > 1 ? s : null; }, 5000, 'faster').catch(() => state())).rate;
              await runAction('audiobook-normal-speed');
              out.normal = (await waitFor(async () => { const s = await state(); return s.rate === 1 ? s : null; }, 5000, 'normal').catch(() => state())).rate;
              await runAction('audiobook-sleep-chapter');
              out.sleep = (await waitFor(async () => { const s = await state(); return s.sleep.kind === 'chapter-end' ? s : null; }, 5000, 'sleep').catch(() => state())).sleep.kind;
              out.badge = !!pill().querySelector('.np-sleep');
              await runAction('audiobook-sleep-off');
              out.off = (await waitFor(async () => { const s = await state(); return s.sleep.kind === 'off' ? s : null; }, 5000, 'sleep off').catch(() => state())).sleep.kind;
              await runAction('audiobook-next-chapter');
              out.next = (await waitFor(async () => { const s = await state(); return s.chapterIndex === 1 ? s : null; }, 5000, 'next chapter').catch(() => state())).chapterIndex;
              await runAction('audiobook-play-pause');
              out.resumed = (await waitFor(async () => { const s = await state(); return s.status === 'playing' ? s : null; }, 5000, 'resumed').catch(() => null)) !== null;
              return out;
            `);
            ctx.check('the pill pauses, then offers Play', r.paused && r.playLabel, { paused: r.paused, play: r.playLabel });
            ctx.check('Playback › Skip Back goes back (to the start here)', r.back < 1000, r.back);
            ctx.check('Playback › Speed › Faster raises the speed', r.faster === 1.25, r.faster);
            ctx.check('Playback › Speed › Normal Speed returns to 1×', r.normal === 1, r.normal);
            ctx.check('Playback › Sleep Timer › End of Chapter sets the timer and the pill shows it', r.sleep === 'chapter-end' && r.badge, r.sleep);
            ctx.check('Playback › Sleep Timer › Off clears it', r.off === 'off', r.off);
            ctx.check('Playback › Next Chapter moves to chapter 2', r.next === 1, r.next);
            ctx.check('Playback › Play/Pause plays again', r.resumed === true);
          },
        },
      ],
    },
    {
      name: 'bookmarks with notes',
      platforms: MAC,
      steps: [
        {
          name: 'bookmark',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const out = {};
              const b = await bookOf();
              await runAction('audiobook-bookmark');
              const notice = await waitFor(() => q.notice(), 5000, 'notice');
              out.notice = /^Bookmark added at \\d+:\\d\\d\\.$/.test(notice.text);
              out.shown = q.noticeAction();
              const note = await waitFor(() => el()?.querySelector('textarea[aria-label="Bookmark note"]'), 10000, 'bookmark note');
              out.tab = el().querySelector('.ab-sections [role=tab][aria-selected=true]')?.textContent.trim() ?? null;
              enter(note);
              setValue(note, 'QA note');
              leave(note);
              const stored = await waitFor(async () => (await invoke('audiobook_bookmarks', { id: b.id })).find((m) => m.note === 'QA note'), 5000, 'note stored').catch(() => null);
              out.note = !!stored;
              click(byLabel(el(), 'Delete bookmark'));
              await waitFor(async () => (await invoke('audiobook_bookmarks', { id: b.id })).length === 0, 5000, 'deleted');
              // The notice comes once the UI has the answer, which may be after the store has it.
              out.deletedNotice = (await waitFor(() => (q.notice()?.text === 'Bookmark deleted.' ? q.notice() : null), 5000, 'deleted notice').catch(() => q.notice()))?.text ?? null;
              q.noticeAction();
              const back = await waitFor(async () => (await invoke('audiobook_bookmarks', { id: b.id })).find((m) => m.note === 'QA note'), 5000, 'restored').catch(() => null);
              out.restored = !!back;
              return out;
            `);
            ctx.check('Playback › Add Bookmark says where', r.notice === true);
            ctx.check('the notice opens the bookmarks tab', r.shown === true && /^Bookmarks\b/.test(r.tab ?? ''), r.shown);
            ctx.check('a note is stored on leaving the field', r.note === true);
            ctx.check('a deleted bookmark comes back with the notice', r.deletedNotice === 'Bookmark deleted.' && r.restored === true, r.restored);
          },
        },
      ],
    },
    {
      name: 'shelf, catalogue, statistics',
      platforms: MAC,
      steps: [
        {
          name: 'views',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const out = {};
              click(await waitFor(() => [...el().querySelectorAll('button')].find((x) => x.textContent.trim() === 'All audiobooks'), 5000, 'back'));
              const card = await waitFor(() => el().querySelector('.ab-card-title'), 10000, 'card');
              out.card = card.textContent === ${JSON.stringify(TITLE)};
              out.progress = !!el().querySelector('.ab-card-progress, .ab-continue [role=progressbar]');
              click(tab('Catalogue'));
              out.catalogue = !!(await waitFor(() => el().querySelector('.ab-works, .ab-catalogue .ab-none'), 10000, 'catalogue').catch(() => null));
              click(tab('Statistics'));
              out.stats = !!(await waitFor(() => el().querySelector('.ab-stats .ab-tiles'), 10000, 'statistics').catch(() => null));
              out.tiles = el().querySelectorAll('.ab-tile').length;
              click(tab('Library'));
              await waitFor(() => el().querySelector('.ab-card-title'), 5000, 'library again');
              await runAction('audiobook-stop');
              out.stopped = await waitFor(() => !pill(), 5000, 'pill gone').then(() => true, () => false);
              const b = await bookOf();
              await invoke('audiobook_delete', { id: b.id });
              out.empty = !!(await waitFor(() => el().querySelector('.ab-empty'), 10000, 'empty shelf').catch(() => null));
              out.errors = await logErrors(window.__qaAudioSeq ?? 0);
              return out;
            `);
            ctx.check('the shelf shows the book with its progress', r.card && r.progress, { card: r.card, progress: r.progress });
            ctx.check('the catalogue tab shows the catalogue', r.catalogue === true);
            ctx.check('the statistics tab shows the library in numbers', r.stats === true && r.tiles >= 4, r.tiles);
            ctx.check('Playback › Stop clears "now playing"', r.stopped === true);
            ctx.check('deleting the book empties the shelf', r.empty === true);
            ctx.check('no app-log errors during the audiobook flows', r.errors.length === 0, r.errors.length);
          },
        },
      ],
    },
  ],
};
