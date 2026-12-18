//! PDF books: text layer of every page (hayro, pure Rust; no rendering), one section per page.
//! hayro runs in a child process (`--pdf-text`, ADR 0008): the release build aborts on a panic,
//! so a crafted PDF that panics or loops in the interpreter would otherwise end or block the app;
//! now it costs one page.
//! Glyphs come in content-stream order; line breaks and word spaces are inferred from glyph
//! positions. Scanned PDFs without a text layer are rejected as "empty"; password-protected
//! PDFs as "encrypted". The table of contents is the PDF outline (bookmarks, nested, pointing to
//! pages) when the file has one, else the pages with their first line.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use hayro_interpret::font::Glyph;
use hayro_interpret::hayro_syntax::object::{Array, Dict, ObjRef, Object};
use hayro_interpret::hayro_syntax::Pdf;
use hayro_interpret::util::TransformExt;
use hayro_interpret::{
    interpret_page, BlendMode, ClipPath, Context, Device, GlyphDrawMode, Image, InterpreterCache, InterpreterSettings, Paint, PathDrawMode, SoftMask,
};
use kurbo::{Affine, BezPath, Point, Rect};
use unicode_normalization::UnicodeNormalization;

use crate::modules::rich::{plain, Block, Span};
use crate::modules::writer::{Meta, SectionEntry, Sink};
use crate::modules::{ModuleError, Result};

/// Most characters taken from one page (guards against pathological content streams).
const MAX_PAGE_CHARS: usize = 200_000;
const MAX_PAGES: usize = 20_000;

/// Private-use characters that open and close a superscript run (note marks) in a page text of a
/// book; [`page_blocks`] turns them into superscript spans.
const SUP_ON: char = '\u{E000}';
const SUP_OFF: char = '\u{E001}';
/// A note opens here: its mark opens a line, its text is smaller than the running text.
const NOTE: char = '\u{E002}';

/// Collects the text of one page.
#[derive(Default)]
pub struct TextDevice {
    out: String,
    last: Option<(Point, f64)>,
    pub truncated: bool,
    /// Leave out digits set clearly smaller than the text before them (footnote marks such as the
    /// "75" in "Hebr. 1,5.⁷⁵"), for the reference auditor. Without it (books), such marks are
    /// kept as superscript runs ([`SUP_ON`] … [`SUP_OFF`]).
    pub drop_small_digits: bool,
    /// Size of the superscript run being written.
    sup: Option<f64>,
    /// The line so far holds only note-mark glyphs of this size, starting at this byte: the mark
    /// in front of a footnote ("² So auch …"), known once larger text follows.
    lead: Option<(usize, f64)>,
    /// Size of the last text glyph (no mark, no space) and the largest one of the current line:
    /// a line set in another size than both starts a paragraph (a heading and the text under
    /// it), while small type at a line end ("16ᵗʰ", small capitals) does not.
    body: Option<f64>,
    line_max: f64,
    /// Characters per font size (quarter points) on the page so far: the running text is the
    /// most frequent size, footnotes are set smaller.
    sizes: HashMap<u32, usize>,
}

/// Glyphs a note mark is made of.
pub(crate) fn mark_glyph(text: &str) -> bool {
    !text.is_empty() && text.chars().all(|c| c.is_ascii_digit() || matches!(c, '*' | '†' | '‡'))
}

impl TextDevice {
    /// Adds a glyph's text at device position `at`; `advance` is its device-space width if the
    /// font knows it (else estimated from the font size).
    pub fn push(&mut self, text: &str, at: Point, size: f64, advance: Option<f64>) {
        if self.out.len() >= MAX_PAGE_CHARS {
            self.truncated = true;
            return;
        }
        let size = size.abs().max(1.0);
        let text = &text.replace([SUP_ON, SUP_OFF, NOTE], "");
        let same_line_smaller = self.last.is_some_and(|(p, prev)| size < 0.8 * prev && (at.y - p.y).abs() < 0.6 * prev);
        if self.drop_small_digits && same_line_smaller && !text.is_empty() && text.chars().all(|c| c.is_ascii_digit()) {
            return;
        }
        let mark = mark_glyph(text);
        // A superscript run ends at the first glyph that is no mark of its size.
        if let Some(sup) = self.sup {
            if !(mark && (size - sup).abs() < 0.15 * sup) {
                self.out.push(SUP_OFF);
                self.sup = None;
            }
        }
        if let Some((prev, prev_size)) = self.last {
            let dy = (at.y - prev.y).abs();
            let new_line = dy > 0.6 * size.max(prev_size);
            if let Some((start, lead)) = self.lead.filter(|_| !new_line && !mark && !text.trim().is_empty()) {
                // Larger text after the marks that open a line: they are superscript. Followed by
                // text smaller than the running text, they are the mark of a footnote, which
                // starts a paragraph of its own (a verse number opening a line is not).
                self.lead = None;
                if size >= 1.25 * lead {
                    let note = self.running().is_some_and(|r| size < 0.95 * r);
                    self.out.push(SUP_OFF);
                    self.out.insert(start, SUP_ON);
                    if note {
                        self.out.insert(start, NOTE);
                        if self.out[..start].ends_with('\n') && !self.out[..start].ends_with("\n\n") {
                            self.out.insert(start, '\n');
                        }
                    }
                }
            }
            if new_line {
                // New line; a larger vertical gap, or text in another size, starts a paragraph.
                let other = |b: f64| size > 1.15 * b || b > 1.15 * size;
                let prev_max = std::mem::take(&mut self.line_max);
                let resized = !self.drop_small_digits && !mark && !text.trim().is_empty() && self.body.is_some_and(other) && (prev_max == 0.0 || other(prev_max));
                let gap = if resized || dy > 1.9 * size.max(prev_size) { "\n\n" } else { "\n" };
                if !self.out.ends_with('\n') {
                    self.out.push_str(gap);
                }
                self.lead = (!self.drop_small_digits && mark).then_some((self.out.len(), size));
            } else if self.drop_small_digits && (at.x - prev.x > 3.0 * size || at.x < prev.x - size) {
                // A jump to another column on the same baseline (margin note numbers): an
                // invisible separator keeps the auditor from reading it as part of a reference.
                self.out.push_str(" \u{2063} ");
            } else if at.x - prev.x > 0.15 * size && !self.out.ends_with([' ', '\n']) && !text.starts_with(' ') {
                self.out.push(' ');
            }
        }
        // A small mark right after larger text on its line opens a superscript run ("1,17¹").
        if !self.drop_small_digits && mark && same_line_smaller && self.sup.is_none() {
            self.out.push(SUP_ON);
            self.sup = Some(size);
        }
        self.out.push_str(text);
        if !mark && !text.trim().is_empty() {
            self.body = Some(size);
            self.line_max = self.line_max.max(size);
            *self.sizes.entry((size * 4.0).round() as u32).or_insert(0) += text.chars().count();
        }
        let advance = advance.filter(|a| a.is_finite() && *a >= 0.0).unwrap_or(0.5 * size * text.chars().count() as f64);
        self.last = Some((Point::new(at.x + advance, at.y), size));
    }

    /// The size most of the page's text is set in so far.
    fn running(&self) -> Option<f64> {
        self.sizes.iter().max_by_key(|(k, n)| (**n, **k)).map(|(k, _)| *k as f64 / 4.0)
    }

    pub fn take(&mut self) -> String {
        self.last = None;
        self.lead = None;
        self.body = None;
        self.line_max = 0.0;
        self.sizes.clear();
        if self.sup.take().is_some() {
            self.out.push(SUP_OFF);
        }
        let out = std::mem::take(&mut self.out);
        // Canonical forms: some fonts map ";" to U+037E GREEK QUESTION MARK (Word's PDF export
        // does), which hid "Röm 3,23; 5,8" from the reference linker; a combining mark drawn as a
        // glyph of its own joins its letter.
        if out.is_ascii() {
            out
        } else {
            out.nfc().collect()
        }
    }
}

impl<'a> Device<'a> for TextDevice {
    fn set_soft_mask(&mut self, _: Option<SoftMask<'a>>) {}
    fn set_blend_mode(&mut self, _: BlendMode) {}
    fn draw_path(&mut self, _: &BezPath, _: Affine, _: &Paint<'a>, _: &PathDrawMode) {}
    fn push_clip_path(&mut self, _: &ClipPath) {}
    fn push_transparency_group(&mut self, _: f32, _: Option<SoftMask<'a>>, _: BlendMode) {}
    fn draw_glyph(&mut self, glyph: &Glyph<'a>, transform: Affine, glyph_transform: Affine, _: &Paint<'a>, _: &GlyphDrawMode) {
        let Some(u) = glyph.as_unicode() else { return };
        let text = match u {
            hayro_interpret::hayro_cmap::BfString::Char(c) => c.to_string(),
            hayro_interpret::hayro_cmap::BfString::String(s) => s,
        };
        if text.chars().all(|c| c.is_control() && c != '\n') {
            return;
        }
        let m = transform * glyph_transform;
        let at = m * Point::ORIGIN;
        // Font size in device space: length of the transformed unit em (glyph space is 1/1000).
        let c = m.as_coeffs();
        let size = (c[2] * c[2] + c[3] * c[3]).sqrt() * 1000.0;
        let size = if size.is_finite() && size > 0.5 && size < 2000.0 { size } else { 10.0 };
        let advance = match glyph {
            Glyph::Outline(g) => g.advance_width().map(|w| (c[0] * c[0] + c[1] * c[1]).sqrt() * w as f64),
            _ => None,
        };
        self.push(&text, at, size, advance);
    }
    fn draw_image(&mut self, _: Image<'a, '_>, _: Affine) {}
    fn pop_clip_path(&mut self) {}
    fn pop_transparency_group(&mut self) {}
}

/// PDF text strings: UTF-16BE with BOM or PDFDocEncoding (≈ Latin-1).
pub(crate) fn pdf_string(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let units: Vec<u16> = bytes[2..].chunks_exact(2).map(|p| u16::from_be_bytes([p[0], p[1]])).collect();
        String::from_utf16_lossy(&units)
    } else if let Ok(s) = std::str::from_utf8(bytes) {
        s.to_string()
    } else {
        bytes.iter().map(|&b| b as char).collect()
    }
}

/// Largest PDF read (the biggest real books are a few hundred MB of scans).
const MAX_PDF: u64 = 1024 * 1024 * 1024;

fn load(path: &Path) -> Result<Pdf> {
    let data = crate::modules::read_source(path, MAX_PDF, "PDF")?;
    Pdf::new(data).map_err(|e| match e {
        hayro_interpret::hayro_syntax::LoadPdfError::Decryption(_) => ModuleError::new("encrypted", "PDF is password-protected"),
        _ => ModuleError::new("corrupt", "PDF cannot be read"),
    })
}

pub fn probe(path: &Path) -> Result<Meta> {
    let mut meta = Meta::default();
    child::run(path, child::Mode::Meta, |e| {
        if let child::Event::Head(h) = e {
            meta = Meta { title: h.title, author: h.author, description: h.subject, ..Meta::default() };
        }
        Ok(())
    })?;
    Ok(meta)
}

/// Paragraphs of a page text: blank lines separate them; hyphenated line ends are joined.
pub fn paragraphs(text: &str) -> Vec<String> {
    text.split("\n\n")
        .map(|p| {
            let mut joined = String::new();
            for line in p.lines() {
                let l = line.trim();
                if l.is_empty() {
                    continue;
                }
                let after = |d: char, f: fn(char) -> bool| joined.strip_suffix(d).is_some_and(|j| j.ends_with(f));
                let hyphen = after('-', char::is_alphabetic);
                let range = (after('-', |c| c.is_ascii_digit()) || after('–', |c| c.is_ascii_digit())) && l.starts_with(|c: char| c.is_ascii_digit());
                if hyphen && l.chars().next().is_some_and(char::is_lowercase) {
                    // A word broken at the line end.
                    joined.pop();
                } else if range || (hyphen && l.starts_with(char::is_uppercase)) {
                    // A range ("12-⏎13") or a compound ("Johannes-⏎Evangelium") keeps its dash.
                } else if joined.ends_with(['(', '[', '„']) {
                    // An opening bracket or quote at the line end belongs to the next word.
                } else if !joined.is_empty() {
                    joined.push(' ');
                }
                joined.push_str(l);
            }
            joined
        })
        .filter(|p| !p.is_empty())
        .collect()
}

/// Paragraphs of a page's text, and which of them the text device saw as notes ([`NOTE`]).
pub(crate) fn page_blocks(text: &str) -> (Vec<Block>, Vec<usize>) {
    let mut notes = Vec::new();
    let blocks = paragraphs(text)
        .into_iter()
        .enumerate()
        .map(|(i, t)| {
            if t.starts_with(NOTE) {
                notes.push(i);
            }
            Block { k: "p".into(), s: spans_of(&t), ids: vec![] }
        })
        .collect();
    (blocks, notes)
}

/// Links the note marks of page `n` and its notes (paragraphs opening with the same superscript
/// mark, after the mark) both ways, like the notes of Word documents. Notes are the paragraphs
/// set as notes (`notes`, at the foot of any column) and those opening with a mark at the foot of
/// the page.
fn link_page_notes(blocks: &mut [Block], notes: &[usize], n: i64) {
    let mark = |s: &Span| s.sup && { let t = s.t.trim(); !t.is_empty() && t.chars().count() <= 3 && t.chars().all(|c| c.is_ascii_digit() || matches!(c, '*' | '†' | '‡')) };
    // Notes stand at the foot of the page: the run of paragraphs opening with a mark at the end
    // (after it at most a page number).
    let mut foot = blocks.len();
    while foot > 0 && plain(std::slice::from_ref(&blocks[foot - 1])).trim().chars().count() <= 8 && !blocks[foot - 1].s.first().is_some_and(|s| mark(s)) {
        foot -= 1;
    }
    let end = foot;
    while foot > 0 && blocks[foot - 1].s.first().is_some_and(|s| mark(s)) {
        foot -= 1;
    }
    let mut at: Vec<usize> = notes.iter().copied().filter(|&i| i < blocks.len()).chain(foot..end).collect();
    at.sort_unstable();
    at.dedup();
    let mut notes: HashMap<String, usize> = HashMap::new();
    for i in at {
        if let Some(first) = blocks[i].s.first().filter(|s| mark(s)) {
            notes.entry(first.t.trim().to_string()).or_insert(i);
        }
    }
    if notes.is_empty() {
        return;
    }
    // A note mark is set against the word before it ("Paulus¹⁷"), a verse number after a space
    // ("geliebt, ¹⁷Denn"): marks set against a word first, then any.
    let mut linked: HashSet<String> = HashSet::new();
    for attached in [true, false] {
        for i in 0..blocks.len() {
            for j in 0..blocks[i].s.len() {
                let m = blocks[i].s[j].t.trim().to_string();
                let Some(&note) = notes.get(&m) else { continue };
                if !mark(&blocks[i].s[j]) || note <= i || blocks[i].s[j].a.is_some() || linked.contains(&m) {
                    continue;
                }
                if attached && (j == 0 || blocks[i].s[j].t.starts_with(char::is_whitespace) || blocks[i].s[j - 1].t.ends_with(char::is_whitespace)) {
                    continue;
                }
                linked.insert(m.clone());
                blocks[i].s[j].a = Some(format!("page-{n}#p{n}n{m}"));
                blocks[i].ids.push(format!("p{n}r{m}"));
                blocks[note].s[0].a = Some(format!("page-{n}#p{n}r{m}"));
                blocks[note].ids.push(format!("p{n}n{m}"));
            }
        }
    }
}

/// Spans of a paragraph: superscript runs ([`SUP_ON`] … [`SUP_OFF`]) become superscript spans, so
/// note marks stay apart from the words and references before them.
pub(crate) fn spans_of(t: &str) -> Vec<Span> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut sup = false;
    for c in t.chars() {
        if c == NOTE {
            continue;
        }
        if c == SUP_ON || c == SUP_OFF {
            if !cur.is_empty() {
                out.push(Span { t: std::mem::take(&mut cur), sup, ..Span::default() });
            }
            sup = c == SUP_ON;
        } else {
            cur.push(c);
        }
    }
    if !cur.is_empty() {
        out.push(Span { t: cur, sup, ..Span::default() });
    }
    out
}

/// Text layer of one page (`None` when the page cannot be interpreted).
fn page_text<'a>(page: &hayro_interpret::hayro_syntax::page::Page<'a>, cache: &InterpreterCache<'a>, drop_small_digits: bool) -> Option<(String, bool)> {
    #[cfg(test)]
    tests::fault(page);
    let mut dev = TextDevice { drop_small_digits, ..TextDevice::default() };
    let transform = page.initial_transform(true).to_kurbo();
    let (w, h) = page.render_dimensions();
    // Catches panics only where they unwind (debug builds, tests); in the release build a panic
    // ends the child process, and `child::run` loses just this page.
    let run = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let mut ctx = Context::new(transform, Rect::new(0.0, 0.0, w as f64, h as f64), cache, page.xref(), InterpreterSettings::default());
        interpret_page(page, &mut ctx, &mut dev);
    }));
    run.ok()?;
    let truncated = dev.truncated;
    Some((dev.take(), truncated))
}

/// Raw text of every page (lines separated by `\n`, paragraphs by a blank line), for the
/// reference auditor (`crate::audit`). Pages without text or that fail to interpret are empty.
pub fn page_texts(path: &Path) -> Result<Vec<String>> {
    let mut out: Vec<String> = Vec::new();
    child::run(path, child::Mode::Audit, |e| {
        match e {
            child::Event::Head(h) => out = vec![String::new(); h.pages],
            child::Event::Page(i, page) => {
                if let (Some(slot), Some((t, _))) = (out.get_mut(i), page) {
                    *slot = t;
                }
            }
        }
        Ok(())
    })?;
    if out.iter().all(|t| t.trim().is_empty()) {
        return Err(ModuleError::new("empty", "PDF without a text layer (scanned pages need OCR first)"));
    }
    Ok(out)
}

/// First object reference of a destination array (`[3 0 R /XYZ …]`).
fn first_ref(data: &[u8]) -> Option<(i32, i32)> {
    // Byte cut, so decode lossily (a cut multi-byte character must not drop the whole entry).
    let text = String::from_utf8_lossy(&data[..data.len().min(64)]);
    let mut words = text.trim_start_matches(|c: char| c == '[' || c.is_whitespace()).split_whitespace();
    let n: i32 = words.next()?.parse().ok()?;
    let g: i32 = words.next()?.parse().ok()?;
    words.next()?.starts_with('R').then_some((n, g))
}

/// Most outline entries taken (also guards against cyclic `Next` chains).
const MAX_OUTLINE: usize = 5_000;

type PageIds = std::collections::HashMap<(i32, i32), usize>;

/// Named destinations (name → page reference), from the `/Names /Dests` tree and the older
/// `/Dests` dictionary of the catalog: LaTeX (hyperref) and other producers point outline
/// entries to names. At most [`MAX_OUTLINE`] × 4 names, at most 16 levels of the tree.
type Named = std::collections::HashMap<Vec<u8>, (i32, i32)>;

fn dest_ref(obj: Object<'_>, named: &Named) -> Option<(i32, i32)> {
    match obj {
        Object::Array(a) => first_ref(a.data()),
        Object::Dict(d) => d.get::<Array>(b"D").and_then(|a| first_ref(a.data())),
        Object::String(s) => named.get(s.as_bytes()).copied(),
        Object::Name(n) => named.get(n.as_ref()).copied(),
        _ => None,
    }
}

/// Nodes and names of the named-destination tree walked so far, and the tree nodes already seen
/// (a node reached again through another parent, or through itself, is not walked twice).
#[derive(Default)]
struct NameWalk {
    seen: usize,
    visited: HashSet<ObjRef>,
}

fn walk_names(node: Dict<'_>, depth: usize, out: &mut Named, walk: &mut NameWalk) {
    // Every node counts; a tree whose kids point back to itself or share their kids is walked
    // once per node object, not once per path to it.
    if let Some(id) = node.obj_id() {
        if !walk.visited.insert(ObjRef::from(id)) {
            return;
        }
    }
    walk.seen += 1;
    if depth > 16 || walk.seen > 4 * MAX_OUTLINE {
        return;
    }
    if let Some(names) = node.get::<Array>(b"Names") {
        let mut it = names.iter::<Object>();
        while let (Some(key), Some(value)) = (it.next(), it.next()) {
            walk.seen += 1;
            if walk.seen > 4 * MAX_OUTLINE {
                return;
            }
            let key = match key {
                Object::String(s) => s.as_bytes().to_vec(),
                Object::Name(n) => n.as_ref().to_vec(),
                _ => continue,
            };
            if let Some(r) = dest_ref(value, &Named::new()) {
                out.insert(key, r);
            }
        }
    }
    if let Some(kids) = node.get::<Array>(b"Kids") {
        for kid in kids.iter::<Dict>() {
            if walk.seen > 4 * MAX_OUTLINE {
                break;
            }
            walk_names(kid, depth + 1, out, walk);
        }
    }
}

/// [`named_dests`] and the number of tree nodes and names it walked.
fn named_dests_walked(catalog: &Dict<'_>) -> (Named, usize) {
    let mut out = Named::new();
    let mut walk = NameWalk::default();
    if let Some(tree) = catalog.get::<Dict>(b"Names").and_then(|n| n.get::<Dict>(b"Dests")) {
        walk_names(tree, 0, &mut out, &mut walk);
    }
    if let Some(dests) = catalog.get::<Dict>(b"Dests") {
        for name in dests.keys().take(4 * MAX_OUTLINE) {
            if let Some(r) = dests.get::<Object>(name.as_ref()).and_then(|v| dest_ref(v, &Named::new())) {
                out.insert(name.as_ref().to_vec(), r);
            }
        }
    }
    (out, walk.seen)
}

fn named_dests(catalog: &Dict<'_>) -> Named {
    named_dests_walked(catalog).0
}

fn walk_outline(first: Option<Dict<'_>>, level: i64, pages: &PageIds, named: &Named, out: &mut Vec<(i64, String, usize)>, seen: &mut usize) {
    let mut item = first;
    while let Some(entry) = item {
        *seen += 1;
        if *seen > MAX_OUTLINE {
            return;
        }
        let title = entry.get::<hayro_interpret::hayro_syntax::object::String>(b"Title").map(|t| pdf_string(t.as_bytes())).unwrap_or_default();
        let dest = entry.get::<Object>(b"Dest").or_else(|| entry.get::<Dict>(b"A").and_then(|a| a.get::<Object>(b"D")));
        if let Some(page) = dest.and_then(|d| dest_ref(d, named)).and_then(|r| pages.get(&r).copied()) {
            let title: String = title.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(300).collect();
            if !title.is_empty() {
                out.push((level.min(6), title, page));
            }
        }
        if level < 8 {
            walk_outline(entry.get::<Dict>(b"First"), level + 1, pages, named, out, seen);
        }
        item = entry.get::<Dict>(b"Next");
    }
}

/// The PDF outline as (level, title, 0-based page index); empty when the file has none.
pub fn outline(pdf: &Pdf) -> Vec<(i64, String, usize)> {
    let xref = pdf.xref();
    let Some(catalog) = xref.get::<Dict>(xref.root_id()) else { return vec![] };
    let Some(root) = catalog.get::<Dict>(b"Outlines") else { return vec![] };
    let mut pages = PageIds::new();
    for (i, p) in pdf.pages().iter().enumerate() {
        if let Some(id) = p.raw().obj_id() {
            let r = ObjRef::from(id);
            pages.entry((r.obj_number, r.gen_number)).or_insert(i);
        }
    }
    let named = named_dests(&catalog);
    let mut out = Vec::new();
    let mut seen = 0;
    walk_outline(root.get::<Dict>(b"First"), 1, &pages, &named, &mut out, &mut seen);
    out
}

pub fn read(path: &Path, sink: &mut dyn Sink) -> Result<()> {
    let mut marks: Vec<(i64, String, usize)> = Vec::new();
    let mut page_section: Vec<Option<i64>> = Vec::new();
    let mut total = 0u64;
    let mut with_text = 0;
    child::run(path, child::Mode::Pages, |e| {
        let (i, page) = match e {
            child::Event::Head(h) => {
                marks = h.outline;
                page_section = vec![None; h.pages];
                total = h.pages as u64;
                return Ok(());
            }
            child::Event::Page(i, page) => (i, page),
        };
        let Some((text, truncated)) = page else {
            sink.skip(1);
            return Ok(());
        };
        if truncated {
            sink.truncated();
        }
        let n = i as i64 + 1;
        let (mut body, notes) = page_blocks(&text);
        link_page_notes(&mut body, &notes, n);
        if body.is_empty() {
            return Ok(());
        }
        with_text += 1;
        let first: String = plain(&body[..1]).chars().take(80).collect();
        let id = sink.section(SectionEntry { level: 1, title: first.clone(), anchor: Some(format!("page-{n}")), page: Some(n), body })?;
        if let Some(slot) = page_section.get_mut(i) {
            *slot = Some(id);
        }
        if marks.is_empty() {
            sink.toc(1, &format!("{n} · {first}"), id, None);
        }
        sink.progress(n as u64, total);
        Ok(())
    })?;
    if with_text == 0 {
        return Err(ModuleError::new("empty", "PDF without a text layer (scanned pages need OCR first)"));
    }
    // Outline entries point to the first page with text at or after their page.
    for (level, title, page) in &marks {
        if let Some(id) = page_section.iter().skip(*page).flatten().next() {
            sink.toc(*level, title, *id, None);
        }
    }
    Ok(())
}

/// The child process that runs hayro (ADR 0008) and the parent side that drives it.
pub mod child {
    use std::io::{BufRead, BufReader, Read, Write};
    use std::path::Path;
    use std::process::{Child, Command, Stdio};
    use std::sync::mpsc;
    use std::time::Duration;

    use hayro_interpret::InterpreterCache;
    use serde::{Deserialize, Serialize};

    use super::{load, outline, page_text, pdf_string, MAX_PAGES};
    use crate::modules::{ModuleError, Result};

    /// Hidden argument of the app binary that runs the child (`main.rs`).
    pub const ARG: &str = "--pdf-text";
    /// Prefix of the child's protocol lines on stdout (anything else there is ignored).
    const MARK: &[u8] = b"\x01pdf:";
    /// Longest protocol line (a page is at most 200,000 characters, escaped in JSON).
    const MAX_LINE: u64 = 8 * 1024 * 1024;
    /// Most bytes read from one child run.
    const MAX_OUTPUT: u64 = 2 * 1024 * 1024 * 1024;
    /// Time a page (or opening the file) may take before the child is stopped and the page lost.
    #[cfg(not(test))]
    const STALL: Duration = Duration::from_secs(60);

    /// The stall time: 60 s; in tests 5 s × the timing scale (a slow runner's child still reads
    /// its pages).
    fn stall() -> Duration {
        #[cfg(test)]
        return crate::budget::scaled(Duration::from_secs(5));
        #[cfg(not(test))]
        STALL
    }
    /// Child runs that may end early (crash, stall) before the file counts as damaged.
    const MAX_RESTARTS: usize = 8;

    #[derive(Clone, Copy, Debug, PartialEq)]
    pub enum Mode {
        /// Metadata only.
        Meta,
        /// Page texts of a book, with the outline.
        Pages,
        /// Page texts for the reference auditor (small digits dropped).
        Audit,
    }

    impl Mode {
        fn arg(self) -> &'static str {
            match self {
                Mode::Meta => "meta",
                Mode::Pages => "pages",
                Mode::Audit => "audit",
            }
        }
    }

    /// What [`run`] hands on: the head once, then every page in order.
    pub enum Event {
        Head(Head),
        /// Page index and its text (`None`: it cannot be interpreted).
        Page(usize, Option<(String, bool)>),
    }

    /// What the child reports first.
    #[derive(Serialize, Deserialize, Debug, Default)]
    pub struct Head {
        pub pages: usize,
        pub title: String,
        pub author: String,
        pub subject: String,
        pub outline: Vec<(i64, String, usize)>,
    }

    #[derive(Serialize, Deserialize, Debug)]
    #[serde(tag = "k", rename_all = "lowercase")]
    enum Msg {
        Head(Head),
        /// Page `i`: its text and whether it was cut, `None` if it cannot be interpreted.
        Page { i: usize, t: Option<(String, bool)> },
        Err { code: String, detail: String },
        Done,
    }

    // ---- child ------------------------------------------------------------------------------

    /// Entry of the child: `<mode> <first page> <path>`; writes the protocol to stdout. Returns
    /// the exit code.
    pub fn main(args: &[String]) -> i32 {
        let [mode, from, path] = args else { return 2 };
        let mode = match mode.as_str() {
            "meta" => Mode::Meta,
            "pages" => Mode::Pages,
            "audit" => Mode::Audit,
            _ => return 2,
        };
        let Ok(from) = from.parse::<usize>() else { return 2 };
        let mut out = std::io::stdout().lock();
        match serve(mode, from, Path::new(path), &mut out) {
            Ok(()) => 0,
            Err(_) => 1,
        }
    }

    fn send(out: &mut dyn Write, msg: &Msg) -> std::io::Result<()> {
        out.write_all(MARK)?;
        serde_json::to_writer(&mut *out, msg)?;
        out.write_all(b"\n")?;
        out.flush()
    }

    fn serve(mode: Mode, from: usize, path: &Path, out: &mut dyn Write) -> std::io::Result<()> {
        let pdf = match load(path) {
            Ok(p) => p,
            Err(e) => return send(out, &Msg::Err { code: e.code().into(), detail: e.to_string() }),
        };
        let pages = pdf.pages();
        if pages.len() > MAX_PAGES {
            return send(out, &Msg::Err { code: "limit".into(), detail: "PDF with too many pages".into() });
        }
        let m = pdf.metadata();
        let s = |v: &Option<Vec<u8>>| v.as_deref().map(pdf_string).unwrap_or_default();
        let outline = if mode == Mode::Pages { outline(&pdf) } else { Vec::new() };
        send(out, &Msg::Head(Head { pages: pages.len(), title: s(&m.title), author: s(&m.author), subject: s(&m.subject), outline }))?;
        if mode != Mode::Meta {
            let cache = InterpreterCache::new();
            #[cfg(test)]
            super::tests::FAULT_FILE.with(|f| *f.borrow_mut() = Some(path.to_string_lossy().into_owned()));
            for (i, page) in pages.iter().enumerate().skip(from) {
                #[cfg(test)]
                super::tests::PAGE_INDEX.with(|c| c.set(i));
                send(out, &Msg::Page { i, t: page_text(page, &cache, mode == Mode::Audit) })?;
            }
        }
        send(out, &Msg::Done)
    }

    // ---- parent -----------------------------------------------------------------------------

    /// Stops the child when the run ends early.
    struct Running(Child);

    impl Drop for Running {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    fn spawn(mode: Mode, from: usize, path: &Path) -> std::io::Result<Child> {
        let exe = std::env::current_exe()?;
        let args = [mode.arg().to_string(), from.to_string(), path.to_string_lossy().into_owned()];
        let mut cmd = Command::new(exe);
        if cfg!(test) {
            // The unit-test binary has no `main`: it runs the child through a test (see tests).
            cmd.args(["--exact", "modules::readers::pdf::tests::pdf_child_entry", "--nocapture", "--test-threads=1", "-q"]);
            cmd.env("SOZZINI_PDF_CHILD", serde_json::to_string(&args).unwrap_or_default());
        } else {
            cmd.arg(ARG).args(&args);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()
    }

    /// Protocol messages of a child's stdout, bounded per line and in total; ends at the end of
    /// the output or at the first line out of bounds.
    fn lines(stdout: impl Read + Send + 'static) -> mpsc::Receiver<Msg> {
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let mut r = BufReader::new(stdout);
            let mut total = 0u64;
            loop {
                let mut line = Vec::new();
                let Ok(n) = (&mut r).take(MAX_LINE + 1).read_until(b'\n', &mut line) else { break };
                total += n as u64;
                if n == 0 || line.len() as u64 > MAX_LINE || total > MAX_OUTPUT {
                    break;
                }
                let Some(json) = line.strip_prefix(MARK) else { continue };
                let Ok(msg) = serde_json::from_slice::<Msg>(json) else { break };
                if tx.send(msg).is_err() {
                    break;
                }
            }
        });
        rx
    }

    fn known_code(code: &str) -> &'static str {
        ["encrypted", "corrupt", "limit", "too-large", "empty", "not-found"].into_iter().find(|c| *c == code).unwrap_or("corrupt")
    }

    /// Reads `path` in a child process: the head once, then every page in order (`None`: the
    /// page cannot be interpreted). A child that crashes or stalls on a page loses
    /// that page; the next child goes on after it.
    pub fn run(path: &Path, mode: Mode, mut on: impl FnMut(Event) -> Result<()>) -> Result<()> {
        let mut from = 0usize;
        let mut pages: Option<usize> = None;
        for _ in 0..=MAX_RESTARTS {
            let mut child = Running(spawn(mode, from, path)?);
            let Some(stdout) = child.0.stdout.take() else { return Err(ModuleError::new("corrupt", "PDF reader did not start")) };
            let rx = lines(stdout);
            loop {
                match rx.recv_timeout(stall()) {
                    Ok(Msg::Head(h)) => {
                        if pages.is_none() {
                            pages = Some(h.pages);
                            on(Event::Head(h))?;
                        }
                    }
                    Ok(Msg::Page { i, t }) if i == from => {
                        on(Event::Page(i, t))?;
                        from += 1;
                    }
                    Ok(Msg::Page { .. }) => return Err(ModuleError::new("corrupt", "PDF reader out of order")),
                    Ok(Msg::Err { code, detail }) => return Err(ModuleError::new(known_code(&code), detail)),
                    Ok(Msg::Done) => return Ok(()),
                    // Crashed, stalled or out of bounds: stop it, lose the page it was on.
                    Err(_) => break,
                }
            }
            drop(child);
            let Some(n) = pages else { return Err(ModuleError::new("corrupt", "PDF cannot be read")) };
            if mode == Mode::Meta {
                return Ok(());
            }
            if from < n {
                log::warn!("PDF page {} could not be read (the reader stopped)", from + 1);
                on(Event::Page(from, None))?;
                from += 1;
            }
            if from >= n {
                return Ok(());
            }
        }
        Err(ModuleError::new("corrupt", "PDF reader stopped too often"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The child process of the unit tests (`child::spawn`): idle unless started as a child.
    #[test]
    fn pdf_child_entry() {
        let Ok(args) = std::env::var("SOZZINI_PDF_CHILD") else { return };
        let args: Vec<String> = serde_json::from_str(&args).unwrap_or_default();
        std::process::exit(child::main(&args));
    }

    /// Faults the tests inject while page `n` of a file named `abort-page-<n>.pdf` or
    /// `hang-page-<n>.pdf` is interpreted: what a crafted PDF can make hayro do with
    /// `panic = "abort"` (end the process) or with a loop (never return).
    pub(super) fn fault(page: &hayro_interpret::hayro_syntax::page::Page<'_>) {
        let Some(name) = FAULT_FILE.with(|f| f.borrow().clone()) else { return };
        let index = PAGE_INDEX.with(|i| i.get());
        if name.contains(&format!("abort-page-{index}.")) {
            std::process::abort();
        }
        if name.contains(&format!("hang-page-{index}.")) {
            loop {
                std::thread::sleep(std::time::Duration::from_secs(60));
            }
        }
        let _ = page;
    }

    thread_local! {
        pub(super) static FAULT_FILE: std::cell::RefCell<Option<String>> = const { std::cell::RefCell::new(None) };
        pub(super) static PAGE_INDEX: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
    }

    /// A PDF with one page per entry (Helvetica text lines; offsets computed).
    fn write_pdf(path: &Path, pages: &[&[&str]]) {
        let n = pages.len();
        let mut objs = vec!["<< /Type /Catalog /Pages 2 0 R >>".to_string()];
        let kids: Vec<String> = (0..n).map(|i| format!("{} 0 R", 4 + 2 * i)).collect();
        objs.push(format!("<< /Type /Pages /Kids [{}] /Count {n} >>", kids.join(" ")));
        objs.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>".to_string());
        for (i, lines) in pages.iter().enumerate() {
            let mut content = String::from("BT /F1 12 Tf 72 720 Td 14 TL\n");
            for l in *lines {
                content.push_str(&format!("({l}) Tj T*\n"));
            }
            content.push_str("ET");
            objs.push(format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents {} 0 R >>", 5 + 2 * i));
            objs.push(format!("<< /Length {} >>\nstream\n{content}\nendstream", content.len()));
        }
        objs.push("<< /Title (Fehlerbuch) /Author (Tester) >>".to_string());
        let mut out = b"%PDF-1.4\n".to_vec();
        let mut offsets = Vec::new();
        for (i, o) in objs.iter().enumerate() {
            offsets.push(out.len());
            out.extend_from_slice(format!("{} 0 obj\n{o}\nendobj\n", i + 1).as_bytes());
        }
        let xref = out.len();
        out.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", objs.len() + 1).as_bytes());
        for off in offsets {
            out.extend_from_slice(format!("{off:010} 00000 n \n").as_bytes());
        }
        out.extend_from_slice(format!("trailer\n<< /Size {} /Root 1 0 R /Info {} 0 R >>\nstartxref\n{xref}\n%%EOF\n", objs.len() + 1, objs.len()).as_bytes());
        std::fs::write(path, out).unwrap();
    }

    /// A PDF (bytes) of one page whose catalog points to a named-destination tree: `nodes` are the
    /// tree's objects from the root (object 5) on.
    fn pdf_with_name_tree(nodes: &[String]) -> Vec<u8> {
        let mut objs = vec![
            "<< /Type /Catalog /Pages 2 0 R /Names << /Dests 5 0 R >> >>".to_string(),
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>".to_string(),
            "<< /Length 0 >>\nstream\n\nendstream".to_string(),
        ];
        objs.extend(nodes.iter().cloned());
        let mut out = b"%PDF-1.4\n".to_vec();
        let mut offsets = Vec::new();
        for (i, o) in objs.iter().enumerate() {
            offsets.push(out.len());
            out.extend_from_slice(format!("{} 0 obj\n{o}\nendobj\n", i + 1).as_bytes());
        }
        let xref = out.len();
        out.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", objs.len() + 1).as_bytes());
        for off in offsets {
            out.extend_from_slice(format!("{off:010} 00000 n \n").as_bytes());
        }
        out.extend_from_slice(format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n", objs.len() + 1).as_bytes());
        out
    }

    fn walked(bytes: Vec<u8>) -> (Named, usize) {
        let pdf = Pdf::new(bytes).unwrap();
        let xref = pdf.xref();
        let catalog = xref.get::<Dict>(xref.root_id()).unwrap();
        named_dests_walked(&catalog)
    }

    /// A named-destination tree is walked once per node object: kids that point back to their own
    /// node or several kids naming the same node (16 levels of 8 such kids would be 8^16 paths)
    /// cost one visit each, and the names under them are still found.
    #[test]
    fn a_name_tree_is_walked_once_per_node() {
        let (named, seen) = walked(pdf_with_name_tree(&["<< /Kids [5 0 R 5 0 R 5 0 R 5 0 R 5 0 R 5 0 R 5 0 R 5 0 R] >>".to_string()]));
        assert!(named.is_empty());
        assert!(seen <= 2, "{seen} visits");
        let mut nodes: Vec<String> = (0..15).map(|i| format!("<< /Kids [{}] >>", vec![format!("{} 0 R", 6 + i); 8].join(" "))).collect();
        nodes.push("<< /Names [(teil1) [3 0 R /Fit]] >>".to_string());
        let (named, seen) = walked(pdf_with_name_tree(&nodes));
        assert_eq!(named.get(b"teil1".as_slice()), Some(&(3, 0)));
        assert!(seen <= 17, "{seen} visits for 16 nodes and one name");
    }

    fn fault_dir() -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("sozzini-pdf-fault-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    /// QA 0.4.0 R2-N2: with `panic = "abort"` a page that crashes or hangs the interpreter would
    /// end or block the app; it runs in a child process, so only that page is lost.
    #[test]
    fn a_page_that_aborts_or_hangs_the_interpreter_loses_only_that_page() {
        let dir = fault_dir();
        let pages: [&[&str]; 3] = [&["Erste Seite"], &["Zweite Seite"], &["Dritte Seite"]];
        for (name, lost) in [("abort-page-1.pdf", 1), ("hang-page-0.pdf", 0), ("ok.pdf", usize::MAX)] {
            let p = dir.join(name);
            write_pdf(&p, &pages);
            let texts = page_texts(&p).unwrap();
            assert_eq!(texts.len(), 3, "{name}");
            for (i, t) in texts.iter().enumerate() {
                assert_eq!(t.trim().is_empty(), i == lost, "{name} page {i}: {t:?}");
            }
            assert_eq!(probe(&p).unwrap().title, "Fehlerbuch");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Writes glyphs as a PDF content stream would: (text, x, y, size); y grows downwards.
    fn page(glyphs: &[(&str, f64, f64, f64)]) -> Vec<Block> {
        let mut dev = TextDevice::default();
        for &(t, x, y, size) in glyphs {
            dev.push(t, Point::new(x, y), size, Some(0.5 * size * t.chars().count() as f64));
        }
        page_blocks(&dev.take()).0
    }

    fn spans(b: &Block) -> Vec<(String, bool)> {
        b.s.iter().map(|s| (s.t.clone(), s.sup)).collect()
    }

    fn page_linked(glyphs: &[(&str, f64, f64, f64)], n: i64) -> Vec<Block> {
        let mut dev = TextDevice::default();
        for &(t, x, y, size) in glyphs {
            dev.push(t, Point::new(x, y), size, Some(0.5 * size * t.chars().count() as f64));
        }
        let (mut blocks, notes) = page_blocks(&dev.take());
        link_page_notes(&mut blocks, &notes, n);
        blocks
    }

    /// The notes at the foot of each column of a two-column page are linked, though the first
    /// column's notes stand in the middle of the page's text.
    #[test]
    fn notes_at_the_foot_of_each_column_are_linked() {
        let blocks = page_linked(
            &[
                ("Luther las Röm 1,17", 72.0, 100.0, 10.0),
                ("1", 167.0, 97.0, 6.0),
                ("und fand es.", 72.0, 113.0, 10.0),
                ("1", 72.0, 400.0, 5.6),
                ("Vgl. Gal 3,11.", 76.0, 402.0, 8.0),
                ("Paulus nennt Hab 2,4", 300.0, 100.0, 10.0),
                ("2", 400.0, 97.0, 6.0),
                ("als Zeugen.", 300.0, 113.0, 10.0),
                ("2", 300.0, 400.0, 5.6),
                ("So auch Hebr 10,38.", 304.0, 402.0, 8.0),
                ("7", 250.0, 460.0, 8.0),
            ],
            7,
        );
        assert_eq!(blocks.len(), 5, "{blocks:?}");
        let marks: Vec<Option<&str>> = blocks.iter().flat_map(|b| b.s.iter()).filter(|s| s.sup).map(|s| s.a.as_deref()).collect();
        assert_eq!(marks, vec![Some("page-7#p7n1"), Some("page-7#p7r1"), Some("page-7#p7n2"), Some("page-7#p7r2")], "{blocks:?}");
    }

    /// A verse number opening a line of a quotation stays in its paragraph and never becomes a
    /// note, though a note with that number stands at the foot of the page.
    #[test]
    fn a_verse_number_opening_a_line_is_no_note() {
        let blocks = page_linked(
            &[
            ("Also hat Gott die Welt geliebt,", 72.0, 100.0, 10.0),
            ("17", 72.0, 110.0, 6.0),
            ("Denn Gott hat seinen Sohn nicht gesandt.", 80.0, 113.0, 10.0),
            ("Das sagt auch Paulus", 72.0, 126.0, 10.0),
            ("17", 172.0, 123.0, 6.0),
            ("mit anderen Worten.", 72.0, 139.0, 10.0),
            ("17", 72.0, 700.0, 5.6),
            ("Vgl. Gal 3,11.", 76.0, 702.0, 8.0),
            ("3", 72.0, 760.0, 8.0),
            ],
            2,
        );
        assert_eq!(blocks.len(), 3, "{blocks:?}");
        assert!(plain(&blocks[..1]).starts_with("Also hat Gott die Welt geliebt, 17 Denn Gott"), "{blocks:?}");
        // The mark in the text links to the note at the foot, not to the verse number.
        let marks: Vec<Option<&str>> = blocks[0].s.iter().filter(|s| s.sup).map(|s| s.a.as_deref()).collect();
        assert_eq!(marks, vec![None, Some("page-2#p2n17")], "{blocks:?}");
        assert_eq!(blocks[1].ids, vec!["p2n17".to_string()]);
    }

    /// Small type at a line end (an ordinal "16ᵗʰ", small capitals) keeps the paragraph whole.
    #[test]
    fn small_type_at_a_line_end_keeps_the_paragraph() {
        let blocks = page(&[
            ("In the 16", 72.0, 100.0, 10.0),
            ("th", 118.0, 97.0, 6.0),
            ("century the LORD of", 72.0, 113.0, 10.0),
            ("HOSTS", 180.0, 113.0, 8.0),
            ("spoke.", 72.0, 126.0, 10.0),
        ]);
        assert_eq!(blocks.len(), 1, "{blocks:?}");
    }

    /// Lines join into words, ranges and compounds as they were before the line break.
    #[test]
    fn lines_join_like_the_text_before_the_break() {
        let p = paragraphs("Der Brief an die Rö-\nmer, vv. 12-\n13 und das Johannes-\nEvangelium (\nMt 22,37) mit Gnade und\nFriede.");
        assert_eq!(p, vec!["Der Brief an die Römer, vv. 12-13 und das Johannes-Evangelium (Mt 22,37) mit Gnade und Friede.".to_string()]);
    }

    /// A heading set larger than the text under it is a paragraph of its own; a note mark at the
    /// end of a line does not break the paragraph.
    #[test]
    fn a_line_in_another_size_starts_a_paragraph() {
        let blocks = page(&[
            ("Einleitung: Warum der Römerbrief?", 72.0, 100.0, 14.0),
            ("Martin Luther las Röm 1,17", 72.0, 125.0, 10.0),
            ("1", 200.0, 122.0, 6.0),
            ("und fand den Schlüssel.", 72.0, 138.0, 10.0),
            ("Hauptteil", 72.0, 160.0, 14.0),
        ]);
        let texts: Vec<String> = blocks.iter().map(|b| plain(std::slice::from_ref(b))).collect();
        assert_eq!(texts, vec!["Einleitung: Warum der Römerbrief?", "Martin Luther las Röm 1,171 und fand den Schlüssel.", "Hauptteil"], "{blocks:?}");
    }

    /// Note marks set small after a word ("Röm 1,17¹") and in front of a footnote ("² So auch …")
    /// are superscript spans, so they neither change a verse nor join a reference with the next
    /// note ("Gal 3,11. ² So auch" is no "Gal 3,11.2"); each footnote is a paragraph.
    #[test]
    fn note_marks_are_superscript() {
        let blocks = page_linked(
            &[
            ("Luther las Röm 1,17", 72.0, 100.0, 10.0),
            ("1", 167.0, 97.0, 6.0),
            ("und fand das Evangelium.", 172.0, 100.0, 10.0),
            ("1", 72.0, 700.0, 5.6),
            ("Vgl. Gal 3,11.", 76.0, 702.0, 8.0),
            ("2", 72.0, 712.0, 5.6),
            ("So auch Mk 12,29-31.", 76.0, 714.0, 8.0),
            ],
            4,
        );
        assert_eq!(blocks.len(), 3, "{blocks:?}");
        assert_eq!(spans(&blocks[0]), vec![("Luther las Röm 1,17".into(), false), ("1".into(), true), (" und fand das Evangelium.".into(), false)]);
        assert_eq!(spans(&blocks[1]), vec![("1".into(), true), (" Vgl. Gal 3,11.".into(), false)]);
        assert_eq!(spans(&blocks[2]), vec![("2".into(), true), (" So auch Mk 12,29-31.".into(), false)]);
        // The mark and the note at the foot of the page link to each other; mark 2 has no
        // mark in the text, so its note stays unlinked.
        assert_eq!(blocks[0].s[1].a.as_deref(), Some("page-4#p4n1"));
        assert!(blocks[0].ids.contains(&"p4r1".to_string()));
        assert_eq!(blocks[1].s[0].a.as_deref(), Some("page-4#p4r1"));
        assert_eq!(blocks[1].ids, vec!["p4n1".to_string()]);
        assert!(blocks[2].s[0].a.is_none() && blocks[2].ids.is_empty());
        // The auditor still drops such digits.
        let mut dev = TextDevice { drop_small_digits: true, ..TextDevice::default() };
        dev.push("Röm 1,17", Point::new(72.0, 100.0), 10.0, Some(40.0));
        dev.push("1", Point::new(113.0, 97.0), 6.0, Some(3.0));
        assert_eq!(dev.take(), "Röm 1,17");
    }
}
