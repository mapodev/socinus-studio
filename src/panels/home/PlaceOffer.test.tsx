// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => undefined }));
const openPanel = vi.fn();
const openWork = vi.fn();
vi.mock('../../app/workspaceApi', () => ({ openPanel: (...a: unknown[]) => openPanel(...a), openWork: (...a: unknown[]) => openWork(...a) }));
Object.assign(window, { __TAURI_INTERNALS__: {} });

const { PlaceOfferRow } = await import('./PlaceOffer');
const { useLinks, useSettings } = await import('../../app/store');

const VERSE = {
  id: 'lastRead:bbbbbbbbbbbbbbbb', stamp: '1796774400200.0000.bbbbbbbbbbbbbbbb', deviceName: 'iPhone', platform: 'ios', app: 'bible',
  updatedAt: Date.now() - 5 * 60_000, canonId: 43003016, edition: 'LUT1912', workSlug: null, lang: null, blockId: null,
};
const WORK = { ...VERSE, canonId: null, edition: null, workSlug: 'ueber-jesus-christus-den-retter', lang: 'de', blockId: 812 };
const works = async () => [{ id: 7, slug: 'ueber-jesus-christus-den-retter', lang: 'de', title: 'Über Jesus Christus den Retter' }] as never;

beforeEach(() => {
  invoke.mockReset();
  openPanel.mockReset();
  openWork.mockReset();
  localStorage.clear();
  useSettings.setState({ uiLang: 'en' });
});
afterEach(cleanup);

describe('Home › continue reading from another device', () => {
  it('offers the verse quietly and opens it only on a click', async () => {
    invoke.mockImplementation(async (cmd: string) => (cmd === 'sync_place_offer' ? VERSE : undefined));
    render(<PlaceOfferRow works={works} />);
    await act(async () => undefined);
    expect(screen.getByText('Continue reading at John 3:16')).toBeTruthy();
    expect(screen.getByText(/from iPhone · LUT1912/)).toBeTruthy();
    expect(openPanel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Continue reading at John 3:16'));
    expect(useLinks.getState().passage.A).toMatchObject({ book: 43, chapter: 3, verse: 16 });
    expect(openPanel).toHaveBeenCalledWith('reader', {}, { reuse: true });
    expect(screen.queryByText('Continue reading at John 3:16')).toBeNull();
  });

  it('a dismissed offer stays hidden until the device reads elsewhere', async () => {
    invoke.mockImplementation(async (cmd: string) => (cmd === 'sync_place_offer' ? VERSE : undefined));
    const { unmount } = render(<PlaceOfferRow works={works} />);
    await act(async () => undefined);
    fireEvent.click(screen.getByRole('button', { name: 'Hide this suggestion' }));
    expect(screen.queryByText(/Continue reading/)).toBeNull();
    unmount();
    render(<PlaceOfferRow works={works} />);
    await act(async () => undefined);
    expect(screen.queryByText(/Continue reading/)).toBeNull();
    cleanup();
    invoke.mockImplementation(async (cmd: string) => (cmd === 'sync_place_offer' ? { ...VERSE, stamp: '1796774400900.0000.bbbbbbbbbbbbbbbb' } : undefined));
    render(<PlaceOfferRow works={works} />);
    await act(async () => undefined);
    expect(screen.getByText('Continue reading at John 3:16')).toBeTruthy();
  });

  it('opens a work place at its section, and shows nothing for a work this computer lacks', async () => {
    invoke.mockImplementation(async (cmd: string) => (cmd === 'sync_place_offer' ? WORK : undefined));
    render(<PlaceOfferRow works={works} />);
    await act(async () => undefined);
    fireEvent.click(screen.getByText('Continue reading Über Jesus Christus den Retter'));
    expect(openWork).toHaveBeenCalledWith(7, 812);
    cleanup();
    localStorage.clear();
    const none = vi.fn(async () => []);
    render(<PlaceOfferRow works={none} />);
    await act(async () => undefined);
    expect(none).toHaveBeenCalled(); // looked up, not just not loaded yet
    await act(async () => undefined);
    expect(screen.queryByText(/Continue reading/)).toBeNull();
  });

  it('shows nothing without an offer', async () => {
    invoke.mockResolvedValue(null);
    render(<PlaceOfferRow works={works} />);
    await act(async () => undefined);
    expect(screen.queryByText(/Continue reading/)).toBeNull();
  });
});
