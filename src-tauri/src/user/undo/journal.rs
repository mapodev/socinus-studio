//! Installing the journal: the TEMP triggers on every user table (see the module docs of `undo`).

use super::*;

/// Quoted SQL identifier.
pub(super) fn ident(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

/// Quoted SQL string literal.
pub(super) fn lit(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

/// Columns of a journaled table (`PRAGMA table_info`).
#[derive(Debug, Clone)]
pub(super) struct TableInfo {
    pub(super) cols: Vec<String>,
    /// The table has an `INTEGER PRIMARY KEY` column (an alias of the rowid).
    pub(super) rowid_alias: bool,
}

pub(super) fn table_info(c: &Connection, table: &str) -> Result<TableInfo> {
    let mut stmt = c.prepare("SELECT name, upper(type), pk FROM pragma_table_info(?1) ORDER BY cid")?;
    let rows = stmt
        .query_map([table], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if rows.is_empty() {
        return Err(conflict());
    }
    let pks: Vec<&(String, String, i64)> = rows.iter().filter(|r| r.2 > 0).collect();
    let rowid_alias = pks.len() == 1 && pks[0].1 == "INTEGER";
    Ok(TableInfo { cols: rows.into_iter().map(|r| r.0).collect(), rowid_alias })
}

/// User tables of `main` whose writes are journaled.
pub(super) fn journaled_tables(c: &Connection) -> Result<Vec<String>> {
    let mut stmt = c.prepare("SELECT name, coalesce(sql, '') FROM main.sqlite_master WHERE type = 'table' ORDER BY name")?;
    let all = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
    let is_virtual = |sql: &str| sql.trim_start().to_ascii_uppercase().starts_with("CREATE VIRTUAL");
    let shadow_prefixes: Vec<String> = all.iter().filter(|(_, sql)| is_virtual(sql)).map(|(n, _)| format!("{n}_")).collect();
    Ok(all
        .into_iter()
        .filter(|(name, sql)| {
            let words: Vec<String> = sql.to_ascii_uppercase().split(|ch: char| !ch.is_ascii_alphanumeric() && ch != '_').map(str::to_string).collect();
            let without_rowid = words.iter().filter(|w| !w.is_empty()).collect::<Vec<_>>().windows(2).any(|w| w[0] == "WITHOUT" && w[1] == "ROWID");
            !name.starts_with("sqlite_")
                && !EXCLUDED.contains(&name.as_str())
                && !is_virtual(sql)
                && !shadow_prefixes.iter().any(|p| name.starts_with(p.as_str()))
                && !without_rowid
        })
        .map(|(name, _)| name)
        .collect())
}

/// SQL expression building the JSON object of a row (`prefix` `NEW.`, `OLD.` or empty). Blobs
/// become `["<hex>"]`; everything else is `json_quote`d, so the text is deterministic.
pub(super) fn row_json(cols: &[String], prefix: &str) -> String {
    let mut s = String::from("'{'");
    for (i, c) in cols.iter().enumerate() {
        let key = format!("{}{}:", if i > 0 { "," } else { "" }, Value::from(c.as_str()));
        let x = format!("{prefix}{}", ident(c));
        s.push_str(&format!(" || {} || CASE typeof({x}) WHEN 'blob' THEN '[\"' || hex({x}) || '\"]' ELSE json_quote({x}) END", lit(&key)));
    }
    s.push_str(" || '}'");
    s
}

pub(super) fn triggers_sql(n: usize, table: &str, cols: &[String]) -> String {
    let t = ident(table);
    let tl = lit(table);
    let ctx = "(SELECT action_id FROM undo_ctx)";
    // Journaling is on while a context is set and its caps are not exceeded (then `over` stops it
    // and `finish` keeps the action as "too large to undo").
    let on = "(SELECT action_id FROM undo_ctx WHERE over = 0)";
    let new = row_json(cols, "NEW.");
    let old = row_json(cols, "OLD.");
    let diff = cols.iter().map(|c| format!("OLD.{0} IS NOT NEW.{0}", ident(c))).collect::<Vec<_>>().join(" OR ");
    // The newest change of the action is an insert/update of the same row: merge into it.
    let last_same = format!(
        "SELECT 1 FROM undo_change WHERE id = (SELECT max(id) FROM undo_change WHERE action_id = {ctx})
           AND tbl = {tl} AND rid = NEW.rowid AND op IN ('insert', 'update')"
    );
    let ins = "INSERT INTO undo_change (action_id, tbl, rid, op, old_row, new_row)";
    let len = "length(CAST(coalesce(old_row, '') AS BLOB)) + length(CAST(coalesce(new_row, '') AS BLOB))";
    // Counts the `k` change rows just inserted and switches journaling off over the caps.
    let count = |k: usize| {
        format!(
            "UPDATE undo_ctx SET n = n + 1, rows = rows + {k},
               bytes = bytes + (SELECT coalesce(sum({len}), 0) FROM undo_change WHERE id > last_insert_rowid() - {k});
             UPDATE undo_ctx SET over = 1 WHERE rows > max_rows OR bytes > max_bytes;"
        )
    };
    let (one, two) = (count(1), count(2));
    format!(
        "CREATE TEMP TRIGGER \"undo_{n}_i\" AFTER INSERT ON main.{t} WHEN {on} IS NOT NULL BEGIN
           {ins} VALUES ({ctx}, {tl}, NEW.rowid, 'insert', NULL, {new});
           {one}
         END;
         CREATE TEMP TRIGGER \"undo_{n}_u\" AFTER UPDATE ON main.{t} WHEN {on} IS NOT NULL AND OLD.rowid = NEW.rowid AND ({diff}) BEGIN
           UPDATE undo_change SET new_row = {new} WHERE EXISTS ({last_same}) AND id = (SELECT max(id) FROM undo_change WHERE action_id = {ctx});
           {ins} SELECT {ctx}, {tl}, NEW.rowid, 'update', {old}, {new} WHERE NOT EXISTS ({last_same});
           UPDATE undo_ctx SET n = n + 1, rows = rows + changes(),
             bytes = bytes + CASE WHEN changes() > 0 THEN (SELECT {len} FROM undo_change WHERE id = last_insert_rowid()) ELSE 0 END;
           UPDATE undo_ctx SET over = 1 WHERE rows > max_rows OR bytes > max_bytes;
         END;
         CREATE TEMP TRIGGER \"undo_{n}_r\" AFTER UPDATE ON main.{t} WHEN {on} IS NOT NULL AND OLD.rowid IS NOT NEW.rowid BEGIN
           {ins} VALUES ({ctx}, {tl}, OLD.rowid, 'delete', {old}, NULL);
           {ins} VALUES ({ctx}, {tl}, NEW.rowid, 'insert', NULL, {new});
           {two}
         END;
         CREATE TEMP TRIGGER \"undo_{n}_d\" AFTER DELETE ON main.{t} WHEN {on} IS NOT NULL BEGIN
           {ins} VALUES ({ctx}, {tl}, OLD.rowid, 'delete', {old}, NULL);
           {one}
         END;"
    )
}

/// Installs the journal on a migrated connection ([`attach`]), then clears leftovers of a crash and
/// prunes the timeline (start of the app).
pub fn install(c: &Connection) -> Result<()> {
    attach(c)?;
    // Leftovers of a crash during `action_mut`, then the limits.
    c.execute_batch(
        "DELETE FROM undo_action WHERE kind = 'db' AND NOT EXISTS (SELECT 1 FROM undo_change WHERE action_id = undo_action.id);
         DELETE FROM undo_change WHERE action_id NOT IN (SELECT id FROM undo_action);",
    )?;
    prune(c, now_ms())
}

/// The journal of one connection, without writing to the database: TEMP triggers on every user
/// table, the journaling context `temp.undo_ctx`, `recursive_triggers` (so `REPLACE` deletions
/// are journaled too). Every connection that writes user data passes through it; a second process
/// (the MCP server) attaches only, so it never deletes an action the app has open.
pub fn attach(c: &Connection) -> Result<()> {
    // `recursive_triggers`: without it a `REPLACE` deletes the old row without firing the delete
    // trigger, so the journal would miss it (test `replace_deletions_are_journaled`). It also lets
    // self-referencing cascades (a tree deleting its children) run to the leaves.
    // `secure_delete`: the text of deleted journal rows (old note versions) is overwritten on disk.
    c.execute_batch("PRAGMA recursive_triggers = ON; PRAGMA secure_delete = ON;")?;
    let old: Vec<String> = {
        let mut stmt = c.prepare("SELECT name FROM temp.sqlite_master WHERE type = 'trigger' AND name LIKE 'undo\\_%' ESCAPE '\\'")?;
        let rows = stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
        rows
    };
    for name in old {
        c.execute_batch(&format!("DROP TRIGGER IF EXISTS temp.{}", ident(&name)))?;
    }
    // The journaling context of this connection: the action, its counters and caps.
    c.execute_batch(
        "DROP TABLE IF EXISTS temp.undo_ctx;
         CREATE TEMP TABLE undo_ctx (
           action_id INTEGER NOT NULL,
           n         INTEGER NOT NULL DEFAULT 0,
           rows      INTEGER NOT NULL DEFAULT 0,
           bytes     INTEGER NOT NULL DEFAULT 0,
           max_rows  INTEGER NOT NULL DEFAULT 9223372036854775807,
           max_bytes INTEGER NOT NULL DEFAULT 9223372036854775807,
           over      INTEGER NOT NULL DEFAULT 0);",
    )?;
    for (n, table) in journaled_tables(c)?.iter().enumerate() {
        let info = table_info(c, table)?;
        c.execute_batch(&triggers_sql(n, table, &info.cols))?;
    }
    Ok(())
}

pub(super) fn installed(c: &Connection) -> Result<bool> {
    Ok(c.query_row("SELECT EXISTS (SELECT 1 FROM temp.sqlite_master WHERE type = 'table' AND name = 'undo_ctx')", [], |r| r.get(0))?)
}
