/**
 * Texts of the anchors a study shows, kept while the app runs: adding or removing one anchor
 * resolves only the new ones, so a study with many protected quotes does not charge the read
 * brake again for every quote on every edit. Bible and work text does not change while the app
 * runs; failed lookups (paused reading, missing edition) are not kept and are asked again.
 */
import type { Anchor, ResolvedQuote } from '../../ipc/api';

/** At most this many texts are kept (the oldest used go first). */
export const QUOTE_CACHE_MAX = 500;

const cache = new Map<string, ResolvedQuote>();

export function anchorKey(a: Anchor): string {
  return a.type === 'bible' ? `b${a.version ?? ''}:${a.canonFrom}-${a.canonTo}` : `w${a.workSlug}:${a.lang}:${a.blockId}:${a.charStart}-${a.charEnd}`;
}

function remember(key: string, q: ResolvedQuote) {
  if (q.error) return;
  cache.delete(key);
  cache.set(key, q);
  while (cache.size > QUOTE_CACHE_MAX) cache.delete(cache.keys().next().value!);
}

/** The cached text of `a` (marks it as recently used). */
function cached(key: string): ResolvedQuote | undefined {
  const q = cache.get(key);
  if (q) {
    cache.delete(key);
    cache.set(key, q);
  }
  return q;
}

/**
 * The texts of `anchors` by anchor key: cached ones at once, the others through `resolve` (one
 * call for all missing ones). A failed call leaves the missing ones out.
 */
export async function resolveCached(anchors: Anchor[], resolve: (missing: Anchor[]) => Promise<ResolvedQuote[]>): Promise<Map<string, ResolvedQuote>> {
  const out = new Map<string, ResolvedQuote>();
  const missing: Anchor[] = [];
  for (const a of anchors) {
    const k = anchorKey(a);
    const q = cached(k);
    if (q) out.set(k, q);
    else if (!missing.some((m) => anchorKey(m) === k)) missing.push(a);
  }
  if (missing.length === 0) return out;
  try {
    const got = await resolve(missing);
    missing.forEach((a, i) => {
      const q = got[i];
      if (!q) return;
      const k = anchorKey(a);
      out.set(k, q);
      remember(k, q);
    });
  } catch {
    // shown without the missing texts; asked again on the next change
  }
  return out;
}

/** Tests: forget every text. */
export function clearQuoteCache(): void {
  cache.clear();
}
