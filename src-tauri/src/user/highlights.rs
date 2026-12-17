//! Highlights overview (V030-PLAN F2, MyBible highlight categories, Logos Notes tool): filtered and
//! paged lists of all highlights, counts per colour and per work, bulk recolour and delete, and the
//! user's own names for the five colours ("Gelb – Verheißungen").
//!
//! Highlights are anchors only (no text); previews are resolved by the UI through
//! `user_resolve_quotes` (read throttle). Writes run inside an undo action (`commands::highlights`).

use rusqlite::types::Value;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::model::{highlight_row, Highlight, COLORS, HIGHLIGHT_SELECT, STYLES};
use super::{now_ms, Result, UserError, ANCHOR_COLUMNS};

/// Schema step: names of the highlight colours (one row per named colour).
pub const MIGRATION: &[&str] = &["CREATE TABLE highlight_label (
       color      TEXT PRIMARY KEY CHECK (color IN ('yellow', 'green', 'teal', 'blue', 'violet')),
       name       TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
       updated_at INTEGER NOT NULL)"];

/// Most rows one `list` call returns.
pub const MAX_PAGE: u32 = 500;
/// Most highlights one recolour or delete touches.
pub const MAX_IDS: usize = 1000;
/// Longest colour name (characters).
pub const MAX_LABEL: usize = 40;
/// Most books in a filter.
const MAX_BOOKS: usize = 100;
/// Most works listed in the counts.
const MAX_WORKS: i64 = 500;

/// Canon order of a book number: Old Testament, then the deuterocanonical books (67–86, which the
/// OT filter includes), then the New Testament, then anything else.
fn book_order(book: &str) -> String {
    format!("CASE WHEN {book} < 40 THEN 0 WHEN {book} BETWEEN 67 AND 86 THEN 1 WHEN {book} < 67 THEN 2 ELSE 3 END")
}

/// Which highlights to list. Empty lists and `None` mean "all".
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Filter {
    pub colors: Vec<String>,
    pub style: Option<String>,
    /// `bible` or `work`.
    pub kind: Option<String>,
    /// Bible books (1–99); implies `kind = bible`.
    pub books: Vec<i64>,
    /// One work (with `lang`); implies `kind = work`.
    pub work_slug: Option<String>,
    pub lang: Option<String>,
}

impl Filter {
    fn validate(&self) -> Result<()> {
        if self.colors.len() > COLORS.len() || self.colors.iter().any(|c| !COLORS.contains(&c.as_str())) {
            return Err(UserError::Invalid("unknown color".into()));
        }
        if self.style.as_deref().is_some_and(|s| !STYLES.contains(&s)) {
            return Err(UserError::Invalid("unknown style".into()));
        }
        if self.kind.as_deref().is_some_and(|k| k != "bible" && k != "work") {
            return Err(UserError::Invalid("unknown kind".into()));
        }
        if self.books.len() > MAX_BOOKS || self.books.iter().any(|b| !(1..=99).contains(b)) {
            return Err(UserError::Invalid("invalid books".into()));
        }
        if self.work_slug.as_ref().is_some_and(|s| s.is_empty() || s.len() > 200) || self.lang.as_ref().is_some_and(|l| l.is_empty() || l.len() > 8) {
            return Err(UserError::Invalid("invalid work".into()));
        }
        Ok(())
    }

    /// `WHERE` clause and its parameters; `with_colors = false` ignores the colour filter (counts).
    fn clause(&self, with_colors: bool) -> Result<(String, Vec<Value>)> {
        self.validate()?;
        let mut parts: Vec<String> = Vec::new();
        let mut values: Vec<Value> = Vec::new();
        if with_colors && !self.colors.is_empty() {
            parts.push(format!("color IN ({})", vec!["?"; self.colors.len()].join(", ")));
            values.extend(self.colors.iter().map(|c| Value::Text(c.clone())));
        }
        if let Some(s) = &self.style {
            parts.push("style = ?".into());
            values.push(Value::Text(s.clone()));
        }
        let kind = if !self.books.is_empty() {
            Some("bible")
        } else if self.work_slug.is_some() {
            Some("work")
        } else {
            self.kind.as_deref()
        };
        if let Some(k) = kind {
            parts.push("anchor_type = ?".into());
            values.push(Value::Text(k.into()));
        }
        if !self.books.is_empty() {
            parts.push(format!("canon_from / 1000000 IN ({})", vec!["?"; self.books.len()].join(", ")));
            values.extend(self.books.iter().map(|b| Value::Integer(*b)));
        }
        if let Some(slug) = &self.work_slug {
            parts.push("work_slug = ?".into());
            values.push(Value::Text(slug.clone()));
            if let Some(lang) = &self.lang {
                parts.push("lang = ?".into());
                values.push(Value::Text(lang.clone()));
            }
        }
        let clause = if parts.is_empty() { "1".to_string() } else { parts.join(" AND ") };
        Ok((clause, values))
    }
}

/// One page of highlights in canon order (Bible first, then works by work, block and position).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub items: Vec<Highlight>,
    /// All highlights matching the filter.
    pub total: i64,
}

pub fn list(c: &Connection, filter: &Filter, offset: u32, limit: u32) -> Result<Page> {
    let (clause, values) = filter.clause(true)?;
    let total: i64 = c.query_row(&format!("SELECT count(*) FROM highlight WHERE {clause}"), params_from_iter(values.iter()), |r| r.get(0))?;
    let order = book_order("canon_from / 1000000");
    let mut stmt = c.prepare(&format!(
        "{HIGHLIGHT_SELECT}{ANCHOR_COLUMNS} FROM highlight WHERE {clause}
          ORDER BY anchor_type, {order}, canon_from, canon_to, work_slug, lang, block_id, char_start, id LIMIT ? OFFSET ?"
    ))?;
    let mut all = values;
    all.push(Value::Integer(i64::from(limit.min(MAX_PAGE))));
    all.push(Value::Integer(i64::from(offset)));
    let items = stmt.query_map(params_from_iter(all.iter()), highlight_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(Page { items, total })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ColorCount {
    pub color: String,
    pub count: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkCount {
    pub work_slug: String,
    pub lang: String,
    pub count: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookCount {
    pub book: i64,
    pub count: i64,
}

/// Counts for the filter chips: per colour within the filter (its colours ignored); Bible and work
/// totals and the books and works that have highlights, with the filter's colours and style but
/// without its scope (scope menu and the counts of the list headings).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Counts {
    pub colors: Vec<ColorCount>,
    pub bible: i64,
    pub work: i64,
    pub books: Vec<BookCount>,
    pub works: Vec<WorkCount>,
}

pub fn counts(c: &Connection, filter: &Filter) -> Result<Counts> {
    let (clause, values) = filter.clause(false)?;
    let mut stmt = c.prepare(&format!("SELECT color, count(*) FROM highlight WHERE {clause} GROUP BY color"))?;
    let found: Vec<(String, i64)> = stmt.query_map(params_from_iter(values.iter()), |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
    let colors = COLORS
        .iter()
        .map(|col| ColorCount { color: col.to_string(), count: found.iter().find(|(k, _)| k.as_str() == *col).map_or(0, |(_, n)| *n) })
        .collect();
    let scope = Filter { colors: filter.colors.clone(), style: filter.style.clone(), ..Filter::default() };
    let (sc, sv) = scope.clause(true)?;
    let (bible, work): (i64, i64) = c.query_row(
        &format!("SELECT count(*) FILTER (WHERE anchor_type = 'bible'), count(*) FILTER (WHERE anchor_type = 'work') FROM highlight WHERE {sc}"),
        params_from_iter(sv.iter()),
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let mut stmt = c.prepare(&format!(
        "SELECT canon_from / 1000000 AS book, count(*) FROM highlight WHERE anchor_type = 'bible' AND {sc} GROUP BY book ORDER BY {}, book",
        book_order("book")
    ))?;
    let books = stmt.query_map(params_from_iter(sv.iter()), |r| Ok(BookCount { book: r.get(0)?, count: r.get(1)? }))?.collect::<rusqlite::Result<_>>()?;
    let mut stmt = c.prepare(&format!(
        "SELECT work_slug, lang, count(*) FROM highlight WHERE anchor_type = 'work' AND {sc} GROUP BY work_slug, lang ORDER BY work_slug, lang LIMIT {MAX_WORKS}"
    ))?;
    let works = stmt
        .query_map(params_from_iter(sv.iter()), |r| Ok(WorkCount { work_slug: r.get(0)?, lang: r.get(1)?, count: r.get(2)? }))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(Counts { colors, bible, work, books, works })
}

// ---- colour names -----------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Label {
    pub color: String,
    pub name: String,
    pub updated_at: i64,
}

fn check_color(color: &str) -> Result<()> {
    if COLORS.contains(&color) {
        Ok(())
    } else {
        Err(UserError::Invalid(format!("unknown color {color}")))
    }
}

/// The named colours (unnamed colours have no row).
pub fn labels(c: &Connection) -> Result<Vec<Label>> {
    let mut stmt = c.prepare(
        "SELECT color, name, updated_at FROM highlight_label
          ORDER BY CASE color WHEN 'yellow' THEN 0 WHEN 'green' THEN 1 WHEN 'teal' THEN 2 WHEN 'blue' THEN 3 ELSE 4 END",
    )?;
    let rows = stmt.query_map([], |r| Ok(Label { color: r.get(0)?, name: r.get(1)?, updated_at: r.get(2)? }))?.collect::<rusqlite::Result<_>>()?;
    Ok(rows)
}

/// Names a colour; an empty name removes the name. Returns whether anything changed.
pub fn set_label(c: &Connection, color: &str, name: &str) -> Result<bool> {
    check_color(color)?;
    let name = name.trim();
    if name.chars().count() > MAX_LABEL {
        return Err(UserError::Invalid("name too long".into()));
    }
    if name.is_empty() {
        return Ok(c.execute("DELETE FROM highlight_label WHERE color = ?1", [color])? > 0);
    }
    let same: bool = c
        .query_row("SELECT name = ?2 FROM highlight_label WHERE color = ?1", params![color, name], |r| r.get(0))
        .optional()?
        .unwrap_or(false);
    if same {
        return Ok(false);
    }
    c.execute(
        "INSERT INTO highlight_label (color, name, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT (color) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at",
        params![color, name, now_ms()],
    )?;
    Ok(true)
}

/// Backup import: takes a name unless this one is newer. Returns whether it was taken; an invalid
/// entry (unknown colour, empty or too long name) is skipped and does not stop the restore.
pub fn merge_label(c: &Connection, l: &Label) -> Result<bool> {
    let name = l.name.trim();
    if !COLORS.contains(&l.color.as_str()) || name.is_empty() || name.chars().count() > MAX_LABEL {
        return Ok(false);
    }
    let mine: Option<(String, i64)> =
        c.query_row("SELECT name, updated_at FROM highlight_label WHERE color = ?1", [&l.color], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
    if mine.as_ref().is_some_and(|(n, t)| n == name || *t >= l.updated_at) {
        return Ok(false);
    }
    c.execute(
        "INSERT INTO highlight_label (color, name, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT (color) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at",
        params![l.color, name, l.updated_at],
    )?;
    Ok(true)
}

// ---- bulk changes -----------------------------------------------------------------------------

fn check_ids(ids: &[i64]) -> Result<()> {
    if ids.is_empty() || ids.len() > MAX_IDS {
        return Err(UserError::Invalid(format!("1 to {MAX_IDS} highlights per call")));
    }
    Ok(())
}

fn id_list(ids: &[i64]) -> String {
    vec!["?"; ids.len()].join(", ")
}

/// How many of the given highlights `recolor` (colour and/or style) or `delete` (both `None`)
/// would change, for the label of the undo entry.
pub fn affected(c: &Connection, ids: &[i64], color: Option<&str>, style: Option<&str>) -> Result<usize> {
    check_ids(ids)?;
    let (sql, mut values) = if color.is_none() && style.is_none() {
        (format!("SELECT count(*) FROM highlight WHERE id IN ({})", id_list(ids)), Vec::new())
    } else {
        // `?1`, `?2` are numbered; the anonymous ids that follow take 3, 4, …
        (
            format!(
                "SELECT count(*) FROM highlight WHERE (color IS NOT coalesce(?1, color) OR style IS NOT coalesce(?2, style)) AND id IN ({})",
                id_list(ids)
            ),
            vec![color.map_or(Value::Null, |s| Value::Text(s.into())), style.map_or(Value::Null, |s| Value::Text(s.into()))],
        )
    };
    values.extend(ids.iter().map(|i| Value::Integer(*i)));
    let n: i64 = c.query_row(&sql, params_from_iter(values.iter()), |r| r.get(0))?;
    Ok(usize::try_from(n).unwrap_or(0))
}

/// Sets colour and/or style of the given highlights; returns how many changed.
pub fn recolor(c: &Connection, ids: &[i64], color: Option<&str>, style: Option<&str>) -> Result<usize> {
    check_ids(ids)?;
    if color.is_none() && style.is_none() {
        return Err(UserError::Invalid("nothing to change".into()));
    }
    if let Some(col) = color {
        check_color(col)?;
    }
    if style.is_some_and(|s| !STYLES.contains(&s)) {
        return Err(UserError::Invalid("unknown style".into()));
    }
    // `?1`–`?3` are numbered; the anonymous ids that follow take 4, 5, …
    let mut values: Vec<Value> = vec![
        color.map_or(Value::Null, |s| Value::Text(s.into())),
        style.map_or(Value::Null, |s| Value::Text(s.into())),
        Value::Integer(now_ms()),
    ];
    values.extend(ids.iter().map(|i| Value::Integer(*i)));
    let n = c.execute(
        &format!(
            "UPDATE highlight SET color = coalesce(?1, color), style = coalesce(?2, style), updated_at = ?3
              WHERE id IN ({}) AND (color IS NOT coalesce(?1, color) OR style IS NOT coalesce(?2, style))",
            id_list(ids)
        ),
        params_from_iter(values.iter()),
    )?;
    Ok(n)
}

/// Deletes the given highlights; returns how many were deleted.
pub fn delete(c: &Connection, ids: &[i64]) -> Result<usize> {
    check_ids(ids)?;
    let n = c.execute(&format!("DELETE FROM highlight WHERE id IN ({})", id_list(ids)), params_from_iter(ids.iter()))?;
    Ok(n)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::user::model::add_highlight;
    use crate::user::undo::{self, Act};
    use crate::user::{open_memory, Anchor};

    fn verse(book: i64, chapter: i64, verse: i64) -> Anchor {
        let id = book * 1_000_000 + chapter * 1_000 + verse;
        Anchor::Bible { version: None, canon_from: id, canon_to: id, word_from: None, word_to: None }
    }

    fn work(slug: &str, block: i64) -> Anchor {
        Anchor::Work { work_slug: slug.into(), lang: "de".into(), block_id: block, char_start: 0, char_end: 10 }
    }

    fn ids(p: &Page) -> Vec<i64> {
        p.items.iter().map(|h| h.id).collect()
    }

    fn sample(c: &Connection) {
        add_highlight(c, &verse(45, 8, 28), "blue", "fill").unwrap(); // Rom
        add_highlight(c, &verse(1, 1, 1), "yellow", "fill").unwrap(); // Gen
        add_highlight(c, &verse(43, 3, 16), "blue", "underline").unwrap(); // John
        add_highlight(c, &work("katechismus", 7), "green", "fill").unwrap();
        add_highlight(c, &work("katechismus", 3), "blue", "fill").unwrap();
        add_highlight(c, &work("ethik", 1), "violet", "fill").unwrap();
    }

    #[test]
    fn lists_in_canon_order_with_filters() {
        let c = open_memory().unwrap();
        sample(&c);
        let all = list(&c, &Filter::default(), 0, 100).unwrap();
        assert_eq!(all.total, 6);
        let order: Vec<String> = all
            .items
            .iter()
            .map(|h| match &h.anchor {
                Anchor::Bible { canon_from, .. } => (canon_from / 1_000_000).to_string(),
                Anchor::Work { work_slug, block_id, .. } => format!("{work_slug}:{block_id}"),
            })
            .collect();
        assert_eq!(order, ["1", "43", "45", "ethik:1", "katechismus:3", "katechismus:7"]);

        let nt_blue = Filter { colors: vec!["blue".into()], books: (40..=66).collect(), ..Filter::default() };
        let p = list(&c, &nt_blue, 0, 100).unwrap();
        assert_eq!(p.total, 2);
        assert!(p.items.iter().all(|h| h.color == "blue" && matches!(h.anchor, Anchor::Bible { .. })));

        let fill = Filter { style: Some("fill".into()), kind: Some("bible".into()), ..Filter::default() };
        assert_eq!(list(&c, &fill, 0, 100).unwrap().total, 2);

        let one_work = Filter { work_slug: Some("katechismus".into()), lang: Some("de".into()), ..Filter::default() };
        let p = list(&c, &one_work, 0, 100).unwrap();
        assert_eq!(p.total, 2);
        assert!(p.items.iter().all(|h| matches!(&h.anchor, Anchor::Work { work_slug, .. } if work_slug == "katechismus")));

        assert!(list(&c, &Filter { colors: vec!["red".into()], ..Filter::default() }, 0, 10).is_err());
        assert!(list(&c, &Filter { books: vec![0], ..Filter::default() }, 0, 10).is_err());
        assert!(list(&c, &Filter { kind: Some("x' OR 1".into()), ..Filter::default() }, 0, 10).is_err());
    }

    #[test]
    fn deuterocanonical_books_sort_with_the_old_testament() {
        let c = open_memory().unwrap();
        add_highlight(&c, &verse(40, 1, 1), "yellow", "fill").unwrap(); // Matt
        add_highlight(&c, &verse(71, 1, 1), "yellow", "fill").unwrap(); // Sirach
        add_highlight(&c, &verse(39, 1, 1), "yellow", "fill").unwrap(); // Mal
        let books = |p: Page| p.items.iter().map(|h| if let Anchor::Bible { canon_from, .. } = h.anchor { canon_from / 1_000_000 } else { 0 }).collect::<Vec<_>>();
        assert_eq!(books(list(&c, &Filter::default(), 0, 10).unwrap()), [39, 71, 40]);
        let n = counts(&c, &Filter::default()).unwrap();
        assert_eq!(n.books.iter().map(|b| b.book).collect::<Vec<_>>(), [39, 71, 40]);
    }

    #[test]
    fn paging_is_bounded() {
        let c = open_memory().unwrap();
        for v in 1..=30 {
            add_highlight(&c, &verse(40, 5, v), "yellow", "fill").unwrap();
        }
        let first = list(&c, &Filter::default(), 0, 10).unwrap();
        let second = list(&c, &Filter::default(), 10, 10).unwrap();
        assert_eq!((first.items.len(), second.items.len(), first.total), (10, 10, 30));
        assert!(ids(&first).iter().all(|i| !ids(&second).contains(i)));
        assert_eq!(list(&c, &Filter::default(), 25, 10).unwrap().items.len(), 5);
        assert!(list(&c, &Filter::default(), 100, 10).unwrap().items.is_empty());
        // The limit is capped at MAX_PAGE.
        for v in 1..=600 {
            add_highlight(&c, &verse(41, 1 + v / 900, 1 + v % 900), "green", "fill").unwrap();
        }
        assert_eq!(list(&c, &Filter::default(), 0, 10_000).unwrap().items.len(), MAX_PAGE as usize);
    }

    #[test]
    fn counts_per_colour_and_work() {
        let c = open_memory().unwrap();
        sample(&c);
        let n = counts(&c, &Filter { colors: vec!["yellow".into()], ..Filter::default() }).unwrap();
        let by: Vec<(&str, i64)> = n.colors.iter().map(|x| (x.color.as_str(), x.count)).collect();
        assert_eq!(by, [("yellow", 1), ("green", 1), ("teal", 0), ("blue", 3), ("violet", 1)]);
        // Totals, books and works follow the colours (list headings), not the scope.
        assert_eq!((n.bible, n.work), (1, 0));
        assert_eq!(n.books.iter().map(|b| (b.book, b.count)).collect::<Vec<_>>(), [(1, 1)]);
        assert!(n.works.is_empty());
        let n = counts(&c, &Filter { work_slug: Some("ethik".into()), lang: Some("de".into()), ..Filter::default() }).unwrap();
        assert_eq!((n.bible, n.work), (3, 3));
        assert_eq!(n.books.iter().map(|b| (b.book, b.count)).collect::<Vec<_>>(), [(1, 1), (43, 1), (45, 1)]);
        assert_eq!(n.works.iter().map(|w| (w.work_slug.as_str(), w.count)).collect::<Vec<_>>(), [("ethik", 1), ("katechismus", 2)]);
        let nt = counts(&c, &Filter { books: (40..=66).collect(), ..Filter::default() }).unwrap();
        assert_eq!(nt.colors.iter().map(|x| x.count).sum::<i64>(), 2);
    }

    #[test]
    fn colour_names() {
        let c = open_memory().unwrap();
        assert!(set_label(&c, "yellow", "  Verheißungen ").unwrap());
        assert!(!set_label(&c, "yellow", "Verheißungen").unwrap());
        set_label(&c, "blue", "Christus").unwrap();
        let l = labels(&c).unwrap();
        assert_eq!(l.iter().map(|x| (x.color.as_str(), x.name.as_str())).collect::<Vec<_>>(), [("yellow", "Verheißungen"), ("blue", "Christus")]);
        assert!(set_label(&c, "blue", "").unwrap());
        assert_eq!(labels(&c).unwrap().len(), 1);
        assert!(set_label(&c, "red", "x").is_err());
        assert!(set_label(&c, "teal", &"x".repeat(41)).is_err());
        assert!(set_label(&c, "teal", &"ä".repeat(40)).is_ok());
        // Backup merge: newer wins, older is ignored.
        let older = Label { color: "yellow".into(), name: "Alt".into(), updated_at: 1 };
        assert!(!merge_label(&c, &older).unwrap());
        let newer = Label { color: "yellow".into(), name: "Neu".into(), updated_at: i64::MAX };
        assert!(merge_label(&c, &newer).unwrap());
        assert_eq!(labels(&c).unwrap()[0].name, "Neu");
        // Invalid entries of a backup are skipped, not an error.
        let bad = [("red", "x".to_string()), ("teal", " ".to_string()), ("teal", "x".repeat(41))];
        for (color, name) in bad {
            assert!(!merge_label(&c, &Label { color: color.into(), name, updated_at: i64::MAX }).unwrap());
        }
        assert_eq!(labels(&c).unwrap().len(), 2, "yellow and teal stay as they were");
    }

    #[test]
    fn recolor_and_delete_bounds() {
        let c = open_memory().unwrap();
        sample(&c);
        let all = ids(&list(&c, &Filter::default(), 0, 100).unwrap());
        assert_eq!(affected(&c, &all[..3], Some("teal"), None).unwrap(), 3);
        assert_eq!(recolor(&c, &all[..3], Some("teal"), None).unwrap(), 3);
        assert_eq!(affected(&c, &all[..3], Some("teal"), None).unwrap(), 0);
        assert_eq!(affected(&c, &all[..3], None, Some("fill")).unwrap(), 1, "only the underlined row changes");
        assert_eq!(affected(&c, &[all[0], 999_999], None, None).unwrap(), 1, "delete counts existing rows only");
        assert_eq!(recolor(&c, &all[..3], Some("teal"), None).unwrap(), 0, "unchanged rows are not touched");
        assert_eq!(recolor(&c, &all[..1], None, Some("underline")).unwrap(), 1);
        let p = list(&c, &Filter { colors: vec!["teal".into()], ..Filter::default() }, 0, 100).unwrap();
        assert_eq!(ids(&p), all[..3].to_vec());
        assert_eq!(p.items[0].style, "underline");
        assert!(recolor(&c, &all, None, None).is_err());
        assert!(recolor(&c, &all, Some("red"), None).is_err());
        assert!(recolor(&c, &[], Some("teal"), None).is_err());
        assert!(delete(&c, &vec![1; MAX_IDS + 1]).is_err());
        assert_eq!(delete(&c, &all[3..]).unwrap(), 3);
        assert_eq!(list(&c, &Filter::default(), 0, 100).unwrap().total, 3);
    }

    #[test]
    fn filter_of_200_highlights_is_fast() {
        let c = open_memory().unwrap();
        for i in 0..200_i64 {
            add_highlight(&c, &verse(1 + i % 66, 1 + i / 66, 1 + i % 20), COLORS[(i % 5) as usize], "fill").unwrap();
        }
        let f = Filter { colors: vec!["blue".into()], books: (40..=66).collect(), ..Filter::default() };
        assert!(list(&c, &f, 0, MAX_PAGE).unwrap().total > 0);
        // Timing under load (like the budget suite): best of up to 6 attempts with a pause, so a
        // busy machine does not fail it; a real regression stays over the limit every time.
        let limit = std::time::Duration::from_secs_f64(0.1 * crate::budget::timing_scale());
        let mut best = std::time::Duration::MAX;
        for _ in 0..6 {
            let t = std::time::Instant::now();
            list(&c, &f, 0, MAX_PAGE).unwrap();
            counts(&c, &f).unwrap();
            best = best.min(t.elapsed());
            if best < limit {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
        assert!(best < limit, "best of 6 took {best:?} (limit {limit:?})");
    }

    /// Undo → redo of bulk delete, recolour and naming restores the same rows (same ids).
    #[test]
    fn bulk_changes_undo_roundtrip() {
        let mut c = open_memory().unwrap();
        sample(&c);
        let before = list(&c, &Filter::default(), 0, 100).unwrap();
        let all = ids(&before);
        let n = undo::action(&mut c, Act::new("undo.highlights.delete").arg("n", 3), |tx| delete(tx, &all[..3])).unwrap();
        assert_eq!(n, 3);
        assert_eq!(list(&c, &Filter::default(), 0, 100).unwrap().total, 3);
        undo::undo_step(&mut c, None).unwrap().unwrap();
        assert_eq!(list(&c, &Filter::default(), 0, 100).unwrap(), before);
        undo::redo_step(&mut c, None).unwrap().unwrap();
        assert_eq!(list(&c, &Filter::default(), 0, 100).unwrap().total, 3);
        undo::undo_step(&mut c, None).unwrap().unwrap();

        undo::action(&mut c, Act::new("undo.highlights.recolor").arg("n", 6), |tx| recolor(tx, &all, Some("violet"), Some("underline"))).unwrap();
        undo::undo_step(&mut c, None).unwrap().unwrap();
        assert_eq!(list(&c, &Filter::default(), 0, 100).unwrap(), before);
        undo::redo_step(&mut c, None).unwrap().unwrap();
        assert!(list(&c, &Filter::default(), 0, 100).unwrap().items.iter().all(|h| h.color == "violet" && h.style == "underline"));

        undo::action(&mut c, Act::new("undo.highlights.label").arg("color", "blue"), |tx| set_label(tx, "blue", "Christus")).unwrap();
        undo::undo_step(&mut c, None).unwrap().unwrap();
        assert!(labels(&c).unwrap().is_empty());
        undo::redo_step(&mut c, None).unwrap().unwrap();
        assert_eq!(labels(&c).unwrap()[0].name, "Christus");
    }

    #[test]
    fn schema_5_database_migrates_and_keeps_highlights() {
        let mut c = rusqlite::Connection::open_in_memory().unwrap();
        let tx = c.transaction().unwrap();
        for step in &crate::user::schema::MIGRATIONS[..5] {
            for ddl in *step {
                tx.execute_batch(ddl).unwrap();
            }
        }
        tx.execute("INSERT INTO schema_version (version) VALUES (5)", []).unwrap();
        add_highlight(&tx, &verse(45, 8, 28), "yellow", "fill").unwrap();
        tx.commit().unwrap();
        crate::user::migrate(&mut c).unwrap();
        assert_eq!(list(&c, &Filter::default(), 0, 10).unwrap().total, 1);
        assert!(set_label(&c, "yellow", "Verheißungen").unwrap());
        assert!(c.execute("INSERT INTO highlight_label (color, name, updated_at) VALUES ('red', 'x', 0)", []).is_err());
    }
}
