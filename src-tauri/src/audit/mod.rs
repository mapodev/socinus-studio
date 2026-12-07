//! Reference auditor (FEATURES N29) and scripture index generator (N30).
//!
//! A manuscript of the user's own (DOCX, ODT, Markdown, TeX, plain text, PDF) is read locally
//! ([`extract`]), every Bible reference in it is found ([`scan`]) – German, English and Polish forms
//! and the Latin forms of 16th–17th-century works (`Ioan. 1. v. 1`, `Rom. IX, 5`, `Psal. 110`,
//! `Matth. cap. 5`) – and checked ([`check`]): chapters and verses that do not exist, references
//! valid only in another versification (Luther/Hebrew vs. KJV, via the reference editions'
//! `verse_map`), Vulgate psalm numbers, ambiguous abbreviations and formats that differ from the
//! document's prevailing one. [`export`] writes the corrected list (CSV, Markdown) and the
//! scripture index in canonical order (LaTeX `imakeidx`/makeindex, Typst, Markdown).
//!
//! Book names come from the shared alias tables of [`crate::mcp::refs`] (plus the Latin table
//! `data/bibleref-latin.tsv`); chapter/verse parts are parsed by `refs::parse_chapter_verse`.
//! The file never leaves the machine; results are bounded ([`MAX_HITS`], short context excerpts).

pub mod check;
pub mod export;
pub mod extract;
pub mod scan;
#[cfg(test)]
mod tests;

use serde::{Deserialize, Serialize};

use crate::mcp::refs::{Lang, Table};
use crate::modules::canon::RefEdition;

pub use check::{Flag, FlagOut, Severity};
pub use extract::{Document, Format, Line, PageNumbering, Part};

/// Most references returned per document (a long book has a few thousand).
pub const MAX_HITS: usize = 20_000;
/// Characters of line context on each side of a reference.
pub const CONTEXT_CHARS: usize = 90;

/// Language of the manuscript: decides which book-name tables apply and the default numbering.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum DocLang {
    #[default]
    Auto,
    De,
    En,
    Pl,
    La,
}

impl DocLang {
    /// Alias tables in order of preference.
    pub fn tables(self) -> &'static [Table] {
        match self {
            DocLang::De => &[Table::De, Table::La],
            DocLang::En => &[Table::En, Table::La],
            DocLang::Pl => &[Table::Pl, Table::La],
            DocLang::La | DocLang::Auto => &[Table::La, Table::De, Table::En],
        }
    }

    /// Reference edition whose versification the document most likely follows (`None` = KJV).
    pub fn scheme(self) -> Option<&'static str> {
        match self {
            DocLang::En => None,
            DocLang::Pl => Some("PLBG"),
            // Latin works number psalm verses like the Hebrew text (titles count), as Luther does.
            DocLang::De | DocLang::La | DocLang::Auto => Some("LUT1912"),
        }
    }
}

/// Psalm numbering of the manuscript.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum PsalmNumbering {
    /// Hebrew numbering (Luther, KJV, Protestant Latin works): taken as written.
    #[default]
    Hebrew,
    /// Greek/Latin numbering (Septuagint, Vulgate): converted to the Hebrew numbering.
    Vulgate,
}

#[derive(Debug, Clone, Copy, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Options {
    pub lang: DocLang,
    pub psalms: PsalmNumbering,
}

/// One reference found in the manuscript.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub part: Part,
    pub page: Option<u32>,
    /// Line (paragraph for DOCX/ODT/PDF) within the part, 1-based.
    pub line: u32,
    /// The reference as written.
    pub found: String,
    /// Excerpt of the line around the reference; `at`/`len` in characters.
    pub context: String,
    pub at: u32,
    pub len: u32,
    /// 0 = deuterocanonical book (not checked).
    pub book: i64,
    /// Canonical ranges (KJV canon IDs) for jumping to the verse and sorting.
    pub ranges: Vec<[i64; 2]>,
    /// Canonical reading in the interface language (KJV numbering).
    pub label: String,
    /// The reference rewritten in the document's prevailing format, with resolved readings.
    pub corrected: String,
    pub flags: Vec<FlagOut>,
    /// Passages in the document's own numbering (after Vulgate conversion), for the index.
    #[serde(skip)]
    pub local: Vec<crate::mcp::refs::Passage>,
    #[serde(skip)]
    pub style: check::Style,
}

impl Hit {
    pub fn severity(&self) -> Option<Severity> {
        self.flags.iter().map(|f| f.severity).max()
    }
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Counts {
    pub refs: u32,
    pub errors: u32,
    pub warnings: u32,
    pub infos: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub file_name: String,
    pub format: Format,
    /// Language used (detected when the option was `auto`).
    pub lang: DocLang,
    pub psalms: PsalmNumbering,
    pub pages: PageNumbering,
    /// Versification the references were checked against first ("LUT1912", "PLBG" or "KJV").
    pub scheme: String,
    pub lines: u32,
    pub counts: Counts,
    pub hits: Vec<Hit>,
    pub truncated: bool,
}

/// Guesses the language of a manuscript from frequent function words.
pub fn detect_lang(doc: &Document) -> DocLang {
    const WORDS: [(DocLang, &[&str]); 4] = [
        (DocLang::De, &["und", "der", "die", "das", "nicht", "ist", "den", "mit", "von", "sich", "auch", "dass", "daß"]),
        (DocLang::En, &["the", "and", "of", "to", "is", "that", "which", "with", "not", "be", "this", "for"]),
        (DocLang::Pl, &["i", "w", "się", "nie", "na", "że", "jest", "do", "z", "to", "jak", "przez"]),
        (DocLang::La, &["et", "est", "non", "ad", "quod", "ut", "cum", "qui", "quae", "enim", "sed", "autem", "esse"]),
    ];
    let mut score = [0usize; 4];
    let mut seen = 0usize;
    'lines: for line in &doc.lines {
        for word in line.text.split(|c: char| !c.is_alphabetic()).filter(|w| !w.is_empty()) {
            let w = word.to_lowercase();
            for (i, (_, list)) in WORDS.iter().enumerate() {
                if list.contains(&w.as_str()) {
                    score[i] += 1;
                }
            }
            seen += 1;
            if seen > 60_000 {
                break 'lines;
            }
        }
    }
    let best = (0..4).max_by_key(|&i| score[i]).unwrap_or(0);
    if score[best] == 0 {
        DocLang::En
    } else {
        WORDS[best].0
    }
}

/// Interface language of labels and messages.
pub fn ui_lang(code: &str) -> Lang {
    Lang::parse(code)
}

/// Scans an extracted document. `refs` are the reference editions of the content package
/// (`modules::canon::load_ref_editions`); without them only the KJV counts apply.
pub fn audit(doc: &Document, file_name: &str, options: Options, refs: &[RefEdition], ui: Lang) -> Report {
    let lang = if options.lang == DocLang::Auto { detect_lang(doc) } else { options.lang };
    let ctx = check::Context::new(lang, options.psalms, refs, ui);
    let mut hits = Vec::new();
    let mut truncated = false;
    for line in &doc.lines {
        for cand in scan::scan_line(&line.text, lang.tables()) {
            if let Some(hit) = ctx.interpret(line, &cand) {
                if hits.len() >= MAX_HITS {
                    truncated = true;
                    break;
                }
                hits.push(hit);
            }
        }
    }
    if lang != DocLang::La {
        check::consistency(&mut hits, &ctx);
    } else {
        check::plain_corrections(&mut hits, &ctx);
    }
    let mut counts = Counts { refs: hits.len() as u32, ..Counts::default() };
    for h in &hits {
        match h.severity() {
            Some(Severity::Error) => counts.errors += 1,
            Some(Severity::Warning) => counts.warnings += 1,
            Some(Severity::Info) => counts.infos += 1,
            None => {}
        }
    }
    Report {
        file_name: file_name.to_string(),
        format: doc.format,
        lang,
        psalms: options.psalms,
        pages: doc.pages,
        scheme: ctx.scheme_code().to_string(),
        lines: doc.lines.len() as u32,
        counts,
        hits,
        truncated,
    }
}

/// Reads and scans a file.
pub fn audit_file(path: &std::path::Path, options: Options, refs: &[RefEdition], ui: Lang) -> Result<Report, String> {
    let doc = extract::read(path)?;
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    Ok(audit(&doc, &name, options, refs, ui))
}
