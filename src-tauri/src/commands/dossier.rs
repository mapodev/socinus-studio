//! Dispute dossiers ("Streitstellen", Socinus Bible ADR 0085/0100) in full (FEATURES D6, B09
//! light, N01, N02; decision record `docs/adr/0002-dispute-dossiers.md`).
//!
//! Two layers:
//! - The **index** (id, canon range, label, title, one-sentence question in DE/EN/PL) is link text,
//!   bundled as `data/dossiers.json` and read by `commands::context` (rail, menus, badges, MCP).
//! - The **full texts** (both readings with their typed arguments, key-term notes, text note,
//!   history of interpretation, compare passages, related dossiers) are Marcin's own writing and
//!   ship encrypted in the optional package `dossiers.szdb`, built by `studio-pack --dossiers`
//!   with [`build`]. They leave Rust only through the commands below, one dossier per call, each
//!   distinct dossier counted by its own read throttle (`guard::check_dossier`: 20 per hour, 60
//!   per day).
//!
//! Work passages for a dossier or a rebuttal verse come from the reference index in pages of
//! [`PASSAGES_PER_PAGE`] excerpts of at most `context::EXCERPT_CHARS` UTF-16 units (FEATURES D3:
//! three excerpts, more only on request), each page through `guard::check_read(Excerpt, n)`.
//!
//! The rebuttal builder ([`rebuttal_build`]) answers a list of passages in one call: per passage
//! the dossier (Socinian summary plus at most [`REBUTTAL_ARGUMENTS`] arguments and the received
//! reading's summary), key original-language terms and the passage in free editions. The dossier
//! text of one rebuttal is capped at [`REBUTTAL_DOSSIER_CHARS`] (the per-action total of export
//! rule v2) and the passages at `guard::MAX_FRAMES`; beyond the cap a dossier is given as link only.
//!
//! Note documents never store dossier text: a rebuttal saved as a note holds `dossierEmbed` nodes
//! (dossier id + language; `user::doc` strips any text), resolved by [`dossier_embeds`] for
//! display (read throttle) and for Markdown/PDF export (30,000 characters per action and the
//! dossier export pot, `guard::check_dossier_export`). Study packs (`.sstudy`) carry the reference
//! only.
//!
//! "Check my document" ([`check::dossier_check`], FEATURES N02/B11) lists the disputed passages a
//! document cites with index data, key-term identities and edition differences only (no text).

pub mod check;

use std::collections::HashMap;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::commands::bible::{is_free_bible, locate_version, version_id};
use crate::commands::context::{self, indexed_langs, resolve_lang, ContextPassages, DossierLink, Localized};
use crate::commands::guide::{keywords_in, passage_text_in, ref_detail, PassageText};
use crate::commands::wordstudy::text::{lang_of, LText, WordText};
use crate::commands::blocking;
use crate::content::{ContentError, ContentStore, Db, Result};
use crate::guard;
use crate::AppState;

/// Format of the tables in `dossiers.szdb`.
pub const FORMAT_VERSION: &str = "1";
/// Work excerpts per page (FEATURES D3).
pub const PASSAGES_PER_PAGE: usize = 3;
/// Socinian arguments per dossier in a rebuttal (the dossier page shows all).
pub const REBUTTAL_ARGUMENTS: usize = 3;
/// Dossier characters per rebuttal (= export rule v2 total per action).
pub const REBUTTAL_DOSSIER_CHARS: usize = guard::TOTAL_CHAR_LIMIT;
/// Passages per rebuttal (= export rule v2 frames per action).
pub const REBUTTAL_MAX_PASSAGES: usize = guard::MAX_FRAMES;
/// Verses per passage shown in the editions.
pub const RENDERING_VERSES: i64 = 3;
/// Free editions per rebuttal.
pub const RENDERING_VERSIONS: usize = 6;
/// Key terms per rebuttal passage without a dossier.
pub const KEYWORDS_WITHOUT_DOSSIER: usize = 4;
const ARGUMENT_KINDS: [&str; 4] = ["grammar", "context", "parallel", "text"];
const LANGS: [&str; 3] = ["de", "en", "pl"];

// ---------------------------------------------------------------------------------------------
// Source (output of `scripts/import-dossiers.mjs --full`)

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SourceArgument {
    pub kind: String,
    pub text: Localized,
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SourceReading {
    pub summary: Localized,
    pub arguments: Vec<SourceArgument>,
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SourceTerm {
    pub testament: String,
    pub strong: i64,
    pub note: Localized,
}

#[derive(Deserialize, Serialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Range {
    pub canon_from: i64,
    pub canon_to: i64,
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SourceDossier {
    pub id: String,
    pub group: String,
    pub canon_from: i64,
    pub canon_to: i64,
    pub focus: i64,
    pub label: Localized,
    pub title: Localized,
    pub question: Localized,
    pub key_terms: Vec<SourceTerm>,
    pub text_note: Option<Localized>,
    pub common: SourceReading,
    pub socinian: SourceReading,
    pub background: Option<Localized>,
    #[serde(default)]
    pub compare: Vec<Range>,
    #[serde(default)]
    pub related: Vec<String>,
}

#[derive(Deserialize, Debug)]
pub struct SourceGroup {
    pub id: String,
    pub title: Localized,
}

#[derive(Deserialize, Debug)]
pub struct Source {
    pub source: String,
    pub groups: Vec<SourceGroup>,
    pub dossiers: Vec<SourceDossier>,
}

// ---------------------------------------------------------------------------------------------
// One dossier in one language (stored as JSON per language, returned to the UI)

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Argument {
    /// `grammar`, `context`, `parallel` or `text`.
    pub kind: String,
    pub text: String,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Reading {
    pub summary: String,
    pub arguments: Vec<Argument>,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct KeyTerm {
    /// `OT` or `NT`.
    pub testament: String,
    pub strong: i64,
    /// Why the word matters here (dossier text).
    pub note: String,
    /// Lexicon data (free), filled when read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lemma: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub translit: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none", skip_deserializing)]
    pub gloss: Option<LText>,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Dossier {
    pub id: String,
    pub group: String,
    pub group_title: String,
    pub lang: String,
    pub label: String,
    pub canon_from: i64,
    pub canon_to: i64,
    /// Verse whose original text the dossier discusses.
    pub focus: i64,
    pub title: String,
    pub question: String,
    pub key_terms: Vec<KeyTerm>,
    pub text_note: Option<String>,
    /// The received (majority) reading.
    pub common: Reading,
    /// The Socinian reading.
    pub socinian: Reading,
    /// History of interpretation.
    pub background: Option<String>,
    pub compare: Vec<Range>,
    pub related: Vec<String>,
}

impl Dossier {
    /// Characters of the dossier's own text (counted against rebuttal budgets).
    pub fn chars(&self) -> usize {
        let reading = |r: &Reading| r.summary.chars().count() + r.arguments.iter().map(|a| a.text.chars().count()).sum::<usize>();
        self.title.chars().count()
            + self.question.chars().count()
            + self.key_terms.iter().map(|k| k.note.chars().count()).sum::<usize>()
            + self.text_note.as_deref().map_or(0, |t| t.chars().count())
            + reading(&self.common)
            + reading(&self.socinian)
            + self.background.as_deref().map_or(0, |t| t.chars().count())
    }
}

fn pick(l: &Localized, lang: &str) -> String {
    match lang {
        "de" => l.de.clone(),
        "pl" => l.pl.clone(),
        _ => l.en.clone(),
    }
}

fn localize(d: &SourceDossier, group_title: &Localized, lang: &str) -> Dossier {
    let reading = |r: &SourceReading| Reading {
        summary: pick(&r.summary, lang),
        arguments: r.arguments.iter().map(|a| Argument { kind: a.kind.clone(), text: pick(&a.text, lang) }).collect(),
    };
    Dossier {
        id: d.id.clone(),
        group: d.group.clone(),
        group_title: pick(group_title, lang),
        lang: lang.to_string(),
        label: pick(&d.label, lang),
        canon_from: d.canon_from,
        canon_to: d.canon_to,
        focus: d.focus,
        title: pick(&d.title, lang),
        question: pick(&d.question, lang),
        key_terms: d
            .key_terms
            .iter()
            .map(|k| KeyTerm { testament: k.testament.clone(), strong: k.strong, note: pick(&k.note, lang), lemma: None, translit: None, gloss: None })
            .collect(),
        text_note: d.text_note.as_ref().map(|t| pick(t, lang)),
        common: reading(&d.common),
        socinian: reading(&d.socinian),
        background: d.background.as_ref().map(|t| pick(t, lang)),
        compare: d.compare.clone(),
        related: d.related.clone(),
    }
}

// ---------------------------------------------------------------------------------------------
// Package build (studio-pack)

/// What [`build`] wrote.
#[derive(Debug, PartialEq, Eq)]
pub struct BuildReport {
    pub dossiers: usize,
    pub groups: usize,
    pub chars_per_lang: Vec<(&'static str, usize)>,
}

fn valid_range(from: i64, to: i64) -> bool {
    from >= 1_001_001 && to >= from && to <= 66_999_999
}

/// Checks the source before anything is written; the first problem is the error.
pub fn validate(src: &Source) -> std::result::Result<(), String> {
    let mut seen = HashMap::new();
    for (i, d) in src.dossiers.iter().enumerate() {
        if d.id.is_empty() || !d.id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
            return Err(format!("dossier {i}: invalid id {:?}", d.id));
        }
        if seen.insert(d.id.as_str(), i).is_some() {
            return Err(format!("dossier {}: duplicate id", d.id));
        }
        if !src.groups.iter().any(|g| g.id == d.group) {
            return Err(format!("dossier {}: unknown group {}", d.id, d.group));
        }
        if !valid_range(d.canon_from, d.canon_to) || d.focus < d.canon_from || d.focus > d.canon_to {
            return Err(format!("dossier {}: invalid canon range", d.id));
        }
        for r in [&d.common, &d.socinian] {
            if r.arguments.is_empty() || r.arguments.len() > 6 {
                return Err(format!("dossier {}: {} arguments (1–6 expected)", d.id, r.arguments.len()));
            }
            if let Some(a) = r.arguments.iter().find(|a| !ARGUMENT_KINDS.contains(&a.kind.as_str())) {
                return Err(format!("dossier {}: unknown argument kind {}", d.id, a.kind));
            }
        }
        if let Some(k) = d.key_terms.iter().find(|k| !matches!(k.testament.as_str(), "OT" | "NT") || k.strong <= 0) {
            return Err(format!("dossier {}: invalid key term {} {}", d.id, k.testament, k.strong));
        }
        if d.compare.iter().any(|r| !valid_range(r.canon_from, r.canon_to)) {
            return Err(format!("dossier {}: invalid compare range", d.id));
        }
        for lang in LANGS {
            let texts = [&d.label, &d.title, &d.question, &d.common.summary, &d.socinian.summary];
            if texts.iter().any(|l| pick(l, lang).trim().is_empty()) {
                return Err(format!("dossier {}: empty text in {lang}", d.id));
            }
        }
    }
    for d in &src.dossiers {
        if let Some(r) = d.related.iter().find(|r| !seen.contains_key(r.as_str())) {
            return Err(format!("dossier {}: unknown related dossier {r}", d.id));
        }
    }
    Ok(())
}

/// Writes the dossier tables into an open (encrypted) package; `meta` must exist.
pub fn build(conn: &Connection, src: &Source) -> std::result::Result<BuildReport, String> {
    validate(src)?;
    let sql = |e: rusqlite::Error| e.to_string();
    conn.execute_batch(
        "CREATE TABLE dossier (
           id         TEXT PRIMARY KEY,
           ord        INTEGER NOT NULL,
           grp        TEXT NOT NULL,
           canon_from INTEGER NOT NULL,
           canon_to   INTEGER NOT NULL,
           focus      INTEGER NOT NULL) WITHOUT ROWID;
         CREATE INDEX dossier_range_idx ON dossier (canon_from, canon_to);
         CREATE TABLE dossier_doc (
           id    TEXT NOT NULL,
           lang  TEXT NOT NULL CHECK (lang IN ('de', 'en', 'pl')),
           chars INTEGER NOT NULL,
           json  TEXT NOT NULL,
           PRIMARY KEY (id, lang)) WITHOUT ROWID;",
    )
    .map_err(sql)?;
    let mut totals: Vec<(&'static str, usize)> = LANGS.iter().map(|l| (*l, 0)).collect();
    for (ord, d) in src.dossiers.iter().enumerate() {
        conn.execute(
            "INSERT INTO dossier (id, ord, grp, canon_from, canon_to, focus) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![d.id, ord as i64, d.group, d.canon_from, d.canon_to, d.focus],
        )
        .map_err(sql)?;
        let group = &src.groups.iter().find(|g| g.id == d.group).expect("validated").title;
        for (i, lang) in LANGS.iter().enumerate() {
            let doc = localize(d, group, lang);
            let chars = doc.chars();
            totals[i].1 += chars;
            let json = serde_json::to_string(&doc).map_err(|e| e.to_string())?;
            conn.execute("INSERT INTO dossier_doc (id, lang, chars, json) VALUES (?1, ?2, ?3, ?4)", params![d.id, lang, chars as i64, json])
                .map_err(sql)?;
        }
    }
    for (k, v) in [("dossier_source", src.source.clone()), ("dossier_format", FORMAT_VERSION.to_string()), ("dossier_count", src.dossiers.len().to_string())] {
        conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)", params![k, v]).map_err(sql)?;
    }
    Ok(BuildReport { dossiers: src.dossiers.len(), groups: src.groups.len(), chars_per_lang: totals })
}

// ---------------------------------------------------------------------------------------------
// Reading

fn ui_code(ui_lang: &str) -> &'static str {
    match ui_lang {
        "de" => "de",
        "pl" => "pl",
        _ => "en",
    }
}

/// One dossier in one language from the package connection; `None` for an unknown id.
pub fn doc_in(c: &Connection, id: &str, ui_lang: &str) -> Result<Option<Dossier>> {
    let json: Option<String> = c
        .query_row("SELECT json FROM dossier_doc WHERE id = ?1 AND lang = ?2", params![id, ui_code(ui_lang)], |r| r.get(0))
        .optional()?;
    json.map(|j| serde_json::from_str(&j).map_err(|e| ContentError::Other(format!("dossier {id}: {e}")))).transpose()
}

/// Fills lemma, transliteration and gloss of the key terms (free lexicon data).
fn enrich_terms(store: &ContentStore, terms: &mut [KeyTerm], ui_lang: &str) -> Result<()> {
    if terms.is_empty() {
        return Ok(());
    }
    store.with(Db::Bible, |c| {
        let mut entry = c.prepare_cached("SELECT lemma, translit FROM strong WHERE testament = ?1 AND number = ?2")?;
        let mut words = WordText::new(c, lang_of(ui_lang));
        for t in terms.iter_mut() {
            let (lemma, translit) = entry.query_row(params![t.testament, t.strong], |r| Ok((r.get(0)?, r.get(1)?))).optional()?.unwrap_or((None, None));
            t.lemma = lemma;
            t.translit = translit;
            t.gloss = words.strong_gloss(&t.testament, t.strong)?;
        }
        Ok(())
    })
}

/// Dossier page: the dossier with lexicon data for its key terms and the index entries of its
/// related dossiers. Counted by the read throttle.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DossierPage {
    pub dossier: Dossier,
    pub related: Vec<DossierLink>,
}

pub fn page_in(store: &ContentStore, id: &str, ui_lang: &str) -> Result<DossierPage> {
    if !store.has(Db::Dossiers) {
        return Err(ContentError::NotLoaded(Db::Dossiers.file_name()));
    }
    let mut dossier = store.with(Db::Dossiers, |c| doc_in(c, id, ui_lang))?.ok_or_else(|| ContentError::Other(format!("no dossier {id}")))?;
    guard::check_dossier(id, ui_code(ui_lang))?;
    enrich_terms(store, &mut dossier.key_terms, ui_lang)?;
    let index = context::all_dossiers(ui_lang);
    let related = dossier.related.iter().filter_map(|r| index.iter().find(|d| &d.id == r)).map(clone_link).collect();
    Ok(DossierPage { dossier, related })
}

fn clone_link(d: &DossierLink) -> DossierLink {
    DossierLink {
        id: d.id.clone(),
        group_title: d.group_title.clone(),
        label: d.label.clone(),
        title: d.title.clone(),
        question: d.question.clone(),
        canon_from: d.canon_from,
        canon_to: d.canon_to,
    }
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DossierStatus {
    /// The full texts (`dossiers.szdb`) are installed.
    pub full: bool,
    /// Dossiers in the index.
    pub count: usize,
}

#[tauri::command]
pub async fn dossier_status(state: State<'_, AppState>) -> Result<DossierStatus> {
    let full = state.store().map(|s| s.has(Db::Dossiers)).unwrap_or(false);
    // The first count parses the embedded dossier catalogue: on the blocking pool.
    blocking(move || Ok(DossierStatus { full, count: context::dossier_count() })).await
}

#[tauri::command]
pub async fn dossier_get(state: State<'_, AppState>, id: String, ui_lang: String) -> Result<DossierPage> {
    let store = state.store()?;
    blocking(move || page_in(&store, &id, &ui_lang)).await
}

// ---------------------------------------------------------------------------------------------
// Work passages (D3)

/// Reference to the excerpt shown for a hit, as a note anchor (`user::Anchor::Work`, character
/// offsets in the block text): a rebuttal document stores this, never the text.
#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkAnchor {
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub work_slug: String,
    pub lang: String,
    pub block_id: i64,
    pub char_start: i64,
    pub char_end: i64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PassagePage {
    /// Language of the work editions (UI language or its fallback).
    pub lang: String,
    pub lang_fallback: bool,
    pub offset: u32,
    pub passages: ContextPassages,
    /// Per hit the anchor of its excerpt; `None` for citations in footnotes (no block range).
    pub anchors: Vec<Option<WorkAnchor>>,
}

/// Character range `[start, end)` of `excerpt` in `text`, given the UTF-16 offset of its highlight.
pub fn excerpt_chars(text: &str, highlight16: usize, excerpt: &crate::commands::guide::Excerpt) -> Option<(i64, i64)> {
    let start16 = highlight16.checked_sub(excerpt.highlight_start as usize)?;
    let end16 = start16 + excerpt.text.encode_utf16().count();
    let (mut pos16, mut start, mut end) = (0usize, None, None);
    for (i, ch) in text.chars().enumerate() {
        if pos16 == start16 {
            start = Some(i);
        }
        if pos16 == end16 {
            end = Some(i);
            break;
        }
        pos16 += ch.len_utf16();
    }
    if pos16 == end16 && end.is_none() {
        end = Some(text.chars().count());
    }
    let (s, e) = (start? as i64, end? as i64);
    (e > s).then_some((s, e))
}

fn anchors_for(store: &ContentStore, passages: &ContextPassages) -> Result<Vec<Option<WorkAnchor>>> {
    store.with(Db::Library, |c| {
        let mut slug = c.prepare_cached("SELECT slug FROM work WHERE id = ?1")?;
        passages
            .hits
            .iter()
            .map(|h| {
                if h.in_footnote {
                    return Ok(None);
                }
                let Some(d) = ref_detail(c, h.ref_id)? else { return Ok(None) };
                let text = guard::block_text(&d.host_json);
                let hs = (d.char_start.max(0) as usize).min(text.encode_utf16().count());
                let Some((char_start, char_end)) = excerpt_chars(&text, hs, &h.excerpt) else { return Ok(None) };
                let work_slug: String = slug.query_row([h.work_id], |r| r.get(0))?;
                Ok(Some(WorkAnchor { kind: "work", work_slug, lang: h.work_lang.clone(), block_id: h.block_id, char_start, char_end }))
            })
            .collect()
    })
}

/// Work passages citing any verse of `from..=to`, [`PASSAGES_PER_PAGE`] per call from `offset`.
pub fn passages_page_in(store: &ContentStore, from: i64, to: i64, ui_lang: &str, offset: usize) -> Result<PassagePage> {
    let lang = resolve_lang(indexed_langs(store)?, ui_lang);
    let passages = context::range_passages_in(store, from, to, &lang, offset, PASSAGES_PER_PAGE)?;
    let anchors = anchors_for(store, &passages)?;
    Ok(PassagePage { lang_fallback: lang != ui_lang, lang, offset: offset as u32, passages, anchors })
}

#[tauri::command]
pub async fn dossier_passages(state: State<'_, AppState>, canon_from: i64, canon_to: i64, ui_lang: String, offset: u32) -> Result<PassagePage> {
    let store = state.store()?;
    blocking(move || passages_page_in(&store, canon_from, canon_to, &ui_lang, offset as usize)).await
}

// ---------------------------------------------------------------------------------------------
// Rebuttal builder (N02)

/// The dossier part of a rebuttal passage: index data always, text while the budget lasts.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RebuttalDossier {
    pub id: String,
    pub label: String,
    pub title: String,
    pub question: String,
    /// Received reading (summary only); `None` beyond the budget or without the package.
    pub common: Option<String>,
    /// Socinian reading: summary and at most [`REBUTTAL_ARGUMENTS`] arguments.
    pub socinian: Option<Reading>,
    /// Further dossiers on the same passage (index only).
    pub others: Vec<String>,
}

/// One key term of a rebuttal passage (from the dossier, else the passage's rare words).
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RebuttalTerm {
    pub testament: String,
    pub strong: i64,
    pub lemma: Option<String>,
    pub translit: Option<String>,
    pub gloss: Option<LText>,
    /// Dossier note (why it matters), if the term comes from a dossier.
    pub note: Option<String>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RebuttalEntry {
    pub canon_from: i64,
    pub canon_to: i64,
    pub dossier: Option<RebuttalDossier>,
    pub terms: Vec<RebuttalTerm>,
    /// The passage (first [`RENDERING_VERSES`] verses) in the requested free editions.
    pub renderings: Vec<PassageText>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Rebuttal {
    pub entries: Vec<RebuttalEntry>,
    /// Passages beyond [`REBUTTAL_MAX_PASSAGES`] were dropped.
    pub truncated: bool,
    /// Dossiers given as link only because the text budget was used up.
    pub budget_exhausted: bool,
    /// The full dossier texts are not installed (links only).
    pub dossiers_missing: bool,
    /// The dossier read throttle paused; further dossiers are links only.
    pub paused: bool,
}

/// Cuts dossier text to the rebuttal form and charges it against `budget` (characters left):
/// received summary, Socinian summary with at most [`REBUTTAL_ARGUMENTS`] arguments, and the notes
/// of the key terms (they go out with the text). Returns `None` (link only) when the text does
/// not fit any more.
pub fn rebuttal_text(d: &Dossier, budget: &mut usize) -> Option<(String, Reading)> {
    let socinian = Reading { summary: d.socinian.summary.clone(), arguments: d.socinian.arguments.iter().take(REBUTTAL_ARGUMENTS).cloned().collect() };
    let chars = d.common.summary.chars().count()
        + socinian.summary.chars().count()
        + socinian.arguments.iter().map(|a| a.text.chars().count()).sum::<usize>()
        + d.key_terms.iter().map(|k| k.note.chars().count()).sum::<usize>();
    if chars > *budget {
        return None;
    }
    *budget -= chars;
    Some((d.common.summary.clone(), socinian))
}

/// A passage of a pasted list: numbers as written, in the numbering of `numbering` (an edition
/// code such as `LUT1912` or `PLBG`; `None` or `KJV` = canon numbering already).
#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RebuttalRange {
    pub canon_from: i64,
    pub canon_to: i64,
    #[serde(default)]
    pub numbering: Option<String>,
}

/// Converts a range written in an edition's numbering into canon IDs through its `verse_map`
/// (Luther Isa 9:5 = KJV 9:6). Chapter ranges (verse 0 / 999) and verses the edition lacks stay
/// as written.
pub fn to_canon(c: &Connection, numbering: &str, from: i64, to: i64) -> Result<(i64, i64)> {
    if from % 1000 == 0 || to % 1000 == 999 {
        return Ok((from, to));
    }
    let vid = version_id(c, numbering)?;
    let split = |id: i64| (id / 1_000_000, (id / 1000) % 1000, id % 1000);
    let mut stmt = c.prepare_cached(
        "SELECT min(canon_id), max(canon_id) FROM verse_map WHERE version_id = ?1 AND local_book = ?2 AND local_chapter = ?3 AND local_verse = ?4",
    )?;
    let mut look = |id: i64| -> Result<Option<(i64, i64)>> {
        let (b, ch, v) = split(id);
        let row: (Option<i64>, Option<i64>) = stmt.query_row(params![vid, b, ch, v], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(row.0.zip(row.1))
    };
    match (look(from)?, look(to)?) {
        (Some((lo, _)), Some((_, hi))) if hi >= lo => Ok((lo, hi)),
        _ => Ok((from, to)),
    }
}

/// Dossiers of the index overlapping `from..=to`, in index order.
fn overlapping(index: &[DossierLink], from: i64, to: i64) -> Vec<&DossierLink> {
    index.iter().filter(|d| d.canon_from <= to && from <= d.canon_to).collect()
}

pub fn rebuttal_in(store: &ContentStore, ranges: &[RebuttalRange], ui_lang: &str, versions: &[String]) -> Result<Rebuttal> {
    let truncated = ranges.len() > REBUTTAL_MAX_PASSAGES;
    let index = context::all_dossiers(ui_lang);
    let full = store.has(Db::Dossiers);
    let versions: Vec<String> = versions.iter().filter(|v| is_free_bible(v)).take(RENDERING_VERSIONS).cloned().collect();
    let lang = lang_of(ui_code(ui_lang));
    let mut budget = REBUTTAL_DOSSIER_CHARS;
    let mut budget_exhausted = false;
    let mut paused = false;
    let mut entries = Vec::new();
    for r in ranges.iter().take(REBUTTAL_MAX_PASSAGES) {
        let (mut from, mut to) = (r.canon_from.min(r.canon_to), r.canon_from.max(r.canon_to));
        if let Some(n) = r.numbering.as_deref().filter(|n| *n != "KJV" && is_free_bible(n)) {
            (from, to) = store.with(locate_version(n), |c| to_canon(c, n, from, to))?;
        }
        let found = overlapping(&index, from, to);
        let mut terms = Vec::new();
        let dossier = match found.first() {
            None => None,
            Some(link) => {
                let doc = if full { store.with(Db::Dossiers, |c| doc_in(c, &link.id, ui_lang))? } else { None };
                let mut out = RebuttalDossier {
                    id: link.id.clone(),
                    label: link.label.clone(),
                    title: link.title.clone(),
                    question: link.question.clone(),
                    common: None,
                    socinian: None,
                    others: found.iter().skip(1).map(|d| d.id.clone()).collect(),
                };
                if let Some(mut doc) = doc.filter(|_| !paused) {
                    let before = budget;
                    let granted = rebuttal_text(&doc, &mut budget);
                    if granted.is_some() && guard::check_dossier(&link.id, ui_code(ui_lang)).is_err() {
                        // Read pause: this and the following dossiers stay links.
                        budget = before;
                        paused = true;
                    } else if let Some((common, socinian)) = granted {
                        out.common = Some(common);
                        out.socinian = Some(socinian);
                        enrich_terms(store, &mut doc.key_terms, ui_lang)?;
                        terms = doc
                            .key_terms
                            .into_iter()
                            .map(|k| RebuttalTerm { testament: k.testament, strong: k.strong, lemma: k.lemma, translit: k.translit, gloss: k.gloss, note: Some(k.note) })
                            .collect();
                    } else {
                        budget_exhausted = true;
                    }
                }
                Some(out)
            }
        };
        if terms.is_empty() {
            terms = keywords_in(store, from, to, lang)?
                .into_iter()
                .take(KEYWORDS_WITHOUT_DOSSIER)
                .map(|k| RebuttalTerm { testament: k.testament, strong: k.strong, lemma: k.lemma, translit: k.translit, gloss: k.gloss, note: None })
                .collect();
        }
        let shown_to = to.min(from + RENDERING_VERSES - 1).max(from);
        let renderings = if versions.is_empty() { Vec::new() } else { passage_text_in(store, &versions, from, shown_to)? };
        entries.push(RebuttalEntry { canon_from: from, canon_to: to, dossier, terms, renderings });
    }
    Ok(Rebuttal { entries, truncated, budget_exhausted, dossiers_missing: !full, paused })
}

#[tauri::command]
pub async fn rebuttal_build(state: State<'_, AppState>, ranges: Vec<RebuttalRange>, ui_lang: String, versions: Vec<String>) -> Result<Rebuttal> {
    let store = state.store()?;
    blocking(move || rebuttal_in(&store, &ranges, &ui_lang, &versions)).await
}

// ---------------------------------------------------------------------------------------------
// Dossiers embedded in note documents

/// A `dossierEmbed` node of a note document: which dossier in which language. Documents store
/// only this; the text is resolved through [`dossier_embeds`].
#[derive(Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DossierRef {
    pub id: String,
    pub lang: String,
}

impl DossierRef {
    fn valid(&self) -> bool {
        !self.id.is_empty() && self.id.len() <= 64 && self.id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
    }
}

/// What the text of an embed is for: showing it in the note (read throttle) or putting it into a
/// Markdown/PDF file (export cap and dossier export pot).
#[derive(Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum EmbedPurpose {
    Display,
    Export,
}

/// The rebuttal form of one embedded dossier.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DossierEmbed {
    pub id: String,
    /// Language served (`de`, `en` or `pl`).
    pub lang: String,
    /// Index data (link text, given for every known dossier).
    pub label: String,
    pub title: String,
    pub question: String,
    /// Received reading (summary); `None` when the text was not granted.
    pub common: Option<String>,
    /// Socinian reading: summary and at most [`REBUTTAL_ARGUMENTS`] arguments.
    pub socinian: Option<Reading>,
    /// Key terms with their notes (only with granted text).
    pub terms: Vec<RebuttalTerm>,
    /// Why there is no text: `missing` (unknown dossier or package not installed), `budget` (the
    /// export's character cap is used up) or the guard's pause message.
    pub error: Option<String>,
}

/// Embeds resolved per call (= passages of one rebuttal).
pub const EMBEDS_PER_CALL: usize = REBUTTAL_MAX_PASSAGES;

fn embed_shell(r: &DossierRef, lang: &str, index: &[DossierLink], error: Option<&str>) -> DossierEmbed {
    let link = index.iter().find(|d| d.id == r.id);
    DossierEmbed {
        id: r.id.clone(),
        lang: lang.to_string(),
        label: link.map(|l| l.label.clone()).unwrap_or_default(),
        title: link.map(|l| l.title.clone()).unwrap_or_else(|| r.id.clone()),
        question: link.map(|l| l.question.clone()).unwrap_or_default(),
        common: None,
        socinian: None,
        terms: Vec::new(),
        error: error.map(str::to_string),
    }
}

/// Resolves the text of embedded dossiers. Display: each distinct dossier through the dossier read
/// throttle (a pause leaves that embed without text). Export: at most [`REBUTTAL_DOSSIER_CHARS`]
/// characters per call (further embeds `budget`), all of it charged to the dossier export pot;
/// a pause there fails the whole export.
pub fn embeds_in(store: &ContentStore, refs: &[DossierRef], purpose: EmbedPurpose) -> Result<Vec<DossierEmbed>> {
    if refs.len() > EMBEDS_PER_CALL {
        return Err(ContentError::Other(format!("at most {EMBEDS_PER_CALL} dossiers per call")));
    }
    let full = store.has(Db::Dossiers);
    let mut budget = REBUTTAL_DOSSIER_CHARS;
    let mut out = Vec::with_capacity(refs.len());
    for r in refs {
        let lang = ui_code(&r.lang);
        let index = context::all_dossiers(lang);
        let doc = if full && r.valid() { store.with(Db::Dossiers, |c| doc_in(c, &r.id, lang))? } else { None };
        let Some(mut doc) = doc else {
            out.push(embed_shell(r, lang, &index, Some("missing")));
            continue;
        };
        let before = budget;
        let Some((common, socinian)) = rebuttal_text(&doc, &mut budget) else {
            out.push(embed_shell(r, lang, &index, Some("budget")));
            continue;
        };
        if purpose == EmbedPurpose::Display {
            // The character cap is per export; display is throttled per dossier instead.
            budget = before;
            if let Err(e) = guard::check_dossier(&r.id, lang) {
                out.push(embed_shell(r, lang, &index, Some(&e.to_string())));
                continue;
            }
        }
        enrich_terms(store, &mut doc.key_terms, lang)?;
        let mut e = embed_shell(r, lang, &index, None);
        e.common = Some(common);
        e.socinian = Some(socinian);
        e.terms = doc
            .key_terms
            .into_iter()
            .map(|k| RebuttalTerm { testament: k.testament, strong: k.strong, lemma: k.lemma, translit: k.translit, gloss: k.gloss, note: Some(k.note) })
            .collect();
        out.push(e);
    }
    if purpose == EmbedPurpose::Export {
        guard::check_dossier_export(REBUTTAL_DOSSIER_CHARS - budget)?;
    }
    Ok(out)
}

#[tauri::command]
pub async fn dossier_embeds(state: State<'_, AppState>, refs: Vec<DossierRef>, purpose: EmbedPurpose) -> Result<Vec<DossierEmbed>> {
    let store = state.store()?;
    blocking(move || embeds_in(&store, &refs, purpose)).await
}

// ---------------------------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn l(s: &str) -> Localized {
        Localized { de: format!("{s} (de)"), en: format!("{s} (en)"), pl: format!("{s} (pl)") }
    }

    fn reading(n: usize) -> SourceReading {
        SourceReading { summary: l("summary"), arguments: (0..n).map(|i| SourceArgument { kind: ARGUMENT_KINDS[i % 4].into(), text: l(&format!("arg {i}")) }).collect() }
    }

    fn dossier(id: &str, from: i64, to: i64) -> SourceDossier {
        SourceDossier {
            id: id.into(),
            group: "g1".into(),
            canon_from: from,
            canon_to: to,
            focus: from,
            label: l("label"),
            title: l(id),
            question: l("question"),
            key_terms: vec![SourceTerm { testament: "NT".into(), strong: 3056, note: l("logos") }],
            text_note: None,
            common: reading(2),
            socinian: reading(5),
            background: Some(l("background")),
            compare: vec![Range { canon_from: 1_001_001, canon_to: 1_001_001 }],
            related: vec![],
        }
    }

    fn source(dossiers: Vec<SourceDossier>) -> Source {
        Source { source: "test".into(), groups: vec![SourceGroup { id: "g1".into(), title: l("group") }], dossiers }
    }

    fn db() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);").unwrap();
        c
    }

    #[test]
    fn builds_and_reads_every_language() {
        let mut a = dossier("joh-1-1", 43_001_001, 43_001_001);
        a.related = vec!["joh-20-28".into()];
        let src = source(vec![a, dossier("joh-20-28", 43_020_028, 43_020_028)]);
        let c = db();
        let report = build(&c, &src).unwrap();
        assert_eq!(report.dossiers, 2);
        let de = doc_in(&c, "joh-1-1", "de").unwrap().unwrap();
        assert_eq!(de.title, "joh-1-1 (de)");
        assert_eq!(de.group_title, "group (de)");
        assert_eq!(de.socinian.arguments.len(), 5);
        assert_eq!(de.related, vec!["joh-20-28"]);
        assert_eq!(doc_in(&c, "joh-1-1", "pl").unwrap().unwrap().question, "question (pl)");
        // Other interface languages read English.
        assert_eq!(doc_in(&c, "joh-1-1", "ja").unwrap().unwrap().lang, "en");
        assert!(doc_in(&c, "nope", "en").unwrap().is_none());
        let meta: String = c.query_row("SELECT value FROM meta WHERE key = 'dossier_count'", [], |r| r.get(0)).unwrap();
        assert_eq!(meta, "2");
    }

    #[test]
    fn validation_rejects_broken_sources() {
        let mut bad = dossier("x", 43_001_001, 43_001_001);
        bad.related = vec!["missing".into()];
        assert!(validate(&source(vec![bad])).unwrap_err().contains("related"));
        let mut bad = dossier("x", 43_001_001, 43_001_001);
        bad.socinian.arguments[0].kind = "rhetoric".into();
        assert!(validate(&source(vec![bad])).unwrap_err().contains("kind"));
        let mut bad = dossier("x", 43_001_001, 43_001_001);
        bad.socinian = reading(7);
        assert!(validate(&source(vec![bad])).is_err());
        let bad = dossier("x", 43_001_005, 43_001_001);
        assert!(validate(&source(vec![bad])).is_err());
        assert!(validate(&source(vec![dossier("x", 1, 1), dossier("x", 1, 1)])).is_err());
        let mut bad = dossier("x", 43_001_001, 43_001_001);
        bad.title.pl = " ".into();
        assert!(validate(&source(vec![bad])).unwrap_err().contains("pl"));
    }

    #[test]
    fn rebuttal_text_keeps_three_arguments_and_respects_the_budget() {
        let c = db();
        build(&c, &source(vec![dossier("a", 43_001_001, 43_001_001)])).unwrap();
        let d = doc_in(&c, "a", "en").unwrap().unwrap();
        let mut budget = REBUTTAL_DOSSIER_CHARS;
        let (common, soc) = rebuttal_text(&d, &mut budget).unwrap();
        assert_eq!(common, "summary (en)");
        assert_eq!(soc.arguments.len(), REBUTTAL_ARGUMENTS);
        let used = REBUTTAL_DOSSIER_CHARS - budget;
        let notes = "logos (en)".len();
        assert_eq!(used, "summary (en)".len() * 2 + soc.arguments.iter().map(|a| a.text.len()).sum::<usize>() + notes, "key-term notes count");
        let mut small = used - 1;
        assert!(rebuttal_text(&d, &mut small).is_none(), "beyond the budget only the link remains");
        assert_eq!(small, used - 1, "a refused text costs nothing");
    }

    #[test]
    fn the_budget_is_a_hard_cap_over_many_passages() {
        let c = db();
        build(&c, &source(vec![dossier("a", 43_001_001, 43_001_001)])).unwrap();
        let d = doc_in(&c, "a", "de").unwrap().unwrap();
        let mut budget = REBUTTAL_DOSSIER_CHARS;
        let mut given = 0usize;
        for _ in 0..10_000 {
            if let Some((common, soc)) = rebuttal_text(&d, &mut budget) {
                given += common.chars().count()
                    + soc.summary.chars().count()
                    + soc.arguments.iter().map(|a| a.text.chars().count()).sum::<usize>()
                    + d.key_terms.iter().map(|k| k.note.chars().count()).sum::<usize>();
            }
        }
        assert!(given <= REBUTTAL_DOSSIER_CHARS);
        assert!(given + 200 > REBUTTAL_DOSSIER_CHARS, "the budget is used, not wasted");
    }

    #[test]
    fn excerpt_offsets_map_back_to_characters() {
        use crate::commands::guide::make_excerpt;
        let text = "Ἐν ἀρχῇ ἦν ὁ λόγος — 𝔄 long sentence that cites Joh 1,1 and goes on for a while.";
        let hs = text.encode_utf16().take_while(|_| true).count() - " and goes on for a while.".encode_utf16().count() - "Joh 1,1".encode_utf16().count();
        let he = hs + "Joh 1,1".encode_utf16().count();
        let ex = make_excerpt(text, hs, he, 40);
        let (s, e) = excerpt_chars(text, hs, &ex).unwrap();
        let back: String = text.chars().skip(s as usize).take((e - s) as usize).collect();
        assert_eq!(back, ex.text);
        assert!(back.contains("Joh 1,1"));
    }

    #[test]
    fn overlap_finds_dossiers_of_a_range() {
        let index = context::all_dossiers("en");
        let john1 = overlapping(&index, 43_001_001, 43_001_018);
        assert!(john1.iter().any(|d| d.id == "joh-1-1"));
        assert!(john1.iter().any(|d| d.id == "joh-1-18"));
        assert!(overlapping(&index, 43_003_016, 43_003_016).is_empty());
    }
}

/// Tests against the real content package (skipped without `content/dossiers.szdb`).
#[cfg(all(test, has_material))]
mod package_tests {
    use std::path::PathBuf;

    use super::*;
    use crate::commands::context::EXCERPT_CHARS;

    fn store() -> Option<ContentStore> {
        let dir = crate::content::locate_content_dir(Some(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..")))?;
        let s = ContentStore::open(&dir).ok()?;
        s.has(Db::Dossiers).then_some(s)
    }

    #[test]
    fn every_index_entry_has_a_full_dossier() {
        let Some(s) = store() else { return };
        for d in context::all_dossiers("de") {
            let doc = s.with(Db::Dossiers, |c| doc_in(c, &d.id, "de")).unwrap().unwrap();
            assert_eq!(doc.title, d.title);
            assert!(!doc.socinian.arguments.is_empty());
        }
        let page = page_in(&s, "joh-1-1", "en").unwrap();
        assert!(page.dossier.key_terms.iter().any(|k| k.strong == 3056 && k.lemma.is_some()));
        assert!(!page.related.is_empty());
    }

    /// Opening dossiers is counted: a burst beyond the per-minute read limit pauses.
    #[test]
    fn opening_dossiers_is_throttled() {
        let Some(s) = store() else { return };
        let ids: Vec<String> = context::all_dossiers("en").into_iter().map(|d| d.id).collect();
        let opened = ids.iter().cycle().take(200).take_while(|id| page_in(&s, id, "en").is_ok()).count();
        assert!(opened < 200, "the read throttle must stop a burst");
        let err = page_in(&s, &ids[opened + 1], "en").unwrap_err().to_string();
        assert!(err.starts_with("[read-pause:"), "{err}");
        assert!(page_in(&s, &ids[0], "en").is_ok(), "a dossier opened this hour opens again");
    }

    /// Opening a dossier again is free; distinct dossiers count (L1: 20 per hour).
    #[test]
    fn dossier_reads_count_distinct_dossiers() {
        let Some(s) = store() else { return };
        let ids: Vec<String> = context::all_dossiers("en").into_iter().map(|d| d.id).collect();
        for _ in 0..30 {
            page_in(&s, &ids[0], "en").unwrap();
        }
        let distinct = ids.iter().take_while(|id| page_in(&s, id, "en").is_ok()).count();
        assert_eq!(distinct, 20);
    }

    /// A saved rebuttal shows its dossiers through the read throttle and exports them within the
    /// 30,000-character cap and the dossier export pot.
    #[test]
    fn embedded_dossiers_resolve_through_the_guard() {
        let Some(s) = store() else { return };
        let r = |id: &str, lang: &str| DossierRef { id: id.into(), lang: lang.into() };
        let shown = embeds_in(&s, &[r("joh-1-1", "de"), r("nope", "de"), r("../x", "en")], EmbedPurpose::Display).unwrap();
        assert!(shown[0].error.is_none() && shown[0].socinian.as_ref().unwrap().arguments.len() <= REBUTTAL_ARGUMENTS);
        assert!(shown[0].terms.iter().any(|t| t.note.is_some()), "key-term notes come with the text");
        assert_eq!(shown[1].error.as_deref(), Some("missing"));
        assert_eq!(shown[2].error.as_deref(), Some("missing"));

        // Export: every dossier of the index, in all three languages, in one call is capped.
        let all: Vec<DossierRef> = context::all_dossiers("en").into_iter().take(EMBEDS_PER_CALL).map(|d| r(&d.id, "pl")).collect();
        let out = embeds_in(&s, &all, EmbedPurpose::Export).unwrap();
        let chars: usize = out
            .iter()
            .filter(|e| e.error.is_none())
            .map(|e| {
                e.common.as_deref().unwrap().chars().count()
                    + e.socinian.as_ref().map_or(0, |r| r.summary.chars().count() + r.arguments.iter().map(|a| a.text.chars().count()).sum::<usize>())
                    + e.terms.iter().filter_map(|t| t.note.as_deref()).map(|n| n.chars().count()).sum::<usize>()
            })
            .sum();
        assert!(chars <= REBUTTAL_DOSSIER_CHARS, "{chars}");
        assert!(out.iter().any(|e| e.error.as_deref() == Some("budget")), "the cap cuts a 40-dossier export");
        // The export pot (60 units = 36,000 characters an hour) stops the next full export.
        let err = embeds_in(&s, &all, EmbedPurpose::Export).unwrap_err().to_string();
        assert!(err.starts_with("[export-pause:"), "{err}");
        assert!(embeds_in(&s, &vec![r("joh-1-1", "de"); EMBEDS_PER_CALL + 1], EmbedPurpose::Display).is_err());
    }

    #[test]
    fn passages_come_three_at_a_time_and_short() {
        let Some(s) = store() else { return };
        let first = passages_page_in(&s, 43_001_001, 43_001_001, "de", 0).unwrap();
        assert_eq!(first.passages.hits.len(), PASSAGES_PER_PAGE, "John 1:1 is cited often");
        for h in &first.passages.hits {
            assert!(h.excerpt.text.encode_utf16().count() <= EXCERPT_CHARS);
        }
        assert_eq!(first.anchors.len(), first.passages.hits.len());
        let a = first.anchors.iter().flatten().next().expect("a block citation");
        assert!(a.char_end - a.char_start <= EXCERPT_CHARS as i64);
        let more = passages_page_in(&s, 43_001_001, 43_001_001, "de", 3).unwrap();
        assert!(more.passages.hits.len() <= PASSAGES_PER_PAGE);
        assert!(more.passages.hits.iter().all(|h| first.passages.hits.iter().all(|f| f.ref_id != h.ref_id)));
    }

    #[test]
    fn rebuttal_answers_a_verse_list() {
        let Some(s) = store() else { return };
        let range = |f: i64, t: i64, n: Option<&str>| RebuttalRange { canon_from: f, canon_to: t, numbering: n.map(str::to_string) };
        let ranges = [range(43_001_001, 43_001_001, None), range(43_003_016, 43_003_016, Some("KJV"))];
        let r = rebuttal_in(&s, &ranges, "en", &["KJV".into(), "RNT1630".into(), "BSB".into()]).unwrap();
        assert_eq!(r.entries.len(), 2);
        let john = &r.entries[0];
        let d = john.dossier.as_ref().unwrap();
        assert_eq!(d.id, "joh-1-1");
        assert!(d.socinian.as_ref().unwrap().arguments.len() <= REBUTTAL_ARGUMENTS);
        assert!(john.terms.iter().any(|t| t.note.is_some()));
        assert_eq!(john.renderings.iter().map(|p| p.version.as_str()).collect::<Vec<_>>(), ["KJV", "RNT1630", "BSB"], "free editions stay, the Racovian NT too");
        assert!(r.entries[1].dossier.is_none());
        // Luther's Isa 9:5 is KJV Isa 9:6; Gdańska's Ps 45:7 is KJV Ps 45:6 (both dossiers).
        for (numbering, local, canon) in [("LUT1912", 23_009_005, 23_009_006), ("PLBG", 19_045_007, 19_045_006)] {
            let found = rebuttal_in(&s, &[range(local, local, Some(numbering))], "de", &[]).unwrap();
            assert_eq!(found.entries[0].canon_from, canon, "{numbering}");
            assert!(found.entries[0].dossier.is_some(), "{numbering}");
        }
        let many: Vec<RebuttalRange> = (1..=60).map(|v| range(43_001_000 + v, 43_001_000 + v, None)).collect();
        let r = rebuttal_in(&s, &many, "en", &[]).unwrap();
        assert!(r.truncated);
        assert_eq!(r.entries.len(), REBUTTAL_MAX_PASSAGES);
    }
}
