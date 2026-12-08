/**
 * Decoding of the source-text morphology codes (`src_word.morph`), independent of the labels shipped
 * with the data.
 *
 * - **New Testament** (Robinson, extended by TAGNT): `V-2AAI-3S`, `N-GSM-PG`, `S-1PASF`, `A-NUI`,
 *   `PRT-N`, crasis as `CONJ + G1565=D-APM` (parts with their own Strong number).
 * - **Old Testament** (TAHOT, scheme of the Open Scriptures Hebrew Bible): language letter `H`/`A`,
 *   then word parts separated by `/` (prefixes, stem word, suffixes: `HR/Ncfsa`, `Hc/Vqw3ms`,
 *   `HNcmsc/Sp3ms`), two words at one position separated by `//` (`HVqp3ms//Ncmsa`).
 *
 * The result uses language-neutral keys (`aorist`, `genitive`, `qal` …); DE/EN/PL labels live in
 * `morphLabels.ts`. The content packer writes the same keys into `studio.szdb.morph_parse`
 * (Rust: `commands/wordstudy/morph.rs`); both check the shared table `morph.fixtures.json`.
 * Unknown parts yield `pos: 'unknown'` instead of a guessed grammar.
 */

export type MorphLang = 'greek' | 'hebrew' | 'aramaic';
export type SegmentRole = 'prefix' | 'main' | 'suffix' | 'krasis';

export interface MorphSegment {
  role: SegmentRole;
  /** Part of speech (`noun`, `verb`, `personal-pronoun` …) or `unknown`. */
  pos: string;
  /** Subtype (OT: `common`, `proper`, `article`, `object-marker` …; conjunction `consecutive`). */
  subtype?: string;
  /** Verb stem (OT): `qal`, `niphal`, `peal` … */
  stem?: string;
  /** Verb form (OT): `perfect`, `wayyiqtol` … */
  form?: string;
  /** Tense (NT): `present`, `aorist` … */
  tense?: string;
  /** Second aorist/perfect/future (NT, digit 2). */
  second?: boolean;
  voice?: string;
  mood?: string;
  person?: number;
  case?: string;
  number?: string;
  gender?: string;
  state?: string;
  /** Number of the possessor for possessive pronouns (NT `S-1P…`). */
  possessor?: string;
  /** Extras: `comparative`, `location`, `person-name`, `hebrew` … */
  extras: string[];
  /** Strong number of a crasis part. */
  strong?: number;
}

export interface MorphParse {
  code: string;
  lang: MorphLang;
  /** One entry per word (OT `//`), each with its parts. */
  words: MorphSegment[][];
}

// --- New Testament -----------------------------------------------------------------------------

const NT_POS: Readonly<Record<string, string>> = {
  N: 'noun',
  A: 'adjective',
  T: 'article',
  V: 'verb',
  P: 'personal-pronoun',
  R: 'relative-pronoun',
  C: 'reciprocal-pronoun',
  D: 'demonstrative-pronoun',
  K: 'correlative-pronoun',
  I: 'interrogative-pronoun',
  X: 'indefinite-pronoun',
  Q: 'correlative-interrogative-pronoun',
  F: 'reflexive-pronoun',
  S: 'possessive-pronoun',
  ADV: 'adverb',
  CONJ: 'conjunction',
  COND: 'conditional',
  PRT: 'particle',
  PREP: 'preposition',
  INJ: 'interjection',
  ARAM: 'aramaic-word',
  HEB: 'hebrew-word',
};

const NT_CASE: Readonly<Record<string, string>> = { N: 'nominative', G: 'genitive', D: 'dative', A: 'accusative', V: 'vocative' };
const NT_NUMBER: Readonly<Record<string, string>> = { S: 'singular', P: 'plural' };
const NT_GENDER: Readonly<Record<string, string>> = { M: 'masculine', F: 'feminine', N: 'neuter' };
const NT_TENSE: Readonly<Record<string, string>> = {
  P: 'present',
  I: 'imperfect',
  F: 'future',
  A: 'aorist',
  R: 'perfect',
  L: 'pluperfect',
  X: 'none',
};
const NT_VOICE: Readonly<Record<string, string>> = {
  A: 'active',
  M: 'middle',
  P: 'passive',
  E: 'middle-passive',
  D: 'middle-deponent',
  O: 'passive-deponent',
  N: 'middle-passive-deponent',
  Q: 'impersonal-active',
  X: 'none',
};
const NT_MOOD: Readonly<Record<string, string>> = {
  I: 'indicative',
  S: 'subjunctive',
  O: 'optative',
  M: 'imperative',
  N: 'infinitive',
  P: 'participle',
  R: 'imperative-participle',
};
/** Suffixes after the last hyphen (Robinson and TAGNT). */
const NT_EXTRAS: Readonly<Record<string, readonly string[]>> = {
  C: ['comparative'],
  S: ['superlative'],
  N: ['negative'],
  I: ['interrogative'],
  L: ['location'],
  LG: ['location', 'gentilic'],
  P: ['person-name'],
  PG: ['person-name', 'gentilic'],
  G: ['gentilic'],
  T: ['title'],
  LI: ['letter', 'indeclinable'],
  NUI: ['numeral', 'indeclinable'],
  PRI: ['proper-name', 'indeclinable'],
  OI: ['indeclinable'],
  HEB: ['hebrew'],
  ARAM: ['aramaic'],
  ATT: ['attic'],
  ABB: ['abbreviated'],
};

function unknownSegment(role: SegmentRole): MorphSegment {
  return { role, pos: 'unknown', extras: [] };
}

/** Case, number, gender from three letters (`GSM`); false if it is none. */
function cng(seg: MorphSegment, text: string): boolean {
  if (text.length !== 3) return false;
  const c = NT_CASE[text[0]!];
  const n = NT_NUMBER[text[1]!];
  const g = NT_GENDER[text[2]!];
  if (!c || !n || !g) return false;
  seg.case = c;
  seg.number = n;
  seg.gender = g;
  return true;
}

function ntExtras(seg: MorphSegment, parts: readonly string[]): boolean {
  for (const part of parts) {
    const extra = NT_EXTRAS[part];
    if (!extra) return false;
    seg.extras.push(...extra);
  }
  return true;
}

function parseNtUnit(code: string, role: SegmentRole): MorphSegment {
  const parts = code.trim().split('-');
  const head = parts[0] ?? '';
  const pos = NT_POS[head];
  if (!pos) return unknownSegment(role);
  const seg: MorphSegment = { role, pos, extras: [] };
  let rest = parts.slice(1);

  if (head === 'V') {
    const tvm = /^(2?)([PIFARLX])([AMPEDONQX])([ISOMNPR])$/.exec(rest[0] ?? '');
    if (!tvm) return unknownSegment(role);
    if (tvm[1]) seg.second = true;
    seg.tense = NT_TENSE[tvm[2]!];
    seg.voice = NT_VOICE[tvm[3]!];
    seg.mood = NT_MOOD[tvm[4]!];
    rest = rest.slice(1);
    if (tvm[4] === 'P' || tvm[4] === 'R') {
      if (!cng(seg, rest[0] ?? '')) return unknownSegment(role);
      rest = rest.slice(1);
    } else if (tvm[4] !== 'N') {
      const pn = /^([123])([SP])$/.exec(rest[0] ?? '');
      if (!pn) return unknownSegment(role);
      seg.person = Number(pn[1]);
      seg.number = NT_NUMBER[pn[2]!];
      rest = rest.slice(1);
    }
    return ntExtras(seg, rest) ? seg : unknownSegment(role);
  }

  if (head === 'P' || head === 'F') {
    // Personal pronoun 1st/2nd person: person, case, number (`1AS`); 3rd person (αὐτός) like a noun.
    // Reflexive pronoun: person + case, number, gender (`3GSM`).
    const first = rest[0] ?? '';
    const pcn = /^([123])([NGDAV])([SP])$/.exec(first);
    if (head === 'P' && pcn) {
      seg.person = Number(pcn[1]);
      seg.case = NT_CASE[pcn[2]!];
      seg.number = NT_NUMBER[pcn[3]!];
      rest = rest.slice(1);
    } else if (/^[123]/.test(first) && cng(seg, first.slice(1))) {
      seg.person = Number(first[0]);
      rest = rest.slice(1);
    } else if (cng(seg, first)) {
      rest = rest.slice(1);
    } else {
      return unknownSegment(role);
    }
    return ntExtras(seg, rest) ? seg : unknownSegment(role);
  }

  if (head === 'S') {
    // Possessive pronoun: person, possessor number, case, number, gender (`1PASF`).
    const m = /^([123])([SP])(.{3})$/.exec(rest[0] ?? '');
    if (!m || !cng(seg, m[3]!)) return unknownSegment(role);
    seg.person = Number(m[1]);
    seg.possessor = NT_NUMBER[m[2]!];
    return ntExtras(seg, rest.slice(1)) ? seg : unknownSegment(role);
  }

  if ('NATRCDKIXQ'.includes(head) && head.length === 1) {
    if (rest.length > 0 && cng(seg, rest[0]!)) rest = rest.slice(1);
    return ntExtras(seg, rest) ? seg : unknownSegment(role);
  }

  // Indeclinable parts of speech (ADV, CONJ, PRT …) with extras.
  return ntExtras(seg, rest) ? seg : unknownSegment(role);
}

function parseNt(code: string): MorphParse {
  const [main = '', ...more] = code.split(' + ');
  const word: MorphSegment[] = [parseNtUnit(main, 'main')];
  for (const part of more) {
    const m = /^G(\d+)=(.+)$/.exec(part.trim());
    if (!m) {
      word.push(unknownSegment('krasis'));
      continue;
    }
    const seg = parseNtUnit(m[2]!, 'krasis');
    seg.strong = Number(m[1]);
    word.push(seg);
  }
  return { code, lang: 'greek', words: [word] };
}

// --- Old Testament -----------------------------------------------------------------------------

const OT_GENDER: Readonly<Record<string, string>> = { m: 'masculine', f: 'feminine', c: 'common', b: 'both' };
const OT_NUMBER: Readonly<Record<string, string>> = { s: 'singular', p: 'plural', d: 'dual' };
const OT_STATE: Readonly<Record<string, string>> = { a: 'absolute', c: 'construct', d: 'determined' };

/** Hebrew stems (OSHB); TAHOT uses the same letters. */
const STEMS_HEBREW: Readonly<Record<string, string>> = {
  q: 'qal',
  N: 'niphal',
  p: 'piel',
  P: 'pual',
  h: 'hiphil',
  H: 'hophal',
  t: 'hithpael',
  o: 'polel',
  O: 'polal',
  r: 'hithpolel',
  m: 'poel',
  M: 'poal',
  k: 'palel',
  K: 'pulal',
  Q: 'qal-passive',
  l: 'pilpel',
  L: 'polpal',
  f: 'hithpalpel',
  D: 'nithpael',
  j: 'pealal',
  i: 'pilel',
  u: 'hothpaal',
  c: 'tiphil',
  v: 'hishtaphel',
  w: 'nithpalel',
  y: 'nithpoel',
  z: 'hithpoel',
};

/** Aramaic stems; where TAHOT differs from OSHB, TAHOT wins (u = Hitpael, M = Hitpaal, P = Hitpeel). */
const STEMS_ARAMAIC: Readonly<Record<string, string>> = {
  q: 'peal',
  Q: 'peil',
  u: 'hitpael',
  i: 'hitpeel',
  P: 'hitpeel',
  p: 'pael',
  M: 'hitpaal',
  a: 'aphel',
  h: 'haphel',
  s: 'saphel',
  e: 'shaphel',
  H: 'hophal',
  t: 'hishtaphel',
  v: 'ishtaphel',
  w: 'hithaphel',
  o: 'polel',
  z: 'ithpoel',
  r: 'hithpolel',
  f: 'hithpalpel',
  b: 'hephal',
  c: 'tiphel',
  m: 'poel',
  l: 'palpel',
  L: 'ithpalpel',
  O: 'ithpolel',
  G: 'ittaphal',
};

/** Finite verb forms with person, gender, number. */
const OT_FINITE: Readonly<Record<string, string>> = {
  p: 'perfect',
  q: 'weqatal',
  i: 'imperfect',
  n: 'imperfect',
  w: 'wayyiqtol',
  u: 'conjunctive-imperfect',
  j: 'jussive',
  h: 'cohortative',
  c: 'cohortative',
  v: 'imperative',
};

const OT_PARTICLE: Readonly<Record<string, string>> = {
  a: 'affirmation',
  d: 'article',
  e: 'exhortation',
  i: 'interrogative',
  j: 'interjection',
  m: 'demonstrative',
  n: 'negative',
  o: 'object-marker',
  r: 'relative',
  c: 'conditional',
};

const OT_PRONOUN: Readonly<Record<string, string>> = {
  d: 'demonstrative',
  f: 'indefinite',
  i: 'interrogative',
  p: 'personal',
  r: 'relative',
};

const OT_NOUN: Readonly<Record<string, string>> = { c: 'common', g: 'gentilic', p: 'proper', t: 'title' };
const OT_ADJECTIVE: Readonly<Record<string, string>> = { a: 'adjective', c: 'cardinal', g: 'gentilic', o: 'ordinal' };
const OT_SUFFIX: Readonly<Record<string, string>> = { d: 'directional', h: 'paragogic-he', n: 'paragogic-nun', p: 'pronominal' };

/** Person, gender, number (`3ms`); true if `text` is exactly that. */
function pgn(seg: MorphSegment, text: string): boolean {
  const m = /^([123])([mfcb])([spd])$/.exec(text);
  if (!m) return false;
  seg.person = Number(m[1]);
  seg.gender = OT_GENDER[m[2]!];
  seg.number = OT_NUMBER[m[3]!];
  return true;
}

/** Gender, number, state (`msa`); the state is optional. */
function gns(seg: MorphSegment, text: string): boolean {
  const m = /^([mfcb])([spd])([acd]?)$/.exec(text);
  if (!m) return false;
  seg.gender = OT_GENDER[m[1]!];
  seg.number = OT_NUMBER[m[2]!];
  if (m[3]) seg.state = OT_STATE[m[3]];
  return true;
}

function parseOtSegment(text: string, lang: MorphLang, role: SegmentRole): MorphSegment {
  const type = text[0] ?? '';
  const sub = text[1] ?? '';
  const rest = text.slice(2);
  const seg: MorphSegment = { role, pos: 'unknown', extras: [] };
  const done = (ok: boolean) => (ok ? seg : unknownSegment(role));
  switch (type) {
    case 'C':
      seg.pos = 'conjunction';
      return done(text.length === 1);
    case 'c':
      seg.pos = 'conjunction';
      seg.subtype = 'consecutive';
      return done(text.length === 1);
    case 'D':
      seg.pos = 'adverb';
      return done(text.length === 1);
    case 'R':
      seg.pos = 'preposition';
      if (sub === 'd') seg.subtype = 'article';
      return done(text.length === 1 || text === 'Rd');
    case 'T': {
      seg.pos = 'particle';
      // In Aramaic `Ta` is the definite article (emphatic state).
      seg.subtype = lang === 'aramaic' && sub === 'a' ? 'article' : OT_PARTICLE[sub];
      return done(seg.subtype !== undefined && text.length === 2);
    }
    case 'P': {
      seg.pos = 'pronoun';
      seg.subtype = OT_PRONOUN[sub];
      if (!seg.subtype) return unknownSegment(role);
      return done(rest === '' || pgn(seg, rest) || gns(seg, rest));
    }
    case 'S': {
      seg.pos = 'suffix';
      seg.subtype = OT_SUFFIX[sub];
      if (!seg.subtype) return unknownSegment(role);
      return done(sub === 'p' ? pgn(seg, rest) : rest === '');
    }
    case 'N': {
      seg.pos = 'noun';
      seg.subtype = OT_NOUN[sub];
      if (!seg.subtype) return unknownSegment(role);
      if (sub === 'p') {
        // Proper nouns: person (m/f), location (l), title (t).
        if (rest === 'm' || rest === 'f') {
          seg.gender = OT_GENDER[rest];
          seg.extras.push('person-name');
          return seg;
        }
        if (rest === 'l') return (seg.extras.push('location'), seg);
        if (rest === 't') return (seg.extras.push('title'), seg);
        return done(rest === '');
      }
      return done(gns(seg, rest));
    }
    case 'A': {
      seg.pos = 'adjective';
      seg.subtype = OT_ADJECTIVE[sub];
      if (!seg.subtype) return unknownSegment(role);
      return done(gns(seg, rest));
    }
    case 'V': {
      seg.pos = 'verb';
      seg.stem = (lang === 'aramaic' ? STEMS_ARAMAIC : STEMS_HEBREW)[sub];
      if (!seg.stem) return unknownSegment(role);
      const formChar = rest[0] ?? '';
      const after = rest.slice(1);
      if (formChar === 'r' || formChar === 's') {
        seg.form = formChar === 'r' ? 'participle' : 'participle-passive';
        return done(gns(seg, after));
      }
      // Infinitive: `a` absolute, `c` construct, optionally followed by the state (`Vqcc`, `Vqaa`);
      // `c` followed by a person is the cohortative in TAHOT (`Vqc1cs`).
      if (formChar === 'a' || (formChar === 'c' && !/^[123]/.test(after))) {
        seg.form = formChar === 'a' ? 'infinitive-absolute' : 'infinitive-construct';
        if (after === '') return seg;
        const state = OT_STATE[after];
        if (!state || after.length !== 1) return unknownSegment(role);
        seg.state = state;
        return seg;
      }
      const form = OT_FINITE[formChar];
      if (!form) return unknownSegment(role);
      // A 1st-person jussive is in substance a cohortative (TAHOT labels it so as well).
      seg.form = form === 'jussive' && after.startsWith('1') ? 'cohortative' : form;
      return done(pgn(seg, after));
    }
    default:
      return unknownSegment(role);
  }
}

function parseOtWord(text: string, lang: MorphLang): MorphSegment[] {
  const raw = text.split('/');
  const segs = raw.filter((s) => s !== '');
  if (segs.length === 0) return [unknownSegment('main')];
  // Main part: the last part that is not an ending; prefixes before, suffixes after. Endings are the
  // suffixes (S…) and, in Aramaic, the postpositive article `Ta` (emphatic state, `Ncbsd/Ta`).
  const isEnding = (s: string) => s.startsWith('S') || (lang === 'aramaic' && s === 'Ta');
  let mainIndex = segs.length - 1;
  while (mainIndex > 0 && isEnding(segs[mainIndex]!)) mainIndex -= 1;
  return segs.map((s, i) => parseOtSegment(s, lang, i < mainIndex ? 'prefix' : i === mainIndex ? 'main' : 'suffix'));
}

function parseOt(code: string): MorphParse {
  const lang: MorphLang = code[0] === 'A' ? 'aramaic' : 'hebrew';
  const body = code.slice(1);
  return { code, lang, words: body.split('//').map((w) => parseOtWord(w, lang)) };
}

// --- Shared ------------------------------------------------------------------------------------

/** Parses a code; the testament selects the scheme. */
export function parseMorph(code: string, testament: 'OT' | 'NT'): MorphParse {
  const trimmed = code.trim();
  if (testament === 'NT') return parseNt(trimmed);
  if (trimmed[0] !== 'H' && trimmed[0] !== 'A') {
    return { code: trimmed, lang: 'hebrew', words: [[unknownSegment('main')]] };
  }
  return parseOt(trimmed);
}

/** Main part of the first word (stem word in the OT, the word itself in the NT). */
export function mainSegment(parse: MorphParse): MorphSegment {
  const word = parse.words[0] ?? [];
  return word.find((s) => s.role === 'main') ?? word[0] ?? unknownSegment('main');
}
