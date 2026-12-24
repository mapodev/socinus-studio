//! Navigation lock (QA 0.4.0 R2-N7): every web view stays on the app's own pages. A script or a
//! link in shown content cannot move a window to another site (which would then talk to the IPC of
//! the app), and no web view opens new windows.

use tauri::plugin::{Builder, TauriPlugin};
use tauri::webview::{NewWindowFeatures, NewWindowResponse};
use tauri::{Manager, Runtime, Url};

/// Whether a web view may navigate to `url`: the app origin (`tauri://localhost` on macOS and
/// Linux, `http(s)://tauri.localhost` on Windows) and, in a debug build, the dev server.
pub fn allowed(url: &Url, dev_url: Option<&Url>) -> bool {
    let origin = |u: &Url| (u.scheme().to_string(), u.host_str().map(str::to_ascii_lowercase), u.port_or_known_default());
    match url.scheme() {
        "tauri" => url.host_str() == Some("localhost") && url.port().is_none(),
        "http" | "https" => {
            (url.host_str() == Some("tauri.localhost") && url.port().is_none()) || dev_url.is_some_and(|d| origin(d) == origin(url))
        }
        _ => false,
    }
}

/// The plugin that checks every navigation of every web view.
pub fn plugin<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("navlock")
        .on_navigation(|webview, url| {
            let dev = if cfg!(debug_assertions) { webview.app_handle().config().build.dev_url.clone() } else { None };
            let ok = allowed(url, dev.as_ref());
            if !ok {
                log::warn!("navigation blocked: {}://{}", url.scheme(), url.host_str().unwrap_or(""));
            }
            ok
        })
        .build()
}

/// New-window handler for the windows the app creates: never (links open through the opener).
pub fn deny_new_window<R: Runtime>(_url: Url, _features: NewWindowFeatures) -> NewWindowResponse<R> {
    NewWindowResponse::Deny
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    /// Security audit 2026-12: the release CSP also closes what `default-src` does not cover
    /// (`<base>`, form targets, being framed) and names no scheme the app does not serve.
    /// Scripts: only the app's own; `'wasm-unsafe-eval'` lets them compile WebAssembly (the Live
    /// Studio's noise suppression, RNNoise, package H) but never evaluates JavaScript text.
    #[test]
    fn the_release_csp_closes_base_forms_and_plugins() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let csp = conf["app"]["security"]["csp"].as_str().unwrap();
        let directives: Vec<&str> = csp.split(';').map(str::trim).collect();
        for d in ["object-src 'none'", "base-uri 'self'", "form-action 'none'", "frame-ancestors 'none'", "script-src 'self' 'wasm-unsafe-eval'"] {
            assert!(directives.contains(&d), "{d} missing in {csp}");
        }
        assert!(!csp.contains("asset:"), "the asset protocol is not enabled; it must not be allowed either");
        assert!(!csp.contains("'unsafe-eval'"), "{csp}");
    }

    #[test]
    fn only_the_app_origin_and_the_dev_server_are_allowed() {
        let dev = url("http://localhost:1420");
        for ok in ["tauri://localhost/", "tauri://localhost/index.html?w=2#x", "http://tauri.localhost/", "https://tauri.localhost/present.html"] {
            assert!(allowed(&url(ok), None), "{ok}");
        }
        assert!(allowed(&url("http://localhost:1420/quick.html"), Some(&dev)));
        for bad in [
            "https://example.org/",
            "http://localhost:1420/",
            "tauri://localhost.evil.org/",
            "tauri://evil/",
            "http://tauri.localhost.evil.org/",
            "http://tauri.localhost:8080/",
            "file:///etc/passwd",
            "data:text/html,<script>1</script>",
            "javascript:alert(1)",
            "blob:https://example.org/1",
            "about:blank",
        ] {
            assert!(!allowed(&url(bad), None), "{bad}");
        }
        assert!(!allowed(&url("http://localhost:1421/"), Some(&dev)));
        assert!(!allowed(&url("https://localhost:1420/"), Some(&dev)));
    }
}
