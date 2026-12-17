// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clampSeconds, MAX_SECONDS, MIN_SECONDS, READ_SETTINGS_KEY, useReadSettings } from './settings';
import { endInView, lastVerseRow, TRACK_START, trackTick, useReadTracker, type ReadTrackerOptions } from './useReadTracker';

describe('trackTick', () => {
  it('marks once the time has passed and the end was in view', () => {
    let s = TRACK_START;
    const fires: number[] = [];
    for (let i = 1; i <= 5; i += 1) {
      const r = trackTick(s, { visible: true, atEnd: i === 2, seconds: 4 });
      s = r.state;
      if (r.fire) fires.push(i);
    }
    expect(fires).toEqual([4]);
    expect(s.done).toBe(true);
  });

  it('never marks without reaching the end, and a hidden window does not count time', () => {
    let s = TRACK_START;
    for (let i = 0; i < 10; i += 1) s = trackTick(s, { visible: true, atEnd: false, seconds: 3 }).state;
    expect(s.done).toBe(false);
    let h = TRACK_START;
    for (let i = 0; i < 10; i += 1) h = trackTick(h, { visible: false, atEnd: true, seconds: 3 }).state;
    expect(h).toEqual({ elapsed: 0, reachedEnd: false, done: false });
  });
});

describe('end in view', () => {
  const rect = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 100, width: 100, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
  it('compares the last verse row of the chapter with the scroller', () => {
    const scroller = document.createElement('div');
    scroller.innerHTML = '<p data-canon="43003035"></p><p data-canon="43003036"></p><p data-canon="43004001"></p>';
    scroller.getBoundingClientRect = () => rect(0, 400);
    const last = lastVerseRow(scroller, 43, 3);
    expect(last?.dataset.canon).toBe('43003036');
    last!.getBoundingClientRect = () => rect(380, 398);
    expect(endInView(scroller, last)).toBe(true);
    last!.getBoundingClientRect = () => rect(500, 520);
    expect(endInView(scroller, last)).toBe(false);
    expect(lastVerseRow(scroller, 1, 1)).toBeNull();
    expect(endInView(scroller, null)).toBe(false);
    expect(endInView(null, last)).toBe(false);
  });
});

function Probe(p: ReadTrackerOptions) {
  useReadTracker(p);
  return null;
}

describe('useReadTracker', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('marks a visit once after the set seconds, and anew after a change of chapter', () => {
    const onRead = vi.fn();
    const opts = { enabled: true, seconds: 3, atEnd: () => true, onRead };
    const { rerender } = render(<Probe visitKey="KJV|43|3" {...opts} />);
    act(() => void vi.advanceTimersByTime(2_000));
    expect(onRead).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(5_000));
    expect(onRead).toHaveBeenCalledTimes(1);
    rerender(<Probe visitKey="KJV|43|4" {...opts} />);
    act(() => void vi.advanceTimersByTime(3_000));
    expect(onRead).toHaveBeenCalledTimes(2);
  });

  it('does nothing when switched off or without a visit', () => {
    const onRead = vi.fn();
    const { rerender } = render(<Probe visitKey="KJV|1|1" enabled={false} seconds={1} atEnd={() => true} onRead={onRead} />);
    act(() => void vi.advanceTimersByTime(5_000));
    rerender(<Probe visitKey={null} enabled seconds={1} atEnd={() => true} onRead={onRead} />);
    act(() => void vi.advanceTimersByTime(5_000));
    expect(onRead).not.toHaveBeenCalled();
  });
});

describe('settings', () => {
  it('clamps the seconds and persists under its own key', () => {
    expect(clampSeconds(1)).toBe(MIN_SECONDS);
    expect(clampSeconds(10_000)).toBe(MAX_SECONDS);
    expect(clampSeconds(Number.NaN)).toBe(60);
    useReadSettings.getState().setSeconds(42.4);
    useReadSettings.getState().setAuto(false);
    expect(useReadSettings.getState()).toMatchObject({ seconds: 42, auto: false });
    expect(JSON.parse(localStorage.getItem(READ_SETTINGS_KEY) ?? '{}').state).toEqual({ auto: false, seconds: 42 });
    useReadSettings.getState().setAuto(true);
  });
});
