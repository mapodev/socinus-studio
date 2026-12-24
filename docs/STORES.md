# Store editions: Mac App Store, Microsoft Store and Snap Store

From 1.0.0 Socinus Studio ships through four channels at the same time:

| Channel | Package | Updates | Built by |
|---|---|---|---|
| Website (GitHub releases, studio.socinianism.com) | `.dmg`, `setup.exe`, `.deb`, `.AppImage` | the app's own updater (`latest.json`, [`UPDATER.md`](UPDATER.md)) | `release.yml`, jobs `build`, `build-macos`/`sign-macos`/`verify-macos` |
| Microsoft Store | `.msix` (Windows x64) | the Microsoft Store | `release.yml`, Windows job (`build-msix.sh`), [`RELEASING.md` §8](RELEASING.md#8-microsoft-store-marcin) |
| Mac App Store | `.pkg` (universal: Apple silicon + Intel) | the Mac App Store | `release.yml`, jobs `appstore-*` (`build-appstore.sh`), [`RELEASING.md` §9](RELEASING.md#9-mac-app-store-owner) |
| Snap Store (Linux) | `.snap` (amd64, arm64) | the Snap Store | `snap.yml` from the released `.deb` ([Snap Store edition](#snap-store-edition)) |

The Mac App Store and Microsoft Store editions are the same code built with the Cargo feature `store`. It removes the program
updater: Help › Check for Updates… and Settings › Updates say that the store updates the app
("Microsoft Store" on Windows, "App Store" on macOS, `src/app/updates/updates.ts` `storeKey`); the
updater plugin is not registered (`lib.rs`), so the app never asks the update endpoint. Content, features, the content protection and the data
format are the same in all editions; a backup or a sync file moves between them.

The store editions keep their data apart from the website edition: the MSIX in the package's private
AppData, the Mac App Store edition in its sandbox container. Neither reads the other's data by
itself ([Moving from the website edition](#moving-from-the-website-edition)).

## Mac App Store edition

### Build

| File | Role |
|---|---|
| `src-tauri/tauri.appstore.conf.json` | merged over `tauri.conf.json` (`--config`): Cargo feature `store`, no updater plugin, the sandbox entitlements, bundle target `app` |
| `src-tauri/Entitlements.appstore.plist` | the entitlements below (the website edition keeps `Entitlements.plist`: hardened runtime, camera and microphone) |
| `scripts/release/build-appstore.sh` | phases `compile` (universal binary, ad-hoc sandboxed `.app`, package check, start in the sandbox), `sign` (store signature, `.pkg`), `adhoc` (local test build) |
| `scripts/release/smoke-appstore.sh` | starts the ad-hoc `.app` in the App Sandbox up to the first readable chapter |
| `src-tauri/src/sandbox.rs` | security-scoped bookmarks for the folders the user picked, the staging folder for full backups |

The store signature adds two entitlements that only a provisioning profile may grant,
`com.apple.application-identifier` (`<team id>.de.mapodev.socinusstudio`) and
`com.apple.developer.team-identifier`. `build-appstore.sh sign` reads both from the profile and checks
that the profile is a Mac App Store profile for the app's bundle identifier; they are not in the
checked-in plist, so an ad-hoc test build can run without a profile. The profile is embedded as
`Contents/embedded.provisionprofile`. The store build is never notarised (App Review does that) and
does not use the hardened runtime exceptions of the website edition (it needs none).

Version numbers: `CFBundleShortVersionString` is the release version (`X.Y.Z`; a test version
`X.Y.Z-ci.N` is bundled as `X.Y.Z`), `CFBundleVersion` the run number of the release workflow, which
grows with every run as App Store Connect requires. Re-running a run whose package was already
uploaded fails at the upload (same build number); start a new run instead.

### Entitlements

| Entitlement | Why |
|---|---|
| `com.apple.security.app-sandbox` | required for the Mac App Store |
| `com.apple.security.network.client` | outgoing connections the user starts: RTMP/RTMPS streaming of the Live Studio, the module catalogue download. No listening socket anywhere (the MCP server talks over stdin/stdout) |
| `com.apple.security.files.user-selected.read-write` | files and folders the user picks in an open or save panel, drops on a window or opens with the app: imports (modules, documents, audio and video for the Live Studio, backups), exports (PDF, Markdown, slides, share files, full backups), the sync folder, the Markdown mirror, the folder of automatic backups, the recording folder |
| `com.apple.security.files.bookmarks.app-scope` | security-scoped bookmarks, so the folders above stay usable after a restart ([Sandbox design](#sandbox-design)) |
| `com.apple.security.assets.movies.read-write` | the default recording folder of the Live Studio, `~/Movies/Socinus Studio`, without asking the user for it first |
| `com.apple.security.device.camera` | camera of the Live Studio (macOS still asks the user once; `NSCameraUsageDescription`) |
| `com.apple.security.device.audio-input` | microphone of the Live Studio (macOS still asks once; `NSMicrophoneUsageDescription`) |

Not requested, on purpose: `network.server` (nothing listens), `files.downloads.*` and other folder
entitlements (every other place is picked by the user), any `temporary-exception`, Apple Events, and
the JIT or library-validation exceptions (WebKit's JavaScript JIT runs in WebKit's own processes).
Without `files.downloads.read-only` the opt-in Downloads watch of the audiobooks (plan 1.0.0 AB5)
reports itself unavailable in this edition; how to add it is noted in
[`RELEASING.md`](RELEASING.md#9-mac-app-store-owner).
Screen capture (`getDisplayMedia` in the Live Studio) needs no entitlement: macOS asks for the
Screen & System Audio Recording permission (`NSScreenCaptureUsageDescription`) and shows its own
picker.

The signature of the ad-hoc test build (`codesign -d --entitlements :- "Socinus Studio.app"`,
2026-12-20; the store build adds the application and team identifier):

```xml
<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "https://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>com.apple.security.app-sandbox</key><true/><key>com.apple.security.assets.movies.read-write</key><true/><key>com.apple.security.device.audio-input</key><true/><key>com.apple.security.device.camera</key><true/><key>com.apple.security.files.bookmarks.app-scope</key><true/><key>com.apple.security.files.user-selected.read-write</key><true/><key>com.apple.security.network.client</key><true/></dict></plist>
```

### Sandbox design

**Data.** In the sandbox the home folder is the container,
`~/Library/Containers/de.mapodev.socinusstudio/Data`. Every app folder resolves there by itself
(`dirs`, Tauri's path API): user data, settings, modules, logs, caches. Nothing in the code names a
container path.

**Content.** The encrypted content package is read from the bundle
(`Contents/Resources/content`, `content::locate_content_dir`), which the sandbox always allows.

**Places the user picks and the app keeps.** An open panel (the Powerbox) gives access only until the
app quits. Where a feature stores a picked place in its settings, the command that showed the dialog
calls `sandbox::remember` right after the pick, which stores a security-scoped bookmark in
`folder-access.json` in the data folder. At the next start `sandbox::restore` resolves every bookmark
and starts accessing it for the whole run, before sync, the mirror and backups run:

| Place | Where it is picked | Bookmark key |
|---|---|---|
| Sync folder | Settings › Sync (set up or join; in the sandbox joining picks the folder of the sync file, because the sync engine writes beside the file) | `sync` |
| Markdown folder of the notes (Obsidian) | Settings › General › Markdown folder | `mirror` |
| Folder of automatic backups | File › Back Up My Data… › Automatic backup | `backup` |
| Recording folder of the Live Studio | Live Studio › Recording (the default `~/Movies/Socinus Studio` needs no bookmark) | `recordings` |
| Source file of a personal book | My books (create or replace the file) | `book:<hash>`, silent, at most 500 |

- A bookmark the system reports as stale is written again from the resolved place.
- A place that moved, or that no longer resolves (deleted, disk not connected), is reported in a
  notice strip at the top of the main window (`FolderAccessNotice`): which feature, where to choose
  the folder again. Only places of features that are switched on are reported. An unresolvable
  bookmark is kept, so the place works again once the disk is back.
- A place that a feature's settings name but that has no bookmark (settings restored from a backup
  of the website edition) is reported the same way, as not chosen in this edition yet.
- Choosing the place again replaces the bookmark; turning the feature off (sync unlinked, recording
  folder reset) removes it.

**One-off file access** needs no bookmark: imports, exports and restores read or write the file the
user just picked or dropped, within the same run. Writing a full backup is the one export written in
steps: outside the sandbox it goes to `<name>.part` beside the target and is renamed when verified.
In the sandbox only the chosen file is writable, so the `.part` file goes to the system's replacement
folder on the target's volume (`NSItemReplacementDirectory`, `sandbox::staging_dir`) and is renamed
from there. Automatic backups write into their bookmarked folder.

**Things that work differently in the sandbox:**

- Settings › Sync offers no cloud-folder suggestions (the home folder is the container); the user
  picks the folder.
- Settings › AI access: **Add to Claude Desktop** is not offered, because the sandbox cannot write
  Claude Desktop's configuration. The panel says so and shows the JSON entry to paste in Claude
  Desktop (Settings › Developer › Edit Config).
- The MCP server (`sozzini-studio --mcp`) is the same binary. Started by Claude Desktop or another
  client, it runs in the same sandbox and container as the app (the sandbox applies to every start
  of a sandboxed binary), so it sees the same settings and data. Its `export_pdf` tool writes into the
  container's Documents folder (`~/Library/Containers/de.mapodev.socinusstudio/Data/Documents`),
  not into the user's Documents folder.
- Deep links (`socinusstudio://`) and opening `.sstudy` files with the app work unchanged; a file
  opened from the Finder comes with its access.
- One instance: the single-instance plugin keeps its socket in `/tmp`, outside the container; where
  the sandbox refuses it, the plugin steps aside. macOS itself starts an app from the Finder, the
  Dock or a link once and activates the running one (opened files and `socinusstudio://` links reach
  it as Apple Events).

### Tested in the sandbox

Debug build with the QA hook, ad-hoc signed with these entitlements, test identifier
`de.mapodev.socinusstudio.sandboxprobe`, fresh container, macOS 26 on Apple silicon (2026-12-20).
File panels were confirmed through their own buttons (accessibility API), the way a user clicks
them; no system permission dialog was answered.

| Check | Result |
|---|---|
| Start | sandboxed (`sandbox_check`), log line "Mac App Store edition, App Sandbox"; data, logs and caches in the container; first chapter 0.5 s after setup |
| Content | read from the bundle; reader (John 3), Bible search, search in the protected works (decrypted, through the guard) |
| Notes | note added and read back |
| Folder kept across restarts | folder of automatic backups picked in the open panel → bookmark in `folder-access.json`; after a restart "2 places restored", and "Back up now" wrote into that folder |
| Sync | folder picked, encrypted sync set created (passphrase in the login keychain, device id), synced again after a restart; unlinking removed the keychain item |
| Full backup to a save-panel file | written through the staging folder and verified |
| Personal book from a PDF | PDF picked, text read by the `--pdf-text` child process (it inherits the sandbox and the file access), source re-read after a restart through its silent bookmark |
| Folder moved while the app was closed | reported as moved, with the new path, in the notice strip |
| Settings naming a folder never chosen in this edition | reported as "taken over from a backup, not chosen in this edition yet" |
| MCP server (`--mcp`) | runs sandboxed in the same container; `mcp_probe.py`: initialize, `bible_passage`, `search_works` passed; "Add to Claude Desktop" refused with its message |
| Live Studio | window opens and renders (test picture, scenes, layers, mixer); `getUserMedia` and `getDisplayMedia` exist |
| Camera list | before the permission is answered WebKit lists one camera and one microphone without names: the selector shows "Default camera" |
| Camera prompt | macOS shows its own dialog: "„Socinus Studio“ möchte auf die Kamera zugreifen." with the German `NSCameraUsageDescription` of the bundle; the microphone waits behind it ("Waiting for access" in the mixer). Left unanswered |
| Smoke script | `smoke-appstore.sh` on the same build: first chapter in a fresh container, user.db there, log names the App Sandbox, container removed |

Not tested locally: streaming to an RTMP server (network client entitlement; the same code as the
website edition), screen capture (macOS asks for Screen & System Audio Recording on first use, as in
the website edition), a store-signed build (needs the certificates; App Store Connect validates it in
`appstore-sign`).

### Moving from the website edition

The Mac App Store edition cannot read the data of the website edition
(`~/Library/Application Support/de.mapodev.socinusstudio`): the sandbox keeps it out of reach, and a
migration manifest would move the data away from a website edition that is still installed. Users
move their data explicitly, in one of two ways:

1. **Full backup** (everything: notes, highlights, lists, settings, sessions, slides, personal books,
   imported modules). In the website edition: File › Back Up My Data… › save the file (for example
   to the Desktop or a USB stick). In the App Store edition: File › Restore Backup… › choose the file.
2. **Sync** (notes and study data, not modules): in the App Store edition, Settings › Sync › join
   the existing sync set and pick the folder that holds its sync file.

Folders that the website edition used (sync folder, Markdown mirror, automatic backups, recording
folder) are picked once more in the App Store edition; from then on they are kept.

### Local sandbox test

```sh
# debug build with the QA hook, test identifier: its container and keychain items never touch an
# installed copy (de.mapodev.socinusstudio)
CI=true npx tauri build --debug --bundles app --config src-tauri/tauri.appstore.conf.json \
  --config '{"identifier":"de.mapodev.socinusstudio.sandboxprobe","bundle":{"macOS":{"signingIdentity":"-"}}}'
open -n "<target>/debug/bundle/macos/Socinus Studio.app"
# afterwards
rm -rf ~/Library/Containers/de.mapodev.socinusstudio.sandboxprobe
```

`SOZZINI_APPSTORE_PHASE=adhoc sh scripts/release/build-appstore.sh --debug --identifier <id>` bundles
an existing build the same way and checks it. `tauri dev` and `cargo run` never run sandboxed (no
signature with the entitlements).

The MCP server finds its data folder by the identifier compiled into the binary, not by the
`--config` override. With a test identifier, start it with
`SOZZINI_DATA_DIR=~/Library/Containers/<id>/Data/Library/Application Support/<id>` to reach the test
app's data; the store build has one identifier and needs nothing.

### Export compliance

App Store Connect asks for every build whether the app uses encryption, unless the Info.plist key
`ITSAppUsesNonExemptEncryption` answers it. Studio uses encryption for its content protection
(SQLCipher, AES-GCM), for encrypted backups and sync files (user data), and TLS (rustls) for
streaming and downloads. The key is deliberately not set: the owner answers the questionnaire for
the first build (the content protection is copy protection; backup and sync encryption protects the
user's own data) and then adds the key with the answer to `src-tauri/Info.plist`, so later builds
skip the question. The answers, and the France decision they depend on, are in
[`store/apple-mac/export-compliance.md`](store/apple-mac/export-compliance.md).

### Licence

Studio is AGPL-3.0. The App Store's terms of use add restrictions the AGPL does not allow for builds
distributed by third parties; the rights holder may distribute its own builds under other terms
([`LICENSING.md`](../LICENSING.md)), which covers the store editions. The source stays the public
repository.

## Microsoft Store edition

Built by the Windows job of every release (`build-msix.sh`, [`BUILD-INSTALLERS.md`](BUILD-INSTALLERS.md#microsoft-store-package-msix)):
the Store edition, packed as `Socinus-Studio-X.Y.Z-Windows-x64.msix` with the identity Partner Center
reserved (product `9NQPBBV17BPN`). It is attached to the draft release and uploaded by hand
([`RELEASING.md` §8](RELEASING.md#8-microsoft-store-marcin)). The MSIX runs with full trust
(`runFullTrust`), so no file access changes; its data lives in the package's private AppData. Listing
texts, screenshots, the IARC answers and the submission checklist are in
[`store/microsoft/`](store/microsoft/).

**Camera and microphone.** The manifest also declares the device capabilities `webcam` and
`microphone` for the Live Studio (`getUserMedia` in WebView2). A full-trust app runs as the user, not
in an AppContainer, and Microsoft's documentation does not say that it is refused the camera
without them; but it recommends declaring privacy-sensitive capabilities "even for Medium IL apps
(where the application identity is used to provide individual privacy toggles)", so the package gets
its own switch in Settings › Privacy & security › Camera and Microphone as soon as it is installed,
and the camera guide says "Packaged apps: Add the webcam device capability"
([App capability declarations](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/app-capability-declarations),
[camera orientation guide](https://learn.microsoft.com/en-us/windows/apps/develop/camera/handle-device-orientation-with-mediacapture)).
`webcam` covers only the picture; the sound needs `microphone`. Both are general device
capabilities: no approval, but the Store shows them on the product page, and an app with
capabilities that reach personal data must have a privacy policy (it has one). Screen capture
(`getDisplayMedia`) needs no capability; `graphicsCapture` is for the Windows.Graphics.Capture API,
which the app does not use. When Windows turns the camera off for the app (or for all apps), WebView2
refuses the request and the Live Studio says that access was denied; "No camera (test picture)" still
works.

## Snap Store edition

The snap (`snap/snapcraft.yaml`, name `socinus-studio`, base core24, strict confinement) is not a
build of its own: it packs the `.deb` of the GitHub release, checked against its `SHA256SUMS`, so
the program and the content are byte for byte those of the release.

- **Told apart at run time.** `sandbox::in_snap` (`SNAP_NAME`) switches the updater off (the Snap
  Store updates the app) and shows `/snap/bin/socinus-studio` as the command for MCP clients. The
  snap of 1.0.0 predates this and still shows the notice of the `.deb`.
- **Data** is in `~/snap/socinus-studio/current/.local/share/de.mapodev.socinusstudio`, apart from
  a `.deb` or AppImage; a backup or the sync file moves it.
- **Permissions.** Connected by itself: home (without hidden folders), network, audio playback,
  desktop. By hand: `sudo snap connect socinus-studio:removable-media` (USB sticks) and
  `…:password-manager-service` (keyring; without it the sync passphrase is kept in a file only the
  user can read). Neither camera nor microphone: the Live Studio does not run on Linux.
- **Sound** goes through the PulseAudio plugin of ALSA (`snap/local/asound.conf`).

**Build and test:** `gh workflow run snap.yml` builds both architectures on Ubuntu runners, installs
the snap, starts it up to the first readable chapter, starts it a second time, plays a sound, runs the
MCP probe and prints the report of the store's `review-tools` (`scripts/release/smoke-snap.sh`).

**Release a version:** set `version` in `snap/snapcraft.yaml` to the released version, run the
workflow, then

```sh
gh run download <run> -n snap-amd64 -n snap-arm64
snapcraft login
snapcraft upload --release=stable snap-amd64/socinus-studio_<version>_amd64.snap
snapcraft upload --release=stable snap-arm64/socinus-studio_<version>_arm64.snap
```

## Owner steps, in order

These are identity and account steps; nothing in the repository does them.

### Mac App Store

1. **Certificates** (developer.apple.com › Certificates, IDs & Profiles › Certificates, or Xcode ›
   Settings › Accounts › Manage Certificates): create an **Apple Distribution** and a **Mac Installer
   Distribution** certificate (each from a certificate signing request made in Keychain Access, key
   on this Mac). Export both identities together from Keychain Access (select both › Export › `.p12`,
   with a password).
2. **Bundle identifier** (Identifiers › +): App ID, platform macOS, explicit bundle ID
   `de.mapodev.socinusstudio`, description "Socinus Studio". No capability is needed (the App
   Sandbox is an entitlement, not a capability).
3. **Provisioning profile** (Profiles › +): Distribution › **Mac App Store Connect**, the App ID
   above, the Apple Distribution certificate. Download the `.provisionprofile`. It expires with the
   certificate (one year); renew both together.
4. **App Store Connect app entry** (Apps › + › New App): platform macOS, name "Socinus Studio",
   primary language English (U.S.) or German, the bundle ID above, SKU e.g. `socinus-studio-mac`, full
   access. Then App Information (category Education, secondary Reference; content rights: the app
   contains no third-party content it lacks rights for), Pricing (free), App Privacy, the **age
   rating questionnaire** and the store listing per language (EN, DE, PL) with screenshots
   (2880 × 1800): every text, answer and image is prepared in [`store/apple-mac/`](store/apple-mac/)
   (App Privacy "Data Not Collected", age rating 4+). Before the first submission the app needs a
   link to the privacy policy inside the app (Guideline 5.1.1(i);
   [`store/apple-mac/README.md`](store/apple-mac/README.md#open-before-submitting)).
5. **GitHub secrets** (environment `release`):
   ```sh
   base64 -i appstore.p12 | gh secret set APPLE_APPSTORE_P12_BASE64 --env release
   gh secret set APPLE_APPSTORE_P12_PASSWORD --env release
   base64 -i SocinusStudio_MacAppStore.provisionprofile | gh secret set APPLE_APPSTORE_PROFILE_BASE64 --env release
   ```
   The upload uses the App Store Connect API key the notarisation already uses (`APPLE_API_KEY_ID`,
   `APPLE_API_ISSUER`, `APPLE_API_KEY_P8_BASE64`); its role must allow uploads (App Manager or Admin).
6. **First build**: the next release run (tag `vX.Y.Z`) builds, validates and uploads the `.pkg`.
   In App Store Connect choose the build for the version, answer the export compliance question
   ([`store/apple-mac/export-compliance.md`](store/apple-mac/export-compliance.md)), add the App
   Review information ([`store/apple-mac/review-notes.md`](store/apple-mac/review-notes.md)), and
   **Submit for Review**.

Until step 5 is done the store jobs are skipped and every release is built as before.

### Microsoft Store

1. **Partner Center login** (partner.microsoft.com, the account that reserved "Socinus Studio";
   the name reservation lapses if no submission arrives in time).
2. **Age ratings**: the IARC questionnaire with the prepared answers
   ([`store/microsoft/iarc.md`](store/microsoft/iarc.md)).
3. **Store listings** EN, DE, PL from [`store/microsoft/`](store/microsoft/), with the screenshots.
4. Properties (category Education), Pricing and availability (free), then the `.msix` of the release
   ([`RELEASING.md` §8](RELEASING.md#8-microsoft-store-marcin)) and **Submit to the Store**. The
   package version must not start with 0: 1.0.0 is the first version Partner Center accepts.
