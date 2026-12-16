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
use crate::modules::rich::{is_note_marker, plain, Block, Link, RichBuilder, Span, MAX_BODY_CHARS, MAX_DOCUMENT_CHARS};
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
    if docx_main_part(&mut a).is_some() {
        return Some(Detected::Docx);
    }
    None
}

type Archive = zip::ZipArchive<std::fs::File>;

/// One part of the archive (bounded); `None` if it is missing.
fn part(a: &mut Archive, name: &str) -> Result<Option<Vec<u8>>> {
    if a.index_for_name(name).is_some_and(|i| crate::modules::import::member_encrypted(a, i)) {
        return Err(ModuleError::new("encrypted", "the document is password-protected"));
    }
    let Ok(file) = a.by_name(name) else { return Ok(None) };
    if file.size() > MAX_PART {
        return Err(ModuleError::new("too-large", "document part too large"));
    }
    let mut buf = Vec::with_capacity(file.size() as usize);
    file.take(MAX_PART).read_to_end(&mut buf)?;
    Ok(Some(buf))
}

/// The named parts of a document (the archive is opened once); a missing part is `None`.
fn parts<const N: usize>(path: &Path, names: [&str; N]) -> Result<[Option<Vec<u8>>; N]> {
    let mut a = open_archive(path)?;
    let mut out: [Option<Vec<u8>>; N] = std::array::from_fn(|_| None);
    for (slot, name) in out.iter_mut().zip(names) {
        *slot = part(&mut a, name)?;
    }
    Ok(out)
}

fn open_archive(path: &Path) -> Result<Archive> {
    let f = std::fs::File::open(path)?;
    zip::ZipArchive::new(f).map_err(|_| ModuleError::new("corrupt", "the document cannot be read"))
}

/// Relationships of an OPC part (`_rels/….rels`): (type suffix after the last `/`, target).
/// Transitional and Strict relationship types end the same way (`/officeDocument`, `/styles` …).
fn rels(bytes: &[u8]) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut pull = xml::from_bytes(bytes.to_vec());
    while let Ok(Some(ev)) = pull.next() {
        if let Ev::Start { name, .. } | Ev::Empty { name, .. } = &ev {
            if name == "Relationship" && ev.attr("TargetMode").is_none_or(|m| !m.eq_ignore_ascii_case("External")) {
                let kind = ev.attr("Type").unwrap_or("").rsplit('/').next().unwrap_or("").to_string();
                out.push((kind, ev.attr("Target").unwrap_or("").to_string()));
            }
        }
        if out.len() > 4096 {
            break;
        }
    }
    out
}

/// Archive name of a relationship target: absolute (`/word/x.xml`) or relative to `base_dir`
/// (`word`), with `..` resolved; `None` if it leaves the archive.
fn resolve_target(base_dir: &str, target: &str) -> Option<String> {
    let target = target.split(['#', '?']).next().unwrap_or("");
    let joined = if let Some(abs) = target.strip_prefix('/') { abs.to_string() } else if base_dir.is_empty() { target.to_string() } else { format!("{base_dir}/{target}") };
    let mut segs: Vec<&str> = Vec::new();
    for s in joined.split('/') {
        match s {
            "" | "." => {}
            ".." => {
                segs.pop()?;
            }
            s => segs.push(s),
        }
    }
    (!segs.is_empty()).then(|| segs.join("/"))
}

/// Name of the main document part: `word/document.xml` as Word, LibreOffice, Google Docs and
/// pandoc write it, else the `officeDocument` relationship of the package (Word for the web and
/// some converters write `word/document2.xml`).
fn docx_main_part(a: &mut Archive) -> Option<String> {
    if a.by_name("word/document.xml").is_ok() {
        return Some("word/document.xml".into());
    }
    let root = part(a, "_rels/.rels").ok()??;
    let target = rels(&root).into_iter().find(|(k, _)| k == "officeDocument").map(|(_, t)| t)?;
    let name = resolve_target("", &target)?;
    // Only WordprocessingML: a spreadsheet or presentation names `xl/…` or `ppt/…`. The root
    // element is in the first bytes: the part is not decompressed in full.
    let mut head = Vec::with_capacity(4096);
    a.by_name(&name).ok()?.take(4096).read_to_end(&mut head).ok()?;
    let root_el = crate::modules::sniff::xml_root(&crate::modules::sniff::decode_text(&head));
    (root_el.as_deref() == Some("document")).then_some(name)
}

/// The parts of a DOCX: main document, styles, footnotes, endnotes and core properties, found
/// through the package relationships (fixed names as fallback).
struct DocxParts {
    document: Vec<u8>,
    styles: Option<Vec<u8>>,
    footnotes: Option<Vec<u8>>,
    endnotes: Option<Vec<u8>>,
}

fn docx_parts(path: &Path) -> Result<DocxParts> {
    let mut a = open_archive(path)?;
    let main = docx_main_part(&mut a).ok_or_else(|| missing("word/document.xml"))?;
    let (dir, file) = main.rsplit_once('/').unwrap_or(("", main.as_str()));
    let rels_name = if dir.is_empty() { format!("_rels/{file}.rels") } else { format!("{dir}/_rels/{file}.rels") };
    let doc_rels = part(&mut a, &rels_name)?.map(|b| rels(&b)).unwrap_or_default();
    let mut named = |kind: &str, fallback: &str| -> Result<Option<Vec<u8>>> {
        let by_rel = doc_rels.iter().find(|(k, _)| k == kind).and_then(|(_, t)| resolve_target(dir, t));
        if let Some(name) = by_rel {
            if let Some(b) = part(&mut a, &name)? {
                return Ok(Some(b));
            }
        }
        part(&mut a, fallback)
    };
    let styles = named("styles", "word/styles.xml")?;
    let footnotes = named("footnotes", "word/footnotes.xml")?;
    let endnotes = named("endnotes", "word/endnotes.xml")?;
    let document = part(&mut a, &main)?.ok_or_else(|| missing("word/document.xml"))?;
    Ok(DocxParts { document, styles, footnotes, endnotes })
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
    let mut a = open_archive(path)?;
    docx_main_part(&mut a).ok_or_else(|| missing("word/document.xml"))?;
    let core_name = part(&mut a, "_rels/.rels")?
        .and_then(|b| rels(&b).into_iter().find(|(k, _)| k == "core-properties").and_then(|(_, t)| resolve_target("", &t)))
        .unwrap_or_else(|| "docProps/core.xml".into());
    let core = match part(&mut a, &core_name)? {
        Some(c) => Some(c),
        None => part(&mut a, "docProps/core.xml")?,
    };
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
pub(crate) fn ref_safe_cut(text: &str, cut: usize) -> usize {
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
pub(crate) fn split_long_block(b: Block, max: usize) -> Vec<Block> {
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
            secs.start(if b.k == "h1" { 1 } else { 2 }, heading_title(&b));
            // The heading opens the body as well: references in it are linked like any text and
            // its anchors stay in place. The reader shows it as the section's title.
            secs.push(b, n);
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
            secs.cur.sub.push((heading_title(&b), b.ids[0].clone()));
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
    // A document without any text (an empty template) is no book.
    if done.iter().all(|s| s.body.iter().all(|b| b.k == "h1" || b.k == "h2") && s.sub.is_empty()) && done.len() < 2 {
        return Err(ModuleError::new("empty", "no text"));
    }
    let linked = resolve_links(&mut done);
    let total = done.len() as u64;
    let mut any = false;
    for (i, s) in done.into_iter().enumerate() {
        if s.body.is_empty() && s.sub.is_empty() && s.title.trim().is_empty() {
            continue;
        }
        let anchor = linked.then(|| section_anchor(i));
        let id = sink.section(SectionEntry { level: s.level, title: s.title.clone(), anchor, page: None, body: s.body })?;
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

/// Text of a heading for titles and the TOC: a note marker ("Einleitung¹") is left out.
fn heading_title(b: &Block) -> String {
    let title: String = b.s.iter().filter(|s| !is_note_marker(s)).map(|s| s.t.as_str()).collect();
    if title.trim().is_empty() {
        plain(std::slice::from_ref(b)).trim().to_string()
    } else {
        title.trim().to_string()
    }
}

/// Anchor of the `i`-th section of a flat document (link targets name it: `s3#fn1`).
fn section_anchor(i: usize) -> String {
    format!("s{i}")
}

/// Turns links inside the document (`#id`, from note markers and note numbers) into links to the
/// section that holds the target (`s3#id`), so the reader opens that section and scrolls there; a
/// link whose target is gone loses its link (the text stays). Returns whether any link is left
/// (then every section gets its [`section_anchor`]).
fn resolve_links(secs: &mut [Sec]) -> bool {
    let local = |s: &Span| s.a.as_deref().is_some_and(|a| a.starts_with('#'));
    if !secs.iter().any(|s| s.body.iter().any(|b| b.s.iter().any(local))) {
        return false;
    }
    let mut at: HashMap<String, usize> = HashMap::new();
    for (i, s) in secs.iter().enumerate() {
        for id in s.body.iter().flat_map(|b| b.ids.iter()) {
            at.entry(id.clone()).or_insert(i);
        }
    }
    let mut any = false;
    for s in secs.iter_mut() {
        for span in s.body.iter_mut().flat_map(|b| b.s.iter_mut()) {
            let Some(id) = span.a.as_deref().and_then(|a| a.strip_prefix('#')) else { continue };
            span.a = at.get(id).map(|i| format!("{}#{id}", section_anchor(*i)));
            any |= span.a.is_some();
        }
    }
    any
}

/// The book's language: the declared one, else guessed from the text (Word keeps no language in
/// the document properties), for the title of the notes section.
fn book_lang(declared: &str, blocks: &[Block]) -> String {
    if !declared.trim().is_empty() {
        return declared.to_string();
    }
    let sample = plain(&blocks[..blocks.len().min(400)]);
    match crate::modules::reflink::doc_lang("", &sample) {
        crate::audit::DocLang::De => "de",
        crate::audit::DocLang::Pl => "pl",
        crate::audit::DocLang::La => "la",
        crate::audit::DocLang::En => "en",
        crate::audit::DocLang::Auto => "",
    }
    .to_string()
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

/// Block kind of a style by its name: the English built-in names Word, LibreOffice, Google Docs
/// and pandoc write, and the German and Polish display names some converters keep.
fn kind_by_name(name: &str) -> Option<&'static str> {
    let n = name.to_lowercase().replace("_20_", " ");
    if matches!(n.as_str(), "title" | "titel" | "tytuł") {
        return Some("h1");
    }
    let level = ["heading", "überschrift", "nagłówek"].iter().find_map(|p| n.strip_prefix(p)).map(str::trim).and_then(|d| d.parse::<u8>().ok());
    if let Some(level) = level {
        return Some(match level {
            1 => "h1",
            2 => "h2",
            _ => "h3",
        });
    }
    if matches!(n.as_str(), "quote" | "intense quote" | "quotations" | "zitat" | "intensives zitat" | "cytat" | "cytat intensywny") {
        return Some("q");
    }
    if n.starts_with("list") || n.starts_with("akapit z listą") {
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
    /// Font size in half points (`w:sz`).
    sz: Option<u32>,
}

/// `styles.xml`: the styles by id, the default paragraph style and the default font size.
#[derive(Debug, Default)]
struct DocxStyles {
    by_id: HashMap<String, DocxStyle>,
    default_para: Option<String>,
    default_sz: Option<u32>,
}

impl DocxStyles {
    /// Font size of a paragraph style (follows `basedOn`, then the document default).
    fn para_sz(&self, id: Option<&str>) -> Option<u32> {
        let mut at = id.map(str::to_string).or_else(|| self.default_para.clone());
        for _ in 0..10 {
            let Some(s) = at.as_ref().and_then(|i| self.by_id.get(i)) else { break };
            if s.sz.is_some() {
                return s.sz;
            }
            at = s.based_on.clone();
        }
        self.default_sz
    }

    /// Font size set by a character style (follows `basedOn`).
    fn char_sz(&self, id: &str) -> Option<u32> {
        let mut at = Some(id.to_string());
        for _ in 0..10 {
            let Some(s) = at.as_ref().and_then(|i| self.by_id.get(i)) else { break };
            if s.sz.is_some() {
                return s.sz;
            }
            at = s.based_on.clone();
        }
        None
    }
}

fn docx_styles(bytes: &[u8]) -> Result<DocxStyles> {
    let mut out = DocxStyles::default();
    let mut pull = xml::from_bytes(bytes.to_vec());
    let mut cur: Option<(String, DocxStyle)> = None;
    let mut in_rpr = false;
    let mut in_defaults = false;
    while let Some(ev) = pull.next()? {
        match &ev {
            Ev::Start { name, .. } if name == "style" => {
                cur = ev.attr("styleId").map(|id| (id.to_string(), DocxStyle::default()));
                if ev.attr("type") == Some("paragraph") && ev.attr("default").is_some_and(|d| on(Some(d))) {
                    out.default_para = ev.attr("styleId").map(str::to_string);
                }
            }
            Ev::End { name } if name == "style" => {
                if let Some((id, s)) = cur.take() {
                    out.by_id.insert(id, s);
                }
            }
            Ev::Start { name, .. } if name == "docDefaults" => in_defaults = true,
            Ev::End { name } if name == "docDefaults" => in_defaults = false,
            Ev::Start { name, .. } if name == "rPr" => in_rpr = true,
            Ev::End { name } if name == "rPr" => in_rpr = false,
            Ev::Start { name, .. } | Ev::Empty { name, .. } if in_defaults && in_rpr && name == "sz" => {
                out.default_sz = ev.attr("val").and_then(|v| v.parse().ok());
            }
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
                    "sz" if in_rpr => s.sz = val.and_then(|v| v.parse().ok()),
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
    docx_blocks_titled(document, styles, footnotes, endnotes).map(|(b, n, t, _)| (b, n, t))
}

/// [`docx_blocks`] with the title its first line offers ([`first_line_title`]).
fn docx_blocks_titled(document: &[u8], styles: Option<&[u8]>, footnotes: Option<&[u8]>, endnotes: Option<&[u8]>) -> Result<(Vec<Block>, Vec<Block>, bool, Option<String>)> {
    let styles = match styles {
        Some(s) => docx_styles(s)?,
        None => DocxStyles::default(),
    };
    // Keyed by kind and id ("footnote:2", "endnote:2"): both parts number their notes from 1.
    let mut note_numbers: HashMap<String, usize> = HashMap::new();
    let (mut blocks, mut truncated, paras) = docx_walk(document, &styles, &mut note_numbers, false)?;
    let title = first_line_title(&blocks);
    infer_headings(&mut blocks, &paras);
    let mut notes = Vec::new();
    if !note_numbers.is_empty() {
        for part in [footnotes, endnotes].into_iter().flatten() {
            let (n, cut, _) = docx_walk(part, &styles, &mut note_numbers, true)?;
            notes.extend(n);
            truncated |= cut;
        }
    }
    Ok((blocks, notes, truncated, title))
}

/// More candidate lines than this: the document is not structured by hand-formatted headings
/// (and a hostile document cannot make the inference slow).
const MAX_HEADING_CANDIDATES: usize = 5_000;

/// Look of one body paragraph, for [`promote_manual_headings`].
#[derive(Debug, Clone, Copy)]
pub struct ParaLook {
    /// Index of its block.
    pub(super) block: usize,
    /// Visible characters (no spaces).
    chars: usize,
    /// Every character is bold.
    bold: bool,
    /// Smallest font size of its text (half points; 0 = unknown).
    pub(super) sz: u32,
    /// Inside a table.
    pub(super) table: bool,
}

/// Look of every block from its spans, for formats without font sizes (HTML, ODT, plain text):
/// bold throughout or not.
pub fn looks_of(blocks: &[Block]) -> Vec<ParaLook> {
    blocks
        .iter()
        .enumerate()
        .map(|(i, b)| {
            let chars = b.s.iter().map(|s| s.t.chars().filter(|c| !c.is_whitespace()).count()).sum();
            let bold = chars > 0 && b.s.iter().all(|s| s.b || s.t.trim().is_empty() || is_note_marker(s));
            ParaLook { block: i, chars, bold, sz: 0, table: false }
        })
        .collect()
}

/// Headings of a document typed without heading styles, in three passes: numbered outline lines
/// ([`promote_outline_headings`]), else hand-formatted lines ([`promote_manual_headings`]); then
/// isolated bold lines below headings of one level ([`promote_manual_subheadings`]). Every pass
/// gives up above [`MAX_HEADING_CANDIDATES`] candidates.
pub fn infer_headings(blocks: &mut Vec<Block>, paras: &[ParaLook]) {
    let heading = |b: &Block| b.k.starts_with('h');
    if !blocks.iter().any(heading) {
        promote_outline_headings(blocks, paras);
    }
    if blocks.iter().any(heading) {
        promote_manual_subheadings(blocks, paras);
    } else {
        promote_manual_headings(blocks, paras);
    }
}

/// The opening line as the book's title when the document properties name none (Word fills them
/// only when asked to; its first line is what Word itself offers as the file name): a plain
/// paragraph (a styled heading opens a chapter), short, not a sentence, at most 16 words.
pub fn first_line_title(blocks: &[Block]) -> Option<String> {
    let b = blocks.first().filter(|b| b.k == "p")?;
    let text = heading_title(b);
    let t = text.trim();
    let n = t.chars().count();
    let sentence = t.ends_with(['.', ',', ';', ':']) && !t.ends_with("...");
    ((2..=150).contains(&n) && t.split_whitespace().count() <= 16 && t.chars().any(char::is_alphabetic) && !sentence).then(|| t.to_string())
}

/// Title of the section before the first heading: the book's title, or the document's first
/// line when the title is only the file name.
pub fn opening_title(path: &Path, meta: &Meta, first_line: Option<String>) -> String {
    let stem = crate::modules::clean_label(&super::file_stem(&path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()), 200);
    match first_line {
        Some(t) if meta.title.trim().is_empty() || meta.title == stem => t,
        _ => meta.title.clone(),
    }
}

/// Headings typed as formatted paragraphs (no heading style: many documents set a larger, bold
/// font by hand, and TextEdit, Pages and older converters write no styles at all) become
/// headings, so the book gets a table of contents. Only for documents without any styled
/// heading. A short line (at most 16 words, not ending like a sentence) is a heading when its
/// type is larger than the body text, or bold throughout while such lines stay rare (at most a
/// third of the paragraphs). The largest size is level 1, the next level 2, the rest level 3; a
/// title over consecutive lines of one size becomes one heading.
fn promote_manual_headings(blocks: &mut Vec<Block>, paras: &[ParaLook]) {
    if blocks.iter().any(|b| b.k.starts_with('h')) {
        return;
    }
    // The body size carries the most characters.
    let mut by_size: HashMap<u32, usize> = HashMap::new();
    for p in paras {
        *by_size.entry(p.sz).or_default() += p.chars;
    }
    let Some(body) = by_size.into_iter().max_by_key(|&(sz, n)| (n, std::cmp::Reverse(sz))).map(|(sz, _)| sz) else { return };
    let larger = |sz: u32| body > 0 && sz >= body + 2;
    let mut cands: Vec<(usize, u32)> = paras
        .iter()
        .filter(|p| !p.table && p.block < blocks.len() && blocks[p.block].k == "p" && (larger(p.sz) || (p.bold && p.sz >= body)))
        .filter(|p| {
            let text = plain(std::slice::from_ref(&blocks[p.block]));
            let t = text.trim();
            let n = t.chars().count();
            let sentence_end = t.ends_with(['.', ',', ';', ':']) && !t.ends_with("...");
            (2..=150).contains(&n) && t.split_whitespace().count() <= 16 && t.chars().any(char::is_alphabetic) && !sentence_end
        })
        .map(|p| (p.block, p.sz))
        .collect();
    let body_paras = paras.iter().filter(|p| !p.table && p.block < blocks.len() && blocks[p.block].k == "p").count();
    // Bold lines everywhere mark emphasis, not structure: then only larger type counts.
    if cands.len() * 3 > body_paras {
        cands.retain(|c| larger(c.1));
    }
    if cands.len() > MAX_HEADING_CANDIDATES {
        return;
    }
    // Lines of one size that open the document form its title (bold body type included): the
    // blocks 0, 1, … up to `opening.1` are all candidates of size `opening.0`.
    let all: HashMap<usize, u32> = cands.iter().copied().collect();
    let opening = all.get(&0).map_or((0, 0), |&sz| (sz, (0..).take_while(|k| all.get(k) == Some(&sz)).count()));
    let strong = |i: usize, sz: u32| larger(sz) || (sz == opening.0 && i < opening.1);
    // Elsewhere two bold lines of body size in a row are a table head or a list of terms. Without
    // any sizes (HTML, ODT) a heading and its subheading stand in a row as well: there only three
    // or more in a row are a table head or a list.
    let sizeless = paras.iter().all(|p| p.sz == 0);
    let mut run_len: HashMap<usize, usize> = HashMap::new();
    let mut k = 0;
    while k < cands.len() {
        let mut e = k;
        while e + 1 < cands.len() && cands[e + 1].0 == cands[e].0 + 1 && cands[e + 1].1 == cands[k].1 {
            e += 1;
        }
        for c in &cands[k..=e] {
            run_len.insert(c.0, e - k + 1);
        }
        k = e + 1;
    }
    let next_to = |i: usize| run_len.get(&i).copied().unwrap_or(1) > if sizeless { 2 } else { 1 };
    cands.retain(|&(i, sz)| strong(i, sz) || !next_to(i));
    // Larger type is a strong sign: such headings may be up to half of the paragraphs (a short
    // talk with many parts), bold body type a third.
    let share = if cands.iter().all(|c| larger(c.1)) { 2 } else { 3 };
    if cands.is_empty() || cands.len() * share > body_paras || (cands.len() < 2 && !strong(cands[0].0, cands[0].1)) {
        return;
    }
    let mut sizes: Vec<u32> = cands.iter().map(|c| c.1).collect();
    sizes.sort_unstable_by(|a, b| b.cmp(a));
    sizes.dedup();
    // The largest size used once, for the first line, is the document title: the next size is
    // level 1 as well.
    let title_size = sizes.len() > 1 && cands.iter().filter(|c| c.1 == sizes[0]).count() == 1 && cands[0].1 == sizes[0];
    let kind_of = |sz: u32| match sizes.iter().position(|s| *s == sz).map(|r| if title_size && r > 0 { r - 1 } else { r }) {
        Some(0) => "h1",
        Some(1) => "h2",
        _ => "h3",
    };
    // (heading block, last line merged into it, size)
    let mut last: Option<(usize, usize, u32)> = None;
    let mut merged: Vec<usize> = Vec::new();
    for &(i, sz) in &cands {
        if let Some((head, line, lsz)) = last {
            if line + 1 == i && lsz == sz && strong(i, sz) {
                let spans = std::mem::take(&mut blocks[i].s);
                let ids = std::mem::take(&mut blocks[i].ids);
                blocks[head].s.push(Span { t: " ".into(), ..Span::default() });
                blocks[head].s.extend(spans);
                blocks[head].ids.extend(ids);
                merged.push(i);
                last = Some((head, i, sz));
                continue;
            }
        }
        // The second of two lines in a row (sizes unknown) is the subheading.
        let sub = sizeless && i > 0 && last.is_some_and(|(_, line, _)| line + 1 == i);
        blocks[i].k = if sub { "h2" } else { kind_of(sz) }.to_string();
        last = Some((i, i, sz));
    }
    if !merged.is_empty() {
        let mut gone = vec![false; blocks.len()];
        for i in merged {
            gone[i] = true;
        }
        let mut at = 0;
        blocks.retain(|_| {
            at += 1;
            !gone[at - 1]
        });
    }
}

/// Bold or larger lines in a document whose styled (or outline) headings use one level only:
/// chapters styled "Heading 1", their parts typed as bold lines. Such a line becomes a heading one
/// level down when it is short, does not end like a sentence, does not stand next to another
/// such line (a table head, a list of terms) and such lines stay rare (at most a third).
fn promote_manual_subheadings(blocks: &mut [Block], paras: &[ParaLook]) {
    let levels: Vec<u8> = blocks.iter().filter_map(|b| b.k.strip_prefix('h')?.parse().ok()).collect();
    if levels.iter().any(|&l| l != 1) {
        return;
    }
    let mut by_size: HashMap<u32, usize> = HashMap::new();
    for p in paras {
        *by_size.entry(p.sz).or_default() += p.chars;
    }
    let body = by_size.into_iter().max_by_key(|&(sz, n)| (n, std::cmp::Reverse(sz))).map_or(0, |(sz, _)| sz);
    let body_paras = paras.iter().filter(|p| !p.table && p.block < blocks.len() && blocks[p.block].k == "p").count();
    let cands: Vec<usize> = paras
        .iter()
        .filter(|p| !p.table && p.block < blocks.len() && blocks[p.block].k == "p" && ((p.bold && p.sz >= body) || (body > 0 && p.sz >= body + 2)))
        .filter(|p| short_line(&plain(std::slice::from_ref(&blocks[p.block]))))
        .map(|p| p.block)
        .collect();
    if cands.is_empty() || cands.len() > MAX_HEADING_CANDIDATES || cands.len() * 3 > body_paras {
        return;
    }
    let set: std::collections::HashSet<usize> = cands.iter().copied().collect();
    for &i in &cands {
        let next_to = (i > 0 && set.contains(&(i - 1))) || set.contains(&(i + 1));
        if !next_to {
            blocks[i].k = "h2".to_string();
        }
    }
}

/// A line short enough for a heading: 2–150 characters, at most 16 words, some letters, not
/// ending like a sentence.
pub(crate) fn short_line(text: &str) -> bool {
    let t = text.trim();
    let sentence = t.ends_with(['.', ',', ';', ':']) && !t.ends_with("...");
    (2..=150).contains(&t.chars().count()) && t.split_whitespace().count() <= 16 && t.chars().any(char::is_alphabetic) && !sentence
}

/// Words that open a chapter line ("Kapitel 1 – …", "Part II: …", "Rozdział 3").
const CHAPTER_WORDS: [&str; 12] = ["kapitel", "teil", "abschnitt", "lektion", "chapter", "part", "section", "lesson", "rozdział", "część", "lekcja", "predigt"];

/// Kinds of outline lines, in level order: "IV. Schluss", "3. TEIL 1: Identität", "Kapitel 2 –
/// …", "1.2 Gebet".
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum Outline {
    Roman,
    Number,
    Chapter,
    Decimal,
}

/// Book tables for telling a numbered book name ("2. Mose 20,8", "I. Kor 13") from a numbered
/// heading; the document's language is not known yet.
const ALL_TABLES: [crate::mcp::refs::Table; 4] = [crate::mcp::refs::Table::De, crate::mcp::refs::Table::En, crate::mcp::refs::Table::Pl, crate::mcp::refs::Table::La];

/// Outline kind and number of a line that may head a part of a document typed without styles
/// ("3. TEIL 1: Identität (ca. 10 Min.)", "Kapitel 2–3 – Shaliah", "II. The Love of God", "1.2
/// Modlitwa"). Like a manual heading it is short and does not end like a sentence; a line that
/// opens with a reference ("2. Mose 20,8: …", "1. Kor 13,4 sagt") is no heading.
pub(crate) fn outline_line(t: &str) -> Option<(Outline, i64)> {
    if !short_line(t) {
        return None;
    }
    let words: Vec<&str> = t.split_whitespace().collect();
    if words.len() < 2 {
        return None;
    }
    let upper_next = words[1].starts_with(char::is_uppercase);
    let roman = |w: &str| (!w.is_empty() && w.chars().all(|c| c.is_ascii_uppercase())).then(|| crate::audit::scan::roman(w)).flatten();
    let digits = |w: &str| (!w.is_empty() && w.len() <= 3 && w.bytes().all(|b| b.is_ascii_digit())).then(|| w.parse::<i64>().ok()).flatten();
    let first = words[0];
    let found = if let Some(n) = first.strip_suffix('.').and_then(|d| digits(d).filter(|_| d.len() <= 2)) {
        upper_next.then_some((Outline::Number, n))
    } else if let Some(n) = first.strip_suffix('.').and_then(roman) {
        upper_next.then_some((Outline::Roman, n))
    } else if let Some((a, b)) = first.trim_end_matches('.').split_once('.').and_then(|(a, b)| Some((digits(a)?, digits(b)?))) {
        upper_next.then_some((Outline::Decimal, a * 1000 + b))
    } else if CHAPTER_WORDS.contains(&first.trim_end_matches(['.', ':']).to_lowercase().as_str()) {
        // "1", "2–3", "IV", "12:" — the first number counts.
        let w = words[1].trim_end_matches(|c: char| !c.is_alphanumeric());
        let lead: String = w.chars().take_while(char::is_ascii_digit).collect();
        let n = if lead.is_empty() { roman(w) } else { lead.parse().ok() };
        n.map(|n| (Outline::Chapter, n))
    } else {
        None
    };
    let found = found?;
    if crate::audit::scan::scan_line(t, &ALL_TABLES).first().is_some_and(|c| c.start == 0) {
        return None;
    }
    Some(found)
}

/// A first word an outline line can open with: "3.", "IV.", "1.2", "Kapitel" (a cheap test
/// before the whole line is looked at).
fn outline_word(w: &str) -> bool {
    let w = w.trim_end_matches(['.', ':']);
    !w.is_empty()
        && (w.bytes().all(|b| b.is_ascii_digit() || b == b'.')
            || w.bytes().all(|b| matches!(b, b'I' | b'V' | b'X' | b'L' | b'C'))
            || CHAPTER_WORDS.iter().any(|c| c.len() == w.len() && w.to_lowercase() == *c))
}

/// Headings of a document typed without any formatting (every line body type, no style, no
/// bold): numbered outline lines ("1. EINLEITUNG: …"), Roman ("II. …"), decimal ("1.2 …") and
/// chapter lines ("Kapitel 1 – …") become headings, so the book still gets a table of contents.
/// A kind counts only with at least two lines whose numbers rise (a restart at 1 after a line of
/// another kind is fine) and that never stand in a row (that is a list). Kinds take levels in
/// the order Roman, numbered, chapter, decimal; a short first line before them is the document
/// title (level 1).
fn promote_outline_headings(blocks: &mut [Block], paras: &[ParaLook]) {
    let mut in_table = vec![false; blocks.len()];
    for p in paras.iter().filter(|p| p.table && p.block < blocks.len()) {
        in_table[p.block] = true;
    }
    // (block, kind, number)
    let mut found: Vec<(usize, Outline, i64)> = Vec::new();
    for (i, b) in blocks.iter().enumerate() {
        if b.k != "p" || in_table[i] || !b.s.first().is_some_and(|s| outline_word(s.t.split_whitespace().next().unwrap_or(""))) {
            continue;
        }
        if let Some((kind, n)) = outline_line(plain(std::slice::from_ref(b)).trim()) {
            found.push((i, kind, n));
            if found.len() > MAX_HEADING_CANDIDATES {
                return;
            }
        }
    }
    // One pass per kind (`found` is in document order).
    let valid = |kind: Outline| {
        let mut prev: Option<(usize, i64)> = None;
        let mut other_between = false;
        let mut count = 0;
        for &(i, k, n) in &found {
            if k != kind {
                other_between = true;
                continue;
            }
            if let Some((pi, pn)) = prev {
                if i == pi + 1 || !(n > pn || (n == 1 && other_between)) {
                    return false;
                }
            }
            prev = Some((i, n));
            other_between = false;
            count += 1;
        }
        count >= 2
    };
    let mut kept: Vec<Outline> = [Outline::Roman, Outline::Number, Outline::Chapter, Outline::Decimal].into_iter().filter(|k| valid(*k)).collect();
    kept.sort_unstable();
    found.retain(|f| kept.contains(&f.1));
    let Some(&(first, _, _)) = found.first() else { return };
    for &(i, kind, _) in &found {
        let level = kept.iter().position(|k| *k == kind).unwrap_or(0).min(2) + 1;
        blocks[i].k = format!("h{level}");
    }
    if first > 0 && blocks[0].k == "p" && !in_table[0] && short_line(&plain(&blocks[..1])) {
        blocks[0].k = "h1".to_string();
    }
}

/// Elements whose content is not part of the visible text (see `docx_walk`).
const SKIPPED: [&str; 10] = ["Fallback", "del", "moveFrom", "pPrChange", "rPrChange", "sectPrChange", "tblPrChange", "trPrChange", "tcPrChange", "numberingChange"];

/// One pass over a DOCX part. `notes_pass`: the part is `footnotes.xml`; only footnotes with a
/// number from the body pass are kept, each opening with its number.
fn docx_walk(bytes: &[u8], styles: &DocxStyles, notes: &mut HashMap<String, usize>, notes_pass: bool) -> Result<(Vec<Block>, bool, Vec<ParaLook>)> {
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
    // The look of each paragraph (body pass): style, size and bold characters.
    let mut paras: Vec<ParaLook> = Vec::new();
    let mut para_style: Option<String> = None;
    let mut run_sz: Option<u32> = None;
    let (mut para_chars, mut para_bold, mut para_sz) = (0usize, 0usize, u32::MAX);
    let mut in_table = 0usize;
    // Inside `mc:Fallback` (the same content again for old readers; the `mc:Choice` is read), or
    // inside text Word does not show: deleted and moved-away text of tracked changes, and the
    // previous formatting kept by a tracked formatting change.
    let mut fallback = 0usize;
    while let Some(ev) = pull.next()? {
        match &ev {
            Ev::Start { name, .. } if SKIPPED.contains(&name.as_str()) => fallback += 1,
            Ev::End { name } if SKIPPED.contains(&name.as_str()) => fallback = fallback.saturating_sub(1),
            _ if fallback > 0 => {}
            Ev::Start { name, .. } if notes_pass && (name == "footnote" || name == "endnote") => {
                note_number = ev.attr("id").and_then(|id| notes.get(&format!("{name}:{id}")).copied());
                keep_note = note_number.is_some();
                first_in_note = true;
            }
            Ev::End { name } if notes_pass && (name == "footnote" || name == "endnote") => keep_note = false,
            _ if !keep_note => {}
            Ev::Start { name, .. } if name == "tbl" => in_table += 1,
            Ev::End { name } if name == "tbl" => in_table = in_table.saturating_sub(1),
            Ev::Start { name, .. } if name == "p" => {
                para_style = None;
                (para_chars, para_bold, para_sz) = (0, 0, u32::MAX);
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
                    para_style = ev.attr("val").map(str::to_string);
                    let (k, numbered, toc) = docx_para_kind(&styles.by_id, ev.attr("val").unwrap_or(""));
                    para_kind = k.or(para_kind);
                    para_numbered |= numbered;
                    skip_para |= toc;
                    if let Some(s) = ev.attr("val").and_then(|v| styles.by_id.get(v)) {
                        para_fmt = s.fmt;
                    }
                }
                "numPr" => para_numbered = true,
                "outlineLvl" => {
                    if let Some(l) = ev.attr("val").and_then(|v| v.parse::<u8>().ok()).filter(|l| *l < 9) {
                        para_kind = Some(heading_kind(l + 1));
                    }
                }
                // Properties of the paragraph mark (an empty `<w:rPr/>` has no end to wait for).
                "rPr" if matches!(ev, Ev::Start { .. }) => in_rpr = true,
                _ => {}
            },
            Ev::End { name } if name == "p" => {
                if para_open {
                    apply(&mut rb, para_fmt, false);
                    let at = rb.blocks_done();
                    rb.block("p");
                    if !notes_pass && rb.blocks_done() > at {
                        let sz = if para_sz == u32::MAX { 0 } else { para_sz };
                        paras.push(ParaLook { block: at, chars: para_chars, bold: para_chars > 0 && para_bold == para_chars, sz, table: in_table > 0 });
                    }
                }
                para_open = false;
            }
            Ev::Start { name, .. } if name == "r" => {
                run_fmt = Fmt::default();
                run_applied = Fmt::default();
                run_sz = None;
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
                    "rStyle" => {
                        run_fmt = run_fmt.or(docx_char_fmt(&styles.by_id, val.unwrap_or("")));
                        run_sz = run_sz.or_else(|| styles.char_sz(val.unwrap_or("")));
                    }
                    "sz" => run_sz = val.and_then(|v| v.parse().ok()).or(run_sz),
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
                // Note markers (superscript) are smaller and do not count for the paragraph's look.
                let n = if run_fmt.sup { 0 } else { t.chars().filter(|c| !c.is_whitespace()).count() };
                if n > 0 {
                    para_chars += n;
                    if run_fmt.b || para_fmt.b {
                        para_bold += n;
                    }
                    para_sz = para_sz.min(run_sz.or_else(|| styles.para_sz(para_style.as_deref())).unwrap_or(0));
                }
                rb.text(t);
            }
            Ev::Empty { name, .. } if (name == "tab" || name == "br" || name == "cr") && para_open => rb.text(" "),
            // A non-breaking hyphen ("Röm 8,28‑30" typed with Ctrl+Shift+-) is a hyphen.
            Ev::Empty { name, .. } if name == "noBreakHyphen" && !skip_para && !hidden => {
                open_para(&mut rb, &mut para_open, para_kind, para_numbered, para_fmt);
                rb.text("-");
            }
            Ev::Empty { name, .. } if (name == "footnoteReference" || name == "endnoteReference") && !notes_pass && !skip_para => {
                if let Some(id) = ev.attr("id") {
                    let kind = if name == "footnoteReference" { "footnote" } else { "endnote" };
                    let n = notes.len() + 1;
                    let n = *notes.entry(format!("{kind}:{id}")).or_insert(n);
                    open_para(&mut rb, &mut para_open, para_kind, para_numbered, para_fmt);
                    // The marker links to its note; the note's number links back here.
                    rb.anchor(&format!("{NOTE_REF_ANCHOR}{n}"));
                    note_link(&mut rb, n, NOTE_ANCHOR);
                }
            }
            _ => {}
        }
    }
    let truncated = rb.truncated;
    Ok((rb.finish(), truncated, paras))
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

/// Element id of note `n` (its block in the notes section) and of its marker's block in the text.
const NOTE_ANCHOR: &str = "fn";
const NOTE_REF_ANCHOR: &str = "fnref";

/// Superscript number `n` linking to the element `{target}{n}` of the same book (`#…`: the
/// section is filled in by [`emit_sections`]).
fn note_link(rb: &mut RichBuilder, n: usize, target: &str) {
    rb.sup(true);
    rb.set_link(Some(Link::Anchor(format!("#{target}{n}"))));
    rb.text(&n.to_string());
    rb.set_link(None);
    rb.sup(false);
}

fn note_marker(rb: &mut RichBuilder, n: Option<usize>) {
    if let Some(n) = n {
        rb.anchor(&format!("{NOTE_ANCHOR}{n}"));
        note_link(rb, n, NOTE_REF_ANCHOR);
        rb.text(" ");
    }
}

pub fn read_docx(path: &Path, meta: &Meta, sink: &mut dyn Sink) -> Result<()> {
    let DocxParts { document, styles, footnotes, endnotes } = docx_parts(path)?;
    let (blocks, notes, truncated, title) = docx_blocks_titled(&document, styles.as_deref(), footnotes.as_deref(), endnotes.as_deref())?;
    if truncated {
        sink.truncated();
    }
    if let Some(t) = &title {
        sink.title_hint(t);
    }
    let lang = book_lang(&meta.lang, &blocks);
    emit_sections(blocks, &opening_title(path, meta, title), notes, notes_title(&lang), sink)
}

// ---- ODT ------------------------------------------------------------------------------------

#[derive(Debug, Clone, Default)]
struct OdtStyle {
    parent: Option<String>,
    outline: Option<u8>,
    fmt: Fmt,
    /// Font size in half points (0 = inherited).
    sz: u32,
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
                    sz: 0,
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
                    // "24pt", "24.0pt" (TextEdit sets headings by size only).
                    if let Some(pt) = ev.attr("font-size").and_then(|v| v.strip_suffix("pt")).and_then(|v| v.trim().parse::<f64>().ok()) {
                        s.sz = (pt * 2.0).round().clamp(0.0, 4000.0) as u32;
                    }
                }
            }
            _ => {}
        }
    }
    Ok(())
}

/// Font size of a paragraph style (half points, 0 = unknown), following its parents.
fn odt_size(styles: &HashMap<String, OdtStyle>, id: &str) -> u32 {
    let mut at = Some(id.to_string());
    for _ in 0..10 {
        let Some(s) = at.as_deref().and_then(|n| styles.get(n)) else { break };
        if s.sz > 0 {
            return s.sz;
        }
        at = s.parent.clone();
    }
    0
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
    odt_blocks_sized(content, styles_xml).map(|(b, n, t, _)| (b, n, t))
}

/// [`odt_blocks`] with the font size (half points) of every body block by index.
fn odt_blocks_sized(content: &[u8], styles_xml: Option<&[u8]>) -> Result<(Vec<Block>, Vec<Block>, bool, HashMap<usize, u32>)> {
    let mut sizes: HashMap<usize, u32> = HashMap::new();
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
                // Linked both ways, like the notes of Word documents.
                rb.anchor(&format!("{NOTE_REF_ANCHOR}{note_n}"));
                rb.sup(true);
                rb.set_link(Some(Link::Anchor(format!("#{NOTE_ANCHOR}{note_n}"))));
                rb.text(&mark);
                rb.set_link(None);
                rb.sup(false);
                citation = mark;
            }
            Ev::Text(t) if in_citation => citation.push_str(t),
            Ev::Start { name, .. } if name == "note-body" => {
                note_body += 1;
                note_paras = 0;
                notes.block("p");
                notes.anchor(&format!("{NOTE_ANCHOR}{note_n}"));
                notes.sup(true);
                notes.set_link(Some(Link::Anchor(format!("#{NOTE_REF_ANCHOR}{note_n}"))));
                notes.text(&citation);
                notes.set_link(None);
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
                if note_body == 0 {
                    // The block this paragraph becomes (an empty one is dropped, and the next
                    // paragraph takes its index).
                    sizes.insert(rb.blocks_done(), odt_size(&styles, ev.attr("style-name").unwrap_or("")));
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
    Ok((main.finish(), notes.finish(), truncated, sizes))
}

pub fn read_odt(path: &Path, meta: &Meta, sink: &mut dyn Sink) -> Result<()> {
    let [content, styles] = parts(path, ["content.xml", "styles.xml"])?;
    let content = content.ok_or_else(|| missing("content.xml"))?;
    let (mut blocks, notes, truncated, sizes) = odt_blocks_sized(&content, styles.as_deref())?;
    if truncated {
        sink.truncated();
    }
    let title = first_line_title(&blocks);
    if let Some(t) = &title {
        sink.title_hint(t);
    }
    let mut looks = looks_of(&blocks);
    for l in &mut looks {
        l.sz = sizes.get(&l.block).copied().unwrap_or(0);
    }
    infer_headings(&mut blocks, &looks);
    let lang = book_lang(&meta.lang, &blocks);
    emit_sections(blocks, &opening_title(path, meta, title), notes, notes_title(&lang), sink)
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

    /// Word markup that used to lose or garble text: an empty `<w:rPr/>` of the paragraph mark
    /// (the rest of the document was dropped), soft and no-break hyphens inside a reference, the
    /// old style of a tracked formatting change, moved-away text.
    #[test]
    fn docx_empty_mark_properties_hyphens_and_tracked_changes() {
        let doc = "<w:document xmlns:w=\"w\"><w:body>\
<w:p><w:pPr><w:rPr/></w:pPr><w:r><w:t xml:space=\"preserve\">Rö\u{ad}mer 8,28</w:t></w:r><w:r><w:noBreakHyphen/></w:r><w:r><w:t>30</w:t></w:r></w:p>\
<w:p><w:pPr><w:pStyle w:val=\"Standard\"/><w:pPrChange w:id=\"1\"><w:pPr><w:pStyle w:val=\"berschrift1\"/></w:pPr></w:pPrChange></w:pPr><w:r><w:rPr><w:b/><w:rPrChange w:id=\"2\"><w:rPr><w:i/></w:rPr></w:rPrChange></w:rPr><w:t>Text</w:t></w:r></w:p>\
<w:p><w:moveFrom w:id=\"3\"><w:r><w:t>weg</w:t></w:r></w:moveFrom><w:moveTo w:id=\"4\"><w:r><w:t>hier</w:t></w:r></w:moveTo></w:p>\
</w:body></w:document>";
        let (blocks, _, _) = docx_blocks(doc.as_bytes(), Some(DOCX_STYLES), None, None).unwrap();
        assert_eq!(spans(&blocks), vec![("p".into(), "Römer 8,28-30".into()), ("p".into(), "Text".into()), ("p".into(), "hier".into())]);
        assert!(blocks[1].s[0].b && !blocks[1].s[0].i, "{:?}", blocks[1].s);
    }

    #[test]
    fn index_text_keeps_note_markers_apart() {
        let b = Block {
            k: "p".into(),
            s: vec![Span { t: "Einleitung".into(), ..Span::default() }, Span { t: "1".into(), sup: true, ..Span::default() }, Span { t: " und Kol 2,16".into(), ..Span::default() }, Span { t: "2".into(), sup: true, ..Span::default() }, Span { t: ", dass".into(), ..Span::default() }],
            ids: vec![],
        };
        assert_eq!(crate::modules::rich::plain_for_index(std::slice::from_ref(&b)), "Einleitung 1 und Kol 2,16 2, dass");
        assert_eq!(heading_title(&b), "Einleitung und Kol 2,16, dass");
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

    /// A bold line and a body line, without styles or sizes (as TextEdit and converters write them).
    fn plain_paras(bold: usize, body: usize, interleave: bool) -> String {
        let b = r#"<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Kapitel</w:t></w:r></w:p>"#;
        let n = r#"<w:p><w:r><w:t>Text</w:t></w:r></w:p>"#;
        let mut doc = String::from(r#"<w:document xmlns:w="w"><w:body>"#);
        if interleave {
            for _ in 0..bold {
                doc += b;
                doc += n;
            }
            doc += &n.repeat(body - bold);
        } else {
            doc += &b.repeat(bold);
            doc += &n.repeat(body);
        }
        doc + "</w:body></w:document>"
    }

    /// Hostile document: 100,000 bold short lines opening the document, then 200,000 body lines.
    /// The heading inference used to be cubic in the bold lines (the import hung for hours).
    #[test]
    fn manual_headings_stay_linear_on_hostile_documents() {
        let doc = plain_paras(100_000, 200_000, false);
        let started = std::time::Instant::now();
        let (blocks, _, _) = docx_blocks(doc.as_bytes(), None, None, None).unwrap();
        let took = started.elapsed();
        assert_eq!(blocks.len(), 300_000);
        assert!(blocks.iter().all(|b| b.k == "p"), "too many candidates: no inferred headings");
        assert!(took < std::time::Duration::from_secs_f64(5.0 * crate::budget::timing_scale()), "took {took:?}");
        // Just below the cap the inference runs: the opening bold lines form one title.
        let n = MAX_HEADING_CANDIDATES;
        let started = std::time::Instant::now();
        let (blocks, _, _) = docx_blocks(plain_paras(n, 3 * n, false).as_bytes(), None, None, None).unwrap();
        let took = started.elapsed();
        assert_eq!(blocks.len(), 1 + 3 * n);
        assert_eq!(blocks[0].k, "h1");
        assert!(blocks[1..].iter().all(|b| b.k == "p"));
        assert!(took < std::time::Duration::from_secs_f64(2.0 * crate::budget::timing_scale()), "took {took:?}");
    }

    /// Above the candidate cap the heuristic is skipped (below it, the same lines would be headings).
    #[test]
    fn manual_headings_are_skipped_above_the_cap() {
        let (few, _, _) = docx_blocks(plain_paras(3, 9, true).as_bytes(), None, None, None).unwrap();
        assert_eq!(few.iter().filter(|b| b.k == "h1").count(), 3);
        let n = MAX_HEADING_CANDIDATES + 1;
        let (many, _, _) = docx_blocks(plain_paras(n, 3 * n, true).as_bytes(), None, None, None).unwrap();
        assert!(many.iter().all(|b| b.k == "p"));
    }

    /// Only the start of the main part is read to check its root element: a part beyond the size
    /// limit is still recognised (and refused later, when it is read in full).
    #[test]
    fn docx_main_part_reads_only_the_root() {
        use std::io::Write;
        let path = std::env::temp_dir().join(format!("office-main-part-{}.docx", std::process::id()));
        let mut z = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
        let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        z.start_file("_rels/.rels", opts).unwrap();
        z.write_all(br#"<Relationships><Relationship Id="r" Type="x/officeDocument" Target="word/document2.xml"/></Relationships>"#).unwrap();
        z.start_file("word/document2.xml", opts.large_file(true)).unwrap();
        z.write_all(br#"<w:document xmlns:w="w"><w:body>"#).unwrap();
        let blank = vec![b' '; 1 << 20];
        for _ in 0..=(MAX_PART >> 20) {
            z.write_all(&blank).unwrap();
        }
        z.write_all(b"</w:body></w:document>").unwrap();
        z.finish().unwrap();
        let found = docx_main_part(&mut open_archive(&path).unwrap());
        std::fs::remove_file(&path).ok();
        assert_eq!(found.as_deref(), Some("word/document2.xml"));
    }

    /// TextEdit writes ODT headings as paragraphs with a larger font (no heading style, no bold).
    #[test]
    fn odt_headings_set_by_size() {
        let p = |style: &str, t: &str| format!(r#"<text:p text:style-name="{style}">{t}</text:p>"#);
        let mut body = String::new();
        body += &p("P1", "Gesetz und Gnade");
        for (h, sub) in [("Einleitung", None), ("Hauptteil: Das Gesetz", Some("Das Gesetz ist gut")), ("Schluss", None)] {
            body += &p("P4", h);
            if let Some(sub) = sub {
                body += &p("P5", sub);
            }
            body += &p("P3", "Ein Absatz mit Text, der so lang ist wie ein gewöhnlicher Absatz in einer Predigt über Joh 3,16.");
            body += &p("P3", "Noch ein Absatz.");
        }
        let content = format!(
            r#"<office:document-content xmlns:office="o" xmlns:text="t" xmlns:style="s" xmlns:fo="f"><office:automatic-styles>
<style:style style:name="P1" style:family="paragraph"><style:text-properties fo:font-size="24.0pt"/></style:style>
<style:style style:name="P3" style:family="paragraph"><style:text-properties fo:font-size="12.0pt"/></style:style>
<style:style style:name="P4" style:family="paragraph"><style:text-properties fo:font-size="18.0pt"/></style:style>
<style:style style:name="P5" style:family="paragraph"><style:text-properties fo:font-size="14.0pt"/></style:style>
</office:automatic-styles><office:body><office:text>{body}</office:text></office:body></office:document-content>"#
        );
        let (mut blocks, _, _, sizes) = odt_blocks_sized(content.as_bytes(), None).unwrap();
        let mut looks = looks_of(&blocks);
        for l in &mut looks {
            l.sz = sizes.get(&l.block).copied().unwrap_or(0);
        }
        infer_headings(&mut blocks, &looks);
        let heads: Vec<(String, String)> = spans(&blocks).into_iter().filter(|(k, _)| k.starts_with('h')).collect();
        assert_eq!(
            heads,
            vec![("h1".into(), "Gesetz und Gnade".into()), ("h1".into(), "Einleitung".into()), ("h1".into(), "Hauptteil: Das Gesetz".into()), ("h2".into(), "Das Gesetz ist gut".into()), ("h1".into(), "Schluss".into())]
        );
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
        // The note and its marker link to each other.
        assert!(blocks[1].s.iter().any(|s| s.t == "1" && s.a.as_deref() == Some("#fn1")) && blocks[1].ids.contains(&"fnref1".to_string()), "{:?}", blocks[1]);
        assert!(notes[0].s.iter().any(|s| s.t == "1" && s.a.as_deref() == Some("#fnref1")) && notes[0].ids.contains(&"fn1".to_string()), "{:?}", notes[0]);
        assert_eq!(spans(&notes), vec![("p".into(), "1 Auch Mt 12,8.".into())]);
    }
}
