#!/usr/bin/env node
/**
 * Release ohne GitHub-CI (lokal): baut, prüft, signiert und lädt die Installer als Entwurf einer
 * GitHub-Release hoch (mapodev/socinus-studio). Ablauf je System:
 *
 *   macOS   node scripts/release.mjs mac     → .dmg + updater .app.tar.gz (aarch64 + x86_64), signed + notarised (scripts/release/build-macos.sh)
 *   Linux   node scripts/release.mjs linux   → .AppImage + .deb (amd64 + arm64, Docker, scripts/release/build-linux.sh)
 *   Windows node scripts/release.mjs windows → NSIS-.exe (in der Windows-VM ausführen)
 *   Upload  node scripts/release.mjs upload  → gh release create v<version> --draft + alle Dateien aus dist-release/
 *
 * macOS prerequisites: a "Developer ID Application" certificate in the keychain (APPLE_SIGNING_IDENTITY),
 * an App Store Connect API key for notarisation (APPLE_API_KEY, APPLE_API_ISSUER, APPLE_API_KEY_PATH),
 * the x86_64-apple-darwin standard library (docs/BUILD-INSTALLERS.md).
 * Immer: frisches Material (content/manifest.json materialReused=false; Vorschau: --allow-reused-material),
 * check-repo, check-package auf den entpackten Paketen (scripts/release/check-bundle.sh).
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { PASSED, sha256 } from './release-tests.mjs';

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
  if (!manifest.idsFrom) fail('Inhaltspaket ohne --previous gepackt: Notizen und Markierungen der Nutzer würden verrutschen (docs/adr/0014)');
  if (!existsSync('src-tauri/src/keys/material.generated.rs')) fail('Schlüsselmaterial fehlt');
  const dirty = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim();
  if (dirty) fail('Arbeitsverzeichnis nicht sauber');
  // Release tests, stage source (docs/RELEASE.md): check-repo, tsc, vitest, every Rust test with
  // the content package, timing budgets serially, the import matrix golden test.
  if (process.env.SOZZINI_RELEASE_NO_PRIVATE_DOCS === '1' && !process.argv.includes('--allow-no-private-docs'))
    fail('SOZZINI_RELEASE_NO_PRIVATE_DOCS=1 skips the import matrix: a release needs it (or pass --allow-no-private-docs)');
  // The package that is bundled is the package that is tested.
  run('node', ['scripts/release-tests.mjs', 'source'], { env: { ...process.env, SOZZINI_CONTENT_DIR: join(process.cwd(), 'content') } });
  mkdirSync(OUT, { recursive: true });
}

function checkPackage(path) {
  if (!LIBRARY) fail('SOZZINI_LIBRARY_DB nicht gesetzt (Klartext-library.db für die Paketprüfung)');
  // check-bundle.sh unpacks .dmg/.deb/.AppImage/.exe first: compressed images hide plaintext.
  run('sh', ['scripts/release/check-bundle.sh', path], { env: { ...process.env, SOZZINI_CHECK_SAMPLES: '500' } });
}

function mac() {
  preflight();
  // build-macos.sh builds, notarises, staples and checks each architecture (docs/BUILD-INSTALLERS.md).
  const missing = ['APPLE_SIGNING_IDENTITY', 'APPLE_API_KEY', 'APPLE_API_ISSUER', 'APPLE_API_KEY_PATH'].filter((v) => !process.env[v]);
  if (missing.length) fail(`missing for a signed, notarised build: ${missing.join(', ')}`);
  // Release tests, stage ui: user flows in a debug build of the same tree (QA hook, macOS).
  run('node', ['scripts/release-tests.mjs', 'ui'], { env: { ...process.env, SOZZINI_CONTENT_DIR: join(process.cwd(), 'content') } });
  for (const arch of ['aarch64', 'x86_64']) {
    run('sh', ['scripts/release/build-macos.sh', arch], { env: { ...process.env, SOZZINI_RELEASE_DIR: join(process.cwd(), OUT) } });
  }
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
  // Release tests, stage bundle: the setup under Wine needs Docker; without it (the Windows VM)
  // run `npm run test:release bundle <setup.exe>` on the Mac before the upload.
  if (process.platform !== 'win32') run('node', ['scripts/release-tests.mjs', 'bundle', join(dir, exe)]);
  else console.log(`release: run \`npm run test:release bundle ${OUT}/Socinus-Studio-${version}-Windows-Setup.exe\` on the Mac; upload refuses the setup until it passed`);
  copyFileSync(join(dir, exe), join(OUT, `Socinus-Studio-${version}-Windows-Setup.exe`));
}

async function upload() {
  const files = readdirSync(OUT)
    .map((f) => join(OUT, f))
    .filter((f) => statSync(f).isFile());
  if (!files.length) fail(`${OUT}/ ist leer`);
  // Every installer passed the release tests, stage bundle (a marker per SHA-256, docs/RELEASE.md).
  for (const f of files.filter((f) => /\.(dmg|deb|AppImage|exe)$/.test(f))) {
    if (!existsSync(join(PASSED, await sha256(f)))) fail(`${f} has not passed \`npm run test:release bundle\``);
  }
  const notes = existsSync('docs/RELEASE-NOTES.md') ? ['--notes-file', 'docs/RELEASE-NOTES.md'] : ['--generate-notes'];
  run('gh', ['release', 'create', `v${version}`, '--repo', 'mapodev/socinus-studio', '--draft', '--title', `Socinus Studio ${version}`, ...notes, ...files]);
  console.log('Entwurf angelegt – veröffentlichen erst nach Freigabe durch Marcin.');
}

({ mac, linux, windows, upload })[cmd]?.() ?? fail('Befehl: mac | linux | windows | upload');
