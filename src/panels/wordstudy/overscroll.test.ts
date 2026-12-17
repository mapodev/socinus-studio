/**
 * WKWebView rubber-bands every scroller and chains leftover momentum to the next one up: the
 * window bounced with its tab strips, and the report jumped while the concordance was scrolled.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const rule = (css: string, selector: string) => {
  const at = css.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return css.slice(at, css.indexOf('}', at));
};

describe('overscroll', () => {
  it('never bounces the window', () => {
    expect(rule(readFileSync('src/styles.css', 'utf8'), 'html, body')).toContain('overscroll-behavior: none');
  });

  it('keeps nested lists from scrolling the report around them', () => {
    const ws = readFileSync('src/panels/wordstudy/wordstudy.css', 'utf8');
    expect(rule(ws, '.ws-kwic-list')).toContain('overscroll-behavior: contain');
    expect(rule(ws, '.ws-var-list')).toContain('overscroll-behavior: contain');
    expect(rule(readFileSync('src/panels/search/search.css', 'utf8'), '.search-conc-books')).toContain('overscroll-behavior: contain');
  });
});
