/**
 * Search hits and typed references in another edition (F11): "Also show hits in: BW" renders each
 * hit's verse in the chosen edition below the searched one, with "Open in BW"; a typed reference
 * ("Jana 1,1", "Joh 3,16") gets a passage card with its verses in the searched and the chosen
 * edition. The chosen edition is the remembered "show in" edition of the reader (`targetEdition`).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import type { VersionInfo } from '../../ipc/api';
import { cachedVerses, ensureNativeBookNames } from '../../ipc/lookup';
import type { MappedVerse } from '../../ipc/reader';
import { versionLabel, versionOption } from '../../ipc/modules';
import { formatReference } from '../../core/bibleref';
import { parseReferenceHits, type QueryHit } from '../../core/bibleref/query';
import { useT, type UiLang } from '../../app/i18n';
import { useSettings, type LinkGroup } from '../../app/store';
import { VersionOptions } from '../../app/VersionOptions';
import { openInReader, rememberTarget } from '../reader/showIn';
import '../reader/lookupTexts';

/** Verses per call of `lookup_verses` (`MAX_SPANS`/`MAX_VERSES` in `commands/lookup.rs`). */
export const LOOKUP_CHUNK = 60;

/** The chosen edition, if it is installed and not the searched one. */
export function useHitsTarget(version: string, versions: readonly VersionInfo[]): VersionInfo | null {
  const target = useSettings((s) => s.targetEdition);
  return (target !== version && versions.find((v) => v.code === target)) || null;
}

/** Canon ids not yet loaded, in chunks of at most `LOOKUP_CHUNK`. */
export function missingChunks(ids: readonly number[], loaded: { has(id: number): boolean }): number[][] {
  const missing = [...new Set(ids)].filter((id) => !loaded.has(id));
  const out: number[][] = [];
  for (let i = 0; i < missing.length; i += LOOKUP_CHUNK) out.push(missing.slice(i, i + LOOKUP_CHUNK));
  return out;
}

/**
 * Text of each hit's verse in `target` (null: the edition lacks it); loads what is missing. Loads
 * go through `cachedVerses`; verses already on their way are not asked for again when the ids
 * change meanwhile (a scrolled list), and a load that arrives after such a change is still kept.
 */
export function useVersesIn(target: string | null, canonIds: readonly number[]): ReadonlyMap<number, string | null> {
  const [loaded, setLoaded] = useState<{ target: string | null; map: Map<number, string | null> }>({ target, map: new Map() });
  const map = loaded.target === target ? loaded.map : new Map<number, string | null>();
  const pending = useRef<{ target: string | null; ids: Set<number> }>({ target, ids: new Set() });
  useEffect(() => {
    if (!target) return;
    if (pending.current.target !== target) pending.current = { target, ids: new Set() };
    const inFlight = pending.current.ids;
    const skip = { has: (id: number) => map.has(id) || inFlight.has(id) };
    for (const chunk of missingChunks(canonIds, skip)) {
      for (const id of chunk) inFlight.add(id);
      cachedVerses(target, chunk.map((id) => [id, id] as [number, number]))
        .then((verses) => {
          setLoaded((old) => {
            // A load for an edition no longer chosen is dropped; the first load for the chosen one
            // starts its map.
            if (old.target !== target && pending.current.target !== target) return old;
            const next = new Map(old.target === target ? old.map : []);
            for (const id of chunk) next.set(id, verses.find((v) => v.canonIds.includes(id))?.text ?? null);
            return { target, map: next };
          });
        })
        .catch(() => undefined)
        .finally(() => {
          for (const id of chunk) inFlight.delete(id);
        });
    }
    // `map` is derived from `loaded`; re-running on it would refetch chunks in flight.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, canonIds]);
  return map;
}

/** "Also show hits in" selector of the search filters. */
export function HitsInSelect({ version, versions }: { version: string; versions: readonly VersionInfo[] }) {
  const t = useT();
  const target = useHitsTarget(version, versions);
  const shown = `${t('lookup.hitsIn')}: ${target ? versionOption(target, t('modules.badge')) : t('lookup.hitsInNone')}`;
  return (
    <select aria-label={t('lookup.hitsIn')} title={shown} value={target?.code ?? ''} onChange={(e) => rememberTarget(e.target.value)}>
      <option value="">{`${t('lookup.hitsIn')}: ${t('lookup.hitsInNone')}`}</option>
      <VersionOptions versions={versions.filter((v) => v.code !== version)} label={(v) => `${t('lookup.hitsIn')}: ${versionOption(v, t('modules.badge'))}`} />
    </select>
  );
}

/** "Open in BW" beside a hit. */
export function OpenInButton({ edition, passage, group }: { edition: VersionInfo; passage: { book: number; chapter: number; verse: number }; group: LinkGroup | null }) {
  const t = useT();
  return (
    <button
      type="button"
      className="search-open-in"
      title={t('lookup.openInTitle', { title: edition.title })}
      aria-label={t('lookup.openIn', { edition: versionLabel(edition) })}
      onClick={() => openInReader(edition.code, { book: passage.book, chapter: passage.chapter, verse: passage.verse }, group)}
    >
      <ExternalLink size={12} aria-hidden />
      {versionLabel(edition)}
    </button>
  );
}

/** The typed reference, if the input is one ("Jana 1,1"; needs a number). */
export function useTypedReference(input: string, uiLang: UiLang): QueryHit | null {
  useEffect(() => {
    void ensureNativeBookNames();
  }, []);
  return useMemo(() => (/\p{L}/u.test(input) && /\d/.test(input) ? (parseReferenceHits(input, uiLang)[0] ?? null) : null), [input, uiLang]);
}

/** Passage card of a typed reference: its verses in the searched and the chosen edition. */
export function ReferenceCard({ hit, version, versions, group }: { hit: QueryHit; version: string; versions: readonly VersionInfo[]; group: LinkGroup | null }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const target = useHitsTarget(version, versions);
  const searched = versions.find((v) => v.code === version) ?? null;
  const spans = useMemo(() => hit.spans.map((s) => [s.from, s.to] as [number, number]), [hit]);
  const [rows, setRows] = useState<Record<string, MappedVerse[] | null>>({});
  const codes = useMemo(() => [version, ...(target ? [target.code] : [])], [version, target]);
  useEffect(() => {
    let alive = true;
    setRows({});
    for (const code of codes) {
      cachedVerses(code, spans)
        .then((v) => alive && setRows((r) => ({ ...r, [code]: v })))
        .catch(() => alive && setRows((r) => ({ ...r, [code]: null })));
    }
    return () => {
      alive = false;
    };
  }, [codes, spans]);
  const first = hit.ref;
  const passage = { book: first.book, chapter: first.chapter, verse: first.verseFrom ?? 1 };
  const editions = [searched, target].filter((e): e is VersionInfo => e != null);
  return (
    <section className="search-ref-card" aria-label={t('lookup.passage')}>
      <header>
        <strong>{formatReference(first.canonFrom, first.canonTo, uiLang, 'long')}</strong>
        {editions.map((e) => (
          <OpenInButton key={e.code} edition={e} passage={passage} group={group} />
        ))}
      </header>
      {editions.map((e) => {
        const verses = rows[e.code];
        return (
          <div key={e.code} className="search-ref-edition">
            <span className="search-ref-label">{versionLabel(e)}</span>
            {verses === undefined ? null : verses === null || verses.length === 0 ? (
              <span className="muted">{t('lookup.missing', { edition: versionLabel(e) })}</span>
            ) : (
              <p lang={e.lang}>
                {verses.map((v) => (
                  <span key={`${v.chapter}:${v.verse}`}>
                    <sup>{v.verse}</sup>
                    {v.text}{' '}
                  </span>
                ))}
                {verses.length >= LOOKUP_CHUNK && <span className="muted">{t('lookup.cut', { n: LOOKUP_CHUNK })}</span>}
              </p>
            )}
          </div>
        );
      })}
    </section>
  );
}
