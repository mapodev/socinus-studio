//! P3 (0.3.1): Word documents as Word, LibreOffice, Google Docs and pandoc write them become real
//! books on both import paths ("My books" and the module manager): headings → TOC, references
//! linked (also next to note markers, with no-break spaces, soft hyphens and no-break hyphens),
//! the reverse index and full-text search filled, footnotes kept and linked both ways.

use super::*;
use crate::modules::personal::{self, BookMeta};
use crate::modules::rich::Block;
use crate::modules::{explore, refindex};

const W: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const W_STRICT: &str = "http://purl.oclc.org/ooxml/wordprocessingml/main";

/// `word/document.xml` the way Word (German UI) writes it: rsids, `proofErr`, bookmarks, a TOC
/// content control, fields, a hyperlink, a smart tag, tracked changes, a content control, a
/// table, footnote references (one in a heading), an endnote, no-break spaces, a soft hyphen and
/// a no-break hyphen inside references.
fn word_document(ns: &str) -> String {
    let rs = r#"w:rsidR="00A1B2C3" w:rsidRDefault="00A1B2C3" w14:paraId="1A2B3C4D""#;
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:w="{ns}" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" mc:Ignorable="w14"><w:body>
<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/><w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>
<w:p {rs}><w:pPr><w:pStyle w:val="Inhaltsverzeichnisberschrift"/></w:pPr><w:r><w:t>Inhaltsverzeichnis</w:t></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="Verzeichnis1"/><w:tabs><w:tab w:val="right" w:leader="dot" w:pos="9062"/></w:tabs></w:pPr><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \o "1-3" \h \z \u </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:hyperlink w:anchor="_Toc1"><w:r><w:t>Einleitung</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>1</w:t></w:r></w:hyperlink><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>
</w:sdtContent></w:sdt>
<w:p {rs}><w:pPr><w:pStyle w:val="berschrift1"/></w:pPr><w:bookmarkStart w:id="0" w:name="_Toc1"/><w:r><w:t>Einleitung</w:t></w:r><w:bookmarkEnd w:id="0"/><w:r><w:rPr><w:rStyle w:val="Funotenzeichen"/></w:rPr><w:footnoteReference w:id="1"/></w:r></w:p>
<w:p {rs}><w:r><w:rPr><w:lang w:val="de-DE"/></w:rPr><w:t xml:space="preserve">Paulus schreibt in </w:t></w:r><w:proofErr w:type="spellStart"/><w:r w:rsidR="00F1"><w:t>Kol</w:t></w:r><w:proofErr w:type="spellEnd"/><w:r w:rsidR="00F2"><w:t xml:space="preserve"> 2</w:t></w:r><w:r><w:lastRenderedPageBreak/><w:t>,16</w:t></w:r><w:r><w:rPr><w:rStyle w:val="Funotenzeichen"/></w:rPr><w:footnoteReference w:id="2"/></w:r><w:r><w:t xml:space="preserve">, dass niemand richten soll. Vgl. </w:t></w:r><w:bookmarkStart w:id="5" w:name="roem"/><w:r><w:t>Röm 14</w:t></w:r><w:bookmarkEnd w:id="5"/><w:r><w:t>,5.</w:t></w:r></w:p>
<w:p {rs}><w:pPr><w:rPr/></w:pPr><w:r><w:t xml:space="preserve">Am Anfang (1.&#x202F;Mose&#xA0;1,1) und Joh.&#xA0;3,16; dazu Rö&#xAD;mer 8,28</w:t></w:r><w:r><w:noBreakHyphen/></w:r><w:r><w:t xml:space="preserve">30 sowie Mt 5–7; vgl. V.&#xA0;12.</w:t></w:r></w:p>
<w:p {rs}><w:hyperlink r:id="rId9"><w:r><w:rPr><w:rStyle w:val="Hyperlink"/></w:rPr><w:t>Gal 4,10</w:t></w:r></w:hyperlink><w:r><w:t xml:space="preserve"> und </w:t></w:r><w:smartTag w:uri="urn:schemas-microsoft-com:office:smarttags" w:element="place"><w:r><w:t>Eph 2,15</w:t></w:r></w:smartTag><w:r><w:t xml:space="preserve"> (Seite </w:t></w:r><w:fldSimple w:instr=" PAGE "><w:r><w:t>3</w:t></w:r></w:fldSimple><w:r><w:t xml:space="preserve">), siehe </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> REF roem \h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>Hebr 4,9</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r><w:r><w:t>.</w:t></w:r></w:p>
<w:p {rs}><w:r><w:t xml:space="preserve">Jesus sagt in </w:t></w:r><w:del w:id="10" w:author="Jan"><w:r><w:delText>Joh 3,17</w:delText></w:r></w:del><w:moveFrom w:id="12" w:author="Jan"><w:r><w:t>VERSCHOBEN</w:t></w:r></w:moveFrom><w:ins w:id="11" w:author="Jan"><w:r><w:t>Mk 2,27</w:t></w:r></w:ins><w:r><w:t xml:space="preserve">, der Sabbat sei für den Menschen da.</w:t></w:r></w:p>
<w:sdt><w:sdtPr><w:alias w:val="Zitat"/></w:sdtPr><w:sdtContent><w:p><w:pPr><w:pStyle w:val="Zitat"/></w:pPr><w:r><w:t>Gedenke des Sabbattages</w:t></w:r><w:r><w:br/></w:r><w:r><w:t>(2. Mose 20,8)</w:t></w:r></w:p></w:sdtContent></w:sdt>
<w:p {rs}><w:pPr><w:pStyle w:val="Standard"/><w:pPrChange w:id="13" w:author="Jan"><w:pPr><w:pStyle w:val="berschrift1"/></w:pPr></w:pPrChange></w:pPr><w:r><w:t>Früher eine Überschrift, jetzt Text.</w:t></w:r></w:p>
<w:p {rs}><w:pPr><w:pStyle w:val="berschrift2"/></w:pPr><w:r><w:t>Die Bergpredigt</w:t></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="Listenabsatz"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Zweitens: 1 Kor 13,4–7</w:t></w:r></w:p>
<w:tbl><w:tblPr><w:tblStyle w:val="Tabellenraster"/></w:tblPr><w:tr><w:tc><w:p><w:r><w:t>Lk 4,16</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Jesus in der Synagoge</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
<w:p {rs}><w:pPr><w:pStyle w:val="berschrift1"/></w:pPr><w:r><w:t>Schluss</w:t></w:r></w:p>
<w:p {rs}><w:r><w:t>Offb 1,10 spricht vom Tag des Herrn.</w:t></w:r><w:r><w:rPr><w:rStyle w:val="Endnotenzeichen"/></w:rPr><w:endnoteReference w:id="2"/></w:r></w:p>
<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>"#
    )
}

fn word_styles(ns: &str) -> String {
    let ps = |id: &str, name: &str, extra: &str| format!(r#"<w:style w:type="paragraph" w:styleId="{id}"><w:name w:val="{name}"/><w:basedOn w:val="Standard"/><w:qFormat/>{extra}</w:style>"#);
    format!(
        r#"<w:styles xmlns:w="{ns}"><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="24"/><w:lang w:val="de-DE"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Standard"><w:name w:val="Normal"/></w:style>{}{}{}{}{}{}<w:style w:type="character" w:styleId="Funotenzeichen"><w:name w:val="footnote reference"/><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style></w:styles>"#,
        ps("berschrift1", "heading 1", r#"<w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr>"#),
        ps("berschrift2", "heading 2", r#"<w:pPr><w:outlineLvl w:val="1"/></w:pPr>"#),
        ps("Zitat", "Quote", ""),
        ps("Listenabsatz", "List Paragraph", ""),
        ps("Verzeichnis1", "toc 1", ""),
        ps("Inhaltsverzeichnisberschrift", "TOC Heading", r#"<w:pPr><w:outlineLvl w:val="9"/></w:pPr>"#),
    )
}

fn word_notes(ns: &str, kind: &str, texts: &[(u32, &str)]) -> String {
    let items: String = texts
        .iter()
        .map(|(id, t)| format!(r#"<w:{kind} w:id="{id}"><w:p><w:r><w:rPr><w:rStyle w:val="Funotenzeichen"/></w:rPr><w:{kind}Ref/></w:r><w:r><w:t xml:space="preserve"> </w:t></w:r><w:r><w:t>{t}</w:t></w:r></w:p></w:{kind}>"#))
        .collect();
    format!(r#"<w:{kind}s xmlns:w="{ns}"><w:{kind} w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:{kind}><w:{kind} w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:{kind}>{items}</w:{kind}s>"#)
}

/// A Word document with its package relationships; `main` is the name of the main part, `ns`
/// the WordprocessingML namespace (Transitional or Strict), `bom` a UTF-8 BOM before its XML.
fn word_docx(path: &Path, ns: &str, main: &str, bom: bool) {
    let rel_ns = if ns == W_STRICT { "http://purl.oclc.org/ooxml/officeDocument/relationships" } else { "http://schemas.openxmlformats.org/officeDocument/2006/relationships" };
    let root_rels = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{rel_ns}/officeDocument" Target="{main}"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>"#
    );
    let (dir, file) = main.rsplit_once('/').unwrap();
    let doc_rels = format!(
        r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{rel_ns}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="{rel_ns}/footnotes" Target="footnotes.xml"/><Relationship Id="rId3" Type="{rel_ns}/endnotes" Target="endnotes.xml"/><Relationship Id="rId9" Type="{rel_ns}/hyperlink" Target="https://example.org/" TargetMode="External"/></Relationships>"#
    );
    let mut document = if bom { vec![0xEF, 0xBB, 0xBF] } else { Vec::new() };
    document.extend_from_slice(word_document(ns).as_bytes());
    let foot = word_notes(ns, "footnote", &[(1, "Überarbeitete Fassung einer Predigt."), (2, "So auch Hebr 10,1 und 1.&#xA0;Kor.&#xA0;13,5.")]);
    let end = word_notes(ns, "endnote", &[(2, "Vgl. 5. Mose 5,12-15.")]);
    // Word writes no title and no language into core.xml.
    let core = br#"<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title></dc:title><dc:creator>Marcin</dc:creator></cp:coreProperties>"#;
    let rels_name = format!("{dir}/_rels/{file}.rels");
    zip_of(
        path,
        &[
            ("[Content_Types].xml", b"<Types/>"),
            ("_rels/.rels", root_rels.as_bytes()),
            (main, &document),
            (rels_name.as_str(), doc_rels.as_bytes()),
            (&format!("{dir}/styles.xml"), word_styles(ns).as_bytes()),
            (&format!("{dir}/footnotes.xml"), foot.as_bytes()),
            (&format!("{dir}/endnotes.xml"), end.as_bytes()),
            ("word/comments.xml", format!(r#"<w:comments xmlns:w="{ns}"><w:comment w:id="0"><w:p><w:r><w:t>KOMMENTAR</w:t></w:r></w:p></w:comment></w:comments>"#).as_bytes()),
            ("docProps/core.xml", core),
            ("word/media/image1.png", &[0x89, b'P', b'N', b'G']),
        ],
    );
}

fn quiet() -> import::ProgressFn {
    Arc::new(|_| {})
}

/// Sections of a book: (title, anchor, blocks).
fn sections(env: &Env, id: i64) -> Vec<(String, Option<String>, Vec<Block>)> {
    env.store
        .with(id, |c| {
            let mut s = c.prepare("SELECT title, anchor, body FROM section ORDER BY ordinal")?;
            let rows = s.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, String>(2)?)))?;
            Ok(rows.map(|r| r.map(|(t, a, b)| (t, a, serde_json::from_str::<Vec<Block>>(&b).unwrap()))).collect::<std::result::Result<Vec<_>, _>>()?)
        })
        .unwrap()
}

fn text(b: &Block) -> String {
    b.s.iter().map(|s| s.t.as_str()).collect()
}

/// Linked references of a book as written: (label, range).
fn linked(secs: &[(String, Option<String>, Vec<Block>)]) -> Vec<(String, [i64; 2])> {
    secs.iter().flat_map(|s| s.2.iter()).flat_map(refindex::block_refs).map(|(r, label, _, _)| (label, r)).collect()
}

/// Checks the book compiled from [`word_docx`] (either import path).
fn check_word_book(env: &Env, id: i64) {
    let toc: Vec<(i64, String)> = query::book_toc(&env.store, id).unwrap().into_iter().map(|t| (t.level, t.title)).collect();
    // Headings without their note marker; Word's own TOC, the tracked-change heading and the table
    // of contents heading are no entries; the notes get a German title (guessed from the text).
    assert_eq!(toc, vec![(1, "Einleitung".to_string()), (2, "Die Bergpredigt".into()), (1, "Schluss".into()), (1, "Anmerkungen".into())]);
    let secs = sections(env, id);
    let all: Vec<String> = secs.iter().flat_map(|s| s.2.iter()).map(text).collect();
    let joined = all.join("\n");
    for gone in ["Inhaltsverzeichnis", "Joh 3,17", "VERSCHOBEN", "KOMMENTAR", "REF roem", "TOC \\o"] {
        assert!(!joined.contains(gone), "{gone} must not be in the book:\n{joined}");
    }
    assert!(joined.contains("Paulus schreibt in Kol 2,162, dass niemand richten soll."), "{joined}");
    assert!(joined.contains("dazu Römer 8,28-30 sowie"), "soft hyphen dropped, no-break hyphen kept: {joined}");
    assert!(joined.contains("Jesus sagt in Mk 2,27, der Sabbat"), "{joined}");
    assert!(joined.contains("Früher eine Überschrift, jetzt Text."), "{joined}");
    let refs = linked(&secs);
    let has = |label: &str, r: [i64; 2]| refs.iter().any(|(l, x)| l.replace('\u{a0}', " ") == label && *x == r);
    assert!(has("Kol 2,16", [51_002_016, 51_002_016]), "reference before a note marker: {refs:?}");
    assert!(has("Römer 8,28-30", [45_008_028, 45_008_030]), "{refs:?}");
    assert!(has("1. Mose 1,1", [1_001_001, 1_001_001]), "{refs:?}");
    assert!(has("Joh. 3,16", [43_003_016, 43_003_016]), "{refs:?}");
    for label in ["Röm 14,5", "Gal 4,10", "Eph 2,15", "Hebr 4,9", "Mk 2,27", "2. Mose 20,8", "1 Kor 13,4–7", "Lk 4,16", "Offb 1,10", "Hebr 10,1", "5. Mose 5,12-15"] {
        assert!(refs.iter().any(|(l, _)| l == label), "{label} not linked: {refs:?}");
    }
    // Reverse index ("Cited in your books").
    let kol = refindex::cited_in(&env.store, 51_002_016, 10);
    assert_eq!(kol.len(), 1);
    assert_eq!((kol[0].label.as_str(), kol[0].section_title.as_str()), ("Kol 2,16", "Einleitung"));
    // The snippet shows the reference without the glued marker ("Kol 2,16, dass", not "2,162").
    assert!(kol[0].snippet.contains("Kol 2,16") && !kol[0].snippet.contains("2,162"), "{}", kol[0].snippet);
    let romans = refindex::cited_in(&env.store, 45_008_029, 10);
    assert_eq!(romans.iter().map(|c| c.label.as_str()).collect::<Vec<_>>(), vec!["Römer 8,28-30"]);
    let in_note = refindex::cited_in(&env.store, 58_010_001, 10);
    assert_eq!(in_note.len(), 1, "references in footnotes are indexed");
    assert_eq!(in_note[0].section_title, "Anmerkungen");
    // Full-text search: the heading word next to its note marker, the word with a soft hyphen.
    for q in ["Einleitung", "Römer", "Synagoge", "richten"] {
        assert!(!explore::search_all(&env.store, q, Some(id), 10).entries.is_empty(), "search {q}");
    }
    // Footnotes: kept in the notes section, each marker links to its note and back.
    let notes = secs.iter().find(|s| s.0 == "Anmerkungen").unwrap();
    let note_text: Vec<String> = notes.2.iter().map(text).collect();
    assert_eq!(note_text, vec!["1 Überarbeitete Fassung einer Predigt.", "2 So auch Hebr 10,1 und 1. Kor. 13,5.", "3 Vgl. 5. Mose 5,12-15."]);
    let notes_anchor = notes.1.clone().expect("the notes section has an anchor");
    let marker = secs.iter().flat_map(|s| s.2.iter()).flat_map(|b| b.s.iter()).find(|s| s.sup && s.t == "2" && s.a.is_some()).expect("note marker 2 linked");
    assert_eq!(marker.a.as_deref(), Some(format!("{notes_anchor}#fn2").as_str()));
    assert_eq!(notes.2[1].ids, vec!["fn2".to_string()]);
    let back = notes.2[1].s[0].a.clone().expect("note number links back");
    let (sec_anchor, frag) = back.split_once('#').unwrap();
    assert_eq!(frag, "fnref2");
    let target = query::book_section(&env.store, id, None, Some(&back)).unwrap().unwrap();
    assert_eq!(target.title, "Einleitung");
    assert!(secs.iter().any(|s| s.1.as_deref() == Some(sec_anchor) && s.2.iter().any(|b| b.ids.contains(&"fnref2".to_string()))));
    let opened = query::book_section(&env.store, id, None, marker.a.as_deref()).unwrap().unwrap();
    assert_eq!(opened.title, "Anmerkungen");
}

#[test]
fn word_document_becomes_a_book_on_the_shelf() {
    let env = env("p3-shelf");
    let src = env.dir.join("Predigt.DOCX");
    word_docx(&src, W, "word/document.xml", false);
    assert!(personal::is_book_file(&src));
    let (info, _) = personal::create(&env.store, &src, &BookMeta::default(), &[], quiet()).unwrap();
    assert_eq!((info.title.as_str(), info.author.as_str(), info.format.as_str()), ("Predigt", "Marcin", "docx"));
    check_word_book(&env, info.id);
}

#[test]
fn word_document_through_the_module_manager_macro_and_template_files_strict_and_document2() {
    for (name, ns, main, bom) in [
        ("Predigt.docm", W, "word/document.xml", false),
        ("Vorlage.dotx", W, "word/document.xml", false),
        // Word "Strict Open XML" with a UTF-8 BOM before the document part.
        ("Strict.docx", W_STRICT, "word/document.xml", true),
        // Word for the web and some converters name the main part differently.
        ("Online.docx", W, "word/document2.xml", false),
    ] {
        let env = env("p3-modules");
        let src = env.dir.join(name);
        word_docx(&src, ns, main, bom);
        assert!(personal::is_book_file(&src), "{name}");
        assert_eq!(crate::modules::sniff::detect(&src).unwrap(), crate::modules::sniff::Detected::Docx, "{name}");
        let m = env.one(&src);
        assert_eq!(m.kind, ModuleKind::Book, "{name}");
        assert_eq!(m.title, name.rsplit_once('.').unwrap().0, "{name}");
        check_word_book(&env, m.id);
    }
}

/// A document typed with direct formatting only (TextEdit, Pages, many hand-made Word files):
/// larger and bold lines become headings, so the book still gets a table of contents.
#[test]
fn hand_formatted_headings_become_the_table_of_contents() {
    let env = env("p3-manual");
    let p = |sz: u32, bold: bool, t: &str| {
        format!(r#"<w:p><w:pPr><w:jc w:val="center"/><w:rPr><w:sz w:val="{sz}"/></w:rPr></w:pPr><w:r><w:rPr>{}<w:sz w:val="{sz}"/></w:rPr><w:t xml:space="preserve">{t}</w:t></w:r></w:p>"#, if bold { "<w:b/>" } else { "" })
    };
    let body = "Ein Absatz mit Text, der so lang ist wie ein gewöhnlicher Absatz in einer Predigt über Joh 3,16.";
    let mut doc = String::from(r#"<w:document xmlns:w="w"><w:body>"#);
    doc += &p(48, true, "Der Sabbat und das Gesetz");
    doc += &p(24, false, "Jan Kowalski");
    doc += &p(40, true, "Einleitung");
    for _ in 0..3 {
        doc += &p(24, false, body);
    }
    doc += &p(32, true, "Die Bergpredigt");
    doc += &p(24, false, body);
    // A table head typed as two bold lines, and a bold sentence: no headings.
    doc += &p(24, true, "Stelle");
    doc += &p(24, true, "Thema");
    doc += &p(24, true, "Das ist ein fetter Satz.");
    doc += &p(24, false, body);
    doc += &p(40, true, "Schluss");
    doc += &p(24, false, body);
    doc += "</w:body></w:document>";
    let src = env.dir.join("handformatiert.docx");
    zip_of(&src, &[("[Content_Types].xml", b"<Types/>"), ("word/document.xml", doc.as_bytes())]);
    let m = env.one(&src);
    let toc: Vec<(i64, String)> = query::book_toc(&env.store, m.id).unwrap().into_iter().map(|t| (t.level, t.title)).collect();
    assert_eq!(toc, vec![(1, "Der Sabbat und das Gesetz".to_string()), (1, "Einleitung".into()), (2, "Die Bergpredigt".into()), (1, "Schluss".into())]);
    assert_eq!(refindex::cited_in(&env.store, 43_003_016, 10).len(), 6);
}

/// A lecture typed without any style or formatting ("ohne Format": every line is a plain
/// paragraph of body type): numbered outline lines ("1. EINLEITUNG: …") and chapter lines
/// ("Kapitel 1 – …") become the table of contents; reference lines, numbered list items, a
/// numbered sentence and a book name with ordinal ("2. Mose 20,8: …") stay text.
#[test]
fn outline_lines_of_an_unformatted_lecture_become_the_table_of_contents() {
    let lines = [
        "VORTRAGSTEXT – Der Sabbat: Gebot, Erfüllung und Ruhe",
        "Verse: Elberfelder 1905",
        "",
        "1. EINLEITUNG: Warum dieses Thema (ca. 5 Min.)",
        "Guten Abend. Heute schauen wir gemeinsam auf eine alte Frage, die viele Gemeinden bewegt.",
        "Wir lesen die Texte so, wie sie dastehen, und fragen erst danach nach der Auslegung.",
        "",
        "2. GRUNDLAGE: Das Gebot (ca. 5 Min.)",
        "2. Mose 20,8: „Gedenke des Sabbattages …“",
        "Hier sehen wir die Reihenfolge: Schöpfung → Gebot → Ruhe.",
        "",
        "3. TEIL 1: Jesus und der Sabbat (ca. 10 Min.)",
        "",
        "Kapitel 1 – Der Herr des Sabbats",
        "Mk 2,27: „Der Sabbat ist um des Menschen willen gemacht …“",
        "Mk 2,28 – Der Menschensohn",
        "1) Erstens: Er heilt am Sabbat (Lk 6,9).",
        "2) Zweitens: Er lehrt in der Synagoge (Lk 4,16).",
        "1. Das ist ein gewöhnlicher Satz mit einer Zahl am Anfang.",
        "",
        "Kapitel 2–3 – Paulus und die Gemeinden",
        "Kol 2,16: „So lasst euch nun von niemand ein Gewissen machen …“",
        "Analyse: Der Schatten weist auf den Körper hin.",
        "",
        "4. SCHLUSSWORT (ca. 3 Min.)",
        "Finales Amen: Hebr 4,9 – „… es bleibt noch eine Ruhe vorhanden.“",
    ];
    let mut doc = String::from(r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>"#);
    for t in lines {
        if t.is_empty() {
            doc += "<w:p/>";
        } else {
            doc += &format!(r#"<w:p w:rsidR="003D63C4"><w:r><w:t xml:space="preserve">{t}</w:t></w:r></w:p>"#);
        }
    }
    doc += "</w:body></w:document>";
    for shelf in [true, false] {
        let env = env(if shelf { "p3-plain-shelf" } else { "p3-plain-mod" });
        let src = env.dir.join("VORTRAG ohne Format.docx");
        zip_of(&src, &[("[Content_Types].xml", b"<Types/>"), ("word/document.xml", doc.as_bytes())]);
        let id = if shelf { personal::create(&env.store, &src, &BookMeta::default(), &[], quiet()).unwrap().0.id } else { env.one(&src).id };
        let toc: Vec<(i64, String)> = query::book_toc(&env.store, id).unwrap().into_iter().map(|t| (t.level, t.title)).collect();
        assert_eq!(
            toc,
            vec![
                (1, "VORTRAGSTEXT – Der Sabbat: Gebot, Erfüllung und Ruhe".to_string()),
                (1, "1. EINLEITUNG: Warum dieses Thema (ca. 5 Min.)".into()),
                (1, "2. GRUNDLAGE: Das Gebot (ca. 5 Min.)".into()),
                (1, "3. TEIL 1: Jesus und der Sabbat (ca. 10 Min.)".into()),
                (2, "Kapitel 1 – Der Herr des Sabbats".into()),
                (2, "Kapitel 2–3 – Paulus und die Gemeinden".into()),
                (1, "4. SCHLUSSWORT (ca. 3 Min.)".into()),
            ],
            "shelf: {shelf}"
        );
        let mk = refindex::cited_in(&env.store, 41_002_027, 10);
        assert_eq!(mk.iter().map(|c| c.section_title.as_str()).collect::<Vec<_>>(), vec!["Kapitel 1 – Der Herr des Sabbats"]);
        let ex = refindex::cited_in(&env.store, 2_020_008, 10);
        assert_eq!(ex.iter().map(|c| c.section_title.as_str()).collect::<Vec<_>>(), vec!["2. GRUNDLAGE: Das Gebot (ca. 5 Min.)"]);
        let all: Vec<String> = sections(&env, id).iter().flat_map(|s| s.2.iter()).map(text).collect();
        assert!(all.iter().any(|t| t == "1. Das ist ein gewöhnlicher Satz mit einer Zahl am Anfang."), "{all:?}");
        assert!(all.iter().any(|t| t == "Verse: Elberfelder 1905"), "{all:?}");
    }
}

/// Web pages and EPUB chapters mark note references by attributes and CSS (pandoc, Project
/// Gutenberg, Wikisource): the marker stays a superscript link to its note, the note links back,
/// and a marker glued to a reference ("Röm 1,17¹") neither hides it nor changes its verse.
/// Word's "Save as Web Page" names the note targets with `name`, not `id`.
#[test]
fn notes_of_a_word_web_page_are_linked_both_ways() {
    let env = env("p3-word-html-notes");
    let html = r##"<html><head><meta charset="utf-8"><title>Vortrag</title></head><body lang=DE>
<div class=WordSection1>
<p class=MsoNormal>Luther las Röm 1,17<a style='mso-footnote-id:ftn1' href="#_ftn1" name="_ftnref1" title=""><span class=MsoFootnoteReference><span class=MsoFootnoteReference>[1]</span></span></a> und fand das Evangelium.</p>
</div>
<div style='mso-element:footnote-list'><br clear=all><hr align=left size=1 width="33%">
<div style='mso-element:footnote' id=ftn1>
<p class=MsoFootnoteText><a style='mso-footnote-id:ftn1' href="#_ftnref1" name="_ftn1" title=""><span class=MsoFootnoteReference><span class=MsoFootnoteReference>[1]</span></span></a> Vgl. Gal 3,11.</p>
</div></div></body></html>"##;
    let src = env.dir.join("vortrag.htm");
    std::fs::write(&src, html).unwrap();
    let m = env.one(&src);
    let secs = sections(&env, m.id);
    let marks: Vec<&crate::modules::rich::Span> = secs.iter().flat_map(|s| s.2.iter()).flat_map(|b| b.s.iter()).filter(|s| s.t == "[1]").collect();
    assert_eq!(marks.len(), 2, "{secs:?}");
    assert!(marks[0].sup && marks[0].a.as_deref().is_some_and(|a| a.ends_with("#_ftn1")), "{:?}", marks[0]);
    assert!(marks[1].a.as_deref().is_some_and(|a| a.ends_with("#_ftnref1")), "{:?}", marks[1]);
}

#[test]
fn notes_of_a_web_page_are_linked_both_ways() {
    let env = env("p3-html-notes");
    let html = r##"<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><title>Predigt</title></head><body>
<h1>Einleitung</h1>
<p>Luther las Röm 1,17<a href="#fn1" class="footnote-ref" id="fnref1" role="doc-noteref">1</a> und fand das Evangelium.</p>
<p>Paulus nennt Hab 2,4<a id="FNanchor_2" href="#Footnote_2" class="fnanchor">[2]</a> als Zeugen.</p>
<h1>Schluss</h1>
<p>Amen.</p>
<section class="footnotes" role="doc-endnotes"><hr><ol>
<li id="fn1"><p>Vgl. Gal 3,11. <a href="#fnref1" class="footnote-back" role="doc-backlink">↩</a></p></li>
</ol></section>
<div class="footnote"><p><a id="Footnote_2" href="#FNanchor_2" class="label">[2]</a> So auch Hebr 10,38.</p></div>
</body></html>"##;
    let src = env.dir.join("predigt.html");
    std::fs::write(&src, html).unwrap();
    let m = env.one(&src);
    let secs = sections(&env, m.id);
    let spans: Vec<&crate::modules::rich::Span> = secs.iter().flat_map(|s| s.2.iter()).flat_map(|b| b.s.iter()).collect();
    for (marker, target) in [("1", "#fn1"), ("[2]", "#Footnote_2")] {
        let s = spans.iter().find(|s| s.t == marker).unwrap_or_else(|| panic!("{marker}: {spans:?}"));
        assert!(s.sup && s.a.as_deref().is_some_and(|a| a.ends_with(target)), "{marker}: {s:?}");
    }
    let back = spans.iter().find(|s| s.t == "↩").unwrap();
    assert!(back.a.as_deref().is_some_and(|a| a.ends_with("#fnref1")), "{back:?}");
    let refs: Vec<[i64; 2]> = linked(&secs).into_iter().map(|r| r.1).collect();
    for id in [45_001_017, 35_002_004, 48_003_011, 58_010_038] {
        assert!(refs.contains(&[id, id]), "{id}: {refs:?}");
    }
}

/// A reference in a heading is linked like one in the text: the heading opens its section's body
/// (the reader shows it as the section's title), and the TOC keeps the plain title.
#[test]
fn references_in_headings_are_linked() {
    let env = env("p3-headings");
    let html = env.dir.join("Predigt.html");
    std::fs::write(&html, "<html><body><h1>Zur Auslegung von Röm 9,5</h1><p>Paulus nennt in Röm 9,5 den Christus.</p><h2>Joh 17 im Zusammenhang</h2><p>Das Gebet des Sohnes zum Vater.</p></body></html>").unwrap();
    let md = env.dir.join("Predigt.md");
    std::fs::write(&md, "# Zur Auslegung von Röm 9,5\n\nPaulus nennt in Röm 9,5 den Christus.\n\n## Joh 17 im Zusammenhang\n\nDas Gebet des Sohnes zum Vater.\n").unwrap();
    for src in [html, md] {
        let (info, _) = personal::create(&env.store, &src, &BookMeta::default(), &[], quiet()).unwrap();
        let toc: Vec<String> = query::book_toc(&env.store, info.id).unwrap().into_iter().map(|t| t.title).collect();
        assert_eq!(toc, vec!["Zur Auslegung von Röm 9,5".to_string(), "Joh 17 im Zusammenhang".into()], "{src:?}");
        let secs = sections(&env, info.id);
        assert!(secs.iter().all(|s| s.2.first().is_some_and(|b| b.k.starts_with('h') && text(b) == s.0)), "{src:?}: {secs:?}");
        assert_eq!(
            linked(&secs),
            vec![("Röm 9,5".to_string(), [45_009_005, 45_009_005]), ("Röm 9,5".into(), [45_009_005, 45_009_005]), ("Joh 17".into(), [43_017_000, 43_017_999])],
            "{src:?}"
        );
    }
}

/// Plain text with underlined headings ("Title" over "====", "Part" over "----") and Markdown
/// headings with emphasis, escapes and closing hashes: the section title is the heading as the
/// reader shows it, and the underline is no text.
#[test]
fn underlined_and_marked_up_headings_become_clean_titles() {
    let env = env("p3-underlined");
    let txt = env.dir.join("Notizen.txt");
    std::fs::write(&txt, "Notizen Hauskreis\n=================\n\nStand: Abend Nr. 7\n\nThema 1: Der Prolog (Joh 1)\n---------------------------\n\nJoh 1,1-18 lesen.\n\nThema 2: Römer\n--------------\n\nRöm 9,5 lesen.\n").unwrap();
    let (info, _) = personal::create(&env.store, &txt, &BookMeta::default(), &[], quiet()).unwrap();
    assert_eq!(info.title, "Notizen Hauskreis");
    let toc: Vec<String> = query::book_toc(&env.store, info.id).unwrap().into_iter().map(|t| t.title).collect();
    assert_eq!(toc, vec!["Notizen Hauskreis".to_string(), "Thema 1: Der Prolog (Joh 1)".into(), "Thema 2: Römer".into()]);
    let secs = sections(&env, info.id);
    assert!(secs.iter().all(|s| s.2.iter().all(|b| !text(b).contains("===") && !text(b).contains("---"))), "{secs:?}");
    assert!(linked(&secs).contains(&("Joh 1".to_string(), [43_001_000, 43_001_999])), "{:?}", linked(&secs));

    let md = env.dir.join("Studie.md");
    std::fs::write(&md, "# Studie\n\n## Über *Röm 9,5* und \\[Komma\\] ##\n\nText.\n\n## Lernen mit C#\n\nMehr.\n").unwrap();
    let (info, _) = personal::create(&env.store, &md, &BookMeta::default(), &[], quiet()).unwrap();
    let toc: Vec<String> = query::book_toc(&env.store, info.id).unwrap().into_iter().map(|t| t.title).collect();
    assert_eq!(toc, vec!["Über Röm 9,5 und [Komma]".to_string(), "Lernen mit C#".into()], "the title alone before the first section is no section");
    let secs = sections(&env, info.id);
    assert!(secs.iter().all(|s| s.2.first().is_some_and(|b| b.k.starts_with('h') && text(b) == s.0)), "{secs:?}");
}

/// A pasted text with chapter lines: the text before the first chapter is named after its first
/// line, not after the file the paste was saved under ("A – B: C" showed as "A _ B_ C").
#[test]
fn a_pasted_text_with_chapters_opens_with_its_first_line() {
    let env = env("p3-paste-title");
    let text = "Vortrag – Offenbarung: Absender, Gesandter und Ziel\n\nEinleitung mit Offb 1,1.\n\nKapitel 1 – Die Hierarchie\n\nText zu Offb 1,4.\n\nKapitel 2 – Die Sendung\n\nText zu Offb 22,16.\n";
    let (info, _) = personal::create_from_paste(&env.store, text, None, "Pasted", &[], quiet()).unwrap();
    assert_eq!(info.title, "Vortrag – Offenbarung: Absender, Gesandter und Ziel");
    let toc: Vec<String> = query::book_toc(&env.store, info.id).unwrap().into_iter().map(|t| t.title).collect();
    assert_eq!(toc, vec!["Vortrag – Offenbarung: Absender, Gesandter und Ziel".to_string(), "Kapitel 1 – Die Hierarchie".into(), "Kapitel 2 – Die Sendung".into()]);
}
