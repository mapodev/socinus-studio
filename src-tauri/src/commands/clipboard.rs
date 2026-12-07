//! Multi-flavour clipboard for footnote-ready copy (FEATURES N32).
//!
//! The UI formats a quote with its citation as plain text, HTML (Word footnote markup) and RTF
//! (`\footnote`), and this command puts all flavours on the clipboard in one write, so the target
//! application takes the richest one it understands:
//!
//! - **macOS:** `NSPasteboard` with plain text, HTML and RTF (Word, Pages and TextEdit take RTF).
//! - **Windows, Linux:** `arboard` with HTML (`CF_HTML` / `text/html`) and plain text; RTF is
//!   dropped there (graceful degradation: Word on Windows reads the footnote from the HTML flavour,
//!   other editors get the visible text with its note).
//!
//! The text was already granted by the guard (protected quotes come from `cite_work_quote` or
//! `share_protected`); this command caps every flavour at about one export action of the guard
//! (`MAX_PLAIN_CHARS`), so it cannot be used to move bulk text. A grant token from
//! `guard::check_export` is not required: the quote paths hand the text to JS first anyway.

use parking_lot::Mutex;
use serde::Deserialize;

use crate::content::{ContentError, Result};

/// Largest plain text accepted (characters): the guard's per-action total (export rule v2) plus
/// room for the citation and footnote, so this command cannot move more than one granted export.
pub const MAX_PLAIN_CHARS: usize = crate::guard::TOTAL_CHAR_LIMIT + 2_000;
/// Largest HTML flavour (bytes): the plain text in UTF-8 with escapes and footnote markup.
pub const MAX_HTML_BYTES: usize = 128 * 1024;
/// Largest RTF flavour (bytes): RTF escapes every non-ASCII character (`\uNNNN?`), so Greek or
/// Polish text needs several bytes per character.
pub const MAX_RTF_BYTES: usize = 256 * 1024;

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardContent {
    pub plain: String,
    pub html: Option<String>,
    pub rtf: Option<String>,
}

impl ClipboardContent {
    /// Size limits and RTF sanity (it must be an RTF document, never arbitrary bytes).
    pub fn validate(&self) -> Result<()> {
        // Bytes first: a cheap bound before counting characters.
        if self.plain.len() > MAX_PLAIN_CHARS * 4 || self.plain.chars().count() > MAX_PLAIN_CHARS {
            return Err(ContentError::Other("clipboard text too large".into()));
        }
        if self.html.as_ref().is_some_and(|h| h.len() > MAX_HTML_BYTES) || self.rtf.as_ref().is_some_and(|r| r.len() > MAX_RTF_BYTES) {
            return Err(ContentError::Other("clipboard text too large".into()));
        }
        if let Some(rtf) = &self.rtf {
            if !rtf.starts_with("{\\rtf1") {
                return Err(ContentError::Other("not an RTF document".into()));
            }
        }
        Ok(())
    }
}

/// One clipboard handle for the whole process: on Linux (X11) the contents live only as long as
/// the handle that set them, so it is never dropped.
static CLIPBOARD: Mutex<Option<arboard::Clipboard>> = Mutex::new(None);

/// Plain text and HTML through `arboard` (all platforms).
fn write_portable(content: &ClipboardContent) -> Result<()> {
    let mut guard = CLIPBOARD.lock();
    if guard.is_none() {
        *guard = Some(arboard::Clipboard::new().map_err(|e| ContentError::Other(format!("clipboard: {e}")))?);
    }
    let Some(clipboard) = guard.as_mut() else { return Err(ContentError::Other("clipboard unavailable".into())) };
    let result = match &content.html {
        Some(html) => clipboard.set_html(html.as_str(), Some(content.plain.as_str())),
        None => clipboard.set_text(content.plain.as_str()),
    };
    result.map_err(|e| ContentError::Other(format!("clipboard: {e}")))
}

/// Plain text, HTML and RTF in one `NSPasteboard` write.
#[cfg(target_os = "macos")]
fn write_native(content: &ClipboardContent) -> Result<()> {
    use objc2_app_kit::{NSPasteboard, NSPasteboardTypeHTML, NSPasteboardTypeRTF, NSPasteboardTypeString};
    use objc2_foundation::{NSData, NSString};

    let board = NSPasteboard::generalPasteboard();
    board.clearContents();
    // SAFETY: the pasteboard type constants are immutable statics exported by AppKit.
    let (string_type, html_type, rtf_type) = unsafe { (NSPasteboardTypeString, NSPasteboardTypeHTML, NSPasteboardTypeRTF) };
    let mut ok = board.setString_forType(&NSString::from_str(&content.plain), string_type);
    if let Some(html) = &content.html {
        ok &= board.setString_forType(&NSString::from_str(html), html_type);
    }
    if let Some(rtf) = &content.rtf {
        ok &= board.setData_forType(Some(&NSData::with_bytes(rtf.as_bytes())), rtf_type);
    }
    if ok {
        Ok(())
    } else {
        Err(ContentError::Other("clipboard: the pasteboard refused the data".into()))
    }
}

/// Which flavours the current platform writes (shown in the UI hint and checked in tests).
pub fn supported_flavours() -> &'static [&'static str] {
    if cfg!(target_os = "macos") {
        &["plain", "html", "rtf"]
    } else {
        &["plain", "html"]
    }
}

/// Puts plain text and, when given, HTML and RTF on the clipboard. Returns the flavours written.
#[tauri::command]
pub fn clipboard_write(content: ClipboardContent) -> Result<Vec<String>> {
    content.validate()?;
    #[cfg(target_os = "macos")]
    let written = write_native(&content);
    #[cfg(not(target_os = "macos"))]
    let written = write_portable(&content);
    // If the native path failed, the portable one still delivers text and HTML.
    if written.is_err() {
        write_portable(&ClipboardContent { rtf: None, ..content.clone() })?;
        return Ok(["plain", "html"].iter().filter(|f| **f == "plain" || content.html.is_some()).map(|f| f.to_string()).collect());
    }
    Ok(supported_flavours()
        .iter()
        .filter(|f| match **f {
            "html" => content.html.is_some(),
            "rtf" => content.rtf.is_some(),
            _ => true,
        })
        .map(|f| f.to_string())
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_sizes_and_rtf() {
        let ok = ClipboardContent { plain: "a".into(), html: Some("<p>a</p>".into()), rtf: Some("{\\rtf1 a}".into()) };
        assert!(ok.validate().is_ok());
        // One maximal guarded export with its citation fits, in any script; more does not.
        let full = ClipboardContent { plain: "λ".repeat(crate::guard::TOTAL_CHAR_LIMIT + 1_000), ..Default::default() };
        assert!(full.validate().is_ok());
        let big = ClipboardContent { plain: "x".repeat(MAX_PLAIN_CHARS + 1), ..Default::default() };
        assert!(big.validate().is_err());
        assert!(MAX_PLAIN_CHARS < 40_000, "about one export action, not a bulk channel");
        let big_html = ClipboardContent { plain: "a".into(), html: Some("x".repeat(MAX_HTML_BYTES + 1)), rtf: None };
        assert!(big_html.validate().is_err());
        let big_rtf = ClipboardContent { plain: "a".into(), html: None, rtf: Some(format!("{{\\rtf1 {}}}", "x".repeat(MAX_RTF_BYTES))) };
        assert!(big_rtf.validate().is_err());
        let not_rtf = ClipboardContent { plain: "a".into(), html: None, rtf: Some("hello".into()) };
        assert!(not_rtf.validate().is_err());
    }

    #[test]
    fn deserializes_from_the_ui() {
        let c: ClipboardContent = serde_json::from_value(serde_json::json!({ "plain": "p", "html": "<b>h</b>" })).unwrap();
        assert_eq!(c.plain, "p");
        assert_eq!(c.html.as_deref(), Some("<b>h</b>"));
        assert!(c.rtf.is_none());
    }

    #[test]
    fn platform_flavours() {
        let f = supported_flavours();
        assert!(f.contains(&"plain") && f.contains(&"html"));
        assert_eq!(f.contains(&"rtf"), cfg!(target_os = "macos"));
    }
}
