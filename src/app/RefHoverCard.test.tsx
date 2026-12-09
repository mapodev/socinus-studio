// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RefHoverHost, refAttrs } from './RefHoverCard';

vi.mock('../ipc/api', async (orig) => {
  const real = await orig<typeof import('../ipc/api')>();
  return { ...real, api: { ...real.api, passageText: vi.fn(async () => []) } };
});

/** The card is portalled into body; it is the only element with this class. */
const card = () => document.querySelector<HTMLElement>('.rh-card');

describe('RefHoverHost', () => {
  let frames: FrameRequestCallback[] = [];
  /** Runs the pending animation frames (the Floating autoUpdate loop) once. */
  const frame = () =>
    act(() => {
      const due = frames;
      frames = [];
      due.forEach((cb) => cb(0));
    });

  beforeEach(() => {
    vi.useFakeTimers();
    frames = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(240);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(80);
  });
  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** A focused reference link at `top`; returns the link and a setter for its position. */
  function showFor(top: number) {
    render(<RefHoverHost />);
    const link = document.createElement('button');
    for (const [k, v] of Object.entries(refAttrs(51_002_016, 51_002_016, 'A'))) link.setAttribute(k, v);
    let y = top;
    link.getBoundingClientRect = () => ({ left: 100, right: 160, top: y, bottom: y + 20, x: 100, y, width: 60, height: 20, toJSON: () => ({}) }) as DOMRect;
    document.body.appendChild(link);
    act(() => {
      link.focus();
      fireEvent.focusIn(link);
      vi.advanceTimersByTime(500);
    });
    return { link, move: (to: number) => (y = to) };
  }

  it('follows its reference when the layout moves it, instead of staying where it opened', () => {
    const { move } = showFor(100);
    expect(card()).not.toBeNull();
    expect(card()!.style.top).toBe(`${100 + 20 + 6}px`);
    move(300);
    frame();
    expect(card()!.style.top).toBe(`${300 + 20 + 6}px`);
  });

  it('hides when the reference disappears (section change, closed panel)', () => {
    const { link } = showFor(100);
    link.remove();
    frame();
    expect(card()!.style.visibility).toBe('hidden');
  });

  it('closes on any scroll outside the card, not only the wheel', () => {
    showFor(100);
    expect(card()).not.toBeNull();
    const pane = document.createElement('div');
    document.body.appendChild(pane);
    act(() => {
      pane.dispatchEvent(new Event('scroll'));
    });
    expect(card()).toBeNull();
  });

  it('closes when the reference loses focus', () => {
    const { link } = showFor(100);
    act(() => {
      fireEvent.focusOut(link);
      vi.advanceTimersByTime(400);
    });
    expect(card()).toBeNull();
  });
});
