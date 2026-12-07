#!/usr/bin/env node
// Dispute dossiers ("Streitstellen", ADR 0085/0100 of Socinus Bible) for Socinus Studio.
//
// Two outputs (decision record: docs/adr/0002-dispute-dossiers.md):
// - Index (default): `src-tauri/data/dossiers.json`, committed: id, group, canon range (KJV
//   numbering), passage label, title and the one-sentence question in DE/EN/PL. These are link
//   texts (menus, context rail, reader badges, slides) and ship in the binary.
// - Full (`--full`): every field of every dossier (readings, arguments, key-term notes, text note,
//   background, compare passages, related dossiers) as JSON on **stdout only**. `studio-pack
//   --dossiers <checkout>` calls this and encrypts the result into `dossiers.szdb`; the full texts
//   never land in the repository or in a plaintext file.
//
// Usage: node scripts/import-dossiers.mjs [--full] [<socinus-bible checkout>]   (default ~/Projekte/socinus-bible)
// Uses the `tsx` of the checkout, else the one of ~/Projekte/socinus-bible (worktrees often lack node_modules).

import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const full = args.includes('--full');
const main = join(homedir(), 'Projekte/socinus-bible');
const bible = resolve(args.find((a) => !a.startsWith('--')) ?? main);
const src = join(bible, 'apps/mobile/src/dossiers');
const tsx = [join(bible, 'node_modules/.bin/tsx'), join(main, 'node_modules/.bin/tsx')].find((p) => existsSync(p));
if (!tsx) throw new Error(`tsx not found in ${bible} or ${main} (npm ci there first)`);

const groupsN = [1, 2, 3, 4, 5, 6, 7, 8];
const program = `
import { DOSSIER_GROUPS, DOSSIER_PLAN } from ${JSON.stringify(join(src, 'plan.ts'))};
${groupsN.map((n) => `import { G${n} } from ${JSON.stringify(join(src, `data/g${n}.ts`))};`).join('\n')}
const content = new Map([${groupsN.map((n) => `...G${n}`).join(', ')}].map((d) => [d.id, d]));
const pick = (l) => ({ de: l.de, en: l.en, pl: l.pl });
const reading = (r) => ({ summary: pick(r.summary), arguments: r.arguments.map((a) => ({ kind: a.kind, text: pick(a.text) })) });
const groups = DOSSIER_GROUPS.map((g) => ({ id: g.id, title: pick(g.title) }));
const FULL = ${full};
const dossiers = DOSSIER_PLAN.filter((p) => content.has(p.id)).map((p) => {
  const c = content.get(p.id);
  const index = { id: p.id, group: p.group, canonFrom: p.canonFrom, canonTo: p.canonTo, label: pick(p.label), title: pick(c.title), question: pick(c.question) };
  if (!FULL) return index;
  return {
    ...index,
    focus: p.focus,
    keyTerms: c.keyTerms.map((k) => ({ testament: k.testament, strong: k.strong, note: pick(k.note) })),
    textNote: c.textNote ? pick(c.textNote) : null,
    common: reading(c.common),
    socinian: reading(c.socinian),
    background: c.background ? pick(c.background) : null,
    compare: (c.compare ?? []).map((r) => ({ canonFrom: r.canonFrom, canonTo: r.canonTo })),
    related: [...c.related],
  };
});
process.stdout.write(JSON.stringify({ groups, dossiers }));
`;

const out = execFileSync(tsx, ['--eval', program], { cwd: bible, encoding: 'utf8', maxBuffer: 1 << 26 });
const data = JSON.parse(out);
let commit = 'unknown';
try {
  commit = execFileSync('git', ['-C', bible, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
} catch {
  // not a git checkout: keep "unknown"
}
const source = `socinus-bible@${commit} apps/mobile/src/dossiers`;
if (full) {
  process.stdout.write(JSON.stringify({ source, ...data }));
} else {
  const file = join(root, 'src-tauri/data/dossiers.json');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ source, ...data }, null, 1) + '\n');
  console.log(`${data.dossiers.length} dossiers in ${data.groups.length} groups → ${file}`);
}
