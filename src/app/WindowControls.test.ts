/** A live resize asks for the window state once it settles, not once per frame. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { coalesce, RESIZE_SETTLE_MS } from './WindowControls';

describe('coalesce', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('runs once after a burst of resize events', async () => {
    const run = vi.fn(async () => undefined);
    const c = coalesce(run, RESIZE_SETTLE_MS);
    for (let frame = 0; frame < 120; frame++) {
      c.trigger();
      await vi.advanceTimersByTimeAsync(8);
    }
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(RESIZE_SETTLE_MS);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('never runs twice at once and catches up on a trigger during a run', async () => {
    let finish: (() => void) | undefined;
    let active = 0;
    let most = 0;
    const run = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          active++;
          most = Math.max(most, active);
          finish = () => {
            active--;
            resolve();
          };
        }),
    );
    const c = coalesce(run, 10);
    c.trigger();
    await vi.advanceTimersByTimeAsync(10);
    expect(run).toHaveBeenCalledTimes(1);
    c.trigger();
    await vi.advanceTimersByTimeAsync(10);
    expect(run).toHaveBeenCalledTimes(1);
    finish!();
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(2);
    finish!();
    await vi.advanceTimersByTimeAsync(0);
    expect(most).toBe(1);
  });

  it('does nothing after cancel', async () => {
    const run = vi.fn(async () => undefined);
    const c = coalesce(run, 10);
    c.trigger();
    c.cancel();
    c.trigger();
    await vi.advanceTimersByTimeAsync(50);
    expect(run).not.toHaveBeenCalled();
  });
});
