/**
 * The linked run, Live Studio side (docs/livestream/PLAN.md §13.3 "Linked run", package S4; owner
 * decision O11): a cue change in the workspace (prompter key, presented slide) arrives as
 * `live:run-cue` with its `docId` and `cueId`. With "Follow the sermon" on, the first entry of that
 * group becomes *next*; with "Auto take" on for that document it goes on air. A cue whose group is
 * already on air (or holds the run's position) changes nothing, so a move the Live Studio caused
 * and the workspace echoes never comes back.
 *
 * The other way, a take publishes the entry on air with its group (`publish.ts`); the workspace
 * moves its prompter with `liveCueIndex` (`from/ids.ts`, used by `panels/prompter/run.ts`), tagged as a move from Live,
 * which it does not send back.
 *
 * The switches are the operator's, per computer (`localStorage` `sozzini.live.follow`): "Follow"
 * on by default, "Auto take" off for every document.
 */
import { createStore, type StoreApi } from 'zustand/vanilla';
import type { LiveRunCue } from '../../ipc/api';
import type { RunItem } from '../scene/model';
import { bibleLayersOf, runSheetOf } from '../sources/bible';
import type { LiveStore } from '../store';
import { contentStateOf } from './cards';
import type { ContentController } from './run';

export const FOLLOW_KEY = 'sozzini.live.follow';
/** Documents remembered with "Auto take" on. */
export const MAX_AUTO_DOCS = 50;

export interface FollowPrefs {
  /** "Follow the sermon": a cue change in the workspace makes its group next. */
  follow: boolean;
  /** Documents (`group.docId`) whose cue changes go on air by themselves. */
  auto: string[];
}

const DEFAULT_PREFS: FollowPrefs = { follow: true, auto: [] };

function cleanPrefs(v: unknown): FollowPrefs {
  if (typeof v !== 'object' || v === null) return DEFAULT_PREFS;
  const o = v as Partial<FollowPrefs>;
  const auto = Array.isArray(o.auto) ? o.auto.filter((d): d is string => typeof d === 'string' && d.length > 0 && d.length <= 64).slice(-MAX_AUTO_DOCS) : [];
  return { follow: o.follow !== false, auto };
}

/** The follow switches of this computer (read once, written on every change). */
export function followPrefs(storage: Pick<Storage, 'getItem' | 'setItem'> | null = typeof localStorage === 'undefined' ? null : localStorage): StoreApi<FollowPrefs> {
  let initial = DEFAULT_PREFS;
  try {
    initial = cleanPrefs(JSON.parse(storage?.getItem(FOLLOW_KEY) ?? 'null'));
  } catch {
    // A broken value: the defaults.
  }
  const store = createStore<FollowPrefs>()(() => initial);
  store.subscribe((s) => {
    try {
      storage?.setItem(FOLLOW_KEY, JSON.stringify(s));
    } catch {
      // Storage full or blocked: the switches hold for this session.
    }
  });
  return store;
}

/** Turns "Auto take" on or off for a document. */
export function setAutoTake(prefs: StoreApi<FollowPrefs>, docId: string, on: boolean): void {
  const rest = prefs.getState().auto.filter((d) => d !== docId);
  prefs.setState({ auto: on ? [...rest, docId].slice(-MAX_AUTO_DOCS) : rest });
}

/** The first entry of a document's cue in the run sheet. */
export function groupStart(list: readonly RunItem[], docId: string, cueId: string): RunItem | null {
  return list.find((r) => r.group?.docId === docId && r.group.cueId === cueId) ?? null;
}

const inGroup = (item: RunItem | undefined, docId: string, cueId: string) => item?.group?.docId === docId && item.group.cueId === cueId;

/**
 * Applies a cue change of the workspace: nothing when following is off or the group is unknown;
 * when the group is already on air or holds the position, only a cue of the same document left
 * from an earlier move is dropped (the preacher went back); else cues its first entry, or takes it
 * with "Auto take". Returns what it did.
 */
export async function followCue(live: LiveStore, controller: ContentController, prefs: FollowPrefs, cue: LiveRunCue): Promise<'off' | 'none' | 'there' | 'cued' | 'taken'> {
  if (!prefs.follow) return 'off';
  // From another window: checked before use.
  const { docId, cueId } = cue ?? {};
  if (typeof docId !== 'string' || typeof cueId !== 'string' || !docId || !cueId) return 'none';
  const list = runSheetOf(live.getState().show);
  const first = groupStart(list, docId, cueId);
  if (!first) return 'none';
  const byId = (id: string | null) => (id ? list.find((r) => r.id === id) : undefined);
  const position = bibleLayersOf(live)?.state.getState().runItem ?? null;
  // A cue of this document left from an earlier move is stale now (the preacher went back, or on).
  const stale = () => {
    const cued = contentStateOf(live).getState().cued;
    if (byId(cued)?.group?.docId === docId) controller.cue(null);
  };
  if (inGroup(byId(controller.onAirId()), docId, cueId) || inGroup(byId(position), docId, cueId)) {
    stale();
    return 'there';
  }
  if (prefs.auto.includes(docId)) {
    stale();
    const ok = await (bibleLayersOf(live)?.goRun(first.id) ?? controller.take(first));
    return ok ? 'taken' : 'none';
  }
  controller.cue(first.id);
  return 'cued';
}

export interface FollowDeps {
  /** Subscribes to `LIVE_RUN_CUE`; resolves to its unsubscribe. */
  listen: (handler: (cue: LiveRunCue) => void) => Promise<() => void>;
  prefs: StoreApi<FollowPrefs>;
  fail: (e: unknown) => void;
}

/**
 * Follows the workspace's cue changes in a Live Studio window; returns the stop function. One cue
 * is applied at a time; cues arriving meanwhile wait, and only the latest of them is applied (a
 * quick run of keys with "Auto take" puts the last cue on air, not every one on the way).
 */
export function startFollow(live: LiveStore, controller: ContentController, deps: FollowDeps): () => void {
  let disposed = false;
  let off: (() => void) | null = null;
  let waiting: LiveRunCue | null = null;
  let busy = false;
  const drain = async () => {
    busy = true;
    while (waiting && !disposed) {
      const cue = waiting;
      waiting = null;
      await followCue(live, controller, deps.prefs.getState(), cue).catch(deps.fail);
    }
    busy = false;
  };
  void deps
    .listen((cue) => {
      if (disposed) return;
      waiting = cue;
      if (!busy) void drain();
    })
    .then(
      (u) => {
        if (disposed) u();
        else off = u;
      },
      (e) => deps.fail(e),
    );
  return () => {
    disposed = true;
    off?.();
  };
}
