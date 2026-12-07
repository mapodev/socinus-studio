import { describe, expect, it } from 'vitest';
import fixtures from './morph.fixtures.json';
import { mainSegment, parseMorph, type MorphSegment } from './morph';
import { describeMorph, morphValueLabel } from './morphLabels';

interface Fixture {
  code: string;
  testament: 'OT' | 'NT';
  roles: string[];
  main: Record<string, unknown>;
  /** Summary per interface language; the core (`morph_labels.rs`) checks the same strings. */
  summary?: { de: string; en: string; pl: string };
}

/** Fields of a part without its role; empty extras are dropped (as in the table). */
function fields(seg: MorphSegment): Record<string, unknown> {
  const { role: _role, extras, ...rest } = seg;
  return extras.length > 0 ? { ...rest, extras } : rest;
}

describe('parseMorph: shared table with the packer (morph.fixtures.json)', () => {
  for (const f of fixtures as Fixture[]) {
    it(`${f.testament} ${f.code}`, () => {
      const parse = parseMorph(f.code, f.testament);
      expect(parse.words.flat().map((s) => s.role)).toEqual(f.roles);
      expect(fields(mainSegment(parse))).toEqual(f.main);
    });
  }
});

describe('describeMorph: summaries shared with the core (morph_labels.rs)', () => {
  for (const f of fixtures as Fixture[]) {
    const summary = f.summary;
    if (!summary) continue;
    it(`${f.testament} ${f.code}`, () => {
      const parse = parseMorph(f.code, f.testament);
      expect(describeMorph(parse, 'de').summary).toBe(summary.de);
      expect(describeMorph(parse, 'en').summary).toBe(summary.en);
      expect(describeMorph(parse, 'pl').summary).toBe(summary.pl);
    });
  }
});

describe('parseMorph: details', () => {
  it('reads the language of OT codes', () => {
    expect(parseMorph('HNcmsa', 'OT').lang).toBe('hebrew');
    expect(parseMorph('ANcmsa', 'OT').lang).toBe('aramaic');
    expect(parseMorph('N-NSM', 'NT').lang).toBe('greek');
  });

  it('splits prefixes and suffixes of a Hebrew word', () => {
    const [word] = parseMorph('HC/R/Ncmpc/Sp1cs', 'OT').words;
    expect(word?.map((s) => [s.role, s.pos, s.subtype])).toEqual([
      ['prefix', 'conjunction', undefined],
      ['prefix', 'preposition', undefined],
      ['main', 'noun', 'common'],
      ['suffix', 'suffix', 'pronominal'],
    ]);
    expect(word?.[3]).toMatchObject({ person: 1, gender: 'common', number: 'singular' });
  });

  it('knows article, preposition with article and waw consecutive as prefixes', () => {
    expect(parseMorph('HTd/Ncmsa', 'OT').words[0]?.[0]).toMatchObject({ role: 'prefix', pos: 'particle', subtype: 'article' });
    expect(parseMorph('HRd/Ncmsa', 'OT').words[0]?.[0]).toMatchObject({ role: 'prefix', pos: 'preposition', subtype: 'article' });
    expect(parseMorph('Hc/Vqw3ms', 'OT').words[0]?.[0]).toMatchObject({ role: 'prefix', pos: 'conjunction', subtype: 'consecutive' });
  });

  it('reads `Ta` as affirmation in Hebrew and as postpositive article in Aramaic', () => {
    expect(parseMorph('HTa', 'OT').words[0]?.[0]).toMatchObject({ pos: 'particle', subtype: 'affirmation' });
    const aram = parseMorph('AAabsd/Ta', 'OT').words[0];
    expect(aram?.map((s) => s.role)).toEqual(['main', 'suffix']);
    expect(aram?.[1]).toMatchObject({ pos: 'particle', subtype: 'article' });
  });

  it('separates two words at one position (//)', () => {
    const parse = parseMorph('HR/Ncmsc//Npl', 'OT');
    expect(parse.words).toHaveLength(2);
    expect(parse.words[1]?.[0]).toMatchObject({ pos: 'noun', subtype: 'proper', extras: ['location'] });
  });

  it('gives crasis parts their Strong number', () => {
    const [word] = parseMorph('CONJ + G1565=D-APM', 'NT').words;
    expect(word?.[1]).toMatchObject({
      role: 'krasis',
      strong: 1565,
      pos: 'demonstrative-pronoun',
      case: 'accusative',
      number: 'plural',
      gender: 'masculine',
    });
  });

  it('never guesses: broken parts become unknown', () => {
    expect(mainSegment(parseMorph('V-AAI', 'NT')).pos).toBe('unknown');
    expect(mainSegment(parseMorph('N-XSM', 'NT')).pos).toBe('unknown');
    expect(mainSegment(parseMorph('HVq', 'OT')).pos).toBe('unknown');
    expect(mainSegment(parseMorph('HNc', 'OT')).pos).toBe('unknown');
    expect(mainSegment(parseMorph('HTz', 'OT')).pos).toBe('unknown');
    expect(mainSegment(parseMorph('', 'NT')).pos).toBe('unknown');
    expect(parseMorph('CONJ + X', 'NT').words[0]?.[1]?.pos).toBe('unknown');
  });

  it('tolerates surrounding whitespace', () => {
    expect(mainSegment(parseMorph('  V-PAN ', 'NT'))).toMatchObject({ pos: 'verb', mood: 'infinitive' });
  });
});

describe('describeMorph: plain words', () => {
  it('describes a Greek verb in German, English and Polish', () => {
    const parse = parseMorph('V-2AAI-3S', 'NT');
    expect(describeMorph(parse, 'de').summary).toBe('Verb, 2. Aorist, Aktiv, Indikativ, 3. Person, Singular');
    expect(describeMorph(parse, 'en').summary).toBe('verb, 2nd aorist, active, indicative, 3rd person, singular');
    expect(describeMorph(parse, 'pl').summary).toBe(
      'czasownik, 2. aoryst, strona czynna, tryb oznajmujący, 3. osoba, liczba pojedyncza',
    );
  });

  it('describes a participle with case, number, gender', () => {
    expect(describeMorph(parseMorph('V-PAP-NSM', 'NT'), 'de').summary).toBe(
      'Verb, Präsens, Aktiv, Partizip, Nominativ, Singular, Maskulinum',
    );
  });

  it('joins Hebrew prefixes, word and suffix with +', () => {
    expect(describeMorph(parseMorph('HR/Ncfsa', 'OT'), 'de').summary).toBe(
      'Präposition + Substantiv, Gattungsname, Femininum, Singular, Status absolutus',
    );
    expect(describeMorph(parseMorph('HNcmsc/Sp3ms', 'OT'), 'de').summary).toBe(
      'Substantiv, Gattungsname, Maskulinum, Singular, Status constructus + Pronominalsuffix 3. Person Maskulinum Singular',
    );
    expect(describeMorph(parseMorph('HTd/Ncmpa', 'OT'), 'en').summary).toBe(
      'definite article + noun, common noun, masculine, plural, absolute state',
    );
  });

  it('names stem with meaning, form and person', () => {
    expect(describeMorph(parseMorph('Hc/Vqw3ms', 'OT'), 'de').summary).toBe(
      'Konjunktion Waw consecutivum + Verb, Qal (einfach, aktiv), Imperfekt consecutivum (Wajjiqtol), 3. Person, Maskulinum, Singular',
    );
    expect(describeMorph(parseMorph('HVhp3ms', 'OT'), 'en').summary).toBe(
      'verb, Hiphil (causative, active), perfect (qatal), 3rd person, masculine, singular',
    );
  });

  it('lists the parts with role (detailed view)', () => {
    const d = describeMorph(parseMorph('HC/R/Ncmpc/Sp1cs', 'OT'), 'de');
    expect(d.parts.map((p) => p.role)).toEqual(['Vorsilbe', 'Vorsilbe', 'Wort', 'Endung']);
    expect(d.parts[3]?.terms).toEqual(['Endung', 'Pronominalsuffix', '1. Person', 'Maskulinum oder Femininum', 'Singular']);
  });

  it('names crasis parts with Strong number', () => {
    const d = describeMorph(parseMorph('CONJ + G1565=D-APM', 'NT'), 'de');
    expect(d.summary).toBe('Konjunktion + Demonstrativpronomen, Akkusativ, Plural, Maskulinum');
    expect(d.parts[1]?.strong).toBe(1565);
  });

  it('names possessive pronouns with possessor', () => {
    expect(describeMorph(parseMorph('S-1PASF', 'NT'), 'de').summary).toBe(
      'Possessivpronomen, 1. Person Plural (Besitzer), Akkusativ, Singular, Femininum',
    );
  });

  it('shows object marker and proper names clearly', () => {
    expect(describeMorph(parseMorph('HTo', 'OT'), 'de').summary).toBe('Objektzeichen (את)');
    expect(describeMorph(parseMorph('HNpl', 'OT'), 'de').summary).toBe('Substantiv, Eigenname, Ortsname');
  });

  it('says honestly when a code is unknown', () => {
    expect(describeMorph(parseMorph('Z-NSM', 'NT'), 'de').summary).toBe('unbekannte Form');
  });
});

describe('morphValueLabel', () => {
  it('labels distribution values', () => {
    expect(morphValueLabel('tense', 'aorist', 'de')).toBe('Aorist');
    expect(morphValueLabel('case', 'genitive', 'pl')).toBe('dopełniacz');
    expect(morphValueLabel('stem', 'qal-passive', 'de')).toBe('Qal passiv');
    expect(morphValueLabel('stem', 'hiphil', 'en')).toBe('Hiphil');
    expect(morphValueLabel('person', '2', 'en')).toBe('2nd person');
    expect(morphValueLabel('form', 'wayyiqtol', 'de')).toBe('Imperfekt consecutivum (Wajjiqtol)');
  });
});
