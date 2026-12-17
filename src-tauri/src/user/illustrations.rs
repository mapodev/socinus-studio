//! Illustration library of the sermon editor (FEATURES L64 "sermon editor depth"): the user's own
//! illustrations, stories and quotes with an optional source line, tags and passages. A sermon item
//! taken from the library keeps the illustration's `uid` (`structured::SermonItem::illustration`),
//! so the library can say in which sermons it was used and, through the preaching log, when and
//! where those were held.
//!
//! Content protection: the body is the user's own text (a quote of a protected work is named in
//! `source` as a reference, its text is never fetched or stored here). Every user-initiated change
//! is one undoable action (`commands::sermon`). Not synced (no entity in `docs/sync/SPEC.md`):
//! the library stays on this device and travels in backups (field `illustrations`).

use rusqlite::{params, params_from_iter, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

use super::{now_ms, Result, UserError};

/// Schema step (appended to `schema::MIGRATIONS`; its number is its position).
pub const MIGRATION: &[&str] = &[
    "CREATE TABLE illustration (
       id         INTEGER PRIMARY KEY,
       uid        TEXT NOT NULL UNIQUE CHECK (length(uid) BETWEEN 8 AND 64),
       kind       TEXT NOT NULL CHECK (kind IN ('illustration', 'story', 'quote')),
       title      TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
       body       TEXT NOT NULL CHECK (length(body) <= 20000),
       source     TEXT NOT NULL DEFAULT '' CHECK (length(source) <= 300),
       created_at INTEGER NOT NULL,
       updated_at INTEGER NOT NULL)",
    "CREATE INDEX illustration_updated_idx ON illustration (updated_at)",
    "CREATE TABLE illustration_tag (
       id              INTEGER PRIMARY KEY,
       illustration_id INTEGER NOT NULL,
       position        INTEGER NOT NULL,
       tag             TEXT NOT NULL COLLATE NOCASE CHECK (length(trim(tag)) BETWEEN 1 AND 40))",
    "CREATE INDEX illustration_tag_owner_idx ON illustration_tag (illustration_id, position)",
    "CREATE INDEX illustration_tag_name_idx ON illustration_tag (tag)",
    "CREATE TABLE illustration_passage (
       id              INTEGER PRIMARY KEY,
       illustration_id INTEGER NOT NULL,
       position        INTEGER NOT NULL,
       canon_from      INTEGER NOT NULL,
       canon_to        INTEGER NOT NULL,
       CHECK (canon_to >= canon_from))",
    "CREATE INDEX illustration_passage_owner_idx ON illustration_passage (illustration_id, position)",
    "CREATE INDEX illustration_passage_range_idx ON illustration_passage (canon_from, canon_to)",
    "CREATE TRIGGER illustration_delete_children AFTER DELETE ON illustration
     BEGIN DELETE FROM illustration_tag WHERE illustration_id = OLD.id; DELETE FROM illustration_passage WHERE illustration_id = OLD.id; END",
];

pub const MAX_ILLUSTRATIONS: i64 = 5_000;
pub const MAX_TITLE: usize = 200;
pub const MAX_BODY: usize = 20_000;
pub const MAX_SOURCE: usize = 300;
pub const MAX_TAG: usize = 40;
pub const MAX_TAGS: usize = 20;
pub const MAX_PASSAGES: usize = 20;
/// Most illustrations one search returns.
pub const MAX_LIST: u32 = 100;
/// Most tags one tag list returns.
pub const MAX_TAG_LIST: u32 = 200;
/// Most sermons one "used in" answer names, and most preaching-log entries per sermon.
pub const MAX_USES: usize = 20;
pub const MAX_HELD: usize = 3;
/// Characters of a search text.
pub const MAX_QUERY: usize = 200;
const FIRST_CANON: i64 = 1_000_000;
const LAST_CANON: i64 = 66_999_999;
const DAY_MS: i64 = 86_400_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Illustration,
    Story,
    Quote,
}

impl Kind {
    fn as_str(self) -> &'static str {
        match self {
            Kind::Illustration => "illustration",
            Kind::Story => "story",
            Kind::Quote => "quote",
        }
    }

    fn parse(s: &str) -> Kind {
        match s {
            "story" => Kind::Story,
            "quote" => Kind::Quote,
            _ => Kind::Illustration,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Illustration {
    pub id: i64,
    pub uid: String,
    pub kind: Kind,
    pub title: String,
    pub body: String,
    pub source: String,
    pub tags: Vec<String>,
    /// Canon ranges, inclusive.
    pub passages: Vec<[i64; 2]>,
    pub created_at: i64,
    pub updated_at: i64,
}

/// A new or edited illustration.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Input {
    pub kind: Kind,
    pub title: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub passages: Vec<[i64; 2]>,
}

/// Search: every given part must match (text in title, body, source or a tag; a tag exactly; a
/// passage overlapping one of `ranges`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Query {
    pub text: String,
    pub tag: Option<String>,
    pub ranges: Vec<[i64; 2]>,
    pub limit: u32,
    pub offset: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub items: Vec<Illustration>,
    pub total: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TagCount {
    pub tag: String,
    pub count: i64,
}

/// A preaching-log entry of a sermon that used the illustration.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Held {
    pub held_at: i64,
    pub place: String,
    pub title: String,
}

/// A sermon that uses the illustration, with when and where it was held (newest first).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Use {
    pub document_id: i64,
    pub title: String,
    pub updated_at: i64,
    pub held: Vec<Held>,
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

/// Trimmed text of at most `max` characters; control characters only where `multiline` allows
/// line breaks and tabs.
fn clean(s: &str, max: usize, what: &str, required: bool, multiline: bool) -> Result<String> {
    let s = s.trim();
    let bad = |c: char| c.is_control() && !(multiline && matches!(c, '\n' | '\t' | '\r'));
    if (required && s.is_empty()) || s.chars().count() > max || s.chars().any(bad) {
        return Err(invalid(what));
    }
    Ok(s.replace("\r\n", "\n"))
}

/// Tags trimmed, without duplicates (case-insensitive), in order.
fn clean_tags(tags: &[String]) -> Result<Vec<String>> {
    if tags.len() > MAX_TAGS {
        return Err(invalid("too many tags"));
    }
    let mut out: Vec<String> = Vec::new();
    for t in tags {
        let t = clean(t, MAX_TAG, "invalid tag", false, false)?;
        if !t.is_empty() && !out.iter().any(|o| o.to_lowercase() == t.to_lowercase()) {
            out.push(t);
        }
    }
    Ok(out)
}

fn check_input(input: &Input) -> Result<(String, String, String, Vec<String>)> {
    let title = clean(&input.title, MAX_TITLE, "invalid title", true, false)?;
    let body = clean(&input.body, MAX_BODY, "invalid text", false, true)?;
    let source = clean(&input.source, MAX_SOURCE, "invalid source", false, false)?;
    let tags = clean_tags(&input.tags)?;
    if input.passages.len() > MAX_PASSAGES {
        return Err(invalid("too many passages"));
    }
    input.passages.iter().try_for_each(check_range)?;
    Ok((title, body, source, tags))
}

fn write_children(c: &Connection, id: i64, tags: &[String], passages: &[[i64; 2]]) -> Result<()> {
    c.execute("DELETE FROM illustration_tag WHERE illustration_id = ?1", [id])?;
    c.execute("DELETE FROM illustration_passage WHERE illustration_id = ?1", [id])?;
    let mut stmt = c.prepare("INSERT INTO illustration_tag (illustration_id, position, tag) VALUES (?1, ?2, ?3)")?;
    for (i, t) in tags.iter().enumerate() {
        stmt.execute(params![id, i as i64, t])?;
    }
    let mut stmt = c.prepare("INSERT INTO illustration_passage (illustration_id, position, canon_from, canon_to) VALUES (?1, ?2, ?3, ?4)")?;
    for (i, [a, b]) in passages.iter().enumerate() {
        stmt.execute(params![id, i as i64, a, b])?;
    }
    Ok(())
}

const COLUMNS: &str = "id, uid, kind, title, body, source, created_at, updated_at";

fn from_row(r: &Row<'_>) -> rusqlite::Result<Illustration> {
    Ok(Illustration {
        id: r.get(0)?,
        uid: r.get(1)?,
        kind: Kind::parse(&r.get::<_, String>(2)?),
        title: r.get(3)?,
        body: r.get(4)?,
        source: r.get(5)?,
        created_at: r.get(6)?,
        updated_at: r.get(7)?,
        tags: Vec::new(),
        passages: Vec::new(),
    })
}

fn fill(c: &Connection, it: &mut Illustration) -> Result<()> {
    let mut stmt = c.prepare_cached("SELECT tag FROM illustration_tag WHERE illustration_id = ?1 ORDER BY position, id")?;
    it.tags = stmt.query_map([it.id], |r| r.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
    let mut stmt = c.prepare_cached("SELECT canon_from, canon_to FROM illustration_passage WHERE illustration_id = ?1 ORDER BY position, id")?;
    it.passages = stmt.query_map([it.id], |r| Ok([r.get(0)?, r.get(1)?]))?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(())
}

pub fn get(c: &Connection, id: i64) -> Result<Illustration> {
    let mut it = c
        .query_row(&format!("SELECT {COLUMNS} FROM illustration WHERE id = ?1"), [id], from_row)
        .optional()?
        .ok_or(UserError::NotFound)?;
    fill(c, &mut it)?;
    Ok(it)
}

pub fn by_uid(c: &Connection, uid: &str) -> Result<Option<Illustration>> {
    let found = c.query_row(&format!("SELECT {COLUMNS} FROM illustration WHERE uid = ?1"), [uid], from_row).optional()?;
    match found {
        Some(mut it) => {
            fill(c, &mut it)?;
            Ok(Some(it))
        }
        None => Ok(None),
    }
}

fn insert(c: &Connection, uid: &str, input: &Input, created_at: i64, updated_at: i64) -> Result<Illustration> {
    let (title, body, source, tags) = check_input(input)?;
    if !super::pack::valid_uid(uid) {
        return Err(invalid("invalid uid"));
    }
    let total: i64 = c.query_row("SELECT count(*) FROM illustration", [], |r| r.get(0))?;
    if total >= MAX_ILLUSTRATIONS {
        return Err(invalid("too many illustrations"));
    }
    c.execute(
        "INSERT INTO illustration (uid, kind, title, body, source, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![uid, input.kind.as_str(), title, body, source, created_at, updated_at],
    )?;
    let id = c.last_insert_rowid();
    write_children(c, id, &tags, &input.passages)?;
    get(c, id)
}

pub fn create(c: &Connection, input: &Input) -> Result<Illustration> {
    let now = now_ms();
    insert(c, &super::pack::new_uid(), input, now, now)
}

pub fn update(c: &Connection, id: i64, input: &Input) -> Result<Illustration> {
    let current = get(c, id)?;
    let (title, body, source, tags) = check_input(input)?;
    if current.kind == input.kind && current.title == title && current.body == body && current.source == source && current.tags == tags && current.passages == input.passages {
        return Ok(current);
    }
    c.execute(
        "UPDATE illustration SET kind = ?2, title = ?3, body = ?4, source = ?5, updated_at = ?6 WHERE id = ?1",
        params![id, input.kind.as_str(), title, body, source, now_ms()],
    )?;
    write_children(c, id, &tags, &input.passages)?;
    get(c, id)
}

pub fn delete(c: &Connection, id: i64) -> Result<()> {
    if c.execute("DELETE FROM illustration WHERE id = ?1", [id])? == 0 {
        return Err(UserError::NotFound);
    }
    Ok(())
}

fn like_pattern(q: &str) -> String {
    let mut out = String::with_capacity(q.len() + 2);
    out.push('%');
    for ch in q.chars() {
        if matches!(ch, '%' | '_' | '\\') {
            out.push('\\');
        }
        out.push(ch);
    }
    out.push('%');
    out
}

/// Illustrations matching `q`, newest change first (`limit` at most [`MAX_LIST`]).
pub fn search(c: &Connection, q: &Query) -> Result<Page> {
    let text = q.text.trim();
    if text.chars().count() > MAX_QUERY {
        return Err(invalid("search text too long"));
    }
    if q.ranges.len() > MAX_PASSAGES {
        return Err(invalid("too many passages"));
    }
    q.ranges.iter().try_for_each(check_range)?;
    let mut conds: Vec<String> = Vec::new();
    let mut args: Vec<rusqlite::types::Value> = Vec::new();
    if !text.is_empty() {
        conds.push(
            "(i.title LIKE ? ESCAPE '\\' OR i.body LIKE ? ESCAPE '\\' OR i.source LIKE ? ESCAPE '\\'
              OR EXISTS (SELECT 1 FROM illustration_tag t WHERE t.illustration_id = i.id AND t.tag LIKE ? ESCAPE '\\'))"
                .into(),
        );
        let p = like_pattern(text);
        args.extend((0..4).map(|_| rusqlite::types::Value::Text(p.clone())));
    }
    if let Some(tag) = q.tag.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
        if tag.chars().count() > MAX_TAG {
            return Err(invalid("invalid tag"));
        }
        conds.push("EXISTS (SELECT 1 FROM illustration_tag t WHERE t.illustration_id = i.id AND t.tag = ?)".into());
        args.push(rusqlite::types::Value::Text(tag.to_string()));
    }
    if !q.ranges.is_empty() {
        let any = q.ranges.iter().map(|_| "(p.canon_from <= ? AND p.canon_to >= ?)").collect::<Vec<_>>().join(" OR ");
        conds.push(format!("EXISTS (SELECT 1 FROM illustration_passage p WHERE p.illustration_id = i.id AND ({any}))"));
        for [a, b] in &q.ranges {
            args.push(rusqlite::types::Value::Integer(*b));
            args.push(rusqlite::types::Value::Integer(*a));
        }
    }
    let filter = if conds.is_empty() { String::new() } else { format!("WHERE {}", conds.join(" AND ")) };
    let limit = q.limit.clamp(1, MAX_LIST);
    let total: i64 = c.query_row(&format!("SELECT count(*) FROM illustration i {filter}"), params_from_iter(args.iter()), |r| r.get(0))?;
    let cols = COLUMNS.split(", ").map(|c| format!("i.{c}")).collect::<Vec<_>>().join(", ");
    let mut stmt = c.prepare(&format!("SELECT {cols} FROM illustration i {filter} ORDER BY i.updated_at DESC, i.id DESC LIMIT {limit} OFFSET {}", q.offset))?;
    let mut items = stmt.query_map(params_from_iter(args.iter()), from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    for it in &mut items {
        fill(c, it)?;
    }
    Ok(Page { items, total })
}

/// Tags in use with their counts, most used first (`limit` at most [`MAX_TAG_LIST`]).
pub fn tags(c: &Connection, limit: u32) -> Result<Vec<TagCount>> {
    let limit = limit.clamp(1, MAX_TAG_LIST);
    let mut stmt = c.prepare(
        "SELECT min(tag), count(DISTINCT illustration_id) AS n FROM illustration_tag GROUP BY tag COLLATE NOCASE ORDER BY n DESC, min(tag) LIMIT ?1",
    )?;
    let rows = stmt.query_map([limit], |r| Ok(TagCount { tag: r.get(0)?, count: r.get(1)? }))?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// The sermon text of a sermon document body (`passage`), if any.
fn sermon_passage(doc: &serde_json::Value) -> Option<[i64; 2]> {
    let p = doc.get("passage")?;
    let a = p.get("canonFrom")?.as_i64()?;
    let b = p.get("canonTo")?.as_i64()?;
    // A whole chapter may end in verse 0.
    Some([a, if b % 1000 == 0 { b + 999 } else { b }])
}

fn uses_uid(doc: &serde_json::Value, uid: &str) -> bool {
    doc.get("items").and_then(|i| i.as_array()).is_some_and(|items| items.iter().any(|i| i.get("illustration").and_then(|u| u.as_str()) == Some(uid)))
}

/// Sermons that use the illustration `uid` (newest change first, at most [`MAX_USES`]), except
/// `exclude`; for each, the preaching-log entries that look like it being held: the same title, or
/// a passage overlapping its sermon text held on or after the day the sermon was made (at most
/// [`MAX_HELD`], newest first).
pub fn uses(c: &Connection, uid: &str, exclude: Option<i64>) -> Result<Vec<Use>> {
    if !super::pack::valid_uid(uid) {
        return Err(invalid("invalid uid"));
    }
    // `instr` narrows to the documents naming the uid (random 128 bit); the JSON check confirms.
    let mut stmt = c.prepare(
        "SELECT id, title, doc_json, updated_at, created_at FROM note_document
          WHERE kind = 'sermon' AND instr(doc_json, ?1) > 0 AND id IS NOT ?2
          ORDER BY updated_at DESC, id DESC LIMIT ?3",
    )?;
    let rows = stmt
        .query_map(params![uid, exclude, (MAX_USES * 2) as i64], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, i64>(3)?, r.get::<_, i64>(4)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut held_stmt = c.prepare_cached(
        "SELECT e.held_at, e.place, e.title FROM preaching_entry e
          WHERE lower(trim(e.title)) = lower(trim(?1))
             OR (?2 IS NOT NULL AND e.held_at >= ?4 AND EXISTS (SELECT 1 FROM preaching_passage p
                   WHERE p.entry_id = e.id AND p.canon_from <= ?3 AND p.canon_to >= ?2))
          ORDER BY e.held_at DESC, e.id DESC LIMIT ?5",
    )?;
    let mut out = Vec::new();
    for (id, title, json, updated_at, created_at) in rows {
        let Ok(doc) = serde_json::from_str::<serde_json::Value>(&json) else { continue };
        if !uses_uid(&doc, uid) {
            continue;
        }
        let passage = sermon_passage(&doc);
        let held = held_stmt
            .query_map(params![title, passage.map(|p| p[0]), passage.map(|p| p[1]), created_at - DAY_MS, MAX_HELD as i64], |r| {
                Ok(Held { held_at: r.get(0)?, place: r.get(1)?, title: r.get(2)? })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        out.push(Use { document_id: id, title, updated_at, held });
        if out.len() >= MAX_USES {
            break;
        }
    }
    Ok(out)
}

/// All illustrations (backup), oldest first.
pub fn export(c: &Connection) -> Result<Vec<Illustration>> {
    let ids: Vec<i64> = {
        let mut stmt = c.prepare("SELECT id FROM illustration ORDER BY created_at, id")?;
        let rows = stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        rows
    };
    ids.into_iter().map(|id| get(c, id)).collect()
}

/// Backup restore of one illustration: one with the same uid is kept as it is. Returns whether it
/// was added: `false` for one that is there already, an invalid one or one past
/// [`MAX_ILLUSTRATIONS`].
pub fn merge(c: &Connection, it: &Illustration) -> Result<bool> {
    let same: bool = c.query_row("SELECT EXISTS (SELECT 1 FROM illustration WHERE uid = ?1)", [&it.uid], |r| r.get(0))?;
    if same {
        return Ok(false);
    }
    let input = Input { kind: it.kind, title: it.title.clone(), body: it.body.clone(), source: it.source.clone(), tags: it.tags.clone(), passages: it.passages.clone() };
    match insert(c, &it.uid, &input, it.created_at, it.updated_at) {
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

    const ROM_8_28: [i64; 2] = [45_008_028, 45_008_028];
    const JOHN_3_16: [i64; 2] = [43_003_016, 43_003_016];

    fn input(title: &str, tags: &[&str], passages: &[[i64; 2]]) -> Input {
        Input {
            kind: Kind::Story,
            title: title.into(),
            body: format!("{title}: eine eigene Geschichte.\nZweite Zeile."),
            source: "Eigene Erfahrung".into(),
            tags: tags.iter().map(|t| t.to_string()).collect(),
            passages: passages.to_vec(),
        }
    }

    #[test]
    fn migration_creates_the_tables_and_an_older_database_keeps_its_data() {
        let c = open_memory().unwrap();
        for t in ["illustration", "illustration_tag", "illustration_passage"] {
            let n: i64 = c.query_row("SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = ?1", [t], |r| r.get(0)).unwrap();
            assert_eq!(n, 1, "{t}");
        }
        let step = crate::user::schema::MIGRATIONS.iter().position(|m| *m == MIGRATION).unwrap();
        assert_eq!(step + 1, 19, "V19");
        // a database at the step before migrates and keeps its rows
        let mut c = rusqlite::Connection::open_in_memory().unwrap();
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
        assert_eq!(create(&c, &input("Weber", &[], &[])).unwrap().title, "Weber");
    }

    #[test]
    fn create_get_update_delete() {
        let c = open_memory().unwrap();
        let it = create(&c, &input("  Der Weber  ", &["Leid", "leid", " Vorsehung "], &[ROM_8_28])).unwrap();
        assert_eq!(it.title, "Der Weber");
        assert_eq!(it.tags, vec!["Leid", "Vorsehung"], "trimmed, duplicates dropped");
        assert_eq!(it.passages, vec![ROM_8_28]);
        assert!(crate::user::pack::valid_uid(&it.uid));
        assert_eq!(get(&c, it.id).unwrap(), it);
        assert_eq!(by_uid(&c, &it.uid).unwrap().unwrap().id, it.id);
        let mut unchanged = input("Der Weber", &["Leid", "Vorsehung"], &[ROM_8_28]);
        unchanged.body = it.body.clone();
        let same = update(&c, it.id, &unchanged).unwrap();
        assert_eq!(same.updated_at, it.updated_at, "no change, no write");
        let mut edit = input("Teppich", &["Hoffnung"], &[JOHN_3_16]);
        edit.kind = Kind::Quote;
        let u = update(&c, it.id, &edit).unwrap();
        assert_eq!((u.title.as_str(), u.kind, u.uid.as_str()), ("Teppich", Kind::Quote, it.uid.as_str()));
        assert_eq!((u.tags.clone(), u.passages.clone()), (vec!["Hoffnung".to_string()], vec![JOHN_3_16]));
        delete(&c, it.id).unwrap();
        assert!(matches!(get(&c, it.id), Err(UserError::NotFound)));
        assert!(matches!(delete(&c, it.id), Err(UserError::NotFound)));
        let orphans: i64 = c.query_row("SELECT (SELECT count(*) FROM illustration_tag) + (SELECT count(*) FROM illustration_passage)", [], |r| r.get(0)).unwrap();
        assert_eq!(orphans, 0, "tags and passages go with the illustration");
    }

    #[test]
    fn invalid_inputs_are_refused() {
        let c = open_memory().unwrap();
        let mut bad = vec![input("", &[], &[]), input("x", &[], &[[45_008_029, 45_008_028]]), input("x", &[], &[[1, 2]])];
        let mut long = input("x", &[], &[]);
        long.body = "b".repeat(MAX_BODY + 1);
        bad.push(long);
        let mut src = input("x", &[], &[]);
        src.source = "s".repeat(MAX_SOURCE + 1);
        bad.push(src);
        bad.push(input(&"t".repeat(MAX_TITLE + 1), &[], &[]));
        bad.push(input("a\u{0}b", &[], &[]));
        bad.push(input("x", &[&"t".repeat(MAX_TAG + 1)], &[]));
        bad.push(input("x", &vec!["t"; MAX_TAGS + 1], &[]));
        bad.push(input("x", &[], &vec![ROM_8_28; MAX_PASSAGES + 1]));
        for b in &bad {
            assert!(create(&c, b).is_err(), "{b:?}");
        }
        assert!(by_uid(&c, "nope").unwrap().is_none());
        assert!(uses(&c, "NOT A UID", None).is_err());
    }

    #[test]
    fn search_by_text_tag_and_passage_is_bounded() {
        let c = open_memory().unwrap();
        let a = create(&c, &input("Der Weber", &["Leid"], &[[45_008_000, 45_008_999]])).unwrap();
        let b = create(&c, &input("Rettungsboot", &["Hoffnung", "Leid"], &[JOHN_3_16])).unwrap();
        let mut q = input("100% Gnade", &["Gnade"], &[]);
        q.kind = Kind::Quote;
        q.source = "Spurgeon".into();
        let g = create(&c, &q).unwrap();
        let titles = |p: Page| p.items.into_iter().map(|i| i.title).collect::<Vec<_>>();
        let all = search(&c, &Query { limit: 500, ..Default::default() }).unwrap();
        assert_eq!(all.total, 3);
        assert_eq!(all.items.len(), 3);
        assert_eq!(titles(search(&c, &Query { text: "weber".into(), limit: 10, ..Default::default() }).unwrap()), vec!["Der Weber"]);
        assert_eq!(titles(search(&c, &Query { text: "spurgeon".into(), limit: 10, ..Default::default() }).unwrap()), vec!["100% Gnade"], "source");
        assert_eq!(titles(search(&c, &Query { text: "hoffn".into(), limit: 10, ..Default::default() }).unwrap()), vec!["Rettungsboot"], "tag text");
        // LIKE wildcards are literal
        assert_eq!(titles(search(&c, &Query { text: "100%".into(), limit: 10, ..Default::default() }).unwrap()), vec!["100% Gnade"]);
        assert_eq!(search(&c, &Query { text: "_".into(), limit: 10, ..Default::default() }).unwrap().total, 0);
        let leid = search(&c, &Query { tag: Some("LEID".into()), limit: 10, ..Default::default() }).unwrap();
        assert_eq!(leid.total, 2);
        // a verse inside the stored chapter
        assert_eq!(titles(search(&c, &Query { ranges: vec![ROM_8_28], limit: 10, ..Default::default() }).unwrap()), vec!["Der Weber"]);
        // parts combine
        assert_eq!(search(&c, &Query { tag: Some("Leid".into()), ranges: vec![JOHN_3_16], limit: 10, ..Default::default() }).unwrap().items[0].id, b.id);
        // paging
        let page = search(&c, &Query { limit: 1, offset: 1, ..Default::default() }).unwrap();
        assert_eq!((page.total, page.items.len()), (3, 1));
        // bounds
        assert!(search(&c, &Query { text: "x".repeat(MAX_QUERY + 1), ..Default::default() }).is_err());
        assert!(search(&c, &Query { ranges: vec![ROM_8_28; MAX_PASSAGES + 1], ..Default::default() }).is_err());
        assert!(search(&c, &Query { ranges: vec![[2, 1]], ..Default::default() }).is_err());
        assert_eq!(search(&c, &Query { limit: 0, ..Default::default() }).unwrap().items.len(), 1, "limit at least 1");
        for _ in 0..(MAX_LIST as usize + 5) {
            create(&c, &input("viele", &[], &[])).unwrap();
        }
        assert_eq!(search(&c, &Query { limit: 10_000, ..Default::default() }).unwrap().items.len(), MAX_LIST as usize);
        let t = tags(&c, 10).unwrap();
        assert_eq!(t[0], TagCount { tag: "Leid".into(), count: 2 });
        assert_eq!(t.len(), 3);
        let _ = (a, g);
    }

    #[test]
    fn uses_name_the_sermons_and_when_they_were_held() {
        let mut c = open_memory().unwrap();
        let it = create(&c, &input("Der Weber", &[], &[])).unwrap();
        let mut sermon = |title: &str, passage: serde_json::Value, uid: &str| {
            let doc = serde_json::json!({
                "type": "sermon", "passage": passage, "version": "LUT1912", "lang": "de",
                "items": [{"id": "a", "kind": "illustration", "level": 1, "text": "Der Weber", "refs": [], "illustration": uid}],
            });
            crate::user::model::create_document(&mut c, "sermon", None, title, &doc, &[]).unwrap().id
        };
        let used = sermon("Advent", serde_json::json!({"canonFrom": 45_008_000, "canonTo": 45_008_000}), &it.uid);
        let other = sermon("Ostern", serde_json::Value::Null, &it.uid);
        let _not = sermon("Pfingsten", serde_json::Value::Null, &crate::user::pack::new_uid());
        use crate::user::preaching::{create as log, EntryInput, Kind as LogKind};
        let entry = |title: &str, held_at: i64, p: [i64; 2]| EntryInput {
            held_at,
            duration_s: 0,
            kind: LogKind::Manual,
            title: title.into(),
            place: "Raków".into(),
            passages: vec![p],
            marks: Vec::new(),
        };
        let future = now_ms() + DAY_MS;
        log(&c, &entry("advent", 1_000, JOHN_3_16)).unwrap(); // same title (case-insensitive), any date
        log(&c, &entry("Gottesdienst", future, ROM_8_28)).unwrap(); // passage inside Röm 8, after the sermon was made
        log(&c, &entry("Alt", 5_000, ROM_8_28)).unwrap(); // passage, but long before the sermon existed
        let u = uses(&c, &it.uid, None).unwrap();
        assert_eq!(u.iter().map(|x| x.document_id).collect::<Vec<_>>().len(), 2);
        let advent = u.iter().find(|x| x.document_id == used).unwrap();
        assert_eq!(advent.held.iter().map(|h| h.title.as_str()).collect::<Vec<_>>(), vec!["Gottesdienst", "advent"]);
        assert_eq!(advent.held[0].place, "Raków");
        assert!(u.iter().find(|x| x.document_id == other).unwrap().held.is_empty());
        let without = uses(&c, &it.uid, Some(used)).unwrap();
        assert_eq!(without.iter().map(|x| x.document_id).collect::<Vec<_>>(), vec![other]);
    }

    #[test]
    fn every_change_is_one_undo_step() {
        let mut c = open_memory().unwrap();
        let it = create(&c, &input("A", &["x"], &[ROM_8_28])).unwrap();
        let snapshot = |c: &Connection| export(c).unwrap();
        type Op = Box<dyn Fn(&Connection) -> Result<()>>;
        let ops: Vec<(&str, Op)> = vec![
            ("undo.illustration.create", Box::new(|c| create(c, &input("B", &["y", "z"], &[JOHN_3_16])).map(drop))),
            ("undo.illustration.edit", Box::new(move |c| update(c, it.id, &input("A2", &["w"], &[])).map(drop))),
            ("undo.illustration.delete", Box::new(move |c| delete(c, it.id))),
        ];
        for (key, op) in ops {
            let before = snapshot(&c);
            undo::action(&mut c, Act::new(key), |tx| op(tx)).unwrap();
            let after = snapshot(&c);
            assert_ne!(before, after, "{key}");
            assert!(undo::undo_step(&mut c, None).unwrap().is_some());
            assert_eq!(snapshot(&c), before, "{key} undone (with tags and passages)");
            assert!(undo::redo_step(&mut c, None).unwrap().is_some());
            assert_eq!(snapshot(&c), after, "{key} redone");
        }
    }

    #[test]
    fn backup_round_trip_merge_and_replace() {
        use crate::user::backup::{collect, restore, ImportMode};
        let src = open_memory().unwrap();
        let a = create(&src, &input("Der Weber", &["Leid"], &[ROM_8_28])).unwrap();
        let data = collect(&src).unwrap();
        assert_eq!(data.counts().illustrations, 1);
        // through the file format (JSON) and back
        let data: crate::user::backup::BackupData = serde_json::from_str(&serde_json::to_string(&data).unwrap()).unwrap();
        let mut dst = open_memory().unwrap();
        create(&dst, &input("Eigen", &[], &[])).unwrap();
        let n = restore(&mut dst, &data, ImportMode::Merge).unwrap();
        assert_eq!(n.illustrations, 1);
        restore(&mut dst, &data, ImportMode::Merge).unwrap();
        let mut all = export(&dst).unwrap().into_iter().map(|i| i.title).collect::<Vec<_>>();
        all.sort();
        assert_eq!(all, vec!["Der Weber", "Eigen"], "merged once");
        let back = by_uid(&dst, &a.uid).unwrap().unwrap();
        assert_eq!((back.body, back.source, back.tags, back.passages, back.created_at), (a.body, a.source, a.tags, a.passages, a.created_at));
        restore(&mut dst, &data, ImportMode::Replace).unwrap();
        assert_eq!(export(&dst).unwrap().len(), 1);
        // an older backup without the field leaves the library alone on Replace
        let mut old = data.clone();
        old.illustrations = None;
        create(&dst, &input("Neu", &[], &[])).unwrap();
        restore(&mut dst, &old, ImportMode::Replace).unwrap();
        assert_eq!(export(&dst).unwrap().len(), 2);
    }
}
