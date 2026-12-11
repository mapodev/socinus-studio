//! The grammar search (Accordance "construct" light): up to [`MAX_SLOTS`] word slots, each a Strong
//! number / lemma and/or morphology values, chained by links ("anywhere in the verse", "within n
//! words", "followed by within n words", optionally agreeing in case, number and gender). A verse
//! matches when one word per slot can be chosen (all different) so that every link holds; words
//! are counted in the chosen text basis (NA or TR for the NT).
//!
//! Evaluation is a linear scan over the in-memory index ([`super::index`]) with a per-slot lookup
//! table over the distinct morphology codes, so one word costs a few comparisons.

use std::collections::BTreeMap;

use serde::Deserialize;

use super::index::{dim_index, fold_lemma, Feats, GWord, Index, DIMS, IN_NA, IN_TR, NO_MORPH};

pub const MAX_SLOTS: usize = 6;
pub const MAX_DISTANCE: u32 = 50;
pub const MAX_RANGES: usize = 300;
/// Search steps per verse before the chain search of that verse gives up (pathological queries).
const MAX_STEPS: u32 = 50_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Basis {
    #[default]
    Na,
    Tr,
    All,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Slot {
    /// Strong numbers (any of them).
    pub strongs: Vec<u32>,
    /// Lemma in Greek/Hebrew letters (accents and points optional), resolved over the lexicon.
    pub lemma: Option<String>,
    /// Dimension → accepted values (any of them), keys from [`DIMS`].
    pub morph: BTreeMap<String, Vec<String>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum LinkKind {
    /// Anywhere in the same verse.
    Any,
    /// At most `distance` words between, either order.
    Within,
    /// After the previous slot, at most `distance` words between (0 = directly after).
    #[default]
    Followed,
}

#[derive(Debug, Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Link {
    pub kind: LinkKind,
    pub distance: u32,
    /// Same case, number and gender as the previous slot's word.
    pub agree: bool,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GrammarQuery {
    /// `NT` or `OT`.
    pub testament: String,
    pub basis: Basis,
    pub slots: Vec<Slot>,
    /// `links[i]` joins `slots[i]` and `slots[i + 1]`; missing links mean "directly followed by".
    pub links: Vec<Link>,
    /// Canon ID spans (inclusive); empty = the whole testament.
    pub ranges: Vec<[i64; 2]>,
}

/// A query checked against one index.
pub struct Compiled {
    slots: Vec<CSlot>,
    links: Vec<Link>,
    basis_flag: u8,
    ranges: Vec<(u32, u32)>,
}

struct CSlot {
    strongs: Vec<u32>,
    /// Per morphology id: accepted? `None` = no morphology constraint.
    morph: Option<Vec<bool>>,
}

impl CSlot {
    #[inline]
    fn accepts(&self, w: &GWord) -> bool {
        if !self.strongs.is_empty() && !self.strongs.contains(&w.strong) {
            return false;
        }
        match &self.morph {
            None => true,
            Some(_) if w.morph == NO_MORPH => false,
            Some(t) => t[usize::from(w.morph)],
        }
    }
}

/// Errors are keys the UI translates (`grammar.err.<key>`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QueryError(pub &'static str);

pub fn compile(ix: &Index, q: &GrammarQuery) -> Result<Compiled, QueryError> {
    if q.slots.is_empty() {
        return Err(QueryError("noSlots"));
    }
    if q.slots.len() > MAX_SLOTS {
        return Err(QueryError("tooManySlots"));
    }
    if q.ranges.len() > MAX_RANGES {
        return Err(QueryError("tooManyRanges"));
    }
    let mut slots = Vec::with_capacity(q.slots.len());
    for s in &q.slots {
        let mut strongs = s.strongs.clone();
        if strongs.len() > 64 {
            return Err(QueryError("tooManyLemmas"));
        }
        // A typed Strong number that never occurs in this testament (G99999, an OT number in the NT)
        // gets its own message instead of a bare "0 verses".
        if !strongs.is_empty() && !strongs.iter().any(|n| ix.strongs.contains(n)) {
            return Err(QueryError("unknownStrong"));
        }
        if let Some(l) = s.lemma.as_deref().map(str::trim).filter(|l| !l.is_empty()) {
            if l.chars().count() > 60 {
                return Err(QueryError("unknownLemma"));
            }
            match ix.lemmas.get(&fold_lemma(l)) {
                Some(ns) => strongs.extend_from_slice(ns),
                None => return Err(QueryError("unknownLemma")),
            }
        }
        strongs.sort_unstable();
        strongs.dedup();
        let mut wanted: Vec<(usize, Vec<&str>)> = Vec::new();
        for (dim, vals) in &s.morph {
            let d = dim_index(dim).ok_or(QueryError("unknownDimension"))?;
            if vals.len() > 32 || vals.iter().any(|v| v.len() > 40) {
                return Err(QueryError("unknownDimension"));
            }
            let vals: Vec<&str> = vals.iter().map(String::as_str).filter(|v| !v.is_empty()).collect();
            if !vals.is_empty() {
                wanted.push((d, vals));
            }
        }
        if strongs.is_empty() && wanted.is_empty() {
            return Err(QueryError("emptySlot"));
        }
        let morph = (!wanted.is_empty()).then(|| ix.morphs.iter().map(|f| wanted.iter().all(|(d, vals)| f[*d].is_some_and(|v| vals.contains(&v)))).collect());
        slots.push(CSlot { strongs, morph });
    }
    let links: Vec<Link> = (0..slots.len().saturating_sub(1))
        .map(|i| {
            let mut l = q.links.get(i).copied().unwrap_or_default();
            l.distance = l.distance.min(MAX_DISTANCE);
            l
        })
        .collect();
    let mut ranges: Vec<(u32, u32)> = Vec::with_capacity(q.ranges.len());
    for [a, b] in &q.ranges {
        let (a, b) = (u32::try_from(*a).map_err(|_| QueryError("badRange"))?, u32::try_from(*b).map_err(|_| QueryError("badRange"))?);
        if a > b {
            return Err(QueryError("badRange"));
        }
        ranges.push((a, b));
    }
    ranges.sort_unstable();
    let basis_flag = match (ix.testament, q.basis) {
        ("NT", Basis::Na) => IN_NA,
        ("NT", Basis::Tr) => IN_TR,
        _ => IN_NA | IN_TR,
    };
    Ok(Compiled { slots, links, basis_flag, ranges })
}

impl Compiled {
    /// Word flag of the searched text basis (`index::IN_NA` / `IN_TR`).
    pub fn basis_flag(&self) -> u8 {
        self.basis_flag
    }
}

/// One matching verse: its index in `Index::verses`, the matched words (indices into the verse's
/// words), and how many distinct first-slot words start a full match.
#[derive(Debug, Clone, PartialEq)]
pub struct VerseMatch {
    pub verse: usize,
    pub marks: Vec<u32>,
    pub starts: u32,
}

/// Agreement: every one of case, number and gender that either word has, both have, with the
/// same value (at least one compared). A verb (no case) never agrees with a noun.
fn agrees(a: Option<&Feats>, b: Option<&Feats>) -> bool {
    let (Some(a), Some(b)) = (a, b) else { return false };
    let mut compared = false;
    for d in [6usize, 7, 8] {
        match (a[d], b[d]) {
            (Some(x), Some(y)) if x == y => compared = true,
            (None, None) => {}
            _ => return false,
        }
    }
    compared
}

fn link_ok(l: &Link, prev: usize, cur: usize) -> bool {
    let gap = |a: usize, b: usize| (b - a - 1) as u32;
    match l.kind {
        LinkKind::Any => true,
        LinkKind::Within => {
            let (lo, hi) = if prev < cur { (prev, cur) } else { (cur, prev) };
            gap(lo, hi) <= l.distance
        }
        LinkKind::Followed => cur > prev && gap(prev, cur) <= l.distance,
    }
}

struct Search<'a> {
    ix: &'a Index,
    q: &'a Compiled,
    seq: &'a [usize],
    cands: &'a [Vec<usize>],
    chosen: Vec<usize>,
    steps: u32,
    hit: Vec<bool>,
}

impl Search<'_> {
    /// Extends the chain at slot `k`; marks every word of every complete chain. Returns whether one completed.
    fn extend(&mut self, k: usize) -> bool {
        if k == self.q.slots.len() {
            for &p in &self.chosen {
                self.hit[p] = true;
            }
            return true;
        }
        let prev = self.chosen[k - 1];
        let link = self.q.links[k - 1];
        let mut any = false;
        for i in 0..self.cands[k].len() {
            self.steps += 1;
            if self.steps > MAX_STEPS {
                return any;
            }
            let p = self.cands[k][i];
            if self.chosen.contains(&p) || !link_ok(&link, prev, p) {
                continue;
            }
            if link.agree && !agrees(self.ix.feats(&self.ix.words[self.seq[prev]]), self.ix.feats(&self.ix.words[self.seq[p]])) {
                continue;
            }
            self.chosen.push(p);
            any |= self.extend(k + 1);
            self.chosen.pop();
        }
        any
    }
}

fn in_ranges(ranges: &[(u32, u32)], canon: u32) -> bool {
    if ranges.is_empty() {
        return true;
    }
    // Spans are sorted by start; the candidates are those starting at or before `canon`.
    let n = ranges.partition_point(|r| r.0 <= canon);
    ranges[..n].iter().rev().any(|r| r.1 >= canon)
}

/// Runs the query over every verse of the index inside the ranges (and `book`, if given).
pub fn run(ix: &Index, q: &Compiled, book: Option<u32>) -> Vec<VerseMatch> {
    let mut out = Vec::new();
    let mut seq: Vec<usize> = Vec::with_capacity(128);
    let mut cands: Vec<Vec<usize>> = vec![Vec::new(); q.slots.len()];
    for (vi, &(canon, start, end)) in ix.verses.iter().enumerate() {
        if let Some(b) = book {
            if canon / 1_000_000 != b {
                continue;
            }
        }
        if !in_ranges(&q.ranges, canon) {
            continue;
        }
        let words = &ix.words[start as usize..end as usize];
        // Cheap reject: every slot needs a candidate somewhere in the verse.
        if !q.slots.iter().all(|s| words.iter().any(|w| w.flags & q.basis_flag != 0 && s.accepts(w))) {
            continue;
        }
        seq.clear();
        seq.extend((0..words.len()).filter(|&i| words[i].flags & q.basis_flag != 0).map(|i| start as usize + i));
        for (k, s) in q.slots.iter().enumerate() {
            cands[k].clear();
            cands[k].extend((0..seq.len()).filter(|&p| s.accepts(&ix.words[seq[p]])));
        }
        let mut search = Search { ix, q, seq: &seq, cands: &cands, chosen: Vec::with_capacity(q.slots.len()), steps: 0, hit: vec![false; seq.len()] };
        let mut starts = 0;
        for i in 0..cands[0].len() {
            search.chosen.clear();
            search.chosen.push(cands[0][i]);
            if search.extend(1) {
                starts += 1;
            }
        }
        if starts > 0 {
            let marks = search.hit.iter().enumerate().filter(|(_, h)| **h).map(|(p, _)| (seq[p] - start as usize) as u32).collect();
            out.push(VerseMatch { verse: vi, marks, starts });
        }
    }
    out
}

/// Values of each dimension per part of speech (for the builder's lists), with word counts.
pub fn facets(ix: &Index) -> BTreeMap<String, BTreeMap<String, Vec<(String, u32)>>> {
    let mut count: Vec<u32> = vec![0; ix.morphs.len()];
    for w in &ix.words {
        if w.morph != NO_MORPH {
            count[usize::from(w.morph)] += 1;
        }
    }
    let mut acc: BTreeMap<&str, BTreeMap<&str, BTreeMap<&str, u32>>> = BTreeMap::new();
    for (id, f) in ix.morphs.iter().enumerate() {
        let pos = f[0].unwrap_or("unknown");
        for (d, dim) in DIMS.iter().enumerate() {
            if let Some(v) = f[d] {
                for key in [pos, "*"] {
                    *acc.entry(key).or_default().entry(dim).or_default().entry(v).or_default() += count[id];
                }
            }
        }
    }
    acc.into_iter()
        .map(|(pos, dims)| {
            let dims = dims
                .into_iter()
                .map(|(d, vals)| {
                    let mut v: Vec<(String, u32)> = vals.into_iter().filter(|(_, n)| *n > 0).map(|(k, n)| (k.to_string(), n)).collect();
                    if d == "person" {
                        v.sort();
                    } else {
                        v.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
                    }
                    (d.to_string(), v)
                })
                .filter(|(_, v)| !v.is_empty())
                .collect();
            (pos.to_string(), dims)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::super::index::testing::index;
    use super::*;

    fn slot(strongs: &[u32], morph: &[(&str, &str)]) -> Slot {
        let mut m: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for (k, v) in morph {
            m.entry(k.to_string()).or_default().push(v.to_string());
        }
        Slot { strongs: strongs.to_vec(), lemma: None, morph: m }
    }

    fn q(slots: Vec<Slot>, links: Vec<Link>) -> GrammarQuery {
        GrammarQuery { testament: "NT".into(), basis: Basis::Na, slots, links, ranges: vec![] }
    }

    fn nt() -> Index {
        index(
            "NT",
            &[
                // Lk 1:30 (shortened): "with God" dative
                (42001030, "εὗρες/2147/V-2AAI-2S χάριν/5485/N-ASF παρὰ/3844/PREP τῷ/3588/T-DSM θεῷ/2316/N-DSM"),
                // Jn 1:1 (shortened)
                (43001001, "Ἐν/1722/PREP ἀρχῇ/746/N-DSF ἦν/1510/V-IAI-3S ὁ/3588/T-NSM λόγος/3056/N-NSM καὶ/2532/CONJ θεὸς/2316/N-NSM ἦν/1510/V-IAI-3S ὁ/3588/T-NSM λόγος/3056/N-NSM"),
                // Rom 1:8: "my God"
                (45001008, "εὐχαριστῶ/2168/V-PAI-1S τῷ/3588/T-DSM θεῷ/2316/N-DSM μου/1473/P-1GS"),
                // 1 Tim 3:16: NA ὅς, TR θεός
                (54003016, "ὃς/3739/R-NSM/N(K)O θεὸς/2316/N-NSM/K(N)O ἐφανερώθη/5319/V-API-3S"),
            ],
            &[(2316, "θεός"), (3056, "λόγος")],
        )
    }

    fn run_q(ix: &Index, gq: &GrammarQuery) -> Vec<VerseMatch> {
        run(ix, &compile(ix, gq).unwrap(), None)
    }

    #[test]
    fn strong_and_case() {
        let ix = nt();
        let r = run_q(&ix, &q(vec![slot(&[2316], &[("case", "dative")])], vec![]));
        assert_eq!(r.iter().map(|m| ix.verses[m.verse].0).collect::<Vec<_>>(), vec![42001030, 45001008]);
        assert_eq!(r[0].marks, vec![4]);
        // lemma instead of a number, unaccented
        let mut s = slot(&[], &[("case", "nominative")]);
        s.lemma = Some("θεος".into());
        let r = run_q(&ix, &q(vec![s], vec![]));
        assert_eq!(r.len(), 1, "NA basis: 1 Tim 3:16 has no θεός");
    }

    #[test]
    fn text_basis() {
        let ix = nt();
        let mut gq = q(vec![slot(&[2316], &[])], vec![]);
        assert_eq!(run_q(&ix, &gq).len(), 3);
        gq.basis = Basis::Tr;
        assert_eq!(run_q(&ix, &gq).len(), 4);
    }

    #[test]
    fn followed_within_any_and_agreement() {
        let ix = nt();
        // article directly followed by θεός, agreeing
        let art = slot(&[], &[("pos", "article")]);
        let theos = slot(&[2316], &[]);
        let link = |kind, distance, agree| Link { kind, distance, agree };
        let r = run_q(&ix, &q(vec![art.clone(), theos.clone()], vec![link(LinkKind::Followed, 0, true)]));
        assert_eq!(r.len(), 2);
        assert_eq!(r[0].marks, vec![3, 4]);
        // Jn 1:1: ὁ … θεὸς — article then θεός within 2 words (ὁ λόγος καὶ θεὸς: 2 between)
        let r = run_q(&ix, &q(vec![art.clone(), theos.clone()], vec![link(LinkKind::Followed, 2, false)]));
        assert_eq!(r.len(), 3);
        let jn = r.iter().find(|m| ix.verses[m.verse].0 == 43001001).unwrap();
        assert_eq!(jn.marks, vec![3, 6]);
        // either order: θεός … article after it (θεὸς ἦν ὁ)
        let r = run_q(&ix, &q(vec![theos.clone(), art.clone()], vec![link(LinkKind::Within, 1, false)]));
        assert_eq!(r.len(), 3);
        // agreement fails for θεῷ (dative) + verb
        let verb = slot(&[], &[("pos", "verb")]);
        assert!(run_q(&ix, &q(vec![verb.clone(), theos.clone()], vec![link(LinkKind::Any, 0, true)])).is_empty());
        assert_eq!(run_q(&ix, &q(vec![verb, theos], vec![link(LinkKind::Any, 0, false)])).len(), 3);
    }

    #[test]
    fn distinct_words_and_starts() {
        let ix = nt();
        // two articles in Jn 1:1: two different words needed
        let art = slot(&[], &[("pos", "article"), ("case", "nominative")]);
        let r = run_q(&ix, &q(vec![art.clone(), art.clone()], vec![Link { kind: LinkKind::Any, distance: 0, agree: false }]));
        assert_eq!(r.len(), 1);
        assert_eq!(r[0].marks, vec![3, 8]);
        assert_eq!(r[0].starts, 2);
        let r = run_q(&ix, &q(vec![slot(&[3056], &[])], vec![]));
        assert_eq!(r[0].starts, 2);
    }

    #[test]
    fn ranges_and_book() {
        let ix = nt();
        let mut gq = q(vec![slot(&[2316], &[])], vec![]);
        gq.ranges = vec![[45_000_000, 45_999_999], [40_000_000, 43_999_999]];
        let c = compile(&ix, &gq).unwrap();
        assert_eq!(run(&ix, &c, None).len(), 3);
        assert_eq!(run(&ix, &c, Some(45)).len(), 1);
        gq.ranges = vec![[42_001_031, 42_001_040]];
        assert!(run_q(&ix, &gq).is_empty());
        assert!(in_ranges(&[(1, 5), (2, 3), (10, 20)], 4));
        assert!(!in_ranges(&[(1, 5), (2, 3), (10, 20)], 7));
    }

    #[test]
    fn errors() {
        let ix = nt();
        assert_eq!(compile(&ix, &q(vec![], vec![])).err(), Some(QueryError("noSlots")));
        assert_eq!(compile(&ix, &q(vec![Slot::default()], vec![])).err(), Some(QueryError("emptySlot")));
        assert_eq!(compile(&ix, &q(vec![slot(&[], &[("colour", "red")])], vec![])).err(), Some(QueryError("unknownDimension")));
        let mut s = Slot::default();
        s.lemma = Some("ξξξ".into());
        assert_eq!(compile(&ix, &q(vec![s], vec![])).err(), Some(QueryError("unknownLemma")));
        assert_eq!(compile(&ix, &q(vec![slot(&[99999], &[])], vec![])).err(), Some(QueryError("unknownStrong")));
        assert_eq!(compile(&ix, &q(vec![slot(&[2316], &[]), slot(&[99998, 99999], &[("case", "dative")])], vec![])).err(), Some(QueryError("unknownStrong")));
        assert!(compile(&ix, &q(vec![slot(&[99999, 2316], &[])], vec![])).is_ok(), "one known number is enough");
        assert_eq!(compile(&ix, &q(vec![slot(&[1], &[]); 7], vec![])).err(), Some(QueryError("tooManySlots")));
        let mut gq = q(vec![slot(&[2316], &[])], vec![]);
        gq.ranges = vec![[5, 1]];
        assert_eq!(compile(&ix, &gq).err(), Some(QueryError("badRange")));
    }

    #[test]
    fn facets_by_part_of_speech() {
        let ix = nt();
        let f = facets(&ix);
        let verb = &f["verb"];
        assert!(verb["tense"].iter().any(|(v, _)| v == "imperfect"));
        assert!(!verb.contains_key("case"));
        assert_eq!(f["*"]["case"][0].0, "nominative");
        assert_eq!(f["*"]["person"].iter().map(|(v, _)| v.as_str()).collect::<Vec<_>>(), vec!["1", "2", "3"]);
    }
}
