// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { REPORT_HINT_KEY, hintDone, logPanelOpened, markHintDone, shouldShowHint, startIsReason, useReportHint } from './hintState';

const base = { done: false, pending: true, focusMode: false, presenting: false, windowFocused: true, logOpen: false, muted: false };

beforeEach(() => localStorage.clear());

describe('report hint', () => {
  it('shows only with a reason, outside focus mode and presentations, in the focused window', () => {
    expect(shouldShowHint(base)).toBe(true);
    expect(shouldShowHint({ ...base, pending: false })).toBe(false);
    expect(shouldShowHint({ ...base, done: true })).toBe(false);
    expect(shouldShowHint({ ...base, focusMode: true })).toBe(false);
    expect(shouldShowHint({ ...base, presenting: true })).toBe(false);
    expect(shouldShowHint({ ...base, windowFocused: false })).toBe(false);
    expect(shouldShowHint({ ...base, logOpen: true })).toBe(false);
    expect(shouldShowHint({ ...base, muted: true })).toBe(false);
  });

  it('is shown once per installation (its own one-way key, not the settings)', () => {
    expect(hintDone()).toBe(false);
    markHintDone();
    expect(localStorage.getItem(REPORT_HINT_KEY)).toBe('1');
    expect(hintDone()).toBe(true);
    // Settings written by another window do not touch the flag.
    localStorage.setItem('sozzini.settings', JSON.stringify({ state: { hintsDismissed: false }, version: 0 }));
    expect(hintDone()).toBe(true);
  });

  it('the start alone is a reason only for an updated installation whose first steps are done', () => {
    expect(startIsReason(true, true)).toBe(true);
    expect(startIsReason(true, false)).toBe(false);
    expect(startIsReason(false, true)).toBe(false);
  });

  it('counts open Log panels', () => {
    const a = logPanelOpened();
    const b = logPanelOpened();
    expect(useReportHint.getState().logPanels).toBe(2);
    a();
    b();
    b();
    expect(useReportHint.getState().logPanels).toBe(0);
  });
});
