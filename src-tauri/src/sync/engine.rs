//! The sync cycle (§9.1) of one device, independent of where its rows live. The device keeps the
//! mirror, the clock and the link state; its rows, projection snapshots and captured changes live
//! behind [`Local`]: the in-memory rows of the simulator (`sim::MemLocal`) or the tables of
//! `user.db` (`sync::db`). The file access is the caller's: a cycle gets the bytes it read
//! ([`Inputs`]) and returns the bytes to write ([`WriteJob`]); [`Engine::confirm`] takes the
//! read-back. So the scenario vectors run this very code, and Studio can read and write the file
//! without holding the database.

use std::collections::{BTreeMap, BTreeSet};

use serde_json::{json, Map, Value};

use super::canon::{same, sha256hex};
use super::catalogue::{Catalogue, Kind};
use super::crypto::Keys;
use super::file::{check_enc_expected, decode_file, encode_file, read_header, Decoded, EncHeader, EncodeEnc, EncodeOpts, KeySource, CLIENT_MAX_RAW, MAX_UNKNOWN_RAW, PART_TARGET};
use super::gc::{self, GcParams};
use super::hlc::{self, author, Clock, HLC_MAX_MS, SKEW_LIMIT_MS};
use super::merge::{get, merge_record, merge_with_conflicts, normalize, put, revive_repair, State};
use super::protect::protect_error;
use super::record::{Del, FieldState, Record, SeenText};
use super::schema::{project, Projection};
use super::{error_class, SyncError};

pub type Key = (String, String);
pub type Row = Map<String, Value>;

/// More deletes of other devices' making in one merge wait for the user. Anyone who can write the
/// file can write tombstones (a plaintext set has no MAC); this keeps a hostile or mistaken writer
/// from emptying every device at once.
pub const MASS_DELETE_LIMIT: usize = 100;
/// The guard's limit never drops below this many deletes (small sets).
pub const MASS_DELETE_FLOOR: usize = 20;
/// Other devices' applied deletes are summed over this window: many small merges of deletes count
/// like one large one.
pub const MASS_DELETE_WINDOW_MS: i64 = 86_400_000;

/// Entities a device keeps as plain rows beside its tables (`sync_local`): preferences (§7.4) and
/// reading places (§7.6). Applying them refreshes no view; the caller reads `Engine::quiet_changed`.
pub const QUIET: &[&str] = &["pref", "lastRead"];

/// The bucket of an entity in the per-entity counts of the status ([`Report::received`],
/// [`Engine::unsent`]): catalogue entities by name, everything else (unknown entities of a newer
/// minor, or names a damaged or hostile file made up) as `other`, so the counts stay bounded by
/// the catalogue whatever a file holds.
pub fn count_bucket<'a>(cat: &Catalogue, e: &'a str) -> &'a str {
    if cat.entities.contains_key(e) {
        e
    } else {
        "other"
    }
}

/// Records of `after` that differ from `before` (new, changed or deleted), per [`count_bucket`].
pub fn changed_by_entity(cat: &Catalogue, before: &State, after: &State) -> BTreeMap<String, usize> {
    let mut out: BTreeMap<String, usize> = BTreeMap::new();
    for (e, m) in after {
        let n = m.values().filter(|r| get(before, e, &r.id) != Some(*r)).count();
        if n > 0 {
            *out.entry(count_bucket(cat, e).to_string()).or_default() += n;
        }
    }
    out
}

pub fn key(e: &str, id: &str) -> Key {
    (e.to_string(), id.to_string())
}

/// Captured changes of one record (§9.3): field name or `$del` → capture stamp.
pub type DirtyEntry = BTreeMap<String, String>;

/// What projecting a record into the local tables did (§7.2).
#[derive(Debug, Clone, PartialEq)]
pub enum Projected {
    /// The row now holds the values; the payload is the row as read back (the new snapshot).
    Done(Row),
    /// The row was removed (tombstone) or there was none.
    Removed,
    /// This device keeps the record in its mirror only (an entity it does not project).
    Skipped,
    /// The record cannot be placed yet (an anchor into missing content, a missing parent): it
    /// stays in the mirror and is retried later; the local row is left alone.
    Pending,
}

/// The rows of a device: its domain tables in canonical field form.
pub trait Local {
    /// The local row of a record in canonical fields (only the fields this device stores); `None`
    /// when the record has no row.
    fn row(&mut self, e: &str, id: &str) -> Option<Row>;
    /// Writes a row directly (the own `device` record; simulated user edits). Not a projection.
    fn put_row(&mut self, e: &str, id: &str, row: Option<Row>);
    fn snap(&mut self, e: &str, id: &str) -> Option<Row>;
    fn set_snap(&mut self, e: &str, id: &str, row: Option<Row>);
    /// §7.2: places the projected fields of a live record (`Some`) or removes the row (`None`).
    fn project(&mut self, e: &str, id: &str, fields: Option<&Row>) -> Projected;
    /// The captured changes, in capture order.
    fn dirty(&mut self) -> Vec<(Key, DirtyEntry)>;
    /// The captured changes of one record (a capture reads only these, not the whole list).
    fn dirty_of(&mut self, k: &Key) -> DirtyEntry {
        self.dirty().into_iter().find(|(x, _)| x == k).map(|(_, e)| e).unwrap_or_default()
    }
    fn set_dirty(&mut self, k: &Key, entry: &DirtyEntry);
    fn undirty(&mut self, k: &Key);
    /// History records evicted by the window (§5.9) leave the local table without a tombstone.
    fn evict(&mut self, e: &str, id: &str) {
        self.project(e, id, None);
        self.set_snap(e, id, None);
    }
}

/// The options of one cycle.
#[derive(Debug, Clone, Default)]
pub struct CycleOpts {
    /// The user creates the file: a missing file is no error.
    pub create: bool,
    /// The user agreed to merge a file of another sync set (§9.5).
    pub accept_other: bool,
    /// Siblings are merged (desktops, §9.2).
    pub lists_siblings: bool,
    /// A merge that projects more records than this, or holds new deletes, stops before the file
    /// is encoded and sets [`Report::needs_snapshot`]: the caller rolls back, takes a safety
    /// snapshot and runs the cycle again (`service::apply_in`). No work is spent on a write that
    /// is thrown away.
    pub snapshot_above: Option<usize>,
}

/// What the caller read: the main file (`None` = missing) and the siblings beside it.
#[derive(Debug, Clone, Default)]
pub struct Inputs {
    pub main: Option<Vec<u8>>,
    pub siblings: Vec<(String, Vec<u8>)>,
    /// `main` already decoded with this engine's keys ([`Engine::predecode`], outside any database
    /// lock); taken by the cycle instead of decoding again.
    pub decoded: std::cell::RefCell<Option<Decoded>>,
    /// `siblings` already opened ([`Engine::predecode`]), in the same order; taken by the cycle.
    pub siblings_decoded: std::cell::RefCell<Vec<Option<Result<Decoded, &'static str>>>>,
    /// The decision hashes of `decoded` (with and without acknowledgements, no refused ids),
    /// computed with it outside the database lock; taken by the cycle together with `decoded`.
    pub decoded_hashes: std::cell::RefCell<Option<(String, String)>>,
    /// Further siblings wait beside the file (the read stopped at its limits): the caller runs
    /// the next cycle soon instead of waiting for the file to change.
    pub more_siblings: bool,
    /// The main file's size and time as stated before it was read (the base of the write's
    /// compare-and-swap, [`Base`]); `None` where the platform cannot tell.
    pub main_stat: Option<super::store::FileStat>,
}

/// What a cycle did (status, scenario expectations, log).
#[derive(Debug, Clone, Default)]
pub struct Report {
    /// The cycle stopped before the write because of [`CycleOpts::snapshot_above`].
    pub needs_snapshot: bool,
    pub wrote: bool,
    pub error: Option<&'static str>,
    pub copies: Vec<(String, String)>,
    pub prompt: usize,
    pub refused: usize,
    pub warnings: Vec<String>,
    pub identity: Option<&'static str>,
    pub read_only: bool,
    pub journal: bool,
    pub rev: u64,
    pub confirmed: bool,
    /// Records the merge changed and projected (the UI refreshes when > 0).
    pub applied: usize,
    pub folded: usize,
    pub not_synced: usize,
    /// Every sibling the cycle got, with the code that kept it out (`None`: merged, §9.2).
    pub siblings: Vec<(String, Option<&'static str>)>,
    /// The own bytes of this cycle's write did not decode (`E_VERIFY`): kept aside, writing pauses.
    pub own_invalid: bool,
    /// Records the merge of the file and its siblings changed in the mirror, per entity
    /// ([`count_bucket`]): what this cycle received from other devices.
    pub received: BTreeMap<String, usize>,
    /// This device's own changes a confirmed write of this cycle carried, per entity (set by the
    /// runtime from [`Engine::sent`]).
    pub sent: BTreeMap<String, usize>,
}

/// What the main file was when the cycle read it: a write replaces it only while it still is
/// (compare-and-swap, so another device's write that landed meanwhile is never overwritten unseen).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Base {
    pub len: u64,
    pub modified: Option<std::time::SystemTime>,
    pub sha: String,
}

#[cfg(test)]
thread_local! {
    /// Files encoded or decoded on this thread (tests: none of it may run under the database lock).
    pub static CODED: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// What a cycle decided to write, before it is encoded ([`Engine::cycle_plan`]): encoding
/// (compression, encryption) needs no database, so the caller does it after the transaction.
#[derive(Debug, Clone)]
pub struct WritePlan {
    rev: u64,
    drop_epoch: u64,
    drop_acks: Option<Vec<String>>,
    restart_of: Option<String>,
    wall: i64,
    siblings: Vec<String>,
    base: Option<Base>,
    /// `max_rev_seen` before the plan took `rev` (restored when the encoding fails).
    max_rev_before: u64,
}

/// A write the cycle decided on (§9.1 step 10): the caller writes `bytes`, reads the file back and
/// passes the read-back to [`Engine::confirm`].
#[derive(Debug, Clone)]
pub struct WriteJob {
    pub bytes: Vec<u8>,
    pub rev: u64,
    /// Names of the merged siblings, retired after a confirmed write (§9.2).
    pub siblings: Vec<String>,
    /// The main file as read (`None`: there was none, the write creates it).
    pub base: Option<Base>,
}

/// The device configuration.
#[derive(Debug, Clone)]
pub struct DeviceConfig {
    pub device_id: String,
    pub name: String,
    pub app: String,
    pub platform: String,
    pub app_version: String,
    pub skew_ms: i64,
    pub instance: String,
    pub passphrase: Option<String>,
    pub salt: Option<String>,
    pub iter: u32,
    pub no_protect: bool,
}

/// Entries of the key cache: the current keys and the previous ones (a passphrase change or an
/// inspected file of another set); older ones are dropped, which zeroes them (`Keys: Drop`).
const KEY_CACHE: usize = 2;

type KeyCache = parking_lot::Mutex<Vec<([u8; 32], Keys)>>;

fn key_cache() -> &'static KeyCache {
    static CACHE: std::sync::OnceLock<KeyCache> = std::sync::OnceLock::new();
    CACHE.get_or_init(Default::default)
}

/// Cache key of a passphrase, salt and iteration count: an HMAC under a secret of this process,
/// so the cache never holds the passphrase itself.
fn cache_key(passphrase: &str, salt: &str, iter: u32) -> [u8; 32] {
    use hmac::{Hmac, Mac};
    static SECRET: std::sync::OnceLock<[u8; 32]> = std::sync::OnceLock::new();
    let secret = SECRET.get_or_init(|| {
        let mut b = [0u8; 32];
        rand::RngCore::fill_bytes(&mut rand::rngs::OsRng, &mut b);
        b
    });
    let mut m = <Hmac<sha2::Sha256> as Mac>::new_from_slice(secret).expect("HMAC takes any key length");
    m.update(&iter.to_be_bytes());
    m.update(&(salt.len() as u64).to_be_bytes());
    m.update(salt.as_bytes());
    m.update(passphrase.as_bytes());
    m.finalize().into_bytes().into()
}

/// Derived keys, cached per passphrase, salt and iterations (PBKDF2 runs once per combination;
/// at most [`KEY_CACHE`] combinations are kept).
pub fn keys_for(passphrase: &str, salt: &str, iter: u32) -> Result<Keys, SyncError> {
    let k = cache_key(passphrase, salt, iter);
    {
        let mut cache = key_cache().lock();
        if let Some(i) = cache.iter().position(|(ck, _)| *ck == k) {
            let hit = cache.remove(i);
            let keys = hit.1.clone();
            cache.push(hit); // most recent last
            return Ok(keys);
        }
    }
    let keys = super::crypto::derive_keys(passphrase, salt, iter)?;
    let mut cache = key_cache().lock();
    cache.retain(|(ck, _)| *ck != k);
    cache.push((k, keys.clone()));
    let over = cache.len().saturating_sub(KEY_CACHE);
    cache.drain(..over);
    Ok(keys)
}

/// Drops every cached key (unlinking, a new passphrase, starting over).
pub fn forget_keys() {
    key_cache().lock().clear();
}

#[cfg(test)]
pub(crate) fn cached_keys() -> usize {
    key_cache().lock().len()
}

#[cfg(test)]
mod key_cache_tests {
    use super::*;

    /// The cache is bounded, keyed without the passphrase, and gives the same keys again.
    #[test]
    fn the_key_cache_is_bounded_and_holds_no_passphrase() {
        let salt = "00112233445566778899aabbccddeeff";
        let a = keys_for("erste lange Passphrase", salt, 1000).unwrap();
        for i in 0..5 {
            keys_for(&format!("andere Passphrase Nummer {i}"), salt, 1000).unwrap();
            assert!(cached_keys() <= KEY_CACHE, "{} entries", cached_keys());
        }
        assert_eq!(keys_for("erste lange Passphrase", salt, 1000).unwrap().key_check, a.key_check);
        assert_ne!(cache_key("x", salt, 1000), cache_key("y", salt, 1000));
        assert_ne!(cache_key("x", salt, 1000), cache_key("x", salt, 1001));
        // the salt length is part of the key: ("ab", "c") and ("a", "bc") differ
        assert_ne!(cache_key("c", "ab", 1), cache_key("bc", "a", 1));
    }
}

/// One device: the mirror, the clock and the link state of §9 (everything a backup of `user.db`
/// holds, plus `instance` and `gen_outside`, which live outside every backup).
pub struct Engine {
    pub name: String,
    pub device_id: String,
    pub app: String,
    pub platform: String,
    pub app_version: String,
    pub skew: i64,
    pub instance: String,
    pub passphrase: Option<String>,
    pub salt: Option<String>,
    pub iter: u32,
    pub no_protect: bool,
    pub cat: Catalogue,
    pub params: GcParams,
    pub unknown_raw_limit: u64,
    pub part_raw: usize,
    pub clock: Clock,
    pub mirror: State,
    pub held: BTreeSet<Key>,
    /// Deletes that arrived in one merge in such numbers that the user decides first (a local
    /// guard, not part of the format): the rows stay until [`Engine::resolve_deletes`].
    pub held_deletes: BTreeSet<Key>,
    /// More deletes than this from other devices in one merge are held ([`held_deletes`](Self::held_deletes)):
    /// the upper bound of the guard's limit (see [`Engine::mass_delete_threshold`]).
    pub mass_delete_limit: usize,
    /// Other devices' deletes applied here (wall time, count) within [`MASS_DELETE_WINDOW_MS`].
    pub recent_deletes: Vec<(i64, usize)>,
    /// Captured changes §11.3 refused at fold time (shown as "not synced").
    pub not_synced: BTreeSet<Key>,
    /// Records that could not be placed (§7.2, anchors into missing content); retried each cycle.
    pub pending: BTreeSet<Key>,
    /// [`QUIET`] entities whose rows a merge changed since the caller last took this set.
    pub quiet_changed: BTreeSet<String>,
    /// The minor this device implements, in its `device` record (§13; the scenario vectors were
    /// written by minor 0 devices).
    pub format_minor: u64,
    pub max_rev_seen: u64,
    pub ack_rev: u64,
    pub last_seen_h: Option<String>,
    pub seen_drop_epoch: Option<u64>,
    /// §10.4, fixed at create or join (`None` = not yet linked to a file).
    pub enc_expected: Option<Option<EncHeader>>,
    pub last_at: i64,
    pub last_own_write_h: Option<String>,
    pub gen: u64,
    pub gen_outside: u64,
    pub journal: bool,
    /// Records folded since the last confirmed write, per entity ([`count_bucket`]); a confirmed
    /// write moves them to [`Engine::sent`]. Status only, not persisted.
    pub unsent: BTreeMap<String, usize>,
    /// What the last confirmed write carried of this device's own changes, per entity.
    pub sent: BTreeMap<String, usize>,
    pub sync_id: Option<String>,
    pub aliases: BTreeSet<String>,
    pub restart_of: Option<String>,
    pub status: &'static str,
    pub copies: Vec<(String, String)>,
    /// What this session knows of the siblings beside the file (§9.2 lifecycle). Not stored.
    pub siblings: super::siblings::Memo,
    /// The sibling memo runs on a monotonic clock (Studio) instead of the cycle's `at` (tests and
    /// the simulator, which drive the time themselves): [`Engine::sibling_now`].
    pub monotonic_siblings: bool,
}

impl Engine {
    pub fn new(cfg: &DeviceConfig, cat: Catalogue, params: &Value) -> Self {
        let mut p = GcParams { history_window: cat.history_window, ..GcParams::default() };
        if let Some(x) = params["tombstoneCap"].as_u64() {
            p.tombstone_cap = x as usize;
        }
        if let Some(x) = params["tombstoneCapBytes"].as_u64() {
            p.tombstone_cap_bytes = x as usize;
        }
        if let Some(x) = params["tombstoneMinAgeMs"].as_i64() {
            p.tombstone_min_age_ms = x;
        }
        if let Some(x) = params["activeMs"].as_i64() {
            p.active_ms = x;
        }
        if let Some(x) = params["historyWindow"].as_u64() {
            p.history_window = x as usize;
        }
        Self {
            name: cfg.name.clone(),
            device_id: cfg.device_id.clone(),
            app: cfg.app.clone(),
            platform: cfg.platform.clone(),
            app_version: cfg.app_version.clone(),
            skew: cfg.skew_ms,
            instance: cfg.instance.clone(),
            passphrase: cfg.passphrase.clone(),
            salt: cfg.salt.clone(),
            iter: cfg.iter,
            no_protect: cfg.no_protect,
            cat,
            params: p,
            unknown_raw_limit: params["unknownRawLimit"].as_u64().unwrap_or(MAX_UNKNOWN_RAW),
            part_raw: params["partRaw"].as_u64().map_or(PART_TARGET, |x| x as usize),
            clock: Clock::new(cfg.device_id.clone(), 0, 0),
            mirror: State::new(),
            held: BTreeSet::new(),
            held_deletes: BTreeSet::new(),
            mass_delete_limit: params["massDeleteLimit"].as_u64().map_or(MASS_DELETE_LIMIT, |x| x as usize),
            recent_deletes: Vec::new(),
            not_synced: BTreeSet::new(),
            pending: BTreeSet::new(),
            quiet_changed: BTreeSet::new(),
            format_minor: params["formatMinor"].as_u64().unwrap_or(super::file::FORMAT_MINOR),
            max_rev_seen: 0,
            ack_rev: 0,
            last_seen_h: None,
            seen_drop_epoch: None,
            enc_expected: None,
            last_at: 0,
            last_own_write_h: None,
            gen: 0,
            gen_outside: 0,
            journal: false,
            unsent: BTreeMap::new(),
            sent: BTreeMap::new(),
            sync_id: None,
            aliases: BTreeSet::new(),
            restart_of: None,
            status: "unlinked",
            copies: Vec::new(),
            siblings: Default::default(),
            monotonic_siblings: false,
        }
    }

    pub fn wall(&self, at: i64) -> i64 {
        at + self.skew
    }

    /// §9.3 capture: the stamp is taken now (causal against the mirror record) and stored per
    /// changed column; a later change of a column replaces its stamp.
    pub fn capture(&mut self, local: &mut dyn Local, k: &Key, names: &[String], wall: i64) -> Result<(), SyncError> {
        let max_h = get(&self.mirror, &k.0, &k.1).map(|r| r.max_h().to_string());
        let h = self.clock.stamp(max_h.as_deref(), wall)?;
        let mut entry = local.dirty_of(k);
        for n in names {
            entry.insert(n.clone(), h.clone());
        }
        local.set_dirty(k, &entry);
        Ok(())
    }

    /// A local edit of a row (simulated user edits and the own `device` record).
    pub fn put(&mut self, local: &mut dyn Local, entity: &str, id: &str, fields: &Row, at: Option<i64>) {
        let old = local.row(entity, id);
        let changed: Vec<String> =
            fields.iter().filter(|(n, v)| old.as_ref().and_then(|o| o.get(*n)).is_none_or(|x| !same(x, v))).map(|(n, _)| n.clone()).collect();
        let mut row = old.unwrap_or_default();
        for (n, v) in fields {
            row.insert(n.clone(), v.clone());
        }
        local.put_row(entity, id, Some(row));
        if !changed.is_empty() {
            let wall = self.wall(at.unwrap_or(self.last_at));
            self.capture_or_keep_local(local, &key(entity, id), &changed, wall);
        }
    }

    pub fn remove(&mut self, local: &mut dyn Local, entity: &str, id: &str, at: Option<i64>) {
        local.put_row(entity, id, None);
        let wall = self.wall(at.unwrap_or(self.last_at));
        self.capture_or_keep_local(local, &key(entity, id), &["$del".to_string()], wall);
    }

    /// A capture that cannot be stamped (the record carries the last stamp before 2100, which has
    /// no successor, §4.1) stays a local change, shown as not synced, instead of failing the cycle.
    pub fn capture_or_keep_local(&mut self, local: &mut dyn Local, k: &Key, names: &[String], wall: i64) {
        if let Err(e) = self.capture(local, k, names, wall) {
            log::warn!(target: "sync", "change of {}:{} not stamped: {e}", k.0, k.1);
            self.not_synced.insert(k.clone());
        }
    }

    fn device_fields(&self, last_sync_at: i64) -> Row {
        json!({
            "name": self.name, "platform": self.platform, "app": self.app,
            "appVersion": self.app_version, "formatVersion": {"major": 1, "minor": self.format_minor},
            "instance": self.instance, "ackRev": 0, "lastSyncAt": last_sync_at,
        })
        .as_object()
        .cloned()
        .unwrap_or_default()
    }

    /// Links this device to a sync set: its own `device` record becomes a local change.
    pub fn link(&mut self, local: &mut dyn Local, sync_id: &str, at: i64) {
        self.sync_id = Some(sync_id.into());
        self.last_at = at;
        let fields = self.device_fields(self.wall(at));
        let id = format!("device:{}", self.device_id);
        self.put(local, "device", &id, &fields, None);
    }

    /// Renames this device (its own record, captured as a local change).
    pub fn rename(&mut self, local: &mut dyn Local, name: &str, at: i64) {
        self.name = name.to_string();
        let id = format!("device:{}", self.device_id);
        let mut f = Row::new();
        f.insert("name".into(), Value::from(name));
        self.put(local, "device", &id, &f, Some(at));
    }

    fn protect_ok(&self, entity: &str, rec: &Record) -> bool {
        self.no_protect || protect_error(entity, rec, &self.cat).is_none()
    }

    /// §9.3 fold: dirty rows into the mirror; only fields changed since the snapshot are written.
    pub fn fold(&mut self, local: &mut dyn Local, wall: i64) -> usize {
        let mut folded = 0;
        for (k, entry) in local.dirty() {
            let (e, id) = (&k.0, &k.1);
            let row = local.row(e, id);
            let rec = get(&self.mirror, e, id).cloned();
            let newest = entry.values().max().cloned().unwrap_or_default();
            // the stamp taken at capture; only if the mirror record moved past it, a fresh one
            // `None`: no stamp after the record's exists (it carries the last one before 2100)
            let stamp_of = |clock: &mut Clock, n: &str| -> Option<String> {
                let c = entry.get(n).cloned().unwrap_or_else(|| newest.clone());
                match &rec {
                    Some(r) if c.as_str() <= r.max_h() => clock.stamp(Some(r.max_h()), wall).ok(),
                    _ => Some(c),
                }
            };
            let Some(row) = row else {
                if let Some(r) = rec.as_ref().filter(|r| !r.del.v) {
                    let Some(h) = stamp_of(&mut self.clock, "$del") else {
                        self.not_synced.insert(k.clone());
                        continue;
                    };
                    let mut tomb = Record { id: id.clone(), del: Del { v: true, h }, dh: None, f: BTreeMap::new(), ak: Some(vec![self.device_id.clone()]), bt: None };
                    if let Some(spec) = self.cat.entities.get(e) {
                        let texts: Vec<&str> = spec.text_fields().collect();
                        if !texts.is_empty() {
                            tomb.bt = Some(
                                texts.iter().filter_map(|n| r.f.get(*n).map(|fs| (n.to_string(), SeenText { o: fs.origin().into(), pb: fs.pb.clone() }))).collect(),
                            );
                        }
                    }
                    let next = merge_record(r, &tomb);
                    put(&mut self.mirror, e, next);
                    folded += 1;
                    *self.unsent.entry(count_bucket(&self.cat, e).to_string()).or_default() += 1;
                }
                local.set_snap(e, id, None);
                local.undirty(&k);
                self.pending.remove(&k);
                continue;
            };
            let base = local.snap(e, id);
            let names: Vec<String> =
                row.iter().filter(|(n, v)| base.as_ref().and_then(|b| b.get(*n)).is_none_or(|x| !same(x, v))).map(|(n, _)| n.clone()).collect();
            if names.is_empty() {
                local.undirty(&k);
                continue;
            }
            let spec = self.cat.entities.get(e).cloned();
            let field = |n: &str| spec.as_ref().and_then(|s| s.fields.get(n));
            let Some(stamps) = names.iter().map(|n| Some((n.clone(), stamp_of(&mut self.clock, n)?))).collect::<Option<BTreeMap<String, String>>>() else {
                self.not_synced.insert(k.clone());
                continue;
            };
            let dead = rec.as_ref().is_none_or(|r| r.del.v);
            let revivable = |n: &str| dead || !field(n).is_some_and(|f| f.no_revive);
            let revive = dead || names.iter().any(|n| revivable(n));
            let del_h = names.iter().filter(|n| revivable(n)).map(|n| stamps[n].clone()).max().unwrap_or_default();
            let mut delta = Record {
                id: id.clone(),
                del: if revive { Del { v: false, h: del_h } } else { rec.as_ref().map(|r| r.del.clone()).expect("record") },
                dh: None,
                f: BTreeMap::new(),
                ak: None,
                bt: None,
            };
            for n in &names {
                let kind = field(n).map_or(Kind::Lww, |f| f.kind);
                let mut fs = FieldState::plain(row[n].clone(), stamps[n].clone());
                if let (Kind::LwwText, Some(cur)) = (kind, rec.as_ref().and_then(|r| r.f.get(n))) {
                    fs.pb = if author(cur.origin()) == self.device_id { cur.pb.clone() } else { Some(cur.origin().to_string()) };
                }
                fs.m = match kind {
                    Kind::Max => Some(super::record::Counter::Max),
                    Kind::Min => Some(super::record::Counter::Min),
                    _ => None,
                };
                delta.f.insert(n.clone(), fs);
            }
            let next = match &rec {
                Some(r) => merge_record(r, &delta),
                None => normalize(&delta),
            };
            if !self.protect_ok(e, &next) {
                self.not_synced.insert(k.clone()); // §11.3: never enters the mirror
                continue;
            }
            self.not_synced.remove(&k);
            self.pending.remove(&k);
            put(&mut self.mirror, e, next);
            local.set_snap(e, id, Some(row));
            local.undirty(&k);
            folded += 1;
            *self.unsent.entry(count_bucket(&self.cat, e).to_string()).or_default() += 1;
        }
        folded
    }

    fn history_window(&mut self, local: &mut dyn Local) {
        for id in gc::history_window(&mut self.mirror, self.params.history_window) {
            local.evict("history", &id);
            self.pending.remove(&key("history", &id));
        }
    }

    /// §9.5 identity checks (cycle step 3, before any fold): a clone or a restored database takes a
    /// new deviceId; captured stamps move to it with their time unchanged.
    fn identity_check(&mut self, local: &mut dyn Local, file: Option<&Decoded>) -> Option<&'static str> {
        let own_id = format!("device:{}", self.device_id);
        let own = get(&self.mirror, "device", &own_id);
        let in_file = file.and_then(|f| get(&f.state, "device", &own_id));
        let instance_of = |r: &Record| r.f.get("instance").map(|f| f.v.clone());
        let clone = own.is_some_and(|r| !r.del.v && instance_of(r).is_some_and(|i| i != json!(self.instance)))
            || in_file.is_some_and(|r| {
                !r.del.v && instance_of(r) != Some(json!(self.instance)) && r.max_h() > self.last_own_write_h.as_deref().unwrap_or("")
            });
        let restored = self.gen != self.gen_outside;
        if !clone && !restored {
            return None;
        }
        let old = self.device_id.clone();
        self.device_id = sha256hex(format!("{old}|{}|{}", self.instance, self.gen_outside).as_bytes())[..16].to_string();
        self.clock.dev = self.device_id.clone();
        for (k, entry) in local.dirty() {
            // a stamp that is no stamp (a damaged row) is taken anew rather than cut apart
            let mut moved = DirtyEntry::new();
            for (f, h) in entry {
                let h = match h.get(..19).filter(|_| hlc::is_stamp(&h)) {
                    Some(head) => format!("{head}{}", self.device_id),
                    None => match self.clock.now(self.wall(self.last_at)) {
                        Ok(fresh) => fresh,
                        Err(_) => {
                            log::warn!(target: "sync", "a captured change of {}:{} without a valid stamp was dropped", k.0, k.1);
                            continue;
                        }
                    },
                };
                moved.insert(f, h);
            }
            if moved.is_empty() {
                local.undirty(&k);
            } else {
                local.set_dirty(&k, &moved);
            }
        }
        self.gen = self.gen_outside;
        self.last_own_write_h = None;
        let fields = self.device_fields(self.wall(self.last_at));
        let id = format!("device:{}", self.device_id);
        self.put(local, "device", &id, &fields, None);
        Some(if clone { "clone" } else { "restored" })
    }

    pub fn writable_state(&self) -> State {
        let mut s = self.mirror.clone();
        for (e, id) in &self.held {
            if let Some(m) = s.get_mut(e) {
                m.remove(id);
            }
        }
        s
    }

    /// Decodes a file with this device's passphrase (no key needed for plaintext files).
    pub fn decode(&self, bytes: &[u8]) -> Result<Decoded, SyncError> {
        #[cfg(test)]
        CODED.with(|c| c.set(c.get() + 1));
        let header = read_header(bytes)?;
        // Studio's soft limit, before any chunk is inflated
        if header.total_raw() > CLIENT_MAX_RAW {
            return Err(SyncError::new("E_TOO_LARGE", format!("{} raw bytes", header.total_raw())));
        }
        match (&self.passphrase, header.enc) {
            (Some(p), Some(enc)) => decode_file(bytes, KeySource::Keys(&keys_for(p, &enc.salt, enc.iter)?)),
            (Some(p), None) => decode_file(bytes, KeySource::Passphrase(p)),
            (None, _) => decode_file(bytes, KeySource::None),
        }
    }

    /// Decodes the main file and the siblings ahead of the cycle (the slow part of a read: inflate,
    /// decrypt, parse), so the cycle's database transaction does not wait for it. Errors are left
    /// to the cycle.
    pub fn predecode(&self, inputs: &Inputs) {
        let head = inputs.main.as_deref().and_then(|b| read_header(b).ok());
        if let (Some(bytes), Some(h)) = (&inputs.main, &head) {
            if self.enc_expected.as_ref().is_none_or(|exp| check_enc_expected(h, exp.as_ref()).is_ok()) {
                let decoded = self.decode(bytes).ok();
                // the file's side of the write decision (a walk of the whole state), done here too
                *inputs.decoded_hashes.borrow_mut() = decoded.as_ref().map(|d| {
                    let none = BTreeSet::new();
                    (super::merge::decision_hash(&d.state, &none, true), super::merge::decision_hash(&d.state, &none, false))
                });
                *inputs.decoded.borrow_mut() = decoded;
            }
        }
        // the expectation the cycle will hold: a first cycle takes the main file's
        let exp = self.enc_expected.clone().or_else(|| head.map(|h| h.enc_expected()));
        *inputs.siblings_decoded.borrow_mut() = inputs.siblings.iter().map(|(_, b)| Some(self.open_sibling(b, exp.as_ref()))).collect();
    }

    /// A sibling decoded, its encryption compared on the header first (§9.2, §10.4): no key is
    /// derived for a copy with other encryption (another passphrase, or anyone's salt and
    /// iterations).
    fn open_sibling(&self, bytes: &[u8], exp: Option<&Option<EncHeader>>) -> Result<Decoded, &'static str> {
        let h = read_header(bytes).map_err(|e| e.code)?;
        if exp.is_some_and(|x| check_enc_expected(&h, x.as_ref()).is_err()) {
            return Err("E_DOWNGRADE");
        }
        self.decode(bytes).map_err(|e| e.code)
    }

    /// The sibling memo's time for a cycle at `at` ([`Engine::monotonic_siblings`]).
    pub fn sibling_now(&self, at: i64) -> i64 {
        if self.monotonic_siblings {
            super::siblings::mono_ms()
        } else {
            at
        }
    }

    /// The sibling memo with the set's current context: refused copies are judged again once the
    /// ids, the encryption or the passphrase changed. `at` is the memo's time ([`Engine::sibling_now`]).
    pub fn sibling_memo(&mut self, at: i64) -> &mut super::siblings::Memo {
        let key = self.passphrase.as_deref().map(|p| sha256hex(p.as_bytes())[..16].to_string());
        let context = format!("{:?} {:?} {:?} {key:?}", self.sync_id, self.aliases, self.enc_expected);
        self.siblings.set_context(context, at);
        &mut self.siblings
    }

    fn fail<T>(&mut self, mut report: Report, code: &'static str) -> (Report, Option<T>) {
        report.error = Some(code);
        self.status = error_class(code).unwrap_or("waiting");
        (report, None)
    }

    /// One sync cycle (§9.1) up to the write: returns the bytes to write when the file lacks
    /// something. Nothing is folded, merged or written after a failed read.
    pub fn cycle(&mut self, local: &mut dyn Local, inputs: &Inputs, at: i64, opts: &CycleOpts) -> (Report, Option<WriteJob>) {
        let (report, plan) = self.cycle_plan(local, inputs, at, opts);
        match plan {
            Some(plan) => self.encode_plan(report, plan),
            None => (report, None),
        }
    }

    /// [`Engine::cycle`] up to the decision what to write: everything that needs `local` (the
    /// database). [`Engine::encode_plan`] turns the plan into bytes without it, so the caller can
    /// let the database go first.
    pub fn cycle_plan(&mut self, local: &mut dyn Local, inputs: &Inputs, at: i64, opts: &CycleOpts) -> (Report, Option<WritePlan>) {
        let wall = self.wall(at);
        self.last_at = at;
        let mut report = Report { journal: self.journal, ..Default::default() };
        // step 2: read and check
        let mut file: Option<Decoded> = None;
        let mut file_hashes: Option<(String, String)> = None;
        match &inputs.main {
            None => {
                if !opts.create {
                    return self.fail(report, "E_MISSING");
                }
            }
            Some(bytes) => {
                let hd = match read_header(bytes) {
                    Ok(h) => h,
                    Err(e) => return self.fail(report, e.code),
                };
                // the encryption expectation is checked on the header, before any key is derived
                if let Some(exp) = &self.enc_expected {
                    if check_enc_expected(&hd, exp.as_ref()).is_err() {
                        return self.fail(report, "E_DOWNGRADE");
                    }
                }
                let pre = inputs.decoded.borrow_mut().take();
                file_hashes = if pre.is_some() { inputs.decoded_hashes.borrow_mut().take() } else { None };
                let mut dec = match pre.map_or_else(|| self.decode(bytes), Ok) {
                    Ok(d) => d,
                    Err(e) => return self.fail(report, e.code),
                };
                let aliases: Vec<String> = self.aliases.iter().cloned().collect();
                let known = self.sync_id.as_deref().is_none_or(|s| dec.header.accepts(s, &aliases));
                if !known && !opts.accept_other {
                    return self.fail(report, "E_OTHER_SET");
                }
                // §6.4: too much data of unknown entities: merge the known ones, never write
                if dec.header.unknown_raw(&self.cat) > self.unknown_raw_limit {
                    report.read_only = true;
                    report.warnings.push("E_TOO_LARGE unknown entities".into());
                    dec.state.retain(|e, _| self.cat.entities.contains_key(e));
                }
                file = Some(dec);
            }
        }
        self.journal = false; // an interrupted own write is simply unconfirmed
        // step 3: own device removed (§13), clone or restore (§9.5)
        let own_id = format!("device:{}", self.device_id);
        let own_in_file = file.as_ref().and_then(|f| get(&f.state, "device", &own_id));
        if self.status == "removed"
            || own_in_file.is_some_and(|r| r.del.v && r.del.h.as_str() > self.last_own_write_h.as_deref().unwrap_or(""))
        {
            let r = self.fail(report, "E_REMOVED");
            self.status = "removed";
            return r;
        }
        report.identity = self.identity_check(local, file.as_ref());
        // step 4: fold local changes, history window
        report.folded = self.fold(local, wall);
        self.history_window(local);
        if let Some(f) = &file {
            let h = &f.header;
            if self.enc_expected.is_none() {
                self.enc_expected = Some(h.enc_expected());
            }
            // §5.8 returning device: a drop happened since this device last read the file
            if self.seen_drop_epoch.is_some_and(|s| h.drop_epoch > s) {
                for (e, m) in &self.mirror {
                    if self.cat.entities.get(e).is_some_and(|s| s.ephemeral) || e == "device" || e == "pref" {
                        continue;
                    }
                    for r in m.values() {
                        if !r.del.v && get(&f.state, e, &r.id).is_none() && self.last_seen_h.as_deref().is_some_and(|l| r.max_h() <= l) {
                            self.held.insert(key(e, &r.id));
                        }
                    }
                }
                report.prompt = self.held.len();
            }
            self.seen_drop_epoch = Some(self.seen_drop_epoch.unwrap_or(0).max(h.drop_epoch));
            for set in std::iter::once(&h.sync_id).chain(h.aliases.iter()) {
                if Some(set) != self.sync_id.as_ref() {
                    self.aliases.insert(set.clone());
                }
            }
            if self.sync_id.as_ref().is_none_or(|s| h.sync_id < *s) {
                if let Some(old) = self.sync_id.take() {
                    self.aliases.insert(old);
                }
                self.sync_id = Some(h.sync_id.clone());
            }
            if let Some(s) = &self.sync_id {
                self.aliases.remove(s);
            }
        } else {
            let enc = match &self.passphrase {
                None => None,
                Some(p) => {
                    let salt = self.salt.clone().unwrap_or_default();
                    match keys_for(p, &salt, self.iter) {
                        Ok(k) => Some(EncHeader { iter: self.iter, key_check: k.key_check.clone(), salt }),
                        Err(e) => return self.fail(report, e.code),
                    }
                }
            };
            self.enc_expected = Some(enc);
            self.seen_drop_epoch = Some(0);
        }
        // step 6: siblings (desktops)
        // the main file is merged first (index 0), the siblings after it; no copy of the file
        let mut sources: Vec<Decoded> = Vec::new();
        let mut merged_siblings: Vec<String> = Vec::new();
        if opts.lists_siblings && file.is_some() {
            let mut opened = std::mem::take(&mut *inputs.siblings_decoded.borrow_mut());
            let aliases: Vec<String> = self.aliases.iter().cloned().collect();
            for (i, (name, b)) in inputs.siblings.iter().enumerate() {
                let s = opened.get_mut(i).and_then(Option::take).unwrap_or_else(|| self.open_sibling(b, self.enc_expected.as_ref()));
                // invalid siblings and those of other sets are left alone
                let verdict = match s {
                    Err(code) => Some(code),
                    // again: an early decode may have had no expectation yet
                    Ok(s) if self.enc_expected.as_ref().is_some_and(|x| *x != s.header.enc) => Some("E_DOWNGRADE"),
                    Ok(s) if self.sync_id.as_deref().is_some_and(|id| s.header.accepts(id, &aliases)) => {
                        sources.push(s);
                        merged_siblings.push(name.clone());
                        None
                    }
                    Ok(_) => Some("E_OTHER_SET"),
                };
                if verdict == Some("E_DOWNGRADE") {
                    report.warnings.push(format!("E_DOWNGRADE {name}")); // never merged, never renamed
                }
                report.siblings.push((name.clone(), verdict));
            }
        }
        // step 7: merge
        let held_before = self.held_deletes.len();
        let before = self.mirror.clone();
        let mut refused: BTreeSet<Key> = BTreeSet::new();
        for (i, src) in file.iter().chain(sources.iter()).enumerate() {
            let mut max_h: Option<String> = None;
            for (e, m) in &src.state {
                for r in m.values() {
                    if !self.protect_ok(e, r) {
                        if i == 0 {
                            refused.insert(key(e, &r.id)); // §11.3: dropped before the merge
                        }
                        report.refused += 1;
                        continue;
                    }
                    if max_h.as_deref().is_none_or(|m| r.max_h() > m) {
                        max_h = Some(r.max_h().to_string());
                    }
                    let copies = merge_with_conflicts(&mut self.mirror, e, r, &self.cat);
                    report.copies.extend(copies);
                }
            }
            if let Some(m) = &max_h {
                if self.clock.recv(m, wall).is_err() {
                    continue;
                }
                // lastSeenH is clamped like the clock, so a skewed stamp cannot mark later records as seen
                let lim = hlc::fmt((wall + SKEW_LIMIT_MS).min(HLC_MAX_MS), 0xffff, "ffffffffffffffff").expect("in range");
                if i == 0 {
                    let seen = if *m < lim { m.clone() } else { lim };
                    if self.last_seen_h.as_ref().is_none_or(|l| seen > *l) {
                        self.last_seen_h = Some(seen);
                    }
                }
            }
        }
        report.received = changed_by_entity(&self.cat, &before, &self.mirror);
        // step 8: history window, drops, acknowledgements, revive repair, projection
        self.history_window(local);
        if let Some(f) = &file {
            if let Some(acks) = &f.header.drop_acks {
                gc::adopt_drops(&mut self.mirror, &f.state, acks, f.header.written_at, &self.params);
            }
        }
        revive_repair(&mut self.mirror, &before);
        self.hold_mass_deletes(&before, &mut report, wall);
        gc::ack_tombstones(&mut self.mirror, &self.device_id, &self.held_deletes);
        report.applied = self.apply_projection(local, &before);
        if opts.snapshot_above.is_some_and(|max| report.applied > max || self.held_deletes.len() > held_before) {
            // the caller rolls back and comes again after a snapshot: the decoded file is kept
            report.needs_snapshot = true;
            *inputs.decoded_hashes.borrow_mut() = file_hashes;
            *inputs.decoded.borrow_mut() = file;
            return (report, None);
        }
        if let Some(f) = &file {
            self.max_rev_seen = self.max_rev_seen.max(f.header.rev);
            self.ack_rev = f.header.rev;
        }
        self.copies.extend(report.copies.iter().cloned());
        report.not_synced = self.not_synced.len();
        // step 9: decide
        let with_acks = gc::acks_due(&self.mirror, &self.params);
        let needs = match &file {
            None => true,
            Some(f) => {
                // without held records the mirror is what would be written: no copy of it
                let mine = if self.held.is_empty() {
                    super::merge::decision_hash(&self.mirror, &refused, with_acks)
                } else {
                    super::merge::decision_hash(&self.writable_state(), &refused, with_acks)
                };
                let theirs = match (&file_hashes, refused.is_empty()) {
                    (Some((with, without)), true) => if with_acks { with.clone() } else { without.clone() },
                    _ => super::merge::decision_hash(&f.state, &refused, with_acks),
                };
                mine != theirs || !merged_siblings.is_empty()
            }
        };
        if report.read_only {
            return (report, None);
        }
        if !needs {
            // every captured change is in the file (folded ones are in the mirror, which equals it)
            for (k, _) in local.dirty() {
                if !self.not_synced.contains(&k) {
                    local.undirty(&k);
                }
            }
            self.status = "synced";
            return (report, None);
        }
        // step 10: write
        let own = json!({"ackRev": self.ack_rev, "lastSyncAt": wall}).as_object().cloned().unwrap_or_default();
        let id = format!("device:{}", self.device_id);
        self.put(local, "device", &id, &own, Some(at));
        self.fold(local, wall);
        let rev = file.as_ref().map_or(0, |f| f.header.rev).max(self.max_rev_seen) + 1;
        let mut drop_epoch = file.as_ref().map_or(0, |f| f.header.drop_epoch);
        let mut drop_acks = file.as_ref().and_then(|f| f.header.drop_acks.clone());
        let (dropped, active) = gc::hard_cap(&mut self.mirror, file.as_ref().map(|f| &f.state), &self.device_id, wall, &self.params);
        if dropped > 0 {
            drop_epoch += 1;
            drop_acks = Some(active);
        }
        self.seen_drop_epoch = Some(self.seen_drop_epoch.unwrap_or(0).max(drop_epoch));
        let base = inputs.main.as_ref().map(|b| Base {
            len: b.len() as u64,
            modified: inputs.main_stat.as_ref().and_then(|s| s.modified),
            sha: sha256hex(b),
        });
        let restart_of = if file.is_none() { self.restart_of.clone() } else { file.as_ref().and_then(|f| f.header.restart_of.clone()) };
        // the write is decided (and stored with the engine): an encoding failure after this is
        // reported like one before it (`unplanned`)
        let max_rev_before = self.max_rev_seen;
        self.journal = true;
        self.max_rev_seen = rev;
        (report, Some(WritePlan { rev, drop_epoch, drop_acks, restart_of, wall, siblings: merged_siblings, base, max_rev_before }))
    }

    /// Step 10 without the database: encodes the state a [`Engine::cycle_plan`] decided to write
    /// (compression, encryption). The mirror must not have changed since (the caller holds the
    /// engine throughout).
    pub fn encode_plan(&mut self, mut report: Report, plan: WritePlan) -> (Report, Option<WriteJob>) {
        let enc_keys = match self.enc_expected.clone().flatten() {
            None => None,
            Some(e) => match self.passphrase.as_deref().map(|p| keys_for(p, &e.salt, e.iter)) {
                Some(Ok(k)) => Some((k, e)),
                Some(Err(err)) => return self.unplanned(report, &plan, err.code),
                None => return self.unplanned(report, &plan, "E_NEED_KEY"),
            },
        };
        let opts = EncodeOpts {
            sync_id: self.sync_id.clone().unwrap_or_default(),
            aliases: self.aliases.iter().cloned().collect(),
            rev: plan.rev,
            drop_epoch: plan.drop_epoch,
            drop_acks: plan.drop_acks.clone(),
            restart_of: plan.restart_of.clone(),
            written_by: self.device_id.clone(),
            written_at: plan.wall,
            enc: enc_keys.as_ref().map(|(k, e)| EncodeEnc { keys: k, salt: e.salt.clone(), iter: e.iter }),
            part_raw: self.part_raw,
        };
        let state = self.writable_state();
        #[cfg(test)]
        CODED.with(|c| c.set(c.get() + 1));
        let bytes = match encode_file(&state, &opts) {
            Ok(b) => b,
            Err(e) => return self.unplanned(report, &plan, e.code),
        };
        drop(state);
        // never write what Studio itself would refuse to read
        if read_header(&bytes).is_ok_and(|h| h.total_raw() > CLIENT_MAX_RAW) {
            return self.unplanned(report, &plan, "E_TOO_LARGE");
        }
        report.wrote = true;
        report.rev = plan.rev;
        (report, Some(WriteJob { bytes, rev: plan.rev, siblings: plan.siblings, base: plan.base }))
    }

    /// A planned write that could not be encoded: nothing is written (as a failure before the
    /// decision), the journal is closed again.
    fn unplanned(&mut self, report: Report, plan: &WritePlan, code: &'static str) -> (Report, Option<WriteJob>) {
        self.journal = false;
        self.max_rev_seen = plan.max_rev_before;
        self.fail(report, code)
    }

    /// §9.1 step 10.7 and 11: checks the read-back of an own write. Only a confirmed write clears
    /// dirty rows; the caller then retires the merged siblings.
    pub fn confirm(&mut self, local: &mut dyn Local, job: &WriteJob, back: Option<&[u8]>) -> bool {
        let decodes = back.is_some_and(|b| self.decode(b).is_ok());
        self.confirm_checked(local, job, back, decodes)
    }

    /// [`Engine::confirm`] with the read-back already decoded by the caller (`decodes`: it decodes
    /// with this device's keys), so the slow part runs outside the database lock.
    pub fn confirm_checked(&mut self, local: &mut dyn Local, job: &WriteJob, back: Option<&[u8]>, decodes: bool) -> bool {
        let confirmed = back
            .and_then(|b| read_header(b).ok())
            .is_some_and(|h| h.rev == job.rev && h.written_by == self.device_id)
            && decodes;
        self.journal = false;
        if confirmed {
            self.sent = std::mem::take(&mut self.unsent);
            for (k, _) in local.dirty() {
                if !self.not_synced.contains(&k) {
                    local.undirty(&k);
                }
            }
            self.last_own_write_h = get(&self.mirror, "device", &format!("device:{}", self.device_id)).map(|r| r.max_h().to_string());
            self.gen += 1;
            self.gen_outside = self.gen;
            self.status = "synced";
        }
        confirmed
    }

    /// §7.2: projects the records the merge changed (and the pending ones); incomplete or
    /// quarantined ones leave the row alone.
    fn apply_projection(&mut self, local: &mut dyn Local, before: &State) -> usize {
        let mut set: Vec<(Key, Option<Row>)> = Vec::new();
        for (e, m) in &self.mirror {
            if !self.cat.entities.contains_key(e) {
                continue;
            }
            for r in m.values() {
                let k = key(e, &r.id);
                if self.held.contains(&k) || self.held_deletes.contains(&k) || (get(before, e, &r.id) == Some(r) && !self.pending.contains(&k)) {
                    continue;
                }
                if r.del.v {
                    set.push((k, None));
                } else if let Some(Projection::Fields(fields)) = project(e, r, &self.cat) {
                    set.push((k, Some(fields)));
                }
            }
        }
        // live rows first, then deletes; a child placed before its parent is retried
        set.sort_by_key(|(_, row)| row.is_none());
        let mut applied = 0;
        for pass in 0..3 {
            let mut again = Vec::new();
            for (k, row) in set {
                // preferences and reading places change no table: their own event, not a refresh
                // of every view (`quiet`)
                let quiet = QUIET.contains(&k.0.as_str());
                match local.project(&k.0, &k.1, row.as_ref()) {
                    Projected::Done(back) => {
                        local.set_snap(&k.0, &k.1, Some(back));
                        self.pending.remove(&k);
                        if quiet {
                            self.quiet_changed.insert(k.0.clone());
                        } else {
                            applied += 1;
                        }
                    }
                    Projected::Removed => {
                        local.set_snap(&k.0, &k.1, None);
                        self.pending.remove(&k);
                        if quiet {
                            self.quiet_changed.insert(k.0.clone());
                        } else {
                            applied += 1;
                        }
                    }
                    Projected::Skipped => {}
                    Projected::Pending => {
                        self.pending.insert(k.clone());
                        if pass < 2 {
                            again.push((k, row));
                        }
                    }
                }
            }
            if again.is_empty() {
                break;
            }
            set = again;
        }
        applied
    }

    /// The mass-delete guard's limit for a mirror with `live` guarded records: a tenth of them,
    /// at least [`MASS_DELETE_FLOOR`], at most [`Engine::mass_delete_limit`].
    pub fn mass_delete_threshold(&self, live: usize) -> usize {
        (live / 10).max(MASS_DELETE_FLOOR).min(self.mass_delete_limit)
    }

    /// Whether the mass-delete guard watches an entity (the device registry, preferences and
    /// ephemeral entities are not).
    fn guarded(&self, e: &str) -> bool {
        e != "device" && e != "pref" && self.cat.entities.get(e).is_some_and(|s| !s.ephemeral)
    }

    /// The mass-delete guard: records the merge turned from live into tombstones by other devices'
    /// deletes. Over the limit ([`Engine::mass_delete_threshold`] of the records live before the
    /// merge), alone or with the other devices' deletes applied here in the last 24 hours, they are
    /// held (the rows stay) until the user answers. Held records that are live again (revived
    /// anywhere) leave the set.
    fn hold_mass_deletes(&mut self, before: &State, report: &mut Report, wall: i64) {
        let mirror = &self.mirror;
        self.held_deletes.retain(|(e, id)| get(mirror, e, id).is_some_and(|r| r.del.v));
        let mut gone: Vec<Key> = Vec::new();
        let mut live = 0usize;
        for (e, m) in before {
            if !self.guarded(e) {
                continue;
            }
            live += m.values().filter(|r| !r.del.v).count();
        }
        for (e, m) in &self.mirror {
            if !self.guarded(e) {
                continue;
            }
            for r in m.values() {
                let was_live = get(before, e, &r.id).is_some_and(|b| !b.del.v);
                if r.del.v && was_live && author(&r.del.h) != self.device_id {
                    gone.push(key(e, &r.id));
                }
            }
        }
        self.recent_deletes.retain(|(t, _)| *t > wall - MASS_DELETE_WINDOW_MS && *t <= wall + SKEW_LIMIT_MS);
        if gone.is_empty() {
            return;
        }
        let limit = self.mass_delete_threshold(live);
        let recent: usize = self.recent_deletes.iter().map(|(_, n)| n).sum();
        if gone.len() > limit || recent + gone.len() > limit {
            report.warnings.push(format!("E_MASS_DELETE {}", gone.len()));
            self.held_deletes.extend(gone);
        } else {
            self.recent_deletes.push((wall, gone.len()));
        }
    }

    /// The user's answer to held mass deletes: `apply` removes the rows here too; otherwise the
    /// entries are kept and restored everywhere (each becomes a local change of all its fields, so
    /// the next write revives it over the tombstone).
    pub fn resolve_deletes(&mut self, local: &mut dyn Local, apply: bool, at: i64) {
        let wall = self.wall(at);
        // the user answered: the deletes seen so far do not count against the next ones
        self.recent_deletes.clear();
        for k in std::mem::take(&mut self.held_deletes) {
            if apply {
                local.project(&k.0, &k.1, None);
                local.set_snap(&k.0, &k.1, None);
            } else if let Some(row) = local.row(&k.0, &k.1) {
                local.set_snap(&k.0, &k.1, None);
                let names: Vec<String> = row.keys().cloned().collect();
                self.capture_or_keep_local(local, &k, &names, wall);
            }
        }
    }

    /// Restores an older version of the file (`old`, a local copy of it): every record live there
    /// but deleted or changed now gets the old values back as a local change of all its fields
    /// (the same path as keeping held deletes), so the next write revives it everywhere. Records
    /// that are new since stay; nothing is deleted. Returns the number of records restored.
    pub fn restore_from(&mut self, local: &mut dyn Local, old: &State, at: i64) -> usize {
        let wall = self.wall(at);
        let mut set: Vec<(Key, Row)> = Vec::new();
        for (e, m) in old {
            if !self.guarded(e) || QUIET.contains(&e.as_str()) {
                continue;
            }
            for r in m.values().filter(|r| !r.del.v) {
                let Some(Projection::Fields(fields)) = project(e, r, &self.cat) else { continue };
                let now = get(&self.mirror, e, &r.id).filter(|c| !c.del.v).and_then(|c| match project(e, c, &self.cat) {
                    Some(Projection::Fields(f)) => Some(f),
                    _ => None,
                });
                if now.is_some_and(|f| same(&Value::Object(f), &Value::Object(fields.clone()))) {
                    continue;
                }
                set.push((key(e, &r.id), fields));
            }
        }
        let mut restored = 0;
        // a child placed before its parent is tried again
        for pass in 0..3 {
            let mut again = Vec::new();
            for (k, fields) in set {
                match local.project(&k.0, &k.1, Some(&fields)) {
                    Projected::Done(_) => {
                        local.set_snap(&k.0, &k.1, None);
                        self.held_deletes.remove(&k);
                        let names: Vec<String> = local.row(&k.0, &k.1).map_or_else(|| fields.keys().cloned().collect(), |row| row.keys().cloned().collect());
                        self.capture_or_keep_local(local, &k, &names, wall);
                        restored += 1;
                    }
                    Projected::Pending if pass < 2 => again.push((k, fields)),
                    _ => {}
                }
            }
            if again.is_empty() {
                break;
            }
            set = again;
        }
        restored
    }

    /// §5.8 the user's answer to the returning-device prompt.
    pub fn resolve(&mut self, local: &mut dyn Local, choice: &str, at: Option<i64>) {
        if choice == "remove" {
            for (e, id) in self.held.clone() {
                self.remove(local, &e, &id, at);
            }
        }
        self.held.clear();
    }
}
