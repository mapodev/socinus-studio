/**
 * Read aloud engine (V030 F3): the web view's `speechSynthesis` with **offline OS voices only**.
 * Voices with `localService === false` (WebView2 "Natural" voices, Chrome's Google voices) send the
 * text over the network and are never offered (PLAN §4.3, lead decision Q4).
 */
import { useEffect, useState } from 'react';
import { WORDS_TO_JUDGE, countWords, noteVoiceWords, speechQa } from './wordHighlight';

/** The part of `SpeechSynthesisVoice` we use (tests pass plain objects). */
export interface VoiceLike {
  readonly name: string;
  readonly lang: string;
  readonly voiceURI: string;
  readonly localService: boolean;
  readonly default?: boolean;
}

/** Edition language → speech language (ancient Greek and Hebrew use the modern voices). */
const SPEECH_LANG: Record<string, string> = { grc: 'el', hbo: 'he' };

/** Primary language subtag, lower case: "de_DE" → "de", "grc" → "el". */
export function speechLang(lang: string | null | undefined): string {
  const primary = (lang ?? '').trim().toLowerCase().split(/[-_]/)[0] ?? '';
  return SPEECH_LANG[primary] ?? primary;
}

/** Display name of a language code in the interface language ("grc" → "Altgriechisch"). */
export function languageName(lang: string, uiLang: string): string {
  try {
    return new Intl.DisplayNames([uiLang], { type: 'language' }).of(lang) ?? lang;
  } catch {
    return lang;
  }
}

/** Only voices that run on this computer. */
export function localVoices<V extends VoiceLike>(all: readonly V[]): V[] {
  return all.filter((v) => v.localService === true);
}

/** Local voices for a language, matched on the primary subtag (de-DE ↔ de ↔ de_AT). */
export function voicesFor<V extends VoiceLike>(lang: string | null | undefined, all: readonly V[]): V[] {
  const want = speechLang(lang);
  if (!want) return [];
  return localVoices(all).filter((v) => speechLang(v.lang) === want);
}

/** Main region per speech language, for the automatic choice ("en" → American English). */
const MAIN_REGION: Record<string, string> = {
  de: 'de-de', en: 'en-us', pl: 'pl-pl', el: 'el-gr', he: 'he-il', la: 'la', fr: 'fr-fr', es: 'es-es', it: 'it-it', nl: 'nl-nl', pt: 'pt-br',
  sv: 'sv-se', cs: 'cs-cz', ru: 'ru-ru', uk: 'uk-ua', hu: 'hu-hu', ja: 'ja-jp', ro: 'ro-ro', fi: 'fi-fi', da: 'da-dk', no: 'nb-no', nb: 'nb-no',
};

/** Apple's novelty and Eloquence voices (Bells, Zarvox, Grandpa …): never the automatic choice. */
const NOVELTY = /^com\.apple\.eloquence\.|^com\.apple\.speech\.synthesis\.voice\.(albert|bad ?news|bahh|bells|boing|bubbles|cellos|deranged|good ?news|hysterical|jester|organ|princess|superstar|trinoids|whisper|wobble|zarvox|fred|junior|ralph|kathy)\b/i;
export const isNovelty = (v: VoiceLike): boolean => NOVELTY.test(v.voiceURI);

/**
 * The voice to use for `lang`: the stored choice if still installed, else the system default of
 * that language, else the main region ("en-US", "pl-PL"), else the first; novelty voices only if
 * nothing else is installed; null = no voice.
 */
export function pickVoice<V extends VoiceLike>(lang: string | null | undefined, all: readonly V[], preferredURI?: string | null): V | null {
  const list = voicesFor(lang, all);
  if (list.length === 0) return null;
  const stored = list.find((v) => preferredURI != null && v.voiceURI === preferredURI);
  if (stored) return stored;
  const want = speechLang(lang);
  const main = MAIN_REGION[want] ?? `${want}-${want}`;
  const plain = list.filter((v) => !isNovelty(v));
  const region = (v: V) => v.lang.replace('_', '-').toLowerCase() === main;
  return plain.find((v) => v.default) ?? plain.find(region) ?? plain[0] ?? list[0]!;
}

// ---- synthesizer ---------------------------------------------------------------------------------

export interface SpeakOptions {
  voice: VoiceLike | null;
  lang: string;
  rate: number;
}

/**
 * What the queue needs from a synthesizer (the web one below, a fake in tests). There is no
 * pause: the queue pauses by cancelling and speaks the part again on resume, because the engines'
 * own pause is unreliable (a no-op on WebKitGTK; a cancel while paused leaves WebKit paused).
 */
export interface Synth {
  /**
   * Speaks `text`; `done(true)` at its end, `done(false)` on an error or cancel. `onWord` gets the
   * UTF-16 index in `text` of each word the voice starts (where the voice reports words, AB8).
   */
  speak(text: string, opts: SpeakOptions, done: (ok: boolean) => void, onWord?: (charIndex: number) => void): void;
  cancel(): void;
}

// ---- one speaker at a time -----------------------------------------------------------------------

export interface SpeechOwner {
  stop(): void;
}

let owner: SpeechOwner | null = null;

/** Makes `o` the one who speaks; whoever spoke before is stopped first. */
export function claimSpeech(o: SpeechOwner): void {
  if (owner && owner !== o) owner.stop();
  owner = o;
}

/** `o` has stopped speaking. */
export function releaseSpeech(o: SpeechOwner): void {
  if (owner === o) owner = null;
}

const synthesis = (): SpeechSynthesis | null =>
  typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined' ? window.speechSynthesis : null;

/** Kept alive while speaking: some engines drop the end event of a garbage-collected utterance. */
let speaking: SpeechSynthesisUtterance | null = null;
/** Utterances cut off by `cancel` (they say nothing about whether their voice reports words). */
const cancelled = new WeakSet<SpeechSynthesisUtterance>();

/** The web view's synthesizer, or null where there is none (some WebKitGTK builds). */
export function webSynth(): Synth | null {
  const s = synthesis();
  if (!s) return null;
  return {
    speak(text, opts, done, onWord) {
      // Only a local voice is ever set, looked up again right now (the list can change); without
      // one nothing is spoken: no fallback to an online default.
      const voice = opts.voice ? s.getVoices().find((v) => v.voiceURI === opts.voice!.voiceURI) : undefined;
      if (!voice || voice.localService !== true) {
        done(false);
        return;
      }
      // A synthesizer left paused (by another page or an old engine state) would stay silent.
      if (s.paused) s.resume();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = voice.lang;
      u.voice = voice;
      u.rate = opts.rate;
      if (__SOZZINI_QA__ && speechQa.volume != null) u.volume = speechQa.volume;
      let settled = false;
      let boundaries = 0;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        if (speaking === u) speaking = null;
        done(ok);
      };
      // Word starts (AB8). Sentence boundaries are not words; `charLength` is not used (WKWebView
      // sends none), the word's end is found in the text.
      u.onboundary = (e) => {
        if (settled || e.name === 'sentence') return;
        boundaries += 1;
        noteVoiceWords(voice.voiceURI, true);
        if (__SOZZINI_QA__) speechQa.probe?.({ kind: 'boundary', name: e.name, charIndex: e.charIndex, charLength: e.charLength ?? 0, voice: voice.voiceURI });
        onWord?.(e.charIndex);
      };
      u.onend = () => {
        // Only an utterance spoken to its end judges the voice (some engines end a cancelled one).
        const words = countWords(text);
        if (!settled && !cancelled.has(u) && boundaries === 0 && words >= WORDS_TO_JUDGE) noteVoiceWords(voice.voiceURI, false);
        if (__SOZZINI_QA__) speechQa.probe?.({ kind: 'end', ok: !cancelled.has(u), words, boundaries, voice: voice.voiceURI });
        finish(true);
      };
      u.onerror = () => finish(false);
      speaking = u;
      s.speak(u);
    },
    cancel: () => {
      if (speaking) cancelled.add(speaking);
      s.cancel();
      if (s.paused) s.resume();
    },
  };
}

let cachedVoices: SpeechSynthesisVoice[] | null = null;

/** All voices of the system; waits briefly for engines that load them asynchronously. */
export function loadVoices(timeoutMs = 2000): Promise<SpeechSynthesisVoice[]> {
  const s = synthesis();
  if (!s) return Promise.resolve([]);
  const now = s.getVoices();
  if (now.length > 0) {
    cachedVoices = now;
    return Promise.resolve(now);
  }
  return new Promise((resolve) => {
    const finish = () => {
      s.removeEventListener('voiceschanged', finish);
      clearTimeout(timer);
      cachedVoices = s.getVoices();
      resolve(cachedVoices);
    };
    const timer = setTimeout(finish, timeoutMs);
    s.addEventListener('voiceschanged', finish);
  });
}

/** Local voices of the system; null while loading, [] when there are none (read aloud is hidden). */
export function useLocalVoices(): SpeechSynthesisVoice[] | null {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[] | null>(() => (cachedVoices ? localVoices(cachedVoices) : null));
  useEffect(() => {
    let live = true;
    const s = synthesis();
    const update = () => {
      if (!live) return;
      cachedVoices = s?.getVoices() ?? [];
      setVoices(localVoices(cachedVoices));
    };
    void loadVoices().then((v) => live && setVoices(localVoices(v)));
    s?.addEventListener('voiceschanged', update);
    return () => {
      live = false;
      s?.removeEventListener('voiceschanged', update);
    };
  }, []);
  return voices;
}
