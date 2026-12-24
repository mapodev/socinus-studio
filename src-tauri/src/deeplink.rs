//! `socinusstudio://` links, opened study packs (FEATURES N45, N53) and audiobooks opened with the
//! app (`.m4b`, plan 1.0.0 AB5: "Open with", registered as a viewer, never the default).
//!
//! Rust only *receives* links and files and hands them to a workspace window; the frontend parses
//! and routes them (`src/core/deeplink.ts`, `src/app/deeplinks.ts`). Links carry references only.
//!
//! Where links and files come from:
//! - macOS: the OS sends an Apple Event to the running app; the deep-link plugin turns URL events
//!   into `on_open_url` (files opened in Finder arrive the same way as `file://` URLs).
//! - Windows/Linux: the OS starts a second process with the link or file as argument; the
//!   single-instance plugin forwards its arguments (`windows::on_second_launch`). A first launch
//!   by link or file reads its own arguments at setup.
//!
//! Everything waits in the [`Inbox`] until a window takes it (`deeplink_take`): a window that is
//! still loading (cold start by link) picks the items up as soon as its page has mounted.
//!
//! Links are throttled ([`LINK_INTERVAL`]): a link arriving sooner than that after the last one
//! replaces a link still waiting, or is dropped, so a flood of links (a web page opening the scheme
//! in a loop) cannot drive the app; the frontend also asks before a link loads protected text.

use std::collections::VecDeque;
use std::path::Path;
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime, Webview};

use crate::windows;

/// URL scheme registered with the OS (`tauri.conf.json` › `plugins.deep-link`).
pub const SCHEME: &str = "socinusstudio";
/// File extension of study packs (`user::pack`).
pub const PACK_EXT: &str = "sstudy";
/// File extension of audiobooks the OS may open with the app (`tauri.conf.json` ›
/// `bundle.fileAssociations`; other audio formats come in by dialog, drop or the Downloads watch).
pub const AUDIOBOOK_EXT: &str = "m4b";
/// Event to one window: something is waiting in the inbox (payload empty).
pub const OPEN_EVENT: &str = "deeplink:open";
/// Longest link accepted (a reference link is far shorter).
pub const MAX_URL: usize = 2048;
/// Items kept until a window takes them.
const MAX_PENDING: usize = 32;
/// At most one link per this interval reaches the app; links in between coalesce.
pub const LINK_INTERVAL: Duration = Duration::from_secs(1);

/// Something the OS asked the app to open.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Incoming {
    /// A `socinusstudio://…` link (unparsed; the frontend validates it).
    Link { url: String },
    /// A study pack file (absolute path as given by the OS).
    Pack { path: String },
    /// An audiobook file opened with the app (absolute path); the window asks before importing it.
    Audiobook { path: String },
}

impl Incoming {
    /// The file of a pack or an audiobook.
    fn file(&self) -> Option<&str> {
        match self {
            Incoming::Pack { path } | Incoming::Audiobook { path } => Some(path),
            Incoming::Link { .. } => None,
        }
    }

    fn with_file(&self, path: String) -> Incoming {
        match self {
            Incoming::Audiobook { .. } => Incoming::Audiobook { path },
            _ => Incoming::Pack { path },
        }
    }
}

fn has_ext(p: &str, ext: &str) -> bool {
    Path::new(p).extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case(ext))
}

/// A file path we open: a study pack or an audiobook.
fn file_item(path: String) -> Option<Incoming> {
    if has_ext(&path, PACK_EXT) {
        Some(Incoming::Pack { path })
    } else if has_ext(&path, AUDIOBOOK_EXT) {
        Some(Incoming::Audiobook { path })
    } else {
        None
    }
}

/// Decodes `%xx` escapes of a `file://` URL path (invalid escapes stay as they are).
fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    let hex = |b: u8| (b as char).to_digit(16).map(|d| d as u8);
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex(bytes[i + 1]), hex(bytes[i + 2])) {
                out.push(hi * 16 + lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// What a single argument or URL is: a link of our scheme, a study pack or an audiobook (path or
/// `file://` URL) or nothing we handle.
pub fn classify(arg: &str) -> Option<Incoming> {
    let arg = arg.trim();
    if arg.is_empty() || arg.len() > MAX_URL {
        return None;
    }
    let lower = arg.to_ascii_lowercase();
    if lower.starts_with(&format!("{SCHEME}:")) {
        return Some(Incoming::Link { url: arg.to_string() });
    }
    if let Some(rest) = lower.strip_prefix("file://") {
        // `file:///Users/…` (macOS/Linux) or `file:///C:/…` (Windows).
        let raw = &arg[arg.len() - rest.len()..];
        let path = raw.strip_prefix("localhost").unwrap_or(raw);
        let mut path = percent_decode(path);
        if cfg!(windows) && path.len() > 2 && path.as_bytes()[0] == b'/' && path.as_bytes()[2] == b':' {
            path.remove(0);
        }
        return file_item(path);
    }
    if arg.starts_with('-') {
        return None;
    }
    file_item(arg.to_string())
}

/// The links, packs and audiobooks among the arguments of a launch (`args[0]` is the executable).
/// A file given relative to the launching shell is resolved against its working directory `cwd`
/// (the approval and the import need absolute paths); a file that is not there is dropped here,
/// with a log line.
pub fn from_args(args: &[String], cwd: &Path) -> Vec<Incoming> {
    args.iter()
        .skip(1)
        .filter_map(|a| classify(a))
        .filter_map(|item| match item.file() {
            Some(path) => {
                let full = cwd.join(path);
                if full.is_absolute() && full.is_file() {
                    Some(item.with_file(full.to_string_lossy().into_owned()))
                } else {
                    log::warn!("file argument skipped: not a file");
                    None
                }
            }
            None => Some(item),
        })
        .take(MAX_PENDING)
        .collect()
}

/// Items waiting for a window (managed state).
#[derive(Default)]
pub struct Inbox(Mutex<InboxState>);

#[derive(Default)]
pub struct InboxState {
    queue: VecDeque<Incoming>,
    /// When the last link was accepted.
    last_link: Option<Instant>,
}

impl Inbox {
    pub fn push(&self, items: impl IntoIterator<Item = Incoming>) {
        self.push_at(items, Instant::now());
    }

    /// Queues `items` received at `now`. A link within [`LINK_INTERVAL`] of the last accepted one
    /// replaces the newest link still waiting (the newest wins) or, if none waits, is dropped.
    pub fn push_at(&self, items: impl IntoIterator<Item = Incoming>, now: Instant) {
        let mut st = self.0.lock();
        for item in items {
            if let Some(path) = item.file() {
                crate::commands::approved::approve(&[std::path::PathBuf::from(path)]);
            }
            if matches!(item, Incoming::Link { .. }) {
                let soon = st.last_link.is_some_and(|t| now.saturating_duration_since(t) < LINK_INTERVAL);
                if soon {
                    if let Some(waiting) = st.queue.iter_mut().rev().find(|i| matches!(i, Incoming::Link { .. })) {
                        *waiting = item;
                    }
                    continue;
                }
                st.last_link = Some(now);
            }
            if st.queue.len() >= MAX_PENDING {
                st.queue.pop_front();
            }
            st.queue.push_back(item);
        }
    }

    pub fn take(&self) -> Vec<Incoming> {
        self.0.lock().queue.drain(..).collect()
    }
}

/// Queues links/packs and tells the focused workspace window (or the first one) to take them; with
/// no window left (macOS) the session's windows reopen and take them once loaded.
pub fn deliver<R: Runtime>(app: &AppHandle<R>, items: Vec<Incoming>) {
    if items.is_empty() {
        return;
    }
    app.state::<Inbox>().push(items);
    match windows::menu_target(app) {
        Some(label) => {
            if let Some(w) = app.get_webview_window(&label) {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
            if let Err(e) = app.emit_to(label.as_str(), OPEN_EVENT, ()) {
                log::warn!("deep link not announced: {e}");
            }
        }
        None => windows::reopen(app),
    }
}

/// Wires the deep-link plugin into the inbox (called in `setup`).
pub fn install<R: Runtime>(app: &tauri::App<R>) {
    use tauri_plugin_deep_link::DeepLinkExt;
    app.manage(Inbox::default());
    // AppImage and unpackaged builds: (re-)register the scheme for this executable. Installed
    // packages (deb/rpm/msi/nsis/app) register it at install time.
    #[cfg(any(target_os = "linux", all(windows, debug_assertions)))]
    if let Err(e) = app.deep_link().register_all() {
        log::warn!("deep link scheme not registered: {e}");
    }
    let handle = app.handle().clone();
    app.deep_link().on_open_url(move |event| {
        let items: Vec<Incoming> = event.urls().iter().filter_map(|u| classify(u.as_str())).collect();
        deliver(&handle, items);
    });
    // Started by a link (Windows/Linux: our own arguments; the plugin also records them).
    let cwd = std::env::current_dir().unwrap_or_default();
    let mut first: Vec<Incoming> = from_args(&std::env::args().collect::<Vec<_>>(), &cwd);
    if let Ok(Some(urls)) = app.deep_link().get_current() {
        for u in urls {
            if let Some(item) = classify(u.as_str()) {
                if !first.contains(&item) {
                    first.push(item);
                }
            }
        }
    }
    app.state::<Inbox>().push(first);
    // Links and data changes from the MCP server process (`crate::mcp::bridge`) arrive the same way.
    crate::mcp::bridge::start(app.handle());
}

/// Takes the waiting links and packs (only workspace windows).
#[tauri::command]
pub fn deeplink_take(webview: Webview, inbox: tauri::State<'_, Inbox>) -> Vec<Incoming> {
    if !windows::is_workspace_label(webview.label()) {
        return Vec::new();
    }
    inbox.take()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn classifies_links_and_packs() {
        assert_eq!(classify("socinusstudio://ref/John.3.16"), Some(Incoming::Link { url: "socinusstudio://ref/John.3.16".into() }));
        assert_eq!(classify("SocinusStudio://word/G26"), Some(Incoming::Link { url: "SocinusStudio://word/G26".into() }));
        assert_eq!(classify("/home/a/Hauskreis.sstudy"), Some(Incoming::Pack { path: "/home/a/Hauskreis.sstudy".into() }));
        assert_eq!(classify("C:\\Users\\a\\Kurs.SSTUDY"), Some(Incoming::Pack { path: "C:\\Users\\a\\Kurs.SSTUDY".into() }));
        assert_eq!(classify("file:///Users/a/Mein%20Kurs.sstudy"), Some(Incoming::Pack { path: "/Users/a/Mein Kurs.sstudy".into() }));
        assert_eq!(classify("https://example.org/x"), None);
        assert_eq!(classify("file:///Users/a/notes.txt"), None);
        // Audiobooks opened with the app: `.m4b` only, never other audio.
        assert_eq!(classify("/Users/a/Über die Kirche.M4B"), Some(Incoming::Audiobook { path: "/Users/a/Über die Kirche.M4B".into() }));
        assert_eq!(classify("file:///Users/a/H%C3%B6rbuch%201.m4b"), Some(Incoming::Audiobook { path: "/Users/a/Hörbuch 1.m4b".into() }));
        assert_eq!(classify("C:\\Users\\a\\Buch.m4b"), Some(Incoming::Audiobook { path: "C:\\Users\\a\\Buch.m4b".into() }));
        for other in ["/Users/a/Kapitel 1.mp3", "/Users/a/b.m4a", "/Users/a/c.flac", "file:///Users/a/d.mp3", "/Users/a/e.m4b.part"] {
            assert_eq!(classify(other), None, "{other}");
        }
        assert_eq!(classify("--mcp"), None);
        assert_eq!(classify("-psn_0_12345"), None);
        assert_eq!(classify(&format!("socinusstudio://search?q={}", "x".repeat(MAX_URL))), None);
    }

    #[test]
    fn arguments_skip_the_executable_and_flags() {
        let dir = std::env::temp_dir().join(format!("sozzini-deeplink-args-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("b.sstudy"), b"pack").unwrap();
        let got = from_args(&s(&["studio.sstudy", "--flag", "socinusstudio://ref/Rom.8", "b.sstudy"]), &dir);
        let b = dir.join("b.sstudy").to_string_lossy().into_owned();
        assert_eq!(got, vec![Incoming::Link { url: "socinusstudio://ref/Rom.8".into() }, Incoming::Pack { path: b.clone() }]);
        assert!(from_args(&[], &dir).is_empty());
        // Relative to the launching shell, absolute stays absolute; packs that are no file are dropped.
        assert_eq!(from_args(&s(&["studio", &b]), Path::new("/elsewhere")), vec![Incoming::Pack { path: b.clone() }]);
        assert!(from_args(&s(&["studio", "missing.sstudy"]), &dir).is_empty());
        assert!(from_args(&s(&["studio", "b.sstudy"]), Path::new("")).is_empty(), "no working directory: no guess");
        // Audiobooks the same way: absolute, existing files only.
        std::fs::write(dir.join("Buch.m4b"), b"audio").unwrap();
        let book = dir.join("Buch.m4b").to_string_lossy().into_owned();
        assert_eq!(from_args(&s(&["studio", "Buch.m4b"]), &dir), vec![Incoming::Audiobook { path: book.clone() }]);
        assert!(from_args(&s(&["studio", "fehlt.m4b"]), &dir).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn link(i: usize) -> Incoming {
        Incoming::Link { url: format!("socinusstudio://ref/John.1.{i}") }
    }

    #[test]
    fn inbox_keeps_order_and_a_bound() {
        let inbox = Inbox::default();
        let t0 = Instant::now();
        for i in 0..40 {
            inbox.push_at([link(i)], t0 + LINK_INTERVAL * i as u32);
        }
        let got = inbox.take();
        assert_eq!(got.len(), MAX_PENDING);
        assert_eq!(got[0], link(8));
        assert!(inbox.take().is_empty());
        // Packs and audiobooks are not throttled.
        inbox.push_at((0..3).map(|i| Incoming::Pack { path: format!("/a/{i}.sstudy") }), t0);
        inbox.push_at((0..7).map(|i| Incoming::Audiobook { path: format!("/a/teil-{i}.m4b") }), t0);
        assert_eq!(inbox.take().len(), 10);
    }

    /// A flood of links (a page opening the scheme in a loop) reaches the app as at most one link
    /// per second: the newest of a burst waits, the rest are dropped.
    #[test]
    fn link_flood_is_throttled_and_coalesced() {
        let inbox = Inbox::default();
        let t0 = Instant::now();
        let ms = |n: u64| t0 + Duration::from_millis(n);
        inbox.push_at((0..500).map(link), t0);
        assert_eq!(inbox.take(), vec![link(499)], "one burst: the newest link only");
        inbox.push_at([link(1)], ms(300));
        assert!(inbox.take().is_empty(), "within the interval and nothing waiting: dropped");
        inbox.push_at([link(2)], ms(1000));
        inbox.push_at([link(3)], ms(1500));
        inbox.push_at([link(4)], ms(2100));
        assert_eq!(inbox.take(), vec![link(3), link(4)]);
    }

    #[test]
    fn percent_decoding_is_lenient() {
        assert_eq!(percent_decode("a%20b%C3%A4"), "a bä");
        assert_eq!(percent_decode("100%"), "100%");
        assert_eq!(percent_decode("%zz"), "%zz");
    }
}
