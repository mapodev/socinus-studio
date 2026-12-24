/**
 * Workspace templates (1.0.0 PT2, docs/PLAN-1.0.0-FEATURES.md §4).
 *
 *  - gallery and palette: ⌘K finds "Workspace Templates…" and a template; the gallery (Window ›
 *    Workspace Templates…) shows the seven built-in templates, each with a preview of its arrangement.
 *  - apply each built-in: every template (⌘1 … ⌘7) builds its panels; Sermon preparation links all
 *    of them in group A; Parallel is one reader with three panes (Luther 1912 · RNT 1630 · KJV);
 *    Undo brings the previous workspace back.
 *  - Live: applying it opens reader, prompter, slides, preaching log and verse lists and offers
 *    "Open Live Studio" (notice and gallery); on macOS the gallery button opens the Live Studio
 *    window (a QA-hook snapshot of the window `live` proves it), right before the restart closes it.
 *  - own templates: save the current workspace, rename, delete (undoable) in the gallery.
 *  - export → import (macOS: the QA hook presses the save and open panels): the exported file is
 *    imported as a second template, numbered, with the same arrangement; the file is removed again.
 *  - restart: a saved template survives a restart of the app.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sleep } from './lib.mjs';

const IDS = ['study', 'parallel', 'exegesis', 'wordstudy', 'works', 'sermon', 'live'];

/** Panels each built-in opens (sorted kinds). */
const KINDS = {
  study: ['home', 'lexicon', 'reader'],
  parallel: ['reader'],
  exegesis: ['context', 'guide', 'lexicon', 'reader'],
  wordstudy: ['reader', 'search', 'wordstudy'],
  works: ['library', 'reader', 'work'],
  sermon: ['guide', 'notes', 'reader', 'sermon', 'slides'],
  live: ['collections', 'preachinglog', 'prompter', 'reader', 'slides'],
};

/**
 * Names of this run's own templates. The web view keeps its local storage outside the throw-away
 * home (WebKit's data folder of the debug build), so templates of an earlier run may still be there:
 * names unique per run, and the flow removes its own again.
 */
const RUN = `QA ${Date.now().toString(36)}`;
const NAME = `${RUN} template`;
const RENAME_FROM = `${RUN} rename me`;
const RENAME_TO = `${RUN} renamed`;

/** Whether the import was checked: not on runners whose open panel selects no file (below). */
let imported = false;

/** Page snippet: removes this run's templates from the stored ones. */
const FORGET = `
  localStorage.setItem('sozzini.layouts', JSON.stringify(JSON.parse(localStorage.getItem('sozzini.layouts') ?? '[]').filter((l) => !String(l?.name).startsWith(${JSON.stringify(RUN)}))));
`;

/** Page snippet: the gallery and its parts. */
const GALLERY = `
  const dialog = () => document.querySelector('.tpl-dialog');
  const card = (key) => dialog()?.querySelector('.tpl-card[data-template="' + key + '"]');
  const openGallery = async () => {
    if (!dialog()) q.run('workspace-templates');
    return waitFor(dialog, 10000, 'template gallery');
  };
  const closeGallery = async () => {
    const d = dialog();
    if (d) { click(d.querySelector('.tpl-close')); await waitFor(() => !dialog(), 5000, 'gallery closed'); }
  };
  const ownButton = (label) => [...(dialog()?.querySelectorAll('.tpl-own button') ?? [])].find((b) => b.textContent.trim().startsWith(label));
  const mine = () => [...(dialog()?.querySelectorAll('.tpl-card[data-template^="u:"]') ?? [])].map((c) => c.dataset.template.slice(2));
  const saved = () => JSON.parse(localStorage.getItem('sozzini.layouts') ?? '[]').map((l) => l.name);
`;

/** Page snippet: names a template in the gallery's form (save or rename) and submits it. */
const NAME_IT = `
  const nameIt = async (value) => {
    const form = await waitFor(() => dialog()?.querySelector('.tpl-name-form'), 5000, 'name form');
    setValue(form.querySelector('input'), value);
    await sleep(50);
    click(form.querySelector('button[type="submit"]'));
    await waitFor(() => !dialog()?.querySelector('.tpl-name-form'), 5000, 'name form closed');
  };
`;

/** Page snippet: kinds and link groups of the open panels. */
const STATE = `
  const kinds = () => q.panels().map((p) => p.kind).sort();
  const groups = () => q.panels().map((p) => p.params.group ?? null);
`;

export default {
  area: 'templates',
  covers: { panels: [], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'workspace templates: gallery, apply, undo',
      steps: [
        {
          name: 'the palette finds the gallery and a template',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout();
              const q = await qa();
              q.run('palette');
              const input = await waitFor(() => document.querySelector('.palette-backdrop input'), 5000, 'palette');
              const rows = async (text) => {
                setValue(input, text);
                await sleep(300);
                return [...document.querySelectorAll('.palette-backdrop .palette-row .palette-label')].map((l) => l.textContent);
              };
              const gallery = (await rows('workspace templates'))[0] ?? '';
              const sermon = (await rows('sermon preparation')).slice(0, 3);
              const byWord = (await rows('template live')).slice(0, 3);
              q.run('palette');
              await waitFor(() => !document.querySelector('.palette-backdrop'), 5000, 'palette closed').catch(() => null);
              return { gallery, sermon, byWord };
            `);
            ctx.check('⌘K: "workspace templates" finds the gallery first', /^Workspace Templates/.test(r.gallery), r);
            ctx.check('⌘K: "sermon preparation" finds the template', r.sermon.some((l) => l === 'Template: Sermon Preparation'), r);
            ctx.check('⌘K: "template live" finds the Live template', r.byWord.some((l) => l === 'Template: Live'), r);
          },
        },
        {
          name: 'the gallery shows seven templates with previews',
          async run(ctx) {
            const r = await ctx.page(`
              const q = await qa();
              ${GALLERY}
              await openGallery();
              await settle(3000);
              const cards = [...dialog().querySelectorAll('.tpl-card[data-template^="b:"]')];
              const previews = cards.map((c) => c.querySelectorAll('svg.tpl-thumb .tpl-group').length);
              click(card('b:parallel'));
              await sleep(200);
              const panes = [...dialog().querySelectorAll('.tpl-preview .tpl-pane-label')].map((l) => l.textContent);
              const title = dialog().querySelector('h2')?.textContent ?? '';
              const keys = cards.map((c) => c.querySelector('kbd')?.textContent ?? '');
              return { ids: cards.map((c) => c.dataset.template.slice(2)), previews, panes, title, keys };
            `);
            ctx.check('the gallery lists the seven built-in templates in order', JSON.stringify(r.ids) === JSON.stringify(IDS), r);
            ctx.check('every card has a preview of its groups', r.previews.length === 7 && r.previews.every((n) => n > 0), r);
            ctx.check('the Parallel preview shows one reader with Luther 1912 · RNT 1630 · KJV', JSON.stringify(r.panes) === JSON.stringify(['LUT1912', 'RNT1630', 'KJV']), r);
            ctx.check('the cards carry their shortcuts ⌘1 … ⌘7', r.keys.every((k, i) => k.endsWith(String(i + 1))), r);
          },
        },
        {
          name: 'every built-in template builds its panels, Undo restores',
          async run(ctx) {
            const r = await ctx.page(`
              const q = await qa();
              ${GALLERY}
              ${STATE}
              await closeGallery();
              await resetLayout();
              const out = {};
              for (const id of ${JSON.stringify(IDS)}) {
                const before = q.panels().map((p) => p.id).join(',');
                await runAction('layout-' + id);
                await waitFor(() => q.panels().map((p) => p.id).join(',') !== before, 10000, id + ' applied');
                await settle(4000, 300);
                out[id] = { kinds: kinds(), groups: groups(), params: q.panels().map((p) => p.params) };
              }
              // Undo goes back one template: from Live to Sermon preparation.
              await appUndo();
              await waitFor(() => kinds().join() === ${JSON.stringify(KINDS.sermon.join())}, 10000, 'undo to sermon').catch(() => null);
              const afterOne = kinds();
              q.clearNotice();
              return { out, afterOne };
            `, 120000);
            for (const id of IDS) ctx.check(`${id}: builds ${KINDS[id].join(', ')}`, JSON.stringify(r.out[id]?.kinds) === JSON.stringify(KINDS[id]), r.out[id]);
            ctx.check('Sermon preparation: every panel in link group A', r.out.sermon?.groups.length === 5 && r.out.sermon.groups.every((g) => g === 'A'), r.out.sermon);
            const par = r.out.parallel?.params?.[0];
            const panes = par?.split?.panes ? Object.values(par.split.panes).map((p) => p.source) : [];
            ctx.check('Parallel: one reader on Luther 1912 with RNT 1630 and KJV panes', par?.version === 'LUT1912' && JSON.stringify(panes) === JSON.stringify(['RNT1630', 'KJV']), par);
            ctx.check('Undo restores the previous workspace (Live → Sermon preparation)', JSON.stringify(r.afterOne) === JSON.stringify(KINDS.sermon), r.afterOne);
          },
        },
        {
          name: 'Sermon preparation from the gallery, then Undo',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout();
              const q = await qa();
              ${GALLERY}
              ${STATE}
              const start = kinds();
              await openGallery();
              click(card('b:sermon'));
              await sleep(150);
              click(dialog().querySelector('.tpl-apply'));
              await waitFor(() => kinds().includes('sermon'), 10000, 'sermon template');
              await waitFor(() => !dialog(), 5000, 'gallery closed').catch(() => null);
              await settle(4000, 300);
              const applied = { kinds: kinds(), groups: groups() };
              await appUndo();
              await waitFor(() => !kinds().includes('sermon'), 10000, 'undone').catch(() => null);
              return { start, applied, undone: kinds() };
            `, 60000);
            ctx.check('the gallery applies Sermon preparation, all panels in group A', JSON.stringify(r.applied.kinds) === JSON.stringify(KINDS.sermon) && r.applied.groups.every((g) => g === 'A'), r);
            ctx.check('Undo brings the workspace before it back', JSON.stringify(r.undone) === JSON.stringify(r.start), r);
          },
        },
        {
          name: 'Live offers "Open Live Studio"',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout();
              const q = await qa();
              ${GALLERY}
              ${STATE}
              await runAction('layout-live');
              await waitFor(() => kinds().includes('prompter'), 10000, 'live template');
              const notice = await waitFor(() => q.notice(), 5000, 'notice').catch(() => null);
              const offer = document.querySelector('.menu-notice .menu-notice-action')?.textContent.trim() ?? '';
              await openGallery();
              click(card('b:live'));
              await sleep(150);
              const label = dialog().querySelector('.tpl-extra')?.textContent.trim() ?? '';
              await closeGallery();
              q.clearNotice();
              return { kinds: kinds(), notice: notice?.text ?? '', offer, label };
            `, 60000);
            ctx.check('Live opens reader, prompter, slides, preaching log and verse lists', JSON.stringify(r.kinds) === JSON.stringify(KINDS.live), r);
            ctx.check('a notice says the Live workspace is ready and offers "Open Live Studio"', /Live workspace is ready/.test(r.notice) && r.offer === 'Open Live Studio', r);
            ctx.check('the gallery offers "Open Live Studio" for the Live template', r.label === 'Open Live Studio', r);
          },
        },
        {
          name: 'save, rename and delete own templates',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout();
              const q = await qa();
              ${GALLERY}
              ${NAME_IT}
              await runAction('layout-exegesis');
              await waitFor(() => q.panels().some((p) => p.kind === 'context'), 10000, 'exegesis');
              await openGallery();
              click(dialog().querySelectorAll('.tpl-tool')[0]);
              await nameIt(${JSON.stringify(RENAME_FROM)});
              await waitFor(() => mine().includes(${JSON.stringify(RENAME_FROM)}), 5000, 'saved');
              const afterSave = mine();
              click(ownButton('Rename'));
              await nameIt(${JSON.stringify(RENAME_TO)});
              await waitFor(() => mine().includes(${JSON.stringify(RENAME_TO)}), 5000, 'renamed');
              const afterRename = mine();
              click(ownButton('Delete'));
              await waitFor(() => !mine().includes(${JSON.stringify(RENAME_TO)}), 5000, 'deleted');
              const afterDelete = mine();
              const notice = q.notice()?.text ?? '';
              await closeGallery();
              await appUndo();
              await waitFor(() => saved().includes(${JSON.stringify(RENAME_TO)}), 5000, 'undo delete').catch(() => null);
              const undone = saved();
              ${FORGET}
              return { afterSave, afterRename, afterDelete, notice, undone };
            `, 60000);
            ctx.check('"Save current workspace…" adds the template', r.afterSave.includes(RENAME_FROM), r);
            ctx.check('Rename renames it in place', r.afterRename.includes(RENAME_TO) && !r.afterRename.includes(RENAME_FROM), r);
            ctx.check('Delete removes it and offers Undo', !r.afterDelete.includes(RENAME_TO) && /deleted/i.test(r.notice), r);
            ctx.check('Undo brings the deleted template back', r.undone.includes(RENAME_TO), r);
          },
        },
      ],
    },
    {
      name: 'workspace templates: export, import, restart',
      platforms: ['darwin'],
      steps: [
        {
          name: 'export a template and import the file again',
          async run(ctx) {
            const panel = (button) => writeFileSync(join(ctx.qa, 'panel.txt'), button);
            // The export goes to a folder of this run. The panel opens where it was used last, on a
            // GitHub Mac's second run a place the app cannot write to (1.0.0-rc.2 and rc.3).
            const folder = join(ctx.work, 'template-export');
            mkdirSync(folder, { recursive: true });
            writeFileSync(join(ctx.qa, 'save-folder.txt'), folder);
            // OK of the save/open panel once it shows: on a loaded machine it opens late, and a press
            // before that goes nowhere (QA2: the import then timed out and left the gallery open).
            const okUntil = async (word) => {
              for (let i = 0; i < 12; i++) {
                await sleep(2500);
                panel('ok');
                await sleep(500);
                const seen = await ctx.page(`const x = (await qa()).notice(); return !!x && (/${word}/i.test(x.text) || x.error);`, 15000).catch(() => false);
                if (seen) return null;
              }
              // Still nothing: what the QA hook did with the presses (no panel, nothing chosen …).
              const hook = await ctx.page(`
                const p = await logPages(0);
                const out = p.entries.filter((e) => /qa hook: (panel|no open|nothing chosen)/.test(e.message)).map((e) => e.message.slice(0, 60));
                return out.slice(-4);`, 15000).catch((e) => String(e.message).slice(0, 80));
              console.log(`templates: no ${word} notice after the panel presses; qa hook: ${JSON.stringify(hook)}`);
              return String(hook);
            };
            // Save the Word study arrangement as a template and press Export… (the save panel opens).
            const exported = await ctx.page(`
              await resetLayout();
              const q = await qa();
              ${GALLERY}
              ${NAME_IT}
              await runAction('layout-wordstudy');
              await waitFor(() => q.panels().some((p) => p.kind === 'wordstudy'), 10000, 'word study');
              await openGallery();
              click(dialog().querySelectorAll('.tpl-tool')[0]);
              await nameIt(${JSON.stringify(NAME)});
              await waitFor(() => mine().includes(${JSON.stringify(NAME)}), 5000, 'saved');
              q.clearNotice();
              click(ownButton('Export'));
              return true;
            `);
            await okUntil('exported');
            const r1 = await ctx.page(`
              const q = await qa();
              const n = await waitFor(() => { const x = q.notice(); return x && (/exported/i.test(x.text) || x.error) && x; }, 20000, 'exported');
              return { text: n.text, error: n.error };
            `, 30000);
            const path = /exported: (\/.+\.json)/.exec(r1.text)?.[1] ?? null;
            const written = !!path && existsSync(path);
            ctx.check('Export… writes the template file through the save panel', exported === true && r1.error === false && written && path.includes('/template-export/'), r1, {
              error: r1.error, named: !!path, written, inFolder: !!path && path.includes('/template-export/'), osError: Number(/os error (\d+)/.exec(r1.text)?.[1] ?? 0), exists: /already exists/.test(r1.text),
            });
            let file = null;
            try {
              file = path && existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
              ctx.check('the file is a template of the arrangement only', file?.format === 'socinus-studio-template' && file?.version === 1 && file?.name === NAME && !/documentId|query/.test(JSON.stringify(file)), file);
              // Import… opens where the last file was, with the file selected: OK imports it.
              await ctx.page(`
                const q = await qa();
                ${GALLERY}
                q.clearNotice();
                click(dialog().querySelectorAll('.tpl-tool')[1]);
                return true;
              `);
              const stuck = await okUntil('imported');
              if (stuck !== null) {
                // The gallery must not stay over the window for the flows after this one.
                panel('cancel');
                await sleep(1500);
                await ctx.page(`const q = await qa(); ${GALLERY} await closeGallery(); return true;`, 15000).catch(() => null);
                const nothing = /nothing chosen/.test(stuck);
                // The open panel of the runner's older macOS may not select the file it opens at;
                // a script cannot choose one there (the panel runs in another process).
                if (nothing && process.env.GITHUB_ACTIONS === 'true') {
                  console.log('ui-flows:   Import…: not checked on this runner, its open panel selects no file');
                  return;
                }
                ctx.check('Import… reads the file through the open panel', false, stuck, { nothingChosen: nothing, noPanel: /no open or save panel/.test(stuck) });
                return;
              }
              const r2 = await ctx.page(`
                const q = await qa();
                ${GALLERY}
                const n = await waitFor(() => { const x = q.notice(); return x && (/imported/i.test(x.text) || x.error) && x; }, 20000, 'imported');
                await sleep(300);
                const both = mine();
                const layouts = JSON.parse(localStorage.getItem('sozzini.layouts') ?? '[]');
                const panelsOf = (name) => Object.values(layouts.find((l) => l.name === name)?.json.panels ?? {}).map((p) => p.contentComponent).sort();
                await closeGallery();
                return { text: n.text, error: n.error, both, original: panelsOf(${JSON.stringify(NAME)}), imported: panelsOf(${JSON.stringify(`${NAME} (2)`)}) };
              `, 30000);
              imported = r2.error === false && r2.both.includes(`${NAME} (2)`);
              ctx.check('Import… adds the file as a numbered second template', imported, r2);
              ctx.check('the imported template has the same panels', JSON.stringify(r2.imported) === JSON.stringify(KINDS.wordstudy) && JSON.stringify(r2.original) === JSON.stringify(r2.imported), r2);
            } finally {
              if (path) rmSync(path, { force: true });
            }
          },
        },
        {
          name: '"Open Live Studio" opens the Live Studio window',
          async run(ctx) {
            // Pressed last before the restart: the Live Studio starts camera and microphone, the
            // restart closes it again a few seconds later.
            const r = await ctx.page(`
              await resetLayout();
              const q = await qa();
              ${GALLERY}
              ${STATE}
              await runAction('layout-live');
              await waitFor(() => kinds().includes('prompter'), 10000, 'live template');
              await openGallery();
              click(card('b:live'));
              await sleep(150);
              const extra = dialog().querySelector('.tpl-extra');
              if (extra) click(extra);
              return { pressed: !!extra };
            `, 30000);
            // A snapshot of the window "live" is written only when that window exists (QA hook).
            const shot = join(ctx.work, 'live-studio.png');
            let exists = false;
            for (let i = 0; i < 6 && !exists; i += 1) {
              await sleep(2500);
              writeFileSync(join(ctx.qa, 'snap.txt'), `@live\n${shot}\n`);
              for (let j = 0; j < 8 && !exists; j += 1) {
                await sleep(500);
                exists = existsSync(shot);
              }
            }
            ctx.check('the gallery button opens the Live Studio window', r.pressed && exists, { pressed: r.pressed, snapshot: exists });
          },
        },
        {
          name: 'a saved template survives a restart',
          async run(ctx) {
            await ctx.restart('restart with templates');
            const r = await ctx.page(`
              await resetLayout();
              const q = await qa();
              ${GALLERY}
              await openGallery();
              const names = mine();
              click(card('u:' + ${JSON.stringify(NAME)}));
              await sleep(150);
              click(dialog().querySelector('.tpl-apply'));
              await waitFor(() => q.panels().some((p) => p.kind === 'wordstudy'), 10000, 'applied').catch(() => null);
              await settle(3000, 300);
              const kinds = q.panels().map((p) => p.kind).sort();
              ${FORGET}
              return { names, kinds };
            `, 60000);
            ctx.check(`the gallery still lists the saved ${imported ? 'and the imported ' : ''}template`, r.names.includes(NAME) && (!imported || r.names.includes(`${NAME} (2)`)), r, {
              saved: r.names.includes(NAME), imported: r.names.includes(`${NAME} (2)`),
            });
            ctx.check('applying the saved template builds its panels', JSON.stringify(r.kinds) === JSON.stringify(KINDS.wordstudy), r);
          },
        },
      ],
    },
  ],
};
