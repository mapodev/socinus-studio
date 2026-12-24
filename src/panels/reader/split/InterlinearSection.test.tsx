// @vitest-environment happy-dom
/** An interlinear chapter of a pane whose data fails to load says so (QA round 1, finding 18a). */
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../../app/store';

const interlinear = vi.fn();
vi.mock('../../../ipc/reader', async (orig) => ({ ...(await orig<object>()), readerApi: { interlinear: (...a: unknown[]) => interlinear(...a) } }));
vi.mock('../InterlinearView', () => ({ InterlinearView: (p: { interlinear: unknown }) => <div data-il={p.interlinear ? 'full' : 'plain'} /> }));
vi.mock('../words', async (orig) => ({ ...(await orig<object>()), buildLookups: () => ({}), mergeLookups: (a: unknown) => a, alignmentIndex: () => null }));

const { InterlinearSection } = await import('./InterlinearSection');

const flush = () => act(async () => new Promise((r) => setTimeout(r, 10)));
const section = (chapter: number) => <InterlinearSection panelId="r1" version="NES1904" chapter={{ book: 43, chapter }} data={{} as never} title="John" onWordClick={vi.fn()} />;

afterEach(cleanup);

describe('interlinear section of a pane', () => {
  it('shows the plain text with a notice when the interlinear data fails, and drops the notice once it loads', async () => {
    useSettings.getState().setUiLang('en');
    interlinear.mockRejectedValueOnce(new Error('no data'));
    const view = render(section(3));
    await flush();
    expect(view.container.querySelector('[data-il]')?.getAttribute('data-il')).toBe('plain');
    expect(view.container.querySelector('[role="status"]')?.textContent).toBe('The interlinear data could not be loaded; the text is shown without it.');
    interlinear.mockResolvedValueOnce({ words: [], strongs: [], hasAlignments: false, alignments: [] });
    view.rerender(section(4));
    await flush();
    expect(view.container.querySelector('[role="status"]')).toBeNull();
    expect(view.container.querySelector('[data-il]')?.getAttribute('data-il')).toBe('full');
  });
});
