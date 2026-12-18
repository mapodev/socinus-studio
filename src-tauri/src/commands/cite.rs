//! Citations of work quotes (L17, N32) and errata reports (N35).
//!
//! - `cite_work_quote`: one work block (or a character range of it) with everything a citation
//!   style needs (author, title, section, revision `source_commit`). The text goes through the
//!   export guard (`ExportKind::Copy`) and is capped at [`CITE_QUOTE_MAX_CHARS`].
//! - `errata_context`: the context of a reported error, at most [`ERRATA_CONTEXT_MAX`] characters
//!   around the words the reader names, also through the guard. The report itself (proposed fix,
//!   comment) is the reader's own text; it is sent only by the reader (mail or file).
//! - `cite_save_file`: writes a `.bib` entry or an errata report (`.json`/`.txt`) chosen in the
//!   save dialog; small files only, no protected text beyond the guarded context.
//! - `errata_open_mail`: opens a `mailto:` link in the mail program.
//!
//! Offsets are characters (Unicode scalar values), as in the export rule (`guard::policy`); for
//! text without characters outside the BMP they equal JavaScript string indices.

use std::path::PathBuf;

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use crate::commands::share::{cut_text, ExportCheck};
use crate::commands::blocking;
use crate::content::{ContentError, ContentStore, Db, Result};
use crate::guard::{block_text, check_export, ExportKind, ExportRequest, ExportSource};
use crate::AppState;

/// Longest work quote copied with a citation (characters); equals the per-section quote limit of
/// the export rule, which may grant less.
pub const CITE_QUOTE_MAX_CHARS: usize = crate::guard::PROTECTED_QUOTE_LIMIT;
/// Longest errata context (characters, without the ellipses the UI adds).
pub const ERRATA_CONTEXT_MAX: usize = 200;
/// Longest text the reader may name as wrong (characters).
pub const ERRATA_NEEDLE_MAX: usize = 200;
/// Largest file `cite_save_file` writes (bytes).
pub const CITE_FILE_MAX_BYTES: usize = 16 * 1024;
/// Longest `mailto:` link (characters; mail programs truncate beyond ~8,000).
pub const MAILTO_MAX: usize = 8_000;

/// Block types that carry quotable text.
const TEXT_BLOCKS: &str = "'p', 'h', 'quote', 'verse', 'list', 'argumentum', 'randnote', 'sprecher'";

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CiteWorkMeta {
    pub id: i64,
    pub slug: String,
    pub lang: String,
    pub title: String,
    pub author: Option<String>,
    pub year_orig: Option<i64>,
    /// Content revision of the work (commit of the translation sources), if the package has it.
    pub source_commit: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CiteSectionMeta {
    pub id: i64,
    pub slug: String,
    pub title: Option<String>,
}

/// A work block with its citation data (no text).
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CiteAnchor {
    pub work: CiteWorkMeta,
    pub section: CiteSectionMeta,
    pub block_id: i64,
    pub block_ordinal: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CiteWorkQuote {
    #[serde(flatten)]
    pub anchor: CiteAnchor,
    /// The granted text (cut at a word boundary with "…" when shortened).
    pub text: String,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ErrataContext {
    #[serde(flatten)]
    pub anchor: CiteAnchor,
    /// At most [`ERRATA_CONTEXT_MAX`] characters of the block around the named words.
    pub context: String,
    /// The context starts after / ends before the block's start / end (UI adds "…").
    pub cut_before: bool,
    pub cut_after: bool,
    /// Position of the named words in the block, if found: [start, end) in characters.
    pub start: Option<u32>,
    pub end: Option<u32>,
    /// The same position inside `context`, for highlighting.
    pub context_start: Option<u32>,
    pub context_end: Option<u32>,
}

fn source_commit(conn: &Connection, work_id: i64) -> Option<String> {
    // Older packages may lack the column: then no revision, not an error.
    conn.query_row("SELECT source_commit FROM work WHERE id = ?1", [work_id], |r| r.get::<_, Option<String>>(0))
        .ok()
        .flatten()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

/// Citation data of a block and its full text (the text never leaves Rust unguarded).
pub fn load_anchor(conn: &Connection, work_id: i64, block_id: i64) -> Result<(CiteAnchor, String)> {
    let row = conn
        .query_row(
            &format!(
                "SELECT b.json, b.ordinal, s.id, s.slug, s.title FROM block b JOIN section s ON s.id = b.section_id
                  WHERE b.id = ?1 AND s.work_id = ?2 AND b.type IN ({TEXT_BLOCKS})"
            ),
            params![block_id, work_id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    CiteSectionMeta { id: r.get(2)?, slug: r.get(3)?, title: r.get(4)? },
                ))
            },
        )
        .optional()?
        .ok_or_else(|| ContentError::Other(format!("no text block {block_id} in work {work_id}")))?;
    let (json, ordinal, section) = row;
    let work = conn.query_row(
        "SELECT id, slug, lang, title, author, year_orig FROM work WHERE id = ?1",
        [work_id],
        |r| {
            Ok(CiteWorkMeta {
                id: r.get(0)?,
                slug: r.get(1)?,
                lang: r.get(2)?,
                title: r.get(3)?,
                author: r.get(4)?,
                year_orig: r.get(5)?,
                source_commit: None,
            })
        },
    )?;
    let work = CiteWorkMeta { source_commit: source_commit(conn, work_id), ..work };
    Ok((CiteAnchor { work, section, block_id, block_ordinal: ordinal }, block_text(&json)))
}

/// Characters `[start, end)` of `text`.
fn slice_chars(text: &str, start: usize, end: usize) -> String {
    text.chars().skip(start).take(end.saturating_sub(start)).collect()
}

/// Asks the guard for `[start, end)` of one block and returns the granted range (characters).
fn granted_range(work_id: i64, block_id: i64, start: usize, end: usize, check: ExportCheck) -> Result<Option<(usize, usize, bool)>> {
    let request = ExportRequest {
        kind: ExportKind::Copy,
        sources: vec![ExportSource::Work { work_id, blocks: vec![(block_id, Some((start as u32, end as u32)))] }],
    };
    let grant = check(&request)?;
    let range = grant.sources.iter().find_map(|s| match s {
        ExportSource::Work { work_id: w, blocks } if *w == work_id => {
            blocks.iter().find(|(b, _)| *b == block_id).map(|(_, r)| r.map(|(s, e)| (s as usize, e as usize)).unwrap_or((start, end)))
        }
        _ => None,
    });
    Ok(range.map(|(s, e)| (s, e, grant.truncated || s != start || e != end)))
}

/// One block (or `[start, end)` of it) with its citation data, after the guard.
pub fn load_quote_with(conn: &Connection, work_id: i64, block_id: i64, range: Option<(u32, u32)>, check: ExportCheck) -> Result<CiteWorkQuote> {
    let (anchor, full) = load_anchor(conn, work_id, block_id)?;
    quote_from(anchor, full, range, check)
}

/// The guarded part of [`load_quote_with`], without a connection: the guard's check reads the
/// content itself and may wait for the shared counter file, so no pool connection is held meanwhile.
pub fn quote_from(anchor: CiteAnchor, full: String, range: Option<(u32, u32)>, check: ExportCheck) -> Result<CiteWorkQuote> {
    let (work_id, block_id) = (anchor.work.id, anchor.block_id);
    let len = full.chars().count();
    let (start, end) = match range {
        Some((s, e)) => {
            let e = (e as usize).min(len);
            ((s as usize).min(e), e)
        }
        None => (0, len),
    };
    if start == end {
        return Err(ContentError::Other("nothing to copy".into()));
    }
    let Some((gs, ge, reduced)) = granted_range(work_id, block_id, start, end, check)? else {
        return Err(ContentError::Other("nothing to copy".into()));
    };
    let granted = slice_chars(&full, gs, ge).trim().to_string();
    if granted.is_empty() {
        return Err(ContentError::Other("nothing to copy".into()));
    }
    let capped = granted.chars().count() > CITE_QUOTE_MAX_CHARS;
    let text = if capped { cut_text(&granted, CITE_QUOTE_MAX_CHARS) } else if reduced { format!("{granted}\u{00A0}…") } else { granted };
    Ok(CiteWorkQuote { anchor, text, truncated: reduced || capped })
}

#[tauri::command]
pub async fn cite_work_quote(state: State<'_, AppState>, work_id: i64, block_id: i64, start: Option<u32>, end: Option<u32>) -> Result<CiteWorkQuote> {
    let store = state.store()?;
    blocking(move || quote_in(&store, work_id, block_id, start.zip(end), &check_export)).await
}

/// [`load_quote_with`] on the Library pool, the connection released before the guard's check.
pub fn quote_in(store: &ContentStore, work_id: i64, block_id: i64, range: Option<(u32, u32)>, check: ExportCheck) -> Result<CiteWorkQuote> {
    let (anchor, full) = store.with(Db::Library, |c| load_anchor(c, work_id, block_id))?;
    quote_from(anchor, full, range, check)
}

// ---------------------------------------------------------------------------------------------
// Errata

/// Collapses runs of whitespace and trims; limits to [`ERRATA_NEEDLE_MAX`] characters.
pub fn normalize_needle(needle: &str) -> String {
    needle.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(ERRATA_NEEDLE_MAX).collect()
}

fn fold(c: char) -> char {
    c.to_lowercase().next().unwrap_or(c)
}

/// First occurrence of `needle` in `text` (characters), exact first, then ignoring case and
/// treating any whitespace run in the text as one space.
pub fn find_needle(text: &str, needle: &str) -> Option<(usize, usize)> {
    let hay: Vec<char> = text.chars().collect();
    let pat: Vec<char> = needle.chars().collect();
    if pat.is_empty() || pat.len() > hay.len() {
        return None;
    }
    for exact in [true, false] {
        for i in 0..hay.len() {
            let (mut h, mut p) = (i, 0);
            while p < pat.len() && h < hay.len() {
                let (a, b) = (hay[h], pat[p]);
                if b == ' ' && a.is_whitespace() {
                    while h < hay.len() && hay[h].is_whitespace() {
                        h += 1;
                    }
                    p += 1;
                    continue;
                }
                let same = if exact { a == b } else { fold(a) == fold(b) };
                if !same {
                    break;
                }
                h += 1;
                p += 1;
            }
            if p == pat.len() {
                return Some((i, h));
            }
        }
    }
    None
}

/// Window of at most `max` characters of a text of `len` characters around `hit` (or from the
/// start). The hit is centred; a hit longer than `max` keeps its start.
pub fn context_window(len: usize, hit: Option<(usize, usize)>, max: usize) -> (usize, usize) {
    if len <= max {
        return (0, len);
    }
    let Some((s, e)) = hit else { return (0, max) };
    if e - s >= max {
        return (s, s + max);
    }
    let pad = max - (e - s);
    let start = s.saturating_sub(pad / 2);
    let end = (start + max).min(len);
    (end - max, end)
}

/// Moves the window edges inward to word boundaries (never into the hit), so the context does
/// not start or end in the middle of a word.
fn trim_to_words(chars: &[char], (mut ws, mut we): (usize, usize), hit: Option<(usize, usize)>) -> (usize, usize) {
    let (hs, he) = hit.unwrap_or((we, ws));
    if ws > 0 && !chars[ws - 1].is_whitespace() {
        if let Some(sp) = (ws..hs.min(we)).find(|&i| chars[i].is_whitespace()) {
            ws = sp + 1;
        }
    }
    if we < chars.len() && !chars[we].is_whitespace() {
        if let Some(sp) = (he.max(ws)..we).rev().find(|&i| chars[i].is_whitespace()) {
            we = sp;
        }
    }
    (ws, we)
}

pub fn load_errata_with(conn: &Connection, work_id: i64, block_id: i64, needle: Option<&str>, check: ExportCheck) -> Result<ErrataContext> {
    let (anchor, full) = load_anchor(conn, work_id, block_id)?;
    errata_from(anchor, full, needle, check)
}

/// The guarded part of [`load_errata_with`], without a connection (see [`quote_from`]).
pub fn errata_from(anchor: CiteAnchor, full: String, needle: Option<&str>, check: ExportCheck) -> Result<ErrataContext> {
    let (work_id, block_id) = (anchor.work.id, anchor.block_id);
    let chars: Vec<char> = full.chars().collect();
    let needle = needle.map(normalize_needle).filter(|n| !n.is_empty());
    let hit = needle.as_deref().and_then(|n| find_needle(&full, n));
    let window = trim_to_words(&chars, context_window(chars.len(), hit, ERRATA_CONTEXT_MAX), hit);
    let Some((gs, ge, _)) = granted_range(work_id, block_id, window.0, window.1, check)? else {
        return Err(ContentError::Other("context not available".into()));
    };
    // Belt and braces: whatever the guard grants, never more than the errata limit.
    let ge = ge.min(gs + ERRATA_CONTEXT_MAX).min(chars.len());
    let context: String = chars[gs..ge].iter().collect();
    let inside = hit.filter(|(s, e)| *s >= gs && *e <= ge).map(|(s, e)| ((s - gs) as u32, (e - gs) as u32));
    Ok(ErrataContext {
        anchor,
        context,
        cut_before: gs > 0,
        cut_after: ge < chars.len(),
        start: hit.map(|h| h.0 as u32),
        end: hit.map(|h| h.1 as u32),
        context_start: inside.map(|r| r.0),
        context_end: inside.map(|r| r.1),
    })
}

#[tauri::command]
pub async fn errata_context(state: State<'_, AppState>, work_id: i64, block_id: i64, needle: Option<String>) -> Result<ErrataContext> {
    let store = state.store()?;
    blocking(move || errata_in(&store, work_id, block_id, needle.as_deref(), &check_export)).await
}

/// [`load_errata_with`] on the Library pool, the connection released before the guard's check.
pub fn errata_in(store: &ContentStore, work_id: i64, block_id: i64, needle: Option<&str>, check: ExportCheck) -> Result<ErrataContext> {
    let (anchor, full) = store.with(Db::Library, |c| load_anchor(c, work_id, block_id))?;
    errata_from(anchor, full, needle, check)
}

/// File kinds `cite_save_file` writes, with their extension and dialog label.
pub fn file_kind(kind: &str) -> Option<(&'static str, &'static str)> {
    match kind {
        "bib" => Some(("bib", "BibTeX")),
        "json" => Some(("json", "JSON")),
        "txt" => Some(("txt", "Text")),
        _ => None,
    }
}

/// File name without path separators or control characters, at most 80 characters.
pub fn safe_file_name(name: &str, ext: &str) -> String {
    let stem: String = name
        .chars()
        .map(|c| if c.is_control() || "/\\:*?\"<>|".contains(c) { '-' } else { c })
        .take(80)
        .collect::<String>()
        .trim()
        .trim_matches('.')
        .to_string();
    format!("{}.{ext}", if stem.is_empty() { "citation" } else { &stem })
}

/// Writes a `.bib` entry or an errata report to a file chosen in the save dialog; `None` if cancelled.
#[tauri::command]
pub async fn cite_save_file(app: AppHandle, kind: String, name: String, content: String) -> Result<Option<String>> {
    let (ext, label) = file_kind(&kind).ok_or_else(|| ContentError::Other(format!("unknown file kind {kind}")))?;
    if content.len() > CITE_FILE_MAX_BYTES {
        return Err(ContentError::Other("file too large".into()));
    }
    let file = safe_file_name(&name, ext);
    let picked = tauri::async_runtime::spawn_blocking(move || app.dialog().file().add_filter(label, &[ext]).set_file_name(file).blocking_save_file())
        .await
        .map_err(|e| ContentError::Other(format!("[task] {e}")))?;
    let Some(path) = picked else {
        return Ok(None);
    };
    let mut path: PathBuf = path.into_path().map_err(|e| ContentError::Other(e.to_string()))?;
    // A name typed without an extension gets one, but never replaces a file of that name: the
    // dialog confirmed overwriting only the name it showed (`[file-exists]`).
    let fresh = path.extension().is_none();
    if fresh {
        path.set_extension(ext);
    }
    crate::commands::blocking(move || {
        crate::commands::approved::write_target(&path, fresh, content.as_bytes(), || Ok(())).map_err(ContentError::Other)?;
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
}

/// A `mailto:` link the mail program may open: scheme, an address, no line breaks, bounded length.
pub fn valid_mailto(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("mailto:") else { return false };
    let address = rest.split('?').next().unwrap_or("");
    url.chars().count() <= MAILTO_MAX
        && !url.chars().any(|c| c.is_control() || c.is_whitespace())
        && address.contains('@')
        && !address.starts_with('@')
        && !address.ends_with('@')
}

#[tauri::command]
pub fn errata_open_mail(app: AppHandle, url: String) -> Result<()> {
    use tauri_plugin_opener::OpenerExt;
    if !valid_mailto(&url) {
        return Err(ContentError::Other("invalid mail link".into()));
    }
    app.opener().open_url(url, None::<&str>).map_err(|e| ContentError::Other(e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::guard::policy::{self, BlockInfo, Lookup, Whole};
    use crate::guard::ExportGrant;

    const LONG: &str = "Erster Satz des Absatzes über die Obrigkeit. ";

    fn db() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE work (id INTEGER PRIMARY KEY, slug TEXT, lang TEXT, title TEXT, author TEXT, year_orig INTEGER, edition TEXT, source_commit TEXT, status TEXT);
             CREATE TABLE section (id INTEGER PRIMARY KEY, work_id INTEGER, parent_id INTEGER, ordinal INTEGER, level INTEGER, slug TEXT, title TEXT);
             CREATE TABLE block (id INTEGER PRIMARY KEY, section_id INTEGER, ordinal INTEGER, type TEXT, json TEXT);
             INSERT INTO work VALUES (7, 'ueber-die-obrigkeit', 'de', 'Über die Obrigkeit', 'Fausto Sozzini', NULL, NULL, '8ad3cac7fbca55d03073c81556b23754085dfd78', 'fertig');
             INSERT INTO work VALUES (8, 'anonym', 'en', 'Anonymous Tract', NULL, 1609, NULL, '', 'fertig');
             INSERT INTO section VALUES (1, 7, NULL, 1, 1, 'kapitel-1', 'Kapitel 1');
             INSERT INTO section VALUES (2, 8, NULL, 1, 1, 'part-1', NULL);",
        )
        .unwrap();
        let blocks: [(i64, i64, &str, String); 5] = [
            (1, 1, "p", "Gott ist einer, und der Vater ist dieser eine Gott.".into()),
            (2, 1, "p", LONG.repeat(60)),
            (3, 1, "hr", String::new()),
            (4, 2, "p", "A short paragraph.".into()),
            (5, 1, "p", format!("{}Fehlerwort steht hier.{}", "a".repeat(300), " b".repeat(150))),
        ];
        for (id, section, kind, text) in blocks {
            c.execute(
                "INSERT INTO block VALUES (?1, ?2, ?1, ?3, ?4)",
                params![id, section, kind, serde_json::json!({ "text": text }).to_string()],
            )
            .unwrap();
        }
        c
    }

    fn pass(r: &ExportRequest) -> Result<ExportGrant> {
        Ok(ExportGrant { sources: r.sources.clone(), truncated: false, citation_required: true, citation: None, citations: Vec::new() })
    }

    /// Quote and errata context ask the guard with the Library connection released: on a
    /// one-connection pool another thread gets it during the check (the guard's own lookups take
    /// one; holding it meanwhile could deadlock the pool).
    #[test]
    fn guard_checks_run_with_the_connection_released() {
        let store = ContentStore::from_connections(std::path::Path::new("."), vec![(Db::Library, vec![db()])], false);
        let shared = &store;
        let free_during_check = |r: &ExportRequest| {
            let n: i64 = std::thread::scope(|s| {
                let (tx, rx) = std::sync::mpsc::channel();
                s.spawn(move || tx.send(shared.with(Db::Library, |c| Ok(c.query_row("SELECT count(*) FROM work", [], |r| r.get(0))?))).unwrap());
                rx.recv_timeout(crate::budget::scaled(std::time::Duration::from_secs(5))).expect("Library connection still held during the guard check")
            })?;
            assert_eq!(n, 2);
            pass(r)
        };
        assert_eq!(quote_in(&store, 7, 1, Some((0, 4)), &free_during_check).unwrap().text, "Gott");
        let e = errata_in(&store, 7, 5, Some("Fehlerwort"), &free_during_check).unwrap();
        assert!(e.context.contains("Fehlerwort"));
    }

    #[test]
    fn quote_carries_citation_data() {
        let c = db();
        let q = load_quote_with(&c, 7, 1, None, &pass).unwrap();
        assert_eq!(q.text, "Gott ist einer, und der Vater ist dieser eine Gott.");
        assert!(!q.truncated);
        assert_eq!(q.anchor.work.slug, "ueber-die-obrigkeit");
        assert_eq!(q.anchor.work.author.as_deref(), Some("Fausto Sozzini"));
        assert_eq!(q.anchor.work.source_commit.as_deref(), Some("8ad3cac7fbca55d03073c81556b23754085dfd78"));
        assert_eq!(q.anchor.section, CiteSectionMeta { id: 1, slug: "kapitel-1".into(), title: Some("Kapitel 1".into()) });
        assert_eq!(q.anchor.block_ordinal, 1);
        let v = serde_json::to_value(&q).unwrap();
        assert_eq!(v["work"]["sourceCommit"], "8ad3cac7fbca55d03073c81556b23754085dfd78");
        assert_eq!(v["blockId"], 1);
        // A range of the block.
        assert_eq!(load_quote_with(&c, 7, 1, Some((0, 4)), &pass).unwrap().text, "Gott");
        // Empty revision → none; other work's block, separators and empty ranges are refused.
        assert_eq!(load_quote_with(&c, 8, 4, None, &pass).unwrap().anchor.work.source_commit, None);
        assert!(load_quote_with(&c, 8, 1, None, &pass).is_err());
        assert!(load_quote_with(&c, 7, 3, None, &pass).is_err());
        assert!(load_quote_with(&c, 7, 1, Some((5, 5)), &pass).is_err());
    }

    #[test]
    fn quote_is_capped_at_the_quote_limit() {
        let c = db();
        let q = load_quote_with(&c, 7, 2, None, &pass).unwrap();
        assert!(q.truncated);
        assert!(q.text.chars().count() <= CITE_QUOTE_MAX_CHARS, "{}", q.text.chars().count());
        assert!(q.text.ends_with('…'));
    }

    /// The real export rule over a fake package: a long block is cut by the policy itself.
    struct Fake<'a>(&'a Connection);
    impl Lookup for Fake<'_> {
        fn block(&self, work_id: i64, block_id: i64) -> Option<BlockInfo> {
            load_anchor(self.0, work_id, block_id).ok().map(|(a, text)| BlockInfo { section_id: a.section.id, text })
        }
        fn work_citation(&self, _: i64, _: i64) -> Option<String> {
            Some("Fausto Sozzini, Über die Obrigkeit – Kapitel 1".into())
        }
        fn version_title(&self, _: &str) -> Option<String> {
            None
        }
        fn whole_len(&self, _: &Whole) -> Option<usize> {
            Some(1_000_000)
        }
    }

    #[test]
    fn guard_policy_limits_work_quotes() {
        let c = db();
        let fake = Fake(&c);
        let check = |r: &ExportRequest| policy::evaluate(r, &fake).map(|e| e.grant);
        let q = load_quote_with(&c, 7, 2, None, &check).unwrap();
        assert!(q.truncated);
        assert!(q.text.chars().count() <= policy::PROTECTED_QUOTE_LIMIT + 2, "{}", q.text.chars().count());
        // A short quote passes whole.
        let q = load_quote_with(&c, 7, 1, None, &check).unwrap();
        assert!(!q.truncated);
        // The guard denies → the error reaches the UI.
        let deny = |_: &ExportRequest| -> Result<ExportGrant> { Err(ContentError::Other("[export-pause:5] pause".into())) };
        assert!(load_quote_with(&c, 7, 1, None, &deny).unwrap_err().to_string().starts_with("[export-pause:5]"));
    }

    #[test]
    fn needle_search_and_windows() {
        assert_eq!(normalize_needle("  der   Vater \n ist "), "der Vater ist");
        assert_eq!(normalize_needle(&"x".repeat(500)).chars().count(), ERRATA_NEEDLE_MAX);
        let text = "Gott ist einer, und der  Vater ist dieser eine Gott.";
        assert_eq!(find_needle(text, "einer"), Some((9, 14)));
        assert_eq!(find_needle(text, "der Vater"), Some((20, 30)), "whitespace runs match one space");
        assert_eq!(find_needle(text, "GOTT."), Some((47, 52)), "case-insensitive fallback");
        assert_eq!(find_needle(text, "Sohn"), None);
        assert_eq!(find_needle("Über", "über"), Some((0, 4)));

        assert_eq!(context_window(50, Some((10, 20)), 200), (0, 50));
        assert_eq!(context_window(1000, None, 200), (0, 200));
        assert_eq!(context_window(1000, Some((500, 510)), 200), (405, 605));
        assert_eq!(context_window(1000, Some((5, 10)), 200), (0, 200));
        assert_eq!(context_window(1000, Some((990, 1000)), 200), (800, 1000));
        assert_eq!(context_window(1000, Some((100, 400)), 200), (100, 300));
    }

    #[test]
    fn errata_context_is_at_most_200_characters() {
        let c = db();
        let e = load_errata_with(&c, 7, 5, Some("Fehlerwort"), &pass).unwrap();
        assert!(e.context.chars().count() <= ERRATA_CONTEXT_MAX, "{}", e.context.chars().count());
        assert_eq!((e.start, e.end), (Some(300), Some(310)));
        let (cs, ce) = (e.context_start.unwrap() as usize, e.context_end.unwrap() as usize);
        assert_eq!(e.context.chars().skip(cs).take(ce - cs).collect::<String>(), "Fehlerwort");
        assert!(e.cut_before && e.cut_after);
        assert!(!e.context.ends_with(' ') && e.context.ends_with(" b"), "ends with a whole word: {:?}", e.context);
        assert_eq!(e.anchor.work.source_commit.as_deref(), Some("8ad3cac7fbca55d03073c81556b23754085dfd78"));

        // Without a needle (or not found): the start of the block, still ≤ 200.
        let e = load_errata_with(&c, 7, 2, None, &pass).unwrap();
        assert!(e.context.chars().count() <= ERRATA_CONTEXT_MAX);
        assert!(!e.cut_before && e.cut_after);
        assert_eq!(e.start, None);
        let e = load_errata_with(&c, 7, 2, Some("nicht vorhanden"), &pass).unwrap();
        assert!(e.context.chars().count() <= ERRATA_CONTEXT_MAX && e.start.is_none());

        // A needle longer than the limit: the context is still capped.
        let e = load_errata_with(&c, 7, 2, Some(&LONG.repeat(10)), &pass).unwrap();
        assert!(e.context.chars().count() <= ERRATA_CONTEXT_MAX);

        // A short block comes whole.
        let e = load_errata_with(&c, 7, 1, Some("Vater"), &pass).unwrap();
        assert_eq!(e.context, "Gott ist einer, und der Vater ist dieser eine Gott.");
        assert!(!e.cut_before && !e.cut_after);

        // Even a guard that grants more than asked cannot widen the context.
        let wide = |r: &ExportRequest| -> Result<ExportGrant> {
            let mut g = pass(r)?;
            g.sources = vec![ExportSource::Work { work_id: 7, blocks: vec![(2, Some((0, 2000)))] }];
            Ok(g)
        };
        let e = load_errata_with(&c, 7, 2, None, &wide).unwrap();
        assert_eq!(e.context.chars().count(), ERRATA_CONTEXT_MAX);
    }

    #[test]
    fn files_and_mail_links() {
        assert_eq!(file_kind("bib"), Some(("bib", "BibTeX")));
        assert_eq!(file_kind("exe"), None);
        assert_eq!(safe_file_name("Über/die: Obrigkeit", "bib"), "Über-die- Obrigkeit.bib");
        assert_eq!(safe_file_name("..", "txt"), "citation.txt");
        assert!(valid_mailto("mailto:errata@socinianism.com?subject=a&body=b%20c"));
        assert!(!valid_mailto("https://example.com"));
        assert!(!valid_mailto("mailto:?body=x"));
        assert!(!valid_mailto("mailto:errata@socinianism.com?body=a b"));
        assert!(!valid_mailto(&format!("mailto:a@b.c?body={}", "x".repeat(MAILTO_MAX))));
    }
}

#[cfg(all(test, has_material))]
mod content_tests {
    use super::*;

    /// The packaged library carries the revision of every work (N34/N35).
    #[test]
    fn package_has_source_commits() {
        let Some(dir) = crate::content::locate_content_dir(None) else { return };
        let store = crate::content::ContentStore::open(&dir).expect("open package");
        let (works, with_commit): (i64, i64) = store
            .with(Db::Library, |c| Ok(c.query_row("SELECT COUNT(*), COUNT(NULLIF(source_commit, '')) FROM work", [], |r| Ok((r.get(0)?, r.get(1)?)))?))
            .unwrap();
        eprintln!("{works} works, {with_commit} with source_commit");
        assert!(works > 0 && with_commit == works);
    }
}
