// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn(async () => undefined);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...(a as [])) }));

const { ForumHint } = await import('./ForumHint');
const { forumHintDone, useForumHint } = await import('./hintState');
const { useReportHint } = await import('../log/hintState');
const { useSettings } = await import('../store');

beforeEach(() => {
  invoke.mockClear();
  localStorage.clear();
  useSettings.setState({ uiLang: 'en' });
  useForumHint.setState({ pending: false });
  useReportHint.setState({ pending: false, muted: false });
});
afterEach(cleanup);

const focus = () => act(() => void window.dispatchEvent(new Event('focus')));

describe('forum hint', () => {
  it('appears once a reason is pending, is marked shown at once, and opens the forum', () => {
    render(<ForumHint />);
    focus();
    expect(screen.queryByRole('status')).toBeNull();
    act(() => useForumHint.setState({ pending: true }));
    expect(screen.getByRole('status').textContent).toContain('Socinus forum');
    expect(forumHintDone()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Open forum' }));
    expect(invoke).toHaveBeenCalledWith('menu_open_link', { link: 'forum-en' });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('closes without opening anything, and never comes again', () => {
    const { unmount } = render(<ForumHint />);
    focus();
    act(() => useForumHint.setState({ pending: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Close hint' }));
    expect(screen.queryByRole('status')).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
    unmount();
    render(<ForumHint />);
    focus();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('waits while the report hint has this session', () => {
    useReportHint.setState({ pending: true });
    render(<ForumHint />);
    focus();
    act(() => useForumHint.setState({ pending: true }));
    expect(screen.queryByText(/Socinus forum/)).toBeNull();
    expect(forumHintDone()).toBe(false);
  });
});
