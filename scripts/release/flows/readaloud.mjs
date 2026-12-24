/**
 * Read aloud with word highlighting (plan 1.0.0 AB8, acceptance 26), in the real app with the
 * system voices of the machine. macOS only: WKWebView sends word boundaries (`boundary` events with
 * `charIndex`) for the system voices; Windows and Linux are manual checks (docs/QA-CHECKLIST.md).
 *
 *  - read mode (LUT1912 John 1): boundary events arrive, rise within an utterance, and the painted
 *    word (`::highlight(sz-speech-word)`) follows the voice through the verse being read; the verse
 *    marking steps back while a word is marked; stopping clears the word.
 *  - continuous scroll (John 2 between its neighbours): only the current chapter's verse is marked.
 *  - interlinear (KJV John 1): the word is painted in the translation row, never in the originals.
 *  - split view (LUT1912 | KJV): read aloud reads and marks the primary pane only (ADR 0012).
 *  - dossier page (John 1:1): the word is painted inside its part (PH3 hooks).
 *  - the setting off: the voice still reports words, nothing is painted, the verse stays marked.
 *  - screenshots, light and dark, while a word is marked (paused), into SOZZINI_READALOUD_SHOTS.
 *
 * The voice speaks at volume 0 (the bridge's QA-only utterance volume); release builds are unchanged.
 * The log lines (`read-aloud: …`) name the voice and the first boundary events.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sleep } from './lib.mjs';

const MAC = ['darwin'];

function report(label, value) {
  console.log(`read-aloud: ${label}: ${typeof value === 'string' ? value : JSON.stringify(value)}`);
}

/** Snapshot of the main window through the QA hook (macOS), into SOZZINI_READALOUD_SHOTS if set. */
async function snap(ctx, name) {
  const dir = process.env.SOZZINI_READALOUD_SHOTS;
  if (!dir) return null;
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${name}.png`);
  rmSync(file, { force: true });
  writeFileSync(join(ctx.qa, 'snap.txt'), `${file}\n`);
  for (let i = 0; i < 40 && !existsSync(file); i++) await sleep(250);
  return existsSync(file) ? file : null;
}

const pane = (id) => ({ kind: 'pane', id });
const split = (dir, children) => ({ kind: 'split', dir, children, sizes: children.map(() => 1 / children.length) });

/** Page helpers of this flow (in scope of every `ctx.page` body below, after lib.mjs's). */
const RA = String.raw`
  const openReader = async (params) => {
    const q = await qa();
    if (q.settings().uiLang !== 'en') { q.run('lang-en'); await waitFor(() => document.documentElement.lang === 'en', 5000, 'English UI'); }
    q.closeAll();
    await sleep(250);
    const { passage, ...rest } = params;
    q.setPassage('A', passage);
    const id = q.open('reader', rest);
    await settle(20000, 800);
    q.activate(id);
    await sleep(200);
    return id;
  };
  /** The painted word's range (the highlight is a set of ranges), or null. */
  const wordRange = () => {
    const h = CSS.highlights && CSS.highlights.get('sz-speech-word');
    return h ? ([...h][0] ?? null) : null;
  };
  const isStarted = () => document.querySelector('.sp-bar') != null;
  /** Starts reading (start()) and waits for n word boundaries and, unless nothing paints, n painted words. */
  const listen = async (start, n, painted = true, timeout = 40000) => {
    const q = await qa();
    q.speechVolume(0);
    q.speechLog(true);
    start();
    const t0 = performance.now();
    while (performance.now() - t0 < timeout) {
      const log = q.speechLog();
      const heard = log.filter((e) => e.kind === 'boundary').length;
      const got = painted ? Math.min(heard, log.filter((e) => e.kind === 'word' && e.painted).length) : heard;
      if (got >= n) break;
      await sleep(150);
    }
    return q.speechLog();
  };
  /** Each word appears in the text after the one before (the highlight follows the voice). */
  const inOrder = (words, text) => {
    let pos = 0;
    for (const w of words) {
      const i = text.indexOf(w, pos);
      if (i < 0) return false;
      pos = i + w.length;
    }
    return true;
  };
  /** Boundary indexes rise within each utterance (an utterance ends with an 'end' entry). */
  const rising = (log) => {
    let last = -1;
    for (const e of log) {
      if (e.kind === 'end') last = -1;
      else if (e.kind === 'boundary') { if (e.charIndex <= last) return false; last = e.charIndex; }
    }
    return true;
  };
  const stopReading = async () => {
    const stop = document.querySelector('.sp-bar button[aria-label="Stop"]');
    if (stop) stop.click();
    await sleep(400);
  };
`;

export default {
  area: 'read-aloud',
  covers: { panels: [], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'word highlighting',
      platforms: MAC,
      steps: [
        {
          name: 'read mode: boundaries arrive and the highlight follows the voice',
          async run(ctx) {
            const r = await ctx.page(
              `${RA}
              const q = await qa();
              const id = await openReader({ passage: { book: 43, chapter: 1 }, version: 'LUT1912' });
              const root = q.element(id);
              const log = await listen(() => q.run('read-aloud'), 8);
              const words = log.filter((e) => e.kind === 'word' && e.painted).map((e) => e.text);
              const boundaries = log.filter((e) => e.kind === 'boundary');
              const range = wordRange();
              const inVerse = range ? range.startContainer.parentElement?.closest('.rd-verse') : null;
              const chapterText = [...root.querySelectorAll('.rd-page .rd-verse')].map((e) => e.textContent).join(' ');
              const marked = {
                speaking: [...root.querySelectorAll('.rd-verse.is-speaking')].map((e) => e.dataset.verse),
                stepsBack: root.querySelectorAll('.rd-verse.is-speaking.sp-word').length,
                wordIn: inVerse?.dataset.verse ?? null,
                wash: inVerse ? getComputedStyle(inVerse).backgroundColor : null,
              };
              const started = isStarted();
              await stopReading();
              return { started, boundaries: boundaries.slice(0, 10), nBoundaries: boundaries.length, rising: rising(log), words, inOrder: inOrder(words, chapterText), marked, after: wordRange() == null, cleared: root.querySelectorAll('.is-speaking, .sp-word').length === 0, voice: boundaries[0]?.voice ?? null };
            `,
              90000,
            );
            report('voice', r.voice ?? 'none');
            report('first boundaries', r.boundaries.map((b) => ({ name: b.name, i: b.charIndex, len: b.charLength })));
            report('painted words', r.words.slice(0, 12));
            ctx.check('read aloud starts in the reader', r.started, r);
            // The first ten: a single one without a name says nothing about the voice.
            const named = r.boundaries.filter((b) => b.name === 'word').length;
            ctx.check('the system voice sends word boundaries (WKWebView)', named >= 8, r.boundaries, { boundaries: r.nBoundaries, named });
            ctx.check('boundary indexes rise within each utterance', r.rising, r.boundaries);
            ctx.check('the painted word follows the voice in reading order', r.words.length >= 8 && r.words.every((w) => /\p{L}/u.test(w)) && r.inOrder, r.words);
            ctx.check('the word is painted inside the verse being read, which steps back to a wash', r.marked.wordIn != null && r.marked.speaking.includes(r.marked.wordIn) && r.marked.stepsBack >= 1, r.marked);
            ctx.check('stopping clears the word and the verse marking', r.after && r.cleared, r);
          },
        },
        {
          name: 'continuous scroll: only the current chapter is marked',
          async run(ctx) {
            const r = await ctx.page(
              `${RA}
              const q = await qa();
              const wasOn = document.querySelector('.rd-continuous') != null;
              const id = await openReader({ passage: { book: 43, chapter: 2 }, version: 'LUT1912' });
              if (!document.querySelector('.rd-continuous')) { q.run('continuous-scroll'); await settle(10000, 800); }
              const root = q.element(id);
              await waitFor(() => root.querySelectorAll('.rd-scroll article').length >= 2, 15000, 'a neighbouring chapter').catch(() => null);
              const log = await listen(() => q.run('read-aloud'), 4);
              const words = log.filter((e) => e.kind === 'word' && e.painted).length;
              const verse = root.querySelector('.rd-verse.is-speaking')?.dataset.verse ?? null;
              const page = verse ? document.getElementById(id + '-v' + verse)?.closest('article') : null;
              const speaking = [...root.querySelectorAll('.is-speaking')];
              const range = wordRange();
              const out = {
                continuous: root.querySelector('.rd-continuous') != null,
                pages: root.querySelectorAll('.rd-scroll article').length,
                sameNumberElsewhere: verse ? root.querySelectorAll('[data-verse="' + verse + '"]').length - (page ? page.querySelectorAll('[data-verse="' + verse + '"]').length : 0) : 0,
                words,
                allInPage: page != null && speaking.length > 0 && speaking.every((e) => page.contains(e)),
                wordInPage: range != null && page != null && page.contains(range.startContainer),
              };
              await stopReading();
              if (!wasOn) q.run('continuous-scroll');
              await sleep(300);
              return out;
            `,
              90000,
            );
            report('continuous', r);
            ctx.check('continuous scroll shows neighbouring chapters', r.continuous && r.pages >= 2, r);
            ctx.check('only the current chapter’s verse is marked (neighbours share its number)', r.allInPage && r.sameNumberElsewhere >= 1, r);
            ctx.check('the word is painted in the current chapter', r.words >= 4 && r.wordInPage, r);
          },
        },
        {
          name: 'interlinear: the word in the translation row',
          async run(ctx) {
            const r = await ctx.page(
              `${RA}
              const q = await qa();
              const id = await openReader({ passage: { book: 43, chapter: 1 }, version: 'KJV', mode: 'interlinear' });
              const root = q.element(id);
              await waitFor(() => root.querySelector('.rd-il-verse'), 15000, 'the interlinear view');
              const log = await listen(() => q.run('read-aloud'), 6);
              const words = log.filter((e) => e.kind === 'word' && e.painted).map((e) => e.text);
              const range = wordRange();
              const host = range?.startContainer.parentElement ?? null;
              const out = {
                words,
                inWordRow: host != null && host.closest('.rd-il-word, .rd-il-lead') != null,
                inOriginals: host != null && host.closest('.rd-il-src') != null,
                verseMarked: root.querySelector('.rd-il-verse.is-speaking') != null,
              };
              await stopReading();
              return out;
            `,
              90000,
            );
            report('interlinear words', r.words.slice(0, 8));
            ctx.check('interlinear: the word is painted in the translation row, never in the originals', r.words.length >= 6 && r.inWordRow && !r.inOriginals && r.verseMarked, r);
          },
        },
        {
          name: 'split view: the primary pane is read and marked',
          async run(ctx) {
            const params = { passage: { book: 43, chapter: 1 }, version: 'LUT1912', split: { tree: split('row', [pane('main'), pane('p2')]), panes: { p2: { source: 'KJV', mode: 'read', coupled: true } } } };
            const r = await ctx.page(
              `${RA}
              const q = await qa();
              const id = await openReader(${JSON.stringify(params)});
              await waitFor(() => document.querySelectorAll('.sv-pane[data-pane]').length === 2, 20000, 'two panes');
              await settle(10000, 800);
              const log = await listen(() => q.run('read-aloud'), 4);
              const range = wordRange();
              const companion = document.querySelector('.sv-pane[data-pane="p2"]');
              const out = {
                words: log.filter((e) => e.kind === 'word' && e.painted).length,
                inPrimary: range != null && document.getElementById(id + '-v1')?.closest('.rd-scroll')?.contains(range.startContainer) === true,
                inCompanion: range != null && companion != null && companion.contains(range.startContainer),
                companionMarked: companion?.querySelector('.is-speaking') != null,
              };
              await stopReading();
              q.closeAll();
              return out;
            `,
              90000,
            );
            ctx.check('split view: words are painted in the primary pane, the companion pane stays unmarked', r.words >= 4 && r.inPrimary && !r.inCompanion && !r.companionMarked, r);
          },
        },
        {
          name: 'dossier page: the word inside its part',
          async run(ctx) {
            const r = await ctx.page(
              `${RA}
              const q = await qa();
              if (q.settings().uiLang !== 'en') { q.run('lang-en'); await waitFor(() => document.documentElement.lang === 'en', 5000, 'English UI'); }
              q.closeAll();
              await sleep(250);
              const id = q.open('dossier', { id: 'joh-1-1' });
              const root = q.element(id);
              const btn = await waitFor(() => { const b = root?.querySelector('[data-testid="dossier-read-aloud"]'); return b && b.getAttribute('aria-disabled') !== 'true' ? b : null; }, 20000, 'the dossier read-aloud button');
              const log = await listen(() => btn.click(), 5);
              const range = wordRange();
              const part = range?.startContainer.parentElement?.closest('[data-speak-part]') ?? null;
              const out = {
                words: log.filter((e) => e.kind === 'word' && e.painted).map((e) => e.text),
                part: part?.getAttribute('data-speak-part') ?? null,
                sectionStepsBack: part?.closest('[data-speak-section]')?.classList.contains('sp-word') ?? false,
                partText: part ? part.textContent.includes(range.toString()) : false,
              };
              await stopReading();
              q.closeAll();
              return out;
            `,
              90000,
            );
            report('dossier words', r.words.slice(0, 8));
            ctx.check('dossier: the word is painted inside its part, the section steps back', r.words.length >= 5 && r.part != null && r.partText && r.sectionStepsBack, r);
          },
        },
        {
          name: 'the setting off keeps the verse marking only',
          async run(ctx) {
            const r = await ctx.page(
              `${RA}
              const q = await qa();
              // As another window (or Settings) would: the stored speech settings change.
              const setWords = (on) => {
                const raw = JSON.parse(localStorage.getItem('sozzini.speech') || '{"state":{},"version":0}');
                raw.state = { ...raw.state, highlightWords: on };
                localStorage.setItem('sozzini.speech', JSON.stringify(raw));
                window.dispatchEvent(new StorageEvent('storage', { key: 'sozzini.speech' }));
              };
              setWords(false);
              await sleep(300);
              const id = await openReader({ passage: { book: 43, chapter: 1 }, version: 'LUT1912' });
              const root = q.element(id);
              const log = await listen(() => q.run('read-aloud'), 6, false);
              const out = {
                boundaries: log.filter((e) => e.kind === 'boundary').length,
                painted: log.filter((e) => e.kind === 'word' && e.painted).length,
                word: wordRange() != null,
                verseMarked: root.querySelector('.rd-verse.is-speaking') != null,
                stepsBack: root.querySelector('.sp-word') != null,
              };
              await stopReading();
              setWords(true);
              await sleep(300);
              return out;
            `,
              90000,
            );
            ctx.check('setting off: boundaries still arrive, nothing is painted, the verse stays marked', r.boundaries >= 6 && r.painted === 0 && !r.word && r.verseMarked && !r.stepsBack, r);
          },
        },
        {
          name: 'screenshots (light, dark)',
          async run(ctx) {
            const shot = async (theme) => {
              const ok = await ctx.page(
                `${RA}
                const q = await qa();
                q.run('theme-${theme}');
                const id = await openReader({ passage: { book: 43, chapter: 1 }, version: 'LUT1912' });
                await listen(() => q.run('read-aloud'), 7);
                // Paused, the word stays marked.
                document.querySelector('.sp-bar .sp-main')?.click();
                // Screenshots only: a hidden window keeps animations at their first frame.
                const st = document.createElement('style');
                st.id = 'qa-no-motion';
                st.textContent = '*, *::before, *::after { animation: none !important; transition: none !important; }';
                document.head.appendChild(st);
                await sleep(800);
                return wordRange() != null;
              `,
                90000,
              );
              const file = ok ? await snap(ctx, `read-aloud-${theme}`) : null;
              await ctx.page(`${RA} document.getElementById('qa-no-motion')?.remove(); await stopReading(); return true;`);
              return { ok, file };
            };
            const light = await shot('light');
            const dark = await shot('dark');
            report('screenshots', { light: light.file, dark: dark.file });
            ctx.check('a word is marked while paused (light and dark)', light.ok && dark.ok, { light, dark });
            await ctx.page(`(await qa()).run('theme-light'); return true;`);
          },
        },
      ],
    },
  ],
};
