//! Full open lexica in word study (V040 feature 5): Abbott-Smith and LSJ for Greek, BDB (with the
//! abridged Open Scriptures BDB for the numbers it does not mark) for Hebrew. The entries come from
//! the open data package (`content::open`, ADR 0006) and reach the UI as rich-text JSON
//! (`modules::rich`), never as HTML. Every command is bounded: one Strong number, one entry, or at
//! most [`MAX_HITS`] search hits.

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use tauri::State;

use crate::content::{open, ContentError, ContentStore, Db, Result};
use crate::modules::canon::canon_id;
use crate::modules::rich::{html_to_rich, to_json, Link};
use crate::AppState;

/// Entries per dataset and Strong number (LSJ has several homographs for some numbers).
const MAX_ENTRIES: usize = 12;
pub const MAX_HITS: i64 = 50;

/// Datasets shown for a testament, in this order.
fn datasets_for(testament: &str) -> &'static [&'static str] {
    if testament == "OT" {
        &["bdb", "bdb-oshb"]
    } else {
        &["abbott-smith", "lsj"]
    }
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FullEntry {
    pub id: i64,
    pub dataset: String,
    pub headword: String,
    pub translit: Option<String>,
    /// Rich-text JSON (`modules::rich`).
    pub body: String,
    pub truncated: bool,
    /// Only the sub-article of the requested Strong number (BDB root articles); the whole article
    /// comes from `open_lexicon_entry`.
    pub part: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatasetEntries {
    pub dataset: String,
    pub title: String,
    pub license: String,
    pub attribution: String,
    pub entries: Vec<FullEntry>,
    /// More entries exist than were returned.
    pub more: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FullLexica {
    /// The open data package is installed (otherwise `datasets` is empty).
    pub available: bool,
    pub datasets: Vec<DatasetEntries>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LexHit {
    pub id: i64,
    pub dataset: String,
    pub headword: String,
    pub translit: Option<String>,
    /// Strong labels of the entry (`G26`, `H430`), at most eight.
    pub strongs: Vec<String>,
}

fn check_testament(t: &str) -> Result<()> {
    if t == "OT" || t == "NT" {
        Ok(())
    } else {
        Err(ContentError::Other(format!("unknown testament {t}")))
    }
}

// ---------------------------------------------------------------------------------------------
// HTML of the datasets → rich text

/// `Exod.4.14` or `Exod.4.14-Exod.4.16` → canon range.
fn osis_range(osis: &str) -> Option<(i64, i64)> {
    let one = |s: &str| crate::modules::readers::osis::osis_ref(s).map(|(b, c, v)| canon_id(b, c, v));
    let (a, b) = osis.split_once('-').unwrap_or((osis, osis));
    let from = one(a)?;
    let to = one(b).unwrap_or(from);
    Some((from, to.max(from)))
}

/// Links of the rewritten HTML: `osis:`, `canon:<from>-<to>`, `strong:<label>`.
fn link(href: &str) -> Option<Link> {
    if let Some(o) = href.strip_prefix("osis:") {
        return osis_range(o).map(|(a, b)| Link::Bible(a, b));
    }
    if let Some(r) = href.strip_prefix("canon:") {
        let (a, b) = r.split_once('-').unwrap_or((r, r));
        let (a, b): (i64, i64) = (a.parse().ok()?, b.parse().ok()?);
        return (a >= 1_000_000).then_some(Link::Bible(a, b.max(a)));
    }
    href.strip_prefix("strong:").filter(|s| open::parse_strong(s).is_some()).map(|s| Link::Strong(s.to_string()))
}

/// Replaces every `<tag …marker…>` opening tag: `f` gets the tag text and returns its replacement.
fn rewrite_tags(html: &str, marker: &str, f: impl Fn(&str) -> String) -> String {
    let mut out = String::with_capacity(html.len());
    let mut rest = html;
    while let Some(p) = rest.find(marker) {
        out.push_str(&rest[..p]);
        let tail = &rest[p..];
        let end = tail.find('>').map_or(tail.len(), |e| e + 1);
        out.push_str(&f(&tail[..end]));
        rest = &tail[end..];
    }
    out.push_str(rest);
    out
}

fn attr(tag: &str, key: &str) -> Option<String> {
    let inner = tag.trim_start_matches('<').trim_end_matches('>');
    let attrs = inner.split_once(char::is_whitespace).map_or("", |(_, a)| a);
    crate::modules::markup::attr(attrs, key)
}

/// Brings the dataset's HTML into the shape `html_to_rich` reads: links as `href`, LSJ reference
/// tooltips inline, sense numbers as text, BDB Strong markers as Strong links.
pub fn prepare_html(dataset: &str, html: &str) -> String {
    match dataset {
        "bdb" => {
            let s = rewrite_tags(html, "<data class=\"bible-ref\"", |tag| match (attr(tag, "data-start-ref"), attr(tag, "data-end-ref")) {
                (Some(a), b) => format!("<a href=\"canon:{a}-{}\">", b.unwrap_or_else(|| a.clone())),
                _ => "<a>".into(),
            });
            let s = s.replace("</data>", "</a>");
            // `[Str<span class="strongs-number">430</span>]` → a Strong link `H430`.
            let mut out = String::with_capacity(s.len());
            let mut rest = s.as_str();
            const MARK: &str = "[Str<span class=\"strongs-number\">";
            while let Some(p) = rest.find(MARK) {
                out.push_str(&rest[..p]);
                let tail = &rest[p + MARK.len()..];
                let digits: String = tail.chars().take_while(char::is_ascii_digit).collect();
                let after = &tail[digits.len()..];
                if let (false, Some(end)) = (digits.is_empty(), after.strip_prefix("</span>]")) {
                    out.push_str(&format!("<a href=\"strong:H{digits}\">H{digits}</a>"));
                    rest = end;
                } else {
                    out.push_str(MARK);
                    rest = tail;
                }
            }
            out.push_str(rest);
            out
        }
        "lsj" => {
            // `<span class="lsj-ref" title="…">Refs 4th c.BC+</span>`: the title holds the references.
            let mut out = String::with_capacity(html.len());
            let mut rest = html;
            const MARK: &str = "<span class=\"lsj-ref\"";
            while let Some(p) = rest.find(MARK) {
                out.push_str(&rest[..p]);
                let tail = &rest[p..];
                let Some(end) = tail.find('>') else {
                    rest = "";
                    break;
                };
                let title = attr(&tail[..=end], "title").unwrap_or_default();
                let body = &tail[end + 1..];
                let close = body.find("</span>").map_or(body.len(), |c| c + "</span>".len());
                out.push_str(&title.replace('<', "&lt;"));
                rest = &body[close..];
            }
            out.push_str(rest);
            out.replace("<br />", "<p>").replace("<br/>", "<p>").replace("<b>__", "<b>")
        }
        _ => {
            let s = html.replace("<a data-osis=\"", "<a href=\"osis:");
            rewrite_tags(&s, "<div data-n=\"", |tag| match attr(tag, "data-n").filter(|n| !n.trim().is_empty()) {
                Some(n) => format!("<div><b>{}</b> ", n.replace('<', "&lt;")),
                None => "<div>".into(),
            })
        }
    }
}

/// The top-level `<blockquote>` of a BDB root article that holds the sub-article of `number`.
/// One pass over the tags (linear also on hostile HTML).
pub fn bdb_part(html: &str, number: i64) -> Option<&str> {
    const OPEN: &str = "<blockquote";
    const CLOSE: &str = "</blockquote>";
    let at = html.find(&format!("strongs-number\">{number}<"))?;
    let (mut depth, mut start) = (0usize, None);
    for (i, _) in html.match_indices('<') {
        let tail = &html[i..];
        if tail.starts_with(OPEN) {
            if depth == 0 {
                if i > at {
                    return None;
                }
                start = Some(i);
            }
            depth += 1;
        } else if tail.starts_with(CLOSE) && depth > 0 {
            depth -= 1;
            let end = i + CLOSE.len();
            if depth == 0 {
                match start.take() {
                    Some(s) if s <= at && at < end => return Some(&html[s..end]),
                    _ if end > at => return None,
                    _ => {}
                }
            }
        }
    }
    None
}

fn entry(id: i64, dataset: String, headword: String, translit: Option<String>, html: &str, part_of: Option<i64>) -> FullEntry {
    let (html, part) = match (dataset.as_str(), part_of) {
        ("bdb", Some(n)) => bdb_part(html, n).map_or((html, false), |p| (p, true)),
        _ => (html, false),
    };
    let (blocks, truncated) = html_to_rich(&prepare_html(&dataset, html), &link);
    FullEntry { id, dataset, headword, translit, body: to_json(&blocks), truncated, part }
}

// ---------------------------------------------------------------------------------------------
// Queries

/// Title, licence and attribution as compiled into the program (the plain package's `license`
/// table could be edited).
pub(crate) fn licence(dataset: &str) -> (String, String, String) {
    let d = open::builtin_datasets().into_iter().find(|d| d.dataset == dataset);
    d.map_or_else(|| (dataset.to_string(), String::new(), String::new()), |d| (d.title, d.license, d.attribution))
}

/// Entries of the full lexica for one Strong number. The abridged OSHB BDB only appears when the
/// full BDB has no entry for the number.
pub fn entries_on(c: &Connection, testament: &str, number: i64) -> Result<Vec<DatasetEntries>> {
    let mut out: Vec<DatasetEntries> = Vec::new();
    for dataset in datasets_for(testament) {
        if *dataset == "bdb-oshb" && out.iter().any(|d| d.dataset == "bdb" && !d.entries.is_empty()) {
            continue;
        }
        let mut stmt = c.prepare_cached(&format!(
            "SELECT e.id, e.headword, e.translit, e.html FROM {0}.lex_strong s JOIN {0}.lex_entry e ON e.id = s.entry_id
              WHERE s.testament = ?1 AND s.number = ?2 AND s.dataset = ?3 ORDER BY e.id LIMIT ?4",
            open::SCHEMA
        ))?;
        let rows: Vec<(i64, String, Option<String>, String)> = stmt
            .query_map(params![testament, number, dataset, MAX_ENTRIES as i64 + 1], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
            .collect::<std::result::Result<_, _>>()?;
        let more = rows.len() > MAX_ENTRIES;
        let entries: Vec<FullEntry> =
            rows.into_iter().take(MAX_ENTRIES).map(|(id, h, tr, html)| entry(id, dataset.to_string(), h, tr, &html, Some(number))).collect();
        if entries.is_empty() && *dataset == "bdb-oshb" {
            continue;
        }
        let (title, license, attribution) = licence(dataset);
        out.push(DatasetEntries { dataset: dataset.to_string(), title, license, attribution, entries, more });
    }
    Ok(out)
}

/// One whole entry by id.
pub fn entry_on(c: &Connection, id: i64) -> Result<Option<FullEntry>> {
    let row: Option<(String, String, Option<String>, String)> = c
        .query_row(&format!("SELECT dataset, headword, translit, html FROM {}.lex_entry WHERE id = ?1", open::SCHEMA), [id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
        })
        .optional()?;
    Ok(row.map(|(d, h, tr, html)| entry(id, d, h, tr, &html, None)))
}

/// FTS query of user text: every word as a quoted prefix term (no operators reach FTS5).
fn fts_query(q: &str) -> Option<String> {
    let terms: Vec<String> = open::search_text(q)
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .take(8)
        .map(|w| format!("\"{}\"*", w.replace('"', "")))
        .collect();
    (!terms.is_empty()).then(|| terms.join(" "))
}

/// Search in headwords and texts of the full lexica; a Strong label (`G26`) lists its entries.
pub fn search_on(c: &Connection, query: &str, limit: i64) -> Result<Vec<LexHit>> {
    let limit = limit.clamp(1, MAX_HITS);
    let q = query.trim();
    let ids: Vec<i64> = if let Some((t, n)) = open::parse_strong(q).filter(|_| q.len() <= 7 && q[1..].chars().all(|c| c.is_ascii_digit())) {
        let mut stmt = c.prepare_cached(&format!(
            "SELECT entry_id FROM {}.lex_strong WHERE testament = ?1 AND number = ?2 AND dataset <> 'bdb-oshb' ORDER BY entry_id LIMIT ?3",
            open::SCHEMA
        ))?;
        let rows = stmt.query_map(params![t, n, limit], |r| r.get(0))?;
        rows.collect::<std::result::Result<_, _>>()?
    } else {
        let Some(m) = fts_query(q) else { return Ok(Vec::new()) };
        // Headword hits first (column weights), then the texts.
        let mut stmt = c.prepare_cached(&format!(
            "SELECT rowid FROM {}.lex_fts WHERE lex_fts MATCH ?1 ORDER BY bm25(lex_fts, 20.0, 1.0) LIMIT ?2",
            open::SCHEMA
        ))?;
        let rows = stmt.query_map(params![m, limit], |r| r.get(0))?;
        rows.collect::<std::result::Result<_, _>>()?
    };
    let mut out = Vec::with_capacity(ids.len());
    let mut entry = c.prepare_cached(&format!("SELECT dataset, headword, translit FROM {}.lex_entry WHERE id = ?1", open::SCHEMA))?;
    let mut strongs = c.prepare_cached(&format!("SELECT testament, number FROM {}.lex_strong WHERE entry_id = ?1 ORDER BY number LIMIT 8", open::SCHEMA))?;
    for id in ids {
        let Some((dataset, headword, translit)) = entry.query_row([id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional()? else { continue };
        let labels = strongs
            .query_map([id], |r| Ok(format!("{}{}", if r.get::<_, String>(0)? == "OT" { 'H' } else { 'G' }, r.get::<_, i64>(1)?)))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        out.push(LexHit { id, dataset, headword, translit, strongs: labels });
    }
    Ok(out)
}

fn with_open<T>(store: &ContentStore, f: impl FnOnce(&Connection) -> Result<T>) -> Result<Option<T>> {
    if !store.open_data() {
        return Ok(None);
    }
    store.with(Db::Bible, |c| f(c).map(Some))
}

// ---------------------------------------------------------------------------------------------
// Commands

/// The lexicon commands follow every word the user picks: off the main thread.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| ContentError::Other(e.to_string()))?
}

#[tauri::command]
pub async fn open_lexica(state: State<'_, AppState>, testament: String, number: i64) -> Result<FullLexica> {
    check_testament(&testament)?;
    let store = state.store()?;
    blocking(move || {
        Ok(match with_open(&store, |c| entries_on(c, &testament, number))? {
            Some(datasets) => FullLexica { available: true, datasets },
            None => FullLexica { available: false, datasets: Vec::new() },
        })
    })
    .await
}

#[tauri::command]
pub async fn open_lexicon_entry(state: State<'_, AppState>, id: i64) -> Result<Option<FullEntry>> {
    let store = state.store()?;
    blocking(move || Ok(with_open(&store, |c| entry_on(c, id))?.flatten())).await
}

#[tauri::command]
pub async fn open_lexica_search(state: State<'_, AppState>, query: String, limit: Option<i64>) -> Result<Vec<LexHit>> {
    if query.chars().count() > 200 {
        return Err(ContentError::Other("query too long".into()));
    }
    let store = state.store()?;
    blocking(move || Ok(with_open(&store, |c| search_on(c, &query, limit.unwrap_or(30)))?.unwrap_or_default())).await
}

/// Licences of the open datasets (About).
/// Licences of the open datasets (About), always the texts compiled into the program: for the
/// datasets the installed package lists, else all of them.
pub fn licences_of(store: &ContentStore) -> Vec<open::Dataset> {
    let present: Vec<String> = with_open(store, open::datasets).ok().flatten().unwrap_or_default().into_iter().map(|d| d.dataset).collect();
    let builtin = open::builtin_datasets();
    if present.is_empty() {
        return builtin;
    }
    builtin.into_iter().filter(|d| present.contains(&d.dataset)).collect()
}

#[tauri::command]
pub async fn open_data_licenses(state: State<'_, AppState>) -> Result<Vec<open::Dataset>> {
    // Reads the Bible pool, which a word chart or a hit analysis may hold for a while: on the
    // blocking pool, never on the main thread (where a busy pool froze every window).
    let Ok(store) = state.store() else { return Ok(open::builtin_datasets()) };
    Ok(blocking(move || Ok(licences_of(&store))).await.unwrap_or_else(|_| open::builtin_datasets()))
}
