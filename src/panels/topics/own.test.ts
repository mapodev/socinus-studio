import { describe, expect, it } from 'vitest';
import { translate, type UiLang } from '../../app/i18n';
import type { LocatedWork, OwnTopicPath, Station } from '../../ipc/api';
import { bookName } from '../../core/bibleref/books';
import { readingLabel } from '../plans/plans';
import { clampStep, curatedSteps, curatedToInput, kindKey, moved, outlineBlocks, ownSteps, parseEntity, stationTarget, targetLabel, type LabelContext } from './own';
import { chapterStation, passageStation, stationOfPanel, verseStation } from './stations';
import { TOPIC_PATHS, stationLocator } from './topics';
import './ownTexts';
import './texts';

const LANGS: UiLang[] = ['de', 'en', 'pl'];

function ctx(lang: UiLang, patch: Partial<LabelContext> = {}): LabelContext {
  return {
    lang,
    t: (k, v) => translate(lang, k, v),
    works: [{ id: 7, slug: 'crell-de-uno-deo-patre', lang: 'de', title: 'De uno Deo Patre', author: 'Johann Crell', yearOrig: 1631, edition: null, status: 'ok' }],
    notes: new Map([[3, { title: 'Meine Notiz', kind: 'study' as const }]]),
    lists: new Map([[5, 'Gottes Liebe']]),
    ...patch,
  };
}

function station(id: number, patch: Partial<Station>): Station {
  return { id, kind: 'bible', range: null, work: null, target: '', title: '', comment: '', question: '', ...patch };
}

const OWN: OwnTopicPath = {
  id: 1,
  title: 'Mein Pfad',
  intro: 'Erster Absatz.\n\nZweiter Absatz.',
  origin: '',
  createdAt: 0,
  updatedAt: 0,
  stations: [
    station(10, { kind: 'bible', range: [43_003_016, 43_003_017], comment: 'Gott liebt.', question: 'Wen liebst du?' }),
    station(11, { kind: 'work', work: { workSlug: 'crell-de-uno-deo-patre', lang: 'de', blockId: 4 }, title: 'Crell' }),
    station(12, { kind: 'dossier', target: 'john-1-1' }),
    station(13, { kind: 'entity', target: 'book:43' }),
    station(14, { kind: 'note', target: '3' }),
    station(15, { kind: 'list', target: '' }),
  ],
};

describe('own topic paths: model', () => {
  it('parses entity targets and refuses others', () => {
    expect(parseEntity('word:G3056')).toEqual({ entity: 'word', id: 'G3056' });
    expect(parseEntity('author:Fausto Sozzini')).toEqual({ entity: 'author', id: 'Fausto Sozzini' });
    expect(parseEntity('place:Raków')).toBeNull();
    expect(parseEntity('word:')).toBeNull();
    expect(parseEntity('G3056')).toBeNull();
  });

  it('maps every station kind to its target; missing local ids stay null', () => {
    expect(OWN.stations.map((s) => stationTarget(s))).toEqual([
      { kind: 'bible', range: [43_003_016, 43_003_017] },
      { kind: 'work', work: { workSlug: 'crell-de-uno-deo-patre', lang: 'de', blockId: 4 } },
      { kind: 'dossier', id: 'john-1-1' },
      { kind: 'entity', entity: 'book', id: '43' },
      { kind: 'note', id: 3 },
      { kind: 'list', id: null },
    ]);
  });

  it('walks a curated path station by station in every language', () => {
    for (const lang of LANGS) {
      for (const path of TOPIC_PATHS) {
        const steps = curatedSteps(path, lang);
        expect(steps).toHaveLength(path.stations.length);
        steps.forEach((s, i) => {
          const st = path.stations[i]!;
          expect(s.comment).toBe(st.why[lang]);
          expect(s.targets.filter((x) => x.kind === 'bible')).toHaveLength(st.refs.length);
          expect(s.targets.some((x) => x.kind === 'workLocator')).toBe(!!st.work);
        });
      }
    }
  });

  it('walks an own path with one target per station', () => {
    const steps = ownSteps(OWN);
    expect(steps.map((s) => s.key)).toEqual(['10', '11', '12', '13', '14', '15']);
    expect(steps[0]).toMatchObject({ comment: 'Gott liebt.', question: 'Wen liebst du?' });
    expect(steps[1]!.title).toBe('Crell');
  });

  it('keeps the walking step in range', () => {
    expect(clampStep(undefined, 5)).toBeNull();
    expect(clampStep(null, 5)).toBeNull();
    expect(clampStep(2, 5)).toBe(2);
    expect(clampStep(9, 5)).toBe(4);
    expect(clampStep(-1, 5)).toBe(0);
    expect(clampStep(1.5, 5)).toBeNull();
    expect(clampStep(0, 0)).toBeNull();
  });

  it('duplicates a curated path into stations with its passages, reasons and located work passages', () => {
    const path = TOPIC_PATHS[0]!;
    for (const lang of LANGS) {
      const located: (LocatedWork | null)[] = path.stations.map((st, i) =>
        st.work && i % 2 === 0 ? { workId: 1, sectionId: 2, blockId: 100 + i, workTitle: 'W', workAuthor: null, sectionTitle: null } : null,
      );
      const input = curatedToInput(path, lang, located, translate(lang, 'topics.own.copySuffix'));
      expect(input.title).toBe(`${path.title[lang]} ${translate(lang, 'topics.own.copySuffix')}`);
      expect(input.origin).toBe(path.id);
      expect((input.intro ?? '').startsWith(path.question[lang])).toBe(true);
      const refs = path.stations.reduce((n, st) => n + st.refs.length, 0);
      const works = located.filter(Boolean).length;
      expect(input.stations).toHaveLength(refs + works);
      expect(input.stations![0]).toMatchObject({ kind: 'bible', range: path.stations[0]!.refs[0], comment: path.stations[0]!.why[lang], question: path.question[lang] });
      const firstWork = input.stations!.find((s) => s.kind === 'work')!;
      const i = located.findIndex(Boolean);
      expect(firstWork.work).toEqual({ workSlug: path.stations[i]!.work!.slug, lang: stationLocator(path.stations[i]!, lang)!.lang, blockId: 100 + i });
    }
  });

  it('moves a station up and down, not past the ends', () => {
    expect(moved([1, 2, 3], 1, -1)).toEqual([2, 1, 3]);
    expect(moved([1, 2, 3], 1, 1)).toEqual([1, 3, 2]);
    expect(moved([1, 2, 3], 0, -1)).toEqual([1, 2, 3]);
    expect(moved([1, 2, 3], 2, 1)).toEqual([1, 2, 3]);
  });

  it('labels targets in DE, EN and PL', () => {
    for (const lang of LANGS) {
      const c = ctx(lang);
      const labels = ownSteps(OWN).map((s) => (s.targets[0] ? targetLabel(s.targets[0], c) : ''));
      expect(labels[0]).toBe(readingLabel([43_003_016, 43_003_017], lang));
      expect(labels[1]).toBe('Johann Crell, De uno Deo Patre');
      expect(labels[3]).toBe(bookName(43, lang));
      expect(labels[3]).toBeTruthy();
      expect(labels[4]).toBe('Meine Notiz');
      expect(labels[5]).toBe(translate(lang, 'topics.own.notHere'));
      expect(translate(lang, kindKey('workLocator'))).toBe(translate(lang, 'topics.own.kind.work'));
    }
    expect(targetLabel({ kind: 'work', work: { workSlug: 'gone', lang: 'de', blockId: 1 } }, ctx('en'))).toBe(translate('en', 'topics.own.workMissing'));
  });

  it('prints an outline of headings and own text only', () => {
    const blocks = outlineBlocks(OWN, ctx('de'));
    expect(blocks[0]).toEqual({ kind: 'heading', level: 1, text: 'Mein Pfad' });
    expect(blocks.filter((b) => b.kind === 'heading' && b.level === 2)).toHaveLength(OWN.stations.length);
    expect(blocks.map((b) => b.text)).toContain('Frage zum Nachdenken: Wen liebst du?');
    expect(blocks.map((b) => b.text)).toContain('Zweiter Absatz.');
    expect(blocks.every((b) => b.anchor == null && ['heading', 'paragraph'].includes(b.kind))).toBe(true);
  });
});

describe('own topic paths: stations from what is shown', () => {
  it('verses, chapters and link-group passages', () => {
    expect(verseStation([])).toBeNull();
    expect(verseStation([43_003_017, 43_003_016])).toEqual({ kind: 'bible', range: [43_003_016, 43_003_017] });
    expect(chapterStation(45, 8)).toEqual({ kind: 'bible', range: [45_008_000, 45_008_999] });
    expect(passageStation({ book: 43, chapter: 3 })).toEqual({ kind: 'bible', range: [43_003_000, 43_003_999] });
    expect(passageStation({ book: 43, chapter: 3, verse: 16, verseTo: 18 })).toEqual({ kind: 'bible', range: [43_003_016, 43_003_018] });
  });

  it('the active panel', () => {
    const c = {
      passage: (g: string) => (g === 'B' ? { book: 45, chapter: 8, verse: 28 } : { book: 43, chapter: 3 }),
      workSlug: (id: number) => (id === 7 ? { slug: 'crell', lang: 'de' } : null),
    };
    expect(stationOfPanel('reader', { group: 'B' }, c)).toEqual({ kind: 'bible', range: [45_008_028, 45_008_028] });
    expect(stationOfPanel('guide', {}, c)).toEqual({ kind: 'bible', range: [43_003_000, 43_003_999] });
    expect(stationOfPanel('work', { workId: 7, blockId: 12 }, c)).toEqual({ kind: 'work', work: { workSlug: 'crell', lang: 'de', blockId: 12 } });
    expect(stationOfPanel('work', { workId: 7, blockId: null }, c)).toBeNull();
    expect(stationOfPanel('work', { workId: 8, blockId: 1 }, c)).toBeNull();
    expect(stationOfPanel('dossier', { id: 'john-1-1' }, c)).toEqual({ kind: 'dossier', target: 'john-1-1' });
    expect(stationOfPanel('dossier', {}, c)).toBeNull();
    expect(stationOfPanel('entity', { kind: 'word', id: 'G3056' }, c)).toEqual({ kind: 'entity', target: 'word:G3056' });
    expect(stationOfPanel('entity', { kind: 'place', id: 'x' }, c)).toBeNull();
    expect(stationOfPanel('study', { documentId: 4 }, c)).toEqual({ kind: 'note', target: '4' });
    expect(stationOfPanel('collections', { collectionId: 5 }, c)).toEqual({ kind: 'list', target: '5' });
    expect(stationOfPanel('timeline', {}, c)).toBeNull();
  });
});
