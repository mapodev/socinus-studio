//! Index, outline, search and references of imported modules (F18). The modules are the user's own
//! data (no guard); every result is bounded. Background indexing reports on `modules://index`.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use parking_lot::Mutex;
use tauri::{Emitter, Manager};

use crate::content::{ContentError, Result};
use crate::modules::explore::{self, Concordance, ImportedHits, OutlineNode};
use crate::modules::indexer::{self, IndexProgress};
use crate::modules::refindex::{self, CitedIn};
use crate::modules;
use crate::AppState;

/// Event of the background indexer (payload [`IndexProgress`]).
pub const INDEX_EVENT: &str = "modules://index";

/// The running background indexer: its cancel flag and last progress.
struct Running {
    cancel: Arc<AtomicBool>,
    last: Arc<Mutex<IndexProgress>>,
}

static RUNNING: Mutex<Option<Running>> = Mutex::new(None);

/// Clears [`RUNNING`] when the indexer thread ends, also when it panics.
struct RunGuard;

impl Drop for RunGuard {
    fn drop(&mut self) {
        *RUNNING.lock() = None;
    }
}

/// Reference editions (versifications) of the content package; `None` while it is not open.
/// Books are never indexed without them (they would be linked with the wrong versification).
/// Read once per content store ([`modules::canon::ref_editions`]); blocking on first use.
fn refs_of(app: &tauri::AppHandle) -> Option<Arc<Vec<modules::canon::RefEdition>>> {
    app.try_state::<AppState>().and_then(|s| s.store().ok()).map(|s| modules::canon::ref_editions(&s))
}

fn unavailable() -> ContentError {
    ContentError::Other("[module:no-refs] the Bible texts are not loaded yet".into())
}

/// Starts indexing `ids` in a background thread unless a run is active; returns the number queued.
/// `full` also rebuilds the full-text indexes ("rebuild all", "rebuild this index").
fn spawn(app: tauri::AppHandle, ids: Vec<i64>, full: bool, refs: Arc<Vec<modules::canon::RefEdition>>) -> usize {
    let mut running = RUNNING.lock();
    if running.is_some() || ids.is_empty() {
        return 0;
    }
    let Some(store) = modules::global() else { return 0 };
    let cancel = Arc::new(AtomicBool::new(false));
    let last = Arc::new(Mutex::new(IndexProgress { phase: "indexing".into(), total: ids.len(), ..IndexProgress::default() }));
    *running = Some(Running { cancel: cancel.clone(), last: last.clone() });
    let n = ids.len();
    let started = std::thread::Builder::new().name("module-indexer".into()).spawn(move || {
        let _guard = RunGuard;
        let emit = |p: IndexProgress| {
            *last.lock() = p.clone();
            let _ = app.emit(INDEX_EVENT, p);
        };
        indexer::run(&store, &ids, Some(&refs), full, &cancel, &emit);
    });
    if started.is_err() {
        *running = None;
        return 0;
    }
    n
}

/// Runs a query off the main thread.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| ContentError::Other(format!("[module:io] {e}")))?
}

/// At start-up: indexes modules imported before the current index version in the background,
/// once the content package (with the reference editions) is open. Waits for it up to five
/// minutes; without it nothing is indexed and the modules stay pending for the next start.
pub fn start_pending(app: &tauri::AppHandle) {
    let app = app.clone();
    let _ = std::thread::Builder::new().name("module-index-start".into()).spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(4));
        let mut refs = refs_of(&app);
        for _ in 0..60 {
            if refs.is_some() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_secs(5));
            refs = refs_of(&app);
        }
        let (Some(refs), Some(store)) = (refs, modules::global()) else {
            log::info!("module indexing postponed: the Bible texts are not loaded");
            return;
        };
        let ids = indexer::pending(&store);
        if !ids.is_empty() {
            log::info!("indexing {} modules in the background", ids.len());
            spawn(app, ids, false, refs);
        }
    });
}

/// Rebuilds every index of every module (`all`), or indexes those still on an older version.
/// Off the main thread: the reference editions and the pending list read the Bible package and
/// open every module file.
#[tauri::command]
pub async fn modules_index_start(app: tauri::AppHandle, all: bool) -> Result<usize> {
    blocking(move || {
        let store = modules::store()?;
        let refs = refs_of(&app).ok_or_else(unavailable)?;
        let ids = if all { store.list().into_iter().map(|m| m.id).collect() } else { indexer::pending(&store) };
        Ok(spawn(app, ids, all, refs))
    })
    .await
}

/// Stops the background indexer (between two sections of the module it is working on).
#[tauri::command]
pub fn modules_index_cancel() {
    if let Some(r) = RUNNING.lock().as_ref() {
        r.cancel.store(true, Ordering::Relaxed);
    }
}

/// Progress of the background indexer (`None` when idle).
#[tauri::command]
pub fn modules_index_status() -> Option<IndexProgress> {
    RUNNING.lock().as_ref().map(|r| r.last.lock().clone())
}

/// Rebuilds every index of one module ("Index neu aufbauen") as a background run with progress
/// and stop, like "rebuild all". Fails while another run is active.
#[tauri::command]
pub async fn modules_index_one(app: tauri::AppHandle, id: i64) -> Result<usize> {
    blocking(move || {
        let store = modules::store()?;
        if store.info(id).is_none() {
            return Err(ContentError::Other("[module:not-found] module not installed".into()));
        }
        let refs = refs_of(&app).ok_or_else(unavailable)?;
        match spawn(app, vec![id], true, refs) {
            0 => Err(ContentError::Other("[module:busy] indexing is running".into())),
            n => Ok(n),
        }
    })
    .await
}

#[tauri::command]
pub async fn modules_outline(id: i64, lang: Option<String>) -> Result<Vec<OutlineNode>> {
    let store = modules::store()?;
    blocking(move || explore::outline(&store, id, lang.as_deref().unwrap_or("en"))).await
}

#[tauri::command]
pub async fn modules_search_all(query: String, id: Option<i64>, limit: Option<usize>) -> Result<ImportedHits> {
    if query.chars().count() > 200 {
        return Ok(ImportedHits { entries: vec![], verses: vec![], ms: 0 });
    }
    let store = modules::store()?;
    blocking(move || Ok(explore::search_all(&store, &query, id, limit.unwrap_or(80)))).await
}

#[tauri::command]
pub async fn modules_concordance(id: i64, word: String, limit: Option<usize>) -> Result<Concordance> {
    if word.chars().count() > 60 {
        return Err(ContentError::Other("[module:limit] word too long".into()));
    }
    let store = modules::store()?;
    blocking(move || explore::concordance(&store, id, &word, limit.unwrap_or(200))).await
}

/// Places in imported books citing a verse ("Cited in your imported books").
#[tauri::command]
pub async fn modules_cited_in(canon_id: i64, limit: Option<usize>) -> Result<Vec<CitedIn>> {
    let store = modules::store()?;
    blocking(move || Ok(refindex::cited_in(&store, canon_id, limit.unwrap_or(40)))).await
}
