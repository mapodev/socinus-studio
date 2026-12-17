//! Passage guide (PLAN §5.4): for a passage (verse, range or chapter) the text in the main
//! versions, "What do the Socinians say?" (passages in the works from the reference index
//! `ref_verse`/`ref_chapter`), cross references with preview and rare original-language words.
//!
//! Content protection: work passages are returned only as short excerpts (≤ `EXCERPT_MAX` UTF-16
//! units around the reference), at most `MAX_HITS` per call, after checking the read throttle
//! (`ReadKind::Excerpt`). Bible texts here are free versions only.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::{Arc, Mutex};

use rusqlite::{params, Connection};
use serde::Serialize;
use tauri::State;

use crate::commands::bible::{is_free_bible, locate_version, version_id};
use crate::commands::library::REF_MIN_CONFIDENCE;
use crate::commands::reader::{words_and_strongs, StrongBrief, WordInfo};
use crate::commands::wordstudy::text::{LText, Lang, WordText};
use crate::commands::wordstudy::variants::{cached, store_id, Recent};
use crate::commands::blocking;
use crate::content::{ContentError, ContentStore, Db, Result};
use crate::guard::{self, ReadKind};
use crate::AppState;

/// Length of an excerpt around the reference (UTF-16 units).
pub const EXCERPT_MAX: usize = 240;
/// Maximum number of work passages per call.
pub const MAX_HITS: usize = 60;
/// Maximum verses per version and call (longest chapter: Ps 119 with 176 verses).
pub const MAX_VERSES: usize = 200;
/// Maximum cross references per call.
pub const MAX_XREFS: usize = 80;
/// Maximum number of key words.
pub const MAX_KEYWORDS: usize = 14;
/// An original-language word counts as rare up to this many occurrences in the whole Bible.
pub const RARE_LIMIT: i64 = 400;

// ---------------------------------------------------------------------------------------------
// Excerpt

/// Excerpt of a text around a highlighted range; all offsets in UTF-16 like JavaScript.
#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Excerpt {
    pub text: String,
    /// Highlight within the excerpt, [start, end).
    pub highlight_start: u32,
    pub highlight_end: u32,
    /// Cut at the start or end (the UI adds an ellipsis).
    pub cut_start: bool,
    pub cut_end: bool,
}

fn is_space(u: u16) -> bool {
    char::from_u32(u as u32).is_some_and(char::is_whitespace)
}

fn is_low_surrogate(u: u16) -> bool {
    (0xDC00..=0xDFFF).contains(&u)
}

fn is_high_surrogate(u: u16) -> bool {
    (0xD800..=0xDBFF).contains(&u)
}

/// Cuts at most `max` UTF-16 units of `text` around [start, end); moves the edges to word
/// boundaries without cutting into the highlight, and never splits a surrogate pair.
pub fn make_excerpt(text: &str, start: usize, end: usize, max: usize) -> Excerpt {
    let u: Vec<u16> = text.encode_utf16().collect();
    let len = u.len();
    let hs = start.min(len);
    let he = end.clamp(hs, len);
    let (mut s, mut e) = if len <= max {
        (0, len)
    } else if he - hs >= max {
        (hs, hs + max)
    } else {
        let lead = (max - (he - hs)) / 3;
        let s0 = hs.saturating_sub(lead);
        let e0 = (s0 + max).min(len);
        (e0.saturating_sub(max), e0)
    };
    if s > 0 && !is_space(u[s - 1]) {
        if let Some(p) = (s..hs).find(|&i| is_space(u[i])) {
            s = p + 1;
        }
    }
    if e < len && !is_space(u[e]) {
        if let Some(p) = (he..e).rev().find(|&i| is_space(u[i])) {
            e = p;
        }
    }
    while s < e && is_space(u[s]) && s < hs {
        s += 1;
    }
    while e > s && is_space(u[e - 1]) && e > he {
        e -= 1;
    }
    if s < len && is_low_surrogate(u[s]) {
        s += 1;
    }
    if e > s && is_high_surrogate(u[e - 1]) {
        e -= 1;
    }
    let hl_start = hs.clamp(s, e) - s;
    let hl_end = he.clamp(s, e) - s;
    Excerpt {
        text: String::from_utf16_lossy(&u[s..e]),
        highlight_start: hl_start as u32,
        highlight_end: hl_end as u32,
        cut_start: s > 0,
        cut_end: e < len,
    }
}

// ---------------------------------------------------------------------------------------------
// What do the Socinians say?

/// Relevance of a work passage to the requested passage.
#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
pub enum HitTier {
    /// The work cites exactly one verse of the requested passage.
    Verse,
    /// The work cites a short range touching the passage.
    Range,
    /// Whole chapter or long range.
    Chapter,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GuideHit {
    pub ref_id: i64,
    pub tier: HitTier,
    pub work_id: i64,
    pub work_title: String,
    pub work_author: Option<String>,
    pub work_lang: String,
    pub section_id: i64,
    pub section_title: String,
    pub block_id: i64,
    pub in_footnote: bool,
    pub raw: String,
    pub canon_from: i64,
    pub canon_to: i64,
    pub excerpt: Excerpt,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GuideRefs {
    /// All work passages for the passage (for paging).
    pub total: u32,
    pub hits: Vec<GuideHit>,
}

/// (book, first chapter, last chapter) of a canon range (chapter 0 = superscription included).
fn chapters_of(from: i64, to: i64) -> (i64, i64, i64) {
    let book = from / 1_000_000;
    let last = if to / 1_000_000 == book { (to / 1000) % 1000 } else { 999 };
    (book, (from / 1000) % 1000, last)
}

/// Languages in which the reference index knows work passages (currently DE and EN).
pub fn indexed_langs_in(store: &ContentStore) -> Result<Vec<String>> {
    store.with(Db::Library, |c| {
        let mut stmt = c.prepare("SELECT DISTINCT lang FROM ref_verse WHERE source = 'work' ORDER BY lang")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
    })
}

#[tauri::command]
pub async fn guide_ref_langs(state: State<'_, AppState>) -> Result<Vec<String>> {
    let store = state.store()?;
    blocking(move || indexed_langs_in(&store)).await
}

struct Candidate {
    ref_id: i64,
    tier: HitTier,
}

pub(crate) struct RefDetail {
    pub(crate) work_id: i64,
    pub(crate) work_title: String,
    pub(crate) work_author: Option<String>,
    pub(crate) work_lang: String,
    pub(crate) host_kind: String,
    pub(crate) char_start: i64,
    pub(crate) char_end: i64,
    pub(crate) raw: String,
    pub(crate) canon_from: i64,
    pub(crate) canon_to: i64,
    pub(crate) block_id: i64,
    pub(crate) section_id: i64,
    pub(crate) section_title: String,
    pub(crate) host_json: String,
}

pub(crate) fn ref_detail(c: &Connection, ref_id: i64) -> Result<Option<RefDetail>> {
    let mut stmt = c.prepare_cached(
        "SELECT w.id, w.title, w.author, w.lang, r.host_kind, r.char_start, r.char_end, r.raw, r.canon_from, r.canon_to,
                b.id, s.id, s.title,
                CASE r.host_kind WHEN 'footnote' THEN f.json ELSE b.json END
           FROM ref r
           JOIN work w ON w.id = r.work_id
           LEFT JOIN footnote f ON r.host_kind = 'footnote' AND f.id = r.host_id
           JOIN block b ON b.id = CASE r.host_kind WHEN 'footnote' THEN f.block_id ELSE r.host_id END
           JOIN section s ON s.id = b.section_id
          WHERE r.id = ?1 AND r.confidence >= ?2",
    )?;
    let mut rows = stmt.query(params![ref_id, REF_MIN_CONFIDENCE])?;
    let Some(r) = rows.next()? else { return Ok(None) };
    Ok(Some(RefDetail {
        work_id: r.get(0)?,
        work_title: r.get(1)?,
        work_author: r.get(2)?,
        work_lang: r.get(3)?,
        host_kind: r.get(4)?,
        char_start: r.get(5)?,
        char_end: r.get(6)?,
        raw: r.get(7)?,
        canon_from: r.get(8)?,
        canon_to: r.get(9)?,
        block_id: r.get(10)?,
        section_id: r.get(11)?,
        section_title: r.get::<_, Option<String>>(12)?.unwrap_or_default(),
        host_json: r.get(13)?,
    }))
}

/// Sort key of a work passage (narrower reference, then work and document order), read without
/// the block or footnote JSON. `None` below the reference confidence threshold.
type RankKey = (i64, i64, i64, i64, bool, i64);

fn ref_rank_key(c: &Connection, ref_id: i64) -> Result<Option<RankKey>> {
    let mut stmt = c.prepare_cached(
        "SELECT r.canon_to - r.canon_from, w.id, s.ordinal, b.ordinal, r.host_kind = 'footnote', r.char_start
           FROM ref r
           JOIN work w ON w.id = r.work_id
           LEFT JOIN footnote f ON r.host_kind = 'footnote' AND f.id = r.host_id
           JOIN block b ON b.id = CASE r.host_kind WHEN 'footnote' THEN f.block_id ELSE r.host_id END
           JOIN section s ON s.id = b.section_id
          WHERE r.id = ?1 AND r.confidence >= ?2",
    )?;
    let mut rows = stmt.query(params![ref_id, REF_MIN_CONFIDENCE])?;
    let Some(r) = rows.next()? else { return Ok(None) };
    Ok(Some((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)))
}

/// Key of one ranked candidate list: package generation, range, language.
type RankedKey = (u64, i64, i64, String);

/// The ranked work passages of the last ranges ("more" pages reuse their range's list).
static RANKED: Mutex<Recent<RankedKey, Arc<Vec<(HitTier, i64)>>>> = Mutex::new(Recent::new(8));

/// All work passages for `from..=to` in `lang`, ranked (ids only). A chapter or a book can have
/// thousands; ranking them reads just the sort keys, never the passage text.
fn ranked_refs(store: &ContentStore, c: &Connection, from: i64, to: i64, lang: &str) -> Result<Arc<Vec<(HitTier, i64)>>> {
    cached(&RANKED, (store_id(store), from, to, lang.to_string()), || {
        let mut candidates: Vec<Candidate> = Vec::new();
        let mut seen: HashSet<i64> = HashSet::new();
        let mut stmt = c.prepare_cached(
            "SELECT ref_id, max(exact) FROM ref_verse
              WHERE source = 'work' AND lang = ?1 AND canon_id BETWEEN ?2 AND ?3 GROUP BY ref_id",
        )?;
        for row in stmt.query_map(params![lang, from, to], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))? {
            let (ref_id, exact) = row?;
            if seen.insert(ref_id) {
                candidates.push(Candidate { ref_id, tier: if exact == 1 { HitTier::Verse } else { HitTier::Range } });
            }
        }
        let (book, ch_from, ch_to) = chapters_of(from, to);
        let mut stmt = c.prepare_cached(
            "SELECT DISTINCT ref_id FROM ref_chapter
              WHERE source = 'work' AND lang = ?1 AND book = ?2 AND chapter BETWEEN ?3 AND ?4",
        )?;
        for row in stmt.query_map(params![lang, book, ch_from, ch_to], |r| r.get::<_, i64>(0))? {
            let ref_id = row?;
            if seen.insert(ref_id) {
                candidates.push(Candidate { ref_id, tier: HitTier::Chapter });
            }
        }
        let mut keyed: Vec<(HitTier, RankKey, i64)> = Vec::with_capacity(candidates.len());
        for cand in candidates {
            if let Some(k) = ref_rank_key(c, cand.ref_id)? {
                keyed.push((cand.tier, k, cand.ref_id));
            }
        }
        keyed.sort_by(|a, b| (a.0, a.1).cmp(&(b.0, b.1)));
        Ok(Arc::new(keyed.into_iter().map(|(tier, _, id)| (tier, id)).collect()))
    })
}

/// Work passages for `canon_from..=canon_to` in `lang`, by relevance (verse > range > chapter,
/// then narrower reference, then work and document order); `offset`/`limit` page through them
/// (at most `MAX_HITS` per call). Each hit carries only a short excerpt; only the page's passages
/// are read.
pub fn work_refs_in(store: &ContentStore, canon_from: i64, canon_to: i64, lang: &str, offset: usize, limit: usize) -> Result<GuideRefs> {
    let (from, to) = (canon_from.min(canon_to), canon_from.max(canon_to));
    let limit = limit.clamp(1, MAX_HITS);
    store.with(Db::Library, |c| {
        let ranked = ranked_refs(store, c, from, to, lang)?;
        let total = ranked.len() as u32;
        let page: Vec<(HitTier, i64)> = ranked.iter().skip(offset).take(limit).copied().collect();
        if !page.is_empty() {
            guard::check_read(ReadKind::Excerpt, page.len() as u32)?;
        }
        let mut hits = Vec::with_capacity(page.len());
        for (tier, ref_id) in page {
            let Some(d) = ref_detail(c, ref_id)? else { continue };
            let text: String = serde_json::from_str::<serde_json::Value>(&d.host_json)
                .ok()
                .and_then(|v| v.get("text").and_then(|t| t.as_str()).map(str::to_string))
                .unwrap_or_default();
            hits.push(GuideHit {
                ref_id,
                tier,
                work_id: d.work_id,
                work_title: d.work_title,
                work_author: d.work_author,
                work_lang: d.work_lang,
                section_id: d.section_id,
                section_title: d.section_title,
                block_id: d.block_id,
                in_footnote: d.host_kind == "footnote",
                raw: d.raw,
                canon_from: d.canon_from,
                canon_to: d.canon_to,
                excerpt: make_excerpt(&text, d.char_start.max(0) as usize, d.char_end.max(0) as usize, EXCERPT_MAX),
            });
        }
        Ok(GuideRefs { total, hits })
    })
}

#[tauri::command]
pub async fn guide_work_refs(
    state: State<'_, AppState>,
    canon_from: i64,
    canon_to: i64,
    lang: String,
    offset: Option<u32>,
    limit: Option<u32>,
) -> Result<GuideRefs> {
    let store = state.store()?;
    blocking(move || {
        work_refs_in(
            &store,
            canon_from,
            canon_to,
            &lang,
            offset.unwrap_or(0) as usize,
            limit.map(|l| l as usize).unwrap_or(MAX_HITS),
        )
    })
    .await
}

// ---------------------------------------------------------------------------------------------
// Bible text of the free versions

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PassageVerse {
    pub canon_id: i64,
    pub book: i64,
    pub chapter: i64,
    pub verse: i64,
    pub text: String,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PassageText {
    pub version: String,
    pub verses: Vec<PassageVerse>,
}

pub(crate) fn verses_in(c: &Connection, version: &str, from: i64, to: i64, max: usize) -> Result<Vec<PassageVerse>> {
    let vid = version_id(c, version)?;
    let mut stmt = c.prepare_cached(
        "SELECT canon_id, local_book, local_chapter, local_verse, text FROM verse
          WHERE version_id = ?1 AND canon_id BETWEEN ?2 AND ?3
          ORDER BY local_book, local_chapter, local_verse LIMIT ?4",
    )?;
    let rows = stmt.query_map(params![vid, from, to, max as i64], |r| {
        Ok(PassageVerse { canon_id: r.get(0)?, book: r.get(1)?, chapter: r.get(2)?, verse: r.get(3)?, text: r.get(4)? })
    })?;
    Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
}

/// Text of a passage in free versions (the Racovian NT included; imported modules are not allowed here).
pub fn passage_text_in(store: &ContentStore, versions: &[String], canon_from: i64, canon_to: i64) -> Result<Vec<PassageText>> {
    if versions.len() > 6 {
        return Err(ContentError::Other("too many versions per call".into()));
    }
    let (from, to) = (canon_from.min(canon_to), canon_from.max(canon_to));
    let mut out = Vec::new();
    for v in versions {
        if !is_free_bible(v) {
            return Err(ContentError::Other(format!("version {v} is not available here")));
        }
        let verses = store.with(locate_version(v), |c| verses_in(c, v, from, to, MAX_VERSES))?;
        out.push(PassageText { version: v.clone(), verses });
    }
    Ok(out)
}

#[tauri::command]
pub async fn passage_text(state: State<'_, AppState>, versions: Vec<String>, canon_from: i64, canon_to: i64) -> Result<Vec<PassageText>> {
    let store = state.store()?;
    blocking(move || passage_text_in(&store, &versions, canon_from, canon_to)).await
}

// ---------------------------------------------------------------------------------------------
// Cross references

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CrossRef {
    /// Verse of the requested passage the reference hangs on.
    pub source_canon: i64,
    pub anchor_word: String,
    pub target_from: i64,
    pub target_to: i64,
    /// Beginning of the target text in the chosen (free) version.
    pub preview: String,
}

const PREVIEW_MAX: usize = 200;

/// Cross references (TSK) of the passage, each target once, with text preview.
pub fn cross_refs_in(store: &ContentStore, canon_from: i64, canon_to: i64, version: &str) -> Result<Vec<CrossRef>> {
    if !is_free_bible(version) {
        return Err(ContentError::Other(format!("version {version} is not available here")));
    }
    let (from, to) = (canon_from.min(canon_to), canon_from.max(canon_to));
    let refs = store.with(Db::Bible, |c| {
        let mut stmt = c.prepare_cached(
            "SELECT canon_id, anchor_word, target_from, target_to FROM xref
              WHERE canon_id BETWEEN ?1 AND ?2 ORDER BY canon_id, anchor_ordinal, ordinal",
        )?;
        let mut seen: HashSet<(i64, i64)> = HashSet::new();
        let mut refs = Vec::new();
        for row in stmt.query_map(params![from, to], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?, r.get::<_, i64>(3)?))
        })? {
            let (source, anchor, tf, tt) = row?;
            if seen.insert((tf, tt)) {
                refs.push((source, anchor, tf, tt));
                if refs.len() >= MAX_XREFS {
                    break;
                }
            }
        }
        Ok(refs)
    })?;
    // Previews from the file of the chosen version (bible.szdb or bibles.szdb).
    store.with(locate_version(version), |c| {
        let mut out = Vec::with_capacity(refs.len());
        for (source_canon, anchor_word, target_from, target_to) in refs {
            let verses = verses_in(c, version, target_from, target_to, 3)?;
            let joined = verses.iter().map(|v| v.text.as_str()).collect::<Vec<_>>().join(" ");
            let preview: String = if joined.chars().count() > PREVIEW_MAX {
                let cut: String = joined.chars().take(PREVIEW_MAX).collect();
                format!("{}…", cut.trim_end())
            } else {
                joined
            };
            out.push(CrossRef { source_canon, anchor_word, target_from, target_to, preview });
        }
        Ok(out)
    })
}

#[tauri::command]
pub async fn guide_cross_refs(state: State<'_, AppState>, canon_from: i64, canon_to: i64, version: String) -> Result<Vec<CrossRef>> {
    let store = state.store()?;
    blocking(move || cross_refs_in(&store, canon_from, canon_to, &version)).await
}

// ---------------------------------------------------------------------------------------------
// Key words

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Keyword {
    pub testament: String,
    pub strong: i64,
    pub lemma: Option<String>,
    pub translit: Option<String>,
    /// Lexicon gloss in the requested language (fallback flagged).
    pub gloss: Option<LText>,
    /// Occurrences in the original text of the whole Bible.
    pub total: i64,
    /// Occurrences in the requested passage.
    pub in_passage: i64,
}

/// Rare original-language words of the passage: Strong numbers with at most `RARE_LIMIT`
/// occurrences, rarest first.
pub fn keywords_in(store: &ContentStore, canon_from: i64, canon_to: i64, lang: Lang) -> Result<Vec<Keyword>> {
    let (from, to) = (canon_from.min(canon_to), canon_from.max(canon_to));
    store.with(Db::Bible, |c| {
        let mut stmt = c.prepare_cached(
            "SELECT testament, strong, count(*) FROM src_word
              WHERE canon_id BETWEEN ?1 AND ?2 AND strong IS NOT NULL GROUP BY testament, strong",
        )?;
        let in_passage: HashMap<(String, i64), i64> = stmt
            .query_map(params![from, to], |r| Ok(((r.get::<_, String>(0)?, r.get::<_, i64>(1)?), r.get::<_, i64>(2)?)))?
            .collect::<std::result::Result<_, _>>()?;
        let mut count = c.prepare_cached("SELECT count(*) FROM src_word WHERE testament = ?1 AND strong = ?2")?;
        let mut entry = c.prepare_cached("SELECT lemma, translit FROM strong WHERE testament = ?1 AND number = ?2")?;
        let mut words = WordText::new(c, lang);
        let mut out = Vec::new();
        for ((testament, strong), n) in in_passage {
            let total: i64 = count.query_row(params![testament, strong], |r| r.get(0))?;
            if total > RARE_LIMIT {
                continue;
            }
            let (lemma, translit) =
                entry.query_row(params![testament, strong], |r| Ok((r.get(0)?, r.get(1)?))).unwrap_or((None, None));
            let gloss = words.strong_gloss(&testament, strong)?;
            out.push(Keyword { testament, strong, lemma, translit, gloss, total, in_passage: n });
        }
        out.sort_by(|a, b| (a.total, &a.testament, a.strong).cmp(&(b.total, &b.testament, b.strong)));
        out.truncate(MAX_KEYWORDS);
        Ok(out)
    })
}

#[tauri::command]
pub async fn guide_keywords(state: State<'_, AppState>, canon_from: i64, canon_to: i64, lang: Option<Lang>) -> Result<Vec<Keyword>> {
    let store = state.store()?;
    blocking(move || keywords_in(&store, canon_from, canon_to, lang.unwrap_or(Lang::En))).await
}

// ---------------------------------------------------------------------------------------------
// Original-language words and repetition finder (Exegetical Guide, FEATURES B26)

/// Maximum source words per call (Ps 119 in Hebrew has about 2,500 words with prefixes).
pub const MAX_ORIG_WORDS: usize = 3000;
/// Maximum repeated lemmas and phrases returned.
pub const MAX_REPETITIONS: usize = 24;
pub const MAX_PHRASES: usize = 12;
/// Longest repeated phrase looked for (in words).
const MAX_PHRASE_LEN: usize = 6;

/// Is a source word a content word (noun, verb, adjective, proper name) by its morphology code?
/// NT: Robinson codes (`N-NSM`, `V-PAI-3S`, `A-NSM`); OT: OSHB codes after the language letter,
/// word parts separated by `/` (`HR/Ncfsa`, `Hc/Vqw3ms`) — any part that is N, V or A counts.
pub fn is_content_word(testament: &str, morph: Option<&str>) -> bool {
    let Some(m) = morph.map(str::trim).filter(|m| !m.is_empty()) else { return false };
    if testament == "NT" {
        return m.starts_with("N-") || m.starts_with("V-") || m.starts_with("A-");
    }
    let body = m.get(1..).unwrap_or("");
    body.split('/').any(|part| matches!(part.as_bytes().first(), Some(b'N' | b'V' | b'A')))
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Repetition {
    pub testament: String,
    pub strong: i64,
    pub count: u32,
    /// Verses (canon IDs) the lemma occurs in, in order.
    pub verses: Vec<i64>,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Phrase {
    pub testament: String,
    pub strongs: Vec<i64>,
    /// Surface forms of the first occurrence.
    pub text: String,
    pub count: u32,
    /// Word IDs where each occurrence starts.
    pub starts: Vec<i64>,
}

/// A source word reduced to what the repetition finder needs.
#[derive(Debug, Clone)]
pub struct RepWord {
    pub id: i64,
    pub canon_id: i64,
    pub testament: String,
    pub strong: Option<i64>,
    pub surface: String,
    pub content: bool,
}

/// Repeated content lemmas (at least twice), most frequent first.
pub fn repeated_lemmas(words: &[RepWord]) -> Vec<Repetition> {
    let mut map: HashMap<(String, i64), Repetition> = HashMap::new();
    let mut order: Vec<(String, i64)> = Vec::new();
    for w in words.iter().filter(|w| w.content) {
        let Some(s) = w.strong else { continue };
        let key = (w.testament.clone(), s);
        let e = map.entry(key.clone()).or_insert_with(|| {
            order.push(key.clone());
            Repetition { testament: w.testament.clone(), strong: s, count: 0, verses: Vec::new() }
        });
        e.count += 1;
        if e.verses.last() != Some(&w.canon_id) {
            e.verses.push(w.canon_id);
        }
    }
    let mut out: Vec<Repetition> = order.into_iter().filter_map(|k| map.remove(&k)).filter(|r| r.count >= 2).collect();
    // Stable: equal counts keep the order of first appearance.
    out.sort_by(|a, b| b.count.cmp(&a.count));
    out.truncate(MAX_REPETITIONS);
    out
}

/// Repeated phrases: sequences of 2..=MAX_PHRASE_LEN lemmas with at least two content words (or three
/// words with at least one content word, like "πρὸς τὸν θεόν") that occur at least twice (non-overlapping) within one testament. A phrase contained in a longer one
/// with the same count is dropped. Longest and most frequent first.
pub fn repeated_phrases(words: &[RepWord]) -> Vec<Phrase> {
    let mut found: Vec<Phrase> = Vec::new();
    for n in (2..=MAX_PHRASE_LEN).rev() {
        if words.len() < 2 * n {
            continue;
        }
        let mut seen: HashMap<Vec<i64>, (usize, Vec<usize>)> = HashMap::new();
        let mut order: Vec<Vec<i64>> = Vec::new();
        for i in 0..=words.len() - n {
            let win = &words[i..i + n];
            if win.iter().any(|w| w.strong.is_none() || w.testament != win[0].testament) {
                continue;
            }
            let content = win.iter().filter(|w| w.content).count();
            if content < 2 && (n < 3 || content < 1) {
                continue;
            }
            let key: Vec<i64> = win.iter().map(|w| w.strong.unwrap_or(0)).collect();
            let e = seen.entry(key.clone()).or_insert_with(|| {
                order.push(key.clone());
                (0, Vec::new())
            });
            // Non-overlapping occurrences only.
            if e.1.last().is_none_or(|&last| i >= last + n) {
                e.0 += 1;
                e.1.push(i);
            }
        }
        for key in order {
            let (count, starts) = &seen[&key];
            if *count < 2 {
                continue;
            }
            let contained = found.iter().any(|p| p.count as usize == *count && p.strongs.windows(n).any(|w| w == key.as_slice()));
            if contained {
                continue;
            }
            let first = starts[0];
            found.push(Phrase {
                testament: words[first].testament.clone(),
                text: words[first..first + n].iter().map(|w| w.surface.as_str()).collect::<Vec<_>>().join(" "),
                strongs: key,
                count: *count as u32,
                starts: starts.iter().map(|&i| words[i].id).collect(),
            });
        }
    }
    found.sort_by(|a, b| (b.strongs.len() * b.count as usize).cmp(&(a.strongs.len() * a.count as usize)).then(b.count.cmp(&a.count)));
    found.truncate(MAX_PHRASES);
    found
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OriginalText {
    /// Source words in text order (NT: Textus Receptus words, like the word study).
    pub words: Vec<WordInfo>,
    pub strongs: Vec<StrongBrief>,
    /// Number of occurrences in the whole Bible per word (`T:number` → n) for the listed lemmas.
    pub totals: Vec<(String, i64, i64)>,
    pub truncated: bool,
    pub repetitions: Vec<Repetition>,
    pub phrases: Vec<Phrase>,
}

/// Original-language words of a passage with lexicon summary, plain-language morphology and the
/// repetitions within the passage.
pub fn original_text_in(store: &ContentStore, canon_from: i64, canon_to: i64, lang: Lang) -> Result<OriginalText> {
    let (from, to) = (canon_from.min(canon_to), canon_from.max(canon_to));
    let ids: Vec<i64> = store.with(Db::Bible, |c| {
        let mut stmt = c.prepare_cached(
            "SELECT id FROM src_word WHERE canon_id BETWEEN ?1 AND ?2 AND (testament = 'OT' OR text_witness LIKE '%K%')
              ORDER BY canon_id, ordinal LIMIT ?3",
        )?;
        let rows = stmt.query_map(params![from, to, (MAX_ORIG_WORDS + 1) as i64], |r| r.get::<_, i64>(0))?;
        Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
    })?;
    let truncated = ids.len() > MAX_ORIG_WORDS;
    let set: BTreeSet<i64> = ids.into_iter().take(MAX_ORIG_WORDS).collect();
    let (mut words, strongs) = words_and_strongs(store, &set, &[], lang)?;
    words.sort_by_key(|w| (w.canon_id, w.ordinal));

    let keys: BTreeSet<(String, i64)> = strongs.iter().map(|s| (s.testament.clone(), s.number)).collect();
    let totals = store.with(Db::Studio, |c| {
        let mut stmt = c.prepare_cached("SELECT sum(n) FROM ws_book_count WHERE testament = ?1 AND strong = ?2")?;
        let mut out = Vec::with_capacity(keys.len());
        for (t, n) in &keys {
            let total: Option<i64> = stmt.query_row(params![t, n], |r| r.get(0))?;
            out.push((t.clone(), *n, total.unwrap_or(0)));
        }
        Ok(out)
    })?;

    let rep: Vec<RepWord> = words
        .iter()
        .map(|w| RepWord {
            id: w.id,
            canon_id: w.canon_id,
            testament: w.testament.clone(),
            strong: w.strong,
            surface: w.surface.clone(),
            content: is_content_word(&w.testament, w.morph.as_deref()),
        })
        .collect();
    let repetitions = repeated_lemmas(&rep);
    let phrases = repeated_phrases(&rep);
    Ok(OriginalText { words, strongs, totals, truncated, repetitions, phrases })
}

#[tauri::command]
pub async fn guide_original(state: State<'_, AppState>, canon_from: i64, canon_to: i64, lang: Option<Lang>) -> Result<OriginalText> {
    let store = state.store()?;
    blocking(move || original_text_in(&store, canon_from, canon_to, lang.unwrap_or(Lang::En))).await
}

// ---------------------------------------------------------------------------------------------
// Outline from section headings (FEATURES L55, L56)

/// Maximum headings of a book outline.
pub const MAX_OUTLINE: usize = 600;
/// Editions with section headings, in order of preference after the requested one (in the current
/// packages only the BSB carries headings).
const OUTLINE_VERSIONS: [&str; 1] = ["BSB"];

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct OutlineItem {
    pub chapter: i64,
    pub verse: i64,
    /// 1 = major section, 2 = subsection.
    pub level: u8,
    pub text: String,
    /// First verse under the heading (canon ID).
    pub canon_id: i64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Outline {
    /// Edition the headings come from (empty if none has headings for the book).
    pub version: String,
    pub items: Vec<OutlineItem>,
    /// Indices of the headings whose section overlaps the passage.
    pub current: Vec<usize>,
}

fn outline_items(c: &Connection, version: &str, book: i64) -> Result<Vec<OutlineItem>> {
    let vid = version_id(c, version)?;
    let mut stmt = c.prepare_cached(
        "SELECT h.local_chapter, h.local_verse, h.kind, h.text,
                (SELECT v.canon_id FROM verse v WHERE v.version_id = h.version_id AND v.local_book = h.local_book
                    AND v.local_chapter = h.local_chapter AND v.local_verse >= max(h.local_verse, 1)
                  ORDER BY v.local_verse LIMIT 1)
           FROM verse_heading h
          WHERE h.version_id = ?1 AND h.local_book = ?2 AND h.kind IN ('ms', 's1', 's2')
          ORDER BY h.local_chapter, h.local_verse, h.ordinal LIMIT ?3",
    )?;
    let rows = stmt.query_map(params![vid, book, MAX_OUTLINE as i64], |r| {
        let kind: String = r.get(2)?;
        Ok(OutlineItem {
            chapter: r.get(0)?,
            verse: r.get(1)?,
            level: if kind == "s2" { 2 } else { 1 },
            text: r.get(3)?,
            canon_id: r.get::<_, Option<i64>>(4)?.unwrap_or(0),
        })
    })?;
    Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?.into_iter().filter(|i| i.canon_id > 0 && !i.text.trim().is_empty()).collect())
}

/// Indices of headings whose section [heading, next heading) overlaps `from..=to`.
pub fn current_sections(items: &[OutlineItem], from: i64, to: i64) -> Vec<usize> {
    let mut out = Vec::new();
    for (i, item) in items.iter().enumerate() {
        let end = items[i + 1..].iter().find(|n| n.canon_id > item.canon_id).map(|n| n.canon_id - 1).unwrap_or(i64::MAX);
        if item.canon_id <= to && end >= from {
            out.push(i);
        }
    }
    out
}

/// Headings outline of the passage's book in `version` (or the first edition with headings) and
/// the sections the passage lies in.
pub fn outline_in(store: &ContentStore, canon_from: i64, canon_to: i64, version: &str) -> Result<Outline> {
    let (from, to) = (canon_from.min(canon_to), canon_from.max(canon_to));
    let book = from / 1_000_000;
    if locate_version(version) == Db::Bibles && store.has(Db::Bibles) {
        let items = store.with(Db::Bibles, |c| outline_items(c, version, book))?;
        if !items.is_empty() {
            let current = current_sections(&items, from, to);
            return Ok(Outline { version: version.to_string(), items, current });
        }
    }
    store.with(Db::Bible, |c| {
        let mut tried: Vec<&str> = Vec::new();
        for v in std::iter::once(version).chain(OUTLINE_VERSIONS) {
            if tried.contains(&v) || locate_version(v) != Db::Bible {
                continue;
            }
            tried.push(v);
            let items = match outline_items(c, v, book) {
                Ok(i) => i,
                Err(_) => continue,
            };
            if !items.is_empty() {
                let current = current_sections(&items, from, to);
                return Ok(Outline { version: v.to_string(), items, current });
            }
        }
        Ok(Outline { version: String::new(), items: Vec::new(), current: Vec::new() })
    })
}

#[tauri::command]
pub async fn guide_outline(state: State<'_, AppState>, canon_from: i64, canon_to: i64, version: String) -> Result<Outline> {
    let store = state.store()?;
    blocking(move || outline_in(&store, canon_from, canon_to, &version)).await
}

#[cfg(test)]
mod excerpt_tests {
    use super::*;

    fn hl(e: &Excerpt) -> String {
        let u: Vec<u16> = e.text.encode_utf16().collect();
        String::from_utf16_lossy(&u[e.highlight_start as usize..e.highlight_end as usize])
    }

    #[test]
    fn short_text_stays_whole() {
        let e = make_excerpt("Siehe Joh 1,1 hier.", 6, 13, 240);
        assert_eq!(e.text, "Siehe Joh 1,1 hier.");
        assert_eq!(hl(&e), "Joh 1,1");
        assert!(!e.cut_start && !e.cut_end);
    }

    #[test]
    fn long_text_is_cut_on_word_boundaries_around_the_reference() {
        let before = "wort ".repeat(100);
        let after = " ende".repeat(100);
        let text = format!("{before}Röm 9,5{after}");
        let start = before.encode_utf16().count();
        let e = make_excerpt(&text, start, start + 7, 240);
        assert!(e.text.encode_utf16().count() <= 240);
        assert_eq!(hl(&e), "Röm 9,5");
        assert!(e.cut_start && e.cut_end);
        assert!(e.text.starts_with("wort"), "{}", e.text);
        assert!(e.text.ends_with("ende"), "{}", e.text);
    }

    #[test]
    fn utf16_offsets_and_surrogates() {
        // 𝔊 lies outside the BMP (two UTF-16 units); no cut may split a pair.
        for pad in 0..4 {
            let text = format!("{}{}Joh{}", "a".repeat(pad), "𝔊".repeat(200), "𝔊".repeat(200));
            let start = pad + 400;
            let e = make_excerpt(&text, start, start + 3, 240);
            assert_eq!(hl(&e), "Joh");
            assert!(!e.text.contains('\u{FFFD}'), "pad {pad}");
            assert!(e.text.encode_utf16().count() <= 240);
        }
    }

    #[test]
    fn overlong_highlight_is_capped() {
        let text = "x".repeat(1000);
        let e = make_excerpt(&text, 10, 900, 240);
        assert_eq!(e.text.encode_utf16().count(), 240);
        assert_eq!(e.highlight_start, 0);
        assert_eq!(e.highlight_end, 240);
    }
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
    fn john_1_1_has_many_socinian_passages_in_german() {
        let Some(store) = store() else { return };
        let res = work_refs_in(&store, 43001001, 43001001, "de", 0, MAX_HITS).unwrap();
        assert!(res.total > 20, "{}", res.total);
        assert!(res.hits.len() <= MAX_HITS);
        assert_eq!(res.hits[0].tier, HitTier::Verse);
        assert!(res.hits.windows(2).all(|w| w[0].tier <= w[1].tier));
        for h in &res.hits {
            assert!(h.excerpt.text.encode_utf16().count() <= EXCERPT_MAX);
            assert_eq!(h.work_lang, "de");
        }
        let direct = res.hits.iter().find(|h| h.tier == HitTier::Verse).unwrap();
        let u: Vec<u16> = direct.excerpt.text.encode_utf16().collect();
        let marked = String::from_utf16_lossy(&u[direct.excerpt.highlight_start as usize..direct.excerpt.highlight_end as usize]);
        assert!(marked.contains('1'), "{marked}");
    }

    #[test]
    fn chapter_query_is_capped_and_pages() {
        let Some(store) = store() else { return };
        let first = work_refs_in(&store, 45009000, 45009999, "de", 0, 500).unwrap();
        assert!(first.hits.len() <= MAX_HITS);
        assert!(first.total as usize > first.hits.len());
        let second = work_refs_in(&store, 45009000, 45009999, "de", MAX_HITS, MAX_HITS).unwrap();
        assert_ne!(first.hits[0].ref_id, second.hits[0].ref_id);
    }

    /// Ranking from the sort keys alone gives the order the full passages give, and a "more" page
    /// reuses the range's ranked list instead of ranking again.
    #[test]
    fn ranking_reads_keys_only_and_pages_reuse_it() {
        let Some(store) = store() else { return };
        let (from, to) = (45009000, 45009999);
        let all = store
            .with(Db::Library, |c| {
                let ranked = ranked_refs(&store, c, from, to, "de")?;
                let mut full = Vec::new();
                for (tier, id) in ranked.iter() {
                    let d = ref_detail(c, *id)?.expect("ranked passage has details");
                    let k = ref_rank_key(c, *id)?.expect("ranked passage has a key");
                    assert_eq!((k.0, k.1, k.4, k.5), (d.canon_to - d.canon_from, d.work_id, d.host_kind == "footnote", d.char_start));
                    full.push((*tier, k));
                }
                let again = ranked_refs(&store, c, from, to, "de")?;
                assert!(Arc::ptr_eq(&ranked, &again), "the second page ranked again");
                Ok(full)
            })
            .unwrap();
        assert!(all.len() > MAX_HITS);
        assert!(all.windows(2).all(|w| w[0] <= w[1]), "ranked list out of order");
        let page = work_refs_in(&store, from, to, "de", MAX_HITS, MAX_HITS).unwrap();
        assert_eq!(page.total as usize, all.len());
        assert_eq!(page.hits.len(), (all.len() - MAX_HITS).min(MAX_HITS));
    }

    #[test]
    fn only_de_and_en_are_indexed_and_other_langs_are_empty() {
        let Some(store) = store() else { return };
        let langs = indexed_langs_in(&store).unwrap();
        assert!(langs.contains(&"de".to_string()) && langs.contains(&"en".to_string()));
        let en = work_refs_in(&store, 43001001, 43001001, "en", 0, 10).unwrap();
        assert!(en.total > 0);
        let ja = work_refs_in(&store, 43001001, 43001001, "ja", 0, 10).unwrap();
        assert_eq!(ja.total, 0);
    }

    #[test]
    fn passage_text_is_free_only() {
        let Some(store) = store() else { return };
        let t = passage_text_in(&store, &["LUT1912".into(), "KJV".into()], 43003016, 43003016).unwrap();
        assert!(t[0].verses[0].text.starts_with("Also hat Gott die Welt geliebt"));
        assert!(t[1].verses[0].text.starts_with("For God so loved"));
        assert!(passage_text_in(&store, &["RNT1630".into()], 43003016, 43003016).is_ok(), "the Racovian NT is free");
        let ps = passage_text_in(&store, &["KJV".into()], 19119000, 19119999).unwrap();
        assert_eq!(ps[0].verses.len(), 176);
    }

    #[test]
    fn cross_refs_and_keywords_for_john_1_1() {
        let Some(store) = store() else { return };
        let x = cross_refs_in(&store, 43001001, 43001001, "LUT1912").unwrap();
        assert!(x.len() > 3);
        assert!(x.iter().all(|r| !r.preview.is_empty()));
        let k = keywords_in(&store, 43001001, 43001001, Lang::Pl).unwrap();
        assert!(k.iter().any(|w| w.testament == "NT" && w.strong == 746), "{k:?}");
        // Polish glosses for the rare words (ἀρχή = "początek").
        let arche = k.iter().find(|w| w.strong == 746).unwrap().gloss.as_ref().unwrap();
        assert_eq!((arche.lang, arche.fallback), ("pl", false), "{arche:?}");
        assert!(k.iter().all(|w| w.total <= RARE_LIMIT));
        assert!(k.windows(2).all(|w| w[0].total <= w[1].total));
    }
}

#[cfg(test)]
mod repetition_tests {
    use super::*;

    fn word(id: i64, strong: i64, content: bool) -> RepWord {
        RepWord { id, canon_id: 43001001, testament: "NT".into(), strong: Some(strong), surface: format!("w{id}"), content }
    }

    #[test]
    fn content_words_by_morphology() {
        assert!(is_content_word("NT", Some("N-NSM")));
        assert!(is_content_word("NT", Some("V-IAI-3S")));
        assert!(!is_content_word("NT", Some("T-NSM")));
        assert!(!is_content_word("NT", Some("CONJ")));
        assert!(is_content_word("OT", Some("HR/Ncfsa")));
        assert!(is_content_word("OT", Some("HVqp3ms")));
        assert!(!is_content_word("OT", Some("HTo")));
        assert!(!is_content_word("OT", Some("HC/To")));
        assert!(!is_content_word("OT", None));
    }

    #[test]
    fn lemmas_and_phrases() {
        // ἦν ὁ λόγος καὶ ἦν ὁ λόγος καὶ λόγος
        let w = vec![
            word(1, 1510, true),
            word(2, 3588, false),
            word(3, 3056, true),
            word(4, 2532, false),
            word(5, 1510, true),
            word(6, 3588, false),
            word(7, 3056, true),
            word(8, 2532, false),
            word(9, 3056, true),
        ];
        let reps = repeated_lemmas(&w);
        assert_eq!(reps[0].strong, 3056);
        assert_eq!(reps[0].count, 3);
        assert_eq!(reps[1].strong, 1510);
        assert!(reps.iter().all(|r| r.strong != 3588));
        let ph = repeated_phrases(&w);
        // "ἦν ὁ λόγος καὶ" twice (longest); its parts with the same count are dropped.
        assert_eq!(ph[0].strongs, vec![1510, 3588, 3056, 2532]);
        assert_eq!(ph[0].count, 2);
        assert_eq!(ph[0].starts, vec![1, 5]);
        assert!(!ph.iter().any(|p| p.strongs == vec![1510, 3588, 3056]));
    }

    #[test]
    fn current_section_of_the_outline() {
        let item = |canon_id: i64| OutlineItem { chapter: 1, verse: canon_id % 1000, level: 1, text: String::new(), canon_id };
        let items = vec![item(43001001), item(43001006), item(43001014)];
        assert_eq!(current_sections(&items, 43001001, 43001005), vec![0]);
        assert_eq!(current_sections(&items, 43001005, 43001007), vec![0, 1]);
        assert_eq!(current_sections(&items, 43001020, 43001020), vec![2]);
    }
}

#[cfg(all(test, has_material))]
mod passage_page_tests {
    use super::*;
    use std::path::PathBuf;

    fn store() -> Option<ContentStore> {
        let dir = std::env::var("SOZZINI_CONTENT_DIR").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../content"));
        dir.join("library.szdb").exists().then(|| ContentStore::open(&dir).expect("open package"))
    }

    #[test]
    fn john_1_1_to_5_has_original_words_outline_and_repetitions() {
        let Some(store) = store() else { return };
        let o = original_text_in(&store, 43001001, 43001005, Lang::Pl).unwrap();
        assert!(!o.truncated);
        assert!(o.words.len() > 60, "{}", o.words.len());
        assert_eq!((o.words[1].strong, o.words[1].morph.as_deref()), (Some(746), Some("N-DSF")));
        assert!(o.words.windows(2).all(|w| (w[0].canon_id, w[0].ordinal) < (w[1].canon_id, w[1].ordinal)));
        assert!(o.words.iter().all(|w| w.morph_label.as_ref().is_some_and(|m| m.lang == "pl" && !m.fallback)));
        let logos = o.strongs.iter().find(|s| s.number == 3056).expect("λόγος");
        assert!(logos.lemma.is_some());
        assert_eq!(logos.gloss.as_ref().map(|g| (g.text.as_str(), g.lang)), Some(("słowo", "pl")));
        assert!(o.totals.iter().any(|(t, n, total)| t == "NT" && *n == 3056 && *total > 300));
        // λόγος (×3 in 1:1), φῶς, ζωή, σκοτία and ἦν repeat; the article never counts.
        for s in [3056, 5457, 2222, 4653, 1510] {
            assert!(o.repetitions.iter().any(|r| r.strong == s), "{s}: {:?}", o.repetitions);
        }
        assert!(o.repetitions.iter().all(|r| r.strong != 3588 && r.count >= 2));
        assert!(o.phrases.iter().any(|p| p.strongs == vec![1510, 3588, 3056]), "{:?}", o.phrases);
        let outline = outline_in(&store, 43001001, 43001005, "LUT1912").unwrap();
        assert_eq!(outline.version, "BSB");
        assert_eq!(outline.current, vec![0]);
        assert_eq!(outline.items[0].text, "The Beginning");
        assert_eq!(outline.items[1].canon_id, 43001006);
        if store.has(Db::Bibles) {
            // Editions of bibles.szdb with their own headings outline in their language.
            let lsg = outline_in(&store, 43001001, 43001005, "LSG").unwrap();
            assert_eq!((lsg.version.as_str(), lsg.items[0].text.as_str()), ("LSG", "La Parole faite chair"));
            assert_eq!(lsg.current, vec![0]);
            assert_eq!(outline_in(&store, 43001001, 43001005, "YLT").unwrap().version, "BSB");
        }
    }

    #[test]
    fn hebrew_original_and_chapter_bounds() {
        let Some(store) = store() else { return };
        let gen = original_text_in(&store, 1001001, 1001999, Lang::De).unwrap();
        assert_eq!((gen.words[0].strong, gen.words[0].morph.as_deref()), (Some(7225), Some("HR/Ncfsa")));
        // אֱלֹהִים is repeated throughout Genesis 1.
        assert!(gen.repetitions.iter().any(|r| r.testament == "OT" && r.strong == 430 && r.count > 20));
        let ps = original_text_in(&store, 19119000, 19119999, Lang::De).unwrap();
        assert!(ps.words.len() <= MAX_ORIG_WORDS);
    }
}
