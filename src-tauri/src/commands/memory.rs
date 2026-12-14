//! Memory verse commands (V030-PLAN F5, `user::memory`). Every mutation is one undoable action
//! (`commands::undo::undoable`, area `memory`); grades coalesce into one practice entry per session
//! (`practice:memory:<session start>`, created by the panel), so one ⌘Z after a session reverts its
//! grades.

use tauri::{AppHandle, State};

use crate::commands::undo::undoable;
use crate::user::memory::{self, MemoryVerse, Review};
use crate::user::undo::Act;
use crate::user::{Anchor, Result, UserError, UserStore};

const AREA: &str = "memory";
/// Prefix of the coalescing key of a practice session's grades (`practice:memory:<session start>`).
pub const PRACTICE_KEY: &str = "practice:memory:";

/// Verses of one deck (all if `None`), due first.
#[tauri::command]
pub async fn memory_list(app: AppHandle, deck: Option<String>) -> Result<Vec<MemoryVerse>> {
    crate::commands::notelinks::with_store(app, move |c| memory::list(c, deck.as_deref())).await
}

/// Verses to practise on calendar `day` (due or new).
#[tauri::command]
pub async fn memory_due(app: AppHandle, day: i64, deck: Option<String>) -> Result<Vec<MemoryVerse>> {
    crate::commands::notelinks::with_store(app, move |c| memory::due(c, day, deck.as_deref())).await
}

/// Adds a passage in `version` to `deck` (empty = no deck), due on `day`.
#[tauri::command]
pub fn memory_add(app: AppHandle, store: State<'_, UserStore>, anchor: Anchor, version: String, deck: String, day: i64) -> Result<MemoryVerse> {
    let act = add_act(&anchor, &version, &deck);
    undoable(&app, &store, AREA, act, |tx| memory::add(tx, &anchor, &version, &deck, day))
}

#[tauri::command]
pub fn memory_remove(app: AppHandle, store: State<'_, UserStore>, ids: Vec<i64>) -> Result<usize> {
    let act = Act::new("undo.memory.remove").arg("n", ids.len());
    undoable(&app, &store, AREA, act, |tx| memory::remove(tx, &ids))
}

/// Stores the state after a review, computed by `sm2.ts`. `session` is the practice session's
/// coalescing key (`practice:memory:<session start>`).
#[tauri::command]
pub fn memory_grade(app: AppHandle, store: State<'_, UserStore>, id: i64, review: Review, session: String) -> Result<MemoryVerse> {
    let act = grade_act(&session)?;
    undoable(&app, &store, AREA, act, |tx| memory::grade(tx, id, &review))
}

/// Forgets the progress of one deck (all if `None`).
#[tauri::command]
pub fn memory_reset(app: AppHandle, store: State<'_, UserStore>, deck: Option<String>, day: i64) -> Result<usize> {
    let act = Act::new("undo.memory.reset").arg("deck", deck.clone());
    undoable(&app, &store, AREA, act, |tx| memory::reset(tx, deck.as_deref(), day))
}

fn add_act(anchor: &Anchor, version: &str, deck: &str) -> Act {
    let shown = match anchor {
        Anchor::Bible { canon_from, canon_to, .. } => {
            Anchor::Bible { version: Some(version.to_string()), canon_from: *canon_from, canon_to: *canon_to, word_from: None, word_to: None }
        }
        other => other.clone(),
    };
    Act::new("undo.memory.add").anchor(&shown).arg("deck", deck.trim())
}

fn grade_act(session: &str) -> Result<Act> {
    let stamp = session.strip_prefix(PRACTICE_KEY).unwrap_or("");
    if stamp.is_empty() || stamp.len() > 20 || !stamp.bytes().all(|b| b.is_ascii_digit()) {
        return Err(UserError::Invalid("invalid practice session".into()));
    }
    Ok(Act::new("undo.memory.grade").coalesce(session))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::user::undo::{COALESCE_MS, PRACTICE_PREFIX};
    use crate::user::{open_memory, undo};
    use rusqlite::Connection;

    const SESSION: &str = "practice:memory:1765262000000";

    fn rom(n: i64) -> Anchor {
        Anchor::Bible { version: None, canon_from: 45_008_000 + n, canon_to: 45_008_000 + n, word_from: None, word_to: None }
    }

    fn add(c: &mut Connection, n: i64, deck: &str) -> MemoryVerse {
        undo::action(c, add_act(&rom(n), "KJV", deck), |tx| memory::add(tx, &rom(n), "KJV", deck, 100)).unwrap()
    }

    fn grade(c: &mut Connection, id: i64, session: &str, interval: i64) {
        let r = Review { ease: 2.5, interval, reps: 1, lapses: 0, due_day: 100 + interval, last_day: 100, last_grade: 2 };
        undo::action(c, grade_act(session).unwrap(), |tx| memory::grade(tx, id, &r)).unwrap();
    }

    fn entries(c: &Connection) -> i64 {
        c.query_row("SELECT count(*) FROM undo_action", [], |r| r.get(0)).unwrap()
    }

    #[test]
    fn acts_are_valid_and_grades_coalesce() {
        let act = add_act(&rom(28), "KJV", " Romans ");
        assert!(act.validate().is_ok());
        assert_eq!(act.args()["deck"], "Romans");
        assert_eq!(act.args()["anchor"]["version"], "KJV");
        assert!(PRACTICE_KEY.starts_with(PRACTICE_PREFIX), "sessions coalesce without the time window");
        assert_eq!(grade_act(SESSION).unwrap().coalesce_key(), Some(SESSION));
        for bad in ["", "practice:memory", "practice:memory:", "practice:memory:12a", "doc:7", "practice:memory:123456789012345678901"] {
            assert!(grade_act(bad).is_err(), "{bad}");
        }
        for key in ["undo.memory.remove", "undo.memory.reset"] {
            assert!(Act::new(key).validate().is_ok());
        }
    }

    /// Five verses, one slow practice session of grades through the journal: one undo step reverts
    /// every grade of the session, redo brings them back (V030-PLAN F5 acceptance). A second
    /// session is its own entry.
    #[test]
    fn undo_reverts_a_practice_session() {
        let mut c = open_memory().unwrap();
        let ids: Vec<i64> = (28..33).map(|n| add(&mut c, n, "").id).collect();
        for (i, id) in ids.iter().enumerate() {
            grade(&mut c, *id, SESSION, 1 + i as i64);
            // Longer than the coalescing window between two grades: still one session.
            c.execute("UPDATE undo_action SET updated_at = updated_at - ?1", [COALESCE_MS + 1]).unwrap();
        }
        assert_eq!(entries(&c), 6, "five adds and one practice entry");
        let graded = memory::list(&c, None).unwrap();
        assert!(graded.iter().all(|v| v.last_day == Some(100)));
        let step = undo::undo_step(&mut c, None).unwrap().expect("one practice entry");
        assert_eq!(step.entry.label_key, "undo.memory.grade");
        let after = memory::list(&c, None).unwrap();
        assert_eq!(after.len(), 5, "adding stays");
        assert!(after.iter().all(|v| v.last_day.is_none() && v.due_day == 100), "every grade of the session is reverted");
        undo::redo_step(&mut c, None).unwrap().expect("redo");
        assert_eq!(memory::list(&c, None).unwrap(), graded);

        grade(&mut c, ids[0], "practice:memory:1765262999999", 9);
        assert_eq!(entries(&c), 7, "a new session is a new entry");
        undo::undo_step(&mut c, None).unwrap().expect("second session");
        assert_eq!(memory::list(&c, None).unwrap(), graded, "only the second session is reverted");
    }

    /// Adding, removing and resetting are one undo step each and come back with redo.
    #[test]
    fn add_remove_and_reset_round_trip() {
        let mut c = open_memory().unwrap();
        let a = add(&mut c, 28, "Romans");
        let b = add(&mut c, 29, "Romans");
        grade(&mut c, a.id, SESSION, 6);
        let before = memory::list(&c, None).unwrap();

        // Reset of the deck.
        undo::action(&mut c, Act::new("undo.memory.reset").arg("deck", "Romans"), |tx| memory::reset(tx, Some("Romans"), 120)).unwrap();
        assert!(memory::list(&c, None).unwrap().iter().all(|v| v.last_day.is_none()));
        let step = undo::undo_step(&mut c, None).unwrap().expect("undo reset");
        assert_eq!(step.entry.label_key, "undo.memory.reset");
        assert_eq!(memory::list(&c, None).unwrap(), before, "progress is back");
        undo::redo_step(&mut c, None).unwrap().expect("redo reset");
        assert!(memory::get(&c, a.id).unwrap().last_day.is_none());
        undo::undo_step(&mut c, None).unwrap().expect("undo reset again");

        // Removal of both verses.
        undo::action(&mut c, Act::new("undo.memory.remove").arg("n", 2), |tx| memory::remove(tx, &[a.id, b.id])).unwrap();
        assert!(memory::list(&c, None).unwrap().is_empty());
        let step = undo::undo_step(&mut c, None).unwrap().expect("undo remove");
        assert_eq!(step.entry.label_key, "undo.memory.remove");
        assert_eq!(memory::list(&c, None).unwrap(), before, "both verses with their state are back");
        undo::redo_step(&mut c, None).unwrap().expect("redo remove");
        assert!(memory::list(&c, None).unwrap().is_empty());
        undo::undo_step(&mut c, None).unwrap().expect("undo remove again");

        // Adding.
        let d = add(&mut c, 30, "");
        assert_eq!(memory::list(&c, None).unwrap().len(), 3);
        let step = undo::undo_step(&mut c, None).unwrap().expect("undo add");
        assert_eq!(step.entry.label_key, "undo.memory.add");
        assert_eq!(memory::list(&c, None).unwrap(), before);
        undo::redo_step(&mut c, None).unwrap().expect("redo add");
        assert_eq!(memory::get(&c, d.id).unwrap(), d);
    }
}
