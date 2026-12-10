// The release check of the open data package (scripts/open-data/check-schema.mjs, ADR 0006): a
// package with own tables or columns fails, however their names are quoted.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { readSchema, schemaFindings } from '../../scripts/open-data/check-schema.mjs';

const dir = mkdtempSync(join(tmpdir(), 'open-schema-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const GOOD = `CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE strong (testament TEXT NOT NULL, number INTEGER NOT NULL, lemma TEXT, gloss_en TEXT, PRIMARY KEY (testament, number)) WITHOUT ROWID;
  CREATE TABLE src_word (id INTEGER PRIMARY KEY, testament TEXT, canon_id INTEGER, strong INTEGER);
  CREATE INDEX src_word_canon_idx ON src_word (canon_id);
  CREATE VIRTUAL TABLE lex_fts USING fts5(headword, text, content = '');`;

function db(name: string, sql: string): string {
  const file = join(dir, `${name}.sqlite`);
  execFileSync('sqlite3', [file, sql]);
  return file;
}

describe('open data package schema check', () => {
  it('passes the allowed schema (with FTS5 shadow tables and automatic indexes)', () => {
    expect(schemaFindings(readSchema(db('good', GOOD)))).toEqual([]);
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
