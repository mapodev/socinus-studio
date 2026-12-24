// @vitest-environment happy-dom
/**
 * Dragging studio content (package S9): the payload (cleaned, no protected text, no group, bounded),
 * passages typed as text, own text as a card, verses under a reader selection (text read from the
 * page, as WebKit gives none during dragstart), drags left untouched, and pointer drags for Windows.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RunItem } from '../scene/model';
import {
  cleanDragEntries,
  decodeLiveDrag,
  dragSourceEntries,
  encodeLiveDrag,
  installLiveDragSources,
  isOwnText,
  LIVE_DRAG_STATE_EVENT,
  LIVE_DROP_EVENT,
  LIVE_ITEM_MIME,
  MAX_DRAG_BYTES,
  MAX_DRAG_ENTRIES,
  passageEntries,
  passagePairs,
  selectionVerses,
  startLiveDrag,
  startPointerDrag,
  textEntry,
  type LiveDropDetail,
} from './drag';

/** A data store as a dragstart has it (read/write). */
function fakeTransfer(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    effectAllowed: 'all',
    dropEffect: 'none',
    get types() {
      return [...data.keys()];
    },
    setData: (type: string, value: string) => void data.set(type, value),
    getData: (type: string) => data.get(type) ?? '',
    setDragImage: vi.fn(),
  };
}

function dragstart(target: EventTarget, dt: ReturnType<typeof fakeTransfer>): DragEvent {
  const e = new Event('dragstart', { bubbles: true, cancelable: true }) as DragEvent;
  Object.defineProperty(e, 'dataTransfer', { value: dt });
  target.dispatchEvent(e);
  return e;
}

const ctx = { lang: () => 'de' as const, edition: () => 'LUT1912' };

const stops: (() => void)[] = [];

afterEach(() => {
  stops.splice(0).forEach((stop) => stop());
  document.body.innerHTML = '';
  document.getSelection()?.removeAllRanges();
});

describe('payload', () => {
  it('cleans entries: quote text dropped, group dropped, broken entries left out', () => {
    const json = encodeLiveDrag([
      { id: 'q1', kind: 'quote', workId: 3, blockId: 9, start: 0, end: 40, author: 'Socinus', work: 'Praelectiones', text: 'PROTECTED' } as never,
      { id: 'p1', kind: 'point', number: '1', title: 'Grace', sub: '', group: { docId: 'sermon:4', cueId: 'c1', title: 'S', plannedS: 60 }, notes: 'say slowly' } as never,
      { id: 'bad', kind: 'verse', ranges: [], edition: 'KJV' } as never,
    ])!;
    expect(json).not.toContain('PROTECTED');
    const drag = decodeLiveDrag(json)!;
    expect(drag.entries.map((e) => e.id)).toEqual(['q1', 'p1']);
    expect(drag.entries[1]).toEqual({ id: 'p1', kind: 'point', number: '1', title: 'Grace', sub: '', notes: 'say slowly' });
    expect('group' in drag.entries[1]!).toBe(false);
  });

  it('bounds entries, quotes and size; refuses foreign shapes', () => {
    const many = Array.from({ length: 80 }, (_, i) => ({ id: `t${i}`, kind: 'text', title: '', text: 'x', source: '' }));
    expect(cleanDragEntries(many)).toHaveLength(MAX_DRAG_ENTRIES);
    const quotes = Array.from({ length: 45 }, (_, i) => ({ id: `q${i}`, kind: 'quote', workId: 1, blockId: i, start: null, end: null, author: '', work: '' }));
    expect(cleanDragEntries(quotes)).toHaveLength(40);
    expect(decodeLiveDrag('x'.repeat(MAX_DRAG_BYTES + 1))).toBeNull();
    expect(decodeLiveDrag('{"v":2,"entries":[]}')).toBeNull();
    expect(decodeLiveDrag('not json')).toBeNull();
    expect(decodeLiveDrag(JSON.stringify({ v: 1, entries: 'x' }))).toBeNull();
    expect(encodeLiveDrag([])).toBeNull();
  });

  it('carries a hint without entries (an unsaved deck)', () => {
    expect(decodeLiveDrag(encodeLiveDrag([], 'saveDeck')!)).toEqual({ entries: [], hint: 'saveDeck' });
    expect(decodeLiveDrag(JSON.stringify({ v: 1, entries: [], hint: 'other' }))).toBeNull();
  });

  it('starts an HTML5 drag with the payload, a copy effect and a chip', () => {
    vi.useFakeTimers();
    const handle = document.createElement('button');
    document.body.append(handle);
    const dt = fakeTransfer();
    const e = new Event('dragstart') as DragEvent;
    Object.defineProperty(e, 'dataTransfer', { value: dt });
    Object.defineProperty(e, 'target', { value: handle });
    const entry: RunItem = { id: 's1', kind: 'slide', deckId: 'deck-1', index: 2 };
    expect(startLiveDrag(e, [entry], 'Slide 3')).toBe(true);
    expect(dt.effectAllowed).toBe('copy');
    expect(decodeLiveDrag(dt.getData(LIVE_ITEM_MIME))?.entries).toEqual([entry]);
    expect(dt.setDragImage).toHaveBeenCalledOnce();
    expect(document.querySelector('.live-drag-chip')?.textContent).toBe('Slide 3');
    vi.runAllTimers();
    expect(document.querySelector('.live-drag-chip')).toBeNull();
    vi.useRealTimers();
    expect(startLiveDrag(e, [], 'nothing')).toBe(false);
  });
});

describe('passages typed as text', () => {
  it('reads lists of references in all three languages, one entry per passage', () => {
    expect(passagePairs('Joh 3,16', 'de')).toEqual([[43003016, 43003016]]);
    expect(passagePairs('Rom 8:28; John 3:16-18', 'en')).toEqual([
      [45008028, 45008028],
      [43003016, 43003018],
    ]);
    expect(passagePairs('Röm 8,28\nJoh 3,16', 'en')).toHaveLength(2);
    expect(passagePairs('J 3,16', 'pl')).toEqual([[43003016, 43003016]]);
    const entries = passageEntries('Joh 3,16; Röm 5,8', 'de', 'LUT1912');
    expect(entries.map((e) => [e.kind, e.edition, e.ranges])).toEqual([
      ['verse', 'LUT1912', [[43003016, 43003016]]],
      ['verse', 'LUT1912', [[45005008, 45005008]]],
    ]);
  });

  it('leaves prose alone, also prose that names a passage', () => {
    expect(passagePairs('Denn also hat Gott die Welt geliebt', 'de')).toBeNull();
    expect(passagePairs('Lies Joh 3,16 heute Abend', 'de')).toBeNull();
    expect(passagePairs('', 'de')).toBeNull();
    expect(passagePairs(`Joh 3,16 ${'x'.repeat(400)}`, 'de')).toBeNull();
    expect(passageEntries('Joh 3,16', 'de', '')).toEqual([]);
  });

  it('makes a text card of own text, tidied and bounded', () => {
    const card = textEntry('  Welcome   to the\r\n\r\n\r\n\r\nservice  ')!;
    expect(card).toMatchObject({ kind: 'text', title: '', text: 'Welcome to the\n\nservice', source: '' });
    expect(Array.from(textEntry('a'.repeat(3000))!.text)).toHaveLength(2000);
    expect(textEntry(' \n ')).toBeNull();
  });
});

describe('selections and in-app drags', () => {
  function reader(edition: string | null, attr: 'data-live-edition' | 'data-version' = 'data-live-edition') {
    const root = document.createElement('div');
    if (edition) root.setAttribute(attr, edition);
    root.innerHTML = [16, 17, 18].map((v) => `<span data-ctx="verse" data-verse="${v}" data-canon="${43003000 + v}"><sup>${v}</sup><span class="t">Text of verse ${v}. </span></span>`).join('');
    document.body.append(root);
    return root;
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

  it('finds the verses a selection covers, in the reader’s edition', () => {
    const root = reader('KJV');
    const texts = root.querySelectorAll('.t');
    const r = select(texts[0]!.firstChild!, 3, texts[1]!.firstChild!, 4);
    expect(selectionVerses(r)).toEqual({ edition: 'KJV', canonIds: [43003016, 43003017] });
    // A parallel column names its edition itself.
    document.body.innerHTML = '';
    const col = reader('LUT1912', 'data-version');
    const t2 = col.querySelectorAll('.t');
    expect(selectionVerses(select(t2[2]!.firstChild!, 0, t2[2]!.firstChild!, 5))).toEqual({ edition: 'LUT1912', canonIds: [43003018] });
  });

  it('needs an edition', () => {
    const root = reader(null);
    const t = root.querySelectorAll('.t');
    expect(selectionVerses(select(t[0]!.firstChild!, 0, t[1]!.firstChild!, 2))).toBeNull();
  });

  it('gives a reader selection drag a verse entry, and writes the text WebKit then leaves out', () => {
    stops.push(installLiveDragSources(document, ctx));
    const root = reader('KJV');
    const t = root.querySelectorAll('.t');
    select(t[0]!.firstChild!, 0, t[2]!.firstChild!, 4);
    // WebKit: the drag's data is empty during dragstart (it adds the selection's afterwards, and
    // only when the page wrote nothing).
    const dt = fakeTransfer();
    dragstart(t[1]!.firstChild!, dt);
    const drag = decodeLiveDrag(dt.getData(LIVE_ITEM_MIME))!;
    expect(drag.entries).toEqual([{ id: expect.any(String), kind: 'verse', ranges: [[43003016, 43003018]], edition: 'KJV' }]);
    // The selected part of each verse, in order; never an HTML copy of the range (QA2 #1).
    expect(dt.getData('text/plain')).toBe('Text of verse 16. 17Text of verse 17. 18Text');
    expect(dt.types).not.toContain('text/html');
  });

  it('builds the text from the verses only: what else the range spans stays out (QA2 #1)', () => {
    stops.push(installLiveDragSources(document, ctx));
    const root = reader('KJV');
    // Free text between the verses that is no verse (another panel's list, a heading …).
    const other = document.createElement('div');
    other.innerHTML = '<p class="excerpt">Excerpt shown by another panel</p>';
    root.insertBefore(other, root.children[2]!);
    const t = root.querySelectorAll('.t');
    select(t[0]!.firstChild!, 0, t[2]!.firstChild!, 4);
    const dt = fakeTransfer();
    dragstart(t[0]!.firstChild!, dt);
    expect(decodeLiveDrag(dt.getData(LIVE_ITEM_MIME))!.entries).toMatchObject([{ kind: 'verse', ranges: [[43003016, 43003018]] }]);
    expect(dt.getData('text/plain')).not.toContain('Excerpt');
    expect(dt.types).not.toContain('text/html');
  });

  it('refuses a selection that runs across a work pane: no payload, no text, the drag cancelled (QA2 #1)', () => {
    stops.push(installLiveDragSources(document, ctx));
    // Split view: main reader, then the work pane (p2), then a companion Bible (p3), in DOM order.
    const main = reader('KJV');
    const work = document.createElement('div');
    work.className = 'work-scroll rd-scroll protected sv-scroll sv-work-scroll';
    work.innerHTML = '<div class="work-text"><div class="wb-row"><p class="wb">PROTECTED WORK SECTION</p></div></div>';
    document.body.append(work);
    const p3 = reader('KJV');
    const from = main.querySelectorAll('.t')[1]!.firstChild!;
    select(from, 0, p3.querySelectorAll('.t')[0]!.firstChild!, 6);
    const dt = fakeTransfer();
    const e = dragstart(from, dt);
    expect(dragSourceEntries(e, ctx)).toEqual({ entries: [], text: '', refused: true });
    expect(e.defaultPrevented).toBe(true);
    expect(dt.types).toEqual([]);
    expect([...dt.data.values()].join(' ')).not.toContain('PROTECTED');
    // A protected companion (a protected edition) counts the same.
    document.body.innerHTML = '';
    const a = reader('KJV');
    const prot = reader('XYZ');
    prot.classList.add('rd-scroll', 'protected');
    const c = reader('KJV');
    select(a.querySelectorAll('.t')[0]!.firstChild!, 0, c.querySelectorAll('.t')[0]!.firstChild!, 4);
    expect(dragSourceEntries(dragstart(a.querySelectorAll('.t')[0]!.firstChild!, fakeTransfer()), ctx).refused).toBe(true);
    expect(prot).toBeTruthy();
  });

  it('takes verses of a split companion pane, which names its edition (QA2 #10)', () => {
    stops.push(installLiveDragSources(document, ctx));
    const p2 = reader('ELB1905');
    const t = p2.querySelectorAll('.t');
    select(t[0]!.firstChild!, 0, t[0]!.firstChild!, 7);
    const dt = fakeTransfer();
    dragstart(t[0]!.firstChild!, dt);
    expect(decodeLiveDrag(dt.getData(LIVE_ITEM_MIME))!.entries).toMatchObject([{ kind: 'verse', edition: 'ELB1905', ranges: [[43003016, 43003016]] }]);
    expect(dt.getData('text/plain')).toBe('Text of');
  });

  it('never turns text a panel only shows into a card, and leaves such drags untouched', () => {
    stops.push(installLiveDragSources(document, ctx));
    const panel = document.createElement('div');
    panel.innerHTML = '<p class="excerpt">Protected excerpt of a work</p><a href="https://example.org">link</a>';
    document.body.append(panel);
    const p = panel.querySelector('p')!;
    select(p.firstChild!, 0, p.firstChild!, 9);
    const dt = fakeTransfer();
    const e = dragstart(p.firstChild!, dt);
    expect(dragSourceEntries(e, ctx).entries).toEqual([]);
    expect(dt.types).toEqual([]);
    document.getSelection()?.removeAllRanges();
    const link = fakeTransfer();
    dragstart(panel.querySelector('a')!, link);
    expect(link.types).toEqual([]);
  });

  it('takes typed passages from any text and own text from fields and editors, read from the page', () => {
    const p = document.createElement('p');
    p.textContent = 'Röm 5,8';
    document.body.append(p);
    select(p.firstChild!, 0, p.firstChild!, 7);
    expect(dragSourceEntries(dragstart(p.firstChild!, fakeTransfer()), ctx).entries).toMatchObject([{ kind: 'verse', edition: 'LUT1912' }]);
    document.getSelection()?.removeAllRanges();

    const area = document.createElement('textarea');
    area.value = 'Note: Our hymn: Amazing grace';
    document.body.append(area);
    area.setSelectionRange(6, area.value.length);
    const fromField = dragSourceEntries(dragstart(area, fakeTransfer()), ctx);
    expect(fromField.entries).toMatchObject([{ kind: 'text', text: 'Our hymn: Amazing grace' }]);
    expect(fromField.text).toBe('Our hymn: Amazing grace');
    area.setSelectionRange(0, 0);
    expect(dragSourceEntries(dragstart(area, fakeTransfer()), ctx).entries).toEqual([]);
    // A read-only or disabled field only shows text (QA2 security #3).
    area.setSelectionRange(6, area.value.length);
    area.readOnly = true;
    expect(isOwnText(area, null)).toBe(false);
    expect(dragSourceEntries(dragstart(area, fakeTransfer()), ctx).entries).toEqual([]);
    area.readOnly = false;
    area.disabled = true;
    expect(isOwnText(area, null)).toBe(false);
    area.disabled = false;
    expect(isOwnText(area, null)).toBe(true);
    const input = document.createElement('input');
    input.value = 'Shown, not typed';
    input.readOnly = true;
    document.body.append(input);
    expect(isOwnText(input, null)).toBe(false);
    input.readOnly = false;
    input.disabled = true;
    expect(isOwnText(input, null)).toBe(false);
    input.disabled = false;
    expect(isOwnText(input, null)).toBe(true);

    const editor = document.createElement('div');
    editor.setAttribute('contenteditable', 'true');
    editor.innerHTML = '<p>My own <b>thought</b></p>';
    document.body.append(editor);
    const para = editor.querySelector('p')!;
    select(para.firstChild!, 0, para.lastChild!.firstChild!, 7);
    expect(dragSourceEntries(dragstart(para.firstChild!, fakeTransfer()), ctx).entries).toMatchObject([{ kind: 'text', text: 'My own thought' }]);
  });

  it('keeps embedded quotes and verses of an editor out of text cards', () => {
    const editor = document.createElement('div');
    editor.setAttribute('contenteditable', 'true');
    editor.innerHTML = '<p>Before</p><div data-verse-embed="" data-anchor="{&quot;type&quot;:&quot;work&quot;}" contenteditable="false"><blockquote>Guarded quote text</blockquote></div><p>After</p>';
    document.body.append(editor);
    const ps = editor.querySelectorAll('p');
    const r = select(ps[0]!.firstChild!, 0, ps[1]!.firstChild!, 5);
    expect(isOwnText(ps[0]!, r)).toBe(false);
    expect(dragSourceEntries(dragstart(ps[0]!.firstChild!, fakeTransfer()), ctx).entries).toEqual([]);
    expect(isOwnText(editor.querySelector('blockquote')!, null)).toBe(false);
    // A drag inside an embed (its node view) carries nothing either.
    const quote = editor.querySelector('blockquote')!;
    select(quote.firstChild!, 0, quote.firstChild!, 7);
    expect(dragSourceEntries(dragstart(quote.firstChild!, fakeTransfer()), ctx).entries).toEqual([]);
  });

  it('leaves drags alone that a handle filled or a source cancelled', () => {
    const stop = installLiveDragSources(document, ctx);
    const area = document.createElement('textarea');
    area.value = 'Joh 3,16';
    document.body.append(area);
    area.setSelectionRange(0, area.value.length);
    const filled = fakeTransfer({ [LIVE_ITEM_MIME]: 'kept', 'text/plain': 'Joh 3,16' });
    dragstart(area, filled);
    expect(filled.getData(LIVE_ITEM_MIME)).toBe('kept');
    const cancelled = fakeTransfer();
    area.addEventListener('dragstart', (e) => e.preventDefault(), { once: true });
    dragstart(area, cancelled);
    expect(cancelled.types).toEqual([]);
    const taken = fakeTransfer();
    dragstart(area, taken);
    expect(taken.types).toEqual(['text/plain', LIVE_ITEM_MIME]);
    stop();
    const after = fakeTransfer();
    dragstart(area, after);
    expect(after.types).toEqual([]);
  });
});

describe('pointer drags (Windows)', () => {
  function pointer(type: string, x: number, y: number, extra: Record<string, unknown> = {}): PointerEvent {
    const e = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
    const init = { clientX: x, clientY: y, pointerId: 1, button: 0, buttons: type === 'pointerup' ? 0 : 1, ...extra };
    for (const [k, v] of Object.entries(init)) Object.defineProperty(e, k, { value: v });
    return e;
  }

  it('starts past the threshold, reports enter/move/drop on the target and cleans up', () => {
    const handle = document.createElement('button');
    const target = document.createElement('div');
    target.dataset.liveDrop = 'dock';
    const zone = document.createElement('div');
    zone.dataset.liveVerb = 'next';
    target.append(zone);
    document.body.append(handle, target);
    const under = { el: null as Element | null };
    document.elementFromPoint = () => under.el;
    const events: LiveDropDetail[] = [];
    target.addEventListener(LIVE_DROP_EVENT, (e) => events.push((e as CustomEvent<LiveDropDetail>).detail));
    const states: boolean[] = [];
    window.addEventListener(LIVE_DRAG_STATE_EVENT, (e) => states.push((e as CustomEvent<{ active: boolean }>).detail.active));
    const onStart = vi.fn();
    const entry: RunItem = { id: 'w1', kind: 'word', lemma: 'λόγος', hebrew: false, translit: 'logos', strong: 'G3056', gloss: 'word', meaning: '', licence: 'CC BY 4.0' };

    const down = pointer('pointerdown', 10, 10);
    Object.defineProperty(down, 'target', { value: handle });
    startPointerDrag(down, { entries: () => [entry], label: 'λόγος', onStart });
    window.dispatchEvent(pointer('pointermove', 12, 11));
    expect(onStart).not.toHaveBeenCalled();
    under.el = zone;
    window.dispatchEvent(pointer('pointermove', 40, 40));
    expect(onStart).toHaveBeenCalledOnce();
    expect(document.querySelector('.live-drag-chip.is-pointer')?.textContent).toBe('λόγος');
    window.dispatchEvent(pointer('pointermove', 42, 41));
    window.dispatchEvent(pointer('pointerup', 42, 41));
    expect(events.map((e) => e.phase)).toEqual(['enter', 'move', 'drop']);
    expect(events[2]!.el).toBe(zone);
    expect(events[2]!.drag).toEqual({ entries: [entry], hint: null });
    expect(states).toEqual([true, false]);
    expect(document.querySelector('.live-drag-chip')).toBeNull();
    expect(document.documentElement.classList.contains('live-pointer-dragging')).toBe(false);
  });

  it('Escape cancels: the target hears leave, never drop', () => {
    const handle = document.createElement('button');
    const target = document.createElement('div');
    target.dataset.liveDrop = 'dock';
    document.body.append(handle, target);
    document.elementFromPoint = () => target;
    const phases: string[] = [];
    target.addEventListener(LIVE_DROP_EVENT, (e) => phases.push((e as CustomEvent<LiveDropDetail>).detail.phase));
    const down = pointer('pointerdown', 0, 0);
    Object.defineProperty(down, 'target', { value: handle });
    startPointerDrag(down, { entries: () => [{ id: 't', kind: 'text', title: '', text: 'x', source: '' }], label: 'x' });
    window.dispatchEvent(pointer('pointermove', 30, 30));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    window.dispatchEvent(pointer('pointerup', 30, 30));
    expect(phases).toEqual(['enter', 'leave']);
  });

  it('cancels when the button is up without a pointerup, and keeps a draggable row from dragging', () => {
    const row = document.createElement('div');
    row.draggable = true;
    const handle = document.createElement('button');
    row.append(handle);
    const target = document.createElement('div');
    target.dataset.liveDrop = 'dock';
    document.body.append(row, target);
    document.elementFromPoint = () => target;
    const phases: string[] = [];
    target.addEventListener(LIVE_DROP_EVENT, (e) => phases.push((e as CustomEvent<LiveDropDetail>).detail.phase));
    const down = pointer('pointerdown', 0, 0);
    Object.defineProperty(down, 'target', { value: handle });
    startPointerDrag(down, { entries: () => [{ id: 't', kind: 'text', title: '', text: 'x', source: '' }], label: 'x' });
    const native = new Event('dragstart', { bubbles: true, cancelable: true });
    row.dispatchEvent(native);
    expect(native.defaultPrevented).toBe(true);
    window.dispatchEvent(pointer('pointermove', 30, 30));
    window.dispatchEvent(pointer('pointermove', 40, 40, { buttons: 0 }));
    window.dispatchEvent(pointer('pointerup', 40, 40));
    expect(phases).toEqual(['enter', 'leave']);
    expect(document.querySelector('.live-drag-chip')).toBeNull();
    const later = new Event('dragstart', { bubbles: true, cancelable: true });
    row.dispatchEvent(later);
    expect(later.defaultPrevented).toBe(false);
  });

  it('does not start without entries (and no hint)', () => {
    const handle = document.createElement('button');
    document.body.append(handle);
    document.elementFromPoint = () => null;
    const onStart = vi.fn();
    const down = pointer('pointerdown', 0, 0);
    Object.defineProperty(down, 'target', { value: handle });
    startPointerDrag(down, { entries: () => [], label: 'x', onStart });
    window.dispatchEvent(pointer('pointermove', 50, 50));
    expect(onStart).not.toHaveBeenCalled();
    expect(document.querySelector('.live-drag-chip')).toBeNull();
  });
});
