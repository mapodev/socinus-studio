//! Objection trainer progress (FEATURES N01): one spaced-repetition card per dispute dossier and
//! direction. The schedule itself (SM-2) is computed in the UI (`src/panels/drill/sm2.ts`); this
//! module stores the card states, checks their bounds and merges them on backup import.
//!
//! Card ids are `<dossier id>:f` (received argument → recall the Socinian answer) and
//! `<dossier id>:r` (Socinian answer → recall the received argument). Days are calendar days since
//! 1970-01-01 (like reading plans). An unknown dossier id is kept as it is.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::{now_ms, Result, UserError};

/// Most cards kept (63 dossiers × 2 directions today; room for more dossiers).
pub const MAX_CARDS: usize = 2_000;
/// Longest interval (about 100 years).
pub const MAX_INTERVAL: i64 = 36_500;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DrillCard {
    pub card_id: String,
    /// SM-2 ease factor, 1.3–5.0.
    pub ease: f64,
    /// Current interval in days.
    pub interval: i64,
    /// Successful reviews in a row.
    pub reps: i64,
    /// Times forgotten.
    pub lapses: i64,
    /// Calendar day the card is due.
    pub due_day: i64,
    /// Calendar day of the last review.
    pub last_day: i64,
    /// Last grade: 0 again, 1 hard, 2 good, 3 easy.
    pub last_grade: i64,
    /// Unix milliseconds of the last change (set by the store).
    #[serde(default)]
    pub updated_at: i64,
}

fn check(card: &DrillCard) -> Result<()> {
    let id_ok = card.card_id.len() <= 80
        && card
            .card_id
            .rsplit_once(':')
            .is_some_and(|(dossier, dir)| !dossier.is_empty() && dossier.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') && matches!(dir, "f" | "r"));
    let ok = id_ok
        && (1.3..=5.0).contains(&card.ease)
        && (0..=MAX_INTERVAL).contains(&card.interval)
        && (0..=100_000).contains(&card.reps)
        && (0..=100_000).contains(&card.lapses)
        && (0..=200_000).contains(&card.due_day)
        && (0..=200_000).contains(&card.last_day)
        && (0..=3).contains(&card.last_grade);
    if ok {
        Ok(())
    } else {
        Err(UserError::Invalid(format!("invalid drill card {}", card.card_id)))
    }
}

fn row(r: &rusqlite::Row) -> rusqlite::Result<DrillCard> {
    Ok(DrillCard {
        card_id: r.get(0)?,
        ease: r.get(1)?,
        interval: r.get(2)?,
        reps: r.get(3)?,
        lapses: r.get(4)?,
        due_day: r.get(5)?,
        last_day: r.get(6)?,
        last_grade: r.get(7)?,
        updated_at: r.get(8)?,
    })
}

const COLS: &str = "card_id, ease, interval_days, reps, lapses, due_day, last_day, last_grade, updated_at";

/// All cards, due first.
pub fn list(c: &Connection) -> Result<Vec<DrillCard>> {
    let mut stmt = c.prepare(&format!("SELECT {COLS} FROM drill_card ORDER BY due_day, card_id"))?;
    let rows = stmt.query_map([], row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn upsert(c: &Connection, card: &DrillCard, updated_at: i64) -> Result<()> {
    c.execute(
        "INSERT INTO drill_card (card_id, ease, interval_days, reps, lapses, due_day, last_day, last_grade, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT (card_id) DO UPDATE SET ease = excluded.ease, interval_days = excluded.interval_days, reps = excluded.reps,
           lapses = excluded.lapses, due_day = excluded.due_day, last_day = excluded.last_day, last_grade = excluded.last_grade,
           updated_at = excluded.updated_at",
        params![card.card_id, card.ease, card.interval, card.reps, card.lapses, card.due_day, card.last_day, card.last_grade, updated_at],
    )?;
    Ok(())
}

/// Stores the state of a card after a review; returns it with the new `updated_at`.
pub fn save(c: &Connection, card: &DrillCard) -> Result<DrillCard> {
    check(card)?;
    let exists: bool = c.query_row("SELECT EXISTS (SELECT 1 FROM drill_card WHERE card_id = ?1)", [&card.card_id], |r| r.get(0))?;
    if !exists && c.query_row("SELECT count(*) FROM drill_card", [], |r| r.get::<_, i64>(0))? as usize >= MAX_CARDS {
        return Err(UserError::Invalid("too many drill cards".into()));
    }
    let now = now_ms();
    upsert(c, card, now)?;
    Ok(DrillCard { updated_at: now, ..card.clone() })
}

/// Forgets cards: all of them, or those of one dossier (both directions).
pub fn reset(c: &Connection, dossier: Option<&str>) -> Result<usize> {
    Ok(match dossier {
        None => c.execute("DELETE FROM drill_card", [])?,
        Some(id) => c.execute("DELETE FROM drill_card WHERE card_id IN (?1 || ':f', ?1 || ':r')", [id])?,
    })
}

/// Import (backup restore): the more recently changed state of a card wins. Returns whether it changed.
pub fn merge(c: &Connection, card: &DrillCard) -> Result<bool> {
    check(card)?;
    let mine: Option<i64> = c.query_row("SELECT updated_at FROM drill_card WHERE card_id = ?1", [&card.card_id], |r| r.get(0)).optional()?;
    if mine.is_some_and(|t| t >= card.updated_at) {
        return Ok(false);
    }
    upsert(c, card, card.updated_at)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::user::open_memory;

    fn card(id: &str, due: i64) -> DrillCard {
        DrillCard { card_id: id.into(), ease: 2.5, interval: 3, reps: 1, lapses: 0, due_day: due, last_day: due - 3, last_grade: 2, updated_at: 0 }
    }

    #[test]
    fn save_list_reset() {
        let c = open_memory().unwrap();
        save(&c, &card("joh-1-1:f", 20_010)).unwrap();
        save(&c, &card("joh-1-1:r", 20_005)).unwrap();
        let saved = save(&c, &card("phil-2-6-11:f", 20_007)).unwrap();
        assert!(saved.updated_at > 0);
        let ids: Vec<String> = list(&c).unwrap().into_iter().map(|c| c.card_id).collect();
        assert_eq!(ids, ["joh-1-1:r", "phil-2-6-11:f", "joh-1-1:f"], "due first");
        let mut again = card("joh-1-1:f", 20_011);
        again.lapses = 1;
        save(&c, &again).unwrap();
        assert_eq!(list(&c).unwrap().iter().find(|x| x.card_id == "joh-1-1:f").unwrap().lapses, 1);
        assert_eq!(reset(&c, Some("joh-1-1")).unwrap(), 2);
        assert_eq!(reset(&c, None).unwrap(), 1);
    }

    #[test]
    fn rejects_out_of_bounds_states() {
        let c = open_memory().unwrap();
        for bad in [
            DrillCard { ease: 1.0, ..card("a:f", 1) },
            DrillCard { interval: -1, ..card("a:f", 1) },
            DrillCard { last_grade: 4, ..card("a:f", 1) },
            card("a:x", 1),
            card("no-direction", 1),
            card("bad id;:f", 1),
            card(":f", 1),
        ] {
            assert!(save(&c, &bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn merge_prefers_the_newer_state() {
        let c = open_memory().unwrap();
        let mine = save(&c, &card("joh-1-1:f", 100)).unwrap();
        let older = DrillCard { updated_at: mine.updated_at - 1, due_day: 5, ..mine.clone() };
        assert!(!merge(&c, &older).unwrap());
        let newer = DrillCard { updated_at: mine.updated_at + 1, due_day: 200, ..mine.clone() };
        assert!(merge(&c, &newer).unwrap());
        assert_eq!(list(&c).unwrap()[0].due_day, 200);
        assert!(merge(&c, &card("joh-20-28:r", 9)).unwrap(), "new cards are added");
    }
}
