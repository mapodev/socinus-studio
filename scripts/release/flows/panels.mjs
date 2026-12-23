/**
 * Every panel of src/panels/registry.tsx opens and renders without an error.
 *
 *  - every panel opens: per panel kind, the panel is opened the way the palette opens it (next to a
 *    reader at John 3), shows content, no panel error notice (`.panel-crashed`), and the app log
 *    gets no window error, failed IPC call or panic while it opens.
 *  - the registry is the list: the window's registry has exactly the kinds listed here (a new
 *    panel must be added here and, with a real flow, to its area's file).
 *
 * Panels listed in `shallow` are covered only by this generic flow for now: the coverage gate
 * (coverage.test.mjs) prints them as a warning. Deepen one by writing a flow in its area's file,
 * adding the id to that file's `covers.panels` and removing it from `shallow` here.
 */
export const ALL_PANELS = [
  'home', 'reader', 'lexicon', 'search', 'share', 'library', 'work', 'guide', 'context', 'notes', 'collections',
  'crossrefs', 'compare', 'slides', 'wordstudy', 'wordlist', 'instant', 'pdf',
  'modules', 'commentary', 'dictionary', 'book', 'mybooks',
  'study', 'sermon', 'entity', 'explore', 'answer', 'echoes', 'shortcuts', 'plans', 'topics', 'persons', 'dossier', 'drill', 'rebuttal',
  'witnesses', 'timeline', 'constructions', 'refaudit', 'bookmarks', 'prayer', 'highlights', 'history', 'memory', 'bookbuilder',
  'log', 'atlas', 'synopsis', 'topical', 'quotes', 'preachinglog', 'trainer', 'prompter', 'quiz', 'progress',
  'audiobooks', 'onair',
];

/** Panels without a flow of their own yet (warning of the coverage gate). */
export const SHALLOW = [
  // Intentionally shallow (docs/RELEASE.md): their content comes only from files the user picks
  // (module and book import) or the clipboard, which the release runners cannot drive.
  'modules', 'commentary', 'dictionary', 'book', 'mybooks',
];

export default {
  area: 'panels',
  covers: { panels: ALL_PANELS, mcp: [] },
  shallow: SHALLOW,
  flows: [
    {
      name: 'the registry is the list',
      steps: [
        {
          name: 'registry',
          async run(ctx) {
            const kinds = await ctx.page(`return (await qa()).panelKinds();`);
            const missing = kinds.filter((k) => !ALL_PANELS.includes(k));
            const gone = ALL_PANELS.filter((k) => !kinds.includes(k));
            ctx.check('every registered panel is listed in flows/panels.mjs', missing.length === 0, missing);
            ctx.check('every listed panel is registered', gone.length === 0, gone);
          },
        },
      ],
    },
    {
      name: 'every panel opens',
      steps: [
        {
          name: 'every panel opens',
          async run(ctx) {
            for (const kind of ALL_PANELS) {
              let r;
              try {
                r = await ctx.page(
                  `
                  const q = await qa();
                  await resetLayout();
                  const seq = await logSeq();
                  const id = q.open(${JSON.stringify(kind)}, {});
                  if (!id) return { opened: false };
                  const el = await waitFor(() => { const e = q.element(id); return e && e.childElementCount > 0 && e; }, 15000, 'panel content').catch(() => q.element(id));
                  await settle(8000);
                  await sleep(300);
                  const crashed = !!el?.querySelector('.panel-crashed');
                  const text = (el?.innerText || '').trim().length;
                  const controls = el ? el.querySelectorAll('button, input, select, textarea, a, [tabindex]').length : 0;
                  const errors = await logErrors(seq);
                  const unstyled = unstyledControls();
                  const crooked = crookedChips();
                  const kindOpen = q.panels().some((p) => p.id === id && p.kind === ${JSON.stringify(kind)});
                  q.close(id);
                  return { opened: true, kindOpen, crashed, text, controls, errors, unstyled, crooked };
                `,
                  45000,
                );
              } catch (e) {
                r = { error: e.message };
              }
              const ok = r.opened === true && r.kindOpen && !r.crashed && (r.text > 0 || r.controls > 0) && r.errors.length === 0;
              ctx.check(`${kind} opens and renders without errors`, ok, r);
              if (r.unstyled?.length) ctx.check(`${kind}: every control has a style of the app`, false, r.unstyled, { controls: r.unstyled.length });
              if (r.crooked?.length) ctx.check(`${kind}: the letters of the A/B/C chips are in the middle`, false, r.crooked, { chips: r.crooked.length });
            }
            await ctx.page(`await resetLayout(); return true;`);
          },
        },
      ],
    },
  ],
};
