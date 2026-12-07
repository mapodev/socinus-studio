//! `socinusstudio://` links and opened study packs (FEATURES N45, N53).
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

use std::collections::VecDeque;
use std::path::Path;

use parking_lot::Mutex;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime, Webview};

use crate::windows;

/// URL scheme registered with the OS (`tauri.conf.json` › `plugins.deep-link`).
pub const SCHEME: &str = "socinusstudio";
/// File extension of study packs (`user::pack`).
pub const PACK_EXT: &str = "sstudy";
/// Event to one window: something is waiting in the inbox (payload empty).
pub const OPEN_EVENT: &str = "deeplink:open";
/// Longest link accepted (a reference link is far shorter).
pub const MAX_URL: usize = 2048;
/// Items kept until a window takes them.
const MAX_PENDING: usize = 32;

/// Something the OS asked the app to open.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Incoming {
    /// A `socinusstudio://…` link (unparsed; the frontend validates it).
    Link { url: String },
    /// A study pack file (absolute path as given by the OS).
    Pack { path: String },
}

fn is_pack_path(p: &str) -> bool {
    Path::new(p).extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case(PACK_EXT))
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

/// What a single argument or URL is: a link of our scheme, a study pack (path or `file://` URL)
/// or nothing we handle.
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
        return is_pack_path(&path).then_some(Incoming::Pack { path });
    }
    if arg.starts_with('-') {
        return None;
    }
    is_pack_path(arg).then(|| Incoming::Pack { path: arg.to_string() })
}

/// The links and packs among the arguments of a launch (`args[0]` is the executable).
pub fn from_args(args: &[String]) -> Vec<Incoming> {
    args.iter().skip(1).filter_map(|a| classify(a)).take(MAX_PENDING).collect()
}

/// Items waiting for a window (managed state).
#[derive(Default)]
pub struct Inbox(Mutex<VecDeque<Incoming>>);

impl Inbox {
    pub fn push(&self, items: impl IntoIterator<Item = Incoming>) {
        let mut q = self.0.lock();
        for item in items {
            if q.len() >= MAX_PENDING {
                q.pop_front();
            }
            q.push_back(item);
        }
    }

    pub fn take(&self) -> Vec<Incoming> {
        self.0.lock().drain(..).collect()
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
    let mut first: Vec<Incoming> = from_args(&std::env::args().collect::<Vec<_>>());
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
        assert_eq!(classify("--mcp"), None);
        assert_eq!(classify("-psn_0_12345"), None);
        assert_eq!(classify(&format!("socinusstudio://search?q={}", "x".repeat(MAX_URL))), None);
    }

    #[test]
    fn arguments_skip_the_executable_and_flags() {
        let got = from_args(&s(&["studio.sstudy", "--flag", "socinusstudio://ref/Rom.8", "b.sstudy"]));
        assert_eq!(got, vec![Incoming::Link { url: "socinusstudio://ref/Rom.8".into() }, Incoming::Pack { path: "b.sstudy".into() }]);
        assert!(from_args(&[]).is_empty());
    }

    #[test]
    fn inbox_keeps_order_and_a_bound() {
        let inbox = Inbox::default();
        inbox.push((0..40).map(|i| Incoming::Link { url: format!("socinusstudio://ref/John.1.{i}") }));
        let got = inbox.take();
        assert_eq!(got.len(), MAX_PENDING);
        assert_eq!(got[0], Incoming::Link { url: "socinusstudio://ref/John.1.8".into() });
        assert!(inbox.take().is_empty());
    }

    #[test]
    fn percent_decoding_is_lenient() {
        assert_eq!(percent_decode("a%20b%C3%A4"), "a bä");
        assert_eq!(percent_decode("100%"), "100%");
        assert_eq!(percent_decode("%zz"), "%zz");
    }
}
