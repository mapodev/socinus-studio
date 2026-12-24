#!/usr/bin/env node
/**
 * Package manifest of the Microsoft Store edition (scripts/release/build-msix.sh,
 * docs/BUILD-INSTALLERS.md "Microsoft Store package").
 *
 *   node scripts/release/msix.mjs manifest <app version> <out file>
 *
 * Writes AppxManifest.xml from scripts/release/msix/AppxManifest.xml with the package version of
 * <app version> (`msixVersion`). The identity in the template is the one Partner Center reserved
 * (`IDENTITY`); the tests keep template, Tauri configuration and this module in step.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const TEMPLATE = join(HERE, 'msix', 'AppxManifest.xml');

/** Partner Center › Socinus Studio (9NQPBBV17BPN) › Product identity. Public in every package. */
export const IDENTITY = {
  storeId: '9NQPBBV17BPN',
  name: 'MarcinPoholski.SocinusStudio',
  publisher: 'CN=B3CB66F4-DE51-4C05-B849-76384185BB1E',
  publisherDisplayName: 'Marcin Poholski',
  familyName: 'MarcinPoholski.SocinusStudio_j0kd9vr0jm1yw',
};

/**
 * Four-part package version of an app version: X.Y.Z → X.Y.Z.0. The Store reserves the fourth part
 * (it must be 0) and allows 0–65535 per part. A test version (X.Y.Z-ci.N, -rc.N) maps to X.Y.Z.0:
 * its package is for checks only and never goes to the Store.
 */
export function msixVersion(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/.exec(version);
  if (!m) throw new Error(`not an app version: ${version}`);
  const parts = m.slice(1, 4).map(Number);
  if (parts.some((p) => p > 65535)) throw new Error(`${version}: every part of an MSIX version must be at most 65535`);
  return `${parts.join('.')}.0`;
}

/**
 * Whether Partner Center accepts the package version: "the first section cannot be 0" (Microsoft
 * Learn, App package requirements › Package version numbering). A 0.x package still installs
 * (sideloading, WACK).
 */
export function storeAccepts(packageVersion) {
  return Number(packageVersion.split('.')[0]) >= 1;
}

/** The manifest for `version`. */
export function renderManifest(version, template = readFileSync(TEMPLATE, 'utf8')) {
  if (template.split('{{VERSION}}').length !== 2) throw new Error('the template must contain {{VERSION}} exactly once');
  return template.replace('{{VERSION}}', msixVersion(version));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [cmd, version, out] = process.argv.slice(2);
  if (cmd !== 'manifest' || !version || !out) {
    console.error('usage: node scripts/release/msix.mjs manifest <app version> <out file>');
    process.exit(2);
  }
  const packageVersion = msixVersion(version);
  writeFileSync(out, renderManifest(version));
  console.log(`msix: AppxManifest.xml for ${version} (package version ${packageVersion})`);
  if (!storeAccepts(packageVersion)) {
    console.log(`msix: note – Partner Center refuses package version ${packageVersion} (the first part must be at least 1); fine for sideloading and WACK`);
  }
}
