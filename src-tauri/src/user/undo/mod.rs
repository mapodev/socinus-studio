//! Undo/redo timeline for user data, settings, app and session state (V030-PLAN §3, §4).
//!
//! # Contract (frozen by U0; U1 replaces the internals behind these signatures)
//!
//! ```ignore
//! pub enum Scope { Data, Settings, App, Session(String) }       // wire form: "data" | "settings" | "app" | "session:<id>"
//! impl Act {
//!     pub fn new(label_key: impl Into<Cow<'static, str>>) -> Act; // scope Data; &'static str or String (IPC)
//!     pub fn arg(self, name: &'static str, v: impl Into<serde_json::Value>) -> Act; // own titles, names, counts only
//!     pub fn args_map(self, args: Map<String, Value>) -> Act;      // args recorded over IPC
//!     pub fn anchor(self, a: &Anchor) -> Act;                     // stored as arg "anchor"; the UI formats it
//!     pub fn coalesce(self, key: impl Into<String>) -> Act;
//!     pub fn scope(self, s: Scope) -> Act;
//! }
//! pub fn action<T>(c: &mut Connection, act: Act, f: impl FnOnce(&Transaction<'_>) -> Result<T>) -> Result<T>;
//! pub fn action_mut<T>(c: &mut Connection, act: Act, f: impl FnOnce(&mut Connection) -> Result<T>) -> Result<T>;
//! pub fn record_custom(c: &Connection, act: Act, op: CustomOp) -> Result<i64>;
//! pub fn record_info(c: &Connection, act: Act) -> Result<i64>;
//! #[non_exhaustive] pub enum CustomOp { .. }                     // U2 adds variants
//!
//! // Timeline (U1 fills these; `session` = the calling window's session id):
//! pub fn state(c: &Connection, session: Option<&str>) -> Result<UndoState>;
//! pub fn undo_step(c: &mut Connection, session: Option<&str>) -> Result<Option<Step>>;
//! pub fn redo_step(c: &mut Connection, session: Option<&str>) -> Result<Option<Step>>;
//! pub fn list(c: &Connection, session: Option<&str>, before: Option<i64>, limit: u32) -> Result<Vec<UndoEntry>>; // limit <= MAX_LIST
//! pub fn jump(c: &mut Connection, session: Option<&str>, target_id: i64) -> Result<Jump>;                    // <= MAX_JUMP steps
//! pub fn record_ui(c: &Connection, entry: &UiEntry) -> Result<i64>;
//! pub fn mark(c: &Connection, id: i64, state: EntryState) -> Result<()>;
//! pub fn clear(c: &Connection) -> Result<()>;
//! ```
//!
//! Deviations from PLAN §4.1: `Act::new` also takes a `String` (labels recorded over IPC);
//! `commands::undo::undoable_mut` exists for model functions that take `&mut Connection`.
//! A [`Step`] of kind `ui` carries the payload of its direction for the owning window to apply;
//! if applying fails, the window reverts the state with [`mark`].
//! Additions by U1: [`install`] (every connection), [`skip`] (conflict: "Skip this entry"),
//! [`seal`] (editor blur ends coalescing), [`set_custom_applier`] (runs [`CustomOp`]s),
//! [`undo_entry`] (a toast undoes exactly its action), [`take_recorded`] (the entry an action made).
//! Deviation: [`jump`] returns a [`Jump`] (steps plus the step it stopped at) instead of `Vec<Step>`.
//! A failing step names its entry: `undo.conflict:<id>` / `undo.failed:<id>`; the entry stays in
//! place until it is skipped. Redo takes the most recently undone entry (`undone_seq`).
//!
//! # How the journal works (V030-PLAN §3.3 option A, ADR 0003)
//!
//! [`install`] puts TEMP triggers on every user table of `main` (all tables except
//! `schema_version`, `undo_*`, `sqlite_*`, virtual tables and their shadow tables). They fire only
//! while `temp.undo_ctx` holds an action id, i.e. inside [`action`] / [`action_mut`], and write
//! the row before (`old_row`) and after (`new_row`) as JSON into `undo_change`, keyed by rowid.
//! Cascades by schema triggers are journaled as well. Undo replays the changes backwards, redo
//! forwards; before each change the current row must equal the recorded one (or already be in the
//! target state, which is how cascades replay), otherwise the step fails with `undo.conflict`.
//! Column names for the replay come from `PRAGMA table_info`, never from the journal or the UI.
//! Rows a replay changes beyond the entry (schema-trigger cascades on rows made outside any action,
//! like the uids of copied note links) join the entry, so the opposite step restores them. The
//! per-action caps are enforced inside the triggers: past them journaling stops and the action is
//! kept as "too large to undo".

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};

use rusqlite::types::Value as SqlValue;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::{now_ms, Anchor, Result, UserError};

mod journal;
mod replay;
#[cfg(test)]
mod tests;

pub use journal::*;
use replay::*;

/// Schema step V6 (owned by this module; `schema::MIGRATIONS` lists it).
pub const MIGRATION: &[&str] = &[
    "CREATE TABLE undo_action (
       id           INTEGER PRIMARY KEY,
       scope        TEXT NOT NULL,
       kind         TEXT NOT NULL CHECK (kind IN ('db', 'ui', 'custom', 'info')),
       label_key    TEXT NOT NULL CHECK (length(label_key) <= 80),
       label_args   TEXT NOT NULL DEFAULT '{}',
       coalesce_key TEXT,
       state        TEXT NOT NULL CHECK (state IN ('done', 'undone')),
       undone_seq   INTEGER,
       payload      TEXT,
       changes      INTEGER NOT NULL DEFAULT 0,
       bytes        INTEGER NOT NULL DEFAULT 0,
       created_at   INTEGER NOT NULL,
       updated_at   INTEGER NOT NULL)",
    "CREATE INDEX undo_action_scope_idx ON undo_action (scope, state, id)",
    "CREATE TABLE undo_change (
       id        INTEGER PRIMARY KEY,
       action_id INTEGER NOT NULL,
       tbl       TEXT NOT NULL,
       rid       INTEGER NOT NULL,
       op        TEXT NOT NULL CHECK (op IN ('insert', 'update', 'delete')),
       old_row   TEXT,
       new_row   TEXT)",
    "CREATE INDEX undo_change_action_idx ON undo_change (action_id, id)",
    "CREATE TRIGGER undo_action_delete_changes AFTER DELETE ON undo_action
     BEGIN DELETE FROM undo_change WHERE action_id = OLD.id; END",
];

/// An action with the same coalescing key merges into the newest entry of its scope if that was
/// changed at most this long ago (and not sealed by [`seal`]).
pub const COALESCE_MS: i64 = 120_000;
/// Keys of practice sessions (`practice:memory:<sessionStart>`, `practice:drill:<day>`): they merge
/// regardless of [`COALESCE_MS`] and are not sealed by an editor blur, so a slow practice session
/// stays one entry. Different sessions carry different keys; any other entry or an undo/redo step
/// in the scope still ends the merge.
pub const PRACTICE_PREFIX: &str = "practice:";

/// Oldest `updated_at` an entry with coalescing key `key` may have to take more changes.
fn coalesce_since(key: &str, now: i64) -> i64 {
    if key.starts_with(PRACTICE_PREFIX) { i64::MIN } else { now - COALESCE_MS }
}
/// Newest entries kept.
pub const MAX_ACTIONS: usize = 1_000;
/// Entries older than this are pruned.
pub const MAX_AGE_MS: i64 = 90 * 86_400_000;
/// Journal size kept (row JSON and UI payloads).
pub const MAX_JOURNAL_BYTES: i64 = 64 << 20;
/// Above this one action is kept as `info` ("too large to undo").
pub const MAX_ACTION_CHANGES: i64 = 100_000;
pub const MAX_ACTION_BYTES: i64 = 32 << 20;
/// Largest UI / custom payload.
pub const MAX_PAYLOAD_BYTES: usize = 256 << 10;
/// Error text of a step whose rows were changed outside the journal.
pub const CONFLICT: &str = "undo.conflict";
/// Error of a step that failed otherwise (custom op, unreadable journal, ...): `undo.failed:<id>`.
pub const FAILED: &str = "undo.failed";
/// Tables never journaled. `doc_link*` is the derived link index (`user::links`): it follows the
/// documents by itself, so undo must not replay it. `sync_*` is the sync bookkeeping (`sync::db`):
/// never undone; projections of the sync run outside any action. Except `sync_conflict`: the mark of
/// a conflict copy an edit made (or a deletion removed) belongs to that action, so redo brings the
/// copy back as a conflict copy, not as a plain document.
const EXCLUDED: &[&str] = &[
    "schema_version", "undo_action", "undo_change", "doc_link", "doc_link_src",
    "sync_record", "sync_map", "sync_capture", "sync_dirty", "sync_snap", "sync_local", "sync_ctx", "sync_meta",
];

/// Most entries one `list` call returns.
pub const MAX_LIST: u32 = 200;
/// Most steps one `jump` performs.
pub const MAX_JUMP: usize = 200;
/// Longest label key (`undo_action.label_key`).
pub const MAX_LABEL_KEY: usize = 80;
/// Largest serialized label args (anchors, own titles, counts).
pub const MAX_ARGS_BYTES: usize = 4096;

/// Which state an entry touches; decides which windows see it (PLAN §3.5).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub enum Scope {
    Data,
    Settings,
    App,
    /// Layout and panels of one session (window).
    Session(String),
}

impl Scope {
    /// Wire and database form.
    pub fn as_string(&self) -> String {
        match self {
            Scope::Data => "data".into(),
            Scope::Settings => "settings".into(),
            Scope::App => "app".into(),
            Scope::Session(id) => format!("session:{id}"),
        }
    }
}

impl TryFrom<String> for Scope {
    type Error = UserError;
    fn try_from(s: String) -> Result<Scope> {
        match s.as_str() {
            "data" => Ok(Scope::Data),
            "settings" => Ok(Scope::Settings),
            "app" => Ok(Scope::App),
            _ => match s.strip_prefix("session:") {
                Some(id) if !id.is_empty() && id.len() <= 64 => Ok(Scope::Session(id.to_string())),
                _ => Err(UserError::Invalid("invalid undo scope".into())),
            },
        }
    }
}

impl From<Scope> for String {
    fn from(s: Scope) -> String {
        s.as_string()
    }
}

/// Description of one undoable action: label key `undo.<area>.<verb>`, its args, scope and
/// coalescing key.
#[derive(Debug, Clone)]
pub struct Act {
    label_key: Cow<'static, str>,
    args: Map<String, Value>,
    scope: Scope,
    coalesce: Option<String>,
}

impl Act {
    pub fn new(label_key: impl Into<Cow<'static, str>>) -> Act {
        Act { label_key: label_key.into(), args: Map::new(), scope: Scope::Data, coalesce: None }
    }

    /// A label arg: only anchors, the user's own titles/names and counts, never protected text.
    pub fn arg(mut self, name: &'static str, v: impl Into<Value>) -> Act {
        self.args.insert(name.to_string(), v.into());
        self
    }

    /// Label args recorded over IPC (checked by [`Act::validate`]).
    pub fn args_map(mut self, args: Map<String, Value>) -> Act {
        self.args.extend(args);
        self
    }

    /// The passage the action touched (arg `anchor`); the UI formats the reference.
    pub fn anchor(mut self, a: &Anchor) -> Act {
        if let Ok(v) = serde_json::to_value(a) {
            self.args.insert("anchor".into(), v);
        }
        self
    }

    pub fn coalesce(mut self, key: impl Into<String>) -> Act {
        self.coalesce = Some(key.into());
        self
    }

    pub fn scope(mut self, s: Scope) -> Act {
        self.scope = s;
        self
    }

    pub fn label_key(&self) -> &str {
        &self.label_key
    }

    pub fn args(&self) -> &Map<String, Value> {
        &self.args
    }

    pub fn scope_ref(&self) -> &Scope {
        &self.scope
    }

    pub fn coalesce_key(&self) -> Option<&str> {
        self.coalesce.as_deref()
    }

    /// Checks label key and args (for labels that come over IPC).
    pub fn validate(&self) -> Result<()> {
        valid_label_key(&self.label_key)?;
        valid_args(&self.args)
    }
}

/// A label key: `[a-z0-9._-]`, dotted, at most [`MAX_LABEL_KEY`] bytes.
pub fn valid_label_key(key: &str) -> Result<()> {
    let ok = !key.is_empty()
        && key.len() <= MAX_LABEL_KEY
        && key.contains('.')
        && key.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'));
    if ok {
        Ok(())
    } else {
        Err(UserError::Invalid("invalid undo label".into()))
    }
}

/// Label args: bounded in size.
pub fn valid_args(args: &Map<String, Value>) -> Result<()> {
    let bytes = serde_json::to_string(args).map(|s| s.len()).unwrap_or(usize::MAX);
    if bytes > MAX_ARGS_BYTES {
        return Err(UserError::Invalid("undo label args too large".into()));
    }
    Ok(())
}

/// Side effects outside user.db with a Rust-side undo/redo (module files, sessions). U2 adds the
/// variants (`ModuleImport`, `ModuleDelete`, `ModuleRename`, `ModuleEnable`, `SessionClose`,
/// `SessionDelete`); the serde form is stored in `undo_action.payload` and must stay stable.
#[non_exhaustive]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum CustomOp {
    /// A module was imported. Undo moves it to `modules/.trash/`, redo puts it back.
    ModuleImport { record: ModuleRecord },
    /// A module was deleted (its file is in `modules/.trash/`). Undo puts it back, redo trashes it.
    ModuleDelete { record: ModuleRecord },
    ModuleRename { id: i64, old: ModuleLabel, new: ModuleLabel },
    /// `old` = enabled before the switch.
    ModuleEnable { id: i64, old: bool },
    /// A window was closed and its session archived. Undo reopens the session window; `record`
    /// is set when closing dropped the session (an unnamed one with at most one panel).
    SessionClose { id: String, record: Option<SessionRecord> },
    /// An archived session was deleted. Undo puts it back, redo deletes it again.
    SessionDelete { record: SessionRecord },
    // ---- F13 personal books (applied by `crate::modules::personal::apply`); imports and deletes
    // of books are `ModuleImport` / `ModuleDelete` ----
    /// A book was recompiled from its source; the previous file waits in `modules/.trash/<trash>`.
    BookUpdate { id: i64, file: String, trash: String, before: ModuleRecord, after: ModuleRecord },
    /// Bibliographic data of a book changed.
    BookMeta { id: i64, before: crate::modules::personal::BookMeta, after: crate::modules::personal::BookMeta },
}

pub use crate::modules::ModuleRecord;
pub use crate::sessions::SessionRecord;

/// Title and short label of a module (rename).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ModuleLabel {
    pub title: String,
    pub short: String,
}

/// Applies a [`CustomOp`] in one direction; installed once by the app
/// (`commands::undo_custom::install`), because modules and windows live outside `user.db`.
///
/// The journal calls it inside a user.db transaction while the `UserStore` lock is held, so an
/// applier must **not** call `UserStore::with` (the lock is not reentrant: it would deadlock) and
/// must not touch user.db; an error rolls the step back and leaves the entry as it was.
pub type CustomApplier = Box<dyn Fn(&CustomOp, Direction) -> Result<()> + Send + Sync>;

static CUSTOM_APPLIER: std::sync::OnceLock<CustomApplier> = std::sync::OnceLock::new();

/// Installs the applier of custom entries (first call wins).
pub fn set_custom_applier(f: CustomApplier) {
    let _ = CUSTOM_APPLIER.set(f);
}

impl CustomOp {
    /// Undoes or redoes the side effect (the journal calls this for entries of kind `custom`;
    /// an error fails the step).
    pub fn apply(&self, direction: Direction) -> Result<()> {
        match CUSTOM_APPLIER.get() {
            Some(f) => f(self, direction),
            None => Err(UserError::Unavailable("custom undo not installed".into())),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EntryKind {
    Db,
    Ui,
    Custom,
    Info,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EntryState {
    Done,
    Undone,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Direction {
    Undo,
    Redo,
}

/// One timeline entry as the UI sees it (History panel, menu labels).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoEntry {
    pub id: i64,
    pub scope: Scope,
    pub kind: EntryKind,
    pub label_key: String,
    pub label_args: Map<String, Value>,
    pub state: EntryState,
    /// Journaled row changes (kind `db`).
    pub changes: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

/// What ⌘Z / ⇧⌘Z would do in a window.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoState {
    pub can_undo: bool,
    pub can_redo: bool,
    /// The entry ⌘Z would undo.
    pub undo: Option<UndoEntry>,
    /// The entry ⇧⌘Z would redo.
    pub redo: Option<UndoEntry>,
}

/// UI payload of a step, applied by the window's handler for `type`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiApply {
    #[serde(rename = "type")]
    pub kind: String,
    pub payload: Value,
}

/// One performed undo or redo step.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Step {
    pub entry: UndoEntry,
    pub direction: Direction,
    /// Set for entries of kind `ui`: the window applies it (payload of `direction`).
    pub ui: Option<UiApply>,
}

/// A command-pattern entry recorded by the UI (`recordUi`). Scope is never `data`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiEntry {
    #[serde(rename = "type")]
    pub kind: String,
    pub label_key: String,
    #[serde(default)]
    pub args: Map<String, Value>,
    pub scope: Scope,
    pub undo: Value,
    pub redo: Value,
    #[serde(default)]
    pub coalesce_key: Option<String>,
}

impl UiEntry {
    pub fn validate(&self) -> Result<()> {
        if self.scope == Scope::Data {
            return Err(UserError::Invalid("UI undo entries cannot use the data scope".into()));
        }
        if self.kind.is_empty() || self.kind.len() > 64 || self.coalesce_key.as_ref().is_some_and(|k| k.len() > 200) {
            return Err(UserError::Invalid("invalid undo entry".into()));
        }
        valid_label_key(&self.label_key)?;
        valid_args(&self.args)
    }
}

impl EntryKind {
    fn as_str(self) -> &'static str {
        match self {
            EntryKind::Db => "db",
            EntryKind::Ui => "ui",
            EntryKind::Custom => "custom",
            EntryKind::Info => "info",
        }
    }

    fn parse(s: &str) -> Option<EntryKind> {
        Some(match s {
            "db" => EntryKind::Db,
            "ui" => EntryKind::Ui,
            "custom" => EntryKind::Custom,
            "info" => EntryKind::Info,
            _ => return None,
        })
    }
}

impl EntryState {
    fn as_str(self) -> &'static str {
        match self {
            EntryState::Done => "done",
            EntryState::Undone => "undone",
        }
    }
}

fn conflict() -> UserError {
    UserError::Invalid(CONFLICT.into())
}

// ---- recording --------------------------------------------------------------------------------

struct Open {
    id: i64,
    /// A new entry (not coalesced into an existing one).
    fresh: bool,
}

/// Opens the journaling context: coalesces into the newest entry of the scope or creates one.
fn begin(c: &Connection, act: &Act, now: i64) -> Result<Open> {
    act.validate()?;
    if !installed(c)? {
        install(c)?;
    }
    let scope = act.scope.as_string();
    let target: Option<i64> = match &act.coalesce {
        Some(key) => c
            .query_row(
                "SELECT id FROM undo_action WHERE id = (SELECT max(id) FROM undo_action WHERE scope = ?1 AND state = 'done')
                   AND kind = 'db' AND coalesce_key = ?2 AND updated_at >= ?3",
                params![scope, key, coalesce_since(key, now)],
                |r| r.get(0),
            )
            .optional()?,
        None => None,
    };
    let open = match target {
        Some(id) => Open { id, fresh: false },
        None => Open { id: insert_entry(c, &scope, EntryKind::Db, act, None, now)?, fresh: true },
    };
    c.execute("DELETE FROM temp.undo_ctx", [])?;
    // The caps hold for the whole entry: a coalescing key (one document typed into for long) has
    // the budget of one action, what it already journaled counts.
    let (max_rows, max_bytes) = action_caps();
    c.execute(
        "INSERT INTO temp.undo_ctx (action_id, max_rows, max_bytes)
         SELECT ?1, ?2 - count(*), ?3 - coalesce(sum(length(CAST(coalesce(old_row, '') AS BLOB)) + length(CAST(coalesce(new_row, '') AS BLOB))), 0)
         FROM undo_change WHERE action_id = ?1",
        params![open.id, max_rows, max_bytes],
    )?;
    Ok(open)
}

/// Closes the journaling context: drops an empty entry, applies the caps, discards the redo
/// branch of the scope, prunes.
fn finish(c: &Connection, act: &Act, open: &Open, now: i64) -> Result<()> {
    let (n, over): (i64, bool) = c.query_row("SELECT n, over FROM temp.undo_ctx", [], |r| Ok((r.get(0)?, r.get(1)?))).optional()?.unwrap_or((0, false));
    c.execute("DELETE FROM temp.undo_ctx", [])?;
    if n == 0 {
        if open.fresh {
            c.execute("DELETE FROM undo_action WHERE id = ?1", [open.id])?;
        }
        return Ok(());
    }
    let (count, bytes): (i64, i64) = c.query_row(
        "SELECT count(*), coalesce(sum(length(CAST(coalesce(old_row, '') AS BLOB)) + length(CAST(coalesce(new_row, '') AS BLOB))), 0)
         FROM undo_change WHERE action_id = ?1",
        [open.id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let (max_changes, max_bytes) = action_caps();
    let too_large = over || count > max_changes || bytes > max_bytes;
    LAST.with(|l| l.set(Some(Recorded { id: open.id, too_large })));
    if too_large {
        let mut args = act.args.clone();
        args.insert("tooLarge".into(), Value::Bool(true));
        c.execute("DELETE FROM undo_change WHERE action_id = ?1", [open.id])?;
        c.execute(
            "UPDATE undo_action SET kind = 'info', coalesce_key = NULL, label_args = ?2, changes = ?3, bytes = 0, updated_at = ?4 WHERE id = ?1",
            params![open.id, Value::Object(args).to_string(), count, now],
        )?;
    } else {
        c.execute(
            "UPDATE undo_action SET changes = ?2, bytes = ?3, label_args = ?4, updated_at = ?5 WHERE id = ?1",
            params![open.id, count, bytes, Value::Object(act.args.clone()).to_string(), now],
        )?;
    }
    discard_redo(c, &act.scope.as_string(), open.id)?;
    prune(c, now)
}

/// The entry the last [`action`] / [`action_mut`] of this thread recorded into.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Recorded {
    pub id: i64,
    /// Over the caps: kept as `info` ("too large to undo").
    pub too_large: bool,
}

thread_local! {
    static LAST: std::cell::Cell<Option<Recorded>> = const { std::cell::Cell::new(None) };
}

/// What the last action on this thread recorded (`None`: nothing changed or not journaled).
/// Commands read it right after the action, inside the same `UserStore::with`.
pub fn take_recorded() -> Option<Recorded> {
    LAST.with(|l| l.take())
}

#[cfg(test)]
thread_local! {
    /// Smaller per-action caps for tests.
    static TEST_CAPS: std::cell::Cell<Option<(i64, i64)>> = const { std::cell::Cell::new(None) };
}

fn action_caps() -> (i64, i64) {
    #[cfg(test)]
    if let Some(caps) = TEST_CAPS.with(|c| c.get()) {
        return caps;
    }
    (MAX_ACTION_CHANGES, MAX_ACTION_BYTES)
}

fn insert_entry(c: &Connection, scope: &str, kind: EntryKind, act: &Act, payload: Option<&str>, now: i64) -> Result<i64> {
    c.execute(
        "INSERT INTO undo_action (scope, kind, label_key, label_args, coalesce_key, state, payload, bytes, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 'done', ?6, ?7, ?8, ?8)",
        params![
            scope,
            kind.as_str(),
            act.label_key.as_ref(),
            Value::Object(act.args.clone()).to_string(),
            act.coalesce,
            payload,
            payload.map_or(0, |p| p.len() as i64),
            now
        ],
    )?;
    Ok(c.last_insert_rowid())
}

/// One transaction, journaling on; records nothing if no row changed. A failing journal (begin or
/// finish) never fails the change itself: it is then made without an undo entry.
pub fn action<T>(c: &mut Connection, act: Act, f: impl FnOnce(&Transaction<'_>) -> Result<T>) -> Result<T> {
    LAST.with(|l| l.set(None));
    let now = now_ms();
    let tx = c.transaction()?;
    tx.execute_batch("SAVEPOINT undo_begin")?;
    let open = match begin(&tx, &act, now) {
        Ok(open) => {
            tx.execute_batch("RELEASE undo_begin")?;
            Some(open)
        }
        Err(e) => {
            log::warn!("undo journal off for this action: {e}");
            tx.execute_batch("ROLLBACK TO undo_begin; RELEASE undo_begin; DELETE FROM temp.undo_ctx;")?;
            None
        }
    };
    // A panic in `f` drops `tx`: the change, the entry and the context roll back together.
    let v = match f(&tx) {
        Ok(v) => v,
        Err(e) => {
            drop(tx); // rolls back the change, the entry and the context
            let _ = c.execute("DELETE FROM temp.undo_ctx", []);
            return Err(e);
        }
    };
    if let Some(open) = open {
        if let Err(e) = finish(&tx, &act, &open, now) {
            // The change itself must not be lost because of the bookkeeping.
            log::warn!("undo entry not recorded: {e}");
            let _ = tx.execute("DELETE FROM undo_change WHERE action_id = ?1 AND ?2", params![open.id, open.fresh]);
            let _ = tx.execute("DELETE FROM undo_action WHERE id = ?1 AND ?2", params![open.id, open.fresh]);
            let _ = tx.execute("DELETE FROM temp.undo_ctx", []);
        }
    }
    tx.commit()?;
    Ok(v)
}

/// For code that opens its own transaction (imports): journaling around `f`. What `f` commits is
/// recorded even if it fails afterwards. A panic in `f` clears the context before it goes on, so
/// later writes are never journaled into this action.
pub fn action_mut<T>(c: &mut Connection, act: Act, f: impl FnOnce(&mut Connection) -> Result<T>) -> Result<T> {
    LAST.with(|l| l.set(None));
    let now = now_ms();
    let open = {
        let tx = c.transaction()?;
        match begin(&tx, &act, now) {
            Ok(open) => {
                tx.commit()?;
                Some(open)
            }
            Err(e) => {
                log::warn!("undo journal off for this action: {e}");
                drop(tx);
                let _ = c.execute("DELETE FROM temp.undo_ctx", []);
                None
            }
        }
    };
    // A panic inside the action leaves no open undo context behind (panics unwind in every build).
    let r = match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| f(c))) {
        Ok(r) => r,
        Err(panic) => {
            let _ = c.execute("DELETE FROM temp.undo_ctx", []);
            std::panic::resume_unwind(panic)
        }
    };
    let Some(open) = open else { return r };
    let tx = c.transaction()?;
    if let Err(e) = finish(&tx, &act, &open, now) {
        log::warn!("undo entry not recorded: {e}");
        let _ = tx.execute("DELETE FROM undo_change WHERE action_id = ?1 AND ?2", params![open.id, open.fresh]);
        let _ = tx.execute("DELETE FROM undo_action WHERE id = ?1 AND ?2", params![open.id, open.fresh]);
        let _ = tx.execute("DELETE FROM temp.undo_ctx", []);
    }
    tx.commit()?;
    r
}

/// Side effect outside user.db with a Rust inverse (module files, sessions).
pub fn record_custom(c: &Connection, act: Act, op: CustomOp) -> Result<i64> {
    act.validate()?;
    let payload = serde_json::to_string(&op).map_err(|e| UserError::Invalid(e.to_string()))?;
    if payload.len() > MAX_PAYLOAD_BYTES {
        return Err(UserError::Invalid("undo payload too large".into()));
    }
    let now = now_ms();
    let scope = act.scope.as_string();
    let id = insert_entry(c, &scope, EntryKind::Custom, &act, Some(&payload), now)?;
    discard_redo(c, &scope, id)?;
    prune(c, now)?;
    Ok(id)
}

/// All custom entries still in the timeline, oldest first (e.g. to keep the files they need, like
/// trashed modules). An unreadable payload is an error, never skipped: a caller deleting files
/// must not mistake "unreadable" for "unused".
pub fn custom_ops(c: &Connection) -> Result<Vec<CustomOp>> {
    let mut stmt = c.prepare("SELECT id, payload FROM undo_action WHERE kind = 'custom' ORDER BY id")?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?)))?;
    let mut ops = Vec::new();
    for row in rows {
        let (id, payload) = row?;
        let payload = payload.ok_or_else(|| UserError::Invalid(format!("undo entry {id} has no payload")))?;
        ops.push(serde_json::from_str(&payload).map_err(|e| UserError::Invalid(format!("undo entry {id}: {e}")))?);
    }
    Ok(ops)
}

/// Shown in History, never undone (exports, files written). Keeps the redo branch.
pub fn record_info(c: &Connection, act: Act) -> Result<i64> {
    act.validate()?;
    let now = now_ms();
    let id = insert_entry(c, &act.scope.as_string(), EntryKind::Info, &Act { coalesce: None, ..act }, None, now)?;
    prune(c, now)?;
    Ok(id)
}

/// Records a UI entry (settings, layout, sessions); returns its id. Coalesces like [`action`]
/// (the merged entry keeps its first `undo` payload and takes the newest `redo`).
pub fn record_ui(c: &Connection, entry: &UiEntry) -> Result<i64> {
    entry.validate()?;
    let now = now_ms();
    let scope = entry.scope.as_string();
    if let Some(key) = &entry.coalesce_key {
        let target: Option<(i64, Option<String>)> = c
            .query_row(
                "SELECT id, payload FROM undo_action WHERE id = (SELECT max(id) FROM undo_action WHERE scope = ?1 AND state = 'done')
                   AND kind = 'ui' AND coalesce_key = ?2 AND updated_at >= ?3",
                params![scope, key, coalesce_since(key, now)],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if let Some((id, old)) = target {
            let mut p: Value = old.and_then(|o| serde_json::from_str(&o).ok()).unwrap_or(Value::Null);
            if p.get("type").and_then(Value::as_str) == Some(entry.kind.as_str()) {
                p["redo"] = entry.redo.clone();
                let payload = p.to_string();
                if payload.len() > MAX_PAYLOAD_BYTES {
                    return Err(UserError::Invalid("undo payload too large".into()));
                }
                c.execute(
                    "UPDATE undo_action SET payload = ?2, bytes = ?3, label_args = ?4, label_key = ?5, updated_at = ?6 WHERE id = ?1",
                    params![id, payload, payload.len() as i64, Value::Object(entry.args.clone()).to_string(), entry.label_key, now],
                )?;
                discard_redo(c, &scope, id)?;
                prune(c, now)?;
                return Ok(id);
            }
        }
    }
    let payload = serde_json::json!({ "type": entry.kind, "undo": entry.undo, "redo": entry.redo }).to_string();
    if payload.len() > MAX_PAYLOAD_BYTES {
        return Err(UserError::Invalid("undo payload too large".into()));
    }
    let act = Act {
        label_key: Cow::Owned(entry.label_key.clone()),
        args: entry.args.clone(),
        scope: entry.scope.clone(),
        coalesce: entry.coalesce_key.clone(),
    };
    let id = insert_entry(c, &scope, EntryKind::Ui, &act, Some(&payload), now)?;
    discard_redo(c, &scope, id)?;
    prune(c, now)?;
    Ok(id)
}

// ---- removing entries ---------------------------------------------------------------------------

/// Deletes entries (their journal rows go with them). Files of pruned custom entries (trashed
/// modules) are cleaned up by their owner at start (`commands::undo_custom`).
fn delete_entries(c: &Connection, ids: &[i64]) -> Result<()> {
    let mut del = c.prepare_cached("DELETE FROM undo_action WHERE id = ?1")?;
    for id in ids {
        del.execute([id])?;
    }
    Ok(())
}

/// A new entry starts a new branch: the undone entries of its scope can no longer be redone.
fn discard_redo(c: &Connection, scope: &str, keep: i64) -> Result<()> {
    let ids = {
        let mut stmt = c.prepare_cached("SELECT id FROM undo_action WHERE scope = ?1 AND state = 'undone' AND id <> ?2")?;
        let ids = stmt.query_map(params![scope, keep], |r| r.get(0))?.collect::<rusqlite::Result<Vec<i64>>>()?;
        ids
    };
    delete_entries(c, &ids)
}

/// Keeps the newest [`MAX_ACTIONS`] entries, none older than [`MAX_AGE_MS`], at most
/// [`MAX_JOURNAL_BYTES`] (oldest go first).
fn prune(c: &Connection, now: i64) -> Result<()> {
    let rows = {
        let mut stmt = c.prepare_cached("SELECT id, updated_at, bytes FROM undo_action ORDER BY id DESC")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
        rows
    };
    let mut total = 0i64;
    let mut victims = Vec::new();
    for (i, (id, updated, bytes)) in rows.into_iter().enumerate() {
        total += bytes;
        if i >= MAX_ACTIONS || updated < now - MAX_AGE_MS || total > MAX_JOURNAL_BYTES {
            victims.push(id);
        }
    }
    delete_entries(c, &victims)
}

// ---- timeline ---------------------------------------------------------------------------------

const ENTRY_COLS: &str = "id, scope, kind, label_key, label_args, state, changes, created_at, updated_at";

fn entry_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<UndoEntry> {
    let bad = |i: usize| rusqlite::Error::InvalidColumnType(i, "undo".into(), rusqlite::types::Type::Text);
    let scope = Scope::try_from(r.get::<_, String>(1)?).map_err(|_| bad(1))?;
    let kind = EntryKind::parse(&r.get::<_, String>(2)?).ok_or_else(|| bad(2))?;
    let args: String = r.get(4)?;
    let state = if r.get::<_, String>(5)? == "undone" { EntryState::Undone } else { EntryState::Done };
    Ok(UndoEntry {
        id: r.get(0)?,
        scope,
        kind,
        label_key: r.get(3)?,
        label_args: serde_json::from_str(&args).unwrap_or_default(),
        state,
        changes: r.get(6)?,
        created_at: r.get(7)?,
        updated_at: r.get(8)?,
    })
}

/// SQL condition: the entry is in the view of the window (`?1` = `session:<id>` or NULL).
const IN_VIEW: &str = "kind <> 'info' AND (scope IN ('data', 'settings', 'app') OR scope = ?1)";

fn view_param(session: Option<&str>) -> Option<String> {
    session.filter(|s| !s.is_empty()).map(|s| format!("session:{s}"))
}

/// The entry ⌘Z would undo.
fn top_done(c: &Connection, session: Option<&str>) -> Result<Option<UndoEntry>> {
    let sql = format!("SELECT {ENTRY_COLS} FROM undo_action WHERE state = 'done' AND {IN_VIEW} ORDER BY id DESC LIMIT 1");
    Ok(c.query_row(&sql, [view_param(session)], entry_row).optional()?)
}

/// The entry ⇧⌘Z would redo: the most recently undone one (a stack, also across scopes).
fn last_undone(c: &Connection, session: Option<&str>) -> Result<Option<UndoEntry>> {
    let sql = format!("SELECT {ENTRY_COLS} FROM undo_action WHERE state = 'undone' AND {IN_VIEW} ORDER BY undone_seq DESC, id ASC LIMIT 1");
    Ok(c.query_row(&sql, [view_param(session)], entry_row).optional()?)
}

/// The oldest undone entry (a History jump redoes in time order).
fn first_undone(c: &Connection, session: Option<&str>) -> Result<Option<UndoEntry>> {
    let sql = format!("SELECT {ENTRY_COLS} FROM undo_action WHERE state = 'undone' AND {IN_VIEW} ORDER BY id ASC LIMIT 1");
    Ok(c.query_row(&sql, [view_param(session)], entry_row).optional()?)
}

/// Undo/redo availability in the view of `session` (scopes data, settings, app, own session).
pub fn state(c: &Connection, session: Option<&str>) -> Result<UndoState> {
    let undo = top_done(c, session)?;
    let redo = last_undone(c, session)?;
    Ok(UndoState { can_undo: undo.is_some(), can_redo: redo.is_some(), undo, redo })
}

/// Rows the replay changed beyond the entry's own rows (schema-trigger cascades: e.g. the uids of a
/// document that were created outside any action and are deleted with it) join the entry, so the
/// opposite step restores them. Seen while undoing they are stored inverted (in redo direction).
fn keep_side_effects(c: &Connection, id: i64, direction: Direction) -> Result<()> {
    let (from, to, order) = match direction {
        Direction::Undo => ("new_row", "old_row", "DESC"),
        Direction::Redo => ("old_row", "new_row", "ASC"),
    };
    let added = c.execute(
        &format!(
            "INSERT INTO undo_change (action_id, tbl, rid, op, old_row, new_row)
             SELECT ?1, s.tbl, s.rid, CASE WHEN s.{from} IS NULL THEN 'insert' WHEN s.{to} IS NULL THEN 'delete' ELSE 'update' END, s.{from}, s.{to}
             FROM undo_change s
             WHERE s.action_id = -?1 AND NOT EXISTS (SELECT 1 FROM undo_change e WHERE e.action_id = ?1 AND e.tbl = s.tbl AND e.rid = s.rid)
             ORDER BY s.id {order}"
        ),
        [id],
    )?;
    c.execute("DELETE FROM undo_change WHERE action_id = ?1", [-id])?;
    if added > 0 {
        c.execute(
            "UPDATE undo_action SET
               changes = (SELECT count(*) FROM undo_change WHERE action_id = ?1),
               bytes = (SELECT coalesce(sum(length(CAST(coalesce(old_row, '') AS BLOB)) + length(CAST(coalesce(new_row, '') AS BLOB))), 0) FROM undo_change WHERE action_id = ?1)
             WHERE id = ?1",
            [id],
        )?;
    }
    Ok(())
}

/// Performs one step on `entry` in its own transaction; errors are the raw cause.
fn perform_raw(c: &mut Connection, mut entry: UndoEntry, direction: Direction) -> Result<Step> {
    let tx = c.transaction()?;
    tx.execute("DELETE FROM temp.undo_ctx", [])?;
    let payload: Option<String> = tx.query_row("SELECT payload FROM undo_action WHERE id = ?1", [entry.id], |r| r.get(0))?;
    let parse = |p: Option<&str>| serde_json::from_str::<Value>(p.unwrap_or("null")).map_err(|e| UserError::Invalid(e.to_string()));
    let mut ui = None;
    match entry.kind {
        EntryKind::Db => {
            // Cascades of the replay journal into a scratch context (`-id`), see keep_side_effects.
            tx.execute("INSERT INTO temp.undo_ctx (action_id) VALUES (?1)", [-entry.id])?;
            replay(&tx, entry.id, direction)?;
            tx.execute("DELETE FROM temp.undo_ctx", [])?;
            keep_side_effects(&tx, entry.id, direction)?;
        }
        EntryKind::Ui => {
            let p = parse(payload.as_deref())?;
            let kind = p.get("type").and_then(Value::as_str).unwrap_or_default().to_string();
            let key = if direction == Direction::Undo { "undo" } else { "redo" };
            ui = Some(UiApply { kind, payload: p.get(key).cloned().unwrap_or(Value::Null) });
        }
        EntryKind::Custom => {
            let op: CustomOp = serde_json::from_value(parse(payload.as_deref())?).map_err(|e| UserError::Invalid(e.to_string()))?;
            op.apply(direction)?;
        }
        EntryKind::Info => return Err(UserError::Invalid("this entry cannot be undone".into())),
    }
    let state = if direction == Direction::Undo { EntryState::Undone } else { EntryState::Done };
    tx.execute(
        "UPDATE undo_action SET state = ?2, coalesce_key = NULL,
           undone_seq = CASE WHEN ?2 = 'undone' THEN (SELECT coalesce(max(undone_seq), 0) + 1 FROM undo_action) END
         WHERE id = ?1",
        params![entry.id, state.as_str()],
    )?;
    // A step ends every merge in its scope: the next edit after an undo is a new entry.
    tx.execute("UPDATE undo_action SET coalesce_key = NULL WHERE scope = ?1 AND coalesce_key IS NOT NULL", [entry.scope.as_string()])?;
    tx.commit()?;
    entry.state = state;
    Ok(Step { entry, direction, ui })
}

/// A step that could not be performed: the entry and whether rows had changed under it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Failure {
    pub id: i64,
    pub conflict: bool,
}

fn failure(id: i64, e: &UserError) -> Failure {
    let conflict = matches!(e, UserError::Invalid(m) if m == CONFLICT);
    if !conflict {
        log::warn!("undo step of entry {id} failed: {e}");
    }
    Failure { id, conflict }
}

impl From<Failure> for UserError {
    /// `undo.conflict:<id>` or `undo.failed:<id>`: the UI offers to skip exactly that entry.
    fn from(f: Failure) -> Self {
        UserError::Invalid(format!("{}:{}", if f.conflict { CONFLICT } else { FAILED }, f.id))
    }
}

/// Performs one step; a failure names the entry (`undo.conflict:<id>` / `undo.failed:<id>`).
fn perform(c: &mut Connection, entry: UndoEntry, direction: Direction) -> Result<Step> {
    let id = entry.id;
    perform_raw(c, entry, direction).map_err(|e| failure(id, &e).into())
}

/// Undoes the newest `done` entry in the view of `session`; `None` if there is none.
pub fn undo_step(c: &mut Connection, session: Option<&str>) -> Result<Option<Step>> {
    match top_done(c, session)? {
        Some(e) => perform(c, e, Direction::Undo).map(Some),
        None => Ok(None),
    }
}

/// Redoes the most recently undone entry in the view of `session`; `None` if there is none.
pub fn redo_step(c: &mut Connection, session: Option<&str>) -> Result<Option<Step>> {
    match last_undone(c, session)? {
        Some(e) => perform(c, e, Direction::Redo).map(Some),
        None => Ok(None),
    }
}

/// Undoes entry `id` only if it is what ⌘Z would undo now in this view (a toast's "Undo"); `None`
/// if something else came first. Check and step happen under the same store lock.
pub fn undo_entry(c: &mut Connection, session: Option<&str>, id: i64) -> Result<Option<Step>> {
    match top_done(c, session)? {
        Some(e) if e.id == id => perform(c, e, Direction::Undo).map(Some),
        _ => Ok(None),
    }
}

/// Entries newest first, older than `before` (all if `None`), at most `limit` (≤ [`MAX_LIST`]).
/// Includes other sessions' entries (the UI greys them).
pub fn list(c: &Connection, session: Option<&str>, before: Option<i64>, limit: u32) -> Result<Vec<UndoEntry>> {
    let _ = session;
    let mut stmt = c.prepare(&format!("SELECT {ENTRY_COLS} FROM undo_action WHERE (?1 IS NULL OR id < ?1) ORDER BY id DESC LIMIT ?2"))?;
    let rows = stmt.query_map(params![before, limit.min(MAX_LIST)], entry_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// Result of a History jump: the steps performed, in order, and the step that stopped it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Jump {
    pub steps: Vec<Step>,
    /// The jump stopped here (the timeline stays where the last good step left it).
    pub failed: Option<Failure>,
}

/// History "go back to here": places the "now" line of `session`'s view **right after** entry
/// `target_id`. The target itself ends up done (redone if it was undone, never undone); every
/// undoable entry in the view newer than the target ends up undone, every undone one up to and
/// including the target is redone. Undo steps run newest first, then redo steps oldest first
/// (≤ [`MAX_JUMP`] steps); returns them in that order. The target may be an `info` entry (only
/// its position counts). Stops at the first failing step and names it in [`Jump::failed`].
pub fn jump(c: &mut Connection, session: Option<&str>, target_id: i64) -> Result<Jump> {
    let visible = "SELECT id FROM undo_action WHERE id = ?2 AND (scope IN ('data', 'settings', 'app') OR scope = ?1)";
    let target: i64 = c.query_row(visible, params![view_param(session), target_id], |r| r.get(0)).optional()?.ok_or(UserError::NotFound)?;
    let mut steps = Vec::new();
    while steps.len() < MAX_JUMP {
        let next = match top_done(c, session)?.filter(|e| e.id > target) {
            Some(e) => Some((e, Direction::Undo)),
            None => first_undone(c, session)?.filter(|e| e.id <= target).map(|e| (e, Direction::Redo)),
        };
        let Some((entry, direction)) = next else { break };
        let id = entry.id;
        match perform_raw(c, entry, direction) {
            Ok(s) => steps.push(s),
            Err(e) => return Ok(Jump { steps, failed: Some(failure(id, &e)) }),
        }
    }
    Ok(Jump { steps, failed: None })
}

/// Sets the state of a `ui` entry without replaying it (its handler failed: revert the step).
pub fn mark(c: &Connection, id: i64, state: EntryState) -> Result<()> {
    let n = c.execute("UPDATE undo_action SET state = ?2 WHERE id = ?1 AND kind = 'ui'", params![id, state.as_str()])?;
    if n == 0 {
        return Err(UserError::NotFound);
    }
    Ok(())
}

/// "Skip this entry" after a conflict: the entry stays in History but can no longer be undone.
pub fn skip(c: &Connection, id: i64) -> Result<()> {
    let args: String = c
        .query_row("SELECT label_args FROM undo_action WHERE id = ?1 AND kind <> 'info'", [id], |r| r.get(0))
        .optional()?
        .ok_or(UserError::NotFound)?;
    let mut args: Map<String, Value> = serde_json::from_str(&args).unwrap_or_default();
    args.insert("skipped".into(), Value::Bool(true));
    c.execute("DELETE FROM undo_change WHERE action_id = ?1", [id])?;
    c.execute(
        "UPDATE undo_action SET kind = 'info', state = 'done', payload = NULL, bytes = 0, coalesce_key = NULL, label_args = ?2 WHERE id = ?1",
        params![id, Value::Object(args).to_string()],
    )?;
    Ok(())
}

/// Ends coalescing (an editor lost focus): the next edit starts a new entry. Practice sessions
/// ([`PRACTICE_PREFIX`]) keep merging.
pub fn seal(c: &Connection) -> Result<()> {
    c.execute("UPDATE undo_action SET coalesce_key = NULL WHERE coalesce_key IS NOT NULL AND coalesce_key NOT LIKE 'practice:%'", [])?;
    Ok(())
}

/// Deletes the whole timeline (History › Clear; not undoable).
pub fn clear(c: &Connection) -> Result<()> {
    c.execute_batch("DELETE FROM undo_change; DELETE FROM undo_action;")?;
    Ok(())
}
