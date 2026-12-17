import { describe, expect, it } from 'vitest';
import { LoadBackoff, RETRY_MS } from './loadBackoff';

describe('LoadBackoff', () => {
  it('lets a section through that never failed', () => {
    expect(new LoadBackoff().blocked(7, 0)).toBe(false);
  });

  it('holds a failed section back instead of asking again on the next scroll frame', () => {
    const b = new LoadBackoff();
    b.fail(7, new Error('io'), 1_000);
    expect(b.blocked(7, 1_016)).toBe(true);
    expect(b.blocked(8, 1_016)).toBe(false);
    expect(b.blocked(7, 1_000 + RETRY_MS - 1)).toBe(true);
    expect(b.blocked(7, 1_000 + RETRY_MS)).toBe(false);
  });

  it('waits out the minutes of a reading pause', () => {
    const b = new LoadBackoff();
    b.fail(7, '[read-pause:3] Reading pause: wait.', 0);
    expect(b.blocked(7, 2 * 60_000)).toBe(true);
    expect(b.blocked(7, 3 * 60_000)).toBe(false);
  });

  it('a pause of zero minutes still waits a minute', () => {
    const b = new LoadBackoff();
    b.fail(7, '[read-pause:0] Reading pause.', 0);
    expect(b.blocked(7, 30_000)).toBe(true);
  });

  it('forgets every failure when the user acts', () => {
    const b = new LoadBackoff();
    b.fail(7, '[read-pause:5] x', 0);
    b.clear();
    expect(b.blocked(7, 1)).toBe(false);
  });
});
