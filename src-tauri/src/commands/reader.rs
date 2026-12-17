//! Bible reader (PLAN §5.2): one bulk command per chapter instead of per-verse queries.
//!
//! - `reader_chapter`: verses with headings, paragraph/poetry layout, red letters, notes of the
//!   version, markup (LXX), cross-reference counts, own Strong numbers (KJV/BSB) and all
//!   original-language words with a lexicon summary, so the hover tooltip needs no further query.
//! - `reader_interlinear`: alignments (`word_align`, reliable/candidate with confidence) of a chapter.
//! - `reader_parallel`: up to 6 versions of a chapter, alignable via `verse_map` (canon IDs).
//! - `reader_compare`: a few verses in all versions, with alignments for RNT1630/LUT1912 (word diff).
//! - `reader_crossrefs`: cross references (TSK) of a verse with a text preview.
//!
//! The Racovian NT (`library.szdb`) is free like every other edition (since 2026-12-14): no
//! read throttle applies to the reader.

use std::collections::{BTreeSet, HashMap};

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use tauri::State;

use crate::commands::xref_anchor::{localize_anchors, AnchorKind};
use crate::commands::bible::{locate_version, version_id};
use crate::commands::wordstudy::text::{LText, Lang, WordText};
use crate::commands::blocking;
use crate::content::{ContentError, ContentStore, Db, Result};
#[cfg(test)]
use crate::guard::{self, ReadKind};
use crate::AppState;

/// Note mark letters as printed in 1630: without j, v and w.
pub(crate) const NOTE_LETTERS: &[u8] = b"abcdefghiklmnopqrstuxyz";
/// Maximum number of versions in parallel mode.
pub const MAX_PARALLEL: usize = 6;
/// Maximum number of verses in the compare panel.
pub const MAX_COMPARE_VERSES: i64 = 40;
/// Maximum number of cross references per verse.
pub const MAX_CROSSREFS: usize = 200;
/// Verses per cross-reference preview.
const PREVIEW_VERSES: i64 = 3;

const BOOK_SPAN: i64 = 1_000_000;

fn has_table(c: &Connection, name: &str) -> bool {
    c.query_row("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1", [name], |_| Ok(()))
        .optional()
        .ok()
        .flatten()
        .is_some()
}

// ---------------------------------------------------------------------------------------------
// Token decoding (ADR 0004), only to collect the original-language words of a chapter.

/// Collects the `src_word.id`s of `tokens_json` (`[gap, length, ...deltas, 0?, confidence?]`).
pub fn token_word_ids(tokens_json: &str, out: &mut BTreeSet<i64>) {
    let Ok(rows) = serde_json::from_str::<Vec<Vec<i64>>>(tokens_json) else {
        return;
    };
    let mut last = 0i64;
    for row in rows {
        for &value in row.iter().skip(2) {
            if value == 0 {
                break;
            }
            last += if value > 0 { value - 1 } else { value };
            out.insert(last);
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Original-language words and lexicon summary

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WordInfo {
    pub id: i64,
    pub testament: String,
    pub canon_id: i64,
    pub ordinal: i64,
    pub surface: String,
    pub strong: Option<i64>,
    pub morph: Option<String>,
    pub gloss_en: Option<String>,
    /// Context gloss in the interface language (`src_gloss_*`, else lexicon gloss; English fallback flagged).
    pub gloss: Option<LText>,
    /// Compact morphology label in the interface language.
    pub morph_label: Option<LText>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct StrongBrief {
    pub testament: String,
    pub number: i64,
    pub lemma: Option<String>,
    pub translit: Option<String>,
    /// Lexicon gloss in the interface language (fallback flagged).
    pub gloss: Option<LText>,
}

/// Largest id gap still read as one range: the words of a chapter lie close together in
/// `src_word`, so a few range scans replace hundreds of point lookups (chapter-switch budget, D5).
const WORD_RUN_GAP: i64 = 48;

/// Splits sorted ids into ranges whose neighbours are at most [`WORD_RUN_GAP`] apart.
fn id_runs(ids: &BTreeSet<i64>) -> Vec<(i64, i64)> {
    let mut runs: Vec<(i64, i64)> = Vec::new();
    for &id in ids {
        match runs.last_mut() {
            Some((_, hi)) if id - *hi <= WORD_RUN_GAP => *hi = id,
            _ => runs.push((id, id)),
        }
    }
    runs
}

fn load_words(words: &mut WordText, c: &Connection, ids: &BTreeSet<i64>) -> Result<Vec<WordInfo>> {
    let mut stmt = c.prepare_cached(
        "SELECT id, testament, canon_id, ordinal, surface, strong, morph, gloss_en FROM src_word WHERE id BETWEEN ?1 AND ?2 ORDER BY id",
    )?;
    let mut out = Vec::with_capacity(ids.len());
    for (lo, hi) in id_runs(ids) {
        let mut rows = stmt.query(params![lo, hi])?;
        while let Some(r) = rows.next()? {
            let id: i64 = r.get(0)?;
            if !ids.contains(&id) {
                continue;
            }
            let mut w = WordInfo {
                id,
                testament: r.get(1)?,
                canon_id: r.get(2)?,
                ordinal: r.get(3)?,
                surface: r.get(4)?,
                strong: r.get(5)?,
                morph: r.get(6)?,
                gloss_en: r.get(7)?,
                gloss: None,
                morph_label: None,
            };
            w.gloss = words.word_gloss(&w.testament, w.strong, w.gloss_en.as_deref(), w.morph.as_deref())?;
            w.morph_label = match &w.morph {
                Some(m) => words.morph(&w.testament, m)?,
                None => None,
            };
            out.push(w);
        }
    }
    Ok(out)
}

fn load_strongs(words: &mut WordText, c: &Connection, keys: &BTreeSet<(String, i64)>) -> Result<Vec<StrongBrief>> {
    let mut stmt = c.prepare_cached("SELECT testament, number, lemma, translit FROM strong WHERE testament = ?1 AND number = ?2")?;
    let mut out = Vec::with_capacity(keys.len());
    for (t, n) in keys {
        if let Some(mut s) = stmt
            .query_row(params![t, n], |r| {
                Ok(StrongBrief { testament: r.get(0)?, number: r.get(1)?, lemma: r.get(2)?, translit: r.get(3)?, gloss: None })
            })
            .optional()?
        {
            s.gloss = words.strong_gloss(t, *n)?;
            out.push(s);
        }
    }
    Ok(out)
}

/// Words and Strong summaries for word IDs plus extra numbers (own numbers of KJV/BSB).
pub(crate) fn words_and_strongs(
    store: &ContentStore,
    ids: &BTreeSet<i64>,
    extra: &[(String, i64)],
    lang: Lang,
) -> Result<(Vec<WordInfo>, Vec<StrongBrief>)> {
    if ids.is_empty() && extra.is_empty() {
        return Ok((vec![], vec![]));
    }
    store.read(Db::Bible, |c| {
        let mut text = WordText::new(c, lang);
        let words = load_words(&mut text, c, ids)?;
        let mut keys: BTreeSet<(String, i64)> = extra.iter().cloned().collect();
        for w in &words {
            if let Some(n) = w.strong {
                keys.insert((w.testament.clone(), n));
            }
        }
        let strongs = load_strongs(&mut text, c, &keys)?;
        Ok((words, strongs))
    })
}
// ---------------------------------------------------------------------------------------------
// Chapter

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ReaderVerse {
    pub book: i64,
    pub chapter: i64,
    pub verse: i64,
    pub canon_id: i64,
    /// All canon IDs of the local verse (`verse_map`), ascending.
    pub canon_ids: Vec<i64>,
    pub text: String,
    pub tokens_json: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Heading {
    pub verse: i64,
    pub ordinal: i64,
    pub kind: String,
    pub offset: i64,
    pub text: String,
    pub refs_json: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LayoutLine {
    pub verse: i64,
    pub offset: i64,
    pub style: String,
    pub starts: bool,
    pub stanza_before: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RedLetter {
    pub canon_id: i64,
    pub start: i64,
    pub end: i64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct VerseNote {
    pub verse: i64,
    pub ordinal: i64,
    /// Mark a, b, c … per verse (anchored notes only).
    pub letter: Option<String>,
    /// Character index in the verse text; `None` for notes without a mark.
    pub anchor: Option<i64>,
    pub kind: String,
    pub text: String,
    pub refs_json: Option<String>,
    pub spans_json: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct StyleSpan {
    pub verse: i64,
    /// `i` italic, `e` emphasis, `v` inserted verse label (`label`).
    pub kind: String,
    pub start: i64,
    pub end: i64,
    pub label: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct XrefCount {
    pub canon_id: i64,
    pub count: i64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TokenStrong {
    pub canon_id: i64,
    pub token_index: i64,
    pub testament: String,
    pub strong: i64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ChapterData {
    pub version: String,
    pub protected: bool,
    pub verses: Vec<ReaderVerse>,
    pub headings: Vec<Heading>,
    pub layout: Vec<LayoutLine>,
    pub red_letters: Vec<RedLetter>,
    pub notes: Vec<VerseNote>,
    pub styles: Vec<StyleSpan>,
    pub xrefs: Vec<XrefCount>,
    pub token_strongs: Vec<TokenStrong>,
    /// Links of the tokens that carry none in `tokens_json` (which holds only the reliable ones),
    /// from `word_align`: `[verse, token_index, src_word_id, kind, confidence_pm]`, kind as
    /// [`ALIGN_SURE`]/[`ALIGN_CANDIDATE`]/[`ALIGN_PREFIX`]. Empty for tagged editions (KJV/BSB).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub aligns: Vec<[i64; 5]>,
    pub words: Vec<WordInfo>,
    pub strongs: Vec<StrongBrief>,
}

// ---------------------------------------------------------------------------------------------
// Token links from `word_align`
//
// `tokens_json` links only the reliable alignments, so in Luther 1912, Elberfelder, the Gdańsk
// Bible and the Racovian NT two thirds of the words carried no link at all although `word_align`
// has one for almost every word. The reader, the parallel columns and the cross-reference anchors
// take the primary alignment of such a token from here.

/// Alignment kind codes of the compact payloads (`ChapterData::aligns`).
pub const ALIGN_SURE: i64 = 0;
pub const ALIGN_CANDIDATE: i64 = 1;
pub const ALIGN_PREFIX: i64 = 2;

/// Candidates below this confidence (per mille) are uncertain: shown as such, but they never name a
/// cross-reference anchor or a corresponding word. Same floor as the text-witness marks.
pub(crate) const LIKELY_PM: i64 = crate::commands::xref_anchor::MIN_CONFIDENCE * 10;

/// The primary link of one token: a reliable alignment or the best candidate (ordinal 0).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct TokenLink {
    pub verse: i64,
    pub token: i64,
    pub src_word_id: i64,
    pub kind: i64,
    pub confidence_pm: i64,
}

impl TokenLink {
    /// Reliable, or a candidate at or above [`LIKELY_PM`].
    pub fn likely(&self) -> bool {
        self.kind == ALIGN_SURE || self.confidence_pm >= LIKELY_PM
    }
}

fn align_kind(kind: &str) -> i64 {
    match kind {
        "sicher" => ALIGN_SURE,
        "praefix" => ALIGN_PREFIX,
        _ => ALIGN_CANDIDATE,
    }
}

/// Token links of the local verses `from..=to` of a chapter (a range scan on the primary key);
/// empty where the database has no alignments.
pub(crate) fn token_links(c: &Connection, vid: i64, book: i64, chapter: i64, from: i64, to: i64) -> Result<Vec<TokenLink>> {
    if !has_table(c, "word_align") {
        return Ok(vec![]);
    }
    let mut stmt = c.prepare_cached(
        "SELECT local_verse, token_index, src_word_id, kind, confidence_pm FROM word_align
          WHERE version_id = ?1 AND local_book = ?2 AND local_chapter = ?3 AND local_verse BETWEEN ?4 AND ?5
            AND src_word_id IS NOT NULL AND (kind = 'sicher' OR ordinal = 0)
          ORDER BY local_verse, token_index, ordinal",
    )?;
    let rows = stmt.query_map(params![vid, book, chapter, from, to], |r| {
        Ok(TokenLink {
            verse: r.get(0)?,
            token: r.get(1)?,
            src_word_id: r.get(2)?,
            kind: align_kind(&r.get::<_, String>(3)?),
            confidence_pm: r.get(4)?,
        })
    })?;
    Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
}

/// `(verse, token)` of every token that links source words in its `tokens_json`.
fn tokens_with_ids<'a>(verses: impl IntoIterator<Item = (i64, &'a str)>) -> std::collections::HashSet<(i64, i64)> {
    let mut out = std::collections::HashSet::new();
    for (verse, json) in verses {
        for (i, ids) in token_word_ids_each(json).into_iter().enumerate() {
            if !ids.is_empty() {
                out.insert((verse, i as i64));
            }
        }
    }
    out
}

/// The links of a chapter's tokens that `tokens_json` leaves unlinked, in the compact form.
fn chapter_aligns(c: &Connection, vid: i64, book: i64, chapter: i64, verses: &[ReaderVerse]) -> Result<Vec<[i64; 5]>> {
    if verses.is_empty() {
        return Ok(vec![]);
    }
    let linked = tokens_with_ids(verses.iter().map(|v| (v.verse, v.tokens_json.as_str())));
    Ok(token_links(c, vid, book, chapter, i64::MIN, i64::MAX)?
        .into_iter()
        .filter(|l| !linked.contains(&(l.verse, l.token)))
        .map(|l| [l.verse, l.token, l.src_word_id, l.kind, l.confidence_pm])
        .collect())
}

fn parse_ids(list: Option<String>) -> Vec<i64> {
    let mut ids: Vec<i64> = list.unwrap_or_default().split(',').filter_map(|s| s.parse().ok()).collect();
    ids.sort_unstable();
    ids.dedup();
    ids
}

fn chapter_verses(c: &Connection, vid: i64, book: i64, chapter: i64) -> Result<Vec<ReaderVerse>> {
    let mut stmt = c.prepare_cached(
        "SELECT v.local_book, v.local_chapter, v.local_verse, v.canon_id, v.text, v.tokens_json,
                (SELECT group_concat(m.canon_id) FROM verse_map m
                  WHERE m.version_id = v.version_id AND m.local_book = v.local_book
                    AND m.local_chapter = v.local_chapter AND m.local_verse = v.local_verse)
           FROM verse v WHERE v.version_id = ?1 AND v.local_book = ?2 AND v.local_chapter = ?3
          ORDER BY v.local_verse",
    )?;
    let rows = stmt.query_map(params![vid, book, chapter], |r| {
        let canon_id: i64 = r.get(3)?;
        let mut canon_ids = parse_ids(r.get(6)?);
        if canon_ids.is_empty() {
            canon_ids.push(canon_id);
        }
        Ok(ReaderVerse {
            book: r.get(0)?,
            chapter: r.get(1)?,
            verse: r.get(2)?,
            canon_id,
            canon_ids,
            text: r.get(4)?,
            tokens_json: r.get(5)?,
        })
    })?;
    Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
}

/// Loads a chapter of a version with everything the reader shows (without the guard check).
/// An edition of the Bible file reads everything in one read transaction (chapter switch
/// budget, D5: some 600 statements, half the time went into taking the file lock per statement).
pub fn load_chapter(store: &ContentStore, version: &str, book: i64, chapter: i64, lang: Lang) -> Result<ChapterData> {
    if locate_version(version) == Db::Bible {
        return store.read(Db::Bible, |_| load_chapter_parts(store, version, book, chapter, lang));
    }
    load_chapter_parts(store, version, book, chapter, lang)
}

fn load_chapter_parts(store: &ContentStore, version: &str, book: i64, chapter: i64, lang: Lang) -> Result<ChapterData> {
    let db = locate_version(version);
    let mut data = store.with(db, |c| {
        let vid = version_id(c, version)?;
        let verses = chapter_verses(c, vid, book, chapter)?;
        let aligns = chapter_aligns(c, vid, book, chapter, &verses)?;
        let p = params![vid, book, chapter];

        let mut headings = Vec::new();
        if has_table(c, "verse_heading") {
            let mut stmt = c.prepare_cached(
                "SELECT local_verse, ordinal, kind, char_offset, text, refs_json FROM verse_heading
                  WHERE version_id = ?1 AND local_book = ?2 AND local_chapter = ?3 ORDER BY local_verse, ordinal",
            )?;
            let rows = stmt.query_map(p, |r| {
                Ok(Heading { verse: r.get(0)?, ordinal: r.get(1)?, kind: r.get(2)?, offset: r.get(3)?, text: r.get(4)?, refs_json: r.get(5)? })
            })?;
            for row in rows {
                headings.push(row?);
            }
        }

        let mut layout = Vec::new();
        if has_table(c, "verse_layout") {
            let mut stmt = c.prepare_cached(
                "SELECT local_verse, char_offset, style, starts, stanza_before FROM verse_layout
                  WHERE version_id = ?1 AND local_book = ?2 AND local_chapter = ?3 ORDER BY local_verse, char_offset",
            )?;
            let rows = stmt.query_map(p, |r| {
                Ok(LayoutLine {
                    verse: r.get(0)?,
                    offset: r.get(1)?,
                    style: r.get(2)?,
                    starts: r.get::<_, i64>(3)? == 1,
                    stanza_before: r.get::<_, i64>(4)? == 1,
                })
            })?;
            for row in rows {
                layout.push(row?);
            }
        }

        let mut notes = Vec::new();
        if has_table(c, "verse_note") {
            let mut stmt = c.prepare_cached(
                "SELECT local_verse, ordinal, char_offset, kind, text, refs_json, spans_json FROM verse_note
                  WHERE version_id = ?1 AND local_book = ?2 AND local_chapter = ?3 ORDER BY local_verse, ordinal",
            )?;
            let rows = stmt.query_map(p, |r| {
                Ok(VerseNote {
                    verse: r.get(0)?,
                    ordinal: r.get(1)?,
                    letter: None,
                    anchor: r.get(2)?,
                    kind: r.get(3)?,
                    text: r.get(4)?,
                    refs_json: r.get(5)?,
                    spans_json: r.get(6)?,
                })
            })?;
            let mut current = (-1i64, 0usize);
            for row in rows {
                let mut n = row?;
                if n.verse != current.0 {
                    current = (n.verse, 0);
                }
                if n.anchor.is_some() {
                    n.letter = Some((NOTE_LETTERS[current.1 % NOTE_LETTERS.len()] as char).to_string());
                    current.1 += 1;
                }
                notes.push(n);
            }
        }

        let mut styles = Vec::new();
        if has_table(c, "verse_style") {
            let mut stmt = c.prepare_cached(
                "SELECT local_verse, kind, char_start, char_end, label FROM verse_style
                  WHERE version_id = ?1 AND local_book = ?2 AND local_chapter = ?3 ORDER BY local_verse, ordinal",
            )?;
            let rows = stmt.query_map(p, |r| {
                Ok(StyleSpan { verse: r.get(0)?, kind: r.get(1)?, start: r.get(2)?, end: r.get(3)?, label: r.get(4)? })
            })?;
            for row in rows {
                styles.push(row?);
            }
        }

        let mut red_letters = Vec::new();
        if has_table(c, "red_letter") && !verses.is_empty() {
            let from = book * BOOK_SPAN;
            let mut stmt = c.prepare_cached(
                "SELECT canon_id, char_start, char_end FROM red_letter
                  WHERE version_id = ?1 AND canon_id BETWEEN ?2 AND ?3 ORDER BY canon_id, char_start",
            )?;
            let (lo, hi) = canon_bounds(&verses).unwrap_or((from, from));
            let rows = stmt.query_map(params![vid, lo, hi], |r| Ok(RedLetter { canon_id: r.get(0)?, start: r.get(1)?, end: r.get(2)? }))?;
            for row in rows {
                red_letters.push(row?);
            }
        }

        Ok(ChapterData {
            version: version.to_string(),
            protected: false,
            verses,
            headings,
            layout,
            red_letters,
            notes,
            styles,
            xrefs: vec![],
            token_strongs: vec![],
            aligns,
            words: vec![],
            strongs: vec![],
        })
    })?;

    // Cross references, own Strong numbers, original-language words: all in bible.szdb.
    let mut ids = BTreeSet::new();
    for v in &data.verses {
        token_word_ids(&v.tokens_json, &mut ids);
    }
    ids.extend(data.aligns.iter().map(|a| a[2]));
    if let Some((lo, hi)) = canon_bounds(&data.verses) {
        if lo < 67 * BOOK_SPAN {
            let (xrefs, token_strongs) = store.with(Db::Bible, |c| {
                let mut stmt = c.prepare_cached(
                    "SELECT canon_id, count(*) FROM xref WHERE canon_id BETWEEN ?1 AND ?2 GROUP BY canon_id ORDER BY canon_id",
                )?;
                let xrefs = stmt
                    .query_map(params![lo, hi], |r| Ok(XrefCount { canon_id: r.get(0)?, count: r.get(1)? }))?
                    .collect::<std::result::Result<Vec<_>, _>>()?;
                let token_strongs = if matches!(db, Db::Module(_)) { vec![] } else { load_token_strongs(c, version, lo, hi)? };
                Ok((xrefs, token_strongs))
            })?;
            data.xrefs = xrefs;
            data.token_strongs = token_strongs;
            // Imported Bibles keep their Strong numbers in their own file.
            if matches!(db, Db::Module(_)) {
                data.token_strongs = store.with(db, |c| load_token_strongs(c, version, lo, hi))?;
            }
        }
    }
    let extra: Vec<(String, i64)> = data.token_strongs.iter().map(|t| (t.testament.clone(), t.strong)).collect();
    let (words, strongs) = words_and_strongs(store, &ids, &extra, lang)?;
    data.words = words;
    data.strongs = strongs;
    Ok(data)
}

fn canon_bounds(verses: &[ReaderVerse]) -> Option<(i64, i64)> {
    let lo = verses.iter().flat_map(|v| v.canon_ids.iter()).min()?;
    let hi = verses.iter().flat_map(|v| v.canon_ids.iter()).max()?;
    Some((*lo, *hi))
}

/// Own Strong numbers of tagged versions: KJV in `kjv_token_strong`, BSB in `token_strong`.
fn load_token_strongs(c: &Connection, version: &str, lo: i64, hi: i64) -> Result<Vec<TokenStrong>> {
    let map = |r: &rusqlite::Row<'_>| Ok(TokenStrong { canon_id: r.get(0)?, token_index: r.get(1)?, testament: r.get(2)?, strong: r.get(3)? });
    if version == "KJV" {
        let mut stmt = c.prepare_cached(
            "SELECT canon_id, token_index, testament, strong FROM kjv_token_strong
              WHERE canon_id BETWEEN ?1 AND ?2 ORDER BY canon_id, token_index, strong",
        )?;
        return Ok(stmt.query_map(params![lo, hi], map)?.collect::<std::result::Result<Vec<_>, _>>()?);
    }
    if !matches!(locate_version(version), Db::Bible | Db::Module(_)) || !has_table(c, "token_strong") {
        return Ok(vec![]);
    }
    let vid = version_id(c, version)?;
    let mut stmt = c.prepare_cached(
        "SELECT canon_id, token_index, testament, strong FROM token_strong
          WHERE version_id = ?1 AND canon_id BETWEEN ?2 AND ?3 ORDER BY canon_id, token_index, strong",
    )?;
    let rows = stmt.query_map(params![vid, lo, hi], map)?.collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(rows)
}

#[tauri::command]
pub async fn reader_chapter(state: State<'_, AppState>, version: String, book: i64, chapter: i64, lang: Option<Lang>) -> Result<ChapterData> {
    let store = state.store()?;
    blocking(move || load_chapter(&store, &version, book, chapter, lang.unwrap_or(Lang::En))).await
}

// ---------------------------------------------------------------------------------------------
// Interlinear

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Alignment {
    pub verse: i64,
    pub token_index: i64,
    pub ordinal: i64,
    /// `sicher` (reliable), `kandidat` (candidate) or `praefix`.
    pub kind: String,
    pub src_word_id: i64,
    /// Confidence 0..1000.
    pub confidence: i64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct InterlinearData {
    /// The version has mechanical alignments (otherwise the tokens apply; tagged = reliable).
    pub has_alignments: bool,
    pub alignments: Vec<Alignment>,
    pub words: Vec<WordInfo>,
    pub strongs: Vec<StrongBrief>,
}

pub fn load_interlinear(store: &ContentStore, version: &str, book: i64, chapter: i64, lang: Lang) -> Result<InterlinearData> {
    let alignments = store.with(locate_version(version), |c| {
        if !has_table(c, "word_align") {
            return Ok(vec![]);
        }
        let vid = version_id(c, version)?;
        let mut stmt = c.prepare_cached(
            "SELECT local_verse, token_index, ordinal, kind, src_word_id, confidence_pm FROM word_align
              WHERE version_id = ?1 AND local_book = ?2 AND local_chapter = ?3 AND src_word_id IS NOT NULL
              ORDER BY local_verse, token_index, ordinal",
        )?;
        let rows = stmt.query_map(params![vid, book, chapter], |r| {
            Ok(Alignment {
                verse: r.get(0)?,
                token_index: r.get(1)?,
                ordinal: r.get(2)?,
                kind: r.get(3)?,
                src_word_id: r.get(4)?,
                confidence: r.get(5)?,
            })
        })?;
        Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
    })?;
    let ids: BTreeSet<i64> = alignments.iter().map(|a| a.src_word_id).collect();
    let (words, strongs) = words_and_strongs(store, &ids, &[], lang)?;
    Ok(InterlinearData { has_alignments: !alignments.is_empty(), alignments, words, strongs })
}

#[tauri::command]
pub async fn reader_interlinear(state: State<'_, AppState>, version: String, book: i64, chapter: i64, lang: Option<Lang>) -> Result<InterlinearData> {
    let store = state.store()?;
    blocking(move || load_interlinear(&store, &version, book, chapter, lang.unwrap_or(Lang::En))).await
}

// ---------------------------------------------------------------------------------------------
// Parallel and compare: verses per version via canon IDs

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MappedVerse {
    pub book: i64,
    pub chapter: i64,
    pub verse: i64,
    pub canon_ids: Vec<i64>,
    pub text: String,
    pub tokens_json: String,
    /// Alignments `[token_index, src_word_id]` (compare only, for RNT1630/LUT1912).
    pub aligns: Vec<[i64; 2]>,
    /// Parallel mode: Strong numbers per token `[token_index, number, 1 = Hebrew (OT) / 0 = Greek,
    /// confidence_pm]` from the reliable token links and the editions' own tagging (1000), else the
    /// token's primary alignment (its confidence; 1000 when reliable).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub strongs: Vec<[i64; 4]>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct VersionColumn {
    pub version: String,
    pub title: String,
    pub lang: String,
    pub protected: bool,
    pub verses: Vec<MappedVerse>,
}

/// Verses of a version whose canon IDs lie in [lo, hi], in canon order.
pub(super) fn mapped_verses(c: &Connection, vid: i64, lo: i64, hi: i64, with_aligns: bool) -> Result<Vec<MappedVerse>> {
    let mut stmt = c.prepare_cached(
        "SELECT v.local_book, v.local_chapter, v.local_verse, v.text, v.tokens_json,
                (SELECT group_concat(x.canon_id) FROM verse_map x
                  WHERE x.version_id = v.version_id AND x.local_book = v.local_book
                    AND x.local_chapter = v.local_chapter AND x.local_verse = v.local_verse)
           FROM verse_map m
           JOIN verse v ON v.version_id = m.version_id AND v.local_book = m.local_book
                       AND v.local_chapter = m.local_chapter AND v.local_verse = m.local_verse
          WHERE m.version_id = ?1 AND m.canon_id BETWEEN ?2 AND ?3
          GROUP BY v.local_book, v.local_chapter, v.local_verse
          ORDER BY min(m.canon_id), v.local_verse",
    )?;
    let mut out = stmt
        .query_map(params![vid, lo, hi], |r| {
            Ok(MappedVerse {
                book: r.get(0)?,
                chapter: r.get(1)?,
                verse: r.get(2)?,
                text: r.get(3)?,
                tokens_json: r.get(4)?,
                canon_ids: parse_ids(r.get(5)?),
                aligns: vec![],
                strongs: vec![],
            })
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    if with_aligns && has_table(c, "word_align") {
        let mut stmt = c.prepare_cached(
            "SELECT token_index, src_word_id FROM word_align
              WHERE version_id = ?1 AND local_book = ?2 AND local_chapter = ?3 AND local_verse = ?4
                AND src_word_id IS NOT NULL AND (kind = 'sicher' OR ordinal = 0)
              ORDER BY token_index, ordinal",
        )?;
        for v in &mut out {
            v.aligns = stmt
                .query_map(params![vid, v.book, v.chapter, v.verse], |r| Ok([r.get(0)?, r.get(1)?]))?
                .collect::<std::result::Result<Vec<_>, _>>()?;
        }
    }
    Ok(out)
}

fn version_meta(c: &Connection, code: &str) -> Result<(i64, String, String)> {
    c.query_row("SELECT id, title, lang FROM version WHERE code = ?1", [code], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .optional()?
        .ok_or_else(|| ContentError::Other(format!("Ausgabe {code} unbekannt")))
}

fn column(store: &ContentStore, code: &str, lo: i64, hi: i64, with_aligns: bool) -> Result<VersionColumn> {
    store.with(locate_version(code), |c| {
        let (vid, title, lang) = version_meta(c, code)?;
        Ok(VersionColumn {
            version: code.to_string(),
            title,
            lang,
            protected: false,
            verses: mapped_verses(c, vid, lo, hi, with_aligns)?,
        })
    })
}

pub fn load_parallel(store: &ContentStore, versions: &[String], book: i64, chapter: i64) -> Result<Vec<VersionColumn>> {
    if versions.is_empty() || versions.len() > MAX_PARALLEL {
        return Err(ContentError::Other(format!("1 bis {MAX_PARALLEL} Ausgaben")));
    }
    // Canon range from the first version that contains the chapter.
    let mut bounds = None;
    for code in versions {
        let b = store.with(locate_version(code), |c| {
            let vid = version_id(c, code)?;
            Ok(c.query_row(
                "SELECT min(canon_id), max(canon_id) FROM verse_map WHERE version_id = ?1 AND local_book = ?2 AND local_chapter = ?3",
                params![vid, book, chapter],
                |r| Ok((r.get::<_, Option<i64>>(0)?, r.get::<_, Option<i64>>(1)?)),
            )?)
        })?;
        if let (Some(lo), Some(hi)) = b {
            bounds = Some((lo, hi));
            break;
        }
    }
    let (lo, hi) = bounds.unwrap_or((book * BOOK_SPAN + chapter * 1000, book * BOOK_SPAN + chapter * 1000 + 999));
    let mut cols = versions.iter().map(|code| column(store, code, lo, hi, false)).collect::<Result<Vec<_>>>()?;
    for col in &mut cols {
        fill_strongs(store, col, lo, hi)?;
    }
    Ok(cols)
}

/// Source-word ids per token of `tokens_json` (ADR 0004), like `decodeTokens` in `src/core/tokens.ts`.
pub fn token_word_ids_each(tokens_json: &str) -> Vec<Vec<i64>> {
    let Ok(rows) = serde_json::from_str::<Vec<Vec<i64>>>(tokens_json) else {
        return Vec::new();
    };
    let mut last = 0i64;
    rows.into_iter()
        .map(|row| {
            let mut ids = Vec::new();
            for &value in row.iter().skip(2) {
                if value == 0 {
                    break;
                }
                last += if value > 0 { value - 1 } else { value };
                ids.push(last);
            }
            ids
        })
        .collect()
}

/// Primary alignments of the tokens of a parallel column without a `tokens_json` link, by
/// `(book, chapter, verse, token)`: one range scan per local chapter of the column (usually one).
fn column_links(store: &ContentStore, col: &VersionColumn, per_verse: &[Vec<Vec<i64>>]) -> Result<HashMap<(i64, i64, i64, i64), TokenLink>> {
    let mut ranges: std::collections::BTreeMap<(i64, i64), (i64, i64)> = std::collections::BTreeMap::new();
    for v in &col.verses {
        let r = ranges.entry((v.book, v.chapter)).or_insert((v.verse, v.verse));
        r.0 = r.0.min(v.verse);
        r.1 = r.1.max(v.verse);
    }
    if ranges.is_empty() {
        return Ok(HashMap::new());
    }
    let linked: std::collections::HashSet<(i64, i64, i64, i64)> = col
        .verses
        .iter()
        .zip(per_verse)
        .flat_map(|(v, toks)| toks.iter().enumerate().filter(|(_, ids)| !ids.is_empty()).map(move |(i, _)| (v.book, v.chapter, v.verse, i as i64)))
        .collect();
    store.with(locate_version(&col.version), |c| {
        let vid = version_id(c, &col.version)?;
        let mut out = HashMap::new();
        for (&(book, chapter), &(from, to)) in &ranges {
            for l in token_links(c, vid, book, chapter, from, to)? {
                let key = (book, chapter, l.verse, l.token);
                // The first row of a token is its best link (reliable rows and ordinal 0 come first).
                if !linked.contains(&key) {
                    out.entry(key).or_insert(l);
                }
            }
        }
        Ok(out)
    })
}

/// Strong numbers per token of a parallel column: reliable links to source words (tokens) first,
/// else the edition's own tagging (KJV/BSB/imported), else the token's primary alignment.
fn fill_strongs(store: &ContentStore, col: &mut VersionColumn, lo: i64, hi: i64) -> Result<()> {
    let per_verse: Vec<Vec<Vec<i64>>> = col.verses.iter().map(|v| token_word_ids_each(&v.tokens_json)).collect();
    let links = column_links(store, col, &per_verse)?;
    let mut ids: BTreeSet<i64> = per_verse.iter().flatten().flatten().copied().collect();
    ids.extend(links.values().map(|l| l.src_word_id));
    let mut by_id: HashMap<i64, (i64, i64)> = HashMap::new();
    if !ids.is_empty() {
        store.with(Db::Bible, |c| {
            let mut stmt = c.prepare_cached("SELECT id, testament, strong FROM src_word WHERE id BETWEEN ?1 AND ?2 AND strong IS NOT NULL")?;
            for (a, b) in id_runs(&ids) {
                let mut rows = stmt.query(params![a, b])?;
                while let Some(r) = rows.next()? {
                    let id: i64 = r.get(0)?;
                    if ids.contains(&id) {
                        by_id.insert(id, (r.get(2)?, i64::from(r.get::<_, String>(1)? == "OT")));
                    }
                }
            }
            Ok(())
        })?;
    }
    let db = locate_version(&col.version);
    let own: Vec<TokenStrong> = if lo >= 67 * BOOK_SPAN {
        vec![]
    } else if matches!(db, Db::Module(_)) {
        store.with(db, |c| load_token_strongs(c, &col.version, lo, hi))?
    } else {
        store.with(Db::Bible, |c| load_token_strongs(c, &col.version, lo, hi))?
    };
    let mut own_by: HashMap<(i64, i64), Vec<[i64; 2]>> = HashMap::new();
    for t in &own {
        own_by.entry((t.canon_id, t.token_index)).or_default().push([t.strong, i64::from(t.testament == "OT")]);
    }
    for (v, tokens) in col.verses.iter_mut().zip(per_verse) {
        let canon = v.canon_ids.first().copied().unwrap_or(0);
        for (i, word_ids) in tokens.iter().enumerate() {
            let mut seen: Vec<[i64; 3]> = word_ids.iter().filter_map(|id| by_id.get(id)).map(|&(n, ot)| [n, ot, 1000]).collect();
            if seen.is_empty() {
                seen = own_by.get(&(canon, i as i64)).into_iter().flatten().map(|&[n, ot]| [n, ot, 1000]).collect();
            }
            if seen.is_empty() {
                if let Some(l) = links.get(&(v.book, v.chapter, v.verse, i as i64)) {
                    let confidence = if l.kind == ALIGN_SURE { 1000 } else { l.confidence_pm };
                    seen.extend(by_id.get(&l.src_word_id).map(|&(n, ot)| [n, ot, confidence]));
                }
            }
            let mut emitted: Vec<[i64; 2]> = Vec::with_capacity(seen.len());
            for [n, ot, confidence] in seen {
                if !emitted.contains(&[n, ot]) {
                    emitted.push([n, ot]);
                    v.strongs.push([i as i64, n, ot, confidence]);
                }
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn reader_parallel(state: State<'_, AppState>, versions: Vec<String>, book: i64, chapter: i64) -> Result<Vec<VersionColumn>> {
    let store = state.store()?;
    blocking(move || load_parallel(&store, &versions, book, chapter)).await
}

/// All versions of the package in a fixed order.
fn all_versions(store: &ContentStore) -> Result<Vec<String>> {
    let mut out = Vec::new();
    for db in crate::commands::bible::VERSION_DBS {
        if !store.has(db) {
            continue;
        }
        store.with(db, |c| {
            let mut stmt = c.prepare_cached("SELECT code FROM version ORDER BY id")?;
            for code in stmt.query_map([], |r| r.get::<_, String>(0))? {
                out.push(code?);
            }
            Ok(())
        })?;
    }
    out.extend(crate::modules::enabled_bibles().into_iter().map(|m| m.code));
    Ok(out)
}

pub fn load_compare(store: &ContentStore, canon_from: i64, canon_to: i64) -> Result<Vec<VersionColumn>> {
    let to = canon_to.max(canon_from).min(canon_from + MAX_COMPARE_VERSES - 1);
    compare_columns(all_versions(store)?, |code| {
        let with_aligns = code == "RNT1630" || code == "LUT1912";
        column(store, code, canon_from, to, with_aligns)
    })
}

/// The non-empty columns of `codes`. An edition that cannot be read (a module file missing, locked
/// or damaged) is left out instead of failing the whole comparison; only when every edition fails
/// is the first error returned.
fn compare_columns(codes: Vec<String>, mut load: impl FnMut(&str) -> Result<VersionColumn>) -> Result<Vec<VersionColumn>> {
    let mut out = Vec::new();
    let mut first_error = None;
    for code in codes {
        match load(&code) {
            Ok(col) if !col.verses.is_empty() => out.push(col),
            Ok(_) => {}
            Err(e) => {
                log::warn!("compare: edition {code} left out: {e}");
                first_error.get_or_insert(e);
            }
        }
    }
    match first_error {
        Some(e) if out.is_empty() => Err(e),
        _ => Ok(out),
    }
}

#[tauri::command]
pub async fn reader_compare(state: State<'_, AppState>, canon_from: i64, canon_to: i64) -> Result<Vec<VersionColumn>> {
    let store = state.store()?;
    blocking(move || load_compare(&store, canon_from, canon_to)).await
}

// ---------------------------------------------------------------------------------------------
// Cross references

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Crossref {
    pub anchor_ordinal: i64,
    /// English TSK anchor (KJV word); groups the references.
    pub anchor_word: String,
    /// Anchor in the language of the linked edition (or UI language); see `anchor_kind`.
    pub anchor_local: String,
    pub anchor_kind: AnchorKind,
    pub target_from: i64,
    pub target_to: i64,
    /// Text of the first target verses (at most three) in `preview_version`.
    pub preview: String,
    pub preview_version: String,
    /// Imported cross-reference module (short label); `None` for the built-in references.
    pub source: Option<String>,
}

/// Preview text in `version`; `None` if it lacks the verses (the caller falls back to Luther/KJV).
fn preview_text(store: &ContentStore, cache: &mut HashMap<String, Option<i64>>, version: &str, from: i64, to: i64) -> Result<Option<String>> {
    let to = to.max(from).min(from + PREVIEW_VERSES - 1);
    store.with(locate_version(version), |c| {
        let vid = match cache.get(version) {
            Some(v) => *v,
            None => {
                let v = version_id(c, version).ok();
                cache.insert(version.to_string(), v);
                v
            }
        };
        let Some(vid) = vid else { return Ok(None) };
        let verses = mapped_verses(c, vid, from, to, false)?;
        if verses.is_empty() {
            return Ok(None);
        }
        Ok(Some(verses.iter().map(|v| v.text.as_str()).collect::<Vec<_>>().join(" ")))
    })
}

pub fn load_crossrefs(store: &ContentStore, canon_id: i64, version: &str, lang: &str) -> Result<Vec<Crossref>> {
    let rows: Vec<(i64, String, i64, i64)> = store.with(Db::Bible, |c| {
        let mut stmt = c.prepare_cached(
            "SELECT anchor_ordinal, anchor_word, target_from, target_to FROM xref WHERE canon_id = ?1 ORDER BY anchor_ordinal, ordinal",
        )?;
        let rows = stmt.query_map([canon_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?;
        Ok(rows.take(MAX_CROSSREFS).collect::<std::result::Result<Vec<_>, _>>()?)
    })?;
    let mut seen = BTreeSet::new();
    let anchors: Vec<(i64, String)> = rows.iter().filter(|r| seen.insert(r.0)).map(|r| (r.0, r.1.clone())).collect();
    // Best effort: a missing table or verse leaves the English anchors.
    let local = localize_anchors(store, canon_id, version, lang, &anchors).unwrap_or_default();
    let fallback = if matches!(version, "M_LXXE" | "KJV" | "BSB") { "KJV" } else { "LUT1912" };
    let mut cache = HashMap::new();
    let mut out = Vec::with_capacity(rows.len());
    for (anchor_ordinal, anchor_word, target_from, target_to) in rows {
        let (preview, preview_version) = match preview_text(store, &mut cache, version, target_from, target_to)? {
            Some(t) => (t, version.to_string()),
            None => (preview_text(store, &mut cache, fallback, target_from, target_to)?.unwrap_or_default(), fallback.to_string()),
        };
        let (anchor_local, anchor_kind) = match local.get(&anchor_ordinal) {
            Some(l) => (l.text.clone(), l.kind),
            None => (anchor_word.clone(), AnchorKind::Source),
        };
        out.push(Crossref { anchor_ordinal, anchor_word, anchor_local, anchor_kind, target_from, target_to, preview, preview_version, source: None });
    }
    // Imported cross-reference modules follow, each with its label; targets already listed are skipped.
    if let Some(mods) = crate::modules::global() {
        for x in crate::modules::query::xrefs_for(&mods, canon_id, MAX_CROSSREFS) {
            if out.len() >= 2 * MAX_CROSSREFS || out.iter().any(|o| o.target_from == x.target_from && o.target_to == x.target_to) {
                continue;
            }
            let (preview, preview_version) = match preview_text(store, &mut cache, version, x.target_from, x.target_to)? {
                Some(t) => (t, version.to_string()),
                None => (preview_text(store, &mut cache, fallback, x.target_from, x.target_to)?.unwrap_or_default(), fallback.to_string()),
            };
            out.push(Crossref {
                anchor_ordinal: 1_000_000,
                anchor_word: String::new(),
                anchor_local: String::new(),
                anchor_kind: AnchorKind::Source,
                target_from: x.target_from,
                target_to: x.target_to,
                preview,
                preview_version,
                source: Some(if x.module.short.is_empty() { x.module.title } else { x.module.short }),
            });
        }
    }
    Ok(out)
}

#[tauri::command]
pub async fn reader_crossrefs(state: State<'_, AppState>, canon_id: i64, version: String, lang: Option<String>) -> Result<Vec<Crossref>> {
    let store = state.store()?;
    blocking(move || load_crossrefs(&store, canon_id, &version, lang.as_deref().unwrap_or("en"))).await
}

#[cfg(test)]
mod unit_tests {
    use super::*;

    #[test]
    fn decodes_word_ids_like_tokens_ts() {
        // KJV John 1:1 (start): [[0,2,356127],[1,3,2],[1,9,1],[1,3,2]] → 356126, 356127, 356127, 356128
        let mut ids = BTreeSet::new();
        token_word_ids("[[0,2,356127],[1,3,2],[1,9,1],[1,3,2]]", &mut ids);
        assert_eq!(ids.into_iter().collect::<Vec<_>>(), vec![356126, 356127, 356128]);
        // The confidence separator ends the deltas.
        let mut ids = BTreeSet::new();
        token_word_ids("[[0,5],[1,6,356147,0,100],[1,4,4,0,100]]", &mut ids);
        assert_eq!(ids.into_iter().collect::<Vec<_>>(), vec![356146, 356149]);
    }

    fn col(code: &str, verses: usize) -> VersionColumn {
        let verse = |n: i64| MappedVerse { book: 43, chapter: 3, verse: n, canon_ids: vec![43_003_000 + n], text: "x".into(), tokens_json: "[]".into(), aligns: vec![], strongs: vec![] };
        VersionColumn { version: code.into(), title: code.into(), lang: "en".into(), protected: false, verses: (1..=verses as i64).map(verse).collect() }
    }

    /// One unreadable edition (a broken module Bible) no longer fails the whole Compare panel.
    #[test]
    fn compare_leaves_out_unreadable_and_empty_editions() {
        let codes = || ["KJV", "M_BROKEN", "LUT1912", "EMPTY"].map(String::from).to_vec();
        let load = |code: &str| match code {
            "M_BROKEN" => Err(ContentError::Other("module file missing".into())),
            "EMPTY" => Ok(col(code, 0)),
            _ => Ok(col(code, 2)),
        };
        let cols = compare_columns(codes(), load).unwrap();
        assert_eq!(cols.iter().map(|c| c.version.as_str()).collect::<Vec<_>>(), ["KJV", "LUT1912"]);
        // Nothing readable at all: the error is reported, not an empty comparison.
        let err = compare_columns(vec!["M_BROKEN".into()], load).unwrap_err();
        assert!(err.to_string().contains("module file missing"));
        assert!(compare_columns(vec!["EMPTY".into()], load).unwrap().is_empty());
    }
}

#[cfg(test)]
mod run_tests {
    use super::*;

    #[test]
    fn align_kinds_and_likely_floor() {
        assert_eq!([align_kind("sicher"), align_kind("kandidat"), align_kind("praefix")], [ALIGN_SURE, ALIGN_CANDIDATE, ALIGN_PREFIX]);
        let link = |kind, confidence_pm| TokenLink { verse: 1, token: 0, src_word_id: 1, kind, confidence_pm };
        assert!(link(ALIGN_SURE, 300).likely());
        assert!(link(ALIGN_CANDIDATE, LIKELY_PM).likely());
        assert!(!link(ALIGN_CANDIDATE, LIKELY_PM - 1).likely());
        assert_eq!(LIKELY_PM, 500);
    }

    #[test]
    fn tokens_with_ids_marks_linked_tokens_only() {
        let set = tokens_with_ids([(3, "[[0,2,5],[1,3],[1,4,3,2]]")]);
        assert_eq!(set, [(3, 0), (3, 2)].into_iter().collect());
    }

    #[test]
    fn ids_split_into_close_runs() {
        let ids: BTreeSet<i64> = [1, 2, 5, 40, 49, 200, 201, 1000].into_iter().collect();
        assert_eq!(id_runs(&ids), vec![(1, 49), (200, 201), (1000, 1000)]);
        assert!(id_runs(&BTreeSet::new()).is_empty());
    }
}

#[cfg(all(test, has_material))]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn store() -> Option<ContentStore> {
        let dir = crate::content::locate_content_dir(None)
            .or_else(|| Some(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../content")))
            .filter(|d| d.join("bible.szdb").exists())?;
        Some(ContentStore::open(&dir).expect("Paket öffnen"))
    }

    #[test]
    fn luther_john_3_with_words_and_xrefs() {
        let Some(s) = store() else { return };
        let ch = load_chapter(&s, "LUT1912", 43, 3, Lang::De).unwrap();
        assert_eq!(ch.verses.len(), 36);
        assert!(ch.verses[15].text.starts_with("Also hat Gott die Welt geliebt"));
        // Luther's tokens carry only reliable alignments (about 280 words in John 3).
        assert!(ch.words.len() > 200, "words: {}", ch.words.len());
        assert!(ch.strongs.iter().any(|s| s.testament == "NT" && s.number == 25));
        assert!(ch.xrefs.iter().any(|x| x.canon_id == 43003016 && x.count > 3));
        assert!(ch.words.iter().any(|w| w.morph_label.as_ref().is_some_and(|m| m.lang == "de" && !m.fallback)));
        assert!(!ch.protected);
    }

    /// Polish interface: John 1:1 has Polish glosses for every word with a Polish source, Polish
    /// morphology for every code, and the English fallback only where Polish data is missing.
    #[test]
    fn interlinear_john_1_1_in_polish() {
        let Some(s) = store() else { return };
        let il = load_interlinear(&s, "LUT1912", 43, 1, Lang::Pl).unwrap();
        let v1: Vec<&WordInfo> = il.words.iter().filter(|w| w.canon_id == 43001001).collect();
        assert!(v1.len() >= 10, "{}", v1.len());
        let logos = v1.iter().find(|w| w.strong == Some(3056)).expect("λόγος");
        assert_eq!(logos.gloss.as_ref().map(|g| (g.text.trim_end_matches('.'), g.lang, g.fallback)), Some(("Słowo", "pl", false)));
        // The pure article G3588 may carry no Polish gloss at all (decision P-E1); every other word has one.
        let (articles, words): (Vec<&&WordInfo>, Vec<&&WordInfo>) = v1.iter().partition(|w| w.strong == Some(3588));
        assert!(words.iter().all(|w| w.gloss.as_ref().is_some_and(|g| !g.text.is_empty())));
        assert!(articles.iter().all(|w| w.gloss.as_ref().is_none_or(|g| g.lang == "pl" || g.fallback)));
        let pl = words.iter().filter(|w| w.gloss.as_ref().is_some_and(|g| !g.fallback)).count();
        assert!(pl * 10 >= words.len() * 8, "{pl} of {} Polish", words.len());
        assert!(v1.iter().all(|w| w.morph_label.as_ref().is_some_and(|m| m.lang == "pl" && !m.fallback)));
        assert_eq!(logos.morph_label.as_ref().unwrap().text, "rzeczownik · mianownik · liczba pojedyncza · rodzaj męski");
        let theos = il.strongs.iter().find(|s| s.testament == "NT" && s.number == 2316).expect("θεός");
        assert_eq!(theos.gloss.as_ref().map(|g| (g.text.as_str(), g.fallback)), Some(("Bóg", false)));
        let de = load_interlinear(&s, "LUT1912", 43, 1, Lang::De).unwrap();
        let logos_de = de.words.iter().find(|w| w.canon_id == 43001001 && w.strong == Some(3056)).unwrap();
        assert_eq!(logos_de.gloss.as_ref().map(|g| (g.lang, g.fallback)), Some(("de", false)));
    }

    /// The owner's report "not every word is linked": Luther's `tokens_json` links only some of the
    /// 16 words of John 1:1 (2 at first, more as the pipeline's alignment improves); with the
    /// alignments every word has a link, none twice, and its word is loaded.
    #[test]
    fn luther_john_1_1_links_every_word() {
        let Some(s) = store() else { return };
        let ch = load_chapter(&s, "LUT1912", 43, 1, Lang::De).unwrap();
        let v1 = &ch.verses[0];
        let token_ids = token_word_ids_each(&v1.tokens_json);
        assert_eq!(token_ids.len(), 16);
        let own = tokens_with_ids([(1, v1.tokens_json.as_str())]);
        let aligned: BTreeSet<i64> = ch.aligns.iter().filter(|a| a[0] == 1).map(|a| a[1]).collect();
        assert!((0..16).all(|i| own.contains(&(1, i)) || aligned.contains(&i)), "own {own:?}, aligned {aligned:?}");
        assert!(aligned.iter().all(|i| !own.contains(&(1, *i))), "an alignment repeats a token link");
        // "Wort" (token 4) is λόγος: a reliable link of its own, or else an alignment candidate.
        let wort = match ch.aligns.iter().find(|a| a[0] == 1 && a[1] == 4) {
            Some(a) => {
                assert_eq!(a[3], ALIGN_CANDIDATE);
                assert!(a[4] < 1000, "a candidate is not certain: {a:?}");
                vec![a[2]]
            }
            None => token_ids[4].clone(),
        };
        assert!(ch.words.iter().any(|w| wort.contains(&w.id) && w.strong == Some(3056)), "Wort → G3056: {wort:?}");
        assert!(ch.aligns.iter().filter(|a| a[0] == 1 && a[3] == ALIGN_CANDIDATE).all(|a| a[4] < 1000), "candidates below 1000");
        // Every linked word arrives with the chapter (tooltip without a further query).
        let words: BTreeSet<i64> = ch.words.iter().map(|w| w.id).collect();
        assert!(ch.aligns.iter().all(|a| words.contains(&a[2])));
        assert!(token_ids.iter().flatten().all(|id| words.contains(id)));
        // The Racovian NT (library.szdb) links the same way; tagged editions need nothing extra.
        assert!(!load_chapter(&s, "RNT1630", 43, 1, Lang::De).unwrap().aligns.is_empty());
        assert!(load_chapter(&s, "KJV", 43, 1, Lang::En).unwrap().aligns.is_empty());
    }

    #[test]
    fn bsb_psalm_3_headings_layout_notes() {
        let Some(s) = store() else { return };
        let ch = load_chapter(&s, "BSB", 19, 3, Lang::De).unwrap();
        assert_eq!(ch.verses[0].verse, 0, "Psalmtitel als Vers 0");
        assert!(ch.headings.iter().any(|h| h.kind == "s1"));
        assert!(ch.layout.iter().any(|l| l.style == "q1"));
        assert!(ch.layout.iter().any(|l| l.style == "d"));
        let bsb = load_chapter(&s, "BSB", 1, 1, Lang::De).unwrap();
        let n = bsb.notes.iter().find(|n| n.verse == 26).expect("Fußnote Gen 1,26");
        assert_eq!(n.letter.as_deref(), Some("a"));
    }

    #[test]
    fn kjv_red_letters_italics_token_strongs() {
        let Some(s) = store() else { return };
        let ch = load_chapter(&s, "KJV", 40, 5, Lang::De).unwrap();
        assert!(ch.red_letters.len() > 10);
        let kjv = load_chapter(&s, "KJV", 1, 1, Lang::De).unwrap();
        assert!(kjv.verses[0].tokens_json.contains(",-"), "Kursivwörter als negative Länge");
        let any_ts = (1..=50).any(|c| !load_chapter(&s, "KJV", 1, c, Lang::De).unwrap().token_strongs.is_empty());
        assert!(any_ts, "eigene Nummern der KJV in Genesis");
    }

    #[test]
    fn rnt_notes_have_letters() {
        let Some(s) = store() else { return };
        let ch = load_chapter(&s, "RNT1630", 43, 1, Lang::De).unwrap();
        assert!(!ch.protected, "the RNT is free since 2026-12-14");
        assert!(ch.verses.len() > 50);
        let v1: Vec<_> = ch.notes.iter().filter(|n| n.verse == 1).collect();
        assert_eq!(v1[0].letter.as_deref(), Some("a"));
        assert_eq!(v1[1].letter.as_deref(), Some("b"));
        assert!(v1[0].refs_json.as_deref().unwrap_or("").contains("66019013"));
    }

    #[test]
    fn lxx_chapter_loads() {
        let Some(s) = store() else { return };
        if !s.has(Db::LxxEn) {
            return;
        }
        let ch = load_chapter(&s, "M_LXXE", 1, 2, Lang::De).unwrap();
        assert!(!ch.verses.is_empty());
        assert!(ch.styles.iter().any(|st| st.kind == "i"));
    }

    #[test]
    fn interlinear_luther_has_candidates() {
        let Some(s) = store() else { return };
        let il = load_interlinear(&s, "LUT1912", 43, 1, Lang::De).unwrap();
        assert!(il.has_alignments);
        assert!(il.alignments.iter().any(|a| a.kind == "kandidat"));
        assert!(il.alignments.iter().any(|a| a.kind == "sicher"));
        assert!(!il.words.is_empty());
        let kjv = load_interlinear(&s, "KJV", 43, 1, Lang::De).unwrap();
        assert!(!kjv.has_alignments);
    }

    #[test]
    fn parallel_columns_carry_strongs_per_token() {
        let Some(s) = store() else { return };
        let cols = load_parallel(&s, &["KJV".into(), "LUT1912".into()], 43, 1).unwrap();
        let kjv = &cols[0].verses[0];
        // John 1:1 KJV "Word" = G3056, tagged (full confidence).
        assert!(kjv.strongs.iter().any(|t| t[1] == 3056 && t[2] == 0 && t[3] == 1000), "{:?}", kjv.strongs);
        // Luther 1912: the reliable words from the tokens (1000), every other word from its
        // alignment (a candidate's confidence); before, only "Gott" was linked in 1:1.
        let lut = &cols[1].verses[0];
        let tokens: BTreeSet<i64> = lut.strongs.iter().map(|t| t[0]).collect();
        assert!(tokens.len() >= 14, "{:?}", lut.strongs);
        let ch = load_chapter(&s, "LUT1912", 43, 1, Lang::De).unwrap();
        let own = tokens_with_ids([(1, ch.verses[0].tokens_json.as_str())]);
        for t in &lut.strongs {
            let rows: Vec<&[i64; 5]> = ch.aligns.iter().filter(|a| a[0] == 1 && a[1] == t[0]).collect();
            if own.contains(&(1, t[0])) || rows.is_empty() {
                assert_eq!(t[3], 1000, "reliable: {t:?}");
            } else {
                assert!(rows.iter().any(|a| t[3] == if a[3] == ALIGN_SURE { 1000 } else { a[4] }), "alignment's confidence: {t:?} {rows:?}");
                assert!(rows.iter().all(|a| a[3] != ALIGN_CANDIDATE || a[4] < 1000), "candidates below 1000: {rows:?}");
            }
        }
        // "Wort" (token 4) is λόγος, reliable or a likely candidate.
        let wort = lut.strongs.iter().find(|t| t[0] == 4).expect("Wort");
        assert_eq!((wort[1], wort[2]), (3056, 0));
        assert!(wort[3] > 900 && wort[3] <= 1000, "{wort:?}");
        assert!(lut.strongs.iter().any(|t| t[1] == 2316 && t[3] == 1000), "Gott, reliable");
        assert!(cols[1].verses.iter().all(|v| !v.strongs.is_empty()));
        let ot = load_parallel(&s, &["KJV".into()], 1, 1).unwrap();
        assert!(ot[0].verses[0].strongs.iter().any(|t| t[1] == 430 && t[2] == 1));
    }

    #[test]
    fn token_ids_per_token_match_the_set() {
        let json = "[[0,2,5],[1,3],[1,4,3,2],[1,-2,2,0,80]]";
        assert_eq!(token_word_ids_each(json), vec![vec![4], vec![], vec![6, 7], vec![8]]);
        let mut all = BTreeSet::new();
        token_word_ids(json, &mut all);
        assert_eq!(all.into_iter().collect::<Vec<_>>(), vec![4, 6, 7, 8]);
        assert!(token_word_ids_each("not json").is_empty());
    }

    #[test]
    fn parallel_psalm_3_aligns_over_canon() {
        let Some(s) = store() else { return };
        let cols = load_parallel(&s, &["KJV".into(), "LUT1912".into(), "RNT1630".into()], 19, 3).unwrap();
        assert_eq!(cols.len(), 3);
        // Luther has the psalm title as verse 1 with canon 19003000.
        let lut_title = cols[1].verses.iter().find(|v| v.canon_ids.contains(&19003000)).unwrap();
        assert_eq!(lut_title.verse, 1);
        assert!(cols[2].verses.is_empty(), "kein RNT im AT");
        assert!(load_parallel(&s, &vec!["KJV".to_string(); 7], 1, 1).is_err());
    }

    #[test]
    fn compare_john_1_1_all_versions_with_aligns() {
        let Some(s) = store() else { return };
        let cols = load_compare(&s, 43001001, 43001001).unwrap();
        let codes: Vec<_> = cols.iter().map(|c| c.version.as_str()).collect();
        assert!(codes.contains(&"RNT1630") && codes.contains(&"LUT1912") && codes.contains(&"KJV"), "{codes:?}");
        let rnt = cols.iter().find(|c| c.version == "RNT1630").unwrap();
        assert!(!rnt.verses[0].aligns.is_empty());
        let lut = cols.iter().find(|c| c.version == "LUT1912").unwrap();
        assert!(!lut.verses[0].aligns.is_empty());
        assert!(load_compare(&s, 43001001, 43001999).unwrap()[0].verses.len() as i64 <= MAX_COMPARE_VERSES);
    }

    #[test]
    fn compare_never_charges_the_read_guard() {
        let Some(s) = store() else { return };
        let before = guard::read_units_recorded(ReadKind::Excerpt);
        let cols = load_compare(&s, 43001001, 43001010).unwrap();
        let rnt = cols.iter().find(|c| c.version == "RNT1630").map_or(0, |c| c.verses.len());
        assert!(rnt >= 10, "{rnt}");
        assert!(cols.iter().all(|c| !c.protected));
        assert_eq!(guard::read_units_recorded(ReadKind::Excerpt), before);
    }

    #[test]
    fn crossrefs_john_1_1() {
        let Some(s) = store() else { return };
        let refs = load_crossrefs(&s, 43001001, "LUT1912", "de").unwrap();
        let gen = refs.iter().find(|r| r.target_from == 1001001).expect("Gen 1,1");
        assert!(gen.preview.starts_with("Am Anfang"));
        assert_eq!(gen.preview_version, "LUT1912");
        // The RNT has no OT: the preview of an Old Testament target falls back to Luther.
        let rnt = load_crossrefs(&s, 43001001, "RNT1630", "de").unwrap();
        assert_eq!(rnt.iter().find(|r| r.target_from == 1001001).unwrap().preview_version, "LUT1912");
    }
}
