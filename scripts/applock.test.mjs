import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { acquireLock } from './applock.mjs';

const base = mkdtempSync(join(tmpdir(), 'applock-'));
afterEach(() => rmSync(join(base, 'l'), { recursive: true, force: true }));

describe('acquireLock', () => {
  it('creates the lock directory and release removes it (twice is fine)', async () => {
    const dir = join(base, 'l');
    const release = await acquireLock(dir);
    expect(existsSync(dir)).toBe(true);
    release();
    release();
    expect(existsSync(dir)).toBe(false);
  });
  it('waits while held and takes over after release', async () => {
    const dir = join(base, 'l');
    const first = await acquireLock(dir);
    let waiting = 0;
    const second = acquireLock(dir, { pollMs: 10, timeoutMs: 2000, onWait: () => (waiting += 1) });
    setTimeout(first, 60);
    const release = await second;
    expect(waiting).toBe(1);
    expect(existsSync(dir)).toBe(true);
    release();
    expect(existsSync(dir)).toBe(false);
  });
  it('times out without touching a lock held by someone else', async () => {
    const dir = join(base, 'l');
    const held = await acquireLock(dir);
    await expect(acquireLock(dir, { pollMs: 10, timeoutMs: 50 })).rejects.toThrow(/still held/);
    expect(existsSync(dir)).toBe(true);
    held();
  });
});
