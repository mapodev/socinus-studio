# Release checklist

How a version of Socinus Studio is released (as of 1.0.0). Content packing, the release tests stage `source` and the decisions run on the maintainer's Mac; the installers are built only on GitHub's runners by `.github/workflows/release.yml` as a draft release (§4; short version of the steps: [`RELEASING.md`](RELEASING.md)). The local build scripts are for emergencies only. Nothing is published without Marcin's approval. Version semantics: PLAN §1a.

Placeholders used below:

| Placeholder | Meaning |
|---|---|
| `$PIPELINE_OUT` | `pipeline/out` of a socinus-bible checkout (plaintext source databases; never copied into this repo) |
| `$WEBSITE` | checkout of the website repository with the Bible reader data (`bibles.szdb`) |
| `$SOURCE_TEXTS` | output folder of `scripts/source-texts/build.py` (Greek and Hebrew editions) |
| `$PREVIOUS_CONTENT`, `$PREVIOUS_MATERIAL` | content directory of the last release and its key material (§3) |
| `$SOCINUS_BIBLE` | socinus-bible checkout with `apps/mobile/src/dossiers` (`dossiers.szdb`) |
| `$VERSION` | the version to release, e.g. `1.0.0` |

## 0. Standing decisions

- **Repository** [§7]: `mapodev/socinus-studio` is public (AGPL-3.0-or-later, `LICENSING.md`); `main` holds the published versions, `develop` the work.
- **Signing and platforms** [§3]: as in the table of [`RELEASING.md`](RELEASING.md): macOS signed with the Developer ID and notarised, Windows x64 without an Authenticode certificate (users confirm the first start, see README), Linux amd64 and arm64.
- [ ] **Key material** [§2], per release: PLAN §4.2 asks for fresh material and `scripts/release.mjs` refuses reused material. `--reuse` keeps the current one; decide before packing.

## 1. Freeze and check `develop`

- [ ] All feature work for the release is merged into `develop` (one squashed commit per feature); no agent worktree still holds release work.
- [ ] Clean tree on `develop`: `git status --short` prints nothing.
- [ ] Release tests green, stage `source` and stage `ui` (see [Release tests](#release-tests); `scripts/release.mjs` runs `source` again in its preflight):
  ```sh
  npm run test:release source
  npm run test:release ui
  ```
- [ ] `npm run budget` within the D5 budgets (cold start ≤ 1.5 s, chapter switch ≤ 50 ms, word study ≤ 300 ms); the backend budgets are also the perf gate of every GitHub release build ([Performance budgets](#performance-budgets)).
- [ ] `docs/FEATURES.md` is honest about what shipped; `README.md` and `README.de.md` describe the release; screenshots in `docs/screenshots/` are present (list there).

## 2. Version and changelog

**Version locations** (all must carry the same version; `scripts/release.mjs` checks the first and third):

| File | Field |
|---|---|
| `package.json` | `"version"` |
| `package-lock.json` | `"version"` at the top and in `packages[""]` |
| `src-tauri/tauri.conf.json` | `"version"` |
| `src-tauri/Cargo.toml` | `[package] version` |
| `src-tauri/Cargo.lock` | entry `name = "sozzini-studio"` (updated by the next cargo build) |

All five say the same version:

```sh
node scripts/release/ci.mjs version $VERSION       # writes all five
grep -n '"version"' package.json src-tauri/tauri.conf.json; grep -n '^version' src-tauri/Cargo.toml
```

- [ ] `CHANGELOG.md`: the section of `$VERSION` carries the release date (`## [X.Y.Z] – YYYY-MM-DD`) with an empty `## [Unreleased]` above it. The app shows this file under Help › What's New. `ci.mjs plan`, the first job of the release run, refuses a version without a section and a section without a real date (`2026-12-XX`).
- [ ] Commit on `develop`: `chore(release): $VERSION`. Note its hash as `$BUILT` — every installer is built from exactly this commit.

## 3. Content packages

The installers bundle `content/` (`bundle.resources` in `tauri.conf.json`), about 0.9 GB. Build the packages on the release machine from the same `$BUILT` checkout:

```sh
npm run pack -- --from "$PIPELINE_OUT" \
  --previous "$PREVIOUS_CONTENT" --previous-material "$PREVIOUS_MATERIAL" \
  --website "$WEBSITE" \
  --source-texts "$SOURCE_TEXTS" \
  --dossiers "$SOCINUS_BIBLE" \
  --open-data "$OPEN_DATA"
```

- `--previous` is the content of the last release (its installed app's `Contents/Resources/content`, or the release `content-<build id>` of the private content repository) and `--previous-material` the key material of that package (`~/.config/socinus-studio/material/<build id>.rs`, kept there by `ci-prepare.mjs`). Works, sections and paragraphs keep their ids, so highlights, notes and tabs of the users stay where they are (ADR 0014). The packer prints how many were kept, new and gone; look at every id it names as weakly matched. `ci-prepare.mjs` refuses a package without it.
- Without `--reuse` the packer writes fresh key material (`src-tauri/src/keys/material.generated.rs`) — see decision §0. Packages and binary must come from the same material: after a fresh pack, rebuild every installer.
- `--source-texts` needs `$SOURCE_TEXTS` from `python3 -I scripts/source-texts/build.py --cache <cache> --out <dir> --download` (pinned sources, SHA-256 checked).
- Optional `--lexicon-overlay <dir>` adds DE/PL lexicon corrections (`<table>.tsv`).
- The packer always splits `bible.szdb` and writes the unencrypted open data package `open.sqlite` (ADR 0006; checked against `scripts/open-data/schema.json` and sealed with its SHA-256 in `bible.szdb`): STEPBible words (`src_word`), the English half of `strong` and `morph_code`, TSK cross references (`xref`) and a `license` table. `--open-data "$OPEN_DATA"` (or `SOZZINI_OPEN_DATA`) adds the full lexica Abbott-Smith, LSJ and BDB; build `$OPEN_DATA` with `python3 -I scripts/open-data/build.py --cache <cache> --out <dir> --download` (sources pinned by URL and SHA-256 in `scripts/open-data/manifest.json`; never commit the downloads). Into the same `$OPEN_DATA` write the pre-Nicene citations: `python3 -I scripts/open-data/fathers.py --cache <cache> --out "$OPEN_DATA" --download` (Ante-Nicene Fathers TEI and KJV pinned in `scripts/open-data/fathers-manifest.json`, work rules and dates in `fathers-works.tsv`; it stops on any work without a rule). Their table `father_cite` is part of the allow-list `scripts/open-data/schema.json`.
- [ ] The packer lists every package with ✓: `bible`, `open`, `library`, `lxx_grc`, `lxx_en`, `semantic`, `studio`, `bibles`, `dossiers`, and for `open` the lexicon rows (`abbott-smith`, `lsj`, `bdb`, `bdb-oshb`) and `pre-Nicene citations` (about 640). A missing optional package (`bibles`, `dossiers`) means the README promises too much: stop.
- [ ] `content/manifest.json` has the new `buildId` and a SHA-256 per file.
- [ ] Never commit `content/` or the key material (the pre-commit hook blocks it).

## 4. Build per OS

**GitHub Actions** (`docs/BUILD-INSTALLERS.md`, "GitHub Actions"; steps in [`RELEASING.md`](RELEASING.md)). After §3:

```sh
node scripts/release/ci-prepare.mjs --no-dispatch   # checks content/, runs the release tests stage source,
                                                    # uploads the encrypted package to the private content
                                                    # repository, sets the key material secret
# §7: merge the release PR, push the tag v$VERSION – the tag push starts the workflow
gh run watch <run id> --repo mapodev/socinus-studio
```

The run builds all installers (macOS Apple silicon + Intel signed and notarised, Windows x64, Linux
amd64 + arm64 `.deb` and AppImage), checks and smoke-tests each on its own OS and leaves a **draft**
`v$VERSION` with the updater packages, their `.sig`, `SHA256SUMS` and `latest.json` (§8), built from
exactly the tagged commit. A later run for the same tag replaces an unpublished draft with a fresh
one. The rest of this section (and the local commands of §5, §8) is for **emergencies only**, when
GitHub Actions cannot build.

Disk: a universal macOS build needs ~20 GB of target directories; do not run it while other builds use the same disk. With `CARGO_TARGET_DIR` set, bundles land under that directory instead of `src-tauri/target`. Collect the finished files in `dist-release/` with the names below.

### macOS (universal, ad-hoc signed)

```sh
rustup target add aarch64-apple-darwin x86_64-apple-darwin
CARGO_INCREMENTAL=0 npx tauri build --target universal-apple-darwin --bundles app,dmg \
  --config '{"bundle":{"macOS":{"signingIdentity":"-"}}}'
B=src-tauri/target/universal-apple-darwin/release/bundle
codesign --verify --deep --strict "$B/macos/Socinus Studio.app" && codesign -dv "$B/macos/Socinus Studio.app" 2>&1 | grep Signature
cp "$B"/dmg/*.dmg dist-release/Socinus-Studio-$VERSION-macOS.dmg
```

`Signature=adhoc` is expected. With Developer ID and notarisation instead: set `APPLE_SIGNING_IDENTITY`, `APPLE_API_KEY`, `APPLE_API_ISSUER`, `APPLE_API_KEY_PATH` and run `node scripts/release.mjs mac`, or `sh scripts/release/build-macos.sh <arch>` per architecture: separate aarch64 and x86_64 `.dmg`s, each `.app` and `.dmg` notarised, stapled and checked with `spctl` (`docs/BUILD-INSTALLERS.md`, "macOS: signing, notarisation"); `--allow-reused-material` lets `release.mjs` accept a package packed with `--reuse`.

Host architecture only (no `rustup`, e.g. Homebrew Rust): `sh scripts/release/build-macos.sh` builds, verifies and checks the `.app`/`.dmg`; `sh scripts/release/smoke-macos.sh <dmg>` launches it headless-safe (`docs/BUILD-INSTALLERS.md`).

### Linux (AppImage + deb, in Docker)

```sh
sh scripts/release/build-linux.sh amd64     # emulated on Apple silicon, slow
sh scripts/release/build-linux.sh arm64     # native on Apple silicon
```

The frontend is built on the host; the container (official `rust:1-bookworm`, glibc 2.36) never touches `node_modules`. Each run checks its `.deb` and `.AppImage` (§5) and copies them with `SHA256SUMS` to `SOZZINI_RELEASE_DIR`. Details and disk use: `docs/BUILD-INSTALLERS.md`.

### Windows (x64)

Preferred: on a Windows machine with Visual Studio Build Tools (C++), Perl and Node, in a clean checkout of `$BUILT` with `content/` and `material.generated.rs` copied over:

```sh
npx tauri build --bundles nsis
copy src-tauri\target\release\bundle\nsis\*.exe dist-release\Socinus-Studio-%VERSION%-Windows-Setup.exe
```

Alternative from the Mac, tried for the internal 0.2.0 builds (`docs/BUILD-INSTALLERS.md` has the results): `sh scripts/release/build-windows.sh gnu` cross-builds with mingw-w64 in Docker. The msvc route (`cargo-xwin`) fails at the vendored OpenSSL of SQLCipher: OpenSSL's `VC-WIN64A` configuration needs a Windows Perl and `nmake`.

## 5. Package check

`scripts/check-package.mjs` searches a build for plaintext samples of the works, key material and unencrypted SQLite files. It reads files as they are, so it must run on **unpacked** trees: inside a `.dmg`, `.AppImage`, `.deb` or NSIS `.exe` everything is compressed and a hit cannot be found. `scripts/release/check-bundle.sh` unpacks first (`.dmg` mounted read-only, `.deb` with `ar`/`tar`, `.AppImage` and `.exe` in a small Docker container) and also fails on a missing `*.szdb`, on Rust sources, plaintext databases and on the build tools `key-probe`/`studio-pack`. The build scripts of §4 call it for every bundle.

```sh
export SOZZINI_LIBRARY_DB="$PIPELINE_OUT/library.db" SOZZINI_CHECK_SAMPLES=500
for f in dist-release/Socinus-Studio-$VERSION-*; do sh scripts/release/check-bundle.sh "$f"; done
```

- [ ] Every run ends without a finding (exit code 0).

## Release tests

One command runs every automated check of a release and prints one summary with the time of each step; the exit code is 1 when anything failed, and a release stops there. A cargo or vitest step that runs fewer tests than expected fails too (a name filter that stopped matching). Logs: `dist-release-tests/<stage>-<time>/` (outside `dist-release/`, which is uploaded). A bundle that passes stage `bundle` leaves `dist-release-tests/passed/<SHA-256>`; `scripts/release.mjs upload` refuses every `.dmg`, `.deb`, `.AppImage` and `.exe` without it.

```sh
npm run test:release source                 # = node scripts/release-tests.mjs source [--debug] [--no-perf]
node scripts/release/perf.mjs [--debug]     # the perf gate alone (see "Performance budgets")
npm run test:release bundle <.dmg|.app|.deb [.AppImage]|setup .exe>
npm run test:release ui [<debug binary>]
npm run test:release updater --release v$VERSION --remote
```

| Stage | Runs | Where it is called |
|---|---|---|
| `source` | `check-repo --all`; `tsc`; `vitest run`; tab drag and drop in the real frontend (`npm run e2e:dnd`: Vite + Playwright, headless WebKit with HTML5 and pointer drags, Chromium with pointer drags; needs `npx playwright install webkit chromium` once, `SOZZINI_RELEASE_NO_E2E=1` reports it as skipped); the Python probes compile; `cargo test --lib` (release profile; `--debug` for the debug profile) with the content package **required** (`SOZZINI_CONTENT_DIR`, default `content/`; `SOZZINI_RELEASE_REQUIRE_CONTENT=1` turns every "no content, skipped" of the release tests into a failure); the remaining timing assertions with the load-tolerant scale (`SOZZINI_TIMING_SCALE=4`); the perf gate (`scripts/release/perf.mjs`, see [Performance budgets](#performance-budgets); `--no-perf` leaves it out); the import matrix golden test with the private test documents (`SOZZINI_TESTFILES`; on a machine without them `SOZZINI_RELEASE_NO_PRIVATE_DOCS=1` reports the step as skipped) | preflight of `scripts/release.mjs` (every platform; refuses `SOZZINI_RELEASE_NO_PRIVATE_DOCS=1` without `--allow-no-private-docs`), §1; job `tests` of the GitHub release build |
| `bundle` | `smoke-macos.sh` / `smoke-linux.sh` (Docker) / `smoke-windows.sh` (on Windows: install, MCP, GUI) or `smoke-windows-wine.sh` (Docker + Wine, MCP only) with the release probes below, without `SOZZINI_CONTENT_DIR`/`SOZZINI_DATA_DIR`/`SOZZINI_SHOTS` from the shell (the bundle must find its own content); holds the app lock (`SOZZINI_APP_LOCK`) while the GUI runs | `build-macos.sh`, `build-linux.sh` and `build-windows.sh native` after each bundle and before it is published (also on the GitHub runners); the Windows setup built in the VM on the Mac (`upload` insists) |
| `ui` | builds a debug app (`tauri build --debug --no-bundle` with `SOZZINI_QA_BUILD=1`: the flows' test bridge) and runs the feature flows (`scripts/release/ui-flows.mjs`, flows in `scripts/release/flows/`) against it with the content package; on Linux without a display under `xvfb-run`; `--only <area>,…` runs some areas | `scripts/release.mjs mac` after the preflight, §1; job `tests` of the GitHub release build |
| `updater` | `scripts/release/verify-updater.mjs` (`--release v<version> [--remote]` or `--dir <release dir>`) | §8, before Marcin publishes |

What is checked:

- **Import into "My books" (issue #16, 0.3.1):** a document dropped from folders written decomposed (NFD) is found as approved in every spelling the UI or the OS hands back (NFC, other case on macOS/Windows, `./` and doubled separators, a linked folder, the canonical path), compiled with the reference editions of the content package into a book with exactly the expected linked passages, TOC, reverse index and full-text search; the second import (other spelling, or same bytes under another name) is a duplicate; after a restart or for files never chosen the answer is `[module:pick]` (`src-tauri/src/modules/tests_release.rs`). Every shelf format by file and clipboard (docx, odt, epub, pdf, html, md, txt). In the frontend: the shelf never replays the one-shot requests 0.3.1 saved in the workspace, each request runs once, `[module:pick]` opens the dialog at the file again, the duplicate message in DE/EN/PL, NFD names reach Rust unchanged; no panel saves a one-shot request or a file path in the workspace (`src/panels/mybooks/MyBooksPanel.test.tsx`, `src/app/sessionParams.release.test.tsx`).
- **Import matrix:** the real test documents (DOCX with and without styles, ODT, PDF, EPUB, HTML, Markdown, text, file and clipboard) against `src-tauri/src/modules/import_matrix.golden.json`: no false link, at least the recorded references, the same TOC, footnotes and title (as SHA-256; the documents are private). After a deliberate improvement: `IMPORT_MATRIX_DIR=<dirs> IMPORT_MATRIX_GOLDEN=<file> cargo test --lib write_import_matrix_golden -- --ignored`, review the diff.
- **Upgrade:** user.db files of the published 0.2.0 (schema 5), 0.3.1 (schema 13) and 0.5.0 (schema 25), with notes, highlights, bookmarks, documents and the rest of what users store (`src-tauri/src/user/fixtures/`; the first two captured with `scripts/release/capture-user-data.sh`, 0.5.0 built from the migration steps of its tag and invented rows), open with the current code: schema current, every row and link still there, the pre-migration snapshot named as `docs/UPDATER.md` §5 says. Add a fixture for every release that changes the schema.
- **Content package:** every database present and opening, the open data attached, the reference editions and the RNT 1630, at least 100 works, the build id of the key material equal to `content/manifest.json`; searches in a named range agree with the per-book distribution in five free editions and for Strong numbers; RNT hits are excerpts.
- **Frontend:** shortcuts without collisions per platform, menu ids ↔ actions ↔ texts, every error code users can see has DE/EN/PL text (a known-missing list may only shrink), the reference parser per UI language.
- **Bundle:** the MCP server of the built binary answers every tool with expected results (John 3:16 in LUT1912/BSB/PLBG, search, compare_editions, word_study G26/agape, original_text, cross_references, works, get_quote, dispute_dossier, catechism, list_works/authors, meaning search, the free RNT 1630, AI access off/on, `my_notes`/`my_highlights` on a 0.3.1 user.db, and every acting tool — highlights, notes, documents, bookmarks, verse lists, study, sermon, slide deck, memory verse, prayer, reading plan, PDF export — with "Allow changes"/"Allow controlling" on and off) and refuses invalid input of every tool with a readable tool error (`scripts/release/mcp_probe.py`); the GUI reaches a readable chapter; on macOS the bundle also starts on the data folder of 0.3.1 holding the saved shelf drop of issue #16: user.db upgraded with every row and the `-schema13` snapshot, no failed shelf command in the app log, the request gone from the saved workspace, nothing imported (`scripts/release/old_data_probe.py`; the published 0.3.1 fails these shelf checks with `books_create failed: [module:pick]` and the saved drop, besides the schema checks).
- **Feature flows (`ui`):** in the running debug app through the QA hook (scripts evaluated in the window, no synthetic desktop input; throw-away HOME on macOS/Linux — on macOS also for WebKit storage, the keychain and preferences (`CFFIXED_USER_HOME`, a keychain of the run's own) —, the debug build's own folders moved aside on Windows; the run waits for and holds the machine-wide app lock, `scripts/applock.mjs`), per area (`scripts/release/flows/<area>.mjs`, summary PASS/FAIL/SKIP per flow):
  - *import* (macOS: the QA hook drops and drags only there): a Finder drop becomes one book with linked references; in-app drags reach the page, other apps' drags the file-drop handler; the NFC spelling of the path is found, the second import is a duplicate. With the byte-exact path comparison of 0.3.1 put back, the NFC and duplicate checks fail.
  - *reader*: ⌘F/Ctrl+F finds a word, Enter goes to the next match, Escape closes; next/previous chapter move link group A, title and verses, Romans 8:28 shows, John 21 → Acts 1; the edition select shows John 3:16 in KJV and LUT1912 as the content package has it; parallel mode shows KJV and LUT1912 side by side and gets a BSB column from "+ Edition".
  - *grammar-filters*: in John 1 (KJV) the preset "Aorist participles" is added through the reader's grammar filter dialog; the legend count equals `grammar_chapter_hits`, KJV words carry the slot, the filter is in the panel parameters; the text form `[G2316]` adds a second filter in its own slot; "Next hit"/"Previous hit" move link group A through the hit verses; a legend toggle hides and shows the marks; the interlinear marks the original words; the command refuses the other testament, chapter 151 and an empty query.
  - *panels*: every panel of `src/panels/registry.tsx` opens next to a reader, shows content, no panel error notice, and no window error, failed IPC call or panic in the app log; the list in `flows/panels.mjs` equals the registry.
  - *search*: "begotten" in the KJV: hit count equals `search_bible`, rows with reference and text; clicking the first hit sets link group A and the reader shows the verse; "Rechtfertigung" has hits in the works.
  - *answer*: a question over the whole library shows at most three cited excerpts and no scope chip; "Ask this work" in the work reader scopes the answer panel to the work (chip with its title), a question there shows excerpts of that work only, "More excerpts" stays in it; the chip's × asks the whole library again; "Ask this author" on the author page and in the library's author heading scope it to the author, a filtered library offers "Ask these works"; unknown works and authors, more than 50 works, impossible years and unknown scope shapes are refused by `cited_answer`. No work text reaches the runner.
  - *echoes*: `work_echoes` for a paragraph of a cited answer returns at most 20 echoes per call (a larger limit is clamped) and 30 over all pages, never the same work (any language) or its author, excerpts of at most 300 characters and at most two per work; unknown paragraphs, a paragraph of another work, unknown scopes and selections over 2,000 characters are refused. The work reader's echo button in the margin opens the echoes panel (cards grouped by author, the source work named); "Timeline" splits them before / after the source year; an echo opens the other work at its paragraph in a work panel of its own while the source panel keeps its work; a note selection asks `text_echoes`. No work text reaches the runner.
  - *fingerprint*: `author_fingerprint` for Fausto Sozzini is bounded (66 books, 20 chapters, 50 passages) and has no text field; the author page shows the testament split, the first 15 passages with the counts of the command and one column per decade; a passage moves the link group and a reader shows it; a count lists the citing works (titles as `author_passage_works` returns them); "Compare with…" a second author shows the numbers of `author_compare` and one row per shared passage, and its × removes the comparison; unknown authors, an author compared with itself and passages outside the canon are refused. No work text reaches the runner.
  - *notes*: "New note" creates and opens a document; typed text is autosaved; Edit › Undo/Redo take the edit back and forth (store and editor); a new title is saved and listed.
  - *lists*: a verse list is created, gets John 3:16, is renamed and deleted through the panel's forms, checked against the store.
  - *topicpaths*: an own path (made through `topicpath_create`) is listed below the six curated ones; "John 3:16" typed in its add form is stored as a Bible station and shown; "Walk the path" shows station 1 of 2 (progress bar, question) and moves link group A to Romans 8:28, Next to John 3:16 with a reader open, Finish ends the walk; "Duplicate to edit" on the Trinity path stores a copy with origin `trinity`, its 30 passages and located work passages (references only); moving a station down and removing one both come back with Edit › Undo; the palette action "Add Current Location to Topic Path…" with a reader at Psalm 23 adds the chapter to the chosen path; SQL-like input, smuggled text fields, passages outside the canon, bad dossiers, missing notes, more than 200 stations, unknown paths and incomplete orders are refused and nothing is stored.
  - *marks*: "Add Bookmark" at John 3:16 stores it, says so, the bookmarks panel lists it and drops it when deleted; a yellow highlight colours the verse, is listed, and Edit › Undo removes it.
  - *slides*: "Present passage" at John 3:16-18 builds a deck; "Save" stores it; "Present" opens the presentation window (`slides:present-ready`) and the presenter view; "End" closes it.
  - *preaching*: in the German UI (expected texts per UI language): Tools › Preaching Log is empty on a fresh profile; an entry "Advent" (29.11.2026, Raków, "Röm 8; Joh 3,16") is listed with long references, date and place; a second entry on "Röm 8,28" shows the earlier-use hint before saving; search "Röm 8" lists both, "Gen 1" shows the no-hit text; an edited title and a deleted entry come back with Edit › Undo (list and store); a sermon on Röm 8 shows the hint under its chip; a deck (title, Röm 8,28, a work quote) presented for ~35 s real time and ended opens the session dialog (chapters from 00:00:00, the quote as "author, work", its text nowhere); the dialog saves title/place, both "Copy" buttons hand the shown text to the clipboard, "Save as verse list" makes the list and one Undo removes it.
  - *quiz*: a quiz made through `quiz_create` is listed; "Rom 8" in the generator (KJV, 8 drafts) stores drafts of the four generated kinds, each on a verse of Romans 8 with its KJV text and only the quiz fields; Present starts at the title, Next shows question 1 with a running countdown, Reveal shows the answer, +1 and the key 2 count points for both teams, → moves on, Scores toggles the board; deleting the quiz comes back with Edit › Undo; verse text under an unknown or no edition, smuggled fields, unknown kinds, more than 200 questions and generator requests for a work, a module, a manual kind, too many drafts or passages outside the canon are refused and nothing is stored.
  - *progress*: "Gen 1-3" and "Mark as read" store one reading of each chapter, the grid shows them with counts and aria labels and the Old Testament total says 3 of 929; a click on John 3 opens it in the reader; in marking mode a click on Genesis 1 makes it unread and Edit › Undo brings it back; ticking day 1 of "nt-90" with its chapters counts Matthew 1 and unticking removes it; with 10 seconds set, Psalm 117 open in the reader is marked automatically, once; reset asks first, empties the progress and Undo brings it back; chapters outside the canon, more than the Bible in one action, broken edition codes and time zones, smuggled fields and too many plan days are refused and nothing is stored.
  - *rntedition*: `rnt_edition_info` lists the 27 NT books, each within the 2,600-verse bound, and offers no whole-NT export; `rnt_edition_export` refuses the whole NT, OT books, a book named twice and unknown request fields (SQL, text), builds a valid John EPUB and only then refuses the made-up save ticket (nothing written), reports progress per chapter (John: 21) and while packing, and stops on `rnt_edition_cancel`; File › Export › RNT 1630 Reading Edition… opens the dialog with all books, John shows its verse count, Luke + John + Acts exceed the bound (explained, Save disabled), EPUB hides the PDF columns, the notes can go to footnotes, endnotes or be left out, Close closes it. The native save panel is not driven; no text of the edition reaches the runner.
  - *settings*: Deutsch/Polski/English in Settings switch `uiLang`, `<html lang>`, the dialog title, the reader's tab title and buttons.
  - *guard*: a 100-character quote of a protected work and three short quotes are copied whole, the RNT 1630 is unprotected; one export of whole blocks from 45 sections of one work hands out at most 40 sections and 30,000 characters, the rest is held back. No work text reaches the runner.
  - *mcp*: `mcp_probe.py` (every MCP tool, valid and invalid input, on a 0.3.1 user.db) against the debug binary; `open_in_app` shows Romans 8 in the running window; an `add_bookmark` of the AI appears in the bookmarks panel and Edit › Undo removes it.
  - *words*: the lexicon shows G26 as `lexicon_entry` has it, a definition link moves link group A, "Word study" opens it, G99999 has no entry; the word study's key figures and one bar per book match `word_study`, a book bar filters the concordance and its chip clears it, a concordance line moves the group, a section folds; the comparison of John 3:16 has the rows of `reader_compare`, the KJV text of `get_chapter`, marked differences, follows Rom 8:28, the difference report counts differing verses and refuses one edition twice, Psalm 119 is capped at 40 verses; bad testaments and verses outside the canon are refused.
  - *openviews*: the atlas lists the places of Matt 2:1 (`atlas_places_at`) with their map markers, a place shows its references, search finds Bible and Socinian places, the layer switches hide the markers; the synopsis selects the section of Matt 3:13 with marked differences, filters by text and Christology, switches to the Kings harmony; the topical index lists the topics of John 3:16 and the search hits of `nave_search`, a topic shows its groups and references; OT quotations in Matthew 2 show three columns and a verdict, the translations switch hides the verdict; a reference in each moves link group A; unknown harmonies, long searches and verses outside the canon are refused.
  - *library*: "All languages" counts every work of `list_works`, an author filter shows only that author's works, a card opens the work panel, a search without hits says so; the persons list is the history data, a person page shows dates, places and events, a work and a place (map with the people there) open from it, the timeline and map tabs list every event and place, an unknown person falls back to the list; the interpretation timeline of John 1:1 shows the bands of `verse_timeline`, a voice opens its work at the block, the timeline follows Rom 8:28; unknown works are refused.
  - *devotion*: "nt-90" is started (day 1 of 90), "Read" ticks day 1 and counts Matthew 1, Undo unticks it, the plan pauses, resumes, ends after asking and comes back with Undo; John 3:16 is added as a memory verse (an unrecognised passage is refused), practised by typing (all words right, suggested grade, summary), the grade and a removal come back with Undo; a prayer list gets a request with Phil 4:6 and a daily schedule (an unrecognised verse is refused), "Answered…" moves it to Answered, Undo reopens it, a deleted request comes back; the history panel returns to the oldest of three highlights (two marked undone) and redoes them, its area filter hides data steps; broken plan ids and days, long or chapter-wide memory passages, broken decks, empty prayer titles, unknown schedules and statuses and unknown history steps are refused and nothing is stored.
  - *documents*: the PDF panel asks for passages, keeps an unrecognised one a problem, typesets "John 3:16-18" in KJV, the comparison template with two editions and the word study of G26; the book builder makes a book with a heading and a passage block (an unrecognised passage is refused), previews it, a removed block and the deleted book (after asking) come back with Undo; the Bible study builder refuses an unrecognised passage, creates a study of John 3:16-18 with text, sections and questions, saves an added question and a new title, deletes after asking and Undo restores it; unknown templates, made-up save tickets, unknown books, spans over three chapters and unknown document kinds are refused. The native save panel is not driven.
  - *passage*: the passage guide of John 1:1 shows the free editions of `passage_text`, the original words and the Socinian passages of `guide_work_refs`, folds a section, opens the word study from an original word, switches to the chapter and opens the context rail; the context panel lists the passages, Racovian notes, catechism questions and dossiers of `context_for_verse`, loads more passages, opens a work and asks for a verse on a bare chapter; Instant Details shows a word clicked in the reader with the count of `instant_word`, the pin keeps it while another word is clicked, "Word study" opens it; the word list of John 1 matches `word_list`, "at most N×" keeps the rarest words of the chapter, an invalid filter is named, sorting by Strong number orders the rows, a lemma opens its word study, a custom range lists Rom 8; too many or unknown editions, negative offsets, unknown testaments and reversed or out-of-canon ranges are refused.
  - *textcrit*: the witness view follows link group A into John 3, lists and counts the differing verses of `witness_verses` and the Greek chapter of `witness_chapter`, "NA only" narrows the list, "Key passages" lists them all and one moves the group; the construction finder lists the Granville Sharp hits of `construction_run` with Tit 2:13, excludes and includes a hit, filters by group, runs on Titus only, a hit moves the group, "ἐγώ εἰμι" runs; OT books, unknown presets and text bases are refused.
  - *apologetics*: the objection trainer on the dossier John 1:1 offers one new card, a round reveals the answer, "Good" ends it with a summary and stores the card, Undo takes the grade back, "Both" offers two cards; the rebuttal builder recognises a verse list as chips (one removed), finds nothing in plain text, builds one entry per passage with the John 1:1 dossier, which opens, and saves the response as a note (removed again); the reference auditor checks pasted text: the count and the "Errors" filter match `audit_scan_text`, "All" lists every reference, one moves link group A, text without references says so; broken drill cards, wrong argument types, a path never chosen in the file picker (`[audit:pick]`) and unknown languages are refused.
  - *visual*: the share panel draws John 3:16 (KJV) as a card with its citation, then as a verse image with another template and format, another citation style changes the text, an unknown edition and a missing book are named (save and copy are not driven: save panel, clipboard); the explorer draws one mark per book of `explore_books` (a mark opens the book page), one row per work of `explore_intertext`, the strongest OT ↔ NT links and the verse pairs of `explore_pair_verses` (a verse moves the group), pairs that are not OT ↔ NT are refused; the shortcuts overview lists the menus and reader keys, "undo" finds Undo with the platform's keys, a filter without hits says so.
  - *session* (last): after a restart the workspace (a reader) is back, no panic, render error or failed shelf command in the app log of the whole run, the session files hold no dropped path; on macOS the book is still there, nothing was replayed, the old path asks to be chosen again.
- **Coverage gate** (`scripts/release/flows/coverage.test.mjs`, part of `vitest`, so of stage `source`): every panel id of the registry and every MCP tool (`ToolDef` in `src-tauri/src/mcp/tools.rs`, `write.rs`) is in the `covers` of a flow file; `mcp_probe.py` lists exactly the server's tools and calls each with a valid (`expect`) and an invalid (`refused`) input (`open_in_app` succeeds only in the ui flow `mcp`). It fails naming what is uncovered. Panels that only have the generic "opens without errors" flow are listed in `shallow` (`flows/panels.mjs`) and printed as a warning. Intentionally shallow, because their content comes only from files the user picks or from the clipboard, which the runners cannot drive (approved paths, `[module:pick]`; the content package has no commentary or dictionary modules; a clipboard book would change the shelf that *session* checks): `modules`, `commentary`, `dictionary`, `book`, `mybooks`. The *import* flow (macOS only) drops a book onto the shelf but asserts the import, not these panels.
- **Updater:** `latest.json` lists all four platforms, each URL is an asset of the release, each signature verifies with the minisign key of the previously published version and its trusted comment names the new version, the payloads match their signatures, `SHA256SUMS` covers every file.

Not automated (stays in §6 and `docs/QA-CHECKLIST.md`): installing on a fresh account per OS, Gatekeeper/SmartScreen, quick lookup, PDF and slide export on screen, the look of things.

### On GitHub (job `tests` of `.github/workflows/release.yml`)

Every release build runs stages `source` and `ui` on each OS of the build matrix (Windows x64 natively, Linux amd64 and arm64 on the runner with WebKitGTK and Xvfb, macOS Apple silicon and Intel), in parallel to the installer builds, with the content package and key material the build jobs fetch (`ci.mjs material`, `fetch-content`) and `SOZZINI_RELEASE_NO_PRIVATE_DOCS=1` (the import matrix documents are private; the matrix step shows as SKIP). Stage `source` runs with `--no-perf`; the perf gate is the next step of the job, on an otherwise idle runner (see [Performance budgets](#performance-budgets)). The job `release` needs `tests`: a red test or a budget over its limit means no draft (on macOS Intel the budgets are only reported, see [Performance budgets](#performance-budgets)). Material, content and `dist-release-tests/` are removed at the end of the job, the Rust cache is pruned and scanned for the material like the build caches; the only upload of the job is the perf report (artifact `perf-<runner>`: case names and timings, no content), which the cleanup job keeps (30 days) while it deletes the installers of the run. The public log shows only the names of failed checks, steps and tests (`ui-flows:`, `release-tests:`, `smoke:` lines, among them the `why:` facts of a failed flow check; failed cargo, vitest and e2e test names with the file position of a panic or tsc error code, `publicLines` in `release-tests.mjs`; messages and details stay in the log files on the runner); the run page summary lists every step and flow with its result. Added runtime: one job per runner of about 60–120 minutes on a cold tag run (release-profile Rust tests plus a debug build of the app; tag runs get no Rust cache, see `RELEASING.md`), parallel to the builds; the draft waits for the slowest (usually macOS Intel).

**What the runners cannot show.** The virtual machines of GitHub have no graphics card and may lack a video or audio encoder. Before the first flow with `needs: 'live'` the stage opens the Live Studio and reads its own verdict (`flows/live-support.mjs`): on a runner that lacks a part these flows are listed as SKIP with the missing parts, on any other machine they fail. Two smaller allowances hold on runners only: the split view may take one more frame than a single reader, and the import of a template file is left out when the runner's open panel selects no file (the log says so). So the Live Studio is proven by stage `ui` on the maintainer's Mac, which has to pass there in full before a release; if the summary of the Windows job lists the live flows as SKIP, the Live Studio on Windows is checked by hand (`docs/QA-CHECKLIST.md`).

### Dependency audit

Job `audit` of `.github/workflows/release.yml` (audit 2026-12 F12) checks the dependencies that ship for known vulnerabilities, in parallel to the builds; the job `release` needs it, so a finding means no draft:

- **Rust:** `cargo audit --file Cargo.lock` in `src-tauri/` with `cargo-audit` pinned (`cargo install cargo-audit --version … --locked`: the repository allows only GitHub-owned actions, so no installer action). It fails on every vulnerability advisory of the RustSec database; warnings (unmaintained, unsound, yanked) are shown but do not fail.
- **npm:** `npm audit --omit=dev --audit-level=high`: production dependencies only (the dev tools never reach the installers), failing at severity high or critical.

**Ignore list.** An advisory that does not apply (the vulnerable code is unreachable for us) goes into `src-tauri/.cargo/audit.toml` under `[advisories] ignore`, each id with a comment that says why it does not apply and when to drop it (a vitest wiring test, `scripts/release/audit.test.mjs`, requires the comment). Prefer updating the dependency; review the list at every release. npm has no ignore list: fix a finding with an update or an `overrides` entry in `package.json`.

Locally: `cargo install cargo-audit --locked`, then `cd src-tauri && cargo audit`, and `npm audit --omit=dev --audit-level=high`.

### Performance budgets

The D5 budgets (cold start, chapter switch, word study, search) and the other user paths with a budget are a gate of every release build, separate from the normal tests:

- **Cases.** Rust (`src-tauri/src/budget.rs`, with the content package): cold open of the content files (app start), the one open-data check, first chapter, chapter switch (three editions and Psalm 119), cross references of a verse (reader popover), a library paragraph opened by its block and paging through a commentary's sections, word study and word charts (G26/G2316, H430), Bible, Strong and works search; on a fixture without content: search over 20 imported books (`modules/tests_index.rs`). Frontend (vitest, tests named "stays fast …" that call `withinBudget` from `src/testing/budget.ts`): the reference parser on hostile long input, ten years of a reading plan. Without a content package the content cases skip themselves; the gate then requires only the fixture case, with `SOZZINI_RELEASE_REQUIRE_CONTENT=1` (CI) at least 25 Rust cases.
- **Measurement.** Each case runs one untimed warm-up, then N timed runs (5; 10 for chapter and section switches; 3 for some first-open cases and the reading plan); the **median** is compared with the limit, so one slow run does not count. A Rust case over its limit is measured again after a growing pause, up to 6 attempts; a real regression stays over in every attempt.
- **Limit = budget × scale.** Budgets are the constants in `budget::limits` (Rust) and the second argument of `withinBudget` (frontend), set for an M-series Mac with margin. The scale comes from `SOZZINI_TIMING_SCALE` (a number ≥ 1, else 1). The perf gate sets it per OS of the runner from `PERF_SCALES` in `scripts/release/perf.mjs` — **the one place for the factors**: Linux ×1.5, macOS ×1.5 (Apple silicon), macOS Intel ×2 (the `macos-15-intel` runners are much slower; report only, see below), Windows ×2. The normal test runs of `release-tests.mjs source` skip the budget tests (`--skip ::budget_`) and run every other timing assertion with the load-tolerant scale 4 (`LOAD_TOLERANT_SCALE`), so a busy machine fails no ordinary test; the gate stays stricter than that (a test checks it).
- **Report only on macOS Intel.** On the runners in `REPORT_ONLY` (`perf.mjs`; today `macos-x64`, owner decision 2026-12-18) the budgets are measured and reported but do not gate: they measured every case 4–6× slower than the Apple silicon runners and varied twofold between runs (chapter switch Psalm 119 89.7 ms, then 184.9 ms, with the chapter path unchanged). The budget tests run there with the scale `REPORT_ONLY_RUN_SCALE` (no median fails its test, so every case runs; Rust measures each case once, without the repeat attempts), and the report compares each median with the runner's own factor: cases over it are listed in the log as `perf: REPORTED, not gating: …`, in the summary as "over (reported)" and in the JSON under `overBudget`, with `"reportOnly": true`. A failed test or missing cases still fail the step there. macOS on Apple silicon, Windows and Linux gate as before. `--gate` makes a report-only runner gate (by hand).
- **Where it runs.** `node scripts/release/perf.mjs` runs `cargo test --lib --release ::budget_ -- --test-threads=1 --nocapture`, then the budget tests of vitest one file at a time. On GitHub it is the step "Performance budgets (perf gate)" of job `tests` on every runner (Windows x64, Linux amd64/arm64, macOS Apple silicon/Intel), after stage `source` (whose release-profile test binary it reuses) and before stage `ui`. Locally, `npm run test:release source` runs it as its last Rust step; `--debug` uses the debug profile, `--scale <x>` overrides the factor.

**Reading the report.** Every case prints `BUDGET|case|median ms|max ms|limit ms|runs|budget ms`. The gate collects these lines into `dist-perf/perf-report.json` (on GitHub `perf-report-<runner>.json` in the artifact `perf-<runner>` of the run) and a table in the run's summary page:

```json
{ "schema": 1, "ok": true, "os": "windows", "arch": "x64", "label": "Windows-x64", "profile": "release", "scale": 2,
  "commit": "…", "generatedAt": "…", "failures": [],
  "cases": [{ "name": "chapter switch KJV book 40", "source": "rust", "budgetMs": 50, "limitMs": 100,
              "medianMs": 6.1, "maxMs": 9.4, "runs": 10, "ok": true }] }
```

`ok` is false when a median is over its limit, a test of the gate failed, or fewer cases ran than expected (`failures` names each); on a report-only runner a median over its limit goes to `overBudget` and leaves `ok` alone. The column "Use" of the summary is median ÷ limit: a case that creeps towards 100 % over several releases is a regression in the making even while it passes. The public log shows only case names, numbers and failing test names; the full output stays in `dist-release-tests/perf-<time>/` on the runner.

**Changing a budget or a factor.** A budget is a product decision (D5 in `docs/FEATURES.md`); change the constant in `budget::limits` or the `withinBudget` call in the same commit as the reason, and mention it in the changelog. A new budgeted path: a Rust test named `budget_<path>` that calls `budget::check(case, limits::X, || measure(RUNS, …))` (skip when there is no content package, like the others), or a vitest test named "stays fast: …" using `withinBudget`; raise `MIN_RUST_CASES_WITH_CONTENT` in `perf.mjs` when you add Rust cases. Change a factor in `PERF_SCALES` only from the reports of a few release runs (download the `perf-*` artifacts and compare `medianMs` per OS), never to make one red run green: a case over its limit on one runner is first re-run, then investigated.

### Adding a flow for a new feature (contract)

Every feature that adds or changes a panel, an MCP tool or a user-visible flow comes with its flow in the same commit:

1. Pick the area file `scripts/release/flows/<area>.mjs` (or add one and list it in `flows/index.mjs` before `session.mjs`). A file exports `{ area, covers: { panels: [...], mcp: [...] }, shallow: [], flows: [{ name, platforms?, needs?, steps: [{ name, run(ctx) }] }] }`. A flow that works in the Live Studio carries `needs: 'live'` (next section).
2. Each step drives the window with ``await ctx.page(`…`)``: an async function body evaluated in the app, with the helpers of `flows/lib.mjs` (`qa()` = the test bridge `src/app/qa/bridge.ts`, compiled only into debug builds made with `SOZZINI_QA_BUILD=1` — stage `ui` sets it, `vite.config.ts` refuses it outside a debug build, `flows/qaBuild.test.mjs` proves release frontends have no bridge: `open`, `element`, `panels`, `run(action)`, `setPassage`, `notice`…; `invoke`, `waitFor`, `settle`, `click`, `key`, `setValue`, `enter`/`leave`, `resetLayout`, `logSeq`/`logErrors`). Drive it the way a user does (actions of menus and palette, the panel's own buttons and forms) and assert what the user sees (DOM) and what is stored (IPC). Do not count on the window having focus (a runner's window may have none, then `focus()`/`blur()` send no events): enter and leave fields with `enter`/`leave` where the app acts on focus, and never let the outcome hang on the system clipboard (stand in for `navigator.clipboard` and check what the app hands over). Return plain JSON; never return the text of a protected work (lengths and flags only).
3. Assert with `ctx.check('<what the user can rely on>', ok, detail, why)`. `detail` stays in the runner's log file; `why` (optional) holds facts without app text — booleans, counts, error names, tag names, which code path ran (`publicFacts` in `flows/lib.mjs` withholds anything else) — and is printed as `ui-flows:     why: …` under the failed check in the public log, so a CI failure explains itself. A step that throws fails its flow (the public log names how: a `waitFor` that timed out by its label, a page error by its type, `thrownFacts`); a step that opens app-wide UI (a dialog mounted outside the panels) closes it also when it fails, so the next flows start clean. Start from `resetLayout()` and leave the layout as you found it; clean up what you created.
4. Add the panel ids and MCP tools the flow exercises to `covers`; when a panel gets its first real flow, remove it from `SHALLOW` in `flows/panels.mjs`. A new panel goes into `ALL_PANELS` there. A new MCP tool also needs a valid and an invalid call in `mcp_probe.py` (and its name in `READ_TOOLS`/`WRITE_TOOLS`).
5. Run `npx vitest run scripts/release/flows` (gate) and `npm run test:release ui -- --only <area>` against a debug build; add the manual part to `docs/QA-CHECKLIST.md`.

## 6. Smoke test

On a fresh user account per OS (or a VM), with the downloaded file from step 8's draft if possible:

- [ ] Installs; the first-start confirmation works as the README describes (Gatekeeper "Open Anyway", SmartScreen "Run anyway").
- [ ] Opens at John 1 in the system language; reader, parallel with RNT 1630 and Nestle 1904, word study G26, passage guide John 1:1, search, a work, a dossier, the witness view.
- [ ] A study PDF and a slide deck export; quick lookup (⌥Space / Ctrl+Alt+Space) copies a verse with citation.
- [ ] Settings › About shows version `$VERSION` and the content build id from `content/manifest.json`.
- [ ] Quit and restart: windows and passages come back.

## 7. Release PR and tag

- [ ] Push `develop` (with `$BUILT` at its tip) and open the one release PR from `release/$VERSION`, never from `develop` (the repository deletes a PR's branch on merge); no other PRs are used (CLAUDE.md):
  ```sh
  git push origin develop
  git push origin develop:refs/heads/release/$VERSION
  gh pr create --repo mapodev/socinus-studio --base main --head release/$VERSION \
    --title "Release $VERSION" --body-file <notes>      # body: the CHANGELOG section
  ```
- [ ] **Marcin reviews and approves the PR** and merges it with a merge commit (not squash), so `main` keeps the history of `develop`.
- [ ] The merged tree equals the built commit, then tag:
  ```sh
  git fetch origin
  git diff --quiet $BUILT origin/main && echo "same tree as the build"
  git tag -a v$VERSION -m "Socinus Studio $VERSION" origin/main
  git push origin v$VERSION
  ```
  If the trees differ, the installers do not match the tag: rebuild from `origin/main`.

## 8. GitHub release

```sh
cd dist-release
shasum -a 256 Socinus-Studio-$VERSION-* > SHA256SUMS
cd ..
gh release create v$VERSION --repo mapodev/socinus-studio --draft \
  --title "Socinus Studio $VERSION" --notes-file <notes> dist-release/*
```

- Release notes: the CHANGELOG section of the version, a short install note per OS (Gatekeeper / SmartScreen / AppImage, copied from the README) and the line "Check downloads with `SHA256SUMS`". `node scripts/release.mjs upload` does the same upload when `docs/RELEASE-NOTES.md` exists.
- Each installer is about 1 GB (the encrypted content does not compress); GitHub allows up to 2 GiB per file.
- [ ] Download every file from the draft and check: `shasum -a 256 -c SHA256SUMS`.
- [ ] **Updater (since 0.3.0, `docs/UPDATER.md` §3):** the updater packages (`*.app.tar.gz`, setup `.exe`, `.AppImage`) and their `.sig` files are on the release; then `node scripts/release/make-latest-json.mjs` and upload `latest.json` **last** (`gh release upload v$VERSION <release dir>/latest.json --clobber`). Then `npm run test:release updater --release v$VERSION --remote` must pass. Installed copies only see the release once it is published **without** `--prerelease` (`releases/latest` skips drafts and pre-releases).
- With GitHub Actions (§4) the draft already holds every file including `latest.json`, and the release job has run `verify-updater.mjs` against the key of the previous tag. Replace its notes with the release notes, download and check as above, then `npm run test:release updater --release v$VERSION --remote` after publishing.
- [ ] **Marcin publishes the draft.**

## 9. After the release

- [ ] `CHANGELOG.md` on `develop` has an empty `## [Unreleased]` section on top.
- [ ] Websites and the Socinus Bible app pages link to the release (and to the README download section).
- [ ] Delete large local build output that is no longer needed (`dist-release/`, universal and cross target directories, Docker volumes `sozzini-target-*`).
