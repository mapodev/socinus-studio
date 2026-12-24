import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChapterData, Heading, LayoutLine, ReaderVerse } from '../../ipc/reader';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

const { localVoices, pickVoice, speechLang, voicesFor } = await import('./engine');
const { SpeechQueue, chapterItems, speakable, startIndex } = await import('./queue');
const { SPEECH_DEFAULTS, setRate, setSpeech, setVoice, useSpeech } = await import('./store');
const { undoHandler } = await import('../undo');
type Synth = import('./engine').Synth;
type SpeechItem = import('./queue').SpeechItem;

const verse = (n: number, text: string): ReaderVerse => ({ book: 43, chapter: 1, verse: n, canonId: 43001000 + n, canonIds: [43001000 + n], text, tokensJson: '[]' });
const heading = (v: number, kind: Heading['kind'], text: string, offset = 0, ordinal = 0): Heading => ({ verse: v, ordinal, kind, offset, text, refsJson: null });
const line = (v: number, offset: number): LayoutLine => ({ verse: v, offset, style: 'q1', starts: true, stanzaBefore: false });

function chapter(p: Partial<ChapterData>): ChapterData {
  return { version: 'KJV', protected: false, verses: [], headings: [], layout: [], redLetters: [], notes: [], styles: [], xrefs: [], tokenStrongs: [], words: [], strongs: [], ...p };
}

describe('text extraction', () => {
  it('speaks only the verse text: no verse numbers, note marks, Strong numbers or labels; KJV italics stay words', () => {
    const data = chapter({
      verses: [verse(1, 'In the beginning was the Word,'), verse(2, 'The same was in the beginning with God.')],
      notes: [{ verse: 1, ordinal: 1, letter: 'a', anchor: 5, kind: 'note', text: 'Gr. logos', refsJson: null, spansJson: null }],
      styles: [{ verse: 2, kind: 'i', start: 0, end: 8, label: null }, { verse: 1, kind: 'v', start: 0, end: 0, label: '1a' }],
      tokenStrongs: [{ canonId: 43001001, tokenIndex: 0, testament: 'NT', strong: 3056 }],
    });
    const items = chapterItems(data, { headings: true });
    expect(items.map(({ verse, parts }) => ({ verse, parts }))).toEqual([
      { verse: 1, parts: ['In the beginning was the Word,'] },
      { verse: 2, parts: ['The same was in the beginning with God.'] },
    ]);
    const spoken = items.flatMap((i) => i.parts).join(' ');
    expect(spoken).not.toMatch(/\d|logos|1a/);
  });

  it('turns poetry lines into pauses (separate parts)', () => {
    const text = 'The LORD is my shepherd; I shall not want.';
    const items = chapterItems(chapter({ verses: [verse(1, text)], layout: [line(1, 0), line(1, 25)] }), { headings: false });
    expect(items[0]!.parts).toEqual(['The LORD is my shepherd;', 'I shall not want.']);
  });

  it('reads headings only when asked, psalm titles always and parallel references never', () => {
    const data = chapter({
      verses: [verse(1, 'Blessed is the man.'), verse(2, 'But his delight is in the law.')],
      headings: [heading(1, 'd', 'A Psalm of David.'), heading(1, 's1', 'The Two Ways', 0, 1), heading(1, 'r', '(Jer 17:5-8)', 0, 2), heading(2, 's2', 'Mid', 4)],
    });
    expect(chapterItems(data, { headings: false }).map((i) => i.parts)).toEqual([['A Psalm of David.', 'Blessed is the man.'], ['But his delight is in the law.']]);
    expect(chapterItems(data, { headings: true }).map((i) => i.parts)).toEqual([
      ['A Psalm of David.', 'The Two Ways', 'Blessed is the man.'],
      ['But', 'Mid', 'his delight is in the law.'],
    ]);
  });

  it('drops apparatus signs and collapses whitespace', () => {
    expect(speakable('¶ And  [the] ⸂Word⸃\nwas')).toBe('And the Word was');
    expect(chapterItems(chapter({ verses: [verse(1, ' ¶ ')] }), { headings: false })).toEqual([{ verse: 1, parts: [], offsets: [] }]);
  });

  it('starts at the first selected verse, else the first visible one, else the beginning', () => {
    const items: SpeechItem[] = [1, 2, 3, 4].map((v) => ({ verse: v, parts: ['x'] }));
    expect(startIndex(items, new Set([4, 3]), 2)).toBe(2);
    expect(startIndex(items, new Set(), 2)).toBe(1);
    expect(startIndex(items, new Set([99]), null)).toBe(0);
  });
});

describe('voice choice', () => {
  const v = (name: string, lang: string, localService = true, isDefault = false) => ({ name, lang, voiceURI: `uri:${name}`, localService, default: isDefault });
  const all = [v('Anna', 'de-DE'), v('Natural Katja', 'de-DE', false), v('Yannick', 'de_AT'), v('Daniel', 'en-GB'), v('Samantha', 'en-US', true, true), v('Melina', 'el-GR'), v('Online PL', 'pl-PL', false)];
  const mac = (name: string, lang: string, uri: string) => ({ name, lang, voiceURI: uri, localService: true, default: false });

  it('offers only local voices', () => {
    expect(localVoices(all).map((x) => x.name)).not.toContain('Natural Katja');
    expect(voicesFor('de', all).map((x) => x.name)).toEqual(['Anna', 'Yannick']);
  });

  it('matches languages on the primary subtag (de-DE ↔ de) and maps ancient languages', () => {
    expect(speechLang('de-DE')).toBe('de');
    expect(speechLang('de_AT')).toBe('de');
    expect(speechLang('grc')).toBe('el');
    expect(speechLang('hbo')).toBe('he');
    expect(pickVoice('de-CH', all)?.name).toBe('Anna');
    expect(pickVoice('grc', all)?.name).toBe('Melina');
  });

  it('prefers the stored voice, then the system default, then the main region', () => {
    expect(pickVoice('de', all, 'uri:Yannick')?.name).toBe('Yannick');
    expect(pickVoice('de', all, 'uri:gone')?.name).toBe('Anna');
    expect(pickVoice('en', all)?.name).toBe('Samantha');
  });

  it('automatic choice: main region per language (en → en-US), never a novelty voice', () => {
    const en = [mac('Daniel', 'en-GB', 'com.apple.voice.compact.en-GB.Daniel'), mac('Bells', 'en-US', 'com.apple.speech.synthesis.voice.Bells'), mac('Samantha', 'en-US', 'com.apple.voice.compact.en-US.Samantha')];
    expect(pickVoice('en', en)?.name).toBe('Samantha');
    const eloquence = [mac('Grandpa (Deutsch (Deutschland))', 'de-DE', 'com.apple.eloquence.de-DE.Grandpa'), mac('Anna', 'de-DE', 'com.apple.voice.compact.de-DE.Anna')];
    expect(pickVoice('de', eloquence)?.name).toBe('Anna');
    const gr = [mac('Melina', 'el-GR', 'com.apple.voice.compact.el-GR.Melina'), mac('Nikos', 'el-CY', 'x.el-CY.Nikos')];
    expect(pickVoice('grc', [...gr].reverse())?.name).toBe('Melina');
    // A stored novelty voice is the user's choice; only novelty voices installed: still a voice.
    expect(pickVoice('en', en, 'com.apple.speech.synthesis.voice.Bells')?.name).toBe('Bells');
    expect(pickVoice('en', [en[1]!])?.name).toBe('Bells');
  });

  it('no local voice → no voice (read aloud disabled)', () => {
    expect(pickVoice('pl', all)).toBeNull();
    expect(pickVoice('hbo', all)).toBeNull();
    expect(pickVoice('la', all)).toBeNull();
    expect(pickVoice(undefined, all)).toBeNull();
  });
});

/** A synthesizer whose utterances end when the test says so. */
function fakeSynth() {
  const log: string[] = [];
  let pending: { text: string; rate: number; done: (ok: boolean) => void }[] = [];
  const synth: Synth = {
    speak: (text, opts, done) => {
      log.push(`speak:${text}`);
      pending.push({ text, rate: opts.rate, done });
    },
    cancel: () => {
      log.push('cancel');
      const was = pending;
      pending = [];
      // Real engines report cancelled utterances as errors.
      for (const p of was) p.done(false);
    },
  };
  const end = () => {
    const p = pending.shift();
    p?.done(true);
    return p;
  };
  return { synth, log, end, current: () => pending[0] };
}

function setup(rate = { value: 1 }) {
  const f = fakeSynth();
  const verses: (number | null)[] = [];
  const states: string[] = [];
  const onEnd = vi.fn();
  const q = new SpeechQueue(f.synth, () => ({ voice: null, lang: 'de', rate: rate.value }), {
    onVerse: (v) => verses.push(v),
    onState: (s) => states.push(s),
    onEnd,
  });
  return { q, f, verses, states, onEnd };
}

const ITEMS: SpeechItem[] = [
  { verse: 1, parts: ['a1', 'a2'] },
  { verse: 2, parts: [] },
  { verse: 3, parts: ['c'] },
];

describe('speech queue', () => {
  it('speaks part by part, skips empty verses and ends the chapter', () => {
    const { q, f, verses, states, onEnd } = setup();
    q.start(ITEMS, 0);
    expect(f.current()?.text).toBe('a1');
    expect(q.verse).toBe(1);
    f.end();
    expect(f.current()?.text).toBe('a2');
    f.end();
    expect(f.current()?.text).toBe('c');
    expect(q.verse).toBe(3);
    f.end();
    expect(q.state).toBe('idle');
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(verses).toEqual([1, 3, null]);
    expect(states).toEqual(['playing', 'idle']);
  });

  it('next / previous jump between verses and ignore the cancelled utterance', () => {
    const { q, f } = setup();
    q.start(ITEMS, 0);
    q.next();
    expect(f.current()?.text).toBe('c');
    expect(q.verse).toBe(3);
    q.prev();
    expect(f.current()?.text).toBe('a1');
    f.end();
    // In the second part, "previous" restarts the verse.
    q.prev();
    expect(f.current()?.text).toBe('a1');
    expect(f.log.filter((l) => l.startsWith('speak:')).length).toBe(5);
  });

  it('next on the last verse ends the chapter (continuation is the caller’s)', () => {
    const { q, onEnd } = setup();
    q.start(ITEMS, 2);
    q.next();
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(q.state).toBe('idle');
  });

  it('pauses by cancelling and speaks the current part again on resume', () => {
    const { q, f } = setup();
    q.start(ITEMS, 0);
    f.end();
    expect(f.current()?.text).toBe('a2');
    q.pause();
    expect(q.state).toBe('paused');
    expect(f.current()).toBeUndefined();
    expect(f.log.at(-1)).toBe('cancel');
    q.resume();
    expect(q.state).toBe('playing');
    expect(f.current()?.text).toBe('a2');
    expect(q.verse).toBe(1);
  });

  it('paused → stop → start speaks again', () => {
    const { q, f } = setup();
    q.start(ITEMS, 0);
    q.pause();
    q.stop();
    expect(q.state).toBe('idle');
    q.start(ITEMS, 2);
    expect(q.state).toBe('playing');
    expect(f.current()?.text).toBe('c');
  });

  it('next while paused plays on; stop does not count as chapter end', () => {
    const { q, f, onEnd, verses } = setup();
    q.start(ITEMS, 0);
    q.pause();
    q.next();
    expect(q.state).toBe('playing');
    expect(f.current()?.text).toBe('c');
    q.stop();
    expect(q.state).toBe('idle');
    expect(verses.at(-1)).toBeNull();
    expect(onEnd).not.toHaveBeenCalled();
    // A late end event of the cancelled utterance does nothing.
    f.end();
    expect(q.state).toBe('idle');
  });

  it('a speed change takes effect with the next utterance', () => {
    const rate = { value: 1 };
    const { q, f } = setup(rate);
    q.start(ITEMS, 0);
    expect(f.current()?.rate).toBe(1);
    rate.value = 1.5;
    f.end();
    expect(f.current()?.rate).toBe(1.5);
  });

  it('an engine error stops instead of looping', () => {
    const { q, f, onEnd } = setup();
    q.start(ITEMS, 0);
    f.current()!.done(false);
    expect(q.state).toBe('idle');
    expect(onEnd).not.toHaveBeenCalled();
  });

  it('a new chapter replaces the old one (continuation)', () => {
    const { q, f, onEnd } = setup();
    q.start(ITEMS, 2);
    f.end();
    expect(onEnd).toHaveBeenCalledTimes(1);
    q.start([{ verse: 1, parts: ['next chapter'] }], 0);
    expect(f.current()?.text).toBe('next chapter');
    expect(q.state).toBe('playing');
  });
});

describe('speech settings', () => {
  beforeEach(() => {
    invoke.mockReset();
    invoke.mockResolvedValue(1);
    useSpeech.setState({ ...SPEECH_DEFAULTS });
  });

  it('records each change as an undoable settings entry and undoes/redoes it', () => {
    setRate(1.5);
    expect(useSpeech.getState().rate).toBe(1.5);
    const [cmd, payload] = invoke.mock.calls.at(-1)!;
    expect(cmd).toBe('undo_record_ui');
    const entry = (payload as { entry: { type: string; labelKey: string; scope: string; undo: unknown; redo: unknown; coalesceKey: string } }).entry;
    expect(entry).toMatchObject({ type: 'speech.settings', labelKey: 'undo.speech.rate', scope: 'settings', undo: { rate: 1 }, redo: { rate: 1.5 }, coalesceKey: 'speech.rate' });
    const h = undoHandler('speech.settings')!;
    void h.undo(entry.undo);
    expect(useSpeech.getState().rate).toBe(1);
    void h.redo(entry.redo);
    expect(useSpeech.getState().rate).toBe(1.5);
  });

  it('records nothing when nothing changes; clamps the rate', () => {
    setSpeech('undo.speech.headings', { headings: false });
    expect(invoke).not.toHaveBeenCalled();
    setRate(9);
    expect(useSpeech.getState().rate).toBe(2);
  });

  it('stores a voice per language and clears it with automatic', () => {
    setVoice('de', 'uri:Anna');
    expect(useSpeech.getState().voices).toEqual({ de: 'uri:Anna' });
    setVoice('de', null);
    expect(useSpeech.getState().voices).toEqual({});
  });
});
