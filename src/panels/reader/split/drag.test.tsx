// @vitest-environment happy-dom
/**
 * Sash drags (QA round 1, finding 16): the move lands on the latest tree, not on the one the drag
 * began with, and a sash that goes mid-drag drops its preview.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { pane, split, type LayoutNode, type SashRect, type SplitNode } from '../../../core/split/layoutTree';
import { useSettings } from '../../../app/store';
import { dragMove } from './SplitView';
import { Sash } from './Sash';

const sash: SashRect = { path: [], index: 0, dir: 'row', savedDir: 'row', at: 300, from: 0, to: 400, length: 600 };
const sizes = (t: LayoutNode) => (t as SplitNode).sizes.map((x) => Number(x.toFixed(6)));

afterEach(cleanup);

describe('sash drags', () => {
  it('applies the move to the latest tree and leaves a split that changed underneath alone', () => {
    const start = split('row', [pane('main'), pane('p2')], [0.5, 0.5]);
    const drag = { sash, delta: 0.1, min: 0.1, panes: 'main,p2' };
    expect(sizes(dragMove(start, drag))).toEqual([0.6, 0.4]);
    // Another size arrived meanwhile (undo): the move is made from there, nothing else is lost.
    const undone = split('row', [pane('main'), pane('p2')], [0.3, 0.7]);
    expect(sizes(dragMove(undone, drag))).toEqual([0.4, 0.6]);
    // A pane was added to the split meanwhile (menu): not the split the drag began on.
    const grown = split('row', [pane('main'), pane('p3'), pane('p2')], [0.4, 0.3, 0.3]);
    expect(dragMove(grown, drag)).toBe(grown);
  });

  it('a sash removed in the middle of a drag ends it without keeping the preview', () => {
    useSettings.getState().setUiLang('en');
    const proto = HTMLElement.prototype as unknown as { setPointerCapture?: () => void; releasePointerCapture?: () => void };
    proto.setPointerCapture ??= () => undefined;
    proto.releasePointerCapture ??= () => undefined;
    const onDrag = vi.fn();
    const onDragEnd = vi.fn();
    const view = render(<Sash sash={sash} percent={50} onDrag={onDrag} onDragEnd={onDragEnd} onStep={vi.fn()} />);
    const el = view.getByRole('separator');
    fireEvent.pointerDown(el, { clientX: 300, button: 0, pointerId: 1 });
    fireEvent.pointerMove(el, { clientX: 360, buttons: 1, pointerId: 1 });
    view.unmount();
    expect(onDragEnd).toHaveBeenCalledTimes(1);
    expect(onDragEnd).toHaveBeenCalledWith(false);
  });
});
