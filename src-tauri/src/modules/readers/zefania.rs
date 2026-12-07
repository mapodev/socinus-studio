//! Zefania XML: Bibles (`XMLBIBLE` › `BIBLEBOOK` › `CHAPTER` › `VERS`) and dictionaries
//! (`dictionary` › `item`). Streaming; Strong tags (`gr`, `GRAM` with `str`) attach their number
//! to the words inside, `STYLE` gives italics/emphasis/red letters, `NOTE` becomes a verse note,
//! `CAPTION` a heading, `BR` a line or paragraph break.

use std::path::Path;

use super::xml::{self, Ev};
use crate::modules::canon;
use crate::modules::markup::{parse_strong, plain_of, Style, VerseBuilder};
use crate::modules::rich::{Block, RichBuilder, Span};
use crate::modules::writer::{DictEntry, Meta, Sink};
use crate::modules::{ModuleError, Result};

pub fn probe(path: &Path) -> Result<Meta> {
    let mut p = xml::open(path)?;
    let mut meta = Meta::default();
    let mut root_title = String::new();
    let mut in_info = false;
    let mut seen = 0;
    while let Some(ev) = p.next()? {
        seen += 1;
        if seen > 20_000 {
            break;
        }
        match ev {
            Ev::Start { ref name, .. } if name.eq_ignore_ascii_case("XMLBIBLE") || name.eq_ignore_ascii_case("dictionary") => {
                root_title = ev.attr("biblename").or(ev.attr("dictionaryname")).unwrap_or("").to_string();
                if let Some(l) = ev.attr("lang") {
                    meta.lang = l.to_string();
                }
            }
            Ev::Start { ref name, .. } if name.eq_ignore_ascii_case("INFORMATION") => in_info = true,
            Ev::End { ref name } if name.eq_ignore_ascii_case("INFORMATION") => break,
            Ev::Start { ref name, .. } if in_info => {
                let n = name.to_ascii_lowercase();
                let text = plain_of(&p.text_until_end(name)?);
                match n.as_str() {
                    "title" => meta.title = text,
                    "language" => meta.lang = text,
                    "rights" => meta.license = text,
                    "description" => meta.description = text,
                    "creator" | "publisher" if meta.author.is_empty() => meta.author = text,
                    "identifier" => meta.short = text,
                    _ => {}
                }
            }
            Ev::Start { ref name, .. } if name.eq_ignore_ascii_case("BIBLEBOOK") || name.eq_ignore_ascii_case("item") => break,
            _ => {}
        }
    }
    if meta.title.is_empty() {
        meta.title = root_title;
    }
    if meta.short.chars().count() > 16 || meta.short.contains(char::is_whitespace) {
        meta.short.clear();
    }
    Ok(meta)
}

fn is(name: &str, want: &str) -> bool {
    name.eq_ignore_ascii_case(want)
}

/// Zefania book numbers above 66 are not standardised: resolved by name, else skipped.
fn zef_book(bnumber: Option<&str>, bname: Option<&str>, bsname: Option<&str>) -> Option<i64> {
    let n: Option<i64> = bnumber.and_then(|s| s.trim().parse().ok());
    match n {
        Some(n) if (1..=66).contains(&n) => Some(n),
        _ => bsname.and_then(canon::book_by_name).or_else(|| bname.and_then(canon::book_by_name)),
    }
}

pub fn read_bible(path: &Path, sink: &mut dyn Sink) -> Result<()> {
    let mut p = xml::open(path)?;
    let total = p.total;
    let mut book: Option<i64> = None;
    let mut chapter: i64 = 0;
    let mut pending_caption: Vec<String> = Vec::new();
    let mut verses = 0u64;
    while let Some(ev) = p.next()? {
        match ev {
            Ev::Start { ref name, .. } if is(name, "BIBLEBOOK") => {
                book = zef_book(ev.attr("bnumber"), ev.attr("bname"), ev.attr("bsname"));
                if let (Some(b), Some(n)) = (book, ev.attr("bname")) {
                    sink.book_name(b, n, ev.attr("bsname").unwrap_or(""));
                }
                if book.is_none() {
                    sink.skip(1);
                }
            }
            Ev::Start { ref name, .. } if is(name, "CHAPTER") => {
                chapter = ev.attr("cnumber").and_then(|s| s.trim().parse().ok()).unwrap_or(0);
                pending_caption.clear();
            }
            Ev::Start { ref name, .. } if is(name, "CAPTION") => {
                let t = plain_of(&p.text_until_end(name)?);
                if !t.is_empty() {
                    pending_caption.push(t);
                }
            }
            Ev::Start { ref name, .. } if is(name, "PROLOG") || is(name, "REMARK") || is(name, "XREF") || is(name, "MEDIA") => p.skip(name)?,
            Ev::Start { ref name, .. } if is(name, "VERS") => {
                let vnum: Option<i64> = ev.attr("vnumber").and_then(|s| s.trim().split(['-', ' ']).next().and_then(|x| x.parse().ok()));
                let mut b = VerseBuilder::new();
                for c in pending_caption.drain(..) {
                    b.heading(&c);
                }
                let testament = book.map(canon::testament_of).unwrap_or("OT");
                verse_body(&mut p, &mut b, testament)?;
                verses += 1;
                if verses % 1000 == 0 {
                    sink.progress(p.position(), total);
                }
                match (book, vnum) {
                    (Some(bk), Some(v)) if chapter > 0 => sink.verse(bk, chapter, v, b.finish())?,
                    _ => sink.skip(1),
                }
            }
            _ => {}
        }
    }
    if verses == 0 {
        return Err(ModuleError::new("empty", "no verses"));
    }
    Ok(())
}

fn style_of(ev: &Ev) -> Option<Style> {
    let fs = ev.attr("fs").unwrap_or("").to_ascii_lowercase();
    let css = ev.attr("css").unwrap_or("").to_ascii_lowercase().replace(' ', "");
    if css.contains("color:red") || css.contains("#ff0000") || fs.contains("red") {
        Some(Style::Red)
    } else if fs.contains("italic") || css.contains("italic") {
        Some(Style::Italic)
    } else if fs.contains("bold") || fs.contains("emphasis") || fs.contains("divinename") || css.contains("bold") {
        Some(Style::Emph)
    } else {
        None
    }
}

/// Reads the inside of `VERS` up to its end tag.
fn verse_body<R: std::io::BufRead>(p: &mut xml::Pull<R>, b: &mut VerseBuilder, testament: &str) -> Result<()> {
    // Stack of open elements with what they started: (name, style, strong span start + numbers).
    let mut stack: Vec<(String, Option<Style>, Option<(usize, Vec<(String, i64)>)>)> = Vec::new();
    while let Some(ev) = p.next()? {
        match ev {
            Ev::Text(t) => b.text(&t),
            Ev::Start { ref name, .. } => {
                let n = name.to_ascii_lowercase();
                match n.as_str() {
                    "note" | "remark" => {
                        let t = p.text_until_end(name)?;
                        b.note(&t);
                    }
                    "xref" | "media" => p.skip(name)?,
                    "gr" | "gram" => {
                        let nums: Vec<(String, i64)> = ev
                            .attr("str")
                            .unwrap_or("")
                            .split(|c: char| c.is_whitespace() || c == ',')
                            .filter_map(|s| parse_strong(s, testament))
                            .collect();
                        stack.push((n, None, Some((b.pos(), nums))));
                    }
                    "style" => {
                        let st = style_of(&ev);
                        if let Some(s) = st {
                            b.open(s);
                        }
                        stack.push((n, st, None));
                    }
                    "vers" => stack.push((n, None, None)),
                    _ => stack.push((n, None, None)),
                }
            }
            Ev::Empty { ref name, .. } => {
                if is(name, "BR") {
                    if ev.attr("art").is_some_and(|a| a.eq_ignore_ascii_case("x-p")) {
                        b.paragraph();
                    } else {
                        b.space();
                    }
                }
            }
            Ev::End { ref name } => {
                if is(name, "VERS") && !stack.iter().any(|(n, ..)| n == "vers") {
                    return Ok(());
                }
                if let Some(i) = stack.iter().rposition(|(n, ..)| n.eq_ignore_ascii_case(name)) {
                    let (_, style, strong) = stack.remove(i);
                    if let Some(s) = style {
                        b.close(s);
                    }
                    if let Some((start, nums)) = strong {
                        for (t, n) in nums {
                            b.strong_span(start, &t, n);
                        }
                    }
                }
            }
        }
    }
    Ok(())
}

pub fn read_dictionary(path: &Path, sink: &mut dyn Sink) -> Result<()> {
    let mut p = xml::open(path)?;
    let total = p.total;
    let mut count = 0u64;
    while let Some(ev) = p.next()? {
        let Ev::Start { ref name, .. } = ev else { continue };
        if !is(name, "item") {
            continue;
        }
        let id = ev.attr("id").unwrap_or("").to_string();
        let mut title = String::new();
        let mut translit = None;
        let mut rb = RichBuilder::new();
        let mut depth = 0usize;
        while let Some(inner) = p.next()? {
            match inner {
                Ev::Start { ref name, .. } => {
                    let n = name.to_ascii_lowercase();
                    match n.as_str() {
                        "title" => title = plain_of(&p.text_until_end(name)?),
                        "transliteration" => translit = Some(plain_of(&p.text_until_end(name)?)),
                        "pronunciation" => p.skip(name)?,
                        "strong_id" | "see" | "reflink" => {
                            let t = p.text_until_end(name)?;
                            rb.text(&format!(" {} ", plain_of(&t)));
                        }
                        "description" | "p" | "div" => {
                            rb.block("p");
                            depth += 1;
                        }
                        "b" | "strong" => rb.bold(true),
                        "i" | "em" => rb.italic(true),
                        "greek" | "hebrew" => {}
                        _ => {}
                    }
                }
                Ev::End { ref name } => {
                    let n = name.to_ascii_lowercase();
                    match n.as_str() {
                        "item" => break,
                        "b" | "strong" => rb.bold(false),
                        "i" | "em" => rb.italic(false),
                        "description" | "p" | "div" => {
                            depth = depth.saturating_sub(1);
                            rb.block("p");
                        }
                        _ => {}
                    }
                }
                Ev::Empty { ref name, .. } if is(name, "br") => rb.block("p"),
                Ev::Text(t) => {
                    if depth > 0 {
                        rb.text(&t);
                    }
                }
                _ => {}
            }
        }
        let body = rb.finish();
        let topic = if !id.trim().is_empty() { id.trim().to_string() } else { title.clone() };
        let mut blocks = body;
        if !title.is_empty() && title != topic {
            let mut all = vec![Block { k: "h3".into(), s: vec![Span { t: title.clone(), ..Span::default() }], ids: vec![] }];
            all.extend(blocks);
            blocks = all;
        }
        sink.dict(DictEntry { topic, lemma: Some(title).filter(|s| !s.is_empty()), translit, body: blocks })?;
        count += 1;
        if count % 1000 == 0 {
            sink.progress(p.position(), total);
        }
    }
    if count == 0 {
        return Err(ModuleError::new("empty", "no dictionary items"));
    }
    Ok(())
}
