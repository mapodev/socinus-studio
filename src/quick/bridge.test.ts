// @vitest-environment happy-dom
/** One tray, one builder: the tray model is built by one workspace window, not by every window. Targets opened from the lookup. */
import { describe, expect, it } from 'vitest';
import type { WindowInfo } from '../ipc/windows';

const { buildsTray, openTarget } = await import('./bridge');
const { useLinks } = await import('../app/store');
const { setDockApi } = await import('../app/workspaceApi');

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

describe('openTarget', () => {
  it('shows the Strong number also when the open word study follows another link group', () => {
    const panel = { params: { group: 'B' } as Record<string, unknown>, api: { component: 'wordstudy', updateParameters: (p: Record<string, unknown>) => void (panel.params = p), setActive: () => {} } };
    setDockApi({ panels: [panel] } as never);
    openTarget({ kind: 'strong', testament: 'NT', number: 26 });
    setDockApi(null);
    expect(useLinks.getState().word.A).toEqual({ testament: 'NT', strong: 26 });
    expect(panel.params.group).toBe('A');
  });
});
