/**
 * Shared pieces of the study views: Bible text per column (through `lookupApi.verses`, which
 * charges the read guard for protected editions), verse rendering with word marks, reference links
 * that open the reader, the attribution line.
 */
import { useEffect, useMemo, useState } from 'react';
import { api, inTauri, type VersionInfo } from '../../ipc/api';
import { lookupApi } from '../../ipc/lookup';
import type { MappedVerse } from '../../ipc/reader';
import { useLinks, useSettings, type LinkGroup } from '../../app/store';
import { useT } from '../../app/i18n';
import { chapterVerse } from '../../core/bibleref';
import { errorTextNow } from '../../app/userData';
import { openPanel } from '../../app/workspaceApi';
import { refAttrs } from '../../app/RefHoverCard';
import { hebrewDisplay } from '../../core/originalText';
import { readingLabel } from '../plans/plans';
import { passageOf } from '../work/refs';
import { stem, tokenize, type Token } from './model';
import './texts';

/** Verses per column at most (four calls of the 60-verse lookup). */
export const MAX_COLUMN_VERSES = 240;
const PAGE = 60;

export interface ColumnSpec {
  key: string;
  version: string;
  ranges: [number, number][];
}

export interface ColumnText {
  verses: MappedVerse[];
  cut: boolean;
  error: string | null;
}

/** Verses of `ranges` in `version`, paged through the 60-verse lookup, at most `max`. */
export async function loadColumn(version: string, ranges: readonly [number, number][], max = MAX_COLUMN_VERSES): Promise<ColumnText> {
  const verses: MappedVerse[] = [];
  let spans = ranges.map(([a, b]) => [a, b] as [number, number]);
  while (spans.length > 0 && verses.length < max) {
    const page = await lookupApi.verses(version, spans);
    verses.push(...page);
    if (page.length < PAGE) return { verses, cut: false, error: null };
    // Continue after the last canon position delivered.
    const last = Math.max(...(page[page.length - 1]!.canonIds.length ? page[page.length - 1]!.canonIds : [0]));
    spans = spans.filter(([, b]) => b > last).map(([a, b]) => [Math.max(a, last + 1), b] as [number, number]);
  }
  return { verses: verses.slice(0, max), cut: spans.length > 0, error: null };
}

/** Loads every column (re-runs when the specs change). */
export function useColumns(specs: readonly ColumnSpec[]): Record<string, ColumnText | undefined> {
  const [out, setOut] = useState<Record<string, ColumnText | undefined>>({});
  const sig = JSON.stringify(specs);
  useEffect(() => {
    if (!inTauri()) return;
    let live = true;
    setOut({});
    for (const s of specs) {
      loadColumn(s.version, s.ranges)
        .then((c) => live && setOut((o) => ({ ...o, [s.key]: c })))
        .catch((e: unknown) => live && setOut((o) => ({ ...o, [s.key]: { verses: [], cut: false, error: errorTextNow(e) } })));
    }
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `sig` stands for `specs` (callers pass a new array each render)
  }, [sig]);
  return out;
}

/** The installed editions (empty outside Tauri). */
export function useVersions(): VersionInfo[] {
  const [versions, setVersions] = useState<VersionInfo[]>([]);
  useEffect(() => {
    if (!inTauri()) return;
    api
      .listVersions()
      .then(setVersions)
      .catch(() => setVersions([]));
  }, []);
  return versions;
}

/** The first installed edition of `candidates`. */
export function firstInstalled(versions: readonly VersionInfo[], candidates: readonly string[]): string | null {
  return candidates.find((c) => versions.some((v) => v.code === c)) ?? null;
}

/** Shows a passage in the reader of `group` (group A and a reader without one). */
export function openPassage(from: number, to: number, group: LinkGroup | null): void {
  useLinks.getState().setPassage(group ?? 'A', passageOf(from, to));
  if (!group) openPanel('reader', {}, { reuse: true });
}

export function RefLink({ from, to, group, className }: { from: number; to: number; group: LinkGroup | null; className?: string }) {
  const lang = useSettings((s) => s.uiLang);
  return (
    <button type="button" className={className ?? 'ov-ref'} {...refAttrs(from, to, group)} onClick={() => openPassage(from, to, group)}>
      {readingLabel([from, to], lang)}
    </button>
  );
}

/** Tokens of every verse of a column (for the word marks). */
export function columnTokens(c: ColumnText | undefined): Token[][] {
  return (c?.verses ?? []).map((v) => tokenize(v.text));
}

/** The verses of one column; words whose stem is in `marked` are highlighted. */
export function ColumnVerses({
  column,
  tokens,
  marked,
  lang,
  emphasis,
}: {
  column: ColumnText | undefined;
  tokens: Token[][];
  marked: Set<string> | null;
  lang: string;
  /** Canon positions shown emphasised (curated notes). */
  emphasis?: readonly number[];
}) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const accents = useSettings((s) => s.hebrewAccents);
  const vowels = useSettings((s) => s.hebrewVowels);
  const hebrew = lang === 'hbo' || lang === 'he';
  if (!column) return <p className="muted ov-message">{t('ov.loading')}</p>;
  if (column.error) return <p className="muted ov-message">{column.error}</p>;
  if (column.verses.length === 0) return <p className="muted ov-message">{t('ov.noText')}</p>;
  return (
    <div className="ov-verses" lang={lang} dir={hebrew ? 'rtl' : undefined}>
      {column.verses.map((v, i) => {
        const em = emphasis?.some((c) => v.canonIds.includes(c));
        return (
          <p key={`${v.book}.${v.chapter}.${v.verse}`} className={`ov-verse${em ? ' emphasis' : ''}`}>
            <sup className="ov-vnum">{chapterVerse(v.chapter, v.verse, uiLang)}</sup>{' '}
            {(tokens[i] ?? []).map((tok, j) => {
              const text = hebrew ? hebrewDisplay(tok.text, { accents, vowels }) : tok.text;
              return marked && tok.key && marked.has(stem(tok.key)) ? (
                <mark key={j} className="ov-diff">
                  {text}
                </mark>
              ) : (
                <span key={j}>{text}</span>
              );
            })}
          </p>
        );
      })}
      {column.cut && <p className="muted small">{t('ov.cut', { n: MAX_COLUMN_VERSES })}</p>}
    </div>
  );
}

export function Attribution({ text }: { text: string }) {
  const t = useT();
  return (
    <p className="ov-attribution">
      <strong>{t('ov.source')}: </strong>
      {text}
    </p>
  );
}

export function Missing() {
  const t = useT();
  return <p className="muted ov-message">{t('ov.missing')}</p>;
}

/** Filters a list by a typed text (case- and accent-insensitive). */
export function useFiltered<T>(items: readonly T[], text: string, key: (x: T) => string): T[] {
  return useMemo(() => {
    const q = text.trim().toLowerCase();
    if (!q) return [...items];
    const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    const nq = norm(q);
    return items.filter((x) => norm(key(x)).includes(nq));
  }, [items, text, key]);
}
