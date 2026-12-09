# ADR 0004 — Full backup: streamed container, checked before it replaces anything

- Status: accepted (2026-12-09)
- Decision by: lead, from the owner's wish to move everything to a USB stick or a cloud folder and continue on a new computer
- Code: `src-tauri/src/user/fullbackup.rs` (container), `src-tauri/src/user/autobackup.rs` (schedule), `src-tauri/src/commands/fullbackup.rs` (IPC, targets, quit), `ModuleStore::adopt` (`src-tauri/src/modules/mod.rs`), `src/panels/notes/FullBackup.tsx`

## Decision

- **Container `.szbackup` version 2.** `SZBACKUP` | header length | header JSON | deflate stream of records (kind, name, size, data, SHA-256), manifest first, end record last. With a password the deflated stream is sealed in 1 MiB AES-256-GCM chunks (Argon2id key; nonce = prefix | counter | last flag; AAD = header), so reordered, dropped or cut chunks fail. Entry names have fixed forms and are never paths. Version 1 files (user data only) and Socinus Bible backups still restore.
- **Machine-local data stays out.** Module files go in without the meta keys `source_path`, `source_mtime` and `source_size` (`MACHINE_LOCAL_META`: absolute path of a personal book's source file, with the user name): a copy in an owner-only temp folder with these rows deleted under `secure_delete`. A restore drops them as well (backups written before). A restored book shows "no source file remembered".
- **Contents.** User data (the version 1 data JSON, so new fields of other packages travel), the local storage keys in `SETTINGS_KEYS` (an allow-list kept equal in Rust and TS by a test), sessions, slide decks, personal books (book modules), optionally the other imported modules. Never content packages, key material, guard counters, the undo journal or snapshots.
- **Writing.** Always to `<name>.part`; a manual or interval backup is read back completely before the rename, so a failed run never replaces the last good file. The folder entry is flushed (FAT sticks). `EFBIG` gets its own message (FAT32: 4 GiB per file).
- **Restoring.** Manifest preview first; free space is checked; everything is extracted into `restore-staging/` and every hash checked before anything is applied. User data: snapshot, then merge or replace in one transaction. Slide decks and settings that a restore overwrites are kept in `restore-undo/<time>/` (last 3). Sessions only fill free places. Modules: the file must have exactly the schema of its kind (no triggers, views or foreign `sqlite_` objects); a fresh file is then built from the reference DDL and only the rows of the plain tables are copied, the full-text index rebuilt.
- **Automatic backups.** Every N days and/or on quit, the last K kept, file names carry an installation id so several computers can share one cloud folder (each prunes only its own files; `.part` only after 24 h). On quit the exit is held at most 20 s (then cancelled, after 5 more seconds the app quits anyway), without modules and without the read-back; a quit backup never prunes. A small window (`backup-quit`, events only, no app commands) shows the progress.
- **Password of automatic backups** is stored in `autobackup.json` in the app data folder, created owner-only (0600 on Unix). **Not in the OS keychain**, on purpose: the app is not signed with a fixed identity, so macOS would ask for the keychain password after every automatic update, and the backup on quit would wait for that prompt. Like `user.db` (plain SQLite), the file is as safe as the user account. The UI says so next to the password field. Revisit together with code signing.

## Open

- Windows: removable drives are not told apart from fixed ones (`GetDriveTypeW`) and free space is unknown (`GetDiskFreeSpaceExW`); every drive D: to Z: is offered. No Windows target was available to build and test it.
- Two-way sync between computers and with the phone app: planned for 0.4.
