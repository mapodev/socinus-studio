//! Read aloud of protected editions (V030 F3): every chapter part that is spoken goes through the
//! export rule first ([`ExportKind::Speech`]), with the same per-chapter, character and share limits
//! as copying. The reader speaks only the verses granted here (a contiguous run from the start verse)
//! and never continues on its own into the next chapter of a protected edition.
//!
//! No text is returned: the verses are already on screen (they passed the read throttle); this
//! command only decides which of them may be spoken.

use rusqlite::{params, Connection};
use serde::Serialize;
use tauri::State;

use crate::commands::bible::{locate_version, version_id};
use crate::commands::share::ExportCheck;
use crate::content::{ContentError, Result};
use crate::guard::{check_export, policy::version_protection, ExportKind, ExportRequest, ExportSource, RNT_CHAR_LIMIT, RNT_VERSE_LIMIT};
use crate::AppState;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SpeechGrant {
    /// Local verse numbers that may be spoken, in order, contiguous from the start verse.
    pub verses: Vec<i64>,
    /// The chapter continues after the granted verses (the user has to start again to go on).
    pub truncated: bool,
}

/// Charges reading `version` `book` `chapter` aloud from `from_verse` on to the export rule.
#[tauri::command]
pub fn speech_charge(state: State<'_, AppState>, version: String, book: i64, chapter: i64, from_verse: i64) -> Result<SpeechGrant> {
    let store = state.store()?;
    store.with(locate_version(&version), |c| charge_with(c, &version, book, chapter, from_verse, &check_export))
}

pub fn charge_with(conn: &Connection, version: &str, book: i64, chapter: i64, from_verse: i64, check: ExportCheck) -> Result<SpeechGrant> {
    let vid = version_id(conn, version)?;
    let mut stmt = conn.prepare_cached(
        "SELECT local_verse, canon_id, text FROM verse
          WHERE version_id = ?1 AND local_book = ?2 AND local_chapter = ?3 AND local_verse >= ?4
          ORDER BY local_verse",
    )?;
    let rows: Vec<(i64, i64, usize)> = stmt
        .query_map(params![vid, book, chapter, from_verse], |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, String>(2)?.chars().count())))?
        .collect::<std::result::Result<_, _>>()?;
    if rows.is_empty() {
        return Err(ContentError::Other(format!("no verses in {version} {book} {chapter} from {from_verse}")));
    }
    if !version_protection(version)? {
        return Ok(SpeechGrant { verses: rows.iter().map(|r| r.0).collect(), truncated: false });
    }
    // Ask only for what one action may carry, so nothing is charged that is not spoken.
    let mut ask: Vec<(i64, i64)> = Vec::new();
    let mut chars = 0usize;
    for &(verse, canon, len) in &rows {
        if ask.len() >= RNT_VERSE_LIMIT || (!ask.is_empty() && chars + len > RNT_CHAR_LIMIT) {
            break;
        }
        chars += len;
        ask.push((verse, canon));
    }
    let grant = check(&ExportRequest {
        kind: ExportKind::Speech,
        sources: vec![ExportSource::Bible { version: version.to_string(), canon_ids: ask.iter().map(|a| a.1).collect() }],
    })?;
    let allowed: Vec<i64> = grant
        .sources
        .iter()
        .flat_map(|s| match s {
            ExportSource::Bible { version: v, canon_ids } if v == version => canon_ids.clone(),
            _ => Vec::new(),
        })
        .collect();
    // Only the run from the start verse: a verse the rule dropped ends what may be spoken.
    let verses: Vec<i64> = ask.iter().take_while(|a| allowed.contains(&a.1)).map(|a| a.0).collect();
    if verses.is_empty() {
        return Err(ContentError::Other("nothing to export".into()));
    }
    Ok(SpeechGrant { truncated: verses.len() < rows.len(), verses })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::guard::{policy, ExportGrant};
    use std::cell::RefCell;

    fn db() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE version (id INTEGER PRIMARY KEY, code TEXT UNIQUE);
             CREATE TABLE verse (version_id INTEGER, local_book INTEGER, local_chapter INTEGER, local_verse INTEGER,
                                 canon_id INTEGER, text TEXT, tokens_json TEXT);
             INSERT INTO version VALUES (1, 'RNT1630'), (2, 'LUT1912');",
        )
        .unwrap();
        for vid in [1, 2] {
            for v in 1..=30 {
                c.execute("INSERT INTO verse VALUES (?1, 43, 1, ?2, ?3, ?4, '[]')", params![vid, v, 43_001_000 + v, format!("Vers {v} des Kapitels")]).unwrap();
            }
        }
        c
    }

    /// The real rule over the fake content (`policy::tests::Fake`), recording every request.
    fn rule<'a>(seen: &'a RefCell<Vec<ExportRequest>>) -> impl Fn(&ExportRequest) -> Result<ExportGrant> + 'a {
        move |req: &ExportRequest| {
            seen.borrow_mut().push(req.clone());
            Ok(policy::evaluate(req, &policy::tests::Fake::new())?.grant)
        }
    }

    #[test]
    fn protected_chapter_is_charged_as_speech_within_the_copy_limits() {
        let c = db();
        let seen = RefCell::new(Vec::new());
        let g = charge_with(&c, "RNT1630", 43, 1, 3, &rule(&seen)).unwrap();
        assert_eq!(g.verses, (3..3 + RNT_VERSE_LIMIT as i64).collect::<Vec<_>>());
        assert!(g.truncated, "the chapter goes on after the granted verses");
        let reqs = seen.borrow();
        assert_eq!(reqs.len(), 1);
        assert_eq!(reqs[0].kind, ExportKind::Speech);
        let ExportSource::Bible { canon_ids, .. } = &reqs[0].sources[0] else { panic!() };
        assert_eq!(canon_ids.len(), RNT_VERSE_LIMIT, "only what is spoken is asked for (and charged)");
    }

    #[test]
    fn the_end_of_a_chapter_is_not_truncated() {
        let c = db();
        let seen = RefCell::new(Vec::new());
        let g = charge_with(&c, "RNT1630", 43, 1, 25, &rule(&seen)).unwrap();
        assert_eq!(g.verses, vec![25, 26, 27, 28, 29, 30]);
        assert!(!g.truncated);
    }

    #[test]
    fn a_refusal_is_passed_on_and_nothing_may_be_spoken() {
        let c = db();
        let refuse = |_: &ExportRequest| -> Result<ExportGrant> { Err(ContentError::Other("[export-pause:5] Export pause".into())) };
        let e = charge_with(&c, "RNT1630", 43, 1, 1, &refuse).unwrap_err();
        assert!(e.to_string().contains("[export-pause:5]"));
    }

    #[test]
    fn a_verse_the_rule_drops_ends_the_spoken_run() {
        let c = db();
        let drop_third = |req: &ExportRequest| -> Result<ExportGrant> {
            let ExportSource::Bible { version, canon_ids } = &req.sources[0] else { panic!() };
            let kept: Vec<i64> = canon_ids.iter().copied().filter(|&id| id != 43_001_003).collect();
            Ok(ExportGrant {
                sources: vec![ExportSource::Bible { version: version.clone(), canon_ids: kept }],
                truncated: true,
                citation_required: true,
                citation: None,
                citations: Vec::new(),
            })
        };
        let g = charge_with(&c, "RNT1630", 43, 1, 1, &drop_third).unwrap();
        assert_eq!(g.verses, vec![1, 2]);
        assert!(g.truncated);
    }

    #[test]
    fn free_editions_are_not_charged() {
        let c = db();
        let never = |_: &ExportRequest| -> Result<ExportGrant> { panic!("free text must not be charged") };
        let g = charge_with(&c, "LUT1912", 43, 1, 1, &never).unwrap();
        assert_eq!(g.verses.len(), 30);
        assert!(!g.truncated);
    }
}
