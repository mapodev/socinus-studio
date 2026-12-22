/**
 * Read aloud (V030 F3): what is spoken and in which order.
 *
 * - `chapterItems` turns the chapter the reader shows into one item per verse. Only the verse text
 *   is spoken: no verse numbers, note marks, Strong numbers or verse labels (they are not part of
 *   the stored text); KJV italics are kept as words. Poetry/paragraph lines and mid-verse headings
 *   split a verse into parts, which are spoken as separate utterances (a short pause between them).
 * - `SpeechQueue` plays the items through a `Synth`, one part at a time, and reports the current
 *   verse. Stale end events (after cancel, next, previous) are ignored by a generation counter.
 * - Word highlighting (AB8): each verse part carries an offset map into the verse text
 *   (`speakableMap`); the queue turns the voice's word starts into words of the verse text
 *   (`onWord`), which the reader paints (`wordHighlight.ts`).
 *
 * Content protection: the items come from the chapter already on screen (it passed the read
 * brake); nothing is recorded or written, and no command returns text for speech.
 */
import type { ChapterData, HeadingKind } from '../../ipc/reader';
import type { SpeakOptions, Synth } from './engine';
import { wordAt, type SpokenWord } from './wordHighlight';

export interface SpeechItem {
  /** Local verse number (the reader's `${panelId}-v${verse}` element). */
  verse: number;
  /** Utterances; a pause falls between two parts. */
  parts: string[];
  /**
   * Word highlighting (AB8): per part, the offset in the source text (the verse text) of every
   * character of the spoken part (`speakableMap`); null for a part whose words are not marked (a
   * heading). Without it no words are reported.
   */
  offsets?: (readonly number[] | null)[];
}

/** Characters that are layout or apparatus, never words (pilcrow, text-critical brackets). */
const NOT_SPOKEN = /[¶⸀⸁⸂⸃⸄⸅⟦⟧[\]]/;
const SPACE = /\s/;

/** Spoken text with the source offset of each of its characters. */
export interface Spoken {
  text: string;
  /** `offsets[i]` = offset in the source of `text[i]`; a collapsed gap maps to its first character. */
  offsets: number[];
}

/**
 * `speakable` with an offset map back to the source (AB8): apparatus signs count as spaces, every run
 * of spaces becomes one, none at the ends. `base` is added to every offset (a part cut from a verse).
 */
export function speakableMap(text: string, base = 0): Spoken {
  let out = '';
  const offsets: number[] = [];
  let gap = -1;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (SPACE.test(ch) || NOT_SPOKEN.test(ch)) {
      if (gap < 0) gap = i;
      continue;
    }
    if (gap >= 0 && out.length > 0) {
      out += ' ';
      offsets.push(base + gap);
    }
    gap = -1;
    out += ch;
    offsets.push(base + i);
  }
  return { text: out, offsets };
}

/** Text as it should be spoken: apparatus signs removed, whitespace collapsed. */
export function speakable(text: string): string {
  return speakableMap(text).text;
}

/** Psalm titles (`d`) are Bible text and always read; parallel-passage lines (`r`) never. */
function headingSpoken(kind: HeadingKind, withHeadings: boolean): boolean {
  if (kind === 'd') return true;
  if (kind === 'r') return false;
  return withHeadings;
}

export function chapterItems(data: Pick<ChapterData, 'verses' | 'headings' | 'layout'>, opts: { headings: boolean }): SpeechItem[] {
  return data.verses.map((v) => {
    const len = v.text.length;
    const heads = data.headings
      .filter((h) => h.verse === v.verse && headingSpoken(h.kind, opts.headings))
      .sort((a, b) => Math.min(a.offset, len) - Math.min(b.offset, len) || a.ordinal - b.ordinal);
    const cuts = new Set<number>([0, len]);
    for (const l of data.layout) if (l.verse === v.verse && l.offset > 0 && l.offset < len) cuts.add(l.offset);
    for (const h of heads) cuts.add(Math.min(h.offset, len));
    const points = [...cuts].sort((a, b) => a - b);
    const parts: string[] = [];
    const offsets: (number[] | null)[] = [];
    const add = (text: string, at: number[] | null) => {
      if (text.length === 0) return;
      parts.push(text);
      offsets.push(at);
    };
    points.forEach((p, i) => {
      for (const h of heads) if (Math.min(h.offset, len) === p) add(speakable(h.text), null);
      const end = points[i + 1];
      if (end != null) {
        const s = speakableMap(v.text.slice(p, end), p);
        add(s.text, s.offsets);
      }
    });
    return { verse: v.verse, parts, offsets };
  });
}

/** Index of the item to start with: the first selected verse, else the first visible one, else 0. */
export function startIndex(items: readonly SpeechItem[], selected: Iterable<number>, firstVisible: number | null): number {
  const sel = [...selected].sort((a, b) => a - b);
  for (const verse of [...sel, firstVisible]) {
    if (verse == null) continue;
    const i = items.findIndex((it) => it.verse === verse);
    if (i >= 0) return i;
  }
  return 0;
}

// ---- queue ---------------------------------------------------------------------------------------

export type PlayState = 'idle' | 'playing' | 'paused';

export interface QueueEvents {
  /** The verse being spoken (null when stopped). */
  onVerse(verse: number | null): void;
  onState(state: PlayState): void;
  /** The last item has been spoken (chapter continuation is the caller's choice). */
  onEnd(): void;
  /**
   * The word being spoken, in source offsets (AB8): only for parts with an offset map and voices
   * that report words; null at the start of each part and when reading stops. Pausing keeps it.
   */
  onWord?(word: SpokenWord | null): void;
}

export class SpeechQueue {
  private items: SpeechItem[] = [];
  private idx = 0;
  private part = 0;
  private gen = 0;
  /** The verse last reported through `onVerse`. */
  private shown: number | null = null;
  /** The word last reported through `onWord`. */
  private spokenWord: SpokenWord | null = null;
  private playState: PlayState = 'idle';

  constructor(
    private readonly synth: Synth,
    /** Read before every utterance: a new rate or voice takes effect at the next part. */
    private readonly options: () => SpeakOptions,
    private readonly events: QueueEvents,
  ) {}

  get state(): PlayState {
    return this.playState;
  }

  get verse(): number | null {
    return this.playState === 'idle' ? null : (this.items[this.idx]?.verse ?? null);
  }

  /** Starts `items` at `index` (replaces whatever was playing). */
  start(items: readonly SpeechItem[], index = 0): void {
    this.items = [...items];
    this.jump(Math.max(0, Math.min(index, items.length - 1)));
  }

  /** Stops the voice and keeps the place; `resume` speaks the current part again. */
  pause(): void {
    if (this.playState !== 'playing') return;
    this.gen += 1;
    this.synth.cancel();
    this.setState('paused');
  }

  resume(): void {
    if (this.playState !== 'paused') return;
    this.setState('playing');
    this.speak();
  }

  stop(): void {
    this.gen += 1;
    if (this.playState === 'idle') return;
    if (this.playState === 'playing') this.synth.cancel();
    this.setState('idle');
    this.word(null);
    this.report(null);
  }

  next(): void {
    if (this.playState === 'idle') return;
    if (this.idx + 1 >= this.items.length) this.finish();
    else this.jump(this.idx + 1);
  }

  /** Back to the start of this verse once it is past its first part, else to the previous verse with text. */
  prev(): void {
    if (this.playState === 'idle') return;
    if (this.part > 0) {
      this.jump(this.idx);
      return;
    }
    let i = this.idx - 1;
    while (i > 0 && (this.items[i]?.parts.length ?? 0) === 0) i -= 1;
    this.jump(Math.max(0, i));
  }

  private jump(index: number): void {
    this.gen += 1;
    if (this.playState === 'playing') this.synth.cancel();
    this.idx = index;
    this.part = 0;
    if (this.items.length === 0) {
      this.finish();
      return;
    }
    this.setState('playing');
    this.speak();
  }

  /** Speaks the current part; skips empty verses without recursion. */
  private speak(): void {
    while (this.idx < this.items.length && this.part >= (this.items[this.idx]?.parts.length ?? 0)) {
      this.idx += 1;
      this.part = 0;
    }
    if (this.idx >= this.items.length) {
      this.finish();
      return;
    }
    const item = this.items[this.idx]!;
    this.report(item.verse);
    this.word(null);
    const g = this.gen;
    const part = this.part;
    const text = item.parts[part]!;
    const at = item.offsets?.[part] ?? null;
    this.synth.speak(
      text,
      this.options(),
      (ok) => {
        if (g !== this.gen) return;
        // A new generation for each utterance: a late event of this one cannot advance twice.
        this.gen += 1;
        if (!ok) {
          this.stop();
          return;
        }
        this.part += 1;
        this.speak();
      },
      (charIndex) => {
        if (g !== this.gen || !at || at.length !== text.length) return;
        const w = wordAt(text, charIndex);
        if (w) this.word({ verse: item.verse, part, from: at[w.start]!, to: at[w.end - 1]! + 1 });
      },
    );
  }

  private report(verse: number | null): void {
    if (this.shown === verse) return;
    this.shown = verse;
    this.events.onVerse(verse);
  }

  private word(w: SpokenWord | null): void {
    const was = this.spokenWord;
    if (was === w || (was && w && was.verse === w.verse && was.part === w.part && was.from === w.from && was.to === w.to)) return;
    this.spokenWord = w;
    this.events.onWord?.(w);
  }

  private finish(): void {
    this.gen += 1;
    // "Next" on the last verse: the current utterance must not go on.
    if (this.playState === 'playing') this.synth.cancel();
    const wasActive = this.playState !== 'idle';
    this.setState('idle');
    this.word(null);
    this.report(null);
    if (wasActive) this.events.onEnd();
  }

  private setState(s: PlayState): void {
    if (this.playState === s) return;
    this.playState = s;
    this.events.onState(s);
  }
}
