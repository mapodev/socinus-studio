//! Export and read throttles: sliding windows over a monotonic clock (`Instant`), plus an
//! HMAC-protected state file in the app data directory so a restart does not reset them.
//!
//! In memory only the monotonic clock counts: changing the system clock while running has no
//! effect. For the file, stamps are converted to wall-clock time; on load, stamps in the future
//! (clock set back) count as "now" and therefore for a full window.
//!
//! **Tampering** (wrong MAC, unreadable file) puts all counters into the strictest state: every
//! window is full until the longest span has elapsed. Only stamps and amounts are stored, never text.

use std::collections::{BTreeMap, VecDeque};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::ReadKind;

/// A time window: at most `limit` units within `span`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Window {
    pub span: Duration,
    pub limit: u32,
}

const MINUTE: Duration = Duration::from_secs(60);
const HOUR: Duration = Duration::from_secs(3600);
const DAY: Duration = Duration::from_secs(24 * 3600);

/// Read throttle limits per kind (well above human reading speed). Work sections and their
/// apparatus also have a day window: the hour limit around the clock would let a scripted reader
/// page through the whole protected library in a few days.
pub fn read_windows(kind: ReadKind) -> &'static [Window] {
    match kind {
        ReadKind::WorkSection => &[Window { span: MINUTE, limit: 40 }, Window { span: HOUR, limit: 600 }, Window { span: DAY, limit: 3000 }],
        ReadKind::RntChapter => &[Window { span: MINUTE, limit: 40 }, Window { span: HOUR, limit: 600 }],
        ReadKind::Apparatus => &[Window { span: MINUTE, limit: 120 }, Window { span: HOUR, limit: 1800 }, Window { span: DAY, limit: 3000 }],
        ReadKind::Excerpt => &[Window { span: MINUTE, limit: 600 }, Window { span: HOUR, limit: 6000 }],
        // Distinct dispute dossiers (id + language) opened: the trainer and the dossier page stay
        // usable (a round of new cards, a study evening), paging through all 189 language
        // variants takes days (`guard::check_dossier`, ADR 0002).
        ReadKind::Dossier => &[Window { span: HOUR, limit: 20 }, Window { span: DAY, limit: 60 }],
    }
}

/// Caps of the read counters in a version-1 state file (minute and hour windows only), to
/// recognise its penalty state ([`v1_penalty_stamp`]).
fn v1_read_cap(key: &str) -> Option<u32> {
    match key {
        "workSection" | "rntChapter" => Some(600),
        "apparatus" => Some(1800),
        "excerpt" => Some(6000),
        _ => None,
    }
}

/// Export rate limit (export rule v2, `docs/adr/0001-export-rule-v2.md`): units of 600 protected
/// characters, at most 300 per hour (180,000 characters: a full 30,000-character document six
/// times, a typical 40-quote document eleven times) and 1,000 per day (600,000 characters, about
/// what rule v1 allowed in 24 full hours), so exporting a large work piece by piece takes days.
pub const EXPORT_WINDOWS: [Window; 2] = [Window { span: HOUR, limit: 300 }, Window { span: DAY, limit: 1000 }];

/// Export rate limit for dispute-dossier text (ADR 0002): units of 600 characters, at most 60 per
/// hour (36,000 characters: one rebuttal document at the 30,000-character action cap with room to
/// spare) and 200 per day (120,000 characters, about half of one language's dossier texts), so the
/// dossiers cannot leave in bulk through note exports.
pub const DOSSIER_EXPORT_WINDOWS: [Window; 2] = [Window { span: HOUR, limit: 60 }, Window { span: DAY, limit: 200 }];

/// Export limit per hour of state files version 1 (export rule v1), to recognise their penalty state.
const V1_EXPORT_CAP: u32 = 40;
/// Current version of the state file payload.
const PAYLOAD_VERSION: u32 = 2;

/// Records falling into the same slot of this length share one stamp ([`Bucket::record`]).
pub const MERGE_SLOT: Duration = Duration::from_secs(1);

/// Slot of `t`, counted from a fixed point of this process; `None` before it (stamps loaded from
/// the file that predate the process are never merged into).
fn merge_slot(t: Instant) -> Option<u128> {
    static BASE: std::sync::LazyLock<Instant> = std::sync::LazyLock::new(Instant::now);
    t.checked_duration_since(*BASE).map(|d| d.as_millis() / MERGE_SLOT.as_millis())
}

/// Counter of one kind: stamps with amounts, ascending.
#[derive(Debug, Clone)]
pub struct Bucket {
    windows: Vec<Window>,
    stamps: VecDeque<(Instant, u32)>,
}

impl Bucket {
    pub fn new(windows: &[Window]) -> Bucket {
        Bucket { windows: windows.to_vec(), stamps: VecDeque::new() }
    }

    fn longest(&self) -> Duration {
        self.windows.iter().map(|w| w.span).max().unwrap_or(HOUR)
    }

    fn prune(&mut self, now: Instant) {
        let keep = self.longest();
        while let Some(&(t, _)) = self.stamps.front() {
            if now.saturating_duration_since(t) >= keep {
                self.stamps.pop_front();
            } else {
                break;
            }
        }
    }

    /// Whether `units` more units fit now; otherwise the time to wait.
    pub fn check(&mut self, now: Instant, units: u32) -> Result<(), Duration> {
        self.prune(now);
        let mut wait = Duration::ZERO;
        for w in &self.windows {
            let weight = units.clamp(1, w.limit);
            let inside: Vec<(Instant, u32)> =
                self.stamps.iter().copied().filter(|&(t, _)| now.saturating_duration_since(t) < w.span).collect();
            let used: u32 = inside.iter().map(|&(_, u)| u).sum();
            if used + weight <= w.limit {
                continue;
            }
            // Free again once enough units have left the window.
            let mut need = used + weight - w.limit;
            for &(t, u) in &inside {
                if u >= need {
                    let free_at = t + w.span;
                    wait = wait.max(free_at.saturating_duration_since(now).max(Duration::from_secs(1)));
                    break;
                }
                need -= u;
            }
        }
        if wait.is_zero() {
            Ok(())
        } else {
            Err(wait)
        }
    }

    /// All recorded units (tests: how much a call was charged; debug builds: `qa_guard_units`).
    #[cfg(any(test, debug_assertions))]
    pub fn recorded(&self) -> u32 {
        self.stamps.iter().map(|&(_, u)| u).sum()
    }

    /// Records `units` units at `now`. Records within the same [`MERGE_SLOT`] share one stamp at
    /// the latest of their times (never earlier: merged units leave the windows at most one slot
    /// later, never sooner), so a scrolling reader does not grow the state file by one stamp per
    /// call (the file is read, checked and rewritten on every charge).
    pub fn record(&mut self, now: Instant, units: u32) {
        let cap = self.windows.iter().map(|w| w.limit).max().unwrap_or(1);
        let units = units.clamp(1, cap);
        if let Some(last) = self.stamps.back_mut() {
            if last.0 <= now && merge_slot(last.0).is_some() && merge_slot(last.0) == merge_slot(now) {
                *last = (now, last.1.saturating_add(units));
                return;
            }
        }
        self.stamps.push_back((now, units));
    }

    /// Number of stamps kept (tests: merging).
    #[cfg(test)]
    pub fn stamp_count(&self) -> usize {
        self.stamps.len()
    }

    /// Strictest state: every window full from `now`.
    pub fn saturate(&mut self, now: Instant) {
        let cap = self.windows.iter().map(|w| w.limit).max().unwrap_or(1);
        self.stamps.clear();
        self.stamps.push_back((now, cap));
    }
}

/// All counters: one per read kind and one for exports.
#[derive(Debug, Clone)]
pub struct Counters {
    pub read: BTreeMap<&'static str, Bucket>,
    pub export: Bucket,
    /// Exported dispute-dossier text ([`DOSSIER_EXPORT_WINDOWS`]).
    pub dossier_export: Bucket,
}

pub fn kind_key(kind: ReadKind) -> &'static str {
    match kind {
        ReadKind::WorkSection => "workSection",
        ReadKind::RntChapter => "rntChapter",
        ReadKind::Apparatus => "apparatus",
        ReadKind::Excerpt => "excerpt",
        ReadKind::Dossier => "dossier",
    }
}

const READ_KINDS: [ReadKind; 5] = [ReadKind::WorkSection, ReadKind::RntChapter, ReadKind::Apparatus, ReadKind::Excerpt, ReadKind::Dossier];
/// Counters a version-1 payload knew (its penalty state has exactly these).
const V1_KEYS: [&str; 5] = ["workSection", "rntChapter", "apparatus", "excerpt", EXPORT_KEY];
const EXPORT_KEY: &str = "export";
const DOSSIER_EXPORT_KEY: &str = "dossierExport";

impl Default for Counters {
    fn default() -> Self {
        Counters {
            read: READ_KINDS.iter().map(|&k| (kind_key(k), Bucket::new(read_windows(k)))).collect(),
            export: Bucket::new(&EXPORT_WINDOWS),
            dossier_export: Bucket::new(&DOSSIER_EXPORT_WINDOWS),
        }
    }
}

impl Counters {
    pub fn read_bucket(&mut self, kind: ReadKind) -> &mut Bucket {
        self.read.get_mut(kind_key(kind)).expect("all kinds are created")
    }

    pub fn saturate(&mut self, now: Instant) {
        for b in self.read.values_mut() {
            b.saturate(now);
        }
        self.export.saturate(now);
        self.dossier_export.saturate(now);
    }

    fn buckets(&self) -> impl Iterator<Item = (&'static str, &Bucket)> {
        self.read
            .iter()
            .map(|(k, b)| (*k, b))
            .chain([(EXPORT_KEY, &self.export), (DOSSIER_EXPORT_KEY, &self.dossier_export)])
    }

    fn bucket_mut(&mut self, key: &str) -> Option<&mut Bucket> {
        match key {
            EXPORT_KEY => Some(&mut self.export),
            DOSSIER_EXPORT_KEY => Some(&mut self.dossier_export),
            _ => self.read.get_mut(key),
        }
    }
}

// ---------------------------------------------------------------------------------------------
// State file

type HmacSha256 = Hmac<Sha256>;

/// File payload: per counter pairs of (Unix milliseconds, units).
#[derive(Serialize, Deserialize, Default)]
struct Payload {
    v: u32,
    buckets: BTreeMap<String, Vec<(u64, u32)>>,
}

/// The file: content build fingerprint (to detect key changes after an update), payload as a
/// string, HMAC-SHA-256 over it.
#[derive(Serialize, Deserialize)]
struct Envelope {
    build: String,
    payload: String,
    mac: String,
}

/// How the state file was read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LoadOutcome {
    /// No file, or a file from another content build: fresh counters.
    Fresh,
    /// File verified and restored.
    Restored,
    /// Wrong MAC or unreadable file: strictest state.
    Tampered,
}

/// Key and location of the state file.
///
/// The counters are written to two places: `path` (app data directory) and an optional `mirror`
/// (cache directory, [`mirror_path`]). Loading takes both and keeps, per counter and stamp, the
/// larger count, so deleting one file does not reset the budget; only deleting both does
/// (accepted risk, ADR 0001).
pub struct Store {
    pub path: PathBuf,
    mirror: Option<PathBuf>,
    key: [u8; 32],
    build: String,
}

/// What identifies one written version of the state file and its mirror (file id, length, mtime):
/// unchanged since our last load or save means no other process wrote in between.
pub type FileSignature = [Option<(u64, u64, SystemTime)>; 2];

fn file_signature(path: &Path) -> Option<(u64, u64, SystemTime)> {
    let m = std::fs::metadata(path).ok()?;
    #[cfg(unix)]
    let id = std::os::unix::fs::MetadataExt::ino(&m);
    #[cfg(not(unix))]
    let id = 0;
    Some((id, m.len(), m.modified().ok()?))
}

impl Store {
    /// Signature of the state file and its mirror as they are on disk now.
    pub fn signature(&self) -> FileSignature {
        [file_signature(&self.path), self.mirror.as_deref().and_then(file_signature)]
    }
}

fn unix_ms(t: SystemTime) -> u64 {
    t.duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// What one state file holds.
enum FileState {
    /// No file, or one from another content build (cannot be verified, gains nothing over deleting).
    Fresh,
    Tampered,
    Valid(Payload),
}

impl Store {
    pub fn new(path: PathBuf, key: [u8; 32], build_id: &str) -> Store {
        let fp = Sha256::digest(build_id.as_bytes());
        Store { path, mirror: None, key, build: hex::encode(&fp[..8]) }
    }

    /// Also keeps a copy of the counters at `mirror`.
    pub fn with_mirror(mut self, mirror: Option<PathBuf>) -> Store {
        self.mirror = mirror.filter(|m| *m != self.path);
        self
    }

    fn mac(&self, payload: &str) -> String {
        let mut m = <HmacSha256 as Mac>::new_from_slice(&self.key).expect("HMAC accepts any key length");
        m.update(self.build.as_bytes());
        m.update(&[0]);
        m.update(payload.as_bytes());
        hex::encode(m.finalize().into_bytes())
    }

    /// Through a temporary file of its own name: the app and the MCP server (`--mcp`) never write
    /// into one temporary file, even where the state file lock is not available.
    fn write(path: &Path, text: &str) -> std::io::Result<()> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        crate::fileio::write_atomic(path, text.as_bytes())
    }

    /// Writes the counters (atomically via a temporary file) to the state file and its mirror. A
    /// failing mirror is logged, not an error: the state file is the one that counts.
    pub fn save(&self, counters: &Counters, now: Instant, wall: SystemTime) -> std::io::Result<()> {
        let now_ms = unix_ms(wall);
        let mut payload = Payload { v: PAYLOAD_VERSION, buckets: BTreeMap::new() };
        for (key, bucket) in counters.buckets() {
            let stamps: Vec<(u64, u32)> = bucket
                .stamps
                .iter()
                .map(|&(t, u)| (now_ms.saturating_sub(now.saturating_duration_since(t).as_millis() as u64), u))
                .collect();
            payload.buckets.insert(key.to_string(), stamps);
        }
        let payload = serde_json::to_string(&payload).map_err(std::io::Error::other)?;
        let env = Envelope { build: self.build.clone(), mac: self.mac(&payload), payload };
        let text = serde_json::to_string(&env).map_err(std::io::Error::other)?;
        Self::write(&self.path, &text)?;
        if let Some(mirror) = &self.mirror {
            if let Err(e) = Self::write(mirror, &text) {
                log::warn!("guard: counter mirror not saved: {e}");
            }
        }
        Ok(())
    }

    fn read(&self, path: &Path) -> FileState {
        let text = match std::fs::read_to_string(path) {
            Ok(t) => t,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return FileState::Fresh,
            Err(_) => return FileState::Tampered,
        };
        if text.bytes().all(|b| b == 0) {
            // Empty or zero-filled: what a power loss or system crash leaves of a file renamed
            // before its data reached the disk (the state is written without a sync on every
            // charge). Gains nothing over deleting the file (fresh; the other copy still holds
            // the counters), so an honest crash is not punished. Anything else stays tampering.
            log::warn!("guard: counter file {} is empty (crash), counted as missing", path.display());
            return FileState::Fresh;
        }
        let Ok(env) = serde_json::from_str::<Envelope>(&text) else { return FileState::Tampered };
        if env.build != self.build {
            // Different content build (update): different key, cannot verify. Gains nothing over
            // deleting the file, hence no penalty state.
            return FileState::Fresh;
        }
        let expected = self.mac(&env.payload);
        let equal = expected.len() == env.mac.len()
            && expected.bytes().zip(env.mac.bytes()).fold(0u8, |acc, (a, b)| acc | (a ^ b)) == 0;
        if !equal {
            return FileState::Tampered;
        }
        let Ok(mut payload) = serde_json::from_str::<Payload>(&env.payload) else { return FileState::Tampered };
        // Version 1 (export rule v1) used the same units (600 characters), so its stamps count
        // unchanged under the new windows. Only its penalty state (every counter one stamp at its
        // cap, the export counter at the old 40 per hour) keeps its meaning: export blocked until
        // the old hour has passed.
        if payload.v < PAYLOAD_VERSION {
            if let Some(ms) = v1_penalty_stamp(&payload) {
                payload.buckets.insert(EXPORT_KEY.to_string(), vec![(ms, EXPORT_WINDOWS[0].limit)]);
            }
        }
        FileState::Valid(payload)
    }

    /// Loads the counters into `counters` (stamps already there are kept). With a mirror, both
    /// files are read; any tampered one gives the strictest state.
    pub fn load(&self, counters: &mut Counters, now: Instant, wall: SystemTime) -> LoadOutcome {
        let mut payloads = Vec::new();
        for path in std::iter::once(&self.path).chain(self.mirror.as_ref()) {
            match self.read(path) {
                FileState::Fresh => {}
                FileState::Tampered => {
                    counters.saturate(now);
                    return LoadOutcome::Tampered;
                }
                FileState::Valid(p) => payloads.push(p),
            }
        }
        if payloads.is_empty() {
            return LoadOutcome::Fresh;
        }
        let now_ms = unix_ms(wall);
        for (key, stamps) in merge_payloads(payloads) {
            let Some(bucket) = counters.bucket_mut(&key) else { continue };
            let keep = bucket.longest();
            for (ms, units) in stamps {
                // Future stamps (clock set back) count as now.
                let age = Duration::from_millis(now_ms.saturating_sub(ms));
                if age >= keep {
                    continue;
                }
                let t = now.checked_sub(age).unwrap_or(now);
                bucket.stamps.push_back((t, units));
            }
            bucket.stamps.make_contiguous().sort_by_key(|&(t, _)| t);
        }
        LoadOutcome::Restored
    }
}

/// Stamps of several copies of the state: per counter each `(time, units)` stamp as often as the
/// copy that has it most often (the same save written twice counts once; a stamp only one copy
/// knows still counts).
fn merge_payloads(payloads: Vec<Payload>) -> BTreeMap<String, Vec<(u64, u32)>> {
    let mut merged: BTreeMap<String, BTreeMap<(u64, u32), usize>> = BTreeMap::new();
    for p in payloads {
        for (key, stamps) in p.buckets {
            let mut counts: BTreeMap<(u64, u32), usize> = BTreeMap::new();
            for s in stamps {
                *counts.entry(s).or_default() += 1;
            }
            let into = merged.entry(key).or_default();
            for (s, n) in counts {
                let e = into.entry(s).or_default();
                *e = (*e).max(n);
            }
        }
    }
    merged.into_iter().map(|(k, counts)| (k, counts.into_iter().flat_map(|(s, n)| std::iter::repeat_n(s, n)).collect())).collect()
}

/// Time of the strictest state in a version-1 payload (written after tampering): every counter has
/// exactly one stamp at its cap, all at the same time. Normal use never produces this.
fn v1_penalty_stamp(payload: &Payload) -> Option<u64> {
    let caps = Counters::default();
    let mut at: Option<u64> = None;
    for (key, bucket) in caps.buckets().filter(|(k, _)| V1_KEYS.contains(k)) {
        let cap = if key == EXPORT_KEY { V1_EXPORT_CAP } else { v1_read_cap(key).unwrap_or_else(|| bucket.windows.iter().map(|w| w.limit).max().unwrap_or(1)) };
        match payload.buckets.get(key).map(Vec::as_slice) {
            Some(&[(ms, units)]) if units == cap && at.is_none_or(|t| t == ms) => at = Some(ms),
            _ => return None,
        }
    }
    at
}

/// Key of the state file: derived from the content key material (like a file key); without
/// material a fixed value (then there is no protected content anyway).
pub fn store_key() -> ([u8; 32], String) {
    if let Some(m) = crate::keys::material() {
        if let Ok(k) = crate::keys::derive_file_key(&m, "guard.state") {
            return (k, m.build_id.clone());
        }
    }
    (Sha256::digest(b"sozzini-studio/guard/no-material").into(), "none".into())
}

pub fn state_path(dir: &Path) -> PathBuf {
    dir.join("guard.state")
}

/// Second copy of the counters, outside the app data directory: the user cache directory under
/// the same folder name (`~/Library/Caches/<identifier>/` on macOS). Tests keep it next to the
/// state file so they never write into the real cache directory.
pub fn mirror_path(data_dir: &Path) -> Option<PathBuf> {
    if cfg!(test) {
        return Some(data_dir.join("mirror").join("counters.bin"));
    }
    Some(dirs::cache_dir()?.join(data_dir.file_name()?).join("counters.bin"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmpdir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("sozzini-guard-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn minute_window_blocks_and_releases() {
        let mut b = Bucket::new(read_windows(ReadKind::WorkSection));
        let t0 = Instant::now();
        for i in 0..40 {
            assert!(b.check(t0 + Duration::from_millis(i * 10), 1).is_ok());
            b.record(t0 + Duration::from_millis(i * 10), 1);
        }
        let wait = b.check(t0 + Duration::from_secs(1), 1).unwrap_err();
        assert!(wait <= Duration::from_secs(60) && wait >= Duration::from_secs(58), "{wait:?}");
        assert!(b.check(t0 + Duration::from_secs(61), 1).is_ok());
    }

    /// Work sections under the hour limit around the clock still hit the day window (3,000), and
    /// the stamps survive a save and load (the state file keeps a day of them).
    #[test]
    fn day_window_blocks_round_the_clock_section_reading() {
        let mut c = Counters::default();
        let t0 = Instant::now();
        let mut t = t0;
        let mut ok = 0u32;
        // 480 per hour: under the minute (40) and hour (600) limits.
        while c.read_bucket(ReadKind::WorkSection).check(t, 1).is_ok() {
            c.read_bucket(ReadKind::WorkSection).record(t, 1);
            ok += 1;
            t += Duration::from_millis(7500);
            assert!(ok <= 3000, "the day window must stop it");
        }
        assert_eq!(ok, 3000);
        let wait = c.read_bucket(ReadKind::WorkSection).check(t, 1).unwrap_err();
        assert!(wait > HOUR, "{wait:?}");
        let dir = tmpdir("day-window");
        let store = Store::new(dir.join("guard.state"), [7; 32], "build");
        let wall = SystemTime::now();
        store.save(&c, t, wall).unwrap();
        let mut back = Counters::default();
        assert_eq!(store.load(&mut back, t, wall), LoadOutcome::Restored);
        assert!(back.read_bucket(ReadKind::WorkSection).check(t, 1).is_err(), "restored from the file");
        assert_eq!(read_windows(ReadKind::Apparatus).last().map(|w| w.span), Some(DAY));
    }

    #[test]
    fn hour_window_blocks_steady_scraping() {
        let mut b = Bucket::new(read_windows(ReadKind::WorkSection));
        let t0 = Instant::now();
        // 30 per minute stays under the minute limit but reaches the hour limit after 20 minutes.
        let mut t = t0;
        let mut ok = 0;
        while b.check(t, 1).is_ok() {
            b.record(t, 1);
            ok += 1;
            t += Duration::from_secs(2);
        }
        assert_eq!(ok, 600);
        let wait = b.check(t, 1).unwrap_err();
        assert!(wait > Duration::from_secs(30 * 60), "{wait:?}");
        // One hour after the first stamp it is free again.
        assert!(b.check(t0 + HOUR + Duration::from_secs(1), 1).is_ok());
    }

    #[test]
    fn export_window_counts_units() {
        let mut b = Bucket::new(&EXPORT_WINDOWS);
        let t0 = Instant::now();
        b.record(t0, 298);
        assert!(b.check(t0, 2).is_ok());
        assert!(b.check(t0, 3).is_err());
        // More than the limit in one action counts as the full limit, not a permanent block.
        let mut fresh = Bucket::new(&EXPORT_WINDOWS);
        assert!(fresh.check(t0, 5000).is_ok());
    }

    #[test]
    fn normal_documents_export_several_times_an_hour() {
        // A document with 40 quotes of ~400 characters: 16,000 characters = 27 units.
        let mut b = Bucket::new(&EXPORT_WINDOWS);
        let t0 = Instant::now();
        for i in 0..11 {
            let t = t0 + Duration::from_secs(i * 5 * 60);
            assert!(b.check(t, 27).is_ok(), "export {i}");
            b.record(t, 27);
        }
        // Eleven fit into the hour (297 units); the twelfth waits until the first leaves the window.
        let wait = b.check(t0 + Duration::from_secs(55 * 60), 27).unwrap_err();
        assert!(wait <= Duration::from_secs(5 * 60) && wait >= Duration::from_secs(4 * 60), "{wait:?}");
    }

    #[test]
    fn day_window_stops_bulk_export() {
        // Maximal actions (30,000 characters = 50 units) as often as allowed, for a whole day.
        let mut b = Bucket::new(&EXPORT_WINDOWS);
        let t0 = Instant::now();
        let mut first_day = 0u32;
        let mut t = t0;
        while t < t0 + DAY {
            if b.check(t, 50).is_ok() {
                b.record(t, 50);
                first_day += 50;
            }
            t += MINUTE;
        }
        assert_eq!(first_day, 1000, "600,000 characters per day at most");
        // Six full actions per hour, then the hour window; after 20 actions the day window.
        let mut c = Bucket::new(&EXPORT_WINDOWS);
        for i in 0..6 {
            c.record(t0 + Duration::from_secs(i), 50);
        }
        assert!(c.check(t0 + Duration::from_secs(10), 50).is_err());
        assert!(c.check(t0 + HOUR + Duration::from_secs(10), 50).is_ok());
    }

    #[test]
    fn persists_and_restores_across_restart() {
        let dir = tmpdir("restore");
        let store = Store::new(state_path(&dir), [3; 32], "b1");
        let now = Instant::now();
        let wall = SystemTime::now();
        let mut c = Counters::default();
        c.export.record(now, 300);
        store.save(&c, now, wall).unwrap();

        let mut c2 = Counters::default();
        assert_eq!(store.load(&mut c2, now, wall), LoadOutcome::Restored);
        assert!(c2.export.check(now, 1).is_err());
        // One hour later (wall clock) the hour window is free again; the day still counts 300.
        let mut c3 = Counters::default();
        store.load(&mut c3, now, wall + HOUR + Duration::from_secs(1));
        assert!(c3.export.check(now, 300).is_ok());
        assert!(c3.export.check(now, 701).is_err(), "300 + 701 exceeds the day");
        // A day later everything has expired.
        let mut c4 = Counters::default();
        store.load(&mut c4, now, wall + DAY + Duration::from_secs(1));
        assert!(c4.export.stamps.is_empty());
    }

    #[test]
    fn clock_set_back_does_not_release() {
        let dir = tmpdir("clock");
        let store = Store::new(state_path(&dir), [3; 32], "b1");
        let now = Instant::now();
        let wall = SystemTime::now();
        let mut c = Counters::default();
        c.export.record(now, 300);
        store.save(&c, now, wall).unwrap();
        let mut c2 = Counters::default();
        store.load(&mut c2, now, wall - Duration::from_secs(5 * 3600));
        assert!(c2.export.check(now, 1).is_err());
    }

    /// Writes a payload as an older app version would have, with a valid MAC.
    fn write_payload(store: &Store, payload: &str) {
        let env = Envelope { build: store.build.clone(), mac: store.mac(payload), payload: payload.to_string() };
        std::fs::write(&store.path, serde_json::to_string(&env).unwrap()).unwrap();
    }

    #[test]
    fn version_1_state_is_migrated() {
        let dir = tmpdir("v1");
        let store = Store::new(state_path(&dir), [3; 32], "b1");
        let now = Instant::now();
        let wall = SystemTime::now();
        let ten_min_ago = unix_ms(wall) - 10 * 60 * 1000;
        // Under rule v1 the hour was full (40 units); the same units count under the new windows.
        write_payload(&store, &format!(r#"{{"v":1,"buckets":{{"export":[[{ten_min_ago},40]],"excerpt":[[{ten_min_ago},3]]}}}}"#));
        let mut c = Counters::default();
        assert_eq!(store.load(&mut c, now, wall), LoadOutcome::Restored);
        assert!(c.export.check(now, 260).is_ok());
        assert!(c.export.check(now, 261).is_err());
        assert!(c.read_bucket(ReadKind::Excerpt).check(now, 5997).is_ok());
        assert!(c.read_bucket(ReadKind::Excerpt).check(now, 5998).is_err());

        // Saving writes version 2.
        store.save(&c, now, wall).unwrap();
        let env: Envelope = serde_json::from_str(&std::fs::read_to_string(&store.path).unwrap()).unwrap();
        assert!(env.payload.starts_with(r#"{"v":2,"#), "{}", env.payload);
    }

    #[test]
    fn version_1_penalty_state_keeps_its_hour() {
        let dir = tmpdir("v1-penalty");
        let store = Store::new(state_path(&dir), [3; 32], "b1");
        let now = Instant::now();
        let wall = SystemTime::now();
        let t = unix_ms(wall) - 10 * 60 * 1000;
        write_payload(
            &store,
            &format!(
                r#"{{"v":1,"buckets":{{"apparatus":[[{t},1800]],"excerpt":[[{t},6000]],"export":[[{t},40]],"rntChapter":[[{t},600]],"workSection":[[{t},600]]}}}}"#
            ),
        );
        let mut c = Counters::default();
        assert_eq!(store.load(&mut c, now, wall), LoadOutcome::Restored);
        let wait = c.export.check(now, 1).unwrap_err();
        assert!(wait <= Duration::from_secs(50 * 60) && wait >= Duration::from_secs(49 * 60), "{wait:?}");
        assert!(c.read_bucket(ReadKind::WorkSection).check(now, 1).is_err());
        // Not a day-long penalty: after the old hour exporting works again.
        assert!(c.export.check(now + Duration::from_secs(51 * 60), 50).is_ok());
    }

    #[test]
    fn tampered_file_gives_strictest_state() {
        let dir = tmpdir("tamper");
        let store = Store::new(state_path(&dir), [3; 32], "b1");
        let now = Instant::now();
        let wall = SystemTime::now();
        let mut c = Counters::default();
        c.export.record(now, 1);
        store.save(&c, now, wall).unwrap();
        // Remove the counters, keep the old MAC.
        let text = std::fs::read_to_string(&store.path).unwrap();
        let mut env: Envelope = serde_json::from_str(&text).unwrap();
        env.payload = r#"{"v":1,"buckets":{}}"#.into();
        std::fs::write(&store.path, serde_json::to_string(&env).unwrap()).unwrap();

        let mut c2 = Counters::default();
        assert_eq!(store.load(&mut c2, now, wall), LoadOutcome::Tampered);
        assert!(c2.export.check(now, 1).is_err());
        assert!(c2.read_bucket(ReadKind::WorkSection).check(now, 1).is_err());
        assert!(c2.read_bucket(ReadKind::Excerpt).check(now + Duration::from_secs(120), 1).is_err());
        assert!(c2.read_bucket(ReadKind::Excerpt).check(now + HOUR + Duration::from_secs(1), 1).is_ok());
        // Export stays blocked for the longest window (a day).
        assert!(c2.export.check(now + HOUR + Duration::from_secs(1), 1).is_err());
        assert!(c2.export.check(now + DAY + Duration::from_secs(1), 1).is_ok());

        // Unreadable garbage likewise.
        std::fs::write(&store.path, "garbage").unwrap();
        let mut c3 = Counters::default();
        assert_eq!(store.load(&mut c3, now, wall), LoadOutcome::Tampered);
    }

    #[test]
    fn deleting_the_state_file_does_not_reset_the_counters() {
        let dir = tmpdir("mirror");
        let mirrored = || Store::new(state_path(&dir), [3; 32], "b1").with_mirror(mirror_path(&dir));
        let store = mirrored();
        let now = Instant::now();
        let wall = SystemTime::now();
        let mut c = Counters::default();
        c.export.record(now, 200);
        c.read_bucket(ReadKind::Dossier).record(now, 1);
        c.read_bucket(ReadKind::Dossier).record(now, 1);
        store.save(&c, now, wall).unwrap();
        assert!(mirror_path(&dir).unwrap().exists());

        // Both copies hold the same stamps: they count once, not twice.
        let mut both = Counters::default();
        assert_eq!(store.load(&mut both, now, wall), LoadOutcome::Restored);
        assert!(both.export.check(now, 100).is_ok());
        assert!(both.export.check(now, 101).is_err());
        assert!(both.read_bucket(ReadKind::Dossier).check(now, 18).is_ok(), "two equal stamps stay two");
        assert!(both.read_bucket(ReadKind::Dossier).check(now, 19).is_err());

        // Without the state file the mirror restores the counters.
        std::fs::remove_file(state_path(&dir)).unwrap();
        let mut c2 = Counters::default();
        assert_eq!(mirrored().load(&mut c2, now, wall), LoadOutcome::Restored);
        assert!(c2.export.check(now, 101).is_err());

        // A state file rewritten without the old stamps (deleted, then saved anew): the mirror's
        // stamps still count next to the new ones.
        let mut c3 = Counters::default();
        c3.export.record(now, 50);
        Store::new(state_path(&dir), [3; 32], "b1").save(&c3, now, wall).unwrap();
        let mut merged = Counters::default();
        mirrored().load(&mut merged, now, wall);
        assert!(merged.export.check(now, 50).is_ok() && merged.export.check(now, 51).is_err(), "200 + 50 used");

        // Both deleted: fresh (accepted risk, ADR 0001).
        std::fs::remove_file(state_path(&dir)).unwrap();
        std::fs::remove_file(mirror_path(&dir).unwrap()).unwrap();
        assert_eq!(mirrored().load(&mut Counters::default(), now, wall), LoadOutcome::Fresh);
    }

    /// A power loss right after a save can leave a state file renamed into place without its data
    /// (empty, or zero-filled on NTFS): that is a crash, not tampering. The other copy still holds
    /// the counters; written garbage stays tampering.
    #[test]
    fn a_file_emptied_by_a_crash_is_not_tampering() {
        let dir = tmpdir("crash");
        let mirrored = || Store::new(state_path(&dir), [3; 32], "b1").with_mirror(mirror_path(&dir));
        let now = Instant::now();
        let wall = SystemTime::now();
        let mut c = Counters::default();
        c.export.record(now, 200);
        mirrored().save(&c, now, wall).unwrap();
        for cut in [Vec::new(), vec![0u8; 4096]] {
            std::fs::write(state_path(&dir), &cut).unwrap();
            let mut back = Counters::default();
            assert_eq!(mirrored().load(&mut back, now, wall), LoadOutcome::Restored, "{} bytes", cut.len());
            assert!(back.export.check(now, 101).is_err(), "the mirror's stamps still count");
            assert!(back.read_bucket(ReadKind::WorkSection).check(now, 1).is_ok(), "no penalty");
        }
        // Both copies cut: as if both were deleted (fresh), never the day-long penalty.
        std::fs::write(mirror_path(&dir).unwrap(), b"").unwrap();
        assert_eq!(mirrored().load(&mut Counters::default(), now, wall), LoadOutcome::Fresh);
    }

    /// The app and the MCP server (`--mcp`) both save the counters: each writes through a
    /// temporary file of its own, never one fixed name that the other may hold at that moment.
    #[test]
    fn a_save_does_not_use_a_temporary_file_of_a_fixed_name() {
        let dir = tmpdir("own-temp");
        let store = Store::new(state_path(&dir), [3; 32], "b1");
        let now = Instant::now();
        // what the other process's write would block: a fixed `<state>.tmp` that cannot be written
        std::fs::create_dir_all(state_path(&dir).with_extension("tmp")).unwrap();
        let mut c = Counters::default();
        c.export.record(now, 200);
        store.save(&c, now, SystemTime::now()).unwrap();
        let mut back = Counters::default();
        assert_eq!(store.load(&mut back, now, SystemTime::now()), LoadOutcome::Restored);
        assert!(back.export.check(now, 101).is_err());
    }

    #[test]
    fn a_tampered_mirror_gives_the_strictest_state() {
        let dir = tmpdir("mirror-tamper");
        let store = Store::new(state_path(&dir), [3; 32], "b1").with_mirror(mirror_path(&dir));
        let now = Instant::now();
        let wall = SystemTime::now();
        store.save(&Counters::default(), now, wall).unwrap();
        std::fs::write(mirror_path(&dir).unwrap(), "garbage").unwrap();
        let mut c = Counters::default();
        assert_eq!(store.load(&mut c, now, wall), LoadOutcome::Tampered);
        assert!(c.dossier_export.check(now, 1).is_err());
    }

    #[test]
    fn dossier_windows() {
        let mut d = Bucket::new(read_windows(ReadKind::Dossier));
        let t0 = Instant::now();
        d.record(t0, 20);
        assert!(d.check(t0, 1).is_err(), "20 dossiers an hour");
        assert!(d.check(t0 + HOUR, 1).is_ok());
        d.record(t0 + HOUR, 20);
        d.record(t0 + 2 * HOUR, 20);
        assert!(d.check(t0 + 3 * HOUR, 1).is_err(), "60 a day");
        let mut e = Bucket::new(&DOSSIER_EXPORT_WINDOWS);
        assert!(e.check(t0, 50).is_ok(), "a 30,000-character rebuttal fits the hour");
        e.record(t0, 50);
        assert!(e.check(t0, 11).is_err());
    }

    #[test]
    fn wrong_key_counts_as_tampering_but_other_build_is_fresh() {
        let dir = tmpdir("key");
        let now = Instant::now();
        let wall = SystemTime::now();
        Store::new(state_path(&dir), [3; 32], "b1").save(&Counters::default(), now, wall).unwrap();
        let mut c = Counters::default();
        assert_eq!(Store::new(state_path(&dir), [4; 32], "b1").load(&mut c, now, wall), LoadOutcome::Tampered);
        let mut c = Counters::default();
        assert_eq!(Store::new(state_path(&dir), [4; 32], "b2").load(&mut c, now, wall), LoadOutcome::Fresh);
        assert!(c.export.check(now, 1).is_ok());
    }

    #[test]
    fn records_within_one_slot_share_a_stamp_and_still_count_in_full() {
        let mut b = Bucket::new(read_windows(ReadKind::Excerpt));
        let t0 = Instant::now() + Duration::from_secs(5);
        b.record(t0, 3);
        b.record(t0, 4);
        assert_eq!(b.stamp_count(), 1);
        assert_eq!(b.recorded(), 7);
        b.record(t0 + MERGE_SLOT * 2, 1);
        assert_eq!(b.stamp_count(), 2, "a later slot gets its own stamp");
        // The merged units leave the minute window no sooner than the last of them.
        let later = t0 + MERGE_SLOT * 2;
        b.record(later + Duration::from_secs(3), 590);
        assert!(b.check(later + Duration::from_secs(4), 10).is_err(), "600 per minute: 7 + 1 + 590 + 10 > 600");
        assert!(b.check(t0 + Duration::from_secs(64), 10).is_ok(), "the first records left the window");
    }

    #[test]
    fn a_scroll_burst_does_not_grow_the_state_file_per_call() {
        let mut c = Counters::default();
        let t0 = Instant::now();
        for i in 0..50 {
            c.read_bucket(ReadKind::Excerpt).record(t0 + Duration::from_millis(i), 1);
        }
        let stamps = c.read_bucket(ReadKind::Excerpt).stamp_count();
        assert!(stamps <= 2, "{stamps} stamps for one burst");
        assert_eq!(c.read_bucket(ReadKind::Excerpt).recorded(), 50);
    }
}