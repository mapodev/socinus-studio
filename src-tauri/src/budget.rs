//! Performance budget suite (FEATURES D5/B03, milestone 0.7).
//!
//! Measures the backend part of every budgeted interaction against the real content package:
//! cold open of the content files (the app start path), the one full check of the open data package, first chapter, chapter switch, word study (G26, H430), word charts (G2316, H430) and
//! search. Each case runs a warm-up, then [`RUNS`] timed repetitions; the **median** is compared
//! with the limit. Limits derive from the D5 budgets for the whole interaction (the frontend has to
//! fit IPC and rendering into the same number), so the backend share is held well below them.
//!
//! Robustness: the limits hold for the test (debug) build as well as for release builds (SQLCipher
//! and the other dependencies are compiled with `opt-level = 2` in the dev profile, `Cargo.toml`;
//! only the thin glue of this crate runs unoptimised) and have a margin of 2.5–10× over the medians
//! measured on an M-series Mac. The cases run one at a time (a lock), and a case over its limit
//! is measured again after a pause, up to [`ATTEMPTS`] times, so a burst of other tests or builds
//! on the machine does not fail it; a real regression stays over the limit in every attempt.
//!
//! A slower or busy development machine (a debug build on a USB disk, other builds in parallel)
//! may set `SOZZINI_TIMING_SCALE` (a factor ≥ 1; `4` on a Windows PC with the build on a USB
//! disk) to widen these limits and the other timing assertions of the unit tests
//! ([`timing_scale`]). The release workflow never sets it, so the budgets stay as they are
//! wherever they are enforced.
//!
//! Every case prints one machine-readable line `BUDGET|<case>|<median ms>|<max ms>|<limit ms>`
//! that `npm run budget` (scripts/budget.mjs) turns into a table. Without a content package (no
//! key material) the suite is skipped.

use std::path::PathBuf;
use std::time::{Duration, Instant};

use crate::commands::context::heat_in;
use crate::commands::reader::load_chapter;
use crate::commands::search::{bible_search, strong_search, work_search, Alt, AltKind, Scope, SearchQuery, WorkFilter};
use crate::commands::wordstudy::chart::{word_chart_in, ChartDim};
use crate::commands::wordstudy::text::Lang;
use crate::commands::wordstudy::{lexicon_entry_in, word_concordance_in, word_study_in, word_works_in};
use crate::content::{locate_content_dir, ContentStore};

/// Timed repetitions per case (D5 asks for the median of 5).
pub const RUNS: usize = 5;
/// Measurements of a case before it counts as over budget.
pub const ATTEMPTS: usize = 6;

/// Budgets in milliseconds (D5: cold start 1.5 s, chapter switch 50 ms, word study 300 ms).
pub mod limits {
    /// Opening every content file (part of the 1.5 s cold start; the window, WebKit and the
    /// first chapter need the rest).
    pub const COLD_OPEN: f64 = 250.0;
    /// Full SHA-256 check of the open data package (about 156 MB), once after an install or
    /// update, on a background thread (ADR 0006); the open data views wait for it.
    pub const OPEN_DATA_CHECK: f64 = 1000.0;
    /// First chapter on a freshly opened store (cold statement and page cache).
    pub const FIRST_CHAPTER: f64 = 150.0;
    /// Chapter switch: chapter data + citation heat (D5: 50 ms). Unloaded medians are 8–20 ms in
    /// the debug test build and lower in release, which leaves IPC and rendering their share; the
    /// limit is the full budget so a machine busy with parallel builds does not fail the suite.
    pub const CHAPTER_SWITCH: f64 = 50.0;
    /// Word study, everything the panel loads on one click (D5: 300 ms).
    pub const WORD_STUDY: f64 = 300.0;
    /// One search page with statistics (Bible) or one page of work hits.
    pub const SEARCH: f64 = 150.0;
}

#[derive(Debug, Clone, Copy)]
pub struct Stats {
    pub median: Duration,
    pub max: Duration,
}

pub fn ms(d: Duration) -> f64 {
    d.as_secs_f64() * 1000.0
}

/// Median and maximum of `durations`.
pub fn stats(mut durations: Vec<Duration>) -> Stats {
    assert!(!durations.is_empty());
    durations.sort();
    Stats { median: durations[durations.len() / 2], max: *durations.last().unwrap() }
}

/// Median and maximum of `runs` timed calls of `f`, after one untimed warm-up call.
pub fn measure<T>(runs: usize, mut f: impl FnMut() -> T) -> Stats {
    std::hint::black_box(f());
    stats(
        (0..runs.max(1))
            .map(|_| {
                let t = Instant::now();
                std::hint::black_box(f());
                t.elapsed()
            })
            .collect(),
    )
}

/// Prints the report line and returns whether the median is within the limit.
pub fn report(case: &str, s: Stats, limit_ms: f64) -> bool {
    println!("BUDGET|{case}|{:.1}|{:.1}|{limit_ms:.0}", ms(s.median), ms(s.max));
    ms(s.median) <= limit_ms
}

/// Factor for the time limits of timing tests: `SOZZINI_TIMING_SCALE` (≥ 1; anything else, and
/// no value, is 1). Only for development machines that are slower than the budgets assume; CI
/// leaves it unset.
#[cfg(test)]
pub fn timing_scale() -> f64 {
    std::env::var("SOZZINI_TIMING_SCALE").ok().and_then(|v| v.trim().parse::<f64>().ok()).filter(|f| f.is_finite() && *f >= 1.0).unwrap_or(1.0)
}

pub fn content_dir() -> Option<PathBuf> {
    locate_content_dir(None)
}

#[cfg(all(test, has_material))]
mod tests {
    use super::*;
    use parking_lot::Mutex;

    /// One budget case at a time.
    static SERIAL: Mutex<()> = Mutex::new(());

    fn store() -> Option<ContentStore> {
        let dir = content_dir()?;
        Some(ContentStore::open(&dir).expect("open content package"))
    }

    fn term(w: &str) -> SearchQuery {
        SearchQuery { all: vec![vec![Alt { kind: AltKind::Term, text: w.into() }]], ..Default::default() }
    }

    /// Measures with `run` until the median is within `limit` (at most [`ATTEMPTS`] times, with a
    /// growing pause), reports the best attempt and fails if none was within the limit.
    fn check(case: &str, limit: f64, mut run: impl FnMut() -> Stats) {
        let _serial = SERIAL.lock();
        let limit = limit * timing_scale();
        let mut best: Option<Stats> = None;
        for attempt in 0..ATTEMPTS {
            if attempt > 0 {
                std::thread::sleep(Duration::from_millis(700 * attempt as u64));
            }
            let s = run();
            if best.is_none_or(|b| s.median < b.median) {
                best = Some(s);
            }
            if ms(s.median) <= limit {
                break;
            }
        }
        let best = best.unwrap();
        assert!(report(case, best, limit), "{case}: median {:.1} ms over budget {limit} ms in {ATTEMPTS} attempts", ms(best.median));
    }

    #[test]
    fn budget_cold_open() {
        let Some(dir) = content_dir() else { return };
        // The start path of the app (`lib.rs`): the open data package is not hashed here; a package
        // verified before is attached from the hash cache, a new one is verified in the background.
        check("cold open (all content files)", limits::COLD_OPEN, || measure(RUNS, || ContentStore::open_deferred(&dir).unwrap()));
    }

    /// The one full check of the open data package after an install or update (SHA-256 of the
    /// whole file), off the main thread; the app is usable meanwhile.
    #[test]
    fn budget_open_data_first_check() {
        let Some(dir) = content_dir() else { return };
        if !dir.join(crate::content::open::FILE).exists() {
            return;
        }
        check("open data first check (background, once per install)", limits::OPEN_DATA_CHECK, || {
            stats(
                (0..3)
                    .map(|_| {
                        let store = ContentStore::open_deferred(&dir).unwrap();
                        let t = Instant::now();
                        assert!(store.verify_open_data().unwrap(), "open data package refused");
                        t.elapsed()
                    })
                    .collect(),
            )
        });
    }

    #[test]
    fn budget_first_chapter() {
        let Some(dir) = content_dir() else { return };
        // A fresh store per run; only the chapter is timed (opening is its own case).
        check("first chapter (John 1, fresh store)", limits::FIRST_CHAPTER, || {
            stats(
                (0..=RUNS)
                    .map(|_| {
                        let store = ContentStore::open(&dir).unwrap();
                        let t = Instant::now();
                        load_chapter(&store, "LUT1912", 43, 1, Lang::De).unwrap();
                        heat_in(&store, "LUT1912", 43, 1).unwrap();
                        t.elapsed()
                    })
                    .skip(1)
                    .collect(),
            )
        });
    }

    #[test]
    fn budget_chapter_switch() {
        let Some(store) = store() else { return };
        // Walk through chapters like a reader does (each one different, so no result is reused).
        for (version, book, from, lang) in [("LUT1912", 19, 100, Lang::De), ("KJV", 40, 1, Lang::En), ("BSB", 45, 1, Lang::En)] {
            let mut ch = from;
            check(&format!("chapter switch {version} book {book}"), limits::CHAPTER_SWITCH, || {
                measure(RUNS * 2, || {
                    ch = if ch >= from + 14 { from + 1 } else { ch + 1 };
                    load_chapter(&store, version, book, ch, lang).unwrap();
                    heat_in(&store, version, book, ch).unwrap()
                })
            });
        }
        // The longest chapter (Psalm 119, 176 verses) still switches within budget.
        check("chapter switch Psalm 119", limits::CHAPTER_SWITCH, || {
            measure(RUNS, || {
                load_chapter(&store, "LUT1912", 19, 119, Lang::De).unwrap();
                heat_in(&store, "LUT1912", 19, 119).unwrap()
            })
        });
    }

    /// Everything the word-study panel requests on one click.
    fn word_study_click(store: &ContentStore, testament: &str, number: i64) {
        lexicon_entry_in(store, testament, number, Lang::De).unwrap();
        word_study_in(store, testament, number).unwrap();
        word_concordance_in(store, testament, number, "LUT1912", None, None, None, 0, 100).unwrap();
        word_works_in(store, testament, number, "de").unwrap();
    }

    #[test]
    fn budget_word_study() {
        let Some(dir) = content_dir() else { return };
        let store = ContentStore::open(&dir).unwrap();
        for (t, n, label) in [("NT", 26, "G26"), ("OT", 430, "H430")] {
            // The first click after the start (fresh store: nothing cached yet) counts, too.
            check(&format!("word study {label} (first click)"), limits::WORD_STUDY, || {
                stats(
                    (0..3)
                        .map(|_| {
                            let fresh = ContentStore::open(&dir).unwrap();
                            let t0 = Instant::now();
                            word_study_click(&fresh, t, n);
                            t0.elapsed()
                        })
                        .collect(),
                )
            });
            check(&format!("word study {label}"), limits::WORD_STUDY, || measure(RUNS, || word_study_click(&store, t, n)));
        }
    }

    /// Meaning chart of the most frequent words (θεός, אֱלֹהִים) in every dimension; the rendering
    /// chart reads every verse of the edition and is the slowest. Each switch of the segmented
    /// control is one request, so each counts against the word-study budget on its own.
    #[test]
    fn budget_word_charts() {
        let Some(dir) = content_dir() else { return };
        let store = ContentStore::open(&dir).unwrap();
        for (t, n, label) in [("NT", 2316, "G2316"), ("OT", 430, "H430")] {
            let cases: [(&str, ChartDim, Option<&str>, Option<&str>); 4] = [
                ("meaning", ChartDim::Sense, None, None),
                ("translation LUT1912", ChartDim::Rendering, Some("LUT1912"), None),
                ("form", ChartDim::Form, None, Some("case")),
                ("corpus", ChartDim::Corpus, None, None),
            ];
            for (name, dim, version, sub) in cases {
                check(&format!("word chart {label} {name}"), limits::WORD_STUDY, || {
                    measure(RUNS, || {
                        word_chart_in(&store, t, n, dim, Lang::De, version, sub).unwrap();
                    })
                });
            }
        }
    }

    #[test]
    fn budget_search() {
        let Some(dir) = content_dir() else { return };
        let store = ContentStore::open(&dir).unwrap();
        check("search Bible LUT1912 \"Liebe\" (first query)", limits::SEARCH, || {
            stats(
                (0..3)
                    .map(|_| {
                        let fresh = ContentStore::open(&dir).unwrap();
                        let t = Instant::now();
                        bible_search(&fresh, "LUT1912", &term("Liebe"), &Scope::default(), 0, 50, true).unwrap();
                        t.elapsed()
                    })
                    .collect(),
            )
        });
        check("search Bible KJV \"the\" (very common)", limits::SEARCH, || {
            measure(RUNS, || bible_search(&store, "KJV", &term("the"), &Scope::default(), 0, 50, true).unwrap())
        });
        check("search Strong H430 KJV", limits::SEARCH, || {
            measure(RUNS, || strong_search(&store, "KJV", "OT", 430, &Scope::default(), 0, 50, true).unwrap())
        });
        let f = WorkFilter { lang: Some("de".into()), ..Default::default() };
        check("search works DE \"Rechtfertigung\"", limits::SEARCH, || {
            measure(RUNS, || work_search(&store, &term("Rechtfertigung"), &f, 0, 50).unwrap())
        });
    }

    #[test]
    fn stats_take_the_median() {
        let d = |v: u64| Duration::from_millis(v);
        let s = stats(vec![d(9), d(1), d(5), d(100), d(3)]);
        assert_eq!((s.median, s.max), (d(5), d(100)));
    }
}
