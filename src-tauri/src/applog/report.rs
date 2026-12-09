//! The diagnostics block for a GitHub issue (V031-PLAN P1/P2): app version, operating system and
//! version, architecture, UI language, install kind, editions and content build, then the newest
//! log lines in a `text` fence, at most [`MAX_REPORT_CHARS`] characters in all. Paths and the user
//! name are already redacted when an entry is stored (`super::Redactor`); the block is redacted
//! once more as a whole.

use std::path::Path;

use super::{Entry, Redactor};

/// Largest diagnostics block (characters): fits the clipboard limit of one action and a GitHub
/// issue body (65,536) with room for the user's own text.
pub const MAX_REPORT_CHARS: usize = 30_000;

/// The issue form (`.github/ISSUE_TEMPLATE/bug_report.yml`); version and OS are prefilled.
pub const ISSUE_URL: &str = "https://github.com/mapodev/socinus-studio/issues/new";

/// One log line: UTC time, level, origin, message (continuation lines indented), repeat count.
pub fn line(e: &Entry) -> String {
    let t = time::OffsetDateTime::from_unix_timestamp(e.time.div_euclid(1000)).unwrap_or(time::OffsetDateTime::UNIX_EPOCH);
    let msg = e.message.replace("\r\n", "\n").replace('\n', "\n    ");
    let repeat = if e.repeat > 1 { format!(" (×{})", e.repeat) } else { String::new() };
    format!(
        "{:04}-{:02}-{:02} {:02}:{:02}:{:02}Z {:<5} {}: {msg}{repeat}",
        t.year(),
        u8::from(t.month()),
        t.day(),
        t.hour(),
        t.minute(),
        t.second(),
        e.level.label(),
        e.target
    )
}

/// What the program knows about the computer it runs on.
#[derive(Debug, Clone)]
pub struct SystemInfo {
    pub version: String,
    /// "macOS 15.6", "Windows 11 (10.0.22631)", "Ubuntu 24.04.1 LTS" …
    pub os: String,
    pub arch: String,
    pub install: String,
}

impl SystemInfo {
    pub fn current() -> SystemInfo {
        let exe = std::env::current_exe().unwrap_or_default();
        SystemInfo {
            version: env!("CARGO_PKG_VERSION").to_string(),
            os: os_name(),
            arch: std::env::consts::ARCH.to_string(),
            install: install_kind(std::env::consts::OS, cfg!(debug_assertions), &exe, std::env::var_os("APPIMAGE").is_some()).to_string(),
        }
    }
}

/// How the program was installed, from where it runs (the path itself is never reported).
pub fn install_kind(os: &str, debug: bool, exe: &Path, appimage: bool) -> &'static str {
    let p = exe.to_string_lossy().replace('\\', "/").to_lowercase();
    match os {
        _ if debug => "development build",
        "macos" if p.contains("/apptranslocation/") => "app, not moved to Applications (translocated)",
        "macos" if p.starts_with("/applications/") => "app in /Applications",
        "macos" if p.contains("/applications/") => "app in ~/Applications",
        "macos" => "app outside Applications",
        "linux" if appimage => "AppImage",
        "linux" if p.starts_with("/usr/") => "deb/rpm package",
        "windows" if p.contains("/appdata/local/") => "installer, for this user",
        "windows" if p.contains("/program files") => "installer, for all users",
        _ => "unknown",
    }
}

/// The value of `key` in a macOS property list (`<key>K</key><string>V</string>`).
pub fn plist_string(plist: &str, key: &str) -> Option<String> {
    let rest = &plist[plist.find(&format!("<key>{key}</key>"))?..];
    let start = rest.find("<string>")? + "<string>".len();
    let end = rest[start..].find("</string>")?;
    Some(rest[start..start + end].trim().to_string())
}

/// `PRETTY_NAME` of `/etc/os-release`.
pub fn os_release_name(text: &str) -> Option<String> {
    text.lines().find_map(|l| l.strip_prefix("PRETTY_NAME=")).map(|v| v.trim().trim_matches('"').to_string()).filter(|v| !v.is_empty())
}

/// "Windows 11 (10.0.22631)" from the output of `ver` ("Microsoft Windows [Version 10.0.22631.4602]").
pub fn windows_name(ver: &str) -> Option<String> {
    let v = ver.split("Version").nth(1)?.trim().trim_end_matches(|c: char| !c.is_ascii_digit());
    let v: String = v.chars().filter(|c| c.is_ascii_digit() || *c == '.').collect();
    let parts: Vec<&str> = v.split('.').collect();
    let build: u32 = parts.get(2)?.parse().ok()?;
    let name = if parts[0] == "10" && build >= 22_000 { "Windows 11" } else if parts[0] == "10" { "Windows 10" } else { "Windows" };
    Some(format!("{name} ({})", parts[..3].join(".")))
}

fn read_small(path: &str) -> Option<String> {
    use std::io::Read;
    let mut s = String::new();
    std::fs::File::open(path).ok()?.take(64 * 1024).read_to_string(&mut s).ok()?;
    Some(s)
}

fn os_name() -> String {
    match std::env::consts::OS {
        "macos" => match read_small("/System/Library/CoreServices/SystemVersion.plist").and_then(|p| plist_string(&p, "ProductVersion")) {
            Some(v) => format!("macOS {v}"),
            None => "macOS".into(),
        },
        "linux" => read_small("/etc/os-release").and_then(|t| os_release_name(&t)).map_or_else(|| "Linux".into(), |n| format!("Linux, {n}")),
        "windows" => windows_ver().and_then(|v| windows_name(&v)).unwrap_or_else(|| "Windows".into()),
        other => other.to_string(),
    }
}

#[cfg(windows)]
fn windows_ver() -> Option<String> {
    use std::os::windows::process::CommandExt;
    // CREATE_NO_WINDOW: no console flashes up.
    let out = std::process::Command::new(windows_cmd()?).args(["/c", "ver"]).creation_flags(0x0800_0000).output().ok()?;
    Some(String::from_utf8_lossy(&out.stdout[..out.stdout.len().min(512)]).into_owned())
}

/// `cmd.exe` by its absolute path in the system folder: a bare "cmd" is looked up in the
/// current and the app folder first, where a planted `cmd.exe` would run.
#[cfg(windows)]
fn windows_cmd() -> Option<std::path::PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetSystemDirectoryW(buffer: *mut u16, size: u32) -> u32;
    }
    let mut buf = vec![0u16; 512];
    // SAFETY: `buf` has room for `buf.len()` UTF-16 units, the size passed. The result is the
    // length written (without the NUL), 0 on failure, or the size needed when it is too small.
    let n = unsafe { GetSystemDirectoryW(buf.as_mut_ptr(), buf.len() as u32) } as usize;
    (n > 0 && n < buf.len()).then(|| std::path::PathBuf::from(std::ffi::OsString::from_wide(&buf[..n])).join("cmd.exe"))
}

#[cfg(not(windows))]
fn windows_ver() -> Option<String> {
    None
}

/// What the window adds to the block (it knows the UI language and the editions it lists).
#[derive(Debug, Clone, Default)]
pub struct Context {
    pub lang: String,
    pub editions: u32,
    pub modules: u32,
    /// "build 2026-12-08…" or why the content is missing.
    pub content: String,
}

/// A UI language code as sent by the window, or "?" for anything else.
pub fn clean_lang(lang: &str) -> String {
    let ok = (2..=8).contains(&lang.len()) && lang.chars().all(|c| c.is_ascii_alphabetic() || c == '-');
    if ok { lang.to_string() } else { "?".into() }
}

/// The Markdown block and the number of log lines in it (newest kept when the size limit cuts).
pub fn markdown(info: &SystemInfo, ctx: &Context, entries: &[Entry], redactor: &Redactor) -> (String, usize) {
    let mut head = String::new();
    head.push_str("### Diagnostics\n\n");
    head.push_str(&format!("- **Version:** Socinus Studio {}\n", info.version));
    head.push_str(&format!("- **OS:** {}\n", info.os));
    head.push_str(&format!("- **Architecture:** {}\n", info.arch));
    head.push_str(&format!("- **UI language:** {}\n", clean_lang(&ctx.lang)));
    head.push_str(&format!("- **Install:** {}\n", info.install));
    head.push_str(&format!("- **Editions:** {} Bible editions, {} imported modules\n", ctx.editions, ctx.modules));
    if !ctx.content.is_empty() {
        head.push_str(&format!("- **Content:** {}\n", super::clip(&ctx.content, 200)));
    }
    let lines: Vec<String> = entries.iter().map(line).collect();
    // A fence longer than any backtick run inside, so no line can close it.
    let longest = lines.iter().map(|l| l.split(|c| c != '`').map(str::len).max().unwrap_or(0)).max().unwrap_or(0);
    let fence = "`".repeat(longest.max(2) + 1);
    let budget = MAX_REPORT_CHARS.saturating_sub(head.chars().count() + 120 + 2 * fence.len());
    let mut used = 0;
    let mut kept: Vec<&str> = Vec::new();
    for l in lines.iter().rev() {
        let n = l.chars().count() + 1;
        if used + n > budget {
            break;
        }
        used += n;
        kept.push(l);
    }
    kept.reverse();
    let mut out = head;
    if lines.is_empty() {
        out.push_str("\nThe log is empty.\n");
    } else {
        out.push_str(&format!("\nLog: the last {} of {} entries (times in UTC)\n\n{fence}text\n", kept.len(), lines.len()));
        for l in &kept {
            out.push_str(l);
            out.push('\n');
        }
        out.push_str(&fence);
        out.push('\n');
    }
    (redactor.apply(&out), kept.len())
}

/// Percent-encodes a URL query value (RFC 3986 unreserved characters stay).
fn encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// The new-issue page with the bug form, version and OS filled in; the log comes from the clipboard.
pub fn issue_url(info: &SystemInfo) -> String {
    format!("{ISSUE_URL}?template=bug_report.yml&version={}&os={}", encode(&info.version), encode(&format!("{} ({})", info.os, info.arch)))
}

#[cfg(test)]
mod tests {
    use super::super::Level;
    use super::*;

    fn entry(seq: u64, level: Level, msg: &str) -> Entry {
        Entry { seq, rev: seq, time: 1_765_288_991_000, level, target: "studio_lib::x".into(), message: msg.into(), repeat: 1 }
    }

    fn info() -> SystemInfo {
        SystemInfo { version: "0.3.1".into(), os: "macOS 15.6".into(), arch: "aarch64".into(), install: "app in /Applications".into() }
    }

    #[test]
    fn formats_lines() {
        let mut e = entry(1, Level::Warn, "first\nsecond");
        e.repeat = 3;
        assert_eq!(line(&e), "2025-12-09 14:03:11Z WARN  studio_lib::x: first\n    second (×3)");
    }

    #[test]
    fn block_has_the_facts_and_a_text_fence() {
        let ctx = Context { lang: "de".into(), editions: 27, modules: 2, content: "build abc".into() };
        let (md, n) = markdown(&info(), &ctx, &[entry(1, Level::Error, "boom"), entry(2, Level::Info, "ok")], &Redactor::default());
        assert_eq!(n, 2);
        for needle in ["Socinus Studio 0.3.1", "macOS 15.6", "aarch64", "**UI language:** de", "app in /Applications", "27 Bible editions, 2 imported modules", "build abc", "the last 2 of 2 entries", "```text\n", "ERROR studio_lib::x: boom\n"] {
            assert!(md.contains(needle), "{needle} missing in\n{md}");
        }
        assert!(md.ends_with("```\n"));
        // A forged language never reaches the block.
        let (md, _) = markdown(&info(), &Context { lang: "<img src=x>".into(), ..ctx }, &[], &Redactor::default());
        assert!(md.contains("**UI language:** ?") && md.contains("The log is empty."));
    }

    #[test]
    fn block_is_bounded_and_keeps_the_newest_lines() {
        let entries: Vec<Entry> = (0..2_000).map(|i| entry(i, Level::Info, &format!("{i:04} {}", "x".repeat(200)))).collect();
        let (md, n) = markdown(&info(), &Context::default(), &entries, &Redactor::default());
        assert!(md.chars().count() <= MAX_REPORT_CHARS, "{}", md.chars().count());
        assert!(n > 50 && n < 2_000);
        assert!(md.contains("1999 xxx") && !md.contains("0000 xxx"));
        assert!(md.contains(&format!("the last {n} of 2000 entries")));
    }

    #[test]
    fn block_is_redacted_and_fences_cannot_be_closed_from_inside() {
        let r = Redactor::new(Some(Path::new("/home/anna")), Some("anna"));
        let ctx = Context { content: "missing: /home/anna/.local/share/x".into(), ..Default::default() };
        let (md, _) = markdown(&info(), &ctx, &[entry(1, Level::Warn, "anna opened ```evil```")], &r);
        assert!(!md.contains("anna"), "{md}");
        assert!(md.contains("~/.local/share/x") && md.contains("<user> opened"));
        assert!(md.contains("````text\n") && md.ends_with("````\n"));
    }

    #[test]
    fn install_kinds() {
        let k = |os, exe: &str, appimage| install_kind(os, false, Path::new(exe), appimage);
        assert_eq!(install_kind("macos", true, Path::new("/x"), false), "development build");
        assert_eq!(k("macos", "/Applications/Socinus Studio.app/Contents/MacOS/sozzini-studio", false), "app in /Applications");
        assert_eq!(k("macos", "/Users/a/Applications/S.app/Contents/MacOS/s", false), "app in ~/Applications");
        assert_eq!(k("macos", "/private/var/folders/x/AppTranslocation/1/d/S.app/Contents/MacOS/s", false), "app, not moved to Applications (translocated)");
        assert_eq!(k("macos", "/Users/a/Downloads/S.app/Contents/MacOS/s", false), "app outside Applications");
        assert_eq!(k("linux", "/tmp/.mount_x/usr/bin/s", true), "AppImage");
        assert_eq!(k("linux", "/usr/bin/sozzini-studio", false), "deb/rpm package");
        assert_eq!(k("linux", "/opt/x/s", false), "unknown");
        assert_eq!(k("windows", r"C:\Users\a\AppData\Local\Socinus Studio\s.exe", false), "installer, for this user");
        assert_eq!(k("windows", r"C:\Program Files\Socinus Studio\s.exe", false), "installer, for all users");
    }

    #[test]
    fn os_versions() {
        let plist = "<dict>\n<key>ProductName</key>\n<string>macOS</string>\n<key>ProductVersion</key>\n<string>15.6.1</string>\n</dict>";
        assert_eq!(plist_string(plist, "ProductVersion").as_deref(), Some("15.6.1"));
        assert_eq!(plist_string(plist, "Missing"), None);
        assert_eq!(os_release_name("NAME=\"Ubuntu\"\nPRETTY_NAME=\"Ubuntu 24.04.1 LTS\"\n").as_deref(), Some("Ubuntu 24.04.1 LTS"));
        assert_eq!(os_release_name("NAME=x"), None);
        assert_eq!(windows_name("\r\nMicrosoft Windows [Version 10.0.22631.4602]\r\n").as_deref(), Some("Windows 11 (10.0.22631)"));
        assert_eq!(windows_name("Microsoft Windows [Version 10.0.19045.5247]").as_deref(), Some("Windows 10 (10.0.19045)"));
        assert_eq!(windows_name("garbage"), None);
        // The real system answers with something.
        assert!(!SystemInfo::current().os.is_empty());
    }

    #[cfg(windows)]
    #[test]
    fn windows_cmd_is_absolute_in_the_system_folder() {
        let cmd = windows_cmd().unwrap();
        assert!(cmd.is_absolute() && cmd.ends_with("cmd.exe") && cmd.exists(), "{cmd:?}");
        assert!(windows_ver().is_some_and(|v| windows_name(&v).is_some()));
    }

    #[test]
    fn issue_url_is_fixed_and_encoded() {
        let url = issue_url(&info());
        assert_eq!(url, "https://github.com/mapodev/socinus-studio/issues/new?template=bug_report.yml&version=0.3.1&os=macOS%2015.6%20%28aarch64%29");
    }
}
