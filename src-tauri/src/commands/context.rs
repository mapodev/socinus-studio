//! Context rail (FEATURES L45, B10, B12, B14, D6): everything the Socinian sources say about one
//! verse, in one call, so the reader's sidebar can follow the selection without clicks.
//!
//! - `context_for_verse`: work passages citing the verse (reference index `ref_verse`, first
//!   `FIRST_EXCERPTS` excerpts of at most `EXCERPT_CHARS` UTF-16 units, plus total and paging via
//!   `context_passages`), the Racovian NT notes of the verse, Racovian Catechism questions whose
//!   question/answer cites the verse, dispute-dossier links and the cross-reference count.
//! - `context_heat`: per local verse of a chapter the number of citing works (heat marks).
//!
//! Data findings (build 2026-12):
//! - The reference index covers DE and EN work editions only; other UI languages fall back to
//!   English and the result says so (`langFallback`).
//! - The catechism has no question/answer markup (`block.role`, `qa_no` are a pipeline task);
//!   questions and answers alternate as plain paragraphs, the question ending in "?". A citation
//!   is attributed to the nearest preceding question paragraph of its section.
//! - The 63 dispute dossiers ("Streitstellen", Socinus Bible ADR 0085/0100): their index (canon
//!   range, title, question in DE/EN/PL — the app's own short texts, not work text) is bundled
//!   as `data/dossiers.json` (`scripts/import-dossiers.mjs`); the full texts live in the optional
//!   `dossiers.szdb` and are served one at a time by `commands/dossier.rs` (ADR 0002).
//!
//! Content protection: work text leaves only as short, bounded pieces after the read throttle
//! (`ReadKind::Excerpt`) passed: the rail charges each excerpt once per `guard::PREVIEW_RECHARGE`
//! (`check_read_seen`), the MCP and dossier ranges on every call (`check_read`); the charge runs
//! after the library connection went back to the pool. The Racovian NT notes are free since
//! 2026-12-14; no call returns more than `MAX_PAGE` excerpts.

use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, OnceLock};

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::commands::bible::{locate_version, version_id};
use crate::commands::guide::{indexed_langs_in, make_excerpt, ref_detail, Excerpt};
use crate::commands::library::REF_MIN_CONFIDENCE;
use crate::commands::reader::NOTE_LETTERS;
use crate::commands::blocking;
use crate::content::{ContentStore, Db, Result};
use crate::guard::{self, ReadKind};
use crate::AppState;

/// Excerpts delivered with the first answer (FEATURES D3: 3 × 300 characters).
pub const FIRST_EXCERPTS: usize = 3;
/// Length of an excerpt around the reference (UTF-16 units).
pub const EXCERPT_CHARS: usize = 300;
/// Maximum excerpts per paging call.
pub const MAX_PAGE: usize = 10;
/// Catechism questions per answer.
pub const MAX_QUESTIONS: usize = 4;
/// Length of a catechism question (UTF-16 units).
pub const QUESTION_CHARS: usize = 220;
/// RNT notes per verse (the densest verse has fewer).
pub const MAX_RNT_NOTES: usize = 12;
/// How far back a question is searched before the citing block.
const QUESTION_LOOKBACK: i64 = 8;
/// Slug of the Racovian Catechism in all languages.
pub const CATECHISM_SLUG: &str = "rakower-katechismus";
const RNT: &str = "RNT1630";
/// Top-level sections written by the modern editors (preface, afterword, series list): their
/// passages summarise rather than speak for the Socinians and are ranked last.
const EDITORIAL_SLUGS: [&str; 7] = ["vorwort", "preface", "schlusswort", "afterword", "weitere-buecher", "zu-dieser-ausgabe", "on-this-edition"];

// ---------------------------------------------------------------------------------------------
// Language

/// Languages with work passages in the reference index (process-wide; the content is fixed).
pub(crate) fn indexed_langs(store: &ContentStore) -> Result<&'static [String]> {
    static LANGS: OnceLock<Vec<String>> = OnceLock::new();
    if let Some(l) = LANGS.get() {
        return Ok(l);
    }
    let langs = indexed_langs_in(store)?;
    Ok(LANGS.get_or_init(|| langs))
}

/// Index language for a UI language: itself if indexed, else English, else the first indexed one.
pub fn resolve_lang(indexed: &[String], wanted: &str) -> String {
    if indexed.iter().any(|l| l == wanted) {
        return wanted.to_string();
    }
    if indexed.iter().any(|l| l == "en") {
        return "en".into();
    }
    indexed.first().cloned().unwrap_or_else(|| wanted.to_string())
}

// ---------------------------------------------------------------------------------------------
// Work passages

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ContextHit {
    pub ref_id: i64,
    pub work_id: i64,
    pub work_title: String,
    pub work_author: Option<String>,
    pub work_lang: String,
    pub section_id: i64,
    pub section_title: String,
    pub block_id: i64,
    pub in_footnote: bool,
    /// The work cites exactly this verse (not a range containing it).
    pub exact: bool,
    /// In the editors' preface or afterword, not in the work itself.
    pub editorial: bool,
    pub raw: String,
    pub excerpt: Excerpt,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ContextPassages {
    /// All citing passages (one per block or footnote), catechism excluded.
    pub total: u32,
    /// Distinct works among them.
    pub works: u32,
    pub hits: Vec<ContextHit>,
}

/// Light data of a citing reference, enough to order and group without loading text.
#[derive(Debug, Clone)]
pub(crate) struct Cite {
    pub(crate) ref_id: i64,
    pub(crate) exact: bool,
    pub(crate) work_id: i64,
    pub(crate) slug: String,
    pub(crate) width: i64,
    pub(crate) host_kind: String,
    pub(crate) host_id: i64,
    pub(crate) char_start: i64,
    pub(crate) block_id: i64,
    pub(crate) block_ordinal: i64,
    pub(crate) section_id: i64,
    pub(crate) section_ordinal: i64,
    pub(crate) section_title: String,
    pub(crate) editorial: bool,
}

fn cites(c: &Connection, canon_id: i64, lang: &str) -> Result<Vec<Cite>> {
    cites_range(c, canon_id, canon_id, lang)
}

/// Citing references of any verse in `from..=to` (each reference once).
pub(crate) fn cites_range(c: &Connection, from: i64, to: i64, lang: &str) -> Result<Vec<Cite>> {
    let mut stmt = c.prepare_cached(
        "SELECT rv.ref_id, rv.exact, r.work_id, w.slug, r.canon_to - r.canon_from, r.host_kind, r.host_id, r.char_start,
                b.id, b.ordinal, s.id, s.ordinal, s.title, s.slug, p.slug, pp.slug
           FROM ref_verse rv
           JOIN ref r ON r.id = rv.ref_id
           JOIN work w ON w.id = r.work_id
           LEFT JOIN footnote f ON r.host_kind = 'footnote' AND f.id = r.host_id
           JOIN block b ON b.id = CASE r.host_kind WHEN 'footnote' THEN f.block_id ELSE r.host_id END
           JOIN section s ON s.id = b.section_id
           LEFT JOIN section p ON p.id = s.parent_id
           LEFT JOIN section pp ON pp.id = p.parent_id
          WHERE rv.canon_id BETWEEN ?1 AND ?4 AND rv.lang = ?2 AND rv.source = 'work' AND r.confidence >= ?3",
    )?;
    let mut seen = HashSet::new();
    let rows = stmt.query_map(params![from, lang, REF_MIN_CONFIDENCE, to], |r| {
        Ok(Cite {
            ref_id: r.get(0)?,
            exact: r.get::<_, i64>(1)? == 1,
            work_id: r.get(2)?,
            slug: r.get(3)?,
            width: r.get(4)?,
            host_kind: r.get(5)?,
            host_id: r.get(6)?,
            char_start: r.get(7)?,
            block_id: r.get(8)?,
            block_ordinal: r.get(9)?,
            section_id: r.get(10)?,
            section_ordinal: r.get(11)?,
            section_title: r.get::<_, Option<String>>(12)?.unwrap_or_default(),
            editorial: [r.get::<_, Option<String>>(13)?, r.get(14)?, r.get(15)?]
                .iter()
                .flatten()
                .any(|slug| EDITORIAL_SLUGS.contains(&slug.as_str())),
        })
    })?;
    let mut out = rows.collect::<std::result::Result<Vec<_>, _>>()?;
    out.retain(|c| seen.insert(c.ref_id));
    Ok(out)
}

/// Orders citing passages for the rail: one passage per host (block or footnote); the works'
/// own text before the editors' prefaces; exact citations before ranges; then round-robin over works, the works discussing the verse most first, so the
/// first three excerpts come from three different works where possible.
pub(crate) fn rank_passages(mut list: Vec<Cite>) -> Vec<Cite> {
    let in_work = |c: &Cite| (c.editorial, !c.exact, c.host_kind == "footnote", c.width, c.section_ordinal, c.block_ordinal, c.char_start);
    list.sort_by(|a, b| (a.work_id, in_work(a)).cmp(&(b.work_id, in_work(b))));
    let mut hosts = HashSet::new();
    list.retain(|c| hosts.insert((c.host_kind.clone(), c.host_id)));
    let mut per_work: HashMap<i64, usize> = HashMap::new();
    for c in &list {
        *per_work.entry(c.work_id).or_default() += 1;
    }
    let mut rank: HashMap<i64, usize> = HashMap::new();
    let mut keyed: Vec<((bool, bool, usize, std::cmp::Reverse<usize>, i64), Cite)> = list
        .into_iter()
        .map(|c| {
            let r = rank.entry(c.work_id).or_default();
            let key = (c.editorial, !c.exact, *r, std::cmp::Reverse(per_work[&c.work_id]), c.work_id);
            *r += 1;
            (key, c)
        })
        .collect();
    keyed.sort_by(|a, b| a.0.cmp(&b.0));
    keyed.into_iter().map(|(_, c)| c).collect()
}

pub(crate) fn hits_for(c: &Connection, page: &[Cite]) -> Result<Vec<ContextHit>> {
    let mut out = Vec::with_capacity(page.len());
    for cite in page {
        let Some(d) = ref_detail(c, cite.ref_id)? else { continue };
        let text = guard::block_text(&d.host_json);
        out.push(ContextHit {
            ref_id: cite.ref_id,
            work_id: d.work_id,
            work_title: d.work_title,
            work_author: d.work_author,
            work_lang: d.work_lang,
            section_id: d.section_id,
            section_title: d.section_title,
            block_id: d.block_id,
            in_footnote: d.host_kind == "footnote",
            exact: cite.exact,
            editorial: cite.editorial,
            raw: d.raw,
            excerpt: make_excerpt(&text, d.char_start.max(0) as usize, d.char_end.max(0) as usize, EXCERPT_CHARS),
        });
    }
    Ok(out)
}

/// Work text read inside a library connection and not yet charged. The read throttle locks, reads
/// and writes its state file, so it is charged once the connection is back in the pool; nothing
/// leaves before the charge passed.
#[must_use]
pub(crate) struct Unpaid<T> {
    value: T,
    /// One key per excerpt (`cite:<ref id>`, `question:<block id>`).
    excerpts: Vec<String>,
}

impl<T> Unpaid<T> {
    /// Charges every excerpt on every call (MCP server, dossier pages).
    pub(crate) fn charge(self) -> Result<T> {
        if !self.excerpts.is_empty() {
            guard::check_read(ReadKind::Excerpt, self.excerpts.len() as u32)?;
        }
        Ok(self.value)
    }

    /// Charges each excerpt once per `guard::PREVIEW_RECHARGE`: the rail shows the same verse again
    /// whenever the selection steps back over it, which reads nothing new.
    pub(crate) fn charge_new(self) -> Result<T> {
        if !self.excerpts.is_empty() {
            guard::check_read_seen(ReadKind::Excerpt, &self.excerpts)?;
        }
        Ok(self.value)
    }

    fn and<U>(self, other: Unpaid<U>) -> Unpaid<(T, U)> {
        let mut excerpts = self.excerpts;
        excerpts.extend(other.excerpts);
        Unpaid { value: (self.value, other.value), excerpts }
    }
}

fn passages_page(c: &Connection, ranked: &[Cite], offset: usize, limit: usize) -> Result<Unpaid<ContextPassages>> {
    let works: HashSet<i64> = ranked.iter().map(|c| c.work_id).collect();
    let page: Vec<Cite> = ranked.iter().skip(offset).take(limit.min(MAX_PAGE)).cloned().collect();
    let excerpts = page.iter().map(|c| format!("cite:{}", c.ref_id)).collect();
    let value = ContextPassages { total: ranked.len() as u32, works: works.len() as u32, hits: hits_for(c, &page)? };
    Ok(Unpaid { value, excerpts })
}

/// Further work passages for the verse ("more"), in rail order.
pub fn passages_in(store: &ContentStore, canon_id: i64, lang: &str, offset: usize, limit: usize) -> Result<ContextPassages> {
    store
        .with(Db::Library, |c| {
            let ranked = rank_passages(cites(c, canon_id, lang)?.into_iter().filter(|c| c.slug != CATECHISM_SLUG).collect());
            passages_page(c, &ranked, offset, limit)
        })?
        .charge_new()
}

/// Work passages citing any verse of `from..=to` (catechism excluded), in rail order; used by the
/// MCP server, which answers for ranges as well as single verses.
pub fn range_passages_in(store: &ContentStore, from: i64, to: i64, lang: &str, offset: usize, limit: usize) -> Result<ContextPassages> {
    store
        .with(Db::Library, |c| {
            let ranked = rank_passages(cites_range(c, from.min(to), from.max(to), lang)?.into_iter().filter(|c| c.slug != CATECHISM_SLUG).collect());
            passages_page(c, &ranked, offset, limit)
        })?
        .charge()
}

/// Racovian Catechism questions citing any verse of `from..=to` (at most `MAX_QUESTIONS`).
pub fn catechism_range_in(store: &ContentStore, from: i64, to: i64, lang: &str) -> Result<CatechismRefs> {
    store
        .with(Db::Library, |c| {
            let cat = cites_range(c, from.min(to), from.max(to), lang)?.into_iter().filter(|c| c.slug == CATECHISM_SLUG).collect();
            catechism_in(c, cat)
        })?
        .charge()
}

#[tauri::command]
pub async fn context_passages(state: State<'_, AppState>, canon_id: i64, lang: String, offset: u32, limit: u32) -> Result<ContextPassages> {
    let store = state.store()?;
    blocking(move || passages_in(&store, canon_id, &lang, offset as usize, limit as usize)).await
}

// ---------------------------------------------------------------------------------------------
// Racovian Catechism

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CatechismQuestion {
    pub work_id: i64,
    pub section_id: i64,
    pub section_title: String,
    /// Block of the question (opening the work there shows question and answer).
    pub block_id: i64,
    /// The question, at most `QUESTION_CHARS` UTF-16 units; `None` if none was found before the citation.
    pub question: Option<Excerpt>,
    /// The verse is cited in the answer's footnote rather than in the text.
    pub in_footnote: bool,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CatechismRefs {
    pub total: u32,
    pub questions: Vec<CatechismQuestion>,
}

/// True for a paragraph that is a catechism question.
pub fn is_question(text: &str) -> bool {
    let t = text.trim_end();
    t.ends_with('?') || t.ends_with('？')
}

/// The nearest question paragraph at or before `ordinal` in the section (no heading in between).
pub(crate) fn question_before(c: &Connection, section_id: i64, ordinal: i64) -> Result<Option<(i64, String)>> {
    let mut stmt = c.prepare_cached(
        "SELECT id, type, json FROM block WHERE section_id = ?1 AND ordinal BETWEEN ?2 AND ?3 ORDER BY ordinal DESC",
    )?;
    let mut rows = stmt.query(params![section_id, ordinal - QUESTION_LOOKBACK, ordinal])?;
    while let Some(r) = rows.next()? {
        let kind: String = r.get(1)?;
        if kind == "h" {
            break;
        }
        if kind != "p" {
            continue;
        }
        let text = guard::block_text(&r.get::<_, String>(2)?);
        if is_question(&text) {
            return Ok(Some((r.get(0)?, text)));
        }
    }
    Ok(None)
}

fn catechism_in(c: &Connection, mut list: Vec<Cite>) -> Result<Unpaid<CatechismRefs>> {
    list.sort_by_key(|c| (c.section_ordinal, c.block_ordinal, c.host_kind == "footnote"));
    // Resolve each citation to its question block; several citations of one answer count once.
    let mut seen = HashSet::new();
    let mut found: Vec<(Cite, Option<(i64, String)>)> = Vec::new();
    for cite in list {
        let q = question_before(c, cite.section_id, cite.block_ordinal)?;
        let key = q.as_ref().map(|(id, _)| *id).unwrap_or(cite.block_id);
        if seen.insert(key) {
            found.push((cite, q));
        }
    }
    let total = found.len() as u32;
    found.truncate(MAX_QUESTIONS);
    let excerpts = found.iter().map(|(cite, q)| format!("question:{}", q.as_ref().map(|(id, _)| *id).unwrap_or(cite.block_id))).collect();
    let questions = found
        .into_iter()
        .map(|(cite, q)| CatechismQuestion {
            work_id: cite.work_id,
            section_id: cite.section_id,
            section_title: cite.section_title.clone(),
            block_id: q.as_ref().map(|(id, _)| *id).unwrap_or(cite.block_id),
            question: q.map(|(_, text)| make_excerpt(&text, 0, 0, QUESTION_CHARS)),
            in_footnote: cite.host_kind == "footnote",
        })
        .collect();
    Ok(Unpaid { value: CatechismRefs { total, questions }, excerpts })
}

// ---------------------------------------------------------------------------------------------
// Racovian NT notes

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RntNote {
    /// Local RNT verse ("1,1"), only when it differs from the canon verse.
    pub chapter: i64,
    pub verse: i64,
    pub letter: Option<String>,
    pub kind: String,
    pub text: String,
    pub refs_json: Option<String>,
    pub spans_json: Option<String>,
}

fn rnt_notes(c: &Connection, canon_id: i64) -> Result<Vec<RntNote>> {
    let Ok(vid) = version_id(c, RNT) else { return Ok(Vec::new()) };
    let mut stmt = c.prepare_cached(
        "SELECT DISTINCT local_book, local_chapter, local_verse FROM verse_map WHERE version_id = ?1 AND canon_id = ?2
         UNION SELECT local_book, local_chapter, local_verse FROM verse WHERE version_id = ?1 AND canon_id = ?2",
    )?;
    let locals: Vec<(i64, i64, i64)> =
        stmt.query_map(params![vid, canon_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<std::result::Result<_, _>>()?;
    let mut notes_stmt = c.prepare_cached(
        "SELECT ordinal, char_offset, kind, text, refs_json, spans_json FROM verse_note
          WHERE version_id = ?1 AND local_book = ?2 AND local_chapter = ?3 AND local_verse = ?4 ORDER BY ordinal",
    )?;
    let mut out = Vec::new();
    for (book, chapter, verse) in locals {
        let mut anchored = 0usize;
        let rows = notes_stmt.query_map(params![vid, book, chapter, verse], |r| {
            Ok((r.get::<_, Option<i64>>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?, r.get::<_, Option<String>>(4)?, r.get::<_, Option<String>>(5)?))
        })?;
        for row in rows {
            let (anchor, kind, text, refs_json, spans_json) = row?;
            let letter = anchor.map(|_| {
                let l = (NOTE_LETTERS[anchored % NOTE_LETTERS.len()] as char).to_string();
                anchored += 1;
                l
            });
            out.push(RntNote { chapter, verse, letter, kind, text, refs_json, spans_json });
        }
    }
    out.truncate(MAX_RNT_NOTES);
    Ok(out)
}

// ---------------------------------------------------------------------------------------------
// Dispute dossiers

#[derive(Deserialize, Serialize, Debug, Clone)]
pub struct Localized {
    pub de: String,
    pub en: String,
    pub pl: String,
}

impl Localized {
    fn get(&self, lang: &str) -> &str {
        match lang {
            "de" => &self.de,
            "pl" => &self.pl,
            _ => &self.en,
        }
    }
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
struct DossierEntry {
    id: String,
    group: String,
    canon_from: i64,
    canon_to: i64,
    label: Localized,
    title: Localized,
    question: Localized,
}

#[derive(Deserialize, Debug)]
struct DossierGroup {
    id: String,
    title: Localized,
}

#[derive(Deserialize, Debug)]
struct DossierIndex {
    groups: Vec<DossierGroup>,
    dossiers: Vec<DossierEntry>,
}

static DOSSIERS: LazyLock<DossierIndex> =
    LazyLock::new(|| serde_json::from_str(include_str!("../../data/dossiers.json")).expect("data/dossiers.json is valid"));

#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DossierLink {
    pub id: String,
    pub group_title: String,
    pub label: String,
    pub title: String,
    pub question: String,
    pub canon_from: i64,
    pub canon_to: i64,
}

/// Dossiers whose passage contains the verse, in the UI language (DE/EN/PL, else EN).
pub fn dossiers_for(canon_id: i64, ui_lang: &str) -> Vec<DossierLink> {
    dossiers_where(ui_lang, |d| d.canon_from <= canon_id && canon_id <= d.canon_to)
}

/// All dossiers in index order, in the UI language (DE/EN/PL, else EN).
pub fn all_dossiers(ui_lang: &str) -> Vec<DossierLink> {
    dossiers_where(ui_lang, |_| true)
}

fn dossiers_where(ui_lang: &str, keep: impl Fn(&DossierEntry) -> bool) -> Vec<DossierLink> {
    DOSSIERS
        .dossiers
        .iter()
        .filter(|d| keep(d))
        .map(|d| DossierLink {
            id: d.id.clone(),
            group_title: DOSSIERS.groups.iter().find(|g| g.id == d.group).map(|g| g.title.get(ui_lang).to_string()).unwrap_or_default(),
            label: d.label.get(ui_lang).to_string(),
            title: d.title.get(ui_lang).to_string(),
            question: d.question.get(ui_lang).to_string(),
            canon_from: d.canon_from,
            canon_to: d.canon_to,
        })
        .collect()
}

/// Number of dossiers (for tests and the about box).
pub fn dossier_count() -> usize {
    DOSSIERS.dossiers.len()
}

// ---------------------------------------------------------------------------------------------
// One call for the rail

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct VerseContext {
    pub canon_id: i64,
    /// Language of the work editions shown.
    pub lang: String,
    /// The UI language has no indexed editions; `lang` is the fallback.
    pub lang_fallback: bool,
    pub passages: ContextPassages,
    pub rnt_notes: Vec<RntNote>,
    pub catechism: CatechismRefs,
    pub dossiers: Vec<DossierLink>,
    pub xref_count: i64,
}

pub fn context_in(store: &ContentStore, canon_id: i64, ui_lang: &str) -> Result<VerseContext> {
    let lang = resolve_lang(indexed_langs(store)?, ui_lang);
    let (works, rnt_notes) = store.with(Db::Library, |c| {
        let (cat, rest): (Vec<Cite>, Vec<Cite>) = cites(c, canon_id, &lang)?.into_iter().partition(|c| c.slug == CATECHISM_SLUG);
        let works = passages_page(c, &rank_passages(rest), 0, FIRST_EXCERPTS)?.and(catechism_in(c, cat)?);
        // The Racovian NT notes belong to the free edition: no read charge.
        let notes = rnt_notes(c, canon_id)?;
        Ok((works, notes))
    })?;
    // One charge for passages and questions, outside the connection; a verse seen again is free.
    let (passages, catechism) = works.charge_new()?;
    let tsk: Vec<(i64, i64)> = store.with(Db::Bible, |c| {
        let mut s = c.prepare_cached("SELECT target_from, target_to FROM xref WHERE canon_id = ?1")?;
        let rows = s.query_map([canon_id], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
    })?;
    // Imported cross-reference modules count too, without targets TSK already lists (as in the panel).
    let extra = crate::modules::global().map_or(0, |mods| {
        let mut seen = tsk.clone();
        let mut n = 0i64;
        for x in crate::modules::query::xrefs_for(&mods, canon_id, 300) {
            if !seen.contains(&(x.target_from, x.target_to)) {
                seen.push((x.target_from, x.target_to));
                n += 1;
            }
        }
        n
    });
    let xref_count = tsk.len() as i64 + extra;
    Ok(VerseContext {
        canon_id,
        lang_fallback: lang != ui_lang,
        lang,
        passages,
        rnt_notes,
        catechism,
        dossiers: dossiers_for(canon_id, ui_lang),
        xref_count,
    })
}

#[tauri::command]
pub async fn context_for_verse(state: State<'_, AppState>, canon_id: i64, ui_lang: String) -> Result<VerseContext> {
    let store = state.store()?;
    blocking(move || context_in(&store, canon_id, &ui_lang)).await
}

// ---------------------------------------------------------------------------------------------
// Heat marks

#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HeatVerse {
    /// Local verse number of the version.
    pub verse: i64,
    /// Distinct works (across languages) citing the verse.
    pub works: u32,
    /// Citing passages in the best-indexed language.
    pub refs: u32,
}

/// Citation density per local verse of a chapter; verses without citations are left out.
pub fn heat_in(store: &ContentStore, version: &str, book: i64, chapter: i64) -> Result<Vec<HeatVerse>> {
    let verses: Vec<(i64, Vec<i64>)> = store.with(locate_version(version), |c| {
        let vid = version_id(c, version)?;
        let mut stmt = c.prepare_cached(
            "SELECT v.local_verse, v.canon_id,
                    (SELECT group_concat(m.canon_id) FROM verse_map m
                      WHERE m.version_id = v.version_id AND m.local_book = v.local_book
                        AND m.local_chapter = v.local_chapter AND m.local_verse = v.local_verse)
               FROM verse v WHERE v.version_id = ?1 AND v.local_book = ?2 AND v.local_chapter = ?3 ORDER BY v.local_verse",
        )?;
        let rows = stmt.query_map(params![vid, book, chapter], |r| {
            let verse: i64 = r.get(0)?;
            let canon: i64 = r.get(1)?;
            let mapped: Option<String> = r.get(2)?;
            let mut ids: Vec<i64> = mapped.unwrap_or_default().split(',').filter_map(|s| s.parse().ok()).collect();
            if ids.is_empty() {
                ids.push(canon);
            }
            Ok((verse, ids))
        })?;
        Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
    })?;
    let Some(lo) = verses.iter().flat_map(|v| v.1.iter()).min().copied() else { return Ok(Vec::new()) };
    let hi = verses.iter().flat_map(|v| v.1.iter()).max().copied().unwrap_or(lo);

    // canon → (work ids, refs per language)
    let per_canon: HashMap<i64, (HashSet<String>, HashMap<String, u32>)> = store.with(Db::Library, |c| {
        let mut stmt = c.prepare_cached(
            "SELECT rv.canon_id, rv.lang, w.slug FROM ref_verse rv
               JOIN ref r ON r.id = rv.ref_id JOIN work w ON w.id = r.work_id
              WHERE rv.canon_id BETWEEN ?1 AND ?2 AND rv.source = 'work' AND r.confidence >= ?3",
        )?;
        let mut map: HashMap<i64, (HashSet<String>, HashMap<String, u32>)> = HashMap::new();
        let mut rows = stmt.query(params![lo, hi, REF_MIN_CONFIDENCE])?;
        while let Some(r) = rows.next()? {
            let e = map.entry(r.get(0)?).or_default();
            *e.1.entry(r.get(1)?).or_default() += 1;
            e.0.insert(r.get(2)?);
        }
        Ok(map)
    })?;

    let mut out = Vec::new();
    for (verse, ids) in verses {
        let mut works: HashSet<&str> = HashSet::new();
        let mut refs: HashMap<&str, u32> = HashMap::new();
        for id in &ids {
            if let Some((w, r)) = per_canon.get(id) {
                works.extend(w.iter().map(String::as_str));
                for (lang, n) in r {
                    *refs.entry(lang.as_str()).or_default() += n;
                }
            }
        }
        if !works.is_empty() {
            out.push(HeatVerse { verse, works: works.len() as u32, refs: refs.values().copied().max().unwrap_or(0) });
        }
    }
    Ok(out)
}

#[tauri::command]
pub async fn context_heat(state: State<'_, AppState>, version: String, book: i64, chapter: i64) -> Result<Vec<HeatVerse>> {
    let store = state.store()?;
    blocking(move || heat_in(&store, &version, book, chapter)).await
}

#[cfg(test)]
mod unit_tests {
    use super::*;

    fn cite(ref_id: i64, work_id: i64, exact: bool, block: i64) -> Cite {
        Cite {
            ref_id,
            exact,
            work_id,
            slug: format!("w{work_id}"),
            width: if exact { 0 } else { 3 },
            host_kind: "block".into(),
            host_id: block,
            char_start: 0,
            block_id: block,
            block_ordinal: block,
            section_id: 1,
            section_ordinal: 1,
            section_title: String::new(),
            editorial: false,
        }
    }

    #[test]
    fn ranking_spreads_works_and_dedupes_hosts() {
        let list = vec![
            cite(1, 10, true, 1),
            cite(2, 10, true, 2),
            cite(3, 10, true, 3),
            cite(4, 10, true, 3), // same block as 3
            cite(5, 20, true, 7),
            cite(6, 30, false, 9),
            cite(7, 40, true, 11),
            cite(8, 40, true, 12),
            Cite { editorial: true, ..cite(9, 50, true, 20) },
        ];
        let ids: Vec<i64> = rank_passages(list).iter().map(|c| c.ref_id).collect();
        // First round: work 10 (3 passages), work 40 (2), work 20 (1); then their second passages;
        // ranges after exact citations, editors' prefaces last.
        assert_eq!(ids, vec![1, 7, 5, 2, 8, 3, 6, 9]);
    }

    #[test]
    fn language_fallback() {
        let idx = vec!["de".to_string(), "en".to_string()];
        assert_eq!(resolve_lang(&idx, "de"), "de");
        assert_eq!(resolve_lang(&idx, "pl"), "en");
        assert_eq!(resolve_lang(&["de".to_string()], "pl"), "de");
    }

    #[test]
    fn questions_end_with_a_question_mark() {
        assert!(is_question("Wie kann dies bewiesen werden? "));
        assert!(!is_question("Auf doppelte Weise."));
    }

    #[test]
    fn dossier_index_is_complete_and_localized() {
        assert_eq!(dossier_count(), 63);
        let john = dossiers_for(43001001, "de");
        assert_eq!(john.len(), 1);
        assert_eq!(john[0].id, "joh-1-1");
        assert_eq!(john[0].label, "Joh 1,1");
        let phil = dossiers_for(50002008, "pl");
        assert!(phil.iter().any(|d| d.id == "phil-2-6-11"), "{phil:?}");
        assert!(!phil[0].group_title.is_empty());
        assert!(dossiers_for(43003016, "en").is_empty());
    }

    fn unpaid(keys: &[&str]) -> Unpaid<()> {
        Unpaid { value: (), excerpts: keys.iter().map(|k| k.to_string()).collect() }
    }

    /// Stepping the selection back over a verse shows the same excerpts again: the rail charges
    /// them once (it used to charge on every verse change and reach the read pause quickly), the
    /// MCP and dossier ranges still on every call.
    #[test]
    fn rail_charges_each_excerpt_once_and_ranges_every_time() {
        let units = || guard::read_units_recorded(ReadKind::Excerpt);
        let start = units();
        unpaid(&["cite:1", "cite:2"]).and(unpaid(&["question:7"])).charge_new().unwrap();
        assert_eq!(units() - start, 3);
        unpaid(&["cite:1", "cite:2"]).and(unpaid(&["question:7"])).charge_new().unwrap();
        assert_eq!(units() - start, 3, "the same verse again is free");
        unpaid(&["cite:2", "cite:3"]).charge_new().unwrap();
        assert_eq!(units() - start, 4, "only the new excerpt is charged");
        unpaid(&["cite:1", "cite:2"]).charge().unwrap();
        assert_eq!(units() - start, 6);
        unpaid(&[]).charge_new().unwrap();
        unpaid(&[]).charge().unwrap();
        assert_eq!(units() - start, 6, "no text, no charge");
    }

    #[test]
    fn a_page_past_the_end_carries_no_excerpts() {
        let c = Connection::open_in_memory().unwrap();
        let ranked = rank_passages(vec![cite(1, 10, true, 1), cite(2, 20, true, 2)]);
        let page = passages_page(&c, &ranked, 5, 3).unwrap();
        assert!(page.excerpts.is_empty());
        assert_eq!((page.value.total, page.value.works, page.value.hits.len()), (2, 2, 0));
    }
}

#[cfg(all(test, has_material))]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::time::Instant;

    fn store() -> Option<ContentStore> {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../content");
        dir.join("library.szdb").exists().then(|| ContentStore::open(&dir).expect("open package"))
    }

    fn assert_bounded(ctx: &VerseContext) {
        assert!(ctx.passages.hits.len() <= FIRST_EXCERPTS);
        for h in &ctx.passages.hits {
            assert!(h.excerpt.text.encode_utf16().count() <= EXCERPT_CHARS);
        }
        for q in ctx.catechism.questions.iter().filter_map(|q| q.question.as_ref()) {
            assert!(q.text.encode_utf16().count() <= QUESTION_CHARS);
        }
    }

    #[test]
    fn john_1_1_has_socinians_rnt_notes_catechism_and_a_dossier() {
        let Some(store) = store() else { return };
        let ctx = context_in(&store, 43001001, "de").unwrap();
        assert_eq!(ctx.lang, "de");
        assert!(!ctx.lang_fallback);
        assert!(ctx.passages.total > 20, "{}", ctx.passages.total);
        assert_eq!(ctx.passages.hits.len(), FIRST_EXCERPTS);
        assert_bounded(&ctx);
        // Three different works first.
        let works: HashSet<i64> = ctx.passages.hits.iter().map(|h| h.work_id).collect();
        assert_eq!(works.len(), 3);
        assert!(ctx.passages.hits.iter().all(|h| !h.editorial));
        // The highlight is the reference itself.
        let h = &ctx.passages.hits[0];
        let u: Vec<u16> = h.excerpt.text.encode_utf16().collect();
        let marked = String::from_utf16_lossy(&u[h.excerpt.highlight_start as usize..h.excerpt.highlight_end as usize]);
        assert!(marked.contains('1'), "{marked}");
        assert!(!ctx.rnt_notes.is_empty());
        assert!(ctx.rnt_notes.iter().any(|n| n.letter.as_deref() == Some("a")));
        assert!(ctx.catechism.total >= 1);
        let q = ctx.catechism.questions[0].question.as_ref().expect("question found");
        assert!(is_question(&q.text) || q.cut_end, "{}", q.text);
        assert_eq!(ctx.dossiers.len(), 1);
        assert!(ctx.xref_count > 3);
    }

    #[test]
    fn john_8_58_and_phil_2_6_are_cited() {
        let Some(store) = store() else { return };
        for (canon, lang) in [(43008058, "de"), (43008058, "en"), (50002006, "de"), (50002006, "en")] {
            let ctx = context_in(&store, canon, lang).unwrap();
            assert!(ctx.passages.total > 0, "{canon} {lang}");
            assert!(!ctx.passages.hits.is_empty());
            assert!(ctx.passages.hits.iter().all(|h| h.work_lang == lang));
            assert!(!ctx.dossiers.is_empty(), "{canon} dossier");
            assert_bounded(&ctx);
        }
    }

    #[test]
    fn polish_falls_back_to_english_and_paging_continues() {
        let Some(store) = store() else { return };
        let ctx = context_in(&store, 43001001, "pl").unwrap();
        assert_eq!(ctx.lang, "en");
        assert!(ctx.lang_fallback);
        assert_eq!(ctx.dossiers[0].title, "Czy Słowo było jedynym Bogiem?");
        let next = passages_in(&store, 43001001, "en", FIRST_EXCERPTS, 50).unwrap();
        assert!(next.hits.len() <= MAX_PAGE);
        assert_eq!(next.total, ctx.passages.total);
        let first: HashSet<i64> = ctx.passages.hits.iter().map(|h| h.ref_id).collect();
        assert!(next.hits.iter().all(|h| !first.contains(&h.ref_id)));
    }

    #[test]
    fn uncited_verse_is_empty_but_answers() {
        let Some(store) = store() else { return };
        let ctx = context_in(&store, 13001001, "de").unwrap(); // 1 Chr 1:1
        assert_eq!(ctx.passages.total, 0);
        assert!(ctx.rnt_notes.is_empty());
        assert!(ctx.dossiers.is_empty());
    }

    #[test]
    fn heat_for_john_1_is_non_zero() {
        let Some(store) = store() else { return };
        for version in ["LUT1912", "KJV", "RNT1630"] {
            let heat = heat_in(&store, version, 43, 1).unwrap();
            assert!(heat.len() > 5, "{version}: {heat:?}");
            let v1 = heat.iter().find(|h| h.verse == 1).expect("verse 1");
            assert!(v1.works >= 10, "{version}: {v1:?}");
        }
        assert!(heat_in(&store, "RNT1630", 1, 1).unwrap().is_empty(), "no OT in the RNT");
    }

    #[test]
    fn warm_calls_stay_within_budget() {
        let Some(store) = store() else { return };
        let _ = context_in(&store, 43001001, "de").unwrap();
        let _ = heat_in(&store, "LUT1912", 43, 1).unwrap();
        let mut ctx_ms = Vec::new();
        let mut heat_ms = Vec::new();
        for _ in 0..5 {
            let t = Instant::now();
            context_in(&store, 43001001, "de").unwrap();
            ctx_ms.push(t.elapsed().as_secs_f64() * 1000.0);
            let t = Instant::now();
            heat_in(&store, "LUT1912", 43, 1).unwrap();
            heat_ms.push(t.elapsed().as_secs_f64() * 1000.0);
        }
        ctx_ms.sort_by(f64::total_cmp);
        heat_ms.sort_by(f64::total_cmp);
        eprintln!("context John 1:1 median {:.1} ms, heat John 1 median {:.1} ms", ctx_ms[2], heat_ms[2]);
        // Budget (FEATURES L45): 60 ms warm, already met by debug builds.
        let limit = 60.0 * crate::budget::timing_scale();
        assert!(ctx_ms[2] < limit, "{ctx_ms:?}");
        assert!(heat_ms[2] < limit, "{heat_ms:?}");
    }
}
