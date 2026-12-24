/**
 * Devotional tools that store the user's own data: reading plans, memory verses, prayer lists, and
 * the history panel that takes such changes back. English UI (the flows start from it); the steps
 * match classes, data and aria attributes and compare with the stored data (IPC). Every flow
 * removes what it created.
 *
 *  - plans: "Start" on "nt-90" starts it today (day 1 of 90); "Read" ticks day 1 (store, aria,
 *    progress, the reading progress counts Matthew 1) and Edit › Undo unticks it; the plan page
 *    pauses and resumes it; "End plan" asks first, ends it, and Undo brings it back; broken plan ids,
 *    days outside the plan and unknown plans are refused.
 *  - memory: an unrecognised passage is refused in the form; "John 3:16" (KJV, own deck) is added
 *    and listed as new; "Type it" practice checks the typed KJV text word by word, the suggested
 *    grade ends the session with a summary, Undo takes the grade back; removing the verse and Undo
 *    restore it; passages over two chapters or 30 verses and broken decks are refused.
 *  - prayer: a list is created; a request with an unrecognised verse is refused, with "Phil 4:6"
 *    and a daily schedule it is stored and shown under "Open"; "Answered…" moves it to "Answered",
 *    Undo moves it back; deleting it and Undo restore it; empty titles, long names, unknown
 *    schedules and statuses are refused.
 *  - history: three highlights appear as the newest steps; a click on the oldest returns to that
 *    point (the two newer are undone, marked "undone"), a click on the newest redoes them; the
 *    area filter hides data steps under "Layout"; an unknown step is refused.
 *
 * Only references, ids, counts and free Bible text (KJV, typed in the memory practice) reach the
 * runner.
 */
const PRE = `
  const q = await qa();
  const panelOf = (kind) => q.panels().find((x) => x.kind === kind);
  const el = (kind) => { const p = panelOf(kind); return p ? q.element(p.id) : null; };
  const params = (kind) => panelOf(kind)?.params ?? {};
  const undo = () => appUndo();
  const fails = async (cmd, args) => { try { await invoke(cmd, args); return false; } catch { return true; } };
  const byText = (root, sel, re) => [...root.querySelectorAll(sel)].find((b) => re.test(b.textContent.trim())) ?? null;
`;

const DECK = 'QA memory';
const LIST = 'QA prayer';

export default {
  area: 'devotion',
  covers: { panels: ['plans', 'memory', 'prayer', 'history'], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'reading plans: start, tick a day, pause, end, undo',
      steps: [
        {
          name: 'start a plan',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout();
              ${PRE}
              window.__qaPlansSeq = await logSeq();
              await invoke('user_plan_remove', { planId: 'nt-90' }).catch(() => undefined);
              q.open('plans', {}, { reuse: true });
              const li = await waitFor(() => el('plans')?.querySelector('.plan-list li[data-plan="nt-90"]'), 10000, 'plan in the list');
              click(li.querySelector('.plan-btn.primary'));
              const stored = await waitFor(async () => (await invoke('user_plans')).find((p) => p.planId === 'nt-90'), 10000, 'started').catch(() => null);
              const card = await waitFor(() => el('plans').querySelector('article.plan-card[data-plan="nt-90"]'), 10000, 'running card');
              return {
                stored: stored ? { active: stored.active, done: stored.completed.length } : null,
                head: card.querySelector('.plan-card-head .muted')?.textContent.trim(),
                progress: card.querySelector(':scope > p.muted')?.textContent.trim(),
                today: card.querySelector('.plan-today-day')?.textContent.trim(),
                listed: !!el('plans').querySelector('.plan-list li[data-plan="nt-90"]'),
              };
            `);
            ctx.check('"Start" stores the plan as active without days read', r.stored?.active === true && r.stored.done === 0, r);
            ctx.check('the running card shows day 1 of 90', /^Day 1 of 90/.test(r.head ?? '') && r.today === 'Day 1' && /^0 of 90 days read/.test(r.progress ?? ''), r);
            ctx.check('a running plan leaves the list of plans to start', !r.listed, r);
          },
        },
        {
          name: 'tick today and undo',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const card = el('plans').querySelector('article.plan-card[data-plan="nt-90"]');
              const done = async () => ((await invoke('user_plans')).find((p) => p.planId === 'nt-90')?.completed ?? []).map((d) => d.day);
              const cov = async () => ((await invoke('reading_coverage', { query: { from: null, to: null, version: null, tzOffsetMin: 0 } })).chapters.find((c) => c.book === 40 && c.chapter === 1) || { count: 0 }).count;
              const before = await cov();
              click(card.querySelector('.plan-check'));
              const ticked = await waitFor(async () => (await done()).includes(1), 10000, 'day 1 ticked').then(() => true).catch(() => false);
              const pressed = await waitFor(() => el('plans').querySelector('article.plan-card[data-plan="nt-90"] .plan-check')?.getAttribute('aria-pressed') === 'true', 5000, 'pressed').then(() => true).catch(() => false);
              const progress = el('plans').querySelector('article.plan-card[data-plan="nt-90"] > p.muted')?.textContent.trim();
              const read = await cov();
              await undo();
              const unticked = await waitFor(async () => !(await done()).includes(1), 10000, 'undone').then(() => true).catch(() => false);
              const after = await cov();
              return { ticked, pressed, progress, before, read, unticked, after };
            `);
            ctx.check('"Read" ticks day 1 (store and aria-pressed)', r.ticked && r.pressed && /^1 of 90 days read/.test(r.progress ?? ''), r);
            ctx.check('the day’s chapters count in the reading progress', r.read === r.before + 1, r);
            ctx.check('Edit › Undo unticks it, with its reading', r.unticked && r.after === r.before, r);
          },
        },
        {
          name: 'plan page: pause, resume, end and undo',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const state = async () => (await invoke('user_plans')).find((p) => p.planId === 'nt-90') ?? null;
              const card = el('plans').querySelector('article.plan-card[data-plan="nt-90"]');
              click(card.querySelector(':scope > button.plan-link'));
              const page = await waitFor(() => el('plans').querySelector('.plan-detail[data-plan="nt-90"]'), 5000, 'plan page');
              const days = page.querySelectorAll('.plan-days .plan-day').length;
              const boxes = page.querySelectorAll('.plan-days .plan-day input[type="checkbox"]').length;
              click(byText(page, '.plan-actions .plan-btn', /^Pause$/));
              const paused = await waitFor(async () => (await state())?.active === false, 5000, 'paused').then(() => true).catch(() => false);
              const resumeBtn = await waitFor(() => byText(el('plans'), '.plan-detail .plan-actions .plan-btn', /^Resume$/), 5000, 'resume button').catch(() => null);
              if (resumeBtn) click(resumeBtn);
              const resumed = await waitFor(async () => (await state())?.active === true, 5000, 'resumed').then(() => true).catch(() => false);
              const end = byText(el('plans'), '.plan-detail .plan-actions .plan-btn', /^End plan$/);
              click(end);
              const asked = await waitFor(() => el('plans').querySelector('.plan-detail .plan-confirm .plan-btn.danger'), 5000, 'confirm').catch(() => null);
              const still = !!(await state());
              if (asked) click(asked);
              const ended = await waitFor(async () => !(await state()), 5000, 'ended').then(() => true).catch(() => false);
              await undo();
              const back = await waitFor(async () => !!(await state()), 10000, 'undone').then(() => true).catch(() => false);
              return { days, boxes, paused, resumed, asked: !!asked, still, ended, back };
            `);
            ctx.check('the plan page lists its days with check boxes', r.days > 0 && r.boxes === r.days, r);
            ctx.check('the plan pauses and resumes', r.paused && r.resumed, r);
            ctx.check('"End plan" asks first, then ends the plan', r.asked && r.still && r.ended, r);
            ctx.check('Edit › Undo brings the plan back', r.back, r);
          },
        },
        {
          name: 'refused input',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const errors = await logErrors(window.__qaPlansSeq ?? 0);
              const res = {
                id: await fails('user_plan_start', { planId: "nt-90'; DROP TABLE plan_state; --", startDay: 20000 }),
                empty: await fails('user_plan_start', { planId: '', startDay: 20000 }),
                day0: await fails('user_plan_mark', { planId: 'nt-90', day: 0, done: true, chapters: null }),
                // One past the longest plan day (src-tauri/src/user/plans.rs MAX_DAY = 3660, the sync format's limit).
                dayMax: await fails('user_plan_mark', { planId: 'nt-90', day: 3661, done: true, chapters: null }),
                unknown: await fails('user_plan_mark', { planId: 'no-such-plan', day: 1, done: true, chapters: null }),
              };
              res.none = !(await invoke('user_plans')).some((p) => p.planId !== 'nt-90' && /DROP|^$|no-such/.test(p.planId));
              await invoke('user_plan_remove', { planId: 'nt-90' }).catch(() => undefined);
              await resetLayout();
              return { errors, ...res };
            `);
            ctx.check('broken plan ids are refused', r.id && r.empty, r);
            ctx.check('days outside a plan and unknown plans are refused', r.day0 && r.dayMax && r.unknown, r);
            ctx.check('nothing invalid was stored', r.none, r);
            ctx.check('no window error, failed IPC call or panic before the refusals', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
    {
      name: 'memory verses: add, practise by typing, grade, undo',
      steps: [
        {
          name: 'add a verse',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout();
              ${PRE}
              window.__qaMemorySeq = await logSeq();
              const old = (await invoke('memory_list', { deck: ${JSON.stringify(DECK)} })).map((v) => v.id);
              if (old.length) await invoke('memory_remove', { ids: old });
              q.open('memory', {}, { reuse: true });
              const form = await waitFor(() => el('memory')?.querySelector('form.mm-add'), 10000, 'add form');
              const [refInput, deckInput] = [form.querySelectorAll('input')[0], form.querySelectorAll('input')[1]];
              setValue(refInput, 'Xyzzy 99');
              await sleep(100);
              form.requestSubmit();
              const bad = await waitFor(() => /This passage was not recognised\\./.test(form.textContent), 5000, 'refused passage').then(() => true).catch(() => false);
              setValue(refInput, 'John 3:16');
              await waitFor(() => [...form.querySelector('select').options].some((o) => o.value === 'KJV'), 10000, 'editions');
              setValue(form.querySelector('select'), 'KJV');
              setValue(deckInput, ${JSON.stringify(DECK)});
              await sleep(100);
              form.requestSubmit();
              const v = await waitFor(async () => (await invoke('memory_list', { deck: ${JSON.stringify(DECK)} }))[0], 10000, 'stored verse').catch(() => null);
              const row = await waitFor(() => [...el('memory').querySelectorAll('.mm-list li')].find((li) => /3:16/.test(li.querySelector('.mm-list-ref')?.textContent ?? '')), 5000, 'listed').catch(() => null);
              return {
                bad,
                stored: v ? { from: v.canonFrom, to: v.canonTo, version: v.version, deck: v.deck, last: v.lastDay } : null,
                status: row?.querySelector('.mm-status')?.textContent.trim(),
                deckButton: !!byText(el('memory'), '.mm-decks .mm-deck .mm-deck-name', /^QA memory$/),
                message: el('memory').querySelector('.mm-notice')?.textContent.trim(),
              };
            `);
            ctx.check('an unrecognised passage is refused in the form', r.bad, r);
            ctx.check('"John 3:16" is stored in KJV in its deck, not yet practised', r.stored?.from === 43003016 && r.stored.to === 43003016 && r.stored.version === 'KJV' && r.stored.deck === DECK && r.stored.last === null, r);
            ctx.check('the list shows it as new, the deck has a button', r.status === 'new' && r.deckButton && /added/i.test(r.message ?? ''), r);
          },
        },
        {
          name: 'practise by typing, grade, undo',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const root = el('memory');
              const stored = async () => (await invoke('memory_list', { deck: ${JSON.stringify(DECK)} }))[0];
              click(byText(root, '.mm-decks .mm-deck', /^QA memory/));
              click(byText(root, '.mm-modes .mm-btn', /^Type it$/));
              const start = await waitFor(() => byText(root, '.mm-row .mm-btn.primary', /^Practise \\(1\\)$/), 5000, 'start with one verse');
              click(start);
              const area = await waitFor(() => root.querySelector('textarea.mm-type'), 15000, 'typing field');
              const ch = await invoke('get_chapter', { version: 'KJV', book: 43, chapter: 3 });
              setValue(area, (ch.find((v) => v.canonId === 43003016)?.text ?? '').replace(/\\s+/g, ' ').trim());
              click(byText(root, '.mm-card .mm-btn.primary', /^Check$/));
              const result = await waitFor(() => root.querySelector('.mm-card .mm-diff') && [...root.querySelectorAll('.mm-card p.muted')].map((p) => p.textContent).find((t) => /words right/.test(t)), 5000, 'result').catch(() => null);
              const m = /(\\d+) of (\\d+) words right/.exec(result ?? '');
              const suggested = root.querySelector('.mm-grades .mm-grade.suggested');
              const grade = suggested ? [...suggested.classList].find((c) => /^g\\d$/.test(c)) : null;
              click(suggested ?? root.querySelector('.mm-grades .mm-grade.g2'));
              const summary = await waitFor(() => root.querySelector('.mm-notice strong') && root.querySelector('.mm-notice').textContent, 5000, 'summary').catch(() => null);
              const graded = await waitFor(async () => (await stored())?.lastDay != null && (await stored()), 5000, 'graded').catch(() => null);
              await undo();
              const back = await waitFor(async () => (await stored())?.lastDay == null, 10000, 'undone').then(() => true).catch(() => false);
              return { correct: m ? Number(m[1]) : null, total: m ? Number(m[2]) : null, grade, summary, graded: graded ? { reps: graded.reps, due: graded.dueDay, last: graded.lastDay } : null, back };
            `);
            ctx.check('the typed KJV text is checked word by word, all right', r.total > 10 && r.correct === r.total, r);
            ctx.check('a grade is suggested and ends the session with a summary', r.grade !== null && /Session finished/.test(r.summary ?? '') && /1 verse practised/.test(r.summary ?? ''), r);
            ctx.check('the grade is stored', r.graded?.reps === 1 && r.graded.due > r.graded.last, r);
            ctx.check('Edit › Undo takes the grade back', r.back, r);
          },
        },
        {
          name: 'remove, undo and refused input',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const root = el('memory');
              const list = async () => invoke('memory_list', { deck: ${JSON.stringify(DECK)} });
              const row = [...root.querySelectorAll('.mm-list li')].find((li) => /3:16/.test(li.querySelector('.mm-list-ref')?.textContent ?? ''));
              click(row.querySelector('.mm-icon'));
              const gone = await waitFor(async () => (await list()).length === 0, 5000, 'removed').then(() => true).catch(() => false);
              await undo();
              const back = await waitFor(async () => (await list()).length === 1, 10000, 'undone').then(() => true).catch(() => false);
              const errors = await logErrors(window.__qaMemorySeq ?? 0);
              const add = (canonFrom, canonTo, deck = 'QA bad', version = 'KJV') => fails('memory_add', { anchor: { type: 'bible', version: null, canonFrom, canonTo }, version, deck, day: 20000 });
              const res = {
                chapters: await add(43003016, 43004001),
                long: await add(19119001, 19119031),
                chapter0: await add(43003000, 43003000),
                deckCtl: await add(43003016, 43003016, 'bad\\u0007deck'),
                deckLong: await add(43003016, 43003016, 'x'.repeat(81)),
              };
              res.none = (await invoke('memory_list', { deck: 'QA bad' })).length === 0;
              const ids = (await list()).map((v) => v.id);
              if (ids.length) await invoke('memory_remove', { ids });
              await resetLayout();
              return { gone, back, errors, ...res };
            `);
            ctx.check('a removed verse comes back with Edit › Undo', r.gone && r.back, r);
            ctx.check('passages over two chapters, over 30 verses or a whole chapter are refused', r.chapters && r.long && r.chapter0, r);
            ctx.check('broken deck names are refused', r.deckCtl && r.deckLong, r);
            ctx.check('nothing invalid was stored', r.none, r);
            ctx.check('no window error, failed IPC call or panic before the refusals', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
    {
      name: 'prayer list: list, request with a verse, answered, undo',
      steps: [
        {
          name: 'a list and a request',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout({ book: 50, chapter: 4, verse: 6 });
              ${PRE}
              window.__qaPrayerSeq = await logSeq();
              for (const l of await invoke('prayer_lists')) if (l.name === ${JSON.stringify(LIST)}) await invoke('prayer_list_delete', { id: l.id });
              q.open('prayer', {}, { reuse: true });
              const create = await waitFor(() => el('prayer')?.querySelector('form.prayer-create'), 10000, 'create form');
              setValue(create.querySelector('input'), ${JSON.stringify(LIST)});
              await sleep(100);
              create.requestSubmit();
              const list = await waitFor(async () => (await invoke('prayer_lists')).find((l) => l.name === ${JSON.stringify(LIST)}), 5000, 'list stored');
              click(await waitFor(() => byText(el('prayer'), '.prayer-lists .prayer-list-btn', /^QA prayer/), 5000, 'list button'));
              await waitFor(() => el('prayer').querySelector('.prayer-view .prayer-title')?.textContent.trim() === ${JSON.stringify(LIST)}, 5000, 'list shown');
              window.__qaPrayerList = list.id;
              click(byText(el('prayer'), '.prayer-toolbar .prayer-btn.primary', /New request/));
              const editor = await waitFor(() => el('prayer').querySelector('form.prayer-editor'), 5000, 'editor');
              setValue(editor.querySelector('.prayer-editor-title'), 'QA request');
              const refInput = editor.querySelector('.prayer-ref-add input');
              setValue(refInput, 'Xyzzy 99');
              await sleep(50);
              key(refInput, 'Enter', { code: 'Enter' });
              const refused = await waitFor(() => refInput.getAttribute('aria-invalid') === 'true' && /Passage not recognized/.test(editor.textContent), 3000, 'refused verse').then(() => true).catch(() => false);
              setValue(refInput, 'Phil 4:6');
              await sleep(50);
              key(refInput, 'Enter', { code: 'Enter' });
              const chip = await waitFor(() => editor.querySelector('.prayer-chip'), 3000, 'verse chip').then(() => true).catch(() => false);
              setValue(editor.querySelector('.prayer-schedule select'), 'daily');
              await sleep(100);
              editor.requestSubmit();
              const item = await waitFor(async () => (await invoke('prayer_items', { listId: list.id }))[0], 5000, 'stored request').catch(() => null);
              await waitFor(() => el('prayer').querySelector('.prayer-items .prayer-card'), 5000, 'card');
              const tabs = [...el('prayer').querySelectorAll('.prayer-filters [role="tab"]')].map((t) => [t.textContent.replace(/\\s+/g, ' ').trim(), t.getAttribute('aria-selected')]);
              return {
                refused, chip,
                item: item ? { title: item.title, status: item.status, schedule: item.schedule, refs: item.refs.map((a) => [a.canonFrom, a.canonTo]) } : null,
                cardChip: !!el('prayer').querySelector('.prayer-items .prayer-card .prayer-chip'),
                badge: !!el('prayer').querySelector('.prayer-items .prayer-card .prayer-badge'),
                tabs,
              };
            `);
            ctx.check('an unrecognised verse is refused in the editor', r.refused, r);
            ctx.check('the request is stored open with its verse and a daily schedule', r.chip && r.item?.title === 'QA request' && r.item.status === 'open' && r.item.schedule === 'daily' && JSON.stringify(r.item.refs) === JSON.stringify([[50004006, 50004006]]), r);
            ctx.check('the card shows the verse and the schedule under "Open"', r.cardChip && r.badge && r.tabs[0]?.[0] === 'Open 1' && r.tabs[0]?.[1] === 'true', r);
          },
        },
        {
          name: 'answered, undo, delete, undo',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const listId = window.__qaPrayerList;
              const item = async () => (await invoke('prayer_items', { listId }))[0] ?? null;
              const root = el('prayer');
              click(root.querySelector('.prayer-items .prayer-card .prayer-actions [aria-label="Answered…"]'));
              const form = await waitFor(() => root.querySelector('form.prayer-answer-form'), 5000, 'answer form');
              setValue(form.querySelector('textarea'), 'QA note');
              await sleep(50);
              form.requestSubmit();
              const answered = await waitFor(async () => (await item())?.status === 'answered' && (await item()), 5000, 'answered').catch(() => null);
              const tabs = await waitFor(() => { const t = [...root.querySelectorAll('.prayer-filters [role="tab"]')].map((x) => x.textContent.replace(/\\s+/g, ' ').trim()); return t[1] === 'Answered 1' && t; }, 5000, 'counts').catch(() => null);
              await undo();
              const reopened = await waitFor(async () => (await item())?.status === 'open', 10000, 'undone').then(() => true).catch(() => false);
              await waitFor(() => root.querySelector('.prayer-items .prayer-card'), 5000, 'card back');
              click(root.querySelector('.prayer-items .prayer-card .prayer-actions [aria-label="Delete"]'));
              const gone = await waitFor(async () => (await item()) === null, 5000, 'deleted').then(() => true).catch(() => false);
              await undo();
              const back = await waitFor(async () => (await item())?.title === 'QA request', 10000, 'undone').then(() => true).catch(() => false);
              return { answered: answered ? { note: answered.answerNote, at: answered.answeredAt != null } : null, tabs, reopened, gone, back };
            `);
            ctx.check('"Answered…" stores the request as answered with its note', r.answered?.note === 'QA note' && r.answered.at, r);
            ctx.check('the "Answered" tab counts it', Array.isArray(r.tabs) && r.tabs[0] === 'Open 0' && r.tabs[1] === 'Answered 1', r);
            ctx.check('Edit › Undo opens it again', r.reopened, r);
            ctx.check('a deleted request comes back with Edit › Undo', r.gone && r.back, r);
          },
        },
        {
          name: 'refused input',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const listId = window.__qaPrayerList;
              const errors = await logErrors(window.__qaPrayerSeq ?? 0);
              const input = (patch) => ({ title: 'QA bad', body: '', schedule: 'none', refs: [], ...patch });
              const itemId = (await invoke('prayer_items', { listId }))[0]?.id ?? -1;
              const res = {
                title: await fails('prayer_item_create', { listId, input: input({ title: '' }) }),
                schedule: await fails('prayer_item_create', { listId, input: input({ schedule: 'hourly' }) }),
                work: await fails('prayer_item_create', { listId, input: input({ refs: [{ type: 'work', workId: 1, blockId: 1 }] }) }),
                name: await fails('prayer_list_create', { name: 'x'.repeat(81) }),
                status: await fails('prayer_item_status', { id: itemId, status: 'forgotten', note: null }),
              };
              res.none = (await invoke('prayer_items', { listId })).every((i) => i.title !== 'QA bad') && !(await invoke('prayer_lists')).some((l) => l.name.length > 80);
              await invoke('prayer_list_delete', { id: listId }).catch(() => undefined);
              await resetLayout();
              return { errors, ...res };
            `);
            ctx.check('empty titles, unknown schedules and non-Bible references are refused', r.title && r.schedule && r.work, r);
            ctx.check('over-long list names and unknown statuses are refused', r.name && r.status, r);
            ctx.check('nothing invalid was stored', r.none, r);
            ctx.check('no window error, failed IPC call or panic before the refusals', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
    {
      name: 'history: return to a point, redo, filter',
      steps: [
        {
          name: 'return to a point and redo',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout();
              ${PRE}
              window.__qaHistSeq = await logSeq();
              q.open('history', {}, { reuse: true });
              await waitFor(() => el('history')?.querySelector('.hist-bar'), 10000, 'history panel');
              await settle(3000);
              const verses = [43003016, 43003017, 43003018];
              const ids = [];
              for (const v of verses) ids.push((await invoke('user_add_highlight', { anchor: { type: 'bible', version: null, canonFrom: v, canonTo: v }, color: 'yellow', style: 'fill' })).id);
              const shown = async () => (await invoke('user_highlights_bible', { canonFrom: 43003016, canonTo: 43003018, version: null })).filter((h) => ids.includes(h.id)).length;
              const steps = (await invoke('undo_list', { session: null, before: null, limit: 3 })).map((e) => e.id);
              const root = el('history');
              const row = (id) => root.querySelector('#hist-' + id);
              await waitFor(() => steps.every((id) => row(id)), 10000, 'the three steps');
              const top = [...root.querySelectorAll('.hist-entry')].slice(0, 3).map((e) => e.id);
              click(row(steps[2]));
              const returned = await waitFor(async () => (await shown()) === 1, 10000, 'returned').then(() => true).catch(() => false);
              const marked = await waitFor(() => row(steps[0])?.classList.contains('undone') && row(steps[1])?.classList.contains('undone') && !row(steps[2])?.classList.contains('undone'), 10000, 'undone marks').then(() => true).catch(() => false);
              const note = row(steps[0])?.querySelector('.hist-note')?.textContent.trim();
              click(row(steps[0]));
              const redone = await waitFor(async () => (await shown()) === 3, 10000, 'redone').then(() => true).catch(() => false);
              const clean = await waitFor(() => steps.every((id) => row(id) && !row(id).classList.contains('undone')), 10000, 'redone marks').then(() => true).catch(() => false);
              window.__qaHistIds = ids;
              window.__qaHistSteps = steps;
              return { top, steps: steps.map((id) => 'hist-' + id), returned, marked, note, redone, clean };
            `);
            ctx.check('the three changes are the newest steps', JSON.stringify(r.top) === JSON.stringify(r.steps), r);
            ctx.check('a click on the oldest returns to that point', r.returned && r.marked && r.note === 'undone – can be redone', r);
            ctx.check('a click on the newest redoes the steps', r.redone && r.clean, r);
          },
        },
        {
          name: 'area filter and refused input',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const root = el('history');
              const steps = window.__qaHistSteps ?? [];
              const chip = (re) => byText(root, '.hist-chips .hist-chip', re);
              click(chip(/^Layout$/));
              const hidden = await waitFor(() => chip(/^Layout$/).getAttribute('aria-pressed') === 'true' && steps.every((id) => !root.querySelector('#hist-' + id)), 5000, 'layout only').then(() => true).catch(() => false);
              click(chip(/^Data$/));
              const data = await waitFor(() => steps.every((id) => root.querySelector('#hist-' + id)), 5000, 'data').then(() => true).catch(() => false);
              click(chip(/^All$/));
              const errors = await logErrors(window.__qaHistSeq ?? 0);
              const res = { unknown: await fails('undo_jump', { session: null, targetId: 987654321 }), entry: await invoke('undo_entry', { session: null, id: 987654321 }).then((x) => x === null, () => true) };
              await invoke('highlights_delete', { ids: window.__qaHistIds ?? [] }).catch(() => undefined);
              await resetLayout();
              return { hidden, data, errors, ...res };
            `);
            ctx.check('"Layout" hides the data steps, "Data" shows them', r.hidden && r.data, r);
            ctx.check('an unknown step is refused', r.unknown && r.entry, r);
            ctx.check('no window error, failed IPC call or panic before the refusals', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
  ],
};
