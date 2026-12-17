//! Vocabulary and parsing trainer (FEATURES N13; storage in `user::trainer`).
//!
//! - **Deck words** ([`deck_words_in`]): the lemmas of a deck source — a frequency band of a
//!   testament, a canon range, a verse list or the looked-up words — with lexicon form,
//!   transliteration, gloss in the UI language and frequency. Counted like the word list
//!   (`commands::wordlist`): every source word with a Strong number, the NT on the Textus Receptus.
//!   At most [`MAX_DECK_WORDS`] per deck, most frequent first.
//! - **Parsing items** ([`parse_items`]): random inflected forms from real verses of the tagged
//!   text (STEPBible TAGNT/TAHOT, CC BY, the grammar search's index), each with the parse to give
//!   (Greek tense/voice/mood/case/number/person/gender, Hebrew stem/conjugation/person/gender/
//!   number/state), the original verse with the word marked and the verse in a free edition of
//!   the UI language (ELB 1905 or Luther 1912, BSB or KJV, Gdańsk Bible). At most
//!   [`MAX_PARSE_ITEMS`] per request.
//!
//! Only free data is read (lexicon, tagged source text, free editions); no protected text, no
//! dossier or lexicon notes. Every result is bounded.
//!
//! User commands store decks, card states and results (undoable; practice coalesces per day) and
//! record looked-up words (not undoable, like the history).

use std::collections::{BTreeMap, BTreeSet, HashMap};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use crate::commands::bible::version_id;
use crate::commands::grammar::index::{self, Feats, Index, IN_TR, NO_MORPH};
use crate::commands::grammar::segs_of;
use crate::commands::search::Seg;
use crate::commands::undo::{emit_change, undoable, Change};
use crate::commands::wordlist::{self, WordListEntry, WordListRequest};
use crate::commands::wordstudy::text::{has_table, lang_of, LText, Lang, WordText};
use crate::content::{ContentError, ContentStore, Db, Result};
use crate::guard::policy::FREE_VERSIONS;
use crate::user::trainer::{self, Deck, DeckSpec, ResetScope, TrainerState, VocabCard, MAX_LOOKUPS};
use crate::user::undo::Act;
use crate::user::UserStore;
use crate::AppState;

/// Most words of one deck.
pub const MAX_DECK_WORDS: usize = 2_000;
/// Most parsing items per request.
pub const MAX_PARSE_ITEMS: u32 = 20;
/// Most lemmas a parsing request may be restricted to (a deck).
pub const MAX_PARSE_STRONGS: usize = MAX_DECK_WORDS;
/// Most canon ranges of a parsing request.
pub const MAX_PARSE_RANGES: usize = 50;
const NT_RANGE: (i64, i64) = (40_000_000, 66_999_999);
const OT_RANGE: (i64, i64) = (1_000_000, 39_999_999);
const AREA: &str = "trainer";

// ---------------------------------------------------------------------------------------------
// Deck words

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DeckWords {
    /// Most frequent first (looked-up words: newest first).
    pub words: Vec<WordListEntry>,
    /// The source had more than [`MAX_DECK_WORDS`] lemmas.
    pub truncated: bool,
}

/// Lemma counts of a deck source: (testament, strong, count in the source, first canon id).
fn source_counts(bible: &Connection, spec: &DeckSpec, lookups: &[(String, i64)]) -> Result<Vec<(String, i64, i64, i64)>> {
    Ok(match spec {
        DeckSpec::Frequency { testament, .. } => {
            let (from, to) = if testament == "OT" { OT_RANGE } else { NT_RANGE };
            wordlist::range_counts(bible, from, to)?.0
        }
        DeckSpec::Range { canon_from, canon_to, .. } => wordlist::range_counts(bible, *canon_from, *canon_to)?.0,
        DeckSpec::Verses { ranges, .. } => {
            let mut merged: HashMap<(String, i64), (i64, i64)> = HashMap::new();
            for [from, to] in ranges {
                for (t, n, count, first) in wordlist::range_counts(bible, *from, *to)?.0 {
                    let e = merged.entry((t, n)).or_insert((0, first));
                    e.0 += count;
                    e.1 = e.1.min(first);
                }
            }
            merged.into_iter().map(|((t, n), (count, first))| (t, n, count, first)).collect()
        }
        // Newest first: the order is kept through `first` (0, 1, 2 …) and the equal counts.
        DeckSpec::Lookups => lookups.iter().take(MAX_LOOKUPS).enumerate().map(|(i, (t, n))| (t.clone(), *n, 1, i as i64)).collect(),
    })
}

fn filters(spec: &DeckSpec, lang: &str) -> WordListRequest {
    let (min_total, max_total) = match spec {
        DeckSpec::Frequency { min_total, max_total, .. } => (Some(*min_total), *max_total),
        DeckSpec::Range { min_total, .. } | DeckSpec::Verses { min_total, .. } => (*min_total, None),
        DeckSpec::Lookups => (None, None),
    };
    WordListRequest { canon_from: NT_RANGE.0, canon_to: NT_RANGE.1, min_total, max_total, min_count: None, lang: Some(lang.into()) }
}

/// The words of a deck from the open connections (`studio` with the word-study totals if present).
pub fn deck_words(bible: &Connection, studio: Option<&Connection>, spec: &DeckSpec, lookups: &[(String, i64)], lang: &str) -> Result<DeckWords> {
    spec.validate().map_err(|e| ContentError::Other(e.to_string()))?;
    let counts = source_counts(bible, spec, lookups)?;
    let keys: Vec<(String, i64)> = counts.iter().map(|r| (r.0.clone(), r.1)).collect();
    let totals = match studio {
        Some(s) if has_table(s, "ws_book_count") => wordlist::totals_indexed(s, &keys)?,
        _ => wordlist::totals_counted(bible, &keys)?,
    };
    let words: i64 = counts.iter().map(|r| r.2).sum();
    let mut list = wordlist::assemble(bible, lang_of(lang), &filters(spec, lang), counts, words, &totals)?;
    if matches!(spec, DeckSpec::Lookups) {
        list.entries.sort_by_key(|e| e.first);
        for e in &mut list.entries {
            e.count = e.total;
            e.first = 0;
        }
    }
    let truncated = list.truncated || list.entries.len() > MAX_DECK_WORDS;
    list.entries.truncate(MAX_DECK_WORDS);
    Ok(DeckWords { words: list.entries, truncated })
}

pub fn deck_words_in(store: &ContentStore, spec: &DeckSpec, lookups: &[(String, i64)], lang: &str) -> Result<DeckWords> {
    let studio = store.has(Db::Studio);
    store.with(Db::Bible, |bible| {
        if studio {
            store.with(Db::Studio, |s| deck_words(bible, Some(s), spec, lookups, lang))
        } else {
            deck_words(bible, None, spec, lookups, lang)
        }
    })
}

// ---------------------------------------------------------------------------------------------
// Parsing items

#[derive(Deserialize, Debug, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct ParseRequest {
    pub testament: String,
    /// Categories to draw from (`user::trainer::CATEGORIES`); empty = all of the testament.
    #[serde(default)]
    pub categories: Vec<String>,
    /// Only forms of these lemmas (a deck); empty = all.
    #[serde(default)]
    pub strongs: Vec<u32>,
    /// Only forms in these canon ranges; empty = the whole testament.
    #[serde(default)]
    pub ranges: Vec<[i64; 2]>,
    /// Only lemmas occurring at least this often in the testament (easier, frequent words).
    #[serde(default)]
    pub min_total: Option<u32>,
    pub count: u32,
    /// Seed of the random choice (the same seed draws the same items).
    pub seed: u64,
    #[serde(default)]
    pub lang: Option<String>,
}

/// A free edition's verse shown with the item.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VerseText {
    pub version: String,
    pub text: String,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ParseItem {
    pub canon_id: i64,
    pub testament: String,
    pub strong: u32,
    /// The inflected form as it stands in the verse.
    pub surface: String,
    pub lemma: Option<String>,
    pub translit: Option<String>,
    pub gloss: Option<LText>,
    pub category: String,
    pub pos: String,
    /// The dimensions to give, in order (`stem`, `form`, `tense`, `voice`, `mood`, `case`, …).
    pub dims: Vec<String>,
    /// The correct value of each asked dimension.
    pub answer: BTreeMap<String, String>,
    /// The original verse (tagged text), the form marked.
    pub segs: Vec<Seg>,
    pub translation: Option<VerseText>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ParseSet {
    pub items: Vec<ParseItem>,
    /// Category → dimension → the values that occur (the choices offered).
    pub choices: BTreeMap<String, BTreeMap<String, Vec<String>>>,
    /// Forms that matched the filters.
    pub candidates: u32,
}

const D_STEM: usize = 1;
const D_FORM: usize = 2;
const D_TENSE: usize = 3;
const D_VOICE: usize = 4;
const D_MOOD: usize = 5;
const D_CASE: usize = 6;
const D_NUMBER: usize = 7;
const D_GENDER: usize = 8;
const D_PERSON: usize = 9;
const D_STATE: usize = 10;

/// Parsing category of a decoded form, if it is drilled.
pub fn category_of(testament: &str, f: &Feats) -> Option<&'static str> {
    let pos = f[0]?;
    if testament == "OT" {
        return match pos {
            "verb" => Some("verb"),
            "noun" => Some("noun"),
            "adjective" => Some("adjective"),
            _ => None,
        };
    }
    match pos {
        "verb" => Some(match f[D_MOOD] {
            Some("participle") => "participle",
            Some("infinitive") => "infinitive",
            _ => "verb",
        }),
        "noun" => Some("noun"),
        "adjective" => Some("adjective"),
        "article" => Some("pronoun"),
        p if p.ends_with("pronoun") => Some("pronoun"),
        _ => None,
    }
}

/// Dimensions asked for a category (those without a value in a form are left out).
pub fn category_dims(testament: &str, category: &str) -> &'static [usize] {
    match (testament, category) {
        ("OT", "verb") => &[D_STEM, D_FORM, D_PERSON, D_GENDER, D_NUMBER],
        ("OT", _) => &[D_GENDER, D_NUMBER, D_STATE],
        (_, "verb") => &[D_TENSE, D_VOICE, D_MOOD, D_PERSON, D_NUMBER],
        (_, "participle") => &[D_TENSE, D_VOICE, D_CASE, D_NUMBER, D_GENDER],
        (_, "infinitive") => &[D_TENSE, D_VOICE],
        _ => &[D_CASE, D_NUMBER, D_GENDER],
    }
}

fn asked(testament: &str, category: &str, f: &Feats) -> Vec<usize> {
    category_dims(testament, category).iter().copied().filter(|d| f[*d].is_some()).collect()
}

/// SplitMix64: small, seeded, the same on every platform.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
}

pub fn validate_parse(req: &ParseRequest) -> Result<()> {
    let ok = matches!(req.testament.as_str(), "OT" | "NT")
        && (1..=MAX_PARSE_ITEMS).contains(&req.count)
        && req.categories.len() <= trainer::CATEGORIES.len()
        && req.categories.iter().all(|c| trainer::CATEGORIES.contains(&c.as_str()))
        && req.strongs.len() <= MAX_PARSE_STRONGS
        && req.ranges.len() <= MAX_PARSE_RANGES
        && req.ranges.iter().all(|[a, b]| a <= b);
    if ok {
        Ok(())
    } else {
        Err(ContentError::Other("invalid trainer request".into()))
    }
}

/// Values per dimension of every drilled category of the index.
fn choices(ix: &Index) -> BTreeMap<String, BTreeMap<String, Vec<String>>> {
    let mut acc: BTreeMap<&str, BTreeMap<&str, BTreeSet<&str>>> = BTreeMap::new();
    for f in &ix.morphs {
        let Some(cat) = category_of(ix.testament, f) else { continue };
        for d in category_dims(ix.testament, cat) {
            if let Some(v) = f[*d] {
                acc.entry(cat).or_default().entry(index::DIMS[*d]).or_default().insert(v);
            }
        }
    }
    acc.into_iter()
        .map(|(c, dims)| (c.to_string(), dims.into_iter().map(|(d, vals)| (d.to_string(), vals.into_iter().map(str::to_string).collect())).collect()))
        .collect()
}

fn basis(testament: &str) -> u8 {
    if testament == "NT" { IN_TR } else { index::IN_NA | IN_TR }
}

/// Draws up to `req.count` forms (verse index, word index) that match the request.
pub fn draw(ix: &Index, req: &ParseRequest) -> (Vec<(usize, usize, &'static str)>, u32) {
    let basis = basis(ix.testament);
    let cats: Vec<&str> = if req.categories.is_empty() { trainer::CATEGORIES.to_vec() } else { req.categories.iter().map(String::as_str).collect() };
    // Per morphology id: the category if drilled, else none (decided once per code).
    let morph_cat: Vec<Option<&'static str>> = ix
        .morphs
        .iter()
        .map(|f| category_of(ix.testament, f).filter(|c| cats.contains(c) && asked(ix.testament, c, f).len() >= 2))
        .collect();
    let only: std::collections::HashSet<u32> = req.strongs.iter().copied().collect();
    let freq: HashMap<u32, u32> = match req.min_total {
        Some(m) if m > 1 => {
            let mut f: HashMap<u32, u32> = HashMap::new();
            for w in ix.words.iter().filter(|w| w.flags & basis != 0 && w.strong != 0) {
                *f.entry(w.strong).or_default() += 1;
            }
            f
        }
        _ => HashMap::new(),
    };
    let min = req.min_total.unwrap_or(0);
    let in_ranges = |canon: u32| req.ranges.is_empty() || req.ranges.iter().any(|[a, b]| (*a..=*b).contains(&i64::from(canon)));
    let mut found: Vec<(usize, usize, &'static str)> = Vec::new();
    for (vi, (canon, start, end)) in ix.verses.iter().enumerate() {
        if !in_ranges(*canon) {
            continue;
        }
        for wi in *start..*end {
            let w = &ix.words[wi as usize];
            if w.strong == 0 || w.morph == NO_MORPH || w.flags & basis == 0 {
                continue;
            }
            let Some(cat) = morph_cat[usize::from(w.morph)] else { continue };
            if (!only.is_empty() && !only.contains(&w.strong)) || (min > 1 && freq.get(&w.strong).copied().unwrap_or(0) < min) {
                continue;
            }
            found.push((vi, wi as usize, cat));
        }
    }
    let total = found.len() as u32;
    // Partial Fisher–Yates: the first `count` places get random distinct forms.
    let mut rng = Rng(req.seed);
    let take = (req.count as usize).min(found.len());
    for i in 0..take {
        let j = i + rng.below(found.len() - i);
        found.swap(i, j);
    }
    found.truncate(take);
    (found, total)
}

/// The free edition shown with the items for a UI language (first one present).
pub fn translation_versions(lang: Lang) -> &'static [&'static str] {
    match lang {
        Lang::De => &["ELB1905", "LUT1912"],
        Lang::Pl => &["PLBG"],
        Lang::En => &["BSB", "KJV"],
    }
}

fn translation(bible: &Connection, lang: Lang, canon: i64) -> Result<Option<VerseText>> {
    for v in translation_versions(lang).iter().filter(|v| FREE_VERSIONS.contains(v)) {
        let Ok(vid) = version_id(bible, v) else { continue };
        let text: Option<String> =
            bible.prepare_cached("SELECT text FROM verse WHERE version_id = ?1 AND canon_id = ?2 LIMIT 1")?.query_row(params![vid, canon], |r| r.get(0)).optional()?;
        if let Some(text) = text.filter(|t| !t.trim().is_empty()) {
            return Ok(Some(VerseText { version: v.to_string(), text }));
        }
    }
    Ok(None)
}

/// Parsing items drawn from `ix`, with lexicon data and the verses from `bible`.
pub fn parse_items(ix: &Index, bible: &Connection, req: &ParseRequest) -> Result<ParseSet> {
    validate_parse(req)?;
    let lang = lang_of(req.lang.as_deref().unwrap_or("en"));
    let (drawn, candidates) = draw(ix, req);
    let mut text = WordText::new(bible, lang);
    let mut items = Vec::with_capacity(drawn.len());
    for (vi, wi, cat) in drawn {
        let w = &ix.words[wi];
        let Some(f) = ix.feats(w) else { continue };
        let dims = asked(ix.testament, cat, f);
        let (canon, start, _) = ix.verses[vi];
        let n = i64::from(w.strong);
        let (lemma, translit) = bible
            .prepare_cached("SELECT lemma, translit FROM strong WHERE testament = ?1 AND number = ?2")?
            .query_row(params![ix.testament, n], |r| Ok((r.get::<_, Option<String>>(0)?, r.get::<_, Option<String>>(1)?)))
            .optional()?
            .unwrap_or((None, None));
        items.push(ParseItem {
            canon_id: i64::from(canon),
            testament: ix.testament.to_string(),
            strong: w.strong,
            surface: ix.surface(w).to_string(),
            lemma,
            translit,
            gloss: text.strong_gloss(ix.testament, n)?,
            category: cat.to_string(),
            pos: f[0].unwrap_or("unknown").to_string(),
            dims: dims.iter().map(|d| index::DIMS[*d].to_string()).collect(),
            answer: dims.iter().filter_map(|d| f[*d].map(|v| (index::DIMS[*d].to_string(), v.to_string()))).collect(),
            segs: segs_of(ix, vi, &[wi as u32 - start], basis(ix.testament)),
            translation: translation(bible, lang, i64::from(canon))?,
        });
    }
    Ok(ParseSet { items, choices: choices(ix), candidates })
}

// ---------------------------------------------------------------------------------------------
// Commands

fn user_err(e: crate::user::UserError) -> ContentError {
    ContentError::Other(e.to_string())
}

/// The words of a deck source (bounded, most frequent first).
#[tauri::command]
pub async fn trainer_deck_words(app: AppHandle, state: State<'_, AppState>, spec: DeckSpec, lang: String) -> Result<DeckWords> {
    let store = state.store()?;
    crate::commands::blocking(move || {
        let lookups: Vec<(String, i64)> = if matches!(spec, DeckSpec::Lookups) {
            app.state::<UserStore>().with(|c| trainer::lookups(c)).map_err(user_err)?.into_iter().map(|l| (l.testament, l.strong)).collect()
        } else {
            Vec::new()
        };
        deck_words_in(&store, &spec, &lookups, &lang)
    })
    .await
}

/// Parsing items from real verses (bounded, see [`MAX_PARSE_ITEMS`]).
#[tauri::command]
pub async fn trainer_parse_items(state: State<'_, AppState>, request: ParseRequest) -> Result<ParseSet> {
    validate_parse(&request)?;
    let store = state.store()?;
    crate::commands::blocking(move || {
        let ix = index::get(&store, &request.testament)?;
        store.with(Db::Bible, |bible| parse_items(&ix, bible, &request))
    })
    .await
}

type UResult<T> = crate::user::Result<T>;

async fn on_store<T: Send + 'static>(app: AppHandle, f: impl FnOnce(&AppHandle, &UserStore) -> UResult<T> + Send + 'static) -> UResult<T> {
    crate::commands::user::blocking(move || f(&app, &app.state::<UserStore>())).await
}

/// Decks, card states, the tally of the last 60 days, parsing results and the goal.
#[tauri::command]
pub async fn trainer_state(app: AppHandle, today: i64) -> UResult<TrainerState> {
    on_store(app, move |_, store| store.with(|c| trainer::state(c, today))).await
}

/// Creates (`id` absent) or changes a deck (one undo step).
#[tauri::command]
pub async fn trainer_deck_save(app: AppHandle, id: Option<i64>, name: String, spec: DeckSpec) -> UResult<Deck> {
    on_store(app, move |app, store| {
        let key = if id.is_some() { "undo.trainer.deckEdit" } else { "undo.trainer.deckCreate" };
        let label: String = name.trim().chars().take(60).collect();
        undoable(app, store, AREA, Act::new(key).arg("name", label), |tx| trainer::save_deck(tx, &name, &spec, id))
    })
    .await
}

#[tauri::command]
pub async fn trainer_deck_delete(app: AppHandle, id: i64) -> UResult<()> {
    on_store(app, move |app, store| {
        let name: String = store.with(|c| trainer::deck(c, id))?.name.chars().take(60).collect();
        undoable(app, store, AREA, Act::new("undo.trainer.deckDelete").arg("name", name), |tx| trainer::delete_deck(tx, id))
    })
    .await
}

/// Stores a word card after a review (SM-2 computed in the UI); one undo entry per practice day.
#[tauri::command]
pub async fn trainer_card_save(app: AppHandle, card: VocabCard) -> UResult<VocabCard> {
    on_store(app, move |app, store| {
        let act = Act::new("undo.trainer.practice").coalesce(format!("practice:trainer:{}", card.last_day));
        undoable(app, store, AREA, act, |tx| trainer::review_card(tx, &card))
    })
    .await
}

/// Counts one answered parsing item.
#[tauri::command]
pub async fn trainer_parse_record(app: AppHandle, testament: String, category: String, correct: bool, day: i64) -> UResult<()> {
    on_store(app, move |app, store| {
        let act = Act::new("undo.trainer.practice").coalesce(format!("practice:trainer:{day}"));
        undoable(app, store, AREA, act, |tx| trainer::record_parse(tx, &testament, &category, correct, day))
    })
    .await
}

#[tauri::command]
pub async fn trainer_goal_set(app: AppHandle, goal: i64) -> UResult<i64> {
    on_store(app, move |app, store| undoable(app, store, AREA, Act::new("undo.trainer.goal").arg("n", goal), |tx| trainer::set_goal(tx, goal))).await
}

#[tauri::command]
pub async fn trainer_reset(app: AppHandle, scope: ResetScope) -> UResult<usize> {
    on_store(app, move |app, store| undoable(app, store, AREA, Act::new("undo.trainer.reset"), |tx| trainer::reset(tx, scope))).await
}

/// Records a word the user looked up (word study, lexicon); not an undo step, like the history.
#[tauri::command]
pub async fn trainer_lookup_add(app: AppHandle, testament: String, strong: i64) -> UResult<()> {
    on_store(app, move |app, store| {
        store.with(|c| trainer::add_lookup(c, &testament, strong))?;
        emit_change(app, &Change::area(AREA));
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::grammar::index::testing;

    fn bible() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE src_word (id INTEGER PRIMARY KEY, testament TEXT NOT NULL, canon_id INTEGER NOT NULL, ordinal INTEGER NOT NULL,
                                    surface TEXT NOT NULL, strong INTEGER, morph TEXT, gloss_en TEXT, text_witness TEXT);
             CREATE TABLE strong (testament TEXT, number INTEGER, lemma TEXT, translit TEXT, gloss_en TEXT, gloss_de TEXT, def_de TEXT, def_en TEXT,
                                  PRIMARY KEY (testament, number));
             CREATE TABLE version (id INTEGER PRIMARY KEY, code TEXT);
             CREATE TABLE verse (version_id INTEGER, canon_id INTEGER, text TEXT);
             INSERT INTO version VALUES (1, 'KJV'), (2, 'ELB1905'), (3, 'RNT1630');
             INSERT INTO verse VALUES (1, 43001001, 'In the beginning was the Word'), (2, 43001001, 'Im Anfang war das Wort'),
                                      (3, 43001001, 'protected'), (1, 43001014, 'And the Word was made flesh');
             INSERT INTO strong VALUES ('NT', 3056, 'λόγος', 'logos', 'word', 'Wort', NULL, NULL),
                                       ('NT', 2316, 'θεός', 'theos', 'God', 'Gott', NULL, NULL),
                                       ('NT', 1510, 'εἰμί', 'eimi', 'to be', 'sein', NULL, NULL),
                                       ('NT', 746, 'ἀρχή', 'archē', 'beginning', 'Anfang', NULL, NULL);
             INSERT INTO src_word (id, testament, canon_id, ordinal, surface, strong, text_witness) VALUES
               (1, 'NT', 43001001, 1, 'ἀρχῇ', 746, 'NKO'),
               (2, 'NT', 43001001, 2, 'λόγος', 3056, 'NKO'),
               (3, 'NT', 43001001, 3, 'θεόν', 2316, 'NKO'),
               (4, 'NT', 43001002, 1, 'θεόν', 2316, 'NKO'),
               (5, 'NT', 43001014, 1, 'λόγος', 3056, 'NKO'),
               (6, 'NT', 45001001, 1, 'θεοῦ', 2316, 'NKO'),
               (7, 'NT', 45001002, 1, 'θεοῦ', 2316, 'NO');",
        )
        .unwrap();
        c
    }

    fn words(d: &DeckWords) -> Vec<i64> {
        d.words.iter().map(|w| w.strong).collect()
    }

    #[test]
    fn deck_words_from_every_source() {
        let c = bible();
        // Frequency band: θεός 3× (TR; the NA-only form does not count), λόγος 2×, ἀρχή 1×.
        let f = deck_words(&c, None, &DeckSpec::Frequency { testament: "NT".into(), min_total: 2, max_total: None }, &[], "de").unwrap();
        assert_eq!(words(&f), [2316, 3056], "most frequent first, below the band left out");
        assert_eq!((f.words[0].total, f.words[0].lemma.as_deref(), f.words[0].gloss.as_ref().map(|g| g.text.as_str())), (3, Some("θεός"), Some("Gott")));
        assert!(!f.truncated);
        let band = deck_words(&c, None, &DeckSpec::Frequency { testament: "NT".into(), min_total: 2, max_total: Some(2) }, &[], "en").unwrap();
        assert_eq!(words(&band), [3056]);
        // A chapter.
        let ch = deck_words(&c, None, &DeckSpec::Range { canon_from: 43_001_001, canon_to: 43_001_999, min_total: None }, &[], "en").unwrap();
        assert_eq!(ch.words.len(), 3);
        assert_eq!(ch.words.iter().find(|w| w.strong == 2316).map(|w| (w.count, w.total)), Some((2, 3)));
        // A verse list: counts of overlapping-free ranges add up.
        let v = deck_words(&c, None, &DeckSpec::Verses { ranges: vec![[43_001_002, 43_001_002], [45_001_001, 45_001_999]], min_total: None }, &[], "en").unwrap();
        assert_eq!(v.words.iter().map(|w| (w.strong, w.count)).collect::<Vec<_>>(), [(2316, 2)]);
        // Looked-up words: newest first, unknown lemmas without a form kept.
        let l = deck_words(&c, None, &DeckSpec::Lookups, &[("NT".into(), 746), ("NT".into(), 3056)], "en").unwrap();
        assert_eq!(words(&l), [746, 3056]);
        assert_eq!((l.words[1].count, l.words[1].total), (2, 2));
        // An invalid source is refused before anything is read.
        assert!(deck_words(&c, None, &DeckSpec::Range { canon_from: 1, canon_to: 2, min_total: None }, &[], "en").is_err());
    }

    #[test]
    fn deck_words_are_bounded() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE src_word (id INTEGER PRIMARY KEY, testament TEXT NOT NULL, canon_id INTEGER NOT NULL, ordinal INTEGER NOT NULL,
                                    surface TEXT NOT NULL, strong INTEGER, morph TEXT, gloss_en TEXT, text_witness TEXT);
             CREATE TABLE strong (testament TEXT, number INTEGER, lemma TEXT, translit TEXT, gloss_en TEXT, gloss_de TEXT, def_de TEXT, def_en TEXT,
                                  PRIMARY KEY (testament, number));",
        )
        .unwrap();
        let tx = c.unchecked_transaction().unwrap();
        for n in 1..=(MAX_DECK_WORDS as i64 + 50) {
            tx.execute("INSERT INTO src_word (testament, canon_id, ordinal, surface, strong, text_witness) VALUES ('NT', 40001001, ?1, 'x', ?1, 'K')", [n]).unwrap();
        }
        tx.commit().unwrap();
        let d = deck_words(&c, None, &DeckSpec::Frequency { testament: "NT".into(), min_total: 1, max_total: None }, &[], "en").unwrap();
        assert_eq!(d.words.len(), MAX_DECK_WORDS);
        assert!(d.truncated);
    }

    fn nt() -> Index {
        testing::index(
            "NT",
            &[
                (43001001, "Ἐν/1722/PREP ἀρχῇ/746/N-DSF ἦν/1510/V-IAI-3S ὁ/3588/T-NSM λόγος/3056/N-NSM"),
                (43001014, "ὁ/3588/T-NSM λόγος/3056/N-NSM σὰρξ/4561/N-NSF ἐγένετο/1096/V-2ADI-3S"),
                (43003016, "ἀγαπήσας/25/V-AAP-NSM πιστεύων/4100/V-PAP-NSM/NO"),
            ],
            &[],
        )
    }

    fn req(cats: &[&str], count: u32, seed: u64) -> ParseRequest {
        ParseRequest { testament: "NT".into(), categories: cats.iter().map(|s| s.to_string()).collect(), count, seed, lang: Some("en".into()), ..Default::default() }
    }

    #[test]
    fn parse_items_come_from_real_forms_with_the_right_parse() {
        let ix = nt();
        let c = bible();
        let set = parse_items(&ix, &c, &req(&["verb"], 20, 7)).unwrap();
        assert_eq!(set.candidates, 2, "ἦν and ἐγένετο; no preposition, no NA-only form");
        let en = set.items.iter().find(|i| i.surface == "ἦν").expect("ἦν");
        assert_eq!(en.dims, ["tense", "voice", "mood", "person", "number"]);
        assert_eq!(en.answer.get("tense").map(String::as_str), Some("imperfect"));
        assert_eq!(en.answer.get("person").map(String::as_str), Some("3"));
        assert_eq!((en.lemma.as_deref(), en.canon_id, en.category.as_str()), (Some("εἰμί"), 43_001_001, "verb"));
        assert_eq!(en.segs.iter().filter(|s| s.h).map(|s| s.t.as_str()).collect::<Vec<_>>(), ["ἦν"]);
        assert_eq!(en.translation, Some(VerseText { version: "KJV".into(), text: "In the beginning was the Word".into() }));
        // Nouns and articles: case, number, gender; choices per category from the index.
        let set = parse_items(&ix, &c, &ParseRequest { lang: Some("de".into()), ..req(&["noun", "pronoun"], 20, 1) }).unwrap();
        assert_eq!(set.candidates, 6);
        assert!(set.items.iter().all(|i| i.dims == ["case", "number", "gender"]));
        // German UI: the Elberfelder verse where the edition has it, else nothing.
        for i in &set.items {
            assert_eq!(i.translation.as_ref().map(|t| t.version.as_str()), (i.canon_id == 43_001_001).then_some("ELB1905"), "{i:?}");
        }
        assert_eq!(set.choices["noun"]["case"], ["dative", "nominative"]);
        assert_eq!(set.choices["participle"]["tense"], ["aorist", "present"]);
        // Participles skip the mood (the category says it).
        let p = parse_items(&ix, &c, &req(&["participle"], 5, 3)).unwrap();
        assert_eq!(p.items.len(), 1, "the NA-only participle is not in the TR basis");
        assert_eq!(p.items[0].dims, ["tense", "voice", "case", "number", "gender"]);
        // Filters: one lemma, ranges, frequency.
        let only = parse_items(&ix, &c, &ParseRequest { strongs: vec![3056], ..req(&[], 20, 1) }).unwrap();
        assert_eq!((only.candidates, only.items.len()), (2, 2));
        let ranged = parse_items(&ix, &c, &ParseRequest { ranges: vec![[43_001_014, 43_001_014]], ..req(&[], 20, 1) }).unwrap();
        assert_eq!(ranged.candidates, 4);
        let frequent = parse_items(&ix, &c, &ParseRequest { min_total: Some(2), ..req(&[], 20, 1) }).unwrap();
        assert!(frequent.items.iter().all(|i| [3588, 3056].contains(&i.strong)), "{:?}", frequent.items.iter().map(|i| i.strong).collect::<Vec<_>>());
    }

    #[test]
    fn the_draw_is_seeded_bounded_and_distinct() {
        let ix = nt();
        let c = bible();
        let a = parse_items(&ix, &c, &req(&[], 3, 42)).unwrap();
        let b = parse_items(&ix, &c, &req(&[], 3, 42)).unwrap();
        assert_eq!(a.items, b.items, "same seed, same items");
        assert_eq!(a.items.len(), 3);
        let all = parse_items(&ix, &c, &req(&[], 20, 9)).unwrap();
        let mut places: Vec<(i64, String)> = all.items.iter().map(|i| (i.canon_id, i.surface.clone())).collect();
        let n = places.len();
        places.sort();
        places.dedup();
        assert_eq!(places.len(), n, "no form twice");
        assert_eq!(n as u32, all.candidates);
        for bad in [req(&[], 0, 1), req(&[], MAX_PARSE_ITEMS + 1, 1), req(&["particle"], 5, 1), ParseRequest { testament: "XX".into(), ..req(&[], 5, 1) }] {
            assert!(parse_items(&ix, &c, &bad).is_err());
        }
        assert!(validate_parse(&ParseRequest { strongs: vec![1; MAX_PARSE_STRONGS + 1], ..req(&[], 5, 1) }).is_err());
        assert!(validate_parse(&ParseRequest { ranges: vec![[1, 2]; MAX_PARSE_RANGES + 1], ..req(&[], 5, 1) }).is_err());
    }

    #[test]
    fn hebrew_items_ask_stem_and_conjugation() {
        let ix = Index::build(
            "OT",
            vec![
                (1_001_001u32, "בְּ/רֵאשִׁ֖ית", Some(7225i64), Some("HR/Ncfsa"), None),
                (1_001_001, "בָּרָ֣א", Some(1254), Some("HVqp3ms"), None),
                (1_001_001, "אֱלֹהִ֑ים", Some(430), Some("HNcmpa"), None),
            ],
            Vec::new(),
        );
        let c = bible();
        let set = parse_items(&ix, &c, &ParseRequest { testament: "OT".into(), count: 5, seed: 1, ..Default::default() }).unwrap();
        let bara = set.items.iter().find(|i| i.strong == 1254).expect("ברא");
        assert_eq!(bara.dims, ["stem", "form", "person", "gender", "number"]);
        assert_eq!(bara.answer.get("stem").map(String::as_str), Some("qal"));
        assert_eq!(bara.answer.get("form").map(String::as_str), Some("perfect"));
        let elohim = set.items.iter().find(|i| i.strong == 430).expect("אלהים");
        assert_eq!(elohim.dims, ["gender", "number", "state"]);
        assert!(set.choices["verb"]["stem"].contains(&"qal".to_string()));
    }

    #[test]
    fn translations_are_free_editions_only() {
        for lang in [Lang::De, Lang::En, Lang::Pl] {
            for v in translation_versions(lang) {
                assert!(FREE_VERSIONS.contains(v) && crate::commands::bible::is_free_bible(v), "{v}");
            }
        }
        let c = bible();
        assert_eq!(translation(&c, Lang::Pl, 43_001_001).unwrap(), None, "no Gdańsk Bible here: nothing, never another edition");
    }

    /// Real content package (skipped without it): NT words ≥ 50× (about 300 lemmas), John 1, and
    /// parsing items from TAGNT and TAHOT with the verse in a free edition.
    #[cfg(has_material)]
    #[test]
    fn decks_and_parse_items_from_the_real_content() {
        let Some(dir) = crate::budget::content_dir() else { return };
        let store = ContentStore::open(&dir).expect("open content package");
        let t0 = std::time::Instant::now();
        let f = deck_words_in(&store, &DeckSpec::Frequency { testament: "NT".into(), min_total: 50, max_total: None }, &[], "de").unwrap();
        eprintln!("TRAINER NT ≥ 50×: {} lemmas, {} ms", f.words.len(), t0.elapsed().as_millis());
        assert!((250..=400).contains(&f.words.len()), "{}", f.words.len());
        assert!(f.words.iter().all(|w| w.total >= 50 && w.lemma.is_some()));
        assert_eq!(f.words[0].strong, 3588, "the article first");
        assert!(f.words.iter().any(|w| w.strong == 3056 && w.gloss.is_some()));
        let john = deck_words_in(&store, &DeckSpec::Range { canon_from: 43_001_001, canon_to: 43_001_999, min_total: None }, &[], "pl").unwrap();
        assert!(john.words.len() > 150 && !john.truncated, "{}", john.words.len());
        let ot = deck_words_in(&store, &DeckSpec::Frequency { testament: "OT".into(), min_total: 200, max_total: None }, &[], "en").unwrap();
        assert!(ot.words.len() > 100 && ot.words.iter().all(|w| w.testament == "OT"));

        let nt = index::get(&store, "NT").unwrap();
        let set = store
            .with(Db::Bible, |c| parse_items(&nt, c, &ParseRequest { testament: "NT".into(), categories: vec!["participle".into()], count: 10, seed: 11, lang: Some("de".into()), ..Default::default() }))
            .unwrap();
        eprintln!("TRAINER NT participles: {} candidates", set.candidates);
        assert!(set.candidates > 5_000 && set.items.len() == 10);
        for i in &set.items {
            assert_eq!(i.dims, ["tense", "voice", "case", "number", "gender"], "{i:?}");
            assert!(i.segs.iter().any(|s| s.h && s.t == i.surface), "{i:?}");
            assert!(i.translation.as_ref().is_some_and(|t| t.version == "ELB1905" || t.version == "LUT1912"), "{i:?}");
        }
        let ot = index::get(&store, "OT").unwrap();
        let gen1 = |strongs: Vec<u32>| {
            store
                .with(Db::Bible, |c| {
                    parse_items(&ot, c, &ParseRequest { testament: "OT".into(), categories: vec!["verb".into()], strongs, ranges: vec![[1_001_001, 1_001_031]], count: 20, seed: 5, lang: Some("en".into()), ..Default::default() })
                })
                .unwrap()
        };
        let set = gen1(Vec::new());
        assert!(set.items.len() == 20 && set.items.iter().all(|i| i.canon_id / 1000 == 1_001 && i.dims[0] == "stem"));
        assert!(set.choices["verb"]["stem"].iter().any(|s| s == "hiphil"));
        // ברא in Gen 1 (1:1, 1:21, 1:27 three times): always qal perfect or wayyiqtol.
        let bara = gen1(vec![1254]);
        assert!((4..=6).contains(&bara.candidates), "{}", bara.candidates);
        assert!(bara.items.iter().all(|i| i.answer.get("stem").map(String::as_str) == Some("qal")), "{:?}", bara.items);
    }
}
