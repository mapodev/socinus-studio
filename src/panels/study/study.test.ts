import { describe, expect, it } from 'vitest';
import type { Anchor, ExportedQuote, StudySources } from '../../ipc/api';
import { autoTitle, isUntitled, rangeLabel } from '../../app/docTitle';
import {
  QUESTION_TEMPLATES,
  STUDY_LABELS,
  addQuestion,
  buildStudy,
  counterIds,
  moveQuestion,
  parseStudy,
  removeQuestion,
  studyExportAnchors,
  studyMarkdown,
  studyPdfData,
  updateQuestion,
} from './model';

/** Jas 1:19–27. */
const JAMES = { canonFrom: 59_001_019, canonTo: 59_001_027 };

const workAnchor = (blockId: number, end = 40): Anchor => ({ type: 'work', workSlug: 'rakower-katechismus', lang: 'de', blockId, charStart: 0, charEnd: end });

const SOURCES: StudySources = {
  lang: 'de',
  langFallback: false,
  catechism: [
    {
      anchor: workAnchor(311),
      workId: 3,
      sectionId: 40,
      blockId: 311,
      citation: 'Rakauer Katechismus, Von der Erkenntnis des Willens Gottes, Fr. 211',
      question: { text: 'Was ist …', highlightStart: 0, highlightEnd: 0 } as StudySources['catechism'][number]['question'],
      inFootnote: false,
    },
  ],
  catechismTotal: 1,
  catechismFromChapter: false,
  quotes: [
    {
      anchor: { type: 'work', workSlug: 'crell-ethik', lang: 'de', blockId: 812, charStart: 10, charEnd: 220 },
      workId: 9,
      sectionId: 77,
      blockId: 812,
      workTitle: 'Christliche Ethik',
      workAuthor: 'Johann Crell',
      citation: 'Crell, Christliche Ethik, II 3',
      excerpt: { text: '…', highlightStart: 0, highlightEnd: 0 } as StudySources['quotes'][number]['excerpt'],
    },
  ],
  worksTotal: 1,
};

function james(lang: 'de' | 'en' | 'pl' = 'de', sources: StudySources | null = SOURCES) {
  return buildStudy({ passage: JAMES, version: 'LUT1912', lang, ref: rangeLabel(JAMES, lang), sources }, counterIds());
}

describe('Bible study generation', () => {
  it('builds observe, interpret, catechism and apply sections for Jas 1:19–27', () => {
    const s = james();
    expect(s.sections.map((x) => x.kind)).toEqual(['observe', 'interpret', 'catechism', 'apply']);
    expect(s.sections.map((x) => x.title)).toEqual(['Beobachten', 'Deuten', 'Aus dem Rakauer Katechismus', 'Anwenden']);
    expect(s.sections[0]!.questions).toHaveLength(QUESTION_TEMPLATES.de.observe.length);
    expect(s.sections[0]!.questions[0]!.text).toContain(rangeLabel(JAMES, 'de'));
    expect(s.sections[0]!.questions[0]!.text).not.toContain('{ref}');
    // Catechism questions and quotes are anchors with a citation, never text.
    expect(s.sections[2]!.questions[0]).toMatchObject({ text: '', anchor: workAnchor(311), label: SOURCES.catechism[0]!.citation });
    expect(s.quotes).toEqual([{ anchor: SOURCES.quotes[0]!.anchor, label: 'Crell, Christliche Ethik, II 3', note: '' }]);
    const allIds = s.sections.flatMap((x) => x.questions.map((q) => q.id));
    expect(new Set(allIds).size).toBe(allIds.length);
  });

  it('names the chapter when the catechism questions cite other verses of it', () => {
    const s = buildStudy({ passage: JAMES, version: 'LUT1912', lang: 'de', ref: 'Jak 1,19-27', sources: { ...SOURCES, catechismFromChapter: true } }, counterIds());
    expect(s.sections[2]!.title).toBe(`Aus dem Rakauer Katechismus · ${rangeLabel({ canonFrom: 59_001_000, canonTo: 59_001_999 }, 'de')}`);
  });

  it('has templates in all three languages and leaves out the catechism without sources', () => {
    for (const lang of ['de', 'en', 'pl'] as const) {
      const s = james(lang, null);
      expect(s.sections.map((x) => x.kind)).toEqual(['observe', 'interpret', 'apply']);
      expect(s.sections[0]!.title).toBe(STUDY_LABELS[lang].observe);
      expect(s.quotes).toEqual([]);
    }
    expect(james('en', null).sections[1]!.questions[1]!.text).toContain('Jas 1:19');
  });

  it('gets an automatic title from passage, kind and date (L65)', () => {
    const date = new Date(2026, 11, 7);
    expect(autoTitle(STUDY_LABELS.de.kind, JAMES, 'de', date)).toBe(`${rangeLabel(JAMES, 'de')} · Bibelarbeit · 7.12.2026`);
    expect(autoTitle(STUDY_LABELS.en.kind, JAMES, 'en', date)).toBe(`${rangeLabel(JAMES, 'en')} · Bible Study · 07/12/2026`);
    expect(autoTitle('Kazanie', null, 'pl', date)).toBe('Kazanie · 7.12.2026');
    expect(isUntitled('  ohne titel ', ['Ohne Titel', 'Untitled'])).toBe(true);
    expect(isUntitled('Jakobus', ['Ohne Titel'])).toBe(false);
  });

  it('edits questions and survives a save/reopen round trip', () => {
    const ids = counterIds('n');
    let s = james();
    const first = s.sections[0]!.questions[0]!.id;
    s = updateQuestion(s, first, { answer: 'Schnell zum Hören, langsam zum Reden.' });
    const added = addQuestion(s, 3, ids);
    s = updateQuestion(added.doc, added.id, { text: 'Wen besuche ich diese Woche?' });
    s = moveQuestion(s, added.id, -1);
    s = removeQuestion(s, s.sections[1]!.questions[0]!.id);
    const reopened = parseStudy(JSON.parse(JSON.stringify(s)));
    expect(reopened).toEqual(s);
    expect(reopened!.sections[3]!.questions.at(-2)!.text).toBe('Wen besuche ich diese Woche?');
    expect(parseStudy({ type: 'sermon' })).toBeNull();
  });
});

describe('Bible study output', () => {
  it('gives the handout template a leader and a participant version', () => {
    let s = james();
    s = { ...s, intro: 'Zeit: 60 Minuten' };
    s = updateQuestion(s, s.sections[0]!.questions[0]!.id, { answer: 'Hören – Reden – Zorn' });
    s = updateQuestion(s, s.sections[0]!.questions[1]!.id, { text: '   ' });
    const leader = studyPdfData(s, 'Jakobus', true);
    const participant = studyPdfData(s, 'Jakobus', false);
    expect(leader.passages).toEqual([{ from: JAMES.canonFrom, to: JAMES.canonTo }]);
    expect(leader.study?.leader).toBe(true);
    expect(participant.study?.leader).toBe(false);
    // Empty questions are left out; anchored ones stay.
    expect(leader.study!.sections[0]!.questions).toHaveLength(QUESTION_TEMPLATES.de.observe.length - 1);
    expect(leader.study!.sections[2]!.questions[0]!.anchor).toEqual(workAnchor(311));
    // Both carry the same data; Rust prints answers and intro only in the leader version.
    expect(participant.study!.sections[0]!.questions[0]!.answer).toBe('Hören – Reden – Zorn');
  });

  it('exports Markdown with granted texts and keeps the rest as references', () => {
    const s = updateQuestion(james(), james().sections[0]!.questions[0]!.id, { answer: 'Drei Imperative' });
    const anchors = studyExportAnchors(s);
    expect(anchors).toHaveLength(3);
    expect(anchors[0]).toEqual({ type: 'bible', version: 'LUT1912', ...JAMES });
    const resolved: ExportedQuote[] = [
      { text: 'Darum, liebe Brüder, ein jeglicher Mensch sei schnell zu hören …', citation: 'Jak 1,19–27 (LUT1912)', protected: false, truncated: false },
      { text: 'Was ist der Wille Gottes?', citation: SOURCES.catechism[0]!.citation, protected: true, truncated: false },
      { text: null, citation: 'Crell, Christliche Ethik, II 3', protected: true, truncated: true },
    ];
    const leader = studyMarkdown(s, 'Jakobus 1', rangeLabel(JAMES, 'de'), resolved, true);
    expect(leader).toContain('# Jakobus 1');
    expect(leader).toContain('*Bibelarbeit · Ausgabe für die Leitung*');
    expect(leader).toContain('> Darum, liebe Brüder');
    expect(leader).toContain('   - *Antwort / Notiz:* Drei Imperative');
    expect(leader).toContain('Was ist der Wille Gottes?\n   — *Rakauer Katechismus');
    expect(leader).toContain('- *Crell, Christliche Ethik, II 3* (nur als Verweis');
    const participant = studyMarkdown(s, 'Jakobus 1', rangeLabel(JAMES, 'de'), resolved, false);
    expect(participant).not.toContain('Drei Imperative');
    expect(participant).toContain('Ausgabe für Teilnehmende');
    // Questions are numbered across sections.
    const total = s.sections.reduce((n, x) => n + x.questions.length, 0);
    expect(participant).toContain(`\n${total}. `);
  });
});
