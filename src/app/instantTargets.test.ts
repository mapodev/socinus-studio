// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { INSTANT_HIDE_DELAY, INSTANT_SHOW_DELAY, instantAttrs, keyboardTarget, parseInstant, targetKey, targetOf, wordAttrs } from './instantTargets';

afterEach(() => {
  document.body.innerHTML = '';
});

function el(html: string): Element {
  document.body.innerHTML = html;
  return document.body.querySelector('[data-t]')!;
}

describe('instant details targets', () => {
  it('builds and parses every kind', () => {
    expect(wordAttrs('NT', 3056)).toEqual({ 'data-instant': 'word:G3056' });
    expect(wordAttrs('OT', 430)).toEqual({ 'data-instant': 'word:H430' });
    expect(parseInstant('word:g3056')).toEqual({ kind: 'word', testament: 'NT', number: 3056 });
    expect(parseInstant('word:H430')).toEqual({ kind: 'word', testament: 'OT', number: 430 });
    expect(parseInstant(instantAttrs('author', 'Faustus Socinus')['data-instant'])).toEqual({ kind: 'author', name: 'Faustus Socinus' });
    expect(parseInstant('work:12')).toEqual({ kind: 'work', id: 12 });
    expect(parseInstant('book:43', 'B')).toEqual({ kind: 'book', book: 43, group: 'B' });
    expect(parseInstant('dossier:joh-1-1')).toEqual({ kind: 'dossier', id: 'joh-1-1' });
  });

  it('refuses malformed values', () => {
    for (const bad of [null, '', 'word', 'word:', 'word:X12', 'word:G123456', 'work:0', 'work:1.5', 'book:67', 'book:0', 'dossier:<x>', 'note:1', `author:${'x'.repeat(201)}`]) {
      expect(parseInstant(bad), String(bad)).toBeNull();
    }
    // Ids are cut to the bound when built.
    expect(instantAttrs('author', 'y'.repeat(300))['data-instant']).toHaveLength('author:'.length + 200);
  });

  it('reads passages, instant attributes and note wiki links, with the link group of a container', () => {
    expect(targetOf(el('<div data-passage-group="C"><a data-t data-passage-from="43003016" data-passage-to="43003017">x</a></div>'))).toEqual({ kind: 'passage', from: 43003016, to: 43003017, group: 'C' });
    expect(targetOf(el('<a data-t data-wiki-target="ref" data-wiki-from="45001001">Röm 1,1</a>'))).toEqual({ kind: 'passage', from: 45001001, to: 45001001, group: 'A' });
    expect(targetOf(el('<button data-t data-instant="book:1">Gen</button>'))).toEqual({ kind: 'book', book: 1, group: 'A' });
    expect(targetOf(el('<a data-t data-wiki-target="doc" data-wiki-key="x">Doc</a>'))).toBeNull();
    expect(targetKey({ kind: 'word', testament: 'NT', number: 26 })).toBe('word:NT26');
  });

  it('finds the keyboard target: the focused element, or the link at the caret inside it', () => {
    document.body.innerHTML = '<button data-instant="work:3">W</button><div contenteditable="true" tabindex="0"><p>Siehe <a data-passage-from="43001001">Joh 1,1</a> hier</p></div>';
    const button = document.querySelector('button')!;
    button.focus();
    expect(keyboardTarget()).toBe(button);
    const editor = document.querySelector<HTMLElement>('[contenteditable]')!;
    editor.focus();
    const link = editor.querySelector('a')!;
    const sel = document.getSelection()!;
    sel.removeAllRanges();
    const r = document.createRange();
    r.setStart(link.firstChild!, 2);
    r.collapse(true);
    sel.addRange(r);
    expect(keyboardTarget()).toBe(link);
    // The caret outside any target: nothing.
    r.setStart(editor.querySelector('p')!.lastChild!, 1);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
    expect(keyboardTarget()).toBeNull();
  });

  it('one delay for every card', () => {
    expect(INSTANT_SHOW_DELAY).toBe(380);
    expect(INSTANT_HIDE_DELAY).toBe(220);
  });
});
