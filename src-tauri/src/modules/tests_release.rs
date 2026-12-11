//! Release tests of "My books" as users run it (0.3.1 could not import a single file, issue #16,
//! ADR 0009). The real path behind the shelf: a file is approved the way a Finder drop or the open
//! dialog approves it (`approved::approve`, `windows::on_window_event`), the UI hands a path back in
//! whatever spelling it has, `books_create` looks it up (`commands::personal::approved`) and
//! compiles the APPROVED file with the content package's reference editions (`personal::create`).
//!
//! Real documents on disk, in folders and names like the tester's ("ARTIEKLN UND BÜCHER/Bibel
//! Projekt/Trinität", "Studium Trójcy Świętej – notatki do wystąpienia.docx") written decomposed
//! (NFD) as Finder writes typed names. Every expectation is a linked passage, a TOC entry, a
//! search hit or the reverse index — what the user sees.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use unicode_normalization::UnicodeNormalization;

use super::*;
use crate::commands::approved::{self, Approved};
use crate::modules::personal::{self, is_book_file, BookMeta};
use crate::modules::rich::Block;
use crate::modules::{explore, refindex};
use crate::release_tests::ref_editions;

fn quiet() -> import::ProgressFn {
    Arc::new(|_| {})
}

fn nfd(s: &str) -> String {
    s.nfd().collect()
}

fn nfc(s: &str) -> String {
    s.nfc().collect()
}

/// A Word document without any formatting (the tester's lecture manuscripts): one paragraph per line.
fn plain_docx(path: &Path, lines: &[&str]) {
    let mut doc = String::from(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>"#);
    for l in lines {
        if l.is_empty() {
            doc += "<w:p/>";
        } else {
            doc += &format!(r#"<w:p><w:r><w:t xml:space="preserve">{l}</w:t></w:r></w:p>"#);
        }
    }
    doc += "</w:body></w:document>";
    let rels = br#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#;
    zip_of(path, &[("[Content_Types].xml", b"<Types/>"), ("_rels/.rels", rels), ("word/document.xml", doc.as_bytes())]);
}

/// A LibreOffice document with headings, a footnote and references.
fn odt(path: &Path) {
    let content = r#"<?xml version="1.0" encoding="UTF-8"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" office:version="1.3"><office:body><office:text>
<text:h text:outline-level="1">Bibelarbeit Galater</text:h>
<text:p>Die Freiheit in Christus: Gal 5,1 und Röm 8,2.<text:note text:id="ftn1" text:note-class="footnote"><text:note-citation>1</text:note-citation><text:note-body><text:p>Vgl. 2 Kor 3,17.</text:p></text:note-body></text:note></text:p>
<text:h text:outline-level="2">Gesetz und Gnade</text:h>
<text:p>Siehe Gal 3,24 sowie Joh 1,17.</text:p>
</office:text></office:body></office:document-content>"#;
    zip_of(path, &[("mimetype", b"application/vnd.oasis.opendocument.text"), ("content.xml", content.as_bytes())]);
}

/// Linked passages of a book: (label as written, canon range).
fn links(store: &ModuleStore, id: i64) -> Vec<(String, [i64; 2])> {
    let bodies: Vec<String> = store
        .with(id, |c| Ok(c.prepare("SELECT body FROM section ORDER BY ordinal")?.query_map([], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?))
        .unwrap();
    bodies
        .iter()
        .flat_map(|b| serde_json::from_str::<Vec<Block>>(b).unwrap())
        .flat_map(|b| refindex::block_refs(&b))
        .map(|(r, label, _, _)| (label.replace('\u{a0}', " "), r))
        .collect()
}

fn ranges(store: &ModuleStore, id: i64) -> Vec<[i64; 2]> {
    let mut r: Vec<[i64; 2]> = links(store, id).into_iter().map(|(_, r)| r).collect();
    r.sort();
    r.dedup();
    r
}

/// The tester's folder with three documents, every name written decomposed as Finder writes it.
struct TesterFolder {
    root: PathBuf,
    /// "…/ARTIEKLN UND BÜCHER/Bibel Projekt/Trinität" (NFD).
    dir: PathBuf,
    lecture: PathBuf,
    polish: PathBuf,
    notes: PathBuf,
}

const LECTURE: [&str; 9] = [
    "VORTRAG – Die Formen des Gesetzes",
    "",
    "1. EINLEITUNG: Warum das Gesetz?",
    "Wie Joh 3,16 sagt, hat Gott die Welt geliebt; vgl. Röm 8,28.",
    "",
    "2. DAS GEBOT",
    "2. Mose 20,8: Gedenke des Sabbattages.",
    "Paulus nennt das Gesetz einen Zuchtmeister (Gal 3,24).",
    "Finales Amen: Hebr 4,9.",
];

fn tester_folder(tag: &str) -> TesterFolder {
    let root = tmp(tag);
    let dir = root.join(nfd("ARTIEKLN UND BÜCHER/Bibel Projekt/Trinität"));
    std::fs::create_dir_all(&dir).unwrap();
    let lecture = dir.join(nfd("NT Die Formen des Gestzes.docx"));
    plain_docx(&lecture, &LECTURE);
    let polish = dir.join(nfd("Studium Trójcy Świętej – notatki do wystąpienia.docx"));
    plain_docx(
        &polish,
        &[
            "Studium Trójcy Świętej",
            "",
            "Notatki do wystąpienia w zborze. Czytamy razem, jak apostoł opisuje Chrystusa i jego Ojca.",
            "Na początku było Słowo (J 1,1), a Słowo stało się ciałem (J 1,14).",
            "Apostoł pisze o tym także w Rz 9,5 oraz w 1 Kor 8,6, gdzie jest jeden Bóg Ojciec.",
        ],
    );
    let notes = dir.join(nfd("Notatki o Trójcy – Römerbrief.txt"));
    std::fs::write(&notes, "Notizen zum Römerbrief\n\nDer Gerechte wird aus Glauben leben (Röm 1,17).\nSo halten wir dafür, dass der Mensch gerecht wird durch den Glauben (Röm 3,28).\n").unwrap();
    TesterFolder { root, dir, lecture, polish, notes }
}

/// Every spelling a path can come back in from the web view, the OS or a remembered session.
fn spellings(f: &TesterFolder, file: &Path) -> Vec<(&'static str, String)> {
    let s = file.to_string_lossy().into_owned();
    let mut out = vec![("as approved (NFD)", s.clone()), ("composed (NFC)", nfc(&s))];
    let name = file.file_name().unwrap().to_string_lossy().into_owned();
    out.push(("with ./ and doubled separators", format!("{}/.//{}", f.dir.to_string_lossy(), nfc(&name))));
    if cfg!(any(target_os = "macos", windows)) {
        out.push(("other case", format!("{}/{}", nfc(&f.dir.to_string_lossy()), nfc(&name).to_uppercase())));
    }
    // A linked folder (iCloud, a symlinked "Documents") and the real path behind the temp folder
    // (/var → /private/var on macOS).
    #[cfg(unix)]
    {
        let link = f.root.join("Verknüpfung");
        let _ = std::os::unix::fs::symlink(&f.dir, &link);
        out.push(("through a linked folder", link.join(nfc(&name)).to_string_lossy().into_owned()));
        let real = std::fs::canonicalize(file).unwrap().to_string_lossy().into_owned();
        if real != s {
            out.push(("canonical path", nfc(&real)));
        }
    }
    out
}

/// Issue #16, second cause: a dropped document is found again in every spelling the UI or the OS
/// hands back (needs no content package, so it runs everywhere).
#[test]
fn release_a_dropped_document_in_decomposed_folders_is_found_in_any_spelling() {
    let f = tester_folder("rel-spell");
    // The drop: Rust sees the paths before the web view does.
    approved::approve(&[f.lecture.clone(), f.polish.clone(), f.notes.clone()]);
    for file in [&f.lecture, &f.polish, &f.notes] {
        for (how, spelled) in spellings(&f, file) {
            let got = crate::commands::personal::approved(&spelled).unwrap_or_else(|e| panic!("{how}: {spelled:?} not found as approved: {e}"));
            assert_eq!(&got, file, "{how}: the APPROVED path is read, not the string the UI sent");
        }
    }
    let _ = std::fs::remove_dir_all(&f.root);
}

/// Issue #16: a dropped or chosen document is compiled into a book whose references are linked
/// (with the reference editions of the package), and is a duplicate the second time — also under
/// another name with the same content.
#[test]
fn release_a_dropped_document_in_decomposed_folders_becomes_a_linked_book() {
    // Linking needs the reference editions of the content package.
    if crate::release_tests::content().is_none() {
        return;
    }
    let f = tester_folder("rel-drop");
    approved::approve(&[f.lecture.clone(), f.polish.clone(), f.notes.clone()]);
    let refs = ref_editions();
    let store = ModuleStore::open(&f.root.join("modules")).unwrap();
    // The UI sends the composed form back (any of the spellings above would do).
    let path = crate::commands::personal::approved(&nfc(&f.lecture.to_string_lossy())).unwrap();
    let (book, _) = personal::create(&store, &path, &BookMeta::default(), &refs, quiet()).unwrap();
    assert_eq!(book.title, "VORTRAG – Die Formen des Gesetzes");
    assert_eq!(nfc(&book.source_name), "NT Die Formen des Gestzes.docx");
    let toc: Vec<String> = query::book_toc(&store, book.id).unwrap().into_iter().map(|t| t.title).collect();
    assert_eq!(toc, ["VORTRAG – Die Formen des Gesetzes", "1. EINLEITUNG: Warum das Gesetz?", "2. DAS GEBOT"]);
    assert_eq!(ranges(&store, book.id), [[2_020_008, 2_020_008], [43_003_016, 43_003_016], [45_008_028, 45_008_028], [48_003_024, 48_003_024], [58_004_009, 58_004_009]]);
    let cited = refindex::cited_in(&store, 43_003_016, 10);
    assert_eq!(cited.iter().map(|c| (c.module.id, c.section_title.as_str())).collect::<Vec<_>>(), [(book.id, "1. EINLEITUNG: Warum das Gesetz?")]);
    assert!(!explore::search_all(&store, "Zuchtmeister", Some(book.id), 5).entries.is_empty(), "full-text search finds the book");

    // Polish lecture: Polish abbreviations through the Gdańska numbering.
    let pl = personal::create(&store, &crate::commands::personal::approved(&f.polish.to_string_lossy()).unwrap(), &BookMeta::default(), &refs, quiet()).unwrap().0;
    assert_eq!(ranges(&store, pl.id), [[43_001_001, 43_001_001], [43_001_014, 43_001_014], [45_009_005, 45_009_005], [46_008_006, 46_008_006]], "{:?}", links(&store, pl.id));
    // Plain text with a decomposed umlaut in its name.
    let txt = personal::create(&store, &crate::commands::personal::approved(&nfc(&f.notes.to_string_lossy())).unwrap(), &BookMeta::default(), &refs, quiet()).unwrap().0;
    assert_eq!(txt.title, "Notizen zum Römerbrief");
    assert_eq!(ranges(&store, txt.id), [[45_001_017, 45_001_017], [45_003_028, 45_003_028]]);

    // The same file again, in another spelling: the duplicate the shelf explains (R5-3).
    let again = personal::create(&store, &crate::commands::personal::approved(&nfc(&f.lecture.to_string_lossy())).unwrap(), &BookMeta::default(), &refs, quiet()).unwrap_err();
    assert_eq!(again.code(), "duplicate");
    // A copy with the same content under another name (the tester's second .docx was one).
    let copy = f.dir.join(nfd("Kopie – Die Formen.docx"));
    std::fs::copy(&f.lecture, &copy).unwrap();
    approved::approve(std::slice::from_ref(&copy));
    let dup = personal::create(&store, &crate::commands::personal::approved(&copy.to_string_lossy()).unwrap(), &BookMeta::default(), &refs, quiet()).unwrap_err();
    assert_eq!(dup.code(), "duplicate");
    assert_eq!(personal::list(&store).len(), 3, "three books on the shelf, no duplicates");
    let _ = std::fs::remove_dir_all(&f.root);
}

/// After a restart nothing is approved: a remembered path is refused with exactly the code the
/// UI turns into "choose again" (`[module:pick]` → the dialog opens at the file), never read. The
/// same for paths the user never chose (a sibling in the same folder), relative paths and files
/// of a kind the shelf does not take; the module import has its own message with the same code.
#[test]
fn release_a_path_not_chosen_in_this_run_asks_to_choose_again() {
    let f = tester_folder("rel-pick");
    // A fresh run's list (the global one of this test process holds other tests' approvals).
    let fresh = Approved::new(16);
    assert!(fresh.find(&f.lecture.to_string_lossy(), is_book_file).is_none());
    fresh.approve(std::slice::from_ref(&f.notes));
    assert!(fresh.find(&nfc(&f.notes.to_string_lossy()), is_book_file).is_some());
    assert!(fresh.find(&f.polish.to_string_lossy(), is_book_file).is_none(), "a sibling the user did not choose");

    let never = f.dir.join(nfd("Nie wybrany – Übersicht.docx"));
    plain_docx(&never, &["Joh 1,1"]);
    let script = f.dir.join("payload.sh");
    std::fs::write(&script, "#!/bin/sh\n").unwrap();
    approved::approve(std::slice::from_ref(&script));
    for (how, p) in [("never chosen", never.to_string_lossy().into_owned()), ("relative", "Trinität/NT Die Formen des Gestzes.docx".into()), ("approved but not a document", script.to_string_lossy().into_owned())] {
        let e = crate::commands::personal::approved(&p).unwrap_err().to_string();
        assert!(e.starts_with("[module:pick] "), "{how}: {e}");
    }
    let e = crate::commands::modules::approved(&never.to_string_lossy()).unwrap_err().to_string();
    assert!(e.starts_with("[module:pick] "), "module import: {e}");
    let _ = std::fs::remove_dir_all(&f.root);
}

/// Every format the shelf takes, by file (drop or dialog) and, for HTML, text and Markdown, by
/// the clipboard: a titled book with a table of contents, linked passages, the reverse index and
/// full-text search.
#[test]
fn release_every_shelf_format_becomes_a_linked_searchable_book() {
    if crate::release_tests::content().is_none() {
        return;
    }
    let root = tmp("rel-formats");
    let refs = ref_editions();
    let store = ModuleStore::open(&root.join("modules")).unwrap();
    let pasted = ModuleStore::open(&root.join("pasted")).unwrap();
    let html = "<html><head><title>Seite über die Taufe</title></head><body><h1>Seite über die Taufe</h1><p>Petrus predigt in Apg 2,38 die Taufe.</p><h2>Paulus</h2><p>Siehe <a href=\"https://example.org\">Röm 6,4</a> und Kol 2,12.</p></body></html>";
    let md = "# Studiennotizen Hebräer\n\nDer Glaube nach Hebr 11,1.\n\n## Vorbilder\n\n- Abraham (Hebr 11,8)\n- Mose: Hebr 11,24\n";
    let txt = "Hauskreis Philipper\n=================\n\nFreut euch in dem Herrn allewege (Phil 4,4).\n\nAusblick\n--------\n\nVgl. Phil 2,5 und ebd. V. 7.\n";
    let docx = root.join("Predigt.docx");
    plain_docx(&docx, &["Predigt über die Liebe", "", "1. TEXT", "1 Kor 13,4: Die Liebe ist langmütig.", "2. AUSLEGUNG", "Siehe auch 1 Joh 4,8."]);
    let odt_path = root.join("Bibelarbeit.odt");
    odt(&odt_path);
    let epub_path = root.join("glaube.epub");
    epub(&epub_path);
    let pdf_path = root.join("Vortrag.pdf");
    pdf(&pdf_path, &["Von der Gottheit Christi", "Wie Johannes 3,16 sagt, so liebt Gott die Welt.", "Vgl. Roem 5,8 und Kol 1,15."]);
    let files: Vec<(PathBuf, &str, &str, Vec<[i64; 2]>, &str)> = vec![
        (docx, "docx", "Predigt über die Liebe", vec![[46_013_004, 46_013_004], [62_004_008, 62_004_008]], "langmütig"),
        (odt_path, "odt", "Bibelarbeit", vec![[43_001_017, 43_001_017], [45_008_002, 45_008_002], [47_003_017, 47_003_017], [48_003_024, 48_003_024], [48_005_001, 48_005_001]], "Freiheit"),
        (epub_path, "epub", "Vom Glauben", vec![[43_003_016, 43_003_016], [45_005_008, 45_005_008]], "Schluss"),
        (pdf_path, "pdf", "PDF Testbuch", vec![[43_003_016, 43_003_016], [51_001_015, 51_001_015]], "Gottheit"),
        (root.join("taufe.html"), "html", "Seite über die Taufe", vec![[44_002_038, 44_002_038], [45_006_004, 45_006_004], [51_002_012, 51_002_012]], "Petrus"),
        (root.join("hebraeer.md"), "markdown", "Studiennotizen Hebräer", vec![[58_011_001, 58_011_001], [58_011_008, 58_011_008], [58_011_024, 58_011_024]], "Abraham"),
        (root.join("philipper.txt"), "text", "Hauskreis Philipper", vec![[50_002_005, 50_002_005], [50_002_007, 50_002_007], [50_004_004, 50_004_004]], "allewege"),
    ];
    std::fs::write(&files[4].0, html).unwrap();
    std::fs::write(&files[5].0, md).unwrap();
    std::fs::write(&files[6].0, txt).unwrap();
    for (path, format, title, want, word) in &files {
        approved::approve(std::slice::from_ref(path));
        let p = crate::commands::personal::approved(&path.to_string_lossy()).unwrap();
        let (b, _) = personal::create(&store, &p, &BookMeta::default(), &refs, quiet()).unwrap_or_else(|e| panic!("{format}: {e}"));
        assert_eq!((b.format.as_str(), b.title.as_str()), (*format, *title), "{format}");
        assert!(!query::book_toc(&store, b.id).unwrap().is_empty(), "{format}: table of contents");
        let got = ranges(&store, b.id);
        for w in want {
            assert!(got.contains(w), "{format}: {w:?} not linked in {:?}", links(&store, b.id));
        }
        assert!(refindex::cited_in(&store, want[0][0], 20).iter().any(|c| c.module.id == b.id), "{format}: reverse index");
        assert!(!explore::search_all(&store, word, Some(b.id), 5).entries.is_empty(), "{format}: search {word}");
    }
    // The clipboard: a copied web page (HTML flavour), Markdown and text as plain text.
    for (text, html, title, want) in [
        ("", Some(html), "Seite über die Taufe", [45_006_004, 45_006_004]),
        (md, None, "Studiennotizen Hebräer", [58_011_008, 58_011_008]),
        (txt, None, "Hauskreis Philipper", [50_004_004, 50_004_004]),
    ] {
        let (b, _) = personal::create_from_paste(&pasted, text, html, "Eingefügt", &refs, quiet()).unwrap();
        assert_eq!(b.title, title);
        assert!(ranges(&pasted, b.id).contains(&want), "pasted {title}: {:?}", links(&pasted, b.id));
    }
    assert_eq!(personal::list(&store).len(), files.len());
    let _ = std::fs::remove_dir_all(&root);
}
