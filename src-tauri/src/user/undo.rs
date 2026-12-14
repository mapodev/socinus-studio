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

// ---- installing the journal -------------------------------------------------------------------

/// Quoted SQL identifier.
fn ident(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

/// Quoted SQL string literal.
fn lit(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

/// Columns of a journaled table (`PRAGMA table_info`).
#[derive(Debug, Clone)]
struct TableInfo {
    cols: Vec<String>,
    /// The table has an `INTEGER PRIMARY KEY` column (an alias of the rowid).
    rowid_alias: bool,
}

fn table_info(c: &Connection, table: &str) -> Result<TableInfo> {
    let mut stmt = c.prepare("SELECT name, upper(type), pk FROM pragma_table_info(?1) ORDER BY cid")?;
    let rows = stmt
        .query_map([table], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if rows.is_empty() {
        return Err(conflict());
    }
    let pks: Vec<&(String, String, i64)> = rows.iter().filter(|r| r.2 > 0).collect();
    let rowid_alias = pks.len() == 1 && pks[0].1 == "INTEGER";
    Ok(TableInfo { cols: rows.into_iter().map(|r| r.0).collect(), rowid_alias })
}

/// User tables of `main` whose writes are journaled.
fn journaled_tables(c: &Connection) -> Result<Vec<String>> {
    let mut stmt = c.prepare("SELECT name, coalesce(sql, '') FROM main.sqlite_master WHERE type = 'table' ORDER BY name")?;
    let all = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
    let is_virtual = |sql: &str| sql.trim_start().to_ascii_uppercase().starts_with("CREATE VIRTUAL");
    let shadow_prefixes: Vec<String> = all.iter().filter(|(_, sql)| is_virtual(sql)).map(|(n, _)| format!("{n}_")).collect();
    Ok(all
        .into_iter()
        .filter(|(name, sql)| {
            let words: Vec<String> = sql.to_ascii_uppercase().split(|ch: char| !ch.is_ascii_alphanumeric() && ch != '_').map(str::to_string).collect();
            let without_rowid = words.iter().filter(|w| !w.is_empty()).collect::<Vec<_>>().windows(2).any(|w| w[0] == "WITHOUT" && w[1] == "ROWID");
            !name.starts_with("sqlite_")
                && !EXCLUDED.contains(&name.as_str())
                && !is_virtual(sql)
                && !shadow_prefixes.iter().any(|p| name.starts_with(p.as_str()))
                && !without_rowid
        })
        .map(|(name, _)| name)
        .collect())
}

/// SQL expression building the JSON object of a row (`prefix` `NEW.`, `OLD.` or empty). Blobs
/// become `["<hex>"]`; everything else is `json_quote`d, so the text is deterministic.
fn row_json(cols: &[String], prefix: &str) -> String {
    let mut s = String::from("'{'");
    for (i, c) in cols.iter().enumerate() {
        let key = format!("{}{}:", if i > 0 { "," } else { "" }, Value::from(c.as_str()));
        let x = format!("{prefix}{}", ident(c));
        s.push_str(&format!(" || {} || CASE typeof({x}) WHEN 'blob' THEN '[\"' || hex({x}) || '\"]' ELSE json_quote({x}) END", lit(&key)));
    }
    s.push_str(" || '}'");
    s
}

fn triggers_sql(n: usize, table: &str, cols: &[String]) -> String {
    let t = ident(table);
    let tl = lit(table);
    let ctx = "(SELECT action_id FROM undo_ctx)";
    // Journaling is on while a context is set and its caps are not exceeded (then `over` stops it
    // and `finish` keeps the action as "too large to undo").
    let on = "(SELECT action_id FROM undo_ctx WHERE over = 0)";
    let new = row_json(cols, "NEW.");
    let old = row_json(cols, "OLD.");
    let diff = cols.iter().map(|c| format!("OLD.{0} IS NOT NEW.{0}", ident(c))).collect::<Vec<_>>().join(" OR ");
    // The newest change of the action is an insert/update of the same row: merge into it.
    let last_same = format!(
        "SELECT 1 FROM undo_change WHERE id = (SELECT max(id) FROM undo_change WHERE action_id = {ctx})
           AND tbl = {tl} AND rid = NEW.rowid AND op IN ('insert', 'update')"
    );
    let ins = "INSERT INTO undo_change (action_id, tbl, rid, op, old_row, new_row)";
    let len = "length(CAST(coalesce(old_row, '') AS BLOB)) + length(CAST(coalesce(new_row, '') AS BLOB))";
    // Counts the `k` change rows just inserted and switches journaling off over the caps.
    let count = |k: usize| {
        format!(
            "UPDATE undo_ctx SET n = n + 1, rows = rows + {k},
               bytes = bytes + (SELECT coalesce(sum({len}), 0) FROM undo_change WHERE id > last_insert_rowid() - {k});
             UPDATE undo_ctx SET over = 1 WHERE rows > max_rows OR bytes > max_bytes;"
        )
    };
    let (one, two) = (count(1), count(2));
    format!(
        "CREATE TEMP TRIGGER \"undo_{n}_i\" AFTER INSERT ON main.{t} WHEN {on} IS NOT NULL BEGIN
           {ins} VALUES ({ctx}, {tl}, NEW.rowid, 'insert', NULL, {new});
           {one}
         END;
         CREATE TEMP TRIGGER \"undo_{n}_u\" AFTER UPDATE ON main.{t} WHEN {on} IS NOT NULL AND OLD.rowid = NEW.rowid AND ({diff}) BEGIN
           UPDATE undo_change SET new_row = {new} WHERE EXISTS ({last_same}) AND id = (SELECT max(id) FROM undo_change WHERE action_id = {ctx});
           {ins} SELECT {ctx}, {tl}, NEW.rowid, 'update', {old}, {new} WHERE NOT EXISTS ({last_same});
           UPDATE undo_ctx SET n = n + 1, rows = rows + changes(),
             bytes = bytes + CASE WHEN changes() > 0 THEN (SELECT {len} FROM undo_change WHERE id = last_insert_rowid()) ELSE 0 END;
           UPDATE undo_ctx SET over = 1 WHERE rows > max_rows OR bytes > max_bytes;
         END;
         CREATE TEMP TRIGGER \"undo_{n}_r\" AFTER UPDATE ON main.{t} WHEN {on} IS NOT NULL AND OLD.rowid IS NOT NEW.rowid BEGIN
           {ins} VALUES ({ctx}, {tl}, OLD.rowid, 'delete', {old}, NULL);
           {ins} VALUES ({ctx}, {tl}, NEW.rowid, 'insert', NULL, {new});
           {two}
         END;
         CREATE TEMP TRIGGER \"undo_{n}_d\" AFTER DELETE ON main.{t} WHEN {on} IS NOT NULL BEGIN
           {ins} VALUES ({ctx}, {tl}, OLD.rowid, 'delete', {old}, NULL);
           {one}
         END;"
    )
}

/// Installs the journal on a migrated connection ([`attach`]), then clears leftovers of a crash and
/// prunes the timeline (start of the app).
pub fn install(c: &Connection) -> Result<()> {
    attach(c)?;
    // Leftovers of a crash during `action_mut`, then the limits.
    c.execute_batch(
        "DELETE FROM undo_action WHERE kind = 'db' AND NOT EXISTS (SELECT 1 FROM undo_change WHERE action_id = undo_action.id);
         DELETE FROM undo_change WHERE action_id NOT IN (SELECT id FROM undo_action);",
    )?;
    prune(c, now_ms())
}

/// The journal of one connection, without writing to the database: TEMP triggers on every user
/// table, the journaling context `temp.undo_ctx`, `recursive_triggers` (so `REPLACE` deletions
/// are journaled too). Every connection that writes user data passes through it; a second process
/// (the MCP server) attaches only, so it never deletes an action the app has open.
pub fn attach(c: &Connection) -> Result<()> {
    // `recursive_triggers`: without it a `REPLACE` deletes the old row without firing the delete
    // trigger, so the journal would miss it (test `replace_deletions_are_journaled`). It also lets
    // self-referencing cascades (a tree deleting its children) run to the leaves.
    // `secure_delete`: the text of deleted journal rows (old note versions) is overwritten on disk.
    c.execute_batch("PRAGMA recursive_triggers = ON; PRAGMA secure_delete = ON;")?;
    let old: Vec<String> = {
        let mut stmt = c.prepare("SELECT name FROM temp.sqlite_master WHERE type = 'trigger' AND name LIKE 'undo\\_%' ESCAPE '\\'")?;
        let rows = stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
        rows
    };
    for name in old {
        c.execute_batch(&format!("DROP TRIGGER IF EXISTS temp.{}", ident(&name)))?;
    }
    // The journaling context of this connection: the action, its counters and caps.
    c.execute_batch(
        "DROP TABLE IF EXISTS temp.undo_ctx;
         CREATE TEMP TABLE undo_ctx (
           action_id INTEGER NOT NULL,
           n         INTEGER NOT NULL DEFAULT 0,
           rows      INTEGER NOT NULL DEFAULT 0,
           bytes     INTEGER NOT NULL DEFAULT 0,
           max_rows  INTEGER NOT NULL DEFAULT 9223372036854775807,
           max_bytes INTEGER NOT NULL DEFAULT 9223372036854775807,
           over      INTEGER NOT NULL DEFAULT 0);",
    )?;
    for (n, table) in journaled_tables(c)?.iter().enumerate() {
        let info = table_info(c, table)?;
        c.execute_batch(&triggers_sql(n, table, &info.cols))?;
    }
    Ok(())
}

fn installed(c: &Connection) -> Result<bool> {
    Ok(c.query_row("SELECT EXISTS (SELECT 1 FROM temp.sqlite_master WHERE type = 'table' AND name = 'undo_ctx')", [], |r| r.get(0))?)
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

// ---- replay -------------------------------------------------------------------------------------

/// A JSON value (as written by [`row_json`]) as SQL value.
fn sql_value(v: &Value) -> Result<SqlValue> {
    Ok(match v {
        Value::Null => SqlValue::Null,
        Value::Bool(b) => SqlValue::Integer(*b as i64),
        Value::Number(n) => match n.as_i64() {
            Some(i) => SqlValue::Integer(i),
            None => SqlValue::Real(n.as_f64().ok_or_else(conflict)?),
        },
        Value::String(s) => SqlValue::Text(s.clone()),
        Value::Array(a) => match a.as_slice() {
            [Value::String(hex)] => SqlValue::Blob(unhex(hex).ok_or_else(conflict)?),
            _ => return Err(conflict()),
        },
        Value::Object(_) => return Err(conflict()),
    })
}

fn unhex(s: &str) -> Option<Vec<u8>> {
    if s.len() % 2 != 0 {
        return None;
    }
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(s.get(i..i + 2)?, 16).ok()).collect()
}

fn parse_row(s: Option<&str>) -> Result<Option<Map<String, Value>>> {
    match s {
        None => Ok(None),
        Some(s) => match serde_json::from_str::<Value>(s) {
            Ok(Value::Object(m)) => Ok(Some(m)),
            _ => Err(conflict()),
        },
    }
}

fn current_row(c: &Connection, table: &str, info: &TableInfo, rid: i64) -> Result<Option<Map<String, Value>>> {
    let sql = format!("SELECT {} FROM main.{} WHERE rowid = ?1", row_json(&info.cols, ""), ident(table));
    let s: Option<String> = c.prepare_cached(&sql)?.query_row([rid], |r| r.get(0)).optional()?;
    parse_row(s.as_deref())
}

/// The current row is in the state `want` (`None`: absent); only the recorded columns count.
fn same(cur: &Option<Map<String, Value>>, want: &Option<Map<String, Value>>, info: &TableInfo) -> bool {
    match (cur, want) {
        (None, None) => true,
        (Some(cur), Some(want)) => info.cols.iter().filter(|c| want.contains_key(c.as_str())).all(|c| cur.get(c) == want.get(c)),
        _ => false,
    }
}

/// Writes `to` (`None`: delete) to the row `rid`, using only column names of `info`. An insert
/// into a table without rowid alias keeps `rid` unless `new_rowid` (then returns the new rowid).
fn write_row(c: &Connection, table: &str, info: &TableInfo, rid: i64, exists: bool, to: Option<&Map<String, Value>>, new_rowid: bool) -> Result<i64> {
    let t = ident(table);
    let Some(to) = to else {
        c.prepare_cached(&format!("DELETE FROM main.{t} WHERE rowid = ?1"))?.execute([rid])?;
        return Ok(rid);
    };
    let mut cols: Vec<String> = Vec::new();
    let mut vals: Vec<SqlValue> = Vec::new();
    for col in &info.cols {
        if let Some(v) = to.get(col.as_str()) {
            cols.push(ident(col));
            vals.push(sql_value(v)?);
        }
    }
    let sql = if exists {
        if cols.is_empty() {
            return Ok(rid);
        }
        let set = cols.iter().enumerate().map(|(i, c)| format!("{c} = ?{}", i + 1)).collect::<Vec<_>>().join(", ");
        vals.push(SqlValue::Integer(rid));
        format!("UPDATE main.{t} SET {set} WHERE rowid = ?{}", vals.len())
    } else {
        if !info.rowid_alias && !new_rowid {
            cols.push("rowid".into());
            vals.push(SqlValue::Integer(rid));
        }
        let marks = (1..=cols.len()).map(|i| format!("?{i}")).collect::<Vec<_>>().join(", ");
        format!("INSERT INTO main.{t} ({}) VALUES ({marks})", cols.join(", "))
    };
    c.prepare_cached(&sql)?.execute(params_from_iter(vals))?;
    Ok(if exists || !new_rowid { rid } else { c.last_insert_rowid() })
}

/// Replays the journal of a `db` entry backwards (undo) or forwards (redo).
fn replay(c: &Connection, action_id: i64, direction: Direction) -> Result<()> {
    let order = if direction == Direction::Undo { "DESC" } else { "ASC" };
    let changes = {
        let mut stmt = c.prepare(&format!("SELECT tbl, rid, old_row, new_row FROM undo_change WHERE action_id = ?1 ORDER BY id {order}"))?;
        let rows = stmt
            .query_map([action_id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, Option<String>>(2)?, r.get::<_, Option<String>>(3)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        rows
    };
    let tables: HashSet<String> = journaled_tables(c)?.into_iter().collect();
    let mut infos: HashMap<String, TableInfo> = HashMap::new();
    let mut moved: HashMap<(String, i64), i64> = HashMap::new();
    for (table, rid, old, new) in changes {
        let rid = moved.get(&(table.clone(), rid)).copied().unwrap_or(rid);
        if !tables.contains(&table) {
            return Err(conflict());
        }
        if !infos.contains_key(&table) {
            infos.insert(table.clone(), table_info(c, &table)?);
        }
        let info = &infos[&table];
        let (old, new) = (parse_row(old.as_deref())?, parse_row(new.as_deref())?);
        let (from, to) = match direction {
            Direction::Undo => (new, old),
            Direction::Redo => (old, new),
        };
        let cur = current_row(c, &table, info, rid)?;
        if same(&cur, &to, info) {
            continue; // already there (a cascade of an earlier change)
        }
        // A table without rowid alias (item_uid, tag_link, ...) hands a freed rowid to the next new
        // row: a row coming back whose rowid another row took meanwhile gets a new rowid (its key
        // columns still decide: a duplicate key is a conflict). The journal of the same row in
        // this entry and on the side of the timeline being walked towards follows it.
        let new_rowid = !info.rowid_alias && from.is_none() && cur.is_some() && to.is_some();
        if !new_rowid && !same(&cur, &from, info) {
            return Err(conflict());
        }
        let as_constraint = |e| match e {
            UserError::Sql(rusqlite::Error::SqliteFailure(f, _)) if f.code == rusqlite::ErrorCode::ConstraintViolation => conflict(),
            e => e,
        };
        let at = write_row(c, &table, info, rid, !new_rowid && cur.is_some(), to.as_ref(), new_rowid).map_err(as_constraint)?;
        if at != rid {
            let older = if direction == Direction::Undo { "action_id BETWEEN 1 AND ?4" } else { "action_id >= ?4" };
            c.execute(&format!("UPDATE undo_change SET rid = ?3 WHERE tbl = ?1 AND rid = ?2 AND {older}"), params![table, rid, at, action_id])?;
            moved.insert((table.clone(), rid), at);
        }
    }
    Ok(())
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::user::drill::{self, DrillCard};
    use crate::user::{backup, model, open_db, open_memory, pack, plans, safety};

    fn bible() -> Anchor {
        Anchor::Bible { version: None, canon_from: 45_008_028, canon_to: 45_008_028, word_from: None, word_to: None }
    }

    fn verse(n: i64) -> Anchor {
        Anchor::Bible { version: None, canon_from: 43_003_000 + n, canon_to: 43_003_000 + n, word_from: None, word_to: None }
    }

    fn highlights(c: &Connection) -> i64 {
        count(c, "SELECT count(*) FROM highlight")
    }

    fn count(c: &Connection, sql: &str) -> i64 {
        c.query_row(sql, [], |r| r.get(0)).unwrap()
    }

    /// Every journaled row of the database (with its rowid), for before/after comparisons.
    fn dump(c: &Connection) -> Vec<String> {
        let mut out = Vec::new();
        for t in journaled_tables(c).unwrap() {
            let info = table_info(c, &t).unwrap();
            let sql = format!("SELECT rowid, {} FROM main.{} ORDER BY rowid", row_json(&info.cols, ""), ident(&t));
            let mut stmt = c.prepare(&sql).unwrap();
            let rows = stmt.query_map([], |r| Ok(format!("{t}#{}:{}", r.get::<_, i64>(0)?, r.get::<_, String>(1)?))).unwrap();
            out.extend(rows.map(|r| r.unwrap()));
        }
        out
    }

    /// Runs one action, then checks that undo restores the rows exactly (same rowids) and redo
    /// brings the change back.
    fn round_trip<R>(c: &mut Connection, label: &'static str, run: impl FnOnce(&mut Connection) -> R) {
        let before = dump(c);
        run(c);
        let after = dump(c);
        assert_ne!(before, after, "{label} changed nothing");
        let step = undo_step(c, None).unwrap().expect(label);
        assert_eq!(step.entry.label_key, label);
        assert_eq!(dump(c), before, "undo {label}");
        let step = redo_step(c, None).unwrap().expect(label);
        assert_eq!(step.direction, Direction::Redo);
        assert_eq!(dump(c), after, "redo {label}");
    }

    fn act<T>(c: &mut Connection, label: &'static str, f: impl FnOnce(&Transaction<'_>) -> Result<T>) -> T {
        action(c, Act::new(label), f).unwrap()
    }

    fn act_mut<T>(c: &mut Connection, label: &'static str, f: impl FnOnce(&mut Connection) -> Result<T>) -> T {
        action_mut(c, Act::new(label), f).unwrap()
    }

    fn ui(kind: &str, scope: &str, undo: i64, redo: i64, coalesce: Option<&str>) -> UiEntry {
        serde_json::from_value(serde_json::json!({
            "type": kind, "labelKey": "undo.settings.change", "scope": scope, "undo": undo, "redo": redo, "coalesceKey": coalesce
        }))
        .unwrap()
    }

    #[test]
    fn action_runs_the_closure_and_commits() {
        let mut c = open_memory().unwrap();
        let act = Act::new("undo.highlight.add").anchor(&bible());
        let h = action(&mut c, act, |tx| model::add_highlight(tx, &bible(), "yellow", "fill")).unwrap();
        assert!(h.id > 0);
        assert_eq!(highlights(&c), 1);
        let s = state(&c, None).unwrap();
        assert!(s.can_undo);
        assert_eq!(s.undo.unwrap().label_args["anchor"]["canonFrom"], 45_008_028);
    }

    #[test]
    fn failing_action_rolls_back_and_leaves_no_journal() {
        let mut c = open_memory().unwrap();
        let r: Result<()> = action(&mut c, Act::new("undo.highlight.add"), |tx| {
            model::add_highlight(tx, &bible(), "yellow", "fill")?;
            Err(UserError::Invalid("boom".into()))
        });
        assert!(r.is_err());
        assert_eq!(highlights(&c), 0);
        // A model function that fails inside its own transaction.
        assert!(action_mut(&mut c, Act::new("undo.note.edit"), |c| model::update_note(c, 99, "x", &[])).is_err());
        assert_eq!(count(&c, "SELECT count(*) FROM undo_action"), 0);
        assert_eq!(count(&c, "SELECT count(*) FROM undo_change"), 0);
        assert_eq!(count(&c, "SELECT count(*) FROM temp.undo_ctx"), 0);
        // The next action is journaled normally.
        act(&mut c, "undo.highlight.add", |tx| model::add_highlight(tx, &bible(), "yellow", "fill"));
        assert_eq!(count(&c, "SELECT count(*) FROM undo_change"), 1);
    }

    #[test]
    fn an_action_that_changes_nothing_is_not_recorded() {
        let mut c = open_memory().unwrap();
        let h = act(&mut c, "undo.highlight.add", |tx| model::add_highlight(tx, &bible(), "yellow", "fill"));
        // The row is written but does not change.
        act(&mut c, "undo.highlight.change", |tx| Ok(tx.execute("UPDATE highlight SET color = color WHERE id = ?1", [h.id])?));
        assert_eq!(count(&c, "SELECT count(*) FROM undo_action"), 1);
    }

    #[test]
    fn every_kind_of_user_data_round_trips() {
        let mut c = open_memory().unwrap();
        // highlights
        let h = act(&mut c, "undo.highlight.add", |tx| model::add_highlight(tx, &bible(), "yellow", "fill"));
        round_trip(&mut c, "undo.highlight.change", |c| {
            act(c, "undo.highlight.change", |tx| model::update_highlight(tx, h.id, "green", "underline"));
        });
        round_trip(&mut c, "undo.highlight.delete", |c| act(c, "undo.highlight.delete", |tx| model::delete_highlight(tx, h.id)));
        // notes with tags
        round_trip(&mut c, "undo.note.add", |c| {
            act_mut(c, "undo.note.add", |c| model::add_note(c, &verse(16), "Love", &["grace".into(), "John".into()]));
        });
        let note: i64 = c.query_row("SELECT max(id) FROM note", [], |r| r.get(0)).unwrap();
        round_trip(&mut c, "undo.note.edit", |c| {
            act_mut(c, "undo.note.edit", |c| model::update_note(c, note, "Love of God", &["grace".into(), "faith".into()]));
        });
        round_trip(&mut c, "undo.note.delete", |c| act(c, "undo.note.delete", |tx| model::delete_note(tx, note)));
        // folders and documents
        let f = act(&mut c, "undo.folder.create", |tx| model::create_folder(tx, "Romans"));
        round_trip(&mut c, "undo.folder.rename", |c| {
            act(c, "undo.folder.rename", |tx| model::rename_folder(tx, f.id, "Römer"));
        });
        let doc = serde_json::json!({ "type": "doc", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "Grace" }] }] });
        round_trip(&mut c, "undo.doc.create", |c| {
            act_mut(c, "undo.doc.create", |c| model::create_document(c, "note", Some(f.id), "Grace", &doc, &["grace".into()]));
        });
        let d: i64 = c.query_row("SELECT max(id) FROM note_document", [], |r| r.get(0)).unwrap();
        round_trip(&mut c, "undo.doc.move", |c| act(c, "undo.doc.move", |tx| model::move_document(tx, d, None)));
        round_trip(&mut c, "undo.folder.delete", |c| act(c, "undo.folder.delete", |tx| model::delete_folder(tx, f.id)));
        // tags
        let tag: i64 = c.query_row("SELECT id FROM tag WHERE name = 'grace'", [], |r| r.get(0)).unwrap();
        round_trip(&mut c, "undo.tag.rename", |c| act_mut(c, "undo.tag.rename", |c| model::rename_tag(c, tag, "Gnade")));
        round_trip(&mut c, "undo.tag.delete", |c| act(c, "undo.tag.delete", |tx| model::delete_tag(tx, tag)));
        // verse lists
        let col = act(&mut c, "undo.list.create", |tx| model::create_collection(tx, "Love", ""));
        let a = act(&mut c, "undo.list.add-item", |tx| model::add_item(tx, col.id, &verse(16), "a"));
        let b = act(&mut c, "undo.list.add-item", |tx| model::add_item(tx, col.id, &verse(17), "b"));
        round_trip(&mut c, "undo.list.edit", |c| {
            act(c, "undo.list.edit", |tx| model::update_collection(tx, col.id, "Liebe", "1 Joh 4"));
        });
        round_trip(&mut c, "undo.list.reorder-items", |c| {
            act_mut(c, "undo.list.reorder-items", |c| model::reorder_items(c, col.id, &[b.id, a.id]));
        });
        round_trip(&mut c, "undo.list.edit-item", |c| act(c, "undo.list.edit-item", |tx| model::update_item(tx, a.id, "first")));
        round_trip(&mut c, "undo.list.remove-item", |c| act(c, "undo.list.remove-item", |tx| model::remove_item(tx, a.id)));
        act(&mut c, "undo.list.create", |tx| model::create_collection(tx, "Faith", ""));
        let ids: Vec<i64> = c.prepare("SELECT id FROM collection ORDER BY id DESC").unwrap().query_map([], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect();
        round_trip(&mut c, "undo.list.reorder", |c| act_mut(c, "undo.list.reorder", |c| model::reorder_collections(c, &ids)));
        round_trip(&mut c, "undo.list.delete", |c| act(c, "undo.list.delete", |tx| model::delete_collection(tx, col.id)));
        // bookmarks and visited passages
        let bm = act(&mut c, "undo.bookmark.add", |tx| model::add_bookmark(tx, &verse(3), "x"));
        round_trip(&mut c, "undo.bookmark.delete", |c| act(c, "undo.bookmark.delete", |tx| model::delete_bookmark(tx, bm.id)));
        for n in 1..=3 {
            model::add_history(&c, &verse(n)).unwrap();
        }
        round_trip(&mut c, "undo.history.clear", |c| act(c, "undo.history.clear", |tx| model::clear_history(tx)));
        // reading plans (text primary keys, implicit rowids)
        round_trip(&mut c, "undo.plan.start", |c| {
            act(c, "undo.plan.start", |tx| plans::start(tx, "nt-90", 20_000));
        });
        round_trip(&mut c, "undo.plan.mark", |c| {
            act(c, "undo.plan.mark", |tx| plans::set_day(tx, "nt-90", 2, true));
        });
        round_trip(&mut c, "undo.plan.pause", |c| {
            act(c, "undo.plan.pause", |tx| plans::set_active(tx, "nt-90", false));
        });
        round_trip(&mut c, "undo.plan.remove", |c| act(c, "undo.plan.remove", |tx| plans::remove(tx, "nt-90")));
        // objection trainer (REAL column)
        let card = DrillCard {
            card_id: "trinity:f".into(),
            ease: 2.36,
            interval: 3,
            reps: 1,
            lapses: 0,
            due_day: 20_003,
            last_day: 20_000,
            last_grade: 2,
            updated_at: 0,
        };
        round_trip(&mut c, "undo.drill.practice", |c| {
            act(c, "undo.drill.practice", |tx| drill::save(tx, &card));
        });
        round_trip(&mut c, "undo.drill.reset", |c| {
            act(c, "undo.drill.reset", |tx| drill::reset(tx, None));
        });
    }

    #[test]
    fn deleting_a_document_comes_back_with_tags_folder_and_uid() {
        let mut c = open_memory().unwrap();
        let f = model::create_folder(&c, "Romans").unwrap();
        let doc = serde_json::json!({ "type": "doc", "content": [] });
        let d = model::create_document(&mut c, "note", Some(f.id), "Grace", &doc, &["grace".into(), "faith".into()]).unwrap();
        let uid = pack::ensure_uid(&c, pack::OWNER_DOCUMENT, d.id).unwrap();
        let links = |c: &Connection| count(c, &format!("SELECT count(*) FROM tag_link WHERE owner = 'document' AND owner_id = {}", d.id));
        let uids = |c: &Connection| count(c, &format!("SELECT count(*) FROM item_uid WHERE owner = 'document' AND owner_id = {}", d.id));
        let before = dump(&c);
        act(&mut c, "undo.doc.delete", |tx| model::delete_document(tx, d.id));
        assert_eq!((links(&c), uids(&c), count(&c, "SELECT count(*) FROM tag")), (0, 0, 0));
        let step = undo_step(&mut c, None).unwrap().unwrap();
        assert_eq!(step.entry.changes, 6); // document, 2 links, uid, 2 orphaned tags
        assert_eq!(dump(&c), before);
        let back = model::get_document(&c, d.id).unwrap();
        assert_eq!((back.folder_id, back.tags.len()), (Some(f.id), 2));
        assert_eq!(pack::find_uid(&c, pack::OWNER_DOCUMENT, &uid).unwrap(), Some(d.id));
        redo_step(&mut c, None).unwrap().unwrap();
        assert_eq!((links(&c), uids(&c)), (0, 0));
        assert!(model::get_document(&c, d.id).is_err());
    }

    #[test]
    fn replace_deletions_are_journaled() {
        let mut c = open_memory().unwrap();
        c.execute("INSERT INTO item_uid (owner, uid, owner_id) VALUES ('note', 'abcdef0123', 1)", []).unwrap();
        let before = dump(&c);
        act(&mut c, "undo.pack.import", |tx| {
            Ok(tx.execute("INSERT OR REPLACE INTO item_uid (owner, uid, owner_id) VALUES ('note', 'abcdef0123', 2)", [])?)
        });
        undo_step(&mut c, None).unwrap().unwrap();
        assert_eq!(dump(&c), before);
    }

    #[test]
    fn a_new_action_clears_the_redo_branch_of_its_scope_only() {
        let mut c = open_memory().unwrap();
        act(&mut c, "undo.highlight.add", |tx| model::add_highlight(tx, &verse(1), "yellow", "fill"));
        let s = record_ui(&c, &ui("settings.patch", "settings", 1, 2, None)).unwrap();
        assert_eq!(undo_step(&mut c, None).unwrap().unwrap().entry.id, s);
        assert_eq!(undo_step(&mut c, None).unwrap().unwrap().entry.label_key, "undo.highlight.add");
        assert_eq!(highlights(&c), 0);
        // New data action: the undone highlight can no longer be redone, the setting can.
        act(&mut c, "undo.bookmark.add", |tx| model::add_bookmark(tx, &verse(2), ""));
        let redo = redo_step(&mut c, None).unwrap().unwrap();
        assert_eq!(redo.entry.id, s);
        assert_eq!(redo.ui.unwrap().payload, 2);
        assert!(redo_step(&mut c, None).unwrap().is_none());
        assert_eq!(count(&c, "SELECT count(*) FROM undo_action WHERE label_key = 'undo.highlight.add'"), 0);
        // An info entry (a file was written) keeps the redo branch.
        undo_step(&mut c, None).unwrap().unwrap();
        record_info(&c, Act::new("undo.export.pdf").scope(Scope::Settings)).unwrap();
        assert!(state(&c, None).unwrap().can_redo);
    }

    #[test]
    fn fifty_autosaves_become_one_entry_with_the_first_old_row() {
        let mut c = open_memory().unwrap();
        let text = |s: &str| serde_json::json!({ "type": "doc", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": s }] }] });
        let d = model::create_document(&mut c, "note", None, "Romans", &text("start"), &["tag".into()]).unwrap();
        let save = |c: &mut Connection, s: String| {
            let act = Act::new("undo.doc.edit").arg("title", "Romans").coalesce(format!("doc:{}", d.id));
            action_mut(c, act, |c| model::update_document(c, d.id, "Romans", &text(&s), &["tag".into()])).unwrap();
        };
        for i in 0..50 {
            save(&mut c, format!("typing {i}"));
        }
        assert_eq!(count(&c, "SELECT count(*) FROM undo_action"), 1);
        assert_eq!(count(&c, "SELECT count(*) FROM undo_change"), 1);
        let old: String = c.query_row("SELECT old_row FROM undo_change", [], |r| r.get(0)).unwrap();
        assert!(old.contains("start") && !old.contains("typing"));
        undo_step(&mut c, None).unwrap().unwrap();
        assert_eq!(model::get_document(&c, d.id).unwrap().doc, text("start"));
        redo_step(&mut c, None).unwrap().unwrap();
        assert_eq!(model::get_document(&c, d.id).unwrap().doc, text("typing 49"));
        // After a step, after `seal` (editor blur) and after the time window a new entry starts.
        save(&mut c, "a".into());
        assert_eq!(count(&c, "SELECT count(*) FROM undo_action"), 2);
        seal(&c).unwrap();
        save(&mut c, "b".into());
        assert_eq!(count(&c, "SELECT count(*) FROM undo_action"), 3);
        c.execute("UPDATE undo_action SET updated_at = updated_at - ?1", [COALESCE_MS + 1]).unwrap();
        save(&mut c, "c".into());
        assert_eq!(count(&c, "SELECT count(*) FROM undo_action"), 4);
        save(&mut c, "d".into());
        assert_eq!(count(&c, "SELECT count(*) FROM undo_action"), 4);
    }

    #[test]
    fn autosave_of_a_200_kb_document_stays_fast() {
        let mut c = open_memory().unwrap();
        let big = |i: usize| {
            let para = format!("{i} Lorem ipsum dolor sit amet, \"quoted\" text ünd Umlaute. ");
            let text: String = para.repeat(200_000 / para.len());
            serde_json::json!({ "type": "doc", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": text }] }] })
        };
        let d = model::create_document(&mut c, "note", None, "Big", &big(0), &[]).unwrap();
        let docs: Vec<Value> = (1..=41).map(big).collect();
        let time = |c: &mut Connection, journal: bool, docs: &[Value]| {
            let mut ms: Vec<f64> = Vec::new();
            for doc in docs {
                let t = std::time::Instant::now();
                if journal {
                    let act = Act::new("undo.doc.edit").arg("title", "Big").coalesce(format!("doc:{}", d.id));
                    action_mut(c, act, |c| model::update_document(c, d.id, "Big", doc, &[])).unwrap();
                } else {
                    model::update_document(c, d.id, "Big", doc, &[]).unwrap();
                }
                ms.push(t.elapsed().as_secs_f64() * 1000.0);
            }
            ms.sort_by(f64::total_cmp);
            ms[ms.len() / 2]
        };
        let plain = time(&mut c, false, &docs[..20]);
        let journaled = time(&mut c, true, &docs[20..]);
        eprintln!("200 KB autosave: plain {plain:.2} ms, journaled {journaled:.2} ms (median)");
        // Debug builds are several times slower than the release app; the budget is for release.
        let budget = if cfg!(debug_assertions) { 25.0 } else { 5.0 };
        assert!(journaled - plain <= budget, "journal adds {:.2} ms", journaled - plain);
        assert_eq!(count(&c, "SELECT count(*) FROM undo_change"), 1);
    }

    #[test]
    fn an_oversized_action_is_kept_as_info() {
        let mut c = open_memory().unwrap();
        TEST_CAPS.with(|caps| caps.set(Some((5, MAX_ACTION_BYTES))));
        act(&mut c, "undo.backup.import", |tx| {
            for n in 1..=10 {
                model::add_bookmark(tx, &verse(n), "")?;
            }
            Ok(())
        });
        TEST_CAPS.with(|caps| caps.set(None));
        let rec = take_recorded().unwrap();
        assert!(rec.too_large);
        let e = list(&c, None, None, 10).unwrap().remove(0);
        // The triggers stopped journaling right after the cap (5 + 1 rows), not after 10.
        assert_eq!((e.id, e.kind, e.changes), (rec.id, EntryKind::Info, 6));
        assert_eq!(e.label_args["tooLarge"], true);
        assert_eq!(count(&c, "SELECT count(*) FROM undo_change"), 0);
        assert!(!state(&c, None).unwrap().can_undo);
        assert_eq!(count(&c, "SELECT count(*) FROM bookmark"), 10);
        // The cap holds for a coalescing key as a whole.
        TEST_CAPS.with(|caps| caps.set(Some((3, MAX_ACTION_BYTES))));
        for n in 20..23 {
            action(&mut c, Act::new("undo.bookmark.add").coalesce("k"), |tx| model::add_bookmark(tx, &verse(n), "")).unwrap();
        }
        assert_eq!(list(&c, None, None, 1).unwrap()[0].kind, EntryKind::Db);
        action(&mut c, Act::new("undo.bookmark.add").coalesce("k"), |tx| model::add_bookmark(tx, &verse(30), "")).unwrap();
        TEST_CAPS.with(|caps| caps.set(None));
        assert_eq!(list(&c, None, None, 1).unwrap()[0].kind, EntryKind::Info);
    }

    #[test]
    fn failures_name_the_entry_and_it_can_be_skipped() {
        let mut c = open_memory().unwrap();
        act(&mut c, "undo.bookmark.add", |tx| model::add_bookmark(tx, &verse(1), ""));
        let id = record_ui(&c, &ui("layout.close", "app", 1, 2, None)).unwrap();
        c.execute("UPDATE undo_action SET payload = '{' WHERE id = ?1", [id]).unwrap();
        let err = undo_step(&mut c, None).unwrap_err().to_string();
        assert_eq!(err, format!("{FAILED}:{id}"));
        // Nothing moved: the same entry stays on top until it is skipped.
        assert_eq!(state(&c, None).unwrap().undo.unwrap().id, id);
        skip(&c, id).unwrap();
        undo_step(&mut c, None).unwrap().unwrap();
        assert_eq!(count(&c, "SELECT count(*) FROM bookmark"), 0);
        // A jump stops at the failing step and names it; the steps before it stay done.
        redo_step(&mut c, None).unwrap().unwrap();
        let bad = record_ui(&c, &ui("layout.close", "app", 1, 2, None)).unwrap();
        act(&mut c, "undo.bookmark.add", |tx| model::add_bookmark(tx, &verse(2), ""));
        c.execute("UPDATE undo_action SET payload = 'x' WHERE id = ?1", [bad]).unwrap();
        let first = list(&c, None, None, 10).unwrap().into_iter().find(|e| e.label_key == "undo.bookmark.add" && e.id < bad).unwrap();
        let j = jump(&mut c, None, first.id).unwrap();
        assert_eq!(j.steps.len(), 1);
        assert_eq!(j.failed, Some(Failure { id: bad, conflict: false }));
        assert_eq!(count(&c, "SELECT count(*) FROM bookmark"), 1);
    }

    #[test]
    fn replay_side_effects_join_the_entry() {
        let mut c = open_memory().unwrap();
        let doc = serde_json::json!({ "type": "doc", "content": [] });
        let d = act_mut(&mut c, "undo.doc.create", |c| model::create_document(c, "note", None, "Grace", &doc, &[]));
        // A uid made outside any action (copying a note link) is deleted by the undo's cascade ...
        let uid = crate::user::pack::ensure_uid(&c, "document", d.id).unwrap();
        undo_step(&mut c, None).unwrap().unwrap();
        assert_eq!(count(&c, "SELECT count(*) FROM item_uid"), 0);
        // ... and comes back with the redo, then goes again with the next undo.
        redo_step(&mut c, None).unwrap().unwrap();
        let back: String = c.query_row("SELECT uid FROM item_uid WHERE owner = 'document' AND owner_id = ?1", [d.id], |r| r.get(0)).unwrap();
        assert_eq!(back, uid);
        // Seen while redoing a delete: the next undo restores it.
        act(&mut c, "undo.doc.delete", |tx| model::delete_document(tx, d.id));
        undo_step(&mut c, None).unwrap().unwrap();
        assert_eq!(count(&c, "SELECT count(*) FROM item_uid"), 1);
        redo_step(&mut c, None).unwrap().unwrap();
        assert_eq!(count(&c, "SELECT count(*) FROM item_uid"), 0);
        undo_step(&mut c, None).unwrap().unwrap();
        assert_eq!(count(&c, "SELECT count(*) FROM item_uid"), 1);
    }

    #[test]
    fn a_reused_implicit_rowid_does_not_block_the_way_back() {
        let mut c = open_memory().unwrap();
        let d = act_mut(&mut c, "undo.doc.create", |c| model::create_document(c, "note", None, "Grace", &serde_json::json!({ "type": "doc", "content": [] }), &[]));
        crate::user::pack::ensure_uid(&c, "document", d.id).unwrap();
        let rid: i64 = c.query_row("SELECT rowid FROM item_uid", [], |r| r.get(0)).unwrap();
        act(&mut c, "undo.doc.delete", |tx| model::delete_document(tx, d.id));
        // Another uid made outside the journal takes the freed rowid.
        let other = act(&mut c, "undo.highlight.add", |tx| model::add_highlight(tx, &bible(), "yellow", "fill"));
        crate::user::pack::ensure_uid(&c, "highlight", other.id).unwrap();
        assert_eq!(c.query_row::<i64, _, _>("SELECT rowid FROM item_uid", [], |r| r.get(0)).unwrap(), rid);
        // The highlight stays (its entry is skipped), so its uid keeps the rowid.
        let top = state(&c, None).unwrap().undo.unwrap();
        skip(&c, top.id).unwrap();
        undo_step(&mut c, None).unwrap().unwrap();
        assert_eq!(count(&c, "SELECT count(*) FROM item_uid"), 2);
        redo_step(&mut c, None).unwrap().unwrap();
        assert_eq!(count(&c, "SELECT count(*) FROM item_uid WHERE owner = 'highlight'"), 1);
        assert_eq!(count(&c, "SELECT count(*) FROM item_uid WHERE owner = 'document'"), 0);
        undo_step(&mut c, None).unwrap().unwrap();
        assert_eq!(count(&c, "SELECT count(*) FROM item_uid"), 2);
    }

    #[test]
    fn redo_takes_the_most_recently_undone_entry() {
        let mut c = open_memory().unwrap();
        act(&mut c, "undo.bookmark.add", |tx| model::add_bookmark(tx, &verse(1), ""));
        let b = record_ui(&c, &ui("layout.close", "session:b", 1, 2, None)).unwrap();
        let a = record_ui(&c, &ui("layout.close", "session:a", 1, 2, None)).unwrap();
        assert_eq!(undo_step(&mut c, Some("a")).unwrap().unwrap().entry.id, a);
        undo_step(&mut c, Some("a")).unwrap().unwrap(); // the bookmark
        assert_eq!(undo_step(&mut c, Some("b")).unwrap().unwrap().entry.id, b);
        // Window b redoes its own last undo first, not the older bookmark.
        assert_eq!(redo_step(&mut c, Some("b")).unwrap().unwrap().entry.id, b);
    }

    #[test]
    fn undo_entry_takes_only_the_entry_on_top() {
        let mut c = open_memory().unwrap();
        act(&mut c, "undo.bookmark.add", |tx| model::add_bookmark(tx, &verse(1), ""));
        let first = state(&c, None).unwrap().undo.unwrap().id;
        act(&mut c, "undo.bookmark.add", |tx| model::add_bookmark(tx, &verse(2), ""));
        assert!(undo_entry(&mut c, None, first).unwrap().is_none());
        assert_eq!(count(&c, "SELECT count(*) FROM bookmark"), 2);
        let top = state(&c, None).unwrap().undo.unwrap().id;
        assert_eq!(undo_entry(&mut c, None, top).unwrap().unwrap().entry.id, top);
        assert_eq!(count(&c, "SELECT count(*) FROM bookmark"), 1);
    }

    #[test]
    fn every_user_table_is_journaled() {
        let c = open_memory().unwrap();
        let journaled = journaled_tables(&c).unwrap();
        let mut stmt = c.prepare("SELECT name, coalesce(sql, '') FROM main.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'").unwrap();
        let all: Vec<(String, String)> = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().map(|r| r.unwrap()).collect();
        let virtuals: Vec<&String> = all.iter().filter(|(_, sql)| sql.to_ascii_uppercase().starts_with("CREATE VIRTUAL")).map(|(n, _)| n).collect();
        for (name, _) in &all {
            let derived = virtuals.contains(&name) || virtuals.iter().any(|v| name.starts_with(&format!("{v}_")));
            // A WITHOUT ROWID table would silently drop out here: it needs journal support first.
            assert!(journaled.contains(name) || EXCLUDED.contains(&name.as_str()) || derived, "table {name} is not journaled");
        }
    }

    #[test]
    fn a_failing_journal_does_not_fail_the_change() {
        let mut c = open_memory().unwrap();
        // Label args over the limit fail the bookkeeping (validation), never the change.
        let b = action(&mut c, Act::new("undo.bookmark.add").arg("x", "y".repeat(MAX_ARGS_BYTES + 1)), |tx| model::add_bookmark(tx, &verse(1), ""));
        assert!(b.is_ok());
        assert_eq!(count(&c, "SELECT count(*) FROM bookmark"), 1);
        assert_eq!(count(&c, "SELECT count(*) FROM temp.undo_ctx"), 0);
    }

    #[test]
    fn pruning_by_count_age_and_size() {
        let c = open_memory().unwrap();
        for _ in 0..MAX_ACTIONS + 5 {
            record_info(&c, Act::new("undo.export.pdf")).unwrap();
        }
        assert_eq!(count(&c, "SELECT count(*) FROM undo_action"), MAX_ACTIONS as i64);
        assert_eq!(count(&c, "SELECT min(id) FROM undo_action"), 6);
        // Age: the two oldest are older than 90 days.
        let now = now_ms();
        c.execute("UPDATE undo_action SET updated_at = ?1 WHERE id IN (6, 7)", [now - MAX_AGE_MS - 1]).unwrap();
        prune(&c, now).unwrap();
        assert_eq!(count(&c, "SELECT min(id) FROM undo_action"), 8);
        // Size: two large entries overflow the journal; the older one and everything before it go.
        c.execute("UPDATE undo_action SET bytes = ?1 WHERE id IN (500, 900)", [MAX_JOURNAL_BYTES / 2 + 1]).unwrap();
        prune(&c, now).unwrap();
        assert_eq!(count(&c, "SELECT min(id) FROM undo_action"), 501);
    }

    #[test]
    fn rows_changed_outside_the_journal_are_a_conflict() {
        let mut c = open_memory().unwrap();
        let h = act(&mut c, "undo.highlight.add", |tx| model::add_highlight(tx, &bible(), "yellow", "fill"));
        c.execute("UPDATE highlight SET color = 'green' WHERE id = ?1", [h.id]).unwrap();
        let top = state(&c, None).unwrap().undo.unwrap();
        let err = undo_step(&mut c, None).unwrap_err();
        assert_eq!(err.to_string(), format!("{CONFLICT}:{}", top.id));
        assert_eq!(highlights(&c), 1);
        skip(&c, top.id).unwrap();
        assert!(!state(&c, None).unwrap().can_undo);
        assert_eq!(list(&c, None, None, 5).unwrap()[0].label_args["skipped"], true);
    }

    #[test]
    fn the_replay_uses_only_column_names_from_the_schema() {
        let mut c = open_memory().unwrap();
        act(&mut c, "undo.highlight.add", |tx| model::add_highlight(tx, &bible(), "yellow", "fill"));
        // Keys that are no columns are ignored; they never reach SQL.
        let row: String = c.query_row("SELECT new_row FROM undo_change", [], |r| r.get(0)).unwrap();
        let mut row: serde_json::Map<String, Value> = serde_json::from_str(&row).unwrap();
        row.insert("color\" = 1; DROP TABLE note; --".into(), Value::from(1));
        c.execute("UPDATE undo_change SET new_row = ?1", [Value::Object(row).to_string()]).unwrap();
        undo_step(&mut c, None).unwrap().unwrap();
        redo_step(&mut c, None).unwrap().unwrap();
        assert_eq!(highlights(&c), 1);
        assert_eq!(count(&c, "SELECT count(*) FROM note"), 0);
        // A table that is not journaled is refused.
        c.execute("UPDATE undo_change SET tbl = 'schema_version'", []).unwrap();
        assert!(undo_step(&mut c, None).unwrap_err().to_string().starts_with(&format!("{CONFLICT}:")));
        assert_eq!(count(&c, "SELECT count(*) FROM schema_version"), 1);
    }

    #[test]
    fn each_window_sees_its_own_session_and_the_shared_scopes() {
        let mut c = open_memory().unwrap();
        let a = record_ui(&c, &ui("layout.close", "session:a", 1, 2, None)).unwrap();
        let b = record_ui(&c, &ui("layout.close", "session:b", 3, 4, None)).unwrap();
        assert_eq!(state(&c, Some("a")).unwrap().undo.unwrap().id, a);
        assert_eq!(state(&c, Some("b")).unwrap().undo.unwrap().id, b);
        assert!(!state(&c, None).unwrap().can_undo);
        let data = act(&mut c, "undo.highlight.add", |tx| model::add_highlight(tx, &bible(), "yellow", "fill"));
        assert!(data.id > 0);
        // Window a undoes the shared data entry, then its own layout entry, never b's.
        assert_eq!(undo_step(&mut c, Some("a")).unwrap().unwrap().entry.label_key, "undo.highlight.add");
        let step = undo_step(&mut c, Some("a")).unwrap().unwrap();
        assert_eq!((step.entry.id, step.ui.unwrap().payload), (a, Value::from(1)));
        assert!(undo_step(&mut c, Some("a")).unwrap().is_none());
        assert_eq!(state(&c, Some("b")).unwrap().undo.unwrap().id, b);
        // A failing UI handler is reverted with `mark`; data entries cannot be marked.
        mark(&c, a, EntryState::Done).unwrap();
        assert_eq!(state(&c, Some("a")).unwrap().undo.unwrap().id, a);
        let data_entry = list(&c, None, None, 10).unwrap().into_iter().find(|e| e.kind == EntryKind::Db).unwrap();
        assert!(mark(&c, data_entry.id, EntryState::Done).is_err());
    }

    #[test]
    fn ui_entries_coalesce_keeping_the_first_undo_payload() {
        let mut c = open_memory().unwrap();
        for v in 2..=6 {
            record_ui(&c, &ui("settings.patch", "settings", v - 1, v, Some("setting:zoom"))).unwrap();
        }
        assert_eq!(count(&c, "SELECT count(*) FROM undo_action"), 1);
        assert_eq!(undo_step(&mut c, None).unwrap().unwrap().ui.unwrap().payload, 1);
        assert_eq!(redo_step(&mut c, None).unwrap().unwrap().ui.unwrap().payload, 6);
    }

    #[test]
    fn a_slow_practice_session_stays_one_entry() {
        let mut c = open_memory().unwrap();
        let card = |id: &str, day: i64| DrillCard {
            card_id: format!("{id}:f"),
            ease: 2.5,
            interval: 1,
            reps: 1,
            lapses: 0,
            due_day: day + 1,
            last_day: day,
            last_grade: 2,
            updated_at: 0,
        };
        let practice = |c: &mut Connection, key: &str, id: &str| {
            let card = card(id, 20_000);
            action(c, Act::new("undo.drill.practice").coalesce(key), |tx| drill::save(tx, &card)).unwrap();
            // Every answer comes much later than the coalescing window; an editor blur seals too.
            c.execute("UPDATE undo_action SET updated_at = updated_at - ?1", [10 * COALESCE_MS]).unwrap();
            seal(c).unwrap();
        };
        for id in ["trinity", "atonement", "baptism"] {
            practice(&mut c, "practice:drill:20000", id);
        }
        assert_eq!(count(&c, "SELECT count(*) FROM undo_action"), 1);
        // A new session (another key) is a new entry; a non-practice key still uses the window.
        practice(&mut c, "practice:memory:1765000000000", "election");
        assert_eq!(count(&c, "SELECT count(*) FROM undo_action"), 2);
        let doc = |c: &mut Connection, id: &str| {
            let card = card(id, 20_000);
            action(c, Act::new("undo.drill.practice").coalesce("drill:other"), |tx| drill::save(tx, &card)).unwrap();
            c.execute("UPDATE undo_action SET updated_at = updated_at - ?1", [COALESCE_MS + 1]).unwrap();
        };
        doc(&mut c, "a");
        doc(&mut c, "b");
        assert_eq!(count(&c, "SELECT count(*) FROM undo_action"), 4);
        // Undo of the merged session takes all three answers back.
        for _ in 0..3 {
            undo_step(&mut c, None).unwrap().unwrap();
        }
        let first = undo_step(&mut c, None).unwrap().unwrap();
        assert_eq!(first.entry.changes, 3);
        assert_eq!(count(&c, "SELECT count(*) FROM drill_card"), 0);
    }

    #[test]
    fn jump_goes_back_and_forth_several_steps() {
        let mut c = open_memory().unwrap();
        let ids: Vec<i64> = (1..=5)
            .map(|n| {
                act(&mut c, "undo.bookmark.add", |tx| model::add_bookmark(tx, &verse(n), ""));
                state(&c, None).unwrap().undo.unwrap().id
            })
            .collect();
        let steps = jump(&mut c, None, ids[1]).unwrap().steps;
        assert_eq!(steps.iter().map(|s| s.entry.id).collect::<Vec<_>>(), vec![ids[4], ids[3], ids[2]]);
        assert_eq!(count(&c, "SELECT count(*) FROM bookmark"), 2);
        let steps = jump(&mut c, None, ids[3]).unwrap().steps;
        assert_eq!(steps.len(), 2);
        assert!(steps.iter().all(|s| s.direction == Direction::Redo));
        assert_eq!(count(&c, "SELECT count(*) FROM bookmark"), 4);
        // The target is never undone: jumping to the newest entry changes nothing.
        assert!(jump(&mut c, None, ids[3]).unwrap().steps.is_empty());
        // An info entry is a valid target; only its position counts.
        let info = record_info(&c, Act::new("undo.export.pdf")).unwrap();
        act(&mut c, "undo.bookmark.add", |tx| model::add_bookmark(tx, &verse(9), ""));
        let steps = jump(&mut c, None, info).unwrap().steps;
        assert_eq!((steps.len(), count(&c, "SELECT count(*) FROM bookmark")), (1, 4));
        // Entries of another session are not touched.
        let other = record_ui(&c, &ui("layout.close", "session:b", 1, 2, None)).unwrap();
        assert!(jump(&mut c, Some("a"), other).is_err());
        assert!(jump(&mut c, Some("a"), ids[0]).unwrap().steps.iter().all(|s| s.entry.id != other));
        assert_eq!(state(&c, Some("b")).unwrap().undo.unwrap().id, other);
    }

    /// Schema triggers that delete children (e.g. a prayer item's sub-items, a tree deleting itself
    /// recursively) replay without conflicts: rows the cascade already removed count as done.
    #[test]
    fn cascading_deletes_undo_and_redo_cleanly() {
        let mut c = open_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE par (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
             CREATE TABLE kid (id INTEGER PRIMARY KEY, par_id INTEGER NOT NULL, t TEXT);
             CREATE TABLE node (id INTEGER PRIMARY KEY, parent INTEGER, t TEXT);
             CREATE TRIGGER par_delete_kids AFTER DELETE ON par BEGIN DELETE FROM kid WHERE par_id = old.id; END;
             CREATE TRIGGER node_delete_children AFTER DELETE ON node BEGIN DELETE FROM node WHERE parent = old.id; END;
             INSERT INTO par VALUES (1, 'p'), (2, 'q');
             INSERT INTO kid VALUES (1, 1, 'a'), (2, 1, 'b'), (3, 2, 'c');
             INSERT INTO node VALUES (1, NULL, 'root'), (2, 1, 'x'), (3, 2, 'y'), (4, 3, 'z'), (5, NULL, 'other');",
        )
        .unwrap();
        install(&c).unwrap();
        let before = dump(&c);
        act(&mut c, "undo.prayer.delete", |tx| Ok(tx.execute("DELETE FROM par WHERE id = 1", [])?));
        act(&mut c, "undo.prayer.delete", |tx| Ok(tx.execute("DELETE FROM node WHERE id = 1", [])?));
        assert_eq!(count(&c, "SELECT count(*) FROM node"), 1);
        assert_eq!(count(&c, "SELECT count(*) FROM undo_change"), 3 + 4);
        let after = dump(&c);
        for _ in 0..2 {
            undo_step(&mut c, None).unwrap().unwrap();
            undo_step(&mut c, None).unwrap().unwrap();
            assert_eq!(dump(&c), before);
            redo_step(&mut c, None).unwrap().unwrap();
            redo_step(&mut c, None).unwrap().unwrap();
            assert_eq!(dump(&c), after);
        }
    }

    #[test]
    fn custom_ops_fail_on_unreadable_payloads() {
        let c = open_memory().unwrap();
        assert!(custom_ops(&c).unwrap().is_empty());
        c.execute("INSERT INTO undo_action (scope, kind, label_key, label_args, state, payload, created_at, updated_at) VALUES ('app', 'custom', 'undo.module.delete', '{}', 'done', '{\"op\":\"gone\"}', 0, 0)", [])
            .unwrap();
        assert!(custom_ops(&c).is_err());
    }

    #[test]
    fn writes_outside_actions_are_not_journaled() {
        let mut c = open_memory().unwrap();
        model::add_history(&c, &bible()).unwrap();
        model::add_highlight(&c, &bible(), "yellow", "fill").unwrap();
        assert_eq!(count(&c, "SELECT count(*) FROM undo_change"), 0);
        assert!(!state(&c, None).unwrap().can_undo);
        // A table without rowid is left alone (not journaled, no error).
        c.execute_batch("CREATE TABLE wr (k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID").unwrap();
        install(&c).unwrap();
        assert!(!journaled_tables(&c).unwrap().contains(&"wr".to_string()));
        act(&mut c, "undo.highlight.add", |tx| Ok(tx.execute("INSERT INTO wr VALUES ('a', 'b')", [])?));
        assert_eq!(count(&c, "SELECT count(*) FROM undo_action"), 0);
    }

    #[test]
    fn backups_and_study_packs_hold_no_journal() {
        let mut c = open_memory().unwrap();
        let note = act_mut(&mut c, "undo.note.add", |c| model::add_note(c, &bible(), "secret old text", &[]));
        act_mut(&mut c, "undo.note.edit", |c| model::update_note(c, note.id, "new", &[]));
        let backup = serde_json::to_string(&backup::collect(&c).unwrap()).unwrap();
        assert!(!backup.contains("secret old text") && !backup.contains("undo"));
        let sel = pack::Selection { title: "t".into(), documents: vec![], notes: vec![note.id], highlights: vec![], collections: vec![], decks: vec![] };
        let p = pack::build(&c, &sel, vec![], "test").unwrap();
        let bytes = String::from_utf8_lossy(&pack::to_bytes(&p).unwrap()).into_owned();
        assert!(!bytes.contains("secret old text") && !bytes.contains("undo_"));
        // Importing a backup does not touch the timeline of the target.
        let mut other = open_memory().unwrap();
        backup::restore(&mut other, &backup::collect(&c).unwrap(), backup::ImportMode::Merge).unwrap();
        assert_eq!(count(&other, "SELECT count(*) FROM undo_action"), 0);
    }

    #[test]
    fn the_timeline_survives_a_restart() {
        let dir = std::env::temp_dir().join(format!("sozzini-undo-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let path = dir.join("user.db");
        {
            let mut c = open_db(&path).unwrap();
            act(&mut c, "undo.highlight.add", |tx| model::add_highlight(tx, &bible(), "yellow", "fill"));
        }
        let (mut c, _) = safety::open_checked(&path, "test").unwrap();
        assert_eq!(state(&c, None).unwrap().undo.unwrap().label_key, "undo.highlight.add");
        undo_step(&mut c, None).unwrap().unwrap();
        assert_eq!(highlights(&c), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn every_way_to_open_user_data_installs_the_journal() {
        let triggers = |c: &Connection| count(c, "SELECT count(*) FROM temp.sqlite_master WHERE type = 'trigger' AND name LIKE 'undo\\_%' ESCAPE '\\'");
        let tables = |c: &Connection| journaled_tables(c).unwrap().len() as i64;
        let dir = std::env::temp_dir().join(format!("sozzini-undo-open-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mem = open_memory().unwrap();
        let disk = open_db(&dir.join("a.db")).unwrap();
        let (checked, _) = safety::open_checked(&dir.join("b.db"), "test").unwrap();
        for c in [&mem, &disk, &checked] {
            assert!(tables(c) >= 14);
            assert_eq!(triggers(c), 4 * tables(c));
            assert_eq!(count(c, "PRAGMA recursive_triggers"), 1);
        }
        // Installing twice replaces the triggers.
        install(&mem).unwrap();
        assert_eq!(triggers(&mem), 4 * tables(&mem));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn clear_empties_the_timeline() {
        let mut c = open_memory().unwrap();
        act(&mut c, "undo.highlight.add", |tx| model::add_highlight(tx, &bible(), "yellow", "fill"));
        record_ui(&c, &ui("settings.patch", "settings", 1, 2, None)).unwrap();
        clear(&c).unwrap();
        assert_eq!(count(&c, "SELECT count(*) FROM undo_action") + count(&c, "SELECT count(*) FROM undo_change"), 0);
        assert_eq!(highlights(&c), 1);
    }

    #[test]
    fn act_builder_and_scope_wire_form() {
        let act = Act::new(String::from("undo.doc.edit")).arg("title", "Romans").arg("n", 3).coalesce("doc:7").scope(Scope::Session("s1".into()));
        assert_eq!(act.label_key(), "undo.doc.edit");
        assert_eq!(act.args()["n"], 3);
        assert_eq!(act.coalesce_key(), Some("doc:7"));
        assert!(act.validate().is_ok());
        assert_eq!(serde_json::to_value(act.scope_ref()).unwrap(), "session:s1");
        for s in ["data", "settings", "app", "session:abc"] {
            let scope: Scope = serde_json::from_value(Value::from(s)).unwrap();
            assert_eq!(scope.as_string(), s);
        }
        assert!(serde_json::from_value::<Scope>(Value::from("session:")).is_err());
        assert!(serde_json::from_value::<Scope>(Value::from("window")).is_err());
        assert!(valid_label_key("DROP TABLE x;").is_err());
    }

    #[test]
    fn ui_entries_reject_the_data_scope() {
        let c = open_memory().unwrap();
        let mut e: UiEntry = serde_json::from_value(serde_json::json!({
            "type": "settings.patch", "labelKey": "undo.settings.change", "scope": "settings", "undo": {"zoom": 1}, "redo": {"zoom": 1.2}
        }))
        .unwrap();
        assert!(record_ui(&c, &e).unwrap() > 0);
        e.scope = Scope::Data;
        assert!(record_ui(&c, &e).is_err());
    }
}
