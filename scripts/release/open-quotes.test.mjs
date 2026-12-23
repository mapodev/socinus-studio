import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { withoutOpenQuotes } from './open-quotes.mjs';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
const pad = (s) => s.padEnd(48, '·');
const VERSE = pad('and ye gave me no meat: I was thirsty');
const FATHER = pad('baptize into the name of the Father');
const OWN = pad('a sentence only the works hold');

describe('samples of the works that the open data quotes too', () => {
  let dir;
  let file;
  const write = (rows) => {
    const db = new DatabaseSync(file);
    db.exec('CREATE TABLE xref (canon_id INTEGER, anchor_word TEXT); CREATE TABLE father_cite (id INTEGER, quote TEXT, footnote TEXT); CREATE TABLE lex_entry (id INTEGER, body TEXT)');
    for (const [table, col, text] of rows) db.prepare(`INSERT INTO ${table} (${col}) VALUES (?)`).run(`before ${text} after`);
    db.close();
  };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'open-quotes-'));
    file = join(dir, 'open.sqlite');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('leaves out a quoted verse and keeps every other sample', () => {
    write([['xref', 'anchor_word', VERSE], ['father_cite', 'quote', FATHER]]);
    expect(withoutOpenQuotes([OWN, VERSE, FATHER], file)).toEqual([OWN]);
  });

  it('keeps all samples when the open data holds none', () => {
    write([]);
    expect(withoutOpenQuotes([OWN, VERSE], file)).toEqual([OWN, VERSE]);
  });

  it('refuses text of the works in any other column, also beside a quote', () => {
    write([['xref', 'anchor_word', VERSE], ['father_cite', 'footnote', VERSE]]);
    expect(() => withoutOpenQuotes([OWN, VERSE], file)).toThrow(/sample #2, father_cite\.footnote/);
  });

  it('refuses it without printing the text', () => {
    write([['lex_entry', 'body', OWN]]);
    expect(() => withoutOpenQuotes([OWN], file)).toThrow(/lex_entry\.body/);
    expect(() => withoutOpenQuotes([OWN], file)).not.toThrow(new RegExp('only the works'));
  });

  it('refuses more quotes than chance explains', () => {
    const many = [1, 2, 3].map((i) => pad(`verse number ${i}`));
    write(many.map((t) => ['father_cite', 'quote', t]));
    expect(() => withoutOpenQuotes(many, file)).toThrow(/3 of 3/);
  });
});
