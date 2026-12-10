import { describe, expect, it } from 'vitest';
import { translate } from '../../app/i18n';
import { backendNote } from './backendNote';

describe('backendNote', () => {
  const short = 'Error: [search:wildShort] Ein Platzhalterwort braucht mindestens zwei Buchstaben.';

  it('shows a wildcard error in the UI language, without the German backend text', () => {
    const en = backendNote(short, (k, v) => translate('en', k, v));
    expect(en).toBe('A wildcard word needs at least two letters.');
    const pl = backendNote(short, (k, v) => translate('pl', k, v));
    expect(pl).not.toMatch(/Platzhalter|\[search:/);
  });

  it('passes other errors through the generic note', () => {
    expect(backendNote('disk full', (k, v) => translate('en', k, v))).toBe('Search failed: disk full');
  });
});
