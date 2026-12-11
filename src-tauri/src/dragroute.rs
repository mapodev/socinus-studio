//! Drags that start inside the app reach the web page again (macOS).
//!
//! Tauri's file-drop handler (`WindowEvent::DragDrop`, needed for the file approval of ADR 0009)
//! answers every drag over a web view itself: wry's `WryWebView` overrides the drag-destination
//! methods and, because Tauri's handler always returns `true`, never calls WKWebView's own. So
//! WebKit never saw a drag at all, and no HTML5 `dragenter`/`dragover`/`drop` reached the page:
//! tabs could not be dragged between groups or windows, lists could not be reordered, and every
//! in-app drag showed the file-drop overlay instead.
//!
//! [`install`] re-routes the four methods per drag: a drag whose source is in this process (a tab,
//! a list row; `NSDraggingInfo.draggingSource` is non-nil only then) goes to WebKit, every other
//! drag (Finder, other apps: files) to wry and Tauri exactly as before.

/// Who handles a drag over a web view.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Route {
    /// WebKit: HTML5 drag events in the page.
    WebKit,
    /// wry → Tauri `DragDrop` events (file drops and their approval).
    Wry,
}

/// The route of a drag: in-app drags (they have a source in this process) go to the page.
pub fn route(has_source_in_app: bool) -> Route {
    if has_source_in_app {
        Route::WebKit
    } else {
        Route::Wry
    }
}

/// Installs the routing once, on the class of this window's web view (wry's `WryWebView`; its
/// Objective-C name carries wry's module path and version, so it is taken from the instance).
#[cfg(target_os = "macos")]
pub fn install<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    use std::sync::atomic::{AtomicBool, Ordering};
    static ASKED: AtomicBool = AtomicBool::new(false);
    if ASKED.swap(true, Ordering::SeqCst) {
        return;
    }
    // Debug builds: the QA hook can compare with the unrouted behaviour.
    if cfg!(debug_assertions) && std::env::var_os("SOZZINI_NO_DRAG_ROUTE").is_some() {
        log::warn!("drag routing: off (SOZZINI_NO_DRAG_ROUTE)");
        return;
    }
    let res = window.with_webview(|pv| {
        // SAFETY: `inner()` is the live WKWebView of this window; this runs on the main thread.
        let ok = unsafe { mac::install(pv.inner().cast()) };
        if ok {
            log::info!("drag routing: in-app drags go to WebKit, external drags to the file-drop handler");
        } else {
            log::warn!("drag routing: not installed (no wry drag methods on the web view's class)");
        }
    });
    if let Err(e) = res {
        log::warn!("drag routing: {e}");
    }
}

#[cfg(not(target_os = "macos"))]
pub fn install<R: tauri::Runtime>(_window: &tauri::WebviewWindow<R>) {}

#[cfg(target_os = "macos")]
mod mac {
    use std::sync::OnceLock;

    use objc2::runtime::{AnyClass, AnyObject, Bool, Imp, Sel};
    use objc2::{msg_send, sel};

    use super::{route, Route};

    /// The two implementations of one drag method: wry's override and WKWebView's own.
    #[derive(Clone, Copy)]
    struct Pair {
        wry: Imp,
        webkit: Imp,
    }

    static ENTERED: OnceLock<Pair> = OnceLock::new();
    static UPDATED: OnceLock<Pair> = OnceLock::new();
    static PERFORM: OnceLock<Pair> = OnceLock::new();
    static EXITED: OnceLock<Pair> = OnceLock::new();

    type OpFn = unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> usize;
    type BoolFn = unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> Bool;
    type VoidFn = unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject);

    /// Does the drag come from this process? (`draggingSource` is nil for other apps' drags.)
    unsafe fn in_app(info: *mut AnyObject) -> bool {
        if info.is_null() {
            return false;
        }
        let info = unsafe { &*info };
        let answers: bool = unsafe { msg_send![info, respondsToSelector: sel!(draggingSource)] };
        if !answers {
            return false;
        }
        let source: *mut AnyObject = unsafe { msg_send![info, draggingSource] };
        !source.is_null()
    }

    unsafe fn pick(pair: &OnceLock<Pair>, info: *mut AnyObject) -> Imp {
        let pair = pair.get().expect("drag routing installed");
        match route(unsafe { in_app(info) }) {
            Route::WebKit => pair.webkit,
            Route::Wry => pair.wry,
        }
    }

    unsafe extern "C-unwind" fn entered(this: *mut AnyObject, cmd: Sel, info: *mut AnyObject) -> usize {
        let f: OpFn = unsafe { std::mem::transmute(pick(&ENTERED, info)) };
        unsafe { f(this, cmd, info) }
    }

    unsafe extern "C-unwind" fn updated(this: *mut AnyObject, cmd: Sel, info: *mut AnyObject) -> usize {
        let f: OpFn = unsafe { std::mem::transmute(pick(&UPDATED, info)) };
        unsafe { f(this, cmd, info) }
    }

    unsafe extern "C-unwind" fn perform(this: *mut AnyObject, cmd: Sel, info: *mut AnyObject) -> Bool {
        let f: BoolFn = unsafe { std::mem::transmute(pick(&PERFORM, info)) };
        unsafe { f(this, cmd, info) }
    }

    unsafe extern "C-unwind" fn exited(this: *mut AnyObject, cmd: Sel, info: *mut AnyObject) {
        let f: VoidFn = unsafe { std::mem::transmute(pick(&EXITED, info)) };
        unsafe { f(this, cmd, info) }
    }

    /// Replaces wry's four drag-destination methods on `WryWebView` with the routers.
    ///
    /// SAFETY: the routers have the exact signatures of the methods they replace
    /// (`NSDraggingDestination`); `method_setImplementation` is atomic, and the pairs are stored
    /// before any router can run.
    pub unsafe fn install(view: *const AnyObject) -> bool {
        if view.is_null() {
            return false;
        }
        let Some(webkit) = AnyClass::get(c"WKWebView") else { return false };
        // The class right below WKWebView in the view's hierarchy: wry's subclass.
        let mut cls: &AnyClass = unsafe { &*view }.class();
        loop {
            match cls.superclass() {
                Some(up) if std::ptr::eq(up, webkit) => break,
                Some(up) => cls = up,
                None => return false,
            }
        }
        let base = webkit;
        let table: [(Sel, &OnceLock<Pair>, Imp); 4] = unsafe {
            [
                (sel!(draggingEntered:), &ENTERED, std::mem::transmute::<OpFn, Imp>(entered)),
                (sel!(draggingUpdated:), &UPDATED, std::mem::transmute::<OpFn, Imp>(updated)),
                (sel!(performDragOperation:), &PERFORM, std::mem::transmute::<BoolFn, Imp>(perform)),
                (sel!(draggingExited:), &EXITED, std::mem::transmute::<VoidFn, Imp>(exited)),
            ]
        };
        // All or nothing: every method must be wry's own override with a WebKit original.
        let mut found = Vec::with_capacity(table.len());
        for (sel, _, _) in &table {
            let (Some(own), Some(webkit)) = (cls.instance_method(*sel), base.instance_method(*sel)) else { return false };
            if own.implementation() as usize == webkit.implementation() as usize {
                return false;
            }
            found.push((own, Pair { wry: own.implementation(), webkit: webkit.implementation() }));
        }
        for ((own, pair), (_, slot, router)) in found.into_iter().zip(table) {
            let _ = slot.set(pair);
            unsafe { own.set_implementation(router) };
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn in_app_drags_go_to_the_page_external_ones_to_the_file_drop_handler() {
        assert_eq!(route(true), Route::WebKit);
        assert_eq!(route(false), Route::Wry);
    }
}
