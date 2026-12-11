//! The mirror and change capture in `user.db` (schema step V15, §9.3, plan §3.1 `mirror.rs`).
//!
//! - `sync_record`: the mirror, one canonical expanded record per row (every entity, also those
//!   Studio does not project).
//! - `sync_map`: local key ⇄ record id per entity (`sync_map` of plan §1.2).
//! - `sync_capture`: what the TEMP capture triggers saw (table, local key, column, wall ms), in
//!   order. The stamp pass ([`stamp_captures`]) turns it into `sync_dirty` with causal stamps per
//!   field at the captured time, at the latest seconds later (§9.3).
//! - `sync_dirty`: one row per changed field with its capture stamp (§9.3 schema).
//! - `sync_snap`: the projection snapshot per record (§9.3).
//! - `sync_conflict`: rows that are conflict copies (`conflictOf`, §5.5) for the "Conflicts" list.
//! - `sync_local`: rows of entities without a table (the own `device` record).
//! - `sync_ctx`: `enabled` (capture on while linked) and `applying` (set inside the cycle's
//!   transaction, so projections are never captured; never committed as 1).
//! - `sync_meta`: the engine state and the link settings.
//!
//! The capture triggers are TEMP like the undo journal's (`user::undo::install`), installed on
//! every connection that writes user data, so undo and redo replays are captured like any change.

use std::collections::{BTreeMap, HashMap};

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

use super::anchor::Content;
use super::catalogue::Catalogue;
use super::engine::{key, DirtyEntry, Engine, Key, Local, Projected, Row};
use super::file::EncHeader;
use super::hlc::{self, Clock};
use super::merge::State;
use super::record::{expanded, from_expanded};
use super::schema::{project, Projection};
use super::studio::{self, Ctx, SPECS};

/// Schema step V15 (appended to `user::schema::MIGRATIONS`).
pub const MIGRATION: &[&str] = &[
    "CREATE TABLE sync_record (entity TEXT NOT NULL, id TEXT NOT NULL, rec TEXT NOT NULL, PRIMARY KEY (entity, id))",
    "CREATE TABLE sync_map (entity TEXT NOT NULL, lkey TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (entity, lkey))",
    "CREATE UNIQUE INDEX sync_map_id_idx ON sync_map (entity, id)",
    "CREATE TABLE sync_capture (seq INTEGER PRIMARY KEY, tbl TEXT NOT NULL, lkey TEXT NOT NULL, col TEXT NOT NULL, at INTEGER NOT NULL)",
    "CREATE TABLE sync_dirty (entity TEXT NOT NULL, id TEXT NOT NULL, field TEXT NOT NULL, h TEXT NOT NULL, PRIMARY KEY (entity, id, field))",
    "CREATE TABLE sync_snap (entity TEXT NOT NULL, id TEXT NOT NULL, row TEXT NOT NULL, PRIMARY KEY (entity, id))",
    "CREATE TABLE sync_conflict (entity TEXT NOT NULL, lkey TEXT NOT NULL, ref TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (entity, lkey))",
    "CREATE TABLE sync_local (entity TEXT NOT NULL, id TEXT NOT NULL, row TEXT NOT NULL, PRIMARY KEY (entity, id))",
    "CREATE TABLE sync_ctx (enabled INTEGER NOT NULL, applying INTEGER NOT NULL)",
    "INSERT INTO sync_ctx (enabled, applying) VALUES (0, 0)",
    "CREATE TABLE sync_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
];

/// Tables of this module (never journaled by undo, never captured).
pub const TABLES: &[&str] = &["sync_record", "sync_map", "sync_capture", "sync_dirty", "sync_snap", "sync_conflict", "sync_local", "sync_ctx", "sync_meta"];

const NOW_MS: &str = "CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)";
const ON: &str = "(SELECT enabled = 1 AND applying = 0 FROM main.sync_ctx)";

fn lit(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

fn table_exists(c: &Connection, t: &str) -> rusqlite::Result<bool> {
    c.query_row("SELECT EXISTS (SELECT 1 FROM main.sqlite_master WHERE type = 'table' AND name = ?1)", [t], |r| r.get(0))
}

/// Installs the TEMP capture triggers (every connection that writes user data; idempotent).
pub fn install(c: &Connection) -> rusqlite::Result<()> {
    if !table_exists(c, "sync_ctx")? {
        return Ok(());
    }
    let old: Vec<String> = c
        .prepare("SELECT name FROM temp.sqlite_master WHERE type = 'trigger' AND name LIKE 'sync\\_%' ESCAPE '\\'")?
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    for n in old {
        c.execute_batch(&format!("DROP TRIGGER IF EXISTS temp.\"{n}\""))?;
    }
    let ins = "INSERT INTO main.sync_capture (tbl, lkey, col, at)";
    for (n, s) in SPECS.iter().enumerate() {
        let (t, tl) = (s.table, lit(studio::capture_tag(s)));
        let (kn, ko) = (studio::key_sql(s, "NEW."), studio::key_sql(s, "OLD."));
        // an aggregate entity watches only its own rows of a shared table (reading progress)
        let (wn, wo) = match studio::aggregate(s.entity) {
            Some(kind) => (format!(" AND NEW.kind = {}", lit(kind)), format!(" AND OLD.kind = {}", lit(kind))),
            None => (String::new(), String::new()),
        };
        let anchor_cols: &[&str] = if s.anchor { &studio::ANCHOR_COLS } else { &[] };
        let cols: String = s
            .cols
            .iter()
            .map(|(col, _)| *col)
            .chain(anchor_cols.iter().copied())
            .map(|col| format!("{ins} SELECT {tl}, {kn}, {}, {NOW_MS} WHERE ({ko}) IS ({kn}) AND OLD.{col} IS NOT NEW.{col};\n", lit(col)))
            .collect();
        c.execute_batch(&format!(
            "CREATE TEMP TRIGGER \"sync_{n}_i\" AFTER INSERT ON main.{t} WHEN {ON}{wn} BEGIN {ins} VALUES ({tl}, {kn}, '$all', {NOW_MS}); END;
             CREATE TEMP TRIGGER \"sync_{n}_d\" AFTER DELETE ON main.{t} WHEN {ON}{wo} BEGIN {ins} VALUES ({tl}, {ko}, '$del', {NOW_MS}); END;
             CREATE TEMP TRIGGER \"sync_{n}_u\" AFTER UPDATE ON main.{t} WHEN {ON}{wn} BEGIN
               {ins} SELECT {tl}, {ko}, '$del', {NOW_MS} WHERE ({ko}) IS NOT ({kn});
               {ins} SELECT {tl}, {kn}, '$all', {NOW_MS} WHERE ({ko}) IS NOT ({kn});
               {cols}
             END;"
        ))?;
    }
    // a deleted row is no conflict copy any more: SQLite may give its rowid to a new row
    for (n, s) in SPECS.iter().enumerate().filter(|(_, s)| matches!(s.key, studio::LocalKey::RowId)) {
        c.execute_batch(&format!(
            "CREATE TEMP TRIGGER \"sync_{n}_x\" AFTER DELETE ON main.{t} BEGIN
               DELETE FROM main.sync_conflict WHERE entity = {e} AND lkey = CAST(OLD.rowid AS TEXT); END;",
            t = s.table,
            e = lit(s.entity)
        ))?;
    }
    for (n, (table, parent, col, field)) in studio::CHILDREN.iter().enumerate() {
        let pt = lit(studio::spec(parent).map_or("", |s| s.table));
        let f = lit(field);
        c.execute_batch(&format!(
            "CREATE TEMP TRIGGER \"sync_c{n}_i\" AFTER INSERT ON main.{table} WHEN {ON} BEGIN {ins} VALUES ({pt}, CAST(NEW.{col} AS TEXT), {f}, {NOW_MS}); END;
             CREATE TEMP TRIGGER \"sync_c{n}_d\" AFTER DELETE ON main.{table} WHEN {ON} BEGIN {ins} VALUES ({pt}, CAST(OLD.{col} AS TEXT), {f}, {NOW_MS}); END;
             CREATE TEMP TRIGGER \"sync_c{n}_u\" AFTER UPDATE ON main.{table} WHEN {ON} BEGIN
               {ins} VALUES ({pt}, CAST(OLD.{col} AS TEXT), {f}, {NOW_MS});
               {ins} SELECT {pt}, CAST(NEW.{col} AS TEXT), {f}, {NOW_MS} WHERE NEW.{col} IS NOT OLD.{col};
             END;"
        ))?;
    }
    Ok(())
}

pub fn set_enabled(c: &Connection, on: bool) -> rusqlite::Result<()> {
    c.execute("UPDATE sync_ctx SET enabled = ?1, applying = 0", [on as i64])?;
    Ok(())
}

/// Plan D12: a replacing restore while linked stops the capture and marks the link for a re-join
/// (merge with the file) instead of capturing the restore's deletions.
pub fn suspend_for_restore(c: &Connection) -> rusqlite::Result<()> {
    if !table_exists(c, "sync_ctx")? {
        return Ok(());
    }
    let on: bool = c.query_row("SELECT enabled = 1 FROM sync_ctx", [], |r| r.get(0))?;
    if on {
        set_enabled(c, false)?;
        set_meta(c, "rejoin", &Value::Bool(true))?;
    }
    Ok(())
}

/// Marks a local row as conflict copy of another (an editor saved over a text it had not seen):
/// `conflictOf` = the original's id, `field` and the stamp of its current value (§5.5). Without a
/// link (or before the original reached the mirror) the copy is a plain row.
pub fn mark_conflict_copy(c: &Connection, entity: &str, orig: i64, copy: i64, field: &str) -> rusqlite::Result<()> {
    if !table_exists(c, "sync_map")? {
        return Ok(());
    }
    let id: Option<String> =
        c.query_row("SELECT id FROM sync_map WHERE entity = ?1 AND lkey = ?2", rusqlite::params![entity, orig.to_string()], |r| r.get(0)).optional()?;
    let Some(id) = id else { return Ok(()) };
    let rec: Option<String> = c.query_row("SELECT rec FROM sync_record WHERE entity = ?1 AND id = ?2", rusqlite::params![entity, id], |r| r.get(0)).optional()?;
    let h = rec.and_then(|t| serde_json::from_str::<Value>(&t).ok()).and_then(|v| v["f"][field]["h"].as_str().map(str::to_string));
    let Some(h) = h else { return Ok(()) };
    c.execute(
        "INSERT OR REPLACE INTO sync_conflict (entity, lkey, ref, created_at) VALUES (?1, ?2, ?3, ?4)",
        rusqlite::params![entity, copy.to_string(), serde_json::json!({"id": id, "field": field, "h": h}).to_string(), crate::user::now_ms()],
    )?;
    Ok(())
}

pub fn set_applying(c: &Connection, on: bool) -> rusqlite::Result<()> {
    c.execute("UPDATE sync_ctx SET applying = ?1", [on as i64])?;
    Ok(())
}

/// Whether captured changes wait for the stamp pass.
pub fn has_captures(c: &Connection) -> rusqlite::Result<bool> {
    c.query_row("SELECT EXISTS (SELECT 1 FROM sync_capture)", [], |r| r.get(0))
}

pub fn dirty_count(c: &Connection) -> rusqlite::Result<i64> {
    c.query_row("SELECT count(DISTINCT entity || ' ' || id) FROM sync_dirty", [], |r| r.get(0))
}

/// The rows of a device in `user.db`.
pub struct DbLocal<'a> {
    pub c: &'a Connection,
    pub content: &'a dyn Content,
    pub cat: &'a Catalogue,
    /// The first failed write (the `Local` trait returns nothing): the caller fails its
    /// transaction with it ([`DbLocal::check`]), so a lost stamp is never committed as synced.
    err: Option<rusqlite::Error>,
    /// This device's id (its per-device field of reading progress, §7.8): from the stored state,
    /// set from the engine where one is at hand ([`DbLocal::for_device`]).
    pub device: Option<String>,
}

impl<'a> DbLocal<'a> {
    pub fn new(c: &'a Connection, content: &'a dyn Content, cat: &'a Catalogue) -> Self {
        let device = meta(c, "state").ok().flatten().and_then(|v| v["deviceId"].as_str().map(str::to_string));
        DbLocal { c, content, cat, err: None, device }
    }

    /// Names the device whose rows these are (the engine's id wins over the stored state).
    pub fn for_device(&mut self, id: &str) {
        self.device = Some(id.to_string());
    }

    /// The first write that failed since the last check (the transaction must then roll back).
    pub fn check(&mut self) -> rusqlite::Result<()> {
        self.err.take().map_or(Ok(()), Err)
    }

    fn note<T>(&mut self, r: rusqlite::Result<T>) {
        if let Err(e) = r {
            log::warn!(target: "sync", "local sync write failed: {e}");
            self.err.get_or_insert(e);
        }
    }
}

impl DbLocal<'_> {
    fn ctx(&self) -> Ctx<'_> {
        Ctx { c: self.c, content: self.content, cat: self.cat, device: self.device.as_deref() }
    }

    fn json_row(&self, table: &str, e: &str, id: &str) -> Option<Row> {
        let t: Option<String> =
            self.c.query_row(&format!("SELECT row FROM {table} WHERE entity = ?1 AND id = ?2"), params![e, id], |r| r.get(0)).optional().ok().flatten();
        t.and_then(|s| serde_json::from_str(&s).ok())
    }

    fn set_json_row(&mut self, table: &str, e: &str, id: &str, row: Option<Row>) {
        let r = match row {
            Some(r) => self.c.execute(&format!("INSERT OR REPLACE INTO {table} (entity, id, row) VALUES (?1, ?2, ?3)"), params![e, id, Value::Object(r).to_string()]),
            None => self.c.execute(&format!("DELETE FROM {table} WHERE entity = ?1 AND id = ?2"), params![e, id]),
        };
        self.note(r);
    }
}

impl Local for DbLocal<'_> {
    fn row(&mut self, e: &str, id: &str) -> Option<Row> {
        if studio::spec(e).is_none() {
            return self.json_row("sync_local", e, id);
        }
        let lkey = studio::lkey_of(self.c, e, id).ok().flatten()?;
        studio::read(&self.ctx(), e, &lkey).ok().flatten()
    }

    fn put_row(&mut self, e: &str, id: &str, row: Option<Row>) {
        if studio::spec(e).is_none() {
            self.set_json_row("sync_local", e, id, row);
        }
    }

    fn snap(&mut self, e: &str, id: &str) -> Option<Row> {
        self.json_row("sync_snap", e, id)
    }

    fn set_snap(&mut self, e: &str, id: &str, row: Option<Row>) {
        self.set_json_row("sync_snap", e, id, row);
    }

    fn project(&mut self, e: &str, id: &str, fields: Option<&Row>) -> Projected {
        if studio::spec(e).is_none() {
            // preferences and reading places are rows of `sync_local` (the snapshot follows them,
            // so a local edit back to an older value is still a change)
            if !super::engine::QUIET.contains(&e) {
                return Projected::Skipped;
            }
            self.set_json_row("sync_local", e, id, fields.cloned());
            return match fields {
                Some(f) => Projected::Done(f.clone()),
                None => Projected::Removed,
            };
        }
        let lkey = studio::lkey_of(self.c, e, id).ok().flatten();
        let Some(f) = fields else {
            if let Some(k) = lkey {
                if studio::delete(self.c, e, &k).is_err() {
                    return Projected::Pending;
                }
                let r = self.c.execute("DELETE FROM sync_map WHERE entity = ?1 AND lkey = ?2", params![e, k]);
                self.note(r);
            }
            return Projected::Removed;
        };
        if self.c.execute_batch("SAVEPOINT sync_project").is_err() {
            return Projected::Pending;
        }
        let result = studio::write(&self.ctx(), e, id, lkey.as_deref(), f)
            .and_then(|k| studio::set_map(self.c, e, &k, id).map(|_| k).map_err(Into::into))
            .and_then(|k| studio::read(&self.ctx(), e, &k).map_err(Into::into));
        match result {
            Ok(Some(back)) => {
                let r = self.c.execute_batch("RELEASE sync_project");
                self.note(r);
                Projected::Done(back)
            }
            Ok(None) | Err(_) => {
                if let Err(err) = &result {
                    log::debug!(target: "sync", "pending {e}: {}", err.0);
                }
                let r = self.c.execute_batch("ROLLBACK TO sync_project; RELEASE sync_project");
                self.note(r);
                Projected::Pending
            }
        }
    }

    fn dirty(&mut self) -> Vec<(Key, DirtyEntry)> {
        let mut out: Vec<(Key, DirtyEntry)> = Vec::new();
        let mut at: HashMap<Key, usize> = HashMap::new();
        let Ok(mut stmt) = self.c.prepare("SELECT entity, id, field, h FROM sync_dirty ORDER BY rowid") else { return out };
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?)));
        for (e, id, f, h) in rows.into_iter().flatten().flatten() {
            let k = key(&e, &id);
            let i = *at.entry(k.clone()).or_insert_with(|| {
                out.push((k, DirtyEntry::new()));
                out.len() - 1
            });
            out[i].1.insert(f, h);
        }
        out
    }

    fn dirty_of(&mut self, k: &Key) -> DirtyEntry {
        let Ok(mut stmt) = self.c.prepare_cached("SELECT field, h FROM sync_dirty WHERE entity = ?1 AND id = ?2") else { return DirtyEntry::new() };
        let rows = stmt.query_map(params![k.0, k.1], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)));
        rows.into_iter().flatten().flatten().collect()
    }

    fn set_dirty(&mut self, k: &Key, entry: &DirtyEntry) {
        let r = self.c.execute("DELETE FROM sync_dirty WHERE entity = ?1 AND id = ?2", params![k.0, k.1]);
        self.note(r);
        for (f, h) in entry {
            let r = self.c.execute("INSERT INTO sync_dirty (entity, id, field, h) VALUES (?1, ?2, ?3, ?4)", params![k.0, k.1, f, h]);
            self.note(r);
        }
    }

    fn undirty(&mut self, k: &Key) {
        let r = self.c.execute("DELETE FROM sync_dirty WHERE entity = ?1 AND id = ?2", params![k.0, k.1]);
        self.note(r);
    }

    fn evict(&mut self, e: &str, id: &str) {
        self.project(e, id, None);
        self.set_snap(e, id, None);
    }
}

/// §9.3: turns the trigger captures into `sync_dirty` stamps (per field, at the captured time). A
/// change that cannot be stamped stays local and is shown as not synced.
pub fn stamp_captures(engine: &mut Engine, local: &mut DbLocal<'_>) -> rusqlite::Result<usize> {
    let rows: Vec<(i64, String, String, String, i64)> = local
        .c
        .prepare("SELECT seq, tbl, lkey, col, at FROM sync_capture ORDER BY seq")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let Some(last) = rows.last().map(|r| r.0) else { return Ok(0) };
    local.for_device(&engine.device_id.clone());
    for (_, tbl, lkey, col, at) in &rows {
        let Some(s) = studio::spec_of_table(tbl) else { continue };
        let e = s.entity;
        let aggregate = studio::aggregate(e).is_some();
        // one reading of several went: a change of the record while any reading is left (§7.8)
        let col = if aggregate && col == "$del" && studio::read(&local.ctx(), e, lkey)?.is_some() { "$all" } else { col.as_str() };
        if col == "$del" {
            if let Some(id) = studio::id_of(local.c, e, lkey)? {
                engine.capture_or_keep_local(local, &key(e, &id), &["$del".to_string()], (*at).max(0));
                local.c.execute("DELETE FROM sync_map WHERE entity = ?1 AND lkey = ?2", params![e, lkey])?;
            }
            continue;
        }
        let Some(row) = studio::read(&local.ctx(), e, lkey)? else { continue }; // gone again
        let id = if s.derived {
            match studio::derived_of(&local.ctx(), e, lkey)? {
                Some(id) => {
                    studio::set_map(local.c, e, lkey, &id)?;
                    id
                }
                None => continue,
            }
        } else {
            studio::ensure_uid(local.c, e, lkey)?
        };
        let fields: Vec<String> = if col == "$all" || aggregate {
            row.keys().cloned().collect()
        } else {
            match s.cols.iter().find(|(c, _)| *c == col) {
                Some((_, f)) => f.iter().map(|x| x.to_string()).collect(),
                None if studio::ANCHOR_COLS.contains(&col) && e == "memoryVerse" => vec!["ed".into(), "from".into(), "to".into()],
                None if studio::ANCHOR_COLS.contains(&col) => vec!["anchor".into()],
                None => vec![col.to_string()],
            }
        };
        engine.capture_or_keep_local(local, &key(e, &id), &fields, (*at).max(0));
    }
    local.c.execute("DELETE FROM sync_capture WHERE seq <= ?1", [last])?;
    Ok(rows.len())
}

/// The answer to held mass deletes ([`Engine::resolve_deletes`]) in `user.db`. Applied deletes
/// are projections of other devices' tombstones (`applying` set): neither the rows nor their
/// cascades become own changes.
pub fn resolve_deletes(engine: &mut Engine, local: &mut DbLocal<'_>, apply: bool, at: i64) -> rusqlite::Result<()> {
    set_applying(local.c, apply)?;
    engine.resolve_deletes(local, apply, at);
    set_applying(local.c, false)
}

/// Restores an older version of the file ([`Engine::restore_from`]) in `user.db`: the old rows are
/// placed as projections (`applying` set, so the triggers capture nothing twice) and then captured
/// as own changes of all their fields.
pub fn restore(engine: &mut Engine, local: &mut DbLocal<'_>, old: &State, at: i64) -> rusqlite::Result<usize> {
    set_applying(local.c, true)?;
    let n = engine.restore_from(local, old, at);
    set_applying(local.c, false)?;
    Ok(n)
}

// ---- persistence ----------------------------------------------------------------------------------

fn enc_json(e: &Option<Option<EncHeader>>) -> Value {
    match e {
        None => Value::Null,
        Some(None) => json!({"plain": true}),
        Some(Some(h)) => json!({"iter": h.iter, "keyCheck": h.key_check, "salt": h.salt}),
    }
}

fn enc_from(v: &Value) -> Option<Option<EncHeader>> {
    if v.is_null() {
        None
    } else if v["plain"] == true {
        Some(None)
    } else {
        Some(Some(EncHeader { iter: v["iter"].as_u64().unwrap_or(0) as u32, key_check: v["keyCheck"].as_str().unwrap_or("").into(), salt: v["salt"].as_str().unwrap_or("").into() }))
    }
}

fn keys_json(s: &std::collections::BTreeSet<Key>) -> Value {
    Value::Array(s.iter().map(|(e, id)| json!([e, id])).collect())
}

fn keys_from(v: &Value) -> std::collections::BTreeSet<Key> {
    v.as_array().into_iter().flatten().filter_map(|x| Some(key(x[0].as_str()?, x[1].as_str()?))).collect()
}

pub fn meta(c: &Connection, k: &str) -> rusqlite::Result<Option<Value>> {
    let t: Option<String> = c.query_row("SELECT value FROM sync_meta WHERE key = ?1", [k], |r| r.get(0)).optional()?;
    Ok(t.and_then(|s| serde_json::from_str(&s).ok()))
}

pub fn set_meta(c: &Connection, k: &str, v: &Value) -> rusqlite::Result<()> {
    c.execute("INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?1, ?2)", params![k, v.to_string()])?;
    Ok(())
}

/// The mirror as stored.
pub fn load_mirror(c: &Connection) -> rusqlite::Result<State> {
    let mut s = State::new();
    let mut stmt = c.prepare("SELECT entity, rec FROM sync_record")?;
    for row in stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
        let (e, t) = row?;
        if let Some(r) = serde_json::from_str::<Value>(&t).ok().and_then(|v| from_expanded(&v).ok()) {
            s.entry(e).or_default().insert(r.id.clone(), r);
        }
    }
    Ok(s)
}

/// Restores the engine state (§9.5: everything but `instance` and `gen_outside`).
pub fn load_engine(c: &Connection, engine: &mut Engine) -> rusqlite::Result<bool> {
    let Some(v) = meta(c, "state")? else { return Ok(false) };
    let s = |k: &str| v[k].as_str().map(str::to_string);
    if let Some(d) = s("deviceId") {
        engine.device_id = d;
    }
    engine.clock = Clock::new(engine.device_id.clone(), v["clockL"].as_i64().unwrap_or(0), v["clockC"].as_u64().unwrap_or(0) as u32);
    engine.sync_id = s("syncId");
    engine.aliases = v["aliases"].as_array().into_iter().flatten().filter_map(|x| x.as_str().map(str::to_string)).collect();
    engine.enc_expected = enc_from(&v["encExpected"]);
    engine.max_rev_seen = v["maxRevSeen"].as_u64().unwrap_or(0);
    engine.ack_rev = v["ackRev"].as_u64().unwrap_or(0);
    engine.last_seen_h = s("lastSeenH");
    engine.seen_drop_epoch = v["seenDropEpoch"].as_u64();
    engine.gen = v["gen"].as_u64().unwrap_or(0);
    engine.last_own_write_h = s("lastOwnWriteH");
    engine.journal = v["journal"] == true;
    engine.held = keys_from(&v["held"]);
    engine.held_deletes = keys_from(&v["heldDeletes"]);
    engine.pending = keys_from(&v["pending"]);
    engine.not_synced = keys_from(&v["notSynced"]);
    engine.restart_of = s("restartOf");
    engine.recent_deletes = v["recentDeletes"].as_array().into_iter().flatten().filter_map(|x| Some((x[0].as_i64()?, x[1].as_u64()? as usize))).take(1000).collect();
    if let Some(n) = s("name") {
        engine.name = n;
    }
    engine.status = match v["status"].as_str() {
        Some("removed") => "removed",
        _ => "linked",
    };
    engine.mirror = load_mirror(c)?;
    Ok(true)
}

/// The set and the encryption expectation (§10.4) of the link stored last: `(syncId, aliases,
/// encExpected)`. Unlinking keeps it, so a new join can tell a file of a set this installation
/// knew as encrypted. `None` without a stored link state.
pub fn stored_link(c: &Connection) -> rusqlite::Result<Option<(String, Vec<String>, Option<Option<EncHeader>>)>> {
    let Some(v) = meta(c, "state")? else { return Ok(None) };
    let Some(id) = v["syncId"].as_str() else { return Ok(None) };
    let aliases = v["aliases"].as_array().into_iter().flatten().filter_map(|x| x.as_str().map(str::to_string)).collect();
    Ok(Some((id.to_string(), aliases, enc_from(&v["encExpected"]))))
}

/// Stores the engine state and the records of the mirror that differ from `before`.
pub fn save_engine(c: &Connection, engine: &Engine, before: &State) -> rusqlite::Result<usize> {
    save_state(c, engine)?;
    let mut n = 0;
    let mut up = c.prepare_cached("INSERT OR REPLACE INTO sync_record (entity, id, rec) VALUES (?1, ?2, ?3)")?;
    for (e, m) in &engine.mirror {
        let old = before.get(e);
        for (id, r) in m {
            if old.and_then(|o| o.get(id)) != Some(r) {
                up.execute(params![e, id, expanded(r).to_string()])?;
                n += 1;
            }
        }
    }
    let mut del = c.prepare_cached("DELETE FROM sync_record WHERE entity = ?1 AND id = ?2")?;
    for (e, m) in before {
        for id in m.keys() {
            if engine.mirror.get(e).is_none_or(|x| !x.contains_key(id)) {
                del.execute(params![e, id])?;
                n += 1;
            }
        }
    }
    Ok(n)
}

/// Stores the engine state without the mirror: for local edits (`Engine::put`, captures), which
/// change the clock and the dirty list but never the mirror, so no copy or walk of it is needed.
pub fn save_state(c: &Connection, engine: &Engine) -> rusqlite::Result<()> {
    let v = json!({
        "deviceId": engine.device_id, "name": engine.name, "clockL": engine.clock.l, "clockC": engine.clock.c,
        "syncId": engine.sync_id, "aliases": engine.aliases.iter().collect::<Vec<_>>(), "encExpected": enc_json(&engine.enc_expected),
        "maxRevSeen": engine.max_rev_seen, "ackRev": engine.ack_rev, "lastSeenH": engine.last_seen_h, "seenDropEpoch": engine.seen_drop_epoch,
        "gen": engine.gen, "lastOwnWriteH": engine.last_own_write_h, "journal": engine.journal, "held": keys_json(&engine.held), "heldDeletes": keys_json(&engine.held_deletes),
        "pending": keys_json(&engine.pending), "notSynced": keys_json(&engine.not_synced), "restartOf": engine.restart_of,
        "status": engine.status, "recentDeletes": engine.recent_deletes.iter().map(|(t, n)| json!([t, n])).collect::<Vec<_>>(),
    });
    set_meta(c, "state", &v)
}

/// Drops the mirror and every link state (unlink keeps the data, §9.5; a new link starts fresh).
pub fn clear(c: &Connection) -> rusqlite::Result<()> {
    for t in ["sync_record", "sync_map", "sync_capture", "sync_dirty", "sync_snap", "sync_local", "sync_meta"] {
        c.execute(&format!("DELETE FROM {t}"), [])?;
    }
    set_enabled(c, false)
}

// ---- linking (§8.2) -------------------------------------------------------------------------------

/// What linking would do: per entity, rows only here, records only in the file, and matches.
#[derive(Debug, Clone, Default, serde::Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub to_file: BTreeMap<String, usize>,
    pub to_here: BTreeMap<String, usize>,
    pub matched: BTreeMap<String, usize>,
}

/// Assigns ids to every local row before the first cycle of a create or join: the file record
/// with the same dedupe key, Studio's 32-hex `item_uid`, or the seed uid; derived ids for natural
/// keys. Each row becomes a captured change stamped with its own time (clamped to `wall`, counter
/// 0). With `dry`, nothing is written and only the preview is computed.
pub fn seed(engine: &mut Engine, local: &mut DbLocal<'_>, file: Option<&State>, wall: i64, dry: bool) -> rusqlite::Result<Preview> {
    let pv = seed_entities(engine, local, file, wall, dry, None)?;
    if !dry {
        set_projected(local.c)?;
    }
    Ok(pv)
}

/// Remembers which entities this version projects (§12.2 "Newly projected entities").
fn set_projected(c: &Connection) -> rusqlite::Result<()> {
    set_meta(c, "projected", &json!(SPECS.iter().map(|s| s.entity).collect::<Vec<_>>()))
}

/// §12.2: the first cycle after an update that projects entities the link did not project before
/// (`userXref` and the chains since format 1.2). The own rows of those entities are matched to the
/// mirror's records by their dedupe key and captured, as at a join, and every record of them in
/// the mirror is projected in this cycle. Runs once per link; returns the entities it took up.
pub fn upgrade_projection(engine: &mut Engine, local: &mut DbLocal<'_>, wall: i64) -> rusqlite::Result<Vec<&'static str>> {
    let had: Vec<String> = match meta(local.c, "projected")? {
        Some(v) => v.as_array().into_iter().flatten().filter_map(|x| x.as_str().map(str::to_string)).collect(),
        None => studio::PROJECTED_BEFORE_1_2.iter().map(|s| s.to_string()).collect(),
    };
    let new: Vec<&'static str> = SPECS.iter().map(|s| s.entity).filter(|e| !had.iter().any(|h| h == e)).collect();
    if new.is_empty() {
        return Ok(new);
    }
    let known: State = engine.mirror.iter().filter(|(e, _)| new.contains(&e.as_str())).map(|(e, m)| (e.clone(), m.clone())).collect();
    seed_entities(engine, local, Some(&known), wall, false, Some(&new))?;
    for (e, m) in &known {
        for id in m.keys() {
            engine.pending.insert(key(e, id));
        }
    }
    set_projected(local.c)?;
    log::info!(target: "sync", "now projected: {}", new.join(", "));
    Ok(new)
}

fn seed_entities(
    engine: &mut Engine,
    local: &mut DbLocal<'_>,
    file: Option<&State>,
    wall: i64,
    dry: bool,
    only: Option<&[&str]>,
) -> rusqlite::Result<Preview> {
    let mut pv = Preview::default();
    local.for_device(&engine.device_id.clone());
    // the file's live records by dedupe key
    let mut by_key: HashMap<(String, String), Vec<String>> = HashMap::new();
    let mut file_ids: BTreeMap<String, std::collections::BTreeSet<String>> = BTreeMap::new();
    // ids the file holds as tombstones: an unmatched local row never takes one (§8.2: joining
    // deletes nothing here)
    let mut dead: std::collections::HashSet<(String, String)> = Default::default();
    for (e, m) in file.into_iter().flatten() {
        if studio::spec(e).is_none() {
            continue;
        }
        dead.extend(m.values().filter(|r| r.del.v).map(|r| (e.clone(), r.id.clone())));
        for r in m.values().filter(|r| !r.del.v) {
            file_ids.entry(e.clone()).or_default().insert(r.id.clone());
            if let Some(Projection::Fields(f)) = project(e, r, &engine.cat) {
                let k = studio::dedupe_key(e, &f).map(|k| Value::Array(k).to_string()).unwrap_or_else(|| full_key(&f));
                by_key.entry((e.clone(), k)).or_default().push(r.id.clone());
            }
        }
    }
    let mut used: std::collections::HashSet<(String, String)> = Default::default();
    let mut ordinals: HashMap<(String, String), usize> = HashMap::new();
    for s in SPECS.iter().filter(|s| only.is_none_or(|o| o.contains(&s.entity))) {
        let e = s.entity;
        for lkey in studio::all_keys(local.c, s)? {
            let Some(row) = studio::read(&local.ctx(), e, &lkey)? else { continue };
            let existing = studio::id_of(local.c, e, &lkey)?;
            let id = if s.derived {
                match studio::derived_of(&local.ctx(), e, &lkey)? {
                    Some(id) => id,
                    None => continue,
                }
            } else if let Some(id) = existing {
                id
            } else {
                let dk = studio::dedupe_key(e, &row).map(|k| Value::Array(k).to_string());
                // entities without a dedupe key match only a file record with identical fields (a
                // re-join after a restore, plan D12); otherwise they get random uids (§8.2)
                let probe = dk.clone().unwrap_or_else(|| full_key(&row));
                let from_file =
                    by_key.get(&(e.to_string(), probe)).and_then(|ids| ids.iter().find(|id| !used.contains(&(e.to_string(), (*id).clone()))).cloned());
                match (from_file, dk) {
                    (Some(id), _) => id,
                    (None, Some(k)) => {
                        let n = ordinals.entry((e.to_string(), k.clone())).or_insert(0);
                        let mut parts: Vec<Value> = serde_json::from_str(&k).unwrap_or_default();
                        parts.push(Value::from(*n as u64));
                        *n += 1;
                        let adopted = if dry { None } else { adopt_item_uid(local.c, e, &lkey)? };
                        adopted.unwrap_or_else(|| super::ids::seed_uid(e, &Value::Array(parts)).unwrap_or_else(|_| studio::random_uid()))
                    }
                    (None, None) => studio::random_uid(),
                }
            };
            let id = if !s.derived && dead.contains(&(e.to_string(), id.clone())) { studio::random_uid() } else { id };
            used.insert((e.to_string(), id.clone()));
            let bucket = if file_ids.get(e).is_some_and(|x| x.contains(&id)) { &mut pv.matched } else { &mut pv.to_file };
            *bucket.entry(e.to_string()).or_default() += 1;
            if dry {
                continue;
            }
            studio::set_map(local.c, e, &lkey, &id)?;
            let t = studio::row_time(local.c, s, &lkey)?.clamp(0, wall);
            // a time no stamp can carry: the row stays unsynced rather than captured with no stamp
            let Ok(h) = hlc::fmt(t, 0, &engine.device_id) else {
                log::warn!(target: "sync", "{e} {lkey}: no stamp for its time {t}; not captured");
                continue;
            };
            let entry: DirtyEntry = row.keys().map(|f| (f.clone(), h.clone())).collect();
            local.set_dirty(&key(e, &id), &entry);
        }
    }
    for (e, ids) in &file_ids {
        let n = ids.iter().filter(|id| !used.contains(&(e.clone(), (*id).clone()))).count();
        if n > 0 {
            pv.to_here.insert(e.clone(), n);
        }
    }
    Ok(pv)
}

/// All fields of a row in a fixed order (matching rows of entities without a dedupe key).
fn full_key(f: &Row) -> String {
    let mut v: Vec<(&String, &Value)> = f.iter().filter(|(k, _)| k.as_str() != "conflictOf").collect();
    v.sort_by(|a, b| a.0.cmp(b.0));
    format!("full:{}", serde_json::to_string(&v).unwrap_or_default())
}

fn adopt_item_uid(c: &Connection, entity: &str, lkey: &str) -> rusqlite::Result<Option<String>> {
    let owner = match entity {
        "note" | "document" | "highlight" | "collection" => entity,
        _ => return Ok(None),
    };
    c.query_row(
        "SELECT uid FROM item_uid WHERE owner = ?1 AND owner_id = ?2 AND length(uid) = 32 AND uid NOT GLOB '*[^0-9a-f]*'
          AND NOT EXISTS (SELECT 1 FROM sync_map m WHERE m.entity = ?3 AND m.id = item_uid.uid) ORDER BY rowid LIMIT 1",
        params![owner, lkey.parse::<i64>().unwrap_or(-1), entity],
        |r| r.get(0),
    )
    .optional()
}

/// The conflict copies (§5.5) still marked, newest first.
pub fn conflicts(c: &Connection, limit: usize) -> rusqlite::Result<Vec<(String, String, Value, i64)>> {
    let mut stmt = c.prepare("SELECT entity, lkey, ref, created_at FROM sync_conflict ORDER BY created_at DESC, lkey LIMIT ?1")?;
    let rows = stmt
        .query_map([limit as i64], |r| Ok((r.get(0)?, r.get(1)?, serde_json::from_str(&r.get::<_, String>(2)?).unwrap_or(Value::Null), r.get(3)?)))?
        .collect();
    rows
}

/// Keeps a conflict copy as a normal item: clears `conflictOf` as a local change (§5.5).
pub fn dismiss_conflict(c: &Connection, entity: &str, lkey: &str) -> rusqlite::Result<bool> {
    let Some(s) = studio::spec(entity) else { return Ok(false) };
    let n = c.execute("DELETE FROM sync_conflict WHERE entity = ?1 AND lkey = ?2", params![entity, lkey])?;
    if n > 0 {
        c.execute(
            &format!("INSERT INTO sync_capture (tbl, lkey, col, at) SELECT ?1, ?2, 'conflictOf', {NOW_MS} WHERE (SELECT enabled FROM sync_ctx) = 1"),
            params![s.table, lkey],
        )?;
    }
    Ok(n > 0)
}
