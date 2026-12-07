//! User data commands: highlights, notes, note documents, tags, collections, bookmarks,
//! history, quote resolution and backups. Every mutation emits `user-data-changed` with the
//! affected area so readers and panels can redraw.

use std::path::PathBuf;

use rusqlite::OptionalExtension;
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_dialog::DialogExt;

use crate::content::Db;
use crate::guard::{self, ReadKind};
use crate::user::backup::{self, Counts, ImportMode};
use crate::user::model::{self, Bookmark, Collection, CollectionItem, Highlight, HistoryEntry, Note, NoteDocument, NoteDocumentSummary, SearchHit, Tag};
use crate::user::{Anchor, Result, UserError, UserStore};
use crate::AppState;

/// Event name for changes; payload `{ "area": "<area>" }`.
pub const CHANGED_EVENT: &str = "user-data-changed";

#[derive(Clone, Serialize)]
struct Changed {
    area: &'static str,
}

fn changed(app: &AppHandle, area: &'static str) {
    if let Err(e) = app.emit(CHANGED_EVENT, Changed { area }) {
        log::warn!("user-data-changed not sent: {e}");
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UserStatus {
    pub ok: bool,
    pub error: Option<String>,
}

#[tauri::command]
pub fn user_status(store: State<'_, UserStore>) -> UserStatus {
    UserStatus { ok: store.error().is_none(), error: store.error().map(str::to_string) }
}

// ---- highlights ------------------------------------------------------------------------------

#[tauri::command]
pub fn user_highlights_bible(store: State<'_, UserStore>, canon_from: i64, canon_to: i64, version: Option<String>) -> Result<Vec<Highlight>> {
    store.with(|c| model::highlights_bible(c, canon_from, canon_to, &version))
}

#[tauri::command]
pub fn user_highlights_work(store: State<'_, UserStore>, work_slug: String, lang: String) -> Result<Vec<Highlight>> {
    store.with(|c| model::highlights_work(c, &work_slug, &lang))
}

#[tauri::command]
pub fn user_add_highlight(app: AppHandle, store: State<'_, UserStore>, anchor: Anchor, color: String, style: String) -> Result<Highlight> {
    let h = store.with(|c| model::add_highlight(c, &anchor, &color, &style))?;
    changed(&app, "highlights");
    Ok(h)
}

#[tauri::command]
pub fn user_update_highlight(app: AppHandle, store: State<'_, UserStore>, id: i64, color: String, style: String) -> Result<Highlight> {
    let h = store.with(|c| model::update_highlight(c, id, &color, &style))?;
    changed(&app, "highlights");
    Ok(h)
}

#[tauri::command]
pub fn user_delete_highlight(app: AppHandle, store: State<'_, UserStore>, id: i64) -> Result<()> {
    store.with(|c| model::delete_highlight(c, id))?;
    changed(&app, "highlights");
    Ok(())
}

// ---- notes at passages -----------------------------------------------------------------------

#[tauri::command]
pub fn user_notes_bible(store: State<'_, UserStore>, canon_from: i64, canon_to: i64, version: Option<String>) -> Result<Vec<Note>> {
    store.with(|c| model::notes_bible(c, canon_from, canon_to, &version))
}

#[tauri::command]
pub fn user_notes_work(store: State<'_, UserStore>, work_slug: String, lang: String) -> Result<Vec<Note>> {
    store.with(|c| model::notes_work(c, &work_slug, &lang))
}

#[tauri::command]
pub fn user_get_note(store: State<'_, UserStore>, id: i64) -> Result<Note> {
    store.with(|c| model::get_note(c, id))
}

#[tauri::command]
pub fn user_add_note(app: AppHandle, store: State<'_, UserStore>, anchor: Anchor, body: String, tags: Vec<String>) -> Result<Note> {
    let n = store.with(|c| model::add_note(c, &anchor, &body, &tags))?;
    changed(&app, "notes");
    Ok(n)
}

#[tauri::command]
pub fn user_update_note(app: AppHandle, store: State<'_, UserStore>, id: i64, body: String, tags: Vec<String>) -> Result<Note> {
    let n = store.with(|c| model::update_note(c, id, &body, &tags))?;
    changed(&app, "notes");
    Ok(n)
}

#[tauri::command]
pub fn user_delete_note(app: AppHandle, store: State<'_, UserStore>, id: i64) -> Result<()> {
    store.with(|c| model::delete_note(c, id))?;
    changed(&app, "notes");
    Ok(())
}

// ---- note documents --------------------------------------------------------------------------

#[tauri::command]
pub fn user_list_documents(store: State<'_, UserStore>, tag: Option<String>) -> Result<Vec<NoteDocumentSummary>> {
    store.with(|c| model::list_documents(c, tag.as_deref()))
}

#[tauri::command]
pub fn user_get_document(store: State<'_, UserStore>, id: i64) -> Result<NoteDocument> {
    store.with(|c| model::get_document(c, id))
}

#[tauri::command]
pub fn user_create_document(app: AppHandle, store: State<'_, UserStore>, title: String, doc: Value, tags: Vec<String>) -> Result<NoteDocument> {
    let d = store.with(|c| model::create_document(c, &title, &doc, &tags))?;
    changed(&app, "documents");
    Ok(d)
}

#[tauri::command]
pub fn user_update_document(app: AppHandle, store: State<'_, UserStore>, id: i64, title: String, doc: Value, tags: Vec<String>) -> Result<NoteDocument> {
    let d = store.with(|c| model::update_document(c, id, &title, &doc, &tags))?;
    changed(&app, "documents");
    Ok(d)
}

#[tauri::command]
pub fn user_delete_document(app: AppHandle, store: State<'_, UserStore>, id: i64) -> Result<()> {
    store.with(|c| model::delete_document(c, id))?;
    changed(&app, "documents");
    Ok(())
}

#[tauri::command]
pub fn user_search_notes(store: State<'_, UserStore>, query: String) -> Result<Vec<SearchHit>> {
    store.with(|c| model::search(c, &query))
}

// ---- tags ------------------------------------------------------------------------------------

#[tauri::command]
pub fn user_list_tags(store: State<'_, UserStore>) -> Result<Vec<Tag>> {
    store.with(|c| model::list_tags(c))
}

#[tauri::command]
pub fn user_rename_tag(app: AppHandle, store: State<'_, UserStore>, id: i64, name: String) -> Result<()> {
    store.with(|c| model::rename_tag(c, id, &name))?;
    changed(&app, "tags");
    Ok(())
}

#[tauri::command]
pub fn user_delete_tag(app: AppHandle, store: State<'_, UserStore>, id: i64) -> Result<()> {
    store.with(|c| model::delete_tag(c, id))?;
    changed(&app, "tags");
    Ok(())
}

// ---- collections -----------------------------------------------------------------------------

#[tauri::command]
pub fn user_list_collections(store: State<'_, UserStore>) -> Result<Vec<Collection>> {
    store.with(|c| model::list_collections(c))
}

#[tauri::command]
pub fn user_create_collection(app: AppHandle, store: State<'_, UserStore>, name: String, description: String) -> Result<Collection> {
    let col = store.with(|c| model::create_collection(c, &name, &description))?;
    changed(&app, "collections");
    Ok(col)
}

#[tauri::command]
pub fn user_update_collection(app: AppHandle, store: State<'_, UserStore>, id: i64, name: String, description: String) -> Result<Collection> {
    let col = store.with(|c| model::update_collection(c, id, &name, &description))?;
    changed(&app, "collections");
    Ok(col)
}

#[tauri::command]
pub fn user_delete_collection(app: AppHandle, store: State<'_, UserStore>, id: i64) -> Result<()> {
    store.with(|c| model::delete_collection(c, id))?;
    changed(&app, "collections");
    Ok(())
}

#[tauri::command]
pub fn user_reorder_collections(app: AppHandle, store: State<'_, UserStore>, ids: Vec<i64>) -> Result<()> {
    store.with(|c| model::reorder_collections(c, &ids))?;
    changed(&app, "collections");
    Ok(())
}

#[tauri::command]
pub fn user_collection_items(store: State<'_, UserStore>, collection_id: i64) -> Result<Vec<CollectionItem>> {
    store.with(|c| model::list_items(c, collection_id))
}

#[tauri::command]
pub fn user_add_collection_item(app: AppHandle, store: State<'_, UserStore>, collection_id: i64, anchor: Anchor, label: String) -> Result<CollectionItem> {
    let i = store.with(|c| model::add_item(c, collection_id, &anchor, &label))?;
    changed(&app, "collections");
    Ok(i)
}

#[tauri::command]
pub fn user_update_collection_item(app: AppHandle, store: State<'_, UserStore>, id: i64, label: String) -> Result<CollectionItem> {
    let i = store.with(|c| model::update_item(c, id, &label))?;
    changed(&app, "collections");
    Ok(i)
}

#[tauri::command]
pub fn user_remove_collection_item(app: AppHandle, store: State<'_, UserStore>, id: i64) -> Result<()> {
    store.with(|c| model::remove_item(c, id))?;
    changed(&app, "collections");
    Ok(())
}

#[tauri::command]
pub fn user_reorder_collection_items(app: AppHandle, store: State<'_, UserStore>, collection_id: i64, ids: Vec<i64>) -> Result<()> {
    store.with(|c| model::reorder_items(c, collection_id, &ids))?;
    changed(&app, "collections");
    Ok(())
}

// ---- bookmarks and history -------------------------------------------------------------------

#[tauri::command]
pub fn user_list_bookmarks(store: State<'_, UserStore>) -> Result<Vec<Bookmark>> {
    store.with(|c| model::list_bookmarks(c))
}

#[tauri::command]
pub fn user_add_bookmark(app: AppHandle, store: State<'_, UserStore>, anchor: Anchor, label: String) -> Result<Bookmark> {
    let b = store.with(|c| model::add_bookmark(c, &anchor, &label))?;
    changed(&app, "bookmarks");
    Ok(b)
}

#[tauri::command]
pub fn user_delete_bookmark(app: AppHandle, store: State<'_, UserStore>, id: i64) -> Result<()> {
    store.with(|c| model::delete_bookmark(c, id))?;
    changed(&app, "bookmarks");
    Ok(())
}

#[tauri::command]
pub fn user_list_history(store: State<'_, UserStore>, limit: Option<i64>) -> Result<Vec<HistoryEntry>> {
    store.with(|c| model::list_history(c, limit.unwrap_or(100)))
}

#[tauri::command]
pub fn user_add_history(app: AppHandle, store: State<'_, UserStore>, anchor: Anchor) -> Result<HistoryEntry> {
    let h = store.with(|c| model::add_history(c, &anchor))?;
    changed(&app, "history");
    Ok(h)
}

#[tauri::command]
pub fn user_clear_history(app: AppHandle, store: State<'_, UserStore>) -> Result<()> {
    store.with(|c| model::clear_history(c))?;
    changed(&app, "history");
    Ok(())
}

// ---- resolving anchors for display -----------------------------------------------------------

/// Maximum anchors per call.
pub const RESOLVE_LIMIT: usize = 50;
/// Maximum verses of a free passage per anchor.
const FREE_VERSE_LIMIT: i64 = 200;
/// Maximum verses of a protected passage (one chapter of the RNT) per anchor.
const PROTECTED_VERSE_LIMIT: i64 = 40;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotePart {
    /// Verse (for Bible anchors); `None` for work text.
    pub canon_id: Option<i64>,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedQuote {
    pub parts: Vec<QuotePart>,
    /// Edition title or "author, title – section".
    pub source: String,
    pub protected: bool,
    /// Per-anchor problem (unknown work, block outside work …); the other anchors still resolve.
    pub error: Option<String>,
}

fn failed(source: String, protected: bool, error: String) -> ResolvedQuote {
    ResolvedQuote { parts: vec![], source, protected, error: Some(error) }
}

fn resolve_one(store: &crate::content::ContentStore, anchor: &Anchor, default_version: &str) -> ResolvedQuote {
    match anchor {
        Anchor::Bible { version, canon_from, canon_to, .. } => {
            let code = version.clone().unwrap_or_else(|| default_version.to_string());
            let protected = match guard::policy::version_protection(&code) {
                Ok(p) => p,
                Err(e) => return failed(code, true, e.to_string()),
            };
            if protected && canon_from / 1000 != canon_to / 1000 {
                return failed(code, true, "protected passages resolve only within one chapter".into());
            }
            let limit = if protected { PROTECTED_VERSE_LIMIT } else { FREE_VERSE_LIMIT };
            let db = crate::commands::bible::locate_version(&code);
            let rows = store.with(db, |c| {
                let mut stmt = c.prepare_cached(
                    "SELECT v.canon_id, v.text FROM verse v JOIN version x ON x.id = v.version_id
                      WHERE x.code = ?1 AND v.canon_id BETWEEN ?2 AND ?3 ORDER BY v.canon_id LIMIT ?4",
                )?;
                let rows = stmt
                    .query_map(rusqlite::params![code, canon_from, canon_to, limit], |r| {
                        Ok(QuotePart { canon_id: Some(r.get(0)?), text: r.get(1)? })
                    })?
                    .collect::<std::result::Result<Vec<_>, _>>()?;
                let title: Option<String> = c.query_row("SELECT title FROM version WHERE code = ?1", [&code], |r| r.get(0)).optional()?;
                Ok((rows, title))
            });
            match rows {
                Ok((parts, title)) => ResolvedQuote { parts, source: title.unwrap_or(code), protected, error: None },
                Err(e) => failed(code, protected, e.to_string()),
            }
        }
        Anchor::Work { work_slug, lang, block_id, char_start, char_end } => {
            let found = store.with(Db::Library, |c| {
                Ok(c.query_row(
                    "SELECT w.id, b.section_id, b.json FROM work w JOIN section s ON s.work_id = w.id JOIN block b ON b.section_id = s.id
                      WHERE w.slug = ?1 AND w.lang = ?2 AND b.id = ?3",
                    rusqlite::params![work_slug, lang, block_id],
                    |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, String>(2)?)),
                )
                .optional()?)
            });
            let (work_id, section_id, json) = match found {
                Ok(Some(f)) => f,
                Ok(None) => return failed(work_slug.clone(), true, "passage not found in this content version".into()),
                Err(e) => return failed(work_slug.clone(), true, e.to_string()),
            };
            let chars: Vec<char> = guard::block_text(&json).chars().collect();
            let start = (*char_start as usize).min(chars.len());
            let end = (*char_end as usize).min(chars.len()).max(start);
            let source = guard::Lookup::work_citation(store, work_id, section_id).unwrap_or_else(|| work_slug.clone());
            ResolvedQuote { parts: vec![QuotePart { canon_id: None, text: chars[start..end].iter().collect() }], source, protected: true, error: None }
        }
    }
}

/// Resolves anchors (embedded verses, quotes in notes, collection items) to text for display.
/// Protected anchors count against the read throttle (`Excerpt`, one unit each).
#[tauri::command]
pub fn user_resolve_quotes(state: State<'_, AppState>, anchors: Vec<Anchor>, default_version: Option<String>) -> Result<Vec<ResolvedQuote>> {
    if anchors.len() > RESOLVE_LIMIT {
        return Err(UserError::Invalid(format!("at most {RESOLVE_LIMIT} passages per call")));
    }
    for a in &anchors {
        a.validate()?;
    }
    let default_version = default_version.unwrap_or_else(|| "LUT1912".into());
    let protected = anchors
        .iter()
        .filter(|a| match a {
            Anchor::Bible { version: None, .. } => guard::policy::version_protection(&default_version).unwrap_or(true),
            other => other.is_protected(),
        })
        .count() as u32;
    let store = state.store()?;
    if protected > 0 {
        guard::check_read(ReadKind::Excerpt, protected)?;
    }
    Ok(anchors.iter().map(|a| resolve_one(&store, a, &default_version)).collect())
}

// ---- backups ---------------------------------------------------------------------------------

fn default_backup_name() -> String {
    let secs = crate::user::now_ms() / 1000;
    let days = secs / 86_400;
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("Socinus-Studio-{y:04}-{m:02}-{d:02}.{}", backup::EXTENSION)
}

/// Writes all user data to a file chosen in the save dialog. Returns the path, or `None` if the
/// dialog was cancelled.
#[tauri::command]
pub async fn user_export_backup(app: AppHandle, store: State<'_, UserStore>, password: Option<String>) -> Result<Option<String>> {
    let data = store.with(|c| backup::collect(c))?;
    let bytes = backup::seal(&data, password.as_deref(), backup::DEFAULT_KDF)?;
    let Some(path) = app
        .dialog()
        .file()
        .add_filter("Socinus Studio backup", &[backup::EXTENSION])
        .set_file_name(default_backup_name())
        .blocking_save_file()
    else {
        return Ok(None);
    };
    let mut path: PathBuf = path.into_path().map_err(|e| UserError::Invalid(e.to_string()))?;
    if path.extension().is_none() {
        path.set_extension(backup::EXTENSION);
    }
    std::fs::write(&path, bytes)?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickedBackup {
    pub name: String,
    pub encrypted: bool,
    /// Contents (only for unencrypted backups).
    pub counts: Option<Counts>,
}

/// Lets the user choose a backup file to import. Only this file can then be imported.
#[tauri::command]
pub async fn user_pick_backup(app: AppHandle, store: State<'_, UserStore>) -> Result<Option<PickedBackup>> {
    let Some(path) = app.dialog().file().add_filter("Socinus Studio backup", &[backup::EXTENSION]).blocking_pick_file() else {
        return Ok(None);
    };
    let path: PathBuf = path.into_path().map_err(|e| UserError::Invalid(e.to_string()))?;
    let bytes = read_backup_file(&path)?;
    let encrypted = backup::is_encrypted(&bytes)?;
    let counts = if encrypted { None } else { Some(backup::open(&bytes, None)?.counts()) };
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    *store.picked_backup.lock() = Some(path);
    Ok(Some(PickedBackup { name, encrypted, counts }))
}

fn read_backup_file(path: &std::path::Path) -> Result<Vec<u8>> {
    if std::fs::metadata(path)?.len() > backup::MAX_FILE_BYTES {
        return Err(UserError::Format("file too large".into()));
    }
    Ok(std::fs::read(path)?)
}

/// Imports the backup chosen with `user_pick_backup`.
#[tauri::command]
pub async fn user_import_backup(app: AppHandle, store: State<'_, UserStore>, password: Option<String>, mode: ImportMode) -> Result<Counts> {
    let path = store.picked_backup.lock().clone().ok_or_else(|| UserError::Invalid("no backup file chosen".into()))?;
    let bytes = read_backup_file(&path)?;
    let data = backup::open(&bytes, password.as_deref())?;
    let counts = store.with(|c| backup::restore(c, &data, mode))?;
    *store.picked_backup.lock() = None;
    changed(&app, "all");
    Ok(counts)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backup_name_has_a_date() {
        let n = default_backup_name();
        assert!(n.starts_with("Socinus-Studio-20"));
        assert!(n.ends_with(".szbackup"));
    }
}

#[cfg(all(test, has_material))]
mod content_tests {
    use super::*;
    use std::path::PathBuf;

    /// The real content package, if present (then it must open).
    fn store() -> Option<crate::content::ContentStore> {
        let dir = std::env::var("SOZZINI_CONTENT_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../content"));
        if !dir.join("bible.szdb").exists() {
            eprintln!("no content package, skipped");
            return None;
        }
        Some(crate::content::ContentStore::open(&dir).expect("content package opens"))
    }

    #[test]
    fn resolves_free_and_protected_passages() {
        let Some(s) = store() else { return };
        let lut = resolve_one(&s, &Anchor::Bible { version: Some("LUT1912".into()), canon_from: 43_003_016, canon_to: 43_003_017, word_from: None, word_to: None }, "LUT1912");
        assert_eq!(lut.parts.len(), 2);
        assert!(lut.parts[0].text.starts_with("Also hat Gott"));
        assert!(!lut.protected);
        let rnt = resolve_one(&s, &Anchor::Bible { version: Some("RNT1630".into()), canon_from: 43_003_016, canon_to: 43_003_016, word_from: None, word_to: None }, "LUT1912");
        assert!(rnt.protected);
        assert_eq!(rnt.parts.len(), 1, "{:?}", rnt.error);
        let wide = resolve_one(&s, &Anchor::Bible { version: Some("RNT1630".into()), canon_from: 43_003_016, canon_to: 43_004_001, word_from: None, word_to: None }, "LUT1912");
        assert!(wide.error.is_some());
    }

    #[test]
    fn resolves_a_work_block_and_policy_runs_on_real_content() {
        let Some(s) = store() else { return };
        let (slug, lang, block_id, work_id): (String, String, i64, i64) = s
            .with(Db::Library, |c| {
                Ok(c.query_row(
                    "SELECT w.slug, w.lang, b.id, w.id FROM block b JOIN section s ON s.id = b.section_id JOIN work w ON w.id = s.work_id
                      WHERE b.type = 'p' AND length(b.json) > 3000 LIMIT 1",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )?)
            })
            .unwrap();
        let q = resolve_one(&s, &Anchor::Work { work_slug: slug, lang, block_id, char_start: 0, char_end: 30 }, "LUT1912");
        assert_eq!(q.parts[0].text.chars().count(), 30);
        assert!(q.source.len() > 3);

        let req = guard::ExportRequest {
            kind: guard::ExportKind::Copy,
            sources: vec![guard::ExportSource::Work { work_id, blocks: vec![(block_id, None)] }],
        };
        let e = guard::policy::evaluate(&req, &s).unwrap();
        assert!(e.grant.truncated, "long block is cut to the quote limit");
        assert!(e.grant.citation.is_some());
        let rnt = guard::ExportRequest {
            kind: guard::ExportKind::Copy,
            sources: vec![guard::ExportSource::Bible { version: "RNT1630".into(), canon_ids: (1..=21).map(|v| 43_003_000 + v).collect() }],
        };
        let e = guard::policy::evaluate(&rnt, &s).unwrap();
        assert!(e.grant.truncated);
        assert_eq!(e.grant.citation.as_deref(), Some("Das Neue Testament (Raków 1630)"));
    }
}
