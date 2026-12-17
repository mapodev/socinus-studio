//! Reading progress and coverage (FEATURES A2): commands for `user::reading`.
//!
//! Manual changes (mark, unmark, reset, the imports, counting reading plans) are undoable actions
//! in area `reading`; automatic marks of the readers are not journaled (like history visits) and
//! only announce the change. Reads are bounded (`reading::coverage`). Work sections are resolved
//! from the library by id to `(work slug, language, section slug)`; only titles leave the library.

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::commands::undo::{emit_change, undoable, Change};
use crate::commands::user::blocking;
use crate::content::Db;
use crate::user::reading::{self, ChapterRef, Coverage, Imported, PlanDayChapters, Query, Source};
use crate::user::undo::Act;
use crate::user::{now_ms, Result, UserError, UserStore};
use crate::AppState;

const AREA: &str = "reading";

async fn on_store<T: Send + 'static>(app: AppHandle, f: impl FnOnce(&AppHandle, &UserStore) -> Result<T> + Send + 'static) -> Result<T> {
    blocking(move || f(&app, &app.state::<UserStore>())).await
}

/// A work of the coverage with its title in the library (if this content package has it).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkView {
    #[serde(flatten)]
    pub stat: reading::WorkStat,
    pub work_id: Option<i64>,
    pub title: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoverageView {
    #[serde(flatten)]
    pub coverage: Coverage,
    pub works: Vec<WorkView>,
    /// Reading progress records of the phone in the sync mirror (offered for import).
    pub synced: i64,
}

/// Titles and ids of the works (catalogue data only); `None` where the package lacks the work.
fn work_titles(app: &AppHandle, works: &[reading::WorkStat]) -> Vec<(Option<i64>, Option<String>)> {
    let Some(store) = app.try_state::<AppState>().and_then(|s| s.store().ok()) else {
        return works.iter().map(|_| (None, None)).collect();
    };
    works
        .iter()
        .map(|w| {
            store
                .with(Db::Library, |c| {
                    Ok(rusqlite::OptionalExtension::optional(c.query_row(
                        "SELECT id, title FROM work WHERE slug = ?1 AND lang = ?2",
                        rusqlite::params![w.work, w.lang],
                        |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
                    ))?)
                })
                .ok()
                .flatten()
                .map_or((None, None), |(id, t)| (Some(id), Some(t)))
        })
        .collect()
}

#[tauri::command]
pub async fn reading_coverage(app: AppHandle, query: Query) -> Result<CoverageView> {
    let (coverage, synced) = on_store(app.clone(), move |_, store| {
        store.with(|c| Ok((reading::coverage(c, &query, now_ms())?, reading::mirror_count(c)?)))
    })
    .await?;
    let titles = work_titles(&app, &coverage.works);
    let works = coverage.works.iter().cloned().zip(titles).map(|(stat, (work_id, title))| WorkView { stat, work_id, title }).collect();
    Ok(CoverageView { coverage, works, synced })
}

/// Marks chapters as read now (one undo step).
#[tauri::command]
pub async fn reading_mark(app: AppHandle, chapters: Vec<ChapterRef>, version: Option<String>) -> Result<usize> {
    on_store(app, move |app, store| {
        let n = reading::chapter_set(&chapters)?.len();
        undoable(app, store, AREA, Act::new("undo.reading.mark").arg("n", n), |tx| reading::mark(tx, &chapters, version.as_deref(), now_ms()))
    })
    .await
}

/// Removes every reading of the chapters (one undo step).
#[tauri::command]
pub async fn reading_unmark(app: AppHandle, chapters: Vec<ChapterRef>) -> Result<usize> {
    on_store(app, move |app, store| {
        let n = reading::chapter_set(&chapters)?.len();
        undoable(app, store, AREA, Act::new("undo.reading.unmark").arg("n", n), |tx| reading::unmark(tx, &chapters))
    })
    .await
}

/// Automatic mark of the Bible reader (not journaled; at most one per chapter in 12 hours).
#[tauri::command]
pub async fn reading_auto(app: AppHandle, book: i64, chapter: i64, version: Option<String>) -> Result<bool> {
    on_store(app, move |app, store| {
        // An edition that is no valid code is dropped, the reading still counts.
        let version = version.filter(|v| reading::check_version(v).is_ok());
        let added = store.with(|c| reading::auto(c, ChapterRef { book, chapter }, version.as_deref(), now_ms()))?;
        if added {
            emit_change(app, &Change::area(AREA));
        }
        Ok(added)
    })
    .await
}

/// `(work slug, language, section slug)` of a section of the library.
fn section_key(app: &AppHandle, work_id: i64, section_id: i64) -> Result<(String, String, String)> {
    let store = app.state::<AppState>().store()?;
    let key = store.with(Db::Library, |c| {
        Ok(rusqlite::OptionalExtension::optional(c.query_row(
            "SELECT w.slug, w.lang, s.slug FROM section s JOIN work w ON w.id = s.work_id WHERE s.id = ?1 AND w.id = ?2",
            rusqlite::params![section_id, work_id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?)),
        ))?)
    })?;
    match key {
        Some((w, l, Some(s))) => Ok((w, l, s)),
        _ => Err(UserError::NotFound),
    }
}

/// Automatic mark of the work reader (not journaled; at most one per section in 12 hours).
#[tauri::command]
pub async fn reading_section_auto(app: AppHandle, work_id: i64, section_id: i64) -> Result<bool> {
    on_store(app, move |app, store| {
        let (w, l, s) = section_key(app, work_id, section_id)?;
        let added = store.with(|c| reading::mark_section(c, &w, &l, &s, Source::Auto, now_ms()))?;
        if added {
            emit_change(app, &Change::area(AREA));
        }
        Ok(added)
    })
    .await
}

/// Removes the readings of every section of a work (one undo step).
#[tauri::command]
pub async fn reading_work_unmark(app: AppHandle, work: String, lang: String) -> Result<usize> {
    on_store(app, move |app, store| {
        reading::check_section(&work, &lang, "x")?;
        undoable(app, store, AREA, Act::new("undo.reading.unmarkWork"), |tx| reading::unmark_work(tx, &work, &lang))
    })
    .await
}

/// Counts reading plan days ticked before (once; one undo step).
#[tauri::command]
pub async fn reading_count_plans(app: AppHandle, days: Vec<PlanDayChapters>) -> Result<usize> {
    on_store(app, move |app, store| undoable(app, store, AREA, Act::new("undo.reading.plans"), |tx| reading::count_plans(tx, &days))).await
}

/// Imports the phone's reading progress from the sync mirror (one undo step).
#[tauri::command]
pub async fn reading_import_synced(app: AppHandle) -> Result<Imported> {
    on_store(app, move |app, store| {
        undoable(app, store, AREA, Act::new("undo.reading.import"), |tx| {
            let (entries, bad) = reading::from_mirror(tx)?;
            let mut n = reading::import(tx, &entries)?;
            n.skipped += bad;
            Ok(n)
        })
    })
    .await
}

/// Removes all reading progress (the UI asks first; one undo step).
#[tauri::command]
pub async fn reading_reset(app: AppHandle) -> Result<usize> {
    on_store(app, move |app, store| undoable(app, store, AREA, Act::new("undo.reading.reset"), |tx| reading::reset(tx))).await
}
