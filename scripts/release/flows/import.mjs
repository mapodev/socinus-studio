/**
 * Import of documents onto the shelf (issue #16, import QA 0.4.0). The QA hook drops files and
 * drags text only on macOS (src-tauri/src/qahook.rs), so these flows run there.
 *
 *  - drop: a Markdown document from folders written decomposed (NFD, as Finder does) dropped onto
 *    the window becomes one book, with linked Bible references.
 *  - in-app drag: a drag with a source in the app reaches the page as HTML5 events (tabs, list
 *    rows); a drag from another app goes to the file-drop handler (src-tauri/src/dragroute.rs).
 *  - duplicate: the UI hands the path back in the composed spelling (NFC): it is still found as
 *    approved, and the second import is refused as a duplicate.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const MAC = ['darwin'];
const META = `{ title: '', author: '', license: '', lang: '', description: '', bookType: '' }`;

/** The dropped document (created once per run, also used by the session flow). */
export function droppedDoc(ctx) {
  if (ctx.shared.doc) return ctx.shared.doc;
  const folder = join(ctx.home, 'Documents', 'ARTIEKLN UND BÜCHER', 'Bibel Projekt', 'Trinität').normalize('NFD');
  mkdirSync(folder, { recursive: true });
  const doc = join(folder, 'Notizen über die Trinität – Römerbrief.md'.normalize('NFD'));
  writeFileSync(doc, '# Notizen über die Dreieinigkeit\n\nWie Joh 3,16 sagt, hat Gott die Welt geliebt.\n\n## Römerbrief\n\nVgl. Röm 8,28 und Röm 5,8; dazu 1 Kor 8,6.\n');
  ctx.shared.doc = doc;
  return doc;
}

export default {
  area: 'import',
  covers: { panels: [], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'drop',
      platforms: MAC,
      steps: [
        {
          name: 'drop',
          async run(ctx) {
            const doc = droppedDoc(ctx);
            writeFileSync(join(ctx.qa, 'drop.txt'), `${doc}\n`);
            const books = await ctx.page(`
              for (let i = 0; i < 80; i++) {
                const list = await invoke('books_list');
                if (list.length > 0) { await sleep(500); return { list: await invoke('books_list'), shelf: document.body.innerText.includes('Notizen über die Dreieinigkeit') }; }
                await sleep(250);
              }
              return { list: await invoke('books_list'), shelf: false };
            `);
            const list = books.list;
            ctx.check('a dropped document becomes one book', list.length === 1, list.map((b) => b.title));
            ctx.check('the book keeps its title', list[0]?.title === 'Notizen über die Dreieinigkeit', list[0]?.title);
            ctx.check('its Bible references are linked at import', (list[0]?.stats?.refs ?? 0) >= 4 && list[0]?.stats?.refsLinked === true, list[0]?.stats);
            ctx.check('the shelf shows the book', books.shelf === true);
          },
        },
      ],
    },
    {
      name: 'in-app drag',
      platforms: MAC,
      steps: [
        {
          name: 'in-app drag',
          async run(ctx) {
            const listen = `
              window.__dnd = { dom: [], tauri: [], text: null };
              for (const type of ['dragenter', 'dragover', 'drop']) {
                window.addEventListener(type, (e) => {
                  window.__dnd.dom.push(type);
                  e.preventDefault();
                  if (type === 'drop') window.__dnd.text = e.dataTransfer?.getData('text/plain') ?? null;
                }, true);
              }
              const I = window.__TAURI_INTERNALS__;
              for (const event of ['tauri://drag-enter', 'tauri://drag-drop']) {
                await invoke('plugin:event|listen', { event, target: { kind: 'Any' }, handler: I.transformCallback(() => window.__dnd.tauri.push(event)) });
              }
              return true;`;
            const collect = `
              for (let i = 0; i < 30 && !window.__dnd.dom.includes('drop') && !window.__dnd.tauri.includes('tauri://drag-drop'); i++) await sleep(150);
              await sleep(400);
              const r = { ...window.__dnd };
              window.__dnd.dom = []; window.__dnd.tauri = []; window.__dnd.text = null;
              return r;`;
            await ctx.page(listen);
            writeFileSync(join(ctx.qa, 'drag.txt'), 'in-app\ntext:socinus-probe\n');
            const inApp = await ctx.page(collect);
            ctx.check('an in-app drag reaches the page (HTML5 drop with its data)', inApp.text === 'socinus-probe', inApp);
            ctx.check('an in-app drag does not go to the file-drop handler', inApp.tauri.length === 0, inApp);
            writeFileSync(join(ctx.qa, 'drag.txt'), 'external\ntext:socinus-probe\n');
            const external = await ctx.page(collect);
            ctx.check('a drag from another app goes to the file-drop handler', external.tauri.includes('tauri://drag-enter'), external);
            ctx.check('a drag from another app does not reach the page', !external.dom.includes('drop'), external);
          },
        },
      ],
    },
    {
      name: 'duplicate',
      platforms: MAC,
      steps: [
        {
          name: 'duplicate',
          async run(ctx) {
            const doc = droppedDoc(ctx);
            const r = await ctx.page(`
              try { await invoke('books_create', { path: ${JSON.stringify(doc.normalize('NFC'))}, meta: ${META} }); return 'imported twice'; }
              catch (e) { return String(e && e.message || e); }
            `);
            ctx.check('the composed (NFC) spelling of the dropped path is found as approved', !/module:pick/.test(r), r);
            ctx.check('a second import of the same file is refused as a duplicate', /duplicate/.test(r), r);
          },
        },
      ],
    },
  ],
};

export { META };
