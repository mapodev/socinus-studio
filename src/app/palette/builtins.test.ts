import { describe, expect, it } from 'vitest';
import { dynamicItems, staticItems } from './builtins';
import { rankItems } from './rank';
import { formatKeys, matchesKeys } from '../actions';
import { useLinks, useSettings } from '../store';
import { setDockApi } from '../workspaceApi';

const ids = (q: string, lang: 'de' | 'en' | 'pl' = 'de') => dynamicItems(q, lang).map((i) => i.id);
const labels = (q: string, lang: 'de' | 'en' | 'pl' = 'de') => dynamicItems(q, lang).map((i) => i.label);

describe('deep links in the one box', () => {
  it('offers to open a pasted socinusstudio:// link and nothing else', () => {
    expect(ids('socinusstudio://ref/John.3.16')).toEqual(['deeplink']);
    expect(labels('socinusstudio://word/G26', 'en')).toEqual(['Open link']);
  });
});

describe('one box: built-in items', () => {
  it('turns references into "go to" and passage-guide items', () => {
    expect(ids('Joh 3,16')).toEqual(['ref', 'ref-guide']);
    expect(labels('jn 1 1', 'en')[0]).toBe('John 1:1');
    expect(labels('Röm 8')[0]).toBe('Römer 8');
    expect(ids('Jn 3,16', 'pl')[0]).toBe('ref');
  });

  it('reads lists, ambiguity, Polish and names', () => {
    expect(labels('Mt 5,3.5.7')[0]).toBe('Matthäus 5,3.5.7');
    expect(labels('Mt 5:3,5,7', 'en')[0]).toBe('Matthew 5:3,5,7');
    expect(ids('ph 1 1')).toEqual(['ref', 'ref-guide', 'ref-1']);
    expect(labels('Rz 8,28', 'pl')[0]).toBe('List do Rzymian 8,28');
    expect(labels('Joh 3 bis 5')[0]).toBe('Johannes 3-5');
    expect(labels('Bergpredigt')[0]).toBe('Bergpredigt · Matthäus 5-7');
    expect(labels('Sermon on the Mount', 'en')[0]).toBe('Sermon on the Mount · Matthew 5-7');
    expect(ids('Kazanie na górze', 'pl')[0]).toBe('pericope-0');
  });

  it('offers lexicon and word study for Strong numbers', () => {
    expect(ids('G26')).toEqual(['strong', 'strong-study', 'strong-report']);
    expect(ids('h430')).toEqual(['strong', 'strong-study', 'strong-report']);
  });

  it('shows the Strong number asked for, also when the open panel follows another link group', () => {
    for (const [query, id, component] of [['report G26', 'intent-report', 'wordstudy'], ['study G26', 'intent-study', 'wordstudy'], ['G26', 'strong-report', 'wordstudy'], ['G26', 'strong-study', 'wordstudy'], ['G26', 'strong', 'lexicon']] as const) {
      for (const group of ['B', null]) {
        useLinks.getState().setWord('A', { testament: 'OT', strong: 1 });
        const panel = { params: { group, testament: 'NT', strong: 3056 } as Record<string, unknown>, api: { component, updateParameters: (p: Record<string, unknown>) => void (panel.params = p), setActive: () => undefined } };
        setDockApi({ panels: [panel] } as never);
        dynamicItems(query, 'en').find((i) => i.id === id)!.run();
        setDockApi(null);
        expect(useLinks.getState().word.A).toMatchObject({ testament: 'NT', strong: 26 });
        expect(panel.params.group, `${query} (${id}), group ${group}`).toBe('A');
      }
    }
  });

  it('understands commands with arguments', () => {
    expect(labels('share John 3:16', 'en')).toEqual(['Share John 3:16']);
    expect(labels('teilen Joh 3,16')).toEqual(['Joh 3,16 teilen'.replace('Joh', 'Johannes')]);
    expect(labels('new slide deck from Rom 8', 'en')).toEqual(['New slide deck from Romans 8']);
    expect(labels('Folien Röm 8')).toEqual(['Neue Präsentation aus Römer 8']);
    expect(labels('slajdy Rom 8', 'pl')[0]).toContain('8');
    expect(labels('search: grace', 'en')).toEqual(['Search: “grace”']);
    expect(labels('Stellenführer Joh 3')).toEqual(['Stellenführer zu Johannes 3']);
    expect(labels('study G26', 'en')).toEqual(['Word study G26']);
    expect(labels('report G26', 'en')).toEqual(['Word-study report G26']);
    expect(labels('Bericht H430')).toEqual(['Wortstudien-Bericht H430']);
    expect(labels('raport g26', 'pl')).toEqual(['Raport ze studium słowa G26']);
    expect(ids('notiz')).toEqual(['intent-note']);
  });

  it('uses the current passage when a command has no argument', () => {
    expect(labels('share', 'en')[0]).toMatch(/^Share John 1/);
  });

  it('reaches every panel and action by typing, in any UI language', () => {
    useSettings.setState({ uiLang: 'de' }); // the current language is ranked apart; pin it, whatever the OS language
    const all = staticItems('de');
    const top = (q: string) => rankItems(all, q)[0]?.id;
    expect(top('wortstudie')).toBe('open-wordstudy');
    expect(top('word study')).toBe('open-wordstudy');
    expect(top('folien')).toBe('open-slides');
    expect(top('einstellungen')).toBe('action-settings');
    expect(top('dunkel')).toBe('action-theme-dark');
    expect(top('english')).toBe('action-lang-en');
    expect(top('layout zur')).toBe('action-layout-reset');
    expect(top('querverweise')).toBe('open-crossrefs');
    expect(top('neue notiz')).toBe('action-new-note');
    for (const id of ['open-share', 'open-notes', 'open-collections', 'open-library', 'open-work', 'open-guide', 'open-search', 'open-compare']) {
      expect(all.some((i) => i.id === id)).toBe(true);
    }
    expect(all.find((i) => i.id === 'action-new-note')?.shortcut).toBeTruthy();
  });
});

describe('shortcuts', () => {
  it('formats per platform', () => {
    expect(formatKeys('mod+shift+n', true)).toBe('⇧⌘N');
    expect(formatKeys('mod+,', true)).toBe('⌘,');
    expect(formatKeys('mod+k', false)).toBe('Ctrl+K');
  });

  it('matches key events', () => {
    const ev = (key: string, o: Partial<KeyboardEvent> = {}) => ({ key, code: '', metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...o });
    expect(matchesKeys('mod+k', ev('k', { metaKey: true }), true)).toBe(true);
    expect(matchesKeys('mod+k', ev('k', { ctrlKey: true }), false)).toBe(true);
    expect(matchesKeys('mod+k', ev('k', { metaKey: true, shiftKey: true }), true)).toBe(false);
    expect(matchesKeys('mod+=', ev('+', { metaKey: true }), true)).toBe(true);
    expect(matchesKeys('mod+\\', ev('«', { metaKey: true, code: 'Backslash' }), true)).toBe(true);
  });
});
