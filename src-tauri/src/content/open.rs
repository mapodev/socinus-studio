//! The open data package `open.sqlite` (ADR 0006): CC BY, CC BY-SA, CC0 and public-domain data in a
//! plain, unencrypted SQLite file with a `license` table, so the licences of these datasets are
//! honoured (no technical protection measure on the licensed material).
//!
//! Contents: the STEPBible source words (`src_word`, TAGNT/TAHOT), the TSK cross references
//! (`xref`), the open columns of the Strong lexicon (`strong`: lemma, transliteration,
//! pronunciation, English gloss and the TBESG/TBESH definition) and of the morphology codes
//! (`morph_code.label_en`), plus the full lexica Abbott-Smith, LSJ, BDB and the abridged OSHB BDB
//! (`lex_entry`, `lex_strong`, `lex_fts`), since 0.4.0 the study datasets — atlas, harmonies,
//! Nave, OT quotations (`open_study`) — and the pre-Nicene citation index of the interpretation
//! timeline (`father_cite`, Ante-Nicene Fathers). Own work (DE/PL glosses and definitions, alignments,
//! statistics, indices) stays encrypted in `bible.szdb`/`studio.szdb`: the split tables keep their
//! own columns as `<table>_own`.
//!
//! At runtime every connection of the Bible pool attaches the package as schema `open` and gets
//! temporary views that join the split tables back together, so all readers keep their SQL
//! (`attach`). The package builder moves the tables (`split_bible`) and adds the lexica
//! (`import_lexica`, `finish`).

use std::fs;
use std::io::{BufRead, BufReader};
use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use super::{ContentError, Result};

/// File name in the content directory.
pub const FILE: &str = "open.sqlite";
/// Schema name of the attached package.
pub const SCHEMA: &str = "open";
pub const FORMAT_VERSION: &str = "1";
/// Key in `meta` of `bible.szdb` holding the package's SHA-256 (set by the package builder).
pub const META_SHA256: &str = "open_sha256";



/// Tables moved whole from `bible.szdb` into the package (with their indices).
pub const MOVED: [&str; 2] = ["src_word", "xref"];

/// A table split by columns: `open` columns (plus the keys) go into the package, the rest stays in
/// `bible.szdb` as `<name>_own`; a temporary view `<name>` joins both at runtime.
pub struct Split {
    pub name: &'static str,
    pub keys: &'static [&'static str],
    pub open: &'static [&'static str],
}

pub const SPLIT: [Split; 2] = [
    Split { name: "strong", keys: &["testament", "number"], open: &["lemma", "translit", "pronunciation", "gloss_en", "def_en"] },
    Split { name: "morph_code", keys: &["scheme", "code"], open: &["label_en"] },
];

/// A dataset of the package with its licence (rows of the `license` table).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Dataset {
    pub dataset: String,
    pub title: String,
    /// Tables (or `lex_entry` dataset) holding the data.
    pub tables: String,
    pub source: String,
    pub license: String,
    pub license_url: String,
    pub attribution: String,
    pub changes: String,
}

struct DatasetDef {
    id: &'static str,
    title: &'static str,
    tables: &'static str,
    source: &'static str,
    license: &'static str,
    license_url: &'static str,
    attribution: &'static str,
    changes: &'static str,
}

const CC_BY: &str = "https://creativecommons.org/licenses/by/4.0/";

const DATASETS: &[DatasetDef] = &[
    DatasetDef {
        id: "step-tagnt-tahot",
        title: "STEPBible TAGNT and TAHOT (source words, morphology codes)",
        tables: "src_word, morph_code (label_en)",
        source: "https://github.com/STEPBible/STEPBible-Data",
        license: "CC BY 4.0",
        license_url: CC_BY,
        attribution: "Translators Amalgamated Greek NT (TAGNT) and Translators Amalgamated Hebrew OT (TAHOT) by STEPBible.org, based on work at Tyndale House Cambridge, CC BY 4.0.",
        changes: "Only the words of the Nestle-Aland and Textus Receptus texts; witness codes summarised into classes; verse numbers mapped to the KJV canon; English morphology labels corrected in places (Socinus Studio lexicon review).",
    },
    DatasetDef {
        id: "step-tbesg-tbesh",
        title: "STEPBible brief lexicons TBESG and TBESH",
        tables: "strong (gloss_en, def_en)",
        source: "https://github.com/STEPBible/STEPBible-Data",
        license: "CC BY 4.0",
        license_url: CC_BY,
        attribution: "Translators Brief lexicon of Extended Strongs for Greek (TBESG) and Hebrew (TBESH) by STEPBible.org, based on work at Tyndale House Cambridge, CC BY 4.0.",
        changes: "Keyed by Strong number without the STEP letter suffix; HTML reduced to b, i, p, br.",
    },
    DatasetDef {
        id: "openscriptures-strongs",
        title: "Strong's Greek and Hebrew dictionaries (Open Scriptures)",
        tables: "strong (lemma, translit, pronunciation)",
        source: "https://github.com/openscriptures/strongs",
        license: "Public domain",
        license_url: "",
        attribution: "James Strong, Exhaustive Concordance dictionaries (1890), XML edition by Open Scriptures.",
        changes: "Lemma, transliteration and pronunciation only.",
    },
    DatasetDef {
        id: "tsk-crossreferences",
        title: "Treasury of Scripture Knowledge (cross references)",
        tables: "xref",
        source: "https://www.crossreferences.org/",
        license: "CC BY 4.0",
        license_url: CC_BY,
        attribution: "Cross references: Treasury of Scripture Knowledge, edited by CrossReferences.org, CC BY 4.0.",
        changes: "Anchor words assigned to KJV word positions; ranges stored as canon IDs.",
    },
    DatasetDef {
        id: "abbott-smith",
        title: "G. Abbott-Smith, A Manual Greek Lexicon of the New Testament (1922)",
        tables: "lex_entry (abbott-smith)",
        source: "https://github.com/translatable-exegetical-tools/Abbott-Smith (commit 8c00cb24)",
        license: "Public domain",
        license_url: "",
        attribution: "G. Abbott-Smith, A Manual Greek Lexicon of the New Testament (1922); TEI edition by translatable-exegetical-tools, public domain.",
        changes: "TEI converted to a small HTML subset (b, i, div, span, a data-osis).",
    },
    DatasetDef {
        id: "lsj",
        title: "Liddell–Scott–Jones, A Greek-English Lexicon (TFLSJ)",
        tables: "lex_entry (lsj)",
        source: "https://github.com/STEPBible/STEPBible-Data (commit 5de0a47f, Lexicons/TFLSJ); https://github.com/PerseusDL/lexica",
        license: "CC BY-SA 4.0",
        license_url: "https://creativecommons.org/licenses/by-sa/4.0/",
        attribution: "Liddell–Scott–Jones Greek-English Lexicon, digital text by the Perseus Digital Library (http://www.perseus.tufts.edu/, github.com/PerseusDL/lexica), CC BY-SA 4.0; formatted and linked to extended Strong's numbers by STEPBible.org based on work at Tyndale House Cambridge (TFLSJ, STEPBible.github.io/STEPBible-Data), CC BY 4.0.",
        changes: "HTML reduced; reference tooltips kept as titles (shown inline); entries keyed by Strong number without the letter suffix.",
    },
    DatasetDef {
        id: "bdb",
        title: "Brown–Driver–Briggs, Hebrew and English Lexicon (BibleAquifer edition)",
        tables: "lex_entry (bdb)",
        source: "https://github.com/BibleAquifer/BDBHebrewLexicon (commit 977f7445), https://github.com/BibleAquifer/BDBAramaicLexicon (commit ac639121)",
        license: "CC0 1.0 (text public domain)",
        license_url: "https://creativecommons.org/publicdomain/zero/1.0/",
        attribution: "Brown, Driver, Briggs, A Hebrew and English Lexicon of the Old Testament (1906); BibleAquifer edition, CC0.",
        changes: "One record per root article; style and script elements removed.",
    },
    DatasetDef {
        id: "bdb-oshb",
        title: "Abridged BDB with Strong index (Open Scriptures HebrewLexicon)",
        tables: "lex_entry (bdb-oshb)",
        source: "https://github.com/openscriptures/HebrewLexicon (commit 21c9add1)",
        license: "CC BY 4.0 (markup; text public domain)",
        license_url: CC_BY,
        attribution: "Open Scriptures Hebrew Bible Project, HebrewLexicon (github.com/openscriptures/HebrewLexicon), CC BY 4.0.",
        changes: "XML converted to a small HTML subset; shown only for Strong numbers the full BDB does not mark.",
    },
    DatasetDef {
        id: FATHERS_DATASET,
        title: "Ante-Nicene Fathers: citations of christological key verses",
        tables: "father_cite",
        source: "https://github.com/gregorycrane/nicenefathers (commit 4eb88bc1); dates of authors and works: English Wikipedia, revision per row (date_source)",
        license: "CC BY-SA 4.0 (TEI encoding; translation of 1885–96 public domain)",
        license_url: "https://creativecommons.org/licenses/by-sa/4.0/",
        attribution: "The Ante-Nicene Fathers, ed. A. Roberts, J. Donaldson and A. C. Coxe (1885–96, public domain); TEI edition by the University of Leipzig and Digital Divide Data (G. Crane, M. Munson), CC BY-SA 4.0.",
        changes: "Only citations of selected verses: the father’s words before each footnote marker of the 19th-century editors (at most 280 characters), the footnote, author and work; post-Nicene, spurious and doubtful works left out; every citation compared with the KJV wording and labelled quote, partial or allusion (scripts/open-data/fathers.py).",
    },
    DatasetDef {
        id: "openbible-places",
        title: "OpenBible.info Bible Geocoding Data (biblical places)",
        tables: "geo_place, geo_place_verse",
        source: "https://github.com/openbibleinfo/Bible-Geocoding-Data (commit 7eb18a5e)",
        license: "CC BY 4.0",
        license_url: CC_BY,
        attribution: "Bible place data: OpenBible.info Bible Geocoding Data (github.com/openbibleinfo/Bible-Geocoding-Data), CC BY 4.0.",
        changes: "Best identification only; no OpenStreetMap geometry (points derived from OpenStreetMap are left without a coordinate); no images.",
    },
    DatasetDef {
        id: "natural-earth",
        title: "Natural Earth (land, coastline, lakes, rivers)",
        tables: "geo_basemap",
        source: "https://github.com/nvkelso/natural-earth-vector (commit ca96624a)",
        license: "Public domain",
        license_url: "https://www.naturalearthdata.com/about/terms-of-use/",
        attribution: "Made with Natural Earth. Free vector and raster map data @ naturalearthdata.com.",
        changes: "1:50m land and coastline, 1:10m lakes and rivers, clipped to 11° W–63° E, 20–60° N, rounded to 0.01°, stored as SVG path data.",
    },
    DatasetDef {
        id: "socinian-places",
        title: "Socinian places (Socinus Studio)",
        tables: "geo_socinian",
        source: "scripts/open-data/handdata/socinian-places.tsv; coordinates https://www.wikidata.org (P625)",
        license: "CC BY 4.0 (notes); coordinates CC0 (Wikidata)",
        license_url: CC_BY,
        attribution: "Socinian places: notes by Socinus Studio (sources: Wikipedia articles named per place), coordinates from Wikidata (CC0).",
        changes: "Own sentences in German, English and Polish; coordinates rounded to 5 decimals.",
    },
    DatasetDef {
        id: "nave",
        title: "Orville J. Nave, Nave's Topical Bible (1896/1903)",
        tables: "nave_topic, nave_ref",
        source: "https://crosswire.org/ftpmirror/pub/sword/packages/rawzip/Nave.zip (SWORD module 3.0, text from CCEL)",
        license: "Public domain",
        license_url: "",
        attribution: "Orville J. Nave, Nave's Topical Bible (1896/1903), public domain; SWORD module by CrossWire Bible Society.",
        changes: "Topics, cross-topics and references read from the module; ranges stored as canon IDs; the editor's wording kept.",
    },
    DatasetDef {
        id: "robertson-harmony",
        title: "A. T. Robertson, A Harmony of the Gospels (1922)",
        tables: "harmony_section, harmony_ref (robertson-harmony)",
        source: "https://www.gutenberg.org/ebooks/36264",
        license: "Public domain",
        license_url: "",
        attribution: "A. T. Robertson, A Harmony of the Gospels for Students of the Life of Christ (1922), via Project Gutenberg #36264.",
        changes: "Section table taken from the analytical outline (185 sections) and checked against the book's own passage table.",
    },
    DatasetDef {
        id: "crockett-harmony",
        title: "W. D. Crockett, A Harmony of the Books of Samuel, Kings, and Chronicles (1897)",
        tables: "harmony_section, harmony_ref (crockett-harmony)",
        source: "https://archive.org/details/harmonyofbooksof0000will",
        license: "Public domain",
        license_url: "",
        attribution: "W. D. Crockett, A Harmony of the Books of Samuel, Kings, and Chronicles (1897), transcribed from the page images.",
        changes: "Outline and appendix transcribed by hand; half-verse letters dropped; one printing error corrected (Isa 39:1-8).",
    },
    DatasetDef {
        id: "ot-quotations",
        title: "OT quotations in the NT (H. B. Swete 1900, C. H. Toy 1884)",
        tables: "ot_quote",
        source: "https://archive.org/details/introductiontool00swet; https://archive.org/details/quotationsinnewt00toycuoft",
        license: "Public domain",
        license_url: "",
        attribution: "H. B. Swete, An Introduction to the Old Testament in Greek (1900), table pp. 382–386; C. H. Toy, Quotations in the New Testament (1884).",
        changes: "Swete's table transcribed by hand and converted to English versification (Masoretic and LXX numbers kept where they differ); 59 rows only in Toy, from the OCR headings.",
    },
];

/// Dataset id of the pre-Nicene citation index (`father_cite`).
pub const FATHERS_DATASET: &str = "anf-citations";
/// The citation index in `--open-data <dir>`, as written by `scripts/open-data/fathers.py`.
pub const FATHERS_FILE: &str = "fathers/ante-nicene.jsonl";
/// Labels of the automatic wording check.
pub const FATHER_MATCHES: [&str; 3] = ["quote", "partial", "allusion"];

/// Lexica in `lex_entry`: dataset id and the normalised file in `--open-data <dir>/lexika/`.
pub const LEXICA: [(&str, &str); 4] = [("abbott-smith", "abbott-smith.jsonl"), ("lsj", "lsj.jsonl"), ("bdb", "bdb.jsonl"), ("bdb-oshb", "bdb-oshb.jsonl")];

/// The datasets as compiled into the program (About without the package).
pub fn builtin_datasets() -> Vec<Dataset> {
    DATASETS
        .iter()
        .map(|d| Dataset {
            dataset: d.id.into(),
            title: d.title.into(),
            tables: d.tables.into(),
            source: d.source.into(),
            license: d.license.into(),
            license_url: d.license_url.into(),
            attribution: d.attribution.into(),
            changes: d.changes.into(),
        })
        .collect()
}

fn has_table(c: &Connection, schema: &str, name: &str) -> rusqlite::Result<bool> {
    c.query_row(&format!("SELECT count(*) FROM {schema}.sqlite_master WHERE type = 'table' AND name = ?1"), [name], |r| r.get::<_, i64>(0))
        .map(|n| n > 0)
}

fn columns(c: &Connection, schema: &str, table: &str) -> rusqlite::Result<Vec<(String, String)>> {
    let mut stmt = c.prepare("SELECT name, type FROM pragma_table_info(?1, ?2) ORDER BY cid")?;
    let rows = stmt.query_map([table, schema], |r| Ok((r.get(0)?, r.get(1)?)))?;
    rows.collect()
}

fn ident(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

// ---------------------------------------------------------------------------------------------
// Package builder

/// Rows moved per table (printed by the package builder).
pub type SplitReport = Vec<(String, i64)>;

/// Moves the open tables and columns of a `bible.szdb` (opened read-write on `bible`, key set)
/// into a new plain package at `open_path`. Afterwards `bible` holds only its own work; run
/// `VACUUM` on it to drop the freed pages.
pub fn split_bible(bible: &Connection, open_path: &Path) -> rusqlite::Result<SplitReport> {
    let _ = fs::remove_file(open_path);
    // Create the package as a valid plain database first: attached files inherit the open flags of
    // `bible` (maybe without CREATE), and an empty file attached to a keyed connection was written
    // without its header page by SQLCipher in a real package build.
    Connection::open(open_path)?.execute_batch("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);")?;
    // Empty KEY: the package stays plain text (otherwise SQLCipher reuses the main file's key).
    bible.execute(&format!("ATTACH DATABASE ?1 AS {SCHEMA} KEY ''"), [open_path.to_string_lossy()])?;
    // `bsb_shift` (own work, stays) references `src_word`: dropping the moved table must not cascade.
    let fk: i64 = bible.query_row("PRAGMA foreign_keys", [], |r| r.get(0))?;
    bible.execute_batch("PRAGMA foreign_keys = OFF;")?;
    let result = (|| {
        let mut report = Vec::new();
        bible.execute_batch(&format!("PRAGMA {SCHEMA}.synchronous = OFF; BEGIN;"))?;
        for t in MOVED {
            if !has_table(bible, "main", t)? {
                continue;
            }
            let sql: String = bible.query_row("SELECT sql FROM main.sqlite_master WHERE type = 'table' AND name = ?1", [t], |r| r.get(0))?;
            let create = sql.replacen(&format!("CREATE TABLE {t}"), &format!("CREATE TABLE {SCHEMA}.{t}"), 1);
            assert_ne!(create, sql, "{t}: unexpected CREATE TABLE statement");
            bible.execute_batch(&create)?;
            let n = bible.execute(&format!("INSERT INTO {SCHEMA}.{t} SELECT * FROM main.{t}"), [])?;
            let indices: Vec<(String, String)> = {
                let mut stmt = bible.prepare("SELECT name, sql FROM main.sqlite_master WHERE type = 'index' AND tbl_name = ?1 AND sql IS NOT NULL")?;
                let rows = stmt.query_map([t], |r| Ok((r.get(0)?, r.get(1)?)))?;
                rows.collect::<rusqlite::Result<_>>()?
            };
            for (name, sql) in indices {
                bible.execute_batch(&sql.replacen(&format!("INDEX {name}"), &format!("INDEX {SCHEMA}.{name}"), 1))?;
            }
            bible.execute_batch(&format!("DROP TABLE main.{t};"))?;
            report.push((t.to_string(), n as i64));
        }
        for s in &SPLIT {
            if !has_table(bible, "main", s.name)? {
                continue;
            }
            let cols = columns(bible, "main", s.name)?;
            let picked: Vec<&(String, String)> = s.keys.iter().chain(s.open).filter_map(|k| cols.iter().find(|(n, _)| n == k)).collect();
            assert!(s.keys.iter().all(|k| picked.iter().any(|(n, _)| n == k)), "{}: key columns missing", s.name);
            let defs: Vec<String> = picked
                .iter()
                .map(|(n, ty)| format!("{} {}{}", ident(n), if ty.is_empty() { "TEXT" } else { ty }, if s.keys.contains(&n.as_str()) { " NOT NULL" } else { "" }))
                .collect();
            let names: Vec<String> = picked.iter().map(|(n, _)| ident(n)).collect();
            let keys: Vec<String> = s.keys.iter().map(|k| ident(k)).collect();
            bible.execute_batch(&format!(
                "CREATE TABLE {SCHEMA}.{} ({}, PRIMARY KEY ({})) WITHOUT ROWID;",
                s.name,
                defs.join(", "),
                keys.join(", ")
            ))?;
            let n = bible.execute(&format!("INSERT INTO {SCHEMA}.{0} ({1}) SELECT {1} FROM main.{0}", s.name, names.join(", ")), [])?;
            bible.execute_batch(&format!("ALTER TABLE main.{0} RENAME TO {0}_own;", s.name))?;
            for (col, _) in picked.iter().filter(|(n, _)| !s.keys.contains(&n.as_str())) {
                bible.execute_batch(&format!("ALTER TABLE main.{}_own DROP COLUMN {};", s.name, ident(col)))?;
            }
            report.push((s.name.to_string(), n as i64));
        }
        bible.execute_batch("COMMIT;")?;
        Ok(report)
    })();
    if result.is_err() {
        let _ = bible.execute_batch("ROLLBACK;");
    }
    bible.execute_batch(&format!("DETACH DATABASE {SCHEMA};"))?;
    if fk != 0 {
        bible.execute_batch("PRAGMA foreign_keys = ON;")?;
    }
    result
}

/// Creates the lexicon tables (empty) in the plain package.
pub fn create_lexica(open: &Connection) -> rusqlite::Result<()> {
    open.execute_batch(
        "CREATE TABLE IF NOT EXISTS lex_entry (
            id         INTEGER PRIMARY KEY,
            dataset    TEXT NOT NULL,
            source_key TEXT,
            headword   TEXT NOT NULL,
            translit   TEXT,
            lang       TEXT,
            html       TEXT NOT NULL
         );
         CREATE INDEX IF NOT EXISTS lex_entry_dataset_idx ON lex_entry (dataset, headword);
         CREATE TABLE IF NOT EXISTS lex_strong (
            testament TEXT NOT NULL CHECK (testament IN ('OT', 'NT')),
            number    INTEGER NOT NULL,
            dataset   TEXT NOT NULL,
            entry_id  INTEGER NOT NULL,
            PRIMARY KEY (testament, number, dataset, entry_id)
         ) WITHOUT ROWID;
         CREATE VIRTUAL TABLE IF NOT EXISTS lex_fts USING fts5(headword, text, content = '', tokenize = 'unicode61 remove_diacritics 2');",
    )
}

/// `G26` / `H430` / `G0001` / `H8674a` → (testament, number).
pub fn parse_strong(s: &str) -> Option<(&'static str, i64)> {
    let s = s.trim();
    let testament = match s.as_bytes().first()? {
        b'G' | b'g' => "NT",
        b'H' | b'h' => "OT",
        _ => return None,
    };
    let digits: String = s[1..].chars().take_while(char::is_ascii_digit).collect();
    let n: i64 = digits.parse().ok()?;
    (n > 0).then_some((testament, n))
}

/// Text for the search index and queries: without accents, breathings and Hebrew points
/// (decomposed, combining marks dropped), so `αγαπαω` finds `ἀγαπάω` and `אלהים` finds `אֱלֹהִים`.
pub fn search_text(s: &str) -> String {
    use unicode_normalization::UnicodeNormalization;
    s.nfd().filter(|c| !matches!(*c as u32, 0x0300..=0x036F | 0x0591..=0x05C7)).nfc().collect()
}

/// Plain text of an entry's HTML (for the index).
fn plain_of(html: &str) -> String {
    let (blocks, _) = crate::modules::rich::html_to_rich(html, &|_| None);
    crate::modules::rich::plain_for_index(&blocks)
}

/// Reads the normalised lexica (`<dir>/lexika/<file>` or `<dir>/<file>`, JSONL as written by
/// `scripts/open-data/build.py`) into the package. Returns (dataset, entries) per file found.
pub fn import_lexica(open: &Connection, dir: &Path) -> std::result::Result<Vec<(String, usize)>, String> {
    create_lexica(open).map_err(|e| e.to_string())?;
    let mut report = Vec::new();
    // Strong numbers the full BDB marks: the abridged OSHB entries only fill the gaps.
    let mut bdb_covered = std::collections::HashSet::new();
    open.execute_batch("BEGIN").map_err(|e| e.to_string())?;
    for (dataset, file) in LEXICA {
        let Some(path) = [dir.join("lexika").join(file), dir.join(file)].into_iter().find(|p| p.exists()) else { continue };
        let reader = BufReader::new(fs::File::open(&path).map_err(|e| format!("{}: {e}", path.display()))?);
        let mut n = 0usize;
        for (i, line) in reader.lines().enumerate() {
            let line = line.map_err(|e| format!("{}: {e}", path.display()))?;
            if line.trim().is_empty() {
                continue;
            }
            let v: serde_json::Value = serde_json::from_str(&line).map_err(|e| format!("{}:{}: {e}", path.display(), i + 1))?;
            let text = |k: &str| v.get(k).and_then(|x| x.as_str()).map(str::to_string).filter(|s| !s.trim().is_empty());
            let html = text("html").unwrap_or_default();
            if html.is_empty() {
                continue;
            }
            let strongs: Vec<(&str, i64)> = v
                .get("strong")
                .and_then(|x| x.as_array())
                .map(|a| a.iter().filter_map(|s| s.as_str().and_then(parse_strong)).collect())
                .unwrap_or_default();
            let strongs: Vec<(&str, i64)> = {
                let mut s = strongs;
                s.sort();
                s.dedup();
                s
            };
            if dataset == "bdb-oshb" && strongs.iter().all(|k| bdb_covered.contains(k)) {
                continue;
            }
            let headword = text("headword").or_else(|| text("lemma")).unwrap_or_default();
            let source_key = text("bdb").or_else(|| text("estrong")).or_else(|| text("dstrong"));
            let lang = text("lang").unwrap_or_else(|| if dataset == "bdb-oshb" { "heb".into() } else { "grc".into() });
            open.execute(
                "INSERT INTO lex_entry (dataset, source_key, headword, translit, lang, html) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![dataset, source_key, headword, text("translit"), lang, html],
            )
            .map_err(|e| e.to_string())?;
            let id = open.last_insert_rowid();
            for (t, num) in &strongs {
                open.execute("INSERT OR IGNORE INTO lex_strong (testament, number, dataset, entry_id) VALUES (?1, ?2, ?3, ?4)", params![t, num, dataset, id])
                    .map_err(|e| e.to_string())?;
                if dataset == "bdb" {
                    bdb_covered.insert((*t, *num));
                }
            }
            // The abridged OSHB entries are a fallback only, not searched twice.
            if dataset != "bdb-oshb" {
                open.execute(
                    "INSERT INTO lex_fts (rowid, headword, text) VALUES (?1, ?2, ?3)",
                    params![id, search_text(&headword), search_text(&plain_of(&html))],
                )
                .map_err(|e| e.to_string())?;
            }
            n += 1;
        }
        report.push((dataset.to_string(), n));
    }
    open.execute_batch("INSERT INTO lex_fts (lex_fts) VALUES ('optimize'); COMMIT;").map_err(|e| e.to_string())?;
    Ok(report)
}

/// Creates the pre-Nicene citation index (empty) in the plain package.
pub fn create_fathers(open: &Connection) -> rusqlite::Result<()> {
    open.execute_batch(
        "CREATE TABLE IF NOT EXISTS father_cite (
            id           INTEGER PRIMARY KEY,
            canon_id     INTEGER NOT NULL,
            osis         TEXT NOT NULL,
            author       TEXT NOT NULL,
            author_dates TEXT NOT NULL,
            year         INTEGER NOT NULL,
            work         TEXT NOT NULL,
            locus        TEXT NOT NULL,
            quote        TEXT NOT NULL,
            footnote     TEXT NOT NULL,
            match        TEXT NOT NULL CHECK (match IN ('quote', 'partial', 'allusion')),
            score        REAL NOT NULL,
            work_note    TEXT NOT NULL,
            volume       INTEGER NOT NULL,
            source       TEXT NOT NULL,
            date_source  TEXT NOT NULL
         );
         CREATE INDEX IF NOT EXISTS father_cite_canon_idx ON father_cite (canon_id, year);",
    )
}

/// Longest quote accepted (characters; the converter cuts at 280).
pub const FATHER_QUOTE_MAX: usize = 320;

/// Reads the pre-Nicene citation index (`<dir>/fathers/ante-nicene.jsonl`) into the package.
/// Every row is checked: canon id = its OSIS verse, written before Nicaea (≤ 325), a known match
/// label, a short quote and a date source. Returns the number of rows (0 without the file).
pub fn import_fathers(open: &Connection, dir: &Path) -> std::result::Result<usize, String> {
    let path = dir.join(FATHERS_FILE);
    if !path.exists() {
        return Ok(0);
    }
    create_fathers(open).map_err(|e| e.to_string())?;
    let reader = BufReader::new(fs::File::open(&path).map_err(|e| format!("{}: {e}", path.display()))?);
    open.execute_batch("BEGIN").map_err(|e| e.to_string())?;
    let mut n = 0usize;
    for (i, line) in reader.lines().enumerate() {
        let line = line.map_err(|e| format!("{}: {e}", path.display()))?;
        if line.trim().is_empty() {
            continue;
        }
        let at = |msg: &str| format!("{}:{}: {msg}", path.display(), i + 1);
        let v: serde_json::Value = serde_json::from_str(&line).map_err(|e| at(&e.to_string()))?;
        let text = |k: &str| v.get(k).and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
        let int = |k: &str| v.get(k).and_then(|x| x.as_i64());
        let osis = text("osis");
        let canon = int("canon").ok_or_else(|| at("canon missing"))?;
        let (b, c, vs) = crate::modules::readers::osis::osis_ref(&osis).ok_or_else(|| at("bad osis"))?;
        if b * 1_000_000 + c * 1000 + vs != canon {
            return Err(at("canon does not match osis"));
        }
        let year = int("year").ok_or_else(|| at("year missing"))?;
        if !(30..=325).contains(&year) {
            return Err(at("not pre-Nicene"));
        }
        let matched = text("match");
        if !FATHER_MATCHES.contains(&matched.as_str()) {
            return Err(at("unknown match label"));
        }
        let quote = text("quote");
        if quote.is_empty() || quote.chars().count() > FATHER_QUOTE_MAX {
            return Err(at("quote empty or too long"));
        }
        let (author, work, date_source) = (text("author"), text("work"), text("date_source"));
        if author.is_empty() || work.is_empty() || date_source.is_empty() {
            return Err(at("author, work or date source missing"));
        }
        open.execute(
            "INSERT INTO father_cite (canon_id, osis, author, author_dates, year, work, locus, quote, footnote, match, score, work_note, volume, source, date_source)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
            params![
                canon,
                osis,
                author,
                text("author_dates"),
                year,
                work,
                text("locus"),
                quote,
                text("footnote"),
                matched,
                v.get("score").and_then(|x| x.as_f64()).unwrap_or(0.0),
                text("work_note"),
                int("volume").unwrap_or(0),
                text("source"),
                date_source
            ],
        )
        .map_err(|e| e.to_string())?;
        n += 1;
    }
    open.execute_batch("COMMIT").map_err(|e| e.to_string())?;
    Ok(n)
}

/// Whether the attached package has the citation index (packages before 0.4.0 do not).
pub fn has_fathers(conn: &Connection) -> Result<bool> {
    Ok(has_table(conn, SCHEMA, "father_cite")?)
}

/// Writes `meta` and the `license` rows of the datasets present, then compacts the package.
pub fn finish(open: &Connection, build_id: &str, lexica: &[(String, usize)]) -> rusqlite::Result<()> {
    create_lexica(open)?;
    open.execute_batch(
        "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS license (
            dataset     TEXT PRIMARY KEY,
            title       TEXT NOT NULL,
            tables      TEXT NOT NULL,
            source      TEXT NOT NULL,
            license     TEXT NOT NULL,
            license_url TEXT NOT NULL,
            attribution TEXT NOT NULL,
            changes     TEXT NOT NULL
         );",
    )?;
    for (k, v) in [
        ("studio_build_id", build_id),
        ("format_version", FORMAT_VERSION),
        ("about", "Socinus Studio open data package: free datasets under their own licences (table license), see CONTENT-LICENSE.md"),
    ] {
        open.execute("INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)", [k, v])?;
    }
    let present = |d: &DatasetDef| -> rusqlite::Result<bool> {
        Ok(match d.id {
            "step-tagnt-tahot" => has_table(open, "main", "src_word")?,
            "step-tbesg-tbesh" | "openscriptures-strongs" => has_table(open, "main", "strong")?,
            "tsk-crossreferences" => has_table(open, "main", "xref")?,
            id => lexica.iter().any(|(l, n)| l == id && *n > 0),
        })
    };
    for d in DATASETS {
        if !present(d)? {
            continue;
        }
        open.execute(
            "INSERT OR REPLACE INTO license (dataset, title, tables, source, license, license_url, attribution, changes)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![d.id, d.title, d.tables, d.source, d.license, d.license_url, d.attribution, d.changes],
        )?;
    }
    open.execute_batch("ANALYZE; VACUUM;")
}

// ---------------------------------------------------------------------------------------------
// Runtime

/// Whether `bible` (main schema) needs the package: its source words moved out.
pub fn needs_package(bible: &Connection) -> Result<bool> {
    Ok(!has_table(bible, "main", "src_word")?)
}

/// The allowed schema of the package (`scripts/open-data/schema.json`, also read by the release
/// check `scripts/check-package.mjs`).
#[derive(serde::Deserialize)]
struct AllowedSchema {
    tables: std::collections::BTreeMap<String, Vec<String>>,
    fts5: std::collections::BTreeMap<String, Vec<String>>,
    indexes: Vec<String>,
}

fn allowed_schema() -> &'static AllowedSchema {
    static SCHEMA_JSON: std::sync::OnceLock<AllowedSchema> = std::sync::OnceLock::new();
    SCHEMA_JSON.get_or_init(|| serde_json::from_str(include_str!("../../../scripts/open-data/schema.json")).expect("scripts/open-data/schema.json"))
}

fn invalid(what: impl std::fmt::Display) -> ContentError {
    ContentError::Other(format!("[open:invalid] {FILE}: {what}"))
}

/// Checks the objects of the package (attached as `schema`, or `main` in the builder) against the
/// allow-list: only known tables with known columns (a subset, so a missing optional source column
/// is fine), the known indexes and the FTS5 table `lex_fts`. Views, triggers, other virtual tables
/// and every unknown table, column or index are refused: the plain file is not authenticated.
pub fn validate(conn: &Connection, schema: &str) -> Result<()> {
    let allowed = allowed_schema();
    let objects: Vec<(String, String, String, Option<String>)> = {
        let mut stmt = conn.prepare(&format!("SELECT type, name, tbl_name, sql FROM {schema}.sqlite_master"))?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let table_known = |t: &str| allowed.tables.contains_key(t) || allowed.fts5.contains_key(t);
    for (kind, name, table, sql) in objects {
        match kind.as_str() {
            "table" => {
                let sql = sql.unwrap_or_default();
                let cols = match (allowed.fts5.get(&name), allowed.tables.get(&name)) {
                    (Some(cols), _) if sql.starts_with(&format!("CREATE VIRTUAL TABLE {name} USING fts5(")) => cols,
                    (None, Some(cols)) if !sql.trim_start().to_ascii_uppercase().starts_with("CREATE VIRTUAL") => cols,
                    _ => return Err(invalid(format_args!("table {name} not allowed"))),
                };
                for (col, _) in columns(conn, schema, &name)? {
                    if !cols.contains(&col) {
                        return Err(invalid(format_args!("column {name}.{col} not allowed")));
                    }
                }
            }
            "index" => {
                let auto = name.starts_with("sqlite_autoindex_") && sql.is_none();
                if !table_known(&table) || !(auto || allowed.indexes.contains(&name)) {
                    return Err(invalid(format_args!("index {name} not allowed")));
                }
            }
            other => return Err(invalid(format_args!("{other} {name} not allowed"))),
        }
    }
    Ok(())
}

/// Samples of the package hashed for its fingerprint (spread evenly, first and last included).
const SAMPLES: u64 = 16;
const SAMPLE_BYTES: u64 = 64 * 1024;

/// The SHA-256 the package builder sealed into `meta` of the authenticated `bible.szdb`.
fn sealed_hash(bible: &Connection) -> Result<String> {
    let expected: Option<String> =
        bible.query_row("SELECT value FROM main.meta WHERE key = ?1", [META_SHA256], |r| r.get(0)).optional()?;
    expected.ok_or_else(|| invalid("the Bible package names no hash for it"))
}

/// What identifies a verified package file without hashing all of it (about 1 MiB read): size,
/// modification and change time and inode number where the system has them, and the SHA-256 of
/// [`SAMPLES`] samples spread over the file, so a file swapped for another of the same size and
/// time does not pass. Never the path nor the device number: an AppImage mounts at a new path
/// (and device) on every start and macOS App Translocation moves the bundle onto its own mount,
/// which made every start hash the whole file again.
fn fingerprint(path: &Path, sealed: &str) -> Result<serde_json::Value> {
    use sha2::{Digest, Sha256};
    use std::io::{Read, Seek, SeekFrom};
    let md = fs::symlink_metadata(path).map_err(|e| invalid(e))?;
    if !md.file_type().is_file() {
        return Err(invalid("not a regular file"));
    }
    let nanos = |t: std::io::Result<std::time::SystemTime>| t.ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_nanos());
    #[cfg(unix)]
    let (changed, id) = {
        use std::os::unix::fs::MetadataExt;
        (md.ctime() as i128 * 1_000_000_000 + md.ctime_nsec() as i128, md.ino().to_string())
    };
    #[cfg(windows)]
    let (changed, id) = {
        use std::os::windows::fs::MetadataExt;
        (md.creation_time() as i128, String::new())
    };
    #[cfg(not(any(unix, windows)))]
    let (changed, id) = (0i128, String::new());
    let len = md.len();
    let mut file = fs::File::open(path).map_err(|e| invalid(e))?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; SAMPLE_BYTES as usize];
    for i in 0..SAMPLES {
        let at = len.saturating_sub(SAMPLE_BYTES) * i / (SAMPLES - 1);
        file.seek(SeekFrom::Start(at)).map_err(|e| invalid(e))?;
        let n = (&mut file).take(SAMPLE_BYTES).read(&mut buf).map_err(|e| invalid(e))?;
        hasher.update(&buf[..n]);
    }
    let sample: String = hasher.finalize().iter().map(|b| format!("{b:02x}")).collect();
    Ok(serde_json::json!({
        "v": 2, "size": len, "mtimeNs": nanos(md.modified()).to_string(), "ctimeNs": changed.to_string(),
        "id": id, "sample": sample, "sha256": sealed,
    }))
}

/// Whether the package at `path` is the one verified before (cheap: [`fingerprint`] against the
/// cache). `false` means it has to be hashed in full ([`verify_hash`]).
pub fn cached(bible: &Connection, path: &Path, cache: Option<&Path>) -> Result<bool> {
    let Some(c) = cache else { return Ok(false) };
    let stamp = fingerprint(path, &sealed_hash(bible)?)?;
    Ok(fs::read_to_string(c).ok().and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok()).is_some_and(|v| v == stamp))
}

/// Checks the package file against the SHA-256 the package builder sealed into `meta` of the
/// authenticated `bible.szdb` (`bible`, main schema). A verified file's [`fingerprint`] is
/// remembered in `cache`, so the 150 MB file is hashed in full once per installation (and the
/// app does that in the background, `ContentStore::verify_open_data`).
pub fn verify_hash(bible: &Connection, path: &Path, cache: Option<&Path>) -> Result<()> {
    match hash_to_check(bible, path, cache)? {
        Some(expected) => check_file_hash(path, &expected, cache),
        None => Ok(()),
    }
}

/// The part of [`verify_hash`] that needs the Bible connection: `None` when the package was
/// verified before (`cache`), else the SHA-256 sealed in `bible.szdb` that the file must match.
pub fn hash_to_check(bible: &Connection, path: &Path, cache: Option<&Path>) -> Result<Option<String>> {
    if cached(bible, path, cache)? {
        return Ok(None);
    }
    sealed_hash(bible).map(Some)
}

/// The part of [`verify_hash`] without a connection: hashes the whole file (slow on a large
/// package, so callers do not hold a pool connection meanwhile) and remembers a match in `cache`.
pub fn check_file_hash(path: &Path, expected: &str, cache: Option<&Path>) -> Result<()> {
    let found = {
        use sha2::{Digest, Sha256};
        let mut hasher = Sha256::new();
        let mut file = fs::File::open(path).map_err(|e| invalid(e))?;
        std::io::copy(&mut file, &mut hasher).map_err(|e| invalid(e))?;
        hasher.finalize().iter().map(|b| format!("{b:02x}")).collect::<String>()
    };
    if found != expected {
        return Err(invalid("SHA-256 differs from the one sealed in bible.szdb"));
    }
    if let Some(c) = cache {
        // Best effort: without the cache the next start hashes again. The fingerprint is taken
        // after the hash; a file changed meanwhile simply does not match next time.
        let stamp = fingerprint(path, expected)?;
        let _ = c.parent().map(fs::create_dir_all);
        let _ = fs::write(c, stamp.to_string());
    }
    Ok(())
}

/// Removes the package and its views from a connection again (refused package) and puts the
/// stand-ins of [`fallback`] in their place.
pub fn detach(conn: &Connection) {
    let query_only: i64 = conn.query_row("PRAGMA query_only", [], |r| r.get(0)).unwrap_or(0);
    let _ = conn.execute_batch("PRAGMA query_only = 0;");
    drop_views(conn);
    let _ = conn.execute_batch(&format!("DETACH DATABASE {SCHEMA};"));
    let _ = fallback_views(conn);
    if query_only != 0 {
        let _ = conn.execute_batch("PRAGMA query_only = 1;");
    }
}

/// Puts stand-ins for the open tables on a Bible connection without the package (missing, refused,
/// or not yet checked; QA 0.4.0 Q-B2): the split tables become views over their own columns
/// (`<name>_own`, the open columns NULL) and the moved tables empty views. So the reader, the
/// source words, Strong and morphology entries keep the protected Bible's own data, and nothing
/// fails with "no such table". An old Bible that still holds the tables gets none.
pub fn fallback(conn: &Connection) -> Result<()> {
    let query_only: i64 = conn.query_row("PRAGMA query_only", [], |r| r.get(0))?;
    conn.execute_batch("PRAGMA query_only = 0;")?;
    let result = fallback_views(conn);
    if query_only != 0 {
        conn.execute_batch("PRAGMA query_only = 1;")?;
    }
    result
}

fn drop_views(conn: &Connection) {
    for name in SPLIT.iter().map(|s| s.name).chain(MOVED) {
        let _ = conn.execute_batch(&format!("DROP VIEW IF EXISTS temp.{name};"));
    }
}

fn fallback_views(conn: &Connection) -> Result<()> {
    drop_views(conn);
    let schema = allowed_schema();
    for name in MOVED {
        if has_table(conn, "main", name)? {
            continue;
        }
        let Some(cols) = schema.tables.get(name) else { continue };
        let select: Vec<String> = cols.iter().map(|c| format!("NULL AS {}", ident(c))).collect();
        conn.execute_batch(&format!("CREATE TEMP VIEW {name} AS SELECT {} WHERE 0;", select.join(", ")))?;
    }
    for s in &SPLIT {
        let own = format!("{}_own", s.name);
        if has_table(conn, "main", s.name)? || !has_table(conn, "main", &own)? {
            continue;
        }
        let own_cols: Vec<String> = columns(conn, "main", &own)?.into_iter().map(|(n, _)| n).collect();
        let select: Vec<String> = s
            .keys
            .iter()
            .map(|k| format!("w.{}", ident(k)))
            .chain(s.open.iter().map(|c| format!("NULL AS {}", ident(c))))
            .chain(own_cols.iter().filter(|c| !s.keys.contains(&c.as_str()) && !s.open.contains(&c.as_str())).map(|c| format!("w.{}", ident(c))))
            .collect();
        conn.execute_batch(&format!("CREATE TEMP VIEW {} AS SELECT {} FROM main.{own} w;", s.name, select.join(", ")))?;
    }
    Ok(())
}

/// Attaches the package to a connection of the Bible pool and recreates the split tables as
/// temporary views. The plain file is untrusted: schema functions are off and cell sizes checked
/// before it is attached, and its objects must pass [`validate`]. Checks that the package belongs
/// to the same build. A refused package is detached again. Leaves the connection's `query_only`
/// setting as it found it.
pub fn attach(conn: &Connection, path: &Path, build_id: &str) -> Result<()> {
    let file = path.file_name().and_then(|n| n.to_str()).unwrap_or(FILE).to_string();
    conn.execute_batch("PRAGMA trusted_schema = OFF; PRAGMA cell_size_check = ON;")?;
    let query_only: i64 = conn.query_row("PRAGMA query_only", [], |r| r.get(0))?;
    conn.execute_batch("PRAGMA query_only = 0;")?;
    let mut attached = false;
    drop_views(conn);
    let result = (|| {
        conn.execute(&format!("ATTACH DATABASE ?1 AS {SCHEMA} KEY ''"), [path.to_string_lossy()])?;
        attached = true;
        validate(conn, SCHEMA)?;
        let found: Option<String> = conn
            .query_row(&format!("SELECT value FROM {SCHEMA}.meta WHERE key = 'studio_build_id'"), [], |r| r.get(0))
            .optional()
            .map_err(|_| ContentError::Other(format!("Inhaltsdatei {file} ist kein offenes Datenpaket")))?;
        match found {
            Some(b) if b == build_id => {}
            Some(b) => return Err(ContentError::WrongBuild { file: file.clone(), found: b, expected: build_id.into() }),
            None => return Err(ContentError::Other(format!("Inhaltsdatei {file} ohne build_id"))),
        }
        // An attached database starts with SQLite's default page cache (2 MB), not the one set on
        // the connection: the package gets the same as the Bible beside it.
        let cache: i64 = conn.query_row("PRAGMA main.cache_size", [], |r| r.get(0))?;
        conn.execute_batch(&format!("PRAGMA {SCHEMA}.cache_size = {cache};"))?;
        for s in &SPLIT {
            let own = format!("{}_own", s.name);
            if !has_table(conn, "main", &own)? || !has_table(conn, SCHEMA, s.name)? {
                continue;
            }
            let open_cols: Vec<String> = columns(conn, SCHEMA, s.name)?.into_iter().map(|(n, _)| n).collect();
            let own_cols: Vec<String> = columns(conn, "main", &own)?.into_iter().map(|(n, _)| n).filter(|n| !s.keys.contains(&n.as_str())).collect();
            let select: Vec<String> = open_cols
                .iter()
                .map(|c| format!("o.{}", ident(c)))
                .chain(own_cols.iter().filter(|c| !open_cols.contains(c)).map(|c| format!("w.{}", ident(c))))
                .collect();
            let on: Vec<String> = s.keys.iter().map(|k| format!("w.{0} = o.{0}", ident(k))).collect();
            conn.execute_batch(&format!(
                "CREATE TEMP VIEW {} AS SELECT {} FROM {SCHEMA}.{} o LEFT JOIN main.{} w ON {};",
                s.name,
                select.join(", "),
                s.name,
                own,
                on.join(" AND ")
            ))?;
        }
        Ok(())
    })();
    if result.is_err() {
        if attached {
            detach(conn);
        } else {
            let _ = fallback_views(conn);
        }
    }
    if query_only != 0 {
        conn.execute_batch("PRAGMA query_only = 1;")?;
    }
    result
}

/// Licence rows of the attached package (empty if the connection has none).
pub fn datasets(conn: &Connection) -> Result<Vec<Dataset>> {
    if conn.query_row("SELECT count(*) FROM pragma_database_list WHERE name = ?1", [SCHEMA], |r| r.get::<_, i64>(0))? == 0
        || !has_table(conn, SCHEMA, "license")?
    {
        return Ok(Vec::new());
    }
    let mut stmt = conn.prepare(&format!(
        "SELECT dataset, title, tables, source, license, license_url, attribution, changes FROM {SCHEMA}.license ORDER BY rowid"
    ))?;
    let rows = stmt.query_map([], |r| {
        Ok(Dataset {
            dataset: r.get(0)?,
            title: r.get(1)?,
            tables: r.get(2)?,
            source: r.get(3)?,
            license: r.get(4)?,
            license_url: r.get(5)?,
            attribution: r.get(6)?,
            changes: r.get(7)?,
        })
    })?;
    Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
}
