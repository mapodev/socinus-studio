//! Paths the user approved in this run: chosen in a dialog Rust showed, or dropped onto a
//! workspace window (Rust sees the drop, `windows::on_window_event`). Commands that read a file the
//! UI names accept only such paths, so a script in the web view cannot make them read any file.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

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

#[cfg(test)]
mod tests {
    use super::*;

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
