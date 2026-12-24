/**
 * Differences in the reader (plan 1.0.0 §5.2 CW1b): the compare panel's "Mark differences against …"
 * (`src/core/diff/`) as an option of the aligned parallel mode and of the split view. One edition of
 * the panel is the base (`params.diffBase`, an edition code); every other column or pane marks its
 * words against it: the same language word by word under the shared options (`params.diffOptions`:
 * ignore case, punctuation, accents; "by original word"), another language by original word
 * (lemma) where both sides carry Strong links, otherwise nothing, with a note.
 *
 * - **Parallel mode**: the columns carry everything (`reader_parallel` sends the per-token Strong
 *   rows), so the marks are worked out from them alone (`parallelMarks`).
 * - **Split view**: each pane shows its own chapter window. A pane publishes what it shows
 *   (`useDiffPane`; the primary pane in read or interlinear mode, every companion pane), finds the
 *   base among the panes of its panel and compares the verses whose canon chapters the base has
 *   loaded (links of the chapter data, `chapterLinks`); its status goes to the pane bar.
 * - **Painting**: the marked words are turned into DOM ranges over the rendered text
 *   (`src/app/textRanges.ts`) and painted as CSS Custom Highlights (`::highlight(sz-diff-word)`,
 *   `::highlight(sz-diff-lemma)`, reader.css), below find and read-aloud, without touching the
 *   React-owned DOM. Without the API there is nothing to paint; the status says so.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type RefObject } from 'react';
import { addTexts } from '../../app/i18n';
import { popupMenu } from '../../app/contextmenu/open';
import type { MenuNode } from '../../app/contextmenu/types';
import { textRanges } from '../../app/textRanges';
import { isGreek, isHebrew } from '../../core/originalText';
import {
  DEFAULT_OPTIONS,
  chapterLinks,
  collectStrongLinks,
  markWords,
  marksAgainstBase,
  needsLemmas,
  strongLinks,
  type DiffOptions,
  type EditionMarks,
  type LemmaLinks,
  type MarkEdition,
  type Word,
} from '../../core/diff';
import type { ChapterData, ReaderVerse, VersionColumn } from '../../ipc/reader';

addTexts({
  de: {
    'reader.diff.button': 'Unterschiede markieren …',
    'reader.diff.menu': 'Unterschiede gegen {code} markieren',
    'reader.diff.options': 'Vergleichsoptionen',
    'reader.diff.ignoreCase': 'Groß/klein ignorieren',
    'reader.diff.ignorePunct': 'Satzzeichen ignorieren',
    'reader.diff.ignoreAccents': 'Akzente ignorieren',
    'reader.diff.byLemma': 'Nach Grundwort (Lemma)',
    'reader.diff.base': 'Basis',
    'reader.diff.baseTitle': 'Basis: die anderen Ausgaben werden gegen {base} markiert.',
    'reader.diff.countTitle': '{n|Wort weicht|Wörter weichen} von {base} ab.',
    'reader.diff.wordHint': 'Gleiche Sprache: Wort für Wort verglichen.',
    'reader.diff.lemmaHint': 'Andere Sprache: markiert sind Wörter, deren Grundtextwort (Strong-Nummer) im selben Vers von {base} fehlt.',
    'reader.diff.none': 'nicht markiert',
    'reader.diff.noneNote': 'Nicht markiert: {code} hat eine andere Sprache als {base}, und mindestens einer Seite fehlt die Strong-Zuordnung.',
    'reader.diff.absent': 'Basis fehlt',
    'reader.diff.absentNote': '{base} wird nicht angezeigt; nichts markiert.',
    'reader.diff.unsupported': 'Markieren ist in der Web-Ansicht dieses Systems nicht verfügbar.',
    'reader.diff.needsTwo': 'Unterschiede markieren braucht den Parallelmodus oder eine geteilte Ansicht.',
  },
  en: {
    'reader.diff.button': 'Mark differences…',
    'reader.diff.menu': 'Mark differences against {code}',
    'reader.diff.options': 'Comparison options',
    'reader.diff.ignoreCase': 'Ignore case',
    'reader.diff.ignorePunct': 'Ignore punctuation',
    'reader.diff.ignoreAccents': 'Ignore accents',
    'reader.diff.byLemma': 'By original word (lemma)',
    'reader.diff.base': 'base',
    'reader.diff.baseTitle': 'Base: the other editions are marked against {base}.',
    'reader.diff.countTitle': '{n|word differs|words differ} from {base}.',
    'reader.diff.wordHint': 'Same language: compared word by word.',
    'reader.diff.lemmaHint': 'Other language: marked are words whose original word (Strong number) is missing in the same verse of {base}.',
    'reader.diff.none': 'not marked',
    'reader.diff.noneNote': 'Not marked: {code} is in another language than {base}, and at least one side lacks Strong links.',
    'reader.diff.absent': 'base hidden',
    'reader.diff.absentNote': '{base} is not shown; nothing is marked.',
    'reader.diff.unsupported': 'Marking is not available in this system’s web view.',
    'reader.diff.needsTwo': 'Marking differences needs the parallel mode or a split view.',
  },
  pl: {
    'reader.diff.button': 'Zaznacz różnice…',
    'reader.diff.menu': 'Zaznacz różnice względem {code}',
    'reader.diff.options': 'Opcje porównania',
    'reader.diff.ignoreCase': 'Ignoruj wielkość liter',
    'reader.diff.ignorePunct': 'Ignoruj interpunkcję',
    'reader.diff.ignoreAccents': 'Ignoruj akcenty',
    'reader.diff.byLemma': 'Według słowa oryginału (lematu)',
    'reader.diff.base': 'podstawa',
    'reader.diff.baseTitle': 'Podstawa: pozostałe wydania są zaznaczane względem {base}.',
    'reader.diff.countTitle': '{n|słowo różni|słowa różnią|słów różni} się od {base}.',
    'reader.diff.wordHint': 'Ten sam język: porównanie słowo po słowie.',
    'reader.diff.lemmaHint': 'Inny język: zaznaczone są słowa, których słowa oryginału (numeru Stronga) brak w tym samym wersecie {base}.',
    'reader.diff.none': 'nie zaznaczono',
    'reader.diff.noneNote': 'Nie zaznaczono: {code} jest w innym języku niż {base}, a co najmniej jednej stronie brakuje odnośników Stronga.',
    'reader.diff.absent': 'brak podstawy',
    'reader.diff.absentNote': '{base} nie jest wyświetlane; nic nie zaznaczono.',
    'reader.diff.unsupported': 'Zaznaczanie nie jest dostępne w widoku WWW tego systemu.',
    'reader.diff.needsTwo': 'Zaznaczanie różnic wymaga trybu równoległego lub widoku dzielonego.',
  },
});

/** Names of the highlights (reader.css). */
export const DIFF_WORD = 'sz-diff-word';
export const DIFF_LEMMA = 'sz-diff-lemma';

// ---- the option ---------------------------------------------------------------------------

export const DIFF_TOGGLES = ['ignoreCase', 'ignorePunct', 'ignoreAccents', 'byLemma'] as const;
export type DiffToggle = (typeof DIFF_TOGGLES)[number];

/** The reader's marking: the base edition and the word options. */
export interface ReaderDiff {
  base: string;
  options: DiffOptions;
}

/** A change from a menu: a new base (null: off) or one option flipped. */
export type DiffChange = { base: string | null } | { toggle: DiffToggle };

/** The marking of a reader's parameters (null: off). Greek and Hebrew bases ignore accents unless chosen otherwise. */
export function readerDiff(base: unknown, rawOptions: unknown, baseLang: string | undefined): ReaderDiff | null {
  if (typeof base !== 'string' || base.length === 0 || base.length > 64) return null;
  const options: DiffOptions = { ...DEFAULT_OPTIONS, ignoreAccents: isGreek(baseLang) || isHebrew(baseLang) };
  if (rawOptions && typeof rawOptions === 'object') {
    for (const k of DIFF_TOGGLES) {
      const v = (rawOptions as Record<string, unknown>)[k];
      if (typeof v === 'boolean') options[k] = v;
    }
  }
  return { base, options };
}

/** `readerDiff` of a panel's parameters, kept while they do not change. */
export function useReaderDiff(params: Record<string, unknown>, versions: readonly { code: string; lang: string }[]): ReaderDiff | null {
  const base = params.diffBase;
  const raw = params.diffOptions;
  const lang = typeof base === 'string' ? versions.find((v) => v.code === base)?.lang : undefined;
  return useMemo(() => readerDiff(base, raw, lang), [base, raw, lang]);
}

/** The parameters a change sets. */
export function diffPatch(diff: ReaderDiff | null, change: DiffChange): Record<string, unknown> {
  if ('base' in change) return { diffBase: change.base ?? undefined };
  if (!diff) return {};
  const o = diff.options;
  return { diffOptions: { ignoreCase: o.ignoreCase, ignorePunct: o.ignorePunct, ignoreAccents: o.ignoreAccents, byLemma: o.byLemma, [change.toggle]: !o[change.toggle] } };
}

type T = (key: string, vars?: Record<string, string | number>) => string;

/** Entries for a column's or pane's menu: "Mark differences against <code>" (checked on the base) and, while marking, the options. */
export function diffMenu(diff: ReaderDiff | null, code: string, t: T): { nodes: MenuNode[]; changes: Map<string, DiffChange> } {
  const changes = new Map<string, DiffChange>();
  const isBase = diff?.base === code;
  changes.set('diff-base', { base: isBase ? null : code });
  const nodes: MenuNode[] = [{ type: 'item', id: 'diff-base', label: t('reader.diff.menu', { code }), enabled: true, checked: isBase }];
  if (diff) {
    const children: MenuNode[] = DIFF_TOGGLES.map((k) => {
      changes.set(`diff-${k}`, { toggle: k });
      return { type: 'item', id: `diff-${k}`, label: t(`reader.diff.${k}`), enabled: true, checked: diff.options[k] };
    });
    nodes.push({ type: 'item', id: 'diff-options', label: t('reader.diff.options'), enabled: true, children });
  }
  return { nodes, changes };
}

/** Opens `diffMenu` under `el`; a choice is applied through `apply`. */
export function openDiffMenu(diff: ReaderDiff | null, code: string, el: HTMLElement, t: T, apply: (change: DiffChange) => void): void {
  const { nodes, changes } = diffMenu(diff, code, t);
  const r = el.getBoundingClientRect();
  void popupMenu(nodes, (n) => {
    const c = changes.get(n.id);
    if (c) apply(c);
  }, { x: r.left, y: r.bottom + 4, keyboard: true });
}

// ---- status -------------------------------------------------------------------------------

/** What the marking says about one column or pane. */
export type DiffStatus =
  | { kind: 'base' }
  | { kind: 'word' | 'lemma'; count: number }
  /** Another language, and one side links no original words. */
  | { kind: 'none' }
  /** The base edition is not shown (split view). */
  | { kind: 'absent' }
  /** The web view cannot paint highlights. */
  | { kind: 'unsupported' };

const sameStatus = (a: DiffStatus | null | undefined, b: DiffStatus | null | undefined): boolean =>
  a?.kind === b?.kind && (a as { count?: number } | null | undefined)?.count === (b as { count?: number } | null | undefined)?.count;

function statusOf(m: EditionMarks | undefined): DiffStatus | null {
  if (!m) return null;
  if (m.mode === 'base' || m.mode === 'none') return { kind: m.mode };
  if (!canMarkDiffs()) return { kind: 'unsupported' };
  return { kind: m.mode, count: m.count };
}

// ---- painting -----------------------------------------------------------------------------

interface HighlightLike {
  priority?: number;
  add(r: Range): unknown;
  delete(r: Range): unknown;
  readonly size: number;
}
type HighlightCtor = new (...ranges: Range[]) => HighlightLike;
interface HighlightRegistry {
  set(name: string, h: HighlightLike): void;
  delete(name: string): void;
}

function registry(): { reg: HighlightRegistry; Ctor: HighlightCtor } | null {
  const reg = (globalThis.CSS as unknown as { highlights?: HighlightRegistry } | undefined)?.highlights;
  const Ctor = (globalThis as unknown as { Highlight?: HighlightCtor }).Highlight;
  return reg && Ctor ? { reg, Ctor } : null;
}

/** The web view can paint the marks. */
export const canMarkDiffs = (): boolean => registry() !== null;

/** Each owner's painted ranges (a parallel view, a pane). */
const painted = new Map<string, { word: Range[]; lemma: Range[] }>();
/** The two highlights holding every owner's ranges, and the registry they are in. */
let shown: { reg: HighlightRegistry; word: HighlightLike | null; lemma: HighlightLike | null } | null = null;

/** Puts `owner`'s ranges in place of its previous ones; the other owners' ranges stay as they are. */
function repaint(prev: { word: Range[]; lemma: Range[] } | undefined, next: { word: Range[]; lemma: Range[] } | undefined): void {
  const r = registry();
  if (!r) return;
  // First paint, or another registry (a test, a reloaded document): built from everything painted.
  const fresh = shown?.reg !== r.reg;
  if (fresh) shown = { reg: r.reg, word: null, lemma: null };
  const s = shown!;
  for (const [name, key] of [[DIFF_WORD, 'word'], [DIFF_LEMMA, 'lemma']] as const) {
    let h = s[key];
    if (fresh || !h) {
      const all = [...painted.values()].flatMap((p) => p[key]);
      h = all.length > 0 ? new r.Ctor(...all) : null;
      // Below find (`sz-find`) and the spoken word (`sz-speech-word`).
      if (h) {
        h.priority = -1;
        r.reg.set(name, h);
      } else r.reg.delete(name);
      s[key] = h;
      continue;
    }
    for (const x of prev?.[key] ?? []) h.delete(x);
    for (const x of next?.[key] ?? []) h.add(x);
    if (h.size === 0) {
      r.reg.delete(name);
      s[key] = null;
    }
  }
}

/** Paints the marks of one view (`owner`: a parallel view or a pane); empty lists clear them. */
export function paintDiffs(owner: string, word: Range[], lemma: Range[]): void {
  const prev = painted.get(owner);
  if (word.length === 0 && lemma.length === 0) {
    if (painted.delete(owner)) repaint(prev, undefined);
    return;
  }
  const next = { word, lemma };
  painted.set(owner, next);
  repaint(prev, next);
}

/** `[start, end)` of each run of marked words (a gap between two marked words belongs to the run). */
export function markedSpans(words: readonly Word[], marks: ReadonlySet<number>): [number, number][] {
  const out: [number, number][] = [];
  words.forEach((w, i) => {
    if (!marks.has(i)) return;
    const last = out.at(-1);
    if (last && marks.has(i - 1)) last[1] = w.end;
    else out.push([w.start, w.end]);
  });
  return out;
}

/** A verse as drawn: its elements are found by canon id and verse number (`data-canon`, `data-verse`). */
interface DrawnVerse {
  canon: number;
  verse: number;
  text: string;
}

const quote = (s: string) => s.replace(/["\\]/g, '\\$&');

/** Ranges of the marked words of `verses` (`marks`: per verse index) under `root`; `prefix`, a CSS selector, narrows it (a parallel column). */
function rangesOf(root: Element, prefix: string, verses: readonly DrawnVerse[], words: readonly (readonly Word[])[], marks: ReadonlyMap<number, ReadonlySet<number>>): Range[] {
  const out: Range[] = [];
  for (const [i, set] of marks) {
    const v = verses[i];
    const w = words[i];
    if (!v || !w) continue;
    const roots = [...root.querySelectorAll(`${prefix}[data-ctx="verse"][data-canon="${v.canon}"][data-verse="${v.verse}"]`)];
    if (roots.length === 0) continue;
    for (const r of textRanges(roots, v.text, markedSpans(w, set))) if (r) out.push(r);
  }
  return out;
}

type Painted = { word: Range[]; lemma: Range[] };

/**
 * Paints what `paint` returns under `scope` now and again after the DOM below it changes (a
 * neighbouring chapter, a filter re-drawing words: replaced text nodes collapse the old ranges).
 * `key` changes when the marks change; `active` false clears them.
 */
function usePainter(owner: string, scope: RefObject<HTMLElement | null>, active: boolean, key: unknown, paint: (root: Element) => Painted): void {
  const latest = useRef(paint);
  latest.current = paint;
  useLayoutEffect(() => {
    const root = scope.current;
    const run = () => {
      const r = root && active && canMarkDiffs() ? latest.current(root) : null;
      paintDiffs(owner, r?.word ?? [], r?.lemma ?? []);
    };
    run();
    if (!root || !active || typeof MutationObserver === 'undefined') return;
    let frame = 0;
    const mo = new MutationObserver(() => {
      if (!frame) frame = requestAnimationFrame(() => {
        frame = 0;
        run();
      });
    });
    mo.observe(root, { childList: true, subtree: true, characterData: true });
    return () => {
      mo.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [owner, scope, active, key]);
  useEffect(() => () => paintDiffs(owner, [], []), [owner]);
}

// ---- parallel mode ------------------------------------------------------------------------

export interface ParallelMarks {
  editions: MarkEdition[];
  marks: Map<string, EditionMarks>;
}

/** Marks of the parallel columns against `diff.base` (null: the base is not a column). */
export function parallelMarks(columns: readonly VersionColumn[], diff: ReaderDiff): ParallelMarks | null {
  const base = columns.find((c) => c.version === diff.base);
  if (!base) return null;
  const want = new Set(needsLemmas({ code: base.version, lang: base.lang }, columns.map((c) => ({ code: c.version, lang: c.lang })), diff.options));
  const editions = columns.map((c): MarkEdition => {
    const links = want.has(c.version) ? strongLinks(collectStrongLinks(c.verses)) : null;
    return { code: c.version, lang: c.lang, verses: c.verses.map((v) => ({ canonIds: v.canonIds, words: markWords(v.text, v.tokensJson, v.canonIds[0] ?? 0, links) })) };
  });
  return { editions, marks: marksAgainstBase(editions.find((e) => e.code === base.version)!, editions, diff.options) };
}

/** The parallel view's marks, painted under `rootRef`; the status per column code (null: off). */
export function useParallelDiff(rootRef: RefObject<HTMLElement | null>, owner: string, columns: readonly VersionColumn[], diff: ReaderDiff | null): Map<string, DiffStatus | null> | null {
  const result = useMemo(() => (diff ? parallelMarks(columns, diff) : null), [columns, diff]);
  usePainter(owner, rootRef, result != null, result, (root) => {
    const out: Painted = { word: [], lemma: [] };
    result?.editions.forEach((e, ci) => {
      const m = result.marks.get(e.code);
      const col = columns[ci];
      if (!m || !col || (m.mode !== 'word' && m.mode !== 'lemma')) return;
      const verses = col.verses.map((v) => ({ canon: v.canonIds[0] ?? 0, verse: v.verse, text: v.text }));
      out[m.mode].push(...rangesOf(root, `.rd-par-cell[data-version="${quote(e.code)}"] `, verses, e.verses.map((v) => v.words), m.marks));
    });
    return out;
  });
  return useMemo(() => {
    if (!diff) return null;
    return new Map(columns.map((c): [string, DiffStatus | null] => [c.version, result ? statusOf(result.marks.get(c.version)) : { kind: 'absent' }]));
  }, [diff, columns, result]);
}

// ---- split view ---------------------------------------------------------------------------

/** What a pane shows: its edition and its chapter window. */
export interface PaneText {
  source: string;
  lang: string | undefined;
  sections: readonly { data: ChapterData }[];
}

interface PanelEntry {
  texts: Map<string, PaneText>;
  statuses: Map<string, DiffStatus>;
  textTick: number;
  statusTick: number;
  onText: Set<() => void>;
  onStatus: Set<() => void>;
}

const panels = new Map<string, PanelEntry>();

function entry(panelId: string): PanelEntry {
  let e = panels.get(panelId);
  if (!e) {
    e = { texts: new Map(), statuses: new Map(), textTick: 0, statusTick: 0, onText: new Set(), onStatus: new Set() };
    panels.set(panelId, e);
  }
  return e;
}

function dropIfIdle(panelId: string): void {
  const e = panels.get(panelId);
  if (e && e.texts.size === 0 && e.statuses.size === 0 && e.onText.size === 0 && e.onStatus.size === 0) panels.delete(panelId);
}

/** The same edition and the same chapter objects (a wrapper made anew says nothing new). */
const sameText = (a: PaneText | null, b: PaneText | null): boolean =>
  a === b || (a != null && b != null && a.source === b.source && a.lang === b.lang && a.sections.length === b.sections.length && a.sections.every((s, i) => s.data === b.sections[i]!.data));

/** Publishes what a pane shows (null: it shows nothing or is gone). */
export function publishPaneText(panelId: string, paneId: string, text: PaneText | null): void {
  const e = entry(panelId);
  if (sameText(e.texts.get(paneId) ?? null, text)) return;
  if (text) e.texts.set(paneId, text);
  else e.texts.delete(paneId);
  e.textTick += 1;
  for (const f of [...e.onText]) f();
  dropIfIdle(panelId);
}

function publishStatus(panelId: string, paneId: string, status: DiffStatus | null): void {
  const e = entry(panelId);
  if (sameStatus(e.statuses.get(paneId), status)) return;
  if (status) e.statuses.set(paneId, status);
  else e.statuses.delete(paneId);
  e.statusTick += 1;
  for (const f of [...e.onStatus]) f();
  dropIfIdle(panelId);
}

function subscribe(panelId: string, kind: 'onText' | 'onStatus') {
  return (f: () => void) => {
    entry(panelId)[kind].add(f);
    return () => {
      panels.get(panelId)?.[kind].delete(f);
      dropIfIdle(panelId);
    };
  };
}

/** The status of every pane of a panel (for the pane bars). */
export function useDiffStatuses(panelId: string): ReadonlyMap<string, DiffStatus> {
  const sub = useMemo(() => subscribe(panelId, 'onStatus'), [panelId]);
  useSyncExternalStore(sub, () => panels.get(panelId)?.statusTick ?? 0);
  return panels.get(panelId)?.statuses ?? NO_STATUSES;
}
const NO_STATUSES: ReadonlyMap<string, DiffStatus> = new Map();

const linksCache = new WeakMap<ChapterData, LemmaLinks | null>();
function linksOf(data: ChapterData): LemmaLinks | null {
  if (!linksCache.has(data)) linksCache.set(data, chapterLinks(data));
  return linksCache.get(data) ?? null;
}

const canonChapter = (id: number) => Math.floor(id / 1000);

/** A pane's verses as an edition (only those of canon chapters in `keep`, if given), with the verses they come from. */
function paneEdition(text: PaneText, withLinks: boolean, keep: ReadonlySet<number> | null): { edition: MarkEdition; rows: ReaderVerse[] } {
  const rows: ReaderVerse[] = [];
  const verses: MarkEdition['verses'][number][] = [];
  for (const { data } of text.sections) {
    const links = withLinks ? linksOf(data) : null;
    for (const v of data.verses) {
      if (keep && !v.canonIds.some((id) => keep.has(canonChapter(id)))) continue;
      rows.push(v);
      verses.push({ canonIds: v.canonIds, words: markWords(v.text, v.tokensJson, v.canonId, links) });
    }
  }
  return { edition: { code: text.source, lang: text.lang ?? '', verses }, rows };
}

/** Marks of `own` against `base`: only the verses whose canon chapters the base has loaded are compared. */
export function paneMarks(own: PaneText, base: PaneText, o: DiffOptions): { marks: EditionMarks; edition: MarkEdition; rows: ReaderVerse[] } {
  const withLinks = needsLemmas({ code: base.source, lang: base.lang ?? '' }, [{ code: own.source, lang: own.lang ?? '' }], o).length > 0;
  const b = paneEdition(base, withLinks, null);
  const covered = new Set(b.edition.verses.flatMap((v) => v.canonIds.map(canonChapter)));
  const mine = paneEdition(own, withLinks, covered);
  const marks = marksAgainstBase(b.edition, [b.edition, mine.edition], o).get(own.source)!;
  return { marks, edition: mine.edition, rows: mine.rows };
}

/** The pane that shows `base` (the primary pane first), other than `self`. */
function basePane(e: PanelEntry | undefined, base: string, self: string): PaneText | null {
  if (!e) return null;
  const ids = [...e.texts.keys()].filter((id) => id !== self).sort((a, b) => (a === 'main' ? -1 : b === 'main' ? 1 : a.localeCompare(b, undefined, { numeric: true })));
  for (const id of ids) {
    const t = e.texts.get(id)!;
    if (t.source === base) return t;
  }
  return null;
}

export interface DiffPaneInput {
  panelId: string;
  paneId: string;
  /** The pane's scroll element (where its verses are drawn). */
  scope: RefObject<HTMLElement | null>;
  /** What the pane shows (memoised; null: nothing to compare). */
  text: PaneText | null;
  diff: ReaderDiff | null;
}

/** A pane of the split view: publishes what it shows, marks it against the base pane and publishes its status. */
export function useDiffPane({ panelId, paneId, scope, text: given, diff }: DiffPaneInput): void {
  // Kept while it shows the same chapters, so a wrapper made anew neither republishes nor recomputes the marks.
  const kept = useRef(given);
  if (!sameText(kept.current, given)) kept.current = given;
  const text = kept.current;
  useLayoutEffect(() => publishPaneText(panelId, paneId, text), [panelId, paneId, text]);
  useEffect(() => () => publishPaneText(panelId, paneId, null), [panelId, paneId]);
  const sub = useMemo(() => subscribe(panelId, 'onText'), [panelId]);
  const own = diff && text && text.source !== diff.base ? text : null;
  // The base pane's text as published (never this pane's own): a new one re-renders this pane, its own publications do not.
  const base = useSyncExternalStore(sub, () => (diff && own ? basePane(panels.get(panelId), diff.base, paneId) : null));
  const result = useMemo(() => (diff && own && base && base.sections.length > 0 ? paneMarks(own, base, diff.options) : null), [diff, own, base]);

  let status: DiffStatus | null = null;
  if (diff && text) {
    if (text.source === diff.base) status = { kind: 'base' };
    else if (!base) status = { kind: 'absent' };
    else status = result ? statusOf(result.marks) : null;
  }
  const kind = status?.kind ?? null;
  const count = status && 'count' in status ? status.count : null;
  useEffect(() => {
    publishStatus(panelId, paneId, kind === null ? null : ((count === null ? { kind } : { kind, count }) as DiffStatus));
  }, [panelId, paneId, kind, count]);
  useEffect(() => () => publishStatus(panelId, paneId, null), [panelId, paneId]);

  const m = result?.marks;
  usePainter(`${panelId}#${paneId}`, scope, m?.mode === 'word' || m?.mode === 'lemma', result, (root) => {
    const out: Painted = { word: [], lemma: [] };
    if (!result || (result.marks.mode !== 'word' && result.marks.mode !== 'lemma')) return out;
    const verses = result.rows.map((v) => ({ canon: v.canonIds[0] ?? v.canonId, verse: v.verse, text: v.text }));
    out[result.marks.mode] = rangesOf(root, '', verses, result.edition.verses.map((v) => v.words), result.marks.marks);
    return out;
  });
}
