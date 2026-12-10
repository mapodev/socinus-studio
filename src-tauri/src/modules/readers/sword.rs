//! SWORD modules (unpacked zip or folder with `mods.d/*.conf`): Bibles with the drivers RawText,
//! RawText4, zText, zText4 and commentaries with RawCom, RawCom4, zCom, zCom4; compression ZIP
//! (zlib) or none; KJV versification only (the index layout of other versifications needs their
//! tables). LZSS/BZIP2/XZ compression, enciphered modules (`CipherKey`), lexicons and general
//! books are rejected with a clear message. Verse markup: OSIS, GBF, ThML or plain.

use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};

use crate::modules::books::KJV_VERSE_COUNTS;
use crate::modules::markup::{attr, collapse, decode_entities, lex, parse_strong, plain_of, Style, Tok, VerseBuilder, VerseOut};
use crate::modules::rich::{cp1252, html_to_rich, Link};
use crate::modules::writer::{CommentaryEntry, Meta, Sink};
use crate::modules::{canon, ModuleError, Result};

pub fn parse_conf(text: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let mut last: Option<String> = None;
    for line in text.lines() {
        let line = line.trim_end_matches('\r');
        if line.starts_with('[') {
            out.insert("_name".to_string(), line.trim_matches(['[', ']']).to_string());
            continue;
        }
        if let Some(k) = &last {
            // Continuation lines end with a backslash.
            if let Some(v) = out.get_mut(k) {
                if v.ends_with('\\') {
                    v.pop();
                    v.push('\n');
                    v.push_str(line);
                    continue;
                }
            }
        }
        if let Some((k, v)) = line.split_once('=') {
            let k = k.trim().to_string();
            // Repeated keys (e.g. GlobalOptionFilter) are joined.
            out.entry(k.clone()).and_modify(|e: &mut String| {
                e.push('\n');
                e.push_str(v.trim());
            }).or_insert_with(|| v.trim().to_string());
            last = Some(k);
        }
    }
    out
}

/// Largest `.conf` file read (real ones have a few KB; `About=` texts stay far below).
const MAX_CONF_BYTES: u64 = 1024 * 1024;

fn conf(path: &Path) -> Result<HashMap<String, String>> {
    let bytes = crate::modules::read_source(path, MAX_CONF_BYTES, "SWORD .conf file")?;
    Ok(parse_conf(&crate::modules::sniff::decode_text(&bytes)))
}

pub(crate) fn rtf_like(s: &str) -> String {
    // About= uses \par and RTF escapes.
    plain_of(&s.replace("\\par", "\n").replace("\\pard", ""))
}

pub fn probe(root: &Path, conf_path: &Path) -> Result<Meta> {
    let c = conf(conf_path)?;
    // Unsupported drivers, versifications and ciphers fail here, before anything is converted.
    plan(root, &c)?;
    let get = |k: &str| c.get(k).cloned().unwrap_or_default();
    let mut license = get("DistributionLicense");
    let copyright = get("Copyright");
    if !copyright.is_empty() {
        if !license.is_empty() {
            license.push_str("\n");
        }
        license.push_str(&copyright);
    }
    Ok(Meta {
        title: get("Description"),
        short: get("Abbreviation").chars().chain(if get("Abbreviation").is_empty() { get("_name") } else { String::new() }.chars()).collect(),
        lang: get("Lang"),
        license,
        description: rtf_like(&get("About")),
        author: get("CopyrightHolder"),
        ..Meta::default()
    })
}

/// Index of a verse in its testament file (KJV versification): module heading, testament
/// heading, then per book a book heading and per chapter a chapter heading before the verses.
pub fn kjv_index(book: i64, chapter: i64, verse: i64) -> usize {
    let first = if book >= 40 { 40 } else { 1 };
    let mut idx = 2usize;
    for b in first..book {
        idx += 1;
        for &vc in KJV_VERSE_COUNTS[(b - 1) as usize] {
            idx += 1 + vc as usize;
        }
    }
    idx += 1;
    for &vc in KJV_VERSE_COUNTS[(book - 1) as usize].iter().take((chapter - 1) as usize) {
        idx += 1 + vc as usize;
    }
    idx + verse as usize
}

#[derive(Clone, Copy, PartialEq)]
enum Driver {
    Raw { wide: bool },
    Z { wide: bool },
}

struct Testament {
    data: Vec<u8>,
    index: Vec<u8>,
    blocks: Vec<u8>,
    /// Inflated blocks by (start, length) of their compressed bytes.
    cache: HashMap<u64, Vec<u8>>,
    /// Bytes inflated so far and the most allowed (all blocks of a testament together).
    inflated: u64,
    budget: u64,
}

fn read_file(p: &Path, limit: u64) -> Result<Vec<u8>> {
    crate::modules::read_source(p, limit, "SWORD data file")
}

fn le32(b: &[u8], at: usize) -> Option<u32> {
    b.get(at..at + 4).map(|s| u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
}

fn le16(b: &[u8], at: usize) -> Option<u16> {
    b.get(at..at + 2).map(|s| u16::from_le_bytes([s[0], s[1]]))
}

const MAX_FILE: u64 = 512 * 1024 * 1024;
/// Most bytes inflated from the blocks of one testament: a whole Bible is a few MB, so this only
/// stops an index that makes every verse inflate a large block again (QA 0.4.0 R2-N4).
const MAX_INFLATED: u64 = 1024 * 1024 * 1024;

impl Testament {
    fn open(dir: &Path, prefix: &str, driver: Driver) -> Result<Option<Testament>> {
        Ok(match driver {
            Driver::Raw { .. } => {
                let (d, i) = (dir.join(prefix), dir.join(format!("{prefix}.vss")));
                if !d.exists() || !i.exists() {
                    return Ok(None);
                }
                Some(Testament { data: read_file(&d, MAX_FILE)?, index: read_file(&i, MAX_FILE)?, blocks: vec![], cache: HashMap::new(), inflated: 0, budget: MAX_INFLATED })
            }
            Driver::Z { .. } => {
                let (z, v, s) = (dir.join(format!("{prefix}.bzz")), dir.join(format!("{prefix}.bzv")), dir.join(format!("{prefix}.bzs")));
                if !z.exists() || !v.exists() || !s.exists() {
                    return Ok(None);
                }
                Some(Testament { data: read_file(&z, MAX_FILE)?, index: read_file(&v, MAX_FILE)?, blocks: read_file(&s, MAX_FILE)?, cache: HashMap::new(), inflated: 0, budget: MAX_INFLATED })
            }
        })
    }

    /// Location key and bytes of entry `idx` (`None` for empty entries).
    fn entry(&mut self, idx: usize, driver: Driver) -> Result<Option<((u32, u32, u32), Vec<u8>)>> {
        match driver {
            Driver::Raw { wide } => {
                let w = if wide { 8 } else { 6 };
                let Some(start) = le32(&self.index, idx * w) else { return Ok(None) };
                let size = if wide { le32(&self.index, idx * w + 4) } else { le16(&self.index, idx * w + 4).map(u32::from) };
                let Some(size) = size else { return Ok(None) };
                if size == 0 {
                    return Ok(None);
                }
                let s = start as usize;
                let range = s.checked_add(size as usize).map(|e| s..e);
                let bytes = range.and_then(|r| self.data.get(r)).ok_or_else(|| ModuleError::new("corrupt", "SWORD index points outside the data file"))?;
                Ok(Some(((0, start, size), bytes.to_vec())))
            }
            Driver::Z { wide } => {
                let w = if wide { 12 } else { 10 };
                let (Some(block), Some(off)) = (le32(&self.index, idx * w), le32(&self.index, idx * w + 4)) else { return Ok(None) };
                let size = if wide { le32(&self.index, idx * w + 8) } else { le16(&self.index, idx * w + 8).map(u32::from) };
                let Some(size) = size else { return Ok(None) };
                if size == 0 {
                    return Ok(None);
                }
                let b = block as usize * 12;
                let (Some(start), Some(len), Some(ulen)) = (le32(&self.blocks, b), le32(&self.blocks, b + 4), le32(&self.blocks, b + 8)) else {
                    return Err(ModuleError::new("corrupt", "SWORD block index damaged"));
                };
                // Cached by the compressed bytes, not the block number: entries naming the same
                // bytes inflate them once, however the verses jump between them.
                let key = (u64::from(start) << 32) | u64::from(len);
                if !self.cache.contains_key(&key) {
                    let comp = start.checked_add(len).and_then(|end| self.data.get(start as usize..end as usize)).ok_or_else(|| ModuleError::new("corrupt", "SWORD block outside the data file"))?;
                    let room = self.budget.saturating_sub(self.inflated).min(64 * 1024 * 1024);
                    let mut out = Vec::with_capacity(ulen.min(room as u32) as usize);
                    flate2::read::ZlibDecoder::new(comp).take(room + 1).read_to_end(&mut out).map_err(|_| ModuleError::new("corrupt", "SWORD block cannot be decompressed"))?;
                    self.inflated += out.len() as u64;
                    if out.len() as u64 > room {
                        return Err(ModuleError::new("too-large", "SWORD module inflates to too much text"));
                    }
                    if self.cache.len() > 8 {
                        self.cache.clear();
                    }
                    self.cache.insert(key, out);
                }
                let data = &self.cache[&key];
                let bytes = off.checked_add(size).and_then(|end| data.get(off as usize..end as usize)).ok_or_else(|| ModuleError::new("corrupt", "SWORD verse outside its block"))?;
                Ok(Some(((block, off, size), bytes.to_vec())))
            }
        }
    }
}

struct Plan {
    dir: PathBuf,
    driver: Driver,
    commentary: bool,
    markup: String,
    utf8: bool,
}

fn plan(root: &Path, c: &HashMap<String, String>) -> Result<Plan> {
    if c.get("CipherKey").is_some_and(|k| !k.trim().is_empty()) || c.contains_key("CipherKey") {
        return Err(ModuleError::new("encrypted", "SWORD module is enciphered (CipherKey)"));
    }
    let v11n = c.get("Versification").map(|s| s.trim().to_string()).unwrap_or_default();
    if !v11n.is_empty() && v11n != "KJV" {
        return Err(ModuleError::new("versification", format!("SWORD versification {v11n} (only KJV is supported)")));
    }
    let drv = c.get("ModDrv").map(|s| s.trim().to_string()).unwrap_or_default();
    let (driver, commentary) = match drv.as_str() {
        "RawText" => (Driver::Raw { wide: false }, false),
        "RawText4" => (Driver::Raw { wide: true }, false),
        "zText" => (Driver::Z { wide: false }, false),
        "zText4" => (Driver::Z { wide: true }, false),
        "RawCom" => (Driver::Raw { wide: false }, true),
        "RawCom4" => (Driver::Raw { wide: true }, true),
        "zCom" => (Driver::Z { wide: false }, true),
        "zCom4" => (Driver::Z { wide: true }, true),
        other => return Err(ModuleError::new("unsupported", format!("SWORD driver {other} (lexicons and general books are not supported)"))),
    };
    if let Driver::Z { .. } = driver {
        let ct = c.get("CompressType").map(|s| s.trim().to_ascii_uppercase()).unwrap_or_else(|| "ZIP".into());
        if ct != "ZIP" {
            return Err(ModuleError::new("compression", format!("SWORD compression {ct} (only ZIP is supported)")));
        }
    }
    let data_path = c.get("DataPath").map(|s| s.trim().trim_start_matches("./").trim_end_matches('/').to_string()).unwrap_or_default();
    let dir = data_dir(root, &data_path).ok_or_else(|| ModuleError::new("corrupt", "SWORD DataPath missing or unsafe"))?;
    Ok(Plan {
        dir,
        driver,
        commentary,
        markup: c.get("SourceType").map(|s| s.trim().to_ascii_uppercase()).unwrap_or_else(|| "PLAIN".into()),
        utf8: c.get("Encoding").is_some_and(|e| e.trim().eq_ignore_ascii_case("UTF-8")),
    })
}

/// The data folder `DataPath` names, if it is a plain relative path inside `root`: only normal
/// components (no `..`, no absolute, drive or UNC paths, no backslashes), and after resolving
/// links still under `root`. A `DataPath` ending in a file prefix (`…/kjv/kjv`) names its folder.
fn data_dir(root: &Path, data_path: &str) -> Option<PathBuf> {
    use std::path::Component;
    if data_path.is_empty() || data_path.contains(['\\', ':']) {
        return None;
    }
    let rel = Path::new(data_path);
    if !rel.components().all(|c| matches!(c, Component::Normal(_))) {
        return None;
    }
    let dir = root.join(rel);
    let dir = if dir.is_dir() { dir } else { dir.parent().map(Path::to_path_buf)? };
    let (real_root, real_dir) = (root.canonicalize().ok()?, dir.canonicalize().ok()?);
    real_dir.starts_with(&real_root).then_some(real_dir)
}

/// Kind of a SWORD module from its conf (Bible or commentary).
pub fn is_commentary(conf_path: &Path) -> Result<bool> {
    let c = conf(conf_path)?;
    let root = conf_path.parent().and_then(Path::parent).unwrap_or(Path::new("."));
    Ok(plan(root, &c)?.commentary)
}

/// OSIS verse fragment (SWORD stores verses as OSIS snippets).
pub fn osis_fragment(raw: &str, testament: &str) -> VerseOut {
    let mut b = VerseBuilder::new();
    let toks = lex(raw);
    let mut stack: Vec<(String, Option<Style>, Option<(usize, Vec<(String, i64)>)>)> = Vec::new();
    let mut i = 0;
    while i < toks.len() {
        match &toks[i] {
            Tok::Text(s) => b.text(&decode_entities(s)),
            Tok::Tag { name, close, empty, attrs } => {
                let n = *name;
                if *close {
                    if let Some(p) = stack.iter().rposition(|(x, ..)| x == n) {
                        let (_, st, strong) = stack.remove(p);
                        if let Some(s) = st {
                            b.close(s);
                        }
                        if let Some((start, nums)) = strong {
                            for (t, num) in nums {
                                b.strong_span(start, &t, num);
                            }
                        }
                    }
                } else if *empty {
                    match n {
                        "lb" | "br" => b.space(),
                        "milestone" if attr(attrs, "type").is_some_and(|t| t == "x-p") => b.paragraph(),
                        "q" if attr(attrs, "who").as_deref() == Some("Jesus") && attr(attrs, "sID").is_some() => b.open(Style::Red),
                        "q" if attr(attrs, "eID").is_some() => b.close(Style::Red),
                        _ => {}
                    }
                } else {
                    match n {
                        "note" | "title" => {
                            let (text, next) = crate::modules::markup::capture(&toks, i, n);
                            if n == "note" {
                                if attr(attrs, "type").as_deref() != Some("crossReference") {
                                    b.note(&text);
                                }
                            } else {
                                b.heading(&text);
                            }
                            i = next;
                            continue;
                        }
                        "w" => {
                            let nums: Vec<(String, i64)> = attr(attrs, "lemma")
                                .unwrap_or_default()
                                .split_whitespace()
                                .filter(|s| s.starts_with("strong:"))
                                .filter_map(|s| parse_strong(s, testament))
                                .collect();
                            stack.push((n.to_string(), None, Some((b.pos(), nums))));
                        }
                        _ => {
                            let st = match n {
                                "transChange" => Some(Style::Italic),
                                "hi" => match attr(attrs, "type").as_deref() {
                                    Some("italic") => Some(Style::Italic),
                                    Some("bold" | "emphasis") => Some(Style::Emph),
                                    _ => None,
                                },
                                "q" => (attr(attrs, "who").as_deref() == Some("Jesus")).then_some(Style::Red),
                                "divineName" => Some(Style::Emph),
                                _ => None,
                            };
                            if let Some(s) = st {
                                b.open(s);
                            }
                            stack.push((n.to_string(), st, None));
                        }
                    }
                }
            }
        }
        i += 1;
    }
    b.finish()
}

/// ThML verse: `<sync type="Strongs" value="H1234"/>` after the word, HTML styling.
fn thml_fragment(raw: &str, testament: &str) -> VerseOut {
    let mut b = VerseBuilder::new();
    for tok in lex(raw) {
        match tok {
            Tok::Text(s) => b.text(&decode_entities(s)),
            Tok::Tag { name, close, attrs, .. } => match name.to_ascii_lowercase().as_str() {
                "sync" if attr(attrs, "type").is_some_and(|t| t.eq_ignore_ascii_case("strongs")) => {
                    if let Some((t, n)) = attr(attrs, "value").and_then(|v| parse_strong(&v, testament)) {
                        b.strong_prev(&t, n);
                    }
                }
                "i" | "em" => {
                    if close {
                        b.close(Style::Italic)
                    } else {
                        b.open(Style::Italic)
                    }
                }
                "br" => b.space(),
                _ => {}
            },
        }
    }
    b.finish()
}

fn verse_out(raw: &str, markup: &str, testament: &str) -> VerseOut {
    match markup {
        "OSIS" | "TEI" => osis_fragment(raw, testament),
        "GBF" => super::theword::verse(raw, testament),
        "THML" => thml_fragment(raw, testament),
        _ => {
            let mut b = VerseBuilder::new();
            b.text(&collapse(raw));
            b.finish()
        }
    }
}

fn osis_link(href: &str) -> Option<Link> {
    super::osis::osis_ref(href.trim_start_matches("sword://").rsplit('/').next().unwrap_or(href)).map(|(b, c, v)| {
        let id = canon::canon_id(b, c, v);
        Link::Bible(id, id)
    })
}

pub fn read(root: &Path, conf_path: &Path, sink: &mut dyn Sink) -> Result<()> {
    let c = conf(conf_path)?;
    let p = plan(root, &c)?;
    let mut count = 0u64;
    for (prefix, books) in [("ot", 1..=39i64), ("nt", 40..=66i64)] {
        let Some(mut t) = Testament::open(&p.dir, prefix, p.driver)? else { continue };
        // Commentary entries shared by several verses ("linked" verses) are merged.
        let mut open: Option<((u32, u32, u32), CommentaryEntry)> = None;
        for book in books {
            for (ci, &vc) in KJV_VERSE_COUNTS[(book - 1) as usize].iter().enumerate() {
                let chapter = ci as i64 + 1;
                for verse in 1..=vc as i64 {
                    let idx = kjv_index(book, chapter, verse);
                    let Some((loc, bytes)) = t.entry(idx, p.driver)? else { continue };
                    let raw = if p.utf8 { String::from_utf8_lossy(&bytes).into_owned() } else { bytes.iter().map(|&x| cp1252(x)).collect() };
                    if p.commentary {
                        if let Some((l, e)) = open.as_mut() {
                            if *l == loc {
                                e.chapter_to = chapter;
                                e.verse_to = verse;
                                continue;
                            }
                        }
                        if let Some((_, e)) = open.take() {
                            sink.commentary(e)?;
                        }
                        let (body, _) = html_to_rich(&raw, &|h| osis_link(h));
                        open = Some((loc, CommentaryEntry { book, chapter_from: chapter, verse_from: verse, chapter_to: chapter, verse_to: verse, marker: None, body }));
                    } else {
                        sink.verse(book, chapter, verse, verse_out(&raw, &p.markup, canon::testament_of(book)))?;
                    }
                    count += 1;
                }
            }
            sink.progress(book as u64, 66);
        }
        if let Some((_, e)) = open.take() {
            sink.commentary(e)?;
        }
    }
    if count == 0 {
        return Err(ModuleError::new("empty", "no SWORD entries found (data files missing?)"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    /// zText data: one compressed block of `ulen` zero bytes per `ranges` entry, a block index
    /// with `blocks` entries cycling over the ranges, and `verses` verse entries cycling over the
    /// blocks (each verse = the first 4 bytes of its block).
    fn ztext(ranges: usize, blocks: usize, verses: usize, ulen: usize) -> Testament {
        use std::io::Write;
        let mut data = Vec::new();
        let mut spans = Vec::new();
        for _ in 0..ranges {
            let mut z = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
            z.write_all(&vec![0u8; ulen]).unwrap();
            let c = z.finish().unwrap();
            spans.push((data.len() as u32, c.len() as u32));
            data.extend_from_slice(&c);
        }
        let mut bzs = Vec::new();
        for b in 0..blocks {
            let (start, len) = spans[b % ranges];
            bzs.extend_from_slice(&start.to_le_bytes());
            bzs.extend_from_slice(&len.to_le_bytes());
            bzs.extend_from_slice(&(ulen as u32).to_le_bytes());
        }
        let mut bzv = Vec::new();
        for v in 0..verses {
            bzv.extend_from_slice(&((v % blocks) as u32).to_le_bytes());
            bzv.extend_from_slice(&0u32.to_le_bytes());
            bzv.extend_from_slice(&4u16.to_le_bytes());
        }
        Testament { data, index: bzv, blocks: bzs, cache: HashMap::new(), inflated: 0, budget: MAX_INFLATED }
    }

    /// QA 0.4.0 R2-N4: block entries that name the same compressed bytes inflate them once, however
    /// the verses jump between the entries (the cache holds only a few blocks).
    #[test]
    fn ztext_blocks_with_the_same_bytes_inflate_once() {
        let mut t = ztext(1, 20, 400, 64 * 1024);
        for v in 0..400 {
            assert!(t.entry(v, Driver::Z { wide: false }).unwrap().is_some());
        }
        assert_eq!(t.inflated, 64 * 1024);
    }

    /// QA 0.4.0 R2-N4: an index that makes the verses inflate distinct blocks over and over stops at
    /// the testament's budget instead of inflating without end.
    #[test]
    fn ztext_inflation_has_a_budget() {
        let mut t = ztext(20, 20, 400, 64 * 1024);
        t.budget = 4 * 1024 * 1024;
        let err = (0..400).map(|v| t.entry(v, Driver::Z { wide: false })).find_map(|r| r.err()).expect("budget reached");
        assert_eq!(err.code(), "too-large");
        assert!(t.inflated <= t.budget + 64 * 1024);
    }

    use super::*;

    #[test]
    fn data_path_must_stay_inside_the_module_folder() {
        let root = std::env::temp_dir().join(format!("sozzini-sword-dp-{}", std::process::id()));
        std::fs::create_dir_all(root.join("modules/texts/rawtext/kjv")).unwrap();
        assert!(data_dir(&root, "modules/texts/rawtext/kjv").is_some());
        // A file prefix names its folder.
        assert!(data_dir(&root, "modules/texts/rawtext/kjv/kjv").is_some());
        for bad in ["", "../etc", "modules/../../x", "/etc", "C:\\Windows", "\\\\server\\share", "C:/x", "modules\\texts"] {
            assert!(data_dir(&root, bad).is_none(), "{bad}");
        }
        let _ = std::fs::remove_dir_all(&root);
    }
}
