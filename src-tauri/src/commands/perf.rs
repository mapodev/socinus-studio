//! Startup marks for the cold-start budget (FEATURES D5: ≤ 1.5 s to a readable chapter).
//!
//! The backend and the frontend record named stages (`process-main`, `setup-done`, `page-start`, `js-start`,
//! `workspace-restored`, `chapter-ready`) as wall-clock milliseconds. They stay in memory (a
//! future diagnostics page can show them, FEATURES N60) and are printed to stdout as
//! `STARTUP|<stage>|<unix ms>` when `SOZZINI_BUDGET` is set; `scripts/budget.mjs` launches the
//! app that way and subtracts its own spawn time. With `SOZZINI_BUDGET_EXIT=1` the app quits as
//! soon as the first chapter is readable, so the script can repeat the launch.

use std::io::Write;
use std::time::{SystemTime, UNIX_EPOCH};

use parking_lot::Mutex;

/// Only the first occurrence of each stage counts; at most this many stages are kept.
const MAX_MARKS: usize = 32;

static MARKS: Mutex<Vec<(String, u64)>> = Mutex::new(Vec::new());

fn unix_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Records `stage` once; returns whether it was new.
pub fn mark(stage: &str) -> bool {
    mark_at(stage, unix_ms())
}

/// Records `stage` at `at` (Unix ms) once; returns whether it was new.
pub fn mark_at(stage: &str, at: u64) -> bool {
    {
        let mut marks = MARKS.lock();
        if marks.len() >= MAX_MARKS || marks.iter().any(|(s, _)| s == stage) {
            return false;
        }
        marks.push((stage.to_string(), at));
    }
    if std::env::var_os("SOZZINI_BUDGET").is_some() {
        let mut out = std::io::stdout().lock();
        let _ = writeln!(out, "STARTUP|{stage}|{at}");
        let _ = out.flush();
    }
    true
}

/// The stages recorded so far, in order.
pub fn marks() -> Vec<(String, u64)> {
    MARKS.lock().clone()
}

fn valid_stage(stage: &str) -> bool {
    !stage.is_empty() && stage.len() <= 40 && stage.bytes().all(|b| b.is_ascii_lowercase() || b == b'-')
}

/// Frontend stage reached (`page-start`, `js-start`, `workspace-restored`, `chapter-ready`).
/// `at` (Unix ms) back-dates a stage the page measured itself (navigation start); it must lie
/// within the last minute.
#[tauri::command]
pub fn perf_mark(stage: String, at: Option<f64>) {
    let now = unix_ms();
    let at = at.map(|a| a as u64).filter(|a| *a <= now && now - *a < 60_000).unwrap_or(now);
    if !valid_stage(&stage) || !mark_at(&stage, at) {
        return;
    }
    if stage == "chapter-ready" && std::env::var("SOZZINI_BUDGET_EXIT").as_deref() == Ok("1") {
        std::process::exit(0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stages_are_recorded_once_and_validated() {
        assert!(mark("test-stage"));
        assert!(!mark("test-stage"));
        assert!(marks().iter().any(|(s, _)| s == "test-stage"));
        assert!(valid_stage("chapter-ready"));
        assert!(!valid_stage("Chapter Ready"));
        assert!(!valid_stage(""));
        assert!(!valid_stage(&"a".repeat(41)));
    }
}
