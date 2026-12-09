/**
 * Narrow panel headers (#6): related buttons wrap as one unit, selects shrink, and the A/B/C link
 * chips keep their own space. Guards the shared CSS contract and the reader's button groups, which
 * other branches edit often.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const rule = (css: string, selector: string) => {
  const i = css.indexOf(`${selector} {`);
  return i < 0 ? null : css.slice(i, css.indexOf('}', i));
};

/** Source of the first `<span className="…">` group whose class list starts with `cls`, up to its `</span>`. */
const group = (tsx: string, cls: string, containing: string) => {
  let from = 0;
  for (;;) {
    const i = tsx.indexOf(`<span className="${cls}`, from);
    if (i < 0) return '';
    const body = tsx.slice(i, tsx.indexOf('</span>', i));
    if (body.includes(containing)) return body;
    from = i + 1;
  }
};

describe('panel header layout (#6)', () => {
  const css = read('../styles.css');

  it('keeps the link chips out of the shrinking area', () => {
    expect(rule(css, '.link-chips')).toMatch(/flex-shrink:\s*0/);
  });

  it('lets header selects shrink with an ellipsis', () => {
    const select = rule(css, '.panel-header-main > select');
    expect(select).toMatch(/min-width:\s*0/);
    expect(select).toMatch(/text-overflow:\s*ellipsis/);
  });

  it('wraps toolbar groups as one unit', () => {
    const g = rule(css, '.toolbar-group');
    expect(g).toMatch(/display:\s*inline-flex/);
    expect(g).toMatch(/flex-shrink:\s*0/);
  });

  it('groups back/forward and previous/next chapter in the reader header', () => {
    const tsx = read('./reader/ReaderPanel.tsx');
    const hist = group(tsx, 'toolbar-group', "t('reader.back')");
    expect(hist).toContain("t('reader.forward')");
    const chapter = group(tsx, 'toolbar-group', "t('reader.prev')");
    expect(chapter).toContain("t('reader.next')");
  });
});
