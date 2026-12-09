/**
 * Category of a source word under a visual-filter preset, from its morphology code (decomposed by
 * `lexicon/morph.ts`, Robinson/TAGNT in the NT, OSHB/TAHOT in the OT) and its Strong number.
 * Words with an unknown or missing code get no category. Only the preset "article + θεός" looks at
 * neighbours: θεός counts as articular when an agreeing article stands before it, with at most two
 * conjunctions, particles, adjectives or participles between (`ὁ γὰρ θεός`, `ὁ ζῶν θεός`). A word of
 * the displayed edition without a tagged partner (a textual variant) is recognised as an article by
 * its exact form (`τὸν`, `τοῦ` …, accent included, so `ὅ`/`ἤ` are not taken for `ὁ`/`ἡ`); any other
 * unpaired word in that gap leaves θεός uncoloured instead of guessing "without article".
 * Hebrew/Aramaic: the article is part of the word; אֱלֹהִים in the construct state or with a
 * pronominal suffix is definite without an article and gets its own category.
 */
import type { Testament } from '../../../ipc/api';
import { mainSegment, parseMorph, type MorphSegment } from '../../lexicon/morph';
import { PRESETS, slotOf, type PresetId } from './presets';

export interface VfWord {
  morph: string | null;
  strong: number | null;
  /** Form in the displayed edition (used only for words without a code). */
  surface?: string;
}

/** θεός (G2316); אֱלֹהִים, אֵל, אֱלוֹהַּ (H430, H410, H433) and Aramaic אֱלָהּ (H426). */
const THEOS: Readonly<Record<Testament, ReadonlySet<number>>> = {
  NT: new Set([2316]),
  OT: new Set([430, 410, 433, 426]),
};

const NT_TENSES = new Set(['present', 'imperfect', 'future', 'aorist', 'perfect', 'pluperfect']);

const OT_TENSE: Readonly<Record<string, string>> = {
  perfect: 'qatal',
  weqatal: 'weqatal',
  imperfect: 'yiqtol',
  'conjunctive-imperfect': 'yiqtol',
  wayyiqtol: 'wayyiqtol',
  imperative: 'volitive',
  jussive: 'volitive',
  cohortative: 'volitive',
  participle: 'nonfinite',
  'participle-passive': 'nonfinite',
  'infinitive-absolute': 'nonfinite',
  'infinitive-construct': 'nonfinite',
};

/** Words that may stand between an article and its noun. */
const BETWEEN = new Set(['conjunction', 'particle', 'adjective']);
const PARTICIPLE = new Set(['participle', 'imperative-participle']);

/** Exact form for comparing Greek articles: lower case, grave as acute, letters and marks only. */
const formKey = (s: string) =>
  s.normalize('NFD').toLowerCase().replace(/\u0300/g, '\u0301').replace(/[^\p{L}\p{M}]/gu, '').normalize('NFC');

interface ArticleForm {
  /** Case initials (`NA`), number, gender initials (`MN`). */
  cases: string;
  number: string;
  genders: string;
}

/** Forms of the Greek article. */
const ARTICLE_FORMS: ReadonlyMap<string, ArticleForm> = new Map(
  (
    [
      ['ὁ', 'N', 'S', 'M'], ['ἡ', 'N', 'S', 'F'], ['τό', 'NA', 'S', 'N'], ['οἱ', 'N', 'P', 'M'], ['αἱ', 'N', 'P', 'F'],
      ['τά', 'NA', 'P', 'N'], ['τοῦ', 'G', 'S', 'MN'], ['τῆς', 'G', 'S', 'F'], ['τῶν', 'G', 'P', 'MFN'], ['τῷ', 'D', 'S', 'MN'],
      ['τῇ', 'D', 'S', 'F'], ['τοῖς', 'D', 'P', 'MN'], ['ταῖς', 'D', 'P', 'F'], ['τόν', 'A', 'S', 'M'], ['τήν', 'A', 'S', 'F'],
      ['τούς', 'A', 'P', 'M'], ['τάς', 'A', 'P', 'F'],
    ] as const
  ).map(([f, c, n, g]) => [formKey(f), { cases: c, number: n === 'S' ? 'singular' : 'plural', genders: g }]),
);
const CASE_INITIAL: Readonly<Record<string, string>> = { nominative: 'N', genitive: 'G', dative: 'D', accusative: 'A', vocative: 'V' };
const GENDER_INITIAL: Readonly<Record<string, string>> = { masculine: 'M', feminine: 'F', neuter: 'N' };

/** The article of a Greek form without a code, or null. */
function articleByForm(surface: string | undefined): ArticleForm | null {
  return surface ? (ARTICLE_FORMS.get(formKey(surface)) ?? null) : null;
}

/** Does an article form agree with the noun in case, number and gender (a missing gender passes)? */
function formAgrees(art: ArticleForm, noun: MorphSegment): boolean {
  const gender = noun.gender ? GENDER_INITIAL[noun.gender] : undefined;
  return art.cases.includes(CASE_INITIAL[noun.case ?? ''] ?? '-') && art.number === noun.number && (!gender || art.genders.includes(gender));
}

/** Does a tagged article agree with the noun (gender only where both have one)? */
const segAgrees = (art: MorphSegment, noun: MorphSegment) =>
  art.case === noun.case && art.number === noun.number && (!art.gender || !noun.gender || art.gender === noun.gender);

interface Parsed {
  main: MorphSegment;
  segs: MorphSegment[];
}

function parse(w: VfWord | null, testament: Testament): Parsed | null {
  if (!w?.morph) return null;
  const p = parseMorph(w.morph, testament);
  const main = mainSegment(p);
  return main.pos === 'unknown' ? null : { main, segs: p.words.flat() };
}

const isArticleSeg = (s: MorphSegment) => s.pos === 'article' || (s.subtype === 'article' && (s.pos === 'particle' || s.pos === 'preposition'));
const isVerbParticiple = (m: MorphSegment) => m.pos === 'verb' && m.mood != null && PARTICIPLE.has(m.mood);

function ntCategory(preset: PresetId, m: MorphSegment): string | null {
  const verb = m.pos === 'verb';
  switch (preset) {
    case 'tense':
      return verb && m.tense && NT_TENSES.has(m.tense) ? m.tense : null;
    case 'case':
      return m.pos === 'noun' && m.case ? m.case : null;
    case 'imperative':
      return verb && (m.mood === 'imperative' || m.mood === 'imperative-participle') ? 'imperative' : null;
    case 'participle':
      return isVerbParticiple(m) && m.tense ? `ptc-${m.tense}` : null;
    default:
      return null;
  }
}

function otCategory(preset: PresetId, m: MorphSegment): string | null {
  if (m.pos !== 'verb' || !m.form) return null;
  switch (preset) {
    case 'tense':
      return OT_TENSE[m.form] ?? null;
    case 'imperative':
      return m.form === 'imperative' ? 'imperative' : m.form === 'jussive' || m.form === 'cohortative' ? 'jussive' : null;
    case 'participle':
      // OSHB `r` is active only in the Qal; in the Niphal, Pual, Hithpael … it is just "participle".
      return m.form === 'participle' ? 'ptc' : m.form === 'participle-passive' ? 'ptc-passive' : null;
    default:
      return null;
  }
}

/**
 * Is there an agreeing Greek article before word `i` (skipping up to two words in between)?
 * `unknown` when an article is found beyond an unpaired word that is no article form: that word
 * might or might not let the article reach θεός.
 */
function ntArticleBefore(parsed: readonly (Parsed | null)[], words: readonly (VfWord | null)[], i: number): 'yes' | 'no' | 'unknown' {
  const noun = parsed[i]!.main;
  let gap = false;
  for (let j = i - 1, skipped = 0; j >= 0 && skipped <= 2; j -= 1, skipped += 1) {
    const p = parsed[j];
    let agrees: boolean | null = null;
    if (!p) {
      const art = articleByForm(words[j]?.surface);
      if (art) agrees = formAgrees(art, noun);
      else gap = true;
    } else {
      // The article may be a crasis part of the word (TAGNT `… + G3588=T-…`).
      const art = p.segs.find((s) => s.pos === 'article');
      if (art) agrees = segAgrees(art, noun);
      else if (!BETWEEN.has(p.main.pos) && !isVerbParticiple(p.main)) return 'no';
    }
    if (agrees != null) return gap ? 'unknown' : agrees ? 'yes' : 'no';
  }
  return 'no';
}

function theosCategory(parsed: readonly (Parsed | null)[], words: readonly (VfWord | null)[], i: number, testament: Testament): string | null {
  const p = parsed[i];
  if (!p) return testament === 'NT' && articleByForm(words[i]?.surface) ? 'article' : null;
  const strong = words[i]?.strong;
  if (testament === 'NT') {
    if (strong != null && THEOS.NT.has(strong) && p.main.pos === 'noun') {
      const before = ntArticleBefore(parsed, words, i);
      return before === 'unknown' ? null : before === 'yes' ? 'theos-art' : 'theos';
    }
    return p.segs.some((s) => s.pos === 'article') ? 'article' : null;
  }
  // Hebrew/Aramaic: the article is a part of the word itself (prefix `Td`/`Rd`, Aramaic `Ta`).
  const article = p.segs.some(isArticleSeg);
  if (strong != null && THEOS.OT.has(strong)) {
    if (article) return 'theos-art';
    const bound = p.main.state === 'construct' || p.segs.some((s) => s.role === 'suffix' && s.subtype === 'pronominal');
    return bound ? 'theos-bound' : 'theos';
  }
  return article ? 'article' : null;
}

/** Style slot (1–6) of every word of a verse under `preset`, null where it gets none. */
export function classifyVerse(words: readonly (VfWord | null)[], testament: Testament, preset: PresetId): (number | null)[] {
  const parsed = words.map((w) => parse(w, testament));
  return parsed.map((p, i) => {
    const cat =
      preset === 'theos'
        ? theosCategory(parsed, words, i, testament)
        : !p
          ? null
          : testament === 'NT'
            ? ntCategory(preset, p.main)
            : otCategory(preset, p.main);
    return cat ? slotOf(preset, testament, cat) : null;
  });
}

/** Category key of one word without neighbours (tests, legend samples). */
export function categoryOf(word: VfWord, testament: Testament, preset: PresetId): string | null {
  const slot = classifyVerse([word], testament, preset)[0];
  return slot == null ? null : (PRESETS[preset].categories[testament][slot - 1] ?? null);
}
