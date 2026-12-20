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

/// One font of a PDF as its font descriptor declares it.
#[derive(Debug)]
pub(crate) struct PdfFont {
    pub name: String,
    /// The descriptor points to an embedded font program (`/FontFile`, `/FontFile2`, `/FontFile3`).
    pub embedded: bool,
}

fn after(hay: &[u8], needle: &[u8]) -> Option<usize> {
    hay.windows(needle.len()).position(|w| w == needle).map(|i| i + needle.len())
}

/// Reads the font descriptors of a PDF (objects are split at `endobj`; Typst writes font
/// dictionaries uncompressed). Also reports fonts without descriptor (the standard 14, which
/// would not be embedded) as not embedded.
pub(crate) fn pdf_fonts(pdf: &[u8]) -> Vec<PdfFont> {
    let mut out = Vec::new();
    let squeeze = |b: &[u8]| -> Vec<u8> { b.iter().copied().filter(|c| !c.is_ascii_whitespace()).collect() };
    let mut rest = pdf;
    while let Some(end) = after(rest, b"endobj") {
        let obj = &rest[..end];
        rest = &rest[end..];
        // The dictionary is before any stream data.
        let dict = squeeze(&obj[..after(obj, b"stream").unwrap_or(obj.len())]);
        let name_of = |key: &[u8]| -> String {
            after(&dict, key)
                .map(|i| {
                    let tail = dict[i..].strip_prefix(b"/").unwrap_or(&dict[i..]);
                    String::from_utf8_lossy(&tail[..tail.iter().position(|c| b"/<>[]()".contains(c)).unwrap_or(tail.len())]).into_owned()
                })
                .unwrap_or_default()
        };
        if after(&dict, b"/Type/FontDescriptor").is_some() {
            // `/FontFile`, `/FontFile2` and `/FontFile3` all start with the same key prefix.
            let embedded = after(&dict, b"/FontFile").is_some();
            out.push(PdfFont { name: name_of(b"/FontName"), embedded });
        } else if after(&dict, b"/Type/Font").is_some() && after(&dict, b"/Subtype/Type1").is_some() && after(&dict, b"/FontDescriptor").is_none() {
            out.push(PdfFont { name: name_of(b"/BaseFont"), embedded: false });
        }
    }
    out
}

/// Asserts that a PDF has fonts and every one of them is embedded; returns the font names.
pub(crate) fn assert_fonts_embedded(name: &str, pdf: &[u8]) -> Vec<String> {
    let fonts = pdf_fonts(pdf);
    assert!(!fonts.is_empty(), "{name}: no fonts found");
    for f in &fonts {
        assert!(f.embedded, "{name}: font {} is not embedded", f.name);
    }
    fonts.into_iter().map(|f| f.name).collect()
}

#[test]
fn font_dictionaries_are_read() {
    let pdf = b"1 0 obj\n<< /Type /FontDescriptor /FontName /ABCDEF+InterText-Regular /FontFile2 7 0 R >>\nendobj\n\
                2 0 obj\n<</Type/FontDescriptor/FontName/X+Noto/Flags 4>>\nendobj\n\
                3 0 obj\n<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>\nendobj\n";
    let fonts = pdf_fonts(pdf);
    assert_eq!(fonts.len(), 3);
    assert!(fonts[0].embedded && fonts[0].name == "ABCDEF+InterText-Regular");
    assert!(!fonts[1].embedded && fonts[1].name == "X+Noto");
    assert!(!fonts[2].embedded && fonts[2].name == "Helvetica");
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
        render_with_fonts(store, name, template, data, options).0
    }

    /// Renders a template, checks that every font is embedded and returns the document with the
    /// names of its fonts. With `SOZZINI_PDF_SAMPLES` the PDF and its data JSON are written there.
    fn render_with_fonts(
        store: &ContentStore,
        name: &str,
        template: Template,
        data: serde_json::Value,
        options: serde_json::Value,
    ) -> (PagedDocument, Vec<String>) {
        let data: PdfData = serde_json::from_value(data).expect("Daten");
        let options: PdfOptions = serde_json::from_value(options).expect("Optionen");
        let doc = data::build(store, template, &data, &options, Mode::Export).expect("Daten bauen");
        let document = typeset(template, &doc).unwrap_or_else(|e| panic!("{name}: {e}"));
        assert!(!document.pages().is_empty(), "{name}: keine Seiten");
        let pdf = to_pdf(&document).expect("PDF");
        assert!(pdf.starts_with(b"%PDF-"), "{name}: kein PDF");
        assert!(!to_svgs(&document, 1)[0].is_empty());
        let fonts = assert_fonts_embedded(name, &pdf);
        if let Ok(dir) = std::env::var("SOZZINI_PDF_SAMPLES") {
            let dir = std::path::Path::new(&dir);
            std::fs::create_dir_all(dir).unwrap();
            std::fs::write(dir.join(format!("{name}.pdf")), pdf).unwrap();
            std::fs::write(dir.join(format!("{name}.json")), serde_json::to_vec_pretty(&doc).unwrap()).unwrap();
        }
        (document, fonts)
    }

    const JOHN_3_16: i64 = 43_003_016;
    const JOHN_3_21: i64 = 43_003_021;

    /// Exit criterion of 0.4: all five PDF templates (study sheet, word study, handout, comparison
    /// table, interlinear sheet) and the reader's edition render John 3:16–21 in German and
    /// English, with every font embedded in the PDF.
    #[test]
    fn five_templates_render_john_3_16_21_in_de_and_en_with_embedded_fonts() {
        let Some(store) = store() else {
            eprintln!("kein Inhaltspaket, übersprungen");
            return;
        };
        let john = json!([{ "from": JOHN_3_16, "to": JOHN_3_21 }]);
        for (lang, version, second, verse16) in
            [("de", "LUT1912", "ELB1905", "Also hat Gott die Welt geliebt"), ("en", "KJV", "BSB", "For God so loved the world")]
        {
            let options = json!({ "paper": "a4", "lang": lang });
            let cases = [
                ("studienblatt", Template::StudyFolder, json!({ "passages": john, "versions": [version], "notes": [{ "passage": 0, "text": "Gott gibt den Sohn." }] })),
                ("wortstudie", Template::WordStudy, json!({ "strong": { "testament": "NT", "number": 3439 }, "versions": [version] })),
                (
                    "bibelarbeit",
                    Template::Handout,
                    json!({
                        "passages": john,
                        "versions": [version],
                        "outline": [{ "text": "Gottes Liebe", "level": 0, "refs": [{ "from": JOHN_3_16, "to": JOHN_3_16 }] }],
                        "questions": ["Was heißt „glauben“ hier?"],
                        "noteLines": 3
                    }),
                ),
                ("vergleich", Template::Comparison, json!({ "passages": john, "versions": [version, second, "RNT1630"] })),
                ("interlinear", Template::Interlinear, json!({ "passages": john, "versions": [version] })),
                ("leseausgabe", Template::ReaderEdition, json!({ "passages": john, "reader": { "threshold": 30 } })),
            ];
            for (name, template, data) in cases {
                let name = format!("joh3-{name}-{lang}");
                let (doc, fonts) = render_with_fonts(&store, &name, template, data, options.clone());
                let text = squeeze(&document_text(&doc));
                assert!(fonts.iter().any(|f| f.ends_with("InterText-Regular")), "{name}: {fonts:?}");
                match template {
                    Template::WordStudy => assert!(text.contains("μονογεν"), "{name}"),
                    Template::Interlinear => {
                        assert!(text.contains("μονογεν") && text.contains(&squeeze(verse16)), "{name}")
                    }
                    Template::ReaderEdition => assert!(text.matches("μονογεν").count() >= 2, "{name}"),
                    _ => assert!(text.contains(&squeeze(verse16)), "{name}: {}", text.chars().take(600).collect::<String>()),
                }
            }
        }
    }

    /// The one-click word-study report (PLAN-1.0.0 CW2) as PDF: G26 and H430 in DE/EN/PL with the
    /// stacked renderings, at most 50 concordance lines and the work index "among the Socinians";
    /// at most 3 excerpts from the works of at most 300 characters (D3), every font embedded.
    #[test]
    fn word_study_report_renders_g26_and_h430_in_three_languages() {
        let Some(store) = store() else { return };
        for (testament, number) in [("NT", 26), ("OT", 430)] {
            for (lang, works) in [("de", "Bei den Sozinianern"), ("en", "Among the Socinians"), ("pl", "U socynian")] {
                let name = format!("wortstudie-bericht-{testament}{number}-{lang}");
                let data = json!({ "strong": { "testament": testament, "number": number }, "workQuotes": true });
                let options = json!({ "paper": "a4", "lang": lang });
                let parsed: PdfData = serde_json::from_value(data.clone()).unwrap();
                let opts: crate::pdf::PdfOptions = serde_json::from_value(options.clone()).unwrap();
                let built = crate::pdf::data::build(&store, Template::WordStudy, &parsed, &opts, crate::pdf::Mode::Export).expect("build");
                let body = &built["body"];
                assert!(body["concordance"]["items"].as_array().unwrap().len() <= 50, "{name}: concordance");
                let items = body["works"]["items"].as_array().unwrap();
                assert!(!items.is_empty() && items.len() <= 10, "{name}: {} works", items.len());
                let excerpts: Vec<&str> = items.iter().filter_map(|w| w["excerpt"]["text"].as_str()).collect();
                assert!(excerpts.len() <= 3, "{name}: {} excerpts", excerpts.len());
                for e in &excerpts {
                    // 300 characters of the work plus the ellipses that mark cut edges.
                    assert!(e.trim_start_matches("… ").trim_end_matches(" …").chars().count() <= 300, "{name}: excerpt too long");
                }
                for w in items {
                    assert!(w["sections"].as_array().unwrap().len() <= 3, "{name}: sections");
                }
                let (doc, fonts) = render_with_fonts(&store, &name, Template::WordStudy, data, options);
                let text = squeeze(&document_text(&doc));
                // Level-2 headings print as an upper-case rubric.
                assert!(text.contains(&squeeze(works).to_uppercase()), "{name}: no work index");
                assert!(fonts.iter().any(|f| f.ends_with("InterText-Regular")), "{name}: {fonts:?}");
                if testament == "OT" {
                    assert!(fonts.iter().any(|f| f.contains("NotoSansHebrew")), "{name}: {fonts:?}");
                }
            }
        }
    }

    /// The Racovian NT is free since 2026-12-14: a PDF export of far more than the per-action
    /// character limit of protected text is carried out in full, without a cut notice.
    #[test]
    fn pdf_export_of_the_racovian_nt_is_not_cut_by_the_guard() {
        let Some(store) = store() else { return };
        let rnt = |id: i64| -> Option<usize> {
            store
                .with(crate::content::Db::Library, |c| {
                    use rusqlite::OptionalExtension;
                    Ok(c.query_row(
                        "SELECT length(v.text) FROM verse v JOIN version x ON x.id = v.version_id WHERE x.code = 'RNT1630' AND v.canon_id = ?1",
                        [id],
                        |r| r.get::<_, i64>(0),
                    )
                    .optional()?)
                })
                .ok()
                .flatten()
                .map(|n| n as usize)
        };
        // Verses 1–12 of 40 Racovian NT chapters: far beyond 30,000 characters in one action.
        let chapters: Vec<(i64, i64)> = (40..=66)
            .flat_map(|book| (1..=3).map(move |ch| (book, ch)))
            .filter(|&(book, ch)| rnt(book * 1_000_000 + ch * 1000 + 12).is_some())
            .take(40)
            .collect();
        assert_eq!(chapters.len(), 40);
        let passages: Vec<serde_json::Value> =
            chapters.iter().map(|(b, c)| json!({ "from": b * 1_000_000 + c * 1000 + 1, "to": b * 1_000_000 + c * 1000 + 12 })).collect();
        let requested: usize =
            chapters.iter().flat_map(|(b, c)| (1..=12).map(move |v| b * 1_000_000 + c * 1000 + v)).filter_map(rnt).sum();
        assert!(requested > crate::guard::TOTAL_CHAR_LIMIT, "request of {requested} characters is not beyond the limit");
        let data: PdfData =
            serde_json::from_value(json!({ "passages": passages, "versions": ["RNT1630"], "crossRefs": false, "workQuotes": false })).unwrap();
        let doc = data::build(&store, Template::StudyFolder, &data, &PdfOptions::default(), Mode::Export).unwrap();
        assert_eq!(doc["limited"], json!(false), "the row limit does not interfere");
        assert_eq!(doc["truncated"], json!(false), "no cut: the edition is free");
        let printed: usize = doc["body"]["sections"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|s| s["texts"].as_array().unwrap().iter())
            .flat_map(|v| v["verses"].as_array().unwrap().iter())
            .map(|v| v["text"].as_str().unwrap().chars().count())
            .sum();
        assert_eq!(printed, requested, "every requested character is printed");
    }

    /// N12: rare words are glossed in the document language, frequent ones are not; Polish
    /// falls back to English with a marker; the side-column layout and Hebrew render too.
    #[test]
    fn reader_edition_glosses_rare_words() {
        let Some(store) = store() else { return };
        let build = |lang: &str, data: serde_json::Value| {
            let data: PdfData = serde_json::from_value(data).unwrap();
            let options: PdfOptions = serde_json::from_value(json!({ "lang": lang })).unwrap();
            data::build(&store, Template::ReaderEdition, &data, &options, Mode::Export).unwrap()
        };
        let john = json!([{ "from": JOHN_3_16, "to": JOHN_3_21 }]);
        let doc = build("de", json!({ "passages": john, "reader": { "threshold": 30 } }));
        let glosses: Vec<&serde_json::Value> = doc["body"]["chapters"][0]["paragraphs"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|p| p.as_array().unwrap().iter())
            .flat_map(|s| s["glosses"].as_array().unwrap().iter())
            .collect();
        let lemmas: Vec<&str> = glosses.iter().map(|g| g["lemma"].as_str().unwrap()).collect();
        assert!(lemmas.iter().any(|l| l.starts_with("μονογεν")), "{lemmas:?}");
        assert!(!lemmas.contains(&"θεός") && !lemmas.contains(&"κόσμος"), "frequent words stay unglossed: {lemmas:?}");
        assert!(glosses.iter().all(|g| g["count"].as_i64().unwrap() < 30));
        // Higher threshold: more glosses.
        let more = build("de", json!({ "passages": john, "reader": { "threshold": 300 } }));
        assert!(more["body"]["glossCount"].as_u64().unwrap() > doc["body"]["glossCount"].as_u64().unwrap());
        // Polish: every gloss is Polish or marked as English.
        let pl = build("pl", json!({ "passages": [{ "from": 43_003_001, "to": 43_003_999 }], "reader": { "threshold": 50 } }));
        let all_pl: Vec<&serde_json::Value> = pl["body"]["chapters"][0]["paragraphs"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|p| p.as_array().unwrap().iter())
            .flat_map(|s| s["glosses"].as_array().unwrap().iter())
            .collect();
        assert!(!all_pl.is_empty());
        assert!(all_pl.iter().all(|g| g["fallback"].is_null() || g["fallback"] == "en"));
        assert_eq!(pl["body"]["fallbackUsed"], json!(all_pl.iter().any(|g| g["fallback"] == "en")));
        render(&store, "leseausgabe-joh3-pl", Template::ReaderEdition, json!({ "passages": [{ "from": 43_003_001, "to": 43_003_999 }], "reader": { "threshold": 50 } }), json!({ "lang": "pl" }));
        render(
            &store,
            "leseausgabe-joh1-randglossen-en",
            Template::ReaderEdition,
            json!({ "passages": [{ "from": 43_001_001, "to": 43_001_999 }], "reader": { "threshold": 30, "placement": "margin" } }),
            json!({ "lang": "en" }),
        );
        let ps = render(
            &store,
            "leseausgabe-ps23-de",
            Template::ReaderEdition,
            json!({ "passages": [{ "from": 19_023_001, "to": 19_023_999 }], "reader": { "threshold": 50 } }),
            json!({ "lang": "de" }),
        );
        assert!(document_text(&ps).contains("אֶחְסָ"), "Hebrew text of Ps 23:1");
    }

    /// Timing of whole-book reader's editions (not part of the normal run):
    /// `cargo test --lib reader_edition_whole_books -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn reader_edition_whole_books() {
        let Some(store) = store() else { return };
        for (name, from, to, lang) in [("mt", 40_001_000, 40_028_999, "de"), ("ps", 19_001_000, 19_150_999, "pl")] {
            let started = std::time::Instant::now();
            let doc = render(
                &store,
                &format!("leseausgabe-{name}-ganz"),
                Template::ReaderEdition,
                json!({ "passages": [{ "from": from, "to": to }], "reader": { "threshold": if name == "ps" { 100 } else { 30 } } }),
                json!({ "lang": lang }),
            );
            eprintln!("{name}: {} pages in {:.1} s", doc.pages().len(), started.elapsed().as_secs_f64());
        }
    }

    /// Template development: renders every `*.json` data file in `SOZZINI_PDF_DEV` with the
    /// templates read from disk (no rebuild needed). `cargo test --lib dev_render -- --ignored`
    #[test]
    #[ignore]
    fn dev_render() {
        let Ok(dir) = std::env::var("SOZZINI_PDF_DEV") else { return };
        let src = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/pdf/templates");
        let common = std::fs::read_to_string(src.join("common.typ")).unwrap();
        for entry in std::fs::read_dir(&dir).unwrap() {
            let path = entry.unwrap().path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let bytes = std::fs::read(&path).unwrap();
            let doc: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            let Some(template) = Template::ALL.into_iter().find(|t| doc["template"] == t.label_key()) else { continue };
            let main = std::fs::read_to_string(src.join(template.file_name())).unwrap();
            let world = StudioWorld::from_sources(main, common.clone(), bytes);
            match typst::compile::<PagedDocument>(&world).output {
                Ok(d) => std::fs::write(path.with_extension("pdf"), to_pdf(&d).unwrap()).unwrap(),
                Err(e) => eprintln!("{}: {}", path.display(), e.iter().map(|d| d.message.to_string()).collect::<Vec<_>>().join("; ")),
            }
        }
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
                    { "text": "Gott ist Liebe – ohne Vorleistung", "level": 1 },
                    { "text": "Ein Vater wartet jeden Abend am Bahnhof", "level": 1, "kind": "illustration" },
                    { "text": "Pause, Blickkontakt", "level": 1, "kind": "note" }
                ],
                "noteLines": 4
            }),
            json!({ "paper": "a5", "marginMm": 16, "fontSize": 10, "lang": "de" }),
        );
    }

    /// The exit criterion of 0.5: a Bible study on James 1:19–27 printed as leader and participant
    /// version, with catechism questions and Socinian quotes kept as references by the guard.
    #[test]
    fn james_study_prints_leader_and_participant_versions() {
        let Some(store) = store() else { return };
        let src = crate::commands::study::sources_in(&store, 59_001_019, 59_001_027, "de").unwrap();
        let catechism: Vec<serde_json::Value> = src
            .catechism
            .iter()
            .map(|k| json!({ "anchor": k.anchor, "label": k.citation, "answer": "Leiterhinweis zur Katechismusfrage" }))
            .collect();
        let quotes: Vec<serde_json::Value> = src.quotes.iter().map(|q| json!({ "anchor": q.anchor, "label": q.citation, "note": "Leiternotiz zum Zitat" })).collect();
        let study = |leader: bool| {
            json!({
                "title": "Jakobus 1,19–27 · Hören und Tun",
                "passages": [{ "from": 59001019, "to": 59001027 }],
                "versions": ["LUT1912"],
                "noteLines": 4,
                "study": {
                    "leader": leader,
                    "intro": "Ziel: Hören führt zum Tun.",
                    "sections": [
                        { "title": "Beobachten", "questions": [
                            { "text": "Wozu soll jeder Mensch schnell und wozu langsam sein (V. 19)?", "answer": "Schnell zum Hören, langsam zum Reden und zum Zorn." }
                        ]},
                        { "title": "Rakauer Katechismus", "questions": catechism },
                        { "title": "Anwenden", "questions": [
                            { "text": "Wo will ich diese Woche Täter des Wortes sein?", "answer": "" }
                        ]}
                    ],
                    "quotes": quotes
                }
            })
        };
        let options = json!({ "paper": "a4", "lang": "de" });
        let leader = document_text(&render(&store, "bibelarbeit-jakobus-leitung", Template::Handout, study(true), options.clone()));
        let participant = document_text(&render(&store, "bibelarbeit-jakobus-teilnehmende", Template::Handout, study(false), options));
        assert!(leader.contains("Ausgabe für die Leitung") || leader.contains("AUSGABE FÜR DIE LEITUNG"));
        assert!(participant.contains("Teilnehmende") || participant.contains("TEILNEHMENDE"));
        assert!(leader.contains("Schnell zum Hören, langsam"));
        assert!(!participant.contains("Schnell zum Hören, langsam"), "answers only for the leader");
        assert!(leader.contains("Hören führt zum Tun") && !participant.contains("Hören führt zum Tun"));
        assert!(participant.contains("Täter des Wortes"));
        // Jak 1,19/22 in Luther 1912: „… langsam zum Zorn“, „Seid aber Täter des Worts …“.
        assert!(
            participant.contains("langsam zum Zorn") && participant.contains("Täter des Worts"),
            "James text in Luther 1912: {}",
            participant.chars().take(1500).collect::<String>()
        );
        // Export rule v2: every catechism question and Socinian quote is printed, none as reference.
        assert!(!participant.contains("Nur als Verweis"), "{}", participant.chars().take(3000).collect::<String>());
    }

    /// Text without whitespace (Typst splits runs at line breaks).
    fn squeeze(s: &str) -> String {
        s.chars().filter(|c| !c.is_whitespace() && *c != '\u{AD}').collect()
    }

    /// Export rule v2 on the real package: a Bible study handout with Socinian quotes from at least
    /// ten different works prints every quote verbatim with its own source line.
    #[test]
    fn study_handout_prints_many_socinian_quotes_verbatim() {
        let Some(store) = store() else { return };
        let quotes = crate::commands::user::content_tests::socinian_quotes(&store, 12);
        assert!(quotes.len() >= 10, "only {} works", quotes.len());
        let data = json!({
            "title": "Joh 1 · Der Sohn und der Vater",
            "passages": [{ "from": 43001001, "to": 43001014 }],
            "versions": ["LUT1912"],
            "study": {
                "leader": false,
                "sections": [{ "title": "Beobachten", "questions": [{ "text": "Was sagt Johannes über das Wort?", "answer": "" }] }],
                "quotes": quotes.iter().map(|q| json!({ "anchor": q.anchor, "label": q.citation, "note": "" })).collect::<Vec<_>>()
            }
        });
        let doc = render(&store, "bibelarbeit-viele-zitate", Template::Handout, data, json!({ "paper": "a4", "lang": "de" }));
        let text = squeeze(&document_text(&doc));
        assert!(!text.contains("NuralsVerweis"), "every quote granted");
        for q in &quotes {
            let crate::user::Anchor::Work { block_id, char_start, char_end, .. } = &q.anchor else { panic!("work anchor") };
            let block = crate::guard::Lookup::block(store.as_ref(), q.work_id, *block_id).unwrap();
            let quoted: String = block.text.chars().skip(*char_start as usize).take((char_end - char_start) as usize).collect();
            let head: String = squeeze(&quoted).chars().take(40).collect();
            assert!(text.contains(&head), "{}: quote missing: {head}", q.citation);
            assert!(text.contains(&squeeze(&q.work_title)), "{}: source line missing", q.citation);
        }
    }

    #[test]
    fn note_document_renders_embeds_through_the_guard() {
        let Some(store) = store() else { return };
        let (work, block) = a_work_block(&store);
        let slug: (String, String) = store
            .with(Db::Library, |c| Ok(c.query_row("SELECT slug, lang FROM work WHERE id = ?1", [work], |r| Ok((r.get(0)?, r.get(1)?)))?))
            .unwrap();
        let doc = render(
            &store,
            "notiz-de",
            Template::Document,
            json!({
                "title": "Notiz zu Joh 3",
                "blocks": [
                    { "kind": "heading", "level": 1, "text": "Gottes Liebe" },
                    { "kind": "paragraph", "text": "Eigener Gedanke: #panic(\"x\")" },
                    { "kind": "bullet", "level": 1, "text": "Punkt eins" },
                    { "kind": "ordered", "level": 1, "text": "1. Erster Schritt" },
                    { "kind": "embed", "anchor": { "type": "bible", "version": "LUT1912", "canonFrom": 43003016, "canonTo": 43003017 } },
                    { "kind": "embed", "anchor": { "type": "bible", "version": "RNT1630", "canonFrom": 43003016, "canonTo": 43003016 } },
                    { "kind": "embed", "anchor": { "type": "work", "workSlug": slug.0, "lang": slug.1, "blockId": block, "charStart": 0, "charEnd": 200 } }
                ]
            }),
            json!({ "lang": "de" }),
        );
        let text = document_text(&doc);
        assert!(text.contains("#panic(\"x\")"));
        assert!(text.contains("Also hat Gott"));
        assert!(text.contains("Punkt eins") && text.contains("Erster Schritt"));
        // RNT verse and work quote come from different frames: export rule v2 grants both.
        assert!(!text.contains("Nur als Verweis"), "{}", text.chars().take(1500).collect::<String>());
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
