//! Recording commands of the Live Studio (1.0.0 package K, `docs/livestream/RECORDING.md`). Only
//! the Live Studio window may call them (`require_live` and `commands::WINDOW_COMMANDS`).
//!
//! Paths stay in Rust: the folder is the default (`<videos>/Socinus Studio`) or one the user chose
//! in the system dialog; files are named from the date and the sanitised show name. The window
//! gets the folder as a label and finished files as ids (for "Show in Finder").

use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State, Webview};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use crate::commands::live::{check_outputs, OutputRequest, EV_KEYFRAME};
use crate::content::{ContentError, Result};
use crate::live::record::{self, AudioSpec, FileSpec, RecordSpec, RecordStatus, RecordedFile, Recording};
use crate::live::session::{Hooks, OutputFormat, Session};
use crate::live::{LiveState, WINDOW_LABEL};

fn other(msg: impl Into<String>) -> ContentError {
    ContentError::Other(msg.into())
}

fn require_live(webview: &Webview) -> Result<()> {
    if webview.label() == WINDOW_LABEL {
        Ok(())
    } else {
        Err(other("[live] command only in the Live Studio window"))
    }
}

fn data_dir(app: &AppHandle) -> Result<PathBuf> {
    app.path().app_data_dir().map_err(|e| other(e.to_string()))
}

/// `<videos>/Socinus Studio` (`~/Movies/Socinus Studio` on macOS).
fn default_folder(app: &AppHandle) -> Result<PathBuf> {
    let videos = app.path().video_dir().ok().or_else(|| dirs::home_dir().map(|h| h.join(if cfg!(target_os = "macos") { "Movies" } else { "Videos" })));
    videos.map(|v| v.join(record::DEFAULT_FOLDER_NAME)).ok_or_else(|| other("[live] record: no video folder"))
}

/// Where recordings go and how much room is there.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordInfo {
    /// The folder as a label (`~/Movies/Socinus Studio`).
    pub folder: String,
    pub folder_is_default: bool,
    pub free_bytes: Option<u64>,
    /// Below this a recording does not start.
    pub start_min_bytes: u64,
    /// Below this the free space is reported as low.
    pub low_bytes: u64,
    /// Below this a recording stops.
    pub stop_bytes: u64,
    /// Files recorded in this run (ids for `live_record_reveal`).
    pub recent: Vec<RecordedFile>,
}

fn info(app: &AppHandle) -> Result<RecordInfo> {
    let (folder, is_default) = record::target_folder(&data_dir(app)?, &default_folder(app)?);
    // The default folder may not exist yet: its volume is the parent's.
    let free = record::free_space(&folder).or_else(|| folder.parent().and_then(record::free_space));
    Ok(RecordInfo {
        folder: record::folder_label(&folder),
        folder_is_default: is_default,
        free_bytes: free,
        start_min_bytes: record::START_MIN_FREE,
        low_bytes: record::LOW_FREE,
        stop_bytes: record::STOP_FREE,
        recent: record::recent(),
    })
}

#[tauri::command]
pub async fn live_record_info(app: AppHandle, webview: Webview) -> Result<RecordInfo> {
    require_live(&webview)?;
    crate::commands::blocking(move || info(&app)).await
}

/// Chooses the folder in the system dialog; `None` when cancelled. In debug builds with the QA
/// hook, `live-record-folder.txt` in `SOZZINI_QA_DIR` names the folder instead (no dialog).
#[tauri::command]
pub async fn live_record_folder_pick(app: AppHandle, webview: Webview) -> Result<Option<RecordInfo>> {
    require_live(&webview)?;
    let window = webview.window();
    crate::commands::blocking(move || {
        #[cfg(debug_assertions)]
        let picked = record::qa_folder_override();
        #[cfg(not(debug_assertions))]
        let picked: Option<PathBuf> = None;
        let picked = match picked {
            Some(p) => Some(p),
            None => {
                let (current, _) = record::target_folder(&data_dir(&app)?, &default_folder(&app)?);
                let mut dialog = app.dialog().file().set_parent(&window);
                if current.is_dir() {
                    dialog = dialog.set_directory(&current);
                }
                dialog.blocking_pick_folder().and_then(|p| p.into_path().ok())
            }
        };
        let Some(folder) = picked else { return Ok(None) };
        let data = data_dir(&app)?;
        record::set_folder(&data, Some(&folder))?;
        // App Sandbox: the folder stays reachable after a restart.
        crate::sandbox::remember(&data, crate::sandbox::RECORDINGS, &folder, false);
        Ok(Some(info(&app)?))
    })
    .await
}

/// Back to the default folder.
#[tauri::command]
pub async fn live_record_folder_reset(app: AppHandle, webview: Webview) -> Result<RecordInfo> {
    require_live(&webview)?;
    crate::commands::blocking(move || {
        let data = data_dir(&app)?;
        record::set_folder(&data, None)?;
        crate::sandbox::forget(&data, crate::sandbox::RECORDINGS);
        info(&app)
    })
    .await
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordStartRequest {
    /// The encoded outputs (the active canvas formats), as for `live_start`.
    pub outputs: Vec<OutputRequest>,
    pub audio_kbps: u32,
    pub sample_rate: u32,
    pub channels: u32,
    /// The outputs to record, one file each (one or two).
    pub formats: Vec<OutputFormat>,
    /// Name of the show for the file name (sanitised here; never a path).
    pub show_name: String,
    /// Minutes east of UTC of the window's clock (only for the date in the file name).
    pub utc_offset_min: i32,
}

/// The files of the recording, one per format, checked against the outputs.
fn file_specs(request: &RecordStartRequest) -> Result<Vec<FileSpec>> {
    if request.formats.is_empty() || request.formats.len() > record::MAX_FILES {
        return Err(other("[live] record: one or two formats"));
    }
    let mut files: Vec<FileSpec> = Vec::new();
    for format in &request.formats {
        let o = request.outputs.iter().find(|o| o.format == *format).ok_or_else(|| other(format!("[live] record: {} is not encoded", format.as_str())))?;
        if files.iter().any(|f| f.format == *format) {
            return Err(other("[live] record: a format twice"));
        }
        files.push(FileSpec { format: format.clone(), track: o.track, width: o.width, height: o.height, fps: o.fps, video_kbps: o.video_kbps });
    }
    Ok(files)
}

/// Starts recording. Live: the recording joins the running session. Off air: a session starts
/// without destinations (record-only); the window then starts its encoders.
#[tauri::command]
pub async fn live_record_start(app: AppHandle, webview: Webview, request: RecordStartRequest) -> Result<RecordStatus> {
    require_live(&webview)?;
    let outputs = check_outputs(&request.outputs, request.audio_kbps, request.sample_rate, request.channels)?;
    let files = file_specs(&request)?;
    crate::commands::blocking(move || {
        let (folder, _) = record::target_folder(&data_dir(&app)?, &default_folder(&app)?);
        std::fs::create_dir_all(&folder).map_err(|e| other(format!("[live] record: folder: {e}")))?;
        if let Some(free) = record::free_space(&folder).filter(|f| *f < record::START_MIN_FREE) {
            return Err(other(format!("[live] record: low disk space: {free}")));
        }
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs() as i64);
        let stem = format!("{} {}", record::date_label(now, request.utc_offset_min), record::sanitize_name(&request.show_name));
        let audio = AudioSpec { sample_rate: request.sample_rate, channels: request.channels as u16, kbps: request.audio_kbps };
        let recording = Recording::new(RecordSpec { files, audio, folder, stem })?;
        let state = app.state::<LiveState>();
        let mut pending = Some(recording);
        match state.with_session(|s| s.attach_recording(pending.take().expect("recording"))) {
            Some(attached) => attached?,
            None => {
                let start = state.begin_start()?;
                let emitter = app.clone();
                let hooks = Hooks::network(Box::new(move || {
                    let _ = emitter.emit_to(WINDOW_LABEL, EV_KEYFRAME, ());
                }));
                let mut session = Session::start_encoding(&outputs, hooks)?;
                session.attach_recording(pending.take().expect("recording"))?;
                start.finish(session)?;
            }
        }
        state.with_session(|s| s.recording_status()).flatten().ok_or_else(|| other("[live] record: stopped"))
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordResult {
    pub files: Vec<RecordedFile>,
    /// The session ended with the recording (it was not on air).
    pub session_ended: bool,
}

/// Stops recording: the files are closed (duration and index written). A session that is not on
/// air ends with it; a live one goes on.
#[tauri::command]
pub async fn live_record_stop(webview: Webview, state: State<'_, LiveState>) -> Result<RecordResult> {
    require_live(&webview)?;
    let recording = state.with_session(|s| s.take_recording()).flatten();
    let session = if recording.is_some() { state.take_if(|s| !s.streaming() && !s.recording()) } else { None };
    crate::commands::blocking(move || {
        let files = recording.map(Recording::finish).unwrap_or_default();
        let session_ended = session.is_some();
        if let Some(s) = session {
            s.stop();
        }
        Ok(RecordResult { files, session_ended })
    })
    .await
}

/// Pauses or resumes; resuming continues the files at the next key frame without a gap.
/// Like every recording command it is `async`, so it never runs on the main thread: the window's
/// frame clock and the IPC of `live_push` must not wait for a slow volume.
#[tauri::command]
pub async fn live_record_pause(webview: Webview, state: State<'_, LiveState>, paused: bool) -> Result<()> {
    require_live(&webview)?;
    match state.with_session(|s| s.pause_recording(paused)) {
        Some(true) => Ok(()),
        _ => Err(other("[live] record: not recording")),
    }
}

/// The running recording (`None` without one). Asks the volume for its free space, hence `async`.
#[tauri::command]
pub async fn live_record_status(webview: Webview, state: State<'_, LiveState>) -> Result<Option<RecordStatus>> {
    require_live(&webview)?;
    Ok(state.with_session(|s| s.recording_status()).flatten())
}

/// Shows a finished file in Finder / Explorer (by its id; only files of this run).
#[tauri::command]
pub async fn live_record_reveal(app: AppHandle, webview: Webview, id: String) -> Result<()> {
    require_live(&webview)?;
    let path = record::reveal_path(&id).ok_or_else(|| other("[live] record: file not found"))?;
    app.opener().reveal_item_in_dir(path).map_err(|e| other(format!("[live] record: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn output(format: &str, track: u8) -> OutputRequest {
        OutputRequest { format: OutputFormat::new(format).unwrap(), track, width: 1920, height: 1080, fps: 30.0, video_kbps: 8000 }
    }

    fn request(formats: &[&str]) -> RecordStartRequest {
        RecordStartRequest {
            outputs: vec![output("landscape", 0), output("portrait", 2)],
            audio_kbps: 160,
            sample_rate: 48_000,
            channels: 2,
            formats: formats.iter().map(|f| OutputFormat::new(f).unwrap()).collect(),
            show_name: "Show".into(),
            utc_offset_min: 60,
        }
    }

    #[test]
    fn recorded_formats_must_be_encoded_once_each() {
        let files = file_specs(&request(&["portrait"])).unwrap();
        assert_eq!((files[0].format.as_str(), files[0].track), ("portrait", 2));
        assert_eq!(file_specs(&request(&["landscape", "portrait"])).unwrap().len(), 2);
        assert!(file_specs(&request(&[])).is_err());
        assert!(file_specs(&request(&["square"])).is_err(), "not an output");
        assert!(file_specs(&request(&["landscape", "landscape"])).is_err());
        assert!(file_specs(&request(&["landscape", "portrait", "square"])).is_err());
    }
}
