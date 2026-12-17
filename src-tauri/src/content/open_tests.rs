//! The open data package keeps every reader's result unchanged: the same fixture Bible is read once
//! whole and once split into `bible.szdb` (own work) + `open.sqlite` (attached), and the outputs of
//! word study, interlinear, lexicon and cross references are compared. Plus the full lexica.

use std::path::{Path, PathBuf};

use rusqlite::Connection;

use super::open;
use super::{ContentStore, Db};
use crate::commands::lexica;
use crate::commands::wordstudy::text::Lang;

const BUILD: &str = "fixture-build";

fn temp_dir(tag: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("studio-open-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

/// A small `bible.db` with the real schema of the moved and split tables.
fn fixture_bible(path: &Path) {
    let c = Connection::open(path).unwrap();
    c.execute_batch(
        "CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
         INSERT INTO meta VALUES ('studio_build_id', 'fixture-build');
         CREATE TABLE version (id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, lang TEXT NOT NULL, title TEXT NOT NULL,
                               license_text TEXT NOT NULL, attribution TEXT NOT NULL);
         INSERT INTO version VALUES (1, 'KJV', 'en', 'King James Version', 'PD', 'KJV'), (2, 'LUT1912', 'de', 'Luther 1912', 'PD', 'Luther'),
                                    (3, 'RNT1630', 'de', 'Rakower NT', 'protected', 'mapodev');
         CREATE TABLE book (id INTEGER PRIMARY KEY, osis TEXT NOT NULL UNIQUE, name_de TEXT NOT NULL, name_en TEXT NOT NULL, abbr_de TEXT NOT NULL,
                            abbr_en TEXT NOT NULL, testament TEXT NOT NULL, chapter_count INTEGER NOT NULL);
         INSERT INTO book VALUES (1, 'Gen', '1. Mose', 'Genesis', '1Mo', 'Gen', 'OT', 50), (43, 'John', 'Johannes', 'John', 'Joh', 'John', 'NT', 21);
         CREATE TABLE verse (version_id INTEGER NOT NULL, local_book INTEGER NOT NULL, local_chapter INTEGER NOT NULL, local_verse INTEGER NOT NULL,
                             canon_id INTEGER NOT NULL, text TEXT NOT NULL, tokens_json TEXT NOT NULL,
                             PRIMARY KEY (version_id, local_book, local_chapter, local_verse));
         INSERT INTO verse VALUES
           (1, 43, 3, 16, 43003016, 'For God so loved the world', '[[0,3,1],[1,3,2],[1,2,0],[1,5,4]]'),
           (1, 1, 1, 1, 1001001, 'In the beginning God created', '[[0,2,11],[1,3,0],[1,9,0],[1,3,13],[1,7,12]]'),
           (2, 43, 3, 16, 43003016, 'Also hat Gott die Welt geliebt', '[]'),
           (2, 1, 1, 1, 1001001, 'Am Anfang schuf Gott Himmel und Erde', '[]'),
           (3, 43, 3, 16, 43003016, 'Denn also hat Gott die Welt geliebet (RNT)', '[]');
         CREATE TABLE verse_map (version_id INTEGER NOT NULL, local_book INTEGER NOT NULL, local_chapter INTEGER NOT NULL, local_verse INTEGER NOT NULL,
                                 canon_id INTEGER NOT NULL, relation TEXT NOT NULL,
                                 PRIMARY KEY (version_id, local_book, local_chapter, local_verse, canon_id));
         INSERT INTO verse_map SELECT version_id, local_book, local_chapter, local_verse, canon_id, '1:1' FROM verse;
         CREATE TABLE src_word (id INTEGER PRIMARY KEY, testament TEXT NOT NULL, src_book INTEGER NOT NULL, src_chapter INTEGER NOT NULL,
                                src_verse INTEGER NOT NULL, canon_id INTEGER NOT NULL, ordinal INTEGER NOT NULL, surface TEXT NOT NULL,
                                strong INTEGER, morph TEXT, gloss_en TEXT, text_witness TEXT, editions INTEGER NOT NULL DEFAULT 0);
         CREATE INDEX src_word_strong_idx ON src_word (testament, strong);
         CREATE INDEX src_word_canon_idx ON src_word (canon_id, ordinal);
         INSERT INTO src_word VALUES
           (1, 'NT', 43, 3, 16, 43003016, 1, 'Οὕτως', 3779, 'ADV', 'thus', 'NKO', 1),
           (2, 'NT', 43, 3, 16, 43003016, 2, 'γὰρ', 1063, 'CONJ', 'for', 'NKO', 1),
           (3, 'NT', 43, 3, 16, 43003016, 3, 'ἠγάπησεν', 25, 'V-AAI-3S', 'loved', 'NKO', 1),
           (4, 'NT', 43, 3, 16, 43003016, 4, 'ὁ', 3588, 'T-NSM', 'the', 'NKO', 1),
           (5, 'NT', 43, 3, 16, 43003016, 5, 'θεὸς', 2316, 'N-NSM', 'God', 'NKO', 1),
           (11, 'OT', 1, 1, 1, 1001001, 1, 'בְּ/רֵאשִׁ֖ית', 7225, 'HR/Ncfsa', 'in/ beginning', 'L', 1),
           (12, 'OT', 1, 1, 1, 1001001, 2, 'בָּרָ֣א', 1254, 'HVqp3ms', 'he created', 'L', 1),
           (13, 'OT', 1, 1, 1, 1001001, 3, 'אֱלֹהִ֑ים', 430, 'HNcmpa', 'God', 'L', 1);
         CREATE TABLE bsb_shift (src_word_id INTEGER NOT NULL PRIMARY KEY REFERENCES src_word(id), canon_id INTEGER NOT NULL) WITHOUT ROWID;
         INSERT INTO bsb_shift VALUES (3, 43003016);
         CREATE TABLE strong (testament TEXT NOT NULL CHECK (testament IN ('OT', 'NT')), number INTEGER NOT NULL, lemma TEXT, translit TEXT,
                              pronunciation TEXT, gloss_en TEXT, def_en TEXT, gloss_de TEXT, def_de TEXT, def_de_source TEXT, stats_json TEXT,
                              PRIMARY KEY (testament, number));
         INSERT INTO strong VALUES
           ('NT', 25, 'ἀγαπάω', 'agapáō', 'ag-ap-ah''-o', 'to love', '<b>ἀγαπάω</b> to love', 'lieben', '<b>lieben</b>', 'strong-llm',
            '{\"KJV\":[[\"loved\",37],[\"love\",74]]}'),
           ('NT', 2316, 'θεός', 'theós', 'theh''-os', 'God', '<b>θεός</b> God', 'Gott', 'Gott', NULL, NULL),
           ('NT', 3588, 'ὁ', 'ho', 'ho', 'the', 'the article', NULL, NULL, NULL, NULL),
           ('NT', 3779, 'οὕτω', 'hoútō', 'hoo''-to', 'thus', 'in this way', 'so', 'so', NULL, NULL),
           ('NT', 1063, 'γάρ', 'gár', 'gar', 'for', 'for', 'denn', 'denn', NULL, NULL),
           ('OT', 430, 'אֱלֹהִים', 'ʼĕlôhîym', 'el-o-heem''', 'God', 'God, gods', 'Gott', 'Gott, Götter', NULL, NULL),
           ('OT', 1254, 'בָּרָא', 'bârâʼ', 'baw-raw''', 'to create', 'to create', 'erschaffen', NULL, NULL, NULL),
           ('OT', 7225, 'רֵאשִׁית', 'rêʼshîyth', 'ray-sheeth''', 'beginning', 'beginning', 'Anfang', NULL, NULL, NULL);
         CREATE TABLE strong_pl (testament TEXT NOT NULL, number INTEGER NOT NULL, gloss_pl TEXT, def_pl TEXT, source TEXT NOT NULL,
                                 PRIMARY KEY (testament, number)) WITHOUT ROWID;
         INSERT INTO strong_pl VALUES ('NT', 25, 'miłować', 'kochać', 'c5pl'), ('OT', 430, 'Bóg', NULL, 'c5pl');
         CREATE TABLE strong_head_source (testament TEXT NOT NULL, number INTEGER NOT NULL, klasse TEXT NOT NULL,
                                          PRIMARY KEY (testament, number)) WITHOUT ROWID;
         INSERT INTO strong_head_source VALUES ('NT', 25, 'inhalt'), ('OT', 430, 'inhalt');
         CREATE TABLE src_gloss_de (testament TEXT NOT NULL, strong INTEGER NOT NULL, gloss_en TEXT NOT NULL, morph TEXT NOT NULL DEFAULT '',
                                    gloss_de TEXT NOT NULL, PRIMARY KEY (testament, strong, gloss_en, morph)) WITHOUT ROWID;
         INSERT INTO src_gloss_de VALUES ('NT', 25, 'loved', '', 'liebte'), ('OT', 1254, 'he created', '', 'er schuf');
         CREATE TABLE src_gloss_pl (testament TEXT NOT NULL, strong INTEGER NOT NULL, gloss_en TEXT NOT NULL, morph TEXT NOT NULL DEFAULT '',
                                    gloss_pl TEXT NOT NULL, PRIMARY KEY (testament, strong, gloss_en, morph)) WITHOUT ROWID;
         INSERT INTO src_gloss_pl VALUES ('NT', 25, 'loved', '', 'umiłował');
         CREATE TABLE morph_code (scheme TEXT NOT NULL, code TEXT NOT NULL, label_de TEXT, label_en TEXT, label_pl TEXT,
                                  PRIMARY KEY (scheme, code));
         INSERT INTO morph_code VALUES
           ('robinson', 'V-AAI-3S', 'Verb Aorist Aktiv Indikativ 3. Person Singular', 'Verb Aorist Active Indicative 3rd Singular', NULL),
           ('robinson', 'N-NSM', 'Substantiv Nominativ Singular maskulin', 'Noun Nominative Singular Masculine', 'rzeczownik'),
           ('tahot', 'HVqp3ms', 'Verb Qal Perfekt', 'Verb Qal Perfect 3rd masculine singular', NULL);
         CREATE TABLE xref (canon_id INTEGER NOT NULL, anchor_ordinal INTEGER NOT NULL, anchor_word TEXT NOT NULL, ordinal INTEGER NOT NULL,
                            target_from INTEGER NOT NULL, target_to INTEGER NOT NULL,
                            PRIMARY KEY (canon_id, anchor_ordinal, ordinal)) WITHOUT ROWID;
         INSERT INTO xref VALUES (43003016, 2, 'God', 0, 1001001, 1001001), (43003016, 4, 'loved', 0, 43003016, 43003016),
                                 (1001001, 0, 'beginning', 0, 43003016, 43003016);
         CREATE TABLE kjv_token_strong (canon_id INTEGER NOT NULL, token_index INTEGER NOT NULL, testament TEXT NOT NULL, strong INTEGER NOT NULL,
                                        PRIMARY KEY (canon_id, token_index, strong));
         INSERT INTO kjv_token_strong VALUES (43003016, 1, 'NT', 2316), (43003016, 3, 'NT', 25), (1001001, 3, 'OT', 430);
         CREATE TABLE word_align (version_id INTEGER NOT NULL, local_book INTEGER NOT NULL, local_chapter INTEGER NOT NULL, local_verse INTEGER NOT NULL,
                                  token_index INTEGER NOT NULL, ordinal INTEGER NOT NULL, kind TEXT NOT NULL, src_word_id INTEGER,
                                  confidence_pm INTEGER NOT NULL, signals INTEGER NOT NULL, held INTEGER NOT NULL,
                                  PRIMARY KEY (version_id, local_book, local_chapter, local_verse, token_index, ordinal)) WITHOUT ROWID;
         INSERT INTO word_align VALUES (1, 43, 3, 16, 1, 0, 'sicher', 5, 900, 1, 0), (1, 43, 3, 16, 3, 0, 'kandidat', 3, 600, 1, 0),
                                       (1, 1, 1, 1, 3, 0, 'sicher', 13, 950, 1, 0);",
    )
    .unwrap();
}

/// Studio index as the package builder makes it (from the unsplit plain `bible.db`).
fn fixture_studio(dir: &Path) -> PathBuf {
    let lib = Connection::open(dir.join("library.db")).unwrap();
    lib.execute_batch(
        "CREATE TABLE ref_verse (lang TEXT, canon_id INTEGER, ref_id INTEGER, exact INTEGER, source TEXT);
         CREATE TABLE ref (id INTEGER PRIMARY KEY, work_id INTEGER, host_kind TEXT, host_id INTEGER);
         CREATE TABLE footnote (id INTEGER PRIMARY KEY, block_id INTEGER);
         CREATE TABLE block (id INTEGER PRIMARY KEY, section_id INTEGER);
         CREATE TABLE work (id INTEGER PRIMARY KEY, status TEXT);",
    )
    .unwrap();
    drop(lib);
    let path = dir.join("studio.db");
    let c = Connection::open(&path).unwrap();
    crate::commands::wordstudy::index::build(&c, dir).unwrap();
    path
}

fn bible_conns(path: &Path, open_path: Option<&Path>) -> Vec<Connection> {
    (0..2)
        .map(|_| {
            let c = Connection::open(path).unwrap();
            c.execute_batch("PRAGMA query_only = 1;").unwrap();
            if let Some(o) = open_path {
                open::attach(&c, o, BUILD).unwrap();
            }
            c
        })
        .collect()
}

struct Stores {
    whole: ContentStore,
    split: ContentStore,
    dir: PathBuf,
}

fn stores(tag: &str) -> Stores {
    let dir = temp_dir(tag);
    let whole = dir.join("bible.db");
    fixture_bible(&whole);
    let studio = fixture_studio(&dir);
    let split = dir.join("bible-split.db");
    std::fs::copy(&whole, &split).unwrap();
    let open_path = dir.join(open::FILE);
    {
        let c = Connection::open(&split).unwrap();
        c.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        let report = open::split_bible(&c, &open_path).unwrap();
        assert_eq!(report.iter().map(|(t, _)| t.as_str()).collect::<Vec<_>>(), ["src_word", "xref", "strong", "morph_code"]);
        c.execute_batch("VACUUM;").unwrap();
        let o = Connection::open(&open_path).unwrap();
        open::finish(&o, BUILD, &[]).unwrap();
    }
    let studio_conns = || vec![Connection::open(&studio).unwrap()];
    Stores {
        whole: ContentStore::from_connections(&dir, vec![(Db::Bible, bible_conns(&whole, None)), (Db::Studio, studio_conns())], false),
        split: ContentStore::from_connections(&dir, vec![(Db::Bible, bible_conns(&split, Some(&open_path))), (Db::Studio, studio_conns())], true),
        dir,
    }
}

fn same<T: serde::Serialize>(what: &str, a: T, b: T) {
    let (va, vb) = (serde_json::to_value(&a).unwrap(), serde_json::to_value(&b).unwrap());
    assert_eq!(va, vb, "{what} differs after the split");
    assert_ne!(va, serde_json::Value::Null, "{what}: empty result proves nothing");
}

#[test]
fn split_moves_open_data_and_keeps_own_work_encryptable() {
    let s = stores("move");
    let split = Connection::open(s.dir.join("bible-split.db")).unwrap();
    let tables: Vec<String> = split
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    for gone in ["src_word", "xref", "strong", "morph_code"] {
        assert!(!tables.contains(&gone.to_string()), "{gone} still in bible");
    }
    for kept in ["strong_own", "morph_code_own", "strong_pl", "src_gloss_de", "word_align", "strong_head_source"] {
        assert!(tables.contains(&kept.to_string()), "{kept} missing in bible");
    }
    // Own columns only: the open lexicon text is gone from the protected file.
    let own: Vec<String> = split.prepare("SELECT name FROM pragma_table_info('strong_own')").unwrap().query_map([], |r| r.get(0)).unwrap().collect::<Result<_, _>>().unwrap();
    assert_eq!(own, ["testament", "number", "gloss_de", "def_de", "def_de_source", "stats_json"]);
    let open_conn = Connection::open(s.dir.join(open::FILE)).unwrap();
    let cols: Vec<String> = open_conn.prepare("SELECT name FROM pragma_table_info('strong')").unwrap().query_map([], |r| r.get(0)).unwrap().collect::<Result<_, _>>().unwrap();
    assert_eq!(cols, ["testament", "number", "lemma", "translit", "pronunciation", "gloss_en", "def_en"]);
    let n: i64 = open_conn.query_row("SELECT count(*) FROM src_word", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 8);
    // Indices moved with the table.
    let idx: i64 = open_conn.query_row("SELECT count(*) FROM sqlite_master WHERE type = 'index' AND name LIKE 'src_word_%'", [], |r| r.get(0)).unwrap();
    assert_eq!(idx, 2);
    let licences: Vec<String> = open_conn.prepare("SELECT dataset FROM license ORDER BY rowid").unwrap().query_map([], |r| r.get(0)).unwrap().collect::<Result<_, _>>().unwrap();
    assert_eq!(licences, ["step-tagnt-tahot", "step-tbesg-tbesh", "openscriptures-strongs", "tsk-crossreferences"], "no lexica imported, no lexicon licences");
    let _ = std::fs::remove_dir_all(&s.dir);
}

#[test]
fn readers_return_the_same_after_the_split() {
    let s = stores("same");
    use crate::commands::{bible, reader, wordstudy};
    for lang in [Lang::De, Lang::En, Lang::Pl] {
        same("src words", bible::src_words_in(&s.whole, &[1, 3, 5, 11, 12, 13], lang).unwrap(), bible::src_words_in(&s.split, &[1, 3, 5, 11, 12, 13], lang).unwrap());
        for (t, n) in [("NT", 25), ("OT", 430), ("NT", 3588)] {
            same("strong entry", bible::strong_entry_in(&s.whole, t, n, lang).unwrap(), bible::strong_entry_in(&s.split, t, n, lang).unwrap());
            same("lexicon entry", wordstudy::lexicon_entry_in(&s.whole, t, n, lang).unwrap(), wordstudy::lexicon_entry_in(&s.split, t, n, lang).unwrap());
        }
        same("interlinear", reader::load_interlinear(&s.whole, "KJV", 43, 3, lang).unwrap(), reader::load_interlinear(&s.split, "KJV", 43, 3, lang).unwrap());
        same("interlinear OT", reader::load_interlinear(&s.whole, "KJV", 1, 1, lang).unwrap(), reader::load_interlinear(&s.split, "KJV", 1, 1, lang).unwrap());
        same("chapter", reader::load_chapter(&s.whole, "KJV", 43, 3, lang).unwrap(), reader::load_chapter(&s.split, "KJV", 43, 3, lang).unwrap());
    }
    for (t, n) in [("NT", 25), ("OT", 430)] {
        same("word study", wordstudy::word_study_in(&s.whole, t, n).unwrap(), wordstudy::word_study_in(&s.split, t, n).unwrap());
    }
    for lang in ["de", "en"] {
        for canon in [43003016, 1001001] {
            same("cross references", reader::load_crossrefs(&s.whole, canon, "KJV", lang).unwrap(), reader::load_crossrefs(&s.split, canon, "KJV", lang).unwrap());
        }
    }
    // The fixture is not trivial: the split side really reads joined data.
    let e = wordstudy::lexicon_entry_in(&s.split, "NT", 25, Lang::Pl).unwrap().unwrap();
    assert_eq!((e.lemma.as_deref(), e.gloss_de.as_deref(), e.gloss_pl.as_deref()), (Some("ἀγαπάω"), Some("lieben"), Some("miłować")));
    assert_eq!(reader::load_crossrefs(&s.split, 43003016, "KJV", "en").unwrap().len(), 2);
    let ws = wordstudy::word_study_in(&s.split, "NT", 25).unwrap();
    assert_eq!((ws.total, ws.renderings.is_empty()), (1, false));
    let _ = std::fs::remove_dir_all(&s.dir);
}

#[test]
fn attach_rejects_a_package_of_another_build() {
    let s = stores("build");
    let c = Connection::open(s.dir.join("bible-split.db")).unwrap();
    let err = open::attach(&c, &s.dir.join(open::FILE), "other-build").unwrap_err();
    assert!(matches!(err, super::ContentError::WrongBuild { .. }), "{err}");
    let fresh = Connection::open(s.dir.join("bible-split.db")).unwrap();
    assert!(open::needs_package(&fresh).unwrap());
    assert!(!open::needs_package(&Connection::open(s.dir.join("bible.db")).unwrap()).unwrap());
    let _ = std::fs::remove_dir_all(&s.dir);
}

// ---------------------------------------------------------------------------------------------
// Full lexica

fn write_lexica(dir: &Path) {
    let d = dir.join("lexika");
    std::fs::create_dir_all(&d).unwrap();
    std::fs::write(
        d.join("abbott-smith.jsonl"),
        concat!(
            r#"{"strong": ["G25"], "lemma": "ἀγαπάω", "nt_occurrences": 142, "html": "<b>ἀγαπάω</b>, <div data-n=\"1.\"><b>to love</b>: <a data-osis=\"John.3.16\">Jn 3:16</a>, <a data-osis=\"Matt.5.43-Matt.5.44\">Mt 5:43, 44</a></div>"}"#,
            "\n",
            r#"{"strong": [], "lemma": "ἀβαρής", "nt_occurrences": 1, "html": "<b>ἀβαρής</b>, not burdensome"}"#,
            "\n"
        ),
    )
    .unwrap();
    std::fs::write(
        d.join("lsj.jsonl"),
        concat!(
            r#"{"estrong": "G0025", "strong": ["G25"], "lemma": "ἀγαπάω", "translit": "agapaō", "gloss": "to love", "html": "<b> ἀγαπάω</b>, <br /><b>__2</b> to be fond of, [<span class=\"lsj-ref\" title=\" 5th c.BC: Plato Philosophus “Respublica” 330c\">Refs 5th c.BC+</span>]"}"#,
            "\n"
        ),
    )
    .unwrap();
    std::fs::write(
        d.join("bdb.jsonl"),
        concat!(
            r#"{"bdb": "BDB00480", "lang": "heb", "headword": "I אלה", "strong": ["H430", "H433"], "html": "<p>I. <span class=\"hebrew\">אלה</span> root</p><blockquote><p><abbr>[Str<span class=\"strongs-number\">433</span>]</abbr> <span class=\"hebrew\">אֱלוֺהַּ</span> god</p></blockquote> <blockquote><p><abbr>[Str<span class=\"strongs-number\">430</span>]</abbr> <span class=\"hebrew\">אֱלֹהִים</span> <b>n.m.pl.</b> <data class=\"bible-ref\" data-start-ref=\"01001001\" data-end-ref=\"01001001\">Gn 1:1</data></p></blockquote>"}"#,
            "\n"
        ),
    )
    .unwrap();
    std::fs::write(
        d.join("bdb-oshb.jsonl"),
        concat!(
            r#"{"bdb": "a.ab.ab", "strong": ["H3"], "lang": "heb", "headword": "אֵב", "html": "<span lang=\"he\">אֵב</span> <b>freshness</b> <a data-osis=\"Job.8.12\">Jb 8:12</a>"}"#,
            "\n",
            r#"{"bdb": "a.x.y", "strong": ["H430"], "lang": "heb", "headword": "אֱלֹהִים", "html": "abridged"}"#,
            "\n"
        ),
    )
    .unwrap();
}

fn lexica_conn(tag: &str) -> (PathBuf, Connection) {
    let dir = temp_dir(tag);
    write_lexica(&dir);
    let path = dir.join(open::FILE);
    {
        let o = Connection::open(&path).unwrap();
        let report = open::import_lexica(&o, &dir).unwrap();
        assert_eq!(report, [("abbott-smith".to_string(), 2), ("lsj".to_string(), 1), ("bdb".to_string(), 1), ("bdb-oshb".to_string(), 1)]);
        open::finish(&o, BUILD, &report).unwrap();
    }
    let c = Connection::open_in_memory().unwrap();
    c.execute(&format!("ATTACH DATABASE ?1 AS {} KEY ''", open::SCHEMA), [path.to_string_lossy()]).unwrap();
    (dir, c)
}

#[test]
fn full_lexica_by_strong_number() {
    let (dir, c) = lexica_conn("lex");
    let nt = lexica::entries_on(&c, "NT", 25).unwrap();
    assert_eq!(nt.iter().map(|d| d.dataset.as_str()).collect::<Vec<_>>(), ["abbott-smith", "lsj"]);
    let abbott = &nt[0].entries[0];
    assert!(abbott.body.contains(r#""r":[43003016,43003016]"#), "{}", abbott.body);
    assert!(abbott.body.contains(r#""r":[40005043,40005044]"#), "OSIS range: {}", abbott.body);
    assert!(abbott.body.contains("1."), "sense number kept: {}", abbott.body);
    let lsj = &nt[1];
    assert_eq!(lsj.license, "CC BY-SA 4.0");
    assert!(lsj.attribution.contains("Perseus"));
    assert!(lsj.entries[0].body.contains("Plato Philosophus"), "tooltip inline: {}", lsj.entries[0].body);
    assert!(!lsj.entries[0].body.contains("__2"));

    // BDB: only the sub-article of the number, with the Strong marker as link; OSHB not needed.
    let ot = lexica::entries_on(&c, "OT", 430).unwrap();
    assert_eq!(ot.iter().map(|d| d.dataset.as_str()).collect::<Vec<_>>(), ["bdb"]);
    let e = &ot[0].entries[0];
    assert!(e.part);
    assert!(e.body.contains(r#""g":"H430""#) && e.body.contains(r#""r":[1001001,1001001]"#), "{}", e.body);
    assert!(!e.body.contains("god\""), "the sub-article of H433 stays out: {}", e.body);
    let whole = lexica::entry_on(&c, e.id).unwrap().unwrap();
    assert!(!whole.part && whole.body.contains("H433"));
    // A number the full BDB does not mark: the abridged OSHB entry with its CC BY credit.
    let gap = lexica::entries_on(&c, "OT", 3).unwrap();
    assert_eq!(gap.iter().map(|d| d.dataset.as_str()).collect::<Vec<_>>(), ["bdb", "bdb-oshb"]);
    assert!(gap[0].entries.is_empty());
    assert!(gap[1].attribution.contains("Open Scriptures"));
    assert!(lexica::entries_on(&c, "NT", 99999).unwrap().iter().all(|d| d.entries.is_empty()));

    let licences: Vec<String> = open::datasets(&c).unwrap().into_iter().map(|d| d.dataset).collect();
    assert_eq!(licences, ["abbott-smith", "lsj", "bdb", "bdb-oshb"]);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn full_lexica_search() {
    let (dir, c) = lexica_conn("search");
    let hits = lexica::search_on(&c, "αγαπαω", 10).unwrap();
    assert_eq!(hits.iter().map(|h| h.dataset.as_str()).collect::<Vec<_>>(), ["abbott-smith", "lsj"], "accents folded");
    assert_eq!(hits[0].strongs, ["G25"]);
    let heb = lexica::search_on(&c, "אלהים", 10).unwrap();
    assert_eq!(heb.len(), 1, "Hebrew points folded");
    assert_eq!(lexica::search_on(&c, "burden", 10).unwrap()[0].headword, "ἀβαρής", "prefix search in the text");
    assert_eq!(lexica::search_on(&c, "H430", 10).unwrap().len(), 1, "Strong label, OSHB fallback not listed");
    assert!(lexica::search_on(&c, "\" OR * NEAR(", 10).unwrap().is_empty(), "no FTS syntax from the user");
    assert!(lexica::search_on(&c, "a", 500).unwrap().len() <= lexica::MAX_HITS as usize);
    let _ = std::fs::remove_dir_all(&dir);
}

/// The package builder splits an encrypted `bible.szdb`: the package must come out as plain SQLite.
#[test]
fn split_of_an_encrypted_bible_writes_a_plain_package() {
    let dir = temp_dir("enc");
    let plain = dir.join("bible.db");
    fixture_bible(&plain);
    let enc = dir.join("bible.szdb");
    let key = [9u8; 32];
    {
        let c = Connection::open_in_memory().unwrap();
        c.execute("ATTACH DATABASE ?1 AS src KEY ''", [plain.to_string_lossy()]).unwrap();
        c.execute(&format!("ATTACH DATABASE ?1 AS enc KEY \"{}\"", crate::keys::sqlcipher_key_literal(&key)), [enc.to_string_lossy()]).unwrap();
        c.query_row("SELECT sqlcipher_export('enc', 'src')", [], |_| Ok(())).unwrap();
    }
    let open_path = dir.join(open::FILE);
    {
        let c = Connection::open_with_flags(&enc, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE).unwrap();
        c.execute_batch(&format!("PRAGMA key = \"{}\"; PRAGMA foreign_keys = ON;", crate::keys::sqlcipher_key_literal(&key))).unwrap();
        open::split_bible(&c, &open_path).unwrap();
        c.execute_batch("VACUUM;").unwrap();
    }
    let header = std::fs::read(&open_path).unwrap();
    assert!(header.starts_with(b"SQLite format 3\0"), "plain package expected");
    let o = Connection::open(&open_path).unwrap();
    open::finish(&o, BUILD, &[]).unwrap();
    let n: i64 = o.query_row("SELECT count(*) FROM src_word", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 8);
    let _ = std::fs::remove_dir_all(&dir);
}

// ---------------------------------------------------------------------------------------------
// Hardening (security review of 0.4.0): schema allow-list, trusted schema off, SHA-256 seal.

/// A copy of the fixture package with `sql` applied (a tampered package).
fn tampered(s: &Stores, tag: &str, sql: &str) -> PathBuf {
    let p = s.dir.join(format!("open-{tag}.sqlite"));
    std::fs::copy(s.dir.join(open::FILE), &p).unwrap();
    Connection::open(&p).unwrap().execute_batch(sql).unwrap();
    p
}

fn attached(c: &Connection) -> bool {
    c.query_row("SELECT count(*) FROM pragma_database_list WHERE name = 'open'", [], |r| r.get::<_, i64>(0)).unwrap() > 0
}

#[test]
fn attach_refuses_objects_outside_the_allow_list() {
    let s = stores("allow");
    for (tag, sql) in [
        ("view", "CREATE VIEW v AS SELECT 1;"),
        ("trigger", "CREATE TRIGGER t AFTER INSERT ON meta BEGIN SELECT 1; END;"),
        ("table", "CREATE TABLE strong_own (testament TEXT, number INTEGER, gloss_de TEXT);"),
        ("column", "ALTER TABLE strong ADD COLUMN gloss_de TEXT;"),
        ("index", "CREATE INDEX odd_idx ON xref (target_to);"),
        ("vtab", "CREATE VIRTUAL TABLE other_fts USING fts5(x);"),
    ] {
        let p = tampered(&s, tag, sql);
        let c = Connection::open(s.dir.join("bible-split.db")).unwrap();
        c.execute_batch("PRAGMA query_only = 1;").unwrap();
        let err = open::attach(&c, &p, BUILD).expect_err(tag);
        assert!(err.to_string().contains("[open:invalid]"), "{tag}: {err}");
        assert!(!attached(&c), "{tag}: a refused package stays detached");
    }
    // The untouched package passes.
    let c = Connection::open(s.dir.join("bible-split.db")).unwrap();
    open::attach(&c, &s.dir.join(open::FILE), BUILD).unwrap();
    let _ = std::fs::remove_dir_all(&s.dir);
}

#[test]
fn attach_turns_trusted_schema_off_first() {
    let s = stores("trusted");
    let c = Connection::open(s.dir.join("bible-split.db")).unwrap();
    open::attach(&c, &s.dir.join(open::FILE), BUILD).unwrap();
    let trusted: i64 = c.query_row("PRAGMA trusted_schema", [], |r| r.get(0)).unwrap();
    let cell: i64 = c.query_row("PRAGMA cell_size_check", [], |r| r.get(0)).unwrap();
    assert_eq!((trusted, cell), (0, 1));
    let _ = std::fs::remove_dir_all(&s.dir);
}

fn sha256_hex(p: &Path) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(std::fs::read(p).unwrap()).iter().map(|b| format!("{b:02x}")).collect()
}

/// The package builder's seal: the package hash in `meta` of the (authenticated) Bible file.
fn seal(bible: &Path, hash: &str) {
    Connection::open(bible).unwrap().execute("INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)", [open::META_SHA256, hash]).unwrap();
}

#[test]
fn the_package_must_match_the_hash_sealed_in_the_bible() {
    let s = stores("seal");
    let split = s.dir.join("bible-split.db");
    let pkg = s.dir.join(open::FILE);
    let cache = s.dir.join("cache").join("open-sha256.json");
    let c = || Connection::open(&split).unwrap();
    // Unsealed new-format Bible: refused.
    assert!(open::verify_hash(&c(), &pkg, Some(&cache)).is_err());
    seal(&split, &sha256_hex(&pkg));
    open::verify_hash(&c(), &pkg, Some(&cache)).unwrap();
    assert!(cache.exists(), "a verified hash is cached");
    open::verify_hash(&c(), &pkg, Some(&cache)).unwrap();
    // Changed package (other size): refused although a cache entry exists.
    Connection::open(&pkg).unwrap().execute_batch("INSERT INTO xref VALUES (1, 1, 'x', 9, 1, 1); VACUUM;").unwrap();
    let err = open::verify_hash(&c(), &pkg, Some(&cache)).unwrap_err();
    assert!(err.to_string().contains("[open:invalid]"), "{err}");
    let _ = std::fs::remove_dir_all(&s.dir);
}

#[test]
fn an_invalid_package_counts_as_missing() {
    let s = stores("missing");
    let pkg = s.dir.join(open::FILE);
    let split = s.dir.join("bible-split.db");
    seal(&split, &sha256_hex(&pkg));
    let conns = |p: &Path| vec![Connection::open(p).unwrap(), Connection::open(p).unwrap()];
    assert!(super::attach_open_data(&conns(&split), &s.dir, BUILD, None, false).unwrap() == super::OpenData::Attached);
    // Tampered after sealing: the new-format Bible runs on its own data, an old one ignores it.
    Connection::open(&pkg).unwrap().execute_batch("CREATE VIEW v AS SELECT 1;").unwrap();
    let split_conns = conns(&split);
    assert!(matches!(super::attach_open_data(&split_conns, &s.dir, BUILD, None, false).unwrap(), super::OpenData::Refused(_)));
    assert!(split_conns.iter().all(|c| !attached(c)));
    let whole_conns = conns(&s.dir.join("bible.db"));
    assert_eq!(super::attach_open_data(&whole_conns, &s.dir, BUILD, None, false).unwrap(), super::OpenData::Absent);
    assert!(whole_conns.iter().all(|c| !attached(c)));
    let _ = std::fs::remove_dir_all(&s.dir);
}

#[test]
fn crossrefs_preview_in_the_requested_free_edition() {
    // The Racovian NT is free since 2026-12-14 and previews its own verses (its file is not part of
    // this fixture); here a bundled edition previews itself, and an unknown verse falls back to Luther.
    let s = stores("rnt");
    let refs = crate::commands::reader::load_crossrefs(&s.split, 43003016, "LUT1912", "de").unwrap();
    assert!(!refs.is_empty());
    for r in &refs {
        assert_eq!(r.preview_version, "LUT1912");
        assert!(!r.preview.contains("(RNT)"));
    }
    let _ = std::fs::remove_dir_all(&s.dir);
}

#[test]
fn bdb_part_stays_linear_on_hostile_html() {
    // Many closing tags before one opening tag used to rescan the rest of the text each time.
    let html = format!("{}<blockquote><span class=\"strongs-number\">430</span></blockquote>", "</blockquote>".repeat(200_000));
    let t = std::time::Instant::now();
    assert!(lexica::bdb_part(&html, 430).is_some());
    assert!(t.elapsed() < std::time::Duration::from_secs_f64(0.5 * crate::budget::timing_scale()), "took {:?}", t.elapsed());
}

#[test]
fn licences_shown_come_from_the_program_not_the_package() {
    let s = stores("licence");
    Connection::open(s.dir.join(open::FILE)).unwrap().execute_batch("UPDATE license SET attribution = 'forged', license = 'none';").unwrap();
    let split = ContentStore::from_connections(&s.dir, vec![(Db::Bible, bible_conns(&s.dir.join("bible-split.db"), Some(&s.dir.join(open::FILE))))], true);
    let rows = lexica::licences_of(&split);
    assert_eq!(rows.len(), 4, "only datasets present in the package");
    assert!(rows.iter().all(|d| d.attribution != "forged" && d.license != "none"));
    let _ = std::fs::remove_dir_all(&s.dir);
}

/// Citation rows in the format of `scripts/open-data/fathers.py` (`SOZZINI_FATHERS_OUT` = its real
/// `--out` directory, else two fixture rows).
fn fathers_source(dir: &Path) -> PathBuf {
    if let Ok(out) = std::env::var("SOZZINI_FATHERS_OUT") {
        return PathBuf::from(out);
    }
    let src = dir.join("fathers-out");
    std::fs::create_dir_all(src.join("fathers")).unwrap();
    let row = |author: &str, year: i64, m: &str| {
        format!(
            r#"{{"osis": "John.1.1", "canon": 43001001, "author": "{author}", "author_dates": "c. 130 – c. 202", "year": {year}, "work": "Against Heresies", "locus": "Book III, ch. XI", "quote": "“In the beginning was the Word”", "footnote": "John i. 1.", "match": "{m}", "score": 0.9, "work_note": "", "volume": 1, "source": "https://github.com/gregorycrane/nicenefathers/blob/x/anf01.xml", "date_source": "https://en.wikipedia.org/w/index.php?oldid=1"}}"#
        )
    };
    std::fs::write(src.join(open::FATHERS_FILE), [row("Tertullian", 205, "quote"), row("Irenaeus of Lyon", 180, "partial")].join("\n")).unwrap();
    src
}

#[test]
fn a_package_with_the_fathers_index_passes_allow_list_and_seal_and_feeds_the_timeline() {
    let s = stores("fathers");
    let pkg = s.dir.join(open::FILE);
    let split = s.dir.join("bible-split.db");
    // As studio-pack: import, finish, check against the allow-list, seal into the Bible.
    {
        let o = Connection::open(&pkg).unwrap();
        let n = open::import_fathers(&o, &fathers_source(&s.dir)).unwrap();
        assert!(n >= 2, "{n} citations");
        open::finish(&o, BUILD, &[(open::FATHERS_DATASET.to_string(), n)]).unwrap();
        open::validate(&o, "main").unwrap();
    }
    seal(&split, &sha256_hex(&pkg));
    let conns = vec![Connection::open(&split).unwrap(), Connection::open(&split).unwrap()];
    assert_eq!(super::attach_open_data(&conns, &s.dir, BUILD, None, false).unwrap(), super::OpenData::Attached, "sealed package with father_cite is accepted");
    let store = ContentStore::from_connections(&s.dir, vec![(Db::Bible, conns)], true);
    let (fathers, total) = store
        .with(Db::Bible, |c| {
            assert!(open::has_fathers(c)?);
            crate::commands::timeline::fathers_on(c, 43001001)
        })
        .unwrap();
    assert!(total >= 2 && !fathers.is_empty());
    assert!(fathers.windows(2).all(|w| w[0].year <= w[1].year), "oldest first");
    assert!(fathers.iter().all(|f| f.year <= 325 && !f.source.is_empty() && !f.date_source.is_empty()));
    assert!(lexica::licences_of(&store).iter().any(|d| d.dataset == open::FATHERS_DATASET), "licence row shown");
    // An extra column on the index is refused like any other object outside the allow-list.
    let p = tampered(&s, "fathers-col", "ALTER TABLE father_cite ADD COLUMN note_de TEXT;");
    let c = Connection::open(&split).unwrap();
    assert!(open::attach(&c, &p, BUILD).unwrap_err().to_string().contains("[open:invalid]"));
    if std::env::var("SOZZINI_FATHERS_KEEP").is_ok() {
        println!("package kept: {}", pkg.display());
    } else {
        let _ = std::fs::remove_dir_all(&s.dir);
    }
}

#[test]
fn a_swapped_package_of_the_same_size_and_time_is_refused() {
    let s = stores("swap");
    let split = s.dir.join("bible-split.db");
    let pkg = s.dir.join(open::FILE);
    let cache = s.dir.join("cache").join("open-sha256.json");
    let c = || Connection::open(&split).unwrap();
    seal(&split, &sha256_hex(&pkg));
    open::verify_hash(&c(), &pkg, Some(&cache)).unwrap();
    // Another package of the same size with the same modification time (a local swap).
    let mtime = std::fs::metadata(&pkg).unwrap().modified().unwrap();
    let mut bytes = std::fs::read(&pkg).unwrap();
    let mid = bytes.len() / 2 + 7;
    bytes[mid] ^= 0xff;
    std::fs::write(&pkg, &bytes).unwrap();
    std::fs::File::options().write(true).open(&pkg).unwrap().set_modified(mtime).unwrap();
    assert!(open::verify_hash(&c(), &pkg, Some(&cache)).is_err(), "the cache must not vouch for a swapped file");
    let _ = std::fs::remove_dir_all(&s.dir);
}

#[test]
fn the_hash_cache_does_not_depend_on_the_install_path() {
    let s = stores("moved");
    let split = s.dir.join("bible-split.db");
    let pkg = s.dir.join(open::FILE);
    let cache = temp_dir("moved-cache").join("open-sha256.json");
    seal(&split, &sha256_hex(&pkg));
    open::verify_hash(&Connection::open(&split).unwrap(), &pkg, Some(&cache)).unwrap();
    // An AppImage mounts at a new path on every start, App Translocation moves the bundle: the
    // cache must not name the path, or every start hashes the whole package again.
    let text = std::fs::read_to_string(&cache).unwrap();
    assert!(!text.contains(&*s.dir.to_string_lossy()), "{text}");
    // Nor the device: each new mount (AppImage, translocation) gets a new device number.
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let md = std::fs::metadata(&pkg).unwrap();
        let v: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(v["id"], md.ino().to_string(), "{text}");
    }
    let _ = std::fs::remove_dir_all(&s.dir);
    let _ = std::fs::remove_dir_all(cache.parent().unwrap());
}

#[test]
fn an_unverified_package_is_attached_later_in_the_background() {
    let s = stores("deferred");
    let split = s.dir.join("bible-split.db");
    let pkg = s.dir.join(open::FILE);
    seal(&split, &sha256_hex(&pkg));
    let cache = temp_dir("deferred-cache").join("open-sha256.json");
    let conns = || vec![Connection::open(&split).unwrap(), Connection::open(&split).unwrap()];
    // The same file at another path (a new AppImage mount, a translocated bundle); linked before
    // the check, since adding a link changes the file's change time.
    let other = temp_dir("deferred-other");
    std::fs::hard_link(&pkg, other.join(open::FILE)).unwrap();

    // Nothing cached: the store opens at once without the package (no full hash in setup).
    let first = conns();
    assert_eq!(super::attach_open_data(&first, &s.dir, BUILD, Some(&cache), true).unwrap(), super::OpenData::Pending);
    assert!(first.iter().all(|c| !attached(c)));
    let pool = super::Pool::new(first);
    let mode = std::sync::atomic::AtomicU8::new(super::OPEN_FALLBACK);
    super::finish_open_data(&pool, &s.dir, BUILD, Some(&cache), &mode).unwrap();
    assert_eq!(mode.into_inner(), super::OPEN_ATTACH, "a connection opened later gets the package, too");
    pool.each(|c| {
        assert!(attached(c));
        Ok(())
    })
    .unwrap();

    // Verified once: the next start attaches at once, also from the other path.
    assert_eq!(super::attach_open_data(&conns(), &s.dir, BUILD, Some(&cache), true).unwrap(), super::OpenData::Attached);
    assert!(open::cached(&Connection::open(&split).unwrap(), &other.join(open::FILE), Some(&cache)).unwrap());

    // A package changed after sealing is refused in the background and nothing stays attached.
    Connection::open(&pkg).unwrap().execute_batch("INSERT INTO xref VALUES (1, 1, 'x', 9, 1, 1);").unwrap();
    let late = super::Pool::new(conns());
    assert_eq!(super::attach_open_data(&conns(), &s.dir, BUILD, Some(&cache), true).unwrap(), super::OpenData::Pending);
    let mode = std::sync::atomic::AtomicU8::new(super::OPEN_FALLBACK);
    assert!(super::finish_open_data(&late, &s.dir, BUILD, Some(&cache), &mode).is_err());
    assert_eq!(mode.into_inner(), super::OPEN_FALLBACK, "a connection opened later gets the stand-ins");
    late.each(|c| {
        assert!(!attached(c));
        Ok(())
    })
    .unwrap();
    let _ = std::fs::remove_dir_all(&s.dir);
    let _ = std::fs::remove_dir_all(&other);
    let _ = std::fs::remove_dir_all(cache.parent().unwrap());
}

/// Flips one byte in the middle of a file (a damaged or swapped package).
fn flip_one_byte(p: &Path) {
    let mut b = std::fs::read(p).unwrap();
    let mid = b.len() / 2;
    b[mid] ^= 0x01;
    std::fs::write(p, b).unwrap();
}

/// What the reader and word study must still deliver from the protected Bible alone.
fn reads_own_data(store: &ContentStore) {
    use crate::commands::{bible, reader, wordstudy};
    let chapter = reader::load_chapter(store, "KJV", 43, 3, Lang::En).unwrap();
    assert!(serde_json::to_string(&chapter).unwrap().contains("For God so loved the world"), "the reader shows the verses");
    reader::load_interlinear(store, "KJV", 43, 3, Lang::De).unwrap();
    assert!(reader::load_crossrefs(store, 43003016, "KJV", "en").unwrap().is_empty());
    bible::src_words_in(store, &[1, 3, 5], Lang::De).unwrap();
    let e = wordstudy::lexicon_entry_in(store, "NT", 25, Lang::De).unwrap().expect("own lexicon entry");
    assert_eq!((e.gloss_de.as_deref(), e.lemma.as_deref()), (Some("lieben"), None));
    bible::strong_entry_in(store, "NT", 25, Lang::De).unwrap();
    wordstudy::word_study_in(store, "NT", 25).unwrap();
}

/// QA 0.4.0 Q-B2: a rejected package (one byte changed) leaves the open data out, not the Bible.
#[test]
fn a_rejected_package_leaves_the_bible_readable() {
    let s = stores("rejected");
    // The fixture's stores are not used here, and the split one holds the package attached: on
    // Windows a file open in another connection cannot be removed (os error 32) below.
    drop(s.whole);
    drop(s.split);
    let split = s.dir.join("bible-split.db");
    let pkg = s.dir.join(open::FILE);
    seal(&split, &sha256_hex(&pkg));
    flip_one_byte(&pkg);
    let studio = || vec![Connection::open(s.dir.join("studio.db")).unwrap()];
    let conns = |p: &Path| {
        (0..2)
            .map(|_| {
                let c = Connection::open(p).unwrap();
                c.execute_batch("PRAGMA query_only = 1;").unwrap();
                c
            })
            .collect::<Vec<_>>()
    };

    // Refused while the store opens.
    let first = conns(&split);
    let refused = super::attach_open_data(&first, &s.dir, BUILD, None, false).unwrap();
    assert!(matches!(&refused, super::OpenData::Refused(e) if e.contains("[open:invalid]")), "{refused:?}");
    reads_own_data(&ContentStore::from_connections(&s.dir, vec![(Db::Bible, first), (Db::Studio, studio())], false));

    // Refused by the check in the background.
    let late = conns(&split);
    assert_eq!(super::attach_open_data(&late, &s.dir, BUILD, None, true).unwrap(), super::OpenData::Pending);
    let store = ContentStore::from_connections(&s.dir, vec![(Db::Bible, late), (Db::Studio, studio())], false);
    reads_own_data(&store);
    store.open_pending.store(true, std::sync::atomic::Ordering::SeqCst);
    assert!(!store.verify_open_data().unwrap());
    assert!(store.open_data_error().is_some_and(|e| e.contains("[open:invalid]")), "{:?}", store.open_data_error());
    reads_own_data(&store);

    // No package at all.
    std::fs::remove_file(&pkg).unwrap();
    let none = conns(&split);
    assert!(matches!(super::attach_open_data(&none, &s.dir, BUILD, None, false).unwrap(), super::OpenData::Refused(_)));
    reads_own_data(&ContentStore::from_connections(&s.dir, vec![(Db::Bible, none), (Db::Studio, studio())], false));
    let _ = std::fs::remove_dir_all(&s.dir);
}
