#!/usr/bin/env node
// Imports the index of the dispute dossiers ("Streitstellen", ADR 0085/0100 of Socinus Bible) into
// `src-tauri/data/dossiers.json`: id, group, canon range (KJV numbering), passage label, title and
// the one-sentence question in DE/EN/PL. The dossier texts are the app's own short formulations,
// not work text, so they are not protected content; the full dossier pages follow in 1.1 (B09).
//
// Usage: node scripts/import-dossiers.mjs [<socinus-bible checkout>]   (default ~/Projekte/socinus-bible)
// Needs `npm ci` in the Socinus Bible checkout (uses its `tsx`).

import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const bible = resolve(process.argv[2] ?? join(homedir(), 'Projekte/socinus-bible'));
const src = join(bible, 'apps/mobile/src/dossiers');
const tsx = join(bible, 'node_modules/.bin/tsx');

const program = `
import { DOSSIER_GROUPS, DOSSIER_PLAN } from ${JSON.stringify(join(src, 'plan.ts'))};
${[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `import { G${n} } from ${JSON.stringify(join(src, `data/g${n}.ts`))};`).join('\n')}
const content = new Map([${[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `...G${n}`).join(', ')}].map((d) => [d.id, d]));
const pick = (l) => ({ de: l.de, en: l.en, pl: l.pl });
const groups = DOSSIER_GROUPS.map((g) => ({ id: g.id, title: pick(g.title) }));
const dossiers = DOSSIER_PLAN.filter((p) => content.has(p.id)).map((p) => {
  const c = content.get(p.id);
  return { id: p.id, group: p.group, canonFrom: p.canonFrom, canonTo: p.canonTo, label: pick(p.label), title: pick(c.title), question: pick(c.question) };
});
process.stdout.write(JSON.stringify({ groups, dossiers }));
`;

const out = execFileSync(tsx, ['--eval', program], { cwd: bible, encoding: 'utf8', maxBuffer: 1 << 24 });
const data = JSON.parse(out);
const commit = execFileSync('git', ['-C', bible, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
const file = join(root, 'src-tauri/data/dossiers.json');
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, JSON.stringify({ source: `socinus-bible@${commit} apps/mobile/src/dossiers`, ...data }, null, 1) + '\n');
console.log(`${data.dossiers.length} dossiers in ${data.groups.length} groups → ${file}`);
