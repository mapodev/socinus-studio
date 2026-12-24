//! Canonical timeline (ADR 0011 point 5): converting a position between two deliveries of one
//! edition whose cuts differ (complete M4B with announcement and credits, part M4Bs without them,
//! an MP3 set with encoder padding per file). The chapters of both are aligned by their durations
//! (a chapter is the same when the durations agree within max(3 s, 1 %)); a position is carried
//! over as (chapter, offset in the chapter).
//!
//! Used when files of a book are replaced by another delivery, and by the sync projection (AB4)
//! against the catalogue cut (`chapterMs` of the bundled catalogue).

/// A chapter on a global timeline: start and end in milliseconds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Span {
    pub start_ms: u64,
    pub end_ms: u64,
}

impl Span {
    pub fn len(&self) -> u64 {
        self.end_ms.saturating_sub(self.start_ms)
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

/// Spans from consecutive durations (a catalogue's `chapterMs`).
pub fn spans_from_durations(durations: &[u64]) -> Vec<Span> {
    let mut at = 0;
    durations
        .iter()
        .map(|&d| {
            let s = Span { start_ms: at, end_ms: at + d };
            at += d;
            s
        })
        .collect()
}

/// Largest table the dynamic programme fills (cells); above it a greedy walk aligns.
const MAX_CELLS: usize = 2_500_000;

/// Whether two chapter durations are the same chapter.
pub fn same_chapter(a: u64, b: u64) -> bool {
    a.abs_diff(b) <= 3_000u64.max(a.max(b) / 100)
}

/// Score of a matched pair: an exact match (±250 ms) counts double, so alignments that agree
/// closely win over shifted ones.
fn score(a: u64, b: u64) -> u32 {
    if !same_chapter(a, b) {
        0
    } else if a.abs_diff(b) <= 250 {
        2
    } else {
        1
    }
}

/// Matched chapter pairs `(i in a, j in b)`, both increasing.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Alignment {
    pub pairs: Vec<(usize, usize)>,
}

impl Alignment {
    /// Share of the chapters of `b` that found a partner.
    pub fn coverage_of_b(&self, b_len: usize) -> f64 {
        if b_len == 0 {
            0.0
        } else {
            self.pairs.len() as f64 / b_len as f64
        }
    }
}

/// Aligns two sequences of chapter durations (fuzzy longest common subsequence with a score).
pub fn align(a: &[u64], b: &[u64]) -> Alignment {
    let (n, m) = (a.len(), b.len());
    if n == 0 || m == 0 {
        return Alignment::default();
    }
    if n.saturating_mul(m) > MAX_CELLS {
        return greedy(a, b);
    }
    let width = m + 1;
    let mut table = vec![0u32; (n + 1) * width];
    for i in 1..=n {
        for j in 1..=m {
            let s = score(a[i - 1], b[j - 1]);
            let diagonal = if s > 0 { table[(i - 1) * width + j - 1] + s } else { 0 };
            table[i * width + j] = diagonal.max(table[(i - 1) * width + j]).max(table[i * width + j - 1]);
        }
    }
    let mut pairs = Vec::new();
    let (mut i, mut j) = (n, m);
    while i > 0 && j > 0 {
        let here = table[i * width + j];
        let s = score(a[i - 1], b[j - 1]);
        if s > 0 && here == table[(i - 1) * width + j - 1] + s {
            pairs.push((i - 1, j - 1));
            i -= 1;
            j -= 1;
        } else if table[(i - 1) * width + j] >= table[i * width + j - 1] {
            i -= 1;
        } else {
            j -= 1;
        }
    }
    pairs.reverse();
    Alignment { pairs }
}

/// Alignment of very long sequences: walk both by their start times and pair what matches.
fn greedy(a: &[u64], b: &[u64]) -> Alignment {
    let (sa, sb) = (spans_from_durations(a), spans_from_durations(b));
    let (mut i, mut j) = (0, 0);
    let mut pairs = Vec::new();
    while i < a.len() && j < b.len() {
        if same_chapter(a[i], b[j]) {
            pairs.push((i, j));
            i += 1;
            j += 1;
        } else if sa[i].start_ms <= sb[j].start_ms {
            i += 1;
        } else {
            j += 1;
        }
    }
    Alignment { pairs }
}

/// Converts a position on the timeline of `from` to the timeline of `to`, given the alignment of
/// their chapters (`from` = a, `to` = b). The offset in the chapter is kept (at most to the end of
/// the partner chapter); a position in a chapter without partner moves to the start of the next
/// aligned chapter (else the end of the last one). Without any alignment the global millisecond is
/// kept, clamped to the end of `to` (the app's `positionAfterReplace`).
pub fn convert(position_ms: u64, from: &[Span], to: &[Span], alignment: &Alignment) -> u64 {
    let to_end = to.last().map_or(0, |s| s.end_ms);
    if alignment.pairs.is_empty() || from.is_empty() {
        return position_ms.min(to_end);
    }
    let i = from.iter().rposition(|s| s.start_ms <= position_ms).unwrap_or(0);
    if let Some(&(_, j)) = alignment.pairs.iter().find(|&&(a, _)| a == i) {
        let offset = position_ms.saturating_sub(from[i].start_ms).min(to[j].len());
        return (to[j].start_ms + offset).min(to_end);
    }
    if let Some(&(_, j)) = alignment.pairs.iter().find(|&&(a, _)| a > i) {
        return to[j].start_ms;
    }
    alignment.pairs.last().map_or(position_ms.min(to_end), |&(_, j)| to[j].end_ms)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aligns_cuts_with_extra_chapters_and_drifting_durations() {
        // Complete file: announcement, 5 chapters, credits. Parts: the 5 chapters, slightly longer.
        let complete = [14_971, 315_803, 600_000, 420_000, 610_000, 300_000, 30_397];
        let parts = [318_403, 600_100, 420_050, 610_000, 300_010];
        let al = align(&complete, &parts);
        assert_eq!(al.pairs, vec![(1, 0), (2, 1), (3, 2), (4, 3), (5, 4)]);
        assert_eq!(al.coverage_of_b(parts.len()), 1.0);

        let from = spans_from_durations(&complete);
        let to = spans_from_durations(&parts);
        // 100 s into the third chapter of the complete file → 100 s into the second part chapter.
        let pos = from[2].start_ms + 100_000;
        assert_eq!(convert(pos, &from, &to, &al), to[1].start_ms + 100_000);
        // In the announcement → start of the first aligned chapter; in the credits → end.
        assert_eq!(convert(5_000, &from, &to, &al), 0);
        assert_eq!(convert(from[6].start_ms + 10, &from, &to, &al), to[4].end_ms);
        // And back; an offset past the partner's end is clamped to that end.
        let back = align(&parts, &complete);
        assert_eq!(convert(to[1].start_ms + 100_000, &to, &from, &back), from[2].start_ms + 100_000);
        assert_eq!(convert(to[0].start_ms + 317_000, &to, &from, &back), from[1].end_ms);
    }

    #[test]
    fn without_alignment_the_millisecond_is_kept_and_clamped() {
        let from = spans_from_durations(&[1000, 1000]);
        let to = spans_from_durations(&[1500]);
        assert_eq!(convert(1200, &from, &to, &Alignment::default()), 1200);
        assert_eq!(convert(1900, &from, &to, &Alignment::default()), 1500);
        assert_eq!(align(&[], &[1]), Alignment::default());
    }

    #[test]
    fn similar_lengths_prefer_the_exact_diagonal() {
        // Many chapters of about the same length: the exact pairing wins over a shifted one.
        let a: Vec<u64> = (0..40).map(|k| 600_000 + (k % 3) * 1_000).collect();
        let mut b = a.clone();
        b.insert(0, 15_000);
        let al = align(&a, &b);
        assert_eq!(al.pairs.len(), 40);
        assert!(al.pairs.iter().all(|&(i, j)| j == i + 1));
    }

    #[test]
    fn long_sequences_fall_back_to_the_greedy_walk() {
        let a: Vec<u64> = (0..2000).map(|k| 10_000 + k * 7).collect();
        let b = a.clone();
        let al = align(&a, &b);
        assert_eq!(al.pairs.len(), 2000);
    }
}
