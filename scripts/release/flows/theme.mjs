/**
 * The dock follows the palette (light, cream, dark, black) in the real web view: dockview's light
 * theme once won over the palette in the release bundle (stylesheet order), and the tab strip stayed
 * white, scrollbars and form controls light, in the dark schemes.
 *
 *  - Reader, Search and Library tabs in one group, Notes beside it, Bookmarks as a floating group.
 *  - Per scheme: the tab strip, the active and an inactive tab, the group ground and the floating
 *    group take their colours from the `--c-*` palette; a hovered inactive tab turns to the surface
 *    colour (the hover rule of styles.css, applied through a `qa-hover` copy because a script
 *    cannot hover); `color-scheme` of the dock, the shell and a panel's scroll area is the scheme's,
 *    so native scrollbars and form controls follow it; in the dark schemes no visible element
 *    paints a light ground that is not a palette colour.
 *  - Screenshots of each scheme (one inactive tab hovered, the reader scrolled) into
 *    SOZZINI_THEME_SHOTS if set (macOS).
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sleep } from './lib.mjs';

const SCHEMES = ['light', 'cream', 'dark', 'black'];
const DARK = new Set(['dark', 'black']);

/** Snapshot of the main window through the QA hook (macOS), into SOZZINI_THEME_SHOTS if set. */
async function snap(ctx, name) {
  const dir = process.env.SOZZINI_THEME_SHOTS;
  if (!dir || process.platform !== 'darwin') return null;
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${name}.png`);
  rmSync(file, { force: true });
  writeFileSync(join(ctx.qa, 'snap.txt'), `${file}\n`);
  for (let i = 0; i < 40 && !existsSync(file); i++) await sleep(250);
  return existsSync(file) ? file : null;
}

/** Page helpers: palette colours as the web view computes them, and the dock surfaces. */
const PRE = `
  const q = await qa();
  const css = (el, prop) => (el ? getComputedStyle(el).getPropertyValue(prop).trim() : null);
  const probe = document.body.appendChild(document.createElement('div'));
  const palette = (token) => { probe.style.color = 'var(--c-' + token + ')'; return getComputedStyle(probe).color; };
  const dockEl = () => document.querySelector('.sozzini-dock');
  const strip = (group) => group?.querySelector(':scope > .dv-tabs-and-actions-container');
  const groups = () => [...document.querySelectorAll('.dv-groupview')];
  const floating = () => document.querySelector('.dv-resize-container');
`;

export default {
  area: 'theme',
  covers: { panels: [], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'dock and scrollbars follow the palette',
      steps: [
        {
          name: 'tabs in a group, a second group and a floating group',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              probe.remove();
              const reader = await resetLayout();
              q.open('search', {}, { position: 'within' });
              q.open('library', {}, { position: 'within' });
              q.activate(reader);
              q.open('notes', {}, { position: 'right' });
              const bm = q.open('bookmarks', {}, { position: 'within' });
              q.float(bm);
              q.activate(reader);
              await settle(4000, 400);
              return { panels: q.panels().length, groups: groups().length, floating: !!floating(), inShell: !!floating()?.closest('.dockview-theme-light') };
            `, 60000);
            ctx.check('five panels are open', r.panels >= 5, r);
            ctx.check('the panels sit in three groups, one of them floating', r.groups >= 3 && r.floating === true, r);
            ctx.check("the floating group sits inside dockview's themed shell", r.inShell === true, r);
          },
        },
        ...SCHEMES.map((scheme) => ({
          name: `${scheme}: dock surfaces, hover and color-scheme`,
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              await runAction('theme-${scheme}');
              await sleep(500);
              const main = groups().find((g) => g.querySelectorAll('.dv-tab').length >= 3);
              const tabs = [...(strip(main)?.querySelectorAll('.dv-tab') ?? [])];
              const active = tabs.find((t) => t.classList.contains('dv-active-tab'));
              const inactive = tabs.find((t) => !t.classList.contains('dv-active-tab'));
              // The hover rule of styles.css, applied to a class: a script cannot hover.
              const hover = [...document.styleSheets].flatMap((s) => { try { return [...s.cssRules]; } catch { return []; } })
                .find((x) => x.selectorText === '.sozzini-dock .dv-tab:not(.dv-active-tab):hover');
              const st = document.createElement('style');
              st.id = 'qa-hover';
              if (hover) st.textContent = hover.cssText.replace(':hover', '.qa-hover');
              document.head.appendChild(st);
              inactive?.classList.add('qa-hover');
              await sleep(300);
              const shell = document.querySelector('.dockview-theme-light:not(.sozzini-dock)');
              const scroller = document.querySelector('.sozzini-dock .rd-scroll');
              const out = {
                palette: { background: palette('background'), text: palette('text'), secondary: palette('text-secondary'), surface: palette('surface') },
                strip: css(strip(main), 'background-color'),
                activeBg: css(active, 'background-color'),
                activeColor: css(active, 'color'),
                inactiveColor: inactive ? css(inactive, 'color') : null,
                hoverRule: !!hover,
                hoverBg: css(inactive, 'background-color'),
                hoverColor: css(inactive, 'color'),
                group: css(main, 'background-color'),
                floatBg: css(floating(), 'background-color'),
                floatStrip: css(strip(floating()?.querySelector('.dv-groupview')), 'background-color'),
                floatBorder: css(floating(), 'border-top-color'),
                separator: palette('separator'),
                schemes: { root: css(document.documentElement, 'color-scheme'), shell: css(shell, 'color-scheme'), dock: css(dockEl(), 'color-scheme'), scroller: css(scroller, 'color-scheme') },
              };
              // Dark schemes: no visible element paints a light ground that is not a palette colour
              // (a fixed white, or a user-agent default such as a light button, field or canvas).
              if (${DARK.has(scheme)}) {
                const own = new Set([...document.documentElement.style].filter((n) => n.startsWith('--c-')).map((n) => palette(n.slice(4))));
                const rgb = (v) => (v.match(/[\\d.]+/g) || []).map(Number);
                const light = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b > 140;
                out.lightGrounds = [...document.querySelectorAll('body *')]
                  .filter((el) => el.getClientRects().length > 0 && el !== probe)
                  .map((el) => ({ el, bg: getComputedStyle(el).backgroundColor }))
                  .filter(({ bg }) => { const c = rgb(bg); return c.length >= 3 && (c[3] ?? 1) >= 0.9 && light(c) && !own.has(bg); })
                  .slice(0, 12)
                  .map(({ el, bg }) => el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).slice(0, 3).join('.') : '') + ' ' + bg);
              }
              probe.remove();
              return out;
            `, 30000);
            const p = r.palette;
            ctx.check(`${scheme}: the tab strip has the palette's background`, r.strip === p.background, r);
            ctx.check(`${scheme}: the active tab has the background and text colour`, r.activeBg === p.background && r.activeColor === p.text, r);
            ctx.check(`${scheme}: a hovered inactive tab turns to the surface colour and text`, r.hoverRule && r.hoverBg === p.surface && r.hoverColor === p.text, r);
            ctx.check(`${scheme}: the group ground has the palette's background`, r.group === p.background, r);
            ctx.check(`${scheme}: the floating group and its tab strip take the palette`, r.floatBg === p.background && r.floatStrip === p.background && r.floatBorder === r.separator, r);
            const want = DARK.has(scheme) ? 'dark' : 'light';
            ctx.check(`${scheme}: color-scheme of the root, the shell, the dock and a panel's scroll area is ${want}`, Object.values(r.schemes).every((s) => s === want), r.schemes);
            if (DARK.has(scheme)) ctx.check(`${scheme}: no visible element paints a light ground outside the palette`, Array.isArray(r.lightGrounds) && r.lightGrounds.length === 0, r.lightGrounds);
            // The reader scrolled (overlay scrollbars show while scrolling), one tab hovered.
            await ctx.page(`
              const st = document.createElement('style');
              st.id = 'qa-no-motion';
              st.textContent = '*, *::before, *::after { animation: none !important; transition: none !important; }';
              document.head.appendChild(st);
              const s = document.querySelector('.sozzini-dock .rd-scroll');
              if (s) { s.scrollTop = 0; s.scrollBy({ top: 420 }); }
              await sleep(150);
              return true;
            `);
            const file = await snap(ctx, `theme-${scheme}`);
            if (file) console.log(`theme: screenshot ${scheme}: ${file}`);
            await ctx.page(`
              document.getElementById('qa-no-motion')?.remove();
              document.getElementById('qa-hover')?.remove();
              document.querySelectorAll('.qa-hover').forEach((t) => t.classList.remove('qa-hover'));
              return true;
            `);
          },
        })),
        {
          name: 'back to the light scheme and the default layout',
          async run(ctx) {
            const r = await ctx.page(`
              await runAction('theme-light');
              await resetLayout();
              return { scheme: document.documentElement.dataset.scheme, floating: !!document.querySelector('.dv-resize-container') };
            `, 30000);
            ctx.check('the light scheme and the default layout are back', r.scheme === 'light' && r.floating === false, r);
          },
        },
      ],
    },
  ],
};
