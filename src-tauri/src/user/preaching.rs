//! Preaching log (FEATURES N20) and session log of streams and presentations (A4): one entry per
//! sermon, study, stream or presentation — when, title, optional place, the passages, and for a
//! recorded session the time marks (offset from the start + passage or slide title) from which the
//! UI builds YouTube chapters and show notes.
//!
//! Content protection: only canon IDs, the user's own titles and slide titles are stored, never
//! text of a work or an edition; a work quote shown on stream is logged by its reference
//! ("author, work") as a label. Every user-initiated change is one undoable action
//! (`commands::preaching`). Not synced (no entity in `docs/sync/SPEC.md` yet); travels in backups.

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

use super::{now_ms, Result, UserError};

/// Schema step (appended to `schema::MIGRATIONS`; its number is its position).
pub const MIGRATION: &[&str] = &[
    "CREATE TABLE preaching_entry (
       id         INTEGER PRIMARY KEY,
       held_at    INTEGER NOT NULL,
       duration_s INTEGER NOT NULL DEFAULT 0 CHECK (duration_s BETWEEN 0 AND 172800),
       kind       TEXT NOT NULL CHECK (kind IN ('stream', 'presentation', 'manual')),
       title      TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
       place      TEXT NOT NULL DEFAULT '' CHECK (length(place) <= 200),
       created_at INTEGER NOT NULL,
       updated_at INTEGER NOT NULL)",
    "CREATE INDEX preaching_entry_held_idx ON preaching_entry (held_at)",
    "CREATE TABLE preaching_passage (
       id         INTEGER PRIMARY KEY,
       entry_id   INTEGER NOT NULL,
       position   INTEGER NOT NULL,
       canon_from INTEGER NOT NULL,
       canon_to   INTEGER NOT NULL,
       CHECK (canon_to >= canon_from))",
    "CREATE INDEX preaching_passage_entry_idx ON preaching_passage (entry_id, position)",
    "CREATE INDEX preaching_passage_range_idx ON preaching_passage (canon_from, canon_to)",
    // A mark is a passage (canon range) or a label (slide title, work reference), at an offset.
    "CREATE TABLE preaching_mark (
       id         INTEGER PRIMARY KEY,
       entry_id   INTEGER NOT NULL,
       position   INTEGER NOT NULL,
       offset_s   INTEGER NOT NULL CHECK (offset_s BETWEEN 0 AND 172800),
       canon_from INTEGER,
       canon_to   INTEGER,
       label      TEXT NOT NULL DEFAULT '' CHECK (length(label) <= 200),
       CHECK ((canon_from IS NULL) = (canon_to IS NULL)),
       CHECK (canon_from IS NOT NULL OR length(trim(label)) > 0))",
    "CREATE INDEX preaching_mark_entry_idx ON preaching_mark (entry_id, position)",
    "CREATE TRIGGER preaching_entry_delete_children AFTER DELETE ON preaching_entry
     BEGIN DELETE FROM preaching_passage WHERE entry_id = OLD.id; DELETE FROM preaching_mark WHERE entry_id = OLD.id; END",
];

pub const MAX_ENTRIES: i64 = 10_000;
pub const MAX_PASSAGES: usize = 500;
pub const MAX_MARKS: usize = 2_000;
/// Longest session (48 h).
pub const MAX_DURATION_S: i64 = 172_800;
pub const MAX_TITLE: usize = 200;
pub const MAX_PLACE: usize = 200;
pub const MAX_LABEL: usize = 200;
/// Most entries one list or search call returns.
pub const MAX_LIST: u32 = 200;
/// Most earlier uses one duplicate check returns.
pub const MAX_EARLIER: u32 = 20;
/// Most ranges one duplicate check or search takes.
pub const MAX_QUERY_RANGES: usize = 50;
const FIRST_CANON: i64 = 1_000_000;
const LAST_CANON: i64 = 66_999_999;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Stream,
    Presentation,
    Manual,
}

impl Kind {
    fn as_str(self) -> &'static str {
        match self {
            Kind::Stream => "stream",
            Kind::Presentation => "presentation",
            Kind::Manual => "manual",
        }
    }

    fn parse(s: &str) -> Kind {
        match s {
            "stream" => Kind::Stream,
            "presentation" => Kind::Presentation,
            _ => Kind::Manual,
        }
    }
}

/// A time mark of a session: a passage (`range`) or a label (slide title, work reference).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Mark {
    pub offset_s: i64,
    #[serde(default)]
    pub range: Option<[i64; 2]>,
    #[serde(default)]
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub id: i64,
    pub held_at: i64,
    pub duration_s: i64,
    pub kind: Kind,
    pub title: String,
    pub place: String,
    /// Canon ranges, inclusive, in order of first use.
    pub passages: Vec<[i64; 2]>,
    /// Number of time marks (the marks themselves only through [`get`]).
    pub mark_count: i64,
    /// Time marks; empty in lists.
    #[serde(default)]
    pub marks: Vec<Mark>,
    pub created_at: i64,
    pub updated_at: i64,
}

/// A new entry. Without `passages`, the passages are the verse marks (merged, in order).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryInput {
    pub held_at: i64,
    #[serde(default)]
    pub duration_s: i64,
    pub kind: Kind,
    pub title: String,
    #[serde(default)]
    pub place: String,
    #[serde(default)]
    pub passages: Vec<[i64; 2]>,
    #[serde(default)]
    pub marks: Vec<Mark>,
}

/// An edit: title, place and date; `passages` replaces the passages when given.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryEdit {
    pub title: String,
    #[serde(default)]
    pub place: String,
    pub held_at: i64,
    #[serde(default)]
    pub passages: Option<Vec<[i64; 2]>>,
}

/// An earlier entry that used an overlapping passage (duplicate warning).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EarlierUse {
    pub entry_id: i64,
    pub held_at: i64,
    pub title: String,
    pub place: String,
    pub kind: Kind,
    /// The earlier entry's passage that overlaps.
    pub range: [i64; 2],
    /// The asked range it overlaps.
    pub asked: [i64; 2],
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub entries: Vec<Entry>,
    pub total: i64,
}

fn invalid(msg: &str) -> UserError {
    UserError::Invalid(msg.into())
}

fn check_range(r: &[i64; 2]) -> Result<()> {
    let [a, b] = *r;
    if !(FIRST_CANON..=LAST_CANON).contains(&a) || !(FIRST_CANON..=LAST_CANON).contains(&b) || a > b {
        return Err(invalid("invalid passage"));
    }
    Ok(())
}

fn clean_text(s: &str, max: usize, what: &str, required: bool) -> Result<String> {
    let s = s.trim();
    if (required && s.is_empty()) || s.chars().count() > max || s.chars().any(|c| c.is_control()) {
        return Err(invalid(what));
    }
    Ok(s.to_string())
}

fn check_held(held_at: i64) -> Result<()> {
    // 1900 … 2200
    if !(-2_208_988_800_000..=7_258_118_400_000).contains(&held_at) {
        return Err(invalid("invalid date"));
    }
    Ok(())
}

/// Passages of the verse marks: in order of first use; a range inside an earlier one is skipped,
/// a range right after the previous one extends it.
pub fn passages_of(marks: &[Mark]) -> Vec<[i64; 2]> {
    let mut out: Vec<[i64; 2]> = Vec::new();
    for r in marks.iter().filter_map(|m| m.range) {
        if out.iter().any(|p| p[0] <= r[0] && r[1] <= p[1]) {
            continue;
        }
        match out.last_mut() {
            Some(last) if last[0] <= r[0] && r[0] <= last[1] + 1 => last[1] = last[1].max(r[1]),
            _ => out.push(r),
        }
        if out.len() >= MAX_PASSAGES {
            break;
        }
    }
    out
}

fn check_passages(passages: &[[i64; 2]]) -> Result<()> {
    if passages.len() > MAX_PASSAGES {
        return Err(invalid("too many passages"));
    }
    passages.iter().try_for_each(check_range)
}

fn check_marks(marks: &[Mark], duration_s: i64) -> Result<Vec<Mark>> {
    if marks.len() > MAX_MARKS {
        return Err(invalid("too many marks"));
    }
    let mut out = Vec::with_capacity(marks.len());
    for m in marks {
        if !(0..=MAX_DURATION_S).contains(&m.offset_s) || m.offset_s > duration_s.max(0) + 60 {
            return Err(invalid("invalid mark time"));
        }
        if let Some(r) = &m.range {
            check_range(r)?;
        }
        let label = clean_text(&m.label, MAX_LABEL, "invalid mark label", m.range.is_none())?;
        out.push(Mark { offset_s: m.offset_s, range: m.range, label });
    }
    Ok(out)
}

fn insert_passages(c: &Connection, id: i64, passages: &[[i64; 2]]) -> Result<()> {
    c.execute("DELETE FROM preaching_passage WHERE entry_id = ?1", [id])?;
    let mut stmt = c.prepare("INSERT INTO preaching_passage (entry_id, position, canon_from, canon_to) VALUES (?1, ?2, ?3, ?4)")?;
    for (i, [a, b]) in passages.iter().enumerate() {
        stmt.execute(params![id, i as i64, a, b])?;
    }
    Ok(())
}

const COLUMNS: &str = "id, held_at, duration_s, kind, title, place, created_at, updated_at,
     (SELECT count(*) FROM preaching_mark m WHERE m.entry_id = preaching_entry.id)";

fn from_row(r: &Row<'_>) -> rusqlite::Result<Entry> {
    Ok(Entry {
        id: r.get(0)?,
        held_at: r.get(1)?,
        duration_s: r.get(2)?,
        kind: Kind::parse(&r.get::<_, String>(3)?),
        title: r.get(4)?,
        place: r.get(5)?,
        created_at: r.get(6)?,
        updated_at: r.get(7)?,
        mark_count: r.get(8)?,
        passages: Vec::new(),
        marks: Vec::new(),
    })
}

fn passages(c: &Connection, id: i64) -> Result<Vec<[i64; 2]>> {
    let mut stmt = c.prepare_cached("SELECT canon_from, canon_to FROM preaching_passage WHERE entry_id = ?1 ORDER BY position, id")?;
    let rows = stmt.query_map([id], |r| Ok([r.get(0)?, r.get(1)?]))?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn marks(c: &Connection, id: i64) -> Result<Vec<Mark>> {
    let mut stmt = c.prepare("SELECT offset_s, canon_from, canon_to, label FROM preaching_mark WHERE entry_id = ?1 ORDER BY position, id")?;
    let rows = stmt
        .query_map([id], |r| {
            let from: Option<i64> = r.get(1)?;
            let to: Option<i64> = r.get(2)?;
            Ok(Mark { offset_s: r.get(0)?, range: from.zip(to).map(|(a, b)| [a, b]), label: r.get(3)? })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// One entry with passages and marks.
pub fn get(c: &Connection, id: i64) -> Result<Entry> {
    let mut e = c
        .query_row(&format!("SELECT {COLUMNS} FROM preaching_entry WHERE id = ?1"), [id], from_row)
        .optional()?
        .ok_or(UserError::NotFound)?;
    e.passages = passages(c, id)?;
    e.marks = marks(c, id)?;
    Ok(e)
}

/// Entries, newest first (`limit` at most [`MAX_LIST`]); with `ranges`, only those with a passage
/// overlapping one of them (search by passage).
pub fn list(c: &Connection, ranges: &[[i64; 2]], limit: u32, offset: u32) -> Result<Page> {
    if ranges.len() > MAX_QUERY_RANGES {
        return Err(invalid("too many passages"));
    }
    ranges.iter().try_for_each(check_range)?;
    let limit = limit.clamp(1, MAX_LIST);
    let (filter, args): (String, Vec<i64>) = if ranges.is_empty() {
        (String::new(), Vec::new())
    } else {
        let cond = ranges.iter().map(|_| "(p.canon_from <= ? AND p.canon_to >= ?)").collect::<Vec<_>>().join(" OR ");
        (
            format!("WHERE EXISTS (SELECT 1 FROM preaching_passage p WHERE p.entry_id = preaching_entry.id AND ({cond}))"),
            ranges.iter().flat_map(|[a, b]| [*b, *a]).collect(),
        )
    };
    let total: i64 = c.query_row(&format!("SELECT count(*) FROM preaching_entry {filter}"), rusqlite::params_from_iter(args.iter()), |r| r.get(0))?;
    let mut stmt = c.prepare(&format!("SELECT {COLUMNS} FROM preaching_entry {filter} ORDER BY held_at DESC, id DESC LIMIT {limit} OFFSET {offset}"))?;
    let mut entries = stmt.query_map(rusqlite::params_from_iter(args.iter()), from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    for e in &mut entries {
        e.passages = passages(c, e.id)?;
    }
    Ok(Page { entries, total })
}

fn total(c: &Connection) -> Result<i64> {
    Ok(c.query_row("SELECT count(*) FROM preaching_entry", [], |r| r.get(0))?)
}

pub fn create(c: &Connection, input: &EntryInput) -> Result<Entry> {
    check_held(input.held_at)?;
    if !(0..=MAX_DURATION_S).contains(&input.duration_s) {
        return Err(invalid("invalid duration"));
    }
    let title = clean_text(&input.title, MAX_TITLE, "invalid title", true)?;
    let place = clean_text(&input.place, MAX_PLACE, "invalid place", false)?;
    let marks = check_marks(&input.marks, input.duration_s)?;
    check_passages(&input.passages)?;
    let passages = if input.passages.is_empty() { passages_of(&marks) } else { input.passages.clone() };
    if passages.is_empty() && marks.is_empty() {
        return Err(invalid("the entry names no passage"));
    }
    if total(c)? >= MAX_ENTRIES {
        return Err(invalid("too many preaching log entries"));
    }
    let now = now_ms();
    c.execute(
        "INSERT INTO preaching_entry (held_at, duration_s, kind, title, place, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
        params![input.held_at, input.duration_s, input.kind.as_str(), title, place, now],
    )?;
    let id = c.last_insert_rowid();
    insert_passages(c, id, &passages)?;
    let mut stmt = c.prepare("INSERT INTO preaching_mark (entry_id, position, offset_s, canon_from, canon_to, label) VALUES (?1, ?2, ?3, ?4, ?5, ?6)")?;
    for (i, m) in marks.iter().enumerate() {
        stmt.execute(params![id, i as i64, m.offset_s, m.range.map(|r| r[0]), m.range.map(|r| r[1]), m.label])?;
    }
    get(c, id)
}

pub fn update(c: &Connection, id: i64, edit: &EntryEdit) -> Result<Entry> {
    let current = get(c, id)?;
    check_held(edit.held_at)?;
    let title = clean_text(&edit.title, MAX_TITLE, "invalid title", true)?;
    let place = clean_text(&edit.place, MAX_PLACE, "invalid place", false)?;
    if let Some(p) = &edit.passages {
        check_passages(p)?;
        if p.is_empty() && current.marks.is_empty() {
            return Err(invalid("the entry names no passage"));
        }
    }
    let passages_changed = edit.passages.as_ref().is_some_and(|p| *p != current.passages);
    if title == current.title && place == current.place && edit.held_at == current.held_at && !passages_changed {
        return Ok(current);
    }
    c.execute(
        "UPDATE preaching_entry SET title = ?2, place = ?3, held_at = ?4, updated_at = ?5 WHERE id = ?1",
        params![id, title, place, edit.held_at, now_ms()],
    )?;
    if let (true, Some(p)) = (passages_changed, &edit.passages) {
        insert_passages(c, id, p)?;
    }
    get(c, id)
}

pub fn delete(c: &Connection, id: i64) -> Result<()> {
    if c.execute("DELETE FROM preaching_entry WHERE id = ?1", [id])? == 0 {
        return Err(UserError::NotFound);
    }
    Ok(())
}

/// Earlier entries whose passages overlap one of `ranges`, newest first (`limit` at most
/// [`MAX_EARLIER`]); `exclude` is the entry being edited.
pub fn earlier(c: &Connection, ranges: &[[i64; 2]], exclude: Option<i64>, limit: u32) -> Result<Vec<EarlierUse>> {
    if ranges.len() > MAX_QUERY_RANGES {
        return Err(invalid("too many passages"));
    }
    ranges.iter().try_for_each(check_range)?;
    let limit = limit.clamp(1, MAX_EARLIER) as usize;
    let mut stmt = c.prepare_cached(
        "SELECT e.id, e.held_at, e.title, e.place, e.kind, p.canon_from, p.canon_to
           FROM preaching_passage p JOIN preaching_entry e ON e.id = p.entry_id
          WHERE p.canon_from <= ?1 AND p.canon_to >= ?2 AND e.id IS NOT ?3
          ORDER BY e.held_at DESC, e.id DESC, p.position LIMIT ?4",
    )?;
    let mut out: Vec<EarlierUse> = Vec::new();
    for asked in ranges {
        let rows = stmt
            .query_map(params![asked[1], asked[0], exclude, limit as i64], |r| {
                Ok(EarlierUse {
                    entry_id: r.get(0)?,
                    held_at: r.get(1)?,
                    title: r.get(2)?,
                    place: r.get(3)?,
                    kind: Kind::parse(&r.get::<_, String>(4)?),
                    range: [r.get(5)?, r.get(6)?],
                    asked: *asked,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for u in rows {
            // one line per earlier entry
            if !out.iter().any(|o| o.entry_id == u.entry_id) {
                out.push(u);
            }
        }
    }
    out.sort_by(|a, b| b.held_at.cmp(&a.held_at).then(b.entry_id.cmp(&a.entry_id)));
    out.truncate(limit);
    Ok(out)
}

/// A new verse list `name` with the passages of entry `id`, in order (call inside one undo action).
pub fn verse_list(c: &Connection, id: i64, name: &str) -> Result<super::model::Collection> {
    let e = get(c, id)?;
    if e.passages.is_empty() {
        return Err(invalid("the entry names no passage"));
    }
    let anchors: Vec<super::Anchor> =
        e.passages.iter().map(|[a, b]| super::Anchor::Bible { version: None, canon_from: *a, canon_to: *b, word_from: None, word_to: None }).collect();
    super::model::create_collection_with_items(c, name, "", &anchors)
}

/// All entries with marks (backup).
pub fn export(c: &Connection) -> Result<Vec<Entry>> {
    let ids: Vec<i64> = {
        let mut stmt = c.prepare("SELECT id FROM preaching_entry ORDER BY held_at, id")?;
        let rows = stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        rows
    };
    ids.into_iter().map(|id| get(c, id)).collect()
}

/// Backup restore of one entry: the same date, kind and title are not added again. Returns whether
/// it was added: `false` for one that is there already, an invalid one or one past [`MAX_ENTRIES`].
pub fn merge(c: &Connection, e: &Entry) -> Result<bool> {
    let same: bool = c.query_row(
        "SELECT EXISTS (SELECT 1 FROM preaching_entry WHERE held_at = ?1 AND kind = ?2 AND title = ?3)",
        params![e.held_at, e.kind.as_str(), e.title.trim()],
        |r| r.get(0),
    )?;
    if same {
        return Ok(false);
    }
    let input = EntryInput {
        held_at: e.held_at,
        duration_s: e.duration_s,
        kind: e.kind,
        title: e.title.clone(),
        place: e.place.clone(),
        passages: e.passages.clone(),
        marks: e.marks.clone(),
    };
    match create(c, &input) {
        Ok(_) => Ok(true),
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

    fn verse(offset_s: i64, from: i64, to: i64) -> Mark {
        Mark { offset_s, range: Some([from, to]), label: String::new() }
    }

    fn slide(offset_s: i64, label: &str) -> Mark {
        Mark { offset_s, range: None, label: label.into() }
    }

    fn session(title: &str, held_at: i64, marks: Vec<Mark>) -> EntryInput {
        EntryInput { held_at, duration_s: 3600, kind: Kind::Stream, title: title.into(), place: String::new(), passages: Vec::new(), marks }
    }

    fn manual(title: &str, held_at: i64, passages: &[[i64; 2]]) -> EntryInput {
        EntryInput { held_at, duration_s: 0, kind: Kind::Manual, title: title.into(), place: "Kraków".into(), passages: passages.to_vec(), marks: Vec::new() }
    }

    #[test]
    fn migration_creates_the_tables_at_the_current_version() {
        let c = open_memory().unwrap();
        assert_eq!(crate::user::schema_version(&c).unwrap(), crate::user::schema::current_version());
        for t in ["preaching_entry", "preaching_passage", "preaching_mark"] {
            let n: i64 = c.query_row("SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = ?1", [t], |r| r.get(0)).unwrap();
            assert_eq!(n, 1, "{t}");
        }
        // the step is registered, so an older database migrates to it
        assert!(crate::user::schema::MIGRATIONS.contains(&MIGRATION));
    }

    #[test]
    fn an_older_database_migrates_and_keeps_its_data() {
        let mut c = rusqlite::Connection::open_in_memory().unwrap();
        let steps = crate::user::schema::MIGRATIONS.iter().position(|m| *m == MIGRATION).unwrap();
        let tx = c.transaction().unwrap();
        for step in &crate::user::schema::MIGRATIONS[..steps] {
            for ddl in *step {
                tx.execute_batch(ddl).unwrap();
            }
        }
        tx.execute("INSERT INTO schema_version (version) VALUES (?1)", [steps as i64]).unwrap();
        tx.execute("INSERT INTO tag (name, created_at) VALUES ('kept', 1)", []).unwrap();
        tx.commit().unwrap();
        crate::user::migrate(&mut c).unwrap();
        assert_eq!(crate::user::schema_version(&c).unwrap(), crate::user::schema::current_version());
        let kept: i64 = c.query_row("SELECT count(*) FROM tag WHERE name = 'kept'", [], |r| r.get(0)).unwrap();
        assert_eq!(kept, 1);
        crate::user::undo::install(&c).unwrap();
        let e = create(&c, &manual("Röm 8", 1, &[[45_008_000, 45_008_999]])).unwrap();
        assert_eq!(e.passages.len(), 1);
    }

    #[test]
    fn a_session_keeps_marks_and_derives_passages() {
        let c = open_memory().unwrap();
        let marks = vec![
            verse(0, JOHN_3_16, JOHN_3_16),
            verse(30, JOHN_3_16 + 1, JOHN_3_16 + 1), // extends John 3:16
            slide(60, "Liebe Gottes"),
            verse(90, JOHN_3_16, JOHN_3_16),         // repeat: no new passage
            verse(120, 45_008_028, 45_008_028),
        ];
        let e = create(&c, &session(" Stream 16.12.2026 ", 1_000, marks.clone())).unwrap();
        assert_eq!(e.title, "Stream 16.12.2026");
        assert_eq!(e.passages, vec![[JOHN_3_16, JOHN_3_16 + 1], [45_008_028, 45_008_028]]);
        assert_eq!(e.marks, marks);
        assert_eq!(e.mark_count, 5);
        assert_eq!(e.kind, Kind::Stream);
    }

    #[test]
    fn passages_of_merges_and_skips() {
        assert_eq!(passages_of(&[]), Vec::<[i64; 2]>::new());
        let p = passages_of(&[verse(0, 10_001_001, 10_001_003), verse(1, 10_001_002, 10_001_002), verse(2, 10_001_004, 10_001_005), slide(3, "x"), verse(4, 20_001_001, 20_001_001)]);
        assert_eq!(p, vec![[10_001_001, 10_001_005], [20_001_001, 20_001_001]]);
    }

    #[test]
    fn protected_text_cannot_be_stored_as_a_long_label() {
        let c = open_memory().unwrap();
        let long = "x".repeat(MAX_LABEL + 1);
        assert!(create(&c, &session("S", 1, vec![slide(0, &long)])).is_err());
        assert!(create(&c, &session("S", 1, vec![slide(0, "a\u{0}b")])).is_err());
    }

    #[test]
    fn invalid_inputs_are_refused() {
        let c = open_memory().unwrap();
        for bad in [
            session("", 1, vec![verse(0, JOHN_3_16, JOHN_3_16)]),
            session("S", 1, vec![]),
            session("S", 1, vec![verse(-1, JOHN_3_16, JOHN_3_16)]),
            session("S", 1, vec![verse(5000, JOHN_3_16, JOHN_3_16)]), // after the end
            session("S", 1, vec![verse(0, JOHN_3_16 + 1, JOHN_3_16)]),
            session("S", 1, vec![verse(0, 1, 2)]),
            session("S", 1, vec![slide(0, "  ")]),
            manual("S", 1, &[[45_000_000, 67_000_000]]),
            manual("S", i64::MAX, &[[45_008_000, 45_008_999]]),
        ] {
            assert!(create(&c, &bad).is_err(), "{bad:?}");
        }
        assert!(create(&c, &session("S", 1, vec![slide(0, "s"); MAX_MARKS + 1])).is_err());
        assert!(create(&c, &manual("S", 1, &vec![[45_008_000, 45_008_999]; MAX_PASSAGES + 1])).is_err());
        let mut long_place = manual("S", 1, &[[45_008_000, 45_008_999]]);
        long_place.place = "p".repeat(MAX_PLACE + 1);
        assert!(create(&c, &long_place).is_err());
    }

    #[test]
    fn list_is_newest_first_bounded_and_searchable_by_passage() {
        let c = open_memory().unwrap();
        create(&c, &manual("Römer 8", 100, &[[45_008_000, 45_008_999]])).unwrap();
        create(&c, &manual("Johannes", 300, &[[JOHN_3_16, JOHN_3_16 + 5]])).unwrap();
        create(&c, &session("Stream", 200, vec![verse(0, 45_008_028, 45_008_028)])).unwrap();
        let all = list(&c, &[], 500, 0).unwrap();
        assert_eq!(all.total, 3);
        assert_eq!(all.entries.iter().map(|e| e.title.as_str()).collect::<Vec<_>>(), vec!["Johannes", "Stream", "Römer 8"]);
        assert!(all.entries.iter().all(|e| e.marks.is_empty()), "lists carry no marks");
        let page = list(&c, &[], 1, 1).unwrap();
        assert_eq!((page.total, page.entries[0].title.as_str()), (3, "Stream"));
        // "Röm 8" finds the whole chapter and the stream that showed 8:28
        let rom8 = list(&c, &[[45_008_000, 45_008_999]], 50, 0).unwrap();
        assert_eq!(rom8.entries.iter().map(|e| e.title.as_str()).collect::<Vec<_>>(), vec!["Stream", "Römer 8"]);
        assert_eq!(rom8.total, 2);
        // a verse inside a stored chapter range
        assert_eq!(list(&c, &[[45_008_001, 45_008_001]], 50, 0).unwrap().total, 1);
        assert_eq!(list(&c, &[[1_001_001, 1_001_001]], 50, 0).unwrap().total, 0);
        assert!(list(&c, &vec![[45_008_000, 45_008_999]; MAX_QUERY_RANGES + 1], 50, 0).is_err());
        assert!(list(&c, &[[2, 1]], 50, 0).is_err());
    }

    #[test]
    fn earlier_uses_are_found_once_per_entry_newest_first() {
        let c = open_memory().unwrap();
        let a = create(&c, &manual("Erste", 100, &[[45_008_000, 45_008_999], [45_008_028, 45_008_030]])).unwrap();
        let b = create(&c, &manual("Zweite", 200, &[[45_008_031, 45_008_039]])).unwrap();
        create(&c, &manual("Andere", 300, &[[JOHN_3_16, JOHN_3_16]])).unwrap();
        let hits = earlier(&c, &[[45_008_028, 45_008_039]], None, 10).unwrap();
        assert_eq!(hits.iter().map(|h| h.entry_id).collect::<Vec<_>>(), vec![b.id, a.id]);
        assert_eq!(hits[1].range, [45_008_000, 45_008_999]);
        assert_eq!(hits[1].place, "Kraków");
        assert_eq!(hits[0].asked, [45_008_028, 45_008_039]);
        // the entry being edited is not its own earlier use
        assert_eq!(earlier(&c, &[[45_008_031, 45_008_031]], Some(b.id), 10).unwrap().len(), 1);
        assert_eq!(earlier(&c, &[[45_008_028, 45_008_039]], None, 1).unwrap().len(), 1);
        assert!(earlier(&c, &[[1_001_001, 1_001_001]], None, 10).unwrap().is_empty());
    }

    #[test]
    fn update_and_delete() {
        let c = open_memory().unwrap();
        let e = create(&c, &session("Stream", 1_000, vec![verse(0, JOHN_3_16, JOHN_3_16), slide(20, "Titel")])).unwrap();
        let same = update(&c, e.id, &EntryEdit { title: "Stream".into(), place: String::new(), held_at: 1_000, passages: None }).unwrap();
        assert_eq!(same.updated_at, e.updated_at, "no change, no write");
        let u = update(&c, e.id, &EntryEdit { title: "Weihnachten".into(), place: "Raków".into(), held_at: 2_000, passages: Some(vec![[45_008_000, 45_008_999]]) }).unwrap();
        assert_eq!((u.title.as_str(), u.place.as_str(), u.held_at), ("Weihnachten", "Raków", 2_000));
        assert_eq!(u.passages, vec![[45_008_000, 45_008_999]]);
        assert_eq!(u.marks.len(), 2, "marks stay");
        delete(&c, e.id).unwrap();
        assert!(matches!(get(&c, e.id), Err(UserError::NotFound)));
        assert!(matches!(delete(&c, e.id), Err(UserError::NotFound)));
        let orphans: i64 = c.query_row("SELECT (SELECT count(*) FROM preaching_passage) + (SELECT count(*) FROM preaching_mark)", [], |r| r.get(0)).unwrap();
        assert_eq!(orphans, 0, "children are deleted with the entry");
    }

    #[test]
    fn every_change_is_one_undo_step() {
        let mut c = open_memory().unwrap();
        let e = create(&c, &session("A", 1, vec![verse(0, JOHN_3_16, JOHN_3_16), slide(30, "Folie")])).unwrap();
        let snapshot = |c: &Connection| -> Vec<Entry> { export(c).unwrap() };
        type Op = Box<dyn Fn(&Connection) -> Result<()>>;
        let ops: Vec<(&str, Op)> = vec![
            ("undo.preaching.save", Box::new(|c| create(c, &session("B", 2, vec![verse(0, 45_008_028, 45_008_028), slide(10, "x")])).map(drop))),
            ("undo.preaching.edit", Box::new(move |c| update(c, e.id, &EntryEdit { title: "A2".into(), place: "P".into(), held_at: 5, passages: Some(vec![[1_001_001, 1_001_002]]) }).map(drop))),
            ("undo.preaching.delete", Box::new(move |c| delete(c, e.id))),
        ];
        for (key, op) in ops {
            let before = snapshot(&c);
            undo::action(&mut c, Act::new(key), |tx| op(tx)).unwrap();
            let after = snapshot(&c);
            assert_ne!(before, after, "{key}");
            assert!(undo::undo_step(&mut c, None).unwrap().is_some());
            assert_eq!(snapshot(&c), before, "{key} undone (with passages and marks)");
            assert!(undo::redo_step(&mut c, None).unwrap().is_some());
            assert_eq!(snapshot(&c), after, "{key} redone");
        }
    }

    #[test]
    fn a_verse_list_from_a_session_is_one_undo_step() {
        let mut c = open_memory().unwrap();
        let e = create(&c, &session("Stream", 1, vec![verse(0, JOHN_3_16, JOHN_3_16), verse(20, 45_008_028, 45_008_030), slide(40, "Folie")])).unwrap();
        let lists_before = crate::user::model::list_collections(&c).unwrap().len();
        let list = undo::action(&mut c, Act::new("undo.list.create"), |tx| verse_list(tx, e.id, "Stream 16.12.2026")).unwrap();
        assert_eq!(list.name, "Stream 16.12.2026");
        let items = crate::user::model::list_items(&c, list.id).unwrap();
        let ranges: Vec<(i64, i64)> = items
            .iter()
            .map(|i| match &i.anchor {
                crate::user::Anchor::Bible { canon_from, canon_to, version, .. } => {
                    assert!(version.is_none());
                    (*canon_from, *canon_to)
                }
                other => panic!("{other:?}"),
            })
            .collect();
        assert_eq!(ranges, vec![(JOHN_3_16, JOHN_3_16), (45_008_028, 45_008_030)]);
        assert!(undo::undo_step(&mut c, None).unwrap().is_some());
        assert_eq!(crate::user::model::list_collections(&c).unwrap().len(), lists_before, "list and items undone together");
        let empty = create(&c, &session("Leer", 2, vec![slide(0, "Nur Folien")])).unwrap();
        assert!(verse_list(&c, empty.id, "x").is_err());
        assert!(matches!(verse_list(&c, 999_999, "x"), Err(UserError::NotFound)));
    }

    #[test]
    fn backup_merge_and_replace() {
        use crate::user::backup::{collect, restore, ImportMode};
        let src = open_memory().unwrap();
        create(&src, &session("Stream", 1_000, vec![verse(0, JOHN_3_16, JOHN_3_16), slide(30, "Folie")])).unwrap();
        let data = collect(&src).unwrap();
        assert_eq!(data.counts().preaching, 1);
        let mut dst = open_memory().unwrap();
        create(&dst, &manual("Eigen", 5, &[[45_008_000, 45_008_999]])).unwrap();
        restore(&mut dst, &data, ImportMode::Merge).unwrap();
        restore(&mut dst, &data, ImportMode::Merge).unwrap();
        let titles: Vec<String> = export(&dst).unwrap().into_iter().map(|e| e.title).collect();
        assert_eq!(titles, vec!["Eigen", "Stream"]);
        let restored = export(&dst).unwrap().into_iter().find(|e| e.title == "Stream").unwrap();
        assert_eq!(restored.marks.len(), 2);
        restore(&mut dst, &data, ImportMode::Replace).unwrap();
        assert_eq!(export(&dst).unwrap().len(), 1);
    }
}
