/**
 * Moving panels between windows: a panel becomes a `PanelTransfer` (kind, title, parameters with
 * passage, edition, link group …, and its scroll offsets) and is rebuilt in the other window.
 */
import type { DockviewApi, DockviewGroupPanel, IDockviewPanel, Position } from 'dockview-react';
import type { PanelTransfer } from '../../ipc/windows';

/** Scroll offsets of the scrollable elements inside `root` (document order). */
export function captureScroll(root: HTMLElement | null | undefined): number[] {
  if (!root) return [];
  return [...root.querySelectorAll<HTMLElement>('*')].filter((el) => el.scrollHeight > el.clientHeight).map((el) => el.scrollTop);
}

/** Restores offsets once the content is long enough (it may still be loading); gives up after ~2 s. */
export function restoreScroll(getRoot: () => HTMLElement | null | undefined, values: readonly number[]): void {
  if (!values.some((v) => v > 0)) return;
  let tries = 0;
  const step = () => {
    const root = getRoot();
    const els = root ? [...root.querySelectorAll<HTMLElement>('*')].filter((el) => el.scrollHeight > el.clientHeight) : [];
    let done = els.length >= values.length;
    values.forEach((v, i) => {
      const el = els[i];
      if (!el || v <= 0) return;
      if (el.scrollHeight - el.clientHeight >= v) el.scrollTop = v;
      else done = false;
    });
    if (!done && ++tries < 20) window.setTimeout(step, 100);
  };
  window.setTimeout(step, 50);
}

/** The transfer of one panel. */
export function panelTransfer(panel: IDockviewPanel): PanelTransfer {
  let scroll: number[] = [];
  try {
    scroll = captureScroll(panel.view.content.element);
  } catch {
    // Panels without rendered content have nothing to scroll.
  }
  return {
    id: panel.id,
    component: panel.api.component,
    title: panel.title,
    params: { ...(panel.params ?? {}) },
    ...(scroll.some((v) => v > 0) ? { scroll } : {}),
  };
}

/** Every panel of a dock, group by group (for merging windows). */
export function allTransfers(api: DockviewApi): PanelTransfer[] {
  return api.groups.flatMap((g) => g.panels.map(panelTransfer));
}

/** `id` if free, else a fresh id for the same kind. */
export function uniqueId(id: string, component: string, taken: (id: string) => boolean, now = Date.now()): string {
  if (!taken(id)) return id;
  for (let n = 1; ; n += 1) {
    const candidate = `${component}-${now}-${n}`;
    if (!taken(candidate)) return candidate;
  }
}

/** Is this a usable transfer of a known panel kind? (Events come from other windows.) */
export function validTransfer(t: unknown, known: ReadonlySet<string>): t is PanelTransfer {
  if (typeof t !== 'object' || t === null) return false;
  const r = t as Record<string, unknown>;
  return typeof r.id === 'string' && typeof r.component === 'string' && known.has(r.component) && typeof r.params === 'object' && r.params !== null && !Array.isArray(r.params);
}

/** Drop overlay side → direction of `addPanel` (center = as a tab). */
const SIDES: Record<Position, 'above' | 'below' | 'left' | 'right' | undefined> = { top: 'above', bottom: 'below', left: 'left', right: 'right', center: undefined };

export interface Placement {
  group?: DockviewGroupPanel;
  position?: Position;
  index?: number;
}

/**
 * Adds transferred panels: as tabs of the active group (or at a drop position). Unknown kinds are
 * skipped. Returns the ids of the added panels; the last one is active.
 */
export function addTransfers(api: DockviewApi, transfers: readonly unknown[], known: ReadonlySet<string>, at: Placement = {}): string[] {
  const ids: string[] = [];
  for (const t of transfers) {
    if (!validTransfer(t, known)) continue;
    const id = uniqueId(t.id, t.component, (x) => api.getPanel(x) != null);
    let position: Parameters<DockviewApi['addPanel']>[0]['position'];
    if (ids.length > 0) position = { referencePanel: ids[ids.length - 1]!, direction: 'within' };
    else if (at.group) {
      const side = at.position ? SIDES[at.position] : undefined;
      position = side ? { referenceGroup: at.group, direction: side } : { referenceGroup: at.group, direction: 'within', ...(at.index != null ? { index: at.index } : {}) };
    } else if (api.activeGroup) position = { referenceGroup: api.activeGroup, direction: 'within' };
    api.addPanel({ id, component: t.component, title: t.title, params: t.params, ...(position ? { position } : {}) });
    ids.push(id);
    if (t.scroll?.length) {
      const scroll = t.scroll;
      restoreScroll(() => api.getPanel(id)?.view.content.element, scroll);
    }
  }
  return ids;
}
