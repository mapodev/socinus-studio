/**
 * Audiobooks of both apps (plan 1.0.0 AB4, docs/sync/SPEC.md §7.11): a synthetic Socinus Bible
 * phone joins the sync file Studio created and writes its place, a bookmark and two listening days
 * as the app does (scripts/sync-vectors/sim.mjs, the reference device of the sync vectors). The
 * fixture `chapters.m4b` is the book (dropped as in audiobooks.mjs; the import reads only dropped
 * or picked files, so these flows run on macOS). Run with `SOZZINI_AUDIO_NULL=1`.
 *
 *  - sync: after "Sync now" the shelf offers "continue at chapter 2, 0:02" from the phone, at its
 *    2.5×; the phone's bookmark is on the book; the listening days are in the statistics.
 *  - continue: "Continue there" plays from the phone's place (±1 s) at 2.5×; the place Studio
 *    writes back reaches the phone on the same timeline, with its 2.5× kept (acceptance 14, 15).
 *  - statistics: the listening time shows 10 min at 2× as 10 min heard and 20 min of the book, the
 *    two days in a row, and the phone's other book (not in the library) by its title (acceptance 16).
 *  - clean up: the book is deleted, sync unlinked; no app-log errors were written.
 *
 * Only ids, counts, positions in milliseconds and the fixture's own titles reach the runner.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { derivedId, loadCatalogue, readHeader } from '../../sync-vectors/ref.mjs';
import { Device, Provider } from '../../sync-vectors/sim.mjs';

const MAC = ['darwin'];
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const FIXTURE = join(ROOT, 'src-tauri', 'tests', 'fixtures', 'audio', 'chapters.m4b');
const TITLE = 'Testbuch Kapitelspur';
const OTHER = { bookKey: 'catalog:ueber-die-kirche:de', title: 'Über die Kirche', author: 'Fausto Sozzini', totalMs: 20_700_403 };
const OFFSET_MS = 2000;
const NOTE = 'QA phone bookmark';

/** The sync file as a provider of the reference device (written whole, then renamed into place). */
class FileProvider extends Provider {
  constructor(path) {
    super();
    this.path = path;
  }
  read() {
    return existsSync(this.path) ? readFileSync(this.path) : null;
  }
  write(bytes) {
    writeFileSync(`${this.path}.qa-tmp`, bytes);
    renameSync(`${this.path}.qa-tmp`, this.path);
    return true;
  }
}

const day = (offset) => {
  const d = new Date(Date.now() + offset * 86_400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const PRE = `
  const q = await qa();
  const panelOf = () => q.panels().find((x) => x.kind === 'audiobooks');
  const el = () => { const p = panelOf(); return p ? q.element(p.id) : null; };
  const state = () => invoke('audiobook_player_state');
  const bookOf = async () => (await invoke('audiobooks_list')).find((b) => b.title === ${JSON.stringify(TITLE)});
  const tab = (name) => [...(el()?.querySelectorAll('[role=tab]') ?? [])].find((t) => t.textContent.trim() === name) ?? null;
  const offerCard = () => el()?.querySelector('.ab-offer') ?? null;
`;

export default {
  area: 'audiobooksync',
  covers: { panels: ['audiobooks'], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'audiobook places, bookmarks and listening time of the phone',
      platforms: MAC,
      steps: [
        {
          name: 'import the book and link a sync file',
          async run(ctx) {
            const folder = join(ctx.home, 'Documents', 'Hörbücher', 'Sync-QA');
            mkdirSync(folder, { recursive: true });
            const file = join(folder, 'Kapitelspur – Sync.m4b');
            copyFileSync(FIXTURE, file);
            const cloud = join(ctx.home, 'OneDrive');
            mkdirSync(cloud, { recursive: true });
            ctx.shared.abSyncFolder = cloud;
            await ctx.page(`await resetLayout(); window.__qaAbSyncSeq = await logSeq(); return true;`);
            writeFileSync(join(ctx.qa, 'drop.txt'), `${file}\n`);
            const r = await ctx.page(`
              ${PRE}
              const dialog = await waitFor(() => document.querySelector('.ab-import[role=dialog]'), 15000, 'import dialog');
              await waitFor(() => dialog.querySelector('.ab-staged-row'), 20000, 'staged book');
              click(await waitFor(() => [...dialog.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Import' && !b.disabled), 5000, 'import button'));
              await waitFor(() => dialog.querySelector('.ab-summary-text'), 20000, 'summary');
              click(await waitFor(() => [...dialog.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Open audiobook'), 5000, 'open button'));
              await waitFor(() => !document.querySelector('.ab-import'), 5000, 'dialog closed');
              const b = await waitFor(bookOf, 10000, 'book');
              const d = await invoke('audiobook_get', { id: b.id });
              if ((await invoke('sync_status')).linked) await invoke('sync_unlink');
              await invoke('sync_create', { folder: ${JSON.stringify(cloud)}, deviceName: 'QA studio', passphrase: null, plaintext: true });
              const s = await waitFor(async () => { const x = await invoke('sync_status'); return x.linked && x.lastRun ? x : null; }, 30000, 'first cycle');
              return { id: b.id, bookKey: b.bookKey, title: b.title, totalMs: b.totalMs, chapters: d.chapters.map((c) => c.globalStartMs), linked: s.linked, error: s.lastRun.error ?? null };
            `);
            ctx.shared.abSync = r;
            ctx.check('the fixture is imported for the sync flow', r.chapters.length === 3 && r.bookKey.length > 0, r.chapters.length);
            ctx.check('Studio created a sync file and ran its first cycle', r.linked === true && !r.error, r.error);
          },
        },
        {
          name: 'the phone writes its place, a bookmark and listening days',
          async run(ctx) {
            const b = ctx.shared.abSync;
            const cloud = ctx.shared.abSyncFolder;
            const name = readdirSync(cloud).find((f) => f.endsWith('.sscloud'));
            if (!name) throw new Error('no sync file in the folder');
            const provider = new FileProvider(join(cloud, name));
            const phone = new Device('QA phone', { deviceId: 'b0b1b2b3b4b5b6b7', app: 'bible' }, loadCatalogue(join(ROOT, 'docs', 'sync', 'catalogue.json')));
            const t0 = Date.now();
            phone.link(readHeader(provider.read()).syncId, t0);
            const joined = phone.sync(provider, t0);
            const place = b.chapters[1] + OFFSET_MS;
            const t1 = Date.now();
            const stateId = derivedId('audiobookState', [b.bookKey]);
            phone.put('audiobookState', stateId, { bookKey: b.bookKey, catalogId: null, title: b.title, totalMs: b.totalMs, positionMs: place, ratePct: 250, updatedAt: t1 }, t1);
            phone.put('audiobookBookmark', 'a0a1a2a3a4a5a6a7a8a9aaabacadaeaf', { bookKey: b.bookKey, positionMs: b.chapters[2] + 500, note: NOTE, createdAt: t1 }, t1);
            const days = [
              [day(0), b.bookKey, 1, 600_000, 1_200_000],
              [day(-1), OTHER.bookKey, 0, 1_200_000, 1_200_000],
            ];
            for (const [d, key, chapter, listenedMs, contentMs] of days) phone.put('listeningDay', derivedId('listeningDay', [d, key, chapter]), { day: d, bookKey: key, chapter, listenedMs, contentMs }, t1);
            phone.put('listeningBook', derivedId('listeningBook', [OTHER.bookKey]), { ...OTHER, finishedAt: null }, t1);
            const wrote = phone.sync(provider, Date.now());
            ctx.shared.abPhone = { phone, provider, stateId, place };
            ctx.check('the phone joins Studio’s sync file', !joined.error, joined.error);
            ctx.check('the phone writes its records', !wrote.error && wrote.wrote === true, wrote.error);
            const r = await ctx.page(`
              ${PRE}
              await invoke('sync_now');
              const offers = await waitFor(async () => { const o = await invoke('audiobook_offers'); return o.some((x) => x.positionMs === ${place}) ? o : null; }, 30000, 'offer').catch(() => invoke('audiobook_offers'));
              await waitFor(async () => (await invoke('audiobook_bookmarks', { id: ${JSON.stringify(b.id)} })).some((m) => m.note === ${JSON.stringify(NOTE)}), 10000, 'bookmark').catch(() => null);
              const marks = await invoke('audiobook_bookmarks', { id: ${JSON.stringify(b.id)} });
              click(tab('Library'));
              const card = await waitFor(offerCard, 10000, 'offer card');
              return {
                offers: offers.length,
                offer: offers[0] ?? null,
                from: card.querySelector('.ab-offer-from')?.textContent ?? '',
                place: card.querySelector('.ab-offer-place')?.textContent ?? '',
                mark: marks.find((m) => m.note === ${JSON.stringify(NOTE)})?.positionMs ?? null,
              };
            `);
            ctx.check('exactly one offer: the phone’s newer place (Studio’s own earlier place of the fixture is none)', r.offers === 1 && r.offer?.audiobookId === b.id && r.offer.positionMs === place && r.offer.chapterIndex === 1, r.offer);
            ctx.check('the shelf names the phone', r.from.startsWith('Continued on QA phone'), r.from);
            ctx.check('the shelf offers "continue at chapter 2, 0:02" at the phone’s 2.5×', /Continue at chapter 2, 0:02/.test(r.place) && /2\.5×/.test(r.from) && r.offer.rate === 2.5, { place: r.place, from: r.from });
            ctx.check('the phone’s bookmark is on the book', r.mark === b.chapters[2] + 500, r.mark);
          },
        },
        {
          name: 'continue there; the place goes back to the phone',
          async run(ctx) {
            const b = ctx.shared.abSync;
            const { phone, provider, stateId, place } = ctx.shared.abPhone;
            const r = await ctx.page(`
              ${PRE}
              const card = await waitFor(offerCard, 5000, 'offer card');
              click([...card.querySelectorAll('button')].find((x) => /Continue there/.test(x.textContent)));
              const s = await waitFor(async () => { const x = await state(); return x.status === 'playing' && x.id === ${JSON.stringify(b.id)} && x.rate === 2.5 ? x : null; }, 8000, 'playing at 2.5x');
              const started = s.positionMs;
              const gone = await waitFor(() => !offerCard(), 5000, 'offer gone').then(() => true).catch(() => false);
              const p = await invoke('audiobook_pause');
              await waitFor(async () => { const x = await state(); return x.status === 'paused' ? x : null; }, 5000, 'paused');
              const since = (await invoke('sync_status')).lastRun?.at ?? 0;
              await invoke('sync_now');
              await waitFor(async () => { const x = await invoke('sync_status'); return (x.lastRun?.at ?? 0) > since && x; }, 30000, 'cycle');
              return { started, paused: p.positionMs, rate: p.rate, gone };
            `);
            ctx.check('"Continue there" plays from the phone’s place (±1 s)', Math.abs(r.started - place) <= 1000, { started: r.started, place });
            ctx.check('Studio plays at the phone’s 2.5×', r.rate === 2.5, r.rate);
            ctx.check('the offer goes once the book plays here', r.gone === true);
            const back = phone.sync(provider, Date.now());
            const rec = phone.mirror.get('audiobookState')?.get(stateId);
            const pos = rec?.f?.positionMs?.v ?? null;
            ctx.check('the phone reads Studio’s place on the same timeline', !back.error && pos !== null && Math.abs(pos - r.paused) <= 1000 && pos >= place, { pos, paused: r.paused });
            ctx.check('the record keeps 2.5× (ratePct 250)', rec?.f?.ratePct?.v === 250, rec?.f?.ratePct?.v ?? null);
          },
        },
        {
          name: 'listening time in the statistics',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              click(tab('Statistics'));
              const sec = await waitFor(() => el()?.querySelector('.ab-listen:not(.is-loading)'), 10000, 'listening time');
              const week = await invoke('audiobooks_listening_stats', { view: { period: 'days', count: 7 } });
              const total = await invoke('audiobooks_listening_stats', { view: { period: 'total' } });
              const books = [...sec.querySelectorAll('.ab-listen-book')].map((x) => x.textContent);
              const head = el().querySelector('.ab-stats-head');
              return {
                big: sec.querySelector('.ab-listen-big')?.textContent ?? '',
                bars: sec.querySelectorAll('.ab-bar').length,
                hot: sec.querySelectorAll('.ab-bar:not(.is-zero)').length,
                week: week.summary, streak: week.streaks.current,
                total: total.summary,
                phoneBook: books.some((t) => t.includes(${JSON.stringify(OTHER.title)})),
                ownBook: books.some((t) => t.includes(${JSON.stringify(TITLE)})),
                above: !!head && !!(sec.compareDocumentPosition(head) & Node.DOCUMENT_POSITION_FOLLOWING),
              };
            `);
            const own = r.week.listenedMs - 1_800_000;
            ctx.check('the statistics tab shows the listening time above the library', r.big.length > 0 && r.above === true, r.big);
            ctx.check('the week view has a bar per day, two of them with listening', r.bars === 7 && r.hot === 2, { bars: r.bars, hot: r.hot });
            ctx.check('10 min at 2× count as 10 min heard and 20 min of the book (with the other day: 30/40 min)', own >= 0 && own < 60_000 && r.week.contentMs - 2_400_000 >= 0 && r.week.contentMs - 2_400_000 < 150_000, r.week);
            ctx.check('two listening days in a row', r.week.listeningDays === 2 && r.streak === 2, { days: r.week.listeningDays, streak: r.streak });
            ctx.check('the total view agrees with the week', r.total.listenedMs === r.week.listenedMs && r.total.contentMs === r.week.contentMs, r.total);
            ctx.check('the books list names the held book and the phone’s other book', r.ownBook && r.phoneBook, { own: r.ownBook, phone: r.phoneBook });
          },
        },
        {
          name: 'clean up',
          async run(ctx) {
            const b = ctx.shared.abSync;
            const r = await ctx.page(`
              ${PRE}
              await invoke('audiobook_stop').catch(() => null);
              await invoke('audiobook_delete', { id: ${JSON.stringify(b.id)} });
              await invoke('sync_unlink');
              const errors = await logErrors(window.__qaAbSyncSeq ?? 0);
              return { linked: (await invoke('sync_status')).linked, left: (await invoke('audiobooks_list')).length, errors };
            `);
            const folder = ctx.shared.abSyncFolder;
            if (folder && existsSync(folder)) rmSync(folder, { recursive: true, force: true });
            ctx.check('the book is deleted and sync unlinked', r.left === 0 && r.linked === false, { left: r.left, linked: r.linked });
            ctx.check('no app-log errors during the sync flow', r.errors.length === 0, r.errors.length);
          },
        },
      ],
    },
  ],
};
