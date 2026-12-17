// @vitest-environment happy-dom
/** One tray, one builder: the tray model is built by one workspace window, not by every window. */
import { describe, expect, it } from 'vitest';
import type { WindowInfo } from '../ipc/windows';

const { buildsTray } = await import('./bridge');

const w = (label: string, focused = false): WindowInfo => ({ label, title: label, focused });

describe('buildsTray', () => {
  it('lets exactly one window build: the focused one, else the first', () => {
    const focused = [w('main'), w('win-2', true), w('win-3')];
    expect(focused.filter((x) => buildsTray(focused, x.label)).map((x) => x.label)).toEqual(['win-2']);
    const none = [w('main'), w('win-2'), w('win-3')];
    expect(none.filter((x) => buildsTray(none, x.label)).map((x) => x.label)).toEqual(['main']);
  });

  it('builds while the window list is not known yet or does not name this window', () => {
    expect(buildsTray([], 'win-2')).toBe(true);
    expect(buildsTray([w('main', true)], 'win-4')).toBe(true);
  });
});
