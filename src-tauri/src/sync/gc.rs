//! Deterministic state upkeep of the sync cycle: the history window (§5.9), acknowledgements and
//! the tombstone hard cap (§5.7). Pure functions over a state; the cycle decides when to run them.

use std::collections::BTreeSet;

use super::file::encode_chunk_raw;
use super::hlc;
use super::merge::{get, State};

/// The limits of §5.7 and §5.9 (scenario vectors lower some of them).
#[derive(Debug, Clone)]
pub struct GcParams {
    pub history_window: usize,
    pub tombstone_cap: usize,
    pub tombstone_cap_bytes: usize,
    pub tombstone_min_age_ms: i64,
    pub active_ms: i64,
}

impl Default for GcParams {
    fn default() -> Self {
        Self {
            history_window: 500,
            tombstone_cap: 50_000,
            tombstone_cap_bytes: 8 * 1024 * 1024,
            tombstone_min_age_ms: 365 * 86_400_000,
            active_ms: 180 * 86_400_000,
        }
    }
}

/// §5.9: keeps the `window` live `history` records with the newest `visitedAt` stamp (ties: smaller
/// id first) and removes the others without tombstones. Returns the removed ids.
pub fn history_window(s: &mut State, window: usize) -> Vec<String> {
    let Some(m) = s.get_mut("history") else { return Vec::new() };
    let mut live: Vec<(&str, &str)> =
        m.values().filter(|r| !r.del.v).filter_map(|r| r.f.get("visitedAt").map(|f| (f.h.as_str(), r.id.as_str()))).collect();
    live.sort_by(|a, b| b.0.cmp(a.0).then(a.1.cmp(b.1)));
    let evicted: Vec<String> = live.iter().skip(window).map(|(_, id)| id.to_string()).collect();
    for id in &evicted {
        m.remove(id);
    }
    evicted
}

/// The deviceIds whose `device` record is a tombstone (removed devices, §13).
fn removed_devices(s: &State) -> BTreeSet<String> {
    s.get("device")
        .map(|m| m.values().filter(|r| r.del.v).filter_map(|r| r.id.strip_prefix("device:").map(str::to_string)).collect())
        .unwrap_or_default()
}

/// §5.7: adds `device_id` to `ak` of every tombstone and drops removed devices from it. Tombstones
/// in `held` (mass deletes the user has not answered; the rows are still here) are not
/// acknowledged, so no device drops them while this one still shows the rows.
pub fn ack_tombstones(s: &mut State, device_id: &str, held: &BTreeSet<(String, String)>) {
    let gone = removed_devices(s);
    for (e, m) in s.iter_mut() {
        for r in m.values_mut().filter(|r| r.del.v) {
            if held.contains(&(e.clone(), r.id.clone())) {
                continue;
            }
            let mut ak: BTreeSet<String> = r.ak.iter().flatten().filter(|d| !gone.contains(*d)).cloned().collect();
            ak.insert(device_id.to_string());
            r.ak = Some(ak.into_iter().collect());
        }
    }
}

/// §5.7: acknowledgements count for the write decision while an entity holds more than half of
/// the hard cap (count or wire bytes).
pub fn acks_due(s: &State, p: &GcParams) -> bool {
    s.values().any(|m| {
        let tombs: Vec<_> = m.values().filter(|r| r.del.v).collect();
        tombs.len() > p.tombstone_cap / 2 || encode_chunk_raw(tombs).map_or(0, |b| b.len()) > p.tombstone_cap_bytes / 2
    })
}

/// §5.7 "following a drop": removes tombstones the file lacks that carry every `drop_acks` id and
/// are older than the age limit relative to the file's `writtenAt`.
pub fn adopt_drops(s: &mut State, file: &State, drop_acks: &[String], written_at: i64, p: &GcParams) {
    let limit = written_at - p.tombstone_min_age_ms;
    for (e, m) in s.iter_mut() {
        m.retain(|id, r| {
            let drop = r.del.v
                && get(file, e, id).is_none()
                && drop_acks.iter().all(|d| r.ak.as_ref().is_some_and(|a| a.contains(d)))
                && hlc::parse(&r.del.h).is_ok_and(|h| h.ms < limit);
            !drop
        });
    }
}

/// §5.7 hard cap at write time: per entity over the cap, drops old tombstones that every active
/// device acknowledged in the mirror and in the file just read. Returns the number dropped and the
/// sorted active devices (the next `dropAcks`).
pub fn hard_cap(s: &mut State, file: Option<&State>, device_id: &str, wall: i64, p: &GcParams) -> (usize, Vec<String>) {
    let mut active: BTreeSet<String> = BTreeSet::from([device_id.to_string()]);
    for d in s.get("device").into_iter().flat_map(|m| m.values()) {
        let last = d.f.get("lastSyncAt").and_then(|f| f.v.as_i64()).unwrap_or(0);
        if !d.del.v && last >= wall - p.active_ms {
            if let Some(id) = d.id.strip_prefix("device:") {
                active.insert(id.to_string());
            }
        }
    }
    let acked = |r: Option<&super::record::Record>| {
        r.is_some_and(|r| r.del.v && active.iter().all(|d| r.ak.as_ref().is_some_and(|a| a.contains(d))))
    };
    let empty = State::new();
    let file = file.unwrap_or(&empty);
    let mut dropped = 0;
    for (e, m) in s.iter_mut() {
        if e == "device" {
            continue; // device tombstones retire ids from acknowledgements (§13)
        }
        let tombs: Vec<_> = m.values().filter(|r| r.del.v).collect();
        if tombs.len() <= p.tombstone_cap && encode_chunk_raw(tombs).map_or(0, |b| b.len()) <= p.tombstone_cap_bytes {
            continue;
        }
        let drop: Vec<String> = m
            .values()
            .filter(|r| {
                acked(Some(r)) && acked(get(file, e, &r.id)) && hlc::parse(&r.del.h).is_ok_and(|h| h.ms < wall - p.tombstone_min_age_ms)
            })
            .map(|r| r.id.clone())
            .collect();
        for id in drop {
            m.remove(&id);
            dropped += 1;
        }
    }
    (dropped, active.into_iter().collect())
}
