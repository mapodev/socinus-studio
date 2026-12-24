//! Stream keys in the OS keychain (PLAN §6.3): one entry per destination, service
//! `<identifier>.live.<destination-id>`, account `stream-key`. Keys are written from the Live
//! Studio once and read only by Rust when connecting; no command returns them.
//!
//! macOS ties an entry to the build that wrote it: another build (every update, every debug
//! build) that reads the secret makes the system ask the user. So the settings only check that an
//! entry exists (its attributes, which never ask; `SecretStore::exists`), and only going live reads
//! the secret. A refused or cancelled read is an error of its own (`get` gives `Err`), not "no key".

use std::collections::HashMap;
use std::path::Path;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};

use super::config::{valid_id, Destination, Preset};
use super::rtmp;
use super::LiveError;

const ACCOUNT: &str = "stream-key";
const MAX_KEY_CHARS: usize = 512;

/// Where secrets are kept: the OS keychain, or memory in tests.
pub trait SecretStore: Send + Sync {
    /// The secret; `Ok(None)` when none is stored, `Err` when the keychain did not give it
    /// (access refused, its dialog cancelled, locked).
    fn get(&self, service: &str) -> Result<Option<String>, LiveError>;
    fn set(&self, service: &str, secret: &str) -> Result<(), LiveError>;
    fn delete(&self, service: &str) -> Result<(), LiveError>;
    /// Whether a non-empty secret is stored. Stores that can tell without reading the secret
    /// (macOS) do so: reading it may make the system ask the user.
    fn exists(&self, service: &str) -> Result<bool, LiveError> {
        Ok(self.get(service)?.is_some_and(|k| !k.is_empty()))
    }
}

/// The keychain service of a destination of the app with identifier `identifier`.
pub fn service(identifier: &str, destination: &str) -> Result<String, LiveError> {
    if !valid_id(destination) {
        return Err(LiveError::Config("invalid destination id".into()));
    }
    let identifier = if identifier.is_empty() { "de.mapodev.socinusstudio" } else { identifier };
    Ok(format!("{identifier}.live.{destination}"))
}

/// Checks a stream key as typed or pasted (surrounding spaces are removed).
pub fn clean_key(key: &str) -> Result<String, LiveError> {
    let key = key.trim();
    if key.is_empty() || key.chars().count() > MAX_KEY_CHARS || key.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(LiveError::Config("invalid stream key".into()));
    }
    Ok(key.to_string())
}

/// The OS keychain through `keyring` (Keychain, Credential Manager, Secret Service).
pub struct Keychain;

#[cfg(any(target_os = "macos", windows, target_os = "linux"))]
impl SecretStore for Keychain {
    fn get(&self, service: &str) -> Result<Option<String>, LiveError> {
        #[cfg(debug_assertions)]
        if let Some(e) = std::env::var_os("SOZZINI_QA_DIR").and_then(|d| qa_refusal(std::path::Path::new(&d))) {
            return Err(e);
        }
        match keyring::Entry::new(service, ACCOUNT).and_then(|e| e.get_password()) {
            Ok(k) => Ok(Some(k)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(LiveError::Keychain(e.to_string())),
        }
    }

    /// macOS: a search for the entry's attributes; unlike reading the secret it never asks the
    /// user, also for an entry another build wrote. Elsewhere the secret is read (Windows and the
    /// Secret Service do not ask).
    #[cfg(target_os = "macos")]
    fn exists(&self, service: &str) -> Result<bool, LiveError> {
        use security_framework::item::{ItemClass, ItemSearchOptions, Limit};
        const ERR_SEC_ITEM_NOT_FOUND: i32 = -25300;
        let found = ItemSearchOptions::new().class(ItemClass::generic_password()).service(service).account(ACCOUNT).load_attributes(true).limit(Limit::Max(1)).search();
        match found {
            Ok(items) => Ok(!items.is_empty()),
            Err(e) if e.code() == ERR_SEC_ITEM_NOT_FOUND => Ok(false),
            Err(e) => Err(LiveError::Keychain(e.to_string())),
        }
    }

    fn set(&self, service: &str, secret: &str) -> Result<(), LiveError> {
        keyring::Entry::new(service, ACCOUNT).and_then(|e| e.set_password(secret)).map_err(|e| LiveError::Keychain(e.to_string()))
    }

    fn delete(&self, service: &str) -> Result<(), LiveError> {
        match keyring::Entry::new(service, ACCOUNT).and_then(|e| e.delete_credential()) {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(LiveError::Keychain(e.to_string())),
        }
    }
}

#[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
impl SecretStore for Keychain {
    fn get(&self, _service: &str) -> Result<Option<String>, LiveError> {
        Ok(None)
    }
    fn set(&self, _service: &str, _secret: &str) -> Result<(), LiveError> {
        Err(LiveError::Keychain("no keychain on this system".into()))
    }
    fn delete(&self, _service: &str) -> Result<(), LiveError> {
        Ok(())
    }
}

/// Secrets in memory (tests).
#[derive(Default)]
pub struct MemoryStore(Mutex<HashMap<String, String>>);

impl SecretStore for MemoryStore {
    fn get(&self, service: &str) -> Result<Option<String>, LiveError> {
        Ok(self.0.lock().get(service).cloned())
    }
    fn set(&self, service: &str, secret: &str) -> Result<(), LiveError> {
        self.0.lock().insert(service.to_string(), secret.to_string());
        Ok(())
    }
    fn delete(&self, service: &str) -> Result<(), LiveError> {
        self.0.lock().remove(service);
        Ok(())
    }
}

/// Stores the key of `destination`.
pub fn store_key(store: &dyn SecretStore, identifier: &str, destination: &str, key: &str) -> Result<(), LiveError> {
    store.set(&service(identifier, destination)?, &clean_key(key)?)
}

/// Removes the key of `destination` (nothing stored is fine).
pub fn delete_key(store: &dyn SecretStore, identifier: &str, destination: &str) -> Result<(), LiveError> {
    store.delete(&service(identifier, destination)?)
}

/// The key of `destination`, for connecting only: `Ok(None)` when none is stored, `Err` when the
/// keychain did not give it (refused, cancelled, locked).
pub fn load_key(store: &dyn SecretStore, identifier: &str, destination: &str) -> Result<Option<String>, LiveError> {
    store.get(&service(identifier, destination)?)
}

/// Whether a key is stored (what the UI may know about it). On macOS only the entry's attributes
/// are looked at (`Keychain::exists`): `keyring` 3.6 has no such check (its `get_attributes`
/// reads the secret first), so this goes to the Security framework directly. Elsewhere the secret
/// is read and dropped at once; only the yes/no leaves this function.
pub fn has_key(store: &dyn SecretStore, identifier: &str, destination: &str) -> Result<bool, LiveError> {
    store.exists(&service(identifier, destination)?)
}

/// File in the app data directory that says what each stored key was entered for
/// ([`KeyBinding`]). Not secret (the servers are in `live.json` too) and written only here: the
/// webview changes `live.json` through `live_settings_set`, never this file.
pub const BINDINGS_FILE: &str = "live-keys.json";
const MAX_BINDINGS_BYTES: u64 = 64 * 1024;
/// Settings, key entry and connecting run on blocking threads: one read-modify-write at a time.
static BINDINGS: Mutex<()> = Mutex::new(());

/// What a stored key was entered for: the endpoint of its destination's server URL
/// (`rtmp[s]://host:port`, empty without a server) and the platform preset. A key is sent only to
/// the endpoint it was entered for, so pointing a destination at another server (the user, or a
/// Live Studio page that calls `live_settings_set`) never carries its key along: a changed server
/// or preset needs the key entered again.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KeyBinding {
    pub endpoint: String,
    pub preset: Preset,
}

impl KeyBinding {
    pub fn of(d: &Destination) -> KeyBinding {
        // Host names are case-insensitive; `rtmp[s]` URLs keep the case as typed.
        let endpoint = rtmp::split_server(&d.server).map(|u| format!("{}://{}:{}", if u.tls { "rtmps" } else { "rtmp" }, u.host.to_ascii_lowercase(), u.port)).unwrap_or_default();
        KeyBinding { endpoint, preset: d.preset }
    }
}

/// The bindings on disk; a missing or broken file gives none (keys then count as entered for
/// their destination as it is: [`binding_holds`]).
fn read_bindings(dir: &Path) -> HashMap<String, KeyBinding> {
    let Ok(bytes) = crate::fileio::read_capped(&dir.join(BINDINGS_FILE), MAX_BINDINGS_BYTES) else { return HashMap::new() };
    serde_json::from_slice(&bytes).unwrap_or_else(|e| {
        log::warn!("live: {BINDINGS_FILE} ignored: {e}");
        HashMap::new()
    })
}

fn write_bindings(dir: &Path, all: &HashMap<String, KeyBinding>) -> Result<(), LiveError> {
    std::fs::create_dir_all(dir)?;
    let bytes = serde_json::to_vec_pretty(all).map_err(|e| LiveError::Config(e.to_string()))?;
    crate::fileio::write_atomic(&dir.join(BINDINGS_FILE), &bytes)?;
    Ok(())
}

/// Stores the key of destination `d`, bound to `d`'s endpoint and preset as they are now. The
/// key is written first: if the binding then cannot be written, the key is either refused (an
/// older binding that does not match) or bound to `d` as it is on its first use, which is the
/// same endpoint.
pub fn store_bound_key(store: &dyn SecretStore, dir: &Path, identifier: &str, d: &Destination, key: &str) -> Result<(), LiveError> {
    let _lock = BINDINGS.lock();
    store_key(store, identifier, &d.id, key)?;
    let mut all = read_bindings(dir);
    all.insert(d.id.clone(), KeyBinding::of(d));
    write_bindings(dir, &all)
}

/// Whether the stored key of `d` may go to `d`'s server: `d` still has the endpoint and preset
/// the key was entered for. A key stored before bindings existed (no record) is bound to `d` as it
/// is now, on this first read (migration; [`follow_destination`] already compares a changed
/// destination with its state before the change).
pub fn binding_holds(dir: &Path, d: &Destination) -> Result<bool, LiveError> {
    let _lock = BINDINGS.lock();
    let mut all = read_bindings(dir);
    if let Some(bound) = all.get(&d.id) {
        return Ok(*bound == KeyBinding::of(d));
    }
    all.insert(d.id.clone(), KeyBinding::of(d));
    write_bindings(dir, &all)?;
    Ok(true)
}

/// After a save: the key of `d` (which was `before`) stays only while `d` keeps the endpoint and
/// preset it was entered for (a key without a record counts as entered for `before`). Otherwise
/// the key and its record are deleted, so the settings ask for it again. If the keychain refuses
/// the delete, the record stays and the key is still never sent ([`binding_holds`]).
///
/// A key entered before its destination had a server belongs to the first one saved for it (the
/// panel offers the key field without a server too); from then on it stays with that server.
pub fn follow_destination(store: &dyn SecretStore, dir: &Path, identifier: &str, before: &Destination, d: &Destination) -> Result<(), LiveError> {
    let _lock = BINDINGS.lock();
    let mut all = read_bindings(dir);
    let bound = all.get(&d.id).cloned().unwrap_or_else(|| KeyBinding::of(before));
    if bound == KeyBinding::of(d) {
        return Ok(());
    }
    if bound.endpoint.is_empty() && bound.preset == d.preset && KeyBinding::of(before).endpoint.is_empty() {
        // Without a record, the first read binds the key to `d` as it is now ([`binding_holds`]).
        if let Some(record) = all.get_mut(&d.id) {
            *record = KeyBinding::of(d);
            write_bindings(dir, &all)?;
        }
        return Ok(());
    }
    match delete_key(store, identifier, &d.id) {
        Ok(()) => {
            if all.remove(&d.id).is_some() {
                write_bindings(dir, &all)?;
            }
        }
        Err(e) => {
            log::warn!("live: stream key of {} not deleted after its server or platform changed (it stays unused): {e}", d.id);
            if all.insert(d.id.clone(), bound).is_none() {
                write_bindings(dir, &all)?;
            }
        }
    }
    Ok(())
}

/// Drops the record of a removed destination whose key was deleted.
pub fn forget_binding(dir: &Path, destination: &str) -> Result<(), LiveError> {
    let _lock = BINDINGS.lock();
    let mut all = read_bindings(dir);
    if all.remove(destination).is_some() {
        write_bindings(dir, &all)?;
    }
    Ok(())
}

/// Debug builds with the QA hook (`qahook.rs`): `$SOZZINI_QA_DIR/live-keychain.txt` with `denied`
/// or `cancelled` makes every read of a secret fail the way a refused or cancelled keychain
/// dialog does (the existence check is left alone, as on macOS).
#[cfg(any(debug_assertions, test))]
fn qa_refusal(dir: &std::path::Path) -> Option<LiveError> {
    match std::fs::read_to_string(dir.join("live-keychain.txt")).ok()?.trim() {
        "denied" => Some(LiveError::Keychain("access denied (QA hook)".into())),
        "cancelled" => Some(LiveError::Keychain("the user cancelled the dialog (QA hook)".into())),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn service_names_follow_the_identifier_and_destination() {
        assert_eq!(service("de.mapodev.socinusstudio", "youtube").unwrap(), "de.mapodev.socinusstudio.live.youtube");
        // Dev builds (own identifier) never share the release entries.
        assert_ne!(service("de.mapodev.socinusstudio.p1420", "youtube").unwrap(), service("de.mapodev.socinusstudio", "youtube").unwrap());
        assert!(service("x", "../evil").is_err());
        assert!(service("x", "").is_err());
    }

    #[test]
    fn keys_are_stored_trimmed_checked_and_deleted() {
        let store = MemoryStore::default();
        store_key(&store, "app", "youtube", "  abcd-efgh-ijkl-mnop  ").unwrap();
        assert_eq!(load_key(&store, "app", "youtube").unwrap().as_deref(), Some("abcd-efgh-ijkl-mnop"));
        assert!(has_key(&store, "app", "youtube").unwrap());
        assert!(!has_key(&store, "app", "other").unwrap());
        for bad in ["", "   ", "ab cd", "a\u{0}b", &"k".repeat(513)] {
            assert!(store_key(&store, "app", "youtube", bad).is_err(), "{bad:?}");
        }
        assert_eq!(load_key(&store, "app", "youtube").unwrap().as_deref(), Some("abcd-efgh-ijkl-mnop"), "a refused key leaves the old one");
        delete_key(&store, "app", "youtube").unwrap();
        delete_key(&store, "app", "youtube").unwrap();
        assert!(!has_key(&store, "app", "youtube").unwrap());
    }

    /// A keychain whose dialog was refused or cancelled (macOS asks when another build wrote the
    /// entry): the entry is there, but the secret does not come out.
    struct Refused;
    impl SecretStore for Refused {
        fn get(&self, _: &str) -> Result<Option<String>, LiveError> {
            Err(LiveError::Keychain("User canceled the operation.".into()))
        }
        fn set(&self, _: &str, _: &str) -> Result<(), LiveError> {
            Ok(())
        }
        fn delete(&self, _: &str) -> Result<(), LiveError> {
            Ok(())
        }
        fn exists(&self, _: &str) -> Result<bool, LiveError> {
            Ok(true)
        }
    }

    #[test]
    fn a_refused_read_is_an_error_not_a_missing_key() {
        assert!(matches!(load_key(&Refused, "app", "youtube"), Err(LiveError::Keychain(_))));
        // The settings still show the key as stored (no dialog to find out).
        assert!(has_key(&Refused, "app", "youtube").unwrap());
        // Without an own existence check the read decides, and its error stays an error.
        struct Plain;
        impl SecretStore for Plain {
            fn get(&self, _: &str) -> Result<Option<String>, LiveError> {
                Err(LiveError::Keychain("locked".into()))
            }
            fn set(&self, _: &str, _: &str) -> Result<(), LiveError> {
                Ok(())
            }
            fn delete(&self, _: &str) -> Result<(), LiveError> {
                Ok(())
            }
        }
        assert!(has_key(&Plain, "app", "youtube").is_err());
    }

    #[test]
    fn the_qa_hook_refuses_reads_like_a_keychain_dialog() {
        let dir = std::env::temp_dir().join(format!("socinus-keychain-hook-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(qa_refusal(&dir).is_none());
        for (text, detail) in [("denied", "access denied"), ("cancelled\n", "cancelled")] {
            std::fs::write(dir.join("live-keychain.txt"), text).unwrap();
            let e = qa_refusal(&dir).expect(text).to_string();
            assert!(e.starts_with("[live] keychain: ") && e.contains(detail), "{e}");
        }
        std::fs::write(dir.join("live-keychain.txt"), "off").unwrap();
        assert!(qa_refusal(&dir).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
