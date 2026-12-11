/** Counts in the timeline and the atlas read correctly for one, few and many (DE/EN/PL). */
import { describe, expect, it } from 'vitest';
import { plural, translate, type UiLang } from '../../app/i18n';
import './texts';
import '../openviews/texts';

const say = (lang: UiLang, base: string, n: number) => translate(lang, plural(base, n, lang), { n });

describe('plural forms', () => {
  it('timeline: passages and authors of the pre-Nicene summary', () => {
    expect(say('en', 'timeline.fathers.passages', 1)).toBe('1 passage');
    expect(say('en', 'timeline.fathers.authors', 1)).toBe('1 author');
    expect(say('de', 'timeline.fathers.passages', 1)).toBe('1 Stelle');
    expect(say('de', 'timeline.fathers.authors', 1)).toBe('1 Autor');
    expect(say('pl', 'timeline.fathers.passages', 3)).toBe('3 miejsca');
    expect(say('pl', 'timeline.fathers.passages', 5)).toBe('5 miejsc');
    expect(say('pl', 'timeline.fathers.authors', 1)).toBe('1 autora');
    expect(translate('en', 'timeline.fathers.summary', { passages: '1 passage', authors: '1 author' })).toBe('1 passage in 1 author');
  });

  it('timeline: Socinian authors and passages', () => {
    expect(say('en', 'timeline.socinians.summary', 1)).toBe('1 author cites the verse');
    expect(say('de', 'timeline.socinians.summary', 1)).toBe('1 Autor zitiert den Vers');
    expect(say('pl', 'timeline.socinians.passages', 2)).toBe('2 miejsca w dziele');
    expect(say('en', 'timeline.socinians.more', 1)).toBe('1 passage in the context rail');
  });

  it('atlas: verses of a place', () => {
    expect(say('en', 'atlas.verses', 1)).toBe('1 verse');
    expect(say('de', 'atlas.verses', 1)).toBe('1 Vers');
    expect(say('pl', 'atlas.verses', 2)).toBe('2 wersety');
    expect(say('pl', 'atlas.verses', 12)).toBe('12 wersetów');
  });
});
