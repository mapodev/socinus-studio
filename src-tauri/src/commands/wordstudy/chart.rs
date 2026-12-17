//! Word-study charts: the occurrences of one Strong number counted by one dimension at a time.
//!
//! - `sense`: the contextual gloss of each occurrence (`src_word.gloss_en`, TAGNT/TAHOT),
//!   normalised and clustered (`of God`, `to God.`, `<the>/ God` → `God`), labelled in the
//!   interface language through `src_gloss_de` / `src_gloss_pl` (English fallback, flagged).
//! - `rendering`: the words a free edition links to each occurrence (`verse.tokens_json`); for the
//!   Racovian NT (free, but not aligned word by word) only the pre-computed word counts of
//!   `library.szdb` (no passages).
//! - `form`: one morphology feature (case, tense, …) or the whole code.
//! - `corpus`: occurrences per book (the UI groups books into OT/NT and book groups).
//!
//! Only counts and short labels leave this module. Passages come through the paginated concordance,
//! which accepts an [`OccFilter`] to show exactly the occurrences behind a slice.

use std::collections::{BTreeMap, HashMap, HashSet};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::State;

use super::text::{self, LText, Lang};
use super::{check_testament, morph, renderings_from_stats, Count};
use crate::commands::bible::version_id;
use crate::commands::blocking;
use crate::content::{ContentError, ContentStore, Db, Result};
use crate::AppState;

/// Slices returned per chart; the rest is summed in `more_n`.
pub const MAX_SLICES: usize = 60;
/// Raw gloss variants listed per meaning.
const MAX_VARIANTS: usize = 6;
/// Upper bounds of a concordance filter.
const MAX_FILTER_KEYS: usize = 200;
const MAX_FILTER_RANGES: usize = 400;
/// Free editions with per-occurrence renderings.
pub(crate) const RENDERING_VERSIONS: [&str; 5] = ["LUT1912", "ELB1905", "KJV", "BSB", "PLBG"];
const RNT: &str = "RNT1630";
/// Key of the Racovian renderings beyond the stored word list.
pub const RNT_UNLISTED: &str = "*";
/// Morphology features offered as `form` sub-dimensions (`code` = whole code).
const FORM_DIMS: [&str; 12] = ["pos", "stem", "form", "tense", "voice", "mood", "case", "number", "gender", "person", "state", "code"];

#[derive(Deserialize, Serialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ChartDim {
    Sense,
    Rendering,
    Form,
    Corpus,
}

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ChartSlice {
    pub key: String,
    /// Label: a sense in the interface language, a rendering in the edition language; the UI
    /// labels form and corpus keys.
    pub label: Option<LText>,
    pub n: i64,
    /// Most frequent raw glosses in this meaning (sense only).
    pub variants: Vec<Count>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WordChart {
    pub dim: ChartDim,
    pub total: i64,
    pub slices: Vec<ChartSlice>,
    /// Slices beyond the list and their occurrences.
    pub more: i64,
    pub more_n: i64,
    /// Slices can filter the concordance (false for the Racovian NT: counts only, no passages).
    pub selectable: bool,
}

/// Restricts the concordance to the occurrences behind one or more slices.
#[derive(Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OccFilter {
    /// `sense`, `rendering`, `form`, `corpus` or `verses` (canon ranges, e.g. lexicon citations).
    pub dim: String,
    #[serde(default)]
    pub keys: Vec<String>,
    pub version: Option<String>,
    pub sub: Option<String>,
    #[serde(default)]
    pub ranges: Vec<(i64, i64)>,
}

/// One occurrence of the word in the source text (same set as `ws_occurrence`).
#[derive(Debug, Clone)]
pub struct Occ {
    pub id: i64,
    pub canon_id: i64,
    pub gloss_en: Option<String>,
    pub morph: Option<String>,
}

pub(crate) fn occurrences(bible: &Connection, testament: &str, number: i64) -> Result<Vec<Occ>> {
    let mut stmt = bible.prepare_cached(
        "SELECT id, canon_id, gloss_en, morph FROM src_word
          WHERE testament = ?1 AND strong = ?2 AND (testament = 'OT' OR text_witness LIKE '%K%')
          ORDER BY canon_id, id",
    )?;
    let rows = stmt.query_map(params![testament, number], |r| {
        Ok(Occ { id: r.get(0)?, canon_id: r.get(1)?, gloss_en: r.get(2)?, morph: r.get(3)? })
    })?;
    Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
}

// --- Gloss clustering ------------------------------------------------------------------------------

/// English function words dropped from a gloss (articles, prepositions, pronouns, auxiliaries).
const STOP_EN: &[&str] = &[
    "a", "an", "the", "of", "to", "unto", "in", "into", "on", "upon", "at", "by", "for", "from", "with", "within", "without", "toward",
    "towards", "through", "about", "over", "under", "before", "after", "among", "against", "as", "and", "or", "but", "o", "oh", "i", "me", "my",
    "mine", "you", "your", "yours", "thou", "thee", "thy", "thine", "ye", "he", "him", "his", "she", "her", "hers", "it", "its", "we", "us",
    "our", "ours", "they", "them", "their", "theirs", "is", "am", "are", "was", "were", "be", "been", "being", "will", "shall", "would",
    "should", "may", "might", "can", "could", "must", "do", "does", "did", "have", "has", "had", "having", "let", "already", "there", "this",
    "that", "these", "those", "which", "who", "whom", "whose", "what", "because", "now", "then", "hath", "hast", "shalt", "wilt",
    "art", "doth", "dost", "canst", "no", "not", "between", "like", "than", "more", "any", "own", "some", "such", "also", "even", "so", "very", "every", "all",
];
const STOP_DE: &[&str] = &[
    "der", "die", "das", "des", "dem", "den", "ein", "eine", "einer", "eines", "einem", "einen", "von", "vom", "zu", "zum", "zur", "in",
    "im", "ins", "an", "am", "auf", "aus", "bei", "beim", "mit", "nach", "für", "über", "unter", "vor", "durch", "gegen", "um", "und",
    "oder", "aber", "o", "ich", "mich", "mir", "mein", "meine", "meines", "meinem", "meinen", "meiner", "du", "dich", "dir", "dein",
    "deine", "deines", "deinem", "deinen", "deiner", "er", "ihn", "ihm", "sein", "seine", "seines", "seinem", "seinen", "seiner", "sie",
    "ihr", "ihre", "ihres", "ihrem", "ihren", "ihrer", "es", "wir", "uns", "unser", "unsere", "unseres", "unserem", "unseren", "unserer",
    "euch", "euer", "eure", "eures", "eurem", "euren", "eurer", "ist", "sind", "war", "waren", "bin", "bist", "seid", "wird", "werden",
    "wurde", "hat", "haben", "hatte", "als", "wie", "mehr", "eigene", "eigenen", "einige", "einigen", "jeder", "jede", "alle", "allen",
    "aller", "zwischen", "so", "auch",
];
const STOP_PL: &[&str] = &[
    "do", "z", "ze", "w", "we", "na", "od", "przez", "dla", "o", "przy", "ku", "i", "a", "lub", "albo", "jego", "jej", "ich", "mój",
    "moja", "moje", "mojego", "twój", "twoja", "twoje", "twojego", "nasz", "nasza", "nasze", "naszego", "wasz", "wasza", "wasze",
    "waszego", "jest", "są", "był", "była", "było", "byli", "jestem", "jesteś", "jako", "to", "ten", "ta", "ci", "jak", "niż", "bardziej",
    "własne", "własny", "własnych", "niektórzy", "jakiś", "jakichś", "wszyscy", "wszystkich", "między", "także",
];

fn stop_list(lang: Lang) -> &'static [&'static str] {
    match lang {
        Lang::De => STOP_DE,
        Lang::En => STOP_EN,
        Lang::Pl => STOP_PL,
    }
}

/// A word of a gloss with its position facts.
#[derive(Debug, Clone, PartialEq)]
struct GlossWord {
    text: String,
    /// First word of the raw gloss (a capital there may only mark the start of a sentence).
    initial: bool,
    /// Inside `[…]` or `<…>`: words the translators supplied.
    supplied: bool,
}

/// Splits a raw gloss into words: `/` separates morphemes, brackets mark supplied words,
/// punctuation and the possessive `’s` are dropped.
fn gloss_words(raw: &str) -> Vec<GlossWord> {
    let mut out = Vec::new();
    let mut depth = 0i32;
    let mut first = true;
    for chunk in raw.split(|c: char| c.is_whitespace() || c == '/') {
        if chunk.is_empty() {
            continue;
        }
        let mut word = String::new();
        let mut supplied = depth > 0;
        for ch in chunk.chars() {
            match ch {
                '[' | '<' => {
                    depth += 1;
                    supplied = true;
                }
                ']' | '>' => depth = (depth - 1).max(0),
                c if c.is_alphanumeric() || c == '-' || c == '\'' || c == '’' => word.push(c),
                _ => {}
            }
        }
        let word = word.trim_matches(|c| c == '-' || c == '\'' || c == '’');
        let word = word.strip_suffix("’s").or_else(|| word.strip_suffix("'s")).unwrap_or(word);
        if word.is_empty() {
            continue;
        }
        out.push(GlossWord { text: word.to_string(), initial: first, supplied });
        first = false;
    }
    out
}

/// Content words of a gloss: own words without function words; else all own words (a word glossed
/// by a function word keeps it: `not`, `more`); else supplied content words; else everything.
fn content_words(words: &[GlossWord], stop: &[&str]) -> Vec<GlossWord> {
    let is_stop = |w: &GlossWord| stop.contains(&w.text.to_lowercase().as_str());
    let picks: [&dyn Fn(&GlossWord) -> bool; 3] = [&|w| !w.supplied && !is_stop(w), &|w| !w.supplied, &|w| !is_stop(w)];
    for pick in picks {
        let found: Vec<GlossWord> = words.iter().filter(|w| pick(w)).cloned().collect();
        if !found.is_empty() {
            return found;
        }
    }
    words.to_vec()
}

/// Light English stem for verbs: `loved`, `loving`, `loves`, `love` → `lov`.
pub fn verb_stem(word: &str) -> String {
    let w = word.to_lowercase();
    let n = w.chars().count();
    let mut s = if n > 5 && (w.ends_with("eth") || w.ends_with("est")) {
        w[..w.len() - 3].to_string()
    } else if n > 5 && w.ends_with("ing") {
        w[..w.len() - 3].to_string()
    } else if n > 4 && w.ends_with("ied") {
        format!("{}y", &w[..w.len() - 3])
    } else if n > 4 && w.ends_with("ies") {
        format!("{}y", &w[..w.len() - 3])
    } else if n > 3 && w.ends_with("ed") {
        w[..w.len() - 2].to_string()
    } else if n > 4 && (w.ends_with("ses") || w.ends_with("shes") || w.ends_with("ches") || w.ends_with("xes")) {
        w[..w.len() - 2].to_string()
    } else if n > 3 && w.ends_with('s') && !w.ends_with("ss") {
        w[..w.len() - 1].to_string()
    } else {
        w
    };
    let b = s.as_bytes();
    if b.len() > 3 && b[b.len() - 1] == b[b.len() - 2] && !matches!(b[b.len() - 1], b'l' | b's' | b'e') && b[b.len() - 1].is_ascii_alphabetic() {
        s.pop();
    }
    if s.len() > 3 && s.ends_with('e') {
        s.pop();
    }
    s
}

/// Words that this lemma's glosses capitalise in the middle of a gloss (`of God`, `[the] Word`):
/// there the capital is lexical, so a capital at the start of a gloss is not merged away.
fn lexical_capitals<'a>(glosses: impl Iterator<Item = &'a str>) -> HashSet<String> {
    let mut out = HashSet::new();
    for g in glosses {
        for w in gloss_words(g) {
            if !w.initial && w.text.chars().next().is_some_and(char::is_uppercase) {
                out.insert(w.text.clone());
            }
        }
    }
    out
}

/// Cluster key and display form of one gloss. Verbs merge their inflections; a capital that only
/// marks the start of a sentence is lowered (`Love` → `love`), a lexical one stays (`God`, `Spirit`).
fn sense_key(raw: &str, verb: bool, capitals: &HashSet<String>) -> (String, String) {
    let words = content_words(&gloss_words(raw), STOP_EN);
    let display = words.iter().map(|w| w.text.as_str()).collect::<Vec<_>>().join(" ");
    let key = words
        .iter()
        .map(|w| {
            if verb {
                verb_stem(&w.text)
            } else if w.initial && !capitals.contains(&w.text) {
                lower_first(&w.text)
            } else {
                w.text.clone()
            }
        })
        .collect::<Vec<_>>()
        .join(" ");
    (key, display)
}

fn lower_first(s: &str) -> String {
    let mut c = s.chars();
    match c.next() {
        Some(f) => f.to_lowercase().chain(c).collect(),
        None => String::new(),
    }
}

/// A meaning: its occurrences and how they were glossed.
#[derive(Debug, Default)]
pub struct SenseCluster {
    pub n: i64,
    /// Display form → count.
    pub displays: BTreeMap<String, i64>,
    /// (raw gloss, morph) → count.
    pub raws: BTreeMap<(String, String), i64>,
}

impl SenseCluster {
    /// Most frequent display form (ties: shorter, then alphabetical).
    pub fn display(&self) -> String {
        best(&self.displays).unwrap_or_default()
    }
}

fn best(counts: &BTreeMap<String, i64>) -> Option<String> {
    counts
        .iter()
        .max_by(|a, b| a.1.cmp(b.1).then_with(|| b.0.chars().count().cmp(&a.0.chars().count())).then_with(|| b.0.cmp(a.0)))
        .map(|(k, _)| k.clone())
}

/// Cluster key of every occurrence (`""` without gloss) and the clusters by key.
pub fn cluster_senses(occs: &[Occ], testament: &str) -> (Vec<String>, HashMap<String, SenseCluster>) {
    let capitals = lexical_capitals(occs.iter().filter_map(|o| o.gloss_en.as_deref()));
    let mut verb_cache: HashMap<&str, bool> = HashMap::new();
    let mut keys = Vec::with_capacity(occs.len());
    let mut clusters: HashMap<String, SenseCluster> = HashMap::new();
    for o in occs {
        let Some(raw) = o.gloss_en.as_deref().map(str::trim).filter(|g| !g.is_empty()) else {
            keys.push(String::new());
            clusters.entry(String::new()).or_default().n += 1;
            continue;
        };
        let code = o.morph.as_deref().unwrap_or("");
        let verb = *verb_cache.entry(code).or_insert_with(|| !code.is_empty() && morph::parse(code, testament).main().pos == "verb");
        let (key, display) = sense_key(raw, verb, &capitals);
        let c = clusters.entry(key.clone()).or_default();
        c.n += 1;
        *c.displays.entry(display).or_default() += 1;
        *c.raws.entry((raw.to_string(), code.to_string())).or_default() += 1;
        keys.push(key);
    }
    (keys, clusters)
}

/// Cleans a localised gloss to its content words (`von Gott.` → `Gott`, `<od> Boga/ jego` → `Boga`).
pub fn clean_local(raw: &str, lang: Lang) -> String {
    content_words(&gloss_words(raw), stop_list(lang)).iter().map(|w| w.text.as_str()).collect::<Vec<_>>().join(" ")
}

/// The lexicon's own gloss, for the meaning that matches it (`love` → `Liebe`): context glosses of
/// verbs are inflected (`liebend`, `liebt`), the lexicon names the word itself.
pub struct LexiconGloss {
    plain: String,
    stem: String,
    local: Option<LText>,
}

impl LexiconGloss {
    pub fn new(gloss_en: Option<&str>, local: Option<LText>) -> Option<LexiconGloss> {
        let first = gloss_en?.split([',', ';']).next()?.trim().to_string();
        let words = content_words(&gloss_words(&first), STOP_EN);
        let plain = words.iter().map(|w| w.text.to_lowercase()).collect::<Vec<_>>().join(" ");
        let stem = words.iter().map(|w| verb_stem(&w.text)).collect::<Vec<_>>().join(" ");
        let local = local
            .filter(|l| !l.fallback)
            .map(|l| LText { text: l.text.split([',', ';']).next().unwrap_or("").trim().to_string(), ..l });
        (!plain.is_empty()).then_some(LexiconGloss { plain, stem, local })
    }

    fn matches(&self, key: &str) -> bool {
        key.to_lowercase() == self.plain || key == self.stem
    }
}

/// Label of a meaning in `lang`: the lexicon gloss for the matching meaning, else the localised
/// display form most of its occurrences carry, else English (flagged).
#[allow(clippy::too_many_arguments)]
fn sense_label(
    bible: &Connection,
    lang: Lang,
    testament: &str,
    number: i64,
    key: &str,
    c: &SenseCluster,
    table: Option<&str>,
    lexicon: Option<&LexiconGloss>,
) -> Result<Option<LText>> {
    let english = c.display();
    if english.is_empty() {
        return Ok(None);
    }
    if lang == Lang::En {
        return Ok(Some(LText { text: english, lang: "en", fallback: false }));
    }
    if let Some(local) = lexicon.filter(|l| l.matches(key)).and_then(|l| l.local.clone()).filter(|l| !l.text.is_empty()) {
        return Ok(Some(local));
    }
    if let Some(table) = table {
        let col = if table == "src_gloss_de" { "gloss_de" } else { "gloss_pl" };
        let sql = format!(
            "SELECT {col} FROM {table} WHERE testament = ?1 AND strong = ?2 AND gloss_en = ?3 AND morph IN (?4, '') ORDER BY morph DESC LIMIT 1"
        );
        let mut stmt = bible.prepare_cached(&sql)?;
        let mut votes: BTreeMap<String, i64> = BTreeMap::new();
        for ((raw, code), n) in &c.raws {
            let local: Option<String> = stmt.query_row(params![testament, number, raw, code], |r| r.get(0)).optional()?;
            if let Some(local) = local {
                let clean = clean_local(&local, lang);
                if !clean.is_empty() {
                    *votes.entry(clean).or_default() += n;
                }
            }
        }
        if let Some(text) = best(&votes) {
            return Ok(Some(LText { text, lang: lang.code(), fallback: false }));
        }
    }
    Ok(Some(LText { text: english, lang: "en", fallback: true }))
}

// --- Renderings per occurrence -----------------------------------------------------------------------

/// Decodes `verse.tokens_json` (ADR 0004; port of `src/core/tokens.ts`): UTF-16 ranges and word ids.
fn decode_tokens(json: &str) -> Vec<(usize, usize, Vec<i64>)> {
    let rows = parse_rows(json);
    let mut out = Vec::with_capacity(rows.len());
    let (mut cursor, mut last) = (0usize, 0i64);
    for row in rows {
        if row.len() < 2 {
            return Vec::new();
        }
        let start = cursor + row[0].max(0) as usize;
        let end = start + row[1].unsigned_abs() as usize;
        let mut words = Vec::new();
        for &v in &row[2..] {
            if v == 0 {
                break;
            }
            last += if v > 0 { v - 1 } else { v };
            words.push(last);
        }
        out.push((start, end, words));
        cursor = end;
    }
    out
}

/// Rows of a `[[1,2,3],[4,5]]` integer array without a general JSON parser (hot path: one verse per
/// occurrence); anything unexpected yields no rows.
fn parse_rows(json: &str) -> Vec<Vec<i64>> {
    let mut rows = Vec::new();
    let mut row: Vec<i64> = Vec::new();
    let (mut depth, mut num, mut neg, mut in_num) = (0u8, 0i64, false, false);
    for b in json.bytes() {
        match b {
            b'0'..=b'9' => {
                num = num * 10 + i64::from(b - b'0');
                in_num = true;
            }
            b'-' if !in_num => neg = true,
            b',' | b']' | b'[' | b' ' | b'\n' => {
                if in_num {
                    row.push(if neg { -num } else { num });
                }
                (num, neg, in_num) = (0, false, false);
                match b {
                    b'[' => {
                        depth += 1;
                        if depth > 2 {
                            return Vec::new();
                        }
                    }
                    b']' => {
                        if depth == 2 {
                            rows.push(std::mem::take(&mut row));
                        }
                        depth = depth.saturating_sub(1);
                    }
                    _ => {}
                }
            }
            _ => return Vec::new(),
        }
    }
    rows
}

/// Rendering of each source word of a verse: the linked tokens as printed, joined by spaces.
pub fn verse_renderings(text: &str, tokens_json: &str) -> HashMap<i64, String> {
    let utf16: Vec<u16> = text.encode_utf16().collect();
    let mut out: HashMap<i64, String> = HashMap::new();
    for (a, b, words) in decode_tokens(tokens_json) {
        if words.is_empty() || a >= b || b > utf16.len() {
            continue;
        }
        let token = String::from_utf16_lossy(&utf16[a..b]);
        let token = token.trim_matches(|c: char| !c.is_alphanumeric()).to_string();
        if token.is_empty() {
            continue;
        }
        for w in words {
            let s = out.entry(w).or_default();
            if !s.split(' ').any(|t| t.to_lowercase() == token.to_lowercase()) {
                if !s.is_empty() {
                    s.push(' ');
                }
                s.push_str(&token);
            }
        }
    }
    out
}

/// UTF-16 ranges of the tokens of a verse linked to any of the source words `ids`.
pub fn linked_ranges(tokens_json: &str, ids: &HashSet<i64>) -> Vec<(usize, usize)> {
    decode_tokens(tokens_json).into_iter().filter(|(a, b, words)| a < b && words.iter().any(|w| ids.contains(w))).map(|(a, b, _)| (a, b)).collect()
}

/// Keyword of a concordance row in a translation (UTF-16 range): the first group of tokens linked to
/// `src_word` that only whitespace separates (`the love` for one source word). The UI used to decode
/// the whole token array of every visible row for this; the row now carries just the range.
pub fn keyword_range(text: &str, tokens_json: &str, src_word: i64) -> Option<(usize, usize)> {
    let utf16: Vec<u16> = text.encode_utf16().collect();
    let mut range: Option<(usize, usize)> = None;
    for (a, b, words) in decode_tokens(tokens_json) {
        if !words.contains(&src_word) {
            continue;
        }
        let (a, b) = (a.min(utf16.len()), b.min(utf16.len()));
        match range {
            None => range = Some((a, b)),
            Some((start, end)) if a <= end || String::from_utf16_lossy(&utf16[end..a]).trim().is_empty() => range = Some((start, b)),
            Some(_) => break,
        }
    }
    range
}

/// Language of a free edition (for dropping its function words from renderings).
pub(crate) fn edition_lang(version: &str) -> Lang {
    match version {
        "LUT1912" | "ELB1905" => Lang::De,
        "PLBG" => Lang::Pl,
        _ => Lang::En,
    }
}

/// Rendering key and display form: the content words of the linked tokens (`of the god` → `god`,
/// `thy god` → `god`); English verbs merge their inflections (`loved`, `loveth` → `lov`).
pub fn rendering_key(linked: &str, lang: Lang, verb: bool) -> (String, String) {
    // Keys ignore case (sentence-initial capitals); the display keeps the printed form (`Gott`).
    let clean = clean_local(linked, lang);
    let display = if clean.is_empty() { linked.to_string() } else { clean };
    let lower = display.to_lowercase();
    let key = if verb && lang == Lang::En { lower.split(' ').map(verb_stem).collect::<Vec<_>>().join(" ") } else { lower };
    (key, display)
}

/// Rendering key of every occurrence and the display forms behind each key.
pub(crate) type Renderings = (Vec<String>, HashMap<String, BTreeMap<String, i64>>);

/// An edition's local verses holding canon verse `?2` (`local_book, local_chapter, local_verse, text,
/// tokens_json`): by their own canon and through `verse_map`, where one local verse spans two canon
/// verses (Luther's Isa 63:19 holds the clause the Hebrew canon numbers 64:1, and links its words).
/// The reverse view finds such links through the full text; without the map the chart missed them.
pub(crate) const VERSES_AT_CANON: &str = "SELECT local_book, local_chapter, local_verse, text, tokens_json FROM verse WHERE version_id = ?1 AND canon_id = ?2
    UNION SELECT v.local_book, v.local_chapter, v.local_verse, v.text, v.tokens_json FROM verse_map m
     JOIN verse v ON v.version_id = m.version_id AND v.local_book = m.local_book AND v.local_chapter = m.local_chapter AND v.local_verse = m.local_verse
    WHERE m.version_id = ?1 AND m.canon_id = ?2
    ORDER BY 1, 2, 3";

/// Source words an edition prints in a neighbouring canon verse: word id → the canon verse holding
/// them. Only the BSB has such words (`bsb_shift`, 1 Kgs 18:33 → 18:34); other editions map whole
/// verses (`verse_map`, [`VERSES_AT_CANON`]).
pub(crate) fn shifted_words(bible: &Connection, version: &str) -> Result<HashMap<i64, i64>> {
    let has: bool = bible.query_row("SELECT count(*) > 0 FROM sqlite_master WHERE type = 'table' AND name = 'bsb_shift'", [], |r| r.get(0))?;
    if version != "BSB" || !has {
        return Ok(HashMap::new());
    }
    let mut stmt = bible.prepare_cached("SELECT src_word_id, canon_id FROM bsb_shift")?;
    let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
    Ok(rows.collect::<std::result::Result<HashMap<_, _>, _>>()?)
}

/// Rendering key of every occurrence (empty: not rendered). A word counts where the edition links
/// it, as in the reverse view: in the verse(s) at its canon or at the canon it was shifted to.
pub(crate) fn rendering_keys(bible: &Connection, occs: &[Occ], version: &str, testament: &str) -> Result<Renderings> {
    let vid = version_id(bible, version)?;
    let lang = edition_lang(version);
    let shifted = shifted_words(bible, version)?;
    let mut verbs: HashMap<&str, bool> = HashMap::new();
    let mut displays: HashMap<String, BTreeMap<String, i64>> = HashMap::new();
    let mut stmt = bible.prepare_cached(VERSES_AT_CANON)?;
    let mut cache: HashMap<i64, HashMap<i64, String>> = HashMap::new();
    let mut keys = Vec::with_capacity(occs.len());
    for o in occs {
        let canon = shifted.get(&o.id).copied().unwrap_or(o.canon_id);
        if !cache.contains_key(&canon) {
            let mut map = HashMap::new();
            let rows = stmt.query_map(params![vid, canon], |r| Ok((r.get::<_, String>(3)?, r.get::<_, String>(4)?)))?;
            for row in rows {
                let (text, tokens) = row?;
                for (k, v) in verse_renderings(&text, &tokens) {
                    map.entry(k).or_insert(v);
                }
            }
            cache.insert(canon, map);
        }
        let Some(linked) = cache[&canon].get(&o.id) else {
            keys.push(String::new());
            continue;
        };
        let code = o.morph.as_deref().unwrap_or("");
        let verb = *verbs.entry(code).or_insert_with(|| !code.is_empty() && morph::parse(code, testament).main().pos == "verb");
        let (key, display) = rendering_key(linked, lang, verb);
        *displays.entry(key.clone()).or_default().entry(display).or_default() += 1;
        keys.push(key);
    }
    Ok((keys, displays))
}

// --- Grammatical form ------------------------------------------------------------------------------

/// Value of one morphology feature (`""` when the code has none).
pub fn form_value(code: Option<&str>, testament: &str, sub: &str) -> String {
    let Some(code) = code.filter(|c| !c.trim().is_empty()) else { return String::new() };
    if sub == "code" {
        return code.to_string();
    }
    let m = morph::parse(code, testament).main();
    let v: Option<String> = match sub {
        "pos" => Some(m.pos.to_string()),
        "stem" => m.stem.map(str::to_string),
        "form" => m.form.map(str::to_string),
        "tense" => m.tense.map(str::to_string),
        "voice" => m.voice.map(str::to_string),
        "mood" => m.mood.map(str::to_string),
        "case" => m.case.map(str::to_string),
        "number" => m.number.map(str::to_string),
        "gender" => m.gender.map(str::to_string),
        "person" => m.person.map(|p| p.to_string()),
        "state" => m.state.map(str::to_string),
        _ => None,
    };
    v.filter(|v| v != "unknown").unwrap_or_default()
}

fn form_keys(occs: &[Occ], testament: &str, sub: &str) -> Result<Vec<String>> {
    if !FORM_DIMS.contains(&sub) {
        return Err(ContentError::Other(format!("unknown form feature {sub}")));
    }
    let mut cache: HashMap<Option<&str>, String> = HashMap::new();
    Ok(occs.iter().map(|o| cache.entry(o.morph.as_deref()).or_insert_with(|| form_value(o.morph.as_deref(), testament, sub)).clone()).collect())
}

// --- Aggregation -----------------------------------------------------------------------------------

/// Counts per key, most frequent first (ties alphabetical).
pub fn count_keys(keys: &[String]) -> Vec<(String, i64)> {
    let mut acc: HashMap<&str, i64> = HashMap::new();
    for k in keys {
        *acc.entry(k.as_str()).or_default() += 1;
    }
    let mut out: Vec<(String, i64)> = acc.into_iter().map(|(k, n)| (k.to_string(), n)).collect();
    out.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    out
}

fn finish(dim: ChartDim, mut slices: Vec<ChartSlice>, selectable: bool) -> WordChart {
    slices.sort_by(|a, b| b.n.cmp(&a.n).then_with(|| a.key.cmp(&b.key)));
    let total = slices.iter().map(|s| s.n).sum();
    let rest = slices.split_off(slices.len().min(MAX_SLICES));
    WordChart { dim, total, slices, more: rest.len() as i64, more_n: rest.iter().map(|s| s.n).sum(), selectable }
}

pub(crate) fn check_version(version: &str) -> Result<()> {
    if version == RNT || RENDERING_VERSIONS.contains(&version) {
        Ok(())
    } else {
        Err(ContentError::Other(format!("no renderings for edition {version}")))
    }
}

pub fn word_chart_in(
    store: &ContentStore,
    testament: &str,
    number: i64,
    dim: ChartDim,
    lang: Lang,
    version: Option<&str>,
    sub: Option<&str>,
) -> Result<WordChart> {
    word_chart_with_in(store, testament, number, &[], dim, lang, version, sub)
}

/// Related words included in a chart (the "Root and related words" checkboxes).
pub const MAX_WITH: usize = 8;

/// Occurrences of `number` and of the included related words, in text order.
pub(crate) fn occurrences_with(bible: &Connection, testament: &str, number: i64, with: &[i64]) -> Result<Vec<Occ>> {
    if with.len() > MAX_WITH {
        return Err(ContentError::Other("too many related words".into()));
    }
    let mut occs = occurrences(bible, testament, number)?;
    let mut seen = HashSet::from([number]);
    for &n in with {
        if seen.insert(n) {
            occs.extend(occurrences(bible, testament, n)?);
        }
    }
    if seen.len() > 1 {
        occs.sort_by_key(|o| (o.canon_id, o.id));
    }
    Ok(occs)
}

/// [`word_chart_in`] over the occurrences of `number` plus the related words `with` (the Racovian
/// NT ignores them: its counts exist per word only).
#[allow(clippy::too_many_arguments)]
pub fn word_chart_with_in(
    store: &ContentStore,
    testament: &str,
    number: i64,
    with: &[i64],
    dim: ChartDim,
    lang: Lang,
    version: Option<&str>,
    sub: Option<&str>,
) -> Result<WordChart> {
    check_testament(testament)?;
    if dim == ChartDim::Rendering {
        let version = version.ok_or_else(|| ContentError::Other("edition missing".into()))?;
        check_version(version)?;
        if version == RNT {
            return rnt_chart(store, testament, number);
        }
    }
    store.with(Db::Bible, |c| {
        let occs = occurrences_with(c, testament, number, with)?;
        match dim {
            ChartDim::Sense => {
                let (_, clusters) = cluster_senses(&occs, testament);
                let table = match lang {
                    Lang::De => Some("src_gloss_de"),
                    Lang::Pl => Some("src_gloss_pl"),
                    Lang::En => None,
                }
                .filter(|t| text::has_table(c, t));
                let gloss_en: Option<String> = c
                    .query_row("SELECT gloss_en FROM strong WHERE testament = ?1 AND number = ?2", params![testament, number], |r| r.get(0))
                    .optional()?
                    .flatten();
                let lexicon = LexiconGloss::new(gloss_en.as_deref(), text::strong_text(c, lang, testament, number)?.0);
                // Label only the slices that are returned.
                let mut ranked: Vec<(&String, &SenseCluster)> = clusters.iter().collect();
                ranked.sort_by(|a, b| b.1.n.cmp(&a.1.n).then_with(|| a.0.cmp(b.0)));
                let mut slices = Vec::with_capacity(ranked.len());
                for (i, (key, cl)) in ranked.into_iter().enumerate() {
                    let (label, variants) = if i < MAX_SLICES {
                        let mut variants: Vec<Count> = cl.raws.iter().fold(BTreeMap::<String, i64>::new(), |mut m, ((raw, _), n)| {
                            *m.entry(raw.clone()).or_default() += n;
                            m
                        })
                        .into_iter()
                        .map(|(key, n)| Count { key, n })
                        .collect();
                        variants.sort_by(|a, b| b.n.cmp(&a.n).then_with(|| a.key.cmp(&b.key)));
                        variants.truncate(MAX_VARIANTS);
                        (sense_label(c, lang, testament, number, key, cl, table, lexicon.as_ref())?, variants)
                    } else {
                        (None, Vec::new())
                    };
                    slices.push(ChartSlice { key: key.clone(), label, n: cl.n, variants });
                }
                disambiguate(&mut slices, &clusters);
                Ok(finish(dim, slices, true))
            }
            ChartDim::Rendering => {
                let version = version.unwrap_or_default();
                let (keys, displays) = rendering_keys(c, &occs, version, testament)?;
                let edition = edition_lang(version).code();
                let slices = count_keys(&keys)
                    .into_iter()
                    .map(|(key, n)| {
                        let label = displays.get(&key).and_then(best).map(|text| LText { text, lang: edition, fallback: false });
                        ChartSlice { key, label, n, variants: Vec::new() }
                    })
                    .collect();
                Ok(finish(dim, slices, true))
            }
            ChartDim::Form => {
                let keys = form_keys(&occs, testament, sub.unwrap_or("case"))?;
                let slices = count_keys(&keys).into_iter().map(|(key, n)| ChartSlice { key, label: None, n, variants: Vec::new() }).collect();
                Ok(finish(dim, slices, true))
            }
            ChartDim::Corpus => {
                let keys: Vec<String> = occs.iter().map(|o| (o.canon_id / 1_000_000).to_string()).collect();
                let slices = count_keys(&keys).into_iter().map(|(key, n)| ChartSlice { key, label: None, n, variants: Vec::new() }).collect();
                Ok(finish(dim, slices, true))
            }
        }
    })
}

/// Two meanings with the same localised label (`God` and `god` both `Gott`) keep the English form
/// in brackets on the less frequent one(s), marked as English so the label does not read as mixed
/// up: `Gott (engl. god)`, `Bóg (ang. god)`.
fn disambiguate(slices: &mut [ChartSlice], clusters: &HashMap<String, SenseCluster>) {
    let mut seen: HashSet<String> = HashSet::new();
    for s in slices.iter_mut() {
        let Some(label) = s.label.as_mut() else { continue };
        if !seen.insert(label.text.to_lowercase()) && label.lang != "en" {
            if let Some(c) = clusters.get(&s.key) {
                let marker = match label.lang {
                    "de" => "engl. ",
                    "pl" => "ang. ",
                    _ => "",
                };
                label.text = format!("{} ({marker}{})", label.text, c.display());
            }
        }
    }
}

/// Racovian NT: word counts from `library.szdb` only, never passages.
fn rnt_chart(store: &ContentStore, testament: &str, number: i64) -> Result<WordChart> {
    let stats: Option<String> = if store.has(Db::Library) {
        store.with(Db::Library, |c| {
            Ok(c.query_row("SELECT stats_json FROM strong_rendering WHERE testament = ?1 AND number = ?2", params![testament, number], |r| r.get(0))
                .optional()?)
        })?
    } else {
        None
    };
    let r = stats.and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok()).and_then(|v| renderings_from_stats(&v, RNT));
    let slices = r
        .map(|r| {
            let listed: i64 = r.items.iter().map(|i| i.n).sum();
            let mut s: Vec<ChartSlice> = r
                .items
                .into_iter()
                .map(|i| ChartSlice { key: i.key, label: None, n: i.n, variants: Vec::new() })
                .collect();
            let unlisted = r.total - listed - r.untranslated;
            if unlisted > 0 {
                s.push(ChartSlice { key: RNT_UNLISTED.into(), label: None, n: unlisted, variants: Vec::new() });
            }
            if r.untranslated > 0 {
                s.push(ChartSlice { key: String::new(), label: None, n: r.untranslated, variants: Vec::new() });
            }
            s
        })
        .unwrap_or_default();
    Ok(finish(ChartDim::Rendering, slices, false))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn word_chart(
    state: State<'_, AppState>,
    testament: String,
    number: i64,
    dim: ChartDim,
    lang: Option<Lang>,
    version: Option<String>,
    sub: Option<String>,
    with: Option<Vec<i64>>,
) -> Result<WordChart> {
    let store = state.store()?;
    blocking(move || {
        let with = with.unwrap_or_default();
        word_chart_with_in(&store, &testament, number, &with, dim, lang.unwrap_or(Lang::En), version.as_deref(), sub.as_deref())
    })
    .await
}

// --- Concordance filter -----------------------------------------------------------------------------

/// Source-word ids of the occurrences selected by `filter`.
pub fn filter_ids(store: &ContentStore, testament: &str, number: i64, filter: &OccFilter) -> Result<HashSet<i64>> {
    if filter.keys.len() > MAX_FILTER_KEYS || filter.ranges.len() > MAX_FILTER_RANGES {
        return Err(ContentError::Other("filter too large".into()));
    }
    let wanted: HashSet<&str> = filter.keys.iter().map(String::as_str).collect();
    store.with(Db::Bible, |c| {
        let occs = occurrences(c, testament, number)?;
        let keys: Vec<String> = match filter.dim.as_str() {
            "sense" => cluster_senses(&occs, testament).0,
            "rendering" => {
                let v = filter.version.as_deref().ok_or_else(|| ContentError::Other("edition missing".into()))?;
                check_version(v)?;
                if v == RNT {
                    return Err(ContentError::Other("no passages for this edition (not aligned)".into()));
                }
                rendering_keys(c, &occs, v, testament)?.0
            }
            "form" => form_keys(&occs, testament, filter.sub.as_deref().unwrap_or("case"))?,
            "corpus" => occs.iter().map(|o| (o.canon_id / 1_000_000).to_string()).collect(),
            "verses" => {
                return Ok(occs.iter().filter(|o| filter.ranges.iter().any(|(a, b)| (*a..=*b).contains(&o.canon_id))).map(|o| o.id).collect());
            }
            d => return Err(ContentError::Other(format!("unknown chart dimension {d}"))),
        };
        Ok(occs.iter().zip(keys.iter()).filter(|(_, k)| wanted.contains(k.as_str())).map(|(o, _)| o.id).collect())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn occ(id: i64, gloss: &str, morph: &str) -> Occ {
        Occ { id, canon_id: 43_001_001, gloss_en: Some(gloss.into()), morph: (!morph.is_empty()).then(|| morph.into()) }
    }

    fn keys_of(glosses: &[(&str, &str)], testament: &str) -> Vec<String> {
        let occs: Vec<Occ> = glosses.iter().enumerate().map(|(i, (g, m))| occ(i as i64, g, m)).collect();
        cluster_senses(&occs, testament).0
    }

    /// The chart counts a word where the edition links it, as the reverse view does (every linked
    /// token of a verse): Luther's Isa 63:19 is mapped to canon 63:19 and 64:1 and links a word of
    /// 64:1; the BSB prints a word of 1 Kgs 18:33 in 18:34 (`bsb_shift`).
    #[test]
    fn renderings_follow_verse_map_and_shifts() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE version (id INTEGER PRIMARY KEY, code TEXT);
             INSERT INTO version VALUES (2, 'LUT1912'), (4, 'BSB');
             CREATE TABLE verse (version_id, local_book, local_chapter, local_verse, canon_id, text, tokens_json);
             CREATE TABLE verse_map (version_id, local_book, local_chapter, local_verse, canon_id, relation);
             CREATE TABLE bsb_shift (src_word_id INTEGER PRIMARY KEY, canon_id INTEGER);
             INSERT INTO verse VALUES (2, 23, 63, 19, 23063019, 'und führest herab', '[[0,3],[1,7,11],[1,5,11]]'),
                                      (2, 23, 64, 1, 23064002, 'daß dein Name', '[[0,3],[1,4],[1,4]]'),
                                      (4, 11, 18, 34, 11018034, 'fill four jars', '[[0,4,31],[1,4],[1,4]]');
             INSERT INTO verse_map VALUES (2, 23, 63, 19, 23063019, '1:n'), (2, 23, 63, 19, 23064001, '1:n'), (2, 23, 64, 1, 23064002, '1:1');
             INSERT INTO bsb_shift VALUES (30, 11018034);",
        )
        .unwrap();
        let at = |id: i64, canon_id: i64| Occ { id, canon_id, gloss_en: None, morph: None };
        // Word 20 (canon 64:1) is linked in Luther's 63:19; word 21 nowhere.
        let lut = rendering_keys(&c, &[at(10, 23_063_019), at(20, 23_064_001), at(21, 23_064_002)], "LUT1912", "OT").unwrap().0;
        assert_eq!(lut, ["führest", "herab", ""]);
        // The reverse view reads the same verse and finds the same rendering, once.
        let reverse = verse_renderings("und führest herab", "[[0,3],[1,7,11],[1,5,11]]");
        assert_eq!(reverse.get(&20).map(|r| rendering_key(r, Lang::De, false).0).as_deref(), Some("herab"));
        let bsb = rendering_keys(&c, &[at(30, 11_018_033)], "BSB", "OT").unwrap().0;
        assert_eq!(bsb, ["fill"]);
        assert!(shifted_words(&c, "LUT1912").unwrap().is_empty(), "shifts are the BSB's own");
    }

    /// Luther 1912, John 3:16 (start), the fixture of `kwic.test.ts`: ids Gott=100, die=101,
    /// Welt=102, geliebt=98.
    #[test]
    fn keyword_range_finds_the_linked_tokens() {
        let text = "Also hat Gott die Welt geliebt, daß er";
        let tokens = "[[0,4],[1,3],[1,4,101],[1,3,2],[1,4,2],[1,7,-4],[2,3],[1,2]]";
        assert_eq!(keyword_range(text, tokens, 102), Some((18, 22)));
        assert_eq!(keyword_range(text, tokens, 98), Some((23, 30)));
        assert_eq!(keyword_range(text, tokens, 5), None);
        assert_eq!(keyword_range(text, "[[1]]", 100), None);
        assert_eq!(keyword_range(text, "", 100), None);
        // Adjacent tokens of the same word join; a later, separated one does not.
        assert_eq!(keyword_range("the love x", "[[0,3,11],[1,4,1]]", 10), Some((0, 8)));
        assert_eq!(keyword_range("love, and love", "[[0,4,11],[2,3],[1,4,2]]", 10), Some((0, 4)));
        // Ranges past the text (a stale token array) are clamped, never sliced out of bounds.
        assert_eq!(keyword_range("ab", "[[0,9,11]]", 10), Some((0, 2)));
    }

    #[test]
    fn god_variants_form_one_sense() {
        let k = keys_of(
            &[("God", "N-NSM"), ("of God", "N-GSM"), ("of God.", "N-GSM"), ("to God;", "N-DSM"), ("God’s", "N-GSM"), ("[the] God", "N-NSM"), ("Of God", "N-GSM")],
            "NT",
        );
        assert!(k.iter().all(|x| x == "God"), "{k:?}");
    }

    #[test]
    fn lexical_capitals_keep_senses_apart() {
        // `god` (a pagan deity) and `gods` stay apart from `God`; `Spirit` from `spirit`.
        let k = keys_of(&[("God", ""), ("of God", ""), ("a god", ""), ("gods", "")], "NT");
        assert_eq!(k, ["God", "God", "god", "gods"]);
        let k = keys_of(&[("Spirit", ""), ("of [the] Spirit", ""), ("spirit,", ""), ("a spirit", "")], "NT");
        assert_eq!(k, ["Spirit", "Spirit", "spirit", "spirit"]);
    }

    #[test]
    fn sentence_initial_capital_is_merged() {
        let k = keys_of(&[("love", "N-ASF"), ("Love", "N-NSF"), ("of love.", "N-GSF"), ("[Let] love [be]", "N-NSF")], "NT");
        assert!(k.iter().all(|x| x == "love"), "{k:?}");
    }

    #[test]
    fn hebrew_morphemes_and_supplied_words() {
        let k = keys_of(&[("God/ your", "HNcmpc/Sp2ms"), ("<the>/ God", "HTd/Ncmpa"), ("[the] God of", "HNcmpc"), ("O God/ my", "HNcmpc/Sp1cs"), ("to/ gods", "HR/Ncmpa")], "OT");
        assert_eq!(k, ["God", "God", "God", "God", "gods"]);
    }

    #[test]
    fn verbs_merge_inflections() {
        let k = keys_of(&[("loving", "V-PAP-NSM"), ("loved", "V-AAI-3S"), ("You will love", "V-FAI-2S"), ("we may love", "V-PAS-1P"), ("loves", "V-PAI-3S")], "NT");
        assert!(k.iter().all(|x| x == "lov"), "{k:?}");
        assert_eq!(verb_stem("believing"), verb_stem("believed"));
        assert_eq!(verb_stem("stopped"), "stop");
    }

    #[test]
    fn display_and_localised_cleaning() {
        let occs = vec![occ(1, "of God", ""), occ(2, "God", ""), occ(3, "God,", ""), occ(4, "to God", "")];
        let (_, cl) = cluster_senses(&occs, "NT");
        assert_eq!(cl["God"].display(), "God");
        assert_eq!(cl["God"].n, 4);
        assert_eq!(clean_local("von Gott.", Lang::De), "Gott");
        assert_eq!(clean_local("<od> Boga/ jego", Lang::Pl), "Boga");
        assert_eq!(clean_local("[Bóg]", Lang::Pl), "Bóg");
        assert_eq!(clean_local("[ist] Gott,", Lang::De), "Gott");
    }

    #[test]
    fn function_word_glosses_keep_their_words() {
        // A word glossed only by function words still gets a sense.
        let k = keys_of(&[("not", ""), ("and", ""), ("[is]", "")], "NT");
        assert_eq!(k, ["not", "and", "is"]);
    }

    #[test]
    fn token_rows_parse_like_json() {
        let json = "[[0,4],[1,3],[1,4,357685,0,100],[2,-3,6,-2]]";
        let fast = parse_rows(json);
        let slow: Vec<Vec<i64>> = serde_json::from_str(json).unwrap();
        assert_eq!(fast, slow);
        assert!(parse_rows("[[1,\"x\"]]").is_empty());
    }

    #[test]
    fn renderings_from_tokens() {
        // "Also hat Gott": token 3 ("Gott") linked to word 357684.
        let m = verse_renderings("Also hat Gott die Welt", "[[0,4],[1,3],[1,4,357685,0,100],[1,3],[1,4]]");
        assert_eq!(m.get(&357684).map(String::as_str), Some("Gott"));
        assert_eq!(m.len(), 1);
    }

    #[test]
    fn renderings_drop_function_words() {
        let key = |s: &str, lang: Lang| rendering_key(s, lang, false).0;
        assert_eq!(key("of the god", Lang::En), "god");
        assert_eq!(key("thy god", Lang::En), "god");
        assert_eq!(key("which god", Lang::En), "god");
        assert_eq!(key("charity", Lang::En), "charity");
        assert_eq!(rendering_key("Gottes", Lang::De, false), ("gottes".to_string(), "Gottes".to_string()));
        assert_eq!(key("der", Lang::De), "der");
        assert_eq!(key("bogów", Lang::Pl), "bogów");
        assert_eq!(rendering_key("loveth", Lang::En, true), ("lov".to_string(), "loveth".to_string()));
        assert_eq!(rendering_key("hast loved", Lang::En, true).0, "lov");
        assert_eq!(rendering_key("shalt love", Lang::En, true).0, "lov");
    }

    #[test]
    fn lexicon_gloss_names_the_matching_meaning() {
        let de = |t: &str| Some(LText { text: t.into(), lang: "de", fallback: false });
        let love = LexiconGloss::new(Some("to love"), de("lieben, gern haben")).unwrap();
        assert!(love.matches("lov"));
        assert_eq!(love.local.as_ref().unwrap().text, "lieben");
        let god = LexiconGloss::new(Some("God"), de("Gott")).unwrap();
        assert!(god.matches("God") && !god.matches("gods"));
        assert!(LexiconGloss::new(Some("God"), Some(LText { text: "God".into(), lang: "en", fallback: true })).unwrap().local.is_none());
    }

    #[test]
    fn more_and_not_stay_when_they_are_the_word() {
        let k = keys_of(&[("more [things]", ""), ("not", ""), ("more than God", "")], "NT");
        assert_eq!(k, ["more", "not", "God"]);
    }

    #[test]
    fn equal_local_labels_are_told_apart() {
        let occs = vec![occ(1, "of God", ""), occ(2, "God", ""), occ(3, "a god", "")];
        let (_, clusters) = cluster_senses(&occs, "NT");
        let de = |t: &str| Some(LText { text: t.into(), lang: "de", fallback: false });
        let mut slices = vec![
            ChartSlice { key: "God".into(), label: de("Gott"), n: 2, variants: vec![] },
            ChartSlice { key: "god".into(), label: de("Gott"), n: 1, variants: vec![] },
        ];
        disambiguate(&mut slices, &clusters);
        assert_eq!(slices[0].label.as_ref().unwrap().text, "Gott");
        assert_eq!(slices[1].label.as_ref().unwrap().text, "Gott (engl. god)");
        let pl = |t: &str| Some(LText { text: t.into(), lang: "pl", fallback: false });
        let mut slices = vec![
            ChartSlice { key: "God".into(), label: pl("Bóg"), n: 2, variants: vec![] },
            ChartSlice { key: "god".into(), label: pl("Bóg"), n: 1, variants: vec![] },
        ];
        disambiguate(&mut slices, &clusters);
        assert_eq!(slices[1].label.as_ref().unwrap().text, "Bóg (ang. god)");
    }

    #[test]
    fn counting_and_form_values() {
        let keys: Vec<String> = ["b", "a", "b", ""].iter().map(|s| s.to_string()).collect();
        assert_eq!(count_keys(&keys), vec![("b".into(), 2), ("".into(), 1), ("a".into(), 1)]);
        assert_eq!(form_value(Some("N-GSM"), "NT", "case"), "genitive");
        assert_eq!(form_value(Some("N-GSM"), "NT", "number"), "singular");
        assert_eq!(form_value(Some("N-GSM"), "NT", "code"), "N-GSM");
        assert_eq!(form_value(None, "NT", "case"), "");
    }

    #[test]
    fn slices_are_bounded() {
        let slices: Vec<ChartSlice> = (0..100).map(|i| ChartSlice { key: format!("k{i:03}"), label: None, n: 100 - i, variants: Vec::new() }).collect();
        let c = finish(ChartDim::Sense, slices, true);
        assert_eq!(c.slices.len(), MAX_SLICES);
        assert_eq!(c.more, 40);
        assert_eq!(c.total, (1..=100).sum::<i64>());
        assert_eq!(c.slices.iter().map(|s| s.n).sum::<i64>() + c.more_n, c.total);
    }
}

#[cfg(all(test, has_material))]
mod content_tests {
    use std::time::Instant;

    use super::*;
    use crate::content::locate_content_dir;

    fn store() -> Option<ContentStore> {
        let dir = locate_content_dir(None)?;
        Some(ContentStore::open(&dir).expect("open content package"))
    }

    #[test]
    fn theos_senses_and_renderings() {
        let Some(store) = store() else { return };
        let c = word_chart_in(&store, "NT", 2316, ChartDim::Sense, Lang::De, None, None).unwrap();
        let top = &c.slices[0];
        assert_eq!(top.key, "God");
        assert!(top.n * 10 > c.total * 9, "God {} of {}", top.n, c.total);
        assert_eq!(top.label.as_ref().map(|l| (l.text.as_str(), l.fallback)), Some(("Gott", false)));
        assert!(c.slices.iter().any(|s| s.key == "gods"));
        let r = word_chart_in(&store, "NT", 2316, ChartDim::Rendering, Lang::De, Some("LUT1912"), None).unwrap();
        assert_eq!(r.total, c.total);
        assert!(r.slices.iter().take(2).any(|s| s.key == "gott"), "{:?}", &r.slices[..3]);
        let rnt = word_chart_in(&store, "NT", 2316, ChartDim::Rendering, Lang::De, Some("RNT1630"), None).unwrap();
        assert!(!rnt.selectable, "the Racovian NT has counts only, no passages");
        assert!(word_chart_in(&store, "NT", 2316, ChartDim::Rendering, Lang::De, Some("XYZ"), None).is_err());
    }

    #[test]
    fn filters_match_slices() {
        let Some(store) = store() else { return };
        let c = word_chart_in(&store, "NT", 26, ChartDim::Form, Lang::En, None, Some("case")).unwrap();
        let gen = c.slices.iter().find(|s| s.key == "genitive").unwrap();
        let f = OccFilter { dim: "form".into(), keys: vec!["genitive".into()], version: None, sub: Some("case".into()), ranges: vec![] };
        assert_eq!(filter_ids(&store, "NT", 26, &f).unwrap().len() as i64, gen.n);
        let books = word_chart_in(&store, "NT", 26, ChartDim::Corpus, Lang::En, None, None).unwrap();
        assert_eq!(books.total, c.total);
        let john = books.slices.iter().find(|s| s.key == "43").unwrap();
        let f = OccFilter { dim: "corpus".into(), keys: vec!["43".into()], version: None, sub: None, ranges: vec![] };
        assert_eq!(filter_ids(&store, "NT", 26, &f).unwrap().len() as i64, john.n);
        let f = OccFilter { dim: "verses".into(), keys: vec![], version: None, sub: None, ranges: vec![(43_013_035, 43_013_035)] };
        assert_eq!(filter_ids(&store, "NT", 26, &f).unwrap().len(), 1);
        let f = OccFilter { dim: "rendering".into(), keys: vec!["x".into()], version: Some("RNT1630".into()), sub: None, ranges: vec![] };
        assert!(filter_ids(&store, "NT", 26, &f).is_err());
    }

    /// Every dimension of θεός and אֱלֹהִים is large and answers in time (a load-tolerant bound;
    /// the D5 budget of 300 ms is gated by `budget::tests::budget_word_charts`).
    #[test]
    fn theos_elohim_charts_are_large_and_answer() {
        let Some(store) = store() else { return };
        for (t, n) in [("NT", 2316), ("OT", 430)] {
            for (dim, version, sub) in [
                (ChartDim::Sense, None, None),
                (ChartDim::Rendering, Some("LUT1912"), None),
                (ChartDim::Form, None, Some("case")),
                (ChartDim::Corpus, None, None),
            ] {
                let _ = word_chart_in(&store, t, n, dim, Lang::De, version, sub).unwrap();
                let start = Instant::now();
                let c = word_chart_in(&store, t, n, dim, Lang::De, version, sub).unwrap();
                let ms = start.elapsed().as_millis();
                eprintln!("{t}{n} {dim:?}: {} slices, {ms} ms", c.slices.len());
                assert!(c.total > 1000);
                assert!((ms as f64) < 1500.0 * crate::budget::timing_scale(), "{t}{n} {dim:?} took {ms} ms");
            }
        }
    }
}
