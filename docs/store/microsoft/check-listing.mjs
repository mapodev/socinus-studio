#!/usr/bin/env node
/**
 * Checks the Microsoft Store listing texts (`listing.<lang>.md` next to this file) against the
 * field limits of Partner Center and prints the character counts:
 *
 *   node docs/store/microsoft/check-listing.mjs
 *
 * A field is a heading (`##`/`###`) followed by a ```text block. Characters are counted as Unicode
 * code points. Limits (Microsoft Learn, "Add and edit Store listing info" and "Add additional
 * information" for MSIX apps): description 10,000; short description 1,000 (270 shown in some
 * views); what's new 1,500; product features 20 × 200; additional system requirements 11 × 200 per
 * list; screenshot captions 200; short title 50; sort and voice title 255; keywords 7 terms × 40
 * characters, 21 different words in all; copyright and trademark info 200; additional license terms
 * 10,000; developed by 255. Exits with 1 when a limit is broken. Blocks under "Add when landed" are
 * counted on their own (they are pasted later).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const len = (s) => [...s].length;

/** Heading → [limit per block or per line, kind]. */
const LIMITS = {
  'Product name': [256, 'text'],
  'Short description': [1000, 'text'],
  Description: [10000, 'text'],
  "What's new in this version": [1500, 'text'],
  'Product features': [200, 'lines', 20],
  Screenshots: [200, 'captions', 10],
  Keywords: [40, 'keywords', 7],
  'Short title': [50, 'text'],
  'Sort title': [255, 'text'],
  'Voice title': [255, 'text'],
  'Additional system requirements — Minimum hardware': [200, 'lines', 11],
  'Additional system requirements — Recommended hardware': [200, 'lines', 11],
  'Copyright and trademark info': [200, 'text'],
  'Additional license terms': [10000, 'text'],
  'Developed by': [255, 'text'],
};

/** `{ heading, blocks: [text …] }` in file order. */
function fields(md) {
  const out = [];
  let current = null;
  const re = /^(#{2,3}) (.+)$|^```text\n([\s\S]*?)^```$/gm;
  for (const m of md.matchAll(re)) {
    if (m[2]) {
      current = { heading: m[2].trim(), blocks: [] };
      out.push(current);
    } else if (current) current.blocks.push(m[3].replace(/\n$/, ''));
  }
  return out;
}

let failed = false;
const fail = (msg) => {
  failed = true;
  console.log(`  ✗ ${msg}`);
};

for (const file of readdirSync(here).filter((f) => /^listing\.[a-z]{2}\.md$/.test(f)).sort()) {
  console.log(`\n${file}`);
  const md = readFileSync(join(here, file), 'utf8');
  const landedAt = md.indexOf('## Add when landed');
  const all = fields(md);
  const seen = new Set();
  for (const f of all) {
    const later = landedAt >= 0 && md.indexOf(`## ${f.heading}`) >= landedAt;
    if (later) {
      for (const b of f.blocks) {
        const lines = b.split('\n');
        const longest = Math.max(...lines.map(len));
        console.log(`  (add when landed) ${len(b)} characters, ${lines.length} line(s), longest line ${longest}`);
        if (longest > 200 && lines.length === 1) fail(`add-when-landed feature line over 200 characters`);
      }
      continue;
    }
    const limit = LIMITS[f.heading];
    if (!limit || f.blocks.length === 0) continue;
    seen.add(f.heading);
    const [max, kind, count] = limit;
    const b = f.blocks[0];
    if (kind === 'text') {
      const n = len(b);
      console.log(`  ${f.heading}: ${n} / ${max}${f.heading === 'Short description' && n > 270 ? ' (over the 270 shown in some views)' : ''}`);
      if (n > max) fail(`${f.heading} has ${n} characters, limit ${max}`);
    } else {
      const lines = b.split('\n').filter((l) => l.trim());
      const values = kind === 'captions' ? lines.map((l) => l.split(' | ').slice(1).join(' | ')) : lines;
      const longest = Math.max(...values.map(len));
      let extra = '';
      if (kind === 'keywords') {
        const words = new Set(values.flatMap((v) => v.toLowerCase().split(/\s+/).filter(Boolean)));
        extra = `, ${words.size} different words / 21`;
        if (words.size > 21) fail(`keywords use ${words.size} different words, limit 21`);
      }
      console.log(`  ${f.heading}: ${values.length} / ${count} items, longest ${longest} / ${max}${extra}`);
      if (values.length > count) fail(`${f.heading} has ${values.length} items, limit ${count}`);
      for (const v of values) if (len(v) > max) fail(`${f.heading}: "${v.slice(0, 40)}…" has ${len(v)} characters, limit ${max}`);
      if (kind === 'captions' && values.some((v) => !v)) fail(`${f.heading}: a line without " | caption"`);
    }
  }
  for (const required of ['Product name', 'Description', 'Screenshots']) if (!seen.has(required)) fail(`${required} missing`);
}
process.exit(failed ? 1 : 0);
