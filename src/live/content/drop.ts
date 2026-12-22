/**
 * Drops of studio content (package S9, docs/livestream/PLAN.md §13.3 "Dragging"): what a drop onto
 * the "On air" dock or the Live Studio window carries, the three drop targets (show now, play
 * next, add to the end) and the Live Studio window's drop target. `drag.ts` is the source side.
 *
 * - `readDrop`: a `LIVE_ITEM_MIME` payload gives its entries (cleaned again). Plain text without
 *   one gives verse entries when it is a passage list and is refused otherwise: `drag.ts` already
 *   gave own text its payload at the source, and a drop cannot tell other text (another window's,
 *   possibly protected, PLAN §13.4) from text of another app.
 * - `watchHtmlDrops`: follows HTML5 drags over an element or a document (enter/leave counted, with
 *   a time-out for a lost leave) and reports the target under the pointer.
 * - `startWindowDrops`: the Live Studio window (macOS and Linux; on Windows no HTML5 drop reaches a
 *   web view). Shows the targets over the window while a drag from a workspace window is over it
 *   and applies a drop like a bridge message (`Receiver.local`). Drags that start in the Live
 *   Studio itself are left alone.
 */
import { addTexts } from '../../app/i18n';
import type { DisplayLang } from '../../core/bibleref/types';
import type { RunItem } from '../scene/model';
import { decodeLiveDrag, LIVE_ITEM_MIME, passageEntries, type DragHint } from './drag';
import './drop.css';

addTexts({
  de: {
    'onair.verb.show': 'Jetzt senden',
    'onair.verb.show.sub': 'Sofort auf Sendung',
    'onair.verb.next': 'Als Nächstes',
    'onair.verb.next.sub': 'Nach dem aktuellen Eintrag',
    'onair.verb.queue': 'Ans Ende',
    'onair.verb.queue.sub': 'Am Ende des Ablaufplans',
    'onair.drop.title': 'Hier ablegen',
    'onair.drop.one': 'Im Ablaufplan',
    'onair.drop.added': '{n} Einträge im Ablaufplan',
    'onair.drop.addedOne': 'Im Ablaufplan: {label}',
    'onair.drop.notHere': 'Das lässt sich so nicht senden. Ziehen Sie eine Stelle, eigenen Text oder einen Eintrag mit Griff – oder nutzen Sie sein Menü.',
    'onair.drop.saveDeck': 'Speichern Sie den Foliensatz zuerst; das Live-Studio liest gespeicherte Folien.',
  },
  en: {
    'onair.verb.show': 'Show now',
    'onair.verb.show.sub': 'On air at once',
    'onair.verb.next': 'Play next',
    'onair.verb.next.sub': 'After the current entry',
    'onair.verb.queue': 'Add to the end',
    'onair.verb.queue.sub': 'At the end of the run sheet',
    'onair.drop.title': 'Drop here',
    'onair.drop.one': 'Added to the run sheet',
    'onair.drop.added': '{n} entries added to the run sheet',
    'onair.drop.addedOne': 'Added to the run sheet: {label}',
    'onair.drop.notHere': 'This cannot go on air like that. Drag a passage, your own text or an item with a handle, or use its menu.',
    'onair.drop.saveDeck': 'Save the deck first; the Live Studio reads saved slides.',
  },
  pl: {
    'onair.verb.show': 'Pokaż teraz',
    'onair.verb.show.sub': 'Od razu na antenie',
    'onair.verb.next': 'Jako następne',
    'onair.verb.next.sub': 'Po bieżącej pozycji',
    'onair.verb.queue': 'Na koniec',
    'onair.verb.queue.sub': 'Na końcu planu transmisji',
    'onair.drop.title': 'Upuść tutaj',
    'onair.drop.one': 'Dodano do planu transmisji',
    'onair.drop.added': 'Dodano pozycje do planu transmisji: {n}',
    'onair.drop.addedOne': 'Dodano do planu transmisji: {label}',
    'onair.drop.notHere': 'Tego nie da się tak nadać. Przeciągnij fragment, własny tekst albo element z uchwytem lub użyj jego menu.',
    'onair.drop.saveDeck': 'Najpierw zapisz zestaw slajdów; Studio na żywo czyta zapisane slajdy.',
  },
});

/** What a drop does with its entries: on air now, next in line, or at the end of the run sheet. */
export type DropVerb = 'show' | 'next' | 'queue';
export const DROP_VERBS: readonly DropVerb[] = ['show', 'next', 'queue'];

export type DropRefusal = DragHint | 'notHere';
export type DropResult = { entries: RunItem[] } | { refused: DropRefusal };

export interface DropContext {
  /** Language for book names of dropped text that is a passage. */
  lang: DisplayLang;
  /** Edition of such passages. */
  edition: string;
}

type DragData = Pick<DataTransfer, 'getData'> & { types: ArrayLike<string> };

const typesOf = (types: ArrayLike<string> | null | undefined): string[] => (types ? Array.from(types) : []);

/** Can a drag of these types be dropped (dragover sees only the types)? */
export function canDrop(types: ArrayLike<string> | null | undefined): boolean {
  const t = typesOf(types);
  return t.includes(LIVE_ITEM_MIME) || t.includes('text/plain');
}

/**
 * The entries of a drop, or why it was refused. Text without a studio payload is taken only as
 * passages: a drop cannot tell where text came from (another app, or a window of this one that
 * shows protected text, such as the prompter), so it never becomes a text card. Own text becomes a
 * card at the source, where that is known (drag.ts `installLiveDragSources`).
 */
export function readDrop(dt: DragData, ctx: DropContext): DropResult {
  const types = typesOf(dt.types);
  if (types.includes(LIVE_ITEM_MIME)) {
    const drag = decodeLiveDrag(dt.getData(LIVE_ITEM_MIME));
    if (drag && drag.entries.length > 0) return { entries: drag.entries };
    return { refused: drag?.hint ?? 'notHere' };
  }
  if (!types.includes('text/plain')) return { refused: 'notHere' };
  const verses = passageEntries(dt.getData('text/plain'), ctx.lang, ctx.edition);
  return verses.length > 0 ? { entries: verses } : { refused: 'notHere' };
}

/** The drop target (`data-live-verb`) at or around an element. */
export function verbAt(el: Element | null | undefined): DropVerb | null {
  const v = el?.closest<HTMLElement>('[data-live-verb]')?.dataset.liveVerb;
  return (DROP_VERBS as readonly string[]).includes(v ?? '') ? (v as DropVerb) : null;
}

export interface HtmlDropState {
  /** A droppable drag is over the element. */
  active: boolean;
  /** The target under the pointer. */
  verb: DropVerb | null;
}

export interface HtmlDropOptions {
  onState: (state: HtmlDropState) => void;
  onDrop: (dt: DataTransfer, verb: DropVerb | null) => void;
  /** Drags to let through (one that started in the same window, for the Live Studio). */
  ignore?: () => boolean;
  /** No dragover for this long: the leave was lost (an element removed under the pointer). */
  staleMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
}

/** A dragover arrives at least every 350 ms (± 200 ms) while a drag is over a page. */
const STALE_MS = 900;

/**
 * Follows HTML5 drags over `root` (an element or a document): `onState` when a droppable drag
 * enters, moves to another target and leaves; `onDrop` for a drop. Returns the cleanup.
 */
export function watchHtmlDrops(root: HTMLElement | Document, o: HtmlDropOptions): () => void {
  const setTimer = o.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = o.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let depth = 0;
  let active = false;
  let verb: DropVerb | null = null;
  let stale: unknown = null;

  const set = (a: boolean, v: DropVerb | null) => {
    if (a === active && v === verb) return;
    active = a;
    verb = v;
    o.onState({ active, verb });
  };
  const reset = () => {
    depth = 0;
    if (stale !== null) clearTimer(stale);
    stale = null;
    set(false, null);
  };
  const watch = () => {
    if (stale !== null) clearTimer(stale);
    stale = setTimer(reset, o.staleMs ?? STALE_MS);
  };
  const wanted = (e: DragEvent) => !o.ignore?.() && canDrop(e.dataTransfer?.types);
  // A field or an editor takes its own drops (text moved inside the dock's field stays text).
  const editable = (e: DragEvent) => e.target instanceof Element && !!e.target.closest('input, textarea, [contenteditable="true"]');

  const onEnter = (e: Event) => {
    const d = e as DragEvent;
    if (!wanted(d)) return;
    d.preventDefault();
    depth++;
    watch();
    set(true, verbAt(d.target instanceof Element ? d.target : null));
  };
  const onOver = (e: Event) => {
    const d = e as DragEvent;
    if (!wanted(d) || editable(d)) return;
    d.preventDefault();
    if (d.dataTransfer) d.dataTransfer.dropEffect = 'copy';
    watch();
    set(true, verbAt(d.target instanceof Element ? d.target : null));
  };
  const onLeave = () => {
    if (!active) return;
    depth = Math.max(0, depth - 1);
    if (depth === 0) reset();
  };
  const onDrop = (e: Event) => {
    const d = e as DragEvent;
    if (!wanted(d) || !d.dataTransfer || editable(d)) return reset();
    d.preventDefault();
    // Only the target under the drop counts: beside the targets, a drop queues.
    const at = verbAt(d.target instanceof Element ? d.target : null);
    reset();
    o.onDrop(d.dataTransfer, at);
  };
  root.addEventListener('dragenter', onEnter);
  root.addEventListener('dragover', onOver);
  root.addEventListener('dragleave', onLeave);
  root.addEventListener('drop', onDrop);
  return () => {
    root.removeEventListener('dragenter', onEnter);
    root.removeEventListener('dragover', onOver);
    root.removeEventListener('dragleave', onLeave);
    root.removeEventListener('drop', onDrop);
    if (stale !== null) clearTimer(stale);
  };
}

// ---------------------------------------------------------------------------------------------
// The Live Studio window.

/** Lucide's icons of the three targets (radio, list-start, list-plus), drawn without React. */
const ICON_PATHS: Record<DropVerb, string> = {
  show: '<path d="M16.247 7.761a6 6 0 0 1 0 8.478"/><path d="M19.075 4.933a10 10 0 0 1 0 14.134"/><path d="M4.925 19.067a10 10 0 0 1 0-14.134"/><path d="M7.753 16.239a6 6 0 0 1 0-8.478"/><circle cx="12" cy="12" r="2"/>',
  next: '<path d="M3 5h6"/><path d="M3 12h13"/><path d="M3 19h13"/><path d="m16 8-3-3 3-3"/><path d="M21 19V7a2 2 0 0 0-2-2h-6"/>',
  queue: '<path d="M16 5H3"/><path d="M11 12H3"/><path d="M16 19H3"/><path d="M18 9v6"/><path d="M21 12h-6"/>',
};

const SVG_NS = 'http://www.w3.org/2000/svg';

function icon(doc: Document, verb: DropVerb): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: '26', height: '26', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
  // Fixed markup of this module (no outside text).
  svg.innerHTML = ICON_PATHS[verb];
  return svg;
}

export interface WindowDropDeps {
  /** Applies the entries like a bridge message of type `items` with that verb. */
  apply: (verb: DropVerb, entries: RunItem[]) => Promise<unknown> | unknown;
  /** The studio's edition for passages typed outside the app. */
  edition: () => string;
  lang: () => DisplayLang;
  t: (key: string, vars?: Record<string, string | number>) => string;
  /** The message line of the window. */
  say: (key: string, vars?: Record<string, string | number>) => void;
  fail: (e: unknown) => void;
}

/** The three targets as elements (the Live Studio's overlay; the dock renders its own with React). */
function overlay(doc: Document, t: WindowDropDeps['t']): HTMLElement {
  const veil = doc.createElement('div');
  veil.className = 'live-drop-veil';
  veil.setAttribute('aria-hidden', 'true');
  const title = doc.createElement('div');
  title.className = 'live-drop-title';
  title.textContent = t('onair.drop.title');
  const zones = doc.createElement('div');
  zones.className = 'live-drop-zones';
  for (const verb of DROP_VERBS) {
    const zone = doc.createElement('div');
    zone.className = `live-drop-zone is-${verb}`;
    zone.dataset.liveVerb = verb;
    const glyph = doc.createElement('span');
    glyph.className = 'live-drop-zone-icon';
    glyph.append(icon(doc, verb));
    const name = doc.createElement('strong');
    name.textContent = t(`onair.verb.${verb}`);
    const sub = doc.createElement('small');
    sub.textContent = t(`onair.verb.${verb}.sub`);
    zone.append(glyph, name, sub);
    zones.append(zone);
  }
  veil.append(title, zones);
  return veil;
}

/**
 * The Live Studio window's drop target: while a drag from a workspace window is over the window,
 * the three targets cover it; a drop applies its entries with the target's verb (the end of the
 * run sheet when dropped beside them). Returns the cleanup.
 */
export function startWindowDrops(doc: Document, deps: WindowDropDeps): () => void {
  let veil: HTMLElement | null = null;
  // Drags that start in this window (its own lists) are not studio content.
  let local = false;
  const onStart = () => {
    local = true;
  };
  const onEnd = () => {
    local = false;
  };
  // A source removed during its drag sends no dragend to the document: a drop (after the page
  // handled it), the next press or a move without a button ends it as well.
  const onMove = (e: MouseEvent) => {
    if (e.buttons === 0) local = false;
  };
  const win = doc.defaultView;
  doc.addEventListener('dragstart', onStart, true);
  doc.addEventListener('dragend', onEnd, true);
  doc.addEventListener('pointerdown', onEnd, true);
  doc.addEventListener('mousemove', onMove, true);
  win?.addEventListener('drop', onEnd);

  const stop = watchHtmlDrops(doc, {
    ignore: () => local,
    onState: ({ active, verb }) => {
      if (active && !veil) {
        veil = overlay(doc, deps.t);
        doc.body.append(veil);
        // The next frame, so the targets animate in.
        requestAnimationFrame(() => veil?.classList.add('is-on'));
      }
      if (!veil) return;
      if (!active) {
        const gone = veil;
        veil = null;
        gone.classList.remove('is-on');
        setTimeout(() => gone.remove(), 220);
        return;
      }
      for (const z of veil.querySelectorAll<HTMLElement>('[data-live-verb]')) z.classList.toggle('is-over', z.dataset.liveVerb === verb);
    },
    onDrop: (dt, verb) => {
      local = false;
      const r = readDrop(dt, { lang: deps.lang(), edition: deps.edition() });
      if ('refused' in r) {
        deps.say(`onair.drop.${r.refused}`);
        return;
      }
      void Promise.resolve(deps.apply(verb ?? 'queue', r.entries)).then(() => (r.entries.length === 1 ? deps.say('onair.drop.one') : deps.say('onair.drop.added', { n: r.entries.length })), deps.fail);
    },
  });
  return () => {
    stop();
    doc.removeEventListener('dragstart', onStart, true);
    doc.removeEventListener('dragend', onEnd, true);
    doc.removeEventListener('pointerdown', onEnd, true);
    doc.removeEventListener('mousemove', onMove, true);
    win?.removeEventListener('drop', onEnd);
    veil?.remove();
    veil = null;
  };
}
