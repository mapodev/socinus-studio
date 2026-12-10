//! Links between documents and the Markdown mirror (V040 §1–2; `user::links`, `user::mirror`).
//!
//! Link queries are bounded (`links::MAX_RESULTS`, autocomplete ≤ 50) and return the user's own
//! titles and text only. Links themselves are document content: inserting or removing one is a
//! document edit (`user_update_document`, undoable); backlinks are derived from it.
//!
//! The mirror runs in the background after every `user-data-changed` (debounced) and at start;
//! its folder is chosen only in a native dialog the user opens (`mirror_pick_folder`).

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Listener, Manager, Runtime, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use crate::commands::user::CHANGED_EVENT;
use crate::user::links::{self, LinkTarget, LinkedDoc};
use crate::user::mirror::{self, MirrorState, MirrorStatus};
use crate::user::{Result, UserError, UserStore};

// ---- links ------------------------------------------------------------------------------------

/// Documents linking to document `id` ("Linked from").
#[tauri::command]
pub fn links_backlinks(store: State<'_, UserStore>, id: i64) -> Result<Vec<LinkedDoc>> {
    store.with(|c| links::backlinks(c, id))
}

/// The user's documents naming a passage that overlaps the range ("In your notes").
#[tauri::command]
pub fn links_for_passage(store: State<'_, UserStore>, canon_from: i64, canon_to: i64) -> Result<Vec<LinkedDoc>> {
    if canon_from < 1_000_000 || canon_to < canon_from || canon_to > 99_999_999 {
        return Err(UserError::Invalid("invalid Bible passage".into()));
    }
    store.with(|c| links::docs_for_passage(c, canon_from, canon_to))
}

/// Autocomplete of `[[`: documents whose title contains `query` (at most 50).
#[tauri::command]
pub fn links_targets(store: State<'_, UserStore>, query: String, limit: Option<u32>, exclude: Option<i64>) -> Result<Vec<LinkTarget>> {
    let query: String = query.chars().take(links::MAX_KEY).collect();
    store.with(|c| links::targets(c, &query, limit.unwrap_or(10) as usize, exclude))
}

/// The document a title link names, if one exists.
#[tauri::command]
pub fn links_resolve_title(store: State<'_, UserStore>, title: String) -> Result<Option<LinkTarget>> {
    let title: String = title.chars().take(links::MAX_KEY).collect();
    store.with(|c| links::resolve_title(c, &title))
}

// ---- mirror -------------------------------------------------------------------------------------

/// Event after a mirror run (the settings show the status).
pub const MIRROR_EVENT: &str = "mirror-changed";
/// Changes within this time are mirrored in one run.
const DEBOUNCE: Duration = Duration::from_millis(1500);

static WORKER: AtomicBool = AtomicBool::new(false);
static PENDING: AtomicBool = AtomicBool::new(false);

fn data_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf> {
    app.path().app_data_dir().map_err(|e| UserError::Unavailable(e.to_string()))
}

/// One run: mirrors into the configured folder and records the outcome in `mirror.json`.
fn run<R: Runtime>(app: &AppHandle<R>) -> Result<()> {
    let dir = data_dir(app)?;
    let mut st = mirror::load(&dir);
    if !st.config.enabled || st.config.folder.is_none() {
        return Ok(());
    }
    let store = app.try_state::<UserStore>().ok_or_else(|| UserError::Unavailable("user data".into()))?;
    let outcome = store.with(|c| mirror::sync(c, &mut st));
    // Reload the configuration: the user may have changed it meanwhile (only the files and the
    // status are this run's).
    let mut fresh = mirror::load(&dir);
    if fresh.config.folder == st.config.folder {
        fresh.files = st.files;
        fresh.status = match &outcome {
            Ok(_) => st.status,
            Err(e) => MirrorStatus { last_error: Some(e.to_string()), ..fresh.status },
        };
        mirror::save(&dir, &fresh)?;
    }
    let _ = app.emit(MIRROR_EVENT, ());
    outcome.map(|o| {
        if o.written + o.removed > 0 {
            log::info!("markdown mirror: {} written, {} removed", o.written, o.removed);
        }
    })
}

/// Asks for a mirror run soon (debounced); one worker thread at a time.
pub fn poke<R: Runtime>(app: &AppHandle<R>) {
    PENDING.store(true, Ordering::SeqCst);
    if WORKER.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(DEBOUNCE);
            if !PENDING.swap(false, Ordering::SeqCst) {
                break;
            }
            if let Err(e) = run(&app) {
                log::warn!("markdown mirror failed: {e}");
            }
        }
        WORKER.store(false, Ordering::SeqCst);
        // A change that came in just as the worker stopped.
        if PENDING.load(Ordering::SeqCst) {
            poke(&app);
        }
    });
}

/// Follows every change of user data (edits, undo/redo, restores, study packs) and mirrors once
/// at start. Cheap when the mirror is off: `run` returns after reading `mirror.json`.
pub fn install<R: Runtime>(app: &AppHandle<R>) {
    let handle = app.clone();
    app.listen_any(CHANGED_EVENT, move |_| poke(&handle));
    poke(app);
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MirrorView {
    pub enabled: bool,
    pub folder: Option<String>,
    pub studies: bool,
    pub sermons: bool,
    pub status: MirrorStatus,
    /// The folder exists (a USB stick may be unplugged).
    pub folder_ok: bool,
}

fn view(st: &MirrorState) -> MirrorView {
    MirrorView {
        enabled: st.config.enabled,
        folder: st.config.folder.clone(),
        studies: st.config.studies,
        sermons: st.config.sermons,
        status: st.status.clone(),
        folder_ok: st.config.folder.as_deref().map(Path::new).is_some_and(Path::is_dir),
    }
}

#[tauri::command]
pub fn mirror_get(app: AppHandle) -> Result<MirrorView> {
    Ok(view(&mirror::load(&data_dir(&app)?)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MirrorInput {
    pub enabled: bool,
    pub studies: bool,
    pub sermons: bool,
    pub lang: String,
}

fn lang_code(lang: &str) -> String {
    match lang {
        "de" | "pl" => lang.into(),
        _ => "en".into(),
    }
}

/// Switches the mirror on/off and chooses what it includes (on only with a folder).
#[tauri::command]
pub fn mirror_set(app: AppHandle, input: MirrorInput) -> Result<MirrorView> {
    let dir = data_dir(&app)?;
    let mut st = mirror::load(&dir);
    st.config.enabled = input.enabled && st.config.folder.is_some();
    st.config.studies = input.studies;
    st.config.sermons = input.sermons;
    st.config.lang = lang_code(&input.lang);
    mirror::save(&dir, &st)?;
    poke(&app);
    Ok(view(&st))
}

/// Chooses the mirror folder in the native dialog (only ever opened by the user) and switches
/// the mirror on.
#[tauri::command]
pub async fn mirror_pick_folder(app: AppHandle, lang: String) -> Result<Option<MirrorView>> {
    let Some(folder) = app.dialog().file().blocking_pick_folder() else { return Ok(None) };
    let folder = folder.into_path().map_err(|e| UserError::Invalid(e.to_string()))?;
    let dir = data_dir(&app)?;
    let mut st = mirror::load(&dir);
    mirror::set_folder(&mut st, &folder);
    st.config.enabled = true;
    st.config.lang = lang_code(&lang);
    mirror::save(&dir, &st)?;
    poke(&app);
    Ok(Some(view(&st)))
}

/// Mirrors now ("Update now"), waiting for the run.
#[tauri::command]
pub async fn mirror_run_now(app: AppHandle) -> Result<MirrorView> {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || run(&handle)).await.map_err(|e| UserError::Unavailable(e.to_string()))??;
    Ok(view(&mirror::load(&data_dir(&app)?)))
}

/// Opens the mirror folder in the file manager.
#[tauri::command]
pub fn mirror_open_folder(app: AppHandle) -> Result<()> {
    let st = mirror::load(&data_dir(&app)?);
    let folder = st.config.folder.filter(|f| Path::new(f).is_dir()).ok_or_else(|| UserError::Invalid("[mirror:folder-missing]".into()))?;
    app.opener().open_path(folder, None::<&str>).map_err(|e| UserError::Unavailable(e.to_string()))
}
