//! Pre-computed word-study tables in `studio.szdb`, built by `studio-pack` (`build_studio_index`).
//!
//! - `ws_occurrence`: every source-text word with a Strong number (NT restricted to the Textus
//!   Receptus, `text_witness LIKE '%K%'`, the same rule as the mobile app's `witnessFilter`).
//! - `ws_book_count`: occurrences per book.
//! - `ws_align`: best alignment level of each source word per aligned version (`word_align`):
//!   `sicher` (not held), `praefix`, `kandidat`.
//! - `morph_parse`: every morphology code split into fields (`morph.rs`).
//! - `ws_ref`: verse → work passage index of the library (`ref_verse`, source `work`), resolved to
//!   work, section and block; titles stay in `library.szdb`.

use std::path::Path;

use rusqlite::{params, Connection};

use super::morph;

/// Builds all word-study tables into the (already keyed) studio connection `conn`.
pub fn build(conn: &Connection, from: &Path) -> rusqlite::Result<()> {
    let ro = |file: &str| format!("file:{}?mode=ro", from.join(file).to_string_lossy());
    // Plain-text sources: empty KEY, otherwise SQLCipher reuses the main file's key.
    conn.execute("ATTACH DATABASE ?1 AS ws_bib KEY ''", [ro("bible.db")])?;
    conn.execute("ATTACH DATABASE ?1 AS ws_lib KEY ''", [ro("library.db")])?;
    conn.execute_batch(
        "CREATE TABLE ws_occurrence (
            testament   TEXT NOT NULL,
            strong      INTEGER NOT NULL,
            canon_id    INTEGER NOT NULL,
            src_word_id INTEGER NOT NULL,
            morph       TEXT,
            PRIMARY KEY (testament, strong, canon_id, src_word_id)
         ) WITHOUT ROWID;
         INSERT INTO ws_occurrence
           SELECT testament, strong, canon_id, id, morph FROM ws_bib.src_word
            WHERE strong IS NOT NULL AND (testament = 'OT' OR text_witness LIKE '%K%')
            ORDER BY 1, 2, 3, 4;

         CREATE TABLE ws_book_count (
            testament TEXT NOT NULL,
            strong    INTEGER NOT NULL,
            book      INTEGER NOT NULL,
            n         INTEGER NOT NULL,
            PRIMARY KEY (testament, strong, book)
         ) WITHOUT ROWID;
         INSERT INTO ws_book_count
           SELECT testament, strong, canon_id / 1000000, count(*) FROM ws_occurrence GROUP BY 1, 2, 3;

         CREATE TABLE ws_align (
            version_id    INTEGER NOT NULL,
            src_word_id   INTEGER NOT NULL,
            kind          TEXT NOT NULL,
            confidence_pm INTEGER NOT NULL,
            PRIMARY KEY (version_id, src_word_id)
         ) WITHOUT ROWID;
         INSERT INTO ws_align
           SELECT version_id, src_word_id,
                  CASE min(CASE WHEN kind = 'sicher' AND held = 0 THEN 1 WHEN kind = 'praefix' THEN 2 ELSE 3 END)
                    WHEN 1 THEN 'sicher' WHEN 2 THEN 'praefix' ELSE 'kandidat' END,
                  max(confidence_pm)
             FROM ws_bib.word_align WHERE src_word_id IS NOT NULL
            GROUP BY version_id, src_word_id;

         CREATE TABLE morph_parse (
            testament TEXT NOT NULL,
            code      TEXT NOT NULL,
            lang      TEXT NOT NULL,
            pos       TEXT NOT NULL,
            subtype   TEXT,
            stem      TEXT,
            form      TEXT,
            tense     TEXT,
            second    INTEGER NOT NULL,
            voice     TEXT,
            mood      TEXT,
            person    INTEGER,
            case_     TEXT,
            number    TEXT,
            gender    TEXT,
            state     TEXT,
            possessor TEXT,
            extras    TEXT,
            prefixes  TEXT,
            suffixes  TEXT,
            PRIMARY KEY (testament, code)
         ) WITHOUT ROWID;

         CREATE TABLE ws_ref (
            lang       TEXT NOT NULL,
            canon_id   INTEGER NOT NULL,
            ref_id     INTEGER NOT NULL,
            work_id    INTEGER NOT NULL,
            section_id INTEGER NOT NULL,
            block_id   INTEGER NOT NULL,
            exact      INTEGER NOT NULL,
            PRIMARY KEY (lang, canon_id, ref_id)
         ) WITHOUT ROWID;
         INSERT OR IGNORE INTO ws_ref
           SELECT rv.lang, rv.canon_id, rv.ref_id, r.work_id, b.section_id, b.id, rv.exact
             FROM ws_lib.ref_verse rv
             JOIN ws_lib.ref r ON r.id = rv.ref_id
             LEFT JOIN ws_lib.footnote f ON r.host_kind = 'footnote' AND f.id = r.host_id
             JOIN ws_lib.block b ON b.id = CASE r.host_kind WHEN 'block' THEN r.host_id ELSE f.block_id END
             JOIN ws_lib.work w ON w.id = r.work_id AND w.status = 'fertig'
            WHERE rv.source = 'work';",
    )?;

    let codes: Vec<(String, String)> = {
        let mut stmt = conn.prepare("SELECT DISTINCT testament, morph FROM ws_occurrence WHERE morph IS NOT NULL")?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    {
        let mut ins = conn.prepare(
            "INSERT INTO morph_parse VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20)",
        )?;
        for (testament, code) in &codes {
            let p = morph::parse(code, testament);
            let m = p.main();
            let extras = (!m.extras.is_empty()).then(|| m.extras.join(","));
            ins.execute(params![
                testament,
                code,
                p.lang,
                m.pos,
                m.subtype,
                m.stem,
                m.form,
                m.tense,
                m.second,
                m.voice,
                m.mood,
                m.person,
                m.case,
                m.number,
                m.gender,
                m.state,
                m.possessor,
                extras,
                p.prefixes(),
                p.suffixes()
            ])?;
        }
    }
    conn.execute_batch("DETACH DATABASE ws_lib; DETACH DATABASE ws_bib;")?;
    Ok(())
}
