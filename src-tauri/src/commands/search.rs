//! Suche: Bibel je Ausgabe (FTS5), Rakower NT (im Speicher), Werke, Strong, Lexikon, Alles-Suche.
//!
//! Die Oberfläche schickt nie FTS-Syntax oder SQL, sondern die gegliederte Abfrage (`SearchQuery`:
//! UND-Gruppen von ODER-Gliedern, Ausschlüsse, NEAR). Hier entsteht daraus ein sicher gequoteter
//! FTS5-Ausdruck: Jedes Wort wird auf Buchstaben und Ziffern reduziert, nie gelangt ein Zeichen der
//! Eingabe ungequotet in den Ausdruck. Die Indizes der Bibel sind inhaltslos (`content=''`);
//! `rowid` ist `verse.rowid`, Text und Hervorhebung baut dieses Modul selbst.

use std::collections::HashMap;
use std::time::Instant;

use rusqlite::{params_from_iter, types::Value, Connection};
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::commands::bible::{locate_version, version_id};
use crate::commands::blocking;
use crate::commands::wordstudy::text::{localized, LText, Lang};
use crate::content::{ContentError, ContentStore, Db, Result};
use crate::guard::{check_read, ReadKind};
use crate::AppState;

const MAX_PAGE: i64 = 100;
const EXCERPT_WORK: usize = 200;
const FTS_VERSIONS: [&str; 5] = ["KJV", "LUT1912", "BSB", "ELB1905", "PLBG"];

fn err(msg: &str) -> ContentError {
    ContentError::Other(msg.to_string())
}

// --- Abfrage ----------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AltKind {
    Term,
    Phrase,
    Prefix,
    /// One word with `*` (any letters) and `?` (one letter) anywhere, e.g. `gl?ub*` or `*heit`.
    Wild,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Alt {
    pub kind: AltKind,
    pub text: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Near {
    pub a: Alt,
    pub b: Alt,
    pub distance: u32,
}

/// Gegliederte Abfrage: alle Gruppen müssen treffen (UND), in einer Gruppe genügt ein Glied (ODER).
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchQuery {
    #[serde(default)]
    pub all: Vec<Vec<Alt>>,
    #[serde(default)]
    pub not: Vec<Alt>,
    #[serde(default)]
    pub near: Vec<Near>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Scope {
    pub testament: Option<String>,
    pub book_from: Option<i64>,
    pub book_to: Option<i64>,
    pub chapter_from: Option<i64>,
    pub chapter_to: Option<i64>,
    /// Named search range (V040-ACCORDANCE #4): canon ID spans, inclusive; any of them.
    pub ranges: Option<Vec<[i64; 2]>>,
}

/// Most spans of a search range.
pub const MAX_RANGE_SPANS: usize = 300;

impl Scope {
    fn spans(&self) -> &[[i64; 2]] {
        match &self.ranges {
            Some(r) => &r[..r.len().min(MAX_RANGE_SPANS)],
            None => &[],
        }
    }

    fn in_spans(&self, canon: i64) -> bool {
        let s = self.spans();
        s.is_empty() || s.iter().any(|[a, b]| (*a..=*b).contains(&canon))
    }

    fn is_empty(&self) -> bool {
        self.spans().is_empty()
            && self.testament.is_none()
            && self.book_from.is_none()
            && self.book_to.is_none()
            && self.chapter_from.is_none()
            && self.chapter_to.is_none()
    }

    /// Bedingung über dem Vers-Alias `v`; Werte nur gebunden.
    fn sql(&self, params: &mut Vec<Value>) -> String {
        let mut out = String::new();
        if let Some(t) = &self.testament {
            out.push_str(" AND EXISTS (SELECT 1 FROM book bk WHERE bk.id = v.local_book AND bk.testament = ?)");
            params.push(Value::Text(if t == "NT" { "NT".into() } else { "OT".into() }));
        }
        for (cond, val) in [
            ("v.local_book >= ?", self.book_from),
            ("v.local_book <= ?", self.book_to),
            ("v.local_chapter >= ?", self.chapter_from),
            ("v.local_chapter <= ?", self.chapter_to),
        ] {
            if let Some(n) = val {
                out.push_str(" AND ");
                out.push_str(cond);
                params.push(Value::Integer(n));
            }
        }
        let spans = self.spans();
        if !spans.is_empty() {
            out.push_str(" AND (");
            for (i, [a, b]) in spans.iter().enumerate() {
                out.push_str(if i == 0 { "v.canon_id BETWEEN ? AND ?" } else { " OR v.canon_id BETWEEN ? AND ?" });
                params.push(Value::Integer(*a));
                params.push(Value::Integer(*b));
            }
            out.push(')');
        }
        out
    }
}

/// Wie ein Wort für Index und Vergleich gefaltet wird.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fold {
    /// `text_norm` der Bibel: Kleinschreibung, ä→ae, ö→oe, ü→ue, ß→ss.
    Bible,
    /// wie `Bible`, zusätzlich ł→l (Biblia Gdańska).
    BiblePl,
    /// Werke: nur Kleinschreibung; den Rest erledigt der Tokenizer.
    Works,
    /// Imported modules: like `BiblePl`, plus all combining marks removed (Greek accents and
    /// breathings, Hebrew points) and final sigma folded, so unaccented input finds accented text.
    Module,
}

pub(crate) fn index_fold(word: &str, fold: Fold) -> String {
    let lower = word.to_lowercase();
    if fold == Fold::Works {
        return lower;
    }
    if fold == Fold::Module {
        use unicode_normalization::UnicodeNormalization;
        let stripped: String = lower
            .nfd()
            .filter(|c| !matches!(*c as u32, 0x0300..=0x036F | 0x0591..=0x05C7 | 0x1DC0..=0x1DFF))
            .map(|c| if c == 'ς' { 'σ' } else { c })
            .collect::<String>()
            .nfc()
            .collect();
        return index_fold(&stripped, Fold::BiblePl);
    }
    let mut out = String::with_capacity(lower.len());
    for c in lower.chars() {
        match c {
            'ä' => out.push_str("ae"),
            'ö' => out.push_str("oe"),
            'ü' => out.push_str("ue"),
            'ß' => out.push_str("ss"),
            'ł' if fold == Fold::BiblePl => out.push('l'),
            _ => out.push(c),
        }
    }
    out
}

const DIA_FROM: &str = "àáâãåāăąçćčďéèêëēęěìíîïīńňñòóôõøōőřśšťùúûūůűýÿźżžł";
const DIA_TO: &str = "aaaaaaaacccdeeeeeeeiiiiinnnooooooorsstuuuuuuyyzzzl";

/// Like the tokenizer's `remove_diacritics`, used when comparing for highlighting.
fn strip_diacritics(s: &str) -> String {
    s.chars()
        .map(|c| {
            if c.is_ascii() {
                return c;
            }
            DIA_FROM.chars().position(|f| f == c).and_then(|i| DIA_TO.chars().nth(i)).unwrap_or(c)
        })
        .collect()
}

/// Letters, digits and combining marks (Hebrew points and accents, decomposed Greek accents) form words.
fn is_word_char(c: char) -> bool {
    c.is_alphanumeric() || unicode_normalization::char::is_combining_mark(c)
}

fn words_of(text: &str) -> impl Iterator<Item = &str> {
    text.split(|c: char| !is_word_char(c)).filter(|w| !w.is_empty())
}

/// Folded words of a text for an FTS column (`text_norm` of imported Bibles, module entries).
pub fn fold_for_index(text: &str, fold: Fold) -> String {
    words_of(text).map(|w| index_fold(w, fold)).collect::<Vec<_>>().join(" ")
}

#[derive(Debug, Clone)]
struct Clean {
    kind: AltKind,
    /// Wörter für den FTS-Ausdruck.
    idx: Vec<String>,
    /// Wörter für den Vergleich im Text (ohne Diakritika).
    mt: Vec<String>,
}

/// Fewest letters a wildcard pattern needs besides `*` and `?`.
const WILD_MIN_LETTERS: usize = 2;
/// Most index words one wildcard pattern expands to.
pub const WILD_MAX_TERMS: usize = 300;

/// A wildcard pattern folded like the index: letters, digits, `*` and `?` only.
fn clean_wild(text: &str, fold: Fold) -> Option<Clean> {
    let folded: String = strip_diacritics(&index_fold(text.trim(), fold)).chars().filter(|c| is_word_char(*c) || *c == '*' || *c == '?').collect();
    // Repeated stars mean the same as one.
    let mut pat = String::with_capacity(folded.len());
    for c in folded.chars() {
        if !(c == '*' && pat.ends_with('*')) {
            pat.push(c);
        }
    }
    if pat.chars().filter(|c| *c != '*' && *c != '?').count() < WILD_MIN_LETTERS {
        return None;
    }
    if !pat.contains(['*', '?']) {
        return Some(Clean { kind: AltKind::Term, idx: vec![pat.clone()], mt: vec![pat] });
    }
    Some(Clean { kind: AltKind::Wild, idx: vec![pat.clone()], mt: vec![pat] })
}

/// `*` matches any run of letters (also none), `?` exactly one.
pub(crate) fn glob_match(pattern: &str, word: &str) -> bool {
    let p: Vec<char> = pattern.chars().collect();
    let w: Vec<char> = word.chars().collect();
    let (mut pi, mut wi) = (0usize, 0usize);
    let (mut star, mut mark) = (None::<usize>, 0usize);
    while wi < w.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == w[wi]) {
            pi += 1;
            wi += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star = Some(pi);
            mark = wi;
            pi += 1;
        } else if let Some(sp) = star {
            pi = sp + 1;
            mark += 1;
            wi = mark;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

/// Letters before the first wildcard (`gl?ub*` → `gl`).
fn literal_prefix(pattern: &str) -> &str {
    &pattern[..pattern.find(['*', '?']).unwrap_or(pattern.len())]
}

/// Replaces every wildcard word of the query by the index words it matches (`vocab` lists the
/// words of the index matching a pattern, at most `WILD_MAX_TERMS + 1`). `None`: a required
/// group can match nothing, so there are no hits.
const WILD_SHORT: &str = "[search:wildShort] Ein Platzhalterwort braucht mindestens zwei Buchstaben.";

pub fn expand_wild(q: &SearchQuery, fold: Fold, vocab: &mut dyn FnMut(&str) -> Result<Vec<String>>) -> Result<Option<SearchQuery>> {
    // The typed query is checked before any pattern is looked up in the index.
    check_size(q, MAX_TERMS)?;
    let mut expand = |a: &Alt| -> Result<Vec<Alt>> {
        if a.kind != AltKind::Wild {
            return Ok(vec![a.clone()]);
        }
        let Some(c) = clean_wild(&a.text, fold) else {
            return Err(err(WILD_SHORT));
        };
        if c.kind == AltKind::Term {
            return Ok(vec![Alt { kind: AltKind::Term, text: c.idx[0].clone() }]);
        }
        let terms = vocab(&c.idx[0])?;
        if terms.len() > WILD_MAX_TERMS {
            return Err(err("[search:wildMany] Das Platzhalterwort passt auf zu viele Wörter. Bitte mehr Buchstaben angeben."));
        }
        Ok(terms.into_iter().map(|t| Alt { kind: AltKind::Term, text: t }).collect())
    };
    let mut all = Vec::with_capacity(q.all.len());
    for g in &q.all {
        let mut out = Vec::new();
        for a in g {
            out.extend(expand(a)?);
        }
        if out.is_empty() {
            return Ok(None);
        }
        all.push(out);
    }
    let mut not = Vec::new();
    for a in &q.not {
        not.extend(expand(a)?);
    }
    // NEAR takes single words or phrases: a wildcard there counts as its leading letters.
    let near = q
        .near
        .iter()
        .map(|n| {
            let fix = |a: &Alt| match a.kind {
                AltKind::Wild => Alt { kind: AltKind::Prefix, text: literal_prefix(&a.text.to_lowercase()).to_string() },
                _ => a.clone(),
            };
            Near { a: fix(&n.a), b: fix(&n.b), distance: n.distance }
        })
        .collect();
    Ok(Some(SearchQuery { all, not, near }))
}

/// Index words of an FTS5 table matching a folded wildcard pattern (through a temporary
/// `fts5vocab` table of this connection; nothing is written to the package).
fn fts_vocab(c: &Connection, table: &str, pattern: &str) -> Result<Vec<String>> {
    if !table.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
        return Err(err("invalid index"));
    }
    let vocab = format!("vocab_{table}");
    let exists: bool = c.query_row("SELECT EXISTS (SELECT 1 FROM temp.sqlite_master WHERE name = ?1)", [&vocab], |r| r.get(0))?;
    if !exists {
        // Package connections are opened read-only at file level and with `query_only`, which also
        // blocks the TEMP schema; it is lifted for this one CREATE of a temporary table only.
        let was: i64 = c.query_row("PRAGMA query_only", [], |r| r.get(0))?;
        c.execute_batch("PRAGMA query_only = 0;")?;
        let made = c.execute_batch(&format!("CREATE VIRTUAL TABLE IF NOT EXISTS temp.{vocab} USING fts5vocab(main, '{table}', 'row');"));
        if was != 0 {
            c.execute_batch("PRAGMA query_only = 1;")?;
        }
        made?;
    }
    let mut stmt = c.prepare(&format!("SELECT term FROM temp.vocab_{table} WHERE term GLOB ?1 LIMIT ?2"))?;
    let rows = stmt
        .query_map(rusqlite::params![pattern, (WILD_MAX_TERMS + 1) as i64], |r| r.get::<_, String>(0))?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(rows)
}

fn clean_alt(alt: &Alt, fold: Fold) -> Option<Clean> {
    if alt.kind == AltKind::Wild {
        return clean_wild(&alt.text, fold);
    }
    let idx: Vec<String> = words_of(&alt.text).map(|w| index_fold(w, fold)).collect();
    if idx.is_empty() {
        return None;
    }
    let mt = idx.iter().map(|w| strip_diacritics(w)).collect();
    let kind = if alt.kind == AltKind::Term && idx.len() > 1 { AltKind::Phrase } else { alt.kind };
    Some(Clean { kind, idx, mt })
}

#[derive(Debug, Clone)]
pub struct Prepared {
    all: Vec<Vec<Clean>>,
    not: Vec<Clean>,
    near: Vec<(Clean, Clean, u32)>,
}

/// Most groups (and excluded words) of a query and most alternatives in one group, as typed.
const MAX_TERMS: usize = 24;
/// Most NEAR pairs of a query.
const MAX_NEAR: usize = 8;

/// A query within the limits: `per_group` alternatives at most in a group and among the excluded
/// words ([`MAX_TERMS`] as typed, more only after [`expand_wild`]).
fn check_size(q: &SearchQuery, per_group: usize) -> Result<()> {
    if q.all.len() > MAX_TERMS || q.near.len() > MAX_NEAR || q.not.len() > per_group || q.all.iter().any(|g| g.len() > per_group) {
        return Err(err("Die Suchanfrage ist zu lang."));
    }
    Ok(())
}

/// A typed query, ready to search ([`MAX_TERMS`] alternatives per group).
pub fn prepare(q: &SearchQuery, fold: Fold) -> Result<Prepared> {
    check_size(q, MAX_TERMS)?;
    prepare_sized(q, fold)
}

/// A query after [`expand_wild`] (which checked it as typed): the expanded wildcards may bring up
/// to [`WILD_MAX_TERMS`] more words into a group.
pub fn prepare_expanded(q: &SearchQuery, fold: Fold) -> Result<Prepared> {
    check_size(q, MAX_TERMS + WILD_MAX_TERMS)?;
    prepare_sized(q, fold)
}

fn prepare_sized(q: &SearchQuery, fold: Fold) -> Result<Prepared> {
    // A wildcard word with too few letters is dropped by `clean_alt`; say why instead of
    // reporting an empty query (Bible and RNT prepare before `expand_wild`).
    let mut alts = q.all.iter().flatten().chain(q.not.iter()).chain(q.near.iter().flat_map(|n| [&n.a, &n.b]));
    if alts.any(|a| a.kind == AltKind::Wild && clean_wild(&a.text, fold).is_none()) {
        return Err(err(WILD_SHORT));
    }
    let all: Vec<Vec<Clean>> = q
        .all
        .iter()
        .map(|g| g.iter().filter_map(|a| clean_alt(a, fold)).collect::<Vec<_>>())
        .filter(|g| !g.is_empty())
        .collect();
    let near: Vec<(Clean, Clean, u32)> = q
        .near
        .iter()
        .filter_map(|n| Some((clean_alt(&n.a, fold)?, clean_alt(&n.b, fold)?, n.distance.min(100))))
        .collect();
    let not: Vec<Clean> = q.not.iter().filter_map(|a| clean_alt(a, fold)).collect();
    if all.is_empty() && near.is_empty() {
        return Err(err("Bitte mindestens ein Suchwort eingeben (ein Ausschluss allein sucht nichts)."));
    }
    Ok(Prepared { all, not, near })
}

fn alt_expr(c: &Clean) -> String {
    if c.kind == AltKind::Wild {
        // Wildcards are expanded before (`expand_wild`); left over, the leading letters search as a prefix.
        return format!("\"{}\"*", literal_prefix(&c.idx[0]));
    }
    format!("\"{}\"{}", c.idx.join(" "), if c.kind == AltKind::Prefix { "*" } else { "" })
}

/// Sicher gequoteter FTS5-Ausdruck.
fn fts_expr(p: &Prepared) -> String {
    let mut pos: Vec<String> = p
        .all
        .iter()
        .map(|g| if g.len() == 1 { alt_expr(&g[0]) } else { format!("({})", g.iter().map(alt_expr).collect::<Vec<_>>().join(" OR ")) })
        .collect();
    for (a, b, d) in &p.near {
        pos.push(format!("NEAR({} {}, {})", alt_expr(a), alt_expr(b), d));
    }
    let positive = pos.join(" AND ");
    if p.not.is_empty() {
        positive
    } else {
        format!("({}) {}", positive, p.not.iter().map(|a| format!("NOT {}", alt_expr(a))).collect::<Vec<_>>().join(" "))
    }
}

// --- Text, Treffer im Text, Auszüge -----------------------------------------------------

struct Tok {
    s: usize,
    e: usize,
    w: String,
}

fn tokenize(text: &str, fold: Fold) -> Vec<Tok> {
    let mut out = Vec::new();
    let mut start: Option<usize> = None;
    let mut push = |s: usize, e: usize| out.push(Tok { s, e, w: strip_diacritics(&index_fold(&text[s..e], fold)) });
    for (i, c) in text.char_indices() {
        if is_word_char(c) {
            start.get_or_insert(i);
        } else if let Some(s) = start.take() {
            push(s, i);
        }
    }
    if let Some(s) = start {
        push(s, text.len());
    }
    out
}

/// Fundstellen eines Glieds als (erstes Token, Länge in Tokens).
fn occurrences(c: &Clean, toks: &[Tok]) -> Vec<(usize, usize)> {
    let n = c.mt.len();
    let mut out = Vec::new();
    if toks.len() < n {
        return out;
    }
    for i in 0..=toks.len() - n {
        let ok = c.mt.iter().enumerate().all(|(k, w)| {
            let t = &toks[i + k].w;
            if k + 1 == n && c.kind == AltKind::Prefix {
                t.starts_with(w.as_str())
            } else if c.kind == AltKind::Wild {
                glob_match(w, t)
            } else {
                t == w
            }
        });
        if ok {
            out.push((i, n));
        }
    }
    out
}

/// Prüft die Abfrage am Text; liefert die zu markierenden Tokenbereiche oder `None`.
fn eval(p: &Prepared, toks: &[Tok]) -> Option<Vec<(usize, usize)>> {
    let mut marks = Vec::new();
    for g in &p.all {
        let mut any = false;
        for a in g {
            let o = occurrences(a, toks);
            any |= !o.is_empty();
            marks.extend(o);
        }
        if !any {
            return None;
        }
    }
    for (a, b, d) in &p.near {
        let (oa, ob) = (occurrences(a, toks), occurrences(b, toks));
        let mut found = false;
        for &(s1, l1) in &oa {
            for &(s2, l2) in &ob {
                let gap = if s2 >= s1 + l1 { s2 - (s1 + l1) } else if s1 >= s2 + l2 { s1 - (s2 + l2) } else { 0 };
                if gap as u32 <= *d && (s1, l1) != (s2, l2) {
                    found = true;
                    marks.push((s1, l1));
                    marks.push((s2, l2));
                }
            }
        }
        if !found {
            return None;
        }
    }
    for a in &p.not {
        if !occurrences(a, toks).is_empty() {
            return None;
        }
    }
    Some(marks)
}

/// Ein Stück Text, ggf. hervorgehoben.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Seg {
    pub t: String,
    pub h: bool,
}

/// Zerlegt `text` an den Byte-Bereichen `ranges`; mit `clip` nur ein Fenster um den ersten Treffer.
fn segments(text: &str, toks: &[Tok], marks: &[(usize, usize)], clip: Option<usize>) -> Vec<Seg> {
    let mut ranges: Vec<(usize, usize)> = marks.iter().map(|&(s, l)| (toks[s].s, toks[s + l - 1].e)).collect();
    ranges.sort();
    let mut merged: Vec<(usize, usize)> = Vec::new();
    for (s, e) in ranges {
        match merged.last_mut() {
            Some(last) if s <= last.1 => last.1 = last.1.max(e),
            _ => merged.push((s, e)),
        }
    }
    let (mut lo, mut hi) = (0, text.len());
    let (mut pre, mut post) = (false, false);
    if let Some(max) = clip {
        if text.chars().count() > max {
            let first = merged.first().map(|r| r.0).unwrap_or(0);
            let chars: Vec<(usize, char)> = text.char_indices().collect();
            let ci = chars.iter().position(|(b, _)| *b >= first).unwrap_or(0);
            let mut cs = ci.saturating_sub(max / 3);
            while cs > 0 && !chars[cs - 1].1.is_whitespace() && ci - cs < max / 2 + 20 {
                cs -= 1;
            }
            let ce = (cs + max).min(chars.len());
            lo = chars[cs].0;
            hi = if ce >= chars.len() { text.len() } else { chars[ce].0 };
            pre = lo > 0;
            post = hi < text.len();
        }
    }
    let mut out = Vec::new();
    if pre {
        out.push(Seg { t: "…".into(), h: false });
    }
    let mut pos = lo;
    for (s, e) in merged {
        let (s, e) = (s.max(lo), e.min(hi));
        if s >= e {
            continue;
        }
        if s > pos {
            out.push(Seg { t: text[pos..s].to_string(), h: false });
        }
        out.push(Seg { t: text[s..e].to_string(), h: true });
        pos = e;
    }
    if pos < hi {
        out.push(Seg { t: text[pos..hi].to_string(), h: false });
    }
    if post {
        out.push(Seg { t: "…".into(), h: false });
    }
    out
}

/// Snippet mit Markern (\u{1} … \u{2}) in Teile zerlegen und auf `max` Zeichen kürzen.
fn parse_snippet(s: &str, max: usize) -> Vec<Seg> {
    let mut out = Vec::new();
    let mut used = 0usize;
    let mut cur = String::new();
    let mut hit = false;
    let flush = |cur: &mut String, hit: bool, out: &mut Vec<Seg>, used: &mut usize| {
        if cur.is_empty() {
            return;
        }
        let room = max.saturating_sub(*used);
        let n = cur.chars().count();
        if n > room {
            let t: String = cur.chars().take(room).collect();
            if !t.is_empty() {
                out.push(Seg { t: format!("{t}…"), h: hit });
            }
            *used = max;
        } else {
            *used += n;
            out.push(Seg { t: std::mem::take(cur), h: hit });
        }
        cur.clear();
    };
    for c in s.chars() {
        match c {
            '\u{1}' => {
                flush(&mut cur, hit, &mut out, &mut used);
                hit = true;
            }
            '\u{2}' => {
                flush(&mut cur, hit, &mut out, &mut used);
                hit = false;
            }
            _ => cur.push(c),
        }
    }
    flush(&mut cur, hit, &mut out, &mut used);
    out
}

// --- Bibel ------------------------------------------------------------------------------

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct VerseHit {
    pub book: i64,
    pub chapter: i64,
    pub verse: i64,
    pub canon_id: i64,
    pub segs: Vec<Seg>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct BookCount {
    pub book: i64,
    pub count: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BibleSearchPage {
    /// Gesamtzahl im Bereich (nur bei `with_stats`, sonst 0).
    pub total: i64,
    /// Verteilung nach Büchern über die ganze Ausgabe, ohne Bereich (nur bei `with_stats`).
    pub by_book: Vec<BookCount>,
    pub hits: Vec<VerseHit>,
    /// Hat die Ausgabe weitere Treffer hinter dieser Seite?
    pub more: bool,
    /// Always `false` since 2026-12-14 (no edition is excerpt-only); kept for the serialized shape.
    pub protected: bool,
    pub ms: u64,
}

fn clamp_page(offset: i64, limit: i64) -> (i64, i64) {
    (offset.max(0), limit.clamp(1, MAX_PAGE))
}

/// Gemeinsame Seite über Verse: `base` ist `FROM … WHERE …` mit dem Vers-Alias `v`.
struct VerseSource {
    base: String,
    params: Vec<Value>,
    order: String,
}

fn verse_page(
    c: &Connection,
    src: &VerseSource,
    scope: &Scope,
    offset: i64,
    limit: i64,
    with_stats: bool,
    tokenizer: &dyn Fn(&str) -> Vec<Seg>,
) -> Result<BibleSearchPage> {
    let t0 = Instant::now();
    let (mut total, mut by_book) = (0, Vec::new());
    if with_stats {
        let mut stmt = c.prepare(&format!("SELECT v.local_book, count(*) {} GROUP BY v.local_book ORDER BY v.local_book", src.base))?;
        by_book = stmt
            .query_map(params_from_iter(src.params.iter()), |r| Ok(BookCount { book: r.get(0)?, count: r.get(1)? }))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        total = by_book.iter().map(|b| b.count).sum();
        if !scope.is_empty() {
            let mut params = src.params.clone();
            let sc = scope.sql(&mut params);
            total = c.query_row(&format!("SELECT count(*) {}{}", src.base, sc), params_from_iter(params.iter()), |r| r.get(0))?;
        }
    }
    let mut params = src.params.clone();
    let sc = scope.sql(&mut params);
    params.push(Value::Integer(limit + 1));
    params.push(Value::Integer(offset));
    let sql = format!(
        "SELECT v.local_book, v.local_chapter, v.local_verse, v.canon_id, v.text {}{} ORDER BY {} LIMIT ? OFFSET ?",
        src.base, sc, src.order
    );
    let mut stmt = c.prepare(&sql)?;
    let mut rows = stmt
        .query_map(params_from_iter(params.iter()), |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?, r.get::<_, i64>(3)?, r.get::<_, String>(4)?))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let more = rows.len() as i64 > limit;
    rows.truncate(limit as usize);
    let hits = rows
        .into_iter()
        .map(|(book, chapter, verse, canon_id, text)| VerseHit { book, chapter, verse, canon_id, segs: tokenizer(&text) })
        .collect();
    Ok(BibleSearchPage { total, by_book, hits, more, protected: false, ms: t0.elapsed().as_millis() as u64 })
}

/// The Racovian NT has no FTS index: it is searched through the in-memory token index.
fn is_rnt(version: &str) -> bool {
    version == "RNT1630"
}

fn fold_of(version: &str) -> Fold {
    if crate::modules::is_module_code(version) {
        Fold::Module
    } else if let Some(e) = crate::content::editions::edition(version) {
        // Greek/Hebrew editions: accent-, breathing- and point-insensitive.
        e.fold()
    } else if version == "PLBG" {
        Fold::BiblePl
    } else {
        Fold::Bible
    }
}

pub fn bible_search(
    store: &ContentStore,
    version: &str,
    query: &SearchQuery,
    scope: &Scope,
    offset: i64,
    limit: i64,
    with_stats: bool,
) -> Result<BibleSearchPage> {
    let (offset, limit) = clamp_page(offset, limit);
    let fold = fold_of(version);
    let prepared = prepare(query, fold)?;
    if is_rnt(version) {
        return rnt_search(store, version, &prepared, scope, offset, limit, with_stats);
    }
    if !has_fts(version) {
        return Err(err("Für diese Ausgabe gibt es keine Volltextsuche."));
    }
    store.with(locate_version(version), |c| {
        let Some((src, prepared)) = bible_source(c, version, query, fold, &prepared)? else { return Ok(empty_page()) };
        let hl = |text: &str| {
            let toks = tokenize(text, fold);
            let marks = eval(&prepared, &toks).unwrap_or_default();
            segments(text, &toks, &marks, None)
        };
        verse_page(c, &src, scope, offset, limit, with_stats, &hl).map_err(friendly_fts)
    })
}

/// Whether `version` has a full-text index (bundled FTS edition, optional edition or imported Bible).
fn has_fts(version: &str) -> bool {
    FTS_VERSIONS.contains(&version) || crate::content::editions::edition(version).is_some() || crate::modules::bible_slot(version).is_some()
}

/// The verse source of a text search in an FTS edition, with the prepared query after wildcard
/// expansion (`None`: a wildcard that matches no word of the edition).
fn bible_source(c: &Connection, version: &str, query: &SearchQuery, fold: Fold, prepared: &Prepared) -> Result<Option<(VerseSource, Prepared)>> {
    let table = format!("fts_bible_{}", version.to_lowercase());
    let prepared = if has_wild(query) {
        match expand_wild(query, fold, &mut |p| fts_vocab(c, &table, p))? {
            Some(q) => prepare_expanded(&q, fold)?,
            None => return Ok(None),
        }
    } else {
        prepared.clone()
    };
    let expr = format!("text_norm : ({})", fts_expr(&prepared));
    let vid = version_id(c, version)?;
    let src = VerseSource {
        base: format!("FROM {table} JOIN verse v ON v.rowid = {table}.rowid WHERE {table} MATCH ? AND v.version_id = ?"),
        params: vec![Value::Text(expr), Value::Integer(vid)],
        order: format!("{table}.rowid"),
    };
    Ok(Some((src, prepared)))
}

fn has_wild(q: &SearchQuery) -> bool {
    q.all.iter().flatten().chain(q.not.iter()).chain(q.near.iter().flat_map(|n| [&n.a, &n.b])).any(|a| a.kind == AltKind::Wild)
}

fn empty_page() -> BibleSearchPage {
    BibleSearchPage { total: 0, by_book: Vec::new(), hits: Vec::new(), more: false, protected: false, ms: 0 }
}

/// FTS5-Fehler (sollte durch das Quoten nicht vorkommen) freundlich melden.
fn friendly_fts(e: ContentError) -> ContentError {
    match e {
        ContentError::Sql(ref s) if s.to_string().contains("fts5") => err("Diese Suchanfrage kann nicht ausgeführt werden. Bitte einfacher formulieren."),
        other => other,
    }
}

struct RntVerse {
    book: i64,
    chapter: i64,
    verse: i64,
    canon: i64,
    text: String,
    toks: Vec<Tok>,
}

/// In-memory token index of the Racovian NT (built on first search, lives only in this process).
static RNT_INDEX: std::sync::OnceLock<Vec<RntVerse>> = std::sync::OnceLock::new();
static RNT_GATE: parking_lot::Mutex<()> = parking_lot::Mutex::new(());

/// The token index of the Racovian NT, built on first use by one caller (others wait for it).
fn rnt_index(store: &ContentStore, version: &str) -> Result<&'static [RntVerse]> {
    let fold = Fold::Bible;
    let built = crate::commands::build_once(&RNT_INDEX, &RNT_GATE, || {
        let rows = store.with(Db::Library, |c| {
            let vid = version_id(c, version)?;
            let mut stmt = c.prepare("SELECT v.local_book, v.local_chapter, v.local_verse, v.canon_id, v.text FROM verse v WHERE v.version_id = ? ORDER BY v.local_book, v.local_chapter, v.local_verse")?;
            let rows = stmt
                .query_map([vid], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?, r.get::<_, i64>(3)?, r.get::<_, String>(4)?)))?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            Ok(rows)
        })?;
        Ok(rows
            .into_iter()
            .map(|(book, chapter, verse, canon, text)| {
                let toks = tokenize(&text, fold);
                RntVerse { book, chapter, verse, canon, text, toks }
            })
            .collect())
    })?;
    Ok(built)
}

/// Racovian NT (free): no FTS index; verses are checked in Rust.
fn rnt_search(store: &ContentStore, version: &str, p: &Prepared, scope: &Scope, offset: i64, limit: i64, with_stats: bool) -> Result<BibleSearchPage> {
    let t0 = Instant::now();
    let rows = rnt_index(store, version)?;
    let testament_books: Vec<i64> = if let Some(t) = scope.testament.as_deref() {
        store.with(Db::Library, |c| {
            let mut s = c.prepare("SELECT id FROM book WHERE testament = ?")?;
            let v = s.query_map([t], |r| r.get(0))?.collect::<std::result::Result<Vec<_>, _>>()?;
            Ok(v)
        })?
    } else {
        Vec::new()
    };
    let mut by_book: Vec<BookCount> = Vec::new();
    let mut hits: Vec<(i64, i64, i64, i64, Vec<Seg>)> = Vec::new();
    let mut total = 0i64;
    for v in rows {
        let (book, chapter, verse, canon) = (v.book, v.chapter, v.verse, v.canon);
        let Some(marks) = eval(p, &v.toks) else { continue };
        match by_book.last_mut() {
            Some(b) if b.book == book => b.count += 1,
            _ => by_book.push(BookCount { book, count: 1 }),
        }
        let in_scope = scope.testament.is_none() || testament_books.contains(&book);
        let in_scope = in_scope
            && scope.book_from.map_or(true, |b| book >= b)
            && scope.book_to.map_or(true, |b| book <= b)
            && scope.chapter_from.map_or(true, |c| chapter >= c)
            && scope.chapter_to.map_or(true, |c| chapter <= c)
            && scope.in_spans(canon);
        if !in_scope {
            continue;
        }
        total += 1;
        if total > offset && (hits.len() as i64) <= limit {
            hits.push((book, chapter, verse, canon, segments(&v.text, &v.toks, &marks, None)));
        }
    }
    let more = hits.len() as i64 > limit;
    hits.truncate(limit as usize);
    Ok(BibleSearchPage {
        total: if with_stats { total } else { 0 },
        by_book: if with_stats { by_book } else { Vec::new() },
        hits: hits.into_iter().map(|(book, chapter, verse, canon_id, segs)| VerseHit { book, chapter, verse, canon_id, segs }).collect(),
        more,
        protected: false,
        ms: t0.elapsed().as_millis() as u64,
    })
}

/// Strong-Suche: alle Verse der Ausgabe mit der Nummer (Grundtext, eigene Zuordnung der Ausgabe).
pub fn strong_search(
    store: &ContentStore,
    version: &str,
    testament: &str,
    number: i64,
    scope: &Scope,
    offset: i64,
    limit: i64,
    with_stats: bool,
) -> Result<BibleSearchPage> {
    if is_rnt(version) {
        return Err(err("Für das Rakower NT gibt es keine Strong-Zuordnung."));
    }
    let (offset, limit) = clamp_page(offset, limit);
    store.with(locate_version(version), |c| {
        let src = strong_source(c, version, testament, number)?;
        let plain = |text: &str| vec![Seg { t: text.to_string(), h: false }];
        verse_page(c, &src, scope, offset, limit, with_stats, &plain)
    })
}

/// Verses of `version` that carry Strong number `number` (original-language words of the verse or
/// the edition's own tags).
fn strong_source(c: &Connection, version: &str, testament: &str, number: i64) -> Result<VerseSource> {
    let testament = if testament == "OT" { "OT" } else { "NT" };
    let vid = version_id(c, version)?;
    // Imported Bibles carry no original-language words: only their own Strong tags count.
    let module = crate::modules::is_module_code(version);
    let mut sources = if module {
        String::from("SELECT canon_id FROM token_strong WHERE version_id = ? AND testament = ? AND strong = ?")
    } else {
        String::from("SELECT canon_id FROM src_word WHERE testament = ? AND strong = ? UNION SELECT canon_id FROM token_strong WHERE version_id = ? AND testament = ? AND strong = ?")
    };
    if version == "KJV" {
        sources.push_str(" UNION SELECT canon_id FROM kjv_token_strong WHERE testament = ? AND strong = ?");
    }
    // Positional parameters in order of appearance: edition, (testament, number,) edition, testament, number (, testament, number).
    let mut params = vec![Value::Integer(vid)];
    if !module {
        params.extend([Value::Text(testament.into()), Value::Integer(number)]);
    }
    params.extend([Value::Integer(vid), Value::Text(testament.into()), Value::Integer(number)]);
    if version == "KJV" {
        params.extend([Value::Text(testament.into()), Value::Integer(number)]);
    }
    Ok(VerseSource { base: format!("FROM verse v WHERE v.version_id = ? AND v.canon_id IN ({sources})"), params, order: "v.rowid".into() })
}

// --- Hit lists (references only, V040-ACCORDANCE #6) ---------------------------------------

/// One verse of a hit list: canon ID, book and chapter in the edition's own numbering. References
/// only, never text, so a whole list may leave the backend (bounded by `max`).
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct VerseRef(pub i64, pub i64, pub i64);

#[derive(Debug, Default)]
pub struct RefList {
    pub refs: Vec<VerseRef>,
    /// More verses matched than `max`.
    pub truncated: bool,
}

fn verse_refs(c: &Connection, src: &VerseSource, scope: &Scope, max: usize) -> Result<RefList> {
    let mut params = src.params.clone();
    let sc = scope.sql(&mut params);
    params.push(Value::Integer(max as i64 + 1));
    let sql = format!("SELECT v.canon_id, v.local_book, v.local_chapter {}{} ORDER BY {} LIMIT ?", src.base, sc, src.order);
    let mut stmt = c.prepare(&sql)?;
    let mut refs = stmt
        .query_map(params_from_iter(params.iter()), |r| Ok(VerseRef(r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let truncated = refs.len() > max;
    refs.truncate(max);
    Ok(RefList { refs, truncated })
}

/// Every verse a Bible text search finds inside `scope` (at most `max`), as references.
pub fn bible_refs(store: &ContentStore, version: &str, query: &SearchQuery, scope: &Scope, max: usize) -> Result<RefList> {
    let fold = fold_of(version);
    let prepared = prepare(query, fold)?;
    if is_rnt(version) {
        let rows = rnt_index(store, version)?;
        let testament_books: Vec<i64> = match scope.testament.as_deref() {
            Some(t) => store.with(Db::Library, |c| {
                let mut s = c.prepare("SELECT id FROM book WHERE testament = ?")?;
                let v = s.query_map([t], |r| r.get(0))?.collect::<std::result::Result<Vec<_>, _>>()?;
                Ok(v)
            })?,
            None => Vec::new(),
        };
        let mut out = RefList::default();
        for v in rows {
            let in_scope = (scope.testament.is_none() || testament_books.contains(&v.book))
                && scope.book_from.is_none_or(|b| v.book >= b)
                && scope.book_to.is_none_or(|b| v.book <= b)
                && scope.chapter_from.is_none_or(|c| v.chapter >= c)
                && scope.chapter_to.is_none_or(|c| v.chapter <= c)
                && scope.in_spans(v.canon);
            if !in_scope || eval(&prepared, &v.toks).is_none() {
                continue;
            }
            if out.refs.len() == max {
                out.truncated = true;
                break;
            }
            out.refs.push(VerseRef(v.canon, v.book, v.chapter));
        }
        return Ok(out);
    }
    if !has_fts(version) {
        return Err(err("Für diese Ausgabe gibt es keine Volltextsuche."));
    }
    store.with(locate_version(version), |c| match bible_source(c, version, query, fold, &prepared)? {
        Some((src, _)) => verse_refs(c, &src, scope, max).map_err(friendly_fts),
        None => Ok(RefList::default()),
    })
}

/// Every verse of `version` with Strong number `number` inside `scope` (at most `max`).
pub fn strong_refs(store: &ContentStore, version: &str, testament: &str, number: i64, scope: &Scope, max: usize) -> Result<RefList> {
    if is_rnt(version) {
        return Err(err("Für das Rakower NT gibt es keine Strong-Zuordnung."));
    }
    store.with(locate_version(version), |c| {
        let src = strong_source(c, version, testament, number)?;
        verse_refs(c, &src, scope, max)
    })
}

/// Words per chapter of `version`: `(book, chapter, words)` in the edition's numbering, counted
/// like the search tokenizer counts them. Numbers only.
pub fn chapter_words(store: &ContentStore, version: &str) -> Result<Vec<(i64, i64, u32)>> {
    let mut out: Vec<(i64, i64, u32)> = Vec::new();
    let mut add = |book: i64, chapter: i64, n: u32| match out.last_mut() {
        Some(x) if x.0 == book && x.1 == chapter => x.2 += n,
        _ => out.push((book, chapter, n)),
    };
    if is_rnt(version) {
        for v in rnt_index(store, version)? {
            add(v.book, v.chapter, v.toks.len() as u32);
        }
        return Ok(out);
    }
    store.with(locate_version(version), |c| {
        let vid = version_id(c, version)?;
        let mut stmt = c.prepare("SELECT local_book, local_chapter, text FROM verse WHERE version_id = ? ORDER BY local_book, local_chapter, local_verse")?;
        let mut rows = stmt.query([vid])?;
        while let Some(r) = rows.next()? {
            let text: String = r.get(2)?;
            add(r.get(0)?, r.get(1)?, words_of(&text).count() as u32);
        }
        Ok(())
    })?;
    Ok(out)
}

// --- Lexikon ----------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StrongHit {
    pub testament: String,
    pub number: i64,
    pub lemma: Option<String>,
    pub translit: Option<String>,
    /// Lexicon gloss in the requested language (fallback flagged).
    pub gloss: Option<LText>,
}

/// Lexicon entries whose lemma, transliteration or gloss (DE, EN, PL) contains `text`.
pub fn strong_entries(store: &ContentStore, text: &str, limit: i64, lang: Lang) -> Result<Vec<StrongHit>> {
    let word: String = text.trim().chars().filter(|c| c.is_alphanumeric() || *c == ' ').collect();
    if word.is_empty() {
        return Ok(Vec::new());
    }
    let like = format!("%{}%", word.to_lowercase());
    let starts = format!("{}%", word.to_lowercase());
    let limit = limit.clamp(1, 50);
    store.with(Db::Bible, |c| {
        let mut stmt = c.prepare(
            "SELECT s.testament, s.number, s.lemma, s.translit, s.gloss_de, s.gloss_en, p.gloss_pl
               FROM strong s LEFT JOIN strong_pl p ON p.testament = s.testament AND p.number = s.number
              WHERE lower(s.lemma) LIKE ?1 OR lower(s.translit) LIKE ?1 OR lower(s.gloss_de) LIKE ?1 OR lower(s.gloss_en) LIKE ?1
                 OR lower(p.gloss_pl) LIKE ?1
              ORDER BY (lower(s.gloss_de) = ?3 OR lower(s.gloss_en) = ?3 OR lower(p.gloss_pl) = ?3 OR lower(s.translit) = ?3
                        OR lower(s.lemma) = ?3) DESC,
                       (lower(s.gloss_de) LIKE ?2 OR lower(s.gloss_en) LIKE ?2 OR lower(p.gloss_pl) LIKE ?2 OR lower(s.translit) LIKE ?2
                        OR lower(s.lemma) LIKE ?2) DESC,
                       length(coalesce(s.gloss_de, s.gloss_en, '')), s.number
              LIMIT ?4",
        )?;
        let rows = stmt
            .query_map(rusqlite::params![like, starts, word.to_lowercase(), limit], |r| {
                Ok(StrongHit {
                    testament: r.get(0)?,
                    number: r.get(1)?,
                    lemma: r.get(2)?,
                    translit: r.get(3)?,
                    gloss: localized(lang, r.get(4)?, r.get(5)?, r.get(6)?),
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    })
}

// --- Werke ------------------------------------------------------------------------------

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkFilter {
    pub lang: Option<String>,
    pub author: Option<String>,
    pub work_id: Option<i64>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct WorkCount {
    pub work_id: i64,
    pub title: String,
    pub author: Option<String>,
    pub lang: String,
    pub count: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkHit {
    pub work_id: i64,
    pub work_title: String,
    pub section_id: i64,
    pub section_title: Option<String>,
    pub block_id: i64,
    /// `block` oder `footnote`.
    pub kind: String,
    pub segs: Vec<Seg>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkSearchPage {
    /// Nur auf der ersten Seite.
    pub total: i64,
    pub works: Vec<WorkCount>,
    pub hits: Vec<WorkHit>,
    pub more: bool,
    pub ms: u64,
}

struct WorkMeta {
    title: String,
    author: Option<String>,
    lang: String,
}

fn work_meta(store: &ContentStore, ids: &[i64]) -> Result<HashMap<i64, WorkMeta>> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let list = ids.iter().map(i64::to_string).collect::<Vec<_>>().join(",");
    store.with(Db::Library, |c| {
        let mut stmt = c.prepare(&format!("SELECT id, title, author, lang FROM work WHERE id IN ({list})"))?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, i64>(0)?, WorkMeta { title: r.get(1)?, author: r.get(2)?, lang: r.get(3)? })))?
            .collect::<std::result::Result<HashMap<_, _>, _>>()?;
        Ok(rows)
    })
}

fn filter_ids(store: &ContentStore, f: &WorkFilter) -> Result<Option<Vec<i64>>> {
    if f.lang.is_none() && f.author.is_none() && f.work_id.is_none() {
        return Ok(None);
    }
    store
        .with(Db::Library, |c| {
            let mut stmt = c.prepare("SELECT id FROM work WHERE (?1 IS NULL OR lang = ?1) AND (?2 IS NULL OR author = ?2) AND (?3 IS NULL OR id = ?3)")?;
            let ids = stmt.query_map(rusqlite::params![f.lang, f.author, f.work_id], |r| r.get(0))?.collect::<std::result::Result<Vec<i64>, _>>()?;
            Ok(ids)
        })
        .map(Some)
}

/// The sections with the list of the other books of the series (cover, title, blurb): catalogue
/// pages of the printed volumes, no text of the work, so the search leaves them out.
const SERIES_LISTS: &str = "'weitere-buecher', 'weitere-buecher-aus-dieser-reihe', 'more-books-in-this-series'";

/// ` AND section_id NOT IN (…)` for [`SERIES_LISTS`]; empty when the library has none.
fn without_series_lists(store: &ContentStore) -> Result<String> {
    let ids: Vec<String> = store.with(Db::Library, |c| {
        let mut stmt = c.prepare(&format!("SELECT id FROM section WHERE slug IN ({SERIES_LISTS})"))?;
        let v = stmt.query_map([], |r| r.get::<_, i64>(0))?.map(|r| r.map(|id| id.to_string())).collect::<std::result::Result<_, _>>()?;
        Ok(v)
    })?;
    Ok(if ids.is_empty() { String::new() } else { format!(" AND section_id NOT IN ({})", ids.join(",")) })
}

pub fn work_search(store: &ContentStore, query: &SearchQuery, filter: &WorkFilter, offset: i64, limit: i64) -> Result<WorkSearchPage> {
    let t0 = Instant::now();
    let (offset, limit) = clamp_page(offset, limit.min(50));
    let prepared = if has_wild(query) {
        match store.with(Db::Studio, |c| expand_wild(query, Fold::Works, &mut |p| fts_vocab(c, "work_fts", p)))? {
            Some(q) => prepare_expanded(&q, Fold::Works)?,
            None => return Ok(WorkSearchPage { total: 0, works: Vec::new(), hits: Vec::new(), more: false, ms: 0 }),
        }
    } else {
        prepare(query, Fold::Works)?
    };
    let expr = fts_expr(&prepared);
    let ids = filter_ids(store, filter)?;
    let empty = WorkSearchPage { total: 0, works: Vec::new(), hits: Vec::new(), more: false, ms: 0 };
    let work_cond = match &ids {
        Some(v) if v.is_empty() => return Ok(empty),
        Some(v) => format!(" AND work_id IN ({})", v.iter().map(i64::to_string).collect::<Vec<_>>().join(",")),
        None => String::new(),
    } + &without_series_lists(store)?;
    let (mut total, mut counts) = (0i64, Vec::<(i64, i64)>::new());
    if offset == 0 {
        counts = store.with(Db::Studio, |c| {
            let mut stmt = c.prepare(&format!("SELECT work_id, count(*) FROM work_fts WHERE work_fts MATCH ?1{work_cond} GROUP BY work_id"))?;
            let v = stmt.query_map([&expr], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<std::result::Result<Vec<_>, _>>()?;
            Ok(v)
        })
        .map_err(friendly_fts)?;
        total = counts.iter().map(|c| c.1).sum();
    }
    let rows = store
        .with(Db::Studio, |c| {
            let mut stmt = c.prepare(&format!(
                "SELECT work_id, section_id, block_id, kind, snippet(work_fts, 0, char(1), char(2), '…', 24)
                   FROM work_fts WHERE work_fts MATCH ?1{work_cond} ORDER BY rowid LIMIT ?2 OFFSET ?3"
            ))?;
            let v = stmt
                .query_map(rusqlite::params![expr, limit + 1, offset], |r| {
                    Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?, r.get::<_, String>(3)?, r.get::<_, String>(4)?))
                })?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            Ok(v)
        })
        .map_err(friendly_fts)?;
    let more = rows.len() as i64 > limit;
    let rows: Vec<_> = rows.into_iter().take(limit as usize).collect();
    check_read(ReadKind::Excerpt, rows.len() as u32)?;

    let mut wids: Vec<i64> = rows.iter().map(|r| r.0).chain(counts.iter().map(|c| c.0)).collect();
    wids.sort_unstable();
    wids.dedup();
    let meta = work_meta(store, &wids)?;
    let sids: Vec<String> = rows.iter().map(|r| r.1.to_string()).collect();
    let mut sections: HashMap<i64, Option<String>> = HashMap::new();
    if !sids.is_empty() {
        sections = store.with(Db::Library, |c| {
            let mut stmt = c.prepare(&format!("SELECT id, title FROM section WHERE id IN ({})", sids.join(",")))?;
            let m = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?)))?.collect::<std::result::Result<HashMap<_, _>, _>>()?;
            Ok(m)
        })?;
    }
    let hits = rows
        .into_iter()
        .map(|(work_id, section_id, block_id, kind, snip)| WorkHit {
            work_id,
            work_title: meta.get(&work_id).map(|m| m.title.clone()).unwrap_or_default(),
            section_id,
            section_title: sections.get(&section_id).cloned().flatten(),
            block_id,
            kind,
            segs: parse_snippet(&snip, EXCERPT_WORK),
        })
        .collect();
    let mut works: Vec<WorkCount> = counts
        .into_iter()
        .filter_map(|(id, count)| meta.get(&id).map(|m| WorkCount { work_id: id, title: m.title.clone(), author: m.author.clone(), lang: m.lang.clone(), count }))
        .collect();
    works.sort_by(|a, b| b.count.cmp(&a.count).then(a.work_id.cmp(&b.work_id)));
    Ok(WorkSearchPage { total, works, hits, more, ms: t0.elapsed().as_millis() as u64 })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkFacet {
    pub id: i64,
    /// Stable across content updates (with `lang`); `id` is not (saved searches keep the slug).
    /// `None` if the catalog row has none.
    pub slug: Option<String>,
    pub title: String,
    pub author: Option<String>,
    pub lang: String,
}

/// Auswahllisten der Werkesuche (Kataloginformation, kein Werktext).
pub fn work_facets(store: &ContentStore) -> Result<Vec<WorkFacet>> {
    store.with(Db::Library, |c| {
        let mut stmt = c.prepare("SELECT id, slug, title, author, lang FROM work ORDER BY lang, author, title")?;
        let v = stmt
            .query_map([], |r| Ok(WorkFacet { id: r.get(0)?, slug: r.get(1)?, title: r.get(2)?, author: r.get(3)?, lang: r.get(4)? }))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(v)
    })
}

// --- Alles-Suche ------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AllSearch {
    pub bible: BibleSearchPage,
    pub works: WorkSearchPage,
    pub lexicon: Vec<StrongHit>,
}

// --- Befehle ----------------------------------------------------------------------------

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn search_bible(
    state: State<'_, AppState>,
    version: String,
    query: SearchQuery,
    scope: Option<Scope>,
    offset: Option<i64>,
    limit: Option<i64>,
    with_stats: Option<bool>,
) -> Result<BibleSearchPage> {
    let store = state.store()?;
    blocking(move || bible_search(&store, &version, &query, &scope.unwrap_or_default(), offset.unwrap_or(0), limit.unwrap_or(50), with_stats.unwrap_or(false))).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn search_strong(
    state: State<'_, AppState>,
    version: String,
    testament: String,
    number: i64,
    scope: Option<Scope>,
    offset: Option<i64>,
    limit: Option<i64>,
    with_stats: Option<bool>,
) -> Result<BibleSearchPage> {
    let store = state.store()?;
    blocking(move || strong_search(&store, &version, &testament, number, &scope.unwrap_or_default(), offset.unwrap_or(0), limit.unwrap_or(50), with_stats.unwrap_or(false))).await
}

#[tauri::command]
pub async fn search_strong_entries(state: State<'_, AppState>, text: String, limit: Option<i64>, lang: Option<Lang>) -> Result<Vec<StrongHit>> {
    let store = state.store()?;
    blocking(move || strong_entries(&store, &text, limit.unwrap_or(20), lang.unwrap_or(Lang::En))).await
}

#[tauri::command]
pub async fn search_works(state: State<'_, AppState>, query: SearchQuery, filter: Option<WorkFilter>, offset: Option<i64>, limit: Option<i64>) -> Result<WorkSearchPage> {
    let store = state.store()?;
    blocking(move || work_search(&store, &query, &filter.unwrap_or_default(), offset.unwrap_or(0), limit.unwrap_or(50))).await
}

#[tauri::command]
pub async fn search_work_facets(state: State<'_, AppState>) -> Result<Vec<WorkFacet>> {
    let store = state.store()?;
    blocking(move || work_facets(&store)).await
}

/// Ein Feld für alles: Bibel (Ausgabe der Gruppe), Werke, Lexikon (`text` = erstes Suchwort).
#[tauri::command]
pub async fn search_all(
    state: State<'_, AppState>,
    version: String,
    query: SearchQuery,
    text: String,
    limit: Option<i64>,
    lang: Option<Lang>,
) -> Result<AllSearch> {
    let store = state.store()?;
    let n = limit.unwrap_or(5).clamp(1, 10);
    blocking(move || {
        let bible = bible_search(&store, &version, &query, &Scope::default(), 0, n, true)?;
        let works = work_search(&store, &query, &WorkFilter::default(), 0, n)?;
        let lexicon = strong_entries(&store, &text, n, lang.unwrap_or(Lang::En))?;
        Ok(AllSearch { bible, works, lexicon })
    })
    .await
}

// --- Tests ------------------------------------------------------------------------------

#[cfg(test)]
mod unit {
    use super::*;

    fn term(s: &str) -> Alt {
        Alt { kind: AltKind::Term, text: s.into() }
    }

    #[test]
    fn diacritic_tables_have_equal_length() {
        assert_eq!(DIA_FROM.chars().count(), DIA_TO.chars().count());
    }

    #[test]
    fn expression_is_quoted_and_composed() {
        let q = SearchQuery {
            all: vec![vec![term("Gnade\"; DROP")], vec![term("Liebe"), Alt { kind: AltKind::Prefix, text: "Glaub".into() }]],
            not: vec![Alt { kind: AltKind::Phrase, text: "falsche Propheten".into() }],
            near: vec![Near { a: term("Gott"), b: term("Wort"), distance: 5 }],
        };
        let e = fts_expr(&prepare(&q, Fold::Bible).unwrap());
        assert_eq!(e, "(\"gnade drop\" AND (\"liebe\" OR \"glaub\"*) AND NEAR(\"gott\" \"wort\", 5)) NOT \"falsche propheten\"");
    }

    #[test]
    fn only_exclusion_is_friendly_error() {
        let q = SearchQuery { all: vec![], not: vec![term("x")], near: vec![] };
        assert!(prepare(&q, Fold::Bible).unwrap_err().to_string().contains("Suchwort"));
    }

    #[test]
    fn highlight_folds_umlauts_and_prefix() {
        let q = SearchQuery { all: vec![vec![term("Gnade")], vec![Alt { kind: AltKind::Prefix, text: "glaeub".into() }]], ..Default::default() };
        let p = prepare(&q, Fold::Bible).unwrap();
        let text = "Aus Gnade seid ihr gläubig geworden";
        let toks = tokenize(text, Fold::Bible);
        let marks = eval(&p, &toks).unwrap();
        let segs = segments(text, &toks, &marks, None);
        let hits: Vec<&str> = segs.iter().filter(|s| s.h).map(|s| s.t.as_str()).collect();
        assert_eq!(hits, vec!["Gnade", "gläubig"]);
    }

    #[test]
    fn original_languages_match_without_accents_and_points() {
        // Hebrew words keep their points together (no split at combining marks); maqqef separates.
        let gen = "בְּרֵאשִׁ֖ית בָּרָ֣א אֱלֹהִ֑ים עַל־פְּנֵ֣י";
        assert_eq!(fold_for_index(gen, Fold::Module), "בראשית ברא אלהים על פני");
        let q = SearchQuery { all: vec![vec![term("אלהים")]], ..Default::default() };
        let p = prepare(&q, Fold::Module).unwrap();
        let toks = tokenize(gen, Fold::Module);
        let segs = segments(gen, &toks, &eval(&p, &toks).unwrap(), None);
        assert_eq!(segs.iter().filter(|s| s.h).map(|s| s.t.as_str()).collect::<Vec<_>>(), vec!["אֱלֹהִ֑ים"]);
        // Greek: unaccented input, final sigma, breathing; decomposed input as well.
        let joh = "Ἐν ἀρχῇ ἦν ὁ λόγος, καὶ ὁ λόγος ἦν πρὸς τὸν θεόν";
        assert_eq!(fold_for_index(joh, Fold::Module), "εν αρχη ην ο λογοσ και ο λογοσ ην προσ τον θεον");
        for input in ["λογος", "ΛΌΓΟΣ", "λο\u{301}γος"] {
            let q = SearchQuery { all: vec![vec![term(input)]], ..Default::default() };
            let p = prepare(&q, Fold::Module).unwrap();
            assert_eq!(eval(&p, &tokenize(joh, Fold::Module)).map(|m| m.len()), Some(2), "{input}");
        }
    }

    #[test]
    fn near_and_not_in_matcher() {
        let q = SearchQuery { near: vec![Near { a: term("a"), b: term("d"), distance: 2 }], ..Default::default() };
        let p = prepare(&q, Fold::Bible).unwrap();
        assert!(eval(&p, &tokenize("a b c d", Fold::Bible)).is_some());
        assert!(eval(&p, &tokenize("a b c x d", Fold::Bible)).is_none());
        let q = SearchQuery { all: vec![vec![term("a")]], not: vec![term("b")], near: vec![] };
        let p = prepare(&q, Fold::Bible).unwrap();
        assert!(eval(&p, &tokenize("a c", Fold::Bible)).is_some());
        assert!(eval(&p, &tokenize("a b", Fold::Bible)).is_none());
    }

    #[test]
    fn range_spans_in_sql_and_memory() {
        let sc = Scope { ranges: Some(vec![[45_000_000, 45_999_999], [46_001_000, 46_004_999]]), ..Default::default() };
        let mut p = Vec::new();
        assert_eq!(sc.sql(&mut p), " AND (v.canon_id BETWEEN ? AND ? OR v.canon_id BETWEEN ? AND ?)");
        assert_eq!(p.len(), 4);
        assert!(!sc.is_empty());
        assert!(sc.in_spans(46_003_016) && !sc.in_spans(46_005_001) && sc.in_spans(45_001_001));
        assert!(Scope::default().in_spans(1) && Scope { ranges: Some(vec![]), ..Default::default() }.is_empty());
    }

    #[test]
    fn wildcards_match_and_expand() {
        assert!(glob_match("gl?ub*", "glaubig"));
        assert!(glob_match("*heit", "gottheit"));
        assert!(glob_match("g*t*t", "gottheit"));
        assert!(!glob_match("g*t*t", "gottheitx"));
        assert!(!glob_match("gl?ub", "glaaub"));
        assert!(glob_match("a*", "a"));
        let wild = |t: &str| Alt { kind: AltKind::Wild, text: t.into() };
        // Highlighting and the in-memory path (Rakow NT) match the pattern directly, umlauts folded.
        let q = SearchQuery { all: vec![vec![wild("Gl?ub*")]], ..Default::default() };
        let p = prepare(&q, Fold::Bible).unwrap();
        let text = "Der Glaube und die Gläubigen glauben";
        let toks = tokenize(text, Fold::Bible);
        let segs = segments(text, &toks, &eval(&p, &toks).unwrap(), None);
        assert_eq!(segs.iter().filter(|s| s.h).map(|s| s.t.as_str()).collect::<Vec<_>>(), vec!["Glaube", "glauben"]);
        // Expansion over an index vocabulary: groups, exclusions, NEAR fall back to the prefix.
        let words = ["glaube", "glauben", "glaeubig", "gnade"];
        let mut vocab = |p: &str| -> Result<Vec<String>> { Ok(words.iter().filter(|w| glob_match(p, w)).map(|w| w.to_string()).collect()) };
        let q = SearchQuery {
            all: vec![vec![wild("gl*b*")], vec![term("Gott")]],
            not: vec![wild("gn?de")],
            near: vec![Near { a: wild("gla*"), b: term("x"), distance: 3 }],
        };
        let e = expand_wild(&q, Fold::Bible, &mut vocab).unwrap().unwrap();
        assert_eq!(e.all[0].iter().map(|a| a.text.as_str()).collect::<Vec<_>>(), vec!["glaube", "glauben", "glaeubig"]);
        assert_eq!(e.not[0].text, "gnade");
        assert_eq!((e.near[0].a.kind, e.near[0].a.text.as_str()), (AltKind::Prefix, "gla"));
        assert!(expand_wild(&SearchQuery { all: vec![vec![wild("xy*z")]], ..Default::default() }, Fold::Bible, &mut vocab).unwrap().is_none());
        assert!(expand_wild(&SearchQuery { all: vec![vec![wild("g*")]], ..Default::default() }, Fold::Bible, &mut vocab).is_err());
        // The Bible search prepares before expanding: a too short wildcard says so, not "no search word".
        let short = prepare(&SearchQuery { all: vec![vec![wild("*t")]], ..Default::default() }, Fold::Bible).err().unwrap();
        assert!(short.to_string().contains("[search:wildShort]"), "{short}");
        let many = |_: &str| -> Result<Vec<String>> { Ok(vec!["a".to_string(); WILD_MAX_TERMS + 1]) };
        assert!(expand_wild(&SearchQuery { all: vec![vec![wild("ab*")]], ..Default::default() }, Fold::Bible, &mut { many }).is_err());
    }

    /// Security review 0.4.0: the typed query keeps its limit of 24 alternatives per group (and
    /// excluded words) before any wildcard is looked up; only expanded wildcards may bring a group
    /// up to 24 + 300 words.
    #[test]
    fn typed_query_limit_is_checked_before_wildcards_expand() {
        let wild = |t: &str| Alt { kind: AltKind::Wild, text: t.into() };
        let terms = |n: usize| (0..n).map(|i| term(&format!("wort{i}"))).collect::<Vec<_>>();
        // As typed: 24 alternatives pass, 25 do not, whether in a group or excluded.
        assert!(prepare(&SearchQuery { all: vec![terms(24)], ..Default::default() }, Fold::Bible).is_ok());
        assert!(prepare(&SearchQuery { all: vec![terms(25)], ..Default::default() }, Fold::Bible).is_err());
        assert!(prepare(&SearchQuery { all: vec![terms(1)], not: terms(25), ..Default::default() }, Fold::Bible).is_err());
        assert!(prepare(&SearchQuery { all: vec![terms(1); 25], ..Default::default() }, Fold::Bible).is_err());
        // Too many typed wildcards are refused before the index is asked at all.
        let mut asked = 0;
        let mut vocab = |_: &str| -> Result<Vec<String>> {
            asked += 1;
            Ok(vec!["wort".into()])
        };
        let typed: Vec<Alt> = (0..25).map(|i| wild(&format!("ab{i}*"))).collect();
        assert!(expand_wild(&SearchQuery { all: vec![typed.clone()], ..Default::default() }, Fold::Bible, &mut vocab).is_err());
        assert!(expand_wild(&SearchQuery { all: vec![vec![wild("ab*")]], not: typed, ..Default::default() }, Fold::Bible, &mut vocab).is_err());
        assert_eq!(asked, 0, "no pattern looked up for a query over the limit");
        // Expanded: a wildcard bringing 300 words into a group of 24 passes, one more does not.
        let full = |n: usize| (0..n).map(|i| term(&format!("w{i}"))).collect::<Vec<_>>();
        assert!(prepare_expanded(&SearchQuery { all: vec![full(24 + WILD_MAX_TERMS)], ..Default::default() }, Fold::Bible).is_ok());
        assert!(prepare_expanded(&SearchQuery { all: vec![full(25 + WILD_MAX_TERMS)], ..Default::default() }, Fold::Bible).is_err());
        assert!(prepare_expanded(&SearchQuery { all: vec![full(1); 25], ..Default::default() }, Fold::Bible).is_err());
        // The typed path never takes the expanded allowance.
        assert!(prepare(&SearchQuery { all: vec![full(24 + WILD_MAX_TERMS)], ..Default::default() }, Fold::Bible).is_err());
        // A typed group of 24 with one wildcard expanding to 300 words searches.
        let mut group = terms(23);
        group.push(wild("ab*"));
        let mut wide = |_: &str| -> Result<Vec<String>> { Ok((0..WILD_MAX_TERMS).map(|i| format!("ab{i}")).collect()) };
        let e = expand_wild(&SearchQuery { all: vec![group], ..Default::default() }, Fold::Bible, &mut wide).unwrap().unwrap();
        assert_eq!(e.all[0].len(), 23 + WILD_MAX_TERMS);
        assert!(prepare_expanded(&e, Fold::Bible).is_ok());
    }

    #[test]
    fn excerpt_is_clipped() {
        let text = format!("{} Rechtfertigung {}", "wort ".repeat(60), "wort ".repeat(60));
        let q = SearchQuery { all: vec![vec![term("Rechtfertigung")]], ..Default::default() };
        let p = prepare(&q, Fold::Bible).unwrap();
        let toks = tokenize(&text, Fold::Bible);
        let marks = eval(&p, &toks).unwrap();
        let segs = segments(&text, &toks, &marks, Some(160));
        let len: usize = segs.iter().map(|s| s.t.chars().count()).sum();
        assert!(len <= 165, "{len}");
        assert!(segs.iter().any(|s| s.h && s.t == "Rechtfertigung"));
    }

    #[test]
    fn snippet_parsing_clips() {
        let s = format!("{}\u{1}Treffer\u{2}{}", "a".repeat(150), "b".repeat(150));
        let segs = parse_snippet(&s, 200);
        let len: usize = segs.iter().map(|x| x.t.chars().count()).sum();
        assert!(len <= 201);
        assert!(segs.iter().any(|x| x.h));
    }
}

#[cfg(all(test, has_material))]
mod real {
    use super::*;
    use std::path::PathBuf;

    fn store() -> Option<ContentStore> {
        let dir = std::env::var("SOZZINI_CONTENT_DIR").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../content"));
        if !dir.join("bible.szdb").exists() {
            eprintln!("kein Inhaltspaket, übersprungen");
            return None;
        }
        Some(ContentStore::open(&dir).expect("Paket öffnen"))
    }

    fn q(words: &[&str]) -> SearchQuery {
        SearchQuery { all: words.iter().map(|w| vec![Alt { kind: AltKind::Term, text: (*w).into() }]).collect(), ..Default::default() }
    }

    fn timed<T>(label: &str, f: impl FnOnce() -> T) -> T {
        let t = Instant::now();
        let r = f();
        eprintln!("{label}: {} ms", t.elapsed().as_millis());
        r
    }

    #[test]
    fn bible_liebe_lut1912() {
        let Some(s) = store() else { return };
        let p = timed("Liebe LUT1912 (kalt, mit Statistik)", || bible_search(&s, "LUT1912", &q(&["Liebe"]), &Scope::default(), 0, 50, true).unwrap());
        assert!(p.total > 200, "{}", p.total);
        assert_eq!(p.hits.len(), 50);
        assert!(p.hits[0].segs.iter().any(|g| g.h), "Hervorhebung fehlt");
        assert_eq!(p.by_book.iter().map(|b| b.count).sum::<i64>(), p.total);
        // Named range: Romans and 1 Corinthians 1–4
        let rg = Scope { ranges: Some(vec![[45_000_000, 45_999_999], [46_001_000, 46_004_999]]), ..Default::default() };
        let pr = bible_search(&s, "LUT1912", &q(&["Liebe"]), &rg, 0, 50, true).unwrap();
        assert!(pr.total > 5 && pr.hits.iter().all(|h| h.book == 45 || (h.book == 46 && h.chapter <= 4)), "{}", pr.total);
        // Bereich AT, NT
        let nt = bible_search(&s, "LUT1912", &q(&["Liebe"]), &Scope { testament: Some("NT".into()), ..Default::default() }, 0, 50, true).unwrap();
        let at = bible_search(&s, "LUT1912", &q(&["Liebe"]), &Scope { testament: Some("OT".into()), ..Default::default() }, 0, 50, true).unwrap();
        assert_eq!(nt.total + at.total, p.total);
        assert!(nt.hits.iter().all(|h| h.book >= 40));
        // Warm timing, best of three (the machine may be busy with other builds).
        for (label, query) in [("Liebe", q(&["Liebe"])), ("Gott Liebe", q(&["Gott", "Liebe"])), ("und", q(&["und"]))] {
            let best = (0..3)
                .map(|_| timed(label, || bible_search(&s, "LUT1912", &query, &Scope::default(), 0, 50, true).unwrap()).ms)
                .min()
                .unwrap();
            assert!((best as f64) < 150.0 * crate::budget::timing_scale(), "{label}: {best} ms");
        }
    }

    #[test]
    fn bible_operators_and_all_editions() {
        let Some(s) = store() else { return };
        let phrase = SearchQuery { all: vec![vec![Alt { kind: AltKind::Phrase, text: "Also hat Gott die Welt geliebt".into() }]], ..Default::default() };
        let p = bible_search(&s, "LUT1912", &phrase, &Scope::default(), 0, 10, true).unwrap();
        assert!(p.total >= 1);
        assert_eq!((p.hits[0].book, p.hits[0].chapter, p.hits[0].verse), (43, 3, 16));
        let or = SearchQuery { all: vec![vec![Alt { kind: AltKind::Term, text: "Gnade".into() }, Alt { kind: AltKind::Term, text: "Barmherzigkeit".into() }]], ..Default::default() };
        let po = bible_search(&s, "LUT1912", &or, &Scope::default(), 0, 10, true).unwrap();
        let g = bible_search(&s, "LUT1912", &q(&["Gnade"]), &Scope::default(), 0, 10, true).unwrap();
        assert!(po.total > g.total);
        let not = SearchQuery { all: vec![vec![Alt { kind: AltKind::Term, text: "Gnade".into() }]], not: vec![Alt { kind: AltKind::Term, text: "Gott".into() }], near: vec![] };
        assert!(bible_search(&s, "LUT1912", &not, &Scope::default(), 0, 10, true).unwrap().total < g.total);
        let near = SearchQuery { near: vec![Near { a: Alt { kind: AltKind::Term, text: "Gott".into() }, b: Alt { kind: AltKind::Term, text: "Liebe".into() }, distance: 3 }], ..Default::default() };
        let pn = bible_search(&s, "LUT1912", &near, &Scope::default(), 0, 10, true).unwrap();
        assert!(pn.total > 5);
        assert!(pn.hits[0].segs.iter().filter(|g| g.h).count() >= 2);
        let pre = SearchQuery { all: vec![vec![Alt { kind: AltKind::Prefix, text: "Gerechtig".into() }]], ..Default::default() };
        assert!(bible_search(&s, "LUT1912", &pre, &Scope::default(), 0, 10, true).unwrap().total > 50);
        for (v, w) in [("KJV", "love"), ("BSB", "love"), ("ELB1905", "Liebe"), ("PLBG", "miłość")] {
            let p = bible_search(&s, v, &q(&[w]), &Scope::default(), 0, 10, true).unwrap();
            assert!(p.total > 30, "{v}: {}", p.total);
            assert!(p.hits[0].segs.iter().any(|g| g.h), "{v} ohne Hervorhebung");
        }
        // Wildcards anywhere in a word (expanded over the FTS vocabulary).
        let w = |t: &str| SearchQuery { all: vec![vec![Alt { kind: AltKind::Wild, text: t.into() }]], ..Default::default() };
        let love = bible_search(&s, "KJV", &q(&["love"]), &Scope::default(), 0, 10, true).unwrap();
        let lo_e = timed("KJV lo?e", || bible_search(&s, "KJV", &w("lo?e"), &Scope::default(), 0, 10, true).unwrap());
        assert!(lo_e.total > love.total, "{} {}", lo_e.total, love.total);
        let heit = timed("LUT1912 *heit", || bible_search(&s, "LUT1912", &w("*heit"), &Scope::default(), 0, 10, true).unwrap());
        assert!(heit.total > 100 && heit.hits[0].segs.iter().any(|g| g.h && g.t.ends_with("heit")), "{}", heit.total);
        let none = bible_search(&s, "LUT1912", &w("qx*zq"), &Scope::default(), 0, 10, true).unwrap();
        assert_eq!(none.total, 0);
        let works = work_search(&s, &w("Rechtfertig*ng"), &WorkFilter { lang: Some("de".into()), ..Default::default() }, 0, 10).unwrap();
        assert!(works.total > 10, "{}", works.total);
        // Ohne Treffer, unsinnige Zeichen: kein Fehler
        let weird = bible_search(&s, "LUT1912", &q(&["a\"b*(c)NEAR"]), &Scope::default(), 0, 10, true).unwrap();
        let _ = weird.total;
    }

    #[test]
    fn rnt_search_returns_whole_verses_and_is_not_charged() {
        let Some(s) = store() else { return };
        let before = crate::guard::read_units_recorded(ReadKind::Excerpt);
        let p = timed("RNT Liebe", || bible_search(&s, "RNT1630", &q(&["Liebe"]), &Scope::default(), 0, 50, true).unwrap());
        assert!(!p.protected && p.total > 50, "{}", p.total);
        assert!(p.hits.iter().any(|h| h.segs.iter().map(|g| g.t.chars().count()).sum::<usize>() > 160), "whole verses, not excerpts");
        assert_eq!(crate::guard::read_units_recorded(ReadKind::Excerpt), before);
    }

    #[test]
    fn works_rechtfertigung_de() {
        let Some(s) = store() else { return };
        let f = WorkFilter { lang: Some("de".into()), ..Default::default() };
        let p = timed("Werke Rechtfertigung DE", || work_search(&s, &q(&["Rechtfertigung"]), &f, 0, 50).unwrap());
        assert!(p.total > 50, "{}", p.total);
        assert_eq!(p.hits.len(), 50);
        assert!(p.works.iter().all(|w| w.lang == "de"));
        assert!(p.works.iter().map(|w| w.count).sum::<i64>() == p.total);
        for h in &p.hits {
            let n: usize = h.segs.iter().map(|g| g.t.chars().count()).sum();
            assert!(n <= EXCERPT_WORK + 2);
        }
        let p2 = work_search(&s, &q(&["Rechtfertigung"]), &f, 50, 50).unwrap();
        assert!(p2.hits.first().map(|h| h.block_id) != p.hits.first().map(|h| h.block_id));
        let one = work_search(&s, &q(&["Rechtfertigung"]), &WorkFilter { work_id: Some(p.works[0].work_id), ..Default::default() }, 0, 50).unwrap();
        assert_eq!(one.total, p.works[0].count);
        let common = timed("Werke und (alle)", || work_search(&s, &q(&["und"]), &WorkFilter::default(), 0, 50).unwrap());
        assert!(common.total > 1000);
        assert!(!work_facets(&s).unwrap().is_empty());
    }

    /// The covers and blurbs of the other volumes are no text of a work: neither a hit nor counted.
    #[test]
    fn series_lists_are_not_searched() {
        let Some(s) = store() else { return };
        let lists: Vec<i64> = s
            .with(Db::Library, |c| {
                let mut stmt = c.prepare(&format!("SELECT id FROM section WHERE slug IN ({SERIES_LISTS})"))?;
                let v = stmt.query_map([], |r| r.get(0))?.collect::<std::result::Result<Vec<_>, _>>()?;
                Ok(v)
            })
            .unwrap();
        assert!(lists.len() > 50, "{}", lists.len());
        let p = work_search(&s, &q(&["ecclesia"]), &WorkFilter::default(), 0, 50).unwrap();
        assert!(!p.hits.is_empty() && p.hits.iter().all(|h| !lists.contains(&h.section_id)));
        let listed: i64 = s
            .with(Db::Studio, |c| {
                let ids = lists.iter().map(i64::to_string).collect::<Vec<_>>().join(",");
                Ok(c.query_row(&format!("SELECT count(*) FROM work_fts WHERE work_fts MATCH 'ecclesia' AND section_id IN ({ids})"), [], |r| r.get(0))?)
            })
            .unwrap();
        assert!(listed > 0, "the lists hold the word, otherwise this test shows nothing");
        let all: i64 = s.with(Db::Studio, |c| Ok(c.query_row("SELECT count(*) FROM work_fts WHERE work_fts MATCH 'ecclesia'", [], |r| r.get(0))?)).unwrap();
        assert_eq!(p.total, all - listed);
    }

    #[test]
    fn strong_and_lexicon() {
        let Some(s) = store() else { return };
        for v in ["KJV", "LUT1912", "BSB"] {
            let p = timed(&format!("G26 {v}"), || strong_search(&s, v, "NT", 26, &Scope::default(), 0, 50, true).unwrap());
            assert!(p.total > 80, "{v}: {}", p.total);
            assert!(p.by_book.iter().all(|b| b.book >= 40));
        }
        let h = strong_search(&s, "KJV", "OT", 430, &Scope::default(), 0, 50, true).unwrap();
        assert!(h.total > 1000, "{}", h.total);
        let e = strong_entries(&s, "Liebe", 10, Lang::De).unwrap();
        assert!(e.iter().any(|x| x.testament == "NT" && x.number == 26), "{:?}", e.iter().map(|x| x.number).collect::<Vec<_>>());
    }
}
