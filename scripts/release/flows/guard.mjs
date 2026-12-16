/**
 * Export guard (src-tauri/src/guard/, export rule v2, docs/adr/0001-export-rule-v2.md): copying
 * protected text within the limits succeeds, more than one action may hand out is held back.
 *
 *  - read a work: the work panel shows a section of a work found by a word search.
 *  - copy within the limits: a 100-character quote of a protected work (cite_work_quote) and a
 *    note export of three short quotes (user_export_quotes) come back whole, not truncated.
 *  - over the limit is refused: one export of 45 whole blocks from 45 sections of one work hands
 *    out at most 40 sections and at most 30,000 characters; the rest is held back (no text). The
 *    free RNT 1630 is not counted.
 *
 * No text of a work is ever returned to the runner: only lengths and flags.
 */
export default {
  area: 'guard',
  covers: { panels: ['work'], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'copy within the limits, refuse over the limit',
      steps: [
        {
          name: 'find a work',
          async run(ctx) {
            const r = await ctx.page(`
              const page = await invoke('search_works', { query: { all: [[{ kind: 'term', text: 'Christus' }]], not: [], near: [] }, filter: {}, offset: 0, limit: 500 });
              const sections = new Map();
              for (const h of page.hits) {
                if (h.kind !== 'block') continue;
                const m = sections.get(h.workId) ?? new Map();
                if (!m.has(h.sectionId)) m.set(h.sectionId, h.blockId);
                sections.set(h.workId, m);
              }
              const [workId, blocks] = [...sections.entries()].sort((a, b) => b[1].size - a[1].size)[0] ?? [null, new Map()];
              const works = await invoke('list_works');
              const w = works.find((x) => x.id === workId);
              window.__qaGuard = { workId, slug: w?.slug, lang: w?.lang, blocks: [...blocks.entries()] };
              return { total: page.total, workId, sections: blocks.size, slug: !!w?.slug };
            `);
            ctx.check('a word search in the works finds a work with many sections', r.workId != null && r.sections >= 3 && r.slug, r);
            ctx.shared.guardSections = r.sections;
          },
        },
        {
          name: 'read a work',
          async run(ctx) {
            const r = await ctx.page(`
              const q = await qa();
              await resetLayout();
              const g = window.__qaGuard;
              const [sectionId, blockId] = g.blocks[0];
              const id = q.open('work', { workId: g.workId, sectionId, blockId, nav: Date.now() }, { reuse: true });
              const el = await waitFor(() => { const e = q.element(id); return e && (e.innerText || '').trim().length > 200 && e; }, 15000, 'work text').catch(() => q.element(id));
              await settle();
              return { chars: (el?.innerText || '').trim().length, crashed: !!el?.querySelector('.panel-crashed') };
            `);
            ctx.check('the work panel shows the section', r.chars > 200 && !r.crashed, r);
          },
        },
        {
          name: 'copy within the limits',
          async run(ctx) {
            const r = await ctx.page(`
              const g = window.__qaGuard;
              const [, blockId] = g.blocks[0];
              const one = await invoke('cite_work_quote', { workId: g.workId, blockId, start: 0, end: 100 });
              const anchors = g.blocks.slice(0, 3).map(([, b]) => ({ type: 'work', workSlug: g.slug, lang: g.lang, blockId: b, charStart: 0, charEnd: 60 }));
              const three = await invoke('user_export_quotes', { anchors, defaultVersion: 'KJV' });
              const free = await invoke('user_export_quotes', { anchors: [{ type: 'bible', version: 'RNT1630', canonFrom: 43003016, canonTo: 43003016 }], defaultVersion: 'KJV' });
              return {
                one: { len: (one.text || '').length, truncated: one.truncated },
                three: three.map((x) => ({ len: (x.text || '').length, truncated: x.truncated, protected: x.protected })),
                free: free.map((x) => ({ len: (x.text || '').length, protected: x.protected, truncated: x.truncated })),
              };
            `);
            ctx.check('a 100-character quote of a protected work is copied whole', r.one.len > 20 && r.one.len <= 102 && r.one.truncated === false, r.one);
            ctx.check('three short quotes are exported whole', r.three.length === 3 && r.three.every((x) => x.len > 0 && !x.truncated && x.protected), r.three);
            ctx.check('the free RNT 1630 is exported unprotected', r.free.length === 1 && r.free[0].len > 20 && r.free[0].protected === false, r.free);
          },
        },
        {
          name: 'over the limit is refused',
          async run(ctx) {
            if ((ctx.shared.guardSections ?? 0) < 41) {
              // Find 45 sections of one work through more searches (one block per section).
              await ctx.page(`
                const g = window.__qaGuard;
                const have = new Map(g.blocks);
                for (const word of ['Gott', 'Deus', 'God', 'Bóg', 'Christ', 'Geist', 'Sohn', 'Vater', 'Glauben', 'Schrift']) {
                  if (have.size >= 45) break;
                  const page = await invoke('search_works', { query: { all: [[{ kind: 'term', text: word }]], not: [], near: [] }, filter: { workId: g.workId }, offset: 0, limit: 500 });
                  for (const h of page.hits) if (h.kind === 'block' && !have.has(h.sectionId)) have.set(h.sectionId, h.blockId);
                }
                g.blocks = [...have.entries()];
                return g.blocks.length;
              `, 180000);
            }
            const r = await ctx.page(`
              const g = window.__qaGuard;
              const anchors = g.blocks.slice(0, 45).map(([, b]) => ({ type: 'work', workSlug: g.slug, lang: g.lang, blockId: b, charStart: 0, charEnd: 100000 }));
              try {
                const out = await invoke('user_export_quotes', { anchors, defaultVersion: 'KJV' });
                const given = out.filter((x) => x.text);
                return { n: anchors.length, given: given.length, chars: given.reduce((a, x) => a + x.text.length, 0), held: out.filter((x) => !x.text || x.truncated).length };
              } catch (e) {
                return { n: anchors.length, error: String(e && e.message || e).slice(0, 40) };
              }
            `, 180000);
            ctx.check('45 sections of one work were found for the test', r.n >= 41, r);
            ctx.check('one export hands out at most 40 sections', r.error === undefined && r.given <= 40, r);
            ctx.check('one export hands out at most 30,000 characters', r.error === undefined && r.chars <= 30_000 + 45 * 2, r);
            ctx.check('the rest is held back', r.error === undefined && r.held > 0, r);
            await ctx.page(`delete window.__qaGuard; await resetLayout(); return true;`);
          },
        },
      ],
    },
  ],
};
