/**
 * Setup of every vitest file (`test.setupFiles` in vite.config.ts): the default test and hook
 * timeouts (5 s, 10 s) and Testing Library's waits (`findBy…`, `waitFor`, 1 s) × the timing scale
 * (`SOZZINI_TIMING_SCALE`, the same factor as for the timing assertions). The release runs set the
 * load-tolerant scale: on the slowest runner (Intel macOS, whole suite about 5× slower than on the
 * others) a test that takes one second alone otherwise times out under the load of the parallel run.
 * A test that hangs still fails, only later.
 */
import { vi } from 'vitest';
import { timingScale } from './budget';

const scale = timingScale();
vi.setConfig({ testTimeout: 5_000 * scale, hookTimeout: 10_000 * scale });

// Only files with a DOM use Testing Library.
if (typeof document !== 'undefined') {
  const { configure } = await import('@testing-library/dom');
  configure({ asyncUtilTimeout: 1_000 * scale });
}
