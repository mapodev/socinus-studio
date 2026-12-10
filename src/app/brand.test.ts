import { describe, expect, it } from 'vitest';
import { dictionaries, UI_LANGS } from './i18n';
import { MENUS } from './menu/model';

describe('product name', () => {
  it('is "Socinus Studio" in every locale, never "Sozzini Studio"', () => {
    for (const lang of UI_LANGS) {
      for (const [key, text] of Object.entries(dictionaries()[lang])) {
        expect(text, `${lang}:${key}`).not.toContain('Sozzini Studio');
      }
    }
    expect(dictionaries().de['app.name']).toBe('Socinus Studio');
  });
  it('is "Socinus Studio" in the menus', () => {
    expect(JSON.stringify(MENUS)).not.toContain('Sozzini Studio');
  });
});
