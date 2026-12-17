//! PDF typesetting with Typst embedded as a library (PLAN §5.8, §9).
//!
//! Flow: the UI sends a template, *references* (canon ID ranges, version codes, work/block IDs,
//! own notes) and options. [`data::build`] fetches the texts itself from the content packages,
//! routes them through the export guard and produces one JSON document. That JSON is the only
//! input of the Typst template (virtual file `data.json`, see [`world`]); content is never markup.

pub mod data;
pub mod labels;
pub mod slides;
pub mod translit;
pub mod world;

#[cfg(test)]
pub(crate) mod tests;

use serde::{Deserialize, Serialize};
use typst::diag::{SourceDiagnostic, Warned};
use typst::foundations::Smart;
use typst_layout::PagedDocument;

use crate::content::{ContentError, Result};

pub use labels::Lang;

/// The document templates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Template {
    StudyFolder,
    Comparison,
    Interlinear,
    WordStudy,
    Handout,
    Sermon,
    /// A note document (export B35).
    Document,
    /// Greek/Hebrew reader's edition with glosses of rare words (N12).
    ReaderEdition,
    /// An own book of the book builder (F17).
    Book,
}

impl Template {
    pub const ALL: [Template; 9] = [
        Template::StudyFolder,
        Template::Comparison,
        Template::Interlinear,
        Template::WordStudy,
        Template::Handout,
        Template::Sermon,
        Template::Document,
        Template::ReaderEdition,
        Template::Book,
    ];

    /// File name of the template below `templates/`.
    pub fn file_name(self) -> &'static str {
        match self {
            Template::StudyFolder => "study-folder.typ",
            Template::Comparison => "comparison.typ",
            Template::Interlinear => "interlinear.typ",
            Template::WordStudy => "word-study.typ",
            Template::Handout => "handout.typ",
            Template::Sermon => "sermon.typ",
            Template::Document => "document.typ",
            Template::ReaderEdition => "reader-edition.typ",
            Template::Book => "book.typ",
        }
    }

    fn source(self) -> &'static str {
        match self {
            Template::StudyFolder => include_str!("templates/study-folder.typ"),
            Template::Comparison => include_str!("templates/comparison.typ"),
            Template::Interlinear => include_str!("templates/interlinear.typ"),
            Template::WordStudy => include_str!("templates/word-study.typ"),
            Template::Handout => include_str!("templates/handout.typ"),
            Template::Sermon => include_str!("templates/sermon.typ"),
            Template::Document => include_str!("templates/document.typ"),
            Template::ReaderEdition => include_str!("templates/reader-edition.typ"),
            Template::Book => include_str!("templates/book.typ"),
        }
    }

    /// Key of the template name in the labels (`labels.rs`).
    pub fn label_key(self) -> &'static str {
        match self {
            Template::StudyFolder => "studyFolder",
            Template::Comparison => "comparison",
            Template::Interlinear => "interlinear",
            Template::WordStudy => "wordStudy",
            Template::Handout => "handout",
            Template::Sermon => "sermon",
            Template::Document => "document",
            Template::ReaderEdition => "readerEdition",
            Template::Book => "book",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum Paper {
    #[default]
    A4,
    A5,
    Letter,
}

impl Paper {
    pub(crate) fn typst_name(self) -> &'static str {
        match self {
            Paper::A4 => "a4",
            Paper::A5 => "a5",
            Paper::Letter => "us-letter",
        }
    }
}

/// Layout options chosen in the panel.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PdfOptions {
    pub paper: Paper,
    /// Page margin in millimetres (clamped to 10–40).
    pub margin_mm: f64,
    /// Body text size in points (clamped to 8–16).
    pub font_size: f64,
    /// One or two columns for the body.
    pub columns: u8,
    /// Table of contents on/off.
    pub toc: bool,
    pub lang: Lang,
}

impl Default for PdfOptions {
    fn default() -> Self {
        PdfOptions { paper: Paper::A4, margin_mm: 22.0, font_size: 10.5, columns: 1, toc: false, lang: Lang::De }
    }
}

impl PdfOptions {
    fn sanitized(&self) -> serde_json::Value {
        serde_json::json!({
            "paper": self.paper.typst_name(),
            "margin": self.margin_mm.clamp(10.0, 40.0),
            "fontSize": self.font_size.clamp(8.0, 16.0),
            "columns": if self.columns == 2 { 2 } else { 1 },
            "toc": self.toc,
        })
    }
}

/// Whether the text only goes to the on-screen preview or leaves the program as a file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Preview,
    Export,
}

fn diagnostics(diags: &[SourceDiagnostic]) -> String {
    diags.iter().map(|d| d.message.to_string()).collect::<Vec<_>>().join("; ")
}

/// Typesets a finished data document (output of [`data::build`]) with a template.
pub fn typeset(template: Template, doc: &serde_json::Value) -> Result<PagedDocument> {
    typeset_source(template.source(), doc)
}

/// Typesets a data document with a template source outside [`Template`] (the RNT reading edition,
/// `crate::rntedition`, which the PDF panel commands never typeset).
pub fn typeset_source(source: &'static str, doc: &serde_json::Value) -> Result<PagedDocument> {
    let json = serde_json::to_vec(doc).map_err(|e| ContentError::Other(e.to_string()))?;
    let world = world::StudioWorld::new(source, json);
    let Warned { output, warnings } = typst::compile::<PagedDocument>(&world);
    // Memoisation caches of Typst grow with every compilation; keep only recent entries.
    typst::comemo::evict(8);
    match output {
        Ok(document) => {
            if !warnings.is_empty() {
                log::debug!("typst warnings: {}", diagnostics(&warnings));
            }
            Ok(document)
        }
        Err(errors) => Err(ContentError::Other(format!("PDF-Satz fehlgeschlagen: {}", diagnostics(&errors)))),
    }
}

/// PDF bytes of a typeset document.
pub fn to_pdf(document: &PagedDocument) -> Result<Vec<u8>> {
    let options = typst_pdf::PdfOptions { creator: Smart::Custom(Some("Socinus Studio".into())), ..Default::default() };
    typst_pdf::pdf(document, &options).map_err(|e| ContentError::Other(format!("PDF-Ausgabe fehlgeschlagen: {}", diagnostics(&e))))
}

/// SVG images of the first `max_pages` pages (preview).
pub fn to_svgs(document: &PagedDocument, max_pages: usize) -> Vec<String> {
    let options = typst_svg::SvgOptions { render_bleed: false, pretty: false };
    document.pages().iter().take(max_pages).map(|page| typst_svg::svg(page, &options)).collect()
}
