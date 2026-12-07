//! PDF books: text layer of every page (hayro, pure Rust; no rendering), one section per page.
//! Glyphs come in content-stream order; line breaks and word spaces are inferred from glyph
//! positions. Scanned PDFs without a text layer are rejected as "empty"; password-protected
//! PDFs as "encrypted". The PDF outline (bookmarks) is not read: the table of contents lists the
//! pages with their first line.

use std::path::Path;

use hayro_interpret::font::Glyph;
use hayro_interpret::hayro_syntax::Pdf;
use hayro_interpret::util::TransformExt;
use hayro_interpret::{
    interpret_page, BlendMode, ClipPath, Context, Device, GlyphDrawMode, Image, InterpreterCache, InterpreterSettings, Paint, PathDrawMode, SoftMask,
};
use kurbo::{Affine, BezPath, Point, Rect};

use crate::modules::rich::{Block, Span};
use crate::modules::writer::{Meta, SectionEntry, Sink};
use crate::modules::{ModuleError, Result};

/// Most characters taken from one page (guards against pathological content streams).
const MAX_PAGE_CHARS: usize = 200_000;
const MAX_PAGES: usize = 20_000;

/// Collects the text of one page.
#[derive(Default)]
pub struct TextDevice {
    out: String,
    last: Option<(Point, f64)>,
    pub truncated: bool,
    /// Leave out digits set clearly smaller than the text before them (footnote marks such as the
    /// "75" in "Hebr. 1,5.⁷⁵"), for the reference auditor.
    pub drop_small_digits: bool,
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
        let same_line_smaller = self.last.is_some_and(|(p, prev)| size < 0.8 * prev && (at.y - p.y).abs() < 0.6 * prev);
        if self.drop_small_digits && same_line_smaller && !text.is_empty() && text.chars().all(|c| c.is_ascii_digit()) {
            return;
        }
        if let Some((prev, prev_size)) = self.last {
            let dy = (at.y - prev.y).abs();
            if dy > 0.6 * size.max(prev_size) {
                // New line; a larger vertical gap starts a paragraph.
                let gap = if dy > 1.9 * size.max(prev_size) { "\n\n" } else { "\n" };
                if !self.out.ends_with('\n') {
                    self.out.push_str(gap);
                }
            } else if self.drop_small_digits && (at.x - prev.x > 3.0 * size || at.x < prev.x - size) {
                // A jump to another column on the same baseline (margin note numbers): an
                // invisible separator keeps the auditor from reading it as part of a reference.
                self.out.push_str(" \u{2063} ");
            } else if at.x - prev.x > 0.15 * size && !self.out.ends_with([' ', '\n']) && !text.starts_with(' ') {
                self.out.push(' ');
            }
        }
        self.out.push_str(text);
        let advance = advance.filter(|a| a.is_finite() && *a >= 0.0).unwrap_or(0.5 * size * text.chars().count() as f64);
        self.last = Some((Point::new(at.x + advance, at.y), size));
    }

    pub fn take(&mut self) -> String {
        self.last = None;
        std::mem::take(&mut self.out)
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
fn pdf_string(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let units: Vec<u16> = bytes[2..].chunks_exact(2).map(|p| u16::from_be_bytes([p[0], p[1]])).collect();
        String::from_utf16_lossy(&units)
    } else if let Ok(s) = std::str::from_utf8(bytes) {
        s.to_string()
    } else {
        bytes.iter().map(|&b| b as char).collect()
    }
}

fn load(path: &Path) -> Result<Pdf> {
    let data = std::fs::read(path)?;
    Pdf::new(data).map_err(|e| match e {
        hayro_interpret::hayro_syntax::LoadPdfError::Decryption(_) => ModuleError::new("encrypted", "PDF is password-protected"),
        _ => ModuleError::new("corrupt", "PDF cannot be read"),
    })
}

pub fn probe(path: &Path) -> Result<Meta> {
    let pdf = load(path)?;
    let m = pdf.metadata();
    let s = |v: &Option<Vec<u8>>| v.as_deref().map(pdf_string).unwrap_or_default();
    Ok(Meta { title: s(&m.title), author: s(&m.author), description: s(&m.subject), ..Meta::default() })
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
                if joined.ends_with('-') && l.chars().next().is_some_and(char::is_lowercase) {
                    joined.pop();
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

fn page_blocks(text: &str) -> Vec<Block> {
    paragraphs(text).into_iter().map(|t| Block { k: "p".into(), s: vec![Span { t, ..Span::default() }], ids: vec![] }).collect()
}

/// Text layer of one page (`None` when the page cannot be interpreted).
fn page_text<'a>(page: &hayro_interpret::hayro_syntax::page::Page<'a>, cache: &InterpreterCache<'a>, drop_small_digits: bool) -> Option<(String, bool)> {
    let mut dev = TextDevice { drop_small_digits, ..TextDevice::default() };
    let transform = page.initial_transform(true).to_kurbo();
    let (w, h) = page.render_dimensions();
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
    let pdf = load(path)?;
    let pages = pdf.pages();
    if pages.len() > MAX_PAGES {
        return Err(ModuleError::new("limit", "PDF with too many pages"));
    }
    let cache = InterpreterCache::new();
    let out: Vec<String> = pages.iter().map(|p| page_text(p, &cache, true).map(|(t, _)| t).unwrap_or_default()).collect();
    if out.iter().all(|t| t.trim().is_empty()) {
        return Err(ModuleError::new("empty", "PDF without a text layer (scanned pages need OCR first)"));
    }
    Ok(out)
}

pub fn read(path: &Path, sink: &mut dyn Sink) -> Result<()> {
    let pdf = load(path)?;
    let pages = pdf.pages();
    if pages.len() > MAX_PAGES {
        return Err(ModuleError::new("limit", "PDF with too many pages"));
    }
    let cache = InterpreterCache::new();
    let total = pages.len() as u64;
    let mut with_text = 0;
    for (i, page) in pages.iter().enumerate() {
        let Some((text, truncated)) = page_text(page, &cache, false) else {
            sink.skip(1);
            continue;
        };
        if truncated {
            sink.truncated();
        }
        let body = page_blocks(&text);
        let n = i as i64 + 1;
        if body.is_empty() {
            continue;
        }
        with_text += 1;
        let first: String = body[0].s[0].t.chars().take(80).collect();
        let id = sink.section(SectionEntry { level: 1, title: first.clone(), anchor: Some(format!("page-{n}")), page: Some(n), body })?;
        sink.toc(1, &format!("{n} · {first}"), id, None);
        sink.progress(n as u64, total);
    }
    if with_text == 0 {
        return Err(ModuleError::new("empty", "PDF without a text layer (scanned pages need OCR first)"));
    }
    Ok(())
}
