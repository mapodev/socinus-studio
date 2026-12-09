//! Exploring imported modules (F18): the outline tree of a book or Bible, one search over all
//! imported modules (book sections, commentaries, dictionaries, devotionals and the verses of
//! imported Bibles) and the concordance of an imported Bible. Every result is bounded.

use std::collections::BTreeMap;
use std::time::Instant;

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use super::query::{fts_query, search_entries, snippet, EntryHit, ModuleRef};
use super::writer::fold_query;
use super::{ModuleError, ModuleInfo, ModuleKind, ModuleStore};
use crate::content::{ContentError, Result};

/// Most outline entries returned.
pub const MAX_OUTLINE: i64 = 5_000;

/// One node of an outline. Books: `level` 1–6 from the table of contents (or the sections), with
/// the section to open. Bibles: one node per book (`book`, `chapters`); the UI lists chapters.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OutlineNode {
    pub level: i64,
    pub title: String,
    pub section_id: Option<i64>,
    pub anchor: Option<String>,
    pub book: Option<i64>,
    pub chapters: Option<i64>,
}

fn not_found() -> ContentError {
    ContentError::Other("[module:not-found] module not installed".into())
}

fn info(store: &ModuleStore, id: i64) -> Result<ModuleInfo> {
    store.info(id).ok_or_else(not_found)
}

/// Outline of a book (table of contents, else its sections) or of a Bible (books with chapter
/// counts; names in the module's language when it has its own, else `ui_lang` de/en).
pub fn outline(store: &ModuleStore, id: i64, ui_lang: &str) -> Result<Vec<OutlineNode>> {
    let m = info(store, id)?;
    match m.kind {
        ModuleKind::Book => store.with(id, |c| {
            let mut s = c.prepare("SELECT level, title, section_id, anchor FROM toc ORDER BY ordinal LIMIT ?1")?;
            let rows = s.query_map([MAX_OUTLINE], |r| {
                Ok(OutlineNode { level: r.get(0)?, title: r.get(1)?, section_id: Some(r.get(2)?), anchor: r.get(3)?, book: None, chapters: None })
            })?;
            let toc: Vec<OutlineNode> = rows.collect::<std::result::Result<_, _>>()?;
            if !toc.is_empty() {
                return Ok(toc);
            }
            let mut s = c.prepare("SELECT level, title, id FROM section WHERE title <> '' ORDER BY ordinal LIMIT ?1")?;
            let rows = s.query_map([MAX_OUTLINE], |r| {
                Ok(OutlineNode { level: r.get::<_, i64>(0)?.clamp(1, 6), title: r.get(1)?, section_id: Some(r.get(2)?), anchor: None, book: None, chapters: None })
            })?;
            Ok(rows.collect::<std::result::Result<_, _>>()?)
        }),
        ModuleKind::Bible => store.with(id, |c| {
            let name_col = if ui_lang == "de" { "b.name_de" } else { "b.name_en" };
            let mut s = c.prepare(&format!(
                "SELECT b.id, IFNULL((SELECT n.name FROM book_name n WHERE n.book_id = b.id LIMIT 1), {name_col}), b.chapter_count FROM book b ORDER BY b.id"
            ))?;
            let rows = s.query_map([], |r| {
                Ok(OutlineNode { level: 1, title: r.get(1)?, section_id: None, anchor: None, book: Some(r.get(0)?), chapters: Some(r.get(2)?) })
            })?;
            Ok(rows.collect::<std::result::Result<_, _>>()?)
        }),
        _ => Ok(vec![]),
    }
}

/// A verse of an imported Bible found by the search.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerseHit {
    pub module: ModuleRef,
    pub canon_id: i64,
    pub book: i64,
    pub chapter: i64,
    pub verse: i64,
    pub snippet: String,
}

/// Result of the search over imported modules.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedHits {
    pub entries: Vec<EntryHit>,
    pub verses: Vec<VerseHit>,
    pub ms: u64,
}

fn fts_table(code: &str) -> String {
    // Module codes are generated (`u_<hex>`); the name goes into SQL text.
    debug_assert!(code.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'), "{code}");
    format!("fts_bible_{}", code.to_ascii_lowercase())
}

fn verse_rows(c: &Connection, m: &ModuleInfo, fts: &str, q: &str, limit: i64) -> Result<Vec<VerseHit>> {
    let table = fts_table(&m.code);
    let mut s = c.prepare(&format!(
        "SELECT v.canon_id, v.local_book, v.local_chapter, v.local_verse, v.text FROM {table} f JOIN verse v ON v.rowid = f.rowid WHERE {table} MATCH ?1 ORDER BY v.rowid LIMIT ?2"
    ))?;
    let rows = s.query_map(params![fts, limit], |r| {
        Ok(VerseHit { module: ModuleRef::from(m), canon_id: r.get(0)?, book: r.get(1)?, chapter: r.get(2)?, verse: r.get(3)?, snippet: snippet(&r.get::<_, String>(4)?, q, 200) })
    })?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

/// Searches every enabled imported module (or one): entries of books, commentaries,
/// dictionaries and devotionals, and verses of imported Bibles. At most `limit` of each.
pub fn search_all(store: &ModuleStore, q: &str, module_id: Option<i64>, limit: usize) -> ImportedHits {
    let start = Instant::now();
    let limit = limit.clamp(1, 300);
    let entries = search_entries(store, q, module_id, &[], limit);
    let mut verses = Vec::new();
    if let Some(fts) = fts_query(q) {
        for m in store.enabled(ModuleKind::Bible).into_iter().filter(|m| module_id.is_none_or(|id| id == m.id)) {
            let left = limit.saturating_sub(verses.len());
            if left == 0 {
                break;
            }
            if let Some(rows) = store.try_with(m.id, |c| verse_rows(c, &m, &fts, q, left as i64)) {
                verses.extend(rows);
            }
        }
    }
    ImportedHits { entries, verses, ms: start.elapsed().as_millis() as u64 }
}

/// Strong number of a concordance word and how often it stands behind it.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StrongCount {
    /// `H1234` / `G3056`.
    pub strong: String,
    pub count: i64,
}

/// Concordance of one word in an imported Bible.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Concordance {
    pub word: String,
    /// Verses containing the word.
    pub total: i64,
    /// `[book, verses]` in canonical order.
    pub by_book: Vec<[i64; 2]>,
    /// Strong numbers tagged on the word (modules with Strong numbers), most frequent first.
    pub strongs: Vec<StrongCount>,
    pub hits: Vec<VerseHit>,
}

/// Most verses scanned for Strong numbers.
const STRONG_SCAN: i64 = 3_000;

/// Words of a verse by its `tokens_json` (`[gap, length]` per word, UTF-16 units).
fn token_words(text: &str, tokens_json: &str) -> Vec<String> {
    let Ok(tokens) = serde_json::from_str::<Vec<[usize; 2]>>(tokens_json) else { return vec![] };
    let units: Vec<u16> = text.encode_utf16().collect();
    let mut cursor = 0usize;
    let mut out = Vec::with_capacity(tokens.len());
    for [gap, len] in tokens {
        cursor += gap;
        let end = (cursor + len).min(units.len());
        out.push(String::from_utf16_lossy(&units[cursor.min(end)..end]));
        cursor = end;
    }
    out
}

/// Concordance of `word` (one word, exact form after folding) in the imported Bible `id`: verse
/// count, distribution over books, Strong numbers and the first `limit` verses. Input that folds
/// to more than one index term ("Jesu-Christi") has no concordance (total 0); the search tab
/// treats it as a normal search.
pub fn concordance(store: &ModuleStore, id: i64, word: &str, limit: usize) -> Result<Concordance> {
    let m = info(store, id)?;
    if m.kind != ModuleKind::Bible {
        return Err(ModuleError::new("not-found", "not a Bible module").into());
    }
    let folded = fold_query(word);
    let terms: Vec<&str> = folded.split(|c: char| !c.is_alphanumeric()).filter(|t| !t.is_empty()).collect();
    let term = if terms.len() == 1 { terms[0].to_string() } else { String::new() };
    if term.is_empty() || term.chars().count() > 60 {
        return Ok(Concordance { word: word.trim().to_string(), total: 0, by_book: vec![], strongs: vec![], hits: vec![] });
    }
    let fts = format!("\"{term}\"");
    let table = fts_table(&m.code);
    store.with(id, |c| {
        let mut by_book: Vec<[i64; 2]> = Vec::new();
        {
            let mut s = c.prepare(&format!("SELECT v.local_book, count(*) FROM {table} f JOIN verse v ON v.rowid = f.rowid WHERE {table} MATCH ?1 GROUP BY v.local_book ORDER BY v.local_book"))?;
            for r in s.query_map([&fts], |r| Ok([r.get::<_, i64>(0)?, r.get::<_, i64>(1)?]))? {
                by_book.push(r?);
            }
        }
        let total = by_book.iter().map(|b| b[1]).sum();
        let hits = verse_rows(c, &m, &fts, &term, limit.clamp(1, 500) as i64)?;
        let has_strongs: bool = c.query_row("SELECT 1 FROM token_strong LIMIT 1", [], |_| Ok(true)).optional()?.unwrap_or(false);
        let mut counts: BTreeMap<String, i64> = BTreeMap::new();
        if has_strongs {
            let mut s = c.prepare(&format!("SELECT v.canon_id, v.text, v.tokens_json FROM {table} f JOIN verse v ON v.rowid = f.rowid WHERE {table} MATCH ?1 LIMIT ?2"))?;
            let mut strong = c.prepare("SELECT token_index, testament, strong FROM token_strong WHERE version_id = 1 AND canon_id = ?1")?;
            let rows: Vec<(i64, String, String)> = s.query_map(params![fts, STRONG_SCAN], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<std::result::Result<_, _>>()?;
            for (canon, text, tokens) in rows {
                let words = token_words(&text, &tokens);
                let at: Vec<usize> = words.iter().enumerate().filter(|(_, w)| fold_query(w).trim() == term).map(|(i, _)| i).collect();
                if at.is_empty() {
                    continue;
                }
                for r in strong.query_map([canon], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?)))? {
                    let (token, testament, number) = r?;
                    if at.contains(&(token as usize)) {
                        *counts.entry(format!("{}{}", if testament == "OT" { 'H' } else { 'G' }, number)).or_default() += 1;
                    }
                }
            }
        }
        let mut strongs: Vec<StrongCount> = counts.into_iter().map(|(strong, count)| StrongCount { strong, count }).collect();
        strongs.sort_by(|a, b| b.count.cmp(&a.count).then(a.strong.cmp(&b.strong)));
        strongs.truncate(30);
        Ok(Concordance { word: term.clone(), total, by_book, strongs, hits })
    })
}

#[cfg(test)]
mod tests {
    use super::token_words;

    #[test]
    fn token_words_follow_utf16_offsets() {
        assert_eq!(token_words("Im Anfang war", "[[0,2],[1,6],[1,3]]"), vec!["Im", "Anfang", "war"]);
        assert_eq!(token_words("Ἐν ἀρχῇ", "[[0,2],[1,4]]"), vec!["Ἐν", "ἀρχῇ"]);
        assert!(token_words("x", "not json").is_empty());
    }
}
