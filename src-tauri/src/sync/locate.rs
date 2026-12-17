//! §9.6 "Missing": when the sync file is gone from its place, a desktop searches its folder for a
//! valid file of the same sync set (the user or the provider renamed it) before it reports "Sync
//! file not found". Only the header is read (no key is derived, §10.4), and a candidate counts
//! only when its encryption equals what this device linked to and it belongs to the set (§9.5).
//!
//! Never candidates: retired siblings (`.merged-`) and damaged backups (`.damaged-`, §9.2, §9.6),
//! held names of a retirement, temporary files, links and anything that is not a `.sscloud`
//! file. Names of the provider's conflicted copies are taken only when nothing else fits (a copy
//! may be older than the file it was made beside); merging any valid file of the set is safe,
//! since the merge is a join and nothing missing from a file is deleted (§5.6).
//!
//! Bounded: at most [`MAX_LISTED`] folder entries and [`MAX_CANDIDATES`] headers of at most
//! [`MAX_HEAD`] bytes each, so a folder full of files (or a hostile one) cannot stall the cycle.

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use super::file::{check_enc_expected, read_header_head, EncHeader, MAX_HEADER};
use super::store::{is_retired_name, is_retiring_name, is_sibling_name};

/// Folder entries looked at.
pub const MAX_LISTED: usize = 4096;
/// Headers read.
pub const MAX_CANDIDATES: usize = 32;
/// Bytes read of each candidate (magic, length and the largest header).
pub const MAX_HEAD: usize = 12 + MAX_HEADER;

/// What a search found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Found {
    pub path: PathBuf,
    pub rev: u64,
}

fn is_sscloud(name: &str) -> bool {
    let n = name.len();
    n > 8 && name.is_char_boundary(n - 8) && name[n - 8..].eq_ignore_ascii_case(".sscloud")
}

/// Whether `name` (beside the missing main file `main`) may be the moved file at all.
pub fn may_be_moved(main: &str, name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    is_sscloud(name)
        && name != main
        && !name.starts_with('.')
        && !lower.contains(".merged-")
        && !lower.contains(".damaged-")
        && !lower.contains(".tmp-")
        && !is_retired_name(main, name)
        && !is_retiring_name(main, name)
}

fn head(p: &Path) -> Option<Vec<u8>> {
    // links are not followed: a link planted in the folder cannot point the sync anywhere else
    let m = fs::symlink_metadata(p).ok()?;
    if !m.is_file() {
        return None;
    }
    let mut out = Vec::with_capacity((m.len() as usize).min(MAX_HEAD));
    fs::File::open(p).ok()?.take(MAX_HEAD as u64).read_to_end(&mut out).ok()?;
    Some(out)
}

/// Searches the folder of the missing file `main_path` for a file of the set `sync_id` (or one of
/// `aliases`) with the encryption `enc` (`None`: a plaintext set). Prefers names that are no
/// conflicted copy, then the highest `rev`, then the smaller name (UTF-8 bytes), so every desktop
/// that searches the same folder picks the same file.
pub fn find_moved(main_path: &Path, sync_id: &str, aliases: &[String], enc: Option<&EncHeader>) -> Option<Found> {
    let dir = main_path.parent()?;
    let main = main_path.file_name()?.to_str()?;
    let mut names: Vec<String> = fs::read_dir(dir)
        .ok()?
        .take(MAX_LISTED)
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| may_be_moved(main, n))
        .collect();
    // copies of the provider last, so the bounded reads go to the likely files first
    names.sort_by(|a, b| is_sibling_name(main, a).cmp(&is_sibling_name(main, b)).then_with(|| a.as_bytes().cmp(b.as_bytes())));
    names
        .into_iter()
        .take(MAX_CANDIDATES)
        .filter_map(|n| {
            let path = dir.join(&n);
            let h = read_header_head(&head(&path)?).ok()?;
            check_enc_expected(&h, enc).ok()?;
            h.accepts(sync_id, aliases).then(|| (is_sibling_name(main, &n), h.rev, n, path))
        })
        .min_by(|a, b| a.0.cmp(&b.0).then(b.1.cmp(&a.1)).then_with(|| a.2.as_bytes().cmp(b.2.as_bytes())))
        .map(|(_, rev, _, path)| Found { path, rev })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync::file::read_header;

    const MAIN: &str = "Socinus Sync.sscloud";

    fn vector(name: &str) -> Vec<u8> {
        let p = Path::new(env!("CARGO_MANIFEST_DIR")).join("../docs/sync/vectors").join(name);
        fs::read(p).unwrap()
    }

    struct Dir(PathBuf);
    impl Dir {
        fn new(tag: &str) -> Self {
            let d = std::env::temp_dir().join(format!("sscloud-locate-{tag}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&d);
            fs::create_dir_all(&d).unwrap();
            Dir(d)
        }
        fn put(&self, name: &str, bytes: &[u8]) {
            fs::write(self.0.join(name), bytes).unwrap();
        }
        fn main(&self) -> PathBuf {
            self.0.join(MAIN)
        }
    }
    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn names_that_can_never_be_the_moved_file() {
        for n in [
            "Socinus Sync.merged-0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.sscloud",
            "Socinus Sync.damaged-2026-12-01.sscloud",
            "Socinus Sync (retiring 0123456789abcdef).sscloud",
            ".Socinus Sync.sscloud.tmp-0123456789ab",
            ".hidden.sscloud",
            "Socinus Sync.sscloud",
            "notes.txt",
            ".sscloud",
            "Other.merged-1.sscloud",
        ] {
            assert!(!may_be_moved(MAIN, n), "{n}");
        }
        for n in ["Renamed.sscloud", "Socinus Sync (1).sscloud", "socinus sync.SSCLOUD", "Synchronisation 2026.sscloud"] {
            assert!(may_be_moved(MAIN, n), "{n}");
        }
    }

    /// The plaintext vector file renamed in the folder is found by its sync id; a file of another
    /// set and the encrypted vector (other encryption) are not.
    #[test]
    fn a_renamed_file_of_the_set_is_found_by_its_header() {
        let plain = vector("file-plain.sscloud");
        let enc = vector("file-enc.sscloud");
        let hp = read_header(&plain).unwrap();
        let he = read_header(&enc).unwrap();
        let d = Dir::new("renamed");
        d.put("Umbenannt.sscloud", &plain);
        d.put("Verschlüsselt.sscloud", &enc);
        let found = find_moved(&d.main(), &hp.sync_id, &[], None).expect("found");
        assert_eq!(found.path.file_name().unwrap(), "Umbenannt.sscloud");
        assert_eq!(found.rev, hp.rev);
        // another set: nothing
        assert_eq!(find_moved(&d.main(), "ffffffffffffffffffffffffffffffff", &[], None), None);
        // an alias of the set counts (§9.5)
        assert!(find_moved(&d.main(), "ffffffffffffffffffffffffffffffff", &[hp.sync_id.clone()], None).is_some());
        // the encrypted set finds only its encrypted file, never the plaintext one (§10.4)
        let e = he.enc.clone().unwrap();
        let f = find_moved(&d.main(), &he.sync_id, &[], Some(&e));
        if he.sync_id == hp.sync_id {
            assert_eq!(f.unwrap().path.file_name().unwrap(), "Verschlüsselt.sscloud");
        } else {
            assert_eq!(f.unwrap().path.file_name().unwrap(), "Verschlüsselt.sscloud");
            assert_eq!(find_moved(&d.main(), &hp.sync_id, &[], Some(&e)), None, "plaintext file is no candidate of an encrypted set");
        }
    }

    #[test]
    fn retired_damaged_and_held_copies_are_never_taken() {
        let plain = vector("file-plain.sscloud");
        let id = read_header(&plain).unwrap().sync_id;
        let d = Dir::new("retired");
        d.put("Socinus Sync.merged-0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.sscloud", &plain);
        d.put("Socinus Sync.damaged-2026-12-01.sscloud", &plain);
        d.put("Socinus Sync (retiring 0123456789abcdef).sscloud", &plain);
        assert_eq!(find_moved(&d.main(), &id, &[], None), None);
    }

    #[test]
    fn a_plain_name_beats_a_conflicted_copy_and_invalid_files_are_skipped() {
        let plain = vector("file-plain.sscloud");
        let id = read_header(&plain).unwrap().sync_id;
        let d = Dir::new("prefer");
        d.put("Socinus Sync (Konflikt).sscloud", &plain);
        d.put("Kaputt.sscloud", &vector("file-foreign.sscloud"));
        d.put("Leer.sscloud", b"");
        d.put("Neu.sscloud", &plain);
        assert_eq!(find_moved(&d.main(), &id, &[], None).unwrap().path.file_name().unwrap(), "Neu.sscloud");
        fs::remove_file(d.0.join("Neu.sscloud")).unwrap();
        assert_eq!(find_moved(&d.main(), &id, &[], None).unwrap().path.file_name().unwrap(), "Socinus Sync (Konflikt).sscloud", "a copy only when nothing else fits");
    }

    #[test]
    fn the_search_is_bounded() {
        let plain = vector("file-plain.sscloud");
        let id = read_header(&plain).unwrap().sync_id;
        let d = Dir::new("bounded");
        // more decoys than headers read, sorted before the real file
        for i in 0..(MAX_CANDIDATES + 5) {
            d.put(&format!("A{i:03}.sscloud"), b"SSCLOUD\x01junk");
        }
        d.put("Z.sscloud", &plain);
        assert_eq!(find_moved(&d.main(), &id, &[], None), None, "only {MAX_CANDIDATES} headers are read");
        // a huge candidate is read only up to its head
        let mut big = plain.clone();
        big.resize(MAX_HEAD * 3, 0);
        let d2 = Dir::new("big");
        d2.put("Groß.sscloud", &big);
        assert!(find_moved(&d2.main(), &id, &[], None).is_some());
    }

    #[cfg(unix)]
    #[test]
    fn links_are_not_followed() {
        let plain = vector("file-plain.sscloud");
        let id = read_header(&plain).unwrap().sync_id;
        let d = Dir::new("link");
        let elsewhere = Dir::new("link-target");
        elsewhere.put("real.sscloud", &plain);
        std::os::unix::fs::symlink(elsewhere.0.join("real.sscloud"), d.0.join("Link.sscloud")).unwrap();
        assert_eq!(find_moved(&d.main(), &id, &[], None), None);
    }
}
