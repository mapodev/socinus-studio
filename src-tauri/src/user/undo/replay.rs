//! Replay of journaled changes, backwards (undo) or forwards (redo).

use super::*;

/// A JSON value (as written by [`row_json`]) as SQL value.
pub(super) fn sql_value(v: &Value) -> Result<SqlValue> {
    Ok(match v {
        Value::Null => SqlValue::Null,
        Value::Bool(b) => SqlValue::Integer(*b as i64),
        Value::Number(n) => match n.as_i64() {
            Some(i) => SqlValue::Integer(i),
            None => SqlValue::Real(n.as_f64().ok_or_else(conflict)?),
        },
        Value::String(s) => SqlValue::Text(s.clone()),
        Value::Array(a) => match a.as_slice() {
            [Value::String(hex)] => SqlValue::Blob(unhex(hex).ok_or_else(conflict)?),
            _ => return Err(conflict()),
        },
        Value::Object(_) => return Err(conflict()),
    })
}

pub(super) fn unhex(s: &str) -> Option<Vec<u8>> {
    if s.len() % 2 != 0 {
        return None;
    }
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(s.get(i..i + 2)?, 16).ok()).collect()
}

pub(super) fn parse_row(s: Option<&str>) -> Result<Option<Map<String, Value>>> {
    match s {
        None => Ok(None),
        Some(s) => match serde_json::from_str::<Value>(s) {
            Ok(Value::Object(m)) => Ok(Some(m)),
            _ => Err(conflict()),
        },
    }
}

pub(super) fn current_row(c: &Connection, table: &str, info: &TableInfo, rid: i64) -> Result<Option<Map<String, Value>>> {
    let sql = format!("SELECT {} FROM main.{} WHERE rowid = ?1", row_json(&info.cols, ""), ident(table));
    let s: Option<String> = c.prepare_cached(&sql)?.query_row([rid], |r| r.get(0)).optional()?;
    parse_row(s.as_deref())
}

/// The current row is in the state `want` (`None`: absent); only the recorded columns count.
pub(super) fn same(cur: &Option<Map<String, Value>>, want: &Option<Map<String, Value>>, info: &TableInfo) -> bool {
    match (cur, want) {
        (None, None) => true,
        (Some(cur), Some(want)) => info.cols.iter().filter(|c| want.contains_key(c.as_str())).all(|c| cur.get(c) == want.get(c)),
        _ => false,
    }
}

/// Writes `to` (`None`: delete) to the row `rid`, using only column names of `info`. An insert
/// into a table without rowid alias keeps `rid` unless `new_rowid` (then returns the new rowid).
pub(super) fn write_row(c: &Connection, table: &str, info: &TableInfo, rid: i64, exists: bool, to: Option<&Map<String, Value>>, new_rowid: bool) -> Result<i64> {
    let t = ident(table);
    let Some(to) = to else {
        c.prepare_cached(&format!("DELETE FROM main.{t} WHERE rowid = ?1"))?.execute([rid])?;
        return Ok(rid);
    };
    let mut cols: Vec<String> = Vec::new();
    let mut vals: Vec<SqlValue> = Vec::new();
    for col in &info.cols {
        if let Some(v) = to.get(col.as_str()) {
            cols.push(ident(col));
            vals.push(sql_value(v)?);
        }
    }
    let sql = if exists {
        if cols.is_empty() {
            return Ok(rid);
        }
        let set = cols.iter().enumerate().map(|(i, c)| format!("{c} = ?{}", i + 1)).collect::<Vec<_>>().join(", ");
        vals.push(SqlValue::Integer(rid));
        format!("UPDATE main.{t} SET {set} WHERE rowid = ?{}", vals.len())
    } else {
        if !info.rowid_alias && !new_rowid {
            cols.push("rowid".into());
            vals.push(SqlValue::Integer(rid));
        }
        let marks = (1..=cols.len()).map(|i| format!("?{i}")).collect::<Vec<_>>().join(", ");
        format!("INSERT INTO main.{t} ({}) VALUES ({marks})", cols.join(", "))
    };
    c.prepare_cached(&sql)?.execute(params_from_iter(vals))?;
    Ok(if exists || !new_rowid { rid } else { c.last_insert_rowid() })
}

/// Replays the journal of a `db` entry backwards (undo) or forwards (redo).
pub(super) fn replay(c: &Connection, action_id: i64, direction: Direction) -> Result<()> {
    let order = if direction == Direction::Undo { "DESC" } else { "ASC" };
    let changes = {
        let mut stmt = c.prepare(&format!("SELECT tbl, rid, old_row, new_row FROM undo_change WHERE action_id = ?1 ORDER BY id {order}"))?;
        let rows = stmt
            .query_map([action_id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, Option<String>>(2)?, r.get::<_, Option<String>>(3)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        rows
    };
    let tables: HashSet<String> = journaled_tables(c)?.into_iter().collect();
    let mut infos: HashMap<String, TableInfo> = HashMap::new();
    let mut moved: HashMap<(String, i64), i64> = HashMap::new();
    for (table, rid, old, new) in changes {
        let rid = moved.get(&(table.clone(), rid)).copied().unwrap_or(rid);
        if !tables.contains(&table) {
            return Err(conflict());
        }
        if !infos.contains_key(&table) {
            infos.insert(table.clone(), table_info(c, &table)?);
        }
        let info = &infos[&table];
        let (old, new) = (parse_row(old.as_deref())?, parse_row(new.as_deref())?);
        let (from, to) = match direction {
            Direction::Undo => (new, old),
            Direction::Redo => (old, new),
        };
        let cur = current_row(c, &table, info, rid)?;
        if same(&cur, &to, info) {
            continue; // already there (a cascade of an earlier change)
        }
        // A table without rowid alias (item_uid, tag_link, ...) hands a freed rowid to the next new
        // row: a row coming back whose rowid another row took meanwhile gets a new rowid (its key
        // columns still decide: a duplicate key is a conflict). The journal of the same row in
        // this entry and on the side of the timeline being walked towards follows it.
        let new_rowid = !info.rowid_alias && from.is_none() && cur.is_some() && to.is_some();
        if !new_rowid && !same(&cur, &from, info) {
            return Err(conflict());
        }
        let as_constraint = |e| match e {
            UserError::Sql(rusqlite::Error::SqliteFailure(f, _)) if f.code == rusqlite::ErrorCode::ConstraintViolation => conflict(),
            e => e,
        };
        let at = write_row(c, &table, info, rid, !new_rowid && cur.is_some(), to.as_ref(), new_rowid).map_err(as_constraint)?;
        if at != rid {
            let older = if direction == Direction::Undo { "action_id BETWEEN 1 AND ?4" } else { "action_id >= ?4" };
            c.execute(&format!("UPDATE undo_change SET rid = ?3 WHERE tbl = ?1 AND rid = ?2 AND {older}"), params![table, rid, at, action_id])?;
            moved.insert((table.clone(), rid), at);
        }
    }
    Ok(())
}
