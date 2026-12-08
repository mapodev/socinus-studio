import { describe, expect, it } from 'vitest';
import { candidateOfTarget, definitionPreview, isWordQuery, parseStrongNumber, passageLabel, resolveQuick, targetOf } from './resolve';
import { formatShortcut, shortcutFromEvent } from './hotkey';

const key = (code: string, mods: Partial<Record<'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey', boolean>> = {}) => ({
  code,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

describe('resolveQuick', () => {
  it('reads German, English and Polish references', () => {
    for (const [input, lang] of [['Joh 3,16', 'de'], ['John 3:16', 'en'], ['J 3,16', 'pl']] as const) {
      const [first] = resolveQuick(input, lang);
      expect(first, input).toMatchObject({ kind: 'passage', from: 43_003_016, to: 43_003_016 });
    }
    expect(resolveQuick('Rz 8,28', 'pl')[0]).toMatchObject({ kind: 'passage', from: 45_008_028 });
    expect(resolveQuick('1 Kor 13', 'de')[0]).toMatchObject({ kind: 'passage', from: 46_013_001, to: 46_013_013 });
    expect(resolveQuick('Röm 8,28-30', 'de')[0]).toMatchObject({ from: 45_008_028, to: 45_008_030 });
  });

  it('labels passages in the UI language', () => {
    expect(resolveQuick('John 3:16', 'en')[0]!.label).toBe(passageLabel(43_003_016, 43_003_016, 'en'));
    expect(passageLabel(43_003_016, 43_003_016, 'de')).toMatch(/3,16/);
    expect(passageLabel(43_003_016, 43_003_016, 'en')).toMatch(/3:16/);
  });

  it('offers every book of an ambiguous short form', () => {
    const hits = resolveQuick('ph 1 1', 'en');
    expect(hits.map((h) => (h.kind === 'passage' ? Math.floor(h.from / 1_000_000) : 0)).sort()).toEqual([50, 57]);
  });

  it('reads Strong numbers', () => {
    expect(resolveQuick('G26', 'de')).toEqual([{ kind: 'strong', testament: 'NT', number: 26, label: 'G26' }]);
    expect(resolveQuick(' h 430 ', 'en')[0]).toMatchObject({ kind: 'strong', testament: 'OT', number: 430, label: 'H430' });
    expect(parseStrongNumber('G0026')).toEqual({ testament: 'NT', number: 26 });
    expect(parseStrongNumber('G0')).toBeNull();
    expect(parseStrongNumber('G26a')).toBeNull();
  });

  it('treats other letters as a word, with passage names offered too', () => {
    expect(resolveQuick('Gnade', 'de')).toEqual([{ kind: 'word', text: 'Gnade', label: 'Gnade' }]);
    expect(resolveQuick('łaska', 'pl')[0]).toMatchObject({ kind: 'word', text: 'łaska' });
    // A full passage name comes first, the word after it.
    const named = resolveQuick('Bergpredigt', 'de');
    expect(named[0]).toMatchObject({ kind: 'passage', from: 40_005_001, pericope: 'Bergpredigt' });
    expect(named.some((c) => c.kind === 'word')).toBe(true);
    // A word that only starts a passage name stays a word first.
    const partial = resolveQuick('Seligpreis', 'de');
    expect(partial[0]).toMatchObject({ kind: 'word' });
    expect(partial.some((c) => c.kind === 'passage')).toBe(true);
  });

  it('returns nothing for empty or unusable input', () => {
    expect(resolveQuick('', 'de')).toEqual([]);
    expect(resolveQuick('   ', 'en')).toEqual([]);
    expect(resolveQuick('???', 'en')).toEqual([]);
    expect(resolveQuick('Joh 99,1', 'de')).toEqual([]);
    expect(isWordQuery('x')).toBe(false);
    expect(isWordQuery('a'.repeat(81))).toBe(false);
    expect(isWordQuery("Gottes Sohn")).toBe(true);
  });

  it('maps candidates to workspace targets and back', () => {
    const [passage] = resolveQuick('Joh 3,16', 'de');
    expect(targetOf(passage!)).toEqual({ kind: 'passage', from: 43_003_016, to: 43_003_016 });
    expect(targetOf(resolveQuick('G26', 'de')[0]!)).toEqual({ kind: 'strong', testament: 'NT', number: 26 });
    expect(targetOf(resolveQuick('grace', 'en')[0]!)).toEqual({ kind: 'word', text: 'grace' });
    expect(candidateOfTarget({ kind: 'passage', from: 1, to: 2 }, 'x')).toMatchObject({ kind: 'passage', label: 'x' });
    expect(candidateOfTarget({ kind: 'plans' }, 'x')).toBeNull();
  });
});

describe('hotkeys', () => {
  it('records accelerators in the global-shortcut format', () => {
    expect(shortcutFromEvent(key('Space', { altKey: true }))).toBe('Alt+Space');
    expect(shortcutFromEvent(key('Space', { ctrlKey: true, altKey: true }))).toBe('Control+Alt+Space');
    expect(shortcutFromEvent(key('KeyL', { metaKey: true, shiftKey: true }))).toBe('Super+Shift+KeyL');
    expect(shortcutFromEvent(key('F9'))).toBe('F9');
    // Modifiers alone, plain Escape and unknown keys do not finish a recording.
    expect(shortcutFromEvent(key('AltLeft', { altKey: true }))).toBeNull();
    expect(shortcutFromEvent(key('Escape'))).toBeNull();
    expect(shortcutFromEvent(key('IntlBackslash', { altKey: true }))).toBeNull();
  });

  it('shows accelerators the way each platform writes them', () => {
    expect(formatShortcut('Alt+Space', true)).toBe('⌥Space');
    expect(formatShortcut('Super+Shift+KeyL', true)).toBe('⇧⌘L');
    expect(formatShortcut('Control+Alt+Space', false)).toBe('Ctrl+Alt+Space');
    expect(formatShortcut('Super+Digit1', false)).toBe('Win+1');
    expect(formatShortcut('CommandOrControl+KeyK', true)).toBe('⌘K');
    expect(formatShortcut('', false)).toBe('');
  });
});

describe('definitionPreview', () => {
  it('turns the lexicon markup into short styled runs', () => {
    const runs = definitionPreview('<b>ἀγάπη</b>, love<br/><i>esteem</i>');
    expect(runs.map((r) => r.text).join('')).toBe('ἀγάπη, love esteem');
    expect(runs[0]).toMatchObject({ bold: true, italic: false });
    expect(runs.at(-1)).toMatchObject({ text: 'esteem', italic: true });
  });

  it('cuts long definitions at a word', () => {
    const runs = definitionPreview(`<b>x</b> ${'word '.repeat(200)}`, 40);
    const text = runs.map((r) => r.text).join('');
    expect(text.length).toBeLessThanOrEqual(41);
    expect(text.endsWith('word…')).toBe(true);
  });
});
