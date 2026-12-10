//! Size limits and robustness of the importers (QA 0.4.0 round 2): oversized files are refused
//! before they are read whole, password-protected archive members are reported as such, and text
//! in legacy or BOM-less encodings is decoded as the language it is written in.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use super::import::{self, Pending};
use super::readers::theword;
use super::sniff::decode_text;
use super::ModuleStore;

fn tmp(name: &str) -> PathBuf {
    use std::sync::atomic::{AtomicU64, Ordering};
    static N: AtomicU64 = AtomicU64::new(0);
    let d = std::env::temp_dir().join(format!("sozzini-limits-{}-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst), name));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

/// A file starting with `head`, grown (sparse, no disk use) to `len` bytes.
fn sparse(path: &Path, head: &[u8], len: u64) {
    std::fs::write(path, head).unwrap();
    std::fs::OpenOptions::new().write(true).open(path).unwrap().set_len(len).unwrap();
}

fn stage(dir: &Path, path: &Path) -> super::Result<import::StageResult> {
    let store = ModuleStore::open(&dir.join("modules")).unwrap();
    import::stage(&store, &Pending::default(), path, &[], Arc::new(|_| {}))
}

// ---- R2-N3: size limits ----------------------------------------------------------------------

/// A folder import refuses a file larger than a single import may be, instead of handing it to
/// the readers.
#[test]
fn folder_import_refuses_an_oversized_file() {
    let dir = tmp("folder");
    let src = dir.join("src");
    std::fs::create_dir_all(&src).unwrap();
    sparse(&src.join("book.txt"), b"Hello world\n", 2 * 1024 * 1024 * 1024 + 1);
    let err = stage(&dir, &src).unwrap_err();
    assert_eq!(err.code(), "too-large", "{err}");
    let _ = std::fs::remove_dir_all(&dir);
}

/// A USFM book larger than any real one is refused before it is read and tokenised.
#[test]
fn oversized_usfm_book_is_refused() {
    let dir = tmp("usfm");
    let src = dir.join("src");
    std::fs::create_dir_all(&src).unwrap();
    let mut head = b"\\id GEN\n\\c 1\n\\v 1 In the beginning\n".to_vec();
    head.extend(std::iter::repeat_n(b' ', 9000));
    sparse(&src.join("01GEN.usfm"), &head, 64 * 1024 * 1024 + 1);
    let r = stage(&dir, &src).unwrap();
    let e = r.items[0].error.clone().unwrap_or_default();
    assert!(e.starts_with("[module:too-large]"), "{e}");
    let _ = std::fs::remove_dir_all(&dir);
}

/// A theWord Bible larger than any real one is refused before it is read.
#[test]
fn oversized_theword_bible_is_refused() {
    let dir = tmp("tw");
    let p = dir.join("big.ont");
    sparse(&p, b"In the beginning\n", 128 * 1024 * 1024 + 1);
    let err = theword::probe_bible(&p).unwrap_err();
    assert_eq!(err.code(), "too-large", "{err}");
    let _ = std::fs::remove_dir_all(&dir);
}

// ---- R2b-N7: encrypted ZIP members ---------------------------------------------------------------

/// Sets the "encrypted" flag of every member (local headers and central directory).
fn mark_encrypted(zip: &[u8]) -> Vec<u8> {
    let mut b = zip.to_vec();
    let mut i = 0;
    while i + 10 <= b.len() {
        if b[i..].starts_with(b"PK\x03\x04") {
            b[i + 6] |= 1;
        } else if b[i..].starts_with(b"PK\x01\x02") {
            b[i + 8] |= 1;
        }
        i += 1;
    }
    b
}

#[test]
fn encrypted_zip_member_is_reported_as_encrypted() {
    let dir = tmp("enc");
    let plain = dir.join("plain.zip");
    super::tests::zip_of(&plain, &[("bible.xml", b"<XMLBIBLE><BIBLEBOOK bnumber='1'/></XMLBIBLE>")]);
    let locked = dir.join("locked.zip");
    std::fs::write(&locked, mark_encrypted(&std::fs::read(&plain).unwrap())).unwrap();
    let err = stage(&dir, &locked).unwrap_err();
    assert_eq!(err.code(), "encrypted", "{err}");
    let _ = std::fs::remove_dir_all(&dir);
}

// ---- R2b-N2: encodings ---------------------------------------------------------------------------

const PL: &str = "Na początku było Słowo, a Słowo było u Boga. Źródło łaski, żywot wieczny i ćma nocy; śpiew Łukasza i Żyda.";
const EL: &str = "Ἐν ἀρχῇ ἦν ὁ λόγος, καὶ ὁ λόγος ἦν πρὸς τὸν θεόν, καὶ θεὸς ἦν ὁ λόγος.";
const EL_MONO: &str = "Εν αρχή ην ο λόγος, και ο λόγος ην προς τον θεόν, και θεός ην ο λόγος.";

/// UTF-8 with one damaged byte stays UTF-8: one replacement character, the rest intact.
#[test]
fn utf8_with_a_damaged_byte_stays_utf8() {
    for text in [PL, EL] {
        let mut b = text.as_bytes().to_vec();
        let at = text.find(' ').unwrap() + 1;
        b.splice(at..at, [0xFFu8]);
        let out = decode_text(&b);
        assert_eq!(out.replace('\u{FFFD}', ""), text, "decoded: {out}");
    }
}

#[test]
fn polish_in_windows_1250_and_iso_8859_2() {
    for enc in [encoding_rs::WINDOWS_1250, encoding_rs::ISO_8859_2] {
        let (bytes, _, lossy) = enc.encode(PL);
        assert!(!lossy);
        assert_eq!(decode_text(&bytes), PL, "{}", enc.name());
    }
}

#[test]
fn greek_in_windows_1253_and_a_declared_xml_encoding() {
    let (bytes, _, _) = encoding_rs::WINDOWS_1253.encode(EL_MONO);
    assert_eq!(decode_text(&bytes), EL_MONO);
    let xml = format!("<?xml version=\"1.0\" encoding=\"ISO-8859-7\"?><p>{EL_MONO}</p>");
    let (bytes, _, _) = encoding_rs::ISO_8859_7.encode(&xml);
    assert_eq!(decode_text(&bytes), xml);
}

/// Western text in Windows-1252 keeps decoding as before.
#[test]
fn western_windows_1252_is_unchanged() {
    let text = "Größe, Café, naïve façade – „Zitat“ … déjà vu, Ærø, señor.";
    let (bytes, _, _) = encoding_rs::WINDOWS_1252.encode(text);
    assert_eq!(decode_text(&bytes), text);
}

#[test]
fn utf16_without_bom_is_detected() {
    for text in [PL, EL, "In the beginning was the Word."] {
        let le: Vec<u8> = text.encode_utf16().flat_map(u16::to_le_bytes).collect();
        let be: Vec<u8> = text.encode_utf16().flat_map(u16::to_be_bytes).collect();
        assert_eq!(decode_text(&le), text);
        assert_eq!(decode_text(&be), text);
    }
}

/// A BOM-less UTF-16 text file is detected as text, not refused as binary.
#[test]
fn utf16_without_bom_is_imported_as_text() {
    let dir = tmp("u16");
    let body = format!("{PL}\n\n{PL}\n");
    let p = dir.join("book.txt");
    std::fs::write(&p, body.encode_utf16().flat_map(u16::to_le_bytes).collect::<Vec<u8>>()).unwrap();
    assert!(matches!(super::sniff::detect(&p).unwrap(), super::sniff::Detected::Text | super::sniff::Detected::Markdown));
    let _ = std::fs::remove_dir_all(&dir);
}
