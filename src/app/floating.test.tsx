// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FLOAT_TIP, Floating, insideAny, placeFloating, pointRect, type RectLike } from './floating';

const VIEW = { width: 1000, height: 700 };
const rect = (left: number, top: number, width: number, height: number): RectLike => ({ left, top, right: left + width, bottom: top + height });

describe('placeFloating', () => {
  it('places below the anchor, aligned to its start', () => {
    const p = placeFloating(rect(100, 100, 50, 20), { width: 200, height: 100 }, VIEW);
    expect(p).toEqual({ left: 100, top: 126, side: 'bottom' });
  });

  it('flips above when there is no room below', () => {
    const p = placeFloating(rect(100, 650, 50, 20), { width: 200, height: 100 }, VIEW);
    expect(p.side).toBe('top');
    expect(p.top).toBe(650 - 6 - 100);
  });

  it('keeps the preferred side when the other side has even less room', () => {
    // Tall box, anchor a bit below the middle: 344 px below, 344 px above → stays below, capped.
    const p = placeFloating(rect(100, 350, 50, 0), { width: 200, height: 600 }, VIEW);
    expect(p.side).toBe('bottom');
    expect(p.top).toBe(356);
    expect(p.maxHeight).toBe(700 - 8 - 356);
  });

  it('shifts left at the right window edge and right at the left edge', () => {
    expect(placeFloating(rect(950, 100, 40, 20), { width: 300, height: 50 }, VIEW).left).toBe(1000 - 8 - 300);
    expect(placeFloating(rect(-40, 100, 30, 20), { width: 300, height: 50 }, VIEW).left).toBe(8);
  });

  it('flips a right-side tip to the left near the right edge (chart tooltip)', () => {
    const p = placeFloating(pointRect(900, 300), { width: 200, height: 60 }, VIEW, { side: 'right', align: 'center' });
    expect(p.side).toBe('left');
    expect(p.left).toBe(900 - 6 - 200);
    expect(p.top).toBe(300 - 30);
  });

  it('flips a left-side tip to the right near the left edge (the clipped donut tip)', () => {
    const p = placeFloating(pointRect(40, 300), { width: 200, height: 60 }, VIEW, { side: 'left', align: 'center' });
    expect(p.side).toBe('right');
    expect(p.left).toBe(46);
  });

  it('caps the width when the box is wider than the window (narrow window, 200 % zoom)', () => {
    const narrow = { width: 300, height: 700 };
    const p = placeFloating(rect(10, 10, 20, 20), { width: 420, height: 100 }, narrow);
    expect(p.maxWidth).toBe(300 - 16);
    expect(p.left).toBe(8);
  });

  it('overlaps the anchor rather than shrinking to nothing when neither side has room', () => {
    const short = { width: 1000, height: 200 };
    const p = placeFloating(rect(100, 90, 50, 20), { width: 200, height: 300 }, short);
    expect(p.maxHeight).toBe(200 - 16);
    expect(p.top).toBe(8);
  });

  it('aligns end and center on the cross axis', () => {
    expect(placeFloating(rect(400, 100, 100, 20), { width: 200, height: 50 }, VIEW, { align: 'end' }).left).toBe(300);
    expect(placeFloating(rect(400, 100, 100, 20), { width: 200, height: 50 }, VIEW, { align: 'center' }).left).toBe(350);
  });

  it('mirrors start alignment in right-to-left layouts', () => {
    expect(placeFloating(rect(400, 100, 100, 20), { width: 200, height: 50 }, VIEW, { rtl: true }).left).toBe(300);
  });

  it('never leaves the window, whatever the anchor', () => {
    for (const [x, y] of [[-500, -500], [5000, 5000], [0, 700], [1000, 0]] as const) {
      const p = placeFloating(pointRect(x, y), { width: 250, height: 120 }, VIEW);
      expect(p.left).toBeGreaterThanOrEqual(8);
      expect(p.top).toBeGreaterThanOrEqual(8);
      expect(p.left + 250).toBeLessThanOrEqual(992);
      expect(p.top + 120).toBeLessThanOrEqual(692);
    }
  });
});

describe('Floating', () => {
  beforeEach(() => {
    vi.stubGlobal('innerWidth', 800);
    vi.stubGlobal('innerHeight', 600);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(240);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(80);
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('renders into document.body, outside a clipping panel, and places itself', () => {
    const { getByText, container } = render(
      <div style={{ overflow: 'hidden', width: 50, height: 50 }}>
        <Floating anchor={rect(700, 100, 40, 20)} className="tip">
          tip
        </Floating>
      </div>,
    );
    const el = getByText('tip');
    expect(container.contains(el)).toBe(false);
    expect(el.parentElement).toBe(document.body);
    expect(el.style.position).toBe('fixed');
    expect(el.style.left).toBe(`${800 - 8 - 240}px`);
    expect(el.style.top).toBe('126px');
    expect(el.style.visibility).toBe('');
    expect(el.dataset.side).toBe('bottom');
  });

  it('follows an element anchor given as a ref and matches its width', () => {
    const anchor = document.createElement('div');
    document.body.appendChild(anchor);
    vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue({ ...rect(20, 500, 300, 30), x: 20, y: 500, width: 300, height: 30, toJSON: () => ({}) } as DOMRect);
    const { getByText } = render(
      <Floating anchor={{ current: anchor }} matchWidth>
        list
      </Floating>,
    );
    const el = getByText('list');
    expect(el.style.width).toBe('300px');
    // 70 px below the anchor, 494 above: flips up.
    expect(el.dataset.side).toBe('top');
    expect(el.style.top).toBe(`${500 - 6 - 80}px`);
    anchor.remove();
  });

  it('stays hidden while its element anchor is detached or not displayed (inactive dock tab)', () => {
    const detached = document.createElement('div');
    const { getByText } = render(<Floating anchor={detached}>gone</Floating>);
    expect(getByText('gone').style.visibility).toBe('hidden');
    const shown = document.createElement('div');
    document.body.appendChild(shown);
    // happy-dom lays nothing out: a 0×0 rectangle is what `display: none` gives.
    render(<Floating anchor={{ current: shown }}>none</Floating>);
    expect(getByText('none').style.visibility).toBe('hidden');
    shown.remove();
  });

  it('caps the height and scrolls when the window is too short', () => {
    vi.stubGlobal('innerHeight', 60);
    const { getByText } = render(<Floating anchor={rect(10, 10, 10, 10)}>tall</Floating>);
    const el = getByText('tall');
    expect(el.style.maxHeight).toBe(`${60 - 16}px`);
    expect(el.style.overflowY).toBe('auto');
  });
});

/** DOMRect for getBoundingClientRect mocks. */
const dom = (r: RectLike): DOMRect => ({ ...r, x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top, toJSON: () => ({}) }) as DOMRect;

describe('Floating while open (review fixes)', () => {
  let frames: FrameRequestCallback[] = [];
  /** Runs the pending animation frames (the autoUpdate loop) once. */
  const frame = () =>
    act(() => {
      const due = frames;
      frames = [];
      due.forEach((cb) => cb(0));
    });

  beforeEach(() => {
    frames = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    vi.stubGlobal('innerWidth', 800);
    vi.stubGlobal('innerHeight', 600);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(240);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(80);
  });
  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('follows its anchor after a layout change without a re-render (sash drag, tab switch)', () => {
    const anchor = document.createElement('button');
    document.body.appendChild(anchor);
    let at = rect(100, 100, 40, 20);
    vi.spyOn(anchor, 'getBoundingClientRect').mockImplementation(() => dom(at));
    const { getByText } = render(<Floating anchor={anchor}>pop</Floating>);
    const el = getByText('pop');
    expect(el.style.left).toBe('100px');
    at = rect(300, 200, 40, 20);
    frame();
    expect(el.style.left).toBe('300px');
    expect(el.style.top).toBe('226px');
    // The anchor's panel goes away (dockview detaches inactive tabs): the box hides.
    anchor.remove();
    frame();
    expect(el.style.visibility).toBe('hidden');
  });

  it('hides while the anchor is scrolled out of its scroll container and returns with it', () => {
    const scroller = document.createElement('div');
    scroller.style.overflow = 'auto';
    const anchor = document.createElement('button');
    scroller.appendChild(anchor);
    document.body.appendChild(scroller);
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(dom(rect(0, 100, 400, 300)));
    let at = rect(10, 150, 40, 20);
    vi.spyOn(anchor, 'getBoundingClientRect').mockImplementation(() => dom(at));
    const { getByText } = render(<Floating anchor={{ current: anchor }}>pop</Floating>);
    const el = getByText('pop');
    expect(el.style.visibility).toBe('');
    at = rect(10, 40, 40, 20); // above the container's top edge at 100
    frame();
    expect(el.style.visibility).toBe('hidden');
    at = rect(10, 160, 40, 20);
    frame();
    expect(el.style.visibility).toBe('');
  });

  it('stacks popovers below modal dialogs and tooltips above them', () => {
    const { getByText } = render(
      <>
        <Floating anchor={rect(0, 0, 10, 10)}>popover</Floating>
        <Floating anchor={rect(0, 0, 10, 10)} zIndex={FLOAT_TIP}>
          tip
        </Floating>
      </>,
    );
    // Above floating dock groups (997), below the palette (1000) and settings (1100).
    expect(getByText('popover').style.zIndex).toBe('998');
    expect(Number(getByText('tip').style.zIndex)).toBeGreaterThan(1100);
  });

  it('continues the tab order behind the anchor and returns to the trigger with Shift+Tab', () => {
    const before = document.createElement('button');
    const anchor = document.createElement('span');
    const trigger = document.createElement('button');
    const after = document.createElement('button');
    anchor.appendChild(trigger);
    document.body.append(before, anchor, after);
    vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue(dom(rect(10, 10, 30, 20)));
    const { getByText } = render(
      <Floating anchor={anchor}>
        <button type="button">first</button>
        <button type="button">last</button>
      </Floating>,
    );
    const last = getByText('last');
    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(document.activeElement).toBe(after);
    const first = getByText('first');
    first.focus();
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(trigger);
    // Inside the box Tab is left to the browser.
    first.focus();
    fireEvent.keyDown(first, { key: 'Tab' });
    expect(document.activeElement).toBe(first);
  });

  it('reads right-to-left from the anchor, not from the box in body', () => {
    const anchor = document.createElement('div');
    anchor.style.direction = 'rtl';
    document.body.appendChild(anchor);
    vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue(dom(rect(400, 100, 200, 20)));
    const { getByText } = render(<Floating anchor={anchor}>rtl</Floating>);
    // Start alignment in RTL: the box's right edge meets the anchor's right edge (600).
    expect(getByText('rtl').style.left).toBe(`${600 - 240}px`);
  });

  it('drops its scroll cap again when the window grows', () => {
    vi.stubGlobal('innerHeight', 60);
    const { getByText } = render(<Floating anchor={rect(10, 10, 10, 10)}>cap</Floating>);
    const el = getByText('cap');
    expect(el.style.overflowY).toBe('auto');
    vi.stubGlobal('innerHeight', 600);
    frame();
    expect(el.style.maxHeight).toBe('');
    expect(el.style.overflowY).toBe('');
  });
});

describe('insideAny', () => {
  it('checks several roots, ignoring missing ones', () => {
    const a = document.createElement('div');
    const b = document.createElement('div');
    const child = document.createElement('span');
    b.appendChild(child);
    expect(insideAny(child, a, null, b)).toBe(true);
    expect(insideAny(child, a, undefined)).toBe(false);
    expect(insideAny(null, a)).toBe(false);
  });
});
