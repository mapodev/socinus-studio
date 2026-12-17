// The release check of the open data package (scripts/open-data/check-schema.mjs, ADR 0006): a
// package with own tables or columns fails, however their names are quoted.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, describe, expect, it } from 'vitest';
import { readSchema, schemaFindings } from '../../scripts/open-data/check-schema.mjs';

const dir = mkdtempSync(join(tmpdir(), 'open-schema-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const GOOD = `CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE strong (testament TEXT NOT NULL, number INTEGER NOT NULL, lemma TEXT, gloss_en TEXT, PRIMARY KEY (testament, number)) WITHOUT ROWID;
  CREATE TABLE src_word (id INTEGER PRIMARY KEY, testament TEXT, canon_id INTEGER, strong INTEGER);
  CREATE INDEX src_word_canon_idx ON src_word (canon_id);
  CREATE VIRTUAL TABLE lex_fts USING fts5(headword, text, content = '');`;

// Built with Node's own SQLite (always with FTS5), not the sqlite3 tool: macOS runners have one
// without FTS5, Windows runners none at all.
function db(name: string, sql: string): string {
  const file = join(dir, `${name}.sqlite`);
  const conn = new DatabaseSync(file);
  try {
    conn.exec(`BEGIN;\n${sql}\nCOMMIT;`); // one commit: no fsync per statement
  } finally {
    conn.close();
  }
  return file;
}

describe('open data package schema check', () => {
  it('passes the allowed schema (with FTS5 shadow tables and automatic indexes)', () => {
    expect(schemaFindings(readSchema(db('good', GOOD)))).toEqual([]);
  });

  it('passes the pre-Nicene citation index of the timeline (father_cite, as create_fathers writes it)', () => {
    const fathers = `CREATE TABLE father_cite (id INTEGER PRIMARY KEY, canon_id INTEGER NOT NULL, osis TEXT NOT NULL, author TEXT NOT NULL,
      author_dates TEXT NOT NULL, year INTEGER NOT NULL, work TEXT NOT NULL, locus TEXT NOT NULL, quote TEXT NOT NULL, footnote TEXT NOT NULL,
      match TEXT NOT NULL CHECK (match IN ('quote', 'partial', 'allusion')), score REAL NOT NULL, work_note TEXT NOT NULL, volume INTEGER NOT NULL,
      source TEXT NOT NULL, date_source TEXT NOT NULL);
      CREATE INDEX father_cite_canon_idx ON father_cite (canon_id, year);`;
    expect(schemaFindings(readSchema(db('fathers', `${GOOD}\n${fathers}`)))).toEqual([]);
    expect(schemaFindings(readSchema(db('fathers-own', `${GOOD}\n${fathers}\nALTER TABLE father_cite ADD COLUMN note_de TEXT;`)))).toContain(
      'table father_cite: column note_de not allowed',
    );
  });

  it('passes the study tables of the atlas, harmonies, Nave and OT quotations (V040 F7–F10)', () => {
    const study = `CREATE TABLE geo_place (id TEXT PRIMARY KEY, name TEXT, types TEXT, lon REAL, lat REAL, score INTEGER, url TEXT);
      CREATE TABLE geo_place_verse (place_id TEXT, canon_id INTEGER, PRIMARY KEY (place_id, canon_id)) WITHOUT ROWID;
      CREATE INDEX geo_place_verse_canon_idx ON geo_place_verse (canon_id, place_id);
      CREATE TABLE geo_socinian (id TEXT PRIMARY KEY, lon REAL, lat REAL, name_hist TEXT, name_de TEXT, name_en TEXT, name_pl TEXT, note_de TEXT, note_en TEXT, note_pl TEXT, source TEXT);
      CREATE TABLE geo_basemap (id INTEGER PRIMARY KEY, layer TEXT, name TEXT, path TEXT);
      CREATE TABLE harmony_section (id INTEGER PRIMARY KEY, harmony TEXT, ord INTEGER, no TEXT, part TEXT, title TEXT, notes TEXT);
      CREATE TABLE harmony_ref (section_id INTEGER, col TEXT, ord INTEGER, canon_from INTEGER, canon_to INTEGER);
      CREATE INDEX harmony_ref_section_idx ON harmony_ref (section_id, col, ord);
      CREATE INDEX harmony_ref_canon_idx ON harmony_ref (canon_from, canon_to, section_id);
      CREATE TABLE nave_topic (id INTEGER PRIMARY KEY, topic TEXT, see_also TEXT, refs INTEGER);
      CREATE INDEX nave_topic_name_idx ON nave_topic (topic COLLATE NOCASE);
      CREATE TABLE nave_ref (topic_id INTEGER, ord INTEGER, subtopic TEXT, canon_from INTEGER, canon_to INTEGER, PRIMARY KEY (topic_id, ord)) WITHOUT ROWID;
      CREATE INDEX nave_ref_canon_idx ON nave_ref (canon_from, canon_to, topic_id);
      CREATE TABLE ot_quote (id INTEGER PRIMARY KEY, nt_from INTEGER, nt_to INTEGER, ot_from INTEGER, ot_to INTEGER, nt_refs TEXT, ot_refs TEXT, ot_mt TEXT, lxx TEXT, source TEXT, swete_page TEXT, notes TEXT);
      CREATE INDEX ot_quote_nt_idx ON ot_quote (nt_from, nt_to);
      CREATE INDEX ot_quote_ot_idx ON ot_quote (ot_from, ot_to);`;
    expect(schemaFindings(readSchema(db('study', `${GOOD}\n${study}`)))).toEqual([]);
    expect(schemaFindings(readSchema(db('study-thumb', `${GOOD}\n${study}\nALTER TABLE geo_place ADD COLUMN thumbnail TEXT;`)))).toContain(
      'table geo_place: column thumbnail not allowed',
    );
  });

  it.each([
    ['quoted own table', 'CREATE TABLE "strong_own" ("testament" TEXT, "gloss_de" TEXT);', 'table strong_own not allowed'],
    ['own column', 'ALTER TABLE strong ADD COLUMN "gloss_de" TEXT;', 'table strong: column gloss_de not allowed'],
    ['view', 'CREATE VIEW v AS SELECT 1;', 'view v not allowed'],
    ['trigger', 'CREATE TRIGGER t AFTER INSERT ON meta BEGIN SELECT 1; END;', 'trigger t not allowed'],
    ['index', 'CREATE INDEX odd ON src_word (strong);', 'index odd not allowed'],
    ['other virtual table', 'CREATE VIRTUAL TABLE other USING fts5(x);', 'table other not allowed'],
  ])('fails on a %s', (name, extra, finding) => {
    expect(schemaFindings(readSchema(db(name.replace(/ /g, '-'), `${GOOD}\n${extra}`)))).toContain(finding);
  });
});
