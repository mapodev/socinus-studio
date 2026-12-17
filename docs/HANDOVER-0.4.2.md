# Handover: 0.4.2 preparation (night of 2026-12-15/16)

State: `develop` carries version 0.4.2 and a draft `CHANGELOG.md` section `[0.4.2]` (date to be set at release). Nothing is tagged, released, merged to `main`, and no updater manifest exists. Checks on the final state: `tsc` clean, `vitest` 277/277 files green, `cargo test --lib` green except the load-sensitive timing tests (`budget::tests::*`, vitest `query.test.ts` "stays fast"), which fail only under load average 30+ and pass when run alone.

Commits of the night: d6a245f (test environment Node 25 / rustc 1.100), 932b5f7 (start chunk), d7dce61 (Live Studio audit), 3bc256d (lazy content open), d18b007 (start CSS, --font-mono, module errors), c30ccd6 + 4f8a9e1 + 678318c (user data / sync / backup audit and review fixes), 381c300 (version 0.4.2 + changelog draft).

Measured: start JS 2,003,562 → 1,895,604 B; start CSS 260.5 → 170.8 KB; backend case `cold open` 7.9 → 1.5 ms; content store open 25 → 11 ms. Dev-mode cold start (`npm run budget`) showed no reliable difference: the same commit measured 964–2,032 ms depending on machine load. On this Mac run the budget with `SOZZINI_APP_LOCK=<own dir>`.

## 1. Owner decisions needed

1. **Prefixes clickable?** Whether separable prefixes / prefix tokens in the reader get word links.
2. **Uncertain word links below 50 % clickable?** Since fd83951 they are, with a dotted underline and the confidence in the tooltip; corresponding-word highlighting stays reliable-only.
3. **Stegmann in `history.json`?**
4. **Content in the update package?** Also decides whether the wider atlas base map (a282a53, needs a new open-data build and content pack) reaches users; it is not in the changelog draft.
5. **Page size of the encrypted packs:** `PRAGMA cipher_page_size = 16384` in `studio-pack` (src-tauri/src/bin/studio-pack.rs:151-173) and when opening (content/mod.rs). Estimated 10–25 % faster full-text search; needs a repack and a new build ID (old app and new pack do not open each other).
6. **`user.db` with `synchronous = NORMAL` instead of `FULL`** (src-tauri/src/user/safety.rs:57, user/model.rs:1002): one fsync less per write (history on every chapter visit); safe against corruption, but the last transaction can be lost on power failure.
7. **Live Studio entries on Linux and macOS < 14:** keep the menu item and "Show on stream" active (the window explains, current behaviour) or grey them out.
8. **Changelog draft** `[0.4.2]`: wording and release date.

## 2. Open audit findings

### User data, sync, backup (audit round 3)
- ~~**P2** src/panels/bookbuilder/BlockEditor.tsx:16, 54-71 — book-builder block edits use their own 500 ms debounce that is not registered with `flushOnHide` and not wrapped in `trackSave`; edits typed < 0.5 s before ⌘Q (or before app undo) are lost. Fix: register the draft with `flushOnHide({ flush, pending })`, wrap the save in `trackSave`.~~ **Fixed** (fix/handover-audit, bookbuilder: drafts registered with `flushOnHide`, saves wrapped in `trackSave`; `BlockEditor.quit.test.tsx`).
- ~~**P2 (needs runtime check)** src-tauri/src/windows.rs:705-708 — closing a workspace window (or the last window on Windows/Linux) has no save round; pending autosaves rely on `pagehide`/`beforeunload`/`visibilitychange` (src/app/autosave.ts:161-178). Fix if confirmed: hold `CloseRequested`, send the window the quit-save event, close after `app_quit_ready` or 1.5 s.~~ **Fixed** (fix/handover-audit, windows/quitsave: confirmed by analysis (the page is torn down with the window, `pagehide` and its IPC are not guaranteed); `CloseRequested` is held, `window-will-close` sent to that window, closed after `app_quit_ready` or `WINDOW_WAIT` (1.5 s); ⌘Q unchanged. Still worth the hand test in §4).
- ~~**P3** src/panels/slides/store.ts:156, 174 — working-deck edits of the last 500 ms are written to localStorage only on the debounce or `pagehide`, not in the quit-save round. Fix: export a flush and call it in `saveForQuit`.~~ **Fixed** (fix/handover-audit, slides: `flushSlidesStorage` registered via `addQuitFlush`, run first in `saveForQuit`).
- ~~**P3** src-tauri/src/sync/runtime.rs `SyncState::record_pushes` (called near put_prefs_in / record_parked_prefs) — takes all parked preference pushes and stops at the first `quiet_edit_in` error; the rest are dropped. Fix: put unprocessed pushes back.~~ **Fixed** (fix/handover-audit, sync (now `sync/runtime/shared.rs`): the failed push and the rest are parked again, a push made meanwhile waits behind them).
- **P3 (low confidence)** src/app/sync/prefs.ts:233-262 — a parked preference push can make a setting jump back briefly on the next pull. Fix: report "parked" from `put_prefs`, treat those keys as busy.
- ~~**P3** src-tauri/src/user/safety.rs:388-399, 121-127 — two daily snapshots can run at once (open + first auto-backup tick) and share a `.tmp` name in the same millisecond. Fix: in-flight `AtomicBool`.~~ **Fixed** (fix/handover-audit, userdata: per-database in-flight claim (`DailyClaim`)).
- ~~**P3** src-tauri/src/commands/fullbackup.rs:937-947 — the quit-backup timer always exits with code 0 at 25 s; check after c30ccd6 that it is cancelled once the backup returned and that it cannot cut a running quit round short.~~ **Fixed** (fix/handover-audit, fullbackup: it could not cut the quit round (that round finishes before the backup starts), but it was never cancelled; now `quit_deadline` ends with the backup).
- ~~**P3** src-tauri/src/fileio.rs:101 — `write_replacing` uses a fixed `<name>.tmp` and does not remove it on failure; safe today only because callers are serialized. Fix: random name with `create_new`, remove on error.~~ **Fixed** (fix/handover-audit, fileio: `.<name>.<random>.tmp` with `create_new`, removed on error).
- ~~**P3** src-tauri/src/user/safety.rs `recover` — confirm that stale `user.db-wal` / `-shm` sidecars are moved aside together with the restored file.~~ **Fixed** (fix/handover-audit, userdata: confirmed, the sidecars already went aside with the damaged copy before the restore; a failed move now deletes them instead of leaving them next to the restored file; test added).
- **Note** src-tauri/src/user/autobackup.rs — after an unreadable (locked) `autobackup.json` the UI shows automatic backup "off" for that run while the file still says on; no notice text for this case yet.
- **Note** after a damaged `autobackup.json`, re-enabling automatic backup can wait up to an hour for the first interval backup (existing retry throttle, `failed_at` is set).

### Live Studio
- ~~**P3** src/live/LiveStudio.tsx (key field, "Remove key") — deletes the keychain entry at once without confirmation or announced result.~~ **Fixed** (fix/handover-audit, live: native confirmation, result announced in the key's status line).
- **Open question** src-tauri/src/live/rtmp.rs:210 — format 1/2 chunk headers on a new chunk stream are rejected (FFmpeg accepts them); not seen from a real server.
- **Open question** rtmp.rs — `MSG_ABORT` is ignored; a partly received message on that chunk stream would be reassembled wrongly.
- **P3** a stuck Live page cannot close its window while on air (⌘Q still works); option: a second close within a few seconds bypasses the page.

### Content store (review of 3bc256d)
- **P3** src-tauri/src/content/mod.rs — further Bible connections re-attach `open.sqlite` with build and schema checks only; the hash is verified once per session (open data, not protected).
- **P3** `Pool::lease` waits for a release when another thread is growing, even if a third slot is free (harmless).

### Frontend
- ~~`src/app/HintStrip.tsx:7` imports the backup texts statically, which keeps `backup-*.js` (21 KB) in the start preloads.~~ **Fixed** (fix/handover-audit, start: the one text moved to `hints.restore`; start preload `backup-*.js` 22.1 KB → 1.5 KB (the IPC wrapper `useBackupAgent` needs), `backupTexts` no longer preloaded).

## 3. Not started

- Live streaming W4–W11 (docs/livestream/PLAN.md §9): scenes and canvas editor, Bible overlays and run sheet, studio mode and transitions, audio mixer, screen capture, multistreaming UI, 9:16 dual output, local recording. 0.4.2 contains W0–W3.
- Performance candidates: production mode for the budget cold start (`scripts/budget.mjs`, `--prod`); prefetch window state and first chapter before React mounts (src/app/windows/workspace.ts:311, src/panels/reader/ReaderPanel.tsx:279-296); UI texts per language instead of all three (src/app/i18n.ts, ~476 KB of the start chunk); a separate read connection plus `prepare_cached` and one tag query for `user.db` reads (src-tauri/src/user/mod.rs:283, 347; user/model.rs:112-120, 252-257, 298-306). Creating the window before the stores was measured without gain (WebKit starts loading only once the event loop runs); the remaining setup cost is `WebviewWindowBuilder::build()` (~130–140 ms) and `UserStore::open` (~35 ms).

## 4. To check on a real (signed) build

- Live Studio hand tests in `docs/livestream/TESTING.md`: 30-minute YouTube stream with the owner's key, stop/start three times, TCC prompts, minimised window 10 min, Wi-Fi reconnect, key hygiene, macOS 14.
- Live Studio: close confirmation while on air, clean unpublish on quit (`LiveState::shutdown`), a wrong key stopping after three refusals.
- Quit and update: ⌘Q twice in a row, quit with automatic backup on quit (backup after the quit round), update restart (`update_restart` → `save_then` → restart) keeps the last edits.
- Window close (⌘W, last window on Windows/Linux) with an edit typed < 0.5 s before (finding above): the last edit must be kept.
- Restore from a full backup with slides on a nearly full disk: user data replaced, warnings shown, staging folder removed (no automated test, `restore()` needs an AppHandle).
- Windows: a `sessions.json` / `windows.json` locked by antivirus or OneDrive is held, not overwritten.
- A damaged optional content file (`bibles.szdb`, `semantic`, `dossiers`, LXX): the app starts, the feature reports the error, retry after 30 s.
- Dock look with the trimmed `src/theme/dockview.css` (light and dark palettes, drop indicators, floating groups).
- Slide actions (new deck, PDF export, present) and the Present submenus after the move to lazy chunks.
- Cold start of the release build (the budget only measures the dev build).
