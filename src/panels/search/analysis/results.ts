/**
 * The last result of each search tab (Bible, Strong, grammar) as a hit source, so the hit
 * analysis of one tab can combine it with another tab's result (set operations). Process memory
 * only; the analysis re-runs the source to get its verses.
 */
import { create } from 'zustand';
import type { HitSource } from '../../../ipc/hits';

export type ResultTab = 'bible' | 'strong' | 'grammar';

export interface TabResult {
  /** Query as the user sees it ("Liebe", "G26", the grammar text form). */
  label: string;
  source: HitSource;
  total: number;
}

interface TabResults {
  results: Partial<Record<ResultTab, TabResult>>;
  publish: (tab: ResultTab, r: TabResult | null) => void;
}

export const useTabResults = create<TabResults>()((set) => ({
  results: {},
  publish: (tab, r) =>
    set((s) => {
      const next = { ...s.results };
      if (r) next[tab] = r;
      else delete next[tab];
      return { results: next };
    }),
}));
