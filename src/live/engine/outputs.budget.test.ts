import { describe, expect, it } from 'vitest';
import { MAX_RECOVERIES, RECOVERY_WINDOW_MS, RecoveryBudget } from './outputs';

describe('encoder recovery budget (QA1 #4)', () => {
  it('allows MAX_RECOVERIES rebuilds within the window, then refuses', () => {
    const b = new RecoveryBudget();
    for (let i = 0; i < MAX_RECOVERIES; i++) expect(b.take(1000 + i)).toBe(true);
    expect(b.take(2000)).toBe(false);
  });

  it('a rebuild counts only for the window: a long service gets new ones', () => {
    const b = new RecoveryBudget();
    for (let i = 0; i < MAX_RECOVERIES; i++) b.take(i * 1000);
    expect(b.take(RECOVERY_WINDOW_MS - 1)).toBe(false);
    // An hour later the old rebuilds are gone.
    expect(b.take(60 * 60_000)).toBe(true);
    b.reset();
    for (let i = 0; i < MAX_RECOVERIES; i++) expect(b.take(60 * 60_000 + i)).toBe(true);
  });
});
