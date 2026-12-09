import { describe, expect, it } from 'vitest';
import fixtures from '../../lexicon/morph.fixtures.json';
import { categoryOf, classifyVerse, type VfWord } from './classify';
import { PRESET_IDS, slotOf, type PresetId } from './presets';

type Expect = Partial<Record<PresetId, string>>;

/**
 * Expected category of every code in the shared morphology table, written out by hand (not derived
 * from the decoder): presets not named give no category.
 */
const EXPECTED: Record<string, Expect> = {
  'V-AAI-3S': { tense: 'aorist' },
  'V-2AAI-3S': { tense: 'aorist' },
  'V-PAP-NSM': { tense: 'present', participle: 'ptc-present' },
  'V-PAN': { tense: 'present' },
  'V-RMM-2P': { tense: 'perfect', imperative: 'imperative' },
  'V-PNI-3S': { tense: 'present' },
  'V-AOI-2P-ATT': { tense: 'aorist' },
  'V-2RAI-1S': { tense: 'perfect' },
  'V-LAI-3S': { tense: 'pluperfect' },
  'V-IEI-3S': { tense: 'imperfect' },
  'V-FDI-1S': { tense: 'future' },
  'V-AAO-3S': { tense: 'aorist' },
  'V-AAS-1P': { tense: 'aorist' },
  'N-NSF': { case: 'nominative' },
  'N-GSM-PG': { case: 'genitive' },
  'N-DSF-L': { case: 'dative' },
  'N-NSN-LI': { case: 'nominative' },
  'N-VSM-T': { case: 'vocative' },
  'N-NSM-ARAM': { case: 'nominative' },
  'A-NUI': {},
  'A-ASM-C': {},
  'A-NSM-S': {},
  'T-NSM': { theos: 'article' },
  'P-1AS': {},
  'P-ASM': {},
  'F-3GSM': {},
  'S-1PASF': {},
  'R-NSM': {},
  'Q-NSN': {},
  ADV: {},
  'ADV-I': {},
  'PRT-N': {},
  CONJ: {},
  COND: {},
  PREP: {},
  'INJ-HEB': {},
  'CONJ + G1565=D-APM': {},
  'PREP + G1537=PREP + G4057=ADV': {},
  'Z-NSM': {},
  'V-ZAI-3S': {},
  'N-NSM-QQ': {},
  HVqp3ms: { tense: 'qatal' },
  'Hc/Vqw3ms': { tense: 'wayyiqtol' },
  'HR/Ncfsa': {},
  'HTd/Ncmpa': { theos: 'article' },
  'HRd/Ncmsa': { theos: 'article' },
  'HNcmsc/Sp3ms': {},
  'HC/R/Ncmpc/Sp1cs': {},
  'HNcmpa/Sd': {},
  'HVhp3ms/Sp3ms': { tense: 'qatal' },
  HVqrmsa: { tense: 'nonfinite', participle: 'ptc' },
  HVqsfpc: { tense: 'nonfinite', participle: 'ptc-passive' },
  'HR/Vqcc': { tense: 'nonfinite' },
  HVqaa: { tense: 'nonfinite' },
  HVqc1cs: { tense: 'volitive', imperative: 'jussive' },
  HVqj1cs: { tense: 'volitive', imperative: 'jussive' },
  HVqj3ms: { tense: 'volitive', imperative: 'jussive' },
  HVqq3ms: { tense: 'weqatal' },
  HVqu3ms: { tense: 'yiqtol' },
  HVqi3fp: { tense: 'yiqtol' },
  HVNv2mp: { tense: 'volitive', imperative: 'imperative' },
  HVtp3cp: { tense: 'qatal' },
  HVvq3cp: { tense: 'weqatal' },
  HNpm: {},
  HNpl: {},
  HNcbsa: {},
  HNcfdc: {},
  HTo: {},
  'HC/To': {},
  HTn: {},
  HPp3mp: {},
  HPi: {},
  HAomsa: {},
  HAcbpa: {},
  HR: {},
  HD: {},
  AVqp3ms: { tense: 'qatal' },
  AVap3ms: { tense: 'qatal' },
  AVhn3mp: { tense: 'yiqtol' },
  'ANcbsd/Ta': { theos: 'article' },
  'AC/R/Vqcc/Sp3ms': { tense: 'nonfinite' },
  'HVqp3ms//Ncmsa': { tense: 'qatal' },
  HXyz: {},
  HVqz3ms: {},
  Ncmsa: {},
};

interface Fixture {
  code: string;
  testament: 'OT' | 'NT';
}

describe('categoryOf: every code of morph.fixtures.json under every preset', () => {
  for (const f of fixtures as Fixture[]) {
    it(`${f.testament} ${f.code}`, () => {
      const want = EXPECTED[f.code];
      expect(want, `no expectation for ${f.code}`).toBeDefined();
      for (const p of PRESET_IDS) {
        expect([p, categoryOf({ morph: f.code, strong: null }, f.testament, p)]).toEqual([p, want?.[p] ?? null]);
      }
    });
  }

  it('gives no category without a code', () => {
    for (const p of PRESET_IDS) expect(categoryOf({ morph: null, strong: 2316 }, 'NT', p)).toBeNull();
  });
});

describe('classifyVerse', () => {
  const w = (morph: string, strong: number | null = null): VfWord => ({ morph, strong });

  it('colours all aorists of John 1:3 alike (first and second aorist)', () => {
    // πάντα δι’ αὐτοῦ ἐγένετο, καὶ χωρὶς αὐτοῦ ἐγένετο οὐδὲ ἕν ὃ γέγονεν
    const verse = [w('A-NPN'), w('PREP'), w('P-GSM'), w('V-2ADI-3S'), w('CONJ'), w('ADV'), w('P-GSM'), w('V-2ADI-3S'), w('CONJ'), w('A-NSN'), w('R-NSN'), w('V-2RAI-3S')];
    const aorist = slotOf('tense', 'NT', 'aorist');
    const slots = classifyVerse(verse, 'NT', 'tense');
    expect(slots).toEqual([null, null, null, aorist, null, null, null, aorist, null, null, null, slotOf('tense', 'NT', 'perfect')]);
  });

  it('tells θεός with and without the article apart (John 1:1)', () => {
    // … πρὸς τὸν θεόν, καὶ θεὸς ἦν ὁ λόγος
    const verse = [w('PREP'), w('T-ASM'), w('N-ASM', 2316), w('CONJ'), w('N-NSM', 2316), w('V-IAI-3S'), w('T-NSM'), w('N-NSM', 3056)];
    const s = (c: string) => slotOf('theos', 'NT', c);
    expect(classifyVerse(verse, 'NT', 'theos')).toEqual([null, s('article'), s('theos-art'), null, s('theos'), null, s('article'), null]);
  });

  it('skips a postpositive particle or an attributive word between article and θεός, but needs agreement', () => {
    const s = (c: string) => slotOf('theos', 'NT', c);
    expect(classifyVerse([w('T-NSM'), w('CONJ'), w('N-NSM', 2316)], 'NT', 'theos')[2]).toBe(s('theos-art'));
    expect(classifyVerse([w('T-NSM'), w('V-PAP-NSM'), w('N-NSM', 2316)], 'NT', 'theos')[2]).toBe(s('theos-art'));
    expect(classifyVerse([w('T-NSM'), w('V-PAI-3S'), w('N-NSM', 2316)], 'NT', 'theos')[2]).toBe(s('theos'));
    expect(classifyVerse([w('T-NSM'), w('CONJ'), w('PRT'), w('A-NSM'), w('N-NSM', 2316)], 'NT', 'theos')[4]).toBe(s('theos'));
    expect(classifyVerse([w('T-GSM'), w('N-NSM', 2316)], 'NT', 'theos')[1]).toBe(s('theos'));
    expect(classifyVerse([w('T-ASN'), w('N-ASM', 2316)], 'NT', 'theos')[1]).toBe(s('theos')); // gender
  });

  it('recognises the article in a crasis word', () => {
    const s = (c: string) => slotOf('theos', 'NT', c);
    // A crasis of conjunction and article before θεός (constructed; the article is the second part).
    expect(classifyVerse([w('CONJ + G3588=T-NSM'), w('N-NSM', 2316)], 'NT', 'theos')).toEqual([s('article'), s('theos-art')]);
    expect(classifyVerse([w('CONJ + G3588=T-GSM'), w('N-NSM', 2316)], 'NT', 'theos')[1]).toBe(s('theos'));
  });

  it('reads an unpaired edition word as an article only by its exact form, else leaves θεός open', () => {
    const s = (c: string) => slotOf('theos', 'NT', c);
    const u = (surface: string): VfWord => ({ morph: null, strong: null, surface });
    // RP2018 has an article the tagged text lacks: τὸν θεόν.
    expect(classifyVerse([u('τὸν'), w('N-ASM', 2316)], 'NT', 'theos')).toEqual([s('article'), s('theos-art')]);
    expect(classifyVerse([u('τοῦ'), w('N-GSM', 2316)], 'NT', 'theos')[1]).toBe(s('theos-art'));
    expect(classifyVerse([u('τὰ'), w('N-ASM', 2316)], 'NT', 'theos')[1]).toBe(s('theos')); // plural: no agreement
    // Gender: τὸ (neuter) and τὴν (feminine) do not go with the masculine θεόν; τοῦ (m./n.) does.
    expect(classifyVerse([u('τὸ'), w('N-ASM', 2316)], 'NT', 'theos')).toEqual([s('article'), s('theos')]);
    expect(classifyVerse([u('τὴν'), w('N-ASM', 2316)], 'NT', 'theos')[1]).toBe(s('theos'));
    expect(classifyVerse([u('τῶν'), w('N-GPM', 2316)], 'NT', 'theos')[1]).toBe(s('theos-art'));
    // A non-article word of the edition stands in the gap: no "without the article" guess.
    expect(classifyVerse([w('T-NSM'), u('γάρ'), w('N-NSM', 2316)], 'NT', 'theos')[2]).toBeNull();
    expect(classifyVerse([u('ὅ'), w('N-NSM', 2316)], 'NT', 'theos')[1]).toBe(s('theos')); // relative ὅ, not ὁ
    expect(classifyVerse([w('T-NSM'), null, w('N-NSM', 2316)], 'NT', 'theos')[2]).toBeNull();
    // Paired words around it decide as before.
    expect(classifyVerse([u('δέ'), w('CONJ'), w('N-NSM', 2316)], 'NT', 'theos')[2]).toBe(s('theos'));
  });

  it('counts imperative participles (mood R) as participles', () => {
    expect(categoryOf(w('V-PAR-NSM'), 'NT', 'participle')).toBe('ptc-present');
    expect(categoryOf(w('V-PAR-NSM'), 'NT', 'imperative')).toBe('imperative');
    const s = (c: string) => slotOf('theos', 'NT', c);
    expect(classifyVerse([w('T-NSM'), w('V-PAR-NSM'), w('N-NSM', 2316)], 'NT', 'theos')[2]).toBe(s('theos-art'));
  });

  it('labels Hebrew participles without claiming a voice outside the Qal', () => {
    expect(categoryOf(w('HVqrmsa'), 'OT', 'participle')).toBe('ptc');
    expect(categoryOf(w('HVNrmsa'), 'OT', 'participle')).toBe('ptc'); // Niphal participle
    expect(categoryOf(w('HVtrmsa'), 'OT', 'participle')).toBe('ptc'); // Hithpael participle
    expect(categoryOf(w('HVqsmsa'), 'OT', 'participle')).toBe('ptc-passive');
  });

  it('reads the Hebrew article from the word itself', () => {
    const s = (c: string) => slotOf('theos', 'OT', c);
    expect(classifyVerse([w('HTd/Ncmpa', 430), w('HNcmpa', 430), w('HR/Ncmpa', 430), w('HTd/Ncmsa', 776)], 'OT', 'theos')).toEqual([
      s('theos-art'),
      s('theos'),
      s('theos'),
      s('article'),
    ]);
  });

  it('gives אֱלֹהִים in the construct state or with a suffix its own category', () => {
    const s = (c: string) => slotOf('theos', 'OT', c);
    expect(classifyVerse([w('HNcmpc', 430), w('HNcmpc/Sp1cs', 430), w('HNcmpa/Sp3ms', 430)], 'OT', 'theos')).toEqual([
      s('theos-bound'),
      s('theos-bound'),
      s('theos-bound'),
    ]);
  });

  it('offers no case filter in Hebrew', () => {
    expect(classifyVerse([w('HNcmsa')], 'OT', 'case')).toEqual([null]);
  });
});
