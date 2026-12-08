//! Text of a manuscript, line by line, with page numbers where the format has them.
//!
//! - DOCX: `word/document.xml` (paragraphs), `footnotes.xml`/`endnotes.xml` (part "notes").
//!   Pages follow Word's last layout (`w:lastRenderedPageBreak`, explicit page breaks); a
//!   footnote gets the page of its reference mark.
//! - ODT: `content.xml`; pages from LibreOffice's `text:soft-page-break`; note bodies go to "notes".
//! - Markdown, plain text: source lines; a form feed (`\f`, as `pdftotext` writes) starts a page.
//! - TeX: source lines without comments and command names (`\emph{Matth.}~5,44` → `Matth.~5,44`);
//!   `\page{12}` or a comment line `% page 12` sets the page of the following lines.
//! - PDF: text layer per page (paragraphs); printed page numbers are used when the running
//!   headers/footers carry them consistently, else the physical page index.

use std::collections::HashMap;
use std::io::Read;
use std::path::Path;

use serde::Serialize;

use crate::modules::readers::xml::{self, Ev};
use crate::modules::sniff::decode_text;

/// Largest file read (bytes).
pub const MAX_FILE: u64 = 300 * 1024 * 1024;
/// Largest XML part unpacked from DOCX/ODT (bytes). The `document.xml` of a 1,000-page book is
/// a few tens of megabytes; a larger declared part is refused before it is inflated.
const MAX_XML: u64 = 64 * 1024 * 1024;
const MAX_LINES: usize = 2_000_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    Docx,
    Odt,
    Markdown,
    Tex,
    Text,
    Pdf,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Part {
    Body,
    Notes,
}

/// Where page numbers come from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PageNumbering {
    /// The format has no pages.
    None,
    /// Printed page numbers (PDF running heads/feet).
    Printed,
    /// Physical page index (PDF without recognisable folios, form feeds in text files).
    Physical,
    /// Word processor's last layout (DOCX/ODT): approximate.
    Layout,
    /// `\page{n}` / `% page n` markers in TeX.
    Markers,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Line {
    pub part: Part,
    pub page: Option<u32>,
    /// 1-based within the part.
    pub line: u32,
    pub text: String,
}

#[derive(Debug, Clone)]
pub struct Document {
    pub format: Format,
    pub pages: PageNumbering,
    pub lines: Vec<Line>,
}

pub fn format_of(path: &Path) -> Option<Format> {
    let ext = path.extension()?.to_string_lossy().to_lowercase();
    Some(match ext.as_str() {
        "docx" | "docm" | "dotx" => Format::Docx,
        "odt" | "ott" | "fodt" => Format::Odt,
        "md" | "markdown" | "mdown" | "mkd" => Format::Markdown,
        "tex" | "ltx" | "latex" | "sty" => Format::Tex,
        "txt" | "text" => Format::Text,
        "pdf" => Format::Pdf,
        _ => return None,
    })
}

/// Reads a manuscript. Errors are short user-facing codes (`[audit:<code>] …`).
pub fn read(path: &Path) -> Result<Document, String> {
    let format = format_of(path).ok_or_else(|| "[audit:format] unsupported file type".to_string())?;
    let size = std::fs::metadata(path).map_err(|e| format!("[audit:io] {e}"))?.len();
    if size > MAX_FILE {
        return Err("[audit:too-large] file too large".into());
    }
    match format {
        Format::Docx => docx(path),
        Format::Odt => odt(path),
        Format::Pdf => pdf(path),
        Format::Markdown | Format::Text => {
            let text = decode_text(&std::fs::read(path).map_err(|e| format!("[audit:io] {e}"))?);
            Ok(plain(&text, format))
        }
        Format::Tex => Ok(tex(&decode_text(&std::fs::read(path).map_err(|e| format!("[audit:io] {e}"))?))),
    }
}

/// Plain text and Markdown: one line per source line; form feeds count pages.
pub fn plain(text: &str, format: Format) -> Document {
    let paged = text.contains('\u{c}');
    let mut lines = Vec::new();
    let mut page = 1u32;
    let mut n = 0u32;
    for raw in text.split('\n') {
        let mut rest = raw;
        while let Some(at) = rest.find('\u{c}') {
            push_line(&mut lines, Part::Body, paged.then_some(page), &mut n, &rest[..at]);
            page += 1;
            n = n.saturating_sub(1);
            rest = &rest[at + 1..];
        }
        push_line(&mut lines, Part::Body, paged.then_some(page), &mut n, rest);
    }
    Document { format, pages: if paged { PageNumbering::Physical } else { PageNumbering::None }, lines }
}

fn push_line(lines: &mut Vec<Line>, part: Part, page: Option<u32>, n: &mut u32, text: &str) {
    *n += 1;
    let text = text.trim_end_matches('\r');
    if lines.len() < MAX_LINES && !text.trim().is_empty() {
        lines.push(Line { part, page, line: *n, text: text.to_string() });
    }
}

// ---- TeX -------------------------------------------------------------------------------------

/// Page marker of a TeX line: `\page{12}` anywhere, or a comment line `% page 12`.
fn tex_page_marker(line: &str) -> Option<u32> {
    if let Some(at) = line.find("\\page{") {
        let rest = &line[at + 6..];
        return rest[..rest.find('}')?].trim().parse().ok();
    }
    let t = line.trim_start();
    let c = t.strip_prefix('%')?.trim_start_matches('%').trim_start();
    let lower = c.to_ascii_lowercase();
    let rest = lower.strip_prefix("page")?.trim_start_matches([':', ' ', '\t']);
    let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
    digits.parse().ok()
}

/// Strips comments, command names and braces; keeps `~` (the scanner reads it as a space) and
/// turns `--`/`---` into dashes.
pub fn clean_tex_line(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let chars: Vec<char> = line.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        match c {
            '%' => break,
            '\\' => {
                let next = chars.get(i + 1).copied();
                match next {
                    Some(n) if n.is_ascii_alphabetic() => {
                        i += 1;
                        while i < chars.len() && chars[i].is_ascii_alphabetic() {
                            i += 1;
                        }
                        if chars.get(i) == Some(&'*') {
                            i += 1;
                        }
                        continue;
                    }
                    Some(',' | ';' | ':' | ' ' | '!') => out.push(' '),
                    Some('%' | '&' | '#' | '_' | '$' | '{' | '}') => out.push(next.unwrap_or(' ')),
                    Some('\\') => out.push(' '),
                    _ => {}
                }
                i += 2;
                continue;
            }
            '{' | '}' => {}
            '-' if chars.get(i + 1) == Some(&'-') => {
                if chars.get(i + 2) == Some(&'-') {
                    out.push('—');
                    i += 1;
                } else {
                    out.push('–');
                }
                i += 1;
            }
            _ => out.push(c),
        }
        i += 1;
    }
    out
}

pub fn tex(text: &str) -> Document {
    let mut lines = Vec::new();
    let mut page: Option<u32> = None;
    let mut markers = false;
    let mut n = 0u32;
    for raw in text.split('\n') {
        let mut raw = raw.to_string();
        if let Some(p) = tex_page_marker(&raw) {
            page = Some(p);
            markers = true;
            // The marker's argument is no text.
            if let Some(at) = raw.find("\\page{") {
                if let Some(end) = raw[at..].find('}') {
                    raw.replace_range(at..at + end + 1, " ");
                }
            }
        }
        let cleaned = clean_tex_line(&raw);
        push_line(&mut lines, Part::Body, page, &mut n, &cleaned);
    }
    Document { format: Format::Tex, pages: if markers { PageNumbering::Markers } else { PageNumbering::None }, lines }
}

// ---- DOCX / ODT --------------------------------------------------------------------------------

fn zip_part(archive: &mut zip::ZipArchive<std::fs::File>, name: &str) -> Result<Option<Vec<u8>>, String> {
    let Ok(file) = archive.by_name(name) else { return Ok(None) };
    if file.size() > MAX_XML {
        return Err("[audit:too-large] document part too large".into());
    }
    let mut buf = Vec::with_capacity(file.size() as usize);
    file.take(MAX_XML).read_to_end(&mut buf).map_err(|e| format!("[audit:corrupt] {e}"))?;
    Ok(Some(buf))
}

fn open_zip(path: &Path) -> Result<zip::ZipArchive<std::fs::File>, String> {
    let f = std::fs::File::open(path).map_err(|e| format!("[audit:io] {e}"))?;
    zip::ZipArchive::new(f).map_err(|_| "[audit:corrupt] the document cannot be read".to_string())
}

fn docx(path: &Path) -> Result<Document, String> {
    let mut archive = open_zip(path)?;
    let body = zip_part(&mut archive, "word/document.xml")?.ok_or_else(|| "[audit:corrupt] word/document.xml missing".to_string())?;
    let mut notes = Vec::new();
    for name in ["word/footnotes.xml", "word/endnotes.xml"] {
        if let Some(x) = zip_part(&mut archive, name)? {
            notes.push(x);
        }
    }
    docx_from_xml(&body, &notes)
}

/// DOCX text from the XML parts (separate for tests).
pub fn docx_from_xml(body: &[u8], notes: &[Vec<u8>]) -> Result<Document, String> {
    let mut lines = Vec::new();
    let mut page = 1u32;
    let mut paged = false;
    let mut note_pages: HashMap<String, u32> = HashMap::new();
    let mut n = 0u32;
    {
        let mut pull = xml::from_bytes(body.to_vec());
        let mut buf = String::new();
        let mut in_t = false;
        let mut para_page = page;
        while let Some(ev) = pull.next().map_err(|e| format!("[audit:corrupt] {e}"))? {
            match &ev {
                Ev::Start { name, .. } if name == "p" => {
                    buf.clear();
                    para_page = page;
                }
                Ev::Start { name, .. } if name == "t" => in_t = true,
                Ev::End { name } if name == "t" => in_t = false,
                Ev::Text(t) if in_t => buf.push_str(t),
                Ev::Empty { name, .. } | Ev::Start { name, .. } if name == "tab" => buf.push(' '),
                Ev::Empty { name, .. } if name == "lastRenderedPageBreak" => {
                    paged = true;
                    // The break sits before the first run of the new page: the paragraph started on
                    // the previous page when it already has text.
                    page += 1;
                    if buf.trim().is_empty() {
                        para_page = page;
                    }
                }
                Ev::Empty { name, .. } if name == "br" => {
                    if ev.attr("type") == Some("page") {
                        paged = true;
                        page += 1;
                        if buf.trim().is_empty() {
                            para_page = page;
                        }
                    } else {
                        buf.push(' ');
                    }
                }
                Ev::Empty { name, .. } if name == "footnoteReference" || name == "endnoteReference" => {
                    if let Some(id) = ev.attr("id") {
                        let kind = if name == "footnoteReference" { "f" } else { "e" };
                        note_pages.insert(format!("{kind}{id}"), page);
                    }
                }
                Ev::End { name } if name == "p" => {
                    push_line(&mut lines, Part::Body, Some(para_page), &mut n, &buf);
                    buf.clear();
                }
                _ => {}
            }
        }
    }
    let mut n = 0u32;
    for xml_bytes in notes {
        let mut pull = xml::from_bytes(xml_bytes.clone());
        let mut buf = String::new();
        let mut in_t = false;
        let mut current: Option<u32> = None;
        while let Some(ev) = pull.next().map_err(|e| format!("[audit:corrupt] {e}"))? {
            match &ev {
                Ev::Start { name, .. } if name == "footnote" || name == "endnote" => {
                    let kind = if name == "footnote" { "f" } else { "e" };
                    current = ev.attr("id").and_then(|id| note_pages.get(&format!("{kind}{id}")).copied());
                }
                Ev::Start { name, .. } if name == "p" => buf.clear(),
                Ev::Start { name, .. } if name == "t" => in_t = true,
                Ev::End { name } if name == "t" => in_t = false,
                Ev::Text(t) if in_t => buf.push_str(t),
                Ev::Empty { name, .. } if name == "tab" || name == "br" => buf.push(' '),
                Ev::End { name } if name == "p" => {
                    push_line(&mut lines, Part::Notes, if paged { current } else { None }, &mut n, &buf);
                    buf.clear();
                }
                _ => {}
            }
        }
    }
    if !paged {
        for l in &mut lines {
            l.page = None;
        }
    }
    Ok(Document { format: Format::Docx, pages: if paged { PageNumbering::Layout } else { PageNumbering::None }, lines })
}

fn odt(path: &Path) -> Result<Document, String> {
    let mut archive = open_zip(path)?;
    let content = zip_part(&mut archive, "content.xml")?.ok_or_else(|| "[audit:corrupt] content.xml missing".to_string())?;
    odt_from_xml(&content)
}

/// ODT text from `content.xml` (separate for tests).
pub fn odt_from_xml(content: &[u8]) -> Result<Document, String> {
    let mut lines = Vec::new();
    let mut page = 1u32;
    let mut paged = false;
    let mut body_n = 0u32;
    let mut notes_n = 0u32;
    // Open paragraphs (notes nest inside body paragraphs): text, start page, inside a note body.
    let mut stack: Vec<(String, u32, bool)> = Vec::new();
    let mut note_body = 0usize;
    let mut skip = 0usize;
    let mut pull = xml::from_bytes(content.to_vec());
    while let Some(ev) = pull.next().map_err(|e| format!("[audit:corrupt] {e}"))? {
        match &ev {
            Ev::Start { name, .. } if matches!(name.as_str(), "note-citation" | "annotation" | "tracked-changes") => skip += 1,
            Ev::End { name } if matches!(name.as_str(), "note-citation" | "annotation" | "tracked-changes") => skip = skip.saturating_sub(1),
            _ if skip > 0 => {}
            Ev::Start { name, .. } if name == "note-body" => note_body += 1,
            Ev::End { name } if name == "note-body" => note_body = note_body.saturating_sub(1),
            Ev::Start { name, .. } if name == "p" || name == "h" => stack.push((String::new(), page, note_body > 0)),
            Ev::End { name } if name == "p" || name == "h" => {
                if let Some((text, start, in_note)) = stack.pop() {
                    if in_note {
                        push_line(&mut lines, Part::Notes, Some(start), &mut notes_n, &text);
                    } else {
                        push_line(&mut lines, Part::Body, Some(start), &mut body_n, &text);
                    }
                }
            }
            Ev::Empty { name, .. } if name == "soft-page-break" => {
                paged = true;
                page += 1;
                if let Some(top) = stack.last_mut() {
                    if top.0.trim().is_empty() {
                        top.1 = page;
                    }
                }
            }
            Ev::Empty { name, .. } if name == "s" => {
                let count = ev.attr("c").and_then(|c| c.parse::<usize>().ok()).unwrap_or(1).min(64);
                if let Some(top) = stack.last_mut() {
                    top.0.push_str(&" ".repeat(count));
                }
            }
            Ev::Empty { name, .. } if name == "tab" || name == "line-break" => {
                if let Some(top) = stack.last_mut() {
                    top.0.push(' ');
                }
            }
            Ev::Text(t) => {
                if let Some(top) = stack.last_mut() {
                    top.0.push_str(t);
                }
            }
            _ => {}
        }
    }
    if !paged {
        for l in &mut lines {
            l.page = None;
        }
    }
    Ok(Document { format: Format::Odt, pages: if paged { PageNumbering::Layout } else { PageNumbering::None }, lines })
}

// ---- PDF ---------------------------------------------------------------------------------------

fn pdf(path: &Path) -> Result<Document, String> {
    let pages = crate::modules::readers::pdf::page_texts(path).map_err(|e| e.to_string().replacen("[module:", "[audit:", 1))?;
    Ok(pdf_pages(&pages))
}

/// Numbers that open or close the first or last line of a page (folio candidates).
fn folio_candidates(text: &str) -> Vec<u32> {
    let lines: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    let mut out = Vec::new();
    for l in [lines.first(), lines.last()].into_iter().flatten() {
        let words: Vec<&str> = l.split_whitespace().collect();
        for w in [words.first(), words.last()].into_iter().flatten() {
            if w.len() <= 4 && w.chars().all(|c| c.is_ascii_digit()) {
                if let Ok(n) = w.parse::<u32>() {
                    out.push(n);
                }
            }
        }
    }
    out.sort_unstable();
    out.dedup();
    out
}

/// Paragraphs of a PDF page with the line breaks kept as U+2028 (a space for the scanner, but a
/// sentence-ending "." before it ends a reference: stacked margin notes "… Mt. 5,40–42.⏎49 Gemeint").
/// Hyphenated line ends are joined.
pub fn pdf_paragraphs(text: &str) -> Vec<String> {
    text.split("\n\n")
        .map(|p| {
            let mut joined = String::new();
            for l in p.lines().map(str::trim).filter(|l| !l.is_empty()) {
                if joined.ends_with('-') && l.chars().next().is_some_and(char::is_lowercase) {
                    joined.pop();
                } else if !joined.is_empty() {
                    joined.push(LINE_BREAK);
                }
                joined.push_str(l);
            }
            joined
        })
        .filter(|p| !p.is_empty())
        .collect()
}

/// Line break inside a PDF paragraph.
pub const LINE_BREAK: char = '\u{2028}';

/// Pages of a PDF text layer: paragraphs per page, printed page numbers when at least three
/// pages (and 40 % of the pages with folio candidates) agree on one offset to the physical index.
pub fn pdf_pages(pages: &[String]) -> Document {
    let mut offsets: HashMap<i64, usize> = HashMap::new();
    let mut with_candidates = 0usize;
    for (i, text) in pages.iter().enumerate() {
        let cands = folio_candidates(text);
        if !cands.is_empty() {
            with_candidates += 1;
        }
        for c in cands {
            *offsets.entry(c as i64 - (i as i64 + 1)).or_default() += 1;
        }
    }
    let best = offsets.iter().max_by_key(|(o, n)| (**n, -(o.abs()))).map(|(o, n)| (*o, *n));
    let printed = best.filter(|(_, n)| *n >= 3 && *n * 5 >= with_candidates * 2).map(|(o, _)| o);
    let mut lines = Vec::new();
    for (i, text) in pages.iter().enumerate() {
        let physical = i as i64 + 1;
        let page = match printed {
            Some(o) if physical + o >= 1 => Some((physical + o) as u32),
            Some(_) => None,
            None => Some(physical as u32),
        };
        let mut n = 0u32;
        for para in pdf_paragraphs(text) {
            push_line(&mut lines, Part::Body, page, &mut n, &para);
        }
    }
    Document { format: Format::Pdf, pages: if printed.is_some() { PageNumbering::Printed } else { PageNumbering::Physical }, lines }
}
