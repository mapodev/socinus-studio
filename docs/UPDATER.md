# Signed updater

Since 0.3.0 Socinus Studio updates itself from the GitHub releases of `mapodev/socinus-studio`
(V030-PLAN §14; owner decision of 2026-12-08: "automatic updating via GitHub shall and may happen").
This was the app's first network exception; since 0.4.0 the module catalogue is the second
(§6, ADR 0007). Everything else stays offline. Installations of 0.2.0
and older have no updater: those users install 0.3.0 by hand once. The Microsoft Store edition
(Cargo feature `store`, [`BUILD-INSTALLERS.md`](BUILD-INSTALLERS.md#microsoft-store-package-msix)) has
no updater at all: it never asks GitHub, and its Check for Updates… and Settings › Updates say that the
Microsoft Store updates it.

## 1. What the app does

- **Check:** at most once a day, about 8 s after the start of the main window, if Settings › About ›
  Updates › "Check for updates automatically" is on (default on; the switch is undoable like every
  setting). "Check for Updates…" in the app menu (macOS) or the Help menu (Windows, Linux) and
  "Check Now" in the settings check at once. The quiet check never shows errors (offline is normal).
- **Request:** one HTTPS GET of
  `https://github.com/mapodev/socinus-studio/releases/latest/download/latest.json`
  (`plugins.updater.endpoints` in `src-tauri/tauri.conf.json`). The URL carries neither version nor
  platform; the request shows GitHub only what every web request shows (IP address, user agent
  `tauri-plugin-updater/<plugin version>`) – no ids, no usage data. The installed version is compared
  locally. GitHub redirects release downloads to its asset host (`*.githubusercontent.com`).
- **Dialog:** new version, current version, release date, release notes (the CHANGELOG section),
  "Install and Restart" / "Later" / "Skip This Version". A skipped version is not offered again by
  the automatic check (a manual check still shows it); a newer version is. Nothing is downloaded or
  installed before the user clicks "Install and Restart". While the Live Studio streams or records,
  the dialog asks first (`docs/livestream/RECORDING.md`, "Failures").
- **Install:** Rust downloads the package (progress in the dialog; 30 s connect timeout and 60 s
  read timeout – no total limit, a package is ~1 GB), verifies its minisign signature against the
  public key compiled into the binary and that the signature names the announced version
  (`requireSignedVersion`). Then it asks every workspace window to write pending edits
  (`update-flush` → editors' autosave flush, layout and link-group saves) and waits until each has
  confirmed with `update_flushed` after its saves finished (at most 5 s; a closed window is not
  waited for), saves the windows and installs. A second "Install" while one runs is refused. macOS
  and Linux (AppImage) then restart through the normal exit path; on Windows the NSIS installer
  (passive mode) ends the app and starts the new version.
- **Memory:** the plugin keeps the whole package in RAM while downloading, verifying and installing
  (no streaming to disk) – about 1 GB as long as the content ships in every package (§4). Machines
  with little free memory may swap during an update.
- **Notice instead of install:** `.deb` installs and debug builds cannot be replaced in place; they
  get the same dialog with "Open Download Page"
  (`https://github.com/mapodev/socinus-studio/releases/latest`). A release without a package for the
  platform (e.g. no x86_64 AppImage) also falls back to the notice.

Code: `src-tauri/src/commands/updates.rs` (commands `update_check`, `update_download`,
`update_install`, `update_flushed`, `update_restart`, `update_open_page`; mode rules, URL check, timeouts, flush wait
and install guard with tests), `src/ipc/updates.ts`, `src/app/updates/` (flow, dialog, settings
section, version/skip rules with tests), `trackSave`/`settleSaves` in `src/app/autosave.ts`.

### Network allow-list and CSP (PLAN §4.3 no. 4)
- The web view never contacts the network: the CSP (`app.security.csp`) stays at `'self'` + IPC, and
  no capability grants `updater:*` (a test in `updates.rs` checks `capabilities/default.json`). The
  updater plugin is driven only by the Rust commands above.
- Rust fetches only the configured endpoint and package URLs that start with
  `https://github.com/mapodev/socinus-studio/releases/download/` (`allowed_download`, tested); the
  plugin refuses plain HTTP. A manifest pointing anywhere else is rejected before any download.

## 2. Keys (maintainer only)

| What | Where |
|---|---|
| Private key (minisign, password-protected) | `~/.config/socinus-studio/updater.key` (folder `700`, file `600`), on the release Mac only |
| Its password | `~/.config/socinus-studio/updater.key.password` (`600`) |
| Public key | `~/.config/socinus-studio/updater.key.pub` and `plugins.updater.pubkey` in `src-tauri/tauri.conf.json` (committed) |

Key id of the current pair: **`77FAB38024C94BC6`** (generated 2026-12-08 with
`npx tauri signer generate -w ~/.config/socinus-studio/updater.key`).

- **Losing the private key or its password breaks updates for good:** every installed copy only
  accepts packages signed with this key. A new key means a new public key in the next build, and
  every user has to install that build by hand. Back up both files offline (e.g. an encrypted USB
  stick or the password manager), never in the repo, a cloud folder or a Docker image.
- The key is separate from the Apple Developer ID / notarisation credentials and from the content
  key material (`src-tauri/src/keys/`); none replaces another.
- **The build never sees the key.** `scripts/release/common.sh` (`updater_signing`) removes every
  `TAURI_SIGNING_*` variable from the environment before the build (Tauri CLI, `build.rs`, Docker
  containers get none) and only remembers where the key is: `TAURI_SIGNING_PRIVATE_KEY` (content),
  `TAURI_SIGNING_PRIVATE_KEY_PATH` or the default file above; password from
  `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` or `<key>.password`. Key and password files must have mode
  `600`, otherwise the script stops. After the build and the package check, `sign_update` signs each
  updater package on the Mac with
  `npx tauri signer sign -f <key> --app-version <version> <package>` (key and password reach only
  that process) and stops unless the `.sig` carries `version:<version>` in its signed trusted comment.
- `bundle.createUpdaterArtifacts` stays off in `tauri.conf.json`: Tauri does not sign during the
  build, so builds without the key (`npm run tauri build`, `scripts/release.mjs`) work unchanged. The
  macOS package (`.app.tar.gz`) is packed by `build-macos.sh` itself (`tar` with the `.app` as the one
  top folder, no AppleDouble files).
- **Signatures must name the version:** the app sets `requireSignedVersion`, so a package whose
  signature lacks `version:` or names another version than `latest.json` is refused (protects against
  a manifest that pairs a new version number with an old package). Sign by hand only with
  `--app-version`; `make-latest-json.mjs` refuses unbound signatures.
- Without a key the build scripts warn and publish **no** updater packages (fine for test
  installers, never for a release).

## 3. Release steps

1. Build every installer with the key available (`docs/BUILD-INSTALLERS.md`). Besides the installers
   the release dir then holds the updater packages under stable names, each with its `.sig`:

   | `latest.json` key | Package | Built by |
   |---|---|---|
   | `darwin-aarch64` | `Socinus-Studio-<v>-macOS-aarch64.app.tar.gz` | `build-macos.sh` |
   | `darwin-x86_64` | `Socinus-Studio-<v>-macOS-x86_64.app.tar.gz` | `build-macos.sh x86_64` |
   | `windows-x86_64` | `Socinus-Studio-<v>-Windows-x64-setup.exe` (the installer itself) | `build-windows.sh gnu` |
   | `linux-aarch64` | `Socinus-Studio-<v>-Linux-aarch64.AppImage` (the AppImage itself) | `build-linux.sh arm64` |
   | `linux-x86_64` (optional) | `Socinus-Studio-<v>-Linux-x86_64.AppImage` | `build-linux.sh amd64` on native x86_64 Linux |

   The universal build of `node scripts/release.mjs mac` does not produce these names; use
   `build-macos.sh` per architecture for updater releases.
2. Write the manifest: `node scripts/release/make-latest-json.mjs` (options `--dir`, `--notes-file`;
   notes default to the `CHANGELOG.md` section of the version). It stops if a required platform is
   missing or its signature is not bound to the version (`--allow-missing` for test releases) and
   writes `<release dir>/latest.json`.
3. Upload all artifacts and `.sig` files to the release, **`latest.json` last** (`gh release upload
   v<v> latest.json --clobber`), so no client sees a manifest whose packages are not there yet.
4. The release must be **published and not marked as pre-release**: `releases/latest/download/…`
   resolves to the newest full release only. A draft or pre-release is invisible to the updater.

## 4. Content packages (later)
The content key material is compiled into each binary and every `*.szdb` carries the build id, so
program and content update together: for now every update package bundles `content/` (~1 GB per
download). PLAN §9 asks for separate encrypted content downloads per release (smaller program
updates): ship `content/*.szdb` as their own files, list them with size and SHA-256
(`keys::expected_hashes()` exists) in an extra section of `latest.json`, download them next to the
app before installing the program update, verify the hash, then swap program and content in one step.
Unchanged content files can be skipped only if the content key derivation stays stable across those
releases (`npm run pack -- --reuse`).

## 5. Before shipping
- Test the whole chain on a fresh account per OS: install version N, publish N+1 (a test release
  with its own `latest.json` is enough, e.g. via a temporary endpoint override), update, check that
  the snapshot in `user-backups/` was written and the user data opened unchanged. Its name
  (`user/safety.rs`): `user-<unix ms>-schema<old schema>.db` when the update migrates `user.db`
  (0.3.1 → 0.4.0: `…-schema13.db`), else `user-<unix ms>-before-<new version>.db`. The release tests
  check this naming on the data of every published version (`user/tests_release_upgrade.rs`).
- Going back: an older version refuses a `user.db` with a newer schema. The way back is the newest
  `…-schema<N>.db`, which 1.0.0 and later never clear away. Versions up to 0.5.0 do not know that
  rule and take a snapshot at every failed start, so after about seven starts the one they could
  read is gone: copy `user-backups/` to another place **before** installing an older version.
- macOS: the replaced `.app` keeps working although it is only ad-hoc signed (the package is
  downloaded by the app, not by a browser, so it carries no quarantine flag) – confirm on a clean Mac.
- Windows: the passive NSIS update keeps the user data (`%APPDATA%\de.mapodev.socinusstudio`).

## 6. The second exception: module catalogue (0.4.0)

Module Manager › Catalogue (ADR 0007, `src-tauri/src/modules/catalog/`) lists free Bibles and
commentaries of CrossWire and eBible.org from a snapshot bundled with the app. It connects only when
the user clicks "Update list" or "Download" – never on start, on a timer or in the background.

| | Updater (§1) | Module catalogue |
|---|---|---|
| Hosts | `github.com` (+ GitHub's asset host after its redirect) | exactly `www.crosswire.org`, `ebible.org` |
| When | daily check (switchable) or "Check for Updates…" | only on "Update list" / "Download" |
| Who fetches | Rust (updater plugin) | Rust (`catalog::net::Http`, reqwest) |
| Redirects | followed by the plugin | not followed by the client; every hop checked against the allow-list, at most 5 |
| Limits | 30 s connect, 60 s read | 15 s connect, 30 s read, 15 min total; 8 MB per index, 256 MB per module, unpacked at most 16 × the download (64 MiB–1 GiB) |
| Sent | GET without ids | GET without ids, no cookies, no referrer, user agent `SocinusStudio/<version>` |
| Checked | minisign signature | free licence, ZIP, the import's archive limits, expected format |

The web view still has no network access: the CSP stays `'self'` + IPC, no capability is added
(tested in `commands/catalog.rs`). The UI sends only a catalogue id; Rust builds and checks the URL.

**Proxies.** Updater and catalogue both use the system proxy settings (reqwest feature
`system-proxy`, also `HTTPS_PROXY`/`ALL_PROXY`), so they work in networks that require a proxy. A
configured proxy sees which host is contacted (`github.com`, `www.crosswire.org`, `ebible.org`) and
when, but not the path or the content: HTTPS runs end to end through the proxy (`CONNECT`), and
the certificate is checked against the real host. The allow-list applies to the target host, not
to the proxy.

