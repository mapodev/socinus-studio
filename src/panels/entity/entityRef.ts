/** Parsing of entity-page params (`openEntity(kind, id)`): word `G3056`/`H430`, author, work id, book 1–66. */
import type { EntityKind } from '../../app/workspaceApi';

export type EntityRef =
  | { kind: 'word'; id: string; testament: 'OT' | 'NT'; number: number }
  | { kind: 'author'; id: string }
  | { kind: 'work' | 'book'; id: string; number: number };

export function parseEntity(kind: unknown, id: unknown): EntityRef | null {
  if (typeof kind !== 'string' || (typeof id !== 'string' && typeof id !== 'number')) return null;
  const raw = String(id).trim();
  if (!raw) return null;
  switch (kind as EntityKind) {
    case 'word': {
      const m = /^([GH])(\d{1,5})$/i.exec(raw);
      return m?.[1] && m[2] ? { kind: 'word', id: raw.toUpperCase(), testament: m[1].toUpperCase() === 'H' ? 'OT' : 'NT', number: Number(m[2]) } : null;
    }
    case 'author':
      return { kind: 'author', id: raw };
    case 'work': {
      const n = Number(raw);
      return Number.isInteger(n) && n > 0 ? { kind: 'work', id: raw, number: n } : null;
    }
    case 'book': {
      const n = Number(raw);
      return Number.isInteger(n) && n >= 1 && n <= 66 ? { kind: 'book', id: raw, number: n } : null;
    }
    default:
      return null;
  }
}
