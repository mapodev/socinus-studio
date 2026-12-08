// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PassagePage, Rebuttal, RebuttalRange } from '../../ipc/dossier';
import type { PanelProps } from '../registry';

const calls: { ranges: RebuttalRange[]; versions: string[] }[] = [];
const passageCalls: number[] = [];
const created: { title: string; doc: unknown }[] = [];

const REBUTTAL: Rebuttal = {
  entries: [
    {
      canonFrom: 43001001,
      canonTo: 43001001,
      dossier: {
        id: 'john-1-1',
        label: 'John 1:1',
        title: 'Was the Word the one God?',
        question: 'Question?',
        common: 'Received summary',
        socinian: { summary: 'Socinian summary', arguments: [{ kind: 'grammar', text: 'No article before theos' }] },
        others: [],
      },
      terms: [],
      renderings: [
        { version: 'LUT1912', verses: [{ canonId: 43001001, verse: 1, text: 'und Gott war das Wort.' }] },
        { version: 'ELB1905', verses: [{ canonId: 43001001, verse: 1, text: 'und das Wort war Gott.' }] },
      ],
    },
    { canonFrom: 50002009, canonTo: 50002009, dossier: null, terms: [], renderings: [] },
  ],
  truncated: false,
  budgetExhausted: false,
  paused: false,
  dossiersMissing: false,
} as unknown as Rebuttal;

function passages(offset: number): PassagePage {
  const hit = (i: number) => ({ refId: 100 + offset + i, workId: 1, workSlug: 'w', title: 'Work', author: 'Crell', lang: 'de', sectionTitle: 'S', blockId: 'b1', excerpt: { text: 'x'.repeat(300), highlight: null } });
  return { lang: 'de', langFallback: false, offset, passages: { total: 5, hits: [0, 1, 2].slice(0, Math.max(0, 5 - offset)).map(hit) }, anchors: [] } as unknown as PassagePage;
}

vi.mock('../../ipc/dossier', () => ({
  dossierApi: {
    rebuttal: (ranges: RebuttalRange[], _lang: string, versions: string[]) => {
      calls.push({ ranges, versions });
      return Promise.resolve(REBUTTAL);
    },
    passages: (_f: number, _t: number, _l: string, offset: number) => {
      passageCalls.push(offset);
      return Promise.resolve(passages(offset));
    },
  },
}));
vi.mock('../context/ContextRail', () => ({ Hit: ({ hit }: { hit: { refId: number } }) => <div className="hit">{hit.refId}</div> }));
vi.mock('../../app/workspaceApi', () => ({ openDocument: vi.fn(), openDossier: vi.fn(), openPanel: vi.fn(), openEntity: vi.fn() }));
vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<typeof import('../../ipc/api')>();
  return {
    ...real,
    userApi: {
      ...real.userApi,
      createDocument: (title: string, doc: unknown) => {
        created.push({ title, doc });
        return Promise.resolve({ id: 7, title });
      },
    },
  };
});

const { RebuttalPanel } = await import('./RebuttalPanel');
const { useSettings } = await import('../../app/store');

function props(): PanelProps {
  return { params: {}, api: { updateParameters: vi.fn() } } as unknown as PanelProps;
}

beforeEach(() => {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  calls.length = 0;
  passageCalls.length = 0;
  created.length = 0;
  useSettings.setState({ uiLang: 'de' });
});
afterEach(() => {
  cleanup();
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

describe('RebuttalPanel', () => {
  it('parses a pasted list, builds, pages work passages and saves a note', async () => {
    render(<RebuttalPanel {...props()} />);
    const box = screen.getByRole('textbox');
    fireEvent.change(box, { target: { value: 'Jesus ist Gott: Joh 1,1; Kol 2,9 und Jes 9,5' } });
    expect(screen.getByText('3 Stellen erkannt')).toBeTruthy();

    // Remove one chip; Isa 9:5 in Luther numbering stays marked as LUT1912.
    const chips = document.querySelectorAll('.rb-chip');
    expect(chips).toHaveLength(3);
    fireEvent.click(chips[2]!.querySelector('button')!);
    expect(document.querySelectorAll('.rb-chip')).toHaveLength(2);

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Antwort zusammenstellen' })));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.ranges.map((r) => r.canonFrom)).toEqual([43001001, 51002009]);
    expect(calls[0]!.versions).toEqual(['LUT1912', 'ELB1905', 'KJV', 'BSB']);

    // Dossier, renderings with the differing words marked, no-dossier entry.
    expect(screen.getByText('Socinian summary')).toBeTruthy();
    expect([...document.querySelectorAll('.rb-renderings mark')].map((m) => m.textContent)).toEqual([]);
    expect(screen.getByText('Zu dieser Stelle gibt es kein Dossier.')).toBeTruthy();

    // Work passages: three per entry first (D3), three more only on click.
    await screen.findAllByText('100');
    expect(passageCalls).toEqual([0, 0]);
    const more = screen.getAllByRole('button', { name: /weitere Stellen/ })[0]!;
    await act(async () => fireEvent.click(more));
    expect(passageCalls).toEqual([0, 0, 3]);

    await act(async () => fireEvent.click(screen.getByRole('button', { name: /Als Notiz speichern/ })));
    expect(created).toHaveLength(1);
    expect(created[0]!.title).toMatch(/Antwort/);
    // Work passages are stored as anchors without text.
    expect(JSON.stringify(created[0]!.doc)).not.toContain('xxxxxxxxxx');
  });
});
