//! Sermon editor depth (FEATURES L64): the illustration library (`user::illustrations`) and the
//! word counts behind the speaking-time estimate.
//!
//! Every user-initiated library change is one undoable action (area `illustrations`); label args
//! carry only the user's own titles. Reads are bounded (`MAX_LIST`, `MAX_TAG_LIST`, `MAX_USES`).
//! `sermon_passage_words` returns numbers only, never text: how many words the read-aloud passages
//! have in the chosen edition.

use rusqlite::{params, Connection};
use tauri::{AppHandle, Manager, State};

use crate::commands::bible::{locate_version, version_id};
use crate::commands::undo::undoable;
use crate::commands::user::blocking;
use crate::user::illustrations::{self, Illustration, Input, Page, Query, TagCount, Use};
use crate::user::undo::Act;
use crate::user::{Result, UserStore};
use crate::AppState;

const AREA: &str = "illustrations";
/// Most ranges one word count takes.
pub const MAX_WORD_RANGES: usize = 200;
/// Most verses one word count reads (about four long books); later ranges stay unknown.
pub const MAX_WORD_VERSES: i64 = 5_000;

async fn on_store<T: Send + 'static>(app: AppHandle, f: impl FnOnce(&AppHandle, &UserStore) -> Result<T> + Send + 'static) -> Result<T> {
    blocking(move || f(&app, &app.state::<UserStore>())).await
}

/// Label arg: the user's own title, shortened.
fn short(s: &str) -> String {
    let s = s.trim();
    if s.chars().count() <= 60 {
        s.to_string()
    } else {
        format!("{}…", s.chars().take(59).collect::<String>())
    }
}

#[tauri::command]
pub async fn illustration_search(app: AppHandle, query: Query) -> Result<Page> {
    on_store(app, move |_, store| store.with(|c| illustrations::search(c, &query))).await
}

#[tauri::command]
pub async fn illustration_get(app: AppHandle, id: i64) -> Result<Illustration> {
    on_store(app, move |_, store| store.with(|c| illustrations::get(c, id))).await
}

/// Several illustrations by uid (the sermon items that came from the library); unknown uids are
/// left out. At most `MAX_LIST`.
#[tauri::command]
pub async fn illustration_by_uids(app: AppHandle, uids: Vec<String>) -> Result<Vec<Illustration>> {
    on_store(app, move |_, store| {
        store.with(|c| {
            let mut out = Vec::new();
            for uid in uids.iter().take(illustrations::MAX_LIST as usize) {
                if crate::user::pack::valid_uid(uid) {
                    if let Some(it) = illustrations::by_uid(c, uid)? {
                        out.push(it);
                    }
                }
            }
            Ok(out)
        })
    })
    .await
}

#[tauri::command]
pub async fn illustration_create(app: AppHandle, input: Input) -> Result<Illustration> {
    on_store(app, move |app, store| {
        let act = Act::new("undo.illustration.create").arg("title", short(&input.title));
        undoable(app, store, AREA, act, |tx| illustrations::create(tx, &input))
    })
    .await
}

#[tauri::command]
pub async fn illustration_update(app: AppHandle, id: i64, input: Input) -> Result<Illustration> {
    on_store(app, move |app, store| {
        let old = store.with(|c| illustrations::get(c, id))?.title;
        let act = Act::new("undo.illustration.edit").arg("title", short(&old));
        undoable(app, store, AREA, act, |tx| illustrations::update(tx, id, &input))
    })
    .await
}

#[tauri::command]
pub async fn illustration_delete(app: AppHandle, id: i64) -> Result<()> {
    on_store(app, move |app, store| {
        let title = store.with(|c| illustrations::get(c, id))?.title;
        undoable(app, store, AREA, Act::new("undo.illustration.delete").arg("title", short(&title)), |tx| illustrations::delete(tx, id))
    })
    .await
}

#[tauri::command]
pub async fn illustration_tags(app: AppHandle, limit: u32) -> Result<Vec<TagCount>> {
    on_store(app, move |_, store| store.with(|c| illustrations::tags(c, limit))).await
}

/// Sermons that used the illustration, with when and where they were held (preaching log).
#[tauri::command]
pub async fn illustration_uses(app: AppHandle, uid: String, exclude: Option<i64>) -> Result<Vec<Use>> {
    on_store(app, move |_, store| store.with(|c| illustrations::uses(c, &uid, exclude))).await
}

/// Words of each range in `version` (`None`: not in the edition or past [`MAX_WORD_VERSES`]).
#[tauri::command]
pub async fn sermon_passage_words(state: State<'_, AppState>, version: String, ranges: Vec<[i64; 2]>) -> crate::content::Result<Vec<Option<u32>>> {
    let store = state.store()?;
    crate::commands::blocking(move || store.with(locate_version(&version), |c| passage_words(c, &version, &ranges))).await
}

/// Words of a verse text: whitespace-separated parts with at least one letter or digit.
pub fn count_words(text: &str) -> u32 {
    text.split_whitespace().filter(|w| w.chars().any(char::is_alphanumeric)).count() as u32
}

pub fn passage_words(c: &Connection, version: &str, ranges: &[[i64; 2]]) -> crate::content::Result<Vec<Option<u32>>> {
    if ranges.len() > MAX_WORD_RANGES {
        return Err(crate::content::ContentError::Other("too many passages".into()));
    }
    let vid = version_id(c, version)?;
    let mut stmt = c.prepare_cached("SELECT text FROM verse WHERE version_id = ?1 AND canon_id BETWEEN ?2 AND ?3 LIMIT ?4")?;
    let mut read = 0i64;
    let mut out = Vec::with_capacity(ranges.len());
    for &[from, to] in ranges {
        // A whole chapter may end in verse 0.
        let to = if to % 1000 == 0 { to + 999 } else { to };
        let left = MAX_WORD_VERSES - read;
        if from < 1_000_000 || to < from || left <= 0 {
            out.push(None);
            continue;
        }
        let mut words = 0u32;
        let mut verses = 0i64;
        let mut rows = stmt.query(params![vid, from, to, left + 1])?;
        while let Some(r) = rows.next()? {
            verses += 1;
            words += count_words(&r.get::<_, String>(0)?);
        }
        read += verses;
        out.push(if verses == 0 || verses > left { None } else { Some(words) });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE version (id INTEGER PRIMARY KEY, code TEXT);
             CREATE TABLE verse (version_id INTEGER, local_book INTEGER, local_chapter INTEGER, local_verse INTEGER, canon_id INTEGER, text TEXT);
             INSERT INTO version VALUES (1, 'LUT1912'), (2, 'KJV');",
        )
        .unwrap();
        for v in 1..=39i64 {
            c.execute("INSERT INTO verse VALUES (1, 45, 8, ?1, ?2, 'Denn ich bin gewiß, daß – weder Tod noch Leben')", params![v, 45_008_000 + v]).unwrap();
            c.execute("INSERT INTO verse VALUES (2, 45, 8, ?1, ?2, 'For I am persuaded')", params![v, 45_008_000 + v]).unwrap();
        }
        c
    }

    #[test]
    fn words_are_counted_without_punctuation() {
        assert_eq!(count_words("Denn ich bin gewiß, daß – weder Tod noch Leben"), 9);
        assert_eq!(count_words("  "), 0);
        assert_eq!(count_words("J 3,16 — „Bóg”"), 3);
    }

    #[test]
    fn passages_are_counted_per_edition_and_bounded() {
        let c = db();
        // one verse, a part, the whole chapter (ending in verse 0), a passage the edition lacks
        let r = passage_words(&c, "LUT1912", &[[45_008_028, 45_008_028], [45_008_028, 45_008_030], [45_008_000, 45_008_000], [43_003_016, 43_003_016]]).unwrap();
        assert_eq!(r, vec![Some(9), Some(27), Some(39 * 9), None]);
        assert_eq!(passage_words(&c, "KJV", &[[45_008_028, 45_008_030]]).unwrap(), vec![Some(12)]);
        assert!(passage_words(&c, "NOPE", &[[45_008_028, 45_008_028]]).is_err());
        assert!(passage_words(&c, "KJV", &vec![[45_008_028, 45_008_028]; MAX_WORD_RANGES + 1]).is_err());
        assert_eq!(passage_words(&c, "KJV", &[[45_008_030, 45_008_028], [3, 4]]).unwrap(), vec![None, None]);
    }

    #[test]
    fn the_verse_budget_leaves_later_ranges_unknown() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE version (id INTEGER PRIMARY KEY, code TEXT);
             CREATE TABLE verse (version_id INTEGER, local_book INTEGER, local_chapter INTEGER, local_verse INTEGER, canon_id INTEGER, text TEXT);
             INSERT INTO version VALUES (1, 'KJV');",
        )
        .unwrap();
        let tx = c.unchecked_transaction().unwrap();
        for i in 0..(MAX_WORD_VERSES + 10) {
            let (ch, v) = (1 + i / 100, 1 + i % 100);
            tx.execute("INSERT INTO verse VALUES (1, 19, ?1, ?2, ?3, 'a b')", params![ch, v, 19_000_000 + ch * 1000 + v]).unwrap();
        }
        tx.commit().unwrap();
        let all = [19_001_001, 19_999_999];
        let r = passage_words(&c, "KJV", &[[19_001_001, 19_001_010], all, [19_001_001, 19_001_001]]).unwrap();
        assert_eq!(r[0], Some(20));
        assert_eq!(r[1], None, "more verses than the budget left");
        assert_eq!(r[2], None, "the budget is spent");
        // a fresh call has its own budget
        assert_eq!(passage_words(&c, "KJV", &[[19_001_001, 19_001_001]]).unwrap(), vec![Some(2)]);
    }
}
