//! Import of a Socinus Bible backup (the mobile app's export, `socinus-bible-YYYY-MM-DD.json`;
//! format documented in `apps/mobile/src/userdata/FORMAT.md` of Socinus Bible, format versions 1–3).
//!
//! The file is plain JSON (no encryption): `formatVersion`, `bookmarks`, `highlights`, `notes`,
//! `history`, `plans`, `collections` and further lists Studio has no counterpart for. Entries are
//! converted 1:1 into a [`BackupData`] that `backup::restore` imports (merge or replace):
//!
//! - Verse anchor `{kind: "verse", versionCode, canonId, charStart?, charEnd?}` → Bible anchor of
//!   that edition and canon ID; a highlight on part of a verse keeps its words as a token range.
//! - Work anchor `{kind: "section", workSlug, lang, slug, blockOrdinal, charStart?, charEnd?}` →
//!   the block with that section slug and ordinal; without a range (bookmarks, notes) the whole
//!   block. Offsets in the file are UTF-16 units, Studio counts characters.
//! - Collections ("Sammlungen") become verse lists: each entry points to a bookmark, highlight or
//!   note of the same file and becomes an item with that anchor (one item per anchor).
//! - Plans keep their id, start day, state and completed days; history keeps verse and work visits.
//! - Memory verses ("Lernverse", `memorize`) become memory verses in the deck named by their first
//!   tag (none without tags); their Leitner box becomes an SM-2 state (`memory::from_mobile`).
//! - Own cross references (`userXrefs`: `from`/`to` canon ranges, `note`, `createdAt`) become own
//!   cross references without a type or label (`crosslinks::merge_link`: the same link in either
//!   direction is not added twice; an empty note takes the file's).
//! - Reading progress (`readChapters`, `readSections`, format 3) becomes readings of source
//!   `mobile` (`user::reading`): a chapter key `BBCCC000` (or the first verse of a chapter without
//!   KJV counterpart) counts for that KJV chapter, a section keeps work slug, language and section
//!   slug. Entries outside the KJV canon or with a broken time are counted as `invalidEntry`.
//! - Times: seconds in the file, milliseconds in Studio.
//!
//! The snippets and fingerprints of the file are not stored (Studio anchors never hold text).
//! Entries that cannot be placed (a work missing from this content package, a broken entry,
//! a dictionary visit) are counted per reason and reported in the preview.

use std::collections::{BTreeMap, HashMap};

use serde::Serialize;
use serde_json::Value;

use super::backup::BackupData;
use super::model::{Bookmark, Collection, CollectionItem, Highlight, HistoryEntry, Note, COLORS};
use super::plans::{DayDone, PlanProgress};
use super::{Anchor, Result, UserError};

/// Highest export format version of Socinus Bible this import understands.
pub const MAX_FORMAT_VERSION: i64 = 3;

/// Lists Studio has no counterpart for (reported, not imported).
const IGNORED_KEYS: &[&str] = &[
    "positions",
    "strongFavorites",
    "readingPlaces",
    "customPlans",
    "moduleFavorites",
];
const ENTRY_KEYS: &[&str] = &["bookmarks", "highlights", "notes", "history", "plans", "collections", "memorize", "userXrefs", "readChapters", "readSections"];

/// Places anchors of the file in this content package.
pub trait Resolver {
    /// Block ID and character range of a work passage given by section slug and block ordinal.
    /// `range` is in UTF-16 units of the block text; `None` means the whole block.
    fn work(&self, work_slug: &str, lang: &str, section_slug: &str, block_ordinal: i64, range: Option<(i64, i64)>) -> Option<(i64, i64, i64)>;
    /// Token range (first, last; inclusive, from 0) of the UTF-16 range in a verse; `None` if the
    /// range covers the whole verse or the verse is not in this package.
    fn verse_words(&self, version: &str, canon_id: i64, start: i64, end: i64) -> Option<(i64, i64)>;
    /// Whether the edition (or imported module) is available here.
    fn has_version(&self, version: &str) -> bool;
}

/// Whether the bytes look like a Socinus Bible backup (and not a Studio backup).
pub fn is_mobile_backup(bytes: &[u8]) -> bool {
    match serde_json::from_slice::<Value>(bytes) {
        Ok(Value::Object(o)) => o.get("formatVersion").is_some_and(Value::is_i64) && ENTRY_KEYS.iter().any(|k| o.contains_key(*k)),
        _ => false,
    }
}

/// Count per reason of what was not converted.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    /// Entries of imported kinds that could not be placed, per reason.
    pub skipped: BTreeMap<String, usize>,
    /// Lists of the file Studio has no counterpart for, with their sizes.
    pub ignored: BTreeMap<String, usize>,
}

impl Report {
    fn skip(&mut self, reason: &str) {
        *self.skipped.entry(reason.to_string()).or_default() += 1;
    }
}

fn int(v: &Value, key: &str) -> Option<i64> {
    v.get(key).and_then(Value::as_i64)
}

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn list<'a>(root: &'a Value, key: &str) -> &'a [Value] {
    root.get(key).and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[])
}

fn ms(seconds: Option<i64>) -> i64 {
    seconds.unwrap_or(0).saturating_mul(1000)
}

struct Converter<'r> {
    resolver: &'r dyn Resolver,
    report: Report,
}

impl Converter<'_> {
    /// Anchor of an entry (`anchor` object) or of a history `target` (same fields).
    /// `range_of`: where a highlight's `charStart`/`charEnd` stand (the anchor, or the entry itself
    /// in older files); `None` for entries without a range.
    fn anchor(&mut self, a: &Value, kind: &str, range_of: Option<&Value>) -> std::result::Result<Anchor, &'static str> {
        let range = match range_of {
            None => None,
            Some(entry) => {
                let pick = |k: &str| int(a, k).or_else(|| int(entry, k));
                match (pick("charStart"), pick("charEnd")) {
                    (Some(s), Some(e)) if s >= 0 && e > s => Some((s, e)),
                    _ => return Err("invalidEntry"),
                }
            }
        };
        match kind {
            "verse" => {
                let version = text(a, "versionCode").filter(|v| !v.is_empty() && v.len() <= 32).ok_or("invalidEntry")?;
                let canon = int(a, "canonId").ok_or("invalidEntry")?;
                let words = range.and_then(|(s, e)| self.resolver.verse_words(version, canon, s, e));
                let anchor = Anchor::Bible {
                    version: Some(version.to_string()),
                    canon_from: canon,
                    canon_to: canon,
                    word_from: words.map(|w| w.0),
                    word_to: words.map(|w| w.1),
                };
                anchor.validate().map_err(|_| "invalidEntry")?;
                Ok(anchor)
            }
            "section" => {
                let (Some(work), Some(lang), Some(section), Some(ordinal)) =
                    (text(a, "workSlug"), text(a, "lang"), text(a, "slug"), int(a, "blockOrdinal"))
                else {
                    return Err("invalidEntry");
                };
                let (block_id, char_start, char_end) = self.resolver.work(work, lang, section, ordinal, range).ok_or("workNotInContent")?;
                let anchor = Anchor::Work { work_slug: work.to_string(), lang: lang.to_string(), block_id, char_start, char_end };
                anchor.validate().map_err(|_| "workNotInContent")?;
                Ok(anchor)
            }
            _ => Err("invalidEntry"),
        }
    }

    fn entry_anchor(&mut self, e: &Value, with_range: bool) -> std::result::Result<Anchor, &'static str> {
        let a = e.get("anchor").ok_or("invalidEntry")?;
        let kind = text(a, "kind").ok_or("invalidEntry")?;
        self.anchor(a, kind, with_range.then_some(e))
    }
}

/// Converts a Socinus Bible backup. Fails only when the file is not such a backup or is newer
/// than this import understands; single broken entries are skipped and counted.
pub fn convert(bytes: &[u8], resolver: &dyn Resolver) -> Result<(BackupData, Report)> {
    let root: Value = serde_json::from_slice(bytes).map_err(|_| UserError::Format("not a Socinus Bible backup".into()))?;
    let version = int(&root, "formatVersion").ok_or_else(|| UserError::Format("not a Socinus Bible backup".into()))?;
    if !ENTRY_KEYS.iter().any(|k| root.get(*k).is_some_and(Value::is_array)) {
        return Err(UserError::Format("not a Socinus Bible backup".into()));
    }
    if version > MAX_FORMAT_VERSION {
        return Err(UserError::Format(format!(
            "Socinus Bible backup format {version} is newer than this version of Socinus Studio understands ({MAX_FORMAT_VERSION})"
        )));
    }
    let mut cv = Converter { resolver, report: Report::default() };
    let mut data = BackupData { created_at: ms(int(&root, "exportedAt")), ..BackupData::default() };
    // Anchors of the file's entries by (kind, id), for the collections.
    let mut by_id: HashMap<(&str, i64), Anchor> = HashMap::new();

    for (i, b) in list(&root, "bookmarks").iter().enumerate() {
        match cv.entry_anchor(b, false) {
            Ok(anchor) => {
                if let Some(id) = int(b, "id") {
                    by_id.insert(("bookmark", id), anchor.clone());
                }
                // Socinus Bible bookmarks have no categories (checked against the fixture).
                data.bookmarks.push(Bookmark {
                    id: i as i64 + 1,
                    anchor,
                    label: String::new(),
                    created_at: ms(int(b, "createdAt")),
                    category_id: None,
                    position: i as i64 + 1,
                    note: String::new(),
                });
            }
            Err(reason) => cv.report.skip(reason),
        }
    }
    for (i, h) in list(&root, "highlights").iter().enumerate() {
        match cv.entry_anchor(h, true) {
            Ok(anchor) => {
                if let Some(id) = int(h, "id") {
                    by_id.insert(("highlight", id), anchor.clone());
                }
                // An unknown colour shows as the first colour in the app, so it is stored as that.
                let color = text(h, "color").filter(|c| COLORS.contains(c)).unwrap_or(COLORS[0]).to_string();
                let style = if text(h, "style") == Some("underline") { "underline" } else { "fill" }.to_string();
                let created = ms(int(h, "createdAt"));
                data.highlights.push(Highlight { id: i as i64 + 1, anchor, color, style, created_at: created, updated_at: created });
            }
            Err(reason) => cv.report.skip(reason),
        }
    }
    for (i, n) in list(&root, "notes").iter().enumerate() {
        let Some(body) = text(n, "body") else {
            cv.report.skip("invalidEntry");
            continue;
        };
        match cv.entry_anchor(n, false) {
            Ok(anchor) => {
                if let Some(id) = int(n, "id") {
                    by_id.insert(("note", id), anchor.clone());
                }
                let created = ms(int(n, "createdAt"));
                data.notes.push(Note {
                    id: i as i64 + 1,
                    anchor,
                    body: body.to_string(),
                    tags: vec![],
                    created_at: created,
                    updated_at: int(n, "updatedAt").map_or(created, |s| s.saturating_mul(1000)),
                });
            }
            Err(reason) => cv.report.skip(reason),
        }
    }
    for (i, c) in list(&root, "collections").iter().enumerate() {
        let Some(name) = text(c, "name").map(str::trim).filter(|n| !n.is_empty()) else {
            cv.report.skip("invalidEntry");
            continue;
        };
        let collection_id = i as i64 + 1;
        let mut anchors: Vec<(Anchor, i64)> = Vec::new();
        for e in list(c, "entries") {
            let target = match (text(e, "kind"), int(e, "id")) {
                (Some(kind @ ("bookmark" | "highlight" | "note")), Some(id)) => by_id.get(&(kind, id)),
                _ => None,
            };
            match target {
                Some(anchor) if !anchors.iter().any(|(a, _)| a == anchor) => anchors.push((anchor.clone(), ms(int(e, "addedAt")))),
                Some(_) => {}
                None => cv.report.skip("collectionEntryMissing"),
            }
        }
        for (position, (anchor, added_at)) in anchors.into_iter().enumerate() {
            data.collection_items.push(CollectionItem {
                id: data.collection_items.len() as i64 + 1,
                collection_id,
                anchor,
                label: String::new(),
                note: String::new(),
                position: position as i64,
                added_at,
            });
        }
        data.collections.push(Collection {
            id: collection_id,
            name: name.to_string(),
            description: String::new(),
            position: i as i64,
            item_count: 0,
            created_at: ms(int(c, "createdAt")),
            updated_at: ms(int(c, "updatedAt")),
        });
    }
    for (i, h) in list(&root, "history").iter().enumerate() {
        let kind = text(h, "kind").unwrap_or_default();
        if kind == "lexicon" {
            cv.report.skip("dictionaryVisit");
            continue;
        }
        let Some(target) = h.get("target") else {
            cv.report.skip("invalidEntry");
            continue;
        };
        match cv.anchor(target, kind, None) {
            Ok(anchor) => data.history.push(HistoryEntry { id: i as i64 + 1, anchor, visited_at: ms(int(h, "visitedAt")) }),
            Err(reason) => cv.report.skip(reason),
        }
    }
    if root.get("plans").is_some_and(Value::is_array) {
        let mut plans = Vec::new();
        for p in list(&root, "plans") {
            let (Some(plan_id), Some(started)) = (text(p, "planId"), int(p, "startedAt")) else {
                cv.report.skip("invalidEntry");
                continue;
            };
            // `startedAt` is UTC midnight of day 1 (since 2026-09-23) or older local midnight;
            // rounding to the nearest day gives the calendar day in both cases.
            let start_day = (started + 43_200).div_euclid(86_400);
            let completed = list(p, "completed")
                .iter()
                .filter_map(|d| Some(DayDone { day: int(d, "day").filter(|d| (1..=super::plans::MAX_DAY).contains(d))?, completed_at: ms(int(d, "completedAt")) }))
                .collect();
            plans.push(PlanProgress {
                plan_id: plan_id.to_string(),
                start_day,
                active: p.get("active").and_then(Value::as_bool).unwrap_or(true),
                completed,
            });
        }
        data.plans = Some(plans);
    }
    if root.get("memorize").is_some_and(Value::is_array) {
        let mut verses = Vec::new();
        for e in list(&root, "memorize") {
            match super::memory::from_mobile(e) {
                Ok(v) if !resolver.has_version(&v.version) => cv.report.skip("editionMissing"),
                Ok(_) if verses.len() >= super::memory::MAX_VERSES => cv.report.skip("tooMany"),
                Ok(v) => verses.push(v),
                Err(reason) => cv.report.skip(reason),
            }
        }
        data.memory = Some(verses);
    }
    if root.get("userXrefs").is_some_and(Value::is_array) {
        let mut links = Vec::new();
        for e in list(&root, "userXrefs") {
            match user_xref(e) {
                Some(_) if links.len() as i64 >= super::crosslinks::MAX_LINKS => cv.report.skip("tooMany"),
                Some(link) => links.push(serde_json::to_value(link).map_err(|e| UserError::Format(e.to_string()))?),
                None => cv.report.skip("invalidEntry"),
            }
        }
        data.cross_links = Some(links);
    }
    // Reading progress (format 3): one entry per read chapter (KJV chapter key) or work section.
    let has = |k: &str| root.get(k).is_some_and(Value::is_array);
    if has("readChapters") || has("readSections") {
        let mut reading = Vec::new();
        let chapters = list(&root, "readChapters").iter().map(|e| super::reading::from_mobile_chapter(e).ok_or("invalidEntry"));
        let sections = list(&root, "readSections").iter().map(|e| super::reading::from_mobile_section(e).ok_or("invalidEntry"));
        for entry in chapters.chain(sections) {
            match entry {
                Ok(_) if reading.len() >= super::reading::MAX_IMPORT => cv.report.skip("tooMany"),
                Ok(e) => reading.push(serde_json::to_value(e).map_err(|e| UserError::Format(e.to_string()))?),
                Err(reason) => cv.report.skip(reason),
            }
        }
        data.reading = Some(reading);
    }
    // Audiobooks and listening statistics (format 3, optional keys): Studio's backup has the same
    // shape (`audiobooks::backup`); an entry it cannot read is skipped.
    if let Some(list) = root.get("audiobooks").and_then(Value::as_array) {
        let mut books = Vec::new();
        for e in list {
            match crate::audiobooks::backup::parse_entry(e) {
                Some(_) => books.push(e.clone()),
                None => cv.report.skip("invalidEntry"),
            }
        }
        data.audiobooks = Some(books);
    }
    if let Some(listening) = root.get("listening").filter(|v| v.is_object()) {
        data.listening = Some(listening.clone());
    }
    for key in IGNORED_KEYS {
        let n = root.get(*key).and_then(Value::as_array).map_or(0, Vec::len);
        if n > 0 {
            cv.report.ignored.insert((*key).to_string(), n);
        }
    }
    Ok((data, cv.report))
}

/// An own cross reference of the app (`{from: {canonFrom, canonTo}, to: …, note, createdAt}`), or
/// `None` when a passage is missing or invalid. A note longer than Studio keeps is cut.
fn user_xref(e: &Value) -> Option<super::crosslinks::CrossLink> {
    let range = |key: &str| -> Option<[i64; 2]> {
        let r = e.get(key)?;
        let range = [int(r, "canonFrom")?, int(r, "canonTo")?];
        super::crosslinks::check_range(&range).ok().map(|_| range)
    };
    let (from, to) = (range("from")?, range("to")?);
    if from == to {
        return None;
    }
    // line breaks of other systems become plain ones; other control characters are dropped
    let note: String = text(e, "note")
        .unwrap_or("")
        .replace("\r\n", "\n")
        .chars()
        .map(|c| if c == '\r' { '\n' } else { c })
        .filter(|c| !c.is_control() || *c == '\n' || *c == '\t')
        .collect::<String>()
        .trim()
        .chars()
        .take(super::crosslinks::MAX_NOTE)
        .collect();
    let at = ms(int(e, "createdAt"));
    Some(super::crosslinks::CrossLink { id: 0, from, to, kind: String::new(), label: String::new(), note, created_at: at, updated_at: at })
}

/// Character offset (Unicode scalar values) of a UTF-16 offset in `text`, clamped to the end.
pub fn char_offset(text: &str, utf16: i64) -> i64 {
    let mut units = 0i64;
    for (i, ch) in text.chars().enumerate() {
        if units >= utf16 {
            return i as i64;
        }
        units += ch.len_utf16() as i64;
    }
    text.chars().count() as i64
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::user::backup::{restore, ImportMode};
    use crate::user::{model, open_memory, plans};

    /// Content stand-in: two works, a few blocks; verses of 40 UTF-16 units with eight words.
    struct Fake;
    impl Resolver for Fake {
        fn work(&self, work: &str, _lang: &str, section: &str, ordinal: i64, range: Option<(i64, i64)>) -> Option<(i64, i64, i64)> {
            let base = match (work, section) {
                ("ueber-jesus-christus-den-retter", "k01") => 1000,
                ("rakower-katechismus", "die-heilsnotwendigkeit-der-gotteserkenntnis") => 2000,
                _ => return None,
            };
            let block_len = 500;
            let (s, e) = range.unwrap_or((0, block_len));
            Some((base + ordinal, s, e.min(block_len)))
        }
        fn verse_words(&self, _version: &str, _canon: i64, start: i64, end: i64) -> Option<(i64, i64)> {
            if start == 0 && end >= 40 {
                None
            } else {
                Some((start / 5, (end - 1) / 5))
            }
        }
        fn has_version(&self, version: &str) -> bool {
            !version.starts_with("M_GONE")
        }
    }

    const FIXTURE: &str = include_str!("fixtures/socinus-bible-backup.json");

    fn bible(version: &str, canon: i64) -> Anchor {
        Anchor::Bible { version: Some(version.into()), canon_from: canon, canon_to: canon, word_from: None, word_to: None }
    }

    #[test]
    fn detects_the_format() {
        assert!(is_mobile_backup(FIXTURE.as_bytes()));
        assert!(!is_mobile_backup(br#"{"format":"socinus-studio-backup","version":1,"encrypted":false}"#));
        assert!(!is_mobile_backup(b"not json"));
        assert!(convert(br#"{"formatVersion":9,"notes":[]}"#, &Fake).is_err(), "newer format is refused");
        assert!(convert(br#"{"formatVersion":3}"#, &Fake).is_err(), "no lists at all");
    }

    #[test]
    fn fixture_imports_one_to_one() {
        let fixture: Value = serde_json::from_str(FIXTURE).unwrap();
        let (data, report) = convert(FIXTURE.as_bytes(), &Fake).unwrap();
        // Every bookmark, highlight and note of the fixture is placeable: counts match exactly.
        assert_eq!(data.bookmarks.len(), list(&fixture, "bookmarks").len());
        assert_eq!(data.highlights.len(), list(&fixture, "highlights").len());
        assert_eq!(data.notes.len(), list(&fixture, "notes").len());
        assert_eq!(data.collections.len(), list(&fixture, "collections").len());
        assert_eq!(report.skipped.get("dictionaryVisit"), Some(&1));
        assert_eq!(report.skipped.len(), 1, "{report:?}");
        assert_eq!(report.ignored.get("positions"), Some(&2));
        assert_eq!(report.ignored.get("readChapters"), None, "reading progress is imported now");
        assert_eq!(data.reading.as_ref().map(Vec::len), Some(2));

        let mut c = open_memory().unwrap();
        let n = restore(&mut c, &data, ImportMode::Merge).unwrap();
        assert_eq!((n.bookmarks, n.highlights, n.notes, n.plans), (data.bookmarks.len(), data.highlights.len(), data.notes.len(), 2));

        // Verse anchors: edition and canon ID of every entry match the file.
        let file_anchors = |key: &str| -> Vec<(String, i64)> {
            let mut v: Vec<(String, i64)> = list(&fixture, key)
                .iter()
                .filter(|e| e["anchor"]["kind"] == "verse")
                .map(|e| (e["anchor"]["versionCode"].as_str().unwrap().to_string(), e["anchor"]["canonId"].as_i64().unwrap()))
                .collect();
            v.sort();
            v
        };
        let db_anchors = |anchors: Vec<Anchor>| -> Vec<(String, i64)> {
            let mut v: Vec<(String, i64)> = anchors
                .into_iter()
                .filter_map(|a| match a {
                    Anchor::Bible { version, canon_from, canon_to, .. } => {
                        assert_eq!(canon_from, canon_to);
                        Some((version.unwrap(), canon_from))
                    }
                    Anchor::Work { .. } => None,
                })
                .collect();
            v.sort();
            v
        };
        assert_eq!(db_anchors(model::list_bookmarks(&c).unwrap().into_iter().map(|b| b.anchor).collect()), file_anchors("bookmarks"));
        assert_eq!(db_anchors(model::all_highlights(&c).unwrap().into_iter().map(|h| h.anchor).collect()), file_anchors("highlights"));
        assert_eq!(db_anchors(model::all_notes(&c).unwrap().into_iter().map(|n| n.anchor).collect()), file_anchors("notes"));

        // Details: partial highlight keeps its words, work notes land on their block, times in ms.
        let hs = model::all_highlights(&c).unwrap();
        let partial = hs.iter().find(|h| matches!(h.anchor, Anchor::Bible { canon_from: 45_003_023, .. })).unwrap();
        assert!(matches!(partial.anchor, Anchor::Bible { word_from: Some(2), word_to: Some(5), .. }), "{:?}", partial.anchor);
        assert_eq!((partial.color.as_str(), partial.style.as_str()), ("violet", "underline"));
        assert_eq!(partial.created_at, 1_763_000_000_000);
        let whole = hs.iter().find(|h| h.anchor == bible("LUT1912", 43_003_016)).unwrap();
        assert_eq!(whole.color, "yellow", "unknown colour falls back to the first one");
        let work = hs.iter().find(|h| matches!(h.anchor, Anchor::Work { .. })).unwrap();
        assert_eq!(work.anchor, Anchor::Work { work_slug: "ueber-jesus-christus-den-retter".into(), lang: "de".into(), block_id: 1004, char_start: 10, char_end: 250 });
        let notes = model::all_notes(&c).unwrap();
        let work_note = notes.iter().find(|n| matches!(n.anchor, Anchor::Work { .. })).unwrap();
        assert_eq!(work_note.anchor, Anchor::Work { work_slug: "rakower-katechismus".into(), lang: "de".into(), block_id: 2006, char_start: 0, char_end: 500 });
        assert_eq!(notes.iter().filter(|n| n.anchor == bible("LUT1912", 43_003_016)).count(), 2, "two notes at one verse stay two");
        let edited = notes.iter().find(|n| n.body == "Weitergeschrieben").unwrap();
        assert_eq!((edited.created_at, edited.updated_at), (1_758_099_000_000, 1_758_200_000_000));

        // Verse lists: one item per anchor (a bookmark and a note on the same verse give one item).
        let cols = model::list_collections(&c).unwrap();
        let grace = cols.iter().find(|c| c.name == "Gnade").unwrap();
        assert_eq!(model::list_items(&c, grace.id).unwrap().len(), 3);

        // Plans and history.
        let p = plans::get(&c, "nt-90").unwrap();
        assert_eq!((p.start_day, p.active, p.completed.len()), (20_348, true, 3));
        assert_eq!(plans::get(&c, "socinian-core-30").unwrap().start_day, 20_400, "local midnight rounds to its day");
        assert_eq!(model::list_history(&c, 100).unwrap().len(), 2);
        // Reading progress: Joel 2 (key of Luther's Joel 3:1) and John 3, from the phone.
        let read: Vec<(Option<i64>, Option<i64>, i64)> =
            crate::user::reading::export(&c).unwrap().into_iter().map(|e| (e.book, e.chapter, e.read_at)).collect();
        assert_eq!(read, vec![(Some(29), Some(2), 1_758_099_300_000), (Some(43), Some(3), 1_758_099_300_000)]);
        assert_eq!(n.reading, 2);

        // A second import of the same file changes nothing.
        let again = restore(&mut c, &data, ImportMode::Merge).unwrap();
        assert_eq!((again.bookmarks, again.highlights, again.notes, again.collection_items, again.plans, again.reading), (0, 0, 0, 0, 0, 0));
        // Replace yields the same counts.
        let replaced = restore(&mut c, &data, ImportMode::Replace).unwrap();
        assert_eq!((replaced.bookmarks, replaced.highlights, replaced.notes), (data.bookmarks.len(), data.highlights.len(), data.notes.len()));
    }

    #[test]
    fn unplaceable_entries_are_counted_not_fatal() {
        let file = br#"{"formatVersion":3,
          "notes":[
            {"id":1,"anchor":{"kind":"section","workSlug":"unbekannt","lang":"de","slug":"x","blockOrdinal":1,"snippet":""},"body":"a","createdAt":1,"updatedAt":1},
            {"id":2,"anchor":{"kind":"verse","versionCode":"KJV","canonId":5},"body":"b","createdAt":1,"updatedAt":1},
            {"id":3,"anchor":{"kind":"verse","versionCode":"M_LXXG","canonId":19022001,"snippet":"x"},"body":"c","createdAt":1,"updatedAt":1}],
          "highlights":[{"id":1,"anchor":{"kind":"verse","versionCode":"KJV","canonId":43003016,"snippet":""},"color":"green","createdAt":1}],
          "collections":[{"id":1,"name":"L","entries":[{"kind":"note","id":2,"addedAt":1},{"kind":"note","id":3,"addedAt":1}]}]}"#;
        let (data, report) = convert(file, &Fake).unwrap();
        assert_eq!(data.notes.len(), 1, "module verse is kept");
        assert_eq!(report.skipped.get("workNotInContent"), Some(&1));
        assert_eq!(report.skipped.get("invalidEntry"), Some(&2), "bad canon ID and highlight without range");
        assert_eq!(report.skipped.get("collectionEntryMissing"), Some(&1));
        assert!(data.plans.is_none(), "no plans list: replace leaves plans alone");
    }

    #[test]
    fn memory_verses_of_missing_editions_are_counted() {
        let file = br#"{"formatVersion":3,"memorize":[
            {"anchor":{"kind":"verse","versionCode":"KJV","canonId":45008028},"tags":["Romans"],"box":1,"dueAt":1,"createdAt":1},
            {"anchor":{"kind":"verse","versionCode":"M_GONE1","canonId":45008028},"box":1,"dueAt":1,"createdAt":1}]}"#;
        let (data, report) = convert(file, &Fake).unwrap();
        let verses = data.memory.unwrap();
        assert_eq!((verses.len(), verses[0].deck.as_str()), (1, "Romans"));
        assert_eq!(report.skipped.get("editionMissing"), Some(&1));
    }

    #[test]
    fn utf16_offsets_become_character_offsets() {
        assert_eq!(char_offset("abc", 2), 2);
        assert_eq!(char_offset("a😀b", 3), 2);
        assert_eq!(char_offset("a😀b", 99), 3);
    }
}
