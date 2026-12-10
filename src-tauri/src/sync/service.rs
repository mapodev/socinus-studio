//! One sync cycle of Studio against a real file (§9.1), in phases so `user.db` is never locked
//! while the file is read or written:
//! 1. read the main file and the siblings (no database);
//! 2. one transaction: stamp captures, fold, merge, project, store the mirror (`applying` set, so
//!    projections are not captured; outside any undo action, so they are not undo steps, D8);
//! 3. write the file and read it back (no database);
//! 4. one transaction: confirm; then, after the lock is released, retire merged siblings and
//!    prune retired files (§9.2).
//!
//! Linking (create, join) seeds the local rows (§8.2) and runs a first cycle; a link whose first
//! cycle fails leaves nothing linked. The composite operations take a [`Db`], which locks
//! `user.db` for one step at a time.

use std::cell::RefCell;
use std::collections::BTreeSet;

use rusqlite::Connection;
use serde_json::Value;

use super::anchor::Content;
use super::db::{self, DbLocal, Preview};
use super::engine::{sibling_key, CycleOpts, Engine, Inputs, Report, WriteJob, SIBLING_HEAD};
use super::file::{read_header, read_header_head, MAX_FILE, MAX_HEADER};
use super::merge::State;
use super::store::{retired_name, retired_to_prune, SyncFile};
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

/// Siblings merged per cycle (§9.2); the others follow once these are retired.
pub const MAX_SIBLINGS: usize = 8;
/// Retired files whose header is read per cycle for the retention rule (§9.2).
const RETIRED_SCAN: usize = 64;

/// Reads what a cycle needs: the main file and (desktops) its siblings, one at a time and within
/// a budget ([`MAX_SIBLINGS`], about two files of the size limit in memory). Siblings in `skip`
/// (the engine could not merge them before) are recognised by their head and not counted, so
/// they never keep the others out; when the budget stops the read, `more_siblings` is set.
pub fn read_inputs(file: &dyn SyncFile, siblings: bool, skip: &BTreeSet<String>) -> std::io::Result<Inputs> {
    let main = file.read()?;
    let mut list = Vec::new();
    let mut more = false;
    if siblings && main.is_some() {
        let mut bytes = 0u64;
        for name in file.siblings().unwrap_or_default().into_iter().take(64) {
            if list.len() >= MAX_SIBLINGS || bytes >= MAX_FILE {
                more = true;
                break;
            }
            if !skip.is_empty() && file.read_sibling_head(&name, SIBLING_HEAD).is_ok_and(|h| skip.contains(&sibling_key(&name, &h))) {
                continue;
            }
            if let Ok(b) = file.read_sibling(&name) {
                bytes += b.len() as u64;
                list.push((name, b));
            }
        }
    }
    Ok(Inputs { main, siblings: list, more_siblings: more, ..Default::default() })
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

/// After a confirmed write (no database): retires the merged siblings and prunes retired files
/// (§9.2), reading only the headers of at most [`RETIRED_SCAN`] retired files.
pub fn retire(file: &dyn SyncFile, siblings: &[(String, Vec<u8>)], wall: i64) {
    let main = file.name();
    for (name, bytes) in siblings {
        if let Err(e) = file.retire_sibling(name, &retired_name(&main, bytes)) {
            log::warn!(target: "sync", "retiring a sibling failed: {e}");
        }
    }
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
    let inputs = read_inputs(file, opts.lists_siblings, &engine.skip_siblings)?;
    engine.predecode(&inputs);
    let before = engine.mirror.clone();
    let (mut report, job) = db.lock(|c| apply(c, engine, content, &inputs, before, at, opts))?;
    if let Some(job) = job {
        if confirm_written(db, engine, content, &job, write_file(file, &job), &mut report)? {
            retire(file, &job.siblings, engine.wall(at));
        }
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
        // the stored mirror is gone (`clear`); a re-join starts from the file like a first join
        engine.mirror = State::new();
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
