//! Sources for the Bible study builder (FEATURES L63): for a passage, the Racovian Catechism
//! questions whose question or answer cites one of its verses, and Socinian work passages citing
//! it (one per work). Everything comes back as an [`Anchor`] (stored in the study) plus a short
//! excerpt for display; the excerpts count against the read throttle like the context rail.
//!
//! Data finding (build 2026-12): the catechism has no question/answer markup, so a citation is
//! attributed to the nearest preceding question paragraph of its section (see `context.rs`). Many
//! short passages are not cited by the catechism at all (Jas 1:19–27 is not); then the questions
//! citing other verses of the same chapter are offered (`catechism_from_chapter`).

use std::collections::HashSet;

use rusqlite::Connection;
use serde::Serialize;
use tauri::State;

use crate::commands::context::{cites_range, indexed_langs, question_before, rank_passages, resolve_lang, CATECHISM_SLUG, EXCERPT_CHARS, QUESTION_CHARS};
use crate::commands::guide::{make_excerpt, ref_detail, Excerpt};
use crate::commands::blocking;
use crate::content::{ContentError, ContentStore, Db, Result};
use crate::guard::{self, ReadKind};
use crate::user::Anchor;
use crate::AppState;

/// Catechism questions offered for one study.
pub const MAX_CATECHISM: usize = 8;
/// Socinian quotes offered for one study (one per work).
pub const MAX_QUOTES: usize = 6;
/// Longest passage a study is built for (verses of the canon numbering).
const MAX_SPAN_CHAPTERS: i64 = 3;

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct StudyCatechism {
    /// Work anchor of the question paragraph (stored in the study instead of the text).
    pub anchor: Anchor,
    pub work_id: i64,
    pub section_id: i64,
    pub block_id: i64,
    /// "Racovian Catechism – section".
    pub citation: String,
    /// The question, at most `QUESTION_CHARS` UTF-16 units (display only).
    pub question: Excerpt,
    /// The verse is cited in a footnote of the answer.
    pub in_footnote: bool,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct StudyQuoteSource {
    /// Work anchor of the sentence around the citation.
    pub anchor: Anchor,
    pub work_id: i64,
    pub section_id: i64,
    pub block_id: i64,
    pub work_title: String,
    pub work_author: Option<String>,
    /// "author, title – section".
    pub citation: String,
    /// Excerpt around the reference (display only).
    pub excerpt: Excerpt,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct StudySources {
    pub lang: String,
    pub lang_fallback: bool,
    pub catechism: Vec<StudyCatechism>,
    /// Distinct catechism questions citing the passage.
    pub catechism_total: u32,
    /// No question cites the passage itself; these cite other verses of its chapter.
    pub catechism_from_chapter: bool,
    pub quotes: Vec<StudyQuoteSource>,
    /// Distinct works citing the passage.
    pub works_total: u32,
}

fn citation(c: &Connection, work_id: i64, section_title: &str) -> Result<String> {
    let (author, title): (Option<String>, String) =
        c.query_row("SELECT author, title FROM work WHERE id = ?1", [work_id], |r| Ok((r.get(0)?, r.get(1)?)))?;
    let mut s = match author {
        Some(a) if !a.trim().is_empty() => format!("{a}, {title}"),
        _ => title,
    };
    if !section_title.trim().is_empty() {
        s.push_str(" – ");
        s.push_str(section_title.trim());
    }
    Ok(s)
}

fn work_lang(c: &Connection, work_id: i64) -> Result<String> {
    Ok(c.query_row("SELECT lang FROM work WHERE id = ?1", [work_id], |r| r.get(0))?)
}

/// A passage within one book spanning at most `MAX_SPAN_CHAPTERS` chapters.
fn valid_span(from: i64, to: i64) -> bool {
    from >= 1_000_000 && to >= from && from / 1_000_000 == to / 1_000_000 && to / 1000 - from / 1000 < MAX_SPAN_CHAPTERS
}

pub fn sources_in(store: &ContentStore, canon_from: i64, canon_to: i64, ui_lang: &str) -> Result<StudySources> {
    if !valid_span(canon_from, canon_to) {
        return Err(ContentError::Other("invalid passage for a study".into()));
    }
    let lang = resolve_lang(indexed_langs(store)?, ui_lang);
    store.with(Db::Library, |c| {
        let (mut cat, rest): (Vec<_>, Vec<_>) = cites_range(c, canon_from, canon_to, &lang)?.into_iter().partition(|x| x.slug == CATECHISM_SLUG);
        let chapter_from = canon_from / 1000 * 1000;
        let catechism_from_chapter = cat.is_empty() && (canon_from > chapter_from || canon_to < chapter_from + 999);
        if catechism_from_chapter {
            cat = cites_range(c, chapter_from, canon_to / 1000 * 1000 + 999, &lang)?.into_iter().filter(|x| x.slug == CATECHISM_SLUG).collect();
        }

        // Catechism: one entry per question paragraph, in catechism order.
        cat.sort_by_key(|x| (x.section_ordinal, x.block_ordinal, x.host_kind == "footnote"));
        let mut seen = HashSet::new();
        let mut questions = Vec::new();
        for cite in cat {
            let Some((qid, text)) = question_before(c, cite.section_id, cite.block_ordinal)? else { continue };
            if seen.insert(qid) {
                questions.push((cite, qid, text));
            }
        }
        let catechism_total = questions.len() as u32;
        questions.truncate(MAX_CATECHISM);

        // Quotes: the works' own text (no prefaces, no footnotes), one passage per work.
        let ranked = rank_passages(rest.into_iter().filter(|x| !x.editorial && x.host_kind == "block").collect());
        let works_total = ranked.iter().map(|x| x.work_id).collect::<HashSet<_>>().len() as u32;
        let mut works = HashSet::new();
        let picked: Vec<_> = ranked.into_iter().filter(|x| works.insert(x.work_id)).take(MAX_QUOTES).collect();

        let units = (questions.len() + picked.len()) as u32;
        if units > 0 {
            guard::check_read(ReadKind::Excerpt, units)?;
        }

        let mut catechism = Vec::with_capacity(questions.len());
        for (cite, qid, text) in questions {
            catechism.push(StudyCatechism {
                anchor: Anchor::Work {
                    work_slug: CATECHISM_SLUG.into(),
                    lang: work_lang(c, cite.work_id)?,
                    block_id: qid,
                    char_start: 0,
                    char_end: text.chars().count().max(1) as i64,
                },
                work_id: cite.work_id,
                section_id: cite.section_id,
                block_id: qid,
                citation: citation(c, cite.work_id, &cite.section_title)?,
                question: make_excerpt(&text, 0, 0, QUESTION_CHARS),
                in_footnote: cite.host_kind == "footnote",
            });
        }

        let mut quotes = Vec::with_capacity(picked.len());
        for cite in picked {
            let Some(d) = ref_detail(c, cite.ref_id)? else { continue };
            let text = guard::block_text(&d.host_json);
            let chars: Vec<char> = text.chars().collect();
            if chars.is_empty() {
                continue;
            }
            let (s, e) = crate::pdf::data::sentence_range(&chars, d.char_start.max(0) as usize, d.char_end.max(0) as usize);
            if s >= e {
                continue;
            }
            quotes.push(StudyQuoteSource {
                anchor: Anchor::Work {
                    work_slug: cite.slug.clone(),
                    lang: d.work_lang.clone(),
                    block_id: d.block_id,
                    char_start: s as i64,
                    char_end: e as i64,
                },
                work_id: d.work_id,
                section_id: d.section_id,
                block_id: d.block_id,
                work_title: d.work_title.clone(),
                work_author: d.work_author.clone(),
                citation: citation(c, d.work_id, &d.section_title)?,
                excerpt: make_excerpt(&text, d.char_start.max(0) as usize, d.char_end.max(0) as usize, EXCERPT_CHARS),
            });
        }
        let catechism_from_chapter = catechism_from_chapter && !catechism.is_empty();
        Ok(StudySources { lang_fallback: lang != ui_lang, lang: lang.clone(), catechism, catechism_total, catechism_from_chapter, quotes, works_total })
    })
}

#[tauri::command]
pub async fn study_sources(state: State<'_, AppState>, canon_from: i64, canon_to: i64, ui_lang: String) -> Result<StudySources> {
    let store = state.store()?;
    blocking(move || sources_in(&store, canon_from, canon_to, &ui_lang)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn passage_spans() {
        assert!(valid_span(59_001_019, 59_001_027));
        assert!(valid_span(59_001_019, 59_003_005));
        assert!(!valid_span(59_001_027, 59_001_019));
        assert!(!valid_span(5, 9));
        assert!(!valid_span(59_001_001, 59_004_001));
    }
}

#[cfg(all(test, has_material))]
mod content_tests {
    use super::*;

    fn store() -> Option<ContentStore> {
        let dir = crate::content::locate_content_dir(None)?;
        Some(ContentStore::open(&dir).expect("open package"))
    }

    #[test]
    fn james_1_19_27_has_sources_in_german_and_english() {
        let Some(s) = store() else { return };
        for lang in ["de", "en"] {
            let src = sources_in(&s, 59_001_019, 59_001_027, lang).unwrap();
            assert_eq!(src.lang, lang);
            assert!(src.catechism.len() <= MAX_CATECHISM && src.quotes.len() <= MAX_QUOTES);
            assert!(!src.quotes.is_empty(), "{lang}: Socinian works cite James 1:19–27");
            assert!(!src.catechism.is_empty() && src.catechism_from_chapter, "{lang}: the catechism cites James 1, not 1:19–27");
            for q in &src.quotes {
                q.anchor.validate().unwrap();
                assert!(q.excerpt.text.encode_utf16().count() <= EXCERPT_CHARS);
                assert!(q.citation.len() > 3);
            }
            let works: HashSet<i64> = src.quotes.iter().map(|q| q.work_id).collect();
            assert_eq!(works.len(), src.quotes.len(), "one quote per work");
            for k in &src.catechism {
                k.anchor.validate().unwrap();
                assert!(k.question.text.trim_end().ends_with('?') || k.question.cut_end);
            }
            eprintln!(
                "{lang}: {} catechism questions of {} (from the chapter: {}), {} quotes of {} works",
                src.catechism.len(),
                src.catechism_total,
                src.catechism_from_chapter,
                src.quotes.len(),
                src.works_total
            );
        }
        assert!(sources_in(&s, 59_001_027, 59_001_019, "de").is_err());
    }
}
