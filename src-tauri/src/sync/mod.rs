//! Sync through one `.sscloud` file: the pure core of format 1 (`docs/sync/SPEC.md`, ADR 0005).
//!
//! No database, no UI, no commands: canonical JSON (§3), clocks (§4), records and their merge (§5),
//! the file codec with validation and optional encryption (§6, §10), the catalogue checks
//! (§7, §11) and the file access (§9.2). The mirror, projections and the sync cycle build on this.
//! Section numbers (§) refer to `docs/sync/SPEC.md`; the vectors in `docs/sync/vectors/` are the
//! acceptance tests (`tests_vectors`).

pub mod anchor;
pub mod canon;
pub mod catalogue;
pub mod crypto;
pub mod db;
pub mod engine;
pub mod file;
pub mod gc;
pub mod history;
pub mod hlc;
pub mod machine;
pub mod ids;
pub mod locate;
pub mod merge;
pub mod phone;
pub mod place;
pub mod prefs;
pub mod protect;
pub mod record;
pub mod schema;
pub mod runtime;
pub mod service;
pub mod siblings;
pub mod store;
pub mod studio;

#[cfg(test)]
mod sim;
#[cfg(test)]
mod tests_db;
#[cfg(test)]
mod tests_downgrade;
#[cfg(test)]
mod tests_hardening;
#[cfg(test)]
mod tests_props;
#[cfg(test)]
mod tests_runtime;
#[cfg(test)]
mod tests_safety;
#[cfg(test)]
mod tests_shared;
#[cfg(test)]
mod tests_siblings;
#[cfg(test)]
mod tests_vectors;
#[cfg(test)]
mod tests_reading;
#[cfg(test)]
mod tests_xref;
#[cfg(test)]
mod tests_plans;
#[cfg(test)]
mod tests_audiobooks;

use std::fmt;

/// An error with the code of the spec (§6.6, §3.2, §4): codes are compared across implementations,
/// the detail is for logs only.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncError {
    pub code: &'static str,
    pub detail: String,
}

impl SyncError {
    pub fn new(code: &'static str, detail: impl Into<String>) -> Self {
        Self { code, detail: detail.into() }
    }

    /// The class of a file or cycle error (§6.6), which decides the status and the retry.
    pub fn class(&self) -> Option<&'static str> {
        error_class(self.code)
    }
}

impl fmt::Display for SyncError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.detail.is_empty() {
            f.write_str(self.code)
        } else {
            write!(f, "{}: {}", self.code, self.detail)
        }
    }
}

impl std::error::Error for SyncError {}

pub(crate) fn fail<T>(code: &'static str, detail: impl Into<String>) -> Result<T, SyncError> {
    Err(SyncError::new(code, detail))
}

/// §6.6: the class of an error code; `None` for codes without a file class (`E_MISSING`, ...).
pub fn error_class(code: &str) -> Option<&'static str> {
    Some(match code {
        "E_EMPTY" | "E_TRUNCATED" | "E_ENDMARK" | "E_CHUNK_HASH" | "E_CHUNK_TAG" | "E_CHUNK_DEFLATE" | "E_RECORD"
        | "E_CHUNK_ORDER" | "E_HEADER" | "E_MAC" => "waiting",
        "E_MAGIC" => "foreign",
        "E_MAJOR" => "newer",
        "E_NEED_KEY" | "E_WRONG_KEY" => "key",
        "E_TOO_LARGE" => "tooLarge",
        "E_DOWNGRADE" => "security",
        "E_REMOVED" => "removed",
        _ => return None,
    })
}
