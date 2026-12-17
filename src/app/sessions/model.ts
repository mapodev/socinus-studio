/**
 * Sessions, the pure part: link-group data as saved with a session, the automatic title
 * ("Johannes 1 – Logos"), the link channel and the "Recent sessions" list. Wiring lives in
 * `sessions.ts`, storage in Rust (`src-tauri/src/sessions.rs`, `sessions.json`).
 */
import { bookName } from '../../core/bibleref';
import type { UiLang } from '../i18n';
import { LINK_GROUPS, type LinkGroup, type Passage, type WordFocus } from '../store';

/** Link groups as saved with a session. */
export interface LinksData {
  passage: Record<LinkGroup, Passage>;
  word: Record<LinkGroup, WordFocus | null>;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const posInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;

function parsePassage(v: unknown): Passage | null {
  if (!isObject(v) || !posInt(v.book) || !posInt(v.chapter)) return null;
  const p: Passage = { book: v.book, chapter: v.chapter };
  if (posInt(v.verse)) p.verse = v.verse;
  if (posInt(v.verseTo)) p.verseTo = v.verseTo;
  return p;
}

function parseWord(v: unknown): WordFocus | null {
  if (!isObject(v) || (v.testament !== 'OT' && v.testament !== 'NT') || !posInt(v.strong)) return null;
  const w: WordFocus = { testament: v.testament, strong: v.strong };
  if (posInt(v.srcWordId)) w.srcWordId = v.srcWordId;
  if (posInt(v.canonId)) w.canonId = v.canonId;
  return w;
}

/**
 * Link groups from saved data (a session, or the old local-storage entry `{ state: … }`); groups
 * that are missing or damaged take `fallback`. Null when nothing usable is there.
 */
export function parseLinks(raw: unknown, fallback: Passage): LinksData | null {
  const data = isObject(raw) && isObject(raw.state) ? raw.state : raw;
  if (!isObject(data) || !isObject(data.passage)) return null;
  const passages = data.passage;
  const words = isObject(data.word) ? data.word : {};
  const out: LinksData = { passage: { A: fallback, B: fallback, C: fallback }, word: { A: null, B: null, C: null } };
  let any = false;
  for (const g of LINK_GROUPS) {
    const p = parsePassage(passages[g]);
    if (p) {
      out.passage[g] = p;
      any = true;
    }
    out.word[g] = parseWord(words[g]);
  }
  return any ? out : null;
}

/** All groups on one passage (a session opened for a passage), optionally with a word in A. */
export function linksAt(p: Passage, word: WordFocus | null = null): LinksData {
  return { passage: { A: p, B: p, C: p }, word: { A: word, B: null, C: null } };
}

// --- Automatic title -----------------------------------------------------------------------

/** What named the session: the first passage read and the first search (at most one each). */
export interface NamePart {
  kind: 'passage' | 'search' | 'word';
  text: string;
}

export interface SessionMeta {
  parts: NamePart[];
  /** The started task and its checklist (`src/app/tasks/`, read there with `parseTask`). */
  task?: unknown;
}

export function parseMeta(raw: unknown): SessionMeta {
  const parts = isObject(raw) && Array.isArray(raw.parts) ? raw.parts : [];
  const meta: SessionMeta = {
    parts: parts
      .filter((p): p is NamePart => isObject(p) && (p.kind === 'passage' || p.kind === 'search' || p.kind === 'word') && typeof p.text === 'string' && p.text.trim() !== '')
      .slice(0, 2),
  };
  if (isObject(raw) && isObject(raw.task)) meta.task = raw.task;
  return meta;
}

const MAX_PART = 40;

function clip(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > MAX_PART ? `${t.slice(0, MAX_PART - 1).trimEnd()}…` : t;
}

/**
 * The parts after an event: the first event names the session; one event of another kind may
 * join it ("Johannes 1" + search "Logos" → "Johannes 1 – Logos"); later events change nothing.
 */
export function nextParts(parts: readonly NamePart[], event: NamePart): NamePart[] {
  const text = clip(event.text);
  if (!text) return [...parts];
  const e = { kind: event.kind, text };
  if (parts.length === 0) return [e];
  if (parts.length === 1 && parts[0]!.kind !== e.kind) return [parts[0]!, e];
  return [...parts];
}

export function autoName(parts: readonly NamePart[]): string {
  return parts.map((p) => p.text).join(' – ');
}

/** "Johannes 1" for a passage (book and chapter: what the session is about). */
export function passageTitle(p: Passage, lang: UiLang): string {
  const name = bookName(p.book, lang) ?? String(p.book);
  return `${name} ${p.chapter}`;
}

// --- Window title, list, channel ------------------------------------------------------------

/** "Socinus Studio — Johannes 1 – Logos"; without a name the panels name the window. */
export function sessionWindowTitle(appName: string, sessionName: string, panelTitles: readonly string[]): string {
  const name = sessionName.trim();
  if (name) return `${appName} — ${name}`;
  const titles = panelTitles.filter((t) => t.trim() !== '');
  if (titles.length === 0) return appName;
  const shown = titles.slice(0, 3).join(', ');
  return `${appName} — ${shown}${titles.length > 3 ? ` +${titles.length - 3}` : ''}`;
}

/** The link channel of a session: the one it joined, else its own id. */
export function channelOf(id: string, linkedTo: string | null | undefined): string {
  return linkedTo && linkedTo !== id ? linkedTo : id;
}

/** Minimal shape of a list entry the helpers below need. */
export interface SessionLike {
  id: string;
  name: string;
  lastUsed: number;
  linkedTo: string | null;
  window: string | null;
  panels?: number;
}

/**
 * "Recent sessions": other than `self`, named or with several panels (an unnamed start page is
 * nothing to come back to), most recent first (the store sorts too).
 */
export function recentSessions<T extends SessionLike>(list: readonly T[], self: string, max = 12): T[] {
  return list
    .filter((s) => s.id !== self && (s.name.trim() !== '' || (s.panels ?? 0) > 1))
    .sort((a, b) => b.lastUsed - a.lastUsed)
    .slice(0, max);
}

/**
 * Open sessions this window can link with: every other open session, by the channel to join
 * (linking with a session that is itself linked joins the same group).
 */
export function linkTargets<T extends SessionLike>(list: readonly T[], self: string): { session: T; channel: string }[] {
  return list.filter((s) => s.window != null && s.id !== self).map((session) => ({ session, channel: channelOf(session.id, session.linkedTo) }));
}

/** "vor 5 Minuten", "gestern" … relative to `now`. */
export function relativeTime(ms: number, lang: UiLang, now = Date.now()): string {
  const diff = (ms - now) / 1000;
  const rtf = new Intl.RelativeTimeFormat(lang, { numeric: 'auto' });
  const abs = Math.abs(diff);
  if (abs < 60) return rtf.format(0, 'minute');
  if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
  return rtf.format(Math.round(diff / 86400), 'day');
}

/** Name of the session whose link channel is `channel` (the session itself, else one on it). */
export function channelName<T extends SessionLike>(list: readonly T[], channel: string): string {
  const own = list.find((s) => s.id === channel);
  if (own?.name.trim()) return own.name;
  return list.find((s) => s.window != null && channelOf(s.id, s.linkedTo) === channel && s.name.trim())?.name ?? '';
}

/** The name shown for a session; unnamed ones get a placeholder. */
export function displayName(name: string, untitled: string): string {
  return name.trim() || untitled;
}
