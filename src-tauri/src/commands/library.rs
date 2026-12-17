//! Library of Socinian works (PLAN §5.6): catalogue, table of contents, scripture index and
//! **one section per call**.
//!
//! Content protection (PLAN §4.3, §9): work text leaves Rust only section by section.
//! `get_work_section` returns exactly one `section` with its blocks, footnotes and the glossary
//! terms used there, after asking the read throttle (`guard::check_read`). Catalogue, table of
//! contents and scripture index carry only titles and references, no running text.
//!
//! Character ranges (`marks`, `ref.char_start/end`) count UTF-16 units like JavaScript.

use std::collections::{BTreeMap, HashMap, HashSet};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::commands::blocking;
use crate::content::{ContentError, ContentStore, Db, Result};
use crate::guard::{self, ReadKind};
use crate::AppState;

/// Bible references in work text are shown from this confidence on (as in the mobile app).
pub const REF_MIN_CONFIDENCE: f64 = 0.9;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WorkInfo {
    pub id: i64,
    pub slug: String,
    pub lang: String,
    pub title: String,
    pub author: Option<String>,
    pub year_orig: Option<i64>,
    pub edition: Option<String>,
    pub status: String,
}

const WORK_COLUMNS: &str = "id, slug, lang, title, author, year_orig, edition, status";

fn work_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<WorkInfo> {
    Ok(WorkInfo {
        id: r.get(0)?,
        slug: r.get(1)?,
        lang: r.get(2)?,
        title: r.get(3)?,
        author: r.get(4)?,
        year_orig: r.get(5)?,
        edition: r.get(6)?,
        status: r.get(7)?,
    })
}

pub fn find_work(c: &Connection, work_id: i64) -> Result<WorkInfo> {
    c.query_row(&format!("SELECT {WORK_COLUMNS} FROM work WHERE id = ?1"), [work_id], work_row)
        .optional()?
        .ok_or_else(|| ContentError::Other(format!("unknown work {work_id}")))
}

/// Catalogue: all works (title data only).
pub fn list_works_in(store: &ContentStore) -> Result<Vec<WorkInfo>> {
    store.with(Db::Library, |c| {
        let mut stmt = c.prepare(&format!("SELECT {WORK_COLUMNS} FROM work ORDER BY author, title, lang"))?;
        let rows = stmt.query_map([], work_row)?;
        Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
    })
}

#[tauri::command]
pub async fn list_works(state: State<'_, AppState>) -> Result<Vec<WorkInfo>> {
    let store = state.store()?;
    blocking(move || list_works_in(&store)).await
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TocEntry {
    pub id: i64,
    pub parent_id: Option<i64>,
    pub ordinal: i64,
    pub level: i64,
    pub title: String,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WorkToc {
    pub work: WorkInfo,
    pub sections: Vec<TocEntry>,
}

fn toc_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<TocEntry> {
    Ok(TocEntry {
        id: r.get(0)?,
        parent_id: r.get(1)?,
        ordinal: r.get(2)?,
        level: r.get(3)?,
        title: r.get::<_, Option<String>>(4)?.unwrap_or_default(),
    })
}

/// Table of contents of a work (headings only).
pub fn work_toc_in(store: &ContentStore, work_id: i64) -> Result<WorkToc> {
    store.with(Db::Library, |c| {
        let work = find_work(c, work_id)?;
        let mut stmt =
            c.prepare_cached("SELECT id, parent_id, ordinal, level, title FROM section WHERE work_id = ?1 ORDER BY ordinal")?;
        let sections = stmt.query_map([work_id], toc_row)?.collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(WorkToc { work, sections })
    })
}

#[tauri::command]
pub async fn get_work_toc(state: State<'_, AppState>, work_id: i64) -> Result<WorkToc> {
    let store = state.store()?;
    blocking(move || work_toc_in(&store, work_id)).await
}

/// Inline mark of a text (kursiv, fett, kapitaelchen, fussnote, glossar, link, he, el, …).
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Mark {
    pub kind: String,
    pub start: i64,
    pub end: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub href: Option<String>,
}

#[derive(Deserialize, Default)]
struct ContentJson {
    #[serde(default)]
    text: String,
    #[serde(default)]
    marks: Vec<Mark>,
    #[serde(default)]
    level: Option<i64>,
}

fn parse_content(json: &str) -> ContentJson {
    serde_json::from_str(json).unwrap_or_default()
}

/// Bible reference in a text (UTF-16 range) with its canon range.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RefSpan {
    pub start: i64,
    pub end: i64,
    pub canon_from: i64,
    pub canon_to: i64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WorkBlock {
    pub id: i64,
    pub section_id: i64,
    pub ordinal: i64,
    /// Block type: p, h, quote, verse, list, argumentum, randnote, sprecher, image, table, hr.
    pub kind: String,
    pub text: String,
    pub marks: Vec<Mark>,
    pub level: Option<i64>,
    pub refs: Vec<RefSpan>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WorkFootnote {
    pub id: i64,
    pub block_id: i64,
    /// The n-th footnote mark of the block belongs to the footnote with `ordinal` n (from 0).
    pub ordinal: i64,
    pub text: String,
    pub marks: Vec<Mark>,
    pub refs: Vec<RefSpan>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GlossaryEntry {
    pub key: String,
    pub name: String,
    pub text: String,
    pub marks: Vec<Mark>,
}

/// Exactly one section of a work with its apparatus.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WorkSection {
    pub work_id: i64,
    pub section: TocEntry,
    pub prev_id: Option<i64>,
    pub next_id: Option<i64>,
    pub blocks: Vec<WorkBlock>,
    pub footnotes: Vec<WorkFootnote>,
    pub glossary: Vec<GlossaryEntry>,
}

fn refs_for_hosts(c: &Connection, host_kind: &str, ids: &[i64]) -> Result<HashMap<i64, Vec<RefSpan>>> {
    let mut out: HashMap<i64, Vec<RefSpan>> = HashMap::new();
    let (Some(&lo), Some(&hi)) = (ids.iter().min(), ids.iter().max()) else {
        return Ok(out);
    };
    let wanted: HashSet<i64> = ids.iter().copied().collect();
    let mut stmt = c.prepare_cached(
        "SELECT host_id, char_start, char_end, canon_from, canon_to FROM ref
          WHERE host_kind = ?1 AND host_id BETWEEN ?2 AND ?3 AND confidence >= ?4
          ORDER BY host_id, char_start",
    )?;
    let rows = stmt.query_map(params![host_kind, lo, hi, REF_MIN_CONFIDENCE], |r| {
        Ok((r.get::<_, i64>(0)?, RefSpan { start: r.get(1)?, end: r.get(2)?, canon_from: r.get(3)?, canon_to: r.get(4)? }))
    })?;
    for row in rows {
        let (host, span) = row?;
        if wanted.contains(&host) {
            out.entry(host).or_default().push(span);
        }
    }
    Ok(out)
}

/// Which section to show: the block's, else the given one, else the first.
fn resolve_section(c: &Connection, work_id: i64, section_id: Option<i64>, block_id: Option<i64>) -> Result<i64> {
    if let Some(b) = block_id {
        let found: Option<i64> = c
            .query_row(
                "SELECT s.id FROM block b JOIN section s ON s.id = b.section_id WHERE b.id = ?1 AND s.work_id = ?2",
                [b, work_id],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(id) = found {
            return Ok(id);
        }
    }
    if let Some(s) = section_id {
        let found: Option<i64> =
            c.query_row("SELECT id FROM section WHERE id = ?1 AND work_id = ?2", [s, work_id], |r| r.get(0)).optional()?;
        if let Some(id) = found {
            return Ok(id);
        }
    }
    c.query_row("SELECT id FROM section WHERE work_id = ?1 ORDER BY ordinal LIMIT 1", [work_id], |r| r.get(0))
        .optional()?
        .ok_or_else(|| ContentError::Other(format!("work {work_id} has no sections")))
}

/// Key of a work section for the read throttle's "shown recently" memory
/// ([`guard::check_read_seen`]): scrolling back to a section, or opening it again from the table
/// of contents, within the hour costs nothing.
pub fn section_read_key(work_id: i64, section_id: i64) -> String {
    format!("work:{work_id}:section:{section_id}")
}

/// Key of a section's apparatus (footnotes, glossary) for the read throttle, see [`section_read_key`].
pub fn apparatus_read_key(work_id: i64, section_id: i64) -> String {
    format!("work:{work_id}:apparatus:{section_id}")
}

/// Returns exactly one section (blocks, footnotes, glossary) after checking the read throttle:
/// charged once per section and hour. The throttle (which may wait for the counter file shared
/// with the MCP process) is asked with no Library connection held.
pub fn work_section_in(store: &ContentStore, work_id: i64, section_id: Option<i64>, block_id: Option<i64>) -> Result<WorkSection> {
    let sid = store.with(Db::Library, |c| resolve_section(c, work_id, section_id, block_id))?;
    guard::check_read_seen(ReadKind::WorkSection, &[section_read_key(work_id, sid)])?;
    let out = store.with(Db::Library, |c| {
        let section = c.query_row("SELECT id, parent_id, ordinal, level, title FROM section WHERE id = ?1", [sid], toc_row)?;

        let neighbour = |sql: &str| -> Result<Option<i64>> {
            Ok(c.query_row(sql, params![work_id, section.ordinal], |r| r.get(0)).optional()?)
        };
        let prev_id = neighbour("SELECT id FROM section WHERE work_id = ?1 AND ordinal < ?2 ORDER BY ordinal DESC LIMIT 1")?;
        let next_id = neighbour("SELECT id FROM section WHERE work_id = ?1 AND ordinal > ?2 ORDER BY ordinal LIMIT 1")?;

        let mut stmt = c.prepare_cached("SELECT id, ordinal, type, json FROM block WHERE section_id = ?1 ORDER BY ordinal")?;
        let raw = stmt
            .query_map([sid], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?)))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        let block_ids: Vec<i64> = raw.iter().map(|b| b.0).collect();
        let mut block_refs = refs_for_hosts(c, "block", &block_ids)?;
        let mut glossary_keys: Vec<String> = Vec::new();
        let mut note_key = |marks: &[Mark]| {
            for m in marks {
                if m.kind == "glossar" {
                    if let Some(k) = &m.key {
                        if !glossary_keys.contains(k) {
                            glossary_keys.push(k.clone());
                        }
                    }
                }
            }
        };
        let mut blocks = Vec::with_capacity(raw.len());
        for (id, ordinal, kind, json) in raw {
            let content = parse_content(&json);
            note_key(&content.marks);
            blocks.push(WorkBlock {
                id,
                section_id: sid,
                ordinal,
                kind,
                text: content.text,
                marks: content.marks,
                level: content.level,
                refs: block_refs.remove(&id).unwrap_or_default(),
            });
        }

        let mut stmt = c.prepare_cached(
            "SELECT f.id, f.block_id, f.ordinal, f.json FROM footnote f JOIN block b ON b.id = f.block_id
              WHERE b.section_id = ?1 ORDER BY b.ordinal, f.ordinal",
        )?;
        let raw_notes = stmt
            .query_map([sid], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?, r.get::<_, String>(3)?)))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        let note_ids: Vec<i64> = raw_notes.iter().map(|n| n.0).collect();
        let mut note_refs = refs_for_hosts(c, "footnote", &note_ids)?;
        let mut footnotes = Vec::with_capacity(raw_notes.len());
        for (id, block_id, ordinal, json) in raw_notes {
            let content = parse_content(&json);
            note_key(&content.marks);
            footnotes.push(WorkFootnote {
                id,
                block_id,
                ordinal,
                text: content.text,
                marks: content.marks,
                refs: note_refs.remove(&id).unwrap_or_default(),
            });
        }

        let mut glossary = Vec::new();
        let mut stmt = c.prepare_cached("SELECT name, description_json FROM glossary WHERE work_id = ?1 AND key = ?2")?;
        for key in glossary_keys {
            if let Some((name, json)) =
                stmt.query_row(params![work_id, key], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))).optional()?
            {
                let content = parse_content(&json);
                glossary.push(GlossaryEntry { key, name, text: content.text, marks: content.marks });
            }
        }
        Ok(WorkSection { work_id, section, prev_id, next_id, blocks, footnotes, glossary })
    })?;
    if !out.footnotes.is_empty() || !out.glossary.is_empty() {
        guard::check_read_seen(ReadKind::Apparatus, &[apparatus_read_key(work_id, sid)])?;
    }
    Ok(out)
}

#[tauri::command]
pub async fn get_work_section(
    state: State<'_, AppState>,
    work_id: i64,
    section_id: Option<i64>,
    block_id: Option<i64>,
) -> Result<WorkSection> {
    let store = state.store()?;
    blocking(move || work_section_in(&store, work_id, section_id, block_id)).await
}

/// Location of a Bible reference in the work (ids only, no text).
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RefLocation {
    pub section_id: i64,
    pub block_id: i64,
}

/// Scripture index entry: one reference with all its locations in document order.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WorkRefEntry {
    pub canon_from: i64,
    pub canon_to: i64,
    pub locations: Vec<RefLocation>,
}

/// Scripture index of a work: which Bible passages it discusses, in canonical order.
pub fn work_ref_index_in(store: &ContentStore, work_id: i64) -> Result<Vec<WorkRefEntry>> {
    store.with(Db::Library, |c| {
        find_work(c, work_id)?;
        let mut stmt = c.prepare_cached(
            "SELECT r.canon_from, r.canon_to, s.id, b.id
               FROM ref r
               LEFT JOIN footnote f ON r.host_kind = 'footnote' AND f.id = r.host_id
               JOIN block b ON b.id = CASE r.host_kind WHEN 'footnote' THEN f.block_id ELSE r.host_id END
               JOIN section s ON s.id = b.section_id
              WHERE r.work_id = ?1 AND r.confidence >= ?2
              ORDER BY s.ordinal, b.ordinal, r.char_start",
        )?;
        let mut grouped: BTreeMap<(i64, i64), Vec<RefLocation>> = BTreeMap::new();
        let rows = stmt.query_map(params![work_id, REF_MIN_CONFIDENCE], |r| {
            Ok(((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?), RefLocation { section_id: r.get(2)?, block_id: r.get(3)? }))
        })?;
        for row in rows {
            let (key, loc) = row?;
            grouped.entry(key).or_default().push(loc);
        }
        Ok(grouped
            .into_iter()
            .map(|((canon_from, canon_to), locations)| WorkRefEntry { canon_from, canon_to, locations })
            .collect())
    })
}

#[tauri::command]
pub async fn get_work_ref_index(state: State<'_, AppState>, work_id: i64) -> Result<Vec<WorkRefEntry>> {
    let store = state.store()?;
    blocking(move || work_ref_index_in(&store, work_id)).await
}

#[cfg(all(test, has_material))]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn store() -> Option<ContentStore> {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../content");
        dir.join("library.szdb").exists().then(|| ContentStore::open(&dir).expect("open package"))
    }

    #[test]
    fn catalog_lists_all_works_in_eight_languages() {
        let Some(store) = store() else { return };
        let works = list_works_in(&store).unwrap();
        assert!(works.len() > 200, "{}", works.len());
        let langs: HashSet<&str> = works.iter().map(|w| w.lang.as_str()).collect();
        assert_eq!(langs.len(), 8, "{langs:?}");
    }

    #[test]
    fn section_call_returns_exactly_one_section() {
        let Some(store) = store() else { return };
        let works = list_works_in(&store).unwrap();
        let work = works.iter().find(|w| w.slug == "1-johannes-kommentar" && w.lang == "de").unwrap();
        let toc = work_toc_in(&store, work.id).unwrap();
        assert!(toc.sections.len() > 50);
        let mut seen = 0;
        let mut next = Some(toc.sections[0].id);
        while let Some(id) = next {
            let sec = work_section_in(&store, work.id, Some(id), None).unwrap();
            assert_eq!(sec.section.id, id);
            assert!(sec.blocks.iter().all(|b| b.section_id == id), "only blocks of this section");
            let ids: HashSet<i64> = sec.blocks.iter().map(|b| b.id).collect();
            assert!(sec.footnotes.iter().all(|f| ids.contains(&f.block_id)), "only footnotes of this section");
            assert_eq!(sec.blocks.first().map(|b| b.kind.as_str()), Some("h"));
            seen += 1;
            next = if seen < 12 { sec.next_id } else { None };
        }
        assert_eq!(seen, 12);
    }

    #[test]
    fn block_id_opens_its_section_and_refs_are_linked() {
        let Some(store) = store() else { return };
        let block: (i64, i64, i64) = store
            .with(Db::Library, |c| {
                Ok(c.query_row(
                    "SELECT r.work_id, b.section_id, b.id FROM ref r JOIN block b ON b.id = r.host_id
                      WHERE r.host_kind = 'block' AND r.canon_from = 43001001 ORDER BY r.id LIMIT 1",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )?)
            })
            .unwrap();
        let sec = work_section_in(&store, block.0, None, Some(block.2)).unwrap();
        assert_eq!(sec.section.id, block.1);
        let b = sec.blocks.iter().find(|b| b.id == block.2).unwrap();
        assert!(b.refs.iter().any(|r| r.canon_from == 43001001));
        // A block of another work does not open that work's section.
        let other = work_section_in(&store, block.0 + 1, None, Some(block.2)).unwrap();
        assert_ne!(other.section.id, block.1);
    }

    #[test]
    fn glossary_and_footnotes_come_with_their_section() {
        let Some(store) = store() else { return };
        let (work_id, section_id): (i64, i64) = store
            .with(Db::Library, |c| {
                Ok(c.query_row(
                    "SELECT s.work_id, s.id FROM block b JOIN section s ON s.id = b.section_id
                      WHERE b.json LIKE '%\"kind\":\"glossar\"%' AND EXISTS (SELECT 1 FROM footnote f WHERE f.block_id = b.id)
                      LIMIT 1",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?)
            })
            .unwrap();
        let sec = work_section_in(&store, work_id, Some(section_id), None).unwrap();
        assert!(!sec.footnotes.is_empty());
        assert!(!sec.glossary.is_empty());
        assert!(sec.glossary.iter().all(|g| !g.text.is_empty()));
    }

    #[test]
    fn ref_index_lists_john_in_the_john_commentary() {
        let Some(store) = store() else { return };
        let works = list_works_in(&store).unwrap();
        let work = works.iter().find(|w| w.slug == "1-johannes-kommentar" && w.lang == "de").unwrap();
        let index = work_ref_index_in(&store, work.id).unwrap();
        assert!(index.len() > 100);
        assert!(index.iter().any(|e| e.canon_from / 1_000_000 == 62 && e.locations.len() > 1));
        assert!(index.windows(2).all(|w| (w[0].canon_from, w[0].canon_to) < (w[1].canon_from, w[1].canon_to)));
    }
}

#[cfg(test)]
mod throttle_tests {
    use super::*;
    use rusqlite::Connection;

    fn library() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE section (id INTEGER PRIMARY KEY, work_id INTEGER, parent_id INTEGER, ordinal INTEGER, level INTEGER, title TEXT);
             CREATE TABLE block (id INTEGER PRIMARY KEY, section_id INTEGER, ordinal INTEGER, type TEXT, json TEXT);
             CREATE TABLE footnote (id INTEGER PRIMARY KEY, block_id INTEGER, ordinal INTEGER, json TEXT);
             CREATE TABLE glossary (work_id INTEGER, key TEXT, name TEXT, description_json TEXT);
             CREATE TABLE ref (host_kind TEXT, host_id INTEGER, char_start INTEGER, char_end INTEGER, canon_from INTEGER, canon_to INTEGER, confidence REAL);
             INSERT INTO section VALUES (1, 7, NULL, 1, 1, 'Eins'), (2, 7, NULL, 2, 1, 'Zwei');
             INSERT INTO block VALUES (10, 1, 1, 'p', '{\"text\":\"Erster Abschnitt.\"}'), (20, 2, 1, 'p', '{\"text\":\"Zweiter Abschnitt.\"}');
             INSERT INTO footnote VALUES (100, 10, 1, '{\"text\":\"Eine Anmerkung.\"}');",
        )
        .unwrap();
        c
    }

    /// Scrolling back to a section (the reader drops far-away sections and loads them again) or
    /// opening it again costs nothing within the hour: 45 loads of one section, more than the
    /// minute limit, charge one unit and never pause reading.
    #[test]
    fn a_section_shown_again_is_not_charged_again() {
        let store = ContentStore::from_connections(std::path::Path::new("."), vec![(Db::Library, vec![library()])], false);
        for _ in 0..45 {
            let sec = work_section_in(&store, 7, Some(1), None).expect("no read pause for a section shown before");
            assert_eq!(sec.blocks[0].text, "Erster Abschnitt.");
            assert_eq!(sec.footnotes.len(), 1);
        }
        assert_eq!(guard::read_units_recorded(ReadKind::WorkSection), 1);
        assert_eq!(guard::read_units_recorded(ReadKind::Apparatus), 1);
        let sec = work_section_in(&store, 7, Some(2), None).unwrap();
        assert_eq!((sec.prev_id, sec.next_id), (Some(1), None));
        assert_eq!(guard::read_units_recorded(ReadKind::WorkSection), 2, "a new section is charged");
        assert_eq!(guard::read_units_recorded(ReadKind::Apparatus), 1, "no apparatus, no charge");
    }

    /// A refused read (blocked guard, debug environment) returns the guard's error and leaves the
    /// one-connection pool free for the next request.
    #[test]
    fn a_refused_read_leaves_the_pool_free() {
        let store = ContentStore::from_connections(std::path::Path::new("."), vec![(Db::Library, vec![library()])], false);
        guard::block_for_test(vec!["test".into()]);
        assert!(work_section_in(&store, 7, Some(1), None).unwrap_err().to_string().starts_with("[guard-blocked]"));
        guard::block_for_test(Vec::new());
        let n: i64 = store.with(Db::Library, |c| Ok(c.query_row("SELECT count(*) FROM section", [], |r| r.get(0))?)).unwrap();
        assert_eq!(n, 2);
    }
}
