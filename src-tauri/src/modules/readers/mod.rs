//! Format readers. Each reader has a `probe` (metadata, fast) and a `read` that pushes verses or
//! entries into a [`Sink`]. Readers never trust the source: structure is checked, columns are
//! looked up before use, markup goes through the tolerant converters in `markup` and `rich`.

pub mod epub;
pub mod esword;
pub mod html;
pub mod mybible;
pub mod office;
pub mod osis;
pub mod pdf;
pub mod sword;
pub mod text;
pub mod theword;
pub mod usfm;
pub mod xml;
pub mod zefania;

use std::path::{Path, PathBuf};

use super::rich::Link;
use super::sniff::Detected;
use super::writer::{Meta, Sink};
use super::{canon, ModuleError, ModuleKind, Result};

/// What to read: one file, a group of USFM files, or an unpacked SWORD module.
#[derive(Debug, Clone)]
pub enum Input {
    File(PathBuf),
    UsfmSet(Vec<PathBuf>),
    Sword { root: PathBuf, conf: PathBuf },
}

/// A detected module source with its reader.
#[derive(Debug, Clone)]
pub struct Source {
    pub input: Input,
    pub detected: Detected,
    /// Original file name (for titles and the manager).
    pub name: String,
}

impl Source {
    pub fn kind(&self) -> Result<ModuleKind> {
        Ok(match &self.detected {
            Detected::MyBible(k) | Detected::ESword(k) | Detected::TheWordModule(k) | Detected::Sword(k) => *k,
            Detected::TheWordBible { .. } | Detected::ZefaniaBible | Detected::Osis | Detected::Usfm => ModuleKind::Bible,
            Detected::ZefaniaDictionary => ModuleKind::Dictionary,
            Detected::Epub | Detected::Pdf | Detected::Markdown | Detected::Text | Detected::Docx | Detected::Odt | Detected::Html => ModuleKind::Book,
            Detected::Zip => return Err(ModuleError::new("unknown-format", "archive inside an archive")),
            Detected::Unsupported(what) => return Err(ModuleError::new("unsupported", what.clone())),
        })
    }

    fn file(&self) -> Result<&Path> {
        match &self.input {
            Input::File(p) => Ok(p),
            _ => Err(ModuleError::new("corrupt", "unexpected input")),
        }
    }

    pub fn format(&self) -> &'static str {
        match &self.detected {
            Detected::MyBible(_) => "mybible",
            Detected::ESword(_) => "esword",
            Detected::TheWordModule(_) | Detected::TheWordBible { .. } => "theword",
            Detected::ZefaniaBible | Detected::ZefaniaDictionary => "zefania",
            Detected::Osis => "osis",
            Detected::Usfm => "usfm",
            Detected::Epub => "epub",
            Detected::Pdf => "pdf",
            Detected::Markdown => "markdown",
            Detected::Text => "text",
            Detected::Docx => "docx",
            Detected::Odt => "odt",
            Detected::Html => "html",
            Detected::Sword(_) => "sword",
            Detected::Zip | Detected::Unsupported(_) => "unknown",
        }
    }

    pub fn probe(&self) -> Result<Meta> {
        let mut meta = match &self.input {
            Input::UsfmSet(files) => usfm::probe(files)?,
            Input::Sword { root, conf } => sword::probe(root, conf)?,
            Input::File(p) => match &self.detected {
                Detected::MyBible(k) => mybible::probe(p, *k)?,
                Detected::ESword(k) => esword::probe(p, *k)?,
                Detected::TheWordModule(k) => theword::probe_module(p, *k)?,
                Detected::TheWordBible { .. } => theword::probe_bible(p)?,
                Detected::ZefaniaBible | Detected::ZefaniaDictionary => zefania::probe(p)?,
                Detected::Osis => osis::probe(p)?,
                Detected::Usfm => usfm::probe(std::slice::from_ref(&p.to_path_buf()))?,
                Detected::Epub => epub::probe(p)?,
                Detected::Pdf => pdf::probe(p)?,
                Detected::Markdown | Detected::Text => text::probe(p)?,
                Detected::Docx => office::probe_docx(p)?,
                Detected::Odt => office::probe_odt(p)?,
                Detected::Html => html::probe(p)?,
                Detected::Zip | Detected::Sword(_) | Detected::Unsupported(_) => return Err(ModuleError::new("unknown-format", "not a module")),
            },
        };
        meta.kind = Some(self.kind()?);
        meta.format = self.format().to_string();
        let stem = file_stem(&self.name);
        if meta.title.trim().is_empty() {
            meta.title = stem.clone();
        }
        if meta.short.trim().is_empty() {
            meta.short = short_of(&stem, &meta.title);
        }
        meta.title = super::clean_label(&meta.title, 200);
        meta.short = super::clean_label(&meta.short, 16);
        meta.lang = norm_lang(&meta.lang);
        meta.license = super::clean_label_multiline(&meta.license, 65_536);
        meta.description = super::clean_label_multiline(&meta.description, 65_536);
        meta.author = super::clean_label(&meta.author, 300);
        Ok(meta)
    }

    pub fn read(&self, meta: &Meta, sink: &mut dyn Sink) -> Result<()> {
        match &self.input {
            Input::UsfmSet(files) => usfm::read(files, sink),
            Input::Sword { root, conf } => sword::read(root, conf, sink),
            Input::File(_) => {
                let p = self.file()?;
                match &self.detected {
                    Detected::MyBible(k) => mybible::read(p, *k, sink),
                    Detected::ESword(k) => esword::read(p, *k, sink),
                    Detected::TheWordModule(k) => theword::read_module(p, *k, sink),
                    Detected::TheWordBible { ot, nt } => theword::read_bible(p, *ot, *nt, sink),
                    Detected::ZefaniaBible => zefania::read_bible(p, sink),
                    Detected::ZefaniaDictionary => zefania::read_dictionary(p, sink),
                    Detected::Osis => osis::read(p, sink),
                    Detected::Usfm => usfm::read(std::slice::from_ref(&p.to_path_buf()), sink),
                    Detected::Epub => epub::read(p, sink),
                    Detected::Pdf => pdf::read(p, sink),
                    Detected::Markdown => text::read_markdown(p, meta, sink),
                    Detected::Text => text::read_text(p, meta, sink),
                    Detected::Docx => office::read_docx(p, meta, sink),
                    Detected::Odt => office::read_odt(p, meta, sink),
                    Detected::Html => html::read(p, meta, sink),
                    Detected::Zip | Detected::Sword(_) | Detected::Unsupported(_) => Err(ModuleError::new("unknown-format", "not a module")),
                }
            }
        }
    }
}

pub fn file_stem(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let mut stem = base.to_string();
    for ext in [".SQLite3", ".sqlite3", ".commentaries", ".dictionary", ".crossreferences", ".devotions", ".twm", ".cmt", ".dct", ".bblx", ".cmtx", ".dctx", ".topx", ".xml", ".zip", ".epub", ".pdf", ".md", ".txt", ".docx", ".docm", ".dotx", ".dotm", ".odt", ".html", ".htm", ".ont", ".ot", ".nt", ".usfm", ".sfm", ".osis"] {
        if stem.to_ascii_lowercase().ends_with(&ext.to_ascii_lowercase()) {
            stem.truncate(stem.len() - ext.len());
        }
    }
    stem.trim().to_string()
}

fn short_of(stem: &str, title: &str) -> String {
    let s: String = stem.chars().filter(|c| !c.is_whitespace()).take(12).collect();
    if !s.is_empty() && s.chars().count() <= 12 {
        return s;
    }
    title.split_whitespace().filter_map(|w| w.chars().next()).take(6).collect::<String>().to_uppercase()
}

/// ISO 639-1 code where the source gives a known name or a 3-letter code; else lower-cased input.
pub fn norm_lang(lang: &str) -> String {
    let l = lang.trim().to_ascii_lowercase();
    // Also cut at whitespace: some MyBible files repeat the code on a second line ("pl\npl").
    let l = l.split(|c: char| c == '-' || c == '_' || c.is_whitespace()).next().unwrap_or("").to_string();
    let map = [
        ("deu", "de"), ("ger", "de"), ("german", "de"), ("deutsch", "de"), ("eng", "en"), ("english", "en"), ("pol", "pl"), ("polish", "pl"),
        ("polski", "pl"), ("grc", "grc"), ("gre", "el"), ("ell", "el"), ("heb", "he"), ("hbo", "he"), ("lat", "la"), ("latin", "la"), ("fra", "fr"),
        ("fre", "fr"), ("french", "fr"), ("spa", "es"), ("spanish", "es"), ("ita", "it"), ("rus", "ru"), ("russian", "ru"), ("nld", "nl"), ("dut", "nl"),
        ("swe", "sv"), ("por", "pt"), ("ukr", "uk"), ("ces", "cs"), ("cze", "cs"),
    ];
    for (k, v) in map {
        if l == k {
            return v.to_string();
        }
    }
    if l.chars().all(|c| c.is_ascii_alphabetic()) && (2..=3).contains(&l.len()) {
        l
    } else {
        String::new()
    }
}

/// MyBible / theWord / generic Bible links in `href` values.
pub fn bible_link(href: &str, number_map: fn(i64) -> Option<i64>) -> Option<Link> {
    let h = href.trim();
    if let Some(rest) = h.strip_prefix("S:").or_else(|| h.strip_prefix("s:")) {
        let rest = rest.trim();
        return super::writer::strong_topic(rest).map(|(t, n)| Link::Strong(format!("{}{}", if t == "OT" { 'H' } else { 'G' }, n)));
    }
    // "B:470 1:1", "B:470 1:1-5", "#b470.1.1"
    let (num, cv) = if let Some(rest) = h.strip_prefix("B:").or_else(|| h.strip_prefix("b:")) {
        let mut it = rest.trim().splitn(2, ' ');
        (it.next()?.parse::<i64>().ok()?, it.next().unwrap_or("1:1").to_string())
    } else if let Some(rest) = h.strip_prefix("#b") {
        let mut it = rest.splitn(3, '.');
        let n = it.next()?.parse::<i64>().ok()?;
        let c = it.next().unwrap_or("1");
        let v = it.next().unwrap_or("1");
        (n, format!("{c}:{v}"))
    } else {
        return None;
    };
    let book = number_map(num)?;
    let (c, v) = cv.split_once(':').unwrap_or((cv.as_str(), "0"));
    let chapter: i64 = c.trim().parse().ok()?;
    let (v1, v2) = match v.split_once('-') {
        Some((a, b)) => (a.trim().parse::<i64>().ok()?, b.trim().parse::<i64>().unwrap_or(0)),
        None => (v.trim().parse::<i64>().unwrap_or(0), 0),
    };
    let from = canon::canon_id(book, chapter, v1);
    let to = if v1 == 0 { canon::canon_id(book, chapter, 999) } else { canon::canon_id(book, chapter, v2.max(v1)) };
    Some(Link::Bible(from, to))
}

/// Counts rows of a table for progress reports (0 if it fails).
pub fn count_rows(c: &rusqlite::Connection, table: &str) -> u64 {
    c.query_row(&format!("SELECT count(*) FROM \"{}\"", table.replace('"', "")), [], |r| r.get::<_, i64>(0)).map(|n| n.max(0) as u64).unwrap_or(0)
}
