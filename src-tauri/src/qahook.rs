//! Debug builds only: an in-process QA hook for agents and testers who may not send keystrokes or
//! mouse events to the desktop (import QA 0.4.0). Started only when `SOZZINI_QA_DIR` names a
//! folder; the app then watches that folder for request files and deletes each one it handled:
//!
//! - `drop.txt` — one absolute path per line (first line may be `@<window label>`): a Finder drop
//!   onto that window (default `main`). The web view's own drag-destination methods
//!   (`draggingEntered:`, `performDragOperation:`) are called with a dragging info whose pasteboard
//!   holds file URLs, the way Finder publishes them, so the real wry → Tauri → Rust → web view
//!   path runs (macOS).
//! - `drag.txt` — `@<window label>` (optional), then `in-app` or `external`, then `text:<string>`:
//!   a drag of that text over the window and dropped at its centre, through the same
//!   drag-destination methods; `in-app` gives the drag a source in this process (a tab drag),
//!   `external` none (another app). Shows which handler a drag reaches (`dragroute.rs`).
//! - `eval.js` — JavaScript evaluated in the window `main` (UI actions, IPC calls); a first line
//!   `@<window label>` evaluates it in that window instead (e.g. `@live`, the Live Studio).
//! - `snap.txt` — a PNG path: an in-process WebKit snapshot of the window `main` (shell screenshots
//!   of the window come out dark), written there; a first line `@<window label>` snaps that window.
//! - `panel.txt` — `ok` or `cancel`: the button of the open or save panel that is showing (the
//!   panel runs out of process, so the accessibility tree of the app cannot reach it). With a
//!   dialog that opened at a hint (`books_pick` with `hint`), `ok` chooses the preselected file.
//!
//! Scripts report back with the event `qa-result` (`__TAURI_INTERNALS__.invoke('plugin:event|emit',
//! { event: 'qa-result', payload })`): each payload is appended as one line to `result.txt`.
//!
//! Release builds do not contain this module (`lib.rs`).

use std::path::{Path, PathBuf};
use std::time::Duration;

use tauri::{AppHandle, Listener, Manager, Runtime};

const POLL: Duration = Duration::from_millis(300);

/// Starts the watcher when `SOZZINI_QA_DIR` is set.
pub fn install<R: Runtime>(app: &AppHandle<R>) {
    let Some(dir) = std::env::var_os("SOZZINI_QA_DIR").map(PathBuf::from) else { return };
    log::info!("qa hook: watching {}", dir.display());
    let results = dir.join("result.txt");
    app.listen_any("qa-result", move |event| {
        use std::io::Write;
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&results) {
            let _ = writeln!(f, "{}", event.payload());
        }
    });
    let app = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(POLL);
        if let Some(text) = take(&dir.join("drop.txt")) {
            let mut label = "main".to_string();
            let mut paths = Vec::new();
            for line in text.lines().map(str::trim).filter(|l| !l.is_empty()) {
                match line.strip_prefix('@') {
                    Some(l) => label = l.to_string(),
                    None => paths.push(line.to_string()),
                }
            }
            drop_files(&app, &label, paths);
        }
        if let Some(text) = take(&dir.join("drag.txt")) {
            let mut label = "main".to_string();
            let mut in_app = false;
            let mut payload = String::new();
            for line in text.lines().map(str::trim).filter(|l| !l.is_empty()) {
                if let Some(l) = line.strip_prefix('@') {
                    label = l.to_string();
                } else if let Some(t) = line.strip_prefix("text:") {
                    payload = t.to_string();
                } else {
                    in_app = line == "in-app";
                }
            }
            drag_text(&app, &label, in_app, payload);
        }
        if let Some(text) = take(&dir.join("eval.js")) {
            let (label, js) = target_window(&text);
            match app.get_webview_window(label) {
                Some(w) => {
                    if let Err(e) = w.eval(js) {
                        log::warn!("qa hook: eval failed: {e}");
                    }
                }
                None => log::warn!("qa hook: no window {label}"),
            }
        }
        if let Some(text) = take(&dir.join("snap.txt")) {
            let (label, target) = target_window(&text);
            snap(&app, label, Path::new(target.trim()));
        }
        if let Some(button) = take(&dir.join("panel.txt")) {
            panel(&app, button.trim() == "ok");
        }
    });
}

/// The window of a request (a first line `@<label>`, default `main`) and the rest of it.
fn target_window(text: &str) -> (&str, &str) {
    match text.strip_prefix('@') {
        Some(rest) => {
            let (label, body) = rest.split_once('\n').unwrap_or((rest, ""));
            (label.trim(), body)
        }
        None => ("main", text),
    }
}

/// The content of a request file, which is removed.
fn take(file: &Path) -> Option<String> {
    let text = std::fs::read_to_string(file).ok()?;
    let _ = std::fs::remove_file(file);
    Some(text)
}

#[cfg(target_os = "macos")]
fn snap<R: Runtime>(app: &AppHandle<R>, label: &str, target: &Path) {
    let Some(w) = app.get_webview_window(label) else { return };
    let (tx, rx) = std::sync::mpsc::channel::<Result<Vec<u8>, String>>();
    let ok = w.with_webview(move |pv| unsafe {
        use objc2::rc::Retained;
        use objc2::runtime::AnyObject;
        use objc2::{class, msg_send};
        let view = &*(pv.inner() as *const AnyObject);
        let config: Retained<AnyObject> = msg_send![class!(WKSnapshotConfiguration), new];
        let _: () = msg_send![&*config, setAfterScreenUpdates: false];
        // The page only. A titled window (the Live Studio) gets obscured content insets for its
        // title bar on current macOS (32 pt): the page is laid out in the rest, but the view's
        // bounds still count the inset, so the whole bounds came out with an empty band of that
        // height at the bottom. The window `main` (overlay title bar) has none.
        if let Some(rect) = page_rect(view) {
            let _: () = msg_send![&*config, setRect: rect];
        }
        let block = block2::RcBlock::new(move |image: *mut AnyObject, _error: *mut AnyObject| {
            let png = if image.is_null() { Err("WebKit returned no snapshot".to_string()) } else { png(&*image) };
            let _ = tx.send(png);
        });
        let _: () = msg_send![view, takeSnapshotWithConfiguration: &*config, completionHandler: &*block];
    });
    if ok.is_err() {
        return;
    }
    match rx.recv_timeout(Duration::from_secs(20)) {
        Ok(Ok(bytes)) => match std::fs::write(target, bytes) {
            Ok(()) => log::info!("qa hook: snapshot written"),
            Err(e) => log::warn!("qa hook: snapshot not written: {e}"),
        },
        Ok(Err(e)) => log::warn!("qa hook: {e}"),
        Err(_) => log::warn!("qa hook: snapshot timed out"),
    }
}

/// The part of a web view's bounds that shows the page: the bounds less the view's obscured
/// content insets (`WKWebView.obscuredContentInsets`, macOS 26), anchored at the origin, where the
/// snapshot draws the page; `None` without insets (snap the bounds as they are).
#[cfg(target_os = "macos")]
unsafe fn page_rect(view: &objc2::runtime::AnyObject) -> Option<objc2_foundation::NSRect> {
    use objc2::msg_send;
    use objc2_foundation::{NSEdgeInsets, NSPoint, NSRect};
    let has: bool = msg_send![view, respondsToSelector: objc2::sel!(obscuredContentInsets)];
    if !has {
        return None;
    }
    let bounds: NSRect = msg_send![view, bounds];
    let inset: NSEdgeInsets = msg_send![view, obscuredContentInsets];
    page_size(bounds.size, inset).map(|size| NSRect::new(NSPoint::new(0.0, 0.0), size))
}

/// The bounds' size less the insets; `None` when there are none or nothing would remain.
#[cfg(target_os = "macos")]
fn page_size(bounds: objc2_foundation::NSSize, inset: objc2_foundation::NSEdgeInsets) -> Option<objc2_foundation::NSSize> {
    let (w, h) = (bounds.width - inset.left - inset.right, bounds.height - inset.top - inset.bottom);
    let any = [inset.top, inset.left, inset.bottom, inset.right].iter().any(|v| *v > 0.0);
    (any && w >= 1.0 && h >= 1.0).then(|| objc2_foundation::NSSize::new(w, h))
}

#[cfg(target_os = "macos")]
unsafe fn png(image: &objc2::runtime::AnyObject) -> Result<Vec<u8>, String> {
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    let tiff: Option<Retained<AnyObject>> = msg_send![image, TIFFRepresentation];
    let tiff = tiff.ok_or("no TIFF representation")?;
    let rep: Option<Retained<AnyObject>> = msg_send![class!(NSBitmapImageRep), imageRepWithData: &*tiff];
    let rep = rep.ok_or("no bitmap")?;
    // NSBitmapImageFileTypePNG = 4
    let props: Retained<AnyObject> = msg_send![class!(NSDictionary), dictionary];
    let data: Option<Retained<AnyObject>> = msg_send![&*rep, representationUsingType: 4usize, properties: &*props];
    let data = data.ok_or("no PNG data")?;
    let len: usize = msg_send![&*data, length];
    let bytes: *const u8 = msg_send![&*data, bytes];
    Ok(std::slice::from_raw_parts(bytes, len).to_vec())
}

/// Makes the folder of a save panel's file again if it is gone: the panel opens in the folder used
/// last, which was deleted with the throw-away home of an earlier test run. The panel's own button
/// would not take such a folder; `endSheet` does.
#[cfg(target_os = "macos")]
unsafe fn folder_again(url: &objc2::runtime::AnyObject) {
    use objc2::msg_send;
    use objc2::rc::Retained;
    let path: Option<Retained<objc2_foundation::NSString>> = msg_send![url, path];
    let Some(folder) = path.map(|p| std::path::PathBuf::from(p.to_string())).and_then(|p| p.parent().map(|d| d.to_path_buf())) else {
        return;
    };
    if !folder.is_dir() {
        let made = std::fs::create_dir_all(&folder).is_ok();
        log::warn!("qa hook: the folder of the save panel was gone (made again: {made})");
    }
}

/// Presses OK or Cancel of the open/save panel that is showing. The dialog plugin shows its panels
/// as sheets of a window (rfd's async dialogs), so the main thread stays free: the panel is the
/// visible `NSSavePanel` (or `NSOpenPanel`) among the app's windows. The panel itself runs out of
/// process on current macOS, where its `ok:` and `cancel:` throw ("not implemented"); ending the
/// sheet with a response code is what its buttons do. OK needs a chosen file: the dialog plugin
/// reads the panel's URL and cannot take none.
#[cfg(target_os = "macos")]
fn panel<R: Runtime>(app: &AppHandle<R>, ok: bool) {
    let res = app.run_on_main_thread(move || unsafe {
        use objc2::rc::Retained;
        use objc2::runtime::AnyObject;
        use objc2::{class, msg_send};
        let shared: Retained<AnyObject> = msg_send![class!(NSApplication), sharedApplication];
        let windows: Retained<AnyObject> = msg_send![&*shared, windows];
        let count: usize = msg_send![&*windows, count];
        for i in 0..count {
            let w: Retained<AnyObject> = msg_send![&*windows, objectAtIndex: i];
            let is_panel: bool = msg_send![&*w, isKindOfClass: class!(NSSavePanel)];
            let visible: bool = msg_send![&*w, isVisible];
            if !(is_panel && visible) {
                continue;
            }
            let parent: Option<Retained<AnyObject>> = msg_send![&*w, sheetParent];
            let Some(parent) = parent else {
                log::warn!("qa hook: the panel is not a sheet");
                return;
            };
            let url: Option<Retained<AnyObject>> = msg_send![&*w, URL];
            if ok && url.is_none() {
                log::warn!("qa hook: nothing chosen in the panel");
                return;
            }
            let opens: bool = msg_send![&*w, isKindOfClass: class!(NSOpenPanel)];
            if let (true, false, Some(url)) = (ok, opens, &url) {
                folder_again(url);
            }
            // NSModalResponseOK = 1, NSModalResponseCancel = 0.
            let code: isize = if ok { 1 } else { 0 };
            let _: () = msg_send![&*parent, endSheet: &*w, returnCode: code];
            log::info!("qa hook: panel {}", if ok { "ok" } else { "cancel" });
            return;
        }
        log::warn!("qa hook: no open or save panel showing");
    });
    if let Err(e) = res {
        log::warn!("qa hook: panel: {e}");
    }
}

#[cfg(not(target_os = "macos"))]
fn panel<R: Runtime>(_app: &AppHandle<R>, _ok: bool) {
    log::warn!("qa hook: panels only on macOS");
}

#[cfg(not(target_os = "macos"))]
fn snap<R: Runtime>(_app: &AppHandle<R>, _label: &str, _target: &Path) {
    log::warn!("qa hook: snapshots only on macOS");
}

#[cfg(target_os = "macos")]
mod drag {
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, NSObject};
    use objc2::{define_class, msg_send, AllocAnyThread, DefinedClass};
    use objc2_foundation::NSPoint;

    pub struct Ivars {
        pub board: Retained<AnyObject>,
        pub at: NSPoint,
        /// Source of the drag: nil for Finder (another process), an object of this app for an
        /// in-app drag.
        pub source: Option<Retained<AnyObject>>,
        pub window: Option<Retained<AnyObject>>,
    }

    define_class!(
        // SAFETY: NSObject has no subclassing requirements; the class only answers the dragging-info
        // messages wry's drag handler sends (`draggingPasteboard`, `draggingLocation`).
        #[unsafe(super(NSObject))]
        #[name = "SozziniQaDraggingInfo"]
        #[ivars = Ivars]
        pub struct DraggingInfo;

        impl DraggingInfo {
            #[unsafe(method(draggingPasteboard))]
            fn dragging_pasteboard(&self) -> *mut AnyObject {
                Retained::as_ptr(&self.ivars().board) as *mut AnyObject
            }

            #[unsafe(method(draggingLocation))]
            fn dragging_location(&self) -> NSPoint {
                self.ivars().at
            }

            #[unsafe(method(draggingSourceOperationMask))]
            fn dragging_source_operation_mask(&self) -> usize {
                usize::MAX
            }

            #[unsafe(method(draggingSequenceNumber))]
            fn dragging_sequence_number(&self) -> isize {
                1
            }

            // The rest of NSDraggingInfo, for WebKit's handler (in-app drags, `dragroute.rs`).
            #[unsafe(method(draggingSource))]
            fn dragging_source(&self) -> *mut AnyObject {
                self.ivars().source.as_ref().map_or(std::ptr::null_mut(), |s| Retained::as_ptr(s) as *mut AnyObject)
            }

            #[unsafe(method(draggingDestinationWindow))]
            fn dragging_destination_window(&self) -> *mut AnyObject {
                self.ivars().window.as_ref().map_or(std::ptr::null_mut(), |s| Retained::as_ptr(s) as *mut AnyObject)
            }

            #[unsafe(method(draggedImageLocation))]
            fn dragged_image_location(&self) -> NSPoint {
                self.ivars().at
            }

            #[unsafe(method(draggedImage))]
            fn dragged_image(&self) -> *mut AnyObject {
                std::ptr::null_mut()
            }

            #[unsafe(method(numberOfValidItemsForDrop))]
            fn number_of_valid_items_for_drop(&self) -> isize {
                1
            }

            #[unsafe(method(setNumberOfValidItemsForDrop:))]
            fn set_number_of_valid_items_for_drop(&self, _n: isize) {}

            #[unsafe(method(draggingFormation))]
            fn dragging_formation(&self) -> isize {
                0
            }

            #[unsafe(method(setDraggingFormation:))]
            fn set_dragging_formation(&self, _f: isize) {}

            #[unsafe(method(animatesToDestination))]
            fn animates_to_destination(&self) -> bool {
                false
            }

            #[unsafe(method(setAnimatesToDestination:))]
            fn set_animates_to_destination(&self, _a: bool) {}

            #[unsafe(method(springLoadingHighlight))]
            fn spring_loading_highlight(&self) -> isize {
                0
            }

            #[unsafe(method(resetSpringLoading))]
            fn reset_spring_loading(&self) {}

            #[unsafe(method(slideDraggedImageTo:))]
            fn slide_dragged_image_to(&self, _p: NSPoint) {}

            #[unsafe(method(namesOfPromisedFilesDroppedAtDestination:))]
            fn names_of_promised_files(&self, _url: *mut AnyObject) -> *mut AnyObject {
                std::ptr::null_mut()
            }

            #[unsafe(method(enumerateDraggingItemsWithOptions:forView:classes:searchOptions:usingBlock:))]
            fn enumerate_dragging_items(&self, _o: usize, _v: *mut AnyObject, _c: *mut AnyObject, _s: *mut AnyObject, _b: *mut AnyObject) {}
        }
    );

    impl DraggingInfo {
        pub fn new(board: Retained<AnyObject>, at: NSPoint) -> Retained<Self> {
            Self::with_source(board, at, None, None)
        }

        pub fn with_source(board: Retained<AnyObject>, at: NSPoint, source: Option<Retained<AnyObject>>, window: Option<Retained<AnyObject>>) -> Retained<Self> {
            let this = Self::alloc().set_ivars(Ivars { board, at, source, window });
            unsafe { msg_send![super(this), init] }
        }
    }
}

#[cfg(target_os = "macos")]
fn drop_files<R: Runtime>(app: &AppHandle<R>, label: &str, paths: Vec<String>) {
    let Some(w) = app.get_webview_window(label) else {
        log::warn!("qa hook: no window {label}");
        return;
    };
    log::info!("qa hook: dropping {} file(s) onto {label}", paths.len());
    let _ = w.with_webview(move |pv| unsafe {
        use objc2::rc::Retained;
        use objc2::runtime::{AnyObject, Bool};
        use objc2::{class, msg_send};
        use objc2_foundation::{NSArray, NSPoint, NSString, NSURL};
        let view = &*(pv.inner() as *const AnyObject);
        let board: Retained<AnyObject> = msg_send![class!(NSPasteboard), pasteboardWithUniqueName];
        let _: isize = msg_send![&*board, clearContents];
        // Finder publishes file reference URLs (`file:///.file/id=…`); wry resolves them to the path
        // as the file system stores it.
        let urls: Vec<Retained<NSURL>> = paths
            .iter()
            .map(|p| {
                let url = NSURL::fileURLWithPath(&NSString::from_str(p));
                let reference: Option<Retained<NSURL>> = msg_send![&*url, fileReferenceURL];
                reference.unwrap_or(url)
            })
            .collect();
        let list = NSArray::from_retained_slice(&urls);
        let written: Bool = msg_send![&*board, writeObjects: &*list];
        if !written.as_bool() {
            log::warn!("qa hook: pasteboard refused the file URLs");
        }
        let info = drag::DraggingInfo::new(board.clone(), NSPoint::new(400.0, 300.0));
        let op: usize = msg_send![view, draggingEntered: &*info];
        let _: usize = msg_send![view, draggingUpdated: &*info];
        let done: Bool = msg_send![view, performDragOperation: &*info];
        log::info!("qa hook: drop delivered (entered op {op}, performed {})", done.as_bool());
        let _: () = msg_send![&*board, releaseGlobally];
    });
}

#[cfg(not(target_os = "macos"))]
fn drop_files<R: Runtime>(_app: &AppHandle<R>, _label: &str, _paths: Vec<String>) {
    log::warn!("qa hook: drops only on macOS");
}

#[cfg(target_os = "macos")]
fn drag_text<R: Runtime>(app: &AppHandle<R>, label: &str, in_app: bool, text: String) {
    let Some(w) = app.get_webview_window(label) else {
        log::warn!("qa hook: no window {label}");
        return;
    };
    log::info!("qa hook: {} text drag over {label}", if in_app { "in-app" } else { "external" });
    let _ = w.with_webview(move |pv| unsafe {
        use objc2::rc::Retained;
        use objc2::runtime::{AnyObject, Bool};
        use objc2::{class, msg_send};
        use objc2_foundation::{NSPoint, NSRect, NSString};
        let view = &*(pv.inner() as *const AnyObject);
        let board: Retained<AnyObject> = msg_send![class!(NSPasteboard), pasteboardWithUniqueName];
        let _: isize = msg_send![&*board, clearContents];
        let kind = NSString::from_str("public.utf8-plain-text");
        let written: Bool = msg_send![&*board, setString: &*NSString::from_str(&text), forType: &*kind];
        if !written.as_bool() {
            log::warn!("qa hook: pasteboard refused the text");
        }
        let window: Option<Retained<AnyObject>> = msg_send![view, window];
        // An in-app drag has a source in this process (here its window: the web view itself as
        // source would make WebKit look for a drag it started).
        let source: Option<Retained<AnyObject>> = if in_app { window.clone() } else { None };
        let frame: NSRect = msg_send![view, frame];
        // Window coordinates (origin bottom left) of the view's centre.
        let at = NSPoint::new(frame.size.width / 2.0, frame.size.height / 2.0);
        let info = drag::DraggingInfo::with_source(board.clone(), at, source, window);
        let op: usize = msg_send![view, draggingEntered: &*info];
        let up: usize = msg_send![view, draggingUpdated: &*info];
        let done: Bool = msg_send![view, performDragOperation: &*info];
        log::info!("qa hook: text drag delivered (entered op {op}, updated op {up}, performed {})", done.as_bool());
        // The web process reads the pasteboard later; keep it (debug builds only).
        std::mem::forget(board);
    });
}

#[cfg(not(target_os = "macos"))]
fn drag_text<R: Runtime>(_app: &AppHandle<R>, _label: &str, _in_app: bool, _text: String) {
    log::warn!("qa hook: drags only on macOS");
}

#[cfg(test)]
mod tests {
    use super::target_window;

    #[test]
    fn requests_name_their_window() {
        assert_eq!(target_window("document.title"), ("main", "document.title"));
        assert_eq!(target_window("@live\ndocument.title\n"), ("live", "document.title\n"));
        assert_eq!(target_window("@live \n/tmp/a.png"), ("live", "/tmp/a.png"));
        assert_eq!(target_window("@live"), ("live", ""));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn snapshots_leave_out_the_obscured_title_bar() {
        use objc2_foundation::{NSEdgeInsets, NSSize};
        let inset = |top| NSEdgeInsets { top, left: 0.0, bottom: 0.0, right: 0.0 };
        assert_eq!(super::page_size(NSSize::new(1080.0, 820.0), inset(32.0)), Some(NSSize::new(1080.0, 788.0)), "Live Studio: title bar of 32 pt");
        assert_eq!(super::page_size(NSSize::new(1440.0, 901.0), inset(0.0)), None, "main window: overlay title bar, bounds as they are");
        assert_eq!(super::page_size(NSSize::new(100.0, 20.0), inset(32.0)), None, "nothing would remain");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_folder_of_a_save_panel_is_made_again() {
        use objc2::rc::Retained;
        use objc2::runtime::AnyObject;
        use objc2::{class, msg_send};
        let gone = std::env::temp_dir().join(format!("sozzini-qahook-{}", std::process::id())).join("Documents");
        assert!(!gone.exists());
        let file = objc2_foundation::NSString::from_str(&gone.join("QA template.json").to_string_lossy());
        // SAFETY: a file URL made from a valid string; the call only reads its path.
        unsafe {
            let url: Retained<AnyObject> = msg_send![class!(NSURL), fileURLWithPath: &*file];
            super::folder_again(&url);
        }
        assert!(gone.is_dir(), "the save panel's folder is there again");
        assert!(!gone.join("QA template.json").exists(), "the file itself is written by the export");
        std::fs::remove_dir_all(gone.parent().unwrap()).unwrap();
    }
}
