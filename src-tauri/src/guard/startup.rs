//! Start-Prüfung: Hinweise auf angehängte Entwicklerwerkzeuge oder eingeschleusten Code.
//!
//! Im Release-Bau sperrt ein Treffer die Auslieferung geschützter Inhalte für die ganze Sitzung
//! (freie Bibeltexte bleiben lesbar). Debug-Bauten prüfen nicht (dort sind DevTools gewollt).

/// Umgebungsvariablen, deren bloßes Vorhandensein auf einen Inspektor/Injektion hinweist.
const SUSPICIOUS_VARS: [&str; 5] = [
    "WEBKIT_INSPECTOR_SERVER",
    "WEBKIT_INSPECTOR_HTTP_SERVER",
    "WEBKIT_INSPECTOR_PIPE",
    "DYLD_INSERT_LIBRARIES",
    "TAURI_WEBVIEW_AUTOMATION",
];

/// Argumente bzw. Teile davon, die einen Fernzugang zur WebView öffnen.
const SUSPICIOUS_ARGS: [&str; 4] = ["--remote-debugging-port", "--remote-debugging-pipe", "--remote-debugging", "--auto-open-devtools"];

/// Liefert die gefundenen Hinweise (leer: unauffällig).
pub fn debug_indicators<V, A>(vars: V, args: A) -> Vec<String>
where
    V: IntoIterator<Item = (String, String)>,
    A: IntoIterator<Item = String>,
{
    let mut found = Vec::new();
    for (name, value) in vars {
        if name == "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS" {
            let v = value.to_ascii_lowercase();
            if SUSPICIOUS_ARGS.iter().any(|a| v.contains(a)) {
                found.push(name);
            }
        } else if SUSPICIOUS_VARS.contains(&name.as_str()) && !value.is_empty() {
            found.push(name);
        }
    }
    for arg in args {
        let a = arg.to_ascii_lowercase();
        if SUSPICIOUS_ARGS.iter().any(|s| a.starts_with(s)) {
            found.push(arg);
        }
    }
    found
}

/// Prüft die laufende Umgebung; im Debug-Bau immer unauffällig.
pub fn check_environment() -> Vec<String> {
    if cfg!(debug_assertions) {
        return Vec::new();
    }
    debug_indicators(std::env::vars_os().map(|(k, v)| (k.to_string_lossy().into_owned(), v.to_string_lossy().into_owned())), std::env::args())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
        pairs.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect()
    }

    #[test]
    fn detects_webview2_remote_debugging() {
        let found = debug_indicators(v(&[("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", "--remote-debugging-port=9222")]), Vec::<String>::new());
        assert_eq!(found, vec!["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"]);
    }

    #[test]
    fn harmless_webview2_args_pass() {
        let found = debug_indicators(v(&[("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", "--disable-gpu"), ("PATH", "/usr/bin")]), Vec::<String>::new());
        assert!(found.is_empty());
    }

    #[test]
    fn detects_arguments_and_inspector_vars() {
        let found = debug_indicators(
            v(&[("WEBKIT_INSPECTOR_SERVER", "127.0.0.1:9222"), ("DYLD_INSERT_LIBRARIES", "/tmp/x.dylib")]),
            vec!["sozzini-studio".to_string(), "--remote-debugging-port=9222".to_string()],
        );
        assert_eq!(found.len(), 3);
    }

    #[test]
    fn debug_build_never_blocks() {
        if cfg!(debug_assertions) {
            assert!(check_environment().is_empty());
        }
    }
}
