//! Listening statistics while playing (ADR 0011 point 9 after the app's ADR 0098 and its
//! `listening/segments.ts`, `recorder.ts`): what counts and where it falls.
//!
//! - A **segment** runs from the moment playback really runs (anchor: wall clock, position, speed)
//!   to a pause, seek, speed change, part change, the end of the book or a save tick (after which the
//!   next segment starts at the same place).
//! - **Listened** = min(wall clock, content time / speed): speed 1.5 counts a minute of listening
//!   as a minute, buffering or a stalled output (content time stands) counts nothing, and a jump no
//!   segment end went with can never add more than the wall clock. Backwards counts nothing.
//! - **Days** in local time: a segment over midnight is split at midnight (days of 23 or 25 hours
//!   included); a segment over a chapter start is split there.
//! - Milliseconds are rounded over the sums, not per piece.
//! - Chapters are counted on the catalogue cut when the book is a catalogue edition with known
//!   chapter durations (`index_map`), so the phone and the desktop count the same chapter.

use std::collections::{BTreeMap, HashMap};

/// A later sample makes up at most this much lag between the wall clock and the content clock.
pub const LAG_TOLERANCE_MS: f64 = 2_000.0;

/// Local calendar: day keys and midnights.
pub trait Calendar {
    /// `YYYY-MM-DD` of a moment in local time.
    fn day_key(&self, wall_ms: i64) -> String;
    /// Start of the following local day (23 or 25 hours later on days the clocks change).
    fn next_day_start(&self, wall_ms: i64) -> i64;
}

/// The system's time zone with its daylight saving rules (`jiff` reads it from the system).
pub struct LocalCalendar;

impl LocalCalendar {
    fn at(wall_ms: i64) -> Option<jiff::ZonedDateTime> {
        Some(jiff::Timestamp::from_millisecond(wall_ms).ok()?.to_zoned_datetime(jiff::tz::TimeZone::system()))
    }
}

impl Calendar for LocalCalendar {
    fn day_key(&self, wall_ms: i64) -> String {
        Self::at(wall_ms).map_or_else(|| "1970-01-01".into(), |z| z.date().to_string())
    }

    fn next_day_start(&self, wall_ms: i64) -> i64 {
        match Self::at(wall_ms).and_then(|z| z.tomorrow().ok()).and_then(|z| z.start_of_day().ok()).map(|z| z.timestamp().as_millisecond()) {
            Some(t) if t > wall_ms => t,
            _ => wall_ms + 86_400_000,
        }
    }
}

/// Start of a running segment.
#[derive(Debug, Clone, PartialEq)]
pub struct Anchor {
    pub wall_ms: i64,
    pub position_ms: f64,
    pub rate: f64,
}

/// Listening time on one day in one chapter.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Slice {
    pub day: String,
    pub book_key: String,
    pub chapter_idx: u32,
    pub listened_ms: i64,
    pub content_ms: i64,
}

/// How much a segment counts: (listened, content) in ms.
pub fn measure(anchor: &Anchor, wall_ms: i64, position_ms: f64) -> (f64, f64) {
    let wall = (wall_ms - anchor.wall_ms) as f64;
    let content = position_ms - anchor.position_ms;
    let rate = if anchor.rate.is_finite() && anchor.rate > 0.0 { anchor.rate } else { 1.0 };
    if wall <= 0.0 || content <= 0.0 || !content.is_finite() {
        return (0.0, 0.0);
    }
    ((content / rate).min(wall), content.min(wall * rate))
}

/// Index of the chapter at a position: the last one starting at or before it.
pub fn chapter_at(starts: &[u64], position_ms: f64) -> usize {
    starts.partition_point(|&s| (s as f64) <= position_ms).saturating_sub(1)
}

/// Closes a segment and splits it by day and chapter (`starts`: global chapter starts, ascending;
/// empty = one chapter 0). Chapter indexes are the local ones.
pub fn split(book_key: &str, anchor: &Anchor, wall_ms: i64, position_ms: f64, starts: &[u64], cal: &dyn Calendar) -> Vec<Slice> {
    let (listened, content) = measure(anchor, wall_ms, position_ms);
    if listened <= 0.0 || content <= 0.0 {
        return Vec::new();
    }
    let wall_per_content = listened / content;
    let content_end = anchor.position_ms + content;
    let mut cuts = vec![anchor.position_ms, content_end];
    cuts.extend(starts.iter().map(|&s| s as f64).filter(|&s| s > anchor.position_ms && s < content_end));
    let wall_end = anchor.wall_ms as f64 + listened;
    let mut midnight = cal.next_day_start(anchor.wall_ms);
    while (midnight as f64) < wall_end {
        cuts.push(anchor.position_ms + (midnight - anchor.wall_ms) as f64 / wall_per_content);
        midnight = cal.next_day_start(midnight);
    }
    cuts.sort_by(f64::total_cmp);
    cuts.dedup();
    let rounded_wall = |c: f64| ((c - anchor.position_ms) * wall_per_content).round() as i64;
    let rounded_content = |c: f64| (c - anchor.position_ms).round() as i64;
    let mut order: Vec<(String, usize)> = Vec::new();
    let mut totals: HashMap<(String, usize), (i64, i64)> = HashMap::new();
    for w in cuts.windows(2) {
        let (from, to) = (w[0], w[1]);
        let l = rounded_wall(to) - rounded_wall(from);
        let c = rounded_content(to) - rounded_content(from);
        if l <= 0 && c <= 0 {
            continue;
        }
        // Day and chapter by the middle of the piece: safely inside, also when a cut falls on midnight.
        let middle = (from + to) / 2.0;
        let day = cal.day_key(anchor.wall_ms + ((middle - anchor.position_ms) * wall_per_content).round() as i64);
        let key = (day, chapter_at(starts, middle));
        let e = totals.entry(key.clone()).or_insert_with(|| {
            order.push(key);
            (0, 0)
        });
        e.0 += l;
        e.1 += c;
    }
    order
        .into_iter()
        .map(|key| {
            let (listened_ms, content_ms) = totals[&key];
            Slice { day: key.0, book_key: book_key.to_string(), chapter_idx: key.1 as u32, listened_ms, content_ms }
        })
        .collect()
}

/// What the statistics keep about a book (also after the book is deleted).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BookInfo {
    pub book_key: String,
    pub title: String,
    pub author: Option<String>,
    pub total_ms: u64,
}

/// Collects listening time while playing; the engine writes it on every save tick.
pub struct Recorder {
    book: Option<BookInfo>,
    starts: Vec<u64>,
    /// Local chapter index → counted chapter index (catalogue cut), when known.
    index_map: Vec<u32>,
    anchor: Option<Anchor>,
    pending: BTreeMap<(String, String, u32), Slice>,
    books: HashMap<String, BookInfo>,
    cal: Box<dyn Calendar + Send>,
}

impl Recorder {
    pub fn new(cal: Box<dyn Calendar + Send>) -> Recorder {
        Recorder { book: None, starts: Vec::new(), index_map: Vec::new(), anchor: None, pending: BTreeMap::new(), books: HashMap::new(), cal }
    }

    /// Book of the following segments; `starts` its global chapter starts.
    pub fn set_book(&mut self, book: Option<BookInfo>, starts: Vec<u64>, index_map: Vec<u32>) {
        self.book = book;
        self.starts = starts;
        self.index_map = index_map;
    }

    pub fn running(&self) -> bool {
        self.anchor.is_some()
    }

    /// Playback runs from `position_ms` at `rate`.
    pub fn start(&mut self, wall_ms: i64, position_ms: f64, rate: f64) {
        if self.anchor.is_some() {
            self.stop(wall_ms, position_ms);
        }
        if self.book.is_some() {
            self.anchor = Some(Anchor { wall_ms, position_ms, rate });
        }
    }

    /// Playback stops (or is about to jump): close the segment at `position_ms`.
    pub fn stop(&mut self, wall_ms: i64, position_ms: f64) {
        let Some(anchor) = self.anchor.take() else { return };
        let Some(book) = self.book.clone() else { return };
        let slices = split(&book.book_key, &anchor, wall_ms, position_ms, &self.starts, &*self.cal);
        if !slices.is_empty() {
            self.books.insert(book.book_key.clone(), book);
        }
        for mut s in slices {
            if let Some(&mapped) = self.index_map.get(s.chapter_idx as usize) {
                s.chapter_idx = mapped;
            }
            self.merge(s);
        }
    }

    /// A save tick without an interruption: close what was counted and count on behind it. The new
    /// anchor moves on only by what was counted, so a late position report is made up later (up to
    /// `LAG_TOLERANCE_MS`).
    pub fn sample(&mut self, wall_ms: i64, position_ms: f64) {
        let Some(anchor) = self.anchor.clone() else { return };
        let (listened, content) = measure(&anchor, wall_ms, position_ms);
        self.stop(wall_ms, position_ms);
        self.anchor = Some(Anchor {
            wall_ms: (anchor.wall_ms + listened.round() as i64).max(wall_ms - LAG_TOLERANCE_MS as i64),
            position_ms: (anchor.position_ms + content).max(position_ms - LAG_TOLERANCE_MS * anchor.rate),
            rate: anchor.rate,
        });
    }

    /// A new speed from now on (what came before counts at the old one).
    pub fn change_rate(&mut self, wall_ms: i64, position_ms: f64, rate: f64) {
        if self.anchor.is_none() {
            return;
        }
        self.stop(wall_ms, position_ms);
        self.start(wall_ms, position_ms, rate);
    }

    fn merge(&mut self, s: Slice) {
        let key = (s.day.clone(), s.book_key.clone(), s.chapter_idx);
        match self.pending.get_mut(&key) {
            Some(p) => {
                p.listened_ms += s.listened_ms;
                p.content_ms += s.content_ms;
            }
            None => {
                self.pending.insert(key, s);
            }
        }
    }

    /// The current book (for "finished").
    pub fn book(&self) -> Option<&BookInfo> {
        self.book.as_ref()
    }

    /// Takes what is pending for writing.
    pub fn take(&mut self) -> (Vec<Slice>, Vec<BookInfo>) {
        let slices = std::mem::take(&mut self.pending).into_values().collect();
        let books = std::mem::take(&mut self.books).into_values().collect();
        (slices, books)
    }

    /// Listening time pending (tests).
    pub fn pending_ms(&self) -> i64 {
        self.pending.values().map(|s| s.listened_ms).sum()
    }
}

/// Local chapter index → index on the catalogue cut, through the chapter alignment (unaligned local
/// chapters count to the aligned chapter before them). Empty when nothing aligns.
pub fn catalogue_index_map(local_durations: &[u64], catalogue_durations: &[u64]) -> Vec<u32> {
    if local_durations.is_empty() || catalogue_durations.is_empty() {
        return Vec::new();
    }
    let alignment = super::canon::align(local_durations, catalogue_durations);
    if alignment.pairs.is_empty() {
        return Vec::new();
    }
    let mut map = vec![0u32; local_durations.len()];
    let mut last = alignment.pairs[0].1 as u32;
    let mut pairs = alignment.pairs.iter().peekable();
    for (i, slot) in map.iter_mut().enumerate() {
        while let Some(&&(a, b)) = pairs.peek() {
            if a <= i {
                if a == i {
                    last = b as u32;
                }
                pairs.next();
            } else {
                break;
            }
        }
        *slot = last;
    }
    map
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A calendar of fixed 24-hour days at UTC+1, or with one 23-hour day (spring forward).
    struct TestCal {
        /// Midnights (ms), ascending.
        midnights: Vec<i64>,
    }

    impl TestCal {
        fn utc_plus_one() -> TestCal {
            let first = 1_798_758_000_000; // 2027-01-01 00:00 at UTC+1
            TestCal { midnights: (0..40).map(|d| first + d * 86_400_000).collect() }
        }
    }

    impl Calendar for TestCal {
        fn day_key(&self, wall_ms: i64) -> String {
            let n = self.midnights.partition_point(|&m| m <= wall_ms);
            format!("day{n}")
        }
        fn next_day_start(&self, wall_ms: i64) -> i64 {
            self.midnights.iter().copied().find(|&m| m > wall_ms).unwrap_or(wall_ms + 86_400_000)
        }
    }

    const BOOK: &str = "catalog:w:de";

    fn anchor(wall_ms: i64, position_ms: f64, rate: f64) -> Anchor {
        Anchor { wall_ms, position_ms, rate }
    }

    #[test]
    fn listened_is_the_smaller_of_wall_clock_and_content_by_speed() {
        assert_eq!(measure(&anchor(0, 0.0, 1.5), 60_000, 90_000.0), (60_000.0, 90_000.0));
        // Buffering: content stands, nothing counts.
        assert_eq!(measure(&anchor(0, 0.0, 1.0), 60_000, 0.0), (0.0, 0.0));
        // A jump without a segment end: never more than the wall clock.
        assert_eq!(measure(&anchor(0, 0.0, 1.0), 10_000, 3_600_000.0), (10_000.0, 10_000.0));
        // Backwards and a clock that went back count nothing.
        assert_eq!(measure(&anchor(0, 50_000.0, 1.0), 10_000, 40_000.0), (0.0, 0.0));
        assert_eq!(measure(&anchor(10_000, 0.0, 1.0), 5_000, 1_000.0), (0.0, 0.0));
        // An invalid speed counts as 1.
        assert_eq!(measure(&anchor(0, 0.0, 0.0), 1_000, 1_000.0), (1_000.0, 1_000.0));
    }

    #[test]
    fn segments_split_at_chapter_starts_and_midnight() {
        let cal = TestCal::utc_plus_one();
        let midnight = cal.midnights[1];
        // 10 min before midnight to 10 min after, at 1×, over a chapter start 5 min before midnight.
        let a = anchor(midnight - 600_000, 1_000_000.0, 1.0);
        let starts = [0, 1_300_000];
        let s = split(BOOK, &a, midnight + 600_000, 2_200_000.0, &starts, &cal);
        let rows: Vec<(String, u32, i64, i64)> = s.iter().map(|s| (s.day.clone(), s.chapter_idx, s.listened_ms, s.content_ms)).collect();
        assert_eq!(rows, vec![("day1".into(), 0, 300_000, 300_000), ("day1".into(), 1, 300_000, 300_000), ("day2".into(), 1, 600_000, 600_000)]);
        // The pieces add up to the rounded total.
        assert_eq!(s.iter().map(|s| s.listened_ms).sum::<i64>(), 1_200_000);
    }

    #[test]
    fn speed_counts_wall_clock_and_rounding_is_over_sums() {
        let cal = TestCal::utc_plus_one();
        let t0 = cal.midnights[3] + 3_600_000;
        let a = anchor(t0, 0.0, 1.5);
        // 7 s wall clock at 1.5× over chapter starts at 1 ms steps.
        let starts: Vec<u64> = vec![0, 3_333, 6_667];
        let s = split(BOOK, &a, t0 + 7_000, 10_500.0, &starts, &cal);
        assert_eq!(s.iter().map(|s| s.listened_ms).sum::<i64>(), 7_000);
        assert_eq!(s.iter().map(|s| s.content_ms).sum::<i64>(), 10_500);
        assert_eq!(s.len(), 3);
    }

    #[test]
    fn the_recorder_counts_once_makes_up_lag_and_maps_chapters() {
        let cal = TestCal::utc_plus_one();
        let t0 = cal.midnights[5] + 1_000;
        let mut r = Recorder::new(Box::new(cal));
        r.set_book(Some(BookInfo { book_key: BOOK.into(), title: "W".into(), author: None, total_ms: 600_000 }), vec![0, 100_000, 200_000], vec![0, 0, 1]);
        r.start(t0, 50_000.0, 1.0);
        // A second start without a stop closes the running segment first (nothing doubles).
        r.start(t0 + 5_000, 55_000.0, 1.0);
        assert_eq!(r.pending_ms(), 5_000);
        // A sample whose position is 1 s late: the lag is made up by the next sample.
        r.sample(t0 + 10_000, 59_000.0);
        assert_eq!(r.pending_ms(), 9_000);
        r.sample(t0 + 15_000, 65_000.0);
        assert_eq!(r.pending_ms(), 15_000);
        // Over the start of local chapter 2 (counted as chapter 1 of the catalogue cut).
        r.stop(t0 + 15_000 + 150_000, 215_000.0);
        let (slices, books) = r.take();
        let by_chapter: Vec<(u32, i64)> = slices.iter().map(|s| (s.chapter_idx, s.listened_ms)).collect();
        assert_eq!(by_chapter, vec![(0, 150_000), (1, 15_000)]);
        assert_eq!(books.len(), 1);
        assert_eq!(r.pending_ms(), 0);
        // Without a book nothing runs.
        r.set_book(None, vec![], vec![]);
        r.start(t0, 0.0, 1.0);
        assert!(!r.running());
    }

    #[test]
    fn local_chapters_map_to_the_catalogue_cut() {
        // The local cut has an announcement of 20 s before the catalogue's three chapters.
        let local = [20_000, 300_000, 400_000, 500_000];
        let catalogue = [300_000, 400_000, 500_000];
        assert_eq!(catalogue_index_map(&local, &catalogue), vec![0, 0, 1, 2]);
        assert_eq!(catalogue_index_map(&catalogue, &catalogue), vec![0, 1, 2]);
        assert!(catalogue_index_map(&[1_000], &[]).is_empty());
    }

    #[test]
    fn the_local_calendar_finds_midnights_after_now() {
        let now = crate::user::now_ms();
        let next = LocalCalendar.next_day_start(now);
        assert!(next > now && next - now <= 25 * 3_600_000);
        assert_ne!(LocalCalendar.day_key(next - 1), LocalCalendar.day_key(next));
        assert_eq!(LocalCalendar.day_key(next).len(), 10);
    }
}
