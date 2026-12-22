//! Minimal RTMP/RTMPS publishing client (PLAN §6.4): simple handshake, chunk stream in both
//! directions, AMF0 commands (`connect`, `releaseStream`, `FCPublish`, `createStream`,
//! `publish`, `FCUnpublish`, `deleteStream`), protocol control (chunk size, window
//! acknowledgement size, peer bandwidth, acknowledgements, ping).
//!
//! The chunk reader is sans-IO ([`ChunkReader::feed`] / [`ChunkReader::next_message`]), so a
//! read that times out halfway through a chunk never loses bytes.

use std::io::{self, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use rand::RngCore;

use super::amf0::{self, Amf0};
use super::LiveError;

pub const MSG_SET_CHUNK_SIZE: u8 = 1;
pub const MSG_ABORT: u8 = 2;
pub const MSG_ACK: u8 = 3;
pub const MSG_USER_CONTROL: u8 = 4;
pub const MSG_WINDOW_ACK_SIZE: u8 = 5;
pub const MSG_SET_PEER_BANDWIDTH: u8 = 6;
pub const MSG_AUDIO: u8 = 8;
pub const MSG_VIDEO: u8 = 9;
pub const MSG_DATA_AMF3: u8 = 15;
pub const MSG_COMMAND_AMF3: u8 = 17;
pub const MSG_DATA_AMF0: u8 = 18;
pub const MSG_COMMAND_AMF0: u8 = 20;

/// Chunk stream ids used for sending (as FFmpeg/OBS do: control 2, commands 3, media apart).
const CSID_CONTROL: u32 = 2;
const CSID_COMMAND: u32 = 3;
const CSID_AUDIO: u32 = 4;
const CSID_DATA: u32 = 5;
const CSID_VIDEO: u32 = 6;

/// Chunk size the client announces for its own messages.
pub const OUT_CHUNK_SIZE: usize = 4096;
/// Largest message accepted from a server (servers only send small control/command messages).
const MAX_IN_MESSAGE: usize = 4 << 20;
/// Chunk streams a server may keep open at once (real servers use a handful).
const MAX_IN_STREAMS: usize = 64;
/// Bytes the reader holds at most: unparsed input plus partly received messages.
const MAX_IN_BUFFERED: usize = 2 * MAX_IN_MESSAGE;
const HANDSHAKE_SIZE: usize = 1536;

/// One RTMP message.
#[derive(Debug, Clone, PartialEq)]
pub struct Message {
    pub csid: u32,
    pub timestamp: u32,
    pub type_id: u8,
    pub stream_id: u32,
    pub payload: Vec<u8>,
}

fn protocol(msg: impl Into<String>) -> LiveError {
    LiveError::Protocol(msg.into())
}

// -------------------------------------------------------------------------------------------------
// Chunking
// -------------------------------------------------------------------------------------------------

fn basic_header(out: &mut Vec<u8>, fmt: u8, csid: u32) {
    match csid {
        2..=63 => out.push((fmt << 6) | csid as u8),
        64..=319 => out.extend_from_slice(&[fmt << 6, (csid - 64) as u8]),
        _ => {
            let id = csid.clamp(320, 65_599) - 64;
            out.extend_from_slice(&[(fmt << 6) | 1, id as u8, (id >> 8) as u8]);
        }
    }
}

/// Writes messages as chunks: a type-0 header for the first chunk, type-3 headers for the rest.
#[derive(Debug, Clone)]
pub struct ChunkWriter {
    pub chunk_size: usize,
}

impl Default for ChunkWriter {
    fn default() -> Self {
        // RTMP starts with 128-byte chunks until a Set Chunk Size message changes it.
        ChunkWriter { chunk_size: 128 }
    }
}

impl ChunkWriter {
    pub fn write(&self, out: &mut Vec<u8>, csid: u32, timestamp: u32, type_id: u8, stream_id: u32, payload: &[u8]) {
        let extended = timestamp >= 0x00FF_FFFF;
        let ts_field = if extended { 0x00FF_FFFF } else { timestamp };
        basic_header(out, 0, csid);
        out.extend_from_slice(&ts_field.to_be_bytes()[1..]);
        out.extend_from_slice(&(payload.len() as u32).to_be_bytes()[1..]);
        out.push(type_id);
        out.extend_from_slice(&stream_id.to_le_bytes());
        if extended {
            out.extend_from_slice(&timestamp.to_be_bytes());
        }
        let size = self.chunk_size.max(1);
        for (i, part) in payload.chunks(size).enumerate() {
            if i > 0 {
                basic_header(out, 3, csid);
                if extended {
                    out.extend_from_slice(&timestamp.to_be_bytes());
                }
            }
            out.extend_from_slice(part);
        }
    }
}

#[derive(Debug, Default)]
struct InStream {
    has_header: bool,
    timestamp: u32,
    delta: u32,
    length: usize,
    type_id: u8,
    stream_id: u32,
    extended: bool,
    payload: Vec<u8>,
}

/// Reassembles messages from chunks fed in arbitrary pieces.
#[derive(Debug)]
pub struct ChunkReader {
    chunk_size: usize,
    /// Received bytes; those before `start` are consumed (compacted on the next `feed`, so a
    /// server with a tiny chunk size does not shift the buffer once per chunk).
    buf: Vec<u8>,
    start: usize,
    streams: std::collections::HashMap<u32, InStream>,
}

impl Default for ChunkReader {
    fn default() -> Self {
        ChunkReader { chunk_size: 128, buf: Vec::new(), start: 0, streams: Default::default() }
    }
}

fn be24(b: &[u8]) -> u32 {
    (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2])
}

fn be32(b: &[u8]) -> u32 {
    u32::from_be_bytes([b[0], b[1], b[2], b[3]])
}

impl ChunkReader {
    /// Adds received bytes; fails when the reader would hold more than [`MAX_IN_BUFFERED`].
    pub fn feed(&mut self, data: &[u8]) -> Result<(), LiveError> {
        if self.buffered() + data.len() > MAX_IN_BUFFERED {
            return Err(protocol("server sent more data than it lets the client process"));
        }
        if self.start > 0 {
            self.buf.drain(..self.start);
            self.start = 0;
        }
        self.buf.extend_from_slice(data);
        Ok(())
    }

    /// Unparsed bytes plus the payloads of messages still being reassembled.
    pub fn buffered(&self) -> usize {
        self.pending() + self.streams.values().map(|s| s.payload.len()).sum::<usize>()
    }

    pub fn set_chunk_size(&mut self, size: usize) {
        self.chunk_size = size.clamp(1, 1 << 24);
    }

    /// Bytes received but not yet part of a complete chunk.
    pub fn pending(&self) -> usize {
        self.buf.len() - self.start
    }

    /// The next complete message, `None` when more bytes are needed.
    pub fn next_message(&mut self) -> Result<Option<Message>, LiveError> {
        loop {
            match self.next_chunk()? {
                ChunkStep::NeedMore => return Ok(None),
                ChunkStep::Message(m) => return Ok(Some(m)),
                ChunkStep::Partial => {}
            }
        }
    }

    fn next_chunk(&mut self) -> Result<ChunkStep, LiveError> {
        let b = &self.buf[self.start..];
        let Some(&b0) = b.first() else { return Ok(ChunkStep::NeedMore) };
        let fmt = b0 >> 6;
        let (csid, mut pos) = match b0 & 0x3F {
            0 => match b.get(1) {
                Some(x) => (64 + u32::from(*x), 2),
                None => return Ok(ChunkStep::NeedMore),
            },
            1 => match (b.get(1), b.get(2)) {
                (Some(x), Some(y)) => (64 + u32::from(*x) + (u32::from(*y) << 8), 3),
                _ => return Ok(ChunkStep::NeedMore),
            },
            id => (u32::from(id), 1),
        };
        let header_len = [11usize, 7, 3, 0][fmt as usize];
        if b.len() < pos + header_len {
            return Ok(ChunkStep::NeedMore);
        }
        let h = &b[pos..pos + header_len];
        pos += header_len;
        let prev = self.streams.get(&csid);
        if prev.is_none() && self.streams.len() >= MAX_IN_STREAMS {
            return Err(protocol(format!("more than {MAX_IN_STREAMS} chunk streams")));
        }
        if fmt != 0 && prev.is_none_or(|s| !s.has_header) {
            return Err(protocol(format!("chunk type {fmt} on chunk stream {csid} without a previous header")));
        }
        let (mut ts_field, mut length, mut type_id, mut stream_id) = match prev {
            Some(s) => (s.delta, s.length, s.type_id, s.stream_id),
            None => (0, 0, 0, 0),
        };
        if fmt <= 2 {
            ts_field = be24(&h[0..3]);
        }
        if fmt <= 1 {
            length = be24(&h[3..6]) as usize;
            type_id = h[6];
        }
        if fmt == 0 {
            stream_id = u32::from_le_bytes([h[7], h[8], h[9], h[10]]);
        }
        let extended = if fmt <= 2 { ts_field == 0x00FF_FFFF } else { prev.is_some_and(|s| s.extended) };
        if extended {
            if b.len() < pos + 4 {
                return Ok(ChunkStep::NeedMore);
            }
            if fmt <= 2 {
                ts_field = be32(&b[pos..pos + 4]);
            }
            pos += 4;
        }
        if length > MAX_IN_MESSAGE {
            return Err(protocol(format!("message of {length} bytes is too large")));
        }
        let have = prev.map_or(0, |s| s.payload.len());
        let starts = have == 0;
        let n = self.chunk_size.min(length.saturating_sub(have));
        if b.len() < pos + n {
            return Ok(ChunkStep::NeedMore);
        }
        // The whole chunk is there: update the stream state and consume it.
        let data = b[pos..pos + n].to_vec();
        self.start += pos + n;
        let s = self.streams.entry(csid).or_default();
        if fmt <= 2 || !s.has_header {
            s.delta = ts_field;
        }
        if starts {
            s.timestamp = if fmt == 0 { ts_field } else { s.timestamp.wrapping_add(s.delta) };
        }
        s.has_header = true;
        s.length = length;
        s.type_id = type_id;
        s.stream_id = stream_id;
        s.extended = extended;
        s.payload.extend_from_slice(&data);
        if s.payload.len() >= s.length {
            let payload = std::mem::take(&mut s.payload);
            return Ok(ChunkStep::Message(Message { csid, timestamp: s.timestamp, type_id: s.type_id, stream_id: s.stream_id, payload }));
        }
        Ok(ChunkStep::Partial)
    }
}

enum ChunkStep {
    NeedMore,
    Partial,
    Message(Message),
}

// -------------------------------------------------------------------------------------------------
// Target (server URL + stream key)
// -------------------------------------------------------------------------------------------------

/// Where to publish: parsed from the server URL of a destination and its stream key.
#[derive(Clone, PartialEq)]
pub struct Target {
    pub tls: bool,
    pub host: String,
    pub port: u16,
    pub app: String,
    pub tc_url: String,
    pub stream: String,
}

impl std::fmt::Debug for Target {
    // The stream key is a secret: never in debug output or logs.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Target").field("tls", &self.tls).field("host", &self.host).field("port", &self.port).field("app", &self.app).finish_non_exhaustive()
    }
}

/// A server URL taken apart. Platforms often show a "full" URL with the stream key appended
/// (`rtmp://a.rtmp.youtube.com/live2/<key>`, Facebook adds `?s_bl=…` to the key): everything after
/// the application path is that key. It never stays in the URL — `live.json` would hold it in plain
/// text — but moves to the keychain ([`super::config::sanitize`]).
#[derive(Clone, PartialEq)]
pub struct ServerUrl {
    pub tls: bool,
    pub host: String,
    pub port: u16,
    /// The application: the first path segment.
    pub app: String,
    /// The URL up to and including the application (as typed, without a trailing `/`).
    pub base: String,
    /// What followed the application, if anything: the stream key.
    pub key: Option<String>,
}

impl std::fmt::Debug for ServerUrl {
    // `key` is a secret: never in debug output or logs.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ServerUrl").field("base", &self.base).field("has_key", &self.key.is_some()).finish_non_exhaustive()
    }
}

/// Splits a server URL (`rtmp://` or `rtmps://`, host, application path, optionally a key).
/// Error texts never repeat the URL (it may contain a key).
pub fn split_server(server: &str) -> Result<ServerUrl, LiveError> {
    let bad = |why: &str| LiveError::Config(format!("server URL: {why}"));
    let server = server.trim();
    if server.len() > 1024 || server.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(bad("invalid characters"));
    }
    let url = tauri::Url::parse(server).map_err(|_| bad("not a URL"))?;
    let tls = match url.scheme() {
        "rtmp" => false,
        "rtmps" => true,
        _ => return Err(bad("only rtmp:// and rtmps:// are supported")),
    };
    if !url.username().is_empty() || url.password().is_some() {
        return Err(bad("credentials in the URL are not allowed"));
    }
    if url.fragment().is_some() {
        return Err(bad("fragment not allowed"));
    }
    let host = url.host_str().filter(|h| !h.is_empty()).ok_or_else(|| bad("no host"))?.trim_start_matches('[').trim_end_matches(']').to_string();
    let port = url.port().unwrap_or(if tls { 443 } else { 1935 });
    // Path and query as typed (the parsed URL would percent-encode a key's characters).
    let after_scheme = server.find("://").map(|i| i + 3).ok_or_else(|| bad("not a URL"))?;
    let path_at = server[after_scheme..].find(['/', '?']).map(|i| after_scheme + i).ok_or_else(|| bad("no application path"))?;
    let rest = server[path_at..].strip_prefix('/').ok_or_else(|| bad("no application path"))?;
    let mut app_len = rest.find(['/', '?']).unwrap_or(rest.len());
    // Wowza's default application instance belongs to the application, not to a key.
    if let Some(instance) = rest[app_len..].strip_prefix("/_definst_") {
        if instance.is_empty() || instance.starts_with(['/', '?']) {
            app_len += "/_definst_".len();
        }
    }
    let app = &rest[..app_len];
    if app.is_empty() {
        return Err(bad("no application path"));
    }
    let tail = &rest[app_len..];
    let key = if tail.starts_with('?') {
        return Err(bad("query not allowed"));
    } else {
        let k = tail.trim_start_matches('/');
        let k = k.strip_suffix('/').unwrap_or(k);
        (!k.is_empty()).then(|| k.to_string())
    };
    let base = server[..path_at + 1 + app_len].to_string();
    Ok(ServerUrl { tls, host, port, app: app.to_string(), base, key })
}

/// Checks a server URL without a key (what `live.json` may hold).
pub fn parse_server(server: &str) -> Result<ServerUrl, LiveError> {
    let url = split_server(server)?;
    if url.key.is_some() {
        return Err(LiveError::Config("server URL: contains a stream key".into()));
    }
    Ok(url)
}

impl Target {
    pub fn new(server: &str, key: &str) -> Result<Target, LiveError> {
        let ServerUrl { tls, host, port, app, .. } = parse_server(server)?;
        let key = key.trim();
        if key.is_empty() {
            return Err(LiveError::Config("no stream key".into()));
        }
        let scheme = if tls { "rtmps" } else { "rtmp" };
        let default_port = if tls { 443 } else { 1935 };
        let host_part = if host.contains(':') { format!("[{host}]") } else { host.clone() };
        let tc_url = if port == default_port { format!("{scheme}://{host_part}/{app}") } else { format!("{scheme}://{host_part}:{port}/{app}") };
        Ok(Target { tls, host, port, app, tc_url, stream: key.to_string() })
    }
}

/// Replaces every occurrence of the stream key in a message (server texts may echo it). Red5 and
/// Ant Media echo the stream name alone: the key without its query string and without an
/// `mp4:`/`f4v:` prefix (`StreamService.publish`), which is hidden as well.
pub fn redact(text: &str, key: &str) -> String {
    let key = key.trim();
    let name = key.split('?').next().unwrap_or(key);
    let bare = name.strip_prefix("mp4:").or_else(|| name.strip_prefix("f4v:")).unwrap_or(name);
    let mut out = text.to_string();
    for part in [key, name, bare] {
        if part.len() >= 4 {
            out = out.replace(part, REDACTED);
        }
    }
    out
}

/// What [`redact`] puts in place of the key.
const REDACTED: &str = "•••";

/// Whether a refusal (the text of [`LiveError::Rejected`], `code: description`) says that the
/// stream key is in use rather than wrong: `NetStream.Publish.BadName` means "already being
/// published" (Adobe's definition; nginx-rtmp "Already publishing", Wowza and Red5 "already in
/// use"), and some servers say so under another code. It happens after a restart while the ingest
/// still holds the earlier connection's stream, which it frees within seconds or minutes, so the
/// session retries it like a lost connection instead of giving up (QA1 #10).
///
/// Red5 and Ant Media answer a wrong key with BadName too ("You are not allowed to publish the
/// stream."), so a description that refuses wins, and a bare BadName counts only without a
/// description; otherwise a wrong key was retried for ten minutes. Their "in use" is BadName with
/// the stream name as the description, which [`redact`] hid: a description that is only the
/// redacted key counts as none (QA2 #2). Only the description is looked at for refusals: codes like
/// `NetStream.Publish.Denied` also carry "stream name already in use".
pub fn in_use(refusal: &str) -> bool {
    let text = refusal.to_ascii_lowercase();
    let (code, description) = text.split_once(": ").unwrap_or((&text, ""));
    if ["not allowed", "auth", "denied", "unauthori", "invalid", "expired", "forbidden"].iter().any(|m| description.contains(m)) {
        return false;
    }
    let only_the_key = description.replace(REDACTED, "").trim_matches(|c: char| c.is_whitespace() || c.is_ascii_punctuation()).is_empty();
    (code == "netstream.publish.badname" && only_the_key) || ["already publish", "in use", "busy"].iter().any(|m| text.contains(m))
}

// -------------------------------------------------------------------------------------------------
// Transport
// -------------------------------------------------------------------------------------------------

/// A byte stream to the server: plain TCP or TLS over TCP.
pub trait Transport: Read + Write + Send {
    fn set_read_timeout(&self, timeout: Option<Duration>) -> io::Result<()>;
    fn set_write_timeout(&self, timeout: Option<Duration>) -> io::Result<()>;
    fn shutdown(&mut self);
}

impl Transport for TcpStream {
    fn set_read_timeout(&self, timeout: Option<Duration>) -> io::Result<()> {
        TcpStream::set_read_timeout(self, timeout)
    }
    fn set_write_timeout(&self, timeout: Option<Duration>) -> io::Result<()> {
        TcpStream::set_write_timeout(self, timeout)
    }
    fn shutdown(&mut self) {
        let _ = TcpStream::shutdown(self, std::net::Shutdown::Both);
    }
}

impl Transport for rustls::StreamOwned<rustls::ClientConnection, TcpStream> {
    fn set_read_timeout(&self, timeout: Option<Duration>) -> io::Result<()> {
        self.sock.set_read_timeout(timeout)
    }
    fn set_write_timeout(&self, timeout: Option<Duration>) -> io::Result<()> {
        self.sock.set_write_timeout(timeout)
    }
    fn shutdown(&mut self) {
        self.conn.send_close_notify();
        let _ = self.conn.complete_io(&mut self.sock);
        let _ = self.sock.shutdown(std::net::Shutdown::Both);
    }
}

fn tls_config() -> Result<Arc<rustls::ClientConfig>, LiveError> {
    static CONFIG: OnceLock<Result<Arc<rustls::ClientConfig>, String>> = OnceLock::new();
    CONFIG
        .get_or_init(|| {
            use rustls_platform_verifier::BuilderVerifierExt;
            // The process default when one is installed (the updater plugin installs ring's),
            // otherwise ring itself — the same, deprecated, provider (`commands::updates`).
            #[allow(deprecated)]
            let provider = rustls::crypto::CryptoProvider::get_default().cloned().unwrap_or_else(|| Arc::new(rustls::crypto::ring::default_provider()));
            rustls::ClientConfig::builder_with_provider(provider)
                .with_safe_default_protocol_versions()
                .map_err(|e| e.to_string())?
                .with_platform_verifier()
                .map_err(|e| e.to_string())
                .map(|b| Arc::new(b.with_no_client_auth()))
        })
        .clone()
        .map_err(LiveError::Tls)
}

/// Write timeout while publishing: a stalled network fails the connection (and reconnects)
/// instead of blocking the destination thread for long.
const STREAM_WRITE_TIMEOUT: Duration = Duration::from_secs(5);

/// Time left until `deadline`, or a timeout error naming `what`.
fn remaining(deadline: Instant, what: &str) -> Result<Duration, LiveError> {
    let left = deadline.saturating_duration_since(Instant::now());
    if left < Duration::from_millis(1) {
        return Err(LiveError::Timeout(what.into()));
    }
    Ok(left)
}

/// Resolves the host within the deadline (the system resolver has no timeout of its own, so it
/// runs on a helper thread that is abandoned when the deadline passes).
fn resolve(host: &str, port: u16, deadline: Instant) -> Result<Vec<std::net::SocketAddr>, LiveError> {
    let (tx, rx) = std::sync::mpsc::channel();
    let name = host.to_string();
    std::thread::Builder::new()
        .name("live-resolve".into())
        .spawn(move || {
            let _ = tx.send((name.as_str(), port).to_socket_addrs().map(Iterator::collect::<Vec<_>>));
        })
        .map_err(LiveError::Io)?;
    match rx.recv_timeout(remaining(deadline, "name resolution")?) {
        Ok(Ok(addrs)) => Ok(addrs),
        Ok(Err(e)) => Err(LiveError::Connect(format!("{host}: {e}"))),
        Err(_) => Err(LiveError::Timeout("name resolution".into())),
    }
}

/// Opens TCP (and TLS for `rtmps`, certificates checked by the platform verifier); every step,
/// across all addresses of the host, ends by `deadline`.
pub fn open(target: &Target, deadline: Instant) -> Result<Box<dyn Transport>, LiveError> {
    let addrs = resolve(&target.host, target.port, deadline)?;
    let mut last = None;
    let mut tcp = None;
    for addr in addrs {
        let Ok(left) = remaining(deadline, "connection") else { break };
        match TcpStream::connect_timeout(&addr, left) {
            Ok(s) => {
                tcp = Some(s);
                break;
            }
            Err(e) => last = Some(e),
        }
    }
    let tcp = tcp.ok_or_else(|| match last {
        Some(e) => LiveError::Connect(format!("{}: {e}", target.host)),
        None if Instant::now() >= deadline => LiveError::Timeout("connection".into()),
        None => LiveError::Connect(format!("{}: no address", target.host)),
    })?;
    tcp.set_nodelay(true)?;
    let left = remaining(deadline, "connection")?;
    tcp.set_read_timeout(Some(left))?;
    tcp.set_write_timeout(Some(left))?;
    if !target.tls {
        return Ok(Box::new(tcp));
    }
    let name = rustls::pki_types::ServerName::try_from(target.host.clone()).map_err(|_| LiveError::Tls(format!("invalid server name {}", target.host)))?;
    let conn = rustls::ClientConnection::new(tls_config()?, name).map_err(|e| LiveError::Tls(e.to_string()))?;
    let mut stream = rustls::StreamOwned::new(conn, tcp);
    while stream.conn.is_handshaking() {
        let left = remaining(deadline, "TLS handshake")?;
        stream.sock.set_read_timeout(Some(left))?;
        stream.conn.complete_io(&mut stream.sock).map_err(|e| if is_timeout(&e) { LiveError::Timeout("TLS handshake".into()) } else { LiveError::Tls(e.to_string()) })?;
    }
    Ok(Box::new(stream))
}

/// Connects and publishes within `total` (name resolution, every address, TLS, handshake and
/// the RTMP commands together). Once `stop` is set the stream is not published
/// ([`Publisher::publish`]).
pub fn connect(target: &Target, total: Duration, stop: &AtomicBool) -> Result<Publisher, LiveError> {
    let deadline = Instant::now() + total;
    let io = open(target, deadline)?;
    Publisher::publish(io, target, deadline, stop)
}

// -------------------------------------------------------------------------------------------------
// Handshake and publishing
// -------------------------------------------------------------------------------------------------

/// Simple (non-digest) handshake: C0+C1, read S0+S1, C2 = echo of S1, read S2.
pub fn handshake(io: &mut dyn Transport) -> Result<(), LiveError> {
    handshake_io(io).map_err(|e| if is_timeout(&e) { LiveError::Timeout("handshake".into()) } else { e.into() })
}

fn handshake_io(io: &mut dyn Transport) -> io::Result<()> {
    let mut c0c1 = vec![0u8; 1 + HANDSHAKE_SIZE];
    c0c1[0] = 3;
    rand::thread_rng().fill_bytes(&mut c0c1[9..]);
    io.write_all(&c0c1)?;
    io.flush()?;
    let mut s0s1 = vec![0u8; 1 + HANDSHAKE_SIZE];
    io.read_exact(&mut s0s1)?;
    if s0s1[0] != 3 {
        return Err(io::Error::new(io::ErrorKind::InvalidData, format!("server speaks RTMP version {}", s0s1[0])));
    }
    io.write_all(&s0s1[1..])?;
    io.flush()?;
    let mut s2 = vec![0u8; HANDSHAKE_SIZE];
    io.read_exact(&mut s2)?;
    Ok(())
}

fn is_timeout(e: &io::Error) -> bool {
    matches!(e.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut)
}

/// A publishing connection after `NetStream.Publish.Start`.
pub struct Publisher {
    io: Box<dyn Transport>,
    writer: ChunkWriter,
    reader: ChunkReader,
    out: Vec<u8>,
    stream_id: u32,
    key: String,
    next_txn: f64,
    window_ack: u64,
    bytes_in: u64,
    acked: u64,
    bytes_out: u64,
}

impl Publisher {
    /// Handshake, `connect`, `createStream` and `publish` by `deadline`; fails with the server's
    /// reason. A destination turned off while it connects (`stop` set) never publishes: the
    /// connection closes before `publish` with [`LiveError::Closed`] (QA1 #18).
    pub fn publish(io: Box<dyn Transport>, target: &Target, deadline: Instant, stop: &AtomicBool) -> Result<Publisher, LiveError> {
        let mut p = Publisher {
            io,
            writer: ChunkWriter::default(),
            reader: ChunkReader::default(),
            out: Vec::with_capacity(64 * 1024),
            stream_id: 0,
            key: target.stream.clone(),
            next_txn: 1.0,
            window_ack: 0,
            bytes_in: 0,
            acked: 0,
            bytes_out: 0,
        };
        p.io.set_read_timeout(Some(remaining(deadline, "handshake")?))?;
        handshake(p.io.as_mut())?;
        p.control(MSG_SET_CHUNK_SIZE, &(OUT_CHUNK_SIZE as u32).to_be_bytes())?;
        p.writer.chunk_size = OUT_CHUNK_SIZE;
        let connect_txn = p.command(
            0,
            "connect",
            Amf0::Object(vec![
                ("app".into(), Amf0::String(target.app.clone())),
                ("type".into(), Amf0::str("nonprivate")),
                ("flashVer".into(), Amf0::str("FMLE/3.0 (compatible; Socinus Studio)")),
                ("tcUrl".into(), Amf0::String(target.tc_url.clone())),
            ]),
            &[],
        )?;
        let mut create_txn = None;
        let mut publish_sent = false;
        loop {
            p.io.set_read_timeout(Some(remaining(deadline, "publish")?))?;
            let Some(values) = p.next_command()? else { continue };
            let name = values.first().and_then(Amf0::as_str).unwrap_or_default().to_string();
            let txn = values.get(1).and_then(Amf0::as_number).unwrap_or(0.0);
            match name.as_str() {
                "_result" if txn == connect_txn => {
                    let key = p.key.clone();
                    p.command(0, "releaseStream", Amf0::Null, &[Amf0::String(key.clone())])?;
                    p.command(0, "FCPublish", Amf0::Null, &[Amf0::String(key)])?;
                    create_txn = Some(p.command(0, "createStream", Amf0::Null, &[])?);
                }
                "_result" if Some(txn) == create_txn && !publish_sent => {
                    let id = values.get(3).and_then(Amf0::as_number).ok_or_else(|| protocol("createStream without a stream id"))?;
                    if !(1.0..=f64::from(u32::MAX)).contains(&id) {
                        return Err(protocol("invalid stream id"));
                    }
                    p.stream_id = id as u32;
                    if stop.load(Ordering::SeqCst) {
                        return Err(LiveError::Closed);
                    }
                    let key = p.key.clone();
                    p.command(p.stream_id, "publish", Amf0::Null, &[Amf0::String(key), Amf0::str("live")])?;
                    publish_sent = true;
                }
                "_error" if txn == connect_txn || Some(txn) == create_txn => {
                    return Err(LiveError::Rejected(p.status_text(values.get(3))));
                }
                "onStatus" => {
                    let info = values.get(3);
                    let code = info.and_then(|i| i.get("code")).and_then(Amf0::as_str).unwrap_or_default();
                    let level = info.and_then(|i| i.get("level")).and_then(Amf0::as_str).unwrap_or_default();
                    if code == "NetStream.Publish.Start" {
                        p.io.set_write_timeout(Some(STREAM_WRITE_TIMEOUT))?;
                        return Ok(p);
                    }
                    if level == "error" || code.ends_with("BadName") || code.ends_with("Failed") || code.ends_with("Rejected") {
                        return Err(LiveError::Rejected(p.status_text(info)));
                    }
                }
                _ => {}
            }
        }
    }

    fn status_text(&self, info: Option<&Amf0>) -> String {
        let code = info.and_then(|i| i.get("code")).and_then(Amf0::as_str).unwrap_or("error");
        let description = info.and_then(|i| i.get("description")).and_then(Amf0::as_str).unwrap_or_default();
        let text = if description.is_empty() { code.to_string() } else { format!("{code}: {description}") };
        redact(&text, &self.key)
    }

    /// Bytes written to the connection so far.
    pub fn bytes_out(&self) -> u64 {
        self.bytes_out
    }

    fn flush_out(&mut self) -> Result<(), LiveError> {
        if self.out.is_empty() {
            return Ok(());
        }
        let result = self.io.write_all(&self.out).and_then(|()| self.io.flush());
        self.bytes_out += self.out.len() as u64;
        self.out.clear();
        result.map_err(LiveError::from)
    }

    fn control(&mut self, type_id: u8, payload: &[u8]) -> Result<(), LiveError> {
        self.writer.write(&mut self.out, CSID_CONTROL, 0, type_id, 0, payload);
        self.flush_out()
    }

    fn command(&mut self, stream_id: u32, name: &str, object: Amf0, args: &[Amf0]) -> Result<f64, LiveError> {
        let txn = self.next_txn;
        self.next_txn += 1.0;
        let mut values = vec![Amf0::str(name), Amf0::Number(txn), object];
        values.extend_from_slice(args);
        let body = amf0::encode_all(&values);
        self.writer.write(&mut self.out, CSID_COMMAND, 0, MSG_COMMAND_AMF0, stream_id, &body);
        self.flush_out()?;
        Ok(txn)
    }

    /// Sends a media or data message (FLV tag body) on the published stream.
    pub fn send(&mut self, type_id: u8, timestamp: u32, body: &[u8]) -> Result<(), LiveError> {
        let csid = match type_id {
            MSG_AUDIO => CSID_AUDIO,
            MSG_VIDEO => CSID_VIDEO,
            _ => CSID_DATA,
        };
        self.writer.write(&mut self.out, csid, timestamp, type_id, self.stream_id, body);
        self.flush_out()
    }

    /// Reads once (blocking up to the read timeout) and handles what arrived; returns the AMF0
    /// values of a command message if one completed.
    fn next_command(&mut self) -> Result<Option<Vec<Amf0>>, LiveError> {
        if let Some(values) = self.drain()? {
            return Ok(Some(values));
        }
        let mut buf = [0u8; 16 * 1024];
        let n = match self.io.read(&mut buf) {
            Ok(0) => return Err(LiveError::Closed),
            Ok(n) => n,
            Err(e) if is_timeout(&e) => return Err(LiveError::Timeout("server answer".into())),
            Err(e) if e.kind() == io::ErrorKind::Interrupted => return Ok(None),
            Err(e) => return Err(e.into()),
        };
        self.received(&buf[..n])?;
        self.drain()
    }

    fn received(&mut self, data: &[u8]) -> Result<(), LiveError> {
        self.reader.feed(data)?;
        self.bytes_in += data.len() as u64;
        if self.window_ack > 0 && self.bytes_in - self.acked >= self.window_ack {
            self.acked = self.bytes_in;
            let seq = (self.bytes_in & 0xFFFF_FFFF) as u32;
            self.control(MSG_ACK, &seq.to_be_bytes())?;
        }
        Ok(())
    }

    /// Handles complete messages; returns the first command found.
    fn drain(&mut self) -> Result<Option<Vec<Amf0>>, LiveError> {
        while let Some(msg) = self.reader.next_message()? {
            if let Some(values) = self.handle(msg)? {
                return Ok(Some(values));
            }
        }
        Ok(None)
    }

    fn handle(&mut self, msg: Message) -> Result<Option<Vec<Amf0>>, LiveError> {
        let p = &msg.payload;
        match msg.type_id {
            MSG_SET_CHUNK_SIZE if p.len() >= 4 => {
                let size = (be32(p) & 0x7FFF_FFFF) as usize;
                if size == 0 {
                    return Err(protocol("server set chunk size 0"));
                }
                self.reader.set_chunk_size(size);
            }
            MSG_WINDOW_ACK_SIZE if p.len() >= 4 => self.window_ack = u64::from(be32(p)),
            MSG_SET_PEER_BANDWIDTH if p.len() >= 4 => {
                // Answer with our window acknowledgement size, as Flash/FFmpeg clients do.
                let size = be32(p);
                self.control(MSG_WINDOW_ACK_SIZE, &size.to_be_bytes())?;
            }
            MSG_USER_CONTROL if p.len() >= 6 && p[0] == 0 && p[1] == 6 => {
                // Ping request → ping response with the same timestamp.
                let mut pong = vec![0, 7];
                pong.extend_from_slice(&p[2..6]);
                self.control(MSG_USER_CONTROL, &pong)?;
            }
            MSG_COMMAND_AMF0 => return Ok(Some(amf0::decode_all(p)?)),
            MSG_COMMAND_AMF3 if !p.is_empty() => return Ok(Some(amf0::decode_all(&p[1..])?)),
            _ => {}
        }
        Ok(None)
    }

    /// Reads what the server sent since the last call without blocking for long (acks, pings,
    /// errors). Call regularly while publishing. Fails when the server closed the connection or
    /// reported an error on the stream.
    pub fn poll(&mut self) -> Result<(), LiveError> {
        self.io.set_read_timeout(Some(Duration::from_millis(1)))?;
        let mut buf = [0u8; 16 * 1024];
        let result = match self.io.read(&mut buf) {
            Ok(0) => Err(LiveError::Closed),
            Ok(n) => self.received(&buf[..n]),
            Err(e) if is_timeout(&e) || e.kind() == io::ErrorKind::Interrupted => Ok(()),
            Err(e) => Err(e.into()),
        };
        result?;
        while let Some(values) = self.drain()? {
            if values.first().and_then(Amf0::as_str) == Some("onStatus") {
                let info = values.get(3);
                if info.and_then(|i| i.get("level")).and_then(Amf0::as_str) == Some("error") {
                    return Err(LiveError::Rejected(self.status_text(info)));
                }
            }
        }
        Ok(())
    }

    /// Ends publishing cleanly (`FCUnpublish`, `deleteStream`) and closes the connection. Input
    /// that came in since the last poll (a ping, a status) is read first: a socket closed with
    /// unread input is reset instead of closed, and the server may then drop the last commands it
    /// has not read yet, `deleteStream` among them (seen on Windows: 2 of 40 test runs).
    pub fn close(mut self) {
        let _ = self.poll();
        let key = self.key.clone();
        let id = f64::from(self.stream_id);
        let _ = self.command(0, "FCUnpublish", Amf0::Null, &[Amf0::String(key)]);
        let _ = self.command(0, "deleteStream", Amf0::Null, &[Amf0::Number(id)]);
        self.io.shutdown();
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::net::TcpListener;
    use std::thread;

    #[test]
    fn small_message_is_one_type0_chunk() {
        let mut out = Vec::new();
        ChunkWriter::default().write(&mut out, 3, 0, MSG_COMMAND_AMF0, 0, &[0xAA, 0xBB]);
        assert_eq!(out, vec![0x03, 0, 0, 0, 0, 0, 2, 20, 0, 0, 0, 0, 0xAA, 0xBB]);
    }

    #[test]
    fn long_message_continues_with_type3_chunks() {
        let payload: Vec<u8> = (0..300u32).map(|i| i as u8).collect();
        let mut out = Vec::new();
        ChunkWriter::default().write(&mut out, 6, 40, MSG_VIDEO, 1, &payload);
        // 12-byte header + 128 + (1 + 128) + (1 + 44)
        assert_eq!(out.len(), 12 + 128 + 1 + 128 + 1 + 44);
        assert_eq!(&out[..12], &[0x06, 0, 0, 40, 0, 1, 44, 9, 1, 0, 0, 0]);
        assert_eq!(out[12 + 128], 0xC6);
        assert_eq!(out[12 + 128 + 1 + 128], 0xC6);
    }

    #[test]
    fn extended_timestamp_is_repeated_in_every_chunk() {
        let mut out = Vec::new();
        let w = ChunkWriter { chunk_size: 4 };
        w.write(&mut out, 4, 0x0100_0000, MSG_AUDIO, 1, &[1, 2, 3, 4, 5, 6]);
        assert_eq!(&out[1..4], &[0xFF, 0xFF, 0xFF]);
        assert_eq!(&out[12..16], &[0x01, 0, 0, 0]);
        assert_eq!(&out[16..20], &[1, 2, 3, 4]);
        assert_eq!(&out[20..25], &[0xC4, 0x01, 0, 0, 0]);
        let mut r = ChunkReader::default();
        r.set_chunk_size(4);
        r.feed(&out).unwrap();
        let m = r.next_message().unwrap().unwrap();
        assert_eq!((m.timestamp, m.payload), (0x0100_0000, vec![1, 2, 3, 4, 5, 6]));
    }

    /// A server with chunk size 1 sends one chunk per payload byte: the reader consumes them by
    /// moving a cursor and still reassembles every message across arbitrary feed boundaries.
    #[test]
    fn tiny_chunks_across_feeds_reassemble() {
        let w = ChunkWriter { chunk_size: 1 };
        let mut out = Vec::new();
        let payload: Vec<u8> = (0..=255u8).cycle().take(3000).collect();
        w.write(&mut out, 5, 10, MSG_VIDEO, 1, &payload);
        w.write(&mut out, 5, 20, MSG_VIDEO, 1, &[7, 8, 9]);
        let mut r = ChunkReader::default();
        r.set_chunk_size(1);
        let mut got = Vec::new();
        for piece in out.chunks(777) {
            r.feed(piece).unwrap();
            while let Some(m) = r.next_message().unwrap() {
                got.push(m.payload);
            }
        }
        assert_eq!(got, vec![payload, vec![7, 8, 9]]);
        assert_eq!((r.pending(), r.buffered()), (0, 0));
    }

    #[test]
    fn large_chunk_stream_ids_use_long_basic_headers() {
        for csid in [64u32, 319, 320, 1000] {
            let mut out = Vec::new();
            ChunkWriter::default().write(&mut out, csid, 7, MSG_DATA_AMF0, 1, &[9; 200]);
            let mut r = ChunkReader::default();
            r.feed(&out).unwrap();
            let m = r.next_message().unwrap().unwrap();
            assert_eq!((m.csid, m.timestamp, m.payload.len()), (csid, 7, 200));
        }
    }

    #[test]
    fn reader_reassembles_interleaved_and_byte_by_byte_input() {
        // Server style: type-0 header, then type-1/2/3 headers with timestamp deltas.
        let mut bytes = Vec::new();
        bytes.extend_from_slice(&[0x04, 0, 0, 10, 0, 0, 3, 8, 1, 0, 0, 0, 1, 2, 3]); // ts 10, len 3
        bytes.extend_from_slice(&[0x44, 0, 0, 5, 0, 0, 2, 8, 4, 5]); // type 1: delta 5, len 2
        bytes.extend_from_slice(&[0x84, 0, 0, 7, 6, 7]); // type 2: delta 7
        bytes.extend_from_slice(&[0xC4, 8, 9]); // type 3: same delta again
        let mut r = ChunkReader::default();
        let mut got = Vec::new();
        for b in &bytes {
            r.feed(&[*b]).unwrap();
            while let Some(m) = r.next_message().unwrap() {
                got.push((m.timestamp, m.payload));
            }
        }
        assert_eq!(got, vec![(10, vec![1, 2, 3]), (15, vec![4, 5]), (22, vec![6, 7]), (29, vec![8, 9])]);
        assert_eq!(r.pending(), 0);
    }

    #[test]
    fn reader_rejects_continuation_without_header_and_huge_messages() {
        let mut r = ChunkReader::default();
        r.feed(&[0xC5, 1, 2]).unwrap();
        assert!(r.next_message().is_err());
        let mut r = ChunkReader::default();
        r.feed(&[0x03, 0, 0, 0, 0x7F, 0xFF, 0xFF, 20, 0, 0, 0, 0]).unwrap();
        assert!(r.next_message().is_err());
    }

    #[test]
    fn server_urls() {
        let t = Target::new("rtmps://a.rtmps.youtube.com/live2", " abcd-efgh-ijkl ").unwrap();
        assert_eq!((t.tls, t.host.as_str(), t.port, t.app.as_str()), (true, "a.rtmps.youtube.com", 443, "live2"));
        assert_eq!(t.tc_url, "rtmps://a.rtmps.youtube.com/live2");
        assert_eq!(t.stream, "abcd-efgh-ijkl");
        let t = Target::new("rtmp://127.0.0.1:19350/live/", "k").unwrap();
        assert_eq!((t.tls, t.port, t.app.as_str(), t.tc_url.as_str()), (false, 19350, "live", "rtmp://127.0.0.1:19350/live"));
        let t = Target::new("rtmps://live-api-s.facebook.com:443/rtmp/", "FB-1").unwrap();
        assert_eq!((t.port, t.app.as_str(), t.tc_url.as_str()), (443, "rtmp", "rtmps://live-api-s.facebook.com/rtmp"));
        for bad in ["https://a.rtmp.youtube.com/live2", "rtmp://host", "rtmp://host/", "rtmp:///app", "rtmp://u:p@host/app", "rtmp://host/app?x=1", "rtmp://host/app#x", "rtmp://host/a pp", ""] {
            assert!(Target::new(bad, "key").is_err(), "{bad}");
        }
        // A URL with a key is never a target: the key belongs in the keychain.
        let err = Target::new("rtmp://a.rtmp.youtube.com/live2/abcd-efgh", "abcd-efgh").unwrap_err().to_string();
        assert!(err.contains("stream key") && !err.contains("abcd-efgh"), "{err}");
        assert!(Target::new("rtmp://host/app", "  ").is_err());
        assert!(!format!("{:?}", Target::new("rtmp://host/app", "secret-key").unwrap()).contains("secret-key"));
    }

    #[test]
    fn full_urls_are_split_into_server_and_key() {
        let u = split_server("rtmp://a.rtmp.youtube.com/live2/abcd-efgh-ijkl").unwrap();
        assert_eq!((u.base.as_str(), u.app.as_str(), u.key.as_deref()), ("rtmp://a.rtmp.youtube.com/live2", "live2", Some("abcd-efgh-ijkl")));
        // Facebook: the key carries a query; the port stays as typed.
        let u = split_server("rtmps://live-api-s.facebook.com:443/rtmp/FB-1-0-Ab?s_bl=1&a=Xy").unwrap();
        assert_eq!((u.base.as_str(), u.port, u.key.as_deref()), ("rtmps://live-api-s.facebook.com:443/rtmp", 443, Some("FB-1-0-Ab?s_bl=1&a=Xy")));
        // Characters a URL parser would percent-encode stay as typed.
        assert_eq!(split_server("rtmp://h/app/k^e|y/").unwrap().key.as_deref(), Some("k^e|y"));
        assert_eq!(split_server("rtmp://h/app/a/b").unwrap().key.as_deref(), Some("a/b"));
        let u = split_server("rtmp://h/live/_definst_").unwrap();
        assert_eq!((u.app.as_str(), u.key.as_deref()), ("live/_definst_", None));
        let u = split_server("rtmp://h/live/_definst_/key-9").unwrap();
        assert_eq!((u.app.as_str(), u.key.as_deref()), ("live/_definst_", Some("key-9")));
        for plain in ["rtmps://a.rtmps.youtube.com/live2", "rtmp://127.0.0.1:19350/live/", "rtmp://[::1]:1935/app"] {
            let u = split_server(plain).unwrap();
            assert!(u.key.is_none(), "{plain}");
            assert_eq!(parse_server(plain).unwrap().base, plain.trim_end_matches('/'));
        }
        assert!(!format!("{:?}", split_server("rtmp://h/app/secret-1").unwrap()).contains("secret-1"));
        assert!(parse_server("rtmp://h/app/secret-1").is_err());
    }

    #[test]
    fn redaction_hides_the_key() {
        assert_eq!(redact("NetStream.Publish.BadName: abcd-1234 is in use", "abcd-1234"), "NetStream.Publish.BadName: ••• is in use");
        assert_eq!(redact("x", ""), "x");
    }

    // ---------------------------------------------------------------------------------------------
    // Mock server
    // ---------------------------------------------------------------------------------------------

    /// What the mock server saw from the client.
    #[derive(Debug, Default)]
    pub(crate) struct Seen {
        pub commands: Vec<Vec<Amf0>>,
        pub media: Vec<Message>,
        pub client_chunk_size: usize,
        pub acks: Vec<u32>,
        pub pongs: Vec<u32>,
        pub c2_echoes_s1: bool,
    }

    /// Behaviour of the mock server.
    #[derive(Clone, Copy, PartialEq)]
    pub(crate) enum Mode {
        Accept,
        RejectPublish,
        /// Takes the stream, then closes the connection at once.
        AcceptThenDrop,
        /// Refuses the publish as nginx-rtmp does while the key's earlier stream is still held.
        InUse,
        /// Refuses the publish for a wrong key.
        Unauthorized,
        /// Refuses the publish as Red5 and Ant Media do while the name is still published
        /// (`StreamService.publish`: `sendNSFailed(conn, NS_PUBLISH_BADNAME, name, name, …)`): the
        /// description is the stream name, which Red5 takes without the query string and without
        /// an `mp4:`/`f4v:` prefix.
        Red5InUse,
        /// Answers `createStream` only after this long, then takes the stream.
        SlowCreateStream(Duration),
    }

    fn send(out: &mut TcpStream, w: &ChunkWriter, csid: u32, type_id: u8, stream_id: u32, body: &[u8]) {
        let mut buf = Vec::new();
        w.write(&mut buf, csid, 0, type_id, stream_id, body);
        out.write_all(&buf).unwrap();
    }

    /// Runs one RTMP server session on `stream`: handshake, answers to connect/createStream/
    /// publish, protocol control, then collects messages until the client deletes the stream or
    /// disconnects.
    pub(crate) fn serve(mut s: TcpStream, mode: Mode) -> Seen {
        let mut seen = Seen::default();
        s.set_read_timeout(Some(crate::budget::scaled(Duration::from_secs(10)))).unwrap();
        let mut c0c1 = vec![0u8; 1 + HANDSHAKE_SIZE];
        s.read_exact(&mut c0c1).unwrap();
        assert_eq!(c0c1[0], 3);
        let mut s1 = vec![0u8; HANDSHAKE_SIZE];
        rand::thread_rng().fill_bytes(&mut s1[8..]);
        let mut s0s1s2 = vec![3u8];
        s0s1s2.extend_from_slice(&s1);
        s0s1s2.extend_from_slice(&c0c1[1..]);
        s.write_all(&s0s1s2).unwrap();
        let mut c2 = vec![0u8; HANDSHAKE_SIZE];
        s.read_exact(&mut c2).unwrap();
        seen.c2_echoes_s1 = c2 == s1;

        let w = ChunkWriter { chunk_size: 128 };
        // Like real servers: a small window so the client must acknowledge, and a ping.
        send(&mut s, &w, 2, MSG_WINDOW_ACK_SIZE, 0, &256u32.to_be_bytes());
        send(&mut s, &w, 2, MSG_SET_PEER_BANDWIDTH, 0, &[0, 0, 1, 0, 2]);
        let mut reader = ChunkReader::default();
        let mut buf = [0u8; 65536];
        loop {
            let n = match s.read(&mut buf) {
                Ok(0) | Err(_) => return seen,
                Ok(n) => n,
            };
            reader.feed(&buf[..n]).unwrap();
            while let Some(m) = reader.next_message().unwrap() {
                match m.type_id {
                    MSG_SET_CHUNK_SIZE => {
                        seen.client_chunk_size = be32(&m.payload) as usize;
                        reader.set_chunk_size(seen.client_chunk_size);
                    }
                    MSG_ACK => seen.acks.push(be32(&m.payload)),
                    MSG_USER_CONTROL if m.payload[1] == 7 => seen.pongs.push(be32(&m.payload[2..])),
                    MSG_COMMAND_AMF0 => {
                        let v = amf0::decode_all(&m.payload).unwrap();
                        let name = v[0].as_str().unwrap().to_string();
                        let txn = v[1].clone();
                        seen.commands.push(v.clone());
                        match name.as_str() {
                            "connect" => {
                                let body = amf0::encode_all(&[
                                    Amf0::str("_result"),
                                    txn,
                                    Amf0::Object(vec![("fmsVer".into(), Amf0::str("FMS/3,5,7,7009"))]),
                                    Amf0::Object(vec![("level".into(), Amf0::str("status")), ("code".into(), Amf0::str("NetConnection.Connect.Success"))]),
                                ]);
                                send(&mut s, &w, 3, MSG_COMMAND_AMF0, 0, &body);
                            }
                            "createStream" => {
                                if let Mode::SlowCreateStream(wait) = mode {
                                    thread::sleep(wait);
                                }
                                let body = amf0::encode_all(&[Amf0::str("_result"), txn, Amf0::Null, Amf0::Number(1.0)]);
                                send(&mut s, &w, 3, MSG_COMMAND_AMF0, 0, &body);
                            }
                            "publish" => {
                                let key = v[3].as_str().unwrap_or_default().to_string();
                                let (level, code, description) = match mode {
                                    Mode::Accept | Mode::AcceptThenDrop | Mode::SlowCreateStream(_) => ("status", "NetStream.Publish.Start", format!("Publishing {key}.")),
                                    Mode::RejectPublish => ("error", "NetStream.Publish.BadName", format!("Publishing {key}.")),
                                    Mode::InUse => ("error", "NetStream.Publish.BadName", "Already publishing".to_string()),
                                    Mode::Unauthorized => ("error", "NetStream.Publish.Rejected", format!("Authentication failed for {key}")),
                                    Mode::Red5InUse => {
                                        let name = key.split('?').next().unwrap_or_default();
                                        ("error", "NetStream.Publish.BadName", name.replace("mp4:", "").replace("f4v:", ""))
                                    }
                                };
                                let body = amf0::encode_all(&[
                                    Amf0::str("onStatus"),
                                    Amf0::Number(0.0),
                                    Amf0::Null,
                                    Amf0::Object(vec![
                                        ("level".into(), Amf0::str(level)),
                                        ("code".into(), Amf0::str(code)),
                                        ("description".into(), Amf0::String(description)),
                                    ]),
                                ]);
                                send(&mut s, &w, 5, MSG_COMMAND_AMF0, 1, &body);
                                // Ping request with timestamp 4242.
                                send(&mut s, &w, 2, MSG_USER_CONTROL, 0, &[0, 6, 0, 0, 0x10, 0x92]);
                                if matches!(mode, Mode::AcceptThenDrop) {
                                    return seen;
                                }
                            }
                            "deleteStream" => return seen,
                            _ => {}
                        }
                    }
                    MSG_AUDIO | MSG_VIDEO | MSG_DATA_AMF0 => seen.media.push(m),
                    _ => {}
                }
            }
        }
    }

    pub(crate) fn mock_server(mode: Mode) -> (u16, thread::JoinHandle<Seen>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = thread::spawn(move || {
            let (s, _) = listener.accept().unwrap();
            serve(s, mode)
        });
        (port, handle)
    }

    #[test]
    fn publishes_against_the_mock_server() {
        let (port, server) = mock_server(Mode::Accept);
        let target = Target::new(&format!("rtmp://127.0.0.1:{port}/live"), "test-key").unwrap();
        let mut p = connect(&target, crate::budget::scaled(Duration::from_secs(5)), &AtomicBool::new(false)).unwrap();
        p.send(MSG_DATA_AMF0, 0, &[1, 2, 3]).unwrap();
        let big = vec![0x42u8; 10_000];
        p.send(MSG_VIDEO, 0, &big).unwrap();
        p.send(MSG_AUDIO, 23, &[0xAF, 1, 9]).unwrap();
        // Let the ping arrive and be answered.
        let until = Instant::now() + crate::budget::scaled(Duration::from_secs(2));
        while Instant::now() < until {
            p.poll().unwrap();
            thread::sleep(Duration::from_millis(10));
        }
        p.close();
        let seen = server.join().unwrap();
        assert!(seen.c2_echoes_s1);
        assert_eq!(seen.client_chunk_size, OUT_CHUNK_SIZE);
        let names: Vec<&str> = seen.commands.iter().map(|c| c[0].as_str().unwrap()).collect();
        assert_eq!(names, ["connect", "releaseStream", "FCPublish", "createStream", "publish", "FCUnpublish", "deleteStream"]);
        let connect = &seen.commands[0][2];
        assert_eq!(connect.get("app").and_then(Amf0::as_str), Some("live"));
        assert_eq!(connect.get("tcUrl").and_then(Amf0::as_str), Some(format!("rtmp://127.0.0.1:{port}/live").as_str()));
        assert_eq!(seen.commands[4][3].as_str(), Some("test-key"));
        assert_eq!(seen.commands[4][4].as_str(), Some("live"));
        assert_eq!(seen.media.len(), 3);
        assert_eq!(seen.media[1].payload, big);
        assert_eq!((seen.media[2].type_id, seen.media[2].timestamp, seen.media[2].stream_id), (MSG_AUDIO, 23, 1));
        assert_eq!(seen.pongs, vec![4242]);
        assert!(!seen.acks.is_empty(), "client acknowledges after the 256-byte window");
    }

    #[test]
    fn rejected_publish_reports_the_reason_without_the_key() {
        let (port, server) = mock_server(Mode::RejectPublish);
        let target = Target::new(&format!("rtmp://127.0.0.1:{port}/live"), "secret-key-123").unwrap();
        let err = connect(&target, crate::budget::scaled(Duration::from_secs(5)), &AtomicBool::new(false)).err().expect("publish must fail").to_string();
        assert!(err.contains("NetStream.Publish.BadName"), "{err}");
        assert!(!err.contains("secret-key-123"), "{err}");
        drop(server);
    }

    /// QA1 #18: a destination turned off while it connects does not publish, not even briefly.
    #[test]
    fn a_stop_during_connect_never_sends_publish() {
        let (port, server) = mock_server(Mode::SlowCreateStream(Duration::from_millis(300)));
        let target = Target::new(&format!("rtmp://127.0.0.1:{port}/live"), "stop-key").unwrap();
        let stop = AtomicBool::new(false);
        let err = thread::scope(|scope| {
            scope.spawn(|| {
                thread::sleep(Duration::from_millis(100));
                stop.store(true, Ordering::SeqCst);
            });
            connect(&target, crate::budget::scaled(Duration::from_secs(5)), &stop).err().expect("no publisher after a stop")
        });
        assert!(matches!(err, LiveError::Closed), "{err}");
        let names: Vec<String> = server.join().unwrap().commands.iter().map(|c| c[0].as_str().unwrap().to_string()).collect();
        assert_eq!(names, ["connect", "releaseStream", "FCPublish", "createStream"], "no publish");
    }

    /// QA1 #10: "stream key in use" is told apart from a refused key.
    #[test]
    fn refusals_that_mean_the_key_is_in_use() {
        for text in ["NetStream.Publish.BadName", "NetStream.Publish.BadName: Already publishing", "NetStream.Publish.Denied: Stream name is already in use", "NetStream.Publish.Failed: stream busy"] {
            assert!(in_use(text), "{text}");
        }
        // A wrong key under BadName (Red5, Ant Media) is a refusal; so is BadName with any other text.
        for text in [
            "NetStream.Publish.Rejected: Authentication failed for •••",
            "NetConnection.Connect.Rejected: [ AccessManager.Reject ]",
            "NetStream.Publish.Failed",
            "error",
            "NetStream.Publish.BadName: You are not allowed to publish the stream.",
            "NetStream.Publish.BadName: Stream key is invalid or expired",
            "NetStream.Publish.BadName: Unauthorized, the stream is already in use",
            "NetStream.Publish.BadName: Publishing •••.",
        ] {
            assert!(!in_use(text), "{text}");
        }
    }

    /// QA2 #2: Red5 and Ant Media say "in use" as BadName with the stream name as the description.
    /// The name is redacted (also the part before a query string, which Red5 echoes alone) and
    /// the answer counts as "in use", not as a refusal of the key.
    #[test]
    fn a_red5_in_use_answer_is_in_use_and_hides_the_name() {
        for key in ["red5-name-4711", "fb-name-4711?s_bl=1&a=token-0815", "mp4:vod-name-4711"] {
            let (port, server) = mock_server(Mode::Red5InUse);
            let target = Target::new(&format!("rtmp://127.0.0.1:{port}/live"), key).unwrap();
            let Err(LiveError::Rejected(text)) = connect(&target, crate::budget::scaled(Duration::from_secs(5)), &AtomicBool::new(false)) else {
                panic!("the publish must be refused")
            };
            assert!(text.starts_with("NetStream.Publish.BadName"), "{text}");
            assert!(!text.contains("name-4711"), "the stream name stays hidden: {text}");
            assert!(in_use(&text), "{key}: {text}");
            drop(server);
        }
        // A refusal that names the key stays a refusal.
        assert!(!in_use(&redact("NetStream.Publish.BadName: You are not allowed to publish red5-name-4711.", "red5-name-4711")));
    }

    #[test]
    fn closed_port_is_a_connect_error() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let target = Target::new(&format!("rtmp://127.0.0.1:{port}/live"), "k").unwrap();
        assert!(matches!(open(&target, Instant::now() + crate::budget::scaled(Duration::from_secs(2))), Err(LiveError::Connect(_))));
    }

    #[test]
    fn silent_server_hits_the_overall_connect_deadline() {
        // The listener accepts TCP (backlog) but never answers the RTMP handshake.
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let target = Target::new(&format!("rtmp://127.0.0.1:{port}/live"), "k").unwrap();
        let t = Instant::now();
        let err = connect(&target, Duration::from_millis(400), &AtomicBool::new(false)).err().expect("no answer, no publisher");
        assert!(t.elapsed().as_secs_f64() < 1.5 * crate::budget::timing_scale(), "took {:?}", t.elapsed());
        assert!(matches!(err, LiveError::Timeout(_)), "{err}");
        drop(listener);
    }

    #[test]
    fn reader_caps_chunk_streams_and_buffered_bytes() {
        // 65 different chunk streams, each with an unfinished 200-byte message.
        let mut r = ChunkReader::default();
        let mut err = None;
        for csid in 3..3 + 65u32 {
            let mut out = Vec::new();
            ChunkWriter::default().write(&mut out, csid, 0, MSG_DATA_AMF0, 1, &[0; 200]);
            // Only the first chunk: the message stays open on its chunk stream.
            let first = out.len() - (if csid < 64 { 1 } else { 2 } + 72);
            r.feed(&out[..first]).unwrap();
            if let Err(e) = r.next_message() {
                err = Some(e);
                break;
            }
        }
        assert!(err.is_some_and(|e| e.to_string().contains("chunk streams")));
        // Input beyond the buffer cap is refused before it is stored.
        let mut r = ChunkReader::default();
        r.feed(&vec![0x03; MAX_IN_BUFFERED - 10]).unwrap();
        assert!(r.feed(&[0; 11]).is_err());
        assert_eq!(r.buffered(), MAX_IN_BUFFERED - 10);
    }
}
