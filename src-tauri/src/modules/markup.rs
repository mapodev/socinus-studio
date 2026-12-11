//! Verse markup of imported Bibles: a tolerant tag lexer, entity decoding, character hygiene and
//! [`VerseBuilder`], which turns markup events into plain text plus the reader's span tables
//! (italics, emphasis, red letters, notes, headings, paragraph starts, Strong numbers per word).
//!
//! All positions are UTF-16 indices into the final verse text, like `tokens_json` and the span
//! tables of the content packages. Nothing here produces HTML: the reader renders spans itself.

use unicode_normalization::UnicodeNormalization;

/// Longest verse text kept (UTF-16 units); longer verses are cut and counted.
pub const MAX_VERSE_UNITS: usize = 16_384;
/// Deepest tag nesting followed; deeper tags are dropped (their text stays).
pub const MAX_DEPTH: usize = 16;
/// Most notes, headings and spans kept per verse.
pub const MAX_MARKS: usize = 256;

// ---------------------------------------------------------------------------------------------
// Lexer

#[derive(Debug, Clone, PartialEq)]
pub enum Tok<'a> {
    Text(&'a str),
    Tag { name: &'a str, close: bool, empty: bool, attrs: &'a str },
}

/// Splits markup into text and tags. Never fails: a `<` that does not start a tag stays text.
pub fn lex(raw: &str) -> Vec<Tok<'_>> {
    let mut out = Vec::new();
    let bytes = raw.as_bytes();
    let mut i = 0;
    let mut text_start = 0;
    while i < bytes.len() {
        if bytes[i] == b'<' {
            if let Some((tok, end)) = tag_at(raw, i) {
                if text_start < i {
                    out.push(Tok::Text(&raw[text_start..i]));
                }
                if let Some(tok) = tok {
                    out.push(tok);
                }
                i = end;
                text_start = end;
                continue;
            }
        }
        i += 1;
    }
    if text_start < raw.len() {
        out.push(Tok::Text(&raw[text_start..]));
    }
    out
}

/// Parses a tag starting at `start` (`<`); `None` if it is not a tag. Comments and declarations
/// are consumed and produce no token.
fn tag_at(raw: &str, start: usize) -> Option<(Option<Tok<'_>>, usize)> {
    let rest = &raw[start..];
    if rest.starts_with("<!--") {
        let end = rest.find("-->").map(|p| start + p + 3).unwrap_or(raw.len());
        return Some((None, end));
    }
    if rest.starts_with("<!") || rest.starts_with("<?") {
        let end = rest.find('>').map(|p| start + p + 1).unwrap_or(raw.len());
        return Some((None, end));
    }
    let close_pos = rest[1..].find(['>', '<']).map(|p| p + 1)?;
    if rest.as_bytes()[close_pos] != b'>' {
        return None;
    }
    let inner = &rest[1..close_pos];
    let (close, inner) = match inner.strip_prefix('/') {
        Some(s) => (true, s),
        None => (false, inner),
    };
    let (empty, inner) = match inner.strip_suffix('/') {
        Some(s) => (true, s),
        None => (false, inner),
    };
    let inner = inner.trim_start();
    let name_end = inner.find(|c: char| c.is_whitespace()).unwrap_or(inner.len());
    let name = &inner[..name_end];
    if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == ':' || c == '-' || c == '_') {
        return None;
    }
    let attrs = inner[name_end..].trim();
    Some((Some(Tok::Tag { name, close, empty, attrs }), start + close_pos + 1))
}

/// Value of attribute `key` in a tag's attribute text (quoted or bare, case-insensitive key).
pub fn attr(attrs: &str, key: &str) -> Option<String> {
    let lower = attrs.to_ascii_lowercase();
    let key = key.to_ascii_lowercase();
    if key.is_empty() {
        return None;
    }
    let mut from = 0;
    while let Some(p) = lower[from..].find(&key) {
        let at = from + p;
        from = at + key.len();
        let before_ok = at == 0 || lower.as_bytes()[at - 1].is_ascii_whitespace();
        let rest = lower[at + key.len()..].trim_start();
        if !before_ok || !rest.starts_with('=') {
            continue;
        }
        let offset = attrs.len() - rest.len() + 1;
        let value = attrs[offset..].trim_start();
        let value = match value.chars().next() {
            Some(q @ ('"' | '\'')) => value[1..].split(q).next().unwrap_or(""),
            _ => value.split(|c: char| c.is_whitespace()).next().unwrap_or(""),
        };
        return Some(decode_entities(value));
    }
    None
}

/// Decodes the five XML entities, `&nbsp;`, a few typographic HTML entities and numeric
/// references. Unknown entities stay as they are.
pub fn decode_entities(s: &str) -> String {
    if !s.contains('&') {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(p) = rest.find('&') {
        out.push_str(&rest[..p]);
        rest = &rest[p..];
        let end = rest[1..].find(';').map(|e| e + 1).filter(|&e| e <= 12);
        let Some(end) = end else {
            out.push('&');
            rest = &rest[1..];
            continue;
        };
        let name = &rest[1..end];
        let ch: Option<String> = match name {
            "amp" => Some("&".into()),
            "lt" => Some("<".into()),
            "gt" => Some(">".into()),
            "quot" => Some("\"".into()),
            "apos" => Some("'".into()),
            "nbsp" => Some("\u{a0}".into()),
            "ndash" => Some("–".into()),
            "mdash" => Some("—".into()),
            "hellip" => Some("…".into()),
            "lsquo" => Some("‘".into()),
            "rsquo" => Some("’".into()),
            "ldquo" => Some("“".into()),
            "rdquo" => Some("”".into()),
            "laquo" => Some("«".into()),
            "raquo" => Some("»".into()),
            "shy" => Some(String::new()),
            _ if name.starts_with("#x") || name.starts_with("#X") => {
                u32::from_str_radix(&name[2..], 16).ok().and_then(char::from_u32).map(|c| c.to_string())
            }
            _ if name.starts_with('#') => name[1..].parse::<u32>().ok().and_then(char::from_u32).map(|c| c.to_string()),
            _ => None,
        };
        match ch {
            Some(c) => {
                out.push_str(&c);
                rest = &rest[end + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// Removes control characters, bidi overrides and zero-width characters (ZWJ/ZWNJ stay).
pub fn hygiene(s: &str) -> String {
    s.chars()
        .filter(|&c| {
            !(c.is_control() && c != '\n' && c != '\t')
                && !('\u{202A}'..='\u{202E}').contains(&c)
                && !('\u{2066}'..='\u{2069}').contains(&c)
                && c != '\u{200B}'
                && c != '\u{FEFF}'
                && c != '\u{2028}'
                && c != '\u{2029}'
        })
        .collect()
}

/// Plain text of markup: tags removed, entities decoded, whitespace collapsed.
pub fn plain_of(raw: &str) -> String {
    let mut out = String::new();
    for t in lex(raw) {
        match t {
            Tok::Text(s) => out.push_str(&decode_entities(s)),
            Tok::Tag { name, .. } if is_break(name) => out.push(' '),
            _ => {}
        }
    }
    collapse(&hygiene(&out))
}

fn is_break(name: &str) -> bool {
    matches!(name.to_ascii_lowercase().as_str(), "br" | "p" | "div" | "pb" | "li" | "tr" | "h1" | "h2" | "h3" | "h4")
}

/// Collapses whitespace runs to one space and trims.
pub fn collapse(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut space = false;
    for c in s.chars() {
        if c.is_whitespace() {
            space = !out.is_empty();
        } else {
            if space {
                out.push(' ');
                space = false;
            }
            out.push(c);
        }
    }
    out
}

fn units(s: &str) -> usize {
    s.chars().map(char::len_utf16).sum()
}

// ---------------------------------------------------------------------------------------------
// Strong numbers

/// Parses one Strong number: `H1234`, `G3056`, `1234`, `H01234a`, `strong:H7225`. Without a
/// prefix the book's testament decides. Numbers outside 1..=9999 are rejected.
pub fn parse_strong(s: &str, default_testament: &str) -> Option<(String, i64)> {
    let s = s.trim().trim_start_matches("strong:").trim_start_matches("strongs:");
    let mut chars = s.chars();
    let first = chars.clone().next()?;
    let (testament, digits) = match first {
        'H' | 'h' => ("OT", chars.by_ref().skip(1).collect::<String>()),
        'G' | 'g' => ("NT", chars.by_ref().skip(1).collect::<String>()),
        '0'..='9' => (default_testament, s.to_string()),
        _ => return None,
    };
    let digits: String = digits.chars().take_while(|c| c.is_ascii_digit()).collect();
    let n: i64 = digits.parse().ok()?;
    (1..=9999).contains(&n).then(|| (testament.to_string(), n))
}

// ---------------------------------------------------------------------------------------------
// Verse builder

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Style {
    Italic,
    Emph,
    Red,
}

#[derive(Debug, Clone)]
enum StrongAt {
    /// The word ending at or before this position (MyBible `<S>`, theWord `<WH…>`).
    Prev(usize),
    /// Every word inside the range (Zefania `<gr>`, OSIS `<w>`, USFM `\w`).
    Span(usize, usize),
}

#[derive(Debug, Clone, Default)]
pub struct VerseBuilder {
    text: String,
    len: usize,
    space: bool,
    open: Vec<(Style, usize)>,
    italics: Vec<(usize, usize)>,
    emphs: Vec<(usize, usize)>,
    reds: Vec<(usize, usize)>,
    notes: Vec<(usize, String)>,
    headings: Vec<(usize, String)>,
    paras: Vec<usize>,
    strongs: Vec<(StrongAt, String, i64)>,
    truncated: bool,
}

/// A finished verse.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct VerseOut {
    pub text: String,
    /// `tokens_json` (ADR 0004 of Socinus Bible): `[gap, length]` per word; `[]` without Strong numbers.
    pub tokens_json: String,
    /// `(token_index, testament, number)`.
    pub strongs: Vec<(usize, String, i64)>,
    pub italics: Vec<(usize, usize)>,
    pub emphs: Vec<(usize, usize)>,
    pub reds: Vec<(usize, usize)>,
    pub notes: Vec<(usize, String)>,
    pub headings: Vec<(usize, String)>,
    /// Paragraph starts inside the verse (position 0 = the verse opens a paragraph).
    pub paras: Vec<usize>,
    pub truncated: bool,
}

impl VerseBuilder {
    pub fn new() -> VerseBuilder {
        VerseBuilder::default()
    }

    /// Current position (UTF-16) where the next text would start.
    pub fn pos(&self) -> usize {
        self.len + usize::from(self.space && !self.text.is_empty())
    }

    /// End of the text written so far (without a pending space).
    pub fn end(&self) -> usize {
        self.len
    }

    /// Appends text: entities must already be decoded; whitespace is collapsed, NFC applied.
    pub fn text(&mut self, s: &str) {
        let s: String = hygiene(s).nfc().collect();
        for c in s.chars() {
            if c.is_whitespace() {
                self.space = !self.text.is_empty();
                continue;
            }
            if self.len >= MAX_VERSE_UNITS {
                self.truncated = true;
                return;
            }
            if self.space {
                self.text.push(' ');
                self.len += 1;
                self.space = false;
            }
            self.text.push(c);
            self.len += c.len_utf16();
        }
    }

    /// Soft break (line break): a space.
    pub fn space(&mut self) {
        self.space = !self.text.is_empty();
    }

    pub fn open(&mut self, style: Style) {
        if self.open.len() < MAX_DEPTH {
            let at = self.pos();
            self.open.push((style, at));
        }
    }

    pub fn close(&mut self, style: Style) {
        if let Some(i) = self.open.iter().rposition(|(s, _)| *s == style) {
            let (_, start) = self.open.remove(i);
            let end = self.len;
            if end > start {
                let list = match style {
                    Style::Italic => &mut self.italics,
                    Style::Emph => &mut self.emphs,
                    Style::Red => &mut self.reds,
                };
                if list.len() < MAX_MARKS {
                    list.push((start, end));
                }
            }
        }
    }

    pub fn note(&mut self, text: &str) {
        let text = collapse(&hygiene(text));
        if !text.is_empty() && self.notes.len() < MAX_MARKS {
            let at = self.end();
            self.notes.push((at, text.chars().take(4000).collect()));
        }
    }

    pub fn heading(&mut self, text: &str) {
        let text = collapse(&hygiene(text));
        if !text.is_empty() && self.headings.len() < 16 {
            let at = self.pos();
            self.headings.push((at, text.chars().take(500).collect()));
        }
    }

    /// Paragraph break: the following text starts a new paragraph.
    pub fn paragraph(&mut self) {
        let at = self.pos();
        if self.paras.last() != Some(&at) && self.paras.len() < MAX_MARKS {
            self.paras.push(at);
        }
        self.space();
    }

    /// Strong number for the word before the current position.
    pub fn strong_prev(&mut self, testament: &str, number: i64) {
        if self.strongs.len() < MAX_MARKS * 4 {
            self.strongs.push((StrongAt::Prev(self.len), testament.to_string(), number));
        }
    }

    /// Strong number for every word between `start` (a `pos()` taken before) and now.
    pub fn strong_span(&mut self, start: usize, testament: &str, number: i64) {
        if self.strongs.len() < MAX_MARKS * 4 {
            self.strongs.push((StrongAt::Span(start, self.len), testament.to_string(), number));
        }
    }

    pub fn is_empty(&self) -> bool {
        self.text.is_empty()
    }

    pub fn finish(mut self) -> VerseOut {
        // Close what the source left open.
        while let Some((style, _)) = self.open.last().cloned() {
            self.close(style);
        }
        let len = self.len;
        let clamp = |v: &mut Vec<(usize, usize)>| {
            v.retain(|(s, e)| s < e && *s < len);
            for r in v.iter_mut() {
                r.1 = r.1.min(len);
            }
        };
        clamp(&mut self.italics);
        clamp(&mut self.emphs);
        clamp(&mut self.reds);
        for n in &mut self.notes {
            n.0 = n.0.min(len);
        }
        for h in &mut self.headings {
            h.0 = h.0.min(len);
        }
        self.paras.retain(|&p| p < len || p == 0);
        let words = word_ranges(&self.text);
        let mut strongs: Vec<(usize, String, i64)> = Vec::new();
        for (at, t, n) in &self.strongs {
            match *at {
                StrongAt::Prev(p) => {
                    if let Some(i) = words.iter().rposition(|w| w.1 <= p) {
                        strongs.push((i, t.clone(), *n));
                    }
                }
                StrongAt::Span(s, e) => {
                    for (i, w) in words.iter().enumerate() {
                        if w.0 < e && w.1 > s {
                            strongs.push((i, t.clone(), *n));
                        }
                    }
                }
            }
        }
        strongs.sort();
        strongs.dedup();
        let tokens_json = if strongs.is_empty() { "[]".to_string() } else { tokens_json(&words) };
        VerseOut {
            text: self.text,
            tokens_json,
            strongs,
            italics: self.italics,
            emphs: self.emphs,
            reds: self.reds,
            notes: self.notes,
            headings: self.headings,
            paras: self.paras,
            truncated: self.truncated,
        }
    }
}

/// Word ranges (UTF-16) of a text: letters/digits, with inner apostrophes and hyphens.
pub fn word_ranges(text: &str) -> Vec<(usize, usize)> {
    let chars: Vec<char> = text.chars().collect();
    let mut out = Vec::new();
    let mut pos = 0usize;
    let mut start: Option<usize> = None;
    for (i, &c) in chars.iter().enumerate() {
        let inner = matches!(c, '\'' | '’' | '-' | '\u{05BE}')
            && start.is_some()
            && chars.get(i + 1).is_some_and(|n| n.is_alphanumeric());
        let word = c.is_alphanumeric() || inner || (start.is_some() && is_mark(c));
        if word {
            start.get_or_insert(pos);
        } else if let Some(s) = start.take() {
            out.push((s, pos));
        }
        pos += c.len_utf16();
    }
    if let Some(s) = start {
        out.push((s, pos));
    }
    out
}

fn is_mark(c: char) -> bool {
    matches!(c as u32, 0x0300..=0x036F | 0x0591..=0x05C7 | 0x1DC0..=0x1DFF)
}

fn tokens_json(words: &[(usize, usize)]) -> String {
    let mut out = String::from("[");
    let mut cursor = 0;
    for (i, (s, e)) in words.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str(&format!("[{},{}]", s - cursor, e - s));
        cursor = *e;
    }
    out.push(']');
    out
}

// ---------------------------------------------------------------------------------------------
// MyBible verse markup

/// Converts a MyBible verse (`<S>`, `<m>`, `<f>`, `<n>`, `<i>`, `<e>`, `<J>`, `<t>`, `<h>`,
/// `<br/>`, `<pb/>`; unknown tags dropped with their text kept). `testament` is the default for
/// Strong numbers without prefix.
pub fn mybible_verse(raw: &str, testament: &str) -> VerseOut {
    let mut b = VerseBuilder::new();
    let toks = lex(raw);
    let mut i = 0;
    while i < toks.len() {
        match &toks[i] {
            Tok::Text(s) => b.text(&decode_entities(s)),
            Tok::Tag { name, close, empty, .. } => {
                let lname = name.to_ascii_lowercase();
                match (lname.as_str(), *close, *empty) {
                    ("s" | "m" | "f" | "n" | "h", false, false) => {
                        let (inner, next) = capture(&toks, i, name);
                        let inner = collapse(&inner);
                        match lname.as_str() {
                            "s" => {
                                for part in inner.split(|c: char| c.is_whitespace() || c == ',') {
                                    if let Some((t, n)) = parse_strong(part, testament) {
                                        b.strong_prev(&t, n);
                                    }
                                }
                            }
                            "n" => b.note(&inner),
                            "h" => b.heading(&inner),
                            _ => {}
                        }
                        i = next;
                        continue;
                    }
                    ("i", false, false) => b.open(Style::Italic),
                    ("i", true, _) => b.close(Style::Italic),
                    ("e", false, false) => b.open(Style::Emph),
                    ("e", true, _) => b.close(Style::Emph),
                    ("j", false, false) => b.open(Style::Red),
                    ("j", true, _) => b.close(Style::Red),
                    // `<t>` sets off a quotation or poetry line: its edges separate words.
                    ("t", _, _) => b.space(),
                    ("pb", _, _) => b.paragraph(),
                    ("br", _, _) => b.space(),
                    _ => {}
                }
            }
        }
        i += 1;
    }
    b.finish()
}

/// Text inside `toks[open]` up to its matching close tag (same name, case-insensitive), with
/// nested tags removed; returns the text and the index after the close tag.
pub fn capture(toks: &[Tok<'_>], open: usize, name: &str) -> (String, usize) {
    let mut depth = 0usize;
    let mut out = String::new();
    let mut i = open + 1;
    while i < toks.len() {
        match &toks[i] {
            Tok::Text(s) => out.push_str(&decode_entities(s)),
            Tok::Tag { name: n, close, empty, .. } if n.eq_ignore_ascii_case(name) => {
                if *close {
                    if depth == 0 {
                        return (out, i + 1);
                    }
                    depth -= 1;
                } else if !*empty {
                    depth += 1;
                }
            }
            Tok::Tag { name: n, .. } if is_break(n) => out.push(' '),
            _ => {}
        }
        i += 1;
    }
    (out, toks.len())
}

/// UTF-16 length of a string (exposed for readers that compute offsets themselves).
pub fn utf16_len(s: &str) -> usize {
    units(s)
}
