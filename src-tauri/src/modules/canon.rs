//! Book numbers of the module formats → our book ids (1–66 Protestant order, 67–86 outside the
//! 66-book canon), canon IDs, and versification mapping of imported Bibles onto KJV versification
//! (canon IDs `book·10⁶ + chapter·10³ + verse`).
//!
//! Mapping rules (after ADR 0038 no. 6 and ADR 0043 no. 7 of Socinus Bible, extended):
//! 1. A chapter of books 1–66 whose highest verse equals the KJV count maps 1:1.
//! 2. Otherwise, if a reference edition of the content package (Luther 1912, Elberfelder 1905,
//!    Biblia Gdańska: Hebrew/German numbering with psalm titles as verse 1, Mal 3 with 24 verses …)
//!    has the same highest verse in that chapter, the reference edition's checked `verse_map`
//!    rows are copied. For the Psalms this requires the whole psalter to follow the reference
//!    numbering (at least 140 matching psalms and 20 more than KJV), as in the app.
//! 3. A psalter in Greek (LXX) numbering (Ps 9 with 38+ verses or a psalm 151) gets no rows, nor do
//!    the chapters LXX-numbered modules rearrange.
//! 4. Books from 67 on never get rows. A wrong mapping is worse than none: unmapped chapters
//!    keep their own numbers and show a calm dash in compare views.

use std::collections::HashMap;

use super::books::{BOOKS, KJV_VERSE_COUNTS};

pub const BOOK_SPAN: i64 = 1_000_000;

pub fn canon_id(book: i64, chapter: i64, verse: i64) -> i64 {
    book * BOOK_SPAN + chapter * 1000 + verse
}

pub fn kjv_verse_count(book: i64, chapter: i64) -> Option<i64> {
    if !(1..=66).contains(&book) || chapter < 1 {
        return None;
    }
    KJV_VERSE_COUNTS[(book - 1) as usize].get((chapter - 1) as usize).map(|&n| n as i64)
}

pub fn testament_of(book: i64) -> &'static str {
    if (40..=66).contains(&book) {
        "NT"
    } else {
        "OT"
    }
}

pub fn book_row(book: i64) -> Option<&'static super::books::BookRow> {
    BOOKS.iter().find(|b| b.id == book)
}

/// Display abbreviations `(German, English)` of a book from the app's table. Content packs and
/// imported modules made before 0.2.0 store older forms ("Jhn", "Rö"); readers of their `book`
/// table show these instead.
pub fn display_abbr(book: i64) -> Option<(&'static str, &'static str)> {
    book_row(book).map(|b| (b.abbr_de, b.abbr_en))
}

/// Abbreviations shown before 0.2.0 (theWord/Zefania headers written by this app may carry them).
const LEGACY_ABBR: &[(&str, i64)] = &[
    ("Exo", 2), ("Deu", 5), ("Jdg", 7), ("Ru", 8), ("1Sa", 9), ("2Sa", 10), ("1Ki", 11), ("2Ki", 12), ("1Ch", 13), ("2Ch", 14),
    ("Esr", 15), ("Ezr", 15), ("Ne", 16), ("Es", 17), ("Hio", 18), ("Psa", 19), ("Pro", 20), ("Pre", 21), ("Ecc", 21), ("Hoh", 22),
    ("Sng", 22), ("Kla", 25), ("Ezk", 26), ("Da", 27), ("Joe", 29), ("Jol", 29), ("Amo", 30), ("Ob", 31), ("Oba", 31), ("Jon", 32),
    ("Na", 34), ("Nam", 34), ("Zep", 36), ("Sac", 38), ("Zec", 38), ("Mat", 40), ("Mr", 41), ("Mrk", 41), ("Lu", 42), ("Luk", 42),
    ("Jhn", 43), ("Act", 44), ("Rö", 45), ("1Co", 46), ("2Co", 47), ("Ga", 48), ("Php", 50), ("1Th", 52), ("2Th", 53), ("1Ti", 54),
    ("2Ti", 55), ("Phm", 57), ("1Pe", 60), ("2Pe", 61), ("1Jo", 62), ("1Jn", 62), ("2Jo", 63), ("2Jn", 63), ("3Jo", 64), ("3Jn", 64),
    ("Juda", 65), ("Off", 66), ("AddEst", 69), ("EpJer", 73), ("PrAzar", 74), ("1Ma", 77), ("2Ma", 78), ("3Ma", 79), ("4Ma", 80),
    ("1Esd", 81), ("2Esd", 82), ("PrMan", 83), ("PsSol", 86),
];

// ---------------------------------------------------------------------------------------------
// MyBible book numbers (spec rev. 2025-06-15, aliases of older modules)

const MYBIBLE: &[(i64, i64)] = &[
    (10, 1), (20, 2), (30, 3), (40, 4), (50, 5), (60, 6), (70, 7), (80, 8), (90, 9), (100, 10), (110, 11), (120, 12),
    (130, 13), (140, 14), (145, 83), (150, 15), (160, 16), (165, 81), (170, 67), (180, 68), (190, 17), (192, 69), (220, 18),
    (230, 19), (240, 20), (250, 21), (260, 22), (270, 70), (280, 71), (290, 23), (300, 24), (305, 74), (310, 25), (315, 73),
    (320, 72), (323, 74), (325, 75), (330, 26), (340, 27), (345, 76), (350, 28), (360, 29), (370, 30), (380, 31), (390, 32),
    (400, 33), (410, 34), (420, 35), (430, 36), (440, 37), (450, 38), (460, 39), (462, 77), (464, 78), (466, 79), (467, 80),
    (468, 82), (470, 40), (480, 41), (490, 42), (500, 43), (510, 44), (520, 45), (530, 46), (540, 47), (550, 48), (560, 49),
    (570, 50), (580, 51), (590, 52), (600, 53), (610, 54), (620, 55), (630, 56), (640, 57), (650, 58), (660, 59), (670, 60),
    (680, 61), (690, 62), (700, 63), (710, 64), (720, 65), (730, 66),
    // aliases of older modules
    (790, 83), (155, 81), (740, 81), (750, 82), (200, 77), (210, 78),
];

pub fn mybible_book(number: i64) -> Option<i64> {
    MYBIBLE.iter().find(|(n, _)| *n == number).map(|(_, b)| *b)
}

pub fn mybible_number(book: i64) -> Option<i64> {
    MYBIBLE.iter().find(|(_, b)| *b == book).map(|(n, _)| *n)
}

// ---------------------------------------------------------------------------------------------
// OSIS, USFM, Paratext numbers and book names

pub fn osis_book(id: &str) -> Option<i64> {
    let id = id.trim();
    const EXTRA: &[(&str, i64)] = &[
        ("Exo", 2), ("Deu", 5), ("Jdg", 7), ("Rut", 8), ("1Sa", 9), ("2Sa", 10), ("1Ki", 11), ("2Ki", 12), ("1Kings", 11), ("2Kings", 12),
        ("1Ch", 13), ("2Ch", 14), ("Ezr", 15), ("Est", 17), ("Psa", 19), ("Psalm", 19), ("Pro", 20), ("Ecc", 21), ("Qoh", 21), ("Sng", 22), ("SOS", 22),
        ("Isa", 23), ("Jer", 24), ("Lam", 25), ("Eze", 26), ("Ezk", 26), ("Dan", 27), ("Hos", 28), ("Joe", 29), ("Jol", 29), ("Amo", 30), ("Oba", 31),
        ("Jon", 32), ("Jnh", 32), ("Mic", 33), ("Nah", 34), ("Nam", 34), ("Hab", 35), ("Zep", 36), ("Hag", 37), ("Zec", 38), ("Mal", 39),
        ("Mat", 40), ("Mt", 40), ("Mar", 41), ("Mrk", 41), ("Mk", 41), ("Luk", 42), ("Lk", 42), ("Joh", 43), ("Jhn", 43), ("Jn", 43), ("Act", 44),
        ("1Co", 46), ("2Co", 47), ("Php", 50), ("Phi", 50), ("1Th", 52), ("2Th", 53), ("1Ti", 54), ("2Ti", 55), ("Tit", 56), ("Phm", 57),
        ("Jas", 59), ("Jam", 59), ("1Pe", 60), ("2Pe", 61), ("1Jo", 62), ("2Jo", 63), ("3Jo", 64), ("1Jn", 62), ("2Jn", 63), ("3Jn", 64), ("Jud", 65), ("Rev", 66),
        ("PrAz", 74), ("SgThree", 74), ("1Mac", 77), ("2Mac", 78), ("3Mac", 79), ("4Mac", 80), ("EsthGr", 69), ("AddEst", 69), ("Ps151", 84), ("PrMan", 83),
        ("EpJer", 73), ("Sir", 71), ("Wis", 70), ("Tob", 67), ("Jdt", 68), ("Bar", 72), ("Sus", 75), ("Bel", 76), ("1Esd", 81), ("2Esd", 82),
    ];
    if let Some(b) = BOOKS.iter().find(|b| b.osis.eq_ignore_ascii_case(id)) {
        return Some(b.id);
    }
    EXTRA.iter().find(|(k, _)| k.eq_ignore_ascii_case(id)).map(|(_, b)| *b)
}

pub fn usfm_book(code: &str) -> Option<i64> {
    let code = code.trim();
    BOOKS.iter().find(|b| b.usfm.eq_ignore_ascii_case(code)).map(|b| b.id)
}

/// Book id by a (localised) name or abbreviation, used for Zefania books above 66 and theWord
/// headers. Compares letters and digits only, case-insensitively.
pub fn book_by_name(name: &str) -> Option<i64> {
    let key = fold_name(name);
    if key.is_empty() {
        return None;
    }
    BOOKS
        .iter()
        .find(|b| [b.osis, b.usfm, b.name_de, b.name_en, b.abbr_de, b.abbr_en].iter().any(|n| fold_name(n) == key))
        .map(|b| b.id)
        .or_else(|| LEGACY_ABBR.iter().find(|(a, _)| fold_name(a) == key).map(|(_, b)| *b))
        .or_else(|| osis_book(name))
}

fn fold_name(s: &str) -> String {
    s.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

// ---------------------------------------------------------------------------------------------
// Versification

/// Checked `verse_map` rows of a reference edition: per (book, chapter) the highest local verse
/// and the rows `(local_verse, canon_id)`.
#[derive(Debug, Clone, Default)]
pub struct RefEdition {
    pub code: String,
    pub chapters: HashMap<(i64, i64), (i64, Vec<(i64, i64)>)>,
}

impl RefEdition {
    pub fn max_verse(&self, book: i64, chapter: i64) -> Option<i64> {
        self.chapters.get(&(book, chapter)).map(|c| c.0)
    }
}

/// Psalm 9 with at least this many verses shows LXX numbering (Ps 9 + 10 merged).
pub const LXX_PSALM_9_MIN_VERSES: i64 = 38;
const PSALTER_MIN: usize = 140;
const PSALTER_LEAD: usize = 20;
/// Chapters LXX-numbered modules rearrange; a matching verse count there would mislead.
const LXX_BLOCKED: &[(i64, std::ops::RangeInclusive<i64>)] = &[(2, 35..=40), (11, 1..=22), (20, 1..=31), (24, 25..=52), (17, 1..=10), (27, 1..=14)];

/// Mapping of one module: `(book, chapter, verse) → canon ids`.
#[derive(Debug, Default)]
pub struct Mapping {
    pub rows: HashMap<(i64, i64, i64), Vec<i64>>,
    /// Mapped and total verses (books 1–66), for the "numbering" note in the UI.
    pub mapped: i64,
    pub total: i64,
    pub lxx_psalter: bool,
}

/// Decides the mapping from the module's verses (`(book, chapter) → verse numbers`).
pub fn map_versification(verses: &HashMap<(i64, i64), Vec<i64>>, refs: &[RefEdition], lxx_hint: bool) -> Mapping {
    let mut out = Mapping::default();
    let max = |b: i64, c: i64| verses.get(&(b, c)).and_then(|v| v.iter().max().copied());
    let ps9 = max(19, 9).unwrap_or(0);
    let lxx = lxx_hint || ps9 >= LXX_PSALM_9_MIN_VERSES || verses.contains_key(&(19, 151));
    out.lxx_psalter = lxx;

    // Psalter scheme: KJV, one of the reference editions, or none.
    let psalms: Vec<(i64, i64)> = (1..=150).filter_map(|c| max(19, c).map(|m| (c, m))).collect();
    let kjv_hits = psalms.iter().filter(|(c, m)| kjv_verse_count(19, *c) == Some(*m)).count();
    let mut psalter_ref: Option<&RefEdition> = None;
    if !lxx && kjv_hits < PSALTER_MIN {
        for r in refs {
            let hits = psalms.iter().filter(|(c, m)| r.max_verse(19, *c) == Some(*m)).count();
            if hits >= PSALTER_MIN && hits >= kjv_hits + PSALTER_LEAD {
                psalter_ref = Some(r);
                break;
            }
        }
    }

    let mut keys: Vec<&(i64, i64)> = verses.keys().collect();
    keys.sort();
    for &(book, chapter) in keys {
        let vs = &verses[&(book, chapter)];
        if book > 66 {
            continue;
        }
        out.total += vs.len() as i64;
        let Some(top) = vs.iter().max().copied() else { continue };
        if book == 19 && lxx {
            continue;
        }
        if lxx && LXX_BLOCKED.iter().any(|(b, r)| *b == book && r.contains(&chapter)) {
            continue;
        }
        let rows: Option<Vec<((i64, i64, i64), Vec<i64>)>> = if book == 19 {
            match psalter_ref {
                Some(r) if r.max_verse(19, chapter) == Some(top) => copy_ref(r, book, chapter, vs),
                Some(_) => None,
                None => (kjv_verse_count(book, chapter) == Some(top)).then(|| identity(book, chapter, vs)),
            }
        } else if kjv_verse_count(book, chapter) == Some(top) {
            Some(identity(book, chapter, vs))
        } else {
            refs.iter().find(|r| r.max_verse(book, chapter) == Some(top)).and_then(|r| copy_ref(r, book, chapter, vs))
        };
        if let Some(rows) = rows {
            for (k, v) in rows {
                out.mapped += 1;
                out.rows.insert(k, v);
            }
        }
    }
    out
}

fn identity(book: i64, chapter: i64, vs: &[i64]) -> Vec<((i64, i64, i64), Vec<i64>)> {
    vs.iter().filter(|&&v| v >= 1).map(|&v| ((book, chapter, v), vec![canon_id(book, chapter, v)])).collect()
}

fn copy_ref(r: &RefEdition, book: i64, chapter: i64, vs: &[i64]) -> Option<Vec<((i64, i64, i64), Vec<i64>)>> {
    let (_, rows) = r.chapters.get(&(book, chapter))?;
    let mut by_verse: HashMap<i64, Vec<i64>> = HashMap::new();
    for (lv, canon) in rows {
        by_verse.entry(*lv).or_default().push(*canon);
    }
    let mut out = Vec::new();
    for &v in vs {
        if let Some(c) = by_verse.get(&v) {
            let mut c = c.clone();
            c.sort_unstable();
            c.dedup();
            out.push(((book, chapter, v), c));
        }
    }
    (!out.is_empty()).then_some(out)
}

/// Reference editions of `store`, read once per opened content store (generation) and shared:
/// every import, index run and book compile needs them, and reading them means about 90,000
/// rows of the encrypted Bible package. Blocking on first use: call it off the main thread.
pub fn ref_editions(store: &crate::content::ContentStore) -> std::sync::Arc<Vec<RefEdition>> {
    static CACHE: parking_lot::Mutex<Option<(u64, std::sync::Arc<Vec<RefEdition>>)>> = parking_lot::Mutex::new(None);
    let mut cache = CACHE.lock();
    match cache.as_ref() {
        Some((generation, refs)) if *generation == store.generation => refs.clone(),
        _ => {
            let refs = std::sync::Arc::new(load_ref_editions(store));
            *cache = Some((store.generation, refs.clone()));
            refs
        }
    }
}

/// [`ref_editions`] of the content store if one is open, else none.
pub fn ref_editions_opt(store: Option<&crate::content::ContentStore>) -> std::sync::Arc<Vec<RefEdition>> {
    store.map(ref_editions).unwrap_or_default()
}

/// Loads reference editions from the content package (`verse_map` of free German/Polish editions).
pub fn load_ref_editions(store: &crate::content::ContentStore) -> Vec<RefEdition> {
    let mut out = Vec::new();
    for code in ["LUT1912", "ELB1905", "PLBG"] {
        let r = store.with(crate::content::Db::Bible, |c| {
            let Ok(vid) = crate::commands::bible::version_id(c, code) else { return Ok(None) };
            let mut stmt = c.prepare("SELECT local_book, local_chapter, local_verse, canon_id FROM verse_map WHERE version_id = ?1 AND local_verse >= 1")?;
            let mut chapters: HashMap<(i64, i64), (i64, Vec<(i64, i64)>)> = HashMap::new();
            let rows = stmt.query_map([vid], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?, r.get::<_, i64>(3)?)))?;
            for row in rows {
                let (b, ch, v, canon) = row?;
                let e = chapters.entry((b, ch)).or_insert((0, Vec::new()));
                e.0 = e.0.max(v);
                e.1.push((v, canon));
            }
            Ok(Some(RefEdition { code: code.to_string(), chapters }))
        });
        if let Ok(Some(r)) = r {
            out.push(r);
        }
    }
    out
}

#[cfg(test)]
mod ref_cache_tests {
    use super::*;
    use crate::content::{ContentStore, Db};
    use rusqlite::Connection;

    fn bible() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE version (id INTEGER PRIMARY KEY, code TEXT);
             CREATE TABLE verse_map (version_id INTEGER, local_book INTEGER, local_chapter INTEGER, local_verse INTEGER, canon_id INTEGER);
             INSERT INTO version VALUES (1, 'LUT1912');
             INSERT INTO verse_map VALUES (1, 43, 3, 16, 43003016);",
        )
        .unwrap();
        c
    }

    /// The reference editions are read once per content store and shared; a newly opened store
    /// (another generation) reads them again.
    #[test]
    fn reference_editions_are_read_once_per_store() {
        let a = ContentStore::from_connections(std::path::Path::new("."), vec![(Db::Bible, vec![bible()])], false);
        let first = ref_editions(&a);
        assert!(std::sync::Arc::ptr_eq(&first, &ref_editions(&a)), "the same store reuses its editions");
        let b = ContentStore::from_connections(std::path::Path::new("."), vec![(Db::Bible, vec![bible()])], false);
        let other = ref_editions(&b);
        assert!(!std::sync::Arc::ptr_eq(&first, &other), "another store reads its own");
        assert_eq!(first.len(), other.len());
        assert!(ref_editions_opt(None).is_empty());
    }
}
