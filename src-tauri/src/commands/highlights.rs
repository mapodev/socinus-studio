//! Highlights overview commands (V030-PLAN F2): filtered pages, counts, colour names, bulk recolour
//! and delete. Every write is one undoable action (area `highlights`). Lists return anchors and
//! work/section titles only, never passage text (previews go through `user_resolve_quotes`).

use std::collections::HashMap;

use rusqlite::OptionalExtension;
use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::commands::undo::undoable;
use crate::content::{ContentStore, Db};
use crate::user::highlights::{self, Filter, Label, WorkCount};
use crate::user::model::Highlight;
use crate::user::undo::Act;
use crate::user::{Anchor, Result, UserError, UserStore};
use crate::AppState;

const AREA: &str = "highlights";

/// Where a work highlight sits (titles from the library; `None` when the content lacks it).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkPlace {
    pub work_id: i64,
    pub title: String,
    pub author: Option<String>,
    pub section_id: i64,
    pub section_title: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HighlightRow {
    #[serde(flatten)]
    pub highlight: Highlight,
    pub place: Option<WorkPlace>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HighlightPage {
    pub items: Vec<HighlightRow>,
    pub total: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkEntry {
    #[serde(flatten)]
    pub count: WorkCount,
    pub work_id: Option<i64>,
    pub title: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HighlightCounts {
    pub colors: Vec<highlights::ColorCount>,
    pub bible: i64,
    pub work: i64,
    pub books: Vec<highlights::BookCount>,
    pub works: Vec<WorkEntry>,
}

fn place(store: &ContentStore, slug: &str, lang: &str, block_id: i64) -> Option<WorkPlace> {
    store
        .with(Db::Library, |c| {
            Ok(c.query_row(
                "SELECT w.id, w.title, w.author, s.id, s.title FROM work w JOIN section s ON s.work_id = w.id JOIN block b ON b.section_id = s.id
                  WHERE w.slug = ?1 AND w.lang = ?2 AND b.id = ?3",
                rusqlite::params![slug, lang, block_id],
                |r| Ok(WorkPlace { work_id: r.get(0)?, title: r.get(1)?, author: r.get(2)?, section_id: r.get(3)?, section_title: r.get(4)? }),
            )
            .optional()?)
        })
        .ok()
        .flatten()
}

fn work_title(store: &ContentStore, slug: &str, lang: &str) -> Option<(i64, String)> {
    store
        .with(Db::Library, |c| {
            Ok(c.query_row("SELECT id, title FROM work WHERE slug = ?1 AND lang = ?2", rusqlite::params![slug, lang], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()?)
        })
        .ok()
        .flatten()
}

#[tauri::command]
pub async fn highlights_list(app: AppHandle, state: State<'_, AppState>, filter: Filter, offset: u32, limit: u32) -> Result<HighlightPage> {
    let content = state.store().ok();
    crate::commands::user::blocking(move || {
        let store = user_store(&app)?;
        highlights_list_in(&store, content, &filter, offset, limit)
    })
    .await
}

/// The user store, from a blocking task (commands there hold an `AppHandle`, not a `State`).
fn user_store(app: &AppHandle) -> Result<tauri::State<'_, UserStore>> {
    app.try_state::<UserStore>().ok_or_else(|| UserError::Unavailable("user data".into()))
}

fn highlights_list_in(store: &UserStore, content: Option<std::sync::Arc<ContentStore>>, filter: &Filter, offset: u32, limit: u32) -> Result<HighlightPage> {
    let page = store.with(|c| highlights::list(c, filter, offset, limit))?;
    let mut places: HashMap<(String, String, i64), Option<WorkPlace>> = HashMap::new();
    let items = page
        .items
        .into_iter()
        .map(|h| {
            let place = match (&h.anchor, &content) {
                (Anchor::Work { work_slug, lang, block_id, .. }, Some(cs)) => places
                    .entry((work_slug.clone(), lang.clone(), *block_id))
                    .or_insert_with(|| place(cs, work_slug, lang, *block_id))
                    .clone(),
                _ => None,
            };
            HighlightRow { highlight: h, place }
        })
        .collect();
    Ok(HighlightPage { items, total: page.total })
}

#[tauri::command]
pub async fn highlights_counts(app: AppHandle, state: State<'_, AppState>, filter: Filter) -> Result<HighlightCounts> {
    let content = state.store().ok();
    crate::commands::user::blocking(move || {
        let store = user_store(&app)?;
        highlights_counts_in(&store, content, &filter)
    })
    .await
}

fn highlights_counts_in(store: &UserStore, content: Option<std::sync::Arc<ContentStore>>, filter: &Filter) -> Result<HighlightCounts> {
    let n = store.with(|c| highlights::counts(c, filter))?;
    let works = n
        .works
        .into_iter()
        .map(|w| {
            let found = content.as_deref().and_then(|cs| work_title(cs, &w.work_slug, &w.lang));
            WorkEntry { work_id: found.as_ref().map(|f| f.0), title: found.map(|f| f.1), count: w }
        })
        .collect();
    Ok(HighlightCounts { colors: n.colors, bible: n.bible, work: n.work, books: n.books, works })
}

#[tauri::command]
pub fn highlight_labels(store: State<'_, UserStore>) -> Result<Vec<Label>> {
    store.with(|c| highlights::labels(c))
}

#[tauri::command]
pub fn highlight_label_set(app: AppHandle, store: State<'_, UserStore>, color: String, name: String) -> Result<bool> {
    let act = Act::new("undo.highlights.label").arg("color", color.clone()).arg("name", name.trim().to_string());
    undoable(&app, &store, AREA, act, |tx| highlights::set_label(tx, &color, &name))
}

#[tauri::command]
pub fn highlights_recolor(app: AppHandle, store: State<'_, UserStore>, ids: Vec<i64>, color: Option<String>, style: Option<String>) -> Result<usize> {
    // The undo label counts the rows that really change; nothing to change records nothing.
    let n = store.with(|c| highlights::affected(c, &ids, color.as_deref(), style.as_deref()))?;
    if n == 0 {
        return Ok(0);
    }
    let act = Act::new("undo.highlights.recolor").arg("n", n);
    undoable(&app, &store, AREA, act, |tx| highlights::recolor(tx, &ids, color.as_deref(), style.as_deref()))
}

#[tauri::command]
pub fn highlights_delete(app: AppHandle, store: State<'_, UserStore>, ids: Vec<i64>) -> Result<usize> {
    let n = store.with(|c| highlights::affected(c, &ids, None, None))?;
    if n == 0 {
        return Ok(0);
    }
    let act = Act::new("undo.highlights.delete").arg("n", n);
    undoable(&app, &store, AREA, act, |tx| highlights::delete(tx, &ids))
}
