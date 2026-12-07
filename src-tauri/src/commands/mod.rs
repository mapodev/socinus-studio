//! Benannte Befehle für die Oberfläche. Jede Datei ein Bereich; neue Befehle in `handler()` eintragen.
//! Regel: kein Befehl nimmt SQL entgegen, keiner gibt eine ganze Datenbank oder ein ganzes Werk heraus.

pub mod bible;
pub mod search;
pub mod share;
pub mod guide;
pub mod library;

pub fn handler() -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    tauri::generate_handler![
        bible::content_status,
        bible::list_versions,
        bible::list_books,
        bible::get_chapter,
        bible::get_strong,
        bible::get_src_words,
        search::search_bible,
        search::search_strong,
        search::search_strong_entries,
        search::search_works,
        search::search_work_facets,
        search::search_all,
        share::share_protected,
        share::share_write_png,
        library::list_works,
        library::get_work_toc,
        library::get_work_section,
        library::get_work_ref_index,
        guide::guide_ref_langs,
        guide::guide_work_refs,
        guide::passage_text,
        guide::guide_cross_refs,
        guide::guide_keywords,
    ]
}
