//! Paketbauer: liest die Klartext-Datenbanken der Socinus-Pipeline, baut Studio-Indizes,
//! verschlüsselt alles mit frischem Material und schreibt das Material für den Programmbau.
//!
//! Aufruf: `npm run pack -- --from <pipeline/out> [--out content] [--reuse] [--website <checkout>]`
//!
//! - `--website` (or `SOZZINI_WEBSITE`): checkout of the website repository (mapodev/sozinianismus); its Bible
//!   reader data becomes `bibles.szdb` (further public-domain editions, `content::editions`). Without it the
//!   optional package is skipped.
//! - ohne `--reuse` entsteht neues Material (neuer Schlüssel je Paketbau, Pflicht für Releases);
//! - `--reuse` übernimmt das vorhandene `material.generated.rs` (Entwicklungsläufe).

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

/// Builds `bibles.szdb` from the website's Bible reader data (see `studio_lib::content::editions`).
fn build_bibles(website: &Path, from: &Path, dst: &Path, key: &[u8; 32], build_id: &str) -> Result<(), String> {
    use studio_lib::content::editions::{build, WebsiteSource};
    let _ = fs::remove_file(dst);
    let conn = Connection::open(dst).map_err(|e| e.to_string())?;
    conn.execute_batch(&format!("PRAGMA key = \"{}\";", sqlcipher_key_literal(key))).map_err(|e| e.to_string())?;
    conn.execute_batch(
        "PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; BEGIN;
         CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
    )
    .map_err(|e| e.to_string())?;
    let source = WebsiteSource { root: website.to_path_buf() };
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

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let mut from: Option<PathBuf> = None;
    let mut out = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../content");
    let mut reuse = false;
    let mut website: Option<PathBuf> = std::env::var("SOZZINI_WEBSITE").ok().map(PathBuf::from);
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
            "--website" => {
                website = Some(PathBuf::from(&args[i + 1]));
                i += 1;
            }
            other => panic!("unbekannter Schalter {other}"),
        }
        i += 1;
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
            build_bibles(w, &from, &dst, &key, &m.build_id).unwrap_or_else(|e| panic!("bibles.szdb: {e}"));
            hashes.push(("bibles.szdb".into(), sha256_file(&dst)));
            println!("  ✓ bibles.szdb ({:.1} s, {:.1} MB)", t.elapsed().as_secs_f32(), fs::metadata(&dst).unwrap().len() as f64 / 1e6);
        }
        None => println!("  – bibles.szdb übersprungen (--website <checkout> fehlt)"),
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
