//! A single HTML page as a personal book (saved web page, export of a word processor or notes
//! app): converted by the tolerant HTML converter of `rich`, split into sections at `h1`/`h2`.
//! Scripts, styles and the `<head>` are dropped; links to other pages are kept as text.
//!
//! Public API (small and stable): [`probe`] (metadata), [`read`] (whole page into a book `Sink`),
//! [`meta_of`] (metadata of an HTML string).

use std::path::Path;

use crate::modules::markup::{attr, decode_entities, lex, Tok};
use crate::modules::readers::office::{emit_sections, notes_title};
use crate::modules::rich::{html_to_rich_limited, MAX_DOCUMENT_CHARS};
use crate::modules::sniff::decode_text;
use crate::modules::writer::{Meta, Sink};
use crate::modules::{ModuleError, Result};

/// Largest HTML file (a saved page or a long article; a whole book is a few MB).
const MAX_HTML: u64 = 32 * 1024 * 1024;
/// Metadata is read from the head only (`<title>`, `<meta>`): at most this many bytes.
const MAX_HEAD: usize = 64 * 1024;

fn load(path: &Path) -> Result<String> {
    if std::fs::metadata(path)?.len() > MAX_HTML {
        return Err(ModuleError::new("too-large", "HTML file too large"));
    }
    Ok(decode_text(&std::fs::read(path)?))
}

/// `<title>`, `<meta name="author|description|copyright">` and `<html lang>`.
pub fn meta_of(html: &str) -> Meta {
    let mut meta = Meta::default();
    let mut in_title = false;
    // Only the head: up to `<body` (or 64 KiB), so a large page is not tokenised twice.
    let lower_end = html.len().min(MAX_HEAD);
    let mut end = lower_end;
    while !html.is_char_boundary(end) {
        end -= 1;
    }
    let head = &html[..end];
    let head = head.find("<body").or_else(|| head.find("<BODY")).map_or(head, |i| &head[..i]);
    for tok in lex(head) {
        match tok {
            Tok::Tag { name, close, attrs, .. } => {
                let name = name.to_ascii_lowercase();
                match name.as_str() {
                    "html" if !close => meta.lang = attr(attrs, "lang").unwrap_or_default(),
                    "title" => in_title = !close,
                    "meta" => {
                        let key = attr(attrs, "name").unwrap_or_default().to_ascii_lowercase();
                        let value = decode_entities(&attr(attrs, "content").unwrap_or_default()).trim().to_string();
                        match key.as_str() {
                            "author" => meta.author = value,
                            "description" => meta.description = value,
                            "copyright" | "dc.rights" => meta.license = value,
                            _ => {}
                        }
                    }
                    "body" => break,
                    _ => {}
                }
            }
            Tok::Text(t) if in_title => meta.title.push_str(&decode_entities(t)),
            Tok::Text(_) => {}
        }
    }
    meta.title = meta.title.split_whitespace().collect::<Vec<_>>().join(" ");
    meta
}

pub fn probe(path: &Path) -> Result<Meta> {
    Ok(meta_of(&load(path)?))
}

pub fn read(path: &Path, meta: &Meta, sink: &mut dyn Sink) -> Result<()> {
    let html = load(path)?;
    let (blocks, truncated) = html_to_rich_limited(&html, &|_| None, MAX_DOCUMENT_CHARS);
    if truncated {
        sink.truncated();
    }
    emit_sections(blocks, &meta.title, Vec::new(), notes_title(&meta.lang), sink)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn html_meta() {
        let m = meta_of(r#"<!DOCTYPE html><html lang="de"><head><title> Sabbat &amp; Gesetz </title><meta name="author" content="M. P."><meta name="copyright" content="© 2026"></head><body><title>no</title></body></html>"#);
        assert_eq!((m.title.as_str(), m.author.as_str(), m.lang.as_str(), m.license.as_str()), ("Sabbat & Gesetz", "M. P.", "de", "© 2026"));
    }
}
