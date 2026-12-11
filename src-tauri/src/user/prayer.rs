//! Prayer list (V030-PLAN F6, Logos "Prayer Lists"): named lists of prayer requests with linked
//! Bible verses, a schedule, a status (open / answered / archived) and a per-day log of "prayed".
//!
//! Private by design: never exposed through MCP (`mcp/` does not read these tables); included in
//! `.szbackup` (`backup.rs`, field `prayer`). Verses are stored as Bible anchors, never as text.
//!
//! Days are calendar days since 1970-01-01 (like reading plans), computed by the UI from the local
//! date. Schedules (`prayer_item.schedule`):
//! - `none` – not in "Pray today";
//! - `daily`;
//! - `weekdays:<mask>` – bit 0 = Monday … bit 6 = Sunday (1–127);
//! - `monthly:<day>` – day of month 1–31; a day past the month's end falls on its last day
//!   (31 → 28/29 February).

use std::collections::{HashMap, HashSet};

use rusqlite::{params, params_from_iter, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

use super::{now_ms, Anchor, Result, UserError, ANCHOR_COLUMNS};

/// Schema step V8 (follows V6 undo journal and V7 custom plans; `schema::MIGRATIONS` lists it,
/// numbering is by position). Idempotent, so a later renumbering by the lead stays safe. Tests find it by content.
pub const MIGRATION: &[&str] = &[
    "CREATE TABLE IF NOT EXISTS prayer_list (
       id         INTEGER PRIMARY KEY,
       name       TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
       position   INTEGER NOT NULL,
       created_at INTEGER NOT NULL,
       updated_at INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS prayer_item (
       id          INTEGER PRIMARY KEY,
       list_id     INTEGER NOT NULL,
       title       TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
       body        TEXT NOT NULL DEFAULT '' CHECK (length(body) <= 20000),
       status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'answered', 'archived')),
       schedule    TEXT NOT NULL DEFAULT 'none' CHECK (length(schedule) <= 16),
       answered_at INTEGER,
       answer_note TEXT CHECK (answer_note IS NULL OR length(answer_note) <= 4000),
       position    INTEGER NOT NULL,
       created_at  INTEGER NOT NULL,
       updated_at  INTEGER NOT NULL)",
    "CREATE INDEX IF NOT EXISTS prayer_item_list_idx ON prayer_item (list_id, position)",
    // The anchor columns of `schema.rs` (all of them, so `Anchor::from_row` reads them), Bible only.
    "CREATE TABLE IF NOT EXISTS prayer_ref (
       id          INTEGER PRIMARY KEY,
       item_id     INTEGER NOT NULL,
       anchor_type TEXT NOT NULL CHECK (anchor_type = 'bible'),
       version     TEXT,
       canon_from  INTEGER NOT NULL,
       canon_to    INTEGER NOT NULL,
       word_from   INTEGER,
       word_to     INTEGER,
       work_slug   TEXT,
       lang        TEXT,
       block_id    INTEGER,
       char_start  INTEGER,
       char_end    INTEGER,
       CHECK (canon_to >= canon_from))",
    "CREATE INDEX IF NOT EXISTS prayer_ref_item_idx ON prayer_ref (item_id)",
    "CREATE TABLE IF NOT EXISTS prayer_log (
       item_id INTEGER NOT NULL,
       day     INTEGER NOT NULL CHECK (day BETWEEN 0 AND 200000),
       PRIMARY KEY (item_id, day))",
    "CREATE TRIGGER IF NOT EXISTS prayer_list_delete_items AFTER DELETE ON prayer_list
     BEGIN DELETE FROM prayer_item WHERE list_id = OLD.id; END",
    "CREATE TRIGGER IF NOT EXISTS prayer_item_delete_children AFTER DELETE ON prayer_item
     BEGIN DELETE FROM prayer_ref WHERE item_id = OLD.id; DELETE FROM prayer_log WHERE item_id = OLD.id; END",
];

/// Most lists kept.
pub const MAX_LISTS: i64 = 100;
/// Most items over all lists.
pub const MAX_ITEMS: i64 = 5_000;
/// Most verses linked to one item.
pub const MAX_REFS: usize = 30;
const MAX_NAME: usize = 80;
const MAX_TITLE: usize = 200;
const MAX_BODY: usize = 20_000;
const MAX_NOTE: usize = 4_000;
const MAX_DAY: i64 = 200_000;

// ---- schedule ---------------------------------------------------------------------------------

/// When an item appears in "Pray today".
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Schedule {
    None,
    Daily,
    /// Bit 0 = Monday … bit 6 = Sunday.
    Weekdays(u8),
    /// Day of month 1–31 (clamped to the month's last day).
    Monthly(u8),
}

impl Schedule {
    pub fn parse(s: &str) -> Result<Schedule> {
        let bad = || UserError::Invalid("invalid prayer schedule".into());
        match s {
            "none" => Ok(Schedule::None),
            "daily" => Ok(Schedule::Daily),
            _ => {
                let (kind, n) = s.split_once(':').ok_or_else(bad)?;
                let n: u8 = n.parse().map_err(|_| bad())?;
                match kind {
                    "weekdays" if (1..=127).contains(&n) => Ok(Schedule::Weekdays(n)),
                    "monthly" if (1..=31).contains(&n) => Ok(Schedule::Monthly(n)),
                    _ => Err(bad()),
                }
            }
        }
    }

    pub fn as_string(&self) -> String {
        match self {
            Schedule::None => "none".into(),
            Schedule::Daily => "daily".into(),
            Schedule::Weekdays(m) => format!("weekdays:{m}"),
            Schedule::Monthly(d) => format!("monthly:{d}"),
        }
    }

    /// Whether the item is due on calendar day `day` (days since 1970-01-01).
    pub fn due(&self, day: i64) -> bool {
        match *self {
            Schedule::None => false,
            Schedule::Daily => true,
            Schedule::Weekdays(mask) => mask & (1 << weekday(day)) != 0,
            Schedule::Monthly(d) => {
                let (y, m, dom) = civil(day);
                dom == i64::from(d).min(days_in_month(y, m))
            }
        }
    }
}

/// Weekday of a day number, 0 = Monday (1970-01-01 was a Thursday).
pub fn weekday(day: i64) -> u32 {
    (day + 3).rem_euclid(7) as u32
}

/// Civil date (year, month 1–12, day 1–31) of a day number (Howard Hinnant's algorithm).
pub fn civil(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

fn days_in_month(y: i64, m: i64) -> i64 {
    match m {
        2 if (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

// ---- types ------------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrayerList {
    pub id: i64,
    pub name: String,
    pub position: i64,
    /// Items with status `open`.
    pub open_count: i64,
    pub item_count: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrayerItem {
    pub id: i64,
    pub list_id: i64,
    pub title: String,
    pub body: String,
    /// `open` | `answered` | `archived`.
    pub status: String,
    pub schedule: String,
    pub answered_at: Option<i64>,
    pub answer_note: Option<String>,
    pub position: i64,
    /// Linked verses (Bible anchors), in the order they were added.
    pub refs: Vec<Anchor>,
    /// Days on which the item was prayed.
    pub prayed_days: i64,
    /// Most recent such day.
    pub last_prayed: Option<i64>,
    pub created_at: i64,
    pub updated_at: i64,
}

/// What the UI sends when creating or editing an item.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemInput {
    pub title: String,
    #[serde(default)]
    pub body: String,
    #[serde(default = "none_schedule")]
    pub schedule: String,
    #[serde(default)]
    pub refs: Vec<Anchor>,
}

fn none_schedule() -> String {
    "none".into()
}

/// One entry of "Pray today".
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TodayItem {
    pub item: PrayerItem,
    pub list_name: String,
    /// Already logged as prayed on that day.
    pub prayed: bool,
}

// ---- checks -----------------------------------------------------------------------------------

fn check_len(s: &str, min: usize, max: usize, what: &str) -> Result<()> {
    let n = s.chars().count();
    if n < min || n > max {
        return Err(UserError::Invalid(format!("invalid prayer {what}")));
    }
    Ok(())
}

fn check_day(day: i64) -> Result<()> {
    if (0..=MAX_DAY).contains(&day) {
        Ok(())
    } else {
        Err(UserError::Invalid("invalid day".into()))
    }
}

fn check_refs(refs: &[Anchor]) -> Result<()> {
    if refs.len() > MAX_REFS {
        return Err(UserError::Invalid("too many verses".into()));
    }
    for a in refs {
        a.validate()?;
        if !matches!(a, Anchor::Bible { .. }) {
            return Err(UserError::Invalid("prayer items link Bible verses only".into()));
        }
    }
    Ok(())
}

fn check_input(input: &ItemInput) -> Result<String> {
    check_len(input.title.trim(), 1, MAX_TITLE, "title")?;
    check_len(&input.body, 0, MAX_BODY, "text")?;
    check_refs(&input.refs)?;
    Ok(Schedule::parse(&input.schedule)?.as_string())
}

fn ensure_changed(n: usize) -> Result<()> {
    if n == 0 {
        Err(UserError::NotFound)
    } else {
        Ok(())
    }
}

fn check_permutation(ids: &[i64], present: &[i64]) -> Result<()> {
    let wanted: HashSet<i64> = present.iter().copied().collect();
    let mut seen = HashSet::new();
    if ids.len() != present.len() || !ids.iter().all(|i| wanted.contains(i) && seen.insert(*i)) {
        return Err(UserError::Invalid("incomplete order".into()));
    }
    Ok(())
}

// ---- lists ------------------------------------------------------------------------------------

const LIST_SELECT: &str = "SELECT l.id, l.name, l.position,
       (SELECT count(*) FROM prayer_item i WHERE i.list_id = l.id AND i.status = 'open'),
       (SELECT count(*) FROM prayer_item i WHERE i.list_id = l.id),
       l.created_at, l.updated_at
     FROM prayer_list l";

fn list_row(r: &Row<'_>) -> rusqlite::Result<PrayerList> {
    Ok(PrayerList {
        id: r.get(0)?,
        name: r.get(1)?,
        position: r.get(2)?,
        open_count: r.get(3)?,
        item_count: r.get(4)?,
        created_at: r.get(5)?,
        updated_at: r.get(6)?,
    })
}

pub fn lists(c: &Connection) -> Result<Vec<PrayerList>> {
    let mut stmt = c.prepare(&format!("{LIST_SELECT} ORDER BY l.position, l.id"))?;
    let rows = stmt.query_map([], list_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub fn get_list(c: &Connection, id: i64) -> Result<PrayerList> {
    c.query_row(&format!("{LIST_SELECT} WHERE l.id = ?1"), [id], list_row).optional()?.ok_or(UserError::NotFound)
}

pub fn create_list(c: &Connection, name: &str) -> Result<PrayerList> {
    check_len(name.trim(), 1, MAX_NAME, "list name")?;
    if c.query_row("SELECT count(*) FROM prayer_list", [], |r| r.get::<_, i64>(0))? >= MAX_LISTS {
        return Err(UserError::Invalid("too many prayer lists".into()));
    }
    let now = now_ms();
    c.execute(
        "INSERT INTO prayer_list (name, position, created_at, updated_at)
         VALUES (?1, (SELECT coalesce(max(position), -1) + 1 FROM prayer_list), ?2, ?2)",
        params![name.trim(), now],
    )?;
    get_list(c, c.last_insert_rowid())
}

pub fn rename_list(c: &Connection, id: i64, name: &str) -> Result<PrayerList> {
    check_len(name.trim(), 1, MAX_NAME, "list name")?;
    ensure_changed(c.execute("UPDATE prayer_list SET name = ?2, updated_at = ?3 WHERE id = ?1", params![id, name.trim(), now_ms()])?)?;
    get_list(c, id)
}

/// Deletes a list with its items, their verses and logs (triggers).
pub fn delete_list(c: &Connection, id: i64) -> Result<()> {
    ensure_changed(c.execute("DELETE FROM prayer_list WHERE id = ?1", [id])?)
}

pub fn reorder_lists(c: &Connection, ids: &[i64]) -> Result<()> {
    let present: Vec<i64> = c.prepare("SELECT id FROM prayer_list")?.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    check_permutation(ids, &present)?;
    for (pos, id) in ids.iter().enumerate() {
        c.execute("UPDATE prayer_list SET position = ?2 WHERE id = ?1 AND position <> ?2", params![id, pos as i64])?;
    }
    Ok(())
}

// ---- items ------------------------------------------------------------------------------------

const ITEM_SELECT: &str = "SELECT i.id, i.list_id, i.title, i.body, i.status, i.schedule, i.answered_at, i.answer_note, i.position,
       (SELECT count(*) FROM prayer_log g WHERE g.item_id = i.id),
       (SELECT max(day) FROM prayer_log g WHERE g.item_id = i.id),
       i.created_at, i.updated_at
     FROM prayer_item i";

fn item_row(r: &Row<'_>) -> rusqlite::Result<PrayerItem> {
    Ok(PrayerItem {
        id: r.get(0)?,
        list_id: r.get(1)?,
        title: r.get(2)?,
        body: r.get(3)?,
        status: r.get(4)?,
        schedule: r.get(5)?,
        answered_at: r.get(6)?,
        answer_note: r.get(7)?,
        position: r.get(8)?,
        refs: Vec::new(),
        prayed_days: r.get(9)?,
        last_prayed: r.get(10)?,
        created_at: r.get(11)?,
        updated_at: r.get(12)?,
    })
}

fn refs_of(c: &Connection, item_id: i64) -> Result<Vec<(i64, Anchor)>> {
    let mut stmt = c.prepare_cached(&format!("SELECT id, {ANCHOR_COLUMNS} FROM prayer_ref WHERE item_id = ?1 ORDER BY id"))?;
    let rows = stmt.query_map([item_id], |r| Ok((r.get(0)?, Anchor::from_row(r, 1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn with_refs(c: &Connection, mut items: Vec<PrayerItem>) -> Result<Vec<PrayerItem>> {
    for item in &mut items {
        item.refs = refs_of(c, item.id)?.into_iter().map(|(_, a)| a).collect();
    }
    Ok(items)
}

/// Items of a list in their order.
pub fn items(c: &Connection, list_id: i64) -> Result<Vec<PrayerItem>> {
    let mut stmt = c.prepare(&format!("{ITEM_SELECT} WHERE i.list_id = ?1 ORDER BY i.position, i.id"))?;
    let rows = stmt.query_map([list_id], item_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    with_refs(c, rows)
}

pub fn get_item(c: &Connection, id: i64) -> Result<PrayerItem> {
    let item = c.query_row(&format!("{ITEM_SELECT} WHERE i.id = ?1"), [id], item_row).optional()?.ok_or(UserError::NotFound)?;
    Ok(with_refs(c, vec![item])?.remove(0))
}

fn insert_ref(c: &Connection, item_id: i64, a: &Anchor) -> Result<()> {
    let mut values: Vec<rusqlite::types::Value> = vec![item_id.into()];
    values.extend(a.values());
    c.execute(&format!("INSERT INTO prayer_ref (item_id, {ANCHOR_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"), params_from_iter(values))?;
    Ok(())
}

/// Replaces the verses of an item, keeping rows that stay (so undo restores exactly what changed).
fn set_refs(c: &Connection, item_id: i64, refs: &[Anchor]) -> Result<()> {
    let mut seen = HashSet::new();
    let wanted: Vec<&Anchor> = refs.iter().filter(|a| seen.insert(serde_json::to_string(a).unwrap_or_default())).collect();
    let present = refs_of(c, item_id)?;
    for (id, a) in &present {
        if !wanted.contains(&a) {
            c.execute("DELETE FROM prayer_ref WHERE id = ?1", [id])?;
        }
    }
    for a in wanted {
        if !present.iter().any(|(_, p)| p == a) {
            insert_ref(c, item_id, a)?;
        }
    }
    Ok(())
}

pub fn create_item(c: &Connection, list_id: i64, input: &ItemInput) -> Result<PrayerItem> {
    let schedule = check_input(input)?;
    get_list(c, list_id)?;
    if c.query_row("SELECT count(*) FROM prayer_item", [], |r| r.get::<_, i64>(0))? >= MAX_ITEMS {
        return Err(UserError::Invalid("too many prayer items".into()));
    }
    let now = now_ms();
    c.execute(
        "INSERT INTO prayer_item (list_id, title, body, status, schedule, position, created_at, updated_at)
         VALUES (?1, ?2, ?3, 'open', ?4, (SELECT coalesce(max(position), -1) + 1 FROM prayer_item WHERE list_id = ?1), ?5, ?5)",
        params![list_id, input.title.trim(), input.body, schedule, now],
    )?;
    let id = c.last_insert_rowid();
    set_refs(c, id, &input.refs)?;
    get_item(c, id)
}

pub fn update_item(c: &Connection, id: i64, input: &ItemInput) -> Result<PrayerItem> {
    update_item_from(c, id, input, None)
}

/// `update_item` for an editor that loaded the item at `base` (`updated_at`): refused when the
/// item changed meanwhile, so a synced or undone change is never overwritten unseen.
pub fn update_item_from(c: &Connection, id: i64, input: &ItemInput, base: Option<i64>) -> Result<PrayerItem> {
    if let Some(base) = base {
        if get_item(c, id)?.updated_at != base {
            return Err(UserError::ChangedElsewhere);
        }
    }
    let schedule = check_input(input)?;
    ensure_changed(c.execute(
        "UPDATE prayer_item SET title = ?2, body = ?3, schedule = ?4, updated_at = ?5 WHERE id = ?1",
        params![id, input.title.trim(), input.body, schedule, now_ms()],
    )?)?;
    set_refs(c, id, &input.refs)?;
    get_item(c, id)
}

/// Sets the status. `answered` stamps the answer time (kept if it was answered already) and stores
/// the note; `open` clears both; `archived` keeps them.
pub fn set_status(c: &Connection, id: i64, status: &str, note: Option<&str>) -> Result<PrayerItem> {
    let now = now_ms();
    let n = match status {
        "answered" => {
            let note = note.map(str::trim).filter(|n| !n.is_empty());
            if let Some(n) = note {
                check_len(n, 1, MAX_NOTE, "answer note")?;
            }
            c.execute(
                "UPDATE prayer_item SET status = 'answered', answered_at = coalesce(answered_at, ?2), answer_note = ?3, updated_at = ?2 WHERE id = ?1",
                params![id, now, note],
            )?
        }
        "open" => c.execute("UPDATE prayer_item SET status = 'open', answered_at = NULL, answer_note = NULL, updated_at = ?2 WHERE id = ?1", params![id, now])?,
        "archived" => c.execute("UPDATE prayer_item SET status = 'archived', updated_at = ?2 WHERE id = ?1", params![id, now])?,
        _ => return Err(UserError::Invalid("invalid prayer status".into())),
    };
    ensure_changed(n)?;
    get_item(c, id)
}

/// Deletes an item with its verses and log (trigger).
pub fn delete_item(c: &Connection, id: i64) -> Result<()> {
    ensure_changed(c.execute("DELETE FROM prayer_item WHERE id = ?1", [id])?)
}

/// New order of the items of one list (all of them).
pub fn reorder_items(c: &Connection, list_id: i64, ids: &[i64]) -> Result<()> {
    let present: Vec<i64> =
        c.prepare("SELECT id FROM prayer_item WHERE list_id = ?1")?.query_map([list_id], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    check_permutation(ids, &present)?;
    for (pos, id) in ids.iter().enumerate() {
        c.execute("UPDATE prayer_item SET position = ?2 WHERE id = ?1 AND position <> ?2", params![id, pos as i64])?;
    }
    Ok(())
}

// ---- today and log ----------------------------------------------------------------------------

/// Open items due on `day`, in list and item order.
pub fn today(c: &Connection, day: i64) -> Result<Vec<TodayItem>> {
    check_day(day)?;
    let mut stmt = c.prepare(&format!(
        "{ITEM_SELECT} JOIN prayer_list l ON l.id = i.list_id WHERE i.status = 'open' AND i.schedule <> 'none'
         ORDER BY l.position, l.id, i.position, i.id"
    ))?;
    let due: Vec<PrayerItem> = stmt
        .query_map([], item_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?
        .into_iter()
        .filter(|i| Schedule::parse(&i.schedule).is_ok_and(|s| s.due(day)))
        .collect();
    let names: HashMap<i64, String> = lists(c)?.into_iter().map(|l| (l.id, l.name)).collect();
    let mut prayed = c.prepare("SELECT EXISTS (SELECT 1 FROM prayer_log WHERE item_id = ?1 AND day = ?2)")?;
    with_refs(c, due)?
        .into_iter()
        .map(|item| {
            Ok(TodayItem {
                list_name: names.get(&item.list_id).cloned().unwrap_or_default(),
                prayed: prayed.query_row(params![item.id, day], |r| r.get(0))?,
                item,
            })
        })
        .collect()
}

/// Logs (or un-logs) an item as prayed on `day`; returns the item.
pub fn log(c: &Connection, item_id: i64, day: i64, prayed: bool) -> Result<PrayerItem> {
    check_day(day)?;
    get_item(c, item_id)?;
    if prayed {
        c.execute("INSERT OR IGNORE INTO prayer_log (item_id, day) VALUES (?1, ?2)", params![item_id, day])?;
    } else {
        c.execute("DELETE FROM prayer_log WHERE item_id = ?1 AND day = ?2", params![item_id, day])?;
    }
    get_item(c, item_id)
}

// ---- backup -----------------------------------------------------------------------------------

/// One list with everything in it, as stored in `.szbackup`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupList {
    pub name: String,
    pub position: i64,
    pub created_at: i64,
    pub updated_at: i64,
    pub items: Vec<BackupItem>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupItem {
    pub title: String,
    #[serde(default)]
    pub body: String,
    pub status: String,
    pub schedule: String,
    #[serde(default)]
    pub answered_at: Option<i64>,
    #[serde(default)]
    pub answer_note: Option<String>,
    pub position: i64,
    pub created_at: i64,
    pub updated_at: i64,
    #[serde(default)]
    pub refs: Vec<Anchor>,
    /// Days prayed.
    #[serde(default)]
    pub log: Vec<i64>,
}

/// All lists for a backup.
pub fn export(c: &Connection) -> Result<Vec<BackupList>> {
    let mut days = c.prepare("SELECT day FROM prayer_log WHERE item_id = ?1 ORDER BY day")?;
    lists(c)?
        .into_iter()
        .map(|l| {
            let items = items(c, l.id)?
                .into_iter()
                .map(|i| {
                    let log = days.query_map([i.id], |r| r.get(0))?.collect::<rusqlite::Result<Vec<i64>>>()?;
                    Ok(BackupItem {
                        title: i.title,
                        body: i.body,
                        status: i.status,
                        schedule: i.schedule,
                        answered_at: i.answered_at,
                        answer_note: i.answer_note,
                        position: i.position,
                        created_at: i.created_at,
                        updated_at: i.updated_at,
                        refs: i.refs,
                        log,
                    })
                })
                .collect::<Result<Vec<_>>>()?;
            Ok(BackupList { name: l.name, position: l.position, created_at: l.created_at, updated_at: l.updated_at, items })
        })
        .collect()
}

/// Import: a list with the same name receives the items; an item counts as present when title and
/// creation time match (its log is merged). Returns the number of items added.
pub fn merge(c: &Connection, list: &BackupList) -> Result<usize> {
    check_len(list.name.trim(), 1, MAX_NAME, "list name")?;
    let list_id = match c.query_row("SELECT id FROM prayer_list WHERE name = ?1", [list.name.trim()], |r| r.get::<_, i64>(0)).optional()? {
        Some(id) => id,
        None => {
            let l = create_list(c, &list.name)?;
            c.execute("UPDATE prayer_list SET created_at = ?2, updated_at = ?3 WHERE id = ?1", params![l.id, list.created_at, list.updated_at])?;
            l.id
        }
    };
    let mut items: Vec<&BackupItem> = list.items.iter().collect();
    items.sort_by_key(|i| i.position);
    let mut added = 0;
    for i in items {
        let existing: Option<i64> = c
            .query_row("SELECT id FROM prayer_item WHERE list_id = ?1 AND title = ?2 AND created_at = ?3", params![list_id, i.title.trim(), i.created_at], |r| r.get(0))
            .optional()?;
        let id = match existing {
            Some(id) => id,
            None => {
                let input = ItemInput { title: i.title.clone(), body: i.body.clone(), schedule: i.schedule.clone(), refs: i.refs.clone() };
                let item = create_item(c, list_id, &input)?;
                if i.status != "open" {
                    set_status(c, item.id, &i.status, i.answer_note.as_deref())?;
                }
                // Answer time and note as stored (an archived item keeps the note of its answer).
                let open = i.status == "open";
                let note = if open { None } else { i.answer_note.as_deref().map(str::trim).filter(|n| !n.is_empty()) };
                if let Some(n) = note {
                    check_len(n, 1, MAX_NOTE, "answer note")?;
                }
                c.execute(
                    "UPDATE prayer_item SET answered_at = ?2, answer_note = ?3, created_at = ?4, updated_at = ?5 WHERE id = ?1",
                    params![item.id, if open { None } else { i.answered_at }, note, i.created_at, i.updated_at],
                )?;
                added += 1;
                item.id
            }
        };
        for day in &i.log {
            check_day(*day)?;
            c.execute("INSERT OR IGNORE INTO prayer_log (item_id, day) VALUES (?1, ?2)", params![id, day])?;
        }
    }
    Ok(added)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::user::open_memory;
    use crate::user::undo::{self, Act};

    fn verse(c: i64) -> Anchor {
        Anchor::Bible { version: None, canon_from: c, canon_to: c, word_from: None, word_to: None }
    }

    fn input(title: &str, schedule: &str, refs: Vec<Anchor>) -> ItemInput {
        ItemInput { title: title.into(), body: format!("{title} body"), schedule: schedule.into(), refs }
    }

    /// Day number of a civil date (inverse of `civil`, for the tests).
    fn day_of(y: i64, m: i64, d: i64) -> i64 {
        (0..80_000).find(|&n| civil(n) == (y, m, d)).unwrap()
    }

    fn count(c: &Connection, table: &str) -> i64 {
        c.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0)).unwrap()
    }

    #[test]
    fn schedules_parse_and_print() {
        for s in ["none", "daily", "weekdays:31", "weekdays:127", "monthly:1", "monthly:31"] {
            assert_eq!(Schedule::parse(s).unwrap().as_string(), s);
        }
        for bad in ["", "weekly", "weekdays:0", "weekdays:128", "monthly:0", "monthly:32", "monthly:x", "daily:1", "weekdays:-1"] {
            assert!(Schedule::parse(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn weekday_mask_and_calendar() {
        assert_eq!(civil(0), (1970, 1, 1));
        assert_eq!(weekday(0), 3, "1970-01-01 was a Thursday");
        let mon = day_of(2026, 12, 7); // a Monday
        assert_eq!(weekday(mon), 0);
        let workdays = Schedule::Weekdays(0b0011111);
        let due: Vec<bool> = (0..7).map(|i| workdays.due(mon + i)).collect();
        assert_eq!(due, [true, true, true, true, true, false, false]);
        let sundays = Schedule::Weekdays(0b1000000);
        assert!(sundays.due(mon + 6) && !sundays.due(mon + 5));
        assert!(Schedule::Daily.due(mon) && !Schedule::None.due(mon));
    }

    #[test]
    fn month_day_past_the_end_falls_on_the_last_day() {
        let d31 = Schedule::Monthly(31);
        assert!(d31.due(day_of(2027, 2, 28)), "February 2027 has 28 days");
        assert!(!d31.due(day_of(2027, 2, 27)));
        assert!(d31.due(day_of(2028, 2, 29)) && !d31.due(day_of(2028, 2, 28)), "leap year");
        assert!(d31.due(day_of(2026, 4, 30)), "April has 30 days");
        assert!(d31.due(day_of(2026, 12, 31)) && !d31.due(day_of(2026, 12, 30)));
        assert!(Schedule::Monthly(15).due(day_of(2027, 2, 15)));
        assert!(!Schedule::Monthly(30).due(day_of(2027, 3, 31)));
    }

    #[test]
    fn lists_items_and_today() {
        let c = open_memory().unwrap();
        let family = create_list(&c, " Familie ").unwrap();
        let church = create_list(&c, "Gemeinde").unwrap();
        assert_eq!(family.name, "Familie");
        let mon = day_of(2026, 12, 7);
        let a = create_item(&c, family.id, &input("Anna", "daily", vec![verse(45_008_028)])).unwrap();
        let b = create_item(&c, family.id, &input("Ben", "weekdays:2", vec![])).unwrap(); // Tuesdays
        create_item(&c, church.id, &input("Pastor", "monthly:7", vec![verse(43_003_016), verse(19_023_001)])).unwrap();
        create_item(&c, church.id, &input("Kids", "none", vec![])).unwrap();
        let answered = create_item(&c, church.id, &input("Bau", "daily", vec![])).unwrap();
        set_status(&c, answered.id, "answered", Some("Genehmigt")).unwrap();

        let titles = |day| today(&c, day).unwrap().into_iter().map(|t| t.item.title).collect::<Vec<_>>();
        assert_eq!(titles(mon), ["Anna", "Pastor"], "Monday 7th: daily + monthly 7, not Tuesdays, not answered");
        assert_eq!(titles(mon + 1), ["Anna", "Ben"]);

        log(&c, a.id, mon, true).unwrap();
        log(&c, a.id, mon, true).unwrap();
        let t = today(&c, mon).unwrap();
        assert!(t[0].prayed && !t[1].prayed);
        assert_eq!(t[1].list_name, "Gemeinde");
        assert_eq!(t[1].item.refs.len(), 2);
        assert_eq!(get_item(&c, a.id).unwrap().prayed_days, 1);
        log(&c, a.id, mon, false).unwrap();
        assert_eq!(get_item(&c, a.id).unwrap().last_prayed, None);

        reorder_lists(&c, &[church.id, family.id]).unwrap();
        assert_eq!(titles(mon), ["Pastor", "Anna"], "list order");
        reorder_items(&c, family.id, &[b.id, a.id]).unwrap();
        assert_eq!(items(&c, family.id).unwrap().iter().map(|i| i.id).collect::<Vec<_>>(), [b.id, a.id]);
        assert!(reorder_items(&c, family.id, &[b.id]).is_err());
        assert!(reorder_lists(&c, &[family.id, family.id]).is_err());

        let lists = lists(&c).unwrap();
        assert_eq!((lists[0].name.as_str(), lists[0].item_count, lists[0].open_count), ("Gemeinde", 3, 2));
    }

    #[test]
    fn answer_reopen_and_validation() {
        let c = open_memory().unwrap();
        let l = create_list(&c, "L").unwrap();
        let i = create_item(&c, l.id, &input("X", "daily", vec![])).unwrap();
        let ans = set_status(&c, i.id, "answered", Some("  Ja  ")).unwrap();
        assert_eq!(ans.answer_note.as_deref(), Some("Ja"));
        let at = ans.answered_at.unwrap();
        let again = set_status(&c, i.id, "answered", None).unwrap();
        assert_eq!(again.answered_at, Some(at), "answer time is kept");
        assert_eq!(set_status(&c, i.id, "archived", None).unwrap().answered_at, Some(at));
        let open = set_status(&c, i.id, "open", None).unwrap();
        assert_eq!((open.answered_at, open.answer_note), (None, None));
        assert!(set_status(&c, i.id, "done", None).is_err());
        assert!(create_list(&c, "  ").is_err());
        assert!(create_list(&c, &"x".repeat(81)).is_err());
        assert!(create_item(&c, l.id, &input("", "daily", vec![])).is_err());
        assert!(create_item(&c, l.id, &input("T", "hourly", vec![])).is_err());
        assert!(create_item(&c, 999, &input("T", "daily", vec![])).is_err());
        let work = Anchor::Work { work_slug: "k".into(), lang: "de".into(), block_id: 1, char_start: 0, char_end: 5 };
        assert!(create_item(&c, l.id, &input("T", "daily", vec![work])).is_err(), "Bible verses only");
        assert!(create_item(&c, l.id, &input("T", "daily", (0..31).map(|n| verse(43_003_001 + n)).collect())).is_err());
        assert!(c.execute("INSERT INTO prayer_item (list_id, title, body, status, position, created_at, updated_at) VALUES (1, 'x', '', 'done', 0, 0, 0)", []).is_err());
        assert!(today(&c, -1).is_err() && log(&c, i.id, 300_000, true).is_err());
    }

    #[test]
    fn update_keeps_unchanged_verse_rows() {
        let c = open_memory().unwrap();
        let l = create_list(&c, "L").unwrap();
        let i = create_item(&c, l.id, &input("X", "none", vec![verse(45_008_028), verse(43_003_016)])).unwrap();
        let first: i64 = c.query_row("SELECT min(id) FROM prayer_ref", [], |r| r.get(0)).unwrap();
        let u = update_item(&c, i.id, &input("Y", "weekdays:64", vec![verse(45_008_028), verse(19_023_001), verse(19_023_001)])).unwrap();
        assert_eq!((u.title.as_str(), u.schedule.as_str()), ("Y", "weekdays:64"));
        assert_eq!(u.refs, [verse(45_008_028), verse(19_023_001)]);
        let still: i64 = c.query_row("SELECT min(id) FROM prayer_ref", [], |r| r.get(0)).unwrap();
        assert_eq!(first, still);
    }

    #[test]
    fn deleting_cascades_to_verses_and_log() {
        let c = open_memory().unwrap();
        let l = create_list(&c, "L").unwrap();
        let i = create_item(&c, l.id, &input("X", "daily", vec![verse(45_008_028)])).unwrap();
        log(&c, i.id, 20_000, true).unwrap();
        delete_item(&c, i.id).unwrap();
        assert_eq!((count(&c, "prayer_ref"), count(&c, "prayer_log")), (0, 0));
        let j = create_item(&c, l.id, &input("Y", "daily", vec![verse(45_008_028)])).unwrap();
        log(&c, j.id, 20_000, true).unwrap();
        delete_list(&c, l.id).unwrap();
        assert_eq!((count(&c, "prayer_item"), count(&c, "prayer_ref"), count(&c, "prayer_log")), (0, 0, 0));
        assert!(matches!(delete_list(&c, l.id), Err(UserError::NotFound)));
    }

    #[test]
    fn undo_and_redo_of_an_item_delete_restore_verses_and_log() {
        let mut c = open_memory().unwrap();
        let l = undo::action(&mut c, Act::new("undo.prayer.list-create"), |tx| create_list(tx, "Familie")).unwrap();
        let i = undo::action(&mut c, Act::new("undo.prayer.add"), |tx| create_item(tx, l.id, &input("Anna", "daily", vec![verse(45_008_028), verse(43_003_016)])))
            .unwrap();
        undo::action(&mut c, Act::new("undo.prayer.prayed"), |tx| log(tx, i.id, 20_000, true)).unwrap();
        let before = get_item(&c, i.id).unwrap();
        undo::action(&mut c, Act::new("undo.prayer.delete").arg("title", "Anna"), |tx| delete_item(tx, i.id)).unwrap();
        assert!(get_item(&c, i.id).is_err());
        assert_eq!(count(&c, "prayer_ref") + count(&c, "prayer_log"), 0);

        assert!(undo::undo_step(&mut c, None).unwrap().is_some());
        assert_eq!(get_item(&c, i.id).unwrap(), before, "same id, verses and log");
        assert!(undo::redo_step(&mut c, None).unwrap().is_some());
        assert!(get_item(&c, i.id).is_err());
        assert_eq!(count(&c, "prayer_ref") + count(&c, "prayer_log"), 0);
    }

    #[test]
    fn prayed_ticks_of_one_day_coalesce_into_one_undo_entry() {
        let mut c = open_memory().unwrap();
        let l = create_list(&c, "L").unwrap();
        let a = create_item(&c, l.id, &input("A", "daily", vec![])).unwrap();
        let b = create_item(&c, l.id, &input("B", "daily", vec![])).unwrap();
        let tick = |c: &mut Connection, id: i64, day: i64, on: bool| {
            undo::action(c, Act::new("undo.prayer.prayed").coalesce(format!("prayer-log:{day}")), |tx| log(tx, id, day, on)).unwrap();
        };
        tick(&mut c, a.id, 20_000, true);
        tick(&mut c, b.id, 20_000, true);
        tick(&mut c, b.id, 20_000, false);
        tick(&mut c, b.id, 20_000, true);
        tick(&mut c, a.id, 20_001, true);
        assert_eq!(count(&c, "prayer_log"), 3);
        // Day 20 001 is its own entry; the four ticks of day 20 000 are one.
        assert!(undo::undo_step(&mut c, None).unwrap().is_some());
        assert_eq!(count(&c, "prayer_log"), 2);
        assert!(undo::undo_step(&mut c, None).unwrap().is_some());
        assert_eq!(count(&c, "prayer_log"), 0);
        assert!(undo::undo_step(&mut c, None).unwrap().is_none(), "the items were made outside any action");
        assert!(undo::redo_step(&mut c, None).unwrap().is_some());
        assert_eq!(get_item(&c, a.id).unwrap().prayed_days, get_item(&c, b.id).unwrap().prayed_days);
        assert_eq!(count(&c, "prayer_log"), 2);
    }

    #[test]
    fn undo_and_redo_of_each_mutation() {
        let mut c = open_memory().unwrap();
        let l = create_list(&c, "L").unwrap();
        let m = create_list(&c, "M").unwrap();
        let i = create_item(&c, l.id, &input("X", "daily", vec![])).unwrap();
        let j = create_item(&c, l.id, &input("Y", "daily", vec![])).unwrap();
        let snapshot = |c: &Connection| (lists(c).unwrap(), items(c, l.id).unwrap());
        type Op = Box<dyn Fn(&Connection) -> Result<()>>;
        let ops: Vec<(&'static str, Op)> = vec![
            ("undo.prayer.list-rename", Box::new(move |c| rename_list(c, l.id, "Neu").map(drop))),
            ("undo.prayer.list-reorder", Box::new(move |c| reorder_lists(c, &[m.id, l.id]))),
            ("undo.prayer.edit", Box::new(move |c| update_item(c, i.id, &input("Z", "monthly:3", vec![verse(45_008_028)])).map(drop))),
            ("undo.prayer.answer", Box::new(move |c| set_status(c, i.id, "answered", Some("ja")).map(drop))),
            ("undo.prayer.reorder", Box::new(move |c| reorder_items(c, l.id, &[j.id, i.id]))),
            ("undo.prayer.prayed", Box::new(move |c| log(c, j.id, 20_001, true).map(drop))),
            ("undo.prayer.list-delete", Box::new(move |c| delete_list(c, l.id))),
        ];
        for (key, op) in ops {
            let before = snapshot(&c);
            undo::action(&mut c, Act::new(key), |tx| op(tx)).unwrap();
            let after = snapshot(&c);
            assert_ne!(before, after, "{key} changes something");
            assert!(undo::undo_step(&mut c, None).unwrap().is_some(), "{key} journaled");
            assert_eq!(snapshot(&c), before, "{key} undone");
            assert!(undo::redo_step(&mut c, None).unwrap().is_some(), "{key} redoable");
            assert_eq!(snapshot(&c), after, "{key} redone");
        }
    }

    #[test]
    fn backup_export_and_merge() {
        let src = open_memory().unwrap();
        let l = create_list(&src, "Familie").unwrap();
        let i = create_item(&src, l.id, &input("Anna", "weekdays:31", vec![verse(45_008_028)])).unwrap();
        set_status(&src, i.id, "answered", Some("Gesund")).unwrap();
        log(&src, i.id, 20_000, true).unwrap();
        create_item(&src, l.id, &input("Ben", "none", vec![])).unwrap();
        let data = export(&src).unwrap();
        assert_eq!(data[0].items[0].log, [20_000]);

        let dst = open_memory().unwrap();
        assert_eq!(merge(&dst, &data[0]).unwrap(), 2);
        assert_eq!(merge(&dst, &data[0]).unwrap(), 0, "no duplicates");
        let back = export(&dst).unwrap();
        assert_eq!(back, data);
    }

    #[test]
    fn archived_with_note_keeps_answer_through_backup() {
        let src = open_memory().unwrap();
        let l = create_list(&src, "Familie").unwrap();
        let i = create_item(&src, l.id, &input("Anna", "daily", vec![])).unwrap();
        let answered = set_status(&src, i.id, "answered", Some("Gesund geworden")).unwrap();
        let archived = set_status(&src, i.id, "archived", None).unwrap();
        assert_eq!((archived.answered_at, archived.answer_note.as_deref()), (answered.answered_at, Some("Gesund geworden")));
        let data = export(&src).unwrap();

        let dst = open_memory().unwrap();
        assert_eq!(merge(&dst, &data[0]).unwrap(), 1);
        let back = &items(&dst, lists(&dst).unwrap()[0].id).unwrap()[0];
        assert_eq!(back.status, "archived");
        assert_eq!(back.answer_note.as_deref(), Some("Gesund geworden"), "archived items keep their answer note");
        assert_eq!(back.answered_at, answered.answered_at);
        assert_eq!(export(&dst).unwrap(), data);
    }

    #[test]
    fn szbackup_carries_the_prayer_list() {
        use crate::user::backup::{collect, restore, BackupData, ImportMode};
        let src = open_memory().unwrap();
        let l = create_list(&src, "Gemeinde").unwrap();
        let i = create_item(&src, l.id, &input("Pastor", "monthly:31", vec![verse(43_003_016)])).unwrap();
        log(&src, i.id, 20_000, true).unwrap();
        let data = collect(&src).unwrap();
        assert_eq!(data.counts().prayer, 1);
        let back: BackupData = serde_json::from_str(&serde_json::to_string(&data).unwrap()).unwrap();

        let mut dst = open_memory().unwrap();
        create_list(&dst, "Alt").unwrap();
        assert_eq!(restore(&mut dst, &back, ImportMode::Merge).unwrap().prayer, 1);
        assert_eq!(lists(&dst).unwrap().len(), 2);
        assert_eq!(restore(&mut dst, &back, ImportMode::Replace).unwrap().prayer, 1);
        assert_eq!(export(&dst).unwrap(), export(&src).unwrap());

        // Older backups without the field leave the prayer list alone.
        let old: BackupData = serde_json::from_str(r#"{"createdAt":1}"#).unwrap();
        restore(&mut dst, &old, ImportMode::Replace).unwrap();
        assert_eq!(lists(&dst).unwrap().len(), 1);
    }

    #[test]
    fn schema_step_migrates_a_database_with_data() {
        let mut c = rusqlite::Connection::open_in_memory().unwrap();
        // Found by content, not by number: the step is renumbered when the other 0.3.0 steps land.
        let at = crate::user::schema::MIGRATIONS.iter().position(|m| *m == MIGRATION).expect("step registered");
        let tx = c.transaction().unwrap();
        for step in &crate::user::schema::MIGRATIONS[..at] {
            for ddl in *step {
                tx.execute_batch(ddl).unwrap();
            }
        }
        tx.execute("INSERT INTO schema_version (version) VALUES (?1)", [at as i64]).unwrap();
        tx.execute("INSERT INTO collection (name, position, created_at, updated_at) VALUES ('Alt', 0, 1, 1)", []).unwrap();
        tx.commit().unwrap();
        crate::user::migrate(&mut c).unwrap();
        assert_eq!(count(&c, "collection"), 1, "data kept");
        let l = create_list(&c, "Neu").unwrap();
        assert_eq!(items(&c, l.id).unwrap(), []);
        // Running the step again (after a renumbering) changes nothing.
        for ddl in MIGRATION {
            c.execute_batch(ddl).unwrap();
        }
        assert_eq!(lists(&c).unwrap().len(), 1);
    }
}
