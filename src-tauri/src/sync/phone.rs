//! "Connect a phone" (Settings › Sync): the link a QR code carries to Socinus Bible.
//!
//! Without a server the code cannot carry the file. It only tells the phone which file to choose:
//! `socinusbible://sync/join?v=1&id=<syncId>&name=<file name>&p=<provider>`. The app opens its
//! sync screen with the guide of that provider, lets the user pick the file and refuses a file
//! whose `syncId` (or `aliases`, SPEC §9.5) does not contain `id`.
//!
//! Never in the link: the passphrase, keys, the folder path or any entry of the user. The syncId
//! is no secret (it stands in plain text in every file header, SPEC §6.2). The QR code is made
//! here, offline, by the `qrcode` crate.

use std::path::{Component, Path};

use qrcode::{Color, EcLevel, QrCode};
use serde::Serialize;

/// Scheme and path of the link (the app's `expo.scheme` is `socinusbible`).
pub const LINK_BASE: &str = "socinusbible://sync/join";
/// Version of the link format; the app refuses other versions.
pub const LINK_VERSION: u32 = 1;
/// Longest file name the link carries (the app has the same limit).
pub const NAME_MAX: usize = 120;
/// Longest link: without the name a link has 72 to 78 characters; a longer encoded name is left out, so
/// the code stays small enough to scan from a screen (version 10 or lower at level M, 213 bytes) and far
/// below the app's limit of 512.
pub const LINK_MAX: usize = 200;

/// What the QR code shows, with its modules (`width` × `width`, row by row, `1` = dark).
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PhoneLink {
    pub link: String,
    /// `icloud`, `dropbox`, `onedrive`, `gdrive`, `nextcloud` or `other`.
    pub provider: &'static str,
    /// The file name as the phone shows it in the picker (`None` when it cannot be carried).
    pub file_name: Option<String>,
    pub width: usize,
    pub modules: String,
}

/// The cloud service of a sync file, from the folders of its path below `home` (the first one
/// that names a service wins, so a folder "Dropbox" inside iCloud Drive is still iCloud; the
/// user's own name in the home path never counts). Syncthing and unknown folders are `other`:
/// the phone shows its general guide.
pub fn provider_of(path: &Path, home: Option<&Path>) -> &'static str {
    let rel = home.and_then(|h| path.strip_prefix(h).ok()).unwrap_or(path);
    for c in rel.components() {
        let Component::Normal(s) = c else { continue };
        let n = s.to_string_lossy().to_lowercase().replace(' ', "");
        if n == "com~apple~clouddocs" || n.starts_with("iclouddrive") {
            return "icloud";
        }
        if n.starts_with("dropbox") {
            return "dropbox";
        }
        if n.starts_with("onedrive") {
            return "onedrive";
        }
        if n.starts_with("googledrive") || matches!(n.as_str(), "mydrive" | "meineablage" | "mójdysk") {
            return "gdrive";
        }
        if n.starts_with("nextcloud") {
            return "nextcloud";
        }
    }
    "other"
}

/// The file name if the phone may show it: ends in `.sscloud`, at most [`NAME_MAX`] characters,
/// no path separators, control or bidi-override characters, not hidden.
pub fn carried_name(name: &str) -> Option<&str> {
    let ok = !name.is_empty()
        && name.chars().count() <= NAME_MAX
        && name.to_lowercase().ends_with(".sscloud")
        && !name.starts_with('.')
        && !name.chars().any(|c| matches!(c, '/' | '\\' | ':') || c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'));
    ok.then_some(name)
}

/// Percent-encoding of a query value: everything but the unreserved characters of RFC 3986.
fn encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 3);
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn is_sync_id(s: &str) -> bool {
    s.len() == 32 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// The link for the sync file at `path` of the set `sync_id`; `None` for an invalid syncId.
pub fn join_link(sync_id: &str, path: &Path, home: Option<&Path>) -> Option<(String, &'static str, Option<String>)> {
    if !is_sync_id(sync_id) {
        return None;
    }
    let provider = provider_of(path, home);
    let build = |name: Option<&str>| {
        let mut link = format!("{LINK_BASE}?v={LINK_VERSION}&id={sync_id}");
        if let Some(n) = name {
            link.push_str("&name=");
            link.push_str(&encode(n));
        }
        link.push_str("&p=");
        link.push_str(provider);
        link
    };
    let name = path.file_name().and_then(|n| n.to_str()).and_then(carried_name);
    match name.map(|n| (n, build(Some(n)))) {
        Some((n, link)) if link.len() <= LINK_MAX => Some((link, provider, Some(n.to_string()))),
        _ => Some((build(None), provider, None)),
    }
}

/// The QR code of `text` (error correction M: still readable from a slightly blurred screen).
pub fn qr_modules(text: &str) -> Option<(usize, String)> {
    let code = QrCode::with_error_correction_level(text.as_bytes(), EcLevel::M).ok()?;
    let width = code.width();
    let modules = code.to_colors().into_iter().map(|c| if c == Color::Dark { '1' } else { '0' }).collect();
    Some((width, modules))
}

/// Link and QR code for the linked file.
pub fn phone_link(sync_id: &str, path: &Path, home: Option<&Path>) -> Option<PhoneLink> {
    let (link, provider, file_name) = join_link(sync_id, path, home)?;
    let (width, modules) = qr_modules(&link)?;
    Some(PhoneLink { link, provider, file_name, width, modules })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    const ID: &str = "0123456789abcdef0123456789abcdef";

    #[test]
    fn the_provider_comes_from_the_first_folder_that_names_a_service() {
        let p = |s: &str| provider_of(Path::new(s), None);
        assert_eq!(p("/Users/a/Library/Mobile Documents/com~apple~CloudDocs/Socinus/Socinus Sync.sscloud"), "icloud");
        assert_eq!(p("/Users/a/Library/Mobile Documents/com~apple~CloudDocs/Dropbox/Socinus Sync.sscloud"), "icloud");
        assert_eq!(p("/Users/a/Library/CloudStorage/Dropbox/Socinus Sync.sscloud"), "dropbox");
        assert_eq!(p("/Users/a/Library/CloudStorage/OneDrive-Personal/Socinus Sync.sscloud"), "onedrive");
        assert_eq!(p("/Users/a/Library/CloudStorage/GoogleDrive-a@b.de/My Drive/Socinus Sync.sscloud"), "gdrive");
        assert_eq!(p("/home/a/Google Drive/Socinus Sync.sscloud"), "gdrive");
        assert_eq!(p("/home/a/Nextcloud/Socinus Sync.sscloud"), "nextcloud");
        assert_eq!(p("C:\\Users\\a\\OneDrive\\Socinus Sync.sscloud".replace('\\', "/").as_str()), "onedrive");
        assert_eq!(p("/home/a/Sync/Socinus Sync.sscloud"), "other");
        assert_eq!(p("/home/a/Socinus Sync.sscloud"), "other");
        assert_eq!(p("/Volumes/GoogleDrive/Meine Ablage/Socinus Sync.sscloud"), "gdrive");
        // the user's name in the home folder never counts
        let home = Path::new("/Users/dropboxfan");
        assert_eq!(provider_of(Path::new("/Users/dropboxfan/Sync/Socinus Sync.sscloud"), Some(home)), "other");
        assert_eq!(provider_of(Path::new("/Users/dropboxfan/Library/CloudStorage/OneDrive-Personal/x.sscloud"), Some(home)), "onedrive");
        assert_eq!(provider_of(Path::new("/Users/dropboxfan/Sync/x.sscloud"), None), "dropbox");
    }

    #[test]
    fn the_link_carries_only_id_name_and_provider() {
        let path = PathBuf::from("/Users/marcin/Library/CloudStorage/Dropbox/Privat/Socinus Sync.sscloud");
        let (link, provider, name) = join_link(ID, &path, None).unwrap();
        assert_eq!(link, format!("socinusbible://sync/join?v=1&id={ID}&name=Socinus%20Sync.sscloud&p=dropbox"));
        assert_eq!(provider, "dropbox");
        assert_eq!(name.as_deref(), Some("Socinus Sync.sscloud"));
        // no folder, no user name, no path separator after the fixed prefix
        let query = &link["socinusbible://sync/join?".len()..];
        assert!(!query.contains("marcin") && !query.contains("Privat") && !query.contains('/'));
    }

    #[test]
    fn names_are_encoded_and_unsafe_names_left_out() {
        let (link, _, _) = join_link(ID, Path::new("/x/Dropbox/Studie & Notizen #2 ż.sscloud"), None).unwrap();
        assert!(link.contains("&name=Studie%20%26%20Notizen%20%232%20%C5%BC.sscloud&"), "{link}");
        for bad in ["/x/a.txt", "/x/.sscloud", "/x/a\u{202e}duolcss.sscloud", "/x/a\u{7}.sscloud"] {
            let (link, _, name) = join_link(ID, Path::new(bad), None).unwrap();
            assert_eq!(name, None, "{bad}");
            assert!(!link.contains("name="), "{bad}");
        }
        // a name the app would take but whose encoding makes the link too long is left out
        let wide = format!("/x/Dropbox/{}.sscloud", "日".repeat(40));
        let (link, provider, name) = join_link(ID, Path::new(&wide), None).unwrap();
        assert_eq!((name, provider), (None, "dropbox"));
        assert_eq!(link, format!("socinusbible://sync/join?v=1&id={ID}&p=dropbox"));
        // the longest link Studio makes (same string as the app test `invite.test.ts`)
        // (86 characters without the name's text, 6 per "ż", 1 per "a")
        let edge = format!("/x/{}.sscloud", "ż".repeat(19));
        let (link, _, name) = join_link(ID, Path::new(&edge), None).unwrap();
        assert_eq!(link.len(), LINK_MAX);
        assert_eq!(link, format!("socinusbible://sync/join?v=1&id={ID}&name={}.sscloud&p=other", "%C5%BC".repeat(19)));
        assert!(name.is_some());
        let over = format!("/x/{}a.sscloud", "ż".repeat(19));
        assert_eq!(join_link(ID, Path::new(&over), None).unwrap().2, None);
        assert!(qr_modules(&join_link(ID, Path::new(&edge), None).unwrap().0).unwrap().0 <= 57, "version 10 or lower");
        let long = format!("/x/{}.sscloud", "a".repeat(NAME_MAX));
        assert_eq!(join_link(ID, Path::new(&long), None).unwrap().2, None);
    }

    #[test]
    fn an_invalid_sync_id_gives_no_link() {
        for id in ["", "0123", &ID.to_uppercase(), &format!("{ID}0"), "0123456789abcdef0123456789abcdeg"] {
            assert!(join_link(id, Path::new("/x/Socinus Sync.sscloud"), None).is_none(), "{id}");
        }
    }

    #[test]
    fn the_qr_code_is_square_and_has_the_finder_patterns() {
        let pl = phone_link(ID, Path::new("/Users/a/Library/Mobile Documents/com~apple~CloudDocs/Socinus Sync.sscloud"), None).unwrap();
        assert_eq!(pl.provider, "icloud");
        assert_eq!(pl.modules.len(), pl.width * pl.width);
        assert!(pl.width >= 21 && (pl.width - 17) % 4 == 0, "width {}", pl.width);
        let row = |y: usize| &pl.modules[y * pl.width..(y + 1) * pl.width];
        // finder pattern top left: 7 dark, then a light separator
        assert_eq!(&row(0)[..8], "11111110");
        assert_eq!(&row(1)[..8], "10000010");
        assert_eq!(&row(2)[..8], "10111010");
        // top right and bottom left
        assert_eq!(&row(0)[pl.width - 8..], "01111111");
        assert_eq!(&row(pl.width - 1)[..8], "11111110");
    }
}
