//! Grammar search hits of one chapter for the reader's grammar filters (FEATURES B10 "grammar
//! search hits as a visual filter"): the reader highlights every word a structured grammar query
//! matches in the chapter on screen, in the original text and, through the word alignment, in the
//! translation.
//!
//! Bounded by design: the query is the structured grammar query of the search (no SQL, validated
//! by [`super::engine::compile`]), its own search ranges are replaced by the one chapter asked for,
//! and the answer is that chapter only: the matching verses with the `src_word.id` of every
//! matched word (at most [`MAX_WORDS`] ids). The words are STEPBible data (CC BY 4.0), not
//! protected content.

use serde::Serialize;

use super::engine::{self, Compiled, GrammarQuery, QueryError, VerseMatch};
use super::index::Index;
use crate::content::{ContentStore, Db, Result};

/// Highest chapter number of any book (Psalms).
pub const MAX_CHAPTER: i64 = 150;
/// Most word ids per answer (Psalm 119 in Hebrew has about 2,500 words).
pub const MAX_WORDS: usize = 4_000;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HitVerse {
    pub canon_id: i64,
    /// `src_word.id` of the matched words, in text order.
    pub word_ids: Vec<i64>,
    /// Distinct first-slot words that start a full match (the search's "matches").
    pub matches: u32,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChapterHits {
    pub book: i64,
    pub chapter: i64,
    /// Matches in the chapter (sum of the verses' `matches`).
    pub matches: i64,
    pub verses: Vec<HitVerse>,
    /// The id cap cut the list (verses after the cut carry no ids).
    pub truncated: bool,
}

/// Testament of a book (1–39 OT, 40–66 NT); the chapter must be 1..=[`MAX_CHAPTER`].
pub fn check_place(testament: &str, book: i64, chapter: i64) -> std::result::Result<(), QueryError> {
    if !(1..=66).contains(&book) || !(1..=MAX_CHAPTER).contains(&chapter) {
        return Err(QueryError("badChapter"));
    }
    let of_book = if book <= 39 { "OT" } else { "NT" };
    if testament != of_book {
        return Err(QueryError("wrongTestament"));
    }
    Ok(())
}

/// First and last possible canon id of a chapter.
pub fn chapter_span(book: i64, chapter: i64) -> (i64, i64) {
    let base = book * 1_000_000 + chapter * 1_000;
    (base, base + 999)
}

/// Checks the place and compiles the query for that chapter alone (its own ranges are dropped).
pub fn compile_for(ix: &Index, q: &GrammarQuery, book: i64, chapter: i64) -> std::result::Result<Compiled, QueryError> {
    check_place(&q.testament, book, chapter)?;
    let (from, to) = chapter_span(book, chapter);
    let mut q = q.clone();
    q.ranges = vec![[from, to]];
    engine::compile(ix, &q)
}

/// The matching verses of the chapter (`compile_for` first).
pub fn chapter_matches(ix: &Index, compiled: &Compiled, book: i64) -> Vec<VerseMatch> {
    engine::run(ix, compiled, u32::try_from(book).ok())
}

/// Turns matched word positions into `src_word.id`s. `ids_of(canon)` lists the ids of a verse in
/// the index's order (canon id, ordinal, id); a verse whose id count differs from the index keeps
/// its count but gets no ids (never a wrong word).
pub fn hits_of(ix: &Index, book: i64, chapter: i64, matches: &[VerseMatch], ids_of: impl Fn(u32) -> Vec<i64>) -> ChapterHits {
    let mut verses = Vec::with_capacity(matches.len());
    let mut total = 0i64;
    let mut room = MAX_WORDS;
    let mut truncated = false;
    for m in matches {
        let (canon, start, end) = ix.verses[m.verse];
        total += i64::from(m.starts);
        let ids = ids_of(canon);
        let mut word_ids: Vec<i64> = if ids.len() == (end - start) as usize { m.marks.iter().filter_map(|p| ids.get(*p as usize).copied()).collect() } else { Vec::new() };
        if word_ids.len() > room {
            word_ids.truncate(room);
            truncated = true;
        }
        room -= word_ids.len();
        verses.push(HitVerse { canon_id: i64::from(canon), word_ids, matches: m.starts });
    }
    ChapterHits { book, chapter, matches: total, verses, truncated }
}

/// The hits of `q` in one chapter, with the `src_word.id`s of the matched words.
pub fn chapter_hits(store: &ContentStore, q: &GrammarQuery, book: i64, chapter: i64) -> Result<ChapterHits> {
    let testament = if q.testament == "OT" { "OT" } else { "NT" };
    check_place(&q.testament, book, chapter).map_err(super::query_err)?;
    let ix = super::index::get(store, testament)?;
    let compiled = compile_for(&ix, q, book, chapter).map_err(super::query_err)?;
    let matches = chapter_matches(&ix, &compiled, book);
    if matches.is_empty() {
        return Ok(ChapterHits { book, chapter, matches: 0, verses: Vec::new(), truncated: false });
    }
    let (from, to) = chapter_span(book, chapter);
    let rows: Vec<(i64, i64)> = store.with(Db::Bible, |c| {
        let mut stmt = c.prepare_cached(
            "SELECT canon_id, id FROM src_word WHERE testament = ?1 AND canon_id BETWEEN ?2 AND ?3 ORDER BY canon_id, ordinal, id LIMIT ?4",
        )?;
        // A chapter has far fewer words; the limit only bounds a damaged package.
        let rows = stmt.query_map(rusqlite::params![testament, from, to, 20_000i64], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
    })?;
    Ok(hits_of(&ix, book, chapter, &matches, |canon| rows.iter().filter(|(c, _)| *c == i64::from(canon)).map(|(_, id)| *id).collect()))
}

#[cfg(test)]
mod tests {
    use super::super::engine::{Basis, Link, LinkKind, Slot};
    use super::super::index::testing::index;
    use super::*;
    use std::collections::BTreeMap;

    fn slot(strongs: &[u32], morph: &[(&str, &str)]) -> Slot {
        let mut m: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for (k, v) in morph {
            m.entry(k.to_string()).or_default().push(v.to_string());
        }
        Slot { strongs: strongs.to_vec(), lemma: None, morph: m }
    }

    fn q(testament: &str, slots: Vec<Slot>) -> GrammarQuery {
        GrammarQuery { testament: testament.into(), basis: Basis::Na, slots, links: vec![], ranges: vec![] }
    }

    fn nt() -> Index {
        index(
            "NT",
            &[
                // Mt 2:10–11 (shortened): aorist participles in two verses of one chapter.
                (40002010, "ἰδόντες/3708/V-2AAP-NPM δὲ/1161/CONJ ἐχάρησαν/5463/V-2AOI-3P"),
                (40002011, "καὶ/2532/CONJ ἐλθόντες/2064/V-2AAP-NPM εἶδον/3708/V-2AAI-3P καὶ/2532/CONJ πεσόντες/4098/V-2AAP-NPM"),
                // Mt 3:1: another chapter of the same book.
                (40003001, "παραγίνεται/3854/V-PMI-3S Ἰωάννης/2491/N-NSM κηρύσσων/2784/V-PAP-NSM"),
                // Mk 2:1: another book, same chapter number.
                (41002001, "εἰσελθὼν/1525/V-2AAP-NSM πάλιν/3825/ADV"),
            ],
            &[(3708, "ὁράω")],
        )
    }

    fn aorist_ptc() -> Slot {
        slot(&[], &[("tense", "aorist"), ("mood", "participle")])
    }

    #[test]
    fn validates_the_place() {
        assert!(check_place("NT", 40, 2).is_ok());
        assert!(check_place("OT", 1, 1).is_ok());
        assert!(check_place("OT", 19, 150).is_ok());
        assert_eq!(check_place("NT", 0, 1), Err(QueryError("badChapter")));
        assert_eq!(check_place("NT", 67, 1), Err(QueryError("badChapter")));
        assert_eq!(check_place("NT", 40, 0), Err(QueryError("badChapter")));
        assert_eq!(check_place("OT", 19, 151), Err(QueryError("badChapter")));
        assert_eq!(check_place("NT", i64::MAX, i64::MIN), Err(QueryError("badChapter")));
        // The query's testament must be the book's.
        assert_eq!(check_place("NT", 1, 1), Err(QueryError("wrongTestament")));
        assert_eq!(check_place("OT", 40, 1), Err(QueryError("wrongTestament")));
        assert_eq!(check_place("", 40, 1), Err(QueryError("wrongTestament")));
    }

    #[test]
    fn query_errors_pass_through() {
        let ix = nt();
        assert_eq!(compile_for(&ix, &q("NT", vec![]), 40, 2).err(), Some(QueryError("noSlots")));
        assert_eq!(compile_for(&ix, &q("NT", vec![Slot::default()]), 40, 2).err(), Some(QueryError("emptySlot")));
        assert_eq!(compile_for(&ix, &q("NT", vec![slot(&[], &[("colour", "red")])]), 40, 2).err(), Some(QueryError("unknownDimension")));
        assert_eq!(compile_for(&ix, &q("NT", vec![aorist_ptc(); 7]), 40, 2).err(), Some(QueryError("tooManySlots")));
        assert_eq!(compile_for(&ix, &q("NT", vec![aorist_ptc()]), 40, 151).err(), Some(QueryError("badChapter")));
    }

    #[test]
    fn hits_stay_in_the_chapter() {
        let ix = nt();
        let mut gq = q("NT", vec![aorist_ptc()]);
        // A saved search's own range (Mark) is replaced by the chapter.
        gq.ranges = vec![[41_000_000, 41_999_999]];
        let c = compile_for(&ix, &gq, 40, 2).unwrap();
        let m = chapter_matches(&ix, &c, 40);
        assert_eq!(m.iter().map(|v| ix.verses[v.verse].0).collect::<Vec<_>>(), vec![40002010, 40002011]);
        assert_eq!(m[1].marks, vec![1, 4]);
        // Ids: position p of a verse ↔ its p-th id.
        let ids = |canon: u32| -> Vec<i64> {
            let n = if canon == 40002010 { 3 } else { 5 };
            (0..n).map(|i| i64::from(canon % 1000) * 100 + i).collect()
        };
        let hits = hits_of(&ix, 40, 2, &m, ids);
        assert_eq!(hits.matches, 3);
        assert_eq!(hits.verses[0], HitVerse { canon_id: 40002010, word_ids: vec![1000], matches: 1 });
        assert_eq!(hits.verses[1], HitVerse { canon_id: 40002011, word_ids: vec![1101, 1104], matches: 2 });
        assert!(!hits.truncated);
        // Chapter 3 and Mark 2 have their own hits.
        let c = compile_for(&ix, &q("NT", vec![slot(&[], &[("mood", "participle")])]), 40, 3).unwrap();
        assert_eq!(chapter_matches(&ix, &c, 40).len(), 1);
        let c = compile_for(&ix, &gq, 41, 2).unwrap();
        assert_eq!(chapter_matches(&ix, &c, 41).iter().map(|v| ix.verses[v.verse].0).collect::<Vec<_>>(), vec![41002001]);
    }

    #[test]
    fn links_work_inside_the_chapter() {
        let ix = nt();
        // An aorist participle directly followed by a finite aorist verb.
        let mut gq = q("NT", vec![aorist_ptc(), slot(&[], &[("tense", "aorist"), ("mood", "indicative")])]);
        gq.links = vec![Link { kind: LinkKind::Followed, distance: 1, agree: false }];
        let c = compile_for(&ix, &gq, 40, 2).unwrap();
        let m = chapter_matches(&ix, &c, 40);
        assert_eq!(m.len(), 2);
        assert_eq!(m[0].marks, vec![0, 2]);
        assert_eq!(m[1].marks, vec![1, 2]);
    }

    #[test]
    fn a_verse_with_other_ids_gets_none_and_ids_are_capped() {
        let ix = nt();
        let c = compile_for(&ix, &q("NT", vec![aorist_ptc()]), 40, 2).unwrap();
        let m = chapter_matches(&ix, &c, 40);
        // Verse 10 has three words in the index; two ids cannot be paired safely.
        let hits = hits_of(&ix, 40, 2, &m, |canon| if canon == 40002010 { vec![1, 2] } else { vec![1, 2, 3, 4, 5] });
        assert!(hits.verses[0].word_ids.is_empty());
        assert_eq!(hits.verses[0].matches, 1);
        assert_eq!(hits.verses[1].word_ids, vec![2, 5]);
        // The cap: many verses of many marked words.
        let many: Vec<VerseMatch> = (0..(MAX_WORDS / 2 + 10)).map(|_| VerseMatch { verse: 1, marks: vec![1, 4], starts: 2 }).collect();
        let hits = hits_of(&ix, 40, 2, &many, |_| vec![1, 2, 3, 4, 5]);
        assert!(hits.truncated);
        assert_eq!(hits.verses.iter().map(|v| v.word_ids.len()).sum::<usize>(), MAX_WORDS);
        assert_eq!(hits.matches, many.len() as i64 * 2);
    }

    #[test]
    fn hebrew_chapter() {
        let ix = Index::build(
            "OT",
            vec![
                (1001001u32, "בְּ/רֵאשִׁ֖ית", Some(7225i64), Some("HR/Ncfsa"), None),
                (1001001, "בָּרָ֣א", Some(1254), Some("HVqp3ms"), None),
                (1001003, "וַ/יֹּ֥אמֶר", Some(559), Some("HC/Vqw3ms"), None),
                (1002004, "וַ/יֹּ֥אמֶר", Some(559), Some("HC/Vqw3ms"), None),
            ],
            Vec::new(),
        );
        let c = compile_for(&ix, &q("OT", vec![slot(&[], &[("form", "wayyiqtol")])]), 1, 1).unwrap();
        let m = chapter_matches(&ix, &c, 1);
        assert_eq!(m.iter().map(|v| ix.verses[v.verse].0).collect::<Vec<_>>(), vec![1001003]);
        assert_eq!(compile_for(&ix, &q("OT", vec![slot(&[], &[("form", "wayyiqtol")])]), 40, 1).err(), Some(QueryError("wrongTestament")));
    }

    /// Against the real content package (`SOZZINI_CONTENT_DIR` or `content/`); skipped without it.
    mod real {
        use super::*;
        use crate::commands::grammar::index::feats_of;
        use crate::content::locate_content_dir;

        fn store() -> Option<ContentStore> {
            let dir = locate_content_dir(None)?;
            Some(ContentStore::open(&dir).expect("open content package"))
        }

        fn morph_of(s: &ContentStore, ids: &[i64]) -> Vec<(i64, String)> {
            s.with(Db::Bible, |c| {
                let mut out = Vec::new();
                for id in ids {
                    let (canon, morph): (i64, String) = c.query_row("SELECT canon_id, coalesce(morph, '') FROM src_word WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?)))?;
                    out.push((canon, morph));
                }
                Ok(out)
            })
            .unwrap()
        }

        #[test]
        fn aorist_participles_in_john_1() {
            let Some(s) = store() else { return };
            let gq = q("NT", vec![aorist_ptc()]);
            let hits = chapter_hits(&s, &gq, 43, 1).unwrap();
            assert!(hits.matches >= 5 && !hits.truncated, "{} matches", hits.matches);
            let ids: Vec<i64> = hits.verses.iter().flat_map(|v| v.word_ids.clone()).collect();
            assert_eq!(ids.len() as i64, hits.matches, "one word per match for a one-word query");
            for (canon, morph) in morph_of(&s, &ids) {
                assert_eq!(canon / 1000, 43_001, "{canon}");
                let f = feats_of(&morph, "NT");
                assert_eq!((f[3], f[5]), (Some("aorist"), Some("participle")), "{morph}");
            }
            // The same verses as the search over John 1.
            let mut search_q = gq.clone();
            search_q.ranges = vec![[43_001_000, 43_001_999]];
            let page = crate::commands::grammar::search(&s, &search_q, None, 0, 100).unwrap();
            assert_eq!(page.total as usize, hits.verses.len());
            assert_eq!(page.matches, hits.matches);
        }

        #[test]
        fn wayyiqtol_in_genesis_1_and_bounds() {
            let Some(s) = store() else { return };
            let hits = chapter_hits(&s, &q("OT", vec![slot(&[], &[("form", "wayyiqtol")])]), 1, 1).unwrap();
            assert!(hits.verses.iter().any(|v| v.canon_id == 1_001_003 && !v.word_ids.is_empty()), "{hits:?}");
            assert!(hits.verses.iter().all(|v| v.canon_id / 1000 == 1_001));
            // Psalm 119, every word with a morphology code that is a noun: still bounded.
            let ps = chapter_hits(&s, &q("OT", vec![slot(&[], &[("pos", "noun")])]), 19, 119).unwrap();
            assert!(ps.verses.len() > 150 && ps.verses.iter().map(|v| v.word_ids.len()).sum::<usize>() <= MAX_WORDS);
            // Refusals: wrong testament, chapter out of range, bad query.
            assert!(chapter_hits(&s, &q("OT", vec![aorist_ptc()]), 43, 1).is_err());
            assert!(chapter_hits(&s, &q("NT", vec![aorist_ptc()]), 43, 151).is_err());
            assert!(chapter_hits(&s, &q("NT", vec![]), 43, 1).is_err());
            // A chapter beyond the book's end has no hits.
            assert_eq!(chapter_hits(&s, &q("NT", vec![aorist_ptc()]), 43, 99).unwrap().verses, vec![]);
        }
    }
}
