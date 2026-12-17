//! Local generations of the sync file (`sync::history`): the versions this device kept, and the
//! restore of one (records live there but deleted or changed now come back as local changes).
//! Both wait for a running cycle, so they run on the blocking pool.

use std::collections::HashMap;

use serde::Serialize;
use serde_json::json;
use tauri::{AppHandle, Emitter, Manager};

use crate::sync::anchor::{Content, NoContent, StoreContent};
use crate::sync::history::{self, Version};
use crate::sync::runtime::SyncState;
use crate::user::{now_ms, Result, UserError, UserStore};

fn invalid(msg: &str) -> UserError {
    UserError::Invalid(msg.into())
}

/// One kept version with the name of the device that wrote it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VersionView {
    #[serde(flatten)]
    pub version: Version,
    pub device_name: Option<String>,
}

#[tauri::command]
pub async fn sync_history_list(app: AppHandle) -> Result<Vec<VersionView>> {
    crate::commands::user::blocking(move || {
        let st = app.state::<SyncState>();
        let dir = st.history_dir().ok_or_else(|| invalid("sync.err.notLinked"))?;
        let names: HashMap<String, String> = st
            .with_engine(|e| {
                e.mirror
                    .get("device")
                    .into_iter()
                    .flat_map(|m| m.values())
                    .filter_map(|r| Some((r.id.trim_start_matches("device:").to_string(), r.f.get("name")?.v.as_str()?.to_string())))
                    .collect()
            })
            .unwrap_or_default();
        Ok(history::list(&dir)
            .into_iter()
            .map(|v| VersionView { device_name: v.written_by.as_ref().and_then(|id| names.get(id).cloned()), version: v })
            .collect())
    })
    .await
}

/// Restores a kept version by its listed name; returns the number of restored entries.
#[tauri::command]
pub async fn sync_history_restore(app: AppHandle, name: String) -> Result<usize> {
    crate::commands::user::blocking(move || {
        if name.len() > 64 {
            return Err(invalid("sync.err.tooLong"));
        }
        let st = app.state::<SyncState>();
        let dir = st.history_dir().ok_or_else(|| invalid("sync.err.notLinked"))?;
        let bytes = history::read(&dir, &name).map_err(|_| invalid("sync.err.version"))?;
        let user = app.state::<UserStore>();
        let store = app.try_state::<crate::AppState>().and_then(|s| s.store().ok());
        let content: Box<dyn Content + '_> = match &store {
            Some(s) => Box::new(StoreContent::new(s)),
            None => Box::new(NoContent),
        };
        let n = st.with_engine(|e| history::restore_in(&*user, e, &*content, &bytes, now_ms())).ok_or_else(|| invalid("sync.err.notLinked"))??;
        log::info!(target: "sync", "restored {n} entries from a kept version");
        st.sync_now();
        let _ = app.emit(crate::commands::user::CHANGED_EVENT, json!({"area": "all"}));
        Ok(n)
    })
    .await
}
