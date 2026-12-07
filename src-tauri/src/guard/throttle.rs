//! Mengen- und Lesebremse: gleitende Zeitfenster über einer monotonen Uhr (`Instant`), dazu eine
//! HMAC-gesicherte Ablage im App-Datenordner, damit ein Neustart die Bremse nicht löst.
//!
//! Im Speicher zählt nur die monotone Uhr: Wer während des Laufs die Systemuhr verstellt, ändert
//! nichts. Für die Ablage werden die Zeitpunkte in Systemzeit umgerechnet; beim Laden zählen
//! Zeitpunkte in der Zukunft (Uhr zurückgestellt) als „jetzt“ und damit noch ein volles Fenster.
//!
//! **Manipulation** (falsche Prüfsumme, unlesbare Datei) setzt alle Zähler auf den strengsten
//! Zustand: Jedes Fenster ist voll, bis die längste Spanne abgelaufen ist. Gespeichert werden nur
//! Zeitpunkte und Mengen, nie Text.

use std::collections::{BTreeMap, VecDeque};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::ReadKind;

/// Ein Zeitfenster: höchstens `limit` Einheiten in `span`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Window {
    pub span: Duration,
    pub limit: u32,
}

const MINUTE: Duration = Duration::from_secs(60);
const HOUR: Duration = Duration::from_secs(3600);

/// Grenzen der Lesebremse je Art (deutlich über menschlichem Lesetempo).
pub fn read_windows(kind: ReadKind) -> [Window; 2] {
    match kind {
        ReadKind::WorkSection => [Window { span: MINUTE, limit: 40 }, Window { span: HOUR, limit: 600 }],
        ReadKind::RntChapter => [Window { span: MINUTE, limit: 40 }, Window { span: HOUR, limit: 600 }],
        ReadKind::Apparatus => [Window { span: MINUTE, limit: 120 }, Window { span: HOUR, limit: 1800 }],
        ReadKind::Excerpt => [Window { span: MINUTE, limit: 600 }, Window { span: HOUR, limit: 6000 }],
    }
}

/// Mengenbremse der Exporte: höchstens 40 Einheiten (je 600 Zeichen) in einer Stunde, wie die App.
pub const EXPORT_WINDOWS: [Window; 1] = [Window { span: HOUR, limit: 40 }];

/// Zähler einer Art: Zeitpunkte mit Mengen, aufsteigend.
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

    /// Ob `units` weitere Einheiten jetzt passen; sonst die Wartezeit bis dahin.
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
            // Frei wird es, sobald genug Einheiten aus dem Fenster gefallen sind.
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

    /// Zählt `units` Einheiten zum Zeitpunkt `now`.
    pub fn record(&mut self, now: Instant, units: u32) {
        let cap = self.windows.iter().map(|w| w.limit).max().unwrap_or(1);
        self.stamps.push_back((now, units.clamp(1, cap)));
    }

    /// Strengster Zustand: jedes Fenster voll ab `now`.
    pub fn saturate(&mut self, now: Instant) {
        let cap = self.windows.iter().map(|w| w.limit).max().unwrap_or(1);
        self.stamps.clear();
        self.stamps.push_back((now, cap));
    }
}

/// Alle Zähler: je Leseart einer und einer für Exporte.
#[derive(Debug, Clone)]
pub struct Counters {
    pub read: BTreeMap<&'static str, Bucket>,
    pub export: Bucket,
}

pub fn kind_key(kind: ReadKind) -> &'static str {
    match kind {
        ReadKind::WorkSection => "workSection",
        ReadKind::RntChapter => "rntChapter",
        ReadKind::Apparatus => "apparatus",
        ReadKind::Excerpt => "excerpt",
    }
}

const READ_KINDS: [ReadKind; 4] = [ReadKind::WorkSection, ReadKind::RntChapter, ReadKind::Apparatus, ReadKind::Excerpt];
const EXPORT_KEY: &str = "export";

impl Default for Counters {
    fn default() -> Self {
        Counters {
            read: READ_KINDS.iter().map(|&k| (kind_key(k), Bucket::new(&read_windows(k)))).collect(),
            export: Bucket::new(&EXPORT_WINDOWS),
        }
    }
}

impl Counters {
    pub fn read_bucket(&mut self, kind: ReadKind) -> &mut Bucket {
        self.read.get_mut(kind_key(kind)).expect("alle Arten angelegt")
    }

    pub fn saturate(&mut self, now: Instant) {
        for b in self.read.values_mut() {
            b.saturate(now);
        }
        self.export.saturate(now);
    }

    fn buckets(&self) -> impl Iterator<Item = (&'static str, &Bucket)> {
        self.read.iter().map(|(k, b)| (*k, b)).chain(std::iter::once((EXPORT_KEY, &self.export)))
    }

    fn bucket_mut(&mut self, key: &str) -> Option<&mut Bucket> {
        if key == EXPORT_KEY {
            Some(&mut self.export)
        } else {
            self.read.get_mut(key)
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Ablage

type HmacSha256 = Hmac<Sha256>;

/// Inhalt der Ablage: je Zähler Paare (Unix-Millisekunden, Einheiten).
#[derive(Serialize, Deserialize, Default)]
struct Payload {
    v: u32,
    buckets: BTreeMap<String, Vec<(u64, u32)>>,
}

/// Die Datei: Kennung des Pakets (um Schlüsselwechsel nach einem Update zu erkennen), Nutzlast als
/// Zeichenkette, HMAC-SHA-256 darüber.
#[derive(Serialize, Deserialize)]
struct Envelope {
    build: String,
    payload: String,
    mac: String,
}

/// Wie die Ablage gelesen wurde.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LoadOutcome {
    /// Keine Datei oder Datei eines anderen Pakets: frische Zähler.
    Fresh,
    /// Datei geprüft und übernommen.
    Restored,
    /// Prüfsumme falsch oder Datei unlesbar: strengster Zustand.
    Tampered,
}

/// Schlüssel und Ort der Ablage.
pub struct Store {
    pub path: PathBuf,
    key: [u8; 32],
    build: String,
}

fn unix_ms(t: SystemTime) -> u64 {
    t.duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

impl Store {
    pub fn new(path: PathBuf, key: [u8; 32], build_id: &str) -> Store {
        let fp = Sha256::digest(build_id.as_bytes());
        Store { path, key, build: hex::encode(&fp[..8]) }
    }

    fn mac(&self, payload: &str) -> String {
        let mut m = <HmacSha256 as Mac>::new_from_slice(&self.key).expect("HMAC nimmt jede Schlüssellänge");
        m.update(self.build.as_bytes());
        m.update(&[0]);
        m.update(payload.as_bytes());
        hex::encode(m.finalize().into_bytes())
    }

    /// Schreibt die Zähler (atomar über eine temporäre Datei).
    pub fn save(&self, counters: &Counters, now: Instant, wall: SystemTime) -> std::io::Result<()> {
        let now_ms = unix_ms(wall);
        let mut payload = Payload { v: 1, buckets: BTreeMap::new() };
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
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let tmp = self.path.with_extension("tmp");
        std::fs::write(&tmp, text)?;
        std::fs::rename(&tmp, &self.path)
    }

    /// Liest die Zähler in `counters` ein (dort bereits Gezähltes bleibt).
    pub fn load(&self, counters: &mut Counters, now: Instant, wall: SystemTime) -> LoadOutcome {
        let text = match std::fs::read_to_string(&self.path) {
            Ok(t) => t,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return LoadOutcome::Fresh,
            Err(_) => {
                counters.saturate(now);
                return LoadOutcome::Tampered;
            }
        };
        let Ok(env) = serde_json::from_str::<Envelope>(&text) else {
            counters.saturate(now);
            return LoadOutcome::Tampered;
        };
        if env.build != self.build {
            // Anderes Inhaltspaket (Update): anderer Schlüssel, Prüfung unmöglich. Gewinnt nichts
            // gegenüber Löschen der Datei, darum kein Strafzustand.
            return LoadOutcome::Fresh;
        }
        let expected = self.mac(&env.payload);
        let equal = expected.len() == env.mac.len()
            && expected.bytes().zip(env.mac.bytes()).fold(0u8, |acc, (a, b)| acc | (a ^ b)) == 0;
        if !equal {
            counters.saturate(now);
            return LoadOutcome::Tampered;
        }
        let Ok(payload) = serde_json::from_str::<Payload>(&env.payload) else {
            counters.saturate(now);
            return LoadOutcome::Tampered;
        };
        let now_ms = unix_ms(wall);
        for (key, stamps) in payload.buckets {
            let Some(bucket) = counters.bucket_mut(&key) else { continue };
            let keep = bucket.longest();
            for (ms, units) in stamps {
                // Zukunft (Uhr zurückgestellt) zählt als jetzt.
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

/// Schlüssel der Ablage: aus dem Inhaltsmaterial abgeleitet (wie ein Dateischlüssel), ohne Material
/// ein fester Wert (dann gibt es ohnehin keine geschützten Inhalte).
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
        let mut b = Bucket::new(&read_windows(ReadKind::WorkSection));
        let t0 = Instant::now();
        for i in 0..40 {
            assert!(b.check(t0 + Duration::from_millis(i * 10), 1).is_ok());
            b.record(t0 + Duration::from_millis(i * 10), 1);
        }
        let wait = b.check(t0 + Duration::from_secs(1), 1).unwrap_err();
        assert!(wait <= Duration::from_secs(60) && wait >= Duration::from_secs(58), "{wait:?}");
        assert!(b.check(t0 + Duration::from_secs(61), 1).is_ok());
    }

    #[test]
    fn hour_window_blocks_steady_scraping() {
        let mut b = Bucket::new(&read_windows(ReadKind::WorkSection));
        let t0 = Instant::now();
        // 30 je Minute bleibt unter der Minutengrenze, erreicht aber nach 20 Minuten die Stundengrenze.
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
        // Nach einer Stunde ab dem ersten Zeitpunkt wird es frei.
        assert!(b.check(t0 + HOUR + Duration::from_secs(1), 1).is_ok());
    }

    #[test]
    fn export_window_counts_units() {
        let mut b = Bucket::new(&EXPORT_WINDOWS);
        let t0 = Instant::now();
        b.record(t0, 38);
        assert!(b.check(t0, 2).is_ok());
        assert!(b.check(t0, 3).is_err());
        // Mehr als die Grenze in einer Aktion zählt als volle Grenze, nicht als Dauersperre.
        let mut fresh = Bucket::new(&EXPORT_WINDOWS);
        assert!(fresh.check(t0, 500).is_ok());
    }

    #[test]
    fn persists_and_restores_across_restart() {
        let dir = tmpdir("restore");
        let store = Store::new(state_path(&dir), [3; 32], "b1");
        let now = Instant::now();
        let wall = SystemTime::now();
        let mut c = Counters::default();
        c.export.record(now, 40);
        store.save(&c, now, wall).unwrap();

        let mut c2 = Counters::default();
        assert_eq!(store.load(&mut c2, now, wall), LoadOutcome::Restored);
        assert!(c2.export.check(now, 1).is_err());
        // Eine Stunde später (Systemzeit) ist alles abgelaufen.
        let mut c3 = Counters::default();
        store.load(&mut c3, now, wall + HOUR + Duration::from_secs(1));
        assert!(c3.export.check(now, 1).is_ok());
    }

    #[test]
    fn clock_set_back_does_not_release() {
        let dir = tmpdir("clock");
        let store = Store::new(state_path(&dir), [3; 32], "b1");
        let now = Instant::now();
        let wall = SystemTime::now();
        let mut c = Counters::default();
        c.export.record(now, 40);
        store.save(&c, now, wall).unwrap();
        let mut c2 = Counters::default();
        store.load(&mut c2, now, wall - Duration::from_secs(5 * 3600));
        assert!(c2.export.check(now, 1).is_err());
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
        // Zähler herausnehmen, Prüfsumme bleibt alt.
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

        // Unlesbarer Müll ebenso.
        std::fs::write(&store.path, "kaputt").unwrap();
        let mut c3 = Counters::default();
        assert_eq!(store.load(&mut c3, now, wall), LoadOutcome::Tampered);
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
}
