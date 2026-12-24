# Building the installers

Scripts in `scripts/release/` build test installers of the current checkout for macOS, Linux and
Windows, check every bundle and collect the files with `SHA256SUMS` outside the repo. They are the
build step of the release checklist (`docs/RELEASE.md` §4–§6); signing, notarisation, tag and upload
stay there and in `scripts/release.mjs`.

Releases are built only on GitHub's runners with the same scripts ([GitHub Actions](#github-actions-release-builds)
below; the steps of a release: [`RELEASING.md`](RELEASING.md)). Building installers on the Mac is for
emergencies only, when GitHub Actions cannot build.

| Script | Result |
|---|---|
| `build-macos.sh [aarch64\|x86_64]` | `.app` + `.dmg` for one architecture (default: the host's), ad-hoc signed, or Developer ID signed and notarised with the Apple variables below |
| `notarize-macos.sh` | sourced by `build-macos.sh`: decides ad-hoc vs. notarised from the environment (`apple_signing_mode`) and notarises + staples the `.dmg` (`notarize_and_staple`); tested by `notarize-macos.test.mjs` |
| `build-linux.sh [arm64\|amd64]` | `.AppImage` + `.deb`, built in Docker (`linux.Dockerfile`, official `rust:1-bookworm` image) |
| `build-windows.sh [gnu\|msvc\|native]` | NSIS setup `.exe` for x64, cross-built in Docker (`windows.Dockerfile`); `native` builds on Windows itself (CI runner) and runs the release tests natively |
| `check-bundle.sh <file>` | unpacks a `.app`/`.dmg`/`.deb`/`.AppImage`/`.exe` and runs `scripts/check-package.mjs` on the tree |
| `smoke-macos.sh <.app\|.dmg>` | launches the app with a throw-away `HOME` and waits until the first chapter is readable |
| `smoke-linux.sh <.deb> <.AppImage> [arch]` | installs the `.deb` in a clean Debian 12 container, MCP probe + GUI under Xvfb, MCP probe of the AppImage |
| `smoke-windows-wine.sh <setup.exe>` | unpacks the NSIS setup and runs `sozzini-studio.exe --mcp` under Wine 10 (linux/amd64 container); no GUI |
| `smoke-windows.sh <setup.exe>` | on Windows: installs the setup silently, MCP probes, GUI start up to the first readable chapter (WebView2) |
| `build-msix.sh` | on Windows, after `build-windows.sh native`: Store edition (`tauri build --no-bundle --features store`), layout like the NSIS install, `msix.mjs` + `build-msix.ps1`, package check, `smoke-msix.ps1`, publishes `Socinus-Studio-<version>-Windows-x64.msix` ([Microsoft Store package](#microsoft-store-package-msix)) |
| `msix.mjs` | writes `AppxManifest.xml` from `msix/AppxManifest.xml` with the package version `X.Y.Z.0`; `msix.test.mjs` keeps identity, binary, scheme, file type and images in step |
| `build-msix.ps1` | draws the tile and icon images from `src-tauri/icons/icon.png`, `makepri` (resources.pri), `makeappx pack` (Windows SDK); unsigned |
| `smoke-msix.ps1 <.msix>` | on a throw-away Windows machine: test-signed install, MCP and GUI through the alias `socinus-studio.exe`, user data and log in the package's private AppData, removal |
| `mcp_probe.py [launcher] <binary>` | runs `<binary> --mcp`: John 3:16 and a search in the works must come back |
| `unmount.sh` | sourced by the scripts that mount a `.dmg`: detaches it (waits while macOS still uses it, then forces) and deletes the work folder without changing the result of the check; a check that ended before its last line fails; tested by `unmount.test.mjs` |
| `common.sh` | shared preflight (versions, key material ↔ content, `Assets.car`), updater signing after the build (`updater_signing`, `sign_update`) and `publish` (copy + `SHA256SUMS`) |
| `make-latest-json.mjs` | writes `latest.json` (update manifest) from the signed updater packages in the release dir ([`UPDATER.md`](UPDATER.md) §3) |
| `ci-prepare.mjs` | on the Mac: uploads the content package to the private content repository, stores the key material as secret, starts the release workflow |
| `ci.mjs` | steps of the release workflow: plan, test version, key material, content download, cache pruning |
| `ci-needles.mjs` | the encrypted text samples and keys the package check uses on runners without `library.db` |
| `ci-assemble.sh` | release job: signs the updater packages, `SHA256SUMS`, `latest.json`, `verify-updater` |

## GitHub Actions (release builds)

`.github/workflows/release.yml` builds every installer of a release on GitHub's runners (free for
public repositories) and leaves them as a **draft** release. It never publishes; Marcin publishes the
draft. It starts only by hand (`workflow_dispatch`, normally through `ci-prepare.mjs`) or when a tag
`v*` is pushed – never on pull requests, whose code must not reach the release secrets.

| Job | Runner | Does |
|---|---|---|
| Plan | `ubuntu-24.04` | version, tag, content build id (`ci.mjs plan`); stops if the changelog has no section with a real date for the version, or if the release is already published |
| macOS-aarch64 | `macos-15` (Apple silicon) | `build-macos.sh aarch64` in three jobs: **Compile** (`build-macos`, `SOZZINI_MACOS_PHASE=compile`, `tauri build --no-bundle`; the job references no Apple secret, and every build script, proc macro and the frontend build run here) → **Sign** (`sign-macos`, `SOZZINI_MACOS_PHASE=sign`: the compiled binary, `npm ci --ignore-scripts`, `tauri bundle`, Developer ID signing in a temporary keychain with a non-exportable key, notarisation and stapling of `.app` and `.dmg`, updater `.app.tar.gz`; runs no build code and never starts the app) → **Verify** (`verify-macos`, `SOZZINI_MACOS_PHASE=verify`, no Apple secret: signature, stapled tickets and `spctl` of the signed files, package check, release tests `bundle` – MCP, GUI, data of 0.3.1) |
| macOS-x86_64 | `macos-15-intel` | the same natively on Intel |
| Windows-x64 | `windows-2025` | `build-windows.sh native` (MSVC, Strawberry Perl for the vendored OpenSSL), package check (7-Zip), `smoke-windows.sh`: silent install, MCP probes, GUI start with WebView2; unsigned as before. Then `build-msix.sh`: the Microsoft Store package of the Store edition, package check, `smoke-msix.ps1` (test-signed install, MCP, GUI, AppData virtualisation) |
| Linux-amd64, Linux-arm64 | `ubuntu-24.04`, `ubuntu-24.04-arm` | `build-linux.sh` in the Debian 12 container as on the Mac, natively on both architectures (so the x86_64 AppImage exists now), package check, `smoke-linux.sh` |
| Tests (5 jobs: Windows-x64, Linux-amd64, Linux-arm64, macOS-aarch64, macOS-x86_64) | the runner of the matrix row | release tests stage `source` (repository check, tsc, vitest with the flow coverage gate, tab drag and drop in Playwright WebKit/Chromium, every Rust test in the release profile with the content package; `SOZZINI_RELEASE_NO_PRIVATE_DOCS=1`) and stage `ui` (debug build of the app, feature flows through the QA hook; Linux on the runner with WebKitGTK and Xvfb); parallel to the builds, the draft needs all five green (`docs/RELEASE.md`, "Release tests") |
| Draft release | `ubuntu-24.04` | `ci-assemble.sh`: takes exactly the expected files of the five build jobs (any other file stops it), checks each job's `SHA256SUMS`, signs the updater packages with the minisign key, writes `SHA256SUMS` and `latest.json`, `verify-updater.mjs` against the key of the previous tag; replaces an earlier draft of the tag by a fresh one pointing at the built commit (`--prerelease` for test versions), uploads `latest.json` last, checks that it is still a draft, that name, size and SHA-256 of every asset match and that `releases/latest` is unchanged |
| Mac App Store (3 jobs, only with the App Store secrets) | `ubuntu-24.04`, `macos-15` | `appstore-plan` (the secrets present? yes/no only; a half-set is an error) → `appstore-compile` (no Apple secret: `build-appstore.sh` phase `compile`, universal binary with `--features store`, ad-hoc sandboxed `.app`, package check, start in the App Sandbox, `smoke-appstore.sh`) → `appstore-sign` (no build code: `tauri bundle` of that binary, Apple Distribution signature with the profile's entitlements, `.pkg` signed with the Mac Installer Distribution identity, `altool --validate-app`, upload in release runs). The draft does not wait for them ([`STORES.md`](STORES.md)) |
| Delete build artifacts | `ubuntu-24.04` | once the draft exists and no job failed or was cancelled: deletes the run's artifacts (compiled macOS binaries, signed and checked installers between the jobs). After a failed or cancelled job they stay for one day at most, so that a re-run of the failed jobs reuses them ([`RELEASING.md`](RELEASING.md) §4) |

**Versions.** A tag push builds exactly the tag, which must equal `package.json`. A manual run builds
`package.json`'s version, or a test version `X.Y.Z-ci.N` / `X.Y.Z-rc.N` where `X.Y.Z` is
`package.json`'s version or its next patch, minor or major (`0.4.1-ci.1` for 0.4.0), which the run
stamps into the five version files on the runner only (`ci.mjs version`). Test builds are signed with
the real updater key; the bound keeps them close to the real line (`X.Y.Z-ci.N` sorts below the
`X.Y.Z` it tests, and drafts or pre-releases are never `releases/latest`). A regular version that
`package.json` does not declare cannot be built.

**Secrets** live in the environment `release` (Settings › Environments), which only `main`, branches
`release/*` and tags `v*` may use. A run on `develop` or a feature branch stops in every job: push
`release/X.Y.Z` first and start the test build there (`--ref release/X.Y.Z`):

| Secret | What | Set by |
|---|---|---|
| `SOZZINI_KEY_MATERIAL` | `material.generated.rs`, base64; must belong to the content build id | `ci-prepare.mjs` (each new pack) |
| `SOZZINI_CONTENT_TOKEN` | fine-grained token, `Contents: read` on `mapodev/socinus-studio-content` only | Marcin (expires, renew yearly) |
| `APPLE_DEVID_P12_BASE64`, `APPLE_DEVID_P12_PASSWORD` | Developer ID Application certificate with key (`~/.config/socinus-studio/devid/devid.p12`) | once (`gh secret set --env release`) |
| `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`, `APPLE_API_KEY_P8_BASE64` | App Store Connect API key for `notarytool`, and for validating and uploading the Mac App Store package (role App Manager or Admin) | once |
| `APPLE_APPSTORE_P12_BASE64`, `APPLE_APPSTORE_P12_PASSWORD` | one `.p12` with both App Store identities: Apple Distribution and Mac Installer Distribution, with their keys | owner, once a year ([`STORES.md`](STORES.md#owner-steps-in-order)); optional: without them the App Store jobs are skipped |
| `APPLE_APPSTORE_PROFILE_BASE64` | Mac App Store Connect provisioning profile for `de.mapodev.socinusstudio` | owner, with the certificate |
| `TAURI_UPDATER_KEY`, `TAURI_UPDATER_KEY_PASSWORD` | minisign updater key (`~/.config/socinus-studio/updater.key`, [`UPDATER.md`](UPDATER.md) §2) | once |

The variable `SOZZINI_CONTENT_BUILD_ID` names the content package a tag push builds with.

Who sees what: the build, sign, verify and tests jobs get the key material and the content token. Only the
sign jobs (`sign-macos`, `appstore-sign`) get the Apple credentials – the `.p12` only while it is imported into a temporary
keychain with a random password, the `.p8` only during the signing step – and they run no build code:
code of a dependency runs in the compile, verify and tests jobs (starting the app), and none of
them references an Apple secret. Only the release job gets the updater
key, and it runs no build code (`npm ci --ignore-scripts`, then the Tauri CLI signs). The plan job has
no secrets. `ci.mjs material` masks every byte array of the material in the log, and the MCP probes
print only check names, never tool output (`mcp_probe.py` when `GITHUB_ACTIONS=true`).

**Content.** The encrypted package never enters this public repository. `ci-prepare.mjs` uploads it to
the release `content-<build id>` of the private repository `mapodev/socinus-studio-content` (files of
1.5 GiB and more in parts), with `manifest.json`, `content-assets.json` and the needles file. Each
build job downloads it with the read token (`ci.mjs fetch-content`), checks every SHA-256 against
`manifest.json` and the `FILE_HASHES` of the key material and refuses another build id. After the
build, material, needles and `content/` are deleted.

**Package check without plaintext.** Runners have no `library.db` and do not build `key-probe`. The
package check reads its text samples and the content keys from `check-needles.bin`, which
`ci-prepare.mjs` writes on the Mac (300 samples from `library.db`, the keys from `key-probe`) and
encrypts with AES-256-GCM under a key derived from the key material ([`ci-needles.mjs`](../scripts/release/ci-needles.mjs)).
Findings name a sample by number, never by its text: workflow logs are public.

**Caches.** npm (`~/.npm`) and Cargo (registry and the target dir). Before the target dir is cached,
`ci.mjs prune-cache` deletes this crate's build output (the key material is compiled into it), the
bundles and the copied `content/`, then scans every remaining file for the build id and the five key
arrays of the material (before the material is deleted) and refuses to cache anything that still
contains one. A run restores only caches of its own ref and of the default branch, so a tag run
starts cold (about 90 minutes instead of 60). Artifacts between the jobs live one day at most; the
last job deletes them in any case.

**LTO.** The runs use thin LTO by default (input `lto`): the macOS runners have 7 GB of memory, and
the Linux and Windows releases have been built with thin LTO in Docker since 0.3.0.

**Run a release build** (after `npm run pack`, from the checkout whose branch the runners shall build):

```sh
node scripts/release/ci-prepare.mjs                          # release: package.json version, source tests first
node scripts/release/ci-prepare.mjs --version 1.0.1-rc.1 --ref release/1.0.1 --skip-source-tests   # test build
gh run watch <run id> --repo mapodev/socinus-studio
```

`ci-prepare.mjs` checks the package, runs the release tests stage `source` (private test documents,
stays on the Mac), writes the needles (builds `key-probe` through `bin/slot.sh` unless `--key-probe`
names one built with the same material), uploads, sets the secret and the variable and starts the
workflow on the current branch (`--ref`, `--no-dispatch`, `--dry-run`). The tag push after the release
PR then needs no further step: the variable still names the package.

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
- Debug builds are kept small on purpose (a debug target dir was ~12 GB, now far less). The lib crate
  is `rlib` only (`[lib] crate-type` in `src-tauri/Cargo.toml`): this is a desktop-only app, the
  binary links the rlib, and the mobile template's `staticlib`/`cdylib` each wrote a ~1.8 GB archive
  (twice) for nothing. If a mobile target is ever added, put `staticlib`/`cdylib` back. Dev profile:
  `debug = "line-tables-only"` (panics and backtraces keep file:line, no variable debuginfo) and
  `debug = false` for dependencies. `[profile.release]` is untouched.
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

`.AppImage`, `.exe` and `.msix` are unpacked in a small Debian container (`squashfs-tools`, `p7zip-full`; on the Windows runner with the local 7-Zip);
the `.dmg` is mounted read-only, the `.deb` is unpacked with `ar` + `tar`. Symlinks are not
followed (the `.dmg` links to `/Applications`).

## Microsoft Store package (MSIX)

The Microsoft Store gets its own **edition** of the same code: `tauri build --features store` (Cargo
feature `store` in `src-tauri/Cargo.toml`). It registers no updater plugin, `update_check` never
sends a request, the start check is off, and `update_mode` answers `store`, so Help › Check for
Updates… and Settings › Updates say in DE/EN/PL that the Microsoft Store updates it. Everything else is
the website build: the frontend is the same bundle, it asks Rust which edition it runs in (one switch,
the two halves cannot disagree). The start log line names the edition (`…, Microsoft Store edition`);
`build-msix.sh` refuses a binary without it.

**Package.** `build-msix.sh` runs on the Windows runner right after the NSIS setup (same job, same
target dir: only the app crate is compiled again). Layout as the NSIS setup installs it:
`sozzini-studio.exe`, `WebView2Loader.dll` when the build has one, `content\`. `msix.mjs` writes
`AppxManifest.xml` from [`scripts/release/msix/AppxManifest.xml`](../scripts/release/msix/AppxManifest.xml):

| Field | Value |
|---|---|
| Identity Name / Publisher | `MarcinPoholski.SocinusStudio` / `CN=B3CB66F4-DE51-4C05-B849-76384185BB1E` (Partner Center, product `9NQPBBV17BPN`; PFN `MarcinPoholski.SocinusStudio_j0kd9vr0jm1yw`) |
| PublisherDisplayName, DisplayName | `Marcin Poholski`, `Socinus Studio` |
| Version | `X.Y.Z.0` from the app version; a test version `X.Y.Z-ci.N` gives `X.Y.Z.0` too (never submitted). The Store reserves the fourth part (0) and refuses a first part of 0, so 0.x packages install and pass WACK but Partner Center does not take them |
| Device family | `Windows.Desktop`, MinVersion `10.0.17763.0` (1809), MaxVersionTested `10.0.26100.0` |
| Application | `sozzini-studio.exe`, `Windows.FullTrustApplication`; capabilities `runFullTrust` and the device capabilities `webcam` and `microphone` (Live Studio; [`STORES.md`](STORES.md#microsoft-store-edition)) |
| Extensions | `socinusstudio://` (protocol) and `.sstudy` (file type), both passing `"%1"` like the NSIS registration; alias `socinus-studio.exe` |
| Images | `build-msix.ps1` draws them from `src-tauri/icons/icon.png`: Square44x44Logo (scales and target sizes 16–256, plated, unplated, light unplated), Square150x150Logo, Wide310x150Logo, SmallTile, LargeTile, StoreLogo (scales 100–400); `makepri` indexes them into `resources.pri` |

The package stays **unsigned**: Partner Center re-signs every MSIX with a Microsoft certificate.
`check-bundle.sh` unpacks it (a zip) for the package check; the release tests (stage bundle,
`smoke-msix.ps1`) sign a copy with a throw-away self-signed certificate whose subject is the
publisher, trust it in `LocalMachine\TrustedPeople`, install it, run the MCP probe and the GUI start
twice through the alias (with `SOZZINI_BUDGET`, up to `chapter-ready`), check the edition in the log
and where the data went, then remove package, certificate and trust. The release job attaches the
`.msix` to the draft ([`RELEASING.md`](RELEASING.md#8-microsoft-store-marcin) §8: why there and not as an
artifact, and the submission steps).

**On a Windows test machine** (by hand; never with the real certificate store of someone's PC
without asking):

```powershell
$pub = 'CN=B3CB66F4-DE51-4C05-B849-76384185BB1E'
$cert = New-SelfSignedCertificate -Type Custom -Subject $pub -KeyUsage DigitalSignature -CertStoreLocation Cert:\CurrentUser\My `
  -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3', '2.5.29.19={text}')
Copy-Item Socinus-Studio-X.Y.Z-Windows-x64.msix test.msix
& "${env:ProgramFiles(x86)}\Windows Kits\10\bin\10.0.19041.0\x64\signtool.exe" sign /fd SHA256 /sha1 $cert.Thumbprint test.msix
Export-Certificate -Cert $cert -FilePath test.cer; Import-Certificate -FilePath test.cer -CertStoreLocation Cert:\LocalMachine\TrustedPeople  # admin
Add-AppxPackage test.msix        # remove: Remove-AppxPackage (Get-AppxPackage MarcinPoholski.SocinusStudio).PackageFullName
& "${env:ProgramFiles(x86)}\Windows Kits\10\App Certification Kit\appcert.exe" test -appxpackagepath <unsigned .msix> -reportoutputpath wack.xml  # admin
```

WACK 10.0.19041 on Windows 10 22H2 (0.5.0-ci.7, 2026-12-19, without the three tests that start the
app): overall PASS. The one failure is the optional test "Blocked executables": it flags the
`CreateProcessW`/`ShellExecuteW` imports of the program (Rust's process API, opening links and files) and
byte patterns such as `cmd` or `reg` inside the encrypted content and `open.sqlite`. It only matters for
Windows in S mode and does not block a Store submission.

**Data under MSIX.** The Store edition runs as a packaged full-trust app, so Windows virtualises
`AppData` (Windows 10 1903 and later): files and folders it **creates** there (user.db, logs, the
WebView2 profile, caches) land in `%LOCALAPPDATA%\Packages\MarcinPoholski.SocinusStudio_j0kd9vr0jm1yw\LocalCache\{Roaming,Local}\de.mapodev.socinusstudio`
and the app sees them at the usual paths; uninstalling the Store app deletes them. Files that
**already exist** in the real AppData are read and changed in place: a user who had the website
build installed keeps their data in the Store edition (the same `user.db`), and should not run both
editions. A test start of the Store edition on a machine with website-build data therefore changes that
data. Everything outside AppData is not virtualised: the sync file, the Markdown mirror and backup
folders the user picks (Documents, OneDrive, iCloud Drive, a USB disk) work as before, and the sync
passphrase stays in the Windows Credential Manager.

The package has no WebView2 bootstrapper (the NSIS setup downloads one when needed): it relies on the
WebView2 runtime that Windows 11 and current Windows 10 ship.

Known limits of the packaged app (not yet handled): Settings › AI access shows and "Add to Claude
Desktop" writes the program path inside `C:\Program Files\WindowsApps\…`, which changes with every
Store update (the stable command is the alias `socinus-studio.exe --mcp`), and if Claude Desktop's
configuration file does not exist yet, the new file lands in the package's private AppData where
Claude Desktop does not see it.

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
   default `true`; entitlements from `src-tauri/Entitlements.plist` (`bundle.macOS.entitlements`):
   only `com.apple.security.device.camera` and `com.apple.security.device.audio-input` for the
   Live Studio (`docs/livestream/PLAN.md` §7) — WKWebView itself needs none, and the `--pdf-text`
   reader is the same binary; the usage texts are in `src-tauri/Info.plist`), submits the `.app` to Apple's notary service, waits and staples the ticket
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
