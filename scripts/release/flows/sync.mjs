/**
 * Sync status indicator and the completed sync cycle (feature 21) in the top bar, as a user meets
 * them. English UI; the steps match data attributes, roles and aria attributes of
 * `src/app/sync/SyncIndicator.tsx` and compare with `sync_status`.
 *
 *  - unlinked: no indicator in the top bar; pausing is refused while sync is not set up.
 *  - link: a subfolder of a detected cloud folder is refused without a dialog pick (audit F4); a
 *    sync file in a "Dropbox" folder of the run's home (a detected cloud folder), plaintext only
 *    by explicit choice (audit F7), makes the indicator appear "up to date" with an icon, a text
 *    and a polite live region; a new bookmark is sent: the details (a dialog) list it under "Sent"
 *    with the last run's time and warn that the set is not encrypted.
 *  - pause and resume: "Pause" in the details stops every cycle (a new bookmark stays waiting,
 *    the last run does not move), "Resume" syncs it at once.
 *  - moved file and offline: the sync file renamed in its folder is found and followed (§9.6); the
 *    folder taken away shows "Offline" with a readable message and the next attempt, and putting
 *    it back plus "Sync now" brings the indicator back to "up to date".
 *  - unlink: the indicator disappears again.
 *
 * Windows resolves the home folder from the user profile, not from the run's throw-away home, so
 * the linked steps would touch the real profile there: on Windows only the unlinked step runs.
 * Only states, counts and file names reach the runner, never user text.
 */
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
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
  const btn = (root, name) => [...root.querySelectorAll('button')].find((b) => b.textContent.trim() === name) || null;
  const bookmark = (verse) => invoke('user_add_bookmark', { anchor: { type: 'bible', version: null, canonFrom: verse, canonTo: verse }, label: '' });
`;

const linkable = () => process.platform !== 'win32';

export default {
  area: 'sync',
  covers: { panels: [], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'sync status indicator: states, details, pause and resume, moved file, offline',
      steps: [
        {
          name: 'unlinked: no indicator, pause refused',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              await resetLayout();
              const s = await status();
              let refused = false;
              try { await invoke('sync_pause', { paused: true }); } catch { refused = true; }
              return { linked: s.linked, indicator: !!ind(), refused, fields: ['userPaused', 'lastRun', 'nextRetryAt'].every((k) => k in s) };
            `);
            ctx.check('no indicator while sync is not set up', r.linked === false && r.indicator === false, r);
            ctx.check('pausing is refused while not linked', r.refused === true, r);
            ctx.check('the status carries pause, last run and next attempt', r.fields === true, r);
          },
        },
        {
          name: 'link a cloud folder: up to date, details list what was sent',
          async run(ctx) {
            if (!linkable()) return void ctx.check('linked steps run on macOS and Linux only (home folder)', true);
            const folder = join(ctx.home, 'Dropbox');
            mkdirSync(folder, { recursive: true });
            ctx.shared.syncFolder = folder;
            const sub = join(folder, 'sub');
            mkdirSync(sub, { recursive: true });
            const r = await ctx.page(`
              ${PRE}
              let subRefused = false;
              try { await invoke('sync_create', { folder: ${JSON.stringify(sub)}, deviceName: 'QA', passphrase: null, plaintext: true }); } catch (e) { subRefused = String(e).includes('sync.err.path'); }
              let plainRefused = false;
              try { await invoke('sync_create', { folder: ${JSON.stringify(folder)}, deviceName: 'QA', passphrase: null }); } catch (e) { plainRefused = String(e).includes('sync.err.plainNotChosen'); }
              const linkedAfterRefusal = (await status()).linked;
              await invoke('sync_create', { folder: ${JSON.stringify(folder)}, deviceName: 'QA', passphrase: null, plaintext: true });
              await waitFor(() => state() === 'upToDate' || state() === 'idle', 20000, 'indicator');
              const first = state();
              const live = ind().querySelector('[role="status"][aria-live="polite"]');
              await firstCycle();
              await bookmark(43003016);
              await invoke('sync_now');
              const s = await sentOr(waitFor(async () => { const x = await status(); return (x.lastRun?.sent ?? []).some(([e]) => e === 'bookmark') && x; }, 30000), 'bookmark');
              await waitFor(() => state() === 'upToDate', 10000, 'up to date');
              const d = await details();
              const sent = d.querySelector('[data-testid="sync-sent"]')?.textContent ?? '';
              const run = d.querySelector('[data-testid="sync-last-run"]')?.textContent ?? '';
              const out = {
                subRefused,
                plainRefused,
                linkedAfterRefusal,
                plainWarned: /Not encrypted/.test(d.querySelector('[data-testid="sync-plain"]')?.textContent ?? ''),
                first,
                icon: !!ind().querySelector('svg'),
                text: ind().querySelector('.sync-ind-text')?.textContent ?? '',
                live: live?.textContent ?? '',
                role: d.getAttribute('role'),
                expanded: ind().querySelector('.sync-ind-main').getAttribute('aria-expanded'),
                sent, run,
                wrote: s.lastRun.wrote,
                links: ['Sync now', 'Pause', 'Sync settings …'].every((n) => !!btn(d, n)),
              };
              closeDetails();
              return out;
            `);
            rmSync(sub, { recursive: true, force: true });
            ctx.check('a subfolder of a cloud folder is refused without a dialog pick (audit F4)', r.subRefused === true, r);
            ctx.check('a new set without passphrase needs the explicit plaintext choice (audit F7)', r.plainRefused === true && r.linkedAfterRefusal === false, r);
            ctx.check('the details warn that the set is not encrypted (audit F7)', r.plainWarned === true, r);
            ctx.check('the indicator appears once linked', r.first === 'upToDate' || r.first === 'idle', r);
            ctx.check('up to date shows an icon and a text with the time', r.icon && /^Synced \d/.test(r.text), r);
            ctx.check('state changes go to a polite live region', r.live.startsWith('Sync: '), r);
            ctx.check('the details are a dialog opened by the indicator', r.role === 'dialog' && r.expanded === 'true', r);
            ctx.check('the last run wrote the file and lists the bookmark as sent', r.wrote === true && /Bookmarks\s*1/.test(r.sent) && /ms\./.test(r.run), r);
            ctx.check('the details offer Sync now, Pause and the settings', r.links, r);
          },
        },
        {
          name: 'pause and resume',
          async run(ctx) {
            if (!linkable()) return void ctx.check('linked steps run on macOS and Linux only (home folder)', true);
            const r = await ctx.page(`
              ${PRE}
              const d = await details();
              click(btn(d, 'Pause'));
              await waitFor(() => state() === 'paused', 10000, 'paused');
              const before = (await status()).lastRun?.at;
              await bookmark(43003017);
              await sleep(8000);
              const s = await status();
              const d2 = await details();
              const pausedText = d2.querySelector('[data-testid="sync-details-state"]')?.textContent ?? '';
              const nowDisabled = btn(d2, 'Sync now')?.disabled;
              click(btn(d2, 'Resume'));
              const resumed = await waitFor(async () => { const x = await status(); return !x.userPaused && x.pendingChanges === 0 && (x.lastRun?.at ?? 0) > (before ?? 0) && x; }, 30000, 'resumed').catch(() => null);
              await waitFor(() => state() === 'upToDate', 10000, 'up to date').catch(() => null);
              closeDetails();
              return { userPaused: s.userPaused, pending: s.pendingChanges, sameRun: s.lastRun?.at === before, pausedText, nowDisabled, resumed: !!resumed, after: state() };
            `);
            ctx.check('Pause stops every cycle; the new bookmark waits', r.userPaused === true && r.pending > 0 && r.sameRun, r);
            ctx.check('the details say the changes are kept; Sync now is off', /paused/.test(r.pausedText) && r.nowDisabled === true, r);
            ctx.check('Resume syncs the waiting change at once', r.resumed && r.after === 'upToDate', r);
          },
        },
        {
          name: 'renamed file is followed, offline folder is shown and recovers',
          async run(ctx) {
            if (!linkable()) return void ctx.check('linked steps run on macOS and Linux only (home folder)', true);
            const folder = ctx.shared.syncFolder;
            const main = join(folder, 'Socinus Sync.sscloud');
            const renamed = join(folder, 'QA renamed.sscloud');
            renameSync(main, renamed);
            const r1 = await ctx.page(`
              ${PRE}
              await invoke('sync_now');
              await waitFor(async () => { const x = await status(); return (x.file ?? '').endsWith('QA renamed.sscloud') && x.state === 'synced'; }, 30000, 'followed').catch(() => null);
              await waitFor(() => state() === 'upToDate', 10000, 'up to date').catch(() => null);
              return { file: (await status()).file ?? '', state: state() };
            `);
            ctx.check('a renamed sync file is found in its folder and followed', r1.file.endsWith('QA renamed.sscloud') && r1.state === 'upToDate', r1);
            const away = `${folder}-away`;
            renameSync(folder, away);
            const r2 = await ctx.page(`
              ${PRE}
              await invoke('sync_now');
              await waitFor(() => state() === 'offline', 30000, 'offline').catch(() => null);
              const d = await details();
              const out = {
                state: state(),
                text: ind().querySelector('.sync-ind-text')?.textContent ?? '',
                message: d.querySelector('[data-testid="sync-details-state"]')?.textContent ?? '',
                retry: /Next attempt at/.test(d.textContent),
                bareCode: /E_[A-Z]/.test(d.textContent),
              };
              closeDetails();
              return out;
            `);
            ctx.check('a missing folder shows offline with a readable message', r2.state === 'offline' && r2.text.length > 0 && r2.message.length > 5 && !r2.bareCode, r2);
            ctx.check('the details name the next attempt', r2.retry, r2);
            renameSync(away, folder);
            const r3 = await ctx.page(`
              ${PRE}
              await invoke('sync_now');
              await waitFor(() => state() === 'upToDate', 30000, 'back').catch(() => null);
              return { state: state(), failures: (await status()).consecutiveFailures };
            `);
            ctx.check('back online, "Sync now" brings it up to date', r3.state === 'upToDate' && r3.failures === 0, r3);
          },
        },
        {
          name: 'unlink',
          async run(ctx) {
            if (!linkable()) return void ctx.check('linked steps run on macOS and Linux only (home folder)', true);
            const r = await ctx.page(`
              ${PRE}
              await invoke('sync_unlink');
              await waitFor(() => !ind(), 10000, 'gone').catch(() => null);
              return { indicator: !!ind(), linked: (await status()).linked };
            `);
            ctx.check('unlinking hides the indicator', r.indicator === false && r.linked === false, r);
            const folder = ctx.shared.syncFolder;
            if (folder && existsSync(folder)) {
              const left = readdirSync(folder);
              ctx.check('the folder holds the sync file and no temporary files', left.includes('QA renamed.sscloud') && !left.some((n) => n.includes('.tmp-')), left);
              rmSync(folder, { recursive: true, force: true });
            }
          },
        },
      ],
    },
  ],
};
