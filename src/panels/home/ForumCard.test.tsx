// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn(async () => undefined);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...(a as [])) }));
Object.assign(window, { __TAURI_INTERNALS__: {} });

const { ForumCard } = await import('./ForumCard');
const { useSettings } = await import('../../app/store');
const { FORUM_CARD_KEY, useForumCard } = await import('../../app/forum/hintState');

beforeEach(() => {
  invoke.mockClear();
  localStorage.clear();
  useForumCard.setState({ dismissed: false });
  useSettings.setState({ uiLang: 'en' });
});
afterEach(cleanup);

describe('Home › forum card', () => {
  it('tells of the forum and opens the Studio subforum of the UI language in the browser on a click', () => {
    render(<ForumCard />);
    expect(screen.getByRole('heading', { name: 'Join the conversation' })).toBeTruthy();
    expect(screen.getByText(/questions, feedback and discussion/)).toBeTruthy();
    expect(invoke).not.toHaveBeenCalled(); // nothing happens without a click
    fireEvent.click(screen.getByRole('button', { name: /Open forum/ }));
    expect(invoke).toHaveBeenCalledWith('menu_open_link', { link: 'forum-en' });
  });

  it('speaks the UI language', () => {
    useSettings.setState({ uiLang: 'de' });
    render(<ForumCard />);
    expect(screen.getByRole('heading', { name: 'Mitreden' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Forum öffnen/ }));
    expect(invoke).toHaveBeenCalledWith('menu_open_link', { link: 'forum-de' });
  });

  it('"Don\'t show again" hides it and is remembered', () => {
    const { unmount } = render(<ForumCard />);
    fireEvent.click(screen.getByRole('button', { name: 'Don’t show again' }));
    expect(screen.queryByText('Join the conversation')).toBeNull();
    expect(localStorage.getItem(FORUM_CARD_KEY)).toBe('1');
    expect(invoke).not.toHaveBeenCalled();
    unmount();
    render(<ForumCard />);
    expect(screen.queryByText('Join the conversation')).toBeNull();
  });
});
