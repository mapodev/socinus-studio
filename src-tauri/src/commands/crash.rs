//! Crash reports (`applog::crash`): whether the last session ended abnormally, and the report text
//! the window shows before the user mails, copies or saves it. Nothing is sent from here.

use crate::applog::crash::{self, Previous, ReportInput};

/// Longest text the window may hand over per field (bytes); the report clips further.
const INPUT_MAX: usize = 64 * 1024;

/// The previous session's abnormal end (panic marker or no clean exit), until dismissed.
#[tauri::command]
pub fn crash_previous() -> Option<Previous> {
    crash::previous()
}

/// Sent to every window when the notice was dismissed in one: the others hide theirs.
pub const DISMISSED_EVENT: &str = "crash-dismissed";

/// The user saw (or closed) the notice about the previous session, in any window.
#[tauri::command]
pub fn crash_dismiss(app: tauri::AppHandle) {
    use tauri::Emitter;
    crash::dismiss_previous();
    let _ = app.emit(DISMISSED_EVENT, ());
}

/// The redacted report text for the window to show.
#[tauri::command]
pub fn crash_report(input: ReportInput) -> Result<String, String> {
    let fields = [&input.message, &input.stack, &input.component_stack, &input.sync_code];
    if input.kind.len() > 32 || fields.iter().any(|f| f.as_ref().is_some_and(|s| s.len() > INPUT_MAX)) {
        return Err("report input too long".into());
    }
    Ok(crash::report(&input))
}
