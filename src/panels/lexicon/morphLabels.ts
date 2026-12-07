/**
 * Beschriftung der Morphologie-Schlüssel (`morph.ts`, `studio.szdb.morph_parse`) in DE/EN/PL.
 * Hebräische und aramäische Stämme bleiben Fachbegriffe; ihre Bedeutung steht in Klammern.
 */
import type { UiLang } from '../../app/i18n';
import type { MorphParse, MorphSegment } from './morph';

type Term = readonly [de: string, en: string, pl: string];
type Table = Readonly<Record<string, Term>>;

const POS: Table = {
  noun: ['Substantiv', 'noun', 'rzeczownik'],
  verb: ['Verb', 'verb', 'czasownik'],
  adjective: ['Adjektiv', 'adjective', 'przymiotnik'],
  article: ['bestimmter Artikel', 'definite article', 'rodzajnik określony'],
  'personal-pronoun': ['Personalpronomen', 'personal pronoun', 'zaimek osobowy'],
  'relative-pronoun': ['Relativpronomen', 'relative pronoun', 'zaimek względny'],
  'reciprocal-pronoun': ['Reziprokpronomen', 'reciprocal pronoun', 'zaimek wzajemny'],
  'demonstrative-pronoun': ['Demonstrativpronomen', 'demonstrative pronoun', 'zaimek wskazujący'],
  'correlative-pronoun': ['Korrelativpronomen', 'correlative pronoun', 'zaimek korelatywny'],
  'interrogative-pronoun': ['Interrogativpronomen', 'interrogative pronoun', 'zaimek pytający'],
  'indefinite-pronoun': ['Indefinitpronomen', 'indefinite pronoun', 'zaimek nieokreślony'],
  'correlative-interrogative-pronoun': ['Korrelativ- oder Interrogativpronomen', 'correlative or interrogative pronoun', 'zaimek korelatywny lub pytający'],
  'reflexive-pronoun': ['Reflexivpronomen', 'reflexive pronoun', 'zaimek zwrotny'],
  'possessive-pronoun': ['Possessivpronomen', 'possessive pronoun', 'zaimek dzierżawczy'],
  pronoun: ['Pronomen', 'pronoun', 'zaimek'],
  adverb: ['Adverb', 'adverb', 'przysłówek'],
  conjunction: ['Konjunktion', 'conjunction', 'spójnik'],
  conditional: ['konditionale Konjunktion', 'conditional conjunction', 'spójnik warunkowy'],
  particle: ['Partikel', 'particle', 'partykuła'],
  preposition: ['Präposition', 'preposition', 'przyimek'],
  interjection: ['Interjektion', 'interjection', 'wykrzyknik'],
  suffix: ['Endung', 'suffix', 'przyrostek'],
  'aramaic-word': ['aramäisches Wort', 'Aramaic word', 'słowo aramejskie'],
  'hebrew-word': ['hebräisches Wort', 'Hebrew word', 'słowo hebrajskie'],
  unknown: ['unbekannte Form', 'unknown form', 'nieznana forma'],
};

const SUBTYPE: Table = {
  common: ['Gattungsname', 'common noun', 'rzeczownik pospolity'],
  proper: ['Eigenname', 'proper noun', 'nazwa własna'],
  gentilic: ['Herkunftsname', 'gentilic', 'nazwa pochodzenia'],
  title: ['Titel', 'title', 'tytuł'],
  cardinal: ['Grundzahl', 'cardinal number', 'liczebnik główny'],
  ordinal: ['Ordnungszahl', 'ordinal number', 'liczebnik porządkowy'],
  adjective: ['', '', ''],
  article: ['mit Artikel', 'with article', 'z rodzajnikiem'],
  consecutive: ['Waw consecutivum', 'waw consecutive', 'waw konsekutywne'],
  affirmation: ['bekräftigend', 'affirmation', 'potwierdzająca'],
  exhortation: ['auffordernd', 'exhortation', 'zachęcająca'],
  interrogative: ['Frage', 'interrogative', 'pytająca'],
  interjection: ['Ausruf', 'interjection', 'wykrzyknikowa'],
  demonstrative: ['hinweisend', 'demonstrative', 'wskazująca'],
  negative: ['Verneinung', 'negative', 'przecząca'],
  'object-marker': ['Objektzeichen (את)', 'object marker (את)', 'wskaźnik dopełnienia (את)'],
  relative: ['relativ', 'relative', 'względna'],
  conditional: ['Bedingung', 'conditional', 'warunkowa'],
  indefinite: ['unbestimmt', 'indefinite', 'nieokreślony'],
  personal: ['persönlich', 'personal', 'osobowy'],
  directional: ['Richtungs-He', 'directional he', 'he kierunkowe'],
  'paragogic-he': ['paragogisches He', 'paragogic he', 'he paragogiczne'],
  'paragogic-nun': ['paragogisches Nun', 'paragogic nun', 'nun paragogiczne'],
  pronominal: ['Pronominalsuffix', 'pronominal suffix', 'sufiks zaimkowy'],
};

/** Bedeutung der Stämme: Handlung und Genus verbi. */
const STEM_MEANING: Readonly<Record<string, Term>> = {
  qal: ['einfach, aktiv', 'simple, active', 'prosty, czynny'],
  niphal: ['einfach, passiv/reflexiv', 'simple, passive/reflexive', 'prosty, bierny/zwrotny'],
  piel: ['intensiv, aktiv', 'intensive, active', 'intensywny, czynny'],
  pual: ['intensiv, passiv', 'intensive, passive', 'intensywny, bierny'],
  hiphil: ['kausativ, aktiv', 'causative, active', 'kauzatywny, czynny'],
  hophal: ['kausativ, passiv', 'causative, passive', 'kauzatywny, bierny'],
  hithpael: ['intensiv, reflexiv', 'intensive, reflexive', 'intensywny, zwrotny'],
  'qal-passive': ['einfach, passiv', 'simple, passive', 'prosty, bierny'],
  nithpael: ['intensiv, passiv', 'intensive, passive', 'intensywny, bierny'],
  hishtaphel: ['kausativ, reflexiv', 'causative, reflexive', 'kauzatywny, zwrotny'],
  tiphil: ['kausativ, aktiv', 'causative, active', 'kauzatywny, czynny'],
  hothpaal: ['intensiv, passiv', 'intensive, passive', 'intensywny, bierny'],
  polel: ['intensiv, aktiv', 'intensive, active', 'intensywny, czynny'],
  polal: ['intensiv, passiv', 'intensive, passive', 'intensywny, bierny'],
  hithpolel: ['intensiv, reflexiv', 'intensive, reflexive', 'intensywny, zwrotny'],
  poel: ['intensiv, aktiv', 'intensive, active', 'intensywny, czynny'],
  poal: ['intensiv, passiv', 'intensive, passive', 'intensywny, bierny'],
  pilpel: ['intensiv, aktiv', 'intensive, active', 'intensywny, czynny'],
  peal: ['einfach, aktiv', 'simple, active', 'prosty, czynny'],
  peil: ['einfach, passiv', 'simple, passive', 'prosty, bierny'],
  pael: ['intensiv, aktiv', 'intensive, active', 'intensywny, czynny'],
  aphel: ['kausativ, aktiv', 'causative, active', 'kauzatywny, czynny'],
  haphel: ['kausativ, aktiv', 'causative, active', 'kauzatywny, czynny'],
  shaphel: ['kausativ, aktiv', 'causative, active', 'kauzatywny, czynny'],
  saphel: ['kausativ, aktiv', 'causative, active', 'kauzatywny, czynny'],
  hitpeel: ['einfach, reflexiv', 'simple, reflexive', 'prosty, zwrotny'],
  hitpaal: ['intensiv, reflexiv', 'intensive, reflexive', 'intensywny, zwrotny'],
  hitpael: ['intensiv, passiv', 'intensive, passive', 'intensywny, bierny'],
  ishtaphel: ['kausativ, reflexiv', 'causative, reflexive', 'kauzatywny, zwrotny'],
};

/** Schreibweise der Stämme (Fachbegriffe, in allen Sprachen gleich). */
const STEM_NAME: Readonly<Record<string, string>> = {
  'qal-passive': 'Qal passiv',
};

const FORM: Table = {
  perfect: ['Perfekt (Qatal)', 'perfect (qatal)', 'perfectum (qatal)'],
  weqatal: ['Perfekt consecutivum (Weqatal)', 'consecutive perfect (weqatal)', 'perfectum konsekutywne (weqatal)'],
  imperfect: ['Imperfekt (Jiqtol)', 'imperfect (yiqtol)', 'imperfectum (jiqtol)'],
  wayyiqtol: ['Imperfekt consecutivum (Wajjiqtol)', 'consecutive imperfect (wayyiqtol)', 'imperfectum konsekutywne (wajjiqtol)'],
  'conjunctive-imperfect': ['Imperfekt mit Waw copulativum', 'imperfect with waw conjunctive', 'imperfectum z waw łączącym'],
  jussive: ['Jussiv', 'jussive', 'jussiw'],
  cohortative: ['Kohortativ', 'cohortative', 'kohortatyw'],
  imperative: ['Imperativ', 'imperative', 'tryb rozkazujący'],
  participle: ['Partizip aktiv', 'active participle', 'imiesłów czynny'],
  'participle-passive': ['Partizip passiv', 'passive participle', 'imiesłów bierny'],
  'infinitive-absolute': ['Infinitiv absolutus', 'infinitive absolute', 'bezokolicznik absolutny'],
  'infinitive-construct': ['Infinitiv constructus', 'infinitive construct', 'bezokolicznik konstrukcyjny'],
};

const TENSE: Table = {
  present: ['Präsens', 'present', 'czas teraźniejszy'],
  imperfect: ['Imperfekt', 'imperfect', 'imperfectum'],
  future: ['Futur', 'future', 'czas przyszły'],
  aorist: ['Aorist', 'aorist', 'aoryst'],
  perfect: ['Perfekt', 'perfect', 'perfectum'],
  pluperfect: ['Plusquamperfekt', 'pluperfect', 'plusquamperfectum'],
  none: ['ohne Tempus', 'no tense', 'bez czasu'],
};

const VOICE: Table = {
  active: ['Aktiv', 'active', 'strona czynna'],
  middle: ['Medium', 'middle', 'strona medialna'],
  passive: ['Passiv', 'passive', 'strona bierna'],
  'middle-passive': ['Medium oder Passiv', 'middle or passive', 'strona medialna lub bierna'],
  'middle-deponent': ['Medium (Deponens)', 'middle deponent', 'medialne deponens'],
  'passive-deponent': ['Passiv (Deponens)', 'passive deponent', 'bierne deponens'],
  'middle-passive-deponent': ['Medium oder Passiv (Deponens)', 'middle or passive deponent', 'medialne lub bierne deponens'],
  'impersonal-active': ['unpersönlich aktiv', 'impersonal active', 'bezosobowa czynna'],
  none: ['ohne Genus verbi', 'no voice', 'bez strony'],
};

const MOOD: Table = {
  indicative: ['Indikativ', 'indicative', 'tryb oznajmujący'],
  subjunctive: ['Konjunktiv', 'subjunctive', 'tryb łączący'],
  optative: ['Optativ', 'optative', 'optatyw'],
  imperative: ['Imperativ', 'imperative', 'tryb rozkazujący'],
  infinitive: ['Infinitiv', 'infinitive', 'bezokolicznik'],
  participle: ['Partizip', 'participle', 'imiesłów'],
  'imperative-participle': ['Partizip mit Imperativsinn', 'imperatival participle', 'imiesłów w znaczeniu rozkazującym'],
};

const CASE: Table = {
  nominative: ['Nominativ', 'nominative', 'mianownik'],
  genitive: ['Genitiv', 'genitive', 'dopełniacz'],
  dative: ['Dativ', 'dative', 'celownik'],
  accusative: ['Akkusativ', 'accusative', 'biernik'],
  vocative: ['Vokativ', 'vocative', 'wołacz'],
};

const NUMBER: Table = {
  singular: ['Singular', 'singular', 'liczba pojedyncza'],
  plural: ['Plural', 'plural', 'liczba mnoga'],
  dual: ['Dual', 'dual', 'liczba podwójna'],
};

const GENDER: Table = {
  masculine: ['Maskulinum', 'masculine', 'rodzaj męski'],
  feminine: ['Femininum', 'feminine', 'rodzaj żeński'],
  neuter: ['Neutrum', 'neuter', 'rodzaj nijaki'],
  common: ['Maskulinum oder Femininum', 'common gender', 'rodzaj wspólny'],
  both: ['Maskulinum oder Femininum', 'either gender', 'rodzaj męski lub żeński'],
};

const STATE: Table = {
  absolute: ['Status absolutus', 'absolute state', 'stan absolutny'],
  construct: ['Status constructus', 'construct state', 'stan konstrukcyjny'],
  determined: ['Status determinatus', 'determined state', 'stan określony'],
};

const EXTRA: Table = {
  comparative: ['Komparativ', 'comparative', 'stopień wyższy'],
  superlative: ['Superlativ', 'superlative', 'stopień najwyższy'],
  negative: ['verneint', 'negative', 'przeczący'],
  interrogative: ['fragend', 'interrogative', 'pytający'],
  location: ['Ortsname', 'place name', 'nazwa miejsca'],
  gentilic: ['Herkunftsname', 'gentilic', 'nazwa pochodzenia'],
  'person-name': ['Personenname', 'personal name', 'imię osoby'],
  'proper-name': ['Eigenname', 'proper name', 'nazwa własna'],
  title: ['Titel', 'title', 'tytuł'],
  letter: ['Buchstabe', 'letter', 'litera'],
  numeral: ['Zahlwort', 'numeral', 'liczebnik'],
  indeclinable: ['undekliniert', 'indeclinable', 'nieodmienny'],
  hebrew: ['aus dem Hebräischen', 'from Hebrew', 'z hebrajskiego'],
  aramaic: ['aus dem Aramäischen', 'from Aramaic', 'z aramejskiego'],
  attic: ['attische Form', 'Attic form', 'forma attycka'],
  abbreviated: ['abgekürzt', 'abbreviated', 'skrót'],
};

const ROLE: Table = {
  prefix: ['Vorsilbe', 'prefix', 'przedrostek'],
  main: ['Wort', 'word', 'słowo'],
  suffix: ['Endung', 'suffix', 'przyrostek'],
  krasis: ['Krasis-Teil', 'crasis part', 'część krazy'],
};

const LANG_INDEX: Readonly<Record<UiLang, 0 | 1 | 2>> = { de: 0, en: 1, pl: 2 };

/** Dimensionen der Verteilung (Wortstudie) mit ihren Tabellen. */
export const MORPH_DIMENSIONS = ['pos', 'stem', 'form', 'tense', 'voice', 'mood', 'case', 'number', 'gender', 'person', 'state'] as const;
export type MorphDimension = (typeof MORPH_DIMENSIONS)[number];

const DIMENSION_TITLE: Readonly<Record<MorphDimension, Term>> = {
  pos: ['Wortart', 'Part of speech', 'Część mowy'],
  stem: ['Stamm', 'Stem', 'Koniugacja (stem)'],
  form: ['Verbform', 'Verb form', 'Forma czasownika'],
  tense: ['Tempus', 'Tense', 'Czas'],
  voice: ['Genus verbi', 'Voice', 'Strona'],
  mood: ['Modus', 'Mood', 'Tryb'],
  case: ['Kasus', 'Case', 'Przypadek'],
  number: ['Numerus', 'Number', 'Liczba'],
  gender: ['Genus', 'Gender', 'Rodzaj'],
  person: ['Person', 'Person', 'Osoba'],
  state: ['Status', 'State', 'Stan'],
};

function pick(term: Term | undefined, lang: UiLang): string | null {
  return term ? term[LANG_INDEX[lang]] : null;
}

function personLabel(person: number, lang: UiLang): string {
  return lang === 'en' ? `${['1st', '2nd', '3rd'][person - 1] ?? person} person` : lang === 'pl' ? `${person}. osoba` : `${person}. Person`;
}

function stemLabel(stem: string, lang: UiLang, withMeaning: boolean): string {
  const name = STEM_NAME[stem] ?? stem.charAt(0).toUpperCase() + stem.slice(1);
  const meaning = pick(STEM_MEANING[stem], lang);
  return withMeaning && meaning ? `${name} (${meaning})` : name;
}

/** Beschriftung eines Wertes einer Dimension (für Verteilungen und Filter). */
export function morphValueLabel(dim: MorphDimension, value: string, lang: UiLang): string {
  switch (dim) {
    case 'pos':
      return pick(POS[value], lang) ?? value;
    case 'stem':
      return stemLabel(value, lang, false);
    case 'form':
      return pick(FORM[value], lang) ?? value;
    case 'tense':
      return pick(TENSE[value], lang) ?? value;
    case 'voice':
      return pick(VOICE[value], lang) ?? value;
    case 'mood':
      return pick(MOOD[value], lang) ?? value;
    case 'case':
      return pick(CASE[value], lang) ?? value;
    case 'number':
      return pick(NUMBER[value], lang) ?? value;
    case 'gender':
      return pick(GENDER[value], lang) ?? value;
    case 'person':
      return personLabel(Number(value), lang);
    case 'state':
      return pick(STATE[value], lang) ?? value;
  }
}

export function morphDimensionTitle(dim: MorphDimension, lang: UiLang): string {
  return pick(DIMENSION_TITLE[dim], lang) ?? dim;
}

/**
 * Ein Teil im Klartext als Begriffsliste: Wortart zuerst, dann Stamm/Form/Tempus …, dann Zusätze.
 * Reihenfolge wie in den Grammatiken: griechisch Kasus, Numerus, Genus; hebräisch Genus, Numerus.
 */
export function describeSegment(seg: MorphSegment, lang: UiLang, semitic = false): string[] {
  const out: string[] = [];
  const add = (s: string | null | undefined) => {
    if (s) out.push(s);
  };
  let pos = pick(POS[seg.pos], lang) ?? seg.pos;
  // Unterarten, die die Wortart genauer benennen („Eigenname“, „Ordnungszahl“), ersetzen sie nicht, sondern folgen.
  if (seg.pos === 'particle' && seg.subtype === 'article') pos = pick(POS.article, lang)!;
  if (seg.pos === 'particle' && seg.subtype === 'object-marker') pos = pick(SUBTYPE['object-marker'], lang)!;
  add(pos);
  if (seg.subtype && !(seg.pos === 'particle' && (seg.subtype === 'article' || seg.subtype === 'object-marker'))) {
    add(pick(SUBTYPE[seg.subtype], lang));
  }
  if (seg.stem) add(stemLabel(seg.stem, lang, true));
  if (seg.form) add(pick(FORM[seg.form], lang));
  if (seg.tense) {
    const tense = pick(TENSE[seg.tense], lang);
    add(seg.second && tense ? `${lang === 'en' ? '2nd' : '2.'} ${tense}` : tense);
  }
  if (seg.voice) add(pick(VOICE[seg.voice], lang));
  if (seg.mood) add(pick(MOOD[seg.mood], lang));
  if (seg.person) {
    const person = personLabel(seg.person, lang);
    if (seg.possessor) {
      add(`${person} ${pick(NUMBER[seg.possessor], lang)}`.trim() + (lang === 'de' ? ' (Besitzer)' : lang === 'pl' ? ' (posiadacz)' : ' (possessor)'));
    } else add(person);
  }
  if (seg.case) add(pick(CASE[seg.case], lang));
  if (semitic && seg.gender) add(pick(GENDER[seg.gender], lang));
  if (seg.number) add(pick(NUMBER[seg.number], lang));
  if (!semitic && seg.gender) add(pick(GENDER[seg.gender], lang));
  if (seg.state) add(pick(STATE[seg.state], lang));
  for (const extra of seg.extras) add(pick(EXTRA[extra], lang));
  return out;
}

export interface MorphDescription {
  /** Einzeilige Zusammenfassung („Präposition + Substantiv, Femininum, Singular, Status absolutus“). */
  summary: string;
  /** Teile mit Rolle und Begriffen (für die ausführliche Anzeige). */
  parts: { role: string; terms: string[]; strong?: number }[];
}

/** Ganzer Code im Klartext. */
export function describeMorph(parse: MorphParse, lang: UiLang): MorphDescription {
  const parts: MorphDescription['parts'] = [];
  const words: string[] = [];
  for (const word of parse.words) {
    const pieces: string[] = [];
    for (const seg of word) {
      const terms = describeSegment(seg, lang, parse.lang !== 'greek');
      parts.push({ role: pick(ROLE[seg.role], lang) ?? seg.role, terms, ...(seg.strong ? { strong: seg.strong } : {}) });
      // In der Zeile stehen Vorsilben knapp (Wortart und Unterart), Endungen ohne das Wort „Endung“.
      if (seg.role === 'prefix') pieces.push(terms.slice(0, 2).join(' '));
      else if (seg.role === 'suffix') pieces.push(terms.slice(1).join(' ') || terms.join(' '));
      else pieces.push(terms.join(', '));
    }
    words.push(pieces.join(' + '));
  }
  return { summary: words.join(' // '), parts };
}

/** Sprache des Grundtexts als Wort. */
export function morphLangLabel(lang: MorphParse['lang'], ui: UiLang): string {
  const table: Table = {
    greek: ['Griechisch', 'Greek', 'grecki'],
    hebrew: ['Hebräisch', 'Hebrew', 'hebrajski'],
    aramaic: ['Aramäisch', 'Aramaic', 'aramejski'],
  };
  return pick(table[lang], ui) ?? lang;
}
