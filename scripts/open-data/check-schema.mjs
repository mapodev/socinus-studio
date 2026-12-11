/**
 * Checks the open data package `open.sqlite` against its allow-list (`schema.json`, ADR 0006):
 * only the listed tables, each with a subset of its listed columns, the listed indexes and the
 * FTS5 table `lex_fts`. Own work (DE/PL lexicon columns, alignments, indices) must never appear,
 * however its name is quoted. Reads the schema through the sqlite3 command-line tool.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

export const SCHEMA = JSON.parse(readFileSync(new URL('./schema.json', import.meta.url), 'utf8'));

/** Objects of a SQLite file: type, name, table, sql and column names. */
export function readSchema(file) {
  const sql =
    "SELECT m.type, m.name, m.tbl_name AS tbl, m.sql, (SELECT json_group_array(p.name) FROM pragma_table_info(m.name) p) AS cols FROM sqlite_master m ORDER BY m.name";
  const out = execFileSync('sqlite3', ['-readonly', '-json', '-cmd', 'PRAGMA trusted_schema = OFF', file, sql], { encoding: 'utf8', maxBuffer: 16 << 20 });
  return (out.trim() ? JSON.parse(out) : []).map((r) => ({ ...r, cols: JSON.parse(r.cols ?? '[]') }));
}

/** Findings (empty = clean) for the objects of a package. */
export function schemaFindings(objects, schema = SCHEMA) {
  const findings = [];
  const tables = new Set([...Object.keys(schema.tables), ...Object.keys(schema.fts5)]);
  for (const o of objects) {
    if (o.type === 'table') {
      const fts = schema.fts5[o.name];
      const allowed = fts ?? schema.tables[o.name];
      if (!allowed) {
        findings.push(`table ${o.name} not allowed`);
        continue;
      }
      const virtual = /^CREATE\s+VIRTUAL\s+TABLE/i.test(o.sql ?? '');
      if (fts ? !(o.sql ?? '').startsWith(`CREATE VIRTUAL TABLE ${o.name} USING fts5(`) : virtual) findings.push(`table ${o.name}: unexpected kind`);
      for (const c of o.cols) if (!allowed.includes(c)) findings.push(`table ${o.name}: column ${c} not allowed`);
    } else if (o.type === 'index') {
      const auto = o.name.startsWith('sqlite_autoindex_') && o.sql == null;
      if (!tables.has(o.tbl) || !(auto || schema.indexes.includes(o.name))) findings.push(`index ${o.name} not allowed`);
    } else {
      findings.push(`${o.type} ${o.name} not allowed`);
    }
  }
  return findings;
}
