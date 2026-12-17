import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultOffers, rememberTarget, showInOffer } from './showIn';
import { useSettings } from '../../app/store';

const undoCalls: unknown[] = [];
vi.mock('../../ipc/undo', () => ({
  undoApi: { recordUi: (entry: unknown) => (undoCalls.push(entry), Promise.resolve(1)) },
}));

const V = [
  { code: 'LUT1912', lang: 'de', protected: false },
  { code: 'ELB1905', lang: 'de', protected: false },
  { code: 'PROTECTED_TEST', lang: 'de', protected: true },
  { code: 'KJV', lang: 'en', protected: false },
  { code: 'PLBG', lang: 'pl', protected: false },
  { code: 'U_BW', lang: 'pl', protected: false },
];
const DEFAULTS = defaultOffers('de', { de: 'LUT1912', en: 'KJV', pl: 'PLBG' });

describe('show in …', () => {
  beforeEach(() => {
    undoCalls.length = 0;
    useSettings.setState({ targetEdition: '' });
  });

  it('offers the remembered edition, then leads back where the reader came from', () => {
    expect(showInOffer('LUT1912', 'U_BW', undefined, V, DEFAULTS)).toBe('U_BW');
    expect(showInOffer('U_BW', 'U_BW', 'LUT1912', V, DEFAULTS)).toBe('LUT1912');
  });

  it('without a choice offers a default Bible of another language, the UI language first', () => {
    expect(DEFAULTS).toEqual(['LUT1912', 'PLBG', 'KJV']);
    expect(showInOffer('LUT1912', '', undefined, V, DEFAULTS)).toBe('PLBG');
    expect(showInOffer('U_BW', '', undefined, V, DEFAULTS)).toBe('LUT1912');
    expect(showInOffer('KJV', 'GONE', undefined, V, DEFAULTS)).toBe('LUT1912');
  });

  it('falls back to any free edition of another language, else none', () => {
    const two = [V[0]!, V[2]!, { code: 'X', lang: 'fr', protected: false }];
    expect(showInOffer('LUT1912', '', undefined, two, ['LUT1912'])).toBe('X');
    expect(showInOffer('LUT1912', '', undefined, [V[0]!, V[1]!], ['LUT1912'])).toBeNull();
  });

  it('remembers the chosen edition as one undoable settings change', () => {
    rememberTarget('U_BW');
    rememberTarget('U_BW');
    expect(useSettings.getState().targetEdition).toBe('U_BW');
    expect(undoCalls).toHaveLength(1);
    expect(undoCalls[0]).toMatchObject({ type: 'settings.patch', labelKey: 'undo.lookup.target', undo: { targetEdition: '' }, redo: { targetEdition: 'U_BW' } });
  });
});
