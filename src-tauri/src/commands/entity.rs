//! Entity pages (FEATURES L48, L61, B27) and the visual set (L72: books explorer L73, works ↔ Bible
//! intertext B11, OT ↔ NT cross-reference arcs L75), all computed from the content packages.
//!
//! Content protection: these commands return counts, titles, canon IDs and free Bible text only —
//! never work text. Lists are bounded (`MAX_*`).

use std::collections::{BTreeMap, HashMap};
use std::sync::OnceLock;

use rusqlite::{params, Connection};
use serde::Serialize;
use tauri::State;

use crate::commands::bible::{locate_version, version_id};
use crate::commands::guide::{is_content_word, outline_in, Outline};
use crate::commands::library::{find_work, list_works_in, work_toc_in, TocEntry, WorkInfo, REF_MIN_CONFIDENCE};
use crate::commands::wordstudy::text::{lang_of, LText, Lang, WordText};
use crate::commands::blocking;
use crate::content::{ContentError, ContentStore, Db, OpenDataCache, Result};
use crate::AppState;

/// Most-cited verses on a page.
pub const MAX_TOP_VERSES: usize = 15;
/// Works listed on a book page.
pub const MAX_TOP_WORKS: usize = 12;
/// Characteristic words on a book page.
pub const MAX_BOOK_KEYWORDS: usize = 16;
/// A characteristic word is at least this many times as frequent in the book as in its testament.
const MIN_KEY_RATIO: f64 = 2.0;
/// Top-level TOC entries on a work page.
pub const MAX_TOC: usize = 80;
/// Verse pairs listed for one OT ↔ NT book pair.
pub const MAX_PAIR_VERSES: usize = 80;
/// Preview length of verse texts (characters).
const PREVIEW_MAX: usize = 180;

/// Editions of `bible.szdb`, the optional `bibles.szdb` and the Racovian NT show verse previews.
fn check_version(store: &ContentStore, version: &str) -> Result<()> {
    let db = locate_version(version);
    if !(db == Db::Bible || (matches!(db, Db::Bibles | Db::Library) && store.has(db))) {
        return Err(ContentError::Other(format!("version {version} is not available here")));
    }
    Ok(())
}

fn check_book(book: i64) -> Result<()> {
    if !(1..=66).contains(&book) {
        return Err(ContentError::Other(format!("unknown book {book}")));
    }
    Ok(())
}

fn preview(text: &str) -> String {
    if text.chars().count() > PREVIEW_MAX {
        let cut: String = text.chars().take(PREVIEW_MAX).collect();
        format!("{}…", cut.trim_end())
    } else {
        text.to_string()
    }
}

/// Text of single verses (canon IDs) in a free version, as short previews.
fn verse_previews(c: &Connection, version: &str, ids: &[i64]) -> Result<HashMap<i64, String>> {
    let vid = version_id(c, version)?;
    let mut stmt = c.prepare_cached("SELECT text FROM verse WHERE version_id = ?1 AND canon_id = ?2 LIMIT 1")?;
    let mut out = HashMap::new();
    for &id in ids {
        if let Ok(t) = stmt.query_row(params![vid, id], |r| r.get::<_, String>(0)) {
            out.insert(id, preview(&t));
        }
    }
    Ok(out)
}

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CitedVerse {
    pub canon_id: i64,
    /// Work passages citing the verse.
    pub refs: i64,
    /// Distinct works citing it.
    pub works: i64,
    pub text: String,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BookCount {
    pub book: i64,
    pub n: i64,
}

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct WorkCount {
    pub work_id: i64,
    pub title: String,
    pub author: Option<String>,
    pub lang: String,
    pub refs: i64,
}

/// Verses most cited in `lang`: those containing `word`, or else those in `from..=to`.
fn top_cited(store: &ContentStore, lang: &str, from: i64, to: i64, word: Option<(&str, i64)>, version: &str) -> Result<Vec<CitedVerse>> {
    let rows: Vec<(i64, i64, i64)> = store.with(Db::Studio, |c| {
        let sql = if word.is_some() {
            "SELECT canon_id, count(DISTINCT ref_id), count(DISTINCT work_id) FROM ws_ref
              WHERE lang = ?1 AND canon_id IN (SELECT canon_id FROM ws_occurrence WHERE testament = ?2 AND strong = ?3)
              GROUP BY canon_id ORDER BY 2 DESC, 3 DESC, 1 LIMIT ?4"
        } else {
            "SELECT canon_id, count(DISTINCT ref_id), count(DISTINCT work_id) FROM ws_ref
              WHERE lang = ?1 AND canon_id BETWEEN ?2 AND ?3
              GROUP BY canon_id ORDER BY 2 DESC, 3 DESC, 1 LIMIT ?4"
        };
        let mut stmt = c.prepare_cached(sql)?;
        let map = |r: &rusqlite::Row<'_>| Ok((r.get(0)?, r.get(1)?, r.get(2)?));
        let rows = match word {
            Some((t, n)) => stmt.query_map(params![lang, t, n, MAX_TOP_VERSES as i64], map)?.collect::<std::result::Result<Vec<_>, _>>()?,
            None => stmt.query_map(params![lang, from, to, MAX_TOP_VERSES as i64], map)?.collect::<std::result::Result<Vec<_>, _>>()?,
        };
        Ok(rows)
    })?;
    let ids: Vec<i64> = rows.iter().map(|r| r.0).collect();
    let texts = store.with(locate_version(version), |c| verse_previews(c, version, &ids))?;
    Ok(rows
        .into_iter()
        .map(|(canon_id, refs, works)| CitedVerse { canon_id, refs, works, text: texts.get(&canon_id).cloned().unwrap_or_default() })
        .collect())
}

/// Language of the verse → work index (DE and EN are indexed; other UI languages read German).
fn work_lang(lang: &str) -> &str {
    if lang == "en" { "en" } else { "de" }
}

// ---------------------------------------------------------------------------------------------
// Word page

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WordPage {
    pub lang: String,
    /// Verses with this word most discussed by the Socinians.
    pub top_verses: Vec<CitedVerse>,
}

pub fn word_page_in(store: &ContentStore, testament: &str, number: i64, lang: &str, version: &str) -> Result<WordPage> {
    if testament != "OT" && testament != "NT" {
        return Err(ContentError::Other(format!("unknown testament {testament}")));
    }
    check_version(store, version)?;
    let lang = work_lang(lang);
    let top_verses = top_cited(store, lang, 0, 0, Some((testament, number)), version)?;
    Ok(WordPage { lang: lang.to_string(), top_verses })
}

#[tauri::command]
pub async fn entity_word(state: State<'_, AppState>, testament: String, number: i64, lang: String, version: String) -> Result<WordPage> {
    let store = state.store()?;
    blocking(move || word_page_in(&store, &testament, number, &lang, &version)).await
}

// ---------------------------------------------------------------------------------------------
// Citations per Bible book (works and authors)

/// Bible references per book for the given works (library reference index, all languages).
fn books_cited(c: &Connection, work_ids: &[i64]) -> Result<Vec<BookCount>> {
    let mut stmt = c.prepare_cached(
        "SELECT canon_from / 1000000, count(*) FROM ref WHERE work_id = ?1 AND confidence >= ?2 GROUP BY 1",
    )?;
    let mut per: BTreeMap<i64, i64> = BTreeMap::new();
    for &w in work_ids {
        for row in stmt.query_map(params![w, REF_MIN_CONFIDENCE], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))? {
            let (book, n) = row?;
            if (1..=66).contains(&book) {
                *per.entry(book).or_default() += n;
            }
        }
    }
    Ok(per.into_iter().map(|(book, n)| BookCount { book, n }).collect())
}

/// Single verses a work cites most often (library index).
fn work_top_verses(c: &Connection, work_id: i64) -> Result<Vec<(i64, i64)>> {
    let mut stmt = c.prepare_cached(
        "SELECT canon_from, count(*) FROM ref WHERE work_id = ?1 AND confidence >= ?2 AND canon_from = canon_to AND canon_from % 1000 > 0
          GROUP BY canon_from ORDER BY 2 DESC, 1 LIMIT ?3",
    )?;
    let rows = stmt.query_map(params![work_id, REF_MIN_CONFIDENCE, MAX_TOP_VERSES as i64], |r| Ok((r.get(0)?, r.get(1)?)))?;
    Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
}

// ---------------------------------------------------------------------------------------------
// Work page

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WorkPage {
    pub work: WorkInfo,
    /// Number of sections in the whole work.
    pub section_count: usize,
    /// Top-level table of contents (at most `MAX_TOC`).
    pub toc: Vec<TocEntry>,
    pub books: Vec<BookCount>,
    pub total_refs: i64,
    pub top_verses: Vec<CitedVerse>,
    /// The same work in other languages (same slug base).
    pub editions: Vec<WorkInfo>,
}

pub fn work_page_in(store: &ContentStore, work_id: i64, version: &str) -> Result<WorkPage> {
    check_version(store, version)?;
    let toc = work_toc_in(store, work_id)?;
    let min_level = toc.sections.iter().map(|s| s.level).min().unwrap_or(1);
    let section_count = toc.sections.len();
    let top: Vec<TocEntry> = toc.sections.into_iter().filter(|s| s.level == min_level).take(MAX_TOC).collect();
    let (books, verses) = store.with(Db::Library, |c| Ok((books_cited(c, &[work_id])?, work_top_verses(c, work_id)?)))?;
    let ids: Vec<i64> = verses.iter().map(|v| v.0).collect();
    let texts = store.with(locate_version(version), |c| verse_previews(c, version, &ids))?;
    let top_verses = verses
        .into_iter()
        .map(|(canon_id, refs)| CitedVerse { canon_id, refs, works: 1, text: texts.get(&canon_id).cloned().unwrap_or_default() })
        .collect();
    let total_refs = books.iter().map(|b| b.n).sum();
    let editions = list_works_in(store)?
        .into_iter()
        .filter(|w| w.id != work_id && w.slug == toc.work.slug)
        .collect();
    Ok(WorkPage { work: toc.work, section_count, toc: top, books, total_refs, top_verses, editions })
}

#[tauri::command]
pub async fn entity_work(state: State<'_, AppState>, work_id: i64, version: String) -> Result<WorkPage> {
    let store = state.store()?;
    blocking(move || work_page_in(&store, work_id, &version)).await
}

// ---------------------------------------------------------------------------------------------
// Author page

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AuthorPage {
    pub name: String,
    pub works: Vec<WorkInfo>,
    /// Earliest and latest original year of the works, if known.
    pub year_from: Option<i64>,
    pub year_to: Option<i64>,
    pub books: Vec<BookCount>,
    pub total_refs: i64,
}

pub fn author_page_in(store: &ContentStore, name: &str) -> Result<AuthorPage> {
    let works: Vec<WorkInfo> = list_works_in(store)?.into_iter().filter(|w| w.author.as_deref() == Some(name)).collect();
    if works.is_empty() {
        return Err(ContentError::Other(format!("unknown author {name}")));
    }
    let ids: Vec<i64> = works.iter().map(|w| w.id).collect();
    let books = store.with(Db::Library, |c| books_cited(c, &ids))?;
    let years: Vec<i64> = works.iter().filter_map(|w| w.year_orig).collect();
    Ok(AuthorPage {
        name: name.to_string(),
        year_from: years.iter().min().copied(),
        year_to: years.iter().max().copied(),
        total_refs: books.iter().map(|b| b.n).sum(),
        books,
        works,
    })
}

#[tauri::command]
pub async fn entity_author(state: State<'_, AppState>, name: String) -> Result<AuthorPage> {
    let store = state.store()?;
    blocking(move || author_page_in(&store, &name)).await
}

// ---------------------------------------------------------------------------------------------
// Book page

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BookKeyword {
    pub testament: String,
    pub strong: i64,
    pub lemma: Option<String>,
    pub translit: Option<String>,
    /// Lexicon gloss in the interface language (fallback flagged).
    pub gloss: Option<LText>,
    pub in_book: i64,
    pub total: i64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BookPage {
    pub book: i64,
    pub chapters: i64,
    pub verses: i64,
    /// Source-text words (NT: Textus Receptus).
    pub words: i64,
    pub outline: Outline,
    pub keywords: Vec<BookKeyword>,
    pub lang: String,
    pub top_verses: Vec<CitedVerse>,
    pub top_works: Vec<WorkCount>,
    /// Work passages citing the book in `lang`.
    pub total_refs: i64,
}

/// Characteristic content words of a book: words at least `MIN_KEY_RATIO` times as frequent in the
/// book as in the whole testament, ranked by `ln(ratio) · √n` (so neither rare nor very common words
/// dominate), with at least `min` occurrences in the book.
fn book_keywords(store: &ContentStore, book: i64, ui: Lang) -> Result<(i64, Vec<BookKeyword>)> {
    let testament = if book >= 40 { "NT" } else { "OT" };
    let (book_words, all_words, cands) = store.with(Db::Studio, |c| {
        let book_words: i64 = c.query_row("SELECT IFNULL(sum(n), 0) FROM ws_book_count WHERE book = ?1", [book], |r| r.get(0))?;
        let all_words: i64 = c.query_row("SELECT IFNULL(sum(n), 0) FROM ws_book_count WHERE testament = ?1", [testament], |r| r.get(0))?;
        let mut stmt = c.prepare_cached(
            "SELECT b.strong, b.n, (SELECT sum(t.n) FROM ws_book_count t WHERE t.testament = b.testament AND t.strong = b.strong)
               FROM ws_book_count b WHERE b.testament = ?1 AND b.book = ?2 AND b.n >= ?3",
        )?;
        let min = if book_words > 20_000 { 6 } else if book_words > 2_000 { 3 } else { 2 };
        let rows = stmt.query_map(params![testament, book, min], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?)))?;
        Ok((book_words, all_words, rows.collect::<std::result::Result<Vec<_>, _>>()?))
    })?;
    if book_words == 0 || all_words == 0 {
        return Ok((book_words, Vec::new()));
    }
    let mut scored: Vec<(f64, i64, i64, i64)> = cands
        .into_iter()
        .filter(|&(s, _, _)| s < 9000)
        .filter_map(|(s, n, total)| {
            let ratio = (n as f64 / book_words as f64) / (total.max(1) as f64 / all_words as f64);
            (ratio >= MIN_KEY_RATIO).then(|| (ratio.ln() * (n as f64).sqrt(), s, n, total))
        })
        .collect();
    scored.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    let keywords = store.with(Db::Studio, |c| {
        let mut morph = c.prepare_cached("SELECT morph FROM ws_occurrence WHERE testament = ?1 AND strong = ?2 AND canon_id BETWEEN ?3 AND ?4 LIMIT 1")?;
        let mut out = Vec::new();
        for &(_, s, n, total) in &scored {
            let m: Option<String> = morph.query_row(params![testament, s, book * 1_000_000, book * 1_000_000 + 999_999], |r| r.get(0)).ok().flatten();
            if is_content_word(testament, m.as_deref()) {
                out.push((s, n, total));
                if out.len() >= MAX_BOOK_KEYWORDS {
                    break;
                }
            }
        }
        Ok(out)
    })?;
    let words = store.with(Db::Bible, |c| {
        let mut entry = c.prepare_cached("SELECT lemma, translit FROM strong WHERE testament = ?1 AND number = ?2")?;
        let mut glosses = WordText::new(c, ui);
        let mut out = Vec::with_capacity(keywords.len());
        for (s, n, total) in keywords {
            let (lemma, translit) = entry.query_row(params![testament, s], |r| Ok((r.get(0)?, r.get(1)?))).unwrap_or((None, None));
            let gloss = glosses.strong_gloss(testament, s)?;
            out.push(BookKeyword { testament: testament.to_string(), strong: s, lemma, translit, gloss, in_book: n, total });
        }
        Ok(out)
    })?;
    Ok((book_words, words))
}

pub fn book_page_in(store: &ContentStore, book: i64, lang: &str, version: &str) -> Result<BookPage> {
    check_book(book)?;
    check_version(store, version)?;
    let ui = lang_of(lang);
    let lang = work_lang(lang);
    let (from, to) = (book * 1_000_000, book * 1_000_000 + 999_999);
    let (chapters, verses) = store.with(Db::Bible, |c| {
        let vid = version_id(c, "KJV")?;
        Ok(c.query_row(
            "SELECT count(DISTINCT local_chapter), count(*) FROM verse WHERE version_id = ?1 AND local_book = ?2 AND local_verse > 0",
            params![vid, book],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
        )?)
    })?;
    let (words, keywords) = book_keywords(store, book, ui)?;
    let outline = outline_in(store, from + 1001, from + 1001, version)?;
    let outline = Outline { current: Vec::new(), ..outline };
    let top_verses = top_cited(store, lang, from, to, None, version)?;
    let (total_refs, works): (i64, Vec<(i64, i64)>) = store.with(Db::Studio, |c| {
        let total: i64 = c.query_row("SELECT count(DISTINCT ref_id) FROM ws_ref WHERE lang = ?1 AND canon_id BETWEEN ?2 AND ?3", params![lang, from, to], |r| r.get(0))?;
        let mut stmt = c.prepare_cached(
            "SELECT work_id, count(DISTINCT ref_id) FROM ws_ref WHERE lang = ?1 AND canon_id BETWEEN ?2 AND ?3
              GROUP BY work_id ORDER BY 2 DESC, 1 LIMIT ?4",
        )?;
        let rows = stmt.query_map(params![lang, from, to, MAX_TOP_WORKS as i64], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok((total, rows.collect::<std::result::Result<Vec<_>, _>>()?))
    })?;
    let top_works = store.with(Db::Library, |c| {
        let mut out = Vec::with_capacity(works.len());
        for (work_id, refs) in works {
            let w = find_work(c, work_id)?;
            out.push(WorkCount { work_id, title: w.title, author: w.author, lang: w.lang, refs });
        }
        Ok(out)
    })?;
    Ok(BookPage { book, chapters, verses, words, outline, keywords, lang: lang.to_string(), top_verses, top_works, total_refs })
}

#[tauri::command]
pub async fn entity_book(state: State<'_, AppState>, book: i64, lang: String, version: String) -> Result<BookPage> {
    let store = state.store()?;
    blocking(move || book_page_in(&store, book, &lang, &version)).await
}

// ---------------------------------------------------------------------------------------------
// Visual set: books explorer, works ↔ Bible intertext, OT ↔ NT arcs

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct BookStat {
    pub book: i64,
    pub chapters: i64,
    pub verses: i64,
    pub words: i64,
    /// Work passages (all languages) citing the book.
    pub refs: i64,
    /// Cross references (TSK) from the book.
    pub xrefs: i64,
}

/// The packages never change while the program runs: whole-Bible aggregates are computed once.
static BOOK_STATS: OnceLock<Vec<BookStat>> = OnceLock::new();
/// Built from `xref` (open data): again once the package of a first start is attached.
static OT_NT_LINKS: OpenDataCache<Vec<BookLink>> = OpenDataCache::new();

pub fn book_stats_in(store: &ContentStore) -> Result<Vec<BookStat>> {
    if let Some(cached) = BOOK_STATS.get() {
        return Ok(cached.clone());
    }
    let mut stats: BTreeMap<i64, BookStat> =
        (1..=66).map(|b| (b, BookStat { book: b, chapters: 0, verses: 0, words: 0, refs: 0, xrefs: 0 })).collect();
    store.with(Db::Bible, |c| {
        let vid = version_id(c, "KJV")?;
        let mut stmt = c.prepare(
            "SELECT local_book, count(DISTINCT local_chapter), count(*) FROM verse WHERE version_id = ?1 AND local_verse > 0 GROUP BY local_book",
        )?;
        for row in stmt.query_map([vid], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?)))? {
            let (b, ch, v) = row?;
            if let Some(s) = stats.get_mut(&b) {
                s.chapters = ch;
                s.verses = v;
            }
        }
        let mut stmt = c.prepare("SELECT canon_id / 1000000, count(*) FROM xref GROUP BY 1")?;
        for row in stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))? {
            let (b, n) = row?;
            if let Some(s) = stats.get_mut(&b) {
                s.xrefs = n;
            }
        }
        Ok(())
    })?;
    store.with(Db::Studio, |c| {
        let mut stmt = c.prepare("SELECT book, sum(n) FROM ws_book_count GROUP BY book")?;
        for row in stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))? {
            let (b, n) = row?;
            if let Some(s) = stats.get_mut(&b) {
                s.words = n;
            }
        }
        Ok(())
    })?;
    store.with(Db::Library, |c| {
        let mut stmt = c.prepare("SELECT canon_from / 1000000, count(*) FROM ref WHERE confidence >= ?1 GROUP BY 1")?;
        for row in stmt.query_map([REF_MIN_CONFIDENCE], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))? {
            let (b, n) = row?;
            if let Some(s) = stats.get_mut(&b) {
                s.refs = n;
            }
        }
        Ok(())
    })?;
    let out: Vec<BookStat> = stats.into_values().collect();
    let _ = BOOK_STATS.set(out.clone());
    Ok(out)
}

#[tauri::command]
pub async fn explore_books(state: State<'_, AppState>) -> Result<Vec<BookStat>> {
    let store = state.store()?;
    blocking(move || book_stats_in(&store)).await
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct IntertextWork {
    pub work_id: i64,
    pub title: String,
    pub author: Option<String>,
    pub lang: String,
    pub year: Option<i64>,
    pub total: i64,
    /// References per Bible book (only books with references).
    pub books: Vec<BookCount>,
}

/// Works × Bible books matrix of reference counts for the works in `lang` ("all" = every language).
pub fn intertext_in(store: &ContentStore, lang: &str) -> Result<Vec<IntertextWork>> {
    let works: Vec<WorkInfo> = list_works_in(store)?.into_iter().filter(|w| lang == "all" || w.lang == lang).collect();
    let mut out = store.with(Db::Library, |c| {
        let mut out = Vec::with_capacity(works.len());
        for w in works {
            let books = books_cited(c, &[w.id])?;
            let total: i64 = books.iter().map(|b| b.n).sum();
            if total > 0 {
                out.push(IntertextWork { work_id: w.id, title: w.title, author: w.author, lang: w.lang, year: w.year_orig, total, books });
            }
        }
        Ok(out)
    })?;
    out.sort_by(|a, b| b.total.cmp(&a.total).then(a.work_id.cmp(&b.work_id)));
    Ok(out)
}

#[tauri::command]
pub async fn explore_intertext(state: State<'_, AppState>, lang: String) -> Result<Vec<IntertextWork>> {
    let store = state.store()?;
    blocking(move || intertext_in(&store, &lang)).await
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BookLink {
    pub ot: i64,
    pub nt: i64,
    pub n: i64,
}

/// OT ↔ NT book pairs linked by TSK cross references (both directions summed), most links first.
pub fn ot_nt_links_in(store: &ContentStore) -> Result<Vec<BookLink>> {
    OT_NT_LINKS.get_or_load(store, || ot_nt_links_uncached(store)).map(|links| links.as_ref().clone())
}

fn ot_nt_links_uncached(store: &ContentStore) -> Result<Vec<BookLink>> {
    let rows: Vec<(i64, i64, i64)> = store.with(Db::Bible, |c| {
        let mut stmt = c.prepare("SELECT canon_id / 1000000, target_from / 1000000, count(*) FROM xref GROUP BY 1, 2")?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
    })?;
    let mut pairs: BTreeMap<(i64, i64), i64> = BTreeMap::new();
    for (a, b, n) in rows {
        let key = match (a, b) {
            (1..=39, 40..=66) => (a, b),
            (40..=66, 1..=39) => (b, a),
            _ => continue,
        };
        *pairs.entry(key).or_default() += n;
    }
    let mut out: Vec<BookLink> = pairs.into_iter().map(|((ot, nt), n)| BookLink { ot, nt, n }).collect();
    out.sort_by(|a, b| b.n.cmp(&a.n).then((a.ot, a.nt).cmp(&(b.ot, b.nt))));
    Ok(out)
}

#[tauri::command]
pub async fn explore_ot_nt(state: State<'_, AppState>) -> Result<Vec<BookLink>> {
    let store = state.store()?;
    blocking(move || ot_nt_links_in(&store)).await
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct VerseLink {
    /// Verse in the NT book.
    pub nt: i64,
    /// Range in the OT book.
    pub ot_from: i64,
    pub ot_to: i64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PairVerses {
    pub total: i64,
    pub links: Vec<VerseLink>,
}

/// Verse links between one OT and one NT book (from the NT side, then from the OT side).
pub fn pair_verses_in(store: &ContentStore, ot: i64, nt: i64) -> Result<PairVerses> {
    if !(1..=39).contains(&ot) || !(40..=66).contains(&nt) {
        return Err(ContentError::Other("expected an OT and an NT book".into()));
    }
    store.with(Db::Bible, |c| {
        let (o_from, o_to, n_from, n_to) = (ot * 1_000_000, ot * 1_000_000 + 999_999, nt * 1_000_000, nt * 1_000_000 + 999_999);
        let mut seen = std::collections::HashSet::new();
        let mut links = Vec::new();
        let mut total = 0i64;
        let mut stmt = c.prepare_cached(
            "SELECT canon_id, target_from, target_to FROM xref WHERE canon_id BETWEEN ?1 AND ?2 AND target_from BETWEEN ?3 AND ?4
              ORDER BY canon_id, anchor_ordinal, ordinal",
        )?;
        for row in stmt.query_map(params![n_from, n_to, o_from, o_to], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?)))? {
            let (n, f, t) = row?;
            if seen.insert((n, f, t)) {
                total += 1;
                if links.len() < MAX_PAIR_VERSES {
                    links.push(VerseLink { nt: n, ot_from: f, ot_to: t });
                }
            }
        }
        for row in stmt.query_map(params![o_from, o_to, n_from, n_to], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?)))? {
            let (o, f, _t) = row?;
            if seen.insert((f, o, o)) {
                total += 1;
                if links.len() < MAX_PAIR_VERSES {
                    links.push(VerseLink { nt: f, ot_from: o, ot_to: o });
                }
            }
        }
        Ok(PairVerses { total, links })
    })
}

#[tauri::command]
pub async fn explore_pair_verses(state: State<'_, AppState>, ot: i64, nt: i64) -> Result<PairVerses> {
    let store = state.store()?;
    blocking(move || pair_verses_in(&store, ot, nt)).await
}

#[cfg(all(test, has_material))]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn store() -> Option<ContentStore> {
        let dir = std::env::var("SOZZINI_CONTENT_DIR").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../content"));
        dir.join("library.szdb").exists().then(|| ContentStore::open(&dir).expect("open package"))
    }

    #[test]
    fn book_page_for_john() {
        let Some(store) = store() else { return };
        let p = book_page_in(&store, 43, "de", "LUT1912").unwrap();
        assert_eq!(p.chapters, 21);
        assert_eq!(p.verses, 879);
        assert!(p.words > 15_000, "{}", p.words);
        assert_eq!(p.outline.version, "BSB");
        assert_eq!(p.outline.items[0].text, "The Beginning");
        assert!(p.outline.items.len() > 40, "{}", p.outline.items.len());
        // κόσμος (G2889) is characteristic of John; no article or conjunction makes the list.
        assert!(p.keywords.iter().any(|k| k.strong == 2889), "{:?}", p.keywords.iter().map(|k| k.strong).collect::<Vec<_>>());
        assert!(p.keywords.iter().all(|k| k.strong != 3588 && k.strong != 2532));
        assert!(p.keywords.iter().all(|k| k.in_book <= k.total));
        // John 1:1 is among the verses the Socinians discuss most.
        assert!(p.top_verses.iter().any(|v| v.canon_id == 43001001), "{:?}", p.top_verses.iter().map(|v| v.canon_id).collect::<Vec<_>>());
        assert!(p.top_verses.iter().all(|v| v.canon_id / 1_000_000 == 43 && !v.text.is_empty()));
        assert!(p.top_verses.windows(2).all(|w| w[0].refs >= w[1].refs));
        assert!(!p.top_works.is_empty() && p.total_refs > 100);
        assert!(book_page_in(&store, 67, "de", "LUT1912").is_err());
        assert!(book_page_in(&store, 43, "de", "RNT1630").is_ok(), "the Racovian NT is free");
        if store.has(Db::Bibles) {
            // Editions of bibles.szdb preview the verses and outline in their own language.
            let lsg = book_page_in(&store, 43, "de", "LSG").unwrap();
            let v = lsg.top_verses.iter().find(|v| v.canon_id == 43001001).expect("John 1:1");
            assert!(v.text.starts_with("Au commencement"), "{}", v.text);
            assert_eq!(lsg.outline.version, "LSG");
        }
    }

    #[test]
    fn intertext_matrix_is_filled() {
        let Some(store) = store() else { return };
        let de = intertext_in(&store, "de").unwrap();
        assert!(de.len() > 30, "{}", de.len());
        assert!(de.iter().all(|w| w.lang == "de" && w.total == w.books.iter().map(|b| b.n).sum::<i64>()));
        assert!(de.windows(2).all(|w| w[0].total >= w[1].total));
        // The commentary on 1 John cites 1 John or John more than any other book.
        let john = de.iter().find(|w| w.title == "Erster Johannesbrief Kommentar").expect("1 John commentary");
        let top = john.books.iter().max_by_key(|b| b.n).unwrap();
        assert!(top.book == 43 || top.book == 62, "{top:?}");
        let all = intertext_in(&store, "all").unwrap();
        assert!(all.len() > de.len());
    }

    #[test]
    fn book_stats_and_ot_nt_links() {
        let Some(store) = store() else { return };
        let stats = book_stats_in(&store).unwrap();
        assert_eq!(stats.len(), 66);
        assert!(stats.iter().all(|s| s.chapters > 0 && s.verses > 0 && s.words > 0));
        assert_eq!(stats.iter().find(|s| s.book == 19).unwrap().chapters, 150);
        let links = ot_nt_links_in(&store).unwrap();
        assert!(links.len() > 500, "{}", links.len());
        assert!(links.iter().all(|l| l.ot <= 39 && l.nt >= 40));
        assert!(links.windows(2).all(|w| w[0].n >= w[1].n));
        let pair = pair_verses_in(&store, 23, 40).unwrap(); // Isaiah ↔ Matthew
        assert!(pair.total > 50 && pair.links.len() <= MAX_PAIR_VERSES);
        assert!(pair.links.iter().all(|l| l.nt / 1_000_000 == 40 && l.ot_from / 1_000_000 == 23));
        assert!(pair_verses_in(&store, 40, 23).is_err());
    }

    #[test]
    fn work_author_and_word_pages() {
        let Some(store) = store() else { return };
        let works = list_works_in(&store).unwrap();
        let john = works.iter().find(|w| w.slug == "1-johannes-kommentar" && w.lang == "de").unwrap();
        let p = work_page_in(&store, john.id, "LUT1912").unwrap();
        assert!(p.books.iter().any(|b| b.book == 62));
        assert!(p.total_refs > 50 && !p.toc.is_empty() && p.section_count >= p.toc.len());
        assert!(p.editions.iter().any(|e| e.lang == "en"));
        let a = author_page_in(&store, "Fausto Sozzini").unwrap();
        assert!(a.works.len() > 20 && a.books.len() > 30 && a.total_refs > 1000);
        assert!(author_page_in(&store, "Nobody").is_err());
        let w = word_page_in(&store, "NT", 3056, "de", "LUT1912").unwrap();
        assert!(w.top_verses.iter().any(|v| v.canon_id == 43001001), "{:?}", w.top_verses);
    }
}
