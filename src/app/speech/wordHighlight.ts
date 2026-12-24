/**
 * Word highlighting for read aloud (plan 1.0.0, AB8): the word the system voice is speaking.
 *
 * - The synthesizer reports word starts (`boundary` events, `charIndex` in the utterance). The word's
 *   end is found in the text (`wordAt`), because `charLength` is unreliable (WKWebView sends none).
 * - The queue maps the word through the part's offset map (`speakableMap`) back to the source text
 *   (the verse text, a dossier paragraph) and reports it as a `SpokenWord`.
 * - The panel turns the source offsets into a DOM range over the text nodes it renders
 *   (`textRange`, `src/app/textRanges.ts`) and paints it with the CSS Custom Highlight API (`::highlight(sz-speech-word)`),
 *   which leaves the React-owned DOM untouched. Where the API is missing, nothing is painted and the
 *   verse (or dossier section) marking stays the only mark.
 *
 * One highlight for the whole window: only one speaker talks at a time (`claimSpeech`), and only the
 * owner that painted the word can clear it.
 */
import { useSyncExternalStore } from 'react';

/** Name of the highlight (`::highlight(sz-speech-word)` in speech.css). */
export const SPEECH_WORD = 'sz-speech-word';

/** A word being spoken, in the offsets of its source text: `[from, to)`. */
export interface SpokenWord {
  /** The queue item's `verse` (a verse number in the reader, a section number on a dossier page). */
  verse: number;
  /** Index of the part within the item. */
  part: number;
  from: number;
  to: number;
}

// ---- the word in the utterance -------------------------------------------------------------------

const WORD_CHAR = /[\p{L}\p{M}\p{N}]/u;
/** Apostrophes and hyphens inside a word ("don't", "Gottes-Sohn", Hebrew maqaf). */
const JOINER = /['’ʼ\-‐‑־]/;

function charAt(text: string, i: number): string {
  const cp = text.codePointAt(i);
  return cp == null ? '' : String.fromCodePoint(cp);
}

const isWordAt = (text: string, i: number): boolean => i >= 0 && i < text.length && WORD_CHAR.test(charAt(text, i));

/** Start of the code point that contains UTF-16 index `i`. */
function pointStart(text: string, i: number): number {
  if (i > 0 && i < text.length) {
    const c = text.charCodeAt(i);
    if (c >= 0xdc00 && c <= 0xdfff) {
      const p = text.charCodeAt(i - 1);
      if (p >= 0xd800 && p <= 0xdbff) return i - 1;
    }
  }
  return i;
}

/** Index of the code point before the one at `i`. */
function prevPoint(text: string, i: number): number {
  return pointStart(text, i - 1);
}

/**
 * The word that starts at (or contains) `charIndex` of `text`: an index on a space or a sign moves
 * on to the next word, an index inside a word goes back to the word's start. Null past the last word.
 */
export function wordAt(text: string, charIndex: number): { start: number; end: number } | null {
  if (!Number.isFinite(charIndex)) return null;
  let s = pointStart(text, Math.max(0, Math.min(Math.trunc(charIndex), text.length)));
  if (isWordAt(text, s)) {
    while (s > 0) {
      const p = prevPoint(text, s);
      if (isWordAt(text, p)) s = p;
      else if (JOINER.test(text[p] ?? '') && p > 0 && isWordAt(text, prevPoint(text, p))) s = prevPoint(text, p);
      else break;
    }
  }
  while (s < text.length && !isWordAt(text, s)) s += charAt(text, s).length || 1;
  if (s >= text.length) return null;
  let e = s;
  while (e < text.length) {
    if (isWordAt(text, e)) e += charAt(text, e).length;
    else if (JOINER.test(text[e] ?? '') && isWordAt(text, e + 1)) e += 1;
    else break;
  }
  return { start: s, end: e };
}

/** Number of words in `text` (the boundary detection needs a few to judge a voice). */
export function countWords(text: string): number {
  let n = 0;
  for (let w = wordAt(text, 0); w; w = wordAt(text, w.end)) n += 1;
  return n;
}

// ---- voices that report words --------------------------------------------------------------------

/** An utterance with at least this many words and no word boundary marks its voice as silent. */
export const WORDS_TO_JUDGE = 3;

const voiceWords = new Map<string, boolean>();
const voiceListeners = new Set<() => void>();
let voiceVersion = 0;

/**
 * Runtime detection (the engines do not say whether a voice reports words): a word boundary marks the
 * voice as reporting words for this session; an utterance of several words that ended without any
 * marks it as silent, unless it ever reported one. Silent voices keep the verse marking only.
 */
export function noteVoiceWords(voiceURI: string, reports: boolean): void {
  const known = voiceWords.get(voiceURI);
  if (known === true || known === reports) return;
  voiceWords.set(voiceURI, reports);
  voiceVersion += 1;
  for (const l of voiceListeners) l();
}

/** true = reports words, false = sends no word boundaries, undefined = not yet heard this session. */
export const voiceReportsWords = (voiceURI: string | null | undefined): boolean | undefined => (voiceURI ? voiceWords.get(voiceURI) : undefined);

/** Voices heard this session that send no word boundaries. */
export const silentVoices = (): string[] => [...voiceWords].filter(([, v]) => !v).map(([k]) => k);

const subscribeVoices = (l: () => void) => {
  voiceListeners.add(l);
  return () => voiceListeners.delete(l);
};

/** Re-renders when the detection learns something about a voice; returns a change counter. */
export function useVoiceWordsVersion(): number {
  return useSyncExternalStore(subscribeVoices, () => voiceVersion);
}

/** Forgets what was learned (tests). */
export function resetVoiceWords(): void {
  voiceWords.clear();
  voiceVersion += 1;
  for (const l of voiceListeners) l();
}

// ---- QA builds -----------------------------------------------------------------------------------

export type SpeechProbeEvent =
  | { kind: 'boundary'; name: string; charIndex: number; charLength: number; voice: string }
  | { kind: 'end'; ok: boolean; words: number; boundaries: number; voice: string }
  | { kind: 'word'; text: string | null; painted: boolean };

/**
 * Hooks of the release-test bridge (`src/app/qa/bridge.ts`), used only behind `__SOZZINI_QA__`, so
 * release bundles drop them: a log of boundary events and painted words, and the utterance volume
 * (a silent check on a shared machine). Release builds speak and paint exactly as without them.
 */
export const speechQa: { volume: number | null; probe: ((e: SpeechProbeEvent) => void) | null } = { volume: null, probe: null };

// ---- painting ------------------------------------------------------------------------------------

interface HighlightLike {
  add(r: Range): void;
}
type HighlightCtor = new (...ranges: Range[]) => HighlightLike;
interface HighlightRegistry {
  set(name: string, h: HighlightLike): void;
  delete(name: string): boolean | void;
}

function registry(): { reg: HighlightRegistry; Ctor: HighlightCtor } | null {
  const reg = (globalThis.CSS as unknown as { highlights?: HighlightRegistry } | undefined)?.highlights;
  const Ctor = (globalThis as unknown as { Highlight?: HighlightCtor }).Highlight;
  return reg && Ctor ? { reg, Ctor } : null;
}

/** Whether this web view can paint the spoken word (CSS Custom Highlight API). */
export const canHighlightWords = (): boolean => registry() !== null;

let painter: object | null = null;

/**
 * Paints `range` as the spoken word for `owner` (null clears it). A clear from an owner that is no
 * longer the painter (a reader stopped by a dossier that now speaks) leaves the new word alone.
 * Returns whether a word is painted for `owner`.
 */
export function paintSpeechWord(owner: object, range: Range | null): boolean {
  const r = registry();
  if (range) {
    painter = owner;
    if (r) r.reg.set(SPEECH_WORD, new r.Ctor(range));
  } else if (painter === owner) {
    painter = null;
    r?.reg.delete(SPEECH_WORD);
  }
  if (__SOZZINI_QA__) speechQa.probe?.({ kind: 'word', text: range ? range.toString() : null, painted: range != null && r != null });
  return range != null && r != null;
}
