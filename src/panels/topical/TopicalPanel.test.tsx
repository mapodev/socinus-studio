// @vitest-environment happy-dom
/** QA 0.4.0 round 4: an error of an earlier search does not stay above later results. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../app/store';
import type { PanelProps } from '../registry';

const ov = vi.hoisted(() => ({ naveSearch: vi.fn(), naveTopicsAt: vi.fn(), naveTopic: vi.fn() }));
vi.mock('../../ipc/api', async (orig) => ({ ...(await orig<typeof import('../../ipc/api')>()), inTauri: () => true }));
vi.mock('../../ipc/openviews', async (orig) => {
  const real = await orig<typeof import('../../ipc/openviews')>();
  return { ...real, openViewsApi: { ...real.openViewsApi, ...ov } };
});

const { TopicalPanel } = await import('./TopicalPanel');
const props = () => ({ params: { group: 'A' }, api: { id: 't', title: 't', updateParameters: vi.fn() } }) as unknown as PanelProps;

beforeEach(() => useSettings.setState({ uiLang: 'en' }));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('TopicalPanel', () => {
  it('drops the error once a later search succeeds', async () => {
    ov.naveSearch.mockImplementation(async (q: string) => {
      if (q === 'a') return [{ id: 1, name: 'Faith', refs: 3 }];
      if (q === 'bad') throw 'E_DB';
      return [];
    });
    render(<TopicalPanel {...props()} />);
    const box = await screen.findByRole('searchbox');
    fireEvent.change(box, { target: { value: 'bad' } });
    expect(await screen.findByText('E_DB')).toBeTruthy();
    fireEvent.change(box, { target: { value: 'faith' } });
    await waitFor(() => expect(screen.queryByText('E_DB')).toBeNull());
  });
});
