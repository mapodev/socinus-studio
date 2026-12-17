/**
 * Reader: find on page, chapter navigation, edition switch, parallel editions.
 *
 *  - find (0.4.0): ⌘F / Ctrl+F opens the find bar in the reader, a word of the chapter is found.
 *  - find next and close: Enter moves to the next match, Escape closes the bar.
 *  - navigate: next/previous chapter buttons change the passage of link group A, the title and the
 *    verses (data-canon); the passage of another book shows its verses; the last chapter of a book
 *    continues with the next book.
 *  - edition switch: the edition select shows John 3:16 in KJV and LUT1912 with the text the
 *    content package has for it (IPC get_chapter).
 *  - parallel editions: parallel mode shows one column per edition with John 3:16 in each; an
 *    edition added through "+ Edition" gets its column.
 */
const NEXT = /^(Next chapter|Nächstes Kapitel|Następny rozdział)$/;
const PREV = /^(Previous chapter|Vorheriges Kapitel|Poprzedni rozdział)$/;

/** Page snippet: the reader panel's element `el` and its id `id` (opened by resetLayout). */
const READER = `
  const q = await qa();
  const id = await resetLayout();
  const el = await waitFor(() => q.element(id)?.querySelector('[data-ctx="verse"]') && q.element(id), 20000, 'reader verses');
`;

export default {
  area: 'reader',
  covers: { panels: ['reader'], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'find',
      steps: [
        {
          name: 'find',
          async run(ctx) {
            const r = await ctx.page(`
              // A slow first start (debug build on a CI runner) may still be loading the chapter.
              await settle(10000);
              const text = document.querySelector('.rd-text');
              if (!text) return { error: 'no reader text' };
              (text.closest('[tabindex]') || text).focus();
              const mac = navigator.platform.startsWith('Mac');
              const ev = new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true });
              (document.activeElement || document.body).dispatchEvent(ev);
              for (let i = 0; i < 50 && !document.querySelector('.find-bar .find-input'); i++) await sleep(100);
              const input = document.querySelector('.find-bar .find-input');
              if (!input) return { bar: false };
              // "Gott" in a German edition (0.4.0), "God" in the others (the default edition follows the UI language).
              const word = /Gott/.test(document.querySelector('.rd-scroll')?.textContent || '') ? 'Gott' : 'God';
              Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, word);
              input.dispatchEvent(new Event('input', { bubbles: true }));
              await sleep(800);
              // A slower machine (debug build on a CI runner) may need longer than 0.8 s to count.
              for (let i = 0; i < 40 && !/\\d/.test(document.querySelector('.find-bar .find-count')?.textContent ?? ''); i++) await sleep(100);
              return { bar: true, count: document.querySelector('.find-bar .find-count')?.textContent ?? '' };
            `);
            ctx.check('⌘F opens the find bar in the reader', r.bar === true, r);
            ctx.check('the find bar finds a word of the chapter', /\d/.test(r.count ?? ''), r);
          },
        },
      ],
    },
    {
      name: 'find next and close',
      steps: [
        {
          name: 'find next and close',
          async run(ctx) {
            const r = await ctx.page(`
              ${READER}
              const v = await q.passage('A');
              const scroll = el.querySelector('.rd-scroll') || el;
              scroll.focus();
              key(scroll, 'f', { mod: true });
              const input = await waitFor(() => el.querySelector('.find-bar .find-input'), 5000, 'find bar');
              // A word every edition of John 3 has several times: the verse numbers are not text.
              const word = (el.querySelector('[data-canon="43003016"]')?.textContent || '').match(/\\p{L}{4,}/u)?.[0] || 'God';
              setValue(input, word);
              const count = () => el.querySelector('.find-bar .find-count')?.textContent || '';
              const first = await waitFor(() => /\\d/.test(count()) && count(), 5000, 'match count');
              key(input, 'Enter', { code: 'Enter' });
              await sleep(400);
              const second = count();
              key(input, 'Escape', { code: 'Escape' });
              await sleep(400);
              return { passage: v, word, first, second, open: !!el.querySelector('.find-bar') };
            `);
            ctx.check('the find bar counts the matches of a word of John 3:16', /\d/.test(r.first), r);
            ctx.check('Enter moves to the next match (or stays on the only one)', r.second !== '' && (r.second !== r.first || /^1\D+1$/.test(r.first.trim())), r);
            ctx.check('Escape closes the find bar', r.open === false, r);
          },
        },
      ],
    },
    {
      name: 'navigate',
      steps: [
        {
          name: 'navigate',
          async run(ctx) {
            const r = await ctx.page(`
              ${READER}
              const canons = () => [...el.querySelectorAll('[data-ctx="verse"][data-canon]')].map((v) => Number(v.dataset.canon));
              const title = () => el.querySelector('.rd-title')?.textContent?.trim() ?? '';
              const button = (re) => [...el.querySelectorAll('button[aria-label]')].find((b) => re.test(b.getAttribute('aria-label')));
              const out = { start: { p: q.passage('A'), title: title(), first: canons()[0] } };
              click(button(${NEXT}));
              await waitFor(() => canons()[0] === 43004001, 10000, 'John 4');
              out.next = { p: q.passage('A'), title: title(), first: canons()[0] };
              click(button(${PREV}));
              await waitFor(() => canons()[0] === 43003001, 10000, 'John 3 again');
              out.prev = { p: q.passage('A'), first: canons()[0] };
              q.setPassage('A', { book: 45, chapter: 8, verse: 28 });
              await waitFor(() => canons().includes(45008028), 10000, 'Romans 8:28');
              out.romans = { title: title(), has: true };
              q.setPassage('A', { book: 43, chapter: 21 });
              await waitFor(() => canons()[0] === 43021001, 10000, 'John 21');
              click(button(${NEXT}));
              await waitFor(() => canons()[0] === 44001001, 10000, 'Acts 1');
              out.acts = q.passage('A');
              return out;
            `);
            ctx.check('the reader starts at John 3', r.start.p.book === 43 && r.start.p.chapter === 3 && r.start.first === 43003001, r.start);
            ctx.check('"Next chapter" shows John 4 and moves link group A', r.next.p.chapter === 4 && r.next.first === 43004001, r.next);
            ctx.check('the title follows the chapter', r.next.title !== r.start.title && /4/.test(r.next.title), [r.start.title, r.next.title]);
            ctx.check('"Previous chapter" goes back to John 3', r.prev.p.chapter === 3 && r.prev.first === 43003001, r.prev);
            ctx.check('a passage of another book shows its verses (Romans 8:28)', r.romans.has === true, r.romans);
            ctx.check('after the last chapter of John comes Acts 1', r.acts.book === 44 && r.acts.chapter === 1, r.acts);
          },
        },
      ],
    },
    {
      name: 'edition switch',
      steps: [
        {
          name: 'edition switch',
          async run(ctx) {
            const r = await ctx.page(`
              ${READER}
              const out = {};
              for (const code of ['KJV', 'LUT1912']) {
                const select = await waitFor(() => el.querySelector('select.rd-version'), 5000, 'edition select');
                const has = [...select.options].some((o) => o.value === code);
                if (!has) { out[code] = { missing: true, options: [...select.options].map((o) => o.value) }; continue; }
                setValue(select, code);
                const rows = await invoke('get_chapter', { version: code, book: 43, chapter: 3 });
                const want = rows.find((v) => v.verse === 16)?.text ?? '';
                const words = want.split(/\\s+/).slice(0, 4).join(' ');
                const shown = await waitFor(() => { const t = verseText(el.querySelector('[data-canon="43003016"]') || document.createElement('i')); return t.includes(words) && t; }, 10000, code + ' text of John 3:16').catch(() => verseText(el.querySelector('[data-canon="43003016"]') || document.createElement('i')));
                out[code] = { param: q.panels().find((p) => p.id === id)?.params?.version, words, shown: shown.slice(0, 120), ok: shown.includes(words) && words.length > 10 };
              }
              return out;
            `);
            ctx.check('KJV shows John 3:16 as the content package has it', r.KJV?.ok === true && r.KJV.param === 'KJV', r.KJV);
            ctx.check('LUT1912 shows John 3:16 as the content package has it', r.LUT1912?.ok === true && r.LUT1912.param === 'LUT1912', r.LUT1912);
            ctx.check('KJV John 3:16 begins "For God so loved"', /^For God so loved/.test(r.KJV?.words ?? ''), r.KJV?.words);
            ctx.check('LUT1912 John 3:16 begins "Also hat Gott die Welt"', /^Also hat Gott die/.test(r.LUT1912?.words ?? ''), r.LUT1912?.words);
          },
        },
      ],
    },
    {
      name: 'parallel editions',
      steps: [
        {
          name: 'parallel editions',
          async run(ctx) {
            const r = await ctx.page(`
              ${READER}
              q.updateParams(id, { version: 'KJV', mode: 'parallel', parallel: ['KJV', 'LUT1912'] });
              const cell = (code) => el.querySelector('.rd-par-cell[data-version="' + code + '"] [data-canon="43003016"]');
              await waitFor(() => cell('KJV') && cell('LUT1912'), 15000, 'parallel columns');
              const out = { kjv: verseText(cell('KJV')).slice(0, 60), lut: verseText(cell('LUT1912')).slice(0, 60), heads: el.querySelectorAll('.rd-par-head').length };
              const add = el.querySelector('.rd-add select');
              out.addSelect = !!add;
              if (add && [...add.options].some((o) => o.value === 'BSB')) {
                setValue(add, 'BSB');
                out.bsb = !!(await waitFor(() => cell('BSB'), 10000, 'BSB column').catch(() => null));
                out.parallel = q.panels().find((p) => p.id === id)?.params?.parallel;
              }
              q.updateParams(id, { mode: 'read' });
              await waitFor(() => !el.querySelector('.rd-parallel') && el.querySelector('select.rd-version'), 10000, 'back to reading mode');
              out.back = true;
              return out;
            `);
            ctx.check('parallel mode shows John 3:16 in KJV and LUT1912 side by side', /God/.test(r.kjv) && /Gott/.test(r.lut), r);
            ctx.check('an edition added with "+ Edition" gets its own column', r.bsb === true && (r.parallel ?? []).includes('BSB'), r);
            ctx.check('reading mode comes back with the edition select', r.back === true, r);
          },
        },
      ],
    },
  ],
};
