// @vitest-environment happy-dom
/** The crash notice shows in every restored window; dismissing it in one hides it in all. */
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const bus = vi.hoisted(() => ({ dismissed: [] as (() => void)[], dismissCalls: 0 }));

vi.mock('../../ipc/api', async (orig) => ({ ...(await orig<typeof import('../../ipc/api')>()), inTauri: () => true }));
vi.mock('../../ipc/crash', () => ({
  crashApi: {
    previous: async () => ({ unclean: true, panic: null }),
    dismiss: async () => {
      bus.dismissCalls++;
      for (const cb of bus.dismissed) cb();
    },
    onDismissed: async (cb: () => void) => {
      bus.dismissed.push(cb);
      return () => {
        bus.dismissed = bus.dismissed.filter((c) => c !== cb);
      };
    },
  },
}));

const { CrashNotice } = await import('./CrashNotice');

afterEach(cleanup);

describe('CrashNotice', () => {
  it('hides the strip of every window when one dismisses it', async () => {
    const one = render(<CrashNotice />);
    const two = render(<CrashNotice />);
    await act(async () => undefined);
    expect(one.container.querySelector('.crash-strip')).not.toBeNull();
    expect(two.container.querySelector('.crash-strip')).not.toBeNull();
    const close = one.container.querySelectorAll<HTMLButtonElement>('.crash-strip button')[1]!;
    await act(async () => close.click());
    expect(bus.dismissCalls).toBe(1);
    expect(one.container.querySelector('.crash-strip')).toBeNull();
    expect(two.container.querySelector('.crash-strip')).toBeNull();
  });

  it('stops listening when unmounted', async () => {
    const view = render(<CrashNotice />);
    await act(async () => undefined);
    const before = bus.dismissed.length;
    view.unmount();
    expect(bus.dismissed.length).toBe(before - 1);
  });
});
