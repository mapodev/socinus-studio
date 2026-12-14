/**
 * The dock runs on dockview's light theme with the palette laid over it. Every colour the theme
 * fixes must come from the palette, or the dark and black schemes keep a light-theme leftover
 * (a black scrollbar thumb on a near-black tab strip, a foreign blue drop indicator).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const theme = readFileSync(join(ROOT, 'node_modules/dockview-react/dist/styles/dockview.css'), 'utf8');
const app = readFileSync(join(ROOT, 'src/styles.css'), 'utf8');

/** Declarations of every rule whose selector list matches `selector` (a global, multiline regex). */
function block(css: string, selector: RegExp): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of css.matchAll(selector)) {
    const start = m.index + m[0].length;
    const body = css.slice(start, css.indexOf('}', start));
    for (const d of body.matchAll(/(--dv-[a-z-]+)\s*:\s*([^;]+);/g)) out.set(d[1]!, d[2]!.trim());
  }
  return out;
}

/** Tab-group chips are a dockview feature the app does not use. */
const UNUSED = /^--dv-tab-group-color-/;
const LITERAL_COLOUR = /#[0-9a-f]{3,8}\b|rgba?\(|\b(dodgerblue|white|black|gray|grey)\b/i;

describe('dock theme', () => {
  const light = block(theme, /^\.dockview-theme-light\s*\{/gm);
  const ours = block(app, /^\.sozzini-dock,\s*\n\.sozzini-dock \.dockview-theme-light\s*\{/gm);

  it('parses both rules', () => {
    expect(light.size).toBeGreaterThan(20);
    expect(ours.size).toBeGreaterThan(20);
  });

  it('takes every fixed colour of the light theme from the palette', () => {
    const fixed = [...light].filter(([name, value]) => !UNUSED.test(name) && LITERAL_COLOUR.test(value)).map(([name]) => name);
    expect(fixed).toContain('--dv-scrollbar-background-color');
    const missing = fixed.filter((name) => !ours.has(name));
    expect(missing).toEqual([]);
    for (const [name, value] of ours) expect(LITERAL_COLOUR.test(value), `${name}: ${value}`).toBe(false);
  });
});
