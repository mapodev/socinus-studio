//! Share cards: protected text for cards and quotes, and writing the finished PNG.
//!
//! Bible text (every edition is free, the Racovian NT 1630 too since 2026-12-14) is read by the UI
//! through `get_chapter`. Protected text (works) only leaves through `share_protected`: the UI sends references, the
//! guard (`crate::guard::check_export`) decides what may go out, and only that text comes back, capped
//! at the share limits below (the guard may grant less, never more).

use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::content::{ContentError, Db, Result};
use crate::guard::{check_export_once, ExportGrant, ExportKind, ExportRequest, ExportSource};
use crate::AppState;

/// Hard share limits for protected work text, independent of the guard.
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
    /// Passages of one work.
    Work { work_id: i64, blocks: Vec<WorkBlockRef> },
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

/// A requested block as it will be shown, before the guard decides.
struct Prepared {
    block_id: i64,
    full: String,
    /// Range asked from the guard (UTF-16 units of `full`, whitespace at both ends left out).
    range: (u32, u32),
    /// Cut here to the share limit (the shown text ends with an ellipsis).
    cut: bool,
    section_id: i64,
    ordinal: i64,
    section_title: Option<String>,
}

/// UTF-16 length of a string (the unit of share ranges).
fn utf16_len(text: &str) -> u32 {
    text.encode_utf16().count() as u32
}

/// What a share of one work will show, read before the guard decides ([`prepare_work`]).
pub struct PreparedShare {
    work_id: i64,
    blocks: Vec<Prepared>,
    truncated: bool,
    /// Title, author and language of the work.
    meta: (String, Option<String>, String),
}

/// Passages of one work, after the guard.
pub fn load_work_with(conn: &Connection, work_id: i64, blocks: &[WorkBlockRef], check: ExportCheck) -> Result<ShareProtected> {
    share_from(prepare_work(conn, work_id, blocks)?, check)
}

/// Passages of one work from the Library pool, after the guard. The connection is released before
/// the guard's check: that check reads the content itself and may wait for the shared counter file.
pub fn share_work(store: &crate::content::ContentStore, work_id: i64, blocks: &[WorkBlockRef], check: ExportCheck) -> Result<ShareProtected> {
    let prepared = store.with(Db::Library, |c| prepare_work(c, work_id, blocks))?;
    share_from(prepared, check)
}

/// Reads the requested blocks and the work's metadata (all the database work of a share).
pub fn prepare_work(conn: &Connection, work_id: i64, blocks: &[WorkBlockRef]) -> Result<PreparedShare> {
    if blocks.is_empty() {
        return Err(ContentError::Other("keine Stellen gewählt".into()));
    }
    let mut requested: Vec<&WorkBlockRef> = blocks.iter().collect();
    let mut truncated = false;
    if requested.len() > SHARE_WORK_MAX_BLOCKS {
        requested.truncate(SHARE_WORK_MAX_BLOCKS);
        truncated = true;
    }
    // What the card will show, before asking the guard: only text blocks, whitespace trimmed, and
    // no more than the share limit in total. The guard is asked (and counts) only for that, never
    // for whole blocks that would be cut away afterwards.
    let mut stmt = conn.prepare_cached(
        "SELECT b.json, b.section_id, b.ordinal, s.title
           FROM block b JOIN section s ON s.id = b.section_id
          WHERE b.id = ?1 AND s.work_id = ?2 AND b.type IN ('p', 'quote', 'verse', 'argumentum')",
    )?;
    let mut prepared: Vec<Prepared> = Vec::new();
    let mut total = 0usize;
    for b in &requested {
        let Some((json, section_id, ordinal, section_title)) = stmt
            .query_row(params![b.block_id, work_id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?, r.get::<_, Option<String>>(3)?))
            })
            .optional()?
        else {
            continue;
        };
        let value: serde_json::Value = serde_json::from_str(&json).map_err(|e| ContentError::Other(e.to_string()))?;
        let Some(full) = value.get("text").and_then(|t| t.as_str()) else { continue };
        let len = utf16_len(full);
        let end = b.end.unwrap_or(len).min(len);
        let start = b.start.unwrap_or(0).min(end);
        let slice = slice_utf16(full, start, end);
        let shown = slice.trim();
        if shown.is_empty() {
            continue;
        }
        // Leave the whitespace at both ends out of the range.
        let start = start + utf16_len(&slice[..slice.len() - slice.trim_start().len()]);
        let chars = shown.chars().count();
        let room = SHARE_WORK_MAX_CHARS.saturating_sub(total);
        let (end, cut) = if chars <= room {
            (start + utf16_len(shown), false)
        } else if room > 40 {
            // Cut at a word boundary; the range ends where the kept words end.
            let kept = cut_text(shown, room);
            let kept = kept.trim_end_matches('…').trim_end_matches('\u{00A0}');
            (start + utf16_len(kept), true)
        } else {
            truncated = true;
            break;
        };
        total += chars.min(room);
        prepared.push(Prepared { block_id: b.block_id, full: full.to_string(), range: (start, end), cut, section_id, ordinal, section_title });
        if cut {
            truncated = true;
            break;
        }
    }
    if prepared.is_empty() {
        return Err(ContentError::Other("nichts zu teilen".into()));
    }
    let meta = conn.query_row("SELECT title, author, lang FROM work WHERE id = ?1", [work_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
    Ok(PreparedShare { work_id, blocks: prepared, truncated, meta })
}

/// The guarded part of a share, without a connection: asks the guard for the prepared ranges and
/// keeps only what it grants.
pub fn share_from(share: PreparedShare, check: ExportCheck) -> Result<ShareProtected> {
    let PreparedShare { work_id, blocks: prepared, mut truncated, meta: (title, author, lang) } = share;
    let request = ExportRequest {
        kind: ExportKind::Share,
        sources: vec![ExportSource::Work { work_id, blocks: prepared.iter().map(|p| (p.block_id, Some(p.range))).collect() }],
    };
    let grant = check(&request)?;
    truncated |= grant.truncated;
    // Granted ranges per block, in request order (a block may be asked twice).
    let mut granted: Vec<(i64, Option<(u32, u32)>)> = Vec::new();
    for source in &grant.sources {
        if let ExportSource::Work { work_id: w, blocks } = source {
            if *w == work_id {
                granted.extend(blocks.iter().cloned());
            }
        }
    }
    let mut parts: Vec<SharePart> = Vec::new();
    let mut previous: Option<(i64, i64)> = None;
    let mut sections: Vec<Option<String>> = Vec::new();
    for p in prepared {
        let Some(i) = granted.iter().position(|(b, r)| *b == p.block_id && r.is_none_or(|(s, _)| s == p.range.0)) else {
            truncated = true;
            continue;
        };
        let (_, range) = granted.remove(i);
        let (s, e) = range.map_or(p.range, |(s, e)| (s.max(p.range.0), e.min(p.range.1)));
        let guard_cut = e < p.range.1;
        let text = slice_utf16(&p.full, s, e).trim().to_string();
        if text.is_empty() {
            continue;
        }
        let text = if p.cut || guard_cut { format!("{text}\u{00A0}…") } else { text };
        let adjacent = matches!(previous, Some((sec, ord)) if sec == p.section_id && ord + 1 == p.ordinal);
        previous = Some((p.section_id, p.ordinal));
        sections.push(p.section_title);
        parts.push(SharePart { text, adjacent });
    }
    let (parts, capped) = cap_parts(parts, SHARE_WORK_MAX_CHARS);
    if parts.is_empty() {
        return Err(ContentError::Other("nichts zu teilen".into()));
    }
    sections.dedup();
    let section = if sections.len() == 1 { sections.pop().flatten() } else { None };
    Ok(ShareProtected {
        parts,
        work: Some(ShareWorkMeta { title, author, lang, section }),
        truncated: truncated || capped,
        ..Default::default()
    })
}

/// Key of a share selection (work, blocks and ranges) for [`check_share`].
fn share_key(request: &ExportRequest) -> String {
    use std::fmt::Write as _;
    let mut key = String::from("share");
    for source in &request.sources {
        if let ExportSource::Work { work_id, blocks } = source {
            let _ = write!(key, ":{work_id}");
            for (block, range) in blocks {
                match range {
                    Some((s, e)) => {
                        let _ = write!(key, ",{block}@{s}-{e}");
                    }
                    None => {
                        let _ = write!(key, ",{block}");
                    }
                }
            }
        }
    }
    key
}

/// The share panel shows a selection again whenever it mounts (a restored layout, another
/// language): the rule applies every time, the units count once per selection and hour.
fn check_share(request: &ExportRequest) -> Result<ExportGrant> {
    check_export_once(request, &share_key(request))
}

/// Protected work text for a share card or quote, after the guard. Runs on the blocking pool: the
/// guard's check reads the content and the shared counter file.
#[tauri::command]
pub async fn share_protected(state: State<'_, AppState>, request: ShareProtectedRequest) -> Result<ShareProtected> {
    let store = state.store()?;
    crate::commands::blocking(move || {
        match &request {
            ShareProtectedRequest::Work { work_id, blocks } => share_work(&store, *work_id, blocks, &check_share),
        }
    })
    .await
}

/// Writes a finished PNG. Body: the PNG bytes; header `x-ticket`: a save ticket for a PNG
/// ([`crate::commands::approved::save_target`]), never a path.
#[tauri::command]
pub async fn share_write_png(request: tauri::ipc::Request<'_>) -> Result<u64> {
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else {
        return Err(ContentError::Other("PNG-Daten fehlen".into()));
    };
    // The image is checked before the ticket is used: bad data does not cost the chosen file.
    check_png(data)?;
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
    let picked = tauri::async_runtime::spawn_blocking(move || app.dialog().file().add_filter("SVG", &["svg"]).set_file_name(file).blocking_save_file())
        .await
        .map_err(|e| ContentError::Other(format!("[task] {e}")))?;
    let Some(path) = picked else {
        return Ok(None);
    };
    let path: std::path::PathBuf = path.into_path().map_err(|e| ContentError::Other(e.to_string()))?;
    // A name typed without `.svg` gets it, but never replaces a file of that name (`[file-exists]`).
    let (path, fresh) = crate::commands::approved::with_extension(path, "svg");
    crate::commands::blocking(move || {
        write_svg_to(&path, &svg, fresh)?;
        Ok(path.to_string_lossy().into_owned())
    })
    .await
    .map(Some)
}

/// A PNG image within [`MAX_PNG_BYTES`].
fn check_png(data: &[u8]) -> Result<()> {
    const SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    if data.len() < SIGNATURE.len() || data[..8] != SIGNATURE {
        return Err(ContentError::Other("kein PNG-Bild".into()));
    }
    if data.len() > MAX_PNG_BYTES {
        return Err(ContentError::Other("Bild zu groß".into()));
    }
    Ok(())
}

/// Largest SVG the app writes (bytes).
const MAX_SVG_BYTES: usize = 2 * 1024 * 1024;
/// Most text characters of a chart SVG ([`text_chars`]: visible text, letters in attribute values,
/// comments): a title, labels and counts. More is not a chart, and this command must not become a
/// way to write long texts to disk.
pub const MAX_SVG_TEXT_CHARS: usize = 8_000;

/// An inert chart SVG: no scripts, embedded HTML or frames, no event-handler attributes, no link
/// or reference that leaves the document (every `href` and `url(…)` points at a `#fragment`, so
/// entity-encoded `javascript&#58;` or external images are refused too), no style imports, and at
/// most [`MAX_SVG_TEXT_CHARS`] characters of text. Chart SVGs never contain any of them, so
/// anything else is refused rather than cleaned.
pub fn check_svg(svg: &str) -> Result<()> {
    let head = svg.trim_start();
    if !(head.starts_with("<svg") || head.starts_with("<?xml")) || !svg.trim_end().ends_with("</svg>") {
        return Err(ContentError::Other("kein SVG-Bild".into()));
    }
    if svg.len() > MAX_SVG_BYTES {
        return Err(ContentError::Other("Bild zu groß".into()));
    }
    let lower = svg.to_ascii_lowercase();
    let active = ["<script", "<foreignobject", "<iframe", "<embed", "<object", "<!entity", "javascript:", "data:text/html", "@import"];
    if active.iter().any(|a| lower.contains(a)) || has_event_handler(&lower) || has_outside_reference(&lower) {
        return Err(ContentError::Other("SVG mit aktivem Inhalt".into()));
    }
    if text_chars(svg) > MAX_SVG_TEXT_CHARS {
        return Err(ContentError::Other("SVG mit zu viel Text".into()));
    }
    Ok(())
}

/// A `href=` or `url(` whose target is not a `#fragment` of the document (lower-case input).
fn has_outside_reference(lower: &str) -> bool {
    let target = |rest: &str| -> bool {
        let value = rest.trim_start().trim_start_matches(['"', '\'']).trim_start();
        !value.starts_with('#')
    };
    let href = lower.match_indices("href").any(|(i, m)| {
        let rest = lower[i + m.len()..].trim_start();
        rest.strip_prefix('=').is_some_and(target)
    });
    href || lower.match_indices("url(").any(|(i, m)| target(&lower[i + m.len()..]))
}

/// Characters of text an SVG carries: non-whitespace characters outside tags and inside comments
/// or CDATA, plus the letters of attribute values (quoted or not). Text hidden in attributes
/// (`aria-label="…"`, `data-x="…"`) counts like visible text; only the drawing commands of path
/// data (`d`, `points`) and the names of elements and attributes are not text.
fn text_chars(svg: &str) -> usize {
    let text = |s: &str| s.chars().filter(|c| !c.is_whitespace()).count();
    let mut count = 0;
    let mut rest = svg;
    while let Some(lt) = rest.find('<') {
        count += text(&rest[..lt]);
        rest = &rest[lt..];
        let raw = [("<!--", "-->"), ("<![CDATA[", "]]>")].into_iter().find(|(open, _)| rest.starts_with(open));
        if let Some((open, close)) = raw {
            let body = &rest[open.len()..];
            let end = body.find(close).unwrap_or(body.len());
            count += text(&body[..end]);
            rest = body.get(end + close.len()..).unwrap_or("");
            continue;
        }
        let (len, letters) = tag_letters(rest);
        count += letters;
        rest = &rest[len..];
    }
    count + text(rest)
}

/// Length of the tag at the start of `tag` (through its `>`) and the letters of its attribute values.
fn tag_letters(tag: &str) -> (usize, usize) {
    // Drawing commands of SVG path data: letters there are geometry, not text.
    let path_command = |c: char| "MmLlHhVvCcSsQqTtAaZzEe".contains(c);
    let mut letters = 0;
    let mut name = String::new();
    let mut name_done = false;
    let mut after_equals = false;
    // In a value: its closing quote (`None`: unquoted) and whether it is path data.
    let mut value: Option<(Option<char>, bool)> = None;
    for (i, c) in tag.char_indices().skip(1) {
        if let Some((quote, path)) = value {
            let ends = match quote {
                Some(q) => c == q,
                None => c.is_whitespace() || c == '>' || c == '/',
            };
            if ends {
                value = None;
                name.clear();
                name_done = false;
                if quote.is_none() && c == '>' {
                    return (i + 1, letters);
                }
            } else if c.is_alphabetic() && !(path && path_command(c)) {
                letters += 1;
            }
            continue;
        }
        match c {
            '>' => return (i + 1, letters),
            '=' => after_equals = true,
            c if c.is_whitespace() => name_done = !name.is_empty(),
            c if after_equals => {
                after_equals = false;
                let path = matches!(name.as_str(), "d" | "points");
                if c == '"' || c == '\'' {
                    value = Some((Some(c), path));
                } else {
                    value = Some((None, path));
                    if c.is_alphabetic() && !(path && path_command(c)) {
                        letters += 1;
                    }
                }
            }
            c => {
                if name_done {
                    name.clear();
                    name_done = false;
                }
                name.push(c.to_ascii_lowercase());
            }
        }
    }
    (tag.len(), letters)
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
    write_svg_to(path, svg, false)
}

/// Writes a checked SVG; a `fresh` name (extension added) is created, never replaced.
fn write_svg_to(path: &Path, svg: &str, fresh: bool) -> Result<u64> {
    check_svg(svg)?;
    let is_svg = path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("svg"));
    if !is_svg || !path.is_absolute() || path.is_dir() {
        return Err(ContentError::Other("Zielpfad muss eine .svg-Datei sein".into()));
    }
    if !path.parent().is_some_and(Path::is_dir) {
        return Err(ContentError::Other("Zielordner fehlt".into()));
    }
    crate::commands::approved::write_target(path, fresh, svg.as_bytes(), || Ok(())).map_err(ContentError::Other)?;
    Ok(svg.len() as u64)
}

pub fn write_png(path: &Path, data: &[u8]) -> Result<u64> {
    check_png(data)?;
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

    /// A share selection shown again (a remount, another UI language) has the same key, so the
    /// guard counts it once per hour; another range or block is another selection.
    #[test]
    fn a_share_selection_has_a_stable_key() {
        let req = |blocks: Vec<(i64, Option<(u32, u32)>)>| ExportRequest { kind: ExportKind::Share, sources: vec![ExportSource::Work { work_id: 7, blocks }] };
        let a = req(vec![(1, Some((0, 40))), (2, None)]);
        assert_eq!(share_key(&a), share_key(&req(vec![(1, Some((0, 40))), (2, None)])));
        assert_eq!(share_key(&a), "share:7,1@0-40,2");
        assert_ne!(share_key(&a), share_key(&req(vec![(1, Some((0, 41))), (2, None)])));
        assert_ne!(share_key(&a), share_key(&req(vec![(1, Some((0, 40)))])));
    }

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
            r#"<svg><a href="javascript&#58;alert(1)"><text>x</text></a></svg>"#,
            r#"<svg><a xlink:href = 'java&#x73;cript:x'><text>x</text></a></svg>"#,
            r#"<svg><image href="https://example.org/track.png"/></svg>"#,
            r#"<svg><rect fill="url(https://example.org/x)"/></svg>"#,
            r#"<svg><style>@import "https://example.org/x.css";</style></svg>"#,
        ] {
            assert!(check_svg(bad).is_err(), "{bad}");
        }
        // References inside the document stay allowed.
        assert!(check_svg(r##"<svg><defs><linearGradient id="g"/></defs><rect fill="url(#g)"/><use href="#g"/></svg>"##).is_ok());
    }

    /// A chart carries a title, labels and counts; a long text is refused.
    #[test]
    fn svg_text_is_bounded() {
        let chart = format!("<svg><text>{}</text></svg>", "λόγος ".repeat(100));
        assert!(check_svg(&chart).is_ok());
        let book = format!("<svg><text>{}</text></svg>", "x".repeat(MAX_SVG_TEXT_CHARS + 1));
        assert!(check_svg(&book).is_err());
        // Text hidden in attribute values, unquoted values or comments counts as well.
        let words = "verbum ".repeat(MAX_SVG_TEXT_CHARS / 5);
        for hidden in [
            format!(r#"<svg><g aria-label="{words}"></g></svg>"#),
            format!("<svg><path data-x='{words}' d=\"M0 0\"/></svg>"),
            format!("<svg><g data-x={}></g></svg>", "x".repeat(MAX_SVG_TEXT_CHARS + 1)),
            format!("<svg><!-- {words} --></svg>"),
            format!("<svg><text><![CDATA[{words}]]></text></svg>"),
        ] {
            assert!(check_svg(&hidden).is_err(), "{}", &hidden[..40]);
        }
    }

    /// A real chart passes: path data with many drawing commands, colours, fonts and labels.
    #[test]
    fn chart_svgs_stay_within_the_text_bound() {
        let arc = "M 300 100 A 120 120 0 0 1 404 160 L 360 185 A 70 70 0 0 0 300 150 Z ".repeat(40);
        let mut svg = String::from(r#"<svg xmlns="http://www.w3.org/2000/svg" width="720" height="900" font-family="Inter, system-ui, sans-serif">"#);
        svg.push_str(r#"<rect width="100%" height="100%" fill="rgb(250, 248, 243)"/>"#);
        for i in 0..40 {
            svg.push_str(&format!(r##"<path d="{arc}" fill="#a3b4c5" fill-rule="evenodd"/>"##));
            svg.push_str(&format!(r#"<text x="400" y="{i}" font-size="13" text-anchor="end" fill="currentColor">Römerbrief {i}</text>"#));
        }
        svg.push_str("</svg>");
        assert!(text_chars(&svg) < MAX_SVG_TEXT_CHARS / 2, "{}", text_chars(&svg));
        assert!(check_svg(&svg).is_ok());
        assert_eq!(text_chars(r#"<svg><text x="1">Gott</text></svg>"#), 4);
        assert_eq!(text_chars(r#"<svg><g aria-label="Gott ist"/></svg>"#), 7);
        assert_eq!(text_chars(r#"<svg><path d="M0 0 L1 1 Z"/></svg>"#), 0);
    }

    /// A name typed without `.svg` never replaces an existing file of that name.
    #[test]
    fn svg_with_added_extension_never_replaces_a_file() {
        let dir = std::env::temp_dir().join(format!("svg-fresh-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let svg = r#"<svg xmlns="http://www.w3.org/2000/svg"></svg>"#;
        std::fs::write(dir.join("chart.svg"), "keep").unwrap();
        let err = write_svg_to(&dir.join("chart.svg"), svg, true).unwrap_err().to_string();
        assert!(err.contains("[file-exists]"), "{err}");
        assert_eq!(std::fs::read_to_string(dir.join("chart.svg")).unwrap(), "keep");
        write_svg_to(&dir.join("chart.svg"), svg, false).unwrap();
        assert_eq!(std::fs::read_to_string(dir.join("chart.svg")).unwrap(), svg);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    fn db() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE work (id INTEGER PRIMARY KEY, title TEXT, author TEXT, lang TEXT);
             CREATE TABLE section (id INTEGER PRIMARY KEY, work_id INTEGER, title TEXT);
             CREATE TABLE block (id INTEGER PRIMARY KEY, section_id INTEGER, ordinal INTEGER, type TEXT, json TEXT);
             INSERT INTO work VALUES (7, 'Über die Obrigkeit', 'Fausto Sozzini', 'de');
             INSERT INTO section VALUES (1, 7, 'Kapitel 1');",
        )
        .unwrap();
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
    fn caps_parts() {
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

    fn load_work(c: &Connection, w: i64, blocks: &[WorkBlockRef]) -> Result<ShareProtected> {
        load_work_with(c, w, blocks, &pass)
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

    /// The guard is asked (and counts) only for what the card shows: no heading blocks, no
    /// whitespace, and no more than the share limit, not whole blocks cut away afterwards.
    #[test]
    fn asks_the_guard_only_for_the_shown_text() {
        let c = db();
        let long: String = (0..400).map(|i| format!("wort{i} ")).collect();
        c.execute("INSERT INTO block VALUES (4, 1, 4, 'heading', '{\"text\":\"Überschrift\"}')", []).unwrap();
        c.execute("INSERT INTO block VALUES (5, 1, 5, 'p', ?1)", params![serde_json::json!({ "text": format!("  {long}") }).to_string()]).unwrap();
        c.execute("INSERT INTO block VALUES (6, 1, 6, 'p', ?1)", params![serde_json::json!({ "text": long }).to_string()]).unwrap();
        let asked = std::cell::RefCell::new(Vec::new());
        let record = |r: &ExportRequest| {
            asked.borrow_mut().extend(r.sources.iter().flat_map(|s| match s {
                ExportSource::Work { blocks, .. } => blocks.clone(),
                ExportSource::Bible { .. } => Vec::new(),
            }));
            pass(r)
        };
        let all: Vec<WorkBlockRef> = [4, 1, 5, 6].iter().map(|&b| WorkBlockRef { block_id: b, start: None, end: None }).collect();
        let r = load_work_with(&c, 7, &all, &record).unwrap();
        let asked = asked.into_inner();
        assert_eq!(asked.iter().map(|(b, _)| *b).collect::<Vec<_>>(), [1, 5], "no heading, nothing past the limit");
        let chars: u32 = asked.iter().map(|(_, r)| r.map_or(0, |(s, e)| e - s)).sum();
        assert!(chars as usize <= SHARE_WORK_MAX_CHARS, "{chars} characters asked");
        assert_eq!(asked[1].1.unwrap().0, 2, "leading whitespace is not asked");
        assert!(r.truncated);
        let shown: usize = r.parts.iter().map(|p| p.text.chars().count()).sum();
        assert!(shown <= SHARE_WORK_MAX_CHARS);
        assert!(r.parts[1].text.starts_with("wort0 ") && r.parts[1].text.ends_with('…'));
    }

    /// The guard's check runs with the Library connection released: on a one-connection pool
    /// another thread gets it during the check (the guard's own lookups take one, and holding it
    /// meanwhile could deadlock the pool).
    #[test]
    fn share_work_releases_the_connection_before_the_guard() {
        let store = crate::content::ContentStore::from_connections(std::path::Path::new("."), vec![(Db::Library, vec![db()])], false);
        let shared = &store;
        let free_during_check = |r: &ExportRequest| {
            let title: String = std::thread::scope(|s| {
                let (tx, rx) = std::sync::mpsc::channel();
                s.spawn(move || tx.send(shared.with(Db::Library, |c| Ok(c.query_row("SELECT title FROM work", [], |r| r.get(0))?))).unwrap());
                rx.recv_timeout(crate::budget::scaled(std::time::Duration::from_secs(5))).expect("Library connection still held during the guard check")
            })?;
            assert_eq!(title, "Über die Obrigkeit");
            pass(r)
        };
        let r = share_work(&store, 7, &[WorkBlockRef { block_id: 1, start: None, end: None }], &free_during_check).unwrap();
        assert_eq!(r.parts[0].text, "Erster Absatz.");
        assert_eq!(r.work.unwrap().title, "Über die Obrigkeit");
    }

    /// A range the guard shortened is shown shortened, with an ellipsis.
    #[test]
    fn a_guard_cut_is_shown() {
        let c = db();
        let cut = |r: &ExportRequest| {
            let mut g = pass(r)?;
            g.sources = vec![ExportSource::Work { work_id: 7, blocks: vec![(2, Some((0, 7)))] }];
            g.truncated = true;
            Ok(g)
        };
        let r = load_work_with(&c, 7, &[WorkBlockRef { block_id: 2, start: None, end: None }], &cut).unwrap();
        assert_eq!(r.parts[0].text, "Zweiter\u{00A0}…");
        assert!(r.truncated);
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
