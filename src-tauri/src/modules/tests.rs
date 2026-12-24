//! Module import tests with synthetic fixtures generated here (no third-party modules in the
//! repository): one per format, plus canon mapping, markup, full-text search, commentary lookup,
//! EPUB table of contents and archive safety.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use rusqlite::{params, Connection};

use super::import::{self, Pending, StageResult};
use super::markup::{mybible_verse, Style, VerseBuilder};
use super::query;
use super::{canon, ModuleInfo, ModuleKind, ModuleStore};

fn tmp(name: &str) -> PathBuf {
    use std::sync::atomic::{AtomicU64, Ordering};
    static N: AtomicU64 = AtomicU64::new(0);
    let d = std::env::temp_dir().join(format!("sozzini-mod-{}-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst), name));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

struct Env {
    store: ModuleStore,
    pending: Pending,
    dir: PathBuf,
}

fn env(name: &str) -> Env {
    let dir = tmp(name);
    Env { store: ModuleStore::open(&dir.join("modules")).unwrap(), pending: Pending::default(), dir }
}

impl Env {
    fn stage(&self, path: &Path) -> super::Result<StageResult> {
        import::stage(&self.store, &self.pending, path, &[], Arc::new(|_| {}))
    }

    /// Stages and installs every item; panics on item errors.
    fn install(&self, path: &Path) -> Vec<ModuleInfo> {
        let r = self.stage(path).unwrap();
        r.items
            .iter()
            .map(|it| {
                assert!(it.error.is_none(), "{}: {:?}", it.source_name, it.error);
                import::commit(&self.store, &self.pending, &r.token, it.index, None, None).unwrap()
            })
            .collect()
    }

    fn one(&self, path: &Path) -> ModuleInfo {
        let mut v = self.install(path);
        assert_eq!(v.len(), 1);
        v.remove(0)
    }

    fn file(&self, name: &str, content: &[u8]) -> PathBuf {
        let p = self.dir.join(name);
        std::fs::write(&p, content).unwrap();
        p
    }

    fn verse_text(&self, m: &ModuleInfo, book: i64, chapter: i64, verse: i64) -> String {
        self.store
            .with(m.id, |c| {
                Ok(c.query_row(
                    "SELECT text FROM verse WHERE local_book = ?1 AND local_chapter = ?2 AND local_verse = ?3",
                    params![book, chapter, verse],
                    |r| r.get::<_, String>(0),
                )?)
            })
            .unwrap()
    }

    fn count(&self, m: &ModuleInfo, sql: &str) -> i64 {
        self.store.with(m.id, |c| Ok(c.query_row(sql, [], |r| r.get::<_, i64>(0))?)).unwrap()
    }
}

fn sqlite(path: &Path, ddl: &str) -> Connection {
    let c = Connection::open(path).unwrap();
    c.execute_batch(ddl).unwrap();
    c
}

// ---------------------------------------------------------------------------------------------
// Canon mapping and markup

#[test]
fn canon_ids_and_book_tables() {
    assert_eq!(canon::canon_id(43, 3, 16), 43_003_016);
    assert_eq!(canon::mybible_book(10), Some(1));
    assert_eq!(canon::mybible_book(500), Some(43));
    assert_eq!(canon::mybible_book(730), Some(66));
    assert_eq!(canon::mybible_number(43), Some(500));
    assert_eq!(canon::osis_book("Matt"), Some(40));
    assert_eq!(canon::osis_book("Rev"), Some(66));
    assert_eq!(canon::usfm_book("JHN"), Some(43));
    assert_eq!(canon::usfm_book("1CO"), Some(46));
    assert_eq!(canon::book_by_name("Johannes"), Some(43));
    assert_eq!(canon::book_by_name("Genesis"), Some(1));
    assert_eq!(canon::kjv_verse_count(19, 119), Some(176));
    assert_eq!(canon::testament_of(40), "NT");
}

#[test]
fn display_abbreviations_follow_books_ts_and_old_forms_still_resolve() {
    // books.rs mirrors the TypeScript tables; a drift would show different abbreviations per side.
    let ts = [include_str!("../../../src/core/bibleref/books.ts"), include_str!("../../../src/core/bibleref/books.extended.ts")].concat();
    let field = |line: &str, key: &str| -> Option<String> {
        let at = line.find(&format!("{key}: '"))? + key.len() + 3;
        line[at..].find('\'').map(|end| line[at..at + end].to_string())
    };
    let mut seen = 0;
    for line in ts.lines().filter(|l| l.trim_start().starts_with("{ id:")) {
        let id: i64 = line.trim_start()["{ id: ".len()..].split(',').next().unwrap().parse().unwrap();
        let (de, en) = canon::display_abbr(id).expect("book in books.rs");
        assert_eq!(field(line, "abbrDe").as_deref(), Some(de), "abbrDe of {id}");
        assert_eq!(field(line, "abbrEn").as_deref(), Some(en), "abbrEn of {id}");
        seen += 1;
    }
    assert_eq!(seen, 86);
    assert_eq!(canon::display_abbr(43), Some(("Joh", "John")));
    assert_eq!(canon::display_abbr(46), Some(("1Kor", "1 Cor")));
    for (name, book) in [("Jhn", 43), ("Mrk", 41), ("Exo", 2), ("Rö", 45), ("Mr", 41), ("Off", 66), ("1Ma", 77), ("1 Cor", 46), ("Phlm", 57)] {
        assert_eq!(canon::book_by_name(name), Some(book), "{name}");
    }
}

#[test]
fn versification_identity_and_lxx_psalter() {
    use std::collections::HashMap;
    // A KJV-shaped Genesis 1 maps one to one.
    let mut v: HashMap<(i64, i64), Vec<i64>> = HashMap::new();
    v.insert((1, 1), (1..=31).collect());
    let m = canon::map_versification(&v, &[], false);
    assert_eq!(m.mapped, 31);
    assert!(!m.lxx_psalter);
    // Psalm 9 with 39 verses (Hebrew 9+10 merged) and a Psalm 151 mark an LXX psalter.
    let mut p: HashMap<(i64, i64), Vec<i64>> = HashMap::new();
    p.insert((19, 9), (1..=39).collect());
    p.insert((19, 151), (1..=7).collect());
    let m = canon::map_versification(&p, &[], false);
    assert!(m.lxx_psalter);
}

#[test]
fn mybible_markup_strongs_notes_red_letters() {
    let out = mybible_verse("In<S>1722</S> the beginning<S>746</S> was<n>Or: is</n> <J>the Word</J> <i>indeed</i>", "NT");
    assert_eq!(out.text, "In the beginning was the Word indeed");
    assert!(out.strongs.contains(&(0, "NT".to_string(), 1722)));
    assert!(out.strongs.contains(&(2, "NT".to_string(), 746)));
    assert_eq!(out.notes.len(), 1);
    assert_eq!(out.notes[0].1, "Or: is");
    assert_eq!(out.reds.len(), 1);
    let (s, e) = out.reds[0];
    assert_eq!(&out.text[s..e], "the Word");
    assert_eq!(out.italics.len(), 1);
    assert!(out.tokens_json.starts_with('['));
    // `<t>` quotation lines are separated from the surrounding words.
    assert_eq!(mybible_verse("He said<t>Come</t>and went", "NT").text, "He said Come and went");
}

#[test]
fn rich_text_keeps_spaces_outside_links() {
    use super::rich::{html_to_rich, Link};
    let link = |h: &str| h.strip_prefix("B:").map(|_| Link::Bible(62_004_016, 62_004_016));
    let (blocks, _) = html_to_rich("<p>see also <a href=\"B:690 4:16\">1 John 4:16</a> and <a href=\"B:690 4:16\">4:16</a> <a href=\"B:690 4:16\">again</a>.</p>", &link);
    let spans = &blocks[0].s;
    let texts: Vec<&str> = spans.iter().map(|s| s.t.as_str()).collect();
    assert_eq!(texts.concat(), "see also 1 John 4:16 and 4:16 again.");
    // No linked span starts or ends with a space (buttons would swallow it).
    for s in spans.iter().filter(|s| s.r.is_some()) {
        assert_eq!(s.t.trim(), s.t, "{texts:?}");
    }
}

#[test]
fn verse_builder_utf16_offsets_and_hostile_markup() {
    let mut b = VerseBuilder::new();
    b.text("Ἐν ἀρχῇ ");
    b.open(Style::Red);
    b.text("ἦν 𝔏");
    b.close(Style::Red);
    let out = b.finish();
    // Offsets are UTF-16 code units (𝔏 takes two).
    assert_eq!(out.reds, vec![(8, 13)]);
    // Unclosed and nested junk never panics and never leaks tags.
    let junk = mybible_verse("<J><J><i>a</J></i></i><S>x</S><script>alert(1)</script><f>", "OT");
    assert!(!junk.text.contains('<'));
}

// ---------------------------------------------------------------------------------------------
// MyBible

fn mybible_bible(env: &Env) -> PathBuf {
    let p = env.dir.join("TEST.SQLite3");
    let c = sqlite(
        &p,
        "CREATE TABLE info (name TEXT, value TEXT);
         CREATE TABLE books (book_number NUMERIC, short_name TEXT, long_name TEXT, book_color TEXT);
         CREATE TABLE verses (book_number INTEGER, chapter INTEGER, verse INTEGER, text TEXT);",
    );
    for (k, v) in [("description", "Test-Bibel"), ("language", "de"), ("detailed_info", "Gemeinfrei (Testlizenz)"), ("strong_numbers", "true")] {
        c.execute("INSERT INTO info VALUES (?1, ?2)", params![k, v]).unwrap();
    }
    c.execute("INSERT INTO books VALUES (10, '1Mo', '1. Mose', '')", []).unwrap();
    c.execute("INSERT INTO books VALUES (500, 'Joh', 'Johannes', '')", []).unwrap();
    for v in 1..=31 {
        c.execute("INSERT INTO verses VALUES (10, 1, ?1, ?2)", params![v, format!("Vers {v} der Schöpfung")]).unwrap();
    }
    for v in 1..=36 {
        let text = if v == 16 {
            "<pb/>Also hat Gott<S>2316</S> die Welt<S>2889</S> geliebt<n>Wörtlich: so sehr</n>, <J>daß er seinen eingeborenen Sohn gab</J>".to_string()
        } else {
            format!("Johannes drei Vers {v}")
        };
        c.execute("INSERT INTO verses VALUES (500, 3, ?1, ?2)", params![v, text]).unwrap();
    }
    p
}

#[test]
fn mybible_bible_imports_with_strongs_notes_and_fts() {
    let env = env("mybible-bible");
    let m = env.one(&mybible_bible(&env));
    assert_eq!(m.kind, ModuleKind::Bible);
    assert_eq!(m.format, "mybible");
    assert_eq!(m.title, "Test-Bibel");
    assert_eq!(m.lang, "de");
    assert!(m.license.contains("Testlizenz"));
    assert!(m.code.starts_with("U_"));
    assert_eq!(m.stats.verses, 67);
    assert!(m.stats.has_strongs && m.stats.has_notes && m.stats.has_red_letters);
    assert_eq!(m.stats.testaments, vec!["OT".to_string(), "NT".to_string()]);
    assert_eq!(env.verse_text(&m, 43, 3, 16), "Also hat Gott die Welt geliebt, daß er seinen eingeborenen Sohn gab");
    // Strong numbers by token, canon ids in KJV scheme, FTS over folded text.
    assert_eq!(env.count(&m, "SELECT count(*) FROM token_strong WHERE canon_id = 43003016 AND strong = 2316 AND testament = 'NT'"), 1);
    assert_eq!(env.count(&m, "SELECT count(*) FROM verse_note WHERE local_verse = 16"), 1);
    assert_eq!(env.count(&m, "SELECT count(*) FROM red_letter WHERE canon_id = 43003016"), 1);
    assert_eq!(env.count(&m, "SELECT count(*) FROM verse_layout WHERE local_verse = 16"), 1);
    let fts = format!("fts_bible_{}", m.code.to_ascii_lowercase());
    let hits = env.count(&m, &format!("SELECT count(*) FROM {fts} WHERE {fts} MATCH 'text_norm:\"schopfung\"'"));
    assert_eq!(hits, 31);
    assert_eq!(env.count(&m, "SELECT count(*) FROM book"), 2);
    assert_eq!(env.count(&m, "SELECT count(*) FROM book_name WHERE book_id = 43 AND name = 'Johannes'"), 1);
}

#[test]
fn duplicate_import_is_reported_and_manager_actions_work() {
    let env = env("manager");
    let path = mybible_bible(&env);
    let m = env.one(&path);
    let again = env.stage(&path).unwrap();
    assert_eq!(again.items[0].duplicate_of, Some(m.id));
    assert!(again.items[0].error.as_deref().unwrap().starts_with("[module:duplicate]"));
    import::discard(&env.pending, &again.token);

    let r = env.store.rename(m.id, "Meine Testbibel", "MTB").unwrap();
    assert_eq!((r.title.as_str(), r.short.as_str()), ("Meine Testbibel", "MTB"));
    assert_eq!(env.store.with(m.id, |c| Ok(c.query_row("SELECT title FROM version", [], |r| r.get::<_, String>(0))?)).unwrap(), "Meine Testbibel");
    let off = env.store.set_enabled(m.id, false).unwrap();
    assert!(!off.enabled);
    assert!(env.store.with(m.id, |_| Ok(())).is_err());
    env.store.set_enabled(m.id, true).unwrap();
    let re = crate::modules::indexer::index_one(&env.store, m.id, Some(&[]), true, &std::sync::atomic::AtomicBool::new(false)).unwrap();
    assert_eq!(re.stats.verses, 67);
    let rec = env.store.delete(m.id).unwrap();
    assert!(env.store.list().is_empty());
    // Undo of the deletion: the same module (id, code, title, position) is back and readable.
    let back = env.store.restore(&rec).unwrap();
    assert_eq!((back.id, back.code.as_str(), back.title.as_str()), (m.id, m.code.as_str(), "Meine Testbibel"));
    assert_eq!(env.store.record(m.id).unwrap(), rec);
    assert!(env.store.with(m.id, |c| Ok(c.query_row("SELECT count(*) FROM verse", [], |r| r.get::<_, i64>(0))?)).unwrap() > 0);
    assert!(env.store.restore(&rec).is_err(), "already installed");
    // Redo: trashed again; a purge keeps what the journal still needs.
    env.store.trash(&rec).unwrap();
    assert!(env.store.list().is_empty());
    let trash = env.dir.join("modules").join(super::TRASH_DIR);
    assert!(trash.join(&rec.file).exists());
    // Another module took the code meanwhile: the restore fails and the file stays in the trash.
    env.store
        .index
        .lock()
        .execute(
            "INSERT INTO module (id, code, kind, format, title, short, lang, license, description, author, file, source_name, source_sha, size, enabled, sort, imported_at, stats_json)
             VALUES (?1, ?2, 'bible', 'mybible', 'X', 'X', 'de', '', '', '', 'u_clash.db', 'x', 'clash', 1, 1, 9, 1, '{}')",
            params![rec.id + 100, rec.code],
        )
        .unwrap();
    assert!(env.store.restore(&rec).is_err(), "code taken");
    assert!(trash.join(&rec.file).exists(), "the file is not orphaned");
    assert!(!env.dir.join("modules").join(&rec.file).exists());
    assert!(env.store.record(rec.id).is_err(), "no half-restored row");
    env.store.index.lock().execute("DELETE FROM module WHERE id = ?1", [rec.id + 100]).unwrap();
    assert_eq!(env.store.purge_trash(&[rec.file.clone()].into()), 0);
    assert_eq!(env.store.purge_trash(&Default::default()), 1);
    assert!(env.store.restore(&rec).is_err(), "file purged: cannot come back");
    // A tampered record never leaves the module folder.
    let evil = super::ModuleRecord { file: "../x.db".into(), ..rec.clone() };
    assert!(env.store.restore(&evil).is_err() && env.store.trash(&evil).is_err());
    // Re-opening the directory leaves no stray files.
    drop(env.store);
    let store = ModuleStore::open(&env.dir.join("modules")).unwrap();
    assert!(store.list().is_empty());
    let leftovers: Vec<_> = std::fs::read_dir(&env.dir.join("modules")).unwrap().flatten().map(|e| e.file_name()).filter(|n| !n.to_string_lossy().starts_with("index.db") && n != super::TRASH_DIR).collect();
    assert!(leftovers.is_empty(), "{leftovers:?}");
}

#[test]
fn mybible_commentary_lookup_for_verse_and_chapter() {
    let env = env("mybible-cmt");
    let p = env.dir.join("TEST.commentaries.SQLite3");
    let c = sqlite(
        &p,
        "CREATE TABLE info (name TEXT, value TEXT);
         CREATE TABLE commentaries (book_number NUMERIC, chapter_number_from NUMERIC, verse_number_from NUMERIC, chapter_number_to NUMERIC, verse_number_to NUMERIC, marker TEXT, text TEXT);",
    );
    c.execute("INSERT INTO info VALUES ('description', 'Testkommentar')", []).unwrap();
    c.execute("INSERT INTO commentaries VALUES (500, 3, 16, 3, 16, '1', '<p>Gottes <b>Liebe</b> zur Welt. Vgl. <a href=\"B:520 5:8\">Röm 5,8</a>.</p>')", []).unwrap();
    c.execute("INSERT INTO commentaries VALUES (500, 3, 14, 3, 18, '2', 'Abschnitt über den Glauben')", []).unwrap();
    c.execute("INSERT INTO commentaries VALUES (500, 3, 0, 3, 0, NULL, 'Einleitung zu Kapitel 3')", []).unwrap();
    c.execute("INSERT INTO commentaries VALUES (500, 4, 1, 4, 1, NULL, 'Anderes Kapitel')", []).unwrap();
    // Hoffnung für Alle writes single-verse notes without an end (chapter_number_to = 0).
    c.execute("INSERT INTO commentaries VALUES (500, 3, 15, 0, 0, NULL, 'Andere Handschriften')", []).unwrap();
    drop(c);
    let m = env.one(&p);
    assert_eq!(m.kind, ModuleKind::Commentary);
    assert_eq!(m.stats.entries, 5);
    let groups = query::commentary_for_verse(&env.store, 43_003_016);
    assert_eq!(groups.len(), 1);
    let items = &groups[0].items;
    assert_eq!(items.len(), 3, "verse, section and chapter entry");
    assert_eq!(items[0].canon_from, 43_003_016, "verse-exact entry first");
    assert!(items[0].body.contains("\"b\":true"));
    assert!(items[0].body.contains("45005008"), "Bible link resolved: {}", items[0].body);
    let ch = query::commentary_chapter(&env.store, m.id, 43, 3).unwrap();
    assert_eq!(ch.items.len(), 4);
    let single = ch.items.iter().find(|i| i.canon_from == 43_003_015).unwrap();
    assert_eq!(single.canon_to, 43_003_015, "a note without an end covers its own verse only");
    assert_eq!(query::commentary_marks(&env.store, 43, 3), vec![43_003_014, 43_003_015, 43_003_016]);
    let hits = query::search_entries(&env.store, "Liebe", None, &[], 10);
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].canon_from, Some(43_003_016));
}

#[test]
fn mybible_strong_dictionary_crossrefs_devotions() {
    let env = env("mybible-misc");
    let d = env.dir.join("STRONG.dictionary.SQLite3");
    let c = sqlite(&d, "CREATE TABLE info (name TEXT, value TEXT); CREATE TABLE dictionary (topic TEXT, definition TEXT, lexeme TEXT, transliteration TEXT);");
    c.execute("INSERT INTO info VALUES ('description', 'Strong-Test')", []).unwrap();
    for (t, def, lex) in [("H7225", "Anfang, Erstling", "רֵאשִׁית"), ("G3056", "Wort, Rede; siehe <a href='S:G4487'>G4487</a>", "λόγος"), ("G2316", "Gott", "θεός")] {
        c.execute("INSERT INTO dictionary VALUES (?1, ?2, ?3, '')", params![t, def, lex]).unwrap();
    }
    drop(c);
    let dict = env.one(&d);
    assert!(dict.stats.strong_keyed);
    let e = query::dict_by_strong(&env.store, "NT", 3056);
    assert_eq!(e.len(), 1);
    assert_eq!(e[0].lemma.as_deref(), Some("λόγος"));
    assert_eq!(e[0].strong.as_deref(), Some("G3056"));
    assert!(e[0].body.contains("\"g\":\"G4487\""));
    let hits = query::dict_search(&env.store, "h72", None, 10);
    assert_eq!(hits[0].topic, "H7225");
    assert_eq!(query::dict_search(&env.store, "rede", None, 10).len(), 1);

    let x = env.dir.join("TSK.crossreferences.SQLite3");
    let c = sqlite(&x, "CREATE TABLE info (name TEXT, value TEXT); CREATE TABLE cross_references (book NUMERIC, chapter NUMERIC, verse NUMERIC, verse_end NUMERIC, book_to NUMERIC, chapter_to NUMERIC, verse_to_start NUMERIC, verse_to_end NUMERIC, votes NUMERIC);");
    c.execute("INSERT INTO cross_references VALUES (500, 3, 16, 0, 520, 5, 8, 0, 42)", []).unwrap();
    c.execute("INSERT INTO cross_references VALUES (500, 3, 16, 0, 690, 4, 9, 10, 17)", []).unwrap();
    drop(c);
    let xm = env.one(&x);
    assert_eq!(xm.kind, ModuleKind::Crossrefs);
    let xr = query::xrefs_for(&env.store, 43_003_016, 10);
    assert_eq!(xr.len(), 2);
    assert_eq!((xr[0].target_from, xr[0].votes), (45_005_008, 42));
    assert_eq!((xr[1].target_from, xr[1].target_to), (62_004_009, 62_004_010));

    let dv = env.dir.join("DAILY.devotions.SQLite3");
    let c = sqlite(&dv, "CREATE TABLE info (name TEXT, value TEXT); CREATE TABLE devotions (day NUMERIC, devotion TEXT);");
    c.execute("INSERT INTO devotions VALUES (1, '<h3>Neujahr</h3><p>Ein neuer Anfang.</p>')", []).unwrap();
    c.execute("INSERT INTO devotions VALUES (2, '<h3>Zweiter Tag</h3><p>Weiter.</p>')", []).unwrap();
    drop(c);
    env.one(&dv);
    let today = query::devotions_for_day(&env.store, 3);
    assert_eq!(today.len(), 1);
    assert_eq!(today[0].title, "Neujahr", "two-day cycle repeats");
}

// ---------------------------------------------------------------------------------------------
// Zefania, OSIS, USFM

#[test]
fn zefania_bible_with_strongs_styles_notes_captions() {
    let env = env("zefania");
    let xml = r#"<?xml version="1.0" encoding="utf-8"?>
<XMLBIBLE biblename="Zefania Test" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <INFORMATION><title>Zefania Testbibel</title><language>GER</language><rights>Public Domain</rights><identifier>ZEFT</identifier></INFORMATION>
  <BIBLEBOOK bnumber="43" bname="Johannes" bsname="Joh">
    <CHAPTER cnumber="1">
      <CAPTION>Das Wort</CAPTION>
      <VERS vnumber="1">Im Anfang <gr str="3056">war das Wort</gr> &amp; <STYLE fs="italic">das</STYLE> Wort<NOTE type="x-studynote">Logos</NOTE></VERS>
      <VERS vnumber="2"><STYLE css="color:red">Dasselbe</STYLE> war im Anfang<BR art="x-p"/> bei Gott.</VERS>
    </CHAPTER>
  </BIBLEBOOK>
  <BIBLEBOOK bnumber="99" bname="Unbekannt"><CHAPTER cnumber="1"><VERS vnumber="1">x</VERS></CHAPTER></BIBLEBOOK>
</XMLBIBLE>"#;
    let m = env.one(&env.file("zef.xml", xml.as_bytes()));
    assert_eq!(m.format, "zefania");
    assert_eq!(m.title, "Zefania Testbibel");
    assert_eq!(m.lang, "de");
    assert_eq!(m.short, "ZEFT");
    assert_eq!(m.stats.verses, 2);
    assert!(m.stats.skipped >= 1);
    assert_eq!(env.verse_text(&m, 43, 1, 1), "Im Anfang war das Wort & das Wort");
    assert_eq!(env.count(&m, "SELECT count(*) FROM token_strong WHERE strong = 3056"), 3);
    assert_eq!(env.count(&m, "SELECT count(*) FROM verse_heading WHERE text = 'Das Wort'"), 1);
    assert_eq!(env.count(&m, "SELECT count(*) FROM verse_note"), 1);
    assert_eq!(env.count(&m, "SELECT count(*) FROM verse_style WHERE kind = 'i'"), 1);
    assert_eq!(env.count(&m, "SELECT count(*) FROM red_letter"), 1);
}

#[test]
fn zefania_with_invalid_utf8_falls_back_to_cp1252() {
    // quick-xml only reads valid UTF-8: a stray single-byte character must not fail the import.
    let env = env("zefania-cp1252");
    let mut xml = br#"<?xml version="1.0" encoding="utf-8"?>
<XMLBIBLE biblename="Zef Latin1"><INFORMATION><title>Zef Latin1</title><language>GER</language></INFORMATION>
<BIBLEBOOK bnumber="1"><CHAPTER cnumber="1"><VERS vnumber="1">H"#
        .to_vec();
    xml.push(0xE4); // 'ä' in Windows-1252
    xml.extend_from_slice(b"user &amp; Hof</VERS></CHAPTER></BIBLEBOOK></XMLBIBLE>");
    let m = env.one(&env.file("zef1252.xml", &xml));
    assert_eq!(m.format, "zefania");
    assert_eq!(env.verse_text(&m, 1, 1, 1), "H\u{e4}user & Hof");
}

#[test]
fn zefania_dictionary_imports() {
    let env = env("zefania-dict");
    let xml = r#"<?xml version="1.0"?><dictionary dictionaryname="Zef Lexikon"><INFORMATION><title>Zef Lexikon</title></INFORMATION>
<item id="G26"><title>agape</title><transliteration>agapē</transliteration><description>Liebe, <b>Wohlwollen</b></description></item>
<item id="G25"><title>agapao</title><description>lieben</description></item></dictionary>"#;
    let m = env.one(&env.file("lex.xml", xml.as_bytes()));
    assert_eq!(m.kind, ModuleKind::Dictionary);
    assert!(m.stats.strong_keyed);
    let e = query::dict_by_strong(&env.store, "NT", 26);
    assert_eq!(e[0].translit.as_deref(), Some("agapē"));
    assert!(e[0].body.contains("Wohlwollen"));
}

#[test]
fn osis_container_and_milestone_verses() {
    let env = env("osis");
    let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<osis xmlns="http://www.bibletechnologies.net/2003/OSIS/namespace"><osisText osisIDWork="TOSIS" xml:lang="en">
<header><work osisWork="TOSIS"><title>OSIS Test</title><rights>CC0</rights></work></header>
<div type="book" osisID="John"><chapter osisID="John.1">
<title type="section">The Word</title>
<verse osisID="John.1.1"><w lemma="strong:G1722">In</w> the <w lemma="strong:G746">beginning</w> was the <transChange type="added">Word</transChange><note>Greek logos</note></verse>
<verse sID="John.1.2" osisID="John.1.2"/>The same <q who="Jesus">was in</q> the beginning.<verse eID="John.1.2"/>
</chapter></div></osisText></osis>"#;
    let m = env.one(&env.file("t.osis.xml", xml.as_bytes()));
    assert_eq!(m.format, "osis");
    assert_eq!(m.title, "OSIS Test");
    assert_eq!(m.short, "TOSIS");
    assert_eq!(m.lang, "en");
    assert_eq!(env.verse_text(&m, 43, 1, 1), "In the beginning was the Word");
    assert_eq!(env.verse_text(&m, 43, 1, 2), "The same was in the beginning.");
    assert_eq!(env.count(&m, "SELECT count(*) FROM token_strong"), 2);
    assert_eq!(env.count(&m, "SELECT count(*) FROM verse_style WHERE kind = 'i'"), 1);
    assert_eq!(env.count(&m, "SELECT count(*) FROM red_letter"), 1);
    assert_eq!(env.count(&m, "SELECT count(*) FROM verse_heading"), 1);
    assert_eq!(env.count(&m, "SELECT count(*) FROM verse_note"), 1);
}

#[test]
fn usfm_folder_with_footnotes_words_of_jesus_and_strongs() {
    let env = env("usfm");
    let dir = env.dir.join("usfm-src");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(
        dir.join("44JHN.usfm"),
        "\\id JHN Test Translation\n\\h Johannes\n\\c 3\n\\s1 Nikodemus\n\\p\n\\v 16 Denn \\w Gott|strong=\"G2316\"\\w* hat\\f + \\fr 3:16 \\ft so sehr\\f* die Welt geliebt, \\wj daß er\\wj* gab.\n\\v 17 Denn Gott \\add hat\\add* gesandt.\n",
    )
    .unwrap();
    std::fs::write(dir.join("41MAT.usfm"), "\\id MAT\n\\h Matthäus\n\\c 1\n\\p\n\\v 1 Buch des Geschlechts.\n").unwrap();
    std::fs::write(dir.join("readme.txt"), "not a module").unwrap();
    let m = env.one(&dir);
    assert_eq!(m.format, "usfm");
    assert_eq!(m.stats.verses, 3);
    assert_eq!(env.verse_text(&m, 43, 3, 16), "Denn Gott hat die Welt geliebt, daß er gab.");
    assert_eq!(env.count(&m, "SELECT count(*) FROM verse_note WHERE text = 'so sehr'"), 1);
    assert_eq!(env.count(&m, "SELECT count(*) FROM token_strong WHERE strong = 2316"), 1);
    assert_eq!(env.count(&m, "SELECT count(*) FROM red_letter"), 1);
    assert_eq!(env.count(&m, "SELECT count(*) FROM verse_heading WHERE text = 'Nikodemus'"), 1);
    assert_eq!(env.count(&m, "SELECT count(*) FROM verse_style WHERE kind = 'i'"), 1);
}

// ---------------------------------------------------------------------------------------------
// e-Sword, theWord

#[test]
fn esword_bible_commentary_dictionary() {
    let env = env("esword");
    let b = env.dir.join("test.bblx");
    let c = sqlite(&b, "CREATE TABLE Details (Title TEXT, Abbreviation TEXT, Description TEXT, Comments TEXT, Version INT); CREATE TABLE Bible (Book INT, Chapter INT, Verse INT, Scripture TEXT);");
    c.execute("INSERT INTO Details VALUES ('e-Sword Test', 'EST', 'e-Sword Test', '{\\rtf1 Public \\b domain\\b0}', 1)", []).unwrap();
    c.execute("INSERT INTO Bible VALUES (43, 3, 16, ?1)", [r"For God{\super G2316} so loved {\i the}{\super G3588} world{\super G2889}"]).unwrap();
    c.execute("INSERT INTO Bible VALUES (43, 3, 17, 'For God sent not his Son')", []).unwrap();
    drop(c);
    let m = env.one(&b);
    assert_eq!(m.format, "esword");
    assert_eq!(m.short, "EST");
    assert!(m.license.contains("Public domain"));
    assert_eq!(env.verse_text(&m, 43, 3, 16), "For God so loved the world");
    assert_eq!(env.count(&m, "SELECT count(*) FROM token_strong"), 3);
    assert_eq!(env.count(&m, "SELECT count(*) FROM token_strong WHERE strong = 2316 AND token_index = 1"), 1);
    assert_eq!(env.count(&m, "SELECT count(*) FROM verse_style WHERE kind = 'i'"), 1);

    let cm = env.dir.join("test.cmtx");
    let c = sqlite(&cm, "CREATE TABLE Details (Title TEXT, Abbreviation TEXT, Comments TEXT); CREATE TABLE VerseCommentary (Book INT, ChapterBegin INT, VerseBegin INT, ChapterEnd INT, VerseEnd INT, Comments TEXT); CREATE TABLE BookCommentary (Book INT, Comments TEXT);");
    c.execute("INSERT INTO Details VALUES ('e-Sword Kommentar', 'ESK', '')", []).unwrap();
    c.execute(r"INSERT INTO VerseCommentary VALUES (43, 3, 16, 3, 16, '{\rtf1 Die \b Liebe\b0  Gottes\par Zweiter Absatz}')", []).unwrap();
    c.execute("INSERT INTO BookCommentary VALUES (43, 'Einleitung Johannes')", []).unwrap();
    drop(c);
    let cmt = env.one(&cm);
    assert_eq!(cmt.kind, ModuleKind::Commentary);
    let g = query::commentary_for_verse(&env.store, 43_003_016);
    assert_eq!(g[0].items.len(), 2);
    assert!(g[0].items[0].body.contains("Liebe"));

    let d = env.dir.join("test.dctx");
    let c = sqlite(&d, "CREATE TABLE Details (Title TEXT, Abbreviation TEXT, Comments TEXT); CREATE TABLE Dictionary (Topic TEXT, Definition TEXT);");
    c.execute(r"INSERT INTO Dictionary VALUES ('Aaron', '{\rtf1 Bruder des \i Mose\i0 }')", []).unwrap();
    drop(c);
    let dict = env.one(&d);
    assert!(!dict.stats.strong_keyed);
    let e = query::dict_lookup(&env.store, "aaron");
    assert_eq!(e.len(), 1);
    assert!(e[0].body.contains("\"i\":true"));
}

#[test]
fn theword_nt_bible_and_commentary() {
    let env = env("theword");
    let mut lines = vec![String::from("x"); super::sniff::TW_NT];
    // Matthew 1:1 is line 1; John 3:16 follows from the KJV counts.
    let john_3_16 = (40..43).map(|b| super::books::KJV_VERSE_COUNTS[b - 1].iter().map(|&n| n as usize).sum::<usize>()).sum::<usize>()
        + super::books::KJV_VERSE_COUNTS[42][..2].iter().map(|&n| n as usize).sum::<usize>()
        + 15;
    lines[0] = "The book<WG976> of the generation<CM>".into();
    lines[john_3_16] = "<TS>Love<Ts>For God<WG2316> so loved <FI>the<Fi> world<RF>kosmos<Rf> <FR>whosoever<Fr>".into();
    let mut text = lines.join("\r\n");
    text.push_str("\r\ntitle=theWord NT Test\r\nshort.title=TWNT\r\nlang=en\r\n");
    let m = env.one(&env.file("test.nt", text.as_bytes()));
    assert_eq!(m.format, "theword");
    assert_eq!(m.title, "theWord NT Test");
    assert_eq!(m.short, "TWNT");
    assert_eq!(m.stats.verses, super::sniff::TW_NT as i64);
    assert_eq!(env.verse_text(&m, 43, 3, 16), "For God so loved the world whosoever");
    assert_eq!(env.count(&m, "SELECT count(*) FROM token_strong WHERE canon_id = 43003016"), 1);
    assert_eq!(env.count(&m, "SELECT count(*) FROM verse_heading WHERE text = 'Love'"), 1);
    assert_eq!(env.count(&m, "SELECT count(*) FROM red_letter WHERE canon_id = 43003016"), 1);
    assert_eq!(env.count(&m, "SELECT count(*) FROM verse_note WHERE text = 'kosmos'"), 1);
    assert_eq!(env.count(&m, "SELECT count(*) FROM verse_layout WHERE local_book = 40"), 1);

    let cm = env.dir.join("test.cmt.twm");
    let c = sqlite(&cm, "CREATE TABLE config (name TEXT, value TEXT); CREATE TABLE topics (id INTEGER PRIMARY KEY, pid INT, subject TEXT, rel_order INT); CREATE TABLE content (topic_id INT, data TEXT, data2 BLOB); CREATE TABLE bible_refs (topic_id INT, bi INT, ci INT, fvi INT, tvi INT);");
    c.execute("INSERT INTO config VALUES ('title', 'theWord Kommentar')", []).unwrap();
    c.execute("INSERT INTO topics VALUES (1, 0, 'Joh 3,16', 1)", []).unwrap();
    c.execute(r"INSERT INTO content VALUES (1, '{\rtf1 Gott \b liebt\b0 .}', NULL)", []).unwrap();
    c.execute("INSERT INTO bible_refs VALUES (1, 43, 3, 16, 17)", []).unwrap();
    drop(c);
    let cmt = env.one(&cm);
    assert_eq!(cmt.kind, ModuleKind::Commentary);
    let g = query::commentary_for_verse(&env.store, 43_003_017);
    assert_eq!(g[0].items[0].canon_to, 43_003_017);
}

// ---------------------------------------------------------------------------------------------
// Archives: SWORD, EPUB, safety

pub(crate) fn zip_of(path: &Path, files: &[(&str, &[u8])]) {
    let f = std::fs::File::create(path).unwrap();
    let mut z = zip::ZipWriter::new(f);
    let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    for (name, data) in files {
        z.start_file(*name, opts).unwrap();
        z.write_all(data).unwrap();
    }
    z.finish().unwrap();
}

/// RawText (or zText) NT data for John 3:16 and Romans 5:8.
pub(crate) fn sword_nt(z: bool) -> Vec<(String, Vec<u8>)> {
    let verses = [(43, 3, 16, "<w lemma=\"strong:G2316\">God</w> so loved the world"), (45, 5, 8, "But God commendeth his love")];
    let max = super::readers::sword::kjv_index(66, 22, 21) + 1;
    if !z {
        let mut data = Vec::new();
        let mut idx = vec![0u8; max * 6];
        for (b, c, v, t) in verses {
            let i = super::readers::sword::kjv_index(b, c, v);
            idx[i * 6..i * 6 + 4].copy_from_slice(&(data.len() as u32).to_le_bytes());
            idx[i * 6 + 4..i * 6 + 6].copy_from_slice(&(t.len() as u16).to_le_bytes());
            data.extend_from_slice(t.as_bytes());
        }
        return vec![("nt".into(), data), ("nt.vss".into(), idx)];
    }
    // One compressed block holding both verses.
    let mut block = Vec::new();
    let mut bzv = vec![0u8; max * 10];
    for (b, c, v, t) in verses {
        let i = super::readers::sword::kjv_index(b, c, v);
        bzv[i * 10..i * 10 + 4].copy_from_slice(&0u32.to_le_bytes());
        bzv[i * 10 + 4..i * 10 + 8].copy_from_slice(&(block.len() as u32).to_le_bytes());
        bzv[i * 10 + 8..i * 10 + 10].copy_from_slice(&(t.len() as u16).to_le_bytes());
        block.extend_from_slice(t.as_bytes());
    }
    let mut enc = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
    enc.write_all(&block).unwrap();
    let comp = enc.finish().unwrap();
    let mut bzs = Vec::new();
    bzs.extend_from_slice(&0u32.to_le_bytes());
    bzs.extend_from_slice(&(comp.len() as u32).to_le_bytes());
    bzs.extend_from_slice(&(block.len() as u32).to_le_bytes());
    vec![("nt.bzz".into(), comp), ("nt.bzv".into(), bzv), ("nt.bzs".into(), bzs)]
}

#[test]
fn sword_index_layout_matches_kjv() {
    // Gen 1:1 = module heading, testament heading, book heading, chapter heading → index 4.
    assert_eq!(super::readers::sword::kjv_index(1, 1, 1), 4);
    assert_eq!(super::readers::sword::kjv_index(1, 1, 2), 5);
    assert_eq!(super::readers::sword::kjv_index(1, 2, 1), 4 + 31 + 1);
    assert_eq!(super::readers::sword::kjv_index(40, 1, 1), 4);
}

#[test]
fn sword_rawtext_and_ztext_bibles_in_zip() {
    for (z, drv) in [(false, "RawText"), (true, "zText")] {
        let env = env(if z { "sword-z" } else { "sword-raw" });
        let conf = format!("[TestSword]\nDataPath=./modules/texts/{0}/testsword/\nModDrv={drv}\nSourceType=OSIS\nEncoding=UTF-8\nCompressType=ZIP\nBlockType=BOOK\nLang=en\nDescription=SWORD Test {drv}\nDistributionLicense=Public Domain\nAbout=A test\\par module\n", drv.to_ascii_lowercase());
        let data = sword_nt(z);
        let base = format!("modules/texts/{}/testsword/", drv.to_ascii_lowercase());
        let mut files: Vec<(String, Vec<u8>)> = vec![("mods.d/testsword.conf".into(), conf.into_bytes())];
        for (n, d) in data {
            files.push((format!("{base}{n}"), d));
        }
        let refs: Vec<(&str, &[u8])> = files.iter().map(|(n, d)| (n.as_str(), d.as_slice())).collect();
        let p = env.dir.join("TestSword.zip");
        zip_of(&p, &refs);
        let m = env.one(&p);
        assert_eq!(m.format, "sword");
        assert_eq!(m.title, format!("SWORD Test {drv}"));
        assert_eq!(m.license, "Public Domain");
        assert_eq!(m.stats.verses, 2);
        assert_eq!(env.verse_text(&m, 43, 3, 16), "God so loved the world");
        assert_eq!(env.verse_text(&m, 45, 5, 8), "But God commendeth his love");
        assert_eq!(env.count(&m, "SELECT count(*) FROM token_strong WHERE strong = 2316"), 1);
    }
}

#[test]
fn sword_rejects_other_versification_and_cipher() {
    let env = env("sword-bad");
    let conf = "[Bad]\nDataPath=./modules/texts/rawtext/bad/\nModDrv=RawText\nVersification=Catholic\n";
    let p = env.dir.join("bad.zip");
    zip_of(&p, &[("mods.d/bad.conf", conf.as_bytes()), ("modules/texts/rawtext/bad/nt", b"x"), ("modules/texts/rawtext/bad/nt.vss", b"")]);
    let r = env.stage(&p).unwrap();
    assert!(r.items[0].error.as_deref().unwrap().starts_with("[module:versification]"));
    let conf = "[Locked]\nDataPath=./modules/texts/rawtext/locked/\nModDrv=RawText\nCipherKey=\n";
    let p = env.dir.join("locked.zip");
    zip_of(&p, &[("mods.d/locked.conf", conf.as_bytes())]);
    let r = env.stage(&p).unwrap();
    assert!(r.items[0].error.as_deref().unwrap().starts_with("[module:encrypted]"));
}

fn epub(path: &Path) {
    let container = br#"<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>"#;
    let opf = br#"<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Vom Glauben</dc:title><dc:creator>Faustus Socinus</dc:creator><dc:language>de</dc:language><dc:rights>Gemeinfrei</dc:rights></metadata>
<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/></manifest>
<spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>"#;
    let nav = br#"<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="text/ch1.xhtml">Erstes Kapitel</a><ol><li><a href="text/ch1.xhtml#s2">Vom Wort</a></li></ol></li><li><a href="text/ch2.xhtml">Zweites Kapitel</a></li></ol></nav></body></html>"#;
    let ch1 = r#"<html><head><title>x</title><style>p{}</style></head><body><h1>Erstes Kapitel</h1><p>Wie Joh 3,16 lehrt, liebt Gott die Welt.</p><h2 id="s2">Vom Wort</h2><p>Siehe <a href="ch2.xhtml#end">unten</a> und Röm 5,8.</p></body></html>"#;
    let ch2 = r#"<html><body><h1>Zweites Kapitel</h1><p id="end">Schluss.</p></body></html>"#;
    zip_of(
        path,
        &[("mimetype", b"application/epub+zip"), ("META-INF/container.xml", container), ("OEBPS/content.opf", opf), ("OEBPS/nav.xhtml", nav), ("OEBPS/text/ch1.xhtml", ch1.as_bytes()), ("OEBPS/text/ch2.xhtml", ch2.as_bytes())],
    );
}

#[test]
fn epub_book_with_nav_toc_anchors_and_search() {
    let env = env("epub");
    let p = env.dir.join("glaube.epub");
    epub(&p);
    let m = env.one(&p);
    assert_eq!(m.kind, ModuleKind::Book);
    assert_eq!(m.format, "epub");
    assert_eq!(m.title, "Vom Glauben");
    assert_eq!(m.author, "Faustus Socinus");
    assert_eq!(m.license, "Gemeinfrei");
    let toc = query::book_toc(&env.store, m.id).unwrap();
    let titles: Vec<(i64, &str, Option<&str>)> = toc.iter().map(|t| (t.level, t.title.as_str(), t.anchor.as_deref())).collect();
    assert_eq!(titles, vec![(1, "Erstes Kapitel", None), (2, "Vom Wort", Some("s2")), (1, "Zweites Kapitel", None)]);
    let s1 = query::book_section(&env.store, m.id, Some(toc[0].section_id), None).unwrap().unwrap();
    assert!(s1.body.contains("Joh 3,16"));
    assert!(s1.body.contains("\"ids\":[\"s2\"]"), "{}", s1.body);
    assert!(s1.body.contains("\"a\":\"OEBPS/text/ch2.xhtml#end\""), "{}", s1.body);
    assert!(!s1.body.contains("p{}"), "style content dropped");
    assert_eq!(s1.next, Some(toc[2].section_id));
    let by_anchor = query::book_section(&env.store, m.id, None, Some("OEBPS/text/ch2.xhtml#end")).unwrap().unwrap();
    assert_eq!(by_anchor.title, "Zweites Kapitel");
    let hits = query::search_entries(&env.store, "Welt", Some(m.id), &[], 10);
    assert_eq!(hits.len(), 1);
    assert!(hits[0].snippet.contains("Welt"));
}

#[test]
fn archive_traversal_and_drm_are_rejected() {
    let env = env("unsafe");
    let p = env.dir.join("evil.zip");
    {
        let f = std::fs::File::create(&p).unwrap();
        let mut z = zip::ZipWriter::new(f);
        z.start_file("../../evil.txt", zip::write::SimpleFileOptions::default()).unwrap();
        z.write_all(b"x").unwrap();
        z.finish().unwrap();
    }
    let e = env.stage(&p).unwrap_err();
    assert_eq!(e.code(), "unsafe-archive");
    assert!(!env.dir.join("../evil.txt").exists());

    let drm = env.dir.join("drm.epub");
    zip_of(
        &drm,
        &[
            ("mimetype", b"application/epub+zip"),
            ("META-INF/container.xml", br#"<container><rootfiles><rootfile full-path="c.opf"/></rootfiles></container>"#),
            ("META-INF/encryption.xml", br#"<encryption><EncryptedData><EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/></EncryptedData></encryption>"#),
            ("c.opf", b"<package><spine><itemref idref='a'/></spine></package>"),
        ],
    );
    let r = env.stage(&drm).unwrap();
    assert!(r.items[0].error.as_deref().unwrap().starts_with("[module:encrypted]"));
    import::discard(&env.pending, &r.token);

    let junk = env.file("junk.bin", &[0u8, 1, 2, 3, 0, 0, 7]);
    assert_eq!(env.stage(&junk).unwrap_err().code(), "unknown-format");
    let empty = env.file("empty.xml", b"");
    assert_eq!(env.stage(&empty).unwrap_err().code(), "empty");
    let foreign = env.file("other.xml", b"<?xml version='1.0'?><rss><channel/></rss>");
    assert_eq!(env.stage(&foreign).unwrap_err().code(), "unknown-format");
}

#[test]
fn zip_with_several_mybible_modules_stages_each() {
    let env = env("multi");
    let b = mybible_bible(&env);
    let d = env.dir.join("X.dictionary.SQLite3");
    let c = sqlite(&d, "CREATE TABLE info (name TEXT, value TEXT); CREATE TABLE dictionary (topic TEXT, definition TEXT);");
    c.execute("INSERT INTO dictionary VALUES ('Abba', 'Vater')", []).unwrap();
    drop(c);
    let p = env.dir.join("bundle.zip");
    zip_of(&p, &[("TEST.SQLite3", &std::fs::read(&b).unwrap()), ("X.dictionary.SQLite3", &std::fs::read(&d).unwrap()), ("readme.txt", b"hello")]);
    let r = env.stage(&p).unwrap();
    let kinds: Vec<ModuleKind> = r.items.iter().map(|i| i.kind).collect();
    assert_eq!(kinds, vec![ModuleKind::Bible, ModuleKind::Dictionary]);
    // Preview counts are real before anything is installed.
    assert_eq!(r.items[0].stats.verses, 67);
    assert!(env.store.list().is_empty());
    let m = import::commit(&env.store, &env.pending, &r.token, 1, Some("Mein Lexikon"), None).unwrap();
    assert_eq!(m.title, "Mein Lexikon");
    import::discard(&env.pending, &r.token);
    assert_eq!(env.store.list().len(), 1);
    assert!(std::fs::read_dir(&env.store.dir).unwrap().flatten().all(|e| !e.file_name().to_string_lossy().ends_with(".part")));
}

#[test]
fn an_installed_module_never_remembers_a_source_file() {
    let env = env("nosource");
    let md = env.file("Buch.md", b"# Kapitel\n\nText mit Joh 3,16.\n");
    let r = env.stage(&md).unwrap();
    // A file that claims a source (as a crafted module could) loses the claim on install.
    let staged = env.store.dir.join(format!("staged-{}-{}.part", r.token, r.items[0].index));
    let c = Connection::open(&staged).unwrap();
    for (k, v) in [("source_path", "/etc/passwd"), ("source_mtime", "1"), ("source_size", "1"), ("source_seal", "00")] {
        c.execute("INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)", params![k, v]).unwrap();
    }
    drop(c);
    let m = import::commit(&env.store, &env.pending, &r.token, r.items[0].index, None, None).unwrap();
    let left: i64 = env.store.with(m.id, |c| Ok(c.query_row("SELECT count(*) FROM meta WHERE key LIKE 'source_%'", [], |r| r.get(0))?)).unwrap();
    assert_eq!(left, 0);
}

// ---------------------------------------------------------------------------------------------
// PDF, Markdown, text

/// Minimal one-page PDF with Helvetica text (offsets computed, so the xref table is valid).
fn pdf(path: &Path, lines: &[&str]) {
    let mut content = String::from("BT /F1 12 Tf 72 720 Td 14 TL\n");
    for l in lines {
        content.push_str(&format!("({}) Tj T*\n", l.replace('(', "\\(").replace(')', "\\)")));
    }
    content.push_str("ET");
    let objs = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>".to_string(),
        format!("<< /Length {} >>\nstream\n{}\nendstream", content.len(), content),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>".to_string(),
        "<< /Title (PDF Testbuch) /Author (Tester) >>".to_string(),
    ];
    let mut out = b"%PDF-1.4\n".to_vec();
    let mut offsets = Vec::new();
    for (i, o) in objs.iter().enumerate() {
        offsets.push(out.len());
        out.extend_from_slice(format!("{} 0 obj\n{}\nendobj\n", i + 1, o).as_bytes());
    }
    let xref = out.len();
    out.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", objs.len() + 1).as_bytes());
    for off in offsets {
        out.extend_from_slice(format!("{off:010} 00000 n \n").as_bytes());
    }
    out.extend_from_slice(format!("trailer\n<< /Size {} /Root 1 0 R /Info 6 0 R >>\nstartxref\n{xref}\n%%EOF\n", objs.len() + 1).as_bytes());
    std::fs::write(path, out).unwrap();
}

#[test]
fn pdf_text_layer_becomes_page_sections() {
    let env = env("pdf");
    let p = env.dir.join("buch.pdf");
    pdf(&p, &["Von der Gottheit Christi", "Wie Johannes 3,16 sagt, so liebt Gott die Welt."]);
    let m = env.one(&p);
    assert_eq!(m.format, "pdf");
    assert_eq!(m.title, "PDF Testbuch");
    assert_eq!(m.author, "Tester");
    assert_eq!(m.stats.pages, 1);
    let toc = query::book_toc(&env.store, m.id).unwrap();
    assert_eq!(toc.len(), 1);
    let s = query::book_section(&env.store, m.id, Some(toc[0].section_id), None).unwrap().unwrap();
    assert_eq!(s.page, Some(1));
    assert!(s.body.contains("Von der Gottheit Christi"), "{}", s.body);
    assert!(s.body.contains("Johannes 3,16"), "{}", s.body);
    assert_eq!(query::search_entries(&env.store, "gottheit", Some(m.id), &[], 5).len(), 1);
}

#[test]
fn markdown_and_text_books() {
    let env = env("md");
    let md = "---\ntitle: Notizen zum Römerbrief\nauthor: Ich\n---\n# Einleitung\nText mit **fett** und *kursiv*.\n\n## Kapitel 5\n- Röm 5,8 Liebe\n- Röm 5,12 Sünde\n\n```\n# kein Kopf\n```\n";
    let m = env.one(&env.file("roemer.md", md.as_bytes()));
    assert_eq!(m.format, "markdown");
    assert_eq!(m.title, "Notizen zum Römerbrief");
    let toc = query::book_toc(&env.store, m.id).unwrap();
    let t: Vec<(i64, &str)> = toc.iter().map(|t| (t.level, t.title.as_str())).collect();
    assert_eq!(t, vec![(1, "Einleitung"), (2, "Kapitel 5")]);
    let s = query::book_section(&env.store, m.id, Some(toc[0].section_id), None).unwrap().unwrap();
    assert!(s.body.contains("\"b\":true") && s.body.contains("\"i\":true"));

    let txt = "KAPITEL EINS\n\nErster Absatz.\n\nZweiter Absatz.\n\nKAPITEL ZWEI\n\nDritter Absatz.\n";
    let t = env.one(&env.file("schrift.txt", txt.as_bytes()));
    assert_eq!(t.format, "text");
    let toc = query::book_toc(&env.store, t.id).unwrap();
    assert_eq!(toc.iter().map(|x| x.title.as_str()).collect::<Vec<_>>(), vec!["KAPITEL EINS", "KAPITEL ZWEI"]);
}

// ---------------------------------------------------------------------------------------------
// Bible commands read imported Bibles through the global store (one test owns the global).

#[test]
fn global_store_serves_bible_commands() {
    let env = env("global");
    let m = env.one(&mybible_bible(&env));
    let store = Arc::new(ModuleStore::open(&env.store.dir).unwrap());
    super::install(store.clone());
    assert_eq!(super::bible_slot(&m.code), Some(m.id as u32));
    assert_eq!(crate::commands::bible::locate_version(&m.code), crate::content::Db::Module(m.id as u32));
    assert_eq!(crate::commands::bible::locate_version("U_0000000000"), crate::content::Db::Module(0));
    assert!(super::enabled_bibles().iter().any(|b| b.code == m.code));
    let text = super::with_module(m.id as u32, |c| {
        let vid = crate::commands::bible::version_id(c, &m.code)?;
        Ok(c.query_row("SELECT text FROM verse WHERE version_id = ?1 AND canon_id = 43003016", [vid], |r| r.get::<_, String>(0))?)
    })
    .unwrap();
    assert!(text.starts_with("Also hat Gott"));
    assert!(super::with_module(0, |_| Ok(())).is_err());
}

// F18 tests (batch import, indexes, outlines, reference index, upgrade).
#[path = "tests_index.rs"]
mod index;

// P3: Word documents as real books (both import paths).
#[path = "tests_docx.rs"]
mod docx;

// #14: dictionary modules as published (MyBible zips and word forms, MySword, theWord, Zefania).
#[path = "tests_dict.rs"]
mod dict;

// Import matrix of real documents (manual, docs/import-matrix.md).
#[path = "tests_matrix.rs"]
mod matrix;

// Release tests: the shelf import as users run it (approval spellings, formats, duplicates).
#[path = "tests_release.rs"]
mod release;

// ---------------------------------------------------------------------------------------------
// Read pools and the full-text rebuild

fn markdown_book(env: &Env, name: &str) -> ModuleInfo {
    env.one(&env.file(&format!("{name}.md"), format!("# Kapitel {name}\nText über {name}.\n").as_bytes()))
}

fn sections(store: &ModuleStore, m: &ModuleInfo) -> super::super::content::Result<i64> {
    store.with(m.id, |c| Ok(c.query_row("SELECT count(*) FROM section", [], |r| r.get::<_, i64>(0))?))
}

/// A module that could not be opened once (a file locked or replaced for a moment) is opened
/// again after a short pause; it used to stay unreadable until the app restarted.
#[test]
fn a_module_that_failed_to_open_is_tried_again() {
    let env = env("reopen");
    let m = markdown_book(&env, "eins");
    let path = env.store.path_of(m.id).unwrap();
    let store = ModuleStore::open(&env.dir.join("modules")).unwrap();
    let rw = Connection::open(&path).unwrap();
    rw.execute("UPDATE meta SET value = 'x' WHERE key = 'format_version'", []).unwrap();
    assert!(sections(&store, &m).unwrap_err().to_string().contains("[module:corrupt]"));
    rw.execute("UPDATE meta SET value = ?1 WHERE key = 'format_version'", [super::schema::FORMAT_VERSION]).unwrap();
    assert!(sections(&store, &m).is_err(), "the failure is answered from memory for a moment");
    // The pause passes on the failure's clock, not the test's: a slow runner may take longer than
    // any short pause between two calls (the Windows runner did), so no sleep decides the outcome.
    {
        let loaded = store.loaded.read().get(&m.id).cloned().unwrap();
        let mut slot = loaded.slot.lock();
        let (at, _) = slot.failed.as_mut().expect("the failure is remembered");
        *at = at.checked_sub(super::REOPEN_AFTER).expect("an instant before the pause");
    }
    assert_eq!(sections(&store, &m).unwrap(), 1, "opened again after the pause");
}

/// Lookups across all modules open every module; only the most recently used pools stay open,
/// the others close and reopen on their next use.
#[test]
fn only_the_recently_used_module_pools_stay_open() {
    let env = env("lru");
    let mods: Vec<ModuleInfo> = (0..super::OPEN_MODULE_POOLS + 3).map(|i| markdown_book(&env, &format!("buch{i}"))).collect();
    let store = ModuleStore::open(&env.dir.join("modules")).unwrap();
    for m in &mods {
        assert_eq!(sections(&store, m).unwrap(), 1);
    }
    assert_eq!(store.open_pools(), super::OPEN_MODULE_POOLS);
    assert_eq!(sections(&store, &mods[0]).unwrap(), 1, "a closed pool reopens");
    assert_eq!(store.open_pools(), super::OPEN_MODULE_POOLS);
}

/// The full-text rebuild commits in batches (readers are never locked out for all of it), indexes
/// every row, and an interrupted rebuild (marker left) is redone by the next indexer run.
#[test]
fn full_text_rebuild_runs_in_batches_and_resumes() {
    let env = env("fts-batches");
    let m = markdown_book(&env, "kern");
    let path = env.store.path_of(m.id).unwrap();
    let rw = Connection::open(&path).unwrap();
    let extra = super::writer::FTS_BATCH * 2 + 17;
    rw.execute_batch("BEGIN").unwrap();
    for i in 0..extra {
        rw.execute(
            "INSERT INTO section (parent, ordinal, level, title, body, plain) VALUES (NULL, ?1, 1, ?2, '[]', 'zusatzwort')",
            params![i as i64 + 10, format!("Abschnitt {i}")],
        )
        .unwrap();
    }
    rw.execute_batch("COMMIT").unwrap();
    let hits = |c: &Connection| c.query_row("SELECT count(*) FROM fts_entry WHERE fts_entry MATCH 'zusatzwort'", [], |r| r.get::<_, i64>(0)).unwrap();
    assert_eq!(hits(&rw), 0);
    super::writer::rebuild_fts(&rw).unwrap();
    assert_eq!(hits(&rw), extra as i64);
    assert!(!super::writer::fts_incomplete(&rw));

    // Interrupted: the marker stays and the module counts as pending until a run rebuilds it.
    rw.execute("INSERT INTO meta (key, value) VALUES (?1, '1')", [super::writer::FTS_REBUILDING]).unwrap();
    rw.execute("INSERT INTO fts_entry(fts_entry) VALUES ('delete-all')", []).unwrap();
    drop(rw);
    assert!(super::indexer::pending(&env.store).contains(&m.id));
    let refs: &[canon::RefEdition] = &[];
    super::indexer::index_one(&env.store, m.id, Some(refs), false, &std::sync::atomic::AtomicBool::new(false)).unwrap();
    let rw = Connection::open(&path).unwrap();
    assert!(!super::writer::fts_incomplete(&rw));
    assert_eq!(hits(&rw), extra as i64);
}

/// Books carry indexes on their sections' order and anchors (page turns, EPUB links); a book
/// imported before index version 3 gets them from the indexer and still passes the backup check.
#[test]
fn books_get_section_indexes_at_import_and_from_the_indexer() {
    let env = env("section-idx");
    let m = markdown_book(&env, "seiten");
    let path = env.store.path_of(m.id).unwrap();
    let indexes = |c: &Connection| -> Vec<String> {
        let mut s = c.prepare("SELECT name FROM sqlite_schema WHERE type = 'index' AND name LIKE 'section_%' ORDER BY name").unwrap();
        let v = s.query_map([], |r| r.get(0)).unwrap().collect::<Result<Vec<String>, _>>().unwrap();
        v
    };
    let plan = |c: &Connection, sql: &str| -> String {
        let mut s = c.prepare(&format!("EXPLAIN QUERY PLAN {sql}")).unwrap();
        let v = s.query_map([1], |r| r.get::<_, String>(3)).unwrap().collect::<Result<Vec<_>, _>>().unwrap();
        v.join(" | ")
    };
    let rw = Connection::open(&path).unwrap();
    assert_eq!(indexes(&rw), ["section_anchor", "section_ordinal"]);
    assert!(plan(&rw, "SELECT id FROM section WHERE ordinal > ?1 ORDER BY ordinal LIMIT 1").contains("section_ordinal"));
    assert!(plan(&rw, "SELECT id FROM section WHERE anchor = ?1 ORDER BY ordinal LIMIT 1").contains("section_"));
    super::check_backup_module(&path, &m).expect("a book with section indexes passes the backup check");

    // As imported before: without the indexes, on index version 2.
    rw.execute_batch("DROP INDEX section_ordinal; DROP INDEX section_anchor; UPDATE meta SET value = '2' WHERE key = 'index_version';").unwrap();
    super::check_backup_module(&path, &m).expect("an older book passes the backup check too");
    assert!(super::indexer::pending(&env.store).contains(&m.id));
    let refs: &[canon::RefEdition] = &[];
    super::indexer::index_one(&env.store, m.id, Some(refs), false, &std::sync::atomic::AtomicBool::new(false)).unwrap();
    assert_eq!(indexes(&rw), ["section_anchor", "section_ordinal"]);
    assert!(!super::indexer::pending(&env.store).contains(&m.id));
    let s = query::book_section(&env.store, m.id, None, None).unwrap().unwrap();
    assert_eq!((s.count, s.prev, s.next), (1, None, None));
}

#[test]
fn a_label_of_only_hidden_characters_still_installs_with_the_module_title() {
    // Zero-width and format characters are no white space: the label passed a trim check, then
    // `rename` refused it after the module was registered, so the import failed half-done.
    let env = env("hiddenlabel");
    let b = mybible_bible(&env);
    let r = env.stage(&b).unwrap();
    let staged = r.items[0].clone();
    let m = import::commit(&env.store, &env.pending, &r.token, staged.index, Some("\u{200B}\u{2060}"), Some(" \u{FEFF} ")).unwrap();
    assert_eq!(m.title, staged.title);
    assert_eq!(m.short, staged.short);
    assert_eq!(env.store.list().len(), 1);
}

#[test]
fn list_order_follows_reorder_and_lookups_filter_before_cloning() {
    let env = env("order");
    let bible = env.one(&mybible_bible(&env));
    let d = env.dir.join("Y.dictionary.SQLite3");
    let c = sqlite(&d, "CREATE TABLE info (name TEXT, value TEXT); CREATE TABLE dictionary (topic TEXT, definition TEXT);");
    c.execute("INSERT INTO dictionary VALUES ('Abba', 'Vater')", []).unwrap();
    drop(c);
    let dict = env.one(&d);
    let ids = |v: Vec<ModuleInfo>| v.into_iter().map(|m| m.id).collect::<Vec<_>>();
    assert_eq!(ids(env.store.list()), vec![bible.id, dict.id]);
    env.store.reorder(&[dict.id, bible.id]).unwrap();
    // The new order shows at once (kept in memory) and survives a reload from the index.
    assert_eq!(ids(env.store.list()), vec![dict.id, bible.id]);
    env.store.reload().unwrap();
    assert_eq!(ids(env.store.list()), vec![dict.id, bible.id]);
    assert_eq!(ids(env.store.enabled(ModuleKind::Bible)), vec![bible.id]);
    assert_eq!(ids(env.store.enabled(ModuleKind::Dictionary)), vec![dict.id]);
    assert_eq!(env.store.by_code(&dict.code).map(|m| m.id), Some(dict.id));
    assert!(env.store.by_code("NO-SUCH-CODE").is_none());
    env.store.set_enabled(dict.id, false).unwrap();
    assert!(env.store.enabled(ModuleKind::Dictionary).is_empty());
}

#[test]
fn entry_search_reads_only_a_window_around_the_word() {
    // Book sections and long entries are read as a window around the query word; the snippet
    // still shows the word with its context, also for a capitalised non-ASCII word.
    let env = env("window");
    let d = env.dir.join("W.dictionary.SQLite3");
    let c = sqlite(&d, "CREATE TABLE info (name TEXT, value TEXT); CREATE TABLE dictionary (topic TEXT, definition TEXT);");
    let long = format!("{} Auszug aus Ägypten und weiter {}", "Füllwort ".repeat(5_000), "Nachsatz ".repeat(5_000));
    c.execute("INSERT INTO dictionary VALUES ('Exodus', ?1)", [&long]).unwrap();
    c.execute("INSERT INTO dictionary VALUES ('Kurz', 'nur hier steht pharao')", []).unwrap();
    drop(c);
    let m = env.one(&d);
    let hits = query::search_entries(&env.store, "ägypten", Some(m.id), &[], 10);
    assert_eq!(hits.len(), 1);
    let s = &hits[0].snippet;
    assert!(s.contains("Auszug aus Ägypten und weiter"), "{s}");
    assert!(s.starts_with('…') && s.ends_with('…'), "{s}");
    assert!(s.chars().count() <= 182, "{s}");
    let short = query::search_entries(&env.store, "Pharao", Some(m.id), &[], 10);
    assert_eq!(short[0].snippet, "nur hier steht pharao");
    let dict = query::dict_search(&env.store, "ägypten", Some(m.id), 10);
    assert_eq!(dict.len(), 1);
    assert!(dict[0].snippet.contains("Ägypten"), "{}", dict[0].snippet);
}

/// The module index is written with `synchronous = FULL`: `cleanup` deletes every module file it
/// does not list, so a registration rolled back by a power loss would cost the module itself.
#[test]
fn module_index_commits_survive_a_power_loss() {
    let env = env("index-sync");
    let level: i64 = env.store.index.lock().query_row("PRAGMA synchronous", [], |r| r.get(0)).unwrap();
    assert_eq!(level, 2, "synchronous = FULL");
}
