/**
 * Logic of the module catalogue tab (no React): search and filters, language names, and which
 * installed modules came from the catalogue (their source name is `<host> · <key>`, set by Rust).
 */
import type { CatalogEntry, CatalogSource } from '../../ipc/catalog';
import type { ModuleInfo, ModuleKind } from '../../ipc/modules';

export interface CatalogFilter {
  query: string;
  /** Language code or '' for all. */
  lang: string;
  kind: '' | ModuleKind;
  /** Licence family (`Public Domain`, `CC BY-SA` …) or '' for all. */
  license: string;
}

export const EMPTY_FILTER: CatalogFilter = { query: '', lang: '', kind: '', license: '' };

/** Kinds the catalogue tab offers to filter by. */
export const CATALOG_KINDS: readonly ModuleKind[] = ['bible', 'commentary', 'dictionary', 'book'];

export const SOURCE_HOSTS: Record<CatalogSource, string> = { crosswire: 'crosswire.org', ebible: 'ebible.org' };
export const SOURCE_NAMES: Record<CatalogSource, string> = { crosswire: 'CrossWire Bible Society', ebible: 'eBible.org' };
export const SOURCE_HOMEPAGES: Record<CatalogSource, string> = {
  crosswire: 'https://www.crosswire.org/sword/modules/',
  ebible: 'https://ebible.org/download.php',
};

/** `CC BY-SA 4.0` → `CC BY-SA`; other names stay. */
export function licenseFamily(license: string): string {
  return license.replace(/\s+\d+(\.\d+)*$/, '');
}

/** Lower case without diacritics (search). */
export function fold(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

export function matches(e: CatalogEntry, f: CatalogFilter): boolean {
  if (f.lang && e.lang !== f.lang) return false;
  if (f.kind && e.kind !== f.kind) return false;
  if (f.license && licenseFamily(e.license) !== f.license) return false;
  const words = fold(f.query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = fold([e.title, e.short, e.key, e.description, e.langName, e.lang].join(' '));
  return words.every((w) => hay.includes(w));
}

/** Matching entries: the UI language first, then by title. */
export function filterEntries(entries: CatalogEntry[], f: CatalogFilter, uiLang: string): CatalogEntry[] {
  return entries
    .filter((e) => matches(e, f))
    .sort((a, b) => Number(b.lang === uiLang) - Number(a.lang === uiLang) || a.title.localeCompare(b.title, uiLang));
}

/** Display name of a language code in the UI language (falls back to the source's name, then the code). */
export function languageName(code: string, uiLang: string, fallback = ''): string {
  if (!code) return fallback || '—';
  try {
    const name = new Intl.DisplayNames([uiLang], { type: 'language' }).of(code);
    if (name && name.toLowerCase() !== code.toLowerCase()) return name;
  } catch {
    /* not a valid tag */
  }
  return fallback || code;
}

export interface LangOption {
  code: string;
  name: string;
  count: number;
}

/** Languages of the entries with counts, by name. */
export function languageOptions(entries: CatalogEntry[], uiLang: string): LangOption[] {
  const by = new Map<string, LangOption>();
  for (const e of entries) {
    const o = by.get(e.lang);
    if (o) o.count += 1;
    else by.set(e.lang, { code: e.lang, name: languageName(e.lang, uiLang, e.langName), count: 1 });
  }
  return [...by.values()].sort((a, b) => a.name.localeCompare(b.name, uiLang));
}

/** Licence families present, most frequent first. */
export function licenseOptions(entries: CatalogEntry[]): string[] {
  const n = new Map<string, number>();
  for (const e of entries) n.set(licenseFamily(e.license), (n.get(licenseFamily(e.license)) ?? 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([l]) => l);
}

/** Catalogue origin of an installed module, or null for a manual import. */
export function catalogOrigin(sourceName: string): { source: CatalogSource; key: string } | null {
  for (const [source, host] of Object.entries(SOURCE_HOSTS) as [CatalogSource, string][]) {
    const prefix = `${host} · `;
    if (sourceName.startsWith(prefix) && sourceName.length > prefix.length) return { source, key: sourceName.slice(prefix.length) };
  }
  return null;
}

/** Catalogue ids of installed modules → their module id. */
export function installedIds(mods: ModuleInfo[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const m of mods) {
    const o = catalogOrigin(m.sourceName);
    if (o) out.set(`${o.source}:${o.key}`, m.id);
  }
  return out;
}

/** Download progress in per cent (null when the server named no size). */
export function percent(received: number, total: number | null): number | null {
  if (!total || total <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((received / total) * 100)));
}

/** Longest description in the list (`MAX_DESCRIPTION` in src-tauri/src/modules/catalog/sources.rs). */
const DESCRIPTION_LIMIT = 600;

/** A description as shown: one that was cut in the list ends with its last whole word and an ellipsis. */
export function shownDescription(text: string): string {
  return text.length < DESCRIPTION_LIMIT ? text : `${text.replace(/\s+\S*$/, '')} …`;
}
