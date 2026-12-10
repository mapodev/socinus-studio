//! Saved searches (V030-PLAN F10, Logos "saved searches"): a name, the query, the search tab it
//! belongs to (`kind`) and the tab's filters (edition, book range, Strong number, work facets) as
//! a small JSON object. Only the user's own input is stored, never text of a work or edition.
//! Every user-initiated change is one undoable action (`commands::searches`).

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::{now_ms, Result, UserError};

/// Schema step (appended to `schema::MIGRATIONS`; its number is its position, the lead renumbers on merge).
/// `kind` is the search tab; the app checks its values, so a new tab needs no table rebuild.
pub const MIGRATION: &[&str] = &["CREATE TABLE saved_search (
       id           INTEGER PRIMARY KEY,
       name         TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
       kind         TEXT NOT NULL CHECK (length(kind) BETWEEN 1 AND 16),
       query        TEXT NOT NULL CHECK (length(query) <= 2000),
       filters_json TEXT NOT NULL DEFAULT '{}' CHECK (length(filters_json) <= 4096),
       created_at   INTEGER NOT NULL,
       updated_at   INTEGER NOT NULL)"];

/// Longest name in characters.
pub const MAX_NAME: usize = 120;
/// Longest query in characters (the column check counts characters as well).
pub const MAX_QUERY: usize = 2000;
/// Largest serialized filters object in bytes.
pub const MAX_FILTERS_BYTES: usize = 4096;
/// Most saved searches kept.
pub const MAX_SAVED: i64 = 500;
/// Search tabs this version saves and runs (a backup of a newer version may bring others; they
/// are kept and shown as not available).
pub const KINDS: &[&str] = &["bible", "works", "strong", "meaning", "grammar"];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedSearch {
    pub id: i64,
    pub name: String,
    /// Search tab: `bible` | `works` | `strong` | `meaning`.
    pub kind: String,
    pub query: String,
    /// Filters of the tab (a JSON object; the UI defines its fields).
    pub filters: Map<String, Value>,
    pub created_at: i64,
    pub updated_at: i64,
}

/// What the Search panel hands over when it saves.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedSearchInput {
    pub name: String,
    pub kind: String,
    pub query: String,
    #[serde(default)]
    pub filters: Map<String, Value>,
}

/// What `create` did: saved a new search, or found the same search saved already.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    pub search: SavedSearch,
    /// The same tab, query and filters were saved already (`search` is that entry, unchanged).
    pub existed: bool,
}

/// What `merge` did with one search of a backup.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Merged {
    Added,
    /// The same search (tab, query, filters) exists already.
    Same,
    /// Invalid, or no room left.
    Skipped,
}

fn check_name(name: &str) -> Result<String> {
    let n = name.trim();
    if n.is_empty() || n.chars().count() > MAX_NAME {
        return Err(UserError::Invalid("invalid search name".into()));
    }
    Ok(n.to_string())
}

/// A tab name: one this version knows (`strict`), or a short lowercase word a newer version may
/// have written (backups keep such searches; the UI shows them as not available).
fn check_kind(kind: &str, strict: bool) -> Result<()> {
    let ok = if strict {
        KINDS.contains(&kind)
    } else {
        !kind.is_empty() && kind.len() <= 16 && kind.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
    };
    if ok {
        Ok(())
    } else {
        Err(UserError::Invalid("invalid search kind".into()))
    }
}

/// Checks an input; returns the trimmed name and the serialized filters.
fn check_input(i: &SavedSearchInput, strict_kind: bool) -> Result<(String, String)> {
    let name = check_name(&i.name)?;
    check_kind(&i.kind, strict_kind)?;
    if i.query.chars().count() > MAX_QUERY {
        return Err(UserError::Invalid("search query too long".into()));
    }
    let filters = serde_json::to_string(&i.filters).map_err(|e| UserError::Invalid(e.to_string()))?;
    if filters.len() > MAX_FILTERS_BYTES {
        return Err(UserError::Invalid("search filters too large".into()));
    }
    Ok((name, filters))
}

fn from_row(r: &Row<'_>) -> rusqlite::Result<SavedSearch> {
    let filters: String = r.get(4)?;
    Ok(SavedSearch {
        id: r.get(0)?,
        name: r.get(1)?,
        kind: r.get(2)?,
        query: r.get(3)?,
        // A row is only written through `check_input`; anything else reads as no filters.
        filters: serde_json::from_str(&filters).unwrap_or_default(),
        created_at: r.get(5)?,
        updated_at: r.get(6)?,
    })
}

const COLUMNS: &str = "id, name, kind, query, filters_json, created_at, updated_at";

/// All saved searches by name (the UI sorts by its locale again).
pub fn list(c: &Connection) -> Result<Vec<SavedSearch>> {
    let mut stmt = c.prepare(&format!("SELECT {COLUMNS} FROM saved_search ORDER BY name COLLATE NOCASE, id"))?;
    let rows = stmt.query_map([], from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub fn get(c: &Connection, id: i64) -> Result<SavedSearch> {
    c.query_row(&format!("SELECT {COLUMNS} FROM saved_search WHERE id = ?1"), [id], from_row)
        .optional()?
        .ok_or(UserError::NotFound)
}

/// The saved search with the same tab, query and filters, if any.
fn same_content(c: &Connection, kind: &str, query: &str, filters: &Map<String, Value>) -> Result<Option<SavedSearch>> {
    let mut stmt = c.prepare(&format!("SELECT {COLUMNS} FROM saved_search WHERE kind = ?1 AND query = ?2 ORDER BY id"))?;
    let rows = stmt.query_map(params![kind, query], from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows.into_iter().find(|s| &s.filters == filters))
}

/// `name`, else `name (2)`, `name (3)` …: names are unique per tab (ASCII case ignored); `except`
/// is the search being renamed.
fn unique_name(c: &Connection, kind: &str, name: &str, except: Option<i64>) -> Result<String> {
    let taken = |n: &str| -> Result<bool> {
        Ok(c.query_row(
            "SELECT EXISTS (SELECT 1 FROM saved_search WHERE kind = ?1 AND name = ?2 COLLATE NOCASE AND id IS NOT ?3)",
            params![kind, n, except],
            |r| r.get(0),
        )?)
    };
    if !taken(name)? {
        return Ok(name.to_string());
    }
    for i in 2..=MAX_SAVED + 1 {
        let suffix = format!(" ({i})");
        let base: String = name.chars().take(MAX_NAME - suffix.len()).collect();
        let candidate = format!("{}{suffix}", base.trim_end());
        if !taken(&candidate)? {
            return Ok(candidate);
        }
    }
    Err(UserError::Invalid("no free search name".into()))
}

fn total(c: &Connection) -> Result<i64> {
    Ok(c.query_row("SELECT count(*) FROM saved_search", [], |r| r.get(0))?)
}

/// Saves a search under a name unique for its tab. The same search (tab, query and filters)
/// saved again is not duplicated: the existing entry is returned with `existed`.
pub fn create(c: &Connection, input: &SavedSearchInput) -> Result<Saved> {
    let (name, filters) = check_input(input, true)?;
    if let Some(search) = same_content(c, &input.kind, &input.query, &input.filters)? {
        return Ok(Saved { search, existed: true });
    }
    if total(c)? >= MAX_SAVED {
        return Err(UserError::Invalid("too many saved searches".into()));
    }
    let name = unique_name(c, &input.kind, &name, None)?;
    let now = now_ms();
    c.execute(
        "INSERT INTO saved_search (name, kind, query, filters_json, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
        params![name, input.kind, input.query, filters, now],
    )?;
    Ok(Saved { search: get(c, c.last_insert_rowid())?, existed: false })
}

/// Renames a search; a name another search of the tab has gets a suffix (" (2)").
pub fn rename(c: &Connection, id: i64, name: &str) -> Result<SavedSearch> {
    let wanted = check_name(name)?;
    let current = get(c, id)?;
    let name = unique_name(c, &current.kind, &wanted, Some(id))?;
    if name == current.name {
        return Ok(current);
    }
    c.execute("UPDATE saved_search SET name = ?2, updated_at = ?3 WHERE id = ?1", params![id, name, now_ms()])?;
    get(c, id)
}

pub fn delete(c: &Connection, id: i64) -> Result<()> {
    if c.execute("DELETE FROM saved_search WHERE id = ?1", [id])? == 0 {
        return Err(UserError::NotFound);
    }
    Ok(())
}

/// Backup restore of one search: the same search (tab, query, filters) is not added again; any
/// other is added with its original times under a name unique for its tab, so a local search of
/// the same name is never overwritten. Tabs of newer versions are kept. Invalid entries, or more
/// than [`MAX_SAVED`], are skipped.
pub fn merge(c: &Connection, s: &SavedSearch) -> Result<Merged> {
    let input = SavedSearchInput { name: s.name.clone(), kind: s.kind.clone(), query: s.query.clone(), filters: s.filters.clone() };
    let Ok((name, filters)) = check_input(&input, false) else {
        return Ok(Merged::Skipped);
    };
    if same_content(c, &s.kind, &s.query, &s.filters)?.is_some() {
        return Ok(Merged::Same);
    }
    if total(c)? >= MAX_SAVED {
        return Ok(Merged::Skipped);
    }
    let name = unique_name(c, &s.kind, &name, None)?;
    c.execute(
        "INSERT INTO saved_search (name, kind, query, filters_json, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![name, s.kind, s.query, filters, s.created_at, s.updated_at],
    )?;
    Ok(Merged::Added)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::user::open_memory;
    use crate::user::undo::{self, Act};
    use serde_json::json;

    fn input(name: &str, kind: &str, query: &str, filters: Value) -> SavedSearchInput {
        SavedSearchInput { name: name.into(), kind: kind.into(), query: query.into(), filters: filters.as_object().cloned().unwrap_or_default() }
    }

    fn save(c: &Connection, name: &str, kind: &str, query: &str, filters: Value) -> SavedSearch {
        create(c, &input(name, kind, query, filters)).unwrap().search
    }

    fn count(c: &Connection) -> i64 {
        total(c).unwrap()
    }

    fn names(c: &Connection) -> Vec<(String, String, String)> {
        list(c).unwrap().into_iter().map(|s| (s.name, s.kind, s.query)).collect()
    }

    #[test]
    fn save_list_rename_delete() {
        let c = open_memory().unwrap();
        let a = save(&c, "  Liebe  ", "bible", "liebe", json!({"version": "LUT1912", "scope": {"testament": "NT"}}));
        assert_eq!(a.name, "Liebe");
        assert_eq!(a.filters["scope"]["testament"], "NT");
        let b = save(&c, "logos", "strong", "", json!({"version": "BSB", "strong": {"testament": "NT", "number": 3056}}));
        save(&c, "Glaube bei Crell", "works", "glaube", json!({"author": "Crell"}));
        assert_eq!(list(&c).unwrap().iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), ["Glaube bei Crell", "Liebe", "logos"]);
        assert_eq!(rename(&c, b.id, "λόγος").unwrap().name, "λόγος");
        delete(&c, a.id).unwrap();
        assert_eq!(count(&c), 2);
        assert!(matches!(delete(&c, a.id), Err(UserError::NotFound)));
        assert!(matches!(rename(&c, a.id, "x"), Err(UserError::NotFound)));
    }

    #[test]
    fn the_same_search_is_not_saved_twice() {
        let c = open_memory().unwrap();
        let a = create(&c, &input("Liebe", "bible", "liebe", json!({"version": "LUT1912", "scope": {}}))).unwrap();
        assert!(!a.existed);
        let again = create(&c, &input("Andere", "bible", "liebe", json!({"scope": {}, "version": "LUT1912"}))).unwrap();
        assert_eq!(again, Saved { search: a.search.clone(), existed: true }, "reported as existing, under its own name");
        save(&c, "Liebe KJV", "bible", "liebe", json!({"version": "KJV", "scope": {}}));
        save(&c, "Liebe Werke", "works", "liebe", json!({}));
        assert_eq!(count(&c), 3);
    }

    #[test]
    fn grammar_searches_are_saved_with_their_builder_state() {
        let c = open_memory().unwrap();
        let g = json!({"grammar": {"testament": "NT", "slots": [{"strongs": [], "morph": {"pos": ["article"]}}, {"strongs": [2316], "lemmaLabel": "θεός", "morph": {}}],
            "links": [{"kind": "followed", "distance": 0, "agree": true}]}, "basis": "na", "range": "builtin:pauline"});
        let a = save(&c, "[art] +0 agree [G2316]", "grammar", "[art] +0 agree [G2316]", g.clone());
        assert_eq!(a.kind, "grammar");
        assert_eq!(a.filters["grammar"]["slots"][1]["strongs"][0], 2316);
        assert!(create(&c, &input("other", "grammar", "[art] +0 agree [G2316]", g)).unwrap().existed);
    }

    #[test]
    fn names_are_unique_per_tab() {
        let c = open_memory().unwrap();
        save(&c, "Liebe", "bible", "liebe", json!({}));
        assert_eq!(save(&c, "Liebe", "bible", "agape", json!({})).name, "Liebe (2)");
        assert_eq!(save(&c, "liebe", "bible", "caritas", json!({})).name, "liebe (3)", "case ignored");
        assert_eq!(save(&c, "Liebe", "works", "liebe", json!({})).name, "Liebe", "other tab");
        let long = "n".repeat(MAX_NAME);
        save(&c, &long, "bible", "a", json!({}));
        let second = save(&c, &long, "bible", "b", json!({}));
        assert_eq!(second.name.chars().count(), MAX_NAME, "suffix fits the limit");
        assert!(second.name.ends_with(" (2)"));

        let agape = list(&c).unwrap().into_iter().find(|s| s.query == "agape").unwrap();
        assert_eq!(rename(&c, agape.id, "Liebe").unwrap().name, "Liebe (2)", "taken name gets a suffix");
        assert_eq!(rename(&c, agape.id, "Liebe (2)").unwrap(), agape, "own name: unchanged");
        assert_eq!(rename(&c, agape.id, "Agape").unwrap().name, "Agape");
    }

    #[test]
    fn input_is_bounded() {
        let c = open_memory().unwrap();
        assert!(create(&c, &input(" ", "bible", "x", json!({}))).is_err(), "empty name");
        assert!(create(&c, &input(&"n".repeat(MAX_NAME + 1), "bible", "x", json!({}))).is_err());
        assert!(create(&c, &input("n", "lexicon", "x", json!({}))).is_err(), "unknown tab");
        assert!(create(&c, &input("n", "bible", &"q".repeat(MAX_QUERY + 1), json!({}))).is_err());
        assert!(create(&c, &input("n", "bible", &"ü".repeat(MAX_QUERY), json!({}))).is_ok(), "limit counts characters");
        assert!(create(&c, &input("n", "works", "x", json!({"author": "a".repeat(MAX_FILTERS_BYTES)}))).is_err());
        for i in 1..MAX_SAVED {
            create(&c, &input("n", "bible", &format!("q{i}"), json!({}))).unwrap();
        }
        assert!(create(&c, &input("n", "bible", "one more", json!({}))).is_err(), "at most MAX_SAVED");
    }

    #[test]
    fn undo_and_redo_of_each_mutation() {
        let mut c = open_memory().unwrap();
        let a = undo::action(&mut c, Act::new("undo.search.save").arg("name", "Liebe"), |tx| create(tx, &input("Liebe", "bible", "liebe", json!({"version": "LUT1912"}))))
            .unwrap()
            .search;
        let snapshot = |c: &Connection| list(c).unwrap();
        type Op = Box<dyn Fn(&Connection) -> Result<()>>;
        let ops: Vec<(&str, Op)> = vec![
            ("undo.search.save", Box::new(|c| create(c, &input("Glaube", "works", "glaube", json!({}))).map(drop))),
            ("undo.search.rename", Box::new(move |c| rename(c, a.id, "Agape").map(drop))),
            ("undo.search.delete", Box::new(move |c| delete(c, a.id))),
        ];
        for (key, op) in ops {
            let before = snapshot(&c);
            undo::action(&mut c, Act::new(key), |tx| op(tx)).unwrap();
            let after = snapshot(&c);
            assert_ne!(before, after, "{key} changed something");
            assert!(undo::undo_step(&mut c, None).unwrap().is_some(), "{key} recorded");
            assert_eq!(snapshot(&c), before, "{key} undone");
            assert!(undo::redo_step(&mut c, None).unwrap().is_some());
            assert_eq!(snapshot(&c), after, "{key} redone");
        }
    }

    #[test]
    fn backup_round_trip_merge_and_replace() {
        use crate::user::backup::{collect, restore, BackupData, ImportMode};
        let src = open_memory().unwrap();
        save(&src, "Liebe", "bible", "liebe", json!({"version": "LUT1912", "scope": {"testament": "NT"}}));
        save(&src, "Glaube", "works", "glaube", json!({"author": "Crell"}));
        let mut data = collect(&src).unwrap();
        assert_eq!(data.counts().searches, 2);
        let json = serde_json::to_string(&data).unwrap();
        let data2: BackupData = serde_json::from_str(&json).unwrap();
        assert_eq!(data2.searches, data.searches);

        // Merge: a local search of the same name but other content is kept, the backup's one is
        // added beside it; the same search is not added twice; bad entries are counted.
        let mut dst = open_memory().unwrap();
        save(&dst, "Liebe", "bible", "agape", json!({}));
        save(&dst, "Eigene", "strong", "G26", json!({}));
        let entries = data.searches.as_mut().unwrap();
        let mut bad = entries[0].clone();
        bad["kind"] = json!("Not A Tab!");
        entries.push(bad);
        entries.push(json!({"name": "unreadable"}));
        let n = restore(&mut dst, &data, ImportMode::Merge).unwrap();
        assert_eq!((n.searches, n.searches_skipped), (2, 2));
        let s = |n: &str, k: &str, q: &str| (n.to_string(), k.to_string(), q.to_string());
        assert_eq!(names(&dst), [s("Eigene", "strong", "G26"), s("Glaube", "works", "glaube"), s("Liebe", "bible", "agape"), s("Liebe (2)", "bible", "liebe")]);
        let glaube = list(&dst).unwrap().into_iter().find(|s| s.name == "Glaube").unwrap();
        let saved: SavedSearch = serde_json::from_value(data.searches.as_ref().unwrap().iter().find(|s| s["name"] == "Glaube").unwrap().clone()).unwrap();
        assert_eq!(glaube.created_at, saved.created_at, "original time kept");
        let again = restore(&mut dst, &data, ImportMode::Merge).unwrap();
        assert_eq!((again.searches, again.searches_skipped), (0, 2), "no duplicates");

        // Replace: the backup's searches only; a backup without the field leaves them alone.
        restore(&mut dst, &data, ImportMode::Replace).unwrap();
        assert_eq!(list(&dst).unwrap().len(), 2);
        let old: BackupData = serde_json::from_str(r#"{"createdAt":1}"#).unwrap();
        restore(&mut dst, &old, ImportMode::Replace).unwrap();
        assert_eq!(list(&dst).unwrap().len(), 2);
    }

    #[test]
    fn searches_with_the_same_name_survive_round_trips() {
        use crate::user::backup::{collect, restore, ImportMode};
        // Two searches of one name (an older version or a hand-made backup could have them).
        let src = open_memory().unwrap();
        for q in ["q1", "q2"] {
            src.execute("INSERT INTO saved_search (name, kind, query, created_at, updated_at) VALUES ('Suche', 'bible', ?1, 1, 1)", [q]).unwrap();
        }
        let data = collect(&src).unwrap();
        let mut dst = open_memory().unwrap();
        assert_eq!(restore(&mut dst, &data, ImportMode::Merge).unwrap().searches, 2);
        let mut got = names(&dst).into_iter().map(|(_, _, q)| q).collect::<Vec<_>>();
        got.sort();
        assert_eq!(got, ["q1", "q2"], "nothing collapsed");
        for _ in 0..3 {
            let before = list(&dst).unwrap();
            assert_eq!(restore(&mut dst, &data, ImportMode::Merge).unwrap().searches, 0);
            assert_eq!(list(&dst).unwrap(), before, "repeated merge changes nothing");
        }
        // And back into the source: nothing new either.
        let back = collect(&dst).unwrap();
        let mut src = src;
        assert_eq!(restore(&mut src, &back, ImportMode::Merge).unwrap().searches, 0);
        assert_eq!(count(&src), 2);
        restore(&mut src, &back, ImportMode::Replace).unwrap();
        assert_eq!(count(&src), 2);
    }

    #[test]
    fn searches_of_newer_tabs_are_kept() {
        use crate::user::backup::{collect, restore, ImportMode};
        let mut c = open_memory().unwrap();
        let future = SavedSearch { id: 0, name: "Zukunft".into(), kind: "maps".into(), query: "rom".into(), filters: Map::new(), created_at: 5, updated_at: 5 };
        assert_eq!(merge(&c, &future).unwrap(), Merged::Added);
        assert_eq!(merge(&c, &future).unwrap(), Merged::Same);
        save(&c, "Liebe", "bible", "liebe", json!({}));
        let data = collect(&c).unwrap();
        assert_eq!(data.counts().searches, 2);
        // Replace with a backup holding neither: the unknown tab's search stays.
        let mut empty = collect(&open_memory().unwrap()).unwrap();
        empty.searches = Some(Vec::new());
        restore(&mut c, &empty, ImportMode::Replace).unwrap();
        assert_eq!(names(&c), [("Zukunft".to_string(), "maps".to_string(), "rom".to_string())]);
        assert!(create(&c, &input("x", "maps", "rom2", json!({}))).is_err(), "this version does not save it");
    }

    #[test]
    fn schema_step_migrates_a_database_with_data() {
        use crate::user::schema::MIGRATIONS;
        let mut c = rusqlite::Connection::open_in_memory().unwrap();
        let at = MIGRATIONS.iter().position(|m| *m == MIGRATION).expect("step registered");
        assert!(at < MIGRATIONS.len());
        let tx = c.transaction().unwrap();
        for step in &MIGRATIONS[..at] {
            for ddl in *step {
                tx.execute_batch(ddl).unwrap();
            }
        }
        tx.execute("INSERT INTO schema_version (version) VALUES (?1)", [at as i64]).unwrap();
        tx.execute("INSERT INTO collection (name, position, created_at, updated_at) VALUES ('Alt', 0, 1, 1)", []).unwrap();
        tx.commit().unwrap();
        crate::user::migrate(&mut c).unwrap();
        let version: i64 = c.query_row("SELECT max(version) FROM schema_version", [], |r| r.get(0)).unwrap();
        assert_eq!(version, MIGRATIONS.len() as i64, "migrated to the last step");
        let kept: i64 = c.query_row("SELECT count(*) FROM collection", [], |r| r.get(0)).unwrap();
        assert_eq!(kept, 1, "data kept");
        save(&c, "Liebe", "bible", "liebe", json!({}));
        assert_eq!(count(&c), 1);
    }
}
