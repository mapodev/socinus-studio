import { describe, expect, it } from 'vitest';
import { formatDeepLink, isDeepLink, parseDeepLink, refLink, type DeepLink } from './deeplink';

const JOHN_3_16 = 43_003_016;

describe('parseDeepLink', () => {
  it('reads OSIS passages: verse, range, chapter, chapter range', () => {
    expect(parseDeepLink('socinusstudio://ref/John.3.16')).toEqual({ kind: 'ref', from: JOHN_3_16, to: JOHN_3_16 });
    expect(parseDeepLink('socinusstudio://ref/John.3.16-John.3.18')).toEqual({ kind: 'ref', from: JOHN_3_16, to: 43_003_018 });
    expect(parseDeepLink('socinusstudio://ref/Rom.8')).toEqual({ kind: 'ref', from: 45_008_000, to: 45_008_999 });
    expect(parseDeepLink('socinusstudio://ref/Gen.1-Gen.2')).toEqual({ kind: 'ref', from: 1_001_000, to: 1_002_999 });
  });

  it('reads references typed in German, English and Polish', () => {
    expect(parseDeepLink('socinusstudio://ref/Joh%203%2C16', 'de')).toMatchObject({ from: JOHN_3_16, to: JOHN_3_16 });
    expect(parseDeepLink('socinusstudio://ref/Joh 3,16', 'de')).toMatchObject({ from: JOHN_3_16 });
    expect(parseDeepLink('socinusstudio://ref/John%203:16-18', 'en')).toMatchObject({ from: JOHN_3_16, to: 43_003_018 });
    expect(parseDeepLink('socinusstudio://ref/Rz%208,28', 'pl')).toMatchObject({ from: 45_008_028 });
    // The interface language is only tried first: a German reference also works in English.
    expect(parseDeepLink('socinusstudio://ref/Röm%208,28', 'en')).toMatchObject({ from: 45_008_028 });
    expect(parseDeepLink('socinusstudio://ref/1%20Kor%2013', 'pl')).toMatchObject({ from: 46_013_001, to: 46_013_013 });
  });

  it('keeps a valid edition and rejects odd ones', () => {
    expect(parseDeepLink('socinusstudio://ref/John.3.16?v=KJV')).toEqual({ kind: 'ref', from: JOHN_3_16, to: JOHN_3_16, version: 'KJV' });
    expect(parseDeepLink('socinusstudio://ref/John.3.16?version=LUT1912')).toMatchObject({ version: 'LUT1912' });
    expect(parseDeepLink('socinusstudio://ref/John.3.16?v=%3Cscript%3E')).toBeNull();
  });

  it('reads words, works, dossiers, notes and searches', () => {
    expect(parseDeepLink('socinusstudio://word/G26')).toEqual({ kind: 'word', testament: 'NT', number: 26 });
    expect(parseDeepLink('socinusstudio://word/h0430')).toEqual({ kind: 'word', testament: 'OT', number: 430 });
    expect(parseDeepLink('socinusstudio://work/1-johannes-kommentar?lang=de#b123')).toEqual({ kind: 'work', slug: '1-johannes-kommentar', lang: 'de', block: 123 });
    expect(parseDeepLink('socinusstudio://work/katechismus#s45')).toEqual({ kind: 'work', slug: 'katechismus', section: 45 });
    expect(parseDeepLink('socinusstudio://work/katechismus#77')).toEqual({ kind: 'work', slug: 'katechismus', block: 77 });
    expect(parseDeepLink('socinusstudio://dossier/john-1-1')).toEqual({ kind: 'dossier', id: 'john-1-1' });
    expect(parseDeepLink('socinusstudio://note/0123456789abcdef0123456789abcdef')).toEqual({ kind: 'note', uid: '0123456789abcdef0123456789abcdef' });
    expect(parseDeepLink('socinusstudio://search?q=Logos%20Gottes&in=works')).toEqual({ kind: 'search', q: 'Logos Gottes', scope: 'works' });
    expect(parseDeepLink('socinusstudio://search?q=grace+of+God')).toEqual({ kind: 'search', q: 'grace of God' });
  });

  it('accepts scheme variants and a trailing slash', () => {
    expect(parseDeepLink('SocinusStudio://REF/John.3.16/')).toMatchObject({ kind: 'ref', from: JOHN_3_16 });
    expect(parseDeepLink('socinusstudio:word/G26')).toMatchObject({ kind: 'word', number: 26 });
    expect(parseDeepLink('  socinusstudio://word/G26  ')).toMatchObject({ kind: 'word' });
  });

  it('rejects other schemes, unknown routes and broken input', () => {
    for (const bad of [
      'https://example.org/ref/John.3.16',
      'socinusstudio://',
      'socinusstudio://unknown/x',
      'socinusstudio://ref/',
      'socinusstudio://ref/Nonsense 99',
      'socinusstudio://word/X12',
      'socinusstudio://word/G0',
      'socinusstudio://work/../../etc/passwd',
      'socinusstudio://work/k?lang=deutsch',
      'socinusstudio://note/ABC',
      'socinusstudio://search?q=',
      'socinusstudio://ref/%E0%A4%A',
      `socinusstudio://search?q=${'x'.repeat(3000)}`,
    ]) {
      expect(parseDeepLink(bad), bad).toBeNull();
    }
  });
});

describe('formatDeepLink', () => {
  it('writes canonical links', () => {
    expect(formatDeepLink(refLink(JOHN_3_16))).toBe('socinusstudio://ref/John.3.16');
    expect(formatDeepLink(refLink(JOHN_3_16, 43_003_018, 'KJV'))).toBe('socinusstudio://ref/John.3.16-John.3.18?v=KJV');
    expect(formatDeepLink(refLink(45_008_000, 45_008_999))).toBe('socinusstudio://ref/Rom.8');
    expect(formatDeepLink({ kind: 'word', testament: 'OT', number: 430 })).toBe('socinusstudio://word/H430');
    expect(formatDeepLink({ kind: 'work', slug: 'katechismus', lang: 'pl', block: 5 })).toBe('socinusstudio://work/katechismus?lang=pl#b5');
    expect(formatDeepLink({ kind: 'search', q: 'Logos & Gott', scope: 'bible' })).toBe('socinusstudio://search?q=Logos%20%26%20Gott&in=bible');
  });

  it('round-trips every kind', () => {
    const links: DeepLink[] = [
      refLink(JOHN_3_16),
      refLink(JOHN_3_16, 43_004_002, 'LUT1912'),
      refLink(19_119_000, 19_119_999),
      { kind: 'word', testament: 'NT', number: 3056 },
      { kind: 'work', slug: 'de-uno-deo', lang: 'en', section: 12 },
      { kind: 'work', slug: 'katechismus' },
      { kind: 'dossier', id: 'rom-9-5' },
      { kind: 'note', uid: 'abcdef0123456789' },
      { kind: 'search', q: 'Sohn Gottes „vor aller Zeit“', scope: 'works' },
    ];
    for (const l of links) expect(parseDeepLink(formatDeepLink(l)), formatDeepLink(l)).toEqual(l);
  });

  it('isDeepLink only checks the scheme', () => {
    expect(isDeepLink('socinusstudio://x')).toBe(true);
    expect(isDeepLink('https://socinusstudio')).toBe(false);
  });
});
