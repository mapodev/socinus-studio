import { afterEach, describe, expect, it, vi } from 'vitest';
import { citeApi, type LexiconEntry } from '../../ipc/api';
import { citeLangFor, copyQuotable, lexiconQuotable, type Quotable } from './copy';
import { useCiteSettings } from './settings';

const work: Quotable = {
  source: { type: 'work', slug: 'ueber-die-obrigkeit', lang: 'de', title: 'Über die Obrigkeit', author: 'Fausto Sozzini', section: 'Kapitel 1', yearOrig: null, revision: '8ad3cac7' },
  text: 'Gott ist einer.',
  quoted: true,
  textLang: 'de',
  truncated: true,
};

afterEach(() => {
  vi.restoreAllMocks();
  useCiteSettings.setState({ style: 'plain', citeLang: 'auto', footnoteFormat: 'word' });
});

describe('copy with citation', () => {
  it('uses the default style and the language of the text', async () => {
    const write = vi.spyOn(citeApi, 'clipboardWrite').mockResolvedValue(['plain', 'html', 'rtf']);
    useCiteSettings.setState({ style: 'mla' });
    const r = await copyQuotable(work, 'cited');
    expect(r).toEqual({ flavours: ['plain', 'html', 'rtf'], truncated: true });
    expect(write.mock.calls[0]?.[0].plain).toBe('„Gott ist einer.“ (Sozzini, Kapitel 1)');
  });

  it('follows a fixed citation language and numbers Markdown footnotes', async () => {
    const write = vi.spyOn(citeApi, 'clipboardWrite').mockResolvedValue(['plain']);
    useCiteSettings.setState({ style: 'apa', citeLang: 'en' });
    expect(citeLangFor('de')).toBe('en');
    await copyQuotable(work, 'markdown');
    await copyQuotable(work, 'markdown');
    const [a, b] = write.mock.calls.map((c) => c[0].plain);
    expect(a).toMatch(/^“Gott ist einer\.”\[\^(\d+)\]\n\n\[\^\1\]: Sozzini, n\.d\., Kapitel 1\.$/);
    const n = (s: string | undefined) => Number(/\[\^(\d+)\]/.exec(s ?? '')?.[1]);
    expect(n(b)).toBe(n(a) + 1);
  });
});

describe('lexicon entries', () => {
  it('lemma line, gloss and definition as plain text', () => {
    const entry = {
      testament: 'NT',
      number: 26,
      lemma: 'ἀγάπη',
      translit: 'agapē',
      gloss: { text: 'love', lang: 'en', fallback: false },
      def: { text: 'affection, <b>good will</b>', lang: 'en', fallback: false },
    } as LexiconEntry;
    const q = lexiconQuotable(entry, 'de');
    expect(q.text).toBe('ἀγάπη (agapē), G26: love\naffection, good will');
    expect(q.quoted).toBe(false);
    expect(q.textLang).toBe('en');
    expect(q.source).toEqual({ type: 'lexicon', testament: 'NT', number: 26, lemma: 'ἀγάπη', translit: 'agapē' });
  });
});
