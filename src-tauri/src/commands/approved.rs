//! Paths the user approved in this run: chosen in a dialog Rust showed, or dropped onto a
//! workspace window (Rust sees the drop, `windows::on_window_event`). Commands that read a file the
//! UI names accept only such paths, so a script in the web view cannot make them read any file.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// A bounded list of approved paths, most recent last.
pub struct Approved {
    list: Mutex<VecDeque<PathBuf>>,
    max: usize,
}

impl Approved {
    pub const fn new(max: usize) -> Approved {
        Approved { list: Mutex::new(VecDeque::new()), max }
    }

    /// Approves the absolute paths among `paths` that `keep` accepts.
    pub fn approve(&self, paths: &[PathBuf], keep: impl Fn(&Path) -> bool) {
        let mut list = self.list.lock().unwrap_or_else(|e| e.into_inner());
        for p in paths.iter().filter(|p| p.is_absolute() && keep(p)) {
            list.retain(|q| q != p);
            if list.len() >= self.max {
                list.pop_front();
            }
            list.push_back(p.clone());
        }
    }

    /// The path, if it was approved in this run.
    pub fn get(&self, path: &str) -> Option<PathBuf> {
        let p = PathBuf::from(path);
        self.list.lock().unwrap_or_else(|e| e.into_inner()).contains(&p).then_some(p)
    }
}

/// One-time tickets for files the user chose in a save dialog Rust showed ([`save_target`]):
/// commands that write a file take a ticket, never a path, so a script in the web view cannot make
/// them write anywhere (QA 0.4.0 R2-N7). A ticket is for one kind of file, used once, and expires.
pub struct SaveTickets {
    list: Mutex<Vec<Ticket>>,
}

struct Ticket {
    id: String,
    kind: &'static str,
    path: PathBuf,
    issued: Instant,
}

/// How long a ticket stays valid (the PDF of a long book renders after the dialog closed).
pub const TICKET_TTL: Duration = Duration::from_secs(600);
/// Tickets kept at most (older ones fall out).
const MAX_TICKETS: usize = 16;

impl SaveTickets {
    pub const fn new() -> SaveTickets {
        SaveTickets { list: Mutex::new(Vec::new()) }
    }

    /// A new ticket for writing `path` as a file of `kind`.
    pub fn issue(&self, kind: &'static str, path: PathBuf) -> String {
        self.issue_at(kind, path, Instant::now())
    }

    fn issue_at(&self, kind: &'static str, path: PathBuf, now: Instant) -> String {
        let id = format!("{:032x}", rand::random::<u128>());
        let mut list = self.list.lock().unwrap_or_else(|e| e.into_inner());
        list.retain(|t| now.saturating_duration_since(t.issued) < TICKET_TTL);
        if list.len() >= MAX_TICKETS {
            list.remove(0);
        }
        list.push(Ticket { id: id.clone(), kind, path, issued: now });
        id
    }

    /// The path of a valid ticket for `kind`; the ticket is used up. Anything else (a path, an
    /// unknown, used, expired ticket or one for another kind of file) is `None`.
    pub fn redeem(&self, ticket: &str, kind: &str) -> Option<PathBuf> {
        self.redeem_at(ticket, kind, Instant::now())
    }

    fn redeem_at(&self, ticket: &str, kind: &str, now: Instant) -> Option<PathBuf> {
        let mut list = self.list.lock().unwrap_or_else(|e| e.into_inner());
        let i = list.iter().position(|t| t.id == ticket && t.kind == kind)?;
        let t = list.remove(i);
        (now.saturating_duration_since(t.issued) < TICKET_TTL).then_some(t.path)
    }
}

/// The save tickets of this run.
pub static SAVE_TICKETS: SaveTickets = SaveTickets::new();

/// File kinds a save ticket can be issued for: (kind, extension, filter label).
const SAVE_KINDS: [(&str, &str, &str); 3] = [("pdf", "pdf", "PDF"), ("md", "md", "Markdown"), ("png", "png", "PNG")];

/// A file the user chose to save to: the ticket for the writing command, the path for the status.
#[derive(serde::Serialize)]
pub struct SaveTarget {
    pub ticket: String,
    pub path: String,
}

/// Shows the save dialog for a file of `kind` (`pdf`, `md`, `png`) named `name`; returns a ticket
/// for that file, `None` if the dialog was cancelled.
#[tauri::command]
pub async fn save_target(app: tauri::AppHandle, kind: String, name: String) -> Result<Option<SaveTarget>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (kind, ext, label) = SAVE_KINDS.into_iter().find(|(k, _, _)| *k == kind).ok_or_else(|| format!("unknown file kind {kind}"))?;
    let file = crate::commands::cite::safe_file_name(&name, ext);
    let Some(picked) = app.dialog().file().add_filter(label, &[ext]).set_file_name(file).blocking_save_file() else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(|e| e.to_string())?;
    if !path.is_absolute() {
        return Err("the target must be an absolute path".into());
    }
    let shown = path.to_string_lossy().into_owned();
    Ok(Some(SaveTarget { ticket: SAVE_TICKETS.issue(kind, path), path: shown }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_save_ticket_is_for_one_kind_once_and_expires() {
        let tickets = SaveTickets::new();
        let dir = std::env::temp_dir();
        let t0 = Instant::now();
        let a = tickets.issue_at("pdf", dir.join("a.pdf"), t0);
        // A path or an unknown ticket is no ticket.
        assert!(tickets.redeem_at(dir.join("a.pdf").to_str().unwrap(), "pdf", t0).is_none());
        assert!(tickets.redeem_at("0123", "pdf", t0).is_none());
        // Another kind of file is refused and does not use the ticket up.
        assert!(tickets.redeem_at(&a, "png", t0).is_none());
        assert_eq!(tickets.redeem_at(&a, "pdf", t0), Some(dir.join("a.pdf")));
        assert!(tickets.redeem_at(&a, "pdf", t0).is_none(), "used once");
        let late = tickets.issue_at("md", dir.join("b.md"), t0);
        assert!(tickets.redeem_at(&late, "md", t0 + TICKET_TTL).is_none(), "expired");
        // Bounded: the oldest of many falls out.
        let first = tickets.issue_at("png", dir.join("0.png"), t0);
        let rest: Vec<String> = (1..=MAX_TICKETS).map(|i| tickets.issue_at("png", dir.join(format!("{i}.png")), t0)).collect();
        assert!(tickets.redeem_at(&first, "png", t0).is_none());
        assert!(rest.iter().all(|t| tickets.redeem_at(t, "png", t0).is_some()));
    }

    #[test]
    fn only_kept_absolute_paths_are_approved_and_the_list_is_bounded() {
        let list = Approved::new(3);
        let dir = std::env::temp_dir();
        let (a, b) = (dir.join("a.md"), dir.join("b.txt"));
        list.approve(&[a.clone(), b.clone(), PathBuf::from("rel.md")], |p| p.extension().is_some_and(|e| e == "md"));
        assert_eq!(list.get(a.to_str().unwrap()), Some(a.clone()));
        assert!(list.get(b.to_str().unwrap()).is_none());
        assert!(list.get("rel.md").is_none());
        let more: Vec<PathBuf> = (0..3).map(|i| dir.join(format!("m{i}.md"))).collect();
        list.approve(&more, |_| true);
        assert!(list.get(a.to_str().unwrap()).is_none(), "the oldest falls out");
        assert!(more.iter().all(|p| list.get(p.to_str().unwrap()).is_some()));
    }
}
