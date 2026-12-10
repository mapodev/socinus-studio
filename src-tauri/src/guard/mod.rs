//! Protection layer for protected content (PLAN §4.3, §9): read throttle and export rule.
//!
//! **Fixed interface** — other areas only call these functions:
//! - `check_read(kind, units)` before delivering protected text for display;
//! - `check_export(&request)` before every export (copy, share, PDF, slides, note export).
//!
//! Structure:
//! - [`policy`]: export rule v2: up to 40 chapters/sections per action with per-frame limits, a
//!   total cap and a share cap per work, cutting at word boundaries, one citation per frame.
//! - [`throttle`]: read and export throttles over a monotonic clock, HMAC-protected state file
//!   `guard.state` in the app data directory; tampering → strictest state.
//! - [`startup`]: release builds block protected content when a debug environment is detected.
//!
//! At startup the app calls [`init`] (data directory) and, after opening the content packages,
//! [`attach_content`].
//!
//! Error messages for pauses start with a stable marker (`[read-pause:<minutes>]`,
//! `[export-pause:<minutes>]`, `[guard-blocked]`) so the UI can show a localized text
//! (`guardMessage` in `src/ipc/api.ts`).

pub mod policy;
pub mod startup;
pub mod throttle;

use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
#[cfg(not(test))]
use std::sync::LazyLock;
use std::time::{Duration, Instant, SystemTime};

use parking_lot::{Mutex, RwLock};
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};

use crate::content::{ContentError, ContentStore, Db, Result};

pub use policy::{
    BlockInfo, Lookup, Whole, EXPORT_UNIT_CHARS, MAX_FRAMES, PROTECTED_QUOTE_LIMIT, RNT_CHAR_LIMIT, RNT_VERSE_LIMIT, TOTAL_CHAR_LIMIT,
    WHOLE_SHARE_PERCENT,
};

/// Kind of a read delivery of protected text.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ReadKind {
    /// A section of a work.
    WorkSection,
    /// A chapter of the Racovian NT.
    RntChapter,
    /// Footnotes/glossary of a section.
    Apparatus,
    /// An excerpt (hit list, passage guide), at most one paragraph.
    Excerpt,
    /// A dispute dossier in one language (`commands::dossier`); see [`check_dossier`].
    Dossier,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExportKind {
    Copy,
    Share,
    Pdf,
    Slides,
    NoteExport,
    /// Text handed to an AI client through the MCP server (`crate::mcp`).
    Ai,
    /// A protected chapter part read aloud in the reader (`commands::speech`).
    Speech,
}

/// Source of an export.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ExportSource {
    /// Bible text; `canon_ids` are the verses.
    Bible { version: String, canon_ids: Vec<i64> },
    /// Work text; blocks with optional character range [start, end).
    Work { work_id: i64, blocks: Vec<(i64, Option<(u32, u32)>)> },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    pub kind: ExportKind,
    pub sources: Vec<ExportSource>,
}

/// Result: the granted scope; the caller exports only what comes back here.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportGrant {
    pub sources: Vec<ExportSource>,
    /// Shortened by the rule (UI shows a notice; append " …" to a cut work quote).
    pub truncated: bool,
    /// The source must be attached to the exported text, whatever the copy format says.
    pub citation_required: bool,
    /// Citation for protected text and modules ("author, title – section" or edition title),
    /// all sources joined with "; ".
    pub citation: Option<String>,
    /// One source line per granted protected frame, so an export can print it next to each quote.
    pub citations: Vec<FrameCitation>,
}

/// Source line of one granted frame (RNT chapter or work section) with what it covers.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum FrameCitation {
    /// A chapter of a protected edition; `chapter` is `canon_id / 1000`.
    #[serde(rename_all = "camelCase")]
    Rnt { version: String, chapter: i64, canon_ids: Vec<i64>, citation: String },
    /// A section of a work.
    #[serde(rename_all = "camelCase")]
    Work { work_id: i64, section_id: i64, block_ids: Vec<i64>, citation: String },
}

impl ExportGrant {
    /// Source line of a granted work block.
    pub fn citation_for_block(&self, work_id: i64, block_id: i64) -> Option<&str> {
        self.citations.iter().find_map(|c| match c {
            FrameCitation::Work { work_id: w, block_ids, citation, .. } if *w == work_id && block_ids.contains(&block_id) => Some(citation.as_str()),
            _ => None,
        })
    }

    /// Source line of a granted protected verse.
    pub fn citation_for_verse(&self, version: &str, canon_id: i64) -> Option<&str> {
        self.citations.iter().find_map(|c| match c {
            FrameCitation::Rnt { version: v, canon_ids, citation, .. } if v == version && canon_ids.contains(&canon_id) => Some(citation.as_str()),
            _ => None,
        })
    }
}

// ---------------------------------------------------------------------------------------------
// State

struct GuardState {
    counters: throttle::Counters,
    store: Option<throttle::Store>,
    /// The last save succeeded, so the state file holds every stamp of this process.
    saved: bool,
    /// Debug indicators found (release); non-empty → protected content blocked.
    blocked: Vec<String>,
    /// Dossiers (id + language) charged in this process and when: opening one again within
    /// [`DOSSIER_RECHARGE`] is free.
    dossiers_seen: HashMap<String, Instant>,
    /// Protected units a re-rendering preview has shown, and when (see [`check_read_seen`]).
    previews_seen: HashMap<String, Instant>,
}

fn fresh_state() -> Mutex<GuardState> {
    Mutex::new(GuardState {
        counters: throttle::Counters::default(),
        store: None,
        saved: true,
        blocked: Vec::new(),
        dossiers_seen: HashMap::new(),
        previews_seen: HashMap::new(),
    })
}

#[cfg(not(test))]
static STATE: LazyLock<Mutex<GuardState>> = LazyLock::new(fresh_state);

/// Process-wide guard state. Unit tests get one state per test thread, so parallel tests that read
/// protected content do not consume each other's throttle budget.
#[cfg(not(test))]
fn state() -> &'static Mutex<GuardState> {
    &STATE
}

#[cfg(test)]
fn state() -> &'static Mutex<GuardState> {
    thread_local! {
        static STATE: &'static Mutex<GuardState> = Box::leak(Box::new(fresh_state()));
    }
    STATE.with(|s| *s)
}

static CONTENT: RwLock<Option<Arc<ContentStore>>> = RwLock::new(None);

/// Starts the protection layer: checks the environment and loads counters from `app_data_dir/guard.state`.
pub fn init(app_data_dir: &Path) -> throttle::LoadOutcome {
    let (key, build) = throttle::store_key();
    let store = throttle::Store::new(throttle::state_path(app_data_dir), key, &build).with_mirror(throttle::mirror_path(app_data_dir));
    let mut st = state().lock();
    st.blocked = startup::check_environment();
    if !st.blocked.is_empty() {
        log::warn!("guard: debug environment detected: {:?}", st.blocked);
    }
    let now = Instant::now();
    let outcome = store.load(&mut st.counters, now, SystemTime::now());
    if outcome == throttle::LoadOutcome::Tampered {
        log::warn!("guard: counter file tampered with, strictest state");
        let _ = store.save(&st.counters, now, SystemTime::now());
    }
    st.store = Some(store);
    outcome
}

/// Gives the export rule access to the opened content (verse lengths, blocks, citations).
pub fn attach_content(store: Arc<ContentStore>) {
    *CONTENT.write() = Some(store);
}

fn minutes(wait: Duration) -> u64 {
    wait.as_secs().div_ceil(60).max(1)
}

fn minutes_text(wait: Duration) -> String {
    match minutes(wait) {
        1 => "1 minute".into(),
        n => format!("{n} minutes"),
    }
}

fn blocked_error(found: &[String]) -> ContentError {
    ContentError::Other(format!(
        "[guard-blocked] Protected content is locked: developer tools or injected code detected ({}). Please restart Socinus Studio without these settings.",
        found.join(", ")
    ))
}

fn persist(st: &mut GuardState) {
    if let Some(store) = &st.store {
        st.saved = match store.save(&st.counters, Instant::now(), SystemTime::now()) {
            Ok(()) => true,
            Err(e) => {
                log::warn!("guard: counters not saved: {e}");
                false
            }
        };
    }
}

/// Exclusive lock over the state file while counters are read, checked and written, so the app and
/// the MCP server (`--mcp`, a second process) share one budget without losing each other's stamps.
fn lock_file(st: &GuardState) -> Option<std::fs::File> {
    let path = st.store.as_ref()?.path.with_extension("lock");
    let file = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(path).ok()?;
    file.lock().ok()?;
    Some(file)
}

/// Takes over the counters other processes wrote since the last check. Our own stamps are already in
/// the file (saved after every record); if the last save failed, the counters in memory stay.
fn sync(st: &mut GuardState) {
    let Some(store) = &st.store else { return };
    if !st.saved {
        return;
    }
    let mut disk = throttle::Counters::default();
    match store.load(&mut disk, Instant::now(), SystemTime::now()) {
        throttle::LoadOutcome::Restored | throttle::LoadOutcome::Tampered => st.counters = disk,
        throttle::LoadOutcome::Fresh => {}
    }
}

/// The counters could not be written (read-only or full disk, a locked state file): protected
/// text stays closed until saving works again, so a restart never brings back a full budget.
fn unsaved_error() -> ContentError {
    ContentError::Other(
        "[guard-unsaved] Protected content is paused: the reading counters cannot be saved (disk full or the app data folder is read-only).".into(),
    )
}

fn read_pause(wait: Duration) -> ContentError {
    ContentError::Other(format!(
        "[read-pause:{}] Reading pause: a lot of protected text was opened in a short time. Please continue in {}.",
        minutes(wait),
        minutes_text(wait)
    ))
}

fn export_pause(wait: Duration) -> ContentError {
    ContentError::Other(format!(
        "[export-pause:{}] Export pause: a lot of protected text was copied or shared in a short time. Please try again in {}.",
        minutes(wait),
        minutes_text(wait)
    ))
}

/// Checks `units` against the bucket `pick` chooses and records them; `pause` builds the error.
fn charge(
    pick: impl Fn(&mut throttle::Counters) -> &mut throttle::Bucket,
    units: u32,
    pause: fn(Duration) -> ContentError,
) -> Result<()> {
    let mut st = state().lock();
    if !st.blocked.is_empty() {
        return Err(blocked_error(&st.blocked));
    }
    let _file = lock_file(&st);
    sync(&mut st);
    let now = Instant::now();
    let bucket = pick(&mut st.counters);
    bucket.check(now, units).map_err(pause)?;
    bucket.record(now, units);
    persist(&mut st);
    if !st.saved {
        return Err(unsaved_error());
    }
    Ok(())
}

/// Checks whether `units` deliveries of kind `kind` are allowed now (read throttle) and records them.
pub fn check_read(kind: ReadKind, units: u32) -> Result<()> {
    charge(|c| c.read_bucket(kind), units, read_pause)
}

/// Units of kind `kind` recorded so far on this test thread (tests: per-verse charging).
#[cfg(test)]
pub fn read_units_recorded(kind: ReadKind) -> u32 {
    state().lock().counters.read_bucket(kind).recorded()
}

/// Opening the same dossier again within this span costs nothing (page, trainer, rebuttal and
/// the note view may all show it).
pub const DOSSIER_RECHARGE: Duration = Duration::from_secs(3600);

/// Read throttle for dispute dossiers (ADR 0002): counts **distinct** dossiers (`id` + language)
/// per hour and day, so moving between a handful of dossiers is free while paging through all of
/// them is slow. `Err` with `[read-pause:…]` when the budget is used up.
pub fn check_dossier(id: &str, lang: &str) -> Result<()> {
    let key = format!("{id}\u{1f}{lang}");
    {
        let mut st = state().lock();
        if !st.blocked.is_empty() {
            return Err(blocked_error(&st.blocked));
        }
        let now = Instant::now();
        st.dossiers_seen.retain(|_, t| now.saturating_duration_since(*t) < DOSSIER_RECHARGE);
        if st.dossiers_seen.contains_key(&key) {
            return Ok(());
        }
    }
    check_read(ReadKind::Dossier, 1)?;
    state().lock().dossiers_seen.insert(key, Instant::now());
    Ok(())
}

/// A preview that is rendered again after every edit (book builder) shows the same protected
/// units again; within this span that costs nothing.
pub const PREVIEW_RECHARGE: Duration = Duration::from_secs(3600);

/// Read throttle for re-rendering previews: charges `kind` once per unit `key` (e.g. one Racovian
/// NT chapter, one work excerpt) not shown within [`PREVIEW_RECHARGE`]. New units are charged
/// together and only remembered when the charge passed. `Err` with `[read-pause:…]` as
/// [`check_read`].
pub fn check_read_seen(kind: ReadKind, keys: &[String]) -> Result<()> {
    let fresh: Vec<String> = {
        let mut st = state().lock();
        if !st.blocked.is_empty() {
            return Err(blocked_error(&st.blocked));
        }
        let now = Instant::now();
        st.previews_seen.retain(|_, t| now.saturating_duration_since(*t) < PREVIEW_RECHARGE);
        let mut fresh: Vec<String> = keys.iter().filter(|k| !st.previews_seen.contains_key(k.as_str())).cloned().collect();
        fresh.sort_unstable();
        fresh.dedup();
        fresh
    };
    if fresh.is_empty() {
        return Ok(());
    }
    check_read(kind, fresh.len() as u32)?;
    let now = Instant::now();
    let mut st = state().lock();
    for k in fresh {
        st.previews_seen.insert(k, now);
    }
    Ok(())
}

/// Test hook: locks protected content in this test thread as a debug environment would.
#[cfg(test)]
pub fn block_for_test(found: Vec<String>) {
    state().lock().blocked = found;
}

/// Export rate limit for dispute-dossier text (`throttle::DOSSIER_EXPORT_WINDOWS`): `chars`
/// characters in units of [`EXPORT_UNIT_CHARS`]. Nothing is charged for no text.
pub fn check_dossier_export(chars: usize) -> Result<()> {
    if chars == 0 {
        return Ok(());
    }
    let units = chars.div_ceil(EXPORT_UNIT_CHARS).min(u32::MAX as usize) as u32;
    charge(|c| &mut c.dossier_export, units, export_pause)
}

/// Applies the export rule and the export rate limit. Free texts are not counted.
pub fn check_export(request: &ExportRequest) -> Result<ExportGrant> {
    let content = CONTENT.read().clone();
    let eval = match &content {
        Some(store) => policy::evaluate(request, store.as_ref())?,
        None => policy::evaluate(request, &NoContent)?,
    };
    if !eval.has_protected {
        return Ok(eval.grant);
    }
    let mut st = state().lock();
    if !st.blocked.is_empty() {
        return Err(blocked_error(&st.blocked));
    }
    let _file = lock_file(&st);
    sync(&mut st);
    let now = Instant::now();
    let units = eval.units();
    if let Err(wait) = st.counters.export.check(now, units) {
        return Err(export_pause(wait));
    }
    st.counters.export.record(now, units);
    persist(&mut st);
    if !st.saved {
        return Err(unsaved_error());
    }
    Ok(eval.grant)
}

// ---------------------------------------------------------------------------------------------
// Content access for the rule

/// Without opened content: nothing protected can be found.
struct NoContent;

impl Lookup for NoContent {
    fn verse_len(&self, _: &str, _: i64) -> Option<usize> {
        None
    }
    fn block(&self, _: i64, _: i64) -> Option<BlockInfo> {
        None
    }
    fn work_citation(&self, _: i64, _: i64) -> Option<String> {
        None
    }
    fn version_title(&self, _: &str) -> Option<String> {
        None
    }
    fn chapter_citation(&self, _: &str, _: i64) -> Option<String> {
        None
    }
    fn whole_len(&self, _: &Whole) -> Option<usize> {
        None
    }
}

/// Text of a block from its JSON (`{"text": …}`).
pub fn block_text(json: &str) -> String {
    serde_json::from_str::<serde_json::Value>(json)
        .ok()
        .and_then(|v| v.get("text").and_then(|t| t.as_str()).map(str::to_string))
        .unwrap_or_default()
}

fn version_db(code: &str) -> Db {
    crate::commands::bible::locate_version(code)
}

impl Lookup for ContentStore {
    fn verse_len(&self, version: &str, canon_id: i64) -> Option<usize> {
        self.with(version_db(version), |c| {
            Ok(c.query_row(
                "SELECT v.text FROM verse v JOIN version x ON x.id = v.version_id WHERE x.code = ?1 AND v.canon_id = ?2",
                rusqlite::params![version, canon_id],
                |r| r.get::<_, String>(0),
            )
            .optional()?)
        })
        .ok()
        .flatten()
        .map(|t| t.chars().count())
    }

    fn block(&self, work_id: i64, block_id: i64) -> Option<BlockInfo> {
        self.with(Db::Library, |c| {
            Ok(c.query_row(
                "SELECT b.section_id, b.json FROM block b JOIN section s ON s.id = b.section_id WHERE b.id = ?2 AND s.work_id = ?1",
                rusqlite::params![work_id, block_id],
                |r| Ok(BlockInfo { section_id: r.get(0)?, text: block_text(&r.get::<_, String>(1)?) }),
            )
            .optional()?)
        })
        .ok()
        .flatten()
    }

    fn work_citation(&self, work_id: i64, section_id: i64) -> Option<String> {
        self.with(Db::Library, |c| {
            Ok(c.query_row(
                "SELECT w.author, w.title, s.title FROM work w JOIN section s ON s.work_id = w.id WHERE w.id = ?1 AND s.id = ?2",
                rusqlite::params![work_id, section_id],
                |r| {
                    let author: Option<String> = r.get(0)?;
                    let title: String = r.get(1)?;
                    let section: Option<String> = r.get(2)?;
                    let mut s = match author {
                        Some(a) if !a.trim().is_empty() => format!("{a}, {title}"),
                        _ => title,
                    };
                    if let Some(sec) = section.filter(|t| !t.trim().is_empty()) {
                        s.push_str(" – ");
                        s.push_str(&sec);
                    }
                    Ok(s)
                },
            )
            .optional()?)
        })
        .ok()
        .flatten()
    }

    fn version_title(&self, code: &str) -> Option<String> {
        let (title, notice) = self
            .with(version_db(code), |c| {
                Ok(c.query_row(
                    "SELECT title, COALESCE(NULLIF(attribution, ''), license_text, '') FROM version WHERE code = ?1",
                    [code],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?.unwrap_or_default())),
                )
                .optional()?)
            })
            .ok()
            .flatten()?;
        // Imported Bibles carry their licence notice into every export.
        let notice = notice.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("");
        if crate::modules::is_module_code(code) && !notice.is_empty() {
            let short: String = notice.chars().take(160).collect();
            Some(format!("{title} ({short})"))
        } else {
            Some(title)
        }
    }

    fn chapter_citation(&self, version: &str, chapter: i64) -> Option<String> {
        let (title, lang): (String, String) = self
            .with(version_db(version), |c| {
                Ok(c.query_row("SELECT title, lang FROM version WHERE code = ?1", [version], |r| Ok((r.get(0)?, r.get(1)?))).optional()?)
            })
            .ok()
            .flatten()?;
        let (book, number) = (chapter / 1000, chapter % 1000);
        let abbr: Option<String> = self
            .with(Db::Bible, |c| {
                Ok(c.query_row("SELECT abbr_de, abbr_en FROM book WHERE id = ?1", [book], |r| {
                    let (de, en): (String, String) = match crate::modules::canon::display_abbr(book) {
                        Some((de, en)) => (de.to_string(), en.to_string()),
                        None => (r.get(0)?, r.get(1)?),
                    };
                    Ok(if lang == "de" { de } else { en })
                })
                .optional()?)
            })
            .ok()
            .flatten();
        Some(format!("{title} – {} {number}", abbr.unwrap_or_else(|| book.to_string())))
    }

    fn whole_len(&self, whole: &Whole) -> Option<usize> {
        let n: Option<i64> = match whole {
            Whole::Work(work_id) => self.with(Db::Library, |c| {
                Ok(c.query_row(
                    "SELECT SUM(length(json_extract(b.json, '$.text'))) FROM block b JOIN section s ON s.id = b.section_id WHERE s.work_id = ?1",
                    [work_id],
                    |r| r.get(0),
                )?)
            }),
            Whole::Book { version, book } => self.with(version_db(version), |c| {
                Ok(c.query_row(
                    "SELECT SUM(length(v.text)) FROM verse v JOIN version x ON x.id = v.version_id
                      WHERE x.code = ?1 AND v.canon_id BETWEEN ?2 * 1000000 AND ?2 * 1000000 + 999999",
                    rusqlite::params![version, book],
                    |r| r.get(0),
                )?)
            }),
        }
        .ok()
        .flatten();
        n.map(|n| n.max(0) as usize)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grant_serializes_for_the_ui() {
        let g = ExportGrant {
            sources: vec![ExportSource::Work { work_id: 1, blocks: vec![(2, Some((0, 5)))] }],
            truncated: true,
            citation_required: true,
            citation: Some("X".into()),
            citations: vec![
                FrameCitation::Work { work_id: 1, section_id: 9, block_ids: vec![2], citation: "A, W – S".into() },
                FrameCitation::Rnt { version: "RNT1630".into(), chapter: 43_003, canon_ids: vec![43_003_016], citation: "R – Joh 3".into() },
            ],
        };
        let v = serde_json::to_value(&g).unwrap();
        assert_eq!(v["truncated"], true);
        assert_eq!(v["citationRequired"], true);
        assert_eq!(v["sources"][0]["type"], "work");
        assert_eq!(v["citations"][0], serde_json::json!({ "type": "work", "workId": 1, "sectionId": 9, "blockIds": [2], "citation": "A, W – S" }));
        assert_eq!(v["citations"][1]["canonIds"], serde_json::json!([43_003_016]));
        assert_eq!(g.citation_for_block(1, 2), Some("A, W – S"));
        assert_eq!(g.citation_for_block(1, 3), None);
        assert_eq!(g.citation_for_verse("RNT1630", 43_003_016), Some("R – Joh 3"));
    }

    #[test]
    fn free_export_without_content_passes() {
        let req = ExportRequest {
            kind: ExportKind::Copy,
            sources: vec![ExportSource::Bible { version: "KJV".into(), canon_ids: vec![43_003_016] }],
        };
        let g = check_export(&req).unwrap();
        assert!(!g.truncated);
        assert!(!g.citation_required);
    }

    #[test]
    fn read_throttle_reports_a_localizable_pause() {
        check_read(ReadKind::WorkSection, 40).unwrap();
        let err = check_read(ReadKind::WorkSection, 1).unwrap_err().to_string();
        assert!(err.starts_with("[read-pause:1]"), "{err}");
    }

    /// Dossiers count once per hour each: moving between a few is free, a 21st distinct one in the
    /// hour pauses.
    #[test]
    fn dossiers_count_distinct_per_hour() {
        for i in 0..20 {
            check_dossier(&format!("d{i}"), "de").unwrap();
        }
        for _ in 0..50 {
            check_dossier("d3", "de").unwrap();
        }
        let err = check_dossier("d20", "de").unwrap_err().to_string();
        assert!(err.starts_with("[read-pause:"), "{err}");
        assert!(check_dossier("d0", "en").is_err(), "another language is another dossier");
        assert!(check_dossier("d0", "de").is_ok());
    }

    /// A re-rendered preview charges each protected unit once per hour: editing a book with the
    /// same chapters again and again never pauses, 40 new chapters in a minute still do.
    #[test]
    fn previews_charge_each_unit_once() {
        let keys: Vec<String> = (0..3).map(|i| format!("rnt:{i}")).collect();
        for _ in 0..100 {
            check_read_seen(ReadKind::RntChapter, &keys).unwrap();
        }
        assert_eq!(read_units_recorded(ReadKind::RntChapter), 3);
        let more: Vec<String> = (3..40).map(|i| format!("rnt:{i}")).collect();
        check_read_seen(ReadKind::RntChapter, &more).unwrap();
        let err = check_read_seen(ReadKind::RntChapter, &["rnt:40".to_string()]).unwrap_err().to_string();
        assert!(err.starts_with("[read-pause:"), "{err}");
        assert!(check_read_seen(ReadKind::RntChapter, &keys).is_ok(), "already shown units stay free");
    }

    #[test]
    fn dossier_export_has_its_own_pot() {
        check_dossier_export(0).unwrap();
        check_dossier_export(TOTAL_CHAR_LIMIT).unwrap();
        let err = check_dossier_export(TOTAL_CHAR_LIMIT).unwrap_err().to_string();
        assert!(err.starts_with("[export-pause:"), "{err}");
        // The pot for protected works and the RNT is untouched.
        assert!(state().lock().counters.export.check(Instant::now(), 300).is_ok());
    }

    /// The app and the MCP server are two processes with one `guard.state`: stamps written by the
    /// other process count here, and ours reach the file for the other one.
    #[test]
    fn counters_are_shared_with_another_process() {
        let dir = std::env::temp_dir().join(format!("sozzini-guard-shared-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        init(&dir);
        let (key, build) = throttle::store_key();
        let other = throttle::Store::new(throttle::state_path(&dir), key, &build);
        let (now, wall) = (Instant::now(), SystemTime::now());
        let mut theirs = throttle::Counters::default();
        theirs.read_bucket(ReadKind::WorkSection).record(now, 39);
        other.save(&theirs, now, wall).unwrap();

        check_read(ReadKind::WorkSection, 1).unwrap();
        let err = check_read(ReadKind::WorkSection, 1).unwrap_err().to_string();
        assert!(err.starts_with("[read-pause:"), "{err}");

        let mut seen = throttle::Counters::default();
        assert_eq!(other.load(&mut seen, Instant::now(), SystemTime::now()), throttle::LoadOutcome::Restored);
        assert!(seen.read_bucket(ReadKind::WorkSection).check(Instant::now(), 1).is_err(), "our stamp is in the file");
        state().lock().store = None;
    }

    /// QA 0.4.0 R2-N1: when the counters cannot be saved (here the app data folder is read-only,
    /// like a state file locked with `chflags uchg`), protected reads and exports stop instead of
    /// running on a budget that a restart would reset; they work again once saving works.
    #[cfg(unix)]
    #[test]
    fn unsaved_counters_close_protected_reads() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("sozzini-guard-unsaved-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        init(&dir);
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o555)).unwrap();
        let err = check_read(ReadKind::WorkSection, 1).unwrap_err().to_string();
        assert!(err.starts_with("[guard-unsaved]"), "{err}");
        let err = check_dossier_export(10).unwrap_err().to_string();
        assert!(err.starts_with("[guard-unsaved]"), "{err}");
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
        check_read(ReadKind::WorkSection, 1).unwrap();
        state().lock().store = None;
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn block_text_reads_json() {
        assert_eq!(block_text(r#"{"text":"Hallo","marks":[]}"#), "Hallo");
        assert_eq!(block_text("garbage"), "");
    }

    #[test]
    fn release_build_has_no_devtools_feature() {
        let manifest = include_str!("../../Cargo.toml");
        let tauri_line = manifest.lines().find(|l| l.trim_start().starts_with("tauri =")).expect("tauri dependency");
        assert!(!tauri_line.contains("devtools"), "Cargo feature devtools must not be enabled: {tauri_line}");
    }

    /// Window patterns of a capability as Tauri matches them (glob; only a trailing `*` is used).
    fn pattern_matches(pattern: &str, label: &str) -> bool {
        match pattern.strip_suffix('*') {
            Some(prefix) => label.starts_with(prefix),
            None => pattern == label,
        }
    }

    /// Core and plugin permissions only for the workspace windows (`main`, `win-<n>`) with the
    /// local origin; the presentation window keeps its own event-only capability. Capabilities do
    /// not govern app commands (no app manifest): those are enforced per window label in
    /// `commands::handler()` (`commands::command_allowed`), checked at the end.
    #[test]
    fn capabilities_and_command_allowlist_limit_ipc_to_workspace_windows() {
        let caps: serde_json::Value = serde_json::from_str(include_str!("../../capabilities/default.json")).unwrap();
        assert_eq!(caps["windows"], serde_json::json!(["main", "win-*"]));
        assert_eq!(caps["local"], true);
        assert!(caps.get("remote").is_none(), "no remote origins");
        assert!(caps.get("webviews").is_none(), "no extra webviews");
        // Focus mode may put a workspace window into full screen (and only a workspace window).
        assert!(caps["permissions"].as_array().unwrap().iter().any(|p| p == "core:window:allow-set-fullscreen"));
        let patterns: Vec<&str> = caps["windows"].as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect();
        let allowed = |label: &str| patterns.iter().any(|p| pattern_matches(p, label));
        for label in ["main", "win-2", "win-17"] {
            assert!(allowed(label), "{label}");
            assert!(crate::windows::is_workspace_label(label), "{label} is a window the app creates");
        }
        for label in ["present", "popup", "main2", "settings", ""] {
            assert!(!allowed(label), "{label} must not get the workspace capability");
        }
        // Every label the pattern admits is one the app creates only for workspace windows.
        assert!(crate::windows::is_workspace_label("win-3") && !crate::windows::is_workspace_label("win-x"));

        let present: serde_json::Value = serde_json::from_str(include_str!("../../capabilities/present.json")).unwrap();
        assert_eq!(present["windows"], serde_json::json!(["present"]));
        assert!(present.get("remote").is_none(), "no remote origins");
        let perms: Vec<&str> = present["permissions"].as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect();
        assert_eq!(perms, ["core:event:allow-listen", "core:event:allow-unlisten", "core:event:allow-emit-to"]);

        // The real gate for app commands: the label check in the command handler.
        use crate::commands::command_allowed;
        for label in ["main", "win-2"] {
            assert!(command_allowed(label, "get_chapter") && command_allowed(label, "dossier_get"));
        }
        for label in ["present", "popup", "main2", "settings", ""] {
            assert!(!command_allowed(label, "get_chapter") && !command_allowed(label, "share_protected"), "{label}");
        }
        assert!(command_allowed("quick", "quick_lookup") && !command_allowed("quick", "get_work_section"));
    }
}

#[cfg(all(test, has_material))]
mod content_tests {
    use super::*;

    fn store() -> Option<ContentStore> {
        let dir = crate::content::locate_content_dir(None)?;
        Some(ContentStore::open(&dir).expect("open package"))
    }

    /// The share rule's totals and the per-frame citations on the real package.
    #[test]
    fn whole_lengths_and_chapter_citations() {
        let Some(s) = store() else { return };
        let blocks: Vec<(i64, String)> = s
            .with(Db::Library, |c| {
                let mut stmt = c.prepare("SELECT s.work_id, b.json FROM block b JOIN section s ON s.id = b.section_id")?;
                let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<std::result::Result<Vec<_>, _>>()?;
                Ok(rows)
            })
            .unwrap();
        let mut sums: std::collections::BTreeMap<i64, usize> = std::collections::BTreeMap::new();
        for (w, json) in &blocks {
            *sums.entry(*w).or_default() += block_text(json).chars().count();
        }
        let t0 = Instant::now();
        for (w, n) in &sums {
            assert_eq!(s.whole_len(&Whole::Work(*w)), Some(*n), "work {w}: SQL length equals the Rust character count");
        }
        let per_work = t0.elapsed() / sums.len() as u32;
        assert!(per_work < Duration::from_millis(20), "{per_work:?} per work total");
        let mut sizes: Vec<usize> = sums.values().copied().collect();
        sizes.sort_unstable();
        eprintln!(
            "{} works; characters: median {}, 90 % {}, largest {}; {} works above 900,000; {per_work:?} per total",
            sizes.len(),
            sizes[sizes.len() / 2],
            sizes[sizes.len() * 9 / 10],
            sizes[sizes.len() - 1],
            sizes.iter().filter(|n| **n > 900_000).count()
        );
        assert_eq!(s.whole_len(&Whole::Work(-1)), None, "unknown work: no total, nothing granted");

        let john = s.whole_len(&Whole::Book { version: "RNT1630".into(), book: 43 }).unwrap();
        let jude = s.whole_len(&Whole::Book { version: "RNT1630".into(), book: 65 }).unwrap();
        assert!(john > 50_000 && jude > 1_000 && jude < john, "John {john}, Jude {jude}");
        eprintln!("RNT1630: John {john} characters, Jude {jude}");
        assert_eq!(s.chapter_citation("RNT1630", 43_003).as_deref(), Some("Das Neue Testament (Raków 1630) – Joh 3"));
    }
}
