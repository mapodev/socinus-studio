//! What binds a Studio installation to its machine, outside `user.db` and outside every backup
//! (§9.5 clone check): the instance file with a machine id, and the passphrase in the OS keychain.
//!
//! - Machine id: macOS `IOPlatformUUID`, Windows `MachineGuid`, Linux `/etc/machine-id`; stored
//!   only as a hash. A copied instance file (Migration Assistant, a restored home folder) on
//!   another machine no longer matches, so the installation takes a new instance and the engine
//!   treats itself as a clone (new deviceId).
//! - macOS: the instance file is excluded from Time Machine.
//! - Passphrase: macOS keychain / Windows Credential Manager / Linux Secret Service (GNOME
//!   Keyring, KWallet; `keyring`, pure Rust over D-Bus); when the store is unavailable (no Secret
//!   Service running, a locked or refused store), a file created with mode 0600 from the start.

use std::io::Write;
use std::path::Path;
use std::sync::OnceLock;

use serde_json::{json, Value};
use sha2::{Digest, Sha256};

const KEYRING_SERVICE: &str = "de.mapodev.socinusstudio.sync";
const KEYRING_USER: &str = "passphrase";

/// The keychain service of an app identifier: `<identifier>.sync`. Release builds keep
/// [`KEYRING_SERVICE`]; dev and QA builds (their own identifiers) never share its entry.
pub fn keyring_service(identifier: &str) -> String {
    if identifier.is_empty() {
        return KEYRING_SERVICE.to_string();
    }
    format!("{identifier}.sync")
}

static SERVICE: OnceLock<String> = OnceLock::new();

/// Sets the app identifier once at start, before the first keychain access.
pub fn set_app_identifier(identifier: &str) {
    let _ = SERVICE.set(keyring_service(identifier));
}

fn hash(raw: &str) -> String {
    hex::encode(&Sha256::digest(format!("sscloud-machine|{}", raw.trim()).as_bytes())[..16])
}

#[cfg(target_os = "macos")]
fn raw_machine_id() -> Option<String> {
    let out = std::process::Command::new("/usr/sbin/ioreg").args(["-rd1", "-c", "IOPlatformExpertDevice"]).output().ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let line = text.lines().find(|l| l.contains("\"IOPlatformUUID\""))?;
    line.rsplit('"').nth(1).map(str::to_string)
}

#[cfg(windows)]
fn raw_machine_id() -> Option<String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000; // no console window flashes up at start
    let out = std::process::Command::new("reg")
        .args(["query", r"HKLM\SOFTWARE\Microsoft\Cryptography", "/v", "MachineGuid"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    text.lines().find(|l| l.contains("MachineGuid")).and_then(|l| l.split_whitespace().last()).map(str::to_string)
}

#[cfg(all(unix, not(target_os = "macos")))]
fn raw_machine_id() -> Option<String> {
    ["/etc/machine-id", "/var/lib/dbus/machine-id"].iter().find_map(|p| std::fs::read_to_string(p).ok()).filter(|s| !s.trim().is_empty())
}

/// This machine's id (hashed); `None` when the system does not tell.
pub fn machine_id() -> Option<&'static str> {
    static ID: OnceLock<Option<String>> = OnceLock::new();
    ID.get_or_init(|| raw_machine_id().map(|r| hash(&r))).as_deref()
}

/// The stored instance and outside generation, if the file belongs to this machine. A file
/// without a machine id (written before 0.4.0 betas stored it) is adopted.
pub fn instance_from(stored: &Value, machine: Option<&str>) -> Option<(String, u64)> {
    let i = stored["instance"].as_str().filter(|s| super::hlc::is_hex(s, 32))?;
    match (stored["machine"].as_str(), machine) {
        (Some(a), Some(b)) if a != b => None,
        _ => Some((i.to_string(), stored["gen"].as_u64().unwrap_or(0))),
    }
}

pub fn instance_json(instance: &str, gen: u64, machine: Option<&str>) -> Value {
    json!({"instance": instance, "gen": gen, "machine": machine})
}

/// Writes `v` readable by the user only (created 0600, never chmod-ed afterwards), atomically.
pub fn write_private(p: &Path, v: &Value) -> std::io::Result<()> {
    let tmp = p.with_extension(format!("tmp-{}", std::process::id()));
    let _ = std::fs::remove_file(&tmp);
    let mut o = std::fs::OpenOptions::new();
    o.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        o.mode(0o600);
    }
    let mut f = o.open(&tmp)?;
    f.write_all(v.to_string().as_bytes())?;
    f.sync_all()?;
    drop(f);
    // on the file that replaces the old one, so every rewrite stays excluded
    exclude_from_backups(&tmp);
    std::fs::rename(&tmp, p)?;
    crate::fileio::sync_parent_dir(p); // the rename itself survives a power loss
    Ok(())
}

/// Keeps a file out of Time Machine (macOS; elsewhere nothing to do).
pub fn exclude_from_backups(p: &Path) {
    #[cfg(target_os = "macos")]
    {
        // the value `tmutil addexclusion` writes: a binary plist holding "com.apple.backupd"
        const VALUE: &str = "62706c69737430305f1011636f6d2e6170706c652e6261636b75706408000000000000010100000000000000010000000000000000000000000000001c";
        let _ = std::process::Command::new("/usr/bin/xattr")
            .args(["-wx", "com.apple.metadata:com_apple_backup_excludeItem", VALUE])
            .arg(p)
            .status();
    }
    #[cfg(not(target_os = "macos"))]
    let _ = p;
}

#[cfg(any(target_os = "macos", windows, target_os = "linux"))]
fn keyring_entry() -> Option<keyring::Entry> {
    keyring::Entry::new(SERVICE.get().map_or(KEYRING_SERVICE, String::as_str), KEYRING_USER).ok()
}

/// The stored passphrase: keychain first, then the fallback file.
pub fn passphrase(file: Option<&Path>) -> Option<String> {
    #[cfg(any(target_os = "macos", windows, target_os = "linux"))]
    if let Some(p) = keyring_entry().and_then(|e| e.get_password().ok()) {
        return Some(p);
    }
    file.and_then(|f| std::fs::read(f).ok()).and_then(|b| serde_json::from_slice::<Value>(&b).ok()).and_then(|v| v["passphrase"].as_str().map(str::to_string))
}

/// Stores (or with `None` removes) the passphrase; the file only when the keychain fails.
pub fn save_passphrase(file: Option<&Path>, p: Option<&str>) {
    let mut in_keychain = false;
    #[cfg(any(target_os = "macos", windows, target_os = "linux"))]
    if let Some(e) = keyring_entry() {
        in_keychain = match p {
            Some(p) => e.set_password(p).is_ok(),
            None => {
                let _ = e.delete_credential();
                false
            }
        };
    }
    let _ = (KEYRING_SERVICE, KEYRING_USER);
    if let Some(f) = file {
        match p {
            Some(p) if !in_keychain => {
                if write_private(f, &json!({"passphrase": p})).is_err() {
                    log::warn!(target: "sync", "passphrase not stored");
                }
            }
            _ => {
                let _ = std::fs::remove_file(f);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dev_and_qa_builds_keep_their_passphrase_apart() {
        assert_eq!(keyring_service("de.mapodev.socinusstudio"), "de.mapodev.socinusstudio.sync", "release installs keep their entry");
        let dev = keyring_service("de.mapodev.socinusstudio.p1420");
        assert_ne!(dev, keyring_service("de.mapodev.socinusstudio"));
        assert_ne!(dev, keyring_service("de.mapodev.socinusstudio.p1421"));
    }

    #[test]
    fn a_copied_instance_file_on_another_machine_is_not_adopted() {
        let i = "0123456789abcdef0123456789abcdef";
        let here = hash("MAC-A");
        let v = instance_json(i, 4, Some(&here));
        assert_eq!(instance_from(&v, Some(&here)), Some((i.to_string(), 4)));
        assert_eq!(instance_from(&v, Some(&hash("MAC-B"))), None, "Migration Assistant copy");
        // older files without a machine id are adopted once
        assert_eq!(instance_from(&json!({"instance": i, "gen": 2}), Some(&here)), Some((i.to_string(), 2)));
        assert_eq!(instance_from(&json!({"instance": "zz", "gen": 2}), Some(&here)), None);
    }

    #[test]
    fn private_files_are_created_owner_only() {
        let d = std::env::temp_dir().join(format!("sscloud-private-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let p = d.join("secret.json");
        write_private(&p, &json!({"passphrase": "x"})).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&p).unwrap().permissions().mode() & 0o777, 0o600);
        }
        write_private(&p, &json!({"passphrase": "y"})).unwrap();
        assert_eq!(passphrase_file_only(&p).as_deref(), Some("y"));
        #[cfg(target_os = "macos")]
        {
            let x = std::process::Command::new("/usr/bin/xattr").arg("-p").arg("com.apple.metadata:com_apple_backup_excludeItem").arg(&p).output().unwrap();
            assert!(x.status.success(), "a rewritten file stays out of Time Machine");
        }
        let _ = std::fs::remove_dir_all(&d);
    }

    fn passphrase_file_only(p: &Path) -> Option<String> {
        serde_json::from_slice::<Value>(&std::fs::read(p).ok()?).ok()?["passphrase"].as_str().map(str::to_string)
    }

    #[test]
    fn this_machine_has_an_id() {
        if cfg!(target_os = "macos") {
            assert_eq!(machine_id().map(str::len), Some(32));
        }
    }
}
