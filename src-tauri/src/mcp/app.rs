//! Commands of Settings → AI access for the acting switches ("Allow changes to my data", "Allow
//! controlling the app"); the first two switches keep their commands in `commands::mcp`.
//! Registered in `commands::handler()` as `mcp_access` and `mcp_set_access`.

use tauri::{AppHandle, Manager};

use crate::content::{ContentError, Result};
use crate::mcp::settings::{self, McpAccess};

fn data_dir(app: &AppHandle) -> Result<std::path::PathBuf> {
    app.path().app_data_dir().map_err(|e| ContentError::Other(e.to_string()))
}

#[tauri::command]
pub fn mcp_access(app: AppHandle) -> Result<McpAccess> {
    Ok(settings::load_access(&data_dir(&app)?))
}

#[tauri::command]
pub fn mcp_set_access(app: AppHandle, write: bool, control: bool) -> Result<McpAccess> {
    let dir = data_dir(&app)?;
    settings::save_access(&dir, &McpAccess { write, control }).map_err(|e| ContentError::Other(e.to_string()))?;
    Ok(settings::load_access(&dir))
}
