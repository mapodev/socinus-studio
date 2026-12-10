//! Interpretation timeline of one verse (V040 feature 3, extends FEATURES N05 "voices table"):
//! pre-Nicene fathers → Socinian authors → the app's dispute dossier.
//!
//! - Fathers: the citation index `father_cite` of the open data package (`content::open`, built
//!   by `scripts/open-data/fathers.py` from the public-domain Ante-Nicene Fathers). Each row keeps
//!   its source, the date source and the label of the automatic wording check. Open data, still
//!   bounded: at most `MAX_FATHERS` rows per call.
//! - Socinians: one voice per author among the work passages citing the verse (the reference index
//!   of the context rail, `context::cites_range`), oldest first, each with one short excerpt.
//!   Work text leaves only as `EXCERPT_CHARS` excerpts after `guard::check_read(Excerpt, n)`; at
//!   most `MAX_VOICES` voices per call, the rest opens through the work reader.
//! - Dossier: the index entries of the dispute dossiers covering the verse (app's own texts).

use std::collections::{HashMap, HashSet};

use rusqlite::{params, Connection};
use serde::Serialize;
use tauri::State;

use crate::commands::context::{self, dossiers_for, hits_for, indexed_langs, rank_passages, resolve_lang, Cite, DossierLink};
use crate::commands::guide::Excerpt;
use crate::content::{open, ContentStore, Db, Result};
use crate::guard::{self, ReadKind};
use crate::AppState;

/// Father citations per call (the densest verse, John 1:3, has fewer than 60).
pub const MAX_FATHERS: usize = 60;
/// Socinian voices (distinct authors) per call.
pub const MAX_VOICES: usize = 8;

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FatherCite {
    pub author: String,
    pub author_dates: String,
    /// Approximate year of writing (sort key; `author_dates` is what the source states).
    pub year: i64,
    pub work: String,
    pub locus: String,
    pub quote: String,
    /// The 19th-century editors' footnote that names the verse.
    pub footnote: String,
    /// Automatic wording check against the KJV: `quote`, `partial` or `allusion`.
    pub matched: String,
    pub work_note: String,
    pub volume: i64,
    pub source: String,
    pub date_source: String,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SocinianVoice {
    /// Author as the work records it, else the work title (catechism, anonymous works).
    pub author: String,
    /// `work.year_orig` (often empty; the UI dates voices by the persons data via `slug`).
    pub year: Option<i64>,
    pub work_id: i64,
    /// Language-independent work slug.
    pub slug: String,
    pub work_title: String,
    pub work_lang: String,
    pub section_title: String,
    pub block_id: i64,
    pub in_footnote: bool,
    pub excerpt: Excerpt,
    /// Passages of this author citing the verse.
    pub passages: u32,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct VerseTimeline {
    pub canon_id: i64,
    /// The open data package with the citation index is installed.
    pub fathers_available: bool,
    pub fathers: Vec<FatherCite>,
    pub fathers_total: u32,
    /// Language of the work editions; `lang_fallback` when the UI language has none.
    pub lang: String,
    pub lang_fallback: bool,
    pub voices: Vec<SocinianVoice>,
    /// Distinct authors citing the verse.
    pub voices_total: u32,
    pub dossiers: Vec<DossierLink>,
}

/// Father citations of a verse in a connection with the package attached, oldest first.
pub fn fathers_on(c: &Connection, canon_id: i64) -> Result<(Vec<FatherCite>, u32)> {
    let total: i64 = c.query_row(&format!("SELECT count(*) FROM {}.father_cite WHERE canon_id = ?1", open::SCHEMA), [canon_id], |r| r.get(0))?;
    let mut stmt = c.prepare_cached(&format!(
        "SELECT author, author_dates, year, work, locus, quote, footnote, match, work_note, volume, source, date_source
           FROM {}.father_cite WHERE canon_id = ?1
          ORDER BY year, author, work, CASE match WHEN 'quote' THEN 0 WHEN 'partial' THEN 1 ELSE 2 END, id LIMIT ?2",
        open::SCHEMA
    ))?;
    let rows = stmt.query_map(params![canon_id, MAX_FATHERS as i64], |r| {
        Ok(FatherCite {
            author: r.get(0)?,
            author_dates: r.get(1)?,
            year: r.get(2)?,
            work: r.get(3)?,
            locus: r.get(4)?,
            quote: r.get(5)?,
            footnote: r.get(6)?,
            matched: r.get(7)?,
            work_note: r.get(8)?,
            volume: r.get(9)?,
            source: r.get(10)?,
            date_source: r.get(11)?,
        })
    })?;
    Ok((rows.collect::<std::result::Result<Vec<_>, _>>()?, total as u32))
}

/// Picks one passage per author in rail order (works' own text first, exact citations first) and
/// orders the voices by the year of the work, undated last.
pub(crate) fn pick_voices(ranked: Vec<Cite>, works: &HashMap<i64, (String, Option<i64>)>) -> (Vec<(Cite, u32)>, u32) {
    let mut per_author: HashMap<String, u32> = HashMap::new();
    for c in &ranked {
        if let Some((a, _)) = works.get(&c.work_id) {
            *per_author.entry(a.clone()).or_default() += 1;
        }
    }
    let mut seen = HashSet::new();
    let mut picked: Vec<(Cite, u32)> = Vec::new();
    for c in ranked {
        let Some((author, _)) = works.get(&c.work_id) else { continue };
        if seen.insert(author.clone()) {
            picked.push((c, per_author[author]));
        }
    }
    let total = picked.len() as u32;
    let year = |c: &Cite| works.get(&c.work_id).and_then(|w| w.1).unwrap_or(i64::MAX);
    picked.sort_by_key(|(c, _)| (c.editorial, year(c)));
    picked.truncate(MAX_VOICES);
    (picked, total)
}

fn voices_on(c: &Connection, canon_id: i64, lang: &str) -> Result<(Vec<SocinianVoice>, u32)> {
    let ranked = rank_passages(context::cites_range(c, canon_id, canon_id, lang)?);
    let mut works: HashMap<i64, (String, Option<i64>)> = HashMap::new();
    let mut stmt = c.prepare_cached("SELECT author, title, year_orig FROM work WHERE id = ?1")?;
    for id in ranked.iter().map(|c| c.work_id).collect::<HashSet<_>>() {
        let (author, title, year): (Option<String>, String, Option<i64>) = stmt.query_row([id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        let author = author.filter(|a| !a.trim().is_empty()).unwrap_or(title);
        works.insert(id, (author, year));
    }
    let (picked, total) = pick_voices(ranked, &works);
    if picked.is_empty() {
        return Ok((Vec::new(), total));
    }
    guard::check_read(ReadKind::Excerpt, picked.len() as u32)?;
    let cites: Vec<Cite> = picked.iter().map(|(c, _)| c.clone()).collect();
    let hits = hits_for(c, &cites)?;
    let voices = hits
        .into_iter()
        .zip(picked)
        .map(|(h, (cite, passages))| {
            let (author, year) = works.get(&cite.work_id).cloned().unwrap_or_default();
            SocinianVoice {
                author,
                year,
                work_id: h.work_id,
                slug: cite.slug.clone(),
                work_title: h.work_title,
                work_lang: h.work_lang,
                section_title: h.section_title,
                block_id: h.block_id,
                in_footnote: h.in_footnote,
                excerpt: h.excerpt,
                passages,
            }
        })
        .collect();
    Ok((voices, total))
}

pub fn timeline_in(store: &ContentStore, canon_id: i64, ui_lang: &str) -> Result<VerseTimeline> {
    let (fathers_available, fathers, fathers_total) = if store.open_data() {
        store.with(Db::Bible, |c| {
            if !open::has_fathers(c)? {
                return Ok((false, Vec::new(), 0));
            }
            let (f, n) = fathers_on(c, canon_id)?;
            Ok((true, f, n))
        })?
    } else {
        (false, Vec::new(), 0)
    };
    let lang = resolve_lang(indexed_langs(store)?, ui_lang);
    let (voices, voices_total) = store.with(Db::Library, |c| voices_on(c, canon_id, &lang))?;
    Ok(VerseTimeline {
        canon_id,
        fathers_available,
        fathers,
        fathers_total,
        lang_fallback: lang != ui_lang,
        lang,
        voices,
        voices_total,
        dossiers: dossiers_for(canon_id, ui_lang),
    })
}

/// Off the main thread: the timeline follows every verse change.
#[tauri::command]
pub async fn verse_timeline(state: State<'_, AppState>, canon_id: i64, ui_lang: String) -> Result<VerseTimeline> {
    let store = state.store()?;
    tauri::async_runtime::spawn_blocking(move || timeline_in(&store, canon_id, &ui_lang))
        .await
        .map_err(|e| crate::content::ContentError::Other(e.to_string()))?
}

#[cfg(test)]
mod unit {
    use super::*;

    fn cite(ref_id: i64, work_id: i64, editorial: bool) -> Cite {
        Cite {
            ref_id,
            exact: true,
            work_id,
            slug: String::new(),
            width: 0,
            host_kind: "block".into(),
            host_id: ref_id,
            char_start: 0,
            block_id: ref_id,
            block_ordinal: 0,
            section_id: 1,
            section_ordinal: 0,
            section_title: String::new(),
            editorial,
        }
    }

    #[test]
    fn one_voice_per_author_oldest_first_undated_last() {
        let works: HashMap<i64, (String, Option<i64>)> = [
            (1, ("Crell".to_string(), Some(1631))),
            (2, ("Crell".to_string(), Some(1650))),
            (3, ("Sozzini".to_string(), Some(1594))),
            (4, ("Rakower Katechismus".to_string(), None)),
            (5, ("Schlichting".to_string(), Some(1637))),
        ]
        .into_iter()
        .collect();
        let ranked = vec![cite(10, 2, false), cite(11, 1, false), cite(12, 4, false), cite(13, 3, false), cite(14, 5, true), cite(15, 3, false)];
        let (picked, total) = pick_voices(ranked, &works);
        assert_eq!(total, 4);
        let order: Vec<(i64, u32)> = picked.iter().map(|(c, n)| (c.ref_id, *n)).collect();
        // Sozzini 1594 (2 passages), Crell (first ranked passage, 2 passages), undated catechism, editorial last.
        assert_eq!(order, [(13, 2), (10, 2), (12, 1), (14, 1)]);
    }

    #[test]
    fn voices_are_capped() {
        let works: HashMap<i64, (String, Option<i64>)> = (0..20).map(|i| (i, (format!("A{i}"), Some(1600 + i)))).collect();
        let (picked, total) = pick_voices((0..20).map(|i| cite(i, i, false)).collect(), &works);
        assert_eq!(total, 20);
        assert_eq!(picked.len(), MAX_VOICES);
    }

    fn fathers_db() -> Connection {
        let dir = std::env::temp_dir().join(format!("studio-fathers-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("fathers")).unwrap();
        let row = |canon: i64, osis: &str, author: &str, year: i64, m: &str| {
            format!(
                r#"{{"osis": "{osis}", "canon": {canon}, "author": "{author}", "author_dates": "c. 155 – c. 220", "year": {year}, "work": "Against Praxeas", "locus": "ch. XIII", "quote": "“The Word was God,”", "footnote": "John i. 1.", "match": "{m}", "score": 0.9, "work_note": "", "volume": 3, "source": "https://example.org/anf03", "date_source": "https://en.wikipedia.org/wiki/Tertullian?oldid=1"}}"#
            )
        };
        let mut lines: Vec<String> = vec![row(43001001, "John.1.1", "Tertullian", 205, "quote"), row(43001001, "John.1.1", "Irenaeus of Lyon", 180, "partial")];
        lines.extend((0..70).map(|i| row(43001003, "John.1.3", &format!("A{i:02}"), 200 + i, "allusion")));
        std::fs::write(dir.join(open::FATHERS_FILE), lines.join("\n")).unwrap();
        let path = dir.join(open::FILE);
        {
            let o = Connection::open(&path).unwrap();
            assert_eq!(open::import_fathers(&o, &dir).unwrap(), 72);
            open::finish(&o, "b", &[(open::FATHERS_DATASET.to_string(), 72)]).unwrap();
        }
        let c = Connection::open_in_memory().unwrap();
        c.execute(&format!("ATTACH DATABASE ?1 AS {} KEY ''", open::SCHEMA), [path.to_string_lossy()]).unwrap();
        c
    }

    #[test]
    fn fathers_oldest_first_bounded_and_licensed() {
        let c = fathers_db();
        assert!(open::has_fathers(&c).unwrap());
        let (f, total) = fathers_on(&c, 43001001).unwrap();
        assert_eq!(total, 2);
        assert_eq!(f.iter().map(|x| x.author.as_str()).collect::<Vec<_>>(), ["Irenaeus of Lyon", "Tertullian"]);
        assert_eq!(f[1].matched, "quote");
        assert!(!f[0].date_source.is_empty() && !f[0].source.is_empty());
        let (many, total) = fathers_on(&c, 43001003).unwrap();
        assert_eq!((many.len(), total), (MAX_FATHERS, 70));
        assert!(fathers_on(&c, 43003016).unwrap().0.is_empty());
        let licences = open::datasets(&c).unwrap();
        let l = licences.iter().find(|d| d.dataset == open::FATHERS_DATASET).expect("licence row");
        assert!(l.license.starts_with("CC BY-SA 4.0"));
    }

    #[test]
    fn import_rejects_post_nicene_and_mismatched_rows() {
        let dir = std::env::temp_dir().join(format!("studio-fathers-bad-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("fathers")).unwrap();
        let base = r#""author": "X", "author_dates": "", "work": "W", "locus": "", "quote": "q", "footnote": "", "score": 0, "work_note": "", "volume": 1, "source": "s", "date_source": "d""#;
        for (bad, why) in [
            (format!(r#"{{"osis": "John.1.1", "canon": 43001001, "year": 380, "match": "quote", {base}}}"#), "not pre-Nicene"),
            (format!(r#"{{"osis": "John.1.1", "canon": 43001002, "year": 200, "match": "quote", {base}}}"#), "canon does not match"),
            (format!(r#"{{"osis": "John.1.1", "canon": 43001001, "year": 200, "match": "maybe", {base}}}"#), "unknown match"),
        ] {
            std::fs::write(dir.join(open::FATHERS_FILE), bad).unwrap();
            let o = Connection::open_in_memory().unwrap();
            let err = open::import_fathers(&o, &dir).unwrap_err();
            assert!(err.contains(why), "{err}");
        }
        std::fs::remove_file(dir.join(open::FATHERS_FILE)).unwrap();
        assert_eq!(open::import_fathers(&Connection::open_in_memory().unwrap(), &dir).unwrap(), 0, "no file, nothing imported");
    }
}

#[cfg(all(test, has_material))]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn john_1_1_has_socinian_voices_and_a_dossier() {
        let dir = std::env::var("SOZZINI_CONTENT_DIR").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../content"));
        if !dir.join("library.szdb").exists() {
            return;
        }
        let store = ContentStore::open(&dir).expect("open package");
        let t = timeline_in(&store, 43001001, "en").unwrap();
        assert!(t.voices_total >= 2, "{}", t.voices_total);
        assert!(t.voices.len() <= MAX_VOICES);
        let authors: HashSet<&str> = t.voices.iter().map(|v| v.author.as_str()).collect();
        assert_eq!(authors.len(), t.voices.len(), "one voice per author");
        for v in &t.voices {
            assert!(v.excerpt.text.encode_utf16().count() <= context::EXCERPT_CHARS);
        }
        assert_eq!(t.dossiers.len(), 1);
        assert!(t.fathers.len() <= MAX_FATHERS);
        // With the open data package (built with the fathers' index) John 1:1 is cited before Nicaea.
        if t.fathers_available {
            assert!(t.fathers_total > 0);
            assert!(t.fathers.windows(2).all(|w| w[0].year <= w[1].year), "oldest first");
        }
    }
}
