//! Locating Socinus Bible anchors (milestone 0.6): locating work passages named by section slug and
//! block ordinal (topic paths, ADR 0081 of the app; backups of the app), and the content side of
//! the backup import (`user::mobile::Resolver`).
//!
//! Content protection: `locate_works` returns identifiers and titles only, never block text,
//! and takes at most `LOCATE_LIMIT` passages per call. The resolver reads block and verse text
//! internally to convert offsets; nothing of it leaves this module.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::commands::bible::locate_version;
use crate::commands::blocking;
use crate::content::{ContentError, ContentStore, Db, Result};
use crate::user::mobile::{char_offset, Resolver};
use crate::AppState;

/// Most passages per `locate_works` call (the longest topic path has 16 stations).
pub const LOCATE_LIMIT: usize = 200;

/// A work passage as the mobile data names it.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkLocator {
    pub slug: String,
    pub lang: String,
    pub section: String,
    pub block: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LocatedWork {
    pub work_id: i64,
    pub section_id: i64,
    pub block_id: i64,
    pub work_title: String,
    pub work_author: Option<String>,
    pub section_title: Option<String>,
}

fn locate_one(c: &Connection, l: &WorkLocator) -> Result<Option<LocatedWork>> {
    Ok(c.query_row(
        "SELECT w.id, s.id, b.id, w.title, w.author, s.title FROM work w JOIN section s ON s.work_id = w.id
           JOIN block b ON b.section_id = s.id
          WHERE w.slug = ?1 AND w.lang = ?2 AND s.slug = ?3 AND b.ordinal = ?4",
        params![l.slug, l.lang, l.section, l.block],
        |r| {
            Ok(LocatedWork {
                work_id: r.get(0)?,
                section_id: r.get(1)?,
                block_id: r.get(2)?,
                work_title: r.get(3)?,
                work_author: r.get(4)?,
                section_title: r.get(5)?,
            })
        },
    )
    .optional()?)
}

pub fn locate_works_in(store: &ContentStore, list: &[WorkLocator]) -> Result<Vec<Option<LocatedWork>>> {
    if list.len() > LOCATE_LIMIT {
        return Err(ContentError::Other(format!("at most {LOCATE_LIMIT} passages per call")));
    }
    store.with(Db::Library, |c| list.iter().map(|l| locate_one(c, l)).collect())
}

/// Finds work passages by work slug, language, section slug and block ordinal; `null` where this
/// content package has no such passage. Titles only, no text.
#[tauri::command]
pub async fn locate_works(state: State<'_, AppState>, passages: Vec<WorkLocator>) -> Result<Vec<Option<LocatedWork>>> {
    let store = state.store()?;
    blocking(move || locate_works_in(&store, &passages)).await
}

/// Places the anchors of a Socinus Bible backup in this content package.
pub struct ContentResolver<'a>(pub &'a ContentStore);

/// Token spans (UTF-16 offsets) of `verse.tokens_json` (ADR 0004 of the app): `[gap, ±length, …]`.
fn token_spans(tokens_json: &str) -> Vec<(i64, i64)> {
    let rows: Vec<Vec<i64>> = serde_json::from_str(tokens_json).unwrap_or_default();
    let mut cursor = 0i64;
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        if row.len() < 2 {
            return Vec::new();
        }
        let start = cursor + row[0].max(0);
        let end = start + row[1].abs();
        out.push((start, end));
        cursor = end;
    }
    out
}

/// First and last token overlapping [start, end); `None` if all tokens are covered.
pub fn words_of_range(spans: &[(i64, i64)], start: i64, end: i64) -> Option<(i64, i64)> {
    let hit: Vec<i64> = spans.iter().enumerate().filter(|(_, (s, e))| *s < end && *e > start).map(|(i, _)| i as i64).collect();
    let (first, last) = (*hit.first()?, *hit.last()?);
    if first == 0 && last == spans.len() as i64 - 1 {
        None
    } else {
        Some((first, last))
    }
}

impl Resolver for ContentResolver<'_> {
    fn work(&self, work_slug: &str, lang: &str, section_slug: &str, block_ordinal: i64, range: Option<(i64, i64)>) -> Option<(i64, i64, i64)> {
        let (block_id, json): (i64, String) = self
            .0
            .with(Db::Library, |c| {
                Ok(c.query_row(
                    "SELECT b.id, b.json FROM work w JOIN section s ON s.work_id = w.id JOIN block b ON b.section_id = s.id
                      WHERE w.slug = ?1 AND w.lang = ?2 AND s.slug = ?3 AND b.ordinal = ?4",
                    params![work_slug, lang, section_slug, block_ordinal],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?)
            })
            .ok()??;
        let text = crate::guard::block_text(&json);
        let len = text.chars().count() as i64;
        let (start, end) = match range {
            Some((s, e)) => (char_offset(&text, s), char_offset(&text, e)),
            None => (0, len),
        };
        // An empty block (image, rule) still needs a non-empty range for the anchor.
        Some((block_id, start.min(len), end.max(start.min(len) + 1)))
    }

    fn verse_words(&self, version: &str, canon_id: i64, start: i64, end: i64) -> Option<(i64, i64)> {
        let tokens: String = self
            .0
            .with(locate_version(version), |c| {
                Ok(c.query_row(
                    "SELECT v.tokens_json FROM verse v JOIN version x ON x.id = v.version_id WHERE x.code = ?1 AND v.canon_id = ?2 LIMIT 1",
                    params![version, canon_id],
                    |r| r.get(0),
                )
                .optional()?)
            })
            .ok()??;
        words_of_range(&token_spans(&tokens), start, end)
    }

    fn has_version(&self, version: &str) -> bool {
        self.0
            .with(locate_version(version), |c| Ok(c.query_row("SELECT EXISTS (SELECT 1 FROM version WHERE code = ?1)", [version], |r| r.get(0))?))
            .unwrap_or(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_ranges() {
        // "Also hat Gott" → tokens at 0–4, 5–8, 9–13.
        let spans = token_spans("[[0,4],[1,3],[1,-4]]");
        assert_eq!(spans, vec![(0, 4), (5, 8), (9, 13)]);
        assert_eq!(words_of_range(&spans, 0, 13), None, "whole verse");
        assert_eq!(words_of_range(&spans, 5, 8), Some((1, 1)));
        assert_eq!(words_of_range(&spans, 3, 10), None, "touching all tokens is the whole verse");
        assert_eq!(words_of_range(&spans, 6, 13), Some((1, 2)));
        assert_eq!(words_of_range(&spans, 20, 30), None);
    }
}

#[cfg(all(test, has_material))]
mod content_tests {
    use super::*;
    use std::path::PathBuf;

    fn store() -> Option<ContentStore> {
        let dir = std::env::var("SOZZINI_CONTENT_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../content"));
        if !dir.join("library.szdb").exists() {
            eprintln!("no content package, skipped");
            return None;
        }
        Some(ContentStore::open(&dir).expect("content package opens"))
    }

    #[derive(Deserialize)]
    struct Anchor {
        section: String,
        block: i64,
    }
    #[derive(Deserialize)]
    struct Work {
        slug: String,
        de: Anchor,
        en: Anchor,
        pl: Option<Anchor>,
    }
    #[derive(Deserialize)]
    struct Station {
        id: String,
        work: Option<Work>,
    }
    #[derive(Deserialize)]
    struct Path {
        id: String,
        stations: Vec<Station>,
    }
    #[derive(Deserialize)]
    struct Topics {
        paths: Vec<Path>,
    }

    /// Every work passage of every topic path opens in the real content package (in each language
    /// the data names).
    #[test]
    fn every_topic_station_work_is_found() {
        let Some(s) = store() else { return };
        let topics: Topics = serde_json::from_str(include_str!("../../../src/panels/topics/topics.json")).unwrap();
        let mut missing = Vec::new();
        let mut found = 0;
        for p in &topics.paths {
            for st in &p.stations {
                let Some(w) = &st.work else { continue };
                for (lang, a) in [("de", Some(&w.de)), ("en", Some(&w.en)), ("pl", w.pl.as_ref())] {
                    let Some(a) = a else { continue };
                    let l = WorkLocator { slug: w.slug.clone(), lang: lang.into(), section: a.section.clone(), block: a.block };
                    match locate_works_in(&s, &[l]).unwrap().remove(0) {
                        Some(_) => found += 1,
                        None => missing.push(format!("{}/{} {} {lang}", p.id, st.id, w.slug)),
                    }
                }
            }
        }
        assert!(missing.is_empty(), "{} found, missing: {missing:#?}", found);
    }

    #[test]
    fn resolver_places_real_passages() {
        let Some(s) = store() else { return };
        let r = ContentResolver(&s);
        // Romans 3:23 in the KJV: a few words in the middle are a token range, the whole verse none.
        let w = r.verse_words("KJV", 45_003_023, 4, 15).expect("partial range");
        assert!(w.0 <= w.1);
        assert_eq!(r.verse_words("KJV", 45_003_023, 0, 10_000), None);
        let (block, start, end) = r.work("rakower-katechismus", "de", "die-heilsnotwendigkeit-der-gotteserkenntnis", 6, None).expect("block");
        assert!(block > 0 && start == 0 && end > 10);
        assert!(r.work("rakower-katechismus", "de", "gibt-es-nicht", 1, None).is_none());
    }
}
