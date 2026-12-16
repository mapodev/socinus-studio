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

pub const STATUS_EVENT: &str = "sync-status-changed";
pub const FILE_NAME: &str = "Socinus Sync.sscloud";
const READ_TIMEOUT: Duration = Duration::from_secs(20);
const STAT_TIMEOUT: Duration = Duration::from_secs(5);
const WRITE_TIMEOUT: Duration = Duration::from_secs(60);
const TICK: Duration = Duration::from_secs(2);
const STAT_EVERY: Duration = Duration::from_secs(10);
const PERIOD: Duration = Duration::from_secs(120);
const DEBOUNCE: Duration = Duration::from_secs(5);
const QUIT_BUDGET: Duration = Duration::from_secs(3);
/// Retries after failed cycles back off from 15 s to this.
const MAX_BACKOFF: Duration = Duration::from_secs(15 * 60);
/// Consecutive write or verify failures after which writing pauses until "Sync now".
const PAUSE_AFTER: u32 = 5;
/// While paused, the file is read this rarely (nothing is written).
const PAUSED_PERIOD: Duration = MAX_BACKOFF;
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
    /// Failed cycles in a row (the retries back off from 15 s to 15 min).
    pub consecutive_failures: u32,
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
}

impl Config {
    fn from(v: &Value) -> Self {
        Config {
            path: v["path"].as_str().unwrap_or("").into(),
            encrypted: v["encrypted"] == true,
            first_invalid_at: v["firstInvalidAt"].as_i64(),
            last_stat: v["lastStat"].as_array().and_then(|a| Some((a.first()?.as_u64()?, a.get(1)?.as_i64()?))),
            ..Default::default()
        }
    }
    fn to_json(&self) -> Value {
        json!({"path": self.path, "encrypted": self.encrypted, "firstInvalidAt": self.first_invalid_at, "lastStat": self.last_stat.map(|(l, m)| json!([l, m]))})
    }
}

enum Msg {
    Now,
    Changed,
    Focus,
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
        SyncState { engine: Mutex::new(None), status: Mutex::new(Status { state: "unlinked".into(), ..Default::default() }), tx: Mutex::new(None), dir, place: Mutex::new(None), devices_seen: Mutex::new(Vec::new()), prefs_parked: Mutex::new(ParkedPrefs::default()) }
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
            let state = if e.status == "removed" { "removed" } else { "syncing" };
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

    /// On quit: one last cycle when something is waiting (at most 3 s).
    pub fn flush(&self) {
        let (tx, rx) = mpsc::channel();
        self.poke(Msg::Quit(tx));
        let _ = rx.recv_timeout(QUIT_BUDGET);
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
    timed(STAT_TIMEOUT, move || stat_of(&p)).flatten()
}

/// The siblings beside the file (§9.2) with size and time, with a timeout (`None` also when the
/// folder does not answer): a copy that grows or is replaced under its name counts as a change.
fn siblings_timed(path: &Path) -> Option<Vec<Listed>> {
    let p = path.to_path_buf();
    timed_in(&SIBLING_SLOT, STAT_TIMEOUT, move || FsFile::new(p).list_siblings().ok()).flatten()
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
        "E_OTHER_SET" => "otherSet",
        // E_VERIFY: an own write not confirmed; E_PLACEHOLDER: iCloud still downloads the file;
        // E_CHANGED: another device wrote between the read and the write
        "E_TIMEOUT" | "E_IO" | "E_REJOIN" | "E_VERIFY" | "E_PLACEHOLDER" | "E_CHANGED" => "waiting",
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

/// One cycle now (worker thread or a command). `force` skips the idle check.
pub fn run_cycle(app: &AppHandle, force: bool) {
    let Some(st) = app.try_state::<SyncState>() else { return };
    let Some(user) = app.try_state::<UserStore>() else { return };
    let started = Instant::now();
    let mut guard = st.engine.lock();
    let Some((engine, cfg)) = guard.as_mut() else { return };
    if engine.status == "removed" {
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
        }
    }
    // renames of merged siblings (also those a provider refused before), outside the main slot;
    // the memo follows every rename, so the next idle check compares against the folder as it is
    let memo_at = engine.sibling_now(now_ms());
    if !engine.siblings.to_retire(memo_at).is_empty() {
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
        // another device's write came first: no failure, the next cycle follows at once
        Some("E_CHANGED") => {}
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
            let mut due: Option<Instant> = Some(Instant::now() + Duration::from_secs(3));
            let mut last_run = Instant::now();
            let mut last_focus = Instant::now() - PERIOD;
            let mut last_stat = Instant::now();
            let mut forced = true; // the first cycle after start reads the file in any case
            loop {
                let wait = due.map_or(TICK, |d| d.saturating_duration_since(Instant::now()).min(TICK));
                let msg = rx.recv_timeout(wait);
                let linked = app.state::<SyncState>().engine.lock().is_some();
                record_parked_place(&app);
                record_parked_prefs(&app);
                match msg {
                    Ok(Msg::Quit(ack)) => {
                        if linked {
                            caught(&app, "the last sync cycle", || run_cycle(&app, false));
                        }
                        let _ = ack.send(());
                        return;
                    }
                    Ok(Msg::Now) => {
                        forced = true;
                        due = Some(Instant::now());
                    }
                    Ok(Msg::Changed) => due = Some(Instant::now() + DEBOUNCE),
                    Ok(Msg::Focus) if last_focus.elapsed() > Duration::from_secs(30) => {
                        last_focus = Instant::now();
                        due = Some(Instant::now());
                    }
                    Ok(Msg::Focus) => {}
                    Err(RecvTimeoutError::Disconnected) => return,
                    Err(RecvTimeoutError::Timeout) => {}
                }
                if !linked {
                    due = None;
                    continue;
                }
                // local changes: stamp them now (§9.3) and sync 5 s later
                let captured = app.try_state::<UserStore>().is_some_and(|u| u.with(|c| Ok(db::has_captures(c)?)).unwrap_or(false));
                if captured {
                    caught(&app, "the stamp pass", || stamp_now(&app));
                    if due.is_none() {
                        due = Some(Instant::now() + DEBOUNCE);
                    }
                }
                let file_changed = last_stat.elapsed() >= STAT_EVERY && {
                    last_stat = Instant::now();
                    let st = app.state::<SyncState>();
                    let g = st.engine.lock();
                    g.as_ref().is_some_and(|(_, cfg)| stat_timed(Path::new(&cfg.path)) != cfg.last_stat)
                };
                // paused: only rare read cycles until "Sync now" (which forces one)
                let paused = !forced && app.state::<SyncState>().status.lock().state == "paused";
                let periodic = last_run.elapsed() >= if paused { PAUSED_PERIOD } else { PERIOD };
                let fire = if paused { periodic } else { due.is_some_and(|d| Instant::now() >= d) || file_changed || periodic };
                if fire {
                    due = None;
                    last_run = Instant::now();
                    let force = std::mem::take(&mut forced);
                    caught(&app, "a sync cycle", || run_cycle(&app, force));
                    let status = app.state::<SyncState>().status();
                    if status.state == "paused" {
                        due = Some(Instant::now() + PAUSED_PERIOD);
                    } else if status.consecutive_failures > 0 {
                        due = Some(Instant::now() + backoff_after(status.consecutive_failures));
                    }
                    // a sibling to read or rename again (§9.2): at its time, not before the
                    // debounce; a failed cycle keeps its own backoff
                    let next = app.state::<SyncState>().engine.lock().as_ref().and_then(|(e, _)| Some((e.siblings.next_due()?, e.sibling_now(now_ms()))));
                    if let Some((t, now)) = next.filter(|_| status.error.is_none()) {
                        let wait = Duration::from_millis((t - now).max(0) as u64).max(DEBOUNCE);
                        let at = Instant::now() + wait;
                        due = Some(due.map_or(at, |d| d.min(at)));
                    }
                }
            }
        })
        .ok();
}

/// The wait after `n` failed cycles in a row: 15 s, doubled per failure, at most [`MAX_BACKOFF`].
fn backoff_after(n: u32) -> Duration {
    Duration::from_secs(15).saturating_mul(1u32 << n.saturating_sub(1).min(10)).min(MAX_BACKOFF)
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

// ---- linking and settings (commands) ---------------------------------------------------------------

fn check_name(name: &str) -> Result<String> {
    let n = name.trim();
    if n.is_empty() || n.chars().count() > 80 {
        return Err(invalid("sync.err.deviceName"));
    }
    Ok(n.to_string())
}

fn check_passphrase(p: Option<&str>) -> Result<Option<String>> {
    match p.filter(|p| !p.is_empty()) {
        None => Ok(None),
        Some(p) if p.chars().count() > 256 => Err(invalid("sync.err.passphrase")),
        Some(p) if super::crypto::passphrase_ok(p) => Ok(Some(p.to_string())),
        Some(_) => Err(invalid("sync.err.passphrase")),
    }
}

fn check_path(p: &str) -> Result<PathBuf> {
    if p.is_empty() || p.len() > 4096 || p.contains('\0') {
        return Err(invalid("sync.err.path"));
    }
    // a link the user chose is followed once here, so the stored path is the real file or folder
    let path = PathBuf::from(p);
    let probe = path.clone();
    Ok(timed(STAT_TIMEOUT, move || resolved(&probe)).unwrap_or(path))
}

/// What a file holds before joining it (no key needed for the header).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Inspect {
    pub valid: bool,
    pub error: Option<String>,
    pub encrypted: bool,
    pub devices: Vec<String>,
    pub preview: Option<db::Preview>,
}

/// Reads a candidate file: header, devices and (with the key, when needed) the join preview.
pub fn inspect(app: &AppHandle, file: &str, passphrase: Option<&str>) -> Result<Inspect> {
    let path = check_path(file)?;
    let bytes = TimedFile::new(&path).read().ok().flatten().ok_or_else(|| invalid("E_MISSING"))?;
    let header = match read_header(&bytes) {
        Ok(h) => h,
        Err(e) => return Ok(Inspect { valid: false, error: Some(e.code.into()), encrypted: false, devices: vec![], preview: None }),
    };
    let st = app.state::<SyncState>();
    let mut e = st.new_engine("0000000000000000", "probe", passphrase.map(str::to_string), None);
    let encrypted = header.enc.is_some();
    match e.decode(&bytes) {
        Err(err) => Ok(Inspect { valid: false, error: Some(err.code.into()), encrypted, devices: vec![], preview: None }),
        Ok(dec) => {
            let devices = dec.state.get("device").map(|m| m.values().filter(|r| !r.del.v).filter_map(|r| r.f.get("name")?.v.as_str().map(str::to_string)).take(50).collect()).unwrap_or_default();
            let store = content_of(app);
            let content: Box<dyn Content + '_> = match &store {
                Some(s) => Box::new(StoreContent::new(s)),
                None => Box::new(NoContent),
            };
            let user = app.state::<UserStore>();
            let preview = user.with(|c| service::preview(c, &mut e, &*content, Some(&dec.state), now_ms()))?;
            Ok(Inspect { valid: true, error: None, encrypted, devices, preview: Some(preview) })
        }
    }
}

/// Creates `<folder>/Socinus Sync.sscloud` (or joins `file`) and links this installation.
pub fn link(app: &AppHandle, create_in: Option<&str>, open: Option<&str>, device_name: &str, passphrase: Option<&str>, accept_other: bool) -> Result<Status> {
    let name = check_name(device_name)?;
    let pass = check_passphrase(passphrase)?;
    let path = match (create_in, open) {
        (Some(folder), None) => {
            let dir = check_path(folder)?;
            if !meta_timed(&dir)?.is_some_and(|m| m.is_dir()) {
                return Err(invalid("sync.err.folder"));
            }
            let p = dir.join(FILE_NAME);
            if meta_timed(&p)?.is_some() {
                return Err(invalid("sync.err.exists"));
            }
            // iCloud keeps the file online only, or a conflicted copy waits: the file exists
            let probe = p.clone();
            if timed(STAT_TIMEOUT, move || FsFile::new(probe).occupied()).ok_or_else(|| invalid("E_TIMEOUT"))? {
                return Err(invalid("sync.err.exists"));
            }
            p
        }
        (None, Some(file)) => {
            let p = check_path(file)?;
            if !p.extension().is_some_and(|x| x.eq_ignore_ascii_case("sscloud")) || !meta_timed(&p)?.is_some_and(|m| m.is_file()) {
                return Err(invalid("sync.err.notSscloud"));
            }
            p
        }
        _ => return Err(invalid("sync.err.path")),
    };
    let st = app.state::<SyncState>();
    let user = app.state::<UserStore>();
    let store = content_of(app);
    let content: Box<dyn Content + '_> = match &store {
        Some(s) => Box::new(StoreContent::new(s)),
        None => Box::new(NoContent),
    };
    let device_id = super::studio::random_uid()[..16].to_string();
    let creating = create_in.is_some();
    let salt = (creating && pass.is_some()).then(super::crypto::random_salt);
    let mut engine = st.new_engine(&device_id, &name, pass.clone(), salt);
    let file = TimedFile::new(&path);
    let at = now_ms();
    let encrypted;
    if creating {
        encrypted = pass.is_some();
        let sync_id = super::studio::random_uid();
        service::link_in(&*user, &mut engine, &*content, &file, &sync_id, None, at)?;
    } else {
        let bytes = file.read().ok().flatten().ok_or_else(|| invalid("E_MISSING"))?;
        let dec = engine.decode(&bytes).map_err(|e| invalid(e.code))?;
        encrypted = dec.header.enc.is_some();
        let _ = accept_other;
        let id = dec.header.sync_id.clone();
        service::link_in(&*user, &mut engine, &*content, &file, &id, Some(&dec.state), at)?;
    }
    st.save_passphrase(pass.as_deref());
    st.save_gen(&engine.instance, engine.gen_outside);
    let cfg = Config { path: path.to_string_lossy().into_owned(), encrypted, first_invalid_at: None, last_stat: stat_timed(&path), ..Default::default() };
    user.with(|c| Ok(db::set_meta(c, "config", &cfg.to_json())?))?;
    {
        let mut s = st.status.lock();
        *s = Status { linked: true, state: "synced".into(), file: Some(cfg.path.clone()), device_name: name, device_id, encrypted, last_sync_at: Some(at), ..Default::default() };
    }
    engine.quiet_changed.clear();
    *st.engine.lock() = Some((engine, cfg));
    log::info!(target: "sync", "linked ({}, encrypted {encrypted})", if creating { "created" } else { "joined" });
    let _ = app.emit(crate::commands::user::CHANGED_EVENT, json!({"area": "all"}));
    let _ = app.emit(SHARED_EVENT, json!({"prefs": true, "places": true, "linked": true}));
    emit_status(app, &st);
    Ok(st.status())
}

/// Stops syncing; the data stay (§9.5 unlink).
pub fn unlink(app: &AppHandle) -> Result<Status> {
    let st = app.state::<SyncState>();
    let user = app.state::<UserStore>();
    *st.engine.lock() = None;
    super::engine::forget_keys();
    user.with(|c| {
        db::set_enabled(c, false)?;
        c.execute("DELETE FROM sync_meta WHERE key = 'config'", [])?;
        c.execute("DELETE FROM sync_capture", [])?;
        Ok(())
    })?;
    st.save_passphrase(None);
    *st.status.lock() = Status { state: "unlinked".into(), ..Default::default() };
    log::info!(target: "sync", "unlinked");
    emit_status(app, &st);
    Ok(st.status())
}

/// "Connect a phone": the join link of the linked file and its QR code (`sync::phone`).
pub fn phone_link(app: &AppHandle) -> Result<super::phone::PhoneLink> {
    let st = app.state::<SyncState>();
    // Only copy under the lock (a running cycle holds it during file access); build outside.
    let (sync_id, path) = {
        let g = st.engine.lock();
        let Some((e, cfg)) = g.as_ref() else { return Err(invalid("sync.err.notLinked")) };
        (e.sync_id.clone(), cfg.path.clone())
    };
    let sync_id = sync_id.ok_or_else(|| invalid("sync.err.notLinked"))?;
    let home = dirs::home_dir();
    super::phone::phone_link(&sync_id, Path::new(&path), home.as_deref()).ok_or_else(|| invalid("sync.err.phoneLink"))
}

/// One device of the registry (§13).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceView {
    pub id: String,
    pub name: String,
    pub platform: String,
    pub app: String,
    pub app_version: String,
    pub last_sync_at: i64,
    pub own: bool,
    pub clock_ahead: bool,
}

pub fn devices(app: &AppHandle) -> Vec<DeviceView> {
    let st = app.state::<SyncState>();
    // a cycle holding the engine (slow cloud file access): the list as last read
    let Some(g) = st.engine.try_lock_for(OFFER_WAIT) else { return st.devices_seen.lock().clone() };
    let list = g.as_ref().map(|(e, _)| device_views(e, now_ms())).unwrap_or_default();
    *st.devices_seen.lock() = list.clone();
    list
}

fn device_views(e: &Engine, wall: i64) -> Vec<DeviceView> {
    let mut out: Vec<DeviceView> = e
        .mirror
        .get("device")
        .into_iter()
        .flat_map(|m| m.values())
        .filter(|r| !r.del.v)
        .map(|r| {
            let s = |k: &str| r.f.get(k).and_then(|f| f.v.as_str()).unwrap_or("").to_string();
            let id = r.id.trim_start_matches("device:").to_string();
            let newest_ms = super::hlc::parse(r.max_h()).map(|h| h.ms).unwrap_or(0);
            DeviceView {
                own: id == e.device_id,
                id,
                name: s("name"),
                platform: s("platform"),
                app: s("app"),
                app_version: s("appVersion"),
                last_sync_at: r.f.get("lastSyncAt").and_then(|f| f.v.as_i64()).unwrap_or(0),
                clock_ahead: newest_ms > wall + super::hlc::SKEW_LIMIT_MS,
            }
        })
        .collect();
    out.sort_by(|a, b| b.own.cmp(&a.own).then(b.last_sync_at.cmp(&a.last_sync_at)));
    out.truncate(50);
    out
}

/// Local edits of the own or another device's record (rename, forget).
fn device_edit(app: &AppHandle, f: impl FnOnce(&mut Engine, &mut db::DbLocal<'_>) -> rusqlite::Result<()>) -> Result<()> {
    let st = app.state::<SyncState>();
    let user = app.state::<UserStore>();
    {
        let mut g = st.engine.lock();
        let (e, _) = g.as_mut().ok_or_else(|| invalid("sync.err.notLinked"))?;
        let before = e.mirror.clone();
        let cat = e.cat.clone();
        user.with(|c| {
            let tx = c.transaction()?;
            let mut local = db::DbLocal::new(&tx, &NoContent, &cat);
            let r = f(e, &mut local).and_then(|_| local.check()).and_then(|_| db::save_engine(&tx, e, &before)).and_then(|_| tx.commit());
            if let Err(err) = r {
                // memory follows the rolled back database
                e.mirror = before;
                let _ = db::load_engine(c, e);
                return Err(err.into());
            }
            Ok(())
        })?;
    }
    st.sync_now();
    Ok(())
}

pub fn rename_device(app: &AppHandle, name: &str) -> Result<()> {
    let name = check_name(name)?;
    device_edit(app, |e, l| {
        e.rename(l, &name, now_ms());
        Ok(())
    })?;
    app.state::<SyncState>().status.lock().device_name = name;
    Ok(())
}

pub fn forget_device(app: &AppHandle, device_id: &str) -> Result<()> {
    if !super::hlc::is_device_id(device_id) {
        return Err(invalid("sync.err.device"));
    }
    let st = app.state::<SyncState>();
    if st.status.lock().device_id == device_id {
        return Err(invalid("sync.err.ownDevice"));
    }
    device_edit(app, |e, l| {
        let id = format!("device:{device_id}");
        if get(&e.mirror, "device", &id).is_some_and(|r| !r.del.v) {
            let wall = now_ms();
            let k = super::engine::key("device", &id);
            let _ = e.capture(l, &k, &["$del".to_string()], wall);
        }
        Ok(())
    })
}

/// §5.8: the answer to the returning-device prompt.
pub fn resolve_held(app: &AppHandle, keep: bool) -> Result<()> {
    device_edit(app, |e, l| {
        e.resolve(l, if keep { "keep" } else { "remove" }, Some(now_ms()));
        Ok(())
    })
}

/// The answer to held mass deletes: apply them here too, or keep the entries (restored everywhere).
pub fn resolve_deletes(app: &AppHandle, apply: bool) -> Result<()> {
    device_edit(app, |e, l| db::resolve_deletes(e, l, apply, now_ms()))?;
    app.state::<SyncState>().status.lock().held_deletes = 0;
    let _ = app.emit(crate::commands::user::CHANGED_EVENT, json!({"area": "all"}));
    Ok(())
}

/// §9.6 Repair: keeps the bad file as `<stem>.damaged-<date>.sscloud` and writes the local state.
pub fn repair(app: &AppHandle) -> Result<Status> {
    let st = app.state::<SyncState>();
    let user = app.state::<UserStore>();
    {
        let mut g = st.engine.lock();
        let (e, cfg) = g.as_mut().ok_or_else(|| invalid("sync.err.notLinked"))?;
        let path = PathBuf::from(&cfg.path);
        if let (Some(dir), Some(stem)) = (path.parent(), path.file_stem()) {
            // the damaged file is kept under a name of its own (never one an earlier repair took);
            // a repair that cannot move it aside writes nothing over it
            let bad = TimedFile::new(&path).read().map_err(|e| invalid(io_status(&e)))?;
            if let Some(bad) = bad {
                let now = now_ms();
                let secs = now.rem_euclid(86_400_000) / 1000;
                let sha8 = super::canon::sha256hex(&bad)[..8].to_string();
                let name = format!("{}.damaged-{}-{:02}{:02}{:02}-{sha8}.sscloud", stem.to_string_lossy(), chrono_day(now), secs / 3600, secs % 3600 / 60, secs % 60);
                let (from, to) = (path.clone(), dir.join(name));
                // the same bytes kept aside already (a repair within the same second): the copy suffices
                match timed(WRITE_TIMEOUT, move || if to.exists() { std::fs::remove_file(from) } else { std::fs::rename(from, to) }) {
                    Some(Ok(())) => {}
                    Some(Err(e)) => {
                        log::warn!(target: "sync", "repair stopped: the damaged file could not be kept aside: {e}");
                        return Err(invalid("sync.err.repairRename"));
                    }
                    None => return Err(invalid("E_TIMEOUT")),
                }
            }
        }
        let store = content_of(app);
        let content: Box<dyn Content + '_> = match &store {
            Some(s) => Box::new(StoreContent::new(s)),
            None => Box::new(NoContent),
        };
        let opts = CycleOpts { create: true, accept_other: false, lists_siblings: false, ..Default::default() };
        let r = service::cycle_in(&*user, e, &*content, &TimedFile::new(&path), now_ms(), &opts)?;
        if r.confirmed {
            st.save_gen(&e.instance, e.gen_outside);
            cfg.first_invalid_at = None;
            cfg.last_stat = stat_timed(&path);
        }
    }
    st.sync_now();
    Ok(st.status())
}

/// The name of a start-over file beside `old`: `Socinus Sync <day>.sscloud`, then
/// `Socinus Sync <day>.<n>.sscloud`. A ` <n>`, ` (<n>)` or `-<x>` suffix is what providers give
/// their conflicted copies (§9.2): such a name would be merged as a sibling of another file.
fn start_over_name(old: &str, day: &str, taken: impl Fn(&str) -> bool) -> Option<String> {
    use super::store::is_sibling_name;
    (1..100)
        .map(|n| if n == 1 { format!("Socinus Sync {day}.sscloud") } else { format!("Socinus Sync {day}.{n}.sscloud") })
        .find(|c| !taken(c) && !is_sibling_name(old, c) && !is_sibling_name(c, old))
}

/// Metadata of a path with a timeout (`Ok(None)`: it does not exist; `Err`: no answer).
fn meta_timed(p: &Path) -> Result<Option<std::fs::Metadata>> {
    let p = p.to_path_buf();
    timed(STAT_TIMEOUT, move || std::fs::metadata(p).ok()).ok_or_else(|| invalid("E_TIMEOUT"))
}

/// The sync file with every access in [`timed_in`]: a folder that does not answer (network mount,
/// provider download) fails the access at the limit instead of blocking the caller, who may hold
/// the engine (re-join on the sync thread, repair, link, start over). The siblings' accesses use
/// a slot of their own; reading a sibling (which may download it) has its own limit.
struct TimedFile<F> {
    inner: std::sync::Arc<F>,
    read: Duration,
    write: Duration,
    sibling_read: Duration,
}

impl TimedFile<FsFile> {
    fn new(path: impl Into<PathBuf>) -> Self {
        TimedFile { inner: std::sync::Arc::new(FsFile::new(path)), read: READ_TIMEOUT, write: WRITE_TIMEOUT, sibling_read: READ_TIMEOUT }
    }
}

impl<F: SyncFile + Send + Sync + 'static> TimedFile<F> {
    fn run_in<T: Send + 'static>(&self, slot: &'static AtomicBool, limit: Duration, op: impl FnOnce(&F) -> std::io::Result<T> + Send + 'static) -> std::io::Result<T> {
        let f = self.inner.clone();
        timed_in(slot, limit, move || op(&f)).unwrap_or_else(|| Err(std::io::Error::new(std::io::ErrorKind::TimedOut, "the folder does not answer")))
    }
    fn run<T: Send + 'static>(&self, limit: Duration, op: impl FnOnce(&F) -> std::io::Result<T> + Send + 'static) -> std::io::Result<T> {
        self.run_in(&MAIN_SLOT, limit, op)
    }
    fn run_sibling<T: Send + 'static>(&self, limit: Duration, op: impl FnOnce(&F) -> std::io::Result<T> + Send + 'static) -> std::io::Result<T> {
        self.run_in(&SIBLING_SLOT, limit, op)
    }
}

impl<F: SyncFile + Send + Sync + 'static> SyncFile for TimedFile<F> {
    fn name(&self) -> String {
        self.inner.name()
    }
    fn stat(&self) -> std::io::Result<Option<super::store::FileStat>> {
        self.run(self.read, |f| f.stat())
    }
    fn read(&self) -> std::io::Result<Option<Vec<u8>>> {
        self.run(self.read, |f| f.read())
    }
    fn write(&self, bytes: &[u8]) -> std::io::Result<()> {
        let b = bytes.to_vec();
        self.run(self.write, move |f| f.write(&b))
    }
    fn siblings(&self) -> std::io::Result<Vec<String>> {
        self.run_sibling(self.read, |f| f.siblings())
    }
    fn read_sibling(&self, name: &str) -> std::io::Result<Vec<u8>> {
        let n = name.to_string();
        self.run_sibling(self.sibling_read, move |f| f.read_sibling(&n))
    }
    fn read_sibling_head(&self, name: &str, max: usize) -> std::io::Result<Vec<u8>> {
        let n = name.to_string();
        self.run_sibling(self.sibling_read, move |f| f.read_sibling_head(&n, max))
    }
    fn retire_sibling(&self, from: &str, to: &str) -> std::io::Result<()> {
        let (a, b) = (from.to_string(), to.to_string());
        self.run_sibling(self.write, move |f| f.retire_sibling(&a, &b))
    }
    fn retired(&self) -> std::io::Result<Vec<String>> {
        self.run_sibling(self.read, |f| f.retired())
    }
    fn remove_retired(&self, name: &str) -> std::io::Result<()> {
        let n = name.to_string();
        self.run_sibling(self.write, move |f| f.remove_retired(&n))
    }
    fn sibling_stat(&self, name: &str) -> std::io::Result<Option<super::store::FileStat>> {
        let n = name.to_string();
        self.run_sibling(STAT_TIMEOUT.min(self.read), move |f| f.sibling_stat(&n))
    }
    fn placeholders(&self) -> std::io::Result<Vec<String>> {
        self.run_sibling(STAT_TIMEOUT.min(self.read), |f| f.placeholders())
    }
    fn request_download(&self, name: &str) -> std::io::Result<()> {
        let n = name.to_string();
        self.run_sibling(STAT_TIMEOUT.min(self.read), move |f| f.request_download(&n))
    }
    fn list_siblings(&self) -> std::io::Result<Vec<Listed>> {
        self.run_sibling(self.read, |f| f.list_siblings())
    }
}

/// `YYYY-MM-DD` of a time in ms (UTC).
fn chrono_day(ms: i64) -> String {
    let days = ms.div_euclid(86_400_000);
    // civil from days (Howard Hinnant)
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}")
}

/// §9.5 Start over: a new file under a new name beside the old one (new syncId, new salt,
/// `restartOf`); the other devices choose it again.
pub fn start_over(app: &AppHandle, passphrase: Option<&str>) -> Result<Status> {
    super::engine::forget_keys();
    let st = app.state::<SyncState>();
    let (old_path, name, old_id) = {
        let g = st.engine.lock();
        let (e, cfg) = g.as_ref().ok_or_else(|| invalid("sync.err.notLinked"))?;
        (PathBuf::from(&cfg.path), e.name.clone(), e.sync_id.clone())
    };
    let dir = old_path.parent().ok_or_else(|| invalid("sync.err.folder"))?.to_path_buf();
    let listed = dir.clone();
    let names: std::collections::HashSet<String> = timed(STAT_TIMEOUT, move || {
        std::fs::read_dir(listed).ok().map(|r| r.flatten().take(10_000).map(|e| e.file_name().to_string_lossy().into_owned()).collect())
    })
    .ok_or_else(|| invalid("E_TIMEOUT"))?
    .ok_or_else(|| invalid("sync.err.folder"))?;
    let old_name = old_path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let target = dir.join(start_over_name(&old_name, &chrono_day(now_ms()), |n| names.contains(n)).ok_or_else(|| invalid("sync.err.exists"))?);
    let pass = check_passphrase(passphrase)?;
    let user = app.state::<UserStore>();
    let store = content_of(app);
    let content: Box<dyn Content + '_> = match &store {
        Some(s) => Box::new(StoreContent::new(s)),
        None => Box::new(NoContent),
    };
    let device_id = super::studio::random_uid()[..16].to_string();
    let mut engine = st.new_engine(&device_id, &name, pass.clone(), pass.as_ref().map(|_| super::crypto::random_salt()));
    engine.restart_of = old_id;
    let file = TimedFile::new(&target);
    let sync_id = super::studio::random_uid();
    let at = now_ms();
    *st.engine.lock() = None;
    if let Err(e) = service::link_in(&*user, &mut engine, &*content, &file, &sync_id, None, at) {
        // the old link is gone and the new one failed: nothing is linked any more
        *st.status.lock() = Status { state: "unlinked".into(), ..Default::default() };
        emit_status(app, &st);
        return Err(e);
    }
    st.save_passphrase(pass.as_deref());
    st.save_gen(&engine.instance, engine.gen_outside);
    let cfg = Config { path: target.to_string_lossy().into_owned(), encrypted: pass.is_some(), first_invalid_at: None, last_stat: stat_timed(&target), ..Default::default() };
    user.with(|c| Ok(db::set_meta(c, "config", &cfg.to_json())?))?;
    *st.status.lock() = Status { linked: true, state: "synced".into(), file: Some(cfg.path.clone()), device_name: name, device_id, encrypted: cfg.encrypted, last_sync_at: Some(at), ..Default::default() };
    *st.engine.lock() = Some((engine, cfg));
    emit_status(app, &st);
    Ok(st.status())
}

/// Enters the passphrase of a linked encrypted set (status `key`).
pub fn set_passphrase(app: &AppHandle, passphrase: &str) -> Result<()> {
    let p = check_passphrase(Some(passphrase))?.ok_or_else(|| invalid("sync.err.passphrase"))?;
    let st = app.state::<SyncState>();
    {
        let mut g = st.engine.lock();
        let (e, _) = g.as_mut().ok_or_else(|| invalid("sync.err.notLinked"))?;
        e.passphrase = Some(p.clone());
    }
    super::engine::forget_keys();
    st.save_passphrase(Some(&p));
    st.sync_now();
    Ok(())
}

// ---- preferences (§7.4) and reading places (§7.6) ------------------------------------------------

/// Preferences or reading places of other devices arrived (payload `{prefs, places, linked?}`).
/// Applying them refreshes no view, so they have their own event instead of `user-data-changed`.
pub const SHARED_EVENT: &str = "sync-shared-changed";

fn emit_quiet(app: &AppHandle, engine: &mut Engine) {
    if engine.quiet_changed.is_empty() {
        return;
    }
    let q = std::mem::take(&mut engine.quiet_changed);
    let _ = app.emit(SHARED_EVENT, json!({"prefs": q.contains("pref"), "places": q.contains(place::ENTITY)}));
}

/// A local edit of `sync_local` rows (preferences, the own reading place) in one transaction, on
/// an engine the caller holds.
fn quiet_edit_in<T>(user: &UserStore, e: &mut Engine, f: impl FnOnce(&mut Engine, &mut db::DbLocal<'_>) -> T) -> Result<T> {
    let cat = e.cat.clone();
    user.with(|c| {
        let tx = c.transaction()?;
        let mut local = db::DbLocal::new(&tx, &NoContent, &cat);
        let out = f(e, &mut local);
        // local edits change the clock and the dirty list, never the mirror (no copy of it)
        let r = local.check().and_then(|_| db::save_state(&tx, e)).and_then(|_| tx.commit());
        if let Err(err) = r {
            let _ = db::load_engine(c, e);
            return Err(err.into());
        }
        Ok(out)
    })
}

/// §7.6: the place this device reads now (link group A, a work opened at a section). Volatile: no
/// sync of its own, it rides with the next write (at the latest the periodic cycle).
///
/// Never waits for the engine: a cycle holds it during slow cloud file access (up to a minute),
/// and the reader sends a place on every passage change. The place is parked (the newest wins)
/// and recorded now if the engine is free, else by the worker once the cycle is done.
pub fn set_place(app: &AppHandle, anchor: &crate::user::Anchor) -> Result<()> {
    anchor.validate()?;
    let st = app.state::<SyncState>();
    // not linked (most installations): no content lookup; a held engine means a linked one
    if st.engine.try_lock().is_some_and(|g| g.is_none()) {
        return Ok(());
    }
    let store = content_of(app);
    let content: Box<dyn Content + '_> = match &store {
        Some(s) => Box::new(StoreContent::new(s)),
        None => Box::new(NoContent),
    };
    let Some(wire) = place::to_wire(anchor, &*content, global()) else { return Ok(()) };
    drop(content);
    *st.place.lock() = Some(wire);
    record_parked_place(app);
    Ok(())
}

/// Records the parked reading place ([`set_place`]) if the engine is free; otherwise it stays
/// parked for the worker's next tick. Dropped when this device is no longer linked.
fn record_parked_place(app: &AppHandle) {
    let (Some(st), Some(user)) = (app.try_state::<SyncState>(), app.try_state::<UserStore>()) else { return };
    let Some(mut g) = st.engine.try_lock() else { return };
    let Some(wire) = st.place.lock().take() else { return };
    let Some((e, _)) = g.as_mut() else { return };
    if let Err(err) = quiet_edit_in(&user, e, |e, l| place::record(e, l, wire, now_ms())) {
        log::warn!(target: "sync", "reading place not recorded: {err}");
    }
}

/// A place another device offers to continue at (§7.6).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaceOffer {
    /// Record id and newest stamp: together they name this offer (a dismissal is kept per offer).
    pub id: String,
    pub stamp: String,
    pub device_name: String,
    pub platform: String,
    pub app: String,
    pub updated_at: i64,
    /// Verse place: canon id and the edition read there (`None`: unknown edition).
    pub canon_id: Option<i64>,
    pub edition: Option<String>,
    /// Work place, placed in this device's content.
    pub work_slug: Option<String>,
    pub lang: Option<String>,
    pub block_id: Option<i64>,
}

pub fn place_offer(app: &AppHandle) -> Option<PlaceOffer> {
    let st = app.state::<SyncState>();
    let (rec, dev) = {
        // a cycle holding the engine (slow cloud file access): nothing to offer now; the UI asks
        // again after the cycle (`SHARED_EVENT`, focus)
        let g = st.engine.try_lock_for(OFFER_WAIT)?;
        let (e, _) = g.as_ref()?;
        let r = place::offer(&e.mirror, &e.device_id, &e.cat)?.clone();
        let d = get(&e.mirror, "device", &format!("device:{}", r.id.trim_start_matches("lastRead:"))).cloned()?;
        (r, d)
    };
    let s = |r: &super::record::Record, k: &str| r.f.get(k).and_then(|f| f.v.as_str()).unwrap_or("").to_string();
    let a = &rec.f.get("anchor")?.v;
    let mut out = PlaceOffer {
        id: rec.id.clone(),
        stamp: rec.max_h().to_string(),
        device_name: s(&dev, "name"),
        platform: s(&dev, "platform"),
        app: s(&dev, "app"),
        updated_at: rec.f.get("updatedAt").and_then(|f| f.v.as_i64()).unwrap_or(0),
        canon_id: None,
        edition: None,
        work_slug: None,
        lang: None,
        block_id: None,
    };
    match a["k"].as_str() {
        Some("v") => {
            out.canon_id = a["from"].as_i64();
            out.edition = a["ed"].as_str().map(str::to_string);
        }
        Some("w") => {
            // a work this device cannot open is no offer (§7.6)
            let store = content_of(app)?;
            let b = StoreContent::new(&store).block_at(a["work"].as_str()?, a["lang"].as_str()?, a["sec"].as_str()?, a["ord"].as_i64()?)?;
            out.work_slug = Some(b.work);
            out.lang = Some(b.lang);
            out.block_id = Some(b.block_id);
        }
        _ => return None,
    }
    Some(out)
}

/// §7.4: the preferences of the sync set this device applies (`shared.*`, `studio.*`), valid by
/// their key's type; `None` when not linked, or when a cycle holds the engine (slow cloud file
/// access): the worker then asks the windows to pull again once it is free.
pub fn prefs(app: &AppHandle) -> Option<serde_json::Map<String, Value>> {
    app.state::<SyncState>().prefs_in(&app.state::<UserStore>())
}

/// Records local preference values (§7.4, [`prefs::record`]); returns the number of changed keys.
/// Never waits for a cycle: values that find the engine busy are parked and recorded by the
/// worker after it (0 is returned for them).
pub fn put_prefs(app: &AppHandle, values: &serde_json::Map<String, Value>, only_missing: bool) -> Result<usize> {
    let n = app.state::<SyncState>().put_prefs_in(&app.state::<UserStore>(), values, only_missing, now_ms())?;
    if n > 0 {
        changed(app);
    }
    Ok(n)
}

/// Records the parked preference pushes once the engine is free, and asks the windows to pull
/// again after a pull that gave up.
fn record_parked_prefs(app: &AppHandle) {
    let (Some(st), Some(user)) = (app.try_state::<SyncState>(), app.try_state::<UserStore>()) else { return };
    let (n, pull) = st.record_parked_prefs(&user, now_ms());
    if n > 0 {
        changed(app);
    }
    if pull {
        let _ = app.emit(SHARED_EVENT, json!({"prefs": true, "fill": true}));
    }
}

impl SyncState {
    fn prefs_in(&self, user: &UserStore) -> Option<serde_json::Map<String, Value>> {
        let Some(g) = self.engine.try_lock_for(OFFER_WAIT) else {
            self.prefs_parked.lock().pull_missed = true;
            return None;
        };
        let (e, _) = g.as_ref()?;
        user.with(|c| Ok(prefs::applicable(c, &e.mirror, &e.cat))).ok()
    }

    fn put_prefs_in(&self, user: &UserStore, values: &serde_json::Map<String, Value>, only_missing: bool, at: i64) -> Result<usize> {
        let Some(mut g) = self.engine.try_lock_for(OFFER_WAIT) else {
            self.prefs_parked.lock().pushes.push((values.clone(), only_missing));
            return Ok(0);
        };
        let Some((e, _)) = g.as_mut() else { return Ok(0) };
        // earlier pushes that waited go first: a newer value is never overwritten by an older one
        let mut n = self.record_pushes(user, e, at)?;
        n += quiet_edit_in(user, e, |e, l| prefs::record(e, l, values, only_missing, at))?;
        Ok(n)
    }

    /// Records the parked pushes (dropped when this device is no longer linked); returns the
    /// changed keys and whether a pull is to be repeated.
    fn record_parked_prefs(&self, user: &UserStore, at: i64) -> (usize, bool) {
        let Some(mut g) = self.engine.try_lock() else { return (0, false) };
        let pull = std::mem::take(&mut self.prefs_parked.lock().pull_missed);
        let Some((e, _)) = g.as_mut() else {
            self.prefs_parked.lock().pushes.clear();
            return (0, false);
        };
        let n = self.record_pushes(user, e, at).unwrap_or_else(|err| {
            log::warn!(target: "sync", "parked preferences not recorded: {err}");
            0
        });
        (n, pull)
    }

    fn record_pushes(&self, user: &UserStore, e: &mut Engine, at: i64) -> Result<usize> {
        let pushes = std::mem::take(&mut self.prefs_parked.lock().pushes);
        let mut n = 0;
        for (values, only_missing) in pushes {
            n += quiet_edit_in(user, e, |e, l| prefs::record(e, l, &values, only_missing, at))?;
        }
        Ok(n)
    }
}

/// Local changes were made (commands may call this to shorten the wait; the worker also polls).
pub fn changed(app: &AppHandle) {
    if let Some(st) = app.try_state::<SyncState>() {
        st.poke(Msg::Changed);
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_new_link_on_a_machine_that_synced_before_keeps_its_device_id() {
        let dir = std::env::temp_dir().join(format!("sync-gen-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let st = super::SyncState::new(Some(dir.clone()));
        let (instance, _) = st.instance();
        st.save_gen(&instance, 9);
        let e = st.new_engine("0123456789abcdef", "Mac", None, None);
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(e.gen_outside, 9);
        assert_eq!(e.gen, e.gen_outside, "a fresh link is no restored backup");
    }

    /// A settings change or pull never waits for a cycle that holds the engine (slow cloud file
    /// access): the values are parked and recorded after it, and the pull is asked for again.
    #[test]
    fn preferences_never_wait_for_a_running_cycle() {
        use serde_json::json;
        let dir = std::env::temp_dir().join(format!("sync-prefs-park-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let st = super::SyncState::new(Some(dir.clone()));
        let user = crate::user::UserStore::open(&dir.join("user.db"));
        let e = st.new_engine("0123456789abcdef", "Mac", None, None);
        *st.engine.lock() = Some((e, super::Config::default()));
        let values = |step: i64| json!({ "shared.fontStep": step }).as_object().cloned().unwrap();
        let cycle = st.engine.lock();
        let t = std::time::Instant::now();
        assert!(st.prefs_in(&user).is_none(), "a pull gives up while the cycle runs");
        assert_eq!(st.put_prefs_in(&user, &values(1), false, 1_000).unwrap(), 0, "parked");
        assert_eq!(st.put_prefs_in(&user, &values(3), false, 2_000).unwrap(), 0, "parked");
        assert!(t.elapsed() < Duration::from_secs(2), "waited for the cycle: {:?}", t.elapsed());
        drop(cycle);
        let (n, pull) = st.record_parked_prefs(&user, 3_000);
        assert!(n >= 1 && pull, "recorded {n}, pull again {pull}");
        assert_eq!(st.record_parked_prefs(&user, 4_000), (0, false), "recorded once");
        // the newest parked value wins
        let applied = st.prefs_in(&user).unwrap_or_default();
        let _ = std::fs::remove_dir_all(&dir);
        assert!(applied.get("shared.fontStep").is_none_or(|v| *v == json!(3)), "{applied:?}");
    }

    #[test]
    fn days_format_as_calendar_dates() {
        assert_eq!(super::chrono_day(0), "1970-01-01");
        assert_eq!(super::chrono_day(1_796_774_400_000), "2026-12-09");
        assert_eq!(super::chrono_day(951_782_400_000), "2000-02-29");
    }

    use super::{invalid_file, is_idle, timed};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{mpsc, Arc};
    use std::time::Duration;

    /// Tests that use the slots of [`timed_in`] run one at a time.
    static TIMED: parking_lot::Mutex<()> = parking_lot::Mutex::new(());

    /// Waits until hanging accesses of a test returned (both slots free again).
    fn free_slots() {
        for slot in [&super::MAIN_SLOT, &super::SIBLING_SLOT] {
            while super::timed_in(slot, Duration::from_secs(1), || ()).is_none() {
                std::thread::sleep(Duration::from_millis(20));
            }
        }
    }

    #[test]
    fn start_over_names_are_never_taken_for_provider_copies() {
        use super::super::store::is_sibling_name;
        let day = "2026-12-10";
        let first = super::start_over_name("Socinus Sync.sscloud", day, |_| false).unwrap();
        let taken = first.clone();
        let second = super::start_over_name("Socinus Sync.sscloud", day, |n| n == taken).unwrap();
        let taken2 = [first.clone(), second.clone()];
        let third = super::start_over_name(&second, day, |n| taken2.iter().any(|t| t == n)).unwrap();
        for (a, b) in [(&first, &second), (&first, &third), (&second, &third)] {
            assert_ne!(a, b);
            assert!(!is_sibling_name(a, b) && !is_sibling_name(b, a), "{a} / {b}");
            assert!(!is_sibling_name("Socinus Sync.sscloud", b), "{b}");
        }
    }

    /// A sync file on a folder that does not answer: every access hangs for a while.
    struct Hang(super::FsFile);

    impl Hang {
        fn wait() {
            std::thread::sleep(Duration::from_millis(600));
        }
    }

    impl super::SyncFile for Hang {
        fn name(&self) -> String {
            self.0.name()
        }
        fn stat(&self) -> std::io::Result<Option<super::super::store::FileStat>> {
            Self::wait();
            self.0.stat()
        }
        fn read(&self) -> std::io::Result<Option<Vec<u8>>> {
            Self::wait();
            self.0.read()
        }
        fn write(&self, bytes: &[u8]) -> std::io::Result<()> {
            Self::wait();
            self.0.write(bytes)
        }
        fn siblings(&self) -> std::io::Result<Vec<String>> {
            Self::wait();
            self.0.siblings()
        }
        fn read_sibling(&self, name: &str) -> std::io::Result<Vec<u8>> {
            Self::wait();
            self.0.read_sibling(name)
        }
        fn retire_sibling(&self, from: &str, to: &str) -> std::io::Result<()> {
            Self::wait();
            self.0.retire_sibling(from, to)
        }
        fn retired(&self) -> std::io::Result<Vec<String>> {
            Self::wait();
            self.0.retired()
        }
        fn remove_retired(&self, name: &str) -> std::io::Result<()> {
            Self::wait();
            self.0.remove_retired(name)
        }
    }

    #[test]
    fn a_folder_that_does_not_answer_stops_a_link_instead_of_blocking_it() {
        let _one = TIMED.lock();
        let dir = std::env::temp_dir().join(format!("sync-hang-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let limit = Duration::from_millis(50);
        let file = super::TimedFile { inner: Arc::new(Hang(super::FsFile::new(dir.join("Socinus Sync.sscloud")))), read: limit, write: limit, sibling_read: limit };
        let mut c = crate::user::open_memory().unwrap();
        let st = super::SyncState::new(None);
        let mut e = st.new_engine("0123456789abcdef", "Mac", None, None);
        let started = std::time::Instant::now();
        let r = super::service::link(&mut c, &mut e, &super::NoContent, &file, "66666666666666666666666666666666", None, super::now_ms());
        let took = started.elapsed();
        // the hanging access returns in the background; the slot is free once it did
        free_slots();
        let _ = std::fs::remove_dir_all(&dir);
        assert!(r.is_err(), "a link to a folder that does not answer fails");
        assert!(took < Duration::from_millis(400), "it fails at the limit, not when the folder answers ({took:?})");
    }

    #[test]
    fn a_hanging_file_access_is_not_started_again_while_it_hangs() {
        let _one = TIMED.lock();
        let calls = Arc::new(AtomicUsize::new(0));
        let (release, wait) = mpsc::channel::<()>();
        let c = calls.clone();
        assert_eq!(timed(Duration::from_millis(50), move || { c.fetch_add(1, Ordering::SeqCst); let _ = wait.recv(); 1 }), None);
        let c = calls.clone();
        assert_eq!(timed(Duration::from_millis(50), move || { c.fetch_add(1, Ordering::SeqCst); 2 }), None, "still busy");
        assert_eq!(calls.load(Ordering::SeqCst), 1, "no second worker piles up behind a hanging mount");
        release.send(()).unwrap();
        let mut got = None;
        for _ in 0..100 {
            got = timed(Duration::from_secs(1), || 3);
            if got.is_some() {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(got, Some(3), "free again once the hanging access returned");
    }

    /// A provider that still downloads one sibling: reading it does not return before the test
    /// lets it (at most 30 s), everything else answers.
    struct SlowSibling(super::FsFile, parking_lot::Mutex<mpsc::Receiver<()>>);

    impl super::SyncFile for SlowSibling {
        fn name(&self) -> String {
            self.0.name()
        }
        fn stat(&self) -> std::io::Result<Option<super::super::store::FileStat>> {
            self.0.stat()
        }
        fn read(&self) -> std::io::Result<Option<Vec<u8>>> {
            self.0.read()
        }
        fn write(&self, bytes: &[u8]) -> std::io::Result<()> {
            self.0.write(bytes)
        }
        fn siblings(&self) -> std::io::Result<Vec<String>> {
            self.0.siblings()
        }
        fn read_sibling(&self, name: &str) -> std::io::Result<Vec<u8>> {
            let _ = self.1.lock().recv_timeout(Duration::from_secs(30));
            self.0.read_sibling(name)
        }
        fn retire_sibling(&self, from: &str, to: &str) -> std::io::Result<()> {
            self.0.retire_sibling(from, to)
        }
        fn retired(&self) -> std::io::Result<Vec<String>> {
            self.0.retired()
        }
        fn remove_retired(&self, name: &str) -> std::io::Result<()> {
            self.0.remove_retired(name)
        }
    }

    #[test]
    fn a_copy_that_still_downloads_does_not_stop_the_write_of_the_file() {
        let _one = TIMED.lock();
        let dir = std::env::temp_dir().join(format!("sync-slowsib-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let main = dir.join("Socinus Sync.sscloud");
        let mut c = crate::user::open_memory().unwrap();
        let st = super::SyncState::new(None);
        let mut e = st.new_engine("0123456789abcdef", "Mac", None, None);
        super::service::link(&mut c, &mut e, &super::NoContent, &super::FsFile::new(&main), "66666666666666666666666666666666", None, super::now_ms()).unwrap();
        std::fs::write(dir.join("Socinus Sync (1).sscloud"), std::fs::read(&main).unwrap()).unwrap();
        c.execute("INSERT INTO tag (name, created_at) VALUES ('Gnade', 1)", []).unwrap();
        // the copy's read hangs until it is let go (no race of a sleep against the limit); the main
        // file's accesses have limits no load reaches
        let (release, hold) = mpsc::channel();
        let long = Duration::from_secs(30);
        let file = super::TimedFile { inner: Arc::new(SlowSibling(super::FsFile::new(&main), parking_lot::Mutex::new(hold))), read: long, write: long, sibling_read: Duration::from_millis(50) };
        let r = super::service::cycle(&mut c, &mut e, &super::NoContent, &file, super::now_ms(), &super::CycleOpts { lists_siblings: true, ..Default::default() }).unwrap();
        release.send(()).unwrap();
        free_slots();
        let waiting = e.siblings.summary();
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(r.error, None, "a copy the provider still downloads waits; the file is written");
        assert!(r.wrote && r.confirmed);
        assert_eq!(waiting.0, 1, "the copy waits, visibly: {waiting:?}");
        assert_eq!(waiting.2[0].code, Some("E_TIMEOUT"));
    }

    #[test]
    fn a_copy_that_grows_under_the_same_name_is_read_again() {
        let _one = TIMED.lock();
        let dir = std::env::temp_dir().join(format!("sync-growsib-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let main = dir.join("Socinus Sync.sscloud");
        std::fs::write(&main, b"x").unwrap();
        let sib = dir.join("Socinus Sync (1).sscloud");
        std::fs::write(&sib, b"the first part").unwrap();
        let before = super::siblings_timed(&main);
        std::fs::write(&sib, b"the first part and the rest").unwrap();
        let after = super::siblings_timed(&main);
        let _ = std::fs::remove_dir_all(&dir);
        assert!(before.is_some());
        assert_ne!(before, after, "the idle check sees that the copy changed");
    }

    #[test]
    fn a_failed_read_is_retried_and_offers_repair_only_for_invalid_files() {
        let st = Some((10, 20));
        assert!(is_idle(false, st, st, true, true));
        assert!(!is_idle(true, st, st, true, true));
        assert!(!is_idle(false, st, st, true, false), "a new copy beside the file is read");
        // a timeout or a missing file is not an invalid file: no Repair after 24 h
        for code in ["E_TIMEOUT", "E_MISSING", "E_IO", "E_NEED_KEY"] {
            assert!(!invalid_file(code), "{code}");
        }
        for code in ["E_TRUNCATED", "E_MAC", "E_EMPTY"] {
            assert!(invalid_file(code), "{code}");
        }
    }

    #[test]
    fn a_panicking_file_access_frees_its_slot_and_failures_back_off() {
        let _one = TIMED.lock();
        assert_eq!(timed(Duration::from_secs(2), || -> u8 { panic!("access failed") }), None);
        let mut got = None;
        for _ in 0..100 {
            got = timed(Duration::from_secs(1), || 7);
            if got.is_some() {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(got, Some(7), "the slot is free again after a panic");
        assert_eq!(super::backoff_after(1), Duration::from_secs(15));
        assert_eq!(super::backoff_after(3), Duration::from_secs(60));
        assert_eq!(super::backoff_after(40), super::MAX_BACKOFF);
        for code in ["E_VERIFY", "E_PLACEHOLDER", "E_CHANGED", "E_TRUNCATED"] {
            assert_eq!(super::state_of(code), "waiting", "{code}");
        }
        assert!(!invalid_file("E_VERIFY") && !invalid_file("E_PLACEHOLDER"), "no Repair offer for them");
    }

    #[test]
    fn a_link_setting_without_link_state_is_not_linked() {
        let c = crate::user::open_memory().unwrap();
        super::db::set_meta(&c, "config", &serde_json::json!({"path": "/tmp/x.sscloud", "encrypted": true})).unwrap();
        let user = crate::user::UserStore::from_connection(c);
        let st = super::SyncState::new(None);
        st.load(&user);
        assert!(st.engine.lock().is_none(), "no engine with an empty device id and no encryption expectation");
        assert!(!st.status().linked);
    }
}
