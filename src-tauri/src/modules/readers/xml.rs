//! Streaming XML pull reader for Zefania, OSIS and EPUB documents (quick-xml, no DOM, no DTD
//! processing: custom entities are never expanded, so entity bombs cannot grow).

use std::borrow::Cow;
use std::fs::File;
use std::io::{BufRead, BufReader, Cursor};
use std::path::Path;

use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;

use crate::modules::sniff::decode_text;
use crate::modules::{ModuleError, Result};

pub const MAX_DEPTH: usize = 512;
pub const MAX_ELEMENTS: u64 = 80_000_000;

#[derive(Debug, Clone, PartialEq)]
pub enum Ev {
    Start { name: String, attrs: Vec<(String, String)> },
    End { name: String },
    Empty { name: String, attrs: Vec<(String, String)> },
    Text(String),
}

impl Ev {
    pub fn attr(&self, key: &str) -> Option<&str> {
        match self {
            Ev::Start { attrs, .. } | Ev::Empty { attrs, .. } => attrs.iter().find(|(k, _)| k.eq_ignore_ascii_case(key)).map(|(_, v)| v.as_str()),
            _ => None,
        }
    }
}

pub struct Pull<R: BufRead> {
    reader: Reader<R>,
    buf: Vec<u8>,
    depth: usize,
    elements: u64,
    pub total: u64,
}

fn local(name: &str) -> String {
    name.rsplit(':').next().unwrap_or(name).to_string()
}

fn attrs_of(e: &BytesStart<'_>) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for a in e.attributes().with_checks(false).flatten().take(64) {
        let key = local(a.key.as_ref());
        let value = a.normalized_value(quick_xml::XmlVersion::Implicit1_0).map(Cow::into_owned).unwrap_or_else(|_| a.value.clone().into_owned());
        out.push((key, value));
    }
    out
}

/// Whether the whole file is valid UTF-8 (checked in chunks, without loading it).
fn is_utf8_file(path: &Path) -> std::io::Result<bool> {
    use std::io::Read;
    let mut f = File::open(path)?;
    let mut buf = vec![0u8; 256 * 1024];
    let mut carry = 0usize;
    loop {
        let n = f.read(&mut buf[carry..])?;
        if n == 0 {
            return Ok(carry == 0);
        }
        let len = carry + n;
        match std::str::from_utf8(&buf[..len]) {
            Ok(_) => carry = 0,
            Err(e) if e.error_len().is_none() => {
                let ok = e.valid_up_to();
                buf.copy_within(ok..len, 0);
                carry = len - ok;
            }
            Err(_) => return Ok(false),
        }
    }
}

/// Largest XML file transcoded in memory (UTF-16, a declared single-byte encoding, damaged UTF-8);
/// valid UTF-8 streams from disk at any size.
const MAX_TRANSCODE: u64 = 256 * 1024 * 1024;

/// Opens an XML file; UTF-16, single-byte encodings and invalid UTF-8 are transcoded to UTF-8 in
/// memory first (quick-xml only accepts valid UTF-8).
pub fn open(path: &Path) -> Result<Pull<Box<dyn BufRead>>> {
    let total = std::fs::metadata(path)?.len();
    let mut head = vec![0u8; 256];
    let n = {
        use std::io::Read;
        let mut f = File::open(path)?;
        f.read(&mut head)?
    };
    head.truncate(n);
    let utf16 = head.starts_with(&[0xFF, 0xFE]) || head.starts_with(&[0xFE, 0xFF]) || crate::modules::sniff::utf16_without_bom(&head).is_some();
    let decl = String::from_utf8_lossy(&head).to_ascii_lowercase();
    // A declared encoding other than UTF-8 (`decode_text` honours it).
    let declared = decl.trim_start_matches('\u{feff}').trim_start().starts_with("<?xml")
        && decl.split("?>").next().is_some_and(|prolog| prolog.contains("encoding=") && !prolog.contains("utf-8") && !prolog.contains("utf8"));
    let reader: Box<dyn BufRead> = if utf16 || declared || !is_utf8_file(path)? {
        let bytes = crate::modules::read_source(path, MAX_TRANSCODE, "XML file")?;
        Box::new(Cursor::new(decode_text(&bytes).into_bytes()))
    } else {
        Box::new(BufReader::with_capacity(256 * 1024, File::open(path)?))
    };
    Ok(Pull::new(reader, total))
}

/// Pull reader over bytes in memory (EPUB documents).
pub fn from_bytes(bytes: Vec<u8>) -> Pull<Box<dyn BufRead>> {
    let total = bytes.len() as u64;
    let text = decode_text(&bytes);
    Pull::new(Box::new(Cursor::new(text.into_bytes())), total)
}

impl<R: BufRead> Pull<R> {
    pub fn new(inner: R, total: u64) -> Pull<R> {
        let mut reader = Reader::from_reader(inner);
        let cfg = reader.config_mut();
        cfg.trim_text(false);
        cfg.check_end_names = false;
        cfg.allow_unmatched_ends = true;
        cfg.expand_empty_elements = false;
        Pull { reader, buf: Vec::with_capacity(8192), depth: 0, elements: 0, total }
    }

    /// Bytes consumed so far (progress).
    pub fn position(&self) -> u64 {
        self.reader.buffer_position()
    }

    pub fn next(&mut self) -> Result<Option<Ev>> {
        loop {
            self.buf.clear();
            let ev = self.reader.read_event_into(&mut self.buf).map_err(|e| ModuleError::new("corrupt", format!("XML: {e}")))?;
            let out = match ev {
                Event::Start(e) => {
                    self.depth += 1;
                    self.elements += 1;
                    if self.depth > MAX_DEPTH || self.elements > MAX_ELEMENTS {
                        return Err(ModuleError::new("limit", "XML nesting or size beyond the limits"));
                    }
                    Ev::Start { name: local(e.name().as_ref()), attrs: attrs_of(&e) }
                }
                Event::Empty(e) => {
                    self.elements += 1;
                    Ev::Empty { name: local(e.name().as_ref()), attrs: attrs_of(&e) }
                }
                Event::End(e) => {
                    self.depth = self.depth.saturating_sub(1);
                    Ev::End { name: local(e.name().as_ref()) }
                }
                Event::Text(t) => {
                    Ev::Text(t.into_inner().into_owned())
                }
                Event::CData(t) => Ev::Text(t.into_inner().into_owned()),
                Event::GeneralRef(r) => {
                    let name = r.to_string();
                    let s = if let Ok(Some(c)) = r.resolve_char_ref() {
                        c.to_string()
                    } else {
                        match name.as_str() {
                            "amp" => "&".into(),
                            "lt" => "<".into(),
                            "gt" => ">".into(),
                            "quot" => "\"".into(),
                            "apos" => "'".into(),
                            "nbsp" => "\u{a0}".into(),
                            _ => String::new(),
                        }
                    };
                    if s.is_empty() {
                        continue;
                    }
                    Ev::Text(s)
                }
                Event::Eof => return Ok(None),
                _ => continue,
            };
            return Ok(Some(out));
        }
    }

    /// Text content up to the end of the element just started (nested markup dropped).
    pub fn text_until_end(&mut self, name: &str) -> Result<String> {
        let mut depth = 0usize;
        let mut out = String::new();
        while let Some(ev) = self.next()? {
            match ev {
                Ev::Text(t) => out.push_str(&t),
                Ev::Start { name: n, .. } => {
                    if n.eq_ignore_ascii_case(name) {
                        depth += 1;
                    }
                    if n.eq_ignore_ascii_case("br") || n.eq_ignore_ascii_case("p") {
                        out.push(' ');
                    }
                }
                Ev::Empty { name: n, .. } => {
                    if n.eq_ignore_ascii_case("br") || n.eq_ignore_ascii_case("lb") {
                        out.push(' ');
                    }
                }
                Ev::End { name: n } => {
                    if n.eq_ignore_ascii_case(name) {
                        if depth == 0 {
                            break;
                        }
                        depth -= 1;
                    }
                }
            }
        }
        Ok(out)
    }

    /// Skips to the end of the element just started.
    pub fn skip(&mut self, name: &str) -> Result<()> {
        self.text_until_end(name).map(|_| ())
    }
}
