import { describe, expect, it } from 'vitest';
import type { ChapterData, ReaderVerse } from '../../../ipc/reader';
import { decodeTokens } from '../../../core/tokens';
import { basisOf, editionWords, filterChapter, pairChapter, pairWords, plainTokensJson, sourceSlots, wordKey, type SourceWord } from './align';
import { slotOf } from './presets';
import { vfTestament } from './useVfReader';

let nextId = 1;
function src(canonId: number, testament: 'OT' | 'NT', surface: string, morph: string, strong: number | null = null, witness = ''): SourceWord {
  const id = nextId++;
  return { id, testament, canonId, ordinal: id, surface, strong, morph, witness };
}

/** Coloured words of verse `verse` of a filtered chapter: [text, slot]. */
function coloured(f: ReturnType<typeof filterChapter>, verse: number): [string, number | undefined][] {
  const row = f.data.verses.find((v) => v.verse === verse)!;
  return decodeTokens(row.tokensJson)
    .filter((t) => f.slots.has(`${verse}:${t.index}`))
    .map((t) => [row.text.slice(t.start, t.end), f.slots.get(`${verse}:${t.index}`)]);
}

function chapter(verses: { verse: number; canonId: number; text: string; tokensJson?: string }[]): ChapterData {
  return {
    verses: verses.map<ReaderVerse>((v) => ({ book: 43, chapter: 1, verse: v.verse, canonId: v.canonId, canonIds: [v.canonId], text: v.text, tokensJson: v.tokensJson ?? '[]' })),
  } as unknown as ChapterData;
}

describe('keys and words', () => {
  it('compares Greek without accents and case, Hebrew by consonants', () => {
    expect(wordKey('Ἐγένετο', 'NT')).toBe(wordKey('ἐγενετο', 'NT'));
    expect(wordKey('בְּ/רֵאשִׁ֖ית', 'OT')).toBe('בראשית');
  });

  it('splits at spaces, punctuation and maqqef, keeping offsets', () => {
    const text = 'אֵ֥ת הַשָּׁמַ֖יִם וְאֵ֥ת הָאָֽרֶץ׃ כָּל־הָעָם';
    const words = editionWords(text, 'OT');
    expect(words.map((w) => w.key)).toEqual(['את', 'השמים', 'ואת', 'הארץ', 'כל', 'העם']);
    expect(text.slice(words[4]!.start, words[4]!.end)).toBe('כָּל');
    const greek = editionWords('πάντα δι’ αὐτοῦ ἐγένετο,', 'NT');
    expect(greek.map((w) => w.key)).toEqual(['παντα', 'δι', 'αυτου', 'εγενετο']);
  });

  it('pairs words by their longest common subsequence', () => {
    expect(pairWords(['a', 'b', 'x', 'c'], ['a', 'c', 'b', 'c'], (x, y) => x === y)).toEqual([0, 2, -1, 3]);
    expect(pairWords([], ['a'], (x, y) => x === y)).toEqual([]);
  });

  it('encodes plain tokens that decode to the same offsets, without word ids', () => {
    const words = editionWords('ἐν ἀρχῇ ἦν ὁ λόγος', 'NT');
    const tokens = decodeTokens(plainTokensJson(words));
    expect(tokens.map((t) => [t.start, t.end, t.srcWordIds.length])).toEqual(words.map((w) => [w.start, w.end, 0]));
  });
});

describe('filterChapter', () => {
  it('colours the aorists of John 1:3 in a Greek edition without tokens; variants stay plain', () => {
    const canon = 43001003;
    const source = [
      src(canon, 'NT', 'πάντα', 'A-NPN'),
      src(canon, 'NT', 'δι’', 'PREP'),
      src(canon, 'NT', 'αὐτοῦ', 'P-GSM'),
      src(canon, 'NT', 'ἐγένετο,', 'V-2ADI-3S'),
      src(canon, 'NT', 'καὶ', 'CONJ'),
      src(canon, 'NT', 'χωρὶς', 'ADV'),
      src(canon, 'NT', 'αὐτοῦ', 'P-GSM'),
      src(canon, 'NT', 'ἐγένετο', 'V-2ADI-3S'),
      src(canon, 'NT', 'οὐδὲ', 'CONJ'),
      src(canon, 'NT', 'ἕν.', 'A-NSN'),
    ];
    // "οὐδὲν" instead of "οὐδὲ ἕν": an edition variant without a partner.
    const data = chapter([{ verse: 3, canonId: canon, text: 'πάντα δι᾽ αὐτοῦ ἐγένετο, καὶ χωρὶς αὐτοῦ ἐγένετο οὐδὲν ὃ γέγονεν.' }]);
    const f = filterChapter(data, source, 'NT', 'tense');
    const tokens = decodeTokens(f.data.verses[0]!.tokensJson);
    const text = f.data.verses[0]!.text;
    const aorist = slotOf('tense', 'NT', 'aorist');
    const coloured = tokens.filter((t) => f.slots.has(`3:${t.index}`)).map((t) => [text.slice(t.start, t.end), f.slots.get(`3:${t.index}`)]);
    expect(coloured).toEqual([
      ['ἐγένετο', aorist],
      ['ἐγένετο', aorist],
    ]);
    expect(data.verses[0]!.tokensJson).toBe('[]');
  });

  it('leaves verses with their own tokens untouched', () => {
    const data = chapter([{ verse: 1, canonId: 43001001, text: 'Im Anfang', tokensJson: '[[0,2],[1,6]]' }]);
    const f = filterChapter(data, [], 'NT', 'tense');
    expect(f.data.verses[0]).toBe(data.verses[0]);
    expect(f.slots.size).toBe(0);
  });

  it('pairs a pointed Hebrew verse with the TAHOT words (Gen 1:1)', () => {
    const canon = 1001001;
    const source = [
      src(canon, 'OT', 'בְּ/רֵאשִׁ֖ית', 'HR/Ncfsa'),
      src(canon, 'OT', 'בָּרָ֣א', 'HVqp3ms'),
      src(canon, 'OT', 'אֱלֹהִ֑ים', 'HNcmpa', 430),
      src(canon, 'OT', 'אֵ֥ת', 'HTo'),
      src(canon, 'OT', 'הַ/שָּׁמַ֖יִם', 'HTd/Ncmpa'),
    ];
    const data = chapter([{ verse: 1, canonId: canon, text: 'בְּרֵאשִׁ֖ית בָּרָ֣א אֱלֹהִ֑ים אֵ֥ת הַשָּׁמַ֖יִם' }]);
    const tense = filterChapter(data, source, 'OT', 'tense');
    expect([...tense.slots]).toEqual([['1:1', slotOf('tense', 'OT', 'qatal')]]);
    const theos = filterChapter(data, source, 'OT', 'theos');
    expect([...theos.slots]).toEqual([
      ['1:2', slotOf('theos', 'OT', 'theos')],
      ['1:4', slotOf('theos', 'OT', 'article')],
    ]);
  });

  // John 1:18: the critical text reads μονογενὴς θεός, the TR/Byzantine text ὁ μονογενὴς υἱός.
  const john118 = () => {
    const c = 43001018;
    return [src(c, 'NT', 'πώποτε·', 'ADV', null, 'NK'), src(c, 'NT', 'ὁ', 'T-NSM', 3588, 'K'), src(c, 'NT', 'μονογενὴς', 'A-NSM', 3439, 'NK'), src(c, 'NT', 'θεὸς', 'N-NSM', 2316, 'N'), src(c, 'NT', 'υἱός', 'N-NSM', 5207, 'K')];
  };

  it('pairs only with the words of the edition’s text family (John 1:18, RP2018 and NA-type)', () => {
    const s = (c: string) => slotOf('theos', 'NT', c);
    const rp = filterChapter(chapter([{ verse: 18, canonId: 43001018, text: 'πώποτε· ὁ μονογενὴς υἱός' }]), john118(), 'NT', 'theos', basisOf('RP2018'));
    expect(coloured(rp, 18)).toEqual([['ὁ', s('article')]]);
    const na = filterChapter(chapter([{ verse: 18, canonId: 43001018, text: 'πώποτε· μονογενὴς θεός' }]), john118(), 'NT', 'theos', basisOf('NES1904'));
    expect(coloured(na, 18)).toEqual([['θεός', s('theos')]]);
  });

  it('reads an edition-only article by its form and leaves θεός open after another edition-only word', () => {
    const c = 43003002;
    const s = (cat: string) => slotOf('theos', 'NT', cat);
    const source = [src(c, 'NT', 'ἀπὸ', 'PREP', null, 'NK'), src(c, 'NT', 'θεοῦ', 'N-GSM', 2316, 'NK'), src(c, 'NT', 'ἐλήλυθας', 'V-2RAI-2S', null, 'NK')];
    // The edition adds an article the tagged text lacks: τοῦ θεοῦ.
    const art = filterChapter(chapter([{ verse: 2, canonId: c, text: 'ἀπὸ τοῦ θεοῦ ἐλήλυθας' }]), source, 'NT', 'theos', 'K');
    expect(coloured(art, 2)).toEqual([
      ['τοῦ', s('article')],
      ['θεοῦ', s('theos-art')],
    ]);
    // The edition adds a word between article and θεός: whether the article still reaches θεός is
    // unknown, so θεός stays plain (no "without the article" guess).
    const withArt = [source[0]!, src(c, 'NT', 'τοῦ', 'T-GSM', 3588, 'NK'), source[1]!, source[2]!];
    const prt = filterChapter(chapter([{ verse: 2, canonId: c, text: 'ἀπὸ τοῦ δὴ θεοῦ ἐλήλυθας' }]), withArt, 'NT', 'theos', 'K');
    expect(coloured(prt, 2)).toEqual([['τοῦ', s('article')]]);
    // An edition-only word with no article beyond it changes nothing: ἀπὸ δὴ θεοῦ is anarthrous.
    const bare = filterChapter(chapter([{ verse: 2, canonId: c, text: 'ἀπὸ δὴ θεοῦ ἐλήλυθας' }]), source, 'NT', 'theos', 'K');
    expect(coloured(bare, 2)).toEqual([['θεοῦ', s('theos')]]);
  });
});

describe('sourceSlots', () => {
  it('classifies source words verse by verse in their order, once per id', () => {
    const a = src(43001001, 'NT', 'τὸν', 'T-ASM');
    const b = src(43001001, 'NT', 'θεόν', 'N-ASM', 2316);
    const slots = sourceSlots([b, a, b], 'NT', 'theos');
    expect(slots.get(b.id)).toBe(slotOf('theos', 'NT', 'theos-art'));
    expect(slots.get(a.id)).toBe(slotOf('theos', 'NT', 'article'));
  });

  it('never lets an article of one text family govern θεός of the other (John 1:18)', () => {
    const words = (() => {
      const c = 43001018;
      return [src(c, 'NT', 'ὁ', 'T-NSM', 3588, 'K'), src(c, 'NT', 'μονογενὴς', 'A-NSM', 3439, 'NK'), src(c, 'NT', 'θεὸς', 'N-NSM', 2316, 'N'), src(c, 'NT', 'υἱός', 'N-NSM', 5207, 'K')];
    })();
    const slots = sourceSlots(words, 'NT', 'theos');
    expect(slots.get(words[0]!.id)).toBe(slotOf('theos', 'NT', 'article'));
    expect(slots.get(words[2]!.id)).toBe(slotOf('theos', 'NT', 'theos'));
  });
});

describe('vfTestament', () => {
  it('offers filters for Greek NT and Hebrew OT editions and every interlinear', () => {
    expect(vfTestament('read', 'grc', 43)).toBe('NT');
    expect(vfTestament('read', 'hbo', 1)).toBe('OT');
    expect(vfTestament('read', 'grc', 1)).toBeNull(); // Septuagint: no Greek source tagging
    expect(vfTestament('read', 'de', 43)).toBeNull();
    expect(vfTestament('interlinear', 'de', 1)).toBe('OT');
    expect(vfTestament('parallel', 'grc', 43)).toBeNull();
    expect(vfTestament('interlinear', 'de', 67)).toBeNull(); // no canon book (apocrypha numbering)
    expect(vfTestament('read', 'grc', 0)).toBeNull();
  });
});

describe('pairChapter (grammar filters)', () => {
  it('gives each word of a verse without tokens its tagged partner, with the same tokens as filterChapter', () => {
    const canon = 43001001;
    const source = [src(canon, 'NT', 'Ἐν', 'PREP'), src(canon, 'NT', 'ἀρχῇ', 'N-DSF'), src(canon, 'NT', 'ἦν', 'V-IAI-3S'), src(canon, 'NT', 'ὁ', 'T-NSM'), src(canon, 'NT', 'λόγος', 'N-NSM')];
    const data = chapter([
      { verse: 1, canonId: canon, text: 'Ἐν ἀρχῇ ἦν ὁ λόγος, καὶ' },
      // A verse with tokens of its own is left alone.
      { verse: 2, canonId: 43001002, text: 'οὗτος ἦν', tokensJson: '[[0,5],[1,3]]' },
    ]);
    const p = pairChapter(data, source, 'NT', 'K');
    const tokens = decodeTokens(p.data.verses[0]!.tokensJson);
    expect(tokens).toHaveLength(6);
    expect([0, 1, 2, 3, 4].map((i) => p.ids.get(`1:${i}`))).toEqual(source.map((w) => w.id));
    // καὶ has no partner.
    expect(p.ids.has('1:5')).toBe(false);
    expect(p.data.verses[1]).toBe(data.verses[1]);
    expect(p.data.verses[0]!.tokensJson).toBe(filterChapter(data, source, 'NT', 'tense', 'K').data.verses[0]!.tokensJson);
  });
});
