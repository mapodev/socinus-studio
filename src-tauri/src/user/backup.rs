//! Backup of all user data as a file (`.szbackup`), optionally password protected.
//!
//! Format (JSON):
//! ```text
//! { "format": "socinus-studio-backup", "version": 1, "encrypted": false, "data": { … } }
//! { "format": "socinus-studio-backup", "version": 1, "encrypted": true,
//!   "kdf": { "name": "argon2id", "m": 65536, "t": 3, "p": 1, "salt": "<hex>" },
//!   "nonce": "<hex>", "ciphertext": "<hex>" }
//! ```
//! Encrypted: AES-256-GCM with a key derived from the password via Argon2id; the associated data
//! (AAD) is format and version. The data holds only user text and references, never work text
//! (note documents are sanitized again on import).
//!
//! Entries a newer version wrote that this version cannot read (a kind it does not know, an entry
//! in a newer shape) are kept beside `user.db` and written into every later export unchanged
//! (`user::unread`, audit F11).

use std::collections::HashSet;
use aes_gcm::aead::{Aead, Payload};
use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
use argon2::{Algorithm, Argon2, Params, Version};
use rand::RngCore;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use super::model::{self, Bookmark, Collection, CollectionItem, Folder, Highlight, HistoryEntry, Note, NoteDocument};
use super::plans::PlanProgress;
use super::{Anchor, Result, UserError};

pub const FORMAT: &str = "socinus-studio-backup";
pub const VERSION: u32 = 1;
pub const EXTENSION: &str = "szbackup";
const AAD: &[u8] = b"socinus-studio-backup/v1";
/// Largest backup that is read.
pub const MAX_FILE_BYTES: u64 = 256 * 1024 * 1024;

/// Key derivation parameters (memory in KiB, iterations, parallelism).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct KdfParams {
    pub m: u32,
    pub t: u32,
    pub p: u32,
}

/// 64 MiB, 3 iterations (above the OWASP minimum for Argon2id).
pub const DEFAULT_KDF: KdfParams = KdfParams { m: 64 * 1024, t: 3, p: 1 };

/// All user data.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BackupData {
    pub created_at: i64,
    pub highlights: Vec<Highlight>,
    pub notes: Vec<Note>,
    pub documents: Vec<NoteDocument>,
    /// Folders of the documents (backups before schema 2 have none).
    pub folders: Vec<Folder>,
    pub collections: Vec<Collection>,
    pub collection_items: Vec<CollectionItem>,
    pub bookmarks: Vec<Bookmark>,
    pub history: Vec<HistoryEntry>,
    /// Reading plan progress; absent in backups from before plans existed (then `Replace` leaves
    /// the plans untouched).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plans: Option<Vec<PlanProgress>>,
    /// Objection trainer cards; absent in older backups (then `Replace` leaves them untouched).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub drill: Option<Vec<super::drill::DrillCard>>,
    /// Bookmark categories; absent in older backups (then `Replace` leaves them untouched).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bookmark_categories: Option<Vec<super::bookmarks::BookmarkCategory>>,
    /// Custom reading plans (specs; their progress is in `plans`); absent in older backups. Kept as
    /// JSON values so one plan this version cannot read is skipped instead of failing the import.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub custom_plans: Option<Vec<serde_json::Value>>,
    /// Prayer lists with items, verses and log; absent in older backups (then `Replace` leaves them untouched).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prayer: Option<Vec<super::prayer::BackupList>>,
    /// Memory verses; absent in older backups (then `Replace` leaves them untouched).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub memory: Option<Vec<super::memory::MemoryVerse>>,
    /// Names of the highlight colours; absent in older backups (then `Replace` keeps them).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub highlight_labels: Option<Vec<super::highlights::Label>>,
    /// Saved searches (`user::searches::SavedSearch`); absent in older backups (then `Replace`
    /// leaves them untouched). JSON values, so one entry this version cannot read is skipped.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub searches: Option<Vec<serde_json::Value>>,
    /// Own books of the book builder (references only); absent in older backups (then `Replace`
    /// leaves them untouched). JSON values, so one book this version cannot read is skipped.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub books: Option<Vec<serde_json::Value>>,
    /// Named search ranges (`user::ranges::SearchRange`, 0.4.0); absent in older backups (then
    /// `Replace` leaves them untouched). Counted with the saved searches.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ranges: Option<Vec<serde_json::Value>>,
    /// Preaching log with session marks (`user::preaching::Entry`, N20); absent in older backups
    /// (then `Replace` leaves it untouched). JSON values, so one entry this version cannot read is skipped.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preaching: Option<Vec<serde_json::Value>>,
    /// Own topic paths with their stations (`user::topicpaths::TopicPath`, A7); absent in older
    /// backups (then `Replace` leaves them untouched). JSON values, so one path this version cannot
    /// read is skipped.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub topic_paths: Option<Vec<serde_json::Value>>,
    /// Illustration library of the sermon editor (`user::illustrations::Illustration`); absent in
    /// older backups (then `Replace` leaves it untouched). JSON values, so one entry this version
    /// cannot read is skipped.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub illustrations: Option<Vec<serde_json::Value>>,
    /// Vocabulary and parsing trainer (`user::trainer::TrainerBackup`, N13); absent in older backups
    /// (then `Replace` leaves it untouched). A JSON value, so a trainer this version cannot read is skipped.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trainer: Option<serde_json::Value>,
    /// Section headings of the verse lists (`user::lists::Heading`, B5; `collection_id` = the
    /// list's id in this backup); absent in older backups. JSON values, so one unreadable heading
    /// is skipped.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub collection_headings: Option<Vec<serde_json::Value>>,
    /// Smart lists (`user::lists::SmartList`, B5); absent in older backups (then `Replace` leaves
    /// them untouched). JSON values, so one rule this version cannot read is skipped.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub smart_lists: Option<Vec<serde_json::Value>>,
    /// Bible quizzes (`user::quiz::Quiz`); absent in older backups (then `Replace` leaves them
    /// untouched). JSON values, so one entry this version cannot read is skipped.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quizzes: Option<Vec<serde_json::Value>>,
    /// Own cross references (`user::crosslinks::CrossLink`, A1); absent in older backups (then
    /// `Replace` leaves them untouched). JSON values, so one entry this version cannot read is skipped.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cross_links: Option<Vec<serde_json::Value>>,
    /// Chains of passages (`user::crosslinks::Chain`, A1); absent in older backups (then `Replace`
    /// leaves them untouched). JSON values, so one chain this version cannot read is skipped.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chains: Option<Vec<serde_json::Value>>,
    /// Reading progress (`user::reading::Entry`); absent in older backups (then `Replace` leaves it
    /// untouched). JSON values, so one entry this version cannot read is skipped.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reading: Option<Vec<serde_json::Value>>,
    /// Audiobook places and bookmarks (`audiobooks::backup`, the shape of the app's key of the
    /// same name); absent in older backups (then `Replace` leaves them untouched). JSON values, so
    /// one entry this version cannot read is kept.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audiobooks: Option<Vec<serde_json::Value>>,
    /// Listening statistics `{days, books}` (the app's key of the same name); absent in older
    /// backups (then `Replace` leaves them untouched).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub listening: Option<serde_json::Value>,
    /// Keys of `data` this version does not know (written by a newer version): kept as they are
    /// and exported again (`user::unread`).
    #[serde(flatten, default, skip_serializing_if = "serde_json::Map::is_empty")]
    pub extra: serde_json::Map<String, serde_json::Value>,
}

/// Amounts per kind (shown before and after import).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Counts {
    pub highlights: usize,
    pub notes: usize,
    pub documents: usize,
    pub collections: usize,
    pub collection_items: usize,
    pub bookmarks: usize,
    pub history: usize,
    pub plans: usize,
    pub drill: usize,
    pub bookmark_categories: usize,
    /// Categories of the backup not taken over (empty name, limit reached); their bookmarks come without.
    pub categories_skipped: usize,
    pub custom_plans: usize,
    /// Custom plans of the backup that were not imported (unreadable or invalid spec).
    pub custom_plans_skipped: usize,
    /// Prayer items.
    pub prayer: usize,
    pub memory: usize,
    pub highlight_labels: usize,
    pub searches: usize,
    /// Saved searches of the backup that were not imported (unreadable, invalid or no room).
    pub searches_skipped: usize,
    /// Book builder books.
    pub books: usize,
    /// Books of the backup that were not imported (unreadable or invalid).
    pub books_skipped: usize,
    /// Preaching log entries.
    pub preaching: usize,
    /// Own topic paths.
    pub topic_paths: usize,
    /// Illustrations of the sermon editor's library.
    pub illustrations: usize,
    /// Trainer decks and word cards.
    pub trainer: usize,
    /// Verse list headings (B5).
    pub collection_headings: usize,
    /// Smart lists (B5).
    pub smart_lists: usize,
    /// Bible quizzes.
    pub quizzes: usize,
    /// Own cross references (A1).
    pub cross_links: usize,
    /// Chains (A1).
    pub chains: usize,
    /// Readings of the reading progress (A2).
    pub reading: usize,
    /// Audiobook places (AB4).
    pub audiobooks: usize,
    /// Audiobook bookmarks (AB4).
    pub audiobook_bookmarks: usize,
    /// Days of listening statistics (rows per day, book and chapter; AB4).
    pub listening: usize,
    /// Entries this version cannot read (from a newer version), kept unchanged and exported again
    /// (`user::unread`); known after the restore.
    pub kept: usize,
}

impl BackupData {
    pub fn counts(&self) -> Counts {
        Counts {
            highlights: self.highlights.len(),
            notes: self.notes.len(),
            documents: self.documents.len(),
            collections: self.collections.len(),
            collection_items: self.collection_items.len(),
            bookmarks: self.bookmarks.len(),
            history: self.history.len(),
            plans: self.plans.as_ref().map_or(0, Vec::len),
            drill: self.drill.as_ref().map_or(0, Vec::len),
            bookmark_categories: self.bookmark_categories.as_ref().map_or(0, Vec::len),
            categories_skipped: 0,
            custom_plans: self.custom_plans.as_ref().map_or(0, Vec::len),
            custom_plans_skipped: 0,
            prayer: self.prayer.as_ref().map_or(0, |ls| ls.iter().map(|l| l.items.len()).sum()),
            memory: self.memory.as_ref().map_or(0, Vec::len),
            highlight_labels: self.highlight_labels.as_ref().map_or(0, Vec::len),
            searches: self.searches.as_ref().map_or(0, Vec::len) + self.ranges.as_ref().map_or(0, Vec::len),
            searches_skipped: 0,
            books: self.books.as_ref().map_or(0, Vec::len),
            books_skipped: 0,
            preaching: self.preaching.as_ref().map_or(0, Vec::len),
            topic_paths: self.topic_paths.as_ref().map_or(0, Vec::len),
            illustrations: self.illustrations.as_ref().map_or(0, Vec::len),
            trainer: self
                .trainer
                .as_ref()
                .and_then(|v| serde_json::from_value::<super::trainer::TrainerBackup>(v.clone()).ok())
                .map_or(0, |t| t.decks.len() + t.cards.len()),
            collection_headings: self.collection_headings.as_ref().map_or(0, Vec::len),
            smart_lists: self.smart_lists.as_ref().map_or(0, Vec::len),
            quizzes: self.quizzes.as_ref().map_or(0, Vec::len),
            cross_links: self.cross_links.as_ref().map_or(0, Vec::len),
            chains: self.chains.as_ref().map_or(0, Vec::len),
            reading: self.reading.as_ref().map_or(0, Vec::len),
            audiobooks: self.audiobooks.as_ref().map_or(0, Vec::len),
            audiobook_bookmarks: self
                .audiobooks
                .iter()
                .flatten()
                .map(|e| e.get("bookmarks").and_then(serde_json::Value::as_array).map_or(0, Vec::len))
                .sum(),
            listening: self.listening.as_ref().and_then(|l| l.get("days")).and_then(serde_json::Value::as_array).map_or(0, Vec::len),
            kept: 0,
        }
    }
}

#[derive(Serialize, Deserialize)]
struct Kdf {
    name: String,
    #[serde(flatten)]
    params: KdfParams,
    salt: String,
}

#[derive(Serialize, Deserialize)]
struct Envelope {
    format: String,
    version: u32,
    encrypted: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    data: Option<BackupData>,
    #[serde(skip_serializing_if = "Option::is_none")]
    kdf: Option<Kdf>,
    #[serde(skip_serializing_if = "Option::is_none")]
    nonce: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ciphertext: Option<String>,
}

/// Reads all user data, with the entries kept from a newer version's backup (`user::unread`).
pub fn collect(c: &Connection) -> Result<BackupData> {
    let mut data = collect_own(c)?;
    add_unread(&mut data, &super::unread::load(c));
    Ok(data)
}

/// Puts kept entries back into an export: an unknown key under its own name (the export's own
/// keys win), entries of a known kind after that kind's own entries, a kept trainer only when
/// this installation has no trainer data.
pub fn add_unread(data: &mut BackupData, kept: &super::unread::Unread) {
    for (key, value) in &kept.entries {
        let list = match key.as_str() {
            "customPlans" => &mut data.custom_plans,
            "searches" => &mut data.searches,
            "ranges" => &mut data.ranges,
            "books" => &mut data.books,
            "preaching" => &mut data.preaching,
            "topicPaths" => &mut data.topic_paths,
            "illustrations" => &mut data.illustrations,
            "collectionHeadings" => &mut data.collection_headings,
            "smartLists" => &mut data.smart_lists,
            "quizzes" => &mut data.quizzes,
            "crossLinks" => &mut data.cross_links,
            "chains" => &mut data.chains,
            "reading" => &mut data.reading,
            "audiobooks" => &mut data.audiobooks,
            "listening" => {
                // kept by a version before AB4: its rows join this installation's own
                let own = data.listening.get_or_insert_with(|| serde_json::json!({"days": [], "books": []}));
                for part in ["days", "books"] {
                    if let (Some(more), Some(list)) = (value.get(part).and_then(serde_json::Value::as_array), own.get_mut(part).and_then(serde_json::Value::as_array_mut)) {
                        list.extend(more.iter().cloned());
                    }
                }
                continue;
            }
            super::unread::TRAINER => {
                let own_empty = data
                    .trainer
                    .as_ref()
                    .and_then(|v| serde_json::from_value::<super::trainer::TrainerBackup>(v.clone()).ok())
                    .is_none_or(|t| t.decks.is_empty() && t.cards.is_empty());
                if own_empty {
                    data.trainer = Some(value.clone());
                }
                continue;
            }
            _ => {
                if !KNOWN_KEYS.contains(&key.as_str()) {
                    data.extra.insert(key.clone(), value.clone());
                }
                continue;
            }
        };
        if let Some(items) = value.as_array() {
            list.get_or_insert_with(Vec::new).extend(items.iter().cloned());
        }
    }
}

/// Reads this installation's own user data.
fn collect_own(c: &Connection) -> Result<BackupData> {
    Ok(BackupData {
        created_at: super::now_ms(),
        highlights: model::all_highlights(c)?,
        notes: model::all_notes(c)?,
        documents: model::all_documents(c)?,
        folders: model::list_folders(c)?,
        collections: model::list_collections(c)?,
        collection_items: model::all_items(c)?,
        bookmarks: model::list_bookmarks(c)?,
        history: model::list_history(c, model::HISTORY_KEEP)?,
        plans: Some(super::plans::list(c)?),
        drill: Some(super::drill::list(c)?),
        bookmark_categories: Some(super::bookmarks::categories(c)?),
        custom_plans: Some(
            super::custom_plans::list(c)?
                .iter()
                .map(serde_json::to_value)
                .collect::<std::result::Result<_, _>>()
                .map_err(|e| UserError::Format(e.to_string()))?,
        ),
        prayer: Some(super::prayer::export(c)?),
        memory: Some(super::memory::list(c, None)?),
        books: Some(
            super::bookbuilder::export(c)?
                .iter()
                .map(serde_json::to_value)
                .collect::<std::result::Result<_, _>>()
                .map_err(|e| UserError::Format(e.to_string()))?,
        ),
        highlight_labels: Some(super::highlights::labels(c)?),
        searches: Some(
            super::searches::list(c)?
                .iter()
                .map(serde_json::to_value)
                .collect::<std::result::Result<_, _>>()
                .map_err(|e| UserError::Format(e.to_string()))?,
        ),
        ranges: Some(
            super::ranges::list(c)?
                .iter()
                .map(serde_json::to_value)
                .collect::<std::result::Result<_, _>>()
                .map_err(|e| UserError::Format(e.to_string()))?,
        ),
        preaching: Some(
            super::preaching::export(c)?
                .iter()
                .map(serde_json::to_value)
                .collect::<std::result::Result<_, _>>()
                .map_err(|e| UserError::Format(e.to_string()))?,
        ),
        topic_paths: Some(
            super::topicpaths::export(c)?
                .iter()
                .map(serde_json::to_value)
                .collect::<std::result::Result<_, _>>()
                .map_err(|e| UserError::Format(e.to_string()))?,
        ),
        illustrations: Some(
            super::illustrations::export(c)?
                .iter()
                .map(serde_json::to_value)
                .collect::<std::result::Result<_, _>>()
                .map_err(|e| UserError::Format(e.to_string()))?,
        ),
        trainer: Some(serde_json::to_value(super::trainer::export(c)?).map_err(|e| UserError::Format(e.to_string()))?),
        collection_headings: Some(super::lists::export_headings(c)?),
        smart_lists: Some(super::lists::export_smart(c)?),
        quizzes: Some(
            super::quiz::export(c)?
                .iter()
                .map(serde_json::to_value)
                .collect::<std::result::Result<_, _>>()
                .map_err(|e| UserError::Format(e.to_string()))?,
        ),
        cross_links: Some(
            super::crosslinks::all_links(c)?
                .iter()
                .map(serde_json::to_value)
                .collect::<std::result::Result<_, _>>()
                .map_err(|e| UserError::Format(e.to_string()))?,
        ),
        chains: Some(
            super::crosslinks::all_chains(c)?
                .iter()
                .map(serde_json::to_value)
                .collect::<std::result::Result<_, _>>()
                .map_err(|e| UserError::Format(e.to_string()))?,
        ),
        reading: Some(
            super::reading::export(c)?
                .iter()
                .map(serde_json::to_value)
                .collect::<std::result::Result<_, _>>()
                .map_err(|e| UserError::Format(e.to_string()))?,
        ),
        audiobooks: Some(crate::audiobooks::backup::export(c)?),
        listening: Some(crate::audiobooks::backup::export_listening(c)?),
        extra: serde_json::Map::new(),
    })
}

pub(super) fn derive_key(password: &str, salt: &[u8], p: KdfParams) -> Result<[u8; 32]> {
    // Bounds against deliberately expensive files.
    if p.m < 8 || p.m > 1024 * 1024 || p.t == 0 || p.t > 10 || p.p == 0 || p.p > 8 {
        return Err(UserError::Format("invalid key derivation parameters".into()));
    }
    let params = Params::new(p.m, p.t, p.p, Some(32)).map_err(|e| UserError::Format(e.to_string()))?;
    let mut key = [0u8; 32];
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password_into(password.as_bytes(), salt, &mut key)
        .map_err(|e| UserError::Format(e.to_string()))?;
    Ok(key)
}

/// Produces the file content; encrypted if a password is given.
pub fn seal(data: &BackupData, password: Option<&str>, kdf: KdfParams) -> Result<Vec<u8>> {
    let env = match password.filter(|p| !p.is_empty()) {
        None => Envelope { format: FORMAT.into(), version: VERSION, encrypted: false, data: Some(data.clone()), kdf: None, nonce: None, ciphertext: None },
        Some(pw) => {
            let mut salt = [0u8; 16];
            let mut nonce = [0u8; 12];
            rand::rngs::OsRng.fill_bytes(&mut salt);
            rand::rngs::OsRng.fill_bytes(&mut nonce);
            let key = derive_key(pw, &salt, kdf)?;
            let plain = serde_json::to_vec(data).map_err(|e| UserError::Format(e.to_string()))?;
            let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| UserError::Decrypt)?;
            let ct = cipher.encrypt(Nonce::from_slice(&nonce), Payload { msg: &plain, aad: AAD }).map_err(|_| UserError::Decrypt)?;
            Envelope {
                format: FORMAT.into(),
                version: VERSION,
                encrypted: true,
                data: None,
                kdf: Some(Kdf { name: "argon2id".into(), params: kdf, salt: hex::encode(salt) }),
                nonce: Some(hex::encode(nonce)),
                ciphertext: Some(hex::encode(ct)),
            }
        }
    };
    serde_json::to_vec(&env).map_err(|e| UserError::Format(e.to_string()))
}

fn parse_envelope(bytes: &[u8]) -> Result<Envelope> {
    let env: Envelope = serde_json::from_slice(bytes).map_err(|_| UserError::Format("not a Socinus Studio backup".into()))?;
    if env.format != FORMAT {
        return Err(UserError::Format("not a Socinus Studio backup".into()));
    }
    if env.version > VERSION {
        return Err(UserError::Format(format!("backup from a newer version of Socinus Studio (format {})", env.version)));
    }
    Ok(env)
}

/// Whether a backup is encrypted (without opening it).
pub fn is_encrypted(bytes: &[u8]) -> Result<bool> {
    Ok(parse_envelope(bytes)?.encrypted)
}

/// Opens a backup.
pub fn open(bytes: &[u8], password: Option<&str>) -> Result<BackupData> {
    let env = parse_envelope(bytes)?;
    if !env.encrypted {
        return env.data.ok_or_else(|| UserError::Format("data missing".into()));
    }
    let pw = password.filter(|p| !p.is_empty()).ok_or(UserError::PasswordRequired)?;
    let kdf = env.kdf.ok_or_else(|| UserError::Format("key derivation missing".into()))?;
    if kdf.name != "argon2id" {
        return Err(UserError::Format(format!("unknown key derivation {}", kdf.name)));
    }
    let salt = hex::decode(&kdf.salt).map_err(|_| UserError::Format("salt".into()))?;
    let nonce = hex::decode(env.nonce.unwrap_or_default()).map_err(|_| UserError::Format("nonce".into()))?;
    let ct = hex::decode(env.ciphertext.unwrap_or_default()).map_err(|_| UserError::Format("ciphertext".into()))?;
    if nonce.len() != 12 || salt.len() < 8 {
        return Err(UserError::Format("header".into()));
    }
    let key = derive_key(pw, &salt, kdf.params)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| UserError::Decrypt)?;
    let plain = cipher.decrypt(Nonce::from_slice(&nonce), Payload { msg: &ct, aad: AAD }).map_err(|_| UserError::Decrypt)?;
    serde_json::from_slice(&plain).map_err(|e| UserError::Format(e.to_string()))
}

/// How a backup is imported.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ImportMode {
    /// Add to the existing data (identical entries are not duplicated).
    Merge,
    /// Delete the existing data first.
    Replace,
}

/// Imports a backup into the database (one transaction; an error leaves everything unchanged).
/// Returns the amounts of entries actually inserted. Entries this version cannot read are kept
/// (`user::unread`): a replacing restore replaces the kept entries of the kinds it carries.
pub fn restore(c: &mut Connection, data: &BackupData, mode: ImportMode) -> Result<Counts> {
    restore_with(c, data, mode, false)
}

/// The self-merge after an update (`unread::adopt`): `data` is this installation's own export
/// with the kept entries, merged into itself; what is still unreadable becomes the new kept set.
pub(super) fn restore_adopting(c: &mut Connection, data: &BackupData) -> Result<Counts> {
    restore_with(c, data, ImportMode::Merge, true)
}

fn restore_with(c: &mut Connection, data: &BackupData, mode: ImportMode, adopting: bool) -> Result<Counts> {
    let unread_path = super::unread::path_of(c);
    let mut found = super::unread::Found::default();
    let tx = c.transaction()?;
    // Paths the backup does not carry stay; their note and list stations are re-pointed below.
    let kept_stations = if mode == ImportMode::Replace && data.topic_paths.is_none() { Some(super::topicpaths::kept_targets(&tx)?) } else { None };
    if mode == ImportMode::Replace {
        // Sync (plan D12): a replacing restore must not send its deletions to every device. Capture
        // stops here; the sync joins the file again with merge on its next cycle.
        crate::sync::db::suspend_for_restore(&tx)?;
        tx.execute_batch(
            "DELETE FROM highlight; DELETE FROM note; DELETE FROM note_document; DELETE FROM folder; DELETE FROM tag;
             DELETE FROM tag_link; DELETE FROM collection; DELETE FROM collection_item;
             DELETE FROM bookmark; DELETE FROM history;",
        )?;
        if data.plans.is_some() {
            tx.execute_batch("DELETE FROM plan_state; DELETE FROM plan_day;")?;
        }
        if data.drill.is_some() {
            tx.execute_batch("DELETE FROM drill_card;")?;
        }
        if data.bookmark_categories.is_some() {
            tx.execute_batch("DELETE FROM bookmark_category;")?;
        }
        if data.custom_plans.is_some() {
            // Before the plans are merged: the trigger also deletes the progress of each plan.
            tx.execute_batch("DELETE FROM custom_plan;")?;
        }
        if data.prayer.is_some() {
            tx.execute_batch("DELETE FROM prayer_list; DELETE FROM prayer_item; DELETE FROM prayer_ref; DELETE FROM prayer_log;")?;
        }
        if data.memory.is_some() {
            tx.execute_batch("DELETE FROM memory_verse;")?;
        }
        if data.books.is_some() {
            tx.execute_batch("DELETE FROM book_project; DELETE FROM book_block;")?;
        }
        if data.highlight_labels.is_some() {
            tx.execute_batch("DELETE FROM highlight_label;")?;
        }
        if data.searches.is_some() {
            // Searches of tabs this version does not know (from a newer version) stay.
            let known = super::searches::KINDS.iter().map(|k| format!("'{k}'")).collect::<Vec<_>>().join(", ");
            tx.execute_batch(&format!("DELETE FROM saved_search WHERE kind IN ({known});"))?;
        }
        if data.ranges.is_some() {
            tx.execute_batch("DELETE FROM search_range;")?;
        }
        if data.preaching.is_some() {
            tx.execute_batch("DELETE FROM preaching_entry; DELETE FROM preaching_passage; DELETE FROM preaching_mark;")?;
        }
        if data.topic_paths.is_some() {
            tx.execute_batch("DELETE FROM topic_path; DELETE FROM topic_station;")?;
        }
        if data.illustrations.is_some() {
            tx.execute_batch("DELETE FROM illustration; DELETE FROM illustration_tag; DELETE FROM illustration_passage;")?;
        }
        if data.trainer.is_some() {
            super::trainer::clear(&tx)?;
        }
        // the headings went with their lists (trigger); stray ones of a damaged file as well
        tx.execute_batch("DELETE FROM collection_heading;")?;
        if data.smart_lists.is_some() {
            tx.execute_batch("DELETE FROM smart_list;")?;
        }
        if data.quizzes.is_some() {
            tx.execute_batch("DELETE FROM quiz;")?;
        }
        if data.cross_links.is_some() {
            tx.execute_batch("DELETE FROM cross_link;")?;
        }
        if data.chains.is_some() {
            tx.execute_batch("DELETE FROM chain; DELETE FROM chain_member;")?;
        }
        if data.reading.is_some() {
            super::reading::reset(&tx)?;
        }
        crate::audiobooks::backup::clear(&tx, data.audiobooks.is_some(), data.listening.is_some())?;
    }
    // Duplicates are found through sets of what was there before the merge (one lookup per row,
    // not a scan of every existing row: a large merge runs inside the user.db lock).
    let mut n = Counts::default();
    let existing_h: HashSet<(Anchor, String, String)> = model::all_highlights(&tx)?.into_iter().map(|e| (e.anchor, e.color, e.style)).collect();
    for h in &data.highlights {
        if existing_h.contains(&(h.anchor.clone(), h.color.clone(), h.style.clone())) {
            continue;
        }
        add_highlight_tx(&tx, h)?;
        n.highlights += 1;
    }
    let existing_n: HashSet<(Anchor, String)> = model::all_notes(&tx)?.into_iter().map(|e| (e.anchor, e.body)).collect();
    for note in &data.notes {
        if existing_n.contains(&(note.anchor.clone(), note.body.clone())) {
            continue;
        }
        add_note_tx(&tx, note)?;
        n.notes += 1;
    }
    // Folders merge by name; documents keep their folder.
    let mut folder_map = std::collections::HashMap::new();
    let mut folder_ids: std::collections::HashMap<String, i64> = model::list_folders(&tx)?.into_iter().map(|e| (e.name, e.id)).collect();
    for f in &data.folders {
        let id = match folder_ids.get(&f.name) {
            Some(id) => *id,
            None => {
                let id = model::create_folder(&tx, &f.name)?.id;
                folder_ids.insert(f.name.clone(), id);
                id
            }
        };
        folder_map.insert(f.id, id);
    }
    // Where each document of the backup is now (its own insert, or the identical document that was
    // there already): topic-path note stations follow it there (audit F12).
    let mut doc_map: std::collections::HashMap<i64, i64> = std::collections::HashMap::new();
    let mut existing_d: std::collections::HashMap<(String, String, String), Vec<i64>> = std::collections::HashMap::new();
    for e in model::all_documents(&tx)? {
        existing_d.entry((e.title, e.kind, e.doc.to_string())).or_default().push(e.id);
    }
    for ids in existing_d.values_mut() {
        ids.sort_unstable();
    }
    // Identical documents pair up in order: the n-th identical document of the backup maps to the
    // n-th identical one here (by id; the last one when there are fewer), so merging the same backup
    // again maps every station to the same document.
    let mut identical_seen: std::collections::HashMap<(String, String, String), usize> = std::collections::HashMap::new();
    let mut in_order: Vec<&NoteDocument> = data.documents.iter().collect();
    in_order.sort_by_key(|d| d.id);
    for d in in_order {
        let key = (d.title.clone(), d.kind.clone(), d.doc.to_string());
        if let Some(ids) = existing_d.get(&key) {
            let k = identical_seen.entry(key).or_insert(0);
            doc_map.insert(d.id, ids[(*k).min(ids.len() - 1)]);
            *k += 1;
            continue;
        }
        // (two identical documents of one backup stay two: a replacing restore must keep both)
        let id = add_document_tx(&tx, d, d.folder_id.and_then(|f| folder_map.get(&f).copied()))?;
        doc_map.insert(d.id, id);
        n.documents += 1;
    }
    let existing_c = model::list_collections(&tx)?;
    // Where each verse list of the backup went (merged by name): topic-path list stations follow.
    let mut list_map: std::collections::HashMap<i64, i64> = std::collections::HashMap::new();
    let mut headings: Vec<super::lists::Heading> = Vec::new();
    let mut unread_headings: Vec<&serde_json::Value> = Vec::new();
    for v in data.collection_headings.iter().flatten() {
        match serde_json::from_value(v.clone()) {
            Ok(h) => headings.push(h),
            Err(_) => unread_headings.push(v),
        }
    }
    for col in &data.collections {
        // A collection with the same name receives the items (without duplicates).
        let target = match existing_c.iter().find(|e| e.name == col.name) {
            Some(e) => e.id,
            None => {
                n.collections += 1;
                model::create_collection(&tx, &col.name, &col.description)?.id
            }
        };
        list_map.insert(col.id, target);
        // Entries the list has already (synced from another device: notes and headings are local)
        // by anchor: their empty note takes the backup's, and they keep their place among the
        // backup's headings when those are new here.
        let present: std::collections::HashMap<Anchor, (i64, bool)> =
            model::list_items(&tx, target)?.into_iter().map(|p| (p.anchor, (p.id, p.note.is_empty()))).collect();
        let own: Vec<&super::lists::Heading> = headings.iter().filter(|h| h.collection_id == col.id).collect();
        let titles_here: HashSet<String> = super::lists::headings(&tx, target)?.into_iter().map(|h| h.title).collect();
        let new_headings = own.iter().any(|h| !titles_here.contains(h.title.trim()));
        let mut items: Vec<&CollectionItem> = data.collection_items.iter().filter(|i| i.collection_id == col.id).collect();
        items.sort_by_key(|i| (i.position, i.id));
        // entries and headings in the backup's order (at an equal position the heading first)
        let mut rows: Vec<(i64, u8, i64, super::lists::RestoreRow<'_>)> = Vec::new();
        for item in items {
            if let Some(&(id, note_empty)) = present.get(&item.anchor) {
                if note_empty && !item.note.is_empty() {
                    super::lists::set_item_note(&tx, id, &item.note)?;
                }
                if new_headings {
                    rows.push((item.position, 1, item.id, super::lists::RestoreRow::Item(id)));
                }
                continue;
            }
            let added = model::add_item(&tx, target, &item.anchor, &item.label)?;
            if !item.note.is_empty() {
                super::lists::set_item_note(&tx, added.id, &item.note)?;
            }
            rows.push((item.position, 1, item.id, super::lists::RestoreRow::Item(added.id)));
            n.collection_items += 1;
        }
        if !own.is_empty() {
            rows.extend(own.iter().map(|h| (h.position, 0, h.id, super::lists::RestoreRow::Heading(h.title.as_str()))));
            rows.sort_by_key(|r| (r.0, r.1, r.2));
            let order: Vec<super::lists::RestoreRow<'_>> = rows.iter().map(|r| r.3).collect();
            n.collection_headings += super::lists::restore_order(&tx, target, &order)?;
        }
    }
    for v in unread_headings {
        if let Some(v) = super::unread::translate("collectionHeadings", v.clone(), &doc_map, &list_map) {
            found.push("collectionHeadings", &v);
        }
    }
    for value in data.smart_lists.iter().flatten().take(super::lists::MAX_SMART_LISTS as usize) {
        match serde_json::from_value::<super::lists::SmartList>(value.clone()) {
            Ok(s) => {
                if super::lists::merge_smart(&tx, &s).unwrap_or(false) {
                    n.smart_lists += 1;
                }
            }
            Err(_) => found.push("smartLists", value),
        }
    }
    // Bookmark categories merge by name; bookmarks keep category, note and manual order.
    // Categories that cannot be placed (empty name, limit reached) are skipped; their bookmarks come without.
    let merged = super::bookmarks::merge_categories(&tx, data.bookmark_categories.as_deref().unwrap_or_default())?;
    n.bookmark_categories = merged.created;
    n.categories_skipped = merged.skipped;
    let mut bookmarks: Vec<&Bookmark> = data.bookmarks.iter().collect();
    bookmarks.sort_by_key(|b| (b.position, b.created_at, b.id));
    let mut present: std::collections::HashSet<Anchor> = model::list_bookmarks(&tx)?.into_iter().map(|b| b.anchor).collect();
    for b in bookmarks {
        if !present.insert(b.anchor.clone()) {
            continue;
        }
        let added = model::insert_bookmark(&tx, &b.anchor, &b.label)?;
        // Keep the original time of the bookmark.
        let category = b.category_id.and_then(|old| merged.map.get(&old).copied());
        tx.execute(
            "UPDATE bookmark SET created_at = ?2, category_id = ?3, note = ?4 WHERE id = ?1",
            rusqlite::params![added.id, b.created_at, category, b.note],
        )?;
        n.bookmarks += 1;
    }
    for p in data.plans.iter().flatten() {
        if super::plans::merge(&tx, p)? {
            n.plans += 1;
        }
    }
    for value in data.custom_plans.iter().flatten() {
        // A plan this version cannot read or that fails the bounds is skipped (and counted).
        let Ok(p) = serde_json::from_value::<super::custom_plans::CustomPlan>(value.clone()) else {
            n.custom_plans_skipped += 1;
            found.push("customPlans", value);
            continue;
        };
        match super::custom_plans::merge(&tx, &p) {
            Ok(true) => n.custom_plans += 1,
            Ok(false) => {}
            Err(UserError::Invalid(_)) => n.custom_plans_skipped += 1,
            Err(e) => return Err(e),
        }
    }
    for card in data.drill.iter().flatten() {
        if super::drill::merge(&tx, card)? {
            n.drill += 1;
        }
    }
    for list in data.prayer.iter().flatten() {
        n.prayer += super::prayer::merge(&tx, list)?;
    }
    for v in data.memory.iter().flatten() {
        if super::memory::merge(&tx, v)? {
            n.memory += 1;
        }
    }
    let mut books = super::bookbuilder::Merger::new(&tx)?;
    for value in data.books.iter().flatten() {
        if super::bookbuilder::BackupBook::deserialize(value).is_err() {
            found.push("books", value);
        }
        match books.add_value(&tx, value)? {
            super::bookbuilder::Merged::Added => n.books += 1,
            super::bookbuilder::Merged::Duplicate => {}
            super::bookbuilder::Merged::Skipped => n.books_skipped += 1,
        }
    }
    for l in data.highlight_labels.iter().flatten() {
        if super::highlights::merge_label(&tx, l)? {
            n.highlight_labels += 1;
        }
    }
    for value in data.searches.iter().flatten() {
        let Ok(search) = serde_json::from_value::<super::searches::SavedSearch>(value.clone()) else {
            n.searches_skipped += 1;
            found.push("searches", value);
            continue;
        };
        match super::searches::merge(&tx, &search)? {
            super::searches::Merged::Added => n.searches += 1,
            super::searches::Merged::Same => {}
            super::searches::Merged::Skipped => n.searches_skipped += 1,
        }
    }
    for value in data.ranges.iter().flatten() {
        let Ok(r) = serde_json::from_value::<super::ranges::SearchRange>(value.clone()) else {
            n.searches_skipped += 1;
            found.push("ranges", value);
            continue;
        };
        match super::ranges::merge(&tx, &r)? {
            super::searches::Merged::Added => n.searches += 1,
            super::searches::Merged::Same => {}
            super::searches::Merged::Skipped => n.searches_skipped += 1,
        }
    }
    for value in data.preaching.iter().flatten().take(super::preaching::MAX_ENTRIES as usize) {
        match serde_json::from_value::<super::preaching::Entry>(value.clone()) {
            Ok(e) => {
                if super::preaching::merge(&tx, &e)? {
                    n.preaching += 1;
                }
            }
            Err(_) => found.push("preaching", value),
        }
    }
    if let Some(kept) = &kept_stations {
        super::topicpaths::retarget_kept(&tx, kept)?;
    }
    if data.topic_paths.is_some() {
        // Note and verse-list stations follow their note or list to where the merge above put it
        // (audit F12): a document to its own insert or to the identical document that was there
        // already, a list to the list of the same name that received its entries. Every document
        // and list of the backup passes the merge, so a station whose target is not in the backup
        // is the only one left without a target (it becomes empty, as before).
        let docs = &doc_map;
        let lists = &list_map;
        for value in data.topic_paths.iter().flatten().take(super::topicpaths::MAX_PATHS as usize) {
            match serde_json::from_value::<super::topicpaths::TopicPath>(value.clone()) {
                Ok(p) => {
                    if super::topicpaths::merge(&tx, &p, docs, lists)? {
                        n.topic_paths += 1;
                    }
                }
                Err(_) => {
                    if let Some(v) = super::unread::translate("topicPaths", value.clone(), docs, lists) {
                        found.push("topicPaths", &v);
                    }
                }
            }
        }
    }
    for value in data.illustrations.iter().flatten().take(super::illustrations::MAX_ILLUSTRATIONS as usize) {
        match serde_json::from_value::<super::illustrations::Illustration>(value.clone()) {
            Ok(it) => {
                if super::illustrations::merge(&tx, &it)? {
                    n.illustrations += 1;
                }
            }
            Err(_) => found.push("illustrations", value),
        }
    }
    if let Some(v) = &data.trainer {
        match serde_json::from_value::<super::trainer::TrainerBackup>(v.clone()) {
            Ok(t) => n.trainer += super::trainer::merge(&tx, &t)?,
            Err(_) => found.trainer = Some(v.clone()),
        }
    }
    for value in data.quizzes.iter().flatten().take(super::quiz::MAX_QUIZZES as usize) {
        match serde_json::from_value::<super::quiz::Quiz>(value.clone()) {
            Ok(it) => {
                if super::quiz::merge(&tx, &it)? {
                    n.quizzes += 1;
                }
            }
            Err(_) => found.push("quizzes", value),
        }
    }
    for value in data.cross_links.iter().flatten().take(super::crosslinks::MAX_LINKS as usize) {
        match serde_json::from_value::<super::crosslinks::CrossLink>(value.clone()) {
            Ok(l) => {
                if super::crosslinks::merge_link(&tx, &l)? == super::crosslinks::Merged::Added {
                    n.cross_links += 1;
                }
            }
            Err(_) => found.push("crossLinks", value),
        }
    }
    for value in data.chains.iter().flatten().take(super::crosslinks::MAX_CHAINS as usize) {
        match serde_json::from_value::<super::crosslinks::Chain>(value.clone()) {
            Ok(chain) => {
                if super::crosslinks::merge_chain(&tx, &chain)? == super::crosslinks::Merged::Added {
                    n.chains += 1;
                }
            }
            Err(_) => found.push("chains", value),
        }
    }
    if let Some(values) = &data.reading {
        // Unreadable or invalid entries are skipped; the same reading is stored once.
        let mut entries: Vec<super::reading::Entry> = Vec::new();
        for v in values.iter().take(super::reading::MAX_ROWS as usize) {
            match serde_json::from_value(v.clone()) {
                Ok(e) => entries.push(e),
                Err(_) => found.push("reading", v),
            }
        }
        n.reading += super::reading::import_at_most(&tx, &entries, super::reading::MAX_ROWS as usize)?.added;
    }
    if let Some(values) = &data.audiobooks {
        let taken = crate::audiobooks::backup::restore(&tx, values, &mut found)?;
        n.audiobooks += taken.places;
        n.audiobook_bookmarks += taken.bookmarks;
    }
    if let Some(listening) = &data.listening {
        n.listening += crate::audiobooks::backup::restore_listening(&tx, listening)?;
    }
    // A visit that is there already (same place, same time: the same backup merged twice) is not
    // added again; only real inserts are counted (audit F10).
    let visited: HashSet<(Anchor, i64)> = if mode == ImportMode::Merge {
        let mut stmt = tx.prepare(&format!("SELECT {}, visited_at FROM history", super::ANCHOR_COLUMNS))?;
        let rows = stmt.query_map([], |r| Ok((Anchor::from_row(r, 0)?, r.get::<_, i64>(11)?)))?;
        rows.collect::<rusqlite::Result<_>>()?
    } else {
        HashSet::new()
    };
    let mut history: Vec<&HistoryEntry> = data.history.iter().collect();
    history.sort_by_key(|h| h.visited_at);
    for h in history {
        if visited.contains(&(h.anchor.clone(), h.visited_at)) {
            continue;
        }
        h.anchor.validate()?;
        let mut values: Vec<rusqlite::types::Value> = h.anchor.values().to_vec();
        values.push(h.visited_at.into());
        tx.execute(
            &format!("INSERT INTO history ({}, visited_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", super::ANCHOR_COLUMNS),
            rusqlite::params_from_iter(values),
        )?;
        n.history += 1;
    }
    tx.execute(
        "DELETE FROM history WHERE id NOT IN (SELECT id FROM history ORDER BY visited_at DESC, id DESC LIMIT ?1)",
        [model::HISTORY_KEEP],
    )?;
    // Entries this version cannot read are kept beside user.db (audit F11): staged before the
    // commit (too much refuses the whole restore), moved into place after it.
    found.unknown = data.extra.clone();
    n.kept = found.count();
    let staged = match &unread_path {
        Some(path) => {
            let present = present_keys(data);
            let current = super::unread::load_path_pub(path);
            if adopting && found.trainer.is_none() {
                // a kept trainer is exported only without own trainer data: keep it as it was
                if let Some(t) = current.entries.get(super::unread::TRAINER) {
                    if serde_json::from_value::<super::trainer::TrainerBackup>(t.clone()).is_err() {
                        found.trainer = Some(t.clone());
                        n.kept += 1;
                    }
                }
            }
            // adopting: what is still unreadable is the whole new set (the rest became data)
            let (base, apply) = if adopting {
                (super::unread::Unread::default(), super::unread::Apply::Merge)
            } else if mode == ImportMode::Replace {
                (current.clone(), super::unread::Apply::Replace)
            } else {
                (current.clone(), super::unread::Apply::Merge)
            };
            let next = super::unread::apply(base, &present, found, apply);
            let same = if adopting { next == current } else { next.entries == current.entries };
            if same { None } else { Some(super::unread::stage(path, &next)?) }
        }
        None => None,
    };
    tx.commit()?;
    if let Some(staged) = staged {
        if let Err(e) = staged.commit() {
            log::error!("restore: the entries this version cannot read could not be kept: {e}");
        }
    }
    Ok(n)
}

/// Every key of `data` this version knows (fields of [`BackupData`] in their JSON names). A kept
/// key of a newer version is never written under one of these.
pub const KNOWN_KEYS: &[&str] = &[
    "createdAt", "highlights", "notes", "documents", "folders", "collections", "collectionItems", "bookmarks", "history", "plans", "drill",
    "bookmarkCategories", "customPlans", "prayer", "memory", "highlightLabels", "searches", "books", "ranges", "preaching", "topicPaths",
    "illustrations", "trainer", "collectionHeadings", "smartLists", "quizzes", "crossLinks", "chains", "reading",
    "audiobooks", "listening",
];

/// The `data` keys a backup carries that entries can be kept under (a replacing restore clears
/// what is kept under them): the JSON-valued kinds it has and its unknown keys.
fn present_keys(data: &BackupData) -> Vec<String> {
    let lists = [
        ("customPlans", data.custom_plans.is_some()),
        ("searches", data.searches.is_some()),
        ("ranges", data.ranges.is_some()),
        ("books", data.books.is_some()),
        ("preaching", data.preaching.is_some()),
        ("topicPaths", data.topic_paths.is_some()),
        ("illustrations", data.illustrations.is_some()),
        ("collectionHeadings", data.collection_headings.is_some()),
        ("smartLists", data.smart_lists.is_some()),
        ("quizzes", data.quizzes.is_some()),
        ("crossLinks", data.cross_links.is_some()),
        ("chains", data.chains.is_some()),
        ("reading", data.reading.is_some()),
        ("audiobooks", data.audiobooks.is_some()),
        ("listening", data.listening.is_some()),
        (super::unread::TRAINER, data.trainer.is_some()),
    ];
    let mut keys: Vec<String> = data.extra.keys().cloned().collect();
    keys.extend(lists.iter().filter(|(_, has)| *has).map(|(k, _)| k.to_string()));
    keys
}

/// Inserts a highlight with its original times (the model function stamps the current time).
pub(super) fn add_highlight_tx(tx: &rusqlite::Transaction<'_>, h: &Highlight) -> Result<i64> {
    let added = model::add_highlight(tx, &h.anchor, &h.color, &h.style)?;
    tx.execute("UPDATE highlight SET created_at = ?2, updated_at = ?3 WHERE id = ?1", rusqlite::params![added.id, h.created_at, h.updated_at])?;
    Ok(added.id)
}

// The model functions for notes and documents open their own transactions; within the import
// transaction these helpers use a savepoint instead.
pub(super) fn add_note_tx(tx: &rusqlite::Transaction<'_>, note: &Note) -> Result<i64> {
    tx.execute_batch("SAVEPOINT import_note")?;
    let r = (|| -> Result<i64> {
        let mut values: Vec<rusqlite::types::Value> = note.anchor.values().to_vec();
        note.anchor.validate()?;
        values.extend([note.body.clone().into(), note.created_at.into(), note.updated_at.into()]);
        tx.execute(
            &format!("INSERT INTO note ({}, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", super::ANCHOR_COLUMNS),
            rusqlite::params_from_iter(values),
        )?;
        let id = tx.last_insert_rowid();
        model::set_tags(tx, "note", id, &note.tags)?;
        Ok(id)
    })();
    finish_savepoint(tx, "import_note", r)
}

pub(super) fn add_document_tx(tx: &rusqlite::Transaction<'_>, d: &NoteDocument, folder_id: Option<i64>) -> Result<i64> {
    tx.execute_batch("SAVEPOINT import_doc")?;
    let r = (|| -> Result<i64> {
        let (clean, text) = super::structured::sanitize(&d.kind, &d.doc)?;
        tx.execute(
            "INSERT INTO note_document (title, kind, folder_id, doc_json, plain_text, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params![d.title, d.kind, folder_id, clean.to_string(), text, d.created_at, d.updated_at],
        )?;
        let id = tx.last_insert_rowid();
        model::set_tags(tx, "document", id, &d.tags)?;
        Ok(id)
    })();
    finish_savepoint(tx, "import_doc", r)
}

fn finish_savepoint<T>(tx: &rusqlite::Transaction<'_>, name: &str, r: Result<T>) -> Result<T> {
    match r {
        Ok(v) => {
            tx.execute_batch(&format!("RELEASE {name}"))?;
            Ok(v)
        }
        Err(e) => {
            tx.execute_batch(&format!("ROLLBACK TO {name}; RELEASE {name}"))?;
            Err(e)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::user::{open_memory, Anchor};
    use serde_json::json;

    const FAST: KdfParams = KdfParams { m: 64, t: 1, p: 1 };

    fn sample() -> Connection {
        let mut c = open_memory().unwrap();
        let v = Anchor::Bible { version: None, canon_from: 43_003_016, canon_to: 43_003_016, word_from: None, word_to: None };
        model::add_highlight(&c, &v, "green", "fill").unwrap();
        model::add_note(&mut c, &v, "Gott liebt die Welt", &["Liebe".into()]).unwrap();
        model::create_document(&mut c, "note", None, "Studie", &json!({"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Hallo"}]}]}), &["X".into()]).unwrap();
        let folder = model::create_folder(&c, "Hauskreis").unwrap();
        let study = json!({"type":"study","passage":{"canonFrom":59001019,"canonTo":59001027},"version":"LUT1912","lang":"de",
            "sections":[{"kind":"observe","title":"Beobachten","questions":[{"id":"o1","text":"Was hörst du?","answer":"Gottes Wort"}]}]});
        model::create_document(&mut c, "study", Some(folder.id), "Jak 1,19–27", &study, &[]).unwrap();
        let col = model::create_collection(&c, "Liebe", "").unwrap();
        model::add_item(&c, col.id, &v, "").unwrap();
        model::add_bookmark(&c, &v, "").unwrap();
        model::add_history(&c, &v).unwrap();
        crate::user::highlights::set_label(&c, "green", "Liebe").unwrap();
        c
    }

    #[test]
    fn plain_roundtrip_and_merge_without_duplicates() {
        let mut c = sample();
        let data = collect(&c).unwrap();
        let bytes = seal(&data, None, FAST).unwrap();
        assert!(!is_encrypted(&bytes).unwrap());
        let back = open(&bytes, None).unwrap();
        assert_eq!(back.counts(), data.counts());

        let n = restore(&mut c, &back, ImportMode::Merge).unwrap();
        assert_eq!((n.highlights, n.notes, n.documents, n.collections, n.collection_items, n.bookmarks), (0, 0, 0, 0, 0, 0));

        let mut fresh = open_memory().unwrap();
        let n = restore(&mut fresh, &back, ImportMode::Merge).unwrap();
        assert_eq!(n.highlights, 1);
        assert_eq!(n.highlight_labels, 1);
        assert_eq!(crate::user::highlights::labels(&fresh).unwrap()[0].name, "Liebe");
        assert_eq!(n.collection_items, 1);
        assert_eq!(n.documents, 2);
        assert_eq!(model::all_notes(&fresh).unwrap()[0].tags, vec!["Liebe"]);
        let study = model::all_documents(&fresh).unwrap().into_iter().find(|d| d.kind == "study").expect("study restored");
        let folder = model::list_folders(&fresh).unwrap();
        assert_eq!(folder[0].name, "Hauskreis");
        assert_eq!(study.folder_id, Some(folder[0].id));
        assert_eq!(study.doc["sections"][0]["questions"][0]["answer"], "Gottes Wort");
    }

    fn from<T: serde::de::DeserializeOwned>(v: serde_json::Value) -> T {
        serde_json::from_value(v).unwrap()
    }

    /// `sample()` plus one quiz, illustration, preaching entry, search range and a topic path whose
    /// station is the note document "Studie".
    fn sample_with_paths() -> Connection {
        let src = sample();
        let doc_id = model::all_documents(&src).unwrap().into_iter().find(|d| d.title == "Studie").unwrap().id;
        super::super::quiz::create(&src, &from(json!({ "title": "Quiz", "body": { "lang": "de" } }))).unwrap();
        super::super::illustrations::create(&src, &from(json!({ "kind": "story", "title": "Geschichte" }))).unwrap();
        super::super::preaching::create(&src, &from(json!({ "heldAt": 1_765_000_000_000i64, "kind": "manual", "title": "Predigt", "passages": [[43_003_016, 43_003_016]] })))
            .unwrap();
        super::super::ranges::create(&src, &from(json!({ "name": "Paulus", "spec": "Röm", "spans": [[45_000_000, 45_999_999]] }))).unwrap();
        super::super::topicpaths::create(&src, &from(json!({ "title": "Weg", "stations": [{ "kind": "note", "target": doc_id.to_string() }] }))).unwrap();
        src
    }

    /// Audit F10: a merge counts only what it really inserted. The same backup merged a second
    /// time adds nothing and counts nothing, and does not double the history.
    #[test]
    fn a_second_merge_adds_and_counts_nothing() {
        let data = collect(&sample_with_paths()).unwrap();
        let mut dst = open_memory().unwrap();
        let first = restore(&mut dst, &data, ImportMode::Merge).unwrap();
        assert_eq!(
            (first.quizzes, first.illustrations, first.preaching, first.topic_paths, first.searches, first.history, first.documents),
            (1, 1, 1, 1, 1, 1, 2)
        );
        let second = restore(&mut dst, &data, ImportMode::Merge).unwrap();
        assert_eq!(second, Counts::default(), "nothing new: nothing counted");
        let visits: i64 = dst.query_row("SELECT count(*) FROM history", [], |r| r.get(0)).unwrap();
        assert_eq!(visits, 1, "the same visit is not added twice");
        for (table, n) in [("quiz", 1), ("illustration", 1), ("preaching_entry", 1), ("topic_path", 1), ("search_range", 1), ("note_document", 2)] {
            let have: i64 = dst.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0)).unwrap();
            assert_eq!(have, n, "{table}");
        }
    }

    /// Audit F12: a topic-path note station follows its document to where the merge put it, not to
    /// the oldest document of the same title.
    #[test]
    fn topic_path_note_stations_follow_their_own_document() {
        let data = collect(&sample_with_paths()).unwrap();
        let mut dst = open_memory().unwrap();
        // An older, different document with the same title and kind.
        let other = model::create_document(&mut dst, "note", None, "Studie", &json!({"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Andere"}]}]}), &[]).unwrap();
        restore(&mut dst, &data, ImportMode::Merge).unwrap();
        let target = |c: &Connection| -> i64 {
            let paths = super::super::topicpaths::list(c).unwrap();
            super::super::topicpaths::get(c, paths[0].id).unwrap().stations[0].target.parse().unwrap()
        };
        let restored = model::all_documents(&dst).unwrap().into_iter().find(|d| d.title == "Studie" && d.id != other.id).unwrap();
        assert_ne!(target(&dst), other.id, "not the oldest document of that title");
        assert_eq!(target(&dst), restored.id, "the backup's own document");
        // The identical document already there: the station points to it (nothing is inserted).
        let mut again = open_memory().unwrap();
        restore(&mut again, &data, ImportMode::Merge).unwrap();
        let doc = model::all_documents(&again).unwrap().into_iter().find(|d| d.title == "Studie").unwrap();
        super::super::topicpaths::delete(&again, super::super::topicpaths::list(&again).unwrap()[0].id).unwrap();
        let n = restore(&mut again, &data, ImportMode::Merge).unwrap();
        assert_eq!((n.documents, n.topic_paths), (0, 1));
        assert_eq!(target(&again), doc.id);
        // A replacing restore maps to the re-inserted document as well.
        restore(&mut dst, &data, ImportMode::Replace).unwrap();
        let only = model::all_documents(&dst).unwrap().into_iter().find(|d| d.title == "Studie").unwrap();
        assert_eq!(target(&dst), only.id);
    }

    /// A file database in a fresh temporary folder (the kept entries live beside it).
    fn file_db(name: &str) -> (std::path::PathBuf, Connection) {
        let dir = std::env::temp_dir().join(format!("ss-unread-{name}-{}", rand::random::<u32>()));
        std::fs::create_dir_all(&dir).unwrap();
        let c = crate::user::open_db(&dir.join("user.db")).unwrap();
        (dir, c)
    }

    /// A backup as a newer version writes it: one readable quiz, one quiz with a question kind this
    /// version does not know, a chain in a newer shape, a topic path in a newer shape whose note
    /// station points to the backup's document 1, and a kind this version does not know at all.
    fn newer_backup() -> BackupData {
        let src = open_memory().unwrap();
        super::super::quiz::create(&src, &from(json!({ "title": "Lesbar", "body": { "lang": "de" } }))).unwrap();
        let mut data = collect(&src).unwrap();
        let mut newer_quiz = data.quizzes.as_ref().unwrap()[0].clone();
        newer_quiz["uid"] = json!("newer-quiz-0001");
        newer_quiz["title"] = json!("Neuer");
        newer_quiz["body"]["questions"] = json!([{ "id": "q1", "kind": "matching", "prompt": "?", "pairs": [["a", "b"]] }]);
        data.quizzes.as_mut().unwrap().push(newer_quiz);
        data.chains = Some(vec![json!({ "title": "Kette", "layers": 2 })]);
        data.documents = vec![NoteDocument {
            id: 1,
            title: "Notiz".into(),
            kind: "note".into(),
            folder_id: None,
            doc: json!({"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Hallo"}]}]}),
            tags: vec![],
            created_at: 1,
            updated_at: 1,
        }];
        data.topic_paths = Some(vec![json!({ "title": "Weg", "mood": "new", "stations": [{ "kind": "note", "target": "1" }, { "kind": "bible", "range": [43_003_016, 43_003_016] }] })]);
        data.extra.insert("flashcards".into(), json!([{ "front": "agape", "back": "Liebe" }]));
        data
    }

    fn kept_titles(data: &BackupData) -> Vec<String> {
        data.quizzes.iter().flatten().filter_map(|q| q["title"].as_str().map(str::to_string)).collect()
    }

    /// Audit F11 (owner decision 2026-12-17): a replacing restore from a newer version's backup
    /// keeps what this version cannot read, and every later export carries it again unchanged.
    #[test]
    fn unreadable_entries_survive_a_replace_and_the_next_export() {
        let data = newer_backup();
        // Through the file format, as a newer version wrote it.
        let data = open(&seal(&data, None, FAST).unwrap(), None).unwrap();
        assert!(data.extra.contains_key("flashcards"), "unknown keys are read, not dropped");
        let (dir, mut c) = file_db("replace");
        super::super::quiz::create(&c, &from(json!({ "title": "Alt", "body": { "lang": "de" } }))).unwrap();
        let n = restore(&mut c, &data, ImportMode::Replace).unwrap();
        assert_eq!(n.quizzes, 1, "the readable quiz is restored");
        assert_eq!(n.kept, 4, "newer quiz, chain, topic path and the unknown kind are kept");
        let titles: Vec<String> = super::super::quiz::list(&c).unwrap().into_iter().map(|q| q.title).collect();
        assert_eq!(titles, vec!["Lesbar"], "Replace replaced the quizzes");
        let doc_here = model::all_documents(&c).unwrap()[0].id;
        assert!(dir.join("user.db.unread.json").exists());

        // The next export carries them again, unchanged (the topic path now points into this
        // installation's ids).
        let out = collect(&c).unwrap();
        assert_eq!(kept_titles(&out), vec!["Lesbar", "Neuer"]);
        assert_eq!(out.quizzes.as_ref().unwrap()[1]["body"]["questions"][0]["kind"], "matching");
        assert_eq!(out.chains.as_ref().unwrap(), &vec![json!({ "title": "Kette", "layers": 2 })]);
        assert_eq!(out.extra["flashcards"], json!([{ "front": "agape", "back": "Liebe" }]));
        let path = out.topic_paths.as_ref().unwrap().iter().find(|p| p["mood"] == "new").unwrap();
        assert_eq!(path["stations"][0]["target"], json!(doc_here.to_string()));
        let bytes = seal(&out, None, FAST).unwrap();
        let text = String::from_utf8(bytes.clone()).unwrap();
        assert_eq!(text.matches("\"flashcards\"").count(), 1, "one key, once");

        // A second installation of this version restores that export: still kept, still exported.
        let (dir2, mut other) = file_db("again");
        let n = restore(&mut other, &open(&bytes, None).unwrap(), ImportMode::Replace).unwrap();
        assert_eq!(n.kept, 4);
        assert_eq!(kept_titles(&collect(&other).unwrap()), vec!["Lesbar", "Neuer"]);
        // Merging the same backup again keeps each entry once.
        restore(&mut other, &open(&bytes, None).unwrap(), ImportMode::Merge).unwrap();
        let again = collect(&other).unwrap();
        assert_eq!(kept_titles(&again), vec!["Lesbar", "Neuer"]);
        assert_eq!(again.chains.as_ref().unwrap().len(), 1);
        // A replacing restore of a backup with quizzes but no unreadable ones clears the kept
        // quizzes only; the other kept kinds stay.
        let plain = collect(&open_memory().unwrap()).unwrap();
        restore(&mut other, &plain, ImportMode::Replace).unwrap();
        let after = collect(&other).unwrap();
        assert!(kept_titles(&after).is_empty());
        assert!(after.chains.as_ref().unwrap().is_empty(), "the backup carries chains: replaced");
        assert!(after.extra.contains_key("flashcards"), "a kind the backup does not carry stays");
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&dir2);
    }

    /// A restore that fails leaves the kept entries as they were; a database without a file only
    /// counts them.
    #[test]
    fn kept_entries_follow_the_transaction() {
        let data = newer_backup();
        let mut mem = open_memory().unwrap();
        assert_eq!(restore(&mut mem, &data, ImportMode::Replace).unwrap().kept, 4);
        assert!(collect(&mem).unwrap().extra.is_empty(), "no file, nothing kept");
        let (dir, mut c) = file_db("fail");
        restore(&mut c, &data, ImportMode::Replace).unwrap();
        let before = std::fs::read(dir.join("user.db.unread.json")).unwrap();
        let mut broken = data.clone();
        broken.extra.insert("other".into(), json!(1));
        broken.history = vec![HistoryEntry { id: 1, anchor: Anchor::Bible { version: None, canon_from: 5, canon_to: 1, word_from: None, word_to: None }, visited_at: 1 }];
        assert!(restore(&mut c, &broken, ImportMode::Replace).is_err(), "an invalid anchor fails the restore");
        assert_eq!(std::fs::read(dir.join("user.db.unread.json")).unwrap(), before, "the kept entries are unchanged");
        assert!(!dir.join("user.db.unread.json.tmp").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// After an update the kept entries are offered to the new version once: what it reads becomes
    /// data, the rest stays kept.
    #[test]
    fn kept_entries_are_adopted_after_an_update() {
        let (dir, mut c) = file_db("adopt");
        restore(&mut c, &newer_backup(), ImportMode::Replace).unwrap();
        let file = dir.join("user.db.unread.json");
        assert_eq!(super::super::unread::adopt(&mut c).unwrap(), 0, "same version: nothing to do");
        // An entry the "updated" version can read now, written by an older version.
        let mut kept: super::super::unread::Unread = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        kept.written_by = "0.0.1".into();
        let readable = json!({ "id": 7, "uid": "readable-now-0001", "title": "Jetzt lesbar", "body": { "lang": "de" }, "createdAt": 1, "updatedAt": 1 });
        kept.entries.get_mut("quizzes").unwrap().as_array_mut().unwrap().push(readable);
        std::fs::write(&file, serde_json::to_vec(&kept).unwrap()).unwrap();
        assert_eq!(super::super::unread::adopt(&mut c).unwrap(), 1);
        let titles: Vec<String> = super::super::quiz::list(&c).unwrap().into_iter().map(|q| q.title).collect();
        assert!(titles.contains(&"Jetzt lesbar".to_string()), "{titles:?}");
        let after: super::super::unread::Unread = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        assert_eq!(after.written_by, env!("CARGO_PKG_VERSION"));
        assert_eq!(after.count(), 4, "the unreadable ones stay");
        let mut titles = kept_titles(&collect(&c).unwrap());
        assert_eq!(titles.pop().as_deref(), Some("Neuer"), "the kept one after the own ones");
        titles.sort_unstable();
        assert_eq!(titles, vec!["Jetzt lesbar", "Lesbar"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn kept_entries_are_bounded_and_known_keys_are_complete() {
        let mut big = super::super::unread::Unread::default();
        big.entries.insert("x".into(), json!("y".repeat(super::super::unread::MAX_BYTES)));
        assert!(super::super::unread::to_bytes(&big).unwrap_err().to_string().contains("[backup-unread-too-large]"));
        // KNOWN_KEYS lists exactly the keys of a full export.
        let v = serde_json::to_value(collect(&sample_with_paths()).unwrap()).unwrap();
        let mut keys: Vec<&str> = v.as_object().unwrap().keys().map(String::as_str).collect();
        keys.sort_unstable();
        let mut known = KNOWN_KEYS.to_vec();
        known.sort_unstable();
        assert_eq!(keys, known);
        // Translation of ids inside kept entries.
        let docs = std::collections::HashMap::from([(1, 10)]);
        let lists = std::collections::HashMap::from([(2, 20)]);
        let t = super::super::unread::translate(
            "topicPaths",
            json!({ "stations": [{ "kind": "note", "target": "1" }, { "kind": "list", "target": "2" }, { "kind": "note", "target": "9" }, { "kind": "dossier", "target": "joh-1-1" }] }),
            &docs,
            &lists,
        )
        .unwrap();
        assert_eq!(t["stations"].as_array().unwrap().iter().map(|s| s["target"].as_str().unwrap()).collect::<Vec<_>>(), ["10", "20", "", "joh-1-1"]);
        assert_eq!(super::super::unread::translate("collectionHeadings", json!({ "collectionId": 2, "x": 1 }), &docs, &lists).unwrap()["collectionId"], 20);
        assert!(super::super::unread::translate("collectionHeadings", json!({ "collectionId": 3 }), &docs, &lists).is_none());
    }

    #[test]
    fn replace_clears_first() {
        let mut c = sample();
        let mut other = open_memory().unwrap();
        model::create_collection(&other, "Alt", "").unwrap();
        let data = collect(&c).unwrap();
        restore(&mut other, &data, ImportMode::Replace).unwrap();
        let names: Vec<String> = model::list_collections(&other).unwrap().into_iter().map(|c| c.name).collect();
        assert_eq!(names, vec!["Liebe"]);
        // Replacing again yields the same.
        restore(&mut c, &data, ImportMode::Replace).unwrap();
        assert_eq!(collect(&c).unwrap().counts(), data.counts());
    }

    #[test]
    fn encrypted_roundtrip_and_wrong_password() {
        let c = sample();
        let data = collect(&c).unwrap();
        let bytes = seal(&data, Some("geheim"), FAST).unwrap();
        assert!(is_encrypted(&bytes).unwrap());
        assert!(!String::from_utf8_lossy(&bytes).contains("Gott liebt"), "no plain text in the file");
        assert!(matches!(open(&bytes, None), Err(UserError::PasswordRequired)));
        assert!(matches!(open(&bytes, Some("falsch")), Err(UserError::Decrypt)));
        assert_eq!(open(&bytes, Some("geheim")).unwrap(), data);
    }

    #[test]
    fn tampered_ciphertext_and_absurd_kdf_are_rejected() {
        let data = collect(&sample()).unwrap();
        let bytes = seal(&data, Some("pw"), FAST).unwrap();
        let mut env: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        let ct = env["ciphertext"].as_str().unwrap().to_string();
        let flipped = format!("{}{}", if ct.starts_with('0') { "1" } else { "0" }, &ct[1..]);
        env["ciphertext"] = json!(flipped);
        assert!(matches!(open(&serde_json::to_vec(&env).unwrap(), Some("pw")), Err(UserError::Decrypt)));
        env["kdf"]["m"] = json!(u32::MAX);
        assert!(open(&serde_json::to_vec(&env).unwrap(), Some("pw")).is_err());
        assert!(open(b"{\"format\":\"anders\",\"version\":1,\"encrypted\":false}", None).is_err());
    }

    #[test]
    fn imported_documents_are_sanitized_again() {
        let mut data = BackupData::default();
        data.documents.push(NoteDocument {
            id: 1,
            title: "x".into(),
            kind: "note".into(),
            folder_id: None,
            doc: json!({"type":"doc","content":[{"type":"verseEmbed","attrs":{"anchor":{"type":"work","workSlug":"k","lang":"de","blockId":1,"charStart":0,"charEnd":9}},"content":[{"type":"text","text":"GEHEIM"}]}]}),
            tags: vec![],
            created_at: 0,
            updated_at: 0,
        });
        let mut c = open_memory().unwrap();
        restore(&mut c, &data, ImportMode::Merge).unwrap();
        let raw: String = c.query_row("SELECT doc_json FROM note_document", [], |r| r.get(0)).unwrap();
        assert!(!raw.contains("GEHEIM"));
    }

    #[test]
    fn bookmark_categories_travel_with_the_backup() {
        use crate::user::bookmarks;
        let c = open_memory().unwrap();
        let v = |id| Anchor::Bible { version: None, canon_from: id, canon_to: id, word_from: None, word_to: None };
        let k = bookmarks::create_category(&c, "Predigt", "violet").unwrap();
        let a = bookmarks::add_to(&c, &v(43_003_016), "Joh", Some(Some(k.id))).unwrap().bookmark;
        let b = bookmarks::add_to(&c, &v(1_001_001), "", None).unwrap().bookmark;
        bookmarks::update(&c, a.id, "Joh", "Sonntag", Some(k.id)).unwrap();
        bookmarks::reorder(&c, &[b.id, a.id]).unwrap();
        let data = open(&seal(&collect(&c).unwrap(), None, FAST).unwrap(), None).unwrap();
        assert_eq!(data.counts().bookmark_categories, 1);

        let mut fresh = open_memory().unwrap();
        bookmarks::create_category(&fresh, "predigt", "green").unwrap();
        let n = restore(&mut fresh, &data, ImportMode::Merge).unwrap();
        assert_eq!((n.bookmarks, n.bookmark_categories), (2, 0), "merged by name");
        let cats = bookmarks::categories(&fresh).unwrap();
        let list = bookmarks::list(&fresh, &Default::default(), bookmarks::BookmarkSort::Manual).unwrap();
        assert_eq!(list.iter().map(|b| b.anchor.clone()).collect::<Vec<_>>(), vec![v(1_001_001), v(43_003_016)]);
        assert_eq!((list[1].category_id, list[1].note.as_str()), (Some(cats[0].id), "Sonntag"));

        // Older backups without categories: bookmarks come without category.
        let mut old = data.clone();
        old.bookmark_categories = None;
        let mut other = open_memory().unwrap();
        restore(&mut other, &old, ImportMode::Replace).unwrap();
        assert!(bookmarks::list(&other, &Default::default(), bookmarks::BookmarkSort::Date).unwrap().iter().all(|b| b.category_id.is_none()));

        // Bad category data never stops the restore: long names are cut, empty ones and those
        // beyond the limit are skipped (their bookmarks come without category).
        let mut bad = data.clone();
        let cat = |id: i64, name: String| bookmarks::BookmarkCategory {
            id,
            name,
            color: "red".into(),
            position: id,
            created_at: 0,
            updated_at: 0,
            count: 0,
        };
        let mut cats = vec![cat(k.id, "x".repeat(80)), cat(1000, "   ".into())];
        cats.extend((0..bookmarks::MAX_CATEGORIES).map(|i| cat(2000 + i, format!("k{i}"))));
        bad.bookmark_categories = Some(cats);
        let mut third = open_memory().unwrap();
        let n = restore(&mut third, &bad, ImportMode::Merge).unwrap();
        assert_eq!((n.bookmarks, n.bookmark_categories, n.categories_skipped), (2, 200, 2));
        let cats = bookmarks::categories(&third).unwrap();
        assert_eq!((cats[0].name.chars().count(), cats[0].color.as_str()), (bookmarks::MAX_CATEGORY_NAME, "yellow"));
        let list = bookmarks::list(&third, &Default::default(), bookmarks::BookmarkSort::Manual).unwrap();
        assert_eq!(list[1].category_id, Some(cats[0].id));
    }

    #[test]
    fn custom_plans_travel_with_their_progress() {
        use crate::user::custom_plans::{self, PlanPace, PlanScope, PlanSpec};
        use crate::user::plans;
        let mut c = open_memory().unwrap();
        let spec = PlanSpec { v: 1, scope: PlanScope::Nt, pace: PlanPace::Days { days: 90 }, weekdays: 31, start_day: 20_822, split_long: false, keep: None };
        let p = custom_plans::create(&c, "NT", &spec, true).unwrap();
        plans::set_day(&c, &p.id, 1, true).unwrap();
        let data = collect(&c).unwrap();
        assert_eq!(data.counts().custom_plans, 1);
        let mut fresh = open_memory().unwrap();
        assert_eq!(restore(&mut fresh, &data, ImportMode::Merge).unwrap().custom_plans, 1);
        assert_eq!(custom_plans::list(&fresh).unwrap(), vec![p.clone()]);
        assert_eq!(plans::get(&fresh, &p.id).unwrap().completed.len(), 1);
        // Replace keeps the backup's plans and their progress.
        restore(&mut c, &data, ImportMode::Replace).unwrap();
        assert_eq!(collect(&c).unwrap().counts(), data.counts());
        assert_eq!(plans::get(&c, &p.id).unwrap().completed.len(), 1);
    }

    #[test]
    fn an_invalid_custom_plan_is_skipped() {
        use crate::user::custom_plans::{self, PlanPace, PlanScope, PlanSpec};
        let c = open_memory().unwrap();
        let spec = PlanSpec { v: 1, scope: PlanScope::Nt, pace: PlanPace::Days { days: 90 }, weekdays: 31, start_day: 20_822, split_long: false, keep: None };
        let p = custom_plans::create(&c, "NT", &spec, false).unwrap();
        let mut data = collect(&c).unwrap();
        let list = data.custom_plans.as_mut().unwrap();
        let mut future = list[0].clone();
        future["id"] = "u-future".into();
        future["spec"]["v"] = 2.into();
        let mut bad = list[0].clone();
        bad["id"] = "u-bad".into();
        bad["spec"]["weekdays"] = 0.into();
        list.extend([future, bad]);
        let mut fresh = open_memory().unwrap();
        let n = restore(&mut fresh, &data, ImportMode::Merge).unwrap();
        assert_eq!((n.custom_plans, n.custom_plans_skipped, n.notes), (1, 2, data.notes.len()));
        assert_eq!(custom_plans::list(&fresh).unwrap(), vec![p]);
    }

    /// Book builder: an unreadable or invalid book is skipped and counted; the rest of the
    /// restore goes on.
    #[test]
    fn an_invalid_book_is_skipped() {
        use crate::user::bookbuilder::{self, BlockData, ProjectInput};
        let c = open_memory().unwrap();
        let p = bookbuilder::create_project(&c, ProjectInput { title: "Buch".into(), ..ProjectInput::default() }).unwrap();
        bookbuilder::add_blocks(&c, p.id, None, vec![BlockData::PageBreak]).unwrap();
        let mut data = collect(&c).unwrap();
        let list = data.books.as_mut().unwrap();
        let mut bad = list[0].clone();
        bad["pageSize"] = "a3".into();
        list.extend([bad, serde_json::json!({ "title": 7 })]);
        let mut fresh = open_memory().unwrap();
        let n = restore(&mut fresh, &data, ImportMode::Merge).unwrap();
        assert_eq!((n.books, n.books_skipped, n.notes), (1, 2, data.notes.len()));
        assert_eq!(bookbuilder::projects(&fresh).unwrap().len(), 1);
    }

    /// Vocabulary trainer (N13): decks, card states, the tally and the goal travel in `.szbackup`;
    /// a replacing restore takes the backup's trainer, a merge keeps newer states.
    #[test]
    fn the_trainer_travels_with_the_backup() {
        use crate::user::trainer::{self, DeckSpec, VocabCard};
        let mut c = open_memory().unwrap();
        trainer::save_deck(&c, "NT ≥ 50×", &DeckSpec::Frequency { testament: "NT".into(), min_total: 50, max_total: None }, None).unwrap();
        let card = VocabCard { testament: "NT".into(), strong: 3056, ease: 2.6, interval: 6, reps: 2, lapses: 1, due_day: 20_100, last_day: 20_094, last_grade: 2, updated_at: 0 };
        trainer::review_card(&c, &card).unwrap();
        trainer::record_parse(&c, "OT", "verb", true, 20_094).unwrap();
        trainer::set_goal(&c, 30).unwrap();
        let data = open(&seal(&collect(&c).unwrap(), None, FAST).unwrap(), None).unwrap();
        assert_eq!(data.counts().trainer, 2);
        let mut fresh = open_memory().unwrap();
        assert_eq!(restore(&mut fresh, &data, ImportMode::Merge).unwrap().trainer, 2);
        let s = trainer::state(&fresh, 20_094).unwrap();
        assert_eq!((s.decks.len(), s.cards[0].due_day, s.cards[0].lapses, s.goal, s.parse.len(), s.days.len()), (1, 20_100, 1, 30, 1, 2));
        // Replace: the trainer of the backup, nothing of the current one.
        trainer::save_deck(&c, "Extra", &DeckSpec::Lookups, None).unwrap();
        restore(&mut c, &data, ImportMode::Replace).unwrap();
        assert_eq!(trainer::decks(&c).unwrap().len(), 1);
        // A trainer this version cannot read is skipped; the rest is restored.
        let mut odd = data.clone();
        odd.trainer = Some(json!({ "decks": 7 }));
        let mut other = open_memory().unwrap();
        let n = restore(&mut other, &odd, ImportMode::Merge).unwrap();
        assert_eq!(n.trainer, 0);
        assert!(trainer::cards(&other).unwrap().is_empty());
    }

    #[test]
    fn default_kdf_parameters_are_accepted() {
        assert!(derive_key("pw", &[1u8; 16], DEFAULT_KDF).is_ok());
    }
}
