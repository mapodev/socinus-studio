// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChapterData, ReaderVerse } from '../../ipc/reader';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const { SpeechQueue, chapterItems, speakable, speakableMap } = await import('./queue');
const { canHighlightWords, countWords, paintSpeechWord, resetVoiceWords, silentVoices, voiceReportsWords, wordAt, SPEECH_WORD } = await import('./wordHighlight');
const { textRange, textRanges } = await import('../textRanges');
const { webSynth } = await import('./engine');
type Synth = import('./engine').Synth;
type SpeechItem = import('./queue').SpeechItem;
type SpokenWord = import('./wordHighlight').SpokenWord;

/** The old `speakable` (regex based): the offset map must speak exactly the same text. */
const oldSpeakable = (text: string) => text.replace(/[¶⸀⸁⸂⸃⸄⸅⟦⟧[\]]/g, ' ').replace(/\s+/g, ' ').trim();

describe('offset map of the spoken text', () => {
  const samples = ['¶ And  [the] ⸂Word⸃\nwas', '  ', '', 'plain', '⟦a⟧ b  c ', 'Ἐν ἀρχῇ ἦν ὁ λόγος', 'בְּרֵאשִׁית בָּרָא', 'x\t\ty [z]'];
  it('speaks exactly what speakable spoke before', () => {
    for (const s of samples) {
      expect(speakableMap(s).text).toBe(oldSpeakable(s));
      expect(speakable(s)).toBe(oldSpeakable(s));
    }
  });
  it('maps every spoken character back to the source (collapsed gaps to their first character)', () => {
    const src = '¶ And  [the] Word';
    const { text, offsets } = speakableMap(src, 100);
    expect(text).toBe('And the Word');
    expect(offsets).toHaveLength(text.length);
    for (let i = 0; i < text.length; i += 1) {
      if (text[i] !== ' ') expect(src[offsets[i]! - 100]).toBe(text[i]);
    }
    expect(offsets[3]).toBe(100 + 5); // the gap "  [" starts at the first space
  });
});

const verse = (n: number, text: string): ReaderVerse => ({ book: 19, chapter: 23, verse: n, canonId: 19023000 + n, canonIds: [19023000 + n], text, tokensJson: '[]' });
const chapter = (p: Partial<ChapterData>): ChapterData => ({ version: 'KJV', protected: false, verses: [], headings: [], layout: [], redLetters: [], notes: [], styles: [], xrefs: [], tokenStrongs: [], words: [], strongs: [], ...p });

describe('chapter items carry their offsets', () => {
  it('poetry parts map into the verse text; headings get no map', () => {
    const text = 'The LORD is my shepherd; I shall  not want.';
    const items = chapterItems(
      chapter({
        verses: [verse(1, text)],
        layout: [{ verse: 1, offset: 0, style: 'q1', starts: true, stanzaBefore: false }, { verse: 1, offset: 25, style: 'q1', starts: true, stanzaBefore: false }],
        headings: [{ verse: 1, ordinal: 0, kind: 'd', offset: 0, text: 'A Psalm of David.', refsJson: null }],
      }),
      { headings: false },
    );
    const it0 = items[0]!;
    expect(it0.parts).toEqual(['A Psalm of David.', 'The LORD is my shepherd;', 'I shall not want.']);
    expect(it0.offsets![0]).toBeNull();
    const second = it0.parts[2]!;
    const at = it0.offsets![2]!;
    const w = wordAt(second, second.indexOf('not'))!;
    expect(text.slice(at[w.start]!, at[w.end - 1]! + 1)).toBe('not');
    expect(text.slice(at[0]!, at[at.length - 1]! + 1)).toBe('I shall  not want.');
  });
});

describe('the word at a boundary', () => {
  it('finds the word end in the text (no charLength needed)', () => {
    const t = 'In the beginning, God created';
    expect(wordAt(t, 0)).toEqual({ start: 0, end: 2 });
    expect(wordAt(t, 7)).toEqual({ start: 7, end: 16 });
    expect(t.slice(...Object.values(wordAt(t, 18)!) as [number, number])).toBe('God');
  });
  it('moves from a space or a sign to the next word, back from inside a word to its start', () => {
    const t = 'Word, “and” God';
    expect(wordAt(t, 4)).toEqual({ start: 7, end: 10 });
    expect(wordAt(t, 2)).toEqual({ start: 0, end: 4 });
    expect(wordAt(t, 99)).toBeNull();
    expect(wordAt(t, Number.NaN)).toBeNull();
  });
  it('keeps apostrophes and hyphens inside a word, and combining marks of Greek and Hebrew', () => {
    expect(wordAt("don't stop", 0)).toEqual({ start: 0, end: 5 });
    expect(wordAt('Gottes-Sohn kam', 0)).toEqual({ start: 0, end: 11 });
    expect(wordAt('Gottes-Sohn kam', 8)).toEqual({ start: 0, end: 11 });
    expect(wordAt('ἀρχῇ ἦν', 0)).toEqual({ start: 0, end: 4 });
    const he = 'בְּרֵאשִׁית בָּרָא';
    expect(wordAt(he, 0)!.end).toBe(he.indexOf(' '));
    expect(countWords('In the beginning, God.')).toBe(4);
  });
});

// ---- queue ---------------------------------------------------------------------------------------

function boundarySynth() {
  let pending: { text: string; done: (ok: boolean) => void; onWord?: (i: number) => void }[] = [];
  const synth: Synth = {
    speak: (text, _o, done, onWord) => {
      pending.push({ text, done, onWord });
    },
    cancel: () => {
      const was = pending;
      pending = [];
      for (const p of was) p.done(false);
    },
  };
  return {
    synth,
    current: () => pending[0],
    end: () => pending.shift()?.done(true),
  };
}

function setupQueue() {
  const f = boundarySynth();
  const words: (SpokenWord | null)[] = [];
  const q = new SpeechQueue(f.synth, () => ({ voice: null, lang: 'en', rate: 1 }), {
    onVerse: () => undefined,
    onState: () => undefined,
    onEnd: () => undefined,
    onWord: (w) => words.push(w),
  });
  return { q, f, words };
}

describe('the queue reports words', () => {
  const source = '¶ In  the beginning';
  const s = speakableMap(source);
  const ITEMS: SpeechItem[] = [
    { verse: 1, parts: ['Heading', s.text], offsets: [null, s.offsets] },
    { verse: 2, parts: ['plain'] },
  ];

  it('maps word starts to source offsets; null at each part and at the end', () => {
    const { q, f, words } = setupQueue();
    q.start(ITEMS, 0);
    f.current()!.onWord?.(0); // a heading part: no map, no word
    expect(words).toEqual([]);
    f.end();
    const p = f.current()!;
    p.onWord?.(0);
    p.onWord?.(3);
    p.onWord?.(3); // the same word twice is reported once
    expect(words).toEqual([
      { verse: 1, part: 1, from: 2, to: 4 },
      { verse: 1, part: 1, from: 6, to: 9 },
    ]);
    expect(source.slice(6, 9)).toBe('the');
    f.end();
    expect(words.at(-1)).toBeNull(); // next part starts: the old word goes
    f.current()!.onWord?.(0); // an item without offsets reports no words
    expect(words.at(-1)).toBeNull();
    f.end();
    expect(q.state).toBe('idle');
  });

  it('pause keeps the word, stop clears it, late boundaries of a cancelled utterance are ignored', () => {
    const { q, f, words } = setupQueue();
    q.start(ITEMS, 0);
    f.end();
    const p = f.current()!;
    p.onWord?.(7);
    q.pause();
    p.onWord?.(10);
    expect(words).toEqual([{ verse: 1, part: 1, from: 10, to: 19 }]);
    q.stop();
    expect(words.at(-1)).toBeNull();
  });
});

// ---- DOM ranges ----------------------------------------------------------------------------------

function html(markup: string): HTMLElement {
  const box = document.createElement('div');
  box.innerHTML = markup;
  document.body.append(box);
  return box;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('the word on screen', () => {
  it('read mode: skips the verse number, note marks and labels, matches over pieces and their trailing spaces', () => {
    const text = 'In the beginning was the Word, and the Word was with God.';
    const box = html(
      `<article><p><span data-verse="1" id="p-v1"><button class="rd-vnum">1</button><span class="w">In</span> the <span class="it">begin</span>ning<button class="rd-notemark">a</button> was the <sup class="rd-vlabel">1a</sup>Word, </span></p>` +
        `<p><span data-verse="1"><span>and the Word was with God.</span> </span></p></article>`,
    );
    const roots = [...box.querySelectorAll('[data-verse="1"]')];
    const at = (word: string, nth = 0) => {
      let i = -1;
      for (let k = 0; k <= nth; k += 1) i = text.indexOf(word, i + 1);
      return textRange(roots, text, i, i + word.length)?.toString();
    };
    expect(at('beginning')).toBe('beginning'); // across the italic span
    expect(at('Word')).toBe('Word');
    expect(at('Word', 1)).toBe('Word');
    expect(at('God')).toBe('God');
    expect(textRange(roots, text, 0, 999)).toBeNull();
  });

  it('interlinear: trimmed gaps between cells, original-language rows left out', () => {
    const text = 'In the beginning, God';
    const box = html(
      `<div data-verse="1"><button class="rd-vnum">1</button><span class="rd-il-cell"><span class="rd-il-word">In</span><span class="rd-il-src">ἐν G1722</span></span>` +
        `<span class="rd-il-cell"><span class="rd-il-word">the</span></span><span class="rd-il-cell"><span class="rd-il-word">beginning<span class="rd-il-trail">,</span></span><span class="rd-il-src">ἀρχή</span></span>` +
        `<span class="rd-il-cell"><span class="rd-il-word">God</span><span class="rd-il-src">θεός</span></span></div>`,
    );
    const roots = [box.firstElementChild!];
    expect(textRange(roots, text, 7, 16)?.toString()).toBe('beginning');
    expect(textRange(roots, text, 18, 21)?.toString()).toBe('God');
    // Several spans in one pass, in any order; out-of-bounds spans get null.
    expect(textRanges(roots, text, [[18, 21], [0, 2], [3, 6], [20, 99]]).map((r) => r?.toString() ?? null)).toEqual(['God', 'In', 'the', null]);
  });

  it('paints one word per window; only its painter clears it', () => {
    const reg = new Map<string, unknown>();
    class FakeHighlight {
      ranges: Range[];
      constructor(...r: Range[]) {
        this.ranges = r;
      }
      add(r: Range) {
        this.ranges.push(r);
      }
    }
    vi.stubGlobal('Highlight', FakeHighlight);
    vi.stubGlobal('CSS', { escape: (s: string) => s, highlights: { set: (k: string, v: unknown) => reg.set(k, v), delete: (k: string) => reg.delete(k) } });
    try {
      expect(canHighlightWords()).toBe(true);
      const box = html('<span>word</span>');
      const r = document.createRange();
      r.selectNodeContents(box.firstElementChild!);
      const a = {};
      const b = {};
      expect(paintSpeechWord(a, r)).toBe(true);
      expect(reg.has(SPEECH_WORD)).toBe(true);
      expect(paintSpeechWord(b, r)).toBe(true);
      paintSpeechWord(a, null); // a was stopped by b: b's word stays
      expect(reg.has(SPEECH_WORD)).toBe(true);
      paintSpeechWord(b, null);
      expect(reg.has(SPEECH_WORD)).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('without the Highlight API nothing is painted (the verse marking stays)', () => {
    const box = html('<span>word</span>');
    const r = document.createRange();
    r.selectNodeContents(box.firstElementChild!);
    expect(canHighlightWords()).toBe(false);
    expect(paintSpeechWord({}, r)).toBe(false);
  });
});

// ---- runtime detection of voices without word boundaries -----------------------------------------

describe('voices that report no words', () => {
  class Utterance {
    lang = '';
    voice: unknown = null;
    rate = 1;
    volume = 1;
    onend: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onboundary: ((e: { name: string; charIndex: number; charLength?: number }) => void) | null = null;
    constructor(public text: string) {}
  }
  let queue: Utterance[] = [];
  const voices = [
    { name: 'Samantha', lang: 'en-US', voiceURI: 'sam', localService: true },
    { name: 'Mute', lang: 'en-US', voiceURI: 'mute', localService: true },
  ];
  beforeEach(() => {
    queue = [];
    resetVoiceWords();
    vi.stubGlobal('SpeechSynthesisUtterance', Utterance);
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: {
        paused: false,
        getVoices: () => voices,
        speak: (u: Utterance) => queue.push(u),
        cancel: () => {
          const was = queue;
          queue = [];
          // WebKit ends a cancelled utterance with `end`, not `error`.
          for (const u of was) u.onend?.();
        },
        resume: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('a word boundary marks the voice as reporting words and passes the index on', () => {
    const synth = webSynth()!;
    const got: number[] = [];
    synth.speak('In the beginning was', { voice: voices[0]!, lang: 'en', rate: 1 }, () => undefined, (i) => got.push(i));
    queue[0]!.onboundary?.({ name: 'sentence', charIndex: 0 });
    queue[0]!.onboundary?.({ name: 'word', charIndex: 3 });
    expect(got).toEqual([3]);
    queue[0]!.onend?.();
    expect(voiceReportsWords('sam')).toBe(true);
  });

  it('an utterance of several words spoken to its end without any marks the voice as silent', () => {
    const synth = webSynth()!;
    synth.speak('two words', { voice: voices[1]!, lang: 'en', rate: 1 }, () => undefined);
    queue.shift()!.onend?.();
    expect(voiceReportsWords('mute')).toBeUndefined(); // too short to judge
    synth.speak('In the beginning was', { voice: voices[1]!, lang: 'en', rate: 1 }, () => undefined);
    synth.cancel(); // cut off: says nothing
    expect(voiceReportsWords('mute')).toBeUndefined();
    synth.speak('In the beginning was', { voice: voices[1]!, lang: 'en', rate: 1 }, () => undefined);
    queue.shift()!.onend?.();
    expect(voiceReportsWords('mute')).toBe(false);
    expect(silentVoices()).toEqual(['mute']);
    // A boundary later wins for good.
    synth.speak('In the beginning was', { voice: voices[1]!, lang: 'en', rate: 1 }, () => undefined);
    queue[0]!.onboundary?.({ name: 'word', charIndex: 0 });
    queue.shift()!.onend?.();
    expect(voiceReportsWords('mute')).toBe(true);
    synth.speak('In the beginning was', { voice: voices[1]!, lang: 'en', rate: 1 }, () => undefined);
    queue.shift()!.onend?.();
    expect(voiceReportsWords('mute')).toBe(true);
  });

  it('release behaviour: the utterance volume is the system’s (the QA volume is compiled out)', () => {
    webSynth()!.speak('a b c', { voice: voices[0]!, lang: 'en', rate: 1 }, () => undefined);
    expect(queue[0]!.volume).toBe(1);
  });
});
