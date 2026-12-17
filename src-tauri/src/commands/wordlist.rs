//! Word list manager (Accordance/BibleWorks "word list"): the lemmas of a canon range of the
//! original text with their count in the range and in the whole testament, lexicon form,
//! transliteration and gloss. Counting follows the word study: every source word with a Strong
//! number, the NT restricted to the Textus Receptus (`text_witness LIKE '%K%'`, as `ws_occurrence`).
//!
//! Only the free lexicon and source-word data are read; no passage text is returned. The list is
//! bounded ([`MAX_ENTRIES`]); filtering by the testament total is done here, sorting in the UI.

use std::collections::HashMap;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::commands::wordstudy::text::{has_table, lang_of, LText, Lang, WordText};
use crate::commands::blocking;
use crate::content::{ContentError, ContentStore, Db, Result};
use crate::AppState;

/// Most lemmas returned (the whole OT has about 8,700).
pub const MAX_ENTRIES: usize = 10_000;
const MIN_CANON: i64 = 1_000_000;
const MAX_CANON: i64 = 99_999_999;

#[derive(Deserialize, Debug, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct WordListRequest {
    pub canon_from: i64,
    pub canon_to: i64,
    /// Keep lemmas occurring at most this often in their testament.
    #[serde(default)]
    pub max_total: Option<i64>,
    /// Keep lemmas occurring at least this often in their testament.
    #[serde(default)]
    pub min_total: Option<i64>,
    /// Keep lemmas occurring at least this often in the range.
    #[serde(default)]
    pub min_count: Option<i64>,
    /// Interface language of the glosses (`de`, `en`, `pl`).
    #[serde(default)]
    pub lang: Option<String>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WordListEntry {
    pub testament: String,
    pub strong: i64,
    pub lemma: Option<String>,
    pub translit: Option<String>,
    pub gloss: Option<LText>,
    /// Occurrences in the range.
    pub count: i64,
    /// Occurrences in the whole testament.
    pub total: i64,
    /// First occurrence in the range (canon id).
    pub first: i64,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WordList {
    pub entries: Vec<WordListEntry>,
    /// Source words with a Strong number in the range.
    pub words: i64,
    /// Different lemmas in the range (before the filters).
    pub lemmas: i64,
    /// More entries matched than [`MAX_ENTRIES`].
    pub truncated: bool,
}

/// Lemma counts of a range: (testament, strong) → (count, first canon id); total source words.
pub fn range_counts(bible: &Connection, from: i64, to: i64) -> Result<(Vec<(String, i64, i64, i64)>, i64)> {
    let mut stmt = bible.prepare_cached(
        "SELECT testament, strong, count(*), min(canon_id) FROM src_word
          WHERE canon_id BETWEEN ?1 AND ?2 AND strong IS NOT NULL AND (testament = 'OT' OR text_witness LIKE '%K%')
          GROUP BY testament, strong",
    )?;
    let rows = stmt.query_map(params![from, to], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?, r.get::<_, i64>(3)?)))?;
    let rows = rows.collect::<std::result::Result<Vec<_>, _>>()?;
    let words = rows.iter().map(|r| r.2).sum();
    Ok((rows, words))
}

/// Testament totals of lemmas from the word-study index (`ws_book_count` in `studio.szdb`).
pub fn totals_indexed(studio: &Connection, keys: &[(String, i64)]) -> Result<HashMap<(String, i64), i64>> {
    let mut stmt = studio.prepare_cached("SELECT coalesce(sum(n), 0) FROM ws_book_count WHERE testament = ?1 AND strong = ?2")?;
    let mut out = HashMap::with_capacity(keys.len());
    for (t, n) in keys {
        out.insert((t.clone(), *n), stmt.query_row(params![t, n], |r| r.get(0))?);
    }
    Ok(out)
}

/// Testament totals counted in `src_word` (same witness rule), when the index is missing.
pub fn totals_counted(bible: &Connection, keys: &[(String, i64)]) -> Result<HashMap<(String, i64), i64>> {
    let mut stmt = bible.prepare_cached("SELECT count(*) FROM src_word WHERE testament = ?1 AND strong = ?2 AND (testament = 'OT' OR text_witness LIKE '%K%')")?;
    let mut out = HashMap::with_capacity(keys.len());
    for (t, n) in keys {
        out.insert((t.clone(), *n), stmt.query_row(params![t, n], |r| r.get(0))?);
    }
    Ok(out)
}

/// Keeps the entries the request's filters allow.
pub fn passes(req: &WordListRequest, count: i64, total: i64) -> bool {
    req.max_total.is_none_or(|m| total <= m) && req.min_total.is_none_or(|m| total >= m) && req.min_count.is_none_or(|m| count >= m)
}

pub fn validate(req: &WordListRequest) -> Result<()> {
    if req.canon_from < MIN_CANON || req.canon_to < req.canon_from || req.canon_to > MAX_CANON {
        return Err(ContentError::Other("invalid range".into()));
    }
    Ok(())
}

pub fn word_list_in(store: &ContentStore, req: &WordListRequest) -> Result<WordList> {
    validate(req)?;
    let lang = lang_of(req.lang.as_deref().unwrap_or("en"));
    let (counts, words) = store.with(Db::Bible, |c| range_counts(c, req.canon_from, req.canon_to))?;
    let keys: Vec<(String, i64)> = counts.iter().map(|r| (r.0.clone(), r.1)).collect();
    let indexed = store.has(Db::Studio) && store.with(Db::Studio, |s| Ok(has_table(s, "ws_book_count")))?;
    let totals = if indexed { store.with(Db::Studio, |s| totals_indexed(s, &keys))? } else { store.with(Db::Bible, |c| totals_counted(c, &keys))? };
    store.with(Db::Bible, |c| assemble(c, lang, req, counts, words, &totals))
}

/// Entries of the range counts that pass the filters, with lexicon form and gloss.
pub fn assemble(
    c: &Connection,
    lang: Lang,
    req: &WordListRequest,
    counts: Vec<(String, i64, i64, i64)>,
    words: i64,
    totals: &HashMap<(String, i64), i64>,
) -> Result<WordList> {
    let lemmas = counts.len() as i64;
    let mut kept: Vec<(String, i64, i64, i64, i64)> = counts
        .into_iter()
        .map(|(t, n, count, first)| {
            let total = totals.get(&(t.clone(), n)).copied().unwrap_or(count).max(count);
            (t, n, count, first, total)
        })
        .filter(|e| passes(req, e.2, e.4))
        .collect();
    // Most frequent first, so a cut keeps the most useful part.
    kept.sort_by(|a, b| b.2.cmp(&a.2).then(a.3.cmp(&b.3)));
    let truncated = kept.len() > MAX_ENTRIES;
    kept.truncate(MAX_ENTRIES);
    let mut text = WordText::new(c, lang);
    let mut entries = Vec::with_capacity(kept.len());
    for (t, n, count, first, total) in kept {
        let (lemma, translit) = c
            .prepare_cached("SELECT lemma, translit FROM strong WHERE testament = ?1 AND number = ?2")?
            .query_row(params![t, n], |r| Ok((r.get::<_, Option<String>>(0)?, r.get::<_, Option<String>>(1)?)))
            .optional()?
            .unwrap_or((None, None));
        let gloss = text.strong_gloss(&t, n)?;
        entries.push(WordListEntry { testament: t, strong: n, lemma, translit, gloss, count, total, first });
    }
    Ok(WordList { entries, words, lemmas, truncated })
}

#[tauri::command]
pub async fn word_list(state: State<'_, AppState>, request: WordListRequest) -> Result<WordList> {
    let store = state.store()?;
    blocking(move || word_list_in(&store, &request)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bible() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE src_word (id INTEGER PRIMARY KEY, testament TEXT NOT NULL, canon_id INTEGER NOT NULL, ordinal INTEGER NOT NULL,
                                    surface TEXT NOT NULL, strong INTEGER, morph TEXT, gloss_en TEXT, text_witness TEXT);
             CREATE TABLE strong (testament TEXT, number INTEGER, lemma TEXT, translit TEXT, gloss_en TEXT, gloss_de TEXT, def_de TEXT, def_en TEXT,
                                  PRIMARY KEY (testament, number));
             INSERT INTO strong VALUES ('NT', 3056, 'λόγος', 'logos', 'word', 'Wort', NULL, NULL),
                                       ('NT', 2316, 'θεός', 'theos', 'God', 'Gott', NULL, NULL),
                                       ('NT', 746, 'ἀρχή', 'archē', 'beginning', 'Anfang', NULL, NULL),
                                       ('NT', 9999, 'ὕλη', 'hylē', 'forest', NULL, NULL, NULL);
             INSERT INTO src_word (id, testament, canon_id, ordinal, surface, strong, text_witness) VALUES
               (1, 'NT', 43001001, 1, 'Ἐν', NULL, 'NKO'),
               (2, 'NT', 43001001, 2, 'ἀρχῇ', 746, 'NKO'),
               (3, 'NT', 43001001, 3, 'λόγος', 3056, 'NKO'),
               (4, 'NT', 43001001, 4, 'λόγος', 3056, 'NKO'),
               (5, 'NT', 43001001, 5, 'θεόν', 2316, 'NKO'),
               (6, 'NT', 43001002, 1, 'θεόν', 2316, 'NKO'),
               (7, 'NT', 43001002, 2, 'λόγος', 3056, 'NO'),
               (8, 'NT', 43001003, 1, 'ὕλη', 9999, 'K'),
               (9, 'NT', 59003005, 1, 'ὕλη', 9999, 'NKO'),
               (10, 'NT', 66001002, 1, 'λόγον', 3056, 'NKO'),
               (11, 'NT', 66001002, 2, 'θεοῦ', 2316, 'NKO');",
        )
        .unwrap();
        c
    }

    fn req(from: i64, to: i64) -> WordListRequest {
        WordListRequest { canon_from: from, canon_to: to, lang: Some("de".into()), ..Default::default() }
    }

    fn list(c: &Connection, r: &WordListRequest) -> WordList {
        let (counts, words) = range_counts(c, r.canon_from, r.canon_to).unwrap();
        let keys: Vec<(String, i64)> = counts.iter().map(|e| (e.0.clone(), e.1)).collect();
        let totals = totals_counted(c, &keys).unwrap();
        assemble(c, Lang::De, r, counts, words, &totals).unwrap()
    }

    #[test]
    fn counts_lemmas_of_a_range_with_the_textus_receptus_rule() {
        let c = bible();
        let l = list(&c, &req(43_001_000, 43_001_999));
        // Words without Strong number and NA-only words (no K) do not count.
        assert_eq!(l.words, 6);
        assert_eq!(l.lemmas, 4);
        let by: HashMap<i64, &WordListEntry> = l.entries.iter().map(|e| (e.strong, e)).collect();
        assert_eq!((by[&3056].count, by[&3056].total, by[&3056].first), (2, 3, 43_001_001));
        assert_eq!((by[&2316].count, by[&2316].total), (2, 3));
        assert_eq!(by[&3056].lemma.as_deref(), Some("λόγος"));
        assert_eq!(by[&3056].gloss.as_ref().map(|g| g.text.as_str()), Some("Wort"));
        // No German gloss: the English one, flagged.
        assert_eq!(by[&9999].gloss.as_ref().map(|g| (g.text.as_str(), g.fallback)), Some(("forest", true)));
        // Most frequent first.
        assert_eq!(l.entries[0].count, 2);
        assert_eq!(l.entries.last().unwrap().count, 1);
    }

    #[test]
    fn filters_by_testament_total_and_range_count() {
        let c = bible();
        let rare = list(&c, &WordListRequest { max_total: Some(2), ..req(43_001_000, 43_001_999) });
        let mut strongs: Vec<i64> = rare.entries.iter().map(|e| e.strong).collect();
        strongs.sort();
        assert_eq!(strongs, vec![746, 9999]);
        let common = list(&c, &WordListRequest { min_total: Some(3), min_count: Some(2), ..req(43_001_000, 43_001_999) });
        assert_eq!(common.entries.len(), 2);
        assert!(!common.truncated);
    }

    #[test]
    fn rejects_invalid_ranges() {
        assert!(validate(&req(0, 10)).is_err());
        assert!(validate(&req(43_001_005, 43_001_001)).is_err());
        assert!(validate(&req(43_001_001, 43_001_001)).is_ok());
    }

    #[test]
    fn keeps_filters_honest() {
        let r = WordListRequest { max_total: Some(10), min_total: Some(2), min_count: Some(1), ..req(1_001_001, 1_001_001) };
        assert!(passes(&r, 1, 2));
        assert!(!passes(&r, 1, 11));
        assert!(!passes(&r, 1, 1));
        assert!(!passes(&r, 0, 5));
    }

    /// Real content package (skipped without it): John 1 in the TR has about 870 counted words and
    /// λόγος (G3056) four times, with a testament total far above the chapter count.
    #[cfg(has_material)]
    #[test]
    fn john_1_from_the_real_content() {
        let Some(dir) = crate::budget::content_dir() else { return };
        let store = ContentStore::open(&dir).expect("open content package");
        let t0 = std::time::Instant::now();
        let l = word_list_in(&store, &WordListRequest { canon_from: 43_001_001, canon_to: 43_001_999, lang: Some("de".into()), ..Default::default() }).unwrap();
        let ms = t0.elapsed().as_millis();
        assert!(l.words > 700 && l.words < 1100, "words {}", l.words);
        let logos = l.entries.iter().find(|e| e.testament == "NT" && e.strong == 3056).expect("λόγος");
        // Jn 1:1 (three times) and 1:14.
        assert!(logos.count == 4 && logos.total > 300, "{logos:?}");
        assert!(logos.gloss.is_some());
        let rare = word_list_in(&store, &WordListRequest { canon_from: 43_001_001, canon_to: 43_001_999, max_total: Some(10), ..Default::default() }).unwrap();
        assert!(!rare.entries.is_empty() && rare.entries.iter().all(|e| e.total <= 10));
        let book = word_list_in(&store, &WordListRequest { canon_from: 43_000_000, canon_to: 43_999_999, ..Default::default() }).unwrap();
        assert!(book.lemmas > 900, "John: {} lemmas", book.lemmas);
        eprintln!("WORDLIST john1 {ms} ms, {} words, {} lemmas; John {} lemmas", l.words, l.lemmas, book.lemmas);
    }
}
