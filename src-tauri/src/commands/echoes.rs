//! Echoes in the library (FEATURES B21b): for the paragraph a user is reading in a work, or a
//! passage selected in a note, the paragraphs of *other* works that say something similar — "who
//! said this before, who said it after?".
//!
//! Similarity reuses the semantic index of the cited answers (`semantic.rs`): the stored Model2Vec
//! vector of the paragraph (or the embedded selection) is ranked against the paragraph vectors of
//! the candidate works with the same two-stage cosine; paragraphs citing the same Bible verses get a
//! small bonus. The reasons shown with a hit ("why") are the shared Bible references and shared key
//! words, both cheap to compute.
//!
//! Content protection: an echo carries the same short excerpt a cited answer does (at most
//! [`ECHO_CHARS`] UTF-16 units, cut around the best sentence), at most [`ECHO_PER_WORK`] echoes per
//! work and one per section, at most [`ECHO_MAX_PAGE`] per call and [`ECHO_MAX_SHOWN`] per source in
//! total (the cursor limit of a cited answer). Every excerpt is charged to the read throttle
//! (`guard::check_read`, kind `Excerpt`) before it is cut; unknown works, paragraphs and scopes are
//! refused before anything is read. The text of the source paragraph is never returned.

use std::collections::{HashMap, HashSet};
use std::time::Instant;

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use tauri::State;

use crate::commands::blocking;
use crate::commands::guide::Excerpt;
use crate::commands::library::REF_MIN_CONFIDENCE;
use crate::commands::semantic::{
    best_excerpt, index, query_stems, scope_works, vocab_fold, work_lang, AnswerScope, SemanticIndex, ANSWER_CHARS, ANSWER_MAX_CURSOR, ANSWER_MIN_CHARS,
    ANSWER_PER_WORK, STOPWORDS,
};
use crate::content::{ContentError, ContentStore, Db, Result};
use crate::guard::{block_text, check_read, ReadKind};
use crate::AppState;

/// Echoes per call when the caller does not say.
pub const ECHO_PAGE: usize = 10;
/// Most echoes per call.
pub const ECHO_MAX_PAGE: usize = 20;
/// Excerpt length of an echo in UTF-16 units (that of a cited answer).
pub const ECHO_CHARS: usize = ANSWER_CHARS;
/// Most echoes of one source over all pages (the cursor limit of a cited answer).
pub const ECHO_MAX_SHOWN: usize = ANSWER_MAX_CURSOR;
/// Most echoes from one work per source (as a cited answer over several works).
pub const ECHO_PER_WORK: usize = ANSWER_PER_WORK;
/// Longest selection of a note that may be looked up (characters).
pub const SELECTION_MAX_CHARS: usize = 2000;
/// Closest paragraphs ranked before the walk.
const ECHO_POOL: usize = 800;
/// Most shared references and key words shown per echo.
const WHY_MAX: usize = 5;
/// Ranking bonus per shared Bible reference, and its cap.
const REF_BONUS: f32 = 0.02;
const REF_BONUS_MAX: f32 = 0.06;
/// A cited range counts verse by verse up to this many verses.
const REF_SPAN: i64 = 4;
/// Shortest key word (characters).
const TERM_MIN_CHARS: usize = 5;

fn refuse(msg: impl Into<String>) -> ContentError {
    ContentError::Other(msg.into())
}

/// The paragraph an echo list is about (no text).
#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct EchoSource {
    pub work_id: i64,
    pub work_title: String,
    pub author: Option<String>,
    pub year: Option<i64>,
    pub section_id: i64,
    pub block_id: i64,
}

/// A Bible reference two paragraphs share (`canon_to == canon_from` for one verse).
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SharedRef {
    pub canon_from: i64,
    pub canon_to: i64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Echo {
    pub work_id: i64,
    pub work_title: String,
    pub author: Option<String>,
    /// Year of the original (`work.year_orig`).
    pub year: Option<i64>,
    pub lang: String,
    pub section_id: i64,
    pub section_title: Option<String>,
    pub block_id: i64,
    pub excerpt: Excerpt,
    /// Cosine similarity to the source (0 … 1, with the shared-reference bonus).
    pub score: f32,
    /// Why: Bible references both paragraphs cite and key words both use.
    pub shared_refs: Vec<SharedRef>,
    pub shared_terms: Vec<String>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct EchoResult {
    /// The source paragraph (`None` for a selection).
    pub source: Option<EchoSource>,
    /// Language of the works searched without a scope.
    pub lang: String,
    /// Works of the scope (`None` for the whole library).
    pub scope_works: Option<u32>,
    /// The source has no known word pieces: nothing was searched.
    pub no_meaning: bool,
    pub echoes: Vec<Echo>,
    /// Cursor for "more", `None` when the list (or the budget) is exhausted.
    pub next: Option<u32>,
    pub ms: u64,
}

// ---------------------------------------------------------------------------------------------
// Source and candidates

struct SourceBlock {
    info: EchoSource,
    slug: String,
    lang: String,
    text: String,
}

/// The source paragraph, checked: it exists and belongs to `work_id`.
fn source_block(c: &Connection, work_id: i64, block_id: i64) -> Result<SourceBlock> {
    let row = c
        .query_row(
            "SELECT b.json, s.id, w.id, w.slug, w.lang, w.title, w.author, w.year_orig
               FROM block b JOIN section s ON s.id = b.section_id JOIN work w ON w.id = s.work_id
              WHERE b.id = ?1",
            [block_id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, Option<String>>(6)?,
                    r.get::<_, Option<i64>>(7)?,
                ))
            },
        )
        .optional()?;
    match row {
        Some((json, section_id, wid, slug, lang, title, author, year)) if wid == work_id => Ok(SourceBlock {
            info: EchoSource { work_id, work_title: title, author, year, section_id, block_id },
            slug,
            lang,
            text: block_text(&json),
        }),
        _ => Err(refuse(format!("unknown paragraph {block_id} in work {work_id}"))),
    }
}

/// Works an echo list leaves out: every language of the source work (same slug) and, unless asked
/// otherwise, every work of its author.
#[derive(Default)]
struct Exclude {
    slug: Option<String>,
    author: Option<String>,
}

/// Candidate works: those of the scope (any language), or without a scope those in `lang`; minus
/// the excluded ones. Also the number of works of the scope (`None` for the whole library).
fn candidate_works(c: &Connection, scope: &AnswerScope, lang: &str, exclude: &Exclude) -> Result<(Vec<i64>, Option<u32>)> {
    let scoped = scope_works(c, scope)?;
    let count = scoped.as_ref().map(|w| w.len() as u32);
    let mut stmt = c.prepare_cached("SELECT id, slug, lang, author FROM work ORDER BY id")?;
    let all = stmt
        .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, Option<String>>(3)?)))?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let allowed: Option<HashSet<i64>> = scoped.map(|w| w.into_iter().collect());
    let works = all
        .into_iter()
        .filter(|(id, slug, wlang, author)| {
            let in_scope = match &allowed {
                Some(set) => set.contains(id),
                None => wlang == lang,
            };
            let same_work = exclude.slug.as_deref() == Some(slug.as_str());
            let same_author = exclude.author.is_some() && exclude.author == *author;
            in_scope && !same_work && !same_author
        })
        .map(|w| w.0)
        .collect();
    Ok((works, count))
}

/// Documents (semantic index) of the paragraphs of the given works, ascending.
fn candidate_docs(c: &Connection, idx: &SemanticIndex, works: &[i64]) -> Result<Vec<usize>> {
    if works.is_empty() {
        return Ok(Vec::new());
    }
    let list = works.iter().map(i64::to_string).collect::<Vec<_>>().join(",");
    let mut stmt = c.prepare(&format!("SELECT b.id FROM block b JOIN section s ON s.id = b.section_id WHERE s.work_id IN ({list})"))?;
    let mut docs = Vec::new();
    for id in stmt.query_map([], |r| r.get::<_, i64>(0))? {
        if let Some(d) = idx.block_doc(id?) {
            docs.push(d);
        }
    }
    docs.sort_unstable();
    Ok(docs)
}

// ---------------------------------------------------------------------------------------------
// Why: shared references and key words

/// Bible references of paragraphs (confident ones only): block id → (canon_from, canon_to).
fn block_refs(c: &Connection, ids: &[i64]) -> Result<HashMap<i64, Vec<(i64, i64)>>> {
    let mut out: HashMap<i64, Vec<(i64, i64)>> = HashMap::new();
    let mut stmt = c.prepare_cached("SELECT canon_from, canon_to FROM ref WHERE host_kind = 'block' AND host_id = ?1 AND confidence >= ?2")?;
    for id in ids {
        for row in stmt.query_map(params![id, REF_MIN_CONFIDENCE], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))? {
            out.entry(*id).or_default().push(row?);
        }
    }
    Ok(out)
}

/// Keys a reference stands for: its verses for short ranges, the first verse for longer ones, the
/// chapter itself for a whole-chapter reference.
fn ref_keys((from, to): (i64, i64)) -> Vec<i64> {
    if from % 1000 != 0 && to >= from && to / 1000 == from / 1000 && to - from <= REF_SPAN {
        (from..=to).collect()
    } else {
        vec![from]
    }
}

/// References of `hit` that share a verse (or a whole chapter) with the source's keys.
fn shared_refs(source: &HashSet<i64>, hit: &[(i64, i64)]) -> Vec<SharedRef> {
    let mut out: Vec<SharedRef> = Vec::new();
    for &(from, to) in hit {
        let r = SharedRef { canon_from: from, canon_to: to.max(from) };
        if ref_keys((from, to)).iter().any(|k| source.contains(k)) && !out.contains(&r) {
            out.push(r);
        }
    }
    out.sort_by_key(|r| (r.canon_from, r.canon_to));
    out.truncate(WHY_MAX);
    out
}

fn stem(folded: &str) -> String {
    let n = folded.chars().count();
    if n >= 6 { folded.chars().take(n - 1).collect() } else { folded.to_string() }
}

/// Content words of a text (at least [`TERM_MIN_CHARS`] characters, no stopwords) as (stem,
/// lowercase word), first occurrence of each stem.
fn key_terms(text: &str) -> Vec<(String, String)> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for w in text.split(|c: char| !c.is_alphanumeric()) {
        if w.chars().count() < TERM_MIN_CHARS || w.chars().all(|c| c.is_numeric()) {
            continue;
        }
        let lower = w.to_lowercase();
        if STOPWORDS.contains(&lower.as_str()) {
            continue;
        }
        let s = stem(&vocab_fold(w));
        if seen.insert(s.clone()) {
            out.push((s, lower));
        }
    }
    out
}

/// Key words of the source that the hit uses too, longest first. Inflections match: one stem
/// starts with the other (Glaubens / Glauben, Versöhnung / Versöhnungen).
fn shared_terms(source: &[(String, String)], hit_text: &str) -> Vec<String> {
    let hit: Vec<String> = key_terms(hit_text).into_iter().map(|t| t.0).collect();
    let matches = |s: &str| hit.iter().any(|h| h.starts_with(s) || s.starts_with(h.as_str()));
    let mut out: Vec<String> = source.iter().filter(|(s, _)| matches(s)).map(|(_, w)| w.clone()).collect();
    out.sort_by(|a, b| b.chars().count().cmp(&a.chars().count()).then(a.cmp(b)));
    out.truncate(WHY_MAX);
    out
}

// ---------------------------------------------------------------------------------------------
// Ranking and paging

struct HitRow {
    block_id: i64,
    work_id: i64,
    work_title: String,
    author: Option<String>,
    year: Option<i64>,
    lang: String,
    section_id: i64,
    section_title: Option<String>,
    text: String,
}

/// Rows of candidate paragraphs (internal; only excerpts leave this module).
fn hit_rows(c: &Connection, ids: &[i64]) -> Result<HashMap<i64, HitRow>> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let list = ids.iter().map(i64::to_string).collect::<Vec<_>>().join(",");
    let mut stmt = c.prepare(&format!(
        "SELECT b.id, w.id, w.title, w.author, w.year_orig, w.lang, s.id, s.title, b.json
           FROM block b JOIN section s ON s.id = b.section_id JOIN work w ON w.id = s.work_id
          WHERE b.id IN ({list})"
    ))?;
    let rows = stmt.query_map([], |r| {
        Ok(HitRow {
            block_id: r.get(0)?,
            work_id: r.get(1)?,
            work_title: r.get(2)?,
            author: r.get(3)?,
            year: r.get(4)?,
            lang: r.get(5)?,
            section_id: r.get(6)?,
            section_title: r.get(7)?,
            text: block_text(&r.get::<_, String>(8)?),
        })
    })?;
    let mut out = HashMap::new();
    for row in rows {
        let h = row?;
        out.insert(h.block_id, h);
    }
    Ok(out)
}

/// A ranked candidate: what the walk needs to pick it.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Cand {
    block_id: i64,
    work_id: i64,
    section_id: i64,
    score: f32,
}

/// Page `cursor..cursor + limit` of the walk over the ranked candidates (one echo per section, at
/// most [`ECHO_PER_WORK`] per work, at most [`ECHO_MAX_SHOWN`] in all) and the cursor of the next
/// page. `limit` is clamped to `1..=ECHO_MAX_PAGE`.
fn walk(ranked: &[Cand], cursor: usize, limit: usize) -> (Vec<Cand>, Option<u32>) {
    let limit = limit.clamp(1, ECHO_MAX_PAGE);
    if cursor >= ECHO_MAX_SHOWN {
        return (Vec::new(), None);
    }
    let end = (cursor + limit).min(ECHO_MAX_SHOWN);
    let mut picked: Vec<Cand> = Vec::new();
    let mut sections = HashSet::new();
    let mut per_work: HashMap<i64, usize> = HashMap::new();
    for c in ranked {
        if !sections.insert(c.section_id) {
            continue;
        }
        let n = per_work.entry(c.work_id).or_default();
        if *n >= ECHO_PER_WORK {
            continue;
        }
        *n += 1;
        picked.push(*c);
        // One beyond the page tells whether there is more.
        if picked.len() > end {
            break;
        }
    }
    let page: Vec<Cand> = picked.iter().skip(cursor).take(end - cursor).copied().collect();
    let shown = cursor + page.len();
    let next = (!page.is_empty() && shown < ECHO_MAX_SHOWN && picked.len() > shown).then_some(shown as u32);
    (page, next)
}

/// What an echo search starts from.
struct Query<'a> {
    vector: Vec<f32>,
    text: &'a str,
    lang: &'a str,
    refs: HashSet<i64>,
    exclude: Exclude,
}

/// Ranks, pages and cuts the echoes of a source. The scope is checked first (an invalid scope is
/// refused before anything is read); every excerpt of the page is charged before it is cut.
fn echoes_for(store: &ContentStore, idx: &SemanticIndex, query: Query<'_>, scope: &AnswerScope, cursor: usize, limit: usize) -> Result<(Vec<Echo>, Option<u32>, Option<u32>)> {
    let (works, scope_count, docs) = store.with(Db::Library, |c| {
        let (works, count) = candidate_works(c, scope, query.lang, &query.exclude)?;
        let docs = candidate_docs(c, idx, &works)?;
        Ok((works, count, docs))
    })?;
    if works.is_empty() || cursor >= ECHO_MAX_SHOWN {
        return Ok((Vec::new(), None, scope_count));
    }
    let pool: Vec<(i64, f32)> = idx.rank_docs(&query.vector, docs.into_iter(), ECHO_POOL).into_iter().map(|(d, s)| (idx.ref_of(d), s)).collect();
    let ids: Vec<i64> = pool.iter().map(|p| p.0).collect();
    // One read transaction: `block_refs` runs one statement per candidate (up to ECHO_POOL).
    let (rows, refs) = store.read(Db::Library, |c| Ok((hit_rows(c, &ids)?, block_refs(c, &ids)?)))?;
    let mut ranked: Vec<Cand> = pool
        .iter()
        .filter_map(|&(id, score)| {
            let h = rows.get(&id)?;
            // Short paragraphs (headings, salutations, list stubs) echo nothing.
            if h.text.chars().count() < ANSWER_MIN_CHARS {
                return None;
            }
            let shared = refs.get(&id).map_or(0, |r| shared_refs(&query.refs, r).len());
            let bonus = (shared as f32 * REF_BONUS).min(REF_BONUS_MAX);
            Some(Cand { block_id: id, work_id: h.work_id, section_id: h.section_id, score: (score + bonus).min(1.0) })
        })
        .collect();
    ranked.sort_by(|a, b| b.score.total_cmp(&a.score).then(a.block_id.cmp(&b.block_id)));
    let (page, next) = walk(&ranked, cursor, limit);
    if page.is_empty() {
        return Ok((Vec::new(), None, scope_count));
    }
    check_read(ReadKind::Excerpt, page.len() as u32)?;
    let stems = query_stems(query.text);
    let terms = key_terms(query.text);
    let echoes = page
        .iter()
        .filter_map(|c| {
            let h = rows.get(&c.block_id)?;
            Some(Echo {
                work_id: h.work_id,
                work_title: h.work_title.clone(),
                author: h.author.clone(),
                year: h.year,
                lang: h.lang.clone(),
                section_id: h.section_id,
                section_title: h.section_title.clone(),
                block_id: h.block_id,
                excerpt: best_excerpt(idx, &h.text, &stems, &query.vector, ECHO_CHARS),
                score: c.score,
                shared_refs: refs.get(&c.block_id).map(|r| shared_refs(&query.refs, r)).unwrap_or_default(),
                shared_terms: shared_terms(&terms, &h.text),
            })
        })
        .collect();
    Ok((echoes, next, scope_count))
}

// ---------------------------------------------------------------------------------------------
// Entry points

/// Echoes of a paragraph of a work: similar paragraphs of other works (never another language of
/// the same work; other works of the same author only with `same_author`).
pub fn work_echoes_in(store: &ContentStore, work_id: i64, block_id: i64, scope: &AnswerScope, same_author: bool, cursor: usize, limit: usize) -> Result<EchoResult> {
    let t0 = Instant::now();
    let src = store.with(Db::Library, |c| source_block(c, work_id, block_id))?;
    let source_refs = store.with(Db::Library, |c| block_refs(c, &[block_id]))?;
    let idx = index(store)?;
    let lang = work_lang(&src.lang).to_string();
    let mut out = EchoResult { source: Some(src.info.clone()), lang: lang.clone(), scope_works: None, no_meaning: false, echoes: Vec::new(), next: None, ms: 0 };
    let vector = match idx.block_doc(block_id) {
        Some(d) => idx.doc_vector(d),
        None => {
            let (v, carrying) = idx.embed(&src.text);
            if carrying == 0 {
                // Still validate the scope: an invalid one is an error for every source.
                out.scope_works = store.with(Db::Library, |c| scope_works(c, scope))?.map(|w| w.len() as u32);
                out.no_meaning = true;
                return Ok(out);
            }
            v
        }
    };
    let refs: HashSet<i64> = source_refs.get(&block_id).into_iter().flatten().flat_map(|&r| ref_keys(r)).collect();
    let exclude = Exclude { slug: Some(src.slug.clone()), author: if same_author { None } else { src.info.author.clone() } };
    let query = Query { vector, text: &src.text, lang: &lang, refs, exclude };
    let (echoes, next, count) = echoes_for(store, &idx, query, scope, cursor, limit)?;
    out.echoes = echoes;
    out.next = next;
    out.scope_works = count;
    out.ms = t0.elapsed().as_millis() as u64;
    Ok(out)
}

/// A note selection, checked: at most [`SELECTION_MAX_CHARS`] characters; `None` when it is blank.
fn selection(text: &str) -> Result<Option<&str>> {
    if text.chars().count() > SELECTION_MAX_CHARS {
        return Err(refuse(format!("a selection has at most {SELECTION_MAX_CHARS} characters")));
    }
    let t = text.trim();
    Ok((!t.is_empty()).then_some(t))
}

/// Echoes of a passage selected in a note: similar paragraphs of the works in `lang` (or of the
/// scope). Nothing is excluded: the text is the user's own.
pub fn text_echoes_in(store: &ContentStore, text: &str, lang: &str, scope: &AnswerScope, cursor: usize, limit: usize) -> Result<EchoResult> {
    let t0 = Instant::now();
    let text = selection(text)?;
    let lang = work_lang(lang).to_string();
    let mut out = EchoResult { source: None, lang: lang.clone(), scope_works: None, no_meaning: false, echoes: Vec::new(), next: None, ms: 0 };
    let idx = index(store)?;
    let embedded = text.map(|t| idx.embed(t)).filter(|(_, carrying)| *carrying > 0);
    let (Some(text), Some((vector, _))) = (text, embedded) else {
        out.scope_works = store.with(Db::Library, |c| scope_works(c, scope))?.map(|w| w.len() as u32);
        out.no_meaning = true;
        return Ok(out);
    };
    let query = Query { vector, text, lang: &lang, refs: HashSet::new(), exclude: Exclude::default() };
    let (echoes, next, count) = echoes_for(store, &idx, query, scope, cursor, limit)?;
    out.echoes = echoes;
    out.next = next;
    out.scope_works = count;
    out.ms = t0.elapsed().as_millis() as u64;
    Ok(out)
}

// ---------------------------------------------------------------------------------------------
// Commands

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn work_echoes(
    state: State<'_, AppState>,
    work_id: i64,
    block_id: i64,
    scope: Option<AnswerScope>,
    same_author: Option<bool>,
    cursor: Option<u32>,
    limit: Option<u32>,
) -> Result<EchoResult> {
    let store = state.store()?;
    let scope = scope.unwrap_or_default();
    let limit = limit.map_or(ECHO_PAGE, |l| l as usize);
    blocking(move || work_echoes_in(&store, work_id, block_id, &scope, same_author.unwrap_or(false), cursor.unwrap_or(0) as usize, limit)).await
}

#[tauri::command]
pub async fn text_echoes(state: State<'_, AppState>, text: String, lang: String, scope: Option<AnswerScope>, cursor: Option<u32>, limit: Option<u32>) -> Result<EchoResult> {
    let store = state.store()?;
    let scope = scope.unwrap_or_default();
    let limit = limit.map_or(ECHO_PAGE, |l| l as usize);
    blocking(move || text_echoes_in(&store, &text, &lang, &scope, cursor.unwrap_or(0) as usize, limit)).await
}

// ---------------------------------------------------------------------------------------------
// Tests

#[cfg(test)]
mod unit {
    use super::*;

    fn library() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE work (id INTEGER PRIMARY KEY, slug TEXT, lang TEXT, title TEXT, author TEXT, year_orig INTEGER);
             CREATE TABLE section (id INTEGER PRIMARY KEY, work_id INTEGER, title TEXT);
             CREATE TABLE block (id INTEGER PRIMARY KEY, section_id INTEGER, ordinal INTEGER, type TEXT, json TEXT);
             CREATE TABLE ref (host_kind TEXT, host_id INTEGER, canon_from INTEGER, canon_to INTEGER, confidence REAL);
             INSERT INTO work VALUES (1, 'racovian', 'de', 'Rakauer Katechismus', 'Fausto Sozzini', 1605);
             INSERT INTO work VALUES (2, 'racovian', 'en', 'Racovian Catechism', 'Fausto Sozzini', 1605);
             INSERT INTO work VALUES (3, 'de-christo', 'de', 'De Jesu Christo', 'Fausto Sozzini', 1594);
             INSERT INTO work VALUES (4, 'crell-deo', 'de', 'Von Gott', 'Johann Crell', 1631);
             INSERT INTO work VALUES (5, 'anon', 'de', 'Ohne Autor', NULL, NULL);
             INSERT INTO work VALUES (6, 'crell-en', 'en', 'On God', 'Johann Crell', 1631);
             INSERT INTO section VALUES (10, 1, 'Von der Person Christi');
             INSERT INTO section VALUES (40, 4, 'Kapitel 1');
             INSERT INTO block VALUES (100, 10, 1, 'p', '{\"text\":\"Christus ist ein wahrer Mensch.\"}');
             INSERT INTO block VALUES (400, 40, 1, 'p', '{\"text\":\"Gott ist einer.\"}');
             INSERT INTO ref VALUES ('block', 100, 43001001, 43001003, 1.0);
             INSERT INTO ref VALUES ('block', 100, 45005000, 45005000, 1.0);
             INSERT INTO ref VALUES ('block', 100, 50002006, 50002006, 0.5);",
        )
        .unwrap();
        c
    }

    fn exclude(slug: &str, author: Option<&str>) -> Exclude {
        Exclude { slug: Some(slug.into()), author: author.map(str::to_string) }
    }

    #[test]
    fn the_same_work_in_every_language_and_by_default_its_author_are_left_out() {
        let c = library();
        // Without a scope: works in the source language, minus the source work and its author.
        let (w, n) = candidate_works(&c, &AnswerScope::All, "de", &exclude("racovian", Some("Fausto Sozzini"))).unwrap();
        assert_eq!((w, n), (vec![4, 5], None));
        // The author's other works only when asked; never another language of the same work.
        let (w, _) = candidate_works(&c, &AnswerScope::All, "de", &exclude("racovian", None)).unwrap();
        assert_eq!(w, vec![3, 4, 5]);
        // A scope may cross languages, the exclusions still hold.
        let scope = AnswerScope::Works { work_ids: vec![1, 2, 3, 6] };
        let (w, n) = candidate_works(&c, &scope, "de", &exclude("racovian", Some("Fausto Sozzini"))).unwrap();
        assert_eq!((w, n), (vec![6], Some(4)));
        // A selection excludes nothing.
        let (w, _) = candidate_works(&c, &AnswerScope::All, "en", &Exclude::default()).unwrap();
        assert_eq!(w, vec![2, 6]);
    }

    #[test]
    fn unknown_paragraphs_works_and_scopes_are_refused() {
        let c = library();
        let s = source_block(&c, 1, 100).unwrap();
        assert_eq!((s.info.work_id, s.info.section_id, s.slug.as_str(), s.lang.as_str()), (1, 10, "racovian", "de"));
        assert!(source_block(&c, 1, 999).is_err(), "unknown paragraph");
        assert!(source_block(&c, 4, 100).is_err(), "paragraph of another work");
        assert!(source_block(&c, 999, 100).is_err(), "unknown work");
        for scope in [AnswerScope::Work { work_id: 999 }, AnswerScope::Works { work_ids: vec![] }, AnswerScope::Author { author: "Nobody".into() }, AnswerScope::Years { from: 1700, to: 1600 }] {
            assert!(candidate_works(&c, &scope, "de", &Exclude::default()).is_err(), "{scope:?}");
        }
    }

    #[test]
    fn selections_are_bounded() {
        assert_eq!(selection("  Gott ist einer.  ").unwrap(), Some("Gott ist einer."));
        assert_eq!(selection(" \n ").unwrap(), None);
        assert!(selection(&"ä".repeat(SELECTION_MAX_CHARS)).is_ok());
        assert!(selection(&"ä".repeat(SELECTION_MAX_CHARS + 1)).is_err());
    }

    fn cand(block_id: i64, work_id: i64, section_id: i64) -> Cand {
        Cand { block_id, work_id, section_id, score: 1.0 - block_id as f32 / 10_000.0 }
    }

    #[test]
    fn pages_are_bounded_per_call_per_work_per_section_and_in_total() {
        // 100 works with 3 sections each, all ranked: one per section, two per work.
        let ranked: Vec<Cand> = (0..300).map(|i| cand(i, i / 3, i)).collect();
        let (page, next) = walk(&ranked, 0, 10);
        assert_eq!(page.len(), 10);
        assert_eq!(next, Some(10));
        let mut per: HashMap<i64, usize> = HashMap::new();
        let mut all = Vec::new();
        let mut cursor = 0usize;
        loop {
            let (page, next) = walk(&ranked, cursor, 1000);
            assert!(page.len() <= ECHO_MAX_PAGE, "a page is clamped to {ECHO_MAX_PAGE}");
            all.extend(page);
            match next {
                Some(n) => cursor = n as usize,
                None => break,
            }
        }
        assert_eq!(all.len(), ECHO_MAX_SHOWN, "the total is capped");
        for c in &all {
            *per.entry(c.work_id).or_default() += 1;
        }
        assert!(per.values().all(|&n| n <= ECHO_PER_WORK), "{per:?}");
        assert_eq!(all.iter().map(|c| c.block_id).collect::<HashSet<_>>().len(), all.len(), "no echo twice");
        // One per section: two paragraphs of one section give one echo.
        let same = vec![cand(1, 1, 5), cand(2, 1, 5), cand(3, 2, 6)];
        assert_eq!(walk(&same, 0, 10).0.iter().map(|c| c.block_id).collect::<Vec<_>>(), vec![1, 3]);
        // The end: nothing past the total, no next; a zero limit still shows one.
        assert_eq!(walk(&ranked, ECHO_MAX_SHOWN, 10), (Vec::new(), None));
        assert_eq!(walk(&ranked, 0, 0).0.len(), 1);
        assert_eq!(walk(&same, 0, 10).1, None);
    }

    #[test]
    fn shared_references_and_key_words_explain_an_echo() {
        let c = library();
        let refs = block_refs(&c, &[100, 400]).unwrap();
        // Low-confidence references do not count.
        assert_eq!(refs[&100].len(), 2);
        assert!(!refs.contains_key(&400));
        let keys: HashSet<i64> = refs[&100].iter().flat_map(|&r| ref_keys(r)).collect();
        assert!(keys.contains(&43001002) && keys.contains(&45005000));
        let shared = shared_refs(&keys, &[(43001002, 43001002), (43001014, 43001014), (45005000, 45005000), (43001002, 43001002)]);
        assert_eq!(shared, vec![SharedRef { canon_from: 43001002, canon_to: 43001002 }, SharedRef { canon_from: 45005000, canon_to: 45005000 }]);
        // A long range stands for its first verse only.
        assert_eq!(ref_keys((43001001, 43001020)), vec![43001001]);

        let terms = key_terms("Die Gottheit Christi und die Versöhnung durch seinen Tod, aber nicht die Natur.");
        let words = shared_terms(&terms, "Von der Versöhnung: Christus hat durch den Tod gesühnt; die Gottheit wird bestritten.");
        assert_eq!(words, vec!["versöhnung", "gottheit", "christi"]);
        // Inflections match by stem, short and stop words never count.
        assert_eq!(shared_terms(&key_terms("Glaubens"), "der Glauben"), vec!["glaubens"]);
        assert!(shared_terms(&key_terms("aber nicht durch"), "aber nicht durch").is_empty());
        assert!(shared_terms(&key_terms("Wort Werk"), "Wort Werk").is_empty());
    }

    #[test]
    fn the_bounds_are_those_of_a_cited_answer() {
        assert_eq!(ECHO_CHARS, ANSWER_CHARS);
        assert_eq!(ECHO_MAX_SHOWN, ANSWER_MAX_CURSOR);
        assert_eq!(ECHO_PER_WORK, ANSWER_PER_WORK);
        assert!(ECHO_PAGE <= ECHO_MAX_PAGE && ECHO_MAX_PAGE <= 20);
    }
}

#[cfg(all(test, has_material))]
mod real {
    use super::*;
    use std::path::PathBuf;

    fn store() -> Option<ContentStore> {
        let dir = std::env::var("SOZZINI_CONTENT_DIR").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../content"));
        if !dir.join("semantic.szdb").exists() {
            eprintln!("no content package, skipped");
            return None;
        }
        Some(ContentStore::open(&dir).expect("open package"))
    }

    /// A long German paragraph of a work with an author (and its slug, author and text length).
    fn long_paragraph(s: &ContentStore) -> (i64, i64, String, String, usize) {
        s.with(Db::Library, |c| {
            let mut stmt = c.prepare(
                "SELECT w.id, b.id, w.slug, w.author, b.json FROM block b JOIN section s ON s.id = b.section_id JOIN work w ON w.id = s.work_id
                  WHERE w.lang = 'de' AND w.author IS NOT NULL AND b.type = 'p' AND length(b.json) > 1200 ORDER BY w.id, b.id LIMIT 1",
            )?;
            Ok(stmt.query_row([], |r| {
                let text = block_text(&r.get::<_, String>(4)?);
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, text.encode_utf16().count()))
            })?)
        })
        .unwrap()
    }

    fn slug_author(s: &ContentStore, work_id: i64) -> (String, Option<String>) {
        s.with(Db::Library, |c| Ok(c.query_row("SELECT slug, author FROM work WHERE id = ?1", [work_id], |r| Ok((r.get(0)?, r.get(1)?)))?)).unwrap()
    }

    /// Pages through the echoes of a paragraph: every page within the bounds, every excerpt charged
    /// once, no echo twice. Returns all echoes.
    fn all_pages(s: &ContentStore, work: i64, block: i64, same_author: bool, limit: usize) -> Vec<Echo> {
        let mut out: Vec<Echo> = Vec::new();
        let mut cursor = 0usize;
        loop {
            let before = crate::guard::read_units_recorded(ReadKind::Excerpt);
            let r = work_echoes_in(s, work, block, &AnswerScope::All, same_author, cursor, limit).unwrap();
            let charged = crate::guard::read_units_recorded(ReadKind::Excerpt) - before;
            assert_eq!(charged as usize, r.echoes.len(), "every excerpt shown is charged once");
            assert!(r.echoes.len() <= limit.min(ECHO_MAX_PAGE));
            for e in &r.echoes {
                assert!(out.iter().all(|o| o.block_id != e.block_id), "no echo twice");
            }
            out.extend(r.echoes);
            match r.next {
                Some(n) => cursor = n as usize,
                None => break,
            }
        }
        assert!(out.len() <= ECHO_MAX_SHOWN, "{} echoes", out.len());
        out
    }

    /// FEATURES B21b: echoes of a real paragraph are other authors' paragraphs, bounded like cited
    /// answers, with short excerpts only, every one charged.
    #[test]
    fn echoes_are_other_works_bounded_and_charged() {
        let Some(s) = store() else { return };
        let (work, block, slug, author, len) = long_paragraph(&s);
        let first = work_echoes_in(&s, work, block, &AnswerScope::All, false, 0, ECHO_MAX_PAGE).unwrap();
        eprintln!("== work {work} block {block} ({len} units): {} echoes, {} ms", first.echoes.len(), first.ms);
        assert!(!first.no_meaning);
        assert!(!first.echoes.is_empty(), "a long paragraph has echoes");
        assert_eq!(first.source.as_ref().map(|x| (x.work_id, x.block_id)), Some((work, block)));
        assert_eq!(first.lang, "de");
        for e in &first.echoes {
            let units = e.excerpt.text.encode_utf16().count();
            eprintln!("  [{:.3}] work {} ({:?}): {} shared refs, {} shared terms", e.score, e.work_id, e.year, e.shared_refs.len(), e.shared_terms.len());
            assert!(units <= ECHO_CHARS, "{units} units");
            assert!((0.0..=1.0).contains(&e.score));
            assert!(e.shared_refs.len() <= WHY_MAX && e.shared_terms.len() <= WHY_MAX);
            let (eslug, eauthor) = slug_author(&s, e.work_id);
            assert_ne!(eslug, slug, "never the same work (in any language)");
            assert_ne!(eauthor.as_deref(), Some(author.as_str()), "other authors only");
            // The excerpt is never the whole of a long paragraph.
            let full: String = s
                .with(Db::Library, |c| Ok(c.query_row("SELECT json FROM block WHERE id = ?1", [e.block_id], |r| r.get::<_, String>(0))?))
                .map(|j| block_text(&j))
                .unwrap();
            if full.encode_utf16().count() > ECHO_CHARS {
                assert!(units < full.encode_utf16().count() && (e.excerpt.cut_start || e.excerpt.cut_end));
            }
            // The excerpt links to the paragraph it was cut from.
            let (w, sec): (i64, i64) = s
                .with(Db::Library, |c| Ok(c.query_row("SELECT s.work_id, s.id FROM block b JOIN section s ON s.id = b.section_id WHERE b.id = ?1", [e.block_id], |r| Ok((r.get(0)?, r.get(1)?)))?))
                .unwrap();
            assert_eq!((w, sec), (e.work_id, e.section_id));
        }
        let all = all_pages(&s, work, block, false, ECHO_MAX_PAGE);
        let mut per: HashMap<i64, usize> = HashMap::new();
        for e in &all {
            *per.entry(e.work_id).or_default() += 1;
        }
        assert!(per.values().all(|&n| n <= ECHO_PER_WORK), "{per:?}");
        assert_eq!(all.iter().map(|e| e.section_id).collect::<HashSet<_>>().len(), all.len(), "one echo per section");
        // Small pages walk the same list.
        let small = all_pages(&s, work, block, false, 3);
        assert_eq!(small.iter().map(|e| e.block_id).collect::<Vec<_>>(), all.iter().map(|e| e.block_id).collect::<Vec<_>>());
        // Past the total: nothing, nothing charged.
        let before = crate::guard::read_units_recorded(ReadKind::Excerpt);
        let end = work_echoes_in(&s, work, block, &AnswerScope::All, false, ECHO_MAX_SHOWN, ECHO_MAX_PAGE).unwrap();
        assert!(end.echoes.is_empty() && end.next.is_none());
        assert_eq!(crate::guard::read_units_recorded(ReadKind::Excerpt), before);

        // With the author's other works: still never the same work.
        let mine = all_pages(&s, work, block, true, ECHO_MAX_PAGE);
        assert!(mine.iter().all(|e| slug_author(&s, e.work_id).0 != slug));
    }

    #[test]
    fn unknown_ids_and_oversized_selections_are_refused_before_anything_is_charged() {
        let Some(s) = store() else { return };
        let (work, block, ..) = long_paragraph(&s);
        let before = crate::guard::read_units_recorded(ReadKind::Excerpt);
        assert!(work_echoes_in(&s, work, i64::MAX, &AnswerScope::All, false, 0, 10).is_err());
        assert!(work_echoes_in(&s, i64::MAX, block, &AnswerScope::All, false, 0, 10).is_err());
        assert!(work_echoes_in(&s, work + 1, block, &AnswerScope::All, false, 0, 10).is_err());
        assert!(work_echoes_in(&s, work, block, &AnswerScope::Work { work_id: i64::MAX }, false, 0, 10).is_err());
        assert!(text_echoes_in(&s, &"Gnade ".repeat(400), "de", &AnswerScope::All, 0, 10).is_err());
        assert!(text_echoes_in(&s, "Gnade", "de", &AnswerScope::Works { work_ids: vec![] }, 0, 10).is_err());
        assert_eq!(crate::guard::read_units_recorded(ReadKind::Excerpt), before);
        let blank = text_echoes_in(&s, "  ?! ", "de", &AnswerScope::All, 0, 10).unwrap();
        assert!(blank.no_meaning && blank.echoes.is_empty());
    }

    #[test]
    fn a_note_selection_finds_echoes_in_its_language_and_scope() {
        let Some(s) = store() else { return };
        let text = "Christus ist nicht von Natur Gott, sondern ein wahrer Mensch, den Gott von den Toten auferweckt und zum Herrn gemacht hat.";
        let before = crate::guard::read_units_recorded(ReadKind::Excerpt);
        let r = text_echoes_in(&s, text, "de", &AnswerScope::All, 0, ECHO_PAGE).unwrap();
        eprintln!("== selection: {} echoes, {} ms", r.echoes.len(), r.ms);
        assert!(r.source.is_none() && r.scope_works.is_none() && !r.no_meaning);
        assert!(!r.echoes.is_empty() && r.echoes.len() <= ECHO_PAGE);
        assert_eq!(crate::guard::read_units_recorded(ReadKind::Excerpt) - before, r.echoes.len() as u32);
        assert!(r.echoes.iter().all(|e| e.lang == "de" && e.excerpt.text.encode_utf16().count() <= ECHO_CHARS));
        let work = r.echoes[0].work_id;
        let one = text_echoes_in(&s, text, "de", &AnswerScope::Work { work_id: work }, 0, ECHO_MAX_PAGE).unwrap();
        assert_eq!(one.scope_works, Some(1));
        assert!(!one.echoes.is_empty() && one.echoes.iter().all(|e| e.work_id == work));
        assert!(one.echoes.len() <= ECHO_PER_WORK);
    }
}
