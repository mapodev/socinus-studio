#!/usr/bin/env node
/**
 * Checks the Mac App Store listing (`listing.<lang>.md`, `review-notes.md` and the screenshots next to
 * this file) against the limits of App Store Connect and prints the counts:
 *
 *   node docs/store/apple-mac/check-listing.mjs            # texts and screenshots
 *   node docs/store/apple-mac/check-listing.mjs --online   # also asks every URL for a 200
 *
 * A field is a heading (`##`/`###`) followed by a ```text block. Characters are counted as Unicode
 * code points, keywords as UTF-8 bytes. Limits (App Store Connect Help, "App information" and
 * "Platform version information"): name 2–30, subtitle 30, promotional text 170, description 4,000,
 * keywords 100 bytes, what's new 4,000, review notes 4,000; URLs with their protocol. Screenshots
 * ("Screenshot specifications"): 1 to 10 per language, PNG or JPEG, 16:10 at 1280 × 800,
 * 1440 × 900, 2560 × 1600 or 2880 × 1800, no alpha channel. Exits with 1 when a limit is broken.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const online = process.argv.includes('--online');
const chars = (s) => [...s].length;
const bytes = (s) => Buffer.byteLength(s, 'utf8');

/** Heading → [kind, limit]. */
const FIELDS = {
  Name: ['text', 30],
  Subtitle: ['text', 30],
  'Promotional text': ['text', 170],
  Description: ['text', 4000],
  Keywords: ['keywords', 100],
  "What's New in This Version": ['text', 4000],
  'Support URL': ['url'],
  'Marketing URL': ['url'],
  'Privacy Policy URL': ['url'],
  Copyright: ['text', 200],
  Screenshots: ['screenshots', 10],
};
const REQUIRED = ['Name', 'Description', 'Keywords', 'Support URL', 'Privacy Policy URL', 'Screenshots'];
const SIZES = new Set(['1280x800', '1440x900', '2560x1600', '2880x1800']);

/** `{ heading, blocks: [text …] }` in file order. */
function fields(md) {
  const out = [];
  let current = null;
  for (const m of md.matchAll(/^(#{2,3}) (.+)$|^```text\n([\s\S]*?)^```$/gm)) {
    if (m[2]) {
      current = { heading: m[2].trim(), blocks: [] };
      out.push(current);
    } else if (current) current.blocks.push(m[3].replace(/\n$/, ''));
  }
  return out;
}

/** Width, height and whether the PNG can hold transparency (alpha colour type or a tRNS chunk). */
function png(path) {
  const b = readFileSync(path);
  if (b.readUInt32BE(0) !== 0x89504e47) return null;
  const type = b[25];
  let alpha = type === 4 || type === 6;
  for (let at = 8; at + 8 <= b.length; ) {
    const len = b.readUInt32BE(at);
    const name = b.toString('latin1', at + 4, at + 8);
    if (name === 'tRNS') alpha = true;
    if (name === 'IEND') break;
    at += 12 + len;
  }
  return { size: `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`, alpha };
}

let failed = false;
const fail = (msg) => {
  failed = true;
  console.log(`  ✗ ${msg}`);
};
const urls = new Set();

for (const file of readdirSync(here).filter((f) => /^listing\.[a-z]{2}\.md$/.test(f)).sort()) {
  const lang = file.split('.')[1];
  console.log(`\n${file}`);
  const seen = new Map();
  for (const f of fields(readFileSync(join(here, file), 'utf8'))) {
    const spec = FIELDS[f.heading];
    if (!spec || f.blocks.length === 0) continue;
    const b = f.blocks[0];
    seen.set(f.heading, b);
    const [kind, max] = spec;
    if (kind === 'text') {
      console.log(`  ${f.heading}: ${chars(b)} / ${max}`);
      if (chars(b) > max) fail(`${f.heading} has ${chars(b)} characters, limit ${max}`);
      if (f.heading === 'Name' && chars(b) < 2) fail('Name needs at least 2 characters');
    } else if (kind === 'keywords') {
      const terms = b.split(',');
      console.log(`  Keywords: ${bytes(b)} / ${max} bytes, ${terms.length} terms`);
      if (bytes(b) > max) fail(`Keywords have ${bytes(b)} bytes, limit ${max}`);
      if (b.includes('\n')) fail('Keywords must be one line');
      if (terms.some((t) => t !== t.trim() || !t)) fail('Keywords: empty term or a space around a comma (wastes bytes)');
      const lower = terms.map((t) => t.toLowerCase());
      if (new Set(lower).size !== lower.length) fail('Keywords: a term appears twice');
    } else if (kind === 'url') {
      console.log(`  ${f.heading}: ${b}`);
      if (!/^https:\/\/[^\s]+$/.test(b)) fail(`${f.heading} must be one https URL with its protocol`);
      urls.add(b);
    } else if (kind === 'screenshots') {
      const names = b.split('\n').map((l) => l.trim()).filter(Boolean);
      console.log(`  Screenshots: ${names.length} / ${max}`);
      if (names.length < 1 || names.length > max) fail(`Screenshots: ${names.length}, allowed 1 to ${max}`);
      for (const n of names) {
        const path = join(here, 'screenshots', lang, n);
        if (!existsSync(path)) {
          fail(`screenshot ${lang}/${n} missing`);
          continue;
        }
        const info = png(path);
        if (!info) fail(`${lang}/${n} is not a PNG`);
        else {
          if (!SIZES.has(info.size)) fail(`${lang}/${n} is ${info.size}, not a Mac size`);
          if (info.alpha) fail(`${lang}/${n} has an alpha channel`);
        }
      }
      const files = existsSync(join(here, 'screenshots', lang)) ? readdirSync(join(here, 'screenshots', lang)).filter((f) => f.endsWith('.png')) : [];
      for (const f of files) if (!names.includes(f)) fail(`${lang}/${f} is not listed`);
    }
  }
  for (const r of REQUIRED) if (!seen.has(r)) fail(`${r} missing`);
}

const notes = join(here, 'review-notes.md');
if (existsSync(notes)) {
  console.log('\nreview-notes.md');
  for (const f of fields(readFileSync(notes, 'utf8')).filter((x) => x.blocks.length)) {
    const n = chars(f.blocks[0]);
    console.log(`  ${f.heading}: ${n} / 4000`);
    if (n > 4000) fail(`review notes "${f.heading}" have ${n} characters, limit 4000`);
  }
}

if (online) {
  console.log('\nURLs');
  for (const u of urls) {
    const r = await fetch(u, { method: 'GET', redirect: 'follow' }).catch((e) => ({ status: String(e.message) }));
    console.log(`  ${r.status} ${u}`);
    if (r.status !== 200) fail(`${u} answered ${r.status}`);
  }
}
process.exit(failed ? 1 : 0);
