//! Paketbauer: liest die Klartext-Datenbanken der Socinus-Pipeline, baut Studio-Indizes,
//! verschlüsselt alles mit frischem Material und schreibt das Material für den Programmbau.
//!
//! Aufruf: `npm run pack -- --from <pipeline/out> --previous <content of the last release> [--out content]
//! [--reuse] [--website <checkout>]`
//!
//! - `--website` (or `SOZZINI_WEBSITE`): checkout of the website repository (mapodev/sozinianismus); its Bible
//!   reader data becomes `bibles.szdb` (further public-domain editions, `content::editions`). Without it the
//!   optional package is skipped.
//! - `--source-texts <dir>` (or `SOZZINI_SOURCE_TEXTS`): output of `scripts/source-texts/build.py`, the Greek
//!   and Hebrew original-language editions (Textus Receptus, Robinson-Pierpont, Nestle 1904, WLC …) for
//!   `bibles.szdb`; sources, checksums and licences in its `manifest.json`. Needs `--website`.
//! - `--dossiers <checkout>` (or `SOZZINI_DOSSIERS`): Socinus Bible checkout whose dispute dossiers
//!   (`apps/mobile/src/dossiers`) become `dossiers.szdb` (full texts, `commands::dossier`, ADR 0002);
//!   read through `node scripts/import-dossiers.mjs --full` on stdout, never written as plaintext.
//!   Without it the optional package is skipped.
//! - `--only dossiers` (with `--reuse`): builds just `dossiers.szdb` and leaves the other packages
//!   and the material untouched (development; releases need a full run).
//! - `--only open` (with `--reuse`, `--out <dir>`): `<dir>/bible.szdb` must be a package of the same
//!   material that has not been split yet (e.g. copied from the previous release). Splits it into
//!   `open.sqlite` with `--open-data`, seals the hash and updates `manifest.json` and the file hashes
//!   of the material; the other packages in `<dir>` stay byte for byte as they are.
//! - `--previous <dir>`: content directory of the last released package. Its works, sections and paragraphs
//!   keep their ids, new ones get unused ids (`studio_pack/stable_ids.rs`): highlights, notes, bookmarks and
//!   tabs of the users point to these ids. Its key material comes from `--previous-material <file>`, by
//!   default the `material.generated.rs` in the source tree. A full run without `--previous` stops, unless
//!   `--new-ids` says that nobody has data of an earlier package (tests, a fork's first package).
//! - ohne `--reuse` entsteht neues Material (neuer Schlüssel je Paketbau, Pflicht für Releases);
//! - `--reuse` übernimmt das vorhandene `material.generated.rs` (Entwicklungsläufe);
//! - `--lexicon-overlay <dir>` spielt `<table>.tsv`-Dateien (DE/PL-Glossen, Definitionen,
//!   Morphologie-Labels) in das Paket mit der Tabelle `strong` ein (`apply_lexicon_overlay`);
//!   statt dieser Dateien liest es auch die Ausgabe des Lexikonlaufs C5-studio (`tabellen/strong-de.tsv`
//!   usw., `EXPORT_TABLES`); fehlt das Verzeichnis, wird es übersprungen.
//! - `--open-data <dir>` (or `SOZZINI_OPEN_DATA`): output of `scripts/open-data/build.py` (normalised
//!   lexica `lexika/*.jsonl`) and `scripts/open-data/fathers.py` (pre-Nicene citations
//!   `fathers/ante-nicene.jsonl`, same `--out`). The open data package `open.sqlite` (ADR 0006, `content::open`) is
//!   always built: the STEPBible words, the TSK cross references and the open lexicon columns move
//!   out of `bible.szdb` into it; with `--open-data` it also gets the full lexica (Abbott-Smith, LSJ,
//!   BDB) and the pre-Nicene citation index. It stays unencrypted and carries a `license` table.

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Instant;

use rand::rngs::OsRng;
use rand::seq::SliceRandom;
use rand::RngCore;
use rusqlite::Connection;
use sha2::{Digest, Sha256};

#[path = "studio_pack/stable_ids.rs"]
mod stable_ids;

use studio_lib::content::open;
use studio_lib::keys::{derive_file_key, share_mask, sqlcipher_key_literal, xor32, Material};

struct Source {
    /// Datei in `--from`.
    src: &'static str,
    /// Zieldatei im Paket.
    dst: &'static str,
    /// Indexes the app's queries need that the pipeline file does not bring (created in the
    /// encrypted copy, schema `enc`).
    indexes: &'static str,
}

const SOURCES: &[Source] = &[
    Source { src: "bible.db", dst: "bible.szdb", indexes: "" },
    // The work reader asks for the previous and next section on every section load and lists the
    // table of contents by ordinal: without this index each was a sort of the work's sections.
    Source { src: "library.db", dst: "library.szdb", indexes: "CREATE INDEX IF NOT EXISTS enc.section_work_ordinal ON section(work_id, ordinal);" },
    Source { src: "lxx_grc.db", dst: "lxx_grc.szdb", indexes: "" },
    Source { src: "lxx_en.db", dst: "lxx_en.szdb", indexes: "" },
    Source { src: "semantic.db", dst: "semantic.szdb", indexes: "" },
];

fn material_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src/keys/material.generated.rs")
}

fn fresh_material() -> (Material, [u8; 32]) {
    let mut rng = OsRng;
    let mut a = [0u8; 32];
    let mut b = [0u8; 32];
    let mut c = [0u8; 32];
    let mut salt = [0u8; 32];
    rng.fill_bytes(&mut a);
    rng.fill_bytes(&mut b);
    rng.fill_bytes(&mut c);
    rng.fill_bytes(&mut salt);
    let mut p: Vec<u8> = (0..32).collect();
    p.shuffle(&mut rng);
    let mut perm = [0u8; 32];
    perm.copy_from_slice(&p);
    let mut id = [0u8; 16];
    rng.fill_bytes(&mut id);
    (Material { a, b, c, p: perm, build_id: hex::encode(id) }, salt)
}

/// Liest das Material aus einer vorhandenen generierten Datei zurück (`--reuse`).
fn reuse_material() -> (Material, [u8; 32]) {
    read_material(&material_path())
}

fn read_material(path: &Path) -> (Material, [u8; 32]) {
    let text = fs::read_to_string(path).unwrap_or_else(|e| panic!("key material {}: {e}", path.display()));
    let arr = |name: &str| -> [u8; 32] {
        let marker = format!("const {name}: [u8; 32] = [");
        let start = text.find(&marker).unwrap_or_else(|| panic!("{name} fehlt")) + marker.len();
        let end = start + text[start..].find(']').unwrap();
        let nums: Vec<u8> = text[start..end].split(',').map(|s| s.trim().parse().unwrap()).collect();
        nums.try_into().expect("32 Byte")
    };
    let salt = arr("SALT");
    let build_start = text.find("BUILD_ID: &str = \"").unwrap() + "BUILD_ID: &str = \"".len();
    let build_id = text[build_start..build_start + text[build_start..].find('"').unwrap()].to_string();
    let m = Material {
        a: xor32(&arr("SHARE_A_MASKED"), &share_mask(&salt, b'a')),
        b: xor32(&arr("SHARE_B_MASKED"), &share_mask(&salt, b'b')),
        c: xor32(&arr("SHARE_C_MASKED"), &share_mask(&salt, b'c')),
        p: xor32(&arr("PERM_MASKED"), &share_mask(&salt, b'p')),
        build_id,
    };
    (m, salt)
}

fn fmt_arr(a: &[u8; 32]) -> String {
    a.iter().map(|v| v.to_string()).collect::<Vec<_>>().join(", ")
}

fn write_material(m: &Material, salt: &[u8; 32], hashes: &[(String, String)]) {
    let mut s = String::new();
    s.push_str("// Erzeugt von studio-pack. NICHT einchecken, NICHT weitergeben (gitignored).\n");
    s.push_str(&format!("pub(crate) const BUILD_ID: &str = \"{}\";\n", m.build_id));
    s.push_str(&format!("pub(crate) const SALT: [u8; 32] = [{}];\n", fmt_arr(salt)));
    s.push_str(&format!("pub(crate) const SHARE_A_MASKED: [u8; 32] = [{}];\n", fmt_arr(&xor32(&m.a, &share_mask(salt, b'a')))));
    s.push_str(&format!("pub(crate) const SHARE_B_MASKED: [u8; 32] = [{}];\n", fmt_arr(&xor32(&m.b, &share_mask(salt, b'b')))));
    s.push_str(&format!("pub(crate) const SHARE_C_MASKED: [u8; 32] = [{}];\n", fmt_arr(&xor32(&m.c, &share_mask(salt, b'c')))));
    s.push_str(&format!("pub(crate) const PERM_MASKED: [u8; 32] = [{}];\n", fmt_arr(&xor32(&m.p, &share_mask(salt, b'p')))));
    s.push_str("pub(crate) const FILE_HASHES: &[(&str, &str)] = &[\n");
    for (f, h) in hashes {
        s.push_str(&format!("    (\"{f}\", \"{h}\"),\n"));
    }
    s.push_str("];\n");
    fs::write(material_path(), s).expect("Material schreiben");
}

fn sha256_file(path: &Path) -> String {
    let mut f = fs::File::open(path).unwrap();
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = f.read(&mut buf).unwrap();
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    hex::encode(h.finalize())
}

/// Verschlüsselt eine Klartextdatei per `sqlcipher_export` und setzt `meta.studio_build_id`.
fn encrypt(src: &Path, dst: &Path, key: &[u8; 32], build_id: &str, indexes: &str) -> rusqlite::Result<()> {
    let _ = fs::remove_file(dst);
    // Speicherverbindung als Hauptdatei; Quelle nur lesend (URI mode=ro, leerer KEY = Klartext).
    let conn = Connection::open_with_flags(
        ":memory:",
        // CREATE ist nötig: angehängte Dateien erben die Flags der Hauptverbindung.
        rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE | rusqlite::OpenFlags::SQLITE_OPEN_CREATE | rusqlite::OpenFlags::SQLITE_OPEN_URI,
    )?;
    conn.execute(
        "ATTACH DATABASE ?1 AS src KEY ''",
        [format!("file:{}?mode=ro", src.to_string_lossy())],
    )
    .map_err(|e| { eprintln!("ATTACH src: {e}"); e })?;
    conn.execute(
        &format!("ATTACH DATABASE ?1 AS enc KEY \"{}\"", sqlcipher_key_literal(key)),
        [dst.to_string_lossy()],
    )
    .map_err(|e| { eprintln!("ATTACH enc: {e}"); e })?;
    conn.query_row("SELECT sqlcipher_export('enc', 'src')", [], |_| Ok(())).map_err(|e| { eprintln!("export: {e}"); e })?;
    conn.execute_batch(indexes).map_err(|e| { eprintln!("indexes: {e}"); e })?;
    // Ship the planner statistics: without `sqlite_stat1` SQLite guesses join orders from the
    // index shapes alone and picks scans over tens of thousands of rows (e.g. work quotes per verse).
    conn.execute_batch("ANALYZE enc;").map_err(|e| { eprintln!("analyze: {e}"); e })?;
    conn.execute_batch("CREATE TABLE IF NOT EXISTS enc.meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);")?;
    conn.execute("INSERT OR REPLACE INTO enc.meta (key, value) VALUES ('studio_build_id', ?1)", [build_id])?;
    conn.execute_batch("DETACH DATABASE enc; DETACH DATABASE src;")?;
    Ok(())
}

/// Baut `studio.szdb`: Indizes, die es in den Pipeline-Dateien nicht gibt.
fn build_studio_index(from: &Path, dst: &Path, key: &[u8; 32], build_id: &str) -> rusqlite::Result<()> {
    let _ = fs::remove_file(dst);
    let conn = Connection::open_with_flags(
        dst,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE | rusqlite::OpenFlags::SQLITE_OPEN_CREATE | rusqlite::OpenFlags::SQLITE_OPEN_URI,
    )?;
    conn.execute_batch(&format!("PRAGMA key = \"{}\";", sqlcipher_key_literal(key)))?;
    conn.execute_batch(
        "PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF;
         CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
    )?;
    conn.execute("INSERT INTO meta VALUES ('studio_build_id', ?1)", [build_id])?;
    conn.execute("INSERT INTO meta VALUES ('format_version', '1')", [])?;
    // Klartextquelle: leerer KEY, sonst übernimmt SQLCipher den Schlüssel der Hauptdatei.
    conn.execute("ATTACH DATABASE ?1 AS lib KEY ''", [format!("file:{}?mode=ro", from.join("library.db").to_string_lossy())])?;
    // Volltext über alle Werkabsätze und Fußnoten. Search results come in the order of the rows
    // (`ORDER BY rowid`): works by name, then the reading order. The ids do not say it (ADR 0014).
    conn.execute_batch(
        "CREATE VIRTUAL TABLE work_fts USING fts5(
            text, work_id UNINDEXED, section_id UNINDEXED, block_id UNINDEXED, kind UNINDEXED,
            tokenize = 'unicode61 remove_diacritics 2');
         INSERT INTO work_fts (text, work_id, section_id, block_id, kind)
           SELECT json_extract(b.json, '$.text'), s.work_id, b.section_id, b.id, 'block'
             FROM lib.block b JOIN lib.section s ON s.id = b.section_id JOIN lib.work w ON w.id = s.work_id
            WHERE json_extract(b.json, '$.text') IS NOT NULL AND b.type <> 'hr'
            ORDER BY w.slug, w.lang, s.ordinal, b.ordinal;
         INSERT INTO work_fts (text, work_id, section_id, block_id, kind)
           SELECT json_extract(f.json, '$.text'), s.work_id, b.section_id, b.id, 'footnote'
             FROM lib.footnote f JOIN lib.block b ON b.id = f.block_id JOIN lib.section s ON s.id = b.section_id
             JOIN lib.work w ON w.id = s.work_id
            WHERE json_extract(f.json, '$.text') IS NOT NULL
            ORDER BY w.slug, w.lang, s.ordinal, b.ordinal, f.ordinal;
         INSERT INTO work_fts (work_fts) VALUES ('optimize');",
    )?;
    conn.execute_batch("DETACH DATABASE lib;")?;
    // Word study: occurrences, book counts, alignment levels, morphology, verse → work index.
    studio_lib::commands::wordstudy::index::build(&conn, from)?;
    Ok(())
}

// --- Lexicon overlay -----------------------------------------------------------------------------

/// Lexicon tables in the packaged `bible.szdb`, with key columns and the value columns an overlay
/// may set. `insert`: rows with new keys are added (else only existing rows are updated).
struct OverlayTable {
    name: &'static str,
    keys: &'static [&'static str],
    values: &'static [&'static str],
    insert: bool,
}

const OVERLAY_TABLES: &[OverlayTable] = &[
    OverlayTable { name: "strong", keys: &["testament", "number"], values: &["gloss_de", "def_de", "def_de_source"], insert: false },
    OverlayTable { name: "strong_pl", keys: &["testament", "number"], values: &["gloss_pl", "def_pl", "source"], insert: true },
    OverlayTable { name: "src_gloss_de", keys: &["testament", "strong", "gloss_en", "morph"], values: &["gloss_de"], insert: true },
    OverlayTable { name: "src_gloss_pl", keys: &["testament", "strong", "gloss_en", "morph"], values: &["gloss_pl"], insert: true },
    OverlayTable { name: "morph_code", keys: &["scheme", "code"], values: &["label_de", "label_en", "label_pl"], insert: false },
];

/// A table as exported by the lexicon run C5-studio (`<run>/tabellen/<file>`, format in the run's
/// README): complete tables (packaged text plus the run's results) with their own column names.
/// `columns` maps export columns to package columns; other export columns (quality tags,
/// counters) are ignored, `#` lines are comments.
///
/// `morph-code-pl.tsv` is deliberately not read: its labels compact to bare values ("pojedyncza",
/// "męski"), while the rule labels of `wordstudy::morph_labels` name the category ("liczba
/// pojedyncza") and already cover every code of the source text.
struct ExportTable {
    file: &'static str,
    table: &'static str,
    columns: &'static [(&'static str, &'static str)],
}

const EXPORT_TABLES: &[ExportTable] = &[
    ExportTable {
        file: "strong-de.tsv",
        table: "strong",
        columns: &[("testament", "testament"), ("number", "number"), ("gloss", "gloss_de"), ("def", "def_de"), ("def_quelle", "def_de_source")],
    },
    ExportTable {
        file: "strong-pl.tsv",
        table: "strong_pl",
        columns: &[("testament", "testament"), ("number", "number"), ("gloss", "gloss_pl"), ("def", "def_pl")],
    },
    ExportTable {
        file: "src-gloss-de.tsv",
        table: "src_gloss_de",
        columns: &[("testament", "testament"), ("strong", "strong"), ("gloss_en", "gloss_en"), ("morph", "morph"), ("gloss", "gloss_de")],
    },
    ExportTable {
        file: "src-gloss-pl.tsv",
        table: "src_gloss_pl",
        columns: &[("testament", "testament"), ("strong", "strong"), ("gloss_en", "gloss_en"), ("morph", "morph"), ("gloss", "gloss_pl")],
    },
];

/// `def_de_source` of German definitions with text from the run (Mistral Small 3.2, cross-checked
/// by Qwen3-32B) and of those derived by rule only; the UI names the source from these tags.
const DE_RUN_SOURCE: &str = "strong-llm";
const DE_RULE_SOURCE: &str = "strong-de-regeln";

/// Package value of an export cell. The run's `def_quelle` lists the quality tags of the parts of a
/// definition (`bestand+geprueft+regel`); unchanged definitions (`bestand`) keep their packaged source.
fn export_cell(table: &str, column: &str, raw: &str) -> String {
    match column {
        "def_de_source" => {
            let tags: Vec<&str> = raw.split('+').filter(|t| !t.is_empty() && *t != "bestand").collect();
            if tags.is_empty() {
                String::new()
            } else if tags.iter().all(|t| *t == "regel") {
                DE_RULE_SOURCE.into()
            } else {
                DE_RUN_SOURCE.into()
            }
        }
        // In the gloss tables an empty field is a deliberately empty gloss (decision P-E1: no Polish
        // gloss under the pure article G3588); the reader then shows no gloss instead of "the".
        "gloss_de" | "gloss_pl" if raw.is_empty() && table.starts_with("src_gloss") => EMPTY_CELL.into(),
        _ => raw.to_string(),
    }
}

/// Converts a C5-studio export to the overlay format (package column names, comments dropped).
fn from_export(e: &ExportTable, text: &str) -> String {
    let mut lines = text.lines().filter(|l| !l.starts_with('#') && !l.trim().is_empty());
    let header: Vec<&str> = lines.next().unwrap_or_default().split('\t').map(str::trim).collect();
    let picks: Vec<(usize, &str)> = e
        .columns
        .iter()
        .map(|(src, dst)| (header.iter().position(|h| h == src).unwrap_or_else(|| panic!("{}: column {src} missing", e.file)), *dst))
        .collect();
    let mut out = picks.iter().map(|(_, dst)| *dst).collect::<Vec<_>>().join("\t");
    out.push('\n');
    for line in lines {
        let cells: Vec<&str> = line.split('\t').collect();
        let row: Vec<String> = picks.iter().map(|(i, dst)| export_cell(e.table, dst, cells.get(*i).copied().unwrap_or(""))).collect();
        out.push_str(&row.join("\t"));
        out.push('\n');
    }
    out
}

/// Overlay text of a table: `<dir>/<table>.tsv`, else the C5-studio export in `<dir>/tabellen/`
/// or `<dir>`, converted. `None` when the directory has neither.
fn overlay_text(dir: &Path, t: &OverlayTable) -> Option<(PathBuf, String)> {
    let read = |p: &Path| fs::read_to_string(p).unwrap_or_else(|e| panic!("{}: {e}", p.display()));
    let native = dir.join(format!("{}.tsv", t.name));
    if native.exists() {
        return Some((native.clone(), read(&native)));
    }
    let e = EXPORT_TABLES.iter().find(|e| e.table == t.name)?;
    let path = [dir.join("tabellen").join(e.file), dir.join(e.file)].into_iter().find(|p| p.exists())?;
    let text = from_export(e, &read(&path));
    Some((path, text))
}

/// Source tag of overlay rows in `strong_pl` without their own `source` column.
const OVERLAY_SOURCE: &str = "overlay";

/// Cell of a deliberately empty text (the export writes such glosses as empty fields).
const EMPTY_CELL: &str = "\\e";

/// TSV cell: `\n`, `\t`, `\\` escaped; empty means "keep the packaged value", `\e` an empty text.
fn tsv_cell(raw: &str) -> Option<String> {
    if raw.is_empty() {
        return None;
    }
    if raw == EMPTY_CELL {
        return Some(String::new());
    }
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars();
    while let Some(c) = chars.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        match chars.next() {
            Some('n') => out.push('\n'),
            Some('t') => out.push('\t'),
            Some('r') => {}
            Some(other) => out.push(other),
            None => out.push('\\'),
        }
    }
    Some(out)
}

/// `strong_pl` ships with `CHECK (source IN ('c5pl'))`; overlay rows carry their own source tag.
fn relax_strong_pl(conn: &Connection) -> rusqlite::Result<()> {
    let sql: String = conn.query_row("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'strong_pl'", [], |r| r.get(0))?;
    if !sql.contains("IN ('c5pl')") {
        return Ok(());
    }
    conn.execute_batch(
        "ALTER TABLE strong_pl RENAME TO strong_pl_packaged;
         CREATE TABLE strong_pl (
           testament TEXT NOT NULL CHECK (testament IN ('OT', 'NT')),
           number    INTEGER NOT NULL,
           gloss_pl  TEXT,
           def_pl    TEXT,
           source    TEXT NOT NULL,
           PRIMARY KEY (testament, number),
           CHECK (gloss_pl IS NOT NULL OR def_pl IS NOT NULL)
         ) WITHOUT ROWID;
         INSERT INTO strong_pl SELECT testament, number, gloss_pl, def_pl, source FROM strong_pl_packaged;
         DROP TABLE strong_pl_packaged;",
    )
}

/// Applies `<dir>/<table>.tsv` files to the encrypted package `db` (the file with the `strong` table).
///
/// Format: UTF-8, first line = column names (tab-separated), all key columns of the table plus any
/// of its value columns (`OVERLAY_TABLES`); `morph` may be empty (= label for every form). Cells use
/// `\n`/`\t`/`\\` escapes; an empty cell keeps the packaged value. Overlay values replace packaged
/// ones. Returns `(file, rows applied, rows skipped)`.
fn apply_lexicon_overlay(db: &Path, key: &[u8; 32], dir: &Path) -> rusqlite::Result<Vec<(String, usize, usize)>> {
    let conn = Connection::open_with_flags(db, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    conn.execute_batch(&format!("PRAGMA key = \"{}\";", sqlcipher_key_literal(key)))?;
    let mut report = Vec::new();
    conn.execute_batch("BEGIN")?;
    for t in OVERLAY_TABLES {
        let Some((path, text)) = overlay_text(dir, t) else { continue };
        let mut lines = text.lines().filter(|l| !l.trim().is_empty() && !l.starts_with('#'));
        let header: Vec<&str> = lines.next().unwrap_or_default().split('\t').map(str::trim).collect();
        for col in &header {
            assert!(t.keys.contains(col) || t.values.contains(col), "{}: unknown column {col}", path.display());
        }
        for k in t.keys {
            assert!(header.contains(k), "{}: key column {k} missing", path.display());
        }
        let values: Vec<&str> = header.iter().copied().filter(|c| t.values.contains(c)).collect();
        assert!(!values.is_empty(), "{}: no value columns", path.display());
        if t.name == "strong_pl" {
            relax_strong_pl(&conn)?;
        }
        for v in &values {
            let present: i64 = conn.query_row("SELECT count(*) FROM pragma_table_info(?1) WHERE name = ?2", [t.name, v], |r| r.get(0))?;
            if present == 0 {
                conn.execute_batch(&format!("ALTER TABLE {} ADD COLUMN {v} TEXT", t.name))?;
            }
        }
        // Columns written on insert: keys, values, and the source tag where the table requires one.
        let mut cols: Vec<&str> = header.clone();
        let add_source = t.name == "strong_pl" && !header.contains(&"source");
        if add_source {
            cols.push("source");
        }
        let placeholders: Vec<String> = (1..=cols.len()).map(|i| format!("?{i}")).collect();
        let update: Vec<String> = values.iter().map(|v| format!("{v} = coalesce(excluded.{v}, {v})")).collect();
        let upsert = format!(
            "INSERT INTO {} ({}) VALUES ({}) ON CONFLICT ({}) DO UPDATE SET {}",
            t.name,
            cols.join(", "),
            placeholders.join(", "),
            t.keys.join(", "),
            update.join(", ")
        );
        let set: Vec<String> = values.iter().enumerate().map(|(i, v)| format!("{v} = coalesce(?{}, {v})", i + 1)).collect();
        let cond: Vec<String> = t.keys.iter().enumerate().map(|(i, k)| format!("{k} = ?{}", values.len() + i + 1)).collect();
        let update_only = format!("UPDATE {} SET {} WHERE {}", t.name, set.join(", "), cond.join(" AND "));
        let (mut applied, mut skipped) = (0usize, 0usize);
        for line in lines {
            let cells: Vec<&str> = line.split('\t').collect();
            let cell = |col: &str| header.iter().position(|h| *h == col).and_then(|i| cells.get(i)).and_then(|c| tsv_cell(c));
            if values.iter().all(|v| cell(v).is_none()) {
                skipped += 1;
                continue;
            }
            let n = if t.insert {
                // A key cell may be empty only for `morph` (the generic gloss of a form).
                let mut params: Vec<Option<String>> = header.iter().map(|h| cell(h).or_else(|| (*h == "morph").then(String::new))).collect();
                if add_source {
                    params.push(Some(OVERLAY_SOURCE.to_string()));
                }
                // New rows need the NOT NULL gloss of the src_gloss tables.
                let missing_gloss = t.name.starts_with("src_gloss") && values.iter().any(|v| cell(v).is_none());
                if missing_gloss {
                    skipped += 1;
                    continue;
                }
                conn.prepare_cached(&upsert)?.execute(rusqlite::params_from_iter(params))?
            } else {
                let mut params: Vec<Option<String>> = values.iter().map(|v| cell(v)).collect();
                params.extend(t.keys.iter().map(|k| cell(k)));
                conn.prepare_cached(&update_only)?.execute(rusqlite::params_from_iter(params))?
            };
            if n > 0 {
                applied += 1;
            } else {
                skipped += 1;
            }
        }
        report.push((path.file_name().map(|f| f.to_string_lossy().into_owned()).unwrap_or_default(), applied, skipped));
    }
    let summary = serde_json::json!(report.iter().map(|(f, a, s)| serde_json::json!({"file": f, "applied": a, "skipped": s})).collect::<Vec<_>>());
    conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('lexicon_overlay', ?1)", [summary.to_string()])?;
    conn.execute_batch("COMMIT")?;
    Ok(report)
}

/// Rows of the lexicon tables in a package (printed after packing, so a missing table is noticed).
fn lexicon_counts(db: &Path, key: &[u8; 32]) -> rusqlite::Result<Vec<(&'static str, i64)>> {
    let conn = Connection::open_with_flags(db, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    conn.execute_batch(&format!("PRAGMA key = \"{}\";", sqlcipher_key_literal(key)))?;
    let mut out = Vec::new();
    for t in OVERLAY_TABLES {
        let exists: i64 = conn.query_row("SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = ?1", [t.name], |r| r.get(0))?;
        if exists > 0 {
            out.push((t.name, conn.query_row(&format!("SELECT count(*) FROM {}", t.name), [], |r| r.get(0))?));
        }
    }
    Ok(out)
}

/// Moves the open data out of the encrypted `bible` (key `key`) into the plain package `dst` and adds
/// the full lexica from `open_data` (ADR 0006, `studio_lib::content::open`).
fn build_open(bible: &Path, key: &[u8; 32], dst: &Path, open_data: Option<&Path>, build_id: &str) -> Result<(), String> {
    let conn = Connection::open_with_flags(bible, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE).map_err(|e| e.to_string())?;
    conn.execute_batch(&format!("PRAGMA key = \"{}\";", sqlcipher_key_literal(key))).map_err(|e| e.to_string())?;
    let report = open::split_bible(&conn, dst).map_err(|e| e.to_string())?;
    for (t, n) in &report {
        println!("    {t}: {n} rows → {}", open::FILE);
    }
    conn.execute_batch("VACUUM;").map_err(|e| e.to_string())?;
    drop(conn);
    let o = Connection::open(dst).map_err(|e| e.to_string())?;
    let lexica = match open_data {
        Some(dir) if dir.is_dir() => open::import_lexica(&o, dir)?,
        Some(dir) => {
            println!("    --open-data {} fehlt, Lexika übersprungen", dir.display());
            Vec::new()
        }
        None => {
            println!("    – full lexica skipped (--open-data <dir> fehlt)");
            Vec::new()
        }
    };
    for (d, n) in &lexica {
        println!("    lexicon {d}: {n} entries");
    }
    let mut lexica = lexica;
    if let Some(dir) = open_data.filter(|d| d.is_dir()) {
        let n = open::import_fathers(&o, dir)?;
        println!("    pre-Nicene citations: {n} ({})", open::FATHERS_FILE);
        if n > 0 {
            lexica.push((open::FATHERS_DATASET.to_string(), n));
        }
    }
    // Study datasets (atlas, harmonies, Nave, OT quotations; `content::open_study`).
    let study = match open_data {
        Some(dir) if dir.is_dir() => studio_lib::content::open_study::import(&o, dir)?,
        _ => Vec::new(),
    };
    for (d, n) in &study {
        println!("    study {d}: {n} rows");
    }
    let lexica: Vec<(String, usize)> = lexica.into_iter().chain(study).collect();
    open::finish(&o, build_id, &lexica).map_err(|e| e.to_string())?;
    // The app refuses anything outside the allow-list: fail here, not on the user's machine.
    open::validate(&o, "main").map_err(|e| e.to_string())?;
    drop(o);
    // Seal: the package hash goes into the authenticated bible.szdb, which the app compares.
    let conn = Connection::open_with_flags(bible, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE).map_err(|e| e.to_string())?;
    conn.execute_batch(&format!("PRAGMA key = \"{}\";", sqlcipher_key_literal(key))).map_err(|e| e.to_string())?;
    conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)", [open::META_SHA256, &sha256_file(dst)]).map_err(|e| e.to_string())?;
    Ok(())
}

/// Builds `bibles.szdb` from the website's Bible reader data (see `studio_lib::content::editions`).
fn build_bibles(website: &Path, source_texts: Option<&Path>, from: &Path, dst: &Path, key: &[u8; 32], build_id: &str) -> Result<(), String> {
    use studio_lib::content::editions::{build, WebsiteSource};
    let _ = fs::remove_file(dst);
    let conn = Connection::open(dst).map_err(|e| e.to_string())?;
    conn.execute_batch(&format!("PRAGMA key = \"{}\";", sqlcipher_key_literal(key))).map_err(|e| e.to_string())?;
    conn.execute_batch(
        "PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; BEGIN;
         CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
    )
    .map_err(|e| e.to_string())?;
    let source = WebsiteSource { root: website.to_path_buf(), source_texts: source_texts.map(Path::to_path_buf) };
    let (reports, input_hash) = build(&conn, &source, &from.join("bible.db"))?;
    // Commit of the website checkout, for the record (the input hash is the reproducibility anchor).
    let commit = std::process::Command::new("git")
        .arg("-C")
        .arg(website)
        .args(["rev-parse", "HEAD"])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .unwrap_or_else(|| "unknown".into());
    for (k, v) in [
        ("studio_build_id", build_id.to_string()),
        ("format_version", "1".into()),
        ("source", "mapodev/sozinianismus com/public/bibel-leser (cleaned per-chapter JSON)".into()),
        ("source_commit", commit.clone()),
        ("source_sha256", input_hash.clone()),
        (
            "source_texts",
            source_texts.map_or_else(|| "none".into(), |_| "scripts/source-texts/build.py output (manifest.json: URLs, sha256, licences)".into()),
        ),
    ] {
        conn.execute("INSERT INTO meta (key, value) VALUES (?1, ?2)", [k, &v]).map_err(|e| e.to_string())?;
    }
    conn.execute_batch("COMMIT; VACUUM;").map_err(|e| e.to_string())?;
    println!("    source {} (commit {commit}, inputs sha256 {})", website.display(), &input_hash[..16]);
    for r in &reports {
        println!("    {:<8} {:>6} verses {:>5} headings {:>5} notes {:>4} without original", r.code, r.verses, r.headings, r.notes, r.unmapped);
    }
    Ok(())
}

/// Builds `dossiers.szdb` from a Socinus Bible checkout (see `studio_lib::commands::dossier`).
fn build_dossiers(checkout: &Path, dst: &Path, key: &[u8; 32], build_id: &str) -> Result<(), String> {
    use studio_lib::commands::dossier::{build, Source};
    let script = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../scripts/import-dossiers.mjs");
    let out = std::process::Command::new("node")
        .arg(&script)
        .arg("--full")
        .arg(checkout)
        .output()
        .map_err(|e| format!("node {}: {e}", script.display()))?;
    if !out.status.success() {
        return Err(format!("import-dossiers.mjs failed: {}", String::from_utf8_lossy(&out.stderr)));
    }
    let src: Source = serde_json::from_slice(&out.stdout).map_err(|e| format!("dossier JSON: {e}"))?;
    let _ = fs::remove_file(dst);
    let conn = Connection::open(dst).map_err(|e| e.to_string())?;
    conn.execute_batch(&format!("PRAGMA key = \"{}\";", sqlcipher_key_literal(key))).map_err(|e| e.to_string())?;
    conn.execute_batch("PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; BEGIN; CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);")
        .map_err(|e| e.to_string())?;
    conn.execute("INSERT INTO meta (key, value) VALUES ('studio_build_id', ?1), ('format_version', '1')", [build_id]).map_err(|e| e.to_string())?;
    let report = build(&conn, &src)?;
    conn.execute_batch("COMMIT; VACUUM;").map_err(|e| e.to_string())?;
    println!(
        "    {} ({} dossiers, {} groups; characters {})",
        src.source,
        report.dossiers,
        report.groups,
        report.chars_per_lang.iter().map(|(l, n)| format!("{l} {n}")).collect::<Vec<_>>().join(", ")
    );
    Ok(())
}

/// `studio-pack catalog-snapshot <mods.d.tar.gz> <translations.csv> <fetched-ms> <out.json>`: the
/// bundled module catalogue (ADR 0007) from upstream index files that `scripts/catalog/snapshot.mjs`
/// downloaded and checked against its pinned SHA-256. Same parser as the app's refresh.
fn catalog_snapshot(args: &[String]) {
    use studio_lib::modules::catalog::{self, Catalog, SourceId, FORMAT};
    let [crosswire, ebible, fetched, out] = args else {
        eprintln!("usage: studio-pack catalog-snapshot <mods.d.tar.gz> <translations.csv> <fetched-ms> <out.json>");
        std::process::exit(2);
    };
    let fetched: i64 = fetched.parse().expect("fetched-ms");
    let mut c = Catalog { format: FORMAT, sources: vec![], entries: vec![] };
    for (source, path) in [(SourceId::CrossWire, crosswire), (SourceId::EBible, ebible)] {
        let bytes = fs::read(path).expect("index file");
        let (state, entries) = catalog::from_index(source, &bytes, fetched).expect("index parses");
        println!("{}: {} modules (sha256 {})", source.as_str(), state.count, state.sha256);
        catalog::merge(&mut c, state, entries);
    }
    let mut json = serde_json::to_string_pretty(&c).expect("json");
    json.push('\n');
    fs::write(out, json).expect("write snapshot");
}

/// The pipeline output with the ids of the package in `dir` (`--previous`).
fn stage(from: &Path, dir: &Path, material: &Path) -> stable_ids::Staged {
    let t = Instant::now();
    let (m, _) = read_material(material);
    let manifest: serde_json::Value = serde_json::from_slice(&fs::read(dir.join("manifest.json")).expect("--previous: manifest.json")).expect("manifest JSON");
    assert_eq!(manifest["buildId"].as_str(), Some(m.build_id.as_str()), "--previous-material belongs to another package than --previous");
    let key = derive_file_key(&m, "library.szdb").unwrap();
    let staged = stable_ids::stage(from, &dir.join("library.szdb"), &key).unwrap_or_else(|e| panic!("--previous: {e}"));
    let r = &staged.report;
    println!("Ids of package {} kept ({:.1} s)", m.build_id, t.elapsed().as_secs_f32());
    for (what, (kept, new, gone)) in [("works", r.works), ("sections", r.sections), ("paragraphs", r.blocks)] {
        println!("    {what}: {kept} kept, {new} new, {gone} gone");
    }
    println!("    of the kept paragraphs {} were reworded, and {} had another id in the pipeline output", r.reworded, r.renumbered);
    if !r.weak.is_empty() {
        println!("    please look at these ids: less than {:.0} % of the words are the same as before: {:?}", stable_ids::SURE * 100.0, r.weak);
    }
    staged
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).is_some_and(|a| a == "catalog-snapshot") {
        return catalog_snapshot(&args[2..]);
    }
    let mut from: Option<PathBuf> = None;
    let mut overlay: Option<PathBuf> = None;
    let mut out = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../content");
    let mut reuse = false;
    let mut website: Option<PathBuf> = std::env::var("SOZZINI_WEBSITE").ok().map(PathBuf::from);
    let mut source_texts: Option<PathBuf> = std::env::var("SOZZINI_SOURCE_TEXTS").ok().map(PathBuf::from);
    let mut dossiers: Option<PathBuf> = std::env::var("SOZZINI_DOSSIERS").ok().map(PathBuf::from);
    let mut only: Option<String> = None;
    let mut open_data: Option<PathBuf> = std::env::var("SOZZINI_OPEN_DATA").ok().map(PathBuf::from);
    let mut previous: Option<PathBuf> = None;
    let mut previous_material = material_path();
    let mut new_ids = false;
    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--previous" => {
                previous = Some(PathBuf::from(&args[i + 1]));
                i += 1;
            }
            "--previous-material" => {
                previous_material = PathBuf::from(&args[i + 1]);
                i += 1;
            }
            "--new-ids" => new_ids = true,
            "--from" => {
                from = Some(PathBuf::from(&args[i + 1]));
                i += 1;
            }
            "--out" => {
                out = PathBuf::from(&args[i + 1]);
                i += 1;
            }
            "--reuse" => reuse = true,
            "--lexicon-overlay" => {
                overlay = Some(PathBuf::from(&args[i + 1]));
                i += 1;
            }
            "--website" => {
                website = Some(PathBuf::from(&args[i + 1]));
                i += 1;
            }
            "--source-texts" => {
                source_texts = Some(PathBuf::from(&args[i + 1]));
                i += 1;
            }
            "--dossiers" => {
                dossiers = Some(PathBuf::from(&args[i + 1]));
                i += 1;
            }
            "--open-data" => {
                open_data = Some(PathBuf::from(&args[i + 1]));
                i += 1;
            }
            "--only" => {
                only = Some(args[i + 1].clone());
                i += 1;
            }
            other => panic!("unbekannter Schalter {other}"),
        }
        i += 1;
    }
    if only.as_deref() == Some("open") {
        assert!(reuse, "--only needs --reuse (the other packages keep their key)");
        let (m, salt) = reuse_material();
        let bible = out.join("bible.szdb");
        assert!(bible.is_file(), "--only open needs {} (unsplit, same material)", bible.display());
        let key = derive_file_key(&m, "bible.szdb").unwrap();
        let open_dst = out.join(open::FILE);
        build_open(&bible, &key, &open_dst, open_data.as_deref(), &m.build_id).unwrap_or_else(|e| panic!("{}: {e}", open::FILE));
        let manifest_path = out.join("manifest.json");
        let mut manifest: serde_json::Value = serde_json::from_slice(&fs::read(&manifest_path).expect("manifest.json")).expect("manifest JSON");
        assert_eq!(manifest["buildId"].as_str(), Some(m.build_id.as_str()), "manifest.json belongs to other material");
        let mut hashes: Vec<(String, String)> = manifest["files"]
            .as_array()
            .expect("files")
            .iter()
            .map(|f| (f["file"].as_str().unwrap().to_string(), f["sha256"].as_str().unwrap().to_string()))
            .filter(|(f, _)| out.join(f).is_file())
            .collect();
        for (file, path) in [("bible.szdb", &bible), (open::FILE, &open_dst)] {
            let h = sha256_file(path);
            match hashes.iter_mut().find(|(f, _)| f == file) {
                Some(e) => e.1 = h,
                None => hashes.push((file.to_string(), h)),
            }
        }
        for (f, h) in &hashes {
            assert_eq!(&sha256_file(&out.join(f)), h, "{f}: hash differs from manifest.json");
        }
        manifest["files"] = serde_json::Value::Array(hashes.iter().map(|(f, h)| serde_json::json!({"file": f, "sha256": h})).collect());
        fs::write(&manifest_path, serde_json::to_string_pretty(&manifest).unwrap()).unwrap();
        write_material(&m, &salt, &hashes);
        println!(
            "  ✓ {} ({:.1} MB) split from bible.szdb ({:.1} MB); manifest and material updated",
            open::FILE,
            fs::metadata(&open_dst).unwrap().len() as f64 / 1e6,
            fs::metadata(&bible).unwrap().len() as f64 / 1e6
        );
        return;
    }
    if let Some(what) = only {
        assert_eq!(what, "dossiers", "--only supports: dossiers, open");
        assert!(reuse, "--only needs --reuse (the other packages keep their key)");
        let checkout = dossiers.expect("--only dossiers needs --dossiers <socinus-bible checkout>");
        let (m, _) = reuse_material();
        fs::create_dir_all(&out).unwrap();
        let dst = out.join("dossiers.szdb");
        let key = derive_file_key(&m, "dossiers.szdb").unwrap();
        build_dossiers(&checkout, &dst, &key, &m.build_id).unwrap_or_else(|e| panic!("dossiers.szdb: {e}"));
        println!("  ✓ dossiers.szdb (material and manifest unchanged)");
        return;
    }
    let from = from.or_else(|| std::env::var("SOZZINI_PIPELINE_OUT").ok().map(PathBuf::from)).expect("--from <pipeline/out> fehlt");
    assert!(
        previous.is_some() != new_ids,
        "say either --previous <content directory of the last release> (its paragraphs keep their ids) or --new-ids"
    );
    // Everything below reads the pipeline output from here; the folder disappears with `staged`.
    let ids_from = previous.as_ref().map(|_| read_material(&previous_material).0.build_id.clone());
    let staged = previous.as_deref().map(|dir| stage(&from, dir, &previous_material));
    let from = staged.as_ref().map_or(from, |s| s.dir.clone());
    fs::create_dir_all(&out).unwrap();
    let (m, salt) = if reuse { reuse_material() } else { fresh_material() };
    println!("Paket {} ({})", m.build_id, if reuse { "Material übernommen" } else { "neues Material" });

    let mut hashes = Vec::new();
    let mut open_hash: Option<String> = None;
    for s in SOURCES {
        let src = from.join(s.src);
        if !src.exists() {
            println!("  – {} fehlt, übersprungen", s.src);
            continue;
        }
        let t = Instant::now();
        let dst = out.join(s.dst);
        let key = derive_file_key(&m, s.dst).unwrap();
        encrypt(&src, &dst, &key, &m.build_id, s.indexes).unwrap_or_else(|e| panic!("{}: {e}", s.src));
        let lexicon = lexicon_counts(&dst, &key).expect("Lexikontabellen zählen");
        if lexicon.iter().any(|(t, _)| *t == "strong") {
            if let Some(dir) = overlay.as_deref().filter(|d| d.is_dir()) {
                for (file, applied, skipped) in apply_lexicon_overlay(&dst, &key, dir).expect("Lexikon-Overlay") {
                    println!("    Overlay {file}: {applied} übernommen, {skipped} übersprungen");
                }
            } else if let Some(dir) = &overlay {
                println!("    Overlay {} fehlt, übersprungen", dir.display());
            }
            let counts = lexicon_counts(&dst, &key).expect("Lexikontabellen zählen");
            println!("    Lexikon: {}", counts.iter().map(|(t, n)| format!("{t} {n}")).collect::<Vec<_>>().join(", "));
        }
        if s.dst == "bible.szdb" {
            let t = Instant::now();
            let open_dst = out.join(open::FILE);
            build_open(&dst, &key, &open_dst, open_data.as_deref(), &m.build_id).unwrap_or_else(|e| panic!("{}: {e}", open::FILE));
            open_hash = Some(sha256_file(&open_dst));
            println!(
                "  ✓ {} (unencrypted, {:.1} s, {:.1} MB; bible.szdb now {:.1} MB)",
                open::FILE,
                t.elapsed().as_secs_f32(),
                fs::metadata(&open_dst).unwrap().len() as f64 / 1e6,
                fs::metadata(&dst).unwrap().len() as f64 / 1e6
            );
        }
        hashes.push((s.dst.to_string(), sha256_file(&dst)));
        println!("  ✓ {} → {} ({:.1} s)", s.src, s.dst, t.elapsed().as_secs_f32());
    }
    if let Some(h) = open_hash {
        hashes.push((open::FILE.to_string(), h));
    }
    let t = Instant::now();
    let dst = out.join("studio.szdb");
    let key = derive_file_key(&m, "studio.szdb").unwrap();
    build_studio_index(&from, &dst, &key, &m.build_id).expect("studio.szdb");
    hashes.push(("studio.szdb".into(), sha256_file(&dst)));
    println!("  ✓ studio.szdb ({:.1} s)", t.elapsed().as_secs_f32());

    match &website {
        Some(w) => {
            let t = Instant::now();
            let dst = out.join("bibles.szdb");
            let key = derive_file_key(&m, "bibles.szdb").unwrap();
            build_bibles(w, source_texts.as_deref(), &from, &dst, &key, &m.build_id).unwrap_or_else(|e| panic!("bibles.szdb: {e}"));
            hashes.push(("bibles.szdb".into(), sha256_file(&dst)));
            println!("  ✓ bibles.szdb ({:.1} s, {:.1} MB)", t.elapsed().as_secs_f32(), fs::metadata(&dst).unwrap().len() as f64 / 1e6);
        }
        None => println!("  – bibles.szdb übersprungen (--website <checkout> fehlt)"),
    }
    drop(staged); // the plaintext copies are not needed any more

    match &dossiers {
        Some(d) => {
            let t = Instant::now();
            let dst = out.join("dossiers.szdb");
            let key = derive_file_key(&m, "dossiers.szdb").unwrap();
            build_dossiers(d, &dst, &key, &m.build_id).unwrap_or_else(|e| panic!("dossiers.szdb: {e}"));
            hashes.push(("dossiers.szdb".into(), sha256_file(&dst)));
            println!("  ✓ dossiers.szdb ({:.1} s)", t.elapsed().as_secs_f32());
        }
        None => println!("  – dossiers.szdb übersprungen (--dossiers <socinus-bible checkout> fehlt)"),
    }

    write_material(&m, &salt, &hashes);
    let manifest = serde_json::json!({
        "buildId": m.build_id,
        "materialReused": reuse,
        // Build id of the package whose works and paragraphs keep their ids here (null: `--new-ids`).
        "idsFrom": ids_from,
        "files": hashes.iter().map(|(f, h)| serde_json::json!({"file": f, "sha256": h})).collect::<Vec<_>>(),
    });
    fs::write(out.join("manifest.json"), serde_json::to_string_pretty(&manifest).unwrap()).unwrap();
    println!("Material geschrieben: {}", material_path().display());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_library_package_gets_the_section_order_index() {
        let dir = std::env::temp_dir().join(format!("studio-libidx-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("library.db");
        Connection::open(&src)
            .unwrap()
            .execute_batch(
                "CREATE TABLE section (id INTEGER PRIMARY KEY, work_id INTEGER, parent_id INTEGER, ordinal INTEGER, level INTEGER, title TEXT);
                 CREATE INDEX section_tree_idx ON section(work_id, parent_id, ordinal);
                 INSERT INTO section VALUES (1, 7, NULL, 1, 1, 'a'), (2, 7, 1, 2, 2, 'b'), (3, 7, NULL, 3, 1, 'c');",
            )
            .unwrap();
        let lib = SOURCES.iter().find(|s| s.src == "library.db").unwrap();
        let dst = dir.join(lib.dst);
        let key = [5u8; 32];
        encrypt(&src, &dst, &key, "test", lib.indexes).unwrap();
        let c = Connection::open(&dst).unwrap();
        c.execute_batch(&format!("PRAGMA key = \"{}\";", sqlcipher_key_literal(&key))).unwrap();
        let plan: Vec<String> = c
            .prepare("EXPLAIN QUERY PLAN SELECT id FROM section WHERE work_id = 7 AND ordinal < 3 ORDER BY ordinal DESC LIMIT 1")
            .unwrap()
            .query_map([], |r| r.get::<_, String>(3))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        assert!(plan.iter().any(|p| p.contains("section_work_ordinal")), "{plan:?}");
        assert!(!plan.iter().any(|p| p.contains("TEMP B-TREE")), "{plan:?}");
        let prev: i64 = c.query_row("SELECT id FROM section WHERE work_id = 7 AND ordinal < 3 ORDER BY ordinal DESC LIMIT 1", [], |r| r.get(0)).unwrap();
        assert_eq!(prev, 2);
        let stats: i64 = c.query_row("SELECT count(*) FROM sqlite_stat1 WHERE tbl = 'section'", [], |r| r.get(0)).unwrap();
        assert!(stats > 0, "the package carries planner statistics");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn overlay_updates_inserts_and_relaxes_source() {
        let dir = std::env::temp_dir().join(format!("studio-overlay-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let db = dir.join("bible.szdb");
        let key = [9u8; 32];
        {
            let c = Connection::open(&db).unwrap();
            c.execute_batch(&format!("PRAGMA key = \"{}\";", sqlcipher_key_literal(&key))).unwrap();
            c.execute_batch(
                "CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                 CREATE TABLE strong (testament TEXT, number INTEGER, gloss_en TEXT, gloss_de TEXT, def_de TEXT, def_de_source TEXT,
                                      PRIMARY KEY (testament, number));
                 CREATE TABLE strong_pl (testament TEXT NOT NULL, number INTEGER NOT NULL, gloss_pl TEXT, def_pl TEXT,
                                         source TEXT NOT NULL CHECK (source IN ('c5pl')), PRIMARY KEY (testament, number),
                                         CHECK (gloss_pl IS NOT NULL OR def_pl IS NOT NULL)) WITHOUT ROWID;
                 CREATE TABLE src_gloss_pl (testament TEXT NOT NULL, strong INTEGER NOT NULL, gloss_en TEXT NOT NULL,
                                            morph TEXT NOT NULL DEFAULT '', gloss_pl TEXT NOT NULL,
                                            PRIMARY KEY (testament, strong, gloss_en, morph)) WITHOUT ROWID;
                 CREATE TABLE morph_code (scheme TEXT, code TEXT, label_de TEXT, label_en TEXT, PRIMARY KEY (scheme, code));
                 INSERT INTO strong VALUES ('NT', 1, 'Alpha', NULL, NULL, NULL), ('NT', 2, 'Aaron', 'Aaron', 'alt', 'x');
                 INSERT INTO strong_pl VALUES ('NT', 2, 'Aaron', NULL, 'c5pl');
                 INSERT INTO morph_code VALUES ('robinson', 'N-NSM', 'Substantiv', 'Noun');",
            )
            .unwrap();
        }
        fs::write(dir.join("strong.tsv"), "testament\tnumber\tgloss_de\tdef_de\nNT\t1\tAlpha\tErster\\nBuchstabe\nNT\t2\t\tneu\nNT\t99\tX\t\n").unwrap();
        fs::write(dir.join("strong_pl.tsv"), "testament\tnumber\tgloss_pl\nNT\t1\talfa\nNT\t2\tAaron (kapłan)\n").unwrap();
        fs::write(dir.join("src_gloss_pl.tsv"), "testament\tstrong\tgloss_en\tmorph\tgloss_pl\nNT\t1\tAlpha\t\talfa\nNT\t1\tthe\tT-NSM\t\n").unwrap();
        fs::write(dir.join("morph_code.tsv"), "scheme\tcode\tlabel_pl\nrobinson\tN-NSM\trzeczownik\n").unwrap();

        let report = apply_lexicon_overlay(&db, &key, &dir).unwrap();
        let get = |file: &str| report.iter().find(|r| r.0 == file).map(|r| (r.1, r.2)).unwrap();
        assert_eq!(get("strong.tsv"), (2, 1), "unknown Strong numbers are not added");
        assert_eq!(get("strong_pl.tsv"), (2, 0));
        assert_eq!(get("src_gloss_pl.tsv"), (1, 1), "rows without the gloss are skipped");
        assert_eq!(get("morph_code.tsv"), (1, 0));

        let c = Connection::open(&db).unwrap();
        c.execute_batch(&format!("PRAGMA key = \"{}\";", sqlcipher_key_literal(&key))).unwrap();
        let s = |sql: &str| c.query_row(sql, [], |r| r.get::<_, Option<String>>(0)).unwrap();
        assert_eq!(s("SELECT def_de FROM strong WHERE number = 1").as_deref(), Some("Erster\nBuchstabe"));
        assert_eq!(s("SELECT gloss_de FROM strong WHERE number = 2").as_deref(), Some("Aaron"), "empty cell keeps the value");
        assert_eq!(s("SELECT def_de FROM strong WHERE number = 2").as_deref(), Some("neu"));
        assert_eq!(s("SELECT source FROM strong_pl WHERE number = 1").as_deref(), Some(OVERLAY_SOURCE));
        assert_eq!(s("SELECT source FROM strong_pl WHERE number = 2").as_deref(), Some("c5pl"));
        assert_eq!(s("SELECT gloss_pl FROM strong_pl WHERE number = 2").as_deref(), Some("Aaron (kapłan)"));
        assert_eq!(s("SELECT gloss_pl FROM src_gloss_pl WHERE strong = 1 AND morph = ''").as_deref(), Some("alfa"));
        assert_eq!(s("SELECT label_pl FROM morph_code WHERE code = 'N-NSM'").as_deref(), Some("rzeczownik"));
        assert!(s("SELECT value FROM meta WHERE key = 'lexicon_overlay'").unwrap().contains("strong_pl.tsv"));
        drop(c);
        let _ = fs::remove_dir_all(&dir);
    }

    /// The C5-studio export (`tabellen/*.tsv`, own column names, `#` comments) maps onto the package.
    #[test]
    fn export_tables_of_the_lexicon_run() {
        let dir = std::env::temp_dir().join(format!("studio-export-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("tabellen")).unwrap();
        let db = dir.join("bible.szdb");
        let key = [7u8; 32];
        {
            let c = Connection::open(&db).unwrap();
            c.execute_batch(&format!("PRAGMA key = \"{}\";", sqlcipher_key_literal(&key))).unwrap();
            c.execute_batch(
                "CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                 CREATE TABLE strong (testament TEXT, number INTEGER, gloss_en TEXT, gloss_de TEXT, def_de TEXT, def_de_source TEXT,
                                      PRIMARY KEY (testament, number));
                 CREATE TABLE strong_pl (testament TEXT NOT NULL, number INTEGER NOT NULL, gloss_pl TEXT, def_pl TEXT,
                                         source TEXT NOT NULL CHECK (source IN ('c5pl')), PRIMARY KEY (testament, number),
                                         CHECK (gloss_pl IS NOT NULL OR def_pl IS NOT NULL)) WITHOUT ROWID;
                 CREATE TABLE src_gloss_pl (testament TEXT NOT NULL, strong INTEGER NOT NULL, gloss_en TEXT NOT NULL,
                                            morph TEXT NOT NULL DEFAULT '', gloss_pl TEXT NOT NULL,
                                            PRIMARY KEY (testament, strong, gloss_en, morph)) WITHOUT ROWID;
                 INSERT INTO strong VALUES ('NT', 1, 'Alpha', 'Alpha', 'alt', 'strong-mt-opus'), ('NT', 2, 'Aaron', NULL, NULL, NULL),
                                           ('NT', 3, 'Abaddon', NULL, NULL, NULL);",
            )
            .unwrap();
        }
        let comment = "# format: strong-studio/1 lang=de\n";
        fs::write(
            dir.join("tabellen/strong-de.tsv"),
            format!(
                "{comment}testament\tnumber\tgloss\tdef\tgloss_quelle\tdef_quelle\tdef_en_zeilen\n\
                 NT\t1\tAlpha\talt\tbestand\tbestand\t0\n\
                 NT\t2\tAaron\tZeile\\n<i>rest</i>\tgeprueft\tbestand+geprueft+regel\t1\n\
                 NT\t3\tAbaddon\tName\tregel\tregel\t0\n"
            ),
        )
        .unwrap();
        fs::write(
            dir.join("tabellen/strong-pl.tsv"),
            "# c\ntestament\tnumber\tgloss\tdef\tgloss_quelle\tdef_quelle\tdef_en_zeilen\nNT\t2\tAaron\tkapłan\tregel\tgeprueft\t0\n",
        )
        .unwrap();
        fs::write(
            dir.join("tabellen/src-gloss-pl.tsv"),
            "# c\ntestament\tstrong\tgloss_en\tmorph\tgloss\tquelle\nNT\t2\tof Aaron\t\tAarona\tbestand\nNT\t3588\tthe\t\t\tregel-artikel\n",
        )
        .unwrap();

        let report = apply_lexicon_overlay(&db, &key, &dir).unwrap();
        let get = |file: &str| report.iter().find(|r| r.0 == file).map(|r| (r.1, r.2)).unwrap();
        assert_eq!(get("strong-de.tsv"), (3, 0));
        assert_eq!(get("strong-pl.tsv"), (1, 0));
        assert_eq!(get("src-gloss-pl.tsv"), (2, 0), "the deliberately empty article gloss is kept");

        let c = Connection::open(&db).unwrap();
        c.execute_batch(&format!("PRAGMA key = \"{}\";", sqlcipher_key_literal(&key))).unwrap();
        let s = |sql: &str| c.query_row(sql, [], |r| r.get::<_, Option<String>>(0)).unwrap();
        assert_eq!(s("SELECT def_de_source FROM strong WHERE number = 1").as_deref(), Some("strong-mt-opus"), "unchanged text keeps its source");
        assert_eq!(s("SELECT def_de FROM strong WHERE number = 2").as_deref(), Some("Zeile\n<i>rest</i>"));
        assert_eq!(s("SELECT def_de_source FROM strong WHERE number = 2").as_deref(), Some(DE_RUN_SOURCE));
        assert_eq!(s("SELECT def_de_source FROM strong WHERE number = 3").as_deref(), Some(DE_RULE_SOURCE));
        assert_eq!(s("SELECT def_pl FROM strong_pl WHERE number = 2").as_deref(), Some("kapłan"));
        assert_eq!(s("SELECT source FROM strong_pl WHERE number = 2").as_deref(), Some(OVERLAY_SOURCE));
        assert_eq!(s("SELECT gloss_pl FROM src_gloss_pl WHERE strong = 2").as_deref(), Some("Aarona"));
        assert_eq!(s("SELECT gloss_pl FROM src_gloss_pl WHERE strong = 3588").as_deref(), Some(""));
        drop(c);
        let _ = fs::remove_dir_all(&dir);
    }
}
