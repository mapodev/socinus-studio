//! Source words for the reader's visual filters (FEATURES N18, `src/panels/reader/visualFilters/`).
//!
//! The original-language editions of `bibles.szdb` carry no word tokens, so the frontend pairs their
//! words with the tagged source words (STEPBible TAGNT/TAHOT, `src_word`) of the same verses and
//! colours them by morphology. This command returns exactly what that needs for one chapter: no
//! glosses, no lexicon, independent of the interface language. Free data (CC BY), bounded: canon
//! ids within Genesis 1:1 ..= Revelation, a span of at most three chapters, at most [`MAX_WORDS`]
//! rows (with a `truncated` flag when the cap cuts the list).

use serde::Serialize;
use tauri::State;

use crate::content::{ContentError, ContentStore, Db, Result};
use crate::AppState;

/// Longest canon span per call (canon id = book·10⁶ + chapter·10³ + verse): three chapters.
pub const MAX_SPAN: i64 = 3_000;
/// Valid canon ids: Genesis 1:1 ..= the last possible id of Revelation.
pub const CANON_MIN: i64 = 1_001_001;
pub const CANON_MAX: i64 = 66_999_999;
/// Most rows per call (Ps 119 in Hebrew has about 2,500 words).
pub const MAX_WORDS: usize = 4_000;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VfSourceWord {
    pub id: i64,
    pub testament: String,
    pub canon_id: i64,
    pub ordinal: i64,
    pub surface: String,
    pub morph: Option<String>,
    pub strong: Option<i64>,
    /// TAGNT witness letters (`N` = NA, `K` = TR/KJV, `O` = other); empty in the OT.
    pub witness: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VfSourceWords {
    pub words: Vec<VfSourceWord>,
    /// The row cap cut the list (words after the last one returned are missing).
    pub truncated: bool,
}

/// Rejects ids outside the canon, a reversed range and spans wider than [`MAX_SPAN`].
pub fn check_range(from: i64, to: i64) -> Result<()> {
    let canon = CANON_MIN..=CANON_MAX;
    if !canon.contains(&from) || !canon.contains(&to) {
        return Err(ContentError::Other(format!("canon id out of range: {from}..{to}")));
    }
    if from > to {
        return Err(ContentError::Other(format!("reversed canon range: {from}..{to}")));
    }
    match to.checked_sub(from) {
        Some(span) if span <= MAX_SPAN => Ok(()),
        _ => Err(ContentError::Other(format!("canon span too wide: {from}..{to}"))),
    }
}

/// The source words with canon id in `[from, to]`, in text order.
pub fn source_words(store: &ContentStore, from: i64, to: i64) -> Result<VfSourceWords> {
    check_range(from, to)?;
    store.with(Db::Bible, |c| {
        let mut stmt = c.prepare_cached(
            "SELECT id, testament, canon_id, ordinal, surface, morph, strong, coalesce(text_witness, '')
               FROM src_word WHERE canon_id BETWEEN ?1 AND ?2 ORDER BY canon_id, ordinal LIMIT ?3",
        )?;
        // One row more than the cap tells whether the cap cut the list.
        let rows = stmt.query_map(rusqlite::params![from, to, MAX_WORDS as i64 + 1], |r| {
            Ok(VfSourceWord {
                id: r.get(0)?,
                testament: r.get(1)?,
                canon_id: r.get(2)?,
                ordinal: r.get(3)?,
                surface: r.get(4)?,
                morph: r.get(5)?,
                strong: r.get(6)?,
                witness: r.get(7)?,
            })
        })?;
        let mut words = rows.collect::<std::result::Result<Vec<_>, _>>()?;
        let truncated = words.len() > MAX_WORDS;
        words.truncate(MAX_WORDS);
        Ok(VfSourceWords { words, truncated })
    })
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| ContentError::Other(e.to_string()))?
}

#[tauri::command]
pub async fn vf_source_words(state: State<'_, AppState>, canon_from: i64, canon_to: i64) -> Result<VfSourceWords> {
    check_range(canon_from, canon_to)?;
    let store = state.store()?;
    blocking(move || source_words(&store, canon_from, canon_to)).await
}

#[cfg(test)]
mod tests {
    //! Against the real content package (`SOZZINI_CONTENT_DIR` or `content/`); skipped without it.
    use super::*;
    use crate::content::locate_content_dir;

    fn store() -> Option<ContentStore> {
        let dir = locate_content_dir(None)?;
        Some(ContentStore::open(&dir).expect("open content package"))
    }

    #[test]
    fn checks_the_range_without_content() {
        assert!(check_range(43_001_001, 43_003_036).is_ok());
        assert!(check_range(CANON_MIN, CANON_MIN).is_ok());
        assert!(check_range(66_999_000, CANON_MAX).is_ok());
        // Reversed.
        assert!(check_range(43_001_002, 43_001_001).is_err());
        // Negative, zero and beyond Revelation.
        assert!(check_range(-5, 10).is_err());
        assert!(check_range(0, 0).is_err());
        assert!(check_range(67_001_001, 67_001_002).is_err());
        // Overflow: i64::MIN..i64::MAX would wrap in `to - from`.
        assert!(check_range(i64::MIN, i64::MAX).is_err());
        assert!(check_range(i64::MIN, 43_001_001).is_err());
        assert!(check_range(43_001_001, i64::MAX).is_err());
        // Across the testaments (Malachi 4 to Matthew 1) and across books: far wider than three chapters.
        assert!(check_range(39_004_001, 40_001_025).is_err());
        assert!(check_range(43_021_025, 44_001_001).is_err());
        // Four chapters.
        assert!(check_range(43_001_001, 43_005_001).is_err());
    }

    #[test]
    fn john_1_1_has_tagged_words_with_witnesses() {
        let Some(s) = store() else { return };
        let got = source_words(&s, 43_001_001, 43_001_001).unwrap();
        assert!(!got.truncated);
        let words = got.words;
        assert!(words.len() >= 17, "{} words", words.len());
        assert!(words.windows(2).all(|w| w[0].ordinal < w[1].ordinal));
        let theon = words.iter().find(|w| w.strong == Some(2316) && w.morph.as_deref().is_some_and(|m| m.starts_with("N-A"))).expect("θεόν");
        assert!(theon.witness.contains('K') && theon.witness.contains('N'), "{:?}", theon.witness);
    }

    #[test]
    fn genesis_1_1_has_hebrew_codes() {
        let Some(s) = store() else { return };
        let words = source_words(&s, 1_001_001, 1_001_001).unwrap().words;
        assert!(words.iter().all(|w| w.testament == "OT"));
        assert!(words.iter().any(|w| w.morph.as_deref() == Some("HVqp3ms")), "{words:?}");
    }

    #[test]
    fn refuses_wide_spans_and_bounds_rows() {
        let Some(s) = store() else { return };
        assert!(source_words(&s, 43_001_001, 43_005_001).is_err());
        assert!(source_words(&s, 43_001_002, 43_001_001).is_err());
        // Psalm 119 (the longest chapter) stays under the row limit.
        let ps = source_words(&s, 19_119_001, 19_119_999).unwrap();
        assert!(ps.words.len() > 1_000 && ps.words.len() <= MAX_WORDS && !ps.truncated, "{}", ps.words.len());
        // Three long chapters hit the cap and say so.
        let three = source_words(&s, 19_118_001, 19_120_999).unwrap();
        assert!(three.words.len() <= MAX_WORDS);
        assert_eq!(three.truncated, three.words.len() == MAX_WORDS);
    }
}
