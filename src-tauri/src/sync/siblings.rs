//! The lifecycle of siblings in Studio (§9.2 "Sibling lifecycle in Studio", non-normative):
//! which provider copies a cycle reads, which wait to be read again, which will not merge as they
//! are, and which wait for their rename. Session state only: after a restart every copy is read
//! again, which is safe because merging is idempotent.
//!
//! A copy is keyed by its name and judged by its whole bytes (SHA-256): when its size or time
//! changes, or a periodic look finds other bytes, it is read and judged again at once, whatever
//! was decided about its earlier bytes. Only two verdicts stop the retries: a copy that will never
//! merge as it is (another set, other encryption, a newer format, too large) and a copy whose
//! invalid bytes stayed the same for [`STABLE_MS`] over [`STABLE_READS`] reads (damaged). Both
//! stay visible and are looked at again every [`RECHECK_MS`] and whenever the set's context
//! (ids, encryption, passphrase) changes.
//!
//! The memo's times are milliseconds on whatever clock its caller passes: Studio passes a
//! monotonic one ([`mono_ms`]), so a wall clock that jumps neither stalls nor rushes a retry.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::OnceLock;
use std::time::Instant;

use serde::Serialize;

use super::file::MAX_FILE;

/// Milliseconds on a monotonic clock, counted from the first call in this process (the memo's
/// clock in Studio).
pub fn mono_ms() -> i64 {
    static START: OnceLock<Instant> = OnceLock::new();
    START.get_or_init(Instant::now).elapsed().as_millis() as i64
}

/// Copies read per cycle; due copies beyond it (or beyond about one file of the size limit) are
/// read in the next cycles, new and changed ones first.
pub const MAX_PER_CYCLE: usize = 8;
/// First retry of a copy that could not be read, merged or renamed; doubled up to [`RETRY_MAX_MS`].
pub const RETRY_MIN_MS: i64 = 15_000;
pub const RETRY_MAX_MS: i64 = 300_000;
/// Invalid bytes that stayed the same this long, over this many reads, are taken for damaged.
pub const STABLE_MS: i64 = 10 * 60_000;
pub const STABLE_READS: u32 = 3;
/// A refused copy is read again this often (and whenever it or the context changes).
pub const RECHECK_MS: i64 = 30 * 60_000;
/// The download of an online-only copy is requested again after this long.
pub const DOWNLOAD_EVERY_MS: i64 = 10 * 60_000;
/// Copies listed in the status at most.
const VIEW_MAX: usize = 10;

/// Where a copy stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Phase {
    /// Not merged yet: read again at `next` (new, incomplete, locked, still downloading, online only).
    Waiting,
    /// Will not merge as it is (another set, other encryption, a newer format, too large, damaged).
    Refused,
    /// Merged into a write that is not confirmed yet; read again at `next` unless it is confirmed.
    Merged,
    /// Merged and confirmed: renamed at `next` (a failed rename is retried from the step that failed;
    /// the bytes are not merged again and the file is not written again).
    Retiring,
}

impl Phase {
    fn as_str(self) -> &'static str {
        match self {
            Phase::Waiting => "waiting",
            Phase::Refused => "refused",
            Phase::Merged => "merged",
            Phase::Retiring => "retiring",
        }
    }
}

/// What a folder listing shows of one copy.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Listed {
    pub name: String,
    /// Size and modification time (ms) where the platform tells them and the listing asked for
    /// them (`None`: unknown this time, not a change).
    pub stat: Option<(u64, i64)>,
    /// Online only: the provider keeps a placeholder that a read does not download.
    pub placeholder: bool,
}

/// What a cycle does with the copies.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Plan {
    /// Read now, in this order.
    pub read: Vec<String>,
    /// Placeholders whose download is requested now.
    pub download: Vec<String>,
    /// Due copies left to the next cycle by the limits.
    pub more: bool,
}

/// The outcome of a retirement (§9.2: two renames, each after a check of the bytes).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Retire {
    Done,
    /// The copy is gone (another desktop retired it).
    Gone,
    /// The copy holds other bytes than were merged: read again.
    Changed,
    /// The copy is where it was; the provider refused a rename or its check (a lock), or the
    /// retired name is too long for the folder (`E_NAME_TOO_LONG`): retried later.
    Failed(&'static str),
    /// The first rename went through and the copy waits under this held name for the second one,
    /// which alone is retried later (with the failure's code).
    Held(String, &'static str),
}

/// One copy in the status.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub name: String,
    /// `waiting`, `refused` or `retiring`.
    pub state: &'static str,
    pub code: Option<&'static str>,
}

#[derive(Debug, Clone)]
struct Entry {
    phase: Phase,
    code: Option<&'static str>,
    /// What the listings showed (the last size and time known; a placeholder), and the size and
    /// time when the copy was last read.
    listed: Option<(u64, i64)>,
    placeholder: bool,
    stat: Option<(u64, i64)>,
    read: bool,
    /// SHA-256 of the bytes last read; since when they are the same and how often they were judged.
    sha: Option<String>,
    since: i64,
    reads: u32,
    next: i64,
    tries: u32,
    asked: Option<i64>,
}

impl Entry {
    fn new(now: i64) -> Self {
        Entry { phase: Phase::Waiting, code: None, listed: None, placeholder: false, stat: None, read: false, sha: None, since: now, reads: 0, next: now, tries: 0, asked: None }
    }
}

/// A verdict that holds as long as the bytes and the context do (for a rename: as long as the
/// names do).
fn definitive(code: &str) -> bool {
    matches!(code, "E_OTHER_SET" | "E_DOWNGRADE" | "E_MAJOR" | "E_TOO_LARGE" | "E_NEED_KEY" | "E_WRONG_KEY" | "E_NOT_FILE" | "E_NAME_TOO_LONG")
}

fn backoff(tries: u32) -> i64 {
    (RETRY_MIN_MS << tries.min(8)).min(RETRY_MAX_MS)
}

/// The copies beside the sync file and what was decided about them.
#[derive(Debug, Default, Clone)]
pub struct Memo {
    entries: BTreeMap<String, Entry>,
    context: String,
    /// Listings that failed in a row (a read still hangs in the siblings' slot, the folder does
    /// not answer): the copies wait longer each time ([`Memo::postpone`]).
    postponed: u32,
    /// A listing was planned since the memo began (a session's first cycle always reads).
    planned: bool,
}

impl Memo {
    fn set(name: &str, e: &mut Entry, phase: Phase, code: Option<&'static str>) {
        if e.phase != phase || e.code != code {
            log::info!(target: "sync", "conflicted copy {name:?}: {} {}", phase.as_str(), code.unwrap_or(""));
            e.phase = phase;
            e.code = code;
        }
    }

    /// The set's context (ids, encryption, passphrase): when it changes, refused copies are judged
    /// again at once (another set may have become an alias, a passphrase may have been entered).
    pub fn set_context(&mut self, context: String, now: i64) {
        if context != self.context {
            for e in self.entries.values_mut().filter(|e| e.phase == Phase::Refused) {
                e.next = now;
            }
            self.context = context;
        }
    }

    /// Which copies to read now. Copies no longer listed are forgotten; new and changed ones come
    /// first, then due retries, then due rechecks of refused ones. A copy listed without its size
    /// and time keeps the ones known.
    pub fn plan(&mut self, listed: &[Listed], now: i64) -> Plan {
        self.postponed = 0;
        self.planned = true;
        let names: BTreeSet<&str> = listed.iter().map(|l| l.name.as_str()).collect();
        self.entries.retain(|n, _| {
            let keep = names.contains(n.as_str());
            if !keep {
                log::info!(target: "sync", "conflicted copy {n:?}: gone");
            }
            keep
        });
        let mut plan = Plan::default();
        let mut due: Vec<(u8, &str, u64)> = Vec::new();
        for l in listed {
            let e = self.entries.entry(l.name.clone()).or_insert_with(|| Entry::new(now));
            e.placeholder = l.placeholder;
            e.listed = if l.placeholder { None } else { l.stat.or(e.listed) };
            if l.placeholder {
                Self::set(&l.name, e, Phase::Waiting, Some("E_PLACEHOLDER"));
                e.read = false;
                e.stat = None;
                if e.asked.is_none_or(|t| now - t >= DOWNLOAD_EVERY_MS) {
                    e.asked = Some(now);
                    plan.download.push(l.name.clone());
                }
                e.next = e.asked.unwrap_or(now) + DOWNLOAD_EVERY_MS;
                continue;
            }
            if e.listed.is_some_and(|(len, _)| len > MAX_FILE) {
                // §6.4: never read into memory
                Self::set(&l.name, e, Phase::Refused, Some("E_TOO_LARGE"));
                e.read = true;
                e.stat = e.listed;
                e.next = now + RECHECK_MS;
                continue;
            }
            if !e.read || e.stat != e.listed {
                due.push((0, &l.name, e.listed.map_or(0, |s| s.0)));
            } else if e.phase != Phase::Retiring && e.next <= now {
                due.push((if e.phase == Phase::Refused { 2 } else { 1 }, &l.name, e.listed.map_or(0, |s| s.0)));
            }
        }
        due.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(b.1)));
        let mut bytes = 0u64;
        for (_, name, len) in due {
            if plan.read.len() >= MAX_PER_CYCLE || (!plan.read.is_empty() && bytes + len > MAX_FILE) {
                plan.more = true;
                break;
            }
            bytes += len;
            plan.read.push(name.to_string());
        }
        plan
    }

    /// Whether a listing shows what the copies were when the last cycle listed them (the idle
    /// check, §9.1 step 1): the same names, placeholders where there were placeholders, and for
    /// each name listed with a size and time the ones known (a name whose size and time were never
    /// asked for, beyond the stats of a listing, counts as unchanged). Never before the first plan.
    pub fn unchanged(&self, listed: &[Listed]) -> bool {
        self.planned
            && listed.len() == self.entries.len()
            && listed.iter().all(|l| {
                self.entries.get(&l.name).is_some_and(|e| e.placeholder == l.placeholder && (l.stat.is_none() || e.listed.is_none() || l.stat == e.listed))
            })
    }

    /// The listing failed: nothing is known, nothing is forgotten; no copy is due before a wait
    /// that doubles with every failed listing in a row, from 15 s up to 5 minutes (a read that
    /// still hangs in the siblings' slot, a folder that does not answer, is not asked again at once).
    pub fn postpone(&mut self, now: i64) {
        let at = now + backoff(self.postponed);
        self.postponed = self.postponed.saturating_add(1);
        for e in self.entries.values_mut() {
            e.next = e.next.max(at);
        }
    }

    /// Whether the last listing failed (the idle check then counts the copies as unchanged; the
    /// waits of [`Memo::postpone`] decide when a cycle looks again).
    pub fn postponed(&self) -> bool {
        self.postponed > 0
    }

    /// A planned copy was read (`sha` of all its bytes); the cycle judges it. Until it does (a
    /// cycle that stops before its step 6 does not), the copy is read again with backoff.
    /// Returns whether the bytes go to the merge: not those of a copy that was merged into a
    /// confirmed write and waits for its rename (they are in the file; merging them again would
    /// only write the file again, §9.2).
    pub fn read_ok(&mut self, name: &str, sha: String, now: i64) -> bool {
        let Some(e) = self.entries.get_mut(name) else { return true };
        if e.phase == Phase::Retiring && e.sha.as_deref() == Some(sha.as_str()) {
            e.read = true;
            e.stat = e.listed;
            return false;
        }
        if e.sha.as_deref() != Some(sha.as_str()) {
            // other bytes: a download that went on, a newer copy under the same name
            e.since = now;
            e.reads = 0;
            e.tries = 0;
            e.sha = Some(sha);
            // what was merged is gone from the folder; these bytes are never renamed unjudged
            if matches!(e.phase, Phase::Merged | Phase::Retiring) {
                Self::set(name, e, Phase::Waiting, None);
            }
        }
        e.read = true;
        e.stat = e.listed;
        e.next = now + backoff(e.tries);
        e.tries += 1;
        true
    }

    /// A planned copy could not be read (locked, timed out): read again with backoff.
    pub fn read_failed(&mut self, name: &str, code: &'static str, now: i64) {
        let Some(e) = self.entries.get_mut(name) else { return };
        e.read = true;
        e.stat = e.listed;
        if definitive(code) {
            Self::set(name, e, Phase::Refused, Some(code));
            e.next = now + RECHECK_MS;
        } else {
            Self::set(name, e, Phase::Waiting, Some(code));
            e.next = now + backoff(e.tries);
            e.tries += 1;
        }
    }

    /// A planned copy disappeared before it was read.
    pub fn forget(&mut self, name: &str) {
        if self.entries.remove(name).is_some() {
            log::info!(target: "sync", "conflicted copy {name:?}: gone");
        }
    }

    /// The cycle's verdicts on the copies it read (`None`: merged). A merged copy and one still
    /// arriving keep the retry time of their read ([`Memo::read_ok`]).
    pub fn judged(&mut self, verdicts: &[(String, Option<&'static str>)], now: i64) {
        for (name, verdict) in verdicts {
            let Some(e) = self.entries.get_mut(name) else { continue };
            match *verdict {
                None => Self::set(name, e, Phase::Merged, None),
                Some(code) if definitive(code) => {
                    Self::set(name, e, Phase::Refused, Some(code));
                    e.next = now + RECHECK_MS;
                }
                Some(code) => {
                    // incomplete or damaged: only bytes that stay the same long enough are damaged
                    e.reads += 1;
                    if e.reads >= STABLE_READS && now - e.since >= STABLE_MS {
                        Self::set(name, e, Phase::Refused, Some(code));
                        e.next = now + RECHECK_MS;
                    } else {
                        Self::set(name, e, Phase::Waiting, Some(code));
                    }
                }
            }
        }
    }

    /// A write is confirmed: every merged copy is in the file and may be renamed now (§9.1 step 11).
    pub fn confirmed(&mut self, now: i64) {
        for (name, e) in self.entries.iter_mut().filter(|(_, e)| e.phase == Phase::Merged) {
            Self::set(name, e, Phase::Retiring, None);
            e.next = now;
            e.tries = 0;
        }
    }

    /// Copies whose rename is due: name and the SHA-256 of the bytes that were merged.
    pub fn to_retire(&self, now: i64) -> Vec<(String, String)> {
        self.entries
            .iter()
            .filter(|(_, e)| e.phase == Phase::Retiring && e.next <= now)
            .filter_map(|(n, e)| Some((n.clone(), e.sha.clone()?)))
            .collect()
    }

    pub fn retired(&mut self, name: &str, outcome: Retire, now: i64) {
        match outcome {
            Retire::Done | Retire::Gone => {
                self.entries.remove(name);
            }
            Retire::Changed => {
                if let Some(e) = self.entries.get_mut(name) {
                    Self::set(name, e, Phase::Waiting, None);
                    e.read = false;
                    e.next = now;
                }
            }
            Retire::Failed(code) => {
                if let Some(e) = self.entries.get_mut(name) {
                    Self::rename_later(name, e, code, now);
                }
            }
            Retire::Held(held, code) => {
                // the copy is under its held name now: only the second rename is left, and its
                // bytes, merged and confirmed, are not merged again (no new write)
                if let Some(mut e) = self.entries.remove(name) {
                    log::info!(target: "sync", "conflicted copy {name:?}: held as {held:?} for its second rename");
                    Self::rename_later(&held, &mut e, code, now);
                    self.entries.insert(held, e);
                }
            }
        }
    }

    fn rename_later(name: &str, e: &mut Entry, code: &'static str, now: i64) {
        Self::set(name, e, Phase::Retiring, Some(code));
        e.next = now + if definitive(code) { RECHECK_MS } else { backoff(e.tries) };
        e.tries += 1;
    }

    /// Whether a copy is due (read, renamed, a download asked again): no idle cycle.
    pub fn due(&self, now: i64) -> bool {
        self.entries.values().any(|e| e.next <= now)
    }

    /// When the next copy is due.
    pub fn next_due(&self) -> Option<i64> {
        self.entries.values().map(|e| e.next).min()
    }

    /// For the status: copies waiting to be merged, copies that will not merge as they are, and
    /// up to [`VIEW_MAX`] of them (refused first) with renames still to do.
    pub fn summary(&self) -> (usize, usize, Vec<View>) {
        let count = |p: Phase| self.entries.values().filter(|e| e.phase == p).count();
        let mut list: Vec<(u8, View)> = self
            .entries
            .iter()
            .filter_map(|(n, e)| {
                let rank = match e.phase {
                    Phase::Refused => 0,
                    Phase::Waiting => 1,
                    Phase::Retiring => 2,
                    Phase::Merged => return None,
                };
                Some((rank, View { name: n.clone(), state: e.phase.as_str(), code: e.code }))
            })
            .collect();
        list.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.name.cmp(&b.1.name)));
        (count(Phase::Waiting), count(Phase::Refused), list.into_iter().take(VIEW_MAX).map(|(_, v)| v).collect())
    }

    /// The phase and code of a copy (tests).
    #[cfg(test)]
    pub fn phase(&self, name: &str) -> Option<(Phase, Option<&'static str>)> {
        self.entries.get(name).map(|e| (e.phase, e.code))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn l(name: &str, len: u64, t: i64) -> Listed {
        Listed { name: name.into(), stat: Some((len, t)), placeholder: false }
    }

    #[test]
    fn new_and_changed_copies_come_first_and_the_limits_leave_the_rest_for_later() {
        let mut m = Memo::default();
        let list: Vec<Listed> = (0..10).map(|i| l(&format!("c{i}"), 10, 1)).collect();
        let p = m.plan(&list, 0);
        assert_eq!(p.read.len(), MAX_PER_CYCLE);
        assert!(p.more);
        for n in &p.read {
            m.read_ok(n, "aa".into(), 0);
        }
        m.judged(&p.read.iter().map(|n| (n.clone(), Some("E_MAGIC"))).collect::<Vec<_>>(), 0);
        // one second later: the two unread ones, not the retries
        let p = m.plan(&list, 1000);
        assert_eq!(p.read, vec!["c8".to_string(), "c9".to_string()]);
        assert!(!p.more);
    }

    #[test]
    fn invalid_bytes_wait_until_they_stayed_the_same_long_enough() {
        let mut m = Memo::default();
        let mut now = 0;
        let list = [l("c", 10, 1)];
        let mut reads = 0;
        while now < 2 * STABLE_MS {
            let p = m.plan(&list, now);
            if !p.read.is_empty() {
                reads += 1;
                m.read_ok("c", "aa".into(), now);
                m.judged(&[("c".into(), Some("E_TRUNCATED"))], now);
            }
            if m.phase("c").unwrap().0 == Phase::Refused {
                break;
            }
            assert_eq!(m.phase("c"), Some((Phase::Waiting, Some("E_TRUNCATED"))));
            now += 5000;
        }
        assert!(now >= STABLE_MS, "damaged only after {STABLE_MS} ms ({now})");
        assert!(reads >= STABLE_READS as usize && reads < 12, "with backoff ({reads} reads)");
        // other bytes under the name: judged again at once
        let p = m.plan(&[l("c", 11, 2)], now + 1000);
        assert_eq!(p.read, vec!["c".to_string()]);
        m.read_ok("c", "bb".into(), now + 1000);
        m.judged(&[("c".into(), Some("E_TRUNCATED"))], now + 1000);
        assert_eq!(m.phase("c"), Some((Phase::Waiting, Some("E_TRUNCATED"))), "new bytes start over");
    }

    #[test]
    fn refused_copies_are_judged_again_when_the_context_changes() {
        let mut m = Memo::default();
        m.set_context("a".into(), 0);
        let list = [l("c", 10, 1)];
        m.plan(&list, 0);
        m.read_ok("c", "aa".into(), 0);
        m.judged(&[("c".into(), Some("E_OTHER_SET"))], 0);
        assert_eq!(m.phase("c"), Some((Phase::Refused, Some("E_OTHER_SET"))));
        assert!(m.plan(&list, 1000).read.is_empty());
        m.set_context("b".into(), 2000);
        assert_eq!(m.plan(&list, 2000).read, vec!["c".to_string()]);
        // and anyway every RECHECK_MS
        m.judged(&[("c".into(), Some("E_OTHER_SET"))], 2000);
        assert!(m.plan(&list, 3000).read.is_empty());
        assert_eq!(m.plan(&list, 2000 + RECHECK_MS).read, vec!["c".to_string()]);
    }

    #[test]
    fn a_refused_rename_is_retried_without_reading_the_copy_again() {
        let mut m = Memo::default();
        let list = [l("c", 10, 1)];
        m.plan(&list, 0);
        m.read_ok("c", "aa".into(), 0);
        m.judged(&[("c".into(), None)], 0);
        assert!(m.to_retire(0).is_empty(), "not before the write is confirmed");
        m.confirmed(0);
        assert_eq!(m.to_retire(0), vec![("c".to_string(), "aa".to_string())]);
        m.retired("c", Retire::Failed("E_IO"), 0);
        assert!(m.plan(&list, RETRY_MIN_MS).read.is_empty(), "a merged copy is not read again");
        assert!(m.to_retire(1000).is_empty());
        assert_eq!(m.to_retire(RETRY_MIN_MS).len(), 1);
        m.retired("c", Retire::Done, RETRY_MIN_MS);
        assert!(m.to_retire(i64::MAX).is_empty());
        assert_eq!(m.next_due(), None);
    }

    #[test]
    fn other_bytes_that_no_cycle_judged_are_never_renamed_as_merged() {
        let mut m = Memo::default();
        m.plan(&[l("c", 10, 1)], 0);
        m.read_ok("c", "aa".into(), 0);
        m.judged(&[("c".into(), None)], 0);
        // the write was not confirmed; newer bytes under the name are read by a cycle that stops
        // before it judges the copies (the main file is half uploaded)
        assert_eq!(m.plan(&[l("c", 12, 2)], 1000).read, vec!["c".to_string()]);
        m.read_ok("c", "bb".into(), 1000);
        m.confirmed(2000);
        assert!(m.to_retire(i64::MAX).is_empty(), "the bytes under the name were never merged");
        // read again after a while, not in every cycle
        assert!(m.plan(&[l("c", 12, 2)], 2000).read.is_empty());
        let t = 1000 + RETRY_MIN_MS;
        assert_eq!(m.plan(&[l("c", 12, 2)], t).read, vec!["c".to_string()]);
        // the same for a copy whose rename waits
        m.read_ok("c", "bb".into(), t);
        m.judged(&[("c".into(), None)], t);
        m.confirmed(t);
        m.retired("c", Retire::Failed("E_IO"), t);
        assert_eq!(m.plan(&[l("c", 14, 3)], t + 1000).read, vec!["c".to_string()]);
        m.read_ok("c", "cc".into(), t + 1000);
        assert!(m.to_retire(i64::MAX).is_empty(), "nor are those of a copy whose rename waited");
        assert_eq!(m.phase("c"), Some((Phase::Waiting, None)));
    }

    #[test]
    fn placeholders_ask_for_the_download_and_wait() {
        let mut m = Memo::default();
        let ph = [Listed { name: "c".into(), stat: None, placeholder: true }];
        let p = m.plan(&ph, 0);
        assert_eq!(p.download, vec!["c".to_string()]);
        assert!(p.read.is_empty());
        assert!(m.plan(&ph, 1000).download.is_empty(), "asked once per {DOWNLOAD_EVERY_MS} ms");
        assert_eq!(m.plan(&ph, DOWNLOAD_EVERY_MS).download.len(), 1);
        assert_eq!(m.summary().0, 1, "shown as waiting");
        // downloaded: read at once
        assert_eq!(m.plan(&[l("c", 10, 1)], DOWNLOAD_EVERY_MS + 1).read, vec!["c".to_string()]);
    }

    #[test]
    fn a_copy_held_between_its_two_renames_waits_there_for_the_second_one_without_a_new_merge() {
        let mut m = Memo::default();
        m.plan(&[l("c", 10, 1)], 0);
        assert!(m.read_ok("c", "aa".into(), 0), "new bytes go to the merge");
        m.judged(&[("c".into(), None)], 0);
        m.confirmed(0);
        // the first rename went through, the second did not: the copy is under its held name now
        m.retired("c", Retire::Held("h".into(), "E_IO"), 0);
        assert_eq!(m.phase("c"), None);
        assert_eq!(m.phase("h"), Some((Phase::Retiring, Some("E_IO"))));
        let held = [l("h", 10, 1)];
        assert!(m.unchanged(&held), "the memo follows the rename");
        assert!(m.plan(&held, 1000).read.is_empty(), "a held copy is not read as a new one");
        assert!(m.to_retire(1000).is_empty());
        assert_eq!(m.to_retire(RETRY_MIN_MS), vec![("h".to_string(), "aa".to_string())], "only the second rename is retried");
        // the provider touches it: read again, but its bytes are in the file and not merged again
        assert_eq!(m.plan(&[l("h", 10, 2)], RETRY_MIN_MS).read, vec!["h".to_string()]);
        assert!(!m.read_ok("h", "aa".into(), RETRY_MIN_MS));
        assert_eq!(m.phase("h"), Some((Phase::Retiring, Some("E_IO"))));
        assert_eq!(m.to_retire(RETRY_MIN_MS).len(), 1, "its rename stays due");
        m.retired("h", Retire::Failed("E_IO"), RETRY_MIN_MS);
        assert_eq!(m.to_retire(RETRY_MIN_MS + RETRY_MIN_MS).len(), 0, "backoff");
        m.retired("h", Retire::Done, 4 * RETRY_MIN_MS);
        assert_eq!(m.next_due(), None);
        // a retired name too long for the folder is tried again rarely
        m.plan(&[l("d", 10, 1)], 0);
        m.read_ok("d", "dd".into(), 0);
        m.judged(&[("d".into(), None)], 0);
        m.confirmed(0);
        m.retired("d", Retire::Failed("E_NAME_TOO_LONG"), 0);
        assert!(m.to_retire(RETRY_MAX_MS).is_empty());
        assert_eq!(m.to_retire(RECHECK_MS).len(), 1);
    }

    #[test]
    fn a_listing_that_keeps_failing_makes_the_copies_wait_longer_each_time() {
        let mut m = Memo::default();
        let list = [l("c", 10, 1), l("d", 10, 1)];
        m.plan(&list, 0);
        m.read_failed("c", "E_TIMEOUT", 0);
        m.read_failed("d", "E_TIMEOUT", 0);
        let mut now = RETRY_MIN_MS;
        let mut waits = Vec::new();
        for _ in 0..7 {
            assert!(m.due(now));
            m.postpone(now);
            assert!(!m.due(now) && m.postponed());
            let next = m.next_due().unwrap();
            waits.push(next - now);
            now = next;
        }
        assert_eq!(waits, [15_000, 30_000, 60_000, 120_000, 240_000, 300_000, 300_000]);
        // a listing that works again ends it
        m.plan(&list, now);
        assert!(!m.postponed());
        m.postpone(now);
        assert_eq!(m.next_due(), Some(now + RETRY_MIN_MS));
    }

    #[test]
    fn the_idle_check_compares_a_listing_with_what_the_last_cycle_saw() {
        let mut m = Memo::default();
        assert!(!m.unchanged(&[]), "a session's first cycle reads");
        let ph = Listed { name: "b".into(), stat: None, placeholder: true };
        let list = [l("a", 10, 1), ph.clone()];
        m.plan(&list, 0);
        assert!(m.unchanged(&list));
        assert!(!m.unchanged(&[l("a", 10, 1)]), "a copy went");
        assert!(!m.unchanged(&[l("a", 10, 1), ph.clone(), l("c", 1, 1)]), "a copy came");
        assert!(!m.unchanged(&[l("a", 11, 2), ph.clone()]), "a copy changed");
        assert!(!m.unchanged(&[l("a", 10, 1), l("b", 10, 3)]), "a placeholder was downloaded");
        // a name listed without size and time (beyond the stats of one listing) is no change, keeps
        // the ones known and is not read again for want of them
        let unstatted = [Listed { name: "a".into(), stat: None, placeholder: false }, ph.clone()];
        assert!(m.unchanged(&unstatted));
        m.read_ok("a", "aa".into(), 0);
        m.judged(&[("a".into(), Some("E_MAGIC"))], 0);
        assert!(m.plan(&unstatted, 1000).read.is_empty());
        assert!(m.unchanged(&list) && !m.unchanged(&[l("a", 12, 5), ph]));
    }

    #[test]
    fn copies_beyond_the_size_limit_are_never_read() {
        let mut m = Memo::default();
        let p = m.plan(&[l("c", MAX_FILE + 1, 1), l("d", 10, 1)], 0);
        assert_eq!(p.read, vec!["d".to_string()]);
        assert_eq!(m.phase("c"), Some((Phase::Refused, Some("E_TOO_LARGE"))));
        assert_eq!(m.summary().1, 1);
    }
}
