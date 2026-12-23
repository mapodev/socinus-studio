#!/usr/bin/env node
/**
 * Third-party licence notices (audit finding C11): writes THIRD-PARTY-NOTICES.md, the file the app
 * shows in Settings > About and ships inside its web bundle.
 *
 *   node scripts/licenses/notices.mjs            write THIRD-PARTY-NOTICES.md
 *   node scripts/licenses/notices.mjs --check    exit 1 when the committed file is out of date
 *
 * Sources (read only, nothing is built):
 *   - Rust: `cargo metadata --locked` for every shipped target (macOS, Windows, Linux); only normal
 *     dependency edges from the app crate, so no dev, build-only or `tools`-feature crates.
 *   - npm: production packages of package-lock.json, read from node_modules.
 *   - Fonts and binaries in the repository that carry their own licence text (BUNDLED_ASSETS).
 * A package without any licence information, with an expression that is not covered by ALLOWED, or
 * without licence text fails the run; reviewed exceptions live in REVIEWED below.
 * The output has no dates and no local paths: identical inputs give identical bytes.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const OUTPUT = join(ROOT, 'THIRD-PARTY-NOTICES.md');

/** Targets the installers are built for (docs/BUILD-INSTALLERS.md); the union of their trees is listed. */
const RUST_TARGETS = [
  'aarch64-apple-darwin',
  'x86_64-apple-darwin',
  'x86_64-pc-windows-msvc',
  'aarch64-pc-windows-msvc',
  'x86_64-unknown-linux-gnu',
  'aarch64-unknown-linux-gnu',
];

/** Licences reviewed as compatible with shipping inside an AGPL application. MPL-2.0 needs the source pointer. */
export const ALLOWED = new Set([
  '0BSD', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'BSL-1.0', 'CC0-1.0', 'ISC', 'MIT', 'MIT-0',
  'MPL-2.0', 'OFL-1.1', 'Unicode-3.0', 'Unicode-DFS-2016', 'Unlicense', 'Zlib', 'LLVM-exception', 'blessing', 'WTFPL',
]);

/**
 * Reviewed exceptions. `skip`: not part of the shipped bundle. `license`: the package has no
 * machine-readable licence; the stated expression was read from its repository by hand.
 */
export const REVIEWED = [
  { eco: 'rust', name: 'sozzini-studio', action: 'skip', reason: 'the application itself (AGPL-3.0-or-later, LICENSE)' },
  { eco: 'npm', name: /^@types\//, action: 'skip', reason: 'type declarations, erased at build time' },
];

/**
 * Build-dependencies whose vendored C sources end up compiled into the app (libsqlite3-sys builds
 * SQLCipher and OpenSSL from them), so their notices belong in the file although they are not
 * linked crates. Every other build-only crate is a tool and is left out.
 */
export const EMBEDDED_BUILD_CRATES = new Set(['sqlcipher-src', 'openssl-src']);

/** Bundled files with their own licence text; every font file must belong to one of the listed families. */
export const BUNDLED_ASSETS = [
  { name: 'Inter', license: 'OFL-1.1', url: 'https://rsms.me/inter/', dir: 'public/fonts', file: 'OFL-Inter.txt', files: /^Inter/ },
  { name: 'Noto Sans Hebrew', license: 'OFL-1.1', url: 'https://fonts.google.com/noto/specimen/Noto+Sans+Hebrew', dir: 'public/fonts', file: 'OFL-NotoSansHebrew.txt', files: /^NotoSansHebrew/ },
  { name: 'Atkinson Hyperlegible Next (web)', license: 'OFL-1.1', url: 'https://github.com/googlefonts/atkinson-hyperlegible-next', dir: 'public/fonts', file: 'OFL-AtkinsonHyperlegibleNext.txt', files: /^AtkinsonHyperlegibleNext/ },
  { name: 'Atkinson Hyperlegible Next (PDF export)', license: 'OFL-1.1', url: 'https://github.com/googlefonts/atkinson-hyperlegible-next', dir: 'src-tauri/src/pdf/fonts', file: 'OFL-AtkinsonHyperlegibleNext.txt', files: /^AtkinsonHyperlegibleNext/ },
  { name: 'Libertinus Serif (PDF export)', license: 'OFL-1.1', url: 'https://github.com/alerque/libertinus', dir: 'src-tauri/src/pdf/fonts', file: 'OFL-LibertinusSerif.txt', files: /^LibertinusSerif/ },
  { name: 'RNNoise and rnnoise-wasm build (Live Studio noise suppression)', license: 'BSD-3-Clause AND Apache-2.0', url: 'https://github.com/xiph/rnnoise', dir: 'src/live/audio', file: 'RNNOISE-LICENSE.txt', files: null },
];
const FONT_DIRS = ['public/fonts', 'src-tauri/src/pdf/fonts'];
const FONT_FILE = /\.(ttf|otf|woff2?)$/i;

const LICENSE_FILE = /^(licen[sc]e|licen[sc]es|copying|copyright|notice|unlicen[sc]e|patents)([-_. ].*)?$/i;
const NOT_TEXT = /\.(rs|js|mjs|cjs|ts|tsx|json|c|h|cc|cpp|py|sh|toml|yml|yaml|html|css|map|sample)$/i;
const SKIP_DIRS = new Set(['target', 'tests', 'test', 'examples', 'benches', 'node_modules', '.git', 'fuzz', 'ci', 'docs', 'doc']);
const MAX_TEXT = 200_000;

// ---------------------------------------------------------------------------------------------
// SPDX expressions

/** Tokens of an SPDX expression; "/" (old crates) counts as OR. */
function tokens(expr) {
  return expr.replace(/\(/g, ' ( ').replace(/\)/g, ' ) ').replace(/\//g, ' OR ').split(/\s+/).filter(Boolean);
}

/** Parses `a OR b AND (c WITH x)` into {op, args} / {id}; AND binds tighter than OR. */
export function parseSpdx(expr) {
  const t = tokens(expr);
  let i = 0;
  const atom = () => {
    const tok = t[i++];
    if (tok === '(') {
      const e = or();
      if (t[i++] !== ')') throw new Error(`unbalanced parentheses in licence expression "${expr}"`);
      return e;
    }
    if (!tok || tok === ')' || /^(AND|OR|WITH)$/i.test(tok)) throw new Error(`cannot parse licence expression "${expr}"`);
    const node = { id: tok.replace(/\+$/, '') };
    if (t[i]?.toUpperCase() === 'WITH') {
      i += 1;
      node.exception = t[i++];
    }
    return node;
  };
  const and = () => {
    const args = [atom()];
    while (t[i]?.toUpperCase() === 'AND') { i += 1; args.push(atom()); }
    return args.length === 1 ? args[0] : { op: 'and', args };
  };
  const or = () => {
    const args = [and()];
    while (t[i]?.toUpperCase() === 'OR') { i += 1; args.push(and()); }
    return args.length === 1 ? args[0] : { op: 'or', args };
  };
  const tree = or();
  if (i !== t.length) throw new Error(`cannot parse licence expression "${expr}"`);
  return tree;
}

/** Whether the expression can be satisfied using only `allowed` identifiers. */
export function satisfiable(node, allowed) {
  if (node.id) return allowed.has(node.id) && (!node.exception || allowed.has(node.exception));
  return node.op === 'and' ? node.args.every((a) => satisfiable(a, allowed)) : node.args.some((a) => satisfiable(a, allowed));
}

/** Whether the package is bound by MPL-2.0: the expression cannot be satisfied without it. */
export function needsMpl(expr) {
  const tree = parseSpdx(expr);
  const without = new Set([...ALLOWED]);
  without.delete('MPL-2.0');
  return !satisfiable(tree, without);
}

// ---------------------------------------------------------------------------------------------
// Text handling

const normalise = (s) => s.replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').replace(/^\n+|\n+$/g, '');
/** Whitespace, quote style and http/https are not part of a text's identity. */
const textKey = (s) => createHash('sha256').update(s.replace(/[\u201c\u201d]/g, '"').replace(/[\u2018\u2019]/g, "'").replace(/https?:/g, 'http:').replace(/\s+/g, ' ').trim()).digest('hex');

/**
 * A plain MIT file (title, copyright lines, standard permission text) becomes {text: permission
 * text, notice: copyright lines}, so the permission text is stored once. Anything else stays whole.
 */
export function canonicalMit(text) {
  const whole = { text, notice: '' };
  if (text.length > 1500 || !/^Permission is hereby granted, free of charge/m.test(text) || /Apache License|GNU|Mozilla|Redistributions/.test(text)) return whole;
  const lines = text.split('\n');
  const at = lines.findIndex((l) => /^Permission is hereby granted/.test(l));
  const head = lines.slice(0, at).map((l) => l.trim()).filter((l) => l && !/^(The )?MIT License$/i.test(l));
  if (!head.length || !head.every((l) => /^Copyright\b|^\(c\)/i.test(l))) return whole;
  return { text: normalise(lines.slice(at).join('\n')), notice: head.join('\n') };
}

/** Splits a file into its standard text and its copyright lines where it is plain Apache-2.0 or MIT. */
const canonical = (text) => {
  const a = canonicalApache(text);
  return a.text !== text || a.notice ? a : canonicalMit(text);
};

const APACHE_START = /Apache License\s+Version 2\.0, January 2004/;
const APACHE_END = 'END OF TERMS AND CONDITIONS';
const APACHE_APPENDIX = /APPENDIX: How to apply[\s\S]*?limitations under the License\./;

/**
 * Apache-2.0 files differ only in the copyright line of their appendix or header: a file that holds
 * nothing but the standard text becomes {text: the standard text, notice: its real copyright lines}
 * (a placeholder "[yyyy] [name of copyright owner]" is not one), so the long text is stored once.
 * Any other file is kept whole.
 */
export function canonicalApache(text) {
  const whole = { text, notice: '' };
  const start = text.search(APACHE_START);
  const marked = text.indexOf(APACHE_END);
  const end = marked >= 0 ? marked + APACHE_END.length : text.indexOf('APPENDIX: How to apply');
  if (start < 0 || end < start || start > 400) return whole;
  const body = text.slice(start, end).replace(/https?:\/\/www\.apache\.org\/licenses\/(LICENSE-2\.0)?/, 'https://www.apache.org/licenses/');
  const tail = text.slice(end).replace(APACHE_APPENDIX, (m) => m.split('\n').filter((l) => /^\s*Copyright/i.test(l)).join('\n'));
  const all = [...text.slice(0, start).split('\n'), ...tail.split('\n')].map((l) => l.trim()).filter(Boolean);
  const copyright = all.filter((l) => /^Copyright\b/i.test(l) && !/yyyy/i.test(l));
  if (all.length !== all.filter((l) => /^Copyright\b/i.test(l)).length) return whole;
  return { text: body, notice: [...new Set(copyright)].join('\n') };
}

/** Licence, notice and copying files of a package folder (a few levels deep, vendored sources included). */
export function collectLicenseFiles(dir, maxDepth = 2) {
  const found = [];
  const walk = (d, depth, inLicenseDir) => {
    let entries;
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = join(d, e.name);
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name) || depth >= maxDepth) continue;
        walk(p, depth + 1, inLicenseDir || /^licen[sc]es?$/i.test(e.name));
      } else if (e.isFile() && (inLicenseDir || LICENSE_FILE.test(e.name)) && !NOT_TEXT.test(e.name)) {
        if (statSync(p).size > MAX_TEXT) throw new Error(`licence file larger than ${MAX_TEXT} bytes needs a review: ${e.name} in ${p.slice(dir.length)}`);
        const { text, notice } = canonical(normalise(readFileSync(p, 'utf8')));
        if (text) found.push({ file: e.name, text, notice });
      }
    }
  };
  walk(dir, 0, false);
  return found;
}

/** Fills `entry.texts` from collected files; the first file name per distinct text is kept as label. */
function dedupeFiles(files) {
  const seen = new Map();
  for (const f of files) if (!seen.has(textKey(f.text) + (f.notice ?? ''))) seen.set(textKey(f.text) + (f.notice ?? ''), f);
  return [...seen.values()];
}

const stripEmail = (s) => s.replace(/\s*<[^>]*>/g, '').trim();

/** How to recognise the text of a licence in a licence file. */
const SIGNATURES = {
  'Apache-2.0': /Apache License\s+Version 2\.0, January 2004[\s\S]*END OF TERMS AND CONDITIONS/,
  'MPL-2.0': /Mozilla Public License Version 2\.0/,
  'BSL-1.0': /Boost Software License - Version 1\.0/,
  'BSD-3-Clause': /Redistributions of source code[\s\S]*Redistributions in binary form[\s\S]*Neither the name/,
  MIT: /^Permission is hereby granted, free of charge/m,
  '0BSD': /^Permission to use, copy, modify, and\/or distribute this software for any purpose with or without fee is hereby granted\.[\s\S]*$/m,
};
const NOT_THIS = { MIT: /Apache License|GNU|Mozilla|Redistributions/, '0BSD': /provided that the above copyright notice/ };
const HAS_HOLDER = new Set(['MIT', 'BSD-3-Clause', '0BSD']);
const COPYRIGHT_LINE = /^\s*(MIT License|The MIT License|\(?Copyright\b|All rights reserved)/i;

/**
 * Standard texts for crates that ship no licence file: the most common licence file of the same
 * licence found in this very tree, without its copyright lines. Where the licence has copyright
 * lines (MIT, BSD), the authors declared in Cargo.toml take their place.
 */
export function standardTexts(entries) {
  const std = {};
  for (const [id, sig] of Object.entries(SIGNATURES)) {
    const votes = new Map();
    for (const e of entries) for (const t of e.files ?? []) {
      if (id === 'Apache-2.0' && t.notice === undefined) continue;
      if (t.text.length > 40_000 || !sig.test(t.text) || NOT_THIS[id]?.test(t.text)) continue;
      const lines = t.text.split('\n');
      const body = normalise(lines.filter((l) => !COPYRIGHT_LINE.test(l)).join('\n'));
      const key = `${lines.length === body.split('\n').length ? 0 : 1}\u0000${body}`;
      votes.set(key, (votes.get(key) ?? 0) + 1);
    }
    const best = [...votes.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0];
    if (best) std[id] = { copyright: HAS_HOLDER.has(id), body: best.slice(2) };
  }
  // Reviewed built-in: no crate of this tree ships a 0BSD file (only roman-numerals-rs needs it, and it offers CC0-1.0 too).
  std['0BSD'] ??= { copyright: true, body: 'Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted.\n\nTHE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.' };
  return std;
}

/** Synthesised text for one package without a licence file, or null when no standard text fits. */
export function synthesise(entry, std) {
  const ids = [];
  const collect = (n) => (n.id ? ids.push(n.id) : n.args.forEach(collect));
  collect(parseSpdx(entry.license));
  const holders = (entry.authors ?? []).map(stripEmail).filter(Boolean).join(', ') || `${entry.name} contributors`;
  const out = ids.filter((id) => std[id]).map((id) => ({
    file: `${id} (standard text)`,
    text: std[id].body,
    notice: `Copyright (c) ${holders}`,
  }));
  return out.length ? out : null;
}

// ---------------------------------------------------------------------------------------------
// Collecting

const reviewed = (eco, name) => REVIEWED.find((r) => r.eco === eco && (r.name instanceof RegExp ? r.name.test(name) : r.name === name));

function cargoMetadata(target) {
  return JSON.parse(execFileSync('cargo', ['metadata', '--format-version', '1', '--locked', '--manifest-path', join(ROOT, 'src-tauri/Cargo.toml'), '--filter-platform', target], { encoding: 'utf8', maxBuffer: 1 << 29, stdio: ['ignore', 'pipe', 'inherit'] }));
}

/** Normal-dependency closure of the app crate for one target. */
export function normalClosure(meta) {
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
  const seen = new Set();
  const stack = [meta.resolve.root];
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    for (const d of nodes.get(id).deps) {
      if (d.dep_kinds.some((k) => k.kind === null)) stack.push(d.pkg);
      else if (d.dep_kinds.some((k) => k.kind === 'build') && EMBEDDED_BUILD_CRATES.has(meta.packages.find((p) => p.id === d.pkg).name)) stack.push(d.pkg);
    }
  }
  return seen;
}

const gitUrl = (u) => (typeof u === 'object' ? u?.url : u)?.replace(/^git\+/, '').replace(/^git:\/\//, 'https://').replace(/^ssh:\/\/git@/, 'https://').replace(/^git@github\.com:/, 'https://github.com/').replace(/\.git$/, '').replace(/#.*$/, '');

function collectRust() {
  const pkgs = new Map();
  for (const target of RUST_TARGETS) {
    const meta = cargoMetadata(target);
    const byId = new Map(meta.packages.map((p) => [p.id, p]));
    for (const id of normalClosure(meta)) {
      const p = byId.get(id);
      pkgs.set(`${p.name}@${p.version}`, p);
    }
  }
  const out = [];
  for (const p of pkgs.values()) {
    if (reviewed('rust', p.name)?.action === 'skip') continue;
    const dir = dirname(p.manifest_path);
    out.push({
      eco: 'rust', name: p.name, version: p.version, license: p.license ?? null, authors: p.authors,
      repo: p.repository ?? p.homepage ?? null,
      page: `https://crates.io/crates/${p.name}/${p.version}`,
      source: `https://static.crates.io/crates/${p.name}/${p.name}-${p.version}.crate`,
      files: collectLicenseFiles(dir, 2),
    });
  }
  return out;
}

function collectNpm() {
  const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8'));
  const out = [];
  for (const [path, info] of Object.entries(lock.packages)) {
    if (!path || info.dev || info.devOptional || info.link) continue;
    const name = path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);
    if (reviewed('npm', name)?.action === 'skip') continue;
    const dir = join(ROOT, path);
    if (!existsSync(join(dir, 'package.json'))) throw new Error(`npm package ${name} is in package-lock.json but not installed (run npm ci): ${path}`);
    const pj = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const lic = pj.license ?? pj.licenses ?? info.license ?? null;
    const license = typeof lic === 'string' ? lic : Array.isArray(lic) ? lic.map((l) => l.type ?? l).join(' OR ') : lic?.type ?? null;
    out.push({
      eco: 'npm', name, version: info.version, license, authors: [],
      repo: gitUrl(pj.repository) ?? pj.homepage ?? null,
      page: `https://www.npmjs.com/package/${name}/v/${info.version}`,
      source: info.resolved ?? `https://www.npmjs.com/package/${name}/v/${info.version}`,
      files: collectLicenseFiles(dir, 1),
    });
  }
  return out;
}

function collectAssets() {
  const out = [];
  for (const a of BUNDLED_ASSETS) {
    const p = join(ROOT, a.dir, a.file);
    if (!existsSync(p)) throw new Error(`licence text of bundled asset "${a.name}" is missing: ${a.dir}/${a.file}`);
    out.push({ eco: 'asset', name: a.name, version: '', license: a.license, authors: [], repo: a.url, files: [{ file: a.file, text: normalise(readFileSync(p, 'utf8')) }] });
  }
  for (const dir of FONT_DIRS) {
    for (const f of readdirSync(join(ROOT, dir)).filter((n) => FONT_FILE.test(n))) {
      if (!BUNDLED_ASSETS.some((a) => a.dir === dir && a.files?.test(f))) throw new Error(`font ${dir}/${f} has no licence text in BUNDLED_ASSETS`);
    }
  }
  return out;
}

/** Validates licence data, adds standard texts, returns the entries ready for rendering. */
export function prepare(entries) {
  const std = standardTexts(entries);
  const problems = [];
  const fileless = [];
  for (const e of entries) {
    const label = `${e.eco}:${e.name}@${e.version}`;
    if (!e.license) {
      problems.push(`${label}: no licence information (add the licence to REVIEWED with a reason after reading its repository)`);
      continue;
    }
    let tree;
    try { tree = parseSpdx(e.license); } catch (err) { problems.push(`${label}: ${err.message}`); continue; }
    if (!satisfiable(tree, ALLOWED)) { problems.push(`${label}: licence "${e.license}" is not in the reviewed list (ALLOWED); review it, especially copyleft`); continue; }
    e.mpl = needsMpl(e.license);
    e.texts = dedupeFiles(e.files);
    if (!e.texts.length) {
      const synth = synthesise(e, std);
      if (!synth) { problems.push(`${label}: "${e.license}" without any licence text in its source and no standard text available`); continue; }
      e.texts = synth;
      fileless.push(e);
    }
  }
  if (problems.length) throw new Error(`licence data incomplete:\n  ${problems.join('\n  ')}`);
  return { entries, fileless };
}

// ---------------------------------------------------------------------------------------------
// Grouping and rendering

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const ECO = { rust: 'Rust crates', npm: 'npm packages', asset: 'Bundled fonts and binaries' };
const ECO_ORDER = ['rust', 'npm', 'asset'];
const label = (e) => (e.version ? `${e.name} ${e.version}` : e.name);

/** Identical texts once, each with the packages that use it. Order: most users first, then by text. */
export function groupTexts(entries) {
  const groups = new Map();
  for (const e of entries) {
    for (const t of e.texts) {
      const k = textKey(t.text);
      if (!groups.has(k)) groups.set(k, { text: t.text, users: [], notices: [] });
      const g = groups.get(k);
      if (!g.users.includes(e)) g.users.push(e);
      if (t.notice) g.notices.push({ user: e, notice: t.notice });
    }
  }
  const list = [...groups.values()];
  for (const g of list) g.notices.sort((a, b) => cmp(a.user.name, b.user.name) || cmp(a.user.version, b.user.version) || cmp(a.notice, b.notice));
  for (const g of list) g.users.sort((a, b) => cmp(ECO_ORDER.indexOf(a.eco), ECO_ORDER.indexOf(b.eco)) || cmp(a.name, b.name) || cmp(a.version, b.version));
  list.sort((a, b) => b.users.length - a.users.length || cmp(a.text, b.text));
  return list;
}

const fence = (text) => {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const f = '`'.repeat(longest + 1);
  return `${f}text\n${text}\n${f}`;
};

export function render({ entries, fileless }) {
  const sorted = [...entries].sort((a, b) => cmp(ECO_ORDER.indexOf(a.eco), ECO_ORDER.indexOf(b.eco)) || cmp(a.name, b.name) || cmp(a.version, b.version));
  const groups = groupTexts(sorted);
  const ids = new Map(groups.map((g, i) => [g, i + 1]));
  const textIds = (e) => groups.filter((g) => g.users.includes(e)).map((g) => ids.get(g));
  const mpl = sorted.filter((e) => e.mpl);
  const out = [];
  out.push('# Third-party notices', '');
  out.push('Socinus Studio is licensed under the GNU Affero General Public License v3.0 or later (`LICENSE`, `LICENSING.md`). It includes the third-party software listed below. Each component remains under its own licence; the licence and notice texts follow, each distinct text once with the components that use it. Generated by `scripts/licenses/notices.mjs`; do not edit by hand.', '');
  out.push('Content, open data sets, Bible editions and the meaning-search model are covered separately in `LICENSING.md` and in the About section of the application.', '');
  out.push('## Overview', '');
  out.push('| Group | Components |', '|---|---|');
  for (const eco of ECO_ORDER) out.push(`| ${ECO[eco]} | ${sorted.filter((e) => e.eco === eco).length} |`);
  out.push('', 'Licence expressions as declared by the packages:', '');
  const byLicense = new Map();
  for (const e of sorted) byLicense.set(e.license, (byLicense.get(e.license) ?? 0) + 1);
  out.push('| Licence expression | Components |', '|---|---|');
  for (const [l, n] of [...byLicense.entries()].sort((a, b) => b[1] - a[1] || cmp(a[0], b[0]))) out.push(`| ${l} | ${n} |`);
  out.push('');
  if (mpl.length) {
    out.push('## Source code of MPL-2.0 components', '');
    out.push('These components are licensed under the Mozilla Public License 2.0. They are used unmodified, in the exact versions below; their source code is available from the links (the `.crate` or package archive is the complete source of that version).', '');
    out.push('| Component | Version | Source of this version | Repository |', '|---|---|---|---|');
    for (const e of mpl) out.push(`| ${e.name} | ${e.version} | ${e.source} | ${e.repo ?? e.page} |`);
    out.push('');
  }
  out.push('## Components', '');
  for (const eco of ECO_ORDER) {
    out.push(`### ${ECO[eco]}`, '', '| Component | Licence | Repository | Texts |', '|---|---|---|---|');
    for (const e of sorted.filter((x) => x.eco === eco)) out.push(`| ${label(e)} | ${e.license} | ${e.repo ?? e.page ?? ''} | ${textIds(e).join(', ')} |`);
    out.push('');
  }
  if (fileless.length) {
    out.push('### Crates without a licence file', '', 'The source packages of these crates carry no licence file. Their licence is the one declared in `Cargo.toml` (column above); the standard text of that licence is given, with the authors declared in `Cargo.toml` as copyright holders.', '');
    for (const e of [...fileless].sort((a, b) => cmp(a.name, b.name) || cmp(a.version, b.version))) out.push(`- ${label(e)}`);
    out.push('');
  }
  out.push('## Licence texts', '');
  groups.forEach((g, i) => {
    const first = g.text.split('\n').find((l) => l.trim())?.trim() ?? '';
    const title = /^Apache License/.test(first) ? 'Apache License 2.0' : /^Permission is hereby granted, free of charge/.test(first) ? 'MIT License (permission text)' : first.slice(0, 100);
    out.push(`### ${i + 1}. ${title}`, '', `Used by ${g.users.length}: ${g.users.map(label).join(', ')}`, '');
    if (g.notices.length) out.push('Copyright lines of these components:', '', ...g.notices.map((n) => `- ${label(n.user)}: ${n.notice.replace(/\n/g, ' / ')}`), '');
    out.push(fence(g.text), '');
  });
  return `${out.join('\n').trimEnd()}\n`;
}

export function generate() {
  return render(prepare([...collectRust(), ...collectNpm(), ...collectAssets()]));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  let text;
  try {
    text = generate();
  } catch (e) {
    console.error(`notices: ${e.message}`);
    process.exit(1);
  }
  if (check) {
    const current = existsSync(OUTPUT) ? readFileSync(OUTPUT, 'utf8').replace(/\r\n/g, '\n') : '';
    if (current !== text) {
      console.error('notices: THIRD-PARTY-NOTICES.md is out of date; run `node scripts/licenses/notices.mjs` and commit the result');
      process.exit(1);
    }
    console.log('notices: THIRD-PARTY-NOTICES.md is up to date');
  } else {
    writeFileSync(OUTPUT, text);
    console.log(`notices: wrote THIRD-PARTY-NOTICES.md (${Buffer.byteLength(text)} bytes)`);
  }
}
