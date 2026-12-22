//! The audiobook player (plan 1.0.0 AB2, ADR 0011 points 6–8): one player thread for the whole app
//! (`engine.rs`), fed by the Tauri commands and the media keys, writing `user.db` and sending its
//! state to every workspace window. Playback does not depend on any panel or window: it goes on
//! when panels close or a web view reloads, and the quit saves the position (`shutdown`).
//!
//! Events: `audiobooks://state` ([`Snapshot`], on every change), `audiobooks://position`
//! ([`Position`], about 10 per second while playing) and `audio-owner` (payload `"audiobook"`, when
//! playback starts: read-aloud stops; read-aloud pauses the player with `audiobook_pause`).
//!
//! The thread starts with the first command; until a book is loaded the media keys stay with other
//! players. Debug builds with `SOZZINI_AUDIO_NULL=1` play into a silent output (QA runs).

pub mod clock;
pub mod decode;
pub mod engine;
pub mod output;
pub mod rewind;
pub mod sleep;
pub mod stretch;
#[cfg(test)]
mod tests;

use std::cell::RefCell;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{sync_channel, Receiver, SyncSender, TrySendError};
use std::time::Duration;

use parking_lot::Mutex;

use rusqlite::Connection;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

pub use engine::{Cmd, Position, Reply, Snapshot, Status};
use engine::{Book, ChapterMark, Engine, Host, Part, Saved, StateSave};

use super::catalog::Catalog;
use super::listening::{self, BookInfo, LocalCalendar, Recorder, Slice};
use super::media_keys::{self, Action, NowPlaying};
use super::{import, Container};
use crate::commands::undo::{emit_change, Change};
use crate::commands::userlane;
use crate::user::audiobooks as db;
use crate::user::{Result, UserError, UserStore};

pub const STATE_EVENT: &str = "audiobooks://state";
pub const POSITION_EVENT: &str = "audiobooks://position";
/// Sent to every workspace window when playback starts (ADR 0011 point 7).
pub const OWNER_EVENT: &str = "audio-owner";
/// Commands waiting for the player thread.
const QUEUE: usize = 64;
/// Longest wait for the player's answer (opening and seeking a file takes milliseconds).
const ANSWER_WAIT: Duration = Duration::from_secs(10);
/// Longest wait of the quit for the last save.
const EXIT_WAIT: Duration = Duration::from_secs(3);
/// Longest wait for the saves queued on the user-db lane before a book's files change or it loads.
const SAVE_WAIT: Duration = Duration::from_secs(5);
/// Longest wait of Play for its saves and for the user store before it checks for a newer place of
/// another device (skipped when they take longer).
const CHECK_WAIT: Duration = Duration::from_millis(250);
/// Longest wait of a UI Play, Pause or Toggle for its turn on the keys' lane and the player's
/// answer: behind earlier presses, each bounded by `CHECK_WAIT` and `ANSWER_WAIT` (a hung player
/// answers "busy" instead of holding a blocking thread for good).
const PRESS_WAIT: Duration = Duration::from_secs(30);
/// Media key presses waiting on the keys' lane at most; more are dropped (a hung player).
const KEYS_WAITING: usize = 8;

/// The player service (Tauri state).
#[derive(Default)]
pub struct Player {
    service: Mutex<Option<Service>>,
    held: Holds,
}

/// Books whose files are being replaced or deleted (`Player::hold`): the player does not load them.
#[derive(Default)]
struct Holds(Mutex<Vec<String>>);

/// While it lives, the player keeps off a book (`Player::hold`).
pub struct Hold<'a> {
    holds: &'a Holds,
    id: String,
}

impl Drop for Hold<'_> {
    fn drop(&mut self) {
        let mut held = self.holds.0.lock();
        if let Some(i) = held.iter().position(|h| *h == self.id) {
            held.swap_remove(i);
        }
    }
}

impl Holds {
    /// Loads the book `id` (read by `book`) unless its files are held. Checked, read and sent under
    /// the lock `hold` marks a book under: the player gets this load before the hold's unload, or
    /// the load is refused; a book read before a replace is never loaded after it.
    fn load(&self, tx: &SyncSender<Cmd>, id: &str, book: impl FnOnce() -> Result<Book>, play: bool, at: Option<u64>) -> Result<Snapshot> {
        let answer = {
            let held = self.0.lock();
            if held.iter().any(|h| h == id) {
                return Err(UserError::Unavailable("[audiobook:busy] the book's files are being replaced".into()));
            }
            let book = book()?;
            send(tx, |reply| Cmd::Load { book: Box::new(book), play, at, reply })?
        };
        wait(answer)
    }

    /// Marks `id` held, then unloads it from the player `running` gives (if one runs).
    fn hold(&self, id: &str, running: impl Fn() -> Option<SyncSender<Cmd>>) -> Result<Hold<'_>> {
        self.0.lock().push(id.to_string());
        let hold = Hold { holds: self, id: id.to_string() };
        if let Some(tx) = running() {
            // A player that stopped meanwhile holds no file.
            if let Err(e) = ask(&tx, |r| Cmd::Unload(Some(id.to_string()), r)) {
                if running().is_some() {
                    return Err(e);
                }
            }
            settle();
        }
        Ok(hold)
    }
}

struct Service {
    tx: SyncSender<Cmd>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl Service {
    fn spawn<H: Host>(host: H, tx: SyncSender<Cmd>, rx: Receiver<Cmd>) -> Service {
        // The engine is made on its thread: the audio output it opens there stays there.
        let thread = std::thread::Builder::new()
            .name("audiobook-player".into())
            .spawn(move || Engine::new(host, Recorder::new(Box::new(LocalCalendar))).run(rx))
            .map_err(|e| log::error!("audiobook player not started: {e}"))
            .ok();
        Service { tx, thread }
    }

    /// The thread ended (a panic; the panic hook logged it) or never started.
    fn gone(&self) -> bool {
        self.thread.as_ref().is_none_or(|t| t.is_finished())
    }
}

fn unavailable() -> UserError {
    UserError::Unavailable("[audiobook:busy] the audiobook player does not answer".into())
}

type Answer = Receiver<std::result::Result<Snapshot, &'static str>>;

/// Sends a command without waiting for room (a player that is stuck with a full queue answers
/// "busy"); `wait` takes the player's answer.
fn send(tx: &SyncSender<Cmd>, make: impl FnOnce(Reply) -> Cmd) -> Result<Answer> {
    let (reply, answer) = sync_channel(1);
    tx.try_send(make(Some(reply))).map_err(|_| unavailable())?;
    Ok(answer)
}

fn wait(answer: Answer) -> Result<Snapshot> {
    match answer.recv_timeout(ANSWER_WAIT) {
        Ok(Ok(snapshot)) => Ok(snapshot),
        Ok(Err(e)) => Err(UserError::Invalid(e.to_string())),
        Err(_) => Err(unavailable()),
    }
}

/// Sends a command and waits for the player's answer.
fn ask(tx: &SyncSender<Cmd>, make: impl FnOnce(Reply) -> Cmd) -> Result<Snapshot> {
    wait(send(tx, make)?)
}

impl Player {
    /// The running player's queue; starts the player (again, after its thread ended).
    fn start(&self, app: &AppHandle) -> SyncSender<Cmd> {
        let mut service = self.service.lock();
        if let Some(s) = service.as_ref().filter(|s| !s.gone()) {
            return s.tx.clone();
        }
        if service.is_some() {
            log::warn!("the audiobook player had stopped; it starts again");
        }
        let (tx, rx) = sync_channel(QUEUE);
        *service = Some(Service::spawn(AppHost { app: app.clone() }, tx.clone(), rx));
        tx
    }

    /// The running player's queue, if there is one.
    fn running(&self) -> Option<SyncSender<Cmd>> {
        self.service.lock().as_ref().filter(|s| !s.gone()).map(|s| s.tx.clone())
    }

    /// Sends a command and waits for the answer. Never call it while holding the user store: the
    /// player saves through it.
    pub fn ask(&self, app: &AppHandle, make: impl FnOnce(Reply) -> Cmd) -> Result<Snapshot> {
        ask(&self.start(app), make)
    }

    /// A command for a running player only (pause, stop, state); otherwise the idle state.
    pub fn tell(&self, make: impl FnOnce(Reply) -> Cmd) -> Result<Snapshot> {
        match self.running() {
            Some(tx) => ask(&tx, make),
            None => Ok(engine::idle_snapshot()),
        }
    }

    /// Loads the book `id` (read by `book`) and plays it (`play`) from `at` or its saved place;
    /// refused while its files are being replaced or deleted (`hold`).
    pub fn load(&self, app: &AppHandle, id: &str, book: impl FnOnce() -> Result<Book>, play: bool, at: Option<u64>) -> Result<Snapshot> {
        self.held.load(&self.start(app), id, book, play, at)
    }

    /// Keeps the player off the book `id` while its files are replaced or deleted: unloads it if
    /// it has it (its position saved and written before this returns, so a replace converts the
    /// latest position; no decoder keeps a file open) and refuses to load it until the guard is
    /// dropped.
    pub fn hold(&self, id: &str) -> Result<Hold<'_>> {
        self.held.hold(id, || self.running())
    }

    /// Play, Pause or Toggle of the UI, in one order with the media keys (their lane): a Pause
    /// pressed after a Play never runs before it (`press`). Pause starts no player.
    pub fn press(&self, app: &AppHandle, action: Action) -> Result<Snapshot> {
        let app = app.clone();
        on_lane(&KEYS, PRESS_WAIT, move || {
            let player = app.state::<Player>();
            match (action, player.running()) {
                (Action::Pause, None) => Ok(engine::idle_snapshot()),
                (Action::Pause, Some(tx)) => press(&app, &tx, action),
                _ => press(&app, &player.start(&app), action),
            }
        })
    }

    /// Unloads whatever book the player has, its place saved and written before this returns:
    /// before a replacing restore of the audiobook places, which a later save would overwrite.
    pub fn release(&self) -> Result<()> {
        if let Some(tx) = self.running() {
            ask(&tx, |reply| Cmd::Unload(None, reply))?;
            settle();
        }
        Ok(())
    }
}

/// Runs `job` on `lane` in its turn and waits for its answer, at most `wait`: then "busy" (the job
/// still runs in its turn).
fn on_lane(lane: &userlane::Lane, wait: Duration, job: impl FnOnce() -> Result<Snapshot> + Send + 'static) -> Result<Snapshot> {
    let (done, answer) = sync_channel(1);
    lane.run(move || {
        let _ = done.send(job());
    });
    answer.recv_timeout(wait).map_err(|_| unavailable())?
}

/// Queues `job` on `lane` unless `KEYS_WAITING` jobs counted by `waiting` are queued and not run
/// yet (a hung player): the system's controls never pile up work. False when it was dropped.
fn queue_key(lane: &userlane::Lane, waiting: &'static AtomicUsize, job: impl FnOnce() + Send + 'static) -> bool {
    if waiting.fetch_add(1, Ordering::SeqCst) >= KEYS_WAITING {
        waiting.fetch_sub(1, Ordering::SeqCst);
        return false;
    }
    /// Counts the job as run also when it panics (the lane goes on).
    struct Ran(&'static AtomicUsize);
    impl Drop for Ran {
        fn drop(&mut self) {
            self.0.fetch_sub(1, Ordering::SeqCst);
        }
    }
    lane.run(move || {
        let _ran = Ran(waiting);
        job();
    });
    true
}

/// Waits for the player's saves queued on the user-db lane (bounded); call it off the lane only.
pub fn settle() {
    if !userlane::drain(SAVE_WAIT) {
        log::warn!("audiobook saves still queued after {SAVE_WAIT:?}");
    }
}

/// Saves the position and stops playback before the app ends (bounded; `lib.rs::finish_session`).
pub fn shutdown(app: &AppHandle) {
    let Some(player) = app.try_state::<Player>() else { return };
    let Some(tx) = player.running() else { return };
    let (reply, answer) = sync_channel(1);
    match tx.try_send(Cmd::Shutdown(Some(reply))) {
        Ok(()) => {
            if answer.recv_timeout(EXIT_WAIT).is_err() {
                log::warn!("exit: the audiobook player did not save in time");
            }
        }
        Err(TrySendError::Full(_)) => log::warn!("exit: the audiobook player is busy"),
        Err(TrySendError::Disconnected(_)) => {}
    }
    let finished = player.service.lock().as_mut().and_then(|s| s.thread.take_if(|t| t.is_finished()));
    if let Some(t) = finished {
        let _ = t.join();
    }
}

// ------------------------------------------------------------------------------------- the book

/// A stored book as the player plays it: its files, chapters, saved state and statistics map.
pub fn load_book(c: &Connection, root: &Path, id: &str) -> Result<Book> {
    let row = db::get(c, id)?;
    let state = db::state_of(c, id)?;
    let rows = db::parts_of(c, id)?;
    let mut parts = Vec::with_capacity(rows.len());
    let mut start = 0u64;
    for p in &rows {
        let container = Container::parse(&p.container).ok_or_else(|| UserError::Invalid("[audiobook:unreadable] unknown container".into()))?;
        parts.push(Part { path: import::part_path(root, id, &p.location, p.stored), container, start_ms: start, duration_ms: p.duration_ms });
        start += p.duration_ms;
    }
    if parts.is_empty() || start == 0 {
        return Err(UserError::Invalid("[audiobook:invalid] book without parts".into()));
    }
    let mut chapters: Vec<ChapterMark> = db::chapters_of(c, id)?.into_iter().map(|ch| ChapterMark { start_ms: ch.global_start_ms, title: ch.title }).collect();
    if chapters.is_empty() {
        // Without chapter marks every file is a chapter (ADR 0011 point 3).
        chapters = parts.iter().zip(&rows).map(|(p, r)| ChapterMark { start_ms: p.start_ms, title: r.file_name.clone() }).collect();
    }
    // In the stored order (the indexes are the ones `audiobook_get` lists); time before the first
    // mark belongs to the first chapter.
    chapters.sort_by_key(|c| c.start_ms);
    if let Some(first) = chapters.first_mut() {
        first.start_ms = 0;
    }
    let index_map = row
        .catalog_id
        .as_deref()
        .and_then(|cid| Catalog::get().edition(cid))
        .map(|e| listening::catalogue_index_map(&chapter_durations(&chapters, start), &e.edition.chapter_ms))
        .unwrap_or_default();
    let saved = Saved {
        position_ms: row.position_ms.min(start),
        rate: row.rate,
        paused_at: state.as_ref().and_then(|s| s.paused_at),
        updated_at: state.as_ref().map_or(row.updated_at, |s| s.updated_at),
        finished: row.finished_at.is_some(),
        exact: false,
    };
    let saved = match newer_place(c, &row)? {
        Some((n, end)) => {
            take_end_mark(c, id, end)?;
            Saved { position_ms: n.position_ms.min(start), ..n }
        }
        None => saved,
    };
    Ok(Book { id: id.to_string(), book_key: row.book_key, title: row.title, author: row.author, total_ms: start, parts, chapters, index_map, saved })
}

/// A newer place of another device for book `row` (a synced record it can convert, AB4), as the
/// player takes it: exactly there (no rewind after a pause, ADR 0011 point 5), heard to the end or
/// not as that device left it; with that device's end mark (`take_end_mark`).
fn newer_place(c: &Connection, row: &db::BookRow) -> Result<Option<(Saved, Option<i64>)>> {
    let Some(n) = crate::audiobooks::sync::newer(c, row, crate::audiobooks::sync::local_time(c, row)?)? else { return Ok(None) };
    Ok(Some((Saved { position_ms: n.position_ms, rate: n.rate, paused_at: None, updated_at: n.updated_at, finished: n.finished_at.is_some(), exact: true }, n.finished_at)))
}

/// The book's end mark follows the place of another device the player takes, so the next save
/// does not write the old mark back (`sync::publish` takes the book's).
fn take_end_mark(c: &Connection, id: &str, finished_at: Option<i64>) -> Result<()> {
    c.execute("UPDATE audiobook SET finished_at = ?2 WHERE id = ?1 AND finished_at IS NOT ?2", rusqlite::params![id, finished_at])?;
    Ok(())
}

/// A media key, or the UI's Play, Pause or Toggle, on the player `tx` (on the keys' lane).
fn press(app: &AppHandle, tx: &SyncSender<Cmd>, action: Action) -> Result<Snapshot> {
    match action {
        Action::Play | Action::Toggle => play_on(tx, action == Action::Toggle, |id| newer_of(app, id), |id, end| {
            end_mark_later(app, id, end);
            Ok(())
        }),
        _ => ask(tx, |reply| command_of(action, reply)),
    }
}

/// `newer_place` of book `id`; none while the user store stays held longer than `CHECK_WAIT`.
fn newer_of(app: &AppHandle, id: &str) -> Result<Option<(Saved, Option<i64>)>> {
    let store = app.try_state::<UserStore>().ok_or_else(|| UserError::Unavailable("user data not open".into()))?;
    store.try_with(CHECK_WAIT, |c| newer_place(c, &db::get(c, id)?)).unwrap_or(Ok(None))
}

/// `take_end_mark` on the user-db lane: written before the saves of the play that follows.
fn end_mark_later(app: &AppHandle, id: &str, end: Option<i64>) {
    let (app, id) = (app.clone(), id.to_string());
    userlane::run(move || {
        if let Err(e) = with_store(&app, |c| take_end_mark(c, &id, end)) {
            log::warn!("audiobook end mark of another device not taken: {e}");
        }
    });
}

/// Play, or Toggle decided on the state found (a playing book pauses, unchecked). A paused or
/// finished book takes a newer place of another device first (`take_newer`); a failed check is
/// logged and the book plays from the place it has.
fn play_on(
    tx: &SyncSender<Cmd>,
    toggle: bool,
    newer: impl FnOnce(&str) -> Result<Option<(Saved, Option<i64>)>>,
    end: impl FnOnce(&str, Option<i64>) -> Result<()>,
) -> Result<Snapshot> {
    let s = ask(tx, Cmd::Snapshot)?;
    if toggle && s.status == Status::Playing {
        return ask(tx, Cmd::Pause);
    }
    if let Err(e) = take_newer(tx, s, newer, end) {
        log::warn!("audiobook: newer place of another device not checked: {e}");
    }
    ask(tx, Cmd::Play)
}

/// Before the loaded book (state `s`) plays on: when it is paused or finished, a newer place of
/// another device (`newer`, by book id) is taken, as a load takes it, with its end mark (`end`).
/// Else the old place it holds would play and be saved over the other device's. Skipped while the
/// player's saves stay queued longer than `CHECK_WAIT` (its own place may be newer); nothing is
/// taken when the player saved anything meanwhile (a place or speed the user chose stays).
fn take_newer(
    tx: &SyncSender<Cmd>,
    s: Snapshot,
    newer: impl FnOnce(&str) -> Result<Option<(Saved, Option<i64>)>>,
    end: impl FnOnce(&str, Option<i64>) -> Result<()>,
) -> Result<()> {
    let (Some(id), Status::Paused | Status::Finished) = (s.id, s.status) else { return Ok(()) };
    if !userlane::drain(CHECK_WAIT) {
        return Ok(());
    }
    let Some((saved, finished_at)) = newer(&id)? else { return Ok(()) };
    match ask(tx, |reply| Cmd::Newer { id: id.clone(), saved, changes: s.changes, reply }) {
        Ok(_) => end(&id, finished_at),
        // refused: the player moved meanwhile
        Err(UserError::Invalid(_)) => Ok(()),
        Err(e) => Err(e),
    }
}

fn chapter_durations(chapters: &[ChapterMark], total_ms: u64) -> Vec<u64> {
    chapters.iter().enumerate().map(|(i, c)| chapters.get(i + 1).map_or(total_ms, |n| n.start_ms).saturating_sub(c.start_ms)).collect()
}

// ----------------------------------------------------------------------------------- the app host

struct AppHost {
    app: AppHandle,
}

fn with_store<T>(app: &AppHandle, f: impl FnOnce(&mut Connection) -> Result<T>) -> Result<T> {
    let store = app.try_state::<UserStore>().ok_or_else(|| UserError::Unavailable("user data not open".into()))?;
    store.with(f)
}

/// Every workspace window (not the quick lookup or the Live Studio windows).
fn emit_workspaces<S: Serialize + Clone>(app: &AppHandle, event: &str, payload: &S) {
    for label in app.webview_windows().into_keys().filter(|l| crate::windows::is_workspace_label(l)) {
        let _ = app.emit_to(tauri::EventTarget::webview_window(label), event, payload.clone());
    }
}

// Writes go to the user-db lane in their order: the player thread, which keeps the output fed,
// never waits for the user store (background work holds it for seconds at times: sync merges,
// snapshots, imports). The quit drains the lane after the player's last save (`finish_session`).
impl Host for AppHost {
    fn now(&self) -> i64 {
        clock::now_ms()
    }

    fn save(&self, id: &str, s: &StateSave) {
        let (app, id, s) = (self.app.clone(), id.to_string(), s.clone());
        userlane::run(move || {
            if let Err(e) = with_store(&app, |c| db::save_state(c, &id, s.position_ms, s.rate, s.paused_at, s.last_played_at, s.at)) {
                log::warn!("audiobook position not saved: {e}");
                return;
            }
            // the other devices' records of the book (sync format §7.11)
            if let Err(e) = with_store(&app, |c| crate::audiobooks::sync::publish(c, &id)) {
                log::warn!("audiobook position not written for sync: {e}");
            }
        });
    }

    fn listened(&self, slices: &[Slice], books: &[BookInfo], now: i64) {
        let (app, slices, books) = (self.app.clone(), slices.to_vec(), books.to_vec());
        userlane::run(move || {
            let r = with_store(&app, |c| {
                let tx = c.transaction()?;
                db::add_listening(&tx, &slices, &books, now)?;
                tx.commit()?;
                Ok(())
            });
            if let Err(e) = r {
                log::warn!("listening time not saved: {e}");
            }
        });
    }

    fn finished(&self, id: &str, book: &BookInfo, at: Option<i64>) {
        let (app, id, book) = (self.app.clone(), id.to_string(), book.clone());
        userlane::run(move || match with_store(&app, |c| db::set_finished(c, &id, &book, at).and_then(|_| crate::audiobooks::sync::publish(c, &id).map(|_| ()))) {
            Ok(()) => emit_change(&app, &Change::area("audiobooks")),
            Err(e) => log::warn!("audiobook end not saved: {e}"),
        });
    }

    fn state(&self, s: &Snapshot) {
        emit_workspaces(&self.app, STATE_EVENT, s);
        show_media(&self.app, now_playing(s));
    }

    fn position(&self, p: &Position) {
        emit_workspaces(&self.app, POSITION_EVENT, p);
    }

    fn claim_audio(&self) {
        emit_workspaces(&self.app, OWNER_EVENT, &"audiobook");
    }

    fn open_output(&self) -> std::result::Result<Box<dyn output::Output>, String> {
        output::open(output::null_from_env())
    }
}

// ---------------------------------------------------------------------------------- media keys

/// The command for a media key or a request of the system's controls.
pub fn command_of(action: Action, reply: Reply) -> Cmd {
    match action {
        Action::Play => Cmd::Play(reply),
        Action::Pause => Cmd::Pause(reply),
        Action::Toggle => Cmd::Toggle(reply),
        Action::NextChapter => Cmd::ChapterStep(true, reply),
        Action::PreviousChapter => Cmd::ChapterStep(false, reply),
        Action::Skip(ms) => Cmd::Skip(ms, reply),
        Action::Seek(ms) => Cmd::Seek(ms, reply),
    }
}

fn now_playing(s: &Snapshot) -> Option<NowPlaying> {
    Some(NowPlaying {
        title: s.title.clone()?,
        author: s.author.clone().filter(|a| !a.trim().is_empty()),
        chapter: s.chapter_title.clone().filter(|t| !t.trim().is_empty()),
        duration_ms: s.total_ms,
        position_ms: s.position_ms,
        rate: s.rate,
        playing: s.status == Status::Playing,
    })
}

#[derive(Default)]
struct Media {
    tried: bool,
    controls: Option<media_keys::Controls>,
}

/// The media keys and the UI's Play, Pause and Toggle, in their order off the system's thread.
static KEYS: userlane::Lane = userlane::Lane::new("audiobook-keys");
/// Media key presses queued on `KEYS` and not run yet (`queue_key`).
static KEYS_QUEUED: AtomicUsize = AtomicUsize::new(0);

thread_local! {
    /// The system's controls; touched on the main thread only.
    static MEDIA: RefCell<Media> = RefCell::new(Media::default());
}

#[cfg(windows)]
fn main_window(app: &AppHandle) -> Option<*mut std::ffi::c_void> {
    app.get_webview_window(crate::windows::MAIN_LABEL).and_then(|w| w.hwnd().ok()).map(|h| h.0)
}

#[cfg(not(windows))]
fn main_window(_app: &AppHandle) -> Option<*mut std::ffi::c_void> {
    None
}

/// Shows the book in the system's now-playing controls (registered with the first book), or clears
/// them (`None`).
fn show_media(app: &AppHandle, np: Option<NowPlaying>) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        MEDIA.with(|m| {
            let mut m = m.borrow_mut();
            match np {
                Some(np) => {
                    let window = main_window(&handle);
                    // Windows binds the controls to the main window: without it, the next state tries again.
                    if !m.tried && (window.is_some() || !cfg!(windows)) {
                        m.tried = true;
                        let app = handle.clone();
                        m.controls = media_keys::Controls::new(window, move |action| {
                            // To the running player (also one started again), in one order with the
                            // UI's presses on their lane: never blocks the system's thread; with
                            // `KEYS_WAITING` presses queued already, or a full player queue, the key
                            // press is dropped.
                            let app = app.clone();
                            if !queue_key(&KEYS, &KEYS_QUEUED, move || {
                                if let Some(tx) = app.state::<Player>().running() {
                                    let _ = press(&app, &tx, action);
                                }
                            }) {
                                log::warn!("audiobook: media key dropped, the player is busy");
                            }
                        });
                    }
                    if let Some(c) = m.controls.as_mut() {
                        c.show(&np);
                    }
                }
                None => {
                    if let Some(c) = m.controls.as_mut() {
                        c.clear();
                    }
                }
            }
        })
    });
}

/// What the system's controls show now: (fields, playing); none before the first book. For QA.
pub fn media_shown(app: &AppHandle) -> Option<(usize, bool)> {
    let (tx, rx) = sync_channel(1);
    app.run_on_main_thread(move || {
        let _ = tx.send(MEDIA.with(|m| m.borrow().controls.as_ref().map(|c| c.shown())));
    })
    .ok()?;
    rx.recv_timeout(Duration::from_secs(5)).ok().flatten()
}
