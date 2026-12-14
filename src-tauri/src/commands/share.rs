//! Share cards: protected text for cards and quotes, and writing the finished PNG.
//!
//! Free Bible text (LUT1912, KJV, BSB, ELB1905, PLBG, LXX) is read by the UI through `get_chapter`.
//! Protected text (RNT1630, works) only leaves through `share_protected`: the UI sends references, the
//! guard (`crate::guard::check_export`) decides what may go out, and only that text comes back, capped
//! at the share limits below (the guard may grant less, never more).

use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::commands::bible::version_id;
use crate::content::{ContentError, Db, Result};
use crate::guard::{check_export, ExportGrant, ExportKind, ExportRequest, ExportSource};
use crate::AppState;

/// Hard share limits for protected text, independent of the guard.
pub const SHARE_RNT_MAX_VERSES: usize = 12;
pub const SHARE_RNT_MAX_CHARS: usize = 1_500;
pub const SHARE_WORK_MAX_BLOCKS: usize = 12;
pub const SHARE_WORK_MAX_CHARS: usize = 1_200;
/// Largest PNG the app writes (bytes).
const MAX_PNG_BYTES: usize = 32 * 1024 * 1024;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkBlockRef {
    pub block_id: i64,
    /// Character range in the block's display text (UTF-16 units, as in the UI); whole block if absent.
    pub start: Option<u32>,
    pub end: Option<u32>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ShareProtectedRequest {
    /// Verses of one chapter of the Racovian New Testament.
    Rnt { book: i64, chapter: i64, verses: Vec<i64> },
    /// Passages of one work.
    Work { work_id: i64, blocks: Vec<WorkBlockRef> },
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ShareVerse {
    pub chapter: i64,
    pub verse: i64,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SharePart {
    pub text: String,
    /// Follows directly after the previous part (same section, next block).
    pub adjacent: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ShareWorkMeta {
    pub title: String,
    pub author: Option<String>,
    pub lang: String,
    /// Section title if all parts come from one section.
    pub section: Option<String>,
}

#[derive(Debug, Clone, Serialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ShareProtected {
    pub verses: Vec<ShareVerse>,
    pub parts: Vec<SharePart>,
    pub work: Option<ShareWorkMeta>,
    /// Shortened by the guard or the share limits (the UI shows a note).
    pub truncated: bool,
}

/// Substring by UTF-16 code units (the UI's string indices); out-of-range ends are clamped.
pub fn slice_utf16(text: &str, start: u32, end: u32) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    let end = (end as usize).min(units.len());
    let start = (start as usize).min(end);
    String::from_utf16_lossy(&units[start..end])
}

/// Cuts `text` to at most `limit` characters at a word boundary, with an ellipsis.
pub fn cut_text(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        return text.to_string();
    }
    let head: String = text.chars().take(limit.saturating_sub(1)).collect();
    let cut = match head.rfind(' ') {
        Some(i) if head[..i].chars().count() > limit / 2 => head[..i].to_string(),
        _ => head,
    };
    format!("{}\u{00A0}…", cut.trim_end())
}

/// Keeps whole verses while the total stays within `max_chars`; a first verse that is too long is cut.
pub fn cap_verses(mut verses: Vec<ShareVerse>, max_verses: usize, max_chars: usize) -> (Vec<ShareVerse>, bool) {
    let mut truncated = false;
    if verses.len() > max_verses {
        verses.truncate(max_verses);
        truncated = true;
    }
    let mut total = 0usize;
    let mut out = Vec::new();
    for mut v in verses {
        let len = v.text.chars().count();
        if total + len > max_chars {
            truncated = true;
            if out.is_empty() {
                v.text = cut_text(&v.text, max_chars);
                out.push(v);
            }
            break;
        }
        total += len;
        out.push(v);
    }
    (out, truncated)
}

/// Keeps parts while the total stays within `max_chars`; the part that crosses the limit is cut.
pub fn cap_parts(parts: Vec<SharePart>, max_chars: usize) -> (Vec<SharePart>, bool) {
    let mut total = 0usize;
    let mut out = Vec::new();
    for mut p in parts {
        let len = p.text.chars().count();
        if total + len > max_chars {
            let room = max_chars.saturating_sub(total);
            if room > 40 {
                p.text = cut_text(&p.text, room);
                out.push(p);
            }
            return (out, true);
        }
        total += len;
        out.push(p);
    }
    (out, false)
}

/// Export check used by the loaders; injectable so unit tests do not depend on the global guard state.
pub type ExportCheck<'a> = &'a dyn Fn(&ExportRequest) -> Result<ExportGrant>;

/// Racovian NT verses of one chapter, after the guard.
pub fn load_rnt(conn: &Connection, book: i64, chapter: i64, verses: &[i64]) -> Result<ShareProtected> {
    load_rnt_with(conn, book, chapter, verses, &check_export)
}

pub fn load_rnt_with(conn: &Connection, book: i64, chapter: i64, verses: &[i64], check: ExportCheck) -> Result<ShareProtected> {
    if verses.is_empty() {
        return Err(ContentError::Other("keine Verse gewählt".into()));
    }
    let vid = version_id(conn, "RNT1630")?;
    let mut stmt = conn.prepare_cached(
        "SELECT canon_id, local_verse, text FROM verse
          WHERE version_id = ?1 AND local_book = ?2 AND local_chapter = ?3 AND local_verse = ?4",
    )?;
    let mut rows: Vec<(i64, ShareVerse)> = Vec::new();
    for &verse in verses.iter().take(SHARE_RNT_MAX_VERSES * 4) {
        if let Some(row) = stmt
            .query_row(params![vid, book, chapter, verse], |r| {
                Ok((r.get::<_, i64>(0)?, ShareVerse { chapter, verse: r.get(1)?, text: r.get(2)? }))
            })
            .optional()?
        {
            rows.push(row);
        }
    }
    rows.sort_by_key(|(canon, _)| *canon);
    rows.dedup_by_key(|(canon, _)| *canon);
    let request = ExportRequest {
        kind: ExportKind::Share,
        sources: vec![ExportSource::Bible { version: "RNT1630".into(), canon_ids: rows.iter().map(|(c, _)| *c).collect() }],
    };
    let grant = check(&request)?;
    let mut allowed: Vec<i64> = Vec::new();
    for source in &grant.sources {
        if let ExportSource::Bible { canon_ids, .. } = source {
            allowed.extend(canon_ids);
        }
    }
    let found = rows.len();
    let granted: Vec<ShareVerse> = rows.into_iter().filter(|(c, _)| allowed.contains(c)).map(|(_, v)| v).collect();
    let reduced = granted.len() < found;
    let (verses, capped) = cap_verses(granted, SHARE_RNT_MAX_VERSES, SHARE_RNT_MAX_CHARS);
    Ok(ShareProtected { verses, truncated: grant.truncated || reduced || capped, ..Default::default() })
}

/// Passages of one work, after the guard.
pub fn load_work(conn: &Connection, work_id: i64, blocks: &[WorkBlockRef]) -> Result<ShareProtected> {
    load_work_with(conn, work_id, blocks, &check_export)
}

pub fn load_work_with(conn: &Connection, work_id: i64, blocks: &[WorkBlockRef], check: ExportCheck) -> Result<ShareProtected> {
    if blocks.is_empty() {
        return Err(ContentError::Other("keine Stellen gewählt".into()));
    }
    let mut requested: Vec<&WorkBlockRef> = blocks.iter().collect();
    let mut truncated = false;
    if requested.len() > SHARE_WORK_MAX_BLOCKS {
        requested.truncate(SHARE_WORK_MAX_BLOCKS);
        truncated = true;
    }
    let request = ExportRequest {
        kind: ExportKind::Share,
        sources: vec![ExportSource::Work {
            work_id,
            blocks: requested.iter().map(|b| (b.block_id, b.start.zip(b.end))).collect(),
        }],
    };
    let grant = check(&request)?;
    truncated |= grant.truncated;
    let mut granted: Vec<(i64, Option<(u32, u32)>)> = Vec::new();
    for source in &grant.sources {
        if let ExportSource::Work { work_id: w, blocks } = source {
            if *w == work_id {
                granted.extend(blocks.iter().cloned());
            }
        }
    }
    let mut stmt = conn.prepare_cached(
        "SELECT b.json, b.section_id, b.ordinal, s.title
           FROM block b JOIN section s ON s.id = b.section_id
          WHERE b.id = ?1 AND s.work_id = ?2 AND b.type IN ('p', 'quote', 'verse', 'argumentum')",
    )?;
    let mut parts: Vec<SharePart> = Vec::new();
    let mut previous: Option<(i64, i64)> = None;
    let mut sections: Vec<Option<String>> = Vec::new();
    for (block_id, range) in granted {
        let Some((json, section_id, ordinal, section_title)) = stmt
            .query_row(params![block_id, work_id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?, r.get::<_, Option<String>>(3)?))
            })
            .optional()?
        else {
            continue;
        };
        let value: serde_json::Value = serde_json::from_str(&json).map_err(|e| ContentError::Other(e.to_string()))?;
        let Some(full) = value.get("text").and_then(|t| t.as_str()) else { continue };
        let text = match range {
            Some((s, e)) => slice_utf16(full, s, e),
            None => full.to_string(),
        };
        let text = text.trim().to_string();
        if text.is_empty() {
            continue;
        }
        let adjacent = matches!(previous, Some((sec, ord)) if sec == section_id && ord + 1 == ordinal);
        previous = Some((section_id, ordinal));
        sections.push(section_title);
        parts.push(SharePart { text, adjacent });
    }
    let (parts, capped) = cap_parts(parts, SHARE_WORK_MAX_CHARS);
    if parts.is_empty() {
        return Err(ContentError::Other("nichts zu teilen".into()));
    }
    let (title, author, lang): (String, Option<String>, String) = conn.query_row(
        "SELECT title, author, lang FROM work WHERE id = ?1",
        [work_id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    sections.dedup();
    let section = if sections.len() == 1 { sections.pop().flatten() } else { None };
    Ok(ShareProtected {
        parts,
        work: Some(ShareWorkMeta { title, author, lang, section }),
        truncated: truncated || capped,
        ..Default::default()
    })
}

#[tauri::command]
pub fn share_protected(state: State<'_, AppState>, request: ShareProtectedRequest) -> Result<ShareProtected> {
    let store = state.store()?;
    store.with(Db::Library, |c| match &request {
        ShareProtectedRequest::Rnt { book, chapter, verses } => load_rnt(c, *book, *chapter, verses),
        ShareProtectedRequest::Work { work_id, blocks } => load_work(c, *work_id, blocks),
    })
}

/// Writes a finished PNG. Body: the PNG bytes; header `x-ticket`: a save ticket for a PNG
/// ([`crate::commands::approved::save_target`]), never a path.
#[tauri::command]
pub async fn share_write_png(request: tauri::ipc::Request<'_>) -> Result<u64> {
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else {
        return Err(ContentError::Other("PNG-Daten fehlen".into()));
    };
    let ticket = request.headers().get("x-ticket").and_then(|v| v.to_str().ok()).unwrap_or_default();
    let path = crate::commands::approved::SAVE_TICKETS.redeem(ticket, "png").ok_or_else(|| ContentError::Other("[save-ticket] choose the file again".into()))?;
    let data = data.to_vec();
    crate::commands::blocking(move || write_png(&path, &data)).await
}

/// Saves a chart SVG (word-study charts: counts and short labels only) to a file the user picks
/// in the save dialog, which Rust opens itself: the UI cannot name a path. The SVG must be inert
/// ([`check_svg`]). Returns the path, `None` if the dialog was cancelled.
#[tauri::command]
pub async fn share_save_svg(app: tauri::AppHandle, name: String, svg: String) -> Result<Option<String>> {
    use tauri_plugin_dialog::DialogExt;
    check_svg(&svg)?;
    let file = crate::commands::cite::safe_file_name(&name, "svg");
    let Some(path) = app.dialog().file().add_filter("SVG", &["svg"]).set_file_name(file).blocking_save_file() else {
        return Ok(None);
    };
    let mut path: std::path::PathBuf = path.into_path().map_err(|e| ContentError::Other(e.to_string()))?;
    if path.extension().is_none() {
        path.set_extension("svg");
    }
    write_svg(&path, &svg)?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

/// Largest SVG the app writes (bytes).
const MAX_SVG_BYTES: usize = 2 * 1024 * 1024;

/// An SVG document without active content: no scripts, embedded HTML or frames, no event-handler
/// attributes, no `javascript:` URLs. Chart SVGs never contain any of them, so anything else is
/// refused rather than cleaned.
pub fn check_svg(svg: &str) -> Result<()> {
    let head = svg.trim_start();
    if !(head.starts_with("<svg") || head.starts_with("<?xml")) || !svg.trim_end().ends_with("</svg>") {
        return Err(ContentError::Other("kein SVG-Bild".into()));
    }
    if svg.len() > MAX_SVG_BYTES {
        return Err(ContentError::Other("Bild zu groß".into()));
    }
    let lower = svg.to_ascii_lowercase();
    let active = ["<script", "<foreignobject", "<iframe", "<embed", "<object", "<!entity", "javascript:", "data:text/html"];
    if active.iter().any(|a| lower.contains(a)) || has_event_handler(&lower) {
        return Err(ContentError::Other("SVG mit aktivem Inhalt".into()));
    }
    Ok(())
}

/// An attribute `on<name>=` inside a tag (lower-case input).
fn has_event_handler(lower: &str) -> bool {
    let b = lower.as_bytes();
    let mut in_tag = false;
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'<' => in_tag = true,
            b'>' => in_tag = false,
            c if in_tag && c.is_ascii_whitespace() && b[i + 1..].starts_with(b"on") => {
                let mut j = i + 3;
                while j < b.len() && b[j].is_ascii_alphabetic() {
                    j += 1;
                }
                while j < b.len() && b[j].is_ascii_whitespace() {
                    j += 1;
                }
                if j > i + 3 && j < b.len() && b[j] == b'=' {
                    return true;
                }
            }
            _ => {}
        }
        i += 1;
    }
    false
}

pub fn write_svg(path: &Path, svg: &str) -> Result<u64> {
    check_svg(svg)?;
    let is_svg = path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("svg"));
    if !is_svg || !path.is_absolute() || path.is_dir() {
        return Err(ContentError::Other("Zielpfad muss eine .svg-Datei sein".into()));
    }
    if !path.parent().is_some_and(Path::is_dir) {
        return Err(ContentError::Other("Zielordner fehlt".into()));
    }
    std::fs::write(path, svg).map_err(|e| ContentError::Other(e.to_string()))?;
    Ok(svg.len() as u64)
}

pub fn write_png(path: &Path, data: &[u8]) -> Result<u64> {
    const SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    if data.len() < SIGNATURE.len() || data[..8] != SIGNATURE {
        return Err(ContentError::Other("kein PNG-Bild".into()));
    }
    if data.len() > MAX_PNG_BYTES {
        return Err(ContentError::Other("Bild zu groß".into()));
    }
    let is_png = path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("png"));
    if !is_png || !path.is_absolute() || path.is_dir() {
        return Err(ContentError::Other("Zielpfad muss eine .png-Datei sein".into()));
    }
    if !path.parent().is_some_and(Path::is_dir) {
        return Err(ContentError::Other("Zielordner fehlt".into()));
    }
    std::fs::write(path, data).map_err(|e| ContentError::Other(e.to_string()))?;
    Ok(data.len() as u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn svg_export_checks_path_and_content() {
        let dir = std::env::temp_dir().join(format!("svg-export-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let svg = r#"<svg xmlns="http://www.w3.org/2000/svg"></svg>"#;
        assert_eq!(write_svg(&dir.join("chart.svg"), svg).unwrap(), svg.len() as u64);
        assert!(write_svg(&dir.join("chart.png"), svg).is_err());
        assert!(write_svg(&dir.join("x.svg"), "<html></html>").is_err());
        assert!(write_svg(Path::new("relative.svg"), svg).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn svg_with_active_content_is_refused() {
        let chart = r##"<svg xmlns="http://www.w3.org/2000/svg" width="10"><title>λόγος – on the word</title><text x="1" font-family="Inter">onward = 3</text><path d="M0 0" fill="#123"/></svg>"##;
        assert!(check_svg(chart).is_ok(), "chart text may contain 'on' and '='");
        for bad in [
            r#"<svg><script>alert(1)</script></svg>"#,
            r#"<svg><SCRIPT href="x"/></svg>"#,
            r#"<svg onload="alert(1)"></svg>"#,
            r#"<svg><rect ONCLICK = "x"/></svg>"#,
            r#"<svg><a href="javascript:alert(1)"><text>x</text></a></svg>"#,
            r#"<svg><foreignObject><div>x</div></foreignObject></svg>"#,
            r#"<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x "y">]><svg></svg>"#,
        ] {
            assert!(check_svg(bad).is_err(), "{bad}");
        }
    }

    fn db() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE version (id INTEGER PRIMARY KEY, code TEXT UNIQUE, lang TEXT, title TEXT, license_text TEXT, attribution TEXT);
             CREATE TABLE verse (version_id INTEGER, local_book INTEGER, local_chapter INTEGER, local_verse INTEGER,
                                 canon_id INTEGER, text TEXT, tokens_json TEXT);
             CREATE TABLE work (id INTEGER PRIMARY KEY, title TEXT, author TEXT, lang TEXT);
             CREATE TABLE section (id INTEGER PRIMARY KEY, work_id INTEGER, title TEXT);
             CREATE TABLE block (id INTEGER PRIMARY KEY, section_id INTEGER, ordinal INTEGER, type TEXT, json TEXT);
             INSERT INTO version VALUES (1, 'RNT1630', 'de', 'RNT', '', '');
             INSERT INTO work VALUES (7, 'Über die Obrigkeit', 'Fausto Sozzini', 'de');
             INSERT INTO section VALUES (1, 7, 'Kapitel 1');",
        )
        .unwrap();
        for v in 1..=20 {
            c.execute(
                "INSERT INTO verse VALUES (1, 43, 1, ?1, ?2, ?3, '[]')",
                params![v, 43_001_000 + v, format!("Vers {v}")],
            )
            .unwrap();
        }
        for (i, text) in ["Erster Absatz.", "Zweiter Absatz.", "Dritter Absatz."].iter().enumerate() {
            c.execute(
                "INSERT INTO block VALUES (?1, 1, ?2, 'p', ?3)",
                params![i as i64 + 1, i as i64 + 1, format!("{{\"text\":\"{text}\"}}")],
            )
            .unwrap();
        }
        c
    }

    #[test]
    fn slices_by_utf16_units() {
        assert_eq!(slice_utf16("Gött liebt", 0, 4), "Gött");
        assert_eq!(slice_utf16("abc", 1, 99), "bc");
        assert_eq!(slice_utf16("abc", 5, 9), "");
    }

    #[test]
    fn cuts_at_word_boundary() {
        let t = "eins zwei drei vier fünf sechs";
        let c = cut_text(t, 20);
        assert!(c.ends_with('…'));
        assert!(c.chars().count() <= 20);
        assert_eq!(cut_text("kurz", 20), "kurz");
    }

    #[test]
    fn caps_verses_and_parts() {
        let verses: Vec<ShareVerse> = (1..=20).map(|v| ShareVerse { chapter: 1, verse: v, text: "x".repeat(10) }).collect();
        let (out, cut) = cap_verses(verses, 12, 1500);
        assert_eq!(out.len(), 12);
        assert!(cut);
        let long = vec![ShareVerse { chapter: 1, verse: 1, text: "wort ".repeat(500) }];
        let (out, cut) = cap_verses(long, 12, 100);
        assert_eq!(out.len(), 1);
        assert!(out[0].text.chars().count() <= 100 && cut);
        let parts = vec![SharePart { text: "a ".repeat(400), adjacent: false }, SharePart { text: "b ".repeat(400), adjacent: false }];
        let (out, cut) = cap_parts(parts, 1200);
        assert!(cut);
        let total: usize = out.iter().map(|p| p.text.chars().count()).sum();
        assert!(total <= 1200);
    }

    /// Pass-through guard: these tests check the share limits, not the guard policy.
    fn pass(r: &ExportRequest) -> Result<ExportGrant> {
        Ok(ExportGrant { sources: r.sources.clone(), truncated: false, citation_required: true, citation: None, citations: Vec::new() })
    }

    fn load_rnt(c: &Connection, b: i64, ch: i64, v: &[i64]) -> Result<ShareProtected> {
        load_rnt_with(c, b, ch, v, &pass)
    }

    fn load_work(c: &Connection, w: i64, blocks: &[WorkBlockRef]) -> Result<ShareProtected> {
        load_work_with(c, w, blocks, &pass)
    }

    #[test]
    fn loads_rnt_verses_capped() {
        let c = db();
        let r = load_rnt(&c, 43, 1, &(1..=20).collect::<Vec<_>>()).unwrap();
        assert_eq!(r.verses.len(), SHARE_RNT_MAX_VERSES);
        assert!(r.truncated);
        let r = load_rnt(&c, 43, 1, &[3, 1]).unwrap();
        assert_eq!(r.verses.iter().map(|v| v.verse).collect::<Vec<_>>(), vec![1, 3]);
        assert!(!r.truncated);
        assert!(load_rnt(&c, 43, 1, &[]).is_err());
    }

    #[test]
    fn loads_work_parts_with_adjacency() {
        let c = db();
        let blocks = vec![
            WorkBlockRef { block_id: 1, start: Some(0), end: Some(6) },
            WorkBlockRef { block_id: 2, start: None, end: None },
            WorkBlockRef { block_id: 99, start: None, end: None },
        ];
        let r = load_work(&c, 7, &blocks).unwrap();
        assert_eq!(r.parts.len(), 2);
        assert_eq!(r.parts[0].text, "Erster");
        assert!(r.parts[1].adjacent);
        let meta = r.work.unwrap();
        assert_eq!(meta.title, "Über die Obrigkeit");
        assert_eq!(meta.section.as_deref(), Some("Kapitel 1"));
        // A block of another work is not delivered.
        assert!(load_work(&c, 8, &[WorkBlockRef { block_id: 1, start: None, end: None }]).is_err());
    }

    #[test]
    fn writes_only_png_files() {
        let dir = std::env::temp_dir();
        let mut png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        png.extend_from_slice(&[0; 16]);
        let ok = dir.join("sozzini-share-test.png");
        assert_eq!(write_png(&ok, &png).unwrap(), png.len() as u64);
        let _ = std::fs::remove_file(&ok);
        assert!(write_png(&dir.join("x.txt"), &png).is_err());
        assert!(write_png(&dir.join("x.png"), b"nope").is_err());
        assert!(write_png(Path::new("relative.png"), &png).is_err());
    }
}
