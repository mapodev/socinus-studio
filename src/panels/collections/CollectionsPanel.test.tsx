// @vitest-environment happy-dom
/** QA 0.4.0 round 4: verse lists take Polish passages and can be renamed with the mouse. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../app/store';
import type { PanelProps } from '../registry';

const user = vi.hoisted(() => ({
  listCollections: vi.fn(),
  collectionItems: vi.fn(),
  addCollectionItem: vi.fn(),
  updateCollection: vi.fn(),
  resolveQuotes: vi.fn(),
}));
vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<typeof import('../../ipc/api')>();
  return { ...real, inTauri: () => true, userApi: { ...real.userApi, ...user } };
});

const { CollectionsPanel } = await import('./CollectionsPanel');

const list = { id: 7, name: 'Prolog', description: '', itemCount: 0, createdAt: 1, updatedAt: 1, position: 0 };
const props = () => ({ params: { group: 'A', collectionId: 7 }, api: { id: 'c', title: 'c', updateParameters: vi.fn() } }) as unknown as PanelProps;

beforeEach(() => {
  user.listCollections.mockResolvedValue([list]);
  user.collectionItems.mockResolvedValue([]);
  user.addCollectionItem.mockResolvedValue(undefined);
  user.updateCollection.mockResolvedValue(undefined);
  user.resolveQuotes.mockResolvedValue([]);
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
    await waitFor(() =>
      expect(user.addCollectionItem).toHaveBeenCalledWith(7, expect.objectContaining({ type: 'bible', canonFrom: 45_008_028, canonTo: 45_008_028 })),
    );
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
});
