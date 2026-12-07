//! Construction finder (FEATURES N03): preset, explainable grammar queries over the Greek NT.
//!
//! Each preset is a small rule over the word sequence of one verse in one text basis (NA or TR) and
//! uses only what the morphology codes carry: part of speech, case, number, gender, person, tense,
//! mood and the TAGNT `-T` (title) / `-P`/`-L` (proper name) suffixes. The rules are written out in
//! plain language in the UI (`src/panels/textcrit/presets.ts`); keep both in step.
//!
//! Data gaps (see `docs/FEATURES.md` N03): no semantic class "personal noun" (a curated Strong
//! list plus `-T` titles stands in), no syntax tree (clauses end at `.` `·` `;`), no referent
//! tagging (θεός referents are heuristics plus a curated list), and at `N(K)` places the TR word
//! is not in the data (TR searches leave a gap there).

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::corpus::{Corpus, Word};
use super::witness::Class;

/// Hits per run at most (θεός alone has ≈ 1,300).
pub const MAX_HITS: usize = 2500;
/// Words of context on each side of a hit.
const CONTEXT: usize = 5;

// Strong numbers used by the rules.
const KAI: i64 = 2532;
const THEOS: i64 = 2316;
const PATER: i64 = 3962;
const EIMI: i64 = 1510;
const GINOMAI: i64 = 1096;
const EGO: i64 = 1473;
const PROSKYNEO: i64 = 4352;
const ENOPION: i64 = 1799;
/// Postpositive particles that may stand between an article and its noun or a predicate and its verb.
const POSTPOSITIVES: [i64; 5] = [1161, 1063, 3767, 3303, 5037];

/// Personal common nouns accepted by the strict Granville Sharp preset (besides `-T` titles).
const PERSONAL: &[i64] = &[
    79, 80, 435, 444, 652, 747, 749, 750, 758, 935, 1122, 1135, 1203, 1249, 1320, 1401, 1985, 2232, 2316, 2364, 2409,
    2818, 2923, 2962, 3027, 3101, 3144, 3316, 3384, 3547, 3565, 3566, 3610, 3617, 3623, 3807, 3813, 3816, 3962, 4166,
    4245, 4396, 4755, 4904, 4990, 5207, 5257, 5330, 5384, 5547,
];

/// Verses where θεός is, in some readings, applied to Christ (curated; case of the word).
const THEOS_CHRIST: [(i64, char); 13] = [
    (43001001, 'N'),
    (43001018, 'N'),
    (43010033, 'A'),
    (43020028, 'N'),
    (44020028, 'G'),
    (45009005, 'N'),
    (49005005, 'G'),
    (53001012, 'G'),
    (54003016, 'N'),
    (56002013, 'G'),
    (58001008, 'N'),
    (61001001, 'G'),
    (62005020, 'N'),
];

/// Verses where θεός (singular) names a being other than the God of Israel (curated).
const THEOS_OTHER: [i64; 6] = [44007043, 44012022, 44028006, 47004004, 50003019, 53002004];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Basis {
    Na,
    Tr,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Preset {
    Sharp,
    Colwell,
    Theos,
    HoOn,
    EgoEimi,
    Proskyneo,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Options {
    /// Granville Sharp: accept any singular common noun, not only personal ones.
    pub broad: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HitWord {
    pub id: i64,
    pub surface: String,
    pub strong: Option<i64>,
    pub morph: Option<String>,
    /// Role in the rule (`article`, `noun1`, `kai`, `noun2`, `predicate`, `verb`, `subject`,
    /// `theos`, `object`, `pronoun`), none for context words.
    pub role: Option<&'static str>,
    pub witness: Class,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub canon_id: i64,
    pub words: Vec<HitWord>,
    /// Group key of the preset (e.g. `articular-G`, `absolute`, `dative`).
    pub group: String,
    /// Second key: θεός referent (`father`, `christ-disputed`, `other`, `plural`, `unmarked`), the
    /// Strong number of an object / noun pair as `G4990`.
    pub label: Option<String>,
    /// Uses an NA word standing in for a slightly different TR form (`N(k)`).
    pub approx: bool,
    /// The matched words are not in both texts (classes other than `both`).
    pub witness: Vec<Class>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunResult {
    pub total: usize,
    pub truncated: bool,
    pub hits: Vec<Hit>,
    /// Hits per group key.
    pub groups: BTreeMap<String, usize>,
    /// Hits per label.
    pub labels: BTreeMap<String, usize>,
}

/// A match inside one verse: (index into the basis sequence, role).
struct Match {
    roles: Vec<(usize, &'static str)>,
    group: String,
    label: Option<String>,
}

fn in_basis(w: &Word, basis: Basis) -> bool {
    match basis {
        Basis::Na => w.w.in_na(),
        Basis::Tr => w.w.in_tr() || w.w.tr_stand_in(),
    }
}

fn is_article(w: &Word) -> bool {
    w.m.is("article")
}

fn is_noun(w: &Word) -> bool {
    w.m.is("noun")
}

fn is_postpositive(w: &Word) -> bool {
    w.strong.is_some_and(|s| POSTPOSITIVES.contains(&s))
}

fn personal(w: &Word) -> bool {
    w.m.title || w.strong.is_some_and(|s| PERSONAL.contains(&s))
}

fn finite(w: &Word) -> bool {
    matches!(w.m.mood, Some("indicative" | "subjunctive" | "optative" | "imperative"))
}

fn strong_key(w: &Word) -> Option<String> {
    w.strong.map(|s| format!("G{s}"))
}

/// Index of the article that governs the noun at `i` (directly, over a postpositive particle or
/// over attributive adjectives agreeing with it), if any.
fn governing_article(seq: &[&Word], i: usize) -> Option<usize> {
    let noun = seq[i];
    let mut j = i;
    while j > 0 {
        j -= 1;
        let w = seq[j];
        if w.ends_clause() {
            return None;
        }
        if is_article(w) {
            return w.m.agrees(&noun.m).then_some(j);
        }
        let attributive = (w.m.is("adjective") || w.m.is("possessive-pronoun")) && w.m.agrees(&noun.m);
        if !(attributive || is_postpositive(w)) || i - j > 3 {
            return None;
        }
    }
    None
}

// ------------------------------------------------------------------ presets

/// Granville Sharp: article – noun₁ – καί – noun₂ without article; both singular, same case, not
/// proper names; personal (strict) or any common noun (broad).
fn sharp(seq: &[&Word], broad: bool) -> Vec<Match> {
    let ok_noun = |w: &Word| is_noun(w) && !w.m.proper && w.m.number == Some('S') && (broad || personal(w));
    let mut out = Vec::new();
    for i in 0..seq.len() {
        let art = seq[i];
        if !is_article(art) || art.m.number != Some('S') {
            continue;
        }
        // Article, attributive adjectives, noun₁.
        let mut j = i + 1;
        while j < seq.len() && ((seq[j].m.is("adjective") && seq[j].m.agrees(&art.m)) || is_postpositive(seq[j])) {
            j += 1;
        }
        let Some(n1) = seq.get(j) else { continue };
        if !ok_noun(n1) || !art.m.agrees(&n1.m) || n1.ends_clause() {
            continue;
        }
        let mut roles = vec![(i, "article"), (j, "noun1")];
        let mut k = j + 1;
        // Genitive personal pronoun (ἡμῶν), an appositive noun (δεσπότην θεόν), again a pronoun.
        for _ in 0..3 {
            let Some(w) = seq.get(k) else { break };
            if w.ends_clause() {
                break;
            }
            if w.m.is("personal-pronoun") && w.m.case == Some('G') {
                k += 1;
            } else if ok_noun(w) && w.m.agrees(&n1.m) {
                roles.push((k, "noun1"));
                k += 1;
            } else {
                break;
            }
        }
        if seq.get(k - 1).is_some_and(|w| w.ends_clause()) {
            continue;
        }
        let Some(kai) = seq.get(k) else { continue };
        if !kai.has_strong(KAI) {
            continue;
        }
        let mut m = k + 1;
        if seq.get(m).is_some_and(|w| w.m.is("adjective") && w.m.case == n1.m.case && w.m.number == n1.m.number) {
            m += 1;
        }
        let Some(n2) = seq.get(m) else { continue };
        if seq.get(k + 1).is_some_and(|w| is_article(w)) || !ok_noun(n2) || n2.m.case != n1.m.case || n2.m.number != n1.m.number {
            continue;
        }
        roles.push((k, "kai"));
        roles.push((m, "noun2"));
        let last_n1 = roles.iter().filter(|r| r.1 == "noun1").map(|r| r.0).max().unwrap_or(j);
        let label = match (seq[last_n1].strong, n2.strong) {
            (Some(a), Some(b)) => Some(format!("G{a}+G{b}")),
            _ => None,
        };
        let group = if personal(n1) && personal(n2) { "personal" } else { "other" };
        out.push(Match { roles, group: group.into(), label });
    }
    out
}

/// A nominative subject candidate at `k`: article + agreeing nominative substantive, or a
/// nominative personal/demonstrative pronoun. Returns its indices.
fn subject_at(seq: &[&Word], k: usize, not: usize) -> Option<Vec<usize>> {
    let w = seq.get(k)?;
    if k == not || w.m.case != Some('N') {
        return None;
    }
    if is_article(w) {
        let mut h = k + 1;
        while seq.get(h).is_some_and(|x| is_postpositive(x)) {
            h += 1;
        }
        let head = seq.get(h)?;
        let substantive = matches!(head.m.pos, "noun" | "adjective" | "verb") && head.m.agrees(&w.m);
        return (substantive && h != not).then(|| vec![k, h]);
    }
    if (w.m.is("personal-pronoun") || w.m.is("demonstrative-pronoun")) && governing_article(seq, k).is_none() {
        return Some(vec![k]);
    }
    None
}

/// Colwell: anarthrous nominative noun directly before a finite form of εἰμί/γίνομαι (a
/// postpositive may stand between) with an explicit nominative subject in the same clause.
fn colwell(seq: &[&Word]) -> Vec<Match> {
    let mut out = Vec::new();
    for i in 0..seq.len() {
        let p = seq[i];
        if !is_noun(p) || p.m.case != Some('N') || p.m.proper || p.ends_clause() || governing_article(seq, i).is_some() {
            continue;
        }
        let mut v = i + 1;
        if seq.get(v).is_some_and(|w| is_postpositive(w)) {
            v += 1;
        }
        let Some(verb) = seq.get(v) else { continue };
        if !(verb.has_strong(EIMI) || verb.has_strong(GINOMAI)) || !finite(verb) {
            continue;
        }
        // Clause bounds around predicate and verb.
        let mut start = i;
        while start > 0 && !seq[start - 1].ends_clause() {
            start -= 1;
        }
        let mut end = v;
        while end + 1 < seq.len() && !seq[end].ends_clause() {
            end += 1;
        }
        // A comma ends the search: what follows it belongs to another clause.
        let comma = |w: &Word| w.surface.trim_end().ends_with(',');
        let after = (v + 1..=end.min(v + 4)).take_while(|&k| !comma(seq[k - 1])).find_map(|k| subject_at(seq, k, i));
        let before = || (start.max(i.saturating_sub(4))..i).rev().take_while(|&k| !comma(seq[k])).find_map(|k| subject_at(seq, k, i));
        let Some(subject) = after.or_else(before) else { continue };
        let group = if is_article(seq[subject[0]]) { "articular-subject" } else { "pronoun-subject" };
        let mut roles = vec![(i, "predicate"), (v, "verb")];
        roles.extend(subject.into_iter().map(|k| (k, "subject")));
        out.push(Match { roles, group: group.into(), label: strong_key(p) });
    }
    out
}

/// Every θεός, articular or anarthrous, by case, with a referent label.
fn theos(seq: &[&Word], canon: i64) -> Vec<Match> {
    let mut out = Vec::new();
    for i in 0..seq.len() {
        let w = seq[i];
        if !w.has_strong(THEOS) || !is_noun(w) {
            continue;
        }
        let art = governing_article(seq, i);
        let case = w.m.case.unwrap_or('?');
        let group = format!("{}-{case}", if art.is_some() { "articular" } else { "anarthrous" });
        let father = seq.iter().enumerate().any(|(k, x)| k > i && k <= i + 3 && x.has_strong(PATER) && x.m.case == w.m.case);
        let label = if w.m.number == Some('P') {
            "plural"
        } else if THEOS_CHRIST.contains(&(canon, case)) {
            "christ-disputed"
        } else if THEOS_OTHER.contains(&canon) {
            "other"
        } else if father {
            "father"
        } else {
            "unmarked"
        };
        let mut roles = vec![(i, "theos")];
        if let Some(a) = art {
            roles.insert(0, (a, "article"));
        }
        out.push(Match { roles, group, label: Some(label.into()) });
    }
    out
}

/// ὁ ὤν: article + agreeing participle of εἰμί (any case; `ho-on` = nominative or vocative masculine
/// singular); also Rev 1:4 ὁ ἦν (article + finite form).
fn ho_on(seq: &[&Word]) -> Vec<Match> {
    let mut out = Vec::new();
    for i in 0..seq.len().saturating_sub(1) {
        let (a, v) = (seq[i], seq[i + 1]);
        if !is_article(a) || !v.has_strong(EIMI) {
            continue;
        }
        let group = if v.m.mood == Some("participle") && a.m.agrees(&v.m) {
            if matches!(v.m.case, Some('N' | 'V')) && v.m.number == Some('S') && v.m.gender == Some('M') {
                "ho-on"
            } else {
                "participle"
            }
        } else if finite(v) && a.m.case == Some('N') {
            "ho-en"
        } else {
            continue;
        };
        out.push(Match { roles: vec![(i, "article"), (i + 1, "verb")], group: group.into(), label: None });
    }
    out
}

/// ἐγώ εἰμι (either order, adjacent): absolute, with a predicate nominative, or with a phrase.
fn ego_eimi(seq: &[&Word]) -> Vec<Match> {
    let is_ego = |w: &Word| w.has_strong(EGO) && w.m.case == Some('N') && w.m.person == Some(1) && w.m.number == Some('S');
    let is_eimi = |w: &Word| w.has_strong(EIMI) && w.m.person == Some(1) && w.m.number == Some('S') && finite(w);
    let mut out = Vec::new();
    for i in 0..seq.len().saturating_sub(1) {
        let (a, b) = (seq[i], seq[i + 1]);
        if !((is_ego(a) && is_eimi(b)) || (is_eimi(a) && is_ego(b))) || a.ends_clause() {
            continue;
        }
        let second = b;
        let next = seq.get(i + 2);
        let group = if second.ends_clause() || second.surface.trim_end().ends_with(',') || next.is_none() {
            "absolute"
        } else if next.is_some_and(|n| n.m.case == Some('N') && !n.m.is("verb")) {
            "predicate"
        } else {
            "phrase"
        };
        let (ego, eimi) = if is_ego(a) { (i, i + 1) } else { (i + 1, i) };
        out.push(Match { roles: vec![(ego, "pronoun"), (eimi, "verb")], group: group.into(), label: None });
    }
    out
}

/// προσκυνέω and its object: dative or accusative substantive after the verb (or a dative up to
/// three words before it, with no preposition right before it), or ἐνώπιον + genitive;
/// prepositional phrases are skipped.
fn proskyneo(seq: &[&Word]) -> Vec<Match> {
    let object_head = |w: &Word, cases: &[char]| {
        w.m.case.is_some_and(|c| cases.contains(&c))
            && !is_article(w)
            && matches!(
                w.m.pos,
                "noun" | "adjective" | "personal-pronoun" | "demonstrative-pronoun" | "relative-pronoun" | "reflexive-pronoun" | "verb"
            )
    };
    let mut out = Vec::new();
    for i in 0..seq.len() {
        if !seq[i].has_strong(PROSKYNEO) {
            continue;
        }
        let mut found: Option<(usize, &'static str)> = None;
        let mut k = i + 1;
        let mut after_prep = false;
        while k < seq.len() && k <= i + 6 && !seq[k - 1].ends_clause() {
            let w = seq[k];
            if w.has_strong(ENOPION) {
                if let Some(g) = (k + 1..(k + 4).min(seq.len())).find(|&g| object_head(seq[g], &['G'])) {
                    found = Some((g, "enopion"));
                }
                break;
            }
            if w.m.is("preposition") {
                after_prep = true;
            } else if object_head(w, &['D', 'A']) {
                if after_prep {
                    after_prep = false;
                } else {
                    found = Some((k, if w.m.case == Some('D') { "dative" } else { "accusative" }));
                    break;
                }
            } else if !is_article(w) {
                after_prep = false;
            }
            if w.has_strong(KAI) {
                break;
            }
            k += 1;
        }
        if found.is_none() {
            found = (i.saturating_sub(3)..i)
                .rev()
                .take_while(|&b| !seq[b].ends_clause())
                .find(|&b| object_head(seq[b], &['D']) && !(b.saturating_sub(3)..b).any(|p| seq[p].m.is("preposition")))
                .map(|b| (b, "dative"));
        }
        let mut roles = vec![(i, "verb")];
        let (group, label) = match found {
            Some((o, g)) => {
                if o > 0 && is_article(seq[o - 1]) && seq[o - 1].m.agrees(&seq[o].m) {
                    roles.push((o - 1, "article"));
                }
                roles.push((o, "object"));
                (g, strong_key(seq[o]))
            }
            None => ("none", None),
        };
        out.push(Match { roles, group: group.into(), label });
    }
    out
}

// ------------------------------------------------------------------ run

fn hit_word(w: &Word, role: Option<&'static str>) -> HitWord {
    HitWord { id: w.id, surface: w.surface.clone(), strong: w.strong, morph: w.morph_code.clone(), role, witness: w.w.class() }
}

/// Runs a preset over the verses `from..=to` (canon IDs) in one text basis.
pub fn run(corpus: &Corpus, preset: Preset, basis: Basis, options: &Options, from: i64, to: i64) -> RunResult {
    let mut hits = Vec::new();
    let mut total = 0;
    let mut groups = BTreeMap::new();
    let mut labels = BTreeMap::new();
    for (canon, words) in corpus.verses_in(from, to) {
        let seq: Vec<&Word> = words.iter().filter(|w| in_basis(w, basis)).collect();
        if seq.is_empty() {
            continue;
        }
        let matches = match preset {
            Preset::Sharp => sharp(&seq, options.broad),
            Preset::Colwell => colwell(&seq),
            Preset::Theos => theos(&seq, canon),
            Preset::HoOn => ho_on(&seq),
            Preset::EgoEimi => ego_eimi(&seq),
            Preset::Proskyneo => proskyneo(&seq),
        };
        for m in matches {
            total += 1;
            *groups.entry(m.group.clone()).or_insert(0) += 1;
            if let Some(l) = &m.label {
                *labels.entry(l.clone()).or_insert(0) += 1;
            }
            if hits.len() >= MAX_HITS {
                continue;
            }
            let lo = m.roles.iter().map(|r| r.0).min().unwrap_or(0);
            let hi = m.roles.iter().map(|r| r.0).max().unwrap_or(0);
            let range = lo.saturating_sub(CONTEXT)..(hi + CONTEXT + 1).min(seq.len());
            let words: Vec<HitWord> = range
                .clone()
                .map(|k| hit_word(seq[k], m.roles.iter().find(|r| r.0 == k).map(|r| r.1)))
                .collect();
            let approx = basis == Basis::Tr && m.roles.iter().any(|r| seq[r.0].w.tr_stand_in());
            let mut witness: Vec<Class> = m.roles.iter().map(|r| seq[r.0].w.class()).filter(|c| *c != Class::Both).collect();
            witness.sort();
            witness.dedup();
            hits.push(Hit { canon_id: canon, words, group: m.group, label: m.label, approx, witness });
        }
    }
    RunResult { truncated: total > hits.len(), total, hits, groups, labels }
}

#[cfg(test)]
mod tests {
    use super::super::corpus::testing::corpus;
    use super::*;

    const NT: (i64, i64) = (40_000_000, 66_999_999);

    fn canons(r: &RunResult) -> Vec<i64> {
        r.hits.iter().map(|h| h.canon_id).collect()
    }

    fn run_all(c: &Corpus, p: Preset, basis: Basis) -> RunResult {
        run(c, p, basis, &Options::default(), NT.0, NT.1)
    }

    fn fixture() -> Corpus {
        corpus(&[
            // Tit 2:13 … τοῦ μεγάλου θεοῦ καὶ σωτῆρος ἡμῶν Ἰησοῦ Χριστοῦ
            (56002013, "τῆς/3588/T-GSF δόξης/1391/N-GSF τοῦ/3588/T-GSM μεγάλου/3173/A-GSM θεοῦ/2316/N-GSM-T καὶ/2532/CONJ σωτῆρος/4990/N-GSM ἡμῶν/3165/P-1GP Ἰησοῦ/2424/N-GSM-P Χριστοῦ,/5547/N-GSM-T"),
            // 2 Pet 1:1 … τοῦ θεοῦ ἡμῶν καὶ σωτῆρος Ἰησοῦ Χριστοῦ
            (61001001, "ἐν/1722/PREP δικαιοσύνῃ/1343/N-DSF τοῦ/3588/T-GSM θεοῦ/2316/N-GSM-T ἡμῶν/3165/P-1GP καὶ/2532/CONJ σωτῆρος/4990/N-GSM Ἰησοῦ/2424/N-GSM-P Χριστοῦ.¶/5547/N-GSM-T"),
            // Eph 5:5 … ἐν τῇ βασιλείᾳ τοῦ Χριστοῦ καὶ θεοῦ
            (49005005, "ἐν/1722/PREP τῇ/3588/T-DSF βασιλείᾳ/932/N-DSF τοῦ/3588/T-GSM Χριστοῦ/5547/N-GSM-T καὶ/2532/CONJ θεοῦ.¶/2316/N-GSM-T"),
            // Not Sharp: second noun has its own article.
            (40028019, "τοῦ/3588/T-GSM πατρὸς/3962/N-GSM καὶ/2532/CONJ τοῦ/3588/T-GSM υἱοῦ/5207/N-GSM"),
            // Not Sharp: plural.
            (40016021, "τῶν/3588/T-GPM πρεσβυτέρων/4245/A-GPM καὶ/2532/CONJ ἀρχιερέων/749/N-GPM"),
            // John 1:1
            (43001001, "Ἐν/1722/PREP ἀρχῇ/746/N-DSF ἦν/1510/V-IAI-3S ὁ/3588/T-NSM λόγος,/3056/N-NSM καὶ/2532/CONJ ὁ/3588/T-NSM λόγος/3056/N-NSM ἦν/1510/V-IAI-3S πρὸς/4314/PREP τὸν/3588/T-ASM θεόν,/2316/N-ASM-T καὶ/2532/CONJ θεὸς/2316/N-NSM-T ἦν/1510/V-IAI-3S ὁ/3588/T-NSM λόγος./3056/N-NSM"),
            // John 1:49 … σὺ βασιλεὺς εἶ τοῦ Ἰσραήλ
            (43001049, "σὺ/4771/P-2NS βασιλεὺς/935/N-NSM-T εἶ/1510/V-PAI-2S τοῦ/3588/T-GSM Ἰσραήλ./2474/N-GSM-L"),
            // John 8:58 … ἐγὼ εἰμί.  John 6:35 ἐγώ εἰμι ὁ ἄρτος
            (43008058, "πρὶν/4250/PREP Ἀβραὰμ/11/N-ASM-P γενέσθαι/1096/V-2ADN ἐγὼ/1473/P-1NS εἰμί./1510/V-PAI-1S"),
            (43006035, "ἐγώ/1473/P-1NS εἰμι/1510/V-PAI-1S ὁ/3588/T-NSM ἄρτος/740/N-NSM τῆς/3588/T-GSF ζωῆς·/2222/N-GSF"),
            // Rev 1:4 ἀπὸ ὁ ὢν καὶ ὁ ἦν
            (66001004, "ἀπὸ/575/PREP ὁ/3588/T-NSM ὢν/1510/V-PAP-NSM καὶ/2532/CONJ ὁ/3588/T-NSM ἦν/1510/V-IAI-3S"),
            // Matt 2:11 προσεκύνησαν αὐτῷ; Rev 19:10 τῷ θεῷ προσκύνησον; Luke 4:7 προσκυνήσῃς ἐνώπιον ἐμοῦ
            (40002011, "πεσόντες/4098/V-2AAP-NPM προσεκύνησαν/4352/V-AAI-3P αὐτῷ/846/P-DSM"),
            (66019010, "τῷ/3588/T-DSM θεῷ/2316/N-DSM-T προσκύνησον./4352/V-AAM-2S"),
            (42004007, "σὺ/4771/P-2NS οὖν/3767/CONJ ἐὰν/1437/COND προσκυνήσῃς/4352/V-AAS-2S ἐνώπιον/1799/PREP ἐμοῦ/1473/P-1GS"),
            // 1 Tim 5:21 TR: τοῦ θεοῦ καὶ κυρίου (κυρίου TR only); 1 Tim 3:16 NA ὅς / TR θεός (variant word absent)
            (54005021, "ἐνώπιον/1799/PREP τοῦ/3588/T-GSM θεοῦ/2316/N-GSM-T καὶ/2532/CONJ κυρίου/2962/N-GSM-T/K Χριστοῦ/5547/N-GSM-T Ἰησοῦ/2424/N-GSM-P"),
        ])
    }

    #[test]
    fn sharp_hits_the_classic_texts_and_not_the_counter_examples() {
        let c = fixture();
        let r = run_all(&c, Preset::Sharp, Basis::Na);
        let hits = canons(&r);
        for v in [56002013, 61001001, 49005005] {
            assert!(hits.contains(&v), "{v} missing: {hits:?}");
        }
        assert!(!hits.contains(&40028019) && !hits.contains(&40016021));
        let tit = r.hits.iter().find(|h| h.canon_id == 56002013).unwrap();
        let roles: Vec<_> = tit.words.iter().filter_map(|w| w.role.map(|r| (r, w.surface.as_str()))).collect();
        assert_eq!(roles, [("article", "τοῦ"), ("noun1", "θεοῦ"), ("kai", "καὶ"), ("noun2", "σωτῆρος")]);
        assert_eq!(tit.label.as_deref(), Some("G2316+G4990"));
        // 1 Tim 5:21: NA τοῦ θεοῦ καὶ Χριστοῦ, TR τοῦ θεοῦ καὶ κυρίου (κυρίου TR only).
        let noun2 = |r: &RunResult| {
            let h = r.hits.iter().find(|h| h.canon_id == 54005021).expect("1 Tim 5:21");
            (h.words.iter().find(|w| w.role == Some("noun2")).unwrap().surface.clone(), h.witness.clone())
        };
        assert_eq!(noun2(&r), ("Χριστοῦ".to_string(), vec![]));
        let tr = run_all(&c, Preset::Sharp, Basis::Tr);
        assert_eq!(noun2(&tr), ("κυρίου".to_string(), vec![Class::Tr]));
    }

    #[test]
    fn colwell_hits_john_1_1c_and_1_49() {
        let r = run_all(&fixture(), Preset::Colwell, Basis::Na);
        let john = r.hits.iter().find(|h| h.canon_id == 43001001).expect("John 1:1c");
        let pred = john.words.iter().find(|w| w.role == Some("predicate")).unwrap();
        assert_eq!(pred.surface, "θεὸς");
        assert_eq!(john.group, "articular-subject");
        assert!(canons(&r).contains(&43001049));
        assert_eq!(r.total, 2, "{:?}", canons(&r));
    }

    #[test]
    fn theos_articular_and_referents() {
        let r = run_all(&fixture(), Preset::Theos, Basis::Na);
        let john: Vec<_> = r.hits.iter().filter(|h| h.canon_id == 43001001).collect();
        assert_eq!(john.len(), 2);
        assert_eq!(john[0].group, "articular-A");
        assert_eq!(john[1].group, "anarthrous-N");
        assert_eq!(john[1].label.as_deref(), Some("christ-disputed"));
        assert_eq!(john[0].label.as_deref(), Some("unmarked"));
        let tit = r.hits.iter().find(|h| h.canon_id == 56002013).unwrap();
        assert_eq!(tit.group, "articular-G", "τοῦ μεγάλου θεοῦ");
    }

    #[test]
    fn ho_on_ego_eimi_proskyneo() {
        let c = fixture();
        let r = run_all(&c, Preset::HoOn, Basis::Na);
        assert_eq!(r.groups.get("ho-on"), Some(&1));
        assert_eq!(r.groups.get("ho-en"), Some(&1));
        let r = run_all(&c, Preset::EgoEimi, Basis::Na);
        let g = |v: i64| r.hits.iter().find(|h| h.canon_id == v).map(|h| h.group.clone());
        assert_eq!(g(43008058).as_deref(), Some("absolute"));
        assert_eq!(g(43006035).as_deref(), Some("predicate"));
        let r = run_all(&c, Preset::Proskyneo, Basis::Na);
        let g = |v: i64| r.hits.iter().find(|h| h.canon_id == v).map(|h| (h.group.clone(), h.label.clone()));
        assert_eq!(g(40002011), Some(("dative".into(), Some("G846".into()))));
        assert_eq!(g(66019010), Some(("dative".into(), Some("G2316".into()))));
        assert_eq!(g(42004007), Some(("enopion".into(), Some("G1473".into()))));
    }

    #[test]
    fn range_and_cap() {
        let c = fixture();
        let r = run(&c, Preset::Theos, Basis::Na, &Options::default(), 43000000, 43999999);
        assert!(r.hits.iter().all(|h| h.canon_id / 1_000_000 == 43));
    }
}
