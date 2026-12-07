//! Reader's edition (FEATURES N12): the Greek NT or Hebrew OT as running text, with a gloss for
//! every word whose lexeme occurs fewer than a chosen number of times in its testament — as
//! footnotes per verse (like the UBS Reader's GNT) or in a side column next to each verse.
//!
//! Glosses come from the lexicon in the document language; where a Polish (or German) gloss is
//! still missing the English one is shown and marked. The NT text follows the same witness rule
//! as the reader (`text_witness LIKE '%K%'`), so counts and running text agree.

use std::collections::{BTreeMap, HashMap, HashSet};

use rusqlite::params;
use serde::Deserialize;
use serde_json::{json, Value};

use super::{clip, split, Ctx, PassageRef, PdfData};
use crate::commands::wordstudy::text::WordText;
use crate::content::{ContentError, Db, Result};
use crate::pdf::Mode;

/// Verses per document (the longest book, the Psalms, has 2,461).
pub(super) const MAX_READER_VERSES: usize = 2600;
/// Verses typeset for the on-screen preview (only the first pages are shown anyway).
const PREVIEW_VERSES: usize = 120;
/// Characters of one gloss.
const MAX_GLOSS_CHARS: usize = 60;

/// Where the glosses go.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum Placement {
    /// Per verse at the foot of the page.
    #[default]
    Footnote,
    /// One verse per line with its glosses in a side column.
    Margin,
}

/// Options of a reader's edition (`PdfData.reader`).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ReaderOptions {
    /// Gloss every lexeme occurring fewer than this many times in its testament (1–1000).
    pub threshold: u32,
    pub placement: Placement,
    /// Gloss proper names too.
    pub names: bool,
    /// Gloss a lexeme again at every occurrence (default: once per chapter).
    pub repeat: bool,
}

impl Default for ReaderOptions {
    fn default() -> Self {
        ReaderOptions { threshold: 30, placement: Placement::Footnote, names: false, repeat: false }
    }
}

/// One source word as read from `src_word`.
struct Word {
    canon_id: i64,
    surface: String,
    strong: Option<i64>,
    morph: Option<String>,
}

/// Proper names are left unglossed unless asked: Greek lemmas start with a capital letter, the
/// Hebrew morphology marks them `Np`.
fn is_name(lemma: &str, morph: Option<&str>, ot: bool) -> bool {
    if ot {
        morph.is_some_and(|m| m.split('/').any(|p| p.trim_start_matches(|c: char| c == 'H' || c == 'A').starts_with("Np")))
    } else {
        lemma.chars().next().is_some_and(char::is_uppercase)
    }
}

/// Footnote mark of the n-th gloss of a verse: a, b, …, z, aa, ab, …
fn mark(n: usize) -> String {
    let letters = b"abcdefghijklmnopqrstuvwxyz";
    if n < 26 {
        (letters[n] as char).to_string()
    } else {
        format!("{}{}", letters[(n / 26 - 1) % 26] as char, letters[n % 26] as char)
    }
}

/// Running text of a source word: morpheme separators dropped, a trailing paragraph mark split off.
fn clean_surface(surface: &str) -> (String, bool) {
    let s = surface.replace(['/', '\\'], "");
    let para = s.ends_with('¶');
    (s.trim_end_matches('¶').trim().to_string(), para)
}

pub(super) fn reader_edition(cx: &mut Ctx, data: &PdfData, mode: Mode) -> Result<Value> {
    let opt = data.reader.clone().unwrap_or_default();
    let threshold = opt.threshold.clamp(1, 1000) as i64;
    let passages: Vec<PassageRef> = data.passages.clone();
    let first = passages.first().ok_or_else(|| ContentError::Other("Leseausgabe ohne Stelle".into()))?;
    let testament = cx.books.testament.get(&(first.from / 1_000_000)).cloned().unwrap_or_else(|| "NT".into());
    let ot = testament == "OT";
    if passages.iter().any(|p| cx.books.testament.get(&(p.from / 1_000_000)) != Some(&testament)) {
        return Err(ContentError::Other("Leseausgabe: alle Stellen aus einem Testament".into()));
    }
    let max_verses = if mode == Mode::Preview { PREVIEW_VERSES } else { MAX_READER_VERSES };

    // Words of all passages, at most `max_verses` verses.
    let witness = if ot { "" } else { " AND text_witness LIKE '%K%'" };
    let mut words: Vec<Word> = Vec::new();
    let mut verses_seen: HashSet<i64> = HashSet::new();
    let mut cut = false;
    cx.store.with(Db::Bible, |c| {
        let sql = format!(
            "SELECT canon_id, surface, strong, morph FROM src_word
              WHERE canon_id BETWEEN ?1 AND ?2 AND testament = ?3{witness} ORDER BY canon_id, ordinal"
        );
        let mut stmt = c.prepare_cached(&sql)?;
        'passages: for p in &passages {
            let rows = stmt.query_map(params![p.from, p.to, testament], |r| {
                Ok(Word { canon_id: r.get(0)?, surface: r.get(1)?, strong: r.get(2)?, morph: r.get(3)? })
            })?;
            for w in rows {
                let w = w?;
                if !verses_seen.contains(&w.canon_id) {
                    if verses_seen.len() >= max_verses {
                        cut = true;
                        break 'passages;
                    }
                    verses_seen.insert(w.canon_id);
                }
                words.push(w);
            }
        }
        Ok(())
    })?;
    if cut && mode == Mode::Export {
        cx.limited = true;
    }

    // Frequencies of the lexemes in the passage, counted over the whole testament.
    let strongs: HashSet<i64> = words.iter().filter_map(|w| w.strong).collect();
    let lang = cx.lang;
    struct Entry {
        lemma: String,
        count: i64,
        gloss: Option<String>,
        fallback: Option<&'static str>,
    }
    let entries: HashMap<i64, Entry> = cx.store.with(Db::Bible, |c| {
        let mut count = c.prepare_cached(&format!("SELECT count(*) FROM src_word WHERE testament = ?1 AND strong = ?2{witness}"))?;
        let mut lemma = c.prepare_cached("SELECT lemma FROM strong WHERE testament = ?1 AND number = ?2")?;
        let mut glosses = WordText::new(c, lang);
        let mut out = HashMap::new();
        for &n in &strongs {
            let total: i64 = count.query_row(params![testament, n], |r| r.get(0))?;
            if total >= threshold {
                continue;
            }
            let lemma: Option<String> = lemma.query_row(params![testament, n], |r| r.get(0)).ok().flatten();
            let gloss = glosses.strong_gloss(&testament, n)?;
            let fallback = gloss.as_ref().filter(|g| g.lang != lang.code()).map(|g| g.lang);
            out.insert(
                n,
                Entry {
                    lemma: lemma.unwrap_or_default(),
                    count: total,
                    gloss: gloss.map(|g| clip(&g.text, MAX_GLOSS_CHARS)),
                    fallback,
                },
            );
        }
        Ok(out)
    })?;

    // Running text: chapters → paragraphs → verse segments; glosses attached to each verse.
    let mut chapters: BTreeMap<(i64, i64), Vec<Vec<Value>>> = BTreeMap::new();
    let mut verse_glosses: Vec<Value> = Vec::new();
    let mut segment: Vec<Value> = Vec::new();
    let mut current: Option<i64> = None;
    let mut glossed_in_chapter: HashSet<i64> = HashSet::new();
    let mut fallback_used = false;
    let mut glossed = 0usize;

    // A verse segment: `n` only on the segment that starts the verse; glosses with it.
    let flush = |chapters: &mut BTreeMap<(i64, i64), Vec<Vec<Value>>>, key: (i64, i64), seg: Value, new_para: bool| {
        let paras = chapters.entry(key).or_default();
        if paras.is_empty() || new_para {
            paras.push(Vec::new());
        }
        if let Some(p) = paras.last_mut() {
            p.push(seg);
        }
    };
    let mut pending_para_break = false;
    let mut seg_start_verse: Option<i64> = None;
    for w in &words {
        let (book, ch, v) = split(w.canon_id);
        if current != Some(w.canon_id) {
            // Close the previous segment.
            if let Some(id) = current {
                let (b0, c0, _) = split(id);
                let seg = json!({ "n": seg_start_verse, "words": std::mem::take(&mut segment), "glosses": std::mem::take(&mut verse_glosses) });
                flush(&mut chapters, (b0, c0), seg, false);
                if (b0, c0) != (book, ch) {
                    glossed_in_chapter.clear();
                }
            }
            if pending_para_break {
                chapters.entry((book, ch)).or_default().push(Vec::new());
                pending_para_break = false;
            }
            current = Some(w.canon_id);
            seg_start_verse = Some(v);
        }
        let (text, para) = clean_surface(&w.surface);
        let mut m: Option<String> = None;
        if let Some(e) = w.strong.and_then(|n| entries.get(&n).map(|e| (n, e))) {
            let (n, e) = e;
            let wanted = e.gloss.is_some() && (opt.names || !is_name(&e.lemma, w.morph.as_deref(), ot));
            if wanted && (opt.repeat || glossed_in_chapter.insert(n)) {
                let mk = mark(verse_glosses.len());
                fallback_used |= e.fallback.is_some();
                glossed += 1;
                verse_glosses.push(json!({
                    "mark": mk,
                    "lemma": e.lemma,
                    "gloss": e.gloss,
                    "count": e.count,
                    "fallback": e.fallback,
                }));
                m = Some(mk);
            }
        }
        if !text.is_empty() {
            segment.push(json!([text, m]));
        }
        // A paragraph mark starts a new paragraph with the next verse (a verse is never split).
        pending_para_break |= para;
    }
    if let Some(id) = current {
        let (b0, c0, _) = split(id);
        let seg = json!({ "n": seg_start_verse, "words": segment, "glosses": verse_glosses });
        flush(&mut chapters, (b0, c0), seg, false);
    }

    let mut books_seen: HashSet<i64> = HashSet::new();
    let chapters: Vec<Value> = chapters
        .into_iter()
        .map(|((book, ch), paras)| {
            let paragraphs: Vec<Value> = paras
                .into_iter()
                .map(|p| p.into_iter().filter(|s| s["words"].as_array().is_some_and(|a| !a.is_empty())).collect::<Vec<_>>())
                .filter(|p| !p.is_empty())
                .map(Value::Array)
                .collect();
            json!({
                "book": books_seen.insert(book).then(|| cx.books.name(book, true)),
                "chapter": ch,
                "label": cx.books.label(book * 1_000_000 + ch * 1000, book * 1_000_000 + ch * 1000 + 999, true),
                "paragraphs": paragraphs,
            })
        })
        .collect();

    // Nothing protected is set (source text CC BY, lexicon free); the guard still sees the request.
    cx.gate.decide(mode)?;
    cx.extra_sources.push("step");
    cx.extra_sources.push("lexiconSource");

    let range = match (passages.first(), passages.last()) {
        (Some(a), Some(b)) if passages.len() == 1 => cx.books.label(a.from, b.to, true),
        (Some(a), _) => cx.books.label(a.from, a.to, true),
        _ => String::new(),
    };
    Ok(json!({
        "defaultTitle": range,
        "rtl": ot,
        "testament": testament,
        "threshold": threshold,
        "placement": match opt.placement { Placement::Footnote => "footnote", Placement::Margin => "margin" },
        "chapters": chapters,
        "glossCount": glossed,
        "fallbackUsed": fallback_used,
        "previewCut": cut && mode == Mode::Preview,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn marks_and_surfaces() {
        assert_eq!(mark(0), "a");
        assert_eq!(mark(25), "z");
        assert_eq!(mark(26), "aa");
        assert_eq!(mark(27), "ab");
        assert_eq!(clean_surface("κατέλαβεν.¶"), ("κατέλαβεν.".to_string(), true));
        assert_eq!(clean_surface("וְ/הָ/אָרֶץ"), ("וְהָאָרֶץ".to_string(), false));
    }

    #[test]
    fn names() {
        assert!(is_name("Ἰωάννης", None, false));
        assert!(!is_name("μονογενής", None, false));
        assert!(is_name("מֹשֶׁה", Some("HNpm"), true));
        assert!(is_name("x", Some("Hc/Np"), true));
        assert!(!is_name("אֶרֶץ", Some("HR/Ncfsa"), true));
    }
}
