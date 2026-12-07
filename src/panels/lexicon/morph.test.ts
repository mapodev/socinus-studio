import { describe, expect, it } from 'vitest';
import fixtures from './morph.fixtures.json';
import { mainSegment, parseMorph, type MorphSegment } from './morph';
import { describeMorph, morphValueLabel } from './morphLabels';

interface Fixture {
  code: string;
  testament: 'OT' | 'NT';
  roles: string[];
  main: Record<string, unknown>;
}

/** Felder eines Teils ohne Rolle; leere Zusätze entfallen (wie in der Tabelle). */
function fields(seg: MorphSegment): Record<string, unknown> {
  const { role: _role, extras, ...rest } = seg;
  return extras.length > 0 ? { ...rest, extras } : rest;
}

describe('parseMorph: gemeinsame Tabelle mit dem Paketbauer (morph.fixtures.json)', () => {
  for (const f of fixtures as Fixture[]) {
    it(`${f.testament} ${f.code}`, () => {
      const parse = parseMorph(f.code, f.testament);
      expect(parse.words.flat().map((s) => s.role)).toEqual(f.roles);
      expect(fields(mainSegment(parse))).toEqual(f.main);
    });
  }
});

describe('parseMorph: Einzelheiten', () => {
  it('liest die Sprache des AT-Codes', () => {
    expect(parseMorph('HNcmsa', 'OT').lang).toBe('hebrew');
    expect(parseMorph('ANcmsa', 'OT').lang).toBe('aramaic');
    expect(parseMorph('N-NSM', 'NT').lang).toBe('greek');
  });

  it('zerlegt Vorsilben und Endungen eines hebräischen Wortes', () => {
    const [word] = parseMorph('HC/R/Ncmpc/Sp1cs', 'OT').words;
    expect(word?.map((s) => [s.role, s.pos, s.subtype])).toEqual([
      ['prefix', 'conjunction', undefined],
      ['prefix', 'preposition', undefined],
      ['main', 'noun', 'common'],
      ['suffix', 'suffix', 'pronominal'],
    ]);
    expect(word?.[3]).toMatchObject({ person: 1, gender: 'common', number: 'singular' });
  });

  it('kennt Artikel, Präposition mit Artikel und Waw consecutivum als Vorsilben', () => {
    expect(parseMorph('HTd/Ncmsa', 'OT').words[0]?.[0]).toMatchObject({ role: 'prefix', pos: 'particle', subtype: 'article' });
    expect(parseMorph('HRd/Ncmsa', 'OT').words[0]?.[0]).toMatchObject({ role: 'prefix', pos: 'preposition', subtype: 'article' });
    expect(parseMorph('Hc/Vqw3ms', 'OT').words[0]?.[0]).toMatchObject({ role: 'prefix', pos: 'conjunction', subtype: 'consecutive' });
  });

  it('liest `Ta` im Hebräischen als Bekräftigung, im Aramäischen als nachgestellten Artikel', () => {
    expect(parseMorph('HTa', 'OT').words[0]?.[0]).toMatchObject({ pos: 'particle', subtype: 'affirmation' });
    const aram = parseMorph('AAabsd/Ta', 'OT').words[0];
    expect(aram?.map((s) => s.role)).toEqual(['main', 'suffix']);
    expect(aram?.[1]).toMatchObject({ pos: 'particle', subtype: 'article' });
  });

  it('trennt zwei Wörter einer Stelle (//)', () => {
    const parse = parseMorph('HR/Ncmsc//Npl', 'OT');
    expect(parse.words).toHaveLength(2);
    expect(parse.words[1]?.[0]).toMatchObject({ pos: 'noun', subtype: 'proper', extras: ['location'] });
  });

  it('gibt Krasis-Teilen ihre Strong-Nummer', () => {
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

  it('rät nie: kaputte Teile werden unknown', () => {
    expect(mainSegment(parseMorph('V-AAI', 'NT')).pos).toBe('unknown');
    expect(mainSegment(parseMorph('N-XSM', 'NT')).pos).toBe('unknown');
    expect(mainSegment(parseMorph('HVq', 'OT')).pos).toBe('unknown');
    expect(mainSegment(parseMorph('HNc', 'OT')).pos).toBe('unknown');
    expect(mainSegment(parseMorph('HTz', 'OT')).pos).toBe('unknown');
    expect(mainSegment(parseMorph('', 'NT')).pos).toBe('unknown');
    expect(parseMorph('CONJ + X', 'NT').words[0]?.[1]?.pos).toBe('unknown');
  });

  it('verträgt Leerraum am Rand', () => {
    expect(mainSegment(parseMorph('  V-PAN ', 'NT'))).toMatchObject({ pos: 'verb', mood: 'infinitive' });
  });
});

describe('describeMorph: Klartext', () => {
  it('beschreibt ein griechisches Verb auf Deutsch, Englisch und Polnisch', () => {
    const parse = parseMorph('V-2AAI-3S', 'NT');
    expect(describeMorph(parse, 'de').summary).toBe('Verb, 2. Aorist, Aktiv, Indikativ, 3. Person, Singular');
    expect(describeMorph(parse, 'en').summary).toBe('verb, 2nd aorist, active, indicative, 3rd person, singular');
    expect(describeMorph(parse, 'pl').summary).toBe(
      'czasownik, 2. aoryst, strona czynna, tryb oznajmujący, 3. osoba, liczba pojedyncza',
    );
  });

  it('beschreibt ein Partizip mit Kasus, Numerus, Genus', () => {
    expect(describeMorph(parseMorph('V-PAP-NSM', 'NT'), 'de').summary).toBe(
      'Verb, Präsens, Aktiv, Partizip, Nominativ, Singular, Maskulinum',
    );
  });

  it('verbindet hebräische Vorsilben, Wort und Endung mit +', () => {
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

  it('nennt Stamm und Bedeutung, Form und Person', () => {
    expect(describeMorph(parseMorph('Hc/Vqw3ms', 'OT'), 'de').summary).toBe(
      'Konjunktion Waw consecutivum + Verb, Qal (einfach, aktiv), Imperfekt consecutivum (Wajjiqtol), 3. Person, Maskulinum, Singular',
    );
    expect(describeMorph(parseMorph('HVhp3ms', 'OT'), 'en').summary).toBe(
      'verb, Hiphil (causative, active), perfect (qatal), 3rd person, masculine, singular',
    );
  });

  it('listet die Teile mit Rolle (ausführliche Anzeige)', () => {
    const d = describeMorph(parseMorph('HC/R/Ncmpc/Sp1cs', 'OT'), 'de');
    expect(d.parts.map((p) => p.role)).toEqual(['Vorsilbe', 'Vorsilbe', 'Wort', 'Endung']);
    expect(d.parts[3]?.terms).toEqual(['Endung', 'Pronominalsuffix', '1. Person', 'Maskulinum oder Femininum', 'Singular']);
  });

  it('nennt Krasis-Teile mit Strong-Nummer', () => {
    const d = describeMorph(parseMorph('CONJ + G1565=D-APM', 'NT'), 'de');
    expect(d.summary).toBe('Konjunktion + Demonstrativpronomen, Akkusativ, Plural, Maskulinum');
    expect(d.parts[1]?.strong).toBe(1565);
  });

  it('nennt Possessivpronomen mit Besitzer', () => {
    expect(describeMorph(parseMorph('S-1PASF', 'NT'), 'de').summary).toBe(
      'Possessivpronomen, 1. Person Plural (Besitzer), Akkusativ, Singular, Femininum',
    );
  });

  it('zeigt Objektzeichen und Eigennamen verständlich', () => {
    expect(describeMorph(parseMorph('HTo', 'OT'), 'de').summary).toBe('Objektzeichen (את)');
    expect(describeMorph(parseMorph('HNpl', 'OT'), 'de').summary).toBe('Substantiv, Eigenname, Ortsname');
  });

  it('sagt ehrlich, wenn ein Code unbekannt ist', () => {
    expect(describeMorph(parseMorph('Z-NSM', 'NT'), 'de').summary).toBe('unbekannte Form');
  });
});

describe('morphValueLabel', () => {
  it('beschriftet Werte der Verteilung', () => {
    expect(morphValueLabel('tense', 'aorist', 'de')).toBe('Aorist');
    expect(morphValueLabel('case', 'genitive', 'pl')).toBe('dopełniacz');
    expect(morphValueLabel('stem', 'qal-passive', 'de')).toBe('Qal passiv');
    expect(morphValueLabel('stem', 'hiphil', 'en')).toBe('Hiphil');
    expect(morphValueLabel('person', '2', 'en')).toBe('2nd person');
    expect(morphValueLabel('form', 'wayyiqtol', 'de')).toBe('Imperfekt consecutivum (Wajjiqtol)');
  });
});
