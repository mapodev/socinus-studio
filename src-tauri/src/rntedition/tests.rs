//! Tests of the RNT reading edition: scope and limits, the guard, EPUB structure and well-formed
//! XHTML, the PDF, determinism and cancelling. The fixture tests run everywhere; the content tests
//! need the real package (`SOZZINI_CONTENT_DIR` or `content/`) and are skipped without it.

use std::collections::HashSet;
use std::io::{Cursor, Read};

use rusqlite::Connection;

use super::*;
use crate::content::ContentStore;

const SCHEMA: &str = "
CREATE TABLE version (id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, lang TEXT NOT NULL, title TEXT NOT NULL,
  license_text TEXT NOT NULL, attribution TEXT NOT NULL);
CREATE TABLE book (id INTEGER PRIMARY KEY, osis TEXT NOT NULL UNIQUE, name_de TEXT NOT NULL, name_en TEXT NOT NULL,
  abbr_de TEXT NOT NULL, abbr_en TEXT NOT NULL, testament TEXT NOT NULL, chapter_count INTEGER NOT NULL);
CREATE TABLE book_name (book_id INTEGER NOT NULL, lang TEXT NOT NULL, name TEXT NOT NULL, abbr TEXT NOT NULL, PRIMARY KEY (book_id, lang));
CREATE TABLE verse (version_id INTEGER NOT NULL, local_book INTEGER NOT NULL, local_chapter INTEGER NOT NULL, local_verse INTEGER NOT NULL,
  canon_id INTEGER NOT NULL, text TEXT NOT NULL, tokens_json TEXT NOT NULL, PRIMARY KEY (version_id, local_book, local_chapter, local_verse));
CREATE TABLE verse_heading (version_id INTEGER NOT NULL, local_book INTEGER NOT NULL, local_chapter INTEGER NOT NULL, local_verse INTEGER NOT NULL,
  ordinal INTEGER NOT NULL, kind TEXT NOT NULL, char_offset INTEGER NOT NULL, text TEXT NOT NULL, refs_json TEXT);
CREATE TABLE verse_layout (version_id INTEGER NOT NULL, local_book INTEGER NOT NULL, local_chapter INTEGER NOT NULL, local_verse INTEGER NOT NULL,
  char_offset INTEGER NOT NULL, style TEXT NOT NULL, starts INTEGER NOT NULL, stanza_before INTEGER NOT NULL);
CREATE TABLE verse_style (version_id INTEGER NOT NULL, local_book INTEGER NOT NULL, local_chapter INTEGER NOT NULL, local_verse INTEGER NOT NULL,
  ordinal INTEGER NOT NULL, kind TEXT NOT NULL, char_start INTEGER NOT NULL, char_end INTEGER NOT NULL, label TEXT);
CREATE TABLE verse_note (version_id INTEGER NOT NULL, local_book INTEGER NOT NULL, local_chapter INTEGER NOT NULL, local_verse INTEGER NOT NULL,
  ordinal INTEGER NOT NULL, char_offset INTEGER, kind TEXT NOT NULL, text TEXT NOT NULL, refs_json TEXT, kinds INTEGER NOT NULL DEFAULT 0, spans_json TEXT);
CREATE TABLE version_intro (version_id INTEGER NOT NULL, ordinal INTEGER NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, json TEXT NOT NULL);
INSERT INTO version_intro VALUES
  (3, 2, 'titelblatt', 'Titelblatt der Ausgabe von 1630', '{\"blocks\":[{\"type\":\"p\",\"text\":\"Das Neue Testament <1630>\",\"marks\":[],\"align\":\"center\"}]}'),
  (3, 1, 'vorwort', 'Vorwort', '{\"blocks\":[{\"type\":\"h2\",\"text\":\"Zur Ausgabe\"},{\"type\":\"p\",\"text\":\"Auf dem Titelblatt steht kein Übersetzer.\",\"marks\":[]},{\"type\":\"p\",\"text\":\"  \"}]}'),
  (1, 1, 'vorwort', 'Lutherbibel', '{\"blocks\":[{\"type\":\"p\",\"text\":\"Nicht dieses Vorwort.\"}]}');
INSERT INTO version VALUES (1, 'LUT1912', 'de', 'Luther 1912', 'PD', 'Luther'),
  (3, 'RNT1630', 'de', 'Das Neue Testament (Raków 1630)', 'Alle Rechte vorbehalten', 'Transkription: mapodev');
INSERT INTO book VALUES (40, 'Matt', 'Matthäus', 'Matthew', 'Mt', 'Matt', 'NT', 28), (42, 'Luke', 'Lukas', 'Luke', 'Lk', 'Luke', 'NT', 24),
  (43, 'John', 'Johannes', 'John', 'Joh', 'John', 'NT', 21), (62, '1John', '1. Johannes', '1 John', '1Joh', '1John', 'NT', 5);
INSERT INTO book_name VALUES (43, 'pl', 'Ewangelia Jana', 'J'), (62, 'pl', '1 List Jana', '1J');
";

/// The fixture: John 1–2 with headings, paragraphs, italics and notes (anchored, at the end and
/// unanchored), 1 John 1, and Matthew/Luke large enough to exceed the verse limit together.
fn library() -> Connection {
    let c = Connection::open_in_memory().unwrap();
    c.execute_batch(SCHEMA).unwrap();
    let verse = |b: i64, ch: i64, v: i64, text: &str| {
        c.execute(
            "INSERT INTO verse VALUES (3, ?1, ?2, ?3, ?4, ?5, '[]')",
            rusqlite::params![b, ch, v, b * 1_000_000 + ch * 1000 + v, text],
        )
        .unwrap();
    };
    verse(43, 1, 1, "Im Anfang war das Wort, und das Wort war bei Gott.");
    verse(43, 1, 2, "Dasselbe war im Anfang bei Gott.");
    verse(43, 1, 3, "Alle Dinge sind durch dasselbe gemacht <&> \"so\".");
    verse(43, 1, 4, "In ihm war das Leben.");
    verse(43, 2, 1, "Und am dritten Tage ward eine Hochzeit zu Cana.");
    verse(43, 2, 2, "Jesus aber und seine Jünger wurden auch geladen.");
    verse(62, 1, 1, "Das da von Anfang war, das wir gehöret haben.");
    verse(62, 1, 2, "Und das Leben ist erschienen.");
    for ch in 1..=28 {
        for v in 1..=50 {
            verse(40, ch, v, "Ein Vers aus Matthäus.");
        }
    }
    for ch in 1..=24 {
        for v in 1..=50 {
            verse(42, ch, v, "Ein Vers aus Lukas.");
        }
    }
    c.execute_batch(
        "INSERT INTO verse_heading VALUES (3, 43, 1, 1, 1, 's1', 0, 'Vom ewigen Wort', NULL), (3, 43, 2, 1, 1, 's1', 0, 'Die Hochzeit zu Cana', NULL);
         INSERT INTO verse_layout VALUES (3, 43, 1, 1, 0, 'p', 1, 0), (3, 43, 1, 3, 0, 'p', 1, 0), (3, 43, 2, 1, 0, 'p', 1, 0);
         INSERT INTO verse_style VALUES (3, 43, 1, 2, 1, 'i', 0, 8, NULL);
         INSERT INTO verse_note VALUES (3, 43, 1, 1, 1, 9, 'wort', 'Das ist: der Sohn <Gottes>.', NULL, 0, NULL),
           (3, 43, 1, 1, 2, 999, 'wort', 'Bei dem einen Gott & Vater.', NULL, 0, NULL),
           (3, 43, 1, 4, 1, NULL, 'ohne', 'Eine Anmerkung ohne Zeichen.', NULL, 0, NULL),
           (3, 62, 1, 1, 1, 3, 'wort', 'Vom Anfang des Evangeliums.', NULL, 0, NULL);",
    )
    .unwrap();
    c
}

fn store() -> ContentStore {
    ContentStore::from_connections(std::path::Path::new("."), vec![(Db::Library, vec![library()])], false)
}

fn request(books: &[i64], format: Format) -> EditionRequest {
    EditionRequest { books: books.to_vec(), format, lang: Lang::De, layout: Layout::default() }
}

fn go(_: &'static str, _: u64, _: u64) -> bool {
    true
}

fn load_ok(store: &ContentStore, r: &EditionRequest) -> Edition {
    load(store, r, &mut go).unwrap()
}

// ---------------------------------------------------------------- scope and limits

#[test]
fn the_scope_is_checked() {
    let r = |books: &[i64]| validate(&request(books, Format::Pdf));
    assert_eq!(r(&[62, 43]).unwrap(), vec![43, 62], "canonical order");
    for bad in [&[][..], &[1], &[39], &[67], &[43, 43], &[0]] {
        let e = r(bad).unwrap_err().to_string();
        assert!(e.contains("[rnt-edition-scope]"), "{bad:?}: {e}");
    }
    let all: Vec<i64> = (40..=66).collect();
    assert!(r(&all).is_ok(), "27 different NT books are a valid list (the verse limit decides)");
    let mut too_many = all.clone();
    too_many.push(40);
    assert!(r(&too_many).is_err());
    // Unknown fields (text, SQL) are refused by the request type itself.
    let smuggled = serde_json::from_value::<EditionRequest>(serde_json::json!({ "books": [43], "format": "pdf", "sql": "SELECT 1" }));
    assert!(smuggled.is_err());
    let smuggled = serde_json::from_value::<EditionRequest>(serde_json::json!({ "books": [43], "format": "pdf", "layout": { "text": "x" } }));
    assert!(smuggled.is_err());
    assert!(serde_json::from_value::<EditionRequest>(serde_json::json!({ "books": [43], "format": "docx" })).is_err());
}

/// The fixture with Mark as well (5,392 verses): Matthew + Mark + Luke = 7,992, all books 8,000
/// (exactly the bound), so one more verse is too many.
fn large_store(extra: usize) -> ContentStore {
    let c = library();
    c.execute("INSERT INTO book VALUES (41, 'Mark', 'Markus', 'Mark', 'Mk', 'Mark', 'NT', 16)", []).unwrap();
    let mut n = 0;
    'outer: for ch in 1..=100 {
        for v in 1..=60 {
            if n == 5392 + extra {
                break 'outer;
            }
            c.execute("INSERT INTO verse VALUES (3, 41, ?1, ?2, ?3, 'Ein Vers aus Markus.', '[]')", rusqlite::params![ch, v, 41_000_000 + ch * 1000 + v]).unwrap();
            n += 1;
        }
    }
    ContentStore::from_connections(std::path::Path::new("."), vec![(Db::Library, vec![c])], false)
}

/// Owner decision 2026-12-17: the whole NT in one file, within an explicit bound.
#[test]
fn the_whole_nt_fits_and_the_bound_holds() {
    assert_eq!(MAX_VERSES, 8000, "the edition's 7,986 verses with a little room, not unbounded");
    let s = large_store(0);
    let all: Vec<i64> = (40..=66).filter(|b| [40, 41, 42, 43, 62].contains(b)).collect();
    let e = load_ok(&s, &request(&all, Format::Epub));
    assert_eq!(e.verse_count, MAX_VERSES, "every book of the edition, exactly the bound");
    assert!(info(&s, Lang::De).unwrap().whole_nt);
    let s = large_store(1);
    let e = load(&s, &request(&all, Format::Epub), &mut go).unwrap_err().to_string();
    assert!(e.contains("[rnt-edition-too-large]") && e.contains("8001"), "{e}");
    assert!(!info(&s, Lang::De).unwrap().whole_nt, "the dialog is told the whole does not fit");
    let e = load(&store(), &request(&[41], Format::Epub), &mut go).unwrap_err().to_string();
    assert!(e.contains("[rnt-edition-scope]"), "Mark is not in the small fixture: {e}");
}

#[test]
fn info_lists_books_and_parts() {
    let i = info(&store(), Lang::Pl).unwrap();
    assert_eq!(i.books.iter().map(|b| b.id).collect::<Vec<_>>(), vec![40, 42, 43, 62]);
    let john = i.books.iter().find(|b| b.id == 43).unwrap();
    assert_eq!((john.name.as_str(), john.verses, john.notes), ("Ewangelia Jana", 6, 3));
    assert_eq!(i.books[0].name, "Matthew", "no Polish name in the fixture: English");
    assert!(i.has_notes && i.has_headings && i.has_paragraphs);
    assert!(!i.has_intros, "no book introductions");
    assert!(i.has_preface && i.whole_nt);
    assert_eq!(i.max_verses, MAX_VERSES);
}

// ---------------------------------------------------------------- loading

#[test]
fn verses_carry_headings_paragraphs_italics_and_note_marks() {
    let e = load_ok(&store(), &request(&[43], Format::Pdf));
    assert_eq!(e.meta.title, "Das Neue Testament (Raków 1630)");
    let john = &e.books[0];
    assert_eq!(john.name, "Johannes");
    assert_eq!(john.chapters.len(), 2);
    let v = &john.chapters[0].verses;
    assert_eq!(v[0].headings, vec![("s1".to_string(), "Vom ewigen Wort".to_string())]);
    assert_eq!(v.iter().map(|v| v.para).collect::<Vec<_>>(), vec![true, false, true, false]);
    // Verse 1: mark a after "Im Anfang", mark b at the end (offset past the text).
    assert_eq!(
        v[0].pieces,
        vec![
            Piece::Text { t: "Im Anfang".into(), i: false },
            Piece::Note { n: 0 },
            Piece::Text { t: " war das Wort, und das Wort war bei Gott.".into(), i: false },
            Piece::Note { n: 1 },
        ]
    );
    assert_eq!(v[1].pieces[0], Piece::Text { t: "Dasselbe".into(), i: true });
    assert_eq!(v[3].pieces.last(), Some(&Piece::Note { n: 2 }), "an unanchored note stands after the verse");
    assert_eq!(john.notes.iter().map(|n| n.label.as_str()).collect::<Vec<_>>(), vec!["1,1 a", "1,1 b", "1,4"]);
    let en = load_ok(&store(), &EditionRequest { lang: Lang::En, ..request(&[43], Format::Pdf) });
    assert_eq!(en.books[0].notes[0].label, "1:1 a");
    assert_eq!(en.books[0].name, "John");
}

#[test]
fn options_leave_out_notes_and_headings() {
    let mut r = request(&[43], Format::Epub);
    r.layout.notes = NotePlacement::None;
    r.layout.headings = false;
    let e = load_ok(&store(), &r);
    let john = &e.books[0];
    assert!(john.notes.is_empty());
    assert!(john.chapters.iter().flat_map(|c| &c.verses).all(|v| v.headings.is_empty() && v.pieces.iter().all(|p| matches!(p, Piece::Text { .. }))));
}

#[test]
fn utf16_offsets_and_pieces() {
    // "ä" is one UTF-16 unit, "𝔄" two: offsets count UTF-16 units as the reader does.
    assert_eq!(byte_at("aä𝔄b", 2), 3);
    assert_eq!(byte_at("aä𝔄b", 4), 7);
    assert_eq!(byte_at("ab", 99), 2);
    let p = pieces("abcdef", &[(1, 3)], &[(Some(0), 0), (None, 1)]);
    assert_eq!(
        p,
        vec![
            Piece::Note { n: 0 },
            Piece::Text { t: "a".into(), i: false },
            Piece::Text { t: "bc".into(), i: true },
            Piece::Text { t: "def".into(), i: false },
            Piece::Note { n: 1 },
        ]
    );
}

// ---------------------------------------------------------------- the guard

/// The texts leave only through the export guard: the edition holds exactly the verses the grant
/// names, and since the RNT is free (ADR 0010) nothing is counted against the export budget.
#[test]
fn the_guard_grants_the_verses_and_counts_nothing() {
    let s = store();
    let before = crate::guard::export_units_recorded();
    let r = request(&[43, 62], Format::Epub);
    let rendered = crate::commands::rntedition::render(&s, &r, &mut go).unwrap();
    let dir = std::env::temp_dir().join(format!("f23-rnt-guard-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let saved = crate::commands::rntedition::write(rendered, dir.join("Johannes.epub"), true, Format::Epub).unwrap();
    assert_eq!((saved.books, saved.verses), (2, 8));
    assert_eq!(std::fs::read(&saved.path).unwrap().len(), saved.bytes);
    assert_eq!(crate::guard::export_units_recorded(), before, "free text is not counted");
    // A second write to the same new name is refused, not replaced.
    let rendered = crate::commands::rntedition::render(&s, &r, &mut go).unwrap();
    let e = crate::commands::rntedition::write(rendered, dir.join("Johannes.epub"), true, Format::Epub).unwrap_err().to_string();
    assert!(e.contains("[file-exists]"), "{e}");
    let _ = std::fs::remove_dir_all(&dir);
}

/// Owner decision 2026-12-17: the edition's own front matter comes first, in its order, from the
/// RNT only, as plain text; it can be left out, and a locked guard refuses it.
#[test]
fn the_preface_is_exported_through_the_guard() {
    let s = store();
    let e = load_ok(&s, &request(&[43], Format::Epub));
    assert_eq!(e.front.iter().map(|p| p.title.as_str()).collect::<Vec<_>>(), ["Vorwort", "Titelblatt der Ausgabe von 1630"]);
    assert_eq!(e.front[0].blocks, vec![
        FrontBlock { k: "h", t: "Zur Ausgabe".into(), center: false },
        FrontBlock { k: "p", t: "Auf dem Titelblatt steht kein Übersetzer.".into(), center: false },
    ], "empty blocks are dropped");
    assert!(e.front[1].blocks[0].center);
    let files = check_epub(&epub::write(&e, &mut go).unwrap());
    let front = &files.iter().find(|f| f.0 == "OEBPS/front.xhtml").expect("front matter file").2;
    assert!(front.contains("Das Neue Testament &lt;1630&gt;") && front.contains("class=\"center\""));
    assert!(!front.contains("Nicht dieses Vorwort"), "another edition's preface stays out");
    let opf = &files.iter().find(|f| f.0 == "OEBPS/content.opf").unwrap().2;
    assert!(opf.find("idref=\"front\"").unwrap() < opf.find("idref=\"book-43\"").unwrap(), "before the books");
    // PDF: in the document data and on the pages, in the contents.
    let r = request(&[43], Format::Pdf);
    let e = load_ok(&s, &r);
    assert_eq!(pdf::document(&e)["body"]["front"][0]["title"], "Vorwort");
    let text = crate::pdf::tests::document_text(&pdf::typeset(&e).unwrap());
    assert!(text.contains("Auf dem Titelblatt steht kein Übersetzer.") && text.matches("Vorwort").count() >= 2, "{text}");
    // Left out on request.
    let mut r = request(&[43], Format::Epub);
    r.layout.preface = false;
    let e = load_ok(&s, &r);
    assert!(e.front.is_empty());
    assert!(!epub::files(&e).iter().any(|f| f.0.ends_with("front.xhtml")));
    // A locked guard releases nothing.
    crate::guard::block_for_test(vec!["test".into()]);
    let locked = load(&s, &request(&[43], Format::Epub), &mut go);
    crate::guard::block_for_test(Vec::new());
    assert!(locked.is_err());
    // Bounded: a very long part is cut.
    let long = format!("{{\"blocks\":[{{\"type\":\"p\",\"text\":\"{}\"}},{{\"type\":\"p\",\"text\":\"danach\"}}]}}", "x".repeat(MAX_FRONT_CHARS + 10));
    let b = front_blocks(&long);
    assert_eq!(b.len(), 1);
    assert_eq!(b[0].t.chars().count(), MAX_FRONT_CHARS + 1, "cut with an ellipsis");
    assert!(front_blocks("not json").is_empty());
}

#[test]
fn only_granted_verses_are_exported() {
    let ids = store().with(Db::Library, |c| canon_ids(c, 3, &[43])).unwrap();
    assert_eq!(ids.len(), 6);
    let (granted, _) = grant(ids.clone()).unwrap();
    assert_eq!(granted, ids.iter().copied().collect::<HashSet<_>>(), "the guard grants the free edition whole");
    // A grant without John 1:2 leaves that verse out.
    let partial: HashSet<i64> = ids.iter().copied().filter(|&id| id != 43_001_002).collect();
    let s = store();
    let mut book = Book { id: 43, name: "Johannes".into(), chapters: vec![], notes: vec![] };
    let ch = s.with(Db::Library, |c| load_chapter(c, 3, 43, 1, &Layout::default(), &partial, &mut book, Lang::De)).unwrap();
    assert_eq!(ch.verses.iter().map(|v| v.n).collect::<Vec<_>>(), vec![1, 3, 4]);
}

// ---------------------------------------------------------------- EPUB

fn unzip(bytes: &[u8]) -> Vec<(String, zip::CompressionMethod, String)> {
    let mut z = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
    (0..z.len())
        .map(|i| {
            let mut f = z.by_index(i).unwrap();
            let mut s = String::new();
            f.read_to_string(&mut s).unwrap();
            (f.name().unwrap().to_string(), f.compression(), s)
        })
        .collect()
}

/// Parses `xml` completely (end tags must match); returns the ids and the in-file `href="#…"`
/// targets. Only the predefined entities may occur.
fn well_formed(name: &str, xml: &str) -> (HashSet<String>, Vec<String>) {
    use quick_xml::events::Event;
    let mut reader = quick_xml::Reader::from_str(xml);
    let mut ids = HashSet::new();
    let mut refs = Vec::new();
    loop {
        match reader.read_event() {
            Ok(Event::Eof) => break,
            Ok(Event::Start(e)) | Ok(Event::Empty(e)) => {
                for a in e.attributes() {
                    let a = a.unwrap_or_else(|err| panic!("{name}: bad attribute: {err}"));
                    let v = a.value.to_string();
                    match a.key.as_ref() {
                        "id" => assert!(ids.insert(v.clone()), "{name}: duplicate id {v}"),
                        "href" if v.starts_with('#') => refs.push(v[1..].to_string()),
                        _ => {}
                    }
                }
            }
            Ok(Event::GeneralRef(r)) => {
                let entity = r.to_string();
                assert!(["amp", "lt", "gt", "quot", "apos"].contains(&entity.as_str()), "{name}: entity &{entity};");
            }
            Ok(_) => {}
            Err(err) => panic!("{name}: not well-formed at {}: {err}", reader.buffer_position()),
        }
    }
    (ids, refs)
}

fn check_epub(bytes: &[u8]) -> Vec<(String, zip::CompressionMethod, String)> {
    // mimetype: the first entry, stored, without extra field, so its text sits at byte 38.
    assert_eq!(&bytes[0..4], b"PK\x03\x04");
    assert_eq!(&bytes[30..38], b"mimetype");
    assert_eq!(u16::from_le_bytes([bytes[28], bytes[29]]), 0, "no extra field before the mimetype");
    assert_eq!(&bytes[38..38 + epub::MIMETYPE.len()], epub::MIMETYPE.as_bytes());
    let files = unzip(bytes);
    assert_eq!((files[0].0.as_str(), files[0].1), ("mimetype", zip::CompressionMethod::Stored));
    let get = |n: &str| files.iter().find(|f| f.0 == n).unwrap_or_else(|| panic!("{n} missing")).2.clone();
    let container = get("META-INF/container.xml");
    well_formed("container.xml", &container);
    assert!(container.contains("full-path=\"OEBPS/content.opf\""));
    let opf = get("OEBPS/content.opf");
    well_formed("content.opf", &opf);
    assert!(opf.contains("version=\"3.0\""));
    assert!(opf.contains(&format!("<meta property=\"dcterms:modified\">{}</meta>", epub::MODIFIED)));
    assert!(opf.contains("properties=\"nav\""));
    assert!(opf.contains("<dc:identifier id=\"uid\">urn:uuid:"));
    // Every manifest item exists in the container, every spine entry is in the manifest.
    for href in opf.split("href=\"").skip(1).map(|s| &s[..s.find('"').unwrap()]) {
        assert!(files.iter().any(|f| f.0 == format!("OEBPS/{href}")), "{href} missing");
    }
    for idref in opf.split("idref=\"").skip(1).map(|s| &s[..s.find('"').unwrap()]) {
        assert!(opf.contains(&format!("<item id=\"{idref}\"")), "spine {idref}");
    }
    let nav = get("OEBPS/nav.xhtml");
    assert!(nav.contains("epub:type=\"toc\""));
    for (name, _, body) in files.iter().filter(|f| f.0.ends_with(".xhtml")) {
        let (ids, refs) = well_formed(name, body);
        for r in refs {
            assert!(ids.contains(&r), "{name}: link to missing #{r}");
        }
        assert!(body.starts_with("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE html>"), "{name}");
    }
    // Links of the navigation document point to existing anchors of the book files.
    for link in nav.split("href=\"").skip(1).map(|s| &s[..s.find('"').unwrap()]) {
        let (file, anchor) = link.split_once('#').unwrap_or((link, ""));
        let body = get(&format!("OEBPS/{file}"));
        assert!(anchor.is_empty() || body.contains(&format!("id=\"{anchor}\"")), "nav link {link}");
    }
    files
}

#[test]
fn the_epub_is_valid_in_every_note_placement() {
    let s = store();
    for notes in [NotePlacement::Footnotes, NotePlacement::Endnotes, NotePlacement::None] {
        for numbers in [VerseNumbers::Inline, VerseNumbers::Superscript, VerseNumbers::None] {
            let mut r = request(&[43, 62], Format::Epub);
            r.layout.notes = notes;
            r.layout.verse_numbers = numbers;
            r.layout.paragraphs = numbers != VerseNumbers::Inline;
            let e = load_ok(&s, &r);
            let files = check_epub(&epub::write(&e, &mut go).unwrap());
            let john = &files.iter().find(|f| f.0 == "OEBPS/book-43.xhtml").unwrap().2;
            assert!(john.contains("Alle Dinge sind durch dasselbe gemacht &lt;&amp;&gt; &quot;so&quot;."), "escaped text");
            assert!(john.contains("<i>Dasselbe</i>"));
            assert_eq!(john.contains("epub:type=\"footnote\""), notes == NotePlacement::Footnotes, "{notes:?}");
            assert_eq!(john.contains("epub:type=\"endnotes\""), notes == NotePlacement::Endnotes, "{notes:?}");
            assert_eq!(john.contains("Das ist: der Sohn &lt;Gottes&gt;."), notes != NotePlacement::None);
            assert_eq!(john.contains("class=\"vn\""), numbers == VerseNumbers::Superscript);
        }
    }
}

#[test]
fn the_epub_title_page_names_source_and_licence() {
    let e = load_ok(&store(), &EditionRequest { lang: Lang::Pl, ..request(&[43], Format::Epub) });
    let files = epub::files(&e);
    let title = &files.iter().find(|f| f.0 == "OEBPS/title.xhtml").unwrap().1;
    assert!(title.contains("Transkription: mapodev") && title.contains("Alle Rechte vorbehalten"));
    assert!(title.contains("ADR 0010") && title.contains("CONTENT-LICENSE"));
    assert!(title.contains("lang=\"pl\""));
    let book = &files.iter().find(|f| f.0 == "OEBPS/book-43.xhtml").unwrap().1;
    assert!(book.contains("lang=\"de\""), "the text keeps the edition's language");
    assert!(book.contains("Ewangelia Jana"));
}

#[test]
fn exports_are_deterministic() {
    let s = store();
    let r = request(&[43, 62], Format::Epub);
    let a = epub::write(&load_ok(&s, &r), &mut go).unwrap();
    let b = epub::write(&load_ok(&s, &r), &mut go).unwrap();
    assert_eq!(a, b, "same EPUB bytes");
    let mut other = r.clone();
    other.books = vec![43];
    assert_ne!(a, epub::write(&load_ok(&s, &other), &mut go).unwrap());
    let r = request(&[43, 62], Format::Pdf);
    let a = crate::commands::rntedition::render(&s, &r, &mut go).unwrap();
    let b = crate::commands::rntedition::render(&s, &r, &mut go).unwrap();
    assert!(a.bytes == b.bytes, "same PDF bytes");
}

// ---------------------------------------------------------------- PDF

#[test]
fn the_pdf_has_title_page_contents_and_books() {
    let s = store();
    for (columns, notes) in [(1, NotePlacement::Footnotes), (2, NotePlacement::Endnotes), (1, NotePlacement::None)] {
        let mut r = request(&[43, 62], Format::Pdf);
        r.layout.columns = columns;
        r.layout.notes = notes;
        let e = load_ok(&s, &r);
        let doc = pdf::typeset(&e).unwrap();
        // Title page, contents, front matter, John, 1 John (each book starts on a new page).
        assert!((5..=10).contains(&doc.pages().len()), "{} pages", doc.pages().len());
        let text = crate::pdf::tests::document_text(&doc);
        assert!(text.matches("Johannes").count() >= 3, "contents entry, heading and running head: {text}");
        assert!(text.contains("Transkription: mapodev") && text.contains("ADR 0010"));
        assert_eq!(text.contains("der Sohn"), notes != NotePlacement::None, "{notes:?}");
        let bytes = crate::pdf::to_pdf(&doc).unwrap();
        assert!(bytes.starts_with(b"%PDF"));
        assert!(bytes.windows(9).any(|w| w == b"/Outlines"), "PDF bookmarks of the books");
        crate::pdf::tests::assert_fonts_embedded("rnt-edition", &bytes);
    }
}

#[test]
fn a_large_pdf_stays_in_a_page_range() {
    let mut r = request(&[40], Format::Pdf);
    r.layout.font_size = 99.0;
    let e = load_ok(&store(), &r);
    assert_eq!(e.layout.font_size(), 16.0, "clamped");
    let pages = pdf::typeset(&e).unwrap().pages().len();
    assert!((10..=200).contains(&pages), "{pages} pages for 1,400 verses at 16 pt");
}

// ---------------------------------------------------------------- cancel

#[test]
fn an_export_can_be_cancelled_in_every_phase() {
    let s = store();
    for (format, stop_at) in [(Format::Epub, "load"), (Format::Epub, "pack"), (Format::Pdf, "typeset"), (Format::Pdf, "load")] {
        let mut calls = 0;
        let mut progress = |phase: &'static str, _: u64, _: u64| {
            calls += 1;
            !(phase == stop_at && calls > 2)
        };
        let e = crate::commands::rntedition::render(&s, &request(&[43, 62], format), &mut progress).err().map(|e| e.to_string());
        assert_eq!(e.as_deref(), Some(CANCELLED), "{format:?} at {stop_at}");
    }
}

#[test]
fn progress_counts_chapters_and_files() {
    let mut seen: Vec<(&'static str, u64, u64)> = Vec::new();
    let mut progress = |phase: &'static str, done: u64, total: u64| {
        seen.push((phase, done, total));
        true
    };
    crate::commands::rntedition::render(&store(), &request(&[43, 62], Format::Epub), &mut progress).unwrap();
    assert_eq!(seen.first(), Some(&("load", 0, 3)));
    assert!(seen.contains(&("load", 3, 3)));
    assert!(seen.iter().filter(|s| s.0 == "pack").all(|s| s.1 <= s.2));
    assert_eq!(seen.last().map(|s| s.1 == s.2), Some(true));
}

// ---------------------------------------------------------------- the real package

#[cfg(has_material)]
mod with_content {
    use super::*;

    fn real() -> Option<std::sync::Arc<ContentStore>> {
        let dir = crate::content::locate_content_dir(None)?;
        let store = std::sync::Arc::new(ContentStore::open(&dir).expect("open package"));
        crate::guard::attach_content(store.clone());
        Some(store)
    }

    #[test]
    fn the_real_edition_exports_the_whole_nt_with_its_preface() {
        let Some(s) = real() else { return };
        let i = info(&s, Lang::De).unwrap();
        assert_eq!(i.books.len(), 27, "{:?}", i.books.iter().map(|b| b.id).collect::<Vec<_>>());
        assert!(i.books.iter().all(|b| b.verses > 0 && b.verses <= MAX_VERSES));
        assert!(i.has_notes, "the RNT has its marginal notes");
        assert!(i.whole_nt && i.has_preface);
        let total: usize = i.books.iter().map(|b| b.verses).sum();
        assert!(total <= MAX_VERSES && MAX_VERSES - total < 100, "{total} verses: the bound is just above the whole NT");
        let all: Vec<i64> = (40..=66).collect();
        let e = load(&s, &request(&all, Format::Epub), &mut go).unwrap();
        assert_eq!(e.verse_count, total);
        let kinds: Vec<&str> = e.front.iter().map(|p| p.kind.as_str()).collect();
        assert_eq!(kinds.first(), Some(&"vorwort"), "{kinds:?}");
        assert!(kinds.contains(&"vorrede") && kinds.contains(&"titelblatt"), "{kinds:?}");
        check_epub(&epub::write(&e, &mut go).unwrap());
    }

    #[test]
    fn john_as_epub_and_pdf_from_the_real_package() {
        let Some(s) = real() else { return };
        let r = request(&[43], Format::Epub);
        let e = load_ok(&s, &r);
        assert!(e.verse_count > 850, "{}", e.verse_count);
        assert!(!e.books[0].notes.is_empty());
        let bytes = epub::write(&e, &mut go).unwrap();
        check_epub(&bytes);
        assert_eq!(bytes, epub::write(&load_ok(&s, &r), &mut go).unwrap(), "deterministic");
        let mut r = request(&[43, 62, 63, 64], Format::Pdf);
        r.layout.notes = NotePlacement::Endnotes;
        let rendered = crate::commands::rntedition::render(&s, &r, &mut go).unwrap();
        let pages = rendered.pages.unwrap();
        assert!((25..=400).contains(&pages), "{pages} pages");
        if let Ok(dir) = std::env::var("SOZZINI_PDF_SAMPLES") {
            let _ = std::fs::write(std::path::Path::new(&dir).join("f23-rnt-john.pdf"), &rendered.bytes);
            let _ = std::fs::write(std::path::Path::new(&dir).join("f23-rnt-john.epub"), &bytes);
        }
    }
}
