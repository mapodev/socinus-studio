// @vitest-environment happy-dom
/**
 * The catalogue of the Mac App Store edition (plan 1.0.0 AB5, §2.5): Rust answers `hint`, so the tab
 * shows only the sentence about socinianism.com — no shop button, no product links, no price, no
 * "buy" — and marks the editions not in the library as such. The link mode of the other builds is
 * tested with the panel (AudiobooksPanel.test.tsx).
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AudiobookCatalogItem, AudiobookItem } from '../../ipc/api';

const shop = vi.hoisted(() => ({ mode: vi.fn(() => Promise.resolve('hint')), open: vi.fn() }));
vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<typeof import('../../ipc/api')>();
  return { ...real, inTauri: () => true, audiobookShopApi: { ...real.audiobookShopApi, ...shop } };
});

const { Catalogue } = await import('./Catalogue');
const { useSettings } = await import('../../app/store');

const catalog = [
  { id: 'rakower-katechismus:de', workId: 'rakower-katechismus', rank: 1, workSlug: 'rakower-katechismus', lang: 'de', title: 'Rakower Katechismus', author: 'Valentin Schmalz', durationSec: 33_840, payhipId: 'b/mstL7', cover: 'rakower-katechismus-de.jpg', owned: null },
  { id: 'rakower-katechismus:en', workId: 'rakower-katechismus', rank: 1, workSlug: 'rakower-katechismus', lang: 'en', title: 'Racovian Catechism', author: 'Valentin Schmalz', durationSec: 30_000, payhipId: 'b/aRzVd', cover: 'rakower-katechismus-en.jpg', owned: 'b1' },
] as AudiobookCatalogItem[];
const owned = [{ id: 'b1', catalogId: 'rakower-katechismus:en' }] as AudiobookItem[];

afterEach(cleanup);

describe('catalogue of the Mac App Store edition', () => {
  it('shows only the hint, without links, prices or "buy"', async () => {
    useSettings.setState({ uiLang: 'en' });
    const open = vi.fn();
    render(<Catalogue catalog={catalog} books={owned} onOpenBook={open} />);
    expect(await screen.findByText('Audiobooks of Socinianism – more at socinianism.com')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /shop/i })).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('Not in your library')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/payhip|€|\$|buy|kauf/i);
    // The edition in the library still opens there.
    fireEvent.click(screen.getByRole('button', { name: /In your library/ }));
    expect(open).toHaveBeenCalledWith('b1');
    expect(shop.open).not.toHaveBeenCalled();
  });

  it('says the hint in German and Polish', async () => {
    useSettings.setState({ uiLang: 'de' });
    render(<Catalogue catalog={catalog} books={[]} onOpenBook={() => undefined} />);
    expect(await screen.findByText('Hörbücher von Socinianism – mehr auf socinianism.com')).toBeTruthy();
    cleanup();
    useSettings.setState({ uiLang: 'pl' });
    render(<Catalogue catalog={catalog} books={[]} onOpenBook={() => undefined} />);
    expect(await screen.findByText('Audiobooki Socinianism – więcej na socinianism.com')).toBeTruthy();
  });
});
