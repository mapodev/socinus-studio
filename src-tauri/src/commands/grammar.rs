//! Grammar search (V040-ACCORDANCE #1): free combinations of lemma/Strong number and morphology
//! over the tagged Greek NT (TAGNT, NA or TR basis) and Hebrew/Aramaic OT (TAHOT), chained by
//! word distance, scoped by canon ranges (`engine.rs`, `index.rs`).
//!
//! The words are STEPBible data (CC BY 4.0) from the open package, not protected content; every
//! command is still bounded: one page of at most [`MAX_PAGE`] verses, the hit counts per book and
//! the value lists of the builder.

pub mod chapter;
pub mod engine;
pub mod index;
pub mod paradigm;

use std::collections::BTreeMap;
use std::time::Instant;

use serde::Serialize;
use tauri::State;

use crate::commands::search::{BookCount, Seg};
use crate::content::{ContentError, ContentStore, Result};
use crate::AppState;
use engine::GrammarQuery;

pub const MAX_PAGE: i64 = 100;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GrammarHit {
    pub canon_id: i64,
    pub book: i64,
    pub chapter: i64,
    pub verse: i64,
    /// The verse in the searched text basis, matched words marked.
    pub segs: Vec<Seg>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GrammarPage {
    /// Matching verses (inside the ranges and the book filter).
    pub total: i64,
    /// Matches (distinct first-slot words that start one), same area as `total`.
    pub matches: i64,
    /// Matching verses per book inside the ranges, without the book filter.
    pub by_book: Vec<BookCount>,
    pub hits: Vec<GrammarHit>,
    pub more: bool,
    pub ms: u64,
}

fn query_err(e: engine::QueryError) -> ContentError {
    ContentError::Other(format!("[grammar:{}]", e.0))
}

pub(crate) fn segs_of(ix: &index::Index, verse: usize, marks: &[u32], basis: u8) -> Vec<Seg> {
    let (_, start, end) = ix.verses[verse];
    let mut out: Vec<Seg> = Vec::new();
    for i in start..end {
        let w = &ix.words[i as usize];
        if w.flags & basis == 0 {
            continue;
        }
        let h = marks.contains(&(i - start));
        if !out.is_empty() {
            match out.last_mut() {
                Some(s) if !s.h => s.t.push(' '),
                _ => out.push(Seg { t: " ".into(), h: false }),
            }
        }
        let t = ix.surface(w);
        match out.last_mut() {
            Some(s) if !h && !s.h => s.t.push_str(t),
            _ => out.push(Seg { t: t.to_string(), h }),
        }
    }
    out
}

/// Runs a query: one page of verses, totals and the distribution by book.
pub fn search(store: &ContentStore, q: &GrammarQuery, book: Option<i64>, offset: i64, limit: i64) -> Result<GrammarPage> {
    let t0 = Instant::now();
    let testament = if q.testament == "OT" { "OT" } else { "NT" };
    let ix = index::get(store, testament)?;
    let compiled = engine::compile(&ix, q).map_err(query_err)?;
    let all = engine::run(&ix, &compiled, None);
    let mut by_book: Vec<BookCount> = Vec::new();
    for m in &all {
        let b = i64::from(ix.verses[m.verse].0 / 1_000_000);
        match by_book.last_mut() {
            Some(x) if x.book == b => x.count += 1,
            _ => by_book.push(BookCount { book: b, count: 1 }),
        }
    }
    let book = book.filter(|b| (1..=66).contains(b));
    let shown: Vec<&engine::VerseMatch> = all.iter().filter(|m| book.is_none_or(|b| i64::from(ix.verses[m.verse].0 / 1_000_000) == b)).collect();
    let (offset, limit) = (offset.max(0) as usize, limit.clamp(1, MAX_PAGE) as usize);
    let hits = shown
        .iter()
        .skip(offset)
        .take(limit)
        .map(|m| {
            let canon = i64::from(ix.verses[m.verse].0);
            GrammarHit {
                canon_id: canon,
                book: canon / 1_000_000,
                chapter: canon / 1000 % 1000,
                verse: canon % 1000,
                segs: segs_of(&ix, m.verse, &m.marks, compiled.basis_flag()),
            }
        })
        .collect();
    Ok(GrammarPage {
        total: shown.len() as i64,
        matches: shown.iter().map(|m| i64::from(m.starts)).sum(),
        by_book,
        hits,
        more: shown.len() > offset + limit,
        ms: t0.elapsed().as_millis() as u64,
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GrammarFacets {
    /// Part of speech (`*` = all) → dimension → values with word counts, most frequent first.
    pub by_pos: BTreeMap<String, BTreeMap<String, Vec<(String, u32)>>>,
    pub words: u32,
}

pub fn facets(store: &ContentStore, testament: &str) -> Result<GrammarFacets> {
    let ix = index::get(store, if testament == "OT" { "OT" } else { "NT" })?;
    Ok(GrammarFacets { by_pos: engine::facets(&ix), words: ix.words.len() as u32 })
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| ContentError::Other(e.to_string()))?
}

#[tauri::command]
pub async fn grammar_search(
    state: State<'_, AppState>,
    query: GrammarQuery,
    book: Option<i64>,
    offset: Option<i64>,
    limit: Option<i64>,
) -> Result<GrammarPage> {
    let store = state.store()?;
    blocking(move || search(&store, &query, book, offset.unwrap_or(0), limit.unwrap_or(50))).await
}

#[tauri::command]
pub async fn grammar_facets(state: State<'_, AppState>, testament: String) -> Result<GrammarFacets> {
    let store = state.store()?;
    blocking(move || facets(&store, &testament)).await
}

/// Hits of a grammar query in one chapter, for the reader's grammar filters (`chapter.rs`).
#[tauri::command]
pub async fn grammar_chapter_hits(state: State<'_, AppState>, query: GrammarQuery, book: i64, chapter: i64) -> Result<chapter::ChapterHits> {
    chapter::check_place(&query.testament, book, chapter).map_err(query_err)?;
    let store = state.store()?;
    blocking(move || chapter::chapter_hits(&store, &query, book, chapter)).await
}

/// Every attested form of one lemma, grouped by parsing (`paradigm.rs`, V040-ACCORDANCE #10).
#[tauri::command]
pub async fn grammar_paradigm(state: State<'_, AppState>, testament: String, strong: u32, basis: Option<String>) -> Result<paradigm::Paradigm> {
    let store = state.store()?;
    blocking(move || {
        let t = if testament == "OT" { "OT" } else { "NT" };
        let ix = index::get(&store, t)?;
        Ok(paradigm::paradigm(&ix, strong, paradigm::basis_flag(t, basis.as_deref().unwrap_or("all"))))
    })
    .await
}

#[cfg(all(test, has_material))]
mod real {
    use super::engine::{Basis, GrammarQuery, Link, LinkKind, Slot};
    use super::*;
    use std::path::PathBuf;

    fn store() -> Option<ContentStore> {
        let dir = std::env::var("SOZZINI_CONTENT_DIR").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../content"));
        if !dir.join("bible.szdb").exists() {
            eprintln!("no content package, skipped");
            return None;
        }
        Some(ContentStore::open(&dir).expect("open package"))
    }

    fn slot(strongs: &[u32], morph: &[(&str, &str)]) -> Slot {
        let mut m: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for (k, v) in morph {
            m.entry(k.to_string()).or_default().push(v.to_string());
        }
        Slot { strongs: strongs.to_vec(), lemma: None, morph: m }
    }

    /// Best of three warm runs, in ms.
    fn best(s: &ContentStore, q: &GrammarQuery) -> (GrammarPage, u64) {
        let mut out = search(s, q, None, 0, 50).unwrap();
        let mut ms = u64::MAX;
        for _ in 0..3 {
            let t = Instant::now();
            out = search(s, q, None, 0, 50).unwrap();
            ms = ms.min(t.elapsed().as_millis() as u64);
        }
        (out, ms)
    }

    #[test]
    fn real_counts_and_timing() {
        let Some(s) = store() else { return };
        let t = Instant::now();
        let _ = index::get(&s, "NT").unwrap();
        eprintln!("grammar index NT load: {} ms", t.elapsed().as_millis());
        let t = Instant::now();
        let _ = index::get(&s, "OT").unwrap();
        eprintln!("grammar index OT load: {} ms", t.elapsed().as_millis());

        let nt = |slots: Vec<Slot>, links: Vec<Link>| GrammarQuery { testament: "NT".into(), basis: Basis::Na, slots, links, ranges: vec![] };
        // θεός in the dative (θεῷ): about 150 times in the NT.
        // Each query within 300 ms (× the timing scale: a busy runner).
        let limit = 300.0 * crate::budget::timing_scale();
        let (p, ms) = best(&s, &nt(vec![slot(&[2316], &[("case", "dative")])], vec![]));
        eprintln!("G2316 dative: {} verses, {} matches, {ms} ms", p.total, p.matches);
        assert!((120..=200).contains(&p.matches), "{}", p.matches);
        assert!(p.hits[0].segs.iter().any(|g| g.h));
        assert_eq!(p.by_book.iter().map(|b| b.count).sum::<i64>(), p.total);
        assert!((ms as f64) < limit, "{ms} ms");
        // Article + noun agreeing, directly followed (very frequent): still fast.
        let (p, ms) = best(&s, &nt(vec![slot(&[], &[("pos", "article")]), slot(&[], &[("pos", "noun")])], vec![Link { kind: LinkKind::Followed, distance: 0, agree: true }]));
        eprintln!("article + noun (agree): {} verses, {ms} ms", p.total);
        assert!(p.total > 4000 && (ms as f64) < limit, "{} {ms}", p.total);
        // Aorist participle within 3 words of ἐγώ εἰμι-like chains: three slots.
        let (p, ms) = best(
            &s,
            &nt(
                vec![slot(&[1473], &[("case", "nominative")]), slot(&[1510], &[("person", "1")]), slot(&[], &[("pos", "article")])],
                vec![Link { kind: LinkKind::Followed, distance: 0, agree: false }, Link { kind: LinkKind::Followed, distance: 2, agree: false }],
            ),
        );
        eprintln!("ἐγώ εἰμι + article: {} verses, {ms} ms", p.total);
        assert!(p.total > 10 && (ms as f64) < limit);
        // OT: qal perfect 3ms of ברא (H1254) and a wayyiqtol of any verb.
        let ot = GrammarQuery { testament: "OT".into(), basis: Basis::All, slots: vec![slot(&[1254], &[("stem", "qal")])], links: vec![], ranges: vec![] };
        let (p, ms) = best(&s, &ot);
        eprintln!("H1254 qal: {} verses, {ms} ms", p.total);
        assert!(p.total > 20 && p.hits.iter().any(|h| h.canon_id == 1_001_001));
        let ot = GrammarQuery { testament: "OT".into(), basis: Basis::All, slots: vec![slot(&[], &[("form", "wayyiqtol")])], links: vec![], ranges: vec![] };
        let (p, ms) = best(&s, &ot);
        eprintln!("OT wayyiqtol: {} verses, {ms} ms", p.total);
        assert!(p.total > 5000 && (ms as f64) < limit, "{} {ms}", p.total);
        // Ranges: Gospels only.
        let mut q = nt(vec![slot(&[2316], &[])], vec![]);
        q.ranges = vec![[40_000_000, 43_999_999]];
        let p = search(&s, &q, None, 0, 10).unwrap();
        assert!(p.by_book.iter().all(|b| (40..=43).contains(&b.book)));
        let p2 = search(&s, &q, Some(43), 0, 10).unwrap();
        assert!(p2.total < p.total && p2.hits.iter().all(|h| h.book == 43));
        // Paradigm of λόγος (G3056, ~330 times): nominative/genitive/... singular and plural.
        let ix = index::get(&s, "NT").unwrap();
        let p = paradigm::paradigm(&ix, 3056, paradigm::basis_flag("NT", "tr"));
        eprintln!("G3056 paradigm: {} occurrences, {} parsings, {} forms", p.total, p.cells.len(), p.form_count);
        assert!((300..=360).contains(&p.total) && p.cells.len() >= 8, "{} {}", p.total, p.cells.len());
        let f = facets(&s, "OT").unwrap();
        assert!(f.by_pos["verb"]["stem"].iter().any(|(v, _)| v == "hiphil"));
    }
}
