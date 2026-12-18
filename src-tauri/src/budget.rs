//! Performance budget suite (FEATURES D5/B03, milestone 0.7; perf gate C3).
//!
//! Measures the backend part of every budgeted interaction against the real content package:
//! cold open of the content files (the app start path), the one full check of the open data
//! package, first chapter, chapter switch, cross-reference lookup, opening a library paragraph,
//! word study (G26, H430), word charts (G2316, H430) and search; and, on a fixture that needs no
//! content, the search over 20 imported books (`modules/tests_index.rs`). Each case runs a warm-up,
//! then [`RUNS`] timed repetitions; the **median** is compared with the limit. Limits derive from
//! the D5 budgets for the whole interaction (the frontend has to fit IPC and rendering into the
//! same number), so the backend share is held well below them.
//!
//! Robustness: the limits hold for the test (debug) build as well as for release builds (SQLCipher
//! and the other dependencies are compiled with `opt-level = 2` in the dev profile, `Cargo.toml`;
//! only the thin glue of this crate runs unoptimised) and have a margin of 2.5–10× over the medians
//! measured on an M-series Mac. The cases run one at a time (a lock), and a case over its limit
//! is measured again after a pause, up to [`ATTEMPTS`] times, so a burst of other tests or builds
//! on the machine does not fail it; a real regression stays over the limit in every attempt.
//!
//! Every limit is multiplied by `SOZZINI_TIMING_SCALE` ([`timing_scale`], a factor ≥ 1), as are the
//! other timing assertions of the unit tests. The perf gate of the release build
//! (`scripts/release/perf.mjs`, docs/RELEASE.md "Performance budgets") runs the `budget_*` tests
//! alone with `--test-threads=1` and the scale of the runner's OS (`PERF_SCALES` there, the one
//! place the factors live); the normal test runs skip `budget_*` and use the load-tolerant scale.
//! A slower or busy development machine may set the variable too (`4` on a Windows PC with the
//! build on a USB disk).
//!
//! Every case prints one machine-readable line
//! `BUDGET|<case>|<median ms>|<max ms>|<limit ms>|<runs>|<budget ms>` (limit = budget × scale) that
//! the perf gate turns into its JSON report and `npm run budget` (scripts/budget.mjs) into a
//! table. Without a content package (no key material) the content cases are skipped.

use std::path::PathBuf;
use std::time::{Duration, Instant};

use crate::commands::context::heat_in;
use crate::commands::library::{list_works_in, work_section_in, work_toc_in};
use crate::commands::reader::{load_chapter, load_crossrefs};
use crate::commands::search::{bible_search, strong_search, work_search, Alt, AltKind, Scope, SearchQuery, WorkFilter};
use crate::commands::wordstudy::chart::{word_chart_in, ChartDim};
use crate::commands::wordstudy::text::Lang;
use crate::commands::wordstudy::{lexicon_entry_in, word_concordance_in, word_study_in, word_works_in};
use crate::content::{locate_content_dir, ContentStore, Db};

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
    /// Cross references of one verse with their previews and localised anchors (the reader's
    /// cross-reference popover; one click, so half the chapter-switch budget plus rendering
    /// headroom).
    pub const CROSS_REFERENCES: f64 = 100.0;
    /// Opening a library paragraph: the section around a block (search hit, reference index,
    /// citation) with its footnotes and glossary.
    pub const LIBRARY_PARAGRAPH: f64 = 150.0;
    /// One search over 20 imported books plus their reverse reference index (PLAN F18).
    pub const MODULE_SEARCH: f64 = 300.0;
}

#[derive(Debug, Clone, Copy)]
pub struct Stats {
    pub median: Duration,
    pub max: Duration,
    /// Timed runs the median was taken of.
    pub runs: usize,
}

pub fn ms(d: Duration) -> f64 {
    d.as_secs_f64() * 1000.0
}

/// Median (the upper middle for an even count) and maximum of `durations`.
pub fn stats(mut durations: Vec<Duration>) -> Stats {
    assert!(!durations.is_empty());
    durations.sort();
    Stats { median: durations[durations.len() / 2], max: *durations.last().unwrap(), runs: durations.len() }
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

/// The report line of one case: `BUDGET|case|median|max|limit|runs|budget` (milliseconds; the
/// limit is the budget times the timing scale). `|` in a case name would break the format.
pub fn budget_line(case: &str, s: Stats, budget_ms: f64, scale: f64) -> String {
    let case = case.replace('|', "/");
    format!("BUDGET|{case}|{:.1}|{:.1}|{:.1}|{}|{budget_ms:.1}", ms(s.median), ms(s.max), budget_ms * scale, s.runs)
}

/// Prints the report line and returns whether the median is within budget × scale.
pub fn report(case: &str, s: Stats, budget_ms: f64, scale: f64) -> bool {
    println!("{}", budget_line(case, s, budget_ms, scale));
    ms(s.median) <= budget_ms * scale
}

/// A timing scale from the text of `SOZZINI_TIMING_SCALE`: a finite number ≥ 1; anything else,
/// and no value, is 1.
pub fn parse_scale(raw: Option<&str>) -> f64 {
    raw.and_then(|v| v.trim().parse::<f64>().ok()).filter(|f| f.is_finite() && *f >= 1.0).unwrap_or(1.0)
}

/// Factor for the time limits of timing tests: `SOZZINI_TIMING_SCALE` ([`parse_scale`]). The perf
/// gate sets the factor of the runner's OS, the normal test runs of a release a load-tolerant one.
pub fn timing_scale() -> f64 {
    parse_scale(std::env::var("SOZZINI_TIMING_SCALE").ok().as_deref())
}

/// `d` × [`timing_scale`]: the bound of every test that waits on the wall clock (a thread, a
/// socket, a deadline of the code under test, "is fast"), so a slow or busy runner fails none of
/// them. A bound that must stay below a fixed time of the code under test cannot be scaled: such a
/// test checks an observable outcome instead (e.g. `windows::tests::write_timer_…`).
pub fn scaled(d: Duration) -> Duration {
    d.mul_f64(timing_scale())
}

/// One budget case at a time, in the whole test binary.
static SERIAL: parking_lot::Mutex<()> = parking_lot::Mutex::new(());

/// Measures with `run` until the median is within `budget` × [`timing_scale`] (at most
/// [`ATTEMPTS`] times, with a growing pause), reports the best attempt and fails if none was
/// within the limit. Cases elsewhere in the crate use it too; their test names start with
/// `budget_` so the perf gate picks them up and the normal runs skip them.
pub fn check(case: &str, budget: f64, mut run: impl FnMut() -> Stats) {
    let _serial = SERIAL.lock();
    let scale = timing_scale();
    let limit = budget * scale;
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
    assert!(report(case, best, budget, scale), "{case}: median {:.1} ms over budget {limit:.1} ms in {ATTEMPTS} attempts", ms(best.median));
}

pub fn content_dir() -> Option<PathBuf> {
    locate_content_dir(None)
}

#[cfg(all(test, has_material))]
mod tests {
    use super::*;

    fn store() -> Option<ContentStore> {
        let dir = content_dir()?;
        Some(ContentStore::open(&dir).expect("open content package"))
    }

    fn term(w: &str) -> SearchQuery {
        SearchQuery { all: vec![vec![Alt { kind: AltKind::Term, text: w.into() }]], ..Default::default() }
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

    /// The reader's cross-reference popover: every cross reference of a verse with its preview
    /// and the anchor words in the reader's edition (`load_crossrefs`).
    #[test]
    fn budget_cross_references() {
        let Some(store) = store() else { return };
        for (label, canon, version, lang) in [("John 3:16 LUT1912", 43003016, "LUT1912", "de"), ("Psalm 23:1 ELB1905", 19023001, "ELB1905", "de"), ("Romans 8:28 KJV", 45008028, "KJV", "en")] {
            assert!(!load_crossrefs(&store, canon, version, lang).unwrap().is_empty(), "{label}: no cross references");
            check(&format!("cross references {label}"), limits::CROSS_REFERENCES, || measure(RUNS, || load_crossrefs(&store, canon, version, lang).unwrap()));
        }
    }

    /// Opening a paragraph of a work: the section around a block (as a search hit, the reference
    /// index or a citation opens it), and paging through the sections of a commentary. The read
    /// throttle charges a section once per hour, so the repetitions cost nothing.
    #[test]
    fn budget_library_paragraph_open() {
        let Some(store) = store() else { return };
        if !content_dir().is_some_and(|d| d.join("library.szdb").exists()) {
            return;
        }
        let (work_id, block_id): (i64, i64) = store
            .with(Db::Library, |c| {
                Ok(c.query_row(
                    "SELECT r.work_id, r.host_id FROM ref r WHERE r.host_kind = 'block' AND r.canon_from = 43001001 ORDER BY r.id LIMIT 1",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?)
            })
            .unwrap();
        check("library paragraph (block citing John 1:1)", limits::LIBRARY_PARAGRAPH, || measure(RUNS, || work_section_in(&store, work_id, None, Some(block_id)).unwrap()));
        let works = list_works_in(&store).unwrap();
        let work = works.iter().find(|w| w.slug == "1-johannes-kommentar" && w.lang == "de").expect("1-johannes-kommentar (de)");
        let sections: Vec<i64> = work_toc_in(&store, work.id).unwrap().sections.iter().take(12).map(|s| s.id).collect();
        let mut i = 0;
        check("library section switch 1-johannes-kommentar", limits::LIBRARY_PARAGRAPH, || {
            measure(RUNS * 2, || {
                i = (i + 1) % sections.len();
                work_section_in(&store, work.id, Some(sections[i]), None).unwrap()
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
}

/// The helpers of the report; they need no content package.
mod helper_tests {
    use super::*;

    fn d(v: u64) -> Duration {
        Duration::from_millis(v)
    }

    #[test]
    fn stats_take_the_median() {
        let s = stats(vec![d(9), d(1), d(5), d(100), d(3)]);
        assert_eq!((s.median, s.max, s.runs), (d(5), d(100), 5));
        // One slow run does not move the median.
        let s = stats(vec![d(4), d(5), d(6), d(5000), d(5)]);
        assert_eq!(s.median, d(5));
        // Even count: the upper middle.
        assert_eq!(stats(vec![d(1), d(2), d(3), d(4)]).median, d(3));
    }

    #[test]
    fn measure_warms_up_once_and_times_the_runs() {
        let mut calls = 0;
        let s = measure(5, || calls += 1);
        assert_eq!((calls, s.runs), (6, 5));
        assert_eq!(measure(0, || ()).runs, 1);
    }

    #[test]
    fn report_line_has_the_machine_readable_format() {
        let s = Stats { median: d(12), max: d(30), runs: 5 };
        assert_eq!(budget_line("chapter switch", s, 50.0, 1.5), "BUDGET|chapter switch|12.0|30.0|75.0|5|50.0");
        assert_eq!(budget_line("a|b", s, 50.0, 1.0), "BUDGET|a/b|12.0|30.0|50.0|5|50.0");
        assert!(report("within", s, 12.0, 1.0));
        assert!(!report("over", s, 10.0, 1.1));
        assert!(report("scaled", s, 10.0, 1.2));
    }

    #[test]
    fn scale_is_a_finite_factor_of_at_least_one() {
        assert_eq!(parse_scale(None), 1.0);
        assert_eq!(parse_scale(Some(" 2.5 ")), 2.5);
        assert_eq!(parse_scale(Some("4")), 4.0);
        for bad in ["", "0.5", "-3", "abc", "NaN", "inf"] {
            assert_eq!(parse_scale(Some(bad)), 1.0, "{bad}");
        }
    }
}
