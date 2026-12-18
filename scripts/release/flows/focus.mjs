/**
 * Focus mode reading aids (FEATURES C6): the focus menu, continuous scroll, the reading ruler and
 * the typography presets.
 *
 *  - focus menu: ⌥⌘F / Ctrl+Alt+F enters focus mode; "Reading" in the focus bar opens the menu of
 *    reading aids (a dialog); continuous scroll and the "Narrow" line width are switched on there,
 *    the app element carries the preset's line width, the settings are saved
 *    (`sozzini.focusReading`); Esc closes the menu and keeps focus mode.
 *  - continuous scroll: the reader at John 3 shows John 2, 3 and 4 one after another, each with its
 *    heading; scrolled down to John 4, link group A follows to John 4, John 5 is added and John 2
 *    dropped (at most three chapters), John 4 stays where it was on screen.
 *  - reading ruler: the shortcut (⌥⌘U / Ctrl+Alt+U) shows the ruler over the reader; ↓ moves its
 *    band a line down and does not move the passage; the shortcut hides it again.
 *  - leave: the aids are switched off again, Esc leaves focus mode, the typography presets no
 *    longer apply outside focus mode.
 */

const READER = `
  const q = await qa();
  const id = await resetLayout();
  const el = await waitFor(() => q.element(id)?.querySelector('[data-ctx="verse"]') && q.element(id), 20000, 'reader verses');
  const scroll = el.querySelector('.rd-scroll');
  const saved = () => JSON.parse(localStorage.getItem('sozzini.focusReading') || '{}').state || {};
  const sections = () => [...el.querySelectorAll('[data-cs]')].map((s) => s.getAttribute('data-cs'));
`;

/** Opens the focus menu (focus mode on) and returns it. */
const MENU = `
  if (!document.querySelector('.app.focus-mode')) q.run('focus-mode');
  await waitFor(() => document.querySelector('.app.focus-mode'), 5000, 'focus mode');
  if (!document.querySelector('.fm-menu')) click(await waitFor(() => document.querySelector('.fm-menu-btn'), 5000, 'Reading button'));
  const menu = await waitFor(() => document.querySelector('.fm-menu[role="dialog"]'), 5000, 'focus menu');
`;

export default {
  area: 'focus',
  covers: { panels: [], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'focus mode reading aids',
      steps: [
        {
          name: 'focus menu',
          async run(ctx) {
            const r = await ctx.page(`
              ${READER}
              ${MENU}
              const box = (label) => [...menu.querySelectorAll('label.fm-check')].find((l) => l.textContent.includes(label))?.querySelector('input');
              const cont = box('Continuous Scroll');
              if (cont && !cont.checked) click(cont);
              const narrow = [...menu.querySelectorAll('.fm-seg button')].find((b) => b.textContent.trim() === 'Narrow');
              if (narrow) click(narrow);
              await settle(3000, 300);
              const app = document.querySelector('.app');
              const out = {
                dialog: menu.getAttribute('role'),
                continuous: !!box('Continuous Scroll')?.checked,
                narrow: narrow?.getAttribute('aria-pressed'),
                measure: app.style.getPropertyValue('--reader-measure'),
                saved: saved(),
              };
              key(menu.querySelector('input') || menu, 'Escape', { code: 'Escape' });
              await sleep(300);
              out.menuClosed = !document.querySelector('.fm-menu');
              out.focusStays = !!document.querySelector('.app.focus-mode');
              return out;
            `, 40000);
            ctx.check('"Reading" in the focus bar opens the reading aids as a dialog', r.dialog === 'dialog', r);
            ctx.check('continuous scroll is switched on in the menu', r.continuous === true, r);
            ctx.check('the "Narrow" line width applies to focus mode', r.narrow === 'true' && r.measure === '27.5em', r);
            ctx.check('the reading aids are saved', r.saved.continuous === true && r.saved.width === 'narrow', r.saved);
            ctx.check('Esc closes the menu and keeps focus mode', r.menuClosed === true && r.focusStays === true, r);
          },
        },
        {
          name: 'continuous scroll',
          async run(ctx) {
            const r = await ctx.page(`
              ${READER}
              ${MENU}
              const cont = [...menu.querySelectorAll('label.fm-check input')][0];
              if (!cont.checked) click(cont);
              key(menu, 'Escape', { code: 'Escape' });
              await waitFor(() => sections().join() === '43:2,43:3,43:4', 15000, 'John 2, 3 and 4').catch(() => null);
              const start = { sections: sections(), titles: [...el.querySelectorAll('.rd-title')].map((t) => t.textContent.trim()), passage: q.passage('A') };
              // Scroll John 4 up to the top of the view: the reading line (a third down) is in it.
              // John 4 is looked up by its key each time: as the new center chapter it is drawn by the
              // reader's own chapter view, no longer by the neighbour element it had before.
              const four = () => el.querySelector('[data-cs="43:4"]');
              const at = () => { const f = four(); return f ? f.getBoundingClientRect().top - scroll.getBoundingClientRect().top : NaN; };
              scroll.scrollTop += at();
              scroll.dispatchEvent(new Event('scroll'));
              await waitFor(() => q.passage('A').chapter === 4, 10000, 'group A at John 4').catch(() => null);
              await waitFor(() => sections().includes('43:5'), 10000, 'John 5 added').catch(() => null);
              await settle(3000, 300);
              return { start, after: { sections: sections(), passage: q.passage('A'), offset: Math.round(at()) } };
            `, 60000);
            ctx.check('John 2, 3 and 4 are drawn one after another', JSON.stringify(r.start.sections) === JSON.stringify(['43:2', '43:3', '43:4']), r.start);
            ctx.check('every chapter has its own heading', r.start.titles.length === 3 && r.start.titles.every((t) => /^John [234]$/.test(t)), r.start.titles);
            ctx.check('scrolling into John 4 moves link group A to John 4', r.after.passage.book === 43 && r.after.passage.chapter === 4, r.after);
            ctx.check('the window follows: John 5 is added, John 2 dropped (three chapters)', JSON.stringify(r.after.sections) === JSON.stringify(['43:3', '43:4', '43:5']), r.after);
            ctx.check('John 4 stays where it was on screen', Number.isFinite(r.after.offset) && Math.abs(r.after.offset) <= 4, r.after);
          },
        },
        {
          name: 'reading ruler',
          async run(ctx) {
            const r = await ctx.page(`
              ${READER}
              scroll.focus();
              key(document.activeElement, 'u', { mod: true, alt: true, code: 'KeyU' });
              const ruler = await waitFor(() => el.querySelector('.ruler'), 5000, 'ruler').catch(() => null);
              const band = () => el.querySelector('.ruler-band')?.style.transform || '';
              const before = band();
              const passage = q.passage('A');
              scroll.focus();
              key(scroll, 'ArrowDown', { code: 'ArrowDown' });
              await sleep(200);
              const after = band();
              const dim = ruler ? getComputedStyle(el.querySelector('.ruler-shade')).opacity : '';
              key(document.activeElement, 'u', { mod: true, alt: true, code: 'KeyU' });
              const gone = await waitFor(() => !el.querySelector('.ruler'), 5000, 'ruler hidden').then(() => true).catch(() => false);
              return { shown: !!ruler, hidden: ruler?.getAttribute('aria-hidden'), before, after, dim, passage, now: q.passage('A'), gone, saved: saved() };
            `, 40000);
            ctx.check('the shortcut shows the reading ruler over the reader', r.shown === true && r.hidden === 'true', r);
            ctx.check('the rest of the text is dimmed', Number(r.dim) > 0 && Number(r.dim) < 1, r);
            ctx.check('↓ moves the band one line down', r.before !== '' && r.after !== r.before, r);
            ctx.check('↓ does not step the verse while the ruler is on', JSON.stringify(r.now) === JSON.stringify(r.passage), r);
            ctx.check('the shortcut hides the ruler again', r.gone === true && r.saved.ruler === false, r);
          },
        },
        {
          name: 'leave',
          async run(ctx) {
            const r = await ctx.page(`
              ${READER}
              ${MENU}
              const cont = [...menu.querySelectorAll('label.fm-check input')][0];
              if (cont.checked) click(cont);
              const def = menu.querySelector('.fm-seg button');
              if (def) click(def);
              // The first Esc closes the menu; the next one, with nothing else open, leaves.
              key(menu, 'Escape', { code: 'Escape' });
              const menuClosed = await waitFor(() => !document.querySelector('.fm-menu'), 3000, 'focus menu closed').then(() => true).catch(() => false);
              await settle(2000, 200);
              const blockers = q.escBlockers();
              const active = document.activeElement;
              key(document.body, 'Escape', { code: 'Escape' });
              const left = await waitFor(() => !document.querySelector('.app.focus-mode'), 5000, 'focus mode left').then(() => true).catch(() => false);
              // Focus mode is app-wide: the flows after this one start without it.
              if (!left) q.run('focus-mode');
              await settle(3000, 300);
              const why = { menuClosed, blockers, activeTag: active ? active.tagName.toLowerCase() : null, hasFocus: document.hasFocus() };
              return { left, why, measure: document.querySelector('.app').style.getPropertyValue('--reader-measure'), saved: saved(), sections: sections() };
            `, 40000);
            ctx.check('Esc leaves focus mode', r.left === true, r, r.why);
            ctx.check('continuous scroll is off again: one chapter', r.saved.continuous === false && r.sections.length === 0, r);
            ctx.check('no typography preset applies outside focus mode', r.measure === '', r);
          },
        },
      ],
    },
  ],
};
