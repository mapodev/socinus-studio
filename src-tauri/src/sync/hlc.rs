//! Hybrid logical clock (§4): stamps `<ms>.<c>.<dev>` that order as plain strings.

use super::{fail, SyncError};

/// §4.1: 2100-01-01T00:00:00Z; no stamp lies after it.
pub const HLC_MAX_MS: i64 = 4_102_444_800_000;
/// §4.3: the 24 h clamp of `recv`.
pub const SKEW_LIMIT_MS: i64 = 86_400_000;

/// A parsed stamp.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Hlc {
    pub ms: i64,
    pub c: u32,
    pub dev: String,
}

fn is_lower_hex(b: &[u8]) -> bool {
    b.iter().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(c))
}

/// A deviceId: 16 lowercase hex.
pub fn is_device_id(s: &str) -> bool {
    s.len() == 16 && is_lower_hex(s.as_bytes())
}

/// Lowercase hex of exactly `n` digits.
pub fn is_hex(s: &str, n: usize) -> bool {
    s.len() == n && is_lower_hex(s.as_bytes())
}

/// The stamp syntax `^\d{13}\.[0-9a-f]{4}\.[0-9a-f]{16}$` alone, without the 2100 bound.
pub fn is_stamp_syntax(h: &str) -> bool {
    let b = h.as_bytes();
    b.len() == 35
        && b[..13].iter().all(u8::is_ascii_digit)
        && b[13] == b'.'
        && is_lower_hex(&b[14..18])
        && b[18] == b'.'
        && is_lower_hex(&b[19..])
}

/// §4.1: the stamp syntax and `ms ≤ HLC_MAX`, else `E_HLC`.
pub fn parse(h: &str) -> Result<Hlc, SyncError> {
    if !is_stamp_syntax(h) {
        return fail("E_HLC", h);
    }
    let ms: i64 = h[..13].parse().map_err(|_| SyncError::new("E_HLC", h))?;
    if ms > HLC_MAX_MS {
        return fail("E_HLC", "after 2100");
    }
    let c = u32::from_str_radix(&h[14..18], 16).map_err(|_| SyncError::new("E_HLC", h))?;
    Ok(Hlc { ms, c, dev: h[19..].to_string() })
}

/// Whether `h` is a valid stamp.
pub fn is_stamp(h: &str) -> bool {
    parse(h).is_ok()
}

pub fn fmt(ms: i64, c: u32, dev: &str) -> Result<String, SyncError> {
    if !(0..=HLC_MAX_MS).contains(&ms) || c > 0xffff {
        return fail("E_HLC", "out of range");
    }
    Ok(format!("{ms:013}.{c:04x}.{dev}"))
}

/// §4.3 `succ(h, dev)`.
pub fn succ(h: &str, dev: &str) -> Result<String, SyncError> {
    let p = parse(h)?;
    if p.c < 0xffff {
        fmt(p.ms, p.c + 1, dev)
    } else {
        fmt(p.ms + 1, 0, dev)
    }
}

/// `author(h)`: the deviceId part of a stamp.
pub fn author(h: &str) -> &str {
    h.get(19..).unwrap_or("")
}

/// The larger of two optional stamps.
pub fn max_opt<'a>(a: Option<&'a str>, b: Option<&'a str>) -> Option<&'a str> {
    match (a, b) {
        (Some(x), Some(y)) => Some(if y > x { y } else { x }),
        (x, None) => x,
        (None, y) => y,
    }
}

/// The clock state `(l, c)` of a device (§4.3), persisted with the mirror.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Clock {
    pub dev: String,
    pub l: i64,
    pub c: u32,
}

impl Clock {
    pub fn new(dev: impl Into<String>, l: i64, c: u32) -> Self {
        Self { dev: dev.into(), l, c }
    }

    /// §4.3 `now(wall)`. On `E_HLC` the clock is left unchanged.
    pub fn now(&mut self, wall: i64) -> Result<String, SyncError> {
        let (l, c) = if wall > self.l {
            (wall, 0)
        } else if self.c < 0xffff {
            (self.l, self.c + 1)
        } else {
            (self.l + 1, 0)
        };
        let h = fmt(l, c, &self.dev)?;
        (self.l, self.c) = (l, c);
        Ok(h)
    }

    /// §4.3 `recv(h, wall)` with the 24 h clamp.
    pub fn recv(&mut self, h: &str, wall: i64) -> Result<(), SyncError> {
        let p = parse(h)?;
        let r = p.ms.min(wall + SKEW_LIMIT_MS);
        if r > self.l {
            self.l = r;
            self.c = if r == p.ms { p.c } else { 0 };
        } else if r == self.l && r == p.ms && p.c > self.c {
            self.c = p.c;
        }
        Ok(())
    }

    /// §4.4: the causal stamp of a local change to a record whose newest stamp is `max_h`.
    pub fn stamp(&mut self, max_h: Option<&str>, wall: i64) -> Result<String, SyncError> {
        let mut h = self.now(wall)?;
        if let Some(m) = max_h {
            if h.as_str() <= m {
                h = succ(m, &self.dev)?;
            }
        }
        self.recv(&h, wall)?;
        Ok(h)
    }
}
