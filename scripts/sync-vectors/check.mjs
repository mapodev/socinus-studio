#!/usr/bin/env node
// Checks every vector in docs/sync/vectors against the reference implementation (ref.mjs, sim.mjs)
// and recomputes all canonical hashes, so the vectors are proven consistent with each other and
// with docs/sync/SPEC.md. Node built-ins only.
//
//   node scripts/sync-vectors/check.mjs          check (exit 1 on any failure)
//   node scripts/sync-vectors/check.mjs --fix    also fill empty hash fields ("") and write the
//                                                generated .sscloud files; hand-written expected
//                                                states are never changed
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as R from './ref.mjs';
import { Device, Provider, mergeWithConflicts } from './sim.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SYNC = join(ROOT, 'docs', 'sync');
const VEC = join(SYNC, 'vectors');
const FIX = process.argv.includes('--fix');
const cat = R.loadCatalogue(join(SYNC, 'catalogue.json'));

const failures = [];
let checks = 0;
let fixed = 0;
const ok = (cond, where, msg) => {
  checks += 1;
  if (!cond) failures.push(`${where}: ${msg}`);
  return cond;
};
const same = (a, b) => R.canon(a) === R.canon(b);
const errCode = (fn) => {
  try {
    fn();
    return null;
  } catch (e) {
    if (e instanceof R.SyncError) return e.code;
    throw e;
  }
};
/** Compares or (with --fix and an empty expected value) fills `obj[field]`. */
function pin(obj, field, actual, where) {
  if (obj[field] === '' && FIX) {
    obj[field] = actual;
    fixed += 1;
    return true;
  }
  return ok(obj[field] === actual, where, `${field}: expected ${JSON.stringify(obj[field])}, got ${JSON.stringify(actual)}`);
}
function permutations(xs) {
  if (xs.length <= 1) return [xs];
  return xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]));
}
/** The expected state must already be in normal form, so it reads exactly as written. */
function expectedState(json, where) {
  const s = R.stateFromJson(json);
  ok(same(R.stateToJson(s), json ?? {}), where, 'expected state is not in normal form (§5.3)');
  return s;
}
function checkState(actual, v, where, field = 'expected', hashField = 'stateHash') {
  const exp = expectedState(v[field], where);
  ok(same(R.stateToJson(actual), R.stateToJson(exp)), where, `merged state differs from ${field}:\n    got ${R.canon(R.stateToJson(actual))}`);
  pin(v, hashField, R.stateHash(actual), where);
}

// ---- handlers per vector kind ----------------------------------------------------------------

const handlers = {
  canon(v, w) {
    for (const [i, c] of v.cases.entries()) {
      const at = `${w}#${i}`;
      if ('raw' in c) {
        const code = errCode(() => R.parseCanonical(c.raw));
        ok(code === (c.error ?? null), at, `parse: expected ${c.error ?? 'ok'}, got ${code}`);
        continue;
      }
      if (c.error) {
        ok(errCode(() => R.canon(c.value)) === c.error, at, 'expected ' + c.error);
        continue;
      }
      ok(R.canon(c.value) === c.canonical, at, `canonical: got ${R.canon(c.value)}`);
      pin(c, 'sha256', R.sha256hex(Buffer.from(c.canonical, 'utf8')), at);
    }
  },
  hlc(v, w) {
    for (const [i, c] of v.cases.entries()) {
      const at = `${w}#${i} ${c.op}`;
      const clock = c.state ? new R.Clock(c.dev, c.state.l, c.state.c) : null;
      if (c.op === 'parse') ok(errCode(() => R.hlcParse(c.h)) === (c.error ?? null), at, 'parse');
      else if (c.op === 'order') ok(Math.sign(c.a < c.b ? -1 : c.a > c.b ? 1 : 0) === c.expect, at, 'order');
      else if (c.op === 'succ') {
        const code = errCode(() => R.hlcSucc(c.h, c.dev));
        ok(code === (c.error ?? null) && (code || R.hlcSucc(c.h, c.dev) === c.expect), at, `succ: ${code ?? R.hlcSucc(c.h, c.dev)}`);
      }
      else if (c.op === 'now') ok(clock.now(c.wall) === c.expect, at, 'now');
      else if (c.op === 'recv') clock.recv(c.h, c.wall);
      else if (c.op === 'stamp') {
        const got = clock.stamp(R.stateFromJson({ x: [c.record] }).get('x').get(c.record.id), c.wall);
        ok(got === c.expect, at, `stamp: got ${got}`);
      } else ok(false, at, 'unknown op');
      if (c.after) ok(clock.l === c.after.l && clock.c === c.after.c, at, `clock after: got l=${clock.l} c=${clock.c}`);
    }
  },
  record(v, w) {
    for (const [i, c] of v.cases.entries()) {
      const at = `${w}#${i}`;
      let rec;
      const code = errCode(() => {
        rec = R.fromWire(R.parseCanonical(c.line));
      });
      if (!ok(code === (c.error ?? null), at, `decode: expected ${c.error ?? 'ok'}, got ${code}`) || code) continue;
      const exp = R.stateFromJson({ x: [c.expanded] }).get('x').get(c.expanded.id);
      ok(same(R.expanded(rec), R.expanded(exp)), at, 'expanded form');
      ok(R.canon(R.toWire(rec)) === c.line, at, 'wire round trip');
    }
  },
  merge(v, w) {
    const inputs = v.inputs.map((s) => R.stateFromJson(s));
    const exp = expectedState(v.expected, w);
    const orders = permutations(inputs.map((_, i) => i));
    for (const order of orders) {
      let s = R.newState();
      for (const i of order) s = R.mergeStates(s, inputs[i]);
      ok(same(R.stateToJson(s), R.stateToJson(exp)), `${w} order ${order}`, `got ${R.canon(R.stateToJson(s))}`);
    }
    // idempotence and duplication: every input twice, nested both ways
    let d = R.newState();
    for (const s of [...inputs, ...inputs.slice().reverse()]) d = R.mergeStates(d, s);
    ok(same(R.stateToJson(d), R.stateToJson(exp)), w, 'duplicated inputs change the result');
    ok(same(R.stateToJson(R.mergeStates(exp, exp)), R.stateToJson(exp)), w, 'merge is not idempotent');
    if (inputs.length >= 3) {
      const [a, b, c] = inputs;
      const l = R.mergeStates(R.mergeStates(a, b), c);
      const r = R.mergeStates(a, R.mergeStates(b, c));
      ok(R.stateHash(l) === R.stateHash(r), w, 'not associative');
    }
    pin(v, 'stateHash', R.stateHash(exp), w);
  },
  absence(v, w) {
    const mirror = R.stateFromJson(v.mirror);
    const file = R.stateFromJson(v.file);
    const merged = R.mergeStates(mirror, file);
    checkState(merged, v, w);
    ok((R.stateHash(merged) !== R.stateHash(file)) === v.needsWrite, w, 'needsWrite');
  },
  textconflict(v, w) {
    const run = (base, other) => {
      const s = R.cloneState(base);
      const copies = [];
      for (const [e, m] of other) for (const r of m.values()) copies.push(...mergeWithConflicts(s, e, r, cat));
      return { s, copies: copies.map((c) => c.id).sort() };
    };
    const local = R.stateFromJson(v.local);
    const incoming = R.stateFromJson(v.incoming);
    const a = run(local, incoming);
    checkState(a.s, v, w);
    ok(same(a.copies, v.copies), w, `copies: got ${JSON.stringify(a.copies)}`);
    const b = run(incoming, local);
    ok(R.stateHash(b.s) === R.stateHash(a.s), w, 'conflict copies depend on which side is local');
  },
  file(v, w) {
    const path = join(VEC, v.file);
    if (!ok(existsSync(path), w, 'missing ' + v.file)) return;
    const buf = readFileSync(path);
    let res;
    let code = null;
    try {
      res = R.decodeFile(buf, { passphrase: v.passphrase });
    } catch (e) {
      if (!(e instanceof R.SyncError)) throw e;
      code = e.code;
    }
    ok(code === (v.expect.error ?? null), w, `expected ${v.expect.error ?? 'valid'}, got ${code}`);
    if (v.expect.class) ok(R.ERROR_CLASS[code] === v.expect.class, w, 'error class');
    if (code) return;
    for (const [k, x] of Object.entries(v.expect.header ?? {})) ok(same(res.header[k], x), w, 'header.' + k);
    if (v.expect.state) checkState(res.state, v.expect, w, 'state');
    if (v.expect.chunks !== undefined) ok(res.header.chunks.length === v.expect.chunks, w, `chunks: got ${res.header.chunks.length}`);
    if (v.expect.reencode) {
      // a writer's output must decode to the same state (bytes of deflate may differ, §6.2)
      const again = R.decodeFile(generateFile(v.generate), { passphrase: v.passphrase });
      ok(R.stateHash(again.state) === R.stateHash(res.state), w, 're-encode');
    }
  },
  siblings(v, w) {
    for (const [name, expect] of v.cases) ok(R.isSiblingName(v.main, name) === expect, w, `${JSON.stringify(name)} → ${!expect}`);
    for (const [name, expect] of v.retired ?? []) ok(R.isRetiredName(v.main, name) === expect, w, `retired ${JSON.stringify(name)} → ${!expect}`);
    for (const [name, expect] of v.retiring ?? []) ok(R.isRetiringName(v.main, name) === expect, w, `retiring ${JSON.stringify(name)} → ${!expect}`);
    for (const c of v.retire ?? []) ok(R.retiredName(v.main, Buffer.from(c.bytes, 'utf8')) === c.name, w, `retiredName(${JSON.stringify(c.bytes)})`);
  },
  anchors(v, w) {
    for (const [i, c] of v.cases.entries()) {
      const at = `${w}#${i} ${c.op}`;
      if (c.op === 'valid') {
        const e = R.anchorError(c.anchor, c.kinds);
        ok(c.expect === null ? e === null : e !== null && e.includes(c.expect), at, `got ${e}`);
      } else if (c.op === 'protected') ok(R.anchorProtected(c.anchor) === c.expect, at, 'protected');
      else if (c.op === 'tc') pin(c, 'expect', R.textCheck(c.units), at);
      else if (c.op === 'normalize') ok(R.normalizeText(c.text) === c.expect, at, `got ${JSON.stringify(R.normalizeText(c.text))}`);
      else if (c.op === 'charToUtf16') ok(errCode(() => R.charToUtf16(c.text, c.chars)) === (c.error ?? null) && (c.error || R.charToUtf16(c.text, c.chars) === c.expect), at, 'charToUtf16');
      else if (c.op === 'utf16ToChar') ok(errCode(() => R.utf16ToChar(c.text, c.units)) === (c.error ?? null) && (c.error || R.utf16ToChar(c.text, c.units) === c.expect), at, 'utf16ToChar');
      else ok(false, at, 'unknown op');
    }
  },
  protect(v, w) {
    for (const [i, c] of v.cases.entries()) {
      const at = `${w}#${i}`;
      const rec = R.stateFromJson({ [c.entity]: [c.record] }).get(c.entity).get(c.record.id);
      const e = R.protectError(c.entity, rec, cat);
      ok(c.expect === 'accept' ? e === null : e !== null && (!c.reason || e.includes(c.reason)), at, `expected ${c.expect}, got ${e}`);
    }
  },
  schema(v, w) {
    for (const [i, c] of v.cases.entries()) {
      const at = `${w}#${i}`;
      const rec = R.stateFromJson({ [c.entity]: [c.record] }).get(c.entity).get(c.record.id);
      const p = R.project(c.entity, rec, cat);
      if (c.expect === 'deleted') ok(p === null, at, 'not deleted');
      else if (c.expect === 'fields') ok(p?.fields && same(p.fields, c.fields), at, `got ${JSON.stringify(p)}`);
      else ok(p && c.expect in p && (!c.reason || String(p[c.expect]).includes(c.reason)), at, `expected ${c.expect}, got ${JSON.stringify(p)}`);
    }
  },
  prefs(v, w) {
    for (const [i, c] of v.cases.entries()) {
      const spec = cat.prefs[c.key];
      const verdict = !spec ? 'unknown' : R.typeError(spec.type, c.value) === null ? 'accept' : 'reject';
      ok(verdict === c.expect, `${w}#${i}`, `${c.key}: expected ${c.expect}, got ${verdict}`);
      if (spec) ok((c.key.startsWith('shared.') && spec.studio && spec.app) || (c.key.startsWith('studio.') && spec.studio && !spec.app) || (c.key.startsWith('app.') && spec.app && !spec.studio), `${w}#${i}`, 'namespace owners');
    }
  },
  offer(v, w) {
    for (const [i, c] of v.cases.entries()) {
      const got = R.readingOffer(R.stateFromJson(c.state), c.own, cat);
      ok(got === c.expect, `${w}#${i} ${c.name ?? ''}`, `expected ${c.expect}, got ${got}`);
    }
  },
  kdf(v, w) {
    for (const [i, c] of v.cases.entries()) {
      const k = R.deriveKeys(c.passphrase, c.salt, c.iter);
      const at = `${w}#${i}`;
      pin(c, 'master', k.master, at);
      pin(c, 'encKey', k.enc.toString('hex'), at);
      pin(c, 'macKey', k.mac.toString('hex'), at);
      pin(c, 'keyCheck', k.keyCheck, at);
    }
  },
  ids(v, w) {
    for (const [i, c] of v.cases.entries()) {
      const at = `${w}#${i} ${c.op}`;
      let got;
      if (c.op === 'seed') got = R.seedUid(c.entity, c.key);
      else if (c.op === 'derived') got = R.derivedId(c.entity, c.parts);
      else if (c.op === 'conflict') got = R.conflictId(c.entity, c.id, c.field, c.h);
      else if (c.op === 'valid') {
        ok(R.ID_RE.test(c.id) === c.expect, at, c.id);
        continue;
      }
      pin(c, 'expect', got, at);
    }
  },
  timeline(v, w) {
    for (const [i, c] of v.cases.entries()) {
      const at = `${w}#${i} ${c.name ?? c.op}`;
      const got = c.op === 'convert' ? R.convertPosition(c.positionMs, c.from, c.to) : c.op === 'trim' ? R.trimCut(c.catalogue, c.seconds) : undefined;
      ok(got !== undefined, at, `unknown op ${c.op}`);
      ok(JSON.stringify(got) === JSON.stringify(c.expect), at, `expected ${JSON.stringify(c.expect)}, got ${JSON.stringify(got)}`);
    }
  },
  scenario(v, w) {
    runScenario(v, w);
  },
};

// ---- file generation (only with --fix) ---------------------------------------------------------

function generateFile(g) {
  if (g.from) {
    let b = Buffer.from(readFileSync(join(VEC, g.from)));
    for (const t of g.transforms ?? []) {
      if (t.op === 'append') b = Buffer.concat([b, Buffer.from(t.latin1 ?? '', 'latin1'), Buffer.alloc(t.zeros ?? 0)]);
      else if (t.op === 'truncate') b = b.subarray(0, t.length < 0 ? b.length + t.length : t.length);
      else if (t.op === 'xor') b[t.offset < 0 ? b.length + t.offset : t.offset] ^= t.mask;
      else if (t.op === 'setByte') b[t.offset] = t.value;
      else if (t.op === 'replaceHeader') b = replaceHeader(b, t);
      else if (t.op === 'corruptChunk' || t.op === 'renameChunk') {
        const { header, start, end } = splitFile(b);
        const c = header.chunks[t.index];
        if (t.op === 'corruptChunk') {
          b = Buffer.from(b);
          b[end + c.offset + t.at] ^= 1;
          c.sha256 = R.sha256hex(b.subarray(end + c.offset, end + c.offset + c.len));
        } else c.entity = t.entity;
        remac(header, t.passphrase);
        b = withHeader(b, header, start, end);
      } else throw new Error('transform ' + t.op);
    }
    return b;
  }
  if (g.raw !== undefined) return Buffer.from(g.raw, 'latin1');
  if (g.rawChunks) return encodeRawChunks(g.rawChunks, g.opts);
  return R.encodeFile(R.stateFromJson(g.state), g.opts);
}

/** A plain file from literal chunk texts (to build invalid records a writer would never emit). */
function encodeRawChunks(rawChunks, opts) {
  const chunks = [];
  const bodies = [];
  let offset = 0;
  for (const entity of Object.keys(rawChunks).sort()) {
    const raw = Buffer.from(rawChunks[entity].map((p) => (typeof p === 'string' ? p : p.repeat.repeat(p.count))).join(''), 'utf8');
    const body = deflateRawSync(raw, { level: 9 });
    const [name, part] = entity.split('#');
    chunks.push({ entity: name, len: body.length, offset, part: Number(part ?? 0), rawLen: raw.length, sha256: R.sha256hex(body) });
    bodies.push(body);
    offset += body.length;
  }
  const header = { aliases: [], chunks, dropEpoch: opts.dropEpoch ?? 0, enc: null, format: 'socinus-sync', formatVersion: { major: 1, minor: 0 }, rev: opts.rev, syncId: opts.syncId, writtenAt: opts.writtenAt, writtenBy: opts.writtenBy };
  return withHeader(Buffer.concat([R.MAGIC, Buffer.from([1]), Buffer.alloc(4), ...bodies, R.END_MARK]), header, 12, 12);
}

function splitFile(b) {
  const len = b.readUInt32LE(8);
  return { header: JSON.parse(b.subarray(12, 12 + len).toString('utf8')), start: 12, end: 12 + len };
}
function withHeader(b, header, start, end, pretty = false) {
  const hb = Buffer.from(pretty ? JSON.stringify(header, null, 1) : R.canon(header), 'utf8');
  const l = Buffer.alloc(4);
  l.writeUInt32LE(hb.length);
  return Buffer.concat([b.subarray(0, 8), l, hb, b.subarray(end)]);
}
function remac(header, passphrase) {
  const keys = R.deriveKeys(passphrase, header.enc.salt, header.enc.iter);
  header.mac = R.headerMac(keys, header);
}

function replaceHeader(b, t) {
  const { header, start, end } = splitFile(b);
  Object.assign(header, t.set ?? {});
  if (t.chunk) Object.assign(header.chunks[t.chunk.index], t.chunk.set);
  return withHeader(b, header, start, end, t.pretty);
}

// ---- scenarios -------------------------------------------------------------------------------

function runScenario(v, w) {
  const provider = new Provider(v.mainName);
  const devices = {};
  for (const [name, cfg] of Object.entries(v.devices)) {
    // an older minor version that does not know some entities (§12.2)
    const c = structuredClone(cat);
    for (const e of cfg.catalogueWithout ?? []) delete c.entities[e];
    c.freeEditions = c.freeEditions.filter((x) => !(cfg.freeWithout ?? []).includes(x)); // an older minor (§12.1)
    devices[name] = new Device(name, cfg, c, v.params);
  }
  let now = 0; // scenario time: the latest `at` so far; local edits are captured at this time
  const backups = {};
  for (const [i, s] of v.steps.entries()) {
    const at = `${w} step ${i}`;
    const d = devices[s.dev];
    if (s.at !== undefined) now = Math.max(now, s.at);
    const idOf = (s2) => s2.id ?? (s2.seed ? R.seedUid(s2.entity, s2.seed.key) : R.derivedId(s2.entity, s2.derived));
    switch (s.op) {
      case 'link':
        d.link(s.syncId, s.at);
        break;
      case 'put':
        d.put(s.entity, idOf(s), s.fields, now);
        break;
      case 'remove':
        d.remove(s.entity, idOf(s), now);
        break;
      case 'resolve':
        d.resolve(s.choice, now);
        break;
      case 'backup':
        backups[s.dev] = d.backup();
        break;
      case 'restoreBackup':
        d.restore(backups[s.dev]);
        break;
      case 'clone': {
        // the backup of `dev` restored on another machine (another instance, no outside counter)
        const c = new Device(s.as, { ...v.devices[s.dev], instance: s.instance }, d.cat, v.params);
        c.restore(d.backup());
        devices[s.as] = c;
        break;
      }
      case 'provider':
        if (s.action === 'forge') s.bytesBuf = R.encodeFile(R.stateFromJson(s.state), s.opts);
        provider.act(s);
        delete s.bytesBuf;
        break;
      case 'sync': {
        const r = d.sync(provider, s.at, s.mode ?? {});
        if ('expectError' in s) ok(r.error === s.expectError, at, `error: expected ${s.expectError}, got ${r.error}`);
        else ok(r.error === null, at, 'unexpected error ' + r.error);
        if ('expectWrite' in s) ok(r.wrote === s.expectWrite, at, `wrote: expected ${s.expectWrite}`);
        if ('expectPrompt' in s) ok(r.prompt === s.expectPrompt, at, `prompt: expected ${s.expectPrompt}, got ${r.prompt}`);
        if ('expectCopies' in s) ok(r.copies.length === s.expectCopies, at, `copies: expected ${s.expectCopies}, got ${r.copies.length}`);
        if ('expectRefused' in s) ok(r.refused === s.expectRefused, at, `refused: expected ${s.expectRefused}, got ${r.refused}`);
        if ('expectWarnings' in s) ok(r.warnings.length === s.expectWarnings, at, `warnings: expected ${s.expectWarnings}, got ${r.warnings.length}`);
        if ('expectIdentity' in s) ok(r.identity === s.expectIdentity, at, `identity: expected ${s.expectIdentity}, got ${r.identity}`);
        if ('expectReadOnly' in s) ok(r.readOnly === s.expectReadOnly, at, `readOnly: expected ${s.expectReadOnly}`);
        if ('expectJournal' in s) ok(r.journal === s.expectJournal, at, `journal: expected ${s.expectJournal}`);
        if ('expectSiblingsLeft' in s) ok(provider.openSiblings() === s.expectSiblingsLeft, at, `siblings left: ${provider.openSiblings()}`);
        if ('expectRetired' in s) ok(provider.retiredFiles().length === s.expectRetired, at, `retired files: ${provider.retiredFiles().length}`);
        break;
      }
      case 'quiesce': {
        // rounds of normal syncs by every device until nobody writes (bounded)
        let t = s.at;
        let rounds = 0;
        for (; rounds < 10; rounds += 1) {
          let wrote = false;
          for (const name of s.order ?? Object.keys(devices)) {
            t += 1000;
            now = t;
            const r = devices[name].sync(provider, t, {});
            ok(r.error === (s.expectErrors?.[name] ?? null), at, `${name}: ${r.error}`);
            wrote ||= r.wrote;
          }
          if (!wrote) break;
        }
        ok(rounds < 10, at, 'no quiescence after 10 rounds');
        break;
      }
      default:
        ok(false, at, 'unknown op ' + s.op);
    }
  }
  const e = v.expect;
  const file = R.decodeFile(provider.current, { passphrase: Object.values(v.devices)[0].passphrase });
  // converged = equal states apart from acknowledgements that are not yet due (§5.7, §9.1 step 9)
  const hashes = Object.fromEntries(Object.entries(devices).map(([n, d]) => [n, R.decisionHash(d.mirror)]));
  if (e.converged) {
    for (const [n, h] of Object.entries(hashes)) if (!e.devices || e.devices.includes(n)) ok(h === R.decisionHash(file.state), w, `device ${n} differs from the file`);
    pin(e, 'stateHash', R.stateHash(file.state), w);
  }
  if (e.siblingsLeft !== undefined) ok(provider.openSiblings() === e.siblingsLeft, w, `siblings left: ${provider.openSiblings()}`);
  if (e.retired !== undefined) ok(provider.retiredFiles().length === e.retired, w, `retired files: ${provider.retiredFiles().length}`);
  if (e.rev !== undefined) ok(file.header.rev === e.rev, w, `rev: got ${file.header.rev}`);
  if (e.dropEpoch !== undefined) ok(file.header.dropEpoch === e.dropEpoch, w, `dropEpoch: got ${file.header.dropEpoch}`);
  if (e.encrypted !== undefined) ok((file.header.enc !== null) === e.encrypted, w, 'encrypted');
  for (const [n, refs] of Object.entries(e.goneOn ?? {}))
    for (const ref of refs) {
      const [ent, id] = ref.split(' ');
      ok(!devices[n].rows.has(`${ent}\u0000${id}`), `${w} ${n}`, `${ref} should be gone`);
    }
  for (const [n, refs] of Object.entries(e.liveOn ?? {}))
    for (const ref of refs) {
      const [ent, id] = ref.split(' ');
      ok(devices[n].rows.has(`${ent}\u0000${id}`), `${w} ${n}`, `${ref} should be live`);
    }
  if (e.syncId !== undefined) ok(file.header.syncId === e.syncId, w, 'syncId');
  if (e.aliases !== undefined) ok(same(file.header.aliases, e.aliases), w, `aliases: got ${JSON.stringify(file.header.aliases)}`);
  // semantic expectations, written by hand: what the user sees on every device
  for (const [n, d] of Object.entries(devices)) {
    if (e.devices && !e.devices.includes(n)) continue;
    for (const ref of e.mirrorFields ?? []) {
      const [ent, id, f] = ref.split(' ');
      ok(R.getRec(d.mirror, ent, id)?.f[f] !== undefined, `${w} ${n}`, `mirror lacks ${ref}`);
    }
    for (const [ent, ids] of Object.entries(e.live ?? {}))
      for (const [id, fields] of Object.entries(ids)) {
        const row = d.rows.get(`${ent}\u0000${id}`);
        ok(row !== undefined, `${w} ${n}`, `${ent} ${id} missing`);
        for (const [f, x] of Object.entries(fields)) ok(row && same(row[f], x), `${w} ${n}`, `${ent} ${id}.${f}: got ${JSON.stringify(row?.[f])}`);
      }
    for (const ref of e.gone ?? []) {
      const [ent, id] = ref.split(' ');
      ok(!d.rows.has(`${ent}\u0000${id}`), `${w} ${n}`, `${ref} should be gone`);
    }
    if (e.count) for (const [ent, k] of Object.entries(e.count)) {
      const live = [...d.rows.keys()].filter((x) => x.startsWith(ent + '\u0000')).length;
      ok(live === k, `${w} ${n}`, `${ent}: ${live} rows, expected ${k}`);
    }
  }
}

// ---- driver ----------------------------------------------------------------------------------

const REQUIRED = ['vector', 'kind', 'spec', 'description'];
const files = readdirSync(VEC).filter((f) => f.endsWith('.json')).sort();
if (FIX) {
  // base files first, then the ones derived from them
  const gens = files.map((f) => JSON.parse(readFileSync(join(VEC, f), 'utf8'))).filter((v) => v.kind === 'file' && v.generate);
  for (const v of [...gens.filter((x) => !x.generate.from), ...gens.filter((x) => x.generate.from)]) {
    writeFileSync(join(VEC, v.file), generateFile(v.generate));
    fixed += 1;
  }
}
let count = 0;
for (const f of files) {
  const path = join(VEC, f);
  const text = readFileSync(path, 'utf8');
  const v = JSON.parse(text);
  const w = basename(f, '.json');
  for (const k of REQUIRED) ok(k in v, w, 'missing ' + k);
  ok(v.vector === w, w, 'vector name must equal the file name');
  ok(/^§\d+(\.\d+)*$/.test(v.spec ?? ''), w, 'spec must name a section like §5.3');
  const h = handlers[v.kind];
  if (!ok(!!h, w, 'unknown kind ' + v.kind)) continue;
  try {
    h(v, w);
  } catch (e) {
    ok(false, w, 'crashed: ' + (e.stack ?? e));
  }
  count += 1;
  if (FIX) {
    const out = JSON.stringify(v, null, 2) + '\n';
    if (out !== text) writeFileSync(path, out);
  }
}
ok(count >= 50, 'vectors', `at least 50 vectors required, found ${count}`);

// §5.3 lattice property over random record states (seeded, reproducible): commutative,
// associative, idempotent, also with repaired values (o), counters, acknowledgements and bt.
{
  let seed = 0x5eed;
  const rnd = (n) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % n;
  };
  const st = () => R.hlcFmt(1_000 + rnd(6), rnd(2), 'ab'[rnd(2)].repeat(16));
  const rec = () => {
    const del = { v: rnd(3) === 0, h: st() };
    const r = { id: 'x', del, f: {} };
    for (const n of ['a', 'b', 'c']) {
      if (!rnd(3)) continue;
      const h = st();
      const fs = { v: ['x', 'y', null][rnd(3)], h };
      const o = st();
      if (rnd(3) === 0 && o < h) fs.o = o;
      const pb = st();
      if (n === 'a' && rnd(2) && pb < R.origin(fs)) fs.pb = pb;
      r.f[n] = fs;
    }
    if (rnd(2)) r.f.k = { v: rnd(5), h: st(), m: ['max', 'min'][rnd(2)] };
    if (!del.v && rnd(2)) {
      const dh = st();
      if (dh < del.h) r.dh = dh;
    }
    if (del.v) {
      r.ak = [...new Set(['a'.repeat(16), 'b'.repeat(16), 'c'.repeat(16)].filter(() => rnd(2)))].sort();
      if (rnd(2)) {
        r.bt = {};
        for (const n of ['a', 'b']) {
          const x = st();
          const pb = st();
          if (rnd(2) && x < del.h) r.bt[n] = rnd(2) && pb < x ? { o: x, pb } : { o: x };
        }
      }
    }
    return R.normalizeRecord(r);
  };
  const H = (r) => R.canon(R.expanded(r));
  const M = R.mergeRecord;
  let bad = 0;
  for (let i = 0; i < 50_000; i += 1) {
    const [a, b, c] = [rec(), rec(), rec()];
    const x = H(M(M(a, b), c));
    if (x !== H(M(a, M(b, c))) || x !== H(M(M(b, a), c)) || H(M(a, a)) !== H(a)) bad += 1;
  }
  ok(bad === 0, 'lattice', `${bad} of 50,000 random triples violate the merge laws`);
}

// The spec names every catalogue entity, field and pref key (one source, no silent drift).
const spec = readFileSync(join(SYNC, 'SPEC.md'), 'utf8');
for (const [e, def] of Object.entries(cat.entities)) {
  ok(spec.includes('`' + e + '`'), 'SPEC.md', 'entity not documented: ' + e);
  for (const f of Object.keys(def.fields)) ok(spec.includes('`' + f + '`'), 'SPEC.md', `field not documented: ${e}.${f}`);
  if (def.deviceFields) ok(spec.includes('`' + def.deviceFields.prefix + '<deviceId>`') && spec.includes('`' + def.deviceFields.type + '`'), 'SPEC.md', `device fields not documented: ${e}`);
}
for (const k of Object.keys(cat.prefs)) ok(spec.includes('`' + k + '`'), 'SPEC.md', 'pref not documented: ' + k);
// every section a vector cites exists as a heading ("## 6. ..." or "### 6.3 ...")
for (const f of files) {
  const ref = JSON.parse(readFileSync(join(VEC, f), 'utf8')).spec ?? '';
  const num = ref.slice(1);
  const re = num.includes('.') ? new RegExp(`^### ${num.replaceAll('.', '\\.')} `, 'm') : new RegExp(`^## ${num}\\. `, 'm');
  ok(re.test(spec), 'SPEC.md', `${f} cites ${ref}, which is no section`);
}

if (failures.length) {
  console.error(`sync vectors: ${failures.length} of ${checks} checks failed\n  ` + failures.join('\n  '));
  process.exit(1);
}
console.log(`sync vectors: ${count} vectors, ${checks} checks, all passed${FIX ? ` (${fixed} values filled)` : ''}`);
