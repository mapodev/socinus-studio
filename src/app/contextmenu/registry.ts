/**
 * Item registry of the context menus. Features contribute items per target kind (`contribute`),
 * groups give the order and the separators (`defineGroup`), and slots let a feature that lands
 * later supply the action of an item that is already placed (`provide`, see `hooks.ts`).
 * `resolveMenu` turns the contributions for one target into the menu that is shown.
 */
import { translate, type UiLang } from '../i18n';
import type { CtxItem, DynamicChild, MenuNode, Target, TargetKind, TargetMap, Tr } from './types';

interface GroupDef {
  order: number;
  /** Order overrides per target kind (the word menu starts with study, the verse menu with copy). */
  perKind?: Partial<Record<TargetKind, number>>;
}

/** Groups without a definition come last, in this order. */
const UNKNOWN_GROUP = 10_000;

export interface Registry {
  items: CtxItem[];
  groups: Map<string, GroupDef>;
  slots: Map<string, (target: never) => unknown>;
}

export function createRegistry(): Registry {
  return { items: [], groups: new Map(), slots: new Map() };
}

/** The registry of the app. */
export const registry = createRegistry();

/** Adds items; returns a function that removes them again. */
export function contribute<K extends TargetKind>(items: CtxItem<K> | readonly CtxItem<K>[], reg: Registry = registry): () => void {
  const list = (Array.isArray(items) ? items : [items]) as CtxItem[];
  for (const item of list) {
    const at = reg.items.findIndex((x) => x.id === item.id);
    if (at >= 0) reg.items[at] = item;
    else reg.items.push(item);
  }
  return () => {
    reg.items = reg.items.filter((x) => !list.includes(x));
  };
}

export function defineGroup(id: string, order: number, perKind?: Partial<Record<TargetKind, number>>, reg: Registry = registry): void {
  reg.groups.set(id, { order, perKind });
}

/** Supplies the action of a slot (an item placed in advance, shown once its slot is provided). */
export function provide<K extends TargetKind>(slot: string, run: (target: TargetMap[K]) => unknown, reg: Registry = registry): () => void {
  reg.slots.set(slot, run as (target: never) => unknown);
  return () => {
    if (reg.slots.get(slot) === run) reg.slots.delete(slot);
  };
}

export function hasSlot(slot: string, reg: Registry = registry): boolean {
  return reg.slots.has(slot);
}

export function runSlot(slot: string, target: Target, reg: Registry = registry): unknown {
  return (reg.slots.get(slot) as ((t: Target) => unknown) | undefined)?.(target);
}

function groupOrder(reg: Registry, group: string | undefined, kind: TargetKind): number {
  const g = reg.groups.get(group ?? '');
  if (!g) return UNKNOWN_GROUP;
  return g.perKind?.[kind] ?? g.order;
}

/** The items of a level (top level: no parent), filtered and in display order. */
export function itemsFor(target: Target, parent: string | undefined, reg: Registry = registry): CtxItem[] {
  const kind = target.kind;
  return reg.items
    .map((item, idx) => ({ item, idx }))
    .filter(({ item }) => item.parent === parent && item.kinds.includes(kind) && (item.visible?.(target as never) ?? true))
    .sort(
      (a, b) =>
        groupOrder(reg, a.item.group, kind) - groupOrder(reg, b.item.group, kind) ||
        (a.item.group ?? '').localeCompare(b.item.group ?? '') ||
        (a.item.order ?? 0) - (b.item.order ?? 0) ||
        a.idx - b.idx,
    )
    .map(({ item }) => item);
}

/** Drops leading, trailing and doubled separators. */
export function tidy(nodes: MenuNode[]): MenuNode[] {
  const out: MenuNode[] = [];
  for (const n of nodes) {
    if (n.type === 'separator' && (out.length === 0 || out.at(-1)!.type === 'separator')) continue;
    out.push(n);
  }
  while (out.at(-1)?.type === 'separator') out.pop();
  return out;
}

let dynCounter = 0;

function fromDynamic(children: readonly DynamicChild[], prefix: string): MenuNode[] {
  return tidy(
    children.map((c): MenuNode => {
      if (c === 'separator') return { type: 'separator' };
      dynCounter += 1;
      const kids = c.children ? fromDynamic(c.children, prefix) : undefined;
      return {
        type: 'item',
        id: `${prefix}#${dynCounter}`,
        label: c.label,
        enabled: (c.enabled ?? true) && (c.run != null || (kids?.length ?? 0) > 0),
        checked: c.checked,
        run: c.run,
        children: kids,
      };
    }),
  );
}

/** Resolves the menu of a target: visible items, labels in `lang`, submenus, separators. */
export async function resolveMenu(target: Target, lang: UiLang, reg: Registry = registry): Promise<MenuNode[]> {
  const tr: Tr = (key, vars) => translate(lang, key, vars);
  const level = async (parent: string | undefined, depth: number): Promise<MenuNode[]> => {
    const items = itemsFor(target, parent, reg);
    const nodes = await Promise.all(
      items.map(async (item): Promise<MenuNode | null> => {
        const t = target as never;
        let children: MenuNode[] | undefined;
        const nested = depth < 4 ? await level(item.id, depth + 1) : [];
        // A child list that fails to load (offline user data …) only drops that submenu.
        const loaded = item.children ? await (async () => item.children!(t, tr, lang))().catch((): DynamicChild[] => []) : [];
        const dynamic = fromDynamic(loaded, item.id);
        const isMenu = item.children != null || nested.length > 0;
        if (isMenu) {
          children = tidy([...nested, ...(nested.length > 0 && dynamic.length > 0 ? [{ type: 'separator' } as const] : []), ...dynamic]);
          // A submenu without entries is left out (its feature has nothing to offer here).
          if (children.length === 0) return null;
        }
        const label = typeof item.label === 'function' ? item.label(t, tr, lang) : tr(item.label);
        const run = item.run ? () => item.run!(t) : undefined;
        return {
          type: 'item',
          id: item.id,
          label,
          enabled: (item.enabled?.(t) ?? true) && (run != null || children != null),
          checked: item.checked?.(t),
          accel: item.accel,
          icon: item.icon,
          run,
          children,
        };
      }),
    );
    const out: MenuNode[] = [];
    let lastGroup: string | undefined | null = null;
    items.forEach((item, i) => {
      const node = nodes[i];
      if (!node) return;
      if (lastGroup !== null && item.group !== lastGroup) out.push({ type: 'separator' });
      lastGroup = item.group;
      out.push(node);
    });
    return tidy(out);
  };
  return level(undefined, 0);
}
