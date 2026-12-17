/**
 * Automatic reading marks (FEATURES A2): a chapter (or work section) counts as read once it was on
 * screen for the set time — counted only while the window is visible — and its end was scrolled
 * into view at some point. One mark per visit: leaving and coming back starts anew (Rust adds at
 * most one automatic reading per chapter in 12 hours anyway).
 */
import { useEffect, useRef } from 'react';

export interface TrackState {
  /** Seconds counted for the current visit. */
  elapsed: number;
  /** The end was in view. */
  reachedEnd: boolean;
  /** Already marked during this visit. */
  done: boolean;
}

export const TRACK_START: TrackState = { elapsed: 0, reachedEnd: false, done: false };

/** One second of a visit: the new state and whether to mark now. Pure. */
export function trackTick(s: TrackState, input: { visible: boolean; atEnd: boolean; seconds: number }): { state: TrackState; fire: boolean } {
  if (s.done) return { state: s, fire: false };
  const elapsed = input.visible ? s.elapsed + 1 : s.elapsed;
  const reachedEnd = s.reachedEnd || (input.visible && input.atEnd);
  const fire = elapsed >= input.seconds && reachedEnd;
  return { state: { elapsed, reachedEnd, done: fire }, fire };
}

/** Whether the last row matching `selector` ends inside the scroller's view (or nothing scrolls). */
export function endInView(scroller: HTMLElement | null, last: HTMLElement | null): boolean {
  if (!scroller || !last) return false;
  const box = scroller.getBoundingClientRect();
  if (box.height === 0) return false;
  return last.getBoundingClientRect().bottom <= box.bottom + 4;
}

/** The last verse row of a chapter in a Bible reader (rows carry `data-canon`). */
export function lastVerseRow(scroller: HTMLElement | null, book: number, chapter: number): HTMLElement | null {
  if (!scroller) return null;
  const key = book * 1000 + chapter;
  let last: HTMLElement | null = null;
  for (const el of scroller.querySelectorAll<HTMLElement>('[data-canon]')) {
    if (Math.floor(Number(el.dataset.canon) / 1000) === key) last = el;
  }
  return last;
}

export interface ReadTrackerOptions {
  /** What is read now; `null` = nothing (hidden panel, loading, outside the app). */
  visitKey: string | null;
  enabled: boolean;
  seconds: number;
  atEnd: () => boolean;
  onRead: () => void;
}

export function useReadTracker({ visitKey, enabled, seconds, atEnd, onRead }: ReadTrackerOptions): void {
  const calls = useRef({ atEnd, onRead, seconds });
  calls.current = { atEnd, onRead, seconds };
  useEffect(() => {
    if (!enabled || visitKey === null) return;
    let state = TRACK_START;
    const timer = window.setInterval(() => {
      const visible = typeof document === 'undefined' || document.visibilityState !== 'hidden';
      const r = trackTick(state, { visible, atEnd: visible && calls.current.atEnd(), seconds: calls.current.seconds });
      state = r.state;
      if (r.fire) {
        calls.current.onRead();
        window.clearInterval(timer);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [visitKey, enabled]);
}
