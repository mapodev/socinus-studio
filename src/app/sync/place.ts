/**
 * Reading places across devices (sync spec §7.6): Studio tells the sync file where it reads now
 * (link group A, a work opened at a section) and shows where another device read last as a quiet
 * offer ("Continue reading at John 3:16 — from iPhone"). Nothing ever moves the reader on its own.
 *
 * The place restored at start-up is not sent (spec: starting a device must not take the place away
 * from the device that was really read on): changes count only after the start has settled.
 */
import { useEffect, useState } from 'react';
import { inTauri, listenSyncShared, listenSyncStatus, syncApi, type Anchor, type PlaceOffer } from '../../ipc/api';
import { currentLabel } from '../../ipc/windows';
import { useMenuContext } from '../menu/state';
import { useLinks, type Passage } from '../store';

/** Start-up restores sessions and link groups within this time; changes before it are not places. */
export const SETTLE_MS = 4000;
/** A passage must stay this long to count as read (leafing through sends nothing). */
export const DWELL_MS = 2000;

const DISMISSED_KEY = 'sozzini.sync.placeOfferDismissed';

let settledAt = Number.POSITIVE_INFINITY;

const samePlace = (a: Passage, b: Passage) => a.book === b.book && a.chapter === b.chapter && (a.verse ?? 1) === (b.verse ?? 1);

/** The verse a passage stands for: its first verse, or verse 1 of the chapter. */
export function placeAnchor(p: Passage, edition: string | null): Anchor {
  const canon = p.book * 1_000_000 + p.chapter * 1_000 + (p.verse ?? 1);
  return { type: 'bible', version: edition, canonFrom: canon, canonTo: canon };
}

/** Sends a place (ignored before the start settled, and by Rust while not linked). */
export function sendPlace(anchor: Anchor, now = Date.now()): void {
  if (!inTauri() || now < settledAt) return;
  void syncApi.setPlace(anchor).catch(() => undefined);
}

/**
 * The edition read (spec: `ed`): that of the active reader; without an active reader no edition
 * (allowed by the spec: the other device opens the place in its own Bible) rather than a guess.
 */
export function readEdition(): string | null {
  const m = useMenuContext.getState();
  return m.activeKind === 'reader' ? m.readerVersion : null;
}

/**
 * Records the passage of link group A as this device's reading place, after it stayed for
 * `DWELL_MS` (link groups are shared by the windows: only the main window records them; work
 * places are sent by the window that opens the work). Returns the stop function.
 */
export function startPlaceRecorder(): () => void {
  if (!inTauri()) return () => undefined;
  let timer: number | undefined;
  let last: Passage | null = null;
  const settle = window.setTimeout(() => {
    settledAt = Date.now();
    last = useLinks.getState().passage.A;
  }, SETTLE_MS);
  if (currentLabel() !== 'main') return () => window.clearTimeout(settle);
  const unsub = useLinks.subscribe((s, prev) => {
    const p = s.passage.A;
    if (p === prev.passage.A) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (Date.now() < settledAt || (last && samePlace(last, p))) return;
      last = p;
      sendPlace(placeAnchor(p, readEdition()));
    }, DWELL_MS);
  });
  return () => {
    window.clearTimeout(settle);
    window.clearTimeout(timer);
    unsub();
  };
}

/** Whether an offer was dismissed (or followed) here; kept per offer, never in the sync file. */
export function isDismissed(o: Pick<PlaceOffer, 'id' | 'stamp'>): boolean {
  try {
    return localStorage.getItem(DISMISSED_KEY) === `${o.id}@${o.stamp}`;
  } catch {
    return false;
  }
}

export function dismissOffer(o: Pick<PlaceOffer, 'id' | 'stamp'>): void {
  try {
    localStorage.setItem(DISMISSED_KEY, `${o.id}@${o.stamp}`);
  } catch {
    /* storage unavailable: the offer stays */
  }
}

/** The offer of another device's reading place, refreshed when places or the sync state change. */
export function usePlaceOffer(): [PlaceOffer | null, () => void] {
  const [offer, setOffer] = useState<PlaceOffer | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!inTauri()) return;
    let alive = true;
    const stops: (() => void)[] = [];
    const keep = (p: Promise<() => void>) => void p.then((u) => (alive ? stops.push(u) : u())).catch(() => undefined);
    keep(listenSyncShared((s) => s.places && setTick((n) => n + 1)));
    let linked: boolean | null = null;
    keep(
      listenSyncStatus((s) => {
        if (s.linked !== linked) {
          linked = s.linked;
          setTick((n) => n + 1);
        }
      }),
    );
    return () => {
      alive = false;
      stops.forEach((u) => u());
    };
  }, []);
  useEffect(() => {
    if (!inTauri()) return;
    let alive = true;
    syncApi
      .placeOffer()
      .then((o) => alive && setOffer(o && !isDismissed(o) ? o : null))
      .catch(() => alive && setOffer(null));
    return () => {
      alive = false;
    };
  }, [tick]);
  const dismiss = () => {
    if (offer) dismissOffer(offer);
    setOffer(null);
  };
  return [offer, dismiss];
}
