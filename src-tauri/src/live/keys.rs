//! Stream keys in the OS keychain (PLAN §6.3): one entry per destination, service
//! `<identifier>.live.<destination-id>`, account `stream-key`. Keys are written from the Live
//! Studio once and read only by Rust when connecting; no command returns them.

use std::collections::HashMap;

use parking_lot::Mutex;

use super::config::valid_id;
use super::LiveError;

const ACCOUNT: &str = "stream-key";
const MAX_KEY_CHARS: usize = 512;

/// Where secrets are kept: the OS keychain, or memory in tests.
pub trait SecretStore: Send + Sync {
    fn get(&self, service: &str) -> Option<String>;
    fn set(&self, service: &str, secret: &str) -> Result<(), LiveError>;
    fn delete(&self, service: &str) -> Result<(), LiveError>;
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
    fn get(&self, service: &str) -> Option<String> {
        keyring::Entry::new(service, ACCOUNT).ok()?.get_password().ok()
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
    fn get(&self, _service: &str) -> Option<String> {
        None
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
    fn get(&self, service: &str) -> Option<String> {
        self.0.lock().get(service).cloned()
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

/// The key of `destination`, for connecting only.
pub fn load_key(store: &dyn SecretStore, identifier: &str, destination: &str) -> Option<String> {
    store.get(&service(identifier, destination).ok()?)
}

/// Whether a key is stored (what the UI may know about it).
///
/// This reads the secret and drops it at once: `keyring` 3.6 has no existence check that leaves
/// the secret alone. `Entry::get_attributes` would be the candidate, but for the macOS Keychain and
/// the Windows Credential Manager its default implementation calls `get_secret` first
/// (`keyring-3.6.3/src/credential.rs`), so it would read the secret just the same. The secret never
/// leaves this function; only the yes/no does.
pub fn has_key(store: &dyn SecretStore, identifier: &str, destination: &str) -> bool {
    load_key(store, identifier, destination).is_some_and(|k| !k.is_empty())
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
        assert_eq!(load_key(&store, "app", "youtube").as_deref(), Some("abcd-efgh-ijkl-mnop"));
        assert!(has_key(&store, "app", "youtube"));
        assert!(!has_key(&store, "app", "other"));
        for bad in ["", "   ", "ab cd", "a\u{0}b", &"k".repeat(513)] {
            assert!(store_key(&store, "app", "youtube", bad).is_err(), "{bad:?}");
        }
        assert_eq!(load_key(&store, "app", "youtube").as_deref(), Some("abcd-efgh-ijkl-mnop"), "a refused key leaves the old one");
        delete_key(&store, "app", "youtube").unwrap();
        delete_key(&store, "app", "youtube").unwrap();
        assert!(!has_key(&store, "app", "youtube"));
    }
}
