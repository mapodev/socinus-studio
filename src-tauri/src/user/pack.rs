//! Study packs (`.sstudy`, FEATURES N53): chosen notes, documents (notes, Bible studies, sermons),
//! highlights, verse lists and slide decks in one versioned JSON file. Format: `docs/study-pack.md`.
//!
//! - **References only.** Documents are sanitized on export *and* on import (`structured`), so
//!   work quotes and Racovian NT embeds travel as anchors without text; the recipient's Studio
//!   resolves them through the guard (`user_resolve_quotes`). Decks are sanitized by the caller
//!   (`commands::pack`, `sanitize_deck`).
//! - **Stable ids.** Every item carries a `uid` (table `item_uid`, schema step 4). Import matches
//!   by uid: unknown uid → new (or a duplicate of an identical local item, which is then linked);
//!   known uid → same, or a conflict the user resolves (keep mine, take theirs, keep both).
//! - Pure logic on a connection; the commands layer does dialogs, files and decks on disk.

use std::collections::{HashMap, HashSet};

use rand::RngCore;
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::backup;
use super::model::{self, Highlight, Note, NoteDocument};
use super::{now_ms, structured, Anchor, Result, UserError};

pub const FORMAT: &str = "socinus-studio-pack";
pub const VERSION: u32 = 1;
pub const EXTENSION: &str = "sstudy";
/// Largest pack file that is read.
pub const MAX_FILE_BYTES: u64 = 64 * 1024 * 1024;
/// Most items (all sections together) in one pack.
pub const MAX_ITEMS: usize = 20_000;

const MAX_TITLE: usize = 200;
const MAX_BODY: usize = 100_000;
const MAX_LABEL: usize = 2000;

/// Owner names in `item_uid`.
pub const OWNER_DOCUMENT: &str = "document";
pub const OWNER_NOTE: &str = "note";
pub const OWNER_HIGHLIGHT: &str = "highlight";
pub const OWNER_COLLECTION: &str = "collection";

// ---------------------------------------------------------------------------------------------
// Stable ids

/// 8–64 characters of `a–z`, `0–9`, `-` (also valid as a deck id).
pub fn valid_uid(uid: &str) -> bool {
    (8..=64).contains(&uid.len()) && uid.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// A fresh random uid (128 bit, hex).
pub fn new_uid() -> String {
    let mut bytes = [0u8; 16];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    hex::encode(bytes)
}

/// The uid of an item, created on first use (its first uid when it has several).
pub fn ensure_uid(c: &Connection, owner: &str, id: i64) -> Result<String> {
    let found: Option<String> = c
        .query_row("SELECT uid FROM item_uid WHERE owner = ?1 AND owner_id = ?2 ORDER BY rowid LIMIT 1", params![owner, id], |r| r.get(0))
        .optional()?;
    if let Some(uid) = found {
        return Ok(uid);
    }
    let uid = new_uid();
    link_uid(c, owner, &uid, id)?;
    Ok(uid)
}

/// The local item carrying `uid`, if any.
pub fn find_uid(c: &Connection, owner: &str, uid: &str) -> Result<Option<i64>> {
    Ok(c.query_row("SELECT owner_id FROM item_uid WHERE owner = ?1 AND uid = ?2", params![owner, uid], |r| r.get(0)).optional()?)
}

fn link_uid(c: &Connection, owner: &str, uid: &str, id: i64) -> Result<()> {
    c.execute("INSERT OR REPLACE INTO item_uid (owner, uid, owner_id) VALUES (?1, ?2, ?3)", params![owner, uid, id])?;
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// File format

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackDocument {
    pub uid: String,
    /// `note`, `study` or `sermon`.
    pub kind: String,
    pub title: String,
    /// Folder name of the author (recreated by name).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    /// Sanitized body: protected embeds carry their anchor only.
    pub doc: Value,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackNote {
    pub uid: String,
    pub anchor: Anchor,
    pub body: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackHighlight {
    pub uid: String,
    pub anchor: Anchor,
    pub color: String,
    pub style: String,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackListItem {
    pub anchor: Anchor,
    #[serde(default)]
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackCollection {
    pub uid: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub items: Vec<PackListItem>,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
}

/// A slide deck with its design and format (the "slide settings"); `uid` is the deck id.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackDeck {
    pub uid: String,
    pub deck: Value,
}

impl PackDeck {
    pub fn title(&self) -> String {
        self.deck.get("title").and_then(Value::as_str).unwrap_or("").to_string()
    }
    pub fn updated_at(&self) -> i64 {
        self.deck.get("updatedAt").and_then(Value::as_i64).unwrap_or(0)
    }
}

/// The whole file. Unknown fields are ignored (additions within format version 1).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pack {
    pub format: String,
    pub version: u32,
    pub created_at: i64,
    #[serde(default)]
    pub title: String,
    /// Program that wrote the pack ("Socinus Studio 0.1.0").
    #[serde(default)]
    pub generator: String,
    #[serde(default)]
    pub documents: Vec<PackDocument>,
    #[serde(default)]
    pub notes: Vec<PackNote>,
    #[serde(default)]
    pub highlights: Vec<PackHighlight>,
    #[serde(default)]
    pub collections: Vec<PackCollection>,
    #[serde(default)]
    pub decks: Vec<PackDeck>,
}

impl Pack {
    pub fn new(title: &str, generator: &str) -> Pack {
        Pack {
            format: FORMAT.into(),
            version: VERSION,
            created_at: now_ms(),
            title: title.trim().chars().take(MAX_TITLE).collect(),
            generator: generator.into(),
            documents: vec![],
            notes: vec![],
            highlights: vec![],
            collections: vec![],
            decks: vec![],
        }
    }

    pub fn item_count(&self) -> usize {
        self.documents.len() + self.notes.len() + self.highlights.len() + self.collections.len() + self.decks.len()
    }
}

fn invalid(msg: impl Into<String>) -> UserError {
    UserError::Invalid(msg.into())
}

fn too_long(s: &str, max: usize) -> bool {
    s.chars().count() > max
}

/// File content (pretty JSON, so a pack diffs well in Git or a shared folder).
pub fn to_bytes(pack: &Pack) -> Result<Vec<u8>> {
    serde_json::to_vec_pretty(pack).map_err(|e| invalid(e.to_string()))
}

/// Reads and checks a pack; items with a broken uid or a uid seen before in the same section
/// make the whole pack invalid (a pack is written by a program, not by hand).
pub fn parse(bytes: &[u8]) -> Result<Pack> {
    #[derive(Deserialize)]
    struct Head {
        format: String,
        version: u32,
    }
    let head: Head = serde_json::from_slice(bytes).map_err(|_| invalid("not a Socinus Studio study pack"))?;
    if head.format != FORMAT {
        return Err(invalid("not a Socinus Studio study pack"));
    }
    if head.version > VERSION {
        return Err(invalid(format!("study pack from a newer version of Socinus Studio (format {})", head.version)));
    }
    let pack: Pack = serde_json::from_slice(bytes).map_err(|e| invalid(format!("study pack damaged: {e}")))?;
    if pack.item_count() > MAX_ITEMS {
        return Err(invalid("study pack has too many items"));
    }
    let check_uids = |uids: Vec<&str>| -> Result<()> {
        let mut seen = HashSet::new();
        for uid in uids {
            if !valid_uid(uid) || !seen.insert(uid) {
                return Err(invalid("study pack has an invalid item id"));
            }
        }
        Ok(())
    };
    check_uids(pack.documents.iter().map(|d| d.uid.as_str()).collect())?;
    check_uids(pack.notes.iter().map(|d| d.uid.as_str()).collect())?;
    check_uids(pack.highlights.iter().map(|d| d.uid.as_str()).collect())?;
    check_uids(pack.collections.iter().map(|d| d.uid.as_str()).collect())?;
    check_uids(pack.decks.iter().map(|d| d.uid.as_str()).collect())?;
    for d in &pack.documents {
        if too_long(&d.title, MAX_TITLE) || !["note", "study", "sermon"].contains(&d.kind.as_str()) {
            return Err(invalid("study pack has an invalid document"));
        }
    }
    for n in &pack.notes {
        n.anchor.validate()?;
        if too_long(&n.body, MAX_BODY) {
            return Err(invalid("study pack has a note that is too long"));
        }
    }
    for h in &pack.highlights {
        h.anchor.validate()?;
        if !model::COLORS.contains(&h.color.as_str()) || !model::STYLES.contains(&h.style.as_str()) {
            return Err(invalid("study pack has an invalid highlight"));
        }
    }
    for col in &pack.collections {
        if col.name.trim().is_empty() || too_long(&col.name, MAX_TITLE) || too_long(&col.description, 5000) || col.items.len() > MAX_ITEMS {
            return Err(invalid("study pack has an invalid verse list"));
        }
        for item in &col.items {
            item.anchor.validate()?;
            if too_long(&item.label, MAX_LABEL) {
                return Err(invalid("study pack has an invalid verse list"));
            }
        }
    }
    Ok(pack)
}

// ---------------------------------------------------------------------------------------------
// Export

/// Which items go into a pack (local ids; decks by deck id, loaded by the caller).
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Selection {
    pub title: String,
    pub documents: Vec<i64>,
    pub notes: Vec<i64>,
    pub highlights: Vec<i64>,
    pub collections: Vec<i64>,
    pub decks: Vec<String>,
}

fn folder_name(c: &Connection, id: Option<i64>) -> Result<Option<String>> {
    let Some(id) = id else { return Ok(None) };
    Ok(c.query_row("SELECT name FROM folder WHERE id = ?1", [id], |r| r.get(0)).optional()?)
}

/// Builds a pack from the selection; `decks` are the chosen decks, already sanitized. Assigns
/// uids to items that have none yet (so a later pack of the same items matches on import).
pub fn build(c: &Connection, sel: &Selection, decks: Vec<PackDeck>, generator: &str) -> Result<Pack> {
    let total = sel.documents.len() + sel.notes.len() + sel.highlights.len() + sel.collections.len() + decks.len();
    if total > MAX_ITEMS {
        return Err(invalid("too many items for one study pack"));
    }
    let mut pack = Pack::new(&sel.title, generator);
    for &id in &sel.documents {
        let d = model::get_document(c, id)?;
        // Stored documents are sanitized already; once more, so no path can skip it.
        let (doc, _) = structured::sanitize(&d.kind, &d.doc)?;
        pack.documents.push(PackDocument {
            uid: ensure_uid(c, OWNER_DOCUMENT, id)?,
            kind: d.kind,
            title: d.title,
            folder: folder_name(c, d.folder_id)?,
            tags: d.tags,
            doc,
            created_at: d.created_at,
            updated_at: d.updated_at,
        });
    }
    for &id in &sel.notes {
        let n = model::get_note(c, id)?;
        pack.notes.push(PackNote {
            uid: ensure_uid(c, OWNER_NOTE, id)?,
            anchor: n.anchor,
            body: n.body,
            tags: n.tags,
            created_at: n.created_at,
            updated_at: n.updated_at,
        });
    }
    for &id in &sel.highlights {
        let h = model::get_highlight(c, id)?;
        pack.highlights.push(PackHighlight {
            uid: ensure_uid(c, OWNER_HIGHLIGHT, id)?,
            anchor: h.anchor,
            color: h.color,
            style: h.style,
            created_at: h.created_at,
            updated_at: h.updated_at,
        });
    }
    for &id in &sel.collections {
        let col = model::get_collection(c, id)?;
        let items = model::list_items(c, id)?.into_iter().map(|i| PackListItem { anchor: i.anchor, label: i.label }).collect();
        pack.collections.push(PackCollection {
            uid: ensure_uid(c, OWNER_COLLECTION, id)?,
            name: col.name,
            description: col.description,
            items,
            created_at: col.created_at,
            updated_at: col.updated_at,
        });
    }
    pack.decks = decks;
    Ok(pack)
}

// ---------------------------------------------------------------------------------------------
// Import: preview

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Section {
    Document,
    Note,
    Highlight,
    Collection,
    Deck,
}

impl Section {
    fn as_str(self) -> &'static str {
        match self {
            Section::Document => "document",
            Section::Note => "note",
            Section::Highlight => "highlight",
            Section::Collection => "collection",
            Section::Deck => "deck",
        }
    }
}

/// Key of an entry in the import choices: `<section>:<uid>`.
pub fn entry_key(section: Section, uid: &str) -> String {
    format!("{}:{uid}", section.as_str())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    /// Not here yet.
    New,
    /// Here already, unchanged.
    Same,
    /// An identical item exists without this uid (it is linked on import).
    Duplicate,
    /// Here already (same uid) but changed on one side.
    Conflict,
}

/// One line of the import preview.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub section: Section,
    pub uid: String,
    /// Document title, verse list name, deck title, beginning of a note ("" for highlights).
    pub title: String,
    /// Document kind (`note`/`study`/`sermon`), highlight colour.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    /// Passage of notes and highlights (formatted by the frontend).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub anchor: Option<Anchor>,
    /// Items in a verse list, slides in a deck.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub count: Option<usize>,
    pub status: Status,
    pub updated_at: i64,
    /// The local counterpart (same uid or identical item).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub local_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub local_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub local_updated_at: Option<i64>,
}

fn snippet(s: &str) -> String {
    let flat = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() > 80 {
        format!("{} …", flat.chars().take(80).collect::<String>())
    } else {
        flat
    }
}

fn sorted(tags: &[String]) -> Vec<String> {
    let mut t: Vec<String> = tags.iter().map(|s| s.trim().to_lowercase()).filter(|s| !s.is_empty()).collect();
    t.sort();
    t.dedup();
    t
}

fn status_of(mapped: Option<i64>, same: bool, duplicate: Option<i64>) -> (Status, Option<i64>) {
    match (mapped, duplicate) {
        (Some(id), _) => (if same { Status::Same } else { Status::Conflict }, Some(id)),
        (None, Some(id)) => (Status::Duplicate, Some(id)),
        (None, None) => (Status::New, None),
    }
}

fn entry(section: Section, uid: &str, title: String, updated_at: i64) -> Entry {
    Entry {
        section,
        uid: uid.to_string(),
        title,
        kind: None,
        anchor: None,
        count: None,
        status: Status::New,
        updated_at,
        local_id: None,
        local_title: None,
        local_updated_at: None,
    }
}

fn deck_slides(deck: &Value) -> usize {
    deck.get("slides").and_then(Value::as_array).map_or(0, Vec::len)
}

/// Compares a pack with the local data: one entry per item. `local_decks` are the saved decks
/// (sanitized) by id.
pub fn plan(c: &Connection, pack: &Pack, local_decks: &HashMap<String, Value>) -> Result<Vec<Entry>> {
    let mut out = Vec::with_capacity(pack.item_count());

    let docs = model::all_documents(c)?;
    for d in &pack.documents {
        let (clean, _) = structured::sanitize(&d.kind, &d.doc)?;
        let mapped = find_uid(c, OWNER_DOCUMENT, &d.uid)?.and_then(|id| docs.iter().find(|x| x.id == id));
        let same = mapped.is_some_and(|l| l.title == d.title && l.kind == d.kind && l.doc == clean && sorted(&l.tags) == sorted(&d.tags));
        let dup = docs.iter().find(|l| l.title == d.title && l.kind == d.kind && l.doc == clean).map(|l| l.id);
        let (status, local) = status_of(mapped.map(|l| l.id), same, dup);
        let local = local.and_then(|id| docs.iter().find(|x| x.id == id));
        let mut e = entry(Section::Document, &d.uid, d.title.clone(), d.updated_at);
        e.kind = Some(d.kind.clone());
        e.status = status;
        e.local_id = local.map(|l| l.id);
        e.local_title = local.map(|l| l.title.clone());
        e.local_updated_at = local.map(|l| l.updated_at);
        out.push(e);
    }

    let notes = model::all_notes(c)?;
    for n in &pack.notes {
        let mapped = find_uid(c, OWNER_NOTE, &n.uid)?.and_then(|id| notes.iter().find(|x| x.id == id));
        let same = mapped.is_some_and(|l| l.anchor == n.anchor && l.body == n.body && sorted(&l.tags) == sorted(&n.tags));
        let dup = notes.iter().find(|l| l.anchor == n.anchor && l.body == n.body).map(|l| l.id);
        let (status, local) = status_of(mapped.map(|l| l.id), same, dup);
        let local = local.and_then(|id| notes.iter().find(|x| x.id == id));
        let mut e = entry(Section::Note, &n.uid, snippet(&n.body), n.updated_at);
        e.anchor = Some(n.anchor.clone());
        e.status = status;
        e.local_id = local.map(|l| l.id);
        e.local_title = local.map(|l| snippet(&l.body));
        e.local_updated_at = local.map(|l| l.updated_at);
        out.push(e);
    }

    let highlights = model::all_highlights(c)?;
    for h in &pack.highlights {
        let mapped = find_uid(c, OWNER_HIGHLIGHT, &h.uid)?.and_then(|id| highlights.iter().find(|x| x.id == id));
        let same = mapped.is_some_and(|l| l.anchor == h.anchor && l.color == h.color && l.style == h.style);
        let dup = highlights.iter().find(|l| l.anchor == h.anchor && l.color == h.color && l.style == h.style).map(|l| l.id);
        let (status, local) = status_of(mapped.map(|l| l.id), same, dup);
        let local = local.and_then(|id| highlights.iter().find(|x| x.id == id));
        let mut e = entry(Section::Highlight, &h.uid, String::new(), h.updated_at);
        e.kind = Some(format!("{}:{}", h.color, h.style));
        e.anchor = Some(h.anchor.clone());
        e.status = status;
        e.local_id = local.map(|l| l.id);
        e.local_title = local.map(|l| format!("{}:{}", l.color, l.style));
        e.local_updated_at = local.map(|l| l.updated_at);
        out.push(e);
    }

    let collections = model::list_collections(c)?;
    for col in &pack.collections {
        let items_of = |id: i64| -> Result<Vec<(Anchor, String)>> {
            Ok(model::list_items(c, id)?.into_iter().map(|i| (i.anchor, i.label)).collect())
        };
        let incoming: Vec<(Anchor, String)> = col.items.iter().map(|i| (i.anchor.clone(), i.label.clone())).collect();
        let mapped = find_uid(c, OWNER_COLLECTION, &col.uid)?.and_then(|id| collections.iter().find(|x| x.id == id));
        let same = match mapped {
            Some(l) => l.name == col.name && l.description == col.description && items_of(l.id)? == incoming,
            None => false,
        };
        let mut dup = None;
        for l in collections.iter().filter(|l| l.name == col.name) {
            if items_of(l.id)? == incoming {
                dup = Some(l.id);
                break;
            }
        }
        let (status, local) = status_of(mapped.map(|l| l.id), same, dup);
        let local = local.and_then(|id| collections.iter().find(|x| x.id == id));
        let mut e = entry(Section::Collection, &col.uid, col.name.clone(), col.updated_at);
        e.count = Some(col.items.len());
        e.status = status;
        e.local_id = local.map(|l| l.id);
        e.local_title = local.map(|l| l.name.clone());
        e.local_updated_at = local.map(|l| l.updated_at);
        out.push(e);
    }

    for d in &pack.decks {
        let local = local_decks.get(&d.uid);
        let status = match local {
            None => Status::New,
            Some(l) if *l == d.deck => Status::Same,
            Some(_) => Status::Conflict,
        };
        let mut e = entry(Section::Deck, &d.uid, d.title(), d.updated_at());
        e.count = Some(deck_slides(&d.deck));
        e.status = status;
        e.local_title = local.map(|l| l.get("title").and_then(Value::as_str).unwrap_or("").to_string());
        e.local_updated_at = local.map(|l| l.get("updatedAt").and_then(Value::as_i64).unwrap_or(0));
        out.push(e);
    }
    Ok(out)
}

// ---------------------------------------------------------------------------------------------
// Import: apply

/// What to do with one entry. Defaults: new → `add`, conflict → `mine`, others → nothing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Choice {
    /// Import a new item.
    Add,
    /// Leave it out.
    Skip,
    /// Conflict: keep the local version.
    Mine,
    /// Conflict: replace the local version with the pack's.
    Theirs,
    /// Conflict: keep the local version and add the pack's as a copy.
    Both,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Applied {
    pub added: usize,
    pub replaced: usize,
    /// Identical items that were linked to the pack's ids.
    pub linked: usize,
    pub skipped: usize,
}

/// A deck the caller writes after the database changes were committed.
#[derive(Debug, Clone, PartialEq)]
pub struct DeckWrite {
    pub id: String,
    pub deck: Value,
}

enum Act {
    Add { keep_uid: bool },
    Replace(i64),
    Link(i64),
    Nothing,
}

fn act_for(e: &Entry, choice: Option<Choice>) -> Act {
    match e.status {
        Status::New => match choice {
            Some(Choice::Skip) | Some(Choice::Mine) => Act::Nothing,
            _ => Act::Add { keep_uid: true },
        },
        Status::Same => Act::Nothing,
        Status::Duplicate => match (choice, e.local_id) {
            (Some(Choice::Both), _) => Act::Add { keep_uid: false },
            (_, Some(id)) => Act::Link(id),
            _ => Act::Nothing,
        },
        Status::Conflict => match (choice, e.local_id) {
            (Some(Choice::Theirs), Some(id)) => Act::Replace(id),
            (Some(Choice::Theirs), None) if e.section == Section::Deck => Act::Replace(0),
            (Some(Choice::Both), _) => Act::Add { keep_uid: false },
            _ => Act::Nothing,
        },
    }
}

static NOTHING: Act = Act::Nothing;

fn act_of<'a>(acts: &'a HashMap<String, Act>, s: Section, uid: &str) -> &'a Act {
    acts.get(&entry_key(s, uid)).unwrap_or(&NOTHING)
}

fn folder_for(tx: &Transaction<'_>, name: &Option<String>, cache: &mut HashMap<String, i64>) -> Result<Option<i64>> {
    let Some(name) = name.as_ref().map(|n| n.trim()).filter(|n| !n.is_empty()) else { return Ok(None) };
    if let Some(id) = cache.get(name) {
        return Ok(Some(*id));
    }
    let id = match model::list_folders(tx)?.into_iter().find(|f| f.name == name) {
        Some(f) => f.id,
        None => model::create_folder(tx, name)?.id,
    };
    cache.insert(name.to_string(), id);
    Ok(Some(id))
}

fn add_collection(tx: &Transaction<'_>, col: &PackCollection) -> Result<i64> {
    let created = model::create_collection(tx, &col.name, &col.description)?;
    for item in &col.items {
        model::add_item(tx, created.id, &item.anchor, &item.label)?;
    }
    Ok(created.id)
}

/// Imports the chosen entries of a pack in one transaction (an error changes nothing). `plan` is
/// the preview computed for this pack; `choices` maps [`entry_key`] to a [`Choice`]. Returns the
/// counts and the decks the caller must write.
pub fn apply(c: &mut Connection, pack: &Pack, plan: &[Entry], choices: &HashMap<String, Choice>) -> Result<(Applied, Vec<DeckWrite>)> {
    let acts: HashMap<String, Act> = plan
        .iter()
        .map(|e| {
            let key = entry_key(e.section, &e.uid);
            let a = act_for(e, choices.get(&key).copied());
            (key, a)
        })
        .collect();
    let act = |s: Section, uid: &str| -> &Act { act_of(&acts, s, uid) };
    let mut n = Applied::default();
    let count = |a: &Act, n: &mut Applied| match a {
        Act::Add { .. } => n.added += 1,
        Act::Replace(_) => n.replaced += 1,
        Act::Link(_) => n.linked += 1,
        Act::Nothing => n.skipped += 1,
    };
    let now = now_ms();
    let tx = c.transaction()?;
    let mut folders = HashMap::new();

    for d in &pack.documents {
        let a = act(Section::Document, &d.uid);
        count(a, &mut n);
        match a {
            Act::Add { keep_uid } => {
                let folder_id = folder_for(&tx, &d.folder, &mut folders)?;
                let nd = NoteDocument {
                    id: 0,
                    title: d.title.clone(),
                    kind: d.kind.clone(),
                    folder_id,
                    doc: d.doc.clone(),
                    tags: d.tags.clone(),
                    created_at: d.created_at,
                    updated_at: d.updated_at,
                };
                let id = backup::add_document_tx(&tx, &nd, folder_id)?;
                if *keep_uid {
                    link_uid(&tx, OWNER_DOCUMENT, &d.uid, id)?;
                }
            }
            Act::Replace(id) => {
                let kind: String = tx.query_row("SELECT kind FROM note_document WHERE id = ?1", [id], |r| r.get(0))?;
                let (clean, text) = structured::sanitize(&kind, &d.doc)?;
                tx.execute(
                    "UPDATE note_document SET title = ?2, doc_json = ?3, plain_text = ?4, updated_at = ?5 WHERE id = ?1",
                    params![id, d.title.trim(), clean.to_string(), text, d.updated_at.max(now)],
                )?;
                model::set_tags(&tx, "document", *id, &d.tags)?;
            }
            Act::Link(id) => link_uid(&tx, OWNER_DOCUMENT, &d.uid, *id)?,
            Act::Nothing => {}
        }
    }

    for note in &pack.notes {
        let a = act(Section::Note, &note.uid);
        count(a, &mut n);
        match a {
            Act::Add { keep_uid } => {
                let local = Note {
                    id: 0,
                    anchor: note.anchor.clone(),
                    body: note.body.clone(),
                    tags: note.tags.clone(),
                    created_at: note.created_at,
                    updated_at: note.updated_at,
                };
                let id = backup::add_note_tx(&tx, &local)?;
                if *keep_uid {
                    link_uid(&tx, OWNER_NOTE, &note.uid, id)?;
                }
            }
            Act::Replace(id) => {
                // The passage of a note never changes; body and tags do.
                tx.execute("UPDATE note SET body = ?2, updated_at = ?3 WHERE id = ?1", params![id, note.body, note.updated_at.max(now)])?;
                model::set_tags(&tx, "note", *id, &note.tags)?;
            }
            Act::Link(id) => link_uid(&tx, OWNER_NOTE, &note.uid, *id)?,
            Act::Nothing => {}
        }
    }

    for h in &pack.highlights {
        let a = act(Section::Highlight, &h.uid);
        count(a, &mut n);
        match a {
            Act::Add { keep_uid } => {
                let local = Highlight {
                    id: 0,
                    anchor: h.anchor.clone(),
                    color: h.color.clone(),
                    style: h.style.clone(),
                    created_at: h.created_at,
                    updated_at: h.updated_at,
                };
                let id = backup::add_highlight_tx(&tx, &local)?;
                if *keep_uid {
                    link_uid(&tx, OWNER_HIGHLIGHT, &h.uid, id)?;
                }
            }
            Act::Replace(id) => {
                model::update_highlight(&tx, *id, &h.color, &h.style)?;
            }
            Act::Link(id) => link_uid(&tx, OWNER_HIGHLIGHT, &h.uid, *id)?,
            Act::Nothing => {}
        }
    }

    for col in &pack.collections {
        let a = act(Section::Collection, &col.uid);
        count(a, &mut n);
        match a {
            Act::Add { keep_uid } => {
                let id = add_collection(&tx, col)?;
                if *keep_uid {
                    link_uid(&tx, OWNER_COLLECTION, &col.uid, id)?;
                }
            }
            Act::Replace(id) => {
                model::update_collection(&tx, *id, &col.name, &col.description)?;
                tx.execute("DELETE FROM collection_item WHERE collection_id = ?1", [id])?;
                for item in &col.items {
                    model::add_item(&tx, *id, &item.anchor, &item.label)?;
                }
            }
            Act::Link(id) => link_uid(&tx, OWNER_COLLECTION, &col.uid, *id)?,
            Act::Nothing => {}
        }
    }

    let mut decks = Vec::new();
    for d in &pack.decks {
        let a = act(Section::Deck, &d.uid);
        count(a, &mut n);
        match a {
            Act::Add { keep_uid: true } | Act::Replace(_) => decks.push(DeckWrite { id: d.uid.clone(), deck: d.deck.clone() }),
            Act::Add { keep_uid: false } => {
                let id = new_uid();
                let mut deck = d.deck.clone();
                if let Some(obj) = deck.as_object_mut() {
                    obj.insert("id".into(), Value::String(id.clone()));
                }
                decks.push(DeckWrite { id, deck });
            }
            Act::Link(_) | Act::Nothing => {}
        }
    }
    tx.commit()?;
    Ok((n, decks))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::user::open_memory;
    use serde_json::json;

    fn bible(from: i64) -> Anchor {
        Anchor::Bible { version: None, canon_from: from, canon_to: from, word_from: None, word_to: None }
    }

    fn sample() -> (Connection, Selection) {
        let mut c = open_memory().unwrap();
        let folder = model::create_folder(&c, "Hauskreis").unwrap();
        let note_doc = model::create_document(
            &mut c,
            "note",
            Some(folder.id),
            "Gottes Liebe",
            &json!({"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Eigene Gedanken"}]}]}),
            &["Liebe".into()],
        )
        .unwrap();
        let study = json!({"type":"study","passage":{"canonFrom":59001019,"canonTo":59001027},"version":"LUT1912","lang":"de",
            "sections":[{"kind":"observe","title":"Beobachten","questions":[{"id":"o1","text":"Was hörst du?","answer":"Gottes Wort"}]}]});
        let study = model::create_document(&mut c, "study", None, "Jak 1", &study, &[]).unwrap();
        let note = model::add_note(&mut c, &bible(43_003_016), "Gott liebt die Welt", &["Liebe".into()]).unwrap();
        let hl = model::add_highlight(&c, &bible(43_003_016), "green", "fill").unwrap();
        let col = model::create_collection(&c, "Liebe", "Verse über Liebe").unwrap();
        model::add_item(&c, col.id, &bible(62_004_008), "1 Joh 4,8").unwrap();
        model::add_item(&c, col.id, &bible(43_003_016), "").unwrap();
        let sel = Selection {
            title: "Kurs".into(),
            documents: vec![note_doc.id, study.id],
            notes: vec![note.id],
            highlights: vec![hl.id],
            collections: vec![col.id],
            decks: vec![],
        };
        (c, sel)
    }

    fn deck() -> PackDeck {
        PackDeck { uid: "deck-1234abcd".into(), deck: json!({"version":1,"id":"deck-1234abcd","title":"Röm 8","style":"paper","theme":"socinus","format":"16:9","slides":[{"id":"s1","kind":"title","notes":""}],"createdAt":1,"updatedAt":2}) }
    }

    fn all_choices(plan: &[Entry], choice: Choice) -> HashMap<String, Choice> {
        plan.iter().map(|e| (entry_key(e.section, &e.uid), choice)).collect()
    }

    #[test]
    fn round_trip_into_an_empty_database() {
        let (c, sel) = sample();
        let pack = build(&c, &sel, vec![deck()], "Socinus Studio test").unwrap();
        let bytes = to_bytes(&pack).unwrap();
        let back = parse(&bytes).unwrap();
        assert_eq!(back, pack);
        assert_eq!(back.item_count(), 6);

        let mut fresh = open_memory().unwrap();
        let plan = plan(&fresh, &back, &HashMap::new()).unwrap();
        assert!(plan.iter().all(|e| e.status == Status::New), "{plan:?}");
        let (n, decks) = apply(&mut fresh, &back, &plan, &HashMap::new()).unwrap();
        assert_eq!(n, Applied { added: 6, replaced: 0, linked: 0, skipped: 0 });
        assert_eq!(decks, vec![DeckWrite { id: "deck-1234abcd".into(), deck: deck().deck }]);

        let docs = model::all_documents(&fresh).unwrap();
        let study = docs.iter().find(|d| d.kind == "study").unwrap();
        assert_eq!(study.doc["sections"][0]["questions"][0]["answer"], "Gottes Wort");
        let note_doc = docs.iter().find(|d| d.kind == "note").unwrap();
        assert_eq!(note_doc.tags, vec!["Liebe"]);
        assert_eq!(model::list_folders(&fresh).unwrap()[0].name, "Hauskreis");
        assert_eq!(note_doc.folder_id, Some(model::list_folders(&fresh).unwrap()[0].id));
        let lists = model::list_collections(&fresh).unwrap();
        assert_eq!((lists[0].name.as_str(), lists[0].item_count), ("Liebe", 2));
        assert_eq!(model::list_items(&fresh, lists[0].id).unwrap()[0].label, "1 Joh 4,8");

        // The same pack again: everything is known now.
        let again = super::plan(&fresh, &back, &HashMap::from([(deck().uid, deck().deck)])).unwrap();
        assert!(again.iter().all(|e| e.status == Status::Same), "{again:?}");
        let (n, decks) = apply(&mut fresh, &back, &again, &all_choices(&again, Choice::Add)).unwrap();
        assert_eq!((n.added, n.skipped), (0, 6));
        assert!(decks.is_empty());
        assert_eq!(model::all_documents(&fresh).unwrap().len(), 2);
    }

    #[test]
    fn uids_are_stable_across_exports() {
        let (c, sel) = sample();
        let a = build(&c, &sel, vec![], "t").unwrap();
        let b = build(&c, &sel, vec![], "t").unwrap();
        assert_eq!(a.documents.iter().map(|d| &d.uid).collect::<Vec<_>>(), b.documents.iter().map(|d| &d.uid).collect::<Vec<_>>());
        assert!(a.documents.iter().all(|d| valid_uid(&d.uid)));
        assert_ne!(a.documents[0].uid, a.documents[1].uid);
    }

    #[test]
    fn identical_local_items_are_duplicates_and_get_linked() {
        let (c, sel) = sample();
        let pack = build(&c, &sel, vec![], "t").unwrap();
        // The author's own database: same items, but under the pack's uids already → same.
        let own = plan(&c, &pack, &HashMap::new()).unwrap();
        assert!(own.iter().all(|e| e.status == Status::Same));

        // Another database with the same content typed in by hand (no uids) → duplicates.
        let (mut other, _) = sample();
        other.execute("DELETE FROM item_uid", []).unwrap();
        let p = plan(&other, &pack, &HashMap::new()).unwrap();
        assert!(p.iter().all(|e| e.status == Status::Duplicate), "{p:?}");
        let (n, _) = apply(&mut other, &pack, &p, &HashMap::new()).unwrap();
        assert_eq!((n.added, n.linked), (0, 5));
        assert_eq!(model::all_documents(&other).unwrap().len(), 2);
        // Linked: next time they are the same.
        assert!(plan(&other, &pack, &HashMap::new()).unwrap().iter().all(|e| e.status == Status::Same));
    }

    #[test]
    fn conflicts_are_shown_and_resolved_per_item() {
        let (c, sel) = sample();
        let pack = build(&c, &sel, vec![deck()], "t").unwrap();
        let mut friend = open_memory().unwrap();
        let first = plan(&friend, &pack, &HashMap::new()).unwrap();
        apply(&mut friend, &pack, &first, &HashMap::new()).unwrap();

        // The friend edits the note document and the verse list.
        let doc = model::all_documents(&friend).unwrap().into_iter().find(|d| d.kind == "note").unwrap();
        model::update_document(&mut friend, doc.id, "Gottes Liebe (mein Stand)", &doc.doc, &doc.tags).unwrap();
        let list = model::list_collections(&friend).unwrap()[0].clone();
        model::update_collection(&friend, list.id, "Liebe", "geändert").unwrap();
        let mut changed_deck = deck().deck;
        changed_deck["title"] = json!("Röm 8 (lokal)");
        let local_decks = HashMap::from([(deck().uid, changed_deck)]);

        let p = plan(&friend, &pack, &local_decks).unwrap();
        let conflicts: Vec<_> = p.iter().filter(|e| e.status == Status::Conflict).collect();
        assert_eq!(conflicts.len(), 3, "{p:?}");
        let doc_entry = conflicts.iter().find(|e| e.section == Section::Document).unwrap();
        assert_eq!(doc_entry.local_title.as_deref(), Some("Gottes Liebe (mein Stand)"));
        assert_eq!(doc_entry.title, "Gottes Liebe");

        // Defaults keep mine.
        let (n, decks) = apply(&mut friend, &pack, &p, &HashMap::new()).unwrap();
        assert_eq!((n.added, n.replaced), (0, 0));
        assert!(decks.is_empty());
        assert!(model::all_documents(&friend).unwrap().iter().any(|d| d.title == "Gottes Liebe (mein Stand)"));

        // Theirs for the document, both for the list, theirs for the deck.
        let choices = HashMap::from([
            (entry_key(Section::Document, &doc_entry.uid), Choice::Theirs),
            (entry_key(Section::Collection, &pack.collections[0].uid), Choice::Both),
            (entry_key(Section::Deck, &pack.decks[0].uid), Choice::Theirs),
        ]);
        let (n, decks) = apply(&mut friend, &pack, &p, &choices).unwrap();
        assert_eq!((n.added, n.replaced), (1, 2));
        let titles: Vec<String> = model::all_documents(&friend).unwrap().into_iter().map(|d| d.title).collect();
        assert!(titles.contains(&"Gottes Liebe".to_string()) && !titles.contains(&"Gottes Liebe (mein Stand)".to_string()), "{titles:?}");
        assert_eq!(model::list_collections(&friend).unwrap().len(), 2);
        assert_eq!(decks.len(), 1);
        assert_eq!(decks[0].id, "deck-1234abcd");
    }

    #[test]
    fn new_items_can_be_left_out() {
        let (c, sel) = sample();
        let pack = build(&c, &sel, vec![], "t").unwrap();
        let mut fresh = open_memory().unwrap();
        let p = plan(&fresh, &pack, &HashMap::new()).unwrap();
        let mut choices = all_choices(&p, Choice::Skip);
        choices.insert(entry_key(Section::Note, &pack.notes[0].uid), Choice::Add);
        let (n, _) = apply(&mut fresh, &pack, &p, &choices).unwrap();
        assert_eq!((n.added, n.skipped), (1, 4));
        assert_eq!(model::all_notes(&fresh).unwrap().len(), 1);
        assert!(model::all_documents(&fresh).unwrap().is_empty());
    }

    #[test]
    fn export_and_import_never_carry_protected_text() {
        let (c, _) = sample();
        // A document whose stored JSON holds work text (bypassing the editor's sanitizing).
        c.execute(
            "INSERT INTO note_document (title, kind, doc_json, plain_text, created_at, updated_at) VALUES ('Zitat', 'note', ?1, '', 1, 1)",
            [json!({"type":"doc","content":[
                {"type":"verseEmbed","attrs":{"anchor":{"type":"work","workSlug":"katechismus","lang":"de","blockId":3,"charStart":0,"charEnd":50},"text":"GEHEIMER WERKTEXT"},
                 "content":[{"type":"text","text":"GEHEIMER WERKTEXT"}]},
                {"type":"verseEmbed","attrs":{"anchor":{"type":"bible","version":"RNT1630","canonFrom":43003016,"canonTo":43003016}},
                 "content":[{"type":"text","text":"Sic Deus dilexit"}]}]})
            .to_string()],
        )
        .unwrap();
        let id = c.last_insert_rowid();
        let sel = Selection { documents: vec![id], ..Selection::default() };
        let pack = build(&c, &sel, vec![], "t").unwrap();
        let text = String::from_utf8(to_bytes(&pack).unwrap()).unwrap();
        assert!(!text.contains("GEHEIM"), "{text}");
        assert!(text.contains("katechismus"), "the reference travels");
        assert!(text.contains("Sic Deus dilexit"), "the Racovian NT is free since 2026-12-14");

        // A forged pack with protected text: the import strips it again.
        let mut forged = pack.clone();
        forged.documents[0].doc["content"][0]["content"] = json!([{"type":"text","text":"GEHEIMER WERKTEXT"}]);
        forged.documents[0].uid = new_uid();
        let mut fresh = open_memory().unwrap();
        let p = plan(&fresh, &forged, &HashMap::new()).unwrap();
        apply(&mut fresh, &forged, &p, &HashMap::new()).unwrap();
        let raw: String = fresh.query_row("SELECT doc_json || plain_text FROM note_document", [], |r| r.get(0)).unwrap();
        assert!(!raw.contains("GEHEIM"));
    }

    #[test]
    fn rejects_foreign_newer_and_broken_files() {
        assert!(parse(b"{\"format\":\"socinus-studio-backup\",\"version\":1}").is_err());
        assert!(parse(b"not json").is_err());
        let err = parse(b"{\"format\":\"socinus-studio-pack\",\"version\":2,\"createdAt\":0}").unwrap_err();
        assert!(err.to_string().contains("newer"), "{err}");
        let (c, sel) = sample();
        let mut pack = build(&c, &sel, vec![], "t").unwrap();
        pack.notes[0].uid = "../../x".into();
        assert!(parse(&to_bytes(&pack).unwrap()).is_err());
        let mut pack = build(&c, &sel, vec![], "t").unwrap();
        pack.highlights[0].color = "red".into();
        assert!(parse(&to_bytes(&pack).unwrap()).is_err());
        // Unknown fields of a later 1.x writer are ignored.
        let mut v: Value = serde_json::from_slice(&to_bytes(&build(&c, &sel, vec![], "t").unwrap()).unwrap()).unwrap();
        v["sharedFolder"] = json!({"author":"x"});
        assert!(parse(&serde_json::to_vec(&v).unwrap()).is_ok());
    }

    #[test]
    fn deleting_an_item_forgets_its_uid() {
        let (c, sel) = sample();
        let pack = build(&c, &sel, vec![], "t").unwrap();
        let id = find_uid(&c, OWNER_NOTE, &pack.notes[0].uid).unwrap().unwrap();
        model::delete_note(&c, id).unwrap();
        assert_eq!(find_uid(&c, OWNER_NOTE, &pack.notes[0].uid).unwrap(), None);
    }
}
