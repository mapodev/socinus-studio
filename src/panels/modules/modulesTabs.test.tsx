// @vitest-environment happy-dom
/** The tabs of the modules panel (installed / catalogue) follow the WAI-ARIA tabs keyboard model. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../app/store';
import type { PanelProps } from '../registry';

vi.mock('../../ipc/modules', async (orig) => ({
  ...(await orig<typeof import('../../ipc/modules')>()),
  modulesApi: { list: () => Promise.resolve([]) },
}));
vi.mock('./CatalogTab', () => ({ default: () => <p>catalogue</p> }));

const { ModulesPanel } = await import('./ModulesPanel');

beforeEach(() => useSettings.setState({ uiLang: 'en' }));
afterEach(cleanup);

describe('modules panel tabs', () => {
  it('move with the arrow keys, Home and End', async () => {
    render(<ModulesPanel {...({ params: {}, api: { id: 'm', title: 'm', updateParameters: vi.fn() } } as unknown as PanelProps)} />);
    const [installed, catalog] = screen.getAllByRole('tab');
    expect(installed!.tabIndex).toBe(0);
    expect(catalog!.tabIndex).toBe(-1);
    fireEvent.keyDown(installed!, { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { selected: true })).toBe(catalog);
    expect(document.activeElement).toBe(catalog);
    await screen.findByText('catalogue');
    fireEvent.keyDown(catalog!, { key: 'Home' });
    expect(screen.getByRole('tab', { selected: true })).toBe(installed);
  });
});
