//! Tests of the PDF pipeline. The world tests run everywhere; the template tests need the real
//! content package (`SOZZINI_CONTENT_DIR` or `content/`) and key material.
//! With `SOZZINI_PDF_SAMPLES=<dir>` every rendered sample is also written there as PDF.

use typst::layout::{Frame, FrameItem};
use typst_layout::PagedDocument;

use super::world::StudioWorld;
use super::*;

fn collect_text(frame: &Frame, out: &mut String) {
    for (_, item) in frame.items() {
        match item {
            FrameItem::Text(t) => {
                out.push_str(&t.text);
                out.push(' ');
            }
            FrameItem::Group(g) => collect_text(&g.frame, out),
            _ => {}
        }
    }
}

/// All text of a typeset document (runs separated by spaces).
pub(crate) fn document_text(doc: &PagedDocument) -> String {
    let mut out = String::new();
    for page in doc.pages() {
        collect_text(&page.frame, &mut out);
    }
    out
}

fn compile_raw(template: &'static str) -> std::result::Result<PagedDocument, String> {
    let world = StudioWorld::new(template, b"{}".to_vec());
    typst::compile::<PagedDocument>(&world).output.map_err(|e| e.iter().map(|d| d.message.to_string()).collect::<Vec<_>>().join("; "))
}

#[test]
fn embedded_fonts_are_complete() {
    let world = StudioWorld::new("", b"{}".to_vec());
    let families: Vec<String> = typst::World::book(&world).families().map(|(name, _)| name.to_string()).collect();
    for f in ["Inter Text", "Inter Small", "Inter Display", "Noto Sans Hebrew"] {
        assert!(families.iter().any(|x| x.eq_ignore_ascii_case(f)), "{f} fehlt: {families:?}");
    }
}

#[test]
fn world_has_no_files_and_no_packages() {
    assert!(compile_raw("#read(\"/etc/passwd\")").is_err());
    assert!(compile_raw("#read(\"../../Cargo.toml\")").is_err());
    assert!(compile_raw("#import \"@preview/cetz:0.3.4\": *").is_err());
    assert!(compile_raw("#image(\"/Users/x.png\")").is_err());
    // The data file itself is readable as data.
    assert!(compile_raw("#let d = json(\"data.json\")\n#d").is_ok());
}

#[cfg(has_material)]
mod with_content {
    use super::*;
    use crate::content::{ContentStore, Db};
    use crate::pdf::data::PdfData;
    use serde_json::json;

    /// Opens the real package and attaches it to the guard, as the app does at startup.
    fn store() -> Option<std::sync::Arc<ContentStore>> {
        let dir = crate::content::locate_content_dir(None)?;
        let store = std::sync::Arc::new(ContentStore::open(&dir).expect("open package"));
        crate::guard::attach_content(store.clone());
        Some(store)
    }

    fn render(store: &ContentStore, name: &str, template: Template, data: serde_json::Value, options: serde_json::Value) -> PagedDocument {
        let data: PdfData = serde_json::from_value(data).expect("Daten");
        let options: PdfOptions = serde_json::from_value(options).expect("Optionen");
        let doc = data::build(store, template, &data, &options, Mode::Export).expect("Daten bauen");
        let document = typeset(template, &doc).unwrap_or_else(|e| panic!("{name}: {e}"));
        assert!(!document.pages().is_empty(), "{name}: keine Seiten");
        let pdf = to_pdf(&document).expect("PDF");
        assert!(pdf.starts_with(b"%PDF-"), "{name}: kein PDF");
        assert!(!to_svgs(&document, 1)[0].is_empty());
        if let Ok(dir) = std::env::var("SOZZINI_PDF_SAMPLES") {
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(std::path::Path::new(&dir).join(format!("{name}.pdf")), pdf).unwrap();
        }
        document
    }

    fn a_work_block(store: &ContentStore) -> (i64, i64) {
        store
            .with(Db::Library, |c| {
                Ok(c.query_row(
                    "SELECT s.work_id, b.id FROM block b JOIN section s ON s.id = b.section_id JOIN work w ON w.id = s.work_id
                      WHERE w.lang = 'de' AND w.status = 'fertig' AND b.type = 'p' AND length(json_extract(b.json, '$.text')) > 300
                      ORDER BY b.id LIMIT 1",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?)
            })
            .unwrap()
    }

    #[test]
    fn every_template_renders_real_content() {
        let Some(store) = store() else {
            eprintln!("kein Inhaltspaket, übersprungen");
            return;
        };
        let (work, block) = a_work_block(&store);

        let doc = render(
            &store,
            "studienmappe-de",
            Template::StudyFolder,
            json!({
                "title": "Gerechtigkeit aus Glauben",
                "subtitle": "Johannes und Paulus im Vergleich",
                "passages": [{ "from": 43003016, "to": 43003021 }, { "from": 45003021, "to": 45003028 }],
                "versions": ["LUT1912", "ELB1905"],
                "notes": [
                    { "passage": 0, "text": "Gott gibt den Sohn – nicht der Sohn sich selbst.\n\nZweiter Absatz: #panic(\"x\") und = keine Überschrift, *kein Fett*." },
                    { "passage": 1, "text": "Röm 3,25: ἱλαστήριον – Gnadenstuhl." }
                ],
                "quotes": [{ "workId": work, "blockId": block, "start": 0, "end": 280 }]
            }),
            json!({ "paper": "a4", "marginMm": 22, "fontSize": 10.5, "columns": 1, "toc": true, "lang": "de" }),
        );
        let text = document_text(&doc);
        // Injection: the note appears literally, Typst did not evaluate it.
        assert!(text.contains("#panic(\"x\")"), "Notiz nicht wörtlich gesetzt");
        assert!(text.contains("*kein"), "Markup wurde ausgewertet");
        assert!(text.contains("Also hat Gott die Welt geliebt") || text.contains("Also hat Gott"));

        render(
            &store,
            "studienmappe-en-zweispaltig",
            Template::StudyFolder,
            json!({ "passages": [{ "from": 40005001, "to": 40005012 }], "versions": ["BSB"], "notes": [{ "passage": 0, "text": "The Beatitudes." }] }),
            json!({ "paper": "letter", "marginMm": 18, "fontSize": 10, "columns": 2, "toc": false, "lang": "en" }),
        );
        render(
            &store,
            "vergleichstabelle-de",
            Template::Comparison,
            json!({ "passages": [{ "from": 43001001, "to": 43001014 }], "versions": ["LUT1912", "ELB1905", "RNT1630", "KJV", "BSB", "PLBG"] }),
            json!({ "paper": "a4", "lang": "de" }),
        );
        render(
            &store,
            "vergleichstabelle-pl",
            Template::Comparison,
            json!({ "passages": [{ "from": 19023001, "to": 19023999 }], "versions": ["PLBG", "KJV"] }),
            json!({ "paper": "a5", "marginMm": 14, "fontSize": 9, "lang": "pl" }),
        );
        render(
            &store,
            "interlinear-de",
            Template::Interlinear,
            json!({ "passages": [{ "from": 43001001, "to": 43001005 }, { "from": 1001001, "to": 1001003 }], "versions": ["LUT1912"] }),
            json!({ "paper": "a4", "lang": "de" }),
        );
        render(&store, "wortstudie-agape-de", Template::WordStudy, json!({ "strong": { "testament": "NT", "number": 26 } }), json!({ "lang": "de" }));
        render(
            &store,
            "wortstudie-elohim-en",
            Template::WordStudy,
            json!({ "strong": { "testament": "OT", "number": 430 }, "versions": ["KJV"] }),
            json!({ "lang": "en", "columns": 2 }),
        );
        render(
            &store,
            "bibelarbeit-de",
            Template::Handout,
            json!({
                "title": "Der gute Hirte",
                "passages": [{ "from": 19023001, "to": 19023999 }],
                "versions": ["LUT1912"],
                "outline": [
                    { "text": "Der Herr versorgt (V. 1–3)", "level": 0, "refs": [{ "from": 19023001, "to": 19023003 }] },
                    { "text": "Grüne Aue und frisches Wasser", "level": 1 },
                    { "text": "Der Herr begleitet (V. 4–6)", "level": 0, "refs": [{ "from": 19023004, "to": 19023006 }] }
                ],
                "questions": ["Wo erlebe ich Mangel?", "Was bedeutet „im finstern Tal“ für mich?", "Wie zeigt sich Gottes Güte im Alltag?"],
                "noteLines": 8
            }),
            json!({ "paper": "a4", "lang": "de" }),
        );
        render(
            &store,
            "predigtentwurf-de",
            Template::Sermon,
            json!({
                "title": "Der Vater läuft entgegen",
                "passages": [{ "from": 42015011, "to": 42015024 }],
                "versions": ["LUT1912"],
                "outline": [
                    { "text": "Der Sohn geht fort", "level": 0, "refs": [{ "from": 42015012, "to": 42015013 }] },
                    { "text": "Das Elend in der Fremde", "level": 1, "refs": [{ "from": 42015014, "to": 42015016 }] },
                    { "text": "Er schlägt in sich", "level": 1, "refs": [{ "from": 42015017, "to": 42015019 }] },
                    { "text": "Der Vater nimmt auf", "level": 0, "refs": [{ "from": 42015020, "to": 42015024 }, { "from": 62004009, "to": 62004010 }] },
                    { "text": "Gott ist Liebe – ohne Vorleistung", "level": 1 }
                ],
                "noteLines": 4
            }),
            json!({ "paper": "a5", "marginMm": 16, "fontSize": 10, "lang": "de" }),
        );
    }

    #[test]
    fn protected_text_goes_through_the_guard_and_is_bounded() {
        let Some(store) = store() else { return };
        // A whole book of the Racovian NT is refused beyond the document limit.
        let data: PdfData =
            serde_json::from_value(json!({ "passages": [{ "from": 40001001, "to": 40028999 }], "versions": ["RNT1630", "LUT1912"] })).unwrap();
        let options = PdfOptions::default();
        let doc = data::build(&store, Template::Comparison, &data, &options, Mode::Export).unwrap();
        assert_eq!(doc["limited"], json!(true));
        let rows: usize = doc["body"]["groups"].as_array().unwrap().iter().map(|g| g["rows"].as_array().unwrap().len()).sum();
        assert!(rows <= 600);
    }
}
