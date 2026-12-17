//! The days of a custom plan spec, computed as the UI computes them
//! (`src/panels/plans/builder/generate.ts`, `generateDays`). The app keeps only the spec in user.db
//! and builds the days in the UI; this port lets the MCP server count the chapters of a ticked day
//! of a custom plan in the reading progress like the plans panel does (`user_plan_mark`).
//!
//! **Spec v1 is frozen** (see the TS module): this is a line-by-line port with the same `f64`
//! arithmetic in the same order, and its tests pin the same golden digests as `generate.test.ts`
//! (`spec v1 is frozen`), so the two cannot drift apart unnoticed.

use serde::Serialize;

use super::{chapters_of, verses_of, PlanPace, PlanScope, PlanSpec, MAX_DAYS};

/// A piece of one chapter: verses `from`…`to` (inclusive).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Unit {
    book: i64,
    chapter: i64,
    from: i64,
    to: i64,
}

impl Unit {
    fn size(&self) -> i64 {
        self.to - self.from + 1
    }
}

/// One day of a plan: its number (from 1), readings as canon ranges (whole chapters as verse
/// 0…999) and its verse count. Serialized like the TS `PlanDay` (same field order).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PlanDay {
    pub day: i64,
    pub readings: Vec<[i64; 2]>,
    pub verses: i64,
}

fn count(book: i64, chapter: i64) -> i64 {
    verses_of(book, chapter).unwrap_or(0)
}

fn whole_books(books: impl IntoIterator<Item = i64>) -> Vec<Unit> {
    let mut out = Vec::new();
    for book in books {
        for chapter in 1..=chapters_of(book) {
            out.push(Unit { book, chapter, from: 1, to: count(book, chapter) });
        }
    }
    out
}

/// Chapter pieces of a range of canon ids (real verses), across chapters and books (`rangeUnits`).
fn range_units(from: i64, to: i64) -> Vec<Unit> {
    let (ab, ac, av) = (from / 1_000_000, from / 1000 % 1000, from % 1000);
    let (bb, bc, bv) = (to / 1_000_000, to / 1000 % 1000, to % 1000);
    let mut out = Vec::new();
    let (mut book, mut chapter) = (ab, ac);
    for _ in 0..1200 {
        let last = count(book, chapter);
        if last == 0 {
            break;
        }
        let first = if book == ab && chapter == ac { av.max(1) } else { 1 };
        let end = if book == bb && chapter == bc { last.min(bv) } else { last };
        if end >= first {
            out.push(Unit { book, chapter, from: first, to: end });
        }
        if book == bb && chapter == bc {
            break;
        }
        if chapter < chapters_of(book) {
            chapter += 1;
        } else {
            book += 1;
            chapter = 1;
        }
    }
    out
}

fn scope_units(scope: &PlanScope) -> Vec<Unit> {
    match scope {
        PlanScope::Bible => whole_books(1..=66),
        PlanScope::Ot => whole_books(1..=39),
        PlanScope::Nt => whole_books(40..=66),
        PlanScope::Books { books } => {
            let mut list: Vec<i64> = books.iter().copied().filter(|b| (1..=66).contains(b)).collect();
            list.sort_unstable();
            list.dedup();
            whole_books(list)
        }
        PlanScope::Ranges { ranges } => ranges.iter().flat_map(|[f, t]| range_units(*f, *t)).collect(),
    }
}

/// Number of days of a plan before `keep` (`planLength`).
fn plan_length(spec: &PlanSpec, units: &[Unit]) -> i64 {
    match spec.pace {
        PlanPace::Days { days } => days,
        PlanPace::Until { end_day } => super::reading_days(spec.start_day, end_day, spec.weekdays),
        PlanPace::Chapters { per_day } => (units.len() as i64 + per_day.max(1) - 1) / per_day.max(1),
    }
}

/// `Math.round` of JS for the values used here (non-negative).
fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// Splits pieces longer than `piece` verses into near-equal parts (`splitUnits`).
fn split_units(units: &[Unit], piece: f64) -> Vec<Unit> {
    let mut out = Vec::new();
    for u in units {
        let n = u.size();
        if n as f64 <= piece {
            out.push(*u);
            continue;
        }
        let parts = (n as f64).min((n as f64 / piece).ceil()) as i64;
        let mut from = u.from;
        for p in 0..parts {
            let to = u.from - 1 + js_round((n * (p + 1)) as f64 / parts as f64) as i64;
            out.push(Unit { from, to, ..*u });
            from = to + 1;
        }
    }
    out
}

/// Day boundaries by dynamic programming over boundaries near their ideal position (`partition`).
fn partition(units: &[Unit], days: usize, mid_penalty: f64) -> Vec<usize> {
    let u = units.len();
    let mid = |j: usize| j > 0 && j < u && units[j].book == units[j - 1].book && units[j].chapter == units[j - 1].chapter;
    let mut prefix = vec![0i64];
    for unit in units {
        prefix.push(prefix[prefix.len() - 1] + unit.size());
    }
    let total = prefix[u] as f64;
    let mean = total / days as f64;
    let largest = units.iter().map(Unit::size).max().unwrap_or(0) as f64;
    let band = 2.0 * largest + mean;
    let mut cands: Vec<Vec<usize>> = vec![vec![0]];
    let mut lo = 0usize;
    for d in 1..days {
        let target = d as f64 * mean;
        while lo < u && (prefix[lo] as f64) < target - band {
            lo += 1;
        }
        let mut list = Vec::new();
        let mut j = lo.max(d);
        while j + (days - d) <= u && prefix[j] as f64 <= target + band {
            list.push(j);
            j += 1;
        }
        cands.push(list);
    }
    cands.push(vec![u]);
    let mut cost: Vec<f64> = vec![0.0];
    let mut back: Vec<Vec<i64>> = vec![vec![0]];
    for d in 1..=days {
        let prev = &cands[d - 1];
        let here = &cands[d];
        let mut next = Vec::with_capacity(here.len());
        let mut from = Vec::with_capacity(here.len());
        for &j in here {
            let mut best = f64::INFINITY;
            let mut arg: i64 = -1;
            for (k, &i) in prev.iter().enumerate() {
                if i >= j || cost[k] == f64::INFINITY {
                    continue;
                }
                let dev = (prefix[j] - prefix[i]) as f64 - mean;
                let c = cost[k] + dev * dev + if mid(j) { mid_penalty } else { 0.0 };
                if c < best {
                    best = c;
                    arg = k as i64;
                }
            }
            next.push(best);
            from.push(arg);
        }
        cost = next;
        back.push(from);
    }
    if cost.first().is_some_and(|c| *c != f64::INFINITY) && days >= 1 {
        let mut out = vec![0usize; days + 1];
        let mut k = 0usize;
        for d in (0..=days).rev() {
            out[d] = cands[d][k];
            if d > 0 {
                k = back[d][k] as usize;
            }
        }
        return out;
    }
    // Fallback: nearest boundary to the ideal position, kept strictly increasing.
    let mut out = vec![0usize];
    for d in 1..days {
        let mut j = (out[d - 1] + 1).max(1);
        let ideal = d as f64 * mean;
        while j < u.saturating_sub(days - d) && ((prefix[j + 1] as f64) - ideal).abs() <= ((prefix[j] as f64) - ideal).abs() {
            j += 1;
        }
        out.push(j.min(u.saturating_sub(days - d)));
    }
    out.push(u);
    out
}

/// Canon range of joined pieces; whole chapters as verse 0…999 (`toRange`).
fn to_range(first: &Unit, last: &Unit) -> [i64; 2] {
    let whole = first.from == 1 && last.to == count(last.book, last.chapter);
    let id = |u: &Unit, verse: i64| u.book * 1_000_000 + u.chapter * 1000 + verse;
    if whole {
        [id(first, 0), id(last, 999)]
    } else {
        [id(first, first.from), id(last, last.to)]
    }
}

/// Readings of one day: adjacent pieces of the same book are joined (`dayReadings`).
fn day_readings(units: &[Unit]) -> Vec<[i64; 2]> {
    let mut out = Vec::new();
    let mut span: Option<(Unit, Unit)> = None;
    for u in units {
        match &mut span {
            Some((_, last))
                if u.book == last.book
                    && ((u.chapter == last.chapter && u.from == last.to + 1) || (u.chapter == last.chapter + 1 && u.from == 1 && last.to == count(last.book, last.chapter))) =>
            {
                *last = *u;
            }
            _ => {
                if let Some((f, l)) = &span {
                    out.push(to_range(f, l));
                }
                span = Some((*u, *u));
            }
        }
    }
    if let Some((f, l)) = &span {
        out.push(to_range(f, l));
    }
    out
}

const MID_PENALTY: f64 = 0.15;

fn verses(units: &[Unit]) -> i64 {
    units.iter().map(Unit::size).sum()
}

/// Spreads `units` over `days` days, starting with day number `first_day` (`spread`).
fn spread(units: &[Unit], days: i64, split_long: bool, first_day: i64) -> Vec<PlanDay> {
    if days < 1 || units.is_empty() {
        return Vec::new();
    }
    let total = verses(units);
    let n = days.min(total);
    let mean = total as f64 / n as f64;
    let pieces = if split_long {
        split_units(units, 1f64.max(mean.min((mean / 4.0).ceil())))
    } else if (units.len() as i64) < n {
        split_units(units, mean)
    } else {
        units.to_vec()
    };
    let penalty = MID_PENALTY * mean;
    let b = partition(&pieces, n as usize, penalty * penalty);
    (0..n as usize)
        .map(|d| {
            let part = &pieces[b[d]..b[d + 1]];
            PlanDay { day: first_day + d as i64, readings: day_readings(part), verses: verses(part) }
        })
        .collect()
}

/// Cuts the sequence after `n` verses (a piece may be split) (`cutAt`).
fn cut_at(units: &[Unit], n: i64) -> (Vec<Unit>, Vec<Unit>) {
    let mut head = Vec::new();
    let mut left = n;
    for (i, u) in units.iter().enumerate() {
        if left <= 0 {
            return (head, units[i..].to_vec());
        }
        if u.size() <= left {
            head.push(*u);
            left -= u.size();
        } else {
            head.push(Unit { to: u.from + left - 1, ..*u });
            let mut tail = vec![Unit { from: u.from + left, ..*u }];
            tail.extend_from_slice(&units[i + 1..]);
            return (head, tail);
        }
    }
    (head, Vec::new())
}

/// The days of a plan spec; no days for a spec version this build does not know (`generateDays`).
pub fn generate_days(spec: &PlanSpec) -> Vec<PlanDay> {
    if spec.v != 1 {
        return Vec::new();
    }
    let units = scope_units(&spec.scope);
    let n = MAX_DAYS.min(plan_length(spec, &units));
    let keep = spec.keep.as_ref().filter(|k| !k.is_empty() && (k.len() as i64) < n);
    let Some(keep) = keep else { return spread(&units, n, spec.split_long, 1) };
    let mut out = Vec::new();
    let mut rest = units;
    for (i, &v) in keep.iter().enumerate() {
        let (part, tail) = cut_at(&rest, v);
        out.push(PlanDay { day: i as i64 + 1, readings: day_readings(&part), verses: verses(&part) });
        rest = tail;
    }
    out.extend(spread(&rest, n - keep.len() as i64, spec.split_long, keep.len() as i64 + 1));
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};

    /// Monday, 2027-01-04.
    const MONDAY: i64 = 20_822;
    const WORKDAYS: i64 = 0b001_1111;

    fn spec(scope: PlanScope, pace: PlanPace) -> PlanSpec {
        PlanSpec { v: 1, scope, pace, weekdays: 127, start_day: MONDAY, split_long: false, keep: None }
    }

    /// `digest` of `generate.test.ts`: the first 16 hex digits of SHA-256 over `JSON.stringify(days)`.
    fn digest(s: &PlanSpec) -> String {
        let json = serde_json::to_string(&generate_days(s)).unwrap();
        Sha256::digest(json.as_bytes()).iter().take(8).map(|b| format!("{b:02x}")).collect()
    }

    /// The golden digests of `generate.test.ts` ("spec v1 is frozen"): the port yields exactly the
    /// UI's days. Never change a digest here or there to make a test pass.
    #[test]
    fn same_days_as_the_ui() {
        let year = PlanPace::Days { days: 365 };
        let nt90 = PlanSpec { weekdays: WORKDAYS, ..spec(PlanScope::Nt, PlanPace::Days { days: 90 }) };
        let keep: Vec<i64> = generate_days(&nt90).iter().take(20).map(|d| d.verses).collect();
        let golden: Vec<(&str, PlanSpec, usize, &str)> = vec![
            ("Bible / 365", spec(PlanScope::Bible, year.clone()), 365, "ab613796bb65df06"),
            ("Bible / 365, split", PlanSpec { split_long: true, ..spec(PlanScope::Bible, year) }, 365, "b1cce3152d2258d7"),
            ("NT / 90, Mon–Fri", nt90.clone(), 90, "124838eb29df6ddd"),
            ("OT / 3 chapters a day", spec(PlanScope::Ot, PlanPace::Chapters { per_day: 3 }), 310, "251892ddd83f0cbb"),
            ("Psalms / 60, split", PlanSpec { split_long: true, ..spec(PlanScope::Books { books: vec![19] }, PlanPace::Days { days: 60 }) }, 60, "d3cdbe02748bbe44"),
            ("Jude / 5 (forced split)", spec(PlanScope::Books { books: vec![65] }, PlanPace::Days { days: 5 }), 5, "46a3f9544e2d3da8"),
            (
                "ranges / until, Sat+Sun",
                PlanSpec {
                    weekdays: 0b110_0000,
                    ..spec(PlanScope::Ranges { ranges: vec![[45_001_001, 45_008_039], [19_001_001, 19_041_014], [43_003_016, 43_021_025]] }, PlanPace::Until { end_day: MONDAY + 69 })
                },
                20,
                "98f96e69f2ce5c27",
            ),
            ("NT / 120, keep 20", PlanSpec { pace: PlanPace::Days { days: 120 }, keep: Some(keep), ..nt90 }, 120, "815a190fc14304e9"),
        ];
        for (name, s, length, hash) in golden {
            assert_eq!(generate_days(&s).len(), length, "{name}");
            assert_eq!(digest(&s), hash, "{name}");
        }
    }

    #[test]
    fn unknown_versions_have_no_days() {
        let s = PlanSpec { v: 2, ..spec(PlanScope::Nt, PlanPace::Days { days: 90 }) };
        assert!(generate_days(&s).is_empty());
    }
}
