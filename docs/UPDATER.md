# Signed updater — what is needed (milestone 0.7, not built yet)

The updater is not wired in. It needs a signing key that only the maintainer may create and keep, so
this page lists the steps instead. Everything else for 0.7 that does not need the key is done: the
budget suite, crash-safe `user.db` with automatic snapshots (one is taken after every program
upgrade, `src-tauri/src/user/safety.rs`), and virtualised lists.

## 1. Keys (maintainer only)
1. Generate the updater key pair once, on the release machine:
   `npm run tauri signer generate -- -w ~/.tauri/socinus-studio-updater.key` (asks for a password).
2. Keep the private key and its password out of the repo and out of any cloud sync. Back them up
   offline: if the key is lost, installed copies can never update again and every user has to
   reinstall by hand.
3. Release builds read them from the environment: `TAURI_SIGNING_PRIVATE_KEY` (file content or path)
   and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
4. The public key (one line) goes into `src-tauri/tauri.conf.json` → `plugins.updater.pubkey`. It may
   be committed.

This key is separate from the Apple Developer ID / notarisation credentials and from the content key
material (`src-tauri/src/keys/`); none of them replaces another.

## 2. Code and configuration
- Dependency `tauri-plugin-updater = "2"` in `src-tauri/Cargo.toml`, `@tauri-apps/plugin-updater` in
  `package.json`; register the plugin in `lib.rs::run()`.
- `tauri.conf.json`: `bundle.createUpdaterArtifacts: true`; `plugins.updater.endpoints` with the URL
  of the update manifest (`latest.json`, see 3), `plugins.updater.pubkey`.
- Capability `updater:default` in `src-tauri/capabilities/default.json`.
- CSP of release builds: add the update host to `connect-src` (PLAN §4 no. 4: network only to an
  allow-list).
- UI: a menu entry "Check for updates…" and a quiet check at most once a day with a notice
  "version X is ready — restart". No automatic restart while a note is being edited (flush the
  autosave first, `src/app/autosave.ts`).
- `scripts/release.mjs`: export the two signing variables, collect the `.sig` files next to the
  bundles and write `latest.json` (version, notes, `pub_date`, per platform `url` + `signature`):
  `darwin-aarch64`/`darwin-x86_64` (`.app.tar.gz`), `windows-x86_64` (`.msi` or NSIS `.exe`),
  `linux-x86_64` (`.AppImage`).

## 3. Hosting
- A stable HTTPS URL for `latest.json` and the artifacts, e.g. GitHub Releases of the public repo
  (`…/releases/latest/download/latest.json`) or the project's own web server. The manifest must be
  replaced atomically after all artifacts are uploaded.

## 4. Content packages
- The content key material is compiled into each binary and every `*.szdb` carries the build id, so
  program and content must update together. PLAN §9 asks for separate encrypted content downloads per
  release (smaller program updates): ship `content/*.szdb` as their own files in the release, list
  them with size and SHA-256 (`keys::expected_hashes()` already exists) in an extra section of
  `latest.json`, download them next to the app before installing the program update, verify the hash,
  then swap program and content in one step. Content files that did not change between releases can
  be skipped only if the content key derivation stays stable across those releases (`npm run pack
  -- --reuse`).

## 5. Before shipping
- Test the whole chain on a fresh account per OS: install version N, publish N+1, update, check
  that `user-backups/user-…-before-<N+1>.db` was written and the user data opened unchanged.
