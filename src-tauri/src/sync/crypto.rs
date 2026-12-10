//! Optional encryption (§10): PBKDF2-HMAC-SHA256 over the NFC passphrase, AES-256-GCM per chunk
//! with random nonces, and the header MAC.

use aes_gcm::aead::{Aead, Payload};
use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
use hmac::{Hmac, Mac};
use rand::RngCore;
use serde_json::Value;
use sha2::Sha256;
use unicode_normalization::UnicodeNormalization;
use zeroize::Zeroize;

use super::canon::canon;
use super::{fail, SyncError};

type HmacSha256 = Hmac<Sha256>;

pub const KDF_NAME: &str = "pbkdf2-sha256";
/// §10.1: writers use this many iterations when creating a set.
pub const KDF_ITER: u32 = 600_000;
pub const KDF_MIN_ITER: u32 = 100_000;
pub const KDF_MAX_ITER: u32 = 10_000_000;

/// The keys of one passphrase, salt and iteration count (§10.1). Zeroed when dropped.
#[derive(Clone)]
pub struct Keys {
    pub master: [u8; 32],
    pub enc: [u8; 32],
    pub mac: [u8; 32],
    /// First 16 hex digits of `HMAC-SHA256(K, "sscloud-key-check")`.
    pub key_check: String,
}

impl Drop for Keys {
    fn drop(&mut self) {
        self.master.zeroize();
        self.enc.zeroize();
        self.mac.zeroize();
    }
}

impl std::fmt::Debug for Keys {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Keys").field("key_check", &self.key_check).finish_non_exhaustive()
    }
}

fn hmac(key: &[u8], data: &[u8]) -> [u8; 32] {
    let mut m = <HmacSha256 as Mac>::new_from_slice(key).expect("HMAC takes any key length");
    m.update(data);
    m.finalize().into_bytes().into()
}

/// §10.1 key derivation. `salt_hex` is 32 lowercase hex (16 bytes).
pub fn derive_keys(passphrase: &str, salt_hex: &str, iter: u32) -> Result<Keys, SyncError> {
    let salt = hex::decode(salt_hex).map_err(|_| SyncError::new("E_HEADER", "salt"))?;
    let mut pass: String = passphrase.nfc().collect();
    let mut master = [0u8; 32];
    pbkdf2::pbkdf2_hmac::<Sha256>(pass.as_bytes(), &salt, iter, &mut master);
    pass.zeroize();
    let key_check = hex::encode(&hmac(&master, b"sscloud-key-check")[..8]);
    Ok(Keys { enc: hmac(&master, b"sscloud-enc-v1"), mac: hmac(&master, b"sscloud-mac-v1"), master, key_check })
}

/// §10.1: at least 10 characters after NFC, not one repeated character.
pub fn passphrase_ok(passphrase: &str) -> bool {
    let chars: Vec<char> = passphrase.nfc().collect();
    chars.len() >= 10 && chars.iter().any(|c| *c != chars[0])
}

/// 16 random bytes as 32 lowercase hex: the salt of a new encrypted set.
pub fn random_salt() -> String {
    let mut b = [0u8; 16];
    rand::rngs::OsRng.fill_bytes(&mut b);
    hex::encode(b)
}

/// §10.2: a fresh 12-byte nonce from the OS generator for every newly sealed chunk.
pub fn random_nonce() -> [u8; 12] {
    let mut b = [0u8; 12];
    rand::rngs::OsRng.fill_bytes(&mut b);
    b
}

/// §10.2 additional data of a chunk.
pub fn chunk_aad(sync_id: &str, entity: &str, part: u32) -> Vec<u8> {
    format!("sscloud-v1|{sync_id}|{entity}|{part}").into_bytes()
}

/// Seals deflated chunk bytes: `ciphertext || 16-byte tag`.
pub fn seal(keys: &Keys, nonce: &[u8; 12], aad: &[u8], plain: &[u8]) -> Result<Vec<u8>, SyncError> {
    let cipher = Aes256Gcm::new_from_slice(&keys.enc).map_err(|_| SyncError::new("E_CHUNK_TAG", "key"))?;
    cipher.encrypt(Nonce::from_slice(nonce), Payload { msg: plain, aad }).map_err(|_| SyncError::new("E_CHUNK_TAG", "seal"))
}

/// Opens a sealed chunk; any failure is `E_CHUNK_TAG`.
pub fn open(keys: &Keys, nonce: &[u8], aad: &[u8], sealed: &[u8]) -> Result<Vec<u8>, SyncError> {
    if sealed.len() < 16 || nonce.len() != 12 {
        return fail("E_CHUNK_TAG", "short");
    }
    let cipher = Aes256Gcm::new_from_slice(&keys.enc).map_err(|_| SyncError::new("E_CHUNK_TAG", "key"))?;
    cipher.decrypt(Nonce::from_slice(nonce), Payload { msg: sealed, aad }).map_err(|_| SyncError::new("E_CHUNK_TAG", "open"))
}

/// The header without its `mac` key, as the MAC covers it (unknown keys included, §6.2).
fn without_mac(header: &Value) -> Value {
    let mut h = header.clone();
    if let Some(o) = h.as_object_mut() {
        o.remove("mac");
    }
    h
}

/// §10.2 `mac` = lowercase hex `HMAC-SHA256(macKey, canon(header without "mac"))`.
pub fn header_mac(keys: &Keys, header: &Value) -> Result<String, SyncError> {
    Ok(hex::encode(hmac(&keys.mac, canon(&without_mac(header))?.as_bytes())))
}

/// Constant-time check of the header MAC against the stored hex value.
pub fn verify_header_mac(keys: &Keys, header: &Value, mac_hex: &str) -> bool {
    let (Ok(text), Ok(want)) = (canon(&without_mac(header)), hex::decode(mac_hex)) else { return false };
    let mut m = <HmacSha256 as Mac>::new_from_slice(&keys.mac).expect("HMAC takes any key length");
    m.update(text.as_bytes());
    m.verify_slice(&want).is_ok()
}
