/**
 * Bible study builder (FEATURES L63, L66): the study document, its generation from a passage and
 * the question templates (observe / interpret / apply) in DE, EN and PL, plus the conversion to
 * the handout PDF (leader or participant version) and to Markdown. Pure: no React, no IPC.
 *
 * Racovian Catechism questions and Socinian quotes are kept only as work anchors with a citation
 * label (Rust strips any text on save, `src-tauri/src/user/structured.rs`); their text is shown
 * through `resolveQuotes` and printed only as far as the export guard grants it.
 */
import type { Anchor, ExportedQuote, PdfData, StudySources } from '../../ipc/api';
import type { UiLang } from '../../app/i18n';
import { rangeLabel, type CanonRange } from '../../app/docTitle';

export type SectionKind = 'observe' | 'interpret' | 'apply' | 'catechism' | 'own';

export interface StudyQuestion {
  id: string;
  /** Own question (empty for anchored work passages). */
  text: string;
  /** Leader notes / expected answer (leader version only). */
  answer: string;
  anchor: Anchor | null;
  /** Citation of an anchored question. */
  label: string;
}

export interface StudySection {
  kind: SectionKind;
  title: string;
  questions: StudyQuestion[];
}

export interface StudyQuote {
  anchor: Anchor;
  label: string;
  note: string;
}

export interface StudyDoc {
  type: 'study';
  passage: CanonRange;
  version: string;
  lang: UiLang;
  intro: string;
  sections: StudySection[];
  quotes: StudyQuote[];
  noteLines: number;
}

export type NewId = () => string;

let counter = 0;
export const randomId: NewId = () => {
  counter += 1;
  return `${Date.now().toString(36)}-${counter.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
};

/** Counter ids for tests and reproducible documents. */
export function counterIds(prefix = 'q'): NewId {
  let n = 0;
  return () => `${prefix}${++n}`;
}

// -------------------------------------------------------------------------------------------------
// Question templates
// -------------------------------------------------------------------------------------------------

type Templates = Record<'observe' | 'interpret' | 'apply', readonly string[]>;

/** `{ref}` is replaced by the passage ("Jak 1,19–27"). */
export const QUESTION_TEMPLATES: Readonly<Record<UiLang, Templates>> = {
  de: {
    observe: [
      'Lies {ref} langsam zweimal. Welche Wörter oder Wendungen fallen dir auf?',
      'Wer spricht hier zu wem, und in welcher Lage?',
      'Welche Aufforderungen und welche Zusagen enthält der Abschnitt?',
      'Welche Begriffe werden wiederholt oder einander gegenübergestellt?',
    ],
    interpret: [
      'Was wollte der Abschnitt seinen ersten Lesern sagen?',
      'Wie hängt {ref} mit dem Zusammenhang davor und danach zusammen?',
      'Was lehrt der Abschnitt über Gott, den Vater, und über Jesus Christus?',
      'Welche anderen Bibelstellen helfen, ihn zu verstehen?',
    ],
    apply: [
      'Was will ich aus diesem Abschnitt in der kommenden Woche tun?',
      'Wo fordert mich der Text heraus, mein Denken oder Handeln zu ändern?',
      'Wofür können wir aufgrund dieses Textes miteinander beten?',
    ],
  },
  en: {
    observe: [
      'Read {ref} slowly twice. Which words or phrases stand out to you?',
      'Who is speaking to whom here, and in what situation?',
      'What commands and what promises does the passage contain?',
      'Which terms are repeated or set against each other?',
    ],
    interpret: [
      'What did the passage mean to its first readers?',
      'How does {ref} connect with what comes before and after?',
      'What does the passage teach about God, the Father, and about Jesus Christ?',
      'Which other passages of Scripture help to understand it?',
    ],
    apply: [
      'What will I do in the coming week because of this passage?',
      'Where does the text challenge me to change my thinking or my actions?',
      'What can we pray for together because of this text?',
    ],
  },
  pl: {
    observe: [
      'Przeczytaj powoli dwa razy {ref}. Które słowa lub wyrażenia zwracają twoją uwagę?',
      'Kto tu mówi, do kogo i w jakiej sytuacji?',
      'Jakie wezwania i jakie obietnice zawiera ten fragment?',
      'Które pojęcia się powtarzają lub są sobie przeciwstawione?',
    ],
    interpret: [
      'Co ten fragment chciał powiedzieć swoim pierwszym czytelnikom?',
      'Jak {ref} łączy się z kontekstem przed nim i po nim?',
      'Czego ten fragment uczy o Bogu Ojcu i o Jezusie Chrystusie?',
      'Które inne miejsca Pisma pomagają go zrozumieć?',
    ],
    apply: [
      'Co zrobię w nadchodzącym tygodniu z powodu tego fragmentu?',
      'W czym tekst wzywa mnie do zmiany myślenia lub postępowania?',
      'O co możemy razem się modlić na podstawie tego tekstu?',
    ],
  },
};

/** Section titles and fixed texts of generated studies and their exports, per study language. */
export const STUDY_LABELS: Readonly<
  Record<
    UiLang,
    Record<SectionKind | 'kind' | 'leader' | 'participant' | 'leaderNotes' | 'answer' | 'quotes' | 'referenceOnly' | 'yourNotes', string>
  >
> = {
  de: {
    observe: 'Beobachten',
    interpret: 'Deuten',
    apply: 'Anwenden',
    catechism: 'Aus dem Rakauer Katechismus',
    own: 'Eigene Fragen',
    kind: 'Bibelarbeit',
    leader: 'Ausgabe für die Leitung',
    participant: 'Ausgabe für Teilnehmende',
    leaderNotes: 'Hinweise für die Leitung',
    answer: 'Antwort / Notiz',
    quotes: 'Stimmen der Sozinianer',
    referenceOnly: 'nur als Verweis – in Sozzini Studio nachlesen',
    yourNotes: 'Eigene Notizen',
  },
  en: {
    observe: 'Observe',
    interpret: 'Interpret',
    apply: 'Apply',
    catechism: 'From the Racovian Catechism',
    own: 'Own Questions',
    kind: 'Bible Study',
    leader: "Leader's Copy",
    participant: "Participant's Copy",
    leaderNotes: 'Notes for the Leader',
    answer: 'Answer / note',
    quotes: 'Socinian Voices',
    referenceOnly: 'reference only – read it in Socinus Studio',
    yourNotes: 'Your Notes',
  },
  pl: {
    observe: 'Obserwacja',
    interpret: 'Interpretacja',
    apply: 'Zastosowanie',
    catechism: 'Z Katechizmu Rakowskiego',
    own: 'Własne pytania',
    kind: 'Studium biblijne',
    leader: 'Wersja dla prowadzącego',
    participant: 'Wersja dla uczestników',
    leaderNotes: 'Wskazówki dla prowadzącego',
    answer: 'Odpowiedź / notatka',
    quotes: 'Głosy socynian',
    referenceOnly: 'tylko odnośnik – przeczytaj w Socinus Studio',
    yourNotes: 'Własne notatki',
  },
};

function templateQuestions(templates: readonly string[], ref: string, newId: NewId): StudyQuestion[] {
  return templates.map((t) => ({ id: newId(), text: t.replaceAll('{ref}', ref), answer: '', anchor: null, label: '' }));
}

export interface BuildInput {
  passage: CanonRange;
  version: string;
  lang: UiLang;
  /** Short reference of the passage in the study language ("Jak 1,19–27"). */
  ref: string;
  /** Catechism questions and Socinian quotes for the passage (null: not available). */
  sources: StudySources | null;
}

/**
 * A new study for a passage: template questions for observing, interpreting and applying, the
 * Racovian Catechism questions citing the passage and Socinian quotes as references.
 */
export function buildStudy(input: BuildInput, newId: NewId = randomId): StudyDoc {
  const t = QUESTION_TEMPLATES[input.lang];
  const l = STUDY_LABELS[input.lang];
  const sections: StudySection[] = [
    { kind: 'observe', title: l.observe, questions: templateQuestions(t.observe, input.ref, newId) },
    { kind: 'interpret', title: l.interpret, questions: templateQuestions(t.interpret, input.ref, newId) },
  ];
  const catechism = input.sources?.catechism ?? [];
  if (catechism.length > 0) {
    const chapter = Math.floor(input.passage.canonFrom / 1000) * 1000;
    sections.push({
      kind: 'catechism',
      // Questions citing other verses of the chapter say so in the title ("… · Jak 1").
      title: input.sources?.catechismFromChapter ? `${l.catechism} · ${rangeLabel({ canonFrom: chapter, canonTo: chapter + 999 }, input.lang)}` : l.catechism,
      questions: catechism.map((k) => ({ id: newId(), text: '', answer: '', anchor: k.anchor, label: k.citation })),
    });
  }
  sections.push({ kind: 'apply', title: l.apply, questions: templateQuestions(t.apply, input.ref, newId) });
  return {
    type: 'study',
    passage: { ...input.passage },
    version: input.version,
    lang: input.lang,
    intro: '',
    sections,
    quotes: (input.sources?.quotes ?? []).map((q) => ({ anchor: q.anchor, label: q.citation, note: '' })),
    noteLines: 6,
  };
}

/** Reads a stored study (tolerant: missing lists become empty). */
export function parseStudy(value: unknown): StudyDoc | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Partial<StudyDoc>;
  if (v.type !== 'study' || !v.passage || typeof v.version !== 'string') return null;
  const lang: UiLang = v.lang === 'en' || v.lang === 'pl' ? v.lang : 'de';
  return {
    type: 'study',
    passage: { canonFrom: v.passage.canonFrom, canonTo: v.passage.canonTo },
    version: v.version,
    lang,
    intro: v.intro ?? '',
    sections: (v.sections ?? []).map((s) => ({
      kind: s.kind ?? 'own',
      title: s.title ?? '',
      questions: (s.questions ?? []).map((q) => ({ id: q.id ?? '', text: q.text ?? '', answer: q.answer ?? '', anchor: q.anchor ?? null, label: q.label ?? '' })),
    })),
    quotes: (v.quotes ?? []).map((q) => ({ anchor: q.anchor, label: q.label ?? '', note: q.note ?? '' })),
    noteLines: v.noteLines ?? 6,
  };
}

// -------------------------------------------------------------------------------------------------
// Editing
// -------------------------------------------------------------------------------------------------

export function updateQuestion(doc: StudyDoc, id: string, patch: Partial<Pick<StudyQuestion, 'text' | 'answer'>>): StudyDoc {
  return { ...doc, sections: doc.sections.map((s) => ({ ...s, questions: s.questions.map((q) => (q.id === id ? { ...q, ...patch } : q)) })) };
}

export function removeQuestion(doc: StudyDoc, id: string): StudyDoc {
  return { ...doc, sections: doc.sections.map((s) => ({ ...s, questions: s.questions.filter((q) => q.id !== id) })) };
}

export function addQuestion(doc: StudyDoc, sectionIndex: number, newId: NewId = randomId): { doc: StudyDoc; id: string } {
  const id = newId();
  const sections = doc.sections.map((s, i) => (i === sectionIndex ? { ...s, questions: [...s.questions, { id, text: '', answer: '', anchor: null, label: '' }] } : s));
  return { doc: { ...doc, sections }, id };
}

/** Moves a question one place up (-1) or down (+1) within its section. */
export function moveQuestion(doc: StudyDoc, id: string, delta: -1 | 1): StudyDoc {
  return {
    ...doc,
    sections: doc.sections.map((s) => {
      const i = s.questions.findIndex((q) => q.id === id);
      const j = i + delta;
      if (i < 0 || j < 0 || j >= s.questions.length) return s;
      const questions = [...s.questions];
      [questions[i], questions[j]] = [questions[j]!, questions[i]!];
      return { ...s, questions };
    }),
  };
}

export function removeQuote(doc: StudyDoc, index: number): StudyDoc {
  return { ...doc, quotes: doc.quotes.filter((_, i) => i !== index) };
}

export function updateQuoteNote(doc: StudyDoc, index: number, note: string): StudyDoc {
  return { ...doc, quotes: doc.quotes.map((q, i) => (i === index ? { ...q, note } : q)) };
}

// -------------------------------------------------------------------------------------------------
// Output
// -------------------------------------------------------------------------------------------------

const isAsked = (q: StudyQuestion) => q.anchor != null || q.text.trim() !== '';

/** Data for the handout template: leader version (notes, answers) or participant version (lines). */
export function studyPdfData(doc: StudyDoc, title: string, leader: boolean): PdfData {
  return {
    title,
    passages: [{ from: doc.passage.canonFrom, to: doc.passage.canonTo }],
    versions: [doc.version],
    noteLines: doc.noteLines,
    study: {
      leader,
      intro: doc.intro,
      sections: doc.sections
        .map((s) => ({ title: s.title, questions: s.questions.filter(isAsked).map((q) => ({ text: q.text, answer: q.answer, anchor: q.anchor, label: q.label })) }))
        .filter((s) => s.questions.length > 0),
      quotes: doc.quotes.map((q) => ({ anchor: q.anchor, label: q.label, note: q.note })),
    },
  };
}

/** Anchors an export needs, in the order `studyMarkdown` consumes them: passage, questions, quotes. */
export function studyExportAnchors(doc: StudyDoc): Anchor[] {
  const passage: Anchor = { type: 'bible', version: doc.version, canonFrom: doc.passage.canonFrom, canonTo: doc.passage.canonTo };
  const questions = doc.sections.flatMap((s) => s.questions.filter((q) => q.anchor != null).map((q) => q.anchor!));
  return [passage, ...questions, ...doc.quotes.map((q) => q.anchor)];
}

function mdQuote(text: string, citation: string): string {
  const body = text
    .split(/\r?\n/)
    .map((l) => `> ${l}`)
    .join('\n');
  return `${body}\n> — ${citation}`;
}

/** Indents continuation lines of a list item. */
function mdIndent(text: string, by = '   '): string {
  return text
    .trim()
    .split(/\r?\n/)
    .map((l, i) => (i === 0 ? l : `${by}${l}`))
    .join('\n');
}

/**
 * The study as Markdown. `resolved` holds the export texts of `studyExportAnchors(doc)` (same
 * order); work passages the export rule did not grant stay references with citation.
 */
export function studyMarkdown(doc: StudyDoc, title: string, ref: string, resolved: readonly (ExportedQuote | undefined)[], leader: boolean): string {
  const l = STUDY_LABELS[doc.lang];
  const out: string[] = [`# ${title}`, '', `*${l.kind} · ${leader ? l.leader : l.participant}*`, ''];
  let k = 0;
  const next = () => resolved[k++];
  const passage = next();
  out.push(`## ${ref} (${doc.version})`, '');
  if (passage?.text) out.push(mdQuote(passage.text, passage.citation), '');
  if (leader && doc.intro.trim()) out.push(`### ${l.leaderNotes}`, '', doc.intro.trim(), '');
  let n = 0;
  for (const s of doc.sections) {
    const asked = s.questions.filter(isAsked);
    if (asked.length === 0) continue;
    out.push(`## ${s.title}`, '');
    for (const q of asked) {
      n += 1;
      let line: string;
      if (q.anchor) {
        const r = next();
        line = r?.text ? `${mdIndent(r.text)}\n   — *${r.citation || q.label}*` : `*${q.label}* (${l.referenceOnly})`;
      } else {
        line = mdIndent(q.text);
      }
      out.push(`${n}. ${line}`);
      if (leader && q.answer.trim()) out.push(`   - *${l.answer}:* ${mdIndent(q.answer, '     ')}`);
      out.push('');
    }
  }
  if (doc.quotes.length > 0) {
    out.push(`## ${l.quotes}`, '');
    for (const q of doc.quotes) {
      const r = next();
      out.push(r?.text ? mdQuote(r.text, r.citation || q.label) : `- *${q.label}* (${l.referenceOnly})`);
      if (leader && q.note.trim()) out.push('', q.note.trim());
      out.push('');
    }
  }
  return `${out.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;
}
