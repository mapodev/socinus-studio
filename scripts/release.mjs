#!/usr/bin/env node
/**
 * Release ohne GitHub-CI (lokal): baut, prüft, signiert und lädt die Installer als Entwurf einer
 * GitHub-Release hoch (mapodev/socinus-studio). Ablauf je System:
 *
 *   macOS   node scripts/release.mjs mac     → .dmg (Universal), signiert + notarisiert
 *   Linux   node scripts/release.mjs linux   → .AppImage + .deb (amd64 + arm64, Docker, scripts/release/build-linux.sh)
 *   Windows node scripts/release.mjs windows → NSIS-.exe (in der Windows-VM ausführen)
 *   Upload  node scripts/release.mjs upload  → gh release create v<version> --draft + alle Dateien aus dist-release/
 *
 * Voraussetzungen macOS: Zertifikat „Developer ID Application“ im Schlüsselbund
 * (APPLE_SIGNING_IDENTITY), Notarisierung per `xcrun notarytool store-credentials sozzini-notary`
 * (APPLE_NOTARY_PROFILE, Standard „sozzini-notary“), Rust-Ziele aarch64 + x86_64.
 * Immer: frisches Material (content/manifest.json materialReused=false; Vorschau: --allow-reused-material),
 * check-repo, check-package auf den entpackten Paketen (scripts/release/check-bundle.sh).
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const cmd = process.argv[2];
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const version = pkg.version;
const OUT = 'dist-release';
const LIBRARY = process.env.SOZZINI_LIBRARY_DB; // Klartext-library.db für check-package
// Bundles land under CARGO_TARGET_DIR when it is set (shared target pools), else src-tauri/target.
const TARGET = process.env.CARGO_TARGET_DIR ?? 'src-tauri/target';
// Previews may ship a package packed with reused key material (docs/BUILD-INSTALLERS.md).
const ALLOW_REUSED = process.argv.includes('--allow-reused-material');

function run(bin, args, opts = {}) {
  console.log(`$ ${bin} ${args.join(' ')}`);
  execFileSync(bin, args, { stdio: 'inherit', ...opts });
}
function fail(msg) {
  console.error(`release: ${msg}`);
  process.exit(1);
}

function preflight() {
  const conf = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8'));
  if (conf.version !== version) fail(`Version uneinheitlich: package.json ${version}, tauri.conf.json ${conf.version}`);
  if (!existsSync('content/manifest.json')) fail('content/manifest.json fehlt – zuerst npm run pack');
  const manifest = JSON.parse(readFileSync('content/manifest.json', 'utf8'));
  if (manifest.materialReused && !ALLOW_REUSED)
    fail('Inhaltspaket mit übernommenem Material – für Releases ohne --reuse neu packen (Vorschau: --allow-reused-material)');
  if (!existsSync('src-tauri/src/keys/material.generated.rs')) fail('Schlüsselmaterial fehlt');
  const dirty = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim();
  if (dirty) fail('Arbeitsverzeichnis nicht sauber');
  run('node', ['scripts/check-repo.mjs', '--all']);
  run('npx', ['tsc', '-p', 'tsconfig.json', '--noEmit']);
  run('npx', ['vitest', 'run']);
  run('cargo', ['test', '--lib', '--release'], { cwd: 'src-tauri' });
  mkdirSync(OUT, { recursive: true });
}

function checkPackage(path) {
  if (!LIBRARY) fail('SOZZINI_LIBRARY_DB nicht gesetzt (Klartext-library.db für die Paketprüfung)');
  // check-bundle.sh unpacks .dmg/.deb/.AppImage/.exe first: compressed images hide plaintext.
  run('sh', ['scripts/release/check-bundle.sh', path], { env: { ...process.env, SOZZINI_CHECK_SAMPLES: '500' } });
}

function mac() {
  preflight();
  const identity = process.env.APPLE_SIGNING_IDENTITY;
  if (!identity) fail('APPLE_SIGNING_IDENTITY fehlt (Developer ID Application: …)');
  run('npx', ['tauri', 'build', '--target', 'universal-apple-darwin', '--bundles', 'app,dmg'], {
    env: { ...process.env, APPLE_SIGNING_IDENTITY: identity },
  });
  const base = join(TARGET, 'universal-apple-darwin/release/bundle');
  const app = join(base, 'macos', 'Socinus Studio.app');
  checkPackage(app);
  const dmgDir = join(base, 'dmg');
  const dmg = readdirSync(dmgDir).find((f) => f.endsWith('.dmg'));
  if (!dmg) fail('kein .dmg gebaut');
  const dmgPath = join(dmgDir, dmg);
  run('xcrun', ['notarytool', 'submit', dmgPath, '--keychain-profile', process.env.APPLE_NOTARY_PROFILE ?? 'sozzini-notary', '--wait']);
  run('xcrun', ['stapler', 'staple', dmgPath]);
  run('spctl', ['--assess', '--type', 'open', '--context', 'context:primary-signature', '-v', dmgPath]);
  copyFileSync(dmgPath, join(OUT, `Socinus-Studio-${version}-macOS.dmg`));
}

function linux() {
  preflight();
  // Builds in Docker without touching the host node_modules and checks the unpacked bundles itself.
  for (const arch of ['amd64', 'arm64']) {
    run('sh', ['scripts/release/build-linux.sh', arch], { env: { ...process.env, SOZZINI_RELEASE_DIR: join(process.cwd(), OUT) } });
  }
}

function windows() {
  preflight();
  run('npx', ['tauri', 'build', '--bundles', 'nsis']);
  const dir = join(TARGET, 'release/bundle/nsis');
  const exe = readdirSync(dir).find((f) => f.endsWith('.exe'));
  if (!exe) fail('kein Installer gebaut');
  checkPackage(join(dir, exe));
  copyFileSync(join(dir, exe), join(OUT, `Socinus-Studio-${version}-Windows-Setup.exe`));
}

function upload() {
  const files = readdirSync(OUT).map((f) => join(OUT, f));
  if (!files.length) fail(`${OUT}/ ist leer`);
  const notes = existsSync('docs/RELEASE-NOTES.md') ? ['--notes-file', 'docs/RELEASE-NOTES.md'] : ['--generate-notes'];
  run('gh', ['release', 'create', `v${version}`, '--repo', 'mapodev/socinus-studio', '--draft', '--title', `Socinus Studio ${version}`, ...notes, ...files]);
  console.log('Entwurf angelegt – veröffentlichen erst nach Freigabe durch Marcin.');
}

({ mac, linux, windows, upload })[cmd]?.() ?? fail('Befehl: mac | linux | windows | upload');
