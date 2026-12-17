/**
 * A value that follows `value` without following every step of a burst: a held arrow key or
 * ⌥-hovering moves the reader's verse many times a second, and panels that load per verse (context
 * rail, Compare, cross references) should load the verse the user stops at, not every verse passed
 * on the way.
 *
 * A change after a quiet spell of `ms` milliseconds (a click) is taken at once; changes coming
 * faster than that are taken once they stop for `ms`. `hold` (a hidden dock tab) freezes the
 * value; when released it catches up at once. Values are compared with `Object.is`: pass
 * primitives (numbers, strings, keys).
 */
import { useEffect, useRef, useState } from 'react';

export function useSettledValue<T>(value: T, ms: number, hold = false): T {
  const [settled, setSettled] = useState(value);
  const held = useRef(hold);
  /** When `value` last changed (the start of a burst is taken at once). */
  const lastChange = useRef(Number.NEGATIVE_INFINITY);
  const seen = useRef(value);
  useEffect(() => {
    const now = Date.now();
    const quiet = now - lastChange.current >= ms;
    if (!Object.is(seen.current, value)) {
      seen.current = value;
      lastChange.current = now;
    }
    if (hold) {
      held.current = true;
      return;
    }
    if (Object.is(settled, value)) {
      held.current = false;
      return;
    }
    if (held.current || quiet) {
      held.current = false;
      setSettled(value);
      return;
    }
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms, hold, settled]);
  return settled;
}
