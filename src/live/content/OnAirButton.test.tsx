// @vitest-environment happy-dom
/**
 * The "On air" button of the workspace panels (packages S6, S7): its menu offers "Show on stream"
 * and "Add to run sheet" plus the panel's own entries; a choice builds the entries then and sends
 * them with the verb, opening a closed Live Studio; nothing to send says so.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MenuNode } from '../../app/contextmenu/types';

const sent = vi.hoisted(() => ({ calls: [] as { message: unknown; open: boolean }[] }));
const menu = vi.hoisted(() => ({ nodes: [] as MenuNode[], run: null as null | ((n: Extract<MenuNode, { type: 'item' }>) => void) }));
vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<typeof import('../../ipc/api')>();
  return {
    ...real,
    inTauri: () => false,
    liveBridgeApi: { ...real.liveBridgeApi, send: async (message: unknown, open: boolean) => (sent.calls.push({ message, open }), { seq: 1, windowOpen: true }) },
  };
});
vi.mock('../../app/contextmenu/open', () => ({
  popupMenu: async (nodes: MenuNode[], run: (n: Extract<MenuNode, { type: 'item' }>) => void) => {
    menu.nodes = nodes;
    menu.run = run;
  },
}));

const { OnAirButton, sendEntries } = await import('./OnAirButton');
const { useUi } = await import('../../app/ui');

const point = { id: 'p1', kind: 'point' as const, number: '1', title: 'Gott ist einer', sub: '' };
const item = (id: string) => menu.nodes.find((n): n is Extract<MenuNode, { type: 'item' }> => n.type === 'item' && n.id === id)!;

beforeEach(() => {
  sent.calls = [];
  menu.nodes = [];
});
afterEach(cleanup);

describe('sendEntries', () => {
  it('sends the built entries with the verb and opens the Live Studio', async () => {
    expect(await sendEntries(() => [point], 'show')).toBe(true);
    expect(sent.calls).toEqual([{ message: { type: 'items', verb: 'show', entries: [point] }, open: true }]);
    expect(await sendEntries(async () => [point], 'queue')).toBe(true);
    expect(sent.calls[1]!.message).toMatchObject({ verb: 'queue' });
  });

  it('says so when there is nothing to send, and when building fails', async () => {
    const notice = vi.spyOn(useUi.getState(), 'showNotice');
    expect(await sendEntries(() => [], 'show')).toBe(false);
    expect(await sendEntries(async () => Promise.reject(new Error('no lemma')), 'queue')).toBe(false);
    expect(sent.calls).toEqual([]);
    expect(notice.mock.calls.every(([n]) => n?.error)).toBe(true);
    notice.mockRestore();
  });
});

describe('OnAirButton', () => {
  it('opens the two verbs and the panel\'s own entries, and builds only when one is chosen', async () => {
    const build = vi.fn(() => [point]);
    const choose = vi.fn();
    render(<OnAirButton build={build} extras={() => [{ id: 'kjv', label: 'King James Version', checked: true, enabled: false, run: choose }]} />);
    fireEvent.click(screen.getByRole('button'));
    await waitFor(() => expect(menu.nodes.length).toBe(4));
    expect(menu.nodes.map((n) => (n.type === 'item' ? n.id : 'separator'))).toEqual(['onair.show', 'onair.queue', 'separator', 'onair.x.kjv']);
    expect(item('onair.x.kjv')).toMatchObject({ checked: true, enabled: false, label: 'King James Version' });
    expect(build).not.toHaveBeenCalled();
    menu.run!(item('onair.queue'));
    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(sent.calls[0]!.message).toMatchObject({ type: 'items', verb: 'queue' });
    menu.run!(item('onair.x.kjv'));
    expect(choose).toHaveBeenCalledOnce();
  });

  it('is disabled when the panel has nothing to send', () => {
    render(<OnAirButton build={() => []} disabled />);
    expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(true);
  });
});
