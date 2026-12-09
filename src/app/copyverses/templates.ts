/**
 * Options of the Copy Bible Verses dialog, remembered between uses, and named templates the user
 * saves (localStorage `sozzini.copyverses`; not user data, not in the undo timeline).
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { DEFAULT_OPTIONS, LAYOUTS, REF_FORMS, REF_POSITIONS, type CopyOptions } from './format';

export interface NamedTemplate {
  name: string;
  options: CopyOptions;
}

/** Most saved templates kept. */
export const MAX_TEMPLATES = 30;
/** Most editions per copy. */
export const MAX_EDITIONS = 3;

interface CopyVersesPrefs {
  options: CopyOptions;
  editions: string[];
  passage: string;
  templates: NamedTemplate[];
  setOptions: (patch: Partial<CopyOptions>) => void;
  setEditions: (codes: string[]) => void;
  setPassage: (text: string) => void;
  /** Saves the current options under a name (replaces a template of the same name). */
  saveTemplate: (name: string) => void;
  removeTemplate: (name: string) => void;
  applyTemplate: (name: string) => void;
}

/** Valid options from stored data (unknown values fall back to the defaults). */
export function sanitizeOptions(raw: unknown): CopyOptions {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof CopyOptions, unknown>>;
  const pick = <T extends string>(v: unknown, all: readonly T[], d: T): T => (all.includes(v as T) ? (v as T) : d);
  return {
    layout: pick(o.layout, LAYOUTS, DEFAULT_OPTIONS.layout),
    refPos: pick(o.refPos, REF_POSITIONS, DEFAULT_OPTIONS.refPos),
    refForm: pick(o.refForm, REF_FORMS, DEFAULT_OPTIONS.refForm),
    arrange: pick(o.arrange, ['sequential', 'interleaved'] as const, DEFAULT_OPTIONS.arrange),
    quotes: typeof o.quotes === 'boolean' ? o.quotes : DEFAULT_OPTIONS.quotes,
    headings: typeof o.headings === 'boolean' ? o.headings : DEFAULT_OPTIONS.headings,
  };
}

export const useCopyVersesPrefs = create<CopyVersesPrefs>()(
  persist(
    (set, get) => ({
      options: DEFAULT_OPTIONS,
      editions: [],
      passage: '',
      templates: [],
      setOptions: (patch) => set((s) => ({ options: { ...s.options, ...patch } })),
      setEditions: (codes) => set({ editions: codes.slice(0, MAX_EDITIONS) }),
      setPassage: (passage) => set({ passage: passage.slice(0, 500) }),
      saveTemplate: (name) => {
        const n = name.trim().slice(0, 60);
        if (!n) return;
        const rest = get().templates.filter((t) => t.name !== n);
        set({ templates: [...rest, { name: n, options: { ...get().options } }].slice(-MAX_TEMPLATES) });
      },
      removeTemplate: (name) => set((s) => ({ templates: s.templates.filter((t) => t.name !== name) })),
      applyTemplate: (name) => {
        const t = get().templates.find((x) => x.name === name);
        if (t) set({ options: { ...t.options } });
      },
    }),
    {
      name: 'sozzini.copyverses',
      partialize: (s) => ({ options: s.options, editions: s.editions, passage: s.passage, templates: s.templates }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<CopyVersesPrefs>;
        const templates = Array.isArray(p.templates)
          ? p.templates
              .filter((t): t is NamedTemplate => !!t && typeof t.name === 'string' && t.name.trim() !== '')
              .map((t) => ({ name: t.name, options: sanitizeOptions(t.options) }))
              .slice(-MAX_TEMPLATES)
          : [];
        return {
          ...current,
          options: sanitizeOptions(p.options),
          editions: Array.isArray(p.editions) ? p.editions.filter((c): c is string => typeof c === 'string').slice(0, MAX_EDITIONS) : [],
          passage: typeof p.passage === 'string' ? p.passage : '',
          templates,
        };
      },
    },
  ),
);
