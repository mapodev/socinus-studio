/**
 * The "On air" dock's view of the Live Studio's run-sheet state (`live:state`, package S9): what is
 * on air (the program), what comes next (the preview of the next take), and every entry with its
 * place in the run. Pure. The state comes from another window: every field is checked, and labels
 * stay plain text (S1 notes: shown as React text nodes, never as HTML).
 */
import { formatReference } from '../../core/bibleref/format';
import type { DisplayLang } from '../../core/bibleref/types';
import type { LiveStateEntry, LiveStateGroup } from '../../ipc/liveBridge';
import type { RunItem } from '../../live/scene/model';

export type DockPhase = 'off' | 'starting' | 'live' | 'stopping';
export type RowState = 'past' | 'onAir' | 'next' | 'ahead';

export interface DockRow {
  entry: LiveStateEntry;
  state: RowState;
  /** The title of the document whose entries start at this row (a sermon, a note, a deck). */
  heading: string | null;
}

export interface DockView {
  /** A Live Studio window exists and has published its state. */
  open: boolean;
  phase: DockPhase;
  onAir: LiveStateEntry | null;
  next: LiveStateEntry | null;
  /** 1-based place of the entry on air (else of the next one) in the run, 0 when neither is. */
  position: number;
  rows: DockRow[];
}

const PHASES: readonly DockPhase[] = ['off', 'starting', 'live', 'stopping'];
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function groupOf(v: unknown): LiveStateGroup | null {
  if (!isObj(v) || typeof v.docId !== 'string' || !v.docId) return null;
  return { docId: v.docId, cueId: str(v.cueId), title: str(v.title), plannedS: typeof v.plannedS === 'number' ? v.plannedS : null };
}

function entryOf(v: unknown): LiveStateEntry | null {
  if (!isObj(v) || typeof v.id !== 'string' || !v.id || typeof v.kind !== 'string') return null;
  return { id: v.id, kind: v.kind, label: str(v.label), group: groupOf(v.group) };
}

export const CLOSED: DockView = { open: false, phase: 'off', onAir: null, next: null, position: 0, rows: [] };

/** The dock's view of a state (null: the Live Studio is closed). */
export function dockView(state: unknown): DockView {
  if (!isObj(state)) return CLOSED;
  const entries = (Array.isArray(state.entries) ? state.entries : []).map(entryOf).filter((e): e is LiveStateEntry => e !== null);
  const phase = PHASES.includes(state.phase as DockPhase) ? (state.phase as DockPhase) : 'off';
  const onAirIdx = typeof state.onAir === 'string' ? entries.findIndex((e) => e.id === state.onAir) : -1;
  const nextIdx = typeof state.next === 'string' ? entries.findIndex((e) => e.id === state.next) : -1;
  // Entries before the one on air (else before the next one) have been shown.
  const mark = onAirIdx >= 0 ? onAirIdx : nextIdx;
  let lastDoc: string | null = null;
  const rows = entries.map((entry, i): DockRow => {
    const doc = entry.group?.docId ?? null;
    const heading = doc && doc !== lastDoc ? entry.group!.title || null : null;
    lastDoc = doc;
    const state: RowState = i === onAirIdx ? 'onAir' : i === nextIdx ? 'next' : mark >= 0 && i < mark ? 'past' : 'ahead';
    return { entry, state, heading };
  });
  return {
    open: true,
    phase,
    onAir: onAirIdx >= 0 ? entries[onAirIdx]! : null,
    next: nextIdx >= 0 ? entries[nextIdx]! : null,
    position: mark >= 0 ? mark + 1 : 0,
    rows,
  };
}

/** Text keys of the kinds (`onair.kind.*`); unknown kinds read as "entry". */
const KINDS = new Set(['verse', 'quiz', 'point', 'outline', 'text', 'quote', 'word', 'compare', 'person', 'timeline', 'picture', 'dossier', 'plan', 'slide']);
export const kindKey = (kind: string): string => `onair.kind.${KINDS.has(kind) ? kind : 'other'}`;

type T = (key: string, vars?: Record<string, string | number>) => string;

const cut = (s: string, max: number): string => {
  const chars = Array.from(s.replace(/\s+/g, ' ').trim());
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('');
};

/** A short label of an entry about to be sent (the dock's confirmation line). */
export function entryLabel(e: RunItem, lang: DisplayLang, t: T): string {
  switch (e.kind) {
    case 'verse':
      return `${e.ranges.map(([a, b]) => formatReference(a, b, lang, 'short')).join('; ')} (${e.edition})`;
    case 'compare':
      return `${e.ranges.map(([a, b]) => formatReference(a, b, lang, 'short')).join('; ')} (${e.editions.join(', ')})`;
    case 'text':
      return cut(e.title || e.text, 60) || t('onair.kind.text');
    case 'point':
      return cut([e.number, e.title].filter(Boolean).join(' ') || e.sub, 60) || t('onair.kind.point');
    case 'slide':
      return t('onair.slideN', { n: e.index + 1 });
    case 'quote':
      return cut([e.author, e.work].filter(Boolean).join(', '), 60) || t('onair.kind.quote');
    case 'word':
      return cut(e.lemma, 60);
    case 'person':
      return cut(e.name, 60);
    default:
      return t(kindKey(e.kind));
  }
}
