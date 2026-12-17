//! Citation fingerprint of an author (FEATURES B11): which Bible books, chapters and passages the
//! author's works cite most, the split between the testaments, the references per decade, and two
//! authors compared (shared and distinct passages). Built from the library's reference index
//! (`ref`, confidence ≥ `REF_MIN_CONFIDENCE`).
//!
//! A work counts once: of its language editions (same slug) the one with the most references is
//! counted, so translations do not multiply the counts.
//!
//! Content protection: the commands return counts, canon IDs and work titles only — never work
//! text or Bible text — and every list is bounded (`MAX_*`). Author names are matched against
//! the catalogue; nothing from the frontend reaches SQL except bound numbers.

use std::collections::{BTreeMap, HashMap, HashSet};

use rusqlite::{params, Connection};
use serde::Serialize;
use tauri::State;

use crate::commands::blocking;
use crate::commands::entity::BookCount;
use crate::commands::library::{list_works_in, WorkInfo, REF_MIN_CONFIDENCE};
use crate::content::{ContentError, ContentStore, Db, Result};
use crate::AppState;

/// Most-cited passages listed (fingerprint, and each list of a comparison).
pub const MAX_PASSAGES: usize = 50;
/// Most-cited chapters listed.
pub const MAX_CHAPTERS: usize = 20;
/// Decades listed (the library spans about three centuries).
pub const MAX_DECADES: usize = 40;
/// Work titles listed for one passage.
pub const MAX_PASSAGE_WORKS: usize = 50;
/// Longest accepted author name (characters).
const MAX_NAME: usize = 200;

/// A Bible passage as the works cite it (`canon_from..=canon_to`), with its counts.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PassageCount {
    pub canon_from: i64,
    pub canon_to: i64,
    /// References to the passage.
    pub refs: i64,
    /// Works citing it.
    pub works: i64,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ChapterCount {
    pub book: i64,
    pub chapter: i64,
    pub refs: i64,
    pub works: i64,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DecadeCount {
    /// First year of the decade (1570 = 1570–1579), from the original year of the works.
    pub decade: i64,
    pub refs: i64,
    pub works: i64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AuthorFingerprint {
    pub name: String,
    /// Works (one edition each) with at least one reference.
    pub works: usize,
    pub total_refs: i64,
    pub ot_refs: i64,
    pub nt_refs: i64,
    /// References per Bible book, canonical order (only cited books, at most 66).
    pub books: Vec<BookCount>,
    /// Most-cited chapters (at most `MAX_CHAPTERS`).
    pub chapters: Vec<ChapterCount>,
    /// Most-cited passages (at most `MAX_PASSAGES`).
    pub passages: Vec<PassageCount>,
    /// Distinct passages cited in all.
    pub distinct_passages: usize,
    /// References per decade of the works' original years, oldest first (at most `MAX_DECADES`).
    pub decades: Vec<DecadeCount>,
    /// References in works without a known year.
    pub undated_refs: i64,
}

/// One counted work of an author with its references per passage.
struct CountedWork {
    info: WorkInfo,
    /// The other language editions of the same work.
    editions: Vec<WorkInfo>,
    passages: BTreeMap<(i64, i64), i64>,
}

/// All counted works of an author.
struct AuthorRefs {
    name: String,
    works: Vec<CountedWork>,
}

impl AuthorRefs {
    /// Passage → (references, works).
    fn passages(&self) -> BTreeMap<(i64, i64), (i64, i64)> {
        let mut out: BTreeMap<(i64, i64), (i64, i64)> = BTreeMap::new();
        for w in &self.works {
            for (&key, &n) in &w.passages {
                let e = out.entry(key).or_default();
                e.0 += n;
                e.1 += 1;
            }
        }
        out
    }

    fn books(&self) -> Vec<BookCount> {
        let mut per: BTreeMap<i64, i64> = BTreeMap::new();
        for w in &self.works {
            for (&(from, _), &n) in &w.passages {
                *per.entry(from / 1_000_000).or_default() += n;
            }
        }
        per.into_iter().map(|(book, n)| BookCount { book, n }).collect()
    }
}

fn check_name(name: &str) -> Result<()> {
    if name.trim().is_empty() || name.chars().count() > MAX_NAME {
        return Err(ContentError::Other("unknown author".into()));
    }
    Ok(())
}

fn check_passage(canon_from: i64, canon_to: i64) -> Result<()> {
    let book = canon_from / 1_000_000;
    if !(1..=66).contains(&book) || canon_to < canon_from || canon_to / 1_000_000 > 66 {
        return Err(ContentError::Other(format!("unknown passage {canon_from}–{canon_to}")));
    }
    Ok(())
}

/// References per passage of one work (library index, books 1–66 only).
fn work_passages(c: &Connection, work_id: i64) -> Result<BTreeMap<(i64, i64), i64>> {
    let mut stmt = c.prepare_cached(
        "SELECT canon_from, canon_to, count(*) FROM ref WHERE work_id = ?1 AND confidence >= ?2 GROUP BY 1, 2",
    )?;
    let rows = stmt.query_map(params![work_id, REF_MIN_CONFIDENCE], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?)))?;
    let mut out = BTreeMap::new();
    for row in rows {
        let (from, to, n) = row?;
        if (1..=66).contains(&(from / 1_000_000)) && to >= from {
            out.insert((from, to.max(from)), n);
        }
    }
    Ok(out)
}

/// The author's works, one edition per work (the one with the most references; ties: lowest id).
/// `Err` for a name that is not an author of the catalogue.
fn author_refs(store: &ContentStore, name: &str) -> Result<AuthorRefs> {
    check_name(name)?;
    let works: Vec<WorkInfo> = list_works_in(store)?.into_iter().filter(|w| w.author.as_deref() == Some(name)).collect();
    if works.is_empty() {
        return Err(ContentError::Other(format!("unknown author {name}")));
    }
    let mut by_slug: BTreeMap<String, Vec<WorkInfo>> = BTreeMap::new();
    for w in works {
        by_slug.entry(w.slug.clone()).or_default().push(w);
    }
    let counted = store.with(Db::Library, |c| {
        let mut out = Vec::new();
        for (_, mut editions) in by_slug {
            editions.sort_by_key(|w| w.id);
            let mut best: Option<(usize, BTreeMap<(i64, i64), i64>, i64)> = None;
            for (i, w) in editions.iter().enumerate() {
                let p = work_passages(c, w.id)?;
                let total: i64 = p.values().sum();
                if total > 0 && best.as_ref().map_or(true, |b| total > b.2) {
                    best = Some((i, p, total));
                }
            }
            if let Some((i, passages, _)) = best {
                let info = editions.remove(i);
                out.push(CountedWork { info, editions, passages });
            }
        }
        Ok(out)
    })?;
    Ok(AuthorRefs { name: name.to_string(), works: counted })
}

/// Sort passages by references, then works, then canonical order; keep `max`.
fn top_passages(all: &BTreeMap<(i64, i64), (i64, i64)>, max: usize) -> Vec<PassageCount> {
    let mut v: Vec<PassageCount> =
        all.iter().map(|(&(canon_from, canon_to), &(refs, works))| PassageCount { canon_from, canon_to, refs, works }).collect();
    v.sort_by(|a, b| b.refs.cmp(&a.refs).then(b.works.cmp(&a.works)).then((a.canon_from, a.canon_to).cmp(&(b.canon_from, b.canon_to))));
    v.truncate(max);
    v
}

fn fingerprint_of(a: &AuthorRefs) -> AuthorFingerprint {
    let books = a.books();
    let total_refs: i64 = books.iter().map(|b| b.n).sum();
    let ot_refs: i64 = books.iter().filter(|b| b.book <= 39).map(|b| b.n).sum();
    let passages = a.passages();

    let mut chapters: BTreeMap<i64, (i64, HashSet<usize>)> = BTreeMap::new();
    let mut decades: BTreeMap<i64, (i64, i64)> = BTreeMap::new();
    let mut undated_refs = 0;
    for (i, w) in a.works.iter().enumerate() {
        let mut work_total = 0;
        for (&(from, _), &n) in &w.passages {
            let e = chapters.entry(from / 1000).or_default();
            e.0 += n;
            e.1.insert(i);
            work_total += n;
        }
        match w.info.year_orig {
            Some(y) => {
                let d = decades.entry(y.div_euclid(10) * 10).or_default();
                d.0 += work_total;
                d.1 += 1;
            }
            None => undated_refs += work_total,
        }
    }
    let mut chapters: Vec<ChapterCount> = chapters
        .into_iter()
        .map(|(key, (refs, works))| ChapterCount { book: key / 1000, chapter: key % 1000, refs, works: works.len() as i64 })
        .collect();
    chapters.sort_by(|a, b| b.refs.cmp(&a.refs).then(b.works.cmp(&a.works)).then((a.book, a.chapter).cmp(&(b.book, b.chapter))));
    chapters.truncate(MAX_CHAPTERS);
    let mut decades: Vec<DecadeCount> = decades.into_iter().map(|(decade, (refs, works))| DecadeCount { decade, refs, works }).collect();
    if decades.len() > MAX_DECADES {
        // Keep the busiest decades, still oldest first.
        let mut by_refs = decades.clone();
        by_refs.sort_by(|a, b| b.refs.cmp(&a.refs).then(a.decade.cmp(&b.decade)));
        let keep: HashSet<i64> = by_refs.iter().take(MAX_DECADES).map(|d| d.decade).collect();
        decades.retain(|d| keep.contains(&d.decade));
    }

    AuthorFingerprint {
        name: a.name.clone(),
        works: a.works.len(),
        total_refs,
        ot_refs,
        nt_refs: total_refs - ot_refs,
        books,
        chapters,
        distinct_passages: passages.len(),
        passages: top_passages(&passages, MAX_PASSAGES),
        decades,
        undated_refs,
    }
}

pub fn author_fingerprint_in(store: &ContentStore, name: &str) -> Result<AuthorFingerprint> {
    Ok(fingerprint_of(&author_refs(store, name)?))
}

#[tauri::command]
pub async fn author_fingerprint(state: State<'_, AppState>, name: String) -> Result<AuthorFingerprint> {
    let store = state.store()?;
    blocking(move || author_fingerprint_in(&store, &name)).await
}

// ---------------------------------------------------------------------------------------------
// Two authors compared

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CompareSide {
    pub name: String,
    pub works: usize,
    pub total_refs: i64,
    pub distinct_passages: usize,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SharedPassage {
    pub canon_from: i64,
    pub canon_to: i64,
    pub a_refs: i64,
    pub a_works: i64,
    pub b_refs: i64,
    pub b_works: i64,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BookPair {
    pub book: i64,
    pub a: i64,
    pub b: i64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AuthorCompare {
    pub a: CompareSide,
    pub b: CompareSide,
    /// Passages both cite / only one of them cites (all passages, not only the listed ones).
    pub shared_count: usize,
    pub only_a_count: usize,
    pub only_b_count: usize,
    /// Cosine similarity of the two book distributions, 0 (nothing in common) to 1 (same shares).
    pub book_similarity: f64,
    /// References per book of both authors (books either cites, at most 66).
    pub books: Vec<BookPair>,
    /// Passages both cite, most cited by the less-citing side first (at most `MAX_PASSAGES`).
    pub shared: Vec<SharedPassage>,
    /// Most-cited passages only one side cites (at most `MAX_PASSAGES` each).
    pub only_a: Vec<PassageCount>,
    pub only_b: Vec<PassageCount>,
}

fn side(a: &AuthorRefs, passages: usize) -> CompareSide {
    CompareSide {
        name: a.name.clone(),
        works: a.works.len(),
        total_refs: a.works.iter().flat_map(|w| w.passages.values()).sum(),
        distinct_passages: passages,
    }
}

fn compare_of(a: &AuthorRefs, b: &AuthorRefs) -> AuthorCompare {
    let pa = a.passages();
    let pb = b.passages();
    let mut shared: Vec<SharedPassage> = pa
        .iter()
        .filter_map(|(k, &(ar, aw))| {
            pb.get(k).map(|&(br, bw)| SharedPassage { canon_from: k.0, canon_to: k.1, a_refs: ar, a_works: aw, b_refs: br, b_works: bw })
        })
        .collect();
    let shared_count = shared.len();
    shared.sort_by(|x, y| {
        y.a_refs
            .min(y.b_refs)
            .cmp(&x.a_refs.min(x.b_refs))
            .then((y.a_refs + y.b_refs).cmp(&(x.a_refs + x.b_refs)))
            .then((x.canon_from, x.canon_to).cmp(&(y.canon_from, y.canon_to)))
    });
    shared.truncate(MAX_PASSAGES);
    let only = |p: &BTreeMap<(i64, i64), (i64, i64)>, other: &BTreeMap<(i64, i64), (i64, i64)>| -> BTreeMap<(i64, i64), (i64, i64)> {
        p.iter().filter(|(k, _)| !other.contains_key(k)).map(|(&k, &v)| (k, v)).collect()
    };
    let (oa, ob) = (only(&pa, &pb), only(&pb, &pa));

    let ba: HashMap<i64, i64> = a.books().into_iter().map(|c| (c.book, c.n)).collect();
    let bb: HashMap<i64, i64> = b.books().into_iter().map(|c| (c.book, c.n)).collect();
    let books: Vec<BookPair> = (1..=66)
        .filter_map(|book| {
            let (x, y) = (ba.get(&book).copied().unwrap_or(0), bb.get(&book).copied().unwrap_or(0));
            (x > 0 || y > 0).then_some(BookPair { book, a: x, b: y })
        })
        .collect();
    let dot: f64 = books.iter().map(|p| p.a as f64 * p.b as f64).sum();
    let na: f64 = books.iter().map(|p| (p.a as f64).powi(2)).sum::<f64>().sqrt();
    let nb: f64 = books.iter().map(|p| (p.b as f64).powi(2)).sum::<f64>().sqrt();
    let book_similarity = if na > 0.0 && nb > 0.0 { (dot / (na * nb) * 1000.0).round() / 1000.0 } else { 0.0 };

    AuthorCompare {
        a: side(a, pa.len()),
        b: side(b, pb.len()),
        shared_count,
        only_a_count: oa.len(),
        only_b_count: ob.len(),
        book_similarity,
        books,
        shared,
        only_a: top_passages(&oa, MAX_PASSAGES),
        only_b: top_passages(&ob, MAX_PASSAGES),
    }
}

pub fn author_compare_in(store: &ContentStore, a: &str, b: &str) -> Result<AuthorCompare> {
    if a == b {
        return Err(ContentError::Other("choose two different authors".into()));
    }
    let ra = author_refs(store, a)?;
    let rb = author_refs(store, b)?;
    Ok(compare_of(&ra, &rb))
}

#[tauri::command]
pub async fn author_compare(state: State<'_, AppState>, a: String, b: String) -> Result<AuthorCompare> {
    let store = state.store()?;
    blocking(move || author_compare_in(&store, &a, &b)).await
}

// ---------------------------------------------------------------------------------------------
// Works of an author citing one passage (titles only)

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CitingWork {
    pub work_id: i64,
    pub title: String,
    pub lang: String,
    pub year: Option<i64>,
    pub refs: i64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PassageWorks {
    /// Works citing the passage (all of them, even past the listed ones).
    pub total: usize,
    /// Most-citing works first (at most `MAX_PASSAGE_WORKS`).
    pub works: Vec<CitingWork>,
}

/// The author's works citing exactly `canon_from..=canon_to` (as listed in the fingerprint). Titles
/// come from the edition in `lang` when the work has one, else from the counted edition.
pub fn author_passage_works_in(store: &ContentStore, name: &str, canon_from: i64, canon_to: i64, lang: &str) -> Result<PassageWorks> {
    check_passage(canon_from, canon_to)?;
    let a = author_refs(store, name)?;
    let mut works: Vec<CitingWork> = a
        .works
        .iter()
        .filter_map(|w| {
            let refs = *w.passages.get(&(canon_from, canon_to))?;
            let shown = std::iter::once(&w.info).chain(w.editions.iter()).find(|e| e.lang == lang).unwrap_or(&w.info);
            Some(CitingWork { work_id: shown.id, title: shown.title.clone(), lang: shown.lang.clone(), year: w.info.year_orig, refs })
        })
        .collect();
    works.sort_by(|x, y| y.refs.cmp(&x.refs).then(x.year.cmp(&y.year)).then(x.title.cmp(&y.title)));
    let total = works.len();
    works.truncate(MAX_PASSAGE_WORKS);
    Ok(PassageWorks { total, works })
}

#[tauri::command]
pub async fn author_passage_works(state: State<'_, AppState>, name: String, canon_from: i64, canon_to: i64, lang: String) -> Result<PassageWorks> {
    let store = state.store()?;
    blocking(move || author_passage_works_in(&store, &name, canon_from, canon_to, &lang)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::guard::{self, ReadKind};

    /// Two authors. Anna: work "a1" in DE (5 refs) and EN (3 refs, a translation — not counted),
    /// work "a2" (1590, PL). Ben: one work (1610) and one without references. Low-confidence and
    /// out-of-canon references are ignored.
    fn library() -> rusqlite::Connection {
        let c = rusqlite::Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE work (id INTEGER PRIMARY KEY, slug TEXT, lang TEXT, title TEXT, author TEXT, year_orig INTEGER, edition TEXT, status TEXT);
             CREATE TABLE ref (id INTEGER PRIMARY KEY, work_id INTEGER, host_kind TEXT, host_id INTEGER, char_start INTEGER, char_end INTEGER,
                               canon_from INTEGER, canon_to INTEGER, confidence REAL);
             INSERT INTO work VALUES
               (1, 'a1', 'de', 'Erstes Werk', 'Anna', 1585, NULL, 'ok'),
               (2, 'a1', 'en', 'First work', 'Anna', 1585, NULL, 'ok'),
               (3, 'a2', 'pl', 'Drugie dzieło', 'Anna', 1590, NULL, 'ok'),
               (4, 'b1', 'de', 'Bens Werk', 'Ben', 1610, NULL, 'ok'),
               (5, 'b2', 'de', 'Leeres Werk', 'Ben', NULL, NULL, 'ok');
             INSERT INTO ref (work_id, host_kind, host_id, canon_from, canon_to, confidence) VALUES
               (1, 'block', 1, 43001001, 43001001, 1.0), (1, 'block', 1, 43001001, 43001001, 1.0), (1, 'block', 1, 43001001, 43001001, 0.95),
               (1, 'block', 1, 1001026, 1001026, 1.0), (1, 'block', 1, 43001001, 43001003, 1.0),
               (1, 'block', 1, 43001014, 43001014, 0.5), (1, 'block', 1, 70001001, 70001001, 1.0),
               (2, 'block', 1, 43001001, 43001001, 1.0), (2, 'block', 1, 43001001, 43001001, 1.0), (2, 'block', 1, 45009005, 45009005, 1.0),
               (3, 'block', 1, 43001001, 43001001, 1.0), (3, 'block', 1, 50002006, 50002006, 1.0),
               (4, 'block', 1, 43001001, 43001001, 1.0), (4, 'block', 1, 50002006, 50002006, 1.0), (4, 'block', 1, 50002006, 50002006, 1.0),
               (4, 'block', 1, 19110001, 19110001, 1.0);",
        )
        .unwrap();
        c
    }

    fn store() -> ContentStore {
        ContentStore::from_connections(std::path::Path::new("."), vec![(Db::Library, vec![library()])], false)
    }

    #[test]
    fn fingerprint_counts_each_work_once() {
        let f = author_fingerprint_in(&store(), "Anna").unwrap();
        assert_eq!(f.works, 2, "the EN translation of a1 is not counted");
        assert_eq!(f.total_refs, 7); // a1/de: 5 (low confidence and book 70 dropped), a2: 2
        assert_eq!((f.ot_refs, f.nt_refs), (1, 6));
        assert_eq!(f.books, vec![BookCount { book: 1, n: 1 }, BookCount { book: 43, n: 5 }, BookCount { book: 50, n: 1 }]);
        assert_eq!(f.passages[0], PassageCount { canon_from: 43001001, canon_to: 43001001, refs: 4, works: 2 });
        assert_eq!(f.distinct_passages, 4);
        assert!(f.passages.iter().any(|p| p.canon_from == 43001001 && p.canon_to == 43001003), "ranges stay ranges");
        assert_eq!(f.chapters[0], ChapterCount { book: 43, chapter: 1, refs: 5, works: 2 });
        assert_eq!(f.decades, vec![DecadeCount { decade: 1580, refs: 5, works: 1 }, DecadeCount { decade: 1590, refs: 2, works: 1 }]);
        assert_eq!(f.undated_refs, 0);
    }

    #[test]
    fn unknown_or_odd_authors_are_refused() {
        let s = store();
        assert!(author_fingerprint_in(&s, "Nobody").is_err());
        assert!(author_fingerprint_in(&s, "").is_err());
        assert!(author_fingerprint_in(&s, "' OR 1=1 --").is_err());
        assert!(author_fingerprint_in(&s, &"A".repeat(MAX_NAME + 1)).is_err());
        assert!(author_compare_in(&s, "Anna", "Nobody").is_err());
        assert!(author_compare_in(&s, "Anna", "Anna").is_err());
        assert!(author_passage_works_in(&s, "Nobody", 43001001, 43001001, "de").is_err());
        assert!(author_passage_works_in(&s, "Anna", 67001001, 67001001, "de").is_err());
        assert!(author_passage_works_in(&s, "Anna", 43001003, 43001001, "de").is_err());
    }

    #[test]
    fn compare_lists_shared_and_distinct_passages() {
        let c = author_compare_in(&store(), "Anna", "Ben").unwrap();
        assert_eq!((c.a.name.as_str(), c.b.name.as_str()), ("Anna", "Ben"));
        assert_eq!(c.b.works, 1, "a work without references does not count");
        assert_eq!((c.shared_count, c.only_a_count, c.only_b_count), (2, 2, 1));
        // Phil 2:6: Anna 1, Ben 2; John 1:1: Anna 4, Ben 1 — both have min 1, John 1:1 has more in all.
        assert_eq!(c.shared[0], SharedPassage { canon_from: 43001001, canon_to: 43001001, a_refs: 4, a_works: 2, b_refs: 1, b_works: 1 });
        assert_eq!(c.shared[1].canon_from, 50002006);
        assert_eq!(c.only_b, vec![PassageCount { canon_from: 19110001, canon_to: 19110001, refs: 1, works: 1 }]);
        assert!(c.only_a.iter().all(|p| (p.canon_from, p.canon_to) != (43001001, 43001001)), "a shared passage is not listed as distinct");
        assert!(c.only_a.iter().any(|p| (p.canon_from, p.canon_to) == (43001001, 43001003)), "a range is not the same passage as its first verse");
        assert!(c.books.iter().any(|p| p.book == 19 && p.a == 0 && p.b == 1));
        assert!(c.book_similarity > 0.0 && c.book_similarity < 1.0, "{}", c.book_similarity);
        let same = compare_of(&author_refs(&store(), "Anna").unwrap(), &author_refs(&store(), "Anna").unwrap());
        assert_eq!(same.book_similarity, 1.0);
        assert_eq!(same.only_a_count + same.only_b_count, 0);
    }

    #[test]
    fn passage_works_lists_titles_in_the_ui_language() {
        let s = store();
        let de = author_passage_works_in(&s, "Anna", 43001001, 43001001, "de").unwrap();
        assert_eq!(de.total, 2);
        assert_eq!(de.works[0], CitingWork { work_id: 1, title: "Erstes Werk".into(), lang: "de".into(), year: Some(1585), refs: 3 });
        assert_eq!(de.works[1].title, "Drugie dzieło", "no German edition: the counted one");
        let en = author_passage_works_in(&s, "Anna", 43001001, 43001001, "en").unwrap();
        assert_eq!((en.works[0].work_id, en.works[0].title.as_str(), en.works[0].refs), (2, "First work", 3));
        let none = author_passage_works_in(&s, "Anna", 19110001, 19110001, "de").unwrap();
        assert_eq!((none.total, none.works.len()), (0, 0));
    }

    /// Many works and passages: every list stays within its bound, the totals still count all.
    #[test]
    fn lists_are_bounded() {
        let c = rusqlite::Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE work (id INTEGER PRIMARY KEY, slug TEXT, lang TEXT, title TEXT, author TEXT, year_orig INTEGER, edition TEXT, status TEXT);
             CREATE TABLE ref (id INTEGER PRIMARY KEY, work_id INTEGER, host_kind TEXT, host_id INTEGER, char_start INTEGER, char_end INTEGER,
                               canon_from INTEGER, canon_to INTEGER, confidence REAL);",
        )
        .unwrap();
        c.execute_batch("BEGIN").unwrap();
        for w in 1..=100i64 {
            let author = if w % 5 == 0 { "Odd" } else { "Even" };
            c.execute("INSERT INTO work VALUES (?1, ?2, 'de', ?3, ?4, ?5, NULL, 'ok')", params![w, format!("w{w}"), format!("Werk {w}"), author, 1000 + w * 10])
                .unwrap();
            for book in 1..=66i64 {
                for ch in 1..=3i64 {
                    let id = book * 1_000_000 + ch * 1000 + (w % 7) + 1;
                    c.execute("INSERT INTO ref (work_id, canon_from, canon_to, confidence) VALUES (?1, ?2, ?2, 1.0)", params![w, id]).unwrap();
                    c.execute("INSERT INTO ref (work_id, canon_from, canon_to, confidence) VALUES (?1, ?2, ?2, 1.0)", params![w, book * 1_000_000 + 1001])
                        .unwrap();
                }
            }
        }
        c.execute_batch("COMMIT").unwrap();
        let s = ContentStore::from_connections(std::path::Path::new("."), vec![(Db::Library, vec![c])], false);
        let f = author_fingerprint_in(&s, "Even").unwrap();
        assert_eq!(f.books.len(), 66);
        assert_eq!(f.passages.len(), MAX_PASSAGES);
        assert!(f.distinct_passages > MAX_PASSAGES);
        assert_eq!(f.chapters.len(), MAX_CHAPTERS);
        assert_eq!(f.decades.len(), MAX_DECADES);
        assert!(f.decades.windows(2).all(|d| d[0].decade < d[1].decade));
        assert!(f.passages.windows(2).all(|p| p[0].refs >= p[1].refs));
        let cmp = author_compare_in(&s, "Even", "Odd").unwrap();
        assert!(cmp.shared.len() <= MAX_PASSAGES && cmp.only_a.len() <= MAX_PASSAGES && cmp.only_b.len() <= MAX_PASSAGES);
        assert!(cmp.shared_count > MAX_PASSAGES);
        assert!(cmp.books.len() <= 66);
        let works = author_passage_works_in(&s, "Even", 1001001, 1001001, "de").unwrap();
        assert_eq!(works.total, 80, "all citing works are counted");
        assert_eq!(works.works.len(), MAX_PASSAGE_WORKS);
    }

    /// The JSON carries counts, canon IDs, names, titles and language codes only — no text field —
    /// and building it charges neither the read throttle nor the export pot.
    #[test]
    fn json_has_no_text_and_the_guard_pots_stay_unchanged() {
        let kinds = [ReadKind::WorkSection, ReadKind::Apparatus, ReadKind::Excerpt, ReadKind::Dossier];
        let before: Vec<u32> = kinds.iter().map(|&k| guard::read_units_recorded(k)).collect();
        let export_before = guard::export_units_recorded();
        let s = store();
        let values = [
            serde_json::to_value(author_fingerprint_in(&s, "Anna").unwrap()).unwrap(),
            serde_json::to_value(author_compare_in(&s, "Anna", "Ben").unwrap()).unwrap(),
            serde_json::to_value(author_passage_works_in(&s, "Anna", 43001001, 43001001, "de").unwrap()).unwrap(),
        ];
        fn keys(v: &serde_json::Value, out: &mut Vec<String>) {
            match v {
                serde_json::Value::Object(m) => {
                    for (k, x) in m {
                        if x.is_string() {
                            out.push(k.clone());
                        }
                        keys(x, out);
                    }
                }
                serde_json::Value::Array(a) => a.iter().for_each(|x| keys(x, out)),
                _ => {}
            }
        }
        let mut string_keys = Vec::new();
        values.iter().for_each(|v| keys(v, &mut string_keys));
        string_keys.sort();
        string_keys.dedup();
        assert_eq!(string_keys, vec!["lang", "name", "title"], "only names, titles and language codes are strings");
        let after: Vec<u32> = kinds.iter().map(|&k| guard::read_units_recorded(k)).collect();
        assert_eq!(before, after);
        assert_eq!(export_before, guard::export_units_recorded());
    }
}

/// Against the real content package (skipped without it).
#[cfg(all(test, has_material))]
mod content_tests {
    use super::*;
    use std::path::PathBuf;

    fn store() -> Option<ContentStore> {
        let dir = std::env::var("SOZZINI_CONTENT_DIR").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../content"));
        dir.join("library.szdb").exists().then(|| ContentStore::open(&dir).expect("open package"))
    }

    #[test]
    fn sozzini_fingerprint_and_comparison() {
        let Some(store) = store() else { return };
        let f = author_fingerprint_in(&store, "Fausto Sozzini").unwrap();
        assert!(f.works > 10 && f.total_refs > 1000, "{} works, {} refs", f.works, f.total_refs);
        assert_eq!(f.total_refs, f.ot_refs + f.nt_refs);
        assert!(f.nt_refs > f.ot_refs, "Sozzini argues mostly from the New Testament");
        assert!(f.books.len() <= 66 && f.passages.len() == MAX_PASSAGES && f.chapters.len() <= MAX_CHAPTERS);
        // John 1 is among the chapters Sozzini cites most.
        assert!(f.chapters.iter().any(|c| c.book == 43 && c.chapter == 1), "{:?}", f.chapters);
        assert!(f.passages.windows(2).all(|p| p[0].refs >= p[1].refs));
        let json = serde_json::to_string(&f).unwrap();
        assert!(!json.contains("\"text\""));

        // A second author of the library.
        let works = list_works_in(&store).unwrap();
        let other = works
            .iter()
            .filter_map(|w| w.author.as_deref())
            .find(|a| *a != "Fausto Sozzini" && author_fingerprint_in(&store, a).map(|f| f.total_refs > 200).unwrap_or(false))
            .expect("another author with references")
            .to_string();
        let c = author_compare_in(&store, "Fausto Sozzini", &other).unwrap();
        assert!(c.shared_count > 0 && c.shared.len() <= MAX_PASSAGES);
        assert!(c.book_similarity > 0.0 && c.book_similarity <= 1.0);
        let top = &f.passages[0];
        let pw = author_passage_works_in(&store, "Fausto Sozzini", top.canon_from, top.canon_to, "en").unwrap();
        assert_eq!(pw.total as i64, top.works);
        assert!(pw.works.iter().all(|w| !w.title.is_empty()) && pw.works.len() <= MAX_PASSAGE_WORKS);
        assert!(author_fingerprint_in(&store, "Nobody").is_err());
    }
}
