# Release checklist

How a version of Socinus Studio is released, written for **v0.3.0**, a public preview. There is no CI (PLAN §1): every step runs on the maintainer's machines, and nothing is published without Marcin's approval. Version semantics: PLAN §1a.

Placeholders used below:

| Placeholder | Meaning |
|---|---|
| `$PIPELINE_OUT` | `pipeline/out` of a socinus-bible checkout (plaintext source databases; never copied into this repo) |
| `$WEBSITE` | checkout of the website repository with the Bible reader data (`bibles.szdb`) |
| `$SOURCE_TEXTS` | output folder of `scripts/source-texts/build.py` (Greek and Hebrew editions) |
| `$SOCINUS_BIBLE` | socinus-bible checkout with `apps/mobile/src/dossiers` (`dossiers.szdb`) |
| `$VERSION` | `0.3.0` |

## 0. Decisions before the first release

These are open for v0.2.0 and block the steps named in brackets.

- [ ] **Repository visibility** [§7]: `mapodev/socinus-studio` is private. Release assets of a private repository cannot be downloaded by the public. Either make the repository public with this release (the "Go" of PLAN §8: then switch `LICENSING.md` from "draft" to final and set `license = "AGPL-3.0-or-later"` in `src-tauri/Cargo.toml`), or publish the installers somewhere else.
- [ ] **Key material** [§2]: `--reuse` keeps the current key material; `scripts/release.mjs` refuses reused material, and PLAN §4.2 asks for fresh material per release. Decide: fresh material (drop `--reuse`, ~same command) or reuse for this preview.
- [ ] **Signing** [§3]: ad-hoc signed and not notarised macOS build, unsigned Windows installer (users confirm the first start, see README), or Developer ID + notarisation (`node scripts/release.mjs mac`, needs `APPLE_SIGNING_IDENTITY` and the App Store Connect API key in `APPLE_API_KEY`, `APPLE_API_ISSUER`, `APPLE_API_KEY_PATH`, see `docs/BUILD-INSTALLERS.md`) and an Authenticode certificate.
- [ ] **Platforms** [§3]: proposal for 0.2.0: macOS universal, Windows x64, Linux x64 (AppImage + deb). ARM64 for Windows and Linux later.
- [ ] **`main` branch** [§6]: `origin` has no `main` yet (checked 2026-12-07; the default branch is `develop`). Proposal: create it once at the root commit so that the release PR shows all of 0.2.0: `git push origin f18a081:refs/heads/main`.

## 1. Freeze and check `develop`

- [ ] All feature work for the release is merged into `develop` (one squashed commit per feature); no agent worktree still holds release work.
- [ ] Clean tree on `develop`: `git status --short` prints nothing.
- [ ] Checks green (CLAUDE.md):
  ```sh
  npx tsc -p tsconfig.json --noEmit
  npx vitest run
  (cd src-tauri && CARGO_INCREMENTAL=0 cargo test --lib)
  node scripts/check-repo.mjs --all
  ```
- [ ] `npm run budget` within the D5 budgets (cold start ≤ 1.5 s, chapter switch ≤ 50 ms, word study ≤ 300 ms).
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

For v0.3.0 all five say `0.3.0` (bumped on 2026-12-09). For later versions:

```sh
npm version $VERSION --no-git-tag-version          # package.json + package-lock.json
# then edit src-tauri/tauri.conf.json and src-tauri/Cargo.toml by hand
grep -n '"version"' package.json src-tauri/tauri.conf.json; grep -n '^version' src-tauri/Cargo.toml
```

- [ ] `CHANGELOG.md`: the section of `$VERSION` carries the release date (`## [X.Y.Z] – YYYY-MM-DD`) with an empty `## [Unreleased]` above it. The app shows this file under Help › What's New.
- [ ] Commit on `develop`: `chore(release): 0.3.0`. Note its hash as `$BUILT` — every installer is built from exactly this commit.

## 3. Content packages

The installers bundle `content/` (`bundle.resources` in `tauri.conf.json`), about 0.9 GB. Build the packages on the release machine from the same `$BUILT` checkout:

```sh
npm run pack -- --from "$PIPELINE_OUT" --reuse \
  --website "$WEBSITE" \
  --source-texts "$SOURCE_TEXTS" \
  --dossiers "$SOCINUS_BIBLE" \
  --open-data "$OPEN_DATA"
```

- Without `--reuse` the packer writes fresh key material (`src-tauri/src/keys/material.generated.rs`) — see decision §0. Packages and binary must come from the same material: after a fresh pack, rebuild every installer.
- `--source-texts` needs `$SOURCE_TEXTS` from `python3 -I scripts/source-texts/build.py --cache <cache> --out <dir> --download` (pinned sources, SHA-256 checked).
- Optional `--lexicon-overlay <dir>` adds DE/PL lexicon corrections (`<table>.tsv`).
- The packer always splits `bible.szdb` and writes the unencrypted open data package `open.sqlite` (ADR 0006; checked against `scripts/open-data/schema.json` and sealed with its SHA-256 in `bible.szdb`): STEPBible words (`src_word`), the English half of `strong` and `morph_code`, TSK cross references (`xref`) and a `license` table. `--open-data "$OPEN_DATA"` (or `SOZZINI_OPEN_DATA`) adds the full lexica Abbott-Smith, LSJ and BDB; build `$OPEN_DATA` with `python3 -I scripts/open-data/build.py --cache <cache> --out <dir> --download` (sources pinned by URL and SHA-256 in `scripts/open-data/manifest.json`; never commit the downloads). Into the same `$OPEN_DATA` write the pre-Nicene citations: `python3 -I scripts/open-data/fathers.py --cache <cache> --out "$OPEN_DATA" --download` (Ante-Nicene Fathers TEI and KJV pinned in `scripts/open-data/fathers-manifest.json`, work rules and dates in `fathers-works.tsv`; it stops on any work without a rule). Their table `father_cite` is part of the allow-list `scripts/open-data/schema.json`.
- [ ] The packer lists every package with ✓: `bible`, `open`, `library`, `lxx_grc`, `lxx_en`, `semantic`, `studio`, `bibles`, `dossiers`, and for `open` the lexicon rows (`abbott-smith`, `lsj`, `bdb`, `bdb-oshb`) and `pre-Nicene citations` (about 640). A missing optional package (`bibles`, `dossiers`) means the README promises too much: stop.
- [ ] `content/manifest.json` has the new `buildId` and a SHA-256 per file.
- [ ] Never commit `content/` or the key material (the pre-commit hook blocks it).

## 4. Build per OS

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

## 6. Smoke test

On a fresh user account per OS (or a VM), with the downloaded file from step 8's draft if possible:

- [ ] Installs; the first-start confirmation works as the README describes (Gatekeeper "Open Anyway", SmartScreen "Run anyway").
- [ ] Opens at John 1 in the system language; reader, parallel with RNT 1630 and Nestle 1904, word study G26, passage guide John 1:1, search, a work, a dossier, the witness view.
- [ ] A study PDF and a slide deck export; quick lookup (⌥Space / Ctrl+Alt+Space) copies a verse with citation.
- [ ] Settings › About shows version `0.3.0` and the content build id from `content/manifest.json`.
- [ ] Quit and restart: windows and passages come back.

## 7. Release PR and tag

- [ ] Push `develop` (with `$BUILT` at its tip) and open the one release PR; no other PRs are used (CLAUDE.md):
  ```sh
  git push origin develop
  gh pr create --repo mapodev/socinus-studio --base main --head develop \
    --title "Release 0.3.0" --body-file <notes>      # body: the CHANGELOG section of 0.3.0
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
gh release create v$VERSION --repo mapodev/socinus-studio --draft --prerelease \
  --title "Socinus Studio $VERSION (preview)" --notes-file <notes> dist-release/*
```

- Release notes: the CHANGELOG section of the version, a short install note per OS (Gatekeeper / SmartScreen / AppImage, copied from the README) and the line "Check downloads with `SHA256SUMS`". `node scripts/release.mjs upload` does the same upload when `docs/RELEASE-NOTES.md` exists (it does not add `--prerelease`).
- Each installer is about 1 GB (the encrypted content does not compress); GitHub allows up to 2 GiB per file.
- [ ] Download every file from the draft and check: `shasum -a 256 -c SHA256SUMS`.
- [ ] **Updater (since 0.3.0, `docs/UPDATER.md` §3):** the updater packages (`*.app.tar.gz`, setup `.exe`, `.AppImage`) and their `.sig` files are on the release; then `node scripts/release/make-latest-json.mjs` and upload `latest.json` **last** (`gh release upload v$VERSION <release dir>/latest.json --clobber`). Installed copies only see the release once it is published **without** `--prerelease` (`releases/latest` skips drafts and pre-releases).
- [ ] **Marcin publishes the draft.**

## 9. After the release

- [ ] `CHANGELOG.md` on `develop` has an empty `## [Unreleased]` section on top.
- [ ] Websites and the Socinus Bible app pages link to the release (and to the README download section).
- [ ] Delete large local build output that is no longer needed (`dist-release/`, universal and cross target directories, Docker volumes `sozzini-target-*`).
