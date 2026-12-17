//! Textual criticism and Greek grammar tools (FEATURES §6.2):
//!
//! - N11 witness view: TAGNT witness classes of every NT word (`witness.rs`), summaries of the
//!   differing verses per book, the Greek text of one chapter with its classes, and the class of
//!   each word of a chapter for the reader's witness marks.
//! - N03 construction finder: preset grammar queries (`constructions.rs`).
//!
//! The Greek text is STEPBible TAGNT (CC BY 4.0), not protected content; every command is still
//! bounded (one book, one chapter, or `constructions::MAX_HITS` hits).

pub mod constructions;
pub mod corpus;
pub mod witness;

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use rusqlite::OptionalExtension;
use serde::Serialize;
use tauri::State;

use crate::content::{ContentError, ContentStore, Db, Result};
use crate::AppState;
use constructions::{Basis, Options, Preset, RunResult};
use corpus::Corpus;
use witness::Class;

fn check_book(book: i64) -> Result<()> {
    if (40..=66).contains(&book) {
        Ok(())
    } else {
        Err(ContentError::Other(format!("no New Testament book: {book}")))
    }
}

fn book_range(book: i64) -> (i64, i64) {
    (book * 1_000_000, book * 1_000_000 + 999_999)
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| ContentError::Other(e.to_string()))?
}

// ------------------------------------------------------------------ witness summaries

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VerseSummary {
    pub canon_id: i64,
    /// Words only in the TR/KJV text.
    pub tr: u32,
    /// Words only in NA (the TR has nothing here).
    pub na: u32,
    /// NA words where the TR reads differently.
    pub diff: u32,
    /// Words of neither main text (rare).
    pub other: u32,
    /// At least one of these differences affects the translation.
    pub major: bool,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BookSummary {
    pub book: i64,
    pub verses: u32,
    pub major_verses: u32,
    pub tr: u32,
    pub na: u32,
    pub diff: u32,
}

pub(crate) fn summarize(canon: i64, words: &[corpus::Word]) -> Option<VerseSummary> {
    let mut s = VerseSummary { canon_id: canon, ..Default::default() };
    for w in words {
        let slot = match w.w.class() {
            Class::Both => continue,
            Class::Tr => &mut s.tr,
            Class::Na => &mut s.na,
            Class::Diff => &mut s.diff,
            Class::Other => &mut s.other,
        };
        *slot += 1;
        s.major |= w.w.major();
    }
    (s.tr + s.na + s.diff + s.other > 0).then_some(s)
}

pub fn verses_of(c: &Corpus, book: i64) -> Vec<VerseSummary> {
    let (from, to) = book_range(book);
    c.verses_in(from, to).filter_map(|(canon, words)| summarize(canon, words)).collect()
}

pub fn books_of(c: &Corpus) -> Vec<BookSummary> {
    let mut out: BTreeMap<i64, BookSummary> = BTreeMap::new();
    for (canon, words) in c.verses_in(40_000_000, 66_999_999) {
        let Some(v) = summarize(canon, words) else { continue };
        let b = out.entry(canon / 1_000_000).or_insert_with(|| BookSummary { book: canon / 1_000_000, ..Default::default() });
        b.verses += 1;
        b.major_verses += u32::from(v.major);
        b.tr += v.tr;
        b.na += v.na;
        b.diff += v.diff;
    }
    out.into_values().collect()
}

/// Differing verses per NT book (counts only).
#[tauri::command]
pub async fn witness_books(state: State<'_, AppState>) -> Result<Vec<BookSummary>> {
    let store = state.store()?;
    blocking(move || corpus::get(&store).map(|c| books_of(&c))).await
}

/// The differing verses of one NT book with their counts.
#[tauri::command]
pub async fn witness_verses(state: State<'_, AppState>, book: i64) -> Result<Vec<VerseSummary>> {
    check_book(book)?;
    let store = state.store()?;
    blocking(move || corpus::get(&store).map(|c| verses_of(&c, book))).await
}

// ------------------------------------------------------------------ chapter text and marks

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WitnessWord {
    pub id: i64,
    pub surface: String,
    pub strong: Option<i64>,
    pub morph: Option<String>,
    /// TAGNT word type as in the source (`NKO`, `N(K)O` …).
    pub code: String,
    pub class: Class,
    pub major: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WitnessVerse {
    pub canon_id: i64,
    pub words: Vec<WitnessWord>,
}

pub fn chapter_of(c: &Corpus, book: i64, chapter: i64) -> Vec<WitnessVerse> {
    let base = book * 1_000_000 + chapter * 1000;
    c.verses_in(base, base + 999)
        .map(|(canon, words)| WitnessVerse {
            canon_id: canon,
            words: words
                .iter()
                .map(|w| WitnessWord {
                    id: w.id,
                    surface: w.surface.clone(),
                    strong: w.strong,
                    morph: w.morph_code.clone(),
                    code: w.code.clone(),
                    class: w.w.class(),
                    major: w.w.major(),
                })
                .collect(),
        })
        .collect()
}

/// The amalgamated Greek text (NA + TR words) of one chapter with the witness of every word.
#[tauri::command]
pub async fn witness_chapter(state: State<'_, AppState>, book: i64, chapter: i64) -> Result<Vec<WitnessVerse>> {
    check_book(book)?;
    let store = state.store()?;
    blocking(move || corpus::get(&store).map(|c| chapter_of(&c, book, chapter))).await
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WordMark {
    pub id: i64,
    pub class: Class,
    pub major: bool,
}

pub fn marks_of(c: &Corpus, book: i64, chapter: i64) -> Vec<WordMark> {
    let base = book * 1_000_000 + chapter * 1000;
    // ±1 chapter: verse mapping may move a few verses across chapter borders.
    c.verses_in(base - 1000, base + 1999)
        .flat_map(|(_, words)| words.iter())
        .filter(|w| w.w.class() != Class::Both)
        .map(|w| WordMark { id: w.id, class: w.w.class(), major: w.w.major() })
        .collect()
}

/// Witness class of every word of a chapter that is not in both texts (for the reader's marks).
#[tauri::command]
pub async fn witness_marks(state: State<'_, AppState>, book: i64, chapter: i64) -> Result<Vec<WordMark>> {
    if !(40..=66).contains(&book) {
        return Ok(vec![]);
    }
    let store = state.store()?;
    blocking(move || corpus::get(&store).map(|c| marks_of(&c, book, chapter))).await
}

// ------------------------------------------------------------------ construction finder

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Lemma {
    pub lemma: String,
    pub gloss: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConstructionResult {
    #[serde(flatten)]
    pub run: RunResult,
    /// Lemma and English gloss of every Strong number in the labels (`G2316` → θεός).
    pub lemmas: BTreeMap<String, Lemma>,
}

fn lemmas_for(store: &ContentStore, run: &RunResult) -> Result<BTreeMap<String, Lemma>> {
    let keys: BTreeSet<i64> = run
        .labels
        .keys()
        .flat_map(|l| l.split('+'))
        .filter_map(|k| k.strip_prefix('G').and_then(|n| n.parse().ok()))
        .collect();
    store.with(Db::Bible, |c| {
        let mut stmt = c.prepare_cached("SELECT lemma, gloss_en FROM strong WHERE testament = 'NT' AND number = ?1")?;
        let mut out = BTreeMap::new();
        for n in keys {
            if let Some((lemma, gloss)) = stmt
                .query_row([n], |r| Ok((r.get::<_, Option<String>>(0)?, r.get::<_, Option<String>>(1)?)))
                .optional()?
            {
                out.insert(format!("G{n}"), Lemma { lemma: lemma.unwrap_or_default(), gloss });
            }
        }
        Ok(out)
    })
}

pub fn run_construction(store: &ContentStore, preset: Preset, basis: Basis, options: &Options, book: Option<i64>) -> Result<ConstructionResult> {
    let (from, to) = match book {
        Some(b) => {
            check_book(b)?;
            book_range(b)
        }
        None => (40_000_000, 66_999_999),
    };
    let c: Arc<Corpus> = corpus::get(store)?;
    let run = constructions::run(&c, preset, basis, options, from, to);
    let lemmas = lemmas_for(store, &run)?;
    Ok(ConstructionResult { run, lemmas })
}

/// Runs a construction preset over the NT (or one book) in the NA or TR text.
#[tauri::command]
pub async fn construction_run(
    state: State<'_, AppState>,
    preset: Preset,
    basis: Basis,
    options: Option<Options>,
    book: Option<i64>,
) -> Result<ConstructionResult> {
    let store = state.store()?;
    let options = options.unwrap_or_default();
    blocking(move || run_construction(&store, preset, basis, &options, book)).await
}

#[cfg(all(test, has_material))]
mod tests {
    //! Against the real content package (`SOZZINI_CONTENT_DIR` or `content/`).
    use super::*;
    use crate::content::locate_content_dir;

    fn store() -> Option<ContentStore> {
        let dir = locate_content_dir(None)?;
        Some(ContentStore::open(&dir).expect("open content package"))
    }

    fn hits(store: &ContentStore, preset: Preset, basis: Basis, broad: bool) -> ConstructionResult {
        run_construction(store, preset, basis, &Options { broad }, None).unwrap()
    }

    fn has(r: &ConstructionResult, canon: i64) -> bool {
        r.run.hits.iter().any(|h| h.canon_id == canon)
    }

    #[test]
    fn witness_classes_of_the_christological_variants() {
        let Some(s) = store() else { return };
        let c = corpus::get(&s).unwrap();
        let class_of = |canon: i64, surface: &str| {
            c.verse(canon).iter().find(|w| w.surface.trim_end_matches([',', '.', '·', '¶']) == surface).map(|w| w.w.class())
        };
        // 1 Tim 3:16 ὅς: NA word, the TR reads θεός.
        assert_eq!(class_of(54003016, "ὃς"), Some(Class::Diff));
        // 1 John 5:7 Comma: TR only.
        assert_eq!(class_of(62005007, "οὐρανῷ"), Some(Class::Tr));
        // John 1:18 θεός (NA), TR υἱός.
        assert_eq!(class_of(43001018, "θεὸς"), Some(Class::Diff));
        let v = verses_of(&c, 62);
        let comma = v.iter().find(|s| s.canon_id == 62005007).expect("1 John 5:7 differs");
        assert!(comma.tr >= 15 && comma.major, "{comma:?}");
        let books = books_of(&c);
        assert_eq!(books.len(), 27);
        assert!(books.iter().map(|b| b.verses).sum::<u32>() > 3000);
        let ch = chapter_of(&c, 62, 5);
        assert!(ch.len() >= 21 && ch.iter().all(|v| v.canon_id / 1000 == 62005));
        let marks = marks_of(&c, 62, 5);
        assert!(marks.iter().all(|m| m.class != Class::Both) && marks.len() >= 25);
    }

    #[test]
    fn sharp_hits_tit_2_13_2_pet_1_1_eph_5_5() {
        let Some(s) = store() else { return };
        for basis in [Basis::Na, Basis::Tr] {
            let r = hits(&s, Preset::Sharp, basis, false);
            for v in [56002013, 61001001, 49005005, 61001011, 53001012] {
                assert!(has(&r, v), "{basis:?}: {v} missing");
            }
            assert!(r.run.total < 300, "strict Sharp too broad: {}", r.run.total);
            assert!(r.lemmas.contains_key("G4990"));
        }
        // 1 Tim 5:21: κυρίου only in the TR.
        let tr = hits(&s, Preset::Sharp, Basis::Tr, false);
        let h = tr.run.hits.iter().find(|h| h.canon_id == 54005021).expect("1 Tim 5:21 TR");
        assert!(h.witness.contains(&Class::Tr));
        let broad = hits(&s, Preset::Sharp, Basis::Na, true);
        assert!(broad.run.total > hits(&s, Preset::Sharp, Basis::Na, false).run.total);
    }

    #[test]
    fn colwell_hits_john_1_1c() {
        let Some(s) = store() else { return };
        let r = hits(&s, Preset::Colwell, Basis::Na, false);
        let h = r.run.hits.iter().find(|h| h.canon_id == 43001001).expect("John 1:1c");
        assert_eq!(h.words.iter().find(|w| w.role == Some("predicate")).unwrap().strong, Some(2316));
        assert!(has(&r, 43001049), "John 1:49 (Colwell's own example)");
        assert!(r.run.total > 20 && r.run.total < 1500, "{}", r.run.total);
    }

    #[test]
    fn theos_ho_on_ego_eimi_proskyneo() {
        let Some(s) = store() else { return };
        let r = hits(&s, Preset::Theos, Basis::Na, false);
        assert!(r.run.total > 1200 && !r.run.truncated, "{}", r.run.total);
        assert!(r.run.groups.keys().any(|g| g.starts_with("articular")) && r.run.groups.keys().any(|g| g.starts_with("anarthrous")));
        assert!(r.run.labels.get("christ-disputed").copied().unwrap_or(0) >= 8);
        assert!(r.run.labels.get("father").copied().unwrap_or(0) > 20);
        // 1 Tim 3:16 θεός only in the TR text: no θεός-hit there in NA (the TR word is not in the data).
        assert!(!has(&r, 54003016));

        let r = hits(&s, Preset::HoOn, Basis::Na, false);
        for v in [43001018, 45009005, 66001004, 66001008] {
            assert!(has(&r, v), "ὁ ὤν {v}");
        }
        let r = hits(&s, Preset::EgoEimi, Basis::Na, false);
        let g = |v: i64| r.run.hits.iter().find(|h| h.canon_id == v).map(|h| h.group.as_str());
        assert_eq!(g(43008058), Some("absolute"));
        assert_eq!(g(43006035), Some("predicate"));
        let r = hits(&s, Preset::Proskyneo, Basis::Na, false);
        assert!(r.run.total >= 55, "{}", r.run.total);
        assert_eq!(r.run.hits.iter().find(|h| h.canon_id == 40002011).and_then(|h| h.label.as_deref()), Some("G846"));
    }
}
