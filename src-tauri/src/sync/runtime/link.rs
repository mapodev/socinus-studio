//! Linking and settings of sync (the commands): inspect, link and unlink, devices, repair, start over.

use super::*;

pub(super) fn check_name(name: &str) -> Result<String> {
    let n = name.trim();
    if n.is_empty() || n.chars().count() > 80 {
        return Err(invalid("sync.err.deviceName"));
    }
    Ok(n.to_string())
}

pub(super) fn check_passphrase(p: Option<&str>) -> Result<Option<String>> {
    match p.filter(|p| !p.is_empty()) {
        None => Ok(None),
        Some(p) if p.chars().count() > 256 => Err(invalid("sync.err.passphrase")),
        Some(p) if crate::sync::crypto::passphrase_ok(p) => Ok(Some(p.to_string())),
        Some(_) => Err(invalid("sync.err.passphrase")),
    }
}

pub(super) fn check_path(p: &str) -> Result<PathBuf> {
    if p.is_empty() || p.len() > 4096 || p.contains('\0') {
        return Err(invalid("sync.err.path"));
    }
    // a link the user chose is followed once here, so the stored path is the real file or folder
    let path = PathBuf::from(p);
    let probe = path.clone();
    Ok(timed(STAT_TIMEOUT, move || resolved(&probe)).unwrap_or(path))
}

/// What a file holds before joining it (no key needed for the header).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Inspect {
    pub valid: bool,
    pub error: Option<String>,
    pub encrypted: bool,
    pub devices: Vec<String>,
    pub preview: Option<db::Preview>,
}

/// Reads a candidate file: header, devices and (with the key, when needed) the join preview.
pub fn inspect(app: &AppHandle, file: &str, passphrase: Option<&str>) -> Result<Inspect> {
    let path = check_path(file)?;
    let bytes = TimedFile::new(&path).read().ok().flatten().ok_or_else(|| invalid("E_MISSING"))?;
    let header = match read_header(&bytes) {
        Ok(h) => h,
        Err(e) => return Ok(Inspect { valid: false, error: Some(e.code.into()), encrypted: false, devices: vec![], preview: None }),
    };
    let st = app.state::<SyncState>();
    let mut e = st.new_engine("0000000000000000", "probe", passphrase.map(str::to_string), None);
    let encrypted = header.enc.is_some();
    match e.decode(&bytes) {
        Err(err) => Ok(Inspect { valid: false, error: Some(err.code.into()), encrypted, devices: vec![], preview: None }),
        Ok(dec) => {
            let devices = dec.state.get("device").map(|m| m.values().filter(|r| !r.del.v).filter_map(|r| r.f.get("name")?.v.as_str().map(str::to_string)).take(50).collect()).unwrap_or_default();
            let store = content_of(app);
            let content: Box<dyn Content + '_> = match &store {
                Some(s) => Box::new(StoreContent::new(s)),
                None => Box::new(NoContent),
            };
            let user = app.state::<UserStore>();
            let preview = user.with(|c| service::preview(c, &mut e, &*content, Some(&dec.state), now_ms()))?;
            Ok(Inspect { valid: true, error: None, encrypted, devices, preview: Some(preview) })
        }
    }
}

/// Creates `<folder>/Socinus Sync.sscloud` (or joins `file`) and links this installation.
pub fn link(app: &AppHandle, create_in: Option<&str>, open: Option<&str>, device_name: &str, passphrase: Option<&str>, accept_other: bool) -> Result<Status> {
    let name = check_name(device_name)?;
    let pass = check_passphrase(passphrase)?;
    let path = match (create_in, open) {
        (Some(folder), None) => {
            let dir = check_path(folder)?;
            if !meta_timed(&dir)?.is_some_and(|m| m.is_dir()) {
                return Err(invalid("sync.err.folder"));
            }
            let p = dir.join(FILE_NAME);
            if meta_timed(&p)?.is_some() {
                return Err(invalid("sync.err.exists"));
            }
            // iCloud keeps the file online only, or a conflicted copy waits: the file exists
            let probe = p.clone();
            if timed(STAT_TIMEOUT, move || FsFile::new(probe).occupied()).ok_or_else(|| invalid("E_TIMEOUT"))? {
                return Err(invalid("sync.err.exists"));
            }
            p
        }
        (None, Some(file)) => {
            let p = check_path(file)?;
            if !p.extension().is_some_and(|x| x.eq_ignore_ascii_case("sscloud")) || !meta_timed(&p)?.is_some_and(|m| m.is_file()) {
                return Err(invalid("sync.err.notSscloud"));
            }
            p
        }
        _ => return Err(invalid("sync.err.path")),
    };
    let st = app.state::<SyncState>();
    let user = app.state::<UserStore>();
    let store = content_of(app);
    let content: Box<dyn Content + '_> = match &store {
        Some(s) => Box::new(StoreContent::new(s)),
        None => Box::new(NoContent),
    };
    let device_id = crate::sync::studio::random_uid()[..16].to_string();
    let creating = create_in.is_some();
    let salt = (creating && pass.is_some()).then(crate::sync::crypto::random_salt);
    let mut engine = st.new_engine(&device_id, &name, pass.clone(), salt);
    let file = TimedFile::new(&path);
    let at = now_ms();
    let encrypted;
    if creating {
        encrypted = pass.is_some();
        let sync_id = crate::sync::studio::random_uid();
        service::link_in(&*user, &mut engine, &*content, &file, &sync_id, None, at)?;
    } else {
        let bytes = file.read().ok().flatten().ok_or_else(|| invalid("E_MISSING"))?;
        let dec = engine.decode(&bytes).map_err(|e| invalid(e.code))?;
        encrypted = dec.header.enc.is_some();
        let _ = accept_other;
        let id = dec.header.sync_id.clone();
        service::link_in(&*user, &mut engine, &*content, &file, &id, Some(&dec), at)?;
    }
    st.save_passphrase(pass.as_deref());
    st.save_gen(&engine.instance, engine.gen_outside);
    let cfg = Config { path: path.to_string_lossy().into_owned(), encrypted, first_invalid_at: None, last_stat: stat_timed(&path), ..Default::default() };
    user.with(|c| Ok(db::set_meta(c, "config", &cfg.to_json())?))?;
    {
        let mut s = st.status.lock();
        *s = Status { linked: true, state: "synced".into(), file: Some(cfg.path.clone()), device_name: name, device_id, encrypted, last_sync_at: Some(at), ..Default::default() };
    }
    engine.quiet_changed.clear();
    *st.engine.lock() = Some((engine, cfg));
    log::info!(target: "sync", "linked ({}, encrypted {encrypted})", if creating { "created" } else { "joined" });
    let _ = app.emit(crate::commands::user::CHANGED_EVENT, json!({"area": "all"}));
    let _ = app.emit(SHARED_EVENT, json!({"prefs": true, "places": true, "linked": true}));
    emit_status(app, &st);
    Ok(st.status())
}

/// Stops syncing; the data stay (§9.5 unlink).
pub fn unlink(app: &AppHandle) -> Result<Status> {
    let st = app.state::<SyncState>();
    let user = app.state::<UserStore>();
    *st.engine.lock() = None;
    crate::sync::engine::forget_keys();
    user.with(|c| {
        db::set_enabled(c, false)?;
        c.execute("DELETE FROM sync_meta WHERE key = 'config'", [])?;
        c.execute("DELETE FROM sync_capture", [])?;
        // The app's reading plans are read-only copies that only sync keeps current (§7.10): they go,
        // their progress stays; a new link brings them back.
        let gone = c.execute("DELETE FROM app_plan", [])?;
        Ok(gone)
    })
    .map(|gone| {
        if gone > 0 {
            let _ = app.emit(crate::commands::user::CHANGED_EVENT, json!({"area": "plans"}));
        }
    })?;
    st.save_passphrase(None);
    *st.status.lock() = Status { state: "unlinked".into(), ..Default::default() };
    log::info!(target: "sync", "unlinked");
    emit_status(app, &st);
    Ok(st.status())
}

/// "Connect a phone": the join link of the linked file and its QR code (`sync::phone`).
pub fn phone_link(app: &AppHandle) -> Result<crate::sync::phone::PhoneLink> {
    let st = app.state::<SyncState>();
    // Only copy under the lock (a running cycle holds it during file access); build outside.
    let (sync_id, path) = {
        let g = st.engine.lock();
        let Some((e, cfg)) = g.as_ref() else { return Err(invalid("sync.err.notLinked")) };
        (e.sync_id.clone(), cfg.path.clone())
    };
    let sync_id = sync_id.ok_or_else(|| invalid("sync.err.notLinked"))?;
    let home = dirs::home_dir();
    crate::sync::phone::phone_link(&sync_id, Path::new(&path), home.as_deref()).ok_or_else(|| invalid("sync.err.phoneLink"))
}

/// One device of the registry (§13).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceView {
    pub id: String,
    pub name: String,
    pub platform: String,
    pub app: String,
    pub app_version: String,
    pub last_sync_at: i64,
    pub own: bool,
    pub clock_ahead: bool,
}

pub fn devices(app: &AppHandle) -> Vec<DeviceView> {
    let st = app.state::<SyncState>();
    // a cycle holding the engine (slow cloud file access): the list as last read
    let Some(g) = st.engine.try_lock_for(OFFER_WAIT) else { return st.devices_seen.lock().clone() };
    let list = g.as_ref().map(|(e, _)| device_views(e, now_ms())).unwrap_or_default();
    *st.devices_seen.lock() = list.clone();
    list
}

pub(super) fn device_views(e: &Engine, wall: i64) -> Vec<DeviceView> {
    let mut out: Vec<DeviceView> = e
        .mirror
        .get("device")
        .into_iter()
        .flat_map(|m| m.values())
        .filter(|r| !r.del.v)
        .map(|r| {
            let s = |k: &str| r.f.get(k).and_then(|f| f.v.as_str()).unwrap_or("").to_string();
            let id = r.id.trim_start_matches("device:").to_string();
            let newest_ms = crate::sync::hlc::parse(r.max_h()).map(|h| h.ms).unwrap_or(0);
            DeviceView {
                own: id == e.device_id,
                id,
                name: s("name"),
                platform: s("platform"),
                app: s("app"),
                app_version: s("appVersion"),
                last_sync_at: r.f.get("lastSyncAt").and_then(|f| f.v.as_i64()).unwrap_or(0),
                clock_ahead: newest_ms > wall + crate::sync::hlc::SKEW_LIMIT_MS,
            }
        })
        .collect();
    out.sort_by(|a, b| b.own.cmp(&a.own).then(b.last_sync_at.cmp(&a.last_sync_at)));
    out.truncate(50);
    out
}

/// Local edits of the own or another device's record (rename, forget).
pub(super) fn device_edit(app: &AppHandle, f: impl FnOnce(&mut Engine, &mut db::DbLocal<'_>) -> rusqlite::Result<()>) -> Result<()> {
    let st = app.state::<SyncState>();
    let user = app.state::<UserStore>();
    {
        let mut g = st.engine.lock();
        let (e, _) = g.as_mut().ok_or_else(|| invalid("sync.err.notLinked"))?;
        let before = e.mirror.clone();
        let cat = e.cat.clone();
        user.with(|c| {
            let tx = c.transaction()?;
            let mut local = db::DbLocal::new(&tx, &NoContent, &cat);
            let r = f(e, &mut local).and_then(|_| local.check()).and_then(|_| db::save_engine(&tx, e, &before)).and_then(|_| tx.commit());
            if let Err(err) = r {
                // memory follows the rolled back database
                e.mirror = before;
                let _ = db::load_engine(c, e);
                return Err(err.into());
            }
            Ok(())
        })?;
    }
    st.sync_now();
    Ok(())
}

pub fn rename_device(app: &AppHandle, name: &str) -> Result<()> {
    let name = check_name(name)?;
    device_edit(app, |e, l| {
        e.rename(l, &name, now_ms());
        Ok(())
    })?;
    app.state::<SyncState>().status.lock().device_name = name;
    Ok(())
}

pub fn forget_device(app: &AppHandle, device_id: &str) -> Result<()> {
    if !crate::sync::hlc::is_device_id(device_id) {
        return Err(invalid("sync.err.device"));
    }
    let st = app.state::<SyncState>();
    if st.status.lock().device_id == device_id {
        return Err(invalid("sync.err.ownDevice"));
    }
    device_edit(app, |e, l| {
        let id = format!("device:{device_id}");
        if get(&e.mirror, "device", &id).is_some_and(|r| !r.del.v) {
            let wall = now_ms();
            let k = crate::sync::engine::key("device", &id);
            let _ = e.capture(l, &k, &["$del".to_string()], wall);
        }
        Ok(())
    })
}

/// §5.8: the answer to the returning-device prompt.
pub fn resolve_held(app: &AppHandle, keep: bool) -> Result<()> {
    device_edit(app, |e, l| {
        e.resolve(l, if keep { "keep" } else { "remove" }, Some(now_ms()));
        Ok(())
    })
}

/// The answer to held mass deletes: apply them here too, or keep the entries (restored everywhere).
pub fn resolve_deletes(app: &AppHandle, apply: bool) -> Result<()> {
    device_edit(app, |e, l| db::resolve_deletes(e, l, apply, now_ms()))?;
    app.state::<SyncState>().status.lock().held_deletes = 0;
    let _ = app.emit(crate::commands::user::CHANGED_EVENT, json!({"area": "all"}));
    Ok(())
}

/// §9.6 Repair: keeps the bad file as `<stem>.damaged-<date>.sscloud` and writes the local state.
pub fn repair(app: &AppHandle) -> Result<Status> {
    let st = app.state::<SyncState>();
    let user = app.state::<UserStore>();
    {
        let mut g = st.engine.lock();
        let (e, cfg) = g.as_mut().ok_or_else(|| invalid("sync.err.notLinked"))?;
        let path = PathBuf::from(&cfg.path);
        if let (Some(dir), Some(stem)) = (path.parent(), path.file_stem()) {
            // the damaged file is kept under a name of its own (never one an earlier repair took);
            // a repair that cannot move it aside writes nothing over it
            let bad = TimedFile::new(&path).read().map_err(|e| invalid(io_status(&e)))?;
            if let Some(bad) = bad {
                let now = now_ms();
                let secs = now.rem_euclid(86_400_000) / 1000;
                let sha8 = crate::sync::canon::sha256hex(&bad)[..8].to_string();
                let name = format!("{}.damaged-{}-{:02}{:02}{:02}-{sha8}.sscloud", stem.to_string_lossy(), chrono_day(now), secs / 3600, secs % 3600 / 60, secs % 60);
                let (from, to) = (path.clone(), dir.join(name));
                // the same bytes kept aside already (a repair within the same second): the copy suffices
                match timed(WRITE_TIMEOUT, move || if to.exists() { std::fs::remove_file(from) } else { std::fs::rename(from, to) }) {
                    Some(Ok(())) => {}
                    Some(Err(e)) => {
                        log::warn!(target: "sync", "repair stopped: the damaged file could not be kept aside: {e}");
                        return Err(invalid("sync.err.repairRename"));
                    }
                    None => return Err(invalid("E_TIMEOUT")),
                }
            }
        }
        let store = content_of(app);
        let content: Box<dyn Content + '_> = match &store {
            Some(s) => Box::new(StoreContent::new(s)),
            None => Box::new(NoContent),
        };
        let opts = CycleOpts { create: true, accept_other: false, lists_siblings: false, ..Default::default() };
        let r = service::cycle_in(&*user, e, &*content, &TimedFile::new(&path), now_ms(), &opts)?;
        if r.confirmed {
            st.save_gen(&e.instance, e.gen_outside);
            cfg.first_invalid_at = None;
            cfg.last_stat = stat_timed(&path);
        }
    }
    st.sync_now();
    Ok(st.status())
}

/// The name of a start-over file beside `old`: `Socinus Sync <day>.sscloud`, then
/// `Socinus Sync <day>.<n>.sscloud`. A ` <n>`, ` (<n>)` or `-<x>` suffix is what providers give
/// their conflicted copies (§9.2): such a name would be merged as a sibling of another file.
pub(super) fn start_over_name(old: &str, day: &str, taken: impl Fn(&str) -> bool) -> Option<String> {
    use crate::sync::store::is_sibling_name;
    (1..100)
        .map(|n| if n == 1 { format!("Socinus Sync {day}.sscloud") } else { format!("Socinus Sync {day}.{n}.sscloud") })
        .find(|c| !taken(c) && !is_sibling_name(old, c) && !is_sibling_name(c, old))
}

/// Metadata of a path with a timeout (`Ok(None)`: it does not exist; `Err`: no answer).
pub(super) fn meta_timed(p: &Path) -> Result<Option<std::fs::Metadata>> {
    let p = p.to_path_buf();
    timed(STAT_TIMEOUT, move || std::fs::metadata(p).ok()).ok_or_else(|| invalid("E_TIMEOUT"))
}

/// The sync file with every access in [`timed_in`]: a folder that does not answer (network mount,
/// provider download) fails the access at the limit instead of blocking the caller, who may hold
/// the engine (re-join on the sync thread, repair, link, start over). The siblings' accesses use
/// a slot of their own; reading a sibling (which may download it) has its own limit.
pub(super) struct TimedFile<F> {
    pub(super) inner: std::sync::Arc<F>,
    pub(super) read: Duration,
    pub(super) write: Duration,
    pub(super) sibling_read: Duration,
}

impl TimedFile<FsFile> {
    pub(super) fn new(path: impl Into<PathBuf>) -> Self {
        TimedFile { inner: std::sync::Arc::new(FsFile::new(path)), read: READ_TIMEOUT, write: WRITE_TIMEOUT, sibling_read: READ_TIMEOUT }
    }
}

impl<F: SyncFile + Send + Sync + 'static> TimedFile<F> {
    fn run_in<T: Send + 'static>(&self, slot: &'static AtomicBool, limit: Duration, op: impl FnOnce(&F) -> std::io::Result<T> + Send + 'static) -> std::io::Result<T> {
        let f = self.inner.clone();
        timed_in(slot, limit, move || op(&f)).unwrap_or_else(|| Err(std::io::Error::new(std::io::ErrorKind::TimedOut, "the folder does not answer")))
    }
    fn run<T: Send + 'static>(&self, limit: Duration, op: impl FnOnce(&F) -> std::io::Result<T> + Send + 'static) -> std::io::Result<T> {
        self.run_in(&MAIN_SLOT, limit, op)
    }
    fn run_sibling<T: Send + 'static>(&self, limit: Duration, op: impl FnOnce(&F) -> std::io::Result<T> + Send + 'static) -> std::io::Result<T> {
        self.run_in(&SIBLING_SLOT, limit, op)
    }
}

impl<F: SyncFile + Send + Sync + 'static> SyncFile for TimedFile<F> {
    fn name(&self) -> String {
        self.inner.name()
    }
    fn stat(&self) -> std::io::Result<Option<crate::sync::store::FileStat>> {
        self.run(self.read, |f| f.stat())
    }
    fn read(&self) -> std::io::Result<Option<Vec<u8>>> {
        self.run(self.read, |f| f.read())
    }
    fn write(&self, bytes: &[u8]) -> std::io::Result<()> {
        let b = bytes.to_vec();
        self.run(self.write, move |f| f.write(&b))
    }
    fn siblings(&self) -> std::io::Result<Vec<String>> {
        self.run_sibling(self.read, |f| f.siblings())
    }
    fn read_sibling(&self, name: &str) -> std::io::Result<Vec<u8>> {
        let n = name.to_string();
        self.run_sibling(self.sibling_read, move |f| f.read_sibling(&n))
    }
    fn read_sibling_head(&self, name: &str, max: usize) -> std::io::Result<Vec<u8>> {
        let n = name.to_string();
        self.run_sibling(self.sibling_read, move |f| f.read_sibling_head(&n, max))
    }
    fn retire_sibling(&self, from: &str, to: &str) -> std::io::Result<()> {
        let (a, b) = (from.to_string(), to.to_string());
        self.run_sibling(self.write, move |f| f.retire_sibling(&a, &b))
    }
    fn retired(&self) -> std::io::Result<Vec<String>> {
        self.run_sibling(self.read, |f| f.retired())
    }
    fn remove_retired(&self, name: &str) -> std::io::Result<()> {
        let n = name.to_string();
        self.run_sibling(self.write, move |f| f.remove_retired(&n))
    }
    fn sibling_stat(&self, name: &str) -> std::io::Result<Option<crate::sync::store::FileStat>> {
        let n = name.to_string();
        self.run_sibling(STAT_TIMEOUT.min(self.read), move |f| f.sibling_stat(&n))
    }
    fn placeholders(&self) -> std::io::Result<Vec<String>> {
        self.run_sibling(STAT_TIMEOUT.min(self.read), |f| f.placeholders())
    }
    fn request_download(&self, name: &str) -> std::io::Result<()> {
        let n = name.to_string();
        self.run_sibling(STAT_TIMEOUT.min(self.read), move |f| f.request_download(&n))
    }
    fn list_siblings(&self) -> std::io::Result<Vec<Listed>> {
        self.run_sibling(self.read, |f| f.list_siblings())
    }
}

/// `YYYY-MM-DD` of a time in ms (UTC).
pub(super) fn chrono_day(ms: i64) -> String {
    let days = ms.div_euclid(86_400_000);
    // civil from days (Howard Hinnant)
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}")
}

/// The passphrase of a new file made by "Start over": the one given, else the set's own when the
/// set is encrypted. Without this, "Start over" (also from the warning about a replaced file)
/// would write every entry of an encrypted set into a plaintext file (§10.4); turning
/// encryption off takes an unlink and a new plaintext file, which the user chooses explicitly.
pub(super) fn start_over_passphrase(given: Option<String>, encrypted: bool, current: Option<&str>) -> Result<Option<String>> {
    match (given, encrypted) {
        (Some(p), _) => Ok(Some(p)),
        (None, false) => Ok(None),
        (None, true) => current.map(|p| Some(p.to_string())).ok_or_else(|| invalid("E_NEED_KEY")),
    }
}

/// §9.5 Start over: a new file under a new name beside the old one (new syncId, new salt,
/// `restartOf`); the other devices choose it again. An encrypted set stays encrypted.
pub fn start_over(app: &AppHandle, passphrase: Option<&str>) -> Result<Status> {
    crate::sync::engine::forget_keys();
    let st = app.state::<SyncState>();
    let (old_path, name, old_id, encrypted, current) = {
        let g = st.engine.lock();
        let (e, cfg) = g.as_ref().ok_or_else(|| invalid("sync.err.notLinked"))?;
        let encrypted = cfg.encrypted || matches!(e.enc_expected, Some(Some(_)));
        (PathBuf::from(&cfg.path), e.name.clone(), e.sync_id.clone(), encrypted, e.passphrase.clone())
    };
    let dir = old_path.parent().ok_or_else(|| invalid("sync.err.folder"))?.to_path_buf();
    let listed = dir.clone();
    let names: std::collections::HashSet<String> = timed(STAT_TIMEOUT, move || {
        std::fs::read_dir(listed).ok().map(|r| r.flatten().take(10_000).map(|e| e.file_name().to_string_lossy().into_owned()).collect())
    })
    .ok_or_else(|| invalid("E_TIMEOUT"))?
    .ok_or_else(|| invalid("sync.err.folder"))?;
    let old_name = old_path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let target = dir.join(start_over_name(&old_name, &chrono_day(now_ms()), |n| names.contains(n)).ok_or_else(|| invalid("sync.err.exists"))?);
    let pass = start_over_passphrase(check_passphrase(passphrase)?, encrypted, current.as_deref())?;
    let user = app.state::<UserStore>();
    let store = content_of(app);
    let content: Box<dyn Content + '_> = match &store {
        Some(s) => Box::new(StoreContent::new(s)),
        None => Box::new(NoContent),
    };
    let device_id = crate::sync::studio::random_uid()[..16].to_string();
    let mut engine = st.new_engine(&device_id, &name, pass.clone(), pass.as_ref().map(|_| crate::sync::crypto::random_salt()));
    engine.restart_of = old_id;
    let file = TimedFile::new(&target);
    let sync_id = crate::sync::studio::random_uid();
    let at = now_ms();
    *st.engine.lock() = None;
    if let Err(e) = service::link_in(&*user, &mut engine, &*content, &file, &sync_id, None, at) {
        // the old link is gone and the new one failed: nothing is linked any more
        *st.status.lock() = Status { state: "unlinked".into(), ..Default::default() };
        emit_status(app, &st);
        return Err(e);
    }
    st.save_passphrase(pass.as_deref());
    st.save_gen(&engine.instance, engine.gen_outside);
    let cfg = Config { path: target.to_string_lossy().into_owned(), encrypted: pass.is_some(), first_invalid_at: None, last_stat: stat_timed(&target), ..Default::default() };
    user.with(|c| Ok(db::set_meta(c, "config", &cfg.to_json())?))?;
    *st.status.lock() = Status { linked: true, state: "synced".into(), file: Some(cfg.path.clone()), device_name: name, device_id, encrypted: cfg.encrypted, last_sync_at: Some(at), ..Default::default() };
    *st.engine.lock() = Some((engine, cfg));
    emit_status(app, &st);
    Ok(st.status())
}

/// Enters the passphrase of a linked encrypted set (status `key`).
pub fn set_passphrase(app: &AppHandle, passphrase: &str) -> Result<()> {
    let p = check_passphrase(Some(passphrase))?.ok_or_else(|| invalid("sync.err.passphrase"))?;
    let st = app.state::<SyncState>();
    {
        let mut g = st.engine.lock();
        let (e, _) = g.as_mut().ok_or_else(|| invalid("sync.err.notLinked"))?;
        e.passphrase = Some(p.clone());
    }
    crate::sync::engine::forget_keys();
    st.save_passphrase(Some(&p));
    st.sync_now();
    Ok(())
}
