/**
 * Settings: the interface language switch (DE/EN/PL) and the UI follows.
 *
 *  - language switch: in Settings › General, "Deutsch", "Polski" and "English" switch the setting
 *    `uiLang`, the document language, the settings dialog's title, the reader's tab title and the
 *    reader's "Next chapter" button; Escape closes the dialog.
 */
const LANGS = [
  { button: 'Deutsch', lang: 'de', settings: 'Einstellungen', tab: 'Bibel', next: 'Nächstes Kapitel' },
  { button: 'Polski', lang: 'pl', settings: 'Ustawienia', tab: 'Biblia', next: 'Następny rozdział' },
  { button: 'English', lang: 'en', settings: 'Settings', tab: 'Bible', next: 'Next chapter' },
];

export default {
  area: 'settings',
  covers: { panels: [], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'language switch',
      steps: [
        {
          name: 'language switch',
          async run(ctx) {
            const r = await ctx.page(`
              const q = await qa();
              const reader = await resetLayout();
              q.run('settings');
              const dialog = await waitFor(() => document.querySelector('.set-dialog[role="dialog"]'), 8000, 'settings dialog');
              const out = [];
              for (const want of ${JSON.stringify(LANGS)}) {
                const group = await waitFor(() => document.querySelector('.set-dialog .set-seg[role="radiogroup"]'), 5000, 'language buttons');
                const groups = [...document.querySelectorAll('.set-dialog .set-seg[role="radiogroup"]')];
                const button = groups.flatMap((g) => [...g.querySelectorAll('button[role="radio"]')]).find((b) => b.textContent.trim() === want.button);
                if (!button) { out.push({ want: want.lang, button: false }); continue; }
                click(button);
                await waitFor(() => document.documentElement.lang === want.lang, 5000, 'document language').catch(() => null);
                await settle(3000, 300);
                const d = document.querySelector('.set-dialog[role="dialog"]');
                const tabs = [...document.querySelectorAll('.dv-tab .dv-default-tab-content')].map((t) => t.textContent.trim());
                const rel = q.element(reader);
                const next = !!rel && [...rel.querySelectorAll('button[aria-label]')].some((b) => b.getAttribute('aria-label') === want.next);
                out.push({ want: want.lang, ui: q.settings().uiLang, html: document.documentElement.lang, dialog: d?.getAttribute('aria-label') ?? '', tabs, next, checked: button.getAttribute('aria-checked') });
              }
              key(document.querySelector('.set-dialog') || document.body, 'Escape', { code: 'Escape' });
              const closed = await waitFor(() => !document.querySelector('.set-dialog'), 5000, 'dialog closed').then(() => true).catch(() => false);
              return { out, closed };
            `);
            for (const want of LANGS) {
              const got = r.out.find((o) => o.want === want.lang) ?? {};
              ctx.check(`"${want.button}" switches the interface language to ${want.lang}`, got.ui === want.lang && got.html === want.lang && got.checked === 'true', got);
              ctx.check(`the settings dialog is titled "${want.settings}"`, got.dialog === want.settings, got.dialog);
              ctx.check(`the reader tab is titled "${want.tab}"`, (got.tabs ?? []).includes(want.tab), got.tabs);
              ctx.check(`the reader's button reads "${want.next}"`, got.next === true, got);
            }
            ctx.check('Escape closes the settings dialog', r.closed === true, r);
          },
        },
      ],
    },
  ],
};
