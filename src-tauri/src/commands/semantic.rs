//! Meaning-based features (FEATURES L14, L15, L19, L21–L24, B21, B22; decisions D2, D3).
//!
//! Data: `semantic.szdb` is the `semantic.db` of the Socinus Bible pipeline (ADR 0086 there):
//! static Model2Vec embeddings of `minishlab/potion-multilingual-128M` (distilled from bge-m3, MIT),
//! pruned to the word pieces of our texts, PCA to `dim` (128) dimensions, int8. One vector per work
//! paragraph (`block.id` of `library.szdb`, seven languages) and one per verse and language
//! (`canon_id`; de = Luther 1912 + Elberfelder 1905, en = KJV + BSB, pl = Gdańska).
//!
//! The file also carries the tokenizer inventory (pieces, Unigram scores, piece vectors), so the
//! query vector is computed here, offline and in pure Rust, exactly like the mobile app does in
//! TypeScript (`@socinus/schema/semantic.ts`): NFKC, split at whitespace and ASCII punctuation,
//! Unigram Viterbi per word with the `▁` prefix, sum of the piece vectors, unit length. Ranking is
//! the cosine, two-stage (first 40 principal components, then all dimensions for 1,000 candidates).
//!
//! Nothing is generated anywhere (D2): every result is an existing verse or paragraph. Cited answers
//! return at most [`ANSWER_EXCERPTS`] excerpts of at most [`ANSWER_CHARS`] UTF-16 units per call
//! (D3); every excerpt passes `guard::check_read`. Typo tolerance suggests words from the
//! vocabulary of the searched text, never invents one.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, LazyLock, OnceLock};
use std::time::Instant;

use parking_lot::Mutex;
use rusqlite::{params_from_iter, types::Value, Connection};
use serde::{Deserialize, Serialize};
use tauri::State;
use unicode_normalization::UnicodeNormalization;

use crate::commands::bible::{locate_version, version_id};
use crate::commands::{blocking, build_keyed, build_once, KeyedSlots};
use crate::commands::guide::{make_excerpt, Excerpt};
use crate::content::{ContentError, ContentStore, Db, Result};
use crate::guard::{block_text, check_read, ReadKind};
use crate::AppState;

/// Work languages in the order of `doc_langs` (index = language code of a paragraph).
pub const LANGS: [&str; 7] = ["de", "en", "es", "fr", "it", "nl", "pl"];
/// `doc_langs` value of a verse: this plus the index of its language in [`LANGS`].
pub const VERSE_LANG: u8 = 128;
/// Format of `semantic.db` this code reads.
const FORMAT_VERSION: &str = "1";
/// First ranking stage: dot product over the leading principal components.
const PREFIX_DIMS: usize = 40;
/// Candidates re-scored with all dimensions.
const CANDIDATES: usize = 1000;
/// Most hits per list of a concept search.
pub const MAX_LIMIT: usize = 50;
/// Excerpt length of a work hit in the concept search (as in the literal search).
pub const HIT_CHARS: usize = 200;
/// Cited answers (D3): excerpts per call and their length in UTF-16 units.
pub const ANSWER_EXCERPTS: usize = 3;
pub const ANSWER_CHARS: usize = 300;
/// "More" can be asked until this many excerpts of one question were shown.
pub const ANSWER_MAX_CURSOR: usize = 30;
/// Matching verses shown with an answer.
const ANSWER_VERSES: usize = 8;
/// Minimum length of a paragraph used as an answer excerpt (characters).
pub(crate) const ANSWER_MIN_CHARS: usize = 100;
/// Words kept in the encoding cache before it starts afresh.
const WORD_CACHE: usize = 200_000;
/// Prefix terms matching more rows than this fall back to the exact word.
const PREFIX_MAX_ROWS: i64 = 3000;
/// Unknown character in the Unigram model: `min_score - 10`.
const UNKNOWN_PENALTY: f32 = 10.0;
/// Word start marker of the Metaspace pre-tokenizer.
const WORD_START: char = '▁';
/// Characters the base model surrounds with spaces before tokenizing.
const SPLIT_PUNCTUATION: &str = "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~";

fn err(msg: &str) -> ContentError {
    ContentError::Other(msg.to_string())
}

// ---------------------------------------------------------------------------------------------
// Index

/// In-memory semantic index (≈ 25 MB, loaded on first use, kept for the process).
pub struct SemanticIndex {
    dim: usize,
    lowercase: bool,
    /// Every prefix of every piece; the value is the piece id when the prefix is a piece itself.
    /// Lets the Viterbi search stop extending a span as soon as no piece can start like it.
    prefixes: HashMap<String, Option<u32>>,
    scores: Vec<f32>,
    /// Longest piece in chars.
    max_len: usize,
    unknown: f32,
    /// The bare `▁` piece (does not carry meaning).
    bare: Option<u32>,
    /// Does the piece contain a letter or digit?
    wordy: Vec<bool>,
    /// Piece ids of words seen before (excerpts embed the same paragraphs again and again).
    words: Mutex<HashMap<String, Vec<u32>>>,
    piece_vectors: Vec<i8>,
    piece_scales: Vec<f32>,
    docs: Vec<i8>,
    refs: Vec<i32>,
    /// `[from, to)` per `doc_langs` value; each value lies in one run.
    ranges: HashMap<u8, (usize, usize)>,
    /// Document of each work paragraph (`block.id` → index).
    block_docs: HashMap<i32, usize>,
}

fn read_part(c: &Connection, name: &str) -> Result<Vec<u8>> {
    let mut stmt = c.prepare("SELECT data FROM part WHERE name = ?1 ORDER BY ordinal")?;
    let mut out = Vec::new();
    let rows = stmt.query_map([name], |r| r.get::<_, Vec<u8>>(0))?;
    for chunk in rows {
        out.extend_from_slice(&chunk?);
    }
    if out.is_empty() {
        return Err(ContentError::Other(format!("semantic.szdb: part {name} missing")));
    }
    Ok(out)
}

fn f32s(bytes: &[u8]) -> Vec<f32> {
    bytes.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect()
}

fn i8s(bytes: Vec<u8>) -> Vec<i8> {
    bytes.into_iter().map(|b| b as i8).collect()
}

impl SemanticIndex {
    pub fn load(store: &ContentStore) -> Result<SemanticIndex> {
        if !store.has(Db::Semantic) {
            return Err(err("Die Bedeutungssuche ist nicht installiert (semantic.szdb fehlt)."));
        }
        store.with(Db::Semantic, |c| {
            let meta = |key: &str| -> Result<String> {
                c.query_row("SELECT value FROM meta WHERE key = ?1", [key], |r| r.get::<_, String>(0))
                    .map_err(|_| ContentError::Other(format!("semantic.szdb: meta {key} missing")))
            };
            if meta("format_version")? != FORMAT_VERSION {
                return Err(err("semantic.szdb: unknown format version"));
            }
            let dim: usize = meta("dim")?.parse().map_err(|_| err("semantic.szdb: bad dim"))?;
            let lowercase = matches!(meta("lowercase")?.as_str(), "1" | "true");
            let pieces_raw = read_part(c, "pieces")?;
            let pieces: Vec<&str> = std::str::from_utf8(&pieces_raw).map_err(|_| err("semantic.szdb: pieces not UTF-8"))?.split('\n').collect();
            let scores = f32s(&read_part(c, "piece_scores")?);
            let piece_vectors = i8s(read_part(c, "piece_vectors")?);
            let piece_scales = f32s(&read_part(c, "piece_scales")?);
            let docs = i8s(read_part(c, "doc_vectors")?);
            let refs: Vec<i32> = read_part(c, "doc_refs")?.chunks_exact(4).map(|b| i32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
            let langs = read_part(c, "doc_langs")?;
            let n = pieces.len();
            if scores.len() != n || piece_scales.len() != n || piece_vectors.len() != n * dim {
                return Err(err("semantic.szdb: piece tables do not match"));
            }
            if docs.len() != refs.len() * dim || langs.len() != refs.len() {
                return Err(err("semantic.szdb: document tables do not match"));
            }
            let mut prefixes: HashMap<String, Option<u32>> = HashMap::with_capacity(n * 3);
            let mut max_len = 1;
            let mut min_score = 0f32;
            for (i, p) in pieces.iter().enumerate() {
                let mut prefix = String::new();
                for c in p.chars() {
                    prefix.push(c);
                    prefixes.entry(prefix.clone()).or_insert(None);
                }
                prefixes.insert((*p).to_string(), Some(i as u32));
                max_len = max_len.max(p.chars().count());
                min_score = min_score.min(scores[i]);
            }
            let mut ranges: HashMap<u8, (usize, usize)> = HashMap::new();
            let mut start = 0;
            for i in 1..=langs.len() {
                if i == langs.len() || langs[i] != langs[start] {
                    if ranges.insert(langs[start], (start, i)).is_some() {
                        return Err(err("semantic.szdb: language ranges are not contiguous"));
                    }
                    start = i;
                }
            }
            let bare = prefixes.get(&WORD_START.to_string()).copied().flatten();
            let wordy = pieces.iter().map(|p| p.chars().any(char::is_alphanumeric)).collect();
            let block_docs = (0..refs.len()).filter(|&d| langs[d] < VERSE_LANG).map(|d| (refs[d], d)).collect();
            Ok(SemanticIndex {
                block_docs,
                wordy,
                words: Mutex::new(HashMap::new()),
                dim,
                lowercase,
                prefixes,
                scores,
                max_len,
                unknown: min_score - UNKNOWN_PENALTY,
                bare,
                piece_vectors,
                piece_scales,
                docs,
                refs,
                ranges,
            })
        })
    }

    /// Word pieces of `▁word` by Unigram Viterbi; unknown characters are dropped.
    fn encode_word(&self, word: &str, out: &mut Vec<u32>) {
        let symbol: Vec<char> = std::iter::once(WORD_START).chain(word.chars()).collect();
        let len = symbol.len();
        let mut best = vec![f32::NEG_INFINITY; len + 1];
        let mut from = vec![0usize; len + 1];
        let mut piece: Vec<Option<u32>> = vec![None; len + 1];
        best[0] = 0.0;
        let mut buf = String::new();
        for start in 0..len {
            let base = best[start];
            if base == f32::NEG_INFINITY {
                continue;
            }
            let mut covers_char = false;
            buf.clear();
            for span in 1..=self.max_len.min(len - start) {
                buf.push(symbol[start + span - 1]);
                let id = match self.prefixes.get(buf.as_str()) {
                    None => break,
                    Some(None) => continue,
                    Some(Some(id)) => *id,
                };
                if span == 1 {
                    covers_char = true;
                }
                let score = base + self.scores[id as usize];
                if score > best[start + span] {
                    best[start + span] = score;
                    from[start + span] = start;
                    piece[start + span] = Some(id);
                }
            }
            if !covers_char {
                let score = base + self.unknown;
                if score > best[start + 1] {
                    best[start + 1] = score;
                    from[start + 1] = start;
                    piece[start + 1] = None;
                }
            }
        }
        let mut reversed = Vec::new();
        let mut end = len;
        while end > 0 {
            if let Some(id) = piece[end] {
                reversed.push(id);
            }
            end = from[end];
        }
        out.extend(reversed.into_iter().rev());
    }

    /// Piece ids of a text (NFKC, words split like the base model's normalizer).
    pub fn encode(&self, text: &str) -> Vec<u32> {
        let mut out = Vec::new();
        let mut cache = self.words.lock();
        if cache.len() > WORD_CACHE {
            cache.clear();
        }
        for word in semantic_words(text, self.lowercase) {
            if let Some(ids) = cache.get(&word) {
                out.extend_from_slice(ids);
                continue;
            }
            let mut ids = Vec::new();
            self.encode_word(&word, &mut ids);
            out.extend_from_slice(&ids);
            cache.insert(word, ids);
        }
        out
    }

    /// Unit vector of a text and the number of meaning-carrying pieces (0 = nothing to search).
    pub fn embed(&self, text: &str) -> (Vec<f32>, usize) {
        let ids = self.encode(text);
        let mut v = vec![0f32; self.dim];
        let mut carrying = 0;
        for id in ids {
            // Punctuation pieces and the bare `▁` shape the vector but carry no meaning of their own.
            if Some(id) != self.bare && self.wordy[id as usize] {
                carrying += 1;
            }
            let scale = self.piece_scales[id as usize];
            let row = &self.piece_vectors[id as usize * self.dim..(id as usize + 1) * self.dim];
            for (x, &p) in v.iter_mut().zip(row) {
                *x += p as f32 * scale;
            }
        }
        normalize(&mut v);
        (v, carrying)
    }

    /// Vector of a stored document as a unit query.
    pub(crate) fn doc_vector(&self, index: usize) -> Vec<f32> {
        let mut v: Vec<f32> = self.docs[index * self.dim..(index + 1) * self.dim].iter().map(|&x| x as f32).collect();
        normalize(&mut v);
        v
    }

    /// Dot product over the first `dims` dimensions. Plain indexed loop with four accumulators: it
    /// is the hot loop of every ranking and stays fast in unoptimized builds too.
    fn dot(&self, doc: usize, q: &[f32], dims: usize) -> f32 {
        let row = &self.docs[doc * self.dim..doc * self.dim + dims];
        let q = &q[..dims];
        let (mut s0, mut s1, mut s2, mut s3) = (0f32, 0f32, 0f32, 0f32);
        let mut i = 0;
        while i + 4 <= dims {
            s0 += row[i] as f32 * q[i];
            s1 += row[i + 1] as f32 * q[i + 1];
            s2 += row[i + 2] as f32 * q[i + 2];
            s3 += row[i + 3] as f32 * q[i + 3];
            i += 4;
        }
        while i < dims {
            s0 += row[i] as f32 * q[i];
            i += 1;
        }
        (s0 + s1) + (s2 + s3)
    }

    /// Two-stage cosine ranking over the documents `[from, to)`: (document index, cosine).
    pub fn rank(&self, q: &[f32], (from, to): (usize, usize), k: usize) -> Vec<(usize, f32)> {
        self.rank_docs(q, from..to, k)
    }

    /// [`rank`](Self::rank) over any set of documents (the paragraphs of a scope).
    pub(crate) fn rank_docs(&self, q: &[f32], docs: impl ExactSizeIterator<Item = usize>, k: usize) -> Vec<(usize, f32)> {
        let prefix = PREFIX_DIMS.min(self.dim);
        let mut first: Vec<(f32, usize)> = Vec::with_capacity(docs.len());
        for d in docs {
            first.push((self.dot(d, q, prefix), d));
        }
        let keep = CANDIDATES.max(k).min(first.len());
        if keep < first.len() {
            first.select_nth_unstable_by(keep, |a, b| b.0.total_cmp(&a.0));
            first.truncate(keep);
        }
        let mut second: Vec<(usize, f32)> = first.into_iter().map(|(_, d)| (d, self.dot(d, q, self.dim) / 127.0)).collect();
        second.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
        second.truncate(k);
        second
    }

    fn range(&self, code: u8) -> Option<(usize, usize)> {
        self.ranges.get(&code).copied()
    }

    /// Documents of verses in `lang` (de, en, pl).
    fn verse_range(&self, lang: &str) -> Option<(usize, usize)> {
        let i = LANGS.iter().position(|l| *l == lang)?;
        self.range(VERSE_LANG + i as u8)
    }

    /// Documents of work paragraphs in `lang`.
    fn work_range(&self, lang: &str) -> Option<(usize, usize)> {
        let i = LANGS.iter().position(|l| *l == lang)?;
        self.range(i as u8)
    }

    /// Document of a verse (verses lie sorted by `canon_id` within their language).
    fn verse_doc(&self, lang: &str, canon_id: i64) -> Option<usize> {
        let (from, to) = self.verse_range(lang)?;
        let slice = &self.refs[from..to];
        slice.binary_search(&(canon_id as i32)).ok().map(|i| from + i)
    }

    pub fn ref_of(&self, doc: usize) -> i64 {
        self.refs[doc] as i64
    }

    /// Cosine between a stored document and a unit query.
    fn cosine(&self, doc: usize, q: &[f32]) -> f32 {
        self.dot(doc, q, self.dim) / 127.0
    }

    /// Document of a work paragraph (`None` for paragraphs without a vector).
    pub(crate) fn block_doc(&self, block_id: i64) -> Option<usize> {
        self.block_docs.get(&(block_id as i32)).copied()
    }

    /// Cosine between a work paragraph and a unit query (`None` for paragraphs without a vector).
    fn block_cosine(&self, block_id: i64, q: &[f32]) -> Option<f32> {
        self.block_docs.get(&(block_id as i32)).map(|&d| self.cosine(d, q))
    }

    /// Unit centroid of the query and the given documents (query expansion).
    fn expand(&self, q: &[f32], docs: &[usize], weight: f32) -> Vec<f32> {
        let mut v = q.to_vec();
        if docs.is_empty() {
            return v;
        }
        let f = weight / (docs.len() as f32 * 127.0);
        for &d in docs {
            for (x, &p) in v.iter_mut().zip(&self.docs[d * self.dim..(d + 1) * self.dim]) {
                *x += p as f32 * f;
            }
        }
        normalize(&mut v);
        v
    }
}

fn dot_f32(a: &[f32], b: &[f32]) -> f32 {
    let mut s = 0f32;
    for i in 0..a.len().min(b.len()) {
        s += a[i] * b[i];
    }
    s
}

fn normalize(v: &mut [f32]) {
    let sum: f32 = v.iter().map(|x| x * x).sum();
    if sum > 0.0 {
        let f = 1.0 / sum.sqrt();
        v.iter_mut().for_each(|x| *x *= f);
    }
}

/// Words as the base model's normalizer cuts them: NFKC, optional lowercase, ASCII punctuation as
/// words of its own, split at whitespace.
pub fn semantic_words(text: &str, lowercase: bool) -> Vec<String> {
    let mut normalized: String = text.nfkc().collect();
    if lowercase {
        normalized = normalized.to_lowercase();
    }
    let mut words = Vec::new();
    let mut current = String::new();
    for c in normalized.chars() {
        if SPLIT_PUNCTUATION.contains(c) {
            if !current.is_empty() {
                words.push(std::mem::take(&mut current));
            }
            words.push(c.to_string());
        } else if c.is_whitespace() {
            if !current.is_empty() {
                words.push(std::mem::take(&mut current));
            }
        } else {
            current.push(c);
        }
    }
    if !current.is_empty() {
        words.push(current);
    }
    words
}

static INDEX: OnceLock<Arc<SemanticIndex>> = OnceLock::new();
static INDEX_GATE: Mutex<()> = Mutex::new(());

/// The process-wide index; loaded on first use, by one caller (others wait for it).
pub fn index(store: &ContentStore) -> Result<Arc<SemanticIndex>> {
    build_once(&INDEX, &INDEX_GATE, || Ok(Arc::new(SemanticIndex::load(store)?))).cloned()
}

// ---------------------------------------------------------------------------------------------
// Languages, versions, texts

/// Verse language of the semantic index for a language code (de, en, pl; others → en).
pub fn verse_lang(lang: &str) -> &'static str {
    match lang {
        "de" => "de",
        "pl" => "pl",
        _ => "en",
    }
}

/// Work language for a language code (one of [`LANGS`], else en).
pub fn work_lang(lang: &str) -> &'static str {
    LANGS.iter().find(|l| **l == lang).copied().unwrap_or("en")
}

/// Free edition used to show verses of a language.
pub fn default_version(lang: &str) -> &'static str {
    match verse_lang(lang) {
        "de" => "LUT1912",
        "pl" => "PLBG",
        _ => "BSB",
    }
}

/// Edition and verse language for showing verses: the wanted free edition of a semantic language,
/// otherwise the default of `lang` (imported modules are not used for these lists).
fn display_version(store: &ContentStore, version: Option<&str>, lang: &str) -> Result<(String, &'static str)> {
    let free = |v: &str| {
        let db = locate_version(v);
        db == Db::Bible || (matches!(db, Db::Bibles | Db::Library) && store.has(db))
    };
    if let Some(v) = version.filter(|v| free(v)) {
        let vlang: Option<String> = store.with(locate_version(v), |c| {
            Ok(c.query_row("SELECT lang FROM version WHERE code = ?1", [v], |r| r.get(0)).ok())
        })?;
        if let Some(l) = vlang.filter(|l| ["de", "en", "pl"].contains(&l.as_str())) {
            return Ok((v.to_string(), verse_lang(&l)));
        }
    }
    let l = verse_lang(lang);
    Ok((default_version(l).to_string(), l))
}

struct VerseText {
    book: i64,
    chapter: i64,
    verse: i64,
    text: String,
}

/// Local reference and text of verses of a free edition, by `canon_id`.
fn verse_texts(store: &ContentStore, version: &str, canon_ids: &[i64]) -> Result<HashMap<i64, VerseText>> {
    if canon_ids.is_empty() {
        return Ok(HashMap::new());
    }
    store.with(locate_version(version), |c| {
        let vid = version_id(c, version)?;
        let marks = vec!["?"; canon_ids.len()].join(",");
        let mut stmt = c.prepare(&format!(
            "SELECT canon_id, local_book, local_chapter, local_verse, text FROM verse WHERE version_id = ? AND canon_id IN ({marks})"
        ))?;
        let params: Vec<Value> = std::iter::once(Value::Integer(vid)).chain(canon_ids.iter().map(|&c| Value::Integer(c))).collect();
        let mut out = HashMap::new();
        let rows = stmt.query_map(params_from_iter(params.iter()), |r| {
            Ok((r.get::<_, i64>(0)?, VerseText { book: r.get(1)?, chapter: r.get(2)?, verse: r.get(3)?, text: r.get(4)? }))
        })?;
        for row in rows {
            let (canon, v) = row?;
            // Several local verses may map to one canon id: keep the first.
            out.entry(canon).or_insert(v);
        }
        Ok(out)
    })
}

struct BlockRow {
    block_id: i64,
    ordinal: i64,
    section_id: i64,
    section_title: Option<String>,
    work_id: i64,
    work_title: String,
    author: Option<String>,
    text: String,
}

/// Paragraphs with their section and work (internal; callers bound what leaves this module).
fn block_rows(c: &Connection, ids: &[i64]) -> Result<HashMap<i64, BlockRow>> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let list = ids.iter().map(i64::to_string).collect::<Vec<_>>().join(",");
    let mut stmt = c.prepare(&format!(
        "SELECT b.id, b.ordinal, s.id, s.title, w.id, w.title, w.author, b.json
           FROM block b JOIN section s ON s.id = b.section_id JOIN work w ON w.id = s.work_id
          WHERE b.id IN ({list})"
    ))?;
    let rows = stmt.query_map([], |r| {
        Ok(BlockRow {
            block_id: r.get(0)?,
            ordinal: r.get(1)?,
            section_id: r.get(2)?,
            section_title: r.get(3)?,
            work_id: r.get(4)?,
            work_title: r.get(5)?,
            author: r.get(6)?,
            text: block_text(&r.get::<_, String>(7)?),
        })
    })?;
    let mut out = HashMap::new();
    for row in rows {
        let b = row?;
        out.insert(b.block_id, b);
    }
    Ok(out)
}

/// Sentence spans of a text in UTF-16 units (cut after `.`, `!`, `?`, `;`, `:` followed by a space).
fn sentences(text: &str) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    let mut start = 0usize;
    let mut pos = 0usize;
    let mut prev_end = false;
    for c in text.chars() {
        let w = c.len_utf16();
        if prev_end && c.is_whitespace() {
            if pos > start {
                out.push((start, pos));
            }
            start = pos + w;
        }
        prev_end = matches!(c, '.' | '!' | '?' | ';' | ':');
        pos += w;
    }
    if pos > start {
        out.push((start, pos));
    }
    out
}

fn utf16_slice(text: &str, (s, e): (usize, usize)) -> String {
    let u: Vec<u16> = text.encode_utf16().collect();
    String::from_utf16_lossy(&u[s.min(u.len())..e.min(u.len())])
}

/// Folded stems of the content words of a query, for picking the sentence that uses them.
pub(crate) fn query_stems(text: &str) -> Vec<String> {
    text.split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.chars().count() >= 4 && !STOPWORDS.contains(&w.to_lowercase().as_str()))
        .map(|w| {
            let f = vocab_fold(w);
            let n = f.chars().count();
            if n >= 6 { f.chars().take(n - 1).collect() } else { f }
        })
        .collect()
}

/// Excerpt of a paragraph around one sentence (highlighted): the first sentence using most of the
/// query's words (`stems`), otherwise the one closest in meaning to `q`. A paragraph of a single
/// sentence is shown whole without a highlight.
pub(crate) fn best_excerpt(idx: &SemanticIndex, text: &str, stems: &[String], q: &[f32], max: usize) -> Excerpt {
    let spans = sentences(text);
    if spans.len() <= 1 {
        return make_excerpt(text, 0, 0, max);
    }
    if !stems.is_empty() {
        let mut best = (0usize, (0, 0));
        for &span in &spans {
            let folded = vocab_fold(&utf16_slice(text, span));
            let n = stems.iter().filter(|st| folded.contains(st.as_str())).count();
            if n > best.0 {
                best = (n, span);
            }
        }
        if best.0 > 0 {
            return make_excerpt(text, best.1 .0, best.1 .1, max);
        }
    }
    let best = spans
        .iter()
        .map(|&span| {
            let (v, n) = idx.embed(&utf16_slice(text, span));
            let score = if n == 0 { -1.0 } else { dot_f32(&v, q) };
            (span, score)
        })
        .max_by(|a, b| a.1.total_cmp(&b.1))
        .map(|(span, _)| span)
        .unwrap_or((0, 0));
    make_excerpt(text, best.0, best.1, max)
}

// ---------------------------------------------------------------------------------------------
// Concept search (L19, L22, L23)

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ConceptScope {
    Bible,
    Works,
    All,
}

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ConceptVerse {
    pub book: i64,
    pub chapter: i64,
    pub verse: i64,
    pub canon_id: i64,
    pub text: String,
    /// Cosine similarity to the query (0 … 1).
    pub score: f32,
    /// Number of the best-matching work paragraphs that cite this verse.
    pub cited: u32,
    /// A section heading (BSB) above this verse that matches the query.
    pub heading: Option<String>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ConceptWork {
    pub work_id: i64,
    pub work_title: String,
    pub author: Option<String>,
    pub section_id: i64,
    pub section_title: Option<String>,
    pub block_id: i64,
    pub excerpt: Excerpt,
    pub score: f32,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ConceptResult {
    /// Edition the verses are shown in.
    pub version: String,
    /// Language of the verse vectors and of the works searched.
    pub verse_lang: String,
    pub work_lang: String,
    /// The query has no known word pieces: nothing was searched.
    pub no_meaning: bool,
    pub verses: Vec<ConceptVerse>,
    pub works: Vec<ConceptWork>,
    pub ms: u64,
}

/// Verses of a free edition for `(canon_id, score)` pairs, in the given order (missing verses dropped).
fn verses_for(store: &ContentStore, version: &str, hits: &[(i64, f32)]) -> Result<Vec<ConceptVerse>> {
    let canons: Vec<i64> = hits.iter().map(|h| h.0).collect();
    let texts = verse_texts(store, version, &canons)?;
    Ok(hits
        .iter()
        .filter_map(|&(canon_id, score)| {
            let v = texts.get(&canon_id)?;
            Some(ConceptVerse { book: v.book, chapter: v.chapter, verse: v.verse, canon_id, text: v.text.clone(), score, cited: 0, heading: None })
        })
        .collect())
}

/// Weighted reciprocal rank fusion of ranked id lists, best first.
fn fuse(lists: &[(&[i64], f64)]) -> Vec<i64> {
    let mut score: HashMap<i64, f64> = HashMap::new();
    for (list, weight) in lists {
        for (rank, id) in list.iter().enumerate() {
            *score.entry(*id).or_default() += weight / (RRF_K + rank as f64);
        }
    }
    let mut ids: Vec<(i64, f64)> = score.into_iter().collect();
    ids.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
    ids.into_iter().map(|x| x.0).collect()
}

/// Rank constant of the fusion (the usual 60).
const RRF_K: f64 = 60.0;
/// Work paragraphs taken from each ranking before fusing.
const WORK_POOL: usize = 200;

/// Fused block ids and closest documents of [`work_pool`].
type Pool = (Vec<i64>, Vec<usize>);

/// Work paragraphs of one language for a query: block ids with meaning (cosine) and words (BM25)
/// fused, and the documents of the closest paragraphs by meaning alone (best first).
fn work_pool(store: &ContentStore, idx: &SemanticIndex, q: &[f32], text: &str, wlang: &str) -> Result<Pool> {
    let Some(range) = idx.work_range(wlang) else { return Ok((Vec::new(), Vec::new())) };
    let docs: Vec<usize> = idx.rank(q, range, WORK_POOL).into_iter().map(|h| h.0).collect();
    let semantic: Vec<i64> = docs.iter().map(|&d| idx.ref_of(d)).collect();
    let lexical = lexical_blocks(store, text, wlang, WORK_POOL)?;
    Ok((fuse(&[(&semantic, 1.0), (&lexical, 0.8)]), docs))
}

/// Excerpts of work paragraphs in the given order (each counts against the read throttle).
fn works_for(store: &ContentStore, idx: &SemanticIndex, ids: &[i64], (text, q): (&str, &[f32]), max: usize) -> Result<Vec<ConceptWork>> {
    let stems = query_stems(text);
    let rows = store.with(Db::Library, |c| block_rows(c, ids))?;
    let out: Vec<ConceptWork> = ids
        .iter()
        .filter_map(|id| {
            let b = rows.get(id)?;
            Some(ConceptWork {
                work_id: b.work_id,
                work_title: b.work_title.clone(),
                author: b.author.clone(),
                section_id: b.section_id,
                section_title: b.section_title.clone(),
                block_id: b.block_id,
                excerpt: best_excerpt(idx, &b.text, &stems, q, max),
                score: idx.block_cosine(b.block_id, q).unwrap_or(0.0),
            })
        })
        .collect();
    if !out.is_empty() {
        check_read(ReadKind::Excerpt, out.len() as u32)?;
    }
    Ok(out)
}

/// Verses cited by the given work paragraphs, weighted by the paragraph's rank: (canon_id, weight,
/// citing paragraphs). A paragraph cites the references in its own text and the verse its section
/// is about (the references in the section's heading, as in "Gen 3,22: Siehe, Adam …").
fn cited_verses(store: &ContentStore, blocks: &[i64]) -> Result<Vec<(i64, f64, u32)>> {
    if blocks.is_empty() {
        return Ok(Vec::new());
    }
    let refs = store.with(Db::Library, |c| {
        // Simple indexed lookups; a single join lets SQLite pick a plan scanning all references.
        let mut refs = c.prepare_cached("SELECT canon_from, canon_to FROM ref WHERE host_kind = 'block' AND host_id = ?1 AND confidence >= ?2")?;
        let mut section_of = c.prepare_cached("SELECT section_id FROM block WHERE id = ?1")?;
        let mut headings = c.prepare_cached("SELECT id FROM block WHERE section_id = ?1 AND type = 'h'")?;
        let min = crate::commands::library::REF_MIN_CONFIDENCE;
        let mut out = Vec::new();
        let mut sections = HashSet::new();
        for (rank, id) in blocks.iter().enumerate() {
            for row in refs.query_map(rusqlite::params![id, min], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))? {
                out.push((rank, row?));
            }
            let section: i64 = section_of.query_row([id], |r| r.get(0))?;
            if !sections.insert(section) {
                continue;
            }
            let heads = headings.query_map([section], |r| r.get::<_, i64>(0))?.collect::<std::result::Result<Vec<_>, _>>()?;
            for h in heads {
                for row in refs.query_map(rusqlite::params![h, min], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))? {
                    out.push((rank, row?));
                }
            }
        }
        Ok(out)
    })?;
    let mut acc: HashMap<i64, (f64, HashSet<usize>)> = HashMap::new();
    for (rank, (from, to)) in refs {
        // Whole chapters say nothing about a verse; short ranges count verse by verse.
        if from % 1000 == 0 {
            continue;
        }
        let span = if to >= from && to / 1000 == from / 1000 && to - from <= CITED_SPAN { from..=to } else { from..=from };
        let n = span.clone().count() as f64;
        for canon in span {
            let e = acc.entry(canon).or_default();
            e.0 += 1.0 / ((CITED_RANK_K + rank as f64) * n.sqrt());
            e.1.insert(rank);
        }
    }
    let mut list: Vec<(i64, f64, u32)> = acc.into_iter().map(|(c, (w, r))| (c, w, r.len() as u32)).collect();
    list.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
    Ok(list)
}

/// A cited range counts verse by verse up to this many verses.
const CITED_SPAN: i64 = 4;
/// Rank constant for weighting citations of the best paragraphs.
const CITED_RANK_K: f64 = 5.0;
/// Work paragraphs whose citations feed the Bible ranking.
const CITING_BLOCKS: usize = 40;
/// Work paragraphs averaged into the expanded query.
const EXPAND_DOCS: usize = 8;
/// Weight of their centroid against the query.
const EXPAND_WEIGHT: f32 = 1.5;

/// BSB section headings with their first verse and vector (built on first use; English, free text).
struct Heading {
    canon_id: i64,
    text: String,
    vector: Vec<f32>,
}

static HEADINGS: OnceLock<Vec<Heading>> = OnceLock::new();
static HEADINGS_GATE: Mutex<()> = Mutex::new(());

fn headings(store: &ContentStore, idx: &SemanticIndex) -> Result<&'static [Heading]> {
    build_once(&HEADINGS, &HEADINGS_GATE, || build_headings(store, idx)).map(Vec::as_slice)
}

fn build_headings(store: &ContentStore, idx: &SemanticIndex) -> Result<Vec<Heading>> {
    let rows = store.with(Db::Bible, |c| {
        let mut stmt = c.prepare(
            "SELECT v.canon_id, h.text FROM verse_heading h JOIN version x ON x.id = h.version_id
               JOIN verse v ON v.version_id = h.version_id AND v.local_book = h.local_book AND v.local_chapter = h.local_chapter AND v.local_verse = h.local_verse
              WHERE x.code = 'BSB' AND h.text NOT LIKE '(%'",
        )?;
        let v = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?.collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(v)
    });
    // Older packages have no heading table: event search then relies on the verses alone.
    let list: Vec<Heading> = rows
        .unwrap_or_default()
        .into_iter()
        .filter_map(|(canon_id, text)| {
            let (vector, n) = idx.embed(&text);
            (n > 0).then_some(Heading { canon_id, text, vector })
        })
        .collect();
    Ok(list)
}

/// Headings closest to the query: (canon_id of the first verse, heading).
fn heading_hits<'a>(heads: &'a [Heading], q: &[f32], k: usize) -> Vec<(i64, &'a str)> {
    let mut scored: Vec<(f32, &Heading)> = Vec::with_capacity(heads.len());
    for h in heads {
        scored.push((dot_f32(&h.vector, q), h));
    }
    scored.sort_by(|a, b| b.0.total_cmp(&a.0));
    scored.into_iter().take(k).filter(|s| s.0 >= HEADING_MIN).map(|(_, h)| (h.canon_id, h.text.as_str())).collect()
}

/// Headings below this cosine are ignored.
const HEADING_MIN: f32 = 0.55;
/// Headings taken into the Bible ranking.
const HEADING_POOL: usize = 12;

/// Bible ranking of a concept (L19, L22, L23), fused from four extractive signals:
/// 1. cosine of the verse vectors to the query;
/// 2. cosine to the query expanded by the closest work paragraphs (the works use the theological
///    vocabulary — "Trinität" — whose words the verses lack);
/// 3. verses cited by the best-matching work paragraphs (meaning and words fused);
/// 4. verses under a matching BSB section heading (events: "Jesus walks on water").
///
/// The share of query words that occur in the Bible (`literal`, 0 … 1) moves the weight between
/// the verse vectors (Bible words: "Hirte", "Wasser") and the works (doctrinal terms: "Trinität").
/// `pool` is the work pool of the verse language when the caller already has it. `question`:
/// a whole question shares its common words (Jesus, Christ, God) with countless verses, so the
/// verses the closest works cite lead regardless of how literal the wording is.
fn bible_ranking(
    store: &ContentStore,
    idx: &SemanticIndex,
    q: &[f32],
    text: &str,
    (vlang, version): (&str, &str),
    (pool, question): (Option<&Pool>, bool),
    limit: usize,
) -> Result<Vec<(i64, f32, u32, Option<String>)>> {
    let Some(range) = idx.verse_range(vlang) else { return Ok(Vec::new()) };
    let depth = (limit * 3).max(60);
    let direct: Vec<i64> = idx.rank(q, range, depth).into_iter().map(|h| idx.ref_of(h.0)).collect();
    let wlang = work_lang(vlang);
    let own;
    let (blocks, work_docs) = match pool {
        Some(p) => p,
        None => {
            own = work_pool(store, idx, q, text, wlang)?;
            &own
        }
    };
    let q_exp = idx.expand(q, &work_docs[..work_docs.len().min(EXPAND_DOCS)], EXPAND_WEIGHT);
    let expanded: Vec<i64> = idx.rank(&q_exp, range, depth).into_iter().map(|h| idx.ref_of(h.0)).collect();
    let mut cited = cited_verses(store, &blocks[..blocks.len().min(CITING_BLOCKS)])?;
    if cited.is_empty() && wlang != "en" {
        // Works of some languages (pl) carry no Bible references yet: take the citations of the
        // English works closest to the query (the vectors are multilingual).
        let (en, _) = work_pool(store, idx, q, text, "en")?;
        cited = cited_verses(store, &en[..en.len().min(CITING_BLOCKS)])?;
    }
    let cited_ids: Vec<i64> = cited.iter().take(depth).map(|c| c.0).collect();
    let heads = headings(store, idx)?;
    let head_hits = heading_hits(heads, q, HEADING_POOL);
    let head_ids: Vec<i64> = head_hits.iter().map(|h| h.0).collect();
    let literal = if question { 0.0 } else { bible_literal_share(store, version, text)? };
    let fused = fuse(&[(&direct, 0.3 + 0.9 * literal), (&expanded, 1.0), (&cited_ids, 2.0 - literal), (&head_ids, 1.2)]);
    let cited_count: HashMap<i64, u32> = cited.iter().map(|c| (c.0, c.2)).collect();
    let head_text: HashMap<i64, &str> = head_hits.into_iter().collect();
    Ok(fused
        .into_iter()
        .filter(|c| idx.verse_doc(vlang, *c).is_some())
        .take(limit)
        .map(|c| {
            let score = idx.verse_doc(vlang, c).map(|d| idx.cosine(d, q)).unwrap_or(0.0);
            (c, score, cited_count.get(&c).copied().unwrap_or(0), head_text.get(&c).map(|s| s.to_string()))
        })
        .collect())
}

/// [`bible_ranking`] with the verse texts of `version`.
fn ranked_verses(
    store: &ContentStore,
    idx: &SemanticIndex,
    q: &[f32],
    text: &str,
    (vlang, version): (&str, &str),
    pool: (Option<&Pool>, bool),
    limit: usize,
) -> Result<Vec<ConceptVerse>> {
    let ranked = bible_ranking(store, idx, q, text, (vlang, version), pool, limit)?;
    let hits: Vec<(i64, f32)> = ranked.iter().map(|r| (r.0, r.1)).collect();
    let mut verses = verses_for(store, version, &hits)?;
    let extra: HashMap<i64, (u32, Option<String>)> = ranked.into_iter().map(|r| (r.0, (r.2, r.3))).collect();
    for v in &mut verses {
        if let Some((cited, heading)) = extra.get(&v.canon_id) {
            v.cited = *cited;
            // Headings come from the BSB: shown only with English verses.
            v.heading = if vlang == "en" { heading.clone() } else { None };
        }
    }
    Ok(verses)
}

/// Verses and work paragraphs closest in meaning to `query` ("Trinität" finds verses without the word).
pub fn concept_search_in(store: &ContentStore, query: &str, scope: ConceptScope, lang: &str, version: Option<&str>, limit: usize) -> Result<ConceptResult> {
    let t0 = Instant::now();
    let limit = limit.clamp(1, MAX_LIMIT);
    let idx = index(store)?;
    let (version, vlang) = display_version(store, version, lang)?;
    let wlang = work_lang(lang);
    let mut out = ConceptResult {
        version,
        verse_lang: vlang.into(),
        work_lang: wlang.into(),
        no_meaning: false,
        verses: Vec::new(),
        works: Vec::new(),
        ms: 0,
    };
    let query: String = query.chars().take(500).collect();
    let (q, carrying) = idx.embed(&query);
    if carrying == 0 {
        out.no_meaning = true;
        return Ok(out);
    }
    let pool = if scope != ConceptScope::Bible { Some(work_pool(store, &idx, &q, &query, wlang)?) } else { None };
    if scope != ConceptScope::Works {
        let shared = pool.as_ref().filter(|_| work_lang(vlang) == wlang);
        out.verses = ranked_verses(store, &idx, &q, &query, (vlang, &out.version), (shared, false), limit)?;
    }
    if let Some((blocks, _)) = &pool {
        out.works = works_for(store, &idx, &blocks[..blocks.len().min(limit)], (&query, &q), HIT_CHARS)?;
    }
    out.ms = t0.elapsed().as_millis() as u64;
    Ok(out)
}

// ---------------------------------------------------------------------------------------------
// Verses like this (L24, B22)

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SharedLemma {
    pub testament: String,
    pub strong: i64,
    pub lemma: Option<String>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SimilarVerse {
    #[serde(flatten)]
    pub verse: ConceptVerse,
    /// Original-language words both verses share (rare words only).
    pub shared: Vec<SharedLemma>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SimilarResult {
    pub version: String,
    pub source: Option<ConceptVerse>,
    pub verses: Vec<SimilarVerse>,
    pub ms: u64,
}

/// A shared lemma counts from this rarity on (occurrences in the whole Bible).
const SHARED_MAX_COUNT: i64 = 1500;
/// Ranking bonus per shared rare lemma, and its cap.
const SHARED_BONUS: f32 = 0.03;
const SHARED_BONUS_MAX: f32 = 0.09;
/// Semantic candidates re-ranked with shared lemmas.
const SIMILAR_POOL: usize = 120;

type Lemmas = HashMap<i64, HashSet<(String, i64)>>;

fn lemmas_of(c: &Connection, canons: &[i64]) -> Result<Lemmas> {
    let mut out: Lemmas = HashMap::new();
    if canons.is_empty() {
        return Ok(out);
    }
    let list = canons.iter().map(i64::to_string).collect::<Vec<_>>().join(",");
    let mut stmt = c.prepare(&format!("SELECT canon_id, testament, strong FROM src_word WHERE canon_id IN ({list}) AND strong IS NOT NULL"))?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?)))?;
    for row in rows {
        let (canon, t, s) = row?;
        out.entry(canon).or_default().insert((t, s));
    }
    Ok(out)
}

/// Rare lemmas among `wanted` with their lemma text.
fn rare_lemmas(c: &Connection, wanted: &HashSet<(String, i64)>) -> Result<HashMap<(String, i64), Option<String>>> {
    let mut out = HashMap::new();
    let mut count = c.prepare_cached("SELECT count(*) FROM src_word WHERE testament = ?1 AND strong = ?2")?;
    let mut lemma = c.prepare_cached("SELECT lemma FROM strong WHERE testament = ?1 AND number = ?2")?;
    for (t, s) in wanted {
        let n: i64 = count.query_row(rusqlite::params![t, s], |r| r.get(0))?;
        if n <= SHARED_MAX_COUNT {
            let l: Option<String> = lemma.query_row(rusqlite::params![t, s], |r| r.get(0)).ok().flatten();
            out.insert((t.clone(), *s), l);
        }
    }
    Ok(out)
}

/// Verses closest in meaning to a verse, re-ranked by shared rare original-language words.
pub fn similar_verses_in(store: &ContentStore, canon_id: i64, version: Option<&str>, lang: &str, limit: usize) -> Result<SimilarResult> {
    let t0 = Instant::now();
    let limit = limit.clamp(1, MAX_LIMIT);
    let idx = index(store)?;
    let (version, vlang) = display_version(store, version, lang)?;
    let doc = idx
        .verse_doc(vlang, canon_id)
        .or_else(|| ["en", "de", "pl"].iter().find_map(|l| idx.verse_doc(l, canon_id)))
        .ok_or_else(|| err("Für diesen Vers gibt es keinen Bedeutungsvektor."))?;
    let q = idx.doc_vector(doc);
    let range = idx.verse_range(vlang).ok_or_else(|| err("semantic.szdb: verses missing"))?;
    let pool: Vec<(usize, f32)> = idx.rank(&q, range, SIMILAR_POOL + 1).into_iter().filter(|h| idx.ref_of(h.0) != canon_id).collect();
    let canons: Vec<i64> = pool.iter().map(|h| idx.ref_of(h.0)).chain(std::iter::once(canon_id)).collect();
    let (lemmas, rare) = store.with(Db::Bible, |c| {
        let lemmas = lemmas_of(c, &canons)?;
        let own = lemmas.get(&canon_id).cloned().unwrap_or_default();
        let rare = rare_lemmas(c, &own)?;
        Ok((lemmas, rare))
    })?;
    let mut ranked: Vec<(usize, f32, Vec<SharedLemma>)> = pool
        .into_iter()
        .map(|(d, score)| {
            let mut shared: Vec<SharedLemma> = lemmas
                .get(&idx.ref_of(d))
                .map(|set| {
                    set.iter()
                        .filter_map(|k| rare.get(k).map(|l| SharedLemma { testament: k.0.clone(), strong: k.1, lemma: l.clone() }))
                        .collect()
                })
                .unwrap_or_default();
            shared.sort_by(|a, b| (&a.testament, a.strong).cmp(&(&b.testament, b.strong)));
            let bonus = (shared.len() as f32 * SHARED_BONUS).min(SHARED_BONUS_MAX);
            (d, score + bonus, shared)
        })
        .collect();
    ranked.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
    ranked.truncate(limit);
    let hits: Vec<(i64, f32)> = ranked.iter().map(|r| (idx.ref_of(r.0), r.1.min(1.0))).collect();
    let mut shared_of: HashMap<i64, Vec<SharedLemma>> = ranked.into_iter().map(|r| (idx.ref_of(r.0), r.2)).collect();
    let out = verses_for(store, &version, &hits)?
        .into_iter()
        .map(|v| SimilarVerse { shared: shared_of.remove(&v.canon_id).unwrap_or_default(), verse: v })
        .collect();
    let source = verses_for(store, &version, &[(canon_id, 1.0)])?.into_iter().next();
    Ok(SimilarResult { version, source, verses: out, ms: t0.elapsed().as_millis() as u64 })
}

// ---------------------------------------------------------------------------------------------
// Typo tolerance (L21)

/// Fold for the vocabulary: lowercase, umlauts and ß spelled out, diacritics removed.
pub(crate) fn vocab_fold(word: &str) -> String {
    let mut out = String::with_capacity(word.len());
    for c in word.to_lowercase().chars() {
        match c {
            'ä' => out.push_str("ae"),
            'ö' => out.push_str("oe"),
            'ü' => out.push_str("ue"),
            'ß' => out.push_str("ss"),
            'ł' => out.push('l'),
            c if c.is_ascii() => out.push(c),
            _ => out.extend(c.to_string().nfd().filter(|c| !('\u{300}'..='\u{36f}').contains(c))),
        }
    }
    out
}

/// Words of a text with their frequency: folded form → (most frequent spelling, count).
#[derive(Default)]
pub struct Vocabulary {
    words: HashMap<String, (String, u32)>,
    /// Folded words bucketed by length in chars.
    by_len: HashMap<usize, Vec<String>>,
}

impl Vocabulary {
    fn from_counts(counts: HashMap<String, HashMap<String, u32>>) -> Vocabulary {
        let mut v = Vocabulary::default();
        for (fold, forms) in counts {
            let total = forms.values().sum();
            // Prefer the lowercase spelling when present (sentence-initial capitals are noise).
            let best = forms
                .iter()
                .max_by(|a, b| a.1.cmp(b.1).then(b.0.cmp(a.0)))
                .map(|(f, _)| f.clone())
                .unwrap_or_default();
            v.by_len.entry(fold.chars().count()).or_default().push(fold.clone());
            v.words.insert(fold, (best, total));
        }
        v
    }

    fn add_text(counts: &mut HashMap<String, HashMap<String, u32>>, text: &str) {
        for w in text.split(|c: char| !c.is_alphanumeric()).filter(|w| w.chars().count() >= 2 && !w.chars().all(|c| c.is_ascii_digit())) {
            *counts.entry(vocab_fold(w)).or_default().entry(w.to_string()).or_default() += 1;
        }
    }

    pub fn contains(&self, word: &str) -> bool {
        self.words.contains_key(&vocab_fold(word))
    }

    /// Closest known word (edit distance 1, from 6 letters 2), most frequent first.
    pub fn suggest(&self, word: &str) -> Option<String> {
        let fold = vocab_fold(word);
        let n = fold.chars().count();
        if n < 3 || self.words.contains_key(&fold) {
            return None;
        }
        let max = if n >= 6 { 2 } else { 1 };
        let target: Vec<char> = fold.chars().collect();
        let mut best: Option<(usize, u32, &String)> = None;
        for len in n.saturating_sub(max)..=n + max {
            for cand in self.by_len.get(&len).into_iter().flatten() {
                let Some(d) = bounded_distance(&target, cand, max) else { continue };
                let count = self.words[cand].1;
                let better = match best {
                    None => true,
                    Some((bd, bc, _)) => d < bd || (d == bd && count > bc),
                };
                if better {
                    best = Some((d, count, cand));
                }
            }
        }
        best.map(|(_, _, f)| self.words[f].0.clone())
    }
}

/// Share of the content words of `text` (three letters or more) that occur in a free edition, by
/// stem ("Wassern" → "wasser*"), looked up in its full-text index; 1 without words.
fn bible_literal_share(store: &ContentStore, version: &str, text: &str) -> Result<f64> {
    let words: Vec<String> = text.split(|c: char| !c.is_alphanumeric()).filter(|w| w.chars().count() >= 3).map(vocab_fold).collect();
    if words.is_empty() {
        return Ok(1.0);
    }
    let table = format!("fts_bible_{}", version.to_lowercase());
    let known = store.with(Db::Bible, |c| {
        let mut n = 0;
        for w in &words {
            let len = w.chars().count();
            let stem: String = w.chars().take(if len >= 5 { len - 1 } else { len }).collect();
            let expr = format!("text_norm : \"{stem}\"*");
            // An edition without an index counts as knowing the word (the verse vectors then lead).
            let hit = c
                .query_row(&format!("SELECT 1 FROM {table} WHERE {table} MATCH ?1 LIMIT 1"), [&expr], |_| Ok(()))
                .map(|_| true)
                .or_else(|e| if matches!(e, rusqlite::Error::QueryReturnedNoRows) { Ok(false) } else { Ok::<bool, ContentError>(true) })?;
            n += usize::from(hit);
        }
        Ok(n)
    })?;
    Ok(known as f64 / words.len() as f64)
}

/// Optimal string alignment distance, `None` above `max`.
fn bounded_distance(a: &[char], b: &str, max: usize) -> Option<usize> {
    let b: Vec<char> = b.chars().collect();
    let (n, m) = (a.len(), b.len());
    if n.abs_diff(m) > max {
        return None;
    }
    let mut prev2 = vec![0usize; m + 1];
    let mut prev: Vec<usize> = (0..=m).collect();
    let mut cur = vec![0usize; m + 1];
    for i in 1..=n {
        cur[0] = i;
        let mut row_min = cur[0];
        for j in 1..=m {
            let cost = usize::from(a[i - 1] != b[j - 1]);
            let mut v = (prev[j] + 1).min(cur[j - 1] + 1).min(prev[j - 1] + cost);
            if i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1] {
                v = v.min(prev2[j - 2] + 1);
            }
            cur[j] = v;
            row_min = row_min.min(v);
        }
        if row_min > max {
            return None;
        }
        std::mem::swap(&mut prev2, &mut prev);
        std::mem::swap(&mut prev, &mut cur);
    }
    (prev[m] <= max).then_some(prev[m])
}

static BIBLE_VOCAB: LazyLock<KeyedSlots<Arc<Vocabulary>>> = LazyLock::new(Default::default);
static WORK_VOCAB: LazyLock<KeyedSlots<Arc<Vocabulary>>> = LazyLock::new(Default::default);

/// Vocabulary of a free edition (built once from its verses, by one caller per edition).
fn bible_vocab(store: &ContentStore, version: &str) -> Result<Arc<Vocabulary>> {
    build_keyed(&BIBLE_VOCAB, version, || {
        let counts = store.with(locate_version(version), |c| {
            let vid = version_id(c, version)?;
            let mut stmt = c.prepare("SELECT text FROM verse WHERE version_id = ?1")?;
            let mut counts = HashMap::new();
            for text in stmt.query_map([vid], |r| r.get::<_, String>(0))? {
                Vocabulary::add_text(&mut counts, &text?);
            }
            Ok(counts)
        })?;
        Ok(Arc::new(Vocabulary::from_counts(counts)))
    })
}

/// Vocabulary of the works of one language (built once, by one caller per language; only words
/// leave this module).
fn work_vocab(store: &ContentStore, lang: &str) -> Result<Arc<Vocabulary>> {
    build_keyed(&WORK_VOCAB, lang, || {
        let counts = store.with(Db::Library, |c| {
            let mut stmt = c.prepare("SELECT b.json FROM block b JOIN section s ON s.id = b.section_id JOIN work w ON w.id = s.work_id WHERE w.lang = ?1")?;
            let mut counts = HashMap::new();
            for json in stmt.query_map([lang], |r| r.get::<_, String>(0))? {
                Vocabulary::add_text(&mut counts, &block_text(&json?));
            }
            Ok(counts)
        })?;
        Ok(Arc::new(Vocabulary::from_counts(counts)))
    })
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum SpellTarget {
    Bible { version: String },
    Works { lang: String },
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Spelling {
    /// The query with every unknown word replaced by its closest known word.
    pub text: String,
    /// The replaced words: (typed, suggested).
    pub changes: Vec<(String, String)>,
}

/// Operators of the query syntax that are not words to correct.
const OPERATORS: [&str; 5] = ["AND", "OR", "NOT", "NEAR", "UND"];

/// Rewrites `text` with corrections for unknown words; `None` when every word is known.
pub fn correct_with(vocab: &Vocabulary, text: &str) -> Option<Spelling> {
    let mut out = String::with_capacity(text.len());
    let mut changes = Vec::new();
    let mut word = String::new();
    let mut flush = |word: &mut String, out: &mut String| {
        if word.is_empty() {
            return;
        }
        let w = std::mem::take(word);
        let replace = if OPERATORS.contains(&w.as_str()) || w.chars().any(|c| c.is_ascii_digit()) { None } else { vocab.suggest(&w) };
        match replace {
            Some(s) => {
                let s = match_case(&w, &s);
                changes.push((w, s.clone()));
                out.push_str(&s);
            }
            None => out.push_str(&w),
        }
    };
    for c in text.chars() {
        if c.is_alphanumeric() {
            word.push(c);
        } else {
            flush(&mut word, &mut out);
            out.push(c);
        }
    }
    flush(&mut word, &mut out);
    (!changes.is_empty()).then_some(Spelling { text: out, changes })
}

/// Takes the capitalisation of `typed` for `suggested` (first letter only).
fn match_case(typed: &str, suggested: &str) -> String {
    let upper = typed.chars().next().is_some_and(char::is_uppercase);
    let mut chars = suggested.chars();
    match chars.next() {
        Some(f) if upper => f.to_uppercase().chain(chars).collect(),
        Some(f) => f.to_lowercase().chain(chars).collect(),
        None => String::new(),
    }
}

pub fn spelling_in(store: &ContentStore, text: &str, target: &SpellTarget) -> Result<Option<Spelling>> {
    let text: String = text.chars().take(300).collect();
    let vocab = match target {
        SpellTarget::Bible { version } => {
            if crate::commands::bible::locate_version(version) == Db::Library {
                // The Racovian NT has no spelling vocabulary.
                return Ok(None);
            }
            bible_vocab(store, version)?
        }
        SpellTarget::Works { lang } => work_vocab(store, work_lang(lang))?,
    };
    Ok(correct_with(&vocab, &text))
}

// ---------------------------------------------------------------------------------------------
// Cited answers (L14, L15, B21)

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AnswerExcerpt {
    pub work_id: i64,
    pub work_title: String,
    pub author: Option<String>,
    pub section_id: i64,
    pub section_title: Option<String>,
    pub block_id: i64,
    /// The question this paragraph answers (catechism style), shown above the excerpt.
    pub question: Option<String>,
    pub excerpt: Excerpt,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CitedAnswer {
    pub lang: String,
    pub version: String,
    /// Works of the scope (`None` for the whole library).
    pub scope_works: Option<u32>,
    pub no_meaning: bool,
    pub excerpts: Vec<AnswerExcerpt>,
    /// Matching verses (only with the first page).
    pub verses: Vec<ConceptVerse>,
    /// Cursor for "more", `None` when the list (or the budget) is exhausted.
    pub next: Option<u32>,
    pub ms: u64,
}

/// Where a cited answer looks (FEATURES B21, "ask this work"): the whole library, one author, one
/// work, a set of works or the works written in a time range. Resolved and checked in Rust
/// ([`scope_works`]); the frontend never names tables or columns.
#[derive(Debug, Clone, PartialEq, Eq, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum AnswerScope {
    #[default]
    All,
    Author {
        author: String,
    },
    #[serde(rename_all = "camelCase")]
    Work {
        work_id: i64,
    },
    #[serde(rename_all = "camelCase")]
    Works {
        work_ids: Vec<i64>,
    },
    Years {
        from: i64,
        to: i64,
    },
}

/// Most works a "works" scope may list.
pub const SCOPE_MAX_WORKS: usize = 50;
/// Longest author name a scope may carry (characters).
pub const SCOPE_MAX_AUTHOR: usize = 200;
/// Years a time-range scope may name (`work.year_orig`).
pub const SCOPE_YEARS: (i64, i64) = (1000, 2100);
/// Excerpts per work and question when the answer looks in several works (or everywhere): the
/// answer stays a survey. A one-work scope walks its sections instead (still one excerpt per
/// section and at most [`ANSWER_MAX_CURSOR`] per question, like every answer).
pub(crate) const ANSWER_PER_WORK: usize = 2;

fn scope_error(msg: impl Into<String>) -> ContentError {
    ContentError::Other(msg.into())
}

fn existing_works(c: &Connection, ids: &[i64]) -> Result<Vec<i64>> {
    let mut stmt = c.prepare_cached("SELECT 1 FROM work WHERE id = ?1")?;
    for id in ids {
        if !stmt.exists([id])? {
            return Err(scope_error(format!("unknown work {id}")));
        }
    }
    Ok(ids.to_vec())
}

/// The works of a scope, validated: `None` for the whole library. Unknown authors and works,
/// empty or oversized lists and impossible year ranges are refused; a valid year range without
/// works gives an empty list.
pub fn scope_works(c: &Connection, scope: &AnswerScope) -> Result<Option<Vec<i64>>> {
    match scope {
        AnswerScope::All => Ok(None),
        AnswerScope::Author { author } => {
            let author = author.trim();
            if author.is_empty() || author.chars().count() > SCOPE_MAX_AUTHOR {
                return Err(scope_error("invalid author in the answer scope"));
            }
            let mut stmt = c.prepare_cached("SELECT id FROM work WHERE author = ?1 ORDER BY id")?;
            let ids = stmt.query_map([author], |r| r.get(0))?.collect::<std::result::Result<Vec<i64>, _>>()?;
            if ids.is_empty() {
                return Err(scope_error("unknown author in the answer scope"));
            }
            Ok(Some(ids))
        }
        AnswerScope::Work { work_id } => existing_works(c, &[*work_id]).map(Some),
        AnswerScope::Works { work_ids } => {
            if work_ids.is_empty() || work_ids.len() > SCOPE_MAX_WORKS {
                return Err(scope_error(format!("an answer scope lists 1 to {SCOPE_MAX_WORKS} works")));
            }
            let mut ids = work_ids.clone();
            ids.sort_unstable();
            ids.dedup();
            existing_works(c, &ids).map(Some)
        }
        AnswerScope::Years { from, to } => {
            let (min, max) = SCOPE_YEARS;
            if from > to || *from < min || *to > max {
                return Err(scope_error(format!("an answer scope covers years {min} to {max}, from before to")));
            }
            let mut stmt = c.prepare_cached("SELECT id FROM work WHERE year_orig BETWEEN ?1 AND ?2 ORDER BY id")?;
            let ids = stmt.query_map([from, to], |r| r.get(0))?.collect::<std::result::Result<Vec<i64>, _>>()?;
            Ok(Some(ids))
        }
    }
}

/// Excerpts one work may contribute to one question.
fn per_work_cap(works: Option<&[i64]>) -> usize {
    match works {
        Some([_]) => ANSWER_MAX_CURSOR,
        _ => ANSWER_PER_WORK,
    }
}

/// [`work_pool`] over the paragraphs of the given works (any language): meaning and words fused.
fn scoped_pool(store: &ContentStore, idx: &SemanticIndex, q: &[f32], text: &str, works: &[i64]) -> Result<Pool> {
    if works.is_empty() {
        return Ok((Vec::new(), Vec::new()));
    }
    let list = works.iter().map(i64::to_string).collect::<Vec<_>>().join(",");
    let blocks: Vec<i64> = store.with(Db::Library, |c| {
        let mut stmt = c.prepare(&format!("SELECT b.id FROM block b JOIN section s ON s.id = b.section_id WHERE s.work_id IN ({list})"))?;
        let v = stmt.query_map([], |r| r.get(0))?.collect::<std::result::Result<Vec<i64>, _>>()?;
        Ok(v)
    })?;
    let mut docs: Vec<usize> = blocks.iter().filter_map(|b| idx.block_docs.get(&(*b as i32)).copied()).collect();
    docs.sort_unstable();
    let ranked: Vec<usize> = idx.rank_docs(q, docs.into_iter(), WORK_POOL).into_iter().map(|h| h.0).collect();
    let semantic: Vec<i64> = ranked.iter().map(|&d| idx.ref_of(d)).collect();
    let lexical = lexical_blocks_in(store, text, works, WORK_POOL)?;
    Ok((fuse(&[(&semantic, 1.0), (&lexical, 0.8)]), ranked))
}

pub(crate) const STOPWORDS: &[&str] = &[
    "aber", "alle", "also", "auch", "dass", "denn", "dies", "diese", "dieser", "durch", "eine", "einem", "einen", "einer", "haben", "nicht", "oder",
    "sein", "sind", "über", "warum", "welche", "welcher", "wenn", "werden", "wird", "wurde", "about", "does", "from", "have", "that", "their", "there",
    "they", "this", "what", "when", "where", "which", "with", "would", "czym", "dlaczego", "jest", "jako", "oraz", "przez", "tego", "jaki", "jakie",
];

/// Literal ranking over the works of one language (FTS5 BM25, any of the content words).
fn lexical_blocks(store: &ContentStore, question: &str, lang: &str, k: usize) -> Result<Vec<i64>> {
    let ids: Vec<i64> = store.with(Db::Library, |c| {
        let mut s = c.prepare_cached("SELECT id FROM work WHERE lang = ?1")?;
        let v = s.query_map([lang], |r| r.get(0))?.collect::<std::result::Result<Vec<i64>, _>>()?;
        Ok(v)
    })?;
    lexical_blocks_in(store, question, &ids, k)
}

/// Literal ranking over the given works (FTS5 BM25, any of the content words).
fn lexical_blocks_in(store: &ContentStore, question: &str, ids: &[i64], k: usize) -> Result<Vec<i64>> {
    let words: Vec<String> = question
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.chars().count() >= 4)
        .map(str::to_lowercase)
        .filter(|w| !STOPWORDS.contains(&w.as_str()))
        .take(12)
        .collect();
    if words.is_empty() || ids.is_empty() {
        return Ok(Vec::new());
    }
    let list = ids.iter().map(i64::to_string).collect::<Vec<_>>().join(",");
    store.with(Db::Studio, |c| {
        // Long words match their inflected forms by prefix (Trójca → Trójcy, Trinität → Trinitäten)
        // unless the prefix is so common that ranking its matches would be slow (Christ* …).
        let mut common = c.prepare_cached("SELECT count(*) FROM (SELECT 1 FROM work_fts WHERE work_fts MATCH ?1 LIMIT ?2)")?;
        let mut terms = Vec::new();
        for w in &words {
            let n = w.chars().count();
            let prefix = format!("\"{}\"*", w.chars().take(n - 1).collect::<String>());
            let usable = n >= 6 && common.query_row(rusqlite::params![prefix, PREFIX_MAX_ROWS], |r| r.get::<_, i64>(0))? < PREFIX_MAX_ROWS;
            terms.push(if usable { prefix } else { format!("\"{w}\"") });
        }
        let expr = terms.join(" OR ");
        let mut stmt = c.prepare(&format!(
            "SELECT block_id FROM work_fts WHERE work_fts MATCH ?1 AND kind = 'block' AND work_id IN ({list}) ORDER BY rank LIMIT ?2"
        ))?;
        let v = stmt.query_map(rusqlite::params![expr, k as i64], |r| r.get(0))?.collect::<std::result::Result<Vec<i64>, _>>()?;
        Ok(v)
    })
}

fn is_question(text: &str) -> bool {
    let t = text.trim_end();
    t.ends_with('?') && t.chars().count() <= 400
}

/// The next paragraph of the same section (the answer to a catechism question).
fn following_block(c: &Connection, b: &BlockRow) -> Result<Option<(i64, String)>> {
    let row = c
        .query_row(
            "SELECT id, json FROM block WHERE section_id = ?1 AND ordinal > ?2 ORDER BY ordinal LIMIT 1",
            [b.section_id, b.ordinal],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
        )
        .ok();
    Ok(row.map(|(id, json)| (id, block_text(&json))))
}

/// Up to three cited excerpts from the works for a question, plus matching verses (first page).
/// `cursor` continues a previous answer ("more"); nothing is generated.
/// `scope` narrows the works the excerpts come from; every bound (page size, excerpt length,
/// cursor limit, read throttle) is the same as for the whole library.
pub fn cited_answer_in(store: &ContentStore, question: &str, lang: &str, version: Option<&str>, cursor: usize, scope: &AnswerScope) -> Result<CitedAnswer> {
    let t0 = Instant::now();
    // Checked first: an invalid scope is an error even for a question without meaning.
    let works = store.with(Db::Library, |c| scope_works(c, scope))?;
    let idx = index(store)?;
    let wlang = work_lang(lang);
    let (version, vlang) = display_version(store, version, lang)?;
    let scope_count = works.as_ref().map(|w| w.len() as u32);
    let mut out = CitedAnswer { lang: wlang.into(), version, scope_works: scope_count, no_meaning: false, excerpts: Vec::new(), verses: Vec::new(), next: None, ms: 0 };
    let question: String = question.chars().take(500).collect();
    let (q, carrying) = idx.embed(&question);
    if carrying == 0 {
        out.no_meaning = true;
        return Ok(out);
    }
    if cursor >= ANSWER_MAX_CURSOR {
        return Ok(out);
    }
    let pool = match &works {
        None => work_pool(store, &idx, &q, &question, wlang)?,
        Some(w) => scoped_pool(store, &idx, &q, &question, w)?,
    };
    let fused = &pool.0;
    let cap = per_work_cap(works.as_deref());

    // Walk the fused list: one excerpt per section, at most `cap` per work, until the page is full.
    let want = (cursor + ANSWER_EXCERPTS).min(ANSWER_MAX_CURSOR);
    let mut picked: Vec<i64> = Vec::new();
    let mut sections = HashSet::new();
    let mut per_work: HashMap<i64, usize> = HashMap::new();
    let mut exhausted = true;
    for chunk in fused.chunks(40) {
        let rows = store.with(Db::Library, |c| block_rows(c, chunk))?;
        for id in chunk {
            let Some(b) = rows.get(id) else { continue };
            // Short paragraphs (salutations, headings, list stubs) rarely answer anything.
            if (b.text.chars().count() < ANSWER_MIN_CHARS && !is_question(&b.text)) || !sections.insert(b.section_id) {
                continue;
            }
            let n = per_work.entry(b.work_id).or_default();
            if *n >= cap {
                continue;
            }
            *n += 1;
            picked.push(*id);
            if picked.len() > want {
                break;
            }
        }
        if picked.len() > want {
            exhausted = false;
            break;
        }
    }
    let page: Vec<i64> = picked.iter().skip(cursor).take(ANSWER_EXCERPTS).copied().collect();
    if !page.is_empty() {
        check_read(ReadKind::Excerpt, page.len() as u32)?;
    }
    let stems = query_stems(&question);
    let excerpts = store.with(Db::Library, |c| {
        let rows = block_rows(c, &page)?;
        let mut list = Vec::new();
        for id in &page {
            let Some(b) = rows.get(id) else { continue };
            let (block_id, question_text, text) = match is_question(&b.text).then(|| following_block(c, b)).transpose()?.flatten() {
                Some((next_id, next_text)) if !next_text.is_empty() => (next_id, Some(b.text.clone()), next_text),
                _ => (b.block_id, None, b.text.clone()),
            };
            // The question counts against the same character budget as the excerpt.
            let room = ANSWER_CHARS.saturating_sub(question_text.as_ref().map_or(0, |t| t.encode_utf16().count().min(ANSWER_CHARS / 2)));
            let question_text = question_text.map(|t| make_excerpt(&t, 0, 0, ANSWER_CHARS / 2).text);
            list.push(AnswerExcerpt {
                work_id: b.work_id,
                work_title: b.work_title.clone(),
                author: b.author.clone(),
                section_id: b.section_id,
                section_title: b.section_title.clone(),
                block_id,
                question: question_text,
                excerpt: best_excerpt(&idx, &text, &stems, &q, room.max(ANSWER_CHARS / 2)),
            });
        }
        Ok(list)
    })?;
    out.excerpts = excerpts;
    let shown = cursor + out.excerpts.len();
    out.next = (!out.excerpts.is_empty() && shown < ANSWER_MAX_CURSOR && (!exhausted || picked.len() > shown)).then_some(shown as u32);

    if cursor == 0 {
        // A scope's paragraphs steer the verses too (they are what the answer is about).
        let shared = Some(&pool).filter(|_| works.is_some() || work_lang(vlang) == wlang);
        out.verses = ranked_verses(store, &idx, &q, &question, (vlang, &out.version), (shared, true), ANSWER_VERSES)?;
    }
    out.ms = t0.elapsed().as_millis() as u64;
    Ok(out)
}

// ---------------------------------------------------------------------------------------------
// Commands

#[tauri::command]
pub async fn concept_search(
    state: State<'_, AppState>,
    query: String,
    scope: ConceptScope,
    lang: String,
    version: Option<String>,
    limit: Option<u32>,
) -> Result<ConceptResult> {
    let store = state.store()?;
    blocking(move || concept_search_in(&store, &query, scope, &lang, version.as_deref(), limit.unwrap_or(MAX_LIMIT as u32) as usize)).await
}

#[tauri::command]
pub async fn similar_verses(state: State<'_, AppState>, canon_id: i64, version: Option<String>, lang: String, limit: Option<u32>) -> Result<SimilarResult> {
    let store = state.store()?;
    blocking(move || similar_verses_in(&store, canon_id, version.as_deref(), &lang, limit.unwrap_or(30) as usize)).await
}

#[tauri::command]
pub async fn spelling_suggest(state: State<'_, AppState>, text: String, target: SpellTarget) -> Result<Option<Spelling>> {
    let store = state.store()?;
    blocking(move || spelling_in(&store, &text, &target)).await
}

#[tauri::command]
pub async fn cited_answer(
    state: State<'_, AppState>,
    question: String,
    lang: String,
    version: Option<String>,
    cursor: Option<u32>,
    scope: Option<AnswerScope>,
) -> Result<CitedAnswer> {
    let store = state.store()?;
    let scope = scope.unwrap_or_default();
    blocking(move || cited_answer_in(&store, &question, &lang, version.as_deref(), cursor.unwrap_or(0) as usize, &scope)).await
}

// ---------------------------------------------------------------------------------------------
// Tests

#[cfg(test)]
mod unit {
    use super::*;

    #[test]
    fn words_split_like_the_base_model() {
        assert_eq!(semantic_words("Gott, der Vater!", false), vec!["Gott", ",", "der", "Vater", "!"]);
        // NFKC: the ligature ﬁ becomes "fi".
        assert_eq!(semantic_words("ﬁnden  ", false), vec!["finden"]);
        assert_eq!(semantic_words("Ein Gott", true), vec!["ein", "gott"]);
    }

    #[test]
    fn distance_is_bounded_and_counts_transpositions() {
        let a: Vec<char> = "barmherzigkiet".chars().collect();
        assert_eq!(bounded_distance(&a, "barmherzigkeit", 2), Some(1));
        let b: Vec<char> = "liebe".chars().collect();
        assert_eq!(bounded_distance(&b, "leben", 1), None);
        assert_eq!(bounded_distance(&b, "liebe", 0), Some(0));
    }

    fn vocab(text: &str) -> Vocabulary {
        let mut counts = HashMap::new();
        Vocabulary::add_text(&mut counts, text);
        Vocabulary::from_counts(counts)
    }

    #[test]
    fn corrections_keep_case_operators_and_known_words() {
        let v = vocab("Barmherzigkeit barmherzigkeit Gnade gnade gnade Liebe Glaube Glaube");
        let s = correct_with(&v, "Barmherzigkiet ODER Gande NOT liebe").expect("suggestion");
        assert_eq!(s.text, "Barmherzigkeit ODER Gnade NOT liebe");
        assert_eq!(s.changes, vec![("Barmherzigkiet".to_string(), "Barmherzigkeit".to_string()), ("Gande".to_string(), "Gnade".to_string())]);
        assert!(correct_with(&v, "Gnade Liebe").is_none());
        // Strong numbers and short words are left alone.
        assert!(correct_with(&v, "G26 xy").is_none());
    }

    #[test]
    fn sentences_cover_the_text_in_utf16() {
        let t = "Erstens. Zweitens? Ja: drei";
        let s = sentences(t);
        assert_eq!(s.iter().map(|&r| utf16_slice(t, r)).collect::<Vec<_>>(), vec!["Erstens.", "Zweitens?", "Ja:", "drei"]);
    }

    fn library() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE work (id INTEGER PRIMARY KEY, lang TEXT, title TEXT, author TEXT, year_orig INTEGER);
             INSERT INTO work VALUES (1, 'de', 'Erstes Werk', 'Fausto Sozzini', 1594);
             INSERT INTO work VALUES (2, 'pl', 'Drugie dzieło', 'Fausto Sozzini', 1604);
             INSERT INTO work VALUES (3, 'en', 'Third Work', 'Johann Crell', 1631);
             INSERT INTO work VALUES (4, 'en', 'Undated Work', NULL, NULL);",
        )
        .unwrap();
        c
    }

    fn works(scope: AnswerScope) -> Result<Option<Vec<i64>>> {
        scope_works(&library(), &scope)
    }

    #[test]
    fn answer_scopes_deserialize_from_the_app_and_mcp_shape() {
        let p = |v: serde_json::Value| serde_json::from_value::<AnswerScope>(v);
        assert_eq!(p(serde_json::json!({ "kind": "all" })).unwrap(), AnswerScope::All);
        assert_eq!(p(serde_json::json!({ "kind": "work", "workId": 7 })).unwrap(), AnswerScope::Work { work_id: 7 });
        assert_eq!(p(serde_json::json!({ "kind": "works", "workIds": [1, 2] })).unwrap(), AnswerScope::Works { work_ids: vec![1, 2] });
        assert_eq!(p(serde_json::json!({ "kind": "author", "author": "X" })).unwrap(), AnswerScope::Author { author: "X".into() });
        assert_eq!(p(serde_json::json!({ "kind": "years", "from": 1600, "to": 1650 })).unwrap(), AnswerScope::Years { from: 1600, to: 1650 });
        // No SQL, no free-form filters: only these shapes are accepted.
        assert!(p(serde_json::json!({ "kind": "sql", "where": "1=1" })).is_err());
        assert!(p(serde_json::json!({ "kind": "work", "workId": "1 OR 1=1" })).is_err());
        assert!(p(serde_json::json!({ "kind": "work" })).is_err());
        assert_eq!(AnswerScope::default(), AnswerScope::All);
    }

    #[test]
    fn answer_scopes_resolve_to_existing_works_only() {
        assert_eq!(works(AnswerScope::All).unwrap(), None);
        assert_eq!(works(AnswerScope::Author { author: " Fausto Sozzini ".into() }).unwrap(), Some(vec![1, 2]));
        assert_eq!(works(AnswerScope::Work { work_id: 3 }).unwrap(), Some(vec![3]));
        assert_eq!(works(AnswerScope::Works { work_ids: vec![3, 1, 3] }).unwrap(), Some(vec![1, 3]));
        assert_eq!(works(AnswerScope::Years { from: 1590, to: 1610 }).unwrap(), Some(vec![1, 2]));
        assert_eq!(works(AnswerScope::Years { from: 1600, to: 1600 }).unwrap(), Some(vec![]));
        // Unknown ids and authors are refused, never silently widened to the whole library.
        assert!(works(AnswerScope::Work { work_id: 99 }).unwrap_err().to_string().contains("unknown work 99"));
        assert!(works(AnswerScope::Works { work_ids: vec![1, 99] }).is_err());
        assert!(works(AnswerScope::Author { author: "Nobody".into() }).is_err());
        // Matching is exact: no patterns.
        assert!(works(AnswerScope::Author { author: "%".into() }).is_err());
    }

    #[test]
    fn answer_scopes_are_bounded() {
        assert!(works(AnswerScope::Works { work_ids: vec![] }).is_err());
        assert!(works(AnswerScope::Works { work_ids: vec![1; SCOPE_MAX_WORKS + 1] }).is_err(), "too many ids, even repeated");
        assert!(works(AnswerScope::Works { work_ids: vec![1; SCOPE_MAX_WORKS] }).is_ok());
        assert!(works(AnswerScope::Author { author: "   ".into() }).is_err());
        assert!(works(AnswerScope::Author { author: "a".repeat(SCOPE_MAX_AUTHOR + 1) }).is_err());
        assert!(works(AnswerScope::Years { from: 1650, to: 1600 }).is_err());
        assert!(works(AnswerScope::Years { from: SCOPE_YEARS.0 - 1, to: 1600 }).is_err());
        assert!(works(AnswerScope::Years { from: 1600, to: SCOPE_YEARS.1 + 1 }).is_err());
        assert!(works(AnswerScope::Years { from: i64::MIN, to: i64::MAX }).is_err());
    }

    #[test]
    fn only_a_one_work_scope_walks_one_work() {
        assert_eq!(per_work_cap(None), ANSWER_PER_WORK);
        assert_eq!(per_work_cap(Some(&[])), ANSWER_PER_WORK);
        assert_eq!(per_work_cap(Some(&[1, 2])), ANSWER_PER_WORK);
        // Still bounded by the cursor limit of every answer.
        assert_eq!(per_work_cap(Some(&[1])), ANSWER_MAX_CURSOR);
    }

    #[test]
    fn fusion_prefers_items_in_several_lists() {
        let a = [1, 2, 3];
        let b = [3, 4];
        assert_eq!(fuse(&[(&a, 1.0), (&b, 1.0)])[0], 3);
        assert_eq!(fuse(&[(&a, 1.0), (&b, 0.0)])[0], 1);
    }
}

#[cfg(all(test, has_material))]
mod real {
    use super::*;
    use std::path::PathBuf;

    fn store() -> Option<ContentStore> {
        let dir = std::env::var("SOZZINI_CONTENT_DIR").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../content"));
        if !dir.join("semantic.szdb").exists() {
            eprintln!("no content package, skipped");
            return None;
        }
        Some(ContentStore::open(&dir).expect("open package"))
    }

    fn best_ms(mut f: impl FnMut() -> u64) -> u64 {
        (0..3).map(|_| f()).min().unwrap()
    }

    #[test]
    fn index_matches_its_metadata_and_the_library() {
        let Some(s) = store() else { return };
        let idx = index(&s).unwrap();
        let (verses, blocks): (String, String) = s
            .with(Db::Semantic, |c| {
                Ok((
                    c.query_row("SELECT value FROM meta WHERE key = 'verses'", [], |r| r.get(0))?,
                    c.query_row("SELECT value FROM meta WHERE key = 'blocks'", [], |r| r.get(0))?,
                ))
            })
            .unwrap();
        let n_verses: usize = idx.ranges.iter().filter(|(k, _)| **k >= VERSE_LANG).map(|(_, r)| r.1 - r.0).sum();
        assert_eq!(n_verses.to_string(), verses);
        assert_eq!(idx.block_docs.len().to_string(), blocks);
        // Bound to the library it was built from: the vector ids are its paragraph ids.
        let lib: String = s.with(Db::Library, |c| Ok(c.query_row("SELECT value FROM meta WHERE key = 'build_id'", [], |r| r.get(0))?)).unwrap();
        let sem: String = s.with(Db::Semantic, |c| Ok(c.query_row("SELECT value FROM meta WHERE key = 'build_id'", [], |r| r.get(0))?)).unwrap();
        assert_eq!(lib, sem);
        let (v, n) = idx.embed("Gott ist die Liebe");
        assert!(n >= 4);
        assert!((v.iter().map(|x| x * x).sum::<f32>() - 1.0).abs() < 1e-4);
        assert_eq!(idx.embed("  ").1, 0);
        // A verse is closest to itself.
        let doc = idx.verse_doc("de", 62004016).expect("1 Joh 4,16");
        assert_eq!(idx.rank(&idx.doc_vector(doc), idx.verse_range("de").unwrap(), 1)[0].0, doc);
    }

    /// FEATURES L19: a concept finds verses without the word.
    #[test]
    fn trinity_finds_verses_without_the_word() {
        let Some(s) = store() else { return };
        for (q, lang) in [("Trinität", "de"), ("Trinity", "en"), ("Trójca", "pl")] {
            let r = concept_search_in(&s, q, ConceptScope::Bible, lang, None, 30).unwrap();
            eprintln!("== {q} ({lang}, {}, {} ms)", r.version, r.ms);
            for v in r.verses.iter().take(12) {
                eprintln!("  {}:{}:{} cited {} {:.2} {}", v.book, v.chapter, v.verse, v.cited, v.score, v.text.chars().take(80).collect::<String>());
            }
            let stem = &q.to_lowercase()[..4];
            let without: Vec<&ConceptVerse> = r.verses.iter().filter(|v| !v.text.to_lowercase().contains(stem)).collect();
            assert!(without.len() >= 10, "{q}: {} verses without the word", without.len());
            // Classic trinitarian proof texts (the ones the Socinian works answer).
            let proof = [
                1001001, 1001002, 1001026, 1003022, 1018002, 1019024, 19033006, 19110001, 23006003, 23048016, 40003016, 40028019, 43001001,
                43010030, 43014009, 46012004, 46012005, 46012006, 47013013, 50002006, 51002009, 56002013, 58001010, 62005007,
            ];
            let found = r.verses.iter().filter(|v| proof.contains(&v.canon_id)).count();
            assert!(found >= 3, "{q}: only {found} classic proof texts");
        }
        if s.has(Db::Bibles) {
            // A German or English edition of bibles.szdb shows the hits in its own wording.
            let r = concept_search_in(&s, "Trinity", ConceptScope::Bible, "en", Some("WEB"), 30).unwrap();
            assert_eq!((r.version.as_str(), r.verse_lang.as_str()), ("WEB", "en"));
            assert!(!r.verses.is_empty() && r.verses.iter().all(|v| !v.text.is_empty()));
            // Other languages fall back to the default edition of the UI language.
            assert_eq!(concept_search_in(&s, "Trinität", ConceptScope::Bible, "de", Some("LSG"), 5).unwrap().version, "LUT1912");
        }
    }

    /// Budget 300 ms warm (FEATURES 0.3). Unoptimized test builds run the vector loops several
    /// times slower, so they only guard against regressions with a wider bound; the budget itself
    /// is checked with `cargo test --release --lib semantic::real::concept_search`.
    #[test]
    fn concept_search_is_fast_when_warm() {
        let budget = if cfg!(debug_assertions) { 1000 } else { 300 };
        let Some(s) = store() else { return };
        let _ = concept_search_in(&s, "Trinität", ConceptScope::All, "de", None, 50).unwrap();
        for (q, scope, lang) in [("Trinität", ConceptScope::Bible, "de"), ("Jesus walks on water", ConceptScope::Bible, "en"), ("Präexistenz Christi", ConceptScope::All, "de")] {
            let _ = concept_search_in(&s, q, scope, lang, None, 50).unwrap();
            let ms = best_ms(|| concept_search_in(&s, q, scope, lang, None, 50).unwrap().ms);
            eprintln!("{q}: {ms} ms warm");
            let limit = budget as f64 * crate::budget::timing_scale();
            assert!(ms as f64 <= limit, "{q}: {ms} ms (budget {budget} ms, limit {limit} ms)");
        }
    }

    /// FEATURES L22: an event finds its passage.
    #[test]
    fn events_are_found() {
        let Some(s) = store() else { return };
        let r = concept_search_in(&s, "Jesus walks on water", ConceptScope::Bible, "en", None, 20).unwrap();
        for v in r.verses.iter().take(10) {
            eprintln!("  {}:{}:{} {:?} {}", v.book, v.chapter, v.verse, v.heading, v.text.chars().take(80).collect::<String>());
        }
        assert!(r.verses.iter().take(10).any(|v| (v.book, v.chapter) == (40, 14) || (v.book, v.chapter) == (41, 6) || (v.book, v.chapter) == (43, 6)));
        let none = concept_search_in(&s, "?!", ConceptScope::All, "de", None, 20).unwrap();
        assert!(none.no_meaning && none.verses.is_empty() && none.works.is_empty());
    }

    /// FEATURES L24, B22.
    #[test]
    fn verses_like_john_1_1() {
        let Some(s) = store() else { return };
        let r = similar_verses_in(&s, 43001001, Some("LUT1912"), "de", 20).unwrap();
        for v in r.verses.iter().take(10) {
            eprintln!("  {}:{}:{} {:.2} {:?} {}", v.verse.book, v.verse.chapter, v.verse.verse, v.verse.score, v.shared.iter().map(|l| l.strong).collect::<Vec<_>>(), v.verse.text.chars().take(70).collect::<String>());
        }
        assert_eq!(r.source.as_ref().map(|v| v.canon_id), Some(43001001));
        assert!(r.verses.len() >= 10);
        assert!(r.verses.iter().all(|v| v.verse.canon_id != 43001001));
        assert!(r.verses.iter().any(|v| v.shared.iter().any(|l| l.testament == "NT" && l.strong == 3056)), "no verse shares λόγος");
        let en = similar_verses_in(&s, 19023001, Some("KJV"), "en", 10).unwrap();
        assert_eq!(en.version, "KJV");
        assert!(!en.verses.is_empty());
    }

    /// FEATURES B21, D3: excerpts are bounded and every one links to an existing paragraph.
    #[test]
    fn cited_answers_are_bounded_and_linked() {
        let Some(s) = store() else { return };
        for (q, lang) in [("Ist Jesus Christus von Natur Gott?", "de"), ("Why did Christ die?", "en"), ("Czy Duch Święty jest osobą?", "pl")] {
            let a = cited_answer_in(&s, q, lang, None, 0, &AnswerScope::All).unwrap();
            eprintln!("== {q} ({} ms)", a.ms);
            assert!(!a.excerpts.is_empty() && a.excerpts.len() <= ANSWER_EXCERPTS);
            assert!(!a.verses.is_empty());
            // The matching verses are the ones the closest works argue with, not greeting formulas.
            let cited = a.verses.iter().filter(|v| v.cited > 0).count();
            assert!(cited * 2 >= a.verses.len(), "{q}: only {cited} of {} verses cited by the works", a.verses.len());
            for e in &a.excerpts {
                let units = e.excerpt.text.encode_utf16().count() + e.question.as_ref().map_or(0, |t| t.encode_utf16().count());
                eprintln!("  [{}] {} / {:?}: {:?} {}", units, e.work_title, e.section_title, e.question, e.excerpt.text.chars().take(100).collect::<String>());
                assert!(units <= ANSWER_CHARS, "{units} units");
                let (work, section): (i64, i64) = s
                    .with(Db::Library, |c| {
                        Ok(c.query_row("SELECT s.work_id, s.id FROM block b JOIN section s ON s.id = b.section_id WHERE b.id = ?1", [e.block_id], |r| Ok((r.get(0)?, r.get(1)?)))?)
                    })
                    .expect("block exists");
                assert_eq!((work, section), (e.work_id, e.section_id));
            }
            let first: HashSet<i64> = a.excerpts.iter().map(|e| e.block_id).collect();
            let next = a.next.expect("more is offered");
            let more = cited_answer_in(&s, q, lang, None, next as usize, &AnswerScope::All).unwrap();
            assert!(more.excerpts.len() <= ANSWER_EXCERPTS && more.verses.is_empty());
            assert!(more.excerpts.iter().all(|e| !first.contains(&e.block_id)));
        }
        let end = cited_answer_in(&s, "Gnade", "de", None, ANSWER_MAX_CURSOR, &AnswerScope::All).unwrap();
        assert!(end.excerpts.is_empty() && end.next.is_none());
    }

    /// Pages through one question to the end: every page within the bounds of an unscoped answer,
    /// every excerpt charged to the read throttle once. Returns all excerpts.
    fn all_pages(s: &ContentStore, q: &str, lang: &str, scope: &AnswerScope) -> Vec<AnswerExcerpt> {
        let mut out: Vec<AnswerExcerpt> = Vec::new();
        let mut cursor = 0usize;
        loop {
            let before = crate::guard::read_units_recorded(ReadKind::Excerpt);
            let a = cited_answer_in(s, q, lang, None, cursor, scope).unwrap();
            let charged = crate::guard::read_units_recorded(ReadKind::Excerpt) - before;
            assert_eq!(charged as usize, a.excerpts.len(), "{q}: every excerpt is charged once");
            assert!(a.excerpts.len() <= ANSWER_EXCERPTS);
            for e in &a.excerpts {
                let units = e.excerpt.text.encode_utf16().count() + e.question.as_ref().map_or(0, |t| t.encode_utf16().count());
                assert!(units <= ANSWER_CHARS, "{units} units");
                assert!(out.iter().all(|o| o.block_id != e.block_id), "no excerpt twice");
            }
            out.extend(a.excerpts);
            match a.next {
                Some(n) => {
                    assert!((n as usize) > cursor);
                    cursor = n as usize;
                }
                None => break,
            }
        }
        assert!(out.len() <= ANSWER_MAX_CURSOR, "{q}: {} excerpts", out.len());
        out
    }

    /// "Ask this work / author / these years": excerpts only from the scope, never more text than
    /// an answer over the whole library may show, every excerpt through the read throttle.
    #[test]
    fn scoped_answers_stay_in_scope_and_within_the_bounds() {
        let Some(s) = store() else { return };
        let q = "Ist Jesus Christus von Natur Gott?";
        let whole = cited_answer_in(&s, q, "de", None, 0, &AnswerScope::All).unwrap();
        assert_eq!(whole.scope_works, None);
        let first = whole.excerpts.first().expect("an excerpt");
        let (work, author, year): (i64, Option<String>, Option<i64>) = s
            .with(Db::Library, |c| Ok(c.query_row("SELECT id, author, year_orig FROM work WHERE id = ?1", [first.work_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?))
            .unwrap();

        let one = all_pages(&s, q, "de", &AnswerScope::Work { work_id: work });
        assert!(!one.is_empty());
        assert!(one.iter().all(|e| e.work_id == work));
        let sections: HashSet<i64> = one.iter().map(|e| e.section_id).collect();
        assert_eq!(sections.len(), one.len(), "one excerpt per section");
        let w = cited_answer_in(&s, q, "de", None, 0, &AnswerScope::Work { work_id: work }).unwrap();
        assert_eq!(w.scope_works, Some(1));
        assert!(!w.verses.is_empty() && w.verses.len() <= ANSWER_VERSES);

        if let Some(author) = author {
            let scope = AnswerScope::Author { author: author.clone() };
            let ids = s.with(Db::Library, |c| scope_works(c, &scope)).unwrap().unwrap();
            let list = all_pages(&s, q, "de", &scope);
            assert!(!list.is_empty());
            assert!(list.iter().all(|e| ids.contains(&e.work_id) && e.author.as_deref() == Some(author.as_str())));
            if ids.len() > 1 {
                let mut per: HashMap<i64, usize> = HashMap::new();
                for e in &list {
                    *per.entry(e.work_id).or_default() += 1;
                }
                assert!(per.values().all(|&n| n <= ANSWER_PER_WORK), "{per:?}");
            }
        }
        if let Some(y) = year {
            let scope = AnswerScope::Years { from: y - 5, to: y + 5 };
            let ids = s.with(Db::Library, |c| scope_works(c, &scope)).unwrap().unwrap();
            let list = all_pages(&s, q, "de", &scope);
            assert!(list.iter().all(|e| ids.contains(&e.work_id)));
        }
        let set = AnswerScope::Works { work_ids: whole.excerpts.iter().map(|e| e.work_id).collect() };
        let list = all_pages(&s, q, "de", &set);
        assert!(list.iter().all(|e| whole.excerpts.iter().any(|w| w.work_id == e.work_id)));

        // The whole library and the default scope are the same answer.
        let again = cited_answer_in(&s, q, "de", None, 0, &AnswerScope::default()).unwrap();
        assert_eq!(again.excerpts.iter().map(|e| e.block_id).collect::<Vec<_>>(), whole.excerpts.iter().map(|e| e.block_id).collect::<Vec<_>>());

        // Invalid scopes fail before any text is read or charged.
        let before = crate::guard::read_units_recorded(ReadKind::Excerpt);
        assert!(cited_answer_in(&s, q, "de", None, 0, &AnswerScope::Work { work_id: i64::MAX }).is_err());
        assert!(cited_answer_in(&s, "?!", "de", None, 0, &AnswerScope::Works { work_ids: vec![] }).is_err());
        assert_eq!(crate::guard::read_units_recorded(ReadKind::Excerpt), before);
        // The cursor limit holds in a scope too.
        let end = cited_answer_in(&s, q, "de", None, ANSWER_MAX_CURSOR, &AnswerScope::Work { work_id: work }).unwrap();
        assert!(end.excerpts.is_empty() && end.next.is_none());
    }

    /// FEATURES L21.
    #[test]
    fn misspellings_get_suggestions_from_the_text() {
        let Some(s) = store() else { return };
        let b = spelling_in(&s, "Barmherzigkiet", &SpellTarget::Bible { version: "LUT1912".into() }).unwrap().expect("suggestion");
        assert_eq!(b.text, "Barmherzigkeit");
        let e = spelling_in(&s, "love your neigbor", &SpellTarget::Bible { version: "BSB".into() }).unwrap().expect("suggestion");
        assert_eq!(e.text, "love your neighbor");
        assert!(spelling_in(&s, "Gnade", &SpellTarget::Bible { version: "LUT1912".into() }).unwrap().is_none());
        assert!(spelling_in(&s, "Liebe", &SpellTarget::Bible { version: "RNT1630".into() }).unwrap().is_none());
        let w = spelling_in(&s, "Rechtfertigunk", &SpellTarget::Works { lang: "de".into() }).unwrap().expect("suggestion");
        assert_eq!(w.text, "Rechtfertigung");
    }

    /// PH3 parity: the acceptance set of the app's meaning search (copied from Socinus Bible,
    /// `tests/fixtures/semantic/acceptance.json`) is measured the way the app measures it
    /// (`pipeline/src/semantic/evaluate.ts` there): the first 10 documents of the query's language
    /// (verses or work paragraphs) by the same two-stage ranking; a case counts when one of them is
    /// relevant. The app measures 22 of 27 on the library of 1.1.0 and later (missed: V06, V08, V11,
    /// W09, W11; its regression bar is 20), one fewer than before: in the larger library W11 has no
    /// relevant section among its first 10. Studio has to reach the app's result
    /// (`npm run semantic:evaluate` there), so a content build that loses a case fails here.
    #[test]
    fn acceptance_set_matches_the_app() {
        let Some(s) = store() else { return };
        let set: serde_json::Value = serde_json::from_str(include_str!("../../tests/fixtures/semantic/acceptance.json")).unwrap();
        let cases = set["cases"].as_array().unwrap();
        assert_eq!(cases.len(), 27);
        let idx = index(&s).unwrap();
        let mut hits = 0;
        let mut missed = Vec::new();
        for case in cases {
            let (id, lang, kind, query) = (case["id"].as_str().unwrap(), case["lang"].as_str().unwrap(), case["kind"].as_str().unwrap(), case["query"].as_str().unwrap());
            assert!(["de", "en", "pl"].contains(&lang), "{id}: language {lang}");
            let (q, _) = idx.embed(query);
            let range = if kind == "verse" { idx.verse_range(lang) } else { idx.work_range(lang) }.unwrap_or_else(|| panic!("{id}: no documents for {lang}"));
            let top: Vec<i64> = idx.rank(&q, range, 10).into_iter().map(|(d, _)| idx.ref_of(d)).collect();
            let rank = if kind == "verse" {
                let want: Vec<i64> = case["expect"].as_array().unwrap().iter().map(|v| v.as_i64().unwrap()).collect();
                top.iter().position(|r| want.contains(r))
            } else {
                let sections = relevant_sections(&s, lang, &case["expect"]);
                assert!(!sections.is_empty(), "{id}: no relevant section in the library");
                let of = |block: i64| s.with(Db::Library, |c| Ok(c.query_row("SELECT section_id FROM block WHERE id = ?1", [block], |r| r.get::<_, i64>(0))?)).unwrap();
                top.iter().position(|b| sections.contains(&of(*b)))
            };
            eprintln!("{id} {lang} {kind:5} {query:?}: {}", rank.map_or("-".to_string(), |r| format!("rank {}", r + 1)));
            match rank {
                Some(_) => hits += 1,
                None => missed.push(id),
            }
        }
        eprintln!("hit@10: {hits}/27, missed {missed:?}");
        assert!(hits >= 22, "hit@10 {hits}/27 (the app: 22), missed {missed:?}");
    }

    /// Sections of the works in `lang` relevant for a works case (as `relevantSections` of the app).
    fn relevant_sections(s: &ContentStore, lang: &str, expect: &serde_json::Value) -> HashSet<i64> {
        let ids = |c: &Connection| -> Result<HashSet<i64>> {
            let mut stmt = c.prepare("SELECT id FROM work WHERE lang = ?1")?;
            let rows = stmt.query_map([lang], |r| r.get::<_, i64>(0))?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        };
        let works = s.with(Db::Library, ids).unwrap();
        let mut out = HashSet::new();
        if let Some(fts) = expect["fts"].as_str() {
            let min = expect["minHits"].as_u64().unwrap_or(1);
            let mut hits: HashMap<i64, HashSet<i64>> = HashMap::new();
            s.with(Db::Studio, |c| {
                let mut stmt = c.prepare("SELECT work_id, section_id, block_id FROM work_fts WHERE work_fts MATCH ?1")?;
                for row in stmt.query_map([fts], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?)))? {
                    let (work, section, block) = row?;
                    if works.contains(&work) {
                        hits.entry(section).or_default().insert(block);
                    }
                }
                Ok(())
            })
            .unwrap();
            out.extend(hits.into_iter().filter(|(_, blocks)| blocks.len() as u64 >= min).map(|(section, _)| section));
        }
        s.with(Db::Library, |c| {
            for slug in expect["works"].as_array().into_iter().flatten() {
                let mut stmt = c.prepare("SELECT s.id FROM section s JOIN work w ON w.id = s.work_id WHERE w.slug = ?1 AND w.lang = ?2")?;
                for id in stmt.query_map(rusqlite::params![slug.as_str().unwrap(), lang], |r| r.get::<_, i64>(0))? {
                    out.insert(id?);
                }
            }
            Ok(out)
        })
        .unwrap()
    }
}
