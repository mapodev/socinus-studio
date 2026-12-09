/**
 * Highlights overview and colour names (src-tauri/src/commands/highlights.rs, V030-PLAN F2).
 * Rows carry anchors and work/section titles only; previews go through `userApi.resolveQuotes`.
 * Every write is one undoable action and announces `user-data-changed {area: 'highlights'}`.
 */
import { invoke } from '@tauri-apps/api/core';
import type { Highlight, MarkColor, MarkStyle } from './api';

/** Empty lists and missing fields mean "all". `books` implies Bible, `workSlug` a work. */
export interface HighlightFilter {
  colors?: MarkColor[];
  style?: MarkStyle | null;
  kind?: 'bible' | 'work' | null;
  books?: number[];
  workSlug?: string | null;
  lang?: string | null;
}

export interface WorkPlace {
  workId: number;
  title: string;
  author: string | null;
  sectionId: number;
  sectionTitle: string | null;
}

export interface HighlightRow extends Highlight {
  /** Work and section of a work highlight (null for Bible highlights or missing content). */
  place: WorkPlace | null;
}

export interface HighlightPage {
  items: HighlightRow[];
  total: number;
}

export interface HighlightCounts {
  /** All five colours in order, counted within the filter (its colours ignored). */
  colors: { color: MarkColor; count: number }[];
  bible: number;
  work: number;
  /** Bible books with highlights (canon book number). */
  books: { book: number; count: number }[];
  works: { workSlug: string; lang: string; count: number; workId: number | null; title: string | null }[];
}

export interface HighlightLabel {
  color: MarkColor;
  name: string;
  updatedAt: number;
}

/** Most rows per page, most ids per bulk change, longest colour name (as in Rust). */
export const HIGHLIGHTS_PAGE = 500;
export const HIGHLIGHTS_MAX_IDS = 1000;
export const HIGHLIGHT_LABEL_MAX = 40;

export const highlightsApi = {
  list: (filter: HighlightFilter, offset: number, limit: number) => invoke<HighlightPage>('highlights_list', { filter, offset, limit }),
  counts: (filter: HighlightFilter) => invoke<HighlightCounts>('highlights_counts', { filter }),
  labels: () => invoke<HighlightLabel[]>('highlight_labels'),
  /** An empty name removes the name. */
  setLabel: (color: MarkColor, name: string) => invoke<boolean>('highlight_label_set', { color, name }),
  recolor: (ids: number[], color: MarkColor | null, style: MarkStyle | null) => invoke<number>('highlights_recolor', { ids, color, style }),
  remove: (ids: number[]) => invoke<number>('highlights_delete', { ids }),
};
