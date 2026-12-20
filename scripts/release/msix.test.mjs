// Package manifest of the Microsoft Store edition (scripts/release/msix.mjs): version mapping,
// the reserved identity, and agreement with the Tauri configuration and the build scripts.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { IDENTITY, TEMPLATE, msixVersion, renderManifest, storeAccepts } from './msix.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const manifest = renderManifest('0.5.0');
const attr = (tag, name) => new RegExp(`<${tag}\\b[^>]*\\s${name}="([^"]*)"`).exec(manifest)?.[1];

describe('MSIX package version', () => {
  it('maps X.Y.Z and its test versions to X.Y.Z.0', () => {
    expect(msixVersion('0.5.0')).toBe('0.5.0.0');
    expect(msixVersion('0.5.0-ci.7')).toBe('0.5.0.0');
    expect(msixVersion('1.2.3-rc.1')).toBe('1.2.3.0');
    expect(msixVersion('65535.0.1')).toBe('65535.0.1.0');
  });

  it('refuses what is no version or too large for a part', () => {
    for (const v of ['0.5', 'v0.5.0', '0.5.0.1', '0.5.0+build', '', '1.65536.0']) expect(() => msixVersion(v), v).toThrow();
  });

  it('knows that Partner Center refuses a first part of 0', () => {
    expect(storeAccepts('0.5.0.0')).toBe(false);
    expect(storeAccepts('1.0.0.0')).toBe(true);
    expect(storeAccepts('10.4.2.0')).toBe(true);
  });
});

describe('AppxManifest.xml', () => {
  it('carries the identity Partner Center reserved and the version of the build', () => {
    expect(attr('Identity', 'Name')).toBe(IDENTITY.name);
    expect(attr('Identity', 'Publisher')).toBe(IDENTITY.publisher);
    expect(attr('Identity', 'Version')).toBe('0.5.0.0');
    expect(attr('Identity', 'ProcessorArchitecture')).toBe('x64');
    expect(manifest).toContain(`<PublisherDisplayName>${IDENTITY.publisherDisplayName}</PublisherDisplayName>`);
    expect(manifest).toContain('<DisplayName>Socinus Studio</DisplayName>');
    expect(readFileSync(TEMPLATE, 'utf8').split('{{VERSION}}')).toHaveLength(2);
    expect(() => renderManifest('0.5.0', '<Identity Version="1.0.0.0"/>')).toThrow();
  });

  it('is a full-trust desktop app for Windows 10 1809 and later', () => {
    expect(attr('TargetDeviceFamily', 'Name')).toBe('Windows.Desktop');
    expect(attr('TargetDeviceFamily', 'MinVersion')).toBe('10.0.17763.0');
    expect(attr('Application', 'EntryPoint')).toBe('Windows.FullTrustApplication');
    expect(manifest).toContain('<rescap:Capability Name="runFullTrust" />');
    // Only what the desktop app needs: full trust, and camera and microphone for the Live Studio
    // (device capabilities after every other capability, as the schema requires).
    expect([...manifest.matchAll(/<(\S*Capability) Name="([^"]+)"/g)].map((m) => `${m[1]} ${m[2]}`)).toEqual([
      'rescap:Capability runFullTrust',
      'DeviceCapability webcam',
      'DeviceCapability microphone',
    ]);
  });

  it('starts the binary the NSIS setup installs, with its scheme and file type', () => {
    const conf = JSON.parse(read('src-tauri/tauri.conf.json'));
    const cargo = read('src-tauri/Cargo.toml');
    const bin = /\[\[bin\]\]\nname = "([^"]+)"\npath = "src\/main.rs"/.exec(cargo)?.[1];
    expect(attr('Application', 'Executable')).toBe(`${bin}.exe`);
    expect(/Category="windows.appExecutionAlias" Executable="([^"]+)"/.exec(manifest)?.[1]).toBe(`${bin}.exe`);
    expect(attr('uap3:Protocol', 'Name')).toBe(conf.plugins['deep-link'].desktop.schemes[0]);
    expect(conf.plugins['deep-link'].desktop.schemes).toHaveLength(1);
    const exts = conf.bundle.fileAssociations.flatMap((a) => a.ext);
    expect([...manifest.matchAll(/<uap:FileType>\.([^<]+)<\/uap:FileType>/g)].map((m) => m[1])).toEqual(exts);
    expect(attr('uap:VisualElements', 'DisplayName')).toBe(conf.productName);
  });

  it('names only images the build script draws', () => {
    const script = read('scripts/release/build-msix.ps1');
    const images = [...manifest.matchAll(/Assets\\([A-Za-z0-9]+)\.png/g)].map((m) => m[1]);
    expect(new Set(images)).toEqual(new Set(['StoreLogo', 'Square150x150Logo', 'Square44x44Logo', 'Wide310x150Logo', 'SmallTile', 'LargeTile']));
    for (const image of images) expect(script, image).toMatch(new RegExp(`'${image}'`));
  });

  it('is well-formed: one root, closed tags, no "--" inside comments', () => {
    for (const c of manifest.matchAll(/<!--([\s\S]*?)-->/g)) expect(c[1]).not.toContain('--');
    const stripped = manifest.replace(/<!--[\s\S]*?-->/g, '').replace(/<\?xml[^>]*\?>/, '');
    const stack = [];
    for (const [, close, name, selfClose] of stripped.matchAll(/<(\/?)([A-Za-z0-9:]+)\b[^>]*?(\/?)>/g)) {
      if (selfClose) continue;
      if (close) expect(stack.pop()).toBe(name);
      else stack.push(name);
    }
    expect(stack).toEqual([]);
    expect(stripped.trim().startsWith('<Package')).toBe(true);
  });
});
