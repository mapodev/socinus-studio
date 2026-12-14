//! Study views over the open data package (V040 features 7–10, `content::open_study`): the Bible
//! atlas, the Gospel synopsis and the Samuel/Kings ↔ Chronicles parallels, Nave's Topical Bible and
//! the OT quotations in the NT. The data is free (CC BY 4.0, CC0, public domain); still every
//! command is bounded (one place, one topic, one passage, or a fixed small table). Bible text for
//! the columns of the synopsis and the quotations comes through `lookup_verses`, which charges the
//! read guard for protected editions.

use std::sync::Arc;

use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;
use tauri::State;

use crate::content::open::SCHEMA;
use crate::content::open_study::MAX_SPAN_KEY;
use crate::content::{ContentError, ContentStore, Db, Result};
use crate::AppState;

pub mod atlas;
pub mod harmony;
pub mod nave;

/// Rail summary: places, topics shown by name at most.
pub const RAIL_MAX: usize = 8;

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| ContentError::Other(e.to_string()))?
}

fn has_table(c: &Connection, name: &str) -> Result<bool> {
    Ok(c.query_row(&format!("SELECT count(*) FROM {SCHEMA}.sqlite_master WHERE type = 'table' AND name = ?1"), [name], |r| r.get::<_, i64>(0))? > 0)
}

/// Runs `f` on a Bible connection when the open package with `table` is installed (else `None`:
/// a package built before 0.4.0's study datasets, or no package at all).
pub fn with_study<T>(store: &ContentStore, table: &str, f: impl FnOnce(&Connection) -> Result<T>) -> Result<Option<T>> {
    if !store.open_data() {
        return Ok(None);
    }
    store.with(Db::Bible, |c| if has_table(c, table)? { f(c).map(Some) } else { Ok(None) })
}

/// Longest reference span of the study tables (lower bound of the overlap queries).
pub fn max_span(c: &Connection) -> Result<i64> {
    let v: Option<String> = c.query_row(&format!("SELECT value FROM {SCHEMA}.meta WHERE key = ?1"), [MAX_SPAN_KEY], |r| r.get(0)).optional()?;
    Ok(v.and_then(|s| s.parse().ok()).unwrap_or(1_000_000))
}

/// Canon range check of a request (`from ≤ to`, both real verse positions).
pub fn check_range(from: i64, to: i64) -> Result<(i64, i64)> {
    let (a, b) = (from.min(to), from.max(to));
    if a < 1_000_000 || b > 67_000_000 {
        return Err(ContentError::Other("passage out of range".into()));
    }
    Ok((a, b))
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NamedRef {
    pub id: String,
    pub name: String,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct StudyLinks {
    /// The open package with the study datasets is installed.
    pub available: bool,
    pub places: Vec<NamedRef>,
    pub places_total: usize,
    pub sections: Vec<harmony::SectionHit>,
    pub topics: Vec<nave::TopicHit>,
    pub topics_total: usize,
    pub quotes: Vec<harmony::Quote>,
}

/// What the study views know about one verse (context rail).
pub fn links_in(store: &ContentStore, canon_id: i64) -> Result<StudyLinks> {
    let (from, to) = check_range(canon_id, canon_id)?;
    let places = with_study(store, "geo_place", |c| atlas::places_at(c, from, to))?;
    let sections = with_study(store, "harmony_section", |c| harmony::sections_at(c, from, to))?;
    let topics = with_study(store, "nave_topic", |c| nave::topics_at(c, from, to, nave::MAX_AT))?;
    let quotes = with_study(store, "ot_quote", |c| harmony::quotes_in(c, Some((from, to))))?;
    let available = places.is_some() || sections.is_some() || topics.is_some() || quotes.is_some();
    let places = places.unwrap_or_default();
    let topics = topics.unwrap_or_default();
    Ok(StudyLinks {
        available,
        places_total: places.len(),
        places: places.into_iter().take(RAIL_MAX).map(|p| NamedRef { id: p.id, name: p.name }).collect(),
        sections: sections.unwrap_or_default(),
        topics_total: topics.len(),
        topics: topics.into_iter().take(RAIL_MAX).collect(),
        quotes: quotes.unwrap_or_default(),
    })
}

fn store(state: &State<'_, AppState>) -> Result<Arc<ContentStore>> {
    state.store()
}

// ---------------------------------------------------------------------------------------------
// Commands

#[tauri::command]
pub async fn study_links(state: State<'_, AppState>, canon_id: i64) -> Result<StudyLinks> {
    let store = store(&state)?;
    blocking(move || links_in(&store, canon_id)).await
}

#[tauri::command]
pub async fn atlas_map(state: State<'_, AppState>) -> Result<atlas::AtlasMap> {
    let store = store(&state)?;
    blocking(move || Ok(with_study(&store, "geo_place", atlas::map_in)?.unwrap_or_default())).await
}

/// The Socinian places in the UI language (the only part of the atlas that depends on it).
#[tauri::command]
pub async fn atlas_socinian(state: State<'_, AppState>, lang: String) -> Result<Vec<atlas::SocinianPlace>> {
    let store = store(&state)?;
    blocking(move || Ok(with_study(&store, "geo_place", |c| atlas::socinian_in(c, &lang))?.unwrap_or_default())).await
}

#[tauri::command]
pub async fn atlas_place(state: State<'_, AppState>, id: String) -> Result<Option<atlas::PlaceDetail>> {
    let store = store(&state)?;
    blocking(move || Ok(with_study(&store, "geo_place", |c| atlas::place_in(c, &id))?.flatten())).await
}

#[tauri::command]
pub async fn atlas_places_at(state: State<'_, AppState>, canon_from: i64, canon_to: i64) -> Result<Vec<atlas::PlaceHit>> {
    let store = store(&state)?;
    let (from, to) = check_range(canon_from, canon_to)?;
    blocking(move || Ok(with_study(&store, "geo_place", |c| atlas::places_at(c, from, to))?.unwrap_or_default())).await
}

#[tauri::command]
pub async fn harmony_sections(state: State<'_, AppState>, harmony: String) -> Result<Vec<harmony::Section>> {
    let store = store(&state)?;
    blocking(move || Ok(with_study(&store, "harmony_section", |c| harmony::sections_in(c, &harmony))?.unwrap_or_default())).await
}

#[tauri::command]
pub async fn ot_quotes(state: State<'_, AppState>, canon_from: Option<i64>, canon_to: Option<i64>) -> Result<Vec<harmony::Quote>> {
    let store = store(&state)?;
    let range = match (canon_from, canon_to) {
        (Some(a), Some(b)) => Some(check_range(a, b)?),
        _ => None,
    };
    blocking(move || Ok(with_study(&store, "ot_quote", |c| harmony::quotes_in(c, range))?.unwrap_or_default())).await
}

#[tauri::command]
pub async fn nave_search(state: State<'_, AppState>, query: String, limit: Option<i64>) -> Result<Vec<nave::TopicHit>> {
    if query.chars().count() > 100 {
        return Err(ContentError::Other("query too long".into()));
    }
    let store = store(&state)?;
    blocking(move || Ok(with_study(&store, "nave_topic", |c| nave::search_in(c, &query, limit.unwrap_or(30)))?.unwrap_or_default())).await
}

#[tauri::command]
pub async fn nave_topic(state: State<'_, AppState>, id: i64, ui_lang: String) -> Result<Option<nave::Topic>> {
    let store = store(&state)?;
    blocking(move || Ok(with_study(&store, "nave_topic", |c| nave::topic_in(c, id, &ui_lang))?.flatten())).await
}

#[tauri::command]
pub async fn nave_topics_at(state: State<'_, AppState>, canon_from: i64, canon_to: i64) -> Result<Vec<nave::TopicHit>> {
    let store = store(&state)?;
    let (from, to) = check_range(canon_from, canon_to)?;
    blocking(move || Ok(with_study(&store, "nave_topic", |c| nave::topics_at(c, from, to, nave::MAX_AT))?.unwrap_or_default())).await
}

/// `canon_from BETWEEN from - span AND to AND canon_to >= from` on `table`: the rows whose range
/// overlaps [from, to] (bounded by the longest stored span, so the index is used).
pub fn overlap_where(prefix: &str) -> String {
    format!("{prefix}canon_from BETWEEN ?1 - ?3 AND ?2 AND {prefix}canon_to >= ?1")
}

/// Parameters of [`overlap_where`].
pub fn overlap_params(c: &Connection, from: i64, to: i64) -> Result<[i64; 3]> {
    Ok([from, to, max_span(c)?])
}

#[cfg(test)]
mod tests;
