//! Markdown mirror (V040 §2, first step of FEATURES N54): notes (and, if chosen, Bible studies
//! and sermons) are written continuously as `.md` files into a folder the user picked, one way
//! only. Off by default; the folder is never read back except for the marker check below.
//!
//! Files are Obsidian-friendly: YAML front matter (title, type, dates, folder, tags and the
//! `socinusstudio://note/<uid>` link back into the app), wiki links kept as `[[File|label]]`,
//! Bible references as `socinusstudio://ref/…` links. Renames and deletions are mirrored.
//!
//! Content protection: only the user's own text and references are written. The bodies come from
//! `user.db`, which `doc::sanitize` / `structured::sanitize` already cleaned on save; they are run
//! through the same sanitizers again here, and embedded passages keep their text only when
//! `Anchor::is_protected` (the guard's edition policy) says the edition is free. Work quotes and
//! dossiers are written as links only, never as text, and nothing is
//! resolved through the content store, so the mirror never draws on the export budget.
//!
//! Safety for the user's folder: the mirror only removes or overwrites files it wrote itself
//! (recorded in `mirror.json` in the app data folder *and* carrying the `studio:` marker line in
//! their front matter). A file of the same name that is not ours makes the document take the
//! next free name ("Title (2).md").

use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{now_ms, pack, structured, Anchor, Result, UserError};
use crate::mcp::refs::{self, Lang};

pub const FILE: &str = "mirror.json";
/// Front-matter line every mirrored file carries (checked before a file is replaced or removed).
const MARKER: &str = "\nstudio: \"socinusstudio://note/";
/// Longest file name stem.
const MAX_STEM: usize = 80;
/// Bytes read from the start of a file when looking for the marker (front matter of earlier
/// builds put it after the tags).
const MAX_HEAD: u64 = 64 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MirrorConfig {
    pub enabled: bool,
    pub folder: Option<String>,
    /// Also Bible studies and sermons (notes always).
    pub studies: bool,
    pub sermons: bool,
    /// Language of references and labels (`de`, `en`, `pl`).
    pub lang: String,
}

impl Default for MirrorConfig {
    fn default() -> Self {
        MirrorConfig { enabled: false, folder: None, studies: false, sermons: false, lang: "en".into() }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MirrorStatus {
    pub last_at: Option<i64>,
    /// Files in the folder after the last run.
    pub files: u32,
    pub last_error: Option<String>,
}

/// A file the mirror wrote: its name in the folder and the signature of the document it shows.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FileRec {
    pub name: String,
    pub sig: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MirrorState {
    pub config: MirrorConfig,
    pub status: MirrorStatus,
    /// Document id → its file (in the configured folder).
    pub files: BTreeMap<i64, FileRec>,
}

pub fn path(data_dir: &Path) -> PathBuf {
    data_dir.join(FILE)
}

/// Reads the state; a missing file is the default (off). A damaged one is kept aside
/// (`fileio::read_json_state`), so the files it listed can still be found there; one that can be
/// neither read nor moved aside is not overwritten by [`save`] (`fileio::check_held`).
pub fn load(data_dir: &Path) -> MirrorState {
    crate::fileio::read_json_state(&path(data_dir)).ok().unwrap_or_default()
}

/// Writes `bytes` to `target` through a temporary file in the same folder (never half a file). The
/// temporary file has a random name and must be new: a link planted in the folder is never followed.
fn write_atomic(target: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let dir = target.parent().unwrap_or(Path::new("."));
    let name = target.file_name().and_then(|n| n.to_str()).unwrap_or("file");
    let tmp = dir.join(format!(".{name}.{:016x}.tmp", rand::random::<u64>()));
    let mut f = std::fs::OpenOptions::new().write(true).create_new(true).open(&tmp)?;
    // Any failure after the file exists (full disk, a vanished share) removes it again.
    let written = f.write_all(bytes).and_then(|_| f.sync_all());
    drop(f);
    written.and_then(|_| std::fs::rename(&tmp, target)).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })
}

/// Temporary files older than this are leftovers of a crash (a write takes milliseconds).
const TMP_MAX_AGE: std::time::Duration = std::time::Duration::from_secs(600);

/// Removes leftover temporary files of [`write_atomic`] (`.<name>.<16 hex>.tmp`, older than
/// [`TMP_MAX_AGE`]) from the folder; nothing else is touched.
fn remove_stale_tmp(folder: &Path) {
    let Ok(entries) = std::fs::read_dir(folder) else { return };
    for e in entries.flatten().take(100_000) {
        let name = e.file_name().to_string_lossy().into_owned();
        let ours = name.strip_prefix('.').and_then(|n| n.strip_suffix(".tmp")).and_then(|n| n.rsplit_once('.')).is_some_and(|(_, hex)| hex.len() == 16 && hex.bytes().all(|b| b.is_ascii_hexdigit()));
        let stale = ours
            && std::fs::symlink_metadata(e.path()).is_ok_and(|m| m.is_file() && m.modified().ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age > TMP_MAX_AGE));
        if stale {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

pub fn save(data_dir: &Path, st: &MirrorState) -> std::io::Result<()> {
    std::fs::create_dir_all(data_dir)?;
    let bytes = serde_json::to_vec_pretty(st).map_err(std::io::Error::other)?;
    crate::fileio::check_held(&path(data_dir))?;
    write_atomic(&path(data_dir), &bytes)
}

/// Sets a new folder: the records of the old one are forgotten (its files stay as they are).
pub fn set_folder(st: &mut MirrorState, folder: &Path) {
    let folder = folder.to_string_lossy().into_owned();
    if st.config.folder.as_deref() != Some(folder.as_str()) {
        st.files.clear();
        st.status = MirrorStatus::default();
    }
    st.config.folder = Some(folder);
}

// ---- file names ---------------------------------------------------------------------------------

/// Bidirectional formatting characters: they make a name read differently from what it is
/// ("invoice\u{202E}fdp.md" shows as "invoicedm.pdf").
pub fn is_bidi_control(c: char) -> bool {
    matches!(c, '\u{061C}' | '\u{200E}' | '\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}')
}

/// A file name stem from a title: no path or Obsidian link characters, no control or bidi
/// formatting characters, no leading dots, at most [`MAX_STEM`] characters, Windows device names
/// avoided.
pub fn file_stem(title: &str) -> String {
    let cleaned: String = title
        .chars()
        .map(|c| if c.is_control() || is_bidi_control(c) || "/\\:*?\"<>|#^[]".contains(c) { ' ' } else { c })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let mut stem: String = cleaned.trim_start_matches(['.', ' ']).chars().take(MAX_STEM).collect();
    stem = stem.trim_end_matches(['.', ' ']).to_string();
    if stem.is_empty() {
        stem = "Untitled".into();
    }
    let upper = stem.to_ascii_uppercase();
    let device = ["CON", "PRN", "AUX", "NUL"].contains(&upper.as_str())
        || ((upper.starts_with("COM") || upper.starts_with("LPT")) && upper.len() == 4 && upper.as_bytes()[3].is_ascii_digit());
    if device {
        stem.push('_');
    }
    stem
}

fn numbered(stem: &str, n: u32) -> String {
    if n <= 1 { format!("{stem}.md") } else { format!("{stem} ({n}).md") }
}

/// Whether `name` is `stem.md` or `stem (n).md`.
fn has_stem(name: &str, stem: &str) -> bool {
    let Some(base) = name.strip_suffix(".md") else { return false };
    if base == stem {
        return true;
    }
    base.strip_prefix(stem)
        .and_then(|r| r.strip_prefix(" ("))
        .and_then(|r| r.strip_suffix(')'))
        .is_some_and(|n| n.parse::<u32>().is_ok_and(|n| n >= 2))
}

/// The metadata of `path` if it is a regular file (not a link, folder, pipe or device: those are
/// never opened, a named pipe would block).
fn regular_file(path: &Path) -> Option<std::fs::Metadata> {
    std::fs::symlink_metadata(path).ok().filter(|m| m.file_type().is_file())
}

/// A file the mirror wrote: a regular file whose front matter carries the marker line (first in
/// the front matter since 0.4.0, anywhere in the first [`MAX_HEAD`] bytes for earlier files).
fn is_ours(path: &Path) -> bool {
    if regular_file(path).is_none() {
        return false;
    }
    let Ok(f) = std::fs::File::open(path) else { return false };
    let mut head = Vec::new();
    if f.take(MAX_HEAD).read_to_end(&mut head).is_err() {
        return false;
    }
    let text = String::from_utf8_lossy(&head);
    let Some(rest) = text.strip_prefix("---\n") else { return false };
    let front = &text[..4 + rest.find("\n---\n").map_or(rest.len(), |i| i + 1)];
    front.contains(MARKER)
}

// ---- Markdown -----------------------------------------------------------------------------------

fn lang_of(code: &str) -> Lang {
    Lang::parse(code)
}

fn passage_link(from: i64, to: i64, lang: Lang) -> String {
    let p = refs::from_canon_range(from, to);
    format!("[{}]({})", p.label(lang), p.link())
}

fn url_part(s: &str) -> String {
    s.bytes()
        .map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

fn anchor_link(a: &Anchor, lang: Lang) -> String {
    match a {
        Anchor::Bible { version, canon_from, canon_to, .. } => {
            let p = refs::from_canon_range(*canon_from, *canon_to);
            let label = match version {
                Some(v) => format!("{} ({v})", p.label(lang)),
                None => p.label(lang),
            };
            let v = version.as_deref().map(|v| format!("?v={}", url_part(v))).unwrap_or_default();
            format!("[{label}]({}{v})", p.link())
        }
        Anchor::Work { work_slug, lang: wl, block_id, .. } => {
            let link = format!("socinusstudio://work/{}?lang={}#b{block_id}", url_part(work_slug), url_part(wl));
            format!("[{link}]({link})")
        }
    }
}

fn yaml_str(s: &str) -> String {
    let mut out = String::from("\"");
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' | '\r' | '\t' => out.push(' '),
            c if c.is_control() || is_bidi_control(c) => {}
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn iso(ms: i64) -> String {
    time::OffsetDateTime::from_unix_timestamp_nanos(ms as i128 * 1_000_000)
        .ok()
        .and_then(|t| t.format(&time::format_description::well_known::Rfc3339).ok())
        .unwrap_or_default()
}

/// What the renderer needs besides the body.
pub struct Ctx<'a> {
    pub lang: Lang,
    /// Document uid → file stem (wiki links between mirrored documents).
    pub stems: &'a HashMap<String, String>,
}

fn children(n: &Value) -> &[Value] {
    n.get("content").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[])
}

fn attr<'a>(n: &'a Value, k: &str) -> &'a Value {
    n.get("attrs").and_then(|a| a.get(k)).unwrap_or(&Value::Null)
}

fn wiki_md(n: &Value, ctx: &Ctx<'_>) -> String {
    let label = attr(n, "label").as_str().unwrap_or("").trim().replace(['[', ']', '|'], " ");
    let key = attr(n, "key").as_str().unwrap_or("");
    match attr(n, "target").as_str() {
        Some("doc") => match ctx.stems.get(key) {
            Some(stem) if *stem == label || label.is_empty() => format!("[[{stem}]]"),
            Some(stem) => format!("[[{stem}|{label}]]"),
            // Not mirrored (a study or sermon left out, or a link from another computer).
            None => format!("[{label}](socinusstudio://note/{key})"),
        },
        Some("title") => {
            let stem = file_stem(key);
            if stem == label || label.is_empty() { format!("[[{stem}]]") } else { format!("[[{stem}|{label}]]") }
        }
        Some("ref") => {
            let (from, to) = (attr(n, "from").as_i64().unwrap_or(0), attr(n, "to").as_i64().unwrap_or(0));
            if from > 0 && to >= from { format!("[{label}]({})", refs::from_canon_range(from, to).link()) } else { label }
        }
        _ => format!("[[{label}]]"),
    }
}

fn inline_md(nodes: &[Value], ctx: &Ctx<'_>) -> String {
    let mut out = String::new();
    for n in nodes {
        match n.get("type").and_then(Value::as_str) {
            Some("hardBreak") => out.push_str("  \n"),
            Some(super::links::WIKI_LINK) => out.push_str(&wiki_md(n, ctx)),
            Some("text") => {
                let text = n.get("text").and_then(Value::as_str).unwrap_or("");
                if text.is_empty() {
                    continue;
                }
                let marks: Vec<&Value> = n.get("marks").and_then(Value::as_array).map(|m| m.iter().collect()).unwrap_or_default();
                let has = |t: &str| marks.iter().any(|m| m.get("type").and_then(Value::as_str) == Some(t));
                let mut t = text.to_string();
                if let Some(m) = marks.iter().find(|m| m.get("type").and_then(Value::as_str) == Some("passageLink")) {
                    let a = m.get("attrs").unwrap_or(&Value::Null);
                    let (from, to) = (a.get("from").and_then(Value::as_i64).unwrap_or(0), a.get("to").and_then(Value::as_i64).unwrap_or(0));
                    if from >= 1_000_000 && to >= from {
                        t = format!("[{t}]({})", refs::from_canon_range(from, to).link());
                    }
                }
                if has("bold") {
                    t = format!("**{t}**");
                }
                if has("italic") {
                    t = format!("*{t}*");
                }
                if has("strike") {
                    t = format!("~~{t}~~");
                }
                out.push_str(&t);
            }
            _ => {}
        }
    }
    out
}

fn prefix_lines(text: &str, first: &str, rest: &str) -> String {
    text.lines().enumerate().map(|(i, l)| format!("{}{l}", if i == 0 { first } else { rest })).collect::<Vec<_>>().join("\n")
}

fn embed_md(n: &Value, ctx: &Ctx<'_>) -> String {
    let Ok(anchor) = serde_json::from_value::<Anchor>(attr(n, "anchor").clone()) else { return String::new() };
    // Text only for free editions with a named edition (the guard's policy); never for works,
    // the Racovian NT or an embed without edition.
    let free = matches!(anchor, Anchor::Bible { version: Some(_), .. }) && !anchor.is_protected();
    let text = attr(n, "text").as_str().filter(|t| free && !t.trim().is_empty());
    match text {
        Some(t) => format!("{}\n> — {}", prefix_lines(t.trim(), "> ", "> "), anchor_link(&anchor, ctx.lang)),
        None => format!("> {}", anchor_link(&anchor, ctx.lang)),
    }
}

fn block_md(n: &Value, ctx: &Ctx<'_>, depth: usize) -> String {
    if depth > 64 {
        return String::new();
    }
    match n.get("type").and_then(Value::as_str).unwrap_or("") {
        "paragraph" => inline_md(children(n), ctx),
        "heading" => {
            let level = attr(n, "level").as_u64().unwrap_or(1).clamp(1, 6) as usize;
            format!("{} {}", "#".repeat(level), inline_md(children(n), ctx))
        }
        "blockquote" => prefix_lines(&blocks_md(children(n), ctx, depth + 1), "> ", "> "),
        "bulletList" | "orderedList" => {
            let ordered = n.get("type").and_then(Value::as_str) == Some("orderedList");
            let start = attr(n, "start").as_u64().unwrap_or(1);
            children(n)
                .iter()
                .enumerate()
                .map(|(i, item)| {
                    let bullet = if ordered { format!("{}. ", start + i as u64) } else { "- ".to_string() };
                    let pad = " ".repeat(bullet.len());
                    let body = children(item).iter().map(|b| block_md(b, ctx, depth + 1)).filter(|s| !s.is_empty()).collect::<Vec<_>>().join("\n");
                    prefix_lines(if body.is_empty() { " " } else { &body }, &bullet, &pad)
                })
                .collect::<Vec<_>>()
                .join("\n")
        }
        "codeBlock" => format!("```\n{}\n```", children(n).iter().filter_map(|c| c.get("text").and_then(Value::as_str)).collect::<String>()),
        "horizontalRule" => "---".into(),
        "verseEmbed" => embed_md(n, ctx),
        super::doc::DOSSIER_EMBED => {
            let id = attr(n, "dossierId").as_str().unwrap_or("");
            format!("> [socinusstudio://dossier/{0}](socinusstudio://dossier/{0})", url_part(id))
        }
        _ => blocks_md(children(n), ctx, depth + 1),
    }
}

fn blocks_md(nodes: &[Value], ctx: &Ctx<'_>, depth: usize) -> String {
    nodes.iter().map(|b| block_md(b, ctx, depth)).filter(|s| !s.trim().is_empty()).collect::<Vec<_>>().join("\n\n")
}

/// Labels of studies and sermons per language.
fn words(lang: Lang) -> [&'static str; 5] {
    match lang {
        Lang::De => ["Bibeltext", "Veranschaulichung", "Notiz", "Zitate", "Antwort"],
        Lang::Pl => ["Tekst", "Ilustracja", "Notatka", "Cytaty", "Odpowiedź"],
        Lang::En => ["Passage", "Illustration", "Note", "Quotes", "Answer"],
    }
}

fn sermon_md(d: &structured::SermonDoc, ctx: &Ctx<'_>) -> String {
    let w = words(ctx.lang);
    let mut out = Vec::new();
    if let Some(p) = &d.passage {
        out.push(format!("**{}:** {}", w[0], passage_link(p.canon_from, p.canon_to, ctx.lang)));
        out.push(String::new());
    }
    for it in &d.items {
        let text = it.text.trim().replace('\n', " ");
        if text.is_empty() && it.refs.is_empty() {
            continue;
        }
        let mut line = match it.kind {
            structured::ItemKind::Illustration => format!("*{}:* {text}", w[1]),
            structured::ItemKind::Note => format!("*{}:* {text}", w[2]),
            structured::ItemKind::Point if it.level == 0 && !text.is_empty() => format!("**{text}**"),
            _ => text,
        };
        let chips: Vec<String> = it.refs.iter().map(|r| passage_link(r.canon_from, r.canon_to, ctx.lang)).collect();
        if !chips.is_empty() {
            line = format!("{line} ({})", chips.join("; ")).trim().to_string();
        }
        out.push(format!("{}- {line}", "  ".repeat(it.level as usize)));
    }
    out.join("\n")
}

fn study_md(d: &structured::StudyDoc, ctx: &Ctx<'_>) -> String {
    let w = words(ctx.lang);
    let mut out = vec![format!("**{}:** {}", w[0], passage_link(d.passage.canon_from, d.passage.canon_to, ctx.lang))];
    if !d.intro.trim().is_empty() {
        out.push(d.intro.trim().to_string());
    }
    for s in &d.sections {
        if !s.title.trim().is_empty() {
            out.push(format!("## {}", s.title.trim()));
        }
        let mut list = Vec::new();
        for (i, q) in s.questions.iter().enumerate() {
            let mut text = q.text.trim().replace('\n', " ");
            if let Some(a) = &q.anchor {
                let link = anchor_link(a, ctx.lang);
                text = if text.is_empty() { format!("{} {link}", q.label.trim()).trim().to_string() } else { format!("{text} ({link})") };
            }
            list.push(format!("{}. {text}", i + 1));
            if !q.answer.trim().is_empty() {
                list.push(prefix_lines(q.answer.trim(), &format!("   > *{}:* ", w[4]), "   > "));
            }
        }
        if !list.is_empty() {
            out.push(list.join("\n"));
        }
    }
    if !d.quotes.is_empty() {
        out.push(format!("## {}", w[3]));
        out.push(
            d.quotes
                .iter()
                .map(|q| {
                    let note = q.note.trim();
                    let head = format!("{} {}", q.label.trim(), anchor_link(&q.anchor, ctx.lang)).trim().to_string();
                    if note.is_empty() { format!("- {head}") } else { format!("- {head} — {}", note.replace('\n', " ")) }
                })
                .collect::<Vec<_>>()
                .join("\n"),
        );
    }
    out.join("\n\n")
}

/// One document as it is mirrored.
pub struct DocRow {
    pub id: i64,
    pub kind: String,
    pub title: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub folder: String,
    pub tags: Vec<String>,
    pub uid: String,
}

/// The Markdown file of a document (front matter + body). The body is sanitized again first.
pub fn render(row: &DocRow, body: &Value, ctx: &Ctx<'_>) -> String {
    // The marker line first: it is found however long the rest of the front matter is.
    let mut fm = vec!["---".to_string(), format!("studio: \"socinusstudio://note/{}\"", row.uid), format!("title: {}", yaml_str(&row.title)), format!("type: {}", row.kind)];
    fm.push(format!("created: {}", iso(row.created_at)));
    fm.push(format!("updated: {}", iso(row.updated_at)));
    if !row.folder.is_empty() {
        fm.push(format!("folder: {}", yaml_str(&row.folder)));
    }
    if !row.tags.is_empty() {
        fm.push("tags:".into());
        fm.extend(row.tags.iter().map(|t| format!("  - {}", yaml_str(t))));
    }
    fm.push("---".into());
    let clean = structured::sanitize(&row.kind, body).map(|(v, _)| v).ok();
    let text = match (row.kind.as_str(), clean) {
        ("note", Some(v)) => blocks_md(children(&v), ctx, 0),
        ("sermon", Some(v)) => serde_json::from_value::<structured::SermonDoc>(v).map(|d| sermon_md(&d, ctx)).unwrap_or_default(),
        ("study", Some(v)) => serde_json::from_value::<structured::StudyDoc>(v).map(|d| study_md(&d, ctx)).unwrap_or_default(),
        _ => String::new(),
    };
    let mut body = String::new();
    if row.kind != "note" {
        body.push_str(&format!("# {}\n\n", row.title.trim()));
    }
    body.push_str(text.trim_end());
    // Obsidian and other viewers render inline HTML (`<iframe>`, `<img onerror>`): the user's text
    // is shown as text. Bidi formatting characters never reach the file either.
    let body: String = escape_html_outside_code(&body).chars().filter(|c| !is_bidi_control(*c)).collect();
    let mut out = fm.join("\n");
    out.push_str("\n\n");
    out.push_str(&body);
    out.push('\n');
    out
}

/// `<` becomes `&lt;` except where viewers show text verbatim (an `&lt;` would appear as such):
/// fenced and indented code blocks and inline code spans. Each is only kept when a CommonMark
/// viewer is sure to read it as code; in any doubt `<` is escaped (shown as `&lt;`, never as HTML).
/// - Fences at the top level: a line of three or more backticks indented at most three spaces
///   opens one, a line of only as many or more backticks closes it. Fences inside quotes or deeper
///   lists count as text.
/// - Indented code: four spaces after a blank line (or after more indented code), never while a
///   list may still be open (there the indent can be the item's content).
/// - Code spans: only in a run of lines whose backtick strings all pair up within their own line
///   (so no span of a viewer can start on another line), without table pipes or wiki links.
fn escape_html_outside_code(md: &str) -> String {
    let mut out = String::with_capacity(md.len() + 16);
    let mut fence: Option<usize> = None;
    let mut chunk: Vec<&str> = Vec::new();
    let (mut prev_blank, mut in_code, mut in_list) = (true, false, false);
    for line in md.split_inclusive('\n') {
        let content = line.trim_end_matches(['\n', '\r']);
        let indent = content.len() - content.trim_start_matches(' ').len();
        let ticks = content[indent..].bytes().take_while(|&b| b == b'`').count();
        let blank = content.trim().is_empty();
        match fence {
            Some(open) if indent <= 3 && ticks >= open && content[indent + ticks..].trim().is_empty() => {
                fence = None;
                out.push_str(line);
            }
            Some(_) => out.push_str(line),
            None if indent <= 3 && ticks >= 3 && !content[indent + ticks..].contains('`') => {
                escape_chunk(&mut chunk, &mut out);
                fence = Some(ticks);
                out.push_str(&line.replace('<', "&lt;"));
            }
            None if !blank && !in_list && indent >= 4 && (prev_blank || in_code) => {
                escape_chunk(&mut chunk, &mut out);
                in_code = true;
                out.push_str(line);
            }
            None if blank => {
                escape_chunk(&mut chunk, &mut out);
                out.push_str(line);
            }
            None => {
                in_code = false;
                if indent <= 3 && is_list_item(&content[indent..]) {
                    in_list = true;
                } else if indent == 0 && prev_blank {
                    in_list = false;
                }
                chunk.push(line);
            }
        }
        if fence.is_some() {
            in_code = false;
        }
        prev_blank = blank;
    }
    escape_chunk(&mut chunk, &mut out);
    out
}

/// A CommonMark list item start (`- `, `* `, `+ `, `1. `, `1) `).
fn is_list_item(s: &str) -> bool {
    let digits = s.bytes().take_while(u8::is_ascii_digit).count();
    let rest = match s.as_bytes().first() {
        Some(b'-' | b'*' | b'+') => &s[1..],
        _ if (1..=9).contains(&digits) && matches!(s.as_bytes().get(digits), Some(b'.' | b')')) => &s[digits + 1..],
        _ => return false,
    };
    rest.is_empty() || rest.starts_with([' ', '\t'])
}

/// Escapes a run of text lines, keeping `<` inside code spans when every backtick string of every
/// line pairs up on that line (see [`escape_html_outside_code`]).
fn escape_chunk(chunk: &mut Vec<&str>, out: &mut String) {
    let spans: Option<Vec<Vec<(usize, usize)>>> = if chunk.iter().any(|l| l.contains('|') || l.contains("[[")) {
        None
    } else {
        chunk.iter().map(|l| code_spans(l)).collect()
    };
    for (i, line) in chunk.drain(..).enumerate() {
        let mut at = 0;
        for &(from, to) in spans.as_ref().map_or(&[][..], |s| &s[i][..]) {
            out.push_str(&line[at..from].replace('<', "&lt;"));
            out.push_str(&line[from..to]);
            at = to;
        }
        out.push_str(&line[at..].replace('<', "&lt;"));
    }
}

/// The byte ranges of the code spans of one line (CommonMark backtick strings, backslash escapes
/// outside spans); `None` when a backtick string has no partner on the line.
fn code_spans(line: &str) -> Option<Vec<(usize, usize)>> {
    let b = line.as_bytes();
    let run = |i: usize| b[i..].iter().take_while(|&&c| c == b'`').count();
    let mut spans = Vec::new();
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'\\' if b.get(i + 1).is_some_and(u8::is_ascii_punctuation) => i += 2,
            b'`' => {
                let n = run(i);
                let mut j = i + n;
                let close = loop {
                    match b[j..].iter().position(|&c| c == b'`') {
                        None => break None,
                        Some(k) => {
                            let m = run(j + k);
                            if m == n {
                                break Some(j + k + m);
                            }
                            j += k + m;
                        }
                    }
                };
                let end = close?;
                spans.push((i, end));
                i = end;
            }
            _ => i += 1,
        }
    }
    Some(spans)
}

// ---- sync ---------------------------------------------------------------------------------------

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Outcome {
    pub written: usize,
    pub removed: usize,
}

fn rows(c: &Connection, cfg: &MirrorConfig) -> Result<Vec<(DocRow, String)>> {
    let mut stmt = c.prepare(
        "SELECT d.id, d.kind, d.title, d.created_at, d.updated_at, octet_length(d.doc_json), coalesce(f.name, ''),
                coalesce((SELECT group_concat(t.name, char(31)) FROM tag_link l JOIN tag t ON t.id = l.tag_id
                           WHERE l.owner = 'document' AND l.owner_id = d.id), '')
           FROM note_document d LEFT JOIN folder f ON f.id = d.folder_id ORDER BY d.id",
    )?;
    let list = stmt
        .query_map([], |r| {
            let tags: String = r.get(7)?;
            let mut tags: Vec<String> = tags.split('\u{1f}').filter(|t| !t.is_empty()).map(str::to_string).collect();
            tags.sort();
            Ok((
                DocRow { id: r.get(0)?, kind: r.get(1)?, title: r.get(2)?, created_at: r.get(3)?, updated_at: r.get(4)?, folder: r.get(6)?, tags, uid: String::new() },
                r.get::<_, i64>(5)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut out = Vec::new();
    for (mut row, len) in list {
        let wanted = row.kind == "note" || (row.kind == "study" && cfg.studies) || (row.kind == "sermon" && cfg.sermons);
        if !wanted {
            continue;
        }
        row.uid = pack::ensure_uid(c, pack::OWNER_DOCUMENT, row.id)?;
        let sig = format!("{}|{}|{len}|{}|{}|{}", cfg.lang, row.updated_at, row.title, row.folder, row.tags.join(","));
        out.push((row, sig));
    }
    Ok(out)
}

/// Brings the folder up to date with `user.db`. Writes only documents that changed (or whose
/// file is missing), renames and removes only files the mirror wrote.
pub fn sync(c: &Connection, st: &mut MirrorState) -> Result<Outcome> {
    sync_with(|f| f(c), st)
}

/// [`sync`] with the database behind a lock: `with` runs a closure with the locked connection.
/// The database is only read under the lock (two short sections); every file operation (marker
/// checks, writes with fsync, removals) happens outside it, so a slow or hanging folder (network
/// share, USB stick) never blocks the app's user data.
pub fn sync_with(mut with: impl FnMut(&mut dyn FnMut(&Connection) -> Result<()>) -> Result<()>, st: &mut MirrorState) -> Result<Outcome> {
    let folder = st.config.folder.clone().map(PathBuf::from).ok_or_else(|| UserError::Invalid("[mirror:no-folder]".into()))?;
    if !folder.is_dir() {
        return Err(UserError::Invalid("[mirror:folder-missing]".into()));
    }
    remove_stale_tmp(&folder);
    let cfg = st.config.clone();
    let mut docs = Vec::new();
    with(&mut |c| {
        docs = rows(c, &cfg)?;
        Ok(())
    })?;
    let ours = |name: &str| is_ours(&folder.join(name));
    let recorded: HashSet<String> = st.files.values().map(|r| r.name.to_lowercase()).collect();

    // Names: a document keeps its file while the title still fits it; the others take the first
    // free name (case-insensitive, as on macOS and Windows), never a foreign file's.
    let mut names: HashMap<i64, String> = HashMap::new();
    let mut taken: HashSet<String> = HashSet::new();
    for (row, _) in &docs {
        if let Some(rec) = st.files.get(&row.id) {
            if has_stem(&rec.name, &file_stem(&row.title)) && taken.insert(rec.name.to_lowercase()) {
                names.insert(row.id, rec.name.clone());
            }
        }
    }
    for (row, _) in &docs {
        if names.contains_key(&row.id) {
            continue;
        }
        let stem = file_stem(&row.title);
        let mut n = 1;
        loop {
            let name = numbered(&stem, n);
            let lower = name.to_lowercase();
            let path = folder.join(&name);
            let foreign = (path.exists() || std::fs::symlink_metadata(&path).is_ok()) && !recorded.contains(&lower) && !ours(&name);
            if !taken.contains(&lower) && !foreign {
                taken.insert(lower);
                names.insert(row.id, name);
                break;
            }
            n += 1;
        }
    }

    let mut out = Outcome::default();
    // Files no document keeps (deleted, renamed, left out) go first, so a new name can take an old one.
    for (id, rec) in &st.files {
        let kept = names.get(id).is_some_and(|n| n == &rec.name);
        let reused = taken.contains(&rec.name.to_lowercase());
        if !kept && !reused && ours(&rec.name) && std::fs::remove_file(folder.join(&rec.name)).is_ok() {
            out.removed += 1;
        }
    }

    let renamed = docs.iter().any(|(row, _)| st.files.get(&row.id).map(|r| &r.name) != names.get(&row.id)) || st.files.len() != docs.len();
    let unchanged = |row: &DocRow, sig: &String| st.files.get(&row.id).is_some_and(|r| Some(&r.name) == names.get(&row.id) && &r.sig == sig) && folder.join(&names[&row.id]).exists();
    // Bodies to render: changed documents, and after renames all (their wiki links may name a
    // renamed file). Read in one short section under the lock.
    let wanted: Vec<(i64, bool)> = docs.iter().map(|(row, sig)| (row.id, unchanged(row, sig))).filter(|(_, same)| !same || renamed).collect();
    let mut bodies: HashMap<i64, String> = HashMap::new();
    if !wanted.is_empty() {
        with(&mut |c| {
            let mut stmt = c.prepare_cached("SELECT doc_json FROM note_document WHERE id = ?1")?;
            for (id, _) in &wanted {
                if let Some(json) = stmt.query_row([id], |r| r.get::<_, String>(0)).optional()? {
                    bodies.insert(*id, json);
                }
            }
            Ok(())
        })?;
    }
    let unchanged_ids: HashSet<i64> = wanted.iter().filter(|(_, same)| *same).map(|(id, _)| *id).collect();

    let stems: HashMap<String, String> =
        docs.iter().map(|(row, _)| (row.uid.clone(), names[&row.id].trim_end_matches(".md").to_string())).collect();
    let ctx = Ctx { lang: lang_of(&st.config.lang), stems: &stems };
    let mut files = BTreeMap::new();
    for (row, sig) in &docs {
        let name = names[&row.id].clone();
        let target = folder.join(&name);
        // After renames, documents with wiki links are rendered again (their targets' names).
        let json = bodies.remove(&row.id).filter(|j| !unchanged_ids.contains(&row.id) || j.contains(super::links::WIKI_LINK));
        if let Some(json) = json {
            let body: Value = serde_json::from_str(&json).unwrap_or(Value::Null);
            let text = render(row, &body, &ctx);
            // Compared only with a regular file of the same length (never a pipe or a huge file).
            let same = regular_file(&target).is_some_and(|m| m.len() == text.len() as u64) && std::fs::read(&target).ok().as_deref() == Some(text.as_bytes());
            if !same {
                write_atomic(&target, text.as_bytes())?;
                out.written += 1;
            }
        }
        files.insert(row.id, FileRec { name, sig: sig.clone() });
    }
    st.files = files;
    st.status = MirrorStatus { last_at: Some(now_ms()), files: st.files.len() as u32, last_error: None };
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::user::model;
    use crate::user::open_memory;
    use serde_json::json;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sozzini-mirror-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn para(content: Value) -> Value {
        json!({"type":"doc","content":[{"type":"paragraph","content":content}]})
    }

    fn state(dir: &Path) -> MirrorState {
        let mut st = MirrorState::default();
        st.config.enabled = true;
        st.config.lang = "de".into();
        set_folder(&mut st, dir);
        st
    }

    fn md_files(dir: &Path) -> Vec<String> {
        let mut v: Vec<String> = std::fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).filter(|n| n.ends_with(".md")).collect();
        v.sort();
        v
    }

    #[test]
    fn file_stems_are_safe() {
        assert_eq!(file_stem("Röm 8: Gnade / Werke?"), "Röm 8 Gnade Werke");
        assert_eq!(file_stem("..hidden"), "hidden");
        assert_eq!(file_stem("   "), "Untitled");
        assert_eq!(file_stem("con"), "con_");
        assert_eq!(file_stem(&"x".repeat(200)).chars().count(), MAX_STEM);
        assert!(has_stem("A (3).md", "A") && has_stem("A.md", "A") && !has_stem("A (x).md", "A") && !has_stem("AB.md", "A"));
    }

    #[test]
    fn writes_renames_and_removes_only_its_own_files() {
        let dir = temp_dir("sync");
        let mut c = open_memory().unwrap();
        let a = model::create_document(&mut c, "note", None, "Trinity", &para(json!([{"type":"text","text":"Own words"}])), &["Lehre".into()]).unwrap();
        let ua = pack::ensure_uid(&c, "document", a.id).unwrap();
        let b = model::create_document(&mut c, "note", None, "Links", &para(json!([
            {"type":"text","text":"see "},
            {"type":"wikiLink","attrs":{"target":"doc","key":ua,"from":0,"to":0,"label":"the Trinity note"}},
            {"type":"text","text":" and "},
            {"type":"text","text":"Joh 1,1","marks":[{"type":"passageLink","attrs":{"from":43001001,"to":43001001}}]}
        ])), &[]).unwrap();
        model::create_document(&mut c, "sermon", None, "Sermon", &json!({"type":"sermon","items":[]}), &[]).unwrap();
        // A file of the user's own with the same name stays untouched.
        std::fs::write(dir.join("Trinity.md"), "my own file").unwrap();

        let mut st = state(&dir);
        let o = sync(&c, &mut st).unwrap();
        assert_eq!(o.written, 2);
        assert_eq!(md_files(&dir), vec!["Links.md", "Trinity (2).md", "Trinity.md"]);
        assert_eq!(std::fs::read_to_string(dir.join("Trinity.md")).unwrap(), "my own file");
        let links = std::fs::read_to_string(dir.join("Links.md")).unwrap();
        assert!(links.contains("[[Trinity (2)|the Trinity note]]"), "{links}");
        assert!(links.contains("[Joh 1,1](socinusstudio://ref/John.1.1)"), "{links}");
        let trin = std::fs::read_to_string(dir.join("Trinity (2).md")).unwrap();
        assert!(trin.starts_with(&format!("---\nstudio: \"socinusstudio://note/{ua}\"\ntitle: \"Trinity\"\ntype: note\n")), "{trin}");
        assert!(trin.contains("tags:\n  - \"Lehre\"") && trin.contains(&format!("studio: \"socinusstudio://note/{ua}\"")));

        // Nothing changed: nothing written.
        assert_eq!(sync(&c, &mut st).unwrap(), Outcome::default());

        // Rename: the old file goes, the linking note follows the new name.
        model::update_document(&mut c, a.id, "Dreieinigkeit", &para(json!([{"type":"text","text":"Own words"}])), &[]).unwrap();
        sync(&c, &mut st).unwrap();
        assert_eq!(md_files(&dir), vec!["Dreieinigkeit.md", "Links.md", "Trinity.md"]);
        assert!(std::fs::read_to_string(dir.join("Links.md")).unwrap().contains("[[Dreieinigkeit|the Trinity note]]"));

        // Sermons when chosen; deletions mirrored.
        st.config.sermons = true;
        sync(&c, &mut st).unwrap();
        assert!(md_files(&dir).contains(&"Sermon.md".to_string()));
        model::delete_document(&c, b.id).unwrap();
        st.config.sermons = false;
        let o = sync(&c, &mut st).unwrap();
        assert_eq!(o.removed, 2);
        assert_eq!(md_files(&dir), vec!["Dreieinigkeit.md", "Trinity.md"]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn protected_text_is_never_written() {
        let dir = temp_dir("guard");
        let mut c = open_memory().unwrap();
        let doc = json!({"type":"doc","content":[
            {"type":"paragraph","content":[{"type":"text","text":"Mine"}]},
            {"type":"verseEmbed","attrs":{"anchor":{"type":"bible","version":"LUT1912","canonFrom":43003016,"canonTo":43003016},"text":"Also hat Gott die Welt geliebt"}},
            {"type":"verseEmbed","attrs":{"anchor":{"type":"bible","version":"RNT1630","canonFrom":43001001,"canonTo":43001001}}},
            {"type":"verseEmbed","attrs":{"anchor":{"type":"work","workSlug":"katechismus","lang":"de","blockId":7,"charStart":0,"charEnd":40}}},
            {"type":"dossierEmbed","attrs":{"dossierId":"joh-1-1","lang":"de"}}
        ]});
        let d = model::create_document(&mut c, "note", None, "Embeds", &doc, &[]).unwrap();
        // Text that slipped into the database anyway (older build, manual edit) is dropped again.
        let mut raw = d.doc.clone();
        raw["content"][2]["attrs"]["text"] = json!("Im Anfang war das Wort");
        raw["content"][3]["content"] = json!([{"type":"text","text":"GEHEIMER WERKTEXT"}]);
        c.execute("UPDATE note_document SET doc_json = ?1 WHERE id = ?2", rusqlite::params![raw.to_string(), d.id]).unwrap();
        let mut st = state(&dir);
        sync(&c, &mut st).unwrap();
        let md = std::fs::read_to_string(dir.join("Embeds.md")).unwrap();
        assert!(md.contains("> Also hat Gott die Welt geliebt\n> — [Johannes 3,16 (LUT1912)](socinusstudio://ref/John.3.16?v=LUT1912)"), "{md}");
        // The Racovian NT is free since 2026-12-14: its text is written like Luther's.
        assert!(md.contains("> Im Anfang war das Wort\n> — [Johannes 1,1 (RNT1630)](socinusstudio://ref/John.1.1?v=RNT1630)"), "{md}");
        assert!(md.contains("socinusstudio://work/katechismus?lang=de#b7"));
        assert!(md.contains("socinusstudio://dossier/joh-1-1"));
        assert!(!md.contains("GEHEIM"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn sermons_and_studies_render_references() {
        let ctx_stems = HashMap::new();
        let ctx = Ctx { lang: Lang::En, stems: &ctx_stems };
        let row = DocRow { id: 1, kind: "sermon".into(), title: "Love".into(), created_at: 0, updated_at: 0, folder: String::new(), tags: vec![], uid: "0123456789abcdef".into() };
        let body = json!({"type":"sermon","passage":{"canonFrom":43003016,"canonTo":43003016},"version":"KJV","lang":"en","items":[
            {"id":"a","kind":"point","level":0,"text":"God loves","refs":[{"canonFrom":62004008,"canonTo":62004008}]},
            {"id":"b","kind":"illustration","level":1,"text":"A story","refs":[]}]});
        let md = render(&row, &body, &ctx);
        assert!(md.contains("# Love"));
        assert!(md.contains("**Passage:** [John 3:16](socinusstudio://ref/John.3.16)"), "{md}");
        assert!(md.contains("- **God loves** ([1 John 4:8](socinusstudio://ref/1John.4.8))"), "{md}");
        assert!(md.contains("  - *Illustration:* A story"));
    }

    #[test]
    fn temporary_files_never_follow_a_planted_link() {
        let dir = temp_dir("tmp-link");
        let outside = dir.join("outside.txt");
        std::fs::write(&outside, "untouched").unwrap();
        // The temporary name of earlier builds was predictable: a link planted there must not be
        // followed (the write would land in any file the user can write).
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, dir.join(format!(".Note.md.{}.tmp", std::process::id()))).unwrap();
        write_atomic(&dir.join("Note.md"), b"mirrored").unwrap();
        assert_eq!(std::fs::read_to_string(&outside).unwrap(), "untouched");
        assert_eq!(std::fs::read_to_string(dir.join("Note.md")).unwrap(), "mirrored");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_named_pipe_in_the_folder_never_blocks_the_mirror() {
        let dir = temp_dir("fifo");
        let pipe = dir.join("Pipe.md");
        let c_path = std::ffi::CString::new(pipe.to_string_lossy().as_bytes()).unwrap();
        // SAFETY: a valid C string; mkfifo only creates the node.
        assert_eq!(unsafe { libc::mkfifo(c_path.as_ptr(), 0o600) }, 0);
        let (tx, rx) = std::sync::mpsc::channel();
        let d = dir.clone();
        std::thread::spawn(move || {
            let mut c = open_memory().unwrap();
            model::create_document(&mut c, "note", None, "Pipe", &para(json!([{"type":"text","text":"x"}])), &[]).unwrap();
            let mut st = state(&d);
            let _ = tx.send(sync(&c, &mut st).map(|_| md_files(&d)));
        });
        let got = rx.recv_timeout(crate::budget::scaled(std::time::Duration::from_secs(10))).expect("the mirror hung on a named pipe");
        assert_eq!(got.unwrap(), vec!["Pipe (2).md", "Pipe.md"]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// QA 0.4.0 R2b-N6: code blocks are shown verbatim by Markdown viewers, so `<` stays `<` there
    /// (an `&lt;` would appear literally); outside them inline HTML is still neutralised.
    #[test]
    fn code_blocks_keep_angle_brackets() {
        let dir = temp_dir("code");
        let mut c = open_memory().unwrap();
        let doc = json!({"type":"doc","content":[
            {"type":"codeBlock","content":[{"type":"text","text":"if a < b {\n  <iframe>\n}"}]},
            {"type":"paragraph","content":[{"type":"text","text":"after <iframe>"}]}
        ]});
        model::create_document(&mut c, "note", None, "Code", &doc, &[]).unwrap();
        let mut st = state(&dir);
        sync(&c, &mut st).unwrap();
        let md = std::fs::read_to_string(dir.join("Code.md")).unwrap();
        assert!(md.contains("```\nif a < b {\n  <iframe>\n}\n```"), "{md}");
        assert!(md.contains("after &lt;iframe>"), "{md}");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// QA 0.4.0 R3-6: inline code and indented code blocks are shown verbatim too; wherever a
    /// viewer might read the text as anything but code, `<` is still escaped.
    #[test]
    fn inline_and_indented_code_keep_angle_brackets() {
        let e = escape_html_outside_code;
        assert_eq!(e("use `a<b` or ``x ` <y>`` but <i>"), "use `a<b` or ``x ` <y>`` but &lt;i>");
        assert_eq!(e("text\n\n    if a < b {\n\n    <iframe>\n\nafter <b>"), "text\n\n    if a < b {\n\n    <iframe>\n\nafter &lt;b>");
        // an unpaired backtick: no span at all
        assert_eq!(e("`a <x>"), "`a &lt;x>");
        // a span a viewer could open on the line before (one paragraph): escaped
        assert_eq!(e("a ` b\nc `<x>` d"), "a ` b\nc `&lt;x>` d");
        // an escaped backtick does not open a span
        assert_eq!(e("\\``a`<x>`"), "\\``a`&lt;x>`");
        // table pipes split cells before code spans; wiki links are the viewer's own syntax
        assert_eq!(e("| `a|<x>` |"), "| `a|&lt;x>` |");
        assert_eq!(e("[[`<x>`]]"), "[[`&lt;x>`]]");
        // indented lines continuing a paragraph or inside a list are no code block
        assert_eq!(e("text\n    <x>"), "text\n    &lt;x>");
        assert_eq!(e("- a\n\n    <x>"), "- a\n\n    &lt;x>");
        assert_eq!(e("1. a\n\nb\n\n    <x>"), "1. a\n\nb\n\n    <x>");
    }

    /// QA 0.4.0 R2b-N6: temporary files a failed write or a crash left behind are removed by the
    /// next run; files of other programs and young ones (a write in progress) stay.
    #[test]
    fn stale_temporary_files_are_removed() {
        let dir = temp_dir("tmp");
        let mut c = open_memory().unwrap();
        model::create_document(&mut c, "note", None, "Note", &para(json!([{"type":"text","text":"x"}])), &[]).unwrap();
        let hour_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(3600);
        for (name, body) in [(".Note.md.0123456789abcdef.tmp", "half"), (".Other.md.0123456789abcdef.tmp", "half"), (".keep.tmp", "foreign"), (".Young.md.0123456789abcdef.tmp", "in progress")] {
            std::fs::write(dir.join(name), body).unwrap();
            if !name.starts_with(".Young") {
                std::fs::File::options().write(true).open(dir.join(name)).unwrap().set_modified(hour_ago).unwrap();
            }
        }
        let mut st = state(&dir);
        sync(&c, &mut st).unwrap();
        assert!(!dir.join(".Note.md.0123456789abcdef.tmp").exists());
        assert!(!dir.join(".Other.md.0123456789abcdef.tmp").exists());
        assert!(dir.join(".keep.tmp").exists());
        assert!(dir.join(".Young.md.0123456789abcdef.tmp").exists(), "a write in progress stays");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn inline_html_and_bidi_controls_are_neutralised() {
        let dir = temp_dir("html");
        let mut c = open_memory().unwrap();
        model::create_document(&mut c, "note", None, "invoice\u{202E}fdp.md", &para(json!([{"type":"text","text":"see <iframe src=\"https://x\"></iframe> & <b>"}])), &[]).unwrap();
        let mut st = state(&dir);
        sync(&c, &mut st).unwrap();
        let files = md_files(&dir);
        assert_eq!(files.len(), 1);
        assert!(!files[0].contains('\u{202E}'), "{files:?}");
        let md = std::fs::read_to_string(dir.join(&files[0])).unwrap();
        assert!(md.contains("&lt;iframe") && !md.contains("<iframe") && !md.contains("<b>"), "{md}");
        assert!(!md.contains('\u{202E}'), "{md}");
        assert!(!file_stem("a\u{2066}b\u{200F}c").chars().any(is_bidi_control));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn files_with_long_front_matter_stay_ours() {
        let dir = temp_dir("marker");
        let mut c = open_memory().unwrap();
        // 50 long tags (the limit) put the marker of earlier builds beyond the first 4 KiB.
        let tags: Vec<String> = (0..50).map(|i| format!("{i:02}{}", "\u{20ac}".repeat(55))).collect();
        let d = model::create_document(&mut c, "note", None, "Tagged", &para(json!([{"type":"text","text":"x"}])), &tags).unwrap();
        let mut st = state(&dir);
        sync(&c, &mut st).unwrap();
        assert!(is_ours(&dir.join("Tagged.md")));
        // A file of an earlier build (marker after the tags) is still recognised.
        let old = std::fs::read_to_string(dir.join("Tagged.md")).unwrap();
        let studio = old.lines().find(|l| l.starts_with("studio:")).unwrap().to_string();
        let moved = old.replacen(&format!("{studio}\n"), "", 1).replacen("\n---\n\n", &format!("\n{studio}\n---\n\n"), 1);
        assert!(moved.find("\nstudio:").unwrap() > 4096);
        std::fs::write(dir.join("Tagged.md"), moved).unwrap();
        assert!(is_ours(&dir.join("Tagged.md")));
        // Renamed: the old file goes, no orphan stays behind.
        model::update_document(&mut c, d.id, "Renamed", &para(json!([{"type":"text","text":"x"}])), &tags).unwrap();
        sync(&c, &mut st).unwrap();
        assert_eq!(md_files(&dir), vec!["Renamed.md"]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn no_file_is_touched_while_the_database_is_locked() {
        let dir = temp_dir("lock");
        let mut c = open_memory().unwrap();
        for t in ["A", "B", "C"] {
            model::create_document(&mut c, "note", None, t, &para(json!([{"type":"text","text":t}])), &[]).unwrap();
        }
        let snapshot = |d: &Path| -> Vec<(String, u64)> {
            let mut v: Vec<(String, u64)> = std::fs::read_dir(d).unwrap().map(|e| e.unwrap()).map(|e| (e.file_name().to_string_lossy().into_owned(), e.metadata().unwrap().len())).collect();
            v.sort();
            v
        };
        let mut st = state(&dir);
        let mut sections = 0;
        let with = |f: &mut dyn FnMut(&Connection) -> Result<()>| -> Result<()> {
            sections += 1;
            let before = snapshot(&dir);
            let r = f(&c);
            assert_eq!(before, snapshot(&dir), "files changed while user.db was locked");
            r
        };
        let o = sync_with(with, &mut st).unwrap();
        assert_eq!(o.written, 3);
        assert_eq!(md_files(&dir), vec!["A.md", "B.md", "C.md"]);
        assert!(sections >= 1);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn missing_folder_is_an_error_and_writes_nothing() {
        let c = open_memory().unwrap();
        let mut st = state(Path::new("/nonexistent/sozzini-mirror"));
        assert!(sync(&c, &mut st).is_err());
    }
}
