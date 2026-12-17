//! Slide decks as vector PDF (PLAN §5.9): the app lays out each slide (`layout.ts`) and sends the
//! finished drawing operations; Typst sets the text lines with the embedded fonts at the given
//! baselines. This module checks the operations (bounded sizes, known fonts, colours as hex) and
//! typesets them with `templates/slides.typ`, one slide per page or as a handout (2/4/6 per page).
//!
//! The protected text on the slides is what the export guard granted when the export started
//! (`slides_export_target` returns the granted quote texts, the UI puts exactly those on the
//! slides); like the PNG export, this command renders what the UI sends, bounded per export.

use serde::{Deserialize, Serialize};
use typst::diag::Warned;
use typst_layout::PagedDocument;

use super::world::StudioWorld;
use crate::content::{ContentError, Result};

const TEMPLATE: &str = include_str!("templates/slides.typ");

/// Upper bounds of one export: slides, operations per slide and characters per text line, and
/// operations and text characters of all slides together.
pub const MAX_SLIDES: usize = 500;
pub const MAX_OPS: usize = 6000;
pub const MAX_TEXT: usize = 2000;
pub const MAX_TOTAL_OPS: usize = 200_000;
pub const MAX_TOTAL_TEXT: usize = 2_000_000;

/// Base canvas size per format (pixels) and points per pixel (13.333 × 7.5 in at 16:9).
const SCALE: f64 = 0.5;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub enum SlideFormat {
    #[serde(rename = "16:9")]
    Wide,
    #[serde(rename = "4:3")]
    Standard,
}

impl SlideFormat {
    fn size(self) -> (f64, f64) {
        match self {
            SlideFormat::Wide => (1920.0, 1080.0),
            SlideFormat::Standard => (1440.0, 1080.0),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Family {
    Display,
    Text,
    Small,
    Hebrew,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
pub enum Align {
    #[serde(rename = "l")]
    Left,
    #[serde(rename = "r")]
    Right,
    #[serde(rename = "c")]
    Center,
}

/// One drawing operation in base pixels (see `src/panels/slides/pdf.ts`).
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "t")]
pub enum Op {
    #[serde(rename = "r")]
    Rect { x: f64, y: f64, w: f64, h: f64, c: String },
    #[serde(rename = "t")]
    Text {
        x: f64,
        y: f64,
        s: String,
        f: Family,
        w: u16,
        z: f64,
        #[serde(default)]
        i: bool,
        #[serde(default)]
        k: f64,
        c: String,
        a: Align,
        #[serde(default)]
        rtl: bool,
        /// Rotation in degrees.
        #[serde(default)]
        rot: f64,
    },
}

#[derive(Debug, Clone, Deserialize)]
pub struct PdfSlide {
    pub ops: Vec<Op>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlidesPdf {
    pub title: String,
    pub lang: String,
    pub format: SlideFormat,
    /// 0 = one slide per page; 2, 4 or 6 = handout on A4 with note lines.
    #[serde(default)]
    pub handout: u8,
    pub slides: Vec<PdfSlide>,
}

fn err(msg: impl Into<String>) -> ContentError {
    ContentError::Other(msg.into())
}

fn hex(c: &str) -> Result<String> {
    let ok = c.len() == 7 && c.starts_with('#') && c[1..].bytes().all(|b| b.is_ascii_hexdigit());
    if ok {
        Ok(c.to_ascii_uppercase())
    } else {
        Err(err(format!("ungültige Farbe {c:?}")))
    }
}

/// A finite coordinate within a generous margin around the slide.
fn coord(v: f64, max: f64) -> Result<f64> {
    if v.is_finite() && v >= -max && v <= 2.0 * max {
        Ok((v * 100.0).round() / 100.0)
    } else {
        Err(err("Koordinate außerhalb der Folie"))
    }
}

/// Checks the deck and builds the data document of the template.
pub fn data_document(doc: &SlidesPdf) -> Result<serde_json::Value> {
    if doc.slides.is_empty() || doc.slides.len() > MAX_SLIDES {
        return Err(err(format!("1 bis {MAX_SLIDES} Folien je Export")));
    }
    if ![0, 2, 4, 6].contains(&doc.handout) {
        return Err(err("Handzettel nur mit 2, 4 oder 6 Folien je Seite"));
    }
    let (width, height) = doc.format.size();
    let lang = match doc.lang.as_str() {
        "de" | "en" | "pl" => doc.lang.as_str(),
        _ => "en",
    };
    let total_ops: usize = doc.slides.iter().map(|s| s.ops.len()).sum();
    let total_text: usize = doc
        .slides
        .iter()
        .flat_map(|s| &s.ops)
        .map(|op| match op {
            Op::Text { s, .. } => s.chars().count(),
            Op::Rect { .. } => 0,
        })
        .sum();
    if total_ops > MAX_TOTAL_OPS || total_text > MAX_TOTAL_TEXT {
        return Err(err("Foliensatz zu groß für einen Export"));
    }
    let mut slides = Vec::with_capacity(doc.slides.len());
    for slide in &doc.slides {
        if slide.ops.len() > MAX_OPS {
            return Err(err("zu viele Zeichenoperationen auf einer Folie"));
        }
        let mut ops = Vec::with_capacity(slide.ops.len());
        for op in &slide.ops {
            ops.push(match op {
                Op::Rect { x, y, w, h, c } => serde_json::json!({
                    "t": "r",
                    "x": coord(*x, width)?,
                    "y": coord(*y, height)?,
                    "w": coord(w.max(0.0), width)?,
                    "h": coord(h.max(0.0), height)?,
                    "c": hex(c)?,
                }),
                Op::Text { x, y, s, f, w, z, i, k, c, a, rtl, rot } => {
                    if s.chars().count() > MAX_TEXT {
                        return Err(err("Textzeile zu lang"));
                    }
                    if !(4.0..=600.0).contains(z) {
                        return Err(err("Schriftgröße außerhalb 4–600"));
                    }
                    serde_json::json!({
                        "t": "t",
                        "x": coord(*x, width)?,
                        "y": coord(*y, height)?,
                        "s": s,
                        "f": f,
                        "w": (*w).clamp(100, 900),
                        "z": z,
                        "i": i,
                        "k": if k.is_finite() { k.clamp(-0.2, 0.4) } else { 0.0 },
                        "c": hex(c)?,
                        "a": a,
                        "rtl": rtl,
                        "rot": if rot.is_finite() { rot.clamp(-360.0, 360.0) } else { 0.0 },
                    })
                }
            });
        }
        slides.push(serde_json::json!({ "ops": ops }));
    }
    let title: String = doc.title.chars().take(200).collect();
    Ok(serde_json::json!({
        "title": if title.trim().is_empty() { "Socinus Studio".to_string() } else { title },
        "lang": lang,
        "width": width,
        "height": height,
        "scale": SCALE,
        "handout": doc.handout,
        "slides": slides,
    }))
}

/// Typesets a checked data document.
pub fn typeset(data: &serde_json::Value) -> Result<PagedDocument> {
    let json = serde_json::to_vec(data).map_err(|e| err(e.to_string()))?;
    let world = StudioWorld::new(TEMPLATE, json);
    let Warned { output, .. } = typst::compile::<PagedDocument>(&world);
    typst::comemo::evict(8);
    output.map_err(|e| err(format!("Foliensatz fehlgeschlagen: {}", e.iter().map(|d| d.message.to_string()).collect::<Vec<_>>().join("; "))))
}

/// PDF bytes of a deck (checked, typeset, fonts embedded as subsets).
pub fn render(doc: &SlidesPdf) -> Result<(Vec<u8>, usize)> {
    let document = typeset(&data_document(doc)?)?;
    Ok((super::to_pdf(&document)?, document.pages().len()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn op_text(s: &str, f: &str, a: &str) -> serde_json::Value {
        serde_json::json!({ "t": "t", "x": 176, "y": 400, "s": s, "f": f, "w": 600, "z": 90, "k": -0.02, "c": "#161B28", "a": a })
    }

    fn deck(ops: Vec<serde_json::Value>, handout: u8) -> SlidesPdf {
        serde_json::from_value(serde_json::json!({
            "title": "Test", "lang": "de", "format": "16:9", "handout": handout,
            "slides": [{ "ops": ops.clone() }, { "ops": ops }]
        }))
        .unwrap()
    }

    #[test]
    fn rejects_bad_input() {
        let bad_color = deck(vec![serde_json::json!({ "t": "r", "x": 0, "y": 0, "w": 10, "h": 10, "c": "red" })], 0);
        assert!(data_document(&bad_color).is_err());
        let far = deck(vec![serde_json::json!({ "t": "r", "x": 1e9, "y": 0, "w": 10, "h": 10, "c": "#FFFFFF" })], 0);
        assert!(data_document(&far).is_err());
        assert!(data_document(&deck(vec![op_text("x", "display", "l")], 3)).is_err());
        let huge = deck(vec![op_text(&"x".repeat(MAX_TEXT + 1), "text", "l")], 0);
        assert!(data_document(&huge).is_err());
        let empty = SlidesPdf { title: String::new(), lang: "de".into(), format: SlideFormat::Wide, handout: 0, slides: vec![] };
        assert!(data_document(&empty).is_err());
    }

    /// One export is bounded as a whole, not only per slide: 500 slides of 6000 long lines each
    /// would be billions of characters for one typesetting run.
    #[test]
    fn a_whole_export_is_bounded() {
        let line = || Op::Text {
            x: 10.0, y: 10.0, s: "x".repeat(MAX_TEXT), f: Family::Text, w: 400, z: 20.0, i: false, k: 0.0,
            c: "#000000".into(), a: Align::Left, rtl: false, rot: 0.0,
        };
        let slide = || PdfSlide { ops: (0..MAX_OPS / 4).map(|_| line()).collect() };
        let big = SlidesPdf { title: String::new(), lang: "de".into(), format: SlideFormat::Wide, handout: 0, slides: (0..2).map(|_| slide()).collect() };
        let err = data_document(&big).unwrap_err().to_string();
        assert!(err.contains("zu groß"), "{err}");
        let fine = SlidesPdf { slides: vec![PdfSlide { ops: (0..50).map(|_| line()).collect() }], ..big };
        assert!(data_document(&fine).is_ok());
    }

    #[test]
    fn markup_in_text_stays_text() {
        let doc = deck(vec![op_text("#read(\"/etc/passwd\") *fett* $x$", "text", "l")], 0);
        let typeset = typeset(&data_document(&doc).unwrap()).unwrap();
        let text = crate::pdf::tests::document_text(&typeset);
        assert!(text.contains("#read"), "{text}");
    }

    #[test]
    fn pages_and_handouts() {
        let ops = vec![
            serde_json::json!({ "t": "r", "x": 0, "y": 0, "w": 1920, "h": 1080, "c": "#FFFFFF" }),
            op_text("Also hat Gott die Welt geliebt", "display", "l"),
            op_text("Joh 3,16", "text", "c"),
            op_text("אָהַב", "hebrew", "r"),
            serde_json::json!({ "t": "t", "x": 1880, "y": 976, "s": "Socinus Studio", "f": "display", "w": 600, "z": 22, "c": "#FFFFFF", "a": "l", "rot": -90 }),
        ];
        let (pdf, pages) = render(&deck(ops.clone(), 0)).unwrap();
        assert_eq!(pages, 2);
        assert!(pdf.starts_with(b"%PDF-"));
        for (handout, expected) in [(2u8, 1usize), (4, 1), (6, 1)] {
            let (_, pages) = render(&deck(ops.clone(), handout)).unwrap();
            assert_eq!(pages, expected, "handout {handout}");
        }
    }

    /// Decks of John 3:16–21 generated by `src/panels/slides/pdf.test.ts` (one JSON per line).
    const JOHN3: &str = include_str!("fixtures/slides-john3.jsonl");

    fn john3() -> Vec<(String, SlidesPdf)> {
        JOHN3
            .lines()
            .filter(|l| !l.trim().is_empty())
            .map(|l| {
                let v: serde_json::Value = serde_json::from_str(l).expect("JSON line");
                (v["theme"].as_str().unwrap().to_string(), serde_json::from_value(v["doc"].clone()).expect("deck"))
            })
            .collect()
    }

    fn fonts_of(frame: &typst::layout::Frame, out: &mut std::collections::BTreeSet<String>) {
        for (_, item) in frame.items() {
            match item {
                typst::layout::FrameItem::Text(t) => {
                    out.insert(t.font.info().family.clone());
                }
                typst::layout::FrameItem::Group(g) => fonts_of(&g.frame, out),
                _ => {}
            }
        }
    }

    /// Every theme typesets John 3:16–21: one page per slide in the slide size (handouts on A4),
    /// the text as text, only the embedded Inter faces, and the fonts inside the PDF.
    #[test]
    fn john3_in_every_theme() {
        let decks = john3();
        assert_eq!(decks.len(), 14, "8 themes, 4:3 and five handouts");
        for (name, doc) in &decks {
            let document = typeset(&data_document(doc).unwrap()).unwrap_or_else(|e| panic!("{name}: {e}"));
            let pages = document.pages().len();
            let size = document.pages()[0].frame.size();
            let (w, h) = (size.x.to_pt().round(), size.y.to_pt().round());
            match doc.handout {
                0 => {
                    assert_eq!(pages, doc.slides.len(), "{name}");
                    assert_eq!((w, h), if doc.format == SlideFormat::Wide { (960.0, 540.0) } else { (720.0, 540.0) }, "{name}");
                }
                n => {
                    assert_eq!(pages, doc.slides.len().div_ceil(n as usize), "{name}");
                    assert_eq!((w, h), (595.0, 842.0), "{name}: A4");
                }
            }
            let text = crate::pdf::tests::document_text(&document);
            assert!(text.contains("Also hat Gott die Welt"), "{name}: {text}");
            assert!(text.contains("Johannes 3,16"), "{name}");
            let mut fonts = std::collections::BTreeSet::new();
            for page in document.pages() {
                fonts_of(&page.frame, &mut fonts);
            }
            assert!(fonts.iter().all(|f| f.starts_with("Inter") || f.starts_with("Noto Sans Hebrew")), "{name}: {fonts:?}");
            assert!(fonts.contains("Inter Display") && fonts.contains("Inter Text"), "{name}: {fonts:?}");
            let pdf = super::super::to_pdf(&document).unwrap();
            assert!(pdf.starts_with(b"%PDF-"), "{name}");
            let bytes = String::from_utf8_lossy(&pdf);
            assert!(bytes.contains("/FontFile2") || bytes.contains("/FontFile3"), "{name}: fonts not embedded");
            assert!(!bytes.contains("/Helvetica") && !bytes.contains("/Times"), "{name}: standard font used");
            if let Ok(dir) = std::env::var("SOZZINI_PDF_SAMPLES") {
                std::fs::create_dir_all(&dir).unwrap();
                std::fs::write(std::path::Path::new(&dir).join(format!("slides-{}.pdf", name.replace(' ', "-").replace(':', "x"))), pdf).unwrap();
            }
        }
    }

    /// The fixture text is the Luther 1912 text of the real content package.
    #[cfg(has_material)]
    #[test]
    fn fixture_matches_package() {
        let Some(dir) = crate::content::locate_content_dir(None).filter(|d| d.join("bible.szdb").exists()) else { return };
        let store = crate::content::ContentStore::open(&dir).expect("open package");
        let chapter = crate::commands::reader::load_chapter(&store, "LUT1912", 43, 3, crate::pdf::labels::Lang::De).unwrap();
        let passages: serde_json::Value = serde_json::from_str(include_str!("../../../src/panels/slides/testing/passages.json")).unwrap();
        for row in passages["LUT1912"]["john3"].as_array().unwrap() {
            let verse = row["verse"].as_i64().unwrap();
            let real = chapter.verses.iter().find(|v| v.verse == verse).expect("verse");
            assert_eq!(real.text, row["text"].as_str().unwrap(), "John 3:{verse}");
        }
    }
}
