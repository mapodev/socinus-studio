// @vitest-environment happy-dom
/** QA 0.4.0 round 4: deleting a saved slide deck is final, so it takes a second click. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../app/store';

const ipc = vi.hoisted(() => ({ slidesList: vi.fn(), slidesDelete: vi.fn(), slidesLoad: vi.fn() }));
vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<typeof import('../../ipc/api')>();
  return { ...real, inTauri: () => true, api: { ...real.api, ...ipc } };
});

const { DeckMenu } = await import('./SlidesPanel');

const meta = { id: 'd1', title: 'Ostern', slideCount: 3, updatedAt: 1 };

beforeEach(() => {
  useSettings.setState({ uiLang: 'de' });
  ipc.slidesList.mockResolvedValue([meta]);
  ipc.slidesDelete.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('DeckMenu', () => {
  it('deletes a deck only after the second click', async () => {
    const anchor = createRef<HTMLDivElement>();
    render(<DeckMenu id="m" anchor={anchor} onClose={() => undefined} />);
    fireEvent.click(await screen.findByLabelText('Foliensatz löschen'));
    expect(ipc.slidesDelete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Wirklich löschen?'));
    await waitFor(() => expect(ipc.slidesDelete).toHaveBeenCalledWith('d1'));
  });

  it('shows why a deck could not be deleted', async () => {
    ipc.slidesDelete.mockRejectedValue('disk full');
    render(<DeckMenu id="m" anchor={createRef<HTMLDivElement>()} onClose={() => undefined} />);
    fireEvent.click(await screen.findByLabelText('Foliensatz löschen'));
    fireEvent.click(screen.getByText('Wirklich löschen?'));
    expect(await screen.findByText('disk full')).toBeTruthy();
  });

  it('says why a deck could not be opened and stays open', async () => {
    ipc.slidesLoad.mockRejectedValue('Foliensatz beschädigt: expected value');
    const onClose = vi.fn();
    render(<DeckMenu id="m" anchor={createRef<HTMLDivElement>()} onClose={onClose} />);
    fireEvent.click(await screen.findByText('Ostern'));
    expect(await screen.findByText('Foliensatz beschädigt: expected value')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });
});
