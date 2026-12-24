// Reference implementation of "sscloud format 1" (docs/sync/SPEC.md), Node built-ins only.
// It exists to prove the test vectors consistent; it is not product code. Section numbers (§)
// refer to SPEC.md.
import { createHash, createHmac, pbkdf2Sync, createCipheriv, createDecipheriv } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { readFileSync } from 'node:fs';

export class SyncError extends Error {
  constructor(code, detail) {
    super(detail ? `${code}: ${detail}` : code);
    this.code = code;
  }
}
const fail = (code, detail) => {
  throw new SyncError(code, detail);
};

// ---- §3 canonical JSON ------------------------------------------------------------------------

export const MAX_DEPTH = 64;

export function canon(v, depth = 0) {
  switch (typeof v) {
    case 'boolean':
      return v ? 'true' : 'false';
    case 'number':
      if (!Number.isSafeInteger(v)) fail('E_NUMBER', String(v));
      return String(v); // String(-0) === "0"
    case 'string':
      if (!v.isWellFormed()) fail('E_STRING', 'lone surrogate');
      return JSON.stringify(v);
    case 'object': {
      if (v === null) return 'null';
      if (depth >= MAX_DEPTH) fail('E_DEPTH');
      if (Array.isArray(v)) return '[' + v.map((x) => canon(x, depth + 1)).join(',') + ']';
      const keys = Object.keys(v).sort(); // UTF-16 code unit order
      return '{' + keys.map((k) => canon(k) + ':' + canon(v[k], depth + 1)).join(',') + '}';
    }
    default:
      return fail('E_TYPE', typeof v);
  }
}

export function parseCanonical(text) {
  let v;
  try {
    v = JSON.parse(text);
  } catch {
    fail('E_CANON', 'syntax');
  }
  let c;
  try {
    c = canon(v);
  } catch (e) {
    fail('E_CANON', e.code); // number, lone surrogate or depth: no canonical form
  }
  if (c !== text) fail('E_CANON', 'not canonical');
  return v;
}

export const sha256hex = (data) => createHash('sha256').update(data).digest('hex');
export const h32 = (s) => sha256hex(Buffer.from(s, 'utf8')).slice(0, 32);
const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// ---- §4 HLC -----------------------------------------------------------------------------------

export const HLC_RE = /^\d{13}\.[0-9a-f]{4}\.[0-9a-f]{16}$/;
export const DEVICE_RE = /^[0-9a-f]{16}$/;
export const SKEW_LIMIT_MS = 86_400_000;

/** §4.1: no stamp after 2100-01-01T00:00:00Z; a successor beyond it does not exist (E_HLC). */
export const HLC_MAX_MS = 4_102_444_800_000;
export function hlcParse(h) {
  if (typeof h !== 'string' || !HLC_RE.test(h)) fail('E_HLC', String(h));
  const ms = Number(h.slice(0, 13));
  if (ms > HLC_MAX_MS) fail('E_HLC', 'after 2100');
  return { ms, c: parseInt(h.slice(14, 18), 16), dev: h.slice(19) };
}
export function hlcFmt(ms, c, dev) {
  if (!Number.isSafeInteger(ms) || ms < 0 || ms > HLC_MAX_MS) fail('E_HLC', 'ms out of range');
  return String(ms).padStart(13, '0') + '.' + c.toString(16).padStart(4, '0') + '.' + dev;
}
export function hlcSucc(h, dev) {
  const p = hlcParse(h);
  return p.c < 0xffff ? hlcFmt(p.ms, p.c + 1, dev) : hlcFmt(p.ms + 1, 0, dev);
}
export const hlcMax = (...hs) => hs.filter(Boolean).reduce((a, b) => (a === undefined || b > a ? b : a), undefined);
export const author = (h) => h.slice(19);

export class Clock {
  constructor(dev, l = 0, c = 0) {
    this.dev = dev;
    this.l = l;
    this.c = c;
  }
  now(wall) {
    if (wall > this.l) {
      this.l = wall;
      this.c = 0;
    } else if (this.c < 0xffff) this.c += 1;
    else {
      this.l += 1;
      this.c = 0;
    }
    return hlcFmt(this.l, this.c, this.dev);
  }
  recv(h, wall) {
    const p = hlcParse(h);
    const r = Math.min(p.ms, wall + SKEW_LIMIT_MS);
    if (r > this.l) {
      this.l = r;
      this.c = r === p.ms ? p.c : 0;
    } else if (r === this.l && r === p.ms && p.c > this.c) this.c = p.c;
  }
  /** §4.4: causal stamp of a local write to `rec`. */
  stamp(rec, wall) {
    let h = this.now(wall);
    const m = rec ? recordMaxH(rec) : undefined;
    if (m && h <= m) h = hlcSucc(m, this.dev);
    this.recv(h, wall);
    return h;
  }
}

// ---- §5 records and merge -------------------------------------------------------------------

export const ID_RE = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,199}$/;
export const NAME_RE = /^[a-z][A-Za-z0-9]{0,39}$/;
export const UID_RE = /^[0-9a-f]{32}$/;
export const MAX_ACKS = 256;

export function recordMaxH(r) {
  return hlcMax(r.del.h, r.dh, ...Object.values(r.f).map((x) => x.h));
}
/** §5.5: the stamp a value was written with (`o` of a repaired value, else `h`). */
export const origin = (fs) => fs.o ?? fs.h;

/** §5.3 total order of field states: counter class, h, repaired, o, canonical value, pb. */
export function fieldOrder(a, b) {
  return (
    cmpStr(a.m ?? '', b.m ?? '') ||
    cmpStr(a.h, b.h) ||
    cmpStr(a.o === undefined ? '0' : '1', b.o === undefined ? '0' : '1') ||
    cmpStr(a.o ?? '', b.o ?? '') ||
    cmpStr(canon(a.v), canon(b.v)) ||
    cmpStr(a.pb ?? '', b.pb ?? '')
  );
}

export function mergeField(a, b) {
  if (!a) return b;
  if (!b) return a;
  if (a.m && a.m === b.m) {
    const vs = [a.v, b.v].filter((x) => x !== null);
    const v = vs.length === 0 ? null : a.m === 'max' ? Math.max(...vs) : Math.min(...vs);
    return { v, h: hlcMax(a.h, b.h), m: a.m };
  }
  return fieldOrder(a, b) >= 0 ? a : b;
}

const delOrder = (a, b) => cmpStr(a.h, b.h) || cmpStr(canon(a.v), canon(b.v));

/** The join of two states of one record (§5.3). Pure, commutative, associative, idempotent. */
export function mergeRecord(a, b) {
  if (!a) return normalizeRecord(b);
  if (!b) return normalizeRecord(a);
  const del = delOrder(a.del, b.del) >= 0 ? a.del : b.del;
  const dh = hlcMax(a.dh, b.dh, a.del.v ? a.del.h : undefined, b.del.v ? b.del.h : undefined);
  const f = {};
  for (const name of new Set([...Object.keys(a.f), ...Object.keys(b.f)])) f[name] = mergeField(a.f[name], b.f[name]);
  const out = { id: a.id, del: { v: del.v, h: del.h }, f };
  if (dh && !del.v) out.dh = dh;
  if (del.v) {
    // ak and bt belong to the winning delete register (§5.7, §5.5)
    const same = [a, b].filter((x) => x.del.v && x.del.h === del.h);
    const ak = [...new Set(same.flatMap((x) => x.ak ?? []))].sort();
    if (ak.length) out.ak = ak;
    const bts = same.filter((x) => x.bt !== undefined).map((x) => x.bt);
    if (bts.length) out.bt = mergeBt(...bts);
  }
  return filterCovered(out, del.v ? del.h : dh);
}

/** §5.5: per-field union of the texts a deleter had seen ({o, pb?}; the larger by o, then pb). */
export function mergeBt(...bts) {
  const out = {};
  const key = (x) => `${x.o}|${x.pb ?? ''}`;
  for (const bt of bts)
    for (const [n, x] of Object.entries(bt)) if (!out[n] || key(x) > key(out[n])) out[n] = x.pb !== undefined ? { o: x.o, pb: x.pb } : { o: x.o };
  return Object.fromEntries(Object.keys(out).sort(cmpStr).map((n) => [n, out[n]]));
}

/** §5.1 normal form: drop plain fields at or below the cover (repaired values survive at = cover). */
export const covered = (fs, cover) => !fs.m && (fs.h < cover || (fs.h === cover && fs.o === undefined));
function filterCovered(r, cover) {
  if (!cover) return r;
  for (const [name, fs] of Object.entries(r.f)) if (covered(fs, cover)) delete r.f[name];
  return r;
}

export function normalizeRecord(r) {
  const out = { id: r.id, del: { ...r.del }, f: { ...r.f } };
  if (r.dh && !r.del.v) out.dh = r.dh;
  if (r.del.v && r.ak?.length) out.ak = [...new Set(r.ak)].sort();
  if (r.del.v && r.bt) out.bt = mergeBt(r.bt);
  return filterCovered(out, r.del.v ? r.del.h : r.dh);
}

/** Expanded form (§5.1), also the input of the state hash (§5.6). */
export function expanded(r) {
  const f = {};
  for (const [k, fs] of Object.entries(r.f)) {
    f[k] = { h: fs.h, v: fs.v };
    for (const x of ['o', 'pb', 'm']) if (fs[x] !== undefined) f[k][x] = fs[x];
  }
  const out = { del: { h: r.del.h, v: r.del.v }, f, id: r.id };
  if (r.dh) out.dh = r.dh;
  if (r.ak) out.ak = r.ak;
  if (r.bt) out.bt = r.bt;
  return out;
}

// A state is Map<entity, Map<id, record>>.
export const newState = () => new Map();
export function getRec(state, entity, id) {
  return state.get(entity)?.get(id);
}
export function putRec(state, entity, rec) {
  if (!state.has(entity)) state.set(entity, new Map());
  state.get(entity).set(rec.id, rec);
}
export function cloneState(s) {
  const out = newState();
  for (const [e, m] of s) for (const r of m.values()) putRec(out, e, structuredClone(r));
  return out;
}
export function mergeStates(a, b) {
  const out = cloneState(a);
  for (const [e, m] of b) for (const r of m.values()) putRec(out, e, mergeRecord(getRec(out, e, r.id), r));
  return out;
}
/** §5.6: hash of the per-entity hashes, so an implementation can cache it per chunk. */
export function entityHash(state, e) {
  const m = state.get(e);
  return sha256hex(Buffer.from([...m.keys()].sort(cmpStr).map((id) => canon(expanded(m.get(id))) + '\n').join(''), 'utf8'));
}
export function stateHash(state) {
  const lines = [];
  for (const e of [...state.keys()].sort(cmpStr)) if (state.get(e).size) lines.push(e + '\t' + entityHash(state, e) + '\n');
  return sha256hex(Buffer.from(lines.join(''), 'utf8'));
}

/** §9.1 step 9: hash for the write decision: without `ak` (unless acks are due) and without refused ids. */
export function decisionHash(state, { refused = [], withAcks = false } = {}) {
  const out = newState();
  const skip = new Set(refused.map(([e, id]) => `${e}\u0000${id}`));
  for (const [e, m] of state)
    for (const r of m.values()) {
      if (skip.has(`${e}\u0000${r.id}`)) continue;
      if (withAcks || !r.ak) putRec(out, e, r);
      else {
        const { ak, ...rest } = r;
        putRec(out, e, rest);
      }
    }
  return stateHash(out);
}

// ---- §6.3 wire form of a record ---------------------------------------------------------------

export function toWire(r) {
  const H = recordMaxH(r);
  const w = { id: r.id, h: H, del: r.del.h === H ? { v: r.del.v } : { v: r.del.v, h: r.del.h } };
  if (r.dh) w.dh = r.dh;
  if (r.bt) w.bt = r.bt;
  if (r.ak) w.ak = r.ak;
  const names = Object.keys(r.f);
  if (names.length) {
    w.f = {};
    for (const n of names) {
      const fs = r.f[n];
      const o = { v: fs.v };
      if (fs.h !== H) o.h = fs.h;
      for (const x of ['o', 'pb', 'm']) if (fs[x] !== undefined) o[x] = fs[x];
      w.f[n] = o;
    }
  }
  return w;
}

const onlyKeys = (o, allowed) => o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).every((k) => allowed.includes(k));

export function fromWire(w) {
  const bad = (d) => fail('E_RECORD', d);
  if (!onlyKeys(w, ['id', 'h', 'del', 'dh', 'bt', 'ak', 'f'])) bad('record keys');
  if (typeof w.id !== 'string' || !ID_RE.test(w.id)) bad('id');
  hlcParse(w.h);
  if (!onlyKeys(w.del, ['v', 'h']) || typeof w.del.v !== 'boolean') bad('del');
  if (w.del.h !== undefined && (hlcParse(w.del.h), w.del.h === w.h)) bad('del.h must be omitted');
  const r = { id: w.id, del: { v: w.del.v, h: w.del.h ?? w.h }, f: {} };
  if (w.dh !== undefined) {
    hlcParse(w.dh);
    if (w.del.v) bad('dh on a tombstone');
    if (!(w.dh < r.del.h)) bad('dh must be older than del.h');
    r.dh = w.dh;
  }
  if (w.del.v) {
    if (!Array.isArray(w.ak) || w.ak.length < 1 || w.ak.length > MAX_ACKS) bad('tombstone without ak');
    w.ak.forEach((d, i) => {
      if (typeof d !== 'string' || !DEVICE_RE.test(d) || (i > 0 && !(w.ak[i - 1] < d))) bad('ak');
    });
    r.ak = w.ak;
    if (w.bt !== undefined) {
      if (!w.bt || typeof w.bt !== 'object' || Array.isArray(w.bt)) bad('bt');
      for (const [n, x] of Object.entries(w.bt)) {
        if (!NAME_RE.test(n) || !onlyKeys(x, ['o', 'pb']) || typeof x.o !== 'string') bad('bt');
        hlcParse(x.o);
        if (!(x.o < r.del.h)) bad('bt.o must be older than del.h');
        if (x.pb !== undefined && (typeof x.pb !== 'string' || (hlcParse(x.pb), !(x.pb < x.o)))) bad('bt.pb must be older than bt.o');
      }
      r.bt = w.bt;
    }
  } else if (w.ak !== undefined || w.bt !== undefined) bad('ak/bt on a live record');
  if (w.f !== undefined) {
    if (!onlyKeys(w.f, Object.keys(w.f)) || Object.keys(w.f).length === 0) bad('empty f');
    for (const [n, fs] of Object.entries(w.f)) {
      if (!NAME_RE.test(n)) bad('field name');
      if (!onlyKeys(fs, ['v', 'h', 'o', 'pb', 'm']) || !('v' in fs)) bad('field state');
      if (fs.h !== undefined && (hlcParse(fs.h), fs.h === w.h)) bad('field h must be omitted');
      const o = { v: fs.v, h: fs.h ?? w.h };
      if (fs.o !== undefined) {
        hlcParse(fs.o);
        if (!(fs.o < o.h)) bad('o must be older than h');
        o.o = fs.o;
      }
      if (fs.pb !== undefined) {
        hlcParse(fs.pb);
        if (!(fs.pb < origin(o))) bad('pb must be older than the value');
        o.pb = fs.pb;
      }
      if (fs.m !== undefined) {
        if (fs.m !== 'max' && fs.m !== 'min') bad('m');
        if (fs.pb !== undefined || fs.o !== undefined) bad('pb/o on a counter');
        if (fs.v !== null && !Number.isSafeInteger(fs.v)) bad('counter value');
        o.m = fs.m;
      }
      r.f[n] = o;
    }
  }
  if (recordMaxH(r) !== w.h) bad('h is not the newest stamp');
  // normal form: nothing covered may remain (§5.1)
  const cover = r.del.v ? r.del.h : r.dh;
  if (cover && Object.values(r.f).some((fs) => covered(fs, cover))) bad('covered field present');
  return r;
}

// ---- §11 content protection -----------------------------------------------------------------

// The catalogue is the single normative source of the free editions and code patterns (§11.1).
const CATALOGUE = JSON.parse(readFileSync(new URL('../../docs/sync/catalogue.json', import.meta.url), 'utf8'));
export const FREE_EDITIONS = CATALOGUE.freeEditions;
export const MODULE_CODE_RE = new RegExp(CATALOGUE.moduleCodeRe);
const ED_RE = new RegExp(CATALOGUE.editionRe);
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,99}$/;
const LANG_RE = /^[a-z]{2,3}$/;
const SEC_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
const TC_RE = /^[0-9a-f]{16}$/;
const isInt = (x, lo, hi) => Number.isSafeInteger(x) && x >= lo && x <= hi;
const CANON_LO = 1_000_000;
const CANON_HI = 99_999_999;

export function anchorProtected(a, free = FREE_EDITIONS) {
  if (a.k === 'w') return true;
  if (a.k === 'v') return a.ed === null || !(free.includes(a.ed) || MODULE_CODE_RE.test(a.ed));
  return false;
}

/** Returns null when `a` is a valid canonical anchor of one of `kinds`, else a reason. */
export function anchorError(a, kinds = ['v', 'w']) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) return 'not an object';
  if (!kinds.includes(a.k)) return 'kind';
  const rangeOk = (r, single, max) =>
    Array.isArray(r) && r.length === 2 && isInt(r[0], 0, max) && isInt(r[1], 0, max) && (single ? r[0] < r[1] : r[1] >= 1);
  if (a.k === 'v') {
    if (!onlyKeys(a, ['k', 'ed', 'from', 'to', 'r', 'tc'])) return 'keys';
    if (!('ed' in a) || !(a.ed === null || (typeof a.ed === 'string' && ED_RE.test(a.ed)))) return 'ed';
    if (!isInt(a.from, CANON_LO, CANON_HI) || !isInt(a.to, a.from, CANON_HI)) return 'from/to';
    if (a.r !== undefined && !rangeOk(a.r, a.from === a.to, 100_000)) return 'r';
  } else if (a.k === 'w') {
    if (!onlyKeys(a, ['k', 'work', 'lang', 'sec', 'ord', 'r', 'tc'])) return 'keys';
    if (typeof a.work !== 'string' || !SLUG_RE.test(a.work)) return 'work';
    if (typeof a.lang !== 'string' || !LANG_RE.test(a.lang)) return 'lang';
    if (typeof a.sec !== 'string' || !SEC_RE.test(a.sec)) return 'sec';
    if (!isInt(a.ord, 0, 1_000_000)) return 'ord';
    if (a.r !== undefined && !rangeOk(a.r, true, 1_000_000)) return 'r';
  } else {
    if (!onlyKeys(a, ['k', 't', 'n'])) return 'keys';
    if (a.t !== 'H' && a.t !== 'G') return 't';
    if (!isInt(a.n, 1, 99_999)) return 'n';
  }
  if (a.tc !== undefined) {
    if (typeof a.tc !== 'string' || !TC_RE.test(a.tc)) return 'tc';
    if (!anchorProtected(a) || a.ed === null) return 'tc on an unprotected or edition-less anchor';
  }
  return null;
}

const FORBIDDEN_KEYS = ['snippet', 'fingerprint'];
function forbiddenKey(v, depth = 0) {
  if (!v || typeof v !== 'object' || depth > MAX_DEPTH) return null;
  for (const [k, x] of Object.entries(v)) {
    if (!Array.isArray(v) && FORBIDDEN_KEYS.includes(k)) return k;
    const inner = forbiddenKey(x, depth + 1);
    if (inner) return inner;
  }
  return null;
}

function docError(node, depth = 0, free = FREE_EDITIONS) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return 'node';
  if (node.type === 'dossierEmbed') {
    if ('content' in node || 'text' in node || 'marks' in node) return 'dossier embed with text';
    const at = node.attrs ?? {};
    if (!onlyKeys(at, ['dossierId', 'lang']) || Object.values(at).some((x) => typeof x !== 'string' || x.length > 64)) return 'dossier attrs';
    return null;
  }
  const anchor = node.attrs?.anchor;
  if (anchor !== undefined) {
    const err = anchorError(anchor);
    if (err) return 'embedded anchor: ' + err;
    if (anchorProtected(anchor, free)) {
      if ('content' in node || 'text' in node) return 'protected embed with content';
      for (const k of ['text', 'html', 'content', 'quote']) if (k in node.attrs) return 'protected embed attr ' + k;
    }
  }
  if (node.content !== undefined) {
    if (!Array.isArray(node.content)) return 'content';
    for (const c of node.content) {
      const e = docError(c, depth + 1, free);
      if (e) return e;
    }
  }
  return null;
}

/** §11.3 rule 4 for documents of every type but `doc` (Bible studies, sermon outlines, later types). */
function structuredError(v, depth = 0, free = FREE_EDITIONS) {
  if (!v || typeof v !== 'object' || depth > MAX_DEPTH) return null;
  if (!Array.isArray(v) && v.anchor !== undefined && v.anchor !== null) {
    const err = anchorError(v.anchor);
    if (err) return 'embedded anchor: ' + err;
    if (anchorProtected(v.anchor, free)) {
      for (const k of ['html', 'content', 'quote']) if (k in v) return 'protected anchor with ' + k;
      if (v.text !== undefined && v.text !== '') return 'protected anchor with text';
    }
  }
  for (const [k, x] of Object.entries(v)) {
    if (k === 'anchor' && !Array.isArray(v)) continue;
    const e = structuredError(x, depth + 1, free);
    if (e) return e;
  }
  return null;
}

function deckError(deck) {
  if (!deck || typeof deck !== 'object' || !Array.isArray(deck.slides)) return 'deck';
  for (const s of deck.slides) {
    if (!s || typeof s !== 'object') return 'slide';
    if ((s.kind === 'quote' || s.protected === true) && 'text' in s) return 'protected slide with text';
    for (const c of Array.isArray(s.columns) ? s.columns : []) if (c && c.protected === true && 'text' in c) return 'protected column with text';
  }
  return null;
}

function blockDataError(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return 'data';
  if ('anchor' in d) {
    if (!onlyKeys(d, ['anchor', 'note'])) return 'quote keys';
    const e = anchorError(d.anchor, ['w']);
    if (e) return 'quote anchor: ' + e;
  }
  if ('passages' in d && !onlyKeys(d, ['passages', 'versions', 'layout', 'verseNumbers'])) return 'bible block keys';
  return null;
}

/** §11.3: the protect check of one record state; returns null or the reason for refusal. */
export function protectError(entity, rec, cat) {
  for (const [name, fs] of Object.entries(rec.f)) {
    if (FORBIDDEN_KEYS.includes(name)) return `field named ${name}`;
    const k = forbiddenKey(fs.v);
    if (k) return `${name}: forbidden key ${k}`;
    const spec = cat.entities[entity]?.fields[name];
    if (!spec || fs.v === null) continue;
    const t = spec.type;
    let e = null;
    if (t === 'anchor' || t === 'anchor?') e = anchorError(fs.v);
    else if (t === 'target') e = anchorError(fs.v, ['v', 'w', 'x']);
    else if (t.startsWith('verseAnchors')) {
      if (!Array.isArray(fs.v)) e = 'refs';
      else for (const a of fs.v) e ||= anchorError(a, ['v']) || (a.r !== undefined ? 'r on a reference' : null);
    } else if (t.startsWith('doc')) {
      const free = cat.freeEditions ?? FREE_EDITIONS;
      const ty = fs.v?.type;
      if (typeof ty !== 'string' || ty.length === 0 || ty.length > 32) e = 'doc type';
      else e = ty === 'doc' ? docError(fs.v, 0, free) : structuredError(fs.v, 0, free);
    }
    else if (t.startsWith('deck')) e = deckError(fs.v);
    else if (t.startsWith('blockData')) e = blockDataError(fs.v);
    if (e) return `${name}: ${e}`;
  }
  return null;
}

// ---- §7.1 schema check (quarantine, never refusal) -------------------------------------------

const COLORS = ['yellow', 'green', 'teal', 'blue', 'violet'];
const SM2_TYPES = { easeMilli: 'ease', interval: 'int>=0', reps: 'int>=0', lapses: 'int>=0', dueDay: 'day', lastDay: 'day?', lastGrade: 'grade?' };
export function typeError(t, v) {
  if (t.endsWith('?')) {
    if (v === null) return null;
    t = t.slice(0, -1);
  }
  let m;
  if ((m = /^str(1?)<=(\d+)$/.exec(t))) {
    if (typeof v !== 'string') return 'string';
    if (m[1] && v.trim().length === 0) return 'empty';
    return v.length > Number(m[2]) ? 'too long' : null;
  }
  if ((m = /^(json|doc|deck|blockData)<=(\d+)$/.exec(t)))
    return v === null || typeof v !== 'object' || Array.isArray(v) ? 'object' : Buffer.byteLength(canon(v)) > Number(m[2]) ? 'too large' : null;
  if ((m = /^enum:(.+)$/.exec(t))) return m[1].split(',').includes(v) ? null : 'enum';
  switch (t) {
    case 'int': return isInt(v, -(2 ** 53 - 1), 2 ** 53 - 1) ? null : 'int';
    case 'int>=0': return isInt(v, 0, 2 ** 53 - 1) ? null : 'int>=0';
    case 'int1<=3660': return isInt(v, 1, 3660) ? null : 'range';
    case 'ms': return isInt(v, 0, 9_999_999_999_999) ? null : 'ms';
    case 'day': return isInt(v, 0, 200_000) ? null : 'day';
    case 'bool': return typeof v === 'boolean' ? null : 'bool';
    case 'uid': return typeof v === 'string' && UID_RE.test(v) ? null : 'uid';
    case 'hex32': return typeof v === 'string' && UID_RE.test(v) ? null : 'hex32';
    case 'color': return COLORS.includes(v) ? null : 'color';
    case 'canon': return isInt(v, CANON_LO, CANON_HI) ? null : 'canon';
    case 'edition': return typeof v === 'string' && ED_RE.test(v) ? null : 'edition';
    case 'slug': return typeof v === 'string' && SLUG_RE.test(v) ? null : 'slug';
    case 'lang': return typeof v === 'string' && LANG_RE.test(v) ? null : 'lang';
    case 'sec': return typeof v === 'string' && SEC_RE.test(v) ? null : 'sec';
    case 'planId': return typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9:._-]{0,63}$/.test(v) ? null : 'planId';
    case 'cardId': return typeof v === 'string' && /^[A-Za-z0-9-]{1,78}:[fr]$/.test(v) ? null : 'cardId'; // drill.rs check()
    case 'ease': return isInt(v, 1300, 5000) ? null : 'ease';
    case 'grade': return isInt(v, 0, 3) ? null : 'grade';
    case 'strong': return isInt(v, 1, 99_999) ? null : 'strong';
    case 'ratePct': return isInt(v, 25, 400) ? null : 'ratePct';
    case 'date': return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? null : 'date';
    case 'anchor': return anchorError(v);
    case 'target': return anchorError(v, ['v', 'w', 'x']);
    case 'tags': return Array.isArray(v) && v.length <= 20 && v.every((x) => typeof x === 'string' && x.length >= 1 && x.length <= 80) ? null : 'tags';
    case 'canonRange': return Array.isArray(v) && v.length === 2 && isInt(v[0], CANON_LO, CANON_HI) && isInt(v[1], v[0], CANON_HI) ? null : 'canonRange';
    case 'ownerRef': return onlyKeys(v, ['type', 'uid']) && ['note', 'document'].includes(v.type) && UID_RE.test(v.uid) ? null : 'ownerRef';
    case 'itemRef': return onlyKeys(v, ['type', 'uid']) && ['bookmark', 'highlight', 'note'].includes(v.type) && UID_RE.test(v.uid) ? null : 'itemRef';
    case 'conflictRef': return onlyKeys(v, ['id', 'field', 'h']) && ID_RE.test(v.id) && NAME_RE.test(v.field) && HLC_RE.test(v.h) ? null : 'conflictRef';
    case 'formatVersion': return onlyKeys(v, ['major', 'minor']) && isInt(v.major, 1, 255) && isInt(v.minor, 0, 65535) ? null : 'formatVersion';
    case 'prefValue': return Buffer.byteLength(canon(v)) <= 4096 ? null : 'too large';
    case 'readTimes': return readTimesError(v);
    case 'readings': return Array.isArray(v) && v.length >= 1 && v.length <= 3660 && Buffer.byteLength(canon(v)) <= 262_144 ? null : 'readings';
    case 'sm2': return onlyKeys(v, ['easeMilli', 'interval', 'reps', 'lapses', 'dueDay', 'lastDay', 'lastGrade']) &&
        ['easeMilli', 'interval', 'reps', 'lapses', 'dueDay'].every((k) => k in v) &&
        !['easeMilli', 'interval', 'reps', 'lapses', 'dueDay', 'lastDay', 'lastGrade'].some((k) => k in v && typeError(SM2_TYPES[k], v[k])) ? null : 'sm2';
    case 'leitner': return onlyKeys(v, ['box', 'dueAt', 'reviewCount']) && isInt(v.box, 1, 5) && !typeError('ms', v.dueAt) && !typeError('int>=0', v.reviewCount ?? 0) ? null : 'leitner';
    default:
      if (t.startsWith('verseAnchors')) return Array.isArray(v) && v.length <= 30 ? null : 'refs';
      if (t.startsWith('editions')) return Array.isArray(v) && v.length <= 50 && v.every((x) => ED_RE.test(x)) ? null : 'editions';
      return 'unknown type ' + t;
  }
}

/** §7.8 `readTimes`: at most 200 entries `[t]` / `[t, ed]`, sorted by `t`, then `ed` (none first), no twins. */
function readTimesError(v) {
  if (!Array.isArray(v) || v.length > 200) return 'readTimes';
  let prev = null;
  for (const x of v) {
    if (!Array.isArray(x) || x.length < 1 || x.length > 2 || typeError('ms', x[0]) || (x.length === 2 && typeError('edition', x[1]))) return 'readTimes';
    if (prev) {
      const [pt, pe] = [prev[0], prev[1] ?? ''];
      const [t, e] = [x[0], x[1] ?? ''];
      if (t < pt || (t === pt && e <= pe)) return 'readTimes order';
    }
    prev = x;
  }
  return null;
}

/** §7.8: whether `name` is a per-device field of `spec` (prefix + deviceId). */
export function isDeviceField(spec, name) {
  const d = spec?.deviceFields;
  return !!d && name.startsWith(d.prefix) && /^[0-9a-f]{16}$/.test(name.slice(d.prefix.length));
}

/** §7.2: effective view of a live record; `complete` = every key field present and valid. */
export function project(entity, rec, cat) {
  const spec = cat.entities[entity];
  if (!spec || rec.del.v) return null;
  const out = {};
  for (const [name, fs] of Object.entries(spec.fields)) {
    const cur = rec.f[name];
    if (cur === undefined) {
      if (fs.key) return { incomplete: name };
      out[name] = fs.default ?? null;
    } else out[name] = cur.v;
  }
  for (const [name, fs] of Object.entries(spec.fields)) {
    const e = typeError(fs.type, out[name]);
    if (e) return { quarantine: `${name}: ${e}` };
  }
  if (entity === 'collectionItem' && (out.ref === null) === (out.anchor === null)) return { quarantine: 'ref xor anchor' };
  // §7.8: valid per-device fields travel along; an invalid one is left out, never quarantined
  for (const [name, cur] of Object.entries(rec.f)) {
    if (isDeviceField(spec, name) && !typeError(spec.deviceFields.type, cur.v)) out[name] = cur.v;
  }
  return { fields: out };
}

// ---- §7.6 reading place of other devices ----------------------------------------------------

/** The anchor of a place without edition, range and text check (two places are the same place). */
const placeKey = (a) => {
  const { ed, r, tc, ...rest } = a;
  return canon(rest);
};

/**
 * §7.6: the `lastRead` record another device offers to continue at, or `null`. `state` is a
 * merged state (Map entity → Map id → record), `own` this device's deviceId.
 */
export function readingOffer(state, own, cat) {
  const places = state.get('lastRead') ?? new Map();
  const devices = state.get('device') ?? new Map();
  const valid = (r) => r && !r.del.v && project('lastRead', r, cat)?.fields;
  const mine = places.get('lastRead:' + own);
  const mineFields = valid(mine) ? project('lastRead', mine, cat).fields : null;
  let best = null;
  for (const r of places.values()) {
    const d = r.id.slice('lastRead:'.length);
    if (!r.id.startsWith('lastRead:') || !DEVICE_RE.test(d) || d === own || !valid(r)) continue;
    const dev = devices.get('device:' + d);
    if (!dev || dev.del.v) continue;
    if (!best || recordMaxH(r) > recordMaxH(best) || (recordMaxH(r) === recordMaxH(best) && r.id < best.id)) best = r;
  }
  if (!best) return null;
  if (mineFields) {
    if (!(recordMaxH(best) > recordMaxH(mine))) return null;
    if (placeKey(best.f.anchor.v) === placeKey(mineFields.anchor)) return null;
  }
  return best.id;
}

// ---- §8 derived ids, seed uids, conflict ids ------------------------------------------------

export function anchorKey(a) {
  const { r, tc, ...rest } = a;
  return rest;
}
export function derivedId(entity, parts) {
  switch (entity) {
    case 'tagLink': return h32(canon(['tagLink', ...parts]));
    case 'collectionItem': return h32(canon(['collectionItem', ...parts]));
    case 'history': return 'history:' + h32(canon(['history', anchorKey(parts[0])]));
    case 'readingPosition': return 'readingPosition:' + h32(canon(['readingPosition', anchorKey(parts[0])]));
    case 'readSection': return 'readSection:' + h32(canon(['readSection', ...parts]));
    case 'moduleFavorite': return 'moduleFavorite:' + h32(canon(['moduleFavorite', ...parts]));
    case 'audiobookState': return 'audiobookState:' + h32(canon(['audiobook', ...parts]));
    case 'listeningDay': return 'listeningDay:' + h32(canon(['listeningDay', ...parts]));
    case 'listeningBook': return 'listeningBook:' + h32(canon(['listeningBook', ...parts]));
    default: return fail('E_ENTITY', 'no derived id for ' + entity);
  }
}
export const seedUid = (entity, key) => h32(`sscloud-seed-v1|${entity}|${canon(key)}`);
export const conflictId = (entity, id, field, hLoser) => h32(`sscloud-conflict-v1|${entity}|${id}|${field}|${hLoser}`);

// ---- §11.2 text check -----------------------------------------------------------------------

const WS_RUN = /\s+/g; // JS \s: the app's normalizeText (textMatch.ts)
const QUOTES = new Map([['\u2018', "'"], ['\u2019', "'"], ['\u201a', "'"], ['\u201b', "'"], ['\u00b4', "'"], ['`', "'"], ['\u201c', '"'], ['\u201d', '"'], ['\u201e', '"'], ['\u201f', '"']]);
export const normalizeText = (s) => s.replace(WS_RUN, ' ').replace(/[\u2018\u2019\u201a\u201b\u00b4`\u201c\u201d\u201e\u201f]/g, (c) => QUOTES.get(c));
export const textCheck = (units) => sha256hex(Buffer.from('scb-sync-v1:' + normalizeText(units.join('\n')), 'utf8')).slice(0, 16);

export function charToUtf16(s, chars) {
  const cps = [...s];
  if (!isInt(chars, 0, cps.length)) fail('E_RANGE');
  return cps.slice(0, chars).join('').length;
}
export function utf16ToChar(s, units) {
  if (!isInt(units, 0, s.length)) fail('E_RANGE');
  const code = s.charCodeAt(units - 1);
  if (units > 0 && units < s.length && code >= 0xd800 && code <= 0xdbff) fail('E_RANGE', 'inside a surrogate pair');
  return [...s.slice(0, units)].length;
}

// ---- §9.2 siblings --------------------------------------------------------------------------

const SIB_RE = /^(?: \(.{1,160}\)| \d{1,4}|-[A-Za-z0-9][A-Za-z0-9._-]{0,63}|_conflict-[0-9][0-9-]{7,30}|\.sync-conflict-[0-9A-Za-z-]{1,64})$/u;
export function isSiblingName(main, candidate) {
  const m = main.normalize('NFC');
  const c = candidate.normalize('NFC');
  if (!/\.sscloud$/i.test(m) || !/\.sscloud$/i.test(c) || c === m) return false;
  const ms = m.slice(0, -8);
  const cs = c.slice(0, -8);
  // retired siblings and damaged backups, also as provider copies of themselves, never match again
  return cs.startsWith(ms) && SIB_RE.test(cs.slice(ms.length)) && !/\.(?:merged|damaged)-/i.test(cs.slice(ms.length));
}
/** §9.2: the name a merged sibling is retired to; equal bytes give the same name. */
export function retiredName(main, bytes) {
  return main.normalize('NFC').slice(0, -8) + '.merged-' + sha256hex(bytes) + '.sscloud';
}
/**
 * §9.2: a held name of `main` (`<main stem> (retiring <16 lowercase hex>).sscloud`), which a merged
 * sibling holds between the two renames of its retirement: only the second rename is left for it.
 * A held name is a sibling name too; a provider copy of a held file is not a held name.
 */
export function isRetiringName(main, candidate) {
  const m = main.normalize('NFC');
  const c = candidate.normalize('NFC');
  if (!/\.sscloud$/i.test(m)) return false;
  const ms = m.slice(0, -8);
  return c.startsWith(ms) && /^ \(retiring [0-9a-f]{16}\)\.sscloud$/.test(c.slice(ms.length));
}
/** §9.2: a retired file of `main`, or a provider copy of one (counted by the retention rule). */
export function isRetiredName(main, candidate) {
  const m = main.normalize('NFC');
  const c = candidate.normalize('NFC');
  if (!/\.sscloud$/i.test(m) || !/\.sscloud$/i.test(c)) return false;
  const ms = m.slice(0, -8);
  const cs = c.slice(0, -8);
  return cs.startsWith(ms) && /^\.merged-/i.test(cs.slice(ms.length));
}
export const RETIRED_KEEP = 16;
export const RETIRED_MAX_AGE_MS = 30 * 86_400_000;

// ---- §6 file codec and §10 encryption --------------------------------------------------------

export const MAGIC = Buffer.from('SSCLOUD', 'latin1');
export const END_MARK = Buffer.from('SSEND\0\0\0', 'latin1');
export const LIMITS = { header: 1 << 20, chunkRaw: 20 * 1024 * 1024, partTarget: 4 * 1024 * 1024, totalRaw: 256 * 1024 * 1024, file: 50 * 1024 * 1024, line: 2 * 1024 * 1024, records: 1_000_000, chunks: 1024, aliases: 64, unknownRaw: 8 * 1024 * 1024 };
export const KDF = { name: 'pbkdf2-sha256', iter: 600_000, minIter: 100_000, maxIter: 10_000_000 };

const keyCache = new Map();
export function deriveKeys(passphrase, saltHex, iter) {
  const ck = `${passphrase}\u0000${saltHex}\u0000${iter}`;
  if (!keyCache.has(ck)) keyCache.set(ck, deriveKeysUncached(passphrase, saltHex, iter));
  return keyCache.get(ck);
}
function deriveKeysUncached(passphrase, saltHex, iter) {
  const k = pbkdf2Sync(Buffer.from(passphrase.normalize('NFC'), 'utf8'), Buffer.from(saltHex, 'hex'), iter, 32, 'sha256');
  const mac = (label) => createHmac('sha256', k).update(label, 'utf8').digest();
  return { master: k.toString('hex'), enc: mac('sscloud-enc-v1'), mac: mac('sscloud-mac-v1'), keyCheck: mac('sscloud-key-check').toString('hex').slice(0, 16) };
}

export const chunkAad = (syncId, entity, part) => Buffer.from(`sscloud-v1|${syncId}|${entity}|${part}`, 'utf8');
export const headerMac = (keys, header) => {
  const { mac, ...rest } = header;
  return createHmac('sha256', keys.mac).update(canon(rest), 'utf8').digest('hex');
};

export function encodeChunkRaw(records) {
  const sorted = [...records].sort((a, b) => cmpStr(a.id, b.id));
  return Buffer.from(sorted.map((r) => canon(toWire(r)) + '\n').join(''), 'utf8');
}

/**
 * Writes a file. `opts`: syncId, aliases, rev, dropEpoch, dropAcks, restartOf, writtenBy, writtenAt,
 * minor, enc ({passphrase|keys, salt, iter}), nonces ({entity or "entity.part": hex24}) for
 * byte-exact vectors, partRaw (split an entity into parts of at most this raw size, §6.3).
 */
export function encodeFile(state, opts) {
  const keys = opts.enc ? (opts.enc.keys ?? deriveKeys(opts.enc.passphrase, opts.enc.salt, opts.enc.iter)) : null;
  const chunks = [];
  const bodies = [];
  let offset = 0;
  const target = opts.partRaw ?? LIMITS.partTarget;
  const parts = [];
  for (const entity of [...state.keys()].sort()) {
    const recs = [...state.get(entity).values()].sort((a, b) => cmpStr(a.id, b.id));
    let cur = [];
    let size = 0;
    for (const r of recs) {
      const n = Buffer.byteLength(canon(toWire(r))) + 1;
      if (cur.length && size + n > target) {
        parts.push([entity, cur]);
        cur = [];
        size = 0;
      }
      cur.push(r);
      size += n;
    }
    if (cur.length) parts.push([entity, cur]);
  }
  let prevEntity = null;
  let part = 0;
  for (const [entity, recs] of parts) {
    part = entity === prevEntity ? part + 1 : 0;
    prevEntity = entity;
    const raw = encodeChunkRaw(recs);
    let body = deflateRawSync(raw, { level: 9 });
    const entry = { entity, len: 0, offset, part, rawLen: raw.length, sha256: '' };
    if (keys) {
      const nonce = Buffer.from(opts.nonces?.[part ? `${entity}.${part}` : entity] ?? fail('E_ARGS', `nonce for ${entity}.${part}`), 'hex');
      const c = createCipheriv('aes-256-gcm', keys.enc, nonce);
      c.setAAD(chunkAad(opts.syncId, entity, part));
      body = Buffer.concat([c.update(body), c.final(), c.getAuthTag()]);
      entry.nonce = nonce.toString('hex');
    }
    entry.len = body.length;
    entry.sha256 = sha256hex(body);
    offset += body.length;
    chunks.push(entry);
    bodies.push(body);
  }
  const header = {
    aliases: opts.aliases ?? [],
    chunks,
    dropEpoch: opts.dropEpoch ?? 0,
    enc: keys ? { iter: opts.enc.iter, kdf: KDF.name, keyCheck: keys.keyCheck, salt: opts.enc.salt } : null,
    format: 'socinus-sync',
    formatVersion: { major: 1, minor: opts.minor ?? 0 },
    rev: opts.rev,
    syncId: opts.syncId,
    writtenAt: opts.writtenAt,
    writtenBy: opts.writtenBy,
  };
  if (opts.restartOf) header.restartOf = opts.restartOf;
  if (opts.dropAcks?.length) header.dropAcks = opts.dropAcks;
  if (keys) header.mac = headerMac(keys, header);
  const hb = Buffer.from(canon(header), 'utf8');
  const len = Buffer.alloc(4);
  len.writeUInt32LE(hb.length);
  return Buffer.concat([MAGIC, Buffer.from([1]), len, hb, ...bodies, END_MARK]);
}

function checkHeader(h, major) {
  const bad = (d) => fail('E_HEADER', d);
  const hex = (n) => new RegExp(`^[0-9a-f]{${n}}$`);
  if (!h || typeof h !== 'object' || Array.isArray(h)) bad('object');
  if (h.format !== 'socinus-sync') bad('format');
  if (!onlyKeys(h.formatVersion, ['major', 'minor']) || h.formatVersion.major !== major || !isInt(h.formatVersion.minor, 0, 65535)) bad('formatVersion');
  if (typeof h.syncId !== 'string' || !hex(32).test(h.syncId)) bad('syncId');
  if (!Array.isArray(h.aliases) || h.aliases.length > LIMITS.aliases) bad('aliases');
  h.aliases.forEach((a, i) => {
    if (typeof a !== 'string' || !hex(32).test(a) || a === h.syncId || (i > 0 && !(h.aliases[i - 1] < a))) bad('aliases');
  });
  if (!isInt(h.rev, 1, 2 ** 53 - 1) || !isInt(h.dropEpoch, 0, 2 ** 53 - 1)) bad('rev/dropEpoch');
  if (h.restartOf !== undefined && (typeof h.restartOf !== 'string' || !hex(32).test(h.restartOf))) bad('restartOf');
  if (h.dropAcks !== undefined) {
    if (!Array.isArray(h.dropAcks) || h.dropAcks.length < 1 || h.dropAcks.length > MAX_ACKS || h.dropEpoch === 0) bad('dropAcks');
    h.dropAcks.forEach((d, i) => {
      if (typeof d !== 'string' || !DEVICE_RE.test(d) || (i > 0 && !(h.dropAcks[i - 1] < d))) bad('dropAcks');
    });
  }
  if (typeof h.writtenBy !== 'string' || !DEVICE_RE.test(h.writtenBy) || !isInt(h.writtenAt, 0, 9_999_999_999_999)) bad('writtenBy/At');
  if (h.enc !== null) {
    if (!onlyKeys(h.enc, ['kdf', 'iter', 'salt', 'keyCheck']) || h.enc.kdf !== KDF.name) bad('enc');
    if (!isInt(h.enc.iter, KDF.minIter, KDF.maxIter) || !hex(32).test(h.enc.salt) || !hex(16).test(h.enc.keyCheck)) bad('enc');
    if (typeof h.mac !== 'string' || !hex(64).test(h.mac)) bad('mac');
  } else if (h.mac !== undefined) bad('mac without enc');
  if (!Array.isArray(h.chunks) || h.chunks.length > LIMITS.chunks) bad('chunks');
  let off = 0;
  h.chunks.forEach((c, i) => {
    if (!onlyKeys(c, ['entity', 'offset', 'len', 'part', 'rawLen', 'sha256', 'nonce'])) bad('chunk keys');
    if (typeof c.entity !== 'string' || !NAME_RE.test(c.entity)) bad('chunk entity');
    // parts of one entity are adjacent and numbered 0, 1, 2, ...; entities strictly ascending
    const prev = h.chunks[i - 1];
    const partOk = prev && prev.entity === c.entity ? c.part === prev.part + 1 : c.part === 0 && (!prev || prev.entity < c.entity);
    if (!isInt(c.part, 0, LIMITS.chunks - 1) || !partOk) bad('chunk entity/part order');
    if (c.offset !== off || !isInt(c.len, 1, 2 ** 53 - 1) || !isInt(c.rawLen, 1, 2 ** 53 - 1) || !hex(64).test(c.sha256)) bad('chunk table');
    if (c.len > LIMITS.file || c.rawLen > LIMITS.chunkRaw) fail('E_TOO_LARGE', c.entity);
    if ((h.enc !== null) !== (c.nonce !== undefined) || (c.nonce !== undefined && !hex(24).test(c.nonce))) bad('nonce');
    off += c.len;
  });
  if (h.chunks.reduce((n, c) => n + c.rawLen, 0) > LIMITS.totalRaw) fail('E_TOO_LARGE', 'total raw');
  return off;
}

/** §6.5 steps 1-11 only (no key needed): returns the header or throws. */
export function readHeader(buf) {
  if (buf.length === 0) fail('E_EMPTY');
  if (buf.length < 12) fail(MAGIC.subarray(0, Math.min(buf.length, 7)).equals(buf.subarray(0, Math.min(buf.length, 7))) ? 'E_TRUNCATED' : 'E_MAGIC');
  if (!buf.subarray(0, 7).equals(MAGIC) || buf[7] === 0) fail('E_MAGIC');
  if (buf[7] > 1) fail('E_MAJOR', String(buf[7]));
  const headerLen = buf.readUInt32LE(8);
  if (headerLen === 0 || headerLen > LIMITS.header) fail('E_HEADER', 'length');
  if (12 + headerLen > buf.length) fail('E_TRUNCATED');
  let header;
  try {
    header = parseCanonical(new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(12, 12 + headerLen)));
  } catch (e) {
    fail('E_HEADER', e.message);
  }
  const end = 12 + headerLen + checkHeader(header, buf[7]);
  if (end + 8 > LIMITS.file) fail('E_TOO_LARGE');
  if (buf.length < end + 8) fail('E_TRUNCATED');
  if (!buf.subarray(end, end + 8).equals(END_MARK)) fail('E_ENDMARK');
  return header;
}

/** §6.5 validation; returns {header, state} or throws SyncError with the §6.6 code. */
export function decodeFile(buf, { passphrase, keys: givenKeys } = {}) {
  if (buf.length === 0) fail('E_EMPTY');
  if (buf.length < 12) fail(MAGIC.subarray(0, Math.min(buf.length, 7)).equals(buf.subarray(0, Math.min(buf.length, 7))) ? 'E_TRUNCATED' : 'E_MAGIC');
  if (!buf.subarray(0, 7).equals(MAGIC) || buf[7] === 0) fail('E_MAGIC');
  const major = buf[7];
  if (major > 1) fail('E_MAJOR', String(major)); // §12.1: nothing after the major byte is interpreted
  const headerLen = buf.readUInt32LE(8);
  if (headerLen === 0 || headerLen > LIMITS.header) fail('E_HEADER', 'length');
  if (12 + headerLen > buf.length) fail('E_TRUNCATED');
  let header;
  try {
    header = parseCanonical(new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(12, 12 + headerLen)));
  } catch (e) {
    fail('E_HEADER', e.message);
  }
  const total = checkHeader(header, major);
  const end = 12 + headerLen + total;
  if (end + 8 > LIMITS.file) fail('E_TOO_LARGE');
  if (buf.length < end + 8) fail('E_TRUNCATED');
  if (!buf.subarray(end, end + 8).equals(END_MARK)) fail('E_ENDMARK');
  let keys = null;
  if (header.enc) {
    keys = givenKeys ?? (passphrase !== undefined ? deriveKeys(passphrase, header.enc.salt, header.enc.iter) : null);
    if (!keys) fail('E_NEED_KEY');
    if (keys.keyCheck !== header.enc.keyCheck) fail('E_WRONG_KEY');
    if (headerMac(keys, header) !== header.mac) fail('E_MAC');
  }
  const state = newState();
  let records = 0;
  let prev = null;
  const base = 12 + headerLen;
  for (const c of header.chunks) {
    let body = buf.subarray(base + c.offset, base + c.offset + c.len);
    if (sha256hex(body) !== c.sha256) fail('E_CHUNK_HASH', c.entity);
    if (keys) {
      if (body.length < 16) fail('E_CHUNK_TAG', c.entity);
      try {
        const d = createDecipheriv('aes-256-gcm', keys.enc, Buffer.from(c.nonce, 'hex'));
        d.setAAD(chunkAad(header.syncId, c.entity, c.part));
        d.setAuthTag(body.subarray(body.length - 16));
        body = Buffer.concat([d.update(body.subarray(0, body.length - 16)), d.final()]);
      } catch {
        fail('E_CHUNK_TAG', c.entity);
      }
    }
    let raw;
    try {
      raw = inflateRawSync(body, { maxOutputLength: LIMITS.chunkRaw });
    } catch {
      fail('E_CHUNK_DEFLATE', c.entity);
    }
    if (raw.length !== c.rawLen) fail('E_CHUNK_DEFLATE', 'rawLen');
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
    } catch {
      fail('E_RECORD', 'utf-8');
    }
    if (!text.endsWith('\n')) fail('E_RECORD', 'last line');
    if (c.part === 0) prev = null; // ids ascend across the parts of one entity
    for (const line of text.slice(0, -1).split('\n')) {
      if (Buffer.byteLength(line) > LIMITS.line) fail('E_RECORD', 'line too long');
      let rec;
      try {
        rec = fromWire(parseCanonical(line));
      } catch (e) {
        fail('E_RECORD', `${c.entity}: ${e.message}`);
      }
      if (prev !== null && !(prev < rec.id)) fail('E_CHUNK_ORDER', c.entity);
      prev = rec.id;
      putRec(state, c.entity, rec);
      if (++records > LIMITS.records) fail('E_TOO_LARGE', 'records');
    }
  }
  return { header, state };
}

export const ERROR_CLASS = {
  E_EMPTY: 'waiting', E_TRUNCATED: 'waiting', E_ENDMARK: 'waiting', E_CHUNK_HASH: 'waiting', E_CHUNK_TAG: 'waiting',
  E_CHUNK_DEFLATE: 'waiting', E_RECORD: 'waiting', E_CHUNK_ORDER: 'waiting', E_HEADER: 'waiting', E_MAC: 'waiting',
  E_MAGIC: 'foreign', E_MAJOR: 'newer', E_NEED_KEY: 'key', E_WRONG_KEY: 'key', E_TOO_LARGE: 'tooLarge', E_DOWNGRADE: 'security', E_REMOVED: 'removed',
};

// ---- state <-> JSON (vectors) -----------------------------------------------------------------

/** Vectors write states as {entity: [expanded record]}. */
export function stateFromJson(obj) {
  const s = newState();
  for (const [e, recs] of Object.entries(obj ?? {})) {
    if (!NAME_RE.test(e)) fail('E_ENTITY', e);
    for (const r of recs) {
      if (!onlyKeys(r, ['id', 'del', 'dh', 'f', 'ak', 'bt'])) fail('E_VECTOR', 'record keys ' + r.id);
      putRec(s, e, normalizeRecord({ id: r.id, del: r.del, dh: r.dh, f: r.f ?? {}, ak: r.ak, bt: r.bt }));
    }
  }
  return s;
}
export function stateToJson(s) {
  const out = {};
  for (const e of [...s.keys()].sort()) {
    const recs = [...s.get(e).values()].sort((a, b) => cmpStr(a.id, b.id));
    if (recs.length) out[e] = recs.map((r) => expanded(r));
  }
  return out;
}

export function loadCatalogue(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

// ---- §7.11 audiobook timelines -------------------------------------------------------------------

/** Two chapter durations are the same chapter within max(3 s, 1 %). */
export function sameChapter(a, b) {
  return Math.abs(a - b) <= Math.max(3000, Math.floor(Math.max(a, b) / 100));
}

const chapterScore = (a, b) => (!sameChapter(a, b) ? 0 : Math.abs(a - b) <= 250 ? 2 : 1);

/** Aligned chapter pairs [i in a, j in b] (longest common subsequence by score). */
export function alignChapters(a, b) {
  const n = a.length;
  const m = b.length;
  if (n === 0 || m === 0) return [];
  const t = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const s = chapterScore(a[i - 1], b[j - 1]);
      const diagonal = s > 0 ? t[i - 1][j - 1] + s : 0;
      t[i][j] = Math.max(diagonal, t[i - 1][j], t[i][j - 1]);
    }
  }
  const pairs = [];
  let i = n;
  let j = m;
  while (i > 0 && j > 0) {
    const s = chapterScore(a[i - 1], b[j - 1]);
    if (s > 0 && t[i][j] === t[i - 1][j - 1] + s) {
      pairs.push([i - 1, j - 1]);
      i -= 1;
      j -= 1;
    } else if (t[i - 1][j] >= t[i][j - 1]) i -= 1;
    else j -= 1;
  }
  return pairs.reverse();
}

const startsOf = (d) => d.reduce((acc, x, k) => (acc.push(k === 0 ? 0 : acc[k - 1] + d[k - 1]), acc), []);

/** A position on the cut `from` on the cut `to` (chapter durations), or null without alignment. */
export function convertPosition(positionMs, from, to) {
  const end = to.reduce((s, x) => s + x, 0);
  if (from.length === to.length && from.every((x, k) => x === to[k])) return Math.min(positionMs, end);
  const pairs = alignChapters(from, to);
  if (pairs.length === 0) return null;
  const fs = startsOf(from);
  const ts = startsOf(to);
  let i = 0;
  for (let k = 0; k < fs.length; k++) if (fs[k] <= positionMs) i = k;
  const same = pairs.find(([a]) => a === i);
  if (same) return Math.min(ts[same[1]] + Math.min(positionMs - fs[i], to[same[1]]), end);
  const next = pairs.find(([a]) => a > i);
  if (next) return ts[next[1]];
  const last = pairs[pairs.length - 1][1];
  return ts[last] + to[last];
}

/** The one trim of at most two chapters per end of `catalogue` with `seconds` (± 2.5 s), or null. */
export function trimCut(catalogue, seconds) {
  const n = catalogue.length;
  let found = null;
  for (let head = 0; head <= Math.min(2, n); head++) {
    for (let tail = 0; tail <= Math.min(2, n - head); tail++) {
      if (head + tail === 0 || head + tail >= n) continue;
      const part = catalogue.slice(head, n - tail);
      if (Math.abs(part.reduce((s, x) => s + x, 0) - seconds * 1000) <= 2500) {
        if (found) return null;
        found = part;
      }
    }
  }
  return found;
}
