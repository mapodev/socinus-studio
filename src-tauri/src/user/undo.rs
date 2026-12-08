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
//! pub fn jump(c: &mut Connection, session: Option<&str>, target_id: i64) -> Result<Vec<Step>>;               // <= MAX_JUMP steps
//! pub fn record_ui(c: &Connection, entry: &UiEntry) -> Result<i64>;
//! pub fn mark(c: &Connection, id: i64, state: EntryState) -> Result<()>;
//! pub fn clear(c: &Connection) -> Result<()>;
//! ```
//!
//! Deviations from PLAN §4.1: `Act::new` also takes a `String` (labels recorded over IPC);
//! `commands::undo::undoable_mut` exists for model functions that take `&mut Connection`.
//! Ids returned by the `record_*` functions are `0` while nothing is recorded (skeleton).
//! A [`Step`] of kind `ui` carries the payload of its direction for the owning window to apply;
//! if applying fails, the window reverts the state with [`mark`].

use std::borrow::Cow;

use rusqlite::{Connection, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::{Anchor, Result, UserError};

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
pub enum CustomOp {}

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

// ---- recording --------------------------------------------------------------------------------

/// One transaction, journaling on; records nothing if no row changed.
pub fn action<T>(c: &mut Connection, act: Act, f: impl FnOnce(&Transaction<'_>) -> Result<T>) -> Result<T> {
    let _ = act; // U1: open the journaling context, record the action
    let tx = c.transaction()?;
    let v = f(&tx)?;
    tx.commit()?;
    Ok(v)
}

/// For code that opens its own transaction (imports): journaling around `f`.
pub fn action_mut<T>(c: &mut Connection, act: Act, f: impl FnOnce(&mut Connection) -> Result<T>) -> Result<T> {
    let _ = act; // U1: journaling context around `f`
    f(c)
}

/// Side effect outside user.db with a Rust inverse (module files, sessions).
pub fn record_custom(c: &Connection, act: Act, op: CustomOp) -> Result<i64> {
    let _ = (c, act);
    match op {}
}

/// Shown in History, never undone (exports, files written).
pub fn record_info(c: &Connection, act: Act) -> Result<i64> {
    let _ = c;
    act.validate()?;
    Ok(0)
}

/// Records a UI entry (settings, layout, sessions); returns its id.
pub fn record_ui(c: &Connection, entry: &UiEntry) -> Result<i64> {
    let _ = c;
    entry.validate()?;
    Ok(0)
}

// ---- timeline ---------------------------------------------------------------------------------

/// Undo/redo availability in the view of `session` (scopes data, settings, app, own session).
pub fn state(c: &Connection, session: Option<&str>) -> Result<UndoState> {
    let _ = (c, session);
    Ok(UndoState::default())
}

/// Undoes the newest `done` entry in the view of `session`; `None` if there is none.
pub fn undo_step(c: &mut Connection, session: Option<&str>) -> Result<Option<Step>> {
    let _ = (c, session);
    Ok(None)
}

/// Redoes the oldest `undone` entry in the view of `session`; `None` if there is none.
pub fn redo_step(c: &mut Connection, session: Option<&str>) -> Result<Option<Step>> {
    let _ = (c, session);
    Ok(None)
}

/// Entries newest first, older than `before` (all if `None`), at most `limit` (≤ [`MAX_LIST`]).
/// Includes other sessions' entries (the UI greys them).
pub fn list(c: &Connection, session: Option<&str>, before: Option<i64>, limit: u32) -> Result<Vec<UndoEntry>> {
    let _ = (c, session, before, limit.min(MAX_LIST));
    Ok(Vec::new())
}

/// Undoes or redoes in the view of `session` until `target_id` is the newest `done` entry
/// (≤ [`MAX_JUMP`] steps); returns the steps in the order performed.
pub fn jump(c: &mut Connection, session: Option<&str>, target_id: i64) -> Result<Vec<Step>> {
    let _ = (c, session, target_id);
    Ok(Vec::new())
}

/// Sets the state of an entry without replaying it (a UI handler failed: revert the step).
pub fn mark(c: &Connection, id: i64, state: EntryState) -> Result<()> {
    let _ = (c, id, state);
    Ok(())
}

/// Deletes the whole timeline (History › Clear; not undoable).
pub fn clear(c: &Connection) -> Result<()> {
    let _ = c;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::user::{model, open_memory};

    fn bible() -> Anchor {
        Anchor::Bible { version: None, canon_from: 45_008_028, canon_to: 45_008_028, word_from: None, word_to: None }
    }

    fn highlights(c: &Connection) -> i64 {
        c.query_row("SELECT count(*) FROM highlight", [], |r| r.get(0)).unwrap()
    }

    #[test]
    fn action_runs_the_closure_and_commits() {
        let mut c = open_memory().unwrap();
        let act = Act::new("undo.highlight.add").anchor(&bible());
        let h = action(&mut c, act, |tx| model::add_highlight(tx, &bible(), "yellow", "fill")).unwrap();
        assert!(h.id > 0);
        assert_eq!(highlights(&c), 1);
    }

    #[test]
    fn failing_action_rolls_back() {
        let mut c = open_memory().unwrap();
        let r: Result<()> = action(&mut c, Act::new("undo.highlight.add"), |tx| {
            model::add_highlight(tx, &bible(), "yellow", "fill")?;
            Err(UserError::Invalid("boom".into()))
        });
        assert!(r.is_err());
        assert_eq!(highlights(&c), 0);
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
        assert!(record_ui(&c, &e).is_ok());
        e.scope = Scope::Data;
        assert!(record_ui(&c, &e).is_err());
    }
}
