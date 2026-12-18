//! Translation variants (Logos "Übersetzungs-Varianten") around the rendering donut:
//!
//! - [`variant_sources_in`]: the reverse view of one rendering. Which source lemmas does an edition
//!   render with the same word (`ging` → περιπατέω, ἀναβαίνω, πορεύομαι …)? Candidate verses come
//!   from the edition's full-text index, the linked source words from `verse.tokens_json`.
//! - [`variant_verses_in`]: the verses behind one or more rendering slices, a page at a time, with
//!   the rendered tokens marked.
//! - [`related_in`]: root and related words from the derivation lines of Strong's lexicon
//!   (`from G303 and the base of G939`).
//! - [`septuagint_in`]: Hebrew words a Greek lemma stands for in the Septuagint. The LXX text is not
//!   lemmatised, so this is a verse statistic: LXX verses with a form the NT uses for the lemma,
//!   and the Hebrew lemmas of the same verses ranked by Dice association. LXX verses keep their own
//!   numbering (Psalms one off, Jeremiah reordered); `verse_map` leads to the Hebrew verses.
//!
//! Free editions only; every result is bounded (counts, short labels, at most one page of verses).
//! The commands run off the main thread (`spawn_blocking`); hover and paging repeat the same
//! lookups, so recent results are kept in small caches.

use std::collections::{BTreeSet, HashMap, HashSet, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use tauri::State;

use super::chart::{self, check_version, edition_lang, occurrences_with, rendering_key, rendering_keys, verse_renderings, MAX_WITH};
use super::check_testament;
use super::morph;
use super::text::{LText, Lang, WordText};
use crate::commands::bible::version_id;
use crate::commands::search::{index_fold, Fold};
use crate::content::{ContentError, ContentStore, Db, Result};
use crate::AppState;

/// Source lemmas listed per rendering; the rest is summed.
const MAX_SOURCES: usize = 12;
/// Candidate verses read for one reverse lookup (a function word would otherwise read the Bible).
const MAX_CANDIDATES: usize = 6000;
/// Verses per page of the variant verse list.
const MAX_VERSE_PAGE: i64 = 100;
/// Related words listed.
const MAX_RELATED: usize = 40;
/// A derivation source with more derived words than this is a prefix (κατά, ἐκ), not a root.
const MAX_ROOT_CHILDREN: usize = 60;
/// Septuagint: NT forms searched, LXX verses read, Hebrew lemmas listed.
const MAX_FORMS: usize = 60;
const MAX_LXX_VERSES: usize = 4000;
const MAX_LXX_ITEMS: usize = 10;
/// Rendering keys per verse-list request (the "other" slice joins all small renderings).
const MAX_KEYS: usize = 5000;

fn bad(msg: &str) -> ContentError {
    ContentError::Other(msg.into())
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| ContentError::Other(e.to_string()))?
}

/// The loaded content package, as part of a cache key (a reopened package is a new generation).
pub(crate) fn store_id(store: &ContentStore) -> u64 {
    store.generation
}

/// Most recently used results, at most `cap` (linear scan: the caches are small).
pub(crate) struct Recent<K, V> {
    cap: usize,
    items: VecDeque<(K, V)>,
}

impl<K: PartialEq, V: Clone> Recent<K, V> {
    pub(crate) const fn new(cap: usize) -> Self {
        Recent { cap, items: VecDeque::new() }
    }

    fn get(&mut self, k: &K) -> Option<V> {
        let i = self.items.iter().position(|(x, _)| x == k)?;
        let e = self.items.remove(i)?;
        let v = e.1.clone();
        self.items.push_front(e);
        Some(v)
    }

    fn put(&mut self, k: K, v: V) {
        self.items.retain(|(x, _)| x != &k);
        self.items.push_front((k, v));
        self.items.truncate(self.cap);
    }
}

pub(crate) fn cached<K: PartialEq, V: Clone>(cache: &Mutex<Recent<K, V>>, k: K, make: impl FnOnce() -> Result<V>) -> Result<V> {
    if let Some(v) = cache.lock().unwrap_or_else(|e| e.into_inner()).get(&k) {
        return Ok(v);
    }
    let v = make()?;
    cache.lock().unwrap_or_else(|e| e.into_inner()).put(k, v.clone());
    Ok(v)
}

/// A lexicon word with its label in the interface language.
#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LemmaRef {
    pub testament: String,
    pub number: i64,
    pub lemma: Option<String>,
    pub translit: Option<String>,
    pub gloss: Option<LText>,
}

fn lemma_ref(c: &Connection, words: &mut WordText<'_>, testament: &str, number: i64) -> Result<LemmaRef> {
    let (lemma, translit): (Option<String>, Option<String>) = c
        .prepare_cached("SELECT lemma, translit FROM strong WHERE testament = ?1 AND number = ?2")?
        .query_row(params![testament, number], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?
        .unwrap_or((None, None));
    let gloss = words.strong_gloss(testament, number)?.map(|g| LText { text: first_gloss(&g.text), ..g });
    Ok(LemmaRef { testament: testament.to_string(), number, lemma, translit, gloss })
}

/// First two items of a lexicon gloss (`hinabgehen, herabkommen, herabsteigen` → `hinabgehen, herabkommen`).
fn first_gloss(text: &str) -> String {
    let parts: Vec<&str> = text.split([',', ';']).map(str::trim).filter(|s| !s.is_empty()).take(2).collect();
    parts.join(", ")
}

fn free_edition(version: &str) -> Result<()> {
    check_version(version)?;
    if version == "RNT1630" {
        return Err(bad("no passages for this edition (not aligned)"));
    }
    Ok(())
}

fn canon_range(testament: &str) -> (i64, i64) {
    if testament == "NT" {
        (40_000_000, 66_999_999)
    } else {
        (1_000_000, 39_999_999)
    }
}

// --- Reverse view of one rendering ---------------------------------------------------------------

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct VariantSource {
    #[serde(flatten)]
    pub word: LemmaRef,
    pub n: i64,
}

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct VariantSources {
    pub version: String,
    pub key: String,
    /// Occurrences of the rendering (in this testament) linked to a source word.
    pub total: i64,
    pub items: Vec<VariantSource>,
    /// Further lemmas and their occurrences.
    pub more: i64,
    pub more_n: i64,
    /// Candidate verses were cut at the limit (very frequent word): counts are a lower bound.
    pub partial: bool,
    pub ms: u64,
}

/// FTS expression for the words of a rendering key: all words, English as prefixes (verb stems:
/// `lov` must find `loved`, `carry` must find `carried`). Words are NFC-normalised like the index;
/// one-letter pieces (`LORD's` → `s`) are left out when longer words remain. A two-letter English
/// word is the word itself or the stem of a four-letter `-ed` form ([`chart::verb_stem`]:
/// `fled` → `fl`), so both are searched exactly (`in`* would read the whole Bible).
fn key_expr(key: &str, version: &str) -> Option<String> {
    use unicode_normalization::UnicodeNormalization;
    let fold = if version == "PLBG" { Fold::BiblePl } else { Fold::Bible };
    let english = edition_lang(version) == Lang::En;
    let key: String = key.nfc().collect();
    let words: Vec<&str> = key.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect();
    let long = words.iter().any(|w| w.chars().count() > 1);
    let terms: Vec<String> = words
        .into_iter()
        .filter(|w| !long || w.chars().count() > 1)
        .map(|w| {
            let f = index_fold(w, fold);
            if english && f.chars().count() > 2 {
                let stem = if f.chars().count() > 3 { f.strip_suffix('y').unwrap_or(&f).to_string() } else { f };
                format!("\"{stem}\"*")
            } else if english && f.chars().count() == 2 {
                format!("(\"{f}\" OR \"{f}ed\")")
            } else {
                format!("\"{f}\"")
            }
        })
        .collect();
    (!terms.is_empty() && terms.len() <= 8).then(|| format!("text_norm : ({})", terms.join(" AND ")))
}

type SourceKey = (u64, String, String, String, Lang);
/// testament, strong, morphology, text witness of a source word.
type SourceRow = (String, Option<i64>, Option<String>, Option<String>);
static SOURCES: Mutex<Recent<SourceKey, VariantSources>> = Mutex::new(Recent::new(256));

/// [`variant_sources_in`] through the cache of recent lookups.
pub fn variant_sources_cached(store: &ContentStore, testament: &str, version: &str, key: &str, lang: Lang) -> Result<VariantSources> {
    let k = (store_id(store), testament.to_string(), version.to_string(), key.trim().to_string(), lang);
    cached(&SOURCES, k, || variant_sources_in(store, testament, version, key, lang))
}

pub fn variant_sources_in(store: &ContentStore, testament: &str, version: &str, key: &str, lang: Lang) -> Result<VariantSources> {
    let t0 = Instant::now();
    check_testament(testament)?;
    free_edition(version)?;
    let key = key.trim();
    if key.is_empty() || key.len() > 120 {
        return Err(bad("no rendering"));
    }
    let expr = key_expr(key, version).ok_or_else(|| bad("no rendering"))?;
    let elang = edition_lang(version);
    let english = elang == Lang::En;
    let (lo, hi) = canon_range(testament);
    let table = format!("fts_bible_{}", version.to_lowercase());
    store.with(Db::Bible, |c| {
        let vid = version_id(c, version)?;
        // Source words whose rendering may have this key (verb flag decided below).
        let mut candidates: Vec<(i64, bool, bool)> = Vec::new();
        let mut seen: HashSet<i64> = HashSet::new();
        let mut partial = false;
        {
            let mut stmt = c.prepare(&format!(
                "SELECT v.text, v.tokens_json FROM {table} CROSS JOIN verse v ON v.rowid = {table}.rowid
                  WHERE {table} MATCH ?1 AND v.version_id = ?2 AND v.canon_id BETWEEN ?3 AND ?4"
            ))?;
            let mut rows = stmt.query(params![expr, vid, lo, hi])?;
            let mut read = 0usize;
            while let Some(r) = rows.next()? {
                read += 1;
                if read > MAX_CANDIDATES {
                    partial = true;
                    break;
                }
                let text: String = r.get(0)?;
                let tokens: String = r.get(1)?;
                for (wid, linked) in verse_renderings(&text, &tokens) {
                    let plain = rendering_key(&linked, elang, false).0 == key;
                    let verb = english && rendering_key(&linked, elang, true).0 == key;
                    if (plain || verb) && seen.insert(wid) {
                        candidates.push((wid, plain, verb));
                    }
                }
            }
        }
        let mut counts: HashMap<i64, i64> = HashMap::new();
        let mut verbs: HashMap<String, bool> = HashMap::new();
        let mut stmt = c.prepare_cached("SELECT testament, strong, morph, text_witness FROM src_word WHERE id = ?1")?;
        for (wid, plain, verb_match) in candidates {
            let row: Option<SourceRow> =
                stmt.query_row([wid], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).optional()?;
            let Some((t, Some(strong), code, witness)) = row else { continue };
            // As the chart's `text_witness LIKE '%K%'` (case-insensitive: `N(k)O` counts).
            if t != testament || (t == "NT" && !witness.as_deref().unwrap_or("").contains(['K', 'k'])) {
                continue;
            }
            let code = code.unwrap_or_default();
            let is_verb = *verbs.entry(code.clone()).or_insert_with(|| !code.is_empty() && morph::parse(&code, testament).main().pos == "verb");
            // English verbs are keyed by stem, everything else by the plain form (as in the chart).
            let matched = if english && is_verb { verb_match } else { plain };
            if matched {
                *counts.entry(strong).or_default() += 1;
            }
        }
        let mut ranked: Vec<(i64, i64)> = counts.into_iter().collect();
        ranked.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        let total = ranked.iter().map(|r| r.1).sum();
        let rest = ranked.split_off(ranked.len().min(MAX_SOURCES));
        let mut words = WordText::new(c, lang);
        let mut items = Vec::with_capacity(ranked.len());
        for (number, n) in ranked {
            items.push(VariantSource { word: lemma_ref(c, &mut words, testament, number)?, n });
        }
        Ok(VariantSources {
            version: version.to_string(),
            key: key.to_string(),
            total,
            items,
            more: rest.len() as i64,
            more_n: rest.iter().map(|r| r.1).sum(),
            partial,
            ms: t0.elapsed().as_millis() as u64,
        })
    })
}

#[tauri::command]
pub async fn word_variant_sources(state: State<'_, AppState>, testament: String, version: String, key: String, lang: Option<Lang>) -> Result<VariantSources> {
    let store = state.store()?;
    blocking(move || variant_sources_cached(&store, &testament, &version, &key, lang.unwrap_or(Lang::En))).await
}

// --- Verses behind a rendering --------------------------------------------------------------------

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct VariantVerse {
    pub canon_id: i64,
    /// Passage in the edition's numbering.
    pub book: i64,
    pub chapter: i64,
    pub verse: i64,
    pub text: String,
    /// Rendered tokens in UTF-16 units.
    pub marks: Vec<(usize, usize)>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct VariantVerses {
    /// Occurrences rendered with the chosen keys, and all occurrences of the word(s).
    pub n: i64,
    pub total: i64,
    /// Verses with such an occurrence.
    pub verses: i64,
    pub offset: i64,
    pub rows: Vec<VariantVerse>,
}

#[allow(clippy::too_many_arguments)]
pub fn variant_verses_in(
    store: &ContentStore,
    testament: &str,
    number: i64,
    with: &[i64],
    version: &str,
    keys: &[String],
    offset: i64,
    limit: i64,
) -> Result<VariantVerses> {
    check_testament(testament)?;
    free_edition(version)?;
    if keys.is_empty() || keys.len() > MAX_KEYS || with.len() > MAX_WITH {
        return Err(bad("filter too large"));
    }
    let wanted: HashSet<&str> = keys.iter().map(String::as_str).collect();
    let (offset, limit) = (offset.max(0), limit.clamp(1, MAX_VERSE_PAGE));
    let occs = keyed_occurrences(store, testament, number, with, version)?;
    store.with(Db::Bible, |c| {
        // Matching source words per verse, in text order.
        let mut by_verse: Vec<(i64, HashSet<i64>)> = Vec::new();
        let mut n = 0i64;
        for (canon_id, id, k) in occs.iter() {
            if !wanted.contains(k.as_str()) {
                continue;
            }
            n += 1;
            match by_verse.last_mut() {
                Some((canon, ids)) if canon == canon_id => {
                    ids.insert(*id);
                }
                _ => by_verse.push((*canon_id, HashSet::from([*id]))),
            }
        }
        let vid = version_id(c, version)?;
        let mut stmt = c.prepare_cached(chart::VERSES_AT_CANON)?;
        let mut rows = Vec::new();
        for (canon, ids) in by_verse.iter().skip(offset as usize).take(limit as usize) {
            let verses = stmt
                .query_map(params![vid, canon], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?, r.get::<_, String>(3)?, r.get::<_, String>(4)?)))?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            // Of several local verses (versification), the one carrying the words.
            let mut best: Option<VariantVerse> = None;
            for (book, chapter, verse, text, tokens) in verses {
                let marks = chart::linked_ranges(&tokens, ids);
                if best.as_ref().is_none_or(|b| b.marks.is_empty() && !marks.is_empty()) {
                    best = Some(VariantVerse { canon_id: *canon, book, chapter, verse, text, marks });
                }
            }
            rows.push(best.unwrap_or(VariantVerse {
                canon_id: *canon,
                book: canon / 1_000_000,
                chapter: canon / 1_000 % 1_000,
                verse: canon % 1_000,
                text: String::new(),
                marks: Vec::new(),
            }));
        }
        Ok(VariantVerses { n, total: occs.len() as i64, verses: by_verse.len() as i64, offset, rows })
    })
}

/// Occurrences of the word(s) as (verse, source word, rendering key), in text order.
type Keyed = Arc<Vec<(i64, i64, String)>>;
type KeyedKey = (u64, String, i64, Vec<i64>, String);
static KEYED: Mutex<Recent<KeyedKey, Keyed>> = Mutex::new(Recent::new(16));

/// The rendering key of every occurrence (the expensive part of a verse list), cached so that
/// paging and switching slices do not recompute it. The verse is the one holding the word in the
/// edition (a shifted word sits in its neighbour, [`chart::shifted_words`]).
fn keyed_occurrences(store: &ContentStore, testament: &str, number: i64, with: &[i64], version: &str) -> Result<Keyed> {
    let mut with = with.to_vec();
    with.sort_unstable();
    with.dedup();
    let k = (store_id(store), testament.to_string(), number, with.clone(), version.to_string());
    cached(&KEYED, k, || {
        store.with(Db::Bible, |c| {
            let occs = occurrences_with(c, testament, number, &with)?;
            let (rkeys, _) = rendering_keys(c, &occs, version, testament)?;
            let shifted = chart::shifted_words(c, version)?;
            Ok(Arc::new(occs.iter().zip(rkeys).map(|(o, k)| (shifted.get(&o.id).copied().unwrap_or(o.canon_id), o.id, k)).collect()))
        })
    })
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn word_variant_verses(
    state: State<'_, AppState>,
    testament: String,
    number: i64,
    with: Option<Vec<i64>>,
    version: String,
    keys: Vec<String>,
    offset: i64,
    limit: i64,
) -> Result<VariantVerses> {
    let store = state.store()?;
    blocking(move || variant_verses_in(&store, &testament, number, &with.unwrap_or_default(), &version, &keys, offset, limit)).await
}

// --- Root and related words -----------------------------------------------------------------------

#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
pub enum Relation {
    /// The word is formed from it (`from G303 and the base of G939`).
    Source,
    /// Formed from the word.
    Derived,
    /// Shares a root with the word.
    Sibling,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RelatedWord {
    #[serde(flatten)]
    pub word: LemmaRef,
    pub relation: Relation,
    /// Occurrences in the source text.
    pub n: i64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RelatedWords {
    /// Roots shared with the siblings.
    pub roots: Vec<i64>,
    pub items: Vec<RelatedWord>,
    pub more: i64,
}

/// Strong numbers of `testament` cited in a definition (`G939`, `H3381`), without the word itself.
pub fn cited_numbers(def: &str, testament: &str, own: i64) -> BTreeSet<i64> {
    let prefix = if testament == "NT" { b'G' } else { b'H' };
    let b = def.as_bytes();
    let mut out = BTreeSet::new();
    let mut i = 0;
    while i < b.len() {
        if b[i] == prefix && (i == 0 || !b[i - 1].is_ascii_alphanumeric()) {
            let mut j = i + 1;
            while j < b.len() && b[j].is_ascii_digit() && j - i <= 5 {
                j += 1;
            }
            if j > i + 1 && (j == b.len() || !b[j].is_ascii_alphanumeric()) {
                if let Ok(n) = def[i + 1..j].parse::<i64>() {
                    if n != own && n > 0 {
                        out.insert(n);
                    }
                }
            }
            i = j;
        } else {
            i += 1;
        }
    }
    out
}

/// Related words from the derivation graph `parents` (word → cited sources).
pub fn relate(number: i64, parents: &HashMap<i64, BTreeSet<i64>>) -> (Vec<i64>, Vec<(i64, Relation)>) {
    let mut children: HashMap<i64, Vec<i64>> = HashMap::new();
    for (&m, ps) in parents {
        for &p in ps {
            children.entry(p).or_default().push(m);
        }
    }
    for v in children.values_mut() {
        v.sort_unstable();
    }
    let none = Vec::new();
    let own = parents.get(&number).cloned().unwrap_or_default();
    // A word without sources is a root itself: its derived words are the family.
    let roots: Vec<i64> = own.iter().copied().filter(|p| children.get(p).map_or(0, Vec::len) <= MAX_ROOT_CHILDREN).collect();
    let mut out: Vec<(i64, Relation)> = Vec::new();
    let mut seen = HashSet::from([number]);
    for &p in &own {
        if seen.insert(p) {
            out.push((p, Relation::Source));
        }
    }
    for &d in children.get(&number).unwrap_or(&none) {
        if seen.insert(d) {
            out.push((d, Relation::Derived));
        }
    }
    for r in &roots {
        for &s in children.get(r).unwrap_or(&none) {
            if seen.insert(s) {
                out.push((s, Relation::Sibling));
            }
        }
    }
    (roots, out)
}

type Parents = Arc<HashMap<i64, BTreeSet<i64>>>;
static PARENTS: Mutex<Recent<(u64, String), Parents>> = Mutex::new(Recent::new(4));

/// The derivation graph of a testament (word → cited sources), parsed once per content package.
fn parents(store: &ContentStore, testament: &str) -> Result<Parents> {
    cached(&PARENTS, (store_id(store), testament.to_string()), || {
        store.with(Db::Bible, |c| {
            let mut stmt = c.prepare("SELECT number, def_en FROM strong WHERE testament = ?1 AND def_en IS NOT NULL")?;
            let mut parents: HashMap<i64, BTreeSet<i64>> = HashMap::new();
            let mut rows = stmt.query([testament])?;
            while let Some(r) = rows.next()? {
                let n: i64 = r.get(0)?;
                let def: String = r.get(1)?;
                let cited = cited_numbers(&def, testament, n);
                if !cited.is_empty() {
                    parents.insert(n, cited);
                }
            }
            Ok(Arc::new(parents))
        })
    })
}

pub fn related_in(store: &ContentStore, testament: &str, number: i64, lang: Lang) -> Result<RelatedWords> {
    check_testament(testament)?;
    let (roots, related) = relate(number, &*parents(store, testament)?);
    let ids: Vec<i64> = related.iter().map(|r| r.0).collect();
    let counts = occurrence_counts(store, testament, &ids)?;
    let mut ranked: Vec<(i64, Relation, i64)> = related.into_iter().map(|(id, rel)| (id, rel, counts.get(&id).copied().unwrap_or(0))).collect();
    // Sources first, then by frequency; words that never occur go last.
    ranked.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| b.2.cmp(&a.2)).then_with(|| a.0.cmp(&b.0)));
    let more = ranked.len().saturating_sub(MAX_RELATED) as i64;
    ranked.truncate(MAX_RELATED);
    store.with(Db::Bible, |c| {
        let mut words = WordText::new(c, lang);
        let mut items = Vec::with_capacity(ranked.len());
        for (id, relation, n) in ranked {
            items.push(RelatedWord { word: lemma_ref(c, &mut words, testament, id)?, relation, n });
        }
        Ok(RelatedWords { roots: roots.clone(), items, more })
    })
}

/// Occurrences per Strong number (`ws_book_count`; zero without the study index).
pub(crate) fn occurrence_counts(store: &ContentStore, testament: &str, ids: &[i64]) -> Result<HashMap<i64, i64>> {
    if ids.is_empty() || !store.has(Db::Studio) {
        return Ok(HashMap::new());
    }
    store.with(Db::Studio, |s| {
        let mut stmt = s.prepare_cached("SELECT coalesce(sum(n), 0) FROM ws_book_count WHERE testament = ?1 AND strong = ?2")?;
        let mut out = HashMap::new();
        for &id in ids {
            out.insert(id, stmt.query_row(params![testament, id], |r| r.get(0))?);
        }
        Ok(out)
    })
}

#[tauri::command]
pub async fn word_related(state: State<'_, AppState>, testament: String, number: i64, lang: Option<Lang>) -> Result<RelatedWords> {
    let store = state.store()?;
    blocking(move || related_in(&store, &testament, number, lang.unwrap_or(Lang::En))).await
}

// --- Septuagint correspondence --------------------------------------------------------------------

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LxxItem {
    #[serde(flatten)]
    pub word: LemmaRef,
    /// LXX verses with the Greek word whose Hebrew text has this lemma.
    pub n: i64,
    /// Dice association (0–1) between the two verse sets.
    pub score: f64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Septuagint {
    /// False: no LXX in the content or not a Greek word.
    pub available: bool,
    /// Distinct NT forms searched, LXX verses found.
    pub forms: i64,
    pub verses: i64,
    /// More LXX verses than the read limit (very frequent word): the statistic covers `limit` of them.
    pub partial: bool,
    pub limit: i64,
    pub items: Vec<LxxItem>,
    pub ms: u64,
}

/// Greek form as one FTS term: letters only, accents and breathings removed (the NT text may use
/// other accent code points, e.g. oxia, than the LXX; the tokenizer drops the accents of the LXX
/// side), final sigma kept as the tokenizer keeps it.
fn greek_term(surface: &str) -> Option<String> {
    use unicode_normalization::UnicodeNormalization;
    let w: String = surface
        .nfd()
        .filter(|c| !unicode_normalization::char::is_combining_mark(*c))
        .filter(|c| c.is_alphabetic())
        .collect::<String>()
        .nfc()
        .collect();
    (w.chars().count() >= 2).then(|| format!("\"{w}\""))
}

/// Dice coefficient of two sets with `both` common members.
pub fn dice(both: i64, a: i64, b: i64) -> f64 {
    if a + b == 0 {
        0.0
    } else {
        2.0 * both as f64 / (a + b) as f64
    }
}

pub fn septuagint_in(store: &ContentStore, testament: &str, number: i64, lang: Lang) -> Result<Septuagint> {
    let t0 = Instant::now();
    check_testament(testament)?;
    let empty = |forms| Septuagint { available: false, forms, verses: 0, partial: false, limit: MAX_LXX_VERSES as i64, items: Vec::new(), ms: t0.elapsed().as_millis() as u64 };
    if testament != "NT" || !store.has(Db::LxxGrc) || !store.has(Db::Studio) {
        return Ok(empty(0));
    }
    // Forms the NT uses for the lemma, most frequent first.
    let forms: Vec<String> = store.with(Db::Bible, |c| {
        let mut stmt = c.prepare_cached(
            "SELECT surface, count(*) AS n FROM src_word WHERE testament = 'NT' AND strong = ?1 GROUP BY surface ORDER BY n DESC, surface",
        )?;
        let rows = stmt.query_map([number], |r| r.get::<_, String>(0))?;
        let mut seen = HashSet::new();
        let mut out = Vec::new();
        for s in rows {
            if let Some(t) = greek_term(&s?) {
                if seen.insert(t.clone()) && out.len() < MAX_FORMS {
                    out.push(t);
                }
            }
        }
        Ok(out)
    })?;
    if forms.is_empty() {
        return Ok(empty(0));
    }
    // Both columns: the LXX package fills `text` (the tokenizer folds case and accents) and may
    // leave `text_norm` empty.
    let expr = format!("({})", forms.join(" OR "));
    let map = lxx_map(store)?;
    let (read, canons): (usize, BTreeSet<i64>) = store.with(Db::LxxGrc, |c| {
        let vid = version_id(c, "M_LXXG")?;
        let mut stmt = c.prepare(
            // CROSS JOIN keeps the index hits as the outer loop (else SQLite walks all verses).
            "SELECT v.local_book, v.local_chapter, v.local_verse, v.canon_id FROM fts_bible_m_lxxg f CROSS JOIN verse v ON v.rowid = f.rowid
              WHERE fts_bible_m_lxxg MATCH ?1 AND v.version_id = ?2 LIMIT ?3",
        )?;
        // One row beyond the limit tells whether verses were left out.
        let rows = stmt.query_map(params![expr, vid, MAX_LXX_VERSES as i64 + 1], |r| Ok(((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?), r.get::<_, i64>(3)?)))?;
        let mut read = 0;
        let mut out = BTreeSet::new();
        for row in rows {
            let (local, canon) = row?;
            read += 1;
            if read > MAX_LXX_VERSES {
                break;
            }
            // The Hebrew verse(s) of the LXX verse; Hebrew canon only (no additions).
            let mapped = map.get(&local).map_or_else(|| vec![canon], Clone::clone);
            out.extend(mapped.into_iter().filter(|id| (1_000_000..=39_999_999).contains(id)));
        }
        Ok((read, out))
    })?;
    let hits = canons.len() as i64;
    // Hebrew lemmas per LXX verse.
    let mut co: HashMap<i64, i64> = HashMap::new();
    store.with(Db::Bible, |c| {
        let mut stmt = c.prepare_cached("SELECT DISTINCT strong FROM src_word WHERE canon_id = ?1 AND testament = 'OT' AND strong IS NOT NULL")?;
        for canon in &canons {
            for s in stmt.query_map([canon], |r| r.get::<_, i64>(0))? {
                *co.entry(s?).or_default() += 1;
            }
        }
        Ok(())
    })?;
    let mut top: Vec<(i64, i64)> = co.into_iter().filter(|(_, n)| *n >= 2).collect();
    top.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    top.truncate(40);
    let ids: Vec<i64> = top.iter().map(|t| t.0).collect();
    // Occurrences stand in for verses (a word rarely occurs twice in a verse).
    let df = occurrence_counts(store, "OT", &ids)?;
    let mut scored: Vec<(i64, i64, f64)> = top.into_iter().map(|(id, n)| (id, n, dice(n, hits, df.get(&id).copied().unwrap_or(n).max(n)))).collect();
    scored.sort_by(|a, b| b.2.total_cmp(&a.2).then_with(|| a.0.cmp(&b.0)));
    // Only clear correspondences: at least a fifth of the best association.
    let floor = scored.first().map_or(1.0, |t| (t.2 * 0.2).max(0.04));
    scored.retain(|t| t.2 >= floor);
    scored.truncate(MAX_LXX_ITEMS);
    let items = store.with(Db::Bible, |c| {
        let mut words = WordText::new(c, lang);
        let mut out = Vec::with_capacity(scored.len());
        for (id, n, score) in &scored {
            out.push(LxxItem { word: lemma_ref(c, &mut words, "OT", *id)?, n: *n, score: (score * 1000.0).round() / 1000.0 });
        }
        Ok(out)
    })?;
    let partial = read > MAX_LXX_VERSES;
    Ok(Septuagint { available: true, forms: forms.len() as i64, verses: hits, partial, limit: MAX_LXX_VERSES as i64, items, ms: t0.elapsed().as_millis() as u64 })
}

/// LXX verse (its own numbering) → Hebrew canon ids, from the package's `verse_map`.
type LxxMap = Arc<HashMap<(i64, i64, i64), Vec<i64>>>;
static LXX_MAP: Mutex<Recent<u64, LxxMap>> = Mutex::new(Recent::new(2));

fn lxx_map(store: &ContentStore) -> Result<LxxMap> {
    cached(&LXX_MAP, store_id(store), || {
        store.with(Db::LxxGrc, |c| {
            // Older packages without `verse_map`: the stored canon ids are used as they are.
            let has_map: bool = c.query_row("SELECT count(*) > 0 FROM sqlite_master WHERE type = 'table' AND name = 'verse_map'", [], |r| r.get(0))?;
            if !has_map {
                return Ok(Arc::new(HashMap::new()));
            }
            let vid = version_id(c, "M_LXXG")?;
            let mut stmt = c.prepare("SELECT local_book, local_chapter, local_verse, canon_id FROM verse_map WHERE version_id = ?1")?;
            let mut map: HashMap<(i64, i64, i64), Vec<i64>> = HashMap::new();
            for r in stmt.query_map([vid], |r| Ok(((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?), r.get::<_, i64>(3)?)))? {
                let (local, canon) = r?;
                map.entry(local).or_default().push(canon);
            }
            Ok(Arc::new(map))
        })
    })
}

#[tauri::command]
pub async fn word_septuagint(state: State<'_, AppState>, testament: String, number: i64, lang: Option<Lang>) -> Result<Septuagint> {
    let store = state.store()?;
    blocking(move || septuagint_in(&store, &testament, number, lang.unwrap_or(Lang::En))).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cited_numbers_from_derivations() {
        let def = "(AS)\n\nfrom G303 and the base of G939; to go up\n:--arise (cf. G4782) G12a xG5";
        assert_eq!(cited_numbers(def, "NT", 305).into_iter().collect::<Vec<_>>(), vec![303, 939, 4782]);
        assert_eq!(cited_numbers("plural of H433; (H430)", "OT", 430).into_iter().collect::<Vec<_>>(), vec![433]);
        assert!(cited_numbers("from G2597", "OT", 1).is_empty());
    }

    #[test]
    fn recent_keeps_the_latest() {
        let mut r: Recent<i32, i32> = Recent::new(2);
        r.put(1, 10);
        r.put(2, 20);
        assert_eq!(r.get(&1), Some(10));
        r.put(3, 30);
        // 2 was the least recently used.
        assert_eq!(r.get(&2), None);
        assert_eq!((r.get(&1), r.get(&3)), (Some(10), Some(30)));
    }

    #[test]
    fn family_by_shared_root() {
        // 939 = base (root), 2596 = prefix hub with many children, 305/2597/1684 share the root.
        let mut parents: HashMap<i64, BTreeSet<i64>> = HashMap::new();
        parents.insert(305, BTreeSet::from([303, 939]));
        parents.insert(2597, BTreeSet::from([2596, 939]));
        parents.insert(1684, BTreeSet::from([1722, 939]));
        parents.insert(4782, BTreeSet::from([4862, 2597]));
        for i in 0..70 {
            parents.insert(10_000 + i, BTreeSet::from([2596]));
        }
        let (roots, rel) = relate(2597, &parents);
        assert_eq!(roots, vec![939]);
        assert_eq!(rel[0], (939, Relation::Source));
        assert_eq!(rel[1], (2596, Relation::Source));
        assert!(rel.contains(&(4782, Relation::Derived)));
        assert!(rel.contains(&(305, Relation::Sibling)) && rel.contains(&(1684, Relation::Sibling)));
        // The prefix hub's 70 children are not siblings.
        assert!(!rel.iter().any(|r| r.0 >= 10_000));
        // A root word: its derived words only.
        let (roots, rel) = relate(939, &parents);
        assert!(roots.is_empty());
        assert_eq!(rel.len(), 3);
        assert!(rel.iter().all(|r| r.1 == Relation::Derived));
    }

    #[test]
    fn fts_expressions_are_quoted() {
        assert_eq!(key_expr("herabgekommen", "ELB1905").unwrap(), "text_norm : (\"herabgekommen\")");
        assert_eq!(key_expr("stieg über", "LUT1912").unwrap(), "text_norm : (\"stieg\" AND \"ueber\")");
        assert_eq!(key_expr("lov", "KJV").unwrap(), "text_norm : (\"lov\"*)");
        assert_eq!(key_expr("carry", "KJV").unwrap(), "text_norm : (\"carr\"*)");
        assert_eq!(key_expr("zstąpił", "PLBG").unwrap(), "text_norm : (\"zstąpil\")");
        assert!(key_expr("\"*)", "KJV").is_none());
        // One-letter pieces drop out; short English words are exact, not prefixes.
        assert_eq!(key_expr("LORD's", "KJV").unwrap(), "text_norm : (\"lord\"*)");
        assert_eq!(key_expr("in", "KJV").unwrap(), "text_norm : ((\"in\" OR \"ined\"))");
        // Two-letter verb stems come from four-letter -ed forms only.
        assert_eq!(chart::verb_stem("fled"), "fl");
        assert_eq!(key_expr("fl down", "KJV").unwrap(), "text_norm : ((\"fl\" OR \"fled\") AND \"down\"*)");
        for w in ["goeth", "going", "goes", "gone", "doeth", "doing", "does", "done", "been", "being"] {
            assert!(chart::verb_stem(w).chars().count() > 2, "{w}");
        }
        assert_eq!(key_expr("w", "PLBG").unwrap(), "text_norm : (\"w\")");
        // Decomposed input (a + combining diaeresis) is the same key as the composed one.
        assert_eq!(key_expr("u\u{308}ber", "LUT1912"), key_expr("über", "LUT1912"));
        assert_eq!(greek_term("κατέβη,").as_deref(), Some("\"κατεβη\""));
        // Oxia (U+1F71) and tonos (U+03AC) give the same term; final sigma stays.
        assert_eq!(greek_term("καταβ\u{1F71}ς"), greek_term("καταβ\u{03AC}ς"));
        assert_eq!(greek_term("ἀναβὰς").as_deref(), Some("\"αναβας\""));
        assert!(greek_term("ὁ").is_none());
        assert!((dice(10, 20, 30) - 0.4).abs() < 1e-9);
        assert_eq!(first_gloss("hinabgehen, herabkommen, herabsteigen"), "hinabgehen, herabkommen");
    }
}

#[cfg(all(test, has_material))]
mod content_tests {
    use super::*;
    use crate::content::locate_content_dir;

    fn store() -> Option<ContentStore> {
        let dir = locate_content_dir(None)?;
        Some(ContentStore::open(&dir).expect("open content package"))
    }

    /// The rendering chart and the reverse view of its renderings agree in every rendering edition:
    /// a rendering's reverse view counts the word exactly as often as the chart's slice.
    #[test]
    fn reverse_view_matches_chart() {
        let Some(store) = store() else { return };
        // καταβαίνω (NT) and יָרַד (OT, many renderings).
        for (testament, number) in [("NT", 2597), ("OT", 3381)] {
            for version in chart::RENDERING_VERSIONS {
                let chart = chart::word_chart_in(&store, testament, number, chart::ChartDim::Rendering, Lang::De, Some(version), None).unwrap();
                for s in chart.slices.iter().filter(|s| !s.key.is_empty()).take(4) {
                    let r = variant_sources_in(&store, testament, version, &s.key, Lang::De).unwrap();
                    eprintln!("{testament}{number} {version} {} ({}): {} ms, {} lemmas{}", s.key, s.n, r.ms, r.items.len() as i64 + r.more, if r.partial { ", partial" } else { "" });
                    let own = r.items.iter().find(|i| i.word.number == number).map_or(0, |i| i.n);
                    if !r.partial {
                        assert_eq!(own, s.n, "{testament}{number} {version} {}", s.key);
                    }
                    assert!((r.ms as f64) < 1500.0 * crate::budget::timing_scale(), "{version} {} took {} ms", s.key, r.ms);
                }
            }
        }
        // KJV verb stems: "went" is many lemmas.
        let r = variant_sources_in(&store, "NT", "KJV", "went", Lang::En).unwrap();
        eprintln!("went: {} ms, {} lemmas", r.ms, r.items.len() + r.more as usize);
        assert!(r.items.len() >= 3);
        assert!(variant_sources_in(&store, "NT", "RNT1630", "x", Lang::De).is_err());
    }

    #[test]
    fn verses_and_related_and_lxx() {
        let Some(store) = store() else { return };
        let chart = chart::word_chart_in(&store, "NT", 2597, chart::ChartDim::Rendering, Lang::De, Some("ELB1905"), None).unwrap();
        // The largest rendered slice (the "not rendered" slice has nothing to mark).
        let top = chart.slices.iter().find(|s| !s.key.is_empty()).unwrap();
        let v = variant_verses_in(&store, "NT", 2597, &[], "ELB1905", std::slice::from_ref(&top.key), 0, 20).unwrap();
        assert_eq!(v.n, top.n);
        assert_eq!(v.total, chart.total);
        assert!(v.rows.iter().all(|r| !r.marks.is_empty()), "every verse marks the rendering");
        assert!(variant_verses_in(&store, "NT", 2597, &[], "RNT1630", std::slice::from_ref(&top.key), 0, 20).is_err());
        // Including ἀναβαίνω (G305) adds its occurrences.
        let both = chart::word_chart_with_in(&store, "NT", 2597, &[305], chart::ChartDim::Rendering, Lang::De, Some("ELB1905"), None).unwrap();
        let up = chart::word_chart_in(&store, "NT", 305, chart::ChartDim::Rendering, Lang::De, Some("ELB1905"), None).unwrap();
        assert_eq!(both.total, chart.total + up.total);

        let rel = related_in(&store, "NT", 2597, Lang::De).unwrap();
        eprintln!("related: {:?}", rel.items.iter().map(|i| (i.word.lemma.clone(), i.relation, i.n)).collect::<Vec<_>>());
        assert!(rel.roots.contains(&939));
        assert!(rel.items.iter().any(|i| i.word.number == 305 && i.relation == Relation::Sibling));

        // First call opens the LXX package (key derivation); the second is the steady state.
        let _ = septuagint_in(&store, "NT", 2597, Lang::De).unwrap();
        let lxx = septuagint_in(&store, "NT", 2597, Lang::De).unwrap();
        eprintln!("lxx: {} ms, {} verses, {:?}", lxx.ms, lxx.verses, lxx.items.iter().map(|i| (i.word.lemma.clone(), i.n, i.score)).collect::<Vec<_>>());
        if lxx.available {
            // יָרַד (H3381) "to go down" leads.
            assert_eq!(lxx.items.first().map(|i| i.word.number), Some(3381));
            assert!((lxx.ms as f64) < 1500.0 * crate::budget::timing_scale(), "LXX took {} ms", lxx.ms);
        }
        let rel_ms = Instant::now();
        let _ = related_in(&store, "NT", 2597, Lang::De).unwrap();
        eprintln!("related: {} ms", rel_ms.elapsed().as_millis());
        assert!(!septuagint_in(&store, "OT", 3381, Lang::De).unwrap().available);
        // The "other" slice of a word with many renderings sends all their keys.
        let many: Vec<String> = (0..1500).map(|i| format!("k{i}")).chain([top.key.clone()]).collect();
        assert_eq!(variant_verses_in(&store, "NT", 2597, &[], "ELB1905", &many, 0, 5).unwrap().n, top.n);
    }

    /// LXX verses keep the LXX numbering; `verse_map` leads to the Hebrew verse: LXX Ps 22:1
    /// "Κύριος ποιμαίνει με" is Hebrew Ps 23:1. The per-verse Hebrew lookup uses an index.
    #[test]
    fn lxx_versification_and_index() {
        let Some(store) = store() else { return };
        if store.has(Db::LxxGrc) {
            let text: String = store
                .with(Db::LxxGrc, |c| {
                    let vid = version_id(c, "M_LXXG")?;
                    Ok(c.query_row("SELECT text FROM verse WHERE version_id = ?1 AND local_book = 19 AND local_chapter = 22 AND local_verse = 1", [vid], |r| r.get(0))?)
                })
                .unwrap();
            assert!(text.contains("ποιμαίνει"), "{text}");
            assert_eq!(lxx_map(&store).unwrap().get(&(19, 22, 1)), Some(&vec![19_023_001]));
        }
        let plan: Vec<String> = store
            .with(Db::Bible, |c| {
                let mut stmt = c.prepare("EXPLAIN QUERY PLAN SELECT DISTINCT strong FROM src_word WHERE canon_id = ?1 AND testament = 'OT' AND strong IS NOT NULL")?;
                let rows = stmt.query_map([19023001], |r| r.get::<_, String>(3))?;
                Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
            })
            .unwrap();
        eprintln!("src_word plan: {plan:?}");
        assert!(plan.iter().any(|p| p.contains("INDEX")), "{plan:?}");
    }
}
