/**
 * Visual filters in one reader: whether the menu applies (Greek NT or Hebrew OT edition in read
 * mode, every interlinear), the source words of the chapter while a filter is on, and the slot of
 * every word as the `data-vf` attribute value for `ChapterView` (`wordVf`) and `InterlinearView`
 * (`srcVf`). With no filter on it returns the chapter unchanged and no callbacks.
 */
import { useEffect, useMemo, useState } from 'react';
import type { Testament } from '../../../ipc/api';
import { inTauri } from '../../../ipc/api';
import { vfApi } from '../../../ipc/visualFilters';
import type { ChapterData, ReaderVerse } from '../../../ipc/reader';
import type { VerseToken } from '../../../core/tokens';
import type { WordLookups } from '../words';
import { basisOf, filterChapter, sourceSlots, type SourceWord } from './align';
import { presetAvailable, type PresetId } from './presets';
import { useVisualFilter } from './store';

export interface VfReaderInput {
  data: ChapterData | null;
  mode: string;
  /** Code and language of the shown edition (`RP2018`/`grc`, `WLC`/`hbo` …). */
  version: string;
  lang: string | undefined;
  book: number;
  lookups: WordLookups;
}

export interface VfReader {
  /** Testament the menu offers presets for; null = no menu in this reader. */
  testament: Testament | null;
  /** The active preset if it applies here. */
  preset: PresetId | null;
  /** The chosen preset when it does not apply to this text (the legend says so). */
  unavailable: PresetId | null;
  /** The chapter to render in read mode (with plain word tokens while a filter is on). */
  data: ChapterData | null;
  wordVf?: (row: ReaderVerse, token: VerseToken) => string | undefined;
  srcVf?: (srcWordId: number | null) => string | undefined;
}

/** Testament of the menu for a reader, or null where filters do not apply. */
export function vfTestament(mode: string, lang: string | undefined, book: number): Testament | null {
  const testament: Testament | null = book >= 1 && book <= 39 ? 'OT' : book >= 40 && book <= 66 ? 'NT' : null;
  if (!testament) return null;
  if (mode === 'interlinear') return testament;
  if (mode !== 'read') return null;
  return (lang === 'grc' && testament === 'NT') || (lang === 'hbo' && testament === 'OT') ? testament : null;
}

function canonRange(data: ChapterData): [number, number] | null {
  const ids = data.verses.flatMap((v) => v.canonIds);
  return ids.length === 0 ? null : [Math.min(...ids), Math.max(...ids)];
}

const RETRY_MS = 1500;

export function useVfReader({ data, mode, version, lang, book, lookups }: VfReaderInput): VfReader {
  const chosen = useVisualFilter();
  const testament = vfTestament(mode, lang, book);
  const preset = chosen && testament && presetAvailable(chosen, testament) ? chosen : null;
  const unavailable = chosen && testament && !preset ? chosen : null;

  // Source words of the chapter (bounded command), loaded only while a filter is on; one retry.
  const range = data && preset ? canonRange(data) : null;
  const rangeKey = range ? `${range[0]}-${range[1]}` : '';
  const [source, setSource] = useState<{ key: string; words: SourceWord[] } | null>(null);
  useEffect(() => {
    if (!range || !inTauri()) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = (attempt: number) => {
      vfApi
        .sourceWords(range[0], range[1])
        .then((r) => {
          if (!live) return;
          // Words past the cap stay uncoloured (they find no partner).
          if (r.truncated) console.warn(`visual filters: source words ${rangeKey} truncated at ${r.words.length}`);
          setSource({ key: rangeKey, words: r.words });
        })
        .catch((e: unknown) => {
          if (!live) return;
          console.warn(`visual filters: source words ${rangeKey} (attempt ${attempt})`, e);
          if (attempt === 1) timer = setTimeout(() => load(2), RETRY_MS);
          else setSource({ key: rangeKey, words: [] });
        });
    };
    load(1);
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `range` is captured by `rangeKey`
  }, [rangeKey]);
  const words = source?.key === rangeKey ? source.words : null;

  return useMemo<VfReader>(() => {
    if (!preset || !testament || !data) return { testament, preset, unavailable, data };
    // Full source words first: they carry the witness letters the NT neighbourhood needs.
    const ids = sourceSlots([...(words ?? []), ...lookups.words.values()], testament, preset);
    const srcVf = (id: number | null) => (id == null ? undefined : ids.get(id)?.toString());
    if (mode !== 'read') return { testament, preset, unavailable, data, srcVf };
    if (!words) return { testament, preset, unavailable, data };
    const f = filterChapter(data, words, testament, preset, basisOf(version));
    const wordVf = (row: ReaderVerse, token: VerseToken) => {
      const slot = f.slots.get(`${row.verse}:${token.index}`) ?? token.srcWordIds.map((id) => ids.get(id)).find((s) => s != null);
      return slot?.toString();
    };
    return { testament, preset, unavailable, data: f.data, wordVf };
  }, [preset, unavailable, testament, data, words, lookups, mode, version]);
}
