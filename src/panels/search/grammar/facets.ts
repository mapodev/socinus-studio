/**
 * Values of the grammar search's dimensions per testament (`grammar_facets`), loaded once per
 * testament and shared by the Grammar tab and the reader's grammar filters (text form parsing).
 */
import { useEffect, useState } from 'react';
import { grammarApi, type GrammarFacets, type GrammarTestament } from '../../../ipc/grammar';
import { DIMS, type Vocabulary } from './model';

const facetCache = new Map<GrammarTestament, Promise<GrammarFacets>>();

export function loadFacets(t: GrammarTestament): Promise<GrammarFacets> {
  let p = facetCache.get(t);
  if (!p) {
    p = grammarApi.facets(t);
    p.catch(() => facetCache.delete(t));
    facetCache.set(t, p);
  }
  return p;
}

export function useFacets(t: GrammarTestament): GrammarFacets | null {
  const [f, setF] = useState<{ t: GrammarTestament; f: GrammarFacets } | null>(null);
  useEffect(() => {
    let alive = true;
    loadFacets(t)
      .then((x) => alive && setF({ t, f: x }))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [t]);
  return f?.t === t ? f.f : null;
}

/** Values per dimension over all parts of speech (for the text form). */
export function vocabOf(f: GrammarFacets | null): Vocabulary {
  const all = f?.byPos['*'] ?? {};
  const out: Vocabulary = {};
  for (const d of DIMS) {
    const v = all[d];
    if (v) out[d] = v.map(([x]) => x);
  }
  return out;
}
