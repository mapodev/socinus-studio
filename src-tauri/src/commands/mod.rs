//! Benannte Befehle für die Oberfläche. Jede Datei ein Bereich; neue Befehle in `handler()` eintragen.
//! Regel: kein Befehl nimmt SQL entgegen, keiner gibt eine ganze Datenbank oder ein ganzes Werk heraus.

pub mod bible;
pub mod search;
pub mod share;
pub mod guide;
pub mod library;
pub mod user;
pub mod reader;
pub mod xref_anchor;
pub mod slides;
pub mod prompter;
pub mod today;
pub mod wordstudy;
pub mod wordlist;
pub mod lexica;
pub mod openviews;
pub mod pdf;
pub mod context;
pub mod modules;
pub mod catalog;
pub mod study;
pub mod entity;
pub mod fingerprint;
pub mod semantic;
pub mod echoes;
pub mod mcp;
pub mod windows;
pub mod locate;
pub mod quick;
pub mod pack;
pub mod cite;
pub mod clipboard;
pub mod confirm;
pub mod perf;
pub mod dossier;
pub mod textcrit;
pub mod grammar;
pub mod audit;
pub mod plans;
pub mod undo;
pub mod fullbackup;
pub mod undo_custom;
pub mod lookup;
pub mod modindex;
pub mod personal;
pub mod notelinks;
pub mod prayer;
pub mod preaching;
pub mod topicpaths;
pub mod crosslinks;
pub mod sermon;
pub mod trainer;
pub mod lists;
pub mod quiz;
pub mod reading;
pub mod updates;
pub mod visual_filters;
pub mod highlights;
pub mod memory;
pub mod bookmarks;
pub mod searches;
pub mod hits;
pub mod bookbuilder;
pub mod speech;
pub mod approved;
pub mod applog;
pub mod sync;
pub mod sync_history;
pub mod crash;
pub mod timeline;
pub mod instant;
pub mod live;
pub mod live_show;
pub mod quitsave;
pub mod userlane;
pub mod rntedition;
pub mod live_bridge;
pub mod live_record;
pub mod sandbox;
pub mod live_hotkeys;
pub mod live_stats;
// 1.0.0 features
pub mod audiobooks;
// Privacy policy link of the About section (Apple 5.1.1(i))
pub mod about;
// Workspace templates (PT2): the open dialog of "Import template…"
pub mod templates;

/// Runs a command body on the blocking pool. Tauri runs plain (sync) commands on the main thread,
/// where a slow query, folder scan or file write freezes every window; heavy commands are `async`
/// and hand their work to this helper (owned arguments and an `Arc` of the store moved in).
pub(crate) async fn blocking<T: Send + 'static>(f: impl FnOnce() -> crate::content::Result<T> + Send + 'static) -> crate::content::Result<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| crate::content::ContentError::Other(format!("[task] {e}")))?
}

/// A process-wide value built on first use by exactly one caller: the others wait for it instead of
/// building it too (the semantic index, headings and the Racovian token index once decoded their
/// tables once per concurrent first caller). A failed build is not kept; the next call retries.
/// (`OnceLock::get_or_try_init` is not stable yet.)
pub(crate) fn build_once<T>(cell: &'static std::sync::OnceLock<T>, gate: &parking_lot::Mutex<()>, make: impl FnOnce() -> crate::content::Result<T>) -> crate::content::Result<&'static T> {
    if let Some(v) = cell.get() {
        return Ok(v);
    }
    let _building = gate.lock();
    if let Some(v) = cell.get() {
        return Ok(v);
    }
    let v = make()?;
    Ok(cell.get_or_init(|| v))
}

/// Slots of [`build_keyed`]: one per key, locked while its value is built.
pub(crate) type KeyedSlots<V> = parking_lot::Mutex<std::collections::HashMap<String, std::sync::Arc<parking_lot::Mutex<Option<V>>>>>;

/// Like [`build_once`], per key: one caller builds the value of a key while other callers of the
/// same key wait; different keys build side by side. A failed build leaves the slot empty.
pub(crate) fn build_keyed<V: Clone>(slots: &KeyedSlots<V>, key: &str, make: impl FnOnce() -> crate::content::Result<V>) -> crate::content::Result<V> {
    let slot = slots.lock().entry(key.to_string()).or_default().clone();
    let mut value = slot.lock();
    if let Some(v) = value.as_ref() {
        return Ok(v.clone());
    }
    let v = make()?;
    *value = Some(v.clone());
    Ok(v)
}

/// Commands a window that is not a workspace window (`main`, `win-<n>`) may call, by label. The
/// quick-lookup popup reads through the bounded `quick_*` commands and copies protected verses
/// through the guard (`share_protected`); the presentation window only exchanges events.
/// Everything else is rejected in [`handler`] before it runs (PLAN §9).
pub const WINDOW_COMMANDS: &[(&str, &[&str])] = &[
    (crate::quick::POPUP_LABEL, &["quick_lookup", "quick_model", "quick_hide", "quick_open", "share_protected", "log_write"]),
    (slides::PRESENT_LABEL, &[]),
    // The teleprompter on a second screen (FEATURES A5): events only, like the presentation window.
    (prompter::PROMPTER_LABEL, &[]),
    // The Live Studio (livestream PLAN §3 no. 7): its own commands, bounded Bible reads (one
    // chapter per call, every edition is free) and the guarded work quote; nothing else.
    (
        crate::live::WINDOW_LABEL,
        &[
            "live_take_cue",
            // Why the session ended while the page reloaded (`live::watchdog`).
            "live_take_ended",
            "live_settings",
            "live_settings_set",
            "live_key_set",
            "live_key_delete",
            "live_start",
            "live_push",
            "live_stop",
            "live_status",
            "live_quote",
            "live_close",
            "list_versions",
            "get_chapter",
            // Native close confirmation while on air; write-only, rate-limited app log.
            "confirm_dialog",
            "log_write",
            // Session log after Stop (A4): save and name the session, verse list from it, and the
            // bounded duplicate-passage check (references and titles only, never text).
            "preaching_save",
            "preaching_update",
            "preaching_verse_list",
            "preaching_earlier",
            // Saved shows and the media library (package C): ids and metadata only; files are
            // picked in a dialog Rust opens and read through the `livemedia:` protocol.
            "live_show_list",
            "live_show_load",
            "live_show_save",
            "live_show_rename",
            "live_show_delete",
            "live_media_list",
            "live_media_import",
            "live_media_delete",
            // Studio content on air (PLAN §13.3, package S1): unacknowledged messages, its state
            // relayed to the workspace (labels only), and the user's own saved decks
            // (`sanitize_deck` keeps quote text out of them).
            "live_take_pending",
            "live_publish",
            "slides_list",
            "slides_load",
            // Recording of the program (package K): the folder is chosen in a dialog Rust opens;
            // finished files are revealed by id, never by a path from the window.
            "live_record_info",
            "live_record_folder_pick",
            "live_record_folder_reset",
            "live_record_start",
            "live_record_stop",
            "live_record_pause",
            "live_record_status",
            "live_record_reveal",
            // Closing and quitting while a session runs: the page's answer to a close request
            // (else it counts as hung) and its last batches handed over before the app quits.
            "live_close_ack",
            "live_quit_ready",
            // Global hotkeys (package L): registered for the window, unregistered when it closes.
            "live_hotkeys_set",
            // A show as a file (package N): the paths come from the dialogs Rust opens.
            "live_show_export",
            "live_show_import",
            // A dispute dossier on air (owner decision O9, package S4): index fields and a short
            // excerpt of the answer through the guard.
            "live_dossier",
            // The stats dock (package P): the computer's CPU load, a number only.
            "live_cpu",
        ],
    ),
];

/// Whether the window `label` may call the app command `command`. Workspace windows may call every
/// command; other windows only those in [`WINDOW_COMMANDS`]; unknown windows nothing.
pub fn command_allowed(label: &str, command: &str) -> bool {
    if crate::windows::is_workspace_label(label) {
        return true;
    }
    WINDOW_COMMANDS.iter().any(|(l, cmds)| *l == label && cmds.contains(&command))
}

/// The app's command handler. Capabilities (`capabilities/*.json`) only govern core and plugin
/// commands; app commands are checked here, per window label, before they run.
/// Plain commands on `user.db` go to the user-db lane (`userlane`), in the order they arrive,
/// so a store held by background work never blocks the main thread.
pub fn handler() -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    let commands = std::sync::Arc::new(all_commands());
    move |invoke: tauri::ipc::Invoke| {
        let label = invoke.message.webview_ref().label().to_string();
        if !command_allowed(&label, invoke.message.command()) {
            let msg = format!("command {} is not allowed in window {label}", invoke.message.command());
            invoke.resolver.reject(msg);
            return true;
        }
        if userlane::routes(invoke.message.command()) {
            let commands = commands.clone();
            userlane::run(move || {
                dispatch(&*commands, invoke);
            });
            return true;
        }
        dispatch(&*commands, invoke)
    }
}

/// The answer a window gets when its command panicked.
pub const PANIC_ERROR: &str = "[internal] command failed";

/// Runs one command. A panic rejects the window's call instead of dropping the resolver, which
/// would leave the `invoke()` promise pending forever (Tauri's resolver does not answer on drop):
/// spinners, editors waiting on a load and autosave chains would hang. Answering twice is a
/// no-op, so a command that responded before it panicked keeps its answer.
fn dispatch(commands: &(dyn Fn(tauri::ipc::Invoke) -> bool + Send + Sync), invoke: tauri::ipc::Invoke) -> bool {
    let resolver = invoke.resolver.clone();
    let command = invoke.message.command().to_string();
    guarded(
        || commands(invoke),
        move || {
            log::error!("command {command} panicked; the call is rejected");
            resolver.reject(PANIC_ERROR);
        },
    )
    .unwrap_or(true)
}

/// Runs `f`; on a panic runs `on_panic` and returns `None` (the panic hook has recorded it).
fn guarded<R>(f: impl FnOnce() -> R, on_panic: impl FnOnce()) -> Option<R> {
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)) {
        Ok(r) => Some(r),
        Err(_) => {
            on_panic();
            None
        }
    }
}

fn all_commands() -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    tauri::generate_handler![
        bible::content_status,
        modules::modules_list,
        modules::modules_pick_files,
        modules::modules_pick_folder,
        modules::modules_stage,
        modules::modules_commit,
        modules::modules_discard,
        modules::modules_set_enabled,
        modules::modules_rename,
        modules::modules_delete,
        modules::modules_reorder,
        // Module catalogue (ADR 0007): refresh and download only on the user's click
        catalog::catalog_list,
        catalog::catalog_refresh,
        catalog::catalog_download,
        modules::module_commentary_verse,
        modules::module_commentary_chapter,
        modules::module_commentary_marks,
        modules::module_dict_search,
        modules::module_dict_entry,
        modules::module_dict_strong,
        modules::module_dict_lookup,
        modules::module_xrefs,
        modules::module_devotions,
        modules::module_book_toc,
        modules::module_book_section,
        modules::module_search,
        bible::list_versions,
        bible::list_books,
        bible::get_chapter,
        bible::get_strong,
        bible::get_src_words,
        lexica::open_lexica, lexica::open_lexicon_entry, lexica::open_lexica_search, lexica::open_data_licenses,
        // Study views over the open data package (V040 features 7–10).
        openviews::study_links, openviews::atlas_map, openviews::atlas_socinian, openviews::atlas_place, openviews::atlas_places_at,
        openviews::harmony_sections, openviews::ot_quotes, openviews::nave_search, openviews::nave_topic, openviews::nave_topics_at,
        search::search_bible,
        search::search_strong,
        search::search_strong_entries,
        search::search_works,
        search::search_work_facets,
        search::search_all,
        share::share_protected,
        share::share_write_png,
        share::share_save_svg,
        speech::speech_charge,
        cite::cite_work_quote,
        cite::errata_context,
        cite::cite_save_file,
        approved::save_target,
        approved::save_text_file,
        cite::errata_open_mail,
        clipboard::clipboard_write,
        confirm::confirm_dialog,
        library::list_works,
        library::get_work_toc,
        library::get_work_section,
        library::get_work_ref_index,
        guide::guide_ref_langs,
        guide::guide_work_refs,
        guide::passage_text,
        guide::guide_cross_refs,
        guide::guide_keywords,
        guide::guide_original,
        guide::guide_outline,
        user::user_status, user::user_highlights_bible, user::user_highlights_work, user::user_add_highlight,
        user::user_update_highlight, user::user_delete_highlight, user::user_notes_bible, user::user_notes_work,
        user::user_get_note, user::user_add_note, user::user_update_note, user::user_delete_note,
        user::user_list_documents, user::user_get_document, user::user_create_document, user::user_update_document,
        user::user_delete_document, user::user_search_notes, user::user_list_tags, user::user_rename_tag,
        user::user_delete_tag, user::user_list_collections, user::user_create_collection, user::user_create_collection_with_items, user::user_update_collection,
        user::user_delete_collection, user::user_reorder_collections, user::user_collection_items,
        user::user_add_collection_item, user::user_update_collection_item, user::user_remove_collection_item,
        user::user_reorder_collection_items, user::user_list_bookmarks, user::user_add_bookmark,
        user::user_delete_bookmark, user::user_list_history, user::user_add_history, user::user_clear_history,
        user::user_resolve_quotes, user::user_export_backup, user::user_pick_backup, user::user_import_backup,
        user::user_plans, user::user_plan_start, user::user_plan_set_active, user::user_plan_mark, user::user_plan_remove,
        user::user_move_document, user::user_list_folders, user::user_create_folder, user::user_rename_folder,
        user::user_delete_folder, user::user_export_quotes, user::user_save_markdown,
        // F2: highlights overview and colour names
        highlights::highlights_list, highlights::highlights_counts, highlights::highlight_labels,
        highlights::highlight_label_set, highlights::highlights_recolor, highlights::highlights_delete,
        // Full backup / move to a new computer (F19).
        fullbackup::backup_plan, fullbackup::backup_targets, fullbackup::backup_export_full, fullbackup::backup_cancel,
        fullbackup::backup_pick_restore, fullbackup::backup_preview, fullbackup::backup_restore, fullbackup::backup_reload_all,
        quitsave::app_quit_ready,
        quitsave::app_quit_hold,
        quitsave::app_quit_cancel,
        fullbackup::backup_auto_get, fullbackup::backup_auto_set, fullbackup::backup_auto_pick_folder, fullbackup::backup_auto_tick,
        fullbackup::backup_auto_run_now,
        sync::sync_status, sync::sync_targets, sync::sync_pick_folder, sync::sync_pick_file, sync::sync_inspect,
        sync::sync_create, sync::sync_join, sync::sync_unlink, sync::sync_now, sync::sync_pause, sync::sync_rename_device,
        sync::sync_devices, sync::sync_forget_device, sync::sync_set_place, sync::sync_place_offer, sync::sync_prefs, sync::sync_put_prefs, sync::sync_resolve_held, sync::sync_resolve_deletes, sync::sync_conflicts,
        sync::sync_conflict_dismiss, sync::sync_repair, sync::sync_start_over, sync::sync_set_passphrase, sync::sync_phone_link,
        sync_history::sync_history_list, sync_history::sync_history_restore, crash::crash_previous, crash::crash_dismiss, crash::crash_report, crate::mcp::app::mcp_access, crate::mcp::app::mcp_set_access,
        study::study_sources,
        instant::instant_word,
        reader::reader_chapter, reader::reader_interlinear, reader::reader_parallel, reader::reader_compare, reader::reader_crossrefs,
        // Multilingual passage lookup (F11)
        lookup::lookup_book_names, lookup::lookup_verses,
        slides::slides_list,
        slides::slides_load,
        slides::slides_save,
        slides::slides_delete,
        slides::slides_quotes,
        slides::slides_headings,
        slides::slides_monitors,
        slides::slides_present_open,
        slides::slides_present_close,
        prompter::prompter_open,
        prompter::prompter_close,
        live::live_open,
        live::live_take_cue,
        live::live_take_ended,
        live::live_settings,
        live::live_settings_set,
        live::live_key_set,
        live::live_key_delete,
        live::live_start,
        live::live_push,
        live::live_stop,
        live::live_close,
        live::live_status,
        live::live_quote,
        live::live_dossier,
        live_show::live_show_list,
        live_show::live_show_load,
        live_show::live_show_save,
        live_show::live_show_rename,
        live_show::live_show_export,
        live_show::live_show_import,
        live_show::live_show_delete,
        live_show::live_media_list,
        live_show::live_media_import,
        live_show::live_media_delete,
        live_record::live_record_info,
        live_record::live_record_folder_pick,
        live_record::live_record_folder_reset,
        live_record::live_record_start,
        live_record::live_record_stop,
        live_record::live_record_pause,
        live_record::live_record_status,
        live_record::live_record_reveal,
        live::live_close_ack,
        live::live_quit_ready,
        live_hotkeys::live_hotkeys_set,
        live_stats::live_cpu,
        slides::slides_export_target,
        slides::slides_export_write,
        slides::slides_export_pdf,
        slides::slides_quote_windows,
        today::today,
        crate::menu::menu_update,
        crate::menu::menu_open_link,
        // App log and problem reports (V031 P1/P2)
        applog::log_entries,
        applog::log_write,
        applog::log_clear,
        applog::log_open_folder,
        applog::log_copy,
        applog::log_report_issue,
        wordstudy::lexicon_entry,
        wordstudy::word_study,
        wordlist::word_list,
        wordstudy::word_concordance,
        wordstudy::word_sense_counts,
        wordstudy::word_works,
        wordstudy::chart::word_chart,
        // F12 translation variants: reverse view, verse list, related words, Septuagint
        wordstudy::variants::word_variant_sources,
        wordstudy::variants::word_variant_verses,
        wordstudy::variants::word_related,
        wordstudy::variants::word_septuagint,
        pdf::pdf_render,
        pdf::pdf_save,
        pdf::pdf_open,
        rntedition::rnt_edition_info,
        rntedition::rnt_edition_export,
        rntedition::rnt_edition_cancel,
        context::context_for_verse,
        context::context_passages,
        context::context_heat,
        timeline::verse_timeline,
        locate::locate_works,
        textcrit::witness_books, textcrit::witness_verses, textcrit::witness_chapter, textcrit::witness_marks,
        textcrit::construction_run,
        // Grammar search (0.4.0, V040-ACCORDANCE #1)
        grammar::grammar_search, grammar::grammar_facets, grammar::grammar_paradigm,
        // Grammar filters of the reader: hits of one chapter
        grammar::grammar_chapter_hits,
        hits::search_hit_analysis,
        // Visual filters: source words for morphology colouring (V030 F9)
        visual_filters::vf_source_words,
        entity::entity_word,
        entity::entity_work,
        entity::entity_author,
        entity::entity_book,
        entity::explore_books,
        entity::explore_intertext,
        entity::explore_ot_nt,
        entity::explore_pair_verses,
        fingerprint::author_fingerprint,
        fingerprint::author_compare,
        fingerprint::author_passage_works,
        semantic::concept_search,
        semantic::similar_verses,
        semantic::spelling_suggest,
        semantic::cited_answer,
        echoes::work_echoes,
        echoes::text_echoes,
        mcp::mcp_status,
        mcp::mcp_set,
        mcp::mcp_log,
        mcp::mcp_clear_log,
        mcp::mcp_install_claude_desktop,
        windows::window_start,
        windows::window_save_layout,
        windows::window_new,
        windows::window_send_panels,
        windows::window_drop_target,
        windows::window_merge_all,
        windows::window_list,
        windows::window_focus,
        windows::window_set_title,
        windows::app_quit,
        windows::session_update,
        windows::session_list,
        windows::session_open,
        windows::session_rename,
        windows::session_delete,
        quick::quick_lookup, quick::quick_model, quick::quick_hide, quick::quick_open, quick::quick_show,
        quick::quick_take_pending, quick::quick_tray_update, quick::quick_status, quick::quick_set,
        // Deep links and study packs (N45, N53)
        crate::deeplink::deeplink_take,
        pack::pack_catalog,
        pack::pack_export,
        pack::pack_preview,
        pack::pack_import,
        pack::pack_cancel,
        pack::user_document_uid,
        pack::user_document_by_uid,
        // Links between documents and the Markdown mirror (V040 §1–2)
        notelinks::links_backlinks, notelinks::links_for_passage, notelinks::links_targets, notelinks::links_resolve_title,
        notelinks::mirror_get, notelinks::mirror_set, notelinks::mirror_pick_folder, notelinks::mirror_run_now, notelinks::mirror_open_folder,
        perf::perf_mark,
        dossier::dossier_status, dossier::dossier_get, dossier::dossier_passages, dossier::rebuttal_build, dossier::dossier_embeds, dossier::check::dossier_check,
        user::user_drill_cards, user::user_drill_save, user::user_drill_reset,
        audit::audit_pick, audit::audit_scan, audit::audit_scan_text, audit::audit_export,
        // Undo/redo timeline (V030-PLAN §4)
        undo::undo_state, undo::undo_step, undo::redo_step, undo::undo_list, undo::undo_jump,
        undo::undo_record_ui, undo::undo_mark, undo::undo_record_info, undo::undo_clear, undo::undo_skip, undo::undo_seal, undo::undo_entry,
        // U2: window closes that are not undo steps (panels moved elsewhere)
        windows::window_close_quiet,
        // Imported modules: index, outline, search, references (F18)
        modindex::modules_index_start, modindex::modules_index_cancel, modindex::modules_index_status, modindex::modules_index_one,
        modindex::modules_outline, modindex::modules_search_all, modindex::modules_concordance, modindex::modules_cited_in,
        // Custom reading plans (V030-PLAN F7)
        plans::custom_plans_list, plans::custom_plans_create, plans::custom_plans_update, plans::custom_plans_delete,
        // Personal books (F13)
        personal::books_list, personal::books_meta, personal::books_pick, personal::books_pick_many, personal::books_create, personal::books_from_clipboard,
        personal::books_update, personal::books_set_meta, personal::books_delete,
        // Program updates from GitHub releases (V030-PLAN §14)
        updates::update_check, updates::update_download, updates::update_install, updates::update_flushed, updates::update_restart, updates::update_open_page, updates::update_mode,
        // Bookmarks with categories and visited places (V030-PLAN F1)
        bookmarks::bookmarks_list, bookmarks::bookmarks_menu, bookmarks::bookmark_add_to, bookmarks::bookmark_update, bookmarks::bookmarks_move,
        bookmarks::bookmarks_reorder, bookmarks::bookmarks_delete, bookmarks::bookmark_categories,
        bookmarks::bookmark_category_create, bookmarks::bookmark_category_rename, bookmarks::bookmark_category_recolor,
        bookmarks::bookmark_category_delete, bookmarks::bookmark_category_reorder,
        bookmarks::history_list, bookmarks::history_delete,
        // Prayer list (V030 F6; private; MCP: add_prayer_item and my_lists, behind the user's MCP switches)
        prayer::prayer_lists, prayer::prayer_list_create, prayer::prayer_list_rename, prayer::prayer_list_delete,
        prayer::prayer_lists_reorder, prayer::prayer_items, prayer::prayer_item_create, prayer::prayer_item_update,
        prayer::prayer_item_status, prayer::prayer_item_delete, prayer::prayer_items_reorder, prayer::prayer_today, prayer::prayer_log,
        // Preaching log and stream/presentation session log (N20, A4; private; MCP: preaching_log, add_preaching_log_entry, behind the switches)
        preaching::preaching_list, preaching::preaching_get, preaching::preaching_save, preaching::preaching_update,
        preaching::preaching_delete, preaching::preaching_verse_list, preaching::preaching_earlier,
        // Own topic paths (A7; private; MCP: topic_paths, create_topic_path, add_topic_path_station, behind the switches;
        // share files only via system dialogs)
        topicpaths::topicpath_list, topicpaths::topicpath_get, topicpaths::topicpath_create, topicpaths::topicpath_update,
        topicpaths::topicpath_delete, topicpaths::topicpath_station_add, topicpaths::topicpath_station_update,
        topicpaths::topicpath_station_delete, topicpaths::topicpath_reorder, topicpaths::topicpath_export, topicpaths::topicpath_import,
        // Own cross references and chains (A1; private, local; MCP: own_cross_references, chain, create/delete_cross_reference,
        // behind the switches; chain files only via system dialogs)
        crosslinks::crosslink_at, crosslinks::crosslink_get, crosslinks::crosslink_create, crosslinks::crosslink_update,
        crosslinks::crosslink_delete, crosslinks::chain_list, crosslinks::chain_get, crosslinks::chain_at, crosslinks::chain_create,
        crosslinks::chain_update, crosslinks::chain_delete, crosslinks::chain_member_add, crosslinks::chain_member_update,
        crosslinks::chain_member_delete, crosslinks::chain_reorder, crosslinks::chain_export, crosslinks::chain_import,
        // Sermon editor depth (L64): illustration library (private, local; MCP: illustrations, create_illustration, behind the switches)
        // and the word counts of the speaking-time estimate (numbers only, never text)
        sermon::illustration_search, sermon::illustration_get, sermon::illustration_by_uids, sermon::illustration_create,
        sermon::illustration_update, sermon::illustration_delete, sermon::illustration_tags, sermon::illustration_uses,
        sermon::sermon_passage_words,
        // Vocabulary and parsing trainer (N13; free lexicon and tagged-text data, bounded; progress local)
        trainer::trainer_deck_words, trainer::trainer_parse_items, trainer::trainer_state, trainer::trainer_deck_save,
        trainer::trainer_deck_delete, trainer::trainer_card_save, trainer::trainer_parse_record, trainer::trainer_goal_set,
        trainer::trainer_reset, trainer::trainer_lookup_add,
        // Verse list notes, headings and smart lists (B5; local, not synced)
        lists::list_item_note, lists::list_headings, lists::list_heading_add, lists::list_heading_rename, lists::list_heading_delete,
        lists::list_entries, lists::list_entries_reorder, lists::smart_lists, lists::smart_list_create, lists::smart_list_update,
        lists::smart_list_delete, lists::smart_list_freeze, lists::smart_rule_items,
        // Bible quizzes (N25/A9): private, local; MCP: quizzes, create_quiz_draft, behind the switches; drafts from free editions only
        quiz::quiz_list, quiz::quiz_get, quiz::quiz_create, quiz::quiz_update, quiz::quiz_delete, quiz::quiz_generate,
        // Reading progress and coverage (A2): local, not synced (the phone's records are imported on request)
        reading::reading_coverage, reading::reading_mark, reading::reading_unmark, reading::reading_auto, reading::reading_section_auto,
        reading::reading_work_unmark, reading::reading_count_plans, reading::reading_reset,
        // Memory verses (V030-PLAN F5)
        memory::memory_list, memory::memory_due, memory::memory_add, memory::memory_remove, memory::memory_grade, memory::memory_reset,
        // Saved searches (V030 F10)
        searches::saved_searches, searches::saved_search_create, searches::saved_search_rename, searches::saved_search_delete,
        searches::search_ranges, searches::search_range_create, searches::search_range_update, searches::search_range_delete,
        // Book builder (V030 F17)
        bookbuilder::book_projects, bookbuilder::book_project_create, bookbuilder::book_project_update,
        bookbuilder::book_project_delete, bookbuilder::book_blocks, bookbuilder::book_blocks_add, bookbuilder::book_block_update,
        bookbuilder::book_block_delete, bookbuilder::book_blocks_reorder, bookbuilder::book_render, bookbuilder::book_save_pdf,
        bookbuilder::book_open_pdf, bookbuilder::book_save_markdown, bookbuilder::book_library_file,
        // Screenshot mode (debug builds with SOZZINI_SHOTS only; they refuse otherwise)
        crate::shots::shots_script, crate::shots::shots_log, crate::shots::shots_quit, crate::shots::shots_present,
        crate::shots::shots_quick, crate::shots::shots_capture,
        // Studio content on air (livestream PLAN §13.3, package S1): workspace → Live messages,
        // Live → workspace state, pictures into the media library; guard counters (debug only).
        live_bridge::live_send, live_bridge::live_take_pending, live_bridge::live_publish, live_bridge::live_state,
        live_bridge::live_media_put, live_bridge::qa_guard_units,
        // App Sandbox of the Mac App Store edition (docs/STORES.md)
        sandbox::sandbox_status,
        // 1.0.0 features
        // Audiobooks (ADR 0011, AB1): import, library, covers, bookmarks, catalogue
        audiobooks::audiobooks_pick_files, audiobooks::audiobooks_pick_folder, audiobooks::audiobooks_stage,
        audiobooks::audiobooks_staged_cover, audiobooks::audiobooks_commit, audiobooks::audiobooks_discard,
        audiobooks::audiobooks_list, audiobooks::audiobook_get, audiobooks::audiobook_delete, audiobooks::audiobook_cover,
        audiobooks::audiobook_bookmarks, audiobooks::audiobook_bookmark_add, audiobooks::audiobook_bookmark_note,
        audiobooks::audiobook_bookmark_delete, audiobooks::audiobooks_catalog, audiobooks::audiobooks_listening_stats,
        audiobooks::audiobook_offers, audiobooks::audiobook_offer_decline,
        // Audiobook player (AB2)
        audiobooks::audiobook_play, audiobooks::audiobook_pause, audiobooks::audiobook_toggle, audiobooks::audiobook_seek,
        audiobooks::audiobook_skip, audiobooks::audiobook_chapter, audiobooks::audiobook_chapter_step, audiobooks::audiobook_rate,
        audiobooks::audiobook_sleep, audiobooks::audiobook_stop, audiobooks::audiobook_player_state, audiobooks::audiobook_debug,
        // Audiobook shop links and the Downloads watch (AB5)
        audiobooks::audiobooks_shop, audiobooks::audiobooks_shop_open, audiobooks::audiobooks_watch_state,
        audiobooks::audiobooks_watch_set, audiobooks::audiobooks_watch_offer, audiobooks::audiobooks_watch_take,
        // Reading plans of Socinus Bible through sync, read-only (PH2, sync format §7.10)
        plans::custom_plans_app_list,
        // Privacy policy link of the About section (Apple 5.1.1(i))
        about::about_open_privacy,
        // Workspace templates (PT2): import a template file
        templates::template_pick,
    ]
}

#[cfg(test)]
mod tests_release_study;

#[cfg(test)]
mod tests {
    use super::*;

    /// A panicking command is answered (`on_panic` rejects it) and the caller goes on; a command
    /// that returns keeps its result and never sees `on_panic`.
    #[test]
    fn a_panicking_command_is_answered() {
        let mut answered = false;
        let r: Option<bool> = guarded(|| panic!("bad index"), || answered = true);
        assert_eq!(r, None);
        assert!(answered, "the panic left the call without an answer");

        let mut answered = false;
        assert_eq!(guarded(|| false, || answered = true), Some(false));
        assert!(!answered);
    }

    /// Both paths of `handler()` (main thread and user-db lane) go through `dispatch`, so no
    /// command can panic past the resolver.
    #[test]
    fn every_dispatch_path_is_guarded() {
        let source = include_str!("mod.rs");
        let body = &source[source.find("pub fn handler()").unwrap()..source.find("pub const PANIC_ERROR").unwrap()];
        assert_eq!(body.matches("dispatch(&*commands, invoke)").count(), 2, "{body}");
        assert!(!body.contains("commands(invoke)\n"), "a path calls the commands unguarded");
    }

    /// Every command named in the allowlist is one `handler()` registers (a typo would silently
    /// lock the popup out).
    #[test]
    fn allowlisted_commands_are_registered() {
        let source = include_str!("mod.rs");
        let registered = &source[source.find("generate_handler![").unwrap()..];
        for (_, cmds) in WINDOW_COMMANDS {
            for c in *cmds {
                assert!(registered.contains(&format!("::{c},")) || registered.contains(&format!("::{c}\n")), "{c}");
            }
        }
    }

    #[test]
    fn only_workspace_windows_call_everything() {
        for label in ["main", "win-2", "win-17"] {
            assert!(command_allowed(label, "get_chapter"));
            assert!(command_allowed(label, "user_export_backup"));
        }
        // The popup: its own bounded commands and the guarded copy, nothing else.
        for c in ["quick_lookup", "quick_model", "quick_hide", "quick_open", "share_protected"] {
            assert!(command_allowed("quick", c), "{c}");
        }
        for c in ["get_chapter", "get_work_section", "dossier_get", "clipboard_write", "user_export_backup", "quick_set", "audit_scan", "share_save_svg", "speech_charge"] {
            assert!(!command_allowed("quick", c), "{c}");
        }
        // The presentation window, the progress window of the backup on quit and unknown windows:
        // no app commands at all.
        for label in ["present", crate::commands::fullbackup::QUIT_WINDOW, "backup-quit", "popup", "main2", "win-x", ""] {
            for c in ["get_chapter", "slides_load", "quick_lookup", "share_protected", "backup_restore", "backup_export_full", "backup_auto_set"] {
                assert!(!command_allowed(label, c), "{label} {c}");
            }
        }
    }

    /// The Live Studio: its `live_*` commands, one-chapter Bible reads and the guarded quote; no
    /// work sections, user data, files or other windows' commands. Other windows cannot push
    /// stream data or touch stream keys (workspace windows only open it and send verses).
    #[test]
    fn live_window_has_its_own_allowlist() {
        for c in ["live_take_cue", "live_take_ended", "live_settings", "live_settings_set", "live_key_set", "live_key_delete", "live_start", "live_push", "live_stop", "live_status", "live_quote", "live_close", "list_versions", "get_chapter", "confirm_dialog", "log_write", "preaching_save", "preaching_update", "preaching_verse_list", "preaching_earlier", "live_show_list", "live_show_load", "live_show_save", "live_show_rename", "live_show_delete", "live_media_list", "live_media_import", "live_media_delete", "live_record_info", "live_record_folder_pick", "live_record_folder_reset", "live_record_start", "live_record_stop", "live_record_pause", "live_record_status", "live_record_reveal", "live_close_ack", "live_quit_ready", "live_hotkeys_set", "live_show_export", "live_show_import", "live_dossier", "live_cpu"] {
            assert!(command_allowed("live", c), "{c}");
        }
        // The session log: its own save/edit/list commands only; no listing, reading or deleting
        // of the log, and no general user-data writes.
        for c in ["get_work_section", "share_protected", "slides_quotes", "user_export_backup", "clipboard_write", "quick_lookup", "live_open", "dossier_get", "speech_charge", "preaching_list", "preaching_get", "preaching_delete", "user_create_collection_with_items"] {
            assert!(!command_allowed("live", c), "{c}");
        }
        for label in ["present", "quick", "backup-quit", "Live", "live2", ""] {
            for c in ["live_push", "live_key_set", "live_start", "live_quote", "live_dossier", "live_record_start", "live_record_reveal", "live_close_ack", "live_quit_ready"] {
                assert!(!command_allowed(label, c), "{label} {c}");
            }
        }
        assert!(command_allowed("main", "live_open") && command_allowed("win-3", "live_open"));
    }

    #[test]
    fn build_once_builds_once_under_concurrent_first_calls() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        static CELL: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
        static GATE: parking_lot::Mutex<()> = parking_lot::Mutex::new(());
        static BUILDS: AtomicUsize = AtomicUsize::new(0);
        static FAILED: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
        // A failed build is not kept.
        assert!(build_once(&FAILED, &GATE, || Err(crate::content::ContentError::Other("x".into()))).is_err());
        assert_eq!(*build_once(&FAILED, &GATE, || Ok(7)).unwrap(), 7);
        let threads: Vec<_> = (0..8)
            .map(|_| {
                std::thread::spawn(|| {
                    *build_once(&CELL, &GATE, || {
                        BUILDS.fetch_add(1, Ordering::SeqCst);
                        std::thread::sleep(std::time::Duration::from_millis(30));
                        Ok(42)
                    })
                    .unwrap()
                })
            })
            .collect();
        assert!(threads.into_iter().all(|t| t.join().unwrap() == 42));
        assert_eq!(BUILDS.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn build_keyed_builds_each_key_once() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;
        let slots: Arc<KeyedSlots<Arc<String>>> = Arc::new(parking_lot::Mutex::new(std::collections::HashMap::new()));
        let builds = Arc::new(AtomicUsize::new(0));
        assert!(build_keyed(&slots, "de", || Err(crate::content::ContentError::Other("x".into()))).is_err());
        let threads: Vec<_> = (0..12)
            .map(|i| {
                let (slots, builds) = (slots.clone(), builds.clone());
                std::thread::spawn(move || {
                    let key = if i % 2 == 0 { "de" } else { "en" };
                    build_keyed(&slots, key, || {
                        builds.fetch_add(1, Ordering::SeqCst);
                        std::thread::sleep(std::time::Duration::from_millis(30));
                        Ok(Arc::new(key.to_string()))
                    })
                    .unwrap()
                })
            })
            .collect();
        for (i, t) in threads.into_iter().enumerate() {
            assert_eq!(t.join().unwrap().as_str(), if i % 2 == 0 { "de" } else { "en" });
        }
        assert_eq!(builds.load(Ordering::SeqCst), 2);
    }

    /// Bodies of the `async` commands in a command source file (from the `fn` line to the first
    /// line that closes it at column 0).
    fn async_command_bodies(source: &str) -> Vec<(String, String)> {
        let lines: Vec<&str> = source.lines().collect();
        let mut out = Vec::new();
        for (i, line) in lines.iter().enumerate() {
            let t = line.trim_start();
            let is_async = t.starts_with("pub async fn ") || t.starts_with("pub(crate) async fn ") || t.starts_with("async fn ");
            if !is_async || !lines[i.saturating_sub(4)..i].iter().any(|l| l.contains("#[tauri::command")) {
                continue;
            }
            let name = t.split("fn ").nth(1).and_then(|r| r.split(['(', '<']).next()).unwrap_or("").to_string();
            let end = lines[i..].iter().position(|l| *l == "}").map_or(lines.len(), |p| i + p + 1);
            out.push((name, lines[i..end].join("\n")));
        }
        out
    }

    /// An `async` command runs on a tokio worker that every other async command awaits on: content
    /// queries go to the blocking pool (`blocking`), and nothing waits on a blocking channel there
    /// (`quick_lookup` and the search commands once ran full-edition searches on the worker).
    #[test]
    fn async_commands_keep_blocking_work_off_the_async_workers() {
        fn files(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
            for e in std::fs::read_dir(dir).unwrap().flatten() {
                let p = e.path();
                if p.is_dir() {
                    files(&p, out);
                } else if p.extension().is_some_and(|x| x == "rs") {
                    out.push(p);
                }
            }
        }
        let mut paths = Vec::new();
        files(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/commands"), &mut paths);
        let mut offenders = Vec::new();
        let mut checked = 0;
        for p in paths {
            let source = std::fs::read_to_string(&p).unwrap();
            for (name, body) in async_command_bodies(&source) {
                checked += 1;
                let offloaded = body.contains("blocking(") || body.contains("spawn_blocking") || body.contains("async_runtime::spawn");
                if body.contains("store()") && !offloaded {
                    offenders.push(format!("{name}: content store used on the async worker"));
                }
                if body.lines().any(|l| l.contains(".recv()") && !l.contains(".recv().await")) {
                    offenders.push(format!("{name}: blocking recv() on the async worker"));
                }
                // The user store (`with`, `undoable`) waits for its mutex, which a sync cycle holds
                // for a while; a native dialog waits for the user. Both belong behind an offload.
                let first_offload = ["blocking(", "spawn_blocking", "async_runtime::spawn", "on_store("].iter().filter_map(|k| body.find(k)).min().unwrap_or(body.len());
                for (needle, what) in [(".with(", "user store"), ("undoable(", "user store"), ("blocking_pick", "file dialog"), ("blocking_save", "file dialog")] {
                    if body[..first_offload].contains(needle) {
                        offenders.push(format!("{name}: {what} used on the async worker ({needle})"));
                    }
                }
            }
        }
        assert!(checked > 50, "only {checked} async commands found: the scan is broken");
        assert!(offenders.is_empty(), "{offenders:#?}");
    }

    /// A plain (sync) command runs on the macOS main thread: one that takes the content store can
    /// wait there for a pool connection a long query holds and freeze every window
    /// (`open_data_licenses` once did). Every command that touches the store is `async`.
    #[test]
    fn sync_commands_never_take_the_content_store() {
        fn files(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
            for e in std::fs::read_dir(dir).unwrap().flatten() {
                let p = e.path();
                if p.is_dir() {
                    files(&p, out);
                } else if p.extension().is_some_and(|x| x == "rs") {
                    out.push(p);
                }
            }
        }
        let mut paths = Vec::new();
        files(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/commands"), &mut paths);
        let mut offenders = Vec::new();
        let mut checked = 0;
        for p in paths {
            let source = std::fs::read_to_string(&p).unwrap();
            let lines: Vec<&str> = source.lines().collect();
            for (i, line) in lines.iter().enumerate() {
                let t = line.trim_start();
                let is_sync = t.starts_with("pub fn ") || t.starts_with("pub(crate) fn ") || t.starts_with("fn ");
                if !is_sync || !lines[i.saturating_sub(4)..i].iter().any(|l| l.contains("#[tauri::command")) {
                    continue;
                }
                checked += 1;
                let end = lines[i..].iter().position(|l| *l == "}").map_or(lines.len(), |p| i + p + 1);
                if lines[i..end].iter().any(|l| l.contains("state.store()")) {
                    offenders.push(t.split('(').next().unwrap_or(t).to_string());
                }
            }
        }
        assert!(checked > 20, "only {checked} sync commands found: the scan is broken");
        assert!(offenders.is_empty(), "{offenders:#?}");
    }

    /// Commands that read and parse catalogues, open every module file, or run the export guard
    /// (its file lock is shared with the MCP process) never run on the main thread: they are
    /// `async` and hand the work to the blocking pool. (Plain user-store commands run on the
    /// user-db lane instead, see `userlane`.)
    #[test]
    fn waiting_commands_stay_off_the_main_thread() {
        let sources = [
            include_str!("catalog.rs"),
            include_str!("modindex.rs"),
            include_str!("share.rs"),
            include_str!("cite.rs"),
            include_str!("library.rs"),
        ];
        let names = [
            "catalog_list", "modules_index_start", "modules_index_one", "share_protected", "cite_work_quote", "errata_context", "get_work_section",
        ];
        let bodies: Vec<(String, String)> = sources.iter().flat_map(|s| async_command_bodies(s)).collect();
        for name in names {
            let Some((_, body)) = bodies.iter().find(|(n, _)| n == name) else { panic!("{name} is not an async command") };
            assert!(body.contains("blocking("), "{name} does not hand its work to the blocking pool");
        }
    }
}
