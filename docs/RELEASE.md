# Release checklist

How a version of Socinus Studio is released, written for **v0.1.0**, the first public preview. There is no CI (PLAN §1): every step runs on the maintainer's machines, and nothing is published without Marcin's approval. Version semantics: PLAN §1a.

Placeholders used below:

| Placeholder | Meaning |
|---|---|
| `$PIPELINE_OUT` | `pipeline/out` of a socinus-bible checkout (plaintext source databases; never copied into this repo) |
| `$WEBSITE` | checkout of the website repository with the Bible reader data (`bibles.szdb`) |
| `$SOURCE_TEXTS` | output folder of `scripts/source-texts/build.py` (Greek and Hebrew editions) |
| `$SOCINUS_BIBLE` | socinus-bible checkout with `apps/mobile/src/dossiers` (`dossiers.szdb`) |
| `$VERSION` | `0.1.0` |

## 0. Decisions before the first release

These are open for v0.1.0 and block the steps named in brackets.

- [ ] **Repository visibility** [§7]: `mapodev/socinus-studio` is private. Release assets of a private repository cannot be downloaded by the public. Either make the repository public with this release (the "Go" of PLAN §8: then switch `LICENSING.md` from "draft" to final and set `license = "AGPL-3.0-or-later"` in `src-tauri/Cargo.toml`), or publish the installers somewhere else.
- [ ] **Key material** [§2]: `--reuse` keeps the current key material; `scripts/release.mjs` refuses reused material, and PLAN §4.2 asks for fresh material per release. Decide: fresh material (drop `--reuse`, ~same command) or reuse for this preview.
- [ ] **Signing** [§3]: ad-hoc signed and not notarised macOS build, unsigned Windows installer (users confirm the first start, see README), or Developer ID + notarisation (`node scripts/release.mjs mac`, needs the Apple credentials) and an Authenticode certificate.
- [ ] **Platforms** [§3]: proposal for 0.1.0: macOS universal, Windows x64, Linux x64 (AppImage + deb). ARM64 for Windows and Linux later.
- [ ] **`main` branch** [§6]: `origin` has no `main` yet (checked 2026-12-07; the default branch is `develop`). Proposal: create it once at the root commit so that the release PR shows all of 0.1.0: `git push origin f18a081:refs/heads/main`.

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

For v0.1.0 all five already say `0.1.0`; nothing to bump. For later versions:

```sh
npm version $VERSION --no-git-tag-version          # package.json + package-lock.json
# then edit src-tauri/tauri.conf.json and src-tauri/Cargo.toml by hand
grep -n '"version"' package.json src-tauri/tauri.conf.json; grep -n '^version' src-tauri/Cargo.toml
```

- [ ] `CHANGELOG.md`: rename `## [0.1.0] – unreleased` to `## [0.1.0] – YYYY-MM-DD` (release day) and keep an empty `## [Unreleased]` above it. The app shows this file under Help › What's New.
- [ ] Commit on `develop`: `chore(release): 0.1.0`. Note its hash as `$BUILT` — every installer is built from exactly this commit.

## 3. Content packages

The installers bundle `content/` (`bundle.resources` in `tauri.conf.json`), about 0.9 GB. Build the packages on the release machine from the same `$BUILT` checkout:

```sh
npm run pack -- --from "$PIPELINE_OUT" --reuse \
  --website "$WEBSITE" \
  --source-texts "$SOURCE_TEXTS" \
  --dossiers "$SOCINUS_BIBLE"
```

- Without `--reuse` the packer writes fresh key material (`src-tauri/src/keys/material.generated.rs`) — see decision §0. Packages and binary must come from the same material: after a fresh pack, rebuild every installer.
- `--source-texts` needs `$SOURCE_TEXTS` from `python3 -I scripts/source-texts/build.py --cache <cache> --out <dir> --download` (pinned sources, SHA-256 checked).
- Optional `--lexicon-overlay <dir>` adds DE/PL lexicon corrections (`<table>.tsv`).
- [ ] The packer lists every package with ✓: `bible`, `library`, `lxx_grc`, `lxx_en`, `semantic`, `studio`, `bibles`, `dossiers`. A missing optional package (`bibles`, `dossiers`) means the README promises too much: stop.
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

`Signature=adhoc` is expected. With Developer ID and notarisation instead: `APPLE_SIGNING_IDENTITY=… node scripts/release.mjs mac` (it also staples and runs `spctl`).

### Linux (AppImage + deb, in Docker)

```sh
mkdir -p dist-release
sh scripts/linux/build-in-docker.sh $VERSION amd64
npm ci        # the container ran `npm ci` in the mounted checkout: restore the macOS node_modules
```

Result: `dist-release/Socinus-Studio-$VERSION-Linux-amd64.AppImage` and `.deb` (Ubuntu 22.04 base, glibc 2.35). `arm64` works the same way under emulation and is slow.

### Windows (x64)

Preferred: on a Windows machine with Visual Studio Build Tools (C++), Perl and Node, in a clean checkout of `$BUILT` with `content/` and `material.generated.rs` copied over:

```sh
npx tauri build --bundles nsis
copy src-tauri\target\release\bundle\nsis\*.exe dist-release\Socinus-Studio-%VERSION%-Windows-Setup.exe
```

Alternative from the Mac (Tauri's experimental cross-build; NSIS only; **not yet tried** with the vendored OpenSSL of SQLCipher, PLAN §9 names SQLite3 Multiple Ciphers as fallback):

```sh
brew install nsis llvm && export PATH="$(brew --prefix llvm)/bin:$PATH"
rustup target add x86_64-pc-windows-msvc
cargo install --locked cargo-xwin
CARGO_INCREMENTAL=0 npx tauri build --runner cargo-xwin --target x86_64-pc-windows-msvc --bundles nsis
cp src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/*.exe dist-release/Socinus-Studio-$VERSION-Windows-Setup.exe
```

## 5. Package check

`scripts/check-package.mjs` searches a build for plaintext samples of the works, key material and unencrypted SQLite files. It reads files as they are, so run it on **unpacked** trees: inside a `.dmg`, `.AppImage`, `.deb` or NSIS `.exe` everything is compressed and a hit cannot be found.

```sh
export SOZZINI_LIBRARY_DB="$PIPELINE_OUT/library.db"
check() { node scripts/check-package.mjs "$1" --library "$SOZZINI_LIBRARY_DB" --samples 500; }

check "src-tauri/target/universal-apple-darwin/release/bundle/macos/Socinus Studio.app"

hdiutil attach -nobrowse -readonly -mountpoint /tmp/ss-dmg dist-release/Socinus-Studio-$VERSION-macOS.dmg
check /tmp/ss-dmg; hdiutil detach /tmp/ss-dmg

DEB="$PWD/dist-release/Socinus-Studio-$VERSION-Linux-amd64.deb"
mkdir -p /tmp/ss-deb/root && (cd /tmp/ss-deb && ar x "$DEB" && tar -xf data.tar.* -C root)
check /tmp/ss-deb/root

docker run --rm --platform linux/amd64 -v "$PWD":/src -w /tmp sozzini-studio-linux:amd64 \
  sh -c "/src/dist-release/Socinus-Studio-$VERSION-Linux-amd64.AppImage --appimage-extract >/dev/null && cp -r squashfs-root /src/dist-release/appimage-root"
check dist-release/appimage-root && rm -rf dist-release/appimage-root

check src-tauri/target/x86_64-pc-windows-msvc/release      # Windows binary + resources (or the Windows machine's target/release)
```

- [ ] Every run ends without a finding (exit code 0).

## 6. Smoke test

On a fresh user account per OS (or a VM), with the downloaded file from step 8's draft if possible:

- [ ] Installs; the first-start confirmation works as the README describes (Gatekeeper "Open Anyway", SmartScreen "Run anyway").
- [ ] Opens at John 1 in the system language; reader, parallel with RNT 1630 and Nestle 1904, word study G26, passage guide John 1:1, search, a work, a dossier, the witness view.
- [ ] A study PDF and a slide deck export; quick lookup (⌥Space / Ctrl+Alt+Space) copies a verse with citation.
- [ ] Settings › About shows version `0.1.0` and the content build id from `content/manifest.json`.
- [ ] Quit and restart: windows and passages come back.

## 7. Release PR and tag

- [ ] Push `develop` (with `$BUILT` at its tip) and open the one release PR; no other PRs are used (CLAUDE.md):
  ```sh
  git push origin develop
  gh pr create --repo mapodev/socinus-studio --base main --head develop \
    --title "Release 0.1.0" --body-file <notes>      # body: the CHANGELOG section of 0.1.0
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
- [ ] **Marcin publishes the draft.**

## 9. After the release

- [ ] `CHANGELOG.md` on `develop` has an empty `## [Unreleased]` section on top.
- [ ] Websites and the Socinus Bible app pages link to the release (and to the README download section).
- [ ] Delete large local build output that is no longer needed (`dist-release/`, universal and cross target directories, Docker volumes `sozzini-target-*`).
