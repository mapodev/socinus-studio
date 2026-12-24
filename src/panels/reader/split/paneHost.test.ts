// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';

const openPanel = vi.fn();
vi.mock('../../../app/workspaceApi', () => ({ openPanel: (...a: unknown[]) => openPanel(...a) }));
const { paneHost, mainShows } = await import('./paneHost');

function main() {
  return { group: 'A' as const, mode: 'read' as const, setMode: vi.fn(), select: vi.fn(), showRail: vi.fn(), openTool: vi.fn(), message: vi.fn(), highlights: [], go: vi.fn(), pick: vi.fn() };
}

function setup(canon: number | null, inMain: boolean) {
  const scroll = document.createElement('div');
  if (inMain) scroll.innerHTML = `<span data-canon="${canon}"></span>`;
  const m = main();
  const run = vi.fn();
  const host = paneHost({
    id: 'p2',
    n: 2,
    cfg: { source: 'LUT1912', mode: 'read', coupled: true },
    group: 'A',
    main: m,
    mainScroll: scroll,
    mainPassage: { book: 43, chapter: 3 },
    canon,
    maximised: false,
    run,
    toggleCoupled: vi.fn(),
    toggleMaximise: vi.fn(),
    pick: vi.fn(),
  });
  return { host, m, run };
}

describe('context-menu host of a companion pane', () => {
  it('mode switches act on the pane; the parallel mode is the main pane’s', () => {
    const { host, run } = setup(43003016, false);
    host.setMode('interlinear');
    host.setMode('parallel');
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith({ kind: 'mode', pane: 'p2', mode: 'interlinear' });
  });

  it('a verse the main pane shows: the selection tools take it there', () => {
    const { host, m } = setup(43003016, true);
    expect(host.pane?.inMain).toBe(true);
    host.select([43003016, 43003017]);
    host.openTool('note');
    expect(m.select).toHaveBeenCalledWith([43003016, 43003017]);
    expect(m.openTool).toHaveBeenCalledWith('note');
    host.showRail();
    expect(m.showRail).toHaveBeenCalled();
  });

  it('a verse the main pane does not show: the rail opens as a panel, no main-pane tool', () => {
    openPanel.mockClear();
    const { host, m } = setup(45001001, false);
    expect(host.pane?.inMain).toBe(false);
    host.openTool('note');
    expect(m.openTool).not.toHaveBeenCalled();
    host.showRail();
    expect(m.showRail).not.toHaveBeenCalled();
    expect(openPanel).toHaveBeenCalledWith('context', { group: 'A', version: 'LUT1912', canonId: 45001001 }, { reuse: true });
  });

  it('pane items: sync this pane and close it run as split actions', () => {
    const { host, run } = setup(null, false);
    expect(host.pane?.n).toBe(2);
    host.pane?.syncThis();
    host.pane?.close();
    expect(run).toHaveBeenCalledWith({ kind: 'syncThis', pane: 'p2' });
    expect(run).toHaveBeenCalledWith({ kind: 'close', pane: 'p2' });
  });

  it('in continuous scroll only the main pane\'s current chapter counts, not a neighbour chapter', () => {
    const scroll = document.createElement('div');
    scroll.innerHTML = '<section data-cs="43:3"><span data-canon="43003005"></span></section><section data-cs="43:4"><span data-canon="43004005"></span></section>';
    const john3 = { book: 43, chapter: 3 };
    expect(mainShows(scroll, john3, 43003005)).toBe(true);
    // John 4:5 is drawn below (preloaded) but the main pane shows John 3: its tools cannot take it.
    expect(mainShows(scroll, john3, 43004005)).toBe(false);
    expect(mainShows(scroll, { book: 43, chapter: 4 }, 43004005)).toBe(true);
    expect(mainShows(scroll, john3, null)).toBe(false);
    expect(mainShows(null, john3, 43003005)).toBe(false);
  });
});
