/**
 * Small building blocks of the audiobooks panel (plan 1.0.0 AB3): the cover with its placeholder,
 * the tab strip with arrow-key navigation, the progress bar and the three dancing bars of the book
 * that plays.
 */
import { useId, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { Headphones } from 'lucide-react';
import { useCoverSrc, type CoverOf } from '../../app/audio/library';

/** Up to two initials of a title, for the placeholder cover. */
export function initials(title: string): string {
  const words = title.split(/[\s\-–—:,.]+/u).filter((w) => /\p{L}/u.test(w));
  const big = words.filter((w) => /^\p{Lu}/u.test(w));
  const pick = (big.length >= 2 ? big : words).slice(0, 2);
  return pick.map((w) => [...w][0]!.toLocaleUpperCase()).join('');
}

/** A cover image that fades in once loaded; a quiet placeholder until then or without one. */
export function Cover({ book, title, src: given, className = '' }: { book?: CoverOf | null; title: string; src?: string | null; className?: string }) {
  const own = useCoverSrc(given === undefined ? (book ?? null) : null);
  const src = given === undefined ? own : given;
  const [loaded, setLoaded] = useState<string | null>(null);
  return (
    <span className={`ab-cover ${className}`}>
      <span className="ab-cover-ph" aria-hidden>
        <Headphones size={18} />
        <span>{initials(title)}</span>
      </span>
      {src && <img src={src} alt="" draggable={false} className={loaded === src ? 'is-loaded' : ''} onLoad={() => setLoaded(src)} />}
    </span>
  );
}

/** A bar of `value` (0–1). */
export function Progress({ value, className = '', label }: { value: number; className?: string; label?: string }) {
  const pct = Math.round(Math.min(1, Math.max(0, value)) * 1000) / 10;
  return (
    <span className={`ab-progress ${className}`} role={label ? 'progressbar' : undefined} aria-label={label} aria-valuemin={label ? 0 : undefined} aria-valuemax={label ? 100 : undefined} aria-valuenow={label ? Math.round(pct) : undefined} aria-hidden={label ? undefined : true}>
      <span style={{ '--v': `${pct}%` } as CSSProperties} />
    </span>
  );
}

/** The three bars of the book that plays (still while paused). */
export function Equalizer({ playing }: { playing: boolean }) {
  return (
    <span className={`ab-eq${playing ? ' is-playing' : ''}`} aria-hidden>
      <i />
      <i />
      <i />
    </span>
  );
}

export interface TabDef<K extends string> {
  key: K;
  label: ReactNode;
}

/** A tab strip: arrow keys, Home and End move between the tabs. */
export function Tabs<K extends string>({ tabs, value, onChange, label, className = '' }: { tabs: readonly TabDef<K>[]; value: K; onChange: (k: K) => void; label: string; className?: string }) {
  const base = useId();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const last = tabs.length - 1;
    const next = e.key === 'ArrowRight' ? (i === last ? 0 : i + 1) : e.key === 'ArrowLeft' ? (i === 0 ? last : i - 1) : e.key === 'Home' ? 0 : e.key === 'End' ? last : -1;
    if (next < 0) return;
    e.preventDefault();
    onChange(tabs[next]!.key);
    refs.current[next]?.focus();
  };
  return (
    <div className={`ab-tabs ${className}`} role="tablist" aria-label={label}>
      {tabs.map((tab, i) => (
        <button
          key={tab.key}
          ref={(el) => {
            refs.current[i] = el;
          }}
          type="button"
          role="tab"
          id={`${base}-${tab.key}`}
          aria-selected={value === tab.key}
          tabIndex={value === tab.key ? 0 : -1}
          className="ab-tab"
          onClick={() => onChange(tab.key)}
          onKeyDown={(e) => onKey(e, i)}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}
