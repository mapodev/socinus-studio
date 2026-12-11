//! Multilingual passage lookup (F11): the book names of every installed edition and imported Bible
//! in their own languages, so that the one box reads "Księga Rodzaju 1,1" or a module's short
//! names, and the verses of one edition at given canon positions, so that search hits and typed
//! references can be shown in another edition. Both are bounded; a protected edition is charged to
//! the read guard once per chapter and hour (`guard::check_read_seen`).

use std::collections::HashSet;

use rusqlite::{params, Connection};
use serde::Serialize;
use tauri::State;

use crate::commands::bible::{is_protected, locate_version, version_id, VERSION_DBS};
use crate::commands::reader::MappedVerse;
use crate::content::{ContentError, ContentStore, Result};
use crate::guard::{self, ReadKind};
use crate::AppState;

/// At most this many names (66 books × some dozen languages and modules).
pub const MAX_NAMES: usize = 6000;
/// At most this many verses per call (one page of search hits, a few chapters of a reference).
pub const MAX_VERSES: usize = 60;
/// At most this many requested spans per call.
pub const MAX_SPANS: usize = 60;
/// Longest book name or short form taken from a file (longer ones are module junk, not names).
pub const MAX_NAME_CHARS: i64 = 80;

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NativeBookName {
    pub book: i64,
    pub lang: String,
    pub name: String,
    /// The edition's own short form (MyBible `short_name`), when it differs from the name.
    pub abbr: Option<String>,
}

fn has_book_names(c: &Connection) -> bool {
    c.query_row("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'book_name'", [], |_| Ok(())).is_ok()
}

/// Adds the names of one file (books 1–66), each (book, name, abbr) once.
pub fn names_in(c: &Connection, out: &mut Vec<NativeBookName>, seen: &mut HashSet<(i64, String, Option<String>)>) -> Result<()> {
    if !has_book_names(c) {
        return Ok(());
    }
    let mut stmt = c.prepare_cached(
        "SELECT book_id, lang, name, NULLIF(trim(abbr), trim(name)) FROM book_name
          WHERE book_id BETWEEN 1 AND 66 AND trim(name) <> ''
            AND length(name) <= ?1 AND coalesce(length(abbr), 0) <= ?1
          ORDER BY book_id, lang",
    )?;
    let rows = stmt.query_map([MAX_NAME_CHARS], |r| {
        Ok(NativeBookName { book: r.get(0)?, lang: r.get(1)?, name: r.get::<_, String>(2)?.trim().to_string(), abbr: r.get::<_, Option<String>>(3)?.filter(|a| !a.is_empty()) })
    })?;
    for row in rows {
        let n = row?;
        if out.len() >= MAX_NAMES {
            break;
        }
        if seen.insert((n.book, n.name.clone(), n.abbr.clone())) {
            out.push(n);
        }
    }
    Ok(())
}

/// Names of all installed editions and enabled imported Bibles.
pub fn book_names_in(store: &ContentStore) -> Result<Vec<NativeBookName>> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for db in VERSION_DBS {
        if store.has(db) {
            store.with(db, |c| names_in(c, &mut out, &mut seen))?;
        }
    }
    for m in crate::modules::enabled_bibles() {
        // A module that cannot be opened just adds no names.
        let _ = store.with(locate_version(&m.code), |c| names_in(c, &mut out, &mut seen));
    }
    Ok(out)
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| ContentError::Other(e.to_string()))?
}

#[tauri::command]
pub async fn lookup_book_names(state: State<'_, AppState>) -> Result<Vec<NativeBookName>> {
    let store = state.store()?;
    blocking(move || book_names_in(&store)).await
}

/// The verses of one canon span, at most `limit`, without word tokens. The span is first cut to its
/// first `limit` mapped positions through the canon index, so a huge span ("Ps 1-150", `[0, MAX]`)
/// never reads more than a few rows.
fn span_verses(c: &Connection, vid: i64, lo: i64, hi: i64, limit: usize) -> Result<Vec<MappedVerse>> {
    let end: Option<i64> = c.query_row(
        "SELECT max(canon_id) FROM (SELECT canon_id FROM verse_map WHERE version_id = ?1 AND canon_id BETWEEN ?2 AND ?3
          ORDER BY canon_id LIMIT ?4)",
        params![vid, lo, hi, limit as i64],
        |r| r.get(0),
    )?;
    let Some(hi) = end else { return Ok(Vec::new()) };
    let mut stmt = c.prepare_cached(
        "SELECT v.local_book, v.local_chapter, v.local_verse, v.text,
                (SELECT group_concat(x.canon_id) FROM verse_map x
                  WHERE x.version_id = v.version_id AND x.local_book = v.local_book
                    AND x.local_chapter = v.local_chapter AND x.local_verse = v.local_verse)
           FROM verse_map m
           JOIN verse v ON v.version_id = m.version_id AND v.local_book = m.local_book
                       AND v.local_chapter = m.local_chapter AND v.local_verse = m.local_verse
          WHERE m.version_id = ?1 AND m.canon_id BETWEEN ?2 AND ?3
          GROUP BY v.local_book, v.local_chapter, v.local_verse
          ORDER BY min(m.canon_id), v.local_verse
          LIMIT ?4",
    )?;
    let rows = stmt.query_map(params![vid, lo, hi, limit as i64], |r| {
        let ids: Option<String> = r.get(4)?;
        Ok(MappedVerse {
            book: r.get(0)?,
            chapter: r.get(1)?,
            verse: r.get(2)?,
            text: r.get(3)?,
            tokens_json: String::new(),
            canon_ids: ids.unwrap_or_default().split(',').filter_map(|s| s.parse().ok()).collect(),
            aligns: vec![],
            strongs: vec![],
        })
    })?;
    Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
}

/// Verses of `version` at the canon spans `[from, to]`, in span order, each verse once; at most
/// [`MAX_VERSES`] (the rest is cut off).
pub fn verses_at(store: &ContentStore, version: &str, spans: &[[i64; 2]]) -> Result<Vec<MappedVerse>> {
    if spans.len() > MAX_SPANS {
        return Err(ContentError::Other(format!("at most {MAX_SPANS} spans")));
    }
    store.with(locate_version(version), |c| {
        let vid = version_id(c, version)?;
        let mut out: Vec<MappedVerse> = Vec::new();
        let mut seen = HashSet::new();
        for [a, b] in spans {
            let left = MAX_VERSES - out.len();
            if left == 0 {
                break;
            }
            for v in span_verses(c, vid, (*a).min(*b), (*a).max(*b), left)? {
                if out.len() < MAX_VERSES && seen.insert((v.book, v.chapter, v.verse)) {
                    out.push(v);
                }
            }
        }
        Ok(out)
    })
}

/// [`verses_at`], charged to the read guard when the edition is protected: one Racovian NT chapter
/// unit per chapter not shown within the last hour (keys `"{version}:{canon chapter}"`, as the book
/// preview), so paging through search hits of one chapter does not drain the budget verse by verse.
pub fn verses_guarded(store: &ContentStore, version: &str, spans: &[[i64; 2]]) -> Result<Vec<MappedVerse>> {
    let out = verses_at(store, version, spans)?;
    if is_protected(version) {
        guard::check_read_seen(ReadKind::RntChapter, &chapter_keys(version, &out))?;
    }
    Ok(out)
}

/// Read-guard keys of the chapters `verses` come from (canon chapter, else the local one).
fn chapter_keys(version: &str, verses: &[MappedVerse]) -> Vec<String> {
    verses
        .iter()
        .map(|v| {
            let chapter = v.canon_ids.first().map_or(v.book * 1000 + v.chapter, |c| c / 1000);
            format!("{version}:{chapter}")
        })
        .collect()
}

#[tauri::command]
pub async fn lookup_verses(state: State<'_, AppState>, version: String, spans: Vec<[i64; 2]>) -> Result<Vec<MappedVerse>> {
    let store = state.store()?;
    blocking(move || verses_guarded(&store, &version, &spans)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn store() -> Option<ContentStore> {
        let dir = std::env::var("SOZZINI_CONTENT_DIR").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../content"));
        dir.join("bible.szdb").exists().then(|| ContentStore::open(&dir).expect("open package"))
    }

    #[test]
    fn names_keep_short_forms_that_differ_from_the_name() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE book_name (book_id INTEGER, lang TEXT, name TEXT, abbr TEXT);
             INSERT INTO book_name VALUES (58, 'pl', 'List do Hebrajczyków', 'Hbr'), (43, 'pl', 'Ewangelia Jana', 'Ewangelia Jana'),
                                          (70, 'pl', 'Tobiasz', 'Tb'), (1, 'pl', '  ', 'Rdz'),
                                          (2, 'pl', printf('%.100c', 'x'), 'Wj'), (3, 'pl', 'Kapłańska', printf('%.100c', 'x'));",
        )
        .unwrap();
        let (mut out, mut seen) = (Vec::new(), HashSet::new());
        names_in(&c, &mut out, &mut seen).unwrap();
        names_in(&c, &mut out, &mut seen).unwrap();
        assert_eq!(
            out,
            vec![
                NativeBookName { book: 43, lang: "pl".into(), name: "Ewangelia Jana".into(), abbr: None },
                NativeBookName { book: 58, lang: "pl".into(), name: "List do Hebrajczyków".into(), abbr: Some("Hbr".into()) },
            ]
        );
        // A file without the table adds nothing.
        names_in(&Connection::open_in_memory().unwrap(), &mut out, &mut seen).unwrap();
        assert_eq!(out.len(), 2);
    }

    #[test]
    fn verses_at_canon_positions_are_bounded() {
        let Some(store) = store() else { return };
        let v = verses_at(&store, "LUT1912", &[[43003016, 43003016], [45008028, 45008028], [43003016, 43003016]]).unwrap();
        assert_eq!(v.len(), 2);
        assert!(v[0].text.starts_with("Also hat Gott die Welt geliebt"), "{}", v[0].text);
        assert!(v[0].canon_ids.contains(&43003016) && v[0].tokens_json.is_empty());
        assert_eq!((v[1].book, v[1].chapter, v[1].verse), (45, 8, 28));
        let chapters = verses_at(&store, "KJV", &[[19119001, 19119176]]).unwrap();
        assert_eq!(chapters.len(), MAX_VERSES);
        assert_eq!((chapters[0].chapter, chapters[0].verse, chapters[59].verse), (119, 1, 60));
        assert!(verses_at(&store, "KJV", &vec![[43003016, 43003016]; MAX_SPANS + 1]).is_err());
        // Huge spans read only the first verses.
        let all = verses_at(&store, "KJV", &[[0, i64::MAX]]).unwrap();
        assert_eq!(all.len(), MAX_VERSES);
        assert_eq!((all[0].book, all[0].chapter, all[0].verse), (1, 1, 1));
        let names = book_names_in(&store).unwrap();
        assert!(names.len() <= MAX_NAMES);
        assert!(names.iter().all(|n| (1..=66).contains(&n.book)));
    }

    #[test]
    fn protected_verses_are_charged_once_per_chapter_and_hour() {
        let Some(store) = store() else { return };
        let before = guard::read_units_recorded(ReadKind::RntChapter);
        let excerpts = guard::read_units_recorded(ReadKind::Excerpt);
        let v = verses_guarded(&store, "RNT1630", &[[43001001, 43001012], [43002001, 43002003]]).unwrap();
        assert!(v.len() >= 15, "{}", v.len());
        assert_eq!(guard::read_units_recorded(ReadKind::RntChapter) - before, 2, "John 1 and 2");
        // The same chapters again within the hour: free; a new chapter: one more unit.
        verses_guarded(&store, "RNT1630", &[[43001005, 43001006]]).unwrap();
        verses_guarded(&store, "RNT1630", &[[43003016, 43003016]]).unwrap();
        assert_eq!(guard::read_units_recorded(ReadKind::RntChapter) - before, 3);
        assert_eq!(guard::read_units_recorded(ReadKind::Excerpt), excerpts, "no per-verse excerpts any more");
        // Free editions cost nothing.
        verses_guarded(&store, "LUT1912", &[[43001001, 43001012], [43004001, 43004002]]).unwrap();
        assert_eq!(guard::read_units_recorded(ReadKind::RntChapter) - before, 3);
    }

    #[test]
    fn chapter_keys_use_the_canon_chapter() {
        let v = |book, chapter, canon: Vec<i64>| MappedVerse { book, chapter, verse: 1, text: String::new(), tokens_json: String::new(), canon_ids: canon, aligns: vec![], strongs: vec![] };
        let keys = chapter_keys("RNT1630", &[v(43, 1, vec![43_001_001]), v(43, 1, vec![43_001_002]), v(64, 1, vec![]), v(45, 16, vec![45_016_025])]);
        assert_eq!(keys, vec!["RNT1630:43001", "RNT1630:43001", "RNT1630:64001", "RNT1630:45016"]);
    }
}
