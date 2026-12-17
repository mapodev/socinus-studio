//! Named search ranges (V040-ACCORDANCE #4, Accordance "Range"): a name, the user's own text
//! ("Röm; 1 Kor 1–4; Gal") and the canon ID spans the UI parsed from it. Used as a scope of the
//! Bible search and the grammar search. Only the user's input and canon IDs are stored, never text.
//! Every user-initiated change is one undoable action (`commands::searches`). Not synced (no entity
//! in the sync wire format yet); travels in backups.

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

use super::{now_ms, Result, UserError};

/// Schema step (appended to `schema::MIGRATIONS`; its number is its position, the lead renumbers on merge).
pub const MIGRATION: &[&str] = &["CREATE TABLE search_range (
       id         INTEGER PRIMARY KEY,
       name       TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
       spec       TEXT NOT NULL CHECK (length(spec) BETWEEN 1 AND 1000),
       spans_json TEXT NOT NULL CHECK (length(spans_json) <= 12000),
       created_at INTEGER NOT NULL,
       updated_at INTEGER NOT NULL)"];

pub const MAX_NAME: usize = 80;
pub const MAX_SPEC: usize = 1000;
/// Most spans of one range (same cap as `commands::search::MAX_RANGE_SPANS`).
pub const MAX_SPANS: usize = 300;
pub const MAX_RANGES: i64 = 200;
const FIRST_CANON: i64 = 1_000_000;
const LAST_CANON: i64 = 66_999_999;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchRange {
    pub id: i64,
    pub name: String,
    /// The user's text, shown again when editing.
    pub spec: String,
    /// Canon ID spans, inclusive, sorted.
    pub spans: Vec<[i64; 2]>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchRangeInput {
    pub name: String,
    pub spec: String,
    pub spans: Vec<[i64; 2]>,
}

fn invalid(msg: &str) -> UserError {
    UserError::Invalid(msg.into())
}

/// Checks an input; returns trimmed name and spec and the sorted, merged spans as JSON.
fn check(i: &SearchRangeInput) -> Result<(String, String, String)> {
    let name = i.name.trim();
    if name.is_empty() || name.chars().count() > MAX_NAME {
        return Err(invalid("invalid range name"));
    }
    let spec = i.spec.trim();
    if spec.is_empty() || spec.chars().count() > MAX_SPEC {
        return Err(invalid("invalid range text"));
    }
    if i.spans.is_empty() || i.spans.len() > MAX_SPANS {
        return Err(invalid("[range:empty] the range names no passage"));
    }
    let mut spans = i.spans.clone();
    for [a, b] in &spans {
        if !(FIRST_CANON..=LAST_CANON).contains(a) || !(FIRST_CANON..=LAST_CANON).contains(b) || a > b {
            return Err(invalid("invalid range span"));
        }
    }
    spans.sort_unstable();
    let mut merged: Vec<[i64; 2]> = Vec::with_capacity(spans.len());
    for [a, b] in spans {
        match merged.last_mut() {
            Some(last) if a <= last[1] + 1 => last[1] = last[1].max(b),
            _ => merged.push([a, b]),
        }
    }
    let json = serde_json::to_string(&merged).map_err(|e| invalid(&e.to_string()))?;
    Ok((name.to_string(), spec.to_string(), json))
}

fn from_row(r: &Row<'_>) -> rusqlite::Result<SearchRange> {
    let spans: String = r.get(3)?;
    Ok(SearchRange {
        id: r.get(0)?,
        name: r.get(1)?,
        spec: r.get(2)?,
        spans: serde_json::from_str(&spans).unwrap_or_default(),
        created_at: r.get(4)?,
        updated_at: r.get(5)?,
    })
}

const COLUMNS: &str = "id, name, spec, spans_json, created_at, updated_at";

pub fn list(c: &Connection) -> Result<Vec<SearchRange>> {
    let mut stmt = c.prepare(&format!("SELECT {COLUMNS} FROM search_range ORDER BY name COLLATE NOCASE, id"))?;
    let rows = stmt.query_map([], from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub fn get(c: &Connection, id: i64) -> Result<SearchRange> {
    c.query_row(&format!("SELECT {COLUMNS} FROM search_range WHERE id = ?1"), [id], from_row).optional()?.ok_or(UserError::NotFound)
}

/// `name`, else `name (2)` …: names are unique (ASCII case ignored); `except` is the range being edited.
fn unique_name(c: &Connection, name: &str, except: Option<i64>) -> Result<String> {
    let taken = |n: &str| -> Result<bool> {
        Ok(c.query_row("SELECT EXISTS (SELECT 1 FROM search_range WHERE name = ?1 COLLATE NOCASE AND id IS NOT ?2)", params![n, except], |r| r.get(0))?)
    };
    if !taken(name)? {
        return Ok(name.to_string());
    }
    for i in 2..=MAX_RANGES + 1 {
        let suffix = format!(" ({i})");
        let base: String = name.chars().take(MAX_NAME - suffix.len()).collect();
        let candidate = format!("{}{suffix}", base.trim_end());
        if !taken(&candidate)? {
            return Ok(candidate);
        }
    }
    Err(invalid("no free range name"))
}

fn total(c: &Connection) -> Result<i64> {
    Ok(c.query_row("SELECT count(*) FROM search_range", [], |r| r.get(0))?)
}

pub fn create(c: &Connection, input: &SearchRangeInput) -> Result<SearchRange> {
    let (name, spec, spans) = check(input)?;
    if total(c)? >= MAX_RANGES {
        return Err(invalid("too many search ranges"));
    }
    let name = unique_name(c, &name, None)?;
    let now = now_ms();
    c.execute(
        "INSERT INTO search_range (name, spec, spans_json, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)",
        params![name, spec, spans, now],
    )?;
    get(c, c.last_insert_rowid())
}

/// Changes name, text and spans of a range.
pub fn update(c: &Connection, id: i64, input: &SearchRangeInput) -> Result<SearchRange> {
    let (name, spec, spans) = check(input)?;
    let current = get(c, id)?;
    let name = unique_name(c, &name, Some(id))?;
    let spans_now = serde_json::to_string(&current.spans).unwrap_or_default();
    if name == current.name && spec == current.spec && spans == spans_now {
        return Ok(current);
    }
    c.execute(
        "UPDATE search_range SET name = ?2, spec = ?3, spans_json = ?4, updated_at = ?5 WHERE id = ?1",
        params![id, name, spec, spans, now_ms()],
    )?;
    get(c, id)
}

pub fn delete(c: &Connection, id: i64) -> Result<()> {
    if c.execute("DELETE FROM search_range WHERE id = ?1", [id])? == 0 {
        return Err(UserError::NotFound);
    }
    Ok(())
}

/// Backup restore of one range: the same text and spans (under any name) are not added again
/// (`Same`); any other is added under a unique name (`Added`). Invalid entries, or more than
/// [`MAX_RANGES`], are skipped (`Skipped`).
pub fn merge(c: &Connection, r: &SearchRange) -> Result<super::searches::Merged> {
    use super::searches::Merged;
    let input = SearchRangeInput { name: r.name.clone(), spec: r.spec.clone(), spans: r.spans.clone() };
    let Ok((name, spec, spans)) = check(&input) else { return Ok(Merged::Skipped) };
    let same: bool = c.query_row(
        "SELECT EXISTS (SELECT 1 FROM search_range WHERE spec = ?1 AND spans_json = ?2)",
        params![spec, spans],
        |row| row.get(0),
    )?;
    if same {
        return Ok(Merged::Same);
    }
    if total(c)? >= MAX_RANGES {
        return Ok(Merged::Skipped);
    }
    let name = unique_name(c, &name, None)?;
    c.execute(
        "INSERT INTO search_range (name, spec, spans_json, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![name, spec, spans, r.created_at, r.updated_at],
    )?;
    Ok(Merged::Added)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::user::open_memory;
    use crate::user::undo::{self, Act};

    fn input(name: &str, spec: &str, spans: &[[i64; 2]]) -> SearchRangeInput {
        SearchRangeInput { name: name.into(), spec: spec.into(), spans: spans.to_vec() }
    }

    #[test]
    fn create_list_update_delete() {
        let c = open_memory().unwrap();
        let r = create(&c, &input(" Paulus ", "Röm; 1 Kor 1–4", &[[46_001_000, 46_004_999], [45_000_000, 45_999_999], [45_500_000, 46_000_100]])).unwrap();
        assert_eq!(r.name, "Paulus");
        // sorted and merged (adjacent and overlapping spans)
        assert_eq!(r.spans, vec![[45_000_000, 46_000_100], [46_001_000, 46_004_999]]);
        let r2 = create(&c, &input("paulus", "Gal", &[[48_000_000, 48_999_999]])).unwrap();
        assert_eq!(r2.name, "paulus (2)");
        assert_eq!(list(&c).unwrap().len(), 2);
        let u = update(&c, r.id, &input("Römer", "Röm", &[[45_000_000, 45_999_999]])).unwrap();
        assert_eq!((u.name.as_str(), u.spans.len()), ("Römer", 1));
        delete(&c, r2.id).unwrap();
        assert!(matches!(delete(&c, r2.id), Err(UserError::NotFound)));
        assert_eq!(list(&c).unwrap().len(), 1);
    }

    #[test]
    fn invalid_inputs() {
        let c = open_memory().unwrap();
        for bad in [
            input("", "Röm", &[[45_000_000, 45_999_999]]),
            input("x", "", &[[45_000_000, 45_999_999]]),
            input("x", "Röm", &[]),
            input("x", "Röm", &[[45_999_999, 45_000_000]]),
            input("x", "Röm", &[[1, 2]]),
            input("x", "Röm", &[[45_000_000, 67_000_000]]),
        ] {
            assert!(create(&c, &bad).is_err(), "{bad:?}");
        }
        assert!(create(&c, &input("x", "Röm", &vec![[45_000_000, 45_000_001]; MAX_SPANS + 1])).is_err());
    }

    #[test]
    fn every_change_is_undoable() {
        let mut c = open_memory().unwrap();
        let r = create(&c, &input("A", "Röm", &[[45_000_000, 45_999_999]])).unwrap();
        type Op = Box<dyn Fn(&Connection) -> Result<()>>;
        let ops: Vec<(&str, Op)> = vec![
            ("undo.range.save", Box::new(|c| create(c, &input("B", "Gal", &[[48_000_000, 48_999_999]])).map(drop))),
            ("undo.range.edit", Box::new(move |c| update(c, r.id, &input("A2", "Eph", &[[49_000_000, 49_999_999]])).map(drop))),
            ("undo.range.delete", Box::new(move |c| delete(c, r.id))),
        ];
        for (key, op) in ops {
            let before = list(&c).unwrap();
            undo::action(&mut c, Act::new(key), |tx| op(tx)).unwrap();
            let after = list(&c).unwrap();
            assert_ne!(before, after, "{key}");
            assert!(undo::undo_step(&mut c, None).unwrap().is_some());
            assert_eq!(list(&c).unwrap(), before, "{key} undone");
            assert!(undo::redo_step(&mut c, None).unwrap().is_some());
            assert_eq!(list(&c).unwrap(), after, "{key} redone");
        }
    }

    #[test]
    fn backup_merge() {
        use crate::user::backup::{collect, restore, ImportMode};
        let src = open_memory().unwrap();
        create(&src, &input("Paulus", "Röm–Phlm", &[[45_000_000, 57_999_999]])).unwrap();
        let data = collect(&src).unwrap();
        let mut dst = open_memory().unwrap();
        create(&dst, &input("Paulus", "Röm", &[[45_000_000, 45_999_999]])).unwrap();
        restore(&mut dst, &data, ImportMode::Merge).unwrap();
        restore(&mut dst, &data, ImportMode::Merge).unwrap();
        let names: Vec<String> = list(&dst).unwrap().into_iter().map(|r| r.name).collect();
        assert_eq!(names, vec!["Paulus", "Paulus (2)"]);
        restore(&mut dst, &data, ImportMode::Replace).unwrap();
        assert_eq!(list(&dst).unwrap().len(), 1);
    }
}
