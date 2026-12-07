//! Protection layer for protected content (PLAN §4.3, §9): read throttle and export rule.
//!
//! **Fixed interface** — other areas only call these functions:
//! - `check_read(kind, units)` before delivering protected text for display;
//! - `check_export(&request)` before every export (copy, share, PDF, slides, note export).
//!
//! Structure:
//! - [`policy`]: export rule (port of `exportPolicy.ts`): one chapter or section per action,
//!   verse/character limits, cutting at word boundaries, source always attached.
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

use std::path::Path;
use std::sync::Arc;
#[cfg(not(test))]
use std::sync::LazyLock;
use std::time::{Duration, Instant, SystemTime};

use parking_lot::{Mutex, RwLock};
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};

use crate::content::{ContentError, ContentStore, Db, Result};

pub use policy::{BlockInfo, Lookup, EXPORT_UNIT_CHARS, PROTECTED_QUOTE_LIMIT, RNT_CHAR_LIMIT, RNT_VERSE_LIMIT};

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
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExportKind {
    Copy,
    Share,
    Pdf,
    Slides,
    NoteExport,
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
    /// Citation for protected text and modules ("author, title – section" or edition title).
    pub citation: Option<String>,
}

// ---------------------------------------------------------------------------------------------
// State

struct GuardState {
    counters: throttle::Counters,
    store: Option<throttle::Store>,
    /// Debug indicators found (release); non-empty → protected content blocked.
    blocked: Vec<String>,
}

fn fresh_state() -> Mutex<GuardState> {
    Mutex::new(GuardState { counters: throttle::Counters::default(), store: None, blocked: Vec::new() })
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
    let store = throttle::Store::new(throttle::state_path(app_data_dir), key, &build);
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

fn persist(st: &GuardState) {
    if let Some(store) = &st.store {
        if let Err(e) = store.save(&st.counters, Instant::now(), SystemTime::now()) {
            log::warn!("guard: counters not saved: {e}");
        }
    }
}

/// Checks whether `units` deliveries of kind `kind` are allowed now (read throttle) and records them.
pub fn check_read(kind: ReadKind, units: u32) -> Result<()> {
    let mut st = state().lock();
    if !st.blocked.is_empty() {
        return Err(blocked_error(&st.blocked));
    }
    let now = Instant::now();
    let bucket = st.counters.read_bucket(kind);
    if let Err(wait) = bucket.check(now, units) {
        return Err(ContentError::Other(format!(
            "[read-pause:{}] Reading pause: a lot of protected text was opened in a short time. Please continue in {}.",
            minutes(wait),
            minutes_text(wait)
        )));
    }
    bucket.record(now, units);
    persist(&st);
    Ok(())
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
    let now = Instant::now();
    let units = eval.units();
    if let Err(wait) = st.counters.export.check(now, units) {
        return Err(ContentError::Other(format!(
            "[export-pause:{}] Export pause: a lot of protected text was copied or shared in a short time. Please try again in {}.",
            minutes(wait),
            minutes_text(wait)
        )));
    }
    st.counters.export.record(now, units);
    persist(&st);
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
        };
        let v = serde_json::to_value(&g).unwrap();
        assert_eq!(v["truncated"], true);
        assert_eq!(v["citationRequired"], true);
        assert_eq!(v["sources"][0]["type"], "work");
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

    #[test]
    fn capabilities_limit_ipc_to_main_window_and_local_origin() {
        let caps: serde_json::Value = serde_json::from_str(include_str!("../../capabilities/default.json")).unwrap();
        assert_eq!(caps["windows"], serde_json::json!(["main"]));
        assert_eq!(caps["local"], true);
        assert!(caps.get("remote").is_none(), "no remote origins");
    }
}
