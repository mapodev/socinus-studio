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
import { inTauri, listenHere, liveApi, liveBridgeApi, LIVE_STATE, type LiveBridgeState } from '../../ipc/api';
import { liveCueIndex, liveLineOf, sermonDocId, type LiveLine } from '../../live/content/from/ids';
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

/**
 * What moved the current cue: scrolling past it does not scroll the prompter back; a move from the
 * Live Studio (`live`, a take there) is not sent back to it.
 */
export type CueSource = 'key' | 'click' | 'slides' | 'scroll' | 'live';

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
  /** What moved the current cue last (null: nothing yet). */
  source: CueSource | null;
  /** The Live Studio's on air and next for the prompter's live line (S8; not saved). */
  live: LiveLine | null;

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
      source: null,
      live: null,

      load: (docId, title, blocks) =>
        set((s) => {
          const same = s.docId === docId;
          const id = same ? s.blocks[s.current]?.cueId : undefined;
          const kept = id ? blocks.findIndex((b) => b.cueId === id) : -1;
          const current = kept >= 0 ? kept : same ? Math.min(s.current, Math.max(0, blocks.length - 1)) : 0;
          return same ? { title, blocks, current } : { docId, title, blocks, current, jump: s.jump + 1, playing: false, clock: IDLE_CLOCK, source: null };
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
          source,
        });
        if (changed && (source === 'key' || source === 'click' || source === 'live')) moveSlidesTo(s.blocks[i]!.cueId);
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
            set({ jump: s.jump + 1, current: 0, clock: switchClock(s.clock, s.blocks[0]?.cueId ?? null, now), source: 'key' });
            break;
          default:
            set({ settings: applySetting(s.settings, action) });
        }
      },
      setPlaying: (on) => set({ playing: on }),
      setSettings: (patch) => set((s) => ({ settings: cleanSettings({ ...s.settings, ...patch }) })),
      start: (now = Date.now()) => set((s) => ({ clock: startClock(s.clock, s.blocks[s.current]?.cueId ?? null, now) })),
      stop: (now = Date.now()) => set((s) => ({ clock: stopClock(s.clock, now), playing: false })),
      reset: () => set((s) => ({ clock: IDLE_CLOCK, playing: false, current: 0, jump: s.jump + 1, source: null })),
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

/** Moves the Live Studio follows (§13.3): a key, a click, a presented slide, or the auto-scrolling prompter. */
const linkedMove = (r: Pick<RunState, 'source' | 'playing'>) => r.source === 'key' || r.source === 'click' || r.source === 'slides' || (r.source === 'scroll' && r.playing);

/**
 * The message for the Live Studio when the run changed from `prev` to `r`, or null: once the run
 * clock is started, the label for the session log on a cue change and when the clock starts; on a
 * cue change by key, click, slide or the running prompter, the document and cue for "Follow the
 * sermon" (package S4). The move a take in the Live Studio caused is not sent back.
 */
export function runCueMessage(r: RunState, prev: RunState, lang: UiLang): { label: string; link?: { docId: string; cueId: string } } | null {
  const id = r.blocks[r.current]?.cueId;
  const moved = id !== prev.blocks[prev.current]?.cueId || r.docId !== prev.docId;
  const clock = r.clock.startedAt != null;
  const startedNow = clock && prev.clock.startedAt == null;
  const fromLive = r.source === 'live' && r.jump !== prev.jump;
  if (!id || (!moved && !startedNow) || fromLive) return null;
  const label = clock ? cueLabel(r.blocks[r.current], lang) : '';
  const link = moved && r.docId != null && linkedMove(r) ? { docId: sermonDocId(r.docId), cueId: id } : undefined;
  return label || link ? { label, ...(link ? { link } : {}) } : null;
}

/**
 * Sends cue changes to the Live Studio (it logs them while on air and follows them, S4), and moves
 * the current cue to the cue of the Live Studio's entry on air (a take there; tagged `live`).
 */
export function initRun(): void {
  if (started) return;
  started = true;
  if (!inTauri()) return;
  useRun.subscribe((r, prev) => {
    const m = runCueMessage(r, prev, useSettings.getState().uiLang);
    if (m) void liveApi.runCue(m.label, m.link).catch(() => undefined);
  });
  // The cue on air in the Live Studio: the prompter moves when it changes (another entry of the
  // same cue, such as its next verse, leaves the prompter where the preacher is).
  let onAir: string | null = null;
  const setLine = (state: LiveBridgeState | null) => {
    const line = liveLineOf(state);
    if (JSON.stringify(line) !== JSON.stringify(useRun.getState().live)) useRun.setState({ live: line });
  };
  // The line the Live Studio shows already (the state is sent on changes only).
  let heard = false;
  void listenHere<LiveBridgeState | null>(LIVE_STATE, (e) => {
    heard = true;
    setLine(e.payload);
    const r = useRun.getState();
    const docId = r.docId == null ? null : sermonDocId(r.docId);
    const i = docId ? liveCueIndex(e.payload, docId, r.blocks) : null;
    const key = i == null ? null : `${docId}\u001f${r.blocks[i]!.cueId}`;
    if (key === onAir) return;
    onAir = key;
    if (i != null && i !== r.current) r.goToCue(i, 'live');
  })
    // Fails open: without the state the line appears with the Live Studio's next change.
    .then(() => liveBridgeApi.state())
    .then((state) => {
      if (!heard) setLine(state);
    })
    .catch(() => undefined);
}
