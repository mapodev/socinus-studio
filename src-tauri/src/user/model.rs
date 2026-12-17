//! Row types and read/write functions for user data. All functions take a connection; the
//! commands (`commands::user`) lock it and announce changes.

use rusqlite::{params, params_from_iter, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{now_ms, structured, Anchor, Result, UserError, ANCHOR_COLUMNS};

pub const COLORS: [&str; 5] = ["yellow", "green", "teal", "blue", "violet"];
pub const STYLES: [&str; 2] = ["fill", "underline"];
const MAX_TEXT: usize = 100_000;
const MAX_NAME: usize = 200;
const MAX_TAG: usize = 60;
pub const HISTORY_KEEP: i64 = 500;

fn check_len(what: &str, s: &str, max: usize) -> Result<()> {
    if s.chars().count() > max {
        return Err(UserError::Invalid(format!("{what} too long")));
    }
    Ok(())
}

fn ensure_changed(n: usize) -> Result<()> {
    if n == 0 {
        Err(UserError::NotFound)
    } else {
        Ok(())
    }
}

fn anchor_placeholders() -> &'static str {
    "?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?"
}

/// Bible anchors overlapping [from, to]; `version` restricts to anchors without edition or with
/// this edition.
fn bible_filter(version: &Option<String>) -> &'static str {
    if version.is_some() {
        "anchor_type = 'bible' AND canon_from <= ?2 AND canon_to >= ?1 AND (version IS NULL OR version = ?3)"
    } else {
        "anchor_type = 'bible' AND canon_from <= ?2 AND canon_to >= ?1"
    }
}

// ---------------------------------------------------------------------------------------------
// Highlights

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Highlight {
    pub id: i64,
    pub anchor: Anchor,
    pub color: String,
    pub style: String,
    pub created_at: i64,
    pub updated_at: i64,
}

fn check_mark(color: &str, style: &str) -> Result<()> {
    if !COLORS.contains(&color) {
        return Err(UserError::Invalid(format!("unknown color {color}")));
    }
    if !STYLES.contains(&style) {
        return Err(UserError::Invalid(format!("unknown style {style}")));
    }
    Ok(())
}

pub(super) fn highlight_row(r: &Row<'_>) -> rusqlite::Result<Highlight> {
    Ok(Highlight {
        id: r.get(0)?,
        color: r.get(1)?,
        style: r.get(2)?,
        created_at: r.get(3)?,
        updated_at: r.get(4)?,
        anchor: Anchor::from_row(r, 5)?,
    })
}

pub(super) const HIGHLIGHT_SELECT: &str = "SELECT id, color, style, created_at, updated_at, ";

pub fn add_highlight(c: &Connection, anchor: &Anchor, color: &str, style: &str) -> Result<Highlight> {
    anchor.validate()?;
    check_mark(color, style)?;
    let now = now_ms();
    let mut values: Vec<rusqlite::types::Value> = anchor.values().to_vec();
    values.extend([color.to_string().into(), style.to_string().into(), now.into(), now.into()]);
    c.execute(
        &format!("INSERT INTO highlight ({ANCHOR_COLUMNS}, color, style, created_at, updated_at) VALUES ({}, ?, ?, ?, ?)", anchor_placeholders()),
        params_from_iter(values),
    )?;
    get_highlight(c, c.last_insert_rowid())
}

pub fn get_highlight(c: &Connection, id: i64) -> Result<Highlight> {
    c.query_row(&format!("{HIGHLIGHT_SELECT}{ANCHOR_COLUMNS} FROM highlight WHERE id = ?1"), [id], highlight_row)
        .optional()?
        .ok_or(UserError::NotFound)
}

pub fn update_highlight(c: &Connection, id: i64, color: &str, style: &str) -> Result<Highlight> {
    check_mark(color, style)?;
    ensure_changed(c.execute("UPDATE highlight SET color = ?2, style = ?3, updated_at = ?4 WHERE id = ?1", params![id, color, style, now_ms()])?)?;
    get_highlight(c, id)
}

pub fn delete_highlight(c: &Connection, id: i64) -> Result<()> {
    ensure_changed(c.execute("DELETE FROM highlight WHERE id = ?1", [id])?)
}

pub fn highlights_bible(c: &Connection, from: i64, to: i64, version: &Option<String>) -> Result<Vec<Highlight>> {
    let sql = format!("{HIGHLIGHT_SELECT}{ANCHOR_COLUMNS} FROM highlight WHERE {} ORDER BY canon_from, id", bible_filter(version));
    let mut stmt = c.prepare(&sql)?;
    let rows = match version {
        Some(v) => stmt.query_map(params![from, to, v], highlight_row)?.collect::<rusqlite::Result<Vec<_>>>()?,
        None => stmt.query_map(params![from, to], highlight_row)?.collect::<rusqlite::Result<Vec<_>>>()?,
    };
    Ok(rows)
}

pub fn highlights_work(c: &Connection, work_slug: &str, lang: &str) -> Result<Vec<Highlight>> {
    let mut stmt = c.prepare(&format!(
        "{HIGHLIGHT_SELECT}{ANCHOR_COLUMNS} FROM highlight WHERE anchor_type = 'work' AND work_slug = ?1 AND lang = ?2 ORDER BY block_id, char_start"
    ))?;
    let rows = stmt.query_map(params![work_slug, lang], highlight_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub fn all_highlights(c: &Connection) -> Result<Vec<Highlight>> {
    let mut stmt = c.prepare(&format!("{HIGHLIGHT_SELECT}{ANCHOR_COLUMNS} FROM highlight ORDER BY id"))?;
    let rows = stmt.query_map([], highlight_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

// ---------------------------------------------------------------------------------------------
// Tags

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tag {
    pub id: i64,
    pub name: String,
    /// How many documents and notes carry it.
    pub count: i64,
}

/// Normalizes tags: trimmed, whitespace collapsed, no duplicates (case-insensitive).
pub fn normalize_tags(names: &[String]) -> Result<Vec<String>> {
    let mut out: Vec<String> = Vec::new();
    for n in names {
        let n = n.split_whitespace().collect::<Vec<_>>().join(" ");
        let n = n.trim_start_matches('#').to_string();
        if n.is_empty() {
            continue;
        }
        check_len("tag", &n, MAX_TAG)?;
        if !out.iter().any(|o| o.to_lowercase() == n.to_lowercase()) {
            out.push(n);
        }
    }
    if out.len() > 50 {
        return Err(UserError::Invalid("too many tags".into()));
    }
    Ok(out)
}

pub(crate) fn set_tags(c: &Connection, owner: &str, owner_id: i64, names: &[String]) -> Result<Vec<String>> {
    let names = normalize_tags(names)?;
    // Only the links that differ are written: an unchanged tag list writes no row (the undo
    // journal then holds just the document change of an autosave).
    let mut keep: Vec<i64> = Vec::with_capacity(names.len());
    for n in &names {
        c.execute("INSERT OR IGNORE INTO tag (name, created_at) VALUES (?1, ?2)", params![n, now_ms()])?;
        let tag_id: i64 = c.query_row("SELECT id FROM tag WHERE name = ?1", [n], |r| r.get(0))?;
        c.execute("INSERT OR IGNORE INTO tag_link (tag_id, owner, owner_id) VALUES (?1, ?2, ?3)", params![tag_id, owner, owner_id])?;
        keep.push(tag_id);
    }
    let keep = serde_json::to_string(&keep).map_err(|e| UserError::Invalid(e.to_string()))?;
    c.execute(
        "DELETE FROM tag_link WHERE owner = ?1 AND owner_id = ?2 AND tag_id NOT IN (SELECT value FROM json_each(?3))",
        params![owner, owner_id, keep],
    )?;
    remove_orphan_tags(c)?;
    Ok(names)
}

fn remove_orphan_tags(c: &Connection) -> Result<()> {
    c.execute("DELETE FROM tag WHERE id NOT IN (SELECT tag_id FROM tag_link)", [])?;
    Ok(())
}

fn tags_of(c: &Connection, owner: &str, owner_id: i64) -> Result<Vec<String>> {
    let mut stmt = c.prepare_cached(
        "SELECT t.name FROM tag t JOIN tag_link l ON l.tag_id = t.id WHERE l.owner = ?1 AND l.owner_id = ?2 ORDER BY t.name COLLATE NOCASE",
    )?;
    let rows = stmt.query_map(params![owner, owner_id], |r| r.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
    Ok(rows)
}

pub fn list_tags(c: &Connection) -> Result<Vec<Tag>> {
    let mut stmt = c.prepare(
        "SELECT t.id, t.name, (SELECT count(*) FROM tag_link l WHERE l.tag_id = t.id) FROM tag t ORDER BY t.name COLLATE NOCASE",
    )?;
    let rows = stmt
        .query_map([], |r| Ok(Tag { id: r.get(0)?, name: r.get(1)?, count: r.get(2)? }))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// Renames a tag; if the new name already exists, both are merged.
pub fn rename_tag(c: &mut Connection, id: i64, name: &str) -> Result<()> {
    let name = normalize_tags(&[name.to_string()])?.into_iter().next().ok_or_else(|| UserError::Invalid("empty tag".into()))?;
    let tx = c.transaction()?;
    let existing: Option<i64> = tx.query_row("SELECT id FROM tag WHERE name = ?1 AND id <> ?2", params![name, id], |r| r.get(0)).optional()?;
    match existing {
        Some(other) => {
            tx.execute("INSERT OR IGNORE INTO tag_link (tag_id, owner, owner_id) SELECT ?1, owner, owner_id FROM tag_link WHERE tag_id = ?2", params![other, id])?;
            ensure_changed(tx.execute("DELETE FROM tag WHERE id = ?1", [id])?)?;
        }
        None => ensure_changed(tx.execute("UPDATE tag SET name = ?2 WHERE id = ?1", params![id, name])?)?,
    }
    tx.commit()?;
    Ok(())
}

pub fn delete_tag(c: &Connection, id: i64) -> Result<()> {
    ensure_changed(c.execute("DELETE FROM tag WHERE id = ?1", [id])?)
}

// ---------------------------------------------------------------------------------------------
// Notes at passages

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub id: i64,
    pub anchor: Anchor,
    pub body: String,
    #[serde(default)]
    pub tags: Vec<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

const NOTE_SELECT: &str = "SELECT id, body, created_at, updated_at, ";

fn note_row(r: &Row<'_>) -> rusqlite::Result<Note> {
    Ok(Note { id: r.get(0)?, body: r.get(1)?, created_at: r.get(2)?, updated_at: r.get(3)?, anchor: Anchor::from_row(r, 4)?, tags: vec![] })
}

fn with_note_tags(c: &Connection, mut notes: Vec<Note>) -> Result<Vec<Note>> {
    for n in &mut notes {
        n.tags = tags_of(c, "note", n.id)?;
    }
    Ok(notes)
}

pub fn add_note(c: &mut Connection, anchor: &Anchor, body: &str, tags: &[String]) -> Result<Note> {
    anchor.validate()?;
    check_len("note", body, MAX_TEXT)?;
    let now = now_ms();
    let tx = c.transaction()?;
    let mut values: Vec<rusqlite::types::Value> = anchor.values().to_vec();
    values.extend([body.to_string().into(), now.into(), now.into()]);
    tx.execute(
        &format!("INSERT INTO note ({ANCHOR_COLUMNS}, body, created_at, updated_at) VALUES ({}, ?, ?, ?)", anchor_placeholders()),
        params_from_iter(values),
    )?;
    let id = tx.last_insert_rowid();
    set_tags(&tx, "note", id, tags)?;
    tx.commit()?;
    get_note(c, id)
}

pub fn get_note(c: &Connection, id: i64) -> Result<Note> {
    let n = c
        .query_row(&format!("{NOTE_SELECT}{ANCHOR_COLUMNS} FROM note WHERE id = ?1"), [id], note_row)
        .optional()?
        .ok_or(UserError::NotFound)?;
    Ok(with_note_tags(c, vec![n])?.remove(0))
}

pub fn update_note(c: &mut Connection, id: i64, body: &str, tags: &[String]) -> Result<Note> {
    check_len("note", body, MAX_TEXT)?;
    let tx = c.transaction()?;
    ensure_changed(tx.execute("UPDATE note SET body = ?2, updated_at = ?3 WHERE id = ?1", params![id, body, now_ms()])?)?;
    set_tags(&tx, "note", id, tags)?;
    tx.commit()?;
    get_note(c, id)
}

pub fn delete_note(c: &Connection, id: i64) -> Result<()> {
    ensure_changed(c.execute("DELETE FROM note WHERE id = ?1", [id])?)?;
    remove_orphan_tags(c)
}

pub fn notes_bible(c: &Connection, from: i64, to: i64, version: &Option<String>) -> Result<Vec<Note>> {
    let sql = format!("{NOTE_SELECT}{ANCHOR_COLUMNS} FROM note WHERE {} ORDER BY canon_from, id", bible_filter(version));
    let mut stmt = c.prepare(&sql)?;
    let rows = match version {
        Some(v) => stmt.query_map(params![from, to, v], note_row)?.collect::<rusqlite::Result<Vec<_>>>()?,
        None => stmt.query_map(params![from, to], note_row)?.collect::<rusqlite::Result<Vec<_>>>()?,
    };
    with_note_tags(c, rows)
}

pub fn notes_work(c: &Connection, work_slug: &str, lang: &str) -> Result<Vec<Note>> {
    let mut stmt = c.prepare(&format!(
        "{NOTE_SELECT}{ANCHOR_COLUMNS} FROM note WHERE anchor_type = 'work' AND work_slug = ?1 AND lang = ?2 ORDER BY block_id, char_start"
    ))?;
    let rows = stmt.query_map(params![work_slug, lang], note_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    with_note_tags(c, rows)
}

pub fn all_notes(c: &Connection) -> Result<Vec<Note>> {
    let mut stmt = c.prepare(&format!("{NOTE_SELECT}{ANCHOR_COLUMNS} FROM note ORDER BY id"))?;
    let rows = stmt.query_map([], note_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    with_note_tags(c, rows)
}

// ---------------------------------------------------------------------------------------------
// Note documents (notes, Bible studies, sermons) and folders

fn default_kind() -> String {
    "note".into()
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteDocument {
    pub id: i64,
    pub title: String,
    /// `note` (ProseMirror JSON, see `doc`), `study` or `sermon` (typed JSON, see `structured`).
    #[serde(default = "default_kind")]
    pub kind: String,
    #[serde(default)]
    pub folder_id: Option<i64>,
    /// Document body (sanitized).
    pub doc: Value,
    #[serde(default)]
    pub tags: Vec<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteDocumentSummary {
    pub id: i64,
    pub title: String,
    pub kind: String,
    pub folder_id: Option<i64>,
    pub tags: Vec<String>,
    /// Beginning of the plain text.
    pub snippet: String,
    pub created_at: i64,
    pub updated_at: i64,
}

/// Which documents a list shows.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DocumentFilter {
    pub tag: Option<String>,
    /// `Some(0)`: documents outside every folder.
    pub folder_id: Option<i64>,
    pub kind: Option<String>,
    /// At most this many documents, the most recently changed (the menu's recent documents);
    /// excerpts and tags are read for those only.
    pub limit: Option<u32>,
}

fn check_folder(c: &Connection, folder_id: Option<i64>) -> Result<()> {
    if let Some(id) = folder_id {
        let exists: bool = c.query_row("SELECT EXISTS (SELECT 1 FROM folder WHERE id = ?1)", [id], |r| r.get(0))?;
        if !exists {
            return Err(UserError::Invalid("unknown folder".into()));
        }
    }
    Ok(())
}

/// `len` characters of `text` from about `len / 3` before `around` (or from the start), with
/// whitespace folded and `…` where text was cut. Walks only the characters it needs.
fn snippet(text: &str, around: Option<usize>, len: usize) -> String {
    let start = around.map(|a| a.saturating_sub(len / 3)).unwrap_or(0);
    let mut chars = text.chars();
    let skipped = chars.by_ref().take(start).count();
    let part: String = chars.by_ref().take(len).collect();
    let mut s = part.split_whitespace().collect::<Vec<_>>().join(" ");
    if skipped > 0 {
        s.insert_str(0, "… ");
    }
    if chars.next().is_some() {
        s.push_str(" …");
    }
    s
}

/// Characters of `plain_text` a list reads for its snippet (more than [`LIST_SNIPPET`], so the
/// snippet knows whether it was cut).
const LIST_TEXT: i64 = 200;
/// Characters of a document's snippet in lists.
const LIST_SNIPPET: usize = 140;

/// Creates a document; `kind` decides how the body is checked (`structured::sanitize`).
pub fn create_document(
    c: &mut Connection,
    kind: &str,
    folder_id: Option<i64>,
    title: &str,
    doc_value: &Value,
    tags: &[String],
) -> Result<NoteDocument> {
    check_len("title", title, MAX_NAME)?;
    let (clean, text) = structured::sanitize(kind, doc_value)?;
    check_folder(c, folder_id)?;
    let now = now_ms();
    let tx = c.transaction()?;
    tx.execute(
        "INSERT INTO note_document (title, kind, folder_id, doc_json, plain_text, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
        params![title.trim(), kind, folder_id, clean.to_string(), text, now],
    )?;
    let id = tx.last_insert_rowid();
    set_tags(&tx, "document", id, tags)?;
    tx.commit()?;
    get_document(c, id)
}

pub fn get_document(c: &Connection, id: i64) -> Result<NoteDocument> {
    type Row6 = (String, String, Option<i64>, String, i64, i64);
    let (title, kind, folder_id, json, created_at, updated_at): Row6 = c
        .query_row("SELECT title, kind, folder_id, doc_json, created_at, updated_at FROM note_document WHERE id = ?1", [id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?))
        })
        .optional()?
        .ok_or(UserError::NotFound)?;
    let doc: Value = serde_json::from_str(&json).map_err(|e| UserError::Invalid(e.to_string()))?;
    Ok(NoteDocument { id, title, kind, folder_id, doc, tags: tags_of(c, "document", id)?, created_at, updated_at })
}

/// Saves title, body and tags; the kind of a document never changes.
pub fn update_document(c: &mut Connection, id: i64, title: &str, doc_value: &Value, tags: &[String]) -> Result<NoteDocument> {
    check_len("title", title, MAX_NAME)?;
    let kind: String =
        c.query_row("SELECT kind FROM note_document WHERE id = ?1", [id], |r| r.get(0)).optional()?.ok_or(UserError::NotFound)?;
    let (clean, text) = structured::sanitize(&kind, doc_value)?;
    let tx = c.transaction()?;
    ensure_changed(tx.execute(
        "UPDATE note_document SET title = ?2, doc_json = ?3, plain_text = ?4, updated_at = ?5 WHERE id = ?1",
        params![id, title.trim(), clean.to_string(), text, now_ms()],
    )?)?;
    set_tags(&tx, "document", id, tags)?;
    tx.commit()?;
    get_document(c, id)
}

/// What [`save_document`] did.
#[derive(Debug, Clone)]
pub struct Saved {
    /// The document as it is now (after a restore: the new document).
    pub document: NoteDocument,
    /// The document the edit went into instead of `id`: a conflict copy, or (`restored`) a new
    /// document because `id` was deleted meanwhile.
    pub conflict_copy: Option<NoteDocument>,
    pub restored: bool,
}

/// The kind of a document body: studies and sermons name it, everything else is a note.
fn kind_of_body(doc_value: &Value) -> &'static str {
    match doc_value.get("kind").and_then(Value::as_str) {
        Some("study") => "study",
        Some("sermon") => "sermon",
        _ => "note",
    }
}

/// Whether an edit differs from the current document in body, title or tags.
fn edit_differs(cur: &NoteDocument, title: &str, doc_value: &Value, tags: &[String]) -> Result<bool> {
    let fold = |v: &[String]| {
        let mut v: Vec<String> = v.iter().map(|t| t.to_lowercase()).collect();
        v.sort();
        v
    };
    Ok(structured::sanitize(&cur.kind, doc_value)?.0 != cur.doc || title.trim() != cur.title || fold(&normalize_tags(tags)?) != fold(&cur.tags))
}

/// Saves an editor's state written on top of the version it loaded (`base` = that version's
/// `updated_at`). When the document changed meanwhile (sync, another window, undo) and the edit
/// differs from it in body, title or tags, the edit does not overwrite it: it becomes a conflict
/// copy beside it (sync §5.5). When the document was deleted meanwhile, the edit becomes a new
/// document (`restored`), so typing that was not saved yet is never lost.
pub fn save_document(c: &mut Connection, id: i64, title: &str, doc_value: &Value, tags: &[String], base: Option<i64>) -> Result<Saved> {
    if let Some(base) = base {
        let cur = match get_document(c, id) {
            Ok(cur) => cur,
            Err(UserError::NotFound) => {
                let copy = create_document(c, kind_of_body(doc_value), None, title, doc_value, tags)?;
                return Ok(Saved { document: copy.clone(), conflict_copy: Some(copy), restored: true });
            }
            Err(e) => return Err(e),
        };
        if cur.updated_at != base && edit_differs(&cur, title, doc_value, tags)? {
            let copy = create_document(c, &cur.kind, cur.folder_id, title, doc_value, tags)?;
            crate::sync::db::mark_conflict_copy(c, "document", id, copy.id, "doc")?;
            return Ok(Saved { document: cur, conflict_copy: Some(copy), restored: false });
        }
    }
    Ok(Saved { document: update_document(c, id, title, doc_value, tags)?, conflict_copy: None, restored: false })
}

/// Moves a document into a folder (`None`: out of every folder).
pub fn move_document(c: &Connection, id: i64, folder_id: Option<i64>) -> Result<()> {
    check_folder(c, folder_id)?;
    ensure_changed(c.execute("UPDATE note_document SET folder_id = ?2 WHERE id = ?1", params![id, folder_id])?)
}

pub fn delete_document(c: &Connection, id: i64) -> Result<()> {
    ensure_changed(c.execute("DELETE FROM note_document WHERE id = ?1", [id])?)?;
    remove_orphan_tags(c)
}

/// Documents, newest first, filtered by tag, folder and kind.
/// Reads only the start of each text and the tags in the same query (lists reload after edits in
/// every window; whole texts and one tag query per document made that slow for large notebooks).
pub fn list_documents(c: &Connection, filter: &DocumentFilter) -> Result<Vec<NoteDocumentSummary>> {
    let mut stmt = c.prepare_cached(
        "SELECT d.id, d.title, d.kind, d.folder_id, substr(d.plain_text, 1, ?4), d.created_at, d.updated_at,
                (SELECT json_group_array(name) FROM (SELECT t.name FROM tag t JOIN tag_link l ON l.tag_id = t.id
                   WHERE l.owner = 'document' AND l.owner_id = d.id ORDER BY t.name COLLATE NOCASE))
           FROM (SELECT p.id FROM note_document p
                  WHERE (?1 IS NULL OR EXISTS (SELECT 1 FROM tag_link l JOIN tag t ON t.id = l.tag_id
                                                WHERE l.owner = 'document' AND l.owner_id = p.id AND t.name = ?1))
                    AND (?2 IS NULL OR (?2 = 0 AND p.folder_id IS NULL) OR p.folder_id = ?2)
                    AND (?3 IS NULL OR p.kind = ?3)
                  ORDER BY p.updated_at DESC, p.id DESC
                  LIMIT coalesce(?5, -1)) pick
           JOIN note_document d ON d.id = pick.id
          ORDER BY d.updated_at DESC, d.id DESC",
    )?;
    let rows = stmt
        .query_map(params![filter.tag, filter.folder_id, filter.kind, LIST_TEXT, filter.limit], |r| {
            let tags: String = r.get(7)?;
            Ok(NoteDocumentSummary {
                id: r.get(0)?,
                title: r.get(1)?,
                kind: r.get(2)?,
                folder_id: r.get(3)?,
                snippet: snippet(&r.get::<_, String>(4)?, None, LIST_SNIPPET),
                created_at: r.get(5)?,
                updated_at: r.get(6)?,
                tags: serde_json::from_str(&tags).unwrap_or_default(),
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub fn all_documents(c: &Connection) -> Result<Vec<NoteDocument>> {
    let ids: Vec<i64> =
        c.prepare("SELECT id FROM note_document ORDER BY id")?.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    ids.into_iter().map(|id| get_document(c, id)).collect()
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    pub id: i64,
    pub name: String,
    pub position: i64,
    #[serde(default)]
    pub document_count: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

fn check_folder_name(name: &str) -> Result<()> {
    if name.trim().is_empty() {
        return Err(UserError::Invalid("name missing".into()));
    }
    check_len("name", name, MAX_NAME)
}

pub fn list_folders(c: &Connection) -> Result<Vec<Folder>> {
    let mut stmt = c.prepare(
        "SELECT f.id, f.name, f.position, f.created_at, f.updated_at,
                (SELECT count(*) FROM note_document d WHERE d.folder_id = f.id)
           FROM folder f ORDER BY f.position, f.id",
    )?;
    let rows = stmt
        .query_map([], |r| {
            Ok(Folder {
                id: r.get(0)?,
                name: r.get(1)?,
                position: r.get(2)?,
                created_at: r.get(3)?,
                updated_at: r.get(4)?,
                document_count: r.get(5)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub fn create_folder(c: &Connection, name: &str) -> Result<Folder> {
    check_folder_name(name)?;
    let now = now_ms();
    let position: i64 = c.query_row("SELECT coalesce(max(position) + 1, 0) FROM folder", [], |r| r.get(0))?;
    c.execute("INSERT INTO folder (name, position, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)", params![name.trim(), position, now])?;
    let id = c.last_insert_rowid();
    list_folders(c)?.into_iter().find(|f| f.id == id).ok_or(UserError::NotFound)
}

pub fn rename_folder(c: &Connection, id: i64, name: &str) -> Result<Folder> {
    check_folder_name(name)?;
    ensure_changed(c.execute("UPDATE folder SET name = ?2, updated_at = ?3 WHERE id = ?1", params![id, name.trim(), now_ms()])?)?;
    list_folders(c)?.into_iter().find(|f| f.id == id).ok_or(UserError::NotFound)
}

/// Deletes a folder; its documents stay, outside every folder.
pub fn delete_folder(c: &Connection, id: i64) -> Result<()> {
    ensure_changed(c.execute("DELETE FROM folder WHERE id = ?1", [id])?)
}

// ---------------------------------------------------------------------------------------------
// Search in notes

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    /// `document` or `note`.
    pub kind: String,
    pub id: i64,
    pub title: String,
    pub snippet: String,
    pub anchor: Option<Anchor>,
    pub tags: Vec<String>,
    pub updated_at: i64,
}

fn like_pattern(q: &str) -> String {
    let escaped = q.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_");
    format!("%{escaped}%")
}

fn find_ci(hay: &str, needle: &str) -> Option<usize> {
    let lower = hay.to_lowercase();
    let n = needle.to_lowercase();
    let byte = lower.find(&n)?;
    // Char position in the lowercased text; precise enough to center the snippet.
    Some(lower[..byte].chars().count())
}

/// Searches titles, texts and tags of documents and notes (at most 200 hits).
pub fn search(c: &Connection, query: &str) -> Result<Vec<SearchHit>> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(vec![]);
    }
    check_len("search term", q, 200)?;
    let pat = like_pattern(q);
    let mut hits = Vec::new();
    let mut stmt = c.prepare(
        "SELECT d.id, d.title, d.plain_text, d.updated_at FROM note_document d
          WHERE d.title LIKE ?1 ESCAPE '\\' OR d.plain_text LIKE ?1 ESCAPE '\\'
             OR EXISTS (SELECT 1 FROM tag_link l JOIN tag t ON t.id = l.tag_id
                         WHERE l.owner = 'document' AND l.owner_id = d.id AND t.name LIKE ?1 ESCAPE '\\')
          ORDER BY d.updated_at DESC LIMIT 200",
    )?;
    let docs = stmt
        .query_map([&pat], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, i64>(3)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (id, title, text, updated_at) in docs {
        hits.push(SearchHit {
            kind: "document".into(),
            id,
            title,
            snippet: snippet(&text, find_ci(&text, q), 160),
            anchor: None,
            tags: tags_of(c, "document", id)?,
            updated_at,
        });
    }
    let mut stmt = c.prepare(&format!(
        "{NOTE_SELECT}{ANCHOR_COLUMNS} FROM note n
          WHERE n.body LIKE ?1 ESCAPE '\\'
             OR EXISTS (SELECT 1 FROM tag_link l JOIN tag t ON t.id = l.tag_id
                         WHERE l.owner = 'note' AND l.owner_id = n.id AND t.name LIKE ?1 ESCAPE '\\')
          ORDER BY n.updated_at DESC LIMIT 200"
    ))?;
    let notes = stmt.query_map([&pat], note_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    for n in with_note_tags(c, notes)? {
        hits.push(SearchHit {
            kind: "note".into(),
            id: n.id,
            title: String::new(),
            snippet: snippet(&n.body, find_ci(&n.body, q), 160),
            anchor: Some(n.anchor),
            tags: n.tags,
            updated_at: n.updated_at,
        });
    }
    hits.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    hits.truncate(200);
    Ok(hits)
}

// ---------------------------------------------------------------------------------------------
// Collections

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Collection {
    pub id: i64,
    pub name: String,
    pub description: String,
    pub position: i64,
    #[serde(default)]
    pub item_count: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionItem {
    pub id: i64,
    pub collection_id: i64,
    pub anchor: Anchor,
    pub label: String,
    /// Longer note of the entry (multi-line plain text, `user::lists`; local, not synced). Absent
    /// in backups from before schema 21 (migration V21, `user::lists`).
    #[serde(default)]
    pub note: String,
    pub position: i64,
    pub added_at: i64,
}

fn collection_row(r: &Row<'_>) -> rusqlite::Result<Collection> {
    Ok(Collection {
        id: r.get(0)?,
        name: r.get(1)?,
        description: r.get(2)?,
        position: r.get(3)?,
        item_count: r.get(4)?,
        created_at: r.get(5)?,
        updated_at: r.get(6)?,
    })
}

const COLLECTION_SELECT: &str = "SELECT c.id, c.name, c.description, c.position,
        (SELECT count(*) FROM collection_item i WHERE i.collection_id = c.id), c.created_at, c.updated_at FROM collection c";

fn check_collection(name: &str, description: &str) -> Result<()> {
    if name.trim().is_empty() {
        return Err(UserError::Invalid("collection name missing".into()));
    }
    check_len("name", name, MAX_NAME)?;
    check_len("description", description, 5000)
}

pub fn list_collections(c: &Connection) -> Result<Vec<Collection>> {
    let mut stmt = c.prepare(&format!("{COLLECTION_SELECT} ORDER BY c.position, c.id"))?;
    let rows = stmt.query_map([], collection_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub fn get_collection(c: &Connection, id: i64) -> Result<Collection> {
    c.query_row(&format!("{COLLECTION_SELECT} WHERE c.id = ?1"), [id], collection_row).optional()?.ok_or(UserError::NotFound)
}

pub fn create_collection(c: &Connection, name: &str, description: &str) -> Result<Collection> {
    check_collection(name, description)?;
    let now = now_ms();
    c.execute(
        "INSERT INTO collection (name, description, position, created_at, updated_at)
         VALUES (?1, ?2, (SELECT coalesce(max(position), -1) + 1 FROM collection), ?3, ?3)",
        params![name.trim(), description, now],
    )?;
    get_collection(c, c.last_insert_rowid())
}

/// Most passages one call may put into a new verse list (search results, V040-ACCORDANCE #6).
pub const MAX_BULK_ITEMS: usize = 2000;

/// A new verse list filled with `anchors` in order (one action: search result → verse list).
pub fn create_collection_with_items(c: &Connection, name: &str, description: &str, anchors: &[Anchor]) -> Result<Collection> {
    if anchors.len() > MAX_BULK_ITEMS {
        return Err(UserError::Invalid(format!("at most {MAX_BULK_ITEMS} passages")));
    }
    let list = create_collection(c, name, description)?;
    for a in anchors {
        add_item(c, list.id, a, "")?;
    }
    get_collection(c, list.id)
}

pub fn update_collection(c: &Connection, id: i64, name: &str, description: &str) -> Result<Collection> {
    check_collection(name, description)?;
    ensure_changed(c.execute(
        "UPDATE collection SET name = ?2, description = ?3, updated_at = ?4 WHERE id = ?1",
        params![id, name.trim(), description, now_ms()],
    )?)?;
    get_collection(c, id)
}

pub fn delete_collection(c: &Connection, id: i64) -> Result<()> {
    ensure_changed(c.execute("DELETE FROM collection WHERE id = ?1", [id])?)
}

/// New order of collections: `ids` complete, each exactly once.
pub fn reorder_collections(c: &mut Connection, ids: &[i64]) -> Result<()> {
    let tx = c.transaction()?;
    let total: i64 = tx.query_row("SELECT count(*) FROM collection", [], |r| r.get(0))?;
    check_permutation(ids, total)?;
    for (pos, id) in ids.iter().enumerate() {
        ensure_changed(tx.execute("UPDATE collection SET position = ?2 WHERE id = ?1", params![id, pos as i64])?)?;
    }
    tx.commit()?;
    Ok(())
}

fn check_permutation(ids: &[i64], total: i64) -> Result<()> {
    let mut seen = std::collections::HashSet::new();
    if ids.len() as i64 != total || !ids.iter().all(|i| seen.insert(*i)) {
        return Err(UserError::Invalid("incomplete order".into()));
    }
    Ok(())
}

const ITEM_SELECT: &str = "SELECT id, collection_id, label, position, added_at, note, ";

fn item_row(r: &Row<'_>) -> rusqlite::Result<CollectionItem> {
    Ok(CollectionItem {
        id: r.get(0)?,
        collection_id: r.get(1)?,
        label: r.get(2)?,
        position: r.get(3)?,
        added_at: r.get(4)?,
        note: r.get(5)?,
        anchor: Anchor::from_row(r, 6)?,
    })
}

pub fn list_items(c: &Connection, collection_id: i64) -> Result<Vec<CollectionItem>> {
    let mut stmt = c.prepare(&format!("{ITEM_SELECT}{ANCHOR_COLUMNS} FROM collection_item WHERE collection_id = ?1 ORDER BY position, id"))?;
    let rows = stmt.query_map([collection_id], item_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub fn all_items(c: &Connection) -> Result<Vec<CollectionItem>> {
    let mut stmt = c.prepare(&format!("{ITEM_SELECT}{ANCHOR_COLUMNS} FROM collection_item ORDER BY collection_id, position, id"))?;
    let rows = stmt.query_map([], item_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub fn get_item(c: &Connection, id: i64) -> Result<CollectionItem> {
    c.query_row(&format!("{ITEM_SELECT}{ANCHOR_COLUMNS} FROM collection_item WHERE id = ?1"), [id], item_row)
        .optional()?
        .ok_or(UserError::NotFound)
}

pub fn add_item(c: &Connection, collection_id: i64, anchor: &Anchor, label: &str) -> Result<CollectionItem> {
    anchor.validate()?;
    check_len("label", label, 2000)?;
    get_collection(c, collection_id)?;
    let now = now_ms();
    let mut values: Vec<rusqlite::types::Value> = vec![collection_id.into()];
    values.extend(anchor.values());
    values.extend([label.to_string().into(), collection_id.into(), collection_id.into(), now.into()]);
    c.execute(
        &format!(
            "INSERT INTO collection_item (collection_id, {ANCHOR_COLUMNS}, label, position, added_at)
             VALUES (?, {}, ?, {}, ?)",
            anchor_placeholders(),
            super::lists::NEXT_POSITION
        ),
        params_from_iter(values),
    )?;
    let id = c.last_insert_rowid();
    c.execute("UPDATE collection SET updated_at = ?2 WHERE id = ?1", params![collection_id, now])?;
    get_item(c, id)
}

pub fn update_item(c: &Connection, id: i64, label: &str) -> Result<CollectionItem> {
    check_len("label", label, 2000)?;
    ensure_changed(c.execute("UPDATE collection_item SET label = ?2 WHERE id = ?1", params![id, label])?)?;
    get_item(c, id)
}

pub fn remove_item(c: &Connection, id: i64) -> Result<()> {
    ensure_changed(c.execute("DELETE FROM collection_item WHERE id = ?1", [id])?)
}

pub fn reorder_items(c: &mut Connection, collection_id: i64, ids: &[i64]) -> Result<()> {
    let tx = c.transaction()?;
    let total: i64 = tx.query_row("SELECT count(*) FROM collection_item WHERE collection_id = ?1", [collection_id], |r| r.get(0))?;
    check_permutation(ids, total)?;
    // headings (`user::lists`) keep their places among the entries
    super::lists::reorder_items_keep_headings(&tx, collection_id, ids)?;
    tx.commit()?;
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Bookmarks and history

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bookmark {
    pub id: i64,
    pub anchor: Anchor,
    pub label: String,
    pub created_at: i64,
    /// Category (`user::bookmarks`); `None` = no category. Absent in older backups.
    #[serde(default)]
    pub category_id: Option<i64>,
    /// Manual order (ascending).
    #[serde(default)]
    pub position: i64,
    #[serde(default)]
    pub note: String,
}

pub(super) fn bookmark_row(r: &Row<'_>) -> rusqlite::Result<Bookmark> {
    Ok(Bookmark {
        id: r.get(0)?,
        label: r.get(1)?,
        created_at: r.get(2)?,
        anchor: Anchor::from_row(r, 3)?,
        category_id: r.get(14)?,
        position: r.get(15)?,
        note: r.get(16)?,
    })
}

/// Columns read by [`bookmark_row`].
pub(super) fn bookmark_columns() -> String {
    format!("id, label, created_at, {ANCHOR_COLUMNS}, category_id, position, note")
}

pub fn list_bookmarks(c: &Connection) -> Result<Vec<Bookmark>> {
    let mut stmt = c.prepare(&format!("SELECT {} FROM bookmark ORDER BY created_at DESC, id DESC", bookmark_columns()))?;
    let rows = stmt.query_map([], bookmark_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// Adds a bookmark; if one with the same anchor exists, that one is returned.
pub fn add_bookmark(c: &Connection, anchor: &Anchor, label: &str) -> Result<Bookmark> {
    anchor.validate()?;
    check_len("label", label, MAX_NAME)?;
    if let Some(existing) = list_bookmarks(c)?.into_iter().find(|b| &b.anchor == anchor) {
        return Ok(existing);
    }
    insert_bookmark(c, anchor, label)
}

/// Inserts a bookmark without looking for one of the same anchor (the caller knows there is none).
pub(super) fn insert_bookmark(c: &Connection, anchor: &Anchor, label: &str) -> Result<Bookmark> {
    anchor.validate()?;
    check_len("label", label, MAX_NAME)?;
    let mut values: Vec<rusqlite::types::Value> = anchor.values().to_vec();
    values.extend([label.to_string().into(), now_ms().into()]);
    // A new bookmark comes last in the manual order.
    c.execute(
        &format!(
            "INSERT INTO bookmark ({ANCHOR_COLUMNS}, label, created_at, position)
             VALUES ({}, ?, ?, (SELECT coalesce(max(position), 0) + 1 FROM bookmark))",
            anchor_placeholders()
        ),
        params_from_iter(values),
    )?;
    let id = c.last_insert_rowid();
    c.query_row(&format!("SELECT {} FROM bookmark WHERE id = ?1", bookmark_columns()), [id], bookmark_row)
        .map_err(Into::into)
}

pub fn delete_bookmark(c: &Connection, id: i64) -> Result<()> {
    ensure_changed(c.execute("DELETE FROM bookmark WHERE id = ?1", [id])?)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub id: i64,
    pub anchor: Anchor,
    pub visited_at: i64,
}

fn history_row(r: &Row<'_>) -> rusqlite::Result<HistoryEntry> {
    Ok(HistoryEntry { id: r.get(0)?, visited_at: r.get(1)?, anchor: Anchor::from_row(r, 2)? })
}

pub fn list_history(c: &Connection, limit: i64) -> Result<Vec<HistoryEntry>> {
    let mut stmt = c.prepare(&format!("SELECT id, visited_at, {ANCHOR_COLUMNS} FROM history ORDER BY visited_at DESC, id DESC LIMIT ?1"))?;
    let rows = stmt.query_map([limit.clamp(1, HISTORY_KEEP)], history_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// Records a visit; the same anchor as the latest entry only refreshes its time. One transaction
/// (one sync to disk per visit), trimmed to [`HISTORY_KEEP`] entries only when it is over.
pub fn add_history(c: &Connection, anchor: &Anchor) -> Result<HistoryEntry> {
    anchor.validate()?;
    let now = now_ms();
    // inside a caller's transaction the visit simply joins it
    let tx = if c.is_autocommit() { Some(c.unchecked_transaction()?) } else { None };
    let entry = match list_history(c, 1)?.into_iter().next() {
        Some(last) if &last.anchor == anchor => {
            c.execute("UPDATE history SET visited_at = ?2 WHERE id = ?1", params![last.id, now])?;
            HistoryEntry { visited_at: now, ..last }
        }
        _ => {
            let mut values: Vec<rusqlite::types::Value> = anchor.values().to_vec();
            values.push(now.into());
            c.execute(&format!("INSERT INTO history ({ANCHOR_COLUMNS}, visited_at) VALUES ({}, ?)", anchor_placeholders()), params_from_iter(values))?;
            let id = c.last_insert_rowid();
            let over: bool = c.query_row("SELECT count(*) > ?1 FROM history", [HISTORY_KEEP], |r| r.get(0))?;
            if over {
                c.execute(
                    "DELETE FROM history WHERE id NOT IN (SELECT id FROM history ORDER BY visited_at DESC, id DESC LIMIT ?1)",
                    [HISTORY_KEEP],
                )?;
            }
            HistoryEntry { id, anchor: anchor.clone(), visited_at: now }
        }
    };
    if let Some(tx) = tx {
        tx.commit()?;
    }
    Ok(entry)
}

pub fn clear_history(c: &Connection) -> Result<()> {
    c.execute("DELETE FROM history", [])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::user::open_memory;
    use serde_json::json;

    fn verse(from: i64, to: i64) -> Anchor {
        Anchor::Bible { version: None, canon_from: from, canon_to: to, word_from: None, word_to: None }
    }

    fn work(block: i64) -> Anchor {
        Anchor::Work { work_slug: "katechismus".into(), lang: "de".into(), block_id: block, char_start: 0, char_end: 40 }
    }

    #[test]
    fn highlight_crud_and_range_queries() {
        let c = open_memory().unwrap();
        let h = add_highlight(&c, &verse(43_003_016, 43_003_017), "yellow", "fill").unwrap();
        add_highlight(&c, &Anchor::Bible { version: Some("KJV".into()), canon_from: 43_003_020, canon_to: 43_003_020, word_from: Some(1), word_to: Some(3) }, "teal", "underline").unwrap();
        add_highlight(&c, &work(9), "violet", "fill").unwrap();
        assert!(add_highlight(&c, &verse(1_001_001, 1_001_001), "red", "fill").is_err());

        assert_eq!(highlights_bible(&c, 43_003_000, 43_003_999, &None).unwrap().len(), 2);
        assert_eq!(highlights_bible(&c, 43_003_017, 43_003_017, &None).unwrap().len(), 1, "overlap");
        assert_eq!(highlights_bible(&c, 43_003_000, 43_003_999, &Some("LUT1912".into())).unwrap().len(), 1, "KJV highlight not shown in Luther");
        assert_eq!(highlights_work(&c, "katechismus", "de").unwrap().len(), 1);

        let u = update_highlight(&c, h.id, "blue", "underline").unwrap();
        assert_eq!((u.color.as_str(), u.style.as_str()), ("blue", "underline"));
        delete_highlight(&c, h.id).unwrap();
        assert!(matches!(delete_highlight(&c, h.id), Err(UserError::NotFound)));
    }

    #[test]
    fn notes_with_tags_and_search() {
        let mut c = open_memory().unwrap();
        let n = add_note(&mut c, &verse(43_001_001, 43_001_001), "Logos ist nicht Gott selbst", &["Christologie".into(), " christologie ".into()]).unwrap();
        assert_eq!(n.tags, vec!["Christologie"]);
        add_note(&mut c, &work(3), "Rechtfertigung durch Glauben", &[]).unwrap();
        let hits = search(&c, "logos").unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].kind, "note");
        assert_eq!(search(&c, "christo").unwrap().len(), 1, "hit via tag");
        assert_eq!(search(&c, "%").unwrap().len(), 0, "wildcards escaped");
        let n2 = update_note(&mut c, n.id, "geändert", &[]).unwrap();
        assert!(n2.tags.is_empty());
        assert!(list_tags(&c).unwrap().is_empty(), "orphaned tags removed");
        assert_eq!(notes_bible(&c, 43_001_001, 43_001_001, &Some("RNT1630".into())).unwrap().len(), 1);
        assert_eq!(notes_work(&c, "katechismus", "de").unwrap().len(), 1);
    }

    #[test]
    fn snippets_walk_only_what_they_need() {
        let text = format!("Anfang {}", "wort ".repeat(100));
        let s = snippet(&text, None, 20);
        assert!(s.starts_with("Anfang wort") && s.ends_with(" …"), "{s}");
        assert_eq!(snippet("kurz  und\n gut", None, 140), "kurz und gut");
        let around = snippet(&text, Some(60), 30);
        assert!(around.starts_with("… ") && around.ends_with(" …"), "{around}");
        assert_eq!(snippet("abc", Some(50), 30), "… ", "an offset past the end");
        assert_eq!(snippet("äöü", None, 2), "äö …", "characters, not bytes");
    }

    /// Lists read the start of the text and the tags in one query (sorted like `tags_of`).
    #[test]
    fn document_lists_carry_snippet_and_sorted_tags() {
        let mut c = open_memory().unwrap();
        let long = "x".repeat(5000);
        let doc = json!({"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text": long}]}]});
        let d = create_document(&mut c, "note", None, "Lang", &doc, &["beta".into(), "Alpha".into(), "gamma".into()]).unwrap();
        create_document(&mut c, "note", None, "Leer", &json!({"type":"doc","content":[]}), &[]).unwrap();
        let list = list_documents(&c, &DocumentFilter::default()).unwrap();
        let row = list.iter().find(|r| r.id == d.id).unwrap();
        assert_eq!(row.tags, vec!["Alpha", "beta", "gamma"]);
        assert_eq!(row.tags, get_document(&c, d.id).unwrap().tags);
        assert_eq!(row.snippet, format!("{} …", "x".repeat(LIST_SNIPPET)));
        let empty = list.iter().find(|r| r.title == "Leer").unwrap();
        assert!(empty.tags.is_empty() && empty.snippet.is_empty());
    }

    fn para(text: &str) -> Value {
        json!({"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text": text}]}]})
    }

    /// A rename or a tag change elsewhere is not overwritten by an editor's stale title or tags:
    /// the edit becomes a conflict copy, as for a changed body.
    #[test]
    fn stale_title_or_tags_make_a_conflict_copy() {
        let mut c = open_memory().unwrap();
        let d = create_document(&mut c, "note", None, "Alt", &para("Text"), &["a".into()]).unwrap();
        // renamed elsewhere (same body)
        c.execute("UPDATE note_document SET title = 'Neu', updated_at = updated_at + 5 WHERE id = ?1", [d.id]).unwrap();
        let saved = save_document(&mut c, d.id, "Alt", &para("Text"), &["a".into()], Some(d.updated_at)).unwrap();
        assert!(saved.conflict_copy.is_some() && !saved.restored);
        assert_eq!(get_document(&c, d.id).unwrap().title, "Neu", "the rename stays");
        // tags changed elsewhere
        let cur = get_document(&c, d.id).unwrap();
        update_document(&mut c, d.id, "Neu", &para("Text"), &["b".into()]).unwrap();
        c.execute("UPDATE note_document SET updated_at = ?2 WHERE id = ?1", [d.id, cur.updated_at + 7]).unwrap();
        let saved = save_document(&mut c, d.id, "Neu", &para("Text"), &["a".into()], Some(cur.updated_at)).unwrap();
        assert!(saved.conflict_copy.is_some());
        assert_eq!(get_document(&c, d.id).unwrap().tags, vec!["b"]);
        // nothing differs (same state written twice): no copy, just a save
        let cur = get_document(&c, d.id).unwrap();
        let saved = save_document(&mut c, d.id, "Neu", &para("Text"), &[" B ".into()], Some(cur.updated_at - 1)).unwrap();
        assert!(saved.conflict_copy.is_none());
    }

    /// Edits to a document deleted elsewhere become a new document of the same kind.
    #[test]
    fn edits_of_a_deleted_document_are_kept() {
        let mut c = open_memory().unwrap();
        let d = create_document(&mut c, "note", None, "Weg", &para("vorher"), &["t".into()]).unwrap();
        delete_document(&c, d.id).unwrap();
        let saved = save_document(&mut c, d.id, "Weg", &para("ungespeichert"), &["t".into()], Some(d.updated_at)).unwrap();
        assert!(saved.restored);
        let copy = saved.conflict_copy.unwrap();
        assert_eq!(saved.document.id, copy.id);
        assert_eq!(copy.kind, "note");
        assert_eq!(copy.tags, vec!["t"]);
        assert!(get_document(&c, copy.id).unwrap().doc.to_string().contains("ungespeichert"));
        // without a base (no version known) a missing document stays an error
        assert!(matches!(save_document(&mut c, 9999, "x", &para("y"), &[], None), Err(UserError::NotFound)));
        assert_eq!(kind_of_body(&json!({"kind": "study"})), "study");
        assert_eq!(kind_of_body(&json!({"kind": "sermon"})), "sermon");
        assert_eq!(kind_of_body(&json!({"type": "doc"})), "note");
    }

    #[test]
    fn documents_are_sanitized_and_searchable() {
        let mut c = open_memory().unwrap();
        let doc = json!({"type":"doc","content":[
            {"type":"heading","attrs":{"level":1},"content":[{"type":"text","text":"Predigt über Joh 3"}]},
            {"type":"verseEmbed","attrs":{"anchor":{"type":"work","workSlug":"k","lang":"de","blockId":3,"charStart":0,"charEnd":50}},
             "content":[{"type":"text","text":"GEHEIMER WERKTEXT"}]}
        ]});
        let d = create_document(&mut c, "note", None, "Predigt", &doc, &["Predigt".into()]).unwrap();
        assert!(!d.doc.to_string().contains("GEHEIM"));
        let raw: String = c.query_row("SELECT doc_json || plain_text FROM note_document", [], |r| r.get(0)).unwrap();
        assert!(!raw.contains("GEHEIM"), "never plain text in user.db");
        assert_eq!(search(&c, "joh 3").unwrap()[0].kind, "document");
        assert!(search(&c, "GEHEIM").unwrap().is_empty());
        let by_tag = |t: &str| DocumentFilter { tag: Some(t.into()), ..Default::default() };
        assert_eq!(list_documents(&c, &by_tag("Predigt")).unwrap().len(), 1);
        assert_eq!(list_documents(&c, &by_tag("anderes")).unwrap().len(), 0);
        let d2 = update_document(&mut c, d.id, "Neu", &json!({"type":"doc","content":[]}), &["A".into(), "B".into()]).unwrap();
        assert_eq!(d2.tags, vec!["A", "B"]);
        let tags = list_tags(&c).unwrap();
        assert_eq!(tags.len(), 2);
        rename_tag(&mut c, tags[0].id, "b").unwrap();
        assert_eq!(get_document(&c, d.id).unwrap().tags.len(), 1, "merged");
        delete_document(&c, d.id).unwrap();
        assert!(list_tags(&c).unwrap().is_empty());
    }

    fn study_json() -> Value {
        json!({
            "type": "study",
            "passage": {"canonFrom": 59001019, "canonTo": 59001027},
            "version": "LUT1912",
            "lang": "de",
            "sections": [{"kind": "observe", "title": "Beobachten", "questions": [{"id": "o1", "text": "Was soll jeder Mensch sein?", "answer": ""}]}],
            "quotes": [],
            "noteLines": 6
        })
    }

    #[test]
    fn studies_and_sermons_round_trip_with_kind_and_folder() {
        let mut c = open_memory().unwrap();
        let folder = create_folder(&c, "Hauskreis").unwrap();
        assert!(create_folder(&c, " ").is_err());
        let study = create_document(&mut c, "study", Some(folder.id), "Jak 1,19–27 · Bibelarbeit", &study_json(), &[]).unwrap();
        assert_eq!(study.kind, "study");
        assert_eq!(study.folder_id, Some(folder.id));
        assert!(create_document(&mut c, "study", Some(999), "x", &study_json(), &[]).is_err(), "unknown folder");
        assert!(create_document(&mut c, "study", None, "x", &json!({"type":"doc"}), &[]).is_err(), "body must match the kind");
        let sermon = json!({"type":"sermon","version":"LUT1912","items":[{"id":"a","kind":"point","level":0,"text":"Hören","refs":[]}]});
        let s = create_document(&mut c, "sermon", None, "Predigt", &sermon, &[]).unwrap();
        create_document(&mut c, "note", None, "Notiz", &json!({"type":"doc","content":[]}), &[]).unwrap();

        // The kind stays: a study cannot be overwritten with a note body.
        assert!(update_document(&mut c, study.id, "x", &json!({"type":"doc","content":[]}), &[]).is_err());
        let mut changed = study_json();
        changed["sections"][0]["questions"][0]["answer"] = json!("schnell zum Hören");
        let reopened = update_document(&mut c, study.id, "Jak 1,19–27 · Bibelarbeit", &changed, &[]).unwrap();
        assert_eq!(get_document(&c, study.id).unwrap().doc, reopened.doc);
        assert_eq!(reopened.doc["sections"][0]["questions"][0]["answer"], "schnell zum Hören");

        let in_folder = DocumentFilter { folder_id: Some(folder.id), ..Default::default() };
        assert_eq!(list_documents(&c, &in_folder).unwrap().len(), 1);
        let unfiled = DocumentFilter { folder_id: Some(0), ..Default::default() };
        assert_eq!(list_documents(&c, &unfiled).unwrap().len(), 2);
        let sermons = DocumentFilter { kind: Some("sermon".into()), ..Default::default() };
        assert_eq!(list_documents(&c, &sermons).unwrap()[0].id, s.id);
        // the menu's recent documents: only the newest, in the same order as the full list
        let all = list_documents(&c, &DocumentFilter::default()).unwrap();
        let recent = list_documents(&c, &DocumentFilter { limit: Some(2), ..Default::default() }).unwrap();
        assert_eq!(recent.iter().map(|d| d.id).collect::<Vec<_>>(), all.iter().take(2).map(|d| d.id).collect::<Vec<_>>());
        assert_eq!(list_documents(&c, &DocumentFilter { limit: Some(1), kind: Some("note".into()), ..Default::default() }).unwrap().len(), 1);
        assert_eq!(list_folders(&c).unwrap()[0].document_count, 1);

        move_document(&c, s.id, Some(folder.id)).unwrap();
        assert_eq!(list_folders(&c).unwrap()[0].document_count, 2);
        rename_folder(&c, folder.id, "Gemeinde").unwrap();
        delete_folder(&c, folder.id).unwrap();
        assert_eq!(get_document(&c, study.id).unwrap().folder_id, None, "documents survive their folder");
        assert!(search(&c, "jeder Mensch").unwrap().iter().any(|h| h.id == study.id));
    }

    #[test]
    fn collection_with_items_is_one_bounded_call() {
        let c = open_memory().unwrap();
        let list = create_collection_with_items(&c, "Liebe ∩ Glaube", "", &[verse(43_003_016, 43_003_016), verse(45_005_001, 45_005_002)]).unwrap();
        assert_eq!(list.item_count, 2);
        let items = list_items(&c, list.id).unwrap();
        assert_eq!(items[1].anchor, verse(45_005_001, 45_005_002));
        let too_many = vec![verse(43_003_016, 43_003_016); MAX_BULK_ITEMS + 1];
        assert!(create_collection_with_items(&c, "zu viel", "", &too_many).is_err());
        assert_eq!(list_collections(&c).unwrap().len(), 1);
    }

    #[test]
    fn collections_items_and_order() {
        let mut c = open_memory().unwrap();
        let a = create_collection(&c, "Gottheit Christi", "").unwrap();
        let b = create_collection(&c, "Taufe", "").unwrap();
        assert!(create_collection(&c, "  ", "").is_err());
        reorder_collections(&mut c, &[b.id, a.id]).unwrap();
        assert_eq!(list_collections(&c).unwrap()[0].id, b.id);
        assert!(reorder_collections(&mut c, &[b.id]).is_err());

        let i1 = add_item(&c, a.id, &verse(43_001_001, 43_001_001), "").unwrap();
        let i2 = add_item(&c, a.id, &work(4), "Katechismus").unwrap();
        let i3 = add_item(&c, a.id, &verse(50_002_006, 50_002_011), "").unwrap();
        assert_eq!(list_collections(&c).unwrap()[1].item_count, 3);
        reorder_items(&mut c, a.id, &[i3.id, i1.id, i2.id]).unwrap();
        let ids: Vec<i64> = list_items(&c, a.id).unwrap().iter().map(|i| i.id).collect();
        assert_eq!(ids, vec![i3.id, i1.id, i2.id]);
        assert!(reorder_items(&mut c, b.id, &[i1.id]).is_err(), "items of another collection");
        update_item(&c, i1.id, "Prolog").unwrap();
        remove_item(&c, i2.id).unwrap();
        delete_collection(&c, a.id).unwrap();
        let left: i64 = c.query_row("SELECT count(*) FROM collection_item", [], |r| r.get(0)).unwrap();
        assert_eq!(left, 0, "trigger removes items");
        assert!(add_item(&c, a.id, &verse(1_001_001, 1_001_001), "").is_err());
    }

    /// A visit is one transaction of its own, or joins the caller's.
    #[test]
    fn history_visits_are_atomic() {
        let mut c = open_memory().unwrap();
        add_history(&c, &verse(1_001_001, 1_001_001)).unwrap();
        assert!(c.is_autocommit(), "committed");
        {
            let tx = c.transaction().unwrap();
            add_history(&tx, &verse(2_001_001, 2_001_001)).unwrap();
        } // rolled back
        assert_eq!(list_history(&c, 10).unwrap().len(), 1);
        for i in 0..(HISTORY_KEEP + 3) {
            add_history(&c, &verse(1_001_001 + i % 7, 1_001_001 + i % 7)).unwrap();
        }
        assert_eq!(list_history(&c, 10_000).unwrap().len() as i64, HISTORY_KEEP);
    }

    #[test]
    fn bookmarks_and_history() {
        let c = open_memory().unwrap();
        let b1 = add_bookmark(&c, &verse(19_023_001, 19_023_001), "").unwrap();
        let b2 = add_bookmark(&c, &verse(19_023_001, 19_023_001), "doppelt").unwrap();
        assert_eq!(b1.id, b2.id);
        delete_bookmark(&c, b1.id).unwrap();
        add_history(&c, &verse(1_001_001, 1_001_001)).unwrap();
        add_history(&c, &verse(1_001_001, 1_001_001)).unwrap();
        add_history(&c, &work(1)).unwrap();
        assert_eq!(list_history(&c, 10).unwrap().len(), 2);
        for i in 0..(HISTORY_KEEP + 20) {
            add_history(&c, &verse(1_001_001 + i % 2, 1_001_001 + i % 2)).unwrap();
        }
        assert_eq!(list_history(&c, 1000).unwrap().len() as i64, HISTORY_KEEP);
        clear_history(&c).unwrap();
        assert!(list_history(&c, 10).unwrap().is_empty());
    }
}
