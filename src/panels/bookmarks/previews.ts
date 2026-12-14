/**
 * Previews of free Bible text for the bookmark rows on screen (see `useQuotePreviews`): protected
 * editions and work anchors are never asked for, and answers with an error or protected text are
 * not shown.
 */
import { useMemo } from 'react';
import type { ResolvedQuote, VersionInfo } from '../../ipc/api';
import type { BookmarkEntry } from '../../ipc/bookmarks';
import { useQuotePreviews } from '../../app/quotePreviews';
import { previewable } from './nav';

const keeps = (q: ResolvedQuote) => !q.error && !q.protected;

export function useBookmarkPreviews(list: readonly BookmarkEntry[], range: readonly [number, number], defaultVersion: string, versions: readonly VersionInfo[]): Record<number, ResolvedQuote> {
  const resetKey = useMemo(() => versions.map((v) => `${v.code}${v.protected ? '!' : ''}`).join(','), [versions]);
  return useQuotePreviews(list, range, defaultVersion, {
    resetKey,
    wants: (b) => previewable(b.anchor, defaultVersion, versions),
    keeps,
  });
}
