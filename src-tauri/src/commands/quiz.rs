//! Bible quizzes (FEATURES N25 "quiz & cloze generator", A9): storage commands for `user::quiz`
//! and the draft generator.
//!
//! Every user-initiated change is one undoable action (area `quizzes`); label args carry only the
//! user's own titles. Reads are bounded (`quiz::MAX_LIST`).
//!
//! `quiz_generate` makes question drafts from a passage or a verse list in a free Bible edition
//! (never a work, never a protected text): "fill the missing word" (a key word of the verse — long
//! and rare in the surrounding chapters — becomes the gap; the distractors are other words of the
//! same chapters), true/false (the verse as it stands or with the key word swapped), "which
//! reference?" (other verses of the same chapters as distractors) and "which book?" (neighbouring
//! books of the same testament). Deterministic for a seed. Bounded: at most [`MAX_GEN_RANGES`]
//! ranges, [`MAX_GEN_VERSES`] verses read for questions, [`MAX_POOL_CHAPTERS`] chapters of
//! [`MAX_POOL_VERSES`] verses each for distractors, [`MAX_GEN_COUNT`] questions.

use std::collections::{BTreeSet, HashMap, HashSet};

use rusqlite::{params, Connection};
use serde::Deserialize;
use tauri::{AppHandle, Manager, State};

use crate::commands::bible::{is_free_bible, locate_version, version_id};
use crate::commands::undo::undoable;
use crate::commands::user::blocking;
use crate::content::{ContentError, Result as ContentResult};
use crate::mcp::refs::{self, Lang};
use crate::user::quiz::{self, Input, Kind, Question, Quiz, Summary};
use crate::user::undo::Act;
use crate::user::{Result, UserStore};
use crate::AppState;

const AREA: &str = "quizzes";
pub const MAX_GEN_RANGES: usize = 20;
pub const MAX_GEN_COUNT: u32 = 50;
pub const MAX_GEN_VERSES: i64 = 2_000;
pub const MAX_POOL_CHAPTERS: usize = 20;
pub const MAX_POOL_VERSES: i64 = 200;
/// Verses shorter or longer than this (characters) are passed over while others are left.
const GOOD_VERSE: std::ops::RangeInclusive<usize> = 30..=400;
/// The gap of a "fill the missing word" question.
pub const GAP: &str = "_____";
const WRONG_OPTIONS: usize = 3;

async fn on_store<T: Send + 'static>(app: AppHandle, f: impl FnOnce(&AppHandle, &UserStore) -> Result<T> + Send + 'static) -> Result<T> {
    blocking(move || f(&app, &app.state::<UserStore>())).await
}

/// Label arg: the user's own title, shortened.
fn short(s: &str) -> String {
    let s = s.trim();
    if s.chars().count() <= 60 {
        s.to_string()
    } else {
        format!("{}…", s.chars().take(59).collect::<String>())
    }
}

#[tauri::command]
pub async fn quiz_list(app: AppHandle) -> Result<Vec<Summary>> {
    on_store(app, |_, store| store.with(|c| quiz::list(c))).await
}

#[tauri::command]
pub async fn quiz_get(app: AppHandle, id: i64) -> Result<Quiz> {
    on_store(app, move |_, store| store.with(|c| quiz::get(c, id))).await
}

#[tauri::command]
pub async fn quiz_create(app: AppHandle, input: Input) -> Result<Quiz> {
    on_store(app, move |app, store| {
        let act = Act::new("undo.quiz.create").arg("title", short(&input.title));
        undoable(app, store, AREA, act, |tx| quiz::create(tx, &input))
    })
    .await
}

#[tauri::command]
pub async fn quiz_update(app: AppHandle, id: i64, input: Input) -> Result<Quiz> {
    on_store(app, move |app, store| {
        let old = store.with(|c| quiz::get(c, id))?.title;
        let act = Act::new("undo.quiz.edit").arg("title", short(&old)).coalesce(format!("quiz:{id}"));
        undoable(app, store, AREA, act, |tx| quiz::update(tx, id, &input))
    })
    .await
}

#[tauri::command]
pub async fn quiz_delete(app: AppHandle, id: i64) -> Result<()> {
    on_store(app, move |app, store| {
        let title = store.with(|c| quiz::get(c, id))?.title;
        undoable(app, store, AREA, Act::new("undo.quiz.delete").arg("title", short(&title)), |tx| quiz::delete(tx, id))
    })
    .await
}

/// What to generate questions from.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenRequest {
    pub version: String,
    /// Canon ranges, inclusive (a whole chapter may end in verse 0).
    pub ranges: Vec<[i64; 2]>,
    /// Kinds in turn; only `gap`, `trueFalse`, `reference` and `book` are generated.
    pub kinds: Vec<Kind>,
    pub count: u32,
    /// Language of references and book names.
    pub lang: String,
    #[serde(default)]
    pub seed: u64,
}

/// Question drafts from a passage in a free Bible edition (see the module documentation).
#[tauri::command]
pub async fn quiz_generate(state: State<'_, AppState>, request: GenRequest) -> ContentResult<Vec<Question>> {
    check_request(&request)?;
    let store = state.store()?;
    crate::commands::blocking(move || store.with(locate_version(&request.version), |c| generate(c, &request))).await
}

fn other(msg: &str) -> ContentError {
    ContentError::Other(msg.into())
}

pub fn check_request(r: &GenRequest) -> ContentResult<()> {
    // Free full Bible editions only (no modules: their text is the user's import).
    if !quiz::free_edition(&r.version) || !is_free_bible(&r.version) {
        return Err(other("quiz questions only from a free Bible edition"));
    }
    if r.ranges.is_empty() || r.ranges.len() > MAX_GEN_RANGES {
        return Err(other("invalid passages"));
    }
    for &[a, b] in &r.ranges {
        if !(1_000_000..=66_999_999).contains(&a) || !(1_000_000..=66_999_999).contains(&b) || a > b {
            return Err(other("invalid passage"));
        }
    }
    if r.kinds.is_empty() || r.kinds.len() > 8 || r.kinds.iter().any(|k| !generated(*k)) {
        return Err(other("invalid question kinds"));
    }
    if !(1..=MAX_GEN_COUNT).contains(&r.count) {
        return Err(other("invalid question count"));
    }
    Ok(())
}

fn generated(k: Kind) -> bool {
    matches!(k, Kind::Gap | Kind::TrueFalse | Kind::Reference | Kind::Book)
}

/// Deterministic pseudo-random numbers (SplitMix64): the same seed gives the same drafts.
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
        if n == 0 { 0 } else { (self.next() % n as u64) as usize }
    }

    fn shuffle<T>(&mut self, v: &mut [T]) {
        for i in (1..v.len()).rev() {
            let j = self.below(i + 1);
            v.swap(i, j);
        }
    }
}

/// Short and frequent words that never make a gap (German, English, Polish; archaic forms of the
/// free editions included). Words shorter than four letters never do either.
const STOP: &[&str] = &[
    // German
    "aber", "alle", "allem", "allen", "aller", "alles", "also", "auch", "dass", "daß", "dein", "deine", "deinem", "deinen", "deiner", "dem", "denen",
    "denn", "derselbe", "dich", "dies", "diese", "diesem", "diesen", "dieser", "dieses", "doch", "durch", "eine", "einem", "einen", "einer", "eines",
    "euch", "euer", "eure", "euren", "eurer", "haben", "habe", "hatte", "hatten", "ihnen", "ihre", "ihrem", "ihren", "ihrer", "jetzt", "kein",
    "keine", "können", "kann", "mich", "nach", "nicht", "noch", "oder", "ohne", "sein", "seine", "seinem", "seinen", "seiner", "sich", "sind",
    "soll", "sollen", "sollt", "sondern", "spricht", "sprach", "über", "unser", "unsere", "unter", "waren", "wenn", "werden", "wieder", "wird",
    "wollen", "ward", "wurde", "wurden", "darum", "dazu", "daran", "darin", "welche", "welcher", "welches", "solches", "siehe", "wahrlich",
    "selbst", "einst", "schon", "will", "wäre", "denselben", "derselben", "dieselben", "gegen", "zwischen", "sprachen", "sagte", "sagt",
    // English
    "about", "after", "again", "also", "among", "because", "been", "before", "behold", "being", "both", "came", "come", "could", "didst",
    "doth", "down", "even", "every", "from", "have", "hath", "having", "here", "himself", "into", "made", "make", "many", "more", "much",
    "must", "neither", "only", "other", "ours", "over", "said", "saith", "same", "shall", "shalt", "should", "some", "such", "than", "that",
    "thee", "their", "them", "then", "there", "therefore", "these", "they", "thine", "this", "those", "thou", "through", "thus", "unto",
    "upon", "very", "were", "what", "when", "where", "which", "while", "whom", "whose", "will", "with", "without", "would", "your", "hast",
    "wilt", "also", "said", "says", "into", "went", "verily",
    // Polish
    "albowiem", "bowiem", "była", "było", "byli", "będzie", "będą", "ciebie", "gdyż", "jako", "jego", "jeśli", "kto", "która", "które",
    "który", "mnie", "może", "niego", "niej", "nich", "ponieważ", "przed", "przez", "rzekł", "swoje", "swego", "swój", "także", "tedy",
    "temu", "tego", "tobie", "tylko", "wasz", "wszystko", "wszyscy", "żeby", "onego", "onej", "tych", "abyście", "aby", "przy",
];

/// The word part of a token ("geliebt," → "geliebt") with its byte span inside the token.
fn core(token: &str) -> (usize, usize) {
    let start = token.char_indices().find(|(_, c)| c.is_alphanumeric()).map(|(i, _)| i).unwrap_or(token.len());
    let end = token.char_indices().rev().find(|(_, c)| c.is_alphanumeric()).map(|(i, c)| i + c.len_utf8()).unwrap_or(start);
    (start, end.max(start))
}

/// A word that can be a gap or a distractor: four letters or more, letters only, not a stop word.
fn keyword(word: &str) -> bool {
    word.chars().count() >= 4 && word.chars().all(char::is_alphabetic) && !STOP.contains(&word.to_lowercase().as_str())
}

fn starts_upper(w: &str) -> bool {
    w.chars().next().is_some_and(char::is_uppercase)
}

/// Whitespace collapsed.
fn tidy(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[derive(Debug, Clone)]
struct Verse {
    canon: i64,
    text: String,
}

fn read_range(c: &Connection, vid: i64, from: i64, to: i64, limit: i64) -> ContentResult<Vec<Verse>> {
    let mut stmt = c.prepare_cached("SELECT canon_id, text FROM verse WHERE version_id = ?1 AND canon_id BETWEEN ?2 AND ?3 ORDER BY canon_id LIMIT ?4")?;
    let rows = stmt
        .query_map(params![vid, from, to, limit], |r| Ok(Verse { canon: r.get(0)?, text: tidy(&r.get::<_, String>(1)?) }))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows.into_iter().filter(|v| !v.text.is_empty()).collect())
}

fn label(canon: i64, lang: Lang) -> String {
    refs::from_canon(canon).label(lang)
}

fn book_name(book: i64, lang: Lang) -> Option<String> {
    match lang {
        Lang::De => refs::book(book).map(|b| b.name_de.clone()),
        Lang::En => refs::book(book).map(|b| b.name_en.clone()),
        Lang::Pl => refs::pl_name(book).map(str::to_string),
    }
}

/// Puts the right option among the wrong ones at a random place; returns options and its index.
fn place(rng: &mut Rng, right: String, wrong: Vec<String>) -> (Vec<String>, u32) {
    let mut options = wrong;
    let at = rng.below(options.len() + 1);
    options.insert(at, right);
    (options, at as u32)
}

struct Ctx<'a> {
    lang: Lang,
    pool: &'a [Verse],
    /// Lower-cased word → occurrences in the pool.
    freq: HashMap<String, usize>,
    /// Keywords of the pool in order of first occurrence (distractor candidates).
    words: Vec<String>,
}

impl<'a> Ctx<'a> {
    fn new(lang: Lang, pool: &'a [Verse]) -> Self {
        let mut freq: HashMap<String, usize> = HashMap::new();
        let mut words = Vec::new();
        let mut seen = HashSet::new();
        for v in pool {
            for t in v.text.split_whitespace() {
                let (a, b) = core(t);
                let w = &t[a..b];
                let lower = w.to_lowercase();
                *freq.entry(lower.clone()).or_default() += 1;
                if keyword(w) && seen.insert(lower) {
                    words.push(w.to_string());
                }
            }
        }
        Ctx { lang, pool, freq, words }
    }

    /// The key word of a verse: long and rare in the pool (ties: the first). Token index and word.
    fn key_word(&self, text: &str) -> Option<(usize, String)> {
        let mut best: Option<(f64, usize, String)> = None;
        for (i, t) in text.split_whitespace().enumerate() {
            let (a, b) = core(t);
            let w = &t[a..b];
            if !keyword(w) {
                continue;
            }
            let n = *self.freq.get(&w.to_lowercase()).unwrap_or(&1) as f64;
            let score = (w.chars().count() as f64).min(12.0) / n.sqrt();
            if best.as_ref().is_none_or(|(s, _, _)| score > *s) {
                best = Some((score, i, w.to_string()));
            }
        }
        best.map(|(_, i, w)| (i, w))
    }

    /// Up to [`WRONG_OPTIONS`] other words of the pool like `answer` (same capitalisation, close in
    /// length), chosen at random among the closest.
    fn distractors(&self, rng: &mut Rng, answer: &str) -> Vec<String> {
        let lower = answer.to_lowercase();
        let len = answer.chars().count() as i64;
        let mut cands: Vec<&String> = self.words.iter().filter(|w| w.to_lowercase() != lower && starts_upper(w) == starts_upper(answer)).collect();
        rng.shuffle(&mut cands);
        cands.sort_by_key(|w| (w.chars().count() as i64 - len).abs().min(4));
        let mut out: Vec<String> = Vec::new();
        for w in cands {
            if out.len() == WRONG_OPTIONS {
                break;
            }
            if !out.iter().any(|o| o.to_lowercase() == w.to_lowercase()) {
                out.push(w.clone());
            }
        }
        out
    }

    /// The verse text with token `at` (its word part) replaced by `with`.
    fn replace(text: &str, at: usize, with: &str) -> String {
        text.split_whitespace()
            .enumerate()
            .map(|(i, t)| {
                if i == at {
                    let (a, b) = core(t);
                    format!("{}{with}{}", &t[..a], &t[b..])
                } else {
                    t.to_string()
                }
            })
            .collect::<Vec<_>>()
            .join(" ")
    }

    fn question(&self, rng: &mut Rng, v: &Verse, kind: Kind) -> Option<Question> {
        let lang = self.lang;
        let reference = label(v.canon, lang);
        let base = |prompt: String, options: Vec<String>, answer: u32| Question {
            id: String::new(),
            kind,
            prompt,
            options,
            answer,
            range: Some([v.canon, v.canon]),
            verse: v.text.clone(),
            points: 1,
            note: String::new(),
        };
        match kind {
            Kind::Gap => {
                let (at, word) = self.key_word(&v.text)?;
                let wrong = self.distractors(rng, &word);
                if wrong.is_empty() {
                    return None;
                }
                let (options, answer) = place(rng, word, wrong);
                Some(base(format!("{} ({reference})", Self::replace(&v.text, at, GAP)), options, answer))
            }
            Kind::TrueFalse => {
                let swap = rng.below(2) == 1;
                let changed = if swap {
                    self.key_word(&v.text).and_then(|(at, word)| self.distractors(rng, &word).into_iter().next().map(|w| Self::replace(&v.text, at, &w)))
                } else {
                    None
                };
                Some(match changed {
                    Some(text) => base(format!("{text} ({reference})"), Vec::new(), 1),
                    None => base(format!("{} ({reference})", v.text), Vec::new(), 0),
                })
            }
            Kind::Reference => {
                let mut others: Vec<&Verse> = self.pool.iter().filter(|p| p.canon != v.canon).collect();
                rng.shuffle(&mut others);
                // Verses of the same chapter first.
                others.sort_by_key(|p| (p.canon / 1000 != v.canon / 1000) as u8);
                let mut wrong: Vec<String> = Vec::new();
                for p in others {
                    let l = label(p.canon, lang);
                    if l != reference && !wrong.contains(&l) {
                        wrong.push(l);
                    }
                    if wrong.len() == WRONG_OPTIONS {
                        break;
                    }
                }
                if wrong.is_empty() {
                    return None;
                }
                let (options, answer) = place(rng, reference, wrong);
                Some(base(v.text.clone(), options, answer))
            }
            Kind::Book => {
                let book = v.canon / 1_000_000;
                let right = book_name(book, lang)?;
                let (lo, hi) = if book <= 39 { (1, 39) } else { (40, 66) };
                let mut near: Vec<i64> = (lo..=hi).filter(|b| *b != book).collect();
                near.sort_by_key(|b| (b - book).abs());
                near.truncate(6);
                rng.shuffle(&mut near);
                let wrong: Vec<String> = near.into_iter().filter_map(|b| book_name(b, lang)).filter(|n| *n != right).take(WRONG_OPTIONS).collect();
                let (options, answer) = place(rng, right, wrong);
                Some(base(v.text.clone(), options, answer))
            }
            Kind::Choice | Kind::Speaker => None,
        }
    }
}

/// Question drafts (see the module documentation). `c` holds the edition `r.version`.
pub fn generate(c: &Connection, r: &GenRequest) -> ContentResult<Vec<Question>> {
    check_request(r)?;
    let vid = version_id(c, &r.version)?;
    let lang = Lang::parse(&r.lang);
    let mut verses: Vec<Verse> = Vec::new();
    for &[from, to] in &r.ranges {
        let to = if to % 1000 == 0 { to + 999 } else { to };
        let left = MAX_GEN_VERSES - verses.len() as i64;
        if left <= 0 {
            break;
        }
        verses.extend(read_range(c, vid, from, to, left)?);
    }
    let mut seen = HashSet::new();
    verses.retain(|v| seen.insert(v.canon));
    // Distractor pool: the whole chapters the passage touches.
    let chapters: BTreeSet<i64> = verses.iter().map(|v| v.canon / 1000).collect();
    let mut pool: Vec<Verse> = Vec::new();
    for ch in chapters.iter().take(MAX_POOL_CHAPTERS) {
        pool.extend(read_range(c, vid, ch * 1000, ch * 1000 + 999, MAX_POOL_VERSES)?);
    }
    let ctx = Ctx::new(lang, &pool);
    let mut rng = Rng(r.seed ^ 0x5157_495A);
    let mut picks: Vec<&Verse> = verses.iter().filter(|v| GOOD_VERSE.contains(&v.text.chars().count())).collect();
    if picks.is_empty() {
        picks = verses.iter().filter(|v| v.text.chars().count() <= quiz::MAX_VERSE).collect();
    }
    rng.shuffle(&mut picks);
    let mut out = Vec::new();
    for v in picks {
        if out.len() as u32 >= r.count {
            break;
        }
        // The kinds in turn; a verse that cannot make its kind tries the next ones.
        let first = out.len() % r.kinds.len();
        let made = (0..r.kinds.len()).find_map(|k| ctx.question(&mut rng, v, r.kinds[(first + k) % r.kinds.len()]));
        if let Some(mut q) = made {
            q.id = format!("g{}", out.len() + 1);
            out.push(q);
        }
    }
    // In passage order, as a host would read them.
    out.sort_by_key(|q| q.range.map(|r| r[0]).unwrap_or(0));
    for (i, q) in out.iter_mut().enumerate() {
        q.id = format!("g{}", i + 1);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(version: &str, ranges: &[[i64; 2]], kinds: &[Kind], count: u32) -> GenRequest {
        GenRequest { version: version.into(), ranges: ranges.to_vec(), kinds: kinds.to_vec(), count, lang: "de".into(), seed: 7 }
    }

    const ALL: [Kind; 4] = [Kind::Gap, Kind::TrueFalse, Kind::Reference, Kind::Book];

    /// A small edition: Romans 8 (39 verses) and John 3:16 in "LUT1912".
    fn db() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE version (id INTEGER PRIMARY KEY, code TEXT);
             CREATE TABLE verse (version_id INTEGER, local_book INTEGER, local_chapter INTEGER, local_verse INTEGER, canon_id INTEGER, text TEXT);
             INSERT INTO version VALUES (1, 'LUT1912');",
        )
        .unwrap();
        let words = ["Geist", "Fleisch", "Hoffnung", "Herrlichkeit", "Kreatur", "Gerechtigkeit", "Kinder", "Erben", "Leiden", "Liebe", "Engel", "Tiefe", "Höhe"];
        for v in 1..=39i64 {
            let w = words[(v as usize) % words.len()];
            let x = words[(v as usize * 7) % words.len()];
            let text = format!("Denn das {w} ist  gewiß  wie {x} und  Frieden in Christo, Vers {v}.");
            c.execute("INSERT INTO verse VALUES (1, 45, 8, ?1, ?2, ?3)", params![v, 45_008_000 + v, text]).unwrap();
        }
        c.execute("INSERT INTO verse VALUES (1, 43, 3, 16, 43003016, 'Also hat Gott die Welt geliebt, daß er seinen eingeborenen Sohn gab.')", []).unwrap();
        c
    }

    #[test]
    fn requests_are_checked() {
        let ok = request("LUT1912", &[[45_008_000, 45_008_000]], &ALL, 10);
        assert!(check_request(&ok).is_ok());
        let bad = [
            request("NOPE", &[[45_008_000, 45_008_000]], &ALL, 10),
            request("", &[[45_008_000, 45_008_000]], &ALL, 10),
            request("U_MYBIBLE", &[[45_008_000, 45_008_000]], &ALL, 10),
            request("LUT1912", &[], &ALL, 10),
            request("LUT1912", &vec![[45_008_001, 45_008_001]; MAX_GEN_RANGES + 1], &ALL, 10),
            request("LUT1912", &[[45_008_002, 45_008_001]], &ALL, 10),
            request("LUT1912", &[[1, 2]], &ALL, 10),
            request("LUT1912", &[[45_008_001, 67_000_000]], &ALL, 10),
            request("LUT1912", &[[45_008_001, 45_008_001]], &[], 10),
            request("LUT1912", &[[45_008_001, 45_008_001]], &[Kind::Choice], 10),
            request("LUT1912", &[[45_008_001, 45_008_001]], &[Kind::Speaker], 10),
            request("LUT1912", &[[45_008_001, 45_008_001]], &ALL, 0),
            request("LUT1912", &[[45_008_001, 45_008_001]], &ALL, MAX_GEN_COUNT + 1),
        ];
        for (n, r) in bad.iter().enumerate() {
            assert!(check_request(r).is_err(), "case {n}");
            assert!(generate(&db(), r).is_err(), "case {n}");
        }
    }

    #[test]
    fn words_and_gaps() {
        assert_eq!(core("„geliebt,“"), (3, 10));
        assert_eq!(&"„geliebt,“"[3..10], "geliebt");
        assert!(keyword("Hoffnung") && !keyword("denn") && keyword("Gott") && !keyword("gab") && !keyword("unto") && !keyword("12345") && !keyword("Christo1"));
        assert_eq!(Ctx::replace("Also hat Gott die Welt geliebt, daß er", 5, GAP), "Also hat Gott die Welt _____, daß er");
        let pool = [Verse { canon: 1, text: "Geist Geist Geist Herrlichkeit".into() }];
        let ctx = Ctx::new(Lang::De, &pool);
        assert_eq!(ctx.key_word("der Geist und die Herrlichkeit").unwrap().1, "Herrlichkeit", "long and rare");
        assert!(ctx.key_word("und die der").is_none());
    }

    #[test]
    fn drafts_from_a_passage_are_valid_deterministic_and_bounded() {
        let c = db();
        let r = request("LUT1912", &[[45_008_000, 45_008_000]], &ALL, 12);
        let qs = generate(&c, &r).unwrap();
        assert_eq!(qs.len(), 12);
        assert_eq!(qs, generate(&c, &r).unwrap(), "the same seed gives the same drafts");
        let other = generate(&c, &GenRequest { seed: 8, ..r.clone() }).unwrap();
        assert_ne!(qs, other, "another seed, other drafts");
        // every kind in turn, each draft passes the quiz checks
        for k in ALL {
            assert!(qs.iter().any(|q| q.kind == k), "{k:?}");
        }
        let body = quiz::Body { version: "LUT1912".into(), lang: "de".into(), questions: qs.clone(), ..Default::default() };
        assert_eq!(quiz::check_body(&body).unwrap().questions.len(), 12);
        let texts: HashMap<i64, String> =
            c.prepare("SELECT canon_id, text FROM verse").unwrap().query_map([], |r| Ok((r.get(0)?, tidy(&r.get::<_, String>(1)?)))).unwrap().map(|r| r.unwrap()).collect();
        for q in &qs {
            let [a, b] = q.range.unwrap();
            assert_eq!(a, b);
            assert_eq!(q.verse, texts[&a], "the verse as the edition has it");
            match q.kind {
                Kind::Gap => {
                    assert!(q.prompt.contains(GAP) && q.prompt.ends_with(&format!("({})", label(a, Lang::De))), "{}", q.prompt);
                    let right = &q.options[q.answer as usize];
                    let filled = q.prompt.replace(GAP, right);
                    assert!(filled.starts_with(&q.verse), "{filled}");
                    assert!(q.options.len() >= 2 && q.options.len() <= 4);
                }
                Kind::TrueFalse => {
                    assert!(q.options.is_empty());
                    let shown = q.prompt.trim_end_matches(&format!(" ({})", label(a, Lang::De)));
                    assert_eq!(shown == q.verse, q.answer == 0, "true exactly when the verse is unchanged: {}", q.prompt);
                }
                Kind::Reference => {
                    assert_eq!(q.prompt, q.verse);
                    assert_eq!(q.options[q.answer as usize], label(a, Lang::De));
                    assert_eq!(q.options.len(), 4);
                    assert!(q.options.iter().all(|o| o.starts_with("Römer 8,")), "{:?}", q.options);
                }
                Kind::Book => {
                    assert_eq!(q.options[q.answer as usize], "Römer");
                    assert_eq!(q.options.len(), 4);
                    assert!(!q.options.contains(&"Matthäus".to_string()), "neighbours only: {:?}", q.options);
                }
                _ => unreachable!(),
            }
        }
        // in passage order
        assert!(qs.windows(2).all(|w| w[0].range.unwrap()[0] <= w[1].range.unwrap()[0]));
        // a single verse: neighbours missing for a reference, so the next kind is taken
        let one = generate(&c, &request("LUT1912", &[[43_003_016, 43_003_016]], &[Kind::Reference, Kind::Book], 5)).unwrap();
        assert_eq!(one.len(), 1);
        assert_eq!(one[0].kind, Kind::Book);
        assert_eq!(one[0].options[one[0].answer as usize], "Johannes");
        // more questions than verses: one per verse
        assert_eq!(generate(&c, &request("LUT1912", &[[45_008_001, 45_008_003]], &ALL, 50)).unwrap().len(), 3);
        // English labels
        let en = generate(&c, &GenRequest { lang: "en".into(), ..request("LUT1912", &[[45_008_001, 45_008_039]], &[Kind::Reference], 3) }).unwrap();
        assert!(en.iter().all(|q| q.options.iter().all(|o| o.starts_with("Romans 8:"))), "{en:?}");
    }

    /// Against the real content package (`SOZZINI_CONTENT_DIR` or `content/`); skipped without it.
    #[test]
    fn drafts_from_the_real_package_quote_only_the_free_edition() {
        let Some(store) = crate::release_tests::content() else { return };
        for (version, lang, range, book) in [("LUT1912", "de", [45_008_000, 45_008_000], "Römer"), ("KJV", "en", [43_003_001, 43_003_036], "John"), ("PLBG", "pl", [19_023_000, 19_023_000], "Psalmów")] {
            let r = GenRequest { version: version.into(), ranges: vec![range], kinds: ALL.to_vec(), count: 20, lang: lang.into(), seed: 1 };
            let qs = store.with(locate_version(version), |c| generate(c, &r)).unwrap();
            assert!(qs.len() >= 4, "{version}: {} drafts", qs.len());
            let body = quiz::Body { version: version.into(), lang: lang.into(), questions: qs.clone(), ..Default::default() };
            quiz::check_body(&body).unwrap_or_else(|e| panic!("{version}: {e}"));
            // Every verse text is the edition's own text of the question's verse; nothing else is quoted.
            store
                .with(locate_version(version), |c| {
                    let vid = version_id(c, version)?;
                    for q in &qs {
                        let [a, _] = q.range.unwrap();
                        let text: String = c.query_row("SELECT text FROM verse WHERE version_id = ?1 AND canon_id = ?2", params![vid, a], |r| r.get(0))?;
                        assert_eq!(q.verse, tidy(&text), "{version} {a}");
                        assert!(q.prompt.chars().count() <= quiz::MAX_PROMPT);
                        let free = q.prompt.starts_with(&q.verse) || q.prompt == q.verse || q.prompt.contains(GAP) || q.kind == Kind::TrueFalse;
                        assert!(free, "{version}: {}", q.prompt);
                        if q.kind == Kind::Book {
                            assert_eq!(q.options[q.answer as usize], book);
                        }
                    }
                    Ok(())
                })
                .unwrap();
        }
        // a protected work or an unknown edition is never a source
        assert!(check_request(&GenRequest { version: "RAKOW".into(), ranges: vec![[45_008_000, 45_008_000]], kinds: ALL.to_vec(), count: 5, lang: "de".into(), seed: 1 }).is_err());
        // no draft text comes from the protected library: a sample of work text never shows up
        let sample: Vec<String> = store
            .with(crate::content::Db::Library, |c| {
                let mut stmt = c.prepare("SELECT json_extract(json, '$.text') FROM block WHERE length(json_extract(json, '$.text')) > 80 LIMIT 50")?;
                let rows = stmt.query_map([], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
                Ok(rows)
            })
            .unwrap_or_default();
        let r = GenRequest { version: "LUT1912".into(), ranges: vec![[43_001_000, 43_001_000]], kinds: ALL.to_vec(), count: 30, lang: "de".into(), seed: 3 };
        let qs = store.with(locate_version("LUT1912"), |c| generate(c, &r)).unwrap();
        for s in &sample {
            let probe: String = s.chars().take(60).collect();
            assert!(qs.iter().all(|q| !q.prompt.contains(&probe) && !q.verse.contains(&probe) && q.options.iter().all(|o| !o.contains(&probe))));
        }
    }
}
