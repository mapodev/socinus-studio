import { describe, expect, it } from 'vitest';
import { parseQuery, parseStrong } from './query';

const t = (text: string) => ({ kind: 'term', text });

describe('parseQuery', () => {
  it('Wörter sind UND-verknüpft', () => {
    expect(parseQuery('Gott Liebe').query.all).toEqual([[t('Gott')], [t('Liebe')]]);
  });
  it('Phrase in Anführungszeichen, auch typografisch', () => {
    expect(parseQuery('„falsche Propheten“').query.all).toEqual([[{ kind: 'phrase', text: 'falsche Propheten' }]]);
    expect(parseQuery('"Also hat Gott"').query.all[0]![0]!.kind).toBe('phrase');
  });
  it('ODER in drei Schreibweisen', () => {
    const want = [[t('Gnade'), t('Liebe')]];
    expect(parseQuery('Gnade ODER Liebe').query.all).toEqual(want);
    expect(parseQuery('Gnade OR Liebe').query.all).toEqual(want);
    expect(parseQuery('Gnade|Liebe').query.all).toEqual(want);
  });
  it('kleines oder bleibt Suchwort', () => {
    expect(parseQuery('Gnade oder Liebe').query.all).toHaveLength(3);
  });
  it('NICHT und Minus', () => {
    expect(parseQuery('Gnade NICHT Gesetz').query.not).toEqual([t('Gesetz')]);
    expect(parseQuery('Gnade -"falsche Propheten"').query.not).toEqual([{ kind: 'phrase', text: 'falsche Propheten' }]);
    expect(parseQuery('Segens-Wort').query.all[0]![0]).toEqual({ kind: 'phrase', text: 'Segens Wort' });
  });
  it('Platzhalter', () => {
    expect(parseQuery('Gerechtig*').query.all).toEqual([[{ kind: 'prefix', text: 'Gerechtig' }]]);
    expect(parseQuery('*heit gl?ube').query.all).toEqual([[{ kind: 'wild', text: '*heit' }], [{ kind: 'wild', text: 'gl?ube' }]]);
    expect(parseQuery('G*tt, ODER Herr').query.all).toEqual([[{ kind: 'wild', text: 'G*tt' }, t('Herr')]]);
    // a question mark at the end is punctuation
    expect(parseQuery('Gott?').query.all).toEqual([[t('Gott')]]);
    expect(parseQuery('-sünd?').query.not).toEqual([t('sünd')]);
  });
  it('NEAR mit und ohne Abstand', () => {
    expect(parseQuery('Gott NEAR/3 Liebe').query.near).toEqual([{ a: t('Gott'), b: t('Liebe'), distance: 3 }]);
    expect(parseQuery('Gott NEAR Liebe').query.near[0]!.distance).toBe(10);
    expect(parseQuery('Gott NEAR Liebe').query.all).toEqual([]);
  });
  it('freundliche Fehler statt Syntaxfehler', () => {
    expect(parseQuery('').error).toBe('empty');
    expect(parseQuery('   ').error).toBe('empty');
    expect(parseQuery('NICHT Gott').error).toBe('onlyNot');
    expect(parseQuery('"Gott').warnings).toContain('quoteOpen');
    expect(parseQuery('Gott ODER').warnings).toContain('opDangling');
    expect(parseQuery('NEAR Gott').warnings).toContain('nearBad');
    expect(parseQuery('(a AND b) * ) "').error).toBeNull();
    expect(parseQuery('*** --- ((( )))').error).toBe('empty');
  });
  it('firstWord', () => {
    expect(parseQuery('Rechtfertigung Glaube').firstWord).toBe('Rechtfertigung');
  });
});

describe('parseStrong', () => {
  it('erkennt G26 und H430', () => {
    expect(parseStrong('G26')).toEqual({ testament: 'NT', number: 26 });
    expect(parseStrong('h 430')).toEqual({ testament: 'OT', number: 430 });
    expect(parseStrong('Gott')).toBeNull();
    expect(parseStrong('G0')).toBeNull();
  });
});
