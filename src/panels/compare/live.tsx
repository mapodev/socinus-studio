/**
 * The comparison on air (docs/livestream/PLAN.md §13.2 item 9, package S6): the panel's "On air"
 * button sends the passage in two or three free editions as a `compare` card (canon ranges and
 * edition codes only; the Live Studio reads the verses itself). The editions are chosen in the
 * button's menu (kept with the panel, `liveEditions`); without a choice the base edition of "Mark
 * differences against …" comes first, then the panel's order. The first edition is the base the
 * card marks the differences against. Mounted with one line in the panel head.
 */
import { useSettings } from '../../app/store';
import { formatReference } from '../../core/bibleref/format';
import type { VersionColumn } from '../../ipc/reader';
import { OnAirButton, type OnAirExtra } from '../../live/content/OnAirButton';
import { LiveDragHandle } from '../onair/DragHandle';
import { MAX_COMPARE_EDITIONS, newId, type RunCompare } from '../../live/scene/model';

/** Editions that may go on stream (E's `isFreeEdition`: not protected, not an imported module). */
export const freeColumns = (columns: readonly Pick<VersionColumn, 'version' | 'protected'>[]): string[] =>
  columns.filter((c) => !c.protected && !c.version.startsWith('U_')).map((c) => c.version);

/**
 * The editions of the card: the user's choice (at least two of the free ones, at most three), else
 * the base edition and the next free ones in the panel's order. The base (when chosen) comes first.
 */
export function liveEditions(free: readonly string[], chosen: unknown, base: string | null): string[] {
  const picked = Array.isArray(chosen) ? [...new Set(chosen.filter((c): c is string => typeof c === 'string' && free.includes(c)))] : [];
  const order = [...(base && free.includes(base) ? [base] : []), ...free.filter((c) => c !== base)];
  if (picked.length >= 2) return order.filter((c) => picked.includes(c)).slice(0, MAX_COMPARE_EDITIONS);
  return order.slice(0, MAX_COMPARE_EDITIONS);
}

/** The compare entry of a passage (canon ids `from`–`to`) in `editions`; null with fewer than two. */
export function compareEntry(from: number, to: number, editions: readonly string[]): RunCompare | null {
  return editions.length >= 2 ? { id: newId(), kind: 'compare', ranges: [[from, Math.max(from, to)]], editions: [...editions] } : null;
}

/** Choosing an edition in the menu: on up to three, off down to two. */
export function toggleEdition(current: readonly string[], code: string): string[] {
  if (current.includes(code)) return current.length > 2 ? current.filter((c) => c !== code) : [...current];
  return current.length < MAX_COMPARE_EDITIONS ? [...current, code] : [...current];
}

export function CompareOnAir({ from, to, columns, base, chosen, onChoose }: { from: number; to: number; columns: readonly VersionColumn[] | null; base: string | null; chosen: unknown; onChoose: (editions: string[]) => void }) {
  const lang = useSettings((s) => s.uiLang);
  const free = freeColumns(columns ?? []);
  const editions = liveEditions(free, chosen, base);
  const extras = (): OnAirExtra[] =>
    (columns ?? [])
      .filter((c) => free.includes(c.version))
      .map((c) => {
        const on = editions.includes(c.version);
        return {
          id: c.version,
          label: c.title,
          checked: on,
          enabled: on ? editions.length > 2 : editions.length < MAX_COMPARE_EDITIONS,
          run: () => onChoose(toggleEdition(editions, c.version)),
        };
      });
  const build = () => {
    const e = compareEntry(from, to, editions);
    return e ? [e] : [];
  };
  return (
    <>
      <OnAirButton disabled={editions.length < 2} extras={extras} build={build} />
      {/* Drag the card onto "On air" or the Live Studio (S9). */}
      {editions.length >= 2 ? <LiveDragHandle label={`${formatReference(from, Math.max(from, to), lang, 'short')} (${editions.join(' | ')})`} entries={build} /> : null}
    </>
  );
}
