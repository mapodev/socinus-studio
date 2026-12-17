/**
 * Tools for answering the received doctrine: the objection trainer, the rebuttal builder and the
 * reference auditor (pasted text; the file picker is not driven). English UI (the flows start from
 * it); the steps match classes and aria attributes and compare with the IPC commands and the
 * stored data. Every flow removes what it created.
 *
 *  - drill: the trainer limited to the dossier "joh-1-1" has one new card; a round shows it, the
 *    answer is revealed, "Good" ends the round with a summary and stores the card; Edit › Undo takes
 *    the grade back; "Both" directions offer two new cards; broken card ids and states are refused.
 *  - rebuttal: a verse list is recognised as chips, one is removed; an unrecognised text finds
 *    nothing and cannot build; "Build response" lists one entry per passage with the John 1:1
 *    dossier, which opens the dossier; "Save as note" stores a note document (removed again); wrong
 *    argument types are refused.
 *  - refaudit: pasted text with valid and impossible references is checked: the count and the
 *    error filter match `audit_scan_text`, "All" lists every reference, a reference moves group A;
 *    text without references says so; a path that was never chosen in the file picker is refused.
 *  - document check (owner decision 2026-12-17): `dossier_check` on John 1:1 lists the dossier with
 *    its key terms (word data only, never the dossier's note) and says nothing was paused; the key
 *    terms are charged as a dossier read, so checking the same passage again is free and still
 *    answers in full.
 *
 * Only references, ids, counts and titles the flows wrote reach the runner (no dossier or work text).
 */
const PRE = `
  const q = await qa();
  const panelOf = (kind) => q.panels().find((x) => x.kind === kind);
  const el = (kind) => { const p = panelOf(kind); return p ? q.element(p.id) : null; };
  const undo = () => { document.activeElement?.blur?.(); q.run('edit-undo'); };
  const fails = async (cmd, args) => { try { await invoke(cmd, args); return false; } catch { return true; } };
  const byText = (root, sel, re) => [...root.querySelectorAll(sel)].find((b) => re.test(b.textContent.trim())) ?? null;
`;

const DOSSIER = 'joh-1-1';
const AUDIT_TEXT = 'As John 3:16 says, and Rom 8:28 too.\nBut John 3:99 is not a verse, nor is Jude 2:1.';

export default {
  area: 'apologetics',
  covers: { panels: ['drill', 'rebuttal', 'refaudit'], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'objection trainer: a round on one dossier, grade, undo',
      steps: [
        {
          name: 'one new card',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout();
              ${PRE}
              window.__qaDrillSeq = await logSeq();
              await invoke('user_drill_reset', { dossier: ${JSON.stringify(DOSSIER)} });
              const status = await invoke('dossier_status');
              q.open('drill', { dossier: ${JSON.stringify(DOSSIER)} }, { reuse: true });
              const root = await waitFor(() => el('drill')?.querySelector('.dr-stats') && el('drill'), 10000, 'trainer');
              await settle(3000);
              const stats = [...root.querySelectorAll('.dr-stats span')].map((s) => s.textContent.trim());
              const start = byText(root, '.ds-actions .ds-btn.primary', /^Start round$/);
              return { full: status.full, stats, only: /^Only this passage/.test(root.querySelector('.dr-only')?.textContent.trim() ?? ''), enabled: !!start && !start.disabled };
            `);
            ctx.check('the content package has the full dossier texts', r.full === true, r);
            ctx.check('the trainer on one dossier offers one new card', r.only && JSON.stringify(r.stats) === JSON.stringify(['Due: 0', 'New this round: 1', 'Learned: 0']) && r.enabled, r);
          },
        },
        {
          name: 'a round, grade, undo',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const root = el('drill');
              const card = async () => (await invoke('user_drill_cards')).find((c) => c.cardId === ${JSON.stringify(DOSSIER + ':f')}) ?? null;
              click(byText(root, '.ds-actions .ds-btn.primary', /^Start round$/));
              await waitFor(() => root.querySelector('.dr-card .dr-reveal'), 15000, 'card loaded');
              const progress = root.querySelector('.dr-progress span')?.textContent.trim();
              const titled = (root.querySelector('.dr-card .ds-title')?.textContent.trim().length ?? 0) > 0;
              const ask = root.querySelector('.dr-card .dr-ask')?.textContent.trim();
              click(root.querySelector('.dr-reveal .ds-btn.primary'));
              const grades = await waitFor(() => root.querySelectorAll('.dr-grades .dr-grade').length, 5000, 'grades').catch(() => 0);
              click(root.querySelector('.dr-grades .dr-grade.g2'));
              const done = await waitFor(() => root.querySelector('.ds-notice')?.textContent.trim(), 5000, 'round finished').catch(() => null);
              const stored = await waitFor(async () => (await card())?.reps === 1 && (await card()), 5000, 'stored card').catch(() => null);
              const learned = await waitFor(() => [...root.querySelectorAll('.dr-stats span')].some((s) => s.textContent.trim() === 'Learned: 1'), 5000, 'learned').then(() => true).catch(() => false);
              undo();
              const back = await waitFor(async () => (await card()) === null, 10000, 'undone').then(() => true).catch(() => false);
              click(byText(root, '.dr-dir .ds-btn', /^Both$/));
              const both = await waitFor(() => [...root.querySelectorAll('.dr-stats span')].some((s) => s.textContent.trim() === 'New this round: 2'), 5000, 'both directions').then(() => true).catch(() => false);
              return { progress, titled, ask, grades, done, stored: stored ? { grade: stored.lastGrade, due: stored.dueDay > stored.lastDay } : null, learned, back, both };
            `, 60000);
            ctx.check('a round shows the card with its prompt', r.progress === 'Card 1 of 1' && r.titled && /What is the Socinian answer\?$/.test(r.ask ?? ''), r);
            ctx.check('the answer is revealed with four grades; "Good" ends the round', r.grades === 4 && r.done === 'Round finished: 1 cards reviewed.', r);
            ctx.check('the graded card is stored and counted as learned', r.stored?.grade === 2 && r.stored.due && r.learned, r);
            ctx.check('Edit › Undo takes the grade back', r.back, r);
            ctx.check('"Both" directions offer two new cards', r.both, r);
          },
        },
        {
          name: 'refused input',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const errors = await logErrors(window.__qaDrillSeq ?? 0);
              const card = (patch) => ({ cardId: ${JSON.stringify(DOSSIER + ':f')}, ease: 2.5, interval: 1, reps: 1, lapses: 0, dueDay: 20001, lastDay: 20000, lastGrade: 2, ...patch });
              const res = {
                dir: await fails('user_drill_save', { card: card({ cardId: ${JSON.stringify(DOSSIER + ':x')} }) }),
                id: await fails('user_drill_save', { card: card({ cardId: "joh 1'1:f" }) }),
                ease: await fails('user_drill_save', { card: card({ ease: 9 }) }),
                grade: await fails('user_drill_save', { card: card({ lastGrade: 4 }) }),
              };
              res.none = !(await invoke('user_drill_cards')).some((c) => c.cardId.startsWith('joh'));
              await invoke('user_drill_reset', { dossier: ${JSON.stringify(DOSSIER)} });
              await resetLayout();
              return { errors, ...res };
            `);
            ctx.check('broken card ids and states are refused', r.dir && r.id && r.ease && r.grade, r);
            ctx.check('nothing invalid was stored', r.none, r);
            ctx.check('no window error, failed IPC call or panic before the refusals', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
    {
      name: 'rebuttal builder: verse list, response, note',
      steps: [
        {
          name: 'recognise a verse list',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout();
              ${PRE}
              window.__qaRebuttalSeq = await logSeq();
              q.open('rebuttal', {}, { reuse: true });
              const root = await waitFor(() => el('rebuttal')?.querySelector('.rb-input') && el('rebuttal'), 10000, 'rebuttal builder');
              const input = root.querySelector('.rb-input');
              const build = () => byText(root, '.ds-toolbar .ds-btn.primary', /^Build response$/);
              setValue(input, 'nothing to see here');
              await sleep(200);
              const none = { text: root.querySelector('.rb-found .muted')?.textContent.trim(), disabled: build()?.disabled };
              setValue(input, 'John 1:1; Phil 2:6; Gen 1:1');
              const three = await waitFor(() => root.querySelectorAll('.rb-chip').length === 3 && root.querySelector('.rb-found .muted').textContent.trim(), 5000, 'three passages').catch(() => null);
              click(root.querySelectorAll('.rb-chip button[aria-label="Remove passage"]')[2]);
              const two = await waitFor(() => root.querySelectorAll('.rb-chip').length === 2 && root.querySelector('.rb-found .muted').textContent.trim(), 5000, 'two passages').catch(() => null);
              return { none, three, two, enabled: build()?.disabled === false };
            `);
            ctx.check('an unrecognised text finds nothing and cannot build', r.none.text === 'No passage found yet.' && r.none.disabled === true, r.none);
            ctx.check('a verse list becomes chips, one is removed', r.three === '3 passages found' && r.two === '2 passages found' && r.enabled, r);
          },
        },
        {
          name: 'build, dossier, save as note',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const root = el('rebuttal');
              const docs = async () => invoke('user_list_documents', { filter: { tag: null, folderId: null, kind: null } });
              const before = (await docs()).map((d) => d.id);
              click(byText(root, '.ds-toolbar .ds-btn.primary', /^Build response$/));
              await waitFor(() => root.querySelectorAll('.rb-entry').length === 2, 60000, 'response');
              const entries = [...root.querySelectorAll('.rb-entry')].map((e) => ({ ref: e.querySelector('.rb-entry-head .ds-ref')?.textContent.trim(), dossier: !!e.querySelector('.rb-dossier'), none: /There is no dossier/.test(e.querySelector('.rb-entry-head').textContent) }));
              click(root.querySelector('.rb-entry .rb-dossier'));
              const dossier = await waitFor(() => panelOf('dossier')?.params.id, 10000, 'dossier panel').catch(() => null);
              q.activate(panelOf('rebuttal').id);
              click(byText(root, '.rb-export .ds-btn', /^Save as note$/));
              const doc = await waitFor(async () => (await docs()).find((d) => !before.includes(d.id)), 10000, 'note stored').catch(() => null);
              const saved = await waitFor(() => /^Saved: /.test(root.querySelector('.rb-export .muted')?.textContent.trim() ?? ''), 5000, 'saved').then(() => true).catch(() => false);
              if (doc) await invoke('user_delete_document', { id: doc.id });
              return { entries, dossier, doc: doc ? { title: doc.title, tags: doc.tags } : null, saved };
            `, 120000);
            ctx.check('the response has one entry per passage, each with a dossier or saying there is none', r.entries.length === 2 && r.entries[0].ref === 'John 1:1' && r.entries.every((e) => e.dossier !== e.none) && r.entries[0].dossier, r.entries);
            ctx.check('the dossier of John 1:1 opens', r.dossier === 'joh-1-1', r);
            ctx.check('"Save as note" stores a note document', /^Response: John 1:1/.test(r.doc?.title ?? '') && r.saved, r);
          },
        },
        {
          name: 'refused input',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const errors = await logErrors(window.__qaRebuttalSeq ?? 0);
              const res = {
                range: await fails('rebuttal_build', { ranges: [{ canonFrom: 'John 1:1', canonTo: 43001001 }], uiLang: 'en', versions: [] }),
                versions: await fails('rebuttal_build', { ranges: [], uiLang: 'en', versions: 'KJV' }),
              };
              await resetLayout();
              return { errors, ...res };
            `);
            ctx.check('wrong argument types are refused', r.range && r.versions, r);
            ctx.check('no window error, failed IPC call or panic before the refusals', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
    {
      name: 'reference auditor: pasted text',
      steps: [
        {
          name: 'check pasted text',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout();
              ${PRE}
              window.__qaAuditSeq = await logSeq();
              q.open('refaudit', {}, { reuse: true });
              const root = await waitFor(() => el('refaudit')?.querySelector('.ra-toolbar') && el('refaudit'), 10000, 'auditor');
              const empty = !!root.querySelector('.ra-empty');
              click(byText(root, '.ra-toolbar .ra-btn', /^Paste text$/));
              const area = await waitFor(() => root.querySelector('.ra-paste textarea'), 5000, 'paste field');
              setValue(area, ${JSON.stringify(AUDIT_TEXT)});
              await sleep(100);
              click(root.querySelector('.ra-paste .ra-btn.ra-primary'));
              const report = await invoke('audit_scan_text', { text: ${JSON.stringify(AUDIT_TEXT)}, options: { lang: 'auto', psalms: 'hebrew' }, ui: 'en' });
              await waitFor(() => root.querySelector('.ra-counts'), 30000, 'report');
              const pressed = root.querySelector('.ra-filters .ra-chip[aria-pressed="true"]');
              return {
                empty,
                counts: root.querySelector('.ra-counts')?.textContent.trim(), want: report.counts,
                filter: pressed?.textContent.replace(/\\s*\\d+$/, '').trim(), filterN: Number(pressed?.querySelector('.ra-n')?.textContent),
                rows: root.querySelectorAll('.ra-hits .ra-hit').length,
                errorRows: root.querySelectorAll('.ra-hits .ra-hit.ra-error').length,
              };
            `, 60000);
            ctx.check('without a text the auditor explains itself', r.empty, r);
            ctx.check('the count matches audit_scan_text', r.want.refs >= 4 && r.counts === `${r.want.refs} Bible references found`, r);
            ctx.check('the impossible references are shown under "Errors"', r.want.errors >= 2 && r.filter === 'Errors' && r.filterN === r.want.errors && r.rows === r.want.errors && r.errorRows === r.rows, r);
          },
        },
        {
          name: 'all references, go to one, no references',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const root = el('refaudit');
              const report = await invoke('audit_scan_text', { text: ${JSON.stringify(AUDIT_TEXT)}, options: { lang: 'auto', psalms: 'hebrew' }, ui: 'en' });
              click(byText(root, '.ra-filters .ra-chip', /^All/));
              const all = await waitFor(() => root.querySelectorAll('.ra-hits .ra-hit').length === report.hits.length && report.hits.length, 5000, 'all').catch(() => root.querySelectorAll('.ra-hits .ra-hit').length);
              const row = [...root.querySelectorAll('.ra-hits .ra-hit')].find((li) => li.querySelector('.ra-found')?.textContent.trim() === 'Rom 8:28');
              click(row?.querySelector('.ra-go'));
              const a = q.passage('A');
              // The paste field stays open after a check; the button toggles it.
              if (!root.querySelector('.ra-paste textarea')) click(byText(root, '.ra-toolbar .ra-btn', /^Paste text$/));
              const area = await waitFor(() => root.querySelector('.ra-paste textarea'), 5000, 'paste field');
              setValue(area, 'A text without any reference.');
              await sleep(100);
              click(root.querySelector('.ra-paste .ra-btn.ra-primary'));
              const none = await waitFor(() => /^No Bible references found\\.$/.test(root.querySelector('.ra-status')?.textContent.trim() ?? '') || [...root.querySelectorAll('.ra-status')].some((p) => p.textContent.trim() === 'No Bible references found.'), 15000, 'no references').then(() => true).catch(() => false);
              return { all, want: report.hits.length, go: a ? [a.book, a.chapter, a.verse] : null, none };
            `, 60000);
            ctx.check('"All" lists every reference', r.all === r.want, r);
            ctx.check('a reference moves group A', JSON.stringify(r.go) === '[45,8,28]', r);
            ctx.check('text without references says so', r.none, r);
          },
        },
        {
          name: 'refused input',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const errors = await logErrors(window.__qaAuditSeq ?? 0);
              const path = async (p) => { try { await invoke('audit_scan', { path: p, options: { lang: 'auto', psalms: 'hebrew' }, ui: 'en' }); return 'read'; } catch (e) { return String(e && e.message || e).slice(0, 40); } };
              const res = {
                unchosen: await path('/etc/hosts'),
                options: await fails('audit_scan_text', { text: 'John 3:16', options: { lang: 'klingon', psalms: 'hebrew' }, ui: 'en' }),
              };
              await resetLayout();
              return { errors, ...res };
            `);
            ctx.check('a path never chosen in the file picker is refused ([audit:pick])', r.unchosen.startsWith('[audit:pick]'), r);
            ctx.check('an unknown language is refused', r.options, r);
            ctx.check('no window error, failed IPC call or panic before the refusals', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
    {
      name: 'document check: key terms through the dossier read pot',
      steps: [
        {
          name: 'key terms of a cited passage',
          async run(ctx) {
            const r = await ctx.page(`
              const seq = await logSeq();
              const ranges = [{ canonFrom: 43001001, canonTo: 43001001 }, { canonFrom: 45008028, canonTo: 45008028 }];
              const a = await invoke('dossier_check', { ranges, uiLang: 'en' });
              const b = await invoke('dossier_check', { ranges, uiLang: 'en' });
              const entry = (c) => c.entries.find((e) => e.dossiers.some((d) => d.id === ${JSON.stringify(DOSSIER)}));
              const keys = new Set((entry(a)?.terms ?? []).flatMap((t) => Object.keys(t)));
              const errors = await logErrors(seq);
              return {
                checked: a.checked, found: !!entry(a), terms: entry(a)?.terms.length ?? 0, keys: [...keys].sort().join(','),
                pausedA: a.termsPaused, pausedB: b.termsPaused, sameTerms: JSON.stringify(entry(a)?.terms) === JSON.stringify(entry(b)?.terms),
                errors,
              };
            `, 60000);
            ctx.check('John 1:1 is checked and shows its dossier with key terms', r.checked === 2 && r.found && r.terms > 0, r);
            ctx.check('key terms carry word data only, never the dossier note', r.keys.split(',').every((k) => ['gloss', 'lemma', 'strong', 'testament', 'translit'].includes(k)), r);
            ctx.check('nothing is paused; the same check again is free and complete', r.pausedA === null && r.pausedB === null && r.sameTerms, r);
            ctx.check('no window error, failed IPC call or panic', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
  ],
};
