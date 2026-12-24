# Releasing Socinus Studio

Installers are built only on GitHub's runners, by `.github/workflows/release.yml`
([`BUILD-INSTALLERS.md`](BUILD-INSTALLERS.md#github-actions-release-builds) explains the jobs, secrets
and checks). The workflow never publishes anything. It leaves a complete **draft** release, and
Marcin publishes it with one click. Every release, whether patch, minor or major, ships all of these
files:

| Target | Installer | Update package (auto-updater) |
|---|---|---|
| macOS Apple silicon | `Socinus-Studio-X.Y.Z-macOS-aarch64.dmg` (Developer ID signed, notarised, stapled) | `…-macOS-aarch64.app.tar.gz` + `.sig` |
| macOS Intel | `Socinus-Studio-X.Y.Z-macOS-x86_64.dmg` (the same) | `…-macOS-x86_64.app.tar.gz` + `.sig` |
| Windows x64 | `Socinus-Studio-X.Y.Z-Windows-x64-setup.exe` (no Authenticode signature: SmartScreen warns) | the setup itself + `.sig` |
| Microsoft Store (Windows x64) | `Socinus-Studio-X.Y.Z-Windows-x64.msix` (Store edition, unsigned: for Partner Center only, [§8](#8-microsoft-store-marcin)) | none: the Store updates it |
| Mac App Store (universal) | not on the release: `Socinus-Studio-X.Y.Z-<build>-MacAppStore.pkg` goes to App Store Connect, once its secrets exist ([§9](#9-mac-app-store-owner)) | none: the App Store updates it |
| Linux amd64 | `Socinus-Studio-X.Y.Z-Linux-amd64.deb`, `…-Linux-x86_64.AppImage` | the AppImage + `.sig` |
| Linux arm64 | `Socinus-Studio-X.Y.Z-Linux-arm64.deb`, `…-Linux-aarch64.AppImage` | the AppImage + `.sig` |

Each release also carries `SHA256SUMS` and `latest.json`. `latest.json` is the update manifest for all
five platforms. It is signed with the updater key and checked against the key of the previous release.
The `.msix` is listed in `SHA256SUMS` but never in `latest.json`: the Store edition has no updater.

Before the draft exists, every installer has been package-checked, which proves it contains no
plaintext, no keys and no build tools. Every installer has also been installed and started on its own
OS: the MCP probes, the GUI start and the data of 0.3.1 (the `.msix`: test-signed install, MCP, GUI
start, data in the package's private AppData).

## 1. Set the version (on `develop`)

```sh
node scripts/release/ci.mjs version X.Y.Z   # package.json, package-lock.json, tauri.conf.json, Cargo.toml, Cargo.lock
```

Add the `## [X.Y.Z] – YYYY-MM-DD` section to `CHANGELOG.md`, with an empty `## [Unreleased]` above
it. It supplies the notes of `latest.json` and Help › What's New, and the release run stops in its
first job without it or without a real date. Commit the change as `chore(release): X.Y.Z`. The full checklist is in [`RELEASE.md`](RELEASE.md)
§1–§3.

## 2. Content package and source tests (on the Mac)

```sh
node scripts/release/ci-prepare.mjs --no-dispatch
```

This command:
- checks `content/` against the key material;
- runs the release tests stage `source` with the private test documents, which never leave the Mac;
- uploads the encrypted package to the private repository `mapodev/socinus-studio-content` (files that
  are already there are skipped);
- sets the key material secret and the variable `SOZZINI_CONTENT_BUILD_ID`.

Run it for every release, even when the package has not changed.

## 3. Release PR, then tag

Push `develop`, branch `release/X.Y.Z` from it and open the release PR from `release/X.Y.Z` to
`main` (never from `develop`: the repository deletes a PR's branch when it is merged). Merge it with
a merge commit:

```sh
git switch -c release/X.Y.Z origin/develop && git push -u origin release/X.Y.Z
gh pr create --repo mapodev/socinus-studio --base main --head release/X.Y.Z --title "Release X.Y.Z"
gh pr merge <number> --repo mapodev/socinus-studio --merge
```

Then tag `main`:

```sh
git fetch origin
git tag -a vX.Y.Z -m "Socinus Studio X.Y.Z" origin/main
git push origin vX.Y.Z
```

The tag push starts the workflow, which builds exactly the tagged commit. Use the tag push for
releases: a draft created by a manual run would create its tag only when it is published.

## 4. Watch the run

```sh
gh run list --repo mapodev/socinus-studio --workflow release.yml --limit 1
gh run watch <run id> --repo mapodev/socinus-studio
```

A tag run takes about 90 minutes (0.4.1: Linux 21–24 minutes, Windows 46, Mac compile 21 (Apple
silicon) and 52 (Intel), signing and notarisation 8–12, Gatekeeper and release tests 3–8, the draft
7). It builds without a Rust cache: GitHub lets a run restore only caches of its own ref and of the
default branch (`main`), and every tag is a new ref. With warm caches (the probe build 0.4.1-ci.1
on a branch) the same run took 63 minutes. The jobs `tests` (release tests `source` and `ui` on every OS, parallel to the builds) add about 30–60 minutes to a cold tag run: the draft waits for the slowest of them (macOS Intel compiles the release-profile tests and a debug app). If a run
fails, nothing is published, and a later run replaces the draft.

**A job failed or was cancelled** (GitHub cancels a job that finds no free Apple silicon runner within
15 minutes): repeat only what is missing. The finished packages of the run stay for one day and are
reused; the re-run builds the same commit with the same workflow.

```sh
gh run rerun <run id> --failed --repo mapodev/socinus-studio
```

A fix in the repository needs a new run, which builds every package again. The packages of a run that
will not be continued need not wait for their day; delete them (the `perf-*` reports may stay):

```sh
gh api --paginate "repos/mapodev/socinus-studio/actions/runs/<run id>/artifacts?per_page=100" \
  -q '.artifacts[] | select(.name | startswith("perf-") | not) | .id' |
  while read -r id; do gh api -X DELETE "repos/mapodev/socinus-studio/actions/artifacts/$id"; done
```

## 5. Check the draft

- The run summary lists every asset with its size and SHA-256. The release must be a draft and must
  not be the latest release.
- `gh release view vX.Y.Z --repo mapodev/socinus-studio` must show 17 assets: 2 `.dmg`, 2
  `.app.tar.gz`, the Windows setup, the `.msix`, 2 `.deb`, 2 AppImages, 5 `.sig`, `SHA256SUMS` and
  `latest.json`.
  The macOS update packages are separate files; for Windows and Linux the setup and the AppImage are
  themselves the update packages.
- Download at least one installer per OS and install it on a test machine. The `.dmg` must open
  without "Open Anyway".
- Write the release text: what is new, plus a download table with direct links.

## 6. Publish (Marcin)

Open GitHub › Releases › draft `vX.Y.Z` › **Publish release**, with "Set as the latest release" ticked.
Then check the live updater:

```sh
npm run test:release updater --release vX.Y.Z --remote
```

## 7. After publishing

- **studio.socinianism.com** reads the version and downloads from GitHub by itself. Rebuild it only
  for the changelog and fallback texts.
- **mapodev.de**: update the Studio version and the download list.
- **sozinianismus.de, socinianism.com, socynianizm.pl** have no Studio pages of their own; they
  redirect to studio.socinianism.com. Update only the "New: Studio X.Y" banner on their start pages.
- Check that every download link answers with HTTP 200.
- README EN/DE: update the direct download links if they name the version.
- Microsoft Store: submit the `.msix` of the release ([§8](#8-microsoft-store-marcin)).
- Mac App Store: submit the uploaded build in App Store Connect ([§9](#9-mac-app-store-owner)).

## 8. Microsoft Store (Marcin)

The Windows job also builds the **Store edition** (`--features store`: no updater; Help › Check for
Updates… and Settings › Updates say that the Microsoft Store updates it) and packs it as
`Socinus-Studio-X.Y.Z-Windows-x64.msix` with the identity Partner Center reserved (product
`9NQPBBV17BPN`, `MarcinPoholski.SocinusStudio`, [`BUILD-INSTALLERS.md`](BUILD-INSTALLERS.md#microsoft-store-package-msix)).
Before the draft exists it was package-checked, installed test-signed on the runner, started (MCP,
first readable chapter, data in the package's private AppData) and removed again.

The package is attached to the draft, not kept as a workflow artifact: the last job of a complete run
deletes all build artifacts (installers must not stay downloadable from the public run page), and an
artifact lives one day at most, while a Store submission may come days later. On the release it is the exact file
of the tagged build, listed in `SHA256SUMS`. It is unsigned: Windows does not install it by double-click,
and the download page of studio.socinianism.com does not list it (it picks files by name).

1. Download the `.msix` from the release (or the draft) and check its line in `SHA256SUMS`.
2. Partner Center › Apps and games › Socinus Studio › the open submission (or "Update" for a new one) ›
   **Packages**: upload the `.msix`. Partner Center checks identity, publisher and version; it re-signs
   the package with a Microsoft certificate after certification. Never upload a test-signed copy.
3. Every submission needs a higher package version than the one published before. The package version
   is `X.Y.Z.0`; Partner Center refuses a first part of 0, so 0.x builds can be packed and tested but not
   submitted (the build log says so).
4. First submission only: Pricing and availability (free), Properties (category, privacy policy URL
   https://studio.socinianism.com/privacy/), Age ratings (IARC questionnaire), Store listings (EN, DE, PL:
   description, at least one screenshot of 1366×768 or larger, logo), then **Submit to the Store**.
5. After certification the Store updates installed copies by itself; the website installers keep their
   own updater.
6. Audiobooks (plan 1.0.0 AB5): this edition links to the shop and to the product pages in the system
   browser, like the website builds (Store Policies 10.8.1 allow it for non-game apps; no prices in the
   app). Say so in the submission's notes for certification: "The app opens the publisher's audiobook
   shop (payhip.com) in the browser; it sells and processes nothing itself." The package registers
   "Open with" for `.m4b` (`AppxManifest.xml`, kept equal to `bundle.fileAssociations`); Windows never
   makes it the default by itself.

## 9. Mac App Store (owner)

Once the App Store secrets are in the environment `release` ([`STORES.md`](STORES.md#owner-steps-in-order)),
every run also builds the **Mac App Store edition** (`--features store`, App Sandbox,
`scripts/release/build-appstore.sh`): job `appstore-compile` compiles the universal binary and starts
an ad-hoc signed copy in the sandbox; job `appstore-sign` signs it with the Apple Distribution
identity and the provisioning profile, builds the `.pkg` signed with the Mac Installer Distribution
identity and validates it with App Store Connect. A release run (version without suffix) also
uploads it; test versions are validated only. Without the secrets both jobs are skipped. The draft
never waits for them, and the `.pkg` is never attached to it.

1. App Store Connect › Socinus Studio › macOS › the version `X.Y.Z` (create it with "+" if needed) ›
   **Build**: choose the build the run uploaded (the run summary names its build number; processing
   takes some minutes after the upload).
2. Export compliance: answered by `ITSAppUsesNonExemptEncryption` once it is set
   ([`STORES.md`](STORES.md#export-compliance)); until then, answer the question.
3. What's New (EN, DE, PL), then **Add for Review** › **Submit**. After approval the App Store updates
   installed copies; the website edition keeps its own updater.

Audiobooks in this edition (plan 1.0.0 AB5, App Review Guidelines 3.1.1(a), 3.1.3):
- The catalogue shows only the sentence "Audiobooks of Socinianism – more at socinianism.com": no shop
  link, no product links, no prices, no "buy" (`audiobooks::shop`, unit-tested for the `store` feature
  on macOS). The store metadata (description, screenshots, What's New) must not mention the shop
  either; importing audiobooks bought elsewhere is the reader-app case of 3.1.3(a).
- **Entitlement note for packaging:** the Downloads watch reads the Downloads folder, which the App
  Sandbox closes unless `com.apple.security.files.downloads.read-only` is granted. The entitlements
  file does not request it ([`STORES.md`](STORES.md#entitlements)), so the watch shows as unavailable
  in this edition and audiobooks come in by import, drag and drop or "Open with". To offer the watch
  here, add that key (read-only is enough: the import copies the files into the container) to
  `src-tauri/Entitlements.appstore.plist`, justify it in the entitlement table ("the opt-in watch for
  newly downloaded audiobooks; only their tags are read, nothing is imported without a click"), and
  check the toast in the ad-hoc sandbox build ([`STORES.md`](STORES.md#local-sandbox-test)).

## Test builds

```sh
node scripts/release/ci-prepare.mjs --version X.Y.Z-ci.N --skip-source-tests
```

This builds a test draft (a pre-release, never the latest) from the current branch, once the
workflow is on `main`. A test version is `X.Y.Z-ci.N` or `X.Y.Z-rc.N`, where `X.Y.Z` is the current
version or its next patch, minor or major. Delete the draft afterwards:

```sh
gh release delete vX.Y.Z-ci.N --repo mapodev/socinus-studio --yes
```

## Emergency only: local builds

Build on the Mac only if GitHub Actions cannot build at all, for example during an outage or with a
broken runner image. The local path is in [`BUILD-INSTALLERS.md`](BUILD-INSTALLERS.md) (scripts per
OS) and [`RELEASE.md`](RELEASE.md) §4–§8.
