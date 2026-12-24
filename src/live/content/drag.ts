/**
 * Dragging studio content onto the "On air" dock and the Live Studio window (package S9,
 * docs/livestream/PLAN.md §13.3 "Dragging"). The source side, in workspace windows; `drop.ts` is
 * the other end.
 *
 * - **Payload**: JSON `{ v: 1, entries, hint? }` under `LIVE_ITEM_MIME`. Entries are run entries
 *   (`RunItem`s) cleaned with the show's cleaners and without `group` (a dragged entry stands alone:
 *   with its document's group it would replace that document's entries). Never protected text: a
 *   quote travels as its reference (PLAN §13.4 no. 1). The drop side cleans them again.
 * - **HTML5** (macOS, Linux): `startLiveDrag(event, entries, label)` from a handle's `dragstart`.
 *   The payload crosses windows of the app (same origin), so the Live Studio window takes it too.
 * - **Pointer** (Windows, where the file-drop handler keeps HTML5 drops away from the page, as for
 *   tabs in `tabDrag.ts`): `startPointerDrag` follows the pointer with a chip and drops onto
 *   `[data-live-drop]` targets of the same window (the dock), which get `livedrop` events.
 * - **Selections and other in-app drags**: `installLiveDragSources` gives a drag of selected text a
 *   payload when it can go on air — verses of a reader (`data-ctx="verse"`, the edition from
 *   `data-version` or `data-live-edition`), typed passages, or own text from a text field or an
 *   editor (a text card). Other drags get nothing: text a panel only shows (a guarded excerpt, a
 *   work, a search hit) is refused on the drop side, which takes plain text as passages only.
 *   WebKit fills a drag's own data only after `dragstart` and only when the page wrote none, so the
 *   text is read from the page, and a drag given a payload gets its text written here as well: the
 *   selected verses' own text (or the typed passages, or the own text), never the range's other
 *   content and never its HTML (QA2 #1: a range also spans whatever lies between its ends, a work
 *   pane of the split view or another dock panel included). A selection that touches protected text
 *   gets nothing and is not dragged at all (`app/selectionGuard.ts`, which also refuses its copy).
 */
import { insideEditor, touchesProtected } from '../../app/selectionGuard';
import { parseTypedReferences } from '../../core/bibleref/typed';
import type { DisplayLang } from '../../core/bibleref/types';
import { cleanRunItem, MAX_QUOTE_REFS, MAX_RUN_RANGES, MAX_TEXT, newId, type RunItem, type RunText, type RunVerse } from '../scene/model';
import { verseEntry } from './send';
import './drag.css';

/** Run entries dragged from Studio (JSON `{ v: 1, entries, hint? }`). */
export const LIVE_ITEM_MIME = 'application/x-socinus-live-item';
/** Most entries one drag carries. */
export const MAX_DRAG_ENTRIES = 50;
/** Longest payload (bytes of JSON). */
export const MAX_DRAG_BYTES = 256 * 1024;
/** Longest text read as a list of passages. */
export const MAX_PASSAGE_TEXT = 300;
/** Pointer drags start after this many pixels. */
export const POINTER_THRESHOLD = 4;
/** Event a `[data-live-drop]` target gets during a pointer drag (`LiveDropDetail`). */
export const LIVE_DROP_EVENT = 'livedrop';
/** Window event while a pointer drag runs (`{ active: boolean }`), so targets can show themselves. */
export const LIVE_DRAG_STATE_EVENT = 'livedragstate';

/** Why a drag carries no entries: the drop side says so instead of doing nothing. */
export type DragHint = 'saveDeck';

/** What a drag carries. */
export interface LiveDrag {
  entries: RunItem[];
  hint: DragHint | null;
}

export interface LiveDropDetail {
  phase: 'enter' | 'move' | 'leave' | 'drop';
  /** The element under the pointer (inside the target). */
  el: Element | null;
  /** Only with `drop`. */
  drag?: LiveDrag;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const utf8 = new TextEncoder();

/** Cleaned entries of a drag: at most `MAX_DRAG_ENTRIES`, `MAX_QUOTE_REFS` quotes, none with a group. */
export function cleanDragEntries(raw: unknown): RunItem[] {
  if (!Array.isArray(raw)) return [];
  const out: RunItem[] = [];
  let quotes = 0;
  for (const e of raw) {
    if (out.length >= MAX_DRAG_ENTRIES) break;
    const item = cleanRunItem(e);
    if (!item) continue;
    if (item.kind === 'quote' && ++quotes > MAX_QUOTE_REFS) continue;
    const { group: _group, ...loose } = item;
    out.push(loose as RunItem);
  }
  return out;
}

/** The payload of `entries` (null: nothing to drag, or too large). */
export function encodeLiveDrag(entries: readonly RunItem[], hint: DragHint | null = null): string | null {
  const clean = cleanDragEntries(entries);
  if (clean.length === 0 && !hint) return null;
  const json = JSON.stringify(hint ? { v: 1, entries: clean, hint } : { v: 1, entries: clean });
  return utf8.encode(json).length <= MAX_DRAG_BYTES ? json : null;
}

/** A payload read back (from another window: checked like any message), or null. */
export function decodeLiveDrag(raw: string): LiveDrag | null {
  if (!raw || raw.length > MAX_DRAG_BYTES) return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObj(v) || v.v !== 1) return null;
  const entries = cleanDragEntries(v.entries);
  const hint: DragHint | null = v.hint === 'saveDeck' ? 'saveDeck' : null;
  return entries.length > 0 || hint ? { entries, hint } : null;
}

/** Puts the payload on a drag (leaves its allowed effects alone); false when there is nothing. */
export function attachLiveDrag(dt: DataTransfer, entries: readonly RunItem[], hint: DragHint | null = null): boolean {
  const json = encodeLiveDrag(entries, hint);
  if (!json) return false;
  try {
    dt.setData(LIVE_ITEM_MIME, json);
    return true;
  } catch {
    // Not in a dragstart (the data store is read-only then).
    return false;
  }
}

/** The chip that follows a drag: the entry's label with a dot. */
function chip(label: string, doc: Document): HTMLElement {
  const el = doc.createElement('div');
  el.className = 'live-drag-chip';
  el.setAttribute('aria-hidden', 'true');
  const dot = doc.createElement('span');
  dot.className = 'live-drag-chip-dot';
  const text = doc.createElement('span');
  text.className = 'live-drag-chip-label';
  text.textContent = Array.from(label).slice(0, 60).join('');
  el.append(dot, text);
  return el;
}

/**
 * Starts an HTML5 drag of run entries from a handle's `dragstart` (macOS, Linux): the payload, a
 * copy effect and a chip with `label` as the drag image. False when there is nothing to drag.
 */
export function startLiveDrag(e: DragEvent, entries: readonly RunItem[], label: string, hint: DragHint | null = null): boolean {
  const dt = e.dataTransfer;
  if (!dt || !attachLiveDrag(dt, entries, hint)) return false;
  dt.effectAllowed = 'copy';
  const doc = (e.target instanceof Node && e.target.ownerDocument) || document;
  if (label && typeof dt.setDragImage === 'function') {
    const img = chip(label, doc);
    img.classList.add('is-image');
    doc.body.append(img);
    dt.setDragImage(img, 14, 14);
    // The system copies the picture at once; the element can go.
    setTimeout(() => img.remove(), 0);
  }
  return true;
}

/** The innermost `[data-live-drop]` target under a point, and the element there. */
function targetAt(doc: Document, x: number, y: number): { target: HTMLElement | null; el: Element | null } {
  const el = typeof doc.elementFromPoint === 'function' ? doc.elementFromPoint(x, y) : null;
  return { target: el?.closest<HTMLElement>('[data-live-drop]') ?? null, el };
}

function emit(target: HTMLElement, detail: LiveDropDetail): void {
  target.dispatchEvent(new CustomEvent<LiveDropDetail>(LIVE_DROP_EVENT, { detail }));
}

export interface PointerDragOptions {
  /** Read once, when the drag starts. */
  entries: () => readonly RunItem[];
  label: string;
  hint?: () => DragHint | null;
  /** The pointer moved far enough: a drag runs (a click must not follow). */
  onStart?: () => void;
}

/**
 * A pointer drag of run entries (Windows) from a handle's `pointerdown`: after `POINTER_THRESHOLD`
 * pixels a chip follows the pointer, the `[data-live-drop]` target under it gets `livedrop`
 * events (`enter`, `move`, `leave`), and releasing over it delivers `drop` with the entries.
 * Escape and `pointercancel` cancel. Returns the cleanup (cancels a running drag).
 */
export function startPointerDrag(down: PointerEvent, o: PointerDragOptions): () => void {
  const doc = (down.target instanceof Node && down.target.ownerDocument) || document;
  const win = doc.defaultView ?? window;
  const x0 = down.clientX;
  const y0 = down.clientY;
  let started = false;
  let ghost: HTMLElement | null = null;
  let over: HTMLElement | null = null;
  let drag: LiveDrag | null = null;

  const place = (x: number, y: number) => {
    if (ghost) ghost.style.transform = `translate(${Math.round(x + 12)}px, ${Math.round(y + 10)}px)`;
  };
  const start = (): boolean => {
    const h = o.hint?.() ?? null;
    const clean = cleanDragEntries(o.entries());
    if (clean.length === 0 && !h) return false;
    drag = { entries: clean, hint: h };
    started = true;
    o.onStart?.();
    ghost = chip(o.label, doc);
    ghost.classList.add('is-pointer');
    doc.body.append(ghost);
    doc.documentElement.classList.add('live-pointer-dragging');
    win.dispatchEvent(new CustomEvent(LIVE_DRAG_STATE_EVENT, { detail: { active: true } }));
    return true;
  };
  const leave = () => {
    if (over) emit(over, { phase: 'leave', el: null });
    over = null;
  };
  const stop = () => {
    win.removeEventListener('pointermove', onMove, true);
    win.removeEventListener('pointerup', onUp, true);
    win.removeEventListener('pointercancel', onCancel, true);
    win.removeEventListener('keydown', onKey, true);
    win.removeEventListener('blur', cancel);
    doc.removeEventListener('dragstart', noNativeDrag, true);
    if (!started) return;
    started = false;
    ghost?.remove();
    ghost = null;
    doc.documentElement.classList.remove('live-pointer-dragging');
    win.dispatchEvent(new CustomEvent(LIVE_DRAG_STATE_EVENT, { detail: { active: false } }));
  };
  const onMove = (e: PointerEvent) => {
    if (e.pointerId !== down.pointerId) return;
    // The button is up although no pointerup came (released outside the window): no drop.
    if (typeof e.buttons === 'number' && (e.buttons & 1) === 0) return cancel();
    if (!started) {
      if (Math.hypot(e.clientX - x0, e.clientY - y0) < POINTER_THRESHOLD) return;
      if (!start()) return stop();
    }
    e.preventDefault();
    place(e.clientX, e.clientY);
    const { target, el } = targetAt(doc, e.clientX, e.clientY);
    if (target !== over) {
      leave();
      over = target;
      if (over) emit(over, { phase: 'enter', el });
    } else if (over) emit(over, { phase: 'move', el });
  };
  const onUp = (e: PointerEvent) => {
    if (e.pointerId !== down.pointerId) return;
    if (started && drag) {
      const { target, el } = targetAt(doc, e.clientX, e.clientY);
      if (over && over !== target) leave();
      if (target) emit(target, { phase: 'drop', el, drag });
      over = null;
    }
    stop();
  };
  const cancel = () => {
    leave();
    stop();
  };
  const onCancel = (e: PointerEvent) => {
    if (e.pointerId === down.pointerId) cancel();
  };
  // A draggable row around the handle would start a native drag (and cancel the pointer).
  const noNativeDrag = (e: DragEvent) => e.preventDefault();
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !started) return;
    e.preventDefault();
    e.stopPropagation();
    leave();
    stop();
  };
  win.addEventListener('pointermove', onMove, true);
  win.addEventListener('pointerup', onUp, true);
  win.addEventListener('pointercancel', onCancel, true);
  win.addEventListener('keydown', onKey, true);
  win.addEventListener('blur', cancel);
  doc.addEventListener('dragstart', noNativeDrag, true);
  return cancel;
}

// ---------------------------------------------------------------------------------------------
// Text and selections.

/** What is left of a passage list after its references: separators only. */
const SEPARATORS = /^[\s;,.:/+&\-–—]*$/u;

/**
 * The passages of a text that is nothing but a list of references ("Joh 3,16", "Rom 8:28; 1 Cor
 * 13"), as run-sheet pairs (one per reference, at most `MAX_RUN_RANGES`), or null for prose.
 * Book names of all three languages are read, as in passage fields (`parseTypedReferences`).
 */
export function passagePairs(text: string, lang: DisplayLang): [number, number][] | null {
  const t = text.trim();
  if (!t || t.length > MAX_PASSAGE_TEXT) return null;
  const out: [number, number][] = [];
  for (const part of t.split(/[;\n]+/)) {
    if (!part.trim()) continue;
    const refs = parseTypedReferences(part, lang).sort((a, b) => a.start - b.start);
    if (refs.length === 0) return null;
    let rest = '';
    let at = 0;
    for (const r of refs) {
      if (r.start < at) continue;
      rest += part.slice(at, r.start);
      at = r.end;
    }
    rest += part.slice(at);
    if (!SEPARATORS.test(rest)) return null;
    for (const r of refs) {
      const from = Math.min(r.canonFrom, r.canonTo);
      const to = Math.max(r.canonFrom, r.canonTo);
      // One book per entry (the run sheet's ranges stay in a book).
      if (from <= 0 || Math.floor(from / 1_000_000) !== Math.floor(to / 1_000_000)) continue;
      if (!out.some(([a, b]) => a === from && b === to)) out.push([from, to]);
    }
  }
  return out.length > 0 ? out.slice(0, MAX_RUN_RANGES) : null;
}

/** Verse entries of a passage list (one per passage), none for prose or without an edition. */
export function passageEntries(text: string, lang: DisplayLang, edition: string): RunVerse[] {
  const pairs = passagePairs(text, lang);
  if (!pairs || !edition) return [];
  return pairs.map((pair) => ({ id: newId(), kind: 'verse', ranges: [pair], edition }));
}

/** A text card of own text (whitespace tidied, at most `MAX_TEXT` characters), or null. */
export function textEntry(text: string): RunText | null {
  const tidy = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/[ \t ]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!tidy) return null;
  const chars = Array.from(tidy);
  const body = chars.length > MAX_TEXT ? `${chars.slice(0, MAX_TEXT - 1).join('').trimEnd()}…` : tidy;
  return { id: newId(), kind: 'text', title: '', text: body, source: '' };
}

const elementOf = (t: EventTarget | null): Element | null => (t instanceof Element ? t : t instanceof Node ? t.parentElement : null);

/** Parts of an editor that show text the user did not write there (embedded verses, quotes, dossiers). */
const EMBEDDED = '[contenteditable="false"], [data-verse-embed], [data-dossier-embed], [data-anchor]';

/**
 * Is the dragged text the user's own: from a text field the user can edit or an editor, with
 * nothing embedded in it? Read-only and disabled fields only show text (as in the Live Studio's own
 * check, `CanvasEditor`).
 */
export function isOwnText(target: Element, range: Range | null): boolean {
  if (target.closest(EMBEDDED)) return false;
  if (target instanceof HTMLTextAreaElement) return !target.readOnly && !target.disabled;
  if (target instanceof HTMLInputElement) return !target.readOnly && !target.disabled && ['text', 'search', ''].includes(target.type);
  const editor = target.closest('[contenteditable]:not([contenteditable="false"])');
  if (!editor) return false;
  if (!range) return true;
  if (!editor.contains(range.commonAncestorContainer)) return false;
  return range.cloneContents().querySelector(EMBEDDED) === null;
}

/** The part of `el`'s text inside `range`. */
function textIn(range: Range, el: Element): string {
  const inner = el.ownerDocument.createRange();
  inner.selectNodeContents(el);
  if (range.compareBoundaryPoints(Range.START_TO_START, inner) > 0) inner.setStart(range.startContainer, range.startOffset);
  if (range.compareBoundaryPoints(Range.END_TO_END, inner) < 0) inner.setEnd(range.endContainer, range.endOffset);
  return inner.collapsed ? '' : inner.toString();
}

/** The part of `el`'s text inside `range` is not blank. */
const selectedIn = (range: Range, el: Element): boolean => textIn(range, el).trim() !== '';

const editionOf = (el: Element): string | null =>
  el.closest<HTMLElement>('[data-version]')?.dataset.version ?? el.closest<HTMLElement>('[data-live-edition]')?.dataset.liveEdition ?? null;

/**
 * The verses of a reader a selection covers (`data-ctx="verse"` with `data-canon`), in the edition
 * of the first one (parallel columns name theirs with `data-version`, the reader with
 * `data-live-edition`); null when it covers none or the edition is unknown.
 */
export function selectionVerses(range: Range): { edition: string; canonIds: number[] } | null {
  const v = coveredVerses(range);
  return v ? { edition: v.edition, canonIds: v.els.map((el) => Number(el.dataset.canon)) } : null;
}

/** The verse elements behind `selectionVerses` (the first one's edition, valid canon ids only). */
function coveredVerses(range: Range): { edition: string; els: HTMLElement[] } | null {
  const common = elementOf(range.commonAncestorContainer);
  if (!common) return null;
  const own = common.closest<HTMLElement>('[data-ctx="verse"][data-canon]');
  const verses = own ? [own] : [...common.querySelectorAll<HTMLElement>('[data-ctx="verse"][data-canon]')].filter((el) => range.intersectsNode(el) && selectedIn(range, el));
  const first = verses[0];
  const edition = first ? editionOf(first) : null;
  if (!first || !edition) return null;
  const els = verses.filter((el) => editionOf(el) === edition && Number.isInteger(Number(el.dataset.canon)) && Number(el.dataset.canon) > 0);
  return els.length > 0 ? { edition, els } : null;
}

/** The selected part of each verse, in order: the only text a verse drag carries. */
const versesText = (range: Range, els: readonly HTMLElement[]): string =>
  els
    .map((el) => textIn(range, el).replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join(' ');

export interface SourceContext {
  /** Language for book names of typed passages. */
  lang: () => DisplayLang;
  /** Edition of typed passages (the default Bible). */
  edition: () => string;
}

/** What an in-app drag (not one of a live handle) can carry, with the text it drags. */
export interface DragSource {
  entries: RunItem[];
  /**
   * The text the drag carries as `text/plain`, read from the page: the selected verses' text, the
   * typed passages, or the own text of a field or editor ('' when there are no entries).
   */
  text: string;
  /** The selection touches protected text: no payload, and the drag is cancelled. */
  refused?: true;
}

/** The selected text of a field, or ''. */
function fieldText(el: HTMLInputElement | HTMLTextAreaElement): string {
  try {
    const { selectionStart: a, selectionEnd: b } = el;
    return a !== null && b !== null && b > a ? el.value.slice(a, b) : '';
  } catch {
    return '';
  }
}

/**
 * The entries an in-app drag (not one of a live handle) can carry: the verses of a reader under
 * the selection, typed passages, or own text as a text card. No entries for anything else (text a
 * panel only shows never becomes a card), and none for a selection that touches protected text
 * (`refused`).
 */
export function dragSourceEntries(e: DragEvent, ctx: SourceContext): DragSource {
  const none: DragSource = { entries: [], text: '' };
  const target = elementOf(e.target);
  if (!e.dataTransfer || !target) return none;
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
    const text = fieldText(target);
    const passages = passageEntries(text, ctx.lang(), ctx.edition());
    if (passages.length > 0) return { entries: passages, text };
    const card = isOwnText(target, null) ? textEntry(text) : null;
    return card ? { entries: [card], text } : none;
  }
  const sel = target.ownerDocument.getSelection();
  const range = sel && !sel.isCollapsed && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
  // The selection is what is dragged only when the drag starts inside it (else it is an element).
  if (!range || !(e.target instanceof Node) || !range.intersectsNode(e.target)) return none;
  // An editor's embeds are its own business (`isOwnText` keeps them out of cards).
  if (!insideEditor(range) && touchesProtected(range)) return { ...none, refused: true };
  const v = coveredVerses(range);
  if (v) return { entries: [verseEntry(v.edition, v.els.map((el) => Number(el.dataset.canon)))], text: versesText(range, v.els) };
  const selectedText = sel?.toString() ?? '';
  // Nothing but references (checked by `passagePairs`): the text is those references.
  const passages = passageEntries(selectedText, ctx.lang(), ctx.edition());
  if (passages.length > 0) return { entries: passages, text: selectedText.trim() };
  // Own text: the range lies in one editor, with nothing embedded in it.
  const card = isOwnText(target, range) ? textEntry(selectedText) : null;
  return card ? { entries: [card], text: selectedText } : none;
}

/**
 * Workspace windows: gives selections and other in-app drags their payload (`dragSourceEntries`)
 * after the source's own handler ran. A drag that gets none is left alone (WebKit then fills its
 * data as usual). Returns the cleanup.
 */
export function installLiveDragSources(doc: Document, ctx: SourceContext): () => void {
  const onStart = (e: DragEvent) => {
    const dt = e.dataTransfer;
    if (!dt || e.defaultPrevented || Array.from(dt.types).includes(LIVE_ITEM_MIME)) return;
    const src = dragSourceEntries(e, ctx);
    if (src.refused) {
      // Also cancelled by the selection guard; here too, should a window lack it.
      e.preventDefault();
      return;
    }
    if (src.entries.length === 0) return;
    try {
      // Once the page writes anything, WebKit adds none of the selection's data: write the text
      // here, built from the verses or own text only. WebView2 may have filled the selection's own
      // text and HTML already: those are replaced (an HTML copy of the range is never written).
      dt.setData('text/plain', src.text);
      if (Array.from(dt.types).includes('text/html')) dt.clearData('text/html');
      attachLiveDrag(dt, src.entries);
    } catch {
      // A drag whose data cannot be written (not in dragstart): nothing to add.
    }
  };
  doc.addEventListener('dragstart', onStart);
  return () => doc.removeEventListener('dragstart', onStart);
}
