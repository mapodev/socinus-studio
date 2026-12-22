/**
 * Read aloud settings (V030 F3), persisted on their own as `sozzini.speech`: voice per language,
 * rate, continuing with the next chapter, headings, word highlighting (AB8). Every user change is one undo entry
 * (`speech.settings`, scope settings); slider-like changes coalesce.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { recordUi, registerUndoHandler } from '../undo';
import './texts';

export const RATE_MIN = 0.5;
export const RATE_MAX = 2;
export const RATES: readonly number[] = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

export interface SpeechPrefs {
  /** Voice URI per speech language ("de", "en", "el" …); missing = automatic. */
  voices: Record<string, string>;
  rate: number;
  /** Continue with the next chapter at the end of a chapter. */
  continueChapters: boolean;
  /** Read section headings (psalm titles are always read). */
  headings: boolean;
  /** Mark the word being spoken where the voice reports words (AB8); else only the verse. */
  highlightWords: boolean;
}

export const SPEECH_DEFAULTS: SpeechPrefs = { voices: {}, rate: 1, continueChapters: true, headings: false, highlightWords: true };

export const clampRate = (r: unknown): number => (typeof r === 'number' && Number.isFinite(r) ? Math.min(RATE_MAX, Math.max(RATE_MIN, r)) : 1);

export const useSpeech = create<SpeechPrefs>()(
  persist(() => ({ ...SPEECH_DEFAULTS }), {
    name: 'sozzini.speech',
    merge: (persisted, current) => {
      const p = (persisted ?? {}) as Partial<SpeechPrefs>;
      return {
        ...current,
        voices: p.voices && typeof p.voices === 'object' ? Object.fromEntries(Object.entries(p.voices).filter(([, v]) => typeof v === 'string')) : {},
        rate: clampRate(p.rate ?? current.rate),
        continueChapters: typeof p.continueChapters === 'boolean' ? p.continueChapters : current.continueChapters,
        headings: typeof p.headings === 'boolean' ? p.headings : current.headings,
        highlightWords: typeof p.highlightWords === 'boolean' ? p.highlightWords : current.highlightWords,
      };
    },
  }),
);

// Other windows (and the quick window) change the same settings: follow them.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === 'sozzini.speech') void useSpeech.persist.rehydrate();
  });
}

type Patch = Partial<SpeechPrefs>;

registerUndoHandler<Patch>('speech.settings', {
  undo: (p) => {
    useSpeech.setState(p);
  },
  redo: (p) => {
    useSpeech.setState(p);
  },
});

/** Applies a user change and records it for undo. */
export function setSpeech(labelKey: string, patch: Patch, coalesceKey?: string): void {
  const before = useSpeech.getState();
  const undo: Patch = {};
  const redo: Patch = {};
  for (const k of Object.keys(patch) as (keyof SpeechPrefs)[]) {
    if (JSON.stringify(before[k]) === JSON.stringify(patch[k])) continue;
    (undo as Record<string, unknown>)[k] = before[k];
    (redo as Record<string, unknown>)[k] = patch[k];
  }
  if (Object.keys(redo).length === 0) return;
  useSpeech.setState(redo);
  recordUi({ type: 'speech.settings', labelKey, scope: 'settings', undo, redo, coalesceKey });
}

export const setRate = (rate: number) => setSpeech('undo.speech.rate', { rate: clampRate(rate) }, 'speech.rate');

export function setVoice(lang: string, voiceURI: string | null): void {
  const voices = { ...useSpeech.getState().voices };
  if (voiceURI) voices[lang] = voiceURI;
  else delete voices[lang];
  setSpeech('undo.speech.voice', { voices }, `speech.voice.${lang}`);
}
