# Security audit, December 2026

Branch `audit/security`, based on `develop` 7e35858. Scope: everything since 2b14cb3 (57 commits),
plus the long-standing attack surface. That covers:

- the MCP server
- Tauri IPC, capabilities and the CSP
- the frontend's HTML sinks
- parsing of untrusted files (backups, sync, share files and imports)
- string-built SQL and FTS queries
- the content guard
- dependencies

Each fix is its own commit with a regression test.

## Summary

No critical or high findings. Three issues are fixed: one medium-low and two low. The remaining
items are low or informational. The owner decided F4, F5, F7 and F12 on 2026-12-17 (last section):
F4 and F12 are fixed, F7 is mitigated, F5 is accepted.

| # | Severity | Where | Status |
|---|----------|-------|--------|
| F1 | Medium-low | `src-tauri/src/user/unread.rs:157-176` (`apply`), fed by `user/backup.rs:801,812` | **fixed** |
| F2 | Low | `commands/user.rs:621,675`, `commands/audit.rs:133`, `commands/pack.rs:190`, `commands/fullbackup.rs:436` | **fixed** |
| F3 | Low | `src-tauri/tauri.conf.json:30` (CSP) | **fixed** |
| F4 | Low | `commands/sync.rs:42-60` (`allowed`) | **fixed** (owner decision 2026-12-17) |
| F5 | Low | `sync/crypto.rs:22` (`KDF_MAX_ITER` = 10M) | **accepted** (owner decision 2026-12-17) |
| F6 | Low | `modules/readers/epub.rs:17-18` | open: no total budget for decompression |
| F7 | Info | `sync/engine.rs:27-30` | **mitigated** (owner decision 2026-12-17): new sets encrypted by default, plaintext warning |
| F8 | Info | `capabilities/present.json`, `capabilities/prompter.json` (`core:event:allow-emit-to`) | open |
| F9 | Info | `mcp/write.rs:1380` (`export_target`) | accepted by design |
| F10 | Info | `user/unread.rs` (writing the `.tmp` file) | open: local attacker only |
| F11 | Info | PDF import child process (`--pdf-text`) | open: no OS sandbox or memory limit |
| F12 | Info | dependencies | **fixed** (owner decision 2026-12-17): `cargo audit` and `npm audit` gate the release build |

## Fixed

### F1: a hostile backup could hang restore through quadratic de-duplication (medium-low)

`unread::apply` keeps the backup entries this version cannot read. It de-duplicated them with
`Vec::contains`, which scans the growing list once for every entry.

Some backup kinds have no count limit before their entries reach `Found`: `searches` and `ranges`
(`backup.rs:801,812`), and any unknown top-level key. So a single `user.json` of a few MiB with
about a million small unreadable entries made one restore run for hours. That restore holds the
`user.db` transaction the whole time. The 32 MiB cap is checked only afterwards, in `to_bytes`.

Fix: `extend_unique` de-duplicates through a `HashSet` of each entry's JSON text, so the work is
linear. The 32 MiB cap still refuses oversized results afterwards.

Test: `user::unread::tests::many_unreadable_entries_are_kept_in_linear_time`.

### F2: dialog exports replaced a file the save dialog never confirmed (low)

Several commands added the extension themselves when the native save dialog returned a name
without one. They then wrote with `std::fs::write` or a rename, replacing whatever file already had
the extended name. The dialog had confirmed overwriting only the name it showed. The affected
exports are:

- Markdown export
- JSON user backup
- study pack
- reference-auditor export
- full backup

This breaks the project's convention, which `approved::write_dialog_file` (audit F9) implements:
a name the extension was added to is created as a new file, never replaced. The webview cannot
choose the path, so this was an accidental-overwrite risk rather than an exploit.

Fix:
- The four plain writers use `write_dialog_file`.
- The full backup first reserves an extended name with `create_new` (`reserve` / `Reserved`), so
  its final rename replaces only that reserved file. A failed or cancelled backup removes the file
  again.

Tests:
- `commands::approved::tests::save_dialog_commands_never_add_the_extension_by_hand` (a source scan
  of every command file that shows a save dialog)
- `commands::fullbackup::tests::a_backup_never_replaces_a_name_the_dialog_did_not_confirm`

### F3: CSP hardening (low)

`default-src` does not cover `base-uri`, `form-action` or `frame-ancestors`. Also, `img-src`
allowed `asset:`, although the asset protocol is not enabled: if it were ever enabled with a broad
scope, the CSP would already admit it.

Fix:
- Added `object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'`.
- Dropped `asset:`.

Test: `navlock::tests::the_release_csp_closes_base_forms_and_plugins`.

## Open

- **F4** (fixed, owner decision 2026-12-17). Besides dialog-picked paths, `sync_inspect`,
  `sync_create` and `sync_join` accepted any absolute path under a detected cloud folder. Symlinks
  are resolved and `..` is refused. A compromised workspace webview could use this as a
  parse-error oracle on files in the cloud folder, or plant `Socinus Sync.sscloud` in any of its
  subfolders.
  - Fix: without a dialog pick, a folder (create) must be one of the cloud folders `sync_targets`
    lists, and a file (inspect, join) must be a `.sscloud` file in one, checked on the resolved
    path. Network paths stay unresolved (d7a192a).
  - Test: `commands::sync::tests::a_cloud_folder_admits_only_itself_and_sync_files`; release flow
    `sync.mjs` checks that a subfolder is refused.
- **F5** (accepted, owner decision 2026-12-17). A `.sscloud` file in the shared folder may declare
  up to 10,000,000 PBKDF2 iterations, roughly 5-10 times the default. Each unlock attempt then
  burns several seconds of CPU. Scans are bounded to 32 files, which limits the damage.
  - Decision: keep the 10M cap. The iteration count of a file is trusted only when the user joins
    it, and the user starts that join deliberately; afterwards the expected encryption is fixed
    and a file or sibling with another count is refused on the header before any key is derived
    (SPEC §9.2, §10.4). Lowering the cap could refuse sets the phone app has written.
- **F6.** Each EPUB member is bounded while it is read (`take(64 MiB)`). There is no total budget:
  up to 20,000 members × 64 MiB is possible. The user picks the file, so the worst case is a long
  import that hurts only that user.
  - Suggested fix: a running total of bytes read (1-2 GiB), as `import::unpack` has.
- **F7** (mitigated, owner decision 2026-12-17). Plaintext sync sets carry no MAC. Anyone who can
  write the shared folder can inject records and up to the mass-delete guard's threshold of
  deletions.
  - Existing protection: the mass-delete guard holds back more than 100 deletes, or more than a
    tenth of the live records (at least 20), until the user answers. `check_enc_expected` stops a
    downgrade from encrypted to plaintext, also at join, re-join and Start over (8d89e3b).
  - Decision: new sets created in Studio are encrypted by default. `sync_create` refuses a set
    without a passphrase unless the user switched encryption off (`plaintext: true`), and the setup
    explains what that means. Settings › Sync and the details of the top-bar indicator warn about
    a plaintext set. Existing sets are unchanged; plaintext stays possible by explicit choice, so
    the residual risk of such a set is accepted.
  - Tests: `commands::sync::tests::a_new_set_is_plaintext_only_when_chosen`, vitest
    `SyncSettings.test.tsx` and `SyncIndicator.test.tsx`, release flow `sync.mjs`.
- **F8.** The present and prompter windows may `emit-to` any window, including `main`. Both
  windows render only text and run no commands (`WINDOW_COMMANDS`), so this is only a lateral
  channel if one of them were compromised.
  - Suggestion: listeners in `main` should treat these payloads as untrusted. They do so today.
- **F9.** `export_pdf` over MCP, behind "Allow controlling the app", may create a new `.pdf`
  anywhere in the home folder, for example in the Windows Startup folder. It never overwrites a
  file, never writes into the app data folder, and refuses network shares and `..`. A PDF there is
  inert, so this is accepted.
- **F10.** `unread` writes its `.tmp` file with `std::fs::write`, which follows a symlink planted
  there. That needs write access to the app data folder, so the attacker would already be local.
- **F11.** PDF parsing (hayro) runs in a child process with a stall timeout and bounded output,
  but has no OS-level memory limit or sandbox. That would be a nice-to-have.
- **F12** (fixed, owner decision 2026-12-17). Job `audit` of `.github/workflows/release.yml` runs
  `cargo audit` over `src-tauri/Cargo.lock` (ignore list with reasons in
  `src-tauri/.cargo/audit.toml`) and `npm audit --omit=dev --audit-level=high`; the draft release
  needs it (docs/RELEASE.md "Dependency audit", wiring test `scripts/release/audit.test.mjs`).
  Record the result of the first release run in the next audit.

## Checked and found sound

### MCP server

- **Transport:** stdio only (`mcp::run_stdio`). There is no network listener, so binding and
  tokens do not apply. The bridge to the running app goes through files in the app data folder:
  - requests are at most 8 KiB, at most 64 per poll, and expire after 60 s;
  - only `socinusstudio://` links are accepted, never file paths;
  - the folder is not read while AI access is off.
- **Gating:** `tools::call` checks the switches for every tool, read freshly on each call:
  - `enabled` for everything.
  - "Notes and highlights" for `my_notes`, `my_highlights` and the 12 study read tools, including
    `saved_searches`, `chain` and `memory_verses`.
  - "Allow changes to my data" for every write tool, including the 13 new ones. Anything in the
    write definitions that is not listed elsewhere falls back to `Gate::Write`.
  - "Allow controlling the app" for `open_in_app` and `export_pdf`.
  - `my_lists` and `list_highlight_colors` need either "Notes and highlights" or "Allow changes".
- **Input bounds:** study tools validate their arguments against closed schemas with `maxLength`
  and `maximum` (`study::validate`). Explicit limits cap chain passages (50), memory verse removal
  (100), run-sheet cues (`MAX_CUES`, title 300, notes 4,000, 12 references) and offsets.
  `MAX_OUTPUT_CHARS` caps every result.
- **Guard:** saved works and meaning searches run through `search::work_search` and
  `semantic::concept_search_in`, which charge `check_read(Excerpt)` per excerpt.
  - `library_echoes` charges through `commands::echoes`, and `get_quote` through `check_export`.
  - Saved Bible and Strong searches and smart lists return references only.
  - User documents never carry work text (`user/doc.rs` strips smuggled quote attributes).
  - No MCP tool runs the dossier check.

### Content protection

- `rntedition` hard-codes `VERSION = "RNT1630"`, so the whole-NT path cannot be pointed at another
  edition.
- `check_edition_matter` refuses unknown codes and anything `policy::version_protection` marks as
  protected. Verses still pass `guard::evaluate_export`.
- No Bible edition is protected at present. Works, footnotes and glossaries stay behind the guard.

### IPC and frontend

- **Capabilities:** no `fs`, `shell`, `http` or `opener` permission is granted to any window.
- **App commands:** they are allowed per window label in `commands::handler`. Workspace windows get
  all of them. `live` and `quick` get allowlists, and `present`, `prompter` and `backup-quit` get
  none.
- **File paths:** paths for reading come only from Rust dialogs, drops or the OS (`approved`).
  Paths for writing come from save tickets or `write_dialog_file`, with F2 now covered as well.
  Slide deck ids are validated.
  (Added later: `template_pick`, the open dialog of "Import template…", 2026-12-22: workspace
  windows only, `.json`, at most 64 KiB of UTF-8 read through `fileio::read_capped`; the file is
  checked strictly in `src/app/templates/file.ts` and can only name known panel kinds.)
- **External links:** they go only through fixed URL maps (`menu_open_link`) or `valid_mailto`.
  (Added later with fixed URLs in Rust as well: `update_open_page`, the release page, and
  `about_open_privacy`, the privacy policy, 2026-12-20.)
- **`navlock`:** only the app origin may be loaded.
- **HTML sinks:** there is a single `dangerouslySetInnerHTML` (`CopyVersesDialog.tsx:312`), and its
  input is escaped. There is no other HTML sink and no markdown library. The TipTap Link extension
  is off, and passage links carry no `href`.
- **Deep links:** they are length-capped, throttled and parsed against a closed route set. A link
  that would open protected text asks for confirmation first.

### Untrusted files

- **Full backup:**
  - It is a custom record stream with an entry-name allowlist, so zip slip is not possible.
  - Sizes are enforced with `take` while reading, and entries are hash-checked.
  - Argon2 and AES-GCM parameters are bounded.
  - A restored module database is opened read-only with `trusted_schema=OFF`. Triggers and views
    are refused, the schema must equal the reference schema, and rows are copied into a fresh
    database.
  - The `unread` sidecar is read with `read_capped(32 MiB)`.
- **Sync 1.2:**
  - file 50 MiB, line 2 MiB, at most 1M records, inflate bounded, JSON depth 64;
  - per-device fields must be `d` plus 16 hex digits, with at most 200 entries each;
  - file names never come from peer data;
  - every peer value reaches SQL as a bound parameter;
  - tombstones pass the mass-delete guard.
- **Imports:**
  - Zip archives: `enclosed_name`, at most 5,000 members, 4 GiB in total, a compression ratio of at
    most 400, and `take` on every member. (The 4 GiB total could be wrapped by ZIP64 sizes until
    QA1-M1, below.)
  - MyBible and e-Sword: opened read-only with `trusted_schema=OFF`, with fixed table and column
    names.
  - XML: no custom entity expansion and a depth cap.
  - `.szchain` and `.szpath`: capped reads, `deny_unknown_fields`, and every field validated.

### SQL

Every `format!` into SQL interpolates only constants, validated identifiers or numeric ids. FTS
queries are built from folded word tokens with term caps. LIKE patterns escape `\`, `%` and `_`.

## Owner decisions (2026-12-17)

1. **F5:** keep `KDF_MAX_ITER` at 10M (accepted, reasoning under F5).
2. **F7:** encryption on by default for new sync sets, and a visible plaintext warning (done).
3. **F4:** restrict cloud-folder sync paths to `.sscloud` files and listed sync targets (done).
4. **F12:** add `cargo audit` and `npm audit` to the release workflow (done).

## QA round 1 for 1.0.0: audiobooks, import and sync (2026-12-22)

A review of cadf4c1..8d91bfd (the 1.0.0 audiobook packages AB1–AB8 and the sync format 1.3) found
one medium and four low security issues plus two informational ones in the audiobook, import and
sync code. All are fixed in the commit `fix(audiobooks): QA round 1`, each with a regression test.

| # | Severity | Where | Status |
|---|----------|-------|--------|
| QA1-M1 | Medium | `modules/import.rs` (`unpack_limited`), shared by the module and the audiobook import | **fixed** |
| QA1-L1 | Low | `audiobooks/backup.rs` (restoring bookmarks) | **fixed** |
| QA1-L2 | Low | `audiobooks/stats.rs`, `audiobooks/backup.rs` (`LIMIT 500000` over the oldest days) | **fixed** |
| QA1-L3 | Low | `audiobooks/stats.rs`, `audiobooks/sync.rs` (arithmetic on foreign values) | **fixed** |
| QA1-L5 | Low | `audiobooks/vorbis.rs` (FLAC `VORBIS_COMMENT` blocks) | **fixed** |
| QA1-I1 | Info | `audiobooks/import.rs` (keep in place) | **fixed** |
| QA1-I2 | Info | `audiobooks/watch.rs` (watch thread) | **fixed** |

### QA1-M1: a ZIP64 archive could fill the disk (medium)

`unpack_limited` added each member's declared size to a running total with `+=`. A ZIP64 field
holds any u64, and release builds do not trap overflow, so two members declaring 5 bytes and
2^64 − 5 bytes summed to 0 and passed the 4 GiB check. The ratio check divided by the declared
compressed size, which the zip crate does not check against the archive either: a member
declaring 2^63 compressed bytes passed it for any unpacked size. The copy then took
`declared + 1` bytes, which is no limit at all. A ZIP of about 50 MB in the Downloads folder, with
a catalogue-tagged `01.mp3` so that the watch offers it, unpacked about 50 GB into
`audiobooks/.staging` after one click. The module import used the same function.

Fix: a member whose compressed size is larger than the archive file is refused. The declared sizes
are summed with `checked_add` and refused above the limit. The bytes actually written are counted
and capped by the limit, independent of what the headers declare.

Tests (a ZIP64 archive built in the test, never a large file):
`modules::tests_limits::declared_sizes_that_wrap_the_total_are_refused`,
`a_member_declaring_more_compressed_bytes_than_the_archive_is_refused`,
`bytes_beyond_the_declared_size_are_never_written`, `honest_zip64_members_unpack`, and the same
archive through the audiobook import:
`audiobooks::import::tests::a_zip64_member_declaring_more_than_the_archive_holds_is_refused`.

### QA1-L1: a hostile backup could stall the restore of bookmarks (low)

Past the bookmark caps, every mark of a restored `user.json` still ran the conversion between cuts
and two queries. A 256 MiB file with about 8 million marks held the user store for minutes.

Fix: the conversion is prepared once per entry. The restore stops as soon as a book is full,
counts waiting marks in Rust instead of with a query per insert, and takes at most 100,000 marks.

Tests: `audiobooks::tests_backup::a_restore_stops_at_a_full_book_and_at_the_waiting_limit`,
`a_waiting_bookmark_the_full_book_refuses_keeps_waiting`.

### QA1-L2: old listening days could push recent ones out (low)

Statistics and backups read listening days `ORDER BY day LIMIT 500000`, and the sync has no limit
per entity. 600,000 synced rows dated 2000-01-01 hid every recent day from the statistics and
dropped the newest rows from backups.

Fix: both read the newest days (`ORDER BY day DESC`); the backup writes them in ascending order as
before. Rows dated in the future can still displace real days. A limit per entity in the sync
would need a count on every write, so it was not added.

Tests: the existing statistics and backup tests cover the new order. A test that fails without the
fix would need 500,000 rows, so there is none.

### QA1-L3: foreign amounts could overflow sums (low)

Listening sums added `listenedMs` and `contentMs` from synced or restored rows unchecked, and a
catalogue key `catalog:<edition>@<seconds>` multiplied the seconds by 1000 unchecked. An
`i64::MAX` row wrapped the totals in release builds and panicked in debug builds.

Fix: each row counts with at most 25 h listened and 100 h of content where the sums use it, the sums
saturate, and the seconds of a cut key are multiplied with `checked_mul` (a key whose seconds do
not fit names no cut). The stored values stay as received. `docs/sync/SPEC.md` §7.11 states both
bounds.

Tests: `audiobooks::tests_stats::foreign_amounts_never_overflow_the_sums`,
`audiobooks::tests_sync::a_cut_key_with_too_many_seconds_names_no_cut`.

### QA1-L5: FLAC comments were parsed without a total budget (low)

The FLAC metadata reader parsed up to 256 `VORBIS_COMMENT` blocks of up to 4 MiB each, about 1 GiB
of strings for one file.

Fix: at most 16 MiB of comment bytes in all, and no further comment block once the comment count
limit is reached. Pictures after the comments are still found.

Test: `audiobooks::vorbis::tests::the_comments_of_a_file_are_bounded_in_bytes_and_count`.

### QA1-I1: replacing a book's files with one of its own files deleted it (info)

"Keep in place" for a file picked from `<app data>/audiobooks/<id>/` stored that path, and the
replace then removed the book's old files, including that one.

Fix: files inside the audiobook store, also after resolving links, are always copied. The same
rule applies to paths that are not valid UTF-8 (they could not be stored faithfully).

Tests: `audiobooks::import::tests::only_text_paths_outside_the_store_stay_in_place`,
`audiobooks::tests_matrix::a_file_inside_the_store_is_copied_even_when_kept_in_place`.

### QA1-I2: a panic ended the Downloads watch silently (info)

The watch thread had no `catch_unwind`, so a panic in the zip reader or in symphonia ended the
watch while the settings still reported it as running.

Fix: each file is looked at inside `catch_unwind`. A panic is logged, the file counts as seen and
not offered, and the watch goes on.

Test: `audiobooks::watch::tests::a_panic_while_looking_at_a_file_does_not_end_the_watch`.
