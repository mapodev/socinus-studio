import { describe, expect, it } from 'vitest';
import type { DocJson } from '../../ipc/api';
import { BADGES_PER_CHIP, CHECK_MAX_RANGES, checkSummary, chipDossiers, distinctRanges, noteRanges, sermonRanges, studyRanges, textRanges } from './docCheckRanges';
import { newSermon, type SermonDoc } from '../sermon/model';
import type { StudyDoc } from '../study/model';

const JOHN_1_1 = 43_001_001;
const JOHN_3_16 = 43_003_016;
const r = (canonFrom: number, canonTo = canonFrom) => ({ canonFrom, canonTo });

describe('distinctRanges', () => {
  it('keeps document order, drops duplicates and empty ranges', () => {
    expect(distinctRanges([r(JOHN_3_16), r(JOHN_1_1), r(JOHN_3_16), r(0), r(NaN)])).toEqual([r(JOHN_3_16), r(JOHN_1_1)]);
  });
  it('is bounded', () => {
    const many = Array.from({ length: CHECK_MAX_RANGES + 500 }, (_, i) => r(1_001_001 + i));
    expect(distinctRanges(many)).toHaveLength(CHECK_MAX_RANGES);
  });
});

describe('noteRanges', () => {
  const doc = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Joh 1,1', marks: [{ type: 'passageLink', attrs: { from: JOHN_1_1, to: JOHN_1_1, auto: true } }] },
          { type: 'text', text: ' und ' },
          { type: 'text', text: 'Joh 3,16', marks: [{ type: 'bold' }, { type: 'passageLink', attrs: { from: JOHN_3_16, to: JOHN_3_16 } }] },
          { type: 'wikiLink', attrs: { target: 'ref', from: 43_020_028, to: 43_020_028, label: 'Joh 20,28' } },
          { type: 'wikiLink', attrs: { target: 'title', key: 'Trinität', from: 0, to: 0 } },
        ],
      },
      { type: 'verseEmbed', attrs: { anchor: { type: 'bible', version: 'KJV', canonFrom: 50_002_006, canonTo: 50_002_011 }, text: null } },
      { type: 'verseEmbed', attrs: { anchor: { type: 'work', workSlug: 'w', lang: 'de', blockId: 1, charStart: 0, charEnd: 5 }, text: null } },
      { type: 'dossierEmbed', attrs: { dossierId: 'joh-1-1', lang: 'en' } },
      { type: 'paragraph', content: [{ type: 'text', text: 'again Joh 1,1', marks: [{ type: 'passageLink', attrs: { from: JOHN_1_1, to: JOHN_1_1 } }] }] },
    ],
  } as unknown as DocJson;

  it('collects passage links, passage wiki links and embedded Bible passages once each', () => {
    expect(noteRanges(doc)).toEqual([r(JOHN_1_1), r(JOHN_3_16), r(43_020_028), r(50_002_006, 50_002_011)]);
  });
  it('copes with empty documents', () => {
    expect(noteRanges(null)).toEqual([]);
    expect(noteRanges({ type: 'doc' } as unknown as DocJson)).toEqual([]);
  });
});

describe('textRanges', () => {
  it('reads references in German, English and Polish texts', () => {
    expect(textRanges('Vgl. Joh 1,1 und Röm 9,5', 'de')).toEqual([r(JOHN_1_1), r(45_009_005)]);
    expect(textRanges('See John 1:1 and Rom 9:5.', 'en')).toEqual([r(JOHN_1_1), r(45_009_005)]);
    expect(textRanges('J 1,1; Rz 9,5', 'pl')).toEqual([r(JOHN_1_1), r(45_009_005)]);
    expect(textRanges('no passage here', 'en')).toEqual([]);
    expect(textRanges('', 'de')).toEqual([]);
  });
});

describe('studyRanges and sermonRanges', () => {
  it('takes the study passage and passages named in questions, answers, intro and quote notes', () => {
    const study = {
      type: 'study',
      passage: r(43_001_001, 43_001_018),
      version: 'KJV',
      lang: 'en',
      intro: 'Compare Col 1:15.',
      sections: [{ kind: 'own', title: 'Own', questions: [{ id: 'q1', text: 'What does John 20:28 add?', answer: 'see Heb 1:8', anchor: null, label: '' }] }],
      quotes: [{ anchor: { type: 'work', workSlug: 'w', lang: 'en', blockId: 1, charStart: 0, charEnd: 1 }, label: 'x', note: 'Rom 9:5' }],
      noteLines: 0,
    } as unknown as StudyDoc;
    expect(studyRanges(study)).toEqual([r(43_001_001, 43_001_018), r(51_001_015), r(43_020_028), r(58_001_008), r(45_009_005)]);
  });
  it('takes the sermon text, the chips of every item and passages in item texts', () => {
    const base = newSermon(r(JOHN_1_1), 'KJV', 'de', () => 'i0');
    const sermon: SermonDoc = {
      ...base,
      items: [
        { id: 'a', kind: 'point', level: 0, text: 'Thomas: Joh 20,28', refs: [] },
        { id: 'b', kind: 'passage', level: 1, text: '', refs: [r(JOHN_3_16), r(JOHN_1_1)] },
      ],
    };
    expect(sermonRanges(sermon)).toEqual([r(JOHN_1_1), r(43_020_028), r(JOHN_3_16)]);
    expect(sermonRanges({ ...sermon, passage: null, items: [] })).toEqual([]);
  });
});

describe('chipDossiers', () => {
  it('finds the dossiers of a passage in the interface language (titles only)', () => {
    expect(chipDossiers(r(JOHN_1_1), 'en').map((d) => d.title)).toEqual(['Was the Word the one God?']);
    expect(chipDossiers(r(JOHN_1_1), 'de')[0]?.title).toBe('War das Wort der eine Gott?');
    expect(chipDossiers(r(JOHN_1_1), 'pl')[0]?.title).toBe('Czy Słowo było jedynym Bogiem?');
    expect(chipDossiers(r(JOHN_3_16), 'en')).toEqual([]);
    expect(chipDossiers(r(0), 'en')).toEqual([]);
  });
  it('gives at most three badges per chip', () => {
    expect(chipDossiers(r(43_001_000, 43_001_999), 'en').length).toBe(BADGES_PER_CHIP);
    expect(chipDossiers(r(40_001_001, 66_022_021), 'en').length).toBe(BADGES_PER_CHIP);
  });
});

describe('checkSummary', () => {
  it('counts disputed of checked passages', () => {
    expect(checkSummary({ checked: 12, disputed: 3, entries: [{}, {}, {}] as never })).toEqual({ disputed: 3, checked: 12 });
    expect(checkSummary({ checked: 0, disputed: 0, entries: [] })).toEqual({ disputed: 0, checked: 0 });
  });
});
