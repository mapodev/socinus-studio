/**
 * Read aloud on the dossier page (PH3): the button in the page's actions and the player bar at the
 * bottom of the panel. Reads the sections of `speech.ts` with the offline system voice of the
 * dossier's language, marks the section being read (`.is-speaking` on its `data-speak-section`
 * element) and keeps it in view. It starts only once the page has loaded (the dossier and the
 * passage), and stops when the page changes (another dossier, another language), when another panel
 * starts reading (`claimSpeech`) and when the panel closes. No request is made: see `speech.ts`.
 * Where the voice reports words, the word being spoken is painted in its part (AB8,
 * `app/speech/wordHighlight`); the section marking steps back meanwhile and stays the fallback.
 */
import '../../app/speech/speech.css';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Pause, Play, SkipBack, SkipForward, Square, Volume2 } from 'lucide-react';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { useUi } from '../../app/ui';
import { claimSpeech, languageName, pickVoice, releaseSpeech, speechLang, useLocalVoices, webSynth, type SpeechOwner } from '../../app/speech/engine';
import { SpeechQueue, type PlayState } from '../../app/speech/queue';
import { RATES, setRate, useSpeech } from '../../app/speech/store';
import { paintSpeechWord, type SpokenWord } from '../../app/speech/wordHighlight';
import { textRange } from '../../app/textRanges';
import { dossierPartElement, speechItems, type SpeakSection } from './speech';

export interface DossierReadAloud {
  /** The button for the page's actions; null without any system voice. */
  button: ReactNode;
  /** The player bar while reading (below the page's scroll area). */
  bar: ReactNode;
  /** Start and stop for screen readers (a polite live region's text). */
  announcement: string;
}

export interface DossierReadAloudInput {
  sections: readonly SpeakSection[];
  /** Language of the dossier (its voice). */
  lang: string;
  /** Whether the page has loaded what it shows (reading starts only then). */
  ready: boolean;
  rootRef: RefObject<HTMLElement | null>;
}

const smooth = (): ScrollBehavior => (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');

export function useDossierReadAloud({ sections, lang, ready, rootRef }: DossierReadAloudInput): DossierReadAloud {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const voices = useLocalVoices();
  const prefVoices = useSpeech((s) => s.voices);
  const rate = useSpeech((s) => s.rate);
  const [state, setState] = useState<PlayState>('idle');
  const [section, setSection] = useState<number | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const buttonRef = useRef<HTMLButtonElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const reasonId = useId();

  const voice = voices ? pickVoice(lang, voices, prefVoices[speechLang(lang)]) : null;
  const reason =
    voices != null && voice == null ? t('speech.noVoiceFor', { lang: languageName(lang, uiLang) }) : !ready ? t('dossier.speech.notReady') : null;
  const active = state !== 'idle';

  const latest = useRef({ voice, lang, sections });
  useLayoutEffect(() => {
    latest.current = { voice, lang, sections };
  });
  // Word highlighting on or off: the render that follows paints or clears the word.
  useSpeech((s) => s.highlightWords);

  const queueRef = useRef<SpeechQueue | null>(null);
  const [owner] = useState<SpeechOwner>(() => ({ stop: () => queueRef.current?.stop() }));

  // The word being spoken (AB8): painted on each word event and again after every render.
  const wordRef = useRef<SpokenWord | null>(null);
  const wordSection = useRef<HTMLElement | null>(null);
  const paintWord = () => {
    const w = useSpeech.getState().highlightWords ? wordRef.current : null;
    const part = w ? latest.current.sections[w.verse - 1]?.parts[w.part] : undefined;
    const root = rootRef.current;
    const el = part && root ? dossierPartElement(root, part.key) : null;
    const painted = paintSpeechWord(owner, el && w ? textRange([el], el.textContent ?? '', w.from, w.to) : null);
    const section = painted ? (el?.closest<HTMLElement>('[data-speak-section]') ?? null) : null;
    if (wordSection.current !== section) wordSection.current?.classList.remove('sp-word');
    wordSection.current = section;
    section?.classList.add('sp-word');
  };
  const wordEvent = useRef((w: SpokenWord | null) => {
    wordRef.current = w;
    paintWord();
  });
  useLayoutEffect(() => {
    wordEvent.current = (w) => {
      wordRef.current = w;
      paintWord();
    };
  });
  const stop = useCallback(() => {
    owner.stop();
    releaseSpeech(owner);
  }, [owner]);

  const queue = (): SpeechQueue | null => {
    if (queueRef.current) return queueRef.current;
    const synth = webSynth();
    if (!synth) return null;
    queueRef.current = new SpeechQueue(
      synth,
      () => ({ voice: latest.current.voice, lang: speechLang(latest.current.lang), rate: useSpeech.getState().rate }),
      { onVerse: setSection, onState: setState, onEnd: () => stop(), onWord: (w) => wordEvent.current(w) },
    );
    return queueRef.current;
  };

  const run = () => {
    if (active) {
      stop();
      return;
    }
    if (reason) {
      useUi.getState().showNotice({ text: reason });
      return;
    }
    const q = queue();
    if (!q || !voice || sections.length === 0) return;
    claimSpeech(owner);
    q.start(speechItems(sections), 0);
  };

  // Another page (dossier, language) or other texts stop reading.
  const keys = useMemo(() => `${lang}|${sections.map((s) => `${s.key}:${s.parts.map((p) => p.text).join('\u0000')}`).join('|')}`, [lang, sections]);
  const lastKeys = useRef(keys);
  useEffect(() => {
    if (lastKeys.current === keys) return;
    lastKeys.current = keys;
    stop();
  }, [keys, stop]);
  useEffect(() => {
    if (active && !voice && voices != null) stop();
  }, [active, voice, voices, stop]);
  useEffect(() => () => stop(), [stop]);

  // Screen readers hear start and stop; focus left in the closing bar goes back to the button.
  const wasActive = useRef(false);
  useEffect(() => {
    if (active === wasActive.current) return;
    wasActive.current = active;
    setAnnouncement(active ? t('speech.started') : t('speech.stopped'));
    if (!active && (document.activeElement == null || document.activeElement === document.body || barRef.current?.contains(document.activeElement))) {
      buttonRef.current?.focus();
    }
  }, [active, t]);

  // Mark the section being read; re-applied after every render (React resets the class names).
  const current = section != null ? (sections[section - 1]?.key ?? null) : null;
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    for (const el of root.querySelectorAll('[data-speak-section].is-speaking, [data-speak-section].sp-word')) el.classList.remove('is-speaking', 'sp-word');
    if (current) root.querySelector(`[data-speak-section="${CSS.escape(current)}"]`)?.classList.add('is-speaking');
    paintWord();
  });
  useEffect(() => {
    const el = current ? rootRef.current?.querySelector<HTMLElement>(`[data-speak-section="${CSS.escape(current)}"]`) : null;
    const box = el?.closest('.ds-scroll')?.getBoundingClientRect();
    if (!el || !box) return;
    const r = el.getBoundingClientRect();
    if (r.top < box.top + 24 || r.top > box.bottom - 80) el.scrollIntoView({ block: 'start', behavior: smooth() });
  }, [current, rootRef]);

  if (voices == null || voices.length === 0) return { button: null, bar: null, announcement };

  const label = active ? t('speech.stopReading') : t('speech.readAloud');
  const blocked = !active && reason != null;
  const button = (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={`ds-btn${active ? ' active' : ''}`}
        onClick={run}
        aria-disabled={blocked || undefined}
        aria-describedby={blocked ? reasonId : undefined}
        title={blocked ? reason : label}
        data-testid="dossier-read-aloud"
      >
        {active ? <Square size={13} aria-hidden /> : <Volume2 size={14} aria-hidden />} {label}
      </button>
      {blocked && (
        <span id={reasonId} className="sr-only">
          {reason}
        </span>
      )}
    </>
  );
  const q = () => queueRef.current;
  const bar = active ? (
    <div ref={barRef} className="sp-bar ds-sp-bar" role="group" aria-label={t('speech.bar')}>
      {/* Back to the start of this section, or to the previous one at its start (the queue's `prev`). */}
      <button type="button" className="icon-btn" onClick={() => q()?.prev()} aria-label={t('dossier.speech.prev')} title={t('dossier.speech.prev')}>
        <SkipBack size={15} />
      </button>
      {state === 'paused' ? (
        <button type="button" className="icon-btn sp-main" onClick={() => q()?.resume()} aria-label={t('speech.play')} title={t('speech.play')}>
          <Play size={16} />
        </button>
      ) : (
        <button type="button" className="icon-btn sp-main" onClick={() => q()?.pause()} aria-label={t('speech.pause')} title={t('speech.pause')}>
          <Pause size={16} />
        </button>
      )}
      <button type="button" className="icon-btn" onClick={() => q()?.next()} aria-label={t('dossier.speech.next')} title={t('dossier.speech.next')}>
        <SkipForward size={15} />
      </button>
      <button type="button" className="icon-btn" onClick={stop} aria-label={t('speech.stop')} title={t('speech.stop')}>
        <Square size={13} />
      </button>
      <span className="sp-where">{section != null ? t('dossier.speech.where', { n: section, total: sections.length }) : '…'}</span>
      <span className="sp-spacer" />
      <select className="sp-rate" value={rate} aria-label={t('speech.rate')} title={t('speech.rate')} onChange={(e) => setRate(Number(e.target.value))}>
        {(RATES.includes(rate) ? RATES : [...RATES, rate].sort((a, b) => a - b)).map((r) => (
          <option key={r} value={r}>
            {`${r.toLocaleString(uiLang)}×`}
          </option>
        ))}
      </select>
    </div>
  ) : null;
  return { button, bar, announcement };
}
