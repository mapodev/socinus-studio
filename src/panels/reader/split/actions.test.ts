import { describe, expect, it } from 'vitest';
import { SPLIT_ACTION_IDS, cyclePane, isSplitAction, splitCommand } from './actions';
import type { SplitState } from './state';

const state: SplitState = {
  tree: { kind: 'split', dir: 'row', children: [{ kind: 'pane', id: 'main' }, { kind: 'pane', id: 'p2' }, { kind: 'pane', id: 'p3' }], sizes: [1 / 3, 1 / 3, 1 / 3] },
  panes: { p2: { source: 'LUT1912', mode: 'read', coupled: true }, p3: { source: 'KJV', mode: 'read', coupled: false } },
};

describe('split actions', () => {
  it('knows its ids (presets included) and nothing else', () => {
    expect(SPLIT_ACTION_IDS).toContain('split-preset-grid4');
    expect(isSplitAction('split-right')).toBe(true);
    expect(isSplitAction('find-in-panel')).toBe(false);
  });

  it('splitting and presets work with one pane; the split starts at the main pane then', () => {
    expect(splitCommand('split-right', null, null)).toEqual({ kind: 'state', action: { kind: 'split', pane: 'main', dir: 'row' } });
    expect(splitCommand('split-down', null, 'p2')).toEqual({ kind: 'state', action: { kind: 'split', pane: 'main', dir: 'column' } });
    expect(splitCommand('split-preset-row3', null, null)).toEqual({ kind: 'state', action: { kind: 'preset', name: 'row3' } });
  });

  it('the other actions need an open split view', () => {
    for (const id of ['split-next-pane', 'split-toggle-coupling', 'split-sync-all', 'split-maximise', 'split-rotate', 'split-close-pane', 'split-close-all'] as const) {
      expect(splitCommand(id, null, null), id).toBeNull();
    }
  });

  it('acts on the active pane; a pane that went counts as the main pane', () => {
    expect(splitCommand('split-right', state, 'p3')).toEqual({ kind: 'state', action: { kind: 'split', pane: 'p3', dir: 'row' } });
    expect(splitCommand('split-toggle-coupling', state, 'p2')).toEqual({ kind: 'toggleCoupled', pane: 'p2' });
    expect(splitCommand('split-maximise', state, 'p9')).toEqual({ kind: 'maximise', pane: 'main' });
    expect(splitCommand('split-close-pane', state, 'p3')).toEqual({ kind: 'state', action: { kind: 'close', pane: 'p3' } });
    expect(splitCommand('split-rotate', state, 'p2')).toEqual({ kind: 'state', action: { kind: 'rotate', pane: 'p2' } });
  });

  it('the main pane cannot be closed or decoupled (it leads the link group)', () => {
    expect(splitCommand('split-close-pane', state, 'main')).toBeNull();
    expect(splitCommand('split-toggle-coupling', state, 'main')).toBeNull();
  });

  it('view commands: cycle, sync all, close all', () => {
    expect(splitCommand('split-next-pane', state, 'main')).toEqual({ kind: 'cycle', delta: 1 });
    expect(splitCommand('split-prev-pane', state, 'main')).toEqual({ kind: 'cycle', delta: -1 });
    expect(splitCommand('split-sync-all', state, 'p2')).toEqual({ kind: 'state', action: { kind: 'syncAll' } });
    expect(splitCommand('split-close-all', state, 'p2')).toEqual({ kind: 'state', action: { kind: 'closeAll' } });
  });

  it('cycles the panes in reading order and wraps around', () => {
    const order = ['main', 'p2', 'p3'];
    expect(cyclePane(order, 'main', 1)).toBe('p2');
    expect(cyclePane(order, 'p3', 1)).toBe('main');
    expect(cyclePane(order, 'main', -1)).toBe('p3');
    expect(cyclePane(order, null, 1)).toBe('main');
    expect(cyclePane(order, 'gone', -1)).toBe('p3');
    expect(cyclePane([], 'main', 1)).toBeNull();
  });
});
