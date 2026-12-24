/**
 * Read aloud in the reader (V030 F3): the header button and the mini player bar. Speaks the chapter
 * on screen from the selected or first visible verse, marks the current verse (`.is-speaking`) and
 * keeps it in view; continues with the next chapter (option) and stops when the user navigates
 * away, switches edition, switches to the parallel view or closes the panel. Offline OS voices
 * only (`app/speech/engine`). In a split view it reads the primary pane (ADR 0012).
 *
 * Word highlighting (AB8): where the voice reports words, the word being spoken is painted in the
 * read, continuous and interlinear views (`app/speech/wordHighlight`), imperatively and without a
 * React render per word; the verse marking steps back to a wash meanwhile and stays the fallback for
 * voices without word boundaries, for headings and where the setting is off.
 *
 * Protected editions (`ChapterData.protected`): every start is charged to the export rule first
 * (`api.speechCharge`, same limits as copying) and only the granted verses are spoken; a refusal
 * shows the guard message and nothing is spoken. Reading never continues on its own: it stops after
 * the granted verses (starting again goes on from the next verse) and at the end of the chapter.
 */
import '../../app/speech/speech.css';
import { useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Pause, Play, SkipBack, SkipForward, Square, Volume2 } from 'lucide-react';
import type { ChapterData } from '../../ipc/reader';
import { translate, useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { useUi } from '../../app/ui';
import { actionDef, formatKeys } from '../../app/actions';
import { claimSpeech, languageName, pickVoice, releaseSpeech, speechLang, useLocalVoices, voicesFor, webSynth, type SpeechOwner } from '../../app/speech/engine';
import { SpeechQueue, chapterItems, startIndex, type PlayState } from '../../app/speech/queue';
import { RATES, setRate, setVoice, useSpeech } from '../../app/speech/store';
import { paintSpeechWord, type SpokenWord } from '../../app/speech/wordHighlight';
import { textRange } from '../../app/textRanges';
import { errorText } from '../../app/userData';
import { api } from '../../ipc/api';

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

/**
 * The elements of a verse of the chapter the reader shows: its first piece carries the id, the other
 * pieces (paragraphs, poetry lines) share its `data-verse` in the same page. Neighbouring chapters of
 * the continuous scroll are pages of their own with the same verse numbers, and are left out.
 */
export function verseElements(panelId: string, verse: number): HTMLElement[] {
  const first = document.getElementById(`${panelId}-v${verse}`);
  if (!first) return [];
  const page = first.closest('article');
  return page ? [...page.querySelectorAll<HTMLElement>(`[data-verse="${verse}"]`)] : [first];
}

const smooth = (): ScrollBehavior => (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');

/** Whether reading `data` aloud must be charged to the export rule. */
export const isGuarded = (data: ChapterData): boolean => data.protected;

/** Whether `data` is the chapter of the place the reader shows (same edition, book and chapter). */
export function showsPlace(data: ChapterData, at: { version: string } & Place): boolean {
  const first = data.verses[0];
  return data.version === at.version && (!first || (first.book === at.book && first.chapter === at.chapter));
}

export function useReadAloud(input: ReadAloudInput): { button: ReactNode; bar: ReactNode; active: boolean } {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const voices = useLocalVoices();
  const prefVoices = useSpeech((s) => s.voices);
  const rate = useSpeech((s) => s.rate);
  // Word highlighting on or off: the render that follows paints or clears the word.
  useSpeech((s) => s.highlightWords);
  const [state, setState] = useState<PlayState>('idle');
  const [verse, setVerse] = useState<number | null>(null);
  // Continuation: the place (`version|book|chapter`) whose chapter we wait for.
  const [pending, setPending] = useState<string | null>(null);
  const reasonId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);

  const speech = speechLang(input.lang);
  const langVoices = useMemo(() => (voices ? voicesFor(input.lang, voices) : []), [voices, input.lang]);
  const voice = voices ? pickVoice(input.lang, voices, prefVoices[speech]) : null;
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
  // Protected editions: a charge is running (its result may still be dropped), and where reading
  // goes on after granted verses that did not reach the end of the chapter.
  const chargeRef = useRef(0);
  const charging = useRef(false);
  const goOnRef = useRef<{ place: string; verse: number } | null>(null);
  const partRef = useRef<{ place: string; next: number } | null>(null);
  const setPendingBoth = (p: string | null) => {
    pendingRef.current = p;
    setPending(p);
  };
  // Stopped by another speaker (claimSpeech) or by this reader.
  const [owner] = useState<SpeechOwner>(() => ({
    stop: () => {
      chargeRef.current += 1;
      charging.current = false;
      pendingRef.current = null;
      setPending(null);
      queueRef.current?.stop();
    },
  }));
  const stop = useCallback(() => {
    owner.stop();
    releaseSpeech(owner);
  }, [owner]);

  const items = (data: ChapterData) => chapterItems(data, { headings: useSpeech.getState().headings });

  // The word being spoken (AB8): painted on each word event and again after every render.
  const wordRef = useRef<SpokenWord | null>(null);
  /** Whether the last painted word was in view (a word leaving the view below is followed). */
  const wordSeen = useRef(false);
  /** The verse elements that carry `.sp-word` (the verse steps back while its word is marked). */
  const wordEls = useRef<HTMLElement[]>([]);
  /**
   * The word painted last: re-applied after a render without a new text walk while its text nodes
   * stay and still hold the same text (`text`, as painted), and not measured again.
   */
  const lastWord = useRef<{ key: string; range: Range; text: string } | null>(null);
  const paintWord = (follow: boolean): boolean => {
    const { input: i } = latest.current;
    const w = useSpeech.getState().highlightWords ? wordRef.current : null;
    const key = w ? `${i.panelId}|${w.verse}|${w.from}|${w.to}` : '';
    const kept = lastWord.current;
    // React updates text nodes in place (Hebrew vowels or accents toggled while reading): the kept
    // range then spans other text, so it is kept only while it reads as painted (QA2 #13).
    const same =
      !follow && w != null && kept != null && kept.key === key && kept.range.startContainer.isConnected && kept.range.endContainer.isConnected && kept.range.toString() === kept.text;
    const els = w ? verseElements(i.panelId, w.verse) : [];
    let range: Range | null = same ? kept.range : null;
    if (!same && w) {
      const source = i.data?.verses.find((v) => v.verse === w.verse)?.text;
      range = source != null ? textRange(els, source, w.from, w.to) : null;
    }
    lastWord.current = w && range ? { key, range, text: same && kept ? kept.text : range.toString() } : null;
    const painted = paintSpeechWord(owner, range);
    for (const el of wordEls.current) if (!painted || !els.includes(el)) el.classList.remove('sp-word');
    wordEls.current = painted ? els : [];
    for (const el of wordEls.current) el.classList.add('sp-word');
    // The same word as before (a render while it is spoken): it was measured when it came.
    if (same) return painted;
    const root = i.scrollRef.current;
    if (!painted || !range || !root || typeof range.getBoundingClientRect !== 'function') {
      wordSeen.current = false;
      return painted;
    }
    const box = root.getBoundingClientRect();
    const r = range.getBoundingClientRect();
    const seen = r.bottom > box.top && r.top < box.bottom - 24;
    if (follow && !seen && wordSeen.current && r.top >= box.bottom - 24) {
      // Reading runs past the bottom (a long verse): bring the line up to a third of the view.
      root.scrollTo({ top: root.scrollTop + r.top - box.top - box.height / 3, behavior: smooth() });
      wordSeen.current = true;
    } else wordSeen.current = seen;
    return painted;
  };
  const onWord = (w: SpokenWord | null) => {
    wordRef.current = w;
    paintWord(true);
  };

  /** End of a chapter (also an empty one): continue with the next chapter or stop. */
  const endOfChapter = () => {
    const { input: i, t: tr } = latest.current;
    if (i.data && isGuarded(i.data)) {
      // Protected: never on to the next chapter, and past the granted verses only by a new start.
      const part = partRef.current;
      partRef.current = null;
      goOnRef.current = part ? { place: part.place, verse: part.next } : null;
      stop();
      useUi.getState().showNotice({ text: part ? tr('speech.protectedPart', { n: part.next }) : tr('speech.protectedEnd') });
      return;
    }
    if (useSpeech.getState().continueChapters && i.next) {
      setPendingBoth(placeOf(i.version, i.next));
      i.goTo(i.next);
    } else stop();
  };
  const endRef = useRef(endOfChapter);
  const wordEvent = useRef(onWord);
  useLayoutEffect(() => {
    endRef.current = endOfChapter;
    wordEvent.current = onWord;
  });

  const queue = (): SpeechQueue | null => {
    if (queueRef.current) return queueRef.current;
    const synth = webSynth();
    if (!synth) return null;
    queueRef.current = new SpeechQueue(
      synth,
      () => ({ voice: latest.current.voice, lang: speechLang(latest.current.input.lang), rate: useSpeech.getState().rate }),
      { onVerse: setVerse, onState: setState, onEnd: () => endRef.current(), onWord: (w) => wordEvent.current(w) },
    );
    return queueRef.current;
  };

  const start = () => {
    const { input, t: tr } = latest.current;
    const { data, panelId, scrollRef, selected, version, book, chapter } = input;
    const q = queue();
    if (!q || !data || !latest.current.voice || charging.current) return;
    // The reader keeps the old chapter on screen while the next one loads (or fails to): never speak
    // a chapter other than the place the reader shows, and charge exactly the chapter spoken.
    if (!showsPlace(data, input)) {
      useUi.getState().showNotice({ text: tr('speech.notReady') });
      return;
    }
    const list = items(data);
    const here = placeOf(version, { book, chapter });
    const goOn = goOnRef.current?.place === here ? goOnRef.current.verse : null;
    goOnRef.current = null;
    partRef.current = null;
    const index = startIndex(list, selected, goOn ?? firstVisibleVerse(scrollRef.current, panelId));
    if (!isGuarded(data)) {
      claimSpeech(owner);
      q.start(list, index);
      return;
    }
    const from = list[index]?.verse;
    if (from == null) return;
    const ticket = ++chargeRef.current;
    charging.current = true;
    api
      .speechCharge(data.version, book, chapter, from)
      .then((grant) => {
        if (ticket !== chargeRef.current) return;
        charging.current = false;
        const now = latest.current.input;
        if (now.data !== data || placeOf(now.version, now) !== here || !showsPlace(data, now)) return;
        const allowed = new Set(grant.verses);
        const part = list.filter((it) => allowed.has(it.verse));
        if (part.length === 0) {
          useUi.getState().showNotice({ text: latest.current.t('speech.nothingGranted') });
          return;
        }
        const last = part[part.length - 1]!.verse;
        const next = grant.truncated ? list.find((it) => it.verse > last)?.verse : undefined;
        claimSpeech(owner);
        partRef.current = next != null ? { place: here, next } : null;
        q.start(part, 0);
      })
      .catch((e: unknown) => {
        if (ticket !== chargeRef.current) return;
        charging.current = false;
        useUi.getState().showNotice({ text: errorText(e, latest.current.t) });
      });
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
  const announceActive = useEffectEvent((on: boolean) => input.announce(on ? t('speech.started') : t('speech.stopped')));
  useEffect(() => {
    if (active === wasActive.current) return;
    wasActive.current = active;
    announceActive(active);
  }, [active]);

  // Navigation: only the awaited next chapter keeps reading; anything else stops.
  const placeKey = `${placeOf(input.version, input)}|${input.data ? 'on' : 'off'}`;
  const lastPlace = useRef(placeKey);
  useEffect(() => {
    if (lastPlace.current === placeKey) return;
    lastPlace.current = placeKey;
    if (pendingRef.current == null || `${pendingRef.current}|on` !== placeKey) stop();
  }, [placeKey, stop]);
  // The awaited chapter arrived: read it from the beginning (an empty one counts as read).
  const onChapterArrived = useEffectEvent(() => {
    const { data, version } = input;
    const target = pendingRef.current;
    if (target == null || !data || target !== placeOf(version, input) || data.version !== version) return;
    const first = data.verses[0];
    if (first && (first.book !== input.book || first.chapter !== input.chapter)) return;
    setPendingBoth(null);
    const list = items(data);
    const q = queue();
    // A protected chapter is never read on its own (it would bypass the export rule).
    if (!q || !latest.current.voice || isGuarded(data)) stop();
    else if (list.every((it) => it.parts.length === 0)) endOfChapter();
    else {
      input.announce(t('speech.chapter', { n: input.chapter }));
      q.start(list, 0);
    }
  });
  useEffect(() => onChapterArrived(), [input.data, pending]);
  // The next chapter did not come (load error, refused, …): give up.
  useEffect(() => {
    if (pending == null) return;
    const timer = setTimeout(() => {
      if (pendingRef.current != null) stop();
    }, CONTINUE_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [pending, stop]);
  // The voice went away (voice list changed): stop.
  useEffect(() => {
    if (active && !voice && voices != null) stop();
  }, [active, voice, voices, stop]);
  useEffect(() => () => stop(), [stop]);

  // Mark the verse being read and the word being spoken; re-applied after every render (React
  // resets the class names and may replace text nodes) and so also when the setting changes.
  useLayoutEffect(() => {
    const root = input.scrollRef.current;
    if (!root) return;
    for (const el of root.querySelectorAll('.is-speaking, .sp-word')) el.classList.remove('is-speaking', 'sp-word');
    if (verse != null) for (const el of verseElements(input.panelId, verse)) el.classList.add('is-speaking');
    paintWord(false);
  });
  useEffect(() => {
    const root = input.scrollRef.current;
    if (!root || verse == null) return;
    const el = document.getElementById(`${input.panelId}-v${verse}`);
    if (!el) return;
    const box = root.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (r.top < box.top + 24 || r.bottom > box.bottom - 24) el.scrollIntoView({ block: 'center' });
  }, [verse, input.scrollRef, input.panelId]);

  if (voices == null || voices.length === 0) return { button: null, bar: null, active };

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
      <select className="sp-rate" value={rate} aria-label={t('speech.rate')} title={t('speech.rate')} onChange={(e) => setRate(Number(e.target.value))}>
        {(RATES.includes(rate) ? RATES : [...RATES, rate].sort((a, b) => a - b)).map((r) => (
          <option key={r} value={r}>
            {`${r.toLocaleString(uiLang)}×`}
          </option>
        ))}
      </select>
      <select
        className="sp-voice"
        value={prefVoices[speech] ?? ''}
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
  return { button, bar, active };
}
