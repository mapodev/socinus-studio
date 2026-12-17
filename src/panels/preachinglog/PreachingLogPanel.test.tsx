// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../app/store';
import type { CanonSpan, PreachingEntry, PreachingInput } from '../../ipc/api';
import type { PanelProps } from '../registry';

const calls: { fn: string; args: unknown[] }[] = [];

function entry(id: number, title: string, patch: Partial<PreachingEntry> = {}): PreachingEntry {
  return {
    id,
    heldAt: new Date(2026, 10, id, 12).getTime(),
    durationS: 0,
    kind: 'manual',
    title,
    place: '',
    passages: [[45_008_000, 45_008_999]],
    markCount: 0,
    marks: [],
    createdAt: 0,
    updatedAt: 0,
    ...patch,
  };
}

const STREAM = entry(3, 'Stream 3.11.2026', {
  kind: 'stream',
  place: 'Raków',
  durationS: 600,
  passages: [[43_003_016, 43_003_016]],
  markCount: 1,
  marks: [{ offsetS: 0, range: [43_003_016, 43_003_016], label: '' }],
});
const ALL = [STREAM, entry(1, 'Römerbrief')];

vi.mock('../../ipc/api', async (orig) => ({
  ...(await orig<typeof import('../../ipc/api')>()),
  inTauri: () => true,
  preachingApi: {
    list: (ranges: CanonSpan[]) => {
      calls.push({ fn: 'list', args: [ranges] });
      const entries = ranges.length === 0 ? ALL : ALL.filter((e) => e.passages.some(([a, b]) => ranges.some(([x, y]) => a <= y && b >= x)));
      return Promise.resolve({ entries, total: entries.length });
    },
    get: (id: number) => {
      calls.push({ fn: 'get', args: [id] });
      return Promise.resolve(id === STREAM.id ? STREAM : ALL.find((e) => e.id === id));
    },
    save: (input: PreachingInput) => {
      calls.push({ fn: 'save', args: [input] });
      return Promise.resolve(entry(9, input.title));
    },
    update: (id: number, edit: unknown) => {
      calls.push({ fn: 'update', args: [id, edit] });
      return Promise.resolve(entry(id, 'x'));
    },
    delete: (id: number) => {
      calls.push({ fn: 'delete', args: [id] });
      return Promise.resolve();
    },
    earlier: (ranges: CanonSpan[]) => {
      calls.push({ fn: 'earlier', args: [ranges] });
      return Promise.resolve([]);
    },
  },
}));

const { PreachingLogPanel, dayInput, dayMs } = await import('./PreachingLogPanel');

function props(params: Record<string, unknown> = {}): PanelProps {
  return { params, api: { updateParameters: vi.fn(), id: 'p', title: 'x' } } as unknown as PanelProps;
}

beforeEach(() => {
  calls.length = 0;
  useSettings.setState({ uiLang: 'de' });
});
afterEach(cleanup);

describe('PreachingLogPanel', () => {
  it('lists the entries newest first with kind, date, place and passages', async () => {
    render(<PreachingLogPanel {...props()} />);
    await screen.findByText('Stream 3.11.2026');
    const items = screen.getAllByRole('listitem');
    expect(items[0]!.textContent).toContain('Stream');
    expect(items[0]!.textContent).toContain('3.11.2026 · Raków');
    expect(items[0]!.textContent).toContain('Johannes 3,16');
    expect(items[1]!.textContent).toContain('Römer 8');
    expect(items[1]!.textContent).toContain('Predigt');
    expect(screen.getByText('2 Einträge')).toBeTruthy();
  });

  it('searches by passage', async () => {
    render(<PreachingLogPanel {...props()} />);
    await screen.findByText('Römerbrief');
    fireEvent.change(screen.getByRole('textbox', { name: 'Nach Bibelstelle suchen, z. B. Röm 8' }), { target: { value: 'Röm 8,28' } });
    fireEvent.submit(screen.getByRole('search'));
    await waitFor(() => expect(screen.queryByText('Stream 3.11.2026')).toBeNull());
    expect(screen.getByText('Römerbrief')).toBeTruthy();
    expect(calls.filter((c) => c.fn === 'list').at(-1)!.args).toEqual([[[45_008_028, 45_008_028]]]);
    fireEvent.change(screen.getByRole('textbox', { name: 'Nach Bibelstelle suchen, z. B. Röm 8' }), { target: { value: 'Gen 1' } });
    fireEvent.submit(screen.getByRole('search'));
    await screen.findByText('Kein Eintrag mit 1. Mose 1.');
    fireEvent.click(screen.getByRole('button', { name: 'Suche löschen' }));
    await screen.findByText('Stream 3.11.2026');
  });

  it('says so when the search is no passage', async () => {
    render(<PreachingLogPanel {...props()} />);
    await screen.findByText('Römerbrief');
    fireEvent.change(screen.getByRole('textbox', { name: 'Nach Bibelstelle suchen, z. B. Röm 8' }), { target: { value: 'Liebe' } });
    fireEvent.submit(screen.getByRole('search'));
    expect((await screen.findByRole('alert')).textContent).toBe('Keine Bibelstelle erkannt.');
  });

  it('adds an own entry with date, place and passages (with the duplicate check)', async () => {
    render(<PreachingLogPanel {...props()} />);
    await screen.findByText('Römerbrief');
    fireEvent.click(screen.getByRole('button', { name: 'Eintrag hinzufügen' }));
    const form = screen.getByRole('form', { name: 'Eintrag hinzufügen' });
    fireEvent.change(screen.getByLabelText('Titel'), { target: { value: 'Advent' } });
    fireEvent.change(screen.getByLabelText('Datum'), { target: { value: '2026-12-06' } });
    fireEvent.change(screen.getByLabelText('Ort (optional)'), { target: { value: 'Kraków' } });
    fireEvent.change(screen.getByLabelText('Bibelstellen'), { target: { value: 'Röm 8; Joh 3,16' } });
    await waitFor(() => expect(calls.some((c) => c.fn === 'earlier')).toBe(true));
    fireEvent.submit(form);
    await screen.findByText('Gespeichert.');
    const save = calls.find((c) => c.fn === 'save')!.args[0] as PreachingInput;
    expect(save).toEqual({
      heldAt: new Date(2026, 11, 6, 12).getTime(),
      durationS: 0,
      kind: 'manual',
      title: 'Advent',
      place: 'Kraków',
      passages: [
        [45_008_000, 45_008_999],
        [43_003_016, 43_003_016],
      ],
      marks: [],
    });
  });

  it('opens the outputs of a session from the list and from the panel parameters', async () => {
    const { unmount } = render(<PreachingLogPanel {...props()} />);
    await screen.findByText('Stream 3.11.2026');
    fireEvent.click(screen.getAllByRole('button', { name: 'Kapitel und Beschreibung' })[0]!);
    const dialog = await screen.findByRole('dialog', { name: 'Sitzungsprotokoll' });
    expect((screen.getByRole('textbox', { name: 'YouTube-Kapitel' }) as HTMLTextAreaElement).value).toBe('00:00:00 Johannes 3,16');
    fireEvent.click(screen.getByRole('button', { name: 'Schließen' }));
    expect(dialog.isConnected).toBe(false);
    unmount();
    render(<PreachingLogPanel {...props({ entryId: STREAM.id, nav: 1 })} />);
    await screen.findByRole('dialog', { name: 'Sitzungsprotokoll' });
    expect(calls.filter((c) => c.fn === 'get').map((c) => c.args[0])).toEqual([3, 3]);
  });

  it('deletes after a second click', async () => {
    render(<PreachingLogPanel {...props()} />);
    await screen.findByText('Römerbrief');
    fireEvent.click(screen.getAllByRole('button', { name: 'Löschen' })[1]!);
    fireEvent.click(screen.getByRole('button', { name: 'Eintrag löschen?' }));
    await waitFor(() => expect(calls.some((c) => c.fn === 'delete' && c.args[0] === 1)).toBe(true));
  });

  it('shows the empty state', async () => {
    ALL.length = 0;
    render(<PreachingLogPanel {...props()} />);
    await screen.findByText(/Noch keine Einträge/);
  });
});

describe('date fields', () => {
  it('round-trips a local day through noon', () => {
    const ms = dayMs('2026-12-16')!;
    expect(new Date(ms).getHours()).toBe(12);
    expect(dayInput(ms)).toBe('2026-12-16');
    expect(dayMs('16.12.2026')).toBeNull();
  });
});
