/**
 * What a panel shows of a value it follows (the word of its link group). Background tabs stay
 * mounted, so a panel that followed every change would load each clicked word even while hidden,
 * and clicking through a verse would start a full load per word. Instead:
 * - hidden: it keeps what it shows; a panel never shown yet shows `idle` (no load at all);
 * - shown again: it catches up at once;
 * - visible: it follows after `delayMs` without further changes (only the word the user stops at
 *   is loaded).
 * Values compare by `key`, so a value rebuilt on every render does not count as a change.
 */
import { useEffect, useRef, useState } from 'react';

export const FOLLOW_DELAY_MS = 150;

export function useFollowWhileVisible<T>(value: T, visible: boolean, opts: { key: (v: T) => string; idle: T; delayMs?: number }): T {
  const { key, idle, delayMs = FOLLOW_DELAY_MS } = opts;
  const [shown, setShown] = useState<{ v: T }>(() => ({ v: visible ? value : idle }));
  const latest = useRef(value);
  latest.current = value;
  const wasVisible = useRef(visible);
  const wanted = key(value);
  const current = key(shown.v);
  useEffect(() => {
    const appeared = visible && !wasVisible.current;
    wasVisible.current = visible;
    if (!visible || wanted === current) return;
    if (appeared) {
      setShown({ v: latest.current });
      return;
    }
    const id = setTimeout(() => setShown({ v: latest.current }), delayMs);
    return () => clearTimeout(id);
  }, [wanted, current, visible, delayMs]);
  return shown.v;
}
