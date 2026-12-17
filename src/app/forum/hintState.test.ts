// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

Object.assign(window, { __TAURI_INTERNALS__: {} });

const {
  FEW_DAYS_MS, FORUM_AFTER_START_MS, FORUM_CARD_KEY, FORUM_HINT_KEY, FORUM_SINCE_KEY,
  dismissForumCard, forumHintDone, forumHintDue, forumSince, markForumHintDone, shouldShowForumHint, startForumHint, useForumCard, useForumHint,
} = await import('./hintState');
const { useSettings } = await import('../store');

const NOW = 1_800_000_000_000;
const base = { done: false, pending: true, focusMode: false, presenting: false, windowFocused: true, reportHint: false, muted: false };

beforeEach(() => {
  localStorage.clear();
  useForumHint.setState({ pending: false });
  useSettings.setState({ hintsDismissed: true });
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe('forum hint: when', () => {
  it('comes on the first start after an update (first steps done), not on a first start', () => {
    expect(forumHintDue({ now: NOW, since: null, existingInstall: true, firstStepsDismissed: true })).toBe(true);
    expect(forumHintDue({ now: NOW, since: null, existingInstall: true, firstStepsDismissed: false })).toBe(false);
    expect(forumHintDue({ now: NOW, since: null, existingInstall: false, firstStepsDismissed: true })).toBe(false);
  });

  it('comes for a new installation only after a few days of use', () => {
    const c = { existingInstall: true, firstStepsDismissed: false };
    expect(forumHintDue({ ...c, now: NOW + FEW_DAYS_MS - 1, since: NOW })).toBe(false);
    expect(forumHintDue({ ...c, now: NOW + FEW_DAYS_MS, since: NOW })).toBe(true);
  });

  it('records the first start once', () => {
    expect(forumSince(NOW)).toBeNull();
    expect(localStorage.getItem(FORUM_SINCE_KEY)).toBe(String(NOW));
    expect(forumSince(NOW + 5)).toBe(NOW);
    localStorage.setItem(FORUM_SINCE_KEY, 'garbage');
    expect(forumSince(NOW + 7)).toBeNull();
    expect(forumSince(NOW + 9)).toBe(NOW + 7);
  });

  it('shows only in the focused window, outside focus mode, presentations, screenshots and a report-hint session', () => {
    expect(shouldShowForumHint(base)).toBe(true);
    expect(shouldShowForumHint({ ...base, done: true })).toBe(false);
    expect(shouldShowForumHint({ ...base, pending: false })).toBe(false);
    expect(shouldShowForumHint({ ...base, windowFocused: false })).toBe(false);
    expect(shouldShowForumHint({ ...base, focusMode: true })).toBe(false);
    expect(shouldShowForumHint({ ...base, presenting: true })).toBe(false);
    expect(shouldShowForumHint({ ...base, reportHint: true })).toBe(false);
    expect(shouldShowForumHint({ ...base, muted: true })).toBe(false);
  });

  it('is one-way: once shown, never again', () => {
    expect(forumHintDone()).toBe(false);
    markForumHintDone();
    expect(localStorage.getItem(FORUM_HINT_KEY)).toBe('1');
    expect(forumHintDone()).toBe(true);
  });
});

describe('forum hint: start', () => {
  it('an updated installation gets the hint a while after the start, not at once', () => {
    const stop = startForumHint(NOW, true);
    vi.advanceTimersByTime(FORUM_AFTER_START_MS - 1);
    expect(useForumHint.getState().pending).toBe(false);
    vi.advanceTimersByTime(1);
    expect(useForumHint.getState().pending).toBe(true);
    stop();
  });

  it('a first start only records the day; a start days later brings the hint', () => {
    startForumHint(NOW, false)();
    vi.advanceTimersByTime(FORUM_AFTER_START_MS);
    expect(useForumHint.getState().pending).toBe(false);
    startForumHint(NOW + 1000, true)();
    expect(useForumHint.getState().pending).toBe(false);
    const stop = startForumHint(NOW + FEW_DAYS_MS, true);
    vi.advanceTimersByTime(FORUM_AFTER_START_MS);
    expect(useForumHint.getState().pending).toBe(true);
    stop();
  });

  it('stays silent once shown or once the start page card was dismissed', () => {
    markForumHintDone();
    startForumHint(NOW, true);
    vi.advanceTimersByTime(FORUM_AFTER_START_MS);
    expect(useForumHint.getState().pending).toBe(false);
    localStorage.clear();
    dismissForumCard();
    startForumHint(NOW, true);
    vi.advanceTimersByTime(FORUM_AFTER_START_MS);
    expect(useForumHint.getState().pending).toBe(false);
  });
});

describe('forum card', () => {
  it('"Don\'t show again" is remembered under its own key and reaches other windows', () => {
    useForumCard.setState({ dismissed: false });
    dismissForumCard();
    expect(localStorage.getItem(FORUM_CARD_KEY)).toBe('1');
    expect(useForumCard.getState().dismissed).toBe(true);
    useForumCard.setState({ dismissed: false });
    window.dispatchEvent(new StorageEvent('storage', { key: FORUM_CARD_KEY, newValue: '1' }));
    expect(useForumCard.getState().dismissed).toBe(true);
  });
});
