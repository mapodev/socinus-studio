# Building the installers

Scripts in `scripts/release/` build test installers of the current checkout for macOS, Linux and
Windows, check every bundle and collect the files with `SHA256SUMS` outside the repo. They are the
build step of the release checklist (`docs/RELEASE.md` §4–§6); signing, notarisation, tag and upload
stay there and in `scripts/release.mjs`.

| Script | Result |
|---|---|
| `build-macos.sh [aarch64\|x86_64]` | `.app` + `.dmg` for one architecture (default: the host's), ad-hoc signed, or Developer ID signed and notarised with the Apple variables below |
| `notarize-macos.sh` | sourced by `build-macos.sh`: decides ad-hoc vs. notarised from the environment (`apple_signing_mode`) and notarises + staples the `.dmg` (`notarize_and_staple`); tested by `notarize-macos.test.mjs` |
| `build-linux.sh [arm64\|amd64]` | `.AppImage` + `.deb`, built in Docker (`linux.Dockerfile`, official `rust:1-bookworm` image) |
| `build-windows.sh [gnu\|msvc]` | NSIS setup `.exe` for x64, cross-built in Docker (`windows.Dockerfile`) |
| `check-bundle.sh <file>` | unpacks a `.app`/`.dmg`/`.deb`/`.AppImage`/`.exe` and runs `scripts/check-package.mjs` on the tree |
| `smoke-macos.sh <.app\|.dmg>` | launches the app with a throw-away `HOME` and waits until the first chapter is readable |
| `smoke-linux.sh <.deb> <.AppImage> [arch]` | installs the `.deb` in a clean Debian 12 container, MCP probe + GUI under Xvfb, MCP probe of the AppImage |
| `smoke-windows-wine.sh <setup.exe>` | unpacks the NSIS setup and runs `sozzini-studio.exe --mcp` under Wine 10 (linux/amd64 container); no GUI |
| `mcp_probe.py [launcher] <binary>` | runs `<binary> --mcp`: John 3:16 and a search in the works must come back |
| `common.sh` | shared preflight (versions, key material ↔ content, `Assets.car`), updater signing after the build (`updater_signing`, `sign_update`) and `publish` (copy + `SHA256SUMS`) |
| `make-latest-json.mjs` | writes `latest.json` (update manifest) from the signed updater packages in the release dir ([`UPDATER.md`](UPDATER.md) §3) |

## Prerequisites

- `content/` holds the encrypted package (`npm run pack …`, or an APFS clone of another checkout's
  `content/`: `cp -c <main>/content/* content/`) and `src-tauri/src/keys/material.generated.rs` is
  the material of **that** pack run. The preflight compares `BUILD_ID` with `content/manifest.json`
  `buildId` and stops on a mismatch (the app would start but open no content).
- `SOZZINI_LIBRARY_DB`: the plaintext `library.db` of the pipeline (`$PIPELINE_OUT/library.db`); the
  package check takes its text samples from it. Default: the socinus-bible release-1.0.8 worktree.
- Docker Desktop running (Linux and Windows). Rust and Node on the host (macOS build, package check).
- Disk: each installer is ~1 GB (the encrypted content does not compress). Use a separate target
  dir and turn off incremental caches: `CARGO_TARGET_DIR=<dir> CARGO_INCREMENTAL=0`. The Linux and
  Windows scripts put their target dirs below it (`linux-<arch>`, `windows-<abi>`), so one `rm -rf`
  frees everything after a build. Docker images: Linux ~3.4 GB, Windows ~4.8 GB.
- Output: `SOZZINI_RELEASE_DIR` (default `~/Projekte/sozzini-studio-release/<version>/`).
- Updater key (releases): `~/.config/socinus-studio/updater.key` + `.password`, or
  `TAURI_SIGNING_PRIVATE_KEY(_PATH)` / `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (files mode `600`). The
  scripts remove these variables before the build – neither Tauri, `build.rs` nor the Docker
  containers see the key – and sign afterwards on the host (`tauri signer sign --app-version`), then
  publish the updater package and its `.sig` (macOS `…-macOS-<arch>.app.tar.gz`, the Windows setup
  `.exe`, the `.AppImage`); without a key they warn and skip them. Afterwards
  `node scripts/release/make-latest-json.mjs` writes `latest.json` ([`UPDATER.md`](UPDATER.md)).

```sh
export CARGO_TARGET_DIR=~/Projekte/sozzini-studio-targets/release CARGO_INCREMENTAL=0
sh scripts/release/build-macos.sh
PATH=/opt/homebrew/opt/rustup/bin:$PATH sh scripts/release/build-macos.sh x86_64   # Intel Macs, see below
sh scripts/release/smoke-macos.sh ~/Projekte/sozzini-studio-release/0.1.0/Socinus-Studio-0.1.0-macOS-aarch64.dmg
sh scripts/release/build-linux.sh arm64
BUNDLES=deb sh scripts/release/build-linux.sh amd64   # AppImage needs native x86_64, see below
sh scripts/release/build-windows.sh gnu
sh scripts/release/smoke-linux.sh <deb> <AppImage> arm64
sh scripts/release/smoke-windows-wine.sh <setup.exe>
```

## Status per OS (v0.1.0 preview, 2026-12-07)

| OS | Artifact | Built | Package check | Smoke test |
|---|---|---|---|---|
| macOS 26, Apple silicon | `.dmg` (aarch64) | yes, ad-hoc signed | clean (`.app` and mounted `.dmg`) | from the mounted `.dmg`: MCP probe OK, GUI `chapter-ready` |
| Linux arm64 | `.AppImage` + `.deb` | yes (Docker, native) | clean (both unpacked) | Debian 12 container: `.deb` MCP + GUI under Xvfb OK, AppImage MCP OK |
| Linux x86_64 | `.deb` only | yes (Docker, amd64 emulated via Rosetta, ~16 min compile) | clean | Debian 12 amd64 container (emulated): `.deb` MCP + GUI under Xvfb OK |
| Windows x64 | NSIS `-setup.exe` | yes, **mingw-w64 (gnu)**, unsigned | clean (unpacked with 7-Zip) | Wine 10: exe starts, finds `content/` next to itself, MCP probe OK; GUI not tested (WebView2 does not run under Wine, no Windows machine) |

**x86_64 AppImage missing:** under amd64 emulation linuxdeploy cannot start its
`linuxdeploy-plugin-appimage` ("Exec format error": AppImages carry magic bytes `AI\x02` in the ELF
header padding, which the binfmt entry of Docker Desktop's x86_64 emulation does not accept). Build it
on a native x86_64 Linux machine or VM with `sh scripts/release/build-linux.sh amd64`; on Apple
silicon use `BUNDLES=deb sh scripts/release/build-linux.sh amd64`.

**macOS Intel (since v0.2.0):** a separate `Socinus-Studio-<version>-macOS-x86_64.dmg`, cross-compiled
on Apple silicon with `build-macos.sh x86_64`. Homebrew's Rust has no `x86_64-apple-darwin` standard
library, so install the keg-only rustup once (`brew install rustup`, then with
`/opt/homebrew/opt/rustup/bin` first in `PATH`: `rustup toolchain install <same version as
Homebrew rustc> --target x86_64-apple-darwin` and `rustup default <version>`). The smoke test runs
the Intel build under Rosetta. A separate file instead of a universal app keeps each download
~950 MB (the content package dominates; the binary is small).

Not built: macOS universal, Windows ARM64, Authenticode-signed builds (no certificate). Notarised
macOS builds: see "macOS: signing, notarisation, Gatekeeper" below.

## Windows cross-build: what works and what does not

- **msvc (`cargo-xwin`) fails**: `openssl-src` (vendored OpenSSL for SQLCipher) configures
  `VC-WIN64A`, which refuses a non-Windows Perl ("This perl implementation doesn't produce Windows
  like paths") and would then need `nmake`. Ways out: build on Windows (VS Build Tools + Strawberry
  Perl), or point `OPENSSL_DIR` at a prebuilt static OpenSSL for x64-windows-static, or switch
  SQLCipher to SQLite3 Multiple Ciphers (no OpenSSL; PLAN §9 fallback).
- **gnu (mingw-w64) works**: OpenSSL `mingw64`, SQLCipher, Tauri and WebView2 (the Rust
  `webview2-com` loader, no `WebView2Loader.dll`) all cross-compile. Two shims in the image:
  - tauri-cli on a Linux host probes for `ayatana-appindicator` (tray-icon feature) even for a
    Windows target and panics without it → `TAURI_LINUX_AYATANA_APPINDICATOR=1` plus a stub
    pkg-config file (nothing links against it);
  - Debian 12 ships NSIS 3.08, Tauri's installer script includes `Win/RestartManager.nsh`
    (NSIS ≥ 3.09) → that one header is added from the NSIS sources, pinned by SHA-256.
- The gnu build differs from an msvc build in the C runtime (msvcrt via mingw) and links
  `libgcc`/`winpthread` statically; it has **not been started on Windows yet**. Before a public
  release: install it on Windows 10/11 x64, check first start (SmartScreen "More info › Run
  anyway"), WebView2 present/bootstrapped, content opens, quick lookup hotkey, file association
  `.sstudy`, uninstall.
- NSIS compression (LZMA) of ~1 GB encrypted content takes several minutes and saves nothing.

## Pitfalls found while building 0.1.0

- **Tauri bundled the build tools.** Without `required-features`, `key-probe` (prints the content
  keys) and `studio-pack` ended up in `Contents/MacOS/`. Fixed with the `tools` feature (above).
- **Symlinked launch path → no content.** On macOS Tauri refuses an executable path that contains a
  symlink (`tauri-utils` `StartingBinary`, without the `process-relaunch-dangerous-allow-symlink-macos`
  feature); `resource_dir()` then fails and the app shows "content package not found". Seen when the
  `.dmg` was mounted below `$TMPDIR` (`/var` → `/private/var`). Normal installs
  (`/Applications`, `/Volumes/…`) are not affected; a user who starts the app through a symlinked
  folder would be. `smoke-macos.sh` mounts at a physical path. Worth a fallback in
  `content::locate_content_dir` (e.g. `current_exe()` canonicalised → `../Resources/content`, as the
  MCP server already does) before 1.0.
- **`check-package.mjs` followed symlinks** (the `.dmg` links to `/Applications`) and scanned the whole
  system; it now uses `lstat`.
- **Recompiles in Docker:** changing the image or its environment invalidates the build-script
  fingerprints; expect 4–10 min per Windows/Linux rebuild even with a warm target dir.

## Content: bundled

PLAN §8 ships the content **with** the program (encrypted). PLAN §9 adds separate content downloads
per release, but that needs the signed updater and a downloader (docs/UPDATER.md §4), which do not
exist yet. Until then every installer bundles `content/` as Tauri resource
(`bundle.resources` → `<resources>/content/`), and the app finds it through
`content::locate_content_dir`: `SOZZINI_CONTENT_DIR`, then the bundle's resource directory. No
manual placement is needed. Consequences: installers are ~1 GB; program and content always match
(the binary carries the key material of exactly this package).

## What every bundle is checked for

`check-bundle.sh` fails on any of:
- plaintext samples of the works, the secret `y` or any file key `K_f` (raw or hex) in any file,
  unencrypted SQLite files (`scripts/check-package.mjs`, run on the **unpacked** tree – inside a
  compressed `.dmg`/`.AppImage`/`.deb`/`.exe` nothing could be found);
- no `*.szdb` at all (content missing);
- a Rust source file (`material.generated.rs`), `library.db`/`bible.db`;
- the build tools `key-probe` or `studio-pack`.

The last check exists because Tauri bundles **every binary target it finds built**, and `key-probe`
prints the content keys. Both tools therefore need the Cargo feature `tools`
(`required-features = ["tools"]` in `src-tauri/Cargo.toml`); `npm run pack` and
`scripts/check-package.mjs` pass `--features tools`, a plain `tauri build` never builds them, and
`build-macos.sh` deletes stale tool binaries from the target dir before bundling.

`.AppImage` and `.exe` are unpacked in a small Debian container (`squashfs-tools`, `p7zip-full`);
the `.dmg` is mounted read-only, the `.deb` is unpacked with `ar` + `tar`. Symlinks are not
followed (the `.dmg` links to `/Applications`).

## macOS: signing, notarisation, Gatekeeper, icon

Release builds are Developer ID signed and notarised when these variables are set (the names Tauri's
bundler reads itself; nothing of them is stored in the repo):

| Variable | Value |
|---|---|
| `APPLE_SIGNING_IDENTITY` | `Developer ID Application: <name> (<team id>)`, in the login keychain (`security find-identity -v -p codesigning`) |
| `APPLE_API_KEY` | key id of the App Store Connect API key (Users and Access › Integrations › Team Keys) |
| `APPLE_API_ISSUER` | issuer id shown above that key list |
| `APPLE_API_KEY_PATH` | path of the downloaded `AuthKey_<key id>.p8` (keep it outside the repo, mode `600`) |

```sh
export APPLE_SIGNING_IDENTITY="Developer ID Application: <name> (<team id>)" \
  APPLE_API_KEY=<key id> APPLE_API_ISSUER=<issuer id> APPLE_API_KEY_PATH=~/.appstoreconnect/private_keys/AuthKey_<key id>.p8
sh scripts/release/build-macos.sh aarch64
PATH=/opt/homebrew/opt/rustup/bin:$PATH sh scripts/release/build-macos.sh x86_64
```

Per architecture `build-macos.sh` then does, and stops on the first failure:

1. Tauri signs the binary and the `.app` with the hardened runtime (`bundle.macOS.hardenedRuntime`,
   default `true`; no entitlements file: WKWebView needs none, and the `--pdf-text` reader is the
   same binary), submits the `.app` to Apple's notary service, waits and staples the ticket
   (tauri-bundler `macos/app.rs`, before the `.dmg` is made). The `.dmg` is signed with the same
   identity.
2. The script checks the `runtime` flag (`codesign -dv`), `xcrun stapler validate` and
   `spctl -a -vv` (`source=Notarized Developer ID`) on the `.app`.
3. It notarises the `.dmg` (`xcrun notarytool submit … --wait`; anything but `Accepted` prints the
   notary log and stops), staples it, and checks `xcrun stapler validate` and
   `spctl -a -t open --context context:primary-signature -vv`.
4. Only then are the `.dmg` and the updater tarball published; the tarball packs the stapled `.app`.

`APPLE_SIGNING_IDENTITY` without all three `APPLE_API_*` variables (or with an unreadable key file)
stops the build, so a release can never be signed but not notarised. Without
`APPLE_SIGNING_IDENTITY` (or with `-`) the build is ad-hoc signed as before; the script then removes
the `APPLE_API_*` variables from Tauri's environment, because Tauri would otherwise try to notarise
the ad-hoc bundle. `APPLE_ID`/`APPLE_PASSWORD`/`APPLE_TEAM_ID` are always removed (API key only).
`node scripts/release.mjs mac` requires all four variables and runs `build-macos.sh` for both
architectures into `dist-release/`. Each notarisation takes a few minutes (~1 GB upload per file).

- Without a "Developer ID Application" certificate the app is **ad-hoc signed**
  (`signingIdentity: "-"`) and not notarised. `codesign --verify --deep --strict` passes, the app
  runs on the build machine. A copy **downloaded** from the internet carries the quarantine flag and
  Gatekeeper refuses it ("cannot be opened because the developer cannot be verified" / "damaged").
  Testers open it once with right-click › Open, or System Settings › Privacy & Security › "Open
  Anyway", or remove the flag: `xattr -dr com.apple.quarantine "/Applications/Socinus Studio.app"`.
- macOS 26 icon: `src-tauri/icons/Assets.car` (from `scripts/build-macos-icon.sh`) is copied to
  `Contents/Resources/Assets.car` and `CFBundleIconName = AppIcon` is merged from
  `src-tauri/Info.plist`; `build-macos.sh` checks both.
- `CI=true` is set for the bundler so `bundle_dmg.sh` skips its Finder AppleScript (window layout of
  the `.dmg`); the `.dmg` then opens with the default Finder layout.
- Without an argument the host architecture is built; `x86_64` cross-builds for Intel Macs and
  needs the `x86_64-apple-darwin` standard library from rustup (Homebrew's Rust has none). The
  script checks the binary architecture with `lipo`.

## Smoke test (macOS)

`smoke-macos.sh` starts `Contents/MacOS/sozzini-studio` (from the `.app` or the mounted `.dmg`) with
`HOME` pointing to a temporary folder, so `user.db`, sessions and settings are throw-away, and with
`SOZZINI_BUDGET=1 SOZZINI_BUDGET_EXIT=1`. The app prints its startup stages
(`src-tauri/src/commands/perf.rs`); `chapter-ready` comes from the reader once verses from
`bible.szdb` are on screen, so it proves that the content package opened with the compiled key
material. The app then quits by itself; no input is sent. A running release instance blocks the
test (single-instance plugin), the script refuses to start then.
