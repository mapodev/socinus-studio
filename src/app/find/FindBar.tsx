/**
 * Find bar of a reading panel (V040-ACCORDANCE #7): ⌘F / Ctrl+F opens it inside the active reader
 * or work panel, the typed text is found live in the rendered text (case- and accent-insensitive
 * by default, Greek and Hebrew included), "n of m", Enter / ⇧Enter step, "highlight all" paints
 * every match, Esc closes. Follows the panel's content (new chapter, other mode) by observing it.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { ChevronDown, ChevronUp, Highlighter, X } from 'lucide-react';
import { useT } from '../i18n';
import { collectText, DEFAULT_SKIP, fieldOf, markField, matchRanges, paint, revealField, revealRange, revealSlot, slotOf, unpaint, type Collected } from './domFind';
import { findMatches, stepIndex, type FindMatch, type FindOptions } from './findModel';
import { FIND_REVEAL_EVENT, registerFind } from './registry';
import './texts';
import './find.css';

/** Remembered for the session: "highlight all" and the match options. */
const remembered: { all: boolean; opts: FindOptions } = { all: true, opts: {} };

export interface FindBarProps {
  owner: string;
  root: RefObject<HTMLElement | null>;
  /** Selector of elements whose text is not searched (default: buttons, sup, hidden helpers). */
  skip?: string;
  /** Changes when ⌘F is pressed again while open: focus and select the field. */
  focusTick: number;
  onClose: () => void;
}

export function FindBar({ owner, root, skip = DEFAULT_SKIP, focusTick, onClose }: FindBarProps) {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [opts, setOpts] = useState<FindOptions>(remembered.opts);
  const [all, setAll] = useState(remembered.all);
  const [matches, setMatches] = useState<FindMatch[]>([]);
  const [current, setCurrent] = useState(-1);
  const collected = useRef<Collected>({ nodes: [], segments: [] });
  /** Scroll to the current match after the next paint (navigation, new query), not after a content refresh. */
  const reveal = useRef(false);

  useLayoutEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [focusTick]);

  const run = useCallback(
    (keepPosition: boolean) => {
      const el = root.current;
      if (!el || !query.trim()) {
        collected.current = { nodes: [], segments: [] };
        setMatches([]);
        setCurrent(-1);
        return;
      }
      const c = collectText(el, skip);
      collected.current = c;
      const found = findMatches(c.segments, query, opts);
      setMatches(found);
      if (!keepPosition) reveal.current = found.length > 0;
      const visible = keepPosition ? 0 : firstVisible(matchRanges(c, found.slice(0, 2000), query, opts, skip), el);
      setCurrent((prev) => {
        if (found.length === 0) return -1;
        if (keepPosition && prev >= 0) return Math.min(prev, found.length - 1);
        return visible;
      });
    },
    [root, skip, query, opts],
  );

  // New query or options: search again after a short pause.
  useEffect(() => {
    const timer = window.setTimeout(() => run(false), 90);
    return () => window.clearTimeout(timer);
  }, [run]);

  // The panel's content changed (other chapter, mode, font …): search again, keep the position.
  useEffect(() => {
    const el = root.current;
    if (!el || typeof MutationObserver === 'undefined') return;
    let timer = 0;
    const obs = new MutationObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => run(true), 200);
    });
    obs.observe(el, { childList: true, subtree: true, characterData: true });
    return () => {
      obs.disconnect();
      window.clearTimeout(timer);
    };
  }, [root, run]);

  useEffect(() => {
    const ranges = matchRanges(collected.current, matches, query, opts, skip);
    const cur = current >= 0 ? (ranges[current] ?? null) : null;
    paint(owner, all ? ranges.filter((r): r is Range => r !== null) : [], cur);
    const field = current >= 0 && matches[current] ? fieldOf(collected.current, matches[current]) : null;
    markField(root.current, field?.field ?? null);
    if (reveal.current && current >= 0 && matches[current]) {
      root.current?.dispatchEvent(new Event(FIND_REVEAL_EVENT));
      if (cur) revealRange(cur, root.current);
      else if (field) revealField(field);
      else {
        // A row of a virtualized list outside the window: scroll it in; the list re-renders and
        // the content observer paints the match then.
        const slot = slotOf(collected.current, matches[current]);
        if (slot) revealSlot(slot);
      }
    }
    reveal.current = false;
    // `query`/`opts`/`skip` belong to `matches` (set together in `run`).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [owner, root, matches, current, all]);

  useEffect(
    () => () => {
      unpaint(owner);
      markField(root.current, null);
    },
    [owner, root],
  );

  // Typing in a text area of the panel changes no DOM node: search again on input too.
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    let timer = 0;
    const onInput = (e: Event) => {
      if ((e.target as Element | null)?.closest?.('.find-bar')) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => run(true), 200);
    };
    el.addEventListener('input', onInput);
    return () => {
      el.removeEventListener('input', onInput);
      window.clearTimeout(timer);
    };
  }, [root, run]);

  const step = (dir: 1 | -1) => {
    if (matches.length === 0) return;
    reveal.current = true;
    setCurrent((c) => stepIndex(c, matches.length, dir));
  };

  const setOpt = (key: keyof FindOptions) => {
    const next = { ...opts, [key]: !opts[key] };
    remembered.opts = next;
    setOpts(next);
  };
  const toggleAll = () => {
    remembered.all = !all;
    setAll(!all);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      step(e.shiftKey ? -1 : 1);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  };

  const counter = !query.trim() ? '' : matches.length === 0 ? t('find.none') : t('find.count', { n: current + 1, m: matches.length });
  return (
    <div className="find-bar" role="search" aria-label={t('find.label')} onKeyDown={onKeyDown}>
      <input
        ref={input}
        type="search"
        className="find-input"
        value={query}
        placeholder={t('find.placeholder')}
        aria-label={t('find.label')}
        spellCheck={false}
        onChange={(e) => setQuery(e.target.value)}
      />
      <span className={`find-count${query.trim() && matches.length === 0 ? ' none' : ''}`} aria-hidden>
        {counter}
      </span>
      <span className="sr-only" role="status" aria-live="polite">
        {matches.length > 0 ? t('find.status', { n: current + 1, m: matches.length }) : counter}
      </span>
      <Toggle on={!!opts.matchCase} title={t('find.case')} onClick={() => setOpt('matchCase')}>
        Aa
      </Toggle>
      <Toggle on={!!opts.matchAccents} title={t('find.accents')} onClick={() => setOpt('matchAccents')}>
        á
      </Toggle>
      <Toggle on={!!opts.wholeWord} title={t('find.word')} onClick={() => setOpt('wholeWord')}>
        <span className="find-word">ab</span>
      </Toggle>
      <Toggle on={all} title={t('find.all')} onClick={toggleAll}>
        <Highlighter size={14} aria-hidden />
      </Toggle>
      <button type="button" className="icon-btn" onClick={() => step(-1)} disabled={matches.length === 0} aria-label={t('find.prev')} title={t('find.prev')}>
        <ChevronUp size={15} aria-hidden />
      </button>
      <button type="button" className="icon-btn" onClick={() => step(1)} disabled={matches.length === 0} aria-label={t('find.next')} title={t('find.next')}>
        <ChevronDown size={15} aria-hidden />
      </button>
      <button type="button" className="icon-btn" onClick={onClose} aria-label={t('find.close')} title={t('find.close')}>
        <X size={15} aria-hidden />
      </button>
    </div>
  );
}

function Toggle({ on, title, onClick, children }: { on: boolean; title: string; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className={`icon-btn find-toggle${on ? ' active' : ''}`} aria-pressed={on} aria-label={title} title={title} onClick={onClick}>
      {children}
    </button>
  );
}

/** First match at or below the top of the visible area (0 without layout, e.g. in tests). */
function firstVisible(ranges: readonly (Range | null)[], root: HTMLElement): number {
  const top = root.getBoundingClientRect?.().top ?? 0;
  for (let i = 0; i < ranges.length; i += 1) {
    const r = ranges[i];
    // Not rendered (a row of a virtualized list outside the window): not visible either.
    if (!r) continue;
    const rect = typeof r.getBoundingClientRect === 'function' ? r.getBoundingClientRect() : null;
    if (!rect || (rect.width === 0 && rect.height === 0)) return 0;
    if (rect.bottom >= top) return i;
  }
  return 0;
}

/**
 * Find on page for a panel: registers the ⌘F opener under the panel id and returns the bar to
 * render (outside the searched element, so the bar's own text is not found).
 */
export function useFindBar(panelId: string, root: RefObject<HTMLElement | null>, opts: { skip?: string; focusBack?: () => void; enabled?: boolean } = {}) {
  const [open, setOpen] = useState(false);
  const [tick, setTick] = useState(0);
  const openBar = useCallback(() => {
    setOpen(true);
    setTick((n) => n + 1);
  }, []);
  const { skip, focusBack, enabled = true } = opts;
  // Only while the panel shows searchable text (else ⌘F falls back to the search panel).
  useEffect(() => (enabled ? registerFind(panelId, openBar) : undefined), [panelId, openBar, enabled]);
  useEffect(() => {
    if (!enabled) setOpen(false);
  }, [enabled]);
  const bar = useMemo(
    () =>
      open && enabled ? (
        <FindBar
          owner={panelId}
          root={root}
          skip={skip}
          focusTick={tick}
          onClose={() => {
            setOpen(false);
            (focusBack ?? (() => root.current?.focus()))();
          }}
        />
      ) : null,
    [open, enabled, panelId, root, skip, tick, focusBack],
  );
  return { bar, open: openBar, isOpen: open };
}
