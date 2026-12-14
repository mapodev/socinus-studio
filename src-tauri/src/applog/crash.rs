//! Crash markers and the crash report. Nothing is ever sent by the program: the window shows the
//! whole report, and the user mails, copies or saves it.
//!
//! Two markers in the log folder tell the next start that the last session ended abnormally: the
//! panic hook writes `crash-panic.json` (place and message of the first panic), and
//! `session-running.json` exists from the start until a clean exit. The report holds the version,
//! system, time, the error (JS message and stacks, or the Rust panic), the sync status code and the
//! last [`LOG_LINES`] lines of the log file, every part redacted ([`redact`]): the home folder
//! becomes `~`, user names, e-mail addresses and anything that looks like a token or key are
//! removed. The log itself never carries note, document or work text (see the module above).

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{LazyLock, OnceLock};

use parking_lot::Mutex;
use regex::Regex;
use serde::{Deserialize, Serialize};

use super::report::SystemInfo;
use super::{clip, scrub_quotes, Redactor, FILE_NAME, OLD_FILE_NAME};

const PANIC_FILE: &str = "crash-panic.json";
const SESSION_FILE: &str = "session-running.json";
/// Lines of the log file in a report.
pub const LOG_LINES: usize = 300;
const LINE_CHARS: usize = 600;
const MESSAGE_CHARS: usize = 2_000;
const STACK_CHARS: usize = 6_000;

static DIR: OnceLock<PathBuf> = OnceLock::new();
static PREVIOUS: OnceLock<Option<Previous>> = OnceLock::new();
static DISMISSED: AtomicBool = AtomicBool::new(false);
static PANICKED: AtomicBool = AtomicBool::new(false);
static LAST_PANIC: Mutex<Option<PanicInfo>> = parking_lot::const_mutex(None);

/// A panic as the hook saw it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PanicInfo {
    pub at: i64,
    pub version: String,
    pub place: String,
    pub message: String,
    pub thread: String,
}

/// How the previous session ended, when not cleanly.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Previous {
    /// It did not reach a clean exit (killed, crashed, power loss).
    pub unclean: bool,
    pub panic: Option<PanicInfo>,
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

/// At start, once the log folder is known: reads and clears the markers of the previous session
/// and marks this one as running.
pub fn start(dir: &Path) {
    let _ = DIR.set(dir.to_path_buf());
    let panic: Option<PanicInfo> = fs::read(dir.join(PANIC_FILE)).ok().and_then(|b| serde_json::from_slice(&b).ok());
    let unclean = dir.join(SESSION_FILE).exists();
    let _ = fs::remove_file(dir.join(PANIC_FILE));
    let _ = PREVIOUS.set((unclean || panic.is_some()).then_some(Previous { unclean, panic }));
    let marker = serde_json::json!({"startedAt": now_ms(), "version": env!("CARGO_PKG_VERSION")});
    let _ = fs::write(dir.join(SESSION_FILE), marker.to_string());
}

/// On a clean exit: the next start finds no running session.
pub fn clean_exit() {
    if let Some(d) = DIR.get() {
        let _ = fs::remove_file(d.join(SESSION_FILE));
    }
}

/// From the panic hook: keeps the first panic of the session in memory and as a marker file.
pub fn on_panic(place: &str, message: &str) {
    let info = PanicInfo {
        at: now_ms(),
        version: env!("CARGO_PKG_VERSION").into(),
        place: clip(place, 300),
        message: clip(&scrub_quotes(message), 500),
        thread: std::thread::current().name().unwrap_or("unnamed").chars().take(40).collect(),
    };
    if let Some(mut last) = LAST_PANIC.try_lock() {
        *last = Some(info.clone());
    }
    if PANICKED.swap(true, Ordering::AcqRel) {
        return;
    }
    if let (Some(d), Ok(text)) = (DIR.get(), serde_json::to_string(&info)) {
        let _ = fs::write(d.join(PANIC_FILE), text);
    }
}

/// Whether the previous session reached a clean exit (`false` before [`start`] ran: unknown).
pub fn ended_cleanly() -> bool {
    matches!(PREVIOUS.get(), Some(None))
}

/// The previous session's abnormal end, until the user dismissed the notice.
pub fn previous() -> Option<Previous> {
    if DISMISSED.load(Ordering::Acquire) {
        return None;
    }
    PREVIOUS.get().cloned().flatten()
}

pub fn dismiss_previous() {
    DISMISSED.store(true, Ordering::Release);
}

/// The newest panic of this session.
pub fn last_panic() -> Option<PanicInfo> {
    LAST_PANIC.lock().clone()
}

/// What the window adds to a report.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportInput {
    /// `ui` (a render error), `sync` (the sync paused after an error), `previous` (the last
    /// session ended abnormally).
    pub kind: String,
    pub message: Option<String>,
    pub stack: Option<String>,
    pub component_stack: Option<String>,
    pub sync_code: Option<String>,
}

/// The last `n` lines of the log files (the older file first when the current one is short).
pub fn log_tail(dir: &Path, n: usize) -> Vec<String> {
    let read = |name: &str| fs::read(dir.join(name)).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default();
    let cur = read(FILE_NAME);
    let mut lines: Vec<String> = cur.lines().map(str::to_string).collect();
    if lines.len() < n {
        let old = read(OLD_FILE_NAME);
        let mut older: Vec<String> = old.lines().map(str::to_string).collect();
        older.append(&mut lines);
        lines = older;
    }
    let skip = lines.len().saturating_sub(n);
    lines.into_iter().skip(skip).map(|l| clip(&l, LINE_CHARS)).collect()
}

fn patterns() -> &'static [(Regex, &'static str)] {
    static P: LazyLock<Vec<(Regex, &'static str)>> = LazyLock::new(|| {
        [
            // home folders of any user (also a log written under another account)
            (r"(?i)(?:/Users/|/home/|[A-Z]:[\\/](?:Users|Documents and Settings)[\\/])[^/\\\s:]+", "~"),
            (r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}", "<email>"),
            (r"(?i)\b(bearer|basic)\s+[^\s,;&]+", "$1 <redacted>"),
            (r"(?i)\b(token|access[_-]?token|api[_-]?key|key|secret|password|passphrase|pwd|authorization|sig|signature)\s*[:=]\s*[^\s,;&]+", "$1=<redacted>"),
            (r"(?i)([?&](?:token|key|sig|signature|auth|code|access_token)=)[^&\s]+", "$1<redacted>"),
            (r"\b[0-9a-fA-F]{32,}\b", "<hex>"),
            (r"\b[A-Za-z0-9+/_-]{40,}={0,2}", "<token>"),
        ]
        .into_iter()
        .map(|(p, r)| (Regex::new(p).expect("valid pattern"), r))
        .collect()
    });
    &P
}

/// Removes what a report must not carry: the home folder (`~`) and user name (`redactor`), any
/// other home path, e-mail addresses, tokens, keys and passwords, long hex or base64 strings.
pub fn redact(text: &str, redactor: &Redactor) -> String {
    let mut out = redactor.apply(text);
    for (re, with) in patterns() {
        out = re.replace_all(&out, *with).into_owned();
    }
    out
}

fn utc(ms: i64) -> String {
    let secs = ms.div_euclid(1000);
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    // civil from days (Howard Hinnant)
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", rem / 3600, rem % 3600 / 60, rem % 60)
}

/// The report text (redacted as a whole). The summary (up to the first stack) comes first, so a
/// mail that cannot take everything still carries it.
pub fn build(info: &SystemInfo, input: &ReportInput, panic: Option<&PanicInfo>, log: &[String], now: i64, redactor: &Redactor) -> String {
    let mut s = String::new();
    let kind = match input.kind.as_str() {
        "ui" | "sync" | "previous" => input.kind.as_str(),
        _ => "other",
    };
    s.push_str("Socinus Studio crash report\n");
    s.push_str(&format!("Version: {}\nSystem: {} ({}), {}\nTime: {}\nKind: {kind}\n", info.version, info.os, info.arch, info.install, utc(now)));
    let code: String = input.sync_code.as_deref().unwrap_or("-").chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').take(40).collect();
    s.push_str(&format!("Sync status: {}\n", if code.is_empty() { "-" } else { &code }));
    if let Some(m) = input.message.as_deref().filter(|m| !m.trim().is_empty()) {
        s.push_str(&format!("\nError:\n{}\n", clip(&scrub_quotes(m), MESSAGE_CHARS)));
    }
    if let Some(p) = panic {
        s.push_str(&format!("\nRust panic ({}, thread {}):\nat {}\n{}\n", utc(p.at), p.thread, p.place, p.message));
    }
    if let Some(st) = input.stack.as_deref().filter(|m| !m.trim().is_empty()) {
        s.push_str(&format!("\nStack:\n{}\n", clip(&scrub_quotes(st), STACK_CHARS)));
    }
    if let Some(st) = input.component_stack.as_deref().filter(|m| !m.trim().is_empty()) {
        s.push_str(&format!("\nComponent stack:\n{}\n", clip(st.trim(), STACK_CHARS)));
    }
    s.push_str(&format!("\nLog (last {} lines):\n", log.len()));
    for l in log {
        s.push_str(l);
        s.push('\n');
    }
    redact(&s, redactor)
}

/// The report for the window: this computer, the log folder's tail, and the panic that belongs to
/// the kind (the previous session's, or this session's newest).
pub fn report(input: &ReportInput) -> String {
    let panic = match input.kind.as_str() {
        "previous" => previous().and_then(|p| p.panic),
        _ => last_panic(),
    };
    let log = DIR.get().map(|d| log_tail(d, LOG_LINES)).unwrap_or_default();
    build(&SystemInfo::current(), input, panic.as_ref(), &log, now_ms(), Redactor::system())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn info() -> SystemInfo {
        SystemInfo { version: "0.9.1".into(), os: "macOS 15.6".into(), arch: "aarch64".into(), install: "dmg".into() }
    }

    #[test]
    fn redaction_removes_homes_users_mails_and_tokens() {
        let r = Redactor::new(Some(Path::new("/Users/marcin")), Some("marcin"));
        let text = "open /Users/marcin/Library/x.db failed; other /home/anna/notes and C:\\Users\\Lukasz\\AppData;
mail marcin.p@example.com wrote; Bearer abc.def-ghi token=s3cr3t&x=1 passphrase: hunter2
sync id 66666666666666666666666666666666 key AKIAABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcd";
        let out = redact(text, &r);
        for gone in ["marcin", "anna", "Lukasz", "example.com", "abc.def-ghi", "s3cr3t", "hunter2", "6666666666", "AKIAABCDEF"] {
            assert!(!out.contains(gone), "{gone} in {out}");
        }
        assert!(out.contains("~/Library/x.db"), "{out}");
        assert!(out.contains("<email>"));
    }

    #[test]
    fn a_report_carries_the_summary_first_and_only_redacted_text() {
        let r = Redactor::new(Some(Path::new("/Users/marcin")), Some("marcin"));
        let input = ReportInput {
            kind: "ui".into(),
            message: Some("Cannot read \"Der Text meiner Notiz\" of undefined".into()),
            stack: Some("TypeError at render (/Users/marcin/app/index.js:1:2)".into()),
            component_stack: Some("\n    at NotesPanel\n    at App".into()),
            sync_code: Some("E_PANIC".into()),
        };
        let panic = PanicInfo { at: 0, version: "0.9.1".into(), place: "src/sync/engine.rs:501".into(), message: "byte index 19 is out of range".into(), thread: "sync".into() };
        let log: Vec<String> = (0..3).map(|i| format!("2026-12-14 INFO sync: cycle {i} at /Users/marcin/Dropbox")).collect();
        let text = build(&info(), &input, Some(&panic), &log, 1_796_774_400_000, &r);
        assert!(text.starts_with("Socinus Studio crash report\nVersion: 0.9.1\nSystem: macOS 15.6 (aarch64), dmg\nTime: 2026-12-09T00:00:00Z\nKind: ui\nSync status: E_PANIC\n"), "{text}");
        assert!(!text.contains("meiner Notiz"), "text in quotes never reaches a report");
        assert!(text.contains("src/sync/engine.rs:501") && text.contains("at NotesPanel"));
        assert!(text.contains("Log (last 3 lines)") && text.contains("~/Dropbox"));
        assert!(!text.contains("marcin"));
        assert!(text.find("Error:").unwrap() < text.find("Stack:").unwrap());
    }

    #[test]
    fn the_log_tail_takes_the_last_lines_across_both_files() {
        let dir = std::env::temp_dir().join(format!("crash-tail-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(OLD_FILE_NAME), (0..5).map(|i| format!("old {i}\n")).collect::<String>()).unwrap();
        fs::write(dir.join(FILE_NAME), (0..3).map(|i| format!("new {i}\n")).collect::<String>()).unwrap();
        let t = log_tail(&dir, 4);
        assert_eq!(t, vec!["old 4", "new 0", "new 1", "new 2"]);
        assert_eq!(log_tail(&dir, 2), vec!["new 1", "new 2"]);
        fs::remove_dir_all(&dir).unwrap();
    }
}
