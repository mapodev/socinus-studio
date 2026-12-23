// @vitest-environment happy-dom
/** "Busy" from the catalogue names the running download, not the search index the same code stands for elsewhere. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { UiLang } from '../../app/i18n';
import { useSettings } from '../../app/store';
import './texts';
import './indexTexts';

const BUSY = new Error('[module:busy] a catalogue download is already running');
vi.mock('../../ipc/api', async (orig) => ({ ...(await orig<typeof import('../../ipc/api')>()), inTauri: () => true }));
vi.mock('../../ipc/modules', async (orig) => ({ ...(await orig<typeof import('../../ipc/modules')>()), modulesApi: { list: () => Promise.resolve([]) } }));
vi.mock('../../ipc/catalog', async (orig) => ({
  ...(await orig<typeof import('../../ipc/catalog')>()),
  catalogApi: {
    list: () => Promise.resolve({ entries: [], sources: [], refreshed: false, errors: [] }),
    refresh: () => Promise.reject(BUSY),
    onProgress: () => Promise.resolve(() => undefined),
  },
}));

const { default: CatalogTab } = await import('./CatalogTab');

afterEach(cleanup);

it.each([
  ['de', 'Liste aktualisieren', 'Es läuft schon ein Download aus dem Katalog.'],
  ['en', 'Update list', 'A catalogue download is already running.'],
  ['pl', 'Aktualizuj listę', 'Pobieranie z katalogu już trwa.'],
] as [UiLang, string, string][])('says so in %s', async (uiLang, button, text) => {
  useSettings.setState({ uiLang });
  render(<CatalogTab hidden={false} />);
  fireEvent.click(await screen.findByRole('button', { name: button }));
  expect(await screen.findByText(text)).toBeTruthy();
});
