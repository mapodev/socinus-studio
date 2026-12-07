/**
 * HTML fallback of the context menu (browser preview, tests, platforms where the native popup
 * fails). Same entries as the native menu; keyboard: ↑/↓, Home/End, → opens a submenu, ← and Esc
 * close, Enter/Space run, letters jump to the next entry with that initial.
 */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Check, ChevronRight } from 'lucide-react';
import { formatKeys } from '../actions';
import type { MenuNode } from './types';
import './contextmenu.css';

type ItemNode = Extract<MenuNode, { type: 'item' }>;

interface ListProps {
  nodes: readonly MenuNode[];
  x: number;
  y: number;
  /** x of the parent's left edge, for flipping a submenu to the left. */
  flipX?: number;
  onRun: (node: ItemNode) => void;
  onClose: (all: boolean) => void;
  autoFocus: boolean;
  level: number;
}

function MenuList({ nodes, x, y, flipX, onRun, onClose, autoFocus, level }: ListProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  const [open, setOpen] = useState<{ index: number; x: number; y: number; flipX: number; focus: boolean } | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    let nx = x;
    if (nx + r.width > window.innerWidth - 4) nx = flipX != null ? Math.max(4, flipX - r.width) : Math.max(4, window.innerWidth - r.width - 4);
    const ny = Math.max(4, Math.min(y, window.innerHeight - r.height - 4));
    setPos({ x: nx, y: ny });
  }, [x, y, flipX]);

  useEffect(() => {
    if (autoFocus) ref.current?.querySelector<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"])')?.focus();
  }, [autoFocus]);

  const buttons = () => [...(ref.current?.querySelectorAll<HTMLElement>(':scope > [role^="menuitem"]') ?? [])];

  const openSub = (index: number, el: HTMLElement, focus: boolean) => {
    const r = el.getBoundingClientRect();
    setOpen({ index, x: r.right - 2, y: r.top - 5, flipX: r.left + 2, focus });
  };

  const activate = (n: ItemNode, el: HTMLElement) => {
    if (!n.enabled) return;
    if (n.children) openSub(nodes.indexOf(n), el, true);
    else {
      onClose(true);
      onRun(n);
    }
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const list = buttons();
    const enabled = list.filter((b) => b.getAttribute('aria-disabled') !== 'true');
    const cur = enabled.indexOf(document.activeElement as HTMLElement);
    const focusAt = (i: number) => enabled[(i + enabled.length) % enabled.length]?.focus();
    const node = nodes[Number((document.activeElement as HTMLElement | null)?.dataset.index)] as ItemNode | undefined;
    switch (e.key) {
      case 'ArrowDown':
        focusAt(cur + 1);
        break;
      case 'ArrowUp':
        focusAt(cur < 0 ? -1 : cur - 1);
        break;
      case 'Home':
        focusAt(0);
        break;
      case 'End':
        focusAt(-1);
        break;
      case 'ArrowRight':
        if (node?.children && node.enabled) openSub(nodes.indexOf(node), document.activeElement as HTMLElement, true);
        break;
      case 'ArrowLeft':
        if (level > 0) onClose(false);
        break;
      case 'Escape':
        onClose(level === 0);
        break;
      case 'Enter':
      case ' ':
        if (node) activate(node, document.activeElement as HTMLElement);
        break;
      case 'Tab':
        break;
      default: {
        if (e.key.length !== 1 || e.metaKey || e.ctrlKey || e.altKey) return;
        const ch = e.key.toLocaleLowerCase();
        const next = [...enabled.slice(cur + 1), ...enabled.slice(0, cur + 1)].find((b) => b.textContent?.trim().toLocaleLowerCase().startsWith(ch));
        next?.focus();
      }
    }
    e.preventDefault();
    e.stopPropagation();
  };

  const sub = open ? (nodes[open.index] as ItemNode | undefined) : undefined;

  return (
    <>
      <div ref={ref} className="ctxm" role="menu" style={{ left: pos.x, top: pos.y }} onKeyDown={onKeyDown} onContextMenu={(e) => e.preventDefault()}>
        {nodes.map((n, i) =>
          n.type === 'separator' ? (
            <div key={i} className="ctxm-sep" role="separator" />
          ) : (
            <div
              key={n.id}
              role={n.checked != null ? 'menuitemcheckbox' : 'menuitem'}
              aria-checked={n.checked ?? undefined}
              aria-disabled={!n.enabled || undefined}
              aria-haspopup={n.children ? 'menu' : undefined}
              aria-expanded={n.children ? open?.index === i : undefined}
              tabIndex={-1}
              data-index={i}
              className={`ctxm-item${n.enabled ? '' : ' disabled'}${!n.enabled && !n.children && !n.run ? ' info' : ''}${open?.index === i ? ' open' : ''}`}
              onMouseEnter={(e) => {
                if (n.enabled) e.currentTarget.focus();
                if (n.children && n.enabled) openSub(i, e.currentTarget, false);
                else setOpen(null);
              }}
              onClick={(e) => activate(n, e.currentTarget)}
            >
              <span className="ctxm-check">{n.checked ? <Check size={13} /> : null}</span>
              <span className="ctxm-label">{n.label}</span>
              {n.accel && <span className="ctxm-accel">{formatKeys(n.accel)}</span>}
              {n.children && <ChevronRight size={13} className="ctxm-more" />}
            </div>
          ),
        )}
      </div>
      {open && sub?.children && (
        <MenuList
          key={open.index}
          nodes={sub.children}
          x={open.x}
          y={open.y}
          flipX={open.flipX}
          onRun={onRun}
          autoFocus={open.focus}
          level={level + 1}
          onClose={(all) => {
            if (all) onClose(true);
            else {
              setOpen(null);
              buttons().find((b) => Number(b.dataset.index) === open.index)?.focus();
            }
          }}
        />
      )}
    </>
  );
}

function HtmlMenu({ nodes, x, y, onRun, onClose }: { nodes: readonly MenuNode[]; x: number; y: number; onRun: (n: ItemNode) => void; onClose: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const restore = document.activeElement as HTMLElement | null;
    const down = (e: MouseEvent) => {
      if (!host.current?.contains(e.target as Node)) onClose();
    };
    const blur = () => onClose();
    window.addEventListener('mousedown', down, true);
    window.addEventListener('blur', blur);
    window.addEventListener('resize', blur);
    return () => {
      window.removeEventListener('mousedown', down, true);
      window.removeEventListener('blur', blur);
      window.removeEventListener('resize', blur);
      restore?.focus?.({ preventScroll: true });
    };
  }, [onClose]);
  return (
    <div ref={host} className="ctxm-layer">
      <MenuList nodes={nodes} x={x} y={y} onRun={onRun} onClose={() => onClose()} autoFocus level={0} />
    </div>
  );
}

let root: Root | null = null;
let hostEl: HTMLDivElement | null = null;

export function closeHtmlMenu(): void {
  root?.render(null);
}

/** Shows the HTML menu at client coordinates. */
export function popupHtml(nodes: readonly MenuNode[], onRun: (node: ItemNode) => void, at: { x: number; y: number }): void {
  if (!hostEl) {
    hostEl = document.createElement('div');
    hostEl.className = 'ctxm-host';
    document.body.appendChild(hostEl);
    root = createRoot(hostEl);
  }
  root?.render(<HtmlMenu key={`${at.x}:${at.y}:${Date.now()}`} nodes={nodes} x={at.x} y={at.y} onRun={onRun} onClose={closeHtmlMenu} />);
}

export { HtmlMenu as HtmlMenuForTests };
