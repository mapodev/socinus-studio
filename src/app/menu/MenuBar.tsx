/**
 * In-app menu bar for Windows and Linux, in the custom title bar left of the search box (like the
 * custom title bar of VS Code). Same model and state as the native macOS menu; keyboard handling
 * in `menubarNav.ts`. When the bar does not fit, it folds into one menu button.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Check, ChevronRight, Menu as MenuIcon } from 'lucide-react';
import { formatKeys } from '../actions';
import { useT } from '../i18n';
import { CLOSED, hoverEntry, levelItems, mnemonicMenu, navKey, openMenu, type NavState } from './menubarNav';
import type { RItem, RMenu, RNode } from './state';
import './menubar.css';

export interface MenuBarProps {
  menus: RMenu[];
  onRun: (item: RItem) => void;
  /** Called when a menu opens (lists are refreshed then). */
  onOpen?: () => void;
  /** Force the folded form (tests); otherwise it folds when the bar does not fit. */
  folded?: boolean;
}


export function MenuBar({ menus, onRun, onOpen, folded: forceFolded }: MenuBarProps) {
  const t = useT();
  const [nav, setNav] = useState<NavState>(CLOSED);
  const [autoFolded, setAutoFolded] = useState(false);
  const folded = forceFolded ?? autoFolded;
  const rootRef = useRef<HTMLDivElement>(null);
  const prevFocus = useRef<HTMLElement | null>(null);
  const needed = useRef(0);

  // Folded: one top-level menu whose entries are the menus.
  const shown = useMemo<RMenu[]>(
    () => (folded ? [{ id: 'more', label: t('menu.more'), mnemonic: null, items: menus.map((m) => ({ kind: 'submenu', id: `more-${m.id}`, label: m.label, enabled: true, items: m.items })) }] : menus),
    [folded, menus, t],
  );

  const navRef = useRef(nav);
  navRef.current = nav;
  const shownRef = useRef(shown);
  shownRef.current = shown;

  const focusBar = useCallback(() => {
    const active = document.activeElement as HTMLElement | null;
    if (active && !rootRef.current?.contains(active)) prevFocus.current = active;
    rootRef.current?.focus({ preventScroll: true });
  }, []);

  const restoreFocus = useCallback(() => {
    const el = prevFocus.current;
    prevFocus.current = null;
    if (el && el.isConnected) el.focus({ preventScroll: true });
    else if (rootRef.current?.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
  }, []);

  const update = useCallback(
    (next: NavState, run?: RItem) => {
      const was = navRef.current;
      navRef.current = next;
      setNav(next);
      if (next.mode === 'open' && was.mode !== 'open') onOpen?.();
      if (next.mode === 'closed' && was.mode !== 'closed') restoreFocus();
      else if (next.mode !== 'closed' && was.mode === 'closed') focusBar();
      // The previous focus comes back first, so editing commands act on the field the user was in.
      if (run) onRun(run);
    },
    [focusBar, onOpen, onRun, restoreFocus],
  );

  // Alt alone toggles the bar; Alt+letter opens a menu by its mnemonic; F10 like Alt.
  useEffect(() => {
    let armed = false;
    const down = (e: KeyboardEvent) => {
      if (e.key === 'Alt') {
        armed = !e.ctrlKey && !e.metaKey && !e.shiftKey;
        return;
      }
      armed = false;
      if (e.key === 'F10' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        update(navRef.current.mode === 'closed' ? { mode: 'bar', top: 0, path: [] } : CLOSED);
        return;
      }
      // AltGr (Ctrl+Alt) types characters on many layouts: not a mnemonic.
      if (e.altKey && !e.ctrlKey && !e.metaKey && /^Key[A-Z]$/.test(e.code)) {
        const i = mnemonicMenu(shownRef.current, e.code.slice(3));
        if (i != null) {
          e.preventDefault();
          update(openMenu(shownRef.current, i));
        }
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.key !== 'Alt' || !armed) return;
      armed = false;
      e.preventDefault();
      update(navRef.current.mode === 'closed' ? { mode: 'bar', top: 0, path: [] } : CLOSED);
    };
    const blur = () => {
      armed = false;
    };
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
      window.removeEventListener('blur', blur);
    };
  }, [update]);

  // A click outside closes the menu.
  useEffect(() => {
    if (nav.mode === 'closed') return;
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) update(CLOSED);
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [nav.mode, update]);

  // Fold when the titles do not fit into the space left of the search box.
  useLayoutEffect(() => {
    if (forceFolded != null) return;
    const el = rootRef.current;
    const box = el?.parentElement;
    if (!el || !box) return;
    const check = () => {
      if (!autoFolded) needed.current = [...el.querySelectorAll<HTMLElement>(':scope > .mb-top-wrap')].reduce((sum, w) => sum + w.offsetWidth + 1, 0);
      const room = box.clientWidth - (box.firstElementChild === el ? 0 : (box.firstElementChild as HTMLElement | null)?.offsetWidth ?? 0) - 8;
      const fold = needed.current > room;
      if (fold !== autoFolded) setAutoFolded(fold);
    };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(box);
    return () => ro.disconnect();
  }, [autoFolded, forceFolded, menus]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (nav.mode === 'closed' || e.ctrlKey || e.metaKey || e.altKey) return;
    const r = navKey(shown, nav, e.key);
    if (!r.handled) return;
    e.preventDefault();
    e.stopPropagation();
    update(r.state, r.run);
  };

  const clickTop = (i: number) => {
    if (nav.mode === 'open' && nav.top === i) update({ mode: 'bar', top: i, path: [] });
    else update(openMenu(shown, i, false));
  };

  const activeId = nav.mode === 'bar' ? `mb-top-${nav.top}` : nav.mode === 'open' ? `mb-${nav.top}-${nav.path.join('-')}` : undefined;

  return (
    <div
      ref={rootRef}
      className={`menubar${folded ? ' folded' : ''}${nav.mode !== 'closed' ? ' active' : ''}`}
      role="menubar"
      aria-label={t('menu.bar')}
      tabIndex={-1}
      aria-activedescendant={activeId}
      onKeyDown={onKeyDown}
      // Clicks must not take the focus away from the field an edit command should act on.
      onMouseDown={(e) => e.preventDefault()}
    >
      {shown.map((m, i) => {
        const open = nav.mode === 'open' && nav.top === i;
        const hot = nav.mode !== 'closed' && nav.top === i;
        return (
          <div key={m.id} className="mb-top-wrap">
            <button
              id={`mb-top-${i}`}
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={open}
              className={`mb-top${hot ? ' hot' : ''}${open ? ' open' : ''}`}
              tabIndex={-1}
              onClick={() => clickTop(i)}
              onPointerEnter={() => nav.mode === 'open' && nav.top !== i && update(openMenu(shown, i, false))}
              title={folded ? m.label : undefined}
              aria-label={folded ? m.label : undefined}
            >
              {folded ? <MenuIcon size={16} /> : <Mnemonic label={m.label} letter={nav.mode !== 'closed' ? m.mnemonic : null} />}
            </button>
            {open && <Dropdown menus={shown} nav={nav} level={0} items={m.items} onHover={(level, idx) => update(hoverEntry(shown, nav, level, idx))} onRun={(item) => update(CLOSED, item)} />}
          </div>
        );
      })}
    </div>
  );
}

function Mnemonic({ label, letter }: { label: string; letter: string | null }): ReactNode {
  if (!letter) return label;
  const i = label.toLowerCase().indexOf(letter);
  if (i < 0) return label;
  return (
    <>
      {label.slice(0, i)}
      <u>{label[i]}</u>
      {label.slice(i + 1)}
    </>
  );
}

interface DropdownProps {
  menus: RMenu[];
  nav: NavState;
  level: number;
  items: RNode[];
  /** DOM id of the entry a submenu belongs to (submenus are placed next to it). */
  anchorId?: string;
  onHover: (level: number, index: number) => void;
  onRun: (item: RItem) => void;
}

function Dropdown({ menus, nav, level, items, anchorId, onHover, onRun }: DropdownProps) {
  const sel = nav.path[level] ?? -1;
  const ref = useRef<HTMLDivElement>(null);
  // Submenus are fixed next to their entry (a scrolling parent menu would clip them), inside the
  // window: to the left when there is no room on the right, moved up when they would run off.
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const anchor = anchorId ? document.getElementById(anchorId) : null;
    if (!el || !anchor) return;
    const a = anchor.getBoundingClientRect();
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const left = a.right + 2 + w > window.innerWidth - 4 ? Math.max(4, a.left - w - 2) : a.right + 2;
    const top = Math.max(8, Math.min(a.top - 6, window.innerHeight - 8 - h));
    setPos({ left, top });
  }, [anchorId, items]);
  useEffect(() => {
    if (sel >= 0) ref.current?.querySelector(`[data-idx="${sel}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [sel]);
  const hasChecks = items.some((n) => n.kind === 'item' && n.checked != null);
  return (
    <div
      ref={ref}
      className={`mb-menu${level > 0 ? ' mb-sub' : ''}${hasChecks ? ' with-checks' : ''}`}
      role="menu"
      style={level > 0 ? (pos ?? { visibility: 'hidden' }) : undefined}
    >
      {items.map((n, i) => {
        if (n.kind === 'sep') return <div key={`s${i}`} className="mb-sep" role="separator" />;
        const id = `mb-${nav.top}-${[...nav.path.slice(0, level), i].join('-')}`;
        const hot = i === sel;
        if (n.kind === 'submenu') {
          const open = hot && nav.path.length > level + 1;
          return (
            <div key={n.id} className="mb-sub-wrap">
              <div
                id={id}
                data-idx={i}
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={open}
                aria-disabled={!n.enabled || undefined}
                className={`mb-item${hot ? ' hot' : ''}${n.enabled ? '' : ' disabled'}`}
                onPointerEnter={() => onHover(level, i)}
                onClick={() => onHover(level, i)}
              >
                <span className="mb-check" />
                <span className="mb-label">{n.label}</span>
                <ChevronRight size={14} className="mb-arrow" aria-hidden />
              </div>
              {open && <Dropdown menus={menus} nav={nav} level={level + 1} items={levelItems(menus, nav, level + 1)} anchorId={id} onHover={onHover} onRun={onRun} />}
            </div>
          );
        }
        const role = n.checked == null ? 'menuitem' : n.radio ? 'menuitemradio' : 'menuitemcheckbox';
        return (
          <div
            key={n.id}
            id={id}
            data-idx={i}
            role={role}
            aria-checked={n.checked == null ? undefined : n.checked}
            aria-disabled={!n.enabled || undefined}
            className={`mb-item${hot ? ' hot' : ''}${n.enabled ? '' : ' disabled'}`}
            onPointerEnter={() => onHover(level, i)}
            onClick={() => n.enabled && onRun(n)}
          >
            <span className="mb-check">{n.checked ? n.radio ? <span className="mb-dot" /> : <Check size={14} /> : null}</span>
            <span className="mb-label">{n.label}</span>
            {n.keys && <kbd className="mb-keys">{formatKeys(n.keys, false)}</kbd>}
          </div>
        );
      })}
    </div>
  );
}
