//! Own book of the book builder (V030-PLAN F17): headings, own text, Bible blocks in one or more
//! editions (one after the other or side by side), work quotes and page breaks, set as a book with
//! optional cover page and table of contents (template `book.typ`), or written as Markdown.
//!
//! The blocks hold references only. Bible texts and work quotes are fetched here and pass the
//! export guard exactly like every other template ([`super::Gate`]): protected text that is not
//! granted stays a reference. For a copy that leaves the guard's reach for good (a personal book
//! in the library) `free_only` leaves every protected text out as a reference.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt::Write as _;

use serde::Deserialize;
use serde_json::{json, Value};

use super::{anchor_quote, clip, fetch_range, quote_json, split, verses_json, version_meta, Ctx, PdfData, Quote, Verse, MAX_NOTE_CHARS};
use crate::commands::bible::is_protected;
use crate::content::Result;
use crate::guard::{self, ReadKind};
use crate::pdf::Mode;
use crate::user::bookbuilder::{BlockData, Layout, MAX_BLOCKS, MAX_PARALLEL, MAX_PASSAGES, MAX_VERSIONS};

/// Verse rows (all editions together) of one book; protected text is bounded by the guard anyway.
const MAX_BOOK_VERSE_ROWS: usize = 6000;

/// The book part of a [`PdfData`] request.
#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct BookData {
    pub author: String,
    /// `a4` | `a5` | `6x9` | `5x8`.
    pub page_size: String,
    /// `sans` | `atkinson` | `serif`.
    pub font: String,
    pub cover: bool,
    pub blocks: Vec<BlockData>,
    /// Leave every protected text (Racovian NT, work quotes) out as a reference.
    #[serde(skip)]
    pub free_only: bool,
}

/// Page width and height, margin (mm) and body size (pt) of a page size.
pub fn page_metrics(size: &str) -> (f64, f64, f64, f64) {
    match size {
        "a4" => (210.0, 297.0, 25.0, 11.0),
        "6x9" => (152.4, 228.6, 18.0, 10.5),
        "5x8" => (127.0, 203.2, 15.0, 9.5),
        _ => (148.0, 210.0, 17.0, 10.0),
    }
}

// ------------------------------------------------------------------ own text

/// Runs `{t, b, i}` of one line: `**bold**`, `*italic*`, `\*` for a literal star. A marker
/// without its closing partner stays literal text.
pub fn inline_runs(line: &str) -> Vec<Value> {
    let chars: Vec<char> = line.chars().collect();
    let closes = |from: usize, double: bool| -> bool {
        let mut j = from;
        while j < chars.len() {
            if chars[j] == '\\' {
                j += 2;
                continue;
            }
            if chars[j] == '*' {
                let is_double = chars.get(j + 1) == Some(&'*');
                if is_double == double {
                    return true;
                }
                j += if is_double { 2 } else { 1 };
                continue;
            }
            j += 1;
        }
        false
    };
    let (mut bold, mut italic) = (false, false);
    let mut runs = Vec::new();
    let mut buf = String::new();
    let flush = |buf: &mut String, runs: &mut Vec<Value>, b: bool, i: bool| {
        if !buf.is_empty() {
            runs.push(json!({ "t": std::mem::take(buf), "b": b, "i": i }));
        }
    };
    let mut k = 0;
    while k < chars.len() {
        let c = chars[k];
        if c == '\\' && chars.get(k + 1).is_some_and(|n| *n == '*' || *n == '\\') {
            buf.push(chars[k + 1]);
            k += 2;
            continue;
        }
        if c == '*' {
            let double = chars.get(k + 1) == Some(&'*');
            let step = if double { 2 } else { 1 };
            let open = if double { bold } else { italic };
            if open || closes(k + step, double) {
                flush(&mut buf, &mut runs, bold, italic);
                if double {
                    bold = !bold;
                } else {
                    italic = !italic;
                }
                k += step;
                continue;
            }
        }
        buf.push(c);
        k += 1;
    }
    flush(&mut buf, &mut runs, bold, italic);
    runs
}

fn list_item(line: &str) -> Option<(&'static str, Option<String>, &str)> {
    let t = line.trim_start();
    for p in ["- ", "* ", "• ", "– "] {
        if let Some(rest) = t.strip_prefix(p) {
            return Some(("bullet", None, rest));
        }
    }
    let digits: String = t.chars().take_while(char::is_ascii_digit).collect();
    if !digits.is_empty() && digits.len() <= 3 {
        let rest = &t[digits.len()..];
        if let Some(rest) = rest.strip_prefix(". ").or_else(|| rest.strip_prefix(") ")) {
            return Some(("ordered", Some(format!("{digits}.")), rest));
        }
    }
    None
}

/// Paragraphs of own text: `{kind: p|bullet|ordered, n?, lines: [[runs]]}`. A blank line ends a
/// paragraph; single newlines break lines; list items are paragraphs of their own.
pub fn rich_paras(text: &str) -> Vec<Value> {
    let text = clip(text.trim_end(), MAX_NOTE_CHARS);
    let mut out = Vec::new();
    let mut lines: Vec<Value> = Vec::new();
    let end = |lines: &mut Vec<Value>, out: &mut Vec<Value>| {
        if !lines.is_empty() {
            out.push(json!({ "kind": "p", "lines": std::mem::take(lines) }));
        }
    };
    for line in text.lines() {
        if line.trim().is_empty() {
            end(&mut lines, &mut out);
            continue;
        }
        match list_item(line) {
            Some((kind, n, rest)) => {
                end(&mut lines, &mut out);
                out.push(json!({ "kind": kind, "n": n, "lines": [inline_runs(rest.trim())] }));
            }
            None => lines.push(Value::Array(inline_runs(line.trim_end()))),
        }
    }
    end(&mut lines, &mut out);
    out
}

// ------------------------------------------------------------------ builder

/// What became of one edition of one passage before the guard decides.
enum Fetched {
    Rows(Vec<Verse>),
    /// The edition is not installed.
    Missing,
    /// Protected and left out on purpose (free-only copy).
    Protected,
    /// The document's verse budget was used up: shortened.
    Cut,
}

enum Pending {
    Plain,
    /// Per passage: per edition what was fetched.
    Bible(Vec<Vec<(String, Fetched)>>),
    /// The quote as fetched; `with_text` false: only its title and section are used (free-only).
    Quote(Option<Quote>, bool),
}

/// Budgets of the on-screen preview: about the first dozen pages, never more protected text than
/// a reader sees in a few chapters. The PDF itself is bounded by the export guard.
const PREVIEW_VERSE_ROWS: usize = 400;
const PREVIEW_PROTECTED_CHAPTERS: usize = 3;
const PREVIEW_QUOTES: usize = 4;
/// Protected verse rows fetched for one book at most (the guard grants far fewer).
const MAX_PROTECTED_ROWS: usize = 3000;

/// Title and language of an edition, read once per book (`None`: not installed).
fn meta_of(cx: &Ctx, cache: &mut HashMap<String, Option<(String, String)>>, code: &str) -> Option<(String, String)> {
    cache.entry(code.to_string()).or_insert_with(|| version_meta(cx.store, code).ok().map(|m| (m.title, m.lang))).clone()
}

/// The body of a book (template `book`). In the preview only what the first pages need is fetched
/// and the read throttle is charged once per protected unit (`guard::check_read_seen`), so editing
/// a book never pauses reading.
pub(super) fn book(cx: &mut Ctx, data: &PdfData, mode: Mode) -> Result<Value> {
    let empty = BookData::default();
    let bk = data.book.as_ref().unwrap_or(&empty);
    let preview = mode == Mode::Preview;
    let mut budget = if preview { PREVIEW_VERSE_ROWS } else { MAX_BOOK_VERSE_ROWS };
    let mut protected_budget = MAX_PROTECTED_ROWS;
    let mut chapters_shown: HashSet<String> = HashSet::new();
    let mut excerpts_shown: Vec<String> = Vec::new();
    let mut preview_cut = false;
    let mut missing: Vec<String> = Vec::new();
    let mut metas = HashMap::new();
    let mut blocks: Vec<&BlockData> = Vec::new();
    let mut pending = Vec::new();
    for b in bk.blocks.iter().take(MAX_BLOCKS as usize) {
        if preview_cut {
            break;
        }
        let p = match b {
            BlockData::Bible { passages, versions, layout, .. } => {
                let max = if *layout == Layout::Parallel { MAX_PARALLEL } else { MAX_VERSIONS };
                let mut codes: Vec<&String> = Vec::new();
                for v in versions {
                    if !codes.contains(&v) && codes.len() < max {
                        codes.push(v);
                    }
                }
                let mut per_passage = Vec::new();
                for p in passages.iter().take(MAX_PASSAGES) {
                    let mut per_version = Vec::new();
                    for code in &codes {
                        let code = code.to_string();
                        let protected = is_protected(&code);
                        if bk.free_only && protected {
                            per_version.push((code, Fetched::Protected));
                            continue;
                        }
                        if meta_of(cx, &mut metas, &code).is_none() {
                            if !missing.contains(&code) {
                                missing.push(code.clone());
                            }
                            per_version.push((code, Fetched::Missing));
                            continue;
                        }
                        // Protected rows are bounded by the guard and do not use up the free budget.
                        let left = if protected && !preview { protected_budget } else { budget };
                        if left == 0 {
                            if preview {
                                preview_cut = true;
                            } else {
                                cx.limited = true;
                            }
                            per_version.push((code, Fetched::Cut));
                            continue;
                        }
                        let mut rows = match fetch_range(cx.store, &code, p.from, p.to, left + 1) {
                            Ok(rows) => rows,
                            Err(_) => {
                                per_version.push((code, Fetched::Missing));
                                continue;
                            }
                        };
                        if rows.len() > left {
                            rows.truncate(left);
                            if preview {
                                preview_cut = true;
                            } else {
                                cx.limited = true;
                            }
                        }
                        if preview && protected {
                            // A few chapters at most; the rest of the book is only in the PDF.
                            let keep = rows
                                .iter()
                                .take_while(|v| {
                                    let key = format!("{code}:{}", v.canon_id / 1000);
                                    chapters_shown.contains(&key) || {
                                        let fits = chapters_shown.len() < PREVIEW_PROTECTED_CHAPTERS;
                                        if fits {
                                            chapters_shown.insert(key);
                                        }
                                        fits
                                    }
                                })
                                .count();
                            if keep < rows.len() {
                                rows.truncate(keep);
                                preview_cut = true;
                            }
                        }
                        if protected && !preview {
                            protected_budget -= rows.len();
                        } else {
                            budget -= rows.len();
                        }
                        cx.gate.bible(&code, &rows);
                        cx.use_version(&code);
                        per_version.push((code, Fetched::Rows(rows)));
                    }
                    per_passage.push(per_version);
                }
                Pending::Bible(per_passage)
            }
            BlockData::Quote { anchor, .. } => {
                let q = anchor_quote(cx, anchor)?;
                let with_text = !bk.free_only && !(preview && excerpts_shown.len() >= PREVIEW_QUOTES);
                if !with_text && !bk.free_only {
                    preview_cut = true;
                    break;
                }
                if let (Some(q), true) = (&q, with_text) {
                    cx.gate.work(q.work_id, q.block_id, q.range);
                    excerpts_shown.push(format!("{}:{}:{}-{}", q.work_id, q.block_id, q.range.0, q.range.1));
                }
                Pending::Quote(q, with_text)
            }
            _ => Pending::Plain,
        };
        blocks.push(b);
        pending.push(p);
    }
    if preview {
        // Charged once per chapter and excerpt and hour, however often the preview is rendered.
        let chapters: Vec<String> = chapters_shown.into_iter().collect();
        guard::check_read_seen(ReadKind::RntChapter, &chapters)?;
        guard::check_read_seen(ReadKind::Excerpt, &excerpts_shown)?;
        cx.gate.precharged = true;
    }
    cx.gate.decide(mode)?;

    let mut out = Vec::with_capacity(blocks.len());
    let mut has_headings = false;
    let mut refs_only = false;
    for (b, p) in blocks.into_iter().zip(pending) {
        let v = match (b, p) {
            (BlockData::Heading { text, level }, _) => {
                if text.trim().is_empty() {
                    continue;
                }
                has_headings = true;
                json!({ "kind": "heading", "level": (*level).clamp(1, 2), "text": clip(text.trim(), 300) })
            }
            (BlockData::Text { text }, _) => json!({ "kind": "text", "paras": rich_paras(text) }),
            (BlockData::PageBreak, _) => json!({ "kind": "pageBreak" }),
            (BlockData::Bible { passages, layout, verse_numbers, .. }, Pending::Bible(fetched)) => {
                let mut groups = Vec::new();
                for (p, per_version) in passages.iter().zip(fetched) {
                    let label = cx.books.label(p.from, p.to, true);
                    let mut columns = Vec::new();
                    for (code, fetched) in per_version {
                        let (title, lang) = meta_of(cx, &mut metas, &code).unwrap_or_else(|| (code.clone(), String::new()));
                        let lang = typst_lang(&lang, cx.lang.code());
                        let (rows, not_set) = match fetched {
                            Fetched::Rows(r) => {
                                let asked = r.len();
                                let kept = cx.gate.filter(&code, r);
                                // Nothing granted of what was asked: the passage stays a reference.
                                if asked > 0 && kept.is_empty() {
                                    refs_only = true;
                                    (None, Some("bookProtectedRef"))
                                } else {
                                    (Some(kept), None)
                                }
                            }
                            Fetched::Missing => (None, Some("bookMissing")),
                            Fetched::Protected => {
                                refs_only = true;
                                (None, Some("bookProtectedRef"))
                            }
                            Fetched::Cut => (None, Some("bookCut")),
                        };
                        columns.push((code, title, lang, rows, not_set));
                    }
                    groups.push(match layout {
                        Layout::Sequential => json!({
                            "label": label,
                            "texts": columns.iter().map(|(code, title, lang, rows, not_set)| json!({
                                "code": code, "title": title, "lang": lang, "notSet": not_set,
                                "verses": rows.as_ref().map(|r| verses_json(cx, r)),
                            })).collect::<Vec<_>>(),
                        }),
                        Layout::Parallel => parallel_group(cx, label, &columns),
                    });
                }
                let layout = if *layout == Layout::Parallel { "parallel" } else { "sequential" };
                json!({ "kind": "bible", "layout": layout, "numbers": verse_numbers, "groups": groups })
            }
            (BlockData::Quote { note, .. }, Pending::Quote(q, with_text)) => {
                let quote = q
                    .as_ref()
                    .filter(|_| with_text)
                    .and_then(|q| cx.gate.work_range(q.work_id, q.block_id, q.range).map(|r| quote_json(q, r)));
                cx.works_used |= quote.is_some();
                refs_only |= quote.is_none();
                // Without text the reference still names the work and the section.
                let label = q.map(|q| match &q.section {
                    Some(s) => format!("{} – {s}", q.work),
                    None => q.work.clone(),
                });
                json!({ "kind": "quote", "quote": quote, "label": label, "note": rich_paras(note) })
            }
            _ => continue,
        };
        out.push(v);
    }
    let (w, h, _, _) = page_metrics(&bk.page_size);
    let font = match bk.font.as_str() {
        "sans" | "serif" => bk.font.as_str(),
        _ => "atkinson",
    };
    Ok(json!({
        "page": { "width": w, "height": h },
        "font": font,
        "author": clip(bk.author.trim(), 200),
        "cover": bk.cover,
        "hasHeadings": has_headings,
        "refsOnly": refs_only,
        "freeOnly": bk.free_only,
        "previewCut": preview_cut,
        "missing": missing,
        "blocks": out,
    }))
}

/// An edition's language as Typst accepts it (ISO 639 letters; imported modules may carry other
/// tags), else the document language.
fn typst_lang(lang: &str, fallback: &str) -> String {
    let base = lang.split(['-', '_']).next().unwrap_or_default().to_ascii_lowercase();
    if (2..=3).contains(&base.len()) && base.chars().all(|c| c.is_ascii_lowercase()) {
        base
    } else {
        fallback.to_string()
    }
}

/// Code, title, language, granted verses (`None`: not set) and the label key saying why not.
type Column = (String, String, String, Option<Vec<Verse>>, Option<&'static str>);

/// Editions side by side: one row per canon verse so that differently numbered editions line up.
fn parallel_group(cx: &Ctx, label: String, columns: &[Column]) -> Value {
    let n = columns.len();
    let mut rows: BTreeMap<i64, Vec<Option<String>>> = BTreeMap::new();
    let mut labels: BTreeMap<i64, String> = BTreeMap::new();
    for (col, (_, _, _, verses, _)) in columns.iter().enumerate() {
        for v in verses.iter().flatten() {
            labels.entry(v.canon_id).or_insert_with(|| cx.verse_label(v));
            let cell = &mut rows.entry(v.canon_id).or_insert_with(|| vec![None; n])[col];
            *cell = Some(match cell.take() {
                Some(prev) => format!("{prev} {}", v.text),
                None => v.text.clone(),
            });
        }
    }
    let rows: Vec<Value> = rows
        .into_iter()
        .map(|(id, cells)| {
            let label = labels.remove(&id).unwrap_or_else(|| {
                let (_, c, v) = split(id);
                format!("{c}{}{v}", cx.lang.cv_sep())
            });
            json!({ "label": label, "cells": cells })
        })
        .collect();
    let versions: Vec<Value> = columns
        .iter()
        .map(|(code, title, lang, verses, not_set)| json!({ "code": code, "title": title, "lang": lang, "set": verses.is_some(), "notSet": not_set }))
        .collect();
    json!({ "label": label, "versions": versions, "rows": rows })
}

// ------------------------------------------------------------------ Markdown

fn md_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        if matches!(c, '*' | '_' | '`' | '\\' | '[' | ']' | '<' | '>' | '#' | '|') {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

fn md_runs(runs: &Value) -> String {
    let mut out = String::new();
    for r in runs.as_array().into_iter().flatten() {
        let t = md_escape(r["t"].as_str().unwrap_or_default());
        let (b, i) = (r["b"].as_bool() == Some(true), r["i"].as_bool() == Some(true));
        // Markers hug the text; surrounding spaces stay outside.
        let core = t.trim();
        if core.is_empty() || (!b && !i) {
            out.push_str(&t);
            continue;
        }
        let lead = &t[..t.len() - t.trim_start().len()];
        let trail = &t[t.trim_end().len()..];
        let m = match (b, i) {
            (true, true) => "***",
            (true, false) => "**",
            _ => "*",
        };
        let _ = write!(out, "{lead}{m}{core}{m}{trail}");
    }
    out
}

fn md_paras(out: &mut String, paras: &Value) {
    for p in paras.as_array().into_iter().flatten() {
        let lines: Vec<String> = p["lines"].as_array().into_iter().flatten().map(md_runs).collect();
        match p["kind"].as_str() {
            Some("bullet") => {
                let _ = writeln!(out, "- {}", lines.join(" "));
            }
            Some("ordered") => {
                let _ = writeln!(out, "{} {}", p["n"].as_str().unwrap_or("1."), lines.join(" "));
            }
            _ => {
                // Two trailing spaces: a line break inside the paragraph.
                let _ = writeln!(out, "\n{}\n", lines.join("  \n"));
            }
        }
    }
    out.push('\n');
}

fn md_verses(out: &mut String, verses: &Value, numbers: bool) {
    let mut parts = Vec::new();
    for v in verses.as_array().into_iter().flatten() {
        let text = md_escape(v["text"].as_str().unwrap_or_default());
        parts.push(if numbers { format!("**{}** {text}", v["label"].as_str().unwrap_or_default()) } else { text });
    }
    let _ = writeln!(out, "{}\n", parts.join(" "));
}

/// Like [`markdown`], but side-by-side passages are written one edition after the other. A
/// Markdown table would reach the personal-books import as raw `| |` text there.
pub fn markdown_sequential(doc: &Value) -> String {
    let mut doc = doc.clone();
    if let Some(blocks) = doc["body"]["blocks"].as_array_mut() {
        for blk in blocks.iter_mut().filter(|b| b["kind"].as_str() == Some("bible")) {
            for g in blk["groups"].as_array_mut().into_iter().flatten() {
                if g.get("texts").is_some() {
                    continue;
                }
                let versions = g["versions"].as_array().cloned().unwrap_or_default();
                let rows = g["rows"].as_array().cloned().unwrap_or_default();
                let texts: Vec<Value> = versions
                    .iter()
                    .enumerate()
                    .map(|(i, v)| {
                        let verses = if v["set"] == json!(false) {
                            Value::Null
                        } else {
                            let list: Vec<Value> = rows
                                .iter()
                                .filter_map(|r| r["cells"][i].as_str().map(|text| json!({ "label": r["label"], "text": text })))
                                .collect();
                            Value::Array(list)
                        };
                        json!({ "code": v["code"], "notSet": v["notSet"], "verses": verses })
                    })
                    .collect();
                *g = json!({ "label": g["label"], "texts": texts });
            }
        }
    }
    markdown(&doc)
}

/// The typeset data document of a book as Markdown (same texts as the PDF, same guard grant).
pub fn markdown(doc: &Value) -> String {
    let l = &doc["labels"];
    let b = &doc["body"];
    let label = |k: &str| l[k].as_str().unwrap_or_default().to_string();
    let mut out = String::new();
    let _ = writeln!(out, "# {}\n", md_escape(doc["title"].as_str().unwrap_or_default()));
    if let Some(s) = doc["subtitle"].as_str() {
        let _ = writeln!(out, "*{}*\n", md_escape(s));
    }
    if let Some(a) = b["author"].as_str().filter(|a| !a.is_empty()) {
        let _ = writeln!(out, "{}\n", md_escape(a));
    }
    if doc["truncated"] == json!(true) {
        let _ = writeln!(out, "> {}\n", label("truncated"));
    }
    if doc["limited"] == json!(true) {
        let _ = writeln!(out, "> {}\n", label("limited"));
    }
    if b["freeOnly"] == json!(true) && b["refsOnly"] == json!(true) {
        let _ = writeln!(out, "> {}\n", label("bookFreeOnly"));
    }
    let numbers_of = |blk: &Value| blk["numbers"].as_bool() != Some(false);
    for blk in b["blocks"].as_array().into_iter().flatten() {
        match blk["kind"].as_str() {
            Some("heading") => {
                let hashes = if blk["level"].as_u64() == Some(2) { "###" } else { "##" };
                let _ = writeln!(out, "{hashes} {}\n", md_escape(blk["text"].as_str().unwrap_or_default()));
            }
            Some("text") => md_paras(&mut out, &blk["paras"]),
            Some("pageBreak") => out.push_str("---\n\n"),
            Some("bible") => {
                let numbers = numbers_of(blk);
                for g in blk["groups"].as_array().into_iter().flatten() {
                    let ref_label = md_escape(g["label"].as_str().unwrap_or_default());
                    if let Some(texts) = g["texts"].as_array() {
                        for t in texts {
                            let _ = writeln!(out, "**{ref_label}** ({})\n", md_escape(t["code"].as_str().unwrap_or_default()));
                            if t["verses"].is_null() {
                                let key = t["notSet"].as_str().unwrap_or("bookProtectedRef");
                                let _ = writeln!(out, "*{}*\n", label(key));
                            } else {
                                md_verses(&mut out, &t["verses"], numbers);
                            }
                        }
                    } else {
                        let versions: Vec<&Value> = g["versions"].as_array().into_iter().flatten().collect();
                        let _ = writeln!(out, "**{ref_label}**\n");
                        let head: Vec<String> = versions.iter().map(|v| md_escape(v["code"].as_str().unwrap_or_default())).collect();
                        let _ = writeln!(out, "|   | {} |", head.join(" | "));
                        let _ = writeln!(out, "|---|{}", "---|".repeat(head.len()));
                        for r in g["rows"].as_array().into_iter().flatten() {
                            let cells: Vec<String> =
                                r["cells"].as_array().into_iter().flatten().map(|c| c.as_str().map(md_escape).unwrap_or_else(|| "—".into())).collect();
                            let num = if numbers { r["label"].as_str().unwrap_or_default() } else { "" };
                            let _ = writeln!(out, "| {num} | {} |", cells.join(" | "));
                        }
                        out.push('\n');
                        for v in versions.iter().filter(|v| v["set"] == json!(false)) {
                            let key = v["notSet"].as_str().unwrap_or("bookProtectedRef");
                            let _ = writeln!(out, "*{}: {}*\n", md_escape(v["code"].as_str().unwrap_or_default()), label(key));
                        }
                    }
                }
            }
            Some("quote") => {
                match blk["quote"].as_object() {
                    Some(q) => {
                        let _ = writeln!(out, "> {}\n>", md_escape(q["text"].as_str().unwrap_or_default()));
                        let section = q.get("section").and_then(Value::as_str).map(|s| format!(", {}", md_escape(s))).unwrap_or_default();
                        let _ = writeln!(out, "> — {}{section}\n", md_escape(q["source"].as_str().unwrap_or_default()));
                    }
                    None => {
                        let what = blk["label"].as_str().map(md_escape).unwrap_or_default();
                        let _ = writeln!(out, "*{what} — {}*\n", label("bookProtectedRef"));
                    }
                }
                md_paras(&mut out, &blk["note"]);
            }
            _ => {}
        }
    }
    let s = &doc["sources"];
    let versions = s["versions"].as_array().cloned().unwrap_or_default();
    if !versions.is_empty() || s["works"] == json!(true) {
        let _ = writeln!(out, "---\n\n## {}\n", label("sources"));
        for v in versions {
            let _ = writeln!(out, "- **{}**: {}", md_escape(v["title"].as_str().unwrap_or_default()), md_escape(v["text"].as_str().unwrap_or_default()));
        }
        if s["works"] == json!(true) {
            let _ = writeln!(out, "- {}", label("contentRights"));
        }
    }
    // One blank line between blocks at most.
    let mut squeezed = String::with_capacity(out.len());
    let mut blank = 0;
    for line in out.lines() {
        blank = if line.trim().is_empty() { blank + 1 } else { 0 };
        if blank <= 1 {
            squeezed.push_str(line);
            squeezed.push('\n');
        }
    }
    squeezed.trim().to_string() + "\n"
}

#[cfg(test)]
mod tests {
    use super::*;

    fn texts(runs: &[Value]) -> Vec<(String, bool, bool)> {
        runs.iter().map(|r| (r["t"].as_str().unwrap().to_string(), r["b"].as_bool().unwrap(), r["i"].as_bool().unwrap())).collect()
    }

    #[test]
    fn inline_markup() {
        let r = inline_runs("Gott ist **einer** und *nicht* drei");
        assert_eq!(
            texts(&r),
            [
                ("Gott ist ".into(), false, false),
                ("einer".into(), true, false),
                (" und ".into(), false, false),
                ("nicht".into(), false, true),
                (" drei".into(), false, false)
            ]
        );
        // Unclosed or escaped markers stay text; Typst syntax is just text.
        assert_eq!(texts(&inline_runs("2 * 3 = 6")), [("2 * 3 = 6".into(), false, false)]);
        assert_eq!(texts(&inline_runs(r"\*nicht\* kursiv")), [("*nicht* kursiv".into(), false, false)]);
        assert_eq!(texts(&inline_runs("#panic(\"x\")")), [("#panic(\"x\")".into(), false, false)]);
        assert_eq!(texts(&inline_runs("***beides***")), [("beides".into(), true, true)]);
    }

    #[test]
    fn paragraphs_and_lists() {
        let p = rich_paras("Erste Zeile\nzweite Zeile\n\n- Punkt A\n- Punkt B\n2. Schritt\n\nSchluss");
        let kinds: Vec<&str> = p.iter().map(|x| x["kind"].as_str().unwrap()).collect();
        assert_eq!(kinds, ["p", "bullet", "bullet", "ordered", "p"]);
        assert_eq!(p[0]["lines"].as_array().unwrap().len(), 2);
        assert_eq!(p[3]["n"], json!("2."));
    }

    #[test]
    fn library_markdown_has_no_tables() {
        let doc = json!({
            "title": "B", "labels": { "bookProtectedRef": "Nur Verweis" }, "sources": {},
            "body": { "blocks": [{ "kind": "bible", "layout": "parallel", "numbers": true, "groups": [
                { "label": "Psalm 23", "versions": [{ "code": "KJV", "set": true }, { "code": "RNT1630", "set": false, "notSet": "bookProtectedRef" }],
                  "rows": [{ "label": "23,1", "cells": ["The LORD is my shepherd", null] }, { "label": "23,2", "cells": ["He maketh me", null] }] }] }] }
        });
        let table = markdown(&doc);
        assert!(table.contains("|---|"), "{table}");
        let md = markdown_sequential(&doc);
        assert!(!md.contains('|'), "{md}");
        assert!(md.contains("**Psalm 23** (KJV)") && md.contains("**23,1** The LORD is my shepherd **23,2** He maketh me"), "{md}");
        assert!(md.contains("**Psalm 23** (RNT1630)") && md.contains("*Nur Verweis*"), "{md}");
    }

    #[test]
    fn markdown_of_a_built_document() {
        let doc = json!({
            "title": "Mein Buch", "subtitle": "Ein Versuch", "truncated": false, "limited": false,
            "labels": { "sources": "Quellen", "bookProtectedRef": "Nur Verweis", "bookMissing": "fehlt", "contentRights": "Rechte" },
            "sources": { "versions": [{ "title": "Luther 1912 (LUT1912)", "text": "gemeinfrei" }], "works": false },
            "body": { "author": "Ich", "blocks": [
                { "kind": "heading", "level": 1, "text": "Anfang" },
                { "kind": "text", "paras": rich_paras("Das ist **fett**.\n\n- eins") },
                { "kind": "bible", "layout": "sequential", "numbers": true, "groups": [
                    { "label": "Johannes 1,1", "texts": [{ "code": "LUT1912", "notSet": null, "verses": [{ "label": "1,1", "text": "Im Anfang war das Wort" }] },
                                                          { "code": "RNT1630", "notSet": "bookProtectedRef", "verses": null }] }] },
                { "kind": "bible", "layout": "parallel", "numbers": false, "groups": [
                    { "label": "Psalm 23", "versions": [{ "code": "LUT1912" }, { "code": "PLBG" }], "rows": [{ "label": "23,1", "cells": ["Der HERR", null] }] }] },
                { "kind": "pageBreak" },
                { "kind": "quote", "quote": null, "label": "Werk", "note": rich_paras("Mein Kommentar") }
            ] }
        });
        let md = markdown(&doc);
        assert!(md.starts_with("# Mein Buch\n\n*Ein Versuch*\n\nIch\n"), "{md}");
        assert!(md.contains("## Anfang") && md.contains("Das ist **fett**.") && md.contains("- eins"), "{md}");
        assert!(md.contains("**1,1** Im Anfang war das Wort"), "{md}");
        assert!(md.contains("*Nur Verweis*"), "{md}");
        assert!(md.contains("| Der HERR | — |"), "{md}");
        assert!(md.contains("*Werk — Nur Verweis*") && md.contains("Mein Kommentar"), "{md}");
        assert!(md.contains("## Quellen") && md.contains("**Luther 1912 (LUT1912)**: gemeinfrei"), "{md}");
        assert!(!md.contains("\n\n\n"));
    }
}

/// Acceptance of F17 on the real content package (skipped without it): a mixed German, Polish and
/// Greek book with headings, own text, John 1:1–5 in Luther 1912 and Biblia Gdańska side by side,
/// Psalm 23 as a whole chapter and an own comment becomes a PDF with a table of contents; protected
/// text stays within the guard's limits; the library copy leaves it out.
#[cfg(all(test, has_material))]
mod with_content {
    use super::*;
    use crate::commands::bookbuilder::{book_markdown, book_pdf, request};
    use crate::content::{ContentStore, Db};
    use crate::pdf::tests::{assert_fonts_embedded, document_text};
    use crate::pdf::{typeset, Template};
    use crate::user::bookbuilder::{self as model, Passage, ProjectInput};
    use crate::user::open_memory;
    use crate::user::Anchor;
    use rusqlite::OptionalExtension;

    fn store() -> Option<std::sync::Arc<ContentStore>> {
        let dir = crate::content::locate_content_dir(None)?;
        let store = std::sync::Arc::new(ContentStore::open(&dir).expect("open package"));
        crate::guard::attach_content(store.clone());
        Some(store)
    }

    fn squeeze(s: &str) -> String {
        s.chars().filter(|c| !c.is_whitespace() && *c != '\u{AD}').collect()
    }

    fn bible(from: i64, to: i64, versions: &[&str], layout: Layout) -> BlockData {
        BlockData::Bible { passages: vec![Passage { from, to }], versions: versions.iter().map(|v| v.to_string()).collect(), layout, verse_numbers: true }
    }

    /// A finished work block of the library as an anchor.
    fn work_anchor(store: &ContentStore) -> Anchor {
        store
            .with(Db::Library, |c| {
                Ok(c.query_row(
                    "SELECT w.slug, w.lang, b.id FROM block b JOIN section s ON s.id = b.section_id JOIN work w ON w.id = s.work_id
                      WHERE w.lang = 'de' AND w.status = 'fertig' AND b.type = 'p' AND length(json_extract(b.json, '$.text')) > 300
                      ORDER BY b.id LIMIT 1",
                    [],
                    |r| Ok(Anchor::Work { work_slug: r.get(0)?, lang: r.get(1)?, block_id: r.get(2)?, char_start: 0, char_end: 600 }),
                )?)
            })
            .unwrap()
    }

    /// The first Greek NT edition of the package (the optional editions file may be missing).
    fn greek(store: &ContentStore) -> Option<&'static str> {
        ["NES1904", "TISCH8", "WH1881", "RP2018"].into_iter().find(|code| {
            store
                .with(crate::commands::bible::locate_version(code), |c| {
                    Ok(c.query_row("SELECT 1 FROM version WHERE code = ?1", [code], |_| Ok(())).optional()?.is_some())
                })
                .unwrap_or(false)
        })
    }

    #[test]
    fn mixed_book_prints_with_contents_and_guard() {
        let Some(store) = store() else {
            eprintln!("no content package, skipped");
            return;
        };
        let c = open_memory().unwrap();
        let p = model::create_project(&c, ProjectInput { title: "Das Wort".into(), author: "Marcin".into(), ..ProjectInput::default() }).unwrap();
        let mut blocks = vec![
            BlockData::Heading { text: "Im Anfang".into(), level: 1 },
            BlockData::Text { text: "Eigener **Gedanke**: *Gott* ist einer.\n\n- Punkt eins\n#panic(\"x\")".into() },
            bible(43_001_001, 43_001_005, &["LUT1912", "PLBG"], Layout::Parallel),
            BlockData::PageBreak,
            BlockData::Heading { text: "Der gute Hirte".into(), level: 2 },
            bible(19_023_000, 19_023_999, &["LUT1912"], Layout::Sequential),
            BlockData::Quote { anchor: work_anchor(&store), note: "Mein Kommentar zum Zitat.".into() },
            bible(43_001_001, 43_001_001, &["RNT1630"], Layout::Sequential),
        ];
        let grc = greek(&store);
        if let Some(code) = grc {
            blocks.push(bible(43_001_001, 43_001_001, &[code], Layout::Sequential));
        }
        model::add_blocks(&c, p.id, None, blocks).unwrap();
        let (project, stored) = (model::get_project(&c, p.id).unwrap(), model::blocks(&c, p.id).unwrap());

        let (data, options) = request(&project, stored.clone(), false);
        let doc = crate::pdf::data::build(&store, Template::Book, &data, &options, Mode::Export).unwrap();
        let document = typeset(Template::Book, &doc).unwrap();
        let text = squeeze(&document_text(&document));
        for want in [
            "DasWort",
            "INHALT",
            "ImAnfang",
            "DerguteHirte",
            "Gedanke",
            "#panic(\"x\")",
            "ImAnfangwardasWort",
            "NapoczątkubyłoSłowo",
            "DerHERRistmeinHirte",
            "MeinKommentarzumZitat.",
        ] {
            assert!(text.contains(want), "{want} missing: {}", text.chars().take(1500).collect::<String>());
        }
        if grc.is_some() {
            assert!(text.contains("ἀρχῇ"), "Greek text missing");
        }
        // Cover page + contents + body; all fonts embedded (Atkinson by default).
        assert!(document.pages().len() >= 3);
        let (pdf, pages) = book_pdf(&store, &data, &options).unwrap();
        assert!(pdf.starts_with(b"%PDF-") && pages == document.pages().len());
        let fonts = assert_fonts_embedded("book", &pdf);
        assert!(fonts.iter().any(|f| f.contains("AtkinsonHyperlegibleNext")), "{fonts:?}");
        if let Ok(dir) = std::env::var("SOZZINI_PDF_SAMPLES") {
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(std::path::Path::new(&dir).join("buch-gemischt.pdf"), &pdf).unwrap();
        }

        // Serif on A4 without cover and contents renders too.
        let serif = ProjectInput { font: "serif".into(), page_size: "a4".into(), toc: false, cover: false, ..project.settings.clone() };
        let p2 = model::update_project(&c, p.id, serif).unwrap();
        let (d2, o2) = request(&p2, stored.clone(), false);
        let (pdf2, _) = book_pdf(&store, &d2, &o2).unwrap();
        assert!(assert_fonts_embedded("book-serif", &pdf2).iter().any(|f| f.contains("LibertinusSerif")));

        // Markdown: same texts; the library copy leaves protected text out as references.
        let md = book_markdown(&store, &data, &options).unwrap();
        assert!(md.contains("Im Anfang war das Wort") && md.contains("| LUT1912 | PLBG |"), "{md}");
        let (free, free_opts) = request(&project, stored, true);
        let free_doc = crate::pdf::data::build(&store, Template::Book, &free, &free_opts, Mode::Export).unwrap();
        let blocks = free_doc["body"]["blocks"].as_array().unwrap();
        assert!(blocks.iter().filter(|b| b["kind"] == "quote").all(|b| b["quote"].is_null()), "no work text in the library copy");
        let rnt = blocks
            .iter()
            .filter(|b| b["kind"] == "bible")
            .flat_map(|b| b["groups"].as_array().unwrap())
            .flat_map(|g| g["texts"].as_array().into_iter().flatten())
            .find(|t| t["code"] == "RNT1630")
            .unwrap();
        assert!(rnt["verses"].is_null());
        let free_md = markdown(&free_doc);
        assert!(free_md.contains("Im Anfang war das Wort"));
        // The quote stays a reference that names work and section; no work text in the file.
        let quote = blocks.iter().find(|b| b["kind"] == "quote").unwrap();
        let label = quote["label"].as_str().expect("work and section named");
        assert!(free_md.contains(&md_escape(label)), "{free_md}");
        assert!(!squeeze(&free_md).contains("WersichheutemitderAuslegungsgeschichte"), "{free_md}");
        assert_eq!(rnt["notSet"], json!("bookProtectedRef"));
    }

    #[test]
    fn protected_text_in_a_book_is_bounded_by_the_guard() {
        let Some(store) = store() else { return };
        // The whole Gospel of Matthew of the Racovian NT: far beyond the per-action character limit.
        let data = PdfData {
            title: Some("RNT".into()),
            book: Some(BookData { blocks: vec![bible(40_001_001, 40_028_999, &["RNT1630"], Layout::Sequential)], ..BookData::default() }),
            ..PdfData::default()
        };
        let doc = crate::pdf::data::build(&store, Template::Book, &data, &crate::pdf::PdfOptions::default(), Mode::Export).unwrap();
        assert_eq!(doc["truncated"], json!(true), "the cut is announced");
        let printed: usize = doc["body"]["blocks"][0]["groups"][0]["texts"][0]["verses"]
            .as_array()
            .map(|v| v.iter().map(|x| x["text"].as_str().unwrap().chars().count()).sum())
            .unwrap_or(0);
        assert!(printed <= crate::guard::TOTAL_CHAR_LIMIT, "{printed} protected characters printed");
    }

    /// The preview of a book with 44 Racovian NT chapters, many quotes and a long free passage
    /// fetches only the beginning, charges the read brake for at most a few chapters and excerpts,
    /// and renders again and again without a read pause.
    #[test]
    fn preview_fetches_the_beginning_and_charges_once() {
        let Some(store) = store() else { return };
        let anchor = work_anchor(&store);
        let mut blocks = vec![bible(40_001_001, 41_016_999, &["RNT1630"], Layout::Sequential)];
        blocks.extend((0..8).map(|_| BlockData::Quote { anchor: anchor.clone(), note: String::new() }));
        blocks.push(bible(1_001_000, 1_050_999, &["LUT1912"], Layout::Sequential));
        let data = PdfData { title: Some("Vorschau".into()), book: Some(BookData { blocks, ..BookData::default() }), ..PdfData::default() };
        let options = crate::pdf::PdfOptions::default();
        for _ in 0..30 {
            let doc = crate::pdf::data::build(&store, Template::Book, &data, &options, Mode::Preview).unwrap();
            assert_eq!(doc["body"]["previewCut"], json!(true));
            let verses = doc["body"]["blocks"][0]["groups"][0]["texts"][0]["verses"].as_array().map_or(0, Vec::len);
            assert!(verses > 0 && verses < 200, "{verses} RNT verses in the preview");
        }
        assert!(crate::guard::read_units_recorded(crate::guard::ReadKind::RntChapter) <= PREVIEW_PROTECTED_CHAPTERS as u32);
        // Several chapters: one paragraph each, the later ones open with their number.
        let doc = crate::pdf::data::build(&store, Template::Book, &data, &options, Mode::Preview).unwrap();
        let text = squeeze(&document_text(&typeset(Template::Book, &doc).unwrap()));
        assert!(text.contains("21") && text.contains("31"), "chapters 2 and 3 open with their number");
        // The export of the same book is not cut by the preview budget.
        let doc = crate::pdf::data::build(&store, Template::Book, &data, &options, Mode::Export).unwrap();
        assert_eq!(doc["body"]["previewCut"], json!(false));
        assert_eq!(doc["body"]["blocks"].as_array().unwrap().len(), 10);
    }
}
