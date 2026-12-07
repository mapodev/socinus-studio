//! OSIS XML Bibles: container verses (`<verse osisID>…</verse>`) and milestones
//! (`<verse sID/>…<verse eID/>`). `<w lemma="strong:…">` gives Strong numbers, `<transChange
//! type="added">` italics, `<q who="Jesus">` red letters (also as milestones), `<note>` notes,
//! `<title>` headings, `<p>`/`<milestone type="x-p">` paragraphs.

use std::path::Path;

use super::xml::{self, Ev};
use crate::modules::canon;
use crate::modules::markup::{parse_strong, plain_of, Style, VerseBuilder};
use crate::modules::writer::{Meta, Sink};
use crate::modules::{ModuleError, Result};

pub fn probe(path: &Path) -> Result<Meta> {
    let mut p = xml::open(path)?;
    let mut meta = Meta::default();
    let mut in_work = false;
    let mut n = 0;
    while let Some(ev) = p.next()? {
        n += 1;
        if n > 20_000 {
            break;
        }
        match ev {
            Ev::Start { ref name, .. } if name == "osisText" => {
                meta.short = ev.attr("osisIDWork").unwrap_or("").to_string();
                meta.lang = ev.attr("lang").unwrap_or("").to_string();
            }
            Ev::Start { ref name, .. } if name == "work" => in_work = meta.title.is_empty(),
            Ev::End { ref name } if name == "work" => in_work = false,
            Ev::End { ref name } if name == "header" => break,
            Ev::Start { ref name, .. } if in_work => {
                let field = name.clone();
                let text = plain_of(&p.text_until_end(name)?);
                match field.as_str() {
                    "title" => meta.title = text,
                    "rights" => meta.license = text,
                    "description" => meta.description = text,
                    "language" if meta.lang.is_empty() => meta.lang = text,
                    "creator" | "publisher" if meta.author.is_empty() => meta.author = text,
                    _ => {}
                }
            }
            Ev::Start { ref name, .. } | Ev::Empty { ref name, .. } if name == "verse" || name == "div" && ev.attr("type") == Some("book") => break,
            _ => {}
        }
    }
    Ok(meta)
}

/// `Gen.1.1` (first of a list) → (book, chapter, verse).
pub fn osis_ref(id: &str) -> Option<(i64, i64, i64)> {
    let first = id.split_whitespace().next()?;
    let first = first.rsplit(':').next()?;
    let mut parts = first.split('.');
    let book = canon::osis_book(parts.next()?)?;
    let chapter: i64 = parts.next()?.parse().ok()?;
    let verse: i64 = parts.next()?.split('!').next()?.parse().ok()?;
    Some((book, chapter, verse))
}

struct State {
    current: Option<((i64, i64, i64), VerseBuilder)>,
    pending_titles: Vec<String>,
    red_milestone: bool,
    /// A paragraph started between verses: the next verse opens it.
    para_next: bool,
    /// Open container elements: (name, style, strong (start, numbers)).
    stack: Vec<(String, Option<Style>, Option<(usize, Vec<(String, i64)>)>)>,
    count: u64,
}

impl State {
    fn end_verse(&mut self, sink: &mut dyn Sink) -> Result<()> {
        if let Some(((b, c, v), mut builder)) = self.current.take() {
            // Close container styles still open in this verse; they reopen in the next one.
            for (_, style, strong) in self.stack.iter_mut() {
                if let Some(s) = style {
                    builder.close(*s);
                }
                if let Some((start, nums)) = strong {
                    for (t, n) in nums.iter() {
                        builder.strong_span(*start, t, *n);
                    }
                    *start = 0;
                }
            }
            if self.red_milestone {
                builder.close(Style::Red);
            }
            sink.verse(b, c, v, builder.finish())?;
            self.count += 1;
        }
        Ok(())
    }

    fn start_verse(&mut self, at: (i64, i64, i64)) {
        let mut b = VerseBuilder::new();
        for t in self.pending_titles.drain(..) {
            b.heading(&t);
        }
        for (_, style, _) in &self.stack {
            if let Some(s) = style {
                b.open(*s);
            }
        }
        if self.red_milestone {
            b.open(Style::Red);
        }
        if std::mem::take(&mut self.para_next) {
            b.paragraph();
        }
        self.current = Some((at, b));
    }
}

pub fn read(path: &Path, sink: &mut dyn Sink) -> Result<()> {
    let mut p = xml::open(path)?;
    let total = p.total;
    let mut st = State { current: None, pending_titles: Vec::new(), red_milestone: false, para_next: false, stack: Vec::new(), count: 0 };
    while let Some(ev) = p.next()? {
        match ev {
            Ev::Text(t) => {
                if let Some((_, b)) = st.current.as_mut() {
                    b.text(&t);
                }
            }
            Ev::Start { ref name, .. } => match name.as_str() {
                "header" => p.skip(name)?,
                "verse" => {
                    st.end_verse(sink)?;
                    if let Some(at) = ev.attr("osisID").and_then(osis_ref) {
                        st.start_verse(at);
                        st.stack.push(("verse".into(), None, None));
                    } else {
                        sink.skip(1);
                    }
                }
                "title" => {
                    let t = plain_of(&p.text_until_end(name)?);
                    if t.is_empty() {
                        continue;
                    }
                    match st.current.as_mut() {
                        Some((_, b)) => b.heading(&t),
                        None => st.pending_titles.push(t),
                    }
                }
                "note" => {
                    let t = p.text_until_end(name)?;
                    if ev.attr("type") != Some("crossReference") {
                        if let Some((_, b)) = st.current.as_mut() {
                            b.note(&t);
                        }
                    }
                }
                "w" => {
                    let testament = st.current.as_ref().map(|((b, _, _), _)| canon::testament_of(*b)).unwrap_or("OT");
                    let nums: Vec<(String, i64)> = ev
                        .attr("lemma")
                        .unwrap_or("")
                        .split_whitespace()
                        .filter(|s| s.starts_with("strong:"))
                        .filter_map(|s| parse_strong(s, testament))
                        .collect();
                    let start = st.current.as_ref().map(|(_, b)| b.pos()).unwrap_or(0);
                    st.stack.push(("w".into(), None, Some((start, nums))));
                }
                "transChange" | "hi" | "q" | "divineName" => {
                    let style = match name.as_str() {
                        "transChange" => Some(Style::Italic),
                        "hi" => match ev.attr("type").unwrap_or("") {
                            "italic" => Some(Style::Italic),
                            "bold" | "emphasis" | "small-caps" => Some(Style::Emph),
                            _ => None,
                        },
                        "q" => (ev.attr("who") == Some("Jesus")).then_some(Style::Red),
                        _ => Some(Style::Emph),
                    };
                    if let (Some(s), Some((_, b))) = (style, st.current.as_mut()) {
                        b.open(s);
                    }
                    st.stack.push((name.clone(), style, None));
                }
                "p" => {
                    match st.current.as_mut() {
                        Some((_, b)) => b.paragraph(),
                        None => st.para_next = true,
                    }
                    st.stack.push((name.clone(), None, None));
                }
                "l" | "lg" => {
                    if let Some((_, b)) = st.current.as_mut() {
                        b.space();
                    }
                    st.stack.push((name.clone(), None, None));
                }
                _ => st.stack.push((name.clone(), None, None)),
            },
            Ev::Empty { ref name, .. } => match name.as_str() {
                "verse" => {
                    if ev.attr("eID").is_some() {
                        st.end_verse(sink)?;
                    } else if let Some(at) = ev.attr("osisID").and_then(osis_ref) {
                        st.end_verse(sink)?;
                        st.start_verse(at);
                    }
                }
                "q" if ev.attr("who") == Some("Jesus") || ev.attr("eID").is_some() => {
                    if ev.attr("sID").is_some() && ev.attr("who") == Some("Jesus") {
                        st.red_milestone = true;
                        if let Some((_, b)) = st.current.as_mut() {
                            b.open(Style::Red);
                        }
                    } else if ev.attr("eID").is_some() && st.red_milestone {
                        st.red_milestone = false;
                        if let Some((_, b)) = st.current.as_mut() {
                            b.close(Style::Red);
                        }
                    }
                }
                "milestone" if ev.attr("type").is_some_and(|t| t == "x-p" || t == "pb") => match st.current.as_mut() {
                    Some((_, b)) => b.paragraph(),
                    None => st.para_next = true,
                },
                "lb" => {
                    if let Some((_, b)) = st.current.as_mut() {
                        b.space();
                    }
                }
                _ => {}
            },
            Ev::End { ref name } => {
                if name == "verse" {
                    if let Some(i) = st.stack.iter().rposition(|(n, ..)| n == "verse") {
                        st.stack.truncate(i);
                    }
                    st.end_verse(sink)?;
                    if st.count % 1000 == 0 {
                        sink.progress(p.position(), total);
                    }
                    continue;
                }
                if let Some(i) = st.stack.iter().rposition(|(n, ..)| n == name) {
                    let (_, style, strong) = st.stack.remove(i);
                    if let Some((_, b)) = st.current.as_mut() {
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
                if name == "chapter" || name == "div" {
                    st.end_verse(sink)?;
                }
            }
        }
    }
    st.end_verse(sink)?;
    if st.count == 0 {
        return Err(ModuleError::new("empty", "no verses"));
    }
    Ok(())
}
