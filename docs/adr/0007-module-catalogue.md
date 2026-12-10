# ADR 0007 — Module catalogue: the second network exception, only on the user's click

- Status: accepted (2026-12-10)
- Decision by: owner (scope of 0.4.0, V040-IDEEN §6, 2026-12-09/10: "offline first; a second, user-initiated network exception"), design by the catalogue agent
- Code: `src-tauri/src/modules/catalog/` (`mod.rs` catalogue, cache, download; `net.rs` allow-list and HTTP; `sources.rs` index parsers and licence filter; `snapshot.json`; `tests.rs`), `src-tauri/src/commands/catalog.rs`, `src-tauri/src/modules/import.rs` (`relabel`), `scripts/catalog/` (snapshot script, pins), `src/ipc/catalog.ts`, `src/panels/modules/CatalogTab.tsx`, `src/panels/modules/catalog.ts`

## Context

Users coming from theWord, e-Sword or Xiphos expect to install free Bibles and commentaries from inside the program. Studio already imports SWORD, USFM, MyBible and other formats from files (`modules::import`), but the user had to find the files. The app is offline-first: until 0.3.x its only network connection is the updater (`docs/UPDATER.md`).

## Decision

- **Sources.** CrossWire's SWORD main repository (`https://www.crosswire.org/ftpmirror/pub/sword/raw/mods.d.tar.gz`, modules as `…/packages/rawzip/<Name>.zip`) and eBible.org (`https://ebible.org/Scriptures/translations.csv`, translations as `…/Scriptures/<id>_usfm.zip`). Both publish a licence or copyright statement per module. MyBible is left out: its catalogues state no licence per module.
- **Only free modules.** Offered are modules whose source names public domain, CC0, CC BY, CC BY-SA, GPL or GFDL (`sources::free_license`; anything with NC, ND, "copyrighted", "permission granted to CrossWire" or "see README" is skipped). eBible.org's index names no licence for copyrighted translations (only a copyright line), so from eBible only rows marked public domain, redistributable and downloadable are offered. SWORD modules with a `CipherKey` (locked), and modules the SWORD reader cannot import (lexicons, general books, other versifications than KJV, LZSS compression) are not listed. Snapshot of 2026-12-10: 113 CrossWire + 117 eBible entries (206 Bibles, 24 commentaries).
- **Network only on click.** Opening the catalogue reads the bundled snapshot or the last refresh (`catalog_list`, no network). Only "Update list" (`catalog_refresh`) and "Download" (`catalog_download`) connect, and only those two commands exist for it. Nothing runs on start, on a timer or in the background. One network operation at a time.
- **Rust only, strict allow-list.** The web view gets no network access: the CSP stays `'self'` + IPC and no capability is added (tested in `commands/catalog.rs`). Rust fetches with its own `reqwest` client: HTTPS only, exact hosts `www.crosswire.org` and `ebible.org` (no subdomains, default port, no user info), redirects not followed by the client but checked hop by hop against the same list (at most 5), 15 s connect / 30 s read / 15 min total timeout, 8 MB per index, 256 MB per module. No cookie store, no referrer, user agent `SocinusStudio/<version>`; nothing else is sent. The UI sends a catalogue id only; Rust looks it up in the current catalogue and builds the URL from a fixed template and a name checked against `[A-Za-z0-9_-]{1,64}`.
- **Downloads go through the normal import.** The file lands in `modules/download-<token>.part/` (removed afterwards; `ModuleStore::cleanup` removes leftovers on the next start), must start as a ZIP, and is staged by `import::stage` with its limits (2 GiB source, 5,000 members, 4 GiB unpacked, 1:400 ratio per member, `enclosed_name` paths, no symlinks, no encrypted members). Only items of the expected format (`sword` or `usfm`) are kept; eBible archives also carry a copyright page, keys and a style sheet, which are dropped (`import::relabel`). The UI installs the staged items with `modules_commit` like a manual import, so indexing, linking and undo work the same.
- **Origin and licence stay with the module.** A catalogue module's source name is `<host> · <name>` (`crosswire.org · KJV`), and its licence text starts with the catalogue licence and source, followed by the source's copyright notes and the module's own licence text. Module Manager shows a "From the catalogue" badge; Settings › About lists the licence with the other modules.
- **Offline snapshot.** `src-tauri/src/modules/catalog/snapshot.json` (~140 KB, compiled into the binary) is built by `node scripts/catalog/snapshot.mjs` from the two upstream index files, pinned by SHA-256 in `scripts/catalog/pins.json`; the script stops when upstream changed unless run with `--pin`. The conversion is the app's own parser (`studio-pack catalog-snapshot`), and a test checks that the snapshot names the pinned hashes. The UI shows the date of the list ("shipped with the app, as of …" or "updated on …"); refreshing needs a click. A refresh that fails for one source keeps that source's previous entries. The cache `modules/catalog.json` is re-checked when read (known source, plain name, free licence).
- **Content protection is unaffected.** Catalogue modules are user modules like any import: unencrypted, outside the content packages, never mixed into protected exports. Nothing in `guard/` changes.

## Rejected

- *Fetching from the web view* (`fetch` with a widened CSP): any script in the web view could then reach these hosts; the updater's rule (Rust only) applies.
- *Automatic refresh on opening the catalogue*: contradicts "network only on click"; the snapshot makes the list useful offline.
- *eBible.org licences from each translation's `copr.htm`*: one request per translation (~1,300) for every refresh, and the licence would have to be read from HTML. Possible later as part of the snapshot script.
- *eBible's SWORD packages*: the SWORD reader supports only KJV versification; USFM imports with any versification.
- *Verifying downloads by checksum*: neither source publishes checksums for its packages; HTTPS, the size cap and the import's own checks apply.

## Open

- SWORD lexicons (RawLD/zLD) and general books (RawGenBook) are not importable yet; with them the catalogue could offer Strong's dictionaries, Easton, Nave and others.
- 144 free CrossWire modules are not listed because the importer cannot read them (other versifications such as NRSV, German, Luther, Vulgate; lexicons; general books; LZSS). Supporting more versifications in the SWORD reader would unlock most Bibles among them.
