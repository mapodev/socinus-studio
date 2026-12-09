//! Undo/redo of side effects outside `user.db` (V030-PLAN §6 U2): imported modules (files in
//! `modules/`) and session windows (`sessions.json`). The commands record a [`CustomOp`] after
//! their change succeeded; [`install`] hands the journal the applier that undoes and redoes them.
//!
//! - Recording is best effort: a failed recording loses the undo entry, never the change.
//! - Window opening and closing run on the async runtime: the applier is called while the journal
//!   holds the user data connection, and building windows inside a synchronous command can
//!   deadlock (Windows).
//! - Deleted module files wait in `modules/.trash/`; [`purge_module_trash`] removes those no
//!   journal entry refers to any more (at start and after Clear History).

use std::collections::HashSet;

use rusqlite::Connection;
use tauri::{AppHandle, Emitter, Manager, Runtime};

use crate::commands::undo::UNDO_CHANGED_EVENT;
use crate::commands::user::CHANGED_EVENT;
use crate::modules::{self, ModuleRecord};
use crate::sessions::SessionRecord;
use crate::user::undo::{self, Act, CustomOp, Direction, ModuleLabel, Scope};
use crate::user::{Result, UserError, UserStore};
use crate::windows;

/// Largest custom payload (`undo_action.payload`, PLAN §3.4).
pub const MAX_PAYLOAD_BYTES: usize = 256 * 1024;

/// Installs the applier of custom entries (once, at start).
pub fn install<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    undo::set_custom_applier(Box::new(move |op, direction| apply(&app, op, direction)));
}

fn module_store() -> Result<std::sync::Arc<modules::ModuleStore>> {
    modules::global().ok_or_else(|| UserError::Unavailable("modules unavailable".into()))
}

fn module_err(e: modules::ModuleError) -> UserError {
    UserError::Invalid(e.to_string())
}

fn modules_changed<R: Runtime>(app: &AppHandle<R>) {
    let _ = app.emit(CHANGED_EVENT, serde_json::json!({ "area": "modules" }));
}

/// Undoes or redoes one custom entry.
pub fn apply<R: Runtime>(app: &AppHandle<R>, op: &CustomOp, direction: Direction) -> Result<()> {
    let undo = direction == Direction::Undo;
    match op {
        CustomOp::ModuleImport { record } | CustomOp::ModuleDelete { record } => {
            let imported = matches!(op, CustomOp::ModuleImport { .. });
            let store = module_store()?;
            // Undoing an import and redoing a delete trash the module; the other two restore it.
            if undo == imported {
                store.trash(record).map_err(module_err)?;
            } else {
                store.restore(record).map_err(module_err)?;
            }
            modules_changed(app);
        }
        CustomOp::ModuleRename { id, old, new } => {
            let label = if undo { old } else { new };
            module_store()?.rename(*id, &label.title, &label.short).map_err(module_err)?;
            modules_changed(app);
        }
        CustomOp::ModuleEnable { id, old } => {
            module_store()?.set_enabled(*id, if undo { *old } else { !*old }).map_err(module_err)?;
            modules_changed(app);
        }
        CustomOp::SessionClose { id, record } => {
            if undo {
                if let Some(record) = record {
                    windows::restore_session(app, record.clone());
                }
                if windows::session_record(app, id).is_none() {
                    return Err(UserError::NotFound);
                }
                let (app, id) = (app.clone(), id.clone());
                tauri::async_runtime::spawn(async move {
                    if let Err(e) = windows::open_session(&app, &id) {
                        log::warn!("session window not reopened: {e}");
                    }
                });
            } else {
                let (app, id) = (app.clone(), id.clone());
                tauri::async_runtime::spawn(async move {
                    windows::close_session_window(&app, &id);
                });
            }
        }
        CustomOp::SessionDelete { record } => {
            let ok = if undo { windows::restore_session(app, record.clone()) } else { windows::delete_session(app, &record.id) || windows::session_record(app, &record.id).is_none() };
            if !ok {
                return Err(UserError::Invalid("session is open or taken".into()));
            }
        }
        // F13: a book recompiled from its source, or its bibliographic data edited (imports and
        // deletes of books are the module ops above).
        CustomOp::BookUpdate { .. } | CustomOp::BookMeta { .. } => {
            modules::personal::apply(&*module_store()?, op, direction).map_err(module_err)?;
            modules_changed(app);
            let _ = app.emit(crate::commands::personal::BOOKS_CHANGED_EVENT, ());
        }
    }
    Ok(())
}

// ---- recording --------------------------------------------------------------------------------

/// Records `op` in the timeline and tells every window; logs instead of failing.
fn record<R: Runtime>(app: &AppHandle<R>, act: Act, op: CustomOp) {
    let Some(store) = app.try_state::<UserStore>() else { return };
    match store.with(|c| undo::record_custom(c, act, op)) {
        Ok(_) => {
            let _ = app.emit(UNDO_CHANGED_EVENT, ());
        }
        Err(e) => log::warn!("undo entry not recorded: {e}"),
    }
}

fn payload_fits(op: &CustomOp) -> bool {
    serde_json::to_vec(op).is_ok_and(|v| v.len() <= MAX_PAYLOAD_BYTES)
}

/// A session record small enough for the journal: without its layout if needed (then the second
/// value is true and the label says so: undo brings the session back with a fresh layout).
pub fn fit_session(mut record: SessionRecord) -> Option<(SessionRecord, bool)> {
    let fits = |r: &SessionRecord| payload_fits(&CustomOp::SessionDelete { record: r.clone() });
    if fits(&record) {
        return Some((record, false));
    }
    record.layout = None;
    fits(&record).then_some((record, true))
}

/// `key` for an unnamed session, `key-named` with arg `name` for a named one; `-nolayout` when
/// the layout was too large to keep.
fn named(key: &'static str, name: &str, no_layout: bool) -> Act {
    let suffix = if no_layout { "-nolayout" } else { "" };
    if name.trim().is_empty() {
        Act::new(format!("{key}{suffix}"))
    } else {
        Act::new(format!("{key}-named{suffix}")).arg("name", name.to_string())
    }
}

/// A module was imported (`modules_commit`).
pub fn record_module_import<R: Runtime>(app: &AppHandle<R>, record: ModuleRecord) {
    let act = Act::new("undo.module.import").arg("title", record.title.clone());
    self::record(app, act, CustomOp::ModuleImport { record });
}

/// A module was deleted (its file is in the trash).
pub fn record_module_delete<R: Runtime>(app: &AppHandle<R>, record: ModuleRecord) {
    let act = Act::new("undo.module.delete").arg("title", record.title.clone());
    self::record(app, act, CustomOp::ModuleDelete { record });
}

pub fn record_module_rename<R: Runtime>(app: &AppHandle<R>, id: i64, old: ModuleLabel, new: ModuleLabel) {
    if old == new {
        return;
    }
    let act = Act::new("undo.module.rename").arg("title", new.title.clone());
    self::record(app, act, CustomOp::ModuleRename { id, old, new });
}

pub fn record_module_enable<R: Runtime>(app: &AppHandle<R>, id: i64, title: String, old: bool, new: bool) {
    if old == new {
        return;
    }
    let act = Act::new(if new { "undo.module.enable" } else { "undo.module.disable" }).arg("title", title);
    self::record(app, act, CustomOp::ModuleEnable { id, old });
}

/// The user closed a window (called from the window event; records on another thread, because
/// the caller holds the window locks).
pub fn record_session_close<R: Runtime>(app: &AppHandle<R>, id: String, name: String, record: Option<SessionRecord>) {
    let app = app.clone();
    std::thread::spawn(move || {
        // A dropped session travels with the entry; without it the entry could not be undone.
        let (record, no_layout) = match record.map(fit_session) {
            None => (None, false),
            Some(None) => return,
            Some(Some((r, dropped))) => (Some(r), dropped),
        };
        let act = named("undo.window.close", &name, no_layout).scope(Scope::App);
        self::record(&app, act, CustomOp::SessionClose { id, record });
    });
}

/// An archived session was deleted.
pub fn record_session_delete<R: Runtime>(app: &AppHandle<R>, record: SessionRecord) {
    let Some((record, no_layout)) = fit_session(record) else { return };
    let act = named("undo.session.delete", &record.name, no_layout).scope(Scope::App);
    self::record(app, act, CustomOp::SessionDelete { record });
}

// ---- module trash -----------------------------------------------------------------------------

/// Module files that journal entries still refer to (they may be undone or redone). Fails when
/// the journal cannot be read completely – then nothing may be purged.
pub fn trash_in_use(c: &Connection) -> Result<HashSet<String>> {
    Ok(files_in_use(&undo::custom_ops(c)?))
}

/// The module files of `ops`.
fn files_in_use(ops: &[CustomOp]) -> HashSet<String> {
    ops.iter()
        .filter_map(|op| match op {
            CustomOp::ModuleImport { record } | CustomOp::ModuleDelete { record } => Some(record.file.clone()),
            // The book file before an update (`.trash/<code>-<time>.db`).
            CustomOp::BookUpdate { trash, .. } => Some(trash.clone()),
            _ => None,
        })
        .collect()
}

/// Deletes trashed module files whose journal entries are gone (pruned or cleared); at start and
/// after the history was cleared.
pub fn purge_module_trash<R: Runtime>(app: &AppHandle<R>) {
    let (Some(modules), Some(users)) = (modules::global(), app.try_state::<UserStore>()) else { return };
    match users.with(|c| trash_in_use(c)) {
        Ok(keep) => {
            let n = modules.purge_trash(&keep);
            if n > 0 {
                log::info!("purged {n} trashed module file(s)");
            }
        }
        Err(e) => log::info!("module trash kept: {e}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn module(id: i64, file: &str) -> ModuleRecord {
        ModuleRecord {
            id,
            code: format!("U_T{id}"),
            kind: "bible".into(),
            format: "mybible".into(),
            title: "Test".into(),
            short: "T".into(),
            lang: "de".into(),
            license: String::new(),
            description: String::new(),
            author: String::new(),
            file: file.into(),
            source_name: "t.SQLite3".into(),
            source_sha: "abc".into(),
            size: 1,
            enabled: true,
            sort: 1,
            imported_at: 1,
            stats_json: "{}".into(),
        }
    }

    /// The payload form is stored in user.db and must stay readable across versions.
    #[test]
    fn custom_op_serde_is_stable() {
        let rename = CustomOp::ModuleRename { id: 3, old: ModuleLabel { title: "A".into(), short: "a".into() }, new: ModuleLabel { title: "B".into(), short: "b".into() } };
        assert_eq!(serde_json::to_value(&rename).unwrap(), json!({ "op": "moduleRename", "id": 3, "old": { "title": "A", "short": "a" }, "new": { "title": "B", "short": "b" } }));
        assert_eq!(serde_json::to_value(CustomOp::ModuleEnable { id: 3, old: true }).unwrap(), json!({ "op": "moduleEnable", "id": 3, "old": true }));
        assert_eq!(serde_json::to_value(CustomOp::SessionClose { id: "s-1".into(), record: None }).unwrap(), json!({ "op": "sessionClose", "id": "s-1", "record": null }));
        let del = serde_json::to_value(CustomOp::ModuleDelete { record: module(7, "u_t7.db") }).unwrap();
        assert_eq!(del["op"], "moduleDelete");
        assert_eq!(del["record"]["sourceSha"], "abc");
        assert_eq!(del["record"]["statsJson"], "{}");
        let sess = json!({ "op": "sessionDelete", "record": { "id": "s-1", "name": "Röm 8", "renamed": true, "created": 1, "lastUsed": 2, "layout": null, "links": null, "linkedTo": null, "meta": null } });
        let op: CustomOp = serde_json::from_value(sess.clone()).unwrap();
        assert_eq!(serde_json::to_value(&op).unwrap(), sess);
        for v in [rename, CustomOp::ModuleImport { record: module(1, "u_t1.db") }, op] {
            let back: CustomOp = serde_json::from_str(&serde_json::to_string(&v).unwrap()).unwrap();
            assert_eq!(back, v);
        }
        assert!(serde_json::from_value::<CustomOp>(json!({ "op": "dropTable" })).is_err());
    }

    #[test]
    fn oversized_session_records_lose_their_layout() {
        let big = SessionRecord { id: "s-1".into(), name: "x".into(), layout: Some(json!({ "panels": { "a": "y".repeat(MAX_PAYLOAD_BYTES) } })), ..Default::default() };
        let (fitted, dropped) = fit_session(big).unwrap();
        assert!(dropped, "the label says the layout is gone");
        assert!(fitted.layout.is_none());
        assert_eq!(fitted.name, "x");
    }

    /// Recorded custom ops go through the journal for real: ⌘Z and ⇧⌘Z run the installed applier,
    /// and the module trash sees the files the journal still holds.
    static SEEN: std::sync::Mutex<Vec<(String, Direction)>> = std::sync::Mutex::new(Vec::new());
    /// Module store of the book test: ops on books (`kind` "book", `Book*`) replay there for real.
    static BOOKS: std::sync::Mutex<Option<std::sync::Arc<modules::ModuleStore>>> = std::sync::Mutex::new(None);

    /// The applier of this test binary (installed once per process, so every test installs the same).
    fn test_applier() {
        undo::set_custom_applier(Box::new(|op, direction| {
            let name = serde_json::to_value(op).unwrap()["op"].as_str().unwrap_or_default().to_string();
            SEEN.lock().unwrap().push((name, direction));
            let Some(store) = BOOKS.lock().unwrap().clone() else { return Ok(()) };
            match op {
                CustomOp::ModuleImport { record } | CustomOp::ModuleDelete { record } if record.kind == "book" => {
                    if (direction == Direction::Undo) == matches!(op, CustomOp::ModuleImport { .. }) {
                        store.trash(record).map_err(module_err)
                    } else {
                        store.restore(record).map(|_| ()).map_err(module_err)
                    }
                }
                CustomOp::BookUpdate { .. } | CustomOp::BookMeta { .. } => modules::personal::apply(&store, op, direction).map(|_| ()).map_err(module_err),
                _ => Ok(()),
            }
        }));
    }

    #[test]
    fn custom_ops_are_dispatched_by_the_journal() {
        test_applier();
        let mut c = crate::user::open_memory().unwrap();
        assert!(trash_in_use(&c).unwrap().is_empty());
        undo::record_custom(&c, Act::new("undo.module.delete").arg("title", "Test").scope(Scope::App), CustomOp::ModuleDelete { record: module(5, "u_t5.db") }).unwrap();
        assert_eq!(trash_in_use(&c).unwrap(), HashSet::from(["u_t5.db".to_string()]));
        let step = undo::undo_step(&mut c, None).unwrap().expect("one step to undo");
        assert_eq!(step.entry.kind, undo::EntryKind::Custom);
        undo::redo_step(&mut c, None).unwrap().expect("one step to redo");
        let seen: Vec<_> = SEEN.lock().unwrap().iter().filter(|(n, _)| n == "moduleDelete").cloned().collect();
        assert_eq!(seen, vec![("moduleDelete".to_string(), Direction::Undo), ("moduleDelete".to_string(), Direction::Redo)]);
        // Cleared history: nothing keeps the file any more.
        undo::clear(&c).unwrap();
        assert!(trash_in_use(&c).unwrap().is_empty());
    }

    #[test]
    fn trash_in_use_keeps_module_files_and_fails_without_journal() {
        let c = Connection::open_in_memory().unwrap();
        assert!(trash_in_use(&c).is_err(), "journal not readable: nothing may be purged");
        let ops = [
            CustomOp::ModuleDelete { record: module(1, "u_a.db") },
            CustomOp::ModuleImport { record: module(2, "u_b.db") },
            CustomOp::ModuleEnable { id: 3, old: false },
            CustomOp::SessionClose { id: "s".into(), record: None },
        ];
        assert_eq!(files_in_use(&ops), HashSet::from(["u_a.db".to_string(), "u_b.db".to_string()]));
    }

    /// Personal books through the real journal: ⌘Z and ⇧⌘Z undo and redo an import, an update
    /// from the source, an edit of the data and a delete; the update's kept file stays in use.
    #[test]
    fn personal_books_undo_and_redo_through_the_journal() {
        use crate::modules::personal::{self, BookMeta};
        test_applier();
        let dir = std::env::temp_dir().join(format!("sozzini-books-journal-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let store = std::sync::Arc::new(modules::ModuleStore::open(&dir.join("modules")).unwrap());
        *BOOKS.lock().unwrap() = Some(store.clone());
        let src = dir.join("predigt.md");
        std::fs::write(&src, "# Erstens\n\nLies Joh 3,16.\n").unwrap();
        let quiet: modules::import::ProgressFn = std::sync::Arc::new(|_| {});
        let mut c = crate::user::open_memory().unwrap();
        let act = |label: &str| Act::new(label.to_string()).arg("title", "Predigt");
        let step = |c: &mut Connection, undo_it: bool| {
            if undo_it {
                undo::undo_step(c, None).unwrap().expect("a step to undo");
            } else {
                undo::redo_step(c, None).unwrap().expect("a step to redo");
            }
        };

        let (info, op) = personal::create(&store, &src, &BookMeta::default(), &[], quiet.clone()).unwrap();
        let id = info.id;
        undo::record_custom(&c, act("undo.books.create"), op).unwrap();
        step(&mut c, true);
        assert!(store.info(id).is_none(), "import undone");
        step(&mut c, false);
        assert_eq!(store.info(id).unwrap().code, info.code, "import redone with the same id");

        std::thread::sleep(std::time::Duration::from_millis(20));
        std::fs::write(&src, "# Zweitens\n\nLies Röm 3,23.\n").unwrap();
        let (_, op) = personal::update(&store, id, None, &[], quiet).unwrap();
        let CustomOp::BookUpdate { trash, .. } = &op else { panic!("update op") };
        let kept = trash.clone();
        undo::record_custom(&c, act("undo.books.update"), op).unwrap();
        assert!(trash_in_use(&c).unwrap().contains(&kept), "the previous file is kept for undo");
        let first = |s: &modules::ModuleStore| crate::modules::query::book_toc(s, id).unwrap()[0].title.clone();
        assert_eq!(first(&store), "Zweitens");
        step(&mut c, true);
        assert_eq!(first(&store), "Erstens");
        step(&mut c, false);
        assert_eq!(first(&store), "Zweitens");

        let (_, op) = personal::set_meta(&store, id, &BookMeta { title: "Neu".into(), ..personal::meta(&store, id).unwrap() }).unwrap();
        undo::record_custom(&c, act("undo.books.edit"), op.unwrap()).unwrap();
        step(&mut c, true);
        assert_ne!(store.info(id).unwrap().title, "Neu");
        step(&mut c, false);
        assert_eq!(store.info(id).unwrap().title, "Neu");

        let op = personal::delete(&store, id).unwrap();
        let entry = undo::record_custom(&c, act("undo.books.delete"), op).unwrap();
        assert!(store.info(id).is_none());
        // The delete toast undoes exactly its own entry.
        undo::undo_entry(&mut c, None, entry).unwrap().expect("the delete is on top");
        assert_eq!(store.info(id).unwrap().title, "Neu");
        assert_eq!(first(&store), "Zweitens");
        *BOOKS.lock().unwrap() = None;
    }
}
