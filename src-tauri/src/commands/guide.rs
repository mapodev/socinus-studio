//! Stellenführer (PLAN §5.4): zu einer Stelle (Vers, Bereich oder Kapitel) der Text in den
//! Hauptausgaben, „Was sagen die Sozinianer?“ (Werkstellen aus dem Stellen-Index `ref_verse`/
//! `ref_chapter`), Querverweise mit Vorschau und seltene Grundtextwörter.
//!
//! Inhaltsschutz: Werkstellen kommen nur als kurzer Auszug (≤ `EXCERPT_MAX` UTF-16-Zeichen um die
//! Stellenangabe), höchstens `MAX_HITS` je Aufruf, nach Prüfung der Lesebremse (`ReadKind::Excerpt`).
//! Bibeltexte hier sind nur die freien Ausgaben.

use std::collections::{HashMap, HashSet};

use rusqlite::{params, Connection};
use serde::Serialize;
use tauri::State;

use crate::commands::bible::{is_protected, locate_version, version_id};
use crate::commands::library::REF_MIN_CONFIDENCE;
use crate::content::{ContentError, ContentStore, Db, Result};
use crate::guard::{self, ReadKind};
use crate::AppState;

/// Länge eines Auszugs um die Stellenangabe (UTF-16-Einheiten).
pub const EXCERPT_MAX: usize = 240;
/// Höchstzahl der Werkstellen je Aufruf.
pub const MAX_HITS: usize = 60;
/// Höchstzahl der Verse je Ausgabe und Aufruf (längstes Kapitel: Ps 119 mit 176 Versen).
pub const MAX_VERSES: usize = 200;
/// Höchstzahl der Querverweise je Aufruf.
pub const MAX_XREFS: usize = 80;
/// Höchstzahl der Schlüsselwörter.
pub const MAX_KEYWORDS: usize = 14;
/// Ein Grundtextwort gilt als selten bis zu so vielen Vorkommen in der ganzen Bibel.
pub const RARE_LIMIT: i64 = 400;

// ---------------------------------------------------------------------------------------------
// Auszug

/// Auszug aus einem Text um einen hervorgehobenen Bereich; alle Angaben in UTF-16 wie in JavaScript.
#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Excerpt {
    pub text: String,
    /// Hervorhebung im Auszug, [start, end).
    pub highlight_start: u32,
    pub highlight_end: u32,
    /// Vorn bzw. hinten gekürzt (Oberfläche setzt „…“).
    pub cut_start: bool,
    pub cut_end: bool,
}

fn is_space(u: u16) -> bool {
    char::from_u32(u as u32).is_some_and(char::is_whitespace)
}

fn is_low_surrogate(u: u16) -> bool {
    (0xDC00..=0xDFFF).contains(&u)
}

fn is_high_surrogate(u: u16) -> bool {
    (0xD800..=0xDBFF).contains(&u)
}

/// Schneidet aus `text` höchstens `max` UTF-16-Einheiten um [start, end); zieht die Ränder auf
/// Wortgrenzen, ohne in die Hervorhebung zu schneiden, und teilt keine Ersatzzeichenpaare.
pub fn make_excerpt(text: &str, start: usize, end: usize, max: usize) -> Excerpt {
    let u: Vec<u16> = text.encode_utf16().collect();
    let len = u.len();
    let hs = start.min(len);
    let he = end.clamp(hs, len);
    let (mut s, mut e) = if len <= max {
        (0, len)
    } else if he - hs >= max {
        (hs, hs + max)
    } else {
        let lead = (max - (he - hs)) / 3;
        let s0 = hs.saturating_sub(lead);
        let e0 = (s0 + max).min(len);
        (e0.saturating_sub(max), e0)
    };
    if s > 0 && !is_space(u[s - 1]) {
        if let Some(p) = (s..hs).find(|&i| is_space(u[i])) {
            s = p + 1;
        }
    }
    if e < len && !is_space(u[e]) {
        if let Some(p) = (he..e).rev().find(|&i| is_space(u[i])) {
            e = p;
        }
    }
    while s < e && is_space(u[s]) && s < hs {
        s += 1;
    }
    while e > s && is_space(u[e - 1]) && e > he {
        e -= 1;
    }
    if s < len && is_low_surrogate(u[s]) {
        s += 1;
    }
    if e > s && is_high_surrogate(u[e - 1]) {
        e -= 1;
    }
    let hl_start = hs.clamp(s, e) - s;
    let hl_end = he.clamp(s, e) - s;
    Excerpt {
        text: String::from_utf16_lossy(&u[s..e]),
        highlight_start: hl_start as u32,
        highlight_end: hl_end as u32,
        cut_start: s > 0,
        cut_end: e < len,
    }
}

// ---------------------------------------------------------------------------------------------
// Was sagen die Sozinianer?

/// Relevanz einer Werkstelle zur gesuchten Stelle.
#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
pub enum HitTier {
    /// Die Werkstelle nennt genau einen Vers der gesuchten Stelle.
    Verse,
    /// Die Werkstelle nennt einen kurzen Bereich, der die Stelle berührt.
    Range,
    /// Kapitelangabe oder langer Bereich.
    Chapter,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GuideHit {
    pub ref_id: i64,
    pub tier: HitTier,
    pub work_id: i64,
    pub work_title: String,
    pub work_author: Option<String>,
    pub work_lang: String,
    pub section_id: i64,
    pub section_title: String,
    pub block_id: i64,
    pub in_footnote: bool,
    pub raw: String,
    pub canon_from: i64,
    pub canon_to: i64,
    pub excerpt: Excerpt,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GuideRefs {
    /// Alle Werkstellen zur Stelle (für „weitere“).
    pub total: u32,
    pub hits: Vec<GuideHit>,
}

/// [Buch, erstes Kapitel, letztes Kapitel] eines Kanon-Bereichs (Kapitel 0 = Überschrift zählt mit).
fn chapters_of(from: i64, to: i64) -> (i64, i64, i64) {
    let book = from / 1_000_000;
    let last = if to / 1_000_000 == book { (to / 1000) % 1000 } else { 999 };
    (book, (from / 1000) % 1000, last)
}

/// Sprachen, in denen der Stellen-Index Werkstellen kennt (derzeit DE und EN).
pub fn indexed_langs_in(store: &ContentStore) -> Result<Vec<String>> {
    store.with(Db::Library, |c| {
        let mut stmt = c.prepare("SELECT DISTINCT lang FROM ref_verse WHERE source = 'work' ORDER BY lang")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
    })
}

#[tauri::command]
pub fn guide_ref_langs(state: State<'_, AppState>) -> Result<Vec<String>> {
    indexed_langs_in(&*state.store()?)
}

struct Candidate {
    ref_id: i64,
    tier: HitTier,
}

struct RefDetail {
    work_id: i64,
    work_title: String,
    work_author: Option<String>,
    work_lang: String,
    host_kind: String,
    char_start: i64,
    char_end: i64,
    raw: String,
    canon_from: i64,
    canon_to: i64,
    block_id: i64,
    block_ordinal: i64,
    section_id: i64,
    section_ordinal: i64,
    section_title: String,
    host_json: String,
}

fn ref_detail(c: &Connection, ref_id: i64) -> Result<Option<RefDetail>> {
    let mut stmt = c.prepare_cached(
        "SELECT w.id, w.title, w.author, w.lang, r.host_kind, r.char_start, r.char_end, r.raw, r.canon_from, r.canon_to,
                b.id, b.ordinal, s.id, s.ordinal, s.title,
                CASE r.host_kind WHEN 'footnote' THEN f.json ELSE b.json END
           FROM ref r
           JOIN work w ON w.id = r.work_id
           LEFT JOIN footnote f ON r.host_kind = 'footnote' AND f.id = r.host_id
           JOIN block b ON b.id = CASE r.host_kind WHEN 'footnote' THEN f.block_id ELSE r.host_id END
           JOIN section s ON s.id = b.section_id
          WHERE r.id = ?1 AND r.confidence >= ?2",
    )?;
    let mut rows = stmt.query(params![ref_id, REF_MIN_CONFIDENCE])?;
    let Some(r) = rows.next()? else { return Ok(None) };
    Ok(Some(RefDetail {
        work_id: r.get(0)?,
        work_title: r.get(1)?,
        work_author: r.get(2)?,
        work_lang: r.get(3)?,
        host_kind: r.get(4)?,
        char_start: r.get(5)?,
        char_end: r.get(6)?,
        raw: r.get(7)?,
        canon_from: r.get(8)?,
        canon_to: r.get(9)?,
        block_id: r.get(10)?,
        block_ordinal: r.get(11)?,
        section_id: r.get(12)?,
        section_ordinal: r.get(13)?,
        section_title: r.get::<_, Option<String>>(14)?.unwrap_or_default(),
        host_json: r.get(15)?,
    }))
}

/// Werkstellen zur Stelle `canon_from..=canon_to` in `lang`, nach Relevanz (Vers > Bereich >
/// Kapitel, dann engere Angabe, dann Werk und Dokumentfolge); `offset`/`limit` blättern
/// (höchstens `MAX_HITS` je Aufruf). Jeder Treffer trägt nur einen kurzen Auszug.
pub fn work_refs_in(store: &ContentStore, canon_from: i64, canon_to: i64, lang: &str, offset: usize, limit: usize) -> Result<GuideRefs> {
    let (from, to) = (canon_from.min(canon_to), canon_from.max(canon_to));
    let limit = limit.clamp(1, MAX_HITS);
    store.with(Db::Library, |c| {
        let mut candidates: Vec<Candidate> = Vec::new();
        let mut seen: HashSet<i64> = HashSet::new();
        let mut stmt = c.prepare_cached(
            "SELECT ref_id, max(exact) FROM ref_verse
              WHERE source = 'work' AND lang = ?1 AND canon_id BETWEEN ?2 AND ?3 GROUP BY ref_id",
        )?;
        for row in stmt.query_map(params![lang, from, to], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))? {
            let (ref_id, exact) = row?;
            if seen.insert(ref_id) {
                candidates.push(Candidate { ref_id, tier: if exact == 1 { HitTier::Verse } else { HitTier::Range } });
            }
        }
        let (book, ch_from, ch_to) = chapters_of(from, to);
        let mut stmt = c.prepare_cached(
            "SELECT DISTINCT ref_id FROM ref_chapter
              WHERE source = 'work' AND lang = ?1 AND book = ?2 AND chapter BETWEEN ?3 AND ?4",
        )?;
        for row in stmt.query_map(params![lang, book, ch_from, ch_to], |r| r.get::<_, i64>(0))? {
            let ref_id = row?;
            if seen.insert(ref_id) {
                candidates.push(Candidate { ref_id, tier: HitTier::Chapter });
            }
        }

        let mut details: Vec<(HitTier, i64, RefDetail)> = Vec::with_capacity(candidates.len());
        for cand in candidates {
            if let Some(d) = ref_detail(c, cand.ref_id)? {
                details.push((cand.tier, cand.ref_id, d));
            }
        }
        details.sort_by(|a, b| {
            let key = |x: &(HitTier, i64, RefDetail)| {
                (x.0, x.2.canon_to - x.2.canon_from, x.2.work_id, x.2.section_ordinal, x.2.block_ordinal, x.2.host_kind == "footnote", x.2.char_start)
            };
            key(a).cmp(&key(b))
        });
        let total = details.len() as u32;
        let page: Vec<_> = details.into_iter().skip(offset).take(limit).collect();
        if !page.is_empty() {
            guard::check_read(ReadKind::Excerpt, page.len() as u32)?;
        }
        let hits = page
            .into_iter()
            .map(|(tier, ref_id, d)| {
                let text: String = serde_json::from_str::<serde_json::Value>(&d.host_json)
                    .ok()
                    .and_then(|v| v.get("text").and_then(|t| t.as_str()).map(str::to_string))
                    .unwrap_or_default();
                GuideHit {
                    ref_id,
                    tier,
                    work_id: d.work_id,
                    work_title: d.work_title,
                    work_author: d.work_author,
                    work_lang: d.work_lang,
                    section_id: d.section_id,
                    section_title: d.section_title,
                    block_id: d.block_id,
                    in_footnote: d.host_kind == "footnote",
                    raw: d.raw,
                    canon_from: d.canon_from,
                    canon_to: d.canon_to,
                    excerpt: make_excerpt(&text, d.char_start.max(0) as usize, d.char_end.max(0) as usize, EXCERPT_MAX),
                }
            })
            .collect();
        Ok(GuideRefs { total, hits })
    })
}

#[tauri::command]
pub fn guide_work_refs(
    state: State<'_, AppState>,
    canon_from: i64,
    canon_to: i64,
    lang: String,
    offset: Option<u32>,
    limit: Option<u32>,
) -> Result<GuideRefs> {
    work_refs_in(
        &*state.store()?,
        canon_from,
        canon_to,
        &lang,
        offset.unwrap_or(0) as usize,
        limit.map(|l| l as usize).unwrap_or(MAX_HITS),
    )
}

// ---------------------------------------------------------------------------------------------
// Bibeltext der freien Ausgaben

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PassageVerse {
    pub canon_id: i64,
    pub book: i64,
    pub chapter: i64,
    pub verse: i64,
    pub text: String,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PassageText {
    pub version: String,
    pub verses: Vec<PassageVerse>,
}

fn verses_in(c: &Connection, version: &str, from: i64, to: i64, max: usize) -> Result<Vec<PassageVerse>> {
    let vid = version_id(c, version)?;
    let mut stmt = c.prepare_cached(
        "SELECT canon_id, local_book, local_chapter, local_verse, text FROM verse
          WHERE version_id = ?1 AND canon_id BETWEEN ?2 AND ?3
          ORDER BY local_book, local_chapter, local_verse LIMIT ?4",
    )?;
    let rows = stmt.query_map(params![vid, from, to, max as i64], |r| {
        Ok(PassageVerse { canon_id: r.get(0)?, book: r.get(1)?, chapter: r.get(2)?, verse: r.get(3)?, text: r.get(4)? })
    })?;
    Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
}

/// Text einer Stelle in freien Ausgaben (geschützte wie das Rakower NT sind hier nicht zugelassen).
pub fn passage_text_in(store: &ContentStore, versions: &[String], canon_from: i64, canon_to: i64) -> Result<Vec<PassageText>> {
    if versions.len() > 6 {
        return Err(ContentError::Other("zu viele Ausgaben je Aufruf".into()));
    }
    let (from, to) = (canon_from.min(canon_to), canon_from.max(canon_to));
    let mut out = Vec::new();
    for v in versions {
        if is_protected(v) || locate_version(v) != Db::Bible {
            return Err(ContentError::Other(format!("Ausgabe {v} ist hier nicht verfügbar")));
        }
        let verses = store.with(Db::Bible, |c| verses_in(c, v, from, to, MAX_VERSES))?;
        out.push(PassageText { version: v.clone(), verses });
    }
    Ok(out)
}

#[tauri::command]
pub fn passage_text(state: State<'_, AppState>, versions: Vec<String>, canon_from: i64, canon_to: i64) -> Result<Vec<PassageText>> {
    passage_text_in(&*state.store()?, &versions, canon_from, canon_to)
}

// ---------------------------------------------------------------------------------------------
// Querverweise

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CrossRef {
    /// Vers der gesuchten Stelle, an dem der Verweis hängt.
    pub source_canon: i64,
    pub anchor_word: String,
    pub target_from: i64,
    pub target_to: i64,
    /// Anfang des Zieltexts in der gewählten Ausgabe (frei).
    pub preview: String,
}

const PREVIEW_MAX: usize = 200;

/// Querverweise (TSK) der Stelle, je Ziel einmal, mit Textvorschau.
pub fn cross_refs_in(store: &ContentStore, canon_from: i64, canon_to: i64, version: &str) -> Result<Vec<CrossRef>> {
    if is_protected(version) || locate_version(version) != Db::Bible {
        return Err(ContentError::Other(format!("Ausgabe {version} ist hier nicht verfügbar")));
    }
    let (from, to) = (canon_from.min(canon_to), canon_from.max(canon_to));
    store.with(Db::Bible, |c| {
        let mut stmt = c.prepare_cached(
            "SELECT canon_id, anchor_word, target_from, target_to FROM xref
              WHERE canon_id BETWEEN ?1 AND ?2 ORDER BY canon_id, anchor_ordinal, ordinal",
        )?;
        let mut seen: HashSet<(i64, i64)> = HashSet::new();
        let mut refs = Vec::new();
        for row in stmt.query_map(params![from, to], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?, r.get::<_, i64>(3)?))
        })? {
            let (source, anchor, tf, tt) = row?;
            if seen.insert((tf, tt)) {
                refs.push((source, anchor, tf, tt));
                if refs.len() >= MAX_XREFS {
                    break;
                }
            }
        }
        let mut out = Vec::with_capacity(refs.len());
        for (source_canon, anchor_word, target_from, target_to) in refs {
            let verses = verses_in(c, version, target_from, target_to, 3)?;
            let joined = verses.iter().map(|v| v.text.as_str()).collect::<Vec<_>>().join(" ");
            let preview: String = if joined.chars().count() > PREVIEW_MAX {
                let cut: String = joined.chars().take(PREVIEW_MAX).collect();
                format!("{}…", cut.trim_end())
            } else {
                joined
            };
            out.push(CrossRef { source_canon, anchor_word, target_from, target_to, preview });
        }
        Ok(out)
    })
}

#[tauri::command]
pub fn guide_cross_refs(state: State<'_, AppState>, canon_from: i64, canon_to: i64, version: String) -> Result<Vec<CrossRef>> {
    cross_refs_in(&*state.store()?, canon_from, canon_to, &version)
}

// ---------------------------------------------------------------------------------------------
// Schlüsselwörter

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Keyword {
    pub testament: String,
    pub strong: i64,
    pub lemma: Option<String>,
    pub translit: Option<String>,
    pub gloss_de: Option<String>,
    pub gloss_en: Option<String>,
    /// Vorkommen im Grundtext der ganzen Bibel.
    pub total: i64,
    /// Vorkommen in der gesuchten Stelle.
    pub in_passage: i64,
}

/// Seltene Grundtextwörter der Stelle: Strong-Nummern mit höchstens `RARE_LIMIT` Vorkommen,
/// die seltensten zuerst.
pub fn keywords_in(store: &ContentStore, canon_from: i64, canon_to: i64) -> Result<Vec<Keyword>> {
    let (from, to) = (canon_from.min(canon_to), canon_from.max(canon_to));
    store.with(Db::Bible, |c| {
        let mut stmt = c.prepare_cached(
            "SELECT testament, strong, count(*) FROM src_word
              WHERE canon_id BETWEEN ?1 AND ?2 AND strong IS NOT NULL GROUP BY testament, strong",
        )?;
        let in_passage: HashMap<(String, i64), i64> = stmt
            .query_map(params![from, to], |r| Ok(((r.get::<_, String>(0)?, r.get::<_, i64>(1)?), r.get::<_, i64>(2)?)))?
            .collect::<std::result::Result<_, _>>()?;
        let mut count = c.prepare_cached("SELECT count(*) FROM src_word WHERE testament = ?1 AND strong = ?2")?;
        let mut entry = c.prepare_cached("SELECT lemma, translit, gloss_de, gloss_en FROM strong WHERE testament = ?1 AND number = ?2")?;
        let mut out = Vec::new();
        for ((testament, strong), n) in in_passage {
            let total: i64 = count.query_row(params![testament, strong], |r| r.get(0))?;
            if total > RARE_LIMIT {
                continue;
            }
            let (lemma, translit, gloss_de, gloss_en) = entry
                .query_row(params![testament, strong], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
                .unwrap_or((None, None, None, None));
            out.push(Keyword { testament, strong, lemma, translit, gloss_de, gloss_en, total, in_passage: n });
        }
        out.sort_by(|a, b| (a.total, &a.testament, a.strong).cmp(&(b.total, &b.testament, b.strong)));
        out.truncate(MAX_KEYWORDS);
        Ok(out)
    })
}

#[tauri::command]
pub fn guide_keywords(state: State<'_, AppState>, canon_from: i64, canon_to: i64) -> Result<Vec<Keyword>> {
    keywords_in(&*state.store()?, canon_from, canon_to)
}

#[cfg(test)]
mod excerpt_tests {
    use super::*;

    fn hl(e: &Excerpt) -> String {
        let u: Vec<u16> = e.text.encode_utf16().collect();
        String::from_utf16_lossy(&u[e.highlight_start as usize..e.highlight_end as usize])
    }

    #[test]
    fn short_text_stays_whole() {
        let e = make_excerpt("Siehe Joh 1,1 hier.", 6, 13, 240);
        assert_eq!(e.text, "Siehe Joh 1,1 hier.");
        assert_eq!(hl(&e), "Joh 1,1");
        assert!(!e.cut_start && !e.cut_end);
    }

    #[test]
    fn long_text_is_cut_on_word_boundaries_around_the_reference() {
        let before = "wort ".repeat(100);
        let after = " ende".repeat(100);
        let text = format!("{before}Röm 9,5{after}");
        let start = before.encode_utf16().count();
        let e = make_excerpt(&text, start, start + 7, 240);
        assert!(e.text.encode_utf16().count() <= 240);
        assert_eq!(hl(&e), "Röm 9,5");
        assert!(e.cut_start && e.cut_end);
        assert!(e.text.starts_with("wort"), "{}", e.text);
        assert!(e.text.ends_with("ende"), "{}", e.text);
    }

    #[test]
    fn utf16_offsets_and_surrogates() {
        // 𝔊 liegt außerhalb der BMP (zwei UTF-16-Einheiten); kein Schnitt darf ein Paar teilen.
        for pad in 0..4 {
            let text = format!("{}{}Joh{}", "a".repeat(pad), "𝔊".repeat(200), "𝔊".repeat(200));
            let start = pad + 400;
            let e = make_excerpt(&text, start, start + 3, 240);
            assert_eq!(hl(&e), "Joh");
            assert!(!e.text.contains('\u{FFFD}'), "pad {pad}");
            assert!(e.text.encode_utf16().count() <= 240);
        }
    }

    #[test]
    fn overlong_highlight_is_capped() {
        let text = "x".repeat(1000);
        let e = make_excerpt(&text, 10, 900, 240);
        assert_eq!(e.text.encode_utf16().count(), 240);
        assert_eq!(e.highlight_start, 0);
        assert_eq!(e.highlight_end, 240);
    }
}

#[cfg(all(test, has_material))]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn store() -> Option<ContentStore> {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../content");
        dir.join("library.szdb").exists().then(|| ContentStore::open(&dir).expect("Paket öffnen"))
    }

    #[test]
    fn john_1_1_has_many_socinian_passages_in_german() {
        let Some(store) = store() else { return };
        let res = work_refs_in(&store, 43001001, 43001001, "de", 0, MAX_HITS).unwrap();
        assert!(res.total > 20, "{}", res.total);
        assert!(res.hits.len() <= MAX_HITS);
        assert_eq!(res.hits[0].tier, HitTier::Verse);
        assert!(res.hits.windows(2).all(|w| w[0].tier <= w[1].tier));
        for h in &res.hits {
            assert!(h.excerpt.text.encode_utf16().count() <= EXCERPT_MAX);
            assert_eq!(h.work_lang, "de");
        }
        let direct = res.hits.iter().find(|h| h.tier == HitTier::Verse).unwrap();
        let u: Vec<u16> = direct.excerpt.text.encode_utf16().collect();
        let marked = String::from_utf16_lossy(&u[direct.excerpt.highlight_start as usize..direct.excerpt.highlight_end as usize]);
        assert!(marked.contains('1'), "{marked}");
    }

    #[test]
    fn chapter_query_is_capped_and_pages() {
        let Some(store) = store() else { return };
        let first = work_refs_in(&store, 45009000, 45009999, "de", 0, 500).unwrap();
        assert!(first.hits.len() <= MAX_HITS);
        assert!(first.total as usize > first.hits.len());
        let second = work_refs_in(&store, 45009000, 45009999, "de", MAX_HITS, MAX_HITS).unwrap();
        assert_ne!(first.hits[0].ref_id, second.hits[0].ref_id);
    }

    #[test]
    fn only_de_and_en_are_indexed_and_other_langs_are_empty() {
        let Some(store) = store() else { return };
        let langs = indexed_langs_in(&store).unwrap();
        assert!(langs.contains(&"de".to_string()) && langs.contains(&"en".to_string()));
        let en = work_refs_in(&store, 43001001, 43001001, "en", 0, 10).unwrap();
        assert!(en.total > 0);
        let ja = work_refs_in(&store, 43001001, 43001001, "ja", 0, 10).unwrap();
        assert_eq!(ja.total, 0);
    }

    #[test]
    fn passage_text_is_free_only() {
        let Some(store) = store() else { return };
        let t = passage_text_in(&store, &["LUT1912".into(), "KJV".into()], 43003016, 43003016).unwrap();
        assert!(t[0].verses[0].text.starts_with("Also hat Gott die Welt geliebt"));
        assert!(t[1].verses[0].text.starts_with("For God so loved"));
        assert!(passage_text_in(&store, &["RNT1630".into()], 43003016, 43003016).is_err());
        let ps = passage_text_in(&store, &["KJV".into()], 19119000, 19119999).unwrap();
        assert_eq!(ps[0].verses.len(), 176);
    }

    #[test]
    fn cross_refs_and_keywords_for_john_1_1() {
        let Some(store) = store() else { return };
        let x = cross_refs_in(&store, 43001001, 43001001, "LUT1912").unwrap();
        assert!(x.len() > 3);
        assert!(x.iter().all(|r| !r.preview.is_empty()));
        let k = keywords_in(&store, 43001001, 43001001).unwrap();
        assert!(k.iter().any(|w| w.testament == "NT" && w.strong == 746), "{k:?}");
        assert!(k.iter().all(|w| w.total <= RARE_LIMIT));
        assert!(k.windows(2).all(|w| w[0].total <= w[1].total));
    }
}
