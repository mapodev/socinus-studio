//! Lexicon and word study (PLAN §5.3): extended lexicon entry, word-study report per Strong number,
//! concordance (KWIC) pages and the "among the Socinians" work index.
//!
//! All aggregates come from the pre-computed tables in `studio.szdb` (`wordstudy/index.rs`).
//! Limits: concordance pages hold at most `MAX_PAGE` rows and only the editions of `bible.szdb`
//! (the Racovian NT has no alignment index); the work index returns titles, passages and counts, never work text.

pub mod chart;
pub mod index;
pub mod morph;
pub mod morph_labels;
pub mod text;
pub mod variants;

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use tauri::State;

use crate::commands::bible::version_id;
use crate::commands::blocking;
use crate::content::{ContentError, ContentStore, Db, Result};
use crate::AppState;
use text::{LText, Lang};
use variants::{cached, store_id, Recent};

/// Rows per concordance page.
pub const MAX_PAGE: i64 = 200;
/// Renderings per version in the report (the rest is counted in `forms`).
const MAX_RENDERINGS: usize = 60;
/// Most frequent morphology codes in the report.
const MAX_FORMS: usize = 40;
/// Works and sections per work in the work index.
const MAX_WORKS: usize = 120;
const MAX_SECTIONS: usize = 80;
/// Pseudo version for the source text in the concordance.
pub const SOURCE_TEXT: &str = "SRC";

fn check_testament(t: &str) -> Result<()> {
    if t == "OT" || t == "NT" {
        Ok(())
    } else {
        Err(ContentError::Other(format!("unknown testament {t}")))
    }
}

// --- Lexicon entry -----------------------------------------------------------------------------

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LexiconEntry {
    pub testament: String,
    pub number: i64,
    pub lemma: Option<String>,
    pub translit: Option<String>,
    pub pronunciation: Option<String>,
    pub gloss_en: Option<String>,
    pub def_en: Option<String>,
    pub gloss_de: Option<String>,
    pub def_de: Option<String>,
    pub def_de_source: Option<String>,
    pub gloss_pl: Option<String>,
    pub def_pl: Option<String>,
    pub pl_source: Option<String>,
    /// Kind of headword (`name`, `funktion`, `inhalt`, `ersatz`), from `strong_head_source`.
    pub head_class: Option<String>,
    /// Gloss and definition in the requested language, field by field with fallback flag.
    pub gloss: Option<LText>,
    pub def: Option<LText>,
}

pub fn lexicon_entry_in(store: &ContentStore, testament: &str, number: i64, lang: Lang) -> Result<Option<LexiconEntry>> {
    check_testament(testament)?;
    store.with(Db::Bible, |c| {
        let entry = c.query_row(
            "SELECT s.testament, s.number, s.lemma, s.translit, s.pronunciation, s.gloss_en, s.def_en,
                    s.gloss_de, s.def_de, s.def_de_source, p.gloss_pl, p.def_pl, p.source, h.klasse
               FROM strong s
               LEFT JOIN strong_pl p ON p.testament = s.testament AND p.number = s.number
               LEFT JOIN strong_head_source h ON h.testament = s.testament AND h.number = s.number
              WHERE s.testament = ?1 AND s.number = ?2",
            params![testament, number],
            |r| {
                Ok(LexiconEntry {
                    testament: r.get(0)?,
                    number: r.get(1)?,
                    lemma: r.get(2)?,
                    translit: r.get(3)?,
                    pronunciation: r.get(4)?,
                    gloss_en: r.get(5)?,
                    def_en: r.get(6)?,
                    gloss_de: r.get(7)?,
                    def_de: r.get(8)?,
                    def_de_source: r.get(9)?,
                    gloss_pl: r.get(10)?,
                    def_pl: r.get(11)?,
                    pl_source: r.get(12)?,
                    head_class: r.get(13)?,
                    gloss: None,
                    def: None,
                })
            },
        )
        .optional()?;
        Ok(entry.map(|mut e| {
            e.gloss = text::localized(lang, e.gloss_de.clone(), e.gloss_en.clone(), e.gloss_pl.clone());
            e.def = text::localized(lang, e.def_de.clone(), e.def_en.clone(), e.def_pl.clone());
            e
        }))
    })
}

#[tauri::command]
pub async fn lexicon_entry(state: State<'_, AppState>, testament: String, number: i64, lang: Option<Lang>) -> Result<Option<LexiconEntry>> {
    let store = state.store()?;
    blocking(move || lexicon_entry_in(&store, &testament, number, lang.unwrap_or(Lang::En))).await
}

// --- Word-study report -------------------------------------------------------------------------

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Count {
    pub key: String,
    pub n: i64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BookCount {
    pub book: i64,
    pub n: i64,
}

#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct AlignCounts {
    pub sicher: i64,
    pub kandidat: i64,
    pub praefix: i64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct VersionRenderings {
    pub version: String,
    /// Only the pre-computed word list, no alignment or passages (the Racovian NT is not aligned
    /// word by word).
    pub word_list_only: bool,
    /// Occurrences counted for this version.
    pub total: i64,
    /// Distinct renderings (the list may be shorter).
    pub forms: i64,
    pub untranslated: i64,
    pub items: Vec<Count>,
    /// Alignment levels of the occurrences; only for mechanically aligned versions.
    pub align: Option<AlignCounts>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MorphDimension {
    pub dim: String,
    pub values: Vec<Count>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WordStudy {
    pub testament: String,
    pub number: i64,
    pub total: i64,
    pub verses: i64,
    pub books: Vec<BookCount>,
    pub renderings: Vec<VersionRenderings>,
    pub morph: Vec<MorphDimension>,
    /// Most frequent morphology codes.
    pub forms: Vec<Count>,
    pub form_count: i64,
}

/// Renderings of one version from a `stats_json` object (`{"KJV": [["love", 55], …], "total": {…}, …}`).
fn renderings_from_stats(stats: &serde_json::Value, version: &str) -> Option<VersionRenderings> {
    let list = stats.get(version)?.as_array()?;
    let mut items: Vec<Count> = list
        .iter()
        .filter_map(|e| {
            let a = e.as_array()?;
            Some(Count { key: a.first()?.as_str()?.to_string(), n: a.get(1)?.as_i64()? })
        })
        .collect();
    items.sort_by(|a, b| b.n.cmp(&a.n).then_with(|| a.key.cmp(&b.key)));
    let num = |field: &str| stats.get(field).and_then(|t| t.get(version)).and_then(|v| v.as_i64());
    let total = num("total").unwrap_or_else(|| items.iter().map(|i| i.n).sum());
    let forms = num("forms").unwrap_or(items.len() as i64);
    items.truncate(MAX_RENDERINGS);
    Some(VersionRenderings {
        version: version.to_string(),
        word_list_only: false,
        total,
        forms,
        untranslated: num("untranslated").unwrap_or(0),
        items,
        align: None,
    })
}

const STATS_ORDER: [&str; 5] = ["LUT1912", "ELB1905", "KJV", "BSB", "PLBG"];

fn align_counts(studio: &Connection, testament: &str, number: i64, vid: i64) -> Result<Option<AlignCounts>> {
    let mut stmt = studio.prepare_cached(
        "SELECT a.kind, count(*) FROM ws_occurrence o
           JOIN ws_align a ON a.version_id = ?3 AND a.src_word_id = o.src_word_id
          WHERE o.testament = ?1 AND o.strong = ?2 GROUP BY a.kind",
    )?;
    let mut out = AlignCounts::default();
    let mut any = false;
    for row in stmt.query_map(params![testament, number, vid], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))? {
        let (kind, n) = row?;
        any = true;
        match kind.as_str() {
            "sicher" => out.sicher = n,
            "praefix" => out.praefix = n,
            _ => out.kandidat = n,
        }
    }
    Ok(any.then_some(out))
}

pub fn word_study_in(store: &ContentStore, testament: &str, number: i64) -> Result<WordStudy> {
    check_testament(testament)?;
    let stats: Option<String> = store.with(Db::Bible, |c| {
        Ok(c.query_row("SELECT stats_json FROM strong WHERE testament = ?1 AND number = ?2", params![testament, number], |r| r.get(0))
            .optional()?
            .flatten())
    })?;
    let stats: serde_json::Value = stats.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(serde_json::Value::Null);
    let version_ids: Vec<(String, Option<i64>)> = store.with(Db::Bible, |c| {
        Ok(STATS_ORDER.iter().map(|v| (v.to_string(), version_id(c, v).ok())).collect())
    })?;
    let rnt: Option<String> = if store.has(Db::Library) {
        store.with(Db::Library, |c| {
            Ok(c.query_row(
                "SELECT stats_json FROM strong_rendering WHERE testament = ?1 AND number = ?2",
                params![testament, number],
                |r| r.get(0),
            )
            .optional()?)
        })?
    } else {
        None
    };

    store.with(Db::Studio, |s| {
        let (total, verses): (i64, i64) = s.query_row(
            "SELECT count(*), count(DISTINCT canon_id) FROM ws_occurrence WHERE testament = ?1 AND strong = ?2",
            params![testament, number],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let books = {
            let mut stmt = s.prepare_cached("SELECT book, n FROM ws_book_count WHERE testament = ?1 AND strong = ?2 ORDER BY book")?;
            let rows = stmt.query_map(params![testament, number], |r| Ok(BookCount { book: r.get(0)?, n: r.get(1)? }))?;
            rows.collect::<std::result::Result<Vec<_>, _>>()?
        };

        let mut renderings = Vec::new();
        for (code, vid) in &version_ids {
            if let Some(mut r) = renderings_from_stats(&stats, code) {
                if let Some(vid) = vid {
                    r.align = align_counts(s, testament, number, *vid)?;
                }
                renderings.push(r);
            }
        }
        if let Some(r) = rnt.and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok()).and_then(|v| renderings_from_stats(&v, "RNT1630")) {
            renderings.insert(0, VersionRenderings { word_list_only: true, ..r });
        }

        // Morphology: counts per code, split by the pre-computed `morph_parse` fields.
        let mut by_code: Vec<(String, i64, [Option<String>; 11])> = Vec::new();
        {
            let mut stmt = s.prepare_cached(
                "SELECT o.morph, count(*), p.pos, p.stem, p.form, p.tense, p.voice, p.mood, p.case_, p.number, p.gender,
                        CAST(p.person AS TEXT), p.state
                   FROM ws_occurrence o
                   LEFT JOIN morph_parse p ON p.testament = o.testament AND p.code = o.morph
                  WHERE o.testament = ?1 AND o.strong = ?2 AND o.morph IS NOT NULL
                  GROUP BY o.morph",
            )?;
            let rows = stmt.query_map(params![testament, number], |r| {
                let mut f: [Option<String>; 11] = Default::default();
                for (i, slot) in f.iter_mut().enumerate() {
                    *slot = r.get(2 + i)?;
                }
                Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, f))
            })?;
            for row in rows {
                by_code.push(row?);
            }
        }
        const DIMS: [&str; 11] = ["pos", "stem", "form", "tense", "voice", "mood", "case", "number", "gender", "person", "state"];
        let mut morph = Vec::new();
        for (i, dim) in DIMS.iter().enumerate() {
            let mut acc: BTreeMap<String, i64> = BTreeMap::new();
            for (_, n, f) in &by_code {
                if let Some(v) = &f[i] {
                    if v != "unknown" {
                        *acc.entry(v.clone()).or_default() += n;
                    }
                }
            }
            if !acc.is_empty() {
                let mut values: Vec<Count> = acc.into_iter().map(|(key, n)| Count { key, n }).collect();
                values.sort_by(|a, b| b.n.cmp(&a.n).then_with(|| a.key.cmp(&b.key)));
                morph.push(MorphDimension { dim: dim.to_string(), values });
            }
        }
        let form_count = by_code.len() as i64;
        let mut forms: Vec<Count> = by_code.into_iter().map(|(key, n, _)| Count { key, n }).collect();
        forms.sort_by(|a, b| b.n.cmp(&a.n).then_with(|| a.key.cmp(&b.key)));
        forms.truncate(MAX_FORMS);

        Ok(WordStudy { testament: testament.to_string(), number, total, verses, books, renderings, morph, forms, form_count })
    })
}

#[tauri::command]
pub async fn word_study(state: State<'_, AppState>, testament: String, number: i64) -> Result<WordStudy> {
    let store = state.store()?;
    blocking(move || word_study_in(&store, &testament, number)).await
}

// --- Concordance (KWIC) ------------------------------------------------------------------------

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct KwicRow {
    pub canon_id: i64,
    pub src_word_id: i64,
    pub morph: Option<String>,
    /// Passage in the numbering of the chosen version (canonical for the source text).
    pub book: i64,
    pub chapter: i64,
    pub verse: i64,
    /// Verse text; empty when the version lacks the verse.
    pub text: String,
    /// Keyword in UTF-16 units: the source word itself (source text) or the first group of tokens
    /// linked to it (translations; `None` where the version does not align it).
    pub highlight: Option<(usize, usize)>,
    /// Alignment level in the chosen version (`sicher`, `kandidat`, `praefix`; `ohne` = not aligned).
    pub kind: Option<String>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ConcordancePage {
    pub total: i64,
    pub offset: i64,
    pub rows: Vec<KwicRow>,
}

#[derive(Clone)]
struct Occ {
    canon_id: i64,
    src_word_id: i64,
    morph: Option<String>,
    kind: Option<String>,
}

/// Everything that selects one concordance list (a reopened package is a new `store` generation).
#[derive(PartialEq)]
struct OccListKey {
    store: u64,
    testament: String,
    number: i64,
    vid: i64,
    from: i64,
    to: i64,
    kind: Option<String>,
    filter: Option<chart::OccFilter>,
}

/// The ordered occurrence lists behind the last concordances. The list scrolls in pages of 100;
/// each page used to recount the whole list and, under a chart slice, recompute the slice (sense
/// clustering, every verse's rendering) and rescan every occurrence. Now a list is read once and
/// pages are slices of it (G3588, the largest, is about 20,000 short rows).
static OCC_LISTS: Mutex<Recent<OccListKey, Arc<Vec<Occ>>>> = Mutex::new(Recent::new(8));

/// The occurrences of one concordance in order (canon, source word), filtered to a chart slice.
#[allow(clippy::too_many_arguments)]
fn occurrence_list(
    store: &ContentStore,
    testament: &str,
    number: i64,
    vid: i64,
    from: i64,
    to: i64,
    kind: Option<&str>,
    filter: Option<&chart::OccFilter>,
) -> Result<Arc<Vec<Occ>>> {
    let key = OccListKey {
        store: store_id(store),
        testament: testament.to_string(),
        number,
        vid,
        from,
        to,
        kind: kind.map(str::to_string),
        filter: filter.cloned(),
    };
    cached(&OCC_LISTS, key, || {
        let only = filter.map(|f| chart::filter_ids(store, testament, number, f)).transpose()?;
        let all = store.with(Db::Studio, |s| {
            let mut stmt = s.prepare_cached(
                "SELECT o.canon_id, o.src_word_id, o.morph, a.kind FROM ws_occurrence o
                   LEFT JOIN ws_align a ON a.version_id = ?3 AND a.src_word_id = o.src_word_id
                  WHERE o.testament = ?1 AND o.strong = ?2 AND o.canon_id BETWEEN ?4 AND ?5
                    AND (?6 IS NULL OR coalesce(a.kind, 'ohne') = ?6)
                  ORDER BY o.canon_id, o.src_word_id",
            )?;
            let rows = stmt.query_map(params![testament, number, vid, from, to, kind], |r| {
                Ok(Occ { canon_id: r.get(0)?, src_word_id: r.get(1)?, morph: r.get(2)?, kind: r.get(3)? })
            })?;
            let mut all = Vec::new();
            for row in rows {
                let o = row?;
                if only.as_ref().is_none_or(|ids| ids.contains(&o.src_word_id)) {
                    all.push(o);
                }
            }
            Ok(all)
        })?;
        Ok(Arc::new(all))
    })
}

#[allow(clippy::too_many_arguments)]
pub fn word_concordance_in(
    store: &ContentStore,
    testament: &str,
    number: i64,
    version: &str,
    book: Option<i64>,
    kind: Option<&str>,
    filter: Option<&chart::OccFilter>,
    offset: i64,
    limit: i64,
) -> Result<ConcordancePage> {
    check_testament(testament)?;
    if version != SOURCE_TEXT && crate::commands::bible::locate_version(version) != Db::Bible {
        return Err(ContentError::Other("no concordance for this edition (not aligned)".into()));
    }
    if let Some(k) = kind {
        if !matches!(k, "sicher" | "kandidat" | "praefix" | "ohne") {
            return Err(ContentError::Other(format!("unknown alignment level {k}")));
        }
    }
    let limit = limit.clamp(1, MAX_PAGE);
    let offset = offset.max(0);
    let source = version == SOURCE_TEXT;
    let vid = if source { -1 } else { store.with(Db::Bible, |c| version_id(c, version))? };
    let (from, to) = match book {
        Some(b) => (b * 1_000_000, b * 1_000_000 + 999_999),
        None => (0, i64::MAX),
    };
    let kind = if source { None } else { kind };
    let list = occurrence_list(store, testament, number, vid, from, to, kind, filter)?;
    let total = list.len() as i64;
    let occ: Vec<Occ> = list.iter().skip(offset as usize).take(limit as usize).cloned().collect();

    let rows = store.with(Db::Bible, |c| {
        let mut out = Vec::with_capacity(occ.len());
        if source {
            let mut stmt = c.prepare_cached(
                "SELECT id, surface FROM src_word WHERE canon_id = ?1 AND (testament = 'OT' OR text_witness LIKE '%K%') ORDER BY ordinal",
            )?;
            for o in occ {
                let words = stmt.query_map([o.canon_id], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
                let mut text = String::new();
                let mut highlight = None;
                for w in words {
                    let (id, surface) = w?;
                    if !text.is_empty() {
                        text.push(' ');
                    }
                    let clean: String = surface.chars().filter(|ch| *ch != '/' && *ch != '\\').collect();
                    let start = text.encode_utf16().count();
                    text.push_str(&clean);
                    if id == o.src_word_id {
                        highlight = Some((start, text.encode_utf16().count()));
                    }
                }
                out.push(KwicRow {
                    canon_id: o.canon_id,
                    src_word_id: o.src_word_id,
                    morph: o.morph,
                    book: o.canon_id / 1_000_000,
                    chapter: o.canon_id / 1_000 % 1_000,
                    verse: o.canon_id % 1_000,
                    text,
                    highlight,
                    kind: None,
                });
            }
        } else {
            let mut stmt = c.prepare_cached(
                "SELECT local_book, local_chapter, local_verse, text, tokens_json FROM verse
                  WHERE version_id = ?1 AND canon_id = ?2 ORDER BY local_book, local_chapter, local_verse LIMIT 1",
            )?;
            for o in occ {
                let verse = stmt
                    .query_row(params![vid, o.canon_id], |r| {
                        Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?, r.get::<_, String>(3)?, r.get::<_, String>(4)?))
                    })
                    .optional()?;
                let (book, chapter, verse, text, tokens) = verse.unwrap_or((
                    o.canon_id / 1_000_000,
                    o.canon_id / 1_000 % 1_000,
                    o.canon_id % 1_000,
                    String::new(),
                    String::new(),
                ));
                let highlight = chart::keyword_range(&text, &tokens, o.src_word_id);
                out.push(KwicRow {
                    canon_id: o.canon_id,
                    src_word_id: o.src_word_id,
                    morph: o.morph,
                    book,
                    chapter,
                    verse,
                    text,
                    highlight,
                    kind: o.kind.or_else(|| Some("ohne".into())),
                });
            }
        }
        Ok(out)
    })?;
    Ok(ConcordancePage { total, offset, rows })
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn word_concordance(
    state: State<'_, AppState>,
    testament: String,
    number: i64,
    version: String,
    book: Option<i64>,
    kind: Option<String>,
    filter: Option<chart::OccFilter>,
    offset: i64,
    limit: i64,
) -> Result<ConcordancePage> {
    let store = state.store()?;
    blocking(move || word_concordance_in(&store, &testament, number, &version, book, kind.as_deref(), filter.as_ref(), offset, limit)).await
}

/// Most numbered senses of one lexicon entry counted per call.
const MAX_SENSES: usize = 100;
/// Most canon ranges per sense (as for a `verses` chart filter).
const MAX_SENSE_RANGES: usize = 400;

/// Occurrences of the word in the passages each numbered lexicon sense cites (`senses[i]` = the
/// canon ranges of sense i), from one pass over the cached source-text list. The senses list used
/// to send one filtered concordance request per sense just to read its total.
pub fn word_sense_counts_in(store: &ContentStore, testament: &str, number: i64, senses: &[Vec<(i64, i64)>]) -> Result<Vec<i64>> {
    check_testament(testament)?;
    if senses.len() > MAX_SENSES || senses.iter().any(|r| r.len() > MAX_SENSE_RANGES) {
        return Err(ContentError::Other("too many senses".into()));
    }
    if senses.iter().all(Vec::is_empty) {
        return Ok(vec![0; senses.len()]);
    }
    let list = occurrence_list(store, testament, number, -1, 0, i64::MAX, None, None)?;
    Ok(senses
        .iter()
        .map(|ranges| list.iter().filter(|o| ranges.iter().any(|(a, b)| (*a..=*b).contains(&o.canon_id))).count() as i64)
        .collect())
}

#[tauri::command]
pub async fn word_sense_counts(state: State<'_, AppState>, testament: String, number: i64, senses: Vec<Vec<(i64, i64)>>) -> Result<Vec<i64>> {
    let store = state.store()?;
    blocking(move || word_sense_counts_in(&store, &testament, number, &senses)).await
}

// --- Among the Socinians: work passages on verses with this word -------------------------------

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WorkSectionHit {
    pub section_id: i64,
    pub title: Option<String>,
    /// First block with a reference (target for `openWork`).
    pub block_id: i64,
    pub refs: i64,
    /// Verses (canon IDs) with this word cited in the section, at most a few.
    pub canon_ids: Vec<i64>,
    pub verse_count: i64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WorkHit {
    pub work_id: i64,
    pub title: String,
    pub author: Option<String>,
    pub year: Option<i64>,
    pub refs: i64,
    pub sections: Vec<WorkSectionHit>,
    /// Sections beyond the returned list.
    pub more_sections: i64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WorksResult {
    pub lang: String,
    pub total_refs: i64,
    pub works: Vec<WorkHit>,
    pub more_works: i64,
}

/// The block that comes first in its section, of a comma-separated list of block ids.
fn first_block(c: &Connection, blocks: &str) -> Result<i64> {
    let ids: Vec<i64> = blocks.split(',').filter_map(|x| x.parse().ok()).collect();
    if let [only] = ids[..] {
        return Ok(only);
    }
    let mut stmt = c.prepare_cached("SELECT ordinal FROM block WHERE id = ?1")?;
    let mut best: Option<(i64, i64)> = None;
    for id in ids {
        let at = (stmt.query_row([id], |r| r.get(0))?, id);
        best = Some(best.map_or(at, |b| b.min(at)));
    }
    best.map(|b| b.1).ok_or_else(|| ContentError::Other("reference without a block".into()))
}

pub fn word_works_in(store: &ContentStore, testament: &str, number: i64, lang: &str) -> Result<WorksResult> {
    check_testament(testament)?;
    if lang != "de" && lang != "en" {
        return Err(ContentError::Other(format!("no work index for language {lang}")));
    }
    // (work, section) → (blocks, refs, canon ids)
    let hits: Vec<(i64, i64, String, i64, String)> = store.with(Db::Studio, |s| {
        let mut stmt = s.prepare_cached(
            "SELECT r.work_id, r.section_id, group_concat(DISTINCT r.block_id), count(DISTINCT r.ref_id), group_concat(DISTINCT r.canon_id)
               FROM ws_ref r
              WHERE r.lang = ?3 AND r.canon_id IN (SELECT canon_id FROM ws_occurrence WHERE testament = ?1 AND strong = ?2)
              GROUP BY r.work_id, r.section_id",
        )?;
        let rows = stmt.query_map(params![testament, number, lang], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))?;
        Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
    })?;

    let mut works: BTreeMap<i64, Vec<(i64, String, i64, Vec<i64>)>> = BTreeMap::new();
    let mut total_refs = 0;
    for (work, section, blocks, refs, canon) in hits {
        let mut ids: Vec<i64> = canon.split(',').filter_map(|x| x.parse().ok()).collect();
        ids.sort_unstable();
        total_refs += refs;
        works.entry(work).or_default().push((section, blocks, refs, ids));
    }
    let mut ranked: Vec<(i64, i64, Vec<(i64, String, i64, Vec<i64>)>)> =
        works.into_iter().map(|(w, secs)| (w, secs.iter().map(|s| s.2).sum::<i64>(), secs)).collect();
    ranked.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    let more_works = ranked.len().saturating_sub(MAX_WORKS) as i64;
    ranked.truncate(MAX_WORKS);

    let works = store.with(Db::Library, |c| {
        let mut work_stmt = c.prepare_cached("SELECT title, author, year_orig FROM work WHERE id = ?1")?;
        let mut sec_stmt = c.prepare_cached("SELECT title, ordinal FROM section WHERE id = ?1")?;
        let mut out = Vec::with_capacity(ranked.len());
        for (work_id, refs, secs) in ranked {
            let (title, author, year) = work_stmt
                .query_row([work_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, Option<i64>>(2)?)))?;
            // Order of the work: by ordinal, never by id (docs/adr/0014).
            let mut ordered = Vec::with_capacity(secs.len());
            for sec in secs {
                let (title, ord): (Option<String>, i64) = sec_stmt.query_row([sec.0], |r| Ok((r.get(0)?, r.get(1)?)))?;
                ordered.push((ord, title, sec));
            }
            ordered.sort_by_key(|s| s.0);
            let more_sections = ordered.len().saturating_sub(MAX_SECTIONS) as i64;
            ordered.truncate(MAX_SECTIONS);
            let mut sections = Vec::with_capacity(ordered.len());
            for (_, title, (section_id, blocks, refs, ids)) in ordered {
                let block_id = first_block(c, &blocks)?;
                let verse_count = ids.len() as i64;
                sections.push(WorkSectionHit {
                    section_id,
                    title,
                    block_id,
                    refs,
                    canon_ids: ids.into_iter().take(6).collect(),
                    verse_count,
                });
            }
            out.push(WorkHit { work_id, title, author, year, refs, sections, more_sections });
        }
        Ok(out)
    })?;
    Ok(WorksResult { lang: lang.to_string(), total_refs, works, more_works })
}

#[tauri::command]
pub async fn word_works(state: State<'_, AppState>, testament: String, number: i64, lang: String) -> Result<WorksResult> {
    let store = state.store()?;
    blocking(move || word_works_in(&store, &testament, number, &lang)).await
}

#[cfg(all(test, has_material))]
mod tests {
    use super::*;
    use crate::content::locate_content_dir;

    fn store() -> Option<ContentStore> {
        let dir = locate_content_dir(None)?;
        let store = ContentStore::open(&dir).expect("open content package");
        let has_index = store
            .with(Db::Studio, |c| Ok(c.query_row("SELECT count(*) FROM sqlite_master WHERE name = 'ws_occurrence'", [], |r| r.get::<_, i64>(0))?))
            .unwrap();
        if has_index == 0 {
            eprintln!("package without word-study index, skipped");
            return None;
        }
        Some(store)
    }

    #[test]
    fn agape_report() {
        let Some(store) = store() else { return };
        let ws = word_study_in(&store, "NT", 26).unwrap();
        assert!(ws.total > 100, "G26 occurrences {}", ws.total);
        assert_eq!(ws.books.iter().map(|b| b.n).sum::<i64>(), ws.total);
        assert!(ws.books.iter().all(|b| (40..=66).contains(&b.book)));
        let lut = ws.renderings.iter().find(|r| r.version == "LUT1912").expect("Luther");
        assert!(lut.items.iter().any(|i| i.key.to_lowercase() == "liebe"), "{:?}", lut.items);
        assert!(lut.align.as_ref().map(|a| a.sicher).unwrap_or(0) > 50);
        assert!(ws.renderings.iter().any(|r| r.version == "RNT1630" && r.word_list_only));
        let case = ws.morph.iter().find(|d| d.dim == "case").expect("case distribution");
        assert!(case.values.iter().any(|v| v.key == "genitive"));
        assert_eq!(ws.morph.iter().find(|d| d.dim == "pos").unwrap().values[0].key, "noun");
    }

    #[test]
    fn hebrew_report_has_stems() {
        let Some(store) = store() else { return };
        let ws = word_study_in(&store, "OT", 1254).unwrap(); // bara, create
        assert!(ws.total > 40);
        let stem = ws.morph.iter().find(|d| d.dim == "stem").expect("stems");
        assert_eq!(stem.values[0].key, "qal");
        let unknown: i64 = store
            .with(Db::Studio, |c| Ok(c.query_row("SELECT count(*) FROM morph_parse WHERE pos = 'unknown'", [], |r| r.get(0))?))
            .unwrap();
        let all: i64 = store.with(Db::Studio, |c| Ok(c.query_row("SELECT count(*) FROM morph_parse", [], |r| r.get(0))?)).unwrap();
        assert!(all > 3000 && unknown * 100 < all, "{unknown} of {all} codes unknown");
    }

    #[test]
    fn concordance_pages() {
        let Some(store) = store() else { return };
        let page = word_concordance_in(&store, "NT", 26, "LUT1912", None, None, None, 0, 50).unwrap();
        assert!(page.total > 100);
        assert_eq!(page.rows.len(), 50);
        assert!(page.rows.windows(2).all(|w| w[0].canon_id <= w[1].canon_id));
        assert!(page.rows.iter().filter(|r| !r.text.is_empty()).count() > 40);
        let john = word_concordance_in(&store, "NT", 26, "LUT1912", Some(43), None, None, 0, 200).unwrap();
        assert!(john.total > 0 && john.rows.iter().all(|r| r.canon_id / 1_000_000 == 43));
        let sure = word_concordance_in(&store, "NT", 26, "LUT1912", None, Some("sicher"), None, 0, 200).unwrap();
        assert!(sure.total > 0 && sure.total < page.total && sure.rows.iter().all(|r| r.kind.as_deref() == Some("sicher")));
        let src = word_concordance_in(&store, "NT", 26, SOURCE_TEXT, None, None, None, 0, 5).unwrap();
        let r = &src.rows[0];
        let (a, b) = r.highlight.expect("highlight");
        let word: String = String::from_utf16(&r.text.encode_utf16().collect::<Vec<_>>()[a..b]).unwrap();
        assert!(tonos(&word).starts_with("ἀγάπ"), "{word}");
        assert_eq!(word_concordance_in(&store, "NT", 2316, "LUT1912", None, None, None, 0, 10_000).unwrap().rows.len() as i64, MAX_PAGE); // theos: > 1000
        assert!(word_concordance_in(&store, "NT", 26, "RNT1630", None, None, None, 0, 10).is_err());
        assert!(word_concordance_in(&store, "NT", 26, "LUT1912", None, Some("x"), None, 0, 10).is_err());
    }

    /// A filtered concordance reads its list once: later pages are slices of the cached list, and
    /// the per-sense counts match the totals of the filtered concordance they stand for.
    #[test]
    fn concordance_pages_share_one_list() {
        let Some(store) = store() else { return };
        let filter = chart::OccFilter { dim: "corpus".into(), keys: vec!["43".into(), "62".into()], version: None, sub: None, ranges: vec![] };
        let first = word_concordance_in(&store, "NT", 26, "LUT1912", None, None, Some(&filter), 0, 10).unwrap();
        assert!(first.total > 10 && first.rows.iter().all(|r| matches!(r.canon_id / 1_000_000, 43 | 62)));
        let a = occurrence_list(&store, "NT", 26, store.with(Db::Bible, |c| version_id(c, "LUT1912")).unwrap(), 0, i64::MAX, None, Some(&filter)).unwrap();
        let second = word_concordance_in(&store, "NT", 26, "LUT1912", None, None, Some(&filter), 10, 10).unwrap();
        let b = occurrence_list(&store, "NT", 26, store.with(Db::Bible, |c| version_id(c, "LUT1912")).unwrap(), 0, i64::MAX, None, Some(&filter)).unwrap();
        assert!(Arc::ptr_eq(&a, &b), "the second page rebuilt the list");
        assert_eq!(second.total, first.total);
        assert_eq!(second.rows[0].src_word_id, a[10].src_word_id);
        // Translations carry the keyword range, not the token array.
        let k = first.rows.iter().find_map(|r| r.highlight.map(|(x, y)| String::from_utf16(&r.text.encode_utf16().collect::<Vec<_>>()[x..y]).unwrap()));
        assert!(k.is_some_and(|w| w.to_lowercase().contains("lieb")), "no keyword in the first rows");

        let senses = vec![vec![(43_000_000, 43_999_999)], vec![], vec![(62_000_000, 62_999_999), (45_000_000, 45_999_999)]];
        let counts = word_sense_counts_in(&store, "NT", 26, &senses).unwrap();
        for (ranges, n) in senses.iter().zip(&counts) {
            let f = chart::OccFilter { dim: "verses".into(), keys: vec![], version: None, sub: None, ranges: ranges.clone() };
            let total = if ranges.is_empty() { 0 } else { word_concordance_in(&store, "NT", 26, SOURCE_TEXT, None, None, Some(&f), 0, 1).unwrap().total };
            assert_eq!(*n, total, "{ranges:?}");
        }
        assert!(counts[0] > 0 && counts[1] == 0);
        assert!(word_sense_counts_in(&store, "NT", 26, &vec![vec![(1, 2)]; MAX_SENSES + 1]).is_err());
    }

    /// The sources write the acute as oxia (U+1F71); the literals here use tonos (U+03AC).
    fn tonos(s: &str) -> String {
        s.replace('\u{1F71}', "\u{3AC}")
    }

    #[test]
    fn works_index() {
        let Some(store) = store() else { return };
        let res = word_works_in(&store, "NT", 26, "de").unwrap();
        assert!(res.total_refs > 10 && !res.works.is_empty());
        let w = &res.works[0];
        assert!(!w.title.is_empty() && !w.sections.is_empty());
        assert!(w.sections.iter().all(|s| !s.canon_ids.is_empty() && s.block_id > 0));
        assert!(word_works_in(&store, "NT", 26, "pl").is_err());
    }

    #[test]
    fn lexicon_entry_has_polish() {
        let Some(store) = store() else { return };
        let e = lexicon_entry_in(&store, "NT", 26, Lang::Pl).unwrap().unwrap();
        assert_eq!(e.lemma.as_deref().map(tonos).as_deref(), Some("ἀγάπη"));
        assert!(e.gloss_pl.is_some() && e.gloss_de.is_some());
        assert_eq!(e.gloss.as_ref().map(|g| (g.text.as_str(), g.lang, g.fallback)), Some(("miłość", "pl", false)));
        assert!(lexicon_entry_in(&store, "XX", 26, Lang::De).is_err());
    }

    /// G3056 (λόγος) and H430 (אֱלֹהִים) are fully localised in German and Polish.
    #[test]
    fn logos_and_elohim_in_every_language() {
        let Some(store) = store() else { return };
        for (t, n, de, pl) in [("NT", 3056, "Wort", "słowo"), ("OT", 430, "Gott", "Bóg")] {
            for (lang, want) in [(Lang::De, de), (Lang::Pl, pl)] {
                let e = lexicon_entry_in(&store, t, n, lang).unwrap().unwrap();
                let g = e.gloss.expect("gloss");
                assert_eq!((g.text.as_str(), g.lang, g.fallback), (want, lang.code(), false), "{t}{n} {lang:?}");
                let d = e.def.expect("definition");
                assert_eq!((d.lang, d.fallback), (lang.code(), false), "{t}{n} {lang:?} definition");
            }
            let en = lexicon_entry_in(&store, t, n, Lang::En).unwrap().unwrap();
            assert!(!en.gloss.unwrap().fallback && !en.def.unwrap().fallback);
        }
    }

    /// Where the interface language has no text, the field falls back to English and says so;
    /// the other field of the same entry stays in the interface language.
    #[test]
    fn missing_fields_fall_back_flagged() {
        let Some(store) = store() else { return };
        // G2 (Aaron): Polish definition, no Polish gloss in the current data.
        let e = lexicon_entry_in(&store, "NT", 2, Lang::Pl).unwrap().unwrap();
        if e.gloss_pl.is_none() {
            let g = e.gloss.unwrap();
            assert_eq!((g.lang, g.fallback), ("en", true));
        }
        if e.def_pl.is_some() {
            assert_eq!(e.def.unwrap().lang, "pl");
        }
        // G4: no German gloss.
        let e = lexicon_entry_in(&store, "NT", 4, Lang::De).unwrap().unwrap();
        if e.gloss_de.is_none() {
            let g = e.gloss.unwrap();
            assert_eq!((g.text.as_str(), g.lang, g.fallback), ("not burdensome", "en", true));
        }
    }

    /// Share of lexicon entries whose gloss and definition are in the interface language (not a
    /// fallback). Printed for every package; enforced once the C5-studio overlay is packed
    /// (`meta.lexicon_overlay`), which completes German and Polish.
    #[test]
    fn lexicon_coverage_in_german_and_polish() {
        let Some(store) = store() else { return };
        let (overlay, keys) = store
            .with(Db::Bible, |c| {
                let overlay = text::has_table(c, "meta")
                    && c.query_row("SELECT count(*) FROM meta WHERE key = 'lexicon_overlay'", [], |r| r.get::<_, i64>(0))? > 0;
                let mut stmt = c.prepare("SELECT testament, number FROM strong WHERE coalesce(gloss_en, '') <> '' OR coalesce(def_en, '') <> ''")?;
                let keys = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?.collect::<std::result::Result<Vec<_>, _>>()?;
                Ok((overlay, keys))
            })
            .unwrap();
        for lang in [Lang::De, Lang::Pl] {
            let (mut gloss, mut def, mut with_def) = (0usize, 0usize, 0usize);
            store
                .with(Db::Bible, |c| {
                    for (t, n) in &keys {
                        let (g, d) = text::strong_text(c, lang, t, *n)?;
                        gloss += g.is_some_and(|g| !g.fallback) as usize;
                        if let Some(d) = d {
                            with_def += 1;
                            def += !d.fallback as usize;
                        }
                    }
                    Ok(())
                })
                .unwrap();
            let pct = |a: usize, b: usize| 100.0 * a as f64 / b.max(1) as f64;
            eprintln!(
                "lexicon {lang:?}: gloss {gloss}/{} ({:.1} %), definition {def}/{with_def} ({:.1} %), overlay {overlay}",
                keys.len(),
                pct(gloss, keys.len()),
                pct(def, with_def)
            );
            if overlay {
                assert!(pct(gloss, keys.len()) >= 99.0 && pct(def, with_def) >= 99.0, "{lang:?} coverage below 99 %");
            }
        }
    }

    /// Polish morphology labels exist for every code used in the source text (rule-based).
    #[test]
    fn every_source_morph_code_has_a_polish_label() {
        let Some(store) = store() else { return };
        let codes: Vec<(String, String)> = store
            .with(Db::Bible, |c| {
                let mut stmt = c.prepare("SELECT DISTINCT testament, morph FROM src_word WHERE morph IS NOT NULL AND morph <> ''")?;
                let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
                Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
            })
            .unwrap();
        assert!(codes.len() > 3000);
        let (labelled, fallback) = store
            .with(Db::Bible, |c| {
                let mut words = text::WordText::new(c, Lang::Pl);
                let (mut ok, mut fb) = (0, Vec::new());
                for (t, code) in &codes {
                    match words.morph(t, code)? {
                        Some(l) if !l.fallback && l.lang == "pl" => ok += 1,
                        _ => fb.push(code.clone()),
                    }
                }
                Ok((ok, fb))
            })
            .unwrap();
        assert!(fallback.len() * 1000 <= codes.len(), "{} of {} codes without Polish label: {:?}", fallback.len(), codes.len(), &fallback[..fallback.len().min(20)]);
        assert!(labelled > 3000);
    }
}
