/**
 * Vocabulary and parsing trainer (FEATURES N13), on a fresh profile in the English UI.
 *
 *  - menu: Study › Vocabulary & Parsing Trainer opens the panel with its three tabs and the empty
 *    state.
 *  - deck words: `trainer_deck_words` for "NT ≥ 50×" lists about 300 lemmas, all at least 50 times
 *    in the NT, most frequent first (the article), with lexicon form and gloss; John 3 as a chapter
 *    deck; no field carries passage text.
 *  - deck and round: "Create deck" with the default source stores the deck; "Start round" shows a
 *    Greek lemma; Space shows the meaning, 3 ("good") stores the card (reps 1, due tomorrow) and
 *    counts the review for today; Edit › Undo takes the practice back.
 *  - parsing: the Parsing tab (reached with →) draws forms; choosing a value in every group and
 *    Enter shows the feedback with the marked form in the original verse and the verse of a free
 *    edition (KJV/BSB); the result is counted per category. Gen 1 ברא forms are qal.
 *  - progress: the Progress tab shows today's count and says the progress is local (not synced).
 *  - refused: more than 20 parsing items, an unknown category, an invalid deck source and an
 *    out-of-range card state are rejected.
 */
const PRE = `
  const q = await qa();
  const el = () => { const p = q.panels().find((x) => x.kind === 'trainer'); return p ? q.element(p.id) : null; };
  const today = Math.round(Date.UTC(new Date().getFullYear(), new Date().getMonth(), new Date().getDate()) / 86400000);
  const state = () => invoke('trainer_state', { today });
  const tab = (name) => [...(el()?.querySelectorAll('[role="tab"]') ?? [])].find((b) => b.textContent.trim() === name) ?? null;
  const rejected = async (cmd, args) => { try { await invoke(cmd, args); return false; } catch { return true; } };
`;

export default {
  area: 'trainer',
  covers: { panels: ['trainer'], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'vocabulary and parsing trainer',
      steps: [
        {
          name: 'open from the menu',
          async run(ctx) {
            const r = await ctx.page(`
              const q0 = await qa();
              await resetLayout();
              ${PRE}
              const menu = q.actions().includes('panel-trainer');
              q.run('panel-trainer');
              await waitFor(() => el()?.querySelector('[role="tablist"]'), 15000, 'trainer panel');
              await settle();
              const tabs = [...el().querySelectorAll('[role="tab"]')].map((b) => b.textContent.trim());
              const s = await state();
              return { menu, tabs, decks: s.decks.length, empty: (el().textContent ?? '').includes('No decks yet') };
            `);
            ctx.check('Study › Vocabulary & Parsing Trainer is a menu action', r.menu === true, r);
            ctx.check('the panel has the tabs Vocabulary, Parsing, Progress', JSON.stringify(r.tabs) === JSON.stringify(['Vocabulary', 'Parsing', 'Progress']), r);
            ctx.check('a fresh profile has no decks and says so', r.decks === 0 && r.empty === true, r);
          },
        },
        {
          name: 'deck words',
          async run(ctx) {
            const r = await ctx.page(`
              const f = await invoke('trainer_deck_words', { spec: { kind: 'frequency', testament: 'NT', minTotal: 50 }, lang: 'en' });
              const john = await invoke('trainer_deck_words', { spec: { kind: 'range', canonFrom: 43003001, canonTo: 43003999 }, lang: 'en' });
              const keys = new Set(f.words.flatMap((w) => Object.keys(w)));
              return {
                n: f.words.length, truncated: f.truncated, first: f.words[0]?.strong,
                allFrequent: f.words.every((w) => w.total >= 50), sorted: f.words.every((w, i) => i === 0 || f.words[i - 1].total >= w.total),
                logos: f.words.find((w) => w.strong === 3056) ?? null,
                john: john.words.length, keys: [...keys].sort(),
              };
            `, 60000);
            ctx.check('NT ≥ 50× lists about 300 lemmas, the article first', r.n >= 250 && r.n <= 400 && r.first === 3588 && !r.truncated, r);
            ctx.check('every word occurs at least 50 times, most frequent first', r.allFrequent && r.sorted, r);
            ctx.check('λόγος comes with lemma, transliteration and gloss', r.logos?.lemma?.normalize('NFC') === 'λόγος'.normalize('NFC') && !!r.logos?.translit && !!r.logos?.gloss?.text, r.logos);
            ctx.check('John 3 as a chapter deck', r.john > 80 && r.john < 400, r.john);
            ctx.check('no field carries passage text', !r.keys.includes('text') && !r.keys.includes('segs'), r.keys);
          },
        },
        {
          name: 'deck and round',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const form = el().querySelector('form.tr-new');
              click([...form.querySelectorAll('button[type="submit"]')][0]);
              await waitFor(async () => (await state()).decks.length === 1, 10000, 'stored deck');
              const deck = (await state()).decks[0];
              const start = await waitFor(() => [...el().querySelectorAll('button')].find((b) => b.textContent.trim() === 'Start round' && !b.disabled), 60000, 'start button');
              click(start);
              const card = await waitFor(() => el().querySelector('.tr-card'), 10000, 'card');
              const lemma = el().querySelector('.tr-lemma')?.textContent ?? '';
              key(card, ' ');
              await waitFor(() => el().querySelector('.tr-gloss'), 5000, 'meaning');
              const gloss = el().querySelector('.tr-gloss')?.textContent ?? '';
              key(el().querySelector('.tr-card'), '3');
              const saved = await waitFor(async () => { const s = await state(); return s.cards.length === 1 && s; }, 10000, 'saved card');
              const c = saved.cards[0];
              const counted = saved.days.filter((d) => d.day === today).reduce((n, d) => n + d.reviews, 0);
              document.activeElement?.blur?.();
              await runAction('edit-undo');
              const undone = await waitFor(async () => (await state()).cards.length === 0, 10000, 'undone practice').catch(() => false);
              return { deck: deck.name, spec: deck.spec, lemma, greek: /[\\u0370-\\u03ff\\u1f00-\\u1fff]/.test(lemma), gloss, card: c, today, counted, undone };
            `, 90000);
            ctx.check('"Create deck" stores NT ≥ 50×', r.deck === 'NT ≥ 50×' && r.spec?.kind === 'frequency' && r.spec?.minTotal === 50, r);
            ctx.check('a round shows a Greek lemma and, on Space, its meaning', r.greek && r.gloss.length > 0, r);
            ctx.check('grade 3 stores the card: reps 1, due tomorrow, graded good', r.card?.reps === 1 && r.card?.dueDay === r.today + 1 && r.card?.lastGrade === 2, r.card);
            ctx.check('the review counts for today', r.counted === 1, r);
            ctx.check('Edit › Undo takes the practice back', r.undone === true, r);
          },
        },
        {
          name: 'parsing',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const vocab = tab('Vocabulary');
              vocab.focus();
              key(vocab, 'ArrowRight');
              // The selected tab renders after the key event (React flushes in a microtask).
              const selected = await waitFor(() => tab('Parsing')?.getAttribute('aria-selected') === 'true', 3000, 'Parsing selected')
                .then(() => 'true').catch(() => tab('Parsing')?.getAttribute('aria-selected') ?? null);
              const get = await waitFor(() => [...el().querySelectorAll('button')].find((b) => b.textContent.trim() === 'Get forms'), 5000, 'get forms');
              click(get);
              const form = await waitFor(() => el().querySelector('form.tr-parse'), 60000, 'parsing item');
              const surface = el().querySelector('.tr-lemma')?.textContent ?? '';
              const groups = [...form.querySelectorAll('fieldset.tr-dim')];
              for (const g of groups) click(g.querySelector('input[type="radio"]'));
              await sleep(100);
              click([...form.querySelectorAll('button[type="submit"]')][0]);
              const fb = await waitFor(() => el().querySelector('.tr-feedback'), 5000, 'feedback');
              const mark = fb.querySelector('.tr-verse mark')?.textContent ?? null;
              const translation = fb.querySelector('.tr-translation')?.textContent ?? '';
              const marked = groups.filter((g) => g.classList.contains('right') || g.classList.contains('wrong')).length;
              const s = await waitFor(async () => { const x = await state(); return x.parse.length > 0 && x; }, 10000, 'parse result');
              const gen1 = await invoke('trainer_parse_items', { request: { testament: 'OT', categories: ['verb'], strongs: [1254], ranges: [[1001001, 1001031]], count: 10, seed: 3, lang: 'en' } });
              return {
                selected, surface, groups: groups.length, marked, mark, translation,
                stat: s.parse[0], gen1: gen1.items.map((i) => i.answer.stem), gen1Dims: gen1.items[0]?.dims ?? [],
              };
            `, 90000);
            ctx.check('→ on the tab list selects Parsing', r.selected === 'true', r);
            ctx.check('an item asks for at least two features of a real form', r.surface.length > 0 && r.groups >= 2, r);
            ctx.check('checking marks every feature right or wrong', r.marked === r.groups, r);
            ctx.check('the feedback shows the form marked in its verse', r.mark === r.surface, r);
            ctx.check('and the verse of a free English edition', /\((KJV|BSB)\)/.test(r.translation), r.translation);
            ctx.check('the answer is counted per category', r.stat?.attempts === 1 && r.stat?.testament === 'NT', r.stat);
            ctx.check('Hebrew: ברא in Gen 1 is drilled as qal, stem first', r.gen1.length >= 4 && r.gen1.every((s) => s === 'qal') && r.gen1Dims[0] === 'stem', r);
          },
        },
        {
          name: 'progress',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              click(tab('Progress'));
              await waitFor(() => (el().textContent ?? '').includes('not synced'), 5000, 'progress tab');
              const text = el().textContent ?? '';
              return { local: text.includes('it is not synced'), parsing: text.includes('1 of 1 correct') || text.includes('0 of 1 correct'), bars: el().querySelectorAll('.tr-history li').length };
            `);
            ctx.check('Progress says the data stays local and in backups', r.local === true, r);
            ctx.check('Progress lists the parsing result and 14 days', r.parsing === true && r.bars === 14, r);
          },
        },
        {
          name: 'refused',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const base = { testament: 'NT', categories: [], count: 5, seed: 1, lang: 'en' };
              return {
                many: await rejected('trainer_parse_items', { request: { ...base, count: 21 } }),
                category: await rejected('trainer_parse_items', { request: { ...base, categories: ['particle'] } }),
                spec: await rejected('trainer_deck_save', { id: null, name: 'x', spec: { kind: 'range', canonFrom: 1, canonTo: 2 } }),
                card: await rejected('trainer_card_save', { card: { testament: 'NT', strong: 3056, ease: 9, interval: 1, reps: 1, lapses: 0, dueDay: today, lastDay: today, lastGrade: 2, updatedAt: 0 } }),
                decks: (await state()).decks.length,
              };
            `);
            ctx.check('more than 20 parsing items are refused', r.many === true, r);
            ctx.check('an unknown category is refused', r.category === true, r);
            ctx.check('an invalid deck source is refused', r.spec === true && r.decks === 1, r);
            ctx.check('an out-of-range card state is refused', r.card === true, r);
          },
        },
      ],
    },
  ],
};
