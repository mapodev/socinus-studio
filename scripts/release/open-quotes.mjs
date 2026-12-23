/**
 * Text samples of the works that the open data package holds as well, because both quote the same
 * Bible verse: `xref.anchor_word` (a verse of the KJV) and `father_cite.quote` (a Church Father
 * quoting one). Such a sample says nothing about a leak, but the package check would report it.
 *
 * Only a sample found in these columns and nowhere else is left out. Any other place in
 * `open.sqlite` is a leak, and so are more quotes than chance explains (6 of the 50,406 possible
 * samples of the 1.0.0 library are quotes, so 300 random ones hold more than two about once in
 * 100,000 runs): both throw.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

export const QUOTE_COLUMNS = ['xref.anchor_word', 'father_cite.quote'];
export const MAX_QUOTES = 2;

const ident = (s) => `"${s.replaceAll('"', '""')}"`;

/** Columns ("table.column") of an open SQLite database that hold one of `texts`, per text. */
export function placesOf(db, texts) {
  const places = new Map(texts.map((t) => [t, []]));
  const cols = db
    .prepare("SELECT m.name AS tbl, p.name AS col FROM sqlite_master m, pragma_table_info(m.name) p WHERE m.type = 'table' ORDER BY m.name, p.cid")
    .all();
  for (const { tbl, col } of cols) {
    // CAST: the shadow tables of an FTS index keep their terms in blobs.
    const find = db.prepare(`SELECT 1 FROM ${ident(tbl)} WHERE instr(CAST(${ident(col)} AS TEXT), ?) > 0 LIMIT 1`);
    for (const t of texts) if (find.get(t)) places.get(t).push(`${tbl}.${col}`);
  }
  return places;
}

/** `samples` without those that `open.sqlite` holds as a Bible quote; throws on any other find. */
export function withoutOpenQuotes(samples, openSqlite) {
  // The same byte search as the package check, so nothing it would report is missed here.
  const bytes = readFileSync(openSqlite);
  const found = [...new Set(samples.filter((t) => bytes.includes(Buffer.from(t, 'utf8'))))];
  if (!found.length) return samples;
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
  const db = new DatabaseSync(openSqlite, { readOnly: true });
  let places;
  try {
    db.exec('PRAGMA trusted_schema = OFF');
    places = placesOf(db, found);
  } finally {
    db.close();
  }
  for (const [text, where] of places) {
    const other = where.filter((p) => !QUOTE_COLUMNS.includes(p));
    // The text itself is not printed: it may be protected, and a log may be public.
    if (!where.length || other.length) throw new Error(`open.sqlite holds text of the works (sample #${samples.indexOf(text) + 1}, ${other.join(', ') || 'outside of any column'})`);
  }
  if (found.length > MAX_QUOTES) throw new Error(`open.sqlite holds ${found.length} of ${samples.length} text samples, more than Bible quotes explain`);
  return samples.filter((t) => !places.has(t));
}
