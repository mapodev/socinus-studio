// @vitest-environment happy-dom
/**
 * App audit round 2 (output): a preview that finishes while a save runs must not enable Save and
 * Print again — a second click would typeset the whole document and count the export twice.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../app/store';
import { timingScale } from '../../testing/budget';
import type { PanelProps } from '../registry';

const h = vi.hoisted(() => ({ render: vi.fn(), pick: vi.fn(), save: vi.fn() }));
vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<typeof import('../../ipc/api')>();
  return {
    ...real,
    inTauri: () => true,
    api: { ...real.api, listVersions: async () => [], pdfRender: h.render, pickSaveTarget: h.pick, pdfSave: h.save },
  };
});

const { PdfPanel } = await import('./PdfPanel');
const props = () =>
  ({ params: { group: 'A', passages: 'Joh 3,16', version: 'LUT1912' }, api: { id: 'p', title: 'p', updateParameters: vi.fn() } }) as unknown as PanelProps;
const page = { svgPages: [], pageCount: 1 };

beforeEach(() => {
  useSettings.setState({ uiLang: 'en' });
  h.render.mockResolvedValue(page);
  h.pick.mockResolvedValue({ ticket: 't', path: '/tmp/x.pdf' });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('PdfPanel', () => {
  it('keeps Save and Print disabled while a save runs, even when a preview finishes', async () => {
    let finishSave = () => {};
    h.save.mockImplementation(() => new Promise((r) => (finishSave = () => r({ path: '/tmp/x.pdf', pageCount: 1 }))));
    render(<PdfPanel {...props()} />);
    const saveButton = (await screen.findByRole('button', { name: /Save as PDF/ })) as HTMLButtonElement;
    await waitFor(() => expect(saveButton.disabled).toBe(false));
    await waitFor(() => expect(h.render).toHaveBeenCalledTimes(1), { timeout: 2000 * timingScale() });
    fireEvent.click(saveButton);
    await waitFor(() => expect(h.save).toHaveBeenCalledTimes(1));
    // An edit typesets a new preview, which finishes while the save still runs.
    fireEvent.click(screen.getByLabelText('Table of contents'));
    await waitFor(() => expect(h.render.mock.calls.length).toBeGreaterThanOrEqual(2), { timeout: 2000 * timingScale() });
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    expect(saveButton.disabled).toBe(true);
    expect((screen.getByRole('button', { name: /Print/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(saveButton);
    expect(h.pick).toHaveBeenCalledTimes(1);
    await act(async () => finishSave());
    await waitFor(() => expect(saveButton.disabled).toBe(false));
  });

  it('stops showing "Rendering…" when the form becomes invalid during a preview', async () => {
    let finish = () => {};
    h.render.mockImplementation(() => new Promise((r) => (finish = () => r(page))));
    render(<PdfPanel {...props()} />);
    await waitFor(() => expect(h.render).toHaveBeenCalledTimes(1), { timeout: 2000 * timingScale() });
    const preview = screen.getByLabelText('Preview');
    expect(preview.getAttribute('aria-busy')).toBe('true');
    // An edit schedules the next preview, then the passages become empty before it starts.
    fireEvent.click(screen.getByLabelText('Table of contents'));
    fireEvent.change(screen.getByDisplayValue('Joh 3,16'), { target: { value: '' } });
    await act(async () => finish());
    await act(async () => new Promise((r) => setTimeout(r, 600 * timingScale())));
    expect(preview.getAttribute('aria-busy')).toBe('false');
    expect(h.render).toHaveBeenCalledTimes(1);
  });
});
