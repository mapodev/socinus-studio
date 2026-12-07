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
        s.chars().filter(|c| !c.is_whitespace()).collect()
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
