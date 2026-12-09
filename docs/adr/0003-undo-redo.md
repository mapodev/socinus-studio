# ADR 0003 — Undo/Redo: one persistent timeline, journaled by SQLite triggers

- Status: accepted (2026-12-08)
- Decision by: lead, from the owner's wish "everything I did in the app can be undone with an Undo button"
- Code: `src-tauri/src/user/undo.rs` (journal, replay, timeline), `src-tauri/src/commands/undo.rs` (IPC, `undoable`), `src/app/undo/` (UI entries, key routing, menu labels, toolbar)
- Plan: `V030-PLAN.md` §3 (design) and §4 (integration contract)

## Context

Socinus Studio has no Save button: every change is written at once to `user.db`, settings and session files. Undo is the safety net. Before 0.3.0 only one action could be taken back — removing a highlight — and its "Undo" added a new highlight that looked like the old one but had a new id and lost its uid. More than 40 mutating commands existed, about 25 more were coming in the same release from parallel packages, and several of them cascade through schema triggers (tags, uids, folders, verse list items).

## Decision

A **persistent global timeline** in `user.db` (schema step V6: `undo_action`, `undo_change`).

- **User data** is journaled by **TEMP triggers** that `undo::install` generates on every user table of `main` from `sqlite_master` and `PRAGMA table_info` (all tables except `schema_version`, `undo_*`, `sqlite_*`, virtual tables and `WITHOUT ROWID` tables). They fire only while the connection's `temp.undo_ctx` holds an action id, i.e. inside `undo::action` / `undo::action_mut`, and store the row before and after as JSON per rowid. Cascades by schema triggers are journaled too; `recursive_triggers` is on so that `REPLACE` deletions are seen. Every user-initiated mutating command runs through `commands::undo::undoable` (or `undoable_mut`); reads and background writes (visited passages, uid creation) do not.
- **Undo** replays the changes of an entry backwards, **redo** forwards. Before each change the current row must equal the recorded one, or already be in the target state (that is how cascades replay); otherwise the step fails with `undo.conflict:<id>` (any other failure: `undo.failed:<id>`, e.g. a custom op whose file is gone or an unhandled UI entry); the entry stays in place and the notice offers to skip exactly that entry. Rows come back with the same rowid, so ids, uids, tags, folder links and positions are exact. In tables without a rowid alias (`item_uid`, `tag_link`, …) SQLite may hand a freed rowid to a new row: a row coming back whose rowid is taken gets a new rowid (its key columns still decide) and the journal of that row follows it. Rows the replay changes beyond the entry (schema-trigger cascades on rows made outside any action, such as the uid of a copied note link) are journaled into the entry, so the opposite step restores them. Redo takes the most recently undone entry of the view.
- **Shell state** (settings, layout, sessions) is recorded by the UI as command-pattern entries (`recordUi`, a handler per `type`); **files outside `user.db`** (modules, sessions) use Rust `CustomOp`s with a registered handler. Exports are `info` entries: listed, never undone.
- **Custom entries** call `CustomOp::apply(direction)`, which runs the applier installed once with `set_custom_applier`. The applier runs inside the user.db transaction while the `UserStore` lock is held: it must not call `UserStore::with` (not reentrant) or touch user.db. `custom_ops(conn)` lists the ops still in the timeline and fails on an unreadable payload instead of skipping it (file cleanup must never mistake "unreadable" for "unused").
- **History jump** (`undo_jump(target)`) places the "now" line right after the target: the target ends up done (redone if needed, never undone), newer entries in the view are undone, undone ones up to the target are redone. An `info` entry is a valid target. It stops at the first failing step, keeps what it did and returns that step (`Jump.failed`); the UI says so and offers to skip it.
- **Per window:** ⌘Z undoes the newest `done` entry whose scope is `data`, `settings`, `app` or the window's own `session:<id>`. A new entry discards the redo branch of its own scope only.
- **Editors keep local undo:** while a text field or a registered editor (TipTap) has focus, ⌘Z/⇧⌘Z undo its typing; the toolbar buttons always mean app undo and first write pending autosaves. Autosaves of one document coalesce into one entry (`doc:<id>`, 120 s window) until the editor loses focus (`undo_seal`). Practice sessions use keys with the prefix `practice:` (`practice:memory:<sessionStart>`, `practice:drill:<day>`): they merge regardless of the 120 s window and are not sealed by a blur, so a slow session stays one entry; another entry in the scope or an undo/redo step still ends the merge.
- **Limits:** 1,000 entries, 90 days, 64 MB journal; one action (a coalescing key as a whole) at most 100,000 changes or 32 MB. The triggers count and stop journaling at the cap; the action is kept as an `info` entry ("too large to undo") and the UI points to the safety snapshot (imports take one before they run; a replacing import is never journaled, it is an `info` entry from the start).
- **Toasts** ("Highlight removed – Undo") undo exactly the entry their action returned (`undo_entry(id)`), checked and stepped under one lock; if newer changes came first they say so instead of guessing.
- **Bookkeeping never fails the action:** if the journal cannot begin or finish, the change is made without an entry (logged).

## Drivers

1. Exact restoration across cascades and across tables written by parallel packages.
2. Zero per-table work for other packages: a new table is journaled without registration.
3. Multi-window and restart behaviour users can predict.

## Alternatives considered

- **Command pattern per mutation** (each command returns its inverse): explicit and small, but ~65 hand-written inverses; cascades are easy to forget — the old highlight "Undo" was exactly that bug.
- **Snapshots of `user.db` per action** (`user/safety.rs`): trivial, but megabytes per keystroke burst, restoring one action reverts unrelated later changes, no per-window view.
- **Per-session stacks:** user data and settings are shared, so two stacks could undo the same highlight twice or out of order.
- **One unfiltered stack:** ⌘Z in window A would silently rearrange window B's layout.

## Why this one

It is the only option that covers current and future tables without per-command code and restores rows exactly. The replay engine is generic but safe: column and table names come from the schema, never from the journal text or the UI, so the rule "no command accepts SQL" holds.

## Consequences

- `user.db` grows by up to 64 MB; deleted notes stay recoverable in the journal until they are pruned or History is cleared (said in the History panel).
- The journal is never part of `.szbackup` files or study packs, and imports never read or write it.
- Guard export/read counters are never refunded by undo.
- `set_tags` now writes only the links that differ, so an autosave with unchanged tags journals one row and coalesces.
- Writes outside an action are invisible to undo. If an unjournaled write touches a journaled row, undo reports a conflict instead of guessing.
- Old versions of rows (deleted notes, earlier note text) live in the journal and in the automatic snapshots (`backups/`) until pruned; `secure_delete` is on, so pruned journal rows are overwritten in the file. Restoring a snapshot after damage clears the journal (its rowids no longer match).

## Follow-ups

- A "Restore snapshot" UI for actions over the cap.
- Selective undo of one entry out of order (not in 0.3.0).
- Optionally the journal in `.szbackup` (no for now).
