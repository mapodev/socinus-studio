import { describe, expect, it } from 'vitest';
import { CHECK_INTERVAL_MS, compareVersions, dueForCheck, percent, shouldOffer } from './logic';

describe('compareVersions', () => {
  it('orders by major, minor and patch numerically', () => {
    expect(compareVersions('0.3.0', '0.2.0')).toBe(1);
    expect(compareVersions('0.2.0', '0.3.0')).toBe(-1);
    expect(compareVersions('0.10.0', '0.9.9')).toBe(1);
    expect(compareVersions('1.0.0', '0.99.99')).toBe(1);
    expect(compareVersions('0.3.1', '0.3.0')).toBe(1);
    expect(compareVersions('0.3.0', '0.3.0')).toBe(0);
  });

  it('accepts a leading v and ignores build metadata', () => {
    expect(compareVersions('v0.3.0', '0.3.0')).toBe(0);
    expect(compareVersions('0.3.0+build.7', '0.3.0')).toBe(0);
  });

  it('puts pre-releases before their release, numeric identifiers as numbers', () => {
    expect(compareVersions('0.3.0-rc.1', '0.3.0')).toBe(-1);
    expect(compareVersions('0.3.0', '0.3.0-rc.1')).toBe(1);
    expect(compareVersions('0.3.0-rc.10', '0.3.0-rc.2')).toBe(1);
    expect(compareVersions('0.3.0-alpha', '0.3.0-beta')).toBe(-1);
    expect(compareVersions('0.3.0-rc', '0.3.0-rc.1')).toBe(-1);
    expect(compareVersions('0.3.0-1', '0.3.0-rc')).toBe(-1);
  });

  it('treats unparsable versions as equal (never an update)', () => {
    expect(compareVersions('latest', '0.2.0')).toBe(0);
    expect(compareVersions('0.3', '0.2.0')).toBe(0);
  });
});

describe('dueForCheck', () => {
  const now = Date.UTC(2026, 11, 8, 12);
  it('checks at most once a day and never when switched off', () => {
    expect(dueForCheck(true, null, now)).toBe(true);
    expect(dueForCheck(true, now - CHECK_INTERVAL_MS + 60_000, now)).toBe(false);
    expect(dueForCheck(true, now - CHECK_INTERVAL_MS, now)).toBe(true);
    expect(dueForCheck(false, null, now)).toBe(false);
    expect(dueForCheck(false, now - 10 * CHECK_INTERVAL_MS, now)).toBe(false);
  });

  it('checks again when the clock was set back', () => {
    expect(dueForCheck(true, now + 3_600_000, now)).toBe(true);
  });
});

describe('shouldOffer', () => {
  it('offers only newer versions', () => {
    expect(shouldOffer('0.3.0', '0.2.0', null, false)).toBe(true);
    expect(shouldOffer('0.2.0', '0.2.0', null, true)).toBe(false);
    expect(shouldOffer('0.1.0', '0.2.0', null, true)).toBe(false);
  });

  it('keeps the automatic check quiet about a skipped version, not about a newer one', () => {
    expect(shouldOffer('0.3.0', '0.2.0', '0.3.0', false)).toBe(false);
    expect(shouldOffer('v0.3.0', '0.2.0', '0.3.0', false)).toBe(false);
    expect(shouldOffer('0.3.1', '0.2.0', '0.3.0', false)).toBe(true);
  });

  it('shows a skipped version when the user asks', () => {
    expect(shouldOffer('0.3.0', '0.2.0', '0.3.0', true)).toBe(true);
  });
});

describe('percent', () => {
  it('rounds down, caps at 100 and is unknown without a size', () => {
    expect(percent(0, 1000)).toBe(0);
    expect(percent(999, 1000)).toBe(99);
    expect(percent(1000, 1000)).toBe(100);
    expect(percent(2000, 1000)).toBe(100);
    expect(percent(10, null)).toBeNull();
    expect(percent(10, 0)).toBeNull();
  });
});
