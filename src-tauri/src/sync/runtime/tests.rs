#[test]
fn a_new_link_on_a_machine_that_synced_before_keeps_its_device_id() {
    let dir = std::env::temp_dir().join(format!("sync-gen-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let st = super::SyncState::new(Some(dir.clone()));
    let (instance, _) = st.instance();
    st.save_gen(&instance, 9);
    let e = st.new_engine("0123456789abcdef", "Mac", None, None);
    let _ = std::fs::remove_dir_all(&dir);
    assert_eq!(e.gen_outside, 9);
    assert_eq!(e.gen, e.gen_outside, "a fresh link is no restored backup");
}

#[test]
fn start_over_keeps_an_encrypted_set_encrypted() {
    let own = Some("geheim1234");
    // the UI asks for no passphrase ("Start over", also from the warning about a replaced file)
    assert_eq!(super::link::start_over_passphrase(None, true, own).unwrap().as_deref(), own, "not a plaintext file");
    assert!(super::link::start_over_passphrase(None, true, None).is_err(), "no plaintext file when the passphrase is not known here");
    assert_eq!(super::link::start_over_passphrase(None, false, None).unwrap(), None, "a plaintext set stays plaintext");
    assert_eq!(super::link::start_over_passphrase(Some("neu1234567".into()), true, own).unwrap().as_deref(), Some("neu1234567"), "a new passphrase");
}

/// A settings change or pull never waits for a cycle that holds the engine (slow cloud file
/// access): the values are parked and recorded after it, and the pull is asked for again.
#[test]
fn preferences_never_wait_for_a_running_cycle() {
    use serde_json::json;
    let dir = std::env::temp_dir().join(format!("sync-prefs-park-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let st = super::SyncState::new(Some(dir.clone()));
    let user = crate::user::UserStore::open(&dir.join("user.db"));
    let e = st.new_engine("0123456789abcdef", "Mac", None, None);
    *st.engine.lock() = Some((e, super::Config::default()));
    let values = |step: i64| json!({ "shared.fontStep": step }).as_object().cloned().unwrap();
    let cycle = st.engine.lock();
    let t = std::time::Instant::now();
    assert!(st.prefs_in(&user).is_none(), "a pull gives up while the cycle runs");
    assert_eq!(st.put_prefs_in(&user, &values(1), false, 1_000).unwrap(), 0, "parked");
    assert_eq!(st.put_prefs_in(&user, &values(3), false, 2_000).unwrap(), 0, "parked");
    assert!(t.elapsed() < crate::budget::scaled(Duration::from_secs(2)), "waited for the cycle: {:?}", t.elapsed());
    drop(cycle);
    let (n, pull) = st.record_parked_prefs(&user, 3_000);
    assert!(n >= 1 && pull, "recorded {n}, pull again {pull}");
    assert_eq!(st.record_parked_prefs(&user, 4_000), (0, false), "recorded once");
    // the newest parked value wins
    let applied = st.prefs_in(&user).unwrap_or_default();
    let _ = std::fs::remove_dir_all(&dir);
    assert!(applied.get("shared.fontStep").is_none_or(|v| *v == json!(3)), "{applied:?}");
}

/// Audit 0.4.2: a parked push that cannot be written (user.db refuses) is kept with the ones after
/// it, and a push made meanwhile waits behind them; once the database writes again all are
/// recorded in order (the newest value wins).
#[test]
fn parked_preferences_survive_a_failed_write() {
    use serde_json::json;
    let dir = std::env::temp_dir().join(format!("sync-prefs-retry-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let st = super::SyncState::new(Some(dir.clone()));
    let user = crate::user::UserStore::open(&dir.join("user.db"));
    let e = st.new_engine("0123456789abcdef", "Mac", None, None);
    *st.engine.lock() = Some((e, super::Config::default()));
    let values = |step: i64| json!({ "shared.fontStep": step }).as_object().cloned().unwrap();
    {
        let _cycle = st.engine.lock();
        assert_eq!(st.put_prefs_in(&user, &values(1), false, 1_000).unwrap(), 0, "parked");
        assert_eq!(st.put_prefs_in(&user, &values(2), false, 2_000).unwrap(), 0, "parked");
    }
    let refuse = |on: bool| {
        user.with(|c| {
            let sql = if on {
                "CREATE TEMP TRIGGER refuse_i BEFORE INSERT ON sync_meta BEGIN SELECT RAISE(ABORT, 'disk full'); END;
                 CREATE TEMP TRIGGER refuse_u BEFORE UPDATE ON sync_meta BEGIN SELECT RAISE(ABORT, 'disk full'); END;"
            } else {
                "DROP TRIGGER refuse_i; DROP TRIGGER refuse_u;"
            };
            c.execute_batch(sql)?;
            Ok(())
        })
        .unwrap()
    };
    refuse(true);
    assert_eq!(st.record_parked_prefs(&user, 3_000).0, 0, "nothing written");
    assert_eq!(st.prefs_parked.lock().pushes.len(), 2, "both parked pushes kept");
    assert!(st.put_prefs_in(&user, &values(3), false, 4_000).is_err());
    let parked: Vec<_> = st.prefs_parked.lock().pushes.iter().map(|(v, _)| v["shared.fontStep"].clone()).collect();
    assert_eq!(parked, vec![json!(1), json!(2), json!(3)], "in order, the new one behind");
    refuse(false);
    let (n, _) = st.record_parked_prefs(&user, 5_000);
    assert!(n >= 1, "recorded {n}");
    assert!(st.prefs_parked.lock().pushes.is_empty());
    let applied = st.prefs_in(&user).unwrap_or_default();
    let _ = std::fs::remove_dir_all(&dir);
    assert!(applied.get("shared.fontStep").is_none_or(|v| *v == json!(3)), "{applied:?}");
}

#[test]
fn days_format_as_calendar_dates() {
    assert_eq!(super::chrono_day(0), "1970-01-01");
    assert_eq!(super::chrono_day(1_796_774_400_000), "2026-12-09");
    assert_eq!(super::chrono_day(951_782_400_000), "2000-02-29");
}

use super::{invalid_file, is_idle, timed};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{mpsc, Arc};
use std::time::Duration;

/// Tests that use the slots of [`timed_in`] run one at a time.
static TIMED: parking_lot::Mutex<()> = parking_lot::Mutex::new(());

/// Waits until hanging accesses of a test returned (both slots free again).
fn free_slots() {
    for slot in [&super::MAIN_SLOT, &super::SIBLING_SLOT] {
        while super::timed_in(slot, Duration::from_secs(1), || ()).is_none() {
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

#[test]
fn start_over_names_are_never_taken_for_provider_copies() {
    use super::super::store::is_sibling_name;
    let day = "2026-12-10";
    let first = super::start_over_name("Socinus Sync.sscloud", day, |_| false).unwrap();
    let taken = first.clone();
    let second = super::start_over_name("Socinus Sync.sscloud", day, |n| n == taken).unwrap();
    let taken2 = [first.clone(), second.clone()];
    let third = super::start_over_name(&second, day, |n| taken2.iter().any(|t| t == n)).unwrap();
    for (a, b) in [(&first, &second), (&first, &third), (&second, &third)] {
        assert_ne!(a, b);
        assert!(!is_sibling_name(a, b) && !is_sibling_name(b, a), "{a} / {b}");
        assert!(!is_sibling_name("Socinus Sync.sscloud", b), "{b}");
    }
}

/// `access` again until it gets the slot (the old worker thread frees it when its call returns),
/// for at most two seconds × the timing scale.
fn until_free<T>(mut access: impl FnMut() -> Option<T>) -> Option<T> {
    let until = std::time::Instant::now() + crate::budget::scaled(Duration::from_secs(2));
    loop {
        let got = access();
        if got.is_some() || std::time::Instant::now() >= until {
            return got;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// A sync file on a folder that does not answer: every access hangs for a while.
struct Hang(super::FsFile);

impl Hang {
    /// Longer than the bound `a_folder_that_does_not_answer_…` checks (both × the timing scale).
    fn wait() {
        std::thread::sleep(crate::budget::scaled(Duration::from_millis(600)));
    }
}

impl super::SyncFile for Hang {
    fn name(&self) -> String {
        self.0.name()
    }
    fn stat(&self) -> std::io::Result<Option<super::super::store::FileStat>> {
        Self::wait();
        self.0.stat()
    }
    fn read(&self) -> std::io::Result<Option<Vec<u8>>> {
        Self::wait();
        self.0.read()
    }
    fn write(&self, bytes: &[u8]) -> std::io::Result<()> {
        Self::wait();
        self.0.write(bytes)
    }
    fn siblings(&self) -> std::io::Result<Vec<String>> {
        Self::wait();
        self.0.siblings()
    }
    fn read_sibling(&self, name: &str) -> std::io::Result<Vec<u8>> {
        Self::wait();
        self.0.read_sibling(name)
    }
    fn retire_sibling(&self, from: &str, to: &str) -> std::io::Result<()> {
        Self::wait();
        self.0.retire_sibling(from, to)
    }
    fn retired(&self) -> std::io::Result<Vec<String>> {
        Self::wait();
        self.0.retired()
    }
    fn remove_retired(&self, name: &str) -> std::io::Result<()> {
        Self::wait();
        self.0.remove_retired(name)
    }
}

#[test]
fn a_folder_that_does_not_answer_stops_a_link_instead_of_blocking_it() {
    let _one = TIMED.lock();
    let dir = std::env::temp_dir().join(format!("sync-hang-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let limit = Duration::from_millis(50);
    let file = super::TimedFile { inner: Arc::new(Hang(super::FsFile::new(dir.join("Socinus Sync.sscloud")))), read: limit, write: limit, sibling_read: limit };
    let mut c = crate::user::open_memory().unwrap();
    let st = super::SyncState::new(None);
    let mut e = st.new_engine("0123456789abcdef", "Mac", None, None);
    let started = std::time::Instant::now();
    let r = super::service::link(&mut c, &mut e, &super::NoContent, &file, "66666666666666666666666666666666", None, super::now_ms());
    let took = started.elapsed();
    // the hanging access returns in the background; the slot is free once it did
    free_slots();
    let _ = std::fs::remove_dir_all(&dir);
    assert!(r.is_err(), "a link to a folder that does not answer fails");
    assert!(took < crate::budget::scaled(Duration::from_millis(400)), "it fails at the limit, not when the folder answers ({took:?})");
}

#[test]
fn a_hanging_file_access_is_not_started_again_while_it_hangs() {
    let _one = TIMED.lock();
    let calls = Arc::new(AtomicUsize::new(0));
    let (release, wait) = mpsc::channel::<()>();
    let c = calls.clone();
    assert_eq!(timed(Duration::from_millis(50), move || { c.fetch_add(1, Ordering::SeqCst); let _ = wait.recv(); 1 }), None);
    let c = calls.clone();
    assert_eq!(timed(Duration::from_millis(50), move || { c.fetch_add(1, Ordering::SeqCst); 2 }), None, "still busy");
    assert_eq!(calls.load(Ordering::SeqCst), 1, "no second worker piles up behind a hanging mount");
    release.send(()).unwrap();
    let got = until_free(|| timed(crate::budget::scaled(Duration::from_secs(1)), || 3));
    assert_eq!(got, Some(3), "free again once the hanging access returned");
}

/// A provider that still downloads one sibling: reading it does not return before the test
/// lets it (at most 30 s), everything else answers.
struct SlowSibling(super::FsFile, parking_lot::Mutex<mpsc::Receiver<()>>);

impl super::SyncFile for SlowSibling {
    fn name(&self) -> String {
        self.0.name()
    }
    fn stat(&self) -> std::io::Result<Option<super::super::store::FileStat>> {
        self.0.stat()
    }
    fn read(&self) -> std::io::Result<Option<Vec<u8>>> {
        self.0.read()
    }
    fn write(&self, bytes: &[u8]) -> std::io::Result<()> {
        self.0.write(bytes)
    }
    fn siblings(&self) -> std::io::Result<Vec<String>> {
        self.0.siblings()
    }
    fn read_sibling(&self, name: &str) -> std::io::Result<Vec<u8>> {
        let _ = self.1.lock().recv_timeout(crate::budget::scaled(Duration::from_secs(30)));
        self.0.read_sibling(name)
    }
    fn retire_sibling(&self, from: &str, to: &str) -> std::io::Result<()> {
        self.0.retire_sibling(from, to)
    }
    fn retired(&self) -> std::io::Result<Vec<String>> {
        self.0.retired()
    }
    fn remove_retired(&self, name: &str) -> std::io::Result<()> {
        self.0.remove_retired(name)
    }
}

#[test]
fn a_copy_that_still_downloads_does_not_stop_the_write_of_the_file() {
    let _one = TIMED.lock();
    let dir = std::env::temp_dir().join(format!("sync-slowsib-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let main = dir.join("Socinus Sync.sscloud");
    let mut c = crate::user::open_memory().unwrap();
    let st = super::SyncState::new(None);
    let mut e = st.new_engine("0123456789abcdef", "Mac", None, None);
    super::service::link(&mut c, &mut e, &super::NoContent, &super::FsFile::new(&main), "66666666666666666666666666666666", None, super::now_ms()).unwrap();
    std::fs::write(dir.join("Socinus Sync (1).sscloud"), std::fs::read(&main).unwrap()).unwrap();
    c.execute("INSERT INTO tag (name, created_at) VALUES ('Gnade', 1)", []).unwrap();
    // the copy's read hangs until it is let go (no race of a sleep against the limit); the main
    // file's accesses have limits no load reaches
    let (release, hold) = mpsc::channel();
    let long = crate::budget::scaled(Duration::from_secs(30));
    let file = super::TimedFile { inner: Arc::new(SlowSibling(super::FsFile::new(&main), parking_lot::Mutex::new(hold))), read: long, write: long, sibling_read: Duration::from_millis(50) };
    let r = super::service::cycle(&mut c, &mut e, &super::NoContent, &file, super::now_ms(), &super::CycleOpts { lists_siblings: true, ..Default::default() }).unwrap();
    release.send(()).unwrap();
    free_slots();
    let waiting = e.siblings.summary();
    let _ = std::fs::remove_dir_all(&dir);
    assert_eq!(r.error, None, "a copy the provider still downloads waits; the file is written");
    assert!(r.wrote && r.confirmed);
    assert_eq!(waiting.0, 1, "the copy waits, visibly: {waiting:?}");
    assert_eq!(waiting.2[0].code, Some("E_TIMEOUT"));
}

#[test]
fn a_copy_that_grows_under_the_same_name_is_read_again() {
    let _one = TIMED.lock();
    let dir = std::env::temp_dir().join(format!("sync-growsib-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let main = dir.join("Socinus Sync.sscloud");
    std::fs::write(&main, b"x").unwrap();
    let sib = dir.join("Socinus Sync (1).sscloud");
    std::fs::write(&sib, b"the first part").unwrap();
    let before = super::siblings_timed(&main);
    std::fs::write(&sib, b"the first part and the rest").unwrap();
    let after = super::siblings_timed(&main);
    let _ = std::fs::remove_dir_all(&dir);
    assert!(before.is_some());
    assert_ne!(before, after, "the idle check sees that the copy changed");
}

#[test]
fn a_failed_read_is_retried_and_offers_repair_only_for_invalid_files() {
    let st = Some((10, 20));
    assert!(is_idle(false, st, st, true, true));
    assert!(!is_idle(true, st, st, true, true));
    assert!(!is_idle(false, st, st, true, false), "a new copy beside the file is read");
    // a timeout or a missing file is not an invalid file: no Repair after 24 h
    for code in ["E_TIMEOUT", "E_MISSING", "E_IO", "E_NEED_KEY"] {
        assert!(!invalid_file(code), "{code}");
    }
    for code in ["E_TRUNCATED", "E_MAC", "E_EMPTY"] {
        assert!(invalid_file(code), "{code}");
    }
}

#[test]
fn a_panicking_file_access_frees_its_slot_and_failures_back_off() {
    let _one = TIMED.lock();
    assert_eq!(timed(Duration::from_secs(2), || -> u8 { panic!("access failed") }), None);
    let got = until_free(|| timed(crate::budget::scaled(Duration::from_secs(1)), || 7));
    assert_eq!(got, Some(7), "the slot is free again after a panic");
    assert_eq!(super::sched::retry_delay(super::sched::Retry::Transient, 1), Duration::from_secs(15));
    assert_eq!(super::sched::retry_delay(super::sched::Retry::Transient, 3), Duration::from_secs(60));
    assert_eq!(super::sched::retry_delay(super::sched::Retry::Transient, 40), super::sched::TRANSIENT_MAX);
    for code in ["E_VERIFY", "E_PLACEHOLDER", "E_CHANGED", "E_TRUNCATED"] {
        assert_eq!(super::state_of(code), "waiting", "{code}");
    }
    assert!(!invalid_file("E_VERIFY") && !invalid_file("E_PLACEHOLDER"), "no Repair offer for them");
}

#[test]
fn a_link_setting_without_link_state_is_not_linked() {
    let c = crate::user::open_memory().unwrap();
    super::db::set_meta(&c, "config", &serde_json::json!({"path": "/tmp/x.sscloud", "encrypted": true})).unwrap();
    let user = crate::user::UserStore::from_connection(c);
    let st = super::SyncState::new(None);
    st.load(&user);
    assert!(st.engine.lock().is_none(), "no engine with an empty device id and no encryption expectation");
    assert!(!st.status().linked);
}

/// The user's pause is part of the link settings in `user.db`, so it outlasts a restart; older
/// settings without it are not paused.
#[test]
fn a_user_pause_is_kept_with_the_link_settings() {
    let mut c = super::Config { path: "/x/Socinus Sync.sscloud".into(), user_paused: true, ..Default::default() };
    let back = super::Config::from(&c.to_json());
    assert!(back.user_paused);
    assert_eq!(back.path, c.path);
    c.user_paused = false;
    assert!(!super::Config::from(&c.to_json()).user_paused);
    assert!(!super::Config::from(&serde_json::json!({"path": "/x/a.sscloud", "encrypted": false})).user_paused);
    // a write pause is not persisted: a restart reads again
    let w = super::Config { paused: Some("E_WRITE"), ..Default::default() };
    assert!(super::Config::from(&w.to_json()).paused.is_none());
}

/// The last run's counts are a bounded list, largest first, without empty entries.
#[test]
fn the_last_run_counts_are_bounded_and_sorted() {
    let mut m = std::collections::BTreeMap::new();
    for i in 0..500 {
        m.insert(format!("e{i:03}"), i % 7);
    }
    m.insert("bookmark".into(), 1000);
    let l = super::count_list(&m);
    assert_eq!(l.len(), super::SUMMARY_ENTITIES);
    assert_eq!(l[0], ("bookmark".to_string(), 1000));
    assert!(l.windows(2).all(|w| w[0].1 >= w[1].1));
    assert!(l.iter().all(|(_, n)| *n > 0));
    assert!(super::count_list(&Default::default()).is_empty());
}

/// Quitting cancels at the deadline: a status error of the cancel is no failure and needs no user.
#[test]
fn a_cancelled_cycle_is_no_failure() {
    assert_eq!(super::state_of("E_CANCELLED"), "waiting");
    assert_eq!(super::state_of("E_MOVED"), "syncing");
    assert_eq!(super::static_code("E_MOVED"), "E_MOVED");
    assert_eq!(super::static_code("anything else"), "E_OTHER");
    let st = super::SyncState::new(None);
    assert!(!st.cancelled());
    st.gate.quit(std::time::Instant::now());
    assert!(st.cancelled(), "past the deadline");
}
