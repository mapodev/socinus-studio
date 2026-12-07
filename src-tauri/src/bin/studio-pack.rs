//! Paketbauer: liest die Klartext-Datenbanken der Socinus-Pipeline, baut Studio-Indizes,
//! verschlüsselt alles mit frischem Material und schreibt das Material für den Programmbau.
//!
//! Aufruf: `npm run pack -- --from <pipeline/out> [--out content] [--reuse] [--website <checkout>]`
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
//! - ohne `--reuse` entsteht neues Material (neuer Schlüssel je Paketbau, Pflicht für Releases);
//! - `--reuse` übernimmt das vorhandene `material.generated.rs` (Entwicklungsläufe);
//! - `--lexicon-overlay <dir>` spielt `<table>.tsv`-Dateien (DE/PL-Glossen, Definitionen,
//!   Morphologie-Labels) in das Paket mit der Tabelle `strong` ein (`apply_lexicon_overlay`);
//!   fehlt das Verzeichnis, wird es übersprungen.

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Instant;

use rand::rngs::OsRng;
use rand::seq::SliceRandom;
use rand::RngCore;
use rusqlite::Connection;
use sha2::{Digest, Sha256};

use studio_lib::keys::{derive_file_key, share_mask, sqlcipher_key_literal, xor32, Material};

struct Source {
    /// Datei in `--from`.
    src: &'static str,
    /// Zieldatei im Paket.
    dst: &'static str,
}

const SOURCES: &[Source] = &[
    Source { src: "bible.db", dst: "bible.szdb" },
    Source { src: "library.db", dst: "library.szdb" },
    Source { src: "lxx_grc.db", dst: "lxx_grc.szdb" },
    Source { src: "lxx_en.db", dst: "lxx_en.szdb" },
    Source { src: "semantic.db", dst: "semantic.szdb" },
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
    let text = fs::read_to_string(material_path()).expect("--reuse: material.generated.rs fehlt");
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
fn encrypt(src: &Path, dst: &Path, key: &[u8; 32], build_id: &str) -> rusqlite::Result<()> {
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
    // Volltext über alle Werkabsätze und Fußnoten.
    conn.execute_batch(
        "CREATE VIRTUAL TABLE work_fts USING fts5(
            text, work_id UNINDEXED, section_id UNINDEXED, block_id UNINDEXED, kind UNINDEXED,
            tokenize = 'unicode61 remove_diacritics 2');
         INSERT INTO work_fts (text, work_id, section_id, block_id, kind)
           SELECT json_extract(b.json, '$.text'), s.work_id, b.section_id, b.id, 'block'
             FROM lib.block b JOIN lib.section s ON s.id = b.section_id
            WHERE json_extract(b.json, '$.text') IS NOT NULL AND b.type <> 'hr';
         INSERT INTO work_fts (text, work_id, section_id, block_id, kind)
           SELECT json_extract(f.json, '$.text'), s.work_id, b.section_id, b.id, 'footnote'
             FROM lib.footnote f JOIN lib.block b ON b.id = f.block_id JOIN lib.section s ON s.id = b.section_id
            WHERE json_extract(f.json, '$.text') IS NOT NULL;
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

/// Source tag of overlay rows in `strong_pl` without their own `source` column.
const OVERLAY_SOURCE: &str = "overlay";

/// TSV cell: `\n`, `\t`, `\\` escaped; empty means "keep the packaged value".
fn tsv_cell(raw: &str) -> Option<String> {
    if raw.is_empty() {
        return None;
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
        let path = dir.join(format!("{}.tsv", t.name));
        if !path.exists() {
            continue;
        }
        let text = fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
        let mut lines = text.lines().filter(|l| !l.trim().is_empty());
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
        report.push((format!("{}.tsv", t.name), applied, skipped));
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

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let mut from: Option<PathBuf> = None;
    let mut overlay: Option<PathBuf> = None;
    let mut out = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../content");
    let mut reuse = false;
    let mut website: Option<PathBuf> = std::env::var("SOZZINI_WEBSITE").ok().map(PathBuf::from);
    let mut source_texts: Option<PathBuf> = std::env::var("SOZZINI_SOURCE_TEXTS").ok().map(PathBuf::from);
    let mut dossiers: Option<PathBuf> = std::env::var("SOZZINI_DOSSIERS").ok().map(PathBuf::from);
    let mut only: Option<String> = None;
    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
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
            "--only" => {
                only = Some(args[i + 1].clone());
                i += 1;
            }
            other => panic!("unbekannter Schalter {other}"),
        }
        i += 1;
    }
    if let Some(what) = only {
        assert_eq!(what, "dossiers", "--only supports: dossiers");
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
    fs::create_dir_all(&out).unwrap();
    let (m, salt) = if reuse { reuse_material() } else { fresh_material() };
    println!("Paket {} ({})", m.build_id, if reuse { "Material übernommen" } else { "neues Material" });

    let mut hashes = Vec::new();
    for s in SOURCES {
        let src = from.join(s.src);
        if !src.exists() {
            println!("  – {} fehlt, übersprungen", s.src);
            continue;
        }
        let t = Instant::now();
        let dst = out.join(s.dst);
        let key = derive_file_key(&m, s.dst).unwrap();
        encrypt(&src, &dst, &key, &m.build_id).unwrap_or_else(|e| panic!("{}: {e}", s.src));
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
        hashes.push((s.dst.to_string(), sha256_file(&dst)));
        println!("  ✓ {} → {} ({:.1} s)", s.src, s.dst, t.elapsed().as_secs_f32());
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
        "files": hashes.iter().map(|(f, h)| serde_json::json!({"file": f, "sha256": h})).collect::<Vec<_>>(),
    });
    fs::write(out.join("manifest.json"), serde_json::to_string_pretty(&manifest).unwrap()).unwrap();
    println!("Material geschrieben: {}", material_path().display());
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
