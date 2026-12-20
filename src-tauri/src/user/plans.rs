//! Reading plan progress (FEATURES B18): which plans are started, from which calendar day, paused or
//! not, and which plan days are done. The plan definitions themselves are bundled app data
//! (`src/panels/plans/plans.json`, imported from Socinus Bible); only progress lives here, so an
//! unknown plan id (from a newer app or a mobile backup) is kept as it is.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::{now_ms, Result, UserError};

/// Longest plan day accepted (the longest bundled plan has 365 days; custom plans of Studio run
/// up to ten years, `custom_plans::MAX_DAYS`; plans of Socinus Bible up to 3660 days, the sync
/// format's limit).
pub const MAX_DAY: i64 = 3660;
/// Most plans kept (mobile: 7 built-in + 50 custom).
pub const MAX_PLANS: usize = 100;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DayDone {
    pub day: i64,
    /// Unix milliseconds.
    pub completed_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanProgress {
    pub plan_id: String,
    /// Calendar day of plan day 1, days since 1970-01-01.
    pub start_day: i64,
    pub active: bool,
    pub completed: Vec<DayDone>,
}

/// Bundled (`nt-90`), Studio's own (`u-…`) and Socinus Bible's plan ids (`custom:…`, `import:…`).
fn check_id(plan_id: &str) -> Result<()> {
    let ok = !plan_id.is_empty() && plan_id.len() <= 64 && plan_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == ':');
    if ok {
        Ok(())
    } else {
        Err(UserError::Invalid("invalid plan id".into()))
    }
}

fn check_day(day: i64) -> Result<()> {
    if (1..=MAX_DAY).contains(&day) {
        Ok(())
    } else {
        Err(UserError::Invalid("invalid plan day".into()))
    }
}

/// All plans with progress, most recently changed first.
pub fn list(c: &Connection) -> Result<Vec<PlanProgress>> {
    let mut stmt = c.prepare("SELECT plan_id, start_day, active FROM plan_state ORDER BY updated_at DESC, plan_id")?;
    let states = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)? != 0)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut days = c.prepare("SELECT day, completed_at FROM plan_day WHERE plan_id = ?1 ORDER BY day")?;
    states
        .into_iter()
        .map(|(plan_id, start_day, active)| {
            let completed = days
                .query_map([&plan_id], |r| Ok(DayDone { day: r.get(0)?, completed_at: r.get(1)? }))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(PlanProgress { plan_id, start_day, active, completed })
        })
        .collect()
}

pub fn get(c: &Connection, plan_id: &str) -> Result<PlanProgress> {
    list(c)?.into_iter().find(|p| p.plan_id == plan_id).ok_or(UserError::NotFound)
}

/// Starts a plan on `start_day` (or restarts it: earlier progress is cleared).
pub fn start(c: &Connection, plan_id: &str, start_day: i64) -> Result<PlanProgress> {
    check_id(plan_id)?;
    let exists: bool = c.query_row("SELECT EXISTS (SELECT 1 FROM plan_state WHERE plan_id = ?1)", [plan_id], |r| r.get(0))?;
    if !exists && c.query_row("SELECT count(*) FROM plan_state", [], |r| r.get::<_, i64>(0))? as usize >= MAX_PLANS {
        return Err(UserError::Invalid("too many plans".into()));
    }
    c.execute("DELETE FROM plan_day WHERE plan_id = ?1", [plan_id])?;
    c.execute(
        "INSERT INTO plan_state (plan_id, start_day, active, updated_at) VALUES (?1, ?2, 1, ?3)
         ON CONFLICT (plan_id) DO UPDATE SET start_day = excluded.start_day, active = 1, updated_at = excluded.updated_at",
        params![plan_id, start_day, now_ms()],
    )?;
    get(c, plan_id)
}

/// Pauses or resumes a plan.
pub fn set_active(c: &Connection, plan_id: &str, active: bool) -> Result<PlanProgress> {
    let n = c.execute("UPDATE plan_state SET active = ?2, updated_at = ?3 WHERE plan_id = ?1", params![plan_id, active as i64, now_ms()])?;
    if n == 0 {
        return Err(UserError::NotFound);
    }
    get(c, plan_id)
}

/// Marks a plan day as done or not done.
pub fn set_day(c: &Connection, plan_id: &str, day: i64, done: bool) -> Result<PlanProgress> {
    check_day(day)?;
    let exists: bool = c.query_row("SELECT EXISTS (SELECT 1 FROM plan_state WHERE plan_id = ?1)", [plan_id], |r| r.get(0))?;
    if !exists {
        return Err(UserError::NotFound);
    }
    let now = now_ms();
    if done {
        c.execute("INSERT OR IGNORE INTO plan_day (plan_id, day, completed_at) VALUES (?1, ?2, ?3)", params![plan_id, day, now])?;
    } else {
        c.execute("DELETE FROM plan_day WHERE plan_id = ?1 AND day = ?2", params![plan_id, day])?;
    }
    c.execute("UPDATE plan_state SET updated_at = ?2 WHERE plan_id = ?1", params![plan_id, now])?;
    get(c, plan_id)
}

/// Removes a plan and its progress.
pub fn remove(c: &Connection, plan_id: &str) -> Result<()> {
    if c.execute("DELETE FROM plan_state WHERE plan_id = ?1", [plan_id])? == 0 {
        return Err(UserError::NotFound);
    }
    Ok(())
}

/// Import (backup restore): a plan that exists keeps its start day and state and gains the missing
/// completed days; a new plan is added. Returns whether anything changed.
pub fn merge(c: &Connection, p: &PlanProgress) -> Result<bool> {
    check_id(&p.plan_id)?;
    let existing: Option<i64> = c.query_row("SELECT start_day FROM plan_state WHERE plan_id = ?1", [&p.plan_id], |r| r.get(0)).optional()?;
    let mut changed = false;
    if existing.is_none() {
        c.execute(
            "INSERT INTO plan_state (plan_id, start_day, active, updated_at) VALUES (?1, ?2, ?3, ?4)",
            params![p.plan_id, p.start_day, p.active as i64, now_ms()],
        )?;
        changed = true;
    }
    for d in &p.completed {
        check_day(d.day)?;
        changed |= c.execute(
            "INSERT OR IGNORE INTO plan_day (plan_id, day, completed_at) VALUES (?1, ?2, ?3)",
            params![p.plan_id, d.day, d.completed_at],
        )? > 0;
    }
    Ok(changed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::user::{open_db, open_memory};

    #[test]
    fn start_mark_pause_and_restart() {
        let c = open_memory().unwrap();
        let p = start(&c, "nt-90", 20_000).unwrap();
        assert!(p.active && p.completed.is_empty());
        set_day(&c, "nt-90", 1, true).unwrap();
        set_day(&c, "nt-90", 2, true).unwrap();
        set_day(&c, "nt-90", 2, true).unwrap();
        let p = set_day(&c, "nt-90", 1, false).unwrap();
        assert_eq!(p.completed.iter().map(|d| d.day).collect::<Vec<_>>(), vec![2]);
        assert!(!set_active(&c, "nt-90", false).unwrap().active);
        let p = start(&c, "nt-90", 20_010).unwrap();
        assert_eq!((p.start_day, p.active, p.completed.len()), (20_010, true, 0));
        assert!(set_day(&c, "unknown", 1, true).is_err());
        assert!(set_day(&c, "nt-90", 0, true).is_err());
        assert!(start(&c, "bad id;", 1).is_err());
        // a plan of Socinus Bible (synced, §7.10) runs up to the format's 3660 days
        start(&c, "custom:0123456789abcdef", 20_000).unwrap();
        assert_eq!(set_day(&c, "custom:0123456789abcdef", 3660, true).unwrap().completed.len(), 1);
        assert!(set_day(&c, "custom:0123456789abcdef", 3661, true).is_err());
        assert!(start(&c, "custom:a.b", 1).is_err(), "a plan day's reading reference cannot hold a dot");
        remove(&c, "custom:0123456789abcdef").unwrap();
        remove(&c, "nt-90").unwrap();
        assert!(list(&c).unwrap().is_empty());
        let days: i64 = c.query_row("SELECT count(*) FROM plan_day", [], |r| r.get(0)).unwrap();
        assert_eq!(days, 0, "trigger removes the days");
    }

    #[test]
    fn progress_survives_a_restart() {
        let dir = std::env::temp_dir().join(format!("sozzini-plans-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let path = dir.join("user.db");
        {
            let c = open_db(&path).unwrap();
            start(&c, "socinian-core-30", 20_400).unwrap();
            for day in 1..=3 {
                set_day(&c, "socinian-core-30", day, true).unwrap();
            }
        }
        let c = open_db(&path).unwrap();
        let p = get(&c, "socinian-core-30").unwrap();
        assert_eq!(p.start_day, 20_400);
        assert_eq!(p.completed.iter().map(|d| d.day).collect::<Vec<_>>(), vec![1, 2, 3]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn merge_keeps_state_and_adds_days() {
        let c = open_memory().unwrap();
        start(&c, "psalms-30", 100).unwrap();
        set_day(&c, "psalms-30", 1, true).unwrap();
        let incoming = PlanProgress {
            plan_id: "psalms-30".into(),
            start_day: 50,
            active: false,
            completed: vec![DayDone { day: 1, completed_at: 1 }, DayDone { day: 2, completed_at: 2 }],
        };
        assert!(merge(&c, &incoming).unwrap());
        assert!(!merge(&c, &incoming).unwrap(), "second import changes nothing");
        let p = get(&c, "psalms-30").unwrap();
        assert_eq!((p.start_day, p.active), (100, true));
        assert_eq!(p.completed.len(), 2);
    }
}
