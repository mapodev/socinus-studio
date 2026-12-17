/**
 * Words of a sermon's read-aloud passages in its edition (numbers only, `sermon_passage_words`),
 * asked again when the passages or the edition change. Input of the speaking-time estimate and the
 * run sheet's durations.
 */
import { useEffect, useMemo, useState } from 'react';
import { inTauri, sermonApi } from '../../ipc/api';
import { rangeKey, readAloudRanges } from './timing';
import type { SermonDoc } from './model';

export function usePassageWords(doc: SermonDoc | null): ReadonlyMap<string, number | null> {
  const [words, setWords] = useState<ReadonlyMap<string, number | null>>(new Map());
  const aloud = useMemo(() => (doc ? readAloudRanges(doc) : []), [doc]);
  const aloudKey = `${doc?.version ?? ''}|${aloud.map(rangeKey).join(',')}`;
  useEffect(() => {
    const [version, list] = aloudKey.split('|') as [string, string];
    if (!version || !list || !inTauri()) {
      setWords(new Map());
      return;
    }
    let alive = true;
    const keys = list.split(',');
    const spans = keys.map((k) => k.split('-').map(Number) as [number, number]);
    sermonApi
      .passageWords(version, spans)
      .then((counts) => alive && setWords(new Map(keys.map((k, i) => [k, counts[i] ?? null]))))
      .catch(() => alive && setWords(new Map()));
    return () => {
      alive = false;
    };
  }, [aloudKey]);
  return words;
}
