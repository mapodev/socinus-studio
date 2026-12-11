// @vitest-environment happy-dom
/** QA 0.4.0 round 4: a harmony the user picks stays, even while the linked verse is in the other one. */
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLinks, useSettings } from '../../app/store';
import type { PanelProps } from '../registry';

const views = vi.hoisted(() => ({ harmonySections: vi.fn() }));
vi.mock('../../ipc/openviews', async (orig) => ({ ...(await orig<typeof import('../../ipc/openviews')>()), openViewsApi: views }));

const { SynopsisPanel } = await import('./SynopsisPanel');

function panel(params: Record<string, unknown>) {
  const api = { id: 's', title: 's', updateParameters: vi.fn() };
  const props = () => ({ params, api }) as unknown as PanelProps;
  api.updateParameters.mockImplementation((p: Record<string, unknown>) => {
    params = p;
  });
  return { api, props, params: () => params };
}

beforeEach(() => {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  useSettings.setState({ uiLang: 'en' });
  views.harmonySections.mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('SynopsisPanel', () => {
  it('keeps the harmony the user picked while the reader stays on a Gospel verse', async () => {
    act(() => useLinks.getState().setPassage('A', { book: 41, chapter: 10, verse: 18 }));
    const p = panel({ group: 'A', harmony: 'robertson-harmony' });
    const view = render(<SynopsisPanel {...p.props()} />);
    await waitFor(() => expect(views.harmonySections).toHaveBeenCalledWith('robertson-harmony'));
    // The user switches to Samuel/Kings: the sections of that harmony load …
    p.api.updateParameters({ ...p.params(), harmony: 'crockett-harmony', section: null });
    view.rerender(<SynopsisPanel {...p.props()} />);
    await waitFor(() => expect(views.harmonySections).toHaveBeenCalledWith('crockett-harmony'));
    await act(async () => {});
    // … and the panel does not switch back to the Gospels.
    expect(p.params().harmony).toBe('crockett-harmony');
  });

  it('follows the verse into the other harmony when the verse changes', async () => {
    act(() => useLinks.getState().setPassage('A', { book: 41, chapter: 10, verse: 18 }));
    const p = panel({ group: 'A', harmony: 'robertson-harmony' });
    const view = render(<SynopsisPanel {...p.props()} />);
    await waitFor(() => expect(views.harmonySections).toHaveBeenCalled());
    act(() => useLinks.getState().setPassage('A', { book: 11, chapter: 1, verse: 1 }));
    view.rerender(<SynopsisPanel {...p.props()} />);
    await waitFor(() => expect(p.params().harmony).toBe('crockett-harmony'));
  });
});
