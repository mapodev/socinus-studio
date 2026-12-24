/**
 * The Live Studio's run-sheet state in a workspace window (package S9): `live:state` as it
 * arrives (Rust relays every publish, at most 10 per second, the last one always), and the kept
 * state once at start. Null while the Live Studio is closed.
 */
import { useEffect, useState } from 'react';
import { inTauri, listenHere, liveBridgeApi, LIVE_STATE, type LiveBridgeState } from '../../ipc/api';

export interface LiveStateHook {
  state: LiveBridgeState | null;
  /** The first answer came (until then the dock does not claim the Live Studio is closed). */
  ready: boolean;
}

export function useLiveState(): LiveStateHook {
  const [hook, setHook] = useState<LiveStateHook>({ state: null, ready: !inTauri() });
  useEffect(() => {
    if (!inTauri()) return;
    let alive = true;
    let heard = false;
    let off: (() => void) | null = null;
    // Listen first, then ask: a state published in between is not lost, and an event that came
    // before the answer wins over it.
    void listenHere<LiveBridgeState | null>(LIVE_STATE, (e) => {
      heard = true;
      if (alive) setHook({ state: e.payload ?? null, ready: true });
    })
      .then((unlisten) => {
        if (!alive) {
          unlisten();
          return undefined;
        }
        off = unlisten;
        return liveBridgeApi.state();
      })
      .then((state) => {
        if (alive && !heard) setHook({ state: state ?? null, ready: true });
      })
      .catch(() => {
        if (alive && !heard) setHook({ state: null, ready: true });
      });
    return () => {
      alive = false;
      off?.();
    };
  }, []);
  return hook;
}
