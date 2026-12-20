//! Screenshot mode for the README and the docs (`npm run shots`, `docs/screenshots/README.md`).
//!
//! Debug builds only: `SOZZINI_SHOTS=<script.json>` makes the main window run the script with
//! `src/app/shots/` (layout, theme, language, passage … per shot) and ask [`shots_capture`] to
//! snapshot a window into `SOZZINI_SHOTS_OUT`. The snapshot is taken in-process from the web view
//! (`WKWebView takeSnapshot`), so it needs no screen-recording permission and no window in front.
//!
//! The desktop is shared with a person at work: in this mode the windows are never shown as normal
//! windows. They stay fully transparent behind all others, let the mouse through, never take the
//! focus, and the app has no Dock icon and no global hotkey or menu-bar item.
//!
//! Release builds: [`enabled`] is always false and every command refuses.

use std::path::PathBuf;
use std::sync::mpsc::{channel, Sender};
use std::sync::OnceLock;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager, Runtime, WebviewWindow};

/// Window size of every shot in logical points (the snapshot comes out at the screen's scale).
pub const WIDTH: f64 = 1440.0;
pub const HEIGHT: f64 = 900.0;

/// The window size: `SOZZINI_SHOTS_SIZE=<w>x<h>` (set by `scripts/shots.mjs` from the script's
/// `window`, e.g. 1440x810 for 16:9 store images), else [`WIDTH`] × [`HEIGHT`].
fn size() -> (f64, f64) {
    parse_size(&std::env::var("SOZZINI_SHOTS_SIZE").unwrap_or_default()).unwrap_or((WIDTH, HEIGHT))
}

fn parse_size(v: &str) -> Option<(f64, f64)> {
    let (w, h) = v.trim().split_once('x')?;
    let (w, h) = (w.parse::<f64>().ok()?, h.parse::<f64>().ok()?);
    ((640.0..=4096.0).contains(&w) && (480.0..=4096.0).contains(&h)).then_some((w, h))
}

/// The program path the AI-access settings show in screenshots (the installed app, `docs/MCP.md`).
pub const SHOWN_BINARY: &str = "/Applications/Socinus Studio.app/Contents/MacOS/sozzini-studio";

/// Largest script accepted (it is a small JSON list of states).
const MAX_SCRIPT: u64 = 1 << 20;

/// Whether the app runs in screenshot mode (never in release builds).
pub fn enabled() -> bool {
    static ON: OnceLock<bool> = OnceLock::new();
    *ON.get_or_init(|| cfg!(debug_assertions) && std::env::var_os("SOZZINI_SHOTS").is_some_and(|v| !v.is_empty()))
}

fn out_dir() -> PathBuf {
    std::env::var_os("SOZZINI_SHOTS_OUT").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("shots-out"))
}

fn refuse() -> Result<(), String> {
    if enabled() {
        Ok(())
    } else {
        Err("screenshot mode is off".into())
    }
}

/// Before the event loop starts: no Dock icon, no menu bar, no activation on launch.
pub fn prepare<R: Runtime>(app: &mut tauri::App<R>) {
    #[cfg(target_os = "macos")]
    if enabled() {
        app.set_activation_policy(tauri::ActivationPolicy::Accessory);
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

/// Puts a window of this mode on screen without disturbing the desktop: fixed size, fully
/// transparent, behind every other window, mouse passes through, never focused. WebKit is told
/// to ignore that the window is covered, so the page keeps rendering as if it were in front.
pub fn present<R: Runtime>(window: &WebviewWindow<R>) {
    println!("[shots] window {} ready", window.label());
    if window.label() != crate::quick::POPUP_LABEL {
        let (w, h) = size();
        let _ = window.set_size(tauri::LogicalSize::new(w, h));
    }
    place_on_sharpest_monitor(window);
    #[cfg(target_os = "macos")]
    {
        let _ = window.with_webview(|pv| unsafe {
            use objc2::runtime::AnyObject;
            use objc2::{msg_send, sel};
            let view = &*(pv.inner() as *const AnyObject);
            let responds: bool = msg_send![view, respondsToSelector: sel!(_setWindowOcclusionDetectionEnabled:)];
            if responds {
                let _: () = msg_send![view, _setWindowOcclusionDetectionEnabled: false];
            }
            let win = &*(pv.ns_window() as *const AnyObject);
            let _: () = msg_send![win, setAlphaValue: 0.0f64];
            let _: () = msg_send![win, setIgnoresMouseEvents: true];
            let _: () = msg_send![win, orderBack: std::ptr::null::<AnyObject>()];
        });
    }
    #[cfg(not(target_os = "macos"))]
    let _ = window.show();
}

/// Snapshots come out at the window's backing scale: keep the window on a Retina screen if any.
fn place_on_sharpest_monitor<R: Runtime>(window: &WebviewWindow<R>) {
    let Ok(monitors) = window.available_monitors() else { return };
    let best = monitors.into_iter().max_by(|a, b| a.scale_factor().total_cmp(&b.scale_factor()));
    if let Some(m) = best {
        let p = m.position();
        let s = m.scale_factor();
        let _ = window.set_position(tauri::PhysicalPosition::new(p.x + (40.0 * s) as i32, p.y + (60.0 * s) as i32));
    }
}

/// The script named by `SOZZINI_SHOTS` (JSON); None outside screenshot mode.
#[tauri::command]
pub fn shots_script() -> Result<Option<Value>, String> {
    if !enabled() {
        return Ok(None);
    }
    let path = PathBuf::from(std::env::var_os("SOZZINI_SHOTS").unwrap_or_default());
    let len = std::fs::metadata(&path).map_err(|e| format!("{}: {e}", path.display()))?.len();
    if len > MAX_SCRIPT {
        return Err("script too large".into());
    }
    let text = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    println!("[shots] script {} handed to the page", path.display());
    let mut script: Value = serde_json::from_str(&text).map_err(|e| format!("{}: {e}", path.display()))?;
    // `SOZZINI_SHOTS_ONLY=a,b`: run only these shots (names without `.png`).
    if let (Some(obj), Ok(only)) = (script.as_object_mut(), std::env::var("SOZZINI_SHOTS_ONLY")) {
        obj.insert("only".into(), Value::String(only));
    }
    Ok(Some(script))
}

/// Progress line on the terminal that runs `npm run shots`.
#[tauri::command]
pub fn shots_log(message: String) -> Result<(), String> {
    refuse()?;
    println!("[shots] {message}");
    Ok(())
}

/// Ends the run.
#[tauri::command]
pub fn shots_quit(app: AppHandle, code: i32) -> Result<(), String> {
    refuse()?;
    app.exit(code);
    Ok(())
}

/// Brings a window of this mode on screen the quiet way (e.g. the quick-lookup popup).
#[tauri::command]
pub fn shots_present(app: AppHandle, label: String) -> Result<(), String> {
    refuse()?;
    let window = app.get_webview_window(&label).ok_or("window not found")?;
    present(&window);
    Ok(())
}

/// Shows the quick-lookup popup with a query, presented the quiet way.
#[tauri::command]
pub async fn shots_quick(app: AppHandle, query: String) -> Result<(), String> {
    refuse()?;
    let handle = app.clone();
    app.run_on_main_thread(move || crate::quick::show_popup_with(&handle, Some(query))).map_err(|e| e.to_string())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capture {
    pub path: String,
    pub width: usize,
    pub height: usize,
    /// Standard deviation of the luminance (0–255) over a pixel sample: near 0 means blank.
    pub spread: f64,
}

struct Shot {
    png: Vec<u8>,
    width: usize,
    height: usize,
    spread: f64,
}

/// Snapshots the web content of window `label` into `<SOZZINI_SHOTS_OUT>/<name>` (PNG).
#[tauri::command]
pub async fn shots_capture(app: AppHandle, label: String, name: String, crop: Option<[f64; 4]>, view_width: Option<f64>) -> Result<Capture, String> {
    refuse()?;
    if !valid_name(&name) {
        return Err(format!("invalid file name {name}"));
    }
    let window = app.get_webview_window(&label).ok_or("window not found")?;
    let (tx, rx) = channel();
    snapshot(&window, tx)?;
    let shot = tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(Duration::from_secs(30)))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|_| "snapshot timed out".to_string())??;
    let dir = out_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(&name);
    std::fs::write(&path, &shot.png).map_err(|e| e.to_string())?;
    // Cut-outs are done by `scripts/shots.mjs` (ImageMagick geometry in image pixels).
    let crop_file = dir.join(format!("{name}.crop"));
    let _ = std::fs::remove_file(&crop_file);
    if let (Some([x, y, w, h]), Some(vw)) = (crop, view_width.filter(|v| *v > 0.0)) {
        let s = shot.width as f64 / vw;
        let geometry = format!("{}x{}+{}+{}", (w * s).round(), (h * s).round(), (x * s).round(), (y * s).round());
        std::fs::write(&crop_file, geometry).map_err(|e| e.to_string())?;
    }
    Ok(Capture { path: path.display().to_string(), width: shot.width, height: shot.height, spread: shot.spread })
}

fn valid_name(name: &str) -> bool {
    name.ends_with(".png") && !name.starts_with('.') && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

/// Luminance spread of a sample of 8-bit RGB(A) pixels.
fn spread(pixels: &[u8], width: usize, height: usize, row_bytes: usize, channels: usize) -> f64 {
    let (mut n, mut sum, mut sq) = (0f64, 0f64, 0f64);
    for y in (0..height).step_by(3) {
        for x in (0..width).step_by(3) {
            let i = y * row_bytes + x * channels;
            if i + 2 >= pixels.len() {
                continue;
            }
            let l = 0.299 * pixels[i] as f64 + 0.587 * pixels[i + 1] as f64 + 0.114 * pixels[i + 2] as f64;
            n += 1.0;
            sum += l;
            sq += l * l;
        }
    }
    if n == 0.0 {
        return 0.0;
    }
    let mean = sum / n;
    (sq / n - mean * mean).max(0.0).sqrt()
}

#[cfg(target_os = "macos")]
fn snapshot<R: Runtime>(window: &WebviewWindow<R>, tx: Sender<Result<Shot, String>>) -> Result<(), String> {
    window
        .with_webview(move |pv| unsafe {
            use objc2::rc::Retained;
            use objc2::runtime::AnyObject;
            use objc2::{class, msg_send};
            let view = &*(pv.inner() as *const AnyObject);
            let config: Retained<AnyObject> = msg_send![class!(WKSnapshotConfiguration), new];
            // Paint the current state now; waiting for a screen update would stall behind other windows.
            let _: () = msg_send![&*config, setAfterScreenUpdates: false];
            let block = block2::RcBlock::new(move |image: *mut AnyObject, _error: *mut AnyObject| {
                let shot = if image.is_null() { Err("WebKit returned no snapshot".to_string()) } else { encode(&*image) };
                let _ = tx.send(shot);
            });
            let _: () = msg_send![view, takeSnapshotWithConfiguration: &*config, completionHandler: &*block];
        })
        .map_err(|e| e.to_string())
}

/// NSImage → PNG bytes and the pixel spread.
#[cfg(target_os = "macos")]
unsafe fn encode(image: &objc2::runtime::AnyObject) -> Result<Shot, String> {
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    let tiff: Option<Retained<AnyObject>> = msg_send![image, TIFFRepresentation];
    let tiff = tiff.ok_or("no TIFF data")?;
    let rep: Option<Retained<AnyObject>> = msg_send![class!(NSBitmapImageRep), imageRepWithData: &*tiff];
    let rep = rep.ok_or("no bitmap")?;
    let width: isize = msg_send![&*rep, pixelsWide];
    let height: isize = msg_send![&*rep, pixelsHigh];
    let row_bytes: isize = msg_send![&*rep, bytesPerRow];
    let bits: isize = msg_send![&*rep, bitsPerPixel];
    let planar: bool = msg_send![&*rep, isPlanar];
    let data: *mut u8 = msg_send![&*rep, bitmapData];
    let (width, height, row_bytes) = (width.max(0) as usize, height.max(0) as usize, row_bytes.max(0) as usize);
    let spread = if !data.is_null() && !planar && (bits == 24 || bits == 32) {
        spread(std::slice::from_raw_parts(data, row_bytes * height), width, height, row_bytes, bits as usize / 8)
    } else {
        -1.0
    };
    let props: Retained<AnyObject> = msg_send![class!(NSDictionary), dictionary];
    // NSBitmapImageFileTypePNG
    let png: Option<Retained<AnyObject>> = msg_send![&*rep, representationUsingType: 4usize, properties: &*props];
    let png = png.ok_or("PNG encoding failed")?;
    let len: usize = msg_send![&*png, length];
    let mut buf = vec![0u8; len];
    let _: () = msg_send![&*png, getBytes: buf.as_mut_ptr().cast::<std::ffi::c_void>(), length: len];
    Ok(Shot { png: buf, width, height, spread })
}

#[cfg(not(target_os = "macos"))]
fn snapshot<R: Runtime>(_window: &WebviewWindow<R>, _tx: Sender<Result<Shot, String>>) -> Result<(), String> {
    Err("screenshots are made on macOS".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn off_without_the_variable() {
        // The test process never sets SOZZINI_SHOTS.
        assert!(!enabled());
        assert!(shots_log("x".into()).is_err());
        assert_eq!(shots_script().unwrap(), None);
    }

    #[test]
    fn names_are_plain_png_files() {
        assert!(valid_name("reader-parallel-light.png"));
        for bad in ["../x.png", "a/b.png", "x.jpg", ".png", "a b.png"] {
            assert!(!valid_name(bad), "{bad}");
        }
    }

    #[test]
    fn window_size_override() {
        assert_eq!(parse_size("1536x864"), Some((1536.0, 864.0)));
        for bad in ["", "1536", "x864", "10x10", "1536x864x2", "wide x tall"] {
            assert_eq!(parse_size(bad), None, "{bad}");
        }
    }

    #[test]
    fn blank_images_have_no_spread() {
        let flat = vec![200u8; 4 * 10 * 10];
        assert_eq!(spread(&flat, 10, 10, 40, 4), 0.0);
        let mut striped = flat.clone();
        for (i, px) in striped.chunks_mut(4).enumerate() {
            if i % 2 == 0 {
                px[..3].copy_from_slice(&[0, 0, 0]);
            }
        }
        assert!(spread(&striped, 10, 10, 40, 4) > 50.0);
    }
}
