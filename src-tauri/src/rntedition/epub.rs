//! EPUB 3 writer of the RNT reading edition.
//!
//! Layout of the container: `mimetype` first and stored (uncompressed), `META-INF/container.xml`,
//! the package document `OEBPS/content.opf`, the navigation document `OEBPS/nav.xhtml`, a title
//! page, the edition's front matter (`front.xhtml`, when present), one XHTML file per book and a
//! style sheet. Notes are EPUB 3 footnotes (`epub:type`
//! `noteref`/`footnote`, after each chapter) or endnotes (after the book).
//!
//! Deterministic: every ZIP entry carries the fixed DOS time 1980-01-01 00:00, entries are written
//! in a fixed order, and the package's `dcterms:modified` (EPUB requires one) is fixed to the day
//! the edition became free ([`MODIFIED`]); the identifier is a hash of the content.

use std::fmt::Write as _;
use std::io::{Cursor, Write};

use sha2::{Digest, Sha256};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, DateTime, ZipWriter};

use super::{labels, scope_title, Book, Edition, NotePlacement, Piece, Progress, VerseNumbers, CANCELLED};
use crate::content::{ContentError, Result};

/// `dcterms:modified` of every export: the day the RNT became a free edition (ADR 0010).
pub const MODIFIED: &str = "2026-12-14T00:00:00Z";
pub const MIMETYPE: &str = "application/epub+zip";

/// XML text escaping (also for attribute values in double quotes).
pub fn esc(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            // Characters XML 1.0 does not allow.
            c if (c as u32) < 0x20 && c != '\n' && c != '\t' && c != '\r' => {}
            c => out.push(c),
        }
    }
    out
}

const CSS: &str = "body { font-family: serif; line-height: 1.5; margin: 0 1em; }
h1 { font-size: 1.6em; margin: 1.2em 0 0.6em; }
h2 { font-size: 1.15em; margin: 1.2em 0 0.4em; }
h3 { font-size: 1em; font-style: italic; margin: 0.9em 0 0.3em; }
p { margin: 0 0 0.6em; text-align: justify; }
p.verse { margin: 0 0 0.2em; text-align: left; }
.vn { font-size: 0.7em; vertical-align: super; color: #586173; }
.vi { font-size: 0.8em; color: #586173; }
.nr { font-size: 0.7em; vertical-align: super; text-decoration: none; }
aside, section.notes { font-size: 0.85em; }
aside p, section.notes p { margin: 0 0 0.3em; }
.title { text-align: center; margin-top: 3em; }
.title h1 { font-size: 2em; }
.meta { font-size: 0.85em; margin-top: 2em; }
p.center { text-align: center; }
";

/// File of the front matter.
pub const FRONT_FILE: &str = "front.xhtml";

fn front_body(e: &Edition) -> String {
    let mut out = String::new();
    for (i, part) in e.front.iter().enumerate() {
        let _ = writeln!(out, "<section epub:type=\"preface\" id=\"f{}\">\n<h1>{}</h1>", i + 1, esc(&part.title));
        for b in &part.blocks {
            if b.k == "h" {
                let _ = writeln!(out, "<h2>{}</h2>", esc(&b.t));
            } else if b.center {
                let _ = writeln!(out, "<p class=\"center\">{}</p>", esc(&b.t));
            } else {
                let _ = writeln!(out, "<p>{}</p>", esc(&b.t));
            }
        }
        out.push_str("</section>\n");
    }
    out
}

fn xhtml(lang: &str, title: &str, body: &str) -> String {
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE html>\n<html xmlns=\"http://www.w3.org/1999/xhtml\" xmlns:epub=\"http://www.idpf.org/2007/ops\" lang=\"{l}\" xml:lang=\"{l}\">\n<head>\n<meta charset=\"UTF-8\"/>\n<title>{t}</title>\n<link rel=\"stylesheet\" type=\"text/css\" href=\"style.css\"/>\n</head>\n<body>\n{body}</body>\n</html>\n",
        l = esc(lang),
        t = esc(title)
    )
}

/// File name of a book.
pub fn book_file(b: &Book) -> String {
    format!("book-{:02}.xhtml", b.id)
}

fn note_id(book: &Book, n: usize) -> String {
    format!("n{}-{}", book.id, n + 1)
}

fn verse_number(e: &Edition, n: i64) -> String {
    match e.layout.verse_numbers {
        VerseNumbers::Superscript => format!("<sup class=\"vn\">{n}</sup>"),
        VerseNumbers::Inline => format!("<span class=\"vi\">{n}</span> "),
        VerseNumbers::None => String::new(),
    }
}

/// XHTML of a book: chapters, verses, headings and notes as the layout asks.
fn book_body(e: &Edition, b: &Book) -> String {
    let l = labels(e.lang);
    let notes = e.layout.notes;
    let mut out = format!("<section epub:type=\"chapter\" id=\"b{}\">\n<h1>{}</h1>\n", b.id, esc(&b.name));
    for ch in &b.chapters {
        let _ = writeln!(out, "<h2 id=\"b{}c{}\">{} {}</h2>", b.id, ch.n, esc(l["chapter"]), ch.n);
        let mut open = false;
        let mut chapter_notes: Vec<usize> = Vec::new();
        for v in &ch.verses {
            for (kind, text) in &v.headings {
                if open {
                    out.push_str("</p>\n");
                    open = false;
                }
                let tag = if kind == "ms" || kind == "s1" { "h3" } else { "p" };
                let _ = writeln!(out, "<{tag} class=\"heading-{}\">{}</{tag}>", esc(kind), esc(text));
            }
            let new_para = !e.layout.paragraphs || v.para;
            if new_para && open {
                out.push_str("</p>\n");
                open = false;
            }
            if !open {
                out.push_str(if e.layout.paragraphs { "<p>" } else { "<p class=\"verse\">" });
                open = true;
            } else {
                out.push(' ');
            }
            let _ = write!(out, "<span id=\"b{}c{}v{}\">", b.id, ch.n, v.n);
            out.push_str(&verse_number(e, v.n));
            for p in &v.pieces {
                match p {
                    Piece::Text { t, i: true } => {
                        let _ = write!(out, "<i>{}</i>", esc(t));
                    }
                    Piece::Text { t, i: false } => out.push_str(&esc(t)),
                    Piece::Note { n } if notes != NotePlacement::None => {
                        let id = note_id(b, *n);
                        let _ = write!(out, "<a class=\"nr\" epub:type=\"noteref\" href=\"#{id}\" id=\"r{id}\">{}</a>", n + 1);
                        chapter_notes.push(*n);
                    }
                    Piece::Note { .. } => {}
                }
            }
            out.push_str("</span>");
        }
        if open {
            out.push_str("</p>\n");
        }
        if notes == NotePlacement::Footnotes {
            for n in chapter_notes {
                let id = note_id(b, n);
                let note = &b.notes[n];
                let _ = writeln!(
                    out,
                    "<aside epub:type=\"footnote\" id=\"{id}\"><p><a href=\"#r{id}\">{}</a> {}: {}</p></aside>",
                    n + 1,
                    esc(&note.label),
                    esc(&note.text)
                );
            }
        }
    }
    if notes == NotePlacement::Endnotes && !b.notes.is_empty() {
        let _ = writeln!(out, "<section epub:type=\"endnotes\" class=\"notes\" id=\"notes-{}\">\n<h2>{}</h2>", b.id, esc(l["notes"]));
        for (n, note) in b.notes.iter().enumerate() {
            let id = note_id(b, n);
            let _ = writeln!(out, "<aside epub:type=\"endnote\" id=\"{id}\"><p><a href=\"#r{id}\">{}</a> {}: {}</p></aside>", n + 1, esc(&note.label), esc(&note.text));
        }
        out.push_str("</section>\n");
    }
    out.push_str("</section>\n");
    out
}

fn title_body(e: &Edition) -> String {
    let l = labels(e.lang);
    let mut out = String::from("<section epub:type=\"titlepage\" class=\"title\">\n");
    let _ = writeln!(out, "<p>{}</p>", esc(l["kind"]));
    let _ = writeln!(out, "<h1>{}</h1>", esc(&e.meta.title));
    let _ = writeln!(out, "<p>{}</p>", esc(&scope_title(e)));
    out.push_str("</section>\n<section class=\"meta\">\n");
    let _ = writeln!(out, "<p><b>{}:</b> {}</p>", esc(l["source"]), esc(&e.meta.attribution));
    let _ = writeln!(out, "<p><b>{}:</b> {}</p>", esc(l["license"]), esc(&e.meta.license));
    let _ = writeln!(out, "<p>{}</p>", esc(l["free"]));
    let _ = writeln!(out, "<p>{}</p>", esc(l["rights"]));
    out.push_str("</section>\n");
    out
}

fn nav_body(e: &Edition) -> String {
    let l = labels(e.lang);
    let mut out = format!("<nav epub:type=\"toc\" id=\"toc\">\n<h1>{}</h1>\n<ol>\n", esc(l["contents"]));
    for (i, part) in e.front.iter().enumerate() {
        let _ = writeln!(out, "<li><a href=\"{FRONT_FILE}#f{}\">{}</a></li>", i + 1, esc(&part.title));
    }
    for b in &e.books {
        let file = book_file(b);
        let _ = writeln!(out, "<li><a href=\"{file}#b{}\">{}</a>\n<ol>", b.id, esc(&b.name));
        for ch in &b.chapters {
            let _ = writeln!(out, "<li><a href=\"{file}#b{}c{}\">{} {}</a></li>", b.id, ch.n, esc(l["chapter"]), ch.n);
        }
        if e.layout.notes == NotePlacement::Endnotes && !b.notes.is_empty() {
            let _ = writeln!(out, "<li><a href=\"{file}#notes-{}\">{}</a></li>", b.id, esc(l["notes"]));
        }
        out.push_str("</ol></li>\n");
    }
    out.push_str("</ol>\n</nav>\n<nav epub:type=\"landmarks\" hidden=\"\">\n<ol>\n");
    let _ = writeln!(out, "<li><a epub:type=\"titlepage\" href=\"title.xhtml\">{}</a></li>", esc(&e.meta.title));
    if let Some(b) = e.books.first() {
        let _ = writeln!(out, "<li><a epub:type=\"bodymatter\" href=\"{}\">{}</a></li>", book_file(b), esc(&b.name));
    }
    out.push_str("</ol>\n</nav>\n");
    out
}

fn opf(e: &Edition, identifier: &str) -> String {
    let l = labels(e.lang);
    let title = format!("{} – {}", e.meta.title, scope_title(e));
    let mut manifest = String::from(
        "<item id=\"nav\" href=\"nav.xhtml\" media-type=\"application/xhtml+xml\" properties=\"nav\"/>\n<item id=\"css\" href=\"style.css\" media-type=\"text/css\"/>\n<item id=\"title\" href=\"title.xhtml\" media-type=\"application/xhtml+xml\"/>\n",
    );
    let mut spine = String::from("<itemref idref=\"title\"/>\n<itemref idref=\"nav\"/>\n");
    if !e.front.is_empty() {
        let _ = writeln!(manifest, "<item id=\"front\" href=\"{FRONT_FILE}\" media-type=\"application/xhtml+xml\"/>");
        spine.push_str("<itemref idref=\"front\"/>\n");
    }
    for b in &e.books {
        let _ = writeln!(manifest, "<item id=\"book-{0:02}\" href=\"{1}\" media-type=\"application/xhtml+xml\"/>", b.id, book_file(b));
        let _ = writeln!(spine, "<itemref idref=\"book-{:02}\"/>", b.id);
    }
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<package xmlns=\"http://www.idpf.org/2007/opf\" version=\"3.0\" unique-identifier=\"uid\" xml:lang=\"{ui}\">\n<metadata xmlns:dc=\"http://purl.org/dc/elements/1.1/\">\n<dc:identifier id=\"uid\">{id}</dc:identifier>\n<dc:title>{t}</dc:title>\n<dc:language>{lang}</dc:language>\n<dc:publisher>Socinus Studio</dc:publisher>\n<dc:source>{src}</dc:source>\n<dc:rights>{rights}</dc:rights>\n<dc:description>{kind}</dc:description>\n<meta property=\"dcterms:modified\">{MODIFIED}</meta>\n</metadata>\n<manifest>\n{manifest}</manifest>\n<spine>\n{spine}</spine>\n</package>\n",
        ui = e.lang.code(),
        id = esc(identifier),
        t = esc(&title),
        lang = esc(&e.meta.text_lang),
        src = esc(&e.meta.attribution),
        rights = esc(&format!("{} {}", e.meta.license, l["rights"])),
        kind = esc(l["kind"]),
    )
}

const CONTAINER: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<container version=\"1.0\" xmlns=\"urn:oasis:names:tc:opendocument:xmlns:container\">\n<rootfiles>\n<rootfile full-path=\"OEBPS/content.opf\" media-type=\"application/oebps-package+xml\"/>\n</rootfiles>\n</container>\n";

/// The files of the EPUB in container order (path, content).
pub fn files(e: &Edition) -> Vec<(String, String)> {
    let l = labels(e.lang);
    let text_lang = e.meta.text_lang.as_str();
    let mut docs: Vec<(String, String)> = vec![
        ("OEBPS/title.xhtml".into(), xhtml(e.lang.code(), &e.meta.title, &title_body(e))),
        ("OEBPS/nav.xhtml".into(), xhtml(e.lang.code(), l["contents"], &nav_body(e))),
    ];
    if !e.front.is_empty() {
        docs.push((format!("OEBPS/{FRONT_FILE}"), xhtml(text_lang, &e.meta.title, &front_body(e))));
    }
    for b in &e.books {
        docs.push((format!("OEBPS/{}", book_file(b)), xhtml(text_lang, &b.name, &book_body(e, b))));
    }
    let mut hash = Sha256::new();
    for (path, body) in &docs {
        hash.update(path.as_bytes());
        hash.update(body.as_bytes());
    }
    let digest = hex::encode(&hash.finalize()[..16]);
    let identifier = format!("urn:uuid:{}-{}-{}-{}-{}", &digest[0..8], &digest[8..12], &digest[12..16], &digest[16..20], &digest[20..32]);
    let mut out = vec![("OEBPS/content.opf".to_string(), opf(e, &identifier)), ("OEBPS/style.css".to_string(), CSS.to_string())];
    out.extend(docs);
    out
}

fn zip_err(e: impl std::fmt::Display) -> ContentError {
    ContentError::Other(format!("EPUB: {e}"))
}

/// Writes the EPUB. `progress` is called per file (`pack`); `false` cancels.
pub fn write(e: &Edition, progress: &mut Progress<'_>) -> Result<Vec<u8>> {
    let files = files(e);
    let total = files.len() as u64 + 2;
    let mut z = ZipWriter::new(Cursor::new(Vec::new()));
    let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored).last_modified_time(DateTime::default());
    let deflated = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated).last_modified_time(DateTime::default());
    z.start_file("mimetype", stored).map_err(zip_err)?;
    z.write_all(MIMETYPE.as_bytes()).map_err(zip_err)?;
    z.start_file("META-INF/container.xml", deflated).map_err(zip_err)?;
    z.write_all(CONTAINER.as_bytes()).map_err(zip_err)?;
    for (i, (path, body)) in files.iter().enumerate() {
        if !progress("pack", i as u64 + 2, total) {
            return Err(ContentError::Other(CANCELLED.into()));
        }
        z.start_file(path.as_str(), deflated).map_err(zip_err)?;
        z.write_all(body.as_bytes()).map_err(zip_err)?;
    }
    let bytes = z.finish().map_err(zip_err)?.into_inner();
    progress("pack", total, total);
    Ok(bytes)
}
