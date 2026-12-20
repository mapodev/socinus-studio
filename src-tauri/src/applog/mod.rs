//! App log for every build (V031-PLAN P1): the `log` facade writes into an in-memory ring of the
//! last [`RING_CAP`] entries (read by the Log panel through bounded commands) and into a rotating
//! file in the app log folder ([`FILE_NAME`] plus one older [`OLD_FILE_NAME`], each at most
//! [`MAX_FILE_BYTES`]). Panics are logged with their location.
//!
//! Privacy: entries never carry note, sermon or book text, protected work text or search queries.
//! Rust code logs the action, not the content (every `log::` call in this crate follows that rule);
//! messages from the web view (`log_write`) and panic messages lose everything inside quotes
//! ([`scrub_quotes`], before any cut). Every message is cut to [`MAX_MESSAGE_CHARS`], and the user's home folder
//! and user name are replaced by `~` and `<user>` before an entry is stored ([`Redactor`]).

pub mod crash;
pub mod report;

use std::cell::Cell;
use std::collections::VecDeque;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{LazyLock, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use parking_lot::Mutex;
use serde::Serialize;
use unicode_normalization::UnicodeNormalization;

/// Entries kept in memory (the Log panel and the copied report read from here).
pub const RING_CAP: usize = 2_000;
/// Longest message kept (characters); a longer one is cut with "…".
pub const MAX_MESSAGE_CHARS: usize = 2_000;
/// Longest log target kept (characters).
const MAX_TARGET_CHARS: usize = 48;
/// Size of one log file before it is rotated (bytes).
pub const MAX_FILE_BYTES: u64 = 1_000_000;
pub const FILE_NAME: &str = "socinus-studio.log";
pub const OLD_FILE_NAME: &str = "socinus-studio.1.log";
/// Entries the web view may add per minute; more are dropped (one notice per minute says so).
pub const UI_PER_MINUTE: u32 = 120;
/// Least time between two "an error was logged" notifications to the windows (milliseconds).
const NOTIFY_EVERY_MS: i64 = 5_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    Error,
    Warn,
    Info,
    Debug,
}

impl Level {
    pub fn label(self) -> &'static str {
        match self {
            Level::Error => "ERROR",
            Level::Warn => "WARN",
            Level::Info => "INFO",
            Level::Debug => "DEBUG",
        }
    }

    fn from_log(level: log::Level) -> Level {
        match level {
            log::Level::Error => Level::Error,
            log::Level::Warn => Level::Warn,
            log::Level::Info => Level::Info,
            log::Level::Debug | log::Level::Trace => Level::Debug,
        }
    }

    /// Levels the web view may write.
    pub fn parse_ui(s: &str) -> Option<Level> {
        match s {
            "error" => Some(Level::Error),
            "warn" => Some(Level::Warn),
            "info" => Some(Level::Info),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    /// Stable id of the entry (selection, copy).
    pub seq: u64,
    /// Changes whenever the entry is added or repeated (`log_entries` reads by revision).
    pub rev: u64,
    /// Unix time of the last occurrence (milliseconds).
    pub time: i64,
    pub level: Level,
    /// Rust module path, `panic`, or `ui` / `ui:<kind>` for the web view.
    pub target: String,
    pub message: String,
    /// How often the same message came in a row.
    pub repeat: u32,
}

struct FileSink {
    dir: PathBuf,
    file: File,
    size: u64,
}

#[derive(Default)]
struct Log {
    ring: VecDeque<Entry>,
    seq: u64,
    rev: u64,
    /// Errors logged since the start (or the last clear).
    errors: u64,
    /// Bumped by `clear`, so open panels drop what they show.
    generation: u64,
    file: Option<FileSink>,
    /// Start of the current minute of web-view entries and their count in it.
    ui_minute: i64,
    ui_count: u32,
}

static LOG: LazyLock<Mutex<Log>> = LazyLock::new(|| Mutex::new(Log::default()));
static NOTIFY: OnceLock<Box<dyn Fn() + Send + Sync>> = OnceLock::new();
static LAST_NOTIFY: AtomicI64 = AtomicI64::new(i64::MIN / 2);

thread_local! {
    /// Set while this thread stores an entry: a log call from inside (formatting, a panic, the
    /// notification) is dropped instead of deadlocking on the ring.
    static INSIDE: Cell<bool> = const { Cell::new(false) };
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// `s` cut to `max` characters ("…" marks the cut).
pub fn clip(s: &str, max: usize) -> String {
    match s.char_indices().nth(max) {
        Some((i, _)) => format!("{}…", &s[..i]),
        None => s.to_string(),
    }
}

// ---------------------------------------------------------------------------------------------
// Privacy

/// Replaces the home folder with `~` and the user name (as a whole word) with `<user>`.
#[derive(Debug, Clone, Default)]
pub struct Redactor {
    homes: Vec<String>,
    user: Option<Vec<char>>,
}

impl Redactor {
    pub fn new(home: Option<&Path>, user: Option<&str>) -> Redactor {
        let mut homes = Vec::new();
        if let Some(h) = home.and_then(Path::to_str) {
            let h = h.trim_end_matches(['/', '\\']);
            // Never redact "/" or "C:" alone.
            if h.chars().count() >= 4 {
                // Both Unicode normal forms (macOS names folders decomposed, "José" as "Jose" +
                // U+0301, while text usually carries the composed form) and, on Windows, the
                // 8.3 short name ("C:\Users\LUKASZ~1").
                let forms = [h.to_string(), h.nfc().collect(), h.nfd().collect()].into_iter();
                #[cfg(windows)]
                let forms = forms.chain(windows_short_path(h));
                for f in forms {
                    let slashed = f.contains('\\').then(|| f.replace('\\', "/"));
                    for f in std::iter::once(f).chain(slashed) {
                        if !homes.contains(&f) {
                            homes.push(f);
                        }
                    }
                }
            }
        }
        let user = user.map(str::trim).filter(|u| u.chars().count() >= 2).map(|u| u.chars().flat_map(char::to_lowercase).collect());
        Redactor { homes, user }
    }

    /// The redactor of this computer: home folder from the OS, user name from the environment or
    /// the home folder's name.
    pub fn system() -> &'static Redactor {
        static R: OnceLock<Redactor> = OnceLock::new();
        R.get_or_init(|| {
            let home = dirs::home_dir();
            let user = std::env::var("USER")
                .or_else(|_| std::env::var("USERNAME"))
                .ok()
                .or_else(|| home.as_deref().and_then(Path::file_name).and_then(|n| n.to_str()).map(str::to_string));
            Redactor::new(home.as_deref(), user.as_deref())
        })
    }

    pub fn apply(&self, s: &str) -> String {
        let mut out = s.to_string();
        for h in &self.homes {
            out = replace_ignore_case(&out, h, "~", true);
        }
        if let Some(user) = &self.user {
            let user: String = user.iter().collect();
            out = replace_ignore_case(&out, &user, "<user>", true);
        }
        out
    }
}

/// The 8.3 short form of an existing path ("C:\Users\LUKASZ~1"), if it differs.
#[cfg(windows)]
fn windows_short_path(long: &str) -> Option<String> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetShortPathNameW(long_path: *const u16, short_path: *mut u16, len: u32) -> u32;
    }
    let wide: Vec<u16> = std::ffi::OsStr::new(long).encode_wide().chain(Some(0)).collect();
    let mut buf = vec![0u16; 1024];
    // SAFETY: `wide` is NUL-terminated; `buf` has room for `buf.len()` UTF-16 units, the length
    // passed. The result is the length written (without the NUL), 0 on failure, or the size
    // needed when the buffer is too small.
    let n = unsafe { GetShortPathNameW(wide.as_ptr(), buf.as_mut_ptr(), buf.len() as u32) } as usize;
    (n > 0 && n < buf.len()).then(|| String::from_utf16_lossy(&buf[..n])).filter(|s| s != long)
}

fn is_word(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

/// Replaces `needle` in `hay` without regard to case; `whole_word` only where no letter, digit
/// or `_` touches it.
fn replace_ignore_case(hay: &str, needle: &str, with: &str, whole_word: bool) -> String {
    let n: Vec<char> = needle.chars().flat_map(char::to_lowercase).collect();
    if n.is_empty() {
        return hay.to_string();
    }
    let h: Vec<char> = hay.chars().collect();
    // Lowercased like the needle (a character may lowercase to several, "İ" to "i̇"); the
    // lowercase of `h[i]` starts at `low[at[i]]`.
    let mut low: Vec<char> = Vec::with_capacity(h.len());
    let mut at: Vec<usize> = Vec::with_capacity(h.len() + 1);
    for c in &h {
        at.push(low.len());
        low.extend(c.to_lowercase());
    }
    at.push(low.len());
    let mut out = String::with_capacity(hay.len());
    let mut i = 0;
    while i < h.len() {
        let (start, stop) = (at[i], at[i] + n.len());
        // The match ends where a character of `hay` ends: `h[i..end]`.
        let end = (stop <= low.len() && low[start..stop] == n[..]).then(|| i + at[i..].partition_point(|&a| a < stop)).filter(|&e| at[e] == stop);
        let hit = end.filter(|&e| !whole_word || ((i == 0 || !is_word(h[i - 1])) && (e == h.len() || !is_word(h[e]))));
        if let Some(e) = hit {
            out.push_str(with);
            i = e;
        } else {
            out.push(h[i]);
            i += 1;
        }
    }
    out
}

/// Removes everything between quotes (`"…"`, `'…'`, `„…“`, `“…”`, `‘…’`, `«…»`, `` `…` ``): web-view
/// errors and panics quote values, and a value may be a note, a search query or work text. An
/// apostrophe inside a word ("can't") does not open a quote; a backslash-escaped quote (`\"` as
/// `Debug` and JSON write it) belongs to the quote. An unclosed quote hides everything after it
/// (`"…`). Scrub before cutting a message: a cut can remove the closing quote.
pub fn scrub_quotes(s: &str) -> String {
    const PAIRS: &[(char, char)] = &[('"', '"'), ('\'', '\''), ('„', '“'), ('“', '”'), ('‚', '‘'), ('‘', '’'), ('«', '»'), ('»', '«'), ('`', '`')];
    let chars: Vec<char> = s.chars().collect();
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        let opener = PAIRS.iter().find(|(o, _)| *o == c).filter(|_| i == 0 || !is_word(chars[i - 1]));
        if let Some(&(open, close)) = opener {
            // The closing quote: not escaped, not followed by a letter (so "it's" inside a quote
            // does not end it).
            let mut end = None;
            let mut j = i + 1;
            while j < chars.len() {
                if chars[j] == '\\' {
                    j += 2;
                    continue;
                }
                if chars[j] == close && (j + 1 == chars.len() || !is_word(chars[j + 1])) {
                    end = Some(j);
                    break;
                }
                j += 1;
            }
            out.push(open);
            if end.map_or(i + 1 < chars.len(), |j| j > i + 1) {
                out.push('…');
            }
            let Some(j) = end else { break };
            out.push(close);
            i = j + 1;
            continue;
        }
        out.push(c);
        i += 1;
    }
    out
}

// ---------------------------------------------------------------------------------------------
// The ring and the file

impl Log {
    fn push(&mut self, level: Level, target: String, message: String, time: i64) {
        self.rev += 1;
        if level == Level::Error {
            self.errors += 1;
        }
        if let Some(last) = self.ring.back_mut() {
            if last.level == level && last.target == target && last.message == message {
                last.repeat = last.repeat.saturating_add(1);
                last.time = time;
                last.rev = self.rev;
                return;
            }
        }
        self.seq += 1;
        let entry = Entry { seq: self.seq, rev: self.rev, time, level, target, message, repeat: 1 };
        if let Some(sink) = &mut self.file {
            sink.write(&report::line(&entry));
        }
        self.ring.push_back(entry);
        while self.ring.len() > RING_CAP {
            self.ring.pop_front();
        }
    }
}

impl FileSink {
    fn open(dir: &Path) -> std::io::Result<FileSink> {
        fs::create_dir_all(dir)?;
        let file = OpenOptions::new().create(true).append(true).open(dir.join(FILE_NAME))?;
        let size = file.metadata()?.len();
        let mut sink = FileSink { dir: dir.to_path_buf(), file, size };
        if sink.size >= MAX_FILE_BYTES {
            sink.rotate();
        }
        Ok(sink)
    }

    /// The current file becomes the old one (replacing it); a new file starts.
    fn rotate(&mut self) {
        let cur = self.dir.join(FILE_NAME);
        let old = self.dir.join(OLD_FILE_NAME);
        let _ = fs::remove_file(&old);
        let _ = fs::rename(&cur, &old);
        if let Ok(f) = OpenOptions::new().create(true).write(true).truncate(true).open(&cur) {
            self.file = f;
            self.size = 0;
        }
    }

    fn write(&mut self, line: &str) {
        let bytes = line.len() as u64 + 1;
        if self.size + bytes > MAX_FILE_BYTES && self.size > 0 {
            self.rotate();
        }
        if writeln!(self.file, "{line}").is_ok() {
            self.size += bytes;
        }
    }
}

/// Stores one entry (redacted, cut); notifies the windows of an error. Ignored while this thread is
/// already storing one.
pub fn record(level: Level, target: &str, message: &str) {
    struct Leave;
    impl Drop for Leave {
        fn drop(&mut self) {
            INSIDE.with(|f| f.set(false));
        }
    }
    if INSIDE.with(|f| f.replace(true)) {
        return;
    }
    let _leave = Leave;
    let message = clip(&Redactor::system().apply(message), MAX_MESSAGE_CHARS);
    LOG.lock().push(level, clip(target, MAX_TARGET_CHARS), message, now_ms());
    if level == Level::Error {
        notify_error();
    }
}

fn notify_error() {
    let now = now_ms();
    let last = LAST_NOTIFY.load(Ordering::Relaxed);
    if now - last < NOTIFY_EVERY_MS || LAST_NOTIFY.compare_exchange(last, now, Ordering::Relaxed, Ordering::Relaxed).is_err() {
        return;
    }
    if let Some(f) = NOTIFY.get() {
        f();
    }
}

/// An entry from the web view: only error/warn/info, quotes scrubbed, at most [`UI_PER_MINUTE`]
/// per minute. Returns whether it was stored.
pub fn record_ui(level: Level, kind: &str, message: &str) -> bool {
    let now = now_ms();
    {
        let mut log = LOG.lock();
        if now - log.ui_minute >= 60_000 {
            log.ui_minute = now;
            log.ui_count = 0;
        }
        log.ui_count += 1;
        if log.ui_count > UI_PER_MINUTE {
            if log.ui_count == UI_PER_MINUTE + 1 {
                drop(log);
                record(Level::Warn, "ui", "too many messages from the window; more are dropped for a minute");
            }
            return false;
        }
    }
    let kind: String = kind.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').take(16).collect();
    let target = if kind.is_empty() { "ui".to_string() } else { format!("ui:{kind}") };
    record(level, &target, &clip(&scrub_quotes(message), MAX_MESSAGE_CHARS));
    true
}

/// Entries changed after revision `after` (oldest first), at most `limit` (1–500).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub entries: Vec<Entry>,
    /// Revision of the newest change (pass as `after` next time).
    pub rev: u64,
    pub errors: u64,
    pub generation: u64,
    /// More changed entries wait (call again with the new `rev`).
    pub more: bool,
}

pub const MAX_PAGE: u32 = 500;

pub fn page(after: u64, limit: u32) -> Page {
    let limit = limit.clamp(1, MAX_PAGE) as usize;
    let log = LOG.lock();
    // Revisions grow along the ring, so the changed entries are a tail of it.
    let start = log.ring.iter().position(|e| e.rev > after).unwrap_or(log.ring.len());
    let changed = log.ring.len() - start;
    let entries: Vec<Entry> = log.ring.iter().skip(start).take(limit).cloned().collect();
    let rev = entries.last().map_or(log.rev, |e| if changed > limit { e.rev } else { log.rev });
    Page { entries, rev, errors: log.errors, generation: log.generation, more: changed > limit }
}

/// A copy of the entries, all or those with the given ids (at most [`RING_CAP`] ids).
pub fn snapshot(seqs: Option<&[u64]>) -> Vec<Entry> {
    let log = LOG.lock();
    match seqs {
        None => log.ring.iter().cloned().collect(),
        Some(ids) => {
            let ids: std::collections::HashSet<u64> = ids.iter().take(RING_CAP).copied().collect();
            log.ring.iter().filter(|e| ids.contains(&e.seq)).cloned().collect()
        }
    }
}

/// Empties the ring and both log files.
pub fn clear() {
    let mut log = LOG.lock();
    log.ring.clear();
    log.errors = 0;
    log.generation += 1;
    log.rev += 1;
    if let Some(sink) = &mut log.file {
        let _ = fs::remove_file(sink.dir.join(OLD_FILE_NAME));
        if sink.file.set_len(0).is_ok() {
            sink.size = 0;
        }
    }
}

/// Folder of the log files (once [`attach_file`] ran).
pub fn folder() -> Option<PathBuf> {
    LOG.lock().file.as_ref().map(|s| s.dir.clone())
}

/// Starts writing to the log folder; entries logged before go into the file first.
pub fn attach_file(dir: &Path) {
    match FileSink::open(dir) {
        Ok(mut sink) => {
            let mut log = LOG.lock();
            for e in &log.ring {
                sink.write(&report::line(e));
            }
            log.file = Some(sink);
        }
        Err(e) => log::warn!("log file not available: {e}"),
    }
}

/// Called (at most every few seconds) when an error is logged; set once at start.
pub fn on_error(f: impl Fn() + Send + Sync + 'static) {
    let _ = NOTIFY.set(Box::new(f));
}

// ---------------------------------------------------------------------------------------------
// The `log` facade and panics

/// Whether an entry is kept: this crate from `info` (`debug` in debug builds), other crates from
/// `warn` (their `info` is noise for a bug report). The audio decoders only from `error`: they warn
/// about routine recoveries (bytes before a container's marker, the MP3 bit reservoir after a
/// seek), and the audiobook player logs its own failures.
pub fn keeps(target: &str, level: log::Level, debug: bool) -> bool {
    let ours = target.starts_with("studio_lib") || target.starts_with("sozzini_studio") || target.starts_with("studio_pack") || target == "panic";
    let max = match (ours, debug) {
        (true, true) => log::Level::Debug,
        (true, false) => log::Level::Info,
        (false, _) if target.starts_with("symphonia") => log::Level::Error,
        (false, _) => log::Level::Warn,
    };
    level <= max
}

struct Logger {
    debug: bool,
}

impl log::Log for Logger {
    fn enabled(&self, m: &log::Metadata) -> bool {
        keeps(m.target(), m.level(), self.debug)
    }

    fn log(&self, r: &log::Record) {
        if !self.enabled(r.metadata()) || INSIDE.with(Cell::get) {
            return;
        }
        let message = r.args().to_string();
        if self.debug {
            eprintln!("[{}] {}: {}", r.level(), r.target(), message);
        }
        record(Level::from_log(r.level()), r.target(), &message);
    }

    fn flush(&self) {}
}

/// The log line of a panic.
fn panic_line(place: &str, what: &str) -> String {
    format!("panic at {place}: {}", clip(&scrub_quotes(what), 300))
}

/// Installs the logger and the panic hook (once, at the very start).
pub fn install() {
    let debug = cfg!(debug_assertions);
    if log::set_boxed_logger(Box::new(Logger { debug })).is_ok() {
        log::set_max_level(if debug { log::LevelFilter::Debug } else { log::LevelFilter::Info });
    }
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let place = info.location().map(|l| format!("{}:{}", l.file(), l.line())).unwrap_or_else(|| "unknown place".into());
        let payload = info.payload();
        let what = payload.downcast_ref::<&str>().map(|s| s.to_string()).or_else(|| payload.downcast_ref::<String>().cloned()).unwrap_or_default();
        record(Level::Error, "panic", &panic_line(&place, &what));
        crash::on_panic(&place, &what);
        previous(info);
    }));
}

#[cfg(test)]
pub(crate) fn test_lock() -> parking_lot::MutexGuard<'static, ()> {
    static L: Mutex<()> = parking_lot::const_mutex(());
    L.lock()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_home_and_user() {
        let r = Redactor::new(Some(Path::new("/Users/marcin")), Some("marcin"));
        assert_eq!(r.apply("open /Users/marcin/Library/x.db failed"), "open ~/Library/x.db failed");
        assert_eq!(r.apply("volume /Volumes/Marcin's disk"), "volume /Volumes/<user>'s disk");
        // Only whole words: other names that contain it stay.
        assert_eq!(r.apply("marcinek and marcin_x and MARCIN"), "marcinek and marcin_x and <user>");
        let w = Redactor::new(Some(Path::new(r"C:\Users\Łukasz")), Some("Łukasz"));
        assert_eq!(w.apply(r"C:\Users\Łukasz\AppData\x and c:/users/łukasz/y"), r"~\AppData\x and ~/y");
        assert_eq!(w.apply("ŁUKASZ wrote"), "<user> wrote");
        // Too short to redact safely.
        assert_eq!(Redactor::new(Some(Path::new("/")), Some("a")).apply("/a b"), "/a b");
    }

    #[test]
    fn redacts_names_with_long_lowercase_and_either_normal_form() {
        // "İ" lowercases to two characters ("i̇"): needle and text are lowercased alike.
        let r = Redactor::new(Some(Path::new("/home/İsmail")), Some("İsmail"));
        assert_eq!(r.apply("by \u{130}smail in /home/\u{130}smail/x and i\u{307}smail"), "by <user> in ~/x and <user>");
        assert_eq!(r.apply("İsmailov"), "İsmailov");
        // macOS hands out decomposed names ("José" as "Jose" + U+0301); text may carry either form.
        let nfd = Redactor::new(Some(Path::new("/Users/Jose\u{301}")), None);
        assert_eq!(nfd.apply("open /Users/Jos\u{e9}/a and /Users/Jose\u{301}/b"), "open ~/a and ~/b");
        let nfc = Redactor::new(Some(Path::new("/Users/Jos\u{e9}")), None);
        assert_eq!(nfc.apply("open /Users/Jose\u{301}/a"), "open ~/a");
    }

    #[test]
    fn scrubs_quoted_values() {
        assert_eq!(scrub_quotes(r#"fts5: syntax error near "Gnade Gottes""#), r#"fts5: syntax error near "…""#);
        assert_eq!(scrub_quotes("Cannot read properties of undefined (reading 'title')"), "Cannot read properties of undefined (reading '…')");
        assert_eq!(scrub_quotes("Can't find variable: x"), "Can't find variable: x");
        assert_eq!(scrub_quotes("note „Mein Gebet“ and «texte» and `q` and ''"), "note „…“ and «…» and `…` and ''");
        assert_eq!(scrub_quotes("'it's mine' done"), "'…' done");
    }

    #[test]
    fn unclosed_and_escaped_quotes_fail_closed() {
        // An unclosed quote hides everything after it.
        assert_eq!(scrub_quotes("unclosed \"quote is gone"), "unclosed \"…");
        assert_eq!(scrub_quotes("reading 'my note"), "reading '…");
        assert_eq!(scrub_quotes("note „Mein Gebet"), "note „…");
        assert_eq!(scrub_quotes("note “prayer"), "note “…");
        assert_eq!(scrub_quotes("texte «prière"), "texte «…");
        assert_eq!(scrub_quotes("ends with \""), "ends with \"");
        // Debug-escaped quotes inside a quote do not end it.
        assert_eq!(scrub_quotes(r#"Err(Parse("near \"Gnade\" here")) at x"#), r#"Err(Parse("…")) at x"#);
        assert_eq!(scrub_quotes(r#"a "b\\" c "d" e"#), r#"a "…" c "…" e"#);
        assert_eq!(scrub_quotes(r#"a "x \" secret"#), r#"a "…"#);
        assert_eq!(scrub_quotes("a 'it\\'s' b"), "a '…' b");
    }

    #[test]
    fn long_quotes_are_scrubbed_before_the_cut() {
        let _g = test_lock();
        clear();
        LOG.lock().ui_minute = now_ms();
        LOG.lock().ui_count = 0;
        let secret = "my secret sermon ".repeat(400);
        assert!(record_ui(Level::Error, "onerror", &format!("TypeError: \"{secret}\" is not a function")));
        let e = snapshot(None).pop().unwrap();
        assert_eq!(e.message, "TypeError: \"…\" is not a function");
        let line = panic_line("src/x.rs:1", &format!("bad value \"{secret}\" and more"));
        assert_eq!(line, "panic at src/x.rs:1: bad value \"…\" and more");
        let line = panic_line("src/x.rs:1", &format!("{} \"{secret}", "x".repeat(400)));
        assert!(!line.contains("secret") && line.chars().count() < 400, "{line}");
        clear();
    }

    #[test]
    fn clips_by_characters() {
        assert_eq!(clip("äöü", 2), "äö…");
        assert_eq!(clip("abc", 3), "abc");
    }

    #[test]
    fn filters_levels_by_origin() {
        assert!(keeps("studio_lib::commands", log::Level::Info, false));
        assert!(!keeps("studio_lib::commands", log::Level::Debug, false));
        assert!(keeps("studio_lib::pdf", log::Level::Debug, true));
        assert!(!keeps("tauri::manager", log::Level::Info, true));
        assert!(keeps("tauri::manager", log::Level::Warn, false));
        assert!(keeps("panic", log::Level::Error, false));
        assert!(!keeps("symphonia_core::formats::probe", log::Level::Warn, true));
        assert!(keeps("symphonia_bundle_mp3::layer3", log::Level::Error, false));
    }

    #[test]
    fn ring_is_bounded_and_repeats_fold() {
        let mut log = Log::default();
        for i in 0..RING_CAP + 50 {
            log.push(Level::Info, "t".into(), format!("m{i}"), 1);
        }
        assert_eq!(log.ring.len(), RING_CAP);
        assert_eq!(log.ring.front().unwrap().message, "m50");
        log.push(Level::Warn, "t".into(), "same".into(), 2);
        log.push(Level::Warn, "t".into(), "same".into(), 3);
        let last = log.ring.back().unwrap();
        assert_eq!((last.repeat, last.time), (2, 3));
        assert_eq!(last.rev, log.rev);
        assert_eq!(log.ring.len(), RING_CAP);
    }

    #[test]
    fn file_rotates_at_the_size_limit() {
        let dir = std::env::temp_dir().join(format!("studio-applog-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let mut sink = FileSink::open(&dir).unwrap();
        let line = "x".repeat(999);
        for _ in 0..1_500 {
            sink.write(&line);
        }
        let cur = fs::metadata(dir.join(FILE_NAME)).unwrap().len();
        let old = fs::metadata(dir.join(OLD_FILE_NAME)).unwrap().len();
        assert!(cur <= MAX_FILE_BYTES && old <= MAX_FILE_BYTES, "{cur} {old}");
        assert!(old > MAX_FILE_BYTES - 2_000);
        // Only two files, never more.
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 2);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn pages_are_bounded_and_follow_revisions() {
        let _g = test_lock();
        clear();
        for i in 0..700 {
            record(Level::Info, "studio_lib::test", &format!("entry {i}"));
        }
        let first = page(0, 10_000);
        assert_eq!(first.entries.len(), MAX_PAGE as usize);
        assert!(first.more);
        let rest = page(first.rev, 10_000);
        assert_eq!(rest.entries.len(), 200);
        assert!(!rest.more);
        assert_eq!(rest.entries.last().unwrap().message, "entry 699");
        // A repeat changes the last entry's revision only.
        record(Level::Info, "studio_lib::test", "entry 699");
        let again = page(rest.rev, 10);
        assert_eq!(again.entries.len(), 1);
        assert_eq!((again.entries[0].seq, again.entries[0].repeat), (rest.entries.last().unwrap().seq, 2));
        assert!(page(again.rev, 10).entries.is_empty());
        let gen = again.generation;
        clear();
        let p = page(0, 10);
        assert!(p.entries.is_empty());
        assert_eq!(p.generation, gen + 1);
    }

    #[test]
    fn ui_entries_are_scrubbed_cut_and_rate_limited() {
        let _g = test_lock();
        clear();
        LOG.lock().ui_minute = now_ms();
        LOG.lock().ui_count = 0;
        assert!(record_ui(Level::Error, "onerror", &format!("TypeError: x is \"secret note\" {}", "y".repeat(5_000))));
        let e = snapshot(None).pop().unwrap();
        assert_eq!(e.target, "ui:onerror");
        assert!(e.message.starts_with("TypeError: x is \"…\" yyy"));
        assert!(e.message.chars().count() <= MAX_MESSAGE_CHARS + 1);
        for i in 1..UI_PER_MINUTE {
            assert!(record_ui(Level::Warn, "ipc", &format!("m{i}")));
        }
        assert!(!record_ui(Level::Warn, "ipc", "dropped"));
        assert!(!record_ui(Level::Warn, "ipc", "dropped too"));
        let all = snapshot(None);
        assert_eq!(all.len(), UI_PER_MINUTE as usize + 1);
        assert!(all.last().unwrap().message.starts_with("too many messages"));
        // Odd kinds are reduced to a short, safe name.
        LOG.lock().ui_count = 0;
        record_ui(Level::Info, "a b/c<script>-very-long-kind-name", "m");
        assert_eq!(snapshot(None).last().unwrap().target, "ui:abcscript-very-l");
        clear();
    }

    #[test]
    fn snapshot_selects_by_id() {
        let _g = test_lock();
        clear();
        record(Level::Info, "studio_lib::t", "a");
        record(Level::Warn, "studio_lib::t", "b");
        record(Level::Error, "studio_lib::t", "c");
        let all = snapshot(None);
        let picked = snapshot(Some(&[all[0].seq, all[2].seq, 999_999]));
        assert_eq!(picked.iter().map(|e| e.message.as_str()).collect::<Vec<_>>(), ["a", "c"]);
        assert_eq!(page(0, 10).errors, 1);
        clear();
    }
}
