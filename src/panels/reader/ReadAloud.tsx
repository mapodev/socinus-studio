/**
 * Read aloud in the reader (V030 F3): the header button and the mini player bar. Speaks the chapter
 * on screen from the selected or first visible verse, marks the current verse (`.is-speaking`) and
 * keeps it in view; continues with the next chapter (option) and stops when the user navigates
 * away, switches edition, switches to the parallel view or closes the panel. Offline OS voices
 * only (`app/speech/engine`).
 */
import '../../app/speech/speech.css';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Pause, Play, SkipBack, SkipForward, Square, Volume2 } from 'lucide-react';
import type { ChapterData } from '../../ipc/reader';
import { translate, useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { useUi } from '../../app/ui';
import { actionDef, formatKeys } from '../../app/actions';
import { claimSpeech, languageName, pickVoice, releaseSpeech, speechLang, useLocalVoices, voicesFor, webSynth, type SpeechOwner } from '../../app/speech/engine';
import { SpeechQueue, chapterItems, startIndex, type PlayState } from '../../app/speech/queue';
import { RATES, setRate, setVoice, useSpeech } from '../../app/speech/store';

/** How long a continuation waits for the next chapter before it gives up. */
export const CONTINUE_TIMEOUT_MS = 10_000;

export interface Place {
  book: number;
  chapter: number;
}

export interface ReadAloudInput {
  panelId: string;
  /** Whether this reader is the active panel (menu entry and shortcut). */
  isActive: () => boolean;
  /** The chapter on screen; null where read aloud is not offered (parallel view). */
  data: ChapterData | null;
  /** Language of the edition. */
  lang: string | undefined;
  version: string;
  book: number;
  chapter: number;
  scrollRef: RefObject<HTMLDivElement | null>;
  /** Selected local verse numbers. */
  selected: ReadonlySet<number>;
  /** The chapter after this one (null at the end of the Bible). */
  next: Place | null;
  /** Goes to the next chapter without a new history entry. */
  goTo: (p: Place) => void;
  /** Screen-reader announcement (the reader's live region). */
  announce: (text: string) => void;
}

// ---- the action `read-aloud` (View menu, shortcut, one box) ------------------------------------

interface Handle {
  isActive(): boolean;
  run(): void;
}
const handles = new Set<Handle>();

/** Runs read aloud in the active reader; says why nothing happens otherwise. */
export function runReadAloud(): void {
  const h = [...handles].find((x) => x.isActive());
  if (h) h.run();
  else useUi.getState().showNotice({ text: translate(useSettings.getState().uiLang, 'speech.noReader') });
}

// ---------------------------------------------------------------------------------------------------

/** The first verse whose element reaches below the top edge of the scroll area. */
function firstVisibleVerse(root: HTMLElement | null, panelId: string): number | null {
  if (!root) return null;
  const top = root.getBoundingClientRect().top + 8;
  for (const el of root.querySelectorAll<HTMLElement>(`[id^="${CSS.escape(panelId)}-v"][data-verse]`)) {
    if (el.getBoundingClientRect().bottom > top) return Number(el.dataset.verse);
  }
  return null;
}

const placeOf = (version: string, p: Place) => `${version}|${p.book}|${p.chapter}`;

export function useReadAloud(input: ReadAloudInput): { button: ReactNode; bar: ReactNode } {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const voices = useLocalVoices();
  const prefs = useSpeech();
  const [state, setState] = useState<PlayState>('idle');
  const [verse, setVerse] = useState<number | null>(null);
  // Continuation: the place (`version|book|chapter`) whose chapter we wait for.
  const [pending, setPending] = useState<string | null>(null);
  const reasonId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);

  const speech = speechLang(input.lang);
  const langVoices = useMemo(() => (voices ? voicesFor(input.lang, voices) : []), [voices, input.lang]);
  const voice = voices ? pickVoice(input.lang, voices, prefs.voices[speech]) : null;
  const reason =
    voices != null && voices.length === 0
      ? t('speech.noVoices')
      : input.data == null
        ? t('speech.parallel')
        : voices != null && voice == null
          ? t('speech.noVoiceFor', { lang: languageName(input.lang ?? '?', uiLang) })
          : null;
  const active = state !== 'idle' || pending != null;

  const latest = useRef({ input, voice, reason, active, t });
  useLayoutEffect(() => {
    latest.current = { input, voice, reason, active, t };
  });

  const pendingRef = useRef<string | null>(null);
  const queueRef = useRef<SpeechQueue | null>(null);
  const setPendingBoth = (p: string | null) => {
    pendingRef.current = p;
    setPending(p);
  };
  // Stopped by another speaker (claimSpeech) or by this reader.
  const [owner] = useState<SpeechOwner>(() => ({
    stop: () => {
      pendingRef.current = null;
      setPending(null);
      queueRef.current?.stop();
    },
  }));
  const stop = () => {
    owner.stop();
    releaseSpeech(owner);
  };

  const items = (data: ChapterData) => chapterItems(data, { headings: useSpeech.getState().headings });

  /** End of a chapter (also an empty one): continue with the next chapter or stop. */
  const endOfChapter = () => {
    const { input: i } = latest.current;
    if (useSpeech.getState().continueChapters && i.next) {
      setPendingBoth(placeOf(i.version, i.next));
      i.goTo(i.next);
    } else stop();
  };
  const endRef = useRef(endOfChapter);
  useLayoutEffect(() => {
    endRef.current = endOfChapter;
  });

  const queue = (): SpeechQueue | null => {
    if (queueRef.current) return queueRef.current;
    const synth = webSynth();
    if (!synth) return null;
    queueRef.current = new SpeechQueue(
      synth,
      () => ({ voice: latest.current.voice, lang: speechLang(latest.current.input.lang), rate: useSpeech.getState().rate }),
      { onVerse: setVerse, onState: setState, onEnd: () => endRef.current() },
    );
    return queueRef.current;
  };

  const start = () => {
    const { data, panelId, scrollRef, selected } = latest.current.input;
    const q = queue();
    if (!q || !data || !latest.current.voice) return;
    claimSpeech(owner);
    const list = items(data);
    q.start(list, startIndex(list, selected, firstVisibleVerse(scrollRef.current, panelId)));
  };

  /** Header button, menu entry, shortcut: start, stop, or say why it cannot start. */
  const run = () => {
    const { active: on, reason: why } = latest.current;
    if (on) stop();
    else if (why) useUi.getState().showNotice({ text: why });
    else start();
  };
  const runRef = useRef(run);
  useLayoutEffect(() => {
    runRef.current = run;
  });
  useEffect(() => {
    const h: Handle = { isActive: () => latest.current.input.isActive(), run: () => runRef.current() };
    handles.add(h);
    return () => {
      handles.delete(h);
    };
  }, []);

  // Screen readers: start, stop and each continued chapter.
  const wasActive = useRef(false);
  useEffect(() => {
    if (active === wasActive.current) return;
    wasActive.current = active;
    input.announce(active ? t('speech.started') : t('speech.stopped'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  // Navigation: only the awaited next chapter keeps reading; anything else stops.
  const placeKey = `${placeOf(input.version, input)}|${input.data ? 'on' : 'off'}`;
  const lastPlace = useRef(placeKey);
  useEffect(() => {
    if (lastPlace.current === placeKey) return;
    lastPlace.current = placeKey;
    if (pendingRef.current == null || `${pendingRef.current}|on` !== placeKey) stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placeKey]);
  // The awaited chapter arrived: read it from the beginning (an empty one counts as read).
  useEffect(() => {
    const { data, version } = input;
    const target = pendingRef.current;
    if (target == null || !data || target !== placeOf(version, input) || data.version !== version) return;
    const first = data.verses[0];
    if (first && (first.book !== input.book || first.chapter !== input.chapter)) return;
    setPendingBoth(null);
    const list = items(data);
    const q = queue();
    if (!q || !latest.current.voice) stop();
    else if (list.every((it) => it.parts.length === 0)) endOfChapter();
    else {
      input.announce(t('speech.chapter', { n: input.chapter }));
      q.start(list, 0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input.data, pending]);
  // The next chapter did not come (load error, refused, …): give up.
  useEffect(() => {
    if (pending == null) return;
    const timer = setTimeout(() => {
      if (pendingRef.current != null) stop();
    }, CONTINUE_TIMEOUT_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending]);
  // The voice went away (voice list changed): stop.
  useEffect(() => {
    if (active && !voice && voices != null) stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voice]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => () => stop(), []);

  // Mark the verse being read; re-applied after every render (React resets the class names).
  useLayoutEffect(() => {
    const root = input.scrollRef.current;
    if (!root) return;
    for (const el of root.querySelectorAll('.is-speaking')) el.classList.remove('is-speaking');
    if (verse == null) return;
    for (const el of root.querySelectorAll(`[data-verse="${verse}"]`)) el.classList.add('is-speaking');
  });
  useEffect(() => {
    const root = input.scrollRef.current;
    if (!root || verse == null) return;
    const el = document.getElementById(`${input.panelId}-v${verse}`);
    if (!el) return;
    const box = root.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (r.top < box.top + 24 || r.bottom > box.bottom - 24) el.scrollIntoView({ block: 'center' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [verse]);

  if (voices == null || voices.length === 0) return { button: null, bar: null };

  const label = active ? t('speech.stopReading') : t('speech.readAloud');
  // The action `read-aloud` (View menu, shortcut) is registered with the menu actions.
  const keys = actionDef('read-aloud')?.keys;
  const blocked = !active && reason != null;
  const button = (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={`icon-btn rd-hist${active ? ' active' : ''}`}
        onClick={run}
        aria-disabled={blocked || undefined}
        aria-describedby={blocked ? reasonId : undefined}
        aria-label={label}
        title={blocked ? reason : `${label}${keys ? ` (${formatKeys(keys)})` : ''}`}
      >
        <Volume2 size={16} />
      </button>
      {blocked && (
        <span id={reasonId} className="sr-only">
          {reason}
        </span>
      )}
    </>
  );

  const q = () => queueRef.current;
  const stopFromBar = () => {
    stop();
    buttonRef.current?.focus();
  };
  const bar = active ? (
    <div className="sp-bar" role="group" aria-label={t('speech.bar')}>
      <button type="button" className="icon-btn" onClick={() => q()?.prev()} disabled={state === 'idle'} aria-label={t('speech.prevVerse')} title={t('speech.prevVerse')}>
        <SkipBack size={15} />
      </button>
      {state === 'paused' ? (
        <button type="button" className="icon-btn sp-main" onClick={() => q()?.resume()} aria-label={t('speech.play')} title={t('speech.play')}>
          <Play size={16} />
        </button>
      ) : (
        <button type="button" className="icon-btn sp-main" onClick={() => q()?.pause()} disabled={state === 'idle'} aria-label={t('speech.pause')} title={t('speech.pause')}>
          <Pause size={16} />
        </button>
      )}
      <button type="button" className="icon-btn" onClick={() => q()?.next()} disabled={state === 'idle'} aria-label={t('speech.nextVerse')} title={t('speech.nextVerse')}>
        <SkipForward size={15} />
      </button>
      <button type="button" className="icon-btn" onClick={stopFromBar} aria-label={t('speech.stop')} title={t('speech.stop')}>
        <Square size={13} />
      </button>
      <span className="sp-where">{verse != null ? t('speech.verse', { n: verse }) : '…'}</span>
      <span className="sp-spacer" />
      <select className="sp-rate" value={prefs.rate} aria-label={t('speech.rate')} title={t('speech.rate')} onChange={(e) => setRate(Number(e.target.value))}>
        {(RATES.includes(prefs.rate) ? RATES : [...RATES, prefs.rate].sort((a, b) => a - b)).map((r) => (
          <option key={r} value={r}>
            {`${r.toLocaleString(uiLang)}×`}
          </option>
        ))}
      </select>
      <select
        className="sp-voice"
        value={prefs.voices[speech] ?? ''}
        aria-label={t('speech.voice')}
        title={t('speech.voice')}
        onChange={(e) => setVoice(speech, e.target.value || null)}
      >
        <option value="">{`${t('speech.auto')}${voice ? ` (${voice.name})` : ''}`}</option>
        {langVoices.map((v) => (
          <option key={v.voiceURI} value={v.voiceURI}>
            {v.name}
          </option>
        ))}
      </select>
    </div>
  ) : null;
  return { button, bar };
}
