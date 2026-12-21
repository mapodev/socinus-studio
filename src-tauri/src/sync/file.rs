//! The `.sscloud` file (§6): layout, header, chunks, validation in the order of §6.5, and the
//! writer.

use std::io::{Read, Write};

use flate2::read::DeflateDecoder;
use flate2::write::DeflateEncoder;
use flate2::Compression;
use serde_json::{json, Map, Value};

use super::canon::{canon, cmp_utf16, is_int, parse_canonical, safe_int, sha256hex, MAX_SAFE};
use super::catalogue::Catalogue;
use super::crypto::{self, Keys, KDF_MAX_ITER, KDF_MIN_ITER, KDF_NAME};
use super::hlc::{is_device_id, is_hex};
use super::merge::{put, State};
use super::record::{from_wire_in_file, is_field_name, to_wire, Record, MAX_ACKS};
use super::{fail, SyncError};

pub const MAGIC: &[u8; 7] = b"SSCLOUD";
pub const END_MARK: &[u8; 8] = b"SSEND\0\0\0";
pub const FORMAT_MAJOR: u8 = 1;
/// The highest minor this implementation writes (§12.2).
pub const FORMAT_MINOR: u64 = 3;

/// §6.4 limits.
pub const MAX_HEADER: usize = 1 << 20;
pub const MAX_CHUNKS: usize = 1024;
pub const MAX_ALIASES: usize = 64;
pub const MAX_PART_RAW: u64 = 20 * 1024 * 1024;
pub const PART_TARGET: usize = 4 * 1024 * 1024;
pub const MAX_TOTAL_RAW: u64 = 256 * 1024 * 1024;
pub const MAX_RECORDS: usize = 1_000_000;
pub const MAX_FILE: u64 = 50 * 1024 * 1024;
pub const MAX_LINE: usize = 2 * 1024 * 1024;
pub const MAX_UNKNOWN_RAW: u64 = 8 * 1024 * 1024;
/// Studio's own soft limit on Σ `rawLen` (below the format's [`MAX_TOTAL_RAW`]): a file that would
/// inflate to more is refused as too large before a chunk is inflated, and none is written.
pub const CLIENT_MAX_RAW: u64 = 64 * 1024 * 1024;

/// `enc` of the header (§6.2, §10).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EncHeader {
    pub iter: u32,
    pub key_check: String,
    pub salt: String,
}

/// One chunk table entry (§6.2).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChunkEntry {
    pub entity: String,
    pub len: u64,
    pub nonce: Option<String>,
    pub offset: u64,
    pub part: u32,
    pub raw_len: u64,
    pub sha256: String,
}

/// A checked header. `raw` is the header object as read (unknown keys included, §6.2).
#[derive(Debug, Clone, PartialEq)]
pub struct Header {
    pub aliases: Vec<String>,
    pub chunks: Vec<ChunkEntry>,
    pub drop_acks: Option<Vec<String>>,
    pub drop_epoch: u64,
    pub enc: Option<EncHeader>,
    pub minor: u64,
    pub mac: Option<String>,
    pub restart_of: Option<String>,
    pub rev: u64,
    pub sync_id: String,
    pub written_at: i64,
    pub written_by: String,
    pub raw: Value,
}

impl Header {
    /// `encExpected` of a set linked from this file (§10.4).
    pub fn enc_expected(&self) -> Option<EncHeader> {
        self.enc.clone()
    }

    /// §6.4: Σ `rawLen` of the parts of entities the catalogue does not know.
    pub fn unknown_raw(&self, cat: &Catalogue) -> u64 {
        self.chunks.iter().filter(|c| !cat.entities.contains_key(&c.entity)).map(|c| c.raw_len).sum()
    }

    /// Σ `rawLen` of every part.
    pub fn total_raw(&self) -> u64 {
        self.chunks.iter().map(|c| c.raw_len).sum()
    }

    /// §9.5: whether a device with `sync_id` and `aliases` accepts this file.
    pub fn accepts(&self, sync_id: &str, aliases: &[String]) -> bool {
        self.sync_id == sync_id || self.aliases.iter().any(|a| a == sync_id) || aliases.contains(&self.sync_id)
    }
}

/// A valid file (§6.5).
#[derive(Debug, Clone)]
pub struct Decoded {
    pub header: Header,
    pub state: State,
}

/// How a reader gets the keys of an encrypted file.
pub enum KeySource<'a> {
    None,
    Passphrase(&'a str),
    Keys(&'a Keys),
}

fn bad_header<T>(d: &str) -> Result<T, SyncError> {
    fail("E_HEADER", d)
}

fn str_list(v: Option<&Value>, max: usize, ok: impl Fn(&str) -> bool, what: &str) -> Result<Vec<String>, SyncError> {
    let Some(a) = v.and_then(Value::as_array) else { return bad_header(what) };
    if a.len() > max {
        return bad_header(what);
    }
    let mut out: Vec<String> = Vec::with_capacity(a.len());
    for x in a {
        match x.as_str() {
            Some(s) if ok(s) && out.last().is_none_or(|p| p.as_str() < s) => out.push(s.to_string()),
            _ => return bad_header(what),
        }
    }
    Ok(out)
}

fn only_keys(v: &Value, allowed: &[&str]) -> bool {
    v.as_object().is_some_and(|o| o.keys().all(|k| allowed.contains(&k.as_str())))
}

/// §6.2 / §6.5 step 8: checks a parsed header; returns it with the total stored chunk length.
fn check_header(h: &Value, major: u8) -> Result<(Header, u64), SyncError> {
    let Some(o) = h.as_object() else { return bad_header("object") };
    if o.get("format").and_then(Value::as_str) != Some("socinus-sync") {
        return bad_header("format");
    }
    let fv = o.get("formatVersion").unwrap_or(&Value::Null);
    if !only_keys(fv, &["major", "minor"]) || safe_int(&fv["major"]) != Some(i64::from(major)) || !is_int(&fv["minor"], 0, 65535) {
        return bad_header("formatVersion");
    }
    let sync_id = match o.get("syncId").and_then(Value::as_str) {
        Some(s) if is_hex(s, 32) => s.to_string(),
        _ => return bad_header("syncId"),
    };
    let aliases = str_list(o.get("aliases"), MAX_ALIASES, |a| is_hex(a, 32) && a != sync_id, "aliases")?;
    let (Some(rev), Some(drop_epoch)) = (
        o.get("rev").filter(|x| is_int(x, 1, MAX_SAFE)).and_then(safe_int),
        o.get("dropEpoch").filter(|x| is_int(x, 0, MAX_SAFE)).and_then(safe_int),
    ) else {
        return bad_header("rev/dropEpoch");
    };
    let restart_of = match o.get("restartOf") {
        None => None,
        Some(x) => match x.as_str() {
            Some(s) if is_hex(s, 32) => Some(s.to_string()),
            _ => return bad_header("restartOf"),
        },
    };
    let drop_acks = match o.get("dropAcks") {
        None => None,
        Some(x) => {
            let acks = str_list(Some(x), MAX_ACKS, is_device_id, "dropAcks")?;
            if acks.is_empty() || drop_epoch == 0 {
                return bad_header("dropAcks");
            }
            Some(acks)
        }
    };
    let written_by = match o.get("writtenBy").and_then(Value::as_str) {
        Some(s) if is_device_id(s) => s.to_string(),
        _ => return bad_header("writtenBy/At"),
    };
    let Some(written_at) = o.get("writtenAt").filter(|x| is_int(x, 0, 9_999_999_999_999)).and_then(safe_int) else {
        return bad_header("writtenBy/At");
    };
    let (enc, mac) = match o.get("enc") {
        Some(Value::Null) => {
            if o.contains_key("mac") {
                return bad_header("mac without enc");
            }
            (None, None)
        }
        e => {
            let e = e.unwrap_or(&Value::Null);
            if !only_keys(e, &["kdf", "iter", "salt", "keyCheck"]) || e["kdf"].as_str() != Some(KDF_NAME) {
                return bad_header("enc");
            }
            let iter = safe_int(&e["iter"]).filter(|i| (i64::from(KDF_MIN_ITER)..=i64::from(KDF_MAX_ITER)).contains(i));
            let (Some(iter), Some(salt), Some(key_check)) = (
                iter,
                e["salt"].as_str().filter(|s| is_hex(s, 32)),
                e["keyCheck"].as_str().filter(|s| is_hex(s, 16)),
            ) else {
                return bad_header("enc");
            };
            let Some(mac) = o.get("mac").and_then(Value::as_str).filter(|s| is_hex(s, 64)) else { return bad_header("mac") };
            (Some(EncHeader { iter: iter as u32, key_check: key_check.into(), salt: salt.into() }), Some(mac.to_string()))
        }
    };
    let Some(chunks_v) = o.get("chunks").and_then(Value::as_array).filter(|c| c.len() <= MAX_CHUNKS) else {
        return bad_header("chunks");
    };
    let mut chunks: Vec<ChunkEntry> = Vec::with_capacity(chunks_v.len());
    let mut off: u64 = 0;
    for c in chunks_v {
        if !only_keys(c, &["entity", "offset", "len", "part", "rawLen", "sha256", "nonce"]) {
            return bad_header("chunk keys");
        }
        let entity = match c["entity"].as_str() {
            Some(e) if is_field_name(e) => e.to_string(),
            _ => return bad_header("chunk entity"),
        };
        // parts of one entity are adjacent and numbered 0, 1, 2, ...; entities strictly ascending
        let part = safe_int(&c["part"]).filter(|p| (0..MAX_CHUNKS as i64).contains(p));
        let part_ok = match (chunks.last(), part) {
            (_, None) => false,
            (Some(prev), Some(p)) if prev.entity == entity => p == i64::from(prev.part) + 1,
            (prev, Some(p)) => p == 0 && prev.is_none_or(|x| cmp_utf16(&x.entity, &entity).is_lt()),
        };
        if !part_ok {
            return bad_header("chunk entity/part order");
        }
        let len = safe_int(&c["len"]).filter(|x| *x >= 1);
        let raw_len = safe_int(&c["rawLen"]).filter(|x| *x >= 1);
        let sha = c["sha256"].as_str().filter(|s| is_hex(s, 64));
        let (true, Some(len), Some(raw_len), Some(sha)) = (safe_int(&c["offset"]) == Some(off as i64), len, raw_len, sha) else {
            return bad_header("chunk table");
        };
        let (len, raw_len) = (len as u64, raw_len as u64);
        if len > MAX_FILE || raw_len > MAX_PART_RAW {
            return fail("E_TOO_LARGE", entity);
        }
        let nonce = match c.get("nonce") {
            None => None,
            Some(n) => Some(n.as_str().filter(|s| is_hex(s, 24)).ok_or_else(|| SyncError::new("E_HEADER", "nonce"))?.to_string()),
        };
        if enc.is_some() != nonce.is_some() {
            return bad_header("nonce");
        }
        chunks.push(ChunkEntry { entity, len, nonce, offset: off, part: part.unwrap_or(0) as u32, raw_len, sha256: sha.to_string() });
        off += len;
    }
    if chunks.iter().map(|c| c.raw_len).sum::<u64>() > MAX_TOTAL_RAW {
        return fail("E_TOO_LARGE", "total raw");
    }
    let header = Header {
        aliases,
        chunks,
        drop_acks,
        drop_epoch: drop_epoch as u64,
        enc,
        minor: safe_int(&fv["minor"]).unwrap_or(0) as u64,
        mac,
        restart_of,
        rev: rev as u64,
        sync_id,
        written_at,
        written_by,
        raw: h.clone(),
    };
    Ok((header, off))
}

/// §6.5 steps 1–11 (no key needed): the checked header, or the error of the first failing step.
pub fn read_header(buf: &[u8]) -> Result<Header, SyncError> {
    read_header_at(buf).map(|(h, _)| h)
}

/// The header alone, for a file of which only the first bytes were read (the retention of
/// retired files needs `writtenAt` only): steps 1–9 of §6.5, no end mark.
pub fn read_header_head(buf: &[u8]) -> Result<Header, SyncError> {
    head_at(buf).map(|(h, _, _)| h)
}

fn read_header_at(buf: &[u8]) -> Result<(Header, usize), SyncError> {
    let (header, header_len, total) = head_at(buf)?;
    let end = 12 + header_len as u64 + total;
    if end + 8 > MAX_FILE {
        return fail("E_TOO_LARGE", "file");
    }
    if (buf.len() as u64) < end + 8 {
        return fail("E_TRUNCATED", "");
    }
    let end = end as usize;
    if &buf[end..end + 8] != END_MARK {
        return fail("E_ENDMARK", "");
    }
    Ok((header, 12 + header_len))
}

fn head_at(buf: &[u8]) -> Result<(Header, usize, u64), SyncError> {
    if buf.is_empty() {
        return fail("E_EMPTY", "");
    }
    // a file whose space a provider reserved but did not fill yet: still arriving, not foreign
    if buf[..buf.len().min(12)].iter().all(|&b| b == 0) {
        return fail("E_TRUNCATED", "zeros");
    }
    if buf.len() < 12 {
        let n = buf.len().min(7);
        return fail(if buf[..n] == MAGIC[..n] { "E_TRUNCATED" } else { "E_MAGIC" }, "");
    }
    if &buf[..7] != MAGIC || buf[7] == 0 {
        return fail("E_MAGIC", "");
    }
    let major = buf[7];
    if major > FORMAT_MAJOR {
        return fail("E_MAJOR", major.to_string()); // §12.1: nothing after the major byte is interpreted
    }
    let header_len = u32::from_le_bytes([buf[8], buf[9], buf[10], buf[11]]) as usize;
    if header_len == 0 || header_len > MAX_HEADER {
        return fail("E_HEADER", "length");
    }
    if 12 + header_len > buf.len() {
        return fail("E_TRUNCATED", "");
    }
    let text = std::str::from_utf8(&buf[12..12 + header_len]).map_err(|_| SyncError::new("E_HEADER", "utf-8"))?;
    let value = parse_canonical(text).map_err(|e| SyncError::new("E_HEADER", e.to_string()))?;
    let (header, total) = check_header(&value, major)?;
    Ok((header, header_len, total))
}

/// §10.4: `E_DOWNGRADE` unless the file's encryption equals what the device linked to. Checked on
/// the header, before any key is derived.
pub fn check_enc_expected(header: &Header, expected: Option<&EncHeader>) -> Result<(), SyncError> {
    if header.enc.as_ref() == expected {
        Ok(())
    } else {
        fail("E_DOWNGRADE", "encryption differs")
    }
}

/// Inflates raw DEFLATE, stopping at `raw_len + 1` bytes (§6.5 step 13).
fn inflate(body: &[u8], raw_len: u64) -> Result<Vec<u8>, SyncError> {
    let mut out = Vec::with_capacity(raw_len as usize);
    DeflateDecoder::new(body).take(raw_len + 1).read_to_end(&mut out).map_err(|_| SyncError::new("E_CHUNK_DEFLATE", "inflate"))?;
    if out.len() as u64 != raw_len {
        return fail("E_CHUNK_DEFLATE", "rawLen");
    }
    Ok(out)
}

/// §6.5: full validation. Returns the header and state of a valid file, or the code of the first
/// failing step. Nothing of an invalid file is returned.
pub fn decode_file(buf: &[u8], key: KeySource<'_>) -> Result<Decoded, SyncError> {
    let (header, base) = read_header_at(buf)?;
    let derived;
    let keys: Option<&Keys> = match &header.enc {
        None => None,
        Some(enc) => {
            let k = match key {
                KeySource::None => return fail("E_NEED_KEY", ""),
                KeySource::Keys(k) => k,
                KeySource::Passphrase(p) => {
                    derived = crypto::derive_keys(p, &enc.salt, enc.iter)?;
                    &derived
                }
            };
            if k.key_check != enc.key_check {
                return fail("E_WRONG_KEY", "");
            }
            if !crypto::verify_header_mac(k, &header.raw, header.mac.as_deref().unwrap_or("")) {
                return fail("E_MAC", "");
            }
            Some(k)
        }
    };
    let mut state = State::new();
    let mut records = 0usize;
    let mut prev: Option<String> = None;
    for c in &header.chunks {
        let start = base + c.offset as usize;
        let mut body = buf[start..start + c.len as usize].to_vec();
        if sha256hex(&body) != c.sha256 {
            return fail("E_CHUNK_HASH", c.entity.clone());
        }
        if let Some(k) = keys {
            let nonce = hex::decode(c.nonce.as_deref().unwrap_or("")).unwrap_or_default();
            body = crypto::open(k, &nonce, &crypto::chunk_aad(&header.sync_id, &c.entity, c.part), &body)
                .map_err(|_| SyncError::new("E_CHUNK_TAG", c.entity.clone()))?;
        }
        let raw = inflate(&body, c.raw_len)?;
        let text = String::from_utf8(raw).map_err(|_| SyncError::new("E_RECORD", "utf-8"))?;
        let Some(text) = text.strip_suffix('\n') else { return fail("E_RECORD", "last line") };
        if c.part == 0 {
            prev = None; // ids ascend across the parts of one entity
        }
        for line in text.split('\n') {
            if line.len() > MAX_LINE {
                return fail("E_RECORD", "line too long");
            }
            let rec = parse_canonical(line)
                .and_then(|w| from_wire_in_file(&w))
                .map_err(|e| SyncError::new("E_RECORD", format!("{}: {e}", c.entity)))?;
            if prev.as_deref().is_some_and(|p| cmp_utf16(p, &rec.id).is_ge()) {
                return fail("E_CHUNK_ORDER", c.entity.clone());
            }
            prev = Some(rec.id.clone());
            put(&mut state, &c.entity, rec);
            records += 1;
            if records > MAX_RECORDS {
                return fail("E_TOO_LARGE", "records");
            }
        }
    }
    Ok(Decoded { header, state })
}

/// Encryption of a write: the keys and the `salt`/`iter` of `encExpected` (§10.4).
pub struct EncodeEnc<'a> {
    pub keys: &'a Keys,
    pub salt: String,
    pub iter: u32,
}

/// The header fields of a write (§6.2).
pub struct EncodeOpts<'a> {
    pub sync_id: String,
    pub aliases: Vec<String>,
    pub rev: u64,
    pub drop_epoch: u64,
    pub drop_acks: Option<Vec<String>>,
    pub restart_of: Option<String>,
    pub written_by: String,
    pub written_at: i64,
    pub enc: Option<EncodeEnc<'a>>,
    /// Start a new part when the next line would take a part above this many raw bytes (§6.3).
    pub part_raw: usize,
}

/// The JSONL of records sorted by id (one wire line each).
pub fn encode_chunk_raw<'a>(records: impl IntoIterator<Item = &'a Record>) -> Result<Vec<u8>, SyncError> {
    let mut recs: Vec<&Record> = records.into_iter().collect();
    recs.sort_by(|a, b| cmp_utf16(&a.id, &b.id));
    let mut out = Vec::new();
    for r in recs {
        out.extend_from_slice(canon(&to_wire(r))?.as_bytes());
        out.push(b'\n');
    }
    Ok(out)
}

fn deflate(raw: &[u8]) -> Result<Vec<u8>, SyncError> {
    let mut e = DeflateEncoder::new(Vec::new(), Compression::best());
    e.write_all(raw).and_then(|_| e.finish()).map_err(|e| SyncError::new("E_CHUNK_DEFLATE", e.to_string()))
}

/// §6: writes a state as a file. Every newly sealed chunk gets a random nonce (§10.2). A state that
/// breaks a limit of §6.4 is not written (`E_TOO_LARGE`, with raw bytes per entity as detail).
pub fn encode_file(state: &State, opts: &EncodeOpts<'_>) -> Result<Vec<u8>, SyncError> {
    let mut parts: Vec<(&str, Vec<u8>)> = Vec::new();
    let mut records = 0usize;
    let mut sizes: Vec<String> = Vec::new();
    for (entity, m) in state {
        let mut cur: Vec<u8> = Vec::new();
        let mut entity_raw = 0usize;
        let mut recs: Vec<&Record> = m.values().collect();
        recs.sort_by(|a, b| cmp_utf16(&a.id, &b.id));
        for r in recs {
            let line = canon(&to_wire(r))?;
            if line.len() > MAX_LINE {
                return fail("E_TOO_LARGE", format!("{entity} {}: line of {} bytes", r.id, line.len()));
            }
            if !cur.is_empty() && cur.len() + line.len() + 1 > opts.part_raw {
                parts.push((entity, std::mem::take(&mut cur)));
            }
            cur.extend_from_slice(line.as_bytes());
            cur.push(b'\n');
            entity_raw += line.len() + 1;
            records += 1;
        }
        if !cur.is_empty() {
            parts.push((entity, cur));
        }
        if entity_raw > 0 {
            sizes.push(format!("{entity}={entity_raw}"));
        }
    }
    let total: u64 = parts.iter().map(|(_, p)| p.len() as u64).sum();
    if records > MAX_RECORDS || total > MAX_TOTAL_RAW || parts.len() > MAX_CHUNKS || parts.iter().any(|(_, p)| p.len() as u64 > MAX_PART_RAW) {
        return fail("E_TOO_LARGE", sizes.join(" "));
    }
    let mut chunks = Vec::with_capacity(parts.len());
    let mut bodies: Vec<Vec<u8>> = Vec::with_capacity(parts.len());
    let (mut offset, mut part, mut prev): (u64, u32, Option<&str>) = (0, 0, None);
    for (entity, raw) in &parts {
        part = if prev == Some(*entity) { part + 1 } else { 0 };
        prev = Some(entity);
        let mut body = deflate(raw)?;
        let mut entry = Map::new();
        if let Some(enc) = &opts.enc {
            let nonce = crypto::random_nonce();
            body = crypto::seal(enc.keys, &nonce, &crypto::chunk_aad(&opts.sync_id, entity, part), &body)?;
            entry.insert("nonce".into(), json!(hex::encode(nonce)));
        }
        entry.insert("entity".into(), json!(entity));
        entry.insert("len".into(), json!(body.len()));
        entry.insert("offset".into(), json!(offset));
        entry.insert("part".into(), json!(part));
        entry.insert("rawLen".into(), json!(raw.len()));
        entry.insert("sha256".into(), json!(sha256hex(&body)));
        offset += body.len() as u64;
        chunks.push(Value::Object(entry));
        bodies.push(body);
    }
    let mut header = json!({
        "aliases": opts.aliases,
        "chunks": chunks,
        "dropEpoch": opts.drop_epoch,
        "enc": Value::Null,
        "format": "socinus-sync",
        "formatVersion": {"major": FORMAT_MAJOR, "minor": FORMAT_MINOR},
        "rev": opts.rev,
        "syncId": opts.sync_id,
        "writtenAt": opts.written_at,
        "writtenBy": opts.written_by,
    });
    if let Some(r) = &opts.restart_of {
        header["restartOf"] = json!(r);
    }
    if let Some(a) = opts.drop_acks.as_ref().filter(|a| !a.is_empty()) {
        header["dropAcks"] = json!(a);
    }
    if let Some(enc) = &opts.enc {
        header["enc"] = json!({"iter": enc.iter, "kdf": KDF_NAME, "keyCheck": enc.keys.key_check, "salt": enc.salt});
        header["mac"] = json!(crypto::header_mac(enc.keys, &header)?);
    }
    let hb = canon(&header)?;
    if hb.len() > MAX_HEADER {
        return fail("E_TOO_LARGE", "header");
    }
    let mut out = Vec::with_capacity(12 + hb.len() + offset as usize + 8);
    out.extend_from_slice(MAGIC);
    out.push(FORMAT_MAJOR);
    out.extend_from_slice(&(hb.len() as u32).to_le_bytes());
    out.extend_from_slice(hb.as_bytes());
    for b in &bodies {
        out.extend_from_slice(b);
    }
    out.extend_from_slice(END_MARK);
    if (out.len() as u64) > MAX_FILE {
        return fail("E_TOO_LARGE", sizes.join(" "));
    }
    Ok(out)
}
