/** Pure helpers of the start page (tested in home.test.ts). */
import { formatReference, type DisplayLang } from '../../core/bibleref';
import type { HistoryEntry, NoteDocumentSummary, WorkInfo } from '../../ipc/api';
import type { Passage } from '../../app/store';
import type { RecentWork } from '../../app/recent';
import { anchorPassage } from '../../app/userData';

/** Greeting for the local hour: morning 5–11, day 11–17, evening 17–22, night otherwise. */
export function greetingKey(hour: number): string {
  if (hour >= 5 && hour < 11) return 'home.greeting.morning';
  if (hour >= 11 && hour < 17) return 'home.greeting.day';
  if (hour >= 17 && hour < 22) return 'home.greeting.evening';
  return 'home.greeting.night';
}

/** Local calendar date "YYYY-MM-DD" (the day of the Today card follows the user's clock). */
export function localDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Text key of an item's kind: Bible studies and sermons are named as such, not as notes. */
export function continueKindKey(it: Pick<ContinueItem, 'kind' | 'documentKind'>): string {
  if (it.kind === 'note' && it.documentKind === 'study') return 'panel.study';
  if (it.kind === 'note' && it.documentKind === 'sermon') return 'panel.sermon';
  return `home.kind.${it.kind}`;
}

export interface ContinueItem {
  key: string;
  kind: 'passage' | 'work' | 'note';
  title: string;
  subtitle?: string;
  at: number;
  passage?: Passage;
  workId?: number;
  blockId?: number | null;
  documentId?: number;
  /** Kind of the note document (opens the note, study or sermon editor). */
  documentKind?: NoteDocumentSummary['kind'];
}

/**
 * "Continue" list: the latest passages (one per chapter), works and notes, newest first, with
 * at least one of each kind when available so one busy kind cannot hide the others.
 */
export function continueItems(
  src: { history: HistoryEntry[]; docs: NoteDocumentSummary[]; works: WorkInfo[]; recentWorks: RecentWork[]; lang: DisplayLang },
  limit: number,
): ContinueItem[] {
  const passages: ContinueItem[] = [];
  const seen = new Set<string>();
  for (const h of [...src.history].sort((a, b) => b.visitedAt - a.visitedAt)) {
    if (h.anchor.type !== 'bible') continue;
    const p = anchorPassage(h.anchor);
    const key = `p-${p.book}-${p.chapter}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const chapterFrom = p.book * 1_000_000 + p.chapter * 1000;
    passages.push({
      key,
      kind: 'passage',
      title: formatReference(chapterFrom, chapterFrom + 999, src.lang, 'long'),
      subtitle: h.anchor.version ?? undefined,
      at: h.visitedAt,
      passage: { book: p.book, chapter: p.chapter },
    });
  }
  const byId = new Map(src.works.map((w) => [w.id, w]));
  const works: ContinueItem[] = src.recentWorks
    .filter((r) => byId.has(r.workId))
    .map((r) => {
      const w = byId.get(r.workId)!;
      return { key: `w-${w.id}`, kind: 'work' as const, title: w.title, subtitle: w.author ?? undefined, at: r.at, workId: w.id, blockId: r.blockId };
    });
  const notes: ContinueItem[] = [...src.docs]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((d) => ({ key: `n-${d.id}`, kind: 'note' as const, title: d.title, at: d.updatedAt, documentId: d.id, documentKind: d.kind }));

  const firsts = [passages[0], works[0], notes[0]].filter((x): x is ContinueItem => x !== undefined);
  const rest = [...passages.slice(1), ...works.slice(1), ...notes.slice(1)].sort((a, b) => b.at - a.at);
  const chosen = [...firsts, ...rest.slice(0, Math.max(0, limit - firsts.length))];
  return chosen.sort((a, b) => b.at - a.at).slice(0, limit);
}

/** "5 minutes ago", "yesterday" … in the interface language. */
export function relativeTime(ms: number, lang: string): string {
  const diff = (ms - Date.now()) / 1000;
  const rtf = new Intl.RelativeTimeFormat(lang, { numeric: 'auto' });
  const abs = Math.abs(diff);
  if (abs < 60) return rtf.format(0, 'minute');
  if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
  return rtf.format(Math.round(diff / 86400), 'day');
}
