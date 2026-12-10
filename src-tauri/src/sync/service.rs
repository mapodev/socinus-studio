//! One sync cycle of Studio against a real file (§9.1), in four phases so the database is never
//! held while the file is read or written:
//! 1. read the main file and the siblings (no database);
//! 2. one transaction: stamp captures, fold, merge, project, store the mirror (`applying` set, so
//!    projections are not captured; outside any undo action, so they are not undo steps, D8);
//! 3. write the file and read it back (no database);
//! 4. one transaction: confirm, then retire merged siblings and prune retired files (§9.2).
//!
//! Linking (create, join) seeds the local rows (§8.2) and runs a first cycle.

use rusqlite::Connection;
use serde_json::Value;

use super::anchor::Content;
use super::db::{self, DbLocal, Preview};
use super::engine::{CycleOpts, Engine, Inputs, Report};
use super::file::read_header;
use super::merge::State;
use super::store::{retired_name, retired_to_prune, SyncFile};
use super::SyncError;
use crate::user::{Result, UserError};

fn sync_err(e: SyncError) -> UserError {
    UserError::Invalid(e.code.to_string())
}

/// Reads what a cycle needs: the main file and (desktops) its siblings.
pub fn read_inputs(file: &dyn SyncFile, siblings: bool) -> std::io::Result<Inputs> {
    let main = file.read()?;
    let mut list = Vec::new();
    if siblings && main.is_some() {
        for name in file.siblings().unwrap_or_default().into_iter().take(64) {
            if let Ok(b) = file.read_sibling(&name) {
                list.push((name, b));
            }
        }
    }
    Ok(Inputs { main, siblings: list, ..Default::default() })
}

/// Phase 2: the cycle inside one transaction. The engine is reloaded from the database if the
/// transaction fails, so memory and `user.db` never disagree.
/// `before` = a copy of the engine's mirror, made by the caller before it locked the database.
pub fn apply(
    conn: &mut Connection,
    engine: &mut Engine,
    content: &dyn Content,
    inputs: &Inputs,
    before: State,
    at: i64,
    opts: &CycleOpts,
) -> Result<(Report, Option<super::engine::WriteJob>)> {
    let run = |conn: &mut Connection, engine: &mut Engine| -> Result<(Report, Option<super::engine::WriteJob>)> {
        let tx = conn.transaction()?;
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
pub fn write_file(file: &dyn SyncFile, job: &super::engine::WriteJob) -> std::io::Result<Option<Vec<u8>>> {
    file.write(&job.bytes)?;
    file.read()
}

/// Phase 4: confirms the write; after a confirmed write retires the merged siblings and prunes
/// retired files (§9.2).
pub fn confirm(conn: &mut Connection, engine: &mut Engine, content: &dyn Content, file: &dyn SyncFile, job: &super::engine::WriteJob, back: Option<&[u8]>, wall: i64) -> Result<bool> {
    let before = engine.mirror.clone();
    let tx = conn.transaction()?;
    let cat = engine.cat.clone();
    let mut local = DbLocal { c: &tx, content, cat: &cat };
    let confirmed = engine.confirm(&mut local, job, back);
    db::save_engine(&tx, engine, &before)?;
    tx.commit()?;
    if confirmed && !job.siblings.is_empty() {
        retire(file, &job.siblings, wall);
    }
    Ok(confirmed)
}

fn retire(file: &dyn SyncFile, siblings: &[(String, Vec<u8>)], wall: i64) {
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
        .map(|n| {
            let at = file.read_sibling(&n).ok().and_then(|b| read_header(&b).ok()).map(|h| h.written_at);
            (n, at)
        })
        .collect();
    for n in retired_to_prune(&list, wall) {
        let _ = file.remove_retired(&n);
    }
}

/// A whole cycle (tests, "Sync now" on a fast local file).
pub fn cycle(conn: &mut Connection, engine: &mut Engine, content: &dyn Content, file: &dyn SyncFile, at: i64, opts: &CycleOpts) -> Result<Report> {
    let inputs = read_inputs(file, opts.lists_siblings)?;
    engine.predecode(&inputs);
    let before = engine.mirror.clone();
    let (mut report, job) = apply(conn, engine, content, &inputs, before, at, opts)?;
    if let Some(job) = job {
        let back = write_file(file, &job).ok().flatten();
        report.confirmed = confirm(conn, engine, content, file, &job, back.as_deref(), engine.wall(at))?;
    }
    Ok(report)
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
pub fn rejoin(conn: &mut Connection, engine: &mut Engine, content: &dyn Content, file: &dyn SyncFile, inputs: &Inputs, at: i64) -> Result<Option<&'static str>> {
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
    // `link` clears the request with the rest of the old link state in its first transaction
    match link(conn, engine, content, file, &id, Some(&dec.state), at) {
        Ok(_) => Ok(None),
        Err(e) if db::meta(conn, "rejoin")?.is_none() => {
            log::warn!(target: "sync", "re-join linked, first cycle failed: {e}");
            Ok(None)
        }
        Err(e) => Err(e),
    }
}

/// Links this installation to a sync set: create a new file (`file_state` = `None`, a new
/// `sync_id`) or join the decoded file. Seeds the local rows and runs the first cycle.
pub fn link(
    conn: &mut Connection,
    engine: &mut Engine,
    content: &dyn Content,
    file: &dyn SyncFile,
    sync_id: &str,
    file_state: Option<&State>,
    at: i64,
) -> Result<Report> {
    {
        let tx = conn.transaction()?;
        db::clear(&tx)?;
        let cat = engine.cat.clone();
        let mut local = DbLocal { c: &tx, content, cat: &cat };
        // the stored mirror is gone (`clear`); a re-join starts from the file like a first join
        engine.mirror = State::new();
        engine.pending.clear();
        engine.held.clear();
        engine.not_synced.clear();
        engine.link(&mut local, sync_id, at);
        db::seed(engine, &mut local, file_state, engine.wall(at), false)?;
        db::set_enabled(&tx, true)?;
        db::save_engine(&tx, engine, &State::new())?;
        tx.commit()?;
    }
    let opts = CycleOpts { create: file_state.is_none(), accept_other: false, lists_siblings: true };
    let r = cycle(conn, engine, content, file, at, &opts)?;
    if let Some(e) = r.error {
        return Err(sync_err(SyncError::new(e, "")));
    }
    Ok(r)
}

/// The value of a JSON pointer in the engine's own device record (tests, status).
pub fn own_device(engine: &Engine) -> Option<Value> {
    super::merge::get(&engine.mirror, "device", &format!("device:{}", engine.device_id)).map(super::record::expanded)
}
