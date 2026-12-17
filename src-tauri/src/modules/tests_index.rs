//! F18: batch import (SWORD zip, DOCX, a broken file), full-text search over imported modules,
//! outlines (EPUB nav, PDF outline, Bible books), reference detection in DE/PL books, the reverse
//! reference index, the concordance, background indexing of older module files and the search
//! budget.

use super::*;
use crate::modules::{explore, indexer, refindex};

/// Minimal DOCX: core properties (title, language) and a body with headings and references.
fn docx(path: &Path) {
    let core = br#"<cp:coreProperties xmlns:cp="c" xmlns:dc="d"><dc:title>Predigt zum Sabbat</dc:title><dc:creator>Ich</dc:creator><dc:language>de</dc:language></cp:coreProperties>"#;
    let doc = r#"<w:document xmlns:w="w"><w:body>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Der Sabbat</w:t></w:r></w:p>
<w:p><w:r><w:t xml:space="preserve">Nach </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>Kol 2,16</w:t></w:r><w:r><w:t xml:space="preserve"> und Röm 14,5 ist das keine Pflicht mehr.</w:t></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>Die Liebe Gottes</w:t></w:r></w:p>
<w:p><w:r><w:t>Wie Joh 3,16 sagt, liebt Gott die Welt.</w:t></w:r></w:p>
</w:body></w:document>"#;
    // As Word writes them: style ids "Heading1"/"Heading2" named "heading 1"/"heading 2".
    let styles = br#"<w:styles xmlns:w="w"><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/></w:style></w:styles>"#;
    zip_of(path, &[("[Content_Types].xml", b"<Types/>"), ("docProps/core.xml", core), ("word/styles.xml", styles), ("word/document.xml", doc.as_bytes())]);
}

fn sword_zip(path: &Path) {
    let conf = "[TestSword]\nDataPath=./modules/texts/rawtext/testsword/\nModDrv=RawText\nEncoding=UTF-8\nLang=en\nDescription=SWORD Batch Test\nDistributionLicense=Public Domain\n";
    let mut files: Vec<(String, Vec<u8>)> = vec![("mods.d/testsword.conf".into(), conf.as_bytes().to_vec())];
    for (n, d) in sword_nt(false) {
        files.push((format!("modules/texts/rawtext/testsword/{n}"), d));
    }
    let refs: Vec<(&str, &[u8])> = files.iter().map(|(n, d)| (n.as_str(), d.as_slice())).collect();
    zip_of(path, &refs);
}

/// Imports files one after another like the UI queue: failures are collected, never stop the rest.
fn batch(env: &Env, paths: &[PathBuf]) -> (Vec<ModuleInfo>, Vec<(String, String)>) {
    let mut ok = Vec::new();
    let mut failed = Vec::new();
    for p in paths {
        let name = p.file_name().unwrap().to_string_lossy().to_string();
        match env.stage(p) {
            Ok(r) => {
                for it in &r.items {
                    match &it.error {
                        None => ok.push(import::commit(&env.store, &env.pending, &r.token, it.index, None, None).unwrap()),
                        Some(e) => failed.push((name.clone(), e.clone())),
                    }
                }
            }
            Err(e) => failed.push((name, e.to_string())),
        }
    }
    (ok, failed)
}

#[test]
fn batch_import_with_sword_docx_and_a_broken_file() {
    let env = env("batch");
    let sword = env.dir.join("TestSword.zip");
    sword_zip(&sword);
    let doc = env.dir.join("predigt.docx");
    docx(&doc);
    let broken = env.file("kaputt.xml", b"<?xml version=\"1.0\"?><something/>");
    let empty = env.file("leer.txt", b"");
    let (ok, failed) = batch(&env, &[broken, sword, empty, doc]);
    assert_eq!(failed.len(), 2, "{failed:?}");
    assert!(failed.iter().any(|(n, e)| n == "kaputt.xml" && e.starts_with("[module:unknown-format]")), "{failed:?}");
    assert!(failed.iter().any(|(n, e)| n == "leer.txt" && e.starts_with("[module:empty]")), "{failed:?}");
    assert_eq!(ok.len(), 2);
    let bible = ok.iter().find(|m| m.format == "sword").expect("SWORD recognised in the batch");
    assert_eq!(bible.kind, ModuleKind::Bible);
    assert_eq!(env.verse_text(bible, 45, 5, 8), "But God commendeth his love");
    let book = ok.iter().find(|m| m.format == "docx").expect("DOCX recognised in the batch");
    assert_eq!(book.kind, ModuleKind::Book);
    assert_eq!(book.title, "Predigt zum Sabbat");
    assert_eq!(book.stats.refs, 3, "Kol 2,16, Röm 14,5 and Joh 3,16 linked");
    // Outline from the headings, references in the reverse index, text in the full-text index.
    let outline = explore::outline(&env.store, book.id, "de").unwrap();
    let t: Vec<(i64, &str)> = outline.iter().map(|n| (n.level, n.title.as_str())).collect();
    assert_eq!(t, vec![(1, "Der Sabbat"), (2, "Die Liebe Gottes")]);
    let cited = refindex::cited_in(&env.store, 43_003_016, 10);
    assert_eq!(cited.len(), 1);
    assert_eq!(cited[0].label, "Joh 3,16");
    assert_eq!(cited[0].section_title, "Die Liebe Gottes");
    assert!(cited[0].snippet.contains("liebt Gott die Welt"), "{}", cited[0].snippet);
    let colossians = refindex::cited_in(&env.store, 51_002_016, 10);
    assert_eq!(colossians.len(), 1);
    assert_eq!(colossians[0].label, "Kol 2,16");
    let hits = explore::search_all(&env.store, "Pflicht", None, 20);
    assert_eq!(hits.entries.len(), 1);
    assert_eq!(hits.entries[0].module.id, book.id);
    let hits = explore::search_all(&env.store, "commendeth", None, 20);
    assert_eq!(hits.verses.len(), 1);
    assert_eq!(hits.verses[0].canon_id, 45_005_008);
}

#[test]
fn epub_search_outline_and_references() {
    let env = env("f18-epub");
    let p = env.dir.join("glaube.epub");
    epub(&p);
    let m = env.one(&p);
    let hits = explore::search_all(&env.store, "liebt welt", Some(m.id), 10);
    assert_eq!(hits.entries.len(), 1);
    assert_eq!(hits.entries[0].title, "Erstes Kapitel");
    let outline = explore::outline(&env.store, m.id, "de").unwrap();
    let t: Vec<(i64, &str, Option<&str>)> = outline.iter().map(|n| (n.level, n.title.as_str(), n.anchor.as_deref())).collect();
    assert_eq!(t, vec![(1, "Erstes Kapitel", None), (2, "Vom Wort", Some("s2")), (1, "Zweites Kapitel", None)]);
    let cited = refindex::cited_in(&env.store, 45_005_008, 10);
    assert_eq!(cited.len(), 1);
    assert_eq!(cited[0].label, "Röm 5,8");
    assert_eq!(cited[0].module.id, m.id);
    // Nothing for a verse no book cites; disabled modules do not answer.
    assert!(refindex::cited_in(&env.store, 1_001_001, 10).is_empty());
    env.store.set_enabled(m.id, false).unwrap();
    assert!(refindex::cited_in(&env.store, 45_005_008, 10).is_empty());
}

#[test]
fn german_and_polish_references_in_books() {
    let env = env("f18-refs");
    let de = env.file("notizen.md", "# Einleitung\n\nWie Joh 3,16 sagt, und nach 1 Kor 13,4 ist die Liebe geduldig.\n".as_bytes());
    let pl = env.file(
        "notatki.md",
        "# Wstęp\n\nJak mówi J 3,16, Bóg tak umiłował świat, że dał Syna. Zob. też 1 Kor 13,4 i Rz 5,8, bo to jest ważne i nie na darmo.\n".as_bytes(),
    );
    let m_de = env.one(&de);
    let m_pl = env.one(&pl);
    let john: Vec<(i64, String)> = refindex::cited_in(&env.store, 43_003_016, 10).into_iter().map(|c| (c.module.id, c.label)).collect();
    assert!(john.contains(&(m_de.id, "Joh 3,16".into())), "{john:?}");
    assert!(john.contains(&(m_pl.id, "J 3,16".into())), "{john:?}");
    let love = refindex::cited_in(&env.store, 46_013_004, 10);
    assert_eq!(love.len(), 2, "{love:?}");
    let romans = refindex::cited_in(&env.store, 45_005_008, 10);
    assert_eq!(romans.len(), 1);
    assert_eq!(romans[0].label, "Rz 5,8");
}

/// Two-page PDF with a nested outline (`Dest` arrays and a `GoTo` action).
fn pdf_with_outline(path: &Path) {
    let page = |text: &str| {
        let c = format!("BT /F1 12 Tf 72 720 Td ({text}) Tj ET");
        format!("<< /Length {} >>\nstream\n{c}\nendstream", c.len())
    };
    let objs = [
        "<< /Type /Catalog /Pages 2 0 R /Outlines 7 0 R >>".to_string(),
        "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>".to_string(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 9 0 R >> >> /Contents 5 0 R >>".to_string(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 9 0 R >> >> /Contents 6 0 R >>".to_string(),
        page("Erster Teil ueber den Glauben"),
        page("Zweiter Teil ueber die Werke"),
        "<< /Type /Outlines /First 8 0 R /Last 10 0 R /Count 2 >>".to_string(),
        "<< /Title (Teil Eins) /Parent 7 0 R /Dest [3 0 R /XYZ 0 792 0] /Next 10 0 R /First 11 0 R /Last 11 0 R /Count 1 >>".to_string(),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>".to_string(),
        "<< /Title (Teil Zwei) /Parent 7 0 R /Prev 8 0 R /Dest [4 0 R /Fit] >>".to_string(),
        "<< /Title (Abschnitt 1.1) /Parent 8 0 R /A << /S /GoTo /D [3 0 R /Fit] >> >>".to_string(),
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
    out.extend_from_slice(format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n", objs.len() + 1).as_bytes());
    std::fs::write(path, out).unwrap();
}

#[test]
fn pdf_outline_becomes_the_table_of_contents() {
    let env = env("f18-pdf");
    let p = env.dir.join("outline.pdf");
    pdf_with_outline(&p);
    let m = env.one(&p);
    assert_eq!(m.stats.pages, 2);
    let outline = explore::outline(&env.store, m.id, "de").unwrap();
    let t: Vec<(i64, &str)> = outline.iter().map(|n| (n.level, n.title.as_str())).collect();
    assert_eq!(t, vec![(1, "Teil Eins"), (2, "Abschnitt 1.1"), (1, "Teil Zwei")]);
    let second = query::book_section(&env.store, m.id, outline[2].section_id, None).unwrap().unwrap();
    assert_eq!(second.page, Some(2));
    assert!(second.body.contains("Zweiter Teil"));
}

/// A named-destination tree whose kids point back to itself (a broken or hostile PDF) must not
/// keep the import busy: the walk is bounded by the nodes it visits (in-process, node by node:
/// `readers::pdf::tests::a_name_tree_is_walked_once_per_node`). Almost all of the time here is the
/// start of the two reader child processes (metadata, pages): the debug test binary takes about
/// 3 s per start on a Windows PC with the build on an external drive, over 15 s for both while
/// the whole suite runs. So the bound takes the timing scale, as the other timing assertions do.
#[test]
fn pdf_name_tree_pointing_to_itself_stays_bounded() {
    let env = env("f18-pdf-names");
    let p = env.dir.join("names.pdf");
    let c = "BT /F1 12 Tf 72 720 Td (Erster Teil ueber den Glauben) Tj ET";
    let objs = [
        "<< /Type /Catalog /Pages 2 0 R /Outlines 5 0 R /Names << /Dests 7 0 R >> >>".to_string(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 8 0 R >> >> /Contents 4 0 R >>".to_string(),
        format!("<< /Length {} >>\nstream\n{c}\nendstream", c.len()),
        "<< /Type /Outlines /First 6 0 R /Last 6 0 R /Count 1 >>".to_string(),
        "<< /Title (Teil Eins) /Parent 5 0 R /Dest (teil1) >>".to_string(),
        "<< /Kids [7 0 R 7 0 R 7 0 R 7 0 R 7 0 R 7 0 R 7 0 R 7 0 R] >>".to_string(),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>".to_string(),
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
    out.extend_from_slice(format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n", objs.len() + 1).as_bytes());
    std::fs::write(&p, out).unwrap();
    let started = std::time::Instant::now();
    let m = env.one(&p);
    let limit = std::time::Duration::from_secs_f64(10.0 * crate::budget::timing_scale());
    assert!(started.elapsed() < limit, "took {:?}", started.elapsed());
    assert_eq!(m.stats.pages, 1);
}

#[test]
fn bible_outline_and_concordance_with_strong_numbers() {
    let env = env("f18-conc");
    let m = env.one(&mybible_bible(&env));
    let outline = explore::outline(&env.store, m.id, "en").unwrap();
    let t: Vec<(Option<i64>, &str, Option<i64>)> = outline.iter().map(|n| (n.book, n.title.as_str(), n.chapters)).collect();
    assert_eq!(t, vec![(Some(1), "1. Mose", Some(1)), (Some(43), "Johannes", Some(3))]);
    let c = explore::concordance(&env.store, m.id, "Gott", 50).unwrap();
    assert_eq!(c.total, 1);
    assert_eq!(c.by_book, vec![[43, 1]]);
    assert_eq!(c.hits[0].canon_id, 43_003_016);
    assert!(c.strongs.iter().any(|s| s.strong == "G2316"), "{:?}", c.strongs);
    let c = explore::concordance(&env.store, m.id, "Schöpfung", 5).unwrap();
    assert_eq!(c.total, 31);
    assert_eq!(c.hits.len(), 5);
    assert!(c.strongs.is_empty());
    assert_eq!(explore::concordance(&env.store, m.id, "  ", 5).unwrap().total, 0);
}

/// Turns a module file into what 0.2.x wrote: no reverse index, no index version.
fn make_old(path: &Path) {
    let c = Connection::open(path).unwrap();
    c.execute_batch("DROP TABLE ref_index; DELETE FROM meta WHERE key = 'index_version';").unwrap();
}

#[test]
fn old_modules_are_indexed_in_the_background_without_data_loss() {
    let env = env("f18-upgrade");
    let p = env.dir.join("glaube.epub");
    epub(&p);
    let m = env.one(&p);
    let path = env.store.path_of(m.id).unwrap();
    make_old(&path);
    let store = ModuleStore::open(&env.store.dir).unwrap();
    // Readable as it is; no references until indexed.
    assert!(query::book_toc(&store, m.id).is_ok());
    assert!(refindex::cited_in(&store, 43_003_016, 10).is_empty());
    assert_eq!(indexer::pending(&store), vec![m.id]);
    let cancel = std::sync::atomic::AtomicBool::new(false);
    let seen = std::sync::Mutex::new(Vec::new());
    let done = indexer::run(&store, &indexer::pending(&store), Some(&[]), false, &cancel, &|p| seen.lock().unwrap().push(p.phase));
    assert_eq!((done.done, done.failed, done.phase.as_str()), (1, 0, "done"));
    assert_eq!(seen.lock().unwrap().last().map(String::as_str), Some("done"));
    assert!(indexer::pending(&store).is_empty());
    let cited = refindex::cited_in(&store, 43_003_016, 10);
    assert_eq!(cited.len(), 1, "references indexed");
    assert_eq!(store.info(m.id).unwrap().stats.refs, 2);
    assert!(store.info(m.id).unwrap().stats.refs_linked);
    // Data kept: sections, table of contents, search; the file keeps format 1 for older versions.
    assert_eq!(query::book_toc(&store, m.id).unwrap().len(), 3);
    assert_eq!(query::search_entries(&store, "Welt", Some(m.id), &[], 10).len(), 1);
    let c = Connection::open(&path).unwrap();
    let format: String = c.query_row("SELECT value FROM meta WHERE key = 'format_version'", [], |r| r.get(0)).unwrap();
    assert_eq!(format, "1");
    // A newer format number is still read (additive changes only).
    c.execute("UPDATE meta SET value = '7' WHERE key = 'format_version'", []).unwrap();
    drop(c);
    let store = ModuleStore::open(&env.store.dir).unwrap();
    assert_eq!(query::book_toc(&store, m.id).unwrap().len(), 3);
    // A cancelled run stops before (and inside) a module.
    make_old(&path);
    cancel.store(true, std::sync::atomic::Ordering::Relaxed);
    let r = indexer::run(&store, &[m.id], Some(&[]), false, &cancel, &|_| {});
    assert_eq!((r.done, r.phase.as_str()), (0, "cancelled"));
    let e = indexer::index_one(&store, m.id, Some(&[]), false, &cancel).unwrap_err();
    assert_eq!(e.code(), "cancelled", "{e}");
    assert_eq!(indexer::pending(&store), vec![m.id], "still pending after a cancel");
}

#[test]
fn failed_indexing_is_remembered_and_not_retried_at_every_start() {
    let env = env("f18-failed");
    let m = env.one(&env.file("notizen.md", "# Einleitung\n\nWie Joh 3,16 sagt.\n".as_bytes()));
    let path = env.store.path_of(m.id).unwrap();
    make_old(&path);
    Connection::open(&path).unwrap().execute_batch("DROP TABLE section;").unwrap();
    let never = std::sync::atomic::AtomicBool::new(false);
    let r = indexer::run(&env.store, &indexer::pending(&env.store), Some(&[]), false, &never, &|_| {});
    assert_eq!((r.done, r.failed), (1, 1));
    assert!(indexer::pending(&env.store).is_empty(), "not retried on the next start");
    let again = ModuleStore::open(&env.store.dir).unwrap();
    assert!(indexer::pending(&again).is_empty());
    // The mark goes with the module.
    again.delete(m.id).unwrap();
    indexer::pending(&again);
    let marks: i64 = again.index.lock().query_row("SELECT count(*) FROM module_index_failed", [], |r| r.get(0)).unwrap();
    assert_eq!(marks, 0);
}

#[test]
fn books_wait_for_the_reference_editions() {
    let env = env("f18-norefs");
    let book = env.one(&env.file("notizen.md", "# Einleitung\n\nWie Joh 3,16 sagt.\n".as_bytes()));
    let bible = env.one(&mybible_bible(&env));
    make_old(&env.store.path_of(book.id).unwrap());
    Connection::open(env.store.path_of(bible.id).unwrap()).unwrap().execute_batch("DELETE FROM meta WHERE key = 'index_version';").unwrap();
    let never = std::sync::atomic::AtomicBool::new(false);
    let e = indexer::index_one(&env.store, book.id, None, false, &never).unwrap_err();
    assert_eq!(e.code(), "no-refs");
    // A run without editions skips books (no failure, nothing written) and still does Bibles.
    let r = indexer::run(&env.store, &indexer::pending(&env.store), None, false, &never, &|_| {});
    assert_eq!((r.done, r.failed), (2, 0));
    assert_eq!(indexer::pending(&env.store), vec![book.id], "the book stays pending");
    assert!(refindex::cited_in(&env.store, 43_003_016, 10).is_empty());
    indexer::index_one(&env.store, book.id, Some(&[]), false, &never).unwrap();
    assert!(indexer::pending(&env.store).is_empty());
}

#[test]
fn results_of_a_replaced_module_are_discarded() {
    let env = env("f18-changed");
    let m = env.one(&env.file("notizen.md", "# Einleitung\n\nWie Joh 3,16 sagt und Röm 5,8.\n".as_bytes()));
    make_old(&env.store.path_of(m.id).unwrap());
    let before = env.store.info(m.id).unwrap().stats.refs;
    let never = std::sync::atomic::AtomicBool::new(false);
    // Another source swapped in while indexing ran (as an update or undo would do).
    let swap = || {
        env.store.index.lock().execute("UPDATE module SET source_sha = 'other' WHERE id = ?1", [m.id]).unwrap();
    };
    let e = indexer::index_with(&env.store, m.id, Some(&[]), false, &never, &swap).unwrap_err();
    assert_eq!(e.code(), "changed");
    assert_eq!(env.store.info(m.id).unwrap().stats.refs, before, "nothing recorded");
    assert_eq!(indexer::pending(&env.store), vec![m.id], "index version not set");
    // Deleted meanwhile: discarded as well.
    let gone = || {
        env.store.delete(m.id).unwrap();
    };
    assert_eq!(indexer::index_with(&env.store, m.id, Some(&[]), false, &never, &gone).unwrap_err().code(), "changed");
}

#[test]
fn a_book_with_unreadable_sections_keeps_the_readers_detection() {
    let env = env("f18-partial");
    let m = env.one(&env.file("notizen.md", "# Buch\n\n## Eins\n\nWie Joh 3,16 sagt, ist die Liebe geduldig.\n\n## Zwei\n\nUnd nach 1 Kor 13,4 ist die Liebe geduldig.\n".as_bytes()));
    let path = env.store.path_of(m.id).unwrap();
    make_old(&path);
    Connection::open(&path).unwrap().execute_batch("UPDATE section SET body = 'kaputt' WHERE plain LIKE '%Joh 3,16%';").unwrap();
    let never = std::sync::atomic::AtomicBool::new(false);
    let info = indexer::index_one(&env.store, m.id, Some(&[]), false, &never).unwrap();
    assert!(!info.stats.refs_linked, "not every section is linked");
    assert_eq!(info.stats.refs, 1, "the readable section is indexed");
    assert_eq!(refindex::cited_in(&env.store, 46_013_004, 10).len(), 1);
}

#[test]
fn modules_stay_readable_and_manageable_while_a_book_is_indexed() {
    let env = env("f18-concurrent");
    let mut md = String::new();
    for s in 0..400 {
        md.push_str(&format!("## Abschnitt {s}\n\nWie Joh 3,16 sagt und nach Röm 5,8 und Kol 2,16. {}\n\n", "Mehr Text. ".repeat(30)));
    }
    let big = env.one(&env.file("gross.md", md.as_bytes()));
    let other = env.one(&env.file("klein.md", "# Klein\n\nNach 1 Kor 13,4.\n".as_bytes()));
    make_old(&env.store.path_of(big.id).unwrap());
    let store = std::sync::Arc::new(ModuleStore::open(&env.store.dir).unwrap());
    let worker = {
        let store = store.clone();
        std::thread::spawn(move || indexer::index_one(&store, big.id, Some(&[]), true, &std::sync::atomic::AtomicBool::new(false)))
    };
    // Readers never see the module vanish ([module:not-found]) or fail while it is indexed.
    let mut reads = 0;
    while !worker.is_finished() {
        assert!(store.info(big.id).is_some());
        query::book_toc(&store, big.id).unwrap();
        assert!(query::book_section(&store, big.id, None, None).unwrap().is_some());
        reads += 1;
    }
    let info = worker.join().unwrap().unwrap();
    assert!(reads > 0);
    assert_eq!(info.stats.refs, 1200);
    assert_eq!(refindex::cited_in(&store, 45_005_008, 500).len(), 200, "bounded by the limit");
    store.delete(other.id).unwrap();
    assert!(store.info(other.id).is_none());
}

#[test]
fn a_full_rebuild_keeps_bibles_complete() {
    let env = env("f18-rebuild");
    let m = env.one(&mybible_bible(&env));
    let never = std::sync::atomic::AtomicBool::new(false);
    let re = indexer::index_one(&env.store, m.id, Some(&[]), true, &never).unwrap();
    assert_eq!(re.stats.verses, m.stats.verses);
    assert_eq!(explore::concordance(&env.store, m.id, "Gott", 5).unwrap().total, 1);
    assert!(indexer::pending(&env.store).is_empty());
}

/// Budget (PLAN F18): one search over 20 imported modules plus the reverse reference index, warm,
/// under 300 ms (median of the budget suite; fixture only, so it runs without a content package).
#[test]
fn budget_search_over_20_imported_modules() {
    let env = env("f18-budget");
    for i in 0..20 {
        let mut md = format!("# Buch {i}\n\n");
        for s in 0..60 {
            md.push_str(&format!("## Abschnitt {s}\n\nIn Buch {i} steht im Abschnitt {s}, dass Gott die Welt liebt (Joh 3,16) und dass Glaube und Werke zusammengehören. {}\n\n", "Weitere Worte. ".repeat(40)));
        }
        env.one(&env.file(&format!("buch{i}.md"), md.as_bytes()));
    }
    assert_eq!(env.store.count(), 20);
    let hits = explore::search_all(&env.store, "Glaube Werke", None, 80);
    let cited = refindex::cited_in(&env.store, 43_003_016, 40);
    assert_eq!((hits.entries.len(), cited.len()), (80, 40));
    crate::budget::check("search over 20 imported books (fixture)", crate::budget::limits::MODULE_SEARCH, || {
        crate::budget::measure(crate::budget::RUNS, || {
            explore::search_all(&env.store, "Glaube Werke", None, 80);
            refindex::cited_in(&env.store, 43_003_016, 40)
        })
    });
}

/// Full backup (F19): book files with the reverse index, and older ones without it, are taken;
/// a `ref_index` of another shape is refused like any other foreign table.
#[test]
fn backups_take_books_with_and_without_the_reverse_index() {
    let env = env("f18-backup");
    env.one(&env.file("notizen.md", "# Einleitung\n\nWie Joh 3,16 sagt.\n".as_bytes()));
    let rows = env.store.backup_rows().unwrap();
    let target = ModuleStore::open(&env.dir.join("other")).unwrap();
    let (info, path, sha) = &rows[0];
    let staged = env.dir.join("staged.db");
    for (sql, ok) in [("", true), ("DROP TABLE ref_index;", true), ("DROP TABLE ref_index; CREATE TABLE ref_index (x);", false)] {
        std::fs::copy(path, &staged).unwrap();
        Connection::open(&staged).unwrap().execute_batch(sql).unwrap();
        let r = target.adopt(&staged, info, sha);
        assert_eq!(r.is_ok(), ok, "{sql}: {r:?}");
        if let Ok(Some(id)) = r {
            target.delete(id).unwrap();
        }
    }
}
