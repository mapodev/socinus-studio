/**
 * Paradigm explorer (V040-ACCORDANCE #10), pure part: lays the attested parsings of one lemma out
 * as tables the way grammars do: Greek finite verbs tense·voice·mood × person·number, participles
 * tense·voice·gender × case·number, infinitives per tense·voice; Hebrew verbs stem·form ×
 * person·gender·number (participles gender·number·state); declined words case (Greek) or state
 * (Hebrew) × gender·number; everything else as one list. Only attested cells are filled.
 */
import type { GrammarDim, GrammarTestament, ParadigmCellDto, ParadigmDto } from '../../ipc/grammar';

export type Feats = Partial<Record<GrammarDim, string>>;

export interface PCell {
  feats: Feats;
  count: number;
  forms: [string, number][];
  moreForms: number;
}

export interface PRow {
  key: string;
  feats: Feats;
  cells: (PCell | null)[];
  total: number;
}

export interface PCol {
  key: string;
  feats: Feats;
}

export type TableKind = 'finite' | 'participle' | 'infinitive' | 'declined' | 'other';

export interface PTable {
  id: string;
  kind: TableKind;
  pos: string | null;
  rowDims: GrammarDim[];
  colDims: GrammarDim[];
  cols: PCol[];
  rows: PRow[];
  total: number;
}

/** Order of values as in the grammars; unknown values follow alphabetically. */
const ORDER: Partial<Record<GrammarDim, readonly string[]>> = {
  pos: ['verb', 'noun', 'adjective', 'article', 'personal-pronoun', 'relative-pronoun', 'demonstrative-pronoun', 'pronoun'],
  tense: ['present', 'imperfect', 'future', 'aorist', 'perfect', 'pluperfect', 'none'],
  voice: ['active', 'middle', 'middle-deponent', 'middle-passive', 'middle-passive-deponent', 'passive', 'passive-deponent', 'impersonal-active', 'none'],
  mood: ['indicative', 'subjunctive', 'optative', 'imperative', 'infinitive', 'participle', 'imperative-participle'],
  case: ['nominative', 'genitive', 'dative', 'accusative', 'vocative'],
  number: ['singular', 'dual', 'plural'],
  gender: ['masculine', 'feminine', 'neuter', 'common', 'both'],
  person: ['1', '2', '3'],
  stem: ['qal', 'qal-passive', 'niphal', 'piel', 'pual', 'hiphil', 'hophal', 'hithpael'],
  form: ['perfect', 'weqatal', 'imperfect', 'wayyiqtol', 'conjunctive-imperfect', 'jussive', 'cohortative', 'imperative', 'infinitive-construct', 'infinitive-absolute', 'participle', 'participle-passive'],
  state: ['absolute', 'construct', 'determined'],
};

const KIND_ORDER: readonly TableKind[] = ['finite', 'participle', 'infinitive', 'declined', 'other'];

function rank(dim: GrammarDim, value: string | undefined): number {
  if (value === undefined) return -1;
  const i = ORDER[dim]?.indexOf(value) ?? -1;
  return i < 0 ? 1000 : i;
}

function compareBy(dims: readonly GrammarDim[], a: Feats, b: Feats): number {
  for (const d of dims) {
    const r = rank(d, a[d]) - rank(d, b[d]);
    if (r !== 0) return r;
    const s = (a[d] ?? '').localeCompare(b[d] ?? '');
    if (s !== 0) return s;
  }
  return 0;
}

interface Shape {
  kind: TableKind;
  rowDims: GrammarDim[];
  colDims: GrammarDim[];
}

/** Where a parsing goes: which table, which dimensions name its row and its column. */
export function shapeOf(f: Feats, testament: GrammarTestament): Shape {
  if (f.pos === 'verb') {
    if (testament === 'NT') {
      if (f.mood === 'participle' || f.mood === 'imperative-participle') return { kind: 'participle', rowDims: ['tense', 'voice', 'gender'], colDims: ['case', 'number'] };
      if (f.mood === 'infinitive') return { kind: 'infinitive', rowDims: ['tense', 'voice'], colDims: [] };
      return { kind: 'finite', rowDims: ['tense', 'voice', 'mood'], colDims: ['person', 'number'] };
    }
    if (f.form?.startsWith('participle')) return { kind: 'participle', rowDims: ['stem', 'form'], colDims: ['gender', 'number', 'state'] };
    if (f.form?.startsWith('infinitive')) return { kind: 'infinitive', rowDims: ['stem', 'form'], colDims: [] };
    return { kind: 'finite', rowDims: ['stem', 'form'], colDims: ['person', 'gender', 'number'] };
  }
  if (f.case) return { kind: 'declined', rowDims: ['case'], colDims: ['gender', 'number'] };
  if (testament === 'OT' && (f.state || f.number || f.gender)) return { kind: 'declined', rowDims: ['state'], colDims: ['gender', 'number'] };
  return { kind: 'other', rowDims: [], colDims: [] };
}

const keyOf = (dims: readonly GrammarDim[], f: Feats) => dims.map((d) => f[d] ?? '-').join('|');
const pick = (dims: readonly GrammarDim[], f: Feats): Feats => Object.fromEntries(dims.filter((d) => f[d] !== undefined).map((d) => [d, f[d]]));

export function cellOf(c: ParadigmCellDto): PCell {
  return { feats: Object.fromEntries(c.feats) as Feats, count: c.count, forms: c.forms, moreForms: c.moreForms };
}

/** The tables of a paradigm, in grammar order (verbs first, then declined forms, then the rest). */
export function buildTables(p: Pick<ParadigmDto, 'testament' | 'cells'>): PTable[] {
  const groups = new Map<string, { shape: Shape; pos: string | null; cells: PCell[] }>();
  for (const dto of p.cells) {
    const cell = cellOf(dto);
    const shape = shapeOf(cell.feats, p.testament);
    // Declined words of different parts of speech (e.g. adjective and noun use) get own tables.
    const pos = shape.kind === 'declined' || shape.kind === 'other' ? (cell.feats.pos ?? null) : 'verb';
    const id = `${shape.kind}:${pos ?? ''}`;
    const g = groups.get(id) ?? { shape, pos, cells: [] };
    g.cells.push(cell);
    groups.set(id, g);
  }
  const tables: PTable[] = [];
  for (const [id, { shape, pos, cells }] of groups) {
    const cols: PCol[] = [];
    const colIndex = new Map<string, number>();
    // Singular block before plural block, as in the grammars (1st–3rd sg., then 1st–3rd pl.).
    const colSort: GrammarDim[] = shape.colDims.includes('number') ? ['number', ...shape.colDims.filter((d) => d !== 'number')] : shape.colDims;
    const sortedCols = [...cells].sort((a, b) => compareBy(colSort, a.feats, b.feats));
    for (const c of sortedCols) {
      const k = keyOf(shape.colDims, c.feats);
      if (!colIndex.has(k)) {
        colIndex.set(k, cols.length);
        cols.push({ key: k, feats: pick(shape.colDims, c.feats) });
      }
    }
    const rows = new Map<string, PRow>();
    for (const c of cells) {
      const k = keyOf(shape.rowDims, c.feats);
      let row = rows.get(k);
      if (!row) {
        row = { key: k, feats: pick(shape.rowDims, c.feats), cells: cols.map(() => null), total: 0 };
        rows.set(k, row);
      }
      const ci = colIndex.get(keyOf(shape.colDims, c.feats))!;
      const prev = row.cells[ci];
      // Parsings that differ only in dimensions outside the table (rare) share a cell.
      row.cells[ci] = prev ? mergeCells(prev, c) : c;
      row.total += c.count;
    }
    const sortedRows = [...rows.values()].sort((a, b) => compareBy(shape.rowDims, a.feats, b.feats));
    tables.push({ id, kind: shape.kind, pos, rowDims: shape.rowDims, colDims: shape.colDims, cols, rows: sortedRows, total: sortedRows.reduce((n, r) => n + r.total, 0) });
  }
  return tables.sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || rank('pos', a.pos ?? undefined) - rank('pos', b.pos ?? undefined) || b.total - a.total);
}

function mergeCells(a: PCell, b: PCell): PCell {
  const forms = new Map(a.forms);
  for (const [f, n] of b.forms) forms.set(f, (forms.get(f) ?? 0) + n);
  const list = [...forms.entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]));
  // Keep the shared dimensions only, so a click searches both parsings.
  const feats: Feats = {};
  for (const [d, v] of Object.entries(a.feats) as [GrammarDim, string][]) if (b.feats[d] === v) feats[d] = v;
  // Forms beyond the listed ones: the cut-off of each part (may overlap) plus what no longer fits.
  return { feats, count: a.count + b.count, forms: list.slice(0, 8), moreForms: Math.max(a.moreForms, b.moreForms) + Math.max(0, list.length - 8) };
}
