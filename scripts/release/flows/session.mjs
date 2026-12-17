/**
 * Quit and start again (runs last: it restarts the app).
 *
 *  - restart: the workspace comes back; no panic, render error or failed shelf command in the app
 *    log of the whole run; the session files were written and hold no dropped path. On macOS
 *    (where the import flows dropped a book): the book is still on the shelf, nothing is imported
 *    or asked again, and the path of the last run is no longer approved (`[module:pick]`: the UI
 *    asks to choose the file again).
 */
import { droppedDoc, META } from './import.mjs';

export default {
  area: 'session',
  covers: { panels: [], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'restart',
      steps: [
        {
          name: 'quit and start again',
          async run(ctx) {
            await ctx.restart('second start');
          },
        },
        {
          name: 'restart',
          async run(ctx) {
            const mac = ctx.platform === 'darwin';
            const r = await ctx.page(`
              await sleep(4000);
              return { list: await invoke('books_list') };
            `);
            if (mac) {
              ctx.check('the book is still on the shelf after a restart', r.list.length === 1 && r.list[0].title === 'Notizen über die Dreieinigkeit', r.list.map((b) => b.title));
            } else {
              ctx.check('the shelf is empty (no import ran on this platform)', r.list.length === 0, r.list.map((b) => b.title));
            }
            const log = ctx.app.appLog();
            const bad = [...log.split('\n'), ...ctx.app.allOut.split('\n')].filter((l) => /books_create|books_pick|books_from_clipboard|\[module:pick\]| panic: |panicked|ui:react:/.test(l));
            ctx.check('no failed shelf command, panic or render error in the app log', bad.length === 0, bad.slice(0, 5).join('\n'));
            if (mac) {
              const doc = droppedDoc(ctx);
              const again = await ctx.page(`
                try { await invoke('books_create', { path: ${JSON.stringify(doc)}, meta: ${META} }); return 'read without a new choice'; }
                catch (e) { return String(e && e.message || e); }
              `);
              ctx.check('a path chosen in the last run must be chosen again ([module:pick])', again.startsWith('[module:pick]'), again);
            }
            // The workspace is saved as the session files: no dropped path may be in them (0.3.1
            // saved it there and replayed it on every start).
            const saved = ctx.app.sessionFiles();
            const name = 'Notizen über die Trinität';
            ctx.check('the session files were written', saved.length > 0, 'no sessions.json/windows.json');
            ctx.check('no dropped path in the saved workspace', !saved.some((t) => t.includes(name.normalize('NFC')) || t.includes(name.normalize('NFD')) || t.includes('"drop"')));
          },
        },
        {
          name: 'workspace restored',
          async run(ctx) {
            const r = await ctx.page(`
              const q = await qa();
              await settle();
              return { kinds: q.panels().map((p) => p.kind) };
            `);
            ctx.check('the restored workspace has a reader', r.kinds.includes('reader'), r.kinds);
          },
        },
      ],
    },
  ],
};
