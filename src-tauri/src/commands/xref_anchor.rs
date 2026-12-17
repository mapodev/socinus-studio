//! Cross-reference anchors in the language of the linked edition.
//!
//! The TSK anchors (`xref.anchor_word`) are English words of the KJV verse. `anchor_ordinal` is only
//! their order in the source, not a token index, so an anchor is found again by matching its words
//! against the KJV tokens of the verse. The Strong numbers of those tokens (`src_word.strong` of the
//! linked source words plus `kjv_token_strong`) select the tokens of the target edition that carry
//! one of the numbers (`tokens_json` → `src_word`, plus `token_strong`); their surface words, in
//! edition order, are the localized anchor. Fallbacks: lexicon gloss in the UI language, then the
//! English anchor.

use std::collections::{HashMap, HashSet};

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use crate::commands::bible::{locate_version, version_id};
use crate::commands::reader::{mapped_verses, token_links};
use crate::content::{ContentStore, Db, Result};

/// `(is_nt, strong number)`.
type Key = (bool, i64);

/// Alignments below this confidence (percent) do not name an anchor word.
pub(crate) const MIN_CONFIDENCE: i64 = 50;
/// Surface words shown for one anchor at most.
const MAX_WORDS: usize = 4;

/// Where the shown anchor text comes from.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum AnchorKind {
    /// English edition or English UI: the TSK word as it is.
    Source,
    /// Words of the linked edition.
    Edition,
    /// Lexicon gloss in the UI language.
    Gloss,
    /// No localization possible; the English anchor stays and the UI marks it.
    En,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAnchor {
    pub text: String,
    pub kind: AnchorKind,
}

pub(crate) struct Tok {
    pub start: usize,
    pub end: usize,
    pub words: Vec<i64>,
    pub confidence: Option<i64>,
}

/// Decodes `verse.tokens_json` (ADR 0004; port of `src/core/tokens.ts`). Offsets are UTF-16 units.
pub(crate) fn decode_tokens(json: &str) -> Vec<Tok> {
    let rows: Vec<Vec<i64>> = serde_json::from_str(json).unwrap_or_default();
    let mut out = Vec::with_capacity(rows.len());
    let (mut cursor, mut last) = (0usize, 0i64);
    for row in rows {
        if row.len() < 2 {
            return Vec::new();
        }
        let start = cursor + row[0].max(0) as usize;
        let end = start + row[1].unsigned_abs() as usize;
        let (mut words, mut confidence) = (Vec::new(), None);
        for (i, &v) in row.iter().enumerate().skip(2) {
            if v == 0 {
                confidence = row.get(i + 1).copied();
                break;
            }
            last += if v > 0 { v - 1 } else { v };
            words.push(last);
        }
        out.push(Tok { start, end, words, confidence });
        cursor = end;
    }
    out
}

/// A verse split into tokens with their Strong numbers.
struct VerseTokens {
    text: Vec<u16>,
    toks: Vec<Tok>,
    strongs: Vec<Vec<Key>>,
}

impl VerseTokens {
    /// `src` maps `src_word.id` to its number; `extra` holds numbers by token index (`kjv_token_strong`/`token_strong`);
    /// `aligned` the likely alignment of tokens without a link in `tokens_json` (`word_align`).
    fn new(raw: &RawVerse, src: &HashMap<i64, Key>) -> Self {
        let toks = decode_tokens(&raw.tokens_json);
        let strongs = toks
            .iter()
            .enumerate()
            .map(|(i, t)| {
                let words = if t.words.is_empty() { raw.aligned.get(&i).map_or(&[][..], Vec::as_slice) } else { &t.words[..] };
                let mut keys: Vec<Key> = words.iter().filter_map(|w| src.get(w).copied()).collect();
                keys.extend(raw.extra.get(&i).into_iter().flatten().copied());
                keys.sort_unstable();
                keys.dedup();
                keys
            })
            .collect();
        VerseTokens { text: raw.text.encode_utf16().collect(), toks, strongs }
    }

    fn word(&self, i: usize) -> String {
        let t = &self.toks[i];
        let (a, b) = (t.start.min(self.text.len()), t.end.min(self.text.len()));
        String::from_utf16_lossy(&self.text[a..b])
    }
}

/// Lowercase letters and digits only, so “Lord's”, “Beth-el” and “LORD” compare plainly.
fn norm(s: &str) -> String {
    s.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

/// First run of tokens at or after `from` whose words equal the words of `anchor`: `[start, end)`.
fn find_anchor(tokens: &[String], anchor: &str, from: usize) -> Option<(usize, usize)> {
    let words: Vec<String> = anchor.split_whitespace().map(norm).filter(|w| !w.is_empty()).collect();
    if words.is_empty() || tokens.len() < words.len() {
        return None;
    }
    (from..=tokens.len() - words.len()).find(|&i| words.iter().enumerate().all(|(k, w)| tokens[i + k] == *w)).map(|i| (i, i + words.len()))
}

/// Surface words of the tokens that carry one of `wanted`, in edition order, without repeats.
fn surface_words(v: &VerseTokens, wanted: &HashSet<Key>) -> Option<String> {
    let mut seen = HashSet::new();
    let mut out: Vec<String> = Vec::new();
    for (i, keys) in v.strongs.iter().enumerate() {
        let sure = v.toks[i].confidence.is_none_or(|c| c >= MIN_CONFIDENCE);
        if sure && keys.iter().any(|k| wanted.contains(k)) {
            let w = v.word(i);
            if !w.is_empty() && seen.insert(norm(&w)) && out.len() < MAX_WORDS {
                out.push(w);
            }
        }
    }
    (!out.is_empty()).then(|| out.join(" "))
}

/// Strong numbers of the KJV tokens `[a, b)` of `kjv`.
fn anchor_strongs(kjv: &VerseTokens, range: (usize, usize)) -> Vec<Key> {
    let mut out: Vec<Key> = Vec::new();
    for keys in &kjv.strongs[range.0..range.1] {
        for k in keys {
            if !out.contains(k) {
                out.push(*k);
            }
        }
    }
    out
}

// ---------------------------------------------------------------------------------------------
// Loading

struct RawVerse {
    text: String,
    tokens_json: String,
    extra: HashMap<usize, Vec<Key>>,
    /// Source words of the likely alignment per token index (`word_align`), for tokens `tokens_json` leaves unlinked.
    aligned: HashMap<usize, Vec<i64>>,
}

fn has_table(c: &Connection, name: &str) -> bool {
    c.query_row("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1", [name], |_| Ok(())).optional().ok().flatten().is_some()
}

fn key_of(testament: &str, strong: i64) -> Key {
    (testament == "NT", strong)
}

/// The verse of `canon_id` in `version` with the numbers the edition carries itself.
fn raw_verse(c: &Connection, version: &str, canon_id: i64) -> Result<Option<RawVerse>> {
    let vid = version_id(c, version)?;
    let mut aligned: HashMap<usize, Vec<i64>> = HashMap::new();
    let (text, tokens_json, own_canon) = if version == "KJV" {
        let row = c
            .prepare_cached("SELECT text, tokens_json FROM verse WHERE version_id = ?1 AND canon_id = ?2 LIMIT 1")?
            .query_row(params![vid, canon_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .optional()?;
        let Some((t, j)) = row else { return Ok(None) };
        (t, j, true)
    } else {
        let mut verses = mapped_verses(c, vid, canon_id, canon_id, false)?;
        if verses.is_empty() {
            return Ok(None);
        }
        let v = verses.swap_remove(0);
        for l in token_links(c, vid, v.book, v.chapter, v.verse, v.verse)? {
            if l.likely() {
                aligned.entry(l.token.max(0) as usize).or_default().push(l.src_word_id);
            }
        }
        // `token_strong` is keyed by canon ID: only a verse of its own canon ID owns the rows.
        (v.text, v.tokens_json, v.canon_ids.len() == 1)
    };
    let mut extra: HashMap<usize, Vec<Key>> = HashMap::new();
    if own_canon {
        let (sql, kjv) = if version == "KJV" {
            ("SELECT token_index, testament, strong FROM kjv_token_strong WHERE canon_id = ?1", true)
        } else {
            ("SELECT token_index, testament, strong FROM token_strong WHERE version_id = ?2 AND canon_id = ?1", false)
        };
        if kjv || has_table(c, "token_strong") {
            let mut stmt = c.prepare_cached(sql)?;
            let map = |r: &rusqlite::Row<'_>| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?));
            let rows = if kjv { stmt.query_map(params![canon_id], map)? } else { stmt.query_map(params![canon_id, vid], map)? };
            for row in rows {
                let (i, t, s) = row?;
                extra.entry(i.max(0) as usize).or_default().push(key_of(&t, s));
            }
        }
    }
    Ok(Some(RawVerse { text, tokens_json, extra, aligned }))
}

fn source_words(c: &Connection, ids: &[i64]) -> Result<HashMap<i64, Key>> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let list = ids.iter().map(i64::to_string).collect::<Vec<_>>().join(",");
    let mut stmt = c.prepare(&format!("SELECT id, testament, strong FROM src_word WHERE strong IS NOT NULL AND id IN ({list})"))?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?)))?;
    let mut out = HashMap::new();
    for row in rows {
        let (id, t, s) = row?;
        out.insert(id, key_of(&t, s));
    }
    Ok(out)
}

fn tokens_of(store: &ContentStore, raws: &[Option<&RawVerse>]) -> Result<Vec<Option<VerseTokens>>> {
    let mut ids: Vec<i64> = raws
        .iter()
        .flatten()
        .flat_map(|r| decode_tokens(&r.tokens_json).into_iter().flat_map(|t| t.words).chain(r.aligned.values().flatten().copied()))
        .collect();
    ids.sort_unstable();
    ids.dedup();
    let src = store.with(Db::Bible, |c| source_words(c, &ids))?;
    Ok(raws.iter().map(|r| r.map(|r| VerseTokens::new(r, &src))).collect())
}

/// Short gloss of the first number with one in the UI language (`de`, `pl`).
fn gloss(store: &ContentStore, keys: &[Key], lang: &str) -> Result<Option<String>> {
    let sql = match lang {
        "de" => "SELECT gloss_de FROM strong WHERE testament = ?1 AND number = ?2",
        "pl" => "SELECT gloss_pl FROM strong_pl WHERE testament = ?1 AND number = ?2",
        _ => return Ok(None),
    };
    store.with(Db::Bible, |c| {
        let mut stmt = c.prepare_cached(sql)?;
        for &(nt, n) in keys {
            let g: Option<Option<String>> = stmt.query_row(params![if nt { "NT" } else { "OT" }, n], |r| r.get(0)).optional()?;
            if let Some(first) = g.flatten().as_deref().and_then(|g| g.split([',', ';']).next()).map(str::trim).filter(|g| !g.is_empty()) {
                return Ok(Some(first.to_string()));
            }
        }
        Ok(None)
    })
}

/// Localizes the anchors `(anchor_ordinal, anchor_word)` of `canon_id` for the reader showing `version`
/// with the UI language `lang`. Best effort: anything that cannot be mapped stays English.
pub fn localize_anchors(store: &ContentStore, canon_id: i64, version: &str, lang: &str, anchors: &[(i64, String)]) -> Result<HashMap<i64, LocalAnchor>> {
    let mut out: HashMap<i64, LocalAnchor> = HashMap::new();
    let english_ui = lang == "en";
    let unchanged = |word: &str, kind| LocalAnchor { text: word.to_string(), kind };
    let edition_lang: Option<String> = store.with(locate_version(version), |c| Ok(c.query_row("SELECT lang FROM version WHERE code = ?1", [version], |r| r.get(0)).optional()?)).unwrap_or(None);
    if version == "KJV" || edition_lang.as_deref().is_some_and(|l| l == "en") {
        for (o, w) in anchors {
            out.insert(*o, unchanged(w, AnchorKind::Source));
        }
        return Ok(out);
    }
    let kjv_raw = store.with(Db::Bible, |c| raw_verse(c, "KJV", canon_id))?;
    let target_raw = store.with(locate_version(version), |c| raw_verse(c, version, canon_id)).ok().flatten();
    let verses = tokens_of(store, &[kjv_raw.as_ref(), target_raw.as_ref()])?;
    let (kjv, target) = (verses[0].as_ref(), verses[1].as_ref());
    let kjv_words: Vec<String> = kjv.map(|k| (0..k.toks.len()).map(|i| norm(&k.word(i))).collect()).unwrap_or_default();

    let mut cursor = 0usize;
    let mut done: HashSet<i64> = HashSet::new();
    for (ordinal, word) in anchors {
        if !done.insert(*ordinal) {
            continue;
        }
        let range = find_anchor(&kjv_words, word, cursor).or_else(|| find_anchor(&kjv_words, word, 0));
        let keys = match (kjv, range) {
            (Some(k), Some(r)) => {
                cursor = r.1;
                anchor_strongs(k, r)
            }
            _ => Vec::new(),
        };
        let wanted: HashSet<Key> = keys.iter().copied().collect();
        let local = if let Some(text) = target.and_then(|t| surface_words(t, &wanted)) {
            LocalAnchor { text, kind: AnchorKind::Edition }
        } else if let Some(text) = gloss(store, &keys, lang)? {
            LocalAnchor { text, kind: AnchorKind::Gloss }
        } else {
            unchanged(word, if english_ui { AnchorKind::Source } else { AnchorKind::En })
        };
        out.insert(*ordinal, local);
    }
    Ok(out)
}

#[cfg(test)]
mod unit_tests {
    use super::*;

    fn raw(text: &str, tokens_json: &str, extra: HashMap<usize, Vec<Key>>, aligned: HashMap<usize, Vec<i64>>) -> RawVerse {
        RawVerse { text: text.into(), tokens_json: tokens_json.into(), extra, aligned }
    }

    #[test]
    fn decodes_confidence_and_italics() {
        let t = decode_tokens("[[0,2,218291],[1,-3,1,0,99],[1,2,2,0,40]]");
        assert_eq!((t[0].start, t[0].end, t[0].words.clone(), t[0].confidence), (0, 2, vec![218290], None));
        assert_eq!((t[1].start, t[1].end, t[1].words.clone(), t[1].confidence), (3, 6, vec![218290], Some(99)));
        assert_eq!((t[2].start, t[2].words.clone(), t[2].confidence), (7, vec![218291], Some(40)));
    }

    #[test]
    fn finds_multi_word_anchors_from_cursor() {
        let toks: Vec<String> = ["a", "word", "in", "due", "season", "in", "due", "season"].iter().map(|s| s.to_string()).collect();
        assert_eq!(find_anchor(&toks, "in due season", 0), Some((2, 5)));
        assert_eq!(find_anchor(&toks, "In due season", 3), Some((5, 8)));
        assert_eq!(find_anchor(&toks, "Lord's", 0), None);
        assert_eq!(find_anchor(&toks, "season in due season again", 0), None);
        assert_eq!(norm("Beth-el's"), "bethels");
    }

    #[test]
    fn maps_anchor_strongs_to_edition_words() {
        let key = (false, 8057);
        let src: HashMap<i64, Key> = HashMap::from([(10, key), (11, (false, 376))]);
        let kjv = VerseTokens::new(&raw("A man hath joy", "[[0,1,12],[1,3,1],[1,4,-1],[1,3,1]]", HashMap::new(), HashMap::new()), &src);
        // Token 0 "A" links to id 11 (delta 12 → 11), tokens 1..3 to 11, 10, 10.
        let words: Vec<String> = (0..4).map(|i| norm(&kjv.word(i))).collect();
        let range = find_anchor(&words, "joy", 0).unwrap();
        assert_eq!(anchor_strongs(&kjv, range), vec![key]);

        // German: "Freude" carries id 10 with confidence 99, "Mann" 11, "ist" 10 with 30 (too weak).
        let de = VerseTokens::new(&raw("Ein Mann hat Freude ist", "[[0,3],[1,4,12,0,99],[1,3],[1,6,-1,0,99],[1,3,1,0,30]]", HashMap::new(), HashMap::new()), &src);
        let wanted: HashSet<Key> = [key].into();
        assert_eq!(surface_words(&de, &wanted).as_deref(), Some("Freude"));
        // Numbers outside `src` (kjv_token_strong style) come through `extra`.
        let extra = HashMap::from([(0usize, vec![(true, 25)])]);
        let en = VerseTokens::new(&raw("love", "[[0,4]]", extra, HashMap::new()), &HashMap::new());
        assert_eq!(surface_words(&en, &[(true, 25)].into()).as_deref(), Some("love"));
        assert_eq!(surface_words(&en, &[(true, 26)].into()), None);
    }

    #[test]
    fn surface_words_dedupe_and_cap() {
        let src: HashMap<i64, Key> = HashMap::from([(1, (true, 1))]);
        let v = VerseTokens::new(&raw("Gott gott Gott a b c d e", "[[0,4,2],[1,4,1],[1,4,1],[1,1,1],[1,1,1],[1,1,1],[1,1,1],[1,1,1]]", HashMap::new(), HashMap::new()), &src);
        assert_eq!(surface_words(&v, &[(true, 1)].into()).as_deref(), Some("Gott a b c"));
    }

    /// Luther, Elberfelder, Gdańsk: most words carry no link in `tokens_json`; their likely
    /// alignment names the anchor word instead of the gloss. A token's own link wins.
    #[test]
    fn unlinked_tokens_use_their_alignment() {
        let src: HashMap<i64, Key> = HashMap::from([(7, (true, 746)), (8, (true, 3056))]);
        let aligned = HashMap::from([(1usize, vec![7]), (2usize, vec![7])]);
        // "Im Anfang war": "Anfang" only aligned; "war" links word 8 itself, so its alignment is ignored.
        let v = VerseTokens::new(&raw("Im Anfang war", "[[0,2],[1,6],[1,3,9]]", HashMap::new(), aligned), &src);
        assert_eq!(surface_words(&v, &[(true, 746)].into()).as_deref(), Some("Anfang"));
        assert_eq!(surface_words(&v, &[(true, 3056)].into()).as_deref(), Some("war"));
    }
}

#[cfg(all(test, has_material))]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::time::Instant;

    fn store() -> Option<ContentStore> {
        let dir = crate::content::locate_content_dir(None)
            .or_else(|| Some(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../content")))
            .filter(|d| d.join("bible.szdb").exists())?;
        Some(ContentStore::open(&dir).expect("package opens"))
    }

    fn anchors(s: &ContentStore, canon: i64) -> Vec<(i64, String)> {
        let mut v: Vec<(i64, String)> = Vec::new();
        s.with(Db::Bible, |c| {
            let mut stmt = c.prepare("SELECT DISTINCT anchor_ordinal, anchor_word FROM xref WHERE canon_id = ?1 ORDER BY anchor_ordinal")?;
            v = stmt.query_map([canon], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<std::result::Result<_, _>>()?;
            Ok(())
        })
        .unwrap();
        v
    }

    #[test]
    fn proverbs_15_23_german_polish_english() {
        let Some(s) = store() else { return };
        let a = anchors(&s, 20015023);
        assert_eq!(a.iter().map(|x| x.1.as_str()).collect::<Vec<_>>(), ["joy", "in due season", "how"]);
        let lut = localize_anchors(&s, 20015023, "LUT1912", "de", &a).unwrap();
        assert_eq!(lut[&0], LocalAnchor { text: "Freude".into(), kind: AnchorKind::Edition });
        assert_eq!(lut[&1].kind, AnchorKind::Edition);
        assert!(lut[&1].text.contains("Zeit"), "{:?}", lut[&1]);
        let pl = localize_anchors(&s, 20015023, "PLBG", "pl", &a).unwrap();
        assert_eq!(pl[&0].kind, AnchorKind::Edition);
        assert!(pl[&0].text.starts_with("Weseli"), "{:?}", pl[&0]);
        assert!(pl[&1].text.contains("czasu"), "{:?}", pl[&1]);
        // KJV and English UI stay as they are.
        let kjv = localize_anchors(&s, 20015023, "KJV", "de", &a).unwrap();
        assert_eq!(kjv[&0], LocalAnchor { text: "joy".into(), kind: AnchorKind::Source });
        let en_ui = localize_anchors(&s, 20015023, "LUT1912", "en", &a).unwrap();
        assert_eq!(en_ui[&0].text, "Freude");
        assert_eq!(en_ui[&2].kind, AnchorKind::Edition);
    }

    /// John 1:1 in Luther 1912 links only "Gott" in `tokens_json`; "Anfang" and "Wort" come from
    /// their alignments (before: the gloss).
    #[test]
    fn john_1_1_luther_anchors_from_alignments() {
        let Some(s) = store() else { return };
        let a = anchors(&s, 43001001);
        let lut = localize_anchors(&s, 43001001, "LUT1912", "de", &a).unwrap();
        assert_eq!(lut[&0], LocalAnchor { text: "Anfang".into(), kind: AnchorKind::Edition });
        assert_eq!(lut[&1], LocalAnchor { text: "Wort".into(), kind: AnchorKind::Edition });
    }

    #[test]
    fn unmapped_anchor_falls_back_to_gloss_then_english() {
        let Some(s) = store() else { return };
        // Edition without the verse (the Racovian NT has no OT): gloss in the UI language, else English marked.
        let a = anchors(&s, 20015023);
        let rnt = localize_anchors(&s, 20015023, "RNT1630", "de", &a).unwrap();
        assert_eq!(rnt[&0].kind, AnchorKind::Gloss, "{:?}", rnt[&0]);
        let ja = localize_anchors(&s, 20015023, "RNT1630", "ja", &a).unwrap();
        assert_eq!(ja[&0], LocalAnchor { text: "joy".into(), kind: AnchorKind::En });
    }

    #[test]
    fn most_anchors_of_john_3_and_psalm_23_map_and_it_is_fast() {
        let Some(s) = store() else { return };
        for (version, lang, chapter_base, verses) in [("LUT1912", "de", 43003000, 36), ("PLBG", "pl", 43003000, 36), ("ELB1905", "de", 19023000, 6)] {
            let (mut total, mut mapped) = (0, 0);
            let mut times: Vec<f64> = Vec::new();
            for v in 1..=verses {
                let canon = chapter_base + v;
                let a = anchors(&s, canon);
                let t = Instant::now();
                let r = localize_anchors(&s, canon, version, lang, &a).unwrap();
                times.push(t.elapsed().as_secs_f64() * 1000.0);
                total += a.len();
                mapped += r.values().filter(|l| l.kind == AnchorKind::Edition).count();
            }
            // Median per verse: a single verse hit by a scheduler stall on a loaded machine must not fail the test.
            times.sort_by(|a, b| a.total_cmp(b));
            let median = times[times.len() / 2];
            eprintln!("{version}: {mapped}/{total} anchors from the edition, median verse {median:.1} ms");
            assert!(total > 0 && mapped * 2 >= total, "{version}: {mapped}/{total}");
            // Load-tolerant bound; the cross-reference budget is gated by `budget::tests::budget_cross_references`.
            assert!(median < 20.0 * crate::budget::timing_scale(), "{version}: {median} ms");
        }
    }
}
