//! Read aloud (V030 F3): which verses of a chapter part may be spoken. Every Bible edition is free
//! (the Racovian NT too, since 2026-12-14), so the whole chapter from the start verse is granted:
//! nothing goes through the export rule and nothing is charged. The command stays so the reader's
//! call keeps working.
//!
//! No text is returned: the verses are already on screen; this command only lists which of them
//! may be spoken.

use rusqlite::{params, Connection};
use serde::Serialize;
use tauri::State;

use crate::commands::bible::{locate_version, version_id};
use crate::content::{ContentError, Result};
use crate::guard::policy::version_protection;
use crate::AppState;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SpeechGrant {
    /// Local verse numbers that may be spoken, in order, contiguous from the start verse.
    pub verses: Vec<i64>,
    /// Always `false` now; kept for the serialized shape.
    pub truncated: bool,
}

/// Verses of `version` `book` `chapter` from `from_verse` on that may be read aloud (a query, so
/// it runs on the blocking pool, never on the main thread).
#[tauri::command]
pub async fn speech_charge(state: State<'_, AppState>, version: String, book: i64, chapter: i64, from_verse: i64) -> Result<SpeechGrant> {
    let store = state.store()?;
    crate::commands::blocking(move || store.with(locate_version(&version), |c| speakable(c, &version, book, chapter, from_verse))).await
}

pub fn speakable(conn: &Connection, version: &str, book: i64, chapter: i64, from_verse: i64) -> Result<SpeechGrant> {
    // Unknown editions are rejected, as before.
    version_protection(version)?;
    let vid = version_id(conn, version)?;
    let mut stmt = conn.prepare_cached(
        "SELECT local_verse FROM verse
          WHERE version_id = ?1 AND local_book = ?2 AND local_chapter = ?3 AND local_verse >= ?4
          ORDER BY local_verse",
    )?;
    let verses: Vec<i64> = stmt.query_map(params![vid, book, chapter, from_verse], |r| r.get(0))?.collect::<std::result::Result<_, _>>()?;
    if verses.is_empty() {
        return Err(ContentError::Other(format!("no verses in {version} {book} {chapter} from {from_verse}")));
    }
    Ok(SpeechGrant { verses, truncated: false })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE version (id INTEGER PRIMARY KEY, code TEXT);
             CREATE TABLE verse (version_id INTEGER, local_book INTEGER, local_chapter INTEGER, local_verse INTEGER, canon_id INTEGER, text TEXT);
             INSERT INTO version VALUES (1, 'RNT1630'), (2, 'LUT1912');",
        )
        .unwrap();
        for v in 1..=40i64 {
            for version in [1, 2] {
                c.execute("INSERT INTO verse VALUES (?1, 43, 1, ?2, ?3, ?4)", params![version, v, 43_001_000 + v, "word ".repeat(40)]).unwrap();
            }
        }
        c
    }

    /// The Racovian NT is spoken like any free edition: the whole chapter from the start verse.
    #[test]
    fn rnt_chapter_is_granted_whole_and_never_charged() {
        let c = db();
        let before = crate::guard::read_units_recorded(crate::guard::ReadKind::RntChapter);
        let g = speakable(&c, "RNT1630", 43, 1, 3).unwrap();
        assert_eq!(g.verses, (3..=40).collect::<Vec<_>>());
        assert!(!g.truncated);
        assert_eq!(crate::guard::read_units_recorded(crate::guard::ReadKind::RntChapter), before);
        let g = speakable(&c, "LUT1912", 43, 1, 1).unwrap();
        assert_eq!(g.verses.len(), 40);
    }

    #[test]
    fn unknown_edition_and_empty_range_are_errors() {
        let c = db();
        assert!(speakable(&c, "NOPE", 43, 1, 1).is_err());
        assert!(speakable(&c, "RNT1630", 43, 1, 41).is_err());
    }
}
