// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { createDockview, type DockviewApi } from 'dockview-react';
import { DOCK_THEME, dndStrategyFor, outsideViewport, releasedOutside } from './tabDrag';
import { moveToPlace, placeOf } from '../undo/handlers/panels';

describe('tab drag strategy', () => {
  it('uses pointer events on Windows (no HTML5 drops in WebView2 there) and HTML5 elsewhere', () => {
    expect(dndStrategyFor('windows')).toBe('pointer');
    expect(dndStrategyFor('macos')).toBe('auto');
    expect(dndStrategyFor('linux')).toBe('auto');
  });

  it('slides the tabs apart like Chrome and shows an insertion line', () => {
    expect(DOCK_THEME.tabAnimation).toBe('smooth');
    expect(DOCK_THEME.dndTabIndicator).toBe('line');
  });
});

describe('released outside the window', () => {
  it('compares a point with the viewport', () => {
    expect(outsideViewport(10, 10, 800, 600)).toBe(false);
    expect(outsideViewport(-1, 10, 800, 600)).toBe(true);
    expect(outsideViewport(800, 10, 800, 600)).toBe(true);
    expect(outsideViewport(10, 600, 800, 600)).toBe(true);
  });

  it('pointer release outside counts; a cancelled pointer does not', () => {
    const view = { innerWidth: 800, innerHeight: 600 };
    expect(releasedOutside(new PointerEvent('pointerup', { clientX: 900, clientY: 10 }), view)).toBe(true);
    expect(releasedOutside(new PointerEvent('pointerup', { clientX: 100, clientY: 10 }), view)).toBe(false);
    expect(releasedOutside(new PointerEvent('pointercancel', { clientX: 900, clientY: 10 }), view)).toBe(false);
  });

  it('an HTML5 drop in this window never counts', () => {
    const view = { innerWidth: 800, innerHeight: 600 };
    expect(releasedOutside(new DragEvent('drop'), view)).toBe(false);
    // dragend without a data transfer: nothing took the drop.
    expect(releasedOutside(new DragEvent('dragend'), view)).toBe(true);
  });
});

describe('undo of a tab moved inside the window', () => {
  let api: DockviewApi | null = null;
  afterEach(() => {
    api?.dispose();
    api = null;
    document.body.innerHTML = '';
  });

  function dock(): DockviewApi {
    const el = document.createElement('div');
    document.body.appendChild(el);
    const a = createDockview(el, {
      createComponent: () => {
        const element = document.createElement('div');
        return { element, init: () => undefined };
      },
    });
    a.layout(1000, 600);
    a.addPanel({ id: 'bibel', component: 'x', title: 'Bibel' });
    a.addPanel({ id: 'start', component: 'x', title: 'Start', position: { referencePanel: 'bibel', direction: 'within' } });
    a.addPanel({ id: 'streit', component: 'x', title: 'Streitstellen', position: { referencePanel: 'bibel', direction: 'right' } });
    return a;
  }
  const tabs = (a: DockviewApi) => a.groups.map((g) => g.panels.map((p) => p.id));

  it('moves a tab back into its group at its index, and again to where it went', () => {
    api = dock();
    const from = placeOf(api, api.getPanel('start')!)!;
    api.getPanel('start')!.api.moveTo({ group: api.getPanel('streit')!.group, position: 'center', index: 0 });
    const to = placeOf(api, api.getPanel('start')!)!;
    expect(tabs(api)).toEqual([['bibel'], ['start', 'streit']]);
    moveToPlace(api, 'start', from);
    expect(tabs(api)).toEqual([['bibel', 'start'], ['streit']]);
    moveToPlace(api, 'start', to);
    expect(tabs(api)).toEqual([['bibel'], ['start', 'streit']]);
  });

  it('builds the group again beside its neighbour when the tab was its last one', () => {
    api = dock();
    const from = placeOf(api, api.getPanel('streit')!)!;
    expect(from.near).toEqual({ group: api.getPanel('bibel')!.group.id, side: 'right' });
    api.getPanel('streit')!.api.moveTo({ group: api.getPanel('bibel')!.group, position: 'center', index: 1 });
    const to = placeOf(api, api.getPanel('streit')!)!;
    expect(api.groups).toHaveLength(1);
    moveToPlace(api, 'streit', from);
    expect(tabs(api)).toEqual([['bibel', 'start'], ['streit']]);
    // Redo and undo again find the rebuilt group under its old id.
    moveToPlace(api, 'streit', to);
    expect(tabs(api)).toEqual([['bibel', 'streit', 'start']]);
    moveToPlace(api, 'streit', from);
    expect(tabs(api)).toEqual([['bibel', 'start'], ['streit']]);
  });
});
