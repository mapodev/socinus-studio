/**
 * Selections that touch protected text (CLAUDE.md "Content protection"; QA round 2, finding 1).
 *
 * Protected text is shown unselectable (`user-select: none`) and its own containers cancel copy, cut
 * and drag, but those handlers fire only when the event starts inside them. A selection that starts
 * in free text and ends in free text further down the document (main reader → split pane 3, one
 * dock panel → another) still spans every protected container between them, and the web view's
 * copy or drag of that selection serializes all of it, `user-select` or not. This guard refuses
 * them for the whole window: a copy, cut or drag of a selection that touches protected text is
 * cancelled (nothing reaches the clipboard or the drag). Copying protected text goes through the
 * export guard (`src-tauri/src/guard/`), never through the web view.
 *
 * Text fields and editors are left alone: a field copies its own value, and an editor serializes
 * its document itself (embedded quotes travel as references, `isOwnText` in `live/content/drag.ts`).
 */

/**
 * Containers of protected text: `.protected` (reader and parallel columns of protected editions,
 * work panes of the split view, compare columns, embeds, the quick preview …), the work panel's
 * text and its footnote/glossary popover, and the unselectable work excerpts of the guide, the home
 * page and the reading plans. New views of protected text mark their container `.protected`.
 */
export const PROTECTED_TEXT = '.protected, .work-text, .work-popover, .gd-excerpt, .today-excerpt, .plan-pairing';

const EDITOR = '[contenteditable]:not([contenteditable="false"])';

const elementOf = (n: Node | null): Element | null => (n instanceof Element ? n : (n?.parentElement ?? null));

/** Whether `range` covers a character of `el` (a triple click ends a selection at the start of the next block). */
function coversText(range: Range, el: Element): boolean {
  if (!range.intersectsNode(el)) return false;
  const part = el.ownerDocument.createRange();
  part.selectNodeContents(el);
  if (range.compareBoundaryPoints(Range.START_TO_START, part) > 0) part.setStart(range.startContainer, range.startOffset);
  if (range.compareBoundaryPoints(Range.END_TO_END, part) < 0) part.setEnd(range.endContainer, range.endOffset);
  return part.toString() !== '';
}

/** Whether `range` lies in a container of protected text or covers any of its text. */
export function touchesProtected(range: Range): boolean {
  const common = elementOf(range.commonAncestorContainer);
  if (!common) return false;
  if (common.closest(PROTECTED_TEXT)) return true;
  for (const el of common.querySelectorAll(PROTECTED_TEXT)) if (coversText(range, el)) return true;
  return false;
}

/** Whether `range` lies inside one editor (it serializes its own content). */
export function insideEditor(range: Range): boolean {
  return elementOf(range.commonAncestorContainer)?.closest(EDITOR) != null;
}

const isField = (t: EventTarget | null): boolean => t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement;

/** The document's selection as a range, when it is not collapsed. */
function selected(doc: Document): Range | null {
  const sel = doc.getSelection();
  return sel && !sel.isCollapsed && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
}

/**
 * The selected text for a view's "Copy Selection": trimmed, when the selection starts inside
 * `within` and touches no protected text; undefined otherwise.
 */
export function selectionTextIn(within: Node | null | undefined, doc: Document = document): string | undefined {
  const sel = doc.getSelection();
  if (!within || !sel || sel.isCollapsed || sel.rangeCount === 0 || !sel.anchorNode || !within.contains(sel.anchorNode)) return undefined;
  if (touchesProtected(sel.getRangeAt(0))) return undefined;
  return sel.toString().trim() || undefined;
}

/**
 * Whether a copy, cut or drag (`kind`) with event target `target` would carry protected text
 * through the web view: the selection touches protected text, is not inside an editor and is what
 * the event carries (a drag carries the selection only when it starts inside it; else it drags an
 * element, whose own handler fills the drag).
 */
export function refusesSelection(doc: Document, target: EventTarget | null, kind: 'copy' | 'drag'): boolean {
  if (isField(target)) return false;
  const range = selected(doc);
  if (!range || insideEditor(range)) return false;
  if (kind === 'drag' && !(target instanceof Node && range.intersectsNode(target))) return false;
  return touchesProtected(range);
}

/**
 * Workspace windows: cancels copy, cut and drags of selections that touch protected text (capture
 * phase, before any panel's handler). A press on a draggable element (a tab, a row, a slide) inside
 * such a selection drops the selection, so that the element can be dragged and the web view has no
 * selected text to put on the drag. Returns the cleanup.
 */
export function installSelectionGuard(doc: Document): () => void {
  const onClip = (e: ClipboardEvent) => {
    if (refusesSelection(doc, e.target, 'copy')) e.preventDefault();
  };
  const onDrag = (e: DragEvent) => {
    if (refusesSelection(doc, e.target, 'drag')) e.preventDefault();
  };
  const onPress = (e: MouseEvent) => {
    if (e.button !== 0 || !elementOf(e.target as Node | null)?.closest('[draggable="true"]')) return;
    if (refusesSelection(doc, e.target, 'drag')) doc.getSelection()?.removeAllRanges();
  };
  doc.addEventListener('copy', onClip, true);
  doc.addEventListener('cut', onClip, true);
  doc.addEventListener('dragstart', onDrag, true);
  doc.addEventListener('mousedown', onPress, true);
  return () => {
    doc.removeEventListener('copy', onClip, true);
    doc.removeEventListener('cut', onClip, true);
    doc.removeEventListener('dragstart', onDrag, true);
    doc.removeEventListener('mousedown', onPress, true);
  };
}
