// @vitest-environment happy-dom
/**
 * A companion pane of the split view names its edition on its scroll element (`data-live-edition`),
 * as the main reader does: selected verses dragged from pane 2 or 3 onto "On air" or the Live Studio
 * then carry their verses (live/content/drag.ts `editionOf`; QA round 2, finding 10).
 */
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../ipc/api', async (orig) => {
  const m = await orig<typeof import('../../../ipc/api')>();
  return { ...m, api: { ...m.api, listBooks: vi.fn(() => Promise.resolve([])) } };
});

const { CompanionPane } = await import('./CompanionPane');

afterEach(cleanup);

describe('companion pane', () => {
  it('names its edition for selections dragged out of it', async () => {
    const books = vi.fn();
    const { container } = render(
      <CompanionPane
        id="p2"
        panelId="r1"
        source="ELB1905"
        mode="read"
        lang="de"
        center={null}
        jump={null}
        group={null}
        grammarFilters={undefined}
        onCenter={vi.fn()}
        onBooks={books}
        register={vi.fn()}
        go={vi.fn()}
        ctxHost={vi.fn()}
        findTick={0}
        ariaLabel="Pane 2"
        diff={null}
      />,
    );
    await waitFor(() => expect(books).toHaveBeenCalled());
    const scroll = container.querySelector<HTMLElement>('.sv-scroll')!;
    expect(scroll.dataset.liveEdition).toBe('ELB1905');
  });
});
