/**
 * Per-panel wiring of find on page and instant details (feature 08): every text panel marks its text
 * area for the shared find host (or has its own bar), every virtualized list inside a find area
 * hands its model to the bar, and the elements that name a passage, word, author, work, book or
 * dossier carry the details-card attributes. Read from the sources, so a panel that drops its
 * wiring fails here before the release flow (scripts/release/flows/findinstant.mjs) would.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = (p: string) => readFileSync(join(__dirname, '..', '..', p), 'utf8');

/** Panel id → file whose text area carries `FIND_ROOT` (or `findRoot` on its list). */
const FIND_PANELS: Record<string, string> = {
  notes: 'panels/notes/NoteEditor.tsx',
  study: 'panels/study/StudyPanel.tsx',
  sermon: 'panels/sermon/SermonPanel.tsx',
  dossier: 'panels/dossier/DossierPanel.tsx',
  drill: 'panels/drill/DrillPanel.tsx',
  rebuttal: 'panels/rebuttal/RebuttalPanel.tsx',
  entity: 'panels/entity/EntityPanel.tsx',
  answer: 'panels/answer/AnswerPanel.tsx',
  echoes: 'panels/echoes/EchoesPanel.tsx',
  preachinglog: 'panels/preachinglog/PreachingLogPanel.tsx',
  crossrefs: 'panels/crossrefs/CrossrefsPanel.tsx',
  collections: 'panels/collections/CollectionsPanel.tsx',
  library: 'panels/library/LibraryPanel.tsx',
  guide: 'panels/guide/GuidePanel.tsx',
  commentary: 'panels/modules/CommentaryPanel.tsx',
  book: 'panels/modules/BookPanel.tsx',
  explore: 'panels/explore/ExplorePanel.tsx',
  compare: 'panels/compare/ComparePanel.tsx',
  persons: 'panels/persons/PersonsPanel.tsx',
  topics: 'panels/topics/TopicsPanel.tsx',
  timeline: 'panels/timeline/TimelinePanel.tsx',
  memory: 'panels/memory/MemoryPanel.tsx',
  plans: 'panels/plans/PlansPanel.tsx',
  bookmarks: 'panels/bookmarks/BookmarksPanel.tsx',
  constructions: 'panels/textcrit/ConstructionPanel.tsx',
  refaudit: 'panels/refaudit/RefAuditPanel.tsx',
  wordlist: 'panels/wordlist/WordListPanel.tsx',
  instant: 'panels/instant/InstantPanel.tsx',
  prayer: 'panels/prayer/PrayerPanel.tsx',
  quotes: 'panels/quotes/QuotesPanel.tsx',
  topical: 'panels/topical/TopicalPanel.tsx',
  synopsis: 'panels/synopsis/SynopsisPanel.tsx',
  history: 'panels/history/HistoryPanel.tsx',
  highlights: 'panels/highlights/HighlightsPanel.tsx',
};

/** Panels with their own bar (`useFindBar`). */
const OWN_BAR = { reader: 'panels/reader/ReaderPanel.tsx', work: 'panels/work/WorkPanel.tsx' };

/** Virtualized lists inside find areas: they search their model (`findText` / `useFindItems`). */
const MODEL_LISTS = [
  'panels/collections/CollectionsPanel.tsx',
  'panels/library/LibraryPanel.tsx',
  'panels/bookmarks/BookmarksPanel.tsx',
  'panels/plans/PlansPanel.tsx',
  'panels/highlights/HighlightsPanel.tsx',
  'panels/history/HistoryPanel.tsx',
  'panels/wordstudy/Concordance.tsx',
];

/** Instant details: file → attributes it must use (passage, word, entity, dossier cards). */
const INSTANT: [string, RegExp, string][] = [
  ['panels/reader/InterlinearView.tsx', /wordAttrs\(e\.testament, e\.strong\)/, 'Greek/Hebrew words of the interlinear'],
  ['panels/crossrefs/CrossrefsPanel.tsx', /refAttrs\(r\.targetFrom, r\.targetTo, group\)/, 'cross references'],
  ['panels/dossier/parts.tsx', /wordAttrs\(k\.testament, k\.strong\)/, 'dossier key terms'],
  ['panels/dossier/DossierPanel.tsx', /instantAttrs\('dossier', r\.id\)/, 'related dossiers'],
  ['panels/dossier/DossierPanel.tsx', /refAttrs\(c\.canonFrom, c\.canonTo\)/, 'dossier passages'],
  ['panels/entity/EntityPanel.tsx', /instantAttrs\('author'/, 'entity authors'],
  ['panels/entity/EntityPanel.tsx', /instantAttrs\('work'/, 'entity works'],
  ['panels/entity/EntityPanel.tsx', /instantAttrs\('book'/, 'entity books'],
  ['panels/entity/EntityPanel.tsx', /instantAttrs\('word'/, 'entity words'],
  ['panels/guide/GuidePanel.tsx', /instantAttrs\('author'/, 'guide authors'],
  ['panels/library/LibraryPanel.tsx', /instantAttrs\('work', w\.id\)/, 'library works'],
  ['panels/library/LibraryPanel.tsx', /instantAttrs\('author', g\.author\)/, 'library authors'],
  ['panels/explore/ExplorePanel.tsx', /instantAttrs\('book'/, 'explore books'],
  ['panels/answer/AnswerPanel.tsx', /refAttrs\(v\.canonId\)/, 'answer verses'],
  ['panels/echoes/EchoesPanel.tsx', /refAttrs\(r\.canonFrom, r\.canonTo\)/, 'shared references of echoes'],
  ['panels/collections/CollectionsPanel.tsx', /refAttrs\(item\.anchor\.canonFrom, item\.anchor\.canonTo\)/, 'verse lists'],
  ['panels/work/RefIndex.tsx', /refAttrs\(e\.canonFrom, e\.canonTo\)/, 'work reference index'],
  ['panels/work/WorkText.tsx', /refAttrs\(/, 'work-reader Bible references'],
];

describe('find on page: panel wiring', () => {
  it.each(Object.entries(FIND_PANELS))('%s marks its text area for the shared find bar', (_id, file) => {
    expect(src(file)).toMatch(/\{\.\.\.FIND_ROOT\}|\bfindRoot\b/);
  });

  it.each(Object.entries(OWN_BAR))('%s keeps its own find bar', (_id, file) => {
    expect(src(file)).toMatch(/useFindBar\(props\.api\.id/);
  });

  it.each(MODEL_LISTS)('%s searches its virtualized rows in the model', (file) => {
    expect(src(file)).toMatch(/findText=\{|useFindItems\(/);
  });

  it('every dock panel gets the shared host', () => {
    expect(src('app/log/PanelBoundary.tsx')).toMatch(/<PanelFindHost panelId=\{panelId\} \/>/);
  });
});

describe('instant details: panel wiring', () => {
  it.each(INSTANT)('%s: %s (%s)', (file, re) => {
    expect(src(file)).toMatch(re);
  });

  it('note wiki links to passages show the passage card', async () => {
    const { TARGET_SELECTOR } = await import('../instantTargets');
    expect(TARGET_SELECTOR).toContain('a[data-wiki-target="ref"][data-wiki-from]');
    expect(src('panels/notes/wikiLink.ts')).toMatch(/'data-wiki-from'/);
  });
});
