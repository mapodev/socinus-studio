/**
 * Run sheet of a sermon (FEATURES A5, "sermon → run sheet → teleprompter"): the ordered cues of a
 * service with planned durations. One click builds it from the outline — the sermon text, every
 * section and `main` point, passage lines and illustrations, timed with the speaking-time model of
 * `timing.ts` — and the user adds cues of their own (song, prayer, announcement …), reorders them
 * and sets durations. Stored in the sermon document (`runSheet`, checked again by
 * `user/structured.rs`), so it travels with the sermon into backups and sync. Pure: no React, no IPC.
 */
import type { UiLang } from '../../app/i18n';
import { rangeLabel, type CanonRange } from '../../app/docTitle';
import { countWords, rangeKey } from './timing';
import type { NewId, SermonDoc, SermonItem } from './model';
import { randomId } from './model';

export type CueKind = 'song' | 'prayer' | 'reading' | 'point' | 'illustration' | 'announcement';
export const CUE_KINDS: readonly CueKind[] = ['song', 'prayer', 'reading', 'point', 'illustration', 'announcement'];

export interface Cue {
  id: string;
  kind: CueKind;
  title: string;
  /** Planned duration in seconds. */
  plannedS: number;
  /** Sermon item the cue was built from (`PASSAGE_SRC` for the sermon text); absent: own cue. */
  src?: string;
  /** Passages read in this cue (reading cues: their verse slides and prompter text). */
  refs?: CanonRange[];
  /** Own text of the cue (song number, prayer points, announcement) for the prompter. */
  notes?: string;
  /** Built from an item marked as main point. */
  main?: boolean;
  /** The duration was set by hand: rebuilding keeps it. */
  fixed?: boolean;
}

export interface RunSheet {
  cues: Cue[];
  /** Start of the service as "HH:MM" (the running clock shows times of day); absent: offsets. */
  start?: string;
}

/** Limits (as checked by `user/structured.rs`). */
export const MAX_CUES = 200;
export const MAX_CUE_S = 4 * 3600;
export const MAX_CUE_TITLE = 300;
export const MAX_CUE_NOTES = 4000;
/** `src` of the cue that reads the sermon text. */
export const PASSAGE_SRC = '#passage';

/** Planned length of a new own cue, per kind (seconds). */
export const DEFAULT_CUE_S: Record<CueKind, number> = { song: 240, prayer: 120, reading: 90, point: 300, illustration: 90, announcement: 120 };

const isKind = (v: unknown): v is CueKind => typeof v === 'string' && (CUE_KINDS as readonly string[]).includes(v);

/** Seconds within 0 … MAX_CUE_S, whole. */
export function cleanSeconds(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(MAX_CUE_S, Math.round(v))) : 0;
}

/** "HH:MM" (00:00 … 23:59) or null. */
export function cleanStart(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(v.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h < 24 && min < 60 ? `${String(h).padStart(2, '0')}:${m[2]}` : null;
}

/** A stored run sheet, cleaned like Rust cleans it; null when there is none. */
export function parseRunSheet(value: unknown): RunSheet | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as { cues?: unknown; start?: unknown };
  if (!Array.isArray(v.cues)) return null;
  const cues: Cue[] = [];
  for (const raw of v.cues.slice(0, MAX_CUES)) {
    if (typeof raw !== 'object' || raw === null) continue;
    const c = raw as Partial<Cue>;
    const cue: Cue = {
      id: typeof c.id === 'string' ? c.id.slice(0, 64) : '',
      kind: isKind(c.kind) ? c.kind : 'point',
      title: typeof c.title === 'string' ? c.title.slice(0, MAX_CUE_TITLE) : '',
      plannedS: cleanSeconds(c.plannedS),
    };
    if (typeof c.src === 'string' && c.src) cue.src = c.src.slice(0, 64);
    if (Array.isArray(c.refs) && c.refs.length > 0) cue.refs = c.refs.slice(0, 12).filter((r) => typeof r?.canonFrom === 'number' && typeof r?.canonTo === 'number');
    if (typeof c.notes === 'string' && c.notes) cue.notes = c.notes.slice(0, MAX_CUE_NOTES);
    if (c.main) cue.main = true;
    if (c.fixed) cue.fixed = true;
    cues.push(cue);
  }
  const sheet: RunSheet = { cues };
  const start = cleanStart(v.start);
  if (start) sheet.start = start;
  return sheet;
}

// -------------------------------------------------------------------------------------------------
// Building from the outline
// -------------------------------------------------------------------------------------------------

/** First line of a text, cut to `max` characters with an ellipsis. */
export function firstLine(text: string, max = 80): string {
  const line = text.trim().split('\n')[0]?.trim() ?? '';
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

interface Building {
  cue: Cue;
  /** Level of the item that started the cue (its deeper items belong to it). */
  level: number;
  words: number;
  passageWords: number;
  read: Set<string>;
}

/**
 * The run sheet of a sermon: the sermon text as a reading cue, then one cue per section (main point
 * at level 0) and per sub-point marked `main`, one reading cue per passage line with passages and
 * one cue per illustration. Sub-items deeper than a cue's item belong to it; an item that follows
 * a reading or illustration cue at the same or a higher level starts a new point cue. Durations:
 * own words (notes to self are not spoken) and the read-aloud passages (`passageWords` by
 * `rangeKey`; unknown ones count 0) at `wpm`, as in `estimate`.
 */
export function buildRunSheet(doc: SermonDoc, wpm: number, passageWords: ReadonlyMap<string, number | null>, lang: UiLang, newId: NewId = randomId): RunSheet {
  const rate = Math.max(1, wpm);
  const parts: Building[] = [];
  const open = (cue: Omit<Cue, 'id' | 'plannedS'>, level: number): Building => {
    const b: Building = { cue: { id: newId(), plannedS: 0, ...cue }, level, words: 0, passageWords: 0, read: new Set() };
    parts.push(b);
    return b;
  };
  const readAloud = (b: Building, r: CanonRange) => {
    const k = rangeKey(r);
    if (b.read.has(k)) return;
    b.read.add(k);
    b.passageWords += passageWords.get(k) ?? 0;
  };
  let current: Building | null = null;
  if (doc.passage) {
    current = open({ kind: 'reading', title: rangeLabel(doc.passage, lang), src: PASSAGE_SRC, refs: [doc.passage] }, -1);
    readAloud(current, doc.passage);
  }
  for (const it of doc.items) {
    const inside = current != null && it.level > current.level;
    if (startsCue(it)) {
      current = open(cueOf(it, lang), it.level);
    } else if (it.kind !== 'note' && (!current || (!inside && current.cue.kind !== 'point'))) {
      // text after a reading/illustration cue (or before anything): its own point cue
      current = open({ kind: 'point', title: firstLine(it.text), src: it.id }, it.level);
    }
    if (!current || it.kind === 'note') continue;
    current.words += countWords(it.text);
    if (it.kind === 'passage') it.refs.forEach((r) => readAloud(current!, r));
  }
  const cues = parts.map((b) => ({ ...b.cue, plannedS: cleanSeconds(((b.words + b.passageWords) / rate) * 60) }));
  return { cues: cues.slice(0, MAX_CUES) };
}

function startsCue(it: SermonItem): boolean {
  if (it.kind === 'point') return it.level === 0 || !!it.main;
  if (it.kind === 'passage') return it.refs.length > 0;
  return it.kind === 'illustration';
}

function cueOf(it: SermonItem, lang: UiLang): Omit<Cue, 'id' | 'plannedS'> {
  const main = it.main ? { main: true } : {};
  if (it.kind === 'passage') {
    const refs = it.refs.map((r) => rangeLabel(r, lang)).join('; ');
    return { kind: 'reading', title: firstLine(it.text) || refs, src: it.id, refs: [...it.refs], ...main };
  }
  if (it.kind === 'illustration') return { kind: 'illustration', title: firstLine(it.text), src: it.id, ...main };
  return { kind: 'point', title: firstLine(it.text), src: it.id, ...main };
}

/**
 * Rebuilds a sheet from the outline and keeps what the user did: cues of their own stay after the
 * sermon cue they followed (at the end when that one is gone, at the top when they were first),
 * sermon cues keep their id and the start time stays; a duration set by hand stays.
 */
export function mergeRunSheet(old: RunSheet | null | undefined, built: RunSheet): RunSheet {
  if (!old) return built;
  const bySrc = new Map(old.cues.filter((c) => c.src).map((c) => [c.src!, c]));
  const after = new Map<string | null, Cue[]>();
  let anchor: string | null = null;
  for (const c of old.cues) {
    if (c.src) {
      anchor = c.src;
      continue;
    }
    after.set(anchor, [...(after.get(anchor) ?? []), c]);
  }
  const srcs = new Set(built.cues.map((c) => c.src));
  const out: Cue[] = [...(after.get(null) ?? [])];
  for (const b of built.cues) {
    const prev = b.src ? bySrc.get(b.src) : undefined;
    const cue: Cue = prev ? { ...b, id: prev.id } : b;
    if (prev?.fixed) {
      cue.plannedS = prev.plannedS;
      cue.fixed = true;
    }
    out.push(cue);
    if (b.src) out.push(...(after.get(b.src) ?? []));
  }
  for (const [src, cues] of after) if (src !== null && !srcs.has(src)) out.push(...cues);
  const sheet: RunSheet = { cues: out.slice(0, MAX_CUES) };
  if (old.start) sheet.start = old.start;
  return sheet;
}

// -------------------------------------------------------------------------------------------------
// Editing
// -------------------------------------------------------------------------------------------------

/** Adds an own cue after `index` (-1: at the top). */
export function addCue(sheet: RunSheet, index: number, kind: CueKind, title: string, newId: NewId = randomId): { sheet: RunSheet; id: string } {
  if (sheet.cues.length >= MAX_CUES) return { sheet, id: '' };
  const id = newId();
  const cues = [...sheet.cues];
  cues.splice(Math.max(0, Math.min(cues.length, index + 1)), 0, { id, kind, title: title.slice(0, MAX_CUE_TITLE), plannedS: DEFAULT_CUE_S[kind] });
  return { sheet: { ...sheet, cues }, id };
}

/** Changes a cue; a new duration counts as set by hand (`fixed`). */
export function updateCue(sheet: RunSheet, id: string, patch: Partial<Pick<Cue, 'kind' | 'title' | 'plannedS' | 'notes'>>): RunSheet {
  return {
    ...sheet,
    cues: sheet.cues.map((c) => {
      if (c.id !== id) return c;
      const out: Cue = { ...c };
      if (patch.kind && isKind(patch.kind)) out.kind = patch.kind;
      if (patch.title != null) out.title = patch.title.slice(0, MAX_CUE_TITLE);
      if (patch.notes != null) {
        if (patch.notes) out.notes = patch.notes.slice(0, MAX_CUE_NOTES);
        else delete out.notes;
      }
      if (patch.plannedS != null) {
        out.plannedS = cleanSeconds(patch.plannedS);
        out.fixed = true;
      }
      return out;
    }),
  };
}

export function removeCue(sheet: RunSheet, id: string): RunSheet {
  return { ...sheet, cues: sheet.cues.filter((c) => c.id !== id) };
}

/** Moves a cue one place up (-1) or down (+1). */
export function moveCue(sheet: RunSheet, id: string, delta: -1 | 1): RunSheet {
  const i = sheet.cues.findIndex((c) => c.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= sheet.cues.length) return sheet;
  const cues = [...sheet.cues];
  [cues[i], cues[j]] = [cues[j]!, cues[i]!];
  return { ...sheet, cues };
}

/** Sets or clears (invalid or empty) the start time of the service. */
export function setStart(sheet: RunSheet, start: string | null): RunSheet {
  const s = cleanStart(start);
  const out: RunSheet = { ...sheet };
  if (s) out.start = s;
  else delete out.start;
  return out;
}

// -------------------------------------------------------------------------------------------------
// Times
// -------------------------------------------------------------------------------------------------

/** Planned start of every cue (seconds from the beginning) and the total. */
export function runningClock(sheet: RunSheet): { starts: number[]; total: number } {
  const starts: number[] = [];
  let at = 0;
  for (const c of sheet.cues) {
    starts.push(at);
    at += c.plannedS;
  }
  return { starts, total: at };
}

/** Time of day "HH:MM" `offsetS` after `start` ("HH:MM"); wraps past midnight. */
export function timeOfDay(start: string, offsetS: number): string {
  const s = cleanStart(start);
  if (!s) return '';
  const [h, m] = s.split(':').map(Number) as [number, number];
  const total = Math.floor((h * 3600 + m * 60 + Math.max(0, offsetS)) / 60) % (24 * 60);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

/** A typed duration ("4", "4:30", "1:02:00") in seconds; null when it is not one. */
export function parseDuration(text: string): number | null {
  const t = text.trim();
  if (!/^\d{1,3}(:\d{1,2}){0,2}$/.test(t)) return null;
  const parts = t.split(':').map(Number);
  if (parts.slice(1).some((p) => p >= 60)) return null;
  const s = parts.length === 1 ? parts[0]! * 60 : parts.length === 2 ? parts[0]! * 60 + parts[1]! : parts[0]! * 3600 + parts[1]! * 60 + parts[2]!;
  return s > MAX_CUE_S ? null : s;
}

/**
 * The sermon items that belong to each cue (for the prompter): the items from a cue's `src` up to
 * the next item that starts a cue of the sheet, in outline order. Items before the first sermon
 * cue belong to the sermon-text cue when there is one, else to the first sermon cue.
 */
export function cueItems(doc: SermonDoc, sheet: RunSheet): Map<string, SermonItem[]> {
  const out = new Map<string, SermonItem[]>(sheet.cues.map((c) => [c.id, []]));
  const bySrc = new Map(sheet.cues.filter((c) => c.src && c.src !== PASSAGE_SRC).map((c) => [c.src!, c.id]));
  let owner: string | null = sheet.cues.find((c) => c.src === PASSAGE_SRC)?.id ?? null;
  const pending: SermonItem[] = [];
  for (const it of doc.items) {
    const own = bySrc.get(it.id);
    if (own) owner = own;
    if (owner) out.get(owner)!.push(it);
    else pending.push(it);
  }
  const first = sheet.cues.find((c) => c.src)?.id;
  if (first && pending.length > 0) out.set(first, [...pending, ...(out.get(first) ?? [])]);
  return out;
}
