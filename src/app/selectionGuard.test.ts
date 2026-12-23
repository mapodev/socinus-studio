// @vitest-environment happy-dom
/**
 * Selections that touch protected text (QA round 2, finding 1): a selection from free text into
 * free text further down spans every protected view between them (a work pane of the split view,
 * another dock panel); its copy, cut and drag carry nothing, and "Copy Selection" offers nothing.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { installSelectionGuard, refusesSelection, selectionTextIn, touchesProtected } from './selectionGuard';

const stops: (() => void)[] = [];

afterEach(() => {
  stops.splice(0).forEach((stop) => stop());
  document.body.innerHTML = '';
  document.getSelection()?.removeAllRanges();
});

/** Main reader | work pane | companion pane, in DOM order as the split view builds them. */
function splitView(): { main: HTMLElement; work: HTMLElement; p3: HTMLElement } {
  document.body.innerHTML = [
    '<div class="rd-scroll" data-live-edition="KJV" id="main"><span data-ctx="verse" data-canon="45003023"><span class="t">For all have sinned.</span></span></div>',
    '<div class="sv-root">',
    '<div class="work-scroll rd-scroll protected sv-work-scroll" id="work"><div class="work-text"><p class="wb">SECRET WORK SECTION</p></div></div>',
    '<div class="rd-scroll sv-scroll" data-live-edition="KJV" id="p3"><span data-ctx="verse" data-canon="45003024"><span class="t">Being justified freely.</span></span></div>',
    '</div>',
  ].join('');
  const q = (id: string) => document.getElementById(id)!;
  return { main: q('main'), work: q('work'), p3: q('p3') };
}

function select(start: Node, startOffset: number, end: Node, endOffset: number): Range {
  const r = document.createRange();
  r.setStart(start, startOffset);
  r.setEnd(end, endOffset);
  const sel = document.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
  return r;
}

const textOf = (el: Element) => el.querySelector('.t, .wb')!.firstChild!;

function fire(target: EventTarget, type: 'copy' | 'cut' | 'dragstart'): Event {
  const e = new Event(type, { bubbles: true, cancelable: true });
  target.dispatchEvent(e);
  return e;
}

describe('touchesProtected', () => {
  it('sees a range that spans, starts in or stays out of protected text', () => {
    const { main, work, p3 } = splitView();
    expect(touchesProtected(select(textOf(main), 0, textOf(p3), 5))).toBe(true);
    expect(touchesProtected(select(textOf(work), 0, textOf(work), 6))).toBe(true);
    expect(touchesProtected(select(textOf(main), 0, textOf(main), 8))).toBe(false);
    expect(touchesProtected(select(textOf(p3), 2, textOf(p3), 9))).toBe(false);
  });

  it('knows the work panel, its popover and the unselectable excerpts as protected', () => {
    for (const cls of ['work-text', 'work-popover', 'gd-excerpt', 'today-excerpt', 'plan-pairing', 'cmp-text protected']) {
      document.body.innerHTML = `<p id="a">Free before</p><div class="${cls}"><span>Guarded</span></div><p id="b">Free after</p>`;
      const r = select(document.getElementById('a')!.firstChild!, 0, document.getElementById('b')!.firstChild!, 4);
      expect(touchesProtected(r), cls).toBe(true);
    }
  });
});

describe('a selection that only reaches the edge of protected text', () => {
  // A triple click selects up to the start of the next block: no character of it.
  it('does not touch it; one character does', () => {
    stops.push(installSelectionGuard(document));
    document.body.innerHTML = '<p id="a">Free before</p><div class="work-text" id="w"><p id="s">Guarded</p></div><p id="b">Free after</p>';
    const text = (id: string) => document.getElementById(id)!.firstChild!;
    const w = document.getElementById('w')!;
    for (const [node, offset] of [[w, 0], [document.getElementById('s')!, 0], [text('s'), 0]] as const) {
      expect(touchesProtected(select(text('a'), 0, node, offset))).toBe(false);
      expect(fire(text('a'), 'copy').defaultPrevented).toBe(false);
      expect(selectionTextIn(document.getElementById('a'))).toBe('Free before');
    }
    expect(touchesProtected(select(text('s'), 7, text('b'), 4))).toBe(false);
    for (const r of [select(text('a'), 0, text('s'), 1), select(text('s'), 6, text('b'), 4), select(text('a'), 0, w, 1)]) {
      expect(touchesProtected(r)).toBe(true);
    }
    // Within protected text everything stays refused.
    expect(touchesProtected(select(w, 0, text('s'), 0))).toBe(true);
  });
});

describe('the guard of a workspace window', () => {
  it('lets a row, tab or slide inside such a selection be dragged: the press drops the selection first', () => {
    stops.push(installSelectionGuard(document));
    const { main, work, p3 } = splitView();
    const row = document.createElement('div');
    row.setAttribute('draggable', 'true');
    row.innerHTML = '<span>Bookmark</span>';
    work.after(row);
    const press = (target: Element) => target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
    // Never the selection itself: without the press, and when the selected text is what is dragged.
    select(textOf(main), 0, textOf(p3), 5);
    expect(fire(row, 'dragstart').defaultPrevented).toBe(true);
    press(main.querySelector('.t')!);
    expect(document.getSelection()!.isCollapsed).toBe(false);
    expect(fire(textOf(main), 'dragstart').defaultPrevented).toBe(true);
    press(row.querySelector('span')!);
    expect(document.getSelection()!.toString()).toBe('');
    expect(fire(row, 'dragstart').defaultPrevented).toBe(false);
    // A free selection is left as it is.
    select(textOf(p3), 0, textOf(p3), 5);
    press(row);
    expect(document.getSelection()!.toString()).toBe('Being');
  });

  it('cancels copy, cut and drag of a selection that runs across a work pane', () => {
    stops.push(installSelectionGuard(document));
    const { main, p3 } = splitView();
    select(textOf(main), 0, textOf(p3), 5);
    expect(fire(textOf(main), 'copy').defaultPrevented).toBe(true);
    expect(fire(document.body, 'cut').defaultPrevented).toBe(true);
    expect(fire(textOf(main), 'dragstart').defaultPrevented).toBe(true);
  });

  it('leaves free selections, element drags, fields and editors alone', () => {
    stops.push(installSelectionGuard(document));
    const { main, work, p3 } = splitView();
    select(textOf(main), 0, textOf(main), 8);
    expect(fire(textOf(main), 'copy').defaultPrevented).toBe(false);
    expect(fire(textOf(main), 'dragstart').defaultPrevented).toBe(false);
    // A drag that starts outside the selection drags an element, not the selection.
    select(textOf(main), 0, textOf(p3), 5);
    const handle = document.createElement('span');
    handle.draggable = true;
    document.body.append(handle);
    expect(fire(handle, 'dragstart').defaultPrevented).toBe(false);
    // A field copies its own value.
    const area = document.createElement('textarea');
    document.body.append(area);
    expect(fire(area, 'copy').defaultPrevented).toBe(false);
    // An editor serializes its own content (a protected embed travels as its reference).
    const editor = document.createElement('div');
    editor.setAttribute('contenteditable', 'true');
    editor.innerHTML = '<p>Mine</p><div class="verse-embed dossier-embed protected" contenteditable="false">Guarded</div><p>Also mine</p>';
    document.body.append(editor);
    const ps = editor.querySelectorAll('p');
    select(ps[0]!.firstChild!, 0, ps[1]!.firstChild!, 4);
    expect(fire(ps[0]!.firstChild!, 'copy').defaultPrevented).toBe(false);
    expect(refusesSelection(document, ps[0]!.firstChild!, 'drag')).toBe(false);
    // Inside the work pane the pane's own handlers cancel as before; the guard does too.
    select(textOf(work), 0, textOf(work), 6);
    expect(fire(textOf(work), 'copy').defaultPrevented).toBe(true);
  });

  it('stops with its cleanup', () => {
    const stop = installSelectionGuard(document);
    const { main, p3 } = splitView();
    select(textOf(main), 0, textOf(p3), 5);
    stop();
    expect(fire(textOf(main), 'copy').defaultPrevented).toBe(false);
  });
});

describe('"Copy Selection" of a view', () => {
  it('offers the selected text, never when the selection runs into protected text', () => {
    const { main, p3 } = splitView();
    select(textOf(main), 0, textOf(main), 7);
    expect(selectionTextIn(main)).toBe('For all');
    select(textOf(main), 0, textOf(p3), 5);
    expect(selectionTextIn(main)).toBeUndefined();
    // Only a selection that starts in the view.
    select(textOf(p3), 0, textOf(p3), 5);
    expect(selectionTextIn(main)).toBeUndefined();
    expect(selectionTextIn(null)).toBeUndefined();
  });
});
