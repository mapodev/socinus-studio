//! Preferences (§7.4) and reading places (§7.6) shared through the sync file.

use super::*;

/// Preferences or reading places of other devices arrived (payload `{prefs, places, linked?}`).
/// Applying them refreshes no view, so they have their own event instead of `user-data-changed`.
pub const SHARED_EVENT: &str = "sync-shared-changed";

pub(super) fn emit_quiet(app: &AppHandle, engine: &mut Engine) {
    if engine.quiet_changed.is_empty() {
        return;
    }
    let q = std::mem::take(&mut engine.quiet_changed);
    let _ = app.emit(SHARED_EVENT, json!({"prefs": q.contains("pref"), "places": q.contains(place::ENTITY)}));
}

/// A local edit of `sync_local` rows (preferences, the own reading place) in one transaction, on
/// an engine the caller holds.
pub(super) fn quiet_edit_in<T>(user: &UserStore, e: &mut Engine, f: impl FnOnce(&mut Engine, &mut db::DbLocal<'_>) -> T) -> Result<T> {
    let cat = e.cat.clone();
    user.with(|c| {
        let tx = c.transaction()?;
        let mut local = db::DbLocal::new(&tx, &NoContent, &cat);
        let out = f(e, &mut local);
        // local edits change the clock and the dirty list, never the mirror (no copy of it)
        let r = local.check().and_then(|_| db::save_state(&tx, e)).and_then(|_| tx.commit());
        if let Err(err) = r {
            let _ = db::load_engine(c, e);
            return Err(err.into());
        }
        Ok(out)
    })
}

/// §7.6: the place this device reads now (link group A, a work opened at a section). Volatile: no
/// sync of its own, it rides with the next write (at the latest the periodic cycle).
///
/// Never waits for the engine: a cycle holds it during slow cloud file access (up to a minute),
/// and the reader sends a place on every passage change. The place is parked (the newest wins)
/// and recorded now if the engine is free, else by the worker once the cycle is done.
pub fn set_place(app: &AppHandle, anchor: &crate::user::Anchor) -> Result<()> {
    anchor.validate()?;
    let st = app.state::<SyncState>();
    // not linked (most installations): no content lookup; a held engine means a linked one
    if st.engine.try_lock().is_some_and(|g| g.is_none()) {
        return Ok(());
    }
    let store = content_of(app);
    let content: Box<dyn Content + '_> = match &store {
        Some(s) => Box::new(StoreContent::new(s)),
        None => Box::new(NoContent),
    };
    let Some(wire) = place::to_wire(anchor, &*content, global()) else { return Ok(()) };
    drop(content);
    *st.place.lock() = Some(wire);
    record_parked_place(app);
    Ok(())
}

/// Records the parked reading place ([`set_place`]) if the engine is free; otherwise it stays
/// parked for the worker's next tick. Dropped when this device is no longer linked.
pub(super) fn record_parked_place(app: &AppHandle) {
    let (Some(st), Some(user)) = (app.try_state::<SyncState>(), app.try_state::<UserStore>()) else { return };
    let Some(mut g) = st.engine.try_lock() else { return };
    let Some(wire) = st.place.lock().take() else { return };
    let Some((e, _)) = g.as_mut() else { return };
    if let Err(err) = quiet_edit_in(&user, e, |e, l| place::record(e, l, wire, now_ms())) {
        log::warn!(target: "sync", "reading place not recorded: {err}");
    }
}

/// A place another device offers to continue at (§7.6).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaceOffer {
    /// Record id and newest stamp: together they name this offer (a dismissal is kept per offer).
    pub id: String,
    pub stamp: String,
    pub device_name: String,
    pub platform: String,
    pub app: String,
    pub updated_at: i64,
    /// Verse place: canon id and the edition read there (`None`: unknown edition).
    pub canon_id: Option<i64>,
    pub edition: Option<String>,
    /// Work place, placed in this device's content.
    pub work_slug: Option<String>,
    pub lang: Option<String>,
    pub block_id: Option<i64>,
}

pub fn place_offer(app: &AppHandle) -> Option<PlaceOffer> {
    let st = app.state::<SyncState>();
    let (rec, dev) = {
        // a cycle holding the engine (slow cloud file access): nothing to offer now; the UI asks
        // again after the cycle (`SHARED_EVENT`, focus)
        let g = st.engine.try_lock_for(OFFER_WAIT)?;
        let (e, _) = g.as_ref()?;
        let r = place::offer(&e.mirror, &e.device_id, &e.cat)?.clone();
        let d = get(&e.mirror, "device", &format!("device:{}", r.id.trim_start_matches("lastRead:"))).cloned()?;
        (r, d)
    };
    let s = |r: &crate::sync::record::Record, k: &str| r.f.get(k).and_then(|f| f.v.as_str()).unwrap_or("").to_string();
    let a = &rec.f.get("anchor")?.v;
    let mut out = PlaceOffer {
        id: rec.id.clone(),
        stamp: rec.max_h().to_string(),
        device_name: s(&dev, "name"),
        platform: s(&dev, "platform"),
        app: s(&dev, "app"),
        updated_at: rec.f.get("updatedAt").and_then(|f| f.v.as_i64()).unwrap_or(0),
        canon_id: None,
        edition: None,
        work_slug: None,
        lang: None,
        block_id: None,
    };
    match a["k"].as_str() {
        Some("v") => {
            out.canon_id = a["from"].as_i64();
            out.edition = a["ed"].as_str().map(str::to_string);
        }
        Some("w") => {
            // a work this device cannot open is no offer (§7.6)
            let store = content_of(app)?;
            let b = StoreContent::new(&store).block_at(a["work"].as_str()?, a["lang"].as_str()?, a["sec"].as_str()?, a["ord"].as_i64()?)?;
            out.work_slug = Some(b.work);
            out.lang = Some(b.lang);
            out.block_id = Some(b.block_id);
        }
        _ => return None,
    }
    Some(out)
}

/// §7.4: the preferences of the sync set this device applies (`shared.*`, `studio.*`), valid by
/// their key's type; `None` when not linked, or when a cycle holds the engine (slow cloud file
/// access): the worker then asks the windows to pull again once it is free.
pub fn prefs(app: &AppHandle) -> Option<serde_json::Map<String, Value>> {
    app.state::<SyncState>().prefs_in(&app.state::<UserStore>())
}

/// Records local preference values (§7.4, [`prefs::record`]); returns the number of changed keys.
/// Never waits for a cycle: values that find the engine busy are parked and recorded by the
/// worker after it (0 is returned for them).
pub fn put_prefs(app: &AppHandle, values: &serde_json::Map<String, Value>, only_missing: bool) -> Result<usize> {
    let n = app.state::<SyncState>().put_prefs_in(&app.state::<UserStore>(), values, only_missing, now_ms())?;
    if n > 0 {
        changed(app);
    }
    Ok(n)
}

/// Records the parked preference pushes once the engine is free, and asks the windows to pull
/// again after a pull that gave up.
pub(super) fn record_parked_prefs(app: &AppHandle) {
    let (Some(st), Some(user)) = (app.try_state::<SyncState>(), app.try_state::<UserStore>()) else { return };
    let (n, pull) = st.record_parked_prefs(&user, now_ms());
    if n > 0 {
        changed(app);
    }
    if pull {
        let _ = app.emit(SHARED_EVENT, json!({"prefs": true, "fill": true}));
    }
}

impl SyncState {
    pub(super) fn prefs_in(&self, user: &UserStore) -> Option<serde_json::Map<String, Value>> {
        let Some(g) = self.engine.try_lock_for(OFFER_WAIT) else {
            self.prefs_parked.lock().pull_missed = true;
            return None;
        };
        let (e, _) = g.as_ref()?;
        user.with(|c| Ok(prefs::applicable(c, &e.mirror, &e.cat))).ok()
    }

    pub(super) fn put_prefs_in(&self, user: &UserStore, values: &serde_json::Map<String, Value>, only_missing: bool, at: i64) -> Result<usize> {
        let Some(mut g) = self.engine.try_lock_for(OFFER_WAIT) else {
            self.prefs_parked.lock().pushes.push((values.clone(), only_missing));
            return Ok(0);
        };
        let Some((e, _)) = g.as_mut() else { return Ok(0) };
        // earlier pushes that waited go first: a newer value is never overwritten by an older one;
        // if they cannot be written now, this one waits behind them
        let mut n = match self.record_pushes(user, e, at) {
            Ok(n) => n,
            Err(err) => {
                self.prefs_parked.lock().pushes.push((values.clone(), only_missing));
                return Err(err);
            }
        };
        n += quiet_edit_in(user, e, |e, l| prefs::record(e, l, values, only_missing, at))?;
        Ok(n)
    }

    /// Records the parked pushes (dropped when this device is no longer linked); returns the
    /// changed keys and whether a pull is to be repeated.
    pub(super) fn record_parked_prefs(&self, user: &UserStore, at: i64) -> (usize, bool) {
        let Some(mut g) = self.engine.try_lock() else { return (0, false) };
        let pull = std::mem::take(&mut self.prefs_parked.lock().pull_missed);
        let Some((e, _)) = g.as_mut() else {
            self.prefs_parked.lock().pushes.clear();
            return (0, false);
        };
        let n = self.record_pushes(user, e, at).unwrap_or_else(|err| {
            log::warn!(target: "sync", "parked preferences not recorded: {err}");
            0
        });
        (n, pull)
    }

    /// Records the parked pushes in order. On an error the failed push and the ones after it are
    /// parked again, ahead of any parked meanwhile, for the next try (none is dropped).
    pub(super) fn record_pushes(&self, user: &UserStore, e: &mut Engine, at: i64) -> Result<usize> {
        let mut pushes = std::mem::take(&mut self.prefs_parked.lock().pushes).into_iter();
        let mut n = 0;
        while let Some((values, only_missing)) = pushes.next() {
            match quiet_edit_in(user, e, |e, l| prefs::record(e, l, &values, only_missing, at)) {
                Ok(k) => n += k,
                Err(err) => {
                    let mut parked = self.prefs_parked.lock();
                    let newer = std::mem::take(&mut parked.pushes);
                    parked.pushes = std::iter::once((values, only_missing)).chain(pushes).chain(newer).collect();
                    return Err(err);
                }
            }
        }
        Ok(n)
    }
}

/// Local changes were made (commands may call this to shorten the wait; the worker also polls).
pub fn changed(app: &AppHandle) {
    if let Some(st) = app.try_state::<SyncState>() {
        st.poke(Msg::Changed);
    }
}
