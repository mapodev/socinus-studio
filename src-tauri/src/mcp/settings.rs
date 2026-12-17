//! Files the app and the MCP server share in the app data directory:
//! - `mcp.json`: the switches from Settings → AI access (all off by default): `enabled`,
//!   `userData` ([`McpSettings`]) and `allowWrite`, `allowControl` ([`McpAccess`]);
//! - `mcp-log.jsonl`: the last tool calls (local only, no returned text);
//! and the Claude Desktop entry written by "Add to Claude Desktop".

use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// Name of the server entry in MCP client configurations.
pub const SERVER_NAME: &str = "socinus-studio";
/// Entries kept in the call log.
pub const LOG_KEEP: usize = 200;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpSettings {
    /// AI clients may use the tools at all.
    #[serde(default)]
    pub enabled: bool,
    /// The tools `my_notes` and `my_highlights` may read the user's own notes and highlights.
    #[serde(default)]
    pub user_data: bool,
}

/// The two switches for acting tools, stored next to [`McpSettings`] in `mcp.json` (both off by
/// default; both need [`McpSettings::enabled`] as well).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpAccess {
    /// "Allow changes to my data": the write tools (highlights, notes, documents, lists …).
    #[serde(default, rename = "allowWrite")]
    pub write: bool,
    /// "Allow controlling the app": `open_in_app` and the exports (`export_pdf`).
    #[serde(default, rename = "allowControl")]
    pub control: bool,
}

pub fn settings_path(data_dir: &Path) -> PathBuf {
    data_dir.join("mcp.json")
}

fn read_object(data_dir: &Path) -> serde_json::Map<String, serde_json::Value> {
    std::fs::read_to_string(settings_path(data_dir)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

/// Writes `values` over the keys already in `mcp.json` (other switches stay as they are).
fn merge(data_dir: &Path, values: serde_json::Value) -> std::io::Result<()> {
    std::fs::create_dir_all(data_dir)?;
    let mut obj = read_object(data_dir);
    if let serde_json::Value::Object(m) = values {
        obj.extend(m);
    }
    let tmp = data_dir.join("mcp.json.tmp");
    std::fs::write(&tmp, serde_json::to_string_pretty(&obj).map_err(std::io::Error::other)?)?;
    std::fs::rename(tmp, settings_path(data_dir))
}

/// Reads the switches; a missing or unreadable file means "off".
pub fn load(data_dir: &Path) -> McpSettings {
    std::fs::read_to_string(settings_path(data_dir)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

pub fn save(data_dir: &Path, settings: &McpSettings) -> std::io::Result<()> {
    merge(data_dir, serde_json::to_value(settings).map_err(std::io::Error::other)?)
}

/// Reads the acting switches; a missing or unreadable file means "off".
pub fn load_access(data_dir: &Path) -> McpAccess {
    std::fs::read_to_string(settings_path(data_dir)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

pub fn save_access(data_dir: &Path, access: &McpAccess) -> std::io::Result<()> {
    merge(data_dir, serde_json::to_value(access).map_err(std::io::Error::other)?)
}

/// The app data directory as Tauri computes it (`<data dir>/<identifier>`, debug builds with
/// [`crate::run_identifier`]), for the headless server.
pub fn app_data_dir() -> Option<PathBuf> {
    if let Ok(dir) = std::env::var("SOZZINI_DATA_DIR") {
        return Some(PathBuf::from(dir));
    }
    let conf: serde_json::Value = serde_json::from_str(include_str!("../../tauri.conf.json")).ok()?;
    let identifier = conf.get("identifier")?.as_str()?;
    Some(dirs::data_dir()?.join(crate::run_identifier(identifier, cfg!(debug_assertions))))
}

// ---------------------------------------------------------------------------------------------
// Call log

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogEntry {
    /// Unix milliseconds.
    pub ts: i64,
    pub tool: String,
    /// Arguments as JSON, shortened.
    pub args: String,
    pub ok: bool,
    /// Characters returned to the client.
    pub chars: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// Client name from `initialize` ("claude-ai", "cursor" …).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client: Option<String>,
}

pub fn log_path(data_dir: &Path) -> PathBuf {
    data_dir.join("mcp-log.jsonl")
}

/// Appends one entry; trims the file to the last [`LOG_KEEP`] entries when it grows past twice that.
pub fn append_log(data_dir: &Path, entry: &LogEntry) {
    let path = log_path(data_dir);
    let Ok(line) = serde_json::to_string(entry) else { return };
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
        let _ = writeln!(f, "{line}");
    }
    if let Ok(text) = std::fs::read_to_string(&path) {
        let lines: Vec<&str> = text.lines().collect();
        if lines.len() > LOG_KEEP * 2 {
            let kept = lines[lines.len() - LOG_KEEP..].join("\n") + "\n";
            let _ = std::fs::write(&path, kept);
        }
    }
}

/// The last `limit` entries, newest first.
pub fn read_log(data_dir: &Path, limit: usize) -> Vec<LogEntry> {
    let Ok(text) = std::fs::read_to_string(log_path(data_dir)) else { return Vec::new() };
    text.lines().rev().filter_map(|l| serde_json::from_str(l).ok()).take(limit).collect()
}

pub fn clear_log(data_dir: &Path) -> std::io::Result<()> {
    match std::fs::remove_file(log_path(data_dir)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

// ---------------------------------------------------------------------------------------------
// Claude Desktop

/// `claude_desktop_config.json` of the current user (macOS, Windows, Linux).
pub fn claude_desktop_config_path() -> Option<PathBuf> {
    Some(dirs::config_dir()?.join("Claude").join("claude_desktop_config.json"))
}

/// The server entry for an MCP client configuration.
pub fn server_entry(binary: &Path) -> serde_json::Value {
    serde_json::json!({ "command": binary.to_string_lossy(), "args": ["--mcp"] })
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallResult {
    pub path: String,
    /// Copy of the previous file, if there was one.
    pub backup: Option<String>,
    /// An entry named `socinus-studio` existed and was replaced.
    pub replaced: bool,
}

/// Whether the configuration at `path` already starts this binary as `socinus-studio`.
pub fn claude_desktop_has(path: &Path, binary: &Path) -> bool {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
        .and_then(|v| v.get("mcpServers")?.get(SERVER_NAME).cloned())
        .is_some_and(|e| e == server_entry(binary))
}

/// Adds or replaces the `socinus-studio` entry under `mcpServers`, keeping everything else. An
/// existing file is copied to `<name>.bak-<unix seconds>` first; a file that is not valid JSON is
/// left untouched (error).
pub fn install_claude_desktop(path: &Path, binary: &Path) -> Result<InstallResult, String> {
    let mut backup = None;
    let mut config = serde_json::json!({});
    if path.exists() {
        let text = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
        if !text.trim().is_empty() {
            config = serde_json::from_str(&text).map_err(|e| format!("{} is not valid JSON ({e}); not changed", path.display()))?;
        }
        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        let file_name = path.file_name().and_then(|n| n.to_str()).unwrap_or("claude_desktop_config.json");
        let copy = path.with_file_name(format!("{file_name}.bak-{stamp}"));
        std::fs::copy(path, &copy).map_err(|e| e.to_string())?;
        backup = Some(copy.to_string_lossy().into_owned());
    }
    let root = config.as_object_mut().ok_or_else(|| format!("{} does not hold a JSON object; not changed", path.display()))?;
    let servers = root.entry("mcpServers").or_insert_with(|| serde_json::json!({}));
    let servers = servers.as_object_mut().ok_or_else(|| "\"mcpServers\" is not an object; not changed".to_string())?;
    let replaced = servers.insert(SERVER_NAME.to_string(), server_entry(binary)).is_some();
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string_pretty(&config).map_err(|e| e.to_string())?;
    std::fs::write(path, text + "\n").map_err(|e| e.to_string())?;
    Ok(InstallResult { path: path.to_string_lossy().into_owned(), backup, replaced })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmpdir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("sozzini-mcp-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn settings_default_off_and_round_trip() {
        let dir = tmpdir("settings");
        assert_eq!(load(&dir), McpSettings { enabled: false, user_data: false });
        save(&dir, &McpSettings { enabled: true, user_data: false }).unwrap();
        assert!(load(&dir).enabled);
        std::fs::write(settings_path(&dir), "garbage").unwrap();
        assert!(!load(&dir).enabled, "unreadable file means off");
    }

    #[test]
    fn access_switches_are_off_by_default_and_survive_the_other_switches() {
        let dir = tmpdir("access");
        assert_eq!(load_access(&dir), McpAccess::default());
        save_access(&dir, &McpAccess { write: true, control: false }).unwrap();
        // Saving the first two switches (Settings, undo) keeps the acting ones and vice versa.
        save(&dir, &McpSettings { enabled: true, user_data: true }).unwrap();
        assert_eq!(load_access(&dir), McpAccess { write: true, control: false });
        save_access(&dir, &McpAccess { write: false, control: true }).unwrap();
        assert_eq!(load(&dir), McpSettings { enabled: true, user_data: true });
        let raw = std::fs::read_to_string(settings_path(&dir)).unwrap();
        assert!(raw.contains("\"allowControl\": true") && raw.contains("\"allowWrite\": false"), "{raw}");
    }

    #[test]
    fn log_keeps_newest_entries() {
        let dir = tmpdir("log");
        for i in 0..(LOG_KEEP * 2 + 5) {
            append_log(&dir, &LogEntry { ts: i as i64, tool: "t".into(), args: "{}".into(), ok: true, chars: 1, error: None, client: None });
        }
        let all = read_log(&dir, 10_000);
        assert!(all.len() <= LOG_KEEP * 2 && all.len() >= LOG_KEEP);
        assert_eq!(all[0].ts, (LOG_KEEP * 2 + 4) as i64, "newest first");
        clear_log(&dir).unwrap();
        assert!(read_log(&dir, 10).is_empty());
    }

    #[test]
    fn claude_desktop_entry_is_merged_with_backup() {
        let dir = tmpdir("claude");
        let path = dir.join("claude_desktop_config.json");
        let bin = Path::new("/Applications/Socinus Studio.app/Contents/MacOS/sozzini-studio");
        // New file.
        let r = install_claude_desktop(&path, bin).unwrap();
        assert!(r.backup.is_none() && !r.replaced);
        assert!(claude_desktop_has(&path, bin));
        // Existing file with other servers and settings.
        std::fs::write(&path, r#"{"mcpServers":{"other":{"command":"x"}},"theme":"dark"}"#).unwrap();
        let r = install_claude_desktop(&path, bin).unwrap();
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(v["theme"], "dark");
        assert_eq!(v["mcpServers"]["other"]["command"], "x");
        assert_eq!(v["mcpServers"][SERVER_NAME]["args"][0], "--mcp");
        let backup = r.backup.unwrap();
        assert!(std::fs::read_to_string(&backup).unwrap().contains("\"other\""));
        // Second install replaces the entry.
        assert!(install_claude_desktop(&path, bin).unwrap().replaced);
        // Broken JSON is not touched.
        std::fs::write(&path, "{ broken").unwrap();
        assert!(install_claude_desktop(&path, bin).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{ broken");
    }
}
