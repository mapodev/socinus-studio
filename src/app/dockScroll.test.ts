// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { pinDockViews } from './dockScroll';

const rule = (css: string, selector: string) => {
  const at = css.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return css.slice(at, css.indexOf('}', at));
};

describe('dock view boxes', () => {
  it('scroll back to their origin', () => {
    const root = document.createElement('div');
    const view = document.createElement('div');
    view.className = 'dv-view';
    const body = document.createElement('div');
    body.className = 'ws-body';
    view.appendChild(body);
    root.appendChild(view);
    document.body.appendChild(root);
    const stop = pinDockViews(root);

    view.scrollTop = 120;
    view.dispatchEvent(new Event('scroll'));
    expect(view.scrollTop).toBe(0);
    // The panel's own scroll area keeps its position.
    body.scrollTop = 80;
    body.dispatchEvent(new Event('scroll'));
    expect(body.scrollTop).toBe(80);

    stop();
    view.scrollTop = 40;
    view.dispatchEvent(new Event('scroll'));
    expect(view.scrollTop).toBe(40);
    root.remove();
  });

  it('contain the absolutely positioned boxes of their panels', () => {
    // `.ws-sr-only` captions are absolutely positioned: a positioned word-study body keeps them from
    // overflowing dockview's view box (the gap at the bottom); no view box scrolls at all.
    expect(rule(readFileSync('src/panels/wordstudy/wordstudy.css', 'utf8'), '.ws-body')).toContain('position: relative');
    expect(rule(readFileSync('src/styles.css', 'utf8'), '.sozzini-dock .dv-split-view-container .dv-view-container .dv-view')).toContain('overflow: hidden');
  });
});
