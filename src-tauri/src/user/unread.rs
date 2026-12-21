//! Backup entries this version cannot read (audit F11, owner decision 2026-12-17).
//!
//! A `.szbackup` written by a newer Socinus Studio may hold entries this version cannot parse: an
//! entry of a known kind in a newer shape (a quiz with a new question kind, a chain with a new
//! field) or a whole kind this version does not know (a top-level key of `data`). Until now a
//! restore skipped them, and a replacing restore had deleted the kind first, so they were lost.
//! Now they are **kept as they are**:
//!
//! - [`super::backup::restore`] collects every entry of the JSON-valued kinds that does not parse
//!   (`unreadable`), and every top-level key it does not know ([`super::backup::BackupData::extra`]),
//!   and stores them beside `user.db` in [`FILE_SUFFIX`] (`user.db.unread.json`). A replacing
//!   restore replaces the kept entries of the kinds the backup carries; a merge adds to them (the
//!   same entry once). The file is written before the restore commits and moved into place after
//!   it (a failed restore keeps the old file).
//! - [`super::backup::collect`] (every export: `.szbackup`, automatic backups, the move package)
//!   puts them back into the backup unchanged, so the newer version reads them again from any later
//!   export: an unknown kind under its own key, entries of a known kind appended to that kind's list.
//! - References to other entries by the backup's local ids are translated on the way in, so the
//!   kept entry points into this installation as the exported ones do: a topic path's note and
//!   verse-list stations (`target`) and a list heading's `collectionId`. A reference that has no
//!   counterpart here becomes empty (as for a readable entry).
//! - After an update ([`adopt`], at start when the file was written by another app version), the
//!   whole data is merged into itself with the kept entries: what the new version can read now
//!   becomes ordinary data, the rest stays kept.
//!
//! Bounds: at most [`MAX_BYTES`] of kept JSON; a restore that would keep more fails as a whole
//! (nothing changes). The vocabulary trainer is one object per backup: a trainer this version
//! cannot read is kept and exported only while this installation has no trainer data of its own.
//! Typed kinds (highlights, notes, plans …) cannot be kept: a backup whose typed part does not
//! parse is refused as a whole, as before. A database without a file (tests) keeps nothing.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};

use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::{Result, UserError};

/// Appended to the path of `user.db`.
pub const FILE_SUFFIX: &str = ".unread.json";
/// Kept JSON at most (32 MiB).
pub const MAX_BYTES: usize = 32 * 1024 * 1024;

/// The JSON-valued kinds of a backup (`data` keys) whose entries are lists.
pub const LIST_KINDS: &[&str] = &[
    "customPlans",
    "searches",
    "ranges",
    "books",
    "preaching",
    "topicPaths",
    "illustrations",
    "collectionHeadings",
    "smartLists",
    "quizzes",
    "crossLinks",
    "chains",
    "reading",
    "audiobooks",
];
/// The trainer: one object.
pub const TRAINER: &str = "trainer";

/// The kept entries.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Unread {
    /// App version that wrote the file ([`adopt`] after an update).
    pub written_by: String,
    /// Per backup key: for a [`LIST_KINDS`] kind the list of unreadable entries; for the trainer
    /// and for keys this version does not know the value as it was.
    pub entries: BTreeMap<String, Value>,
}

impl Unread {
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Entries kept (list items count one each, any other value one).
    pub fn count(&self) -> usize {
        self.entries.values().map(|v| v.as_array().map_or(1, Vec::len)).sum()
    }
}

/// What one restore found unreadable, before it is added to the kept entries.
#[derive(Debug, Default)]
pub struct Found {
    /// List kind → unreadable entries (in backup order).
    pub lists: BTreeMap<&'static str, Vec<Value>>,
    /// An unreadable trainer.
    pub trainer: Option<Value>,
    /// Top-level keys this version does not know.
    pub unknown: Map<String, Value>,
}

impl Found {
    pub fn push(&mut self, kind: &'static str, value: &Value) {
        self.lists.entry(kind).or_default().push(value.clone());
    }

    /// Entries found (what the restore reports as kept).
    pub fn count(&self) -> usize {
        self.lists.values().map(Vec::len).sum::<usize>() + usize::from(self.trainer.is_some()) + self.unknown.len()
    }
}

/// The file beside the database of `c`; `None` for a database without a file.
pub fn path_of(c: &Connection) -> Option<PathBuf> {
    let p = c.path().filter(|p| !p.is_empty())?;
    let mut s = std::ffi::OsString::from(p);
    s.push(FILE_SUFFIX);
    Some(PathBuf::from(s))
}

/// The kept entries of the database of `c` (none without the file). A damaged file is moved aside
/// (`….bad`) rather than overwritten, so nothing in it is lost either.
pub fn load(c: &Connection) -> Unread {
    path_of(c).map(|p| load_path(&p)).unwrap_or_default()
}

/// The kept entries of the file `path` (see [`load`]).
pub fn load_path_pub(path: &Path) -> Unread {
    load_path(path)
}

fn load_path(path: &Path) -> Unread {
    let Ok(bytes) = crate::fileio::read_capped(path, MAX_BYTES as u64 + 1024) else { return Unread::default() };
    match serde_json::from_slice::<Unread>(&bytes) {
        Ok(u) => u,
        Err(e) => {
            log::error!("kept backup entries unreadable ({e}); moved aside");
            let mut bad = path.as_os_str().to_owned();
            bad.push(".bad");
            let _ = std::fs::rename(path, PathBuf::from(bad));
            Unread::default()
        }
    }
}

/// How a restore changes the kept entries.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Apply {
    /// The backup's kinds replace the kept entries of those kinds.
    Replace,
    /// Added to the kept entries (the same entry once).
    Merge,
}

/// The kept entries after a restore: `present` are the keys the backup carries (a replacing
/// restore clears what is kept under them), `found` what it could not read.
pub fn apply(mut kept: Unread, present: &[String], found: Found, mode: Apply) -> Unread {
    if mode == Apply::Replace {
        for key in present {
            kept.entries.remove(key);
        }
    }
    for (kind, values) in found.lists {
        let slot = kept.entries.entry(kind.to_string()).or_insert_with(|| Value::Array(Vec::new()));
        if !slot.is_array() {
            *slot = Value::Array(Vec::new());
        }
        extend_unique(slot.as_array_mut().expect("array"), values);
    }
    if let Some(t) = found.trainer {
        kept.entries.insert(TRAINER.to_string(), t);
    }
    for (key, value) in found.unknown {
        match (kept.entries.get_mut(&key), value) {
            (Some(Value::Array(have)), Value::Array(new)) if mode == Apply::Merge => extend_unique(have, new),
            (_, value) => {
                kept.entries.insert(key, value);
            }
        }
    }
    kept.entries.retain(|_, v| !v.as_array().is_some_and(Vec::is_empty));
    kept.written_by = env!("CARGO_PKG_VERSION").to_string();
    kept
}

/// Appends the entries of `new` not in `list` yet (each once), in order. Compared through their
/// JSON text in a set: a hostile backup with a million small unreadable entries costs one pass,
/// not a scan of the growing list per entry (security audit 2026-12).
fn extend_unique(list: &mut Vec<Value>, new: Vec<Value>) {
    let mut seen: HashSet<String> = list.iter().map(Value::to_string).collect();
    for v in new {
        if seen.insert(v.to_string()) {
            list.push(v);
        }
    }
}

/// The kept entries serialized, refused beyond [`MAX_BYTES`].
pub fn to_bytes(kept: &Unread) -> Result<Vec<u8>> {
    let bytes = serde_json::to_vec(kept).map_err(|e| UserError::Format(e.to_string()))?;
    if bytes.len() > MAX_BYTES {
        return Err(UserError::Invalid(format!(
            "[backup-unread-too-large] the entries this version cannot read would exceed {} MiB; nothing was restored",
            MAX_BYTES / (1024 * 1024)
        )));
    }
    Ok(bytes)
}

/// A kept-entries file written next to its place, moved there by [`Staged::commit`] once the
/// restore committed (dropped otherwise: the old file stays).
pub struct Staged {
    tmp: PathBuf,
    path: PathBuf,
    done: bool,
}

/// Writes the new kept entries for the database at `path` to a temporary file (an empty set
/// removes the file on commit).
pub fn stage(path: &Path, kept: &Unread) -> Result<Staged> {
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".tmp");
    let tmp = PathBuf::from(tmp);
    if kept.is_empty() {
        let _ = std::fs::remove_file(&tmp);
    } else {
        std::fs::write(&tmp, to_bytes(kept)?)?;
    }
    Ok(Staged { tmp, path: path.to_path_buf(), done: false })
}

impl Staged {
    /// Moves the staged file into place (or removes the kept file when nothing is kept).
    pub fn commit(mut self) -> std::io::Result<()> {
        self.done = true;
        if self.tmp.exists() {
            std::fs::rename(&self.tmp, &self.path)
        } else {
            match std::fs::remove_file(&self.path) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
                _ => Ok(()),
            }
        }
    }
}

impl Drop for Staged {
    fn drop(&mut self) {
        if !self.done {
            let _ = std::fs::remove_file(&self.tmp);
        }
    }
}

/// Translates the backup-local ids inside a kept entry of `kind` into this installation's ids:
/// topic-path note and list stations (`target`) through `docs` / `lists`, a list heading's
/// `collectionId` through `lists`. A reference without a counterpart becomes empty (a station) or
/// leaves the heading out (`None`: its list is not in the backup).
pub fn translate(kind: &str, mut value: Value, docs: &HashMap<i64, i64>, lists: &HashMap<i64, i64>) -> Option<Value> {
    match kind {
        "topicPaths" => {
            if let Some(stations) = value.get_mut("stations").and_then(Value::as_array_mut) {
                for s in stations {
                    let map = match s.get("kind").and_then(Value::as_str) {
                        Some("note") => docs,
                        Some("list") => lists,
                        _ => continue,
                    };
                    if let Some(t) = s.get_mut("target") {
                        let mapped = t.as_str().and_then(|x| x.parse::<i64>().ok()).and_then(|old| map.get(&old)).map(|n| n.to_string()).unwrap_or_default();
                        *t = Value::String(mapped);
                    }
                }
            }
            Some(value)
        }
        "collectionHeadings" => {
            let new = value.get("collectionId").and_then(Value::as_i64).and_then(|old| lists.get(&old).copied())?;
            value["collectionId"] = Value::from(new);
            Some(value)
        }
        _ => Some(value),
    }
}

/// After an update: when the kept entries were written by another app version, the data is merged
/// into itself together with them ([`super::backup::collect`] + [`super::backup::restore`] in
/// merge mode): entries the new version reads become ordinary data, the rest stays kept. Returns
/// the entries adopted. Nothing to do (the common case) costs one file check.
pub fn adopt(c: &mut Connection) -> Result<usize> {
    let kept = load(c);
    if kept.is_empty() || kept.written_by == env!("CARGO_PKG_VERSION") {
        return Ok(0);
    }
    let before = kept.count();
    let data = super::backup::collect(c)?;
    let n = super::backup::restore_adopting(c, &data)?;
    Ok(before.saturating_sub(n.kept))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Security audit 2026-12: unreadable entries are de-duplicated in one pass. A backup with
    /// 200,000 distinct unreadable searches (a few MiB) took hours with a list scan per entry.
    #[test]
    fn many_unreadable_entries_are_kept_in_linear_time() {
        let n = 200_000;
        let mut found = Found::default();
        for i in 0..n {
            found.push("searches", &Value::from(i));
        }
        found.push("searches", &Value::from(7));
        found.unknown.insert("future".into(), Value::Array((0..n).map(Value::from).collect()));
        let start = std::time::Instant::now();
        let kept = apply(Unread::default(), &[], found, Apply::Merge);
        let mut again = Found::default();
        again.unknown.insert("future".into(), Value::Array((0..n + 1).map(Value::from).collect()));
        let kept = apply(kept, &[], again, Apply::Merge);
        assert!(start.elapsed() < crate::budget::scaled(std::time::Duration::from_secs(20)), "{:?}", start.elapsed());
        assert_eq!(kept.entries["searches"].as_array().unwrap().len(), n as usize, "the same entry once");
        assert_eq!(kept.entries["future"].as_array().unwrap().len(), n as usize + 1);
        assert_eq!(kept.entries["future"][n as usize], Value::from(n));
    }
}
