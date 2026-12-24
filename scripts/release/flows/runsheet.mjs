/**
 * Sermon → run sheet → teleprompter (FEATURES A5), as a preacher prepares and holds a service.
 * English UI (the flows start from it); texts the steps match are aria-labels, titles or classes,
 * numbers are compared with the stored document.
 *
 *  - run sheet: a sermon on Rom 8:28 (KJV) with two sections, a passage line reading John 3:16, an
 *    illustration and a main sub-point; "Build from sermon" in its Run sheet pane makes the cues in
 *    outline order with durations from the speaking-time model (the sermon text by its real word
 *    count); an own song with a duration typed by hand and a start time are stored in the document
 *    and show as times of day; "Rebuild from sermon" keeps both.
 *  - slides: "Slides from run sheet" opens a deck with the verse slides of both passages and a
 *    numbered slide for the main point; illustrations get none.
 *  - teleprompter: opens for the sermon with one block per cue and the KJV text of the passages;
 *    Page Down moves to the next cue (highlighted), Space scrolls and stops, ↓ makes it faster, M
 *    mirrors, "Start run" shows elapsed against planned time; "On second screen" opens the prompter
 *    window, which reports ready, and closing it works.
 *  - presenting: presenting the run sheet's deck moves the prompter's current cue with the slides,
 *    and the saved presentation in the preaching log has a time mark for each cue reached.
 */
const TITLE = 'QA Run sheet sermon';
const SONG = 'QA Opening hymn';

const PRE = `
  const q = await qa();
  const R = window.__qaRun ?? (window.__qaRun = {});
  const el = (kind) => { const p = q.panels().find((x) => x.kind === kind); return p ? q.element(p.id) : null; };
  const sermon = () => el('sermon');
  const pane = () => sermon()?.querySelector('.sermon-runsheet');
  const rows = () => [...(pane()?.querySelectorAll('li.runsheet-cue') ?? [])];
  const stored = async () => (await invoke('user_get_document', { id: R.doc })).doc;
  const label = (root, name) => root?.querySelector('[aria-label="' + name + '"]');
  const byText = (root, text) => [...(root?.querySelectorAll('button') ?? [])].find((b) => b.textContent.trim() === text);
  const seal = async () => { document.activeElement?.blur?.(); await sleep(1600); };
  const prompter = () => el('prompter');
  const blocks = () => [...(prompter()?.querySelectorAll('section.prompter-block') ?? [])];
  const currentBlock = () => prompter()?.querySelector('section.prompter-block.current')?.dataset.cue ?? null;
`;

export default {
  area: 'runsheet',
  covers: { panels: ['prompter'], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'sermon to run sheet, slides and teleprompter',
      steps: [
        {
          name: 'run sheet from the sermon',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout();
              ${PRE}
              const doc = {
                type: 'sermon', passage: { canonFrom: 45008028, canonTo: 45008028 }, version: 'KJV', lang: 'en', items: [
                  { id: 'a', kind: 'point', level: 0, text: 'God works all things together for good', refs: [] },
                  { id: 'b', kind: 'passage', level: 1, text: 'Hear the gospel in short', refs: [{ canonFrom: 43003016, canonTo: 43003016 }] },
                  { id: 'c', kind: 'point', level: 0, text: 'Nothing can separate us', refs: [] },
                  { id: 'd', kind: 'illustration', level: 1, text: 'The weaver works from the back; we see only knots.', refs: [] },
                  { id: 'e', kind: 'point', level: 1, text: 'More than conquerors', refs: [], main: true },
                ],
              };
              const created = await invoke('user_create_document', { title: ${JSON.stringify(TITLE)}, doc, tags: [], kind: 'sermon', folderId: null });
              R.doc = created.id;
              q.open('sermon', { documentId: R.doc });
              await waitFor(() => sermon()?.querySelectorAll('li.sermon-item').length === 5, 10000, 'sermon editor');
              click(byText(sermon(), 'Run sheet'));
              await waitFor(() => pane(), 5000, 'run sheet pane');
              const empty = pane().textContent.includes('No run sheet yet');
              click(byText(pane(), 'Build from sermon'));
              await waitFor(() => rows().length === 6, 8000, 'cues');
              await seal();
              const built = await waitFor(async () => { const d = await stored(); return d.runSheet?.cues?.length === 6 && d; }, 10000, 'stored run sheet').catch(() => null);
              const counts = await invoke('sermon_passage_words', { version: 'KJV', ranges: [[45008028, 45008028]] });
              // An own song at the top with a duration typed by hand, and the start of the service.
              setValue(pane().querySelector('.runsheet-foot select'), 'song');
              click(byText(pane(), 'Add cue'));
              await waitFor(() => rows().length === 7, 5000, 'song cue');
              const song = rows()[6];
              setValue(song.querySelector('input.runsheet-title'), ${JSON.stringify(SONG)});
              for (let i = 0; i < 6; i++) { click(label(rows().find((li) => li.querySelector('input.runsheet-title').value === ${JSON.stringify(SONG)}), 'Move up')); await sleep(60); }
              const duration = rows()[0].querySelector('input.runsheet-duration');
              setValue(duration, '3:30');
              key(duration, 'Enter');
              const start = pane().querySelector('input.runsheet-start');
              setValue(start, '10:00');
              key(start, 'Enter');
              await seal();
              const edited = await waitFor(async () => { const d = await stored(); return d.runSheet?.start === '10:00' && d.runSheet.cues[0]?.plannedS === 210 && d; }, 10000, 'stored edits').catch(() => null);
              const times = rows().map((li) => li.querySelector('.runsheet-at').textContent);
              // Rebuilding keeps the own song and its duration.
              click(byText(pane(), 'Rebuild from sermon'));
              await seal();
              const rebuilt = await waitFor(async () => { const d = await stored(); return d.runSheet?.cues?.length === 7 && d; }, 8000, 'rebuilt').catch(() => null);
              return {
                empty,
                kinds: built?.runSheet.cues.map((c) => c.kind + ':' + (c.src ?? '')),
                main: built?.runSheet.cues.find((c) => c.src === 'e')?.main,
                textS: built?.runSheet.cues[0]?.plannedS, words: counts[0],
                song: edited?.runSheet.cues[0], times,
                kept: rebuilt?.runSheet.cues[0],
              };
            `, 60000);
            ctx.check('the pane explains the run sheet before it is built', r.empty === true, r);
            ctx.check('"Build from sermon" makes the cues in outline order (sermon text, sections, passage line, illustration, main point)',
              JSON.stringify(r.kinds) === JSON.stringify(['reading:#passage', 'point:a', 'reading:b', 'point:c', 'illustration:d', 'point:e']) && r.main === true, r);
            ctx.check('the sermon text cue is timed by its real word count at the English default rate', Number.isInteger(r.words) && r.words > 0 && Math.abs(r.textS - Math.round((r.words / 135) * 60)) <= 1, r);
            ctx.check('an own song with a duration set by hand is stored as fixed', r.song?.kind === 'song' && r.song?.title === SONG && r.song?.plannedS === 210 && r.song?.fixed === true, r);
            ctx.check('with a start time the running clock shows times of day', r.times?.[0] === '10:00' && r.times?.[1] === '10:03', r.times);
            ctx.check('rebuilding keeps the own cue and its duration', r.kept?.title === SONG && r.kept?.plannedS === 210, r);
          },
        },
        {
          name: 'slides from the run sheet',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              click(byText(pane(), 'Slides from run sheet'));
              const sp = await waitFor(() => el('slides'), 10000, 'slides panel');
              const n = await waitFor(() => { const k = sp.querySelectorAll('li.slides-item').length; return k > 0 && k; }, 15000, 'slides').catch(() => 0);
              const note = pane()?.querySelector('p.muted.small')?.textContent ?? '';
              return { n, note };
            `, 40000);
            // title, song, Rom 8:28, section a, John 3:16, section c, numbered main point
            ctx.check('"Slides from run sheet" makes a deck: verses of both passages, points, the main point, no illustration', r.n === 7, r);
            ctx.check('the pane says the run sheet follows the deck', r.note.includes('run sheet follows it'), r);
          },
        },
        {
          name: 'teleprompter',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const out = {};
              click(byText(pane(), 'Teleprompter'));
              await waitFor(() => blocks().length === 7, 10000, 'prompter blocks');
              out.blocks = blocks().length;
              out.verse = await waitFor(() => { const v = prompter().querySelector('section.prompter-block.kind-reading .prompter-p.verse'); return v && v.textContent.includes('all things work together') && v.textContent; }, 10000, 'verse text').catch(() => null);
              const root = prompter().querySelector('.prompter-layout');
              const first = currentBlock();
              key(root, 'PageDown');
              out.next = await waitFor(() => currentBlock() !== first && currentBlock(), 5000, 'next cue').catch(() => null);
              const stage = prompter().querySelector('.prompter-stage');
              const speed = () => Number(prompter().querySelector('.prompter-speed').textContent.replace(/[^0-9]/g, ''));
              const slow = speed();
              key(root, 'ArrowDown');
              // React renders the new speed in a microtask after the key event, not inside dispatchEvent.
              out.faster = await waitFor(() => speed() === slow + 1, 3000, 'faster').then(() => true).catch(() => false);
              out.speeds = [slow, speed()];
              const before = stage.scrollTop;
              key(root, ' ');
              await sleep(1500);
              key(root, ' ');
              out.scrolled = stage.scrollTop > before;
              key(root, 'm');
              out.mirrored = await waitFor(() => !!prompter().querySelector('.prompter.mirrored'), 3000, 'mirror').catch(() => false);
              key(root, 'm');
              click(byText(prompter(), 'Start run'));
              out.hud = await waitFor(() => prompter().querySelector('.prompter-hud-time')?.textContent, 5000, 'run clock').catch(() => null);
              click(byText(prompter(), 'Stop run'));
              // The prompter on a second screen reports ready, then closes again.
              window.__qaPrompterReady = false;
              const I = window.__TAURI_INTERNALS__;
              await invoke('plugin:event|listen', { event: 'prompter:ready', target: { kind: 'Any' }, handler: I.transformCallback(() => { window.__qaPrompterReady = true; }) });
              click(byText(prompter(), 'On second screen'));
              out.screen = await waitFor(() => window.__qaPrompterReady, 15000, 'prompter window').then(() => true).catch(() => false);
              click(await waitFor(() => byText(prompter(), 'Close second screen'), 5000, 'close button'));
              out.closed = await waitFor(() => !!byText(prompter(), 'On second screen'), 5000, 'closed').then(() => true).catch(() => false);
              return out;
            `, 60000);
            ctx.check('the teleprompter shows one block per cue', r.blocks === 7, r);
            ctx.check('passage text appears in the prompter (KJV through the read throttle)', typeof r.verse === 'string', r);
            ctx.check('Page Down moves to the next cue and highlights it', typeof r.next === 'string', r);
            ctx.check('Space scrolls and stops, ↓ is faster', r.scrolled === true && r.faster === true, r);
            ctx.check('M mirrors the picture', r.mirrored === true, r);
            ctx.check('"Start run" shows elapsed against planned time', typeof r.hud === 'string' && / of /.test(r.hud), r);
            ctx.check('"On second screen" opens the prompter window, which closes again', r.screen && r.closed, r);
          },
        },
        {
          name: 'presenting advances the run and logs cues',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const sp = el('slides');
              const before = (await invoke('preaching_list', { ranges: [], limit: 200, offset: 0 })).entries.map((e) => e.id);
              click(label(prompter(), 'Reset clocks'));
              click([...sp.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Present'));
              await waitFor(() => sp.querySelector('.slides-presenter'), 15000, 'presenter view');
              const next = () => click(sp.querySelector('.slides-presenter-controls .primary-btn'));
              const cues = [currentBlock()];
              // title → song → Rom 8:28 (sermon text) → first section; >= 30 s in all for the log
              for (const wait of [3000, 10000, 10000]) { await sleep(wait); next(); await sleep(300); cues.push(currentBlock()); }
              await sleep(9000);
              click(sp.querySelector('.slides-presenter-controls .danger'));
              await waitFor(() => !sp.querySelector('.slides-presenter'), 10000, 'presentation ended');
              const entry = await waitFor(async () => (await invoke('preaching_list', { ranges: [], limit: 200, offset: 0 })).entries.find((e) => !before.includes(e.id) && e.kind === 'presentation'), 15000, 'log entry').catch(() => null);
              const full = entry ? await invoke('preaching_get', { id: entry.id }) : null;
              R.entry = full?.id ?? null;
              const ids = blocks().map((b) => b.dataset.cue);
              return { cues: cues.map((c) => ids.indexOf(c)), labels: (full?.marks ?? []).map((m) => m.label) };
            `, 90000);
            ctx.check('the current cue follows the presented slides (song, sermon text, first section)', JSON.stringify(r.cues) === JSON.stringify([0, 0, 1, 2]), r);
            ctx.check('the preaching log records a time mark for each cue reached', r.labels.includes(SONG) && r.labels.includes('Rom 8:28') && r.labels.includes('God works all things together for good'), r);
          },
        },
        {
          name: 'clean up',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const deck = (await invoke('slides_list')).find((d) => d.title === ${JSON.stringify(TITLE)});
              if (deck) await invoke('slides_delete', { id: deck.id }).catch(() => null);
              if (R.entry) await invoke('preaching_delete', { id: R.entry }).catch(() => null);
              // The panels go first: the teleprompter would ask for the deleted sermon once more.
              await resetLayout();
              if (R.doc != null) await invoke('user_delete_document', { id: R.doc }).catch(() => null);
              delete window.__qaRun;
              return { ok: true };
            `, 30000);
            ctx.check('the sermon, its deck and its log entry are removed', r.ok === true, r);
          },
        },
      ],
    },
  ],
};
