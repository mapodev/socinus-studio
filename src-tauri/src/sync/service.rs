//! One sync cycle of Studio against a real file (§9.1), in phases so `user.db` is never locked
//! while the file is read or written:
//! 1. read the main file and the siblings (no database);
//! 2. one transaction: stamp captures, fold, merge, project, store the mirror (`applying` set, so
//!    projections are not captured; outside any undo action, so they are not undo steps, D8);
//! 3. write the file and read it back (no database);
//! 4. one transaction: confirm; then, after the lock is released, retire merged siblings and
//!    prune retired files (§9.2).
//!
//! Which siblings a cycle reads, retries or renames is the engine's sibling memo's to decide
//! (`siblings`, the §9.2 lifecycle); these functions do the file access for it.
//!
//! Linking (create, join) seeds the local rows (§8.2) and runs a first cycle; a link whose first
//! cycle fails leaves nothing linked. The composite operations take a [`Db`], which locks
//! `user.db` for one step at a time.

use std::cell::RefCell;
use std::io;
use std::time::{Duration, Instant};

use rusqlite::Connection;
use serde_json::Value;

use super::anchor::Content;
use super::canon::sha256hex;
use super::db::{self, DbLocal, Preview};
use super::engine::{CycleOpts, Engine, Inputs, Report, WriteJob};
use super::file::{read_header, read_header_head, MAX_FILE, MAX_HEADER};
use super::merge::State;
use super::siblings::{Memo, Retire};
use super::store::{is_retiring_name, retired_name_for, retired_to_prune, retiring_name, SyncFile, NAME_MAX};
use super::SyncError;
use crate::user::{Result, UserError, UserStore};

fn sync_err(e: SyncError) -> UserError {
    UserError::Invalid(e.code.to_string())
}

/// `user.db` as the cycle sees it: every call locks it for one step, so no file access happens
/// under the lock (Studio: [`UserStore`]; tests: a connection in a `RefCell`).
pub trait Db {
    fn lock<T>(&self, f: impl FnOnce(&mut Connection) -> Result<T>) -> Result<T>;
}

impl Db for UserStore {
    fn lock<T>(&self, f: impl FnOnce(&mut Connection) -> Result<T>) -> Result<T> {
        self.with(f)
    }
}

impl Db for RefCell<&mut Connection> {
    fn lock<T>(&self, f: impl FnOnce(&mut Connection) -> Result<T>) -> Result<T> {
        f(&mut self.borrow_mut())
    }
}

/// Retired files whose header is read per cycle for the retention rule (§9.2).
const RETIRED_SCAN: usize = 64;
/// A cycle reads siblings for about this long at most; the rest follow in the next cycle.
const SIBLING_READ_BUDGET: Duration = Duration::from_secs(20);
/// Tries of a retirement's second rename in one go (a provider may hold the file for a moment
/// after the first rename); then it waits for a later cycle.
const SECOND_RENAME_TRIES: usize = 3;

/// The status code of a failed sibling access.
fn io_code(e: &io::Error) -> &'static str {
    match e.kind() {
        io::ErrorKind::TimedOut => "E_TIMEOUT",
        // a link, a FIFO or a folder under a sibling's name (never followed, never read)
        io::ErrorKind::InvalidInput => "E_NOT_FILE",
        // a name longer than the folder takes (ENAMETOOLONG)
        io::ErrorKind::InvalidFilename => "E_NAME_TOO_LONG",
        _ => "E_IO",
    }
}

/// Reads what a cycle needs: the main file and (desktops: `siblings` given) the siblings the memo
/// plans for this cycle, one at a time and within a budget (eight files, about one file of the
/// size limit, [`SIBLING_READ_BUDGET`]); `more_siblings` is set when due siblings were left for
/// the next cycle. Failed reads and placeholders are noted in the memo and retried later; a
/// sibling that still holds the bytes of a confirmed merge (its rename waits) is not merged again.
/// `at` is the memo's clock ([`Engine::sibling_now`]).
pub fn read_inputs(file: &dyn SyncFile, siblings: Option<&mut Memo>, at: i64) -> io::Result<Inputs> {
    let mut inputs = Inputs { main: file.read()?, ..Default::default() };
    let Some(memo) = siblings.filter(|_| inputs.main.is_some()) else { return Ok(inputs) };
    let listed = match file.list_siblings() {
        Ok(l) => l,
        Err(e) => {
            log::warn!(target: "sync", "listing the conflicted copies failed: {e}");
            memo.postpone(at);
            return Ok(inputs);
        }
    };
    let plan = memo.plan(&listed, at);
    for name in &plan.download {
        match file.request_download(name) {
            Ok(()) => log::info!(target: "sync", "download of the conflicted copy {name:?} requested"),
            Err(e) => log::info!(target: "sync", "download of the conflicted copy {name:?} not requested: {e}"),
        }
    }
    inputs.more_siblings = plan.more;
    let started = Instant::now();
    let mut bytes = 0u64;
    for name in plan.read {
        if !inputs.siblings.is_empty() && (bytes >= MAX_FILE || started.elapsed() >= SIBLING_READ_BUDGET) {
            inputs.more_siblings = true;
            break;
        }
        match file.read_sibling(&name) {
            Ok(b) => {
                bytes += b.len() as u64;
                if memo.read_ok(&name, sha256hex(&b), at) {
                    inputs.siblings.push((name, b));
                }
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => memo.forget(&name),
            Err(e) => {
                log::info!(target: "sync", "reading the conflicted copy {name:?} failed: {e}");
                memo.read_failed(&name, io_code(&e), at);
            }
        }
    }
    Ok(inputs)
}

/// Phase 2: the cycle inside one transaction. The engine is reloaded from the database if the
/// transaction fails, so memory and `user.db` never disagree. A replacing restore that landed
/// after the caller looked for it (plan D12) stops the cycle here (`E_REJOIN`), inside the
/// transaction, so the restored rows never reach the file.
/// `before` = a copy of the engine's mirror, made by the caller before it locked the database.
pub fn apply(
    conn: &mut Connection,
    engine: &mut Engine,
    content: &dyn Content,
    inputs: &Inputs,
    before: State,
    at: i64,
    opts: &CycleOpts,
) -> Result<(Report, Option<WriteJob>)> {
    let run = |conn: &mut Connection, engine: &mut Engine| -> Result<(Report, Option<WriteJob>)> {
        let tx = conn.transaction()?;
        if db::meta(&tx, "rejoin")?.is_some() {
            return Ok((Report { error: Some("E_REJOIN"), ..Default::default() }, None));
        }
        db::set_applying(&tx, true)?;
        let cat = engine.cat.clone();
        let mut local = DbLocal { c: &tx, content, cat: &cat };
        db::stamp_captures(engine, &mut local)?;
        let out = engine.cycle(&mut local, inputs, at, opts);
        db::set_applying(&tx, false)?;
        db::save_engine(&tx, engine, &before)?;
        tx.commit()?;
        Ok(out)
    };
    let r = run(conn, engine);
    if r.is_err() {
        engine.mirror = before;
        let _ = db::load_engine(conn, engine);
    }
    r
}

/// Phase 3: writes the file and reads it back (no database).
pub fn write_file(file: &dyn SyncFile, job: &WriteJob) -> std::io::Result<Option<Vec<u8>>> {
    file.write(&job.bytes)?;
    file.read()
}

/// Phase 4: confirms the write (only a confirmed write clears the captured changes). The caller
/// retires the merged siblings afterwards, outside the lock ([`retire`]).
pub fn confirm(conn: &mut Connection, engine: &mut Engine, content: &dyn Content, job: &WriteJob, back: Option<&[u8]>) -> Result<bool> {
    let before = engine.mirror.clone();
    let tx = conn.transaction()?;
    let cat = engine.cat.clone();
    let mut local = DbLocal { c: &tx, content, cat: &cat };
    let confirmed = engine.confirm(&mut local, job, back);
    db::save_engine(&tx, engine, &before)?;
    tx.commit()?;
    Ok(confirmed)
}

/// Phase 4 with the outcome of phase 3: a failed write is reported as `E_WRITE` (the status shows
/// it; the changes stay captured and are written by a later cycle).
pub fn confirm_written(db: &impl Db, engine: &mut Engine, content: &dyn Content, job: &WriteJob, written: std::io::Result<Option<Vec<u8>>>, report: &mut Report) -> Result<bool> {
    let back = written.unwrap_or_else(|e| {
        log::warn!(target: "sync", "writing the sync file failed: {e}");
        report.error = Some("E_WRITE");
        None
    });
    report.confirmed = db.lock(|c| confirm(c, engine, content, job, back.as_deref()))?;
    Ok(report.confirmed)
}

/// After a confirmed write (no database): retires the merged siblings whose rename is due and,
/// when one was retired, prunes retired files (§9.2), reading only the headers of at most
/// [`RETIRED_SCAN`] of them. A failed rename is retried by a later cycle without a new write.
/// `at` is the memo's clock, `wall` the device's.
pub fn retire(file: &dyn SyncFile, memo: &mut Memo, wall: i64, at: i64) {
    let due = memo.to_retire(at);
    if due.is_empty() {
        return;
    }
    let main = file.name();
    let mut done = false;
    for (name, sha) in due {
        let outcome = retire_one(file, &main, &name, &sha);
        done |= outcome == Retire::Done;
        memo.retired(&name, outcome, at);
    }
    if done {
        prune_retired(file, wall);
    }
}

/// Retires one merged sibling (§9.2), but only while it holds the bytes that were merged: a
/// provider may have put a newer conflicted copy under the same name since the read (iCloud
/// reuses `Name 2` once it is free). The copy goes to its retired name in two renames, through a
/// fresh held name ([`retiring_name`]) where its bytes are checked once more, so bytes that took
/// its place in the moment of the first rename never reach a retired name: they stay a sibling and
/// are merged by a later cycle. A copy already under a held name needs the second rename only, so
/// a second rename that fails is retried by itself later ([`Retire::Held`]) and the copy is never
/// moved from held name to held name. Nothing is renamed when the retired name would be longer
/// than the folder takes.
fn retire_one(file: &dyn SyncFile, main: &str, name: &str, sha: &str) -> Retire {
    let target = retired_name_for(main, sha);
    if target.len() > NAME_MAX {
        log::warn!(target: "sync", "the conflicted copy {name:?} is not renamed: its retired name would be longer than {NAME_MAX} bytes");
        return Retire::Failed("E_NAME_TOO_LONG");
    }
    // `held`: the copy waits under its held name, a failure leaves it there
    let failed = |e: io::Error, held: Option<&str>| {
        if e.kind() == io::ErrorKind::NotFound {
            return Retire::Gone; // another desktop retired it
        }
        log::warn!(target: "sync", "retiring the conflicted copy {name:?} failed: {e}");
        match held {
            Some(h) => Retire::Held(h.to_string(), io_code(&e)),
            None => Retire::Failed(io_code(&e)),
        }
    };
    match file.read_sibling(name) {
        Ok(b) if sha256hex(&b) == sha => {}
        Ok(_) => return Retire::Changed,
        Err(e) => return failed(e, None),
    }
    let held = if is_retiring_name(main, name) {
        None
    } else {
        let held = retiring_name(main);
        if let Err(e) = file.retire_sibling(name, &held) {
            return failed(e, None);
        }
        match file.read_sibling(&held) {
            Ok(b) if sha256hex(&b) == sha => {}
            Ok(_) => {
                log::warn!(target: "sync", "the conflicted copy {name:?} changed while it was retired: kept as {held:?}");
                return Retire::Changed;
            }
            Err(e) => return failed(e, Some(&held)),
        }
        Some(held)
    };
    let from = held.as_deref().unwrap_or(name);
    let mut tries = 1;
    loop {
        match file.retire_sibling(from, &target) {
            Ok(()) => return Retire::Done,
            // a lock may be gone a moment later; a timeout, a gone copy or a name the folder does
            // not take is not
            Err(e) if tries < SECOND_RENAME_TRIES && e.kind() != io::ErrorKind::NotFound && io_code(&e) == "E_IO" => tries += 1,
            Err(e) => return failed(e, held.as_deref()),
        }
    }
}

/// §9.2 retention after a cycle that retired a sibling.
fn prune_retired(file: &dyn SyncFile, wall: i64) {
    let list: Vec<(String, Option<i64>)> = file
        .retired()
        .unwrap_or_default()
        .into_iter()
        .take(RETIRED_SCAN)
        .map(|n| {
            let at = file.read_sibling_head(&n, 12 + MAX_HEADER).ok().and_then(|b| read_header_head(&b).ok()).map(|h| h.written_at);
            (n, at)
        })
        .collect();
    for n in retired_to_prune(&list, wall) {
        let _ = file.remove_retired(&n);
    }
}

/// A whole cycle, each phase locking `db` only for its own step.
pub fn cycle_in(db: &impl Db, engine: &mut Engine, content: &dyn Content, file: &dyn SyncFile, at: i64, opts: &CycleOpts) -> Result<Report> {
    let now = engine.sibling_now(at);
    let inputs = read_inputs(file, opts.lists_siblings.then(|| engine.sibling_memo(now)), now)?;
    engine.predecode(&inputs);
    let before = engine.mirror.clone();
    let (mut report, job) = db.lock(|c| apply(c, engine, content, &inputs, before, at, opts))?;
    drop(inputs);
    let now = engine.sibling_now(at);
    engine.siblings.judged(&report.siblings, now);
    if let Some(job) = job {
        if confirm_written(db, engine, content, &job, write_file(file, &job), &mut report)? {
            engine.siblings.confirmed(now);
        }
    }
    if opts.lists_siblings {
        let (wall, now) = (engine.wall(at), engine.sibling_now(at));
        retire(file, &mut engine.siblings, wall, now);
    }
    Ok(report)
}

/// A whole cycle on a connection (tests).
pub fn cycle(conn: &mut Connection, engine: &mut Engine, content: &dyn Content, file: &dyn SyncFile, at: i64, opts: &CycleOpts) -> Result<Report> {
    cycle_in(&RefCell::new(conn), engine, content, file, at, opts)
}

/// What joining `state` would do with the local rows (nothing is changed).
pub fn preview(conn: &mut Connection, engine: &mut Engine, content: &dyn Content, file_state: Option<&State>, wall: i64) -> Result<Preview> {
    // as linking would do it (a fresh map, parents mapped before their children), then rolled back
    let tx = conn.transaction()?;
    db::clear(&tx)?;
    let cat = engine.cat.clone();
    let mut local = DbLocal { c: &tx, content, cat: &cat };
    let p = db::seed(engine, &mut local, file_state, wall, false)?;
    tx.rollback()?;
    Ok(p)
}

/// Plan D12: after a replacing restore, joins the file again with merge. The request stays until
/// the join happened (`Ok(None)`); otherwise the code of what stopped it (missing file, key, …),
/// and nothing is projected meanwhile.
pub fn rejoin_in(db: &impl Db, engine: &mut Engine, content: &dyn Content, file: &dyn SyncFile, inputs: &Inputs, at: i64) -> Result<Option<&'static str>> {
    let Some(bytes) = &inputs.main else { return Ok(Some("E_MISSING")) };
    if let Some(exp) = &engine.enc_expected {
        if let Ok(h) = read_header(bytes) {
            if super::file::check_enc_expected(&h, exp.as_ref()).is_err() {
                return Ok(Some("E_DOWNGRADE"));
            }
        }
    }
    let dec = match engine.decode(bytes) {
        Ok(d) => d,
        Err(e) => return Ok(Some(e.code)),
    };
    let known = engine.sync_id.as_deref().is_none_or(|s| dec.header.accepts(s, &engine.aliases.iter().cloned().collect::<Vec<_>>()));
    if !known {
        return Ok(Some("E_OTHER_SET"));
    }
    let id = dec.header.sync_id.clone();
    // `link` clears the request with the rest of the old link state in its first transaction; a
    // link that fails leaves nothing linked, so the request is made again
    match link_steps(db, engine, content, file, &id, Some(&dec.state), at) {
        Ok(Ok(_)) => Ok(None),
        Ok(Err(code)) => {
            db.lock(|c| Ok(db::set_meta(c, "rejoin", &Value::Bool(true))?))?;
            Ok(Some(code))
        }
        Err(e) => {
            let _ = db.lock(|c| Ok(db::set_meta(c, "rejoin", &Value::Bool(true))?));
            Err(e)
        }
    }
}

/// [`rejoin_in`] on a connection (tests).
pub fn rejoin(conn: &mut Connection, engine: &mut Engine, content: &dyn Content, file: &dyn SyncFile, inputs: &Inputs, at: i64) -> Result<Option<&'static str>> {
    rejoin_in(&RefCell::new(conn), engine, content, file, inputs, at)
}

/// Links this installation to a sync set: create a new file (`file_state` = `None`, a new
/// `sync_id`) or join the decoded file. Seeds the local rows and runs the first cycle; if that
/// fails, nothing stays linked (no capture, no link state), so `sync_capture` cannot grow for a
/// link that does not exist.
pub fn link_in(db: &impl Db, engine: &mut Engine, content: &dyn Content, file: &dyn SyncFile, sync_id: &str, file_state: Option<&State>, at: i64) -> Result<Report> {
    link_steps(db, engine, content, file, sync_id, file_state, at)?.map_err(|code| sync_err(SyncError::new(code, "")))
}

/// [`link_in`] on a connection (tests).
pub fn link(conn: &mut Connection, engine: &mut Engine, content: &dyn Content, file: &dyn SyncFile, sync_id: &str, file_state: Option<&State>, at: i64) -> Result<Report> {
    link_in(&RefCell::new(conn), engine, content, file, sync_id, file_state, at)
}

/// The link with the cycle's error code kept apart from database errors.
fn link_steps(
    db: &impl Db,
    engine: &mut Engine,
    content: &dyn Content,
    file: &dyn SyncFile,
    sync_id: &str,
    file_state: Option<&State>,
    at: i64,
) -> Result<std::result::Result<Report, &'static str>> {
    db.lock(|conn| {
        let tx = conn.transaction()?;
        db::clear(&tx)?;
        let cat = engine.cat.clone();
        let mut local = DbLocal { c: &tx, content, cat: &cat };
        // the stored mirror is gone (`clear`); a re-join starts from the file like a first join,
        // and reads every sibling again (one merged into the cleared mirror is in no file yet)
        engine.mirror = State::new();
        engine.siblings = Memo::default();
        engine.pending.clear();
        engine.held.clear();
        engine.held_deletes.clear();
        engine.not_synced.clear();
        engine.link(&mut local, sync_id, at);
        db::seed(engine, &mut local, file_state, engine.wall(at), false)?;
        db::set_enabled(&tx, true)?;
        db::save_engine(&tx, engine, &State::new())?;
        tx.commit()?;
        Ok(())
    })?;
    let opts = CycleOpts { create: file_state.is_none(), accept_other: false, lists_siblings: true };
    let r = cycle_in(db, engine, content, file, at, &opts);
    let failed = match &r {
        Ok(rep) => rep.error,
        Err(_) => Some("E_DB"),
    };
    if let Some(code) = failed {
        log::warn!(target: "sync", "first cycle of a link failed: {code}");
        // the link state stays: a re-join after a restore is retried by this same device of this
        // same set, with its encryption expectation (plan D12); the rest of the link goes
        db.lock(|c| {
            let tx = c.transaction()?;
            let state = db::meta(&tx, "state")?;
            db::clear(&tx)?;
            if let Some(s) = state {
                db::set_meta(&tx, "state", &s)?;
            }
            tx.commit()?;
            Ok(())
        })?;
        return match r {
            Err(e) => Err(e),
            Ok(_) => Ok(Err(code)),
        };
    }
    r.map(Ok)
}

/// The value of a JSON pointer in the engine's own device record (tests, status).
pub fn own_device(engine: &Engine) -> Option<Value> {
    super::merge::get(&engine.mirror, "device", &format!("device:{}", engine.device_id)).map(super::record::expanded)
}
