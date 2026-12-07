/**
 * `socinusstudio://` links (FEATURES N45): parser and formatter. Pure functions, no I/O.
 *
 * | Link                                         | Opens                                  |
 * |----------------------------------------------|----------------------------------------|
 * | `socinusstudio://ref/John.3.16`              | passage (OSIS; `?v=KJV` for an edition) |
 * | `socinusstudio://ref/Joh 3,16` (also PL)     | passage typed by a person               |
 * | `socinusstudio://word/G26`                   | lexicon entry (G = Greek, H = Hebrew)   |
 * | `socinusstudio://work/<slug>?lang=de#b123`   | work at block 123 (`#s45` = section 45) |
 * | `socinusstudio://dossier/<id>`               | dispute dossier                         |
 * | `socinusstudio://note/<uid>`                 | own note document (stable id)           |
 * | `socinusstudio://search?q=Logos&in=works`    | search (`in` = `bible` or `works`)      |
 *
 * Links carry references only, never text of a work or a protected edition.
 */
import { osisRange, parseOsisRange } from './bibleref';
import { parseReferenceHits, type QueryLang } from './bibleref/query';

export const SCHEME = 'socinusstudio';
/** Longest link accepted (the same bound as in Rust, `deeplink::MAX_URL`). */
export const MAX_LINK = 2048;
const MAX_QUERY = 500;

export type SearchScope = 'bible' | 'works';

export type DeepLink =
  | { kind: 'ref'; from: number; to: number; version?: string }
  | { kind: 'word'; testament: 'OT' | 'NT'; number: number }
  | { kind: 'work'; slug: string; lang?: string; block?: number; section?: number }
  | { kind: 'dossier'; id: string }
  | { kind: 'note'; uid: string }
  | { kind: 'search'; q: string; scope?: SearchScope };

const VERSION_RE = /^[A-Za-z0-9_-]{1,32}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9_.-]{0,199}$/i;
const LANG_RE = /^[a-z]{2,3}$/;
const DOSSIER_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
const UID_RE = /^[a-z0-9-]{8,64}$/;

function decode(s: string): string | null {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return null;
  }
}

/** Whether a text looks like one of our links (before parsing). */
export function isDeepLink(text: string): boolean {
  return text.trim().toLowerCase().startsWith(`${SCHEME}:`);
}

function parseRef(raw: string, lang: QueryLang): { from: number; to: number } | null {
  const osis = parseOsisRange(raw.replace(/\s+/g, ''));
  if (osis) return { from: osis.canonFrom, to: osis.canonTo };
  // Typed references in the interface language first, then the others ("Joh 3,16", "J 3,16").
  const langs: QueryLang[] = [lang, ...(['en', 'de', 'pl'] as const).filter((l) => l !== lang)];
  for (const l of langs) {
    const hit = parseReferenceHits(raw, l)[0];
    if (hit) return { from: hit.ref.canonFrom, to: hit.ref.canonTo };
  }
  return null;
}

function positiveInt(s: string | null | undefined, max = 1e9): number | undefined {
  if (!s || !/^\d{1,10}$/.test(s)) return undefined;
  const n = Number(s);
  return n >= 1 && n <= max ? n : undefined;
}

/**
 * Reads a link; `null` when it is not ours or not valid. `lang` is tried first for references a
 * person typed (`ref/Joh 3,16`).
 */
export function parseDeepLink(input: string, lang: QueryLang = 'en'): DeepLink | null {
  const text = input.trim();
  if (text.length === 0 || text.length > MAX_LINK || !isDeepLink(text)) return null;
  let rest = text.slice(SCHEME.length + 1).replace(/^\/\//, '');
  let fragment = '';
  const hash = rest.indexOf('#');
  if (hash >= 0) {
    fragment = rest.slice(hash + 1);
    rest = rest.slice(0, hash);
  }
  let query = '';
  const qm = rest.indexOf('?');
  if (qm >= 0) {
    query = rest.slice(qm + 1);
    rest = rest.slice(0, qm);
  }
  const params = new URLSearchParams(query);
  const slash = rest.indexOf('/');
  const route = (slash >= 0 ? rest.slice(0, slash) : rest).toLowerCase();
  const path = decode((slash >= 0 ? rest.slice(slash + 1) : '').replace(/\/+$/, ''));
  if (path === null) return null;

  switch (route) {
    case 'ref':
    case 'verse':
    case 'passage': {
      const r = path ? parseRef(path, lang) : null;
      if (!r) return null;
      const version = params.get('v') ?? params.get('version') ?? undefined;
      if (version !== undefined && !VERSION_RE.test(version)) return null;
      return version ? { kind: 'ref', ...r, version } : { kind: 'ref', ...r };
    }
    case 'word':
    case 'strong': {
      const m = /^([GHgh])\s?0*(\d{1,5})$/.exec(path);
      const number = m ? Number(m[2]) : 0;
      if (!m || number < 1) return null;
      return { kind: 'word', testament: m[1]!.toUpperCase() === 'H' ? 'OT' : 'NT', number };
    }
    case 'work': {
      if (!SLUG_RE.test(path)) return null;
      const link: DeepLink & { kind: 'work' } = { kind: 'work', slug: path };
      const l = params.get('lang')?.toLowerCase();
      if (l) {
        if (!LANG_RE.test(l)) return null;
        link.lang = l;
      }
      const f = /^([bs]?)(\d{1,10})$/i.exec(fragment);
      if (f) {
        const n = positiveInt(f[2]);
        if (n !== undefined) {
          if (f[1]!.toLowerCase() === 's') link.section = n;
          else link.block = n;
        }
      }
      return link;
    }
    case 'dossier':
      return DOSSIER_RE.test(path) ? { kind: 'dossier', id: path } : null;
    case 'note':
    case 'doc':
      return UID_RE.test(path) ? { kind: 'note', uid: path } : null;
    case 'search': {
      const q = (params.get('q') ?? path).trim();
      if (!q || q.length > MAX_QUERY) return null;
      const scope = params.get('in') ?? params.get('scope');
      return scope === 'works' || scope === 'bible' ? { kind: 'search', q, scope } : { kind: 'search', q };
    }
    default:
      return null;
  }
}

/** The canonical link. Throws for passages outside the 66 books (they have no OSIS name here). */
export function formatDeepLink(link: DeepLink): string {
  const base = `${SCHEME}://`;
  switch (link.kind) {
    case 'ref':
      // A whole chapter (verse 0..999) is written "John.3", a range "John.3.16-John.3.18".
      return `${base}ref/${osisRange(link.from, link.to)}${link.version ? `?v=${encodeURIComponent(link.version)}` : ''}`;
    case 'word':
      return `${base}word/${link.testament === 'OT' ? 'H' : 'G'}${link.number}`;
    case 'work': {
      const lang = link.lang ? `?lang=${link.lang}` : '';
      const frag = link.block ? `#b${link.block}` : link.section ? `#s${link.section}` : '';
      return `${base}work/${encodeURIComponent(link.slug)}${lang}${frag}`;
    }
    case 'dossier':
      return `${base}dossier/${encodeURIComponent(link.id)}`;
    case 'note':
      return `${base}note/${link.uid}`;
    case 'search':
      return `${base}search?q=${encodeURIComponent(link.q)}${link.scope ? `&in=${link.scope}` : ''}`;
  }
}

/** A passage link from a canon range. */
export function refLink(from: number, to: number = from, version?: string | null): DeepLink {
  return version ? { kind: 'ref', from, to, version } : { kind: 'ref', from, to };
}
