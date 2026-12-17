// @vitest-environment happy-dom
/**
 * Start page in a long-running session: the verse of the day follows the date past midnight, and
 * "Continue" reloads nothing while the start page is a background tab.
 */
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PanelProps } from '../registry';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => undefined }));
vi.mock('../../app/workspaceApi', async (orig) => ({ ...(await orig<object>()), openPanel: () => undefined, openWork: () => undefined, openDocument: () => undefined }));
const events = vi.hoisted(() => ({ fire: (_area: string) => undefined as void }));
vi.mock('../../ipc/api', async (orig) => ({
  ...(await orig<object>()),
  listenUserDataChanged: async (cb: (area: string) => void) => {
    events.fire = cb;
    return () => undefined;
  },
}));
Object.assign(window, { __TAURI_INTERNALS__: {} });

const { HomePanel } = await import('./HomePanel');
const { useSettings } = await import('../../app/store');

function dockApi(visible: boolean) {
  let listener: ((e: { isVisible: boolean }) => void) | null = null;
  const api = {
    id: 'home',
    isVisible: visible,
    onDidVisibilityChange: (fn: (e: { isVisible: boolean }) => void) => {
      listener = fn;
      return { dispose: () => (listener = null) };
    },
  };
  return { api, show: (v: boolean) => act(() => listener?.({ isVisible: v })) };
}

const calls = (cmd: string) => invoke.mock.calls.filter((c) => c[0] === cmd);
const flush = () => act(async () => undefined);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  invoke.mockReset().mockImplementation(async (cmd: string) => (cmd === 'today' ? null : []));
  useSettings.setState({ uiLang: 'en' });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('HomePanel', () => {
  it('loads the verse of the new day after midnight', async () => {
    vi.setSystemTime(new Date(2026, 11, 14, 23, 59, 30));
    const { api } = dockApi(true);
    render(<HomePanel {...({ params: {}, api } as unknown as PanelProps)} />);
    await flush();
    expect(calls('today').map((c) => (c[1] as { date: string }).date)).toEqual(['2026-12-14']);
    await act(async () => vi.advanceTimersByTime(60_000));
    expect(calls('today').map((c) => (c[1] as { date: string }).date)).toEqual(['2026-12-14', '2026-12-15']);
  });

  it('reloads "Continue" only while shown, catching up once when shown again', async () => {
    const { api, show } = dockApi(true);
    render(<HomePanel {...({ params: {}, api } as unknown as PanelProps)} />);
    await flush();
    const before = calls('user_list_history').length;
    show(false);
    for (let i = 0; i < 5; i += 1) act(() => events.fire('documents'));
    await act(async () => vi.advanceTimersByTime(5000));
    expect(calls('user_list_history').length).toBe(before);
    show(true);
    await act(async () => vi.advanceTimersByTime(1000));
    expect(calls('user_list_history').length).toBe(before + 1);
  });
});
