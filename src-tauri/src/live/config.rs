//! Live settings in `live.json` (app data directory): destinations with server URL, name, preset
//! and output, and the video preset. Stream keys are never stored here; they live in the OS
//! keychain ([`super::keys`]). Everything read from disk or the webview is sanitised.

use std::fs;
use std::path::Path;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};

use super::keys::{self, SecretStore};
use super::rtmp;
use super::session::OutputFormat;
use super::LiveError;

pub const FILE_NAME: &str = "live.json";
const MAX_DESTINATIONS: usize = 16;
const MAX_NAME_CHARS: usize = 60;
const MAX_FILE_BYTES: u64 = 256 * 1024;
/// Settings commands run on blocking threads: one read-modify-write of the file at a time.
static FILE: Mutex<()> = Mutex::new(());

/// Platform presets of a destination (PLAN §8, §12 package J). Servers, limits and hints of each
/// platform live in `src/live/platforms.ts`, cited from the platforms' own documentation; Rust
/// knows the ids and the server of the default destination. A preset written by a newer version
/// reads as `custom` (the destination keeps its server URL).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Preset {
    Youtube,
    /// The 9:16 stream of a YouTube dual-format broadcast (Shorts feed).
    YoutubeShorts,
    Tiktok,
    Twitch,
    Facebook,
    Instagram,
    Kick,
    Linkedin,
    X,
    #[serde(other)]
    Custom,
}

impl Preset {
    pub const ALL: [Preset; 10] = [
        Preset::Youtube,
        Preset::YoutubeShorts,
        Preset::Tiktok,
        Preset::Twitch,
        Preset::Facebook,
        Preset::Instagram,
        Preset::Kick,
        Preset::Linkedin,
        Preset::X,
        Preset::Custom,
    ];

    /// Server URL of the default destination (YouTube's primary RTMPS ingest, the same as in
    /// `platforms.ts`); the Live Studio fills the others from `platforms.ts`.
    pub fn default_server(self) -> &'static str {
        match self {
            Preset::Youtube => "rtmps://a.rtmps.youtube.com/live2",
            _ => "",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Destination {
    pub id: String,
    pub name: String,
    pub preset: Preset,
    /// `rtmp://` or `rtmps://` URL without the key; may be empty until the user pastes one. A key
    /// pasted as part of the URL is moved to the keychain by [`sanitize`]/[`store`].
    pub server: String,
    pub output: OutputFormat,
    pub enabled: bool,
}

/// Encoder presets of the 16:9 output (PLAN §6.2 "Encoder settings").
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum VideoPreset {
    #[serde(rename = "720p30")]
    P720p30,
    #[serde(rename = "1080p30")]
    P1080p30,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveConfig {
    pub destinations: Vec<Destination>,
    pub video: VideoPreset,
}

impl Default for LiveConfig {
    fn default() -> Self {
        LiveConfig {
            destinations: vec![Destination {
                id: "youtube".into(),
                name: "YouTube".into(),
                preset: Preset::Youtube,
                server: Preset::Youtube.default_server().into(),
                output: OutputFormat::Landscape,
                enabled: true,
            }],
            video: VideoPreset::P720p30,
        }
    }
}

/// A destination id: `[a-z0-9-]`, 1–32 characters (also part of the keychain entry name).
pub fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 32 && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// A stream key found at the end of a server URL (`rtmp://host/app/<key>`).
pub struct UrlKey {
    pub destination: String,
    pub key: String,
}

impl std::fmt::Debug for UrlKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("UrlKey").field("destination", &self.destination).finish_non_exhaustive()
    }
}

/// Checks and normalises a configuration from the webview or from disk. A stream key pasted as
/// part of a server URL is cut off the URL and returned separately (for the keychain).
pub fn sanitize(mut cfg: LiveConfig) -> Result<(LiveConfig, Vec<UrlKey>), LiveError> {
    if cfg.destinations.len() > MAX_DESTINATIONS {
        return Err(LiveError::Config(format!("at most {MAX_DESTINATIONS} destinations")));
    }
    let mut seen = Vec::new();
    let mut found = Vec::new();
    for d in &mut cfg.destinations {
        if !valid_id(&d.id) || seen.contains(&d.id) {
            return Err(LiveError::Config("invalid or duplicate destination id".into()));
        }
        seen.push(d.id.clone());
        d.name = d.name.chars().filter(|c| !c.is_control()).take(MAX_NAME_CHARS).collect::<String>().trim().to_string();
        d.server = d.server.trim().to_string();
        if !d.server.is_empty() {
            let url = rtmp::split_server(&d.server)?;
            if let Some(key) = url.key {
                found.push(UrlKey { destination: d.id.clone(), key: keys::clean_key(&key)? });
            }
            d.server = url.base;
        }
    }
    Ok((cfg, found))
}

/// What reading `live.json` gave: the configuration (defaults when missing or broken) and keys
/// that an older file held inside server URLs.
fn read(dir: &Path) -> (LiveConfig, Vec<UrlKey>) {
    let path = dir.join(FILE_NAME);
    let Ok(bytes) = crate::fileio::read_capped(&path, MAX_FILE_BYTES) else { return (LiveConfig::default(), Vec::new()) };
    match serde_json::from_slice::<LiveConfig>(&bytes).map_err(|e| LiveError::Config(e.to_string())).and_then(sanitize) {
        Ok(read) => read,
        Err(e) => {
            log::warn!("live: {FILE_NAME} ignored: {e}");
            (LiveConfig::default(), Vec::new())
        }
    }
}

/// Moves keys an older `live.json` (`cfg`) held in server URLs into `secrets`, each bound to the
/// server it was in. A key already in the keychain wins (it was entered on purpose); the URL copy
/// is dropped.
fn move_file_keys(found: &[UrlKey], cfg: &LiveConfig, dir: &Path, secrets: &dyn SecretStore, identifier: &str) -> Result<(), LiveError> {
    for k in found {
        let Some(d) = cfg.destinations.iter().find(|d| d.id == k.destination) else { continue };
        // A keychain that cannot tell stops the move: the URL copy stays in the file.
        if keys::has_key(secrets, identifier, &k.destination)? {
            log::warn!("live: {FILE_NAME} had a key in the server URL of {}; the keychain already has one, which stays", k.destination);
        } else {
            keys::store_bound_key(secrets, dir, identifier, d, &k.key)?;
        }
    }
    Ok(())
}

/// Reads `live.json`; a missing or broken file gives the defaults. Keys found in server URLs
/// (written before URLs were checked for them) move to `secrets` and the file is rewritten
/// without them; if that fails they are left out of the result, the file stays as it is and
/// [`store`] refuses to overwrite it until they could be moved.
pub fn load(dir: &Path, secrets: &dyn SecretStore, identifier: &str) -> LiveConfig {
    let _lock = FILE.lock();
    load_locked(dir, secrets, identifier)
}

fn load_locked(dir: &Path, secrets: &dyn SecretStore, identifier: &str) -> LiveConfig {
    let (cfg, found) = read(dir);
    if !found.is_empty() {
        if let Err(e) = move_file_keys(&found, &cfg, dir, secrets, identifier).and_then(|()| save(dir, &cfg)) {
            log::warn!("live: moving stream keys out of {FILE_NAME} failed: {e}");
        }
    }
    cfg
}

/// Replaces the saved configuration with one from the Live Studio ([`store`]). Returns what was
/// saved before, what is saved now and the destinations whose key came from the server URL. Two
/// saves never mix: the second one compares with what the first one wrote.
pub fn replace(dir: &Path, cfg: LiveConfig, secrets: &dyn SecretStore, identifier: &str) -> Result<(LiveConfig, LiveConfig, Vec<String>), LiveError> {
    let _lock = FILE.lock();
    let previous = load_locked(dir, secrets, identifier);
    let (saved, moved) = store(dir, cfg, &previous, secrets, identifier)?;
    Ok((previous, saved, moved))
}

/// Saves a configuration from the Live Studio: sanitised, keys pasted into server URLs stored
/// in `secrets` and bound to those servers (before the file is written), the key of a destination
/// whose server endpoint or preset changed deleted ([`keys::follow_destination`]: it is entered
/// again for the new server), and the keys of destinations that `previous` had and `cfg` no
/// longer has deleted. Returns the saved configuration and the destinations whose key came from
/// the URL.
fn store(dir: &Path, cfg: LiveConfig, previous: &LiveConfig, secrets: &dyn SecretStore, identifier: &str) -> Result<(LiveConfig, Vec<String>), LiveError> {
    let (cfg, found) = sanitize(cfg)?;
    // Keys still in the file on disk (an earlier move failed) must reach the keychain before the
    // file is replaced, or they would be lost.
    let (on_disk, left) = read(dir);
    move_file_keys(&left, &on_disk, dir, secrets, identifier)?;
    for k in &found {
        if let Some(d) = cfg.destinations.iter().find(|d| d.id == k.destination) {
            keys::store_bound_key(secrets, dir, identifier, d, &k.key)?;
        }
    }
    // Before the file: a key that cannot be unbound from the old server keeps the old settings.
    for d in cfg.destinations.iter().filter(|d| !found.iter().any(|k| k.destination == d.id)) {
        if let Some(before) = previous.destinations.iter().find(|p| p.id == d.id) {
            keys::follow_destination(secrets, dir, identifier, before, d)?;
        }
    }
    save(dir, &cfg)?;
    for gone in previous.destinations.iter().filter(|p| !cfg.destinations.iter().any(|d| d.id == p.id)) {
        let result = match keys::delete_key(secrets, identifier, &gone.id) {
            Ok(()) => keys::forget_binding(dir, &gone.id),
            // The key stays, and so does what it was entered for: a destination added later under
            // this id with another server does not get it (`binding_holds` records `gone` if none).
            Err(e) => Err(keys::binding_holds(dir, gone).err().unwrap_or(e)),
        };
        if let Err(e) = result {
            log::warn!("live: stream key of removed destination {} not deleted: {e}", gone.id);
        }
    }
    Ok((cfg, found.into_iter().map(|k| k.destination).collect()))
}

/// Writes `live.json` atomically (temporary file, then rename).
pub fn save(dir: &Path, cfg: &LiveConfig) -> Result<(), LiveError> {
    fs::create_dir_all(dir)?;
    let path = dir.join(FILE_NAME);
    let tmp = path.with_extension("json.tmp");
    let bytes = serde_json::to_vec_pretty(cfg).map_err(|e| LiveError::Config(e.to_string()))?;
    fs::write(&tmp, bytes)?;
    fs::rename(&tmp, &path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dest(id: &str, server: &str) -> Destination {
        Destination { id: id.into(), name: "  Main\u{7}  ".into(), preset: Preset::Custom, server: server.into(), output: OutputFormat::Landscape, enabled: true }
    }

    #[test]
    fn presets_read_by_id_and_unknown_ones_as_custom() {
        for p in Preset::ALL {
            let text = serde_json::to_string(&p).unwrap();
            assert_eq!(serde_json::from_str::<Preset>(&text).unwrap(), p, "{text}");
        }
        assert_eq!(serde_json::to_string(&Preset::YoutubeShorts).unwrap(), "\"youtubeShorts\"");
        assert_eq!(serde_json::to_string(&Preset::Linkedin).unwrap(), "\"linkedin\"");
        assert_eq!(serde_json::from_str::<Preset>("\"vimeo\"").unwrap(), Preset::Custom, "a preset of a newer version");
        let mut file = serde_json::to_value(LiveConfig::default()).unwrap();
        file["destinations"][0]["preset"] = "someNewPlatform".into();
        let cfg: LiveConfig = serde_json::from_value(file).unwrap();
        assert_eq!((cfg.destinations[0].preset, cfg.destinations[0].server.as_str()), (Preset::Custom, "rtmps://a.rtmps.youtube.com/live2"));
    }

    #[test]
    fn defaults_have_youtube_over_rtmps() {
        let cfg = LiveConfig::default();
        assert_eq!(cfg.destinations[0].server, "rtmps://a.rtmps.youtube.com/live2");
        assert_eq!(cfg.video, VideoPreset::P720p30);
        assert_eq!(Preset::Tiktok.default_server(), "");
    }

    #[test]
    fn sanitize_cleans_names_and_checks_ids_and_servers() {
        let (cfg, found) = sanitize(LiveConfig { destinations: vec![dest("a-1", " rtmp://host/app "), dest("tiktok", "")], video: VideoPreset::P1080p30 }).unwrap();
        assert!(found.is_empty());
        assert_eq!(cfg.destinations[0].name, "Main");
        assert_eq!(cfg.destinations[0].server, "rtmp://host/app");
        for bad in [vec![dest("A", "")], vec![dest("a", ""), dest("a", "")], vec![dest("a", "http://x/y")], vec![dest(&"x".repeat(33), "")]] {
            assert!(sanitize(LiveConfig { destinations: bad, video: VideoPreset::P720p30 }).is_err());
        }
        let many = (0..17).map(|i| dest(&format!("d{i}"), "")).collect();
        assert!(sanitize(LiveConfig { destinations: many, video: VideoPreset::P720p30 }).is_err());
    }

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("sstudio-live-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn save_and_load_round_trip_and_broken_files_fall_back() {
        let dir = temp_dir("rt");
        let secrets = keys::MemoryStore::default();
        assert_eq!(load(&dir, &secrets, "app"), LiveConfig::default());
        let cfg = LiveConfig { destinations: vec![dest("x", "rtmps://a.rtmps.youtube.com/live2")], video: VideoPreset::P1080p30 };
        let (cfg, _) = sanitize(cfg).unwrap();
        save(&dir, &cfg).unwrap();
        assert_eq!(load(&dir, &secrets, "app"), cfg);
        let text = fs::read_to_string(dir.join(FILE_NAME)).unwrap();
        assert!(text.contains("\"1080p30\"") && !text.to_lowercase().contains("key"), "{text}");
        fs::write(dir.join(FILE_NAME), b"{ not json").unwrap();
        assert_eq!(load(&dir, &secrets, "app"), LiveConfig::default());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_key_pasted_into_the_server_url_goes_to_the_keychain_only() {
        let dir = temp_dir("urlkey");
        let secrets = keys::MemoryStore::default();
        let previous = LiveConfig::default();
        let cfg = LiveConfig { destinations: vec![dest("youtube", "rtmp://a.rtmp.youtube.com/live2/abcd-efgh-ijkl")], video: VideoPreset::P720p30 };
        let (saved, moved) = store(&dir, cfg, &previous, &secrets, "app").unwrap();
        assert_eq!(moved, vec!["youtube".to_string()]);
        assert_eq!(saved.destinations[0].server, "rtmp://a.rtmp.youtube.com/live2");
        assert_eq!(keys::load_key(&secrets, "app", "youtube").unwrap().as_deref(), Some("abcd-efgh-ijkl"));
        let text = fs::read_to_string(dir.join(FILE_NAME)).unwrap();
        assert!(!text.contains("abcd-efgh-ijkl"), "{text}");
        assert_eq!(load(&dir, &secrets, "app"), saved);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_old_file_with_a_key_in_the_url_is_migrated_on_load() {
        let dir = temp_dir("migrate");
        fs::create_dir_all(&dir).unwrap();
        let old = LiveConfig { destinations: vec![dest("yt", "rtmps://a.rtmps.youtube.com/live2/old-key-123")], video: VideoPreset::P720p30 };
        fs::write(dir.join(FILE_NAME), serde_json::to_vec(&old).unwrap()).unwrap();
        let secrets = keys::MemoryStore::default();
        let cfg = load(&dir, &secrets, "app");
        assert_eq!(cfg.destinations[0].server, "rtmps://a.rtmps.youtube.com/live2");
        assert_eq!(keys::load_key(&secrets, "app", "yt").unwrap().as_deref(), Some("old-key-123"));
        assert!(!fs::read_to_string(dir.join(FILE_NAME)).unwrap().contains("old-key-123"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn migration_never_replaces_a_key_already_in_the_keychain() {
        let dir = temp_dir("keep");
        fs::create_dir_all(&dir).unwrap();
        let old = LiveConfig { destinations: vec![dest("yt", "rtmp://h/app/url-key")], video: VideoPreset::P720p30 };
        fs::write(dir.join(FILE_NAME), serde_json::to_vec(&old).unwrap()).unwrap();
        let secrets = keys::MemoryStore::default();
        keys::store_key(&secrets, "app", "yt", "entered-key").unwrap();
        assert_eq!(load(&dir, &secrets, "app").destinations[0].server, "rtmp://h/app");
        assert_eq!(keys::load_key(&secrets, "app", "yt").unwrap().as_deref(), Some("entered-key"));
        assert!(!fs::read_to_string(dir.join(FILE_NAME)).unwrap().contains("url-key"));
        let _ = fs::remove_dir_all(&dir);
    }

    /// A keychain that refuses to store (locked).
    struct Refusing;
    impl SecretStore for Refusing {
        fn get(&self, _: &str) -> Result<Option<String>, LiveError> {
            Ok(None)
        }
        fn set(&self, _: &str, _: &str) -> Result<(), LiveError> {
            Err(LiveError::Keychain("locked".into()))
        }
        fn delete(&self, _: &str) -> Result<(), LiveError> {
            Ok(())
        }
    }

    #[test]
    fn a_key_that_could_not_be_moved_is_not_overwritten_by_a_save() {
        let dir = temp_dir("locked");
        fs::create_dir_all(&dir).unwrap();
        let old = LiveConfig { destinations: vec![dest("yt", "rtmp://h/app/only-copy")], video: VideoPreset::P720p30 };
        fs::write(dir.join(FILE_NAME), serde_json::to_vec(&old).unwrap()).unwrap();
        let shown = load(&dir, &Refusing, "app");
        assert_eq!(shown.destinations[0].server, "rtmp://h/app", "the key is never handed to the UI");
        assert!(store(&dir, shown.clone(), &shown, &Refusing, "app").is_err());
        assert!(fs::read_to_string(dir.join(FILE_NAME)).unwrap().contains("only-copy"), "the only copy survives");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn removing_a_destination_deletes_its_key() {
        let dir = temp_dir("remove");
        let secrets = keys::MemoryStore::default();
        let previous = LiveConfig { destinations: vec![dest("a", ""), dest("b", "")], video: VideoPreset::P720p30 };
        keys::store_key(&secrets, "app", "a", "key-a").unwrap();
        keys::store_key(&secrets, "app", "b", "key-b").unwrap();
        let next = LiveConfig { destinations: vec![dest("a", "")], video: VideoPreset::P720p30 };
        store(&dir, next, &previous, &secrets, "app").unwrap();
        assert!(keys::has_key(&secrets, "app", "a").unwrap());
        assert!(!keys::has_key(&secrets, "app", "b").unwrap());
        let _ = fs::remove_dir_all(&dir);
    }

    fn youtube(server: &str) -> LiveConfig {
        LiveConfig { destinations: vec![Destination { preset: Preset::Youtube, ..dest("youtube", server) }], video: VideoPreset::P720p30 }
    }

    /// QA1 L4: a key entered for YouTube's server never follows the destination to another host.
    #[test]
    fn a_key_stays_with_the_server_it_was_entered_for() {
        let dir = temp_dir("bind");
        let secrets = keys::MemoryStore::default();
        let yt = youtube("rtmps://a.rtmps.youtube.com/live2");
        save(&dir, &yt).unwrap();
        keys::store_bound_key(&secrets, &dir, "app", &yt.destinations[0], "yt-key").unwrap();
        // Same endpoint (the name, output or path changed): the key stays.
        let mut renamed = yt.clone();
        renamed.destinations[0].name = "Main channel".into();
        renamed.destinations[0].server = "rtmps://A.rtmps.youtube.com:443/live2/".into();
        let (renamed, _) = store(&dir, renamed, &yt, &secrets, "app").unwrap();
        assert!(keys::has_key(&secrets, "app", "youtube").unwrap());
        assert!(keys::binding_holds(&dir, &renamed.destinations[0]).unwrap());
        // Another host: the key is deleted, so the settings ask for it again.
        let evil = youtube("rtmp://ingest.example.net/live");
        let (evil, _) = store(&dir, evil, &renamed, &secrets, "app").unwrap();
        assert!(!keys::has_key(&secrets, "app", "youtube").unwrap());
        assert!(keys::binding_holds(&dir, &evil.destinations[0]).unwrap(), "no key and no record left: a new key binds to the new host");
        // Another preset on the same server needs the key again too.
        keys::store_bound_key(&secrets, &dir, "app", &yt.destinations[0], "yt-key").unwrap();
        let mut custom = yt.clone();
        custom.destinations[0].preset = Preset::Custom;
        store(&dir, custom, &yt, &secrets, "app").unwrap();
        assert!(!keys::has_key(&secrets, "app", "youtube").unwrap());
        let _ = fs::remove_dir_all(&dir);
    }

    /// Audit B6: the panel offers the key field of a destination that has no server yet.
    #[test]
    fn a_key_entered_before_the_server_binds_to_the_first_one_saved() {
        let dir = temp_dir("bind-first");
        let secrets = keys::MemoryStore::default();
        let custom = |server: &str| LiveConfig { destinations: vec![dest("custom", server)], video: VideoPreset::P720p30 };
        let has = || keys::has_key(&secrets, "app", "custom").unwrap();
        let empty = custom("");
        save(&dir, &empty).unwrap();
        keys::store_bound_key(&secrets, &dir, "app", &empty.destinations[0], "first-key").unwrap();
        let (first, _) = store(&dir, custom("rtmp://one.example.net/live"), &empty, &secrets, "app").unwrap();
        assert!(has(), "the server typed after the key keeps it");
        assert!(keys::binding_holds(&dir, &first.destinations[0]).unwrap());
        assert!(!keys::binding_holds(&dir, &custom("rtmp://two.example.net/live").destinations[0]).unwrap(), "bound to the first server only");
        // From here on as before: another server, or none, needs the key again.
        store(&dir, custom("rtmp://two.example.net/live"), &first, &secrets, "app").unwrap();
        assert!(!has());
        keys::store_bound_key(&secrets, &dir, "app", &first.destinations[0], "first-key").unwrap();
        let (cleared, _) = store(&dir, empty.clone(), &first, &secrets, "app").unwrap();
        assert!(!has(), "clearing the server never frees a bound key for the next one");
        // Another platform is not the destination the key was entered for.
        keys::store_bound_key(&secrets, &dir, "app", &cleared.destinations[0], "first-key").unwrap();
        store(&dir, youtube_as("custom"), &cleared, &secrets, "app").unwrap();
        assert!(!has());
        // A key from before bindings (no record): kept, and bound to that server on the first read.
        keys::store_key(&secrets, "app", "custom", "old-key").unwrap();
        let (first, _) = store(&dir, custom("rtmp://one.example.net/live"), &empty, &secrets, "app").unwrap();
        assert!(has());
        store(&dir, custom("rtmp://two.example.net/live"), &first, &secrets, "app").unwrap();
        assert!(!has());
        let _ = fs::remove_dir_all(&dir);
    }

    fn youtube_as(id: &str) -> LiveConfig {
        let mut cfg = youtube("rtmps://a.rtmps.youtube.com/live2");
        cfg.destinations[0].id = id.into();
        cfg
    }

    /// Audit B9: saves run on blocking threads; each one compares with what the one before wrote.
    #[test]
    fn saves_at_the_same_time_run_one_after_the_other() {
        let dir = temp_dir("queue");
        let secrets = keys::MemoryStore::default();
        let named = |name: String| LiveConfig { destinations: vec![Destination { name, ..dest("x", "") }], video: VideoPreset::P720p30 };
        let name = |cfg: &LiveConfig| cfg.destinations[0].name.clone();
        replace(&dir, named("start".into()), &secrets, "app").unwrap();
        let steps = std::thread::scope(|s| {
            let (dir, secrets) = (&dir, &secrets);
            let threads: Vec<_> = (0..4)
                .map(|t| {
                    s.spawn(move || {
                        let save = |i| {
                            let (before, after, _) = replace(dir, named(format!("{t}-{i}")), secrets, "app").expect("no save fails because of another");
                            (name(&before), name(&after))
                        };
                        (0..25).map(save).collect::<Vec<_>>()
                    })
                })
                .collect();
            threads.into_iter().flat_map(|t| t.join().unwrap()).collect::<std::collections::HashMap<_, _>>()
        });
        assert_eq!(steps.len(), 100, "no save was compared with the same state as another one");
        let mut at = "start".to_string();
        for _ in 0..100 {
            at = steps[&at].clone();
        }
        assert_eq!(name(&load(&dir, &secrets, "app")), at, "the last save is on disk");
        let _ = fs::remove_dir_all(&dir);
    }

    /// A key stored before bindings existed counts as entered for the server the destination had.
    #[test]
    fn a_key_from_before_bindings_is_bound_to_its_server_on_first_read() {
        let dir = temp_dir("legacy");
        let secrets = keys::MemoryStore::default();
        let yt = youtube("rtmps://a.rtmps.youtube.com/live2");
        save(&dir, &yt).unwrap();
        keys::store_key(&secrets, "app", "youtube", "old-key").unwrap();
        assert!(keys::binding_holds(&dir, &yt.destinations[0]).unwrap(), "first read binds it");
        assert!(fs::read_to_string(dir.join(keys::BINDINGS_FILE)).unwrap().contains("rtmps://a.rtmps.youtube.com:443"));
        assert!(!keys::binding_holds(&dir, &youtube("rtmp://ingest.example.net/live").destinations[0]).unwrap());
        // Without a record yet, a save that moves the server still compares with the old one.
        fs::remove_file(dir.join(keys::BINDINGS_FILE)).unwrap();
        store(&dir, youtube("rtmp://ingest.example.net/live"), &yt, &secrets, "app").unwrap();
        assert!(!keys::has_key(&secrets, "app", "youtube").unwrap());
        let _ = fs::remove_dir_all(&dir);
    }

    /// A keychain that stores but refuses to delete.
    #[derive(Default)]
    struct Undeletable(keys::MemoryStore);
    impl SecretStore for Undeletable {
        fn get(&self, service: &str) -> Result<Option<String>, LiveError> {
            self.0.get(service)
        }
        fn set(&self, service: &str, secret: &str) -> Result<(), LiveError> {
            self.0.set(service, secret)
        }
        fn delete(&self, _: &str) -> Result<(), LiveError> {
            Err(LiveError::Keychain("locked".into()))
        }
    }

    #[test]
    fn a_key_that_could_not_be_deleted_is_still_refused_for_the_new_server() {
        let dir = temp_dir("undeletable");
        let secrets = Undeletable::default();
        let yt = youtube("rtmps://a.rtmps.youtube.com/live2");
        save(&dir, &yt).unwrap();
        keys::store_key(&secrets, "app", "youtube", "old-key").unwrap();
        let (evil, _) = store(&dir, youtube("rtmp://ingest.example.net/live"), &yt, &secrets, "app").unwrap();
        assert!(keys::has_key(&secrets, "app", "youtube").unwrap(), "the keychain kept it");
        assert!(!keys::binding_holds(&dir, &evil.destinations[0]).unwrap(), "but it is bound to YouTube's server");
        assert!(keys::binding_holds(&dir, &yt.destinations[0]).unwrap());
        let _ = fs::remove_dir_all(&dir);
    }

    /// A removed destination whose key the keychain would not delete: added again under the same
    /// id with another server, it does not get the old key.
    #[test]
    fn a_key_left_behind_by_a_removed_destination_stays_with_its_server() {
        let dir = temp_dir("undeletable-removed");
        let secrets = Undeletable::default();
        let yt = youtube("rtmps://a.rtmps.youtube.com/live2");
        save(&dir, &yt).unwrap();
        keys::store_key(&secrets, "app", "youtube", "old-key").unwrap();
        let empty = LiveConfig { destinations: Vec::new(), ..yt.clone() };
        let (none, _) = store(&dir, empty, &yt, &secrets, "app").unwrap();
        assert!(keys::has_key(&secrets, "app", "youtube").unwrap(), "the keychain kept it");
        let (evil, _) = store(&dir, youtube("rtmp://ingest.example.net/live"), &none, &secrets, "app").unwrap();
        assert!(!keys::binding_holds(&dir, &evil.destinations[0]).unwrap(), "the key stays bound to YouTube's server");
        let _ = fs::remove_dir_all(&dir);
    }
}
