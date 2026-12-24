/**
 * Own data of sync format 1.2 (docs/sync/SPEC.md §7.7, §7.8, §12.2) as a user meets it: an own
 * cross reference with a type, a chain and a chapter marked as read are sent with "Sync now" and the
 * details of the top-bar indicator list them under "Sent"; unmarking sends the delete. English UI;
 * compares with `sync_status`.
 *
 * Runs after `sync.mjs` (which unlinks at its end) with a sync file of its own in a "OneDrive"
 * folder of the run's home (a detected cloud folder itself: without a dialog pick, a subfolder of
 * one is refused, audit F4). Windows resolves the home folder from the user profile, not from the
 * run's throw-away home, so the linked steps would touch the real profile there: on Windows the
 * steps only check that sync is not set up. Only states, counts and entity names reach the runner,
 * never user text.
 */
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const PRE = `
  const ind = () => document.querySelector('[data-testid="sync-indicator"]');
  const state = () => ind()?.dataset.state ?? null;
  const status = () => invoke('sync_status');
  // Linking is followed by a cycle of its own after the debounce (5 s). A change made just before it
  // goes out with that cycle, and the empty one of "Sync now" replaces it as the last run before
  // anyone can read it. The steps therefore change data only after the first cycle.
  const firstCycle = () => waitFor(async () => (await status()).lastRun, 30000, 'first cycle');
  // names state (or error code) and waiting changes in the public log when the wait runs out
  const sentOr = async (wait, what) => wait.catch(async () => {
    const x = await status();
    throw new Error('timed out waiting for sent ' + what + ' ' + (x.error ?? x.state) + ' left ' + x.pendingChanges);
  });
  const details = async () => {
    if (!document.querySelector('[data-testid="sync-details"]')) click(ind().querySelector('.sync-ind-main'));
    return waitFor('[data-testid="sync-details"]', 5000, 'sync details');
  };
  const closeDetails = () => { if (document.querySelector('[data-testid="sync-details"]')) key(document.body, 'Escape', { code: 'Escape' }); };
  const sentAfter = async (entities, since) => {
    await invoke('sync_now');
    return sentOr(waitFor(async () => {
      const x = await status();
      const sent = (x.lastRun?.sent ?? []).map(([e]) => e);
      return (x.lastRun?.at ?? 0) > since && entities.every((e) => sent.includes(e)) && x;
    }, 30000), entities[0]);
  };
`;

const linkable = () => process.platform !== 'win32';

export default {
  area: 'syncdata',
  covers: { panels: [], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'sync format 1.2: own cross references and chains reach the file',
      steps: [
        {
          name: 'link a sync file of its own',
          async run(ctx) {
            if (!linkable()) {
              const r = await ctx.page(`${PRE} return { linked: (await status()).linked };`);
              return void ctx.check('linked steps run on macOS and Linux only (home folder); not linked here', r.linked === false, r);
            }
            const folder = join(ctx.home, 'OneDrive');
            mkdirSync(folder, { recursive: true });
            ctx.shared.syncDataFolder = folder;
            const r = await ctx.page(`
              ${PRE}
              await resetLayout();
              await invoke('sync_create', { folder: ${JSON.stringify(folder)}, deviceName: 'QA data', passphrase: null, plaintext: true });
              await waitFor(() => state() === 'upToDate' || state() === 'idle', 20000, 'indicator');
              await firstCycle();
              const s = await status();
              return { linked: s.linked, state: state() };
            `);
            ctx.check('a new sync file is linked', r.linked === true && (r.state === 'upToDate' || r.state === 'idle'), r);
          },
        },
        {
          name: 'an own cross reference and a chain are sent and named in the details',
          async run(ctx) {
            if (!linkable()) return void ctx.check('linked steps run on macOS and Linux only (home folder)', true);
            const r = await ctx.page(`
              ${PRE}
              const since = (await status()).lastRun?.at ?? 0;
              await invoke('crosslink_create', { input: { from: [43003016, 43003016], to: [45005008, 45005008], kind: 'parallel', label: 'QA', note: '' } });
              await invoke('chain_create', { input: { title: 'QA chain', intro: '', members: [{ range: [43014028, 43014028], note: '' }, { range: [46015028, 46015028], note: '' }] } });
              const s = await sentAfter(['userXref', 'xrefChain', 'xrefChainItem'], since);
              await waitFor(() => state() === 'upToDate', 10000, 'up to date');
              const d = await details();
              const sent = d.querySelector('[data-testid="sync-sent"]')?.textContent ?? '';
              closeDetails();
              const n = Object.fromEntries(s.lastRun.sent);
              return { wrote: s.lastRun.wrote, n, xref: /Own cross references\\s*1/.test(sent), chains: /Cross-reference chains\\s*1/.test(sent), items: /Chain passages\\s*2/.test(sent) };
            `);
            ctx.check('the run wrote the file with the link, the chain and its two passages', r.wrote === true && r.n.userXref === 1 && r.n.xrefChain === 1 && r.n.xrefChainItem === 2, r);
            ctx.check('the details name them in plain words', r.xref && r.chains && r.items, r);
          },
        },
        {
          name: 'a chapter marked as read is sent and unmarking sends the delete',
          async run(ctx) {
            if (!linkable()) return void ctx.check('linked steps run on macOS and Linux only (home folder)', true);
            const r = await ctx.page(`
              ${PRE}
              let since = (await status()).lastRun?.at ?? 0;
              await invoke('reading_mark', { chapters: [{ book: 19, chapter: 23 }], version: 'KJV' });
              const s = await sentAfter(['readChapter'], since);
              await waitFor(() => state() === 'upToDate', 10000, 'up to date');
              const d = await details();
              const named = /Chapters read\\s*1/.test(d.querySelector('[data-testid="sync-sent"]')?.textContent ?? '');
              closeDetails();
              since = s.lastRun.at;
              await invoke('reading_unmark', { chapters: [{ book: 19, chapter: 23 }] });
              const u = await sentAfter(['readChapter'], since);
              const left = (await invoke('reading_coverage', { query: {} })).chapters.filter((c) => c.book === 19 && c.chapter === 23).length;
              return { n: Object.fromEntries(s.lastRun.sent).readChapter, named, unmarked: Object.fromEntries(u.lastRun.sent).readChapter, left };
            `);
            ctx.check('the read chapter is one record in the file', r.n === 1, r);
            ctx.check('the details name it in plain words', r.named === true, r);
            ctx.check('unmarking sends the record again (its delete) and leaves no reading', r.unmarked === 1 && r.left === 0, r);
          },
        },
        {
          name: 'unlink and clean up',
          async run(ctx) {
            if (!linkable()) return void ctx.check('linked steps run on macOS and Linux only (home folder)', true);
            const r = await ctx.page(`
              ${PRE}
              await invoke('sync_unlink');
              await waitFor(() => !ind(), 10000, 'gone').catch(() => null);
              return { linked: (await status()).linked };
            `);
            ctx.check('unlinked again', r.linked === false, r);
            const folder = ctx.shared.syncDataFolder;
            if (folder && existsSync(folder)) rmSync(folder, { recursive: true, force: true });
          },
        },
      ],
    },
  ],
};
