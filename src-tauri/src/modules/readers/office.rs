//! Word (DOCX) and OpenDocument (ODT) documents as personal books, with their formatting:
//! headings (styles and outline levels), lists, quotations, bold, italic, underline, superscript
//! and footnotes (collected in a closing "Notes" section, marked in the text). Sections start at
//! level-1 and level-2 headings; deeper headings stay inside a section and get a TOC anchor.
//!
//! Only the XML parts are read (`word/document.xml`, `word/styles.xml`, `word/footnotes.xml`,
//! `docProps/core.xml`; `content.xml`, `styles.xml`, `meta.xml`), each bounded in size; images,
//! macros and embedded objects are never touched.
//!
//! Public API (kept small and stable; also used by the regular module import):
//! - [`zip_kind`]: `Some(Detected::Docx | Detected::Odt)` for such a zip, else `None`.
//! - [`probe_docx`] / [`probe_odt`]: title, author, language, description from the document properties.
//! - [`read_docx`] / [`read_odt`]: the whole document into a book `Sink` (sections + TOC).
//! - [`docx_blocks`] (document, styles, footnotes, endnotes) / [`odt_blocks`]: lower level —
//!   `(body blocks, note blocks, truncated)`.
//! - [`emit_sections`], [`notes_title`]: shared by every flat-document reader (HTML too).

use std::collections::HashMap;
use std::io::Read;
use std::path::Path;

use crate::modules::readers::xml::{self, Ev};
use crate::modules::rich::{plain, Block, RichBuilder, Span, MAX_BODY_CHARS, MAX_DOCUMENT_CHARS};
use crate::modules::sniff::Detected;
use crate::modules::writer::{Meta, SectionEntry, Sink};
use crate::modules::{ModuleError, Result};

/// Largest XML part unpacked from a document (a 1,000-page book is a few tens of MB).
const MAX_PART: u64 = 96 * 1024 * 1024;
/// Without headings, a long document is split every this many blocks.
const BLOCKS_PER_SECTION: usize = 80;

/// DOCX or ODT inside a ZIP container (by its parts, not by the file name).
pub fn zip_kind(path: &Path) -> Option<Detected> {
    let f = std::fs::File::open(path).ok()?;
    let mut a = zip::ZipArchive::new(f).ok()?;
    if let Ok(mut m) = a.by_name("mimetype") {
        let mut s = String::new();
        if m.by_ref().take(80).read_to_string(&mut s).is_ok() && s.trim() == "application/vnd.oasis.opendocument.text" {
            return Some(Detected::Odt);
        }
    }
    if a.by_name("word/document.xml").is_ok() {
        return Some(Detected::Docx);
    }
    None
}

/// The named parts of a document (the archive is opened once); a missing part is `None`.
fn parts<const N: usize>(path: &Path, names: [&str; N]) -> Result<[Option<Vec<u8>>; N]> {
    let f = std::fs::File::open(path)?;
    let mut a = zip::ZipArchive::new(f).map_err(|_| ModuleError::new("corrupt", "the document cannot be read"))?;
    let mut out: [Option<Vec<u8>>; N] = std::array::from_fn(|_| None);
    for (slot, name) in out.iter_mut().zip(names) {
        let Ok(file) = a.by_name(name) else { continue };
        if file.size() > MAX_PART {
            return Err(ModuleError::new("too-large", "document part too large"));
        }
        let mut buf = Vec::with_capacity(file.size() as usize);
        file.take(MAX_PART).read_to_end(&mut buf)?;
        *slot = Some(buf);
    }
    Ok(out)
}

fn missing(name: &str) -> ModuleError {
    ModuleError::new("corrupt", format!("{name} missing"))
}

/// Dublin Core fields of `docProps/core.xml` (DOCX) or `meta.xml` (ODT).
fn dc_meta(bytes: &[u8]) -> Result<Meta> {
    let mut meta = Meta::default();
    let mut pull = xml::from_bytes(bytes.to_vec());
    let mut field: Option<String> = None;
    let mut buf = String::new();
    while let Some(ev) = pull.next()? {
        match ev {
            Ev::Start { name, .. } if matches!(name.as_str(), "title" | "creator" | "initial-creator" | "language" | "description" | "rights") => {
                field = Some(name);
                buf.clear();
            }
            Ev::Text(t) if field.is_some() => buf.push_str(&t),
            Ev::End { name } if field.as_deref() == Some(name.as_str()) => {
                let v = buf.trim().to_string();
                match name.as_str() {
                    "title" => meta.title = v,
                    "creator" => meta.author = v,
                    "initial-creator" if meta.author.is_empty() => meta.author = v,
                    "language" => meta.lang = v,
                    "description" => meta.description = v,
                    "rights" => meta.license = v,
                    _ => {}
                }
                field = None;
            }
            _ => {}
        }
    }
    Ok(meta)
}

pub fn probe_docx(path: &Path) -> Result<Meta> {
    let [document, core] = parts(path, ["word/document.xml", "docProps/core.xml"])?;
    document.ok_or_else(|| missing("word/document.xml"))?;
    match core {
        Some(core) => dc_meta(&core),
        None => Ok(Meta::default()),
    }
}

pub fn probe_odt(path: &Path) -> Result<Meta> {
    let [content, meta] = parts(path, ["content.xml", "meta.xml"])?;
    content.ok_or_else(|| missing("content.xml"))?;
    match meta {
        Some(m) => dc_meta(&m),
        None => Ok(Meta::default()),
    }
}

// ---- shared: blocks → sections --------------------------------------------------------------

/// One section being collected by [`emit_sections`].
struct Sec {
    level: i64,
    title: String,
    body: Vec<Block>,
    sub: Vec<(String, String)>,
}

/// Collects sections; a section that would exceed [`MAX_BODY_CHARS`] continues in the next one
/// ("Title (2)", "Title (3)" …), so long chapters and monographs keep all their text.
struct Sections {
    done: Vec<Sec>,
    cur: Sec,
    chars: usize,
    base: String,
    part: usize,
    /// Still the opening section (book title): kept only when it gets text.
    fresh: bool,
}

impl Sections {
    fn start(&mut self, level: i64, title: String) {
        let next = Sec { level, title: title.clone(), body: Vec::new(), sub: Vec::new() };
        let prev = std::mem::replace(&mut self.cur, next);
        if !prev.body.is_empty() || !prev.sub.is_empty() || (!self.fresh && !prev.title.trim().is_empty()) {
            self.done.push(prev);
        }
        self.fresh = false;
        self.chars = 0;
        self.base = title;
        self.part = 1;
    }

    /// Makes room for `n` more characters: starts a continuation when the section is full.
    fn room(&mut self, n: usize) {
        if self.chars + n > MAX_BODY_CHARS && !self.cur.body.is_empty() {
            self.part += 1;
            let title = format!("{} ({})", self.base, self.part);
            let next = Sec { level: self.cur.level, title, body: Vec::new(), sub: Vec::new() };
            self.done.push(std::mem::replace(&mut self.cur, next));
            self.chars = 0;
        }
    }

    fn push(&mut self, b: Block, n: usize) {
        if n > MAX_BODY_CHARS {
            for piece in split_long_block(b, MAX_BODY_CHARS) {
                let pn = plain(std::slice::from_ref(&piece)).chars().count();
                self.room(pn);
                self.chars += pn;
                self.cur.body.push(piece);
            }
            return;
        }
        self.room(n);
        self.chars += n;
        self.cur.body.push(b);
    }
}

/// Moves a cut at a space back while the next word starts with a digit or the word before is a
/// short number or a book-like word followed by numbers ("1 Kor | 13,4" → "| 1 Kor 13,4"), so a
/// Bible reference stays in one block and is linked. At most three words back.
fn ref_safe_cut(text: &str, cut: usize) -> usize {
    // Only numbers right after the cut (chapter and verse) pull the book name along.
    if !text[cut..].trim_start().starts_with(|c: char| c.is_ascii_digit()) {
        return cut;
    }
    let word_before = |at: usize| -> Option<(usize, &str)> {
        let before = text[..at].trim_end();
        let p = before.rfind(' ').filter(|&p| p > 0)?;
        Some((p, &before[p + 1..]))
    };
    let Some((p, book)) = word_before(cut) else { return cut };
    if book.is_empty() || book.chars().count() > 20 || !book.chars().all(|c| c.is_alphabetic() || c == '.') {
        return cut;
    }
    // "1 Kor", "2 Mose", "I Cor": the ordinal goes with the name.
    match word_before(p) {
        Some((q, ordinal)) if matches!(ordinal, "1" | "2" | "3" | "4" | "5" | "I" | "II" | "III" | "1." | "2." | "3.") => q,
        _ => p,
    }
}

/// Cuts a block longer than `max` characters into blocks of the same kind (at a space where
/// possible), so a paragraph without breaks still keeps all its text.
fn split_long_block(b: Block, max: usize) -> Vec<Block> {
    let Block { k, s, ids } = b;
    let mut out = Vec::new();
    let mut cur = Block { k: k.clone(), s: Vec::new(), ids };
    let mut n = 0;
    for span in s {
        let mut rest = span.t.clone();
        loop {
            let len = rest.chars().count();
            if n + len <= max {
                n += len;
                if !rest.is_empty() {
                    cur.s.push(Span { t: rest, ..span.clone() });
                }
                break;
            }
            let at = rest.char_indices().nth(max - n).map(|(i, _)| i).unwrap_or(rest.len());
            let cut = ref_safe_cut(&rest, rest[..at].rfind(' ').filter(|&i| i > 0).unwrap_or(at));
            if cut > 0 {
                cur.s.push(Span { t: rest[..cut].to_string(), ..span.clone() });
            }
            rest = rest[cut..].trim_start().to_string();
            out.push(std::mem::replace(&mut cur, Block { k: k.clone(), s: Vec::new(), ids: Vec::new() }));
            n = 0;
        }
    }
    if !cur.s.is_empty() {
        out.push(cur);
    }
    out
}

/// Splits converted blocks into sections at `h1`/`h2` headings and writes them with their TOC
/// (deeper headings become anchored TOC entries inside their section). `notes` (footnotes) form
/// a closing section titled `notes_title`. No section exceeds [`MAX_BODY_CHARS`]: longer ones
/// continue in numbered sections, so nothing is cut.
pub fn emit_sections(blocks: Vec<Block>, fallback_title: &str, notes: Vec<Block>, notes_title: &str, sink: &mut dyn Sink) -> Result<()> {
    let headed = blocks.iter().any(|b| b.k == "h1" || b.k == "h2");
    let mut secs = Sections { done: Vec::new(), cur: Sec { level: 1, title: fallback_title.to_string(), body: Vec::new(), sub: Vec::new() }, chars: 0, base: fallback_title.to_string(), part: 1, fresh: true };
    let mut anchor_n = 0;
    for mut b in blocks {
        let text = plain(std::slice::from_ref(&b));
        let n = text.chars().count();
        if (b.k == "h1" || b.k == "h2") && !text.trim().is_empty() {
            secs.start(if b.k == "h1" { 1 } else { 2 }, text.trim().to_string());
            continue;
        }
        if !headed && secs.cur.body.len() >= BLOCKS_PER_SECTION && b.k != "h3" {
            secs.start(1, text.trim().chars().take(60).collect());
        }
        // Text before the first heading of a book without a title: named after its first line.
        if secs.cur.title.trim().is_empty() && secs.cur.body.is_empty() && !text.trim().is_empty() {
            let first: String = text.trim().chars().take(60).collect();
            secs.cur.title = first.clone();
            secs.base = first;
        }
        secs.room(n.min(MAX_BODY_CHARS));
        if b.k == "h3" && !text.trim().is_empty() {
            if b.ids.is_empty() {
                anchor_n += 1;
                b.ids.push(format!("h-{anchor_n}"));
            }
            secs.cur.sub.push((text.trim().to_string(), b.ids[0].clone()));
        }
        secs.push(b, n);
    }
    if !notes.is_empty() {
        secs.start(1, notes_title.to_string());
        for b in notes {
            let n = plain(std::slice::from_ref(&b)).chars().count();
            secs.push(b, n);
        }
    }
    let Sections { mut done, cur, .. } = secs;
    done.push(cur);
    let total = done.len() as u64;
    let mut any = false;
    for (i, s) in done.into_iter().enumerate() {
        if s.body.is_empty() && s.sub.is_empty() && s.title.trim().is_empty() {
            continue;
        }
        let id = sink.section(SectionEntry { level: s.level, title: s.title.clone(), anchor: None, page: None, body: s.body })?;
        sink.toc(s.level, &s.title, id, None);
        for (title, anchor) in &s.sub {
            sink.toc(3, title, id, Some(anchor));
        }
        sink.progress(i as u64 + 1, total);
        any = true;
    }
    if !any {
        return Err(ModuleError::new("empty", "no text"));
    }
    Ok(())
}

/// Title of the closing footnote section in the book's language.
pub fn notes_title(lang: &str) -> &'static str {
    match lang {
        "de" => "Anmerkungen",
        "pl" => "Przypisy",
        _ => "Notes",
    }
}

// ---- formatting state -----------------------------------------------------------------------

#[derive(Debug, Clone, Copy, Default, PartialEq)]
struct Fmt {
    b: bool,
    i: bool,
    u: bool,
    sup: bool,
}

impl Fmt {
    fn or(self, o: Fmt) -> Fmt {
        Fmt { b: self.b || o.b, i: self.i || o.i, u: self.u || o.u, sup: self.sup || o.sup }
    }
}

fn apply(rb: &mut RichBuilder, f: Fmt, on: bool) {
    if f.b {
        rb.bold(on);
    }
    if f.i {
        rb.italic(on);
    }
    if f.u {
        rb.underline(on);
    }
    if f.sup {
        rb.sup(on);
    }
}

/// Block kind of a style by its (English, built-in) name.
fn kind_by_name(name: &str) -> Option<&'static str> {
    let n = name.to_ascii_lowercase().replace("_20_", " ");
    if n == "title" {
        return Some("h1");
    }
    if let Some(level) = n.strip_prefix("heading").map(str::trim).and_then(|d| d.parse::<u8>().ok()) {
        return Some(match level {
            1 => "h1",
            2 => "h2",
            _ => "h3",
        });
    }
    if n == "quote" || n == "intense quote" || n == "quotations" {
        return Some("q");
    }
    if n.starts_with("list") {
        return Some("li");
    }
    None
}

fn heading_kind(outline_level: u8) -> &'static str {
    match outline_level {
        0 | 1 => "h1",
        2 => "h2",
        _ => "h3",
    }
}

fn on(v: Option<&str>) -> bool {
    !matches!(v, Some("0" | "false" | "off" | "none"))
}

// ---- DOCX -----------------------------------------------------------------------------------

#[derive(Debug, Clone, Default)]
struct DocxStyle {
    name: String,
    based_on: Option<String>,
    /// `w:outlineLvl` (0-based) of the style.
    outline: Option<u8>,
    numbered: bool,
    fmt: Fmt,
}

fn docx_styles(bytes: &[u8]) -> Result<HashMap<String, DocxStyle>> {
    let mut out = HashMap::new();
    let mut pull = xml::from_bytes(bytes.to_vec());
    let mut cur: Option<(String, DocxStyle)> = None;
    let mut in_rpr = false;
    while let Some(ev) = pull.next()? {
        match &ev {
            Ev::Start { name, .. } if name == "style" => cur = ev.attr("styleId").map(|id| (id.to_string(), DocxStyle::default())),
            Ev::End { name } if name == "style" => {
                if let Some((id, s)) = cur.take() {
                    out.insert(id, s);
                }
            }
            Ev::Start { name, .. } if name == "rPr" => in_rpr = true,
            Ev::End { name } if name == "rPr" => in_rpr = false,
            Ev::Start { name, .. } | Ev::Empty { name, .. } => {
                let Some((_, s)) = cur.as_mut() else { continue };
                let val = ev.attr("val");
                match name.as_str() {
                    "name" => s.name = val.unwrap_or("").to_string(),
                    "basedOn" => s.based_on = val.map(str::to_string),
                    "outlineLvl" => s.outline = val.and_then(|v| v.parse().ok()),
                    "numPr" => s.numbered = true,
                    "b" if in_rpr => s.fmt.b = on(val),
                    "i" if in_rpr => s.fmt.i = on(val),
                    "u" if in_rpr => s.fmt.u = on(val),
                    "vertAlign" if in_rpr => s.fmt.sup = val == Some("superscript"),
                    _ => {}
                }
            }
            _ => {}
        }
    }
    Ok(out)
}

/// Block kind and paragraph formatting of a paragraph style (follows `basedOn`).
fn docx_para_kind(styles: &HashMap<String, DocxStyle>, id: &str) -> (Option<&'static str>, bool, bool) {
    let mut at = Some(id.to_string());
    let mut numbered = false;
    for _ in 0..10 {
        let Some(s) = at.as_ref().and_then(|i| styles.get(i)) else { break };
        let lower = s.name.to_ascii_lowercase();
        if lower.starts_with("toc ") || lower == "toc heading" {
            return (None, false, true);
        }
        numbered |= s.numbered;
        if let Some(k) = kind_by_name(&s.name) {
            return (Some(k), numbered, false);
        }
        if let Some(l) = s.outline.filter(|l| *l < 9) {
            return (Some(heading_kind(l + 1)), numbered, false);
        }
        at = s.based_on.clone();
    }
    (None, numbered, false)
}

fn docx_char_fmt(styles: &HashMap<String, DocxStyle>, id: &str) -> Fmt {
    let mut at = Some(id.to_string());
    let mut f = Fmt::default();
    for _ in 0..10 {
        let Some(s) = at.as_ref().and_then(|i| styles.get(i)) else { break };
        f = f.or(s.fmt);
        let lower = s.name.to_ascii_lowercase();
        if lower == "strong" {
            f.b = true;
        } else if lower == "emphasis" {
            f.i = true;
        }
        at = s.based_on.clone();
    }
    f
}

/// Converts `word/document.xml` (with its footnotes and endnotes) to blocks. Note references
/// become superscript numbers (one sequence for both kinds); the note texts are returned as the
/// second list, footnotes first.
pub fn docx_blocks(document: &[u8], styles: Option<&[u8]>, footnotes: Option<&[u8]>, endnotes: Option<&[u8]>) -> Result<(Vec<Block>, Vec<Block>, bool)> {
    let styles = match styles {
        Some(s) => docx_styles(s)?,
        None => HashMap::new(),
    };
    // Keyed by kind and id ("footnote:2", "endnote:2"): both parts number their notes from 1.
    let mut note_numbers: HashMap<String, usize> = HashMap::new();
    let (blocks, mut truncated) = docx_walk(document, &styles, &mut note_numbers, false)?;
    let mut notes = Vec::new();
    if !note_numbers.is_empty() {
        for part in [footnotes, endnotes].into_iter().flatten() {
            let (n, cut) = docx_walk(part, &styles, &mut note_numbers, true)?;
            notes.extend(n);
            truncated |= cut;
        }
    }
    Ok((blocks, notes, truncated))
}

/// One pass over a DOCX part. `notes_pass`: the part is `footnotes.xml`; only footnotes with a
/// number from the body pass are kept, each opening with its number.
fn docx_walk(bytes: &[u8], styles: &HashMap<String, DocxStyle>, notes: &mut HashMap<String, usize>, notes_pass: bool) -> Result<(Vec<Block>, bool)> {
    let mut rb = RichBuilder::with_limit(MAX_DOCUMENT_CHARS);
    let mut pull = xml::from_bytes(bytes.to_vec());
    let mut in_ppr = false;
    let mut in_rpr = false;
    let mut in_t = false;
    let mut skip_para = false;
    let mut para_kind: Option<&'static str> = None;
    let mut para_numbered = false;
    let mut para_fmt = Fmt::default();
    let mut para_open = false;
    let mut run_fmt = Fmt::default();
    let mut run_applied = Fmt::default();
    let mut keep_note = !notes_pass;
    let mut note_number: Option<usize> = None;
    let mut first_in_note = false;
    let mut hidden = false;
    // Inside `mc:Fallback`: the same content again for old readers (the `mc:Choice` is read).
    let mut fallback = 0usize;
    while let Some(ev) = pull.next()? {
        match &ev {
            Ev::Start { name, .. } if name == "Fallback" => fallback += 1,
            Ev::End { name } if name == "Fallback" => fallback = fallback.saturating_sub(1),
            _ if fallback > 0 => {}
            Ev::Start { name, .. } if notes_pass && (name == "footnote" || name == "endnote") => {
                note_number = ev.attr("id").and_then(|id| notes.get(&format!("{name}:{id}")).copied());
                keep_note = note_number.is_some();
                first_in_note = true;
            }
            Ev::End { name } if notes_pass && (name == "footnote" || name == "endnote") => keep_note = false,
            _ if !keep_note => {}
            Ev::Start { name, .. } if name == "p" => {
                para_kind = None;
                para_numbered = false;
                para_fmt = Fmt::default();
                para_open = false;
                skip_para = false;
            }
            Ev::Start { name, .. } if name == "pPr" => in_ppr = true,
            Ev::End { name } if name == "pPr" => in_ppr = false,
            Ev::Start { name, .. } | Ev::Empty { name, .. } if in_ppr && !in_rpr => match name.as_str() {
                "pStyle" => {
                    let (k, numbered, toc) = docx_para_kind(styles, ev.attr("val").unwrap_or(""));
                    para_kind = k.or(para_kind);
                    para_numbered |= numbered;
                    skip_para |= toc;
                    if let Some(s) = ev.attr("val").and_then(|v| styles.get(v)) {
                        para_fmt = s.fmt;
                    }
                }
                "numPr" => para_numbered = true,
                "outlineLvl" => {
                    if let Some(l) = ev.attr("val").and_then(|v| v.parse::<u8>().ok()).filter(|l| *l < 9) {
                        para_kind = Some(heading_kind(l + 1));
                    }
                }
                "rPr" => in_rpr = true,
                _ => {}
            },
            Ev::End { name } if name == "p" => {
                if para_open {
                    apply(&mut rb, para_fmt, false);
                    rb.block("p");
                }
                para_open = false;
            }
            Ev::Start { name, .. } if name == "r" => {
                run_fmt = Fmt::default();
                run_applied = Fmt::default();
                hidden = false;
            }
            Ev::Start { name, .. } if name == "rPr" => in_rpr = true,
            Ev::End { name } if name == "rPr" => in_rpr = false,
            Ev::Start { name, .. } | Ev::Empty { name, .. } if in_rpr && !in_ppr => {
                let val = ev.attr("val");
                match name.as_str() {
                    "b" => run_fmt.b = on(val),
                    "i" => run_fmt.i = on(val),
                    "u" => run_fmt.u = on(val),
                    "vertAlign" => run_fmt.sup = val == Some("superscript"),
                    "rStyle" => run_fmt = run_fmt.or(docx_char_fmt(styles, val.unwrap_or(""))),
                    // Hidden text (`w:vanish`) is not shown in Word either.
                    "vanish" => hidden = on(val),
                    _ => {}
                }
            }
            Ev::End { name } if name == "r" => {
                apply(&mut rb, run_applied, false);
                run_applied = Fmt::default();
            }
            Ev::Start { name, .. } if name == "t" => in_t = true,
            Ev::End { name } if name == "t" => in_t = false,
            Ev::Text(t) if in_t && !skip_para && !hidden => {
                open_para(&mut rb, &mut para_open, para_kind, para_numbered, para_fmt);
                if first_in_note {
                    first_in_note = false;
                    note_marker(&mut rb, note_number);
                }
                if run_applied != run_fmt {
                    apply(&mut rb, run_applied, false);
                    apply(&mut rb, run_fmt, true);
                    run_applied = run_fmt;
                }
                rb.text(t);
            }
            Ev::Empty { name, .. } if (name == "tab" || name == "br" || name == "cr") && para_open => rb.text(" "),
            Ev::Empty { name, .. } if (name == "footnoteReference" || name == "endnoteReference") && !notes_pass && !skip_para => {
                if let Some(id) = ev.attr("id") {
                    let kind = if name == "footnoteReference" { "footnote" } else { "endnote" };
                    let n = notes.len() + 1;
                    let n = *notes.entry(format!("{kind}:{id}")).or_insert(n);
                    open_para(&mut rb, &mut para_open, para_kind, para_numbered, para_fmt);
                    rb.sup(true);
                    rb.text(&n.to_string());
                    rb.sup(false);
                }
            }
            _ => {}
        }
    }
    let truncated = rb.truncated;
    Ok((rb.finish(), truncated))
}

fn open_para(rb: &mut RichBuilder, open: &mut bool, kind: Option<&'static str>, numbered: bool, fmt: Fmt) {
    if *open {
        return;
    }
    let k = kind.unwrap_or(if numbered { "li" } else { "p" });
    rb.block(k);
    // Headings carry their own weight; paragraph-style bold applies to body text only.
    if !k.starts_with('h') {
        apply(rb, fmt, true);
    }
    *open = true;
}

fn note_marker(rb: &mut RichBuilder, n: Option<usize>) {
    if let Some(n) = n {
        rb.sup(true);
        rb.text(&n.to_string());
        rb.sup(false);
        rb.text(" ");
    }
}

pub fn read_docx(path: &Path, meta: &Meta, sink: &mut dyn Sink) -> Result<()> {
    let [document, styles, footnotes, endnotes] = parts(path, ["word/document.xml", "word/styles.xml", "word/footnotes.xml", "word/endnotes.xml"])?;
    let document = document.ok_or_else(|| missing("word/document.xml"))?;
    let (blocks, notes, truncated) = docx_blocks(&document, styles.as_deref(), footnotes.as_deref(), endnotes.as_deref())?;
    if truncated {
        sink.truncated();
    }
    emit_sections(blocks, &meta.title, notes, notes_title(&meta.lang), sink)
}

// ---- ODT ------------------------------------------------------------------------------------

#[derive(Debug, Clone, Default)]
struct OdtStyle {
    parent: Option<String>,
    outline: Option<u8>,
    fmt: Fmt,
}

/// Paragraph and text styles of `styles.xml` and the automatic styles of `content.xml`.
fn odt_styles(bytes: &[u8], out: &mut HashMap<String, OdtStyle>) -> Result<()> {
    let mut pull = xml::from_bytes(bytes.to_vec());
    let mut cur: Option<(String, OdtStyle)> = None;
    while let Some(ev) = pull.next()? {
        match &ev {
            Ev::Start { name, .. } | Ev::Empty { name, .. } if name == "style" => {
                let s = OdtStyle {
                    parent: ev.attr("parent-style-name").map(str::to_string),
                    outline: ev.attr("default-outline-level").and_then(|v| v.parse().ok()),
                    fmt: Fmt::default(),
                };
                let id = ev.attr("name").unwrap_or("").to_string();
                if matches!(ev, Ev::Empty { .. }) {
                    out.insert(id, s);
                } else {
                    cur = Some((id, s));
                }
            }
            Ev::End { name } if name == "style" => {
                if let Some((id, s)) = cur.take() {
                    out.insert(id, s);
                }
            }
            Ev::Start { name, .. } | Ev::Empty { name, .. } if name == "text-properties" => {
                if let Some((_, s)) = cur.as_mut() {
                    s.fmt.b |= ev.attr("font-weight").is_some_and(|w| w == "bold" || w.parse::<u32>().is_ok_and(|n| n >= 600));
                    s.fmt.i |= ev.attr("font-style").is_some_and(|w| w == "italic" || w == "oblique");
                    s.fmt.u |= ev.attr("text-underline-style").is_some_and(|w| w != "none");
                    s.fmt.sup |= ev.attr("text-position").is_some_and(|w| w.starts_with("super") || w.trim_start().starts_with(|c: char| c.is_ascii_digit() && c != '0'));
                }
            }
            _ => {}
        }
    }
    Ok(())
}

fn odt_resolve(styles: &HashMap<String, OdtStyle>, id: &str) -> (Option<&'static str>, Fmt) {
    let mut at = Some(id.to_string());
    let mut fmt = Fmt::default();
    let mut kind = None;
    for _ in 0..10 {
        let Some(name) = at.clone() else { break };
        if kind.is_none() {
            kind = kind_by_name(&name).or_else(|| styles.get(&name).and_then(|s| s.outline).map(heading_kind));
        }
        let Some(s) = styles.get(&name) else { break };
        fmt = fmt.or(s.fmt);
        at = s.parent.clone();
    }
    (kind, fmt)
}

/// Converts ODT `content.xml` (with the styles of `styles.xml`) to blocks and footnotes.
pub fn odt_blocks(content: &[u8], styles_xml: Option<&[u8]>) -> Result<(Vec<Block>, Vec<Block>, bool)> {
    let mut styles = HashMap::new();
    if let Some(s) = styles_xml {
        odt_styles(s, &mut styles)?;
    }
    odt_styles(content, &mut styles)?;
    let mut main = RichBuilder::with_limit(MAX_DOCUMENT_CHARS);
    let mut notes = RichBuilder::with_limit(MAX_DOCUMENT_CHARS);
    let mut pull = xml::from_bytes(content.to_vec());
    let mut in_body = false;
    let mut skip = 0usize;
    let mut list_depth = 0usize;
    let mut note_body = 0usize;
    let mut in_citation = false;
    let mut citation = String::new();
    let mut note_n = 0usize;
    let mut note_paras = 0usize;
    // Open paragraphs and spans: formatting to undo at their end.
    let mut para_stack: Vec<Fmt> = Vec::new();
    let mut span_stack: Vec<Fmt> = Vec::new();
    while let Some(ev) = pull.next()? {
        let rb = if note_body > 0 { &mut notes } else { &mut main };
        match &ev {
            Ev::Start { name, .. } if name == "body" => in_body = true,
            _ if !in_body => {}
            Ev::Start { name, .. } if matches!(name.as_str(), "annotation" | "tracked-changes" | "table-of-content" | "alphabetical-index" | "sequence-decls" | "frame") => {
                skip += 1;
            }
            Ev::End { name } if matches!(name.as_str(), "annotation" | "tracked-changes" | "table-of-content" | "alphabetical-index" | "sequence-decls" | "frame") => {
                skip = skip.saturating_sub(1);
            }
            _ if skip > 0 => {}
            Ev::Start { name, .. } if name == "list" => list_depth += 1,
            Ev::End { name } if name == "list" => list_depth = list_depth.saturating_sub(1),
            Ev::Start { name, .. } if name == "note-citation" => {
                in_citation = true;
                citation.clear();
            }
            Ev::End { name } if name == "note-citation" => {
                in_citation = false;
                note_n += 1;
                let mark = if citation.trim().is_empty() { note_n.to_string() } else { citation.trim().to_string() };
                rb.sup(true);
                rb.text(&mark);
                rb.sup(false);
                citation = mark;
            }
            Ev::Text(t) if in_citation => citation.push_str(t),
            Ev::Start { name, .. } if name == "note-body" => {
                note_body += 1;
                note_paras = 0;
                notes.block("p");
                notes.sup(true);
                notes.text(&citation);
                notes.sup(false);
                notes.text(" ");
            }
            Ev::End { name } if name == "note-body" => {
                note_body = note_body.saturating_sub(1);
                notes.block("p");
            }
            Ev::Start { name, .. } if name == "h" || name == "p" => {
                let (style_kind, fmt) = odt_resolve(&styles, ev.attr("style-name").unwrap_or(""));
                let kind = if name == "h" {
                    let level = ev.attr("outline-level").and_then(|l| l.parse::<u8>().ok()).unwrap_or(1);
                    heading_kind(level)
                } else if let Some(k) = style_kind {
                    k
                } else if list_depth > 0 {
                    "li"
                } else {
                    "p"
                };
                // The first paragraph of a note continues the line of its number.
                if note_body == 0 || note_paras > 0 {
                    rb.block(kind);
                }
                if note_body > 0 {
                    note_paras += 1;
                }
                let f = if kind.starts_with('h') { Fmt::default() } else { fmt };
                apply(rb, f, true);
                para_stack.push(f);
            }
            Ev::End { name } if name == "h" || name == "p" => {
                if let Some(f) = para_stack.pop() {
                    apply(rb, f, false);
                }
                if note_body == 0 {
                    rb.block("p");
                }
            }
            Ev::Start { name, .. } if name == "span" => {
                let (_, f) = odt_resolve(&styles, ev.attr("style-name").unwrap_or(""));
                apply(rb, f, true);
                span_stack.push(f);
            }
            Ev::End { name } if name == "span" => {
                if let Some(f) = span_stack.pop() {
                    apply(rb, f, false);
                }
            }
            Ev::Empty { name, .. } if name == "s" || name == "tab" || name == "line-break" => rb.text(" "),
            Ev::Text(t) if !para_stack.is_empty() => rb.text(t),
            _ => {}
        }
    }
    let truncated = main.truncated || notes.truncated;
    Ok((main.finish(), notes.finish(), truncated))
}

pub fn read_odt(path: &Path, meta: &Meta, sink: &mut dyn Sink) -> Result<()> {
    let [content, styles] = parts(path, ["content.xml", "styles.xml"])?;
    let content = content.ok_or_else(|| missing("content.xml"))?;
    let (blocks, notes, truncated) = odt_blocks(&content, styles.as_deref())?;
    if truncated {
        sink.truncated();
    }
    emit_sections(blocks, &meta.title, notes, notes_title(&meta.lang), sink)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spans(blocks: &[Block]) -> Vec<(String, String)> {
        blocks.iter().map(|b| (b.k.clone(), plain(std::slice::from_ref(b)))).collect()
    }

    const DOCX_STYLES: &[u8] = br#"<w:styles xmlns:w="w"><w:style w:type="paragraph" w:styleId="berschrift1"><w:name w:val="heading 1"/><w:basedOn w:val="Standard"/></w:style>
<w:style w:type="paragraph" w:styleId="Ueber3"><w:name w:val="Meine Unterueberschrift"/><w:pPr><w:outlineLvl w:val="2"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Listenabsatz"><w:name w:val="List Paragraph"/></w:style>
<w:style w:type="paragraph" w:styleId="Verzeichnis1"><w:name w:val="toc 1"/></w:style>
<w:style w:type="character" w:styleId="Fett"><w:name w:val="Strong"/></w:style></w:styles>"#;

    #[test]
    fn docx_headings_lists_formatting_and_footnotes() {
        let doc = br#"<w:document xmlns:w="w"><w:body>
<w:p><w:pPr><w:pStyle w:val="Verzeichnis1"/></w:pPr><w:r><w:t>Inhalt 1</w:t></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="berschrift1"/></w:pPr><w:r><w:t>Modul 3: Paulus</w:t></w:r></w:p>
<w:p><w:r><w:t xml:space="preserve">In </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>Kol 2,16</w:t></w:r><w:r><w:rPr><w:i w:val="1"/></w:rPr><w:t xml:space="preserve"> geht es</w:t></w:r><w:r><w:footnoteReference w:id="2"/></w:r><w:r><w:t>.</w:t></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="Ueber3"/></w:pPr><w:r><w:t>Gegner</w:t></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:rPr><w:rStyle w:val="Fett"/></w:rPr><w:t>Fest</w:t></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="Listenabsatz"/></w:pPr><w:r><w:t>Neumond</w:t></w:r></w:p>
<w:p/></w:body></w:document>"#;
        let notes = br#"<w:footnotes xmlns:w="w"><w:footnote w:type="separator" w:id="0"><w:p><w:r><w:t>---</w:t></w:r></w:p></w:footnote><w:footnote w:id="2"><w:p><w:r><w:footnoteRef/></w:r><w:r><w:t>Vgl. Gal 4,10.</w:t></w:r></w:p></w:footnote></w:footnotes>"#;
        let (blocks, foot, _) = docx_blocks(doc, Some(DOCX_STYLES), Some(notes), None).unwrap();
        assert_eq!(
            spans(&blocks),
            vec![
                ("h1".into(), "Modul 3: Paulus".into()),
                ("p".into(), "In Kol 2,16 geht es1.".into()),
                ("h3".into(), "Gegner".into()),
                ("li".into(), "Fest".into()),
                ("li".into(), "Neumond".into()),
            ]
        );
        let p = &blocks[1].s;
        assert!(p.iter().any(|s| s.t.trim() == "Kol 2,16" && s.b && !s.i), "{p:?}");
        assert!(p.iter().any(|s| s.t.contains("geht es") && s.i && !s.b), "{p:?}");
        assert!(p.iter().any(|s| s.t == "1" && s.sup), "{p:?}");
        assert!(blocks[3].s[0].b, "character style Strong is bold");
        assert_eq!(spans(&foot), vec![("p".into(), "1 Vgl. Gal 4,10.".into())]);
    }

    #[test]
    fn long_paragraphs_are_not_cut_inside_a_reference() {
        let text = "aaa bbb 1 Kor 13,4 ccc";
        // A cut before "13,4" moves before "Kor" and its ordinal "1".
        assert_eq!(&text[ref_safe_cut(text, 13)..], " 1 Kor 13,4 ccc");
        let de = "Text bei Joh 3,16 weiter";
        assert_eq!(&de[ref_safe_cut(de, 12)..], " Joh 3,16 weiter");
        // Before ordinary words the cut stays where it is.
        assert_eq!(ref_safe_cut(text, 3), 3);
        assert_eq!(ref_safe_cut(text, 18), 18);
    }

    #[test]
    fn docx_endnotes_alternate_content_and_hidden_text() {
        let doc = br#"<w:document xmlns:w="w" xmlns:mc="mc"><w:body>
<w:p><w:r><w:t xml:space="preserve">Eins</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r><w:r><w:t xml:space="preserve"> zwei</w:t></w:r><w:r><w:endnoteReference w:id="1"/></w:r><w:r><w:rPr><w:vanish/></w:rPr><w:t>VERBORGEN</w:t></w:r></w:p>
<w:p><mc:AlternateContent><mc:Choice Requires="wps"><w:r><w:t>Kasten</w:t></w:r></mc:Choice><mc:Fallback><w:r><w:t>Kasten</w:t></w:r></mc:Fallback></mc:AlternateContent></w:p>
</w:body></w:document>"#;
        let foot = br#"<w:footnotes xmlns:w="w"><w:footnote w:id="1"><w:p><w:r><w:t>Fussnote</w:t></w:r></w:p></w:footnote></w:footnotes>"#;
        let end = br#"<w:endnotes xmlns:w="w"><w:endnote w:id="1"><w:p><w:r><w:t>Endnote</w:t></w:r></w:p></w:endnote></w:endnotes>"#;
        let (blocks, notes, _) = docx_blocks(doc, None, Some(foot), Some(end)).unwrap();
        assert_eq!(spans(&blocks), vec![("p".into(), "Eins1 zwei2".into()), ("p".into(), "Kasten".into())]);
        // Same id in both parts: two notes, numbered in reading order.
        assert_eq!(spans(&notes), vec![("p".into(), "1 Fussnote".into()), ("p".into(), "2 Endnote".into())]);
    }

    #[test]
    fn odt_headings_lists_spans_and_notes() {
        let content = br#"<office:document-content xmlns:office="o" xmlns:text="t" xmlns:style="s" xmlns:fo="f">
<office:automatic-styles><style:style style:name="T1" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style>
<style:style style:name="P1" style:family="paragraph" style:parent-style-name="Quotations"/></office:automatic-styles>
<office:body><office:text><text:sequence-decls><text:sequence-decl text:name="x"/></text:sequence-decls>
<text:table-of-content><text:index-body><text:p>Inhalt</text:p></text:index-body></text:table-of-content>
<text:h text:outline-level="1">Sabbat</text:h>
<text:p>Siehe <text:span text:style-name="T1">Mk 2,27</text:span><text:note text:id="n1" text:note-class="footnote"><text:note-citation>1</text:note-citation><text:note-body><text:p>Auch Mt 12,8.</text:p></text:note-body></text:note> heute.</text:p>
<text:h text:outline-level="3">Antwort</text:h>
<text:list><text:list-item><text:p>Erstens</text:p></text:list-item></text:list>
<text:p text:style-name="P1">Zitat</text:p>
</office:text></office:body></office:document-content>"#;
        let (blocks, notes, _) = odt_blocks(content, None).unwrap();
        assert_eq!(
            spans(&blocks),
            vec![
                ("h1".into(), "Sabbat".into()),
                ("p".into(), "Siehe Mk 2,271 heute.".into()),
                ("h3".into(), "Antwort".into()),
                ("li".into(), "Erstens".into()),
                ("q".into(), "Zitat".into()),
            ]
        );
        assert!(blocks[1].s.iter().any(|s| s.t.trim() == "Mk 2,27" && s.b));
        assert!(blocks[1].s.iter().any(|s| s.t == "1" && s.sup));
        assert_eq!(spans(&notes), vec![("p".into(), "1 Auch Mt 12,8.".into())]);
    }
}
