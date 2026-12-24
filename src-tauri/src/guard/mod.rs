//! Protection layer for protected content (PLAN §4.3, §9): read throttle and export rule.
//! Protected content is the works and everything else from `library.szdb`/`studio.szdb`; no Bible
//! edition is protected since 2026-12-14 (the Racovian NT 1630 is free like LUT1912).
//!
//! **Fixed interface** — other areas only call these functions:
//! - `check_read(kind, units)` before delivering protected text for display;
//! - `check_export(&request)` before every export (copy, share, PDF, slides, note export);
//!   `evaluate_export` + `PendingExport::commit` where the output is produced before it is
//!   written (counted only once it exists), `check_export_once` for a quote shown again and again.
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
    BlockInfo, Lookup, Whole, EXPORT_UNIT_CHARS, MAX_FRAMES, PROTECTED_QUOTE_LIMIT, TOTAL_CHAR_LIMIT, WHOLE_SHARE_PERCENT,
};

/// Kind of a read delivery of protected text.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ReadKind {
    /// A section of a work.
    WorkSection,
    /// Unused: no edition is charged per chapter since 2026-12-14. Kept for `guard.state`
    /// compatibility (state-file key `rntChapter`).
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
    /// A chapter part read aloud in the reader (`commands::speech`).
    Speech,
    /// Text put on air in the Live Studio (`commands::live::live_quote`, livestream PLAN §3):
    /// one "put on air" is one export action under the same limits.
    Stream,
}

/// Source of an export.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ExportSource {
    /// Bible text; `canon_ids` are the verses (every Bible edition is free).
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

/// Source line of one granted frame (a work section) with what it covers.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum FrameCitation {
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
}

// ---------------------------------------------------------------------------------------------
// State

struct GuardState {
    counters: throttle::Counters,
    store: Option<throttle::Store>,
    /// The last save succeeded, so the state file holds every stamp of this process.
    saved: bool,
    /// The state files as of our last load or save: unchanged on disk means nobody else wrote,
    /// and the counters in memory are current (no read, HMAC check and parse per charge).
    disk: Option<throttle::FileSignature>,
    /// Debug indicators found (release); non-empty → protected content blocked.
    blocked: Vec<String>,
    /// Dossiers (id + language) charged in this process and when: opening one again within
    /// [`DOSSIER_RECHARGE`] is free.
    dossiers_seen: HashMap<String, Instant>,
    /// Protected units a re-rendering preview has shown, and when (see [`check_read_seen`]).
    previews_seen: HashMap<String, Instant>,
    /// Quotes shown again and again (slide decks), and when they were counted ([`check_export_once`]).
    exports_seen: HashMap<String, Instant>,
}

fn fresh_state() -> Mutex<GuardState> {
    Mutex::new(GuardState {
        counters: throttle::Counters::default(),
        store: None,
        saved: true,
        disk: None,
        blocked: Vec::new(),
        dossiers_seen: HashMap::new(),
        previews_seen: HashMap::new(),
        exports_seen: HashMap::new(),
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
    st.disk = None;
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
        (st.saved, st.disk) = match store.save(&st.counters, Instant::now(), SystemTime::now()) {
            Ok(()) => (true, Some(store.signature())),
            Err(e) => {
                log::warn!("guard: counters not saved: {e}");
                (false, None)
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
    let sig = store.signature();
    if st.disk.as_ref() == Some(&sig) {
        return;
    }
    let mut disk = throttle::Counters::default();
    match store.load(&mut disk, Instant::now(), SystemTime::now()) {
        throttle::LoadOutcome::Restored | throttle::LoadOutcome::Tampered => st.counters = disk,
        throttle::LoadOutcome::Fresh => {}
    }
    st.disk = Some(sig);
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

/// Export units recorded so far on this test thread.
#[cfg(test)]
pub fn export_units_recorded() -> u32 {
    state().lock().counters.export.recorded()
}

/// Debug builds only (QA command `qa_guard_units`, livestream PLAN §13.5 acceptance): the units the
/// export, dossier-read and dossier-export counters hold now, as `(export, dossier, dossier_export)`,
/// with the stamps the MCP process wrote taken over first. Release builds have no such reader (the
/// release tests run in the release profile: there only the test binary has it).
#[cfg(any(debug_assertions, test))]
pub fn qa_units() -> (u32, u32, u32) {
    let mut st = state().lock();
    let _file = lock_file(&st);
    sync(&mut st);
    let c = &mut st.counters;
    (c.export.recorded(), c.read_bucket(ReadKind::Dossier).recorded(), c.dossier_export.recorded())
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

/// Read throttle for re-rendering previews: charges `kind` once per unit `key` (e.g. one
/// work excerpt) not shown within [`PREVIEW_RECHARGE`]. New units are charged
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

/// Front matter of an edition (`version_intro`: preface, title page, notes on the signs) in an
/// export of that edition: allowed for a free edition (`policy::version_protection`), refused
/// for a protected one and while the guard is locked (owner decision 2026-12-17: the RNT 1630
/// reading edition carries its preface). Free, so nothing is counted.
pub fn check_edition_matter(version: &str) -> Result<()> {
    {
        let st = state().lock();
        if !st.blocked.is_empty() {
            return Err(blocked_error(&st.blocked));
        }
    }
    if policy::version_protection(version)? {
        return Err(ContentError::Other(format!("[edition-matter-protected] the front matter of {version} is not exported")));
    }
    Ok(())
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

/// A dossier excerpt of `chars` characters on air (livestream PLAN §13.8) as one action: the
/// dossier read throttle ([`check_dossier`]: distinct dossiers), the dossier export pot
/// ([`check_dossier_export`]) and the export budget ([`check_export_chars`]) are all checked first
/// and recorded together, so a refusal by any of them counts nothing in the others. Errors in that
/// order (`[read-pause:…]`, then `[export-pause:…]`).
pub fn check_dossier_on_air(id: &str, lang: &str, chars: usize) -> Result<()> {
    let key = format!("{id}\u{1f}{lang}");
    let units = chars.div_ceil(EXPORT_UNIT_CHARS).min(u32::MAX as usize) as u32;
    let mut st = state().lock();
    if !st.blocked.is_empty() {
        return Err(blocked_error(&st.blocked));
    }
    let now = Instant::now();
    st.dossiers_seen.retain(|_, t| now.saturating_duration_since(*t) < DOSSIER_RECHARGE);
    // Buckets count at least one unit per call: nothing new read or no text is not checked at all.
    let read = !st.dossiers_seen.contains_key(&key);
    if !read && units == 0 {
        return Ok(());
    }
    let _file = lock_file(&st);
    sync(&mut st);
    let c = &mut st.counters;
    if read {
        c.read_bucket(ReadKind::Dossier).check(now, 1).map_err(read_pause)?;
    }
    if units > 0 {
        c.dossier_export.check(now, units).map_err(export_pause)?;
        c.export.check(now, units).map_err(export_pause)?;
    }
    if read {
        c.read_bucket(ReadKind::Dossier).record(now, 1);
    }
    if units > 0 {
        c.dossier_export.record(now, units);
        c.export.record(now, units);
    }
    persist(&mut st);
    if !st.saved {
        return Err(unsaved_error());
    }
    st.dossiers_seen.insert(key, now);
    Ok(())
}

/// Export rate limit for protected text that leaves in pieces the export rule does not evaluate:
/// search excerpts handed to an AI client by the MCP server (`crate::mcp::tools`). `chars`
/// characters in units of [`EXPORT_UNIT_CHARS`] on the export budget the app shares, so excerpts
/// carry no more out per hour and day than quotes do. Nothing is charged for no text.
pub fn check_export_chars(chars: usize) -> Result<()> {
    if chars == 0 {
        return Ok(());
    }
    let units = chars.div_ceil(EXPORT_UNIT_CHARS).min(u32::MAX as usize) as u32;
    charge(|c| &mut c.export, units, export_pause)
}

/// Applies the export rule and the export rate limit. Free texts are not counted.
pub fn check_export(request: &ExportRequest) -> Result<ExportGrant> {
    let (grant, pending) = evaluate_export(request)?;
    pending.commit()?;
    Ok(grant)
}

/// Export units the rule granted but that are not counted yet ([`evaluate_export`]). Dropping it
/// counts nothing: an export that failed before anything was written costs no budget.
#[must_use = "an export is only counted by `PendingExport::commit`"]
#[derive(Debug, Default)]
pub struct PendingExport {
    units: u32,
}

impl PendingExport {
    /// Test hook: an evaluated export of `units` units.
    #[cfg(test)]
    pub fn for_test(units: u32) -> PendingExport {
        PendingExport { units }
    }

    /// Counts the export (rate limit checked again: another window may have exported meanwhile).
    pub fn commit(self) -> Result<()> {
        if self.units == 0 {
            return Ok(());
        }
        charge(|c| &mut c.export, self.units, export_pause)
    }
}

/// The export rule and a check of the export rate limit, without counting: for exports that are
/// produced first (a PDF typeset) and counted with [`PendingExport::commit`] right before the
/// file is written, so a failed typesetting never uses up the budget. Everything else uses
/// [`check_export`].
pub fn evaluate_export(request: &ExportRequest) -> Result<(ExportGrant, PendingExport)> {
    let (grant, units) = evaluate_rule(request)?;
    if units == 0 {
        return Ok((grant, PendingExport::default()));
    }
    let mut st = state().lock();
    if !st.blocked.is_empty() {
        return Err(blocked_error(&st.blocked));
    }
    let _file = lock_file(&st);
    sync(&mut st);
    st.counters.export.check(Instant::now(), units).map_err(export_pause)?;
    Ok((grant, PendingExport { units }))
}

/// The export rule alone (no rate limit, no state): the grant and the units it would count
/// (0 when nothing protected is in it).
fn evaluate_rule(request: &ExportRequest) -> Result<(ExportGrant, u32)> {
    let content = CONTENT.read().clone();
    let eval = match &content {
        Some(store) => policy::evaluate(request, store.as_ref())?,
        None => policy::evaluate(request, &NoContent)?,
    };
    let units = if eval.has_protected { eval.units() } else { 0 };
    Ok((eval.grant, units))
}

/// Showing the same quote again within this span is free ([`check_export_once`]).
pub const EXPORT_RECHARGE: Duration = Duration::from_secs(3600);

/// [`check_export`] for an output that is shown again and again (a slide deck reopened, a quote
/// slide resolved after loading): the rule is applied every time, but the units are counted once
/// per `key` (one quote with its range) within [`EXPORT_RECHARGE`]. The real export (PDF, PNG)
/// goes through [`check_export`] and is always counted.
pub fn check_export_once(request: &ExportRequest, key: &str) -> Result<ExportGrant> {
    check_exports_once(&[(request, key)]).pop().unwrap_or_else(|| Err(ContentError::Other("[internal] export check returned no result".into())))
}

/// [`check_export_once`] for many outputs at once (a slide deck resolving all its quotes): the
/// rule per item, then one lock, one state-file sync and one save for the whole batch instead of a
/// round of file I/O under the global lock per quote. Items are counted in order, so the outcome
/// is the same as asking one by one: once the budget is used up, the remaining new ones pause.
pub fn check_exports_once(items: &[(&ExportRequest, &str)]) -> Vec<Result<ExportGrant>> {
    let rules: Vec<Result<(ExportGrant, u32)>> = items.iter().map(|(request, _)| evaluate_rule(request)).collect();
    let charges: Vec<(u32, &str)> = rules.iter().zip(items).map(|(r, (_, key))| (r.as_ref().map_or(0, |(_, u)| *u), *key)).collect();
    let counted = count_once(&charges);
    rules
        .into_iter()
        .zip(counted)
        .map(|(rule, counted)| {
            let (grant, _) = rule?;
            counted?;
            Ok(grant)
        })
        .collect()
}

/// Counts `units` per `key` unless the key was counted within [`EXPORT_RECHARGE`] (or earlier in
/// this batch); items with 0 units are free. One state-file round for all of them.
fn count_once(items: &[(u32, &str)]) -> Vec<Result<()>> {
    let mut out: Vec<Result<()>> = items.iter().map(|_| Ok(())).collect();
    if items.iter().all(|(units, _)| *units == 0) {
        return out;
    }
    let mut st = state().lock();
    if !st.blocked.is_empty() {
        for (slot, (units, _)) in out.iter_mut().zip(items) {
            if *units > 0 {
                *slot = Err(blocked_error(&st.blocked));
            }
        }
        return out;
    }
    let now = Instant::now();
    st.exports_seen.retain(|_, t| now.saturating_duration_since(*t) < EXPORT_RECHARGE);
    if items.iter().all(|(units, key)| *units == 0 || st.exports_seen.contains_key(*key)) {
        return out;
    }
    let _file = lock_file(&st);
    sync(&mut st);
    // Items counted now, and later items with a key counted now (free, but only if the save holds).
    let mut fresh: HashMap<&str, Vec<usize>> = HashMap::new();
    for (i, (units, key)) in items.iter().enumerate() {
        if *units == 0 || st.exports_seen.contains_key(*key) {
            continue;
        }
        if let Some(same) = fresh.get_mut(key) {
            same.push(i);
            continue;
        }
        match st.counters.export.check(now, *units) {
            Ok(()) => {
                st.counters.export.record(now, *units);
                fresh.insert(*key, vec![i]);
            }
            Err(wait) => out[i] = Err(export_pause(wait)),
        }
    }
    if fresh.is_empty() {
        return out;
    }
    persist(&mut st);
    if !st.saved {
        for i in fresh.values().flatten() {
            out[*i] = Err(unsaved_error());
        }
        return out;
    }
    if st.exports_seen.len() + fresh.len() > MAX_EXPORTS_SEEN {
        st.exports_seen.clear();
    }
    let stamped = Instant::now();
    for key in fresh.into_keys() {
        st.exports_seen.insert(key.to_string(), stamped);
    }
    out
}

/// Keys [`check_export_once`] remembers at most (more only within an hour of heavy use).
const MAX_EXPORTS_SEEN: usize = 20_000;

// ---------------------------------------------------------------------------------------------
// Content access for the rule

/// Without opened content: nothing protected can be found.
struct NoContent;

impl Lookup for NoContent {
    fn block(&self, _: i64, _: i64) -> Option<BlockInfo> {
        None
    }
    fn work_citation(&self, _: i64, _: i64) -> Option<String> {
        None
    }
    fn version_title(&self, _: &str) -> Option<String> {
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

    fn whole_len(&self, whole: &Whole) -> Option<usize> {
        let Whole::Work(work_id) = whole;
        let key = (self.generation, *work_id);
        if let Some(n) = WHOLE_LENS.lock().as_ref().and_then(|m| m.get(&key).copied()) {
            return Some(n);
        }
        let n: Option<i64> = self
            .with(Db::Library, |c| {
                Ok(c.query_row(
                    "SELECT SUM(length(json_extract(b.json, '$.text'))) FROM block b JOIN section s ON s.id = b.section_id WHERE s.work_id = ?1",
                    [work_id],
                    |r| r.get(0),
                )?)
            })
            .ok()
            .flatten();
        let n = n.map(|n| n.max(0) as usize)?;
        remember_whole_len(key, n);
        Some(n)
    }
}

/// Total protected characters per work, by content generation: the share rule needs it on every
/// export check (each slide quote, share card, citation), and it scans every block of the work.
/// The content of a generation never changes, so it is computed once.
static WHOLE_LENS: Mutex<Option<HashMap<(u64, i64), usize>>> = Mutex::new(None);

/// Works whose total is kept at most (more than the library holds).
const MAX_WHOLE_LENS: usize = 10_000;

fn remember_whole_len(key: (u64, i64), n: usize) {
    remember_in(WHOLE_LENS.lock().get_or_insert_with(HashMap::new), key, n);
}

fn remember_in(map: &mut HashMap<(u64, i64), usize>, key: (u64, i64), n: usize) {
    // A new content generation (an update was opened): totals of the old one are gone.
    map.retain(|(g, _), _| *g == key.0);
    if map.len() >= MAX_WHOLE_LENS {
        map.clear();
    }
    map.insert(key, n);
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
            citations: vec![FrameCitation::Work { work_id: 1, section_id: 9, block_ids: vec![2], citation: "A, W – S".into() }],
        };
        let v = serde_json::to_value(&g).unwrap();
        assert_eq!(v["truncated"], true);
        assert_eq!(v["citationRequired"], true);
        assert_eq!(v["sources"][0]["type"], "work");
        assert_eq!(v["citations"][0], serde_json::json!({ "type": "work", "workId": 1, "sectionId": 9, "blockIds": [2], "citation": "A, W – S" }));
        assert_eq!(g.citation_for_block(1, 2), Some("A, W – S"));
        assert_eq!(g.citation_for_block(1, 3), None);
    }

    #[test]
    fn edition_matter_follows_the_edition_and_the_lock() {
        assert!(check_edition_matter("RNT1630").is_ok());
        assert!(check_edition_matter("NO-SUCH-EDITION").is_err(), "an unknown edition is refused");
        block_for_test(vec!["x".into()]);
        let e = check_edition_matter("RNT1630").unwrap_err().to_string();
        block_for_test(Vec::new());
        assert!(!e.is_empty());
        assert!(check_edition_matter("RNT1630").is_ok());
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

    /// The Racovian NT 1630 is free: any amount of it passes untruncated and never touches the
    /// export bucket (since 2026-12-14).
    #[test]
    fn rnt_export_never_charges_the_export_bucket() {
        let book: Vec<i64> = (1..=28).flat_map(|c| (1..=80).map(move |v| 40_000_000 + c * 1000 + v)).collect();
        for kind in [ExportKind::Copy, ExportKind::Pdf, ExportKind::Ai, ExportKind::Speech] {
            for _ in 0..50 {
                let req = ExportRequest { kind, sources: vec![ExportSource::Bible { version: "RNT1630".into(), canon_ids: book.clone() }] };
                let g = check_export(&req).unwrap();
                assert!(!g.truncated);
                assert!(!g.citation_required);
                assert!(g.citations.is_empty());
            }
        }
        assert_eq!(state().lock().counters.export.recorded(), 0);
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
        let keys: Vec<String> = (0..3).map(|i| format!("sec:{i}")).collect();
        for _ in 0..100 {
            check_read_seen(ReadKind::WorkSection, &keys).unwrap();
        }
        assert_eq!(read_units_recorded(ReadKind::WorkSection), 3);
        let more: Vec<String> = (3..40).map(|i| format!("sec:{i}")).collect();
        check_read_seen(ReadKind::WorkSection, &more).unwrap();
        let err = check_read_seen(ReadKind::WorkSection, &["sec:40".to_string()]).unwrap_err().to_string();
        assert!(err.starts_with("[read-pause:"), "{err}");
        assert!(check_read_seen(ReadKind::WorkSection, &keys).is_ok(), "already shown units stay free");
    }

    /// An export that fails before its file exists costs nothing; a counted one is checked again.
    #[test]
    fn pending_exports_count_only_when_committed() {
        drop(PendingExport { units: 40 });
        assert_eq!(state().lock().counters.export.recorded(), 0, "a dropped export is not counted");
        PendingExport { units: 40 }.commit().unwrap();
        assert_eq!(state().lock().counters.export.recorded(), 40);
        PendingExport::default().commit().unwrap();
        assert_eq!(state().lock().counters.export.recorded(), 40, "nothing protected, nothing counted");
        let err = PendingExport { units: 10_000 }.commit().unwrap_err().to_string();
        assert!(err.starts_with("[export-pause:"), "{err}");
    }

    /// A slide deck opened again and again counts each quote once per hour, not on every open.
    #[test]
    fn quotes_shown_again_are_counted_once() {
        for _ in 0..100 {
            assert!(count_once(&[(2, "slides:7:1:0-900")])[0].is_ok());
        }
        assert_eq!(state().lock().counters.export.recorded(), 2);
        assert!(count_once(&[(2, "slides:7:1:0-901")])[0].is_ok());
        assert_eq!(state().lock().counters.export.recorded(), 4, "another range is another quote");
        block_for_test(vec!["x".into()]);
        let err = count_once(&[(2, "slides:7:1:0-900")]).remove(0).unwrap_err().to_string();
        assert!(err.starts_with("[guard-blocked]"), "{err}");
    }

    /// A deck resolving all its quotes in one batch counts like asking one by one: each new quote
    /// once, repeats within the batch free, and once the budget is used up only the rest pauses.
    #[test]
    fn a_batch_of_quotes_counts_in_order() {
        let keys: Vec<String> = (0..200).map(|i| format!("slides:7:{i}:0-600")).collect();
        let mut items: Vec<(u32, &str)> = keys.iter().map(|k| (2, k.as_str())).collect();
        items.push((2, keys[0].as_str()));
        items.push((0, "free"));
        let out = count_once(&items);
        let budget = throttle::EXPORT_WINDOWS[0].limit as usize / 2;
        assert!(out[..budget].iter().all(Result::is_ok));
        assert!(out[budget..200].iter().all(|r| r.as_ref().unwrap_err().to_string().starts_with("[export-pause:")));
        assert!(out[200].is_ok(), "a repeat of a counted quote is free");
        assert!(out[201].is_ok(), "nothing protected, nothing counted");
        assert_eq!(state().lock().counters.export.recorded() as usize, 2 * budget);
        // Opened again: the counted quotes are free, the paused ones still pause.
        let again = count_once(&items);
        assert!(again[..budget].iter().all(Result::is_ok));
        assert!(again[budget].is_err());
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

    /// A dossier on air checks the read throttle, the dossier pot and the export budget before it
    /// counts anything: a refusal by the last leaves the first two as they were.
    #[test]
    fn a_dossier_on_air_counts_all_or_nothing() {
        let units = |st: &mut GuardState| (st.counters.read_bucket(ReadKind::Dossier).recorded(), st.counters.dossier_export.recorded(), st.counters.export.recorded());
        // The export budget used up by quotes; the dossier pots are empty.
        while check_export_chars(EXPORT_UNIT_CHARS).is_ok() {}
        let before = units(&mut state().lock());
        assert_eq!((before.0, before.1), (0, 0));
        let err = check_dossier_on_air("joh-1-1", "de", 600).unwrap_err().to_string();
        assert!(err.starts_with("[export-pause:"), "{err}");
        assert_eq!(units(&mut state().lock()), before, "a refusal counts nothing");
        assert!(!state().lock().dossiers_seen.contains_key("joh-1-1\u{1f}de"), "a refused dossier is not remembered");
        // With budget it counts once in each, and the same dossier again costs only its text.
        state().lock().counters.export = throttle::Counters::default().export;
        check_dossier_on_air("joh-1-1", "de", 600).unwrap();
        assert_eq!(units(&mut state().lock()), (1, 1, 1));
        check_dossier_on_air("joh-1-1", "de", 0).unwrap();
        assert_eq!(units(&mut state().lock()), (1, 1, 1), "seen and no text: nothing counted");
    }

    /// Excerpts handed to an AI client draw on the export budget quotes use, so paging through
    /// search results ends at the same hourly limit as asking for quotes.
    #[test]
    fn ai_excerpts_draw_on_the_export_budget() {
        check_export_chars(0).unwrap();
        assert_eq!(export_units_recorded(), 0);
        check_export_chars(1).unwrap();
        check_export_chars(EXPORT_UNIT_CHARS + 1).unwrap();
        assert_eq!(export_units_recorded(), 3);
        let hour = throttle::EXPORT_WINDOWS[0].limit as usize;
        check_export_chars((hour - 3) * EXPORT_UNIT_CHARS).unwrap();
        let err = check_export_chars(1).unwrap_err().to_string();
        assert!(err.starts_with("[export-pause:"), "{err}");
        // The same pot as quotes: an export of protected text is paused as well.
        assert!(state().lock().counters.export.check(Instant::now(), 1).is_err());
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

    /// The state file is only read again when another process wrote it since our last save; a
    /// write after our first charge still counts here.
    #[test]
    fn a_later_write_of_another_process_counts_and_an_unchanged_file_is_not_reread() {
        let dir = std::env::temp_dir().join(format!("sozzini-guard-later-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        init(&dir);
        check_read(ReadKind::WorkSection, 1).unwrap();
        {
            let st = state().lock();
            let store = st.store.as_ref().unwrap();
            assert_eq!(st.disk, Some(store.signature()), "our own save is remembered");
        }
        let (key, build) = throttle::store_key();
        let other = throttle::Store::new(throttle::state_path(&dir), key, &build);
        let mut theirs = throttle::Counters::default();
        assert_eq!(other.load(&mut theirs, Instant::now(), SystemTime::now()), throttle::LoadOutcome::Restored);
        theirs.read_bucket(ReadKind::WorkSection).record(Instant::now() - Duration::from_secs(5), 39);
        other.save(&theirs, Instant::now(), SystemTime::now()).unwrap();
        let err = check_read(ReadKind::WorkSection, 1).unwrap_err().to_string();
        assert!(err.starts_with("[read-pause:"), "{err}");
        state().lock().store = None;
        let _ = std::fs::remove_dir_all(&dir);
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

    /// Work totals are kept per content generation; opening another generation forgets the old.
    #[test]
    fn work_totals_are_kept_per_generation() {
        let mut map = HashMap::new();
        remember_in(&mut map, (1, 7), 1000);
        remember_in(&mut map, (1, 8), 500);
        assert_eq!(map.get(&(1, 7)), Some(&1000));
        remember_in(&mut map, (2, 7), 1200);
        assert_eq!(map.len(), 1, "the old generation is forgotten");
        assert_eq!(map.get(&(2, 7)), Some(&1200));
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

    /// The share rule's totals on the real package.
    #[test]
    fn whole_lengths() {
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
        assert!(per_work.as_secs_f64() * 1000.0 < 20.0 * crate::budget::timing_scale(), "{per_work:?} per work total");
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
    }
}
