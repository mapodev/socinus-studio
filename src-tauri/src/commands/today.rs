//! "Today" card of the start page (FEATURES L03, B19): a verse of the day and one short Socinian
//! excerpt of the day, both chosen deterministically from the date.
//!
//! The verse comes from a curated list and is read in a free edition. The excerpt is a work
//! passage that cites the verse (reference index, DE/EN); for languages without a reference index,
//! or when no passage cites the verse, it is a short paragraph of the day from a work in that
//! language. Content protection: exactly one excerpt per call, at most `EXCERPT_MAX` UTF-16 units
//! (≤ 300 characters), counted against the read throttle (`ReadKind::Excerpt`).

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use tauri::State;

use crate::commands::bible::{is_free_bible, locate_version};
use crate::commands::guide::{make_excerpt, verses_in};
use crate::commands::library::REF_MIN_CONFIDENCE;
use crate::commands::blocking;
use crate::content::{ContentError, ContentStore, Db, Result};
use crate::guard::{self, ReadKind};
use crate::AppState;

/// Maximum length of the excerpt of the day (UTF-16 units, so also ≤ 300 characters).
pub const EXCERPT_MAX: usize = 300;
/// A cited paragraph must have at least this much text to make a readable excerpt.
const MIN_BLOCK_CHARS: i64 = 100;
/// Paragraphs of the day (fallback) are short enough to be shown whole.
const DAY_PARAGRAPH_CHARS: (i64, i64) = (160, 300);

/// Verses of the day (canon IDs, book·1 000 000 + chapter·1000 + verse). Psalms only where the
/// numbering is the same in all editions. Order is canonical; the day picks with a stride.
pub const VERSES: &[i64] = &[
    5006004, 5006005, 6001009, 19023001, 19103002, 19119105, 20003005, 23040031, 23045022, 24029013, 33006008,
    40005008, 40005009, 40006033, 40007012, 40011028, 40022037, 41010018, 41012029, 41012030, 42006036, 43003016,
    43005024, 43008032, 43013034, 43014006, 43014028, 43015013, 43017003, 43020017, 43020031, 44002036, 44017031,
    45005008, 45008028, 45010009, 45012002, 45012021, 46008006, 46013004, 46013013, 47005017, 48005022, 49002008,
    49004006, 49004032, 50004006, 50004013, 51003017, 54002005, 55001007, 58011001, 59001017, 59001022, 60005007,
    62004008, 62004016, 62004019, 66021004,
];
/// Step through `VERSES` so that consecutive days are not neighbouring verses (coprime to the length).
const STRIDE: i64 = 7;

/// Default free edition per language.
pub fn default_version(lang: &str) -> &'static str {
    match lang {
        "en" => "BSB",
        "pl" => "PLBG",
        _ => "LUT1912",
    }
}

/// Days since 1970-01-01 for a date "YYYY-MM-DD" (proleptic Gregorian calendar).
pub fn day_number(date: &str) -> Option<i64> {
    let mut parts = date.trim().splitn(3, '-');
    let y: i64 = parts.next()?.parse().ok()?;
    let m: i64 = parts.next()?.parse().ok()?;
    let d: i64 = parts.next()?.parse().ok()?;
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) || !(1..=9999).contains(&y) {
        return None;
    }
    // Howard Hinnant's days_from_civil.
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some(era * 146_097 + doe - 719_468)
}

/// Verse of the day for a day number.
pub fn verse_for_day(day: i64) -> i64 {
    let n = VERSES.len() as i64;
    VERSES[(day * STRIDE).rem_euclid(n) as usize]
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TodayVerse {
    pub canon_id: i64,
    pub book: i64,
    pub chapter: i64,
    pub verse: i64,
    pub version: String,
    pub text: String,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TodayExcerpt {
    pub work_id: i64,
    pub work_title: String,
    pub work_author: Option<String>,
    pub work_lang: String,
    pub section_id: i64,
    pub section_title: String,
    pub block_id: i64,
    pub text: String,
    pub cut_start: bool,
    pub cut_end: bool,
    /// The excerpt cites the verse of the day (otherwise it is the paragraph of the day).
    pub cites_verse: bool,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Today {
    pub day: i64,
    pub verse: Option<TodayVerse>,
    pub excerpt: Option<TodayExcerpt>,
    /// Why the excerpt is missing although the day has one: the guard's message (`[read-pause:…]`
    /// and the like). The free verse of the day is shown regardless.
    pub excerpt_pause: Option<String>,
}

struct BlockHit {
    work_id: i64,
    work_title: String,
    work_author: Option<String>,
    work_lang: String,
    section_id: i64,
    section_title: String,
    block_id: i64,
    json: String,
    start: i64,
    end: i64,
}

fn block_text(json: &str) -> String {
    serde_json::from_str::<serde_json::Value>(json)
        .ok()
        .and_then(|v| v.get("text").and_then(|t| t.as_str()).map(str::to_string))
        .unwrap_or_default()
}

/// Work paragraphs in `lang` that cite exactly `canon_id` (ordered by reference id).
fn citing_blocks(c: &Connection, canon_id: i64, lang: &str) -> Result<Vec<BlockHit>> {
    let mut stmt = c.prepare_cached(
        "SELECT w.id, w.title, w.author, w.lang, s.id, s.title, b.id, b.json, r.char_start, r.char_end
           FROM ref_verse v
           JOIN ref r ON r.id = v.ref_id
           JOIN block b ON r.host_kind = 'block' AND b.id = r.host_id
           JOIN section s ON s.id = b.section_id
           JOIN work w ON w.id = r.work_id
          WHERE v.canon_id = ?1 AND v.lang = ?2 AND v.source = 'work' AND v.exact = 1
            AND r.confidence >= ?3 AND b.type = 'p' AND length(json_extract(b.json, '$.text')) >= ?4
          ORDER BY r.id",
    )?;
    let rows = stmt.query_map(params![canon_id, lang, REF_MIN_CONFIDENCE, MIN_BLOCK_CHARS], |r| {
        Ok(BlockHit {
            work_id: r.get(0)?,
            work_title: r.get(1)?,
            work_author: r.get(2)?,
            work_lang: r.get(3)?,
            section_id: r.get(4)?,
            section_title: r.get::<_, Option<String>>(5)?.unwrap_or_default(),
            block_id: r.get(6)?,
            json: r.get(7)?,
            start: r.get(8)?,
            end: r.get(9)?,
        })
    })?;
    Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
}

/// The short paragraph of the day from a finished work in `lang`.
fn paragraph_of_day(c: &Connection, lang: &str, day: i64) -> Result<Option<BlockHit>> {
    const FILTER: &str = "FROM block b JOIN section s ON s.id = b.section_id JOIN work w ON w.id = s.work_id
         WHERE w.lang = ?1 AND w.status = 'fertig' AND b.type = 'p'
           AND length(json_extract(b.json, '$.text')) BETWEEN ?2 AND ?3
           AND unicode(json_extract(b.json, '$.text')) NOT BETWEEN 48 AND 57
           AND substr(json_extract(b.json, '$.text'), -1) IN ('.', '!', '?')";
    let (lo, hi) = DAY_PARAGRAPH_CHARS;
    let n: i64 = c.query_row(&format!("SELECT count(*) {FILTER}"), params![lang, lo, hi], |r| r.get(0))?;
    if n == 0 {
        return Ok(None);
    }
    let offset = (day * 7919).rem_euclid(n);
    let sql = format!("SELECT w.id, w.title, w.author, w.lang, s.id, s.title, b.id, b.json {FILTER} ORDER BY b.id LIMIT 1 OFFSET ?4");
    Ok(c
        .query_row(&sql, params![lang, lo, hi, offset], |r| {
            Ok(BlockHit {
                work_id: r.get(0)?,
                work_title: r.get(1)?,
                work_author: r.get(2)?,
                work_lang: r.get(3)?,
                section_id: r.get(4)?,
                section_title: r.get::<_, Option<String>>(5)?.unwrap_or_default(),
                block_id: r.get(6)?,
                json: r.get(7)?,
                start: 0,
                end: 0,
            })
        })
        .optional()?)
}

fn is_sentence_end(u: u16) -> bool {
    matches!(char::from_u32(u as u32), Some('.' | '!' | '?' | ';'))
}

fn is_space16(u: u16) -> bool {
    char::from_u32(u as u32).is_some_and(char::is_whitespace)
}

/// Moves the edges of a cut excerpt to sentence boundaries outside the highlight, so the card
/// reads as whole sentences. Returns (text, cut_start, cut_end).
pub fn snap_to_sentences(text: &str, hl_start: usize, hl_end: usize, cut_start: bool, cut_end: bool) -> (String, bool, bool) {
    let u: Vec<u16> = text.encode_utf16().collect();
    let (mut s, mut e) = (0, u.len());
    let (mut cs, mut ce) = (cut_start, cut_end);
    if cut_start {
        // First "x. Y" boundary before the highlight, within the first two thirds.
        let limit = hl_start.min(u.len() * 2 / 3);
        if let Some(i) = (0..limit.saturating_sub(1)).find(|&i| is_sentence_end(u[i]) && is_space16(u[i + 1])) {
            s = i + 2;
            cs = false;
        }
    }
    if cut_end {
        // Last sentence end after the highlight, within the last two thirds.
        let from = hl_end.max(u.len() / 3).max(s);
        if let Some(i) = (from..u.len()).rev().find(|&i| is_sentence_end(u[i]) && u.get(i + 1).is_none_or(|&n| is_space16(n))) {
            e = i + 1;
            ce = false;
        }
    }
    (String::from_utf16_lossy(&u[s..e]).trim().to_string(), cs, ce)
}

fn excerpt_of(hit: BlockHit, cites_verse: bool) -> TodayExcerpt {
    let text = block_text(&hit.json);
    let ex = make_excerpt(&text, hit.start.max(0) as usize, hit.end.max(0) as usize, EXCERPT_MAX);
    let (text, cut_start, cut_end) =
        snap_to_sentences(&ex.text, ex.highlight_start as usize, ex.highlight_end as usize, ex.cut_start, ex.cut_end);
    TodayExcerpt {
        work_id: hit.work_id,
        work_title: hit.work_title,
        work_author: hit.work_author,
        work_lang: hit.work_lang,
        section_id: hit.section_id,
        section_title: hit.section_title,
        block_id: hit.block_id,
        text,
        cut_start,
        cut_end,
        cites_verse,
    }
}

/// Verse and excerpt of the day for `date` ("YYYY-MM-DD", local date of the user) in UI language
/// `lang`; `version` is the preferred free edition (an edition that cannot be shown falls back to the default).
pub fn today_in(store: &ContentStore, date: &str, lang: &str, version: Option<&str>) -> Result<Today> {
    let day = day_number(date).ok_or_else(|| ContentError::Other(format!("invalid date: {date}")))?;
    let canon_id = verse_for_day(day);
    let version = version
        .filter(|v| is_free_bible(v))
        .unwrap_or_else(|| default_version(lang));
    let read = |code: &str| store.with(locate_version(code), |c| verses_in(c, code, canon_id, canon_id, 1));
    let (code, verses) = match read(version) {
        Ok(v) if !v.is_empty() => (version, v),
        _ => (default_version(lang), read(default_version(lang)).unwrap_or_default()),
    };
    let verse = verses.into_iter().next().map(|v| TodayVerse {
        canon_id,
        book: v.book,
        chapter: v.chapter,
        verse: v.verse,
        version: code.to_string(),
        text: v.text,
    });

    let hit = store.with(Db::Library, |c| {
        let cited = citing_blocks(c, canon_id, lang)?;
        if !cited.is_empty() {
            let i = (day * 13).rem_euclid(cited.len() as i64) as usize;
            return Ok(cited.into_iter().nth(i).map(|h| (h, true)));
        }
        Ok(paragraph_of_day(c, lang, day)?.map(|h| (h, false)))
    })?;
    // The excerpt is charged once per hour (the start page asks again on every visit and shows the
    // same deterministic excerpt); a used-up budget or a locked guard drops the excerpt only, never
    // the free verse.
    let (excerpt, excerpt_pause) = match hit {
        Some((h, cites)) => match guard::check_read_seen(ReadKind::Excerpt, &[format!("today\u{1f}{}", h.block_id)]) {
            Ok(()) => (Some(excerpt_of(h, cites)), None),
            Err(e) => (None, Some(e.to_string())),
        },
        None => (None, None),
    };
    Ok(Today { day, verse, excerpt, excerpt_pause })
}

#[tauri::command]
pub async fn today(state: State<'_, AppState>, date: String, lang: String, version: Option<String>) -> Result<Today> {
    let store = state.store()?;
    blocking(move || today_in(&store, &date, &lang, version.as_deref())).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gcd(a: i64, b: i64) -> i64 {
        if b == 0 { a } else { gcd(b, a % b) }
    }

    #[test]
    fn day_numbers() {
        assert_eq!(day_number("1970-01-01"), Some(0));
        assert_eq!(day_number("2000-03-01"), Some(11_017));
        assert_eq!(day_number("2026-12-07"), Some(20_794));
        assert_eq!(day_number(" 2024-02-29 "), Some(19_782));
        assert_eq!(day_number("2026-13-01"), None);
        assert_eq!(day_number("2026-12"), None);
        assert_eq!(day_number("abc"), None);
    }

    #[test]
    fn verse_rotation_is_deterministic_and_covers_the_list() {
        assert_eq!(gcd(STRIDE, VERSES.len() as i64), 1, "stride must be coprime to the list length");
        assert_eq!(verse_for_day(20_794), verse_for_day(20_794));
        assert_ne!(verse_for_day(20_794), verse_for_day(20_795));
        let mut seen: Vec<i64> = (0..VERSES.len() as i64).map(verse_for_day).collect();
        seen.sort_unstable();
        seen.dedup();
        assert_eq!(seen.len(), VERSES.len());
        // Negative days (before 1970) work too.
        assert!(VERSES.contains(&verse_for_day(-5)));
    }

    #[test]
    fn verse_ids_are_well_formed() {
        for &id in VERSES {
            let (book, chapter, verse) = (id / 1_000_000, (id / 1000) % 1000, id % 1000);
            assert!((1..=66).contains(&book) && chapter >= 1 && verse >= 1, "{id}");
        }
    }

    #[test]
    fn default_versions() {
        assert_eq!(default_version("de"), "LUT1912");
        assert_eq!(default_version("en"), "BSB");
        assert_eq!(default_version("pl"), "PLBG");
        assert_eq!(default_version("xx"), "LUT1912");
    }

    #[test]
    fn snaps_cut_excerpts_to_whole_sentences() {
        let text = "end of one. The cited sentence [Ps 1,1] goes here. And a tail that";
        let hl = text.find('[').unwrap();
        let (t, cs, ce) = snap_to_sentences(text, hl, hl + 8, true, true);
        assert_eq!(t, "The cited sentence [Ps 1,1] goes here.");
        assert!(!cs && !ce);
        // Uncut excerpts stay as they are.
        assert_eq!(snap_to_sentences(text, hl, hl + 8, false, false).0, text);
        // No boundary before the highlight: keep the cut start.
        let (t, cs, _) = snap_to_sentences("word word [x] more. Rest", 10, 13, true, false);
        assert!(cs && t.starts_with("word"));
    }

    #[cfg(has_material)]
    #[test]
    fn today_reads_verse_and_short_excerpt_from_the_package() {
        let Some(dir) = crate::content::locate_content_dir(None) else {
            eprintln!("no content package, skipped");
            return;
        };
        let store = ContentStore::open(&dir).expect("open package");
        for (lang, version) in [("de", "LUT1912"), ("en", "BSB"), ("pl", "PLBG")] {
            let a = today_in(&store, "2026-12-07", lang, None).expect("today");
            let b = today_in(&store, "2026-12-07", lang, None).expect("today again");
            let verse = a.verse.as_ref().expect("verse of the day");
            assert_eq!(verse.version, version);
            assert_eq!(verse.canon_id, verse_for_day(a.day));
            assert!(!verse.text.is_empty());
            let ex = a.excerpt.as_ref().expect("excerpt of the day");
            assert!(ex.text.encode_utf16().count() <= EXCERPT_MAX, "{lang}: {}", ex.text);
            assert!(ex.text.chars().count() <= 300);
            assert_eq!(ex.work_lang, lang);
            assert_eq!(b.excerpt.as_ref().map(|e| e.block_id), Some(ex.block_id), "deterministic");
        }
        // DE and EN have a reference index: on most days the excerpt cites the verse.
        let cited = (0..10).filter(|d| {
            let date = format!("2026-12-{:02}", d + 1);
            today_in(&store, &date, "de", None).unwrap().excerpt.is_some_and(|e| e.cites_verse)
        });
        assert!(cited.count() >= 5);
        // Protected editions are never used for the verse.
        let t = today_in(&store, "2026-12-07", "de", Some("RNT1630")).unwrap();
        assert_eq!(t.verse.unwrap().version, "LUT1912");
        assert!(today_in(&store, "07.12.2026", "de", None).is_err());
    }

    /// The same excerpt costs one unit per hour, and a locked guard keeps the verse of the day.
    #[cfg(has_material)]
    #[test]
    fn exhausted_or_locked_guard_keeps_the_verse() {
        let Some(dir) = crate::content::locate_content_dir(None) else { return };
        let store = ContentStore::open(&dir).expect("open package");
        let before = guard::read_units_recorded(ReadKind::Excerpt);
        let first = today_in(&store, "2026-12-08", "de", None).unwrap();
        assert!(first.excerpt.is_some() && first.excerpt_pause.is_none());
        today_in(&store, "2026-12-08", "de", None).unwrap();
        assert_eq!(guard::read_units_recorded(ReadKind::Excerpt), before + 1, "the same excerpt was charged twice");

        guard::block_for_test(vec!["debugger".into()]);
        let t = today_in(&store, "2026-12-09", "de", None).expect("the verse survives a locked guard");
        guard::block_for_test(Vec::new());
        assert!(t.verse.is_some_and(|v| !v.text.is_empty()));
        assert!(t.excerpt.is_none());
        assert!(t.excerpt_pause.is_some_and(|m| m.starts_with('[')), "the pause names its reason");
    }
}
