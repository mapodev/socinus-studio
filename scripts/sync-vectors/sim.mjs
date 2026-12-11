// Reference sync cycle (SPEC.md §9) over a simulated provider, for the scenario vectors.
// A device keeps a mirror (canonical records), "rows" (its domain tables, here the projected field
// values per record) and a projection snapshot per row (what the row held after the last
// projection or fold). Local edits change rows and mark keys dirty, as the capture triggers do.
import {
  Clock, canon, author, origin, getRec, putRec, newState, cloneState, mergeRecord, recordMaxH, hlcMax, hlcParse,
  stateHash, project, protectError, decodeFile, encodeFile, deriveKeys, isSiblingName, isRetiredName, retiredName, RETIRED_KEEP, RETIRED_MAX_AGE_MS, conflictId, ERROR_CLASS,
  SyncError, sha256hex, covered, LIMITS, readHeader, decisionHash, encodeChunkRaw, hlcFmt, SKEW_LIMIT_MS,
} from './ref.mjs';

const key = (e, id) => `${e}\u0000${id}`;
const unkey = (k) => k.split('\u0000');
const nonEmpty = (v) => v !== null && v !== '' && !(typeof v === 'object' && Object.keys(v).length === 0);

/** §5.5: a conflict copy of `base` whose field `name` holds the losing value `loser`. */
function makeCopy(state, entity, base, name, loser, spec) {
  const hl = origin(loser);
  const id = conflictId(entity, base.id, name, hl);
  if (getRec(state, entity, id)) return null;
  const f = {};
  for (const [n, x] of Object.entries(base.f)) f[n] = x.m ? { v: x.v, h: hl, m: x.m } : { v: x.v, h: hl };
  f[name] = { v: loser.v, h: hl };
  if (spec.fields.conflictOf) f.conflictOf = { v: { field: name, h: hl, id: base.id }, h: hl };
  putRec(state, entity, { id, del: { v: false, h: hl }, f });
  return { entity, id };
}

/**
 * §5.5: did the deleter (tombstone stamp `delH`, seen text `seen` = {o, pb?} or absent) not know the
 * live text `a`? Same logic as between two live versions: a text the deleter's version was built
 * on, or an older text of the same author, was known; a newer text or another author's older text
 * was not.
 */
function unseenByDeleter(a, seen, delH) {
  const oa = origin(a);
  if (author(oa) === author(delH)) return false; // the deleter knows its own writes
  if (!seen) return true; // the deleter had no text in this field
  if (oa === seen.o || oa === seen.pb) return false;
  if (oa > seen.o) return true;
  return author(oa) !== author(seen.o); // older: known if its author superseded it, else a third author
}

/** §5.5: merge one incoming record into `state`, creating conflict copies where needed. */
export function mergeWithConflicts(state, entity, incoming, cat) {
  const local = getRec(state, entity, incoming.id);
  const merged = mergeRecord(local, incoming);
  putRec(state, entity, merged);
  const copies = [];
  const spec = cat.entities[entity];
  if (!local || !spec) return copies;
  const texts = Object.entries(spec.fields).filter(([, fs]) => fs.kind === 'lwwText').map(([n]) => n);
  if (merged.del.v) {
    // delete against a text the deleter never saw (bt): keep the text as a copy (§5.5)
    const live = [local, incoming].filter((x) => !x.del.v);
    if (live.length !== 1 || merged.bt === undefined) return copies; // without bt nothing is known
    for (const name of texts) {
      const a = live[0].f[name];
      if (a && nonEmpty(a.v) && unseenByDeleter(a, merged.bt[name], merged.del.h)) {
        const c = makeCopy(state, entity, live[0], name, a, spec);
        if (c) copies.push(c);
      }
    }
    return copies;
  }
  if (local.del.v) return copies;
  for (const name of texts) {
    const a = local.f[name];
    const b = incoming.f[name];
    const w = merged.f[name];
    if (!a || !b || !w || canon(a.v) === canon(b.v)) continue;
    const loser = canon(w) === canon(a) ? b : a;
    if (author(origin(w)) === author(origin(loser)) || w.pb === origin(loser)) continue; // the winner knew the loser
    const c = makeCopy(state, entity, merged, name, loser, spec);
    if (c) copies.push(c);
  }
  return copies;
}

export class Provider {
  constructor(mainName = 'Socinus Sync.sscloud') {
    this.mainName = mainName;
    this.versions = []; // every content the main file ever had, in order
    this.current = null; // Buffer or null (missing)
    this.siblings = new Map();
    this.conflicts = 0;
  }
  read(mode = 'normal') {
    if (this.current === null) return null;
    const m = /^stale(?::(\d+))?$/.exec(mode);
    if (m) {
      const back = Number(m[1] ?? 1);
      const i = this.versions.length - 1 - back;
      return i >= 0 ? this.versions[i] : this.current;
    }
    if (mode === 'partial') return this.current.subarray(0, Math.floor(this.current.length / 2));
    if (mode === 'placeholder') return Buffer.alloc(0);
    if (mode === 'missing') return null;
    return this.current;
  }
  write(bytes, mode = 'normal') {
    if (mode === 'lost') return false;
    if (mode === 'conflict') {
      this.conflicts += 1;
      this.siblings.set(this.mainName.replace(/\.sscloud$/, ` (conflicted copy ${this.conflicts}).sscloud`), bytes);
      return false;
    }
    if (mode === 'noTruncate' && this.current && this.current.length > bytes.length) bytes = Buffer.concat([bytes, this.current.subarray(bytes.length)]);
    this.current = bytes;
    this.versions.push(bytes);
    return true;
  }
  act(a) {
    if (a.action === 'rollback') this.write(this.versions[a.to]);
    else if (a.action === 'garbage') this.write(Buffer.concat([this.current, Buffer.from(a.bytes ?? 'GARBAGE-TRAILING-BYTES', 'latin1')]));
    else if (a.action === 'truncate') this.current = this.current.subarray(0, a.length);
    else if (a.action === 'restore') this.current = this.versions[this.versions.length - 1];
    else if (a.action === 'delete') this.current = null;
    else if (a.action === 'sibling') this.siblings.set(a.name, this.versions[a.from ?? this.versions.length - 1]);
    else if (a.action === 'forge') {
      if (a.name) this.siblings.set(a.name, a.bytesBuf);
      else this.write(a.bytesBuf);
    } else throw new Error('unknown provider action ' + a.action);
  }
  /** §9.2: siblings still waiting to be merged (retired ones no longer count). */
  openSiblings() {
    return [...this.siblings.keys()].filter((n) => isSiblingName(this.mainName, n)).length;
  }
  retiredFiles() {
    return [...this.siblings.keys()].filter((n) => isRetiredName(this.mainName, n));
  }
  /** §9.2 retention: drop retired files older than 30 days or unreadable, then the oldest beyond 16. */
  pruneRetired(wall) {
    const at = (n) => {
      try {
        return readHeader(this.siblings.get(n)).writtenAt;
      } catch (e) {
        if (!(e instanceof SyncError)) throw e;
        return -1;
      }
    };
    const list = this.retiredFiles().map((n) => ({ n, t: at(n) }));
    list.sort((a, b) => a.t - b.t || Buffer.compare(Buffer.from(a.n, 'utf8'), Buffer.from(b.n, 'utf8')));
    for (const [i, { n, t }] of list.entries()) if (t < 0 || t < wall - RETIRED_MAX_AGE_MS || i < list.length - RETIRED_KEEP) this.siblings.delete(n);
  }
}

const encOf = (header) => (header.enc ? { iter: header.enc.iter, keyCheck: header.enc.keyCheck, salt: header.enc.salt } : null);
const sameEnc = (a, b) => canon(a) === canon(b);

export class Device {
  constructor(name, cfg, cat, params = {}) {
    this.name = name;
    this.deviceId = cfg.deviceId;
    this.app = cfg.app ?? 'studio';
    this.skew = cfg.skewMs ?? 0;
    this.instance = cfg.instance ?? sha256hex(name).slice(0, 32);
    this.passphrase = cfg.passphrase;
    this.salt = cfg.salt;
    this.iter = cfg.iter ?? 600_000;
    this.noProtect = cfg.noProtect === true; // only to simulate a faulty or foreign writer
    this.cat = cat;
    this.params = { historyWindow: cat.historyWindow, tombstoneCap: 50_000, tombstoneCapBytes: 8 * 1024 * 1024, tombstoneMinAgeMs: 365 * 86_400_000, activeMs: 180 * 86_400_000, ...params };
    this.clock = new Clock(this.deviceId);
    this.mirror = newState();
    this.rows = new Map();
    this.snap = new Map(); // §9.3 projection snapshot per row
    this.dirty = new Map(); // key -> {field or "$del": stamp taken at capture} (§9.3)
    this.held = new Set();
    this.notSynced = new Set();
    this.maxRevSeen = 0;
    this.ackRev = 0;
    this.lastSeenH = undefined;
    this.seenDropEpoch = null;
    this.encExpected = undefined; // §10.4: fixed at create or join
    this.lastAt = 0; // the device's notion of "now" for captures without an explicit time
    this.lastOwnWriteH = undefined;
    this.gen = 0; // §9.5 restore generation, stored in the mirror (part of every backup) ...
    this.genOutside = 0; // ... and outside every backup (N2)
    this.journal = false; // §9.4 own write in progress
    this.syncId = null;
    this.aliases = new Set();
    this.status = 'unlinked';
    this.copies = [];
  }
  wall(at) {
    return at + this.skew;
  }
  /**
   * §9.3 capture: the write hook stamps the change now (causal against the mirror record) and
   * stores the stamp per changed column (sync_dirty: key -> {field: h}, "$del" for a delete).
   * §4.3 overflow: a record that carries the last stamp before HLC_MAX has no successor; only this
   * change stays local ("not synced"), the cycle goes on.
   */
  capture(k, names, at) {
    const [e, id] = unkey(k);
    let h;
    try {
      h = this.clock.stamp(getRec(this.mirror, e, id), this.wall(at ?? this.lastAt));
    } catch (err) {
      if (!(err instanceof SyncError) || err.code !== 'E_HLC') throw err;
      this.notSynced.add(k);
      return;
    }
    const entry = this.dirty.get(k) ?? {};
    for (const n of names) entry[n] = h;
    this.dirty.set(k, entry);
  }
  put(entity, id, fields, at) {
    const k = key(entity, id);
    const old = this.rows.get(k);
    const changed = Object.keys(fields).filter((n) => !old || !(n in old) || canon(old[n]) !== canon(fields[n]));
    this.rows.set(k, { ...(old ?? {}), ...fields });
    if (changed.length) this.capture(k, changed, at);
  }
  remove(entity, id, at) {
    const k = key(entity, id);
    this.rows.delete(k);
    this.capture(k, ['$del'], at);
  }
  link(syncId, at) {
    this.syncId = syncId;
    this.lastAt = at;
    this.put('device', 'device:' + this.deviceId, {
      name: this.name, platform: this.app === 'studio' ? 'macos' : 'ios', app: this.app, appVersion: this.app === 'studio' ? '0.4.0' : '1.1.0',
      formatVersion: { major: 1, minor: 0 }, instance: this.instance, ackRev: 0, lastSyncAt: this.wall(at),
    });
  }
  protectOk(entity, rec) {
    return this.noProtect || protectError(entity, rec, this.cat) === null;
  }

  /** §9.3: fold dirty rows into the mirror; only fields changed since the snapshot are written. */
  fold(wall) {
    for (const [k, entry] of this.dirty) {
      try {
        this.foldKey(k, entry, wall);
      } catch (err) {
        // §4.3 overflow: no stamp after the record's exists; only this change is not synced
        if (!(err instanceof SyncError) || err.code !== 'E_HLC') throw err;
        this.notSynced.add(k);
      }
    }
  }

  foldKey(k, entry, wall) {
    const [e, id] = unkey(k);
    const row = this.rows.get(k);
    const rec = getRec(this.mirror, e, id);
    const newest = hlcMax(...Object.values(entry));
    // the stamp taken at capture for this column (a lossy mapping: the newest of its source
    // columns); only if the mirror record moved past it since, a fresh causal one
    const stampOf = (n) => {
      const c = entry[n] ?? newest;
      return rec && !(c > recordMaxH(rec)) ? this.clock.stamp(rec, wall) : c;
    };
    if (!row) {
      if (rec && !rec.del.v) {
        const tomb = { id, del: { v: true, h: stampOf('$del') }, f: {}, ak: [this.deviceId] };
        const texts = Object.entries(this.cat.entities[e]?.fields ?? {}).filter(([, f]) => f.kind === 'lwwText').map(([n]) => n);
        if (texts.length)
          tomb.bt = Object.fromEntries(
            texts.filter((n) => rec.f[n]).map((n) => [n, rec.f[n].pb !== undefined ? { o: origin(rec.f[n]), pb: rec.f[n].pb } : { o: origin(rec.f[n]) }]),
          );
        putRec(this.mirror, e, mergeRecord(rec, tomb));
      }
      this.snap.delete(k);
      this.dirty.delete(k); // folded: a later merge must not apply the same change again
      return;
    }
    const base = this.snap.get(k);
    const names = Object.keys(row).filter((n) => !base || !(n in base) || canon(base[n]) !== canon(row[n]));
    if (names.length === 0) {
      this.dirty.delete(k);
      return;
    }
    const spec = this.cat.entities[e];
    const stamps = Object.fromEntries(names.map((n) => [n, stampOf(n)]));
    const revive = !rec || rec.del.v || names.some((n) => !spec?.fields[n]?.noRevive);
    // the delete register takes the newest stamp of the changed (revivable) fields
    const delH = hlcMax(...names.filter((n) => !rec || rec.del.v || !spec?.fields[n]?.noRevive).map((n) => stamps[n]));
    const delta = { id, del: revive ? { v: false, h: delH } : { ...rec.del }, f: {} };
    for (const n of names) {
      const kind = spec?.fields[n]?.kind ?? 'lww';
      const fs = { v: row[n], h: stamps[n] };
      const cur = rec?.f[n];
      if (kind === 'lwwText' && cur) {
        const pb = author(origin(cur)) === this.deviceId ? cur.pb : origin(cur);
        if (pb !== undefined) fs.pb = pb;
      }
      if (kind === 'max' || kind === 'min') fs.m = kind;
      delta.f[n] = fs;
    }
    const next = mergeRecord(rec, delta);
    if (!this.protectOk(e, next)) {
      this.notSynced.add(k); // §11.3: never enters the mirror; the UI shows "not synced"
      return;
    }
    this.notSynced.delete(k);
    putRec(this.mirror, e, next);
    this.snap.set(k, { ...row });
    this.dirty.delete(k);
  }

  historyWindow() {
    const m = this.mirror.get('history');
    if (!m) return;
    const live = [...m.values()].filter((r) => !r.del.v && r.f.visitedAt);
    live.sort((a, b) => (a.f.visitedAt.h < b.f.visitedAt.h ? 1 : a.f.visitedAt.h > b.f.visitedAt.h ? -1 : a.id < b.id ? -1 : 1));
    for (const r of live.slice(this.params.historyWindow)) {
      m.delete(r.id);
      this.rows.delete(key('history', r.id));
      this.snap.delete(key('history', r.id));
    }
  }

  /**
   * §5.7: every device adds itself to the acknowledgements of the tombstones it holds and drops
   * the ids of devices whose device record is deleted (they never sync again).
   */
  ackTombstones() {
    const gone = new Set([...(this.mirror.get('device')?.values() ?? [])].filter((d) => d.del.v).map((d) => d.id.slice('device:'.length)));
    for (const [e, m] of this.mirror)
      for (const r of m.values()) {
        if (!r.del.v) continue;
        const ak = [...new Set([...(r.ak ?? []), this.deviceId])].filter((d) => d === this.deviceId || !gone.has(d)).sort();
        if (canon(ak) !== canon(r.ak ?? [])) putRec(this.mirror, e, { ...r, ak });
      }
  }

  /** §5.7: acknowledgements are written on their own only when some entity is near the hard cap. */
  acksDue() {
    for (const m of this.mirror.values()) {
      const tombs = [...m.values()].filter((r) => r.del.v);
      if (tombs.length > this.params.tombstoneCap / 2 || encodeChunkRaw(tombs).length > this.params.tombstoneCapBytes / 2) return true;
    }
    return false;
  }

  /** §9.5 backup contents (everything in user.db; not the instance, the outside counter or the journal). */
  backup() {
    const { l, c } = this.clock;
    return structuredClone({
      rows: this.rows, snap: this.snap, mirror: this.mirror, dirty: this.dirty, held: this.held, deviceId: this.deviceId, clock: { l, c },
      syncId: this.syncId, aliases: this.aliases, encExpected: this.encExpected, maxRevSeen: this.maxRevSeen, ackRev: this.ackRev,
      lastSeenH: this.lastSeenH, seenDropEpoch: this.seenDropEpoch, gen: this.gen, lastOwnWriteH: this.lastOwnWriteH,
    });
  }
  restore(b) {
    const x = structuredClone(b);
    Object.assign(this, { ...x, clock: new Clock(x.deviceId, x.clock.l, x.clock.c) });
  }

  /**
   * §9.5 identity checks (cycle step 3, before any fold): a clone (another machine's instance on
   * the own device record) or a restored database (restore generation behind the outside counter)
   * takes a new deviceId; captured stamps move to it with their time unchanged.
   */
  identityCheck(file) {
    const own = getRec(this.mirror, 'device', 'device:' + this.deviceId);
    const inFile = file && getRec(file.state, 'device', 'device:' + this.deviceId);
    const clone =
      (own && !own.del.v && own.f.instance && own.f.instance.v !== this.instance) ||
      (inFile && !inFile.del.v && inFile.f.instance?.v !== this.instance && recordMaxH(inFile) > (this.lastOwnWriteH ?? ''));
    const restored = this.gen !== this.genOutside;
    if (!clone && !restored) return null;
    const old = this.deviceId;
    this.deviceId = sha256hex(`${old}|${this.instance}|${this.genOutside}`).slice(0, 16);
    this.clock.dev = this.deviceId;
    for (const entry of this.dirty.values()) for (const [n, h] of Object.entries(entry)) entry[n] = h.slice(0, 19) + this.deviceId;
    this.gen = this.genOutside;
    this.lastOwnWriteH = undefined;
    this.put('device', 'device:' + this.deviceId, {
      name: this.name, platform: this.app === 'studio' ? 'macos' : 'ios', app: this.app, appVersion: this.app === 'studio' ? '0.4.0' : '1.1.0',
      formatVersion: { major: 1, minor: 0 }, instance: this.instance, ackRev: 0, lastSyncAt: this.wall(this.lastAt),
    });
    return clone ? 'clone' : 'restored';
  }

  writableState() {
    if (this.held.size === 0) return this.mirror;
    const s = cloneState(this.mirror);
    for (const k of this.held) {
      const [e, id] = unkey(k);
      s.get(e)?.delete(id);
    }
    return s;
  }

  decode(bytes) {
    return decodeFile(bytes, { passphrase: this.passphrase });
  }

  fail(report, code) {
    report.error = code;
    this.status = ERROR_CLASS[code] ?? 'waiting';
    return report;
  }

  /** One sync cycle (§9.1). Returns a report used by the scenario expectations. */
  sync(provider, at, mode = {}) {
    const wall = this.wall(at);
    this.lastAt = at;
    const report = { wrote: false, error: null, copies: [], prompt: 0, refused: 0, warnings: [], identity: null, readOnly: false, journal: this.journal };
    // step 2: read and check; nothing is folded or written after a failure
    const bytes = provider.read(mode.read);
    let file = null;
    if (bytes === null) {
      if (!mode.create) return this.fail(report, 'E_MISSING');
    } else {
      try {
        // the encryption expectation is checked on the header, before any key is derived (N1)
        const hd = readHeader(bytes);
        if (this.encExpected !== undefined && !sameEnc(this.encExpected, encOf(hd))) return this.fail(report, 'E_DOWNGRADE');
        file = this.decode(bytes);
      } catch (e) {
        if (!(e instanceof SyncError)) throw e;
        return this.fail(report, e.code);
      }
      const h = file.header;
      const known = this.syncId === null || h.syncId === this.syncId || h.aliases.includes(this.syncId) || this.aliases.has(h.syncId);
      if (!known && !mode.acceptOther) return this.fail(report, 'E_OTHER_SET');
      // §6.4: too much data of unknown entities: merge the known ones, never write (read-only)
      const unknownRaw = h.chunks.filter((c) => !this.cat.entities[c.entity]).reduce((n, c) => n + c.rawLen, 0);
      if (unknownRaw > (this.params.unknownRawLimit ?? LIMITS.unknownRaw)) {
        report.readOnly = true;
        report.warnings.push('E_TOO_LARGE unknown entities');
        for (const e of [...file.state.keys()]) if (!this.cat.entities[e]) file.state.delete(e);
      }
    }
    this.journal = false; // an interrupted own write is simply unconfirmed: its dirty marks are still set
    // step 3: identity checks before any fold: own device removed (§13), clone or restore (§9.5)
    const ownInFile = file && getRec(file.state, 'device', 'device:' + this.deviceId);
    if (this.status === 'removed' || (ownInFile?.del.v && ownInFile.del.h > (this.lastOwnWriteH ?? ''))) {
      this.fail(report, 'E_REMOVED');
      this.status = 'removed';
      return report;
    }
    report.identity = this.identityCheck(file);
    // step 4: fold local changes, history window
    this.fold(wall);
    this.historyWindow();
    if (file) {
      const h = file.header;
      if (this.encExpected === undefined) this.encExpected = encOf(h);
      // §5.8 returning device: a drop happened since this device last read the file
      if (this.seenDropEpoch !== null && h.dropEpoch > this.seenDropEpoch) {
        for (const [e, m] of this.mirror) {
          const spec = this.cat.entities[e];
          if (spec?.ephemeral || e === 'device' || e === 'pref') continue;
          for (const r of m.values())
            if (!r.del.v && !getRec(file.state, e, r.id) && this.lastSeenH !== undefined && recordMaxH(r) <= this.lastSeenH) this.held.add(key(e, r.id));
        }
        report.prompt = this.held.size;
      }
      this.seenDropEpoch = Math.max(this.seenDropEpoch ?? 0, h.dropEpoch);
      for (const set of [h.syncId, ...h.aliases]) if (set !== this.syncId) this.aliases.add(set);
      if (this.syncId === null || h.syncId < this.syncId) {
        if (this.syncId) this.aliases.add(this.syncId);
        this.syncId = h.syncId;
      }
      this.aliases.delete(this.syncId);
    } else {
      this.encExpected = this.passphrase !== undefined ? { iter: this.iter, keyCheck: deriveKeys(this.passphrase, this.salt, this.iter).keyCheck, salt: this.salt } : null;
      this.seenDropEpoch = 0;
    }
    // step 6: siblings (desktops)
    const sources = file ? [file] : [];
    const mergedSiblings = [];
    if (this.app === 'studio' && file) {
      for (const [name, b] of provider.siblings) {
        if (!isSiblingName(provider.mainName, name)) continue;
        let s;
        try {
          // as for the main file, the encryption is compared on the header before any key is
          // derived (§9.2): a copy with other encryption is never decrypted
          if (!sameEnc(this.encExpected, encOf(readHeader(b)))) {
            report.warnings.push('E_DOWNGRADE ' + name); // never merged, never renamed
            continue;
          }
          s = this.decode(b);
        } catch (e) {
          if (!(e instanceof SyncError)) throw e;
          continue; // invalid siblings are left alone
        }
        if (s.header.syncId === this.syncId || s.header.aliases.includes(this.syncId) || this.aliases.has(s.header.syncId)) {
          sources.push(s);
          mergedSiblings.push(name);
        }
      }
    }
    // step 7: merge
    const before = cloneState(this.mirror);
    const refused = [];
    for (const [i, src] of sources.entries()) {
      let maxH;
      for (const [e, m] of src.state)
        for (const r of m.values()) {
          if (!this.protectOk(e, r)) {
            if (i === 0) refused.push([e, r.id]); // §11.3: dropped before the merge, logged
            report.refused += 1;
            continue;
          }
          maxH = hlcMax(maxH, recordMaxH(r));
          report.copies.push(...mergeWithConflicts(this.mirror, e, r, this.cat));
        }
      if (maxH) this.clock.recv(maxH, wall);
      // lastSeenH is clamped like the clock (N3), so a skewed stamp cannot mark later records as seen
      const lim = hlcFmt(wall + SKEW_LIMIT_MS, 0xffff, 'f'.repeat(16));
      if (i === 0 && maxH) this.lastSeenH = hlcMax(this.lastSeenH, maxH < lim ? maxH : lim);
    }
    // step 8: history window, tombstones dropped elsewhere, acknowledgements, revive repair, projection
    this.historyWindow();
    if (file?.header.dropAcks) this.adoptDrops(file);
    this.ackTombstones();
    this.repair(before);
    this.applyProjection(before);
    if (file) {
      this.maxRevSeen = Math.max(this.maxRevSeen, file.header.rev);
      this.ackRev = file.header.rev;
    }
    this.copies.push(...report.copies);
    // step 9: decide; refused ids leave both sides (§11.3), acknowledgements count only when due (§5.7)
    const out = this.writableState();
    const opt = { refused, withAcks: this.acksDue() };
    const needs = !file || decisionHash(out, opt) !== decisionHash(file.state, opt) || mergedSiblings.length > 0;
    if (report.readOnly) return report;
    if (!needs) {
      this.dirty.clear();
      this.status = 'synced';
      return report;
    }
    // step 10: write
    this.put('device', 'device:' + this.deviceId, { ackRev: this.ackRev, lastSyncAt: wall }, at);
    this.fold(wall);
    const rev = Math.max(file?.header.rev ?? 0, this.maxRevSeen) + 1;
    let dropEpoch = file?.header.dropEpoch ?? 0;
    let dropAcks = file?.header.dropAcks;
    const cap = this.hardCap(wall, file?.state);
    if (cap.dropped > 0) {
      dropEpoch += 1;
      dropAcks = cap.active;
    }
    this.seenDropEpoch = Math.max(this.seenDropEpoch, dropEpoch);
    const state = this.writableState();
    const enc = this.encExpected ? { passphrase: this.passphrase, salt: this.encExpected.salt, iter: this.encExpected.iter } : null;
    const nonces = {};
    if (enc) for (const e of state.keys()) for (let p = 0; p < 64; p += 1) nonces[p ? `${e}.${p}` : e] = sha256hex(`${this.deviceId}|${rev}|${e}|${p}`).slice(0, 24);
    const bytesOut = encodeFile(state, {
      syncId: this.syncId, aliases: [...this.aliases].sort(), rev, dropEpoch, dropAcks, writtenBy: this.deviceId, writtenAt: wall, enc, nonces,
      partRaw: this.params.partRaw,
    });
    this.journal = true;
    const stored = provider.write(bytesOut, mode.write);
    this.maxRevSeen = rev;
    report.wrote = true;
    report.rev = rev;
    if (mode.crash) return report; // killed before the read-back: the journal flag stays set
    // step 11: read back; only a confirmed write clears dirty rows and renames merged siblings
    const back = stored ? provider.read() : null;
    let confirmed = false;
    try {
      const hb = back && this.decode(back).header;
      confirmed = !!hb && hb.rev === rev && hb.writtenBy === this.deviceId;
    } catch {
      confirmed = false;
    }
    this.journal = false;
    if (confirmed) {
      this.dirty.clear();
      this.lastOwnWriteH = recordMaxH(getRec(this.mirror, 'device', 'device:' + this.deviceId));
      this.gen += 1;
      this.genOutside = this.gen;
      // §9.2 retires through a held name in two checked renames; the simulated provider never
      // fails a rename nor puts other bytes under a name meanwhile, so both happen at once here
      for (const n of mergedSiblings) {
        const b = provider.siblings.get(n);
        provider.siblings.delete(n);
        const t = retiredName(provider.mainName, b);
        if (!provider.siblings.has(t)) provider.siblings.set(t, b); // the name exists: these bytes are retired already
      }
      if (mergedSiblings.length) provider.pruneRetired(wall);
      this.status = 'synced';
    }
    report.confirmed = confirmed;
    return report;
  }

  /**
   * §5.4 revive repair: values a merged delete covered come back from the pre-merge mirror,
   * stamped h = dh with their original stamp as o, so every holder produces the same states.
   */
  repair(before) {
    for (const [e, m] of this.mirror)
      for (const r of m.values()) {
        const pre = getRec(before, e, r.id);
        if (!pre || pre.del.v || r.del.v || !r.dh) continue;
        const f = {};
        for (const [n, fs] of Object.entries(pre.f)) {
          if (fs.m || !covered(fs, r.dh) || !(origin(fs) < r.dh)) continue; // merged with any repair already present
          f[n] = { v: fs.v, h: r.dh, o: origin(fs) };
          if (fs.pb !== undefined) f[n].pb = fs.pb;
        }
        if (Object.keys(f).length) putRec(this.mirror, e, mergeRecord(r, { id: r.id, del: { ...r.del }, f }));
      }
  }

  /** §7.2: project the records the merge changed; incomplete or quarantined ones leave the row alone. */
  applyProjection(before) {
    for (const [e, m] of this.mirror) {
      if (!this.cat.entities[e]) continue;
      for (const r of m.values()) {
        const k = key(e, r.id);
        if (this.held.has(k)) continue;
        const pre = getRec(before, e, r.id);
        if (pre && canon(pre) === canon(r)) continue;
        if (r.del.v) {
          this.rows.delete(k);
          this.snap.delete(k);
          continue;
        }
        const p = project(e, r, this.cat);
        if (p?.fields) {
          this.rows.set(k, p.fields);
          this.snap.set(k, { ...p.fields });
        }
      }
    }
  }

  /** §5.7: a tombstone the file lacks that the last dropper's active devices all acknowledged is dropped here too. */
  adoptDrops(file) {
    const limit = file.header.writtenAt - this.params.tombstoneMinAgeMs;
    for (const [e, m] of this.mirror)
      for (const r of [...m.values()])
        if (r.del.v && !getRec(file.state, e, r.id) && file.header.dropAcks.every((d) => r.ak?.includes(d)) && hlcParse(r.del.h).ms < limit) m.delete(r.id);
  }

  /**
   * §5.7 hard cap: drop old tombstones that the file just read already carried with the
   * acknowledgement of every active device (so every reader of that file knows the full set).
   */
  hardCap(wall, fileState) {
    const active = new Set([this.deviceId]);
    for (const d of this.mirror.get('device')?.values() ?? [])
      if (!d.del.v && (d.f.lastSyncAt?.v ?? 0) >= wall - this.params.activeMs) active.add(d.id.slice('device:'.length));
    let dropped = 0;
    const acked = (r) => !!r && r.del.v && [...active].every((d) => r.ak?.includes(d));
    for (const [e, m] of this.mirror) {
      if (e === 'device') continue; // device tombstones are kept: they retire ids from acknowledgements (§13)
      const tombs = [...m.values()].filter((r) => r.del.v);
      if (tombs.length <= this.params.tombstoneCap && encodeChunkRaw(tombs).length <= this.params.tombstoneCapBytes) continue;
      for (const r of tombs)
        if (acked(r) && acked(getRec(fileState ?? newState(), e, r.id)) && hlcParse(r.del.h).ms < wall - this.params.tombstoneMinAgeMs) {
          m.delete(r.id);
          dropped += 1;
        }
    }
    return { dropped, active: [...active].sort() };
  }

  resolve(choice, at) {
    if (choice === 'remove')
      for (const k of this.held) {
        const [e, id] = unkey(k);
        this.remove(e, id, at);
      }
    this.held.clear();
  }
}

export { key, unkey };
