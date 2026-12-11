/**
 * What "Continue" on the start page shows: passages read (user history in `user.db`, recorded
 * here from link group A), works opened (local list) and recently edited notes.
 */
import { api, inTauri, userApi } from '../ipc/api';
import { passageAnchor } from './userData';
import { useLinks, useSettings } from './store';
import { sendPlace } from './sync/place';

const WORKS_KEY = 'sozzini.recent.works';
const WORKS_MAX = 12;

export interface RecentWork {
  workId: number;
  blockId: number | null;
  at: number;
}

export function loadRecentWorks(): RecentWork[] {
  try {
    const v = JSON.parse(localStorage.getItem(WORKS_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((w): w is RecentWork => typeof w === 'object' && w !== null && typeof (w as RecentWork).workId === 'number') : [];
  } catch {
    return [];
  }
}

export function recordWork(workId: number, blockId: number | null): void {
  try {
    const next = [{ workId, blockId, at: Date.now() }, ...loadRecentWorks().filter((w) => w.workId !== workId)].slice(0, WORKS_MAX);
    localStorage.setItem(WORKS_KEY, JSON.stringify(next));
  } catch {
    // A convenience list only.
  }
  // A work opened at a block is also a visited place (Bookmarks ▸ Recently visited); the anchor
  // names the block only (first character), never text.
  if (blockId == null || !inTauri()) return;
  void api
    .listWorks()
    .then((works) => {
      const w = works.find((x) => x.id === workId);
      if (!w) return;
      const anchor = { type: 'work' as const, workSlug: w.slug, lang: w.lang, blockId, charStart: 0, charEnd: 1 };
      // also this device's reading place for the other devices (sync spec §7.6)
      sendPlace(anchor);
      return userApi.addHistory(anchor);
    })
    .catch(() => undefined);
}

/**
 * Records every chapter shown in link group A in the user history (after the passage has stayed
 * for a moment, so leafing through does not flood the list). Returns the unsubscribe function.
 */
export function startHistoryRecorder(delayMs = 1500): () => void {
  if (!inTauri()) return () => undefined;
  let timer: number | undefined;
  const record = () => {
    const p = useLinks.getState().passage.A;
    const anchor = passageAnchor({ book: p.book, chapter: p.chapter }, useSettings.getState().defaultVersion);
    void userApi.addHistory(anchor).catch(() => undefined);
  };
  timer = window.setTimeout(record, delayMs);
  const unsub = useLinks.subscribe((s, prev) => {
    const a = s.passage.A;
    const b = prev.passage.A;
    if (a.book === b.book && a.chapter === b.chapter) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(record, delayMs);
  });
  return () => {
    window.clearTimeout(timer);
    unsub();
  };
}
