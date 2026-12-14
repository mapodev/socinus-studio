//! Read queries over the enabled modules (commentaries, dictionaries, cross references,
//! devotionals, books). Every result is bounded; bodies travel as rich-text JSON (see `rich`).

use std::collections::HashMap;

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use super::writer::fold_query;
use super::{canon, ModuleInfo, ModuleKind, ModuleStore};
use crate::content::Result;

/// Short reference to the module an entry comes from.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModuleRef {
    pub id: i64,
    pub code: String,
    pub title: String,
    pub short: String,
    pub lang: String,
}

impl From<&ModuleInfo> for ModuleRef {
    fn from(m: &ModuleInfo) -> Self {
        ModuleRef { id: m.id, code: m.code.clone(), title: m.title.clone(), short: m.short.clone(), lang: m.lang.clone() }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommentaryItem {
    pub id: i64,
    pub canon_from: i64,
    pub canon_to: i64,
    pub marker: Option<String>,
    /// Rich-text JSON.
    pub body: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommentaryGroup {
    pub module: ModuleRef,
    pub items: Vec<CommentaryItem>,
}

const COMMENTARY_COLS: &str = "id, canon_from, canon_to, marker, body";

fn commentary_rows(c: &Connection, sql: &str, args: &[i64], limit: i64) -> Result<Vec<CommentaryItem>> {
    let mut stmt = c.prepare(&format!("SELECT {COMMENTARY_COLS} FROM commentary WHERE {sql} LIMIT {limit}"))?;
    let rows = stmt.query_map(rusqlite::params_from_iter(args.iter()), |r| {
        Ok(CommentaryItem { id: r.get(0)?, canon_from: r.get(1)?, canon_to: r.get(2)?, marker: r.get(3)?, body: r.get(4)? })
    })?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

/// Commentary entries of all enabled commentaries covering one verse (verse-exact first, then
/// sections, chapters and book introductions).
pub fn commentary_for_verse(store: &ModuleStore, canon_id: i64) -> Vec<CommentaryGroup> {
    let mut out = Vec::new();
    for m in store.enabled(ModuleKind::Commentary) {
        let items = store.try_with(m.id, |c| {
            commentary_rows(c, "canon_from <= ?1 AND canon_to >= ?1 AND canon_from >= ?2 ORDER BY (canon_to - canon_from), id", &[canon_id, canon_id / 1_000_000 * 1_000_000], 12)
        });
        if let Some(items) = items.filter(|i| !i.is_empty()) {
            out.push(CommentaryGroup { module: ModuleRef::from(&m), items });
        }
    }
    out
}

/// All entries of one commentary touching a chapter, in order (chapter view of the panel).
pub fn commentary_chapter(store: &ModuleStore, module_id: i64, book: i64, chapter: i64) -> Result<CommentaryGroup> {
    let m = info_of(store, module_id, ModuleKind::Commentary)?;
    let lo = canon::canon_id(book, chapter, 0);
    let hi = canon::canon_id(book, chapter, 999);
    let items = store.with(module_id, |c| {
        commentary_rows(c, "canon_from <= ?2 AND canon_to >= ?1 AND canon_from >= ?3 ORDER BY canon_from, canon_to DESC, id", &[lo, hi, canon::canon_id(book, 0, 0)], 600)
    })?;
    Ok(CommentaryGroup { module: ModuleRef::from(&m), items })
}

/// Verses of a chapter with an own commentary entry in any enabled commentary (reader marks).
pub fn commentary_marks(store: &ModuleStore, book: i64, chapter: i64) -> Vec<i64> {
    let lo = canon::canon_id(book, chapter, 1);
    let hi = canon::canon_id(book, chapter, 999);
    let mut out: Vec<i64> = Vec::new();
    for m in store.enabled(ModuleKind::Commentary) {
        if let Some(v) = store.try_with(m.id, |c| {
            let mut s = c.prepare("SELECT DISTINCT canon_from FROM commentary WHERE canon_from BETWEEN ?1 AND ?2 LIMIT 1000")?;
            let rows = s.query_map(params![lo, hi], |r| r.get::<_, i64>(0))?;
            Ok(rows.collect::<std::result::Result<Vec<i64>, _>>()?)
        }) {
            out.extend(v);
        }
    }
    out.sort_unstable();
    out.dedup();
    out
}

fn info_of(store: &ModuleStore, id: i64, kind: ModuleKind) -> Result<ModuleInfo> {
    store
        .info(id)
        .filter(|m| m.kind == kind)
        .ok_or_else(|| crate::content::ContentError::Other("[module:not-found] module not installed".into()))
}

// ---------------------------------------------------------------------------------------------
// Dictionaries

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DictHit {
    pub module: ModuleRef,
    pub id: i64,
    pub topic: String,
    pub lemma: Option<String>,
    pub snippet: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DictEntryOut {
    pub module: ModuleRef,
    pub id: i64,
    pub topic: String,
    pub lemma: Option<String>,
    pub translit: Option<String>,
    pub strong: Option<String>,
    pub body: String,
}

/// FTS5 query from user text: every word as a quoted prefix term (no operators pass through).
pub fn fts_query(q: &str) -> Option<String> {
    let folded = fold_query(q);
    let terms: Vec<String> = folded
        .split(|c: char| !c.is_alphanumeric())
        .filter(|t| !t.is_empty())
        .take(8)
        .map(|t| format!("\"{t}\"*"))
        .collect();
    (!terms.is_empty()).then(|| terms.join(" "))
}

/// Short excerpt of `plain` around the first query word.
pub fn snippet(plain: &str, q: &str, width: usize) -> String {
    let lower = plain.to_lowercase();
    let first = q.split_whitespace().next().unwrap_or("").to_lowercase();
    let at = if first.is_empty() { None } else { lower.find(&first) };
    let chars: Vec<char> = plain.chars().collect();
    let start_char = match at {
        Some(b) => lower[..b].chars().count().saturating_sub(width / 3),
        None => 0,
    };
    let start_char = start_char.min(chars.len());
    let end = (start_char + width).min(chars.len());
    let mut s: String = chars[start_char..end].iter().collect();
    s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if start_char > 0 {
        s.insert(0, '…');
    }
    if end < chars.len() {
        s.push('…');
    }
    s
}

fn strong_label(t: Option<String>, n: Option<i64>) -> Option<String> {
    match (t, n) {
        (Some(t), Some(n)) => Some(format!("{}{}", if t == "OT" { 'H' } else { 'G' }, n)),
        _ => None,
    }
}

/// Entry ids whose folded headword starts with `prefix`, shortest headword first, at most `limit`.
/// A range over the BINARY index `dict_topic` (LIKE cannot use it and scanned the whole table),
/// ranked on ids only: the entry text is read for the few hits shown ([`dict_rows`]).
pub(crate) fn headword_ids(c: &Connection, prefix: &str, limit: usize) -> rusqlite::Result<Vec<i64>> {
    let mut s = c.prepare_cached(
        "SELECT id FROM dict_entry WHERE topic_fold >= ?1 AND topic_fold < ?1 || char(1114111)
          ORDER BY length(topic_fold), topic_fold, id LIMIT ?2",
    )?;
    let ids = s.query_map(params![prefix, limit as i64], |r| r.get(0))?.collect();
    ids
}

/// Topic, lemma and plain text of the given entries, in the given order.
fn dict_rows(c: &Connection, ids: &[i64]) -> rusqlite::Result<Vec<(i64, String, Option<String>, String)>> {
    let mut s = c.prepare_cached("SELECT id, topic, lemma, plain FROM dict_entry WHERE id = ?1")?;
    ids.iter().filter_map(|id| s.query_row([id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).optional().transpose()).collect()
}

/// Searches topics (prefix first) and then the full text of enabled dictionaries.
pub fn dict_search(store: &ModuleStore, q: &str, module_id: Option<i64>, limit: usize) -> Vec<DictHit> {
    let limit = limit.clamp(1, 200);
    let fold = fold_query(q).trim().to_string();
    if fold.is_empty() {
        return vec![];
    }
    let fts = fts_query(q);
    let mods: Vec<ModuleInfo> = store.enabled(ModuleKind::Dictionary).into_iter().filter(|m| module_id.is_none_or(|id| id == m.id)).collect();
    // Headwords first: a fair share of every dictionary, so one large dictionary (word forms)
    // never hides the others; then the remaining headwords; then full-text matches.
    let share = (limit / mods.len().max(1)).max(1);
    let prefix = fold.replace(['%', '_'], "");
    // Ranked headword ids per dictionary, read once for both headword passes (never more than
    // either pass can take).
    let mut ranked: HashMap<i64, Vec<i64>> = HashMap::new();
    let mut out: Vec<DictHit> = Vec::new();
    for pass in 0..3 {
        for m in &mods {
            let left = limit.saturating_sub(out.len());
            if left == 0 {
                break;
            }
            let hits = if pass < 2 {
                let ids = ranked.entry(m.id).or_insert_with(|| store.try_with(m.id, |c| Ok(headword_ids(c, &prefix, limit + share)?)).unwrap_or_default());
                let take = if pass == 0 { left.min(share) } else { left + share };
                let wanted: Vec<i64> =
                    ids.iter().take(take).filter(|id| !out.iter().any(|h| h.module.id == m.id && h.id == **id)).take(left).copied().collect();
                if wanted.is_empty() {
                    continue;
                }
                store.try_with(m.id, |c| Ok(dict_rows(c, &wanted)?))
            } else if let Some(f) = &fts {
                store.try_with(m.id, |c| {
                    let mut s = c.prepare(
                        "SELECT d.id, d.topic, d.lemma, d.plain FROM fts_entry JOIN dict_entry d ON d.id = fts_entry.rowid WHERE fts_entry MATCH ?1 ORDER BY rank LIMIT ?2",
                    )?;
                    let rows = s.query_map(params![f, (left + share) as i64], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get::<_, String>(3)?)))?;
                    Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
                })
            } else {
                None
            };
            for (id, topic, lemma, plain) in hits.unwrap_or_default() {
                if out.len() < limit && !out.iter().any(|h| h.module.id == m.id && h.id == id) {
                    out.push(DictHit { module: ModuleRef::from(m), id, topic, lemma, snippet: snippet(&plain, q, 140) });
                }
            }
        }
    }
    out
}

fn entry_out(m: &ModuleInfo, r: &rusqlite::Row<'_>) -> rusqlite::Result<DictEntryOut> {
    Ok(DictEntryOut {
        module: ModuleRef::from(m),
        id: r.get(0)?,
        topic: r.get(1)?,
        lemma: r.get(2)?,
        translit: r.get(3)?,
        strong: strong_label(r.get(4)?, r.get(5)?),
        body: r.get(6)?,
    })
}

const ENTRY_COLS: &str = "id, topic, lemma, translit, testament, strong, body";

pub fn dict_entry(store: &ModuleStore, module_id: i64, id: i64) -> Result<Option<DictEntryOut>> {
    let m = info_of(store, module_id, ModuleKind::Dictionary)?;
    store.with(module_id, |c| Ok(c.query_row(&format!("SELECT {ENTRY_COLS} FROM dict_entry WHERE id = ?1"), [id], |r| entry_out(&m, r)).optional()?))
}

/// Entries for a Strong number in all enabled dictionaries (word study).
pub fn dict_by_strong(store: &ModuleStore, testament: &str, number: i64) -> Vec<DictEntryOut> {
    let mut out = Vec::new();
    for m in store.enabled(ModuleKind::Dictionary) {
        if let Some(rows) = store.try_with(m.id, |c| {
            let mut s = c.prepare(&format!("SELECT {ENTRY_COLS} FROM dict_entry WHERE testament = ?1 AND strong = ?2 ORDER BY id LIMIT 3"))?;
            let rows = s.query_map(params![testament, number], |r| entry_out(&m, r))?;
            Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
        }) {
            out.extend(rows);
        }
    }
    out
}

/// Exact topic matches of a word (or lemma) in all enabled dictionaries.
pub fn dict_lookup(store: &ModuleStore, word: &str) -> Vec<DictEntryOut> {
    let f = fold_query(word).trim().to_string();
    if f.is_empty() || f.chars().count() > 80 {
        return vec![];
    }
    let mut out = Vec::new();
    for m in store.enabled(ModuleKind::Dictionary) {
        if let Some(rows) = store.try_with(m.id, |c| {
            let mut s = c.prepare(&format!("SELECT {ENTRY_COLS} FROM dict_entry WHERE topic_fold = ?1 ORDER BY id LIMIT 3"))?;
            let rows = s.query_map([&f], |r| entry_out(&m, r))?;
            Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
        }) {
            out.extend(rows);
        }
    }
    out
}

// ---------------------------------------------------------------------------------------------
// Cross references

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XrefOut {
    pub module: ModuleRef,
    pub target_from: i64,
    pub target_to: i64,
    pub votes: i64,
}

pub fn xrefs_for(store: &ModuleStore, canon_id: i64, limit: usize) -> Vec<XrefOut> {
    let mut out = Vec::new();
    for m in store.enabled(ModuleKind::Crossrefs) {
        if let Some(rows) = store.try_with(m.id, |c| {
            let mut s = c.prepare(
                "SELECT target_from, target_to, votes FROM xref WHERE canon_from <= ?1 AND canon_to >= ?1 AND canon_from >= ?2 ORDER BY votes DESC, target_from LIMIT ?3",
            )?;
            let rows = s.query_map(params![canon_id, canon_id - 200_000, limit.clamp(1, 300) as i64], |r| {
                Ok(XrefOut { module: ModuleRef::from(&m), target_from: r.get(0)?, target_to: r.get(1)?, votes: r.get(2)? })
            })?;
            Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
        }) {
            out.extend(rows);
        }
    }
    out
}

// ---------------------------------------------------------------------------------------------
// Devotionals

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DevotionOut {
    pub module: ModuleRef,
    pub day: i64,
    pub title: String,
    pub body: String,
}

/// Reading of `day_of_year` (1–366) in every enabled devotional; shorter cycles repeat.
pub fn devotions_for_day(store: &ModuleStore, day_of_year: i64) -> Vec<DevotionOut> {
    let mut out = Vec::new();
    for m in store.enabled(ModuleKind::Devotions) {
        if let Some(Some(d)) = store.try_with(m.id, |c| {
            let max: i64 = c.query_row("SELECT IFNULL(max(day), 0) FROM devotion", [], |r| r.get(0))?;
            if max <= 0 {
                return Ok(None);
            }
            let day = (day_of_year.max(1) - 1) % max + 1;
            Ok(c.query_row("SELECT day, title, body FROM devotion WHERE day = ?1 ORDER BY id LIMIT 1", [day], |r| {
                Ok(DevotionOut { module: ModuleRef::from(&m), day: r.get(0)?, title: r.get(1)?, body: r.get(2)? })
            })
            .optional()?)
        }) {
            out.push(d);
        }
    }
    out
}

// ---------------------------------------------------------------------------------------------
// Books

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TocOut {
    pub level: i64,
    pub title: String,
    pub section_id: i64,
    pub anchor: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SectionOut {
    pub id: i64,
    pub title: String,
    pub page: Option<i64>,
    pub body: String,
    pub prev: Option<i64>,
    pub next: Option<i64>,
    pub index: i64,
    pub count: i64,
}

pub fn book_toc(store: &ModuleStore, module_id: i64) -> Result<Vec<TocOut>> {
    info_of(store, module_id, ModuleKind::Book)?;
    store.with(module_id, |c| {
        let mut s = c.prepare("SELECT level, title, section_id, anchor FROM toc ORDER BY ordinal LIMIT 5000")?;
        let rows = s.query_map([], |r| Ok(TocOut { level: r.get(0)?, title: r.get(1)?, section_id: r.get(2)?, anchor: r.get(3)? }))?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    })
}

/// One section of a book. `anchor` (EPUB link target, `doc#frag`) selects by anchor instead of id.
pub fn book_section(store: &ModuleStore, module_id: i64, section_id: Option<i64>, anchor: Option<&str>) -> Result<Option<SectionOut>> {
    info_of(store, module_id, ModuleKind::Book)?;
    store.with(module_id, |c| {
        let id: Option<i64> = match (section_id, anchor) {
            (Some(id), _) => Some(id),
            (None, Some(a)) => {
                let doc = a.split('#').next().unwrap_or(a);
                c.query_row("SELECT id FROM section WHERE anchor = ?1 ORDER BY ordinal LIMIT 1", [doc], |r| r.get(0)).optional()?
            }
            (None, None) => c.query_row("SELECT id FROM section ORDER BY ordinal LIMIT 1", [], |r| r.get(0)).optional()?,
        };
        let Some(id) = id else { return Ok(None) };
        let row: Option<(i64, String, Option<i64>, String, i64)> = c
            .query_row("SELECT id, title, page, body, ordinal FROM section WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))
            .optional()?;
        let Some((id, title, page, body, ordinal)) = row else { return Ok(None) };
        let prev: Option<i64> = c.query_row("SELECT id FROM section WHERE ordinal < ?1 ORDER BY ordinal DESC LIMIT 1", [ordinal], |r| r.get(0)).optional()?;
        let next: Option<i64> = c.query_row("SELECT id FROM section WHERE ordinal > ?1 ORDER BY ordinal LIMIT 1", [ordinal], |r| r.get(0)).optional()?;
        let count: i64 = c.query_row("SELECT count(*) FROM section", [], |r| r.get(0))?;
        Ok(Some(SectionOut { id, title, page, body, prev, next, index: ordinal, count }))
    })
}

// ---------------------------------------------------------------------------------------------
// Full-text search over entry modules

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryHit {
    pub module: ModuleRef,
    pub kind: ModuleKind,
    /// Entry id (commentary, dictionary topic, devotion or book section).
    pub id: i64,
    pub title: String,
    pub snippet: String,
    /// Commentary entries: covered verses.
    pub canon_from: Option<i64>,
    pub canon_to: Option<i64>,
}

/// Searches commentaries, dictionaries, devotionals and books (enabled ones, or one module).
pub fn search_entries(store: &ModuleStore, q: &str, module_id: Option<i64>, kinds: &[ModuleKind], limit: usize) -> Vec<EntryHit> {
    let Some(fts) = fts_query(q) else { return vec![] };
    let limit = limit.clamp(1, 300);
    let mut out = Vec::new();
    for m in store.list().into_iter().filter(|m| m.enabled && m.kind != ModuleKind::Bible && m.kind != ModuleKind::Crossrefs) {
        if module_id.is_some_and(|id| id != m.id) || (!kinds.is_empty() && !kinds.contains(&m.kind)) {
            continue;
        }
        let left = limit.saturating_sub(out.len());
        if left == 0 {
            break;
        }
        let sql = match m.kind {
            ModuleKind::Commentary => "SELECT e.id, '', e.plain, e.canon_from, e.canon_to FROM fts_entry JOIN commentary e ON e.id = fts_entry.rowid",
            ModuleKind::Dictionary => "SELECT e.id, e.topic, e.plain, NULL, NULL FROM fts_entry JOIN dict_entry e ON e.id = fts_entry.rowid",
            ModuleKind::Devotions => "SELECT e.id, e.title, e.plain, NULL, NULL FROM fts_entry JOIN devotion e ON e.id = fts_entry.rowid",
            ModuleKind::Book => "SELECT e.id, e.title, e.plain, NULL, NULL FROM fts_entry JOIN section e ON e.id = fts_entry.rowid",
            _ => continue,
        };
        let rows = store.try_with(m.id, |c| {
            let mut s = c.prepare(&format!("{sql} WHERE fts_entry MATCH ?1 ORDER BY rank LIMIT ?2"))?;
            let rows = s.query_map(params![fts, left as i64], |r| {
                Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, Option<i64>>(3)?, r.get::<_, Option<i64>>(4)?))
            })?;
            Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
        });
        for (id, title, plain, cf, ct) in rows.unwrap_or_default() {
            out.push(EntryHit { module: ModuleRef::from(&m), kind: m.kind, id, title, snippet: snippet(&plain, q, 180), canon_from: cf, canon_to: ct });
        }
    }
    out
}
