/**
 * Audit 0.4.2: closing one window (⌘W, close button) writes that window's pending edits first.
 * Rust holds the close and sends `window-will-close` to this window only; the page writes and
 * answers like in the quit round.
 */
import { describe, expect, it, vi } from 'vitest';

const ipc = vi.hoisted(() => ({ here: new Map<string, () => void>(), all: [] as (() => void)[], ready: 0 }));

vi.mock('../ipc/api', async (original) => ({
  ...(await original<typeof import('../ipc/api')>()),
  inTauri: () => true,
  listenWillQuit: async (cb: () => void) => {
    ipc.all.push(cb);
    return () => undefined;
  },
  listenHere: async (event: string, cb: () => void) => {
    ipc.here.set(event, cb);
    return () => void ipc.here.delete(event);
  },
  quitReady: async () => void ipc.ready++,
}));

const { createAutosave, flushOnHide } = await import('./autosave');
const { startQuitSave, WILL_CLOSE_EVENT } = await import('./quitSave');

describe('startQuitSave', () => {
  it('writes the pending edits and answers when this window is about to close', async () => {
    const saved: string[] = [];
    const save = createAutosave(async () => void saved.push('last words'), { set: () => 0, clear: () => undefined, now: () => 0 });
    const stopHide = flushOnHide(save);
    const stop = startQuitSave();
    await vi.waitFor(() => expect(ipc.here.has(WILL_CLOSE_EVENT)).toBe(true));
    expect(ipc.all).toHaveLength(1);
    save.touch();
    ipc.here.get(WILL_CLOSE_EVENT)?.();
    await vi.waitFor(() => expect(ipc.ready).toBe(1));
    expect(saved).toEqual(['last words']);
    stop();
    stopHide();
    expect(ipc.here.has(WILL_CLOSE_EVENT)).toBe(false);
  });
});
