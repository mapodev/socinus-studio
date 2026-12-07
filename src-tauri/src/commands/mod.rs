//! Benannte Befehle für die Oberfläche. Jede Datei ein Bereich; neue Befehle in `handler()` eintragen.
//! Regel: kein Befehl nimmt SQL entgegen, keiner gibt eine ganze Datenbank oder ein ganzes Werk heraus.

pub mod bible;

pub fn handler() -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    tauri::generate_handler![
        bible::content_status,
        bible::list_versions,
        bible::list_books,
        bible::get_chapter,
        bible::get_strong,
        bible::get_src_words,
    ]
}
