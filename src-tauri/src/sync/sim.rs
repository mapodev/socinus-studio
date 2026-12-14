//! The sync cycle (§9) over a simulated provider, for the scenario vectors and the convergence
//! properties: the production [`Engine`] with in-memory rows ([`MemLocal`]) and a provider that
//! loses, copies, rolls back and truncates (`SimFile`, a port of `scripts/sync-vectors/sim.mjs`).

use std::collections::{BTreeMap, BTreeSet};
use std::ops::{Deref, DerefMut};

use serde_json::Value;

use super::canon::sha256hex;
use super::catalogue::Catalogue;
use super::crypto::Keys;
use super::engine::{self, DirtyEntry, Engine, Inputs, Local, Projected, CycleOpts};
use super::file::{read_header, EncHeader};
use super::hlc::Clock;
use super::merge::State;
use super::store::{is_retired_name, is_sibling_name, retired_name, retired_to_prune};

pub use super::engine::{Key, Report, Row};

/// Derived keys, cached per passphrase, salt and iterations.
pub fn keys_for(passphrase: &str, salt: &str, iter: u32) -> Keys {
    engine::keys_for(passphrase, salt, iter).expect("valid salt")
}

/// A cloud provider's view of one sync file and its folder: every content the main file ever had,
/// the siblings (conflicted copies), and the misbehaviours of §9.4.
#[derive(Debug, Clone, Default)]
pub struct SimFile {
    pub main_name: String,
    pub versions: Vec<Vec<u8>>,
    pub current: Option<Vec<u8>>,
    /// In insertion order, as a folder listing of the reference.
    pub siblings: Vec<(String, Vec<u8>)>,
    pub conflicts: u32,
    /// A main file the user renamed away (`rename`), restored by `rename_back`.
    pub renamed: Option<(String, Vec<u8>)>,
}

impl SimFile {
    pub fn new(main_name: &str) -> Self {
        Self { main_name: main_name.into(), ..Default::default() }
    }

    /// Reads with a provider mode: `normal`, `stale[:n]`, `partial`, `placeholder`, `missing`.
    pub fn read(&self, mode: &str) -> Option<Vec<u8>> {
        let cur = self.current.as_ref()?;
        if let Some(n) = mode.strip_prefix("stale") {
            let back: usize = n.strip_prefix(':').and_then(|x| x.parse().ok()).unwrap_or(1);
            return Some(self.versions.len().checked_sub(1 + back).map_or(cur, |i| &self.versions[i]).clone());
        }
        match mode {
            "partial" => Some(cur[..cur.len() / 2].to_vec()),
            "placeholder" => Some(Vec::new()),
            "missing" => None,
            _ => Some(cur.clone()),
        }
    }

    /// Writes with a provider mode: `normal`, `lost`, `conflict`, `noTruncate`. Returns whether the
    /// main file now holds the bytes.
    pub fn write(&mut self, mut bytes: Vec<u8>, mode: &str) -> bool {
        match mode {
            "lost" => return false,
            "conflict" => {
                self.conflicts += 1;
                let name = format!("{} (conflicted copy {}).sscloud", self.main_name.trim_end_matches(".sscloud"), self.conflicts);
                self.set_sibling(name, bytes);
                return false;
            }
            "noTruncate" => {
                if let Some(cur) = self.current.as_ref().filter(|c| c.len() > bytes.len()) {
                    bytes.extend_from_slice(&cur[bytes.len()..]);
                }
            }
            _ => {}
        }
        self.current = Some(bytes.clone());
        self.versions.push(bytes);
        true
    }

    pub fn set_sibling(&mut self, name: String, bytes: Vec<u8>) {
        match self.siblings.iter_mut().find(|(n, _)| *n == name) {
            Some(slot) => slot.1 = bytes,
            None => self.siblings.push((name, bytes)),
        }
    }

    /// The user renames the main file in the provider's folder: the device's name finds nothing.
    pub fn rename(&mut self, to: &str) {
        if let Some(cur) = self.current.take() {
            self.renamed = Some((to.to_string(), cur));
        }
    }

    /// The device finds the renamed file again (by its syncId, §9.6) and keeps syncing it.
    pub fn rename_back(&mut self) {
        if let Some((_, cur)) = self.renamed.take() {
            self.current = Some(cur);
        }
    }

    /// Provider steps of the scenario vectors (`forge` bytes are encoded by the caller).
    pub fn act(&mut self, a: &Value, forged: Option<Vec<u8>>) {
        let last = self.versions.len().saturating_sub(1);
        match a["action"].as_str().unwrap_or("") {
            "rollback" => {
                let v = self.versions[a["to"].as_u64().unwrap_or(0) as usize].clone();
                self.write(v, "normal");
            }
            "garbage" => {
                let mut b = self.current.clone().unwrap_or_default();
                b.extend(a["bytes"].as_str().unwrap_or("GARBAGE-TRAILING-BYTES").chars().map(|c| c as u8));
                self.write(b, "normal");
            }
            "truncate" => {
                if let Some(c) = self.current.as_mut() {
                    c.truncate(a["length"].as_u64().unwrap_or(0) as usize);
                }
            }
            "restore" => self.current = self.versions.last().cloned(),
            "delete" => self.current = None,
            "sibling" => {
                let from = a["from"].as_u64().map_or(last, |x| x as usize);
                let v = self.versions[from].clone();
                self.set_sibling(a["name"].as_str().unwrap_or("").to_string(), v);
            }
            "forge" => {
                let bytes = forged.expect("forged bytes");
                match a["name"].as_str() {
                    Some(n) => self.set_sibling(n.to_string(), bytes),
                    None => {
                        self.write(bytes, "normal");
                    }
                }
            }
            other => panic!("unknown provider action {other}"),
        }
    }

    /// §9.2: siblings still waiting to be merged (retired ones no longer count).
    pub fn open_siblings(&self) -> usize {
        self.siblings.iter().filter(|(n, _)| is_sibling_name(&self.main_name, n)).count()
    }

    pub fn retired_files(&self) -> Vec<String> {
        self.siblings.iter().filter(|(n, _)| is_retired_name(&self.main_name, n)).map(|(n, _)| n.clone()).collect()
    }

    /// §9.2: retires a merged sibling; an existing retired name holds the same bytes already. The
    /// two checked renames through a held name have one outcome here: the simulated provider never
    /// fails a rename nor puts other bytes under a name meanwhile.
    pub fn retire(&mut self, name: &str) {
        if let Some(i) = self.siblings.iter().position(|(x, _)| x == name) {
            let (_, b) = self.siblings.remove(i);
            let t = retired_name(&self.main_name, &b);
            if !self.siblings.iter().any(|(x, _)| *x == t) {
                self.siblings.push((t, b));
            }
        }
    }

    /// §9.2 retention: drop retired files older than 30 days or unreadable, then the oldest beyond 16.
    pub fn prune_retired(&mut self, wall: i64) {
        let list: Vec<(String, Option<i64>)> = self
            .siblings
            .iter()
            .filter(|(n, _)| is_retired_name(&self.main_name, n))
            .map(|(n, b)| (n.clone(), read_header(b).ok().map(|h| h.written_at)))
            .collect();
        let gone = retired_to_prune(&list, wall);
        self.siblings.retain(|(n, _)| !gone.contains(n));
    }
}

/// The options of one cycle (`mode` of the scenario steps).
#[derive(Debug, Clone, Default)]
pub struct Mode {
    pub read: String,
    pub write: String,
    pub create: bool,
    pub accept_other: bool,
    pub crash: bool,
}

impl Mode {
    pub fn from_json(v: Option<&Value>) -> Self {
        let v = v.cloned().unwrap_or(Value::Null);
        Self {
            read: v["read"].as_str().unwrap_or("normal").into(),
            write: v["write"].as_str().unwrap_or("normal").into(),
            create: v["create"].as_bool().unwrap_or(false),
            accept_other: v["acceptOther"].as_bool().unwrap_or(false),
            crash: v["crash"].as_bool().unwrap_or(false),
        }
    }
}

/// The device configuration of a scenario (`devices.<name>` of a vector).
#[derive(Debug, Clone)]
pub struct DeviceConfig {
    pub device_id: String,
    pub app: String,
    pub skew_ms: i64,
    pub instance: Option<String>,
    pub passphrase: Option<String>,
    pub salt: Option<String>,
    pub iter: u32,
    pub no_protect: bool,
}

impl DeviceConfig {
    pub fn from_json(v: &Value) -> Self {
        Self {
            device_id: v["deviceId"].as_str().unwrap_or("").into(),
            app: v["app"].as_str().unwrap_or("studio").into(),
            skew_ms: v["skewMs"].as_i64().unwrap_or(0),
            instance: v["instance"].as_str().map(str::to_string),
            passphrase: v["passphrase"].as_str().map(str::to_string),
            salt: v["salt"].as_str().map(str::to_string),
            iter: v["iter"].as_u64().unwrap_or(600_000) as u32,
            no_protect: v["noProtect"].as_bool() == Some(true),
        }
    }
}

/// The rows of a simulated device: every catalogued entity is projected as its field values.
#[derive(Debug, Clone, Default)]
pub struct MemLocal {
    pub rows: BTreeMap<Key, Row>,
    pub snap: BTreeMap<Key, Row>,
    /// `sync_dirty` (§9.3): key → {field or `$del`: capture stamp}, in insertion order.
    pub dirty: Vec<(Key, DirtyEntry)>,
}

fn key(e: &str, id: &str) -> Key {
    (e.to_string(), id.to_string())
}

impl Local for MemLocal {
    fn row(&mut self, e: &str, id: &str) -> Option<Row> {
        self.rows.get(&key(e, id)).cloned()
    }
    fn put_row(&mut self, e: &str, id: &str, row: Option<Row>) {
        match row {
            Some(r) => self.rows.insert(key(e, id), r),
            None => self.rows.remove(&key(e, id)),
        };
    }
    fn snap(&mut self, e: &str, id: &str) -> Option<Row> {
        self.snap.get(&key(e, id)).cloned()
    }
    fn set_snap(&mut self, e: &str, id: &str, row: Option<Row>) {
        match row {
            Some(r) => self.snap.insert(key(e, id), r),
            None => self.snap.remove(&key(e, id)),
        };
    }
    fn project(&mut self, e: &str, id: &str, fields: Option<&Row>) -> Projected {
        match fields {
            Some(f) => {
                self.rows.insert(key(e, id), f.clone());
                Projected::Done(f.clone())
            }
            None => {
                self.rows.remove(&key(e, id));
                Projected::Removed
            }
        }
    }
    fn dirty(&mut self) -> Vec<(Key, DirtyEntry)> {
        self.dirty.clone()
    }
    fn dirty_of(&mut self, k: &Key) -> DirtyEntry {
        self.dirty.iter().find(|(x, _)| x == k).map(|(_, e)| e.clone()).unwrap_or_default()
    }
    fn set_dirty(&mut self, k: &Key, entry: &DirtyEntry) {
        match self.dirty.iter_mut().find(|(x, _)| x == k) {
            Some(slot) => slot.1 = entry.clone(),
            None => self.dirty.push((k.clone(), entry.clone())),
        }
    }
    fn undirty(&mut self, k: &Key) {
        self.dirty.retain(|(x, _)| x != k);
    }
}

/// Everything a backup of `user.db` holds (§9.5): not the instance, the outside counter or the journal.
#[derive(Debug, Clone)]
pub struct Backup {
    local: MemLocal,
    mirror: State,
    held: BTreeSet<Key>,
    pending: BTreeSet<Key>,
    device_id: String,
    clock: (i64, u32),
    sync_id: Option<String>,
    aliases: BTreeSet<String>,
    enc_expected: Option<Option<EncHeader>>,
    max_rev_seen: u64,
    ack_rev: u64,
    last_seen_h: Option<String>,
    seen_drop_epoch: Option<u64>,
    gen: u64,
    last_own_write_h: Option<String>,
}

/// A simulated device: the engine and its rows.
pub struct Device {
    pub engine: Engine,
    pub local: MemLocal,
}

impl Deref for Device {
    type Target = Engine;
    fn deref(&self) -> &Engine {
        &self.engine
    }
}

impl DerefMut for Device {
    fn deref_mut(&mut self) -> &mut Engine {
        &mut self.engine
    }
}

impl Device {
    pub fn new(name: &str, cfg: &DeviceConfig, cat: Catalogue, params: &Value) -> Self {
        let studio = cfg.app == "studio";
        let ecfg = engine::DeviceConfig {
            device_id: cfg.device_id.clone(),
            name: name.into(),
            app: cfg.app.clone(),
            platform: if studio { "macos" } else { "ios" }.into(),
            app_version: if studio { "0.4.0" } else { "1.1.0" }.into(),
            skew_ms: cfg.skew_ms,
            instance: cfg.instance.clone().unwrap_or_else(|| sha256hex(name.as_bytes())[..32].to_string()),
            passphrase: cfg.passphrase.clone(),
            salt: cfg.salt.clone(),
            iter: cfg.iter,
            no_protect: cfg.no_protect,
        };
        // the scenario vectors are written with minor 0 device records (sim.mjs)
        let mut params = params.clone();
        if let Some(o) = params.as_object_mut() {
            o.entry("formatMinor").or_insert(serde_json::json!(0));
        } else {
            params = serde_json::json!({"formatMinor": 0});
        }
        Self { engine: Engine::new(&ecfg, cat, &params), local: MemLocal::default() }
    }

    pub fn put(&mut self, entity: &str, id: &str, fields: &Row, at: Option<i64>) {
        self.engine.put(&mut self.local, entity, id, fields, at);
    }

    pub fn remove(&mut self, entity: &str, id: &str, at: Option<i64>) {
        self.engine.remove(&mut self.local, entity, id, at);
    }

    pub fn link(&mut self, sync_id: &str, at: i64) {
        self.engine.link(&mut self.local, sync_id, at);
    }

    pub fn resolve(&mut self, choice: &str, at: Option<i64>) {
        self.engine.resolve(&mut self.local, choice, at);
    }

    pub fn backup(&self) -> Backup {
        let e = &self.engine;
        Backup {
            local: self.local.clone(),
            mirror: e.mirror.clone(),
            held: e.held.clone(),
            pending: e.pending.clone(),
            device_id: e.device_id.clone(),
            clock: (e.clock.l, e.clock.c),
            sync_id: e.sync_id.clone(),
            aliases: e.aliases.clone(),
            enc_expected: e.enc_expected.clone(),
            max_rev_seen: e.max_rev_seen,
            ack_rev: e.ack_rev,
            last_seen_h: e.last_seen_h.clone(),
            seen_drop_epoch: e.seen_drop_epoch,
            gen: e.gen,
            last_own_write_h: e.last_own_write_h.clone(),
        }
    }

    pub fn restore(&mut self, b: &Backup) {
        let b = b.clone();
        self.local = b.local;
        let e = &mut self.engine;
        e.mirror = b.mirror;
        e.held = b.held;
        e.pending = b.pending;
        e.clock = Clock::new(b.device_id.clone(), b.clock.0, b.clock.1);
        e.device_id = b.device_id;
        e.sync_id = b.sync_id;
        e.aliases = b.aliases;
        e.enc_expected = b.enc_expected;
        e.max_rev_seen = b.max_rev_seen;
        e.ack_rev = b.ack_rev;
        e.last_seen_h = b.last_seen_h;
        e.seen_drop_epoch = b.seen_drop_epoch;
        e.gen = b.gen;
        e.last_own_write_h = b.last_own_write_h;
    }

    /// One sync cycle (§9.1) against the simulated provider, with its read and write modes.
    pub fn sync(&mut self, provider: &mut SimFile, at: i64, mode: &Mode) -> Report {
        let siblings = provider.siblings.iter().filter(|(n, _)| is_sibling_name(&provider.main_name, n)).cloned().collect();
        let inputs = Inputs { main: provider.read(&mode.read), siblings, ..Default::default() };
        let opts = CycleOpts { create: mode.create, accept_other: mode.accept_other, lists_siblings: self.engine.app == "studio", ..Default::default() };
        let (mut report, job) = self.engine.cycle(&mut self.local, &inputs, at, &opts);
        let Some(job) = job else { return report };
        let stored = provider.write(job.bytes.clone(), &mode.write);
        if mode.crash {
            return report; // killed before the read-back: the journal flag stays set
        }
        // step 11: read back; only a confirmed write clears dirty rows and retires merged siblings
        let back = if stored { provider.read("normal") } else { None };
        let confirmed = self.engine.confirm(&mut self.local, &job, back.as_deref());
        if confirmed {
            for n in &job.siblings {
                provider.retire(n);
            }
            if !job.siblings.is_empty() {
                provider.prune_retired(self.engine.wall(at));
            }
        }
        report.confirmed = confirmed;
        report
    }
}
