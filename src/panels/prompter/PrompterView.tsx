/**
 * The teleprompter picture (FEATURES A5), shared by the panel and the second-screen window: the
 * cue blocks in large type on the black scheme, a reading line, auto-scroll at the chosen speed,
 * optional mirroring, the current cue highlighted and a time line with elapsed against planned time
 * (gently warm near the end, muted red over it). Keys are handled by the owner of the view.
 */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { themeVariables } from '../../theme/theme';
import { clock as fmt } from '../sermon/timing';
import type { LiveLine } from '../../live/content/from/ids';
import { READING_LINE, cueAt, elapsedS, runS, scrollStep, timeStatus, type PrompterBlock, type PrompterSettings, type RunClock } from './model';

export type Translate = (key: string, vars?: Record<string, string | number>) => string;

export interface PrompterViewProps {
  blocks: readonly PrompterBlock[];
  current: number;
  /** Bumped when the current cue should come to the reading line. */
  jump: number;
  playing: boolean;
  settings: PrompterSettings;
  clock: RunClock;
  /** The Live Studio's on air and next, with a red dot while live (S8); null or missing: no line. */
  live?: LiveLine | null;
  t: Translate;
  /** The reading line entered another cue (scrolling). */
  onCue?: (index: number) => void;
  /** Auto-scroll reached the end. */
  onEnd?: () => void;
  className?: string;
}

const BLACK = themeVariables('black') as CSSProperties;

export function PrompterView({ blocks, current, jump, playing, settings, clock, live, t, onCue, onEnd, className }: PrompterViewProps) {
  const stage = useRef<HTMLDivElement>(null);
  const offset = useRef(0);
  const blockEls = useRef<(HTMLElement | null)[]>([]);
  const currentRef = useRef(current);
  currentRef.current = current;
  const onCueRef = useRef(onCue);
  onCueRef.current = onCue;
  const onEndRef = useRef(onEnd);
  onEndRef.current = onEnd;
  const [now, setNow] = useState(() => Date.now());

  // The run clock ticks while a cue runs.
  useEffect(() => {
    if (clock.since == null) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [clock.since]);

  // Bring the current cue to the reading line.
  useLayoutEffect(() => {
    const el = stage.current;
    const block = blockEls.current[currentRef.current];
    if (!el || !block) return;
    const target = Math.max(0, block.offsetTop - el.clientHeight * READING_LINE + 2);
    offset.current = target;
    el.scrollTop = target;
  }, [jump, blocks.length]);

  // Auto-scroll.
  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let raf = requestAnimationFrame(function frame(ts) {
      const el = stage.current;
      if (!el) return;
      const max = Math.max(0, el.scrollHeight - el.clientHeight);
      offset.current = scrollStep(offset.current, settings, ts - last, max);
      last = ts;
      el.scrollTop = offset.current;
      if (offset.current >= max) {
        onEndRef.current?.();
        return;
      }
      raf = requestAnimationFrame(frame);
    });
    return () => cancelAnimationFrame(raf);
  }, [playing, settings]);

  const onScroll = () => {
    const el = stage.current;
    if (!el) return;
    // a wheel or scroll bar moved it: auto-scroll goes on from there
    if (Math.abs(el.scrollTop - offset.current) > 2) offset.current = el.scrollTop;
    const tops = blockEls.current.slice(0, blocks.length).map((b) => b?.offsetTop ?? 0);
    const i = cueAt(tops, el.scrollTop + el.clientHeight * READING_LINE);
    if (i !== currentRef.current) onCueRef.current?.(i);
  };

  const block = blocks[current];
  const spent = block ? elapsedS(clock, block.cueId, now) : 0;
  const status = block ? timeStatus(spent, block.plannedS) : 'none';
  const running = clock.startedAt != null;

  return (
    <div className={`prompter${settings.mirror ? ' mirrored' : ''}${className ? ` ${className}` : ''}`} style={BLACK}>
      <div className="prompter-hud" aria-live="off">
        <span className="prompter-hud-cue">
          {block ? (
            <>
              <span className="prompter-cue-kind">{t(`runsheet.kind.${block.kind}`)}</span> {block.title}
            </>
          ) : null}
        </span>
        {block && running && (
          <span className={`prompter-hud-time status-${status}`} data-status={status}>
            {status === 'over' ? t('prompter.over', { t: fmt(spent - block.plannedS) }) : t('prompter.elapsed', { e: fmt(spent), p: fmt(block.plannedS) })}
          </span>
        )}
        {running && <span className="prompter-hud-total">{t('prompter.runTime', { t: fmt(runS(clock, now)) })}</span>}
        <span className="prompter-hud-speed">
          {playing ? '▶' : '❚❚'} {t('prompter.speed', { n: settings.speed })}
        </span>
      </div>
      {live && (
        <div className="prompter-live" aria-live="off">
          {live.live && <span className="prompter-live-dot" role="img" aria-label={t('prompter.liveNow')} />}
          <span className="prompter-live-item">
            <span className="prompter-live-key">{t('prompter.liveOnAir')}</span> {live.onAir || '–'}
          </span>
          <span className="prompter-live-item">
            <span className="prompter-live-key">{t('prompter.liveNext')}</span> {live.next || '–'}
          </span>
        </div>
      )}
      <div className="prompter-stage" ref={stage} onScroll={onScroll} role="document" aria-label={t('prompter.stage')}>
        <div className="prompter-line" aria-hidden style={{ top: `${READING_LINE * 100}%` }} />
        <div className="prompter-text" style={{ fontSize: `${settings.fontPx}px` }}>
          {blocks.map((b, i) => (
            <section
              key={b.cueId}
              ref={(el) => {
                blockEls.current[i] = el;
              }}
              className={`prompter-block kind-${b.kind}${i === current ? ' current' : ''}${b.main ? ' main' : ''}`}
              data-cue={b.cueId}
            >
              <h2 className="prompter-cue">
                <span className="prompter-cue-kind">{t(`runsheet.kind.${b.kind}`)}</span>
                <span className="prompter-cue-title">{b.title}</span>
                {b.plannedS > 0 && <span className="prompter-cue-time">{fmt(b.plannedS)}</span>}
              </h2>
              {b.paragraphs.map((p, k) =>
                p.kind === 'verse' ? (
                  <p key={k} className="prompter-p verse">
                    <span className="prompter-ref">{p.ref}</span> {p.text}
                  </p>
                ) : (
                  <p key={k} className={`prompter-p ${p.kind}`}>
                    {p.text}
                  </p>
                ),
              )}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
