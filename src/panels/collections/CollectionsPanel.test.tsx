// @vitest-environment happy-dom
/**
 * QA 0.4.0 round 4: verse lists take Polish passages and can be renamed with the mouse.
 * B5: headings, notes, keyboard reorder, smart lists (create, evaluate, freeze) and copy as text —
 * in the German, English and Polish interface.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../app/store';
import type { PanelProps } from '../registry';

const user = vi.hoisted(() => ({
  listCollections: vi.fn(),
  collectionItems: vi.fn(),
  addCollectionItem: vi.fn(),
  updateCollection: vi.fn(),
  updateCollectionItem: vi.fn(),
  resolveQuotes: vi.fn(),
  listTags: vi.fn(),
  createDocument: vi.fn(),
}));
const lists = vi.hoisted(() => ({
  setNote: vi.fn(),
  headings: vi.fn(),
  addHeading: vi.fn(),
  renameHeading: vi.fn(),
  deleteHeading: vi.fn(),
  entries: vi.fn(),
  reorderEntries: vi.fn(),
  smartLists: vi.fn(),
  createSmart: vi.fn(),
  updateSmart: vi.fn(),
  deleteSmart: vi.fn(),
  freezeSmart: vi.fn(),
  ruleItems: vi.fn(),
}));
const core = vi.hoisted(() => ({ listVersions: vi.fn(), listWorks: vi.fn(), passageText: vi.fn(), slidesHeadings: vi.fn() }));
const cite = vi.hoisted(() => ({ clipboardWrite: vi.fn() }));
vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<typeof import('../../ipc/api')>();
  return {
    ...real,
    inTauri: () => true,
    userApi: { ...real.userApi, ...user },
    listsApi: { ...real.listsApi, ...lists },
    api: { ...real.api, ...core },
    citeApi: { ...real.citeApi, ...cite },
  };
});
vi.mock('../../ipc/searches', async (orig) => {
  const real = await orig<typeof import('../../ipc/searches')>();
  return { ...real, searchesApi: { ...real.searchesApi, list: vi.fn().mockResolvedValue([]) } };
});

const { CollectionsPanel } = await import('./CollectionsPanel');
const { saveForQuit } = await import('../../app/quitSave');

const list = { id: 7, name: 'Prolog', description: '', itemCount: 2, createdAt: 1, updatedAt: 1, position: 0 };
const bible = (from: number) => ({ type: 'bible' as const, version: null, canonFrom: from, canonTo: from });
const items = [
  { id: 1, collectionId: 7, anchor: bible(43_001_001), label: '', note: 'Logos', position: 1, addedAt: 1 },
  { id: 2, collectionId: 7, anchor: bible(43_001_014), label: '', note: '', position: 2, addedAt: 1 },
];
const heading = { id: 9, collectionId: 7, title: 'Anfang', position: 0, createdAt: 1 };
const props = (params: Record<string, unknown> = { group: 'A', collectionId: 7 }) => ({ params, api: { id: 'c', title: 'c', updateParameters: vi.fn() } }) as unknown as PanelProps;

beforeEach(() => {
  user.listCollections.mockResolvedValue([list]);
  user.collectionItems.mockResolvedValue(items);
  user.addCollectionItem.mockResolvedValue(undefined);
  user.updateCollection.mockResolvedValue(undefined);
  user.updateCollectionItem.mockResolvedValue(undefined);
  user.resolveQuotes.mockResolvedValue([]);
  user.listTags.mockResolvedValue([{ id: 1, name: 'Trost', count: 2 }]);
  user.createDocument.mockResolvedValue({ id: 55 });
  lists.headings.mockResolvedValue([heading]);
  lists.entries.mockResolvedValue([
    { kind: 'heading', id: 9 },
    { kind: 'item', id: 1 },
    { kind: 'item', id: 2 },
  ]);
  lists.addHeading.mockResolvedValue(heading);
  lists.reorderEntries.mockResolvedValue(undefined);
  lists.setNote.mockResolvedValue(items[1]);
  lists.smartLists.mockResolvedValue([]);
  lists.createSmart.mockImplementation((name: string, rule: unknown) => Promise.resolve({ id: 3, name, rule, position: 0, createdAt: 1, updatedAt: 1 }));
  lists.ruleItems.mockResolvedValue({ anchors: [bible(19_023_001), bible(45_008_028)], truncated: false });
  lists.freezeSmart.mockResolvedValue({ ...list, id: 8, name: 'Trost' });
  core.listVersions.mockResolvedValue([{ code: 'KJV', title: 'King James Version', lang: 'en', protected: false, module: false }]);
  core.listWorks.mockResolvedValue([{ id: 1, author: 'Faustus Socinus' }]);
  core.passageText.mockImplementation((_v: string[], from: number) =>
    Promise.resolve([
      { version: 'KJV', verses: [{ canonId: from, chapter: 1, verse: from % 1000, text: Math.floor(from / 1000) === 43_001 && from % 1000 <= 1 ? 'In the beginning was the Word' : 'And the Word was made flesh' }] },
    ]),
  );
  cite.clipboardWrite.mockResolvedValue(['text']);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('CollectionsPanel', () => {
  it('adds a passage typed the Polish way in the Polish interface', async () => {
    useSettings.setState({ uiLang: 'pl' });
    render(<CollectionsPanel {...props()} />);
    const field = await screen.findByPlaceholderText(/J 1,1/);
    fireEvent.change(field, { target: { value: 'Rz 8,28' } });
    fireEvent.submit(field.closest('form')!);
    await waitFor(() => expect(user.addCollectionItem).toHaveBeenCalledWith(7, expect.objectContaining({ type: 'bible', canonFrom: 45_008_028, canonTo: 45_008_028 })));
  });

  it('confirms a new name with a button, not only with Enter', async () => {
    useSettings.setState({ uiLang: 'en' });
    render(<CollectionsPanel {...props()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Rename' }));
    fireEvent.change(screen.getByDisplayValue('Prolog'), { target: { value: 'Prologue' } });
    const confirm = screen.getAllByRole('button', { name: 'Rename' }).find((b) => b.getAttribute('type') === 'submit')!;
    fireEvent.click(confirm);
    await waitFor(() => expect(user.updateCollection).toHaveBeenCalledWith(7, 'Prologue', ''));
  });

  it('shows headings between entries and adds one (German)', async () => {
    useSettings.setState({ uiLang: 'de' });
    render(<CollectionsPanel {...props()} />);
    expect(await screen.findByText('Anfang')).toBeTruthy();
    expect(await screen.findByDisplayValue('Logos')).toBeTruthy();
    const field = screen.getByPlaceholderText('Neue Überschrift');
    fireEvent.change(field, { target: { value: 'Fleisch' } });
    fireEvent.submit(field.closest('form')!);
    await waitFor(() => expect(lists.addHeading).toHaveBeenCalledWith(7, 'Fleisch'));
  });

  it('moves a row with Alt+arrow keys (English)', async () => {
    useSettings.setState({ uiLang: 'en' });
    const { container } = render(<CollectionsPanel {...props()} />);
    await screen.findByText('Anfang');
    const row = await waitFor(() => {
      const el = container.querySelector<HTMLElement>('[data-key="i2"]');
      if (!el) throw new Error('row');
      return el;
    });
    fireEvent.keyDown(row, { key: 'ArrowUp', altKey: true });
    await waitFor(() =>
      expect(lists.reorderEntries).toHaveBeenCalledWith(7, [
        { kind: 'heading', id: 9 },
        { kind: 'item', id: 2 },
        { kind: 'item', id: 1 },
      ]),
    );
    lists.reorderEntries.mockClear();
    fireEvent.keyDown(row, { key: 'ArrowUp' });
    expect(lists.reorderEntries).not.toHaveBeenCalled();
  });

  it('saves a note of an entry when leaving the field (Polish)', async () => {
    useSettings.setState({ uiLang: 'pl' });
    render(<CollectionsPanel {...props()} />);
    fireEvent.click(await screen.findByRole('button', { name: /Dodaj notatkę/ }));
    const note = screen.getAllByLabelText('Notatka').find((n) => (n as HTMLTextAreaElement).value === '')!;
    fireEvent.change(note, { target: { value: 'Ciało' } });
    fireEvent.blur(note);
    await waitFor(() => expect(lists.setNote).toHaveBeenCalledWith(2, 'Ciało'));
  });

  it('writes a note still being typed when the app quits (no blur before the quit round)', async () => {
    useSettings.setState({ uiLang: 'en' });
    let release = () => undefined as void;
    lists.setNote.mockImplementation(() => new Promise((r) => (release = () => r(items[1]))));
    render(<CollectionsPanel {...props()} />);
    fireEvent.click(await screen.findByRole('button', { name: /Add note/ }));
    const note = screen.getAllByLabelText('Note').find((n) => (n as HTMLTextAreaElement).value === '')!;
    note.focus();
    fireEvent.change(note, { target: { value: 'Flesh' } });
    const ready = vi.fn().mockResolvedValue(undefined);
    const done = saveForQuit(ready);
    await waitFor(() => expect(lists.setNote).toHaveBeenCalledWith(2, 'Flesh'));
    // The quit round answers only once the note is written.
    await Promise.resolve();
    expect(ready).not.toHaveBeenCalled();
    release();
    await done;
    expect(ready).toHaveBeenCalledTimes(1);
  });

  it('copies the list as text with headings, notes and the verse text (English)', async () => {
    useSettings.setState({ uiLang: 'en' });
    render(<CollectionsPanel {...props()} />);
    await screen.findByText('Anfang');
    fireEvent.click(screen.getByRole('button', { name: 'Output' }));
    await waitFor(() => expect((screen.getByLabelText('Bible edition') as HTMLSelectElement).value).toBe('KJV'));
    fireEvent.click(screen.getByRole('button', { name: /Copy as text/ }));
    await waitFor(() => expect(cite.clipboardWrite).toHaveBeenCalled());
    const plain = (cite.clipboardWrite.mock.calls[0]![0] as { plain: string }).plain;
    expect(plain).toContain('Prolog');
    expect(plain).toContain('ANFANG');
    expect(plain).toContain('In the beginning was the Word');
    expect(plain).toContain('    Logos');
    expect(await screen.findByText(/Copied \(\d+ characters\)/)).toBeTruthy();
  });

  it('creates a smart list from a tag rule, shows its verses and freezes it (German)', async () => {
    useSettings.setState({ uiLang: 'de' });
    lists.smartLists.mockResolvedValueOnce([]).mockResolvedValue([{ id: 3, name: 'Trost', rule: { kind: 'tag', tag: 'Trost' }, position: 0, createdAt: 1, updatedAt: 1 }]);
    render(<CollectionsPanel {...props({ group: 'A' })} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Neue intelligente Liste' }));
    fireEvent.change(screen.getByLabelText('Name der intelligenten Liste'), { target: { value: 'Trost' } });
    fireEvent.change(screen.getByLabelText('Regel'), { target: { value: 'tag' } });
    fireEvent.change(screen.getByLabelText('Schlagwort'), { target: { value: 'Trost' } });
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(lists.createSmart).toHaveBeenCalledWith('Trost', { kind: 'tag', tag: 'Trost' }));
    expect(await screen.findByText('Notizen mit Schlagwort „Trost“')).toBeTruthy();
    await waitFor(() => expect(lists.ruleItems).toHaveBeenCalledWith({ kind: 'tag', tag: 'Trost' }));
    expect(await screen.findByText('2 Verse')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /In normale Versliste umwandeln/ }));
    await waitFor(() => expect(lists.freezeSmart).toHaveBeenCalledWith(3, [bible(19_023_001), bible(45_008_028)]));
  });
});
