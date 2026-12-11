/**
 * Typed calls of the prayer list commands (src-tauri/src/commands/prayer.rs, V030 F6). Private
 * user data: never exposed through MCP. Every mutation is one undoable action (area `prayer`).
 */
import { invoke } from './invoke';
import type { Anchor } from './api';

export type PrayerStatus = 'open' | 'answered' | 'archived';

/** A Bible anchor (prayer items link verses only). */
export type PrayerRef = Extract<Anchor, { type: 'bible' }>;

export interface PrayerList {
  id: number;
  name: string;
  position: number;
  openCount: number;
  itemCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface PrayerItem {
  id: number;
  listId: number;
  title: string;
  body: string;
  status: PrayerStatus;
  /** `none` | `daily` | `weekdays:<mask>` | `monthly:<day>` (see `schedule.ts`). */
  schedule: string;
  answeredAt: number | null;
  answerNote: string | null;
  position: number;
  refs: PrayerRef[];
  prayedDays: number;
  /** Calendar day (days since 1970-01-01) last prayed. */
  lastPrayed: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface PrayerItemInput {
  title: string;
  body: string;
  schedule: string;
  refs: PrayerRef[];
}

export interface PrayerTodayItem {
  item: PrayerItem;
  listName: string;
  prayed: boolean;
}

export const prayerApi = {
  lists: () => invoke<PrayerList[]>('prayer_lists'),
  createList: (name: string) => invoke<PrayerList>('prayer_list_create', { name }),
  renameList: (id: number, name: string) => invoke<PrayerList>('prayer_list_rename', { id, name }),
  deleteList: (id: number) => invoke<void>('prayer_list_delete', { id }),
  reorderLists: (ids: number[]) => invoke<void>('prayer_lists_reorder', { ids }),
  items: (listId: number) => invoke<PrayerItem[]>('prayer_items', { listId }),
  createItem: (listId: number, input: PrayerItemInput) => invoke<PrayerItem>('prayer_item_create', { listId, input }),
  /** `base`: the `updatedAt` the editor started from; refused ("changed elsewhere") if it moved on. */
  updateItem: (id: number, input: PrayerItemInput, base: number | null = null) => invoke<PrayerItem>('prayer_item_update', { id, input, base }),
  setStatus: (id: number, status: PrayerStatus, note?: string | null) => invoke<PrayerItem>('prayer_item_status', { id, status, note: note ?? null }),
  deleteItem: (id: number) => invoke<void>('prayer_item_delete', { id }),
  reorderItems: (listId: number, ids: number[]) => invoke<void>('prayer_items_reorder', { listId, ids }),
  today: (day: number) => invoke<PrayerTodayItem[]>('prayer_today', { day }),
  log: (itemId: number, day: number, prayed: boolean) => invoke<PrayerItem>('prayer_log', { itemId, day, prayed }),
};
