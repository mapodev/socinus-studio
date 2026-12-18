//! Rich text of commentaries, dictionaries, devotionals and personal books: a small, safe block
//! model the UI renders itself (never HTML). Converters from HTML (MyBible, theWord, EPUB),
//! RTF (e-Sword), Markdown and plain text.
//!
//! JSON shape (`body` columns): `[{"k":"p","s":[{"t":"text","b":true,"r":[43003016,43003016]}]}]`
//! with block kinds `p`, `h1`–`h3`, `li`, `q` (quotation), `hr`, and span flags `b`, `i`, `u`,
//! `sup`, `red`, plus links `r` (Bible range as canon IDs), `g` (Strong number `H1234`/`G3056`)
//! and `a` (anchor inside the same book).

use serde::{Deserialize, Serialize};

use super::markup::{attr, collapse, decode_entities, hygiene, lex, Tok};

fn is_false(b: &bool) -> bool {
    !*b
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Span {
    pub t: String,
    #[serde(default, skip_serializing_if = "is_false")]
    pub b: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub i: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub u: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub sup: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub red: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub r: Option<[i64; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub g: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub a: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Block {
    pub k: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub s: Vec<Span>,
    /// Anchors (EPUB `id` attributes) that point into this block.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub ids: Vec<String>,
}

/// Where a link in the source points.
#[derive(Debug, Clone, PartialEq)]
pub enum Link {
    Bible(i64, i64),
    Strong(String),
    Anchor(String),
}

/// Longest body kept per entry (characters); longer entries are cut and counted.
pub const MAX_BODY_CHARS: usize = 400_000;
/// Longest whole document read from one flat file (DOCX, ODT, HTML, about 20,000 pages) before
/// it is split into sections of at most [`MAX_BODY_CHARS`]; longer documents are cut and counted.
pub const MAX_DOCUMENT_CHARS: usize = 40_000_000;

#[derive(Default, Clone, Copy)]
struct Fmt {
    b: u8,
    i: u8,
    u: u8,
    sup: u8,
    red: u8,
}

pub struct RichBuilder {
    blocks: Vec<Block>,
    kind: String,
    spans: Vec<Span>,
    ids: Vec<String>,
    fmt: Fmt,
    link: Option<Link>,
    space: bool,
    chars: usize,
    limit: usize,
    pub truncated: bool,
}

impl Default for RichBuilder {
    fn default() -> Self {
        RichBuilder::new()
    }
}

impl RichBuilder {
    /// A builder for one entry ([`MAX_BODY_CHARS`]).
    pub fn new() -> RichBuilder {
        RichBuilder::with_limit(MAX_BODY_CHARS)
    }

    /// A builder that keeps up to `limit` characters (whole documents that are split afterwards).
    pub fn with_limit(limit: usize) -> RichBuilder {
        RichBuilder { blocks: Vec::new(), kind: "p".into(), spans: Vec::new(), ids: Vec::new(), fmt: Fmt::default(), link: None, space: false, chars: 0, limit, truncated: false }
    }

    /// Ends the current block and starts one of `kind`.
    pub fn block(&mut self, kind: &str) {
        self.flush();
        self.kind = kind.to_string();
    }

    fn flush(&mut self) {
        let spans = std::mem::take(&mut self.spans);
        let ids = std::mem::take(&mut self.ids);
        let has_text = spans.iter().any(|s| !s.t.trim().is_empty());
        if has_text || self.kind == "hr" {
            let mut spans = spans;
            if let Some(last) = spans.last_mut() {
                let trimmed = last.t.trim_end().len();
                last.t.truncate(trimmed);
            }
            self.blocks.push(Block { k: self.kind.clone(), s: spans, ids });
        } else if !ids.is_empty() {
            // Anchor without text: keep it for the next block.
            self.ids = ids;
        }
        self.kind = "p".into();
        self.space = false;
    }

    pub fn anchor(&mut self, id: &str) {
        if !id.is_empty() && self.ids.len() < 64 {
            self.ids.push(id.to_string());
        }
    }

    pub fn text(&mut self, s: &str) {
        if self.chars >= self.limit {
            self.truncated = true;
            return;
        }
        let s = hygiene(s);
        let mut piece = String::new();
        for c in s.chars() {
            // Soft hyphens and word joiners are invisible break hints; inside a word they would
            // split it for search and reference detection ("Rö\u{ad}mer 8,28").
            if matches!(c, '\u{ad}' | '\u{2060}') {
                continue;
            }
            if c.is_whitespace() {
                self.space = true;
                continue;
            }
            if self.space && !piece.is_empty() {
                piece.push(' ');
            } else if self.space && !self.spans.is_empty() {
                // A space between spans stays outside links: links render as buttons, which
                // swallow their own leading and trailing spaces.
                let last_linked = self.spans.last().is_some_and(|l| l.r.is_some() || l.g.is_some() || l.a.is_some());
                if self.link.is_none() {
                    piece.push(' ');
                } else if !last_linked {
                    if let Some(last) = self.spans.last_mut() {
                        last.t.push(' ');
                    }
                } else {
                    self.spans.push(Span { t: " ".into(), ..Span::default() });
                }
            }
            self.space = false;
            piece.push(c);
        }
        // Trailing whitespace stays pending in `space`.
        if piece.is_empty() {
            return;
        }
        self.chars += piece.chars().count();
        let f = self.fmt;
        let span = Span {
            t: piece,
            b: f.b > 0,
            i: f.i > 0,
            u: f.u > 0,
            sup: f.sup > 0,
            red: f.red > 0,
            r: match &self.link {
                Some(Link::Bible(a, b)) => Some([*a, *b]),
                _ => None,
            },
            g: match &self.link {
                Some(Link::Strong(g)) => Some(g.clone()),
                _ => None,
            },
            a: match &self.link {
                Some(Link::Anchor(a)) => Some(a.clone()),
                _ => None,
            },
        };
        if let Some(last) = self.spans.last_mut() {
            let same = last.b == span.b && last.i == span.i && last.u == span.u && last.sup == span.sup && last.red == span.red && last.r == span.r && last.g == span.g && last.a == span.a;
            if same {
                last.t.push_str(&span.t);
                return;
            }
        }
        self.spans.push(span);
    }

    pub fn set_link(&mut self, link: Option<Link>) {
        self.link = link;
    }

    fn style(&mut self, name: &str, on: bool) {
        let f = &mut self.fmt;
        let slot = match name {
            "b" => &mut f.b,
            "i" => &mut f.i,
            "u" => &mut f.u,
            "sup" => &mut f.sup,
            "red" => &mut f.red,
            _ => return,
        };
        if on {
            *slot = slot.saturating_add(1);
        } else {
            *slot = slot.saturating_sub(1);
        }
    }

    pub fn bold(&mut self, on: bool) {
        self.style("b", on)
    }
    pub fn italic(&mut self, on: bool) {
        self.style("i", on)
    }
    pub fn underline(&mut self, on: bool) {
        self.style("u", on)
    }
    pub fn sup(&mut self, on: bool) {
        self.style("sup", on)
    }
    pub fn red(&mut self, on: bool) {
        self.style("red", on)
    }

    /// Blocks completed so far (the block in progress is not counted).
    pub fn blocks_done(&self) -> usize {
        self.blocks.len()
    }

    pub fn finish(mut self) -> Vec<Block> {
        self.flush();
        self.blocks
    }
}

/// The text of an ATX heading after its opening hashes: closing hashes ("## Title ##") are no
/// text, a hash glued to a word ("C#") is.
pub fn heading_text(rest: &str) -> &str {
    let full = rest.trim();
    let bare = full.trim_end_matches('#');
    if bare.is_empty() || bare.ends_with(' ') {
        bare.trim_end()
    } else {
        full
    }
}

/// Plain text of blocks (index and previews), one block per line.
pub fn plain(blocks: &[Block]) -> String {
    let mut out = String::new();
    for b in blocks {
        let line: String = b.s.iter().map(|s| s.t.as_str()).collect();
        if !line.is_empty() {
            if !out.is_empty() {
                out.push('\n');
            }
            out.push_str(&line);
        }
    }
    out
}

/// A footnote or endnote marker: superscript and short, made of digits or note signs ("1", "12",
/// "*", "†", "1,2") or one letter ("a"). Its text is glued to the word before it ("Kol 2,16¹"),
/// so reference detection and the full-text index read it as a separator, not as part of the word.
pub fn is_note_marker(s: &Span) -> bool {
    let t = s.t.trim();
    let n = t.chars().count();
    s.sup
        && (1..=6).contains(&n)
        && (t.chars().all(|c| c.is_ascii_digit() || matches!(c, '*' | '†' | '‡' | ',' | '-' | '–' | '[' | ']' | '(' | ')')) || (n == 1 && t.chars().all(char::is_alphabetic)))
}

/// Plain text for the full-text index and snippets: like [`plain`], but note markers stand apart
/// from the word they follow ("Einleitung¹" is indexed as "Einleitung 1", so "Einleitung" finds it).
pub fn plain_for_index(blocks: &[Block]) -> String {
    let mut out = String::new();
    for b in blocks {
        let mut line = String::new();
        let mut after_marker = false;
        for s in &b.s {
            let glued = |line: &str, next: &str| line.ends_with(char::is_alphanumeric) && next.starts_with(char::is_alphanumeric);
            if is_note_marker(s) {
                if glued(&line, s.t.trim_start()) {
                    line.push(' ');
                }
                line.push_str(&s.t);
                after_marker = true;
                continue;
            }
            if after_marker && glued(&line, &s.t) {
                line.push(' ');
            }
            after_marker = false;
            line.push_str(&s.t);
        }
        let line = line.trim();
        if !line.is_empty() {
            if !out.is_empty() {
                out.push('\n');
            }
            out.push_str(line);
        }
    }
    out
}

pub fn to_json(blocks: &[Block]) -> String {
    serde_json::to_string(blocks).unwrap_or_else(|_| "[]".into())
}

// ---------------------------------------------------------------------------------------------
// HTML

fn block_kind(name: &str) -> Option<&'static str> {
    Some(match name {
        "p" | "div" | "section" | "article" | "tr" | "dt" | "dd" | "center" | "table" | "body" | "figure" | "aside" => "p",
        "h1" => "h1",
        "h2" => "h2",
        "h3" | "h4" | "h5" | "h6" => "h3",
        "li" => "li",
        "blockquote" => "q",
        _ => return None,
    })
}

/// Converts HTML (or HTML-like markup) to blocks of one entry. `link` resolves `href` values.
pub fn html_to_rich(raw: &str, link: &dyn Fn(&str) -> Option<Link>) -> (Vec<Block>, bool) {
    html_to_rich_limited(raw, link, MAX_BODY_CHARS)
}

/// [`html_to_rich`] keeping up to `limit` characters (a whole page that is split afterwards).
pub fn html_to_rich_limited(raw: &str, link: &dyn Fn(&str) -> Option<Link>, limit: usize) -> (Vec<Block>, bool) {
    let (blocks, truncated, _) = html_to_rich_tables(raw, link, limit);
    (blocks, truncated)
}

/// [`html_to_rich_limited`] that also tells which blocks hold text of a table (a bold table head
/// is no heading of the page).
pub fn html_to_rich_tables(raw: &str, link: &dyn Fn(&str) -> Option<Link>, limit: usize) -> (Vec<Block>, bool, std::collections::HashSet<usize>) {
    let mut rb = RichBuilder::with_limit(limit);
    let toks = lex(raw);
    let mut in_table = std::collections::HashSet::new();
    let mut table_depth = 0usize;
    let mut note_link = false;
    let mut skip_depth = 0usize;
    let mut skip_name = String::new();
    for tok in toks {
        match tok {
            Tok::Text(s) => {
                if skip_depth == 0 {
                    rb.text(&decode_entities(s));
                    if table_depth > 0 && !s.trim().is_empty() {
                        in_table.insert(rb.blocks_done());
                    }
                }
            }
            Tok::Tag { name, close, empty, attrs } => {
                let name = name.to_ascii_lowercase();
                if skip_depth == 0 && name == "table" && !empty {
                    table_depth = if close { table_depth.saturating_sub(1) } else { table_depth + 1 };
                }
                if skip_depth > 0 {
                    if name == skip_name {
                        if close {
                            skip_depth -= 1;
                        } else if !empty {
                            skip_depth += 1;
                        }
                    }
                    continue;
                }
                if !close {
                    let id = attr(attrs, "id");
                    if let Some(id) = &id {
                        rb.anchor(id);
                    }
                    // Word's "Save as Web Page" names its note targets (`<a name="_ftn1">`).
                    if let Some(n) = attr(attrs, "name").filter(|n| name == "a" && id.as_ref() != Some(n)) {
                        rb.anchor(&n);
                    }
                }
                match name.as_str() {
                    "script" | "style" | "head" | "title" | "svg" | "math" if !close && !empty => {
                        skip_depth = 1;
                        skip_name = name.clone();
                    }
                    "br" => rb.text(" "),
                    "hr" => {
                        rb.block("hr");
                        rb.block("p");
                    }
                    "b" | "strong" | "th" => rb.bold(!close && !empty),
                    "i" | "em" | "cite" | "var" => rb.italic(!close && !empty),
                    "u" | "ins" => rb.underline(!close && !empty),
                    "sup" => rb.sup(!close && !empty),
                    "a" => {
                        if close {
                            rb.set_link(None);
                            if note_link {
                                rb.sup(false);
                                note_link = false;
                            }
                        } else if !empty {
                            rb.set_link(attr(attrs, "href").and_then(|h| link(&h)));
                            // A note marker styled by CSS only (EPUB, Word HTML) is superscript.
                            if !note_link && is_note_link(attrs) {
                                rb.sup(true);
                                note_link = true;
                            }
                        }
                    }
                    "font" | "span" => {
                        let red = attr(attrs, "color").is_some_and(|c| is_red(&c))
                            || attr(attrs, "style").is_some_and(|s| s.to_ascii_lowercase().replace(' ', "").contains("color:red"));
                        if red && !close && !empty {
                            rb.red(true);
                        }
                        if close {
                            rb.red(false);
                        }
                    }
                    "td" => rb.text(" "),
                    other => {
                        if let Some(kind) = block_kind(other) {
                            if close {
                                rb.block("p");
                            } else {
                                rb.block(kind);
                            }
                        }
                    }
                }
            }
        }
    }
    let truncated = rb.truncated;
    (rb.finish(), truncated, in_table)
}

/// A link to a footnote or endnote, whose text is the note marker: marked as one (EPUB
/// `epub:type="noteref"`, `role="doc-noteref"`, a note class of pandoc, Project Gutenberg or Word)
/// or pointing to a note (`#fn1`, `#_ftn1`, `#Footnote_1`, `#cite_note-1`, `ch2.xhtml#note-3`).
fn is_note_link(attrs: &str) -> bool {
    let has = |key: &str, words: &[&str]| attr(attrs, key).is_some_and(|v| v.to_ascii_lowercase().split_whitespace().any(|x| words.contains(&x)));
    if has("epub:type", &["noteref"]) || has("role", &["doc-noteref"]) || has("class", &["noteref", "footnote-ref", "fnanchor", "footnoteref", "msofootnotereference", "msoendnotereference"]) {
        return true;
    }
    let href = attr(attrs, "href").unwrap_or_default().to_ascii_lowercase();
    let Some((_, frag)) = href.split_once('#') else { return false };
    ["cite_note", "footnote", "endnote", "_ftn", "_edn", "note", "fn"].iter().any(|p| {
        frag.strip_prefix(p).is_some_and(|rest| rest.trim_start_matches(['_', '-']).starts_with(|c: char| c.is_ascii_digit()))
    })
}

fn is_red(c: &str) -> bool {
    let c = c.trim().to_ascii_lowercase();
    c == "red" || c == "#ff0000" || c == "#f00" || c == "#c00000" || c == "#cc0000"
}

// ---------------------------------------------------------------------------------------------
// RTF (e-Sword)

/// Converts the RTF fragments of e-Sword modules to blocks: groups, bold/italic/underline,
/// superscript, paragraphs, `\'hh` (Windows-1252) and `\uN` characters. Destinations
/// (`{\*…}`, font and colour tables) are skipped.
pub fn rtf_to_rich(raw: &str) -> Vec<Block> {
    let mut rb = RichBuilder::new();
    rtf_walk(raw, &mut |ev| match ev {
        RtfEvent::Text(t) => rb.text(&t),
        RtfEvent::Par => rb.block("p"),
        RtfEvent::Bold(on) => rb.bold(on),
        RtfEvent::Italic(on) => rb.italic(on),
        RtfEvent::Underline(on) => rb.underline(on),
        RtfEvent::Super(on) => rb.sup(on),
        RtfEvent::GroupEnd(f) => {
            // Restore the formatting of the enclosing group.
            rb.fmt = Fmt { b: f.b as u8, i: f.i as u8, u: f.u as u8, sup: f.sup as u8, red: 0 };
        }
    });
    rb.finish()
}

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct RtfFmt {
    pub b: bool,
    pub i: bool,
    pub u: bool,
    pub sup: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub enum RtfEvent {
    Text(String),
    Par,
    Bold(bool),
    Italic(bool),
    Underline(bool),
    Super(bool),
    /// A group closed; formatting returns to the given state.
    GroupEnd(RtfFmt),
}

const CP1252_HIGH: [char; 32] = [
    '€', '\u{81}', '‚', 'ƒ', '„', '…', '†', '‡', 'ˆ', '‰', 'Š', '‹', 'Œ', '\u{8d}', 'Ž', '\u{8f}', '\u{90}', '‘', '’', '“', '”', '•', '–', '—', '˜', '™', 'š', '›', 'œ', '\u{9d}', 'ž', 'Ÿ',
];

pub fn cp1252(b: u8) -> char {
    if (0x80..0xA0).contains(&b) {
        CP1252_HIGH[(b - 0x80) as usize]
    } else {
        b as char
    }
}

/// Walks RTF and reports text and formatting changes.
pub fn rtf_walk(raw: &str, on: &mut dyn FnMut(RtfEvent)) {
    let chars: Vec<char> = raw.chars().collect();
    let mut i = 0;
    let mut stack: Vec<(RtfFmt, bool)> = Vec::new();
    let mut fmt = RtfFmt::default();
    let mut skip = false;
    let mut uc_skip = 1usize;
    let mut text = String::new();
    let flush = |text: &mut String, on: &mut dyn FnMut(RtfEvent)| {
        if !text.is_empty() {
            on(RtfEvent::Text(std::mem::take(text)));
        }
    };
    while i < chars.len() {
        let c = chars[i];
        match c {
            '{' => {
                flush(&mut text, on);
                stack.push((fmt, skip));
                if stack.len() > 64 {
                    return;
                }
                if chars.get(i + 1) == Some(&'\\') && chars.get(i + 2) == Some(&'*') {
                    skip = true;
                }
                i += 1;
            }
            '}' => {
                flush(&mut text, on);
                if let Some((f, s)) = stack.pop() {
                    if f != fmt && !skip {
                        on(RtfEvent::GroupEnd(f));
                    }
                    fmt = f;
                    skip = s;
                }
                i += 1;
            }
            '\\' => {
                let next = chars.get(i + 1).copied().unwrap_or(' ');
                if next == '\\' || next == '{' || next == '}' {
                    if !skip {
                        text.push(next);
                    }
                    i += 2;
                    continue;
                }
                if next == '\'' {
                    let hex: String = chars.iter().skip(i + 2).take(2).collect();
                    if let Ok(b) = u8::from_str_radix(&hex, 16) {
                        if !skip {
                            text.push(cp1252(b));
                        }
                    }
                    i += 4;
                    continue;
                }
                if next == '~' {
                    if !skip {
                        text.push('\u{a0}');
                    }
                    i += 2;
                    continue;
                }
                if !next.is_ascii_alphabetic() {
                    i += 2;
                    continue;
                }
                let mut j = i + 1;
                while j < chars.len() && chars[j].is_ascii_alphabetic() {
                    j += 1;
                }
                let word: String = chars[i + 1..j].iter().collect();
                let mut k = j;
                if k < chars.len() && (chars[k] == '-' || chars[k].is_ascii_digit()) {
                    k += 1;
                    while k < chars.len() && chars[k].is_ascii_digit() {
                        k += 1;
                    }
                }
                let num: Option<i64> = chars[j..k].iter().collect::<String>().parse().ok();
                if k < chars.len() && chars[k] == ' ' {
                    k += 1;
                }
                i = k;
                if skip {
                    continue;
                }
                let flag = num != Some(0);
                match word.as_str() {
                    "fonttbl" | "colortbl" | "stylesheet" | "info" | "pict" | "header" | "footer" => skip = true,
                    "par" | "sect" | "page" => {
                        flush(&mut text, on);
                        on(RtfEvent::Par);
                    }
                    "line" | "tab" => text.push(' '),
                    "b" => {
                        flush(&mut text, on);
                        fmt.b = flag;
                        on(RtfEvent::Bold(flag));
                    }
                    "i" => {
                        flush(&mut text, on);
                        fmt.i = flag;
                        on(RtfEvent::Italic(flag));
                    }
                    "ul" => {
                        flush(&mut text, on);
                        fmt.u = flag;
                        on(RtfEvent::Underline(flag));
                    }
                    "ulnone" => {
                        flush(&mut text, on);
                        fmt.u = false;
                        on(RtfEvent::Underline(false));
                    }
                    "super" | "up" => {
                        flush(&mut text, on);
                        fmt.sup = true;
                        on(RtfEvent::Super(true));
                    }
                    "nosupersub" | "sub" | "dn" => {
                        flush(&mut text, on);
                        fmt.sup = false;
                        on(RtfEvent::Super(false));
                    }
                    "plain" => {
                        flush(&mut text, on);
                        fmt = RtfFmt::default();
                        on(RtfEvent::GroupEnd(fmt));
                    }
                    "uc" => uc_skip = num.unwrap_or(1).clamp(0, 4) as usize,
                    "u" => {
                        if let Some(n) = num {
                            let cp = if n < 0 { (n + 65536) as u32 } else { n as u32 };
                            if let Some(ch) = char::from_u32(cp) {
                                text.push(ch);
                            }
                            // Skip the fallback characters.
                            let mut left = uc_skip;
                            while left > 0 && i < chars.len() {
                                if chars[i] == '\\' && chars.get(i + 1) == Some(&'\'') {
                                    i += 4;
                                } else if chars[i] == '{' || chars[i] == '}' {
                                    break;
                                } else {
                                    i += 1;
                                }
                                left -= 1;
                            }
                        }
                    }
                    _ => {}
                }
            }
            '\r' | '\n' => i += 1,
            _ => {
                if !skip {
                    text.push(c);
                }
                i += 1;
            }
        }
    }
    flush(&mut text, on);
}

// ---------------------------------------------------------------------------------------------
// Markdown and plain text

/// The next `ch` at or after a position, remembered between calls: a line full of unclosed
/// brackets is scanned once, not once per bracket (quadratic on a crafted file).
struct NextOf {
    ch: char,
    /// No `ch` in `start..at`; `at` is the next one (the line's length: none).
    start: usize,
    at: usize,
}

impl NextOf {
    fn new(ch: char) -> NextOf {
        NextOf { ch, start: usize::MAX, at: 0 }
    }

    fn find(&mut self, chars: &[char], from: usize) -> Option<usize> {
        if !(self.start <= from && from <= self.at) {
            self.start = from;
            self.at = chars[from..].iter().position(|&c| c == self.ch).map_or(chars.len(), |p| from + p);
        }
        (self.at < chars.len()).then_some(self.at)
    }
}

fn md_inline(rb: &mut RichBuilder, line: &str) {
    let chars: Vec<char> = line.chars().collect();
    let (mut next_bracket, mut next_paren) = (NextOf::new(']'), NextOf::new(')'));
    let mut i = 0;
    let mut buf = String::new();
    let (mut bold, mut ital) = (false, false);
    let flush = |rb: &mut RichBuilder, buf: &mut String| {
        if !buf.is_empty() {
            rb.text(buf);
            buf.clear();
        }
    };
    while i < chars.len() {
        let c = chars[i];
        if (c == '*' || c == '_') && chars.get(i + 1) == Some(&c) {
            flush(rb, &mut buf);
            bold = !bold;
            rb.bold(bold);
            i += 2;
            continue;
        }
        if c == '*' || (c == '_' && (i == 0 || !chars[i - 1].is_alphanumeric())) || (c == '_' && ital) {
            flush(rb, &mut buf);
            ital = !ital;
            rb.italic(ital);
            i += 1;
            continue;
        }
        if c == '`' {
            i += 1;
            continue;
        }
        if c == '[' {
            if let Some(close) = next_bracket.find(&chars, i) {
                if chars.get(close + 1) == Some(&'(') {
                    if let Some(end) = next_paren.find(&chars, close) {
                        buf.extend(&chars[i + 1..close]);
                        i = end + 1;
                        continue;
                    }
                }
            }
        }
        if c == '\\' && i + 1 < chars.len() {
            buf.push(chars[i + 1]);
            i += 2;
            continue;
        }
        buf.push(c);
        i += 1;
    }
    flush(rb, &mut buf);
    if bold {
        rb.bold(false);
    }
    if ital {
        rb.italic(false);
    }
}

/// One Markdown section: blocks of its body (headings inside the section become `h3`).
pub fn markdown_to_rich(text: &str) -> Vec<Block> {
    let mut rb = RichBuilder::new();
    let mut in_para = false;
    for line in text.lines() {
        let t = line.trim_end();
        let trimmed = t.trim_start();
        if trimmed.is_empty() {
            rb.block("p");
            in_para = false;
            continue;
        }
        if trimmed.starts_with("```") {
            continue;
        }
        if trimmed.chars().all(|c| c == '-' || c == '*' || c == '_') && trimmed.len() >= 3 {
            rb.block("hr");
            rb.block("p");
            in_para = false;
            continue;
        }
        let hashes = trimmed.chars().take_while(|&c| c == '#').count();
        if (1..=6).contains(&hashes) && trimmed[hashes..].starts_with(' ') {
            rb.block(match hashes {
                1 => "h1",
                2 => "h2",
                _ => "h3",
            });
            md_inline(&mut rb, heading_text(&trimmed[hashes..]));
            rb.block("p");
            in_para = false;
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("> ") {
            rb.block("q");
            md_inline(&mut rb, rest);
            rb.block("p");
            in_para = false;
            continue;
        }
        let list = ["- ", "* ", "+ "].iter().find_map(|p| trimmed.strip_prefix(p)).or_else(|| {
            let digits = trimmed.chars().take_while(|c| c.is_ascii_digit()).count();
            (digits > 0 && trimmed[digits..].starts_with(". ")).then(|| &trimmed[digits + 2..])
        });
        if let Some(rest) = list {
            rb.block("li");
            md_inline(&mut rb, rest);
            rb.block("p");
            in_para = false;
            continue;
        }
        if in_para {
            rb.text(" ");
        }
        md_inline(&mut rb, trimmed);
        in_para = true;
    }
    rb.finish()
}

/// Plain text: paragraphs at blank lines.
pub fn text_to_rich(text: &str) -> Vec<Block> {
    let mut rb = RichBuilder::new();
    for para in text.split("\n\n") {
        let p = collapse(para);
        if !p.is_empty() {
            rb.block("p");
            rb.text(&p);
        }
    }
    rb.finish()
}

#[cfg(test)]
mod md_tests {
    use super::*;

    fn text_of(md: &str) -> String {
        plain(&markdown_to_rich(md))
    }

    #[test]
    fn markdown_links_keep_their_label() {
        assert_eq!(text_of("See [Romans 8](https://x.y/r) and [John](j) here."), "See Romans 8 and John here.");
        assert_eq!(text_of("A [note] (none) and [open"), "A [note] (none) and [open");
        assert_eq!(text_of("[a](b [c](d) end"), "a end");
    }

    /// Security review 0.4.0: unclosed brackets and links without their closing parenthesis are
    /// looked up once per line, not once per bracket (quadratic on a crafted line).
    #[test]
    fn unclosed_brackets_are_linear() {
        let started = std::time::Instant::now();
        let brackets = "[".repeat(200_000);
        let links = "[](".repeat(100_000);
        let _ = markdown_to_rich(&brackets);
        let _ = markdown_to_rich(&links);
        let bound = if cfg!(debug_assertions) { 20.0 } else { 1.0 } * crate::budget::timing_scale();
        assert!(started.elapsed() < std::time::Duration::from_secs_f64(bound), "{:?}", started.elapsed());
    }
}
