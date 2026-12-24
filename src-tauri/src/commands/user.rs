//! User data commands: highlights, notes, note documents, tags, collections, bookmarks,
//! history, reading plan progress, quote resolution and backups (own `.szbackup` files and Socinus
//! Bible backups, `user::mobile`). Every mutation emits `user-data-changed` with the
//! affected area so readers and panels can redraw.

use std::path::PathBuf;

use rusqlite::OptionalExtension;
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::content::Db;
use crate::guard::{self, ReadKind};
use crate::user::backup::{self, Counts, ImportMode};
use crate::user::model::{
    self, Bookmark, Collection, CollectionItem, DocumentFilter, Folder, Highlight, HistoryEntry, Note, NoteDocument, NoteDocumentSummary, SearchHit,
    Tag,
};
use crate::user::drill::{self, DrillCard};
use crate::user::plans::{self, PlanProgress};
use crate::commands::undo::{emit_change, undoable, undoable_as, undoable_entry, undoable_entry_as, undoable_mut, undoable_mut_as, Change};
use crate::user::undo::Act;
use crate::user::{mobile, Anchor, Result, UserError, UserStore};
use crate::AppState;

/// Runs a heavy read on the blocking pool. Plain commands of this module run on the user-db lane
/// (`commands::userlane`), off the main thread and in the order the windows sent them, which undo
/// relies on.
pub(crate) async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| UserError::Unavailable(e.to_string()))?
}

/// Event name for changes; payload `{ "area": "<area>" }`, for documents also `ids` and `edit`
/// (`commands::undo::Change`).
pub const CHANGED_EVENT: &str = "user-data-changed";

fn changed(app: &AppHandle, area: &'static str) {
    emit_change(app, &Change::area(area));
}

/// A name or title for an undo label ("Delete “Romans notes”"), read before the change.
fn label_of(store: &UserStore, sql: &str, id: i64) -> String {
    store.with(|c| Ok(c.query_row(sql, [id], |r| r.get::<_, String>(0)).optional()?)).ok().flatten().unwrap_or_default()
}

const DOC_TITLE: &str = "SELECT title FROM note_document WHERE id = ?1";
const FOLDER_NAME: &str = "SELECT name FROM folder WHERE id = ?1";
const TAG_NAME: &str = "SELECT name FROM tag WHERE id = ?1";
const LIST_NAME: &str = "SELECT name FROM collection WHERE id = ?1";

/// The anchor of a highlight, for its undo label.
fn highlight_act(store: &UserStore, key: &'static str, id: i64) -> Act {
    match store.with(|c| model::get_highlight(c, id)) {
        Ok(h) => Act::new(key).anchor(&h.anchor),
        Err(_) => Act::new(key),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UserStatus {
    pub ok: bool,
    pub error: Option<String>,
    /// The start found `user.db` damaged and repaired it (`user::safety`).
    pub recovery: Option<crate::user::safety::Recovery>,
}

#[tauri::command]
pub fn user_status(store: State<'_, UserStore>) -> UserStatus {
    UserStatus { ok: store.error().is_none(), error: store.error().map(str::to_string), recovery: store.recovery().cloned() }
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
    undoable(&app, &store, "highlights", Act::new("undo.highlight.add").anchor(&anchor), |c| model::add_highlight(c, &anchor, &color, &style))
}

#[tauri::command]
pub fn user_update_highlight(app: AppHandle, store: State<'_, UserStore>, id: i64, color: String, style: String) -> Result<Highlight> {
    undoable(&app, &store, "highlights", highlight_act(&store, "undo.highlight.change", id), |c| model::update_highlight(c, id, &color, &style))
}

#[tauri::command]
pub fn user_delete_highlight(app: AppHandle, store: State<'_, UserStore>, id: i64) -> Result<Option<i64>> {
    undoable_entry(&app, &store, "highlights", highlight_act(&store, "undo.highlight.delete", id), |c| model::delete_highlight(c, id))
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
    undoable_mut(&app, &store, "notes", Act::new("undo.note.add").anchor(&anchor), |c| model::add_note(c, &anchor, &body, &tags))
}

#[tauri::command]
pub fn user_update_note(app: AppHandle, store: State<'_, UserStore>, id: i64, body: String, tags: Vec<String>) -> Result<Note> {
    undoable_mut(&app, &store, "notes", Act::new("undo.note.edit"), |c| model::update_note(c, id, &body, &tags))
}

#[tauri::command]
pub fn user_delete_note(app: AppHandle, store: State<'_, UserStore>, id: i64) -> Result<Option<i64>> {
    undoable_entry(&app, &store, "notes", Act::new("undo.note.delete"), |c| model::delete_note(c, id))
}

// ---- note documents --------------------------------------------------------------------------

#[tauri::command]
pub async fn user_list_documents(app: AppHandle, filter: Option<DocumentFilter>) -> Result<Vec<NoteDocumentSummary>> {
    crate::commands::notelinks::with_store(app, move |c| model::list_documents(c, &filter.unwrap_or_default())).await
}

#[tauri::command]
pub fn user_get_document(store: State<'_, UserStore>, id: i64) -> Result<NoteDocument> {
    store.with(|c| model::get_document(c, id))
}

/// Creates a note document (`kind` `note`, default), Bible study (`study`) or sermon (`sermon`).
#[tauri::command]
pub fn user_create_document(
    app: AppHandle,
    store: State<'_, UserStore>,
    title: String,
    doc: Value,
    tags: Vec<String>,
    kind: Option<String>,
    folder_id: Option<i64>,
) -> Result<NoteDocument> {
    let kind = kind.unwrap_or_else(|| "note".into());
    let act = Act::new("undo.doc.create").arg("title", title.trim());
    undoable_mut_as(&app, &store, act, |c| model::create_document(c, &kind, folder_id, &title, &doc, &tags), |d| Change::documents(vec![d.id], false))
}

#[tauri::command]
pub fn user_move_document(app: AppHandle, store: State<'_, UserStore>, id: i64, folder_id: Option<i64>) -> Result<()> {
    let act = Act::new("undo.doc.move").arg("title", label_of(&store, DOC_TITLE, id));
    undoable_as(&app, &store, act, |c| model::move_document(c, id, folder_id), |_| Change::documents(vec![id], false))
}

// ---- folders (notebooks) -----------------------------------------------------------------------

#[tauri::command]
pub fn user_list_folders(store: State<'_, UserStore>) -> Result<Vec<Folder>> {
    store.with(|c| model::list_folders(c))
}

#[tauri::command]
pub fn user_create_folder(app: AppHandle, store: State<'_, UserStore>, name: String) -> Result<Folder> {
    undoable(&app, &store, "documents", Act::new("undo.folder.create").arg("name", name.trim()), |c| model::create_folder(c, &name))
}

#[tauri::command]
pub fn user_rename_folder(app: AppHandle, store: State<'_, UserStore>, id: i64, name: String) -> Result<Folder> {
    undoable(&app, &store, "documents", Act::new("undo.folder.rename").arg("name", name.trim()), |c| model::rename_folder(c, id, &name))
}

#[tauri::command]
pub fn user_delete_folder(app: AppHandle, store: State<'_, UserStore>, id: i64) -> Result<Option<i64>> {
    undoable_entry(&app, &store, "documents", Act::new("undo.folder.delete").arg("name", label_of(&store, FOLDER_NAME, id)), |c| model::delete_folder(c, id))
}

/// A saved document; `conflict_copy` when the edit went into a conflict copy because the document
/// had changed since `base`, or into a new document (`restored`) because it had been deleted
/// (see `model::save_document`).
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedDocument {
    #[serde(flatten)]
    document: NoteDocument,
    conflict_copy: Option<NoteDocument>,
    restored: bool,
}

#[tauri::command]
pub fn user_update_document(
    app: AppHandle,
    store: State<'_, UserStore>,
    id: i64,
    title: String,
    doc: Value,
    tags: Vec<String>,
    base: Option<i64>,
) -> Result<SavedDocument> {
    let act = Act::new("undo.doc.edit").arg("title", title.trim()).coalesce(format!("doc:{id}"));
    let saved = undoable_mut_as(&app, &store, act, |c| model::save_document(c, id, &title, &doc, &tags, base), |s| match &s.conflict_copy {
        None => Change::documents(vec![id], true),
        Some(copy) => Change::documents(vec![id, copy.id], false),
    })?;
    Ok(SavedDocument { document: saved.document, conflict_copy: saved.conflict_copy, restored: saved.restored })
}

#[tauri::command]
pub fn user_delete_document(app: AppHandle, store: State<'_, UserStore>, id: i64) -> Result<Option<i64>> {
    let act = Act::new("undo.doc.delete").arg("title", label_of(&store, DOC_TITLE, id));
    undoable_entry_as(&app, &store, Change::deleted_documents(vec![id]), act, |c| model::delete_document(c, id))
}

#[tauri::command]
pub async fn user_search_notes(app: AppHandle, query: String) -> Result<Vec<SearchHit>> {
    crate::commands::notelinks::with_store(app, move |c| model::search(c, &query)).await
}

// ---- tags ------------------------------------------------------------------------------------

#[tauri::command]
pub fn user_list_tags(store: State<'_, UserStore>) -> Result<Vec<Tag>> {
    store.with(|c| model::list_tags(c))
}

#[tauri::command]
pub fn user_rename_tag(app: AppHandle, store: State<'_, UserStore>, id: i64, name: String) -> Result<()> {
    undoable_mut(&app, &store, "tags", Act::new("undo.tag.rename").arg("name", name.trim()), |c| model::rename_tag(c, id, &name))
}

#[tauri::command]
pub fn user_delete_tag(app: AppHandle, store: State<'_, UserStore>, id: i64) -> Result<Option<i64>> {
    undoable_entry(&app, &store, "tags", Act::new("undo.tag.delete").arg("name", label_of(&store, TAG_NAME, id)), |c| model::delete_tag(c, id))
}

// ---- collections -----------------------------------------------------------------------------

#[tauri::command]
pub fn user_list_collections(store: State<'_, UserStore>) -> Result<Vec<Collection>> {
    store.with(|c| model::list_collections(c))
}

#[tauri::command]
pub fn user_create_collection(app: AppHandle, store: State<'_, UserStore>, name: String, description: String) -> Result<Collection> {
    undoable(&app, &store, "collections", Act::new("undo.list.create").arg("name", name.trim()), |c| model::create_collection(c, &name, &description))
}

/// A new verse list with passages (search result → verse list): one undo step.
#[tauri::command]
pub fn user_create_collection_with_items(app: AppHandle, store: State<'_, UserStore>, name: String, description: String, anchors: Vec<Anchor>) -> Result<Collection> {
    undoable(&app, &store, "collections", Act::new("undo.list.create").arg("name", name.trim()), |c| model::create_collection_with_items(c, &name, &description, &anchors))
}

#[tauri::command]
pub fn user_update_collection(app: AppHandle, store: State<'_, UserStore>, id: i64, name: String, description: String) -> Result<Collection> {
    undoable(&app, &store, "collections", Act::new("undo.list.edit").arg("name", name.trim()), |c| model::update_collection(c, id, &name, &description))
}

#[tauri::command]
pub fn user_delete_collection(app: AppHandle, store: State<'_, UserStore>, id: i64) -> Result<Option<i64>> {
    undoable_entry(&app, &store, "collections", Act::new("undo.list.delete").arg("name", label_of(&store, LIST_NAME, id)), |c| model::delete_collection(c, id))
}

#[tauri::command]
pub fn user_reorder_collections(app: AppHandle, store: State<'_, UserStore>, ids: Vec<i64>) -> Result<()> {
    undoable_mut(&app, &store, "collections", Act::new("undo.list.reorder"), |c| model::reorder_collections(c, &ids))
}

#[tauri::command]
pub fn user_collection_items(store: State<'_, UserStore>, collection_id: i64) -> Result<Vec<CollectionItem>> {
    store.with(|c| model::list_items(c, collection_id))
}

#[tauri::command]
pub fn user_add_collection_item(app: AppHandle, store: State<'_, UserStore>, collection_id: i64, anchor: Anchor, label: String) -> Result<CollectionItem> {
    undoable(&app, &store, "collections", Act::new("undo.list.add-item").anchor(&anchor).arg("name", label_of(&store, LIST_NAME, collection_id)), |c| model::add_item(c, collection_id, &anchor, &label))
}

#[tauri::command]
pub fn user_update_collection_item(app: AppHandle, store: State<'_, UserStore>, id: i64, label: String) -> Result<CollectionItem> {
    undoable(&app, &store, "collections", Act::new("undo.list.edit-item"), |c| model::update_item(c, id, &label))
}

#[tauri::command]
pub fn user_remove_collection_item(app: AppHandle, store: State<'_, UserStore>, id: i64) -> Result<()> {
    undoable(&app, &store, "collections", Act::new("undo.list.remove-item"), |c| model::remove_item(c, id))
}

#[tauri::command]
pub fn user_reorder_collection_items(app: AppHandle, store: State<'_, UserStore>, collection_id: i64, ids: Vec<i64>) -> Result<()> {
    undoable_mut(&app, &store, "collections", Act::new("undo.list.reorder-items").arg("name", label_of(&store, LIST_NAME, collection_id)), |c| model::reorder_items(c, collection_id, &ids))
}

// ---- bookmarks and history -------------------------------------------------------------------

#[tauri::command]
pub fn user_list_bookmarks(store: State<'_, UserStore>) -> Result<Vec<Bookmark>> {
    store.with(|c| model::list_bookmarks(c))
}

#[tauri::command]
pub fn user_add_bookmark(app: AppHandle, store: State<'_, UserStore>, anchor: Anchor, label: String) -> Result<Bookmark> {
    undoable(&app, &store, "bookmarks", Act::new("undo.bookmark.add").anchor(&anchor), |c| model::add_bookmark(c, &anchor, &label))
}

#[tauri::command]
pub fn user_delete_bookmark(app: AppHandle, store: State<'_, UserStore>, id: i64) -> Result<Option<i64>> {
    undoable_entry(&app, &store, "bookmarks", Act::new("undo.bookmark.delete"), |c| model::delete_bookmark(c, id))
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
    undoable(&app, &store, "history", Act::new("undo.history.clear"), |c| model::clear_history(c))
}

// ---- resolving anchors for display -----------------------------------------------------------

/// Maximum anchors per call.
pub const RESOLVE_LIMIT: usize = 50;
/// Maximum verses of a free passage per anchor.
const FREE_VERSE_LIMIT: i64 = 200;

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
            // Every known Bible edition is free (the Racovian NT too, since 2026-12-14); unknown ones fail.
            let protected = match guard::policy::version_protection(&code) {
                Ok(p) => p,
                Err(e) => return failed(code, true, e.to_string()),
            };
            let limit = FREE_VERSE_LIMIT;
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

/// The read-brake key of an anchor shown as a quote: the same passage shown again within
/// `guard::PREVIEW_RECHARGE` (an editor resolving its quotes after every change) is not charged again.
fn quote_read_key(a: &Anchor, default_version: &str) -> String {
    match a {
        Anchor::Bible { version, canon_from, canon_to, word_from, word_to } => {
            format!("quote:b:{}:{canon_from}-{canon_to}:{word_from:?}-{word_to:?}", version.as_deref().unwrap_or(default_version))
        }
        Anchor::Work { work_slug, lang, block_id, char_start, char_end } => format!("quote:w:{work_slug}:{lang}:{block_id}:{char_start}-{char_end}"),
    }
}

/// Resolves anchors (embedded verses, quotes in notes, collection items) to text for display.
/// Protected anchors count against the read throttle (`Excerpt`, one unit each, once per passage
/// within `guard::PREVIEW_RECHARGE`).
#[tauri::command]
pub async fn user_resolve_quotes(state: State<'_, AppState>, anchors: Vec<Anchor>, default_version: Option<String>) -> Result<Vec<ResolvedQuote>> {
    if anchors.len() > RESOLVE_LIMIT {
        return Err(UserError::Invalid(format!("at most {RESOLVE_LIMIT} passages per call")));
    }
    for a in &anchors {
        a.validate()?;
    }
    let default_version = default_version.unwrap_or_else(|| "LUT1912".into());
    let protected: Vec<String> = anchors
        .iter()
        .filter(|a| match a {
            Anchor::Bible { version: None, .. } => guard::policy::version_protection(&default_version).unwrap_or(true),
            other => other.is_protected(),
        })
        .map(|a| quote_read_key(a, &default_version))
        .collect();
    let store = state.store()?;
    blocking(move || {
        if !protected.is_empty() {
            guard::check_read_seen(ReadKind::Excerpt, &protected)?;
        }
        Ok(anchors.iter().map(|a| resolve_one(&store, a, &default_version)).collect())
    })
    .await
}

// ---- export (Markdown, B35) ------------------------------------------------------------------

/// Text of one anchor for an export file.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportedQuote {
    /// Granted text; `None`: the export rule did not grant it, keep only the reference.
    pub text: Option<String>,
    /// Edition title or "author, title – section".
    pub citation: String,
    pub protected: bool,
    /// The granted text is shorter than the passage.
    pub truncated: bool,
}

/// A protected anchor located in the content, before the export rule.
enum Located {
    Work { work_id: i64, block_id: i64, range: (u32, u32), text: Vec<char>, citation: String },
}

fn locate_work(store: &crate::content::ContentStore, slug: &str, lang: &str, block_id: i64, start: i64, end: i64) -> Option<Located> {
    let found = store
        .with(Db::Library, |c| {
            Ok(c.query_row(
                "SELECT w.id, b.section_id, b.json FROM work w JOIN section s ON s.work_id = w.id JOIN block b ON b.section_id = s.id
                  WHERE w.slug = ?1 AND w.lang = ?2 AND b.id = ?3",
                rusqlite::params![slug, lang, block_id],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, String>(2)?)),
            )
            .optional()?)
        })
        .ok()
        .flatten()?;
    let (work_id, section_id, json) = found;
    let text: Vec<char> = guard::block_text(&json).chars().collect();
    let s = (start.max(0) as usize).min(text.len());
    let e = (end.max(0) as usize).min(text.len()).max(s);
    let citation = guard::Lookup::work_citation(store, work_id, section_id).unwrap_or_else(|| slug.to_string());
    Some(Located::Work { work_id, block_id, range: (s as u32, e as u32), text, citation })
}

/// Resolves anchors for a note export: Bible text (every edition, the Racovian NT too) as is; work text
/// only as far as one `guard::check_export` (`NoteExport`) for the whole document grants it (rule
/// v2: quotes from up to 40 chapters/sections verbatim, each with its own citation); the rest stays
/// a reference with citation.
pub fn export_quotes_in(store: &crate::content::ContentStore, anchors: &[Anchor], default_version: &str) -> Result<Vec<ExportedQuote>> {
    let mut out: Vec<ExportedQuote> = Vec::with_capacity(anchors.len());
    let mut located: Vec<Option<Located>> = Vec::with_capacity(anchors.len());
    let mut sources: Vec<guard::ExportSource> = Vec::new();
    for a in anchors {
        let protected = match a {
            Anchor::Bible { version, .. } => {
                guard::policy::version_protection(version.as_deref().unwrap_or(default_version)).unwrap_or(true)
            }
            Anchor::Work { .. } => true,
        };
        if !protected {
            let q = resolve_one(store, a, default_version);
            let text = (q.error.is_none()).then(|| q.parts.iter().map(|p| p.text.as_str()).collect::<Vec<_>>().join(" "));
            out.push(ExportedQuote { text, citation: q.source, protected: false, truncated: false });
            located.push(None);
            continue;
        }
        let loc = match a {
            Anchor::Work { work_slug, lang, block_id, char_start, char_end } => locate_work(store, work_slug, lang, *block_id, *char_start, *char_end),
            // A Bible anchor only counts as protected when its edition is unknown: nothing to deliver.
            Anchor::Bible { .. } => None,
        };
        let citation = match &loc {
            Some(Located::Work { citation, .. }) => citation.clone(),
            None => match a {
                Anchor::Work { work_slug, .. } => work_slug.clone(),
                Anchor::Bible { version, .. } => version.clone().unwrap_or_else(|| default_version.into()),
            },
        };
        match &loc {
            Some(Located::Work { work_id, block_id, range, .. }) if range.0 < range.1 => {
                sources.push(guard::ExportSource::Work { work_id: *work_id, blocks: vec![(*block_id, Some(*range))] })
            }
            _ => {}
        }
        out.push(ExportedQuote { text: None, citation, protected: true, truncated: false });
        located.push(loc);
    }
    if sources.is_empty() {
        return Ok(out);
    }
    let grant = guard::check_export(&guard::ExportRequest { kind: guard::ExportKind::NoteExport, sources })?;
    for (q, loc) in out.iter_mut().zip(located) {
        match loc {
            Some(Located::Work { work_id, block_id, range, text, .. }) => {
                // Several quotes may come from one block: the guard keeps each start, only cuts ends.
                let granted = grant.sources.iter().find_map(|s| match s {
                    guard::ExportSource::Work { work_id: w, blocks } if *w == work_id => blocks
                        .iter()
                        .map(|(b, r)| (*b, r.unwrap_or(range)))
                        .find(|(b, r)| *b == block_id && r.0 == range.0)
                        .map(|(_, r)| r),
                    _ => None,
                });
                if let Some((s, e)) = granted {
                    let (s, e) = (s.max(range.0) as usize, (e.min(range.1) as usize).min(text.len()));
                    if s < e {
                        q.truncated = (s as u32, e as u32) != range;
                        let mut t: String = text[s..e].iter().collect::<String>().trim().to_string();
                        if q.truncated {
                            t.push_str(" …");
                        }
                        q.text = Some(t);
                    }
                }
            }
            None => {}
        }
    }
    Ok(out)
}

/// Texts for a note export (at most `RESOLVE_LIMIT` anchors); see [`export_quotes_in`].
#[tauri::command]
pub async fn user_export_quotes(state: State<'_, AppState>, anchors: Vec<Anchor>, default_version: Option<String>) -> Result<Vec<ExportedQuote>> {
    if anchors.len() > RESOLVE_LIMIT {
        return Err(UserError::Invalid(format!("at most {RESOLVE_LIMIT} passages per call")));
    }
    for a in &anchors {
        a.validate()?;
    }
    let store = state.store()?;
    blocking(move || Ok(export_quotes_in(&store, &anchors, &default_version.unwrap_or_else(|| "LUT1912".into()))?)).await
}

/// Largest Markdown file written.
const MAX_MARKDOWN_BYTES: usize = 8 * 1024 * 1024;

/// File name from a document title (letters, digits, spaces, dashes).
fn markdown_name(title: &str) -> String {
    let stem: String = title.chars().map(|c| if c.is_alphanumeric() || c == ' ' || c == '-' { c } else { '_' }).take(80).collect();
    let stem = stem.trim();
    format!("{}.md", if stem.is_empty() { "Socinus-Studio" } else { stem })
}

/// Writes a Markdown export to a file chosen in the save dialog; `None` if cancelled.
#[tauri::command]
pub async fn user_save_markdown(app: AppHandle, title: String, content: String) -> Result<Option<String>> {
    // the dialog waits for the user: on the blocking pool, never on a shared async worker
    blocking(move || user_save_markdown_blocking(app, title, content)).await
}

fn user_save_markdown_blocking(app: AppHandle, title: String, content: String) -> Result<Option<String>> {
    if content.len() > MAX_MARKDOWN_BYTES {
        return Err(UserError::Invalid("export too large".into()));
    }
    let Some(path) = app.dialog().file().add_filter("Markdown", &["md"]).set_file_name(markdown_name(&title)).blocking_save_file() else {
        return Ok(None);
    };
    let path: PathBuf = path.into_path().map_err(|e| UserError::Invalid(e.to_string()))?;
    // Never over a file the dialog did not confirm (`approved::write_dialog_file`).
    let path = crate::commands::approved::write_dialog_file(path, "md", content.as_bytes()).map_err(UserError::Invalid)?;
    Ok(Some(path.to_string_lossy().into_owned()))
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
pub async fn user_export_backup(app: AppHandle, password: Option<String>) -> Result<Option<String>> {
    // KDF, file dialog and write on the blocking pool, never on an async runtime worker
    blocking(move || export_backup(&app, password)).await
}

/// The store, for commands that run on the blocking pool (`State` cannot move there).
fn user_store(app: &AppHandle) -> Result<State<'_, UserStore>> {
    app.try_state::<UserStore>().ok_or_else(|| UserError::Unavailable("user data".into()))
}

fn export_backup(app: &AppHandle, password: Option<String>) -> Result<Option<String>> {
    let store = user_store(app)?;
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
    let path: PathBuf = path.into_path().map_err(|e| UserError::Invalid(e.to_string()))?;
    // Never over a file the dialog did not confirm (`approved::write_dialog_file`).
    let path = crate::commands::approved::write_dialog_file(path, backup::EXTENSION, &bytes).map_err(UserError::Invalid)?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickedBackup {
    pub name: String,
    /// `studio` (own backup) or `socinusBible` (backup of the mobile app).
    pub source: &'static str,
    pub encrypted: bool,
    /// Contents (only for unencrypted backups): what the import will bring.
    pub counts: Option<Counts>,
    /// Socinus Bible backups: entries that cannot be placed and lists Studio has no counterpart for.
    pub report: Option<mobile::Report>,
}

/// A chosen backup file, converted (Socinus Bible) or opened (Studio, unless encrypted).
fn open_any(app: &AppHandle, bytes: &[u8], password: Option<&str>) -> Result<(backup::BackupData, Option<mobile::Report>)> {
    if mobile::is_mobile_backup(bytes) {
        let state = app.state::<AppState>();
        let content = state.store().map_err(UserError::from)?;
        let (data, report) = mobile::convert(bytes, &crate::commands::locate::ContentResolver(&content))?;
        return Ok((data, Some(report)));
    }
    Ok((backup::open(bytes, password)?, None))
}

/// Lets the user choose a backup file to import (a Studio backup or a Socinus Bible backup). Only
/// this file can then be imported.
#[tauri::command]
pub async fn user_pick_backup(app: AppHandle) -> Result<Option<PickedBackup>> {
    blocking(move || pick_backup(&app)).await
}

fn pick_backup(app: &AppHandle) -> Result<Option<PickedBackup>> {
    let store = user_store(app)?;
    let Some(path) = app
        .dialog()
        .file()
        .add_filter("Socinus Studio / Socinus Bible backup", &[backup::EXTENSION, "json"])
        .blocking_pick_file()
    else {
        return Ok(None);
    };
    let path: PathBuf = path.into_path().map_err(|e| UserError::Invalid(e.to_string()))?;
    let bytes = read_backup_file(&path)?;
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let picked = if mobile::is_mobile_backup(&bytes) {
        let (data, report) = open_any(app, &bytes, None)?;
        PickedBackup { name, source: "socinusBible", encrypted: false, counts: Some(data.counts()), report }
    } else {
        let encrypted = backup::is_encrypted(&bytes)?;
        let counts = if encrypted { None } else { Some(backup::open(&bytes, None)?.counts()) };
        PickedBackup { name, source: "studio", encrypted, counts, report: None }
    };
    *store.picked_backup.lock() = Some(path);
    Ok(Some(picked))
}

fn read_backup_file(path: &std::path::Path) -> Result<Vec<u8>> {
    crate::fileio::read_capped(path, backup::MAX_FILE_BYTES).map_err(|e| if crate::fileio::is_too_large(&e) { UserError::Format("file too large".into()) } else { e.into() })
}

/// Imports the backup chosen with `user_pick_backup`.
#[tauri::command]
pub async fn user_import_backup(app: AppHandle, password: Option<String>, mode: ImportMode) -> Result<Counts> {
    blocking(move || import_backup(&app, password, mode)).await
}

fn import_backup(app: &AppHandle, password: Option<String>, mode: ImportMode) -> Result<Counts> {
    let store = user_store(app)?;
    let path = store.picked_backup.lock().clone().ok_or_else(|| UserError::Invalid("no backup file chosen".into()))?;
    let bytes = read_backup_file(&path)?;
    let (data, report) = open_any(app, &bytes, password.as_deref())?;
    // An import rewrites many rows (a replacing one deletes everything first): snapshot before.
    store.snapshot("before-import")?;
    let act = Act::new(if report.is_some() { "undo.mobile.import" } else { "undo.backup.import" });
    let counts = restore_journaled(app, &store, &data, mode, act)?;
    *store.picked_backup.lock() = None;
    Ok(counts)
}

/// Restores backup data into `user.db` with the undo timeline kept consistent (backup import and
/// full-backup restore alike). Merging is one undoable action. Replacing deletes everything first:
/// far too large to journal, and the older entries would replay against rows the restore reused
/// (bringing back deleted rows, or conflicts). They are discarded, and History shows the restore
/// as "cannot be undone"; the caller's safety snapshot is the way back.
pub(crate) fn restore_journaled(app: &AppHandle, store: &UserStore, data: &backup::BackupData, mode: ImportMode, act: Act) -> Result<Counts> {
    if !matches!(mode, ImportMode::Replace) {
        return undoable_mut(app, store, "all", act, |c| backup::restore(c, data, mode));
    }
    // The player lets go of its book first: a later save of it would write its place, newer than
    // the backup's, over the restored one.
    if data.audiobooks.is_some() {
        if let Err(e) = app.state::<crate::audiobooks::player::Player>().release() {
            log::warn!("replacing restore: the audiobook player did not let go of its book: {e}");
        }
    }
    let counts = store.with(|c| {
        let counts = backup::restore(c, data, mode)?;
        if let Err(e) = restart_timeline(c, act) {
            log::warn!("undo timeline not reset after a replacing restore: {e}");
        }
        Ok(counts)
    })?;
    let _ = app.emit(CHANGED_EVENT, serde_json::json!({ "area": "all" }));
    let _ = app.emit(crate::commands::undo::UNDO_CHANGED_EVENT, ());
    crate::commands::undo::too_large(app);
    Ok(counts)
}

/// After a replacing restore: the old timeline goes, one "cannot be undone" entry stays.
fn restart_timeline(c: &rusqlite::Connection, act: Act) -> Result<()> {
    crate::user::undo::clear(c)?;
    crate::user::undo::record_info(c, act.arg("tooLarge", true))?;
    Ok(())
}

// ---- reading plans ---------------------------------------------------------------------------

#[tauri::command]
pub fn user_plans(store: State<'_, UserStore>) -> Result<Vec<PlanProgress>> {
    store.with(|c| plans::list(c))
}

/// Starts (or restarts) a plan; `start_day` = calendar day of plan day 1 (days since 1970-01-01).
#[tauri::command]
pub fn user_plan_start(app: AppHandle, store: State<'_, UserStore>, plan_id: String, start_day: i64) -> Result<PlanProgress> {
    undoable(&app, &store, "plans", Act::new("undo.plan.start").arg("plan", plan_id.as_str()), |c| plans::start(c, &plan_id, start_day))
}

#[tauri::command]
pub fn user_plan_set_active(app: AppHandle, store: State<'_, UserStore>, plan_id: String, active: bool) -> Result<PlanProgress> {
    undoable(&app, &store, "plans", Act::new(if active { "undo.plan.resume" } else { "undo.plan.pause" }).arg("plan", plan_id.as_str()), |c| plans::set_active(c, &plan_id, active))
}

/// Ticks or unticks a plan day; `chapters` (the day's whole chapters, computed by the UI from the
/// plan) count as read in the reading progress, in the same undo step (`user::reading::plan_day`).
#[tauri::command]
pub fn user_plan_mark(
    app: AppHandle,
    store: State<'_, UserStore>,
    plan_id: String,
    day: i64,
    done: bool,
    chapters: Option<Vec<crate::user::reading::ChapterRef>>,
) -> Result<PlanProgress> {
    undoable(&app, &store, "plans", Act::new(if done { "undo.plan.mark" } else { "undo.plan.unmark" }).arg("plan", plan_id.as_str()).arg("day", day), |c| {
        let p = plans::set_day(c, &plan_id, day, done)?;
        crate::user::reading::plan_day(c, &plan_id, day, done, chapters.as_deref().unwrap_or_default())?;
        Ok(p)
    })
}

#[tauri::command]
pub fn user_plan_remove(app: AppHandle, store: State<'_, UserStore>, plan_id: String) -> Result<()> {
    undoable(&app, &store, "plans", Act::new("undo.plan.remove").arg("plan", plan_id.as_str()), |c| plans::remove(c, &plan_id))
}

// ---- objection trainer (N01) -----------------------------------------------------------------

#[tauri::command]
pub fn user_drill_cards(store: State<'_, UserStore>) -> Result<Vec<DrillCard>> {
    store.with(|c| drill::list(c))
}

/// Stores a card state computed by the trainer (SM-2 in `src/panels/drill/sm2.ts`).
#[tauri::command]
pub fn user_drill_save(app: AppHandle, store: State<'_, UserStore>, card: DrillCard) -> Result<DrillCard> {
    undoable(&app, &store, "drill", Act::new("undo.drill.practice").coalesce(format!("practice:drill:{}", card.last_day)), |c| drill::save(c, &card))
}

/// Forgets the cards of one dossier, or all cards.
#[tauri::command]
pub fn user_drill_reset(app: AppHandle, store: State<'_, UserStore>, dossier: Option<String>) -> Result<usize> {
    undoable(&app, &store, "drill", Act::new("undo.drill.reset"), |c| drill::reset(c, dossier.as_deref()))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A study resolving its quotes after every change: a quote shown before costs the read brake
    /// nothing within the recharge window; a new one costs one unit; equal anchors share a key.
    #[test]
    fn quotes_shown_again_are_not_charged_again() {
        let verse = |v: Option<&str>| Anchor::Bible { version: v.map(str::to_string), canon_from: 43_001_001, canon_to: 43_001_001, word_from: None, word_to: None };
        assert_eq!(quote_read_key(&verse(None), "NA28"), quote_read_key(&verse(Some("NA28")), "LUT1912"));
        assert_ne!(quote_read_key(&verse(Some("NA28")), "NA28"), quote_read_key(&verse(Some("SBLGNT")), "NA28"));
        let work = Anchor::Work { work_slug: "racovian".into(), lang: "la".into(), block_id: 7, char_start: 0, char_end: 40 };
        let keys = vec![quote_read_key(&verse(Some("NA28")), "NA28"), quote_read_key(&work, "NA28")];
        let used = || crate::guard::read_units_recorded(ReadKind::Excerpt);
        let before = used();
        guard::check_read_seen(ReadKind::Excerpt, &keys).unwrap();
        assert_eq!(used() - before, 2);
        for _ in 0..20 {
            guard::check_read_seen(ReadKind::Excerpt, &keys).unwrap();
        }
        assert_eq!(used() - before, 2, "shown again: not charged again");
    }

    /// After a replacing restore the old timeline is gone (its replays would hit reused rows);
    /// one "cannot be undone" entry is left.
    #[test]
    fn a_replacing_restore_restarts_the_undo_timeline() {
        let mut c = crate::user::open_memory().unwrap();
        for i in 0..3 {
            crate::user::undo::action(&mut c, Act::new("undo.doc.create"), |tx| {
                tx.execute("INSERT INTO note_document (title, doc_json, plain_text, created_at, updated_at, kind) VALUES (?1, '{}', '', 0, 0, 'note')", [format!("d{i}")])?;
                Ok(())
            })
            .unwrap();
        }
        let n = |c: &rusqlite::Connection| c.query_row("SELECT count(*) FROM undo_action", [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!(n(&c), 3);
        restart_timeline(&c, Act::new("undo.backup.import")).unwrap();
        assert_eq!(n(&c), 1);
        let label: String = c.query_row("SELECT label_args FROM undo_action", [], |r| r.get(0)).unwrap();
        assert!(label.contains("tooLarge"), "{label}");
    }

    /// QA 0.4.0 R2-N6: a backup path that is a FIFO fails at once instead of blocking.
    #[cfg(unix)]
    #[test]
    fn a_fifo_as_backup_file_fails_without_blocking() {
        let p = crate::fileio::test_support::fifo("user-backup");
        assert_eq!(crate::fileio::test_support::within_2s(move || read_backup_file(&p).is_err()), Some(true));
    }

    #[test]
    fn backup_name_has_a_date() {
        let n = default_backup_name();
        assert!(n.starts_with("Socinus-Studio-20"));
        assert!(n.ends_with(".szbackup"));
    }

    #[test]
    fn markdown_names() {
        assert_eq!(markdown_name("Jak 1,19–27: Hören"), "Jak 1_19_27_ Hören.md");
        assert_eq!(markdown_name("  "), "Socinus-Studio.md");
    }
}

#[cfg(all(test, has_material))]
pub(crate) mod content_tests {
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
    fn resolves_bible_passages_free_and_work_passages_protected() {
        let Some(s) = store() else { return };
        let lut = resolve_one(&s, &Anchor::Bible { version: Some("LUT1912".into()), canon_from: 43_003_016, canon_to: 43_003_017, word_from: None, word_to: None }, "LUT1912");
        assert_eq!(lut.parts.len(), 2);
        assert!(lut.parts[0].text.starts_with("Also hat Gott"));
        assert!(!lut.protected);
        let rnt = resolve_one(&s, &Anchor::Bible { version: Some("RNT1630".into()), canon_from: 43_003_016, canon_to: 43_003_016, word_from: None, word_to: None }, "LUT1912");
        assert!(!rnt.protected, "the Racovian NT is free since 2026-12-14");
        assert_eq!(rnt.parts.len(), 1, "{:?}", rnt.error);
        let wide = resolve_one(&s, &Anchor::Bible { version: Some("RNT1630".into()), canon_from: 43_003_016, canon_to: 43_004_001, word_from: None, word_to: None }, "LUT1912");
        assert!(wide.error.is_none() && wide.parts.len() > 2, "a free passage may span chapters: {:?}", wide.error);
        let work = resolve_one(&s, &Anchor::Work { work_slug: "x".into(), lang: "de".into(), block_id: 1, char_start: 0, char_end: 5 }, "LUT1912");
        assert!(work.protected);
    }

    #[test]
    fn note_export_grants_quotes_from_several_sections() {
        let Some(s) = store() else { return };
        let s = std::sync::Arc::new(s);
        guard::attach_content(s.clone());
        let blocks: Vec<(String, String, i64)> = s
            .with(Db::Library, |c| {
                let mut stmt = c.prepare(
                    "SELECT w.slug, w.lang, min(b.id) FROM block b JOIN section s ON s.id = b.section_id JOIN work w ON w.id = s.work_id
                      WHERE b.type = 'p' AND length(b.json) > 400 GROUP BY s.id LIMIT 2",
                )?;
                let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<std::result::Result<Vec<_>, _>>()?;
                Ok(rows)
            })
            .unwrap();
        assert_eq!(blocks.len(), 2);
        let work = |(slug, lang, id): &(String, String, i64)| Anchor::Work { work_slug: slug.clone(), lang: lang.clone(), block_id: *id, char_start: 0, char_end: 100 };
        let lut = Anchor::Bible { version: Some("LUT1912".into()), canon_from: 43_003_016, canon_to: 43_003_016, word_from: None, word_to: None };
        let out = export_quotes_in(&s, &[work(&blocks[0]), work(&blocks[1]), lut], "LUT1912").unwrap();
        assert!(out[0].protected);
        for q in &out[..2] {
            let text = q.text.as_deref().expect("both sections granted");
            assert!(text.chars().count() <= 100 && text.chars().count() > 20);
            assert!(!q.truncated);
            assert!(q.citation.len() > 3);
        }
        assert!(!out[2].protected);
        assert!(out[2].text.as_deref().unwrap().starts_with("Also hat Gott"));
    }

    /// Socinian quotes of at least `works` different works, gathered like the study builder does
    /// (one quote per work and passage) over passages much discussed by the Socinians. Quotes the
    /// builder anchors on a heading block are skipped: the PDF templates never set headings as quotes.
    pub(crate) fn socinian_quotes(s: &crate::content::ContentStore, works: usize) -> Vec<crate::commands::study::StudyQuoteSource> {
        const PASSAGES: [(i64, i64); 12] = [
            (43_001_001, 43_001_014),
            (43_003_016, 43_003_018),
            (43_008_058, 43_008_058),
            (43_010_030, 43_010_036),
            (43_017_003, 43_017_005),
            (45_009_005, 45_009_005),
            (46_008_006, 46_008_006),
            (50_002_006, 50_002_011),
            (51_001_015, 51_001_017),
            (54_002_005, 54_002_006),
            (58_001_008, 58_001_010),
            (40_028_019, 40_028_019),
        ];
        let mut seen = std::collections::HashSet::new();
        let mut out = Vec::new();
        for (from, to) in PASSAGES {
            for q in crate::commands::study::sources_in(s, from, to, "de").unwrap().quotes {
                let kind: String = s.with(Db::Library, |c| Ok(c.query_row("SELECT type FROM block WHERE id = ?1", [q.block_id], |r| r.get(0))?)).unwrap();
                if kind == "p" && seen.insert(q.work_id) {
                    out.push(q);
                }
            }
            if out.len() >= works {
                break;
            }
        }
        out
    }

    /// Export rule v2: a Bible study with many Socinian quotes from different works exports all
    /// of them verbatim (Markdown path), each with its own citation.
    #[test]
    fn bible_study_exports_many_socinian_quotes_verbatim() {
        let Some(s) = store() else { return };
        let s = std::sync::Arc::new(s);
        guard::attach_content(s.clone());
        let quotes = socinian_quotes(&s, 12);
        assert!(quotes.len() >= 10, "only {} works cite the passages", quotes.len());
        let mut anchors: Vec<Anchor> = vec![Anchor::Bible { version: Some("LUT1912".into()), canon_from: 59_001_019, canon_to: 59_001_027, word_from: None, word_to: None }];
        anchors.extend(quotes.iter().map(|q| q.anchor.clone()));
        let out = export_quotes_in(&s, &anchors, "LUT1912").unwrap();
        assert!(out[0].text.as_deref().unwrap().contains("Täter des Worts"));
        let mut chars = 0;
        for (q, src) in out[1..].iter().zip(&quotes) {
            let Anchor::Work { block_id, char_start, char_end, .. } = &src.anchor else { panic!("work anchor") };
            let block = guard::Lookup::block(s.as_ref(), src.work_id, *block_id).unwrap();
            let expected: String = block.text.chars().skip(*char_start as usize).take((char_end - char_start) as usize).collect();
            assert!(q.protected);
            assert!(!q.truncated, "{}: within the limits nothing is cut", src.citation);
            assert_eq!(q.text.as_deref(), Some(expected.trim()), "{}: verbatim", src.citation);
            assert_eq!(q.citation, src.citation, "own citation per quote");
            chars += expected.chars().count();
        }
        let distinct: std::collections::HashSet<&str> = out[1..].iter().map(|q| q.citation.as_str()).collect();
        assert_eq!(distinct.len(), quotes.len());
        eprintln!("study export: {} Socinian quotes from {} works verbatim, {chars} protected characters", quotes.len(), quotes.len());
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
        assert!(!e.grant.truncated, "the Racovian NT passes whole");
        assert!(!e.has_protected && e.units() == 0);
        assert!(e.grant.citation.is_none());
    }
}
