# Stability audit, December 2026 (workspace and core)

Based on `develop` ba6242f (0.5.x line, Live Studio packages up to K). Scope: everything except the Live Studio window (covered by a parallel round). Focus: no crash, no data loss, safe operation.

## How it was checked

- Automated: `tsc`, eslint, the full vitest suite, the full `cargo test --lib`, `cargo clippy --all-targets`, `npm run test:release source` and `ui`.
- A release build (`tauri build --no-bundle` with a separate identifier, so it never hands over to an installed copy) started with a fresh data folder.
- The debug build driven through the QA hook with a throw-away home folder: reader, search, works, lexicon, notes and documents, imports, settings, language switch, tabs and the unsaved-changes questions.
- Code review of the Rust command handlers and background threads (panics, locks, migrations, file I/O, sync worker) and of the frontend (promises, effects, listeners, caches), each followed by an independent review of the fixes.
- A long run of typical work with the memory of the app and its web content processes measured at start and end.

## Findings fixed

| # | Severity | Finding | Fix |
|---|---|---|---|
| 1 | high | A save that failed for a reason other than "busy" (title over 200 characters, tag over 60, full disk) forgot the edit: closing the panel, switching the document, quitting or a reload dropped it without a word. | `Autosave.failed()` keeps the edit pending; note, study and sermon editors register it as unsaved (`unsaved.ts`) until a save succeeds, so closing, switching and quitting ask first; deleting cancels it; title inputs are limited to the 200 characters the core accepts. |
| 2 | medium | Close All, Reset Layout, layout presets, applying a saved layout and starting a task replaced every panel without asking about unsaved changes (quiz builder, failed saves). | `replaceLayout` / `afterDiscard` ask first; "keep" leaves the layout as it is. |
| 3 | medium | After an app update on a full disk, the snapshot `before-<version>` failed and with it the whole user database: notes, studies and settings were unavailable. A snapshot copy cut short kept the space it took. | The update snapshot is best effort (retried at the next start); the snapshot before a schema migration stays mandatory. A failed copy is removed, stale partial copies are swept. |
| 4 | medium | A power loss right after a guard counter save could leave an empty or zero-filled state file, which counted as tampering (a day-long lock of the protected works). The app and the MCP server wrote through one fixed temporary file name. | An empty or zero-filled file counts as missing (the mirror still holds the counters; no gain over deleting it, which was already accepted); any other damage stays tampering. Each writer uses its own temporary file. |
| 5 | medium | The book reader of an imported book could show a section answer that arrived after a newer one. | Only the newest section request is shown. |
| 6 | low | The module index used `synchronous = NORMAL` while its cleanup deletes module files the index does not list: a power loss could lose a fresh import. | `synchronous = FULL` (the index is written rarely). |
| 7 | low | The reference index of a work kept an old error and could show the index of the previous work. | Error reset and a stale-answer guard. |
| 8 | low | The MCP server migrated the user database without the restore point the app takes before a migration. | The same `schema<N>` snapshot. |
| 9 | low | The PDF panel kept showing "Rendering…" when the form became invalid while a preview was typeset. | The pending preview is dropped with its busy state. |
| 10 | low | A damaged module database was reported as "encrypted or copy-protected" only. | The message names a damaged file as well (SQLite cannot tell the two apart). |
| 11 | low | A module card read "1 verses". | Singular text. |

Every fix has a test that fails without it.

## Open (low)

- An async command that panics outside its blocking part leaves the promise unanswered (no trigger found).
- Parts of the sync worker loop run outside its panic guard; a panic there would end the worker silently (no trigger found).
- A panic in the backup on quit leaves its progress window open (a second quit ends the app).
- Some state files are written without a unique temporary name or without a sync (quick settings, unread marks, slide decks, MCP settings).
- Fire-and-forget calls without error handling in a few panels (plans, today's reading, drill, full backup, update dialog): a failure shows nothing.
- The works list cache keeps an empty list after one failed load until the next change.
- App undo of a layout step replaces panels without the unsaved-changes question.
- A Zefania file cut off in the middle imports as a smaller Bible without a warning (the XML reader is lenient on purpose; a "file ends early" note in the preview would be the fix).
- Tab drag and drop end-to-end tests fail in WebKit on macOS 26 locally (Playwright WebKit build), while they pass on the release CI.
- The app flows (`npm run test:release ui`) need an unlocked screen: with the screen locked, WebKit stops rendering the hidden window and every flow that waits for the page to draw times out. They were run that way here; a run with the screen unlocked is still due.
