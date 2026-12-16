import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SOURCE, TARGET, trimDockviewCss } from './dockview-css.mjs';

describe('trimmed dockview stylesheet', () => {
  it('matches the installed dockview (rerun `npm run dockview:css` after an upgrade)', () => {
    expect(readFileSync(TARGET, 'utf8')).toBe(trimDockviewCss(readFileSync(SOURCE, 'utf8')));
  });

  it('keeps the base rules and the light theme, drops the other themes', () => {
    const css = trimDockviewCss(
      [
        '/* c */ .dv-tab { color: red; }',
        '.dockview-theme-light { --dv-x: 1; }',
        '.dockview-theme-light-spaced { --dv-x: 2; }',
        '.dockview-theme-nord .dv-tab { --dv-x: 3; }',
        '@media (pointer: coarse) { .dv-sash { width: 4px; } }',
      ].join('\n'),
    );
    expect(css).toContain('.dv-tab { color: red; }');
    expect(css).toContain('.dockview-theme-light { --dv-x: 1; }');
    expect(css).toContain('@media (pointer: coarse) { .dv-sash { width: 4px; } }');
    expect(css).not.toContain('light-spaced');
    expect(css).not.toContain('nord');
  });

  it('refuses a stylesheet without the kept theme', () => {
    expect(() => trimDockviewCss('.dv-tab { color: red; }')).toThrow(/dockview-theme-light/);
  });
});
