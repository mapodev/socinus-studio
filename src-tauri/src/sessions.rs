//! Sessions: what a workspace window hosts. A session is one line of work — its own link groups
//! A/B/C, dock layout, name and timestamps — independent of the other windows. Settings (theme,
//! language, fonts) are not part of a session; they stay global.
//!
//! - Storage: `sessions.json` in the app data folder, next to `windows.json`. `windows.json` keeps
//!   which window shows which session (and the window bounds); `sessions.json` keeps the sessions
//!   themselves, open or archived. A JSON file (not `user.db`) because a session is layout state
//!   of the shell, written often and debounced, like the window session it belongs to.
//! - Lifecycle: a new window starts a new session (or reopens one from "Recent sessions"); closing
//!   a window archives its session; archived sessions can be reopened, renamed and deleted. A
//!   session that never got a name and holds at most one panel is dropped on close.
//! - Bounds: at most `MAX_ARCHIVED` unnamed and `MAX_NAMED` user-named archived sessions are kept (oldest go first); names are capped
//!   at `MAX_NAME_CHARS` characters; ids are short ASCII tokens.
//! - Linking: `linked_to` names the link channel a session joined (another session's id); empty
//!   means independent. The frontend syncs link groups only within one channel.

use std::collections::HashMap;
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const SESSIONS_FILE: &str = "sessions.json";
/// Archived (closed) sessions kept for "Recent sessions".
pub const MAX_ARCHIVED: usize = 50;
/// Archived sessions the user named themselves: kept apart from [`MAX_ARCHIVED`], so ordinary
/// windows closing never push out a session someone saved on purpose.
pub const MAX_NAMED: usize = 500;
pub const MAX_NAME_CHARS: usize = 80;

/// `s-` followed by up to 40 ASCII letters, digits or dashes.
pub fn is_session_id(id: &str) -> bool {
    id.strip_prefix("s-").is_some_and(|r| !r.is_empty() && r.len() <= 40 && r.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
}

/// A session name as stored: control characters removed, whitespace collapsed, capped.
pub fn clean_name(name: &str) -> String {
    let collapsed = name.split_whitespace().collect::<Vec<_>>().join(" ");
    collapsed.chars().filter(|c| !c.is_control()).take(MAX_NAME_CHARS).collect()
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionRecord {
    pub id: String,
    #[serde(default)]
    pub name: String,
    /// The user named it (the automatic title no longer changes it).
    #[serde(default)]
    pub renamed: bool,
    /// Milliseconds since the epoch.
    #[serde(default)]
    pub created: i64,
    #[serde(default)]
    pub last_used: i64,
    /// Dock layout (dockview JSON).
    #[serde(default)]
    pub layout: Option<Value>,
    /// Link groups A/B/C (`{ passage, word }`).
    #[serde(default)]
    pub links: Option<Value>,
    /// Link channel this session joined (another session's id); `None` = independent.
    #[serde(default)]
    pub linked_to: Option<String>,
    /// Frontend bookkeeping (parts of the automatic title).
    #[serde(default)]
    pub meta: Option<Value>,
}

/// What a new session starts with (all optional: a clean session).
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSeed {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub renamed: bool,
    #[serde(default)]
    pub layout: Option<Value>,
    #[serde(default)]
    pub links: Option<Value>,
    #[serde(default)]
    pub meta: Option<Value>,
}

/// A change of one session from its window (absent fields stay as they are).
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionPatch {
    #[serde(default)]
    pub links: Option<Value>,
    /// Automatic title (ignored once the user renamed the session).
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub meta: Option<Value>,
    /// Link channel to join; an empty string makes the session independent again.
    #[serde(default)]
    pub linked_to: Option<String>,
}

/// One entry of "Recent sessions" (no layout, so the list stays small).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSummary {
    pub id: String,
    pub name: String,
    pub renamed: bool,
    pub created: i64,
    pub last_used: i64,
    pub links: Option<Value>,
    pub linked_to: Option<String>,
    /// Number of panels in the layout.
    pub panels: usize,
    /// Label of the window showing it, if open.
    pub window: Option<String>,
}

fn panel_count(layout: &Option<Value>) -> usize {
    layout.as_ref().and_then(|l| l.get("panels")).and_then(Value::as_object).map_or(0, |p| p.len())
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SessionStore {
    #[serde(default)]
    pub sessions: Vec<SessionRecord>,
    /// Counter for new ids (with the time, unique within this store).
    #[serde(default)]
    pub seq: u64,
}

impl SessionStore {
    /// Reads the store; a missing or damaged file is an empty store (a damaged one is kept beside
    /// as `.damaged-<ms>`, `fileio::read_json_state`). Records with invalid or duplicate ids are
    /// dropped.
    pub fn load(path: &Path) -> SessionStore {
        let mut store: SessionStore = crate::fileio::read_json_state(path).ok().unwrap_or_default();
        let mut seen = std::collections::HashSet::new();
        store.sessions.retain(|s| is_session_id(&s.id) && seen.insert(s.id.clone()));
        store
    }

    /// Writes atomically and durably (`fileio::write_durable`).
    pub fn save(&self, path: &Path) -> std::io::Result<()> {
        crate::fileio::check_held(path)?;
        crate::fileio::write_durable(path, &serde_json::to_vec(self)?)
    }

    pub fn get(&self, id: &str) -> Option<&SessionRecord> {
        self.sessions.iter().find(|s| s.id == id)
    }

    pub fn get_mut(&mut self, id: &str) -> Option<&mut SessionRecord> {
        self.sessions.iter_mut().find(|s| s.id == id)
    }

    /// A new session from `seed`; returns its id.
    pub fn create(&mut self, seed: SessionSeed, now: i64) -> String {
        self.seq += 1;
        let id = format!("s-{:x}-{:x}", now.max(0), self.seq);
        let name = seed.name.as_deref().map(clean_name).unwrap_or_default();
        self.sessions.push(SessionRecord {
            id: id.clone(),
            renamed: seed.renamed && !name.is_empty(),
            name,
            created: now,
            last_used: now,
            layout: seed.layout,
            links: seed.links,
            linked_to: None,
            meta: seed.meta,
        });
        id
    }

    pub fn touch(&mut self, id: &str, now: i64) {
        if let Some(s) = self.get_mut(id) {
            s.last_used = now;
        }
    }

    pub fn save_layout(&mut self, id: &str, layout: Value, now: i64) {
        if let Some(s) = self.get_mut(id) {
            s.layout = Some(layout);
            s.last_used = now;
        }
    }

    /// Applies a window's change; returns true when name or link channel changed (lists
    /// elsewhere must refresh).
    pub fn apply(&mut self, id: &str, patch: SessionPatch, now: i64) -> bool {
        let Some(s) = self.get_mut(id) else { return false };
        let mut visible = false;
        if let Some(links) = patch.links {
            s.links = Some(links);
        }
        if let Some(meta) = patch.meta {
            s.meta = Some(meta);
        }
        if let Some(name) = patch.name {
            let name = clean_name(&name);
            if !s.renamed && s.name != name {
                s.name = name;
                visible = true;
            }
        }
        if let Some(channel) = patch.linked_to {
            let channel = Some(channel).filter(|c| is_session_id(c) && *c != s.id);
            if s.linked_to != channel {
                s.linked_to = channel;
                visible = true;
            }
        }
        s.last_used = now;
        visible
    }

    /// The user's name for a session; an empty name gives it back to the automatic title.
    pub fn rename(&mut self, id: &str, name: &str) -> bool {
        let Some(s) = self.get_mut(id) else { return false };
        let name = clean_name(name);
        s.renamed = !name.is_empty();
        if s.renamed {
            s.name = name;
        }
        true
    }

    pub fn delete(&mut self, id: &str) -> bool {
        let before = self.sessions.len();
        self.sessions.retain(|s| s.id != id);
        self.sessions.len() != before
    }

    /// Puts a deleted session back exactly as it was (undo). False if its id is taken or invalid.
    pub fn restore(&mut self, record: SessionRecord) -> bool {
        if !is_session_id(&record.id) || self.get(&record.id).is_some() {
            return false;
        }
        self.sessions.push(record);
        true
    }

    /// A window closed its session: an unnamed one with at most one panel (nothing happened in
    /// it) goes, the others are archived.
    pub fn close(&mut self, id: &str, now: i64) {
        match self.get(id) {
            Some(s) if s.name.is_empty() && panel_count(&s.layout) <= 1 => {
                self.delete(id);
            }
            Some(_) => self.touch(id, now),
            None => {}
        }
    }

    /// Keeps every open session, the [`MAX_ARCHIVED`] most recently used archived ones without a
    /// name of the user's, and the [`MAX_NAMED`] most recently used ones the user named.
    pub fn prune(&mut self, open: &dyn Fn(&str) -> bool) {
        let mut drop = std::collections::HashSet::new();
        for (named, keep) in [(false, MAX_ARCHIVED), (true, MAX_NAMED)] {
            let mut archived: Vec<(i64, &str)> =
                self.sessions.iter().filter(|s| !open(&s.id) && s.renamed == named).map(|s| (s.last_used, s.id.as_str())).collect();
            if archived.len() > keep {
                archived.sort_by(|a, b| b.0.cmp(&a.0));
                drop.extend(archived.into_iter().skip(keep).map(|(_, id)| id.to_string()));
            }
        }
        if !drop.is_empty() {
            self.sessions.retain(|s| !drop.contains(&s.id));
        }
    }

    /// All sessions, most recently used first; `windows` maps session ids to window labels.
    pub fn list(&self, windows: &HashMap<String, String>) -> Vec<SessionSummary> {
        let mut out: Vec<SessionSummary> = self
            .sessions
            .iter()
            .map(|s| SessionSummary {
                id: s.id.clone(),
                name: s.name.clone(),
                renamed: s.renamed,
                created: s.created,
                last_used: s.last_used,
                links: s.links.clone(),
                linked_to: s.linked_to.clone(),
                panels: panel_count(&s.layout),
                window: windows.get(&s.id).cloned(),
            })
            .collect();
        out.sort_by(|a, b| b.last_used.cmp(&a.last_used).then_with(|| a.id.cmp(&b.id)));
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn ids_and_names_are_bounded() {
        assert!(is_session_id("s-18f3a-1"));
        for bad in ["", "s-", "x-1", "s-a b", "s-ä", &format!("s-{}", "a".repeat(41))] {
            assert!(!is_session_id(bad), "{bad}");
        }
        assert_eq!(clean_name("  John 1 –\n Logos\u{7}  "), "John 1 – Logos");
        assert_eq!(clean_name(&"x".repeat(200)).chars().count(), MAX_NAME_CHARS);
    }

    #[test]
    fn persistence_round_trip() {
        let dir = std::env::temp_dir().join(format!("sozzini-sessions-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(SESSIONS_FILE);
        let mut store = SessionStore::default();
        let a = store.create(
            SessionSeed {
                name: Some("Johannes 1 – Logos-Begriff".into()),
                renamed: true,
                layout: Some(json!({ "grid": {}, "panels": { "reader-1": {}, "lexicon-1": {} } })),
                links: Some(json!({ "passage": { "A": { "book": 43, "chapter": 1 } } })),
                meta: Some(json!({ "parts": ["passage"] })),
            },
            1_000,
        );
        let b = store.create(SessionSeed::default(), 2_000);
        assert_ne!(a, b);
        assert!(is_session_id(&a) && is_session_id(&b));
        store.apply(&b, SessionPatch { linked_to: Some(a.clone()), name: Some("Römer 8".into()), ..Default::default() }, 3_000);
        store.save(&path).unwrap();

        let loaded = SessionStore::load(&path);
        assert_eq!(loaded, store);
        let open: HashMap<String, String> = [(b.clone(), "win-2".to_string())].into();
        let list = loaded.list(&open);
        assert_eq!(list.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), [b.as_str(), a.as_str()]);
        assert_eq!(list[0].window.as_deref(), Some("win-2"));
        assert_eq!(list[0].linked_to.as_deref(), Some(a.as_str()));
        assert_eq!(list[1].panels, 2);
        assert_eq!(list[1].name, "Johannes 1 – Logos-Begriff");
        assert!(list[1].renamed);

        // Damaged file and invalid or duplicate records.
        std::fs::write(&path, b"{ nope").unwrap();
        assert_eq!(SessionStore::load(&path), SessionStore::default());
        std::fs::write(&path, serde_json::to_vec(&json!({ "sessions": [{ "id": "s-1" }, { "id": "s-1" }, { "id": "../x" }] })).unwrap()).unwrap();
        assert_eq!(SessionStore::load(&path).sessions.len(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn automatic_title_stops_after_rename() {
        let mut store = SessionStore::default();
        let id = store.create(SessionSeed::default(), 1);
        assert!(store.apply(&id, SessionPatch { name: Some("John 1".into()), ..Default::default() }, 2));
        assert!(!store.apply(&id, SessionPatch { name: Some("John 1".into()), ..Default::default() }, 3));
        assert!(store.rename(&id, "My study"));
        assert!(!store.apply(&id, SessionPatch { name: Some("John 2".into()), ..Default::default() }, 4));
        assert_eq!(store.get(&id).unwrap().name, "My study");
        // An empty name hands it back to the automatic title.
        store.rename(&id, "  ");
        assert!(store.apply(&id, SessionPatch { name: Some("John 2".into()), ..Default::default() }, 5));
        // Linking to itself or to garbage is independence.
        store.apply(&id, SessionPatch { linked_to: Some(id.clone()), ..Default::default() }, 6);
        assert_eq!(store.get(&id).unwrap().linked_to, None);
        store.apply(&id, SessionPatch { linked_to: Some("s-other".into()), ..Default::default() }, 7);
        assert_eq!(store.get(&id).unwrap().linked_to.as_deref(), Some("s-other"));
        store.apply(&id, SessionPatch { linked_to: Some(String::new()), ..Default::default() }, 8);
        assert_eq!(store.get(&id).unwrap().linked_to, None);
    }

    #[test]
    fn closing_archives_named_sessions_and_prune_keeps_open_ones() {
        let mut store = SessionStore::default();
        let empty = store.create(SessionSeed::default(), 1);
        let busy = store.create(SessionSeed { layout: Some(json!({ "panels": { "a": {}, "b": {} } })), ..Default::default() }, 1);
        store.close(&busy, 10);
        assert!(store.get(&busy).is_some(), "unnamed but with several panels: kept");
        let named = store.create(SessionSeed { name: Some("Röm 8".into()), ..Default::default() }, 1);
        store.close(&empty, 10);
        store.close(&named, 10);
        assert!(store.get(&empty).is_none());
        assert_eq!(store.get(&named).unwrap().last_used, 10);

        let mut store = SessionStore::default();
        let open = store.create(SessionSeed { name: Some("open".into()), ..Default::default() }, 0);
        for i in 0..(MAX_ARCHIVED + 5) {
            store.create(SessionSeed { name: Some(format!("s{i}")), ..Default::default() }, 100 + i as i64);
        }
        store.prune(&|id| id == open);
        assert_eq!(store.sessions.len(), MAX_ARCHIVED + 1);
        assert!(store.get(&open).is_some());
        // The oldest archived ones went.
        assert!(store.sessions.iter().all(|s| s.id == open || s.last_used >= 105));
    }

    /// A session the user named outlives any number of ordinary windows closed after it.
    #[test]
    fn prune_keeps_sessions_the_user_named() {
        let mut store = SessionStore::default();
        let named = store.create(SessionSeed { name: Some("Römerbrief".into()), renamed: true, ..Default::default() }, 1);
        assert!(store.get(&named).unwrap().renamed);
        for i in 0..(MAX_ARCHIVED * 3) {
            store.create(SessionSeed { name: Some(format!("auto {i}")), ..Default::default() }, 100 + i as i64);
        }
        store.prune(&|_| false);
        assert!(store.get(&named).is_some(), "the named session was pruned");
        assert_eq!(store.sessions.iter().filter(|s| !s.renamed).count(), MAX_ARCHIVED);
        // named ones have their own, larger cap
        for i in 0..(MAX_NAMED + 3) {
            store.create(SessionSeed { name: Some(format!("mine {i}")), renamed: true, ..Default::default() }, 10_000 + i as i64);
        }
        store.prune(&|_| false);
        assert_eq!(store.sessions.iter().filter(|s| s.renamed).count(), MAX_NAMED);
        assert!(store.get(&named).is_none(), "beyond its own cap the oldest named one goes");
    }

    #[test]
    fn deleted_session_comes_back_exactly() {
        let mut store = SessionStore::default();
        let id = store.create(SessionSeed { name: Some("Röm 8".into()), layout: Some(json!({ "panels": { "a": {} } })), ..Default::default() }, 1);
        let before = store.get(&id).cloned().unwrap();
        assert!(store.delete(&id));
        assert!(store.restore(before.clone()));
        assert_eq!(store.get(&id), Some(&before));
        // Not twice, and never an invalid id.
        assert!(!store.restore(before.clone()));
        assert!(!store.restore(SessionRecord { id: "../x".into(), ..before }));
    }
}
