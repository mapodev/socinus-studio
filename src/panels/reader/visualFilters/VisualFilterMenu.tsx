/**
 * "Visual Filters" button of the reader header: a small menu with Off and the presets (radio items).
 * Presets that do not apply to the testament (cases in Hebrew) stay focusable but `aria-disabled`,
 * with the reason as visible subtext tied in by `aria-describedby`. The menu is fixed to the window
 * (repositioned on resize and scroll) so the header never clips it; Esc, Tab, a click outside or a
 * choice closes it; arrows, Home and End move between the items.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Palette } from 'lucide-react';
import type { Testament } from '../../../ipc/api';
import { useT } from '../../../app/i18n';
import { PRESET_IDS, presetAvailable, type PresetId } from './presets';
import { setVisualFilter, useVisualFilter } from './store';
import './filters.css';

export function VisualFilterMenu({ testament }: { testament: Testament }) {
  const t = useT();
  const active = useVisualFilter();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const reasonId = useId();

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      if (!btn.current) return;
      const r = btn.current.getBoundingClientRect();
      setPos({ top: r.bottom + 4, left: Math.max(8, Math.min(r.left, window.innerWidth - 300)) });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const m = menu.current;
    (m?.querySelector<HTMLButtonElement>('[aria-checked="true"]') ?? m?.querySelector<HTMLButtonElement>('button'))?.focus();
    const onDown = (e: MouseEvent) => {
      if (!menu.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
    // Focus only when the menu opens, not on every reposition.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, pos != null]);

  const close = () => {
    setOpen(false);
    btn.current?.focus();
  };
  const choose = (p: PresetId | null) => {
    if (p !== active) setVisualFilter(p);
    close();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (e.key === 'Tab') {
      setOpen(false);
      return;
    }
    const items = [...(menu.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      e.key === 'ArrowDown' ? (i + 1) % items.length
      : e.key === 'ArrowUp' ? (i - 1 + items.length) % items.length
      : e.key === 'Home' ? 0
      : e.key === 'End' ? items.length - 1
      : null;
    if (next == null) return;
    e.preventDefault();
    items[next]?.focus();
  };

  const item = (p: PresetId | null) => {
    const ok = p == null || presetAvailable(p, testament);
    return (
      <button
        key={p ?? 'off'}
        type="button"
        role="menuitemradio"
        aria-checked={active === p}
        className="vf-menu-item"
        aria-disabled={ok ? undefined : true}
        aria-describedby={ok ? undefined : reasonId}
        onClick={() => ok && choose(p)}
      >
        {p == null ? t('vf.off') : t(`vf.preset.${p}`)}
        {!ok && (
          <span id={reasonId} className="vf-menu-reason">
            {t('vf.onlyNt')}
          </span>
        )}
      </button>
    );
  };

  return (
    <>
      <button
        ref={btn}
        type="button"
        className={`icon-btn${active && presetAvailable(active, testament) ? ' active' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t('vf.menu')}
        title={t('vf.menu')}
        onClick={() => setOpen((o) => !o)}
      >
        <Palette size={16} />
      </button>
      {open &&
        pos &&
        createPortal(
          <div ref={menu} className="vf-menu" role="menu" aria-label={t('vf.menu')} style={{ top: pos.top, left: pos.left }} onKeyDown={onKey}>
            <div className="vf-menu-head" aria-hidden>
              {t('vf.menu')}
            </div>
            {item(null)}
            <div className="vf-menu-sep" role="separator" />
            {PRESET_IDS.map(item)}
          </div>,
          document.body,
        )}
    </>
  );
}
