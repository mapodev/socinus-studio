//! Own topic paths (FEATURES L25, own part; feature A7): an ordered sequence of stations, each a
//! Bible passage, a work passage (block reference), a dispute dossier, an entity page, a note
//! document or a verse list, with the user's own commentary and an optional question for
//! reflection. Users build them from scratch, from a duplicated curated path, or by adding the
//! current location ("Add to topic path…").
//!
//! Content protection: only references (canon IDs, work slug + language + block id, dossier and
//! entity identifiers, local note/list ids) and the user's own text are stored — never text of a
//! work, an edition or a dossier. The share file (`.szpath`, [`to_file`] / [`from_file`]) carries
//! references and own text only; note and verse-list stations travel without their local id (they
//! cannot be resolved on another computer). Every user-initiated change is one undoable action
//! (`commands::topicpaths`). Not synced (no entity in `docs/sync/SPEC.md`); travels in backups.

use std::collections::HashMap;

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

use super::{now_ms, Result, UserError};

/// Schema step (appended to `schema::MIGRATIONS`; its number is its position).
pub const MIGRATION: &[&str] = &[
    "CREATE TABLE topic_path (
       id         INTEGER PRIMARY KEY,
       title      TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
       intro      TEXT NOT NULL DEFAULT '' CHECK (length(intro) <= 4000),
       origin     TEXT NOT NULL DEFAULT '' CHECK (length(origin) <= 64),
       created_at INTEGER NOT NULL,
       updated_at INTEGER NOT NULL)",
    "CREATE TABLE topic_station (
       id         INTEGER PRIMARY KEY,
       path_id    INTEGER NOT NULL,
       position   INTEGER NOT NULL,
       kind       TEXT NOT NULL CHECK (kind IN ('bible', 'work', 'dossier', 'entity', 'note', 'list')),
       canon_from INTEGER,
       canon_to   INTEGER,
       work_slug  TEXT,
       lang       TEXT,
       block_id   INTEGER,
       target     TEXT NOT NULL DEFAULT '' CHECK (length(target) <= 160),
       title      TEXT NOT NULL DEFAULT '' CHECK (length(title) <= 200),
       comment    TEXT NOT NULL DEFAULT '' CHECK (length(comment) <= 4000),
       question   TEXT NOT NULL DEFAULT '' CHECK (length(question) <= 1000),
       CHECK ((kind = 'bible') = (canon_from IS NOT NULL AND canon_to IS NOT NULL)),
       CHECK (canon_to IS NULL OR canon_to >= canon_from),
       CHECK ((kind = 'work') = (work_slug IS NOT NULL AND lang IS NOT NULL AND block_id IS NOT NULL)))",
    "CREATE INDEX topic_station_path_idx ON topic_station (path_id, position)",
    "CREATE TRIGGER topic_path_delete_stations AFTER DELETE ON topic_path
     BEGIN DELETE FROM topic_station WHERE path_id = OLD.id; END",
];

/// Most own topic paths.
pub const MAX_PATHS: i64 = 500;
/// Most stations of one path (the longest curated path has 16).
pub const MAX_STATIONS: usize = 200;
pub const MAX_TITLE: usize = 200;
pub const MAX_INTRO: usize = 4_000;
pub const MAX_COMMENT: usize = 4_000;
pub const MAX_QUESTION: usize = 1_000;
pub const MAX_ORIGIN: usize = 64;
/// Longest entity or dossier identifier.
pub const MAX_TARGET: usize = 160;
/// Largest `.szpath` file that is read (200 stations of the longest texts fit easily).
pub const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
pub const FILE_FORMAT: &str = "socinus-studio-topic-path";
pub const FILE_VERSION: u32 = 1;
pub const EXTENSION: &str = "szpath";
const FIRST_CANON: i64 = 1_000_000;
const LAST_CANON: i64 = 66_999_999;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Bible,
    Work,
    Dossier,
    Entity,
    Note,
    List,
}

impl Kind {
    fn as_str(self) -> &'static str {
        match self {
            Kind::Bible => "bible",
            Kind::Work => "work",
            Kind::Dossier => "dossier",
            Kind::Entity => "entity",
            Kind::Note => "note",
            Kind::List => "list",
        }
    }

    fn parse(s: &str) -> Kind {
        match s {
            "bible" => Kind::Bible,
            "work" => Kind::Work,
            "dossier" => Kind::Dossier,
            "entity" => Kind::Entity,
            "note" => Kind::Note,
            _ => Kind::List,
        }
    }
}

/// A work passage by reference (like a work anchor of a note, without a character range).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkRef {
    pub work_slug: String,
    pub lang: String,
    pub block_id: i64,
}

/// What a station points to and the user's own text about it. `range` is set for `bible`, `work`
/// for `work`; `target` holds the dossier id, the entity (`word:G3056`, `author:<name>`,
/// `work:<id>`, `book:<1-66>`) or the local note document / verse list id (empty: not available
/// on this computer, e.g. after importing someone else's path).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StationInput {
    pub kind: Kind,
    #[serde(default)]
    pub range: Option<[i64; 2]>,
    #[serde(default)]
    pub work: Option<WorkRef>,
    #[serde(default)]
    pub target: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub comment: String,
    #[serde(default)]
    pub question: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Station {
    pub id: i64,
    pub kind: Kind,
    pub range: Option<[i64; 2]>,
    pub work: Option<WorkRef>,
    pub target: String,
    pub title: String,
    pub comment: String,
    pub question: String,
}

impl Station {
    fn input(&self) -> StationInput {
        StationInput {
            kind: self.kind,
            range: self.range,
            work: self.work.clone(),
            target: self.target.clone(),
            title: self.title.clone(),
            comment: self.comment.clone(),
            question: self.question.clone(),
        }
    }
}

/// The user's own text of a station (an edit keeps what it points to).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StationText {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub comment: String,
    #[serde(default)]
    pub question: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TopicPath {
    pub id: i64,
    pub title: String,
    pub intro: String,
    /// Id of the curated path this one was duplicated from (empty: built from scratch or imported).
    pub origin: String,
    pub stations: Vec<Station>,
    pub created_at: i64,
    pub updated_at: i64,
}

/// A path in the list (no stations).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PathSummary {
    pub id: i64,
    pub title: String,
    pub intro: String,
    pub origin: String,
    pub station_count: i64,
    pub updated_at: i64,
}

/// A new path (from scratch, duplicated or imported).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PathInput {
    pub title: String,
    #[serde(default)]
    pub intro: String,
    #[serde(default)]
    pub origin: String,
    #[serde(default)]
    pub stations: Vec<StationInput>,
}

fn invalid(msg: &str) -> UserError {
    UserError::Invalid(msg.into())
}

/// Own text: trimmed, at most `max` characters, no control characters (line breaks and tabs only
/// where `multiline`).
fn clean_text(s: &str, max: usize, what: &str, required: bool, multiline: bool) -> Result<String> {
    let s = s.trim();
    let bad = |c: char| c.is_control() && !(multiline && (c == '\n' || c == '\t'));
    if (required && s.is_empty()) || s.chars().count() > max || s.chars().any(bad) {
        return Err(invalid(what));
    }
    Ok(s.to_string())
}

fn check_range(r: &[i64; 2]) -> Result<()> {
    let [a, b] = *r;
    if !(FIRST_CANON..=LAST_CANON).contains(&a) || !(FIRST_CANON..=LAST_CANON).contains(&b) || a > b {
        return Err(invalid("invalid passage"));
    }
    Ok(())
}

fn is_slug(s: &str, max: usize) -> bool {
    !s.is_empty() && s.len() <= max && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'.' | b'_'))
}

fn check_work(w: &WorkRef) -> Result<()> {
    let lang_ok = (2..=3).contains(&w.lang.len()) && w.lang.bytes().all(|b| b.is_ascii_lowercase());
    if !is_slug(&w.work_slug, 120) || !lang_ok || !(1..=i64::from(i32::MAX)).contains(&w.block_id) {
        return Err(invalid("invalid work passage"));
    }
    Ok(())
}

fn is_number(s: &str, max_len: usize) -> bool {
    !s.is_empty() && s.len() <= max_len && s.bytes().all(|b| b.is_ascii_digit()) && !s.starts_with('0')
}

/// An entity identifier: `word:G3056` / `word:H430`, `author:<name>`, `work:<id>`, `book:<1-66>`.
pub fn valid_entity(target: &str) -> bool {
    let Some((kind, id)) = target.split_once(':') else { return false };
    match kind {
        "word" => {
            let mut chars = id.chars();
            matches!(chars.next(), Some('G' | 'H')) && is_number(chars.as_str(), 5)
        }
        "author" => {
            let id = id.trim();
            !id.is_empty() && id == id.trim() && id.chars().count() <= 120 && !id.chars().any(char::is_control)
        }
        "work" => is_number(id, 9),
        "book" => is_number(id, 2) && id.parse::<u8>().is_ok_and(|n| (1..=66).contains(&n)),
        _ => false,
    }
}

/// A station that passes the bounds, with its text cleaned; only the fields of its kind are kept.
fn check_station(s: &StationInput) -> Result<StationInput> {
    let title = clean_text(&s.title, MAX_TITLE, "invalid station title", false, false)?;
    let comment = clean_text(&s.comment, MAX_COMMENT, "invalid station comment", false, true)?;
    let question = clean_text(&s.question, MAX_QUESTION, "invalid station question", false, true)?;
    let target = s.target.trim();
    if target.chars().count() > MAX_TARGET {
        return Err(invalid("invalid station target"));
    }
    let (range, work, target) = match s.kind {
        Kind::Bible => {
            let r = s.range.ok_or_else(|| invalid("a Bible station needs a passage"))?;
            check_range(&r)?;
            (Some(r), None, String::new())
        }
        Kind::Work => {
            let w = s.work.clone().ok_or_else(|| invalid("a work station needs a work passage"))?;
            check_work(&w)?;
            (None, Some(w), String::new())
        }
        Kind::Dossier => {
            if !is_slug(target, 80) {
                return Err(invalid("invalid dossier"));
            }
            (None, None, target.to_string())
        }
        Kind::Entity => {
            if !valid_entity(target) {
                return Err(invalid("invalid entity"));
            }
            (None, None, target.to_string())
        }
        Kind::Note | Kind::List => {
            if !target.is_empty() && !is_number(target, 12) {
                return Err(invalid("invalid note or verse list"));
            }
            (None, None, target.to_string())
        }
    };
    Ok(StationInput { kind: s.kind, range, work, target, title, comment, question })
}

fn insert_station(c: &Connection, path_id: i64, position: i64, s: &StationInput) -> Result<i64> {
    c.execute(
        "INSERT INTO topic_station (path_id, position, kind, canon_from, canon_to, work_slug, lang, block_id, target, title, comment, question)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        params![
            path_id,
            position,
            s.kind.as_str(),
            s.range.map(|r| r[0]),
            s.range.map(|r| r[1]),
            s.work.as_ref().map(|w| w.work_slug.as_str()),
            s.work.as_ref().map(|w| w.lang.as_str()),
            s.work.as_ref().map(|w| w.block_id),
            s.target,
            s.title,
            s.comment,
            s.question
        ],
    )?;
    Ok(c.last_insert_rowid())
}

fn station_from_row(r: &Row<'_>) -> rusqlite::Result<Station> {
    let from: Option<i64> = r.get(2)?;
    let to: Option<i64> = r.get(3)?;
    let slug: Option<String> = r.get(4)?;
    let lang: Option<String> = r.get(5)?;
    let block: Option<i64> = r.get(6)?;
    Ok(Station {
        id: r.get(0)?,
        kind: Kind::parse(&r.get::<_, String>(1)?),
        range: from.zip(to).map(|(a, b)| [a, b]),
        work: match (slug, lang, block) {
            (Some(work_slug), Some(lang), Some(block_id)) => Some(WorkRef { work_slug, lang, block_id }),
            _ => None,
        },
        target: r.get(7)?,
        title: r.get(8)?,
        comment: r.get(9)?,
        question: r.get(10)?,
    })
}

fn stations(c: &Connection, path_id: i64) -> Result<Vec<Station>> {
    let mut stmt = c.prepare_cached(
        "SELECT id, kind, canon_from, canon_to, work_slug, lang, block_id, target, title, comment, question
           FROM topic_station WHERE path_id = ?1 ORDER BY position, id",
    )?;
    let rows = stmt.query_map([path_id], station_from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// One path with its stations in order.
pub fn get(c: &Connection, id: i64) -> Result<TopicPath> {
    let mut p = c
        .query_row("SELECT id, title, intro, origin, created_at, updated_at FROM topic_path WHERE id = ?1", [id], |r| {
            Ok(TopicPath {
                id: r.get(0)?,
                title: r.get(1)?,
                intro: r.get(2)?,
                origin: r.get(3)?,
                created_at: r.get(4)?,
                updated_at: r.get(5)?,
                stations: Vec::new(),
            })
        })
        .optional()?
        .ok_or(UserError::NotFound)?;
    p.stations = stations(c, id)?;
    Ok(p)
}

/// All own paths, most recently changed first (at most [`MAX_PATHS`] exist).
pub fn list(c: &Connection) -> Result<Vec<PathSummary>> {
    let mut stmt = c.prepare(
        "SELECT id, title, intro, origin, updated_at, (SELECT count(*) FROM topic_station s WHERE s.path_id = topic_path.id)
           FROM topic_path ORDER BY updated_at DESC, id DESC LIMIT ?1",
    )?;
    let rows = stmt
        .query_map([MAX_PATHS], |r| {
            Ok(PathSummary { id: r.get(0)?, title: r.get(1)?, intro: r.get(2)?, origin: r.get(3)?, updated_at: r.get(4)?, station_count: r.get(5)? })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn touch(c: &Connection, id: i64) -> Result<()> {
    if c.execute("UPDATE topic_path SET updated_at = ?2 WHERE id = ?1", params![id, now_ms()])? == 0 {
        return Err(UserError::NotFound);
    }
    Ok(())
}

fn exists(c: &Connection, table: &str, id: &str) -> Result<bool> {
    let Ok(id) = id.parse::<i64>() else { return Ok(false) };
    Ok(c.query_row(&format!("SELECT EXISTS (SELECT 1 FROM {table} WHERE id = ?1)"), [id], |r| r.get(0))?)
}

/// A station added by the user must name a note or verse list that exists here.
fn check_local(c: &Connection, s: &StationInput) -> Result<()> {
    let table = match s.kind {
        Kind::Note => "note_document",
        Kind::List => "collection",
        _ => return Ok(()),
    };
    if s.target.is_empty() || !exists(c, table, &s.target)? {
        return Err(invalid("the note or verse list does not exist"));
    }
    Ok(())
}

/// A new path. `strict`: note and verse-list stations must exist here (user input); an import or
/// restore keeps unresolved ones (empty target).
fn create_with(c: &Connection, input: &PathInput, strict: bool) -> Result<TopicPath> {
    let title = clean_text(&input.title, MAX_TITLE, "invalid title", true, false)?;
    let intro = clean_text(&input.intro, MAX_INTRO, "invalid introduction", false, true)?;
    let origin = input.origin.trim();
    if !origin.is_empty() && !is_slug(origin, MAX_ORIGIN) {
        return Err(invalid("invalid origin"));
    }
    if input.stations.len() > MAX_STATIONS {
        return Err(invalid("too many stations"));
    }
    let stations = input.stations.iter().map(check_station).collect::<Result<Vec<_>>>()?;
    if strict {
        stations.iter().try_for_each(|s| check_local(c, s))?;
    }
    let count: i64 = c.query_row("SELECT count(*) FROM topic_path", [], |r| r.get(0))?;
    if count >= MAX_PATHS {
        return Err(invalid("too many topic paths"));
    }
    let now = now_ms();
    c.execute(
        "INSERT INTO topic_path (title, intro, origin, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)",
        params![title, intro, origin, now],
    )?;
    let id = c.last_insert_rowid();
    for (i, s) in stations.iter().enumerate() {
        insert_station(c, id, i as i64, s)?;
    }
    get(c, id)
}

/// A new path from the user (from scratch or a duplicated curated path).
pub fn create(c: &Connection, input: &PathInput) -> Result<TopicPath> {
    create_with(c, input, true)
}

/// Title and introduction.
pub fn update(c: &Connection, id: i64, title: &str, intro: &str) -> Result<TopicPath> {
    let current = get(c, id)?;
    let title = clean_text(title, MAX_TITLE, "invalid title", true, false)?;
    let intro = clean_text(intro, MAX_INTRO, "invalid introduction", false, true)?;
    if title == current.title && intro == current.intro {
        return Ok(current);
    }
    c.execute("UPDATE topic_path SET title = ?2, intro = ?3, updated_at = ?4 WHERE id = ?1", params![id, title, intro, now_ms()])?;
    get(c, id)
}

pub fn delete(c: &Connection, id: i64) -> Result<()> {
    if c.execute("DELETE FROM topic_path WHERE id = ?1", [id])? == 0 {
        return Err(UserError::NotFound);
    }
    Ok(())
}

fn renumber(c: &Connection, path_id: i64, ids: &[i64]) -> Result<()> {
    let mut stmt = c.prepare("UPDATE topic_station SET position = ?3 WHERE id = ?1 AND path_id = ?2 AND position IS NOT ?3")?;
    for (i, id) in ids.iter().enumerate() {
        stmt.execute(params![id, path_id, i as i64])?;
    }
    Ok(())
}

/// Adds a station at `at` (end when `None` or past the end).
pub fn add_station(c: &Connection, path_id: i64, s: &StationInput, at: Option<usize>) -> Result<TopicPath> {
    let current = get(c, path_id)?;
    if current.stations.len() >= MAX_STATIONS {
        return Err(invalid("too many stations"));
    }
    let s = check_station(s)?;
    check_local(c, &s)?;
    let at = at.unwrap_or(usize::MAX).min(current.stations.len());
    let id = insert_station(c, path_id, at as i64, &s)?;
    let mut ids: Vec<i64> = current.stations.iter().map(|x| x.id).collect();
    ids.insert(at, id);
    renumber(c, path_id, &ids)?;
    touch(c, path_id)?;
    get(c, path_id)
}

fn path_of_station(c: &Connection, station_id: i64) -> Result<i64> {
    c.query_row("SELECT path_id FROM topic_station WHERE id = ?1", [station_id], |r| r.get(0)).optional()?.ok_or(UserError::NotFound)
}

/// The user's own text of a station.
pub fn update_station(c: &Connection, station_id: i64, text: &StationText) -> Result<TopicPath> {
    let path_id = path_of_station(c, station_id)?;
    let title = clean_text(&text.title, MAX_TITLE, "invalid station title", false, false)?;
    let comment = clean_text(&text.comment, MAX_COMMENT, "invalid station comment", false, true)?;
    let question = clean_text(&text.question, MAX_QUESTION, "invalid station question", false, true)?;
    let changed = c.execute(
        "UPDATE topic_station SET title = ?2, comment = ?3, question = ?4
          WHERE id = ?1 AND (title IS NOT ?2 OR comment IS NOT ?3 OR question IS NOT ?4)",
        params![station_id, title, comment, question],
    )?;
    if changed > 0 {
        touch(c, path_id)?;
    }
    get(c, path_id)
}

pub fn delete_station(c: &Connection, station_id: i64) -> Result<TopicPath> {
    let path_id = path_of_station(c, station_id)?;
    c.execute("DELETE FROM topic_station WHERE id = ?1", [station_id])?;
    let ids: Vec<i64> = stations(c, path_id)?.iter().map(|s| s.id).collect();
    renumber(c, path_id, &ids)?;
    touch(c, path_id)?;
    get(c, path_id)
}

/// New order of the stations: `ids` must be exactly the path's stations.
pub fn reorder(c: &Connection, path_id: i64, ids: &[i64]) -> Result<TopicPath> {
    let current = get(c, path_id)?;
    let mut have: Vec<i64> = current.stations.iter().map(|s| s.id).collect();
    let mut want = ids.to_vec();
    have.sort_unstable();
    want.sort_unstable();
    if have != want {
        return Err(invalid("the order must name every station of the path once"));
    }
    if current.stations.iter().map(|s| s.id).eq(ids.iter().copied()) {
        return Ok(current);
    }
    renumber(c, path_id, ids)?;
    touch(c, path_id)?;
    get(c, path_id)
}

// ---------------------------------------------------------------------------------------------
// Share file (.szpath)

/// The share file: references and own text only.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PathFile {
    pub format: String,
    pub version: u32,
    #[serde(default)]
    pub generator: String,
    #[serde(default)]
    pub created_at: i64,
    pub path: PathInput,
}

/// The share file of a path. Note and verse-list stations lose their local id (they are private
/// and mean nothing on another computer); their title and commentary stay.
pub fn to_file(c: &Connection, id: i64, generator: &str) -> Result<Vec<u8>> {
    let p = get(c, id)?;
    let stations = p
        .stations
        .iter()
        .map(|s| {
            let mut i = s.input();
            if matches!(s.kind, Kind::Note | Kind::List) {
                i.target = String::new();
            }
            i
        })
        .collect();
    let file = PathFile {
        format: FILE_FORMAT.into(),
        version: FILE_VERSION,
        generator: generator.chars().take(80).collect(),
        created_at: now_ms(),
        path: PathInput { title: p.title, intro: p.intro, origin: p.origin, stations },
    };
    serde_json::to_vec_pretty(&file).map_err(|e| UserError::Format(e.to_string()))
}

/// Reads and checks a share file (size, format, version, every bound; unknown fields refused).
pub fn parse_file(bytes: &[u8]) -> Result<PathInput> {
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return Err(invalid("the topic path file is too large"));
    }
    let file: PathFile = serde_json::from_slice(bytes).map_err(|e| UserError::Format(format!("not a topic path file: {e}")))?;
    if file.format != FILE_FORMAT {
        return Err(UserError::Format("not a topic path file".into()));
    }
    if file.version != FILE_VERSION {
        return Err(UserError::Format(format!("unsupported topic path file version {}", file.version)));
    }
    let mut input = file.path;
    if input.stations.len() > MAX_STATIONS {
        return Err(invalid("too many stations"));
    }
    // Local ids of someone else's notes and lists mean nothing here.
    for s in &mut input.stations {
        if matches!(s.kind, Kind::Note | Kind::List) {
            s.target = String::new();
        }
    }
    let stations = input.stations.iter().map(check_station).collect::<Result<Vec<_>>>()?;
    clean_text(&input.title, MAX_TITLE, "invalid title", true, false)?;
    clean_text(&input.intro, MAX_INTRO, "invalid introduction", false, true)?;
    Ok(PathInput { stations, ..input })
}

/// Imports a share file as a new path (call inside one undo action).
pub fn from_file(c: &Connection, bytes: &[u8]) -> Result<TopicPath> {
    let input = parse_file(bytes)?;
    create_with(c, &input, false)
}

// ---------------------------------------------------------------------------------------------
// Backup

/// All paths with stations (backup).
pub fn export(c: &Connection) -> Result<Vec<TopicPath>> {
    let ids: Vec<i64> = {
        let mut stmt = c.prepare("SELECT id FROM topic_path ORDER BY created_at, id")?;
        let rows = stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        rows
    };
    ids.into_iter().map(|id| get(c, id)).collect()
}

/// Note and verse-list stations of the kept paths with the title (and kind) or name of their
/// target, read before a replacing restore that keeps the paths (a backup without them) deletes
/// the documents and lists: (station id, `note`/`list`, title or name, document kind).
pub type KeptTargets = Vec<(i64, String, String, String)>;

pub fn kept_targets(c: &Connection) -> Result<KeptTargets> {
    let mut stmt = c.prepare(
        "SELECT s.id, s.kind, d.title, d.kind FROM topic_station s JOIN note_document d ON d.id = CAST(s.target AS INTEGER)
          WHERE s.kind = 'note' AND s.target <> ''
         UNION ALL
         SELECT s.id, s.kind, l.name, '' FROM topic_station s JOIN collection l ON l.id = CAST(s.target AS INTEGER)
          WHERE s.kind = 'list' AND s.target <> ''",
    )?;
    let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// After a replacing restore that kept the paths: note and list stations follow their document or
/// list to its restored id (matched like the merge: documents by title and kind, lists by name);
/// a target that is gone becomes empty instead of pointing at whatever now has its old id.
pub fn retarget_kept(c: &Connection, kept: &KeptTargets) -> Result<()> {
    c.execute("UPDATE topic_station SET target = '' WHERE kind IN ('note', 'list')", [])?;
    for (station, kind, title, doc_kind) in kept {
        let id: Option<i64> = if kind == "note" {
            c.query_row("SELECT id FROM note_document WHERE title = ?1 AND kind = ?2 ORDER BY id LIMIT 1", params![title, doc_kind], |r| r.get(0)).optional()?
        } else {
            c.query_row("SELECT id FROM collection WHERE name = ?1 ORDER BY id LIMIT 1", params![title], |r| r.get(0)).optional()?
        };
        if let Some(id) = id {
            c.execute("UPDATE topic_station SET target = ?2 WHERE id = ?1", params![station, id.to_string()])?;
        }
    }
    Ok(())
}

/// Backup restore of one path. `docs` / `lists` map the backup's note document and verse list ids
/// to the restored ones (unmapped targets become empty). A path with the same title and stations
/// is not added again. Returns whether it was added: `false` for one that is there already, an
/// invalid one or one past [`MAX_PATHS`].
pub fn merge(c: &Connection, p: &TopicPath, docs: &HashMap<i64, i64>, lists: &HashMap<i64, i64>) -> Result<bool> {
    let map = |target: &str, ids: &HashMap<i64, i64>| target.parse::<i64>().ok().and_then(|old| ids.get(&old)).map(|n| n.to_string()).unwrap_or_default();
    let stations: Vec<StationInput> = p
        .stations
        .iter()
        .map(|s| {
            let mut i = s.input();
            match s.kind {
                Kind::Note => i.target = map(&s.target, docs),
                Kind::List => i.target = map(&s.target, lists),
                _ => {}
            }
            i
        })
        .collect();
    // Only paths with the same title are compared (not every path once per backup entry).
    let same_title: Vec<i64> = {
        let mut stmt = c.prepare("SELECT id FROM topic_path WHERE title = ?1")?;
        let rows = stmt.query_map([p.title.trim()], |r| r.get(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        rows
    };
    for id in same_title {
        if get(c, id)?.stations.iter().map(Station::input).eq(stations.iter().cloned()) {
            return Ok(false);
        }
    }
    let input = PathInput { title: p.title.clone(), intro: p.intro.clone(), origin: p.origin.clone(), stations };
    match create_with(c, &input, false) {
        Ok(created) => {
            c.execute("UPDATE topic_path SET created_at = ?2 WHERE id = ?1", params![created.id, p.created_at])?;
            Ok(true)
        }
        Err(UserError::Invalid(_)) => Ok(false),
        Err(other) => Err(other),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::user::open_memory;
    use crate::user::undo::{self, Act};

    const JOHN_3_16: i64 = 43_003_016;

    fn bible(from: i64, to: i64, comment: &str) -> StationInput {
        StationInput { kind: Kind::Bible, range: Some([from, to]), work: None, target: String::new(), title: String::new(), comment: comment.into(), question: String::new() }
    }

    fn work(slug: &str, block: i64) -> StationInput {
        StationInput {
            kind: Kind::Work,
            range: None,
            work: Some(WorkRef { work_slug: slug.into(), lang: "de".into(), block_id: block }),
            target: String::new(),
            title: "Crell".into(),
            comment: String::new(),
            question: "Was folgt daraus?".into(),
        }
    }

    fn other(kind: Kind, target: &str) -> StationInput {
        StationInput { kind, range: None, work: None, target: target.into(), title: String::new(), comment: String::new(), question: String::new() }
    }

    fn path(title: &str, stations: Vec<StationInput>) -> PathInput {
        PathInput { title: title.into(), intro: "Einleitung\nzweite Zeile".into(), origin: String::new(), stations }
    }

    fn note(c: &Connection) -> i64 {
        c.execute(r#"INSERT INTO note_document (title, doc_json, plain_text, created_at, updated_at) VALUES ('Meine Notiz', '{"type":"doc","content":[]}', '', 1, 1)"#, []).unwrap();
        c.last_insert_rowid()
    }

    fn list_id(c: &Connection) -> i64 {
        crate::user::model::create_collection(c, "Liste", "").unwrap().id
    }

    #[test]
    fn migration_creates_the_tables() {
        let c = open_memory().unwrap();
        assert_eq!(crate::user::schema_version(&c).unwrap(), crate::user::schema::current_version());
        for t in ["topic_path", "topic_station"] {
            let n: i64 = c.query_row("SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = ?1", [t], |r| r.get(0)).unwrap();
            assert_eq!(n, 1, "{t}");
        }
        assert!(crate::user::schema::MIGRATIONS.contains(&MIGRATION), "registered in schema.rs");
    }

    #[test]
    fn an_older_database_migrates_and_keeps_its_data() {
        let mut c = rusqlite::Connection::open_in_memory().unwrap();
        let step = crate::user::schema::MIGRATIONS.iter().position(|m| *m == MIGRATION).unwrap();
        let tx = c.transaction().unwrap();
        for s in &crate::user::schema::MIGRATIONS[..step] {
            for ddl in *s {
                tx.execute_batch(ddl).unwrap();
            }
        }
        tx.execute("INSERT INTO schema_version (version) VALUES (?1)", [step as i64]).unwrap();
        tx.execute("INSERT INTO tag (name, created_at) VALUES ('kept', 1)", []).unwrap();
        tx.commit().unwrap();
        crate::user::migrate(&mut c).unwrap();
        assert_eq!(crate::user::schema_version(&c).unwrap(), crate::user::schema::current_version());
        let kept: i64 = c.query_row("SELECT count(*) FROM tag WHERE name = 'kept'", [], |r| r.get(0)).unwrap();
        assert_eq!(kept, 1);
        crate::user::undo::install(&c).unwrap();
        assert_eq!(create(&c, &path("Pfad", vec![bible(JOHN_3_16, JOHN_3_16, "")])).unwrap().stations.len(), 1);
    }

    #[test]
    fn create_get_list_with_every_kind() {
        let c = open_memory().unwrap();
        let (n, l) = (note(&c), list_id(&c));
        let p = create(
            &c,
            &path(
                "  Mein Pfad ",
                vec![
                    bible(JOHN_3_16, JOHN_3_16 + 2, " Gott liebt "),
                    work("crell-de-uno-deo-patre", 7),
                    other(Kind::Dossier, "john-1-1"),
                    other(Kind::Entity, "word:G3056"),
                    other(Kind::Entity, "author:Fausto Sozzini"),
                    other(Kind::Note, &n.to_string()),
                    other(Kind::List, &l.to_string()),
                ],
            ),
        )
        .unwrap();
        assert_eq!(p.title, "Mein Pfad");
        assert_eq!(p.stations.len(), 7);
        assert_eq!(p.stations[0].range, Some([JOHN_3_16, JOHN_3_16 + 2]));
        assert_eq!(p.stations[0].comment, "Gott liebt");
        assert_eq!(p.stations[1].work.as_ref().unwrap().block_id, 7);
        assert_eq!(p.stations[1].question, "Was folgt daraus?");
        assert_eq!(p.stations[5].target, n.to_string());
        let all = list(&c).unwrap();
        assert_eq!((all.len(), all[0].station_count, all[0].intro.as_str()), (1, 7, "Einleitung\nzweite Zeile"));
        assert_eq!(get(&c, p.id).unwrap(), p);
    }

    #[test]
    fn invalid_inputs_are_refused() {
        let c = open_memory().unwrap();
        let bad_stations = [
            bible(JOHN_3_16 + 1, JOHN_3_16, ""),
            bible(1, 2, ""),
            bible(JOHN_3_16, 67_001_001, ""),
            StationInput { range: None, ..bible(JOHN_3_16, JOHN_3_16, "") },
            work("Crell; DROP TABLE topic_path", 1),
            work("crell", 0),
            StationInput { work: Some(WorkRef { work_slug: "crell".into(), lang: "deutsch".into(), block_id: 1 }), ..work("crell", 1) },
            other(Kind::Dossier, "../etc/passwd"),
            other(Kind::Dossier, ""),
            other(Kind::Entity, "word:X1"),
            other(Kind::Entity, "book:67"),
            other(Kind::Entity, "author:"),
            other(Kind::Entity, "place:Raków"),
            other(Kind::Note, "abc"),
            other(Kind::Note, "999999"), // no such note
            other(Kind::List, ""),
            bible(JOHN_3_16, JOHN_3_16, &"x".repeat(MAX_COMMENT + 1)),
            StationInput { title: "a\u{7}b".into(), ..bible(JOHN_3_16, JOHN_3_16, "") },
            StationInput { question: "q".repeat(MAX_QUESTION + 1), ..bible(JOHN_3_16, JOHN_3_16, "") },
        ];
        for s in bad_stations {
            assert!(create(&c, &path("P", vec![s.clone()])).is_err(), "{s:?}");
        }
        assert!(create(&c, &path("  ", vec![])).is_err());
        assert!(create(&c, &path(&"t".repeat(MAX_TITLE + 1), vec![])).is_err());
        assert!(create(&c, &PathInput { origin: "a b".into(), ..path("P", vec![]) }).is_err());
        assert!(create(&c, &path("P", vec![bible(JOHN_3_16, JOHN_3_16, ""); MAX_STATIONS + 1])).is_err());
        assert_eq!(list(&c).unwrap().len(), 0, "nothing stored");
        // a station without its kind's field keeps only its own fields
        let mixed = StationInput { work: Some(WorkRef { work_slug: "x".into(), lang: "de".into(), block_id: 1 }), target: "zzz".into(), ..bible(JOHN_3_16, JOHN_3_16, "") };
        let p = create(&c, &path("P", vec![mixed])).unwrap();
        assert_eq!((p.stations[0].work.clone(), p.stations[0].target.as_str()), (None, ""));
    }

    #[test]
    fn stations_are_added_edited_reordered_and_deleted() {
        let c = open_memory().unwrap();
        let p = create(&c, &path("P", vec![bible(JOHN_3_16, JOHN_3_16, "a"), bible(45_008_028, 45_008_028, "b")])).unwrap();
        let p = add_station(&c, p.id, &other(Kind::Dossier, "rom-9-5"), Some(1)).unwrap();
        assert_eq!(p.stations.iter().map(|s| s.kind).collect::<Vec<_>>(), vec![Kind::Bible, Kind::Dossier, Kind::Bible]);
        let p = add_station(&c, p.id, &other(Kind::Entity, "book:43"), None).unwrap();
        assert_eq!(p.stations[3].target, "book:43");
        let ids: Vec<i64> = p.stations.iter().map(|s| s.id).collect();
        let p = reorder(&c, p.id, &[ids[3], ids[2], ids[1], ids[0]]).unwrap();
        assert_eq!(p.stations.iter().map(|s| s.id).collect::<Vec<_>>(), vec![ids[3], ids[2], ids[1], ids[0]]);
        assert!(reorder(&c, p.id, &[ids[0], ids[1]]).is_err(), "every station once");
        assert!(reorder(&c, p.id, &[ids[0], ids[0], ids[1], ids[2]]).is_err());
        let p = update_station(&c, ids[0], &StationText { title: "Anfang".into(), comment: "Mein Kommentar".into(), question: "Und du?".into() }).unwrap();
        let s = p.stations.iter().find(|s| s.id == ids[0]).unwrap();
        assert_eq!((s.title.as_str(), s.comment.as_str(), s.question.as_str()), ("Anfang", "Mein Kommentar", "Und du?"));
        assert_eq!(s.range, Some([JOHN_3_16, JOHN_3_16]), "what it points to stays");
        let p = delete_station(&c, ids[2]).unwrap();
        assert_eq!(p.stations.len(), 3);
        assert!(matches!(delete_station(&c, ids[2]), Err(UserError::NotFound)));
        let p = update(&c, p.id, "Neu", "").unwrap();
        assert_eq!((p.title.as_str(), p.intro.as_str()), ("Neu", ""));
        delete(&c, p.id).unwrap();
        assert!(matches!(get(&c, p.id), Err(UserError::NotFound)));
        let orphans: i64 = c.query_row("SELECT count(*) FROM topic_station", [], |r| r.get(0)).unwrap();
        assert_eq!(orphans, 0, "stations go with the path");
    }

    #[test]
    fn every_change_is_one_undo_step() {
        let mut c = open_memory().unwrap();
        let p = create(&c, &path("A", vec![bible(JOHN_3_16, JOHN_3_16, "a"), work("crell", 3)])).unwrap();
        let (s0, s1) = (p.stations[0].id, p.stations[1].id);
        let pid = p.id;
        type Op = Box<dyn Fn(&Connection) -> Result<()>>;
        let ops: Vec<(&str, Op)> = vec![
            ("undo.topicpath.create", Box::new(|c| create(c, &path("B", vec![other(Kind::Dossier, "john-1-1")])).map(drop))),
            ("undo.topicpath.edit", Box::new(move |c| update(c, pid, "A2", "neu").map(drop))),
            ("undo.topicpath.addStation", Box::new(move |c| add_station(c, pid, &other(Kind::Entity, "word:H430"), Some(0)).map(drop))),
            ("undo.topicpath.editStation", Box::new(move |c| update_station(c, s1, &StationText { title: "t".into(), comment: "c".into(), question: "q".into() }).map(drop))),
            ("undo.topicpath.reorder", Box::new(move |c| reorder(c, pid, &[s1, s0]).map(drop))),
            ("undo.topicpath.removeStation", Box::new(move |c| delete_station(c, s0).map(drop))),
            ("undo.topicpath.import", Box::new(|c| from_file(c, &serde_json::to_vec(&serde_json::json!({"format": FILE_FORMAT, "version": 1, "path": {"title": "Import", "stations": [{"kind": "bible", "range": [JOHN_3_16, JOHN_3_16]}]}})).unwrap()).map(drop))),
            ("undo.topicpath.delete", Box::new(move |c| delete(c, pid))),
        ];
        for (key, op) in ops {
            let before = export(&c).unwrap();
            undo::action(&mut c, Act::new(key), |tx| op(tx)).unwrap();
            let after = export(&c).unwrap();
            assert_ne!(before, after, "{key}");
            assert!(undo::undo_step(&mut c, None).unwrap().is_some());
            assert_eq!(export(&c).unwrap(), before, "{key} undone (with stations)");
            assert!(undo::redo_step(&mut c, None).unwrap().is_some());
            assert_eq!(export(&c).unwrap(), after, "{key} redone");
            assert!(undo::undo_step(&mut c, None).unwrap().is_some());
        }
    }

    /// Every string in a JSON value with its key.
    fn strings(v: &serde_json::Value, key: &str, out: &mut Vec<(String, String)>) {
        match v {
            serde_json::Value::String(s) => out.push((key.to_string(), s.clone())),
            serde_json::Value::Array(a) => a.iter().for_each(|x| strings(x, key, out)),
            serde_json::Value::Object(o) => o.iter().for_each(|(k, x)| strings(x, k, out)),
            _ => {}
        }
    }

    #[test]
    fn the_share_file_carries_references_and_own_text_only() {
        let c = open_memory().unwrap();
        let (n, l) = (note(&c), list_id(&c));
        let p = create(
            &c,
            &path("Teilen", vec![bible(JOHN_3_16, JOHN_3_16, "Kommentar"), work("crell-de-uno-deo-patre", 4), other(Kind::Note, &n.to_string()), other(Kind::List, &l.to_string()), other(Kind::Dossier, "john-1-1")]),
        )
        .unwrap();
        let bytes = to_file(&c, p.id, "Socinus Studio test").unwrap();
        let v: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        let mut found = Vec::new();
        strings(&v, "", &mut found);
        let allowed = ["format", "generator", "title", "intro", "origin", "kind", "workSlug", "lang", "target", "comment", "question"];
        for (k, _) in &found {
            assert!(allowed.contains(&k.as_str()), "unexpected string field {k}");
        }
        // no block text, excerpt or quote can be in it: the only work field is the reference
        let work = &v["path"]["stations"][1]["work"];
        assert_eq!(work.as_object().unwrap().keys().cloned().collect::<Vec<_>>(), vec!["blockId", "lang", "workSlug"]);
        assert_eq!(v["path"]["stations"][2]["target"], "", "local note id is not shared");
        assert_eq!(v["path"]["stations"][3]["target"], "", "local list id is not shared");
        assert_eq!(v["path"]["stations"][4]["target"], "john-1-1");
        // the file comes back as an equal path (note and list unresolved)
        let back = from_file(&c, &bytes).unwrap();
        assert_eq!(back.title, "Teilen");
        assert_eq!(back.stations.len(), 5);
        assert_eq!(back.stations[0].comment, "Kommentar");
        assert_eq!(back.stations[2].target, "");
    }

    #[test]
    fn import_refuses_malicious_and_oversized_files() {
        let c = open_memory().unwrap();
        let ok = |stations: serde_json::Value| serde_json::to_vec(&serde_json::json!({"format": FILE_FORMAT, "version": 1, "path": {"title": "T", "stations": stations}})).unwrap();
        let bad: Vec<Vec<u8>> = vec![
            b"".to_vec(),
            b"not json".to_vec(),
            b"[]".to_vec(),
            serde_json::to_vec(&serde_json::json!({"format": "socinus-studio-backup", "version": 1, "path": {"title": "T"}})).unwrap(),
            serde_json::to_vec(&serde_json::json!({"format": FILE_FORMAT, "version": 2, "path": {"title": "T"}})).unwrap(),
            serde_json::to_vec(&serde_json::json!({"format": FILE_FORMAT, "version": 1, "path": {"title": ""}})).unwrap(),
            // a smuggled text field is refused, not ignored
            serde_json::to_vec(&serde_json::json!({"format": FILE_FORMAT, "version": 1, "path": {"title": "T", "text": "Werktext"}})).unwrap(),
            ok(serde_json::json!([{"kind": "work", "work": {"workSlug": "crell", "lang": "de", "blockId": 1, "text": "Werktext"}}])),
            ok(serde_json::json!([{"kind": "bible", "range": [JOHN_3_16, JOHN_3_16], "excerpt": "x"}])),
            ok(serde_json::json!([{"kind": "sql", "target": "DROP TABLE topic_path"}])),
            ok(serde_json::json!([{"kind": "bible", "range": [0, 99_999_999]}])),
            ok(serde_json::json!([{"kind": "entity", "target": "author:\u{0}"}])),
            ok(serde_json::json!([{"kind": "bible", "range": [JOHN_3_16, JOHN_3_16], "comment": "x".repeat(MAX_COMMENT + 1)}])),
            ok(serde_json::Value::Array(vec![serde_json::json!({"kind": "bible", "range": [JOHN_3_16, JOHN_3_16]}); MAX_STATIONS + 1])),
            vec![b' '; MAX_FILE_BYTES as usize + 1],
        ];
        for b in &bad {
            assert!(from_file(&c, b).is_err(), "{}", String::from_utf8_lossy(&b[..b.len().min(120)]));
        }
        assert!(list(&c).unwrap().is_empty(), "nothing imported");
        // a foreign note id is dropped, the station stays
        let p = from_file(&c, &ok(serde_json::json!([{"kind": "note", "target": "1", "title": "Fremde Notiz"}]))).unwrap();
        assert_eq!((p.stations[0].target.as_str(), p.stations[0].title.as_str()), ("", "Fremde Notiz"));
    }

    #[test]
    fn the_number_of_paths_is_bounded() {
        let c = open_memory().unwrap();
        for i in 0..MAX_PATHS {
            c.execute("INSERT INTO topic_path (title, created_at, updated_at) VALUES (?1, 1, 1)", [format!("P{i}")]).unwrap();
        }
        assert!(create(&c, &path("zu viel", vec![])).is_err());
        assert_eq!(list(&c).unwrap().len() as i64, MAX_PATHS);
    }

    #[test]
    fn backup_round_trip_maps_notes_and_lists() {
        use crate::user::backup::{collect, restore, ImportMode};
        let src = open_memory().unwrap();
        // ids in the source that will differ in the destination
        let _ = note(&src);
        let n = note(&src);
        let l = list_id(&src);
        create(&src, &path("Sicherung", vec![bible(JOHN_3_16, JOHN_3_16, "k"), other(Kind::Note, &n.to_string()), other(Kind::List, &l.to_string()), work("crell", 2)])).unwrap();
        let data = collect(&src).unwrap();
        assert_eq!(data.counts().topic_paths, 1);
        let mut dst = open_memory().unwrap();
        create(&dst, &path("Eigen", vec![])).unwrap();
        restore(&mut dst, &data, ImportMode::Merge).unwrap();
        restore(&mut dst, &data, ImportMode::Merge).unwrap();
        let all = export(&dst).unwrap();
        let mut titles: Vec<&str> = all.iter().map(|p| p.title.as_str()).collect();
        titles.sort_unstable();
        assert_eq!(titles, vec!["Eigen", "Sicherung"], "merged once");
        let restored = all.iter().find(|p| p.title == "Sicherung").unwrap();
        let check = |c: &Connection, p: &TopicPath| {
            assert_eq!(p.stations.iter().map(|s| s.kind).collect::<Vec<_>>(), vec![Kind::Bible, Kind::Note, Kind::List, Kind::Work]);
            let doc: String = c.query_row("SELECT title FROM note_document WHERE id = ?1", [p.stations[1].target.parse::<i64>().unwrap()], |r| r.get(0)).unwrap();
            assert_eq!(doc, "Meine Notiz", "the note station points to the restored note");
            let name: String = c.query_row("SELECT name FROM collection WHERE id = ?1", [p.stations[2].target.parse::<i64>().unwrap()], |r| r.get(0)).unwrap();
            assert_eq!(name, "Liste");
            assert_eq!(p.stations[0].comment, "k");
        };
        check(&dst, restored);
        restore(&mut dst, &data, ImportMode::Replace).unwrap();
        let all = export(&dst).unwrap();
        assert_eq!(all.len(), 1);
        check(&dst, &all[0]);
    }

    #[test]
    fn replace_with_an_older_backup_keeps_the_paths_pointing_at_their_notes_and_lists() {
        use crate::user::backup::{collect, restore, ImportMode};
        let mut c = open_memory().unwrap();
        // The backup (as from before topic paths): one note and the list "Liste".
        c.execute(r#"INSERT INTO note_document (title, doc_json, plain_text, created_at, updated_at) VALUES ('Andere', '{"type":"doc","content":[]}', '', 1, 1)"#, []).unwrap();
        let _ = note(&c);
        crate::user::model::create_collection(&c, "Andere Liste", "").unwrap();
        let _ = list_id(&c);
        let mut data = collect(&c).unwrap();
        data.topic_paths = None;
        // Now the local data has other ids, and a path to "Meine Notiz" and "Liste".
        c.execute("DELETE FROM note_document", []).unwrap();
        c.execute("DELETE FROM collection", []).unwrap();
        for _ in 0..3 {
            let _ = list_id(&c);
        }
        let n = note(&c);
        let gone = crate::user::model::create_collection(&c, "Nur hier", "").unwrap().id;
        let l: i64 = c.query_row("SELECT max(id) FROM collection WHERE name = 'Liste'", [], |r| r.get(0)).unwrap();
        create(&c, &path("Bleibt", vec![other(Kind::Note, &n.to_string()), other(Kind::List, &l.to_string()), other(Kind::List, &gone.to_string())])).unwrap();
        restore(&mut c, &data, ImportMode::Replace).unwrap();
        let all = export(&c).unwrap();
        assert_eq!(all.len(), 1, "the backup has no paths: they stay");
        let s = &all[0].stations;
        let doc: String = c.query_row("SELECT title FROM note_document WHERE id = ?1", [s[0].target.parse::<i64>().unwrap()], |r| r.get(0)).unwrap();
        assert_eq!(doc, "Meine Notiz", "the note station follows its note to the restored id");
        let name: String = c.query_row("SELECT name FROM collection WHERE id = ?1", [s[1].target.parse::<i64>().unwrap()], |r| r.get(0)).unwrap();
        assert_eq!(name, "Liste");
        assert_eq!(s[2].target, "", "a list the backup does not have is no longer pointed at");
    }
}
