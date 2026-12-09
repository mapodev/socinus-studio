// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { translate } from '../../app/i18n';
import { useSettings } from '../../app/store';
import type { PrayerItem, PrayerList } from '../../ipc/prayer';
import type { PanelProps } from '../registry';

const calls: { fn: string; args: unknown[] }[] = [];

function list(id: number, name: string): PrayerList {
  return { id, name, position: id, openCount: 1, itemCount: 1, createdAt: 0, updatedAt: 0 };
}

function item(id: number, title: string, status: PrayerItem['status']): PrayerItem {
  return {
    id,
    listId: 1,
    title,
    body: '',
    status,
    schedule: 'daily',
    answeredAt: status === 'open' ? null : 1,
    answerNote: null,
    position: id,
    refs: [],
    prayedDays: 0,
    lastPrayed: null,
    createdAt: 0,
    updatedAt: 0,
  };
}

vi.mock('../../ipc/prayer', () => ({
  prayerApi: {
    lists: () => Promise.resolve([list(1, 'Familie'), list(2, 'Gemeinde')]),
    items: () => Promise.resolve([item(1, 'Anna', 'open'), item(2, 'Ben', 'answered'), item(3, 'Alt', 'archived')]),
    reorderLists: (...args: unknown[]) => {
      calls.push({ fn: 'reorderLists', args });
      return Promise.resolve();
    },
    today: () => Promise.resolve([]),
  },
}));

const { PrayerPanel } = await import('./PrayerPanel');

function props(params: Record<string, unknown>): PanelProps {
  return { params, api: { updateParameters: vi.fn() } } as unknown as PanelProps;
}

beforeEach(() => {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  calls.length = 0;
});

afterEach(cleanup);

describe('PrayerPanel keyboard use', () => {
  it('moves between the filter tabs with the arrow keys and labels the tab panel', async () => {
    render(<PrayerPanel {...props({ listId: 1 })} />);
    await screen.findByText('Anna');
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.getAttribute('tabindex'))).toEqual(['0', '-1', '-1']);
    fireEvent.keyDown(tabs[0]!, { key: 'ArrowRight' });
    await screen.findByText('Ben');
    expect(screen.getAllByRole('tab')[1]!.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(screen.getAllByRole('tab')[1]);
    fireEvent.keyDown(screen.getAllByRole('tab')[1]!, { key: 'End' });
    await screen.findByText('Alt');
    fireEvent.keyDown(screen.getAllByRole('tab')[2]!, { key: 'ArrowRight' });
    await screen.findByText('Anna');
    const panel = screen.getByRole('tabpanel');
    expect(panel.getAttribute('aria-labelledby')).toBe(screen.getAllByRole('tab')[0]!.id);
  });

  it('reorders lists with buttons and focuses the delete confirmation', async () => {
    render(<PrayerPanel {...props({ listId: 1 })} />);
    await screen.findByText('Anna');
    const [up, down] = screen.getAllByRole('button').filter((b) => b.getAttribute('aria-label')?.endsWith(': Familie'));
    expect((up as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(down!);
    await waitFor(() => expect(calls).toEqual([{ fn: 'reorderLists', args: [[2, 1]] }]));

    const tr = (key: string) => translate(useSettings.getState().uiLang, key);
    fireEvent.click(screen.getByRole('button', { name: tr('prayer.deleteList') }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: tr('prayer.deleteConfirm') }));
  });
});
