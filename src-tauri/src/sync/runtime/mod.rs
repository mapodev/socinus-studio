//! Studio's sync runtime (plan §3.3): one worker thread runs the cycle on start, 5 s after local
//! changes, when the file changes (its metadata is checked every 10 s), every 2 minutes, on window
//! focus and once on quit (at most 3 s). Reads of online-only files run with a 20 s timeout, so a
//! file the provider still downloads shows "waiting for the file" instead of blocking; stats and
//! writes have timeouts too, and a hanging access is never started a second time. The siblings
//! (§9.2) have a slot of their own: a conflicted copy that still downloads waits without holding
//! up the main file. The user database is locked only while the cycle folds, merges and
//! projects, never during file access.
//!
//! Outside `user.db` (so outside every backup, §9.5): `sync-device.json` (the installation's
//! `instance` and the outside restore generation) and `sync-secret.json` (the passphrase,
//! readable only by the user).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

use super::anchor::{Content, NoContent, StoreContent};
use super::catalogue::global;
use super::db;
use super::engine::{CycleOpts, DeviceConfig, Engine, Report};
use super::file::read_header;
use super::machine;
use super::merge::get;
use super::place;
use super::prefs;
use super::service;
use super::siblings::{Listed, View};
use super::history;
use super::store::{io_status, resolved, FsFile, SyncFile};
use crate::user::{now_ms, Result, UserError, UserStore};

mod link;
pub mod sched;
mod shared;
#[cfg(test)]
mod tests;

pub use link::*;
pub use shared::*;
use sched::{Gate, Outcome, Scheduler};

pub const STATUS_EVENT: &str = "sync-status-changed";
pub const FILE_NAME: &str = "Socinus Sync.sscloud";
const READ_TIMEOUT: Duration = Duration::from_secs(20);
const STAT_TIMEOUT: Duration = Duration::from_secs(5);
const WRITE_TIMEOUT: Duration = Duration::from_secs(60);
const TICK: Duration = Duration::from_secs(2);
const STAT_EVERY: Duration = Duration::from_secs(10);
const QUIT_BUDGET: Duration = Duration::from_secs(3);
/// The last cycle on quit stops at its next safe point after this (inside [`QUIT_BUDGET`]), so it
/// never starts a database transaction or a write that the exit would cut off.
const QUIT_DEADLINE: Duration = Duration::from_millis(2500);
/// Consecutive write or verify failures after which writing pauses until "Sync now".
const PAUSE_AFTER: u32 = 5;
/// How long the search for a moved sync file (§9.6) may take.
const LOCATE_TIMEOUT: Duration = Duration::from_secs(10);
/// Entities listed per direction in the last run's summary (the catalogue has fewer).
const SUMMARY_ENTITIES: usize = 64;
/// How long [`place_offer`] waits for a running cycle before it offers nothing.
const OFFER_WAIT: Duration = Duration::from_millis(250);

/// What the Settings section shows.
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub linked: bool,
    /// `unlinked`, `syncing`, `synced`, `waiting`, `missing`, `key`, `newer`, `foreign`, `otherSet`,
    /// `security`, `tooLarge`, `removed`, `error`, `paused` (writing stopped after repeated
    /// write/verify failures or an internal error, until "Sync now").
    pub state: String,
    pub error: Option<String>,
    pub file: Option<String>,
    pub device_name: String,
    pub device_id: String,
    pub encrypted: bool,
    pub last_sync_at: Option<i64>,
    pub last_cycle_ms: Option<u64>,
    pub rev: u64,
    /// Changed entries not yet in the file.
    pub pending_changes: i64,
    /// Entries this device keeps but cannot place (missing works, editions, colours).
    pub unplaced: usize,
    pub not_synced: usize,
    pub refused: usize,
    pub conflicts: i64,
    /// Returning-device prompt (§5.8): entries that may have been deleted elsewhere.
    pub held: usize,
    /// Mass deletes from the file that wait for the user (the rows stay meanwhile).
    pub held_deletes: usize,
    pub read_only: bool,
    pub repair_offered: bool,
    /// A replacing restore waits for the re-join (plan D12); nothing is synced meanwhile.
    pub rejoin: bool,
    pub warnings: Vec<String>,
    /// Conflicted copies beside the file (§9.2) that wait to be merged (new, incomplete, locked,
    /// online only), and those that will not merge as they are (another set, other encryption,
    /// damaged, a newer format, too large).
    pub siblings_waiting: usize,
    pub siblings_refused: usize,
    /// Up to 10 of them, refused first, with renames still to do.
    pub sibling_list: Vec<View>,
    /// The newest foreign write: device name and time (honest status, plan §4.5).
    pub last_foreign: Option<(String, i64)>,
    /// Failed cycles in a row (transient errors are retried after 15 s → 5 min, errors that need
    /// the user every 15 min; `sched`).
    pub consecutive_failures: u32,
    /// The user paused sync (Settings › Sync or the status indicator): nothing is read or written
    /// until resumed; local changes are still captured and stamped.
    pub user_paused: bool,
    /// When the next attempt after a failed cycle is due (ms since 1970), while retries wait.
    pub next_retry_at: Option<i64>,
    /// The last cycle that read the file (also a failed one).
    pub last_run: Option<RunSummary>,
}

/// One cycle as the details of the status indicator show it.
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RunSummary {
    /// End of the cycle (ms since 1970).
    pub at: i64,
    pub ms: u64,
    pub error: Option<String>,
    /// The cycle wrote the file and the write was confirmed.
    pub wrote: bool,
    /// Own changes the confirmed write carried, per entity (`other`: entities this version does
    /// not know).
    pub sent: Vec<(String, usize)>,
    /// Entries the merge changed here, per entity.
    pub received: Vec<(String, usize)>,
}

/// A per-entity count map as a bounded list, largest first (ties by name).
fn count_list(m: &BTreeMap<String, usize>) -> Vec<(String, usize)> {
    let mut v: Vec<(String, usize)> = m.iter().filter(|(_, n)| **n > 0).map(|(e, n)| (e.clone(), *n)).collect();
    v.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    v.truncate(SUMMARY_ENTITIES);
    v
}

/// Link settings stored in `sync_meta` (`config`).
#[derive(Debug, Clone, Default)]
struct Config {
    path: String,
    encrypted: bool,
    first_invalid_at: Option<i64>,
    last_stat: Option<(u64, i64)>,
    /// The last cycle stopped with an error (not persisted: the first cycle after start reads).
    last_failed: bool,
    /// Failed cycles in a row, and of them write or verify failures (not persisted).
    failures: u32,
    write_failures: u32,
    /// Writing paused, with the code that paused it, until "Sync now" (not persisted).
    paused: Option<&'static str>,
    /// Paused by the user (persisted: a pause outlasts a restart until the user resumes).
    user_paused: bool,
}

impl Config {
    fn from(v: &Value) -> Self {
        Config {
            path: v["path"].as_str().unwrap_or("").into(),
            encrypted: v["encrypted"] == true,
            first_invalid_at: v["firstInvalidAt"].as_i64(),
            last_stat: v["lastStat"].as_array().and_then(|a| Some((a.first()?.as_u64()?, a.get(1)?.as_i64()?))),
            user_paused: v["userPaused"] == true,
            ..Default::default()
        }
    }
    fn to_json(&self) -> Value {
        json!({"path": self.path, "encrypted": self.encrypted, "firstInvalidAt": self.first_invalid_at, "lastStat": self.last_stat.map(|(l, m)| json!([l, m])), "userPaused": self.user_paused})
    }
}

enum Msg {
    Now,
    Changed,
    Focus,
    /// The user paused (`true`) or resumed sync.
    Paused(bool),
    Quit(Sender<()>),
}

/// Managed state.
pub struct SyncState {
    engine: Mutex<Option<(Engine, Config)>>,
    status: Mutex<Status>,
    tx: Mutex<Option<Sender<Msg>>>,
    dir: Option<PathBuf>,
    /// The newest reading place (§7.6) not recorded yet because a cycle held the engine
    /// ([`set_place`]); the worker records it once the engine is free.
    place: Mutex<Option<Value>>,
    /// The device list as last read ([`devices`]): shown while a cycle holds the engine, so
    /// Settings never parks a thread on the engine for the length of a slow cloud read.
    devices_seen: Mutex<Vec<DeviceView>>,
    /// Preference pushes and pulls that found a cycle holding the engine ([`put_prefs`],
    /// [`prefs`]): the worker records the values and asks the windows to pull again once it is free.
    prefs_parked: Mutex<ParkedPrefs>,
    /// One cycle at a time, and the quit deadline its safe points check.
    gate: Gate,
}

/// See [`SyncState::prefs_parked`].
#[derive(Default)]
struct ParkedPrefs {
    /// Pushes in the order they came (`values`, `only_missing`).
    pushes: Vec<(serde_json::Map<String, Value>, bool)>,
    /// A pull gave up: the windows pull again (and fill what the file lacks).
    pull_missed: bool,
}

fn platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(windows) {
        "windows"
    } else {
        "linux"
    }
}

fn read_json(p: &Path) -> Value {
    std::fs::read(p).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null)
}

fn invalid(msg: &str) -> UserError {
    UserError::Invalid(msg.into())
}

fn content_of(app: &AppHandle) -> Option<std::sync::Arc<crate::content::ContentStore>> {
    app.try_state::<crate::AppState>().and_then(|s| s.store().ok())
}

impl SyncState {
    pub fn new(dir: Option<PathBuf>) -> Self {
        SyncState { engine: Mutex::new(None), status: Mutex::new(Status { state: "unlinked".into(), ..Default::default() }), tx: Mutex::new(None), dir, place: Mutex::new(None), devices_seen: Mutex::new(Vec::new()), prefs_parked: Mutex::new(ParkedPrefs::default()), gate: Gate::default() }
    }

    fn device_file(&self) -> Option<PathBuf> {
        self.dir.as_ref().map(|d| d.join("sync-device.json"))
    }

    fn secret_file(&self) -> Option<PathBuf> {
        self.dir.as_ref().map(|d| d.join("sync-secret.json"))
    }

    /// The installation's instance (created once per machine) and outside restore generation
    /// (§9.5). A file copied from another machine is not adopted: a new instance makes the engine
    /// treat this installation as a clone.
    fn instance(&self) -> (String, u64) {
        let Some(p) = self.device_file() else { return (super::studio::random_uid(), 0) };
        let machine = machine::machine_id();
        match machine::instance_from(&read_json(&p), machine) {
            Some(x) => x,
            None => {
                let i = super::studio::random_uid();
                self.save_gen(&i, 0);
                (i, 0)
            }
        }
    }

    fn save_gen(&self, instance: &str, gen: u64) {
        if let Some(p) = self.device_file() {
            let _ = machine::write_private(&p, &machine::instance_json(instance, gen, machine::machine_id()));
        }
    }

    fn passphrase(&self) -> Option<String> {
        machine::passphrase(self.secret_file().as_deref())
    }

    fn save_passphrase(&self, p: Option<&str>) {
        machine::save_passphrase(self.secret_file().as_deref(), p);
    }

    fn new_engine(&self, device_id: &str, name: &str, passphrase: Option<String>, salt: Option<String>) -> Engine {
        let (instance, gen) = self.instance();
        let cfg = DeviceConfig {
            device_id: device_id.into(),
            name: name.into(),
            app: "studio".into(),
            platform: platform().into(),
            app_version: env!("CARGO_PKG_VERSION").into(),
            skew_ms: 0,
            instance,
            passphrase,
            salt,
            iter: 600_000,
            no_protect: false,
        };
        let mut e = Engine::new(&cfg, global().clone(), &Value::Null);
        e.monotonic_siblings = true;
        // A new link starts at the installation's restore generation: otherwise a machine that
        // synced before would see `gen != gen_outside` in its first cycle, take itself for a
        // restored backup and rotate the fresh deviceId (a ghost device in every list). Loading a
        // link overwrites `gen` from user.db.
        e.gen = gen;
        e.gen_outside = gen;
        e
    }

    /// Loads the link from `user.db` at start.
    pub fn load(&self, user: &UserStore) {
        let loaded = user.with(|c| {
            let Some(cfg) = db::meta(c, "config")? else { return Ok(None) };
            // link settings without the link state (device, set, encryption expectation) are no
            // link: an engine without them would accept any file, also a plaintext one
            let state = db::meta(c, "state")?.unwrap_or(Value::Null);
            let id = state["deviceId"].as_str().unwrap_or("").to_string();
            if id.is_empty() {
                log::warn!(target: "sync", "link settings without link state: not linked");
                return Ok(None);
            }
            let name = state["name"].as_str().unwrap_or("Studio").to_string();
            let mut e = self.new_engine(&id, &name, self.passphrase(), None);
            db::load_engine(c, &mut e)?;
            Ok(Some((e, Config::from(&cfg), db::meta(c, "rejoin")?.is_some())))
        });
        if let Ok(Some((e, cfg, rejoin))) = loaded {
            let user_paused = cfg.user_paused;
            let state = if e.status == "removed" {
                "removed"
            } else if user_paused {
                "paused"
            } else {
                "syncing"
            };
            let (name, device_id, file, encrypted) = (e.name.clone(), e.device_id.clone(), cfg.path.clone(), cfg.encrypted);
            // the engine is set before the status says linked (a caller seeing `linked` finds it),
            // and the status guard is never held while the engine is taken: elsewhere the engine
            // is locked first (`stamp_now`), so holding both here could deadlock
            *self.engine.lock() = Some((e, cfg));
            let mut st = self.status.lock();
            st.linked = true;
            st.rejoin = rejoin;
            st.state = state.into();
            st.file = Some(file);
            st.device_name = name;
            st.device_id = device_id;
            st.encrypted = encrypted;
            st.user_paused = user_paused;
        }
    }

    pub fn status(&self) -> Status {
        self.status.lock().clone()
    }

    /// The folder of the local generations of the sync file (`sync::history`).
    pub fn history_dir(&self) -> Option<PathBuf> {
        self.dir.as_deref().map(history::dir)
    }

    /// Runs `f` on the linked engine (waits for a running cycle); `None` when not linked.
    pub fn with_engine<T>(&self, f: impl FnOnce(&mut Engine) -> T) -> Option<T> {
        let mut g = self.engine.lock();
        g.as_mut().map(|(e, _)| f(e))
    }

    fn poke(&self, m: Msg) {
        if let Some(tx) = self.tx.lock().as_ref() {
            let _ = tx.send(m);
        }
    }

    pub fn sync_now(&self) {
        self.poke(Msg::Now);
    }

    pub fn focused(&self) {
        self.poke(Msg::Focus);
    }

    /// On quit: one last cycle when something is waiting (at most 3 s). A cycle still running
    /// at the deadline stops at its next safe point (before the database transaction, before the
    /// write, before renames); whatever it did not do stays captured for the next start (§9.3).
    pub fn flush(&self) {
        self.gate.quit(Instant::now() + QUIT_DEADLINE);
        let (tx, rx) = mpsc::channel();
        self.poke(Msg::Quit(tx));
        let _ = rx.recv_timeout(QUIT_BUDGET);
    }

    /// Whether the running cycle must stop at its next safe point (the app quits).
    fn cancelled(&self) -> bool {
        self.gate.cancelled(Instant::now())
    }
}

fn emit_status(app: &AppHandle, st: &SyncState) {
    let _ = app.emit(STATUS_EVENT, st.status());
}

/// The slot of the main file's accesses ([`timed`]).
static MAIN_SLOT: AtomicBool = AtomicBool::new(false);
/// The slot of the siblings' accesses: a copy that still downloads never holds up the main file.
static SIBLING_SLOT: AtomicBool = AtomicBool::new(false);

/// Runs a file access in a worker and waits at most `limit` (online-only files may take long to
/// download, a network mount may hang). A worker that outlives its wait keeps the slot until it
/// returns, so a hanging mount never piles up one stuck thread per cycle: meanwhile every further
/// access answers `None` at once.
fn timed_in<T: Send + 'static>(slot: &'static AtomicBool, limit: Duration, f: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    if slot.swap(true, Ordering::AcqRel) {
        return None;
    }
    /// Frees the slot however the access ends, also by a panic.
    struct Free(&'static AtomicBool);
    impl Drop for Free {
        fn drop(&mut self) {
            self.0.store(false, Ordering::Release);
        }
    }
    let (tx, rx) = mpsc::channel();
    let spawned = std::thread::Builder::new().name("sync-io".into()).spawn(move || {
        let free = Free(slot);
        let r = f();
        drop(free);
        let _ = tx.send(r);
    });
    if let Err(e) = spawned {
        log::warn!(target: "sync", "no worker for a file access: {e}");
        slot.store(false, Ordering::Release);
        return None;
    }
    rx.recv_timeout(limit).ok()
}

/// [`timed_in`] the main file's slot.
fn timed<T: Send + 'static>(limit: Duration, f: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    timed_in(&MAIN_SLOT, limit, f)
}

/// [`stat_of`] with a timeout (`None` also when the folder does not answer).
fn stat_timed(path: &Path) -> Option<(u64, i64)> {
    let p = path.to_path_buf();
    timed(stat_timeout(), move || stat_of(&p)).flatten()
}

/// The siblings beside the file (§9.2) with size and time, with a timeout (`None` also when the
/// folder does not answer): a copy that grows or is replaced under its name counts as a change.
fn siblings_timed(path: &Path) -> Option<Vec<Listed>> {
    let p = path.to_path_buf();
    timed_in(&SIBLING_SLOT, stat_timeout(), move || FsFile::new(p).list_siblings().ok()).flatten()
}

/// [`STAT_TIMEOUT`]; in tests × the timing scale (a slow runner still lists a temp folder in time).
fn stat_timeout() -> Duration {
    #[cfg(test)]
    return crate::budget::scaled(STAT_TIMEOUT);
    #[cfg(not(test))]
    STAT_TIMEOUT
}

fn stat_of(path: &Path) -> Option<(u64, i64)> {
    let m = std::fs::metadata(path).ok()?;
    let t = m.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as i64;
    Some((m.len(), t))
}

/// Whether a cycle can be skipped (§9.1 step 1): nothing captured or waiting (no sibling due
/// either), the file's metadata and the siblings beside it (a provider's conflicted copy, §9.2)
/// unchanged since the last successful read (the siblings as the sibling memo saw them, or not
/// listable again while the memo waits for the listing). A failed last cycle is never idle (its
/// retries come from the backoff).
fn is_idle(busy: bool, stat: Option<(u64, i64)>, last: Option<(u64, i64)>, nothing_pending: bool, same_siblings: bool) -> bool {
    !busy && stat.is_some() && stat == last && nothing_pending && same_siblings
}

/// An invalid file (class `waiting` of §6.6), not a read that did not finish or a missing file.
fn invalid_file(code: &str) -> bool {
    super::error_class(code) == Some("waiting")
}

/// State of a failed cycle by error class (§6.6).
fn state_of(code: &str) -> &'static str {
    match code {
        "E_MISSING" => "missing",
        "E_MOVED" => "syncing",
        "E_OTHER_SET" => "otherSet",
        // E_VERIFY: an own write not confirmed; E_PLACEHOLDER: iCloud still downloads the file;
        // E_CHANGED: another device wrote between the read and the write
        "E_TIMEOUT" | "E_IO" | "E_REJOIN" | "E_VERIFY" | "E_PLACEHOLDER" | "E_CHANGED" | "E_CANCELLED" => "waiting",
        c => match super::error_class(c) {
            Some("waiting") => "waiting",
            Some("foreign") => "foreign",
            Some("newer") => "newer",
            Some("key") => "key",
            Some("tooLarge") => "tooLarge",
            Some("security") => "security",
            Some("removed") => "removed",
            _ => "error",
        },
    }
}

/// §9.6: a valid file of the linked set beside the missing one (header only, bounded, timed).
fn locate_moved(engine: &Engine, path: &Path) -> Option<super::locate::Found> {
    let sync_id = engine.sync_id.clone()?;
    // not linked to an expectation yet: nothing to compare the encryption with, no search
    let enc = engine.enc_expected.clone()?;
    let aliases: Vec<String> = engine.aliases.iter().cloned().collect();
    let p = path.to_path_buf();
    timed(LOCATE_TIMEOUT, move || super::locate::find_moved(&p, &sync_id, &aliases, enc.as_ref())).flatten()
}

/// One cycle now (worker thread or a command). `force` skips the idle check.
pub fn run_cycle(app: &AppHandle, force: bool) {
    let Some(st) = app.try_state::<SyncState>() else { return };
    let Some(user) = app.try_state::<UserStore>() else { return };
    // never two cycles at once: a second caller asks for one more run instead (`sched::Gate`)
    let Some(_ticket) = st.gate.try_enter() else { return };
    let started = Instant::now();
    let mut guard = st.engine.lock();
    let Some((engine, cfg)) = guard.as_mut() else { return };
    if engine.status == "removed" || cfg.user_paused || st.cancelled() {
        return;
    }
    if force && cfg.paused.take().is_some() {
        // "Sync now" ends a pause
        cfg.write_failures = 0;
        log::info!(target: "sync", "writing resumed");
    }
    let path = PathBuf::from(&cfg.path);
    let store = content_of(app);
    let content: Box<dyn Content + '_> = match &store {
        Some(s) => Box::new(StoreContent::new(s)),
        None => Box::new(NoContent),
    };
    // a replacing restore asked for a re-join (plan D12)
    let rejoin = user.with(|c| Ok(db::meta(c, "rejoin")?.is_some())).unwrap_or(false);
    // idle check: unchanged file and nothing captured (§9.1 step 1)
    let stat = stat_timed(&path);
    let siblings = siblings_timed(&path);
    if !force && !rejoin && !cfg.last_failed {
        let busy = user.with(|c| Ok(db::has_captures(c)? || db::dirty_count(c)? > 0)).unwrap_or(true);
        let nothing_pending = engine.pending.is_empty() && !engine.siblings.due(engine.sibling_now(now_ms()));
        // a listing that fails again (a copy's read still hangs in the siblings' slot) is no news:
        // the memo's growing waits decide when a cycle looks again, not every trigger
        let same_siblings = siblings.as_deref().map_or(engine.siblings.postponed(), |l| engine.siblings.unchanged(l));
        if is_idle(busy, stat, cfg.last_stat, nothing_pending, same_siblings) {
            return;
        }
    }
    {
        let mut s = st.status.lock();
        s.state = "syncing".into();
    }
    emit_status(app, &st);
    let file = TimedFile::new(&path);
    let read_at = engine.sibling_now(now_ms());
    let inputs = match service::read_inputs(&file, Some(engine.sibling_memo(read_at)), read_at) {
        Ok(i) => i,
        Err(e) => {
            cfg.last_stat = stat; // retried by the worker's backoff, not by the unchanged metadata
            finish(app, &st, engine, cfg, None, Some(io_status(&e)), started);
            return;
        }
    };
    // safe point: nothing was changed yet (the read changes nothing)
    if st.cancelled() {
        finish(app, &st, engine, cfg, None, Some("E_CANCELLED"), started);
        return;
    }
    // §9.6: the file is gone from its place; a valid file of the set in the same folder (renamed
    // by the user or the provider) becomes the sync file
    if inputs.main.is_none() && !rejoin {
        if let Some(found) = locate_moved(engine, &path) {
            log::info!(target: "sync", "the sync file was moved: now {:?} (rev {})", found.path.file_name().unwrap_or_default(), found.rev);
            cfg.path = found.path.to_string_lossy().into_owned();
            cfg.last_stat = None;
            finish(app, &st, engine, cfg, None, Some("E_MOVED"), started);
            st.poke(Msg::Now);
            return;
        }
    }
    if rejoin {
        // plan D12: nothing is merged or projected before the re-join, so a foreign change never
        // lands over rows nobody captured since the restore
        let r = service::rejoin_in(&*user, engine, &*content, &file, &inputs, now_ms());
        let stop = match r {
            Ok(None) => None,
            Ok(Some(code)) => Some(code),
            Err(e) => {
                log::warn!(target: "sync", "re-join after restore failed: {e}");
                Some("E_DB")
            }
        };
        if let Some(code) = stop {
            cfg.last_stat = stat;
            st.status.lock().rejoin = true;
            finish(app, &st, engine, cfg, None, Some(code), started);
            return;
        }
        st.status.lock().rejoin = false;
        st.save_gen(&engine.instance, engine.gen_outside);
        cfg.last_stat = stat_timed(&path);
        let _ = app.emit(crate::commands::user::CHANGED_EVENT, json!({"area": "all"}));
        finish(app, &st, engine, cfg, None, None, started);
        return;
    }
    // more siblings wait than one cycle reads (§9.2): the next cycle follows soon
    if inputs.more_siblings {
        st.poke(Msg::Changed);
    }
    engine.predecode(&inputs); // outside the database lock
    // a valid version of the file: kept locally (`sync::history`), once per content
    if let (true, Some(bytes), Some(dir)) = (inputs.decoded.borrow().is_some(), &inputs.main, st.history_dir()) {
        if let Err(e) = history::save(&dir, bytes, now_ms()) {
            log::warn!(target: "sync", "keeping a version of the sync file failed: {e}");
        }
    }
    let at = now_ms();
    let opts = CycleOpts { create: false, accept_other: false, lists_siblings: true, ..Default::default() };
    let applied = service::apply_in(&*user, engine, &*content, &inputs, at, &opts);
    let (mut report, job) = match applied {
        Ok(x) => x,
        Err(e) => {
            log::warn!(target: "sync", "cycle failed: {e}");
            finish(app, &st, engine, cfg, None, Some("E_DB"), started);
            return;
        }
    };
    // safe point: the merge is committed with the mirror; a write not started is simply due again
    // at the next start (the file lacks the mirror's changes, §9.1 step 9)
    let job = match job {
        Some(job) if st.cancelled() => {
            // the planned write is closed as unconfirmed (as while paused): the next start reads
            // first and writes the difference (§9.4 journal flag)
            let _ = user.with(|c| service::confirm(c, engine, &*content, &job, None));
            report.error = Some("E_CANCELLED");
            None
        }
        j => j,
    };
    drop(inputs);
    let memo_at = engine.sibling_now(at);
    engine.siblings.judged(&report.siblings, memo_at);
    if report.error == Some("E_REJOIN") {
        // a replacing restore landed after the check above: the next cycle re-joins
        st.status.lock().rejoin = true;
    }
    cfg.last_stat = stat;
    if let Some(job) = job.as_ref().filter(|_| cfg.paused.is_some()) {
        // paused: nothing is written until "Sync now"; the changes stay captured
        let _ = user.with(|c| service::confirm(c, engine, &*content, job, None));
    } else if let Some(job) = job {
        let history_dir = st.history_dir();
        // the own bytes must decode before they leave; then they are kept locally like every version
        let checked = service::check_own(engine, &job);
        if let (Ok(()), Some(dir)) = (&checked, &history_dir) {
            if let Err(e) = history::save(dir, &job.bytes, now_ms()) {
                log::warn!(target: "sync", "keeping the written version failed: {e}");
            }
        }
        let (p, j) = (path.clone(), job.clone());
        let written = checked.and_then(|_| {
            timed(WRITE_TIMEOUT, move || service::write_file(&FsFile::new(p), &j))
                .unwrap_or_else(|| Err(std::io::Error::new(std::io::ErrorKind::TimedOut, "the folder does not answer")))
        });
        let ok = service::confirm_written(&*user, engine, &*content, &job, written, &mut report).unwrap_or(false);
        if report.own_invalid {
            if let Some(dir) = &history_dir {
                match history::save_failed(dir, &job.bytes, now_ms()) {
                    Ok(p) => log::warn!(target: "sync", "own bytes that failed their check kept as {:?}", p.file_name().unwrap_or_default()),
                    Err(e) => log::warn!(target: "sync", "keeping own bytes that failed their check failed: {e}"),
                }
            }
        }
        if report.error == Some("E_CHANGED") {
            // another device wrote meanwhile: read again soon, nothing was overwritten
            st.poke(Msg::Changed);
        }
        if ok {
            st.save_gen(&engine.instance, engine.gen_outside);
            engine.siblings.confirmed(memo_at);
            cfg.last_stat = stat_timed(&path);
            report.sent = std::mem::take(&mut engine.sent);
        }
    }
    // renames of merged siblings (also those a provider refused before), outside the main slot;
    // the memo follows every rename, so the next idle check compares against the folder as it is
    let memo_at = engine.sibling_now(now_ms());
    if !st.cancelled() && !engine.siblings.to_retire(memo_at).is_empty() {
        let wall = engine.wall(at);
        service::retire(&file, &mut engine.siblings, wall, memo_at);
    }
    if report.applied > 0 {
        let _ = app.emit(crate::commands::user::CHANGED_EVENT, json!({"area": "all"}));
    }
    emit_quiet(app, engine);
    let err = report.error;
    finish(app, &st, engine, cfg, Some(&report), err, started);
}

fn finish(app: &AppHandle, st: &SyncState, engine: &Engine, cfg: &mut Config, report: Option<&Report>, err: Option<&'static str>, started: Instant) {
    let user = app.state::<UserStore>();
    let now = now_ms();
    cfg.last_failed = err.is_some();
    match err {
        None => {
            cfg.failures = 0;
            cfg.write_failures = 0;
        }
        // another device's write came first, the file was found under a new name, the app quits:
        // no failure
        Some("E_CHANGED" | "E_MOVED" | "E_CANCELLED") => {}
        Some(e) => {
            cfg.failures = cfg.failures.saturating_add(1);
            if matches!(e, "E_WRITE" | "E_VERIFY") {
                cfg.write_failures = cfg.write_failures.saturating_add(1);
            }
        }
    }
    let own_invalid = report.is_some_and(|r| r.own_invalid);
    if cfg.paused.is_none() && (own_invalid || cfg.write_failures >= PAUSE_AFTER) {
        let code = err.unwrap_or("E_VERIFY");
        log::warn!(target: "sync", "writing paused after {} failed writes ({code}); \"Sync now\" resumes", cfg.write_failures);
        cfg.paused = Some(code);
    }
    match err {
        // §9.6: only a file that stays invalid offers Repair, not one that cannot be read yet
        Some(e) if invalid_file(e) => {
            cfg.first_invalid_at.get_or_insert(now);
        }
        Some(_) => {}
        None => cfg.first_invalid_at = None,
    }
    let (pending, conflicts) = user.with(|c| {
        db::set_meta(c, "config", &cfg.to_json())?;
        Ok((db::dirty_count(c)? + db::has_captures(c)? as i64, c.query_row("SELECT count(*) FROM sync_conflict", [], |r| r.get(0))?))
    })
    .unwrap_or((0, 0));
    let own = format!("device:{}", engine.device_id);
    let last_foreign = engine.mirror.get("device").and_then(|m| {
        m.values()
            .filter(|r| r.id != own && !r.del.v)
            .filter_map(|r| Some((r.f.get("name")?.v.as_str()?.to_string(), r.f.get("lastSyncAt")?.v.as_i64()?)))
            .max_by_key(|x| x.1)
    });
    let ms = started.elapsed().as_millis() as u64;
    {
        let mut s = st.status.lock();
        s.linked = true;
        s.state = match err {
            _ if cfg.paused.is_some() => "paused".into(),
            Some(e) => state_of(e).into(),
            None if report.is_some_and(|r| r.read_only) => "readOnly".into(),
            None => "synced".into(),
        };
        s.error = err.or(cfg.paused).map(str::to_string);
        s.consecutive_failures = cfg.failures;
        s.file = Some(cfg.path.clone());
        s.device_name = engine.name.clone();
        s.device_id = engine.device_id.clone();
        s.encrypted = cfg.encrypted;
        if err.is_none() {
            s.last_sync_at = Some(now);
        }
        s.last_cycle_ms = Some(ms);
        s.rev = engine.max_rev_seen;
        s.pending_changes = pending;
        s.unplaced = engine.pending.len();
        s.not_synced = engine.not_synced.len();
        s.conflicts = conflicts;
        s.held = engine.held.len();
        s.held_deletes = engine.held_deletes.len();
        if let Some(r) = report {
            s.refused = r.refused;
            s.read_only = r.read_only;
            s.warnings = r.warnings.iter().take(10).cloned().collect();
        }
        (s.siblings_waiting, s.siblings_refused, s.sibling_list) = engine.siblings.summary();
        s.repair_offered = cfg.first_invalid_at.is_some_and(|t| now - t > 86_400_000);
        s.last_foreign = last_foreign;
        s.user_paused = cfg.user_paused;
        if err.is_none() {
            s.next_retry_at = None;
        }
        if err != Some("E_CANCELLED") {
            s.last_run = Some(RunSummary {
                at: now,
                ms,
                error: err.map(str::to_string),
                wrote: report.is_some_and(|r| r.confirmed),
                sent: report.map(|r| count_list(&r.sent)).unwrap_or_default(),
                received: report.map(|r| count_list(&r.received)).unwrap_or_default(),
            });
        }
    }
    if let Some(r) = report {
        log::info!(
            target: "sync",
            "cycle {} ms: rev {}, wrote {}, confirmed {}, folded {}, applied {}, copies {}, refused {}, unplaced {}",
            ms, r.rev.max(engine.max_rev_seen), r.wrote, r.confirmed, r.folded, r.applied, r.copies.len(), r.refused, engine.pending.len()
        );
    } else if let Some(e) = err {
        log::info!(target: "sync", "cycle {ms} ms: {e}");
    }
    emit_status(app, st);
}

/// Starts the worker (once, after `user.db` is open).
pub fn start(app: &AppHandle) {
    let Some(st) = app.try_state::<SyncState>() else { return };
    machine::set_app_identifier(&app.config().identifier);
    if let Some(user) = app.try_state::<UserStore>() {
        st.load(&user);
    }
    let (tx, rx) = mpsc::channel::<Msg>();
    *st.tx.lock() = Some(tx);
    let app = app.clone();
    std::thread::Builder::new()
        .name("sync".into())
        .spawn(move || {
            let mut sch = Scheduler::new(Instant::now());
            sch.set_user_paused(app.state::<SyncState>().status.lock().user_paused, Instant::now());
            let mut last_stat = Instant::now();
            loop {
                let first = rx.recv_timeout(sch.wait(Instant::now(), TICK));
                if matches!(first, Err(RecvTimeoutError::Disconnected)) {
                    return;
                }
                // every trigger that waits is taken now: several of them make one cycle
                let mut quit = None;
                for msg in first.into_iter().chain(std::iter::from_fn(|| rx.try_recv().ok())) {
                    let now = Instant::now();
                    match msg {
                        Msg::Quit(ack) => quit = Some(ack),
                        Msg::Now => sch.on_now(now),
                        Msg::Changed => sch.on_changed(now),
                        Msg::Focus => sch.on_focus(now),
                        Msg::Paused(p) => sch.set_user_paused(p, now),
                    }
                }
                let st = app.state::<SyncState>();
                let linked = st.engine.lock().is_some();
                record_parked_place(&app);
                record_parked_prefs(&app);
                if let Some(ack) = quit {
                    // one last cycle within the quit budget, unless the user paused sync
                    if linked && !sch.user_paused() && !st.cancelled() {
                        caught(&app, "the last sync cycle", || run_cycle(&app, false));
                    }
                    let _ = ack.send(());
                    return;
                }
                if !linked {
                    sch.clear();
                    continue;
                }
                // a new link starts unpaused, a loaded one as it was stored
                let paused_now = st.status.lock().user_paused;
                if paused_now != sch.user_paused() {
                    sch.set_user_paused(paused_now, Instant::now());
                }
                // local changes: stamp them now (§9.3) and sync 5 s later
                let captured = app.try_state::<UserStore>().is_some_and(|u| u.with(|c| Ok(db::has_captures(c)?)).unwrap_or(false));
                if captured {
                    caught(&app, "the stamp pass", || stamp_now(&app));
                    if sch.due().is_none() {
                        sch.on_changed(Instant::now());
                    }
                }
                let file_changed = !sch.user_paused() && last_stat.elapsed() >= STAT_EVERY && {
                    last_stat = Instant::now();
                    let g = st.engine.lock();
                    g.as_ref().is_some_and(|(_, cfg)| stat_timed(Path::new(&cfg.path)) != cfg.last_stat)
                };
                let now = Instant::now();
                if !sch.should_fire(now, file_changed) {
                    continue;
                }
                let force = sch.fired(now);
                caught(&app, "a sync cycle", || run_cycle(&app, force));
                let status = st.status();
                // a sibling to read or rename again (§9.2): at its time, not before the debounce
                let sibling_in = st.engine.lock().as_ref().and_then(|(e, _)| {
                    let (t, now) = (e.siblings.next_due()?, e.sibling_now(now_ms()));
                    Some(Duration::from_millis((t - now).max(0) as u64))
                });
                let error = status.error.as_deref().map(static_code);
                let done = Instant::now();
                sch.finished(
                    done,
                    Outcome { error: error.filter(|e| !matches!(*e, "E_MOVED" | "E_CANCELLED")), write_paused: status.state == "paused" && !status.user_paused, sibling_in },
                );
                // the time of the next attempt as the scheduler decided it (status only)
                let next = sch.retry_in(done).map(|d| now_ms() + d.as_millis() as i64);
                if status.next_retry_at != next {
                    st.status.lock().next_retry_at = next;
                    emit_status(&app, &st);
                }
                // a caller found the cycle running, or the file was found under a new name: at once
                if st.gate.take_rerun() || error == Some("E_MOVED") {
                    sch.on_now(Instant::now());
                }
            }
        })
        .ok();
}

/// The `'static` code of a status error (an unknown one counts as an error that needs the user).
fn static_code(code: &str) -> &'static str {
    const KNOWN: &[&str] = &[
        "E_TIMEOUT", "E_IO", "E_MISSING", "E_PLACEHOLDER", "E_CHANGED", "E_VERIFY", "E_WRITE", "E_REJOIN", "E_CANCELLED", "E_MOVED", "E_EMPTY",
        "E_TRUNCATED", "E_ENDMARK", "E_CHUNK_HASH", "E_CHUNK_TAG", "E_CHUNK_DEFLATE", "E_RECORD", "E_CHUNK_ORDER", "E_HEADER", "E_MAC",
    ];
    KNOWN.iter().find(|k| **k == code).copied().unwrap_or("E_OTHER")
}

/// Pauses (`true`) or resumes sync by the user's choice (Settings › Sync, the status indicator).
/// While paused nothing is read or written; changes are still captured with their stamps and
/// synced after resuming, which runs a cycle at once. The choice is kept across restarts.
pub fn set_user_paused(app: &AppHandle, paused: bool) -> Result<Status> {
    let st = app.state::<SyncState>();
    let user = app.state::<UserStore>();
    {
        let mut g = st.engine.lock();
        let Some((_, cfg)) = g.as_mut() else { return Err(invalid("sync.err.notLinked")) };
        cfg.user_paused = paused;
        let json = cfg.to_json();
        user.with(|c| Ok(db::set_meta(c, "config", &json)?))?;
    }
    log::info!(target: "sync", "sync {} by the user", if paused { "paused" } else { "resumed" });
    {
        let mut s = st.status.lock();
        s.user_paused = paused;
        s.next_retry_at = None;
        if paused {
            s.state = "paused".into();
        } else if s.state == "paused" && s.error.is_none() {
            s.state = "syncing".into();
        }
    }
    st.poke(Msg::Paused(paused));
    emit_status(app, &st);
    Ok(st.status())
}

/// Runs a step of the sync worker so that a panic in it never takes the app down: it is logged,
/// the engine is reloaded from `user.db` (memory may be half way through a cycle), and writing
/// pauses with `E_PANIC` until "Sync now".
fn caught(app: &AppHandle, what: &str, f: impl FnOnce()) {
    let Err(panic) = std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)) else { return };
    let msg = panic.downcast_ref::<&str>().map(|s| s.to_string()).or_else(|| panic.downcast_ref::<String>().cloned()).unwrap_or_default();
    log::error!(target: "sync", "{what} panicked: {}", crate::applog::clip(&crate::applog::scrub_quotes(&msg), 300));
    let (Some(st), Some(user)) = (app.try_state::<SyncState>(), app.try_state::<UserStore>()) else { return };
    if let Some(mut g) = st.engine.try_lock_for(Duration::from_secs(5)) {
        if let Some((e, cfg)) = g.as_mut() {
            e.siblings = Default::default();
            if let Err(err) = user.with(|c| Ok(db::load_engine(c, e)?)) {
                log::warn!(target: "sync", "reloading the sync state after a panic failed: {err}");
            }
            cfg.paused = Some("E_PANIC");
            cfg.failures = cfg.failures.saturating_add(1);
            cfg.last_failed = true;
        }
    }
    {
        let mut s = st.status.lock();
        s.state = "paused".into();
        s.error = Some("E_PANIC".into());
    }
    emit_status(app, &st);
}

/// The stamp pass alone (§9.3): captured changes get their stamps within seconds.
fn stamp_now(app: &AppHandle) {
    let (Some(st), Some(user)) = (app.try_state::<SyncState>(), app.try_state::<UserStore>()) else { return };
    let mut g = st.engine.lock();
    let Some((engine, _)) = g.as_mut() else { return };
    if let Err(e) = user.with(|c| service::stamp(c, engine)) {
        log::warn!(target: "sync", "stamp pass failed: {e}");
    }
    let pending = user.with(|c| Ok(db::dirty_count(c)?)).unwrap_or(0);
    st.status.lock().pending_changes = pending;
}
