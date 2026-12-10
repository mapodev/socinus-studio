/**
 * Directory lock for "at most one app instance on this machine": `mkdir` is atomic, `rmdir` releases.
 * `acquireLock` waits (polling) until the lock is free or the timeout is over, and returns a
 * `release` function; the lock is also released on exit, error and SIGINT/SIGTERM/SIGHUP.
 */
import { mkdirSync, rmdirSync } from 'node:fs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function acquireLock(dir, { timeoutMs = 3_600_000, pollMs = 5_000, onWait } = {}) {
  const until = Date.now() + timeoutMs;
  for (let waited = false; ; waited = true) {
    try {
      mkdirSync(dir);
      break;
    } catch (e) {
      if (e?.code !== 'EEXIST') throw e;
      if (Date.now() >= until) throw new Error(`app lock ${dir} still held after ${timeoutMs} ms`);
      if (!waited) onWait?.(dir);
      await sleep(pollMs);
    }
  }
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    try {
      rmdirSync(dir);
    } catch {
      /* already gone */
    }
    process.off('exit', release);
    for (const s of signals) process.off(s, onSignal);
  };
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  const onSignal = (s) => {
    release();
    process.kill(process.pid, s);
  };
  process.on('exit', release);
  for (const s of signals) process.on(s, onSignal);
  return release;
}
