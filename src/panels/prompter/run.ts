/**
 * The run of a service (FEATURES A5): which sermon's run sheet is on, the current cue, the run
 * clock, the prompter settings and the slides generated from the run sheet (cue per slide id).
 * One per workspace window. The current cue follows the slides while they are presented (with the
 * deck made from the run sheet) and the prompter's reading line; a cue chosen by key or click moves
 * the presented slides along. Cue changes go to the Live Studio, whose session log records them
 * while on air (the presentation's log records them through `presentation.ts`).
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { inTauri, liveApi } from '../../ipc/api';
import { translate, type UiLang } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { shownSlides, useSlides, type SlidesState } from '../slides/store';
import {
  DEFAULT_SETTINGS,
  IDLE_CLOCK,
  applySetting,
  cleanSettings,
  startClock,
  stopClock,
  switchClock,
  type PrompterAction,
  type PrompterBlock,
  type PrompterSettings,
  type RunClock,
} from './model';
import './texts';

/** What moved the current cue: scrolling past it does not scroll the prompter back. */
export type CueSource = 'key' | 'click' | 'slides' | 'scroll';

export interface RunState {
  /** Sermon document of the run sheet on the prompter. */
  docId: number | null;
  title: string;
  blocks: PrompterBlock[];
  current: number;
  /** Bumped when the prompter should bring the current cue to its reading line. */
  jump: number;
  playing: boolean;
  settings: PrompterSettings;
  clock: RunClock;
  /** Deck generated from the run sheet and the cue of each of its slides. */
  deckId: string | null;
  cueOf: Record<string, string>;
  /** The prompter is open on a second screen. */
  screen: boolean;

  /** Shows the run sheet of `docId` (keeps the current cue when it is still there). */
  load: (docId: number, title: string, blocks: PrompterBlock[]) => void;
  goToCue: (index: number, source: CueSource, now?: number) => void;
  act: (action: PrompterAction, now?: number) => void;
  setPlaying: (on: boolean) => void;
  setSettings: (patch: Partial<PrompterSettings>) => void;
  start: (now?: number) => void;
  stop: (now?: number) => void;
  reset: () => void;
  linkDeck: (deckId: string, cueOf: Record<string, string>, docId: number | null) => void;
  setScreen: (on: boolean) => void;
}

export const useRun = create<RunState>()(
  persist(
    (set, get) => ({
      docId: null,
      title: '',
      blocks: [],
      current: 0,
      jump: 0,
      playing: false,
      settings: DEFAULT_SETTINGS,
      clock: IDLE_CLOCK,
      deckId: null,
      cueOf: {},
      screen: false,

      load: (docId, title, blocks) =>
        set((s) => {
          const same = s.docId === docId;
          const id = same ? s.blocks[s.current]?.cueId : undefined;
          const kept = id ? blocks.findIndex((b) => b.cueId === id) : -1;
          const current = kept >= 0 ? kept : same ? Math.min(s.current, Math.max(0, blocks.length - 1)) : 0;
          return same ? { title, blocks, current } : { docId, title, blocks, current, jump: s.jump + 1, playing: false, clock: IDLE_CLOCK };
        }),
      goToCue: (index, source, now = Date.now()) => {
        const s = get();
        const i = Math.max(0, Math.min(s.blocks.length - 1, index));
        if (s.blocks.length === 0) return;
        const changed = i !== s.current;
        if (!changed && source === 'scroll') return;
        set({
          current: i,
          jump: source === 'scroll' ? s.jump : s.jump + 1,
          clock: switchClock(s.clock, s.blocks[i]?.cueId ?? null, now),
        });
        if (changed && (source === 'key' || source === 'click')) moveSlidesTo(s.blocks[i]!.cueId);
      },
      act: (action, now = Date.now()) => {
        const s = get();
        switch (action) {
          case 'toggle':
            set({ playing: !s.playing });
            break;
          case 'pause':
            set({ playing: false });
            break;
          case 'nextCue':
            s.goToCue(s.current + 1, 'key', now);
            break;
          case 'prevCue':
            s.goToCue(s.current - 1, 'key', now);
            break;
          case 'top':
            set({ jump: s.jump + 1, current: 0, clock: switchClock(s.clock, s.blocks[0]?.cueId ?? null, now) });
            break;
          default:
            set({ settings: applySetting(s.settings, action) });
        }
      },
      setPlaying: (on) => set({ playing: on }),
      setSettings: (patch) => set((s) => ({ settings: cleanSettings({ ...s.settings, ...patch }) })),
      start: (now = Date.now()) => set((s) => ({ clock: startClock(s.clock, s.blocks[s.current]?.cueId ?? null, now) })),
      stop: (now = Date.now()) => set((s) => ({ clock: stopClock(s.clock, now), playing: false })),
      reset: () => set((s) => ({ clock: IDLE_CLOCK, playing: false, current: 0, jump: s.jump + 1 })),
      linkDeck: (deckId, cueOf, docId) => set({ deckId, cueOf, ...(docId != null && docId !== get().docId ? { docId } : {}) }),
      setScreen: (on) => set({ screen: on }),
    }),
    {
      name: 'sozzini.prompter',
      version: 1,
      partialize: (s) => ({ settings: s.settings, deckId: s.deckId, cueOf: s.cueOf, docId: s.docId }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<RunState>;
        return {
          ...current,
          settings: cleanSettings(p.settings),
          deckId: typeof p.deckId === 'string' ? p.deckId : null,
          cueOf: p.cueOf && typeof p.cueOf === 'object' ? p.cueOf : {},
          docId: typeof p.docId === 'number' ? p.docId : null,
        };
      },
    },
  ),
);

/** The label of a cue for logs: its title, else the name of its kind. */
export function cueLabel(block: PrompterBlock | undefined, lang: UiLang): string {
  if (!block) return '';
  return block.title.trim() || translate(lang, `runsheet.kind.${block.kind}`);
}

/** The label of the current cue while the deck of the run sheet is shown, else null. */
export function currentCueLabel(): string | null {
  const r = useRun.getState();
  const block = r.blocks[r.current];
  if (!block || !r.deckId || useSlides.getState().deck.id !== r.deckId) return null;
  return cueLabel(block, useSettings.getState().uiLang) || null;
}

/** Index of the cue of the slide shown (`null`: the deck is not the run sheet's, or no cue). */
export function cueOfSlide(r: Pick<RunState, 'deckId' | 'cueOf' | 'blocks'>, s: Pick<SlidesState, 'deck' | 'mode' | 'liveSlides' | 'current'>): number | null {
  if (s.mode === 'live' || !r.deckId || s.deck.id !== r.deckId) return null;
  const slide = shownSlides(s)[s.current];
  const cue = slide ? r.cueOf[slide.id] : undefined;
  if (!cue) return null;
  const i = r.blocks.findIndex((b) => b.cueId === cue);
  return i >= 0 ? i : null;
}

/** First slide of `cueId` in the shown deck, or null. */
export function slideOfCue(r: Pick<RunState, 'deckId' | 'cueOf'>, s: Pick<SlidesState, 'deck' | 'mode'>, cueId: string): number | null {
  if (s.mode === 'live' || !r.deckId || s.deck.id !== r.deckId) return null;
  const i = s.deck.slides.findIndex((sl) => r.cueOf[sl.id] === cueId);
  return i >= 0 ? i : null;
}

function moveSlidesTo(cueId: string): void {
  const s = useSlides.getState();
  if (!s.presenting) return;
  const i = slideOfCue(useRun.getState(), s, cueId);
  if (i != null && i !== s.current) s.goTo(i);
}

/**
 * Follows the presented slides: a slide of the run sheet's deck makes its cue current, and the
 * presentation of that deck starts the run clock.
 */
export function followSlides(s: SlidesState, prev: SlidesState, now: number = Date.now()): void {
  if (!s.presenting) return;
  const r = useRun.getState();
  if (!prev.presenting && r.deckId && s.deck.id === r.deckId && r.blocks.length > 0) r.start(now);
  if (s.current === prev.current && s.deck === prev.deck && s.presenting === prev.presenting) return;
  const i = cueOfSlide(r, s);
  if (i != null) r.goToCue(i, 'slides', now);
}

let started = false;

/** Sends every cue change of a started run to the Live Studio (it logs them while on air). */
export function initRun(): void {
  if (started) return;
  started = true;
  useRun.subscribe((r, prev) => {
    if (r.clock.startedAt == null || !inTauri()) return;
    const id = r.blocks[r.current]?.cueId;
    if (id === prev.blocks[prev.current]?.cueId && prev.clock.startedAt != null) return;
    const label = cueLabel(r.blocks[r.current], useSettings.getState().uiLang);
    if (label) void liveApi.runCue(label).catch(() => undefined);
  });
}
