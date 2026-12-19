/**
 * The Live Studio's run-sheet state for the workspace windows (`live_publish`, package S3): phase,
 * the acknowledged sequence number, the entry on air, the next entry and every entry's id, kind,
 * label and group. Labels only: no payload, no notes, no text of a work (Rust cuts labels and
 * drops other fields too). Sent when it changed, at most every `PUBLISH_MS`.
 */
import { LIVE_BRIDGE_LIMITS, type LiveBridgeState, type LiveStateEntry } from '../../ipc/api';
import type { RunItem } from '../scene/model';
import { bibleLayersOf, runSheetOf } from '../sources/bible';
import type { LiveStore } from '../store';
import { passageLabel, rangesOfPairs } from '../verses';
import { contentStateOf } from './cards';
import { contentLabel, type T } from './labels';
import type { ContentController } from './run';

/** Shortest time between two states (Rust coalesces to 10 per second as well). */
export const PUBLISH_MS = 100;

/** At most `max` characters (code points), as Rust cuts them. */
const cut = (text: string, max: number): string => {
  const chars = Array.from(text);
  return chars.length > max ? chars.slice(0, max).join('') : text;
};

const utf8 = new TextEncoder();
/** Room left for the rest of the state (phase, ack, ids of on air and next). */
const STATE_MARGIN = 1024;

/**
 * The bridge state of a run sheet (pure apart from reading the stores). Labels and titles are cut
 * as Rust cuts them; entries past `LIVE_BRIDGE_LIMITS.stateBytes` are left out, so Rust never
 * refuses the state (and its `ack`).
 */
export function bridgeState(live: LiveStore, controller: ContentController, ack: number, t: T): LiveBridgeState {
  const s = live.getState();
  const editions = bibleLayersOf(live)?.state.getState().editions ?? [];
  const label = (item: RunItem): string => {
    if (item.kind === 'verse') return passageLabel(rangesOfPairs(item.ranges), editions.find((e) => e.code === item.edition));
    return contentLabel(item, t).text;
  };
  const { labelChars, stateBytes } = LIVE_BRIDGE_LIMITS;
  const entries: LiveStateEntry[] = [];
  let bytes = STATE_MARGIN;
  for (const item of runSheetOf(s.show)) {
    const entry: LiveStateEntry = {
      id: item.id,
      kind: item.kind,
      label: cut(label(item), labelChars),
      group: item.group ? { docId: item.group.docId, cueId: item.group.cueId, title: cut(item.group.title, labelChars), plannedS: item.group.plannedS } : null,
    };
    bytes += utf8.encode(JSON.stringify(entry)).length + 1;
    if (bytes > stateBytes) break;
    entries.push(entry);
  }
  return { phase: s.phase, ack, onAir: controller.onAirId(), next: controller.nextId(), entries };
}

export interface Publisher {
  /** Publishes soon (a new `ack`). */
  touch: () => void;
  dispose: () => void;
}

export function startPublisher(
  live: LiveStore,
  controller: ContentController,
  ack: () => number,
  t: () => T,
  publish: (state: LiveBridgeState) => Promise<void>,
  fail: (e: unknown) => void,
  setTimer: (fn: () => void, ms: number) => unknown = (fn, ms) => setTimeout(fn, ms),
): Publisher {
  let last = '';
  let timer: unknown = null;
  let disposed = false;

  const send = () => {
    timer = null;
    if (disposed) return;
    const state = bridgeState(live, controller, ack(), t());
    const json = JSON.stringify(state);
    if (json === last) return;
    last = json;
    publish(state).catch((e) => {
      // Sent again with the next change; the acknowledgement must get through at least.
      if (last === json) last = '';
      fail(e);
      publish({ ...state, entries: [] }).catch(() => undefined);
    });
  };
  const touch = () => {
    if (timer === null && !disposed) timer = setTimer(send, PUBLISH_MS);
  };

  const offs = [
    live.subscribe((s, prev) => {
      if (s.show !== prev.show || s.phase !== prev.phase) touch();
    }),
    contentStateOf(live).subscribe(touch),
  ];
  let watched: ReturnType<typeof bibleLayersOf> = null;
  let offBible: (() => void) | null = null;
  const watch = () => {
    const b = bibleLayersOf(live);
    if (b === watched) return;
    offBible?.();
    watched = b;
    offBible = b?.state.subscribe((s, prev) => (s.runItem !== prev.runItem || s.shown !== prev.shown || s.quiz !== prev.quiz || s.editions !== prev.editions) && touch()) ?? null;
  };
  watch();
  offs.push(live.subscribe(watch));
  touch();

  return {
    touch,
    dispose() {
      // A state still waiting carries the latest acknowledgement: without it a reopened window
      // would apply those messages again.
      if (timer !== null) send();
      disposed = true;
      offs.forEach((off) => off());
      offBible?.();
    },
  };
}
