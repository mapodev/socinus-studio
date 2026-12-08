#!/usr/bin/env node
// Imports the study data of Socinus Bible (milestone 0.6, decision D1) into bundled JSON:
//   src/panels/plans/plans.json     reading plans (ADR 0019/0073): canon ranges per day, verse counts, and for
//                                   "socinian-core-30" the rank and the number of work passages per day (B18)
//   src/panels/topics/topics.json   topic paths (ADR 0081): title, question, intro, stations with passages,
//                                   the "why" sentence and the work anchor (work slug, section slug, block ordinal)
//   src/panels/persons/history.json persons & history (ADR 0082/0099): life pictures, timeline, places, map geometry
//   public/history/<id>.jpg, <id>-rund.jpg  public-domain portraits (Rijksmuseum, Public Domain Mark)
// All texts are the app's own formulations, never work text; work anchors are identifiers only.
//
// Usage: node scripts/import-study.mjs [<socinus-bible checkout>]   (default ~/Projekte/socinus-bible)
// Needs `npm ci` in the Socinus Bible checkout (uses its `tsx`).

import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const bible = resolve(process.argv[2] ?? join(homedir(), 'Projekte/socinus-bible'));
const mobile = join(bible, 'apps/mobile/src');
const tsx = join(bible, 'node_modules/.bin/tsx');
const commit = execFileSync('git', ['-C', bible, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
const LANGS = ['de', 'en', 'pl'];
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const pick = (l) => Object.fromEntries(LANGS.map((k) => [k, l[k]]));
const write = (rel, data) => {
  const file = join(root, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data) + '\n');
  return file;
};

// ---- reading plans -------------------------------------------------------------------------------
const PLAN_IDS = ['bible-year', 'bible-year-ot-nt', 'nt-90', 'gospels-30', 'psalms-30', 'proverbs-31', 'socinian-core-30'];
const i18n = Object.fromEntries(LANGS.map((l) => [l, readJson(join(mobile, `i18n/${l}.json`)).study.plans]));
const plans = PLAN_IDS.map((id) => {
  const raw = readJson(join(mobile, `study/plans/data/${id}.json`));
  if (raw.id !== id) throw new Error(`plan file ${id} holds ${raw.id}`);
  return {
    id,
    title: Object.fromEntries(LANGS.map((l) => [l, i18n[l][id].title])),
    description: Object.fromEntries(LANGS.map((l) => [l, i18n[l][id].description])),
    days: raw.days.map((d) => ({
      v: d.v,
      r: d.r.map((r) => [r.f, r.t]),
      ...(d.rank === undefined ? {} : { rank: d.rank }),
      ...(d.refs === undefined ? {} : { refs: { de: d.refs.de, en: d.refs.en } }),
    })),
  };
});
const planFile = write('src/panels/plans/plans.json', { source: `socinus-bible@${commit} apps/mobile/src/study/plans`, plans });

// ---- topic paths ---------------------------------------------------------------------------------
const pathsRaw = readJson(join(mobile, 'themePaths/data/paths.json'));
const readings = readJson(join(mobile, 'themePaths/data/readings.json')).readings;
const anchor = (a) => (a ? { section: a.section, block: a.block } : undefined);
const paths = pathsRaw.paths.map((p) => ({
  id: p.id,
  title: pick(p.title),
  question: pick(p.question),
  intro: pick(p.intro),
  stations: p.stations.map((s) => ({
    id: s.id,
    refs: s.refs.map((key) => {
      const r = readings[key];
      if (!r) throw new Error(`reading ${key} missing in readings.json`);
      return [r.f, r.t];
    }),
    ...(s.work ? { work: { slug: s.work.slug, de: anchor(s.work.de), en: anchor(s.work.en), ...(s.work.pl ? { pl: anchor(s.work.pl) } : {}) } } : {}),
    why: pick(s.why),
  })),
}));
const topicFile = write('src/panels/topics/topics.json', { source: `socinus-bible@${commit} apps/mobile/src/themePaths`, paths });

// ---- persons & history ---------------------------------------------------------------------------
const program = `
import { PERSONS } from ${JSON.stringify(join(mobile, 'history/persons.ts'))};
import { TIMELINE } from ${JSON.stringify(join(mobile, 'history/timeline.ts'))};
import { PLACES } from ${JSON.stringify(join(mobile, 'history/places.ts'))};
import * as G from ${JSON.stringify(join(mobile, 'history/mapGeometry.ts'))};
const places = PLACES.map((p) => ({ ...p, ...G.project(p.lon, p.lat), side: G.LABEL_SIDE[p.id] }));
const map = { width: G.MAP_WIDTH, height: G.MAP_HEIGHT, seas: G.SEA_PATHS, islands: G.ISLAND_PATHS, rivers: G.RIVER_PATHS };
process.stdout.write(JSON.stringify({ persons: PERSONS, timeline: TIMELINE, places, map }));
`;
const history = JSON.parse(execFileSync(tsx, ['--eval', program], { cwd: bible, encoding: 'utf8', maxBuffer: 1 << 24 }));

// portraits.ts requires image files (React Native), so its metadata is read from the source text.
const portraitSrc = readFileSync(join(mobile, 'history/portraits.ts'), 'utf8');
const visscher = /const VISSCHER: Localized = \{\s*de: '([^']+)',\s*en: '([^']+)',\s*pl: '([^']+)'/.exec(portraitSrc);
const portraits = {};
for (const m of portraitSrc.matchAll(/\n  (\w+): \{\n([\s\S]*?)\n  \},/g)) {
  const [, id, body] = m;
  const aspect = /fullAspect: (\d+) \/ (\d+)/.exec(body);
  const date = /date: '([^']+)'/.exec(body);
  const object = /objectNumber: '([^']+)'/.exec(body);
  const own = /technique: \{ de: '([^']+)', en: '([^']+)', pl: '([^']+)' \}/.exec(body);
  const tech = own ?? (/technique: VISSCHER/.test(body) ? visscher : null);
  if (!aspect || !date || !object || !tech) throw new Error(`portrait ${id}: metadata not recognised`);
  portraits[id] = { technique: { de: tech[1], en: tech[2], pl: tech[3] }, date: date[1], objectNumber: object[1] };
  for (const suffix of ['', '-rund']) {
    const name = `${id}${suffix}.jpg`;
    mkdirSync(join(root, 'public/history'), { recursive: true });
    copyFileSync(join(bible, 'apps/mobile/assets/history', name), join(root, 'public/history', name));
  }
}
const historyFile = write('src/panels/persons/history.json', {
  source: `socinus-bible@${commit} apps/mobile/src/history (portraits: Rijksmuseum Amsterdam, Public Domain Mark)`,
  ...history,
  portraits,
});

console.log(`${plans.length} plans → ${planFile}`);
console.log(`${paths.length} topic paths, ${paths.reduce((n, p) => n + p.stations.length, 0)} stations → ${topicFile}`);
console.log(
  `${history.persons.length} persons, ${history.timeline.length} events, ${history.places.length} places, ${Object.keys(portraits).length} portraits → ${historyFile}`,
);
