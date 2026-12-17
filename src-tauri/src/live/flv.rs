//! FLV muxing of WebCodecs output (PLAN §6.2): tag bodies for RTMP messages (audio = type 8,
//! video = type 9, script data = type 18) and complete FLV file tags.
//!
//! - Video: H.264 from `VideoEncoder` with `avc.format = "avc"`; the decoder description is an
//!   `AVCDecoderConfigurationRecord` (avcC) and the chunks are length-prefixed NAL units, which is
//!   exactly what FLV carries.
//! - Audio: AAC-LC from `AudioEncoder`. Chromium/WebView2 describe it with the bare
//!   AudioSpecificConfig; WebKit hands out an MPEG-4 ES_Descriptor with the AudioSpecificConfig in
//!   its DecoderSpecificInfo (spike, PLAN §5). [`audio_specific_config`] accepts both.

use super::amf0::{self, Amf0};
use super::LiveError;

pub const TAG_AUDIO: u8 = 8;
pub const TAG_VIDEO: u8 = 9;
pub const TAG_SCRIPT: u8 = 18;

/// FLV video codec id of H.264 (AVC).
const CODEC_AVC: u8 = 7;
/// FLV audio codec id of AAC.
const CODEC_AAC: u8 = 10;
/// First byte of every AAC audio tag: AAC, 44 kHz, 16 bit, stereo (FLV requires these values
/// for AAC; the real format is in the AudioSpecificConfig).
const AAC_FLAGS: u8 = (CODEC_AAC << 4) | (3 << 2) | (1 << 1) | 1;

/// What the `onMetaData` script tag announces.
#[derive(Debug, Clone, PartialEq)]
pub struct StreamMeta {
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub video_kbps: u32,
    pub audio_kbps: u32,
    pub sample_rate: u32,
    pub channels: u32,
}

fn invalid(msg: &str) -> LiveError {
    LiveError::Protocol(msg.to_string())
}

/// Validates an avcC record (version 1, profile, at least the fixed header).
pub fn check_avcc(avcc: &[u8]) -> Result<(), LiveError> {
    if avcc.len() < 7 || avcc[0] != 1 {
        return Err(invalid("video description is not an AVCDecoderConfigurationRecord"));
    }
    // lengthSizeMinusOne: WebCodecs writes 4-byte lengths; FLV players accept 1, 2 or 4.
    if !matches!(avcc[4] & 0x03, 0 | 1 | 3) {
        return Err(invalid("unsupported NAL length size"));
    }
    Ok(())
}

/// Video tag body with the AVC sequence header (`AVCPacketType` 0).
pub fn avc_sequence_header(avcc: &[u8]) -> Result<Vec<u8>, LiveError> {
    check_avcc(avcc)?;
    let mut body = Vec::with_capacity(5 + avcc.len());
    body.extend_from_slice(&[0x10 | CODEC_AVC, 0x00, 0, 0, 0]);
    body.extend_from_slice(avcc);
    Ok(body)
}

/// Video tag body of one coded picture (`AVCPacketType` 1). `cts_ms` is the composition time
/// offset (always 0 with `latencyMode: "realtime"`, which produces no B-frames).
pub fn avc_frame(data: &[u8], keyframe: bool, cts_ms: i32) -> Vec<u8> {
    let frame_type = if keyframe { 0x10 } else { 0x20 };
    let cts = cts_ms.clamp(-(1 << 23), (1 << 23) - 1) as u32 & 0x00FF_FFFF;
    let mut body = Vec::with_capacity(5 + data.len());
    body.extend_from_slice(&[frame_type | CODEC_AVC, 0x01, (cts >> 16) as u8, (cts >> 8) as u8, cts as u8]);
    body.extend_from_slice(data);
    body
}

/// Audio tag body with the AAC sequence header (`AACPacketType` 0).
pub fn aac_sequence_header(asc: &[u8]) -> Vec<u8> {
    let mut body = Vec::with_capacity(2 + asc.len());
    body.extend_from_slice(&[AAC_FLAGS, 0x00]);
    body.extend_from_slice(asc);
    body
}

/// Audio tag body of one raw AAC frame (`AACPacketType` 1).
pub fn aac_frame(data: &[u8]) -> Vec<u8> {
    let mut body = Vec::with_capacity(2 + data.len());
    body.extend_from_slice(&[AAC_FLAGS, 0x01]);
    body.extend_from_slice(data);
    body
}

/// Reads an MPEG-4 descriptor header (tag, then a length of 1–4 bytes with 7 bits each).
fn descriptor(bytes: &[u8], pos: &mut usize) -> Result<(u8, usize), LiveError> {
    let tag = *bytes.get(*pos).ok_or_else(|| invalid("ES_Descriptor truncated"))?;
    *pos += 1;
    let mut len = 0usize;
    for i in 0..4 {
        let b = *bytes.get(*pos).ok_or_else(|| invalid("ES_Descriptor truncated"))?;
        *pos += 1;
        len = (len << 7) | usize::from(b & 0x7F);
        if b & 0x80 == 0 {
            break;
        }
        if i == 3 {
            return Err(invalid("ES_Descriptor length too long"));
        }
    }
    if pos.checked_add(len).is_none_or(|end| end > bytes.len()) {
        return Err(invalid("ES_Descriptor length beyond its data"));
    }
    Ok((tag, len))
}

fn check_asc(asc: &[u8]) -> Result<(), LiveError> {
    if asc.len() < 2 {
        return Err(invalid("AudioSpecificConfig too short"));
    }
    let object_type = asc[0] >> 3;
    if object_type == 0 {
        return Err(invalid("AudioSpecificConfig without object type"));
    }
    Ok(())
}

/// The AudioSpecificConfig of an `AudioEncoder` description: either the bare config
/// (Chromium/WebView2) or unpacked from an ES_Descriptor (tag 0x03, WebKit).
pub fn audio_specific_config(description: &[u8]) -> Result<Vec<u8>, LiveError> {
    if description.first() != Some(&0x03) {
        check_asc(description)?;
        return Ok(description.to_vec());
    }
    let mut pos = 0;
    let (_, _) = descriptor(description, &mut pos)?;
    // ES_ID (2 bytes) and flags.
    let flags = *description.get(pos + 2).ok_or_else(|| invalid("ES_Descriptor truncated"))?;
    pos += 3;
    if flags & 0x80 != 0 {
        pos += 2; // dependsOn_ES_ID
    }
    if flags & 0x40 != 0 {
        let url_len = usize::from(*description.get(pos).ok_or_else(|| invalid("ES_Descriptor truncated"))?);
        pos += 1 + url_len;
    }
    if flags & 0x20 != 0 {
        pos += 2; // OCR_ES_Id
    }
    let (tag, _) = descriptor(description, &mut pos)?;
    if tag != 0x04 {
        return Err(invalid("ES_Descriptor without DecoderConfigDescriptor"));
    }
    // objectTypeIndication, streamType, bufferSizeDB (3), maxBitrate (4), avgBitrate (4).
    pos += 13;
    let (tag, len) = descriptor(description, &mut pos)?;
    if tag != 0x05 {
        return Err(invalid("DecoderConfigDescriptor without DecoderSpecificInfo"));
    }
    let asc = description[pos..pos + len].to_vec();
    check_asc(&asc)?;
    Ok(asc)
}

/// Script data body `onMetaData` as RTMP sends it (`@setDataFrame` first).
pub fn set_data_frame(meta: &StreamMeta) -> Vec<u8> {
    let mut body = amf0::encode_all(&[Amf0::str("@setDataFrame")]);
    body.extend_from_slice(&metadata(meta));
    body
}

/// Script data body `onMetaData` as an FLV file stores it.
pub fn metadata(meta: &StreamMeta) -> Vec<u8> {
    let props = vec![
        ("width".to_string(), Amf0::Number(f64::from(meta.width))),
        ("height".to_string(), Amf0::Number(f64::from(meta.height))),
        ("framerate".to_string(), Amf0::Number(meta.fps)),
        ("videocodecid".to_string(), Amf0::Number(f64::from(CODEC_AVC))),
        ("videodatarate".to_string(), Amf0::Number(f64::from(meta.video_kbps))),
        ("audiocodecid".to_string(), Amf0::Number(f64::from(CODEC_AAC))),
        ("audiodatarate".to_string(), Amf0::Number(f64::from(meta.audio_kbps))),
        ("audiosamplerate".to_string(), Amf0::Number(f64::from(meta.sample_rate))),
        ("audiosamplesize".to_string(), Amf0::Number(16.0)),
        ("audiochannels".to_string(), Amf0::Number(f64::from(meta.channels))),
        ("stereo".to_string(), Amf0::Bool(meta.channels > 1)),
        ("encoder".to_string(), Amf0::String(format!("Socinus Studio {}", env!("CARGO_PKG_VERSION")))),
    ];
    amf0::encode_all(&[Amf0::str("onMetaData"), Amf0::EcmaArray(props)])
}

/// FLV file header with audio and video flags, followed by `PreviousTagSize0`.
pub fn file_header() -> [u8; 13] {
    [b'F', b'L', b'V', 0x01, 0x05, 0, 0, 0, 9, 0, 0, 0, 0]
}

/// One FLV file tag: 11-byte header, body, then `PreviousTagSize`.
pub fn file_tag(tag_type: u8, timestamp_ms: u32, body: &[u8]) -> Vec<u8> {
    let size = body.len() as u32;
    let mut tag = Vec::with_capacity(15 + body.len());
    tag.push(tag_type);
    tag.extend_from_slice(&size.to_be_bytes()[1..]);
    tag.extend_from_slice(&timestamp_ms.to_be_bytes()[1..]);
    tag.push((timestamp_ms >> 24) as u8);
    tag.extend_from_slice(&[0, 0, 0]);
    tag.extend_from_slice(body);
    tag.extend_from_slice(&(size + 11).to_be_bytes());
    tag
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// avcC of a 1280×720 High-profile stream as `VideoEncoder` describes it (one SPS, one PPS).
    pub(crate) const AVCC: [u8; 34] = [
        0x01, 0x64, 0x00, 0x1F, 0xFF, 0xE1, 0x00, 0x13, 0x67, 0x64, 0x00, 0x1F, 0xAC, 0xD9, 0x40, 0x50, 0x05, 0xBB, 0x01, 0x10, 0x00, 0x00, 0x03, 0x00,
        0x10, 0x00, 0x00, 0x03, 0x03, 0xC0, 0xF1, 0x83, 0x19, 0x60,
    ];

    /// WebKit's 39-byte AAC description (spike, PLAN §5): ES_Descriptor with 4-byte lengths, the
    /// AudioSpecificConfig `11 90` (AAC-LC, 48 kHz, stereo) in the DecoderSpecificInfo.
    pub(crate) const WEBKIT_ESDS: [u8; 39] = [
        0x03, 0x80, 0x80, 0x80, 0x22, 0x00, 0x00, 0x00, // ES_Descriptor, ES_ID 0, flags 0
        0x04, 0x80, 0x80, 0x80, 0x14, 0x40, 0x15, 0x00, 0x00, 0x00, 0x00, 0x02, 0x71, 0x00, 0x00, 0x02, 0x71, 0x00, // DecoderConfig
        0x05, 0x80, 0x80, 0x80, 0x02, 0x11, 0x90, // DecoderSpecificInfo = ASC
        0x06, 0x80, 0x80, 0x80, 0x01, 0x02, // SLConfigDescriptor
    ];

    #[test]
    fn webkit_es_descriptor_is_unpacked_to_the_audio_specific_config() {
        assert_eq!(audio_specific_config(&WEBKIT_ESDS).unwrap(), vec![0x11, 0x90]);
    }

    #[test]
    fn bare_audio_specific_config_passes_unchanged() {
        assert_eq!(audio_specific_config(&[0x11, 0x90]).unwrap(), vec![0x11, 0x90]);
        // 44.1 kHz mono.
        assert_eq!(audio_specific_config(&[0x12, 0x08]).unwrap(), vec![0x12, 0x08]);
    }

    #[test]
    fn es_descriptor_with_short_lengths_and_optional_fields() {
        // 1-byte lengths, streamDependence + URL flags set.
        let mut d = vec![0x03, 0x00, 0x00, 0x01, 0xC0, 0x00, 0x02, 0x03, b'a', b'b', b'c'];
        d.extend_from_slice(&[0x04, 0x11, 0x40, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x05, 0x02, 0x12, 0x10]);
        d[1] = (d.len() - 2) as u8;
        assert_eq!(audio_specific_config(&d).unwrap(), vec![0x12, 0x10]);
    }

    #[test]
    fn broken_audio_descriptions_are_refused() {
        assert!(audio_specific_config(&[]).is_err());
        assert!(audio_specific_config(&[0x11]).is_err());
        assert!(audio_specific_config(&[0x00, 0x00]).is_err());
        assert!(audio_specific_config(&WEBKIT_ESDS[..20]).is_err());
        // Length running past the end.
        assert!(audio_specific_config(&[0x03, 0x7F, 0x00]).is_err());
        // Five length bytes.
        assert!(audio_specific_config(&[0x03, 0x80, 0x80, 0x80, 0x80, 0x01, 0x00]).is_err());
    }

    #[test]
    fn avc_sequence_header_bytes() {
        let body = avc_sequence_header(&AVCC).unwrap();
        assert_eq!(&body[..5], &[0x17, 0x00, 0x00, 0x00, 0x00]);
        assert_eq!(&body[5..], &AVCC);
        assert!(avc_sequence_header(&[0x00, 0x64, 0, 0x1F, 0xFF, 0xE1, 0]).is_err());
        assert!(avc_sequence_header(&[0x01, 0x64]).is_err());
    }

    #[test]
    fn avc_frame_bytes() {
        let nal = [0, 0, 0, 2, 0x65, 0x88];
        assert_eq!(avc_frame(&nal, true, 0), vec![0x17, 0x01, 0, 0, 0, 0, 0, 0, 2, 0x65, 0x88]);
        assert_eq!(&avc_frame(&nal, false, 0)[..5], &[0x27, 0x01, 0, 0, 0]);
        assert_eq!(&avc_frame(&nal, false, 67)[..5], &[0x27, 0x01, 0, 0, 67]);
        assert_eq!(&avc_frame(&nal, false, -1)[2..5], &[0xFF, 0xFF, 0xFF]);
    }

    #[test]
    fn aac_tag_bytes() {
        assert_eq!(aac_sequence_header(&[0x11, 0x90]), vec![0xAF, 0x00, 0x11, 0x90]);
        assert_eq!(aac_frame(&[0x21, 0x10]), vec![0xAF, 0x01, 0x21, 0x10]);
    }

    #[test]
    fn file_tag_layout() {
        let tag = file_tag(TAG_VIDEO, 0x0123_4567, &[0xAA, 0xBB, 0xCC]);
        assert_eq!(
            tag,
            vec![
                0x09, 0x00, 0x00, 0x03, // type, data size
                0x23, 0x45, 0x67, 0x01, // timestamp (lower 24 bits), extended byte
                0x00, 0x00, 0x00, // stream id
                0xAA, 0xBB, 0xCC, // body
                0x00, 0x00, 0x00, 0x0E, // previous tag size = 11 + 3
            ]
        );
        assert_eq!(file_header(), [b'F', b'L', b'V', 1, 5, 0, 0, 0, 9, 0, 0, 0, 0]);
    }

    #[test]
    fn metadata_announces_codecs_and_size() {
        let meta = StreamMeta { width: 1280, height: 720, fps: 30.0, video_kbps: 4500, audio_kbps: 160, sample_rate: 48_000, channels: 2 };
        let values = amf0::decode_all(&set_data_frame(&meta)).unwrap();
        assert_eq!(values[0].as_str(), Some("@setDataFrame"));
        assert_eq!(values[1].as_str(), Some("onMetaData"));
        assert_eq!(values[2].get("width").and_then(Amf0::as_number), Some(1280.0));
        assert_eq!(values[2].get("videocodecid").and_then(Amf0::as_number), Some(7.0));
        assert_eq!(values[2].get("audiocodecid").and_then(Amf0::as_number), Some(10.0));
        assert_eq!(values[2].get("stereo"), Some(&Amf0::Bool(true)));
    }
}
