//! Settings → AI access (MCP): the two switches, the local call log and "Add to Claude Desktop".
//! The server itself runs in a separate process (`sozzini-studio --mcp`, `crate::mcp`).

use std::path::PathBuf;

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::content::{ContentError, Result};
use crate::mcp::settings::{self, InstallResult, LogEntry, McpSettings};

fn data_dir(app: &AppHandle) -> Result<PathBuf> {
    app.path().app_data_dir().map_err(|e| ContentError::Other(e.to_string()))
}

fn binary() -> Result<PathBuf> {
    // Screenshot mode shows where the installed app lives, not the build folder (`crate::shots`).
    if crate::shots::enabled() {
        return Ok(PathBuf::from(crate::shots::SHOWN_BINARY));
    }
    if crate::sandbox::in_snap() {
        return Ok(PathBuf::from(crate::sandbox::SNAP_COMMAND));
    }
    std::env::current_exe().map_err(|e| ContentError::Other(e.to_string()))
}

/// Whether Claude Desktop's configuration is out of reach: in the App Sandbox it is outside the
/// container, and a snap may not open hidden folders of the home directory.
fn config_out_of_reach() -> bool {
    crate::sandbox::active() || crate::sandbox::in_snap()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpStatus {
    pub enabled: bool,
    pub user_data: bool,
    /// Absolute path of this program; clients start it with `--mcp`.
    pub binary: String,
    pub server_name: &'static str,
    /// `claude_desktop_config.json` of this user (whether or not it exists yet).
    pub claude_desktop_config: Option<String>,
    /// That file already starts this program as `socinus-studio`.
    pub claude_desktop_installed: bool,
    /// App Sandbox (Mac App Store edition) or snap: Claude Desktop's configuration is outside the
    /// app's reach, so the UI shows the entry to paste instead of writing it.
    pub sandboxed: bool,
}

fn status(app: &AppHandle) -> Result<McpStatus> {
    let s = settings::load(&data_dir(app)?);
    let bin = binary()?;
    // In the sandbox the configuration folder is the container's, which Claude Desktop never reads.
    let sandboxed = config_out_of_reach();
    let config = if sandboxed { None } else { settings::claude_desktop_config_path() };
    Ok(McpStatus {
        enabled: s.enabled,
        user_data: s.user_data,
        binary: bin.to_string_lossy().into_owned(),
        server_name: settings::SERVER_NAME,
        claude_desktop_installed: config.as_deref().is_some_and(|p| settings::claude_desktop_has(p, &bin)),
        claude_desktop_config: config.map(|p| p.to_string_lossy().into_owned()),
        sandboxed,
    })
}

#[tauri::command]
pub fn mcp_status(app: AppHandle) -> Result<McpStatus> {
    status(&app)
}

#[tauri::command]
pub fn mcp_set(app: AppHandle, enabled: bool, user_data: bool) -> Result<McpStatus> {
    settings::save(&data_dir(&app)?, &McpSettings { enabled, user_data }).map_err(|e| ContentError::Other(e.to_string()))?;
    status(&app)
}

#[tauri::command]
pub fn mcp_log(app: AppHandle, limit: Option<u32>) -> Result<Vec<LogEntry>> {
    Ok(settings::read_log(&data_dir(&app)?, limit.unwrap_or(30).min(settings::LOG_KEEP as u32) as usize))
}

#[tauri::command]
pub fn mcp_clear_log(app: AppHandle) -> Result<()> {
    settings::clear_log(&data_dir(&app)?).map_err(|e| ContentError::Other(e.to_string()))
}

/// Writes the `socinus-studio` entry into Claude Desktop's configuration (the UI asks first).
#[tauri::command]
pub fn mcp_install_claude_desktop() -> Result<InstallResult> {
    if config_out_of_reach() {
        return Err(ContentError::Other("this Store edition cannot change Claude Desktop's configuration (its sandbox keeps it out of reach)".into()));
    }
    let path = settings::claude_desktop_config_path().ok_or_else(|| ContentError::Other("no configuration directory".into()))?;
    settings::install_claude_desktop(&path, &binary()?).map_err(ContentError::Other)
}
