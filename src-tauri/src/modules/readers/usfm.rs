//! USFM Bibles (one or more files, one book per `\id`): chapters, verses, paragraphs and poetry
//! (`\p`, `\q1` …), headings (`\s1`, `\ms`, `\d`), footnotes (`\f … \f*`), Strong numbers in
//! `\w word|strong="H1234"\w*`, words of Jesus (`\wj`), added words (`\add`), emphasis.

use std::path::{Path, PathBuf};

use crate::modules::canon;
use crate::modules::markup::{parse_strong, Style, VerseBuilder};
use crate::modules::sniff::decode_text;
use crate::modules::writer::{Meta, Sink};
use crate::modules::{ModuleError, Result};

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum T {
    M(String),
    Text(String),
}

pub(crate) fn tokens(src: &str) -> Vec<T> {
    let mut out = Vec::new();
    let chars: Vec<char> = src.chars().collect();
    let mut i = 0;
    let mut text = String::new();
    while i < chars.len() {
        let c = chars[i];
        if c == '\\' && i + 1 < chars.len() && (chars[i + 1].is_ascii_alphabetic() || chars[i + 1] == '+') {
            let mut j = i + 1;
            if chars[j] == '+' {
                j += 1;
            }
            while j < chars.len() && (chars[j].is_ascii_alphanumeric() || chars[j] == '-') {
                j += 1;
            }
            let mut name: String = chars[i + 1..j].iter().collect();
            if j < chars.len() && chars[j] == '*' {
                name.push('*');
                j += 1;
            } else if j < chars.len() && chars[j].is_whitespace() {
                j += 1;
            }
            if !text.is_empty() {
                out.push(T::Text(std::mem::take(&mut text)));
            }
            out.push(T::M(name.trim_start_matches('+').to_string()));
            i = j;
            continue;
        }
        text.push(c);
        i += 1;
    }
    if !text.is_empty() {
        out.push(T::Text(text));
    }
    out
}

/// Largest USFM file (one book; the longest real ones are a few MB).
const MAX_BOOK: u64 = 64 * 1024 * 1024;

const SKIP_LINE: &[&str] = &[
    "ide", "rem", "sts", "toc1", "toc2", "toc3", "toca1", "toca2", "toca3", "mt", "mt1", "mt2", "mt3", "mt4", "mte", "mte1", "mte2", "imt", "imt1", "imt2",
    "is", "is1", "is2", "ip", "ipi", "im", "imi", "ipq", "imq", "ipr", "iq", "iq1", "iq2", "ib", "ili", "ili1", "ili2", "iot", "io", "io1", "io2", "ior",
    "iex", "ie", "cl", "cp", "cd", "usfm", "restore", "periph", "h1", "h2", "h3",
];
const HEADINGS: &[&str] = &["s", "s1", "s2", "s3", "s4", "ms", "ms1", "ms2", "mr", "sr", "r", "d", "sp", "qa"];
const PARAS: &[&str] = &[
    "p", "m", "pmo", "pm", "pmc", "pmr", "pi", "pi1", "pi2", "pi3", "mi", "nb", "pc", "pr", "ph", "ph1", "ph2", "q", "q1", "q2", "q3", "q4", "qr", "qc",
    "qm", "qm1", "qm2", "li", "li1", "li2", "li3", "lim", "b", "tr", "po", "cls",
];

fn style_of(m: &str) -> Option<Style> {
    match m {
        "add" | "it" | "tl" => Some(Style::Italic),
        "wj" => Some(Style::Red),
        "nd" | "bd" | "em" | "sc" | "bdit" | "qs" => Some(Style::Emph),
        _ => None,
    }
}

/// Text up to the end of the line in a text token (rest stays for the caller).
pub(crate) fn split_line(s: &str) -> (&str, &str) {
    match s.find('\n') {
        Some(p) => (&s[..p], &s[p..]),
        None => (s, ""),
    }
}

pub fn probe(files: &[PathBuf]) -> Result<Meta> {
    let mut meta = Meta::default();
    for f in files.iter().take(3) {
        let text = decode_text(&crate::modules::read_source(f, MAX_BOOK, "USFM book")?);
        let toks = tokens(&text);
        for (i, t) in toks.iter().enumerate() {
            if let T::M(m) = t {
                let next = match toks.get(i + 1) {
                    Some(T::Text(s)) => split_line(s).0.trim().to_string(),
                    _ => String::new(),
                };
                match m.as_str() {
                    "id" if meta.description.is_empty() => {
                        // `\id GEN Title text …` – the rest of the line often names the edition.
                        let rest: String = next.splitn(2, ' ').nth(1).unwrap_or("").trim().to_string();
                        if !rest.is_empty() {
                            meta.description = rest.clone();
                            if meta.title.is_empty() {
                                meta.title = rest;
                            }
                        }
                    }
                    "rem" if meta.license.is_empty() && next.to_ascii_lowercase().contains("copyright") => meta.license = next,
                    _ => {}
                }
            }
        }
    }
    Ok(meta)
}

struct Reader<'a> {
    sink: &'a mut dyn Sink,
    book: Option<i64>,
    chapter: i64,
    current: Option<(i64, VerseBuilder)>,
    pending_heads: Vec<String>,
    para_next: bool,
    styles: Vec<(String, Style)>,
    count: u64,
}

impl Reader<'_> {
    fn end_verse(&mut self) -> Result<()> {
        if let Some((v, mut b)) = self.current.take() {
            for (_, s) in &self.styles {
                b.close(*s);
            }
            match self.book {
                Some(book) if self.chapter > 0 => {
                    self.sink.verse(book, self.chapter, v, b.finish())?;
                    self.count += 1;
                }
                _ => self.sink.skip(1),
            }
        }
        Ok(())
    }

    fn text(&mut self, s: &str) {
        if let Some((_, b)) = self.current.as_mut() {
            b.text(s);
        }
    }

    fn para(&mut self) {
        match self.current.as_mut() {
            Some((_, b)) => b.paragraph(),
            None => self.para_next = true,
        }
    }
}

pub fn read(files: &[PathBuf], sink: &mut dyn Sink) -> Result<()> {
    let total = files.len() as u64;
    let mut r = Reader { sink, book: None, chapter: 0, current: None, pending_heads: Vec::new(), para_next: false, styles: Vec::new(), count: 0 };
    for (fi, f) in files.iter().enumerate() {
        read_file(f, &mut r)?;
        r.sink.progress(fi as u64 + 1, total);
    }
    if r.count == 0 {
        return Err(ModuleError::new("empty", "no verses"));
    }
    Ok(())
}

fn read_file(path: &Path, r: &mut Reader<'_>) -> Result<()> {
    let text = decode_text(&crate::modules::read_source(path, MAX_BOOK, "USFM book")?);
    let toks = tokens(&text);
    let mut i = 0;
    while i < toks.len() {
        match &toks[i] {
            T::Text(s) => r.text(s),
            T::M(m) => {
                let m = m.as_str();
                let rest_line = |i: usize| -> (String, String) {
                    match toks.get(i + 1) {
                        Some(T::Text(s)) => {
                            let (a, b) = split_line(s);
                            (a.trim().to_string(), b.to_string())
                        }
                        _ => (String::new(), String::new()),
                    }
                };
                match m {
                    "id" => {
                        r.end_verse()?;
                        let (line, _) = rest_line(i);
                        let code = line.split_whitespace().next().unwrap_or("");
                        r.book = canon::usfm_book(code);
                        r.chapter = 0;
                        if r.book.is_none() {
                            r.sink.skip(1);
                        }
                        i += 2;
                        continue;
                    }
                    "h" => {
                        let (line, _) = rest_line(i);
                        if let Some(b) = r.book {
                            r.sink.book_name(b, &line, "");
                        }
                        i += 2;
                        continue;
                    }
                    "c" => {
                        r.end_verse()?;
                        let (line, after) = rest_line(i);
                        r.chapter = line.split_whitespace().next().and_then(|s| s.parse().ok()).unwrap_or(0);
                        if !after.trim().is_empty() {
                            r.text(&after);
                        }
                        i += 2;
                        continue;
                    }
                    "v" => {
                        r.end_verse()?;
                        if let Some(T::Text(s)) = toks.get(i + 1) {
                            let s = s.trim_start();
                            let (num, rest) = s.split_at(s.find(char::is_whitespace).unwrap_or(s.len()));
                            let v: Option<i64> = num.split(['-', ',']).next().and_then(|x| x.trim_end_matches(|c: char| c.is_ascii_alphabetic()).parse().ok());
                            if let Some(v) = v {
                                let mut b = VerseBuilder::new();
                                for h in r.pending_heads.drain(..) {
                                    b.heading(&h);
                                }
                                if std::mem::take(&mut r.para_next) {
                                    b.paragraph();
                                }
                                for (_, st) in &r.styles {
                                    b.open(*st);
                                }
                                b.text(rest);
                                r.current = Some((v, b));
                            } else {
                                r.sink.skip(1);
                            }
                            i += 2;
                            continue;
                        }
                    }
                    "f" | "fe" | "ef" => {
                        // Footnote: text of \ft/\fq…, without the \fr reference and caller.
                        let mut j = i + 1;
                        let mut note = String::new();
                        let mut in_ref = false;
                        let mut first = true;
                        while j < toks.len() {
                            match &toks[j] {
                                T::M(x) if x == "f*" || x == "fe*" || x == "ef*" => break,
                                T::M(x) => in_ref = x == "fr" || x == "xo",
                                T::Text(s) => {
                                    let s = if first { s.trim_start().trim_start_matches(['+', '-', '?']).trim_start() } else { s.as_str() };
                                    if !in_ref {
                                        note.push_str(s);
                                    }
                                    first = false;
                                }
                            }
                            j += 1;
                        }
                        if let Some((_, b)) = r.current.as_mut() {
                            b.note(&note);
                        }
                        i = j + 1;
                        continue;
                    }
                    "x" | "fig" | "ex" => {
                        let end = format!("{m}*");
                        let mut j = i + 1;
                        while j < toks.len() && toks[j] != T::M(end.clone()) {
                            j += 1;
                        }
                        i = j + 1;
                        continue;
                    }
                    "w" => {
                        let mut j = i + 1;
                        let mut content = String::new();
                        while j < toks.len() {
                            match &toks[j] {
                                T::M(x) if x == "w*" => break,
                                T::Text(s) => content.push_str(s),
                                _ => {}
                            }
                            j += 1;
                        }
                        let (word, attrs) = content.split_once('|').unwrap_or((content.as_str(), ""));
                        let testament = r.book.map(canon::testament_of).unwrap_or("OT");
                        let nums: Vec<(String, i64)> = attr_value(attrs, "strong")
                            .unwrap_or_default()
                            .split(',')
                            .filter_map(|s| parse_strong(s, testament))
                            .collect();
                        if let Some((_, b)) = r.current.as_mut() {
                            let start = b.pos();
                            b.text(word);
                            for (t, n) in nums {
                                b.strong_span(start, &t, n);
                            }
                        }
                        i = j + 1;
                        continue;
                    }
                    _ => {
                        if let Some(s) = m.strip_suffix('*') {
                            if let Some(pos) = r.styles.iter().rposition(|(n, _)| n == s) {
                                let (_, st) = r.styles.remove(pos);
                                if let Some((_, b)) = r.current.as_mut() {
                                    b.close(st);
                                }
                            }
                        } else if let Some(st) = style_of(m) {
                            r.styles.push((m.to_string(), st));
                            if let Some((_, b)) = r.current.as_mut() {
                                b.open(st);
                            }
                        } else if HEADINGS.contains(&m) {
                            let (line, after) = rest_line(i);
                            if !line.is_empty() {
                                match r.current.as_mut() {
                                    Some((_, b)) if m != "d" => b.heading(&line),
                                    _ => {
                                        r.end_verse()?;
                                        r.pending_heads.push(line);
                                    }
                                }
                            }
                            if !after.trim().is_empty() {
                                r.text(&after);
                            }
                            i += 2;
                            continue;
                        } else if SKIP_LINE.contains(&m) {
                            let (_, after) = rest_line(i);
                            if !after.trim().is_empty() {
                                r.text(&after);
                            }
                            i += 2;
                            continue;
                        } else if PARAS.contains(&m) {
                            r.para();
                        }
                    }
                }
            }
        }
        i += 1;
    }
    r.end_verse()?;
    Ok(())
}

pub(crate) fn attr_value(attrs: &str, key: &str) -> Option<String> {
    let lower = attrs.to_ascii_lowercase();
    let at = lower.find(&format!("{key}="))?;
    let rest = &attrs[at + key.len() + 1..];
    let rest = rest.trim_start_matches('"');
    Some(rest.split('"').next().unwrap_or("").to_string())
}
