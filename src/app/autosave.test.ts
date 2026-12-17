import { describe, expect, it } from 'vitest';
import { createAutosave, createOwnEcho, DELAY_MS, ECHO_MS, MAX_WAIT_MS } from './autosave';

/** Deterministic clock: timers fire when `advance` passes their due time. */
function fakeTimers() {
  let now = 0;
  let next = 1;
  const due = new Map<number, { at: number; fn: () => void }>();
  return {
    set: (fn: () => void, ms: number) => {
      const id = next++;
      due.set(id, { at: now + ms, fn });
      return id;
    },
    clear: (h: unknown) => void due.delete(h as number),
    now: () => now,
    async advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const first = [...due.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (!first || first[1].at > end) break;
        due.delete(first[0]);
        now = first[1].at;
        first[1].fn();
        await Promise.resolve();
        await Promise.resolve();
      }
      now = end;
    },
  };
}

describe('autosave', () => {
  it('saves once after a pause', async () => {
    const timers = fakeTimers();
    let saves = 0;
    const a = createAutosave(() => void saves++, timers);
    a.touch();
    a.touch();
    await timers.advance(DELAY_MS - 1);
    expect(saves).toBe(0);
    await timers.advance(1);
    expect(saves).toBe(1);
    expect(a.pending()).toBe(false);
  });

  it('continuous typing is written at least every MAX_WAIT_MS', async () => {
    const timers = fakeTimers();
    const saveTimes: number[] = [];
    const a = createAutosave(() => void saveTimes.push(timers.now()), timers);
    for (let t = 0; t < 10_000; t += 50) {
      a.touch();
      await timers.advance(50);
    }
    expect(saveTimes.length).toBeGreaterThanOrEqual(10_000 / MAX_WAIT_MS - 1);
    const gaps = saveTimes.slice(1).map((t, i) => t - (saveTimes[i] ?? 0));
    expect(Math.max(...gaps)).toBeLessThanOrEqual(MAX_WAIT_MS);
  });

  it('a kill at any moment loses at most one second of typing', async () => {
    const timers = fakeTimers();
    const keys: number[] = [];
    // The database holds every keystroke up to this time.
    let persistedUpTo = -1;
    const a = createAutosave(() => {
      persistedUpTo = keys[keys.length - 1] ?? -1;
    }, timers);
    let worst = 0;
    // Irregular typing with pauses; after every 5 ms step, what would a kill lose?
    const pattern = [30, 120, 40, 900, 60, 60, 2000, 10, 10, 10, 450, 75, 5, 5, 5, 5];
    for (let i = 0; i < 500; i++) {
      keys.push(timers.now());
      a.touch();
      for (let s = 0; s < (pattern[i % pattern.length] ?? 5); s += 5) {
        await timers.advance(5);
        const oldestLost = keys.find((k) => k > persistedUpTo);
        if (oldestLost != null) worst = Math.max(worst, timers.now() - oldestLost);
      }
    }
    expect(worst).toBeLessThanOrEqual(MAX_WAIT_MS);
    expect(MAX_WAIT_MS).toBeLessThan(1000);
  });

  it('flush writes at once and cancel drops pending edits', async () => {
    const timers = fakeTimers();
    let saves = 0;
    const a = createAutosave(() => void saves++, timers);
    a.touch();
    await a.flush();
    expect(saves).toBe(1);
    await a.flush();
    expect(saves).toBe(1);
    a.touch();
    a.cancel();
    await timers.advance(MAX_WAIT_MS * 2);
    expect(saves).toBe(1);
  });

  it('saves never overlap', async () => {
    const timers = fakeTimers();
    let active = 0;
    let maxActive = 0;
    let saves = 0;
    const releases: (() => void)[] = [];
    const a = createAutosave(
      () =>
        new Promise<void>((resolve) => {
          active++;
          saves++;
          maxActive = Math.max(maxActive, active);
          releases.push(() => {
            active--;
            resolve();
          });
        }),
      timers,
    );
    const tick = async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    };
    a.touch();
    const first = a.flush();
    await tick();
    a.touch();
    const second = a.flush();
    await tick();
    expect(releases.length).toBe(1);
    releases[0]?.();
    await first;
    await tick();
    expect(releases.length).toBe(2);
    releases[1]?.();
    await second;
    expect(maxActive).toBe(1);
    expect(saves).toBe(2);
  });
});

describe('createOwnEcho', () => {
  it('swallows one change event per own save, while it runs and shortly after', () => {
    let now = 0;
    const echo = createOwnEcho(() => now);
    expect(echo.isEcho()).toBe(false);
    echo.start();
    expect(echo.isEcho()).toBe(true); // event before the save resolved
    echo.done(true);
    expect(echo.isEcho()).toBe(false); // a second event is a change elsewhere
    echo.start();
    echo.done(true);
    now += ECHO_MS - 1;
    expect(echo.isEcho()).toBe(true); // event after the save resolved
  });

  it('expects nothing from failed saves and forgets echoes that never came', () => {
    let now = 0;
    const echo = createOwnEcho(() => now);
    echo.start();
    echo.done(false);
    expect(echo.isEcho()).toBe(false);
    echo.start();
    echo.done(true);
    now += ECHO_MS + 1;
    expect(echo.isEcho()).toBe(false);
    expect(echo.isEcho()).toBe(false);
  });
});
