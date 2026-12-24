/**
 * The Live Studio's end of the bridge (docs/livestream/PLAN.md §13.3 "Channels", package S3;
 * contract in `ipc/liveBridge.ts`): takes the workspace's messages in order, exactly once, and
 * applies them to the run sheet and the content controller.
 *
 * Contract: listen to `LIVE_ITEM` first and hold its events; once the show is loaded (persistence
 * replaces the show when it has read it, which would drop entries applied before), take the pending
 * messages, then apply everything in `seq` order and skip what was applied. A gap means messages
 * sent while the window was loading: take the pending ones again. `applied` goes out as `ack` with
 * the next state (`publish.ts`).
 *
 * Entries are checked with the show's cleaners (`cleanRunItem`): unknown fields go, a quote keeps
 * only its reference and labels. Verbs: `queue` appends, `next` inserts after the position and
 * cues the first entry, `show` inserts after the position and takes the first entry. Entries of a
 * document already in the run sheet (same `group.docId`) replace that document's entries in place.
 * Verse entries in an edition that may not go on air fall back to the studio's edition.
 */
import type { LiveBridgeItem, LiveMessage } from '../../ipc/api';
import { cleanRunItem, MAX_QUOTE_REFS, MAX_RUN_ITEMS, newId, type RunItem } from '../scene/model';
import { bibleLayersOf, runSheetOf, withRunSheet } from '../sources/bible';
import type { LiveStore } from '../store';
import { isFreeEdition } from '../verses';
import type { ContentController } from './run';

/** How long the receiver waits for persistence to load the show before it applies anyway. */
export const LOAD_WAIT_MS = 5000;

export interface ReceiverDeps {
  /** Subscribes to `LIVE_ITEM`; resolves to its unsubscribe. */
  listen: (handler: (item: LiveBridgeItem) => void) => Promise<() => void>;
  takePending: (after: number) => Promise<LiveBridgeItem[]>;
  say: (key: string, vars?: Record<string, string | number>) => void;
  fail: (e: unknown) => void;
  /** The last applied sequence number changed (publish it as `ack`). */
  applied: (seq: number) => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Messages of a type other packages handle (S5: `slide`). */
type Handler = (message: LiveMessage, live: LiveStore) => void;
const handlers = new Map<LiveMessage['type'], Handler>();

/** Handles bridge messages of `type` in every Live Studio window (`null` removes it); S3 handles `items` and `control`. */
export function provideMessageHandler(type: Exclude<LiveMessage['type'], 'items' | 'control'>, handler: Handler | null): void {
  if (handler) handlers.set(type, handler);
  else handlers.delete(type);
}

export interface Receiver {
  /** The last applied sequence number. */
  applied: () => number;
  /**
   * Applies a message that did not come over the bridge (a drop onto the window, S9), in turn with
   * the others and only once the show is loaded. Rejects when it failed or the receiver is gone.
   */
  local: (message: LiveMessage) => Promise<void>;
  dispose: () => void;
}

/** Cleaned entries of a message: each with an id not in `taken`, at most `MAX_QUOTE_REFS` quotes. */
export function cleanEntries(raw: unknown, taken: ReadonlySet<string>, makeId: () => string = newId): RunItem[] {
  if (!Array.isArray(raw)) return [];
  const out: RunItem[] = [];
  const ids = new Set(taken);
  let quotes = 0;
  for (const entry of raw) {
    const item = cleanRunItem(entry);
    if (!item) continue;
    if (item.kind === 'quote' && ++quotes > MAX_QUOTE_REFS) continue;
    const id = ids.has(item.id) ? makeId() : item.id;
    ids.add(id);
    out.push(id === item.id ? item : { ...item, id });
  }
  return out;
}

/**
 * `list` with `entries` placed: entries of a document already there replace its entries at the
 * place of the first; the others go after the entry `after` (null: at the end; `''`: at the start).
 * Returns the new list and the entries that were placed (in their order), within `MAX_RUN_ITEMS`.
 */
export function placeEntries(list: readonly RunItem[], entries: readonly RunItem[], after: string | null): { list: RunItem[]; placed: RunItem[] } {
  let out = [...list];
  const placed: RunItem[] = [];
  const docs = new Map<string, RunItem[]>();
  const loose: RunItem[] = [];
  for (const e of entries) {
    const doc = e.group?.docId;
    if (doc && out.some((r) => r.group?.docId === doc)) docs.set(doc, [...(docs.get(doc) ?? []), e]);
    else loose.push(e);
  }
  for (const [doc, group] of docs) {
    const at = out.findIndex((r) => r.group?.docId === doc);
    const rest = out.filter((r) => r.group?.docId !== doc);
    const before = out.slice(0, at).filter((r) => r.group?.docId !== doc).length;
    const room = Math.max(0, MAX_RUN_ITEMS - rest.length);
    const kept = group.slice(0, room);
    out = [...rest.slice(0, before), ...kept, ...rest.slice(before)];
    placed.push(...kept);
  }
  const room = Math.max(0, MAX_RUN_ITEMS - out.length);
  const kept = loose.slice(0, room);
  if (kept.length > 0) {
    let at = out.length;
    if (after === '') at = 0;
    else if (after !== null) {
      const i = out.findIndex((r) => r.id === after);
      if (i >= 0) at = i + 1;
    }
    out.splice(at, 0, ...kept);
    placed.push(...kept);
  }
  return { list: out, placed };
}

export function startReceiver(live: LiveStore, controller: ContentController, deps: ReceiverDeps): Receiver {
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let applied = 0;
  let ready = false;
  let disposed = false;
  let taking = false;
  let again = false;
  const held: LiveBridgeItem[] = [];
  let unlisten: (() => void) | null = null;
  let timer: unknown = null;
  /** Messages apply one after the other (a `show` waits for its take). */
  let chain: Promise<void> = Promise.resolve();
  // Local messages that came before the show was loaded (they would be wiped with it).
  const early: { run: () => void; reject: (e: unknown) => void }[] = [];

  const verseEditions = async (entries: RunItem[]): Promise<RunItem[]> => {
    if (!entries.some((e) => e.kind === 'verse')) return entries;
    const bible = bibleLayersOf(live);
    if (!bible) return entries;
    if (bible.state.getState().editions.length === 0) await bible.loadEditions().catch(() => undefined);
    const { editions, edition } = bible.state.getState();
    const free = new Set(editions.filter(isFreeEdition).map((e) => e.code));
    const fallback = free.has(edition) ? edition : (editions.find(isFreeEdition)?.code ?? '');
    let fell = '';
    const out = entries.map((e) => {
      if (e.kind !== 'verse' || free.has(e.edition) || !fallback) return e;
      fell = e.edition;
      return { ...e, edition: fallback };
    });
    if (fell) deps.say('live.content.editionFallback', { code: fell, fallback });
    return out;
  };

  const applyItems = async (verb: 'show' | 'queue' | 'next', raw: unknown) => {
    const list = runSheetOf(live.getState().show);
    // Entries of a re-sent document replace that document's entries, so their ids stay free.
    const docs = new Set<string>();
    if (Array.isArray(raw)) for (const e of raw) if (isObj(e) && isObj(e.group) && typeof e.group.docId === 'string') docs.add(e.group.docId);
    let entries = cleanEntries(raw, new Set(list.filter((r) => !(r.group && docs.has(r.group.docId))).map((r) => r.id)));
    if (entries.length === 0) return;
    entries = await verseEditions(entries);
    const now = runSheetOf(live.getState().show);
    const position = bibleLayersOf(live)?.state.getState().runItem ?? null;
    const after = verb === 'queue' ? null : position && now.some((r) => r.id === position) ? position : '';
    const { list: next, placed } = placeEntries(now, entries, after);
    if (placed.length < entries.length) deps.say('live.bible.runFull', { max: MAX_RUN_ITEMS });
    if (placed.length === 0) return;
    // Replaced entries whose id changed: position, cue and card follow the entry of the same cue.
    const kept = new Set(next.map((r) => r.id));
    const moved = new Map<string, string>();
    for (const old of now) {
      const g = old.group;
      if (!g || !g.cueId || kept.has(old.id)) continue;
      const to = placed.find((p) => p.group?.docId === g.docId && p.group.cueId === g.cueId);
      if (to) moved.set(old.id, to.id);
    }
    controller.follow(moved);
    live.setState((s) => ({ show: withRunSheet(s.show, next) }));
    const first = placed[0]!;
    if (verb === 'next') controller.cue(first.id);
    else if (verb === 'show') await (bibleLayersOf(live)?.goRun(first.id) ?? controller.take(first));
  };

  const apply = async (message: LiveMessage) => {
    switch (message.type) {
      case 'items':
        return applyItems(message.verb, message.entries);
      case 'control':
        if (message.action === 'next') await controller.next();
        else if (message.action === 'prev') await controller.prev();
        else if (message.action === 'take') await controller.takeNext();
        else if (message.action === 'clear') controller.clear();
        return;
      default:
        handlers.get(message.type)?.(message, live);
    }
  };

  /** Applies held items in order; a gap takes the pending messages again. */
  const drain = () => {
    if (!ready || disposed) return;
    held.sort((a, b) => a.seq - b.seq);
    while (held.length > 0) {
      const item = held[0]!;
      if (item.seq <= applied) {
        held.shift();
        continue;
      }
      if (item.seq > applied + 1) {
        void take();
        return;
      }
      held.shift();
      applied = item.seq;
      const message = item.message;
      chain = chain.then(() => (disposed ? undefined : apply(message))).catch(deps.fail);
      deps.applied(applied);
    }
  };

  const take = async () => {
    if (taking) {
      again = true;
      return;
    }
    taking = true;
    try {
      do {
        again = false;
        const pending = await deps.takePending(applied);
        if (disposed) return;
        held.push(...pending);
      } while (again);
    } catch (e) {
      // The next event tries again.
      deps.fail(e);
      return;
    } finally {
      taking = false;
    }
    held.sort((a, b) => a.seq - b.seq);
    const first = held.find((h) => h.seq > applied);
    // Rust keeps no message that fills the gap: those were dropped (too many, or older than a
    // minute); go on after them.
    if (first && first.seq > applied + 1) applied = first.seq - 1;
    drain();
  };

  const start = () => {
    if (ready || disposed) return;
    ready = true;
    if (timer !== null) clearTimer(timer);
    timer = null;
    offShow();
    void take();
    for (const e of early.splice(0)) e.run();
  };

  // Persistence puts the loaded show in place (with `showFile`); entries applied before would go.
  // Pending messages are only taken once the listener is attached (listen first, then take).
  let listening = false;
  const offShow = live.subscribe((s) => listening && s.showFile && start());
  void deps
    .listen((item) => {
      if (disposed) return;
      held.push(item);
      drain();
    })
    .then(
      (off) => {
        if (disposed) off();
        else unlisten = off;
        listening = true;
        if (live.getState().showFile) start();
        else timer = setTimer(start, LOAD_WAIT_MS);
      },
      (e) => deps.fail(e),
    );

  return {
    applied: () => applied,
    local(message) {
      return new Promise<void>((resolve, reject) => {
        const run = () => {
          chain = chain
            .then(async () => {
              if (disposed) throw new Error('live receiver closed');
              await apply(message);
            })
            .then(resolve, reject);
        };
        if (disposed) reject(new Error('live receiver closed'));
        else if (ready) run();
        else early.push({ run, reject });
      });
    },
    dispose() {
      disposed = true;
      for (const e of early.splice(0)) e.reject(new Error('live receiver closed'));
      offShow();
      if (timer !== null) clearTimer(timer);
      unlisten?.();
    },
  };
}
