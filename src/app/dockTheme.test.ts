// @vitest-environment happy-dom
/**
 * The dock runs on dockview's light theme with the palette laid over it (src/styles.css). Every
 * colour of a dock surface — tab strip, tabs, close buttons, sashes, drop overlays, floating groups,
 * menus — must come from the palette in every scheme, and `color-scheme` must follow it, or the dark
 * schemes keep light-theme leftovers: a white tab strip, light scrollbars and form controls (the
 * release bundle loaded styles.css before the dockview stylesheet, and on equal rank dockview won).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { COLOR_SCHEMES, isDarkScheme, palettes, type ColorScheme } from '../theme/colors';
import { applyTheme, themeVariables } from '../theme/theme';
import { DOCK_THEME } from './windows/tabDrag';

const ROOT = process.cwd();
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
/** The dockview stylesheet the app ships (trimmed copy, `npm run dockview:css`). */
const DOCKVIEW = read('src/theme/dockview.css');
const APP = read('src/styles.css');
const OVERRIDE = ':root .dockview-theme-light';

/** `{ selector, body }` of every innermost rule (rules inside at-rules included). */
function rules(css: string): { selector: string; body: string }[] {
  return [...strip(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1]!.trim().replace(/\s+/g, ' '), body: m[2]! }));
}

function declarations(body: string): [string, string][] {
  return body
    .split(';')
    .map((d) => d.trim())
    .filter((d) => d.includes(':'))
    .map((d) => [d.slice(0, d.indexOf(':')).trim(), d.slice(d.indexOf(':') + 1).trim().replace(/\s+/g, ' ')]);
}

/** Declarations of the rules whose selector list contains exactly `selector`. */
function declared(css: string, selector: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of rules(css)) {
    if (!r.selector.split(',').some((s) => s.trim() === selector)) continue;
    for (const [name, value] of declarations(r.body)) out.set(name, value);
  }
  return out;
}

const LITERAL_COLOUR = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(|\b(?:dodgerblue|white|black|gr[ae]y|red|blue)\b/i;
/** Tab-group chips are a dockview feature the app does not use. */
const UNUSED_VARIABLE = /^--dv-tab-group-color-/;
/** Rules of features the app never turns on: dockview's debug outlines and tab-group chips. */
const UNUSED_SURFACE = /^\.dv-debug\b|\.dv-tab-group-chip\b/;

const lightTheme = declared(DOCKVIEW, '.dockview-theme-light');
const ours = declared(APP, OVERRIDE);

describe('dock theme: stylesheet', () => {
  it('parses both stylesheets', () => {
    expect(lightTheme.size).toBeGreaterThan(40);
    expect(ours.size).toBeGreaterThan(30);
  });

  it('takes every colour the light theme fixes from the palette', () => {
    const fixed = [...lightTheme].filter(([name, value]) => name.startsWith('--dv-') && !UNUSED_VARIABLE.test(name) && LITERAL_COLOUR.test(value)).map(([n]) => n);
    expect(fixed).toEqual(expect.arrayContaining(['--dv-tabs-and-actions-container-background-color', '--dv-activegroup-visiblepanel-tab-background-color', '--dv-scrollbar-background-color']));
    expect(fixed.filter((name) => !ours.has(name))).toEqual([]);
    for (const [name, value] of ours) {
      expect(LITERAL_COLOUR.test(value), `${name}: ${value}`).toBe(false);
      if (name.startsWith('--dv-') && /color|border|shadow/.test(name)) expect(value, name).toMatch(/var\(--c-/);
    }
  });

  it('defines every colour dockview would otherwise take from a literal fallback', () => {
    const withFallback = new Set<string>();
    for (const m of strip(DOCKVIEW).matchAll(/var\(\s*(--dv-[a-z0-9-]+)\s*,\s*([^;{}]+?)\)\s*[;}]/g)) {
      if (LITERAL_COLOUR.test(m[2]!)) withFallback.add(m[1]!);
    }
    expect([...withFallback]).toEqual(expect.arrayContaining(['--dv-dnd-compass-color', '--dv-smart-guides-color']));
    expect([...withFallback].filter((name) => !ours.has(name))).toEqual([]);
  });

  it('overrides every literal colour of a used dock surface', () => {
    const overridden = new Set(rules(APP).flatMap((r) => r.selector.split(',').map((s) => s.trim())));
    /** The value without its `var(…)` references (their fallbacks are covered above). */
    const outsideVars = (value: string) => {
      let out = '';
      let depth = 0;
      for (let i = 0; i < value.length; i++) {
        if (depth === 0 && value.startsWith('var(', i)) {
          depth = 1;
          i += 3;
        } else if (depth > 0) {
          if (value[i] === '(') depth++;
          else if (value[i] === ')') depth--;
        } else out += value[i];
      }
      return out;
    };
    const leftovers: string[] = [];
    for (const r of rules(DOCKVIEW)) {
      if (r.selector.startsWith('@') || /^(from|to|\d+%)$/.test(r.selector)) continue;
      for (const [name, value] of declarations(r.body)) {
        if (name.startsWith('--') || !LITERAL_COLOUR.test(outsideVars(value))) continue;
        for (const selector of r.selector.split(',').map((s) => s.trim())) {
          if (UNUSED_SURFACE.test(selector) || overridden.has(`${OVERRIDE} ${selector}`)) continue;
          leftovers.push(`${selector} { ${name}: ${value} }`);
        }
      }
    }
    expect(leftovers).toEqual([]);
  });

  it('lets the palette decide color-scheme, so scrollbars and form controls follow it', () => {
    expect(lightTheme.get('color-scheme')).toBe('light');
    expect(ours.get('color-scheme')).toBe('inherit');
    // No other stylesheet of the windows pins a scheme of its own.
    const files = ['src/styles.css', 'src/theme/fonts.css'];
    for (const f of files) expect(strip(read(f)).match(/color-scheme\s*:\s*(light|dark)/g), f).toBeNull();
  });
});

/** Colour literals in a computed value, normalised; `transparent` is not a colour of its own. */
function literals(value: string): string[] {
  return [...value.matchAll(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\([^)]*\)|\b(?:dodgerblue|white|black|gr[ae]y)\b/gi)].map((m) => m[0].toUpperCase());
}

/** The dock as dockview builds it: the shell with the theme class around the dock element. */
function mountDock(order: 'release' | 'source'): { shell: HTMLElement; dock: HTMLElement } {
  const app = document.createElement('style');
  app.textContent = APP;
  const dockview = document.createElement('style');
  dockview.textContent = DOCKVIEW;
  // Release bundle: styles.css sits in a chunk shared with the other windows, linked first.
  if (order === 'release') document.head.append(app, dockview);
  else document.head.append(dockview, app);
  const dockClass = /<DockviewReact\s+className="([^"]+)"/.exec(read('src/app/App.tsx'))?.[1];
  expect(dockClass).toContain('sozzini-dock');
  const shell = document.createElement('div');
  shell.className = `dv-shell ${DOCK_THEME.className}`;
  const dock = document.createElement('div');
  dock.className = `dv-dockview ${dockClass}`;
  shell.append(dock);
  document.body.append(shell);
  return { shell, dock };
}

/** Every `--dv-*` variable dockview paints a colour with. */
const COLOUR_VARIABLES = [
  ...new Set(
    rules(DOCKVIEW)
      .flatMap((r) => declarations(r.body))
      .filter(([name]) => /color|background|border|outline|shadow|fill|stroke/.test(name) || name.startsWith('--dv-'))
      .flatMap(([name, value]) => [...(name.startsWith('--dv-') ? [name] : []), ...[...value.matchAll(/var\(\s*(--dv-[a-z0-9-]+)/g)].map((m) => m[1]!)])
      .filter((name) => !UNUSED_VARIABLE.test(name) && (ours.has(name) || LITERAL_COLOUR.test(lightTheme.get(name) ?? ''))),
  ),
];

describe('dock theme: computed per palette', () => {
  afterEach(() => {
    document.head.innerHTML = '';
    document.body.innerHTML = '';
    document.documentElement.removeAttribute('style');
  });

  it('covers the tab strip and the other surfaces', () => {
    expect(COLOUR_VARIABLES).toEqual(expect.arrayContaining(['--dv-tabs-and-actions-container-background-color', '--dv-group-view-background-color', '--dv-floating-border', '--dv-drag-over-background-color']));
  });

  for (const scheme of COLOR_SCHEMES) {
    for (const order of ['release', 'source'] as const) {
      it(`paints every dock colour from the ${scheme} palette (${order} stylesheet order)`, () => {
        applyTheme(scheme as ColorScheme);
        const c = palettes[scheme];
        const allowed = new Set(Object.values(themeVariables(scheme)).map((v) => v.toUpperCase()));
        const { shell, dock } = mountDock(order);
        for (const el of [shell, dock]) {
          const style = getComputedStyle(el);
          const v = (name: string) => style.getPropertyValue(name).trim().toUpperCase();
          // The tab strip the owner saw white in the dark scheme, the tabs on it and the ground.
          expect(v('--dv-tabs-and-actions-container-background-color')).toBe(c.background.toUpperCase());
          expect(v('--dv-activegroup-visiblepanel-tab-background-color')).toBe(c.background.toUpperCase());
          expect(v('--dv-inactivegroup-hiddenpanel-tab-background-color')).toBe(c.background.toUpperCase());
          expect(v('--dv-activegroup-visiblepanel-tab-color')).toBe(c.text.toUpperCase());
          expect(v('--dv-group-view-background-color')).toBe(c.background.toUpperCase());
          for (const name of COLOUR_VARIABLES) {
            const value = v(name);
            expect(value, `${name} on ${el.className}`).not.toBe('');
            const foreign = literals(value).filter((l) => !allowed.has(l));
            expect(foreign, `${name}: ${value}`).toEqual([]);
          }
        }
        expect(document.documentElement.style.colorScheme).toBe(isDarkScheme(scheme) ? 'dark' : 'light');
      });
    }
  }
});

/** The Live Studio's dock (src/live/ui/StudioLayout.css): its own mapping over the workspace's. */
describe('dock theme: Live Studio window', () => {
  const LIVE = read('src/live/ui/StudioLayout.css');
  afterEach(() => {
    document.head.innerHTML = '';
    document.body.innerHTML = '';
    document.documentElement.removeAttribute('style');
  });

  /** The Live window loads styles.css too; whichever comes first, its shell and dock take Live's colours (QA2 #11). */
  for (const order of [
    ['app', 'dockview', 'live'],
    ['live', 'dockview', 'app'],
    ['dockview', 'live', 'app'],
  ] as const) {
    it(`maps the shell and the dock with Live's colours (${order.join(', ')})`, () => {
      applyTheme('dark');
      const c = palettes.dark;
      const css = { app: APP, dockview: DOCKVIEW, live: LIVE };
      for (const key of order) {
        const style = document.createElement('style');
        style.textContent = css[key];
        document.head.append(style);
      }
      const dockClass = /<DockviewReact\s+className="([^"]+)"/.exec(read('src/live/ui/StudioLayout.tsx'))?.[1];
      expect(dockClass).toContain('dockview-theme-light');
      const layout = document.createElement('div');
      layout.className = 'live-studio live-layout';
      const shell = document.createElement('div');
      shell.className = `dv-shell ${DOCK_THEME.className}`;
      const dock = document.createElement('div');
      dock.className = `dv-dockview ${dockClass}`;
      // A floating group's title bar lives in the shell, outside the dock.
      const title = document.createElement('div');
      title.className = 'dv-floating-titlebar';
      shell.append(dock, title);
      layout.append(shell);
      document.body.append(layout);
      for (const el of [shell, dock]) {
        const v = (name: string) => getComputedStyle(el).getPropertyValue(name).trim().toUpperCase();
        expect(v('--dv-group-view-background-color'), el.className).toBe(c.surface.toUpperCase());
        expect(v('--dv-floating-titlebar-background-color'), el.className).toBe(c.surface.toUpperCase());
        expect(v('--dv-context-menu-background-color'), el.className).toBe(c.surface.toUpperCase());
      }
      expect(getComputedStyle(title).borderTopLeftRadius).toBe('8px');
    });
  }
});
