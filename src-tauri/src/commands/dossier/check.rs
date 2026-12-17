//! "Check my document" against the dispute dossiers (FEATURES N02 badges, B11).
//!
//! A note, study or sermon sends the passages it cites; the answer lists every cited passage that
//! has a dispute dossier with
//! - the dossier's **index data** only (id, label, title: link text from `data/dossiers.json`),
//! - the **identity** of its key original-language terms (testament + Strong number, with free
//!   lexicon data: lemma, transliteration, gloss). The dossier's notes on the terms are dossier
//!   text and are dropped before anything else happens,
//! - how the Greek editions differ there (TAGNT witness counts: words only in the TR, only in NA,
//!   read differently; whether a difference affects the translation).
//!
//! No dossier text leaves through this command: the full text stays behind `dossier_get` /
//! `dossier_embeds`. The key-term identities are still data taken from `dossiers.szdb` (which words
//! a dossier turns on), so they are charged like the other guarded dossier output (owner decision
//! 2026-12-17): each dossier whose terms are served counts once against the dossier read pot
//! (`guard::check_dossier`, distinct dossiers per hour and day, the same pot as opening the
//! dossier). When the pot is used up (or the guard is locked), the terms of that and every further
//! dossier are left out and [`DossierCheck::terms_paused`] carries the guard's message; the index
//! data (titles, labels: bundled link text) and the edition differences (free TAGNT data) stay.
//! Results are bounded:
//! at most [`CHECK_MAX_PASSAGES`] distinct passages per call (more are dropped, `truncated`),
//! [`CHECK_DOSSIERS_PER_PASSAGE`] dossiers and [`CHECK_TERMS_PER_PASSAGE`] terms per passage; a
//! request of more than [`CHECK_MAX_INPUT`] ranges is refused.

use std::collections::{HashMap, HashSet};

use rusqlite::Connection;
use serde::Serialize;
use tauri::State;

use super::{doc_in, enrich_terms, overlapping, ui_code, KeyTerm, Range};
use crate::commands::blocking;
use crate::commands::context::{self, DossierLink};
use crate::commands::textcrit::{self, corpus::Corpus};
use crate::commands::wordstudy::text::LText;
use crate::content::{ContentError, ContentStore, Db, Result};
use crate::AppState;

/// Distinct passages checked per call (a long study document cites far fewer).
pub const CHECK_MAX_PASSAGES: usize = 200;
/// Ranges accepted per request (before removing duplicates); more is refused.
pub const CHECK_MAX_INPUT: usize = 2_000;
/// Dossiers listed per passage (a whole chapter may touch several).
pub const CHECK_DOSSIERS_PER_PASSAGE: usize = 3;
/// Key terms listed per passage.
pub const CHECK_TERMS_PER_PASSAGE: usize = 4;

/// A dossier at a cited passage: link text only (the badge shows the title).
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CheckDossier {
    pub id: String,
    pub label: String,
    pub title: String,
}

/// A key original-language term of a dossier: which word, with free lexicon data. Never the
/// dossier's note on it.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CheckTerm {
    pub testament: String,
    pub strong: i64,
    pub lemma: Option<String>,
    pub translit: Option<String>,
    pub gloss: Option<LText>,
}

/// How the Greek editions differ in the disputed verses (STEPBible TAGNT, NT only).
#[derive(Serialize, Debug, Clone, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EditionDifferences {
    /// Verses with at least one difference.
    pub verses: u32,
    /// Words only in the TR/KJV text.
    pub tr: u32,
    /// Words only in NA.
    pub na: u32,
    /// NA words where the TR reads differently.
    pub diff: u32,
    /// At least one difference affects the translation.
    pub major: bool,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CheckEntry {
    /// The passage as cited in the document.
    pub canon_from: i64,
    pub canon_to: i64,
    pub dossiers: Vec<CheckDossier>,
    /// Further dossiers on the passage beyond [`CHECK_DOSSIERS_PER_PASSAGE`].
    pub more_dossiers: u32,
    pub terms: Vec<CheckTerm>,
    /// `None` outside the NT, without the TAGNT data, or when the editions agree.
    pub differences: Option<EditionDifferences>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DossierCheck {
    /// Distinct passages checked ("12 cited passages").
    pub checked: u32,
    /// Of these, passages with a dossier ("3 … are disputed") = `entries.len()`.
    pub disputed: u32,
    /// Disputed passages in document order.
    pub entries: Vec<CheckEntry>,
    /// More than [`CHECK_MAX_PASSAGES`] distinct passages: the rest was not checked.
    pub truncated: bool,
    /// The dossier package is not installed: no key terms.
    pub dossiers_missing: bool,
    /// The dossier read pot refused a dossier's key terms (`[read-pause:…]` or the guard lock):
    /// the terms of that and every further dossier were left out. `None` when all were served.
    pub terms_paused: Option<String>,
}

/// Whether a range is a passage of the canon (verse 0 = whole chapter is allowed).
fn plausible(from: i64, to: i64) -> bool {
    (1_000_000..=66_999_999).contains(&from) && (1_000_000..=66_999_999).contains(&to) && from <= to
}

/// Valid ranges, normalised (from ≤ to) and without duplicates, in document order.
pub fn distinct_ranges(ranges: &[Range]) -> Vec<(i64, i64)> {
    let mut seen = HashSet::new();
    ranges
        .iter()
        .map(|r| (r.canon_from.min(r.canon_to), r.canon_from.max(r.canon_to)))
        .filter(|&(f, t)| plausible(f, t) && seen.insert((f, t)))
        .collect()
}

/// The key terms of a dossier from the package connection, notes removed.
pub fn key_terms_in(c: &Connection, id: &str) -> Result<Vec<KeyTerm>> {
    let Some(doc) = doc_in(c, id, "en")? else { return Ok(Vec::new()) };
    Ok(doc.key_terms.into_iter().map(|k| KeyTerm { note: String::new(), ..k }).collect())
}

fn to_check_term(k: KeyTerm) -> CheckTerm {
    CheckTerm { testament: k.testament, strong: k.strong, lemma: k.lemma, translit: k.translit, gloss: k.gloss }
}

/// Edition differences in `from..=to` (NT verses only).
pub fn differences_in(corpus: &Corpus, from: i64, to: i64) -> Option<EditionDifferences> {
    if to < 40_000_000 {
        return None;
    }
    let mut out = EditionDifferences::default();
    for (canon, words) in corpus.verses_in(from.max(40_000_000), to) {
        let Some(s) = textcrit::summarize(canon, words) else { continue };
        out.verses += 1;
        out.tr += s.tr;
        out.na += s.na;
        out.diff += s.diff;
        out.major |= s.major;
    }
    (out.verses > 0).then_some(out)
}

/// The check over an index. `terms_of(id)` gives a dossier's key terms (asked once per dossier),
/// `diff_of(from, to)` the edition differences of a verse range.
pub fn check_with(
    index: &[DossierLink],
    ranges: &[Range],
    dossiers_missing: bool,
    mut terms_of: impl FnMut(&str) -> Result<Vec<CheckTerm>>,
    mut diff_of: impl FnMut(i64, i64) -> Result<Option<EditionDifferences>>,
) -> Result<DossierCheck> {
    if ranges.len() > CHECK_MAX_INPUT {
        return Err(ContentError::Other(format!("at most {CHECK_MAX_INPUT} passages per check")));
    }
    let mut distinct = distinct_ranges(ranges);
    let truncated = distinct.len() > CHECK_MAX_PASSAGES;
    distinct.truncate(CHECK_MAX_PASSAGES);
    let mut terms_cache: HashMap<String, Vec<CheckTerm>> = HashMap::new();
    let mut entries = Vec::new();
    for &(from, to) in &distinct {
        let found = overlapping(index, from, to);
        if found.is_empty() {
            continue;
        }
        let shown = &found[..found.len().min(CHECK_DOSSIERS_PER_PASSAGE)];
        let mut terms: Vec<CheckTerm> = Vec::new();
        for d in shown {
            if !terms_cache.contains_key(&d.id) {
                let t = terms_of(&d.id)?;
                terms_cache.insert(d.id.clone(), t);
            }
            for t in &terms_cache[&d.id] {
                if terms.len() < CHECK_TERMS_PER_PASSAGE && !terms.iter().any(|x| x.testament == t.testament && x.strong == t.strong) {
                    terms.push(t.clone());
                }
            }
        }
        // The disputed verses: the cited range within the dossiers' ranges.
        let lo = from.max(shown.iter().map(|d| d.canon_from).min().unwrap_or(from));
        let hi = to.min(shown.iter().map(|d| d.canon_to).max().unwrap_or(to));
        let differences = if lo <= hi { diff_of(lo, hi)? } else { None };
        entries.push(CheckEntry {
            canon_from: from,
            canon_to: to,
            dossiers: shown.iter().map(|d| CheckDossier { id: d.id.clone(), label: d.label.clone(), title: d.title.clone() }).collect(),
            more_dossiers: (found.len() - shown.len()) as u32,
            terms,
            differences,
        });
    }
    Ok(DossierCheck { checked: distinct.len() as u32, disputed: entries.len() as u32, entries, truncated, dossiers_missing, terms_paused: None })
}

/// [`check_with`] with the key terms charged: before `read(id)` serves a dossier's terms, the
/// dossier counts against the dossier read pot (`guard::check_dossier(id, lang)`; a dossier opened
/// or checked within the hour costs nothing again). The first refusal stops it: that dossier and
/// every further one are given without terms, and the guard's message is in `terms_paused`.
pub fn check_charged(
    index: &[DossierLink],
    ranges: &[Range],
    lang: &str,
    dossiers_missing: bool,
    mut read: impl FnMut(&str) -> Result<Vec<CheckTerm>>,
    diff_of: impl FnMut(i64, i64) -> Result<Option<EditionDifferences>>,
) -> Result<DossierCheck> {
    let mut paused: Option<String> = None;
    let mut out = check_with(
        index,
        ranges,
        dossiers_missing,
        |id| {
            if dossiers_missing || paused.is_some() {
                return Ok(Vec::new());
            }
            if let Err(e) = crate::guard::check_dossier(id, lang) {
                paused = Some(e.to_string());
                return Ok(Vec::new());
            }
            read(id)
        },
        diff_of,
    )?;
    out.terms_paused = paused;
    Ok(out)
}

/// The check against the installed content: index in the UI language, key terms from
/// `dossiers.szdb` (identity and lexicon data only, charged per dossier: [`check_charged`]),
/// differences from the TAGNT corpus.
pub fn check_in(store: &ContentStore, ranges: &[Range], ui_lang: &str) -> Result<DossierCheck> {
    let lang = ui_code(ui_lang);
    let index = context::all_dossiers(lang);
    let full = store.has(Db::Dossiers);
    let mut corpus: Option<Option<std::sync::Arc<Corpus>>> = None;
    check_charged(
        &index,
        ranges,
        lang,
        !full,
        |id| {
            let mut terms = store.with(Db::Dossiers, |c| key_terms_in(c, id))?;
            enrich_terms(store, &mut terms, lang)?;
            Ok(terms.into_iter().map(to_check_term).collect())
        },
        |from, to| {
            if to < 40_000_000 {
                return Ok(None);
            }
            // Loaded on the first NT passage; without the TAGNT words there are no differences.
            let c = corpus.get_or_insert_with(|| textcrit::corpus::get(store).ok());
            Ok(c.as_ref().and_then(|c| differences_in(c, from, to)))
        },
    )
}

/// Lists the disputed passages among `ranges` (the passages a document cites).
#[tauri::command]
pub async fn dossier_check(state: State<'_, AppState>, ranges: Vec<Range>, ui_lang: String) -> Result<DossierCheck> {
    if ranges.len() > CHECK_MAX_INPUT {
        return Err(ContentError::Other(format!("at most {CHECK_MAX_INPUT} passages per check")));
    }
    let store = state.store()?;
    blocking(move || check_in(&store, &ranges, &ui_lang)).await
}

#[cfg(test)]
mod tests {
    use super::super::{build, Source, SourceArgument, SourceDossier, SourceGroup, SourceReading, SourceTerm};
    use super::*;
    use crate::commands::context::Localized;
    use crate::commands::textcrit::corpus::testing;
    use crate::guard::{self, ReadKind};

    const JOHN_1_1: i64 = 43_001_001;
    const JOHN_3_16: i64 = 43_003_016;

    fn r(from: i64, to: i64) -> Range {
        Range { canon_from: from, canon_to: to }
    }

    fn l(s: &str) -> Localized {
        Localized { de: format!("{s} (de)"), en: format!("{s} (en)"), pl: format!("{s} (pl)") }
    }

    fn reading(tag: &str) -> SourceReading {
        SourceReading {
            summary: l(&format!("SECRET {tag} summary")),
            arguments: (0..3).map(|i| SourceArgument { kind: "grammar".into(), text: l(&format!("SECRET {tag} argument {i}")) }).collect(),
        }
    }

    /// A package with the given dossiers (ids of the bundled index, so titles resolve).
    fn package(ids: &[(&str, i64)]) -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);").unwrap();
        let dossiers = ids
            .iter()
            .map(|(id, at)| SourceDossier {
                id: id.to_string(),
                group: "g1".into(),
                canon_from: *at,
                canon_to: *at,
                focus: *at,
                label: l("label"),
                title: l(id),
                question: l("SECRET question"),
                key_terms: vec![
                    SourceTerm { testament: "NT".into(), strong: 3056, note: l("SECRET note logos") },
                    SourceTerm { testament: "NT".into(), strong: 2316, note: l("SECRET note theos") },
                ],
                text_note: Some(l("SECRET text note")),
                common: reading("common"),
                socinian: reading("socinian"),
                background: Some(l("SECRET background")),
                compare: vec![],
                related: vec![],
            })
            .collect();
        let src = Source { source: "test".into(), groups: vec![SourceGroup { id: "g1".into(), title: l("group") }], dossiers };
        build(&c, &src).unwrap();
        c
    }

    fn terms_from(c: &Connection) -> impl FnMut(&str) -> Result<Vec<CheckTerm>> + '_ {
        move |id| Ok(key_terms_in(c, id)?.into_iter().map(to_check_term).collect())
    }

    fn no_diff(_: i64, _: i64) -> Result<Option<EditionDifferences>> {
        Ok(None)
    }

    #[test]
    fn lists_disputed_passages_and_counts_all_cited_ones() {
        let index = context::all_dossiers("en");
        let ranges = [r(JOHN_1_1, JOHN_1_1), r(JOHN_3_16, JOHN_3_16), r(JOHN_1_1, JOHN_1_1), r(45_008_028, 45_008_028)];
        let out = check_with(&index, &ranges, true, |_| Ok(Vec::new()), no_diff).unwrap();
        assert_eq!(out.checked, 3, "duplicates count once");
        assert_eq!(out.disputed, 1);
        assert_eq!(out.entries.len(), 1);
        let e = &out.entries[0];
        assert_eq!((e.canon_from, e.canon_to), (JOHN_1_1, JOHN_1_1));
        assert!(e.dossiers.iter().any(|d| d.id == "joh-1-1"));
        let link = index.iter().find(|d| d.id == "joh-1-1").unwrap();
        assert_eq!(e.dossiers[0].title, link.title, "the title comes from the index");
        assert!(out.dossiers_missing && e.terms.is_empty());
    }

    #[test]
    fn titles_follow_the_interface_language() {
        let de = check_with(&context::all_dossiers("de"), &[r(JOHN_1_1, JOHN_1_1)], true, |_| Ok(vec![]), no_diff).unwrap();
        let pl = check_with(&context::all_dossiers("pl"), &[r(JOHN_1_1, JOHN_1_1)], true, |_| Ok(vec![]), no_diff).unwrap();
        assert_ne!(de.entries[0].dossiers[0].title, pl.entries[0].dossiers[0].title);
    }

    #[test]
    fn no_dossier_no_entry() {
        let index = context::all_dossiers("en");
        let out = check_with(&index, &[r(JOHN_3_16, JOHN_3_16), r(1_001_001, 1_001_003)], false, |_| panic!("no dossier, no lookup"), no_diff).unwrap();
        assert_eq!((out.checked, out.disputed), (2, 0));
        assert!(out.entries.is_empty());
    }

    #[test]
    fn invalid_and_reversed_ranges() {
        let index = context::all_dossiers("en");
        let out = check_with(&index, &[r(0, 5), r(-1, 43_001_001), r(99_001_001, 99_001_001), r(JOHN_1_1 + 1, JOHN_1_1)], true, |_| Ok(vec![]), no_diff).unwrap();
        assert_eq!(out.checked, 1, "only the reversed range is a passage");
        assert_eq!((out.entries[0].canon_from, out.entries[0].canon_to), (JOHN_1_1, JOHN_1_1 + 1));
    }

    #[test]
    fn results_are_bounded() {
        let index = context::all_dossiers("en");
        // More distinct passages than one check takes.
        let many: Vec<Range> = (0..(CHECK_MAX_PASSAGES as i64 + 50)).map(|i| r(43_001_001 + i, 43_001_001 + i)).collect();
        let out = check_with(&index, &many, true, |_| Ok(vec![]), no_diff).unwrap();
        assert!(out.truncated);
        assert_eq!(out.checked as usize, CHECK_MAX_PASSAGES);
        // A request beyond the input cap is refused.
        let flood = vec![r(JOHN_1_1, JOHN_1_1); CHECK_MAX_INPUT + 1];
        assert!(check_with(&index, &flood, true, |_| Ok(vec![]), no_diff).is_err());
        // Many duplicates within the cap are fine.
        let dupes = vec![r(JOHN_1_1, JOHN_1_1); CHECK_MAX_INPUT];
        assert_eq!(check_with(&index, &dupes, true, |_| Ok(vec![]), no_diff).unwrap().checked, 1);
        // The whole New Testament touches many dossiers: three are listed, the rest counted.
        let total = overlapping(&index, 40_001_001, 66_022_021).len();
        let nt = check_with(&index, &[r(40_001_001, 66_022_021)], true, |_| Ok(vec![]), no_diff).unwrap();
        assert_eq!(nt.entries[0].dossiers.len(), CHECK_DOSSIERS_PER_PASSAGE);
        assert_eq!(nt.entries[0].more_dossiers as usize, total - CHECK_DOSSIERS_PER_PASSAGE);
        // Key terms per passage are capped and the lookup runs once per dossier.
        let mut asked = Vec::new();
        let terms = |id: &str| {
            asked.push(id.to_string());
            Ok((1..=6).map(|n| CheckTerm { testament: "NT".into(), strong: n, lemma: None, translit: None, gloss: None }).collect())
        };
        let out = check_with(&index, &[r(40_001_001, 66_022_021), r(JOHN_1_1, JOHN_1_1), r(JOHN_1_1, JOHN_1_1 + 1)], true, terms, no_diff).unwrap();
        assert!(out.entries.iter().all(|e| e.terms.len() <= CHECK_TERMS_PER_PASSAGE));
        let mut unique = asked.clone();
        unique.sort();
        unique.dedup();
        assert_eq!(asked.len(), unique.len(), "each dossier is looked up once");
    }

    /// Key terms are the dossier's words with lexicon data; its notes, readings and arguments
    /// never come along. The uncharged core (`check_with`) touches no pot; the terms reader itself
    /// strips the notes.
    #[test]
    fn no_dossier_text_leaves() {
        let c = package(&[("joh-1-1", JOHN_1_1), ("joh-20-28", 43_020_028)]);
        let index = context::all_dossiers("en");
        let out = check_with(&index, &[r(JOHN_1_1, JOHN_1_1), r(43_020_028, 43_020_028), r(JOHN_3_16, JOHN_3_16)], false, terms_from(&c), no_diff).unwrap();
        assert_eq!(out.disputed, 2);
        let strongs: Vec<i64> = out.entries[0].terms.iter().map(|t| t.strong).collect();
        assert_eq!(strongs, [3056, 2316]);
        let json = serde_json::to_string(&out).unwrap();
        assert!(!json.contains("SECRET"), "dossier text leaked: {json}");
        assert!(!json.contains("\"note\""), "no note field");
        assert!(!json.contains("question"), "the question is not part of the badge data");
        assert!(out.terms_paused.is_none());
        assert!(key_terms_in(&c, "joh-1-1").unwrap().iter().all(|k| k.note.is_empty()));
        assert!(key_terms_in(&c, "nope").unwrap().is_empty());
    }

    /// Owner decision 2026-12-17: which key terms a dossier has is charged like other guarded
    /// dossier output: once per distinct dossier against the dossier read pot, not against the
    /// export bucket; checking the same document again within the hour costs nothing.
    #[test]
    fn key_terms_are_charged_once_per_dossier() {
        let c = package(&[("joh-1-1", JOHN_1_1), ("joh-20-28", 43_020_028)]);
        let index = context::all_dossiers("en");
        let reads_before = guard::read_units_recorded(ReadKind::Dossier);
        let exports_before = guard::export_units_recorded();
        let ranges = [r(JOHN_1_1, JOHN_1_1), r(43_020_028, 43_020_028), r(JOHN_1_1, JOHN_1_1 + 1), r(JOHN_3_16, JOHN_3_16)];
        let out = check_charged(&index, &ranges, "en", false, terms_from(&c), no_diff).unwrap();
        assert_eq!(out.disputed, 3);
        assert!(out.entries.iter().all(|e| !e.terms.is_empty()), "terms served");
        assert!(out.terms_paused.is_none());
        let shown: std::collections::HashSet<&str> = out.entries.iter().flat_map(|e| e.dossiers.iter().map(|d| d.id.as_str())).collect();
        assert_eq!(guard::read_units_recorded(ReadKind::Dossier) - reads_before, shown.len() as u32, "one unit per distinct dossier");
        assert!(!serde_json::to_string(&out).unwrap().contains("SECRET"));
        // The same document again: nothing new is charged.
        let again = check_charged(&index, &ranges, "en", false, terms_from(&c), no_diff).unwrap();
        assert_eq!(again, out);
        assert_eq!(guard::read_units_recorded(ReadKind::Dossier) - reads_before, shown.len() as u32);
        assert_eq!(guard::export_units_recorded(), exports_before, "the export bucket is not touched");
        // Without the dossier package there are no terms and nothing to charge.
        let before = guard::read_units_recorded(ReadKind::Dossier);
        let missing = check_charged(&index, &[r(43_005_007, 43_005_008)], "de", true, |_| panic!("no package, no read"), no_diff).unwrap();
        assert!(missing.dossiers_missing && missing.terms_paused.is_none());
        assert_eq!(guard::read_units_recorded(ReadKind::Dossier), before);
    }

    /// When the pot is used up, the terms of that and every further dossier are left out (the
    /// titles and edition differences stay) and the answer says why.
    #[test]
    fn a_used_up_pot_withholds_the_terms() {
        let c = package(&[("joh-1-1", JOHN_1_1), ("joh-20-28", 43_020_028)]);
        let index = context::all_dossiers("en");
        for i in 0..20 {
            guard::check_dossier(&format!("other-{i}"), "en").unwrap();
        }
        let out = check_charged(&index, &[r(JOHN_1_1, JOHN_1_1), r(43_020_028, 43_020_028)], "en", false, terms_from(&c), |_, _| {
            Ok(Some(EditionDifferences { verses: 1, ..Default::default() }))
        })
        .unwrap();
        assert_eq!(out.disputed, 2, "the index data stays");
        assert!(out.entries.iter().all(|e| e.terms.is_empty() && e.differences.is_some()));
        assert!(out.terms_paused.as_deref().is_some_and(|m| m.starts_with("[read-pause:")), "{:?}", out.terms_paused);
    }

    /// A locked guard (debug environment): the check still lists the passages with their titles,
    /// but serves no key terms.
    #[test]
    fn a_locked_guard_withholds_the_terms_only() {
        guard::block_for_test(vec!["debugger".into()]);
        let c = package(&[("joh-1-1", JOHN_1_1)]);
        let out = check_charged(&context::all_dossiers("en"), &[r(JOHN_1_1, JOHN_1_1)], "en", false, terms_from(&c), no_diff).unwrap();
        guard::block_for_test(vec![]);
        assert_eq!(out.disputed, 1);
        assert!(out.entries[0].terms.is_empty());
        assert!(out.terms_paused.is_some());
        assert!(!serde_json::to_string(&out).unwrap().contains("SECRET"));
    }

    #[test]
    fn edition_differences_count_tagnt_witnesses() {
        // In canon order, as the corpus is loaded. 1 John 5:7: two TR-only words; 1 Tim 3:16: NA ὅς
        // where the TR reads θεός; John 1:18: a minor difference only.
        let corpus = testing::corpus(&[
            (43_001_001, "ἐν/1722/PREP/NKO"),
            (43_001_018, "θεὸς/2316/N-NSM/N(k)O"),
            (54_003_016, "ὃς/3739/R-NSM/N(K)O ἐφανερώθη/5319/V-API-3S/NKO"),
            (62_005_007, "ὅτι/3754/CONJ/NKO τρεῖς/5140/A-NPM/K ἐν/1722/PREP/K"),
            (62_005_008, "καὶ/2532/CONJ/NKO"),
        ]);
        let d = differences_in(&corpus, 62_005_007, 62_005_008).unwrap();
        assert_eq!(d, EditionDifferences { verses: 1, tr: 2, na: 0, diff: 0, major: true });
        let d = differences_in(&corpus, 54_003_016, 54_003_016).unwrap();
        assert_eq!((d.diff, d.major), (1, true));
        assert!(differences_in(&corpus, 43_001_001, 43_001_001).is_none(), "the editions agree");
        let minor = differences_in(&corpus, 43_001_018, 43_001_018).unwrap();
        assert!(!minor.major && minor.diff == 1, "a minor difference is not major");
        assert!(differences_in(&corpus, 1_001_001, 1_001_031).is_none(), "OT: no TAGNT");
    }

    #[test]
    fn differences_cover_only_the_disputed_verses() {
        let index = context::all_dossiers("en");
        let mut asked = Vec::new();
        let out = check_with(&index, &[r(43_001_000, 43_001_999)], true, |_| Ok(vec![]), |f, t| {
            asked.push((f, t));
            Ok(Some(EditionDifferences { verses: 1, ..Default::default() }))
        })
        .unwrap();
        assert_eq!(out.entries.len(), 1);
        let shown = &out.entries[0].dossiers;
        let lo = shown.iter().map(|d| index.iter().find(|x| x.id == d.id).unwrap().canon_from).min().unwrap();
        assert_eq!(asked.len(), 1);
        assert_eq!(asked[0].0, lo, "from the first disputed verse, not the chapter start");
        assert!(asked[0].1 <= 43_001_999);
    }
}

/// Against the real content package (skipped without `content/dossiers.szdb`).
#[cfg(all(test, has_material))]
mod package_tests {
    use std::path::PathBuf;

    use super::*;
    use crate::guard::{self, ReadKind};

    fn store() -> Option<ContentStore> {
        let dir = crate::content::locate_content_dir(Some(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..")))?;
        let s = ContentStore::open(&dir).ok()?;
        s.has(Db::Dossiers).then_some(s)
    }

    #[test]
    fn checks_a_document_against_the_package() {
        let Some(s) = store() else { return };
        let reads = guard::read_units_recorded(ReadKind::Dossier);
        let ranges = [Range { canon_from: 43_001_001, canon_to: 43_001_001 }, Range { canon_from: 43_003_016, canon_to: 43_003_016 }];
        let out = check_in(&s, &ranges, "de").unwrap();
        assert_eq!((out.checked, out.disputed), (2, 1));
        let charged = out.entries[0].dossiers.len() as u32;
        assert_eq!(guard::read_units_recorded(ReadKind::Dossier), reads + charged, "the key terms are charged per dossier");
        let john = &out.entries[0];
        assert!(john.terms.iter().any(|t| t.strong == 3056 && t.lemma.is_some()));
        // No dossier text of any language in the answer.
        let json = serde_json::to_string(&out).unwrap();
        for lang in ["de", "en", "pl"] {
            let doc = s.with(Db::Dossiers, |c| doc_in(c, "joh-1-1", lang)).unwrap().unwrap();
            assert!(!json.contains(&doc.socinian.summary) && !json.contains(&doc.common.summary));
            for k in &doc.key_terms {
                assert!(!json.contains(&k.note), "{lang} key-term note");
            }
        }
        // Every dossier of the index at once: bounded, still free of text, and the pot ends it.
        let all: Vec<Range> = context::all_dossiers("en").iter().map(|d| Range { canon_from: d.canon_from, canon_to: d.canon_to }).collect();
        let out = check_in(&s, &all, "en").unwrap();
        assert!(out.entries.len() <= CHECK_MAX_PASSAGES);
        assert!(out.terms_paused.is_some(), "more dossiers than one hour's pot");
        assert!(guard::read_units_recorded(ReadKind::Dossier) <= 20);
    }
}
