//! AMF0 values (Action Message Format 0), as used by RTMP commands (`connect`, `publish`,
//! `onStatus`) and the `onMetaData` script tag of FLV. Only the types RTMP servers actually send
//! are supported; anything else is a protocol error.

use super::LiveError;

/// An AMF0 value. Objects and ECMA arrays keep their key order (servers and FLV readers expect the
/// order they were written in).
#[derive(Debug, Clone, PartialEq)]
pub enum Amf0 {
    Number(f64),
    Bool(bool),
    String(String),
    Object(Vec<(String, Amf0)>),
    Null,
    Undefined,
    EcmaArray(Vec<(String, Amf0)>),
    StrictArray(Vec<Amf0>),
}

const NUMBER: u8 = 0x00;
const BOOL: u8 = 0x01;
const STRING: u8 = 0x02;
const OBJECT: u8 = 0x03;
const NULL: u8 = 0x05;
const UNDEFINED: u8 = 0x06;
const ECMA_ARRAY: u8 = 0x08;
const OBJECT_END: u8 = 0x09;
const STRICT_ARRAY: u8 = 0x0A;
const DATE: u8 = 0x0B;
const LONG_STRING: u8 = 0x0C;

/// Nesting deeper than this is refused (a server cannot make the decoder recurse without bound).
const MAX_DEPTH: usize = 16;
/// Entries of one object/array at most.
const MAX_ENTRIES: usize = 4096;

impl Amf0 {
    pub fn str(s: &str) -> Self {
        Amf0::String(s.to_string())
    }

    pub fn as_str(&self) -> Option<&str> {
        match self {
            Amf0::String(s) => Some(s),
            _ => None,
        }
    }

    pub fn as_number(&self) -> Option<f64> {
        match self {
            Amf0::Number(n) => Some(*n),
            _ => None,
        }
    }

    /// Property `key` of an object or ECMA array.
    pub fn get(&self, key: &str) -> Option<&Amf0> {
        match self {
            Amf0::Object(props) | Amf0::EcmaArray(props) => props.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }
}

fn put_key(out: &mut Vec<u8>, key: &str) {
    let bytes = key.as_bytes();
    let len = bytes.len().min(u16::MAX as usize);
    out.extend_from_slice(&(len as u16).to_be_bytes());
    out.extend_from_slice(&bytes[..len]);
}

/// Appends the encoding of `value` to `out`.
pub fn encode(value: &Amf0, out: &mut Vec<u8>) {
    match value {
        Amf0::Number(n) => {
            out.push(NUMBER);
            out.extend_from_slice(&n.to_be_bytes());
        }
        Amf0::Bool(b) => {
            out.push(BOOL);
            out.push(u8::from(*b));
        }
        Amf0::String(s) => {
            if s.len() > u16::MAX as usize {
                out.push(LONG_STRING);
                out.extend_from_slice(&(s.len() as u32).to_be_bytes());
                out.extend_from_slice(s.as_bytes());
            } else {
                out.push(STRING);
                put_key(out, s);
            }
        }
        Amf0::Object(props) => {
            out.push(OBJECT);
            for (k, v) in props {
                put_key(out, k);
                encode(v, out);
            }
            out.extend_from_slice(&[0, 0, OBJECT_END]);
        }
        Amf0::Null => out.push(NULL),
        Amf0::Undefined => out.push(UNDEFINED),
        Amf0::EcmaArray(props) => {
            out.push(ECMA_ARRAY);
            out.extend_from_slice(&(props.len() as u32).to_be_bytes());
            for (k, v) in props {
                put_key(out, k);
                encode(v, out);
            }
            out.extend_from_slice(&[0, 0, OBJECT_END]);
        }
        Amf0::StrictArray(items) => {
            out.push(STRICT_ARRAY);
            out.extend_from_slice(&(items.len() as u32).to_be_bytes());
            for v in items {
                encode(v, out);
            }
        }
    }
}

/// Encodes a sequence of values (the body of a command or data message).
pub fn encode_all(values: &[Amf0]) -> Vec<u8> {
    let mut out = Vec::with_capacity(64);
    for v in values {
        encode(v, &mut out);
    }
    out
}

struct Reader<'a> {
    bytes: &'a [u8],
    pos: usize,
}

fn short(what: &str) -> LiveError {
    LiveError::Protocol(format!("AMF0: truncated {what}"))
}

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize, what: &str) -> Result<&'a [u8], LiveError> {
        let end = self.pos.checked_add(n).filter(|e| *e <= self.bytes.len()).ok_or_else(|| short(what))?;
        let s = &self.bytes[self.pos..end];
        self.pos = end;
        Ok(s)
    }

    fn u8(&mut self, what: &str) -> Result<u8, LiveError> {
        Ok(self.take(1, what)?[0])
    }

    fn u16(&mut self, what: &str) -> Result<u16, LiveError> {
        let b = self.take(2, what)?;
        Ok(u16::from_be_bytes([b[0], b[1]]))
    }

    fn u32(&mut self, what: &str) -> Result<u32, LiveError> {
        let b = self.take(4, what)?;
        Ok(u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
    }

    fn utf8(&mut self, n: usize, what: &str) -> Result<String, LiveError> {
        let b = self.take(n, what)?;
        Ok(String::from_utf8_lossy(b).into_owned())
    }

    fn props(&mut self, depth: usize) -> Result<Vec<(String, Amf0)>, LiveError> {
        let mut props = Vec::new();
        loop {
            let len = self.u16("property name")? as usize;
            if len == 0 {
                // Empty key: the object end marker follows (some servers omit it at the very end).
                if self.pos < self.bytes.len() && self.bytes[self.pos] == OBJECT_END {
                    self.pos += 1;
                }
                return Ok(props);
            }
            if props.len() >= MAX_ENTRIES {
                return Err(LiveError::Protocol("AMF0: object too large".into()));
            }
            let key = self.utf8(len, "property name")?;
            let value = self.value(depth + 1)?;
            props.push((key, value));
        }
    }

    fn value(&mut self, depth: usize) -> Result<Amf0, LiveError> {
        if depth > MAX_DEPTH {
            return Err(LiveError::Protocol("AMF0: nested too deeply".into()));
        }
        match self.u8("marker")? {
            NUMBER => {
                let b = self.take(8, "number")?;
                Ok(Amf0::Number(f64::from_be_bytes(b.try_into().map_err(|_| short("number"))?)))
            }
            BOOL => Ok(Amf0::Bool(self.u8("boolean")? != 0)),
            STRING => {
                let n = self.u16("string")? as usize;
                Ok(Amf0::String(self.utf8(n, "string")?))
            }
            LONG_STRING => {
                let n = self.u32("long string")? as usize;
                Ok(Amf0::String(self.utf8(n, "long string")?))
            }
            OBJECT => Ok(Amf0::Object(self.props(depth)?)),
            NULL => Ok(Amf0::Null),
            UNDEFINED => Ok(Amf0::Undefined),
            ECMA_ARRAY => {
                let _count = self.u32("array count")?;
                Ok(Amf0::EcmaArray(self.props(depth)?))
            }
            STRICT_ARRAY => {
                let n = self.u32("array count")? as usize;
                if n > MAX_ENTRIES {
                    return Err(LiveError::Protocol("AMF0: array too large".into()));
                }
                let mut items = Vec::with_capacity(n);
                for _ in 0..n {
                    items.push(self.value(depth + 1)?);
                }
                Ok(Amf0::StrictArray(items))
            }
            DATE => {
                // Milliseconds since the epoch plus a time zone that is always 0; as a number.
                let b = self.take(8, "date")?;
                let ms = f64::from_be_bytes(b.try_into().map_err(|_| short("date"))?);
                self.take(2, "date")?;
                Ok(Amf0::Number(ms))
            }
            other => Err(LiveError::Protocol(format!("AMF0: unsupported marker 0x{other:02x}"))),
        }
    }
}

/// Decodes all values of a command or data message body.
pub fn decode_all(bytes: &[u8]) -> Result<Vec<Amf0>, LiveError> {
    let mut r = Reader { bytes, pos: 0 };
    let mut out = Vec::new();
    while r.pos < bytes.len() {
        if out.len() >= MAX_ENTRIES {
            return Err(LiveError::Protocol("AMF0: too many values".into()));
        }
        out.push(r.value(0)?);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn number_string_bool_null_bytes() {
        let bytes = encode_all(&[Amf0::str("connect"), Amf0::Number(1.0), Amf0::Bool(true), Amf0::Null]);
        let mut expected = vec![0x02, 0x00, 0x07];
        expected.extend_from_slice(b"connect");
        expected.extend_from_slice(&[0x00, 0x3F, 0xF0, 0, 0, 0, 0, 0, 0]);
        expected.extend_from_slice(&[0x01, 0x01, 0x05]);
        assert_eq!(bytes, expected);
    }

    #[test]
    fn object_bytes_end_with_the_end_marker() {
        let bytes = encode_all(&[Amf0::Object(vec![("app".into(), Amf0::str("live2"))])]);
        let mut expected = vec![0x03, 0x00, 0x03];
        expected.extend_from_slice(b"app");
        expected.extend_from_slice(&[0x02, 0x00, 0x05]);
        expected.extend_from_slice(b"live2");
        expected.extend_from_slice(&[0x00, 0x00, 0x09]);
        assert_eq!(bytes, expected);
    }

    #[test]
    fn ecma_array_carries_its_count() {
        let bytes = encode_all(&[Amf0::EcmaArray(vec![("width".into(), Amf0::Number(1280.0)), ("stereo".into(), Amf0::Bool(true))])]);
        assert_eq!(&bytes[..5], &[0x08, 0, 0, 0, 2]);
        assert_eq!(&bytes[bytes.len() - 3..], &[0, 0, 0x09]);
    }

    #[test]
    fn round_trip_of_a_server_result() {
        let values = vec![
            Amf0::str("_result"),
            Amf0::Number(1.0),
            Amf0::Object(vec![("fmsVer".into(), Amf0::str("FMS/3,0,1,123")), ("capabilities".into(), Amf0::Number(31.0))]),
            Amf0::Object(vec![
                ("level".into(), Amf0::str("status")),
                ("code".into(), Amf0::str("NetConnection.Connect.Success")),
                ("objectEncoding".into(), Amf0::Number(0.0)),
                ("data".into(), Amf0::EcmaArray(vec![("version".into(), Amf0::str("3,5,1,525"))])),
            ]),
            Amf0::StrictArray(vec![Amf0::Number(1.0), Amf0::Undefined]),
        ];
        let decoded = decode_all(&encode_all(&values)).unwrap();
        assert_eq!(decoded, values);
        assert_eq!(decoded[3].get("code").and_then(Amf0::as_str), Some("NetConnection.Connect.Success"));
    }

    #[test]
    fn truncated_and_hostile_input_is_rejected() {
        assert!(decode_all(&[0x00, 0x3F]).is_err());
        assert!(decode_all(&[0x02, 0x00, 0x09, b'a']).is_err());
        assert!(decode_all(&[0x0D]).is_err());
        // 40 nested objects exceed the depth limit.
        let mut deep = Vec::new();
        for _ in 0..40 {
            deep.extend_from_slice(&[0x03, 0x00, 0x01, b'a']);
        }
        deep.push(0x05);
        assert!(decode_all(&deep).is_err());
        // Strict array announcing a billion entries.
        assert!(decode_all(&[0x0A, 0x40, 0, 0, 0]).is_err());
    }
}
