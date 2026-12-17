//! Log panel and problem reports (V031-PLAN P1/P2, `crate::applog`). Every command is bounded:
//! pages of at most 500 entries, messages from the window cut and rate-limited, the copied report
//! at most 30,000 characters. Nothing here reads notes, works or searches.

use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use crate::applog::{self, report, Level, Page};
use crate::AppState;

/// Entries added or repeated after revision `after` (oldest first, at most 500 per call).
#[tauri::command]
pub fn log_entries(after: Option<u64>, limit: Option<u32>) -> Page {
    applog::page(after.unwrap_or(0), limit.unwrap_or(applog::MAX_PAGE))
}

/// An entry from the window: `error`, `warn` or `info`; `kind` names the source (`onerror`,
/// `rejection`, `react`, `ipc`). Quotes are scrubbed, the message is cut, the rate is limited.
/// Async: an error storm in a window is parsed and scrubbed off the main thread, which draws and
/// carries the IPC of every window.
#[tauri::command]
pub async fn log_write(level: String, kind: String, message: String) -> Result<bool, String> {
    let level = Level::parse_ui(&level).ok_or("unknown log level")?;
    Ok(applog::record_ui(level, &kind, &message))
}

/// Empties the log (memory and files).
#[tauri::command]
pub fn log_clear() {
    applog::clear();
    log::info!("log cleared");
}

/// Shows the log folder in the file manager.
#[tauri::command]
pub fn log_open_folder(app: AppHandle) -> Result<(), String> {
    let dir = applog::folder().ok_or("the log folder is not available")?;
    app.opener().open_path(dir.to_string_lossy(), None::<&str>).map_err(|e| e.to_string())
}

/// What the window knows for the report header: UI language and edition counts.
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportContext {
    pub lang: String,
    pub editions: u32,
    pub modules: u32,
}

fn content_line(state: &AppState) -> String {
    match state.content.read().as_ref() {
        Some(store) => format!("build {}, {} packages", crate::keys::build_id().unwrap_or("?"), store.loaded().len()),
        None => format!("not loaded ({})", state.content_error.read().clone().unwrap_or_default()),
    }
}

fn build_report(state: &AppState, ctx: &ReportContext, seqs: Option<&[u64]>) -> (String, usize) {
    let entries = applog::snapshot(seqs);
    let context = report::Context { lang: ctx.lang.clone(), editions: ctx.editions.min(10_000), modules: ctx.modules.min(10_000), content: content_line(state) };
    report::markdown(&report::SystemInfo::current(), &context, &entries, applog::Redactor::system())
}

fn copy(text: String) -> Result<(), String> {
    crate::commands::clipboard::clipboard_write(crate::commands::clipboard::ClipboardContent { plain: text, html: None, rtf: None }).map(|_| ()).map_err(|e| e.to_string())
}

/// Copies the diagnostics block (all entries, or the selected ids, at most 2,000) to the
/// clipboard. Returns the number of log lines in it.
#[tauri::command]
pub fn log_copy(state: State<'_, AppState>, context: ReportContext, seqs: Option<Vec<u64>>) -> Result<usize, String> {
    if seqs.as_ref().is_some_and(|s| s.len() > applog::RING_CAP) {
        return Err("too many entries selected".into());
    }
    let (text, lines) = build_report(&state, &context, seqs.as_deref());
    copy(text)?;
    Ok(lines)
}

/// "Report a problem on GitHub": copies the diagnostics block and opens the bug form with version
/// and OS filled in (a fixed URL; the log itself goes through the clipboard, not the URL).
#[tauri::command]
pub fn log_report_issue(app: AppHandle, state: State<'_, AppState>, context: ReportContext) -> Result<usize, String> {
    let (text, lines) = build_report(&state, &context, None);
    copy(text)?;
    log::info!("problem report opened");
    app.opener().open_url(report::issue_url(&report::SystemInfo::current()), None::<&str>).map_err(|e| e.to_string())?;
    Ok(lines)
}
