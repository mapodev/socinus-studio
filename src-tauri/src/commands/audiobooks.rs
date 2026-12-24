//! Audiobooks (ADR 0011, plan 1.0.0 AB1): import (pick → stage → preview → commit or discard),
//! the library (list, details, delete), covers, bookmarks and the bundled catalogue; the player
//! (AB2: play, pause, seek, skip, chapters, speed, sleep timer, stop, state); the listening
//! statistics and the places of other devices (AB4: offers to continue there).
//!
//! The UI cannot name an arbitrary file or folder: `audiobooks_stage` reads a path only if the user
//! chose it in a dialog Rust shows or dropped it onto a workspace window in this run
//! (`commands::approved`, ADR 0009). Audiobooks are the user's own data, so no content guard
//! applies; every result is still bounded (`user::audiobooks` limits). Every command is `async` and
//! works on the blocking pool: the user store waits for its mutex, the import reads large files.

use std::path::PathBuf;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::DialogExt;

use crate::audiobooks::catalog::Catalog;
use crate::audiobooks::listening::{Calendar, LocalCalendar};
use crate::audiobooks::stats::{self, Stats, View};
use crate::audiobooks::sync::{self, Offer};
use crate::audiobooks::import::{self, Choice, CommitResult, Progress, StageResult};
use crate::audiobooks::media_keys::Action;
use crate::audiobooks::player::sleep::SleepOption;
use crate::audiobooks::player::{self, Player, Snapshot};
use crate::commands::approved;
use crate::commands::undo::{emit_change, Change};
use crate::commands::user::blocking;
use crate::user::audiobooks::{self as db, Bookmark, BookRow, ChapterRow, PartRow};
use crate::user::{Result, UserError, UserStore};

/// Area of the `user-data-changed` event.
const AREA: &str = "audiobooks";
/// Event name of import progress (payload `audiobooks::import::Progress`).
pub const PROGRESS_EVENT: &str = "audiobooks://progress";
/// Most paths one stage takes (files and folders the user chose or dropped at once).
const MAX_PATHS: usize = 200;
/// Extensions the file dialog offers (the import itself goes by content).
const EXTENSIONS: [&str; 12] = ["m4b", "m4a", "mp4", "mp3", "flac", "ogg", "oga", "opus", "wav", "mka", "webm", "zip"];

async fn on_store<T: Send + 'static>(app: AppHandle, f: impl FnOnce(&AppHandle, &UserStore) -> Result<T> + Send + 'static) -> Result<T> {
    blocking(move || f(&app, &app.state::<UserStore>())).await
}

/// The audiobook store under the app data folder.
fn root(app: &AppHandle) -> Result<PathBuf> {
    Ok(app.path().app_data_dir().map_err(|e| UserError::Unavailable(e.to_string()))?.join(import::DIR_NAME))
}

fn changed(app: &AppHandle) {
    emit_change(app, &Change::area(AREA));
}

fn is_audiobook_file(path: &std::path::Path) -> bool {
    path.extension().and_then(|e| e.to_str()).is_some_and(|e| EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
}

fn picked(paths: Vec<tauri_plugin_dialog::FilePath>) -> Result<Vec<String>> {
    let paths = paths.into_iter().map(|f| f.into_path().map_err(|e| UserError::Invalid(format!("[audiobook:pick] {e}")))).collect::<Result<Vec<_>>>()?;
    approved::approve(&paths);
    Ok(paths.into_iter().map(|p| p.to_string_lossy().into_owned()).collect())
}

/// Open dialog for audiobook files and ZIP archives (several allowed), shown by Rust; `None` if
/// cancelled. `hint`: a file to choose again (the dialog opens in its folder).
#[tauri::command]
pub async fn audiobooks_pick_files(app: AppHandle, hint: Option<String>) -> Result<Option<Vec<String>>> {
    blocking(move || {
        let dialog = approved::start_at(app.dialog().file(), hint.as_deref(), is_audiobook_file).add_filter("Audiobooks", &EXTENSIONS);
        let Some(files) = dialog.blocking_pick_files() else { return Ok(None) };
        picked(files).map(Some)
    })
    .await
}

/// Folder dialog (a folder of MP3 files, an unpacked download), shown by Rust; `None` if cancelled.
#[tauri::command]
pub async fn audiobooks_pick_folder(app: AppHandle) -> Result<Option<String>> {
    blocking(move || {
        let Some(folder) = app.dialog().file().blocking_pick_folder() else { return Ok(None) };
        Ok(picked(vec![folder])?.pop())
    })
    .await
}

/// Reads the files, folders and archives the user chose or dropped and returns the preview: the
/// books found (recognised, keyed, planned against the library), what was refused and why.
#[tauri::command]
pub async fn audiobooks_stage(app: AppHandle, paths: Vec<String>) -> Result<StageResult> {
    if paths.is_empty() || paths.len() > MAX_PATHS {
        return Err(UserError::Invalid("[audiobook:invalid] choose between 1 and 200 files or folders".into()));
    }
    on_store(app, move |app, store| {
        let mut chosen = Vec::with_capacity(paths.len());
        for p in &paths {
            let path = if crate::shots::enabled() { Some(PathBuf::from(p)) } else { approved::lookup(p, |_| true) };
            chosen.push(path.ok_or_else(|| UserError::Invalid("[audiobook:pick] choose the files again (open them or drop them onto the window)".into()))?);
        }
        let library = store.with(|c| db::library_index(c))?;
        let root = root(app)?;
        let emit = |p: Progress| {
            let _ = app.emit(PROGRESS_EVENT, p);
        };
        import::stage(&root, &chosen, &library, crate::sandbox::active(), &emit)
    })
    .await
}

/// A small JPEG of a staged book's cover (empty when the cover is the catalogue's or missing).
#[tauri::command]
pub async fn audiobooks_staged_cover(token: String, index: usize) -> Result<tauri::ipc::Response> {
    blocking(move || Ok(tauri::ipc::Response::new(import::staged_cover(&token, index).unwrap_or_default()))).await
}

/// Imports the staged books as the user decided (add, replace, skip; delivery; keep in place).
#[tauri::command]
pub async fn audiobooks_commit(app: AppHandle, token: String, choices: Vec<Choice>) -> Result<CommitResult> {
    on_store(app, move |app, store| {
        let root = root(app)?;
        let emit = |p: Progress| {
            let _ = app.emit(PROGRESS_EVENT, p);
        };
        // A book being replaced stops playing first and is not loaded until its new files are in:
        // its position is saved on the old files and converted with them, and no decoder holds a
        // file that goes.
        let player = app.state::<Player>();
        let _held = import::replace_targets(&token, &choices).iter().map(|id| player.hold(id)).collect::<Result<Vec<_>>>()?;
        let result = import::commit(&root, store, &token, &choices, &emit)?;
        // AB4: the chapter table of each imported cut is kept (positions of that cut still convert
        // after a replace); bookmarks of a book deleted here before come back from the sync, and
        // those of a restored backup that waited for the book are placed
        for id in result.added.iter().chain(&result.replaced) {
            let r = store.with(|c| {
                crate::audiobooks::sync::remember_cut(c, id)?;
                crate::audiobooks::sync::reattach(c, id)?;
                crate::audiobooks::backup::place_pending(c, id)
            });
            if let Err(e) = r {
                log::warn!("audiobook {id}: sync data not updated after the import: {e}");
            }
        }
        if !result.added.is_empty() || !result.replaced.is_empty() {
            changed(app);
        }
        Ok(result)
    })
    .await
}

/// Drops a staged import and its unpacked files.
#[tauri::command]
pub async fn audiobooks_discard(app: AppHandle, token: String) -> Result<()> {
    blocking(move || {
        import::discard(&root(&app)?, &token);
        Ok(())
    })
    .await
}

/// A book of the library with whether its files are all there.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookItem {
    #[serde(flatten)]
    pub book: BookRow,
    /// A part file is gone (moved or deleted outside Studio): the book cannot play.
    pub missing: bool,
}

fn missing_parts(root: &std::path::Path, id: &str, parts: &[PartRow]) -> Vec<u32> {
    parts.iter().filter(|p| !import::part_path(root, id, &p.location, p.stored).is_file()).map(|p| p.part_no).collect()
}

/// The library: every book, the last played first.
#[tauri::command]
pub async fn audiobooks_list(app: AppHandle) -> Result<Vec<BookItem>> {
    on_store(app, |app, store| {
        let root = root(app)?;
        let (books, parts) = store.with(|c| {
            let books = db::list(c)?;
            let parts = books.iter().map(|b| db::parts_of(c, &b.id)).collect::<Result<Vec<_>>>()?;
            Ok((books, parts))
        })?;
        Ok(books.into_iter().zip(parts).map(|(book, parts)| BookItem { missing: !missing_parts(&root, &book.id, &parts).is_empty(), book }).collect())
    })
    .await
}

/// A part as the book page shows it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PartItem {
    #[serde(flatten)]
    pub part: PartRow,
    pub missing: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookDetail {
    #[serde(flatten)]
    pub book: BookRow,
    pub parts: Vec<PartItem>,
    pub chapters: Vec<ChapterRow>,
    pub bookmarks: Vec<Bookmark>,
}

/// One book with its parts, chapters and bookmarks.
#[tauri::command]
pub async fn audiobook_get(app: AppHandle, id: String) -> Result<BookDetail> {
    on_store(app, move |app, store| {
        let root = root(app)?;
        let (book, parts, chapters, bookmarks) = store.with(|c| Ok((db::get(c, &id)?, db::parts_of(c, &id)?, db::chapters_of(c, &id)?, db::bookmarks(c, &id)?)))?;
        let missing = missing_parts(&root, &id, &parts);
        let parts = parts.into_iter().map(|part| PartItem { missing: missing.contains(&part.part_no), part }).collect();
        Ok(BookDetail { book, parts, chapters, bookmarks })
    })
    .await
}

/// Deletes a book: its entry, bookmarks and the files copied into the store (files kept in place
/// stay; the listening statistics stay).
#[tauri::command]
pub async fn audiobook_delete(app: AppHandle, id: String) -> Result<()> {
    on_store(app, move |app, store| {
        if !db::valid_id(&id) {
            return Err(UserError::NotFound);
        }
        let root = root(app)?;
        // A book being played stops first and is not loaded again meanwhile (no decoder keeps its
        // files open).
        let player = app.state::<Player>();
        let _held = player.hold(&id)?;
        store.with(|c| {
            let tx = c.transaction()?;
            // the book leaves this device only: its synced bookmarks stay on the others (and come
            // back with the book, `audiobooks::sync::reattach`), so the delete is not captured
            crate::sync::db::set_applying(&tx, true)?;
            db::delete_book(&tx, &id)?;
            crate::sync::db::set_applying(&tx, false)?;
            tx.commit()?;
            Ok(())
        })?;
        import::delete_files(&root, &id);
        changed(app);
        Ok(())
    })
    .await
}

/// The stored cover of a book (JPEG; empty for catalogue covers, which the UI has itself, and for
/// books without one).
#[tauri::command]
pub async fn audiobook_cover(app: AppHandle, id: String) -> Result<tauri::ipc::Response> {
    blocking(move || {
        let Some(dir) = import::book_dir(&root(&app)?, &id) else { return Err(UserError::NotFound) };
        let path = dir.join("cover.jpg");
        let bytes = match std::fs::metadata(&path) {
            Ok(m) if m.is_file() && m.len() <= crate::audiobooks::limits::COVER_BYTES => std::fs::read(&path).unwrap_or_default(),
            _ => Vec::new(),
        };
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
}

#[tauri::command]
pub async fn audiobook_bookmarks(app: AppHandle, id: String) -> Result<Vec<Bookmark>> {
    on_store(app, move |_, store| store.with(|c| db::bookmarks(c, &id))).await
}

#[tauri::command]
pub async fn audiobook_bookmark_add(app: AppHandle, id: String, position_ms: u64, note: Option<String>) -> Result<Bookmark> {
    on_store(app, move |app, store| {
        let b = store.with(|c| db::add_bookmark(c, &id, position_ms, note.as_deref()))?;
        changed(app);
        Ok(b)
    })
    .await
}

#[tauri::command]
pub async fn audiobook_bookmark_note(app: AppHandle, bookmark_id: String, note: Option<String>) -> Result<Bookmark> {
    on_store(app, move |app, store| {
        let b = store.with(|c| db::set_bookmark_note(c, &bookmark_id, note.as_deref()))?;
        changed(app);
        Ok(b)
    })
    .await
}

#[tauri::command]
pub async fn audiobook_bookmark_delete(app: AppHandle, bookmark_id: String) -> Result<()> {
    on_store(app, move |app, store| {
        store.with(|c| db::delete_bookmark(c, &bookmark_id))?;
        changed(app);
        Ok(())
    })
    .await
}

/// Listening statistics of a period by the app's rules (AB4, `audiobooks::stats`); today is the
/// local calendar day.
#[tauri::command]
pub async fn audiobooks_listening_stats(app: AppHandle, view: View) -> Result<Stats> {
    on_store(app, move |_, store| {
        let today = LocalCalendar.day_key(crate::user::now_ms());
        store.with(|c| stats::stats(c, view, &today))
    })
    .await
}

/// Newer places of other devices, at most one per book ("continue at chapter 12, 3:10").
#[tauri::command]
pub async fn audiobook_offers(app: AppHandle) -> Result<Vec<Offer>> {
    on_store(app, move |_, store| store.with(|c| sync::offers(c))).await
}

/// "Stay here": the offer for book `id` (its `updatedAt`) is declined; a newer place is offered again.
#[tauri::command]
pub async fn audiobook_offer_decline(app: AppHandle, id: String, updated_at: i64) -> Result<()> {
    on_store(app, move |app, store| {
        store.with(|c| sync::decline(c, &id, updated_at))?;
        changed(app);
        Ok(())
    })
    .await
}

/// An edition of the bundled catalogue and whether the library has it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogItem {
    /// `<work>:<lang>`.
    pub id: String,
    pub work_id: String,
    pub rank: u32,
    pub work_slug: Option<String>,
    pub lang: String,
    pub title: String,
    pub author: String,
    pub duration_sec: u64,
    pub payhip_id: String,
    /// File under `/audiobooks/covers/`.
    pub cover: String,
    /// The library holds a book of this edition (its id).
    pub owned: Option<String>,
}

/// The catalogue's editions (39 at most), by work rank.
#[tauri::command]
pub async fn audiobooks_catalog(app: AppHandle) -> Result<Vec<CatalogItem>> {
    on_store(app, |_, store| {
        let owned: Vec<(Option<String>, String)> = store.with(|c| Ok(db::list(c)?.into_iter().map(|b| (b.catalog_id, b.id)).collect()))?;
        Ok(Catalog::get()
            .editions()
            .map(|e| {
                let id = e.id();
                CatalogItem {
                    owned: owned.iter().find(|(c, _)| c.as_deref() == Some(id.as_str())).map(|(_, b)| b.clone()),
                    work_id: e.work.id.clone(),
                    rank: e.work.rank,
                    work_slug: e.work.work_slug.clone(),
                    lang: e.edition.lang.clone(),
                    title: e.edition.title.clone(),
                    author: e.author().to_string(),
                    duration_sec: e.edition.duration_sec,
                    payhip_id: e.edition.payhip_id.clone(),
                    cover: e.edition.cover.clone(),
                    id,
                }
            })
            .collect())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_dialog_offers_the_supported_formats() {
        for name in ["a.M4B", "b.mp3", "c.zip", "d.opus", "e.flac"] {
            assert!(is_audiobook_file(std::path::Path::new(name)), "{name}");
        }
        for name in ["a.aax", "b.pdf", "c"] {
            assert!(!is_audiobook_file(std::path::Path::new(name)), "{name}");
        }
    }
}

// 1.0.0 features: the player (plan 1.0.0 AB2, ADR 0011 points 6–8). Every command answers with
// the player's state; the player itself runs on its own thread (`audiobooks::player`).

async fn on_player(app: AppHandle, make: impl FnOnce(player::Reply) -> player::Cmd + Send + 'static) -> Result<Snapshot> {
    blocking(move || app.state::<Player>().ask(&app, make)).await
}

/// Plays a book: `id` loads it (from `at`, else where it was left, a little before after a pause);
/// without `id` the loaded book goes on (from `at`, if given, else from a newer place of another
/// device when there is one).
#[tauri::command]
pub async fn audiobook_play(app: AppHandle, id: Option<String>, at: Option<u64>) -> Result<Snapshot> {
    blocking(move || {
        let player = app.state::<Player>();
        let loaded = player.tell(player::Cmd::Snapshot)?.id;
        match id {
            Some(id) if loaded.as_deref() != Some(id.as_str()) => {
                if !db::valid_id(&id) {
                    return Err(UserError::NotFound);
                }
                let root = root(&app)?;
                // The player's last saves of this book are written first.
                player::settle();
                player.load(&app, &id, || app.state::<UserStore>().with(|c| player::load_book(c, &root, &id)), true, at)
            }
            _ => {
                if let Some(at) = at {
                    player.ask(&app, |reply| player::Cmd::Seek(at, reply))?;
                }
                player.press(&app, Action::Play)
            }
        }
    })
    .await
}

/// Pauses (also what read-aloud calls when it starts); nothing happens when nothing plays.
#[tauri::command]
pub async fn audiobook_pause(app: AppHandle) -> Result<Snapshot> {
    blocking(move || app.state::<Player>().press(&app, Action::Pause)).await
}

/// Plays or pauses the loaded book (a paused one goes on from a newer place of another device).
#[tauri::command]
pub async fn audiobook_toggle(app: AppHandle) -> Result<Snapshot> {
    blocking(move || app.state::<Player>().press(&app, Action::Toggle)).await
}

/// Jumps to a place of the loaded book (global ms).
#[tauri::command]
pub async fn audiobook_seek(app: AppHandle, position_ms: u64) -> Result<Snapshot> {
    on_player(app, move |reply| player::Cmd::Seek(position_ms, reply)).await
}

/// Skips forward or back (ms; at most an hour).
#[tauri::command]
pub async fn audiobook_skip(app: AppHandle, delta_ms: i64) -> Result<Snapshot> {
    on_player(app, move |reply| player::Cmd::Skip(delta_ms, reply)).await
}

/// Jumps to the start of a chapter (index in the book's chapter list).
#[tauri::command]
pub async fn audiobook_chapter(app: AppHandle, index: u32) -> Result<Snapshot> {
    on_player(app, move |reply| player::Cmd::Chapter(index, reply)).await
}

/// Next chapter, or the previous one (within 3 s of a chapter's start: the one before).
#[tauri::command]
pub async fn audiobook_chapter_step(app: AppHandle, forward: bool) -> Result<Snapshot> {
    on_player(app, move |reply| player::Cmd::ChapterStep(forward, reply)).await
}

/// Speed 0.5–3.0 in steps of 0.05 (rounded into that range).
#[tauri::command]
pub async fn audiobook_rate(app: AppHandle, rate: f64) -> Result<Snapshot> {
    on_player(app, move |reply| player::Cmd::Rate(rate, reply)).await
}

/// Sleep timer: off, 5/10/15/30/45/60 minutes of playing, or the end of the chapter.
#[tauri::command]
pub async fn audiobook_sleep(app: AppHandle, option: SleepOption) -> Result<Snapshot> {
    on_player(app, move |reply| player::Cmd::Sleep(option, reply)).await
}

/// Stops and unloads the book (its position saved).
#[tauri::command]
pub async fn audiobook_stop(app: AppHandle) -> Result<Snapshot> {
    blocking(move || app.state::<Player>().tell(|reply| player::Cmd::Unload(None, reply))).await
}

/// The player's state (without starting it).
#[tauri::command]
pub async fn audiobook_player_state(app: AppHandle) -> Result<Snapshot> {
    blocking(move || app.state::<Player>().tell(player::Cmd::Snapshot)).await
}

/// Debug builds: moves the player's wall clock (resume rewind tests) and reads back what the
/// system's now-playing controls show.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerDebug {
    pub clock_offset_ms: i64,
    /// Plays into the silent output (`SOZZINI_AUDIO_NULL=1`): QA runs check this before playing.
    pub null_output: bool,
    /// Fields of the now-playing info and whether it says "playing"; none before the first book.
    pub now_playing: Option<(usize, bool)>,
}

#[tauri::command]
pub async fn audiobook_debug(app: AppHandle, clock_offset_ms: Option<i64>) -> Result<PlayerDebug> {
    #[cfg(debug_assertions)]
    {
        blocking(move || {
            if let Some(ms) = clock_offset_ms {
                player::clock::set_offset(ms.clamp(-30 * 86_400_000, 30 * 86_400_000));
            }
            Ok(PlayerDebug { clock_offset_ms: player::clock::offset(), null_output: player::output::null_from_env().is_some(), now_playing: player::media_shown(&app) })
        })
        .await
    }
    #[cfg(not(debug_assertions))]
    {
        let _ = (app, clock_offset_ms);
        Err(UserError::Invalid("audiobook_debug: debug builds only".into()))
    }
}

// 1.0.0 features: the shop links and the Downloads watch (plan 1.0.0 AB5).

/// How this build points to the shop: `link` (website builds, Microsoft Store) or `hint` (Mac App
/// Store edition: the plain sentence only).
#[tauri::command]
pub fn audiobooks_shop() -> crate::audiobooks::shop::ShopMode {
    crate::audiobooks::shop::MODE
}

/// Opens the shop (`edition` = none) or the product page of a catalogue edition in the system
/// browser. The address comes from the bundled catalogue; hint-only builds refuse.
#[tauri::command]
pub async fn audiobooks_shop_open(app: AppHandle, edition: Option<String>) -> Result<()> {
    blocking(move || crate::audiobooks::shop::open(&app, edition.as_deref()).map_err(UserError::Invalid)).await
}

/// The Downloads watch: on, running, possible here, offered.
#[tauri::command]
pub async fn audiobooks_watch_state(app: AppHandle) -> Result<crate::audiobooks::watch::WatchState> {
    blocking(move || Ok(app.state::<crate::audiobooks::watch::Watch>().state())).await
}

/// Turns the Downloads watch on or off; off stops the watcher at once.
#[tauri::command]
pub async fn audiobooks_watch_set(app: AppHandle, enabled: bool) -> Result<crate::audiobooks::watch::WatchState> {
    blocking(move || app.state::<crate::audiobooks::watch::Watch>().set(&app, enabled).map_err(UserError::Invalid)).await
}

/// True once (after the first import): the watch may be offered now.
#[tauri::command]
pub async fn audiobooks_watch_offer(app: AppHandle) -> Result<bool> {
    blocking(move || Ok(app.state::<crate::audiobooks::watch::Watch>().offer())).await
}

/// Takes the audiobooks the watch found (only workspace windows).
#[tauri::command]
pub fn audiobooks_watch_take(webview: tauri::Webview, app: AppHandle) -> Vec<crate::audiobooks::watch::Found> {
    if !crate::windows::is_workspace_label(webview.label()) {
        return Vec::new();
    }
    app.state::<crate::audiobooks::watch::Watch>().take()
}
