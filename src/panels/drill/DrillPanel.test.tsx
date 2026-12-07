// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DossierPage, DrillCardState } from '../../ipc/dossier';
import type { PanelProps } from '../registry';

const saved: DrillCardState[] = [];
const gets: string[] = [];

function page(id: string): DossierPage {
  return {
    dossier: {
      id,
      group: 'g',
      groupTitle: 'Group',
      canonFrom: 43001001,
      canonTo: 43001001,
      label: 'John 1:1',
      title: `Title ${id}`,
      question: 'Question?',
      focus: '',
      keyTerms: [],
      textNote: '',
      common: { summary: `Received ${id}`, arguments: [{ kind: 'grammar', text: 'Received argument' }] },
      socinian: { summary: `Socinian ${id}`, arguments: [{ kind: 'context', text: 'Socinian argument' }] },
      background: '',
      compare: [],
      related: [],
    },
    related: [],
  } as unknown as DossierPage;
}

vi.mock('../../ipc/dossier', () => ({
  dossierApi: {
    status: () => Promise.resolve({ full: true, count: 63 }),
    get: (id: string) => {
      gets.push(id);
      return Promise.resolve(page(id));
    },
    drillCards: () => Promise.resolve([]),
    drillSave: (c: DrillCardState) => {
      saved.push(c);
      return Promise.resolve(c);
    },
    drillReset: () => Promise.resolve(0),
  },
}));

const { DrillPanel } = await import('./DrillPanel');

function props(params: Record<string, unknown>): PanelProps {
  return { params, api: { updateParameters: vi.fn() } } as unknown as PanelProps;
}

beforeEach(() => {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  saved.length = 0;
  gets.length = 0;
});
afterEach(() => {
  cleanup();
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

describe('DrillPanel', () => {
  it('runs a round for one dossier: prompt, reveal, grade, forgotten card once more', async () => {
    render(<DrillPanel {...props({ dossier: 'john-1-1' })} />);
    const start = await screen.findByRole('button', { name: /Runde beginnen|Start round|Rozpocznij/ });
    await waitFor(() => expect((start as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(start);

    // Forward card: the received reading is the prompt, the answer is hidden.
    await screen.findByText('Received john-1-1');
    expect(screen.queryByText('Socinian john-1-1')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Antwort zeigen|Show answer|Pokaż/ }));
    expect(screen.getByText('Socinian john-1-1')).toBeTruthy();

    // "Again" puts the card at the end of the round once.
    const again = screen.getAllByRole('button').find((b) => b.classList.contains('g0'))!;
    await act(async () => fireEvent.click(again));
    expect(saved).toHaveLength(1);
    expect(saved[0]!.cardId).toBe('john-1-1:f');
    expect(saved[0]!.lapses).toBe(0);
    expect(screen.getByText(/2/, { selector: '.dr-progress > span:first-child' })).toBeTruthy();

    // Second pass: grade "good" ends the round.
    fireEvent.keyDown(document.querySelector('.dr-card')!, { key: ' ' });
    const good = screen.getAllByRole('button').find((b) => b.classList.contains('g2'))!;
    await act(async () => fireEvent.click(good));
    expect(saved).toHaveLength(2);
    expect(saved[1]!.reps).toBeGreaterThan(0);
    await screen.findByText(/2/, { selector: '.ds-notice' });
    // The dossier text was fetched once for the whole round (session cache, read brake).
    expect(gets).toEqual(['john-1-1']);
  });
});
