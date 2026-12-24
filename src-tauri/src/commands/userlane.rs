//! The user-db lane: every plain (sync) command that works on `user.db` runs on one dedicated
//! thread instead of the main thread.
//!
//! Tauri runs plain commands on the main thread, and on macOS that thread also pumps the IPC and
//! events of every window. `user.db` is one connection behind one mutex (`UserStore::with`), which
//! background work holds for longer stretches (sync merges, the stamp pass, snapshots, imports,
//! the link index). A reader scroll or an autosave that waited for that mutex on the main thread
//! froze the whole app. On the lane only user-data commands wait; windows keep drawing.
//!
//! One thread with a FIFO queue, fed from [`super::handler`] while the command is dispatched on
//! the main thread: the commands keep the order in which the windows sent them, exactly as on the
//! main thread (undo relies on it: an autosave sent before ⌘Z is written before the undo runs).
//! A panic in a command is caught so the lane keeps serving (the panic hook still records it).

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::mpsc::{channel, Sender};
use std::sync::OnceLock;

use parking_lot::Mutex;

/// Name of the lane's thread (logs, crash reports).
pub const THREAD: &str = "user-db";

/// The plain commands that take `State<UserStore>`; [`super::handler`] sends them to the lane.
/// The test `every_sync_user_store_command_runs_on_the_lane` keeps this list complete.
pub const COMMANDS: &[&str] = &[
    // bookbuilder.rs
    "book_projects", "book_project_create", "book_project_update", "book_project_delete", "book_blocks",
    "book_blocks_add", "book_block_update", "book_block_delete", "book_blocks_reorder",
    // bookmarks.rs
    "bookmarks_list", "bookmarks_menu", "bookmark_add_to", "bookmark_update", "bookmarks_move", "bookmarks_reorder",
    "bookmarks_delete", "bookmark_categories", "bookmark_category_create", "bookmark_category_rename",
    "bookmark_category_recolor", "bookmark_category_delete", "bookmark_category_reorder", "history_list",
    "history_delete",
    // highlights.rs
    "highlight_labels", "highlight_label_set", "highlights_recolor", "highlights_delete",
    // memory.rs
    "memory_list", "memory_due", "memory_add", "memory_remove", "memory_grade", "memory_reset",
    // pack.rs
    "pack_catalog", "user_document_uid", "user_document_by_uid",
    // plans.rs
    "custom_plans_list", "custom_plans_create", "custom_plans_update", "custom_plans_delete", "custom_plans_app_list",
    // prayer.rs
    "prayer_lists", "prayer_list_create", "prayer_list_rename", "prayer_list_delete", "prayer_lists_reorder",
    "prayer_items", "prayer_item_create", "prayer_item_update", "prayer_item_status", "prayer_item_delete",
    "prayer_items_reorder", "prayer_today", "prayer_log",
    // sync.rs
    "sync_conflicts", "sync_conflict_dismiss",
    // undo.rs
    "undo_state", "undo_step", "redo_step", "undo_list", "undo_jump", "undo_entry", "undo_record_ui",
    "undo_mark", "undo_record_info", "undo_skip", "undo_seal", "undo_clear",
    // user.rs
    "user_status", "user_highlights_bible", "user_highlights_work", "user_add_highlight",
    "user_update_highlight", "user_delete_highlight", "user_notes_bible", "user_notes_work", "user_get_note",
    "user_add_note", "user_update_note", "user_delete_note", "user_get_document", "user_create_document",
    "user_move_document", "user_list_folders", "user_create_folder", "user_rename_folder",
    "user_delete_folder", "user_update_document", "user_delete_document", "user_list_tags", "user_rename_tag",
    "user_delete_tag", "user_list_collections", "user_create_collection", "user_create_collection_with_items",
    "user_update_collection", "user_delete_collection", "user_reorder_collections", "user_collection_items",
    "user_add_collection_item", "user_update_collection_item", "user_remove_collection_item",
    "user_reorder_collection_items", "user_list_bookmarks", "user_add_bookmark", "user_delete_bookmark",
    "user_list_history", "user_add_history", "user_clear_history", "user_plans", "user_plan_start",
    "user_plan_set_active", "user_plan_mark", "user_plan_remove", "user_drill_cards", "user_drill_save",
    "user_drill_reset",
];

/// Whether `command` runs on the lane.
pub fn routes(command: &str) -> bool {
    static SET: OnceLock<std::collections::HashSet<&'static str>> = OnceLock::new();
    SET.get_or_init(|| COMMANDS.iter().copied().collect()).contains(command)
}

type Job = Box<dyn FnOnce() + Send + 'static>;

/// A FIFO queue served by one thread, started on first use.
pub struct Lane {
    name: &'static str,
    tx: Mutex<Option<Sender<Job>>>,
}

impl Lane {
    pub const fn new(name: &'static str) -> Lane {
        Lane { name, tx: parking_lot::const_mutex(None) }
    }

    fn start(&self) -> std::io::Result<Sender<Job>> {
        let (tx, rx) = channel::<Job>();
        let name = self.name;
        std::thread::Builder::new().name(name.into()).spawn(move || {
            for job in rx {
                if catch_unwind(AssertUnwindSafe(job)).is_err() {
                    log::error!("a command on the {name} lane panicked; the lane goes on");
                }
            }
        })?;
        Ok(tx)
    }

    /// Queues `job` behind the jobs sent before it. Runs it in place only if no thread can be
    /// started (out of resources): slower, never lost.
    pub fn run(&self, job: impl FnOnce() + Send + 'static) {
        let mut job: Job = Box::new(job);
        let mut guard = self.tx.lock();
        for _ in 0..2 {
            if guard.is_none() {
                match self.start() {
                    Ok(tx) => *guard = Some(tx),
                    Err(e) => {
                        log::error!("{} lane not started: {e}", self.name);
                        break;
                    }
                }
            }
            let Some(tx) = guard.as_ref() else { break };
            match tx.send(job) {
                Ok(()) => return,
                // the thread is gone (cannot happen while it catches panics): start a new one
                Err(e) => {
                    job = e.0;
                    *guard = None;
                }
            }
        }
        drop(guard);
        job();
    }

    /// Waits until every job queued before this call has run, at most `timeout`; true when they
    /// did (or the lane never started). Quitting calls it, so queued saves are written before the
    /// process ends.
    pub fn drain(&self, timeout: std::time::Duration) -> bool {
        if self.tx.lock().is_none() {
            return true;
        }
        let (tx, rx) = channel::<()>();
        self.run(move || {
            let _ = tx.send(());
        });
        rx.recv_timeout(timeout).is_ok()
    }
}

static USER_DB: Lane = Lane::new(THREAD);

/// Runs `job` on the user-db lane.
pub fn run(job: impl FnOnce() + Send + 'static) {
    USER_DB.run(job);
}

/// Waits for the jobs queued on the user-db lane ([`Lane::drain`]).
pub fn drain(timeout: std::time::Duration) -> bool {
    USER_DB.drain(timeout)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::budget::scaled;
    use std::sync::mpsc;
    use std::time::Duration;

    /// Plain commands with `State<UserStore>` in every command source: name and file.
    fn sync_user_store_commands() -> Vec<(String, String)> {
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
        let mut out = Vec::new();
        for path in paths.into_iter().filter(|p| !p.ends_with("userlane.rs")) {
            let src = std::fs::read_to_string(&path).unwrap();
            let file = path.file_name().unwrap().to_string_lossy().to_string();
            let mut rest = src.as_str();
            while let Some(at) = rest.find("#[tauri::command") {
                rest = &rest[at..];
                let Some(fn_at) = rest.find("pub ") else { break };
                let sig_end = rest[fn_at..].find('{').map_or(rest.len(), |e| fn_at + e);
                let sig = &rest[fn_at..sig_end];
                if sig.starts_with("pub fn ") && sig.contains("UserStore") {
                    let name: String = sig["pub fn ".len()..].chars().take_while(|c| c.is_alphanumeric() || *c == '_').collect();
                    if !name.is_empty() {
                        out.push((name, file.clone()));
                    }
                }
                rest = &rest["#[tauri::command".len()..];
            }
        }
        out
    }

    /// A new plain command on `user.db` would run on the main thread again and freeze every window
    /// while a background task holds the store: it must be in [`COMMANDS`] (or be `async`).
    #[test]
    fn every_sync_user_store_command_runs_on_the_lane() {
        let found = sync_user_store_commands();
        assert!(found.len() >= 100, "the scan found only {} commands", found.len());
        for (name, file) in &found {
            assert!(routes(name), "{file}: plain command {name} takes the user store but is not routed to the user-db lane");
        }
        // and the list names nothing else (no async command, no typo)
        for name in COMMANDS {
            assert!(found.iter().any(|(n, _)| n == name), "{name} is on the lane list but is no plain user-store command");
        }
        let registered = include_str!("mod.rs");
        for name in COMMANDS {
            assert!(registered.contains(&format!("::{name},")) || registered.contains(&format!("::{name}\n")), "{name} not registered");
        }
    }

    #[test]
    fn jobs_run_in_order_off_the_calling_thread() {
        let lane = Lane::new("test-lane-order");
        let (tx, rx) = mpsc::channel();
        let caller = std::thread::current().id();
        for i in 0..200 {
            let tx = tx.clone();
            lane.run(move || {
                assert_ne!(std::thread::current().id(), caller);
                tx.send(i).unwrap();
            });
        }
        let got: Vec<i32> = (0..200).map(|_| rx.recv_timeout(scaled(Duration::from_secs(5))).unwrap()).collect();
        assert_eq!(got, (0..200).collect::<Vec<_>>());
    }

    #[test]
    fn a_panicking_job_does_not_stop_the_lane() {
        let lane = Lane::new("test-lane-panic");
        let (tx, rx) = mpsc::channel();
        lane.run(|| panic!("boom"));
        lane.run(move || tx.send(7).unwrap());
        assert_eq!(rx.recv_timeout(scaled(Duration::from_secs(5))).unwrap(), 7);
    }

    /// Quitting waits for the saves already queued (behind a long job) before the process ends.
    #[test]
    fn drain_waits_for_the_queued_jobs() {
        let lane = Lane::new("test-lane-drain");
        assert!(lane.drain(Duration::from_millis(10)), "a lane never started has nothing to wait for");
        let done = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        lane.run(|| std::thread::sleep(Duration::from_millis(200)));
        for _ in 0..5 {
            let done = done.clone();
            lane.run(move || {
                done.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            });
        }
        assert!(lane.drain(scaled(Duration::from_secs(5))));
        assert_eq!(done.load(std::sync::atomic::Ordering::SeqCst), 5, "every queued save ran before drain returned");
        // A job stuck until the test lets it go (not a sleep a slow runner could outlast).
        let (release, stuck) = mpsc::channel::<()>();
        lane.run(move || {
            let _ = stuck.recv();
        });
        assert!(!lane.drain(Duration::from_millis(50)), "bounded: a stuck job does not keep the app alive");
        drop(release);
    }

    /// A job waiting on a busy lane does not hold up the caller (the main thread in the app). The
    /// busy job waits for the test to let it go, which the test does only after `run()` returned:
    /// a `run()` that waited for the lane would leave the job to give up on its own instead.
    #[test]
    fn a_slow_job_does_not_block_the_sender() {
        let lane = Lane::new("test-lane-slow");
        let (tx, rx) = mpsc::channel();
        let (release, held) = mpsc::channel::<()>();
        let (outcome_tx, outcome) = mpsc::channel();
        lane.run(move || {
            let _ = outcome_tx.send(held.recv_timeout(scaled(Duration::from_secs(5))).is_ok());
        });
        lane.run(move || tx.send(()).unwrap());
        let _ = release.send(());
        assert!(outcome.recv_timeout(scaled(Duration::from_secs(10))).unwrap(), "run() waited for the lane");
        rx.recv_timeout(scaled(Duration::from_secs(5))).unwrap();
    }
}
