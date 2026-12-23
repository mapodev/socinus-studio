/**
 * Audiobooks from outside (plan 1.0.0 AB5): the shop links of the catalogue, "Open with" for
 * `.m4b`, and the opt-in Downloads watch. The app runs with `SOZZINI_NO_BROWSER=1` (shop links are
 * only logged, no browser opens) and `SOZZINI_WATCH_DIR=<throw-away home>/Downloads` (lib.mjs
 * App.env): the user's browser and Downloads folder are never touched. The synthetic fixture
 * `chapters.m4b` (src-tauri/tests/fixtures/audio/make.sh) is the book.
 *
 *  - shop links (every platform): the website and Microsoft Store builds link (owner decision Q5):
 *    "Shop" opens https://payhip.com/Socinianism, an edition not in the library its product page of
 *    the catalogue; any other address is refused. No hint line, no price.
 *  - open with (macOS: the second launch reaches the first instance through the single-instance
 *    socket like Finder's "Open with" through Apple Events, both land in deeplink::Inbox): a second
 *    start with the fixture's path asks with the import preview, "Import" adds the book and opens
 *    it; the one-time offer of the Downloads watch follows and turns it on; opening the same file
 *    again opens the book without asking.
 *  - Downloads watch (macOS): a copied `.m4b` is announced within 10 s, nothing is imported before
 *    the click; "Import" previews and opens the book. The settings' switch turns the watch off, and
 *    a later file is not announced.
 *
 * Only ids, counts, times in milliseconds, catalogue addresses and the fixture's own title reach
 * the runner.
 */
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEBUG_IDENTIFIER, WAIT_SCALE } from './lib.mjs';

const MAC = ['darwin'];
const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'src-tauri', 'tests', 'fixtures', 'audio', 'chapters.m4b');
const TITLE = 'Testbuch Kapitelspur';
const SHOP = 'https://payhip.com/Socinianism';

const PRE = `
  const q = await qa();
  const panelOf = () => q.panels().find((x) => x.kind === 'audiobooks');
  const el = () => { const p = panelOf(); return p ? q.element(p.id) : null; };
  const bookOf = async () => (await invoke('audiobooks_list')).find((b) => b.title === ${JSON.stringify(TITLE)});
  // log_entries' "after" counts revisions, logSeq sequence numbers: filter on both.
  const logged = async (after, prefix) => (await invoke('log_entries', { after, limit: 5000 })).entries.filter((e) => e.seq > after && String(e.message).startsWith(prefix));
  const importBook = async () => {
    const dialog = await waitFor(() => document.querySelector('.ab-import[role=dialog]'), 15000, 'import dialog');
    const row = await waitFor(() => dialog.querySelector('.ab-staged-row'), 20000, 'staged book');
    const title = row.querySelector('.ab-staged-title')?.textContent ?? '';
    click(await waitFor(() => [...dialog.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Import' && !b.disabled), 5000, 'import button'));
    await waitFor(() => !document.querySelector('.ab-import'), 20000, 'dialog closed');
    const heading = await waitFor(() => el()?.querySelector('.ab-hero-title'), 10000, 'book page');
    return { title, heading: heading.textContent };
  };
`;

/**
 * The single-instance plugin finds the running app through one socket in /tmp per identifier, for all
 * users of the Mac. If it belongs to somebody else, a second launch reaches nobody: say so instead of
 * timing out. (Files opened in the Finder arrive as Apple events and are not affected.)
 */
function foreignSocket() {
  const s = statSync(`/tmp/${DEBUG_IDENTIFIER.replace(/[.-]/g, '_')}_si.sock`, { throwIfNoEntry: false });
  return s !== undefined && s.uid !== process.getuid();
}

/**
 * Starts the app a second time with `file`, as the OS does for "Open with"; resolves with its exit
 * code. Without the QA hook: only the running instance answers the runner.
 */
function openWith(ctx, file) {
  const env = ctx.app.env();
  delete env.SOZZINI_QA_DIR;
  return new Promise((resolve) => {
    const p = spawn(ctx.bin, [file], { env, stdio: 'ignore' });
    const timer = setTimeout(() => p.kill(), 20000);
    p.on('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

/**
 * Polls `body` (statements returning a value) from the runner until it returns something truthy.
 * Long waits inside the page stall in a hidden window (WebKit throttles its timers more and more),
 * short evaluations do not.
 */
async function until(ctx, body, timeoutMs, label) {
  const t0 = Date.now();
  for (;;) {
    const v = await ctx.page(body, 10000);
    if (v) return v;
    if (Date.now() - t0 > timeoutMs * WAIT_SCALE) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

export default {
  area: 'audiobookshop',
  covers: { panels: ['audiobooks'], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'shop links',
      steps: [
        {
          name: 'shop and product pages',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              await resetLayout();
              const seq = await logSeq();
              const mode = await invoke('audiobooks_shop');
              q.open('audiobooks', { view: 'catalogue' });
              const opening = async (n) => { const l = await logged(seq, 'audiobook shop: opening '); return l.length >= n ? l.map((e) => String(e.message).slice(24)) : null; };
              const shop = await waitFor(() => el()?.querySelector('.ab-shop'), 10000, 'shop button');
              click(shop);
              await waitFor(() => opening(1), 5000, 'shop address');
              const edition = await waitFor(() => el().querySelector('button.ab-edition.is-available'), 5000, 'edition link');
              const label = edition.getAttribute('aria-label') ?? '';
              click(edition);
              const opened = await waitFor(() => opening(2), 5000, 'product address');
              const catalog = await invoke('audiobooks_catalog');
              const product = catalog.find((c) => 'https://payhip.com/' + c.payhipId === opened[1]);
              const text = el().textContent;
              const errors = await logErrors(seq);
              const refused = await invoke('audiobooks_shop_open', { edition: 'no-such-work:xx' }).then(() => 'opened', (e) => String(e));
              return { mode, opened, product: product ? { owned: product.owned, labelled: label.includes(product.title) } : null, hint: !!el().querySelector('.ab-shop-hint'), prices: /€|\\$|buy|kaufen/i.test(text), refused: refused.includes('[audiobook:shop]'), errors };
            `);
            ctx.check('this build links to the shop', r.mode === 'link', r.mode);
            ctx.check('"Shop" opens the shop', r.opened[0] === SHOP, r.opened[0]);
            ctx.check('an edition not in the library opens its product page of the catalogue', /^https:\/\/payhip\.com\/b\/[A-Za-z0-9]{5}$/.test(r.opened[1] ?? '') && r.product?.owned === null && r.product.labelled === true, r.opened[1]);
            ctx.check('no hint line and no prices in a linking build', r.hint === false && r.prices === false);
            ctx.check('any other address is refused', r.refused === true);
            ctx.check('no app-log errors in the catalogue', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
    {
      name: 'open with',
      platforms: MAC,
      steps: [
        {
          name: 'second launch with an .m4b',
          async run(ctx) {
            const foreign = foreignSocket();
            ctx.check('the instance socket is this user’s (another user of this Mac has run the app: build with another identifier and set SOZZINI_QA_IDENTIFIER)', !foreign);
            if (foreign) return;
            // The watch is offered only where it could run: a Downloads folder (lib.mjs App.env).
            mkdirSync(join(ctx.home, 'Downloads'), { recursive: true });
            const folder = join(ctx.home, 'Documents', 'Geöffnet');
            mkdirSync(folder, { recursive: true });
            const file = join(folder, 'Kapitelspur – geöffnet.m4b');
            copyFileSync(FIXTURE, file);
            const before = await ctx.page(`window.__qaShopSeq = await logSeq(); return await invoke('audiobooks_watch_state');`);
            const code = await openWith(ctx, file);
            await until(ctx, `return !!document.querySelector('.ab-import[role=dialog] .ab-staged-row');`, 20000, 'import preview');
            const r = await ctx.page(`${PRE} const asked = await importBook(); const b = await bookOf(); return { asked, stored: b ? { chapters: b.chapters } : null };`, 60000);
            const offer = await until(ctx, `const n = (await qa()).notice(); return n && /Downloads/.test(n.text) ? n.text : null;`, 8000, 'offer').catch(() => null);
            // The notice's button runs its action and closes it.
            if (offer) await ctx.page(`const q = await qa(); const ran = q.noticeAction(); q.clearNotice(); return ran;`);
            const watch = await until(ctx, `const s = await invoke('audiobooks_watch_state'); return s.running ? s : null;`, 5000, 'watch on').catch(() => ctx.page(`return await invoke('audiobooks_watch_state');`));
            ctx.check('the second launch hands the file over and exits', code === 0, code);
            ctx.check('the opened file is previewed before anything is imported', r.asked.title.includes(TITLE), r.asked.title);
            ctx.check('"Import" adds the book and opens it', r.stored?.chapters === 3 && r.asked.heading === TITLE, r.stored);
            ctx.check('the Downloads watch is offered once after the first import', before.offered === false && before.enabled === false && offer === 'Watch the Downloads folder for new audiobooks? Studio asks before every import.', { before, offer });
            ctx.check('the offer turns the watch on', watch.enabled === true && watch.running === true, watch);
            await ctx.page(`${PRE} click(await waitFor(() => [...el().querySelectorAll('button')].find((x) => x.textContent.trim() === 'All audiobooks'), 5000, 'back')); await waitFor(() => el().querySelector('.ab-card-title'), 5000, 'shelf'); return true;`);
            const again = await openWith(ctx, file);
            const heading = await until(ctx, `${PRE} return el()?.querySelector('.ab-hero-title')?.textContent ?? null;`, 15000, 'book page');
            const r2 = await ctx.page(`
              ${PRE}
              const books = (await invoke('audiobooks_list')).filter((b) => b.title === ${JSON.stringify(TITLE)}).length;
              const b = await bookOf();
              await invoke('audiobook_delete', { id: b.id });
              return { dialog: !!document.querySelector('.ab-import'), books, errors: await logErrors(window.__qaShopSeq) };
            `);
            ctx.check('opening it again opens the book without asking', again === 0 && heading === TITLE && r2.dialog === false && r2.books === 1, { again, heading, ...r2 });
            ctx.check('no app-log errors while opening files', r2.errors.length === 0, r2.errors);
          },
        },
      ],
    },
    {
      name: 'Downloads watch',
      platforms: MAC,
      steps: [
        {
          name: 'found, asked, imported; off',
          async run(ctx) {
            const downloads = join(ctx.home, 'Downloads');
            mkdirSync(downloads, { recursive: true });
            await ctx.page(`
              window.__qaShopSeq = await logSeq();
              const s = await invoke('audiobooks_watch_state');
              if (!s.running) await invoke('audiobooks_watch_set', { enabled: true });
              return true;
            `);
            const t0 = Date.now();
            copyFileSync(FIXTURE, join(downloads, 'Kapitelspur – Download.m4b'));
            const FOUND = `(await invoke('log_entries', { after: window.__qaShopSeq, limit: 5000 })).entries.filter((e) => e.seq > window.__qaShopSeq && String(e.message).startsWith('audiobook watch: found ')).length`;
            await until(ctx, `return ${FOUND} > 0;`, 12000, 'found');
            const foundMs = Date.now() - t0;
            // A window in the background asks when it gets the focus (QA windows never have it).
            const FOUND_NOTICE = `const n = (await qa()).notice(); return n && /^New audiobook/.test(n.text) ? n.text : null;`;
            let notice = await until(ctx, FOUND_NOTICE, 1500, 'notice').catch(() => null);
            const deferred = !notice;
            if (!notice) {
              await ctx.page(`window.dispatchEvent(new Event('focus')); return true;`);
              notice = await until(ctx, FOUND_NOTICE, 3000, 'notice');
            }
            const r = await ctx.page(`${PRE} const before = !!(await bookOf()); q.noticeAction(); q.clearNotice(); return { before };`);
            await until(ctx, `return !!document.querySelector('.ab-import[role=dialog] .ab-staged-row');`, 20000, 'import preview');
            const done = await ctx.page(`${PRE} const asked = await importBook(); const b = await bookOf(); return { asked, stored: b ? b.id : null };`, 60000);
            ctx.check('a new audiobook in Downloads is announced within 10 s', foundMs <= 10000, foundMs);
            ctx.check('the notice asks: "New audiobook found – import?"', notice === `New audiobook found – import “${TITLE}”?`, { notice, deferred });
            ctx.check('nothing is imported before the click', r.before === false);
            ctx.check('"Import" previews the book, imports and opens it', done.asked.title.includes(TITLE) && done.asked.heading === TITLE && !!done.stored, done.asked);
            const off = await ctx.page(`
              ${PRE}
              const seq = await logSeq();
              const settings = await waitFor(() => el()?.querySelector('[aria-label="Audiobook settings"]'), 5000, 'settings');
              click(settings);
              const sw = await waitFor(() => document.querySelector('[role=switch][aria-label="Watch for new audiobooks"]'), 5000, 'switch');
              const was = sw.getAttribute('aria-checked');
              click(sw);
              const s = await waitFor(async () => { const s = await invoke('audiobooks_watch_state'); return s.enabled ? null : s; }, 5000, 'off');
              await waitFor(() => sw.getAttribute('aria-checked') === 'false', 3000, 'switch off');
              const checked = sw.getAttribute('aria-checked');
              click(settings);
              q.clearNotice();
              window.__qaShopSeq = seq;
              return { was, checked, s };
            `);
            ctx.check('the settings switch turns the watch off', off.was === 'true' && off.checked === 'false' && off.s.running === false, off);
            copyFileSync(FIXTURE, join(downloads, 'Kapitelspur – später.m4b'));
            await new Promise((resolve) => setTimeout(resolve, 4500));
            const r2 = await ctx.page(`
              ${PRE}
              const later = ${FOUND};
              const b = await bookOf();
              await invoke('audiobook_delete', { id: b.id });
              return { later, notice: q.notice()?.text ?? null, errors: await logErrors(window.__qaShopSeq) };
            `);
            ctx.check('with the watch off a new file is not announced', r2.later === 0 && !/New audiobook/.test(r2.notice ?? ''), r2);
            ctx.check('no app-log errors during the watch', r2.errors.length === 0, r2.errors);
          },
        },
      ],
    },
  ],
};
