// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../app/store';
import type { PreachingEntry } from '../../ipc/api';

const calls: { fn: string; args: unknown[] }[] = [];

vi.mock('../../ipc/api', async (orig) => ({
  ...(await orig<typeof import('../../ipc/api')>()),
  preachingApi: {
    update: (id: number, edit: { title: string; place: string }) => {
      calls.push({ fn: 'update', args: [id, edit] });
      return Promise.resolve({ ...entry(), title: edit.title, place: edit.place });
    },
    verseList: (id: number, name: string) => {
      calls.push({ fn: 'verseList', args: [id, name] });
      return Promise.resolve({ id: 9, name, description: '', position: 0, itemCount: 2, createdAt: 0, updatedAt: 0 });
    },
  },
}));

const { SessionDialog } = await import('./SessionDialog');

const HELD = new Date(2026, 11, 16, 10, 0).getTime();

function entry(patch: Partial<PreachingEntry> = {}): PreachingEntry {
  return {
    id: 7,
    heldAt: HELD,
    durationS: 3600,
    kind: 'stream',
    title: 'Stream 16.12.2026',
    place: '',
    passages: [
      [43_003_016, 43_003_016],
      [45_008_028, 45_008_028],
    ],
    markCount: 3,
    marks: [
      { offsetS: 0, range: [43_003_016, 43_003_016], label: '' },
      { offsetS: 754, range: [45_008_028, 45_008_028], label: '' },
      { offsetS: 1500, range: null, label: 'Faustus Socinus, De Jesu Christo servatore' },
    ],
    createdAt: 0,
    updatedAt: 0,
    ...patch,
  };
}

const writeText = vi.fn((_: string) => Promise.resolve());

beforeEach(() => {
  calls.length = 0;
  writeText.mockClear();
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  useSettings.setState({ uiLang: 'de' });
});
afterEach(cleanup);

describe('SessionDialog', () => {
  it('covers the window, not the dock panel it was opened from', () => {
    render(<SessionDialog entry={entry()} onClose={() => undefined} />);
    expect(screen.getByRole('dialog').closest('.pl-backdrop')!.parentElement).toBe(document.body);
  });

  it('shows the YouTube chapters and the description and copies each', async () => {
    render(<SessionDialog entry={entry()} onClose={() => undefined} />);
    const dialog = screen.getByRole('dialog', { name: 'Sitzungsprotokoll' });
    expect(dialog).toBeTruthy();
    const chapters = screen.getByRole('textbox', { name: 'YouTube-Kapitel' }) as HTMLTextAreaElement;
    expect(chapters.value).toBe('00:00:00 Johannes 3,16\n00:12:34 Römer 8,28\n00:25:00 Faustus Socinus, De Jesu Christo servatore');
    const desc = screen.getByRole('textbox', { name: 'Beschreibung' }) as HTMLTextAreaElement;
    expect(desc.value).toContain('Bibelstellen:\n• Johannes 3,16\n• Römer 8,28');
    expect(desc.value).toContain('Kapitel:\n00:00:00 Johannes 3,16');
    const [copyChapters, copyDescription] = screen.getAllByRole('button', { name: 'Kopieren' });
    fireEvent.click(copyChapters!);
    await screen.findByText('In die Zwischenablage kopiert.');
    expect(writeText).toHaveBeenLastCalledWith(chapters.value);
    fireEvent.click(copyDescription!);
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(desc.value));
  });

  it('says so when the clipboard refuses the text', async () => {
    writeText.mockImplementationOnce(() => Promise.reject(new DOMException('denied', 'NotAllowedError')));
    render(<SessionDialog entry={entry()} onClose={() => undefined} />);
    const [copyChapters] = screen.getAllByRole('button', { name: 'Kopieren' });
    fireEvent.click(copyChapters!);
    expect((await screen.findByRole('alert')).textContent).toBe('Konnte nicht in die Zwischenablage kopieren.');
    // the dialog stays usable
    expect((screen.getByRole('button', { name: 'Als Versliste speichern' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('warns when YouTube would not show chapters', () => {
    render(<SessionDialog entry={entry({ marks: [{ offsetS: 0, range: [43_003_016, 43_003_016], label: '' }] })} onClose={() => undefined} />);
    expect(screen.getByText('Zu wenige Kapitel für YouTube (mindestens 3).')).toBeTruthy();
  });

  it('saves title and place', async () => {
    const onChange = vi.fn();
    render(<SessionDialog entry={entry()} onClose={() => undefined} onChange={onChange} />);
    const save = screen.getByRole('button', { name: 'Speichern' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Titel'), { target: { value: 'Advent ' } });
    fireEvent.change(screen.getByLabelText('Ort (optional)'), { target: { value: 'Raków' } });
    fireEvent.click(save);
    await screen.findByText('Gespeichert.');
    expect(calls).toEqual([{ fn: 'update', args: [7, { title: 'Advent', place: 'Raków', heldAt: HELD }] }]);
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ title: 'Advent', place: 'Raków' }));
    expect((screen.getByRole('textbox', { name: 'Beschreibung' }) as HTMLTextAreaElement).value.startsWith('Advent\n')).toBe(true);
  });

  it('saves the passages as a verse list "Stream <date>"', async () => {
    render(<SessionDialog entry={entry()} onClose={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: 'Als Versliste speichern' }));
    await screen.findByText('Versliste „Stream 16.12.2026“ angelegt.');
    expect(calls).toEqual([{ fn: 'verseList', args: [7, 'Stream 16.12.2026'] }]);
  });

  it('names the verse list of a presentation by its title, in English too', async () => {
    useSettings.setState({ uiLang: 'en' });
    render(<SessionDialog entry={entry({ kind: 'presentation', title: 'Christmas' })} onClose={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save as Verse List' }));
    await screen.findByText('Verse list “Christmas” created.');
    expect((screen.getByRole('textbox', { name: 'YouTube chapters' }) as HTMLTextAreaElement).value.split('\n')[0]).toBe('00:00:00 John 3:16');
  });

  it('offers no verse list without passages and closes on Esc and the close button', () => {
    const onClose = vi.fn();
    render(<SessionDialog entry={entry({ passages: [], marks: [{ offsetS: 0, range: null, label: 'Titel' }] })} onClose={onClose} />);
    expect(screen.queryByRole('button', { name: 'Als Versliste speichern' })).toBeNull();
    expect(screen.getByText('Keine Bibelstellen in dieser Sitzung.')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Schließen' }));
    expect(onClose).toHaveBeenCalled();
  });
});
