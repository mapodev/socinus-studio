//! Stream keys in the OS keychain (PLAN §6.3): one entry per destination, service
//! `<identifier>.live.<destination-id>`, account `stream-key`. Keys are written from the Live
//! Studio once and read only by Rust when connecting; no command returns them.
//!
//! macOS ties an entry to the build that wrote it: another build (every update, every debug
//! build) that reads the secret makes the system ask the user. So the settings only check that an
//! entry exists (its attributes, which never ask; `SecretStore::exists`), and only going live reads
//! the secret. A refused or cancelled read is an error of its own (`get` gives `Err`), not "no key".

use std::collections::HashMap;

use parking_lot::Mutex;

use super::config::valid_id;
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

/// Debug builds with the QA hook (`qahook.rs`): `$SOZZINI_QA_DIR/live-keychain.txt` with `denied`
/// or `cancelled` makes every read of a secret fail the way a refused or cancelled keychain
/// dialog does (the existence check is left alone, as on macOS).
#[cfg(debug_assertions)]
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
