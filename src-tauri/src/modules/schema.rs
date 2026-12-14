//! Schema of a module file (format version 1).
//!
//! Bible tables use the column names of the content packages so that `commands::bible`,
//! `commands::reader`, `commands::search` and `pdf` read imported Bibles unchanged. The other
//! kinds keep their entries as rich-text JSON (`body`, see [`super::rich`]) plus folded plain text
//! for the full-text index `fts_entry` (contentless; `rowid` = entry id).

/// Format of new module files. Additions that older versions can ignore (new tables such as the
/// reverse reference index of books, new `meta` keys such as `index_version`) keep the format; the
/// indexes carry their own version (`indexer::INDEX_VERSION`). Readers accept every format ≥ 1
/// ([`readable_format`]), so a file stays usable after an update and after a downgrade.
pub const FORMAT_VERSION: &str = "1";

/// Whether `open_read` accepts a file of this `meta.format_version` (any whole number ≥ 1).
pub fn readable_format(format: &str) -> bool {
    format.trim().parse::<u32>().is_ok_and(|v| v >= 1)
}

/// Common to every module file.
pub const META_DDL: &str = "
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
";

pub const BIBLE_DDL: &str = "
CREATE TABLE version (
  id           INTEGER PRIMARY KEY,
  code         TEXT NOT NULL UNIQUE,
  lang         TEXT NOT NULL,
  title        TEXT NOT NULL,
  license_text TEXT NOT NULL,
  attribution  TEXT NOT NULL
);
CREATE TABLE book (
  id            INTEGER PRIMARY KEY,
  osis          TEXT NOT NULL,
  name_de       TEXT NOT NULL,
  name_en       TEXT NOT NULL,
  abbr_de       TEXT NOT NULL,
  abbr_en       TEXT NOT NULL,
  testament     TEXT NOT NULL,
  chapter_count INTEGER NOT NULL
);
CREATE TABLE book_name (book_id INTEGER NOT NULL, lang TEXT NOT NULL, name TEXT NOT NULL, abbr TEXT NOT NULL, PRIMARY KEY (book_id, lang));
CREATE TABLE verse (
  version_id    INTEGER NOT NULL,
  local_book    INTEGER NOT NULL,
  local_chapter INTEGER NOT NULL,
  local_verse   INTEGER NOT NULL,
  canon_id      INTEGER NOT NULL,
  text          TEXT NOT NULL,
  tokens_json   TEXT NOT NULL,
  PRIMARY KEY (version_id, local_book, local_chapter, local_verse)
);
CREATE INDEX verse_canon_idx ON verse(version_id, canon_id);
CREATE TABLE verse_map (
  version_id    INTEGER NOT NULL,
  local_book    INTEGER NOT NULL,
  local_chapter INTEGER NOT NULL,
  local_verse   INTEGER NOT NULL,
  canon_id      INTEGER NOT NULL,
  relation      TEXT NOT NULL,
  PRIMARY KEY (version_id, local_book, local_chapter, local_verse, canon_id)
);
CREATE INDEX verse_map_canon ON verse_map(version_id, canon_id);
CREATE TABLE verse_heading (
  version_id INTEGER NOT NULL, local_book INTEGER NOT NULL, local_chapter INTEGER NOT NULL, local_verse INTEGER NOT NULL,
  ordinal INTEGER NOT NULL, kind TEXT NOT NULL, char_offset INTEGER NOT NULL, text TEXT NOT NULL, refs_json TEXT
);
CREATE INDEX verse_heading_idx ON verse_heading(version_id, local_book, local_chapter);
CREATE TABLE verse_layout (
  version_id INTEGER NOT NULL, local_book INTEGER NOT NULL, local_chapter INTEGER NOT NULL, local_verse INTEGER NOT NULL,
  char_offset INTEGER NOT NULL, style TEXT NOT NULL, starts INTEGER NOT NULL, stanza_before INTEGER NOT NULL
);
CREATE INDEX verse_layout_idx ON verse_layout(version_id, local_book, local_chapter);
CREATE TABLE verse_note (
  version_id INTEGER NOT NULL, local_book INTEGER NOT NULL, local_chapter INTEGER NOT NULL, local_verse INTEGER NOT NULL,
  ordinal INTEGER NOT NULL, char_offset INTEGER, kind TEXT NOT NULL, text TEXT NOT NULL, refs_json TEXT, spans_json TEXT
);
CREATE INDEX verse_note_idx ON verse_note(version_id, local_book, local_chapter);
CREATE TABLE verse_style (
  version_id INTEGER NOT NULL, local_book INTEGER NOT NULL, local_chapter INTEGER NOT NULL, local_verse INTEGER NOT NULL,
  ordinal INTEGER NOT NULL, kind TEXT NOT NULL, char_start INTEGER NOT NULL, char_end INTEGER NOT NULL, label TEXT
);
CREATE INDEX verse_style_idx ON verse_style(version_id, local_book, local_chapter);
CREATE TABLE red_letter (version_id INTEGER NOT NULL, canon_id INTEGER NOT NULL, char_start INTEGER NOT NULL, char_end INTEGER NOT NULL);
CREATE INDEX red_letter_idx ON red_letter(version_id, canon_id);
CREATE TABLE token_strong (version_id INTEGER NOT NULL, canon_id INTEGER NOT NULL, token_index INTEGER NOT NULL, testament TEXT NOT NULL, strong INTEGER NOT NULL);
CREATE INDEX token_strong_idx ON token_strong(version_id, canon_id);
CREATE INDEX token_strong_num ON token_strong(testament, strong);
";

/// Full-text index of an imported Bible (`fts_bible_<code lower>`, like the content packages).
pub fn bible_fts_ddl(code: &str) -> String {
    format!(
        "CREATE VIRTUAL TABLE fts_bible_{} USING fts5(text, text_norm, content='', detail=full, tokenize='unicode61 remove_diacritics 2');",
        code.to_ascii_lowercase()
    )
}

/// Indexes of a book's sections: page turns look up the neighbours by `ordinal` and count the
/// sections, EPUB links look up by `anchor`. Not part of [`ENTRY_DDL`] (the reference schema of
/// files imported earlier): books get them at import and from the indexer (index version 3).
pub const SECTION_INDEX_DDL: &str = "
CREATE INDEX IF NOT EXISTS section_ordinal ON section(ordinal);
CREATE INDEX IF NOT EXISTS section_anchor ON section(anchor);
";

pub const ENTRY_DDL: &str = "
CREATE TABLE commentary (
  id INTEGER PRIMARY KEY,
  book INTEGER NOT NULL,
  chapter_from INTEGER NOT NULL, verse_from INTEGER NOT NULL,
  chapter_to INTEGER NOT NULL, verse_to INTEGER NOT NULL,
  canon_from INTEGER NOT NULL, canon_to INTEGER NOT NULL,
  marker TEXT,
  body TEXT NOT NULL,
  plain TEXT NOT NULL
);
CREATE INDEX commentary_canon ON commentary(canon_from, canon_to);
CREATE TABLE dict_entry (
  id INTEGER PRIMARY KEY,
  topic TEXT NOT NULL,
  topic_fold TEXT NOT NULL,
  testament TEXT,
  strong INTEGER,
  lemma TEXT,
  translit TEXT,
  body TEXT NOT NULL,
  plain TEXT NOT NULL
);
CREATE INDEX dict_topic ON dict_entry(topic_fold);
CREATE INDEX dict_strong ON dict_entry(testament, strong);
CREATE TABLE xref (
  id INTEGER PRIMARY KEY,
  canon_from INTEGER NOT NULL, canon_to INTEGER NOT NULL,
  target_from INTEGER NOT NULL, target_to INTEGER NOT NULL,
  votes INTEGER NOT NULL
);
CREATE INDEX xref_canon ON xref(canon_from, canon_to);
CREATE TABLE devotion (id INTEGER PRIMARY KEY, day INTEGER NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, plain TEXT NOT NULL);
CREATE INDEX devotion_day ON devotion(day);
CREATE TABLE section (
  id INTEGER PRIMARY KEY,
  parent INTEGER,
  ordinal INTEGER NOT NULL,
  level INTEGER NOT NULL,
  title TEXT NOT NULL,
  anchor TEXT,
  page INTEGER,
  body TEXT NOT NULL,
  plain TEXT NOT NULL
);
CREATE TABLE toc (id INTEGER PRIMARY KEY, ordinal INTEGER NOT NULL, level INTEGER NOT NULL, title TEXT NOT NULL, section_id INTEGER NOT NULL, anchor TEXT);
CREATE VIRTUAL TABLE fts_entry USING fts5(text, content='', detail=full, tokenize='unicode61 remove_diacritics 2');
";
