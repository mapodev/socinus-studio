// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn(async () => undefined);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...(a as [])) }));

const { FORUM_HOST, forumLink, forumUrl, openForum } = await import('./forum');
const { forumHintDone } = await import('./hintState');

beforeEach(() => {
  invoke.mockClear();
  localStorage.clear();
});

describe('forum links', () => {
  it('points each UI language to its "Socinus Studio" subforum', () => {
    expect(FORUM_HOST).toBe('forum.socinianism.com');
    expect(forumUrl('en')).toBe('https://forum.socinianism.com/viewforum.php?f=18');
    expect(forumUrl('de')).toBe('https://forum.socinianism.com/viewforum.php?f=20');
    expect(forumUrl('pl')).toBe('https://forum.socinianism.com/viewforum.php?f=22');
  });

  it('falls back to the English subforum for any other language', () => {
    expect(forumUrl('fr')).toBe(forumUrl('en'));
    expect(forumUrl('')).toBe(forumUrl('en'));
    expect(forumLink('cs')).toBe('forum-en');
  });

  it('opens a fixed link by name (Rust holds the URL) and ends the one-time hint', async () => {
    await openForum('pl');
    expect(invoke).toHaveBeenCalledWith('menu_open_link', { link: 'forum-pl' });
    expect(forumHintDone()).toBe(true);
    await openForum('de');
    expect(invoke).toHaveBeenLastCalledWith('menu_open_link', { link: 'forum-de' });
  });
});
