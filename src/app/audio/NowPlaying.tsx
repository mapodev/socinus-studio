/**
 * "Now playing" in the top bar (ADR 0011 point 1, plan 1.0.0 AB3): while a book is loaded, a compact
 * control with its cover, play/pause, the skips and the chapter; its popover holds the chapter
 * position, chapter steps, speed, the sleep timer, a bookmark, "open book" and stop. Playback runs
 * in Rust and does not depend on this control or any panel.
 *
 * Mounted once per workspace window (App's top bar): it also connects the window to the player (state,
 * position, the cross-window audio owner), claims audiobook drops and asks about the audiobooks the
 * Downloads watch found (AB5).
 */
import { useCallback, useEffect, useId, useRef, useState, type ChangeEvent, type CSSProperties, type RefObject } from 'react';
import { BookOpen, Bookmark, ChevronDown, Headphones, Minus, Moon, Pause, Play, Plus, RotateCcw, RotateCw, SkipBack, SkipForward, Square } from 'lucide-react';
import { actionDef, formatKeys } from '../actions';
import { Floating, insideAny } from '../floating';
import { useDialogFocus } from '../focusTrap';
import { useT } from '../i18n';
import { useSettings } from '../store';
import { useUi } from '../ui';
import { useUserDataChanged } from '../userData';
import { AUDIOBOOK_SLEEP_MINUTES, type AudiobookItem, type AudiobookPlayerState, type AudiobookSleep } from '../../ipc/api';
import { formatClock, formatRate, fraction, remainingAt } from './format';
import { startAudioDrops } from './imports';
import { libraryList, useCoverSrc } from './library';
import { addBookmarkHere, audioErrorText, connectAudio, openAudiobooks, player, RATE_PRESETS, useAudio, useAudioPrefs, useLivePosition } from './store';
import { startDownloadsWatch } from './watch';
import './nowPlaying.css';
import './texts';

export function NowPlaying() {
  useEffect(() => {
    const off = connectAudio();
    const offDrops = startAudioDrops();
    const offWatch = startDownloadsWatch();
    return () => {
      off();
      offDrops();
      offWatch();
    };
  }, []);
  const p = useAudio((s) => s.player);
  // A failure that stopped playback by itself (a file gone, the output lost) is said once, when it
  // happens: the state a new window (or a reload) finds was said already.
  const error = p?.id ? p.error : null;
  const errorKey = error ? `${p?.id}:${error}` : null;
  const known = p != null;
  const said = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (!known) return;
    const first = said.current === undefined;
    if (said.current === errorKey) return;
    said.current = errorKey;
    if (error && !first) useUi.getState().showNotice({ text: audioErrorText(`[audiobook:${error}]`), error: true });
    // `errorKey` names the book and the failure.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [errorKey, known]);
  if (!p?.id) return null;
  return <Pill p={p} />;
}

/** The library entry of the loaded book (cover, catalogue edition), re-read when the library changes. */
function useBookItem(id: string): AudiobookItem | null {
  const [book, setBook] = useState<AudiobookItem | null>(null);
  const [changes, setChanges] = useState(0);
  useUserDataChanged(['audiobooks'], () => setChanges((n) => n + 1));
  useEffect(() => {
    let alive = true;
    libraryList(changes > 0 ? 0 : 10_000)
      .then((list) => alive && setBook(list.find((b) => b.id === id) ?? null))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [id, changes]);
  return book?.id === id ? book : null;
}

/** " (⌃⌘P)": the shortcut of an action for a button's title, or nothing. */
const keysOf = (id: string) => {
  const k = actionDef(id)?.keys;
  return k ? ` (${formatKeys(k)})` : '';
};

const sameSleep = (a: AudiobookSleep, b: AudiobookSleep) =>
  a.kind === b.kind && (a.kind !== 'minutes' || (b.kind === 'minutes' && a.minutes === b.minutes));

function Pill({ p }: { p: AudiobookPlayerState }) {
  const t = useT();
  const textId = useId();
  const prefs = useAudioPrefs();
  const pos = useLivePosition(250);
  const book = useBookItem(p.id!);
  const cover = useCoverSrc(book);
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const playing = p.status === 'playing';
  const chapterLen = p.chapterEndMs - p.chapterStartMs;
  const progress = chapterLen > 0 ? fraction(pos - p.chapterStartMs, chapterLen) : fraction(pos, p.totalMs);
  const sleeping = p.sleep.kind !== 'off';
  const sleepLeft = useAudio.getState().clock?.sleepRemainingMs ?? p.sleepRemainingMs;
  const sub =
    p.status === 'finished'
      ? t('audio.np.finished')
      : [p.chapterTitle || null, t('audio.np.left', { time: formatClock(remainingAt(chapterLen > 0 ? p.chapterEndMs : p.totalMs, pos, p.rate)) })].filter(Boolean).join(' · ');

  return (
    <div ref={anchor} className={`np${playing ? ' is-playing' : ''}${open ? ' is-open' : ''}`} role="group" aria-label={t('audio.np.label')} style={{ '--np-progress': progress } as CSSProperties}>
      <button type="button" className="np-cover" onClick={() => openAudiobooks({ bookId: p.id })} aria-label={t('audio.np.openBook')} title={`${p.title ?? ''}${p.author ? ` – ${p.author}` : ''}`}>
        {cover ? <img src={cover} alt="" draggable={false} /> : <Headphones size={14} aria-hidden />}
        <span className="np-eq" aria-hidden>
          <i />
          <i />
          <i />
        </span>
      </button>
      <button type="button" className="np-btn np-skip" onClick={() => void player.skipBack()} aria-label={t('audio.np.back', { n: prefs.skipBackSec })} title={`${t('audio.np.back', { n: prefs.skipBackSec })}${keysOf('audiobook-skip-back')}`}>
        <RotateCcw size={15} aria-hidden />
        <span className="np-skip-n" aria-hidden>
          {prefs.skipBackSec}
        </span>
      </button>
      <button type="button" className="np-btn np-play" onClick={() => void player.toggle()} aria-label={t(playing ? 'audio.np.pause' : 'audio.np.play')} title={`${t(playing ? 'audio.np.pause' : 'audio.np.play')}${keysOf('audiobook-play-pause')}`}>
        <span className="np-icon-swap" data-state={playing ? 'pause' : 'play'} aria-hidden>
          <Play size={15} className="np-i-play" />
          <Pause size={15} className="np-i-pause" />
        </span>
      </button>
      <button type="button" className="np-btn np-skip" onClick={() => void player.skipForward()} aria-label={t('audio.np.forward', { n: prefs.skipForwardSec })} title={`${t('audio.np.forward', { n: prefs.skipForwardSec })}${keysOf('audiobook-skip-forward')}`}>
        <RotateCw size={15} aria-hidden />
        <span className="np-skip-n" aria-hidden>
          {prefs.skipForwardSec}
        </span>
      </button>
      <button type="button" className="np-meta" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="dialog" aria-label={t('audio.np.more')} aria-describedby={textId} title={t('audio.np.more')}>
        {/* The label names the button; the title and chapter it shows are its description. */}
        <span className="np-text" id={textId}>
          <span className="np-title">{p.title}</span>
          <span className="np-sub">{sub}</span>
        </span>
        {sleeping && (
          <span className="np-sleep" aria-hidden>
            <Moon size={11} />
            {p.sleep.kind === 'minutes' && sleepLeft != null ? Math.max(1, Math.ceil(sleepLeft / 60_000)) : null}
          </span>
        )}
        <ChevronDown size={14} className="np-chev" aria-hidden />
      </button>
      <span className="np-bar" aria-hidden />
      {open && <PlayerPopover p={p} pos={pos} cover={cover} anchor={anchor} onClose={close} sleepLeft={sleepLeft} />}
    </div>
  );
}

interface PopoverProps {
  p: AudiobookPlayerState;
  pos: number;
  cover: string | null;
  anchor: RefObject<HTMLDivElement | null>;
  sleepLeft: number | null;
  onClose: () => void;
}

function PlayerPopover({ p, pos, cover, anchor, sleepLeft, onClose }: PopoverProps) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const prefs = useAudioPrefs();
  const box = useRef<HTMLDivElement>(null);
  useDialogFocus(box, true, { onClose, modal: false });
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (!insideAny(e.target, box.current, anchor.current)) onClose();
    };
    window.addEventListener('pointerdown', down, true);
    return () => window.removeEventListener('pointerdown', down, true);
  }, [anchor, onClose]);
  const playing = p.status === 'playing';
  const chapterNo = p.chapterIndex != null ? p.chapterIndex + 1 : null;
  const sleepNote =
    p.sleep.kind === 'minutes' && sleepLeft != null
      ? t('audio.np.sleepLeft', { time: formatClock(sleepLeft) })
      : p.sleep.kind === 'chapter-end'
        ? t('audio.np.sleepAtChapter')
        : null;
  const sleepChoices: { option: AudiobookSleep; label: string }[] = [
    { option: { kind: 'off' }, label: t('audio.np.sleepOff') },
    ...AUDIOBOOK_SLEEP_MINUTES.map((n) => ({ option: { kind: 'minutes', minutes: n } as AudiobookSleep, label: t('audio.np.sleepMin', { n }) })),
    { option: { kind: 'chapter-end' }, label: t('audio.np.sleepChapter') },
  ];
  const after = (f: () => void) => () => {
    onClose();
    f();
  };

  return (
    <Floating anchor={anchor} side="bottom" align="end" gap={8} floatingRef={box} className="np-pop" role="dialog" aria-label={t('audio.np.more')}>
      <div className="np-pop-head">
        <div className="np-pop-cover">{cover ? <img src={cover} alt="" draggable={false} /> : <Headphones size={26} aria-hidden />}</div>
        <div className="np-pop-titles">
          <div className="np-pop-title">{p.title}</div>
          {p.author && <div className="np-pop-author">{p.author}</div>}
          <div className="np-pop-chapter">
            {chapterNo != null && p.chapters > 1 ? <span className="np-pop-count">{t('audio.np.chapterOf', { n: chapterNo, total: p.chapters })}</span> : null}
            {p.chapterTitle ? <span className="np-pop-ctitle">{p.chapterTitle}</span> : null}
          </div>
        </div>
      </div>
      <Scrubber p={p} pos={pos} />
      <div className="np-transport">
        <button type="button" className="np-tbtn" onClick={() => void player.chapterStep(false)} aria-label={t('audio.np.prevChapter')} title={`${t('audio.np.prevChapter')}${keysOf('audiobook-prev-chapter')}`}>
          <SkipBack size={17} aria-hidden />
        </button>
        <button type="button" className="np-tbtn np-tskip" onClick={() => void player.skipBack()} aria-label={t('audio.np.back', { n: prefs.skipBackSec })}>
          <RotateCcw size={19} aria-hidden />
          <span aria-hidden>{prefs.skipBackSec}</span>
        </button>
        <button type="button" className="np-tbtn np-tplay" onClick={() => void player.toggle()} aria-label={t(playing ? 'audio.np.pause' : 'audio.np.play')}>
          <span className="np-icon-swap" data-state={playing ? 'pause' : 'play'} aria-hidden>
            <Play size={22} className="np-i-play" />
            <Pause size={22} className="np-i-pause" />
          </span>
        </button>
        <button type="button" className="np-tbtn np-tskip" onClick={() => void player.skipForward()} aria-label={t('audio.np.forward', { n: prefs.skipForwardSec })}>
          <RotateCw size={19} aria-hidden />
          <span aria-hidden>{prefs.skipForwardSec}</span>
        </button>
        <button type="button" className="np-tbtn" onClick={() => void player.chapterStep(true)} aria-label={t('audio.np.nextChapter')} title={`${t('audio.np.nextChapter')}${keysOf('audiobook-next-chapter')}`}>
          <SkipForward size={17} aria-hidden />
        </button>
      </div>

      <section className="np-sec" aria-label={t('audio.np.speed')}>
        <div className="np-sec-head">
          <span className="np-sec-title">{t('audio.np.speed')}</span>
          <span className="np-stepper">
            <button type="button" onClick={() => void player.fineStep(-1)} aria-label={t('audio.np.slower')} disabled={p.rate <= 0.5}>
              <Minus size={13} aria-hidden />
            </button>
            <output className="np-rate" aria-live="polite">
              {formatRate(p.rate, lang)}
            </output>
            <button type="button" onClick={() => void player.fineStep(1)} aria-label={t('audio.np.faster')} disabled={p.rate >= 3}>
              <Plus size={13} aria-hidden />
            </button>
          </span>
        </div>
        <div className="np-chips">
          {RATE_PRESETS.map((r) => (
            <button key={r} type="button" className="np-chip" aria-pressed={Math.abs(p.rate - r) < 0.001} onClick={() => void player.rate(r)}>
              {formatRate(r, lang)}
            </button>
          ))}
        </div>
      </section>

      <section className="np-sec" aria-label={t('audio.np.sleep')}>
        <div className="np-sec-head">
          <span className="np-sec-title">
            <Moon size={13} aria-hidden /> {t('audio.np.sleep')}
          </span>
          {sleepNote && <span className="np-sec-note">{sleepNote}</span>}
        </div>
        <div className="np-chips">
          {sleepChoices.map((c) => (
            <button key={c.label} type="button" className="np-chip" aria-pressed={sameSleep(p.sleep, c.option)} onClick={() => void player.sleep(c.option)}>
              {c.label}
            </button>
          ))}
        </div>
      </section>

      <div className="np-foot">
        <button type="button" className="np-link" onClick={after(() => openAudiobooks({ bookId: p.id }))}>
          <BookOpen size={14} aria-hidden /> {t('audio.np.openBook')}
        </button>
        <button type="button" className="np-link" onClick={() => void addBookmarkHere()}>
          <Bookmark size={14} aria-hidden /> {t('audio.np.bookmark')}
        </button>
        <button type="button" className="np-link np-stop" onClick={after(() => void player.stop())} aria-label={t('audio.np.stop')} title={t('audio.np.stop')}>
          <Square size={12} aria-hidden />
        </button>
      </div>
    </Floating>
  );
}

/** Position in the chapter (the whole book without chapters): drag or arrow keys, then a seek. */
function Scrubber({ p, pos }: { p: AudiobookPlayerState; pos: number }) {
  const t = useT();
  const [drag, setDrag] = useState<number | null>(null);
  const timer = useRef<number | null>(null);
  /** A key or wheel step's seek waiting for the delay. */
  const pending = useRef<number | null>(null);
  const chaptered = p.chapterEndMs > p.chapterStartMs;
  const start = chaptered ? p.chapterStartMs : 0;
  const end = chaptered ? p.chapterEndMs : p.totalMs;
  const value = Math.round(drag ?? Math.min(end, Math.max(start, pos)));
  useEffect(() => () => {
    if (timer.current != null) window.clearTimeout(timer.current);
    // Closed within the delay (Escape right after the arrow keys): the seek still happens.
    if (pending.current != null) void player.seek(pending.current);
  }, []);
  const send = (v: number) => {
    if (timer.current != null) window.clearTimeout(timer.current);
    timer.current = null;
    pending.current = null;
    void player.seek(v).finally(() => setDrag(null));
  };
  const onChange = (e: ChangeEvent<HTMLInputElement>) => {
    const v = Number(e.target.value);
    setDrag(v);
    pending.current = v;
    if (timer.current != null) window.clearTimeout(timer.current);
    // Keys and wheel: one seek after the last step.
    timer.current = window.setTimeout(() => send(v), 350);
  };
  const fill = end > start ? ((value - start) / (end - start)) * 100 : 0;
  return (
    <div className="np-scrub">
      <input
        type="range"
        min={start}
        max={Math.max(end, start + 1)}
        step={1000}
        value={value}
        onChange={onChange}
        onPointerUp={() => drag != null && send(drag)}
        aria-label={t('audio.np.position')}
        aria-valuetext={formatClock(value - start)}
        style={{ '--fill': `${fill}%` } as CSSProperties}
      />
      <div className="np-times" aria-hidden>
        <span>{formatClock(value - start)}</span>
        <span>−{formatClock(remainingAt(end, value, p.rate))}</span>
      </div>
    </div>
  );
}
