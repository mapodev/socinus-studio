//! The two catalogue sources and their index formats:
//!
//! - **CrossWire** (SWORD main repository): `mods.d.tar.gz`, one `.conf` per module. Offered are
//!   Bibles and commentaries the SWORD reader can import (drivers RawText/zText/RawCom/zCom and
//!   their `4` variants, ZIP or no compression, KJV versification, no `CipherKey`) under a free
//!   licence ([`free_license`]).
//! - **eBible.org**: `translations.csv`, one row per translation. Its licence names are not in the
//!   index (only a copyright line), so only rows marked public domain, redistributable and
//!   downloadable are offered; they download as USFM.
//!
//! Index data is foreign: sizes, entry counts and every text field are bounded, names are checked
//! against a plain pattern before they become part of a download path.

use std::io::Read;

use super::{Entry, SourceId, MAX_ENTRIES};
use crate::modules::readers::sword::{parse_conf, rtf_like};
use crate::modules::{clean_label, clean_label_multiline, ModuleError, ModuleKind, Result};

/// Largest unpacked `mods.d` (the real one has ~2 MB for ~430 modules).
const MAX_INDEX_UNPACKED: u64 = 32 * 1024 * 1024;
/// Largest single `.conf` read from the index.
const MAX_CONF: u64 = 1024 * 1024;
/// Most members read from the `mods.d` archive.
const MAX_TAR_MEMBERS: usize = 5_000;

const MAX_TITLE: usize = 200;
const MAX_DESCRIPTION: usize = 600;
const MAX_COPYRIGHT: usize = 1_500;

/// A module or translation name that may become part of a download URL: ASCII letters, digits,
/// `_` and `-`, 1–64 characters.
pub fn plain_key(s: &str) -> bool {
    !s.is_empty() && s.len() <= 64 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// "Public domain" exactly, apart from case, surrounding spaces and trailing punctuation
/// ("public domain." yes; "public domain in the USA only" or "public domain; notes" no).
pub fn is_public_domain(text: &str) -> bool {
    text.trim().trim_end_matches(['.', ',', ';', ':', '!']).trim().eq_ignore_ascii_case("public domain")
}

/// The normalised name of a free licence, or `None` if the text names anything else (copyrighted,
/// permission required, non-commercial, no derivatives, "see README" …).
pub fn free_license(text: &str) -> Option<String> {
    let t = text.trim().trim_end_matches('.').trim();
    let lower = t.to_ascii_lowercase();
    if is_public_domain(t) {
        return Some("Public Domain".into());
    }
    match lower.as_str() {
        "gpl" => return Some("GPL".into()),
        "gfdl" => return Some("GFDL".into()),
        _ => {}
    }
    // "Creative Commons: BY-SA 4.0", "Creative Commons: by-sa", "Creative Commons: CC0"; the
    // normalised names ("CC BY-SA 4.0", "CC0") map to themselves.
    let rest = if lower == "cc0" { "cc0" } else { lower.strip_prefix("creative commons:").or_else(|| lower.strip_prefix("cc "))?.trim() };
    let (kind, version) = rest.split_once(' ').map(|(k, v)| (k, v.trim())).unwrap_or((rest, ""));
    let label = match kind {
        "cc0" => "CC0",
        "by" => "CC BY",
        "by-sa" => "CC BY-SA",
        _ => return None,
    };
    if !(version.is_empty() || version.bytes().all(|b| b.is_ascii_digit() || b == b'.')) {
        return None;
    }
    Some(if version.is_empty() || label == "CC0" { label.to_string() } else { format!("{label} {version}") })
}

/// ISO 639-2/3 codes of common languages → ISO 639-1, so both sources share one language filter.
const LANG3: &[(&str, &str)] = &[
    ("eng", "en"), ("deu", "de"), ("ger", "de"), ("pol", "pl"), ("fra", "fr"), ("fre", "fr"), ("spa", "es"), ("ita", "it"),
    ("por", "pt"), ("nld", "nl"), ("dut", "nl"), ("rus", "ru"), ("ukr", "uk"), ("ces", "cs"), ("cze", "cs"), ("slk", "sk"),
    ("lat", "la"), ("heb", "he"), ("ell", "el"), ("swe", "sv"), ("nob", "nb"), ("nno", "nn"), ("dan", "da"), ("fin", "fi"),
    ("hun", "hu"), ("ron", "ro"), ("rum", "ro"), ("bul", "bg"), ("hrv", "hr"), ("srp", "sr"), ("slv", "sl"), ("lit", "lt"),
    ("lav", "lv"), ("est", "et"), ("tur", "tr"), ("ara", "ar"), ("fas", "fa"), ("hin", "hi"), ("zho", "zh"), ("chi", "zh"),
    ("jpn", "ja"), ("kor", "ko"), ("vie", "vi"), ("ind", "id"), ("tgl", "tl"), ("swh", "sw"), ("swa", "sw"), ("afr", "af"),
    ("epo", "eo"), ("isl", "is"), ("gle", "ga"), ("cym", "cy"), ("eus", "eu"), ("cat", "ca"), ("sqi", "sq"), ("hye", "hy"),
];

/// Lower-case language code; three-letter codes of common languages become two-letter ones.
pub fn norm_lang(code: &str) -> String {
    let c = code.trim().to_ascii_lowercase();
    let c: String = c.chars().take_while(|ch| ch.is_ascii_alphanumeric() || *ch == '-').take(16).collect();
    LANG3.iter().find(|(three, _)| *three == c).map(|(_, two)| two.to_string()).unwrap_or(c)
}

// ---------------------------------------------------------------------------------------------
// CrossWire

/// Entries of the CrossWire index (`mods.d.tar.gz`).
pub fn crosswire(gz: &[u8]) -> Result<Vec<Entry>> {
    let limited = flate2::read::GzDecoder::new(gz).take(MAX_INDEX_UNPACKED);
    let mut archive = tar::Archive::new(limited);
    let mut out = Vec::new();
    let entries = archive.entries().map_err(|_| ModuleError::new("corrupt", "catalogue index cannot be read"))?;
    for (n, member) in entries.enumerate() {
        if n >= MAX_TAR_MEMBERS {
            return Err(ModuleError::new("unsafe-archive", "catalogue index with too many files"));
        }
        // A truncated or bomb-sized archive ends here (the reader is capped above).
        let Ok(mut member) = member else { return Err(ModuleError::new("corrupt", "catalogue index damaged")) };
        if member.header().entry_type() != tar::EntryType::Regular {
            continue;
        }
        let is_conf = member.path().ok().is_some_and(|p| p.extension().is_some_and(|e| e.eq_ignore_ascii_case("conf")));
        if !is_conf || member.size() > MAX_CONF {
            continue;
        }
        let mut bytes = Vec::new();
        member.by_ref().take(MAX_CONF).read_to_end(&mut bytes).map_err(|_| ModuleError::new("corrupt", "catalogue index damaged"))?;
        if let Some(e) = crosswire_entry(&crate::modules::sniff::decode_text(&bytes)) {
            out.push(e);
            if out.len() > MAX_ENTRIES {
                return Err(ModuleError::new("limit", "catalogue index with too many modules"));
            }
        }
    }
    out.sort_by(|a, b| a.id.cmp(&b.id));
    out.dedup_by(|a, b| a.id == b.id);
    Ok(out)
}

/// One offered CrossWire module from its `.conf`, or `None` if it is not free or not importable.
pub fn crosswire_entry(text: &str) -> Option<Entry> {
    let c = parse_conf(text);
    let get = |k: &str| c.get(k).map(|s| s.trim().to_string()).unwrap_or_default();
    let name = get("_name");
    if !plain_key(&name) || c.contains_key("CipherKey") {
        return None;
    }
    let kind = match get("ModDrv").as_str() {
        "RawText" | "RawText4" | "zText" | "zText4" => ModuleKind::Bible,
        "RawCom" | "RawCom4" | "zCom" | "zCom4" => ModuleKind::Commentary,
        _ => return None,
    };
    let v11n = get("Versification");
    if !(v11n.is_empty() || v11n == "KJV") {
        return None;
    }
    let compress = get("CompressType").to_ascii_uppercase();
    if !(compress.is_empty() || compress == "ZIP") {
        return None;
    }
    // Repeated keys are joined by line breaks: every one must be free.
    let licenses: Vec<Option<String>> = get("DistributionLicense").lines().map(free_license).collect();
    let license = match licenses.as_slice() {
        [Some(l), rest @ ..] if rest.iter().all(Option::is_some) => l.clone(),
        _ => return None,
    };
    let copyright = [get("Copyright"), get("CopyrightHolder"), get("CopyrightDate"), get("DistributionNotes"), get("ShortCopyright")]
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    let title = clean_label(&get("Description"), MAX_TITLE);
    Some(Entry {
        id: format!("{}:{name}", SourceId::CrossWire.as_str()),
        source: SourceId::CrossWire,
        key: name.clone(),
        kind,
        title: if title.is_empty() { name.clone() } else { title },
        short: clean_label(&if get("Abbreviation").is_empty() { name } else { get("Abbreviation") }, 16),
        lang: norm_lang(&get("Lang")),
        lang_name: String::new(),
        license,
        copyright: clean_label_multiline(&rtf_like(&copyright), MAX_COPYRIGHT),
        description: clean_label_multiline(&rtf_like(&get("About")), MAX_DESCRIPTION),
        size: get("InstallSize").parse::<i64>().ok().filter(|n| *n > 0).unwrap_or(0),
        version: clean_label(&get("Version"), 32),
    })
}

// ---------------------------------------------------------------------------------------------
// eBible.org

/// Rows of a CSV text (RFC 4180: quoted fields, `""` escapes, line breaks inside quotes).
pub fn csv_rows(text: &str) -> Vec<Vec<String>> {
    let mut rows = Vec::new();
    let (mut row, mut field) = (Vec::new(), String::new());
    let mut quoted = false;
    let mut chars = text.trim_start_matches('\u{FEFF}').chars().peekable();
    while let Some(ch) = chars.next() {
        match (quoted, ch) {
            (true, '"') if chars.peek() == Some(&'"') => {
                chars.next();
                field.push('"');
            }
            (true, '"') => quoted = false,
            (true, c) => field.push(c),
            (false, '"') if field.is_empty() => quoted = true,
            (false, ',') => row.push(std::mem::take(&mut field)),
            (false, '\r') => {}
            (false, '\n') => {
                row.push(std::mem::take(&mut field));
                rows.push(std::mem::take(&mut row));
            }
            (false, c) => field.push(c),
        }
    }
    if !field.is_empty() || !row.is_empty() {
        row.push(field);
        rows.push(row);
    }
    rows
}

/// Entries of the eBible.org index (`translations.csv`).
pub fn ebible(csv: &[u8]) -> Result<Vec<Entry>> {
    let text = std::str::from_utf8(csv).map_err(|_| ModuleError::new("corrupt", "catalogue index is not UTF-8"))?;
    let rows = csv_rows(text);
    let Some((head, body)) = rows.split_first() else { return Err(ModuleError::new("corrupt", "catalogue index is empty")) };
    let col = |name: &str| head.iter().position(|h| h.trim() == name);
    let (Some(id), Some(redist), Some(copy), Some(down)) = (col("translationId"), col("Redistributable"), col("Copyright"), col("downloadable")) else {
        return Err(ModuleError::new("corrupt", "catalogue index has unexpected columns"));
    };
    let (title, short, desc, lang, lang_name, date) = (col("title"), col("shortTitle"), col("description"), col("languageCode"), col("languageNameInEnglish"), col("UpdateDate"));
    let cell = |r: &Vec<String>, i: Option<usize>| i.and_then(|i| r.get(i)).map(|s| s.trim().to_string()).unwrap_or_default();
    let mut out = Vec::new();
    for r in body {
        let key = cell(r, Some(id));
        let copyright = cell(r, Some(copy));
        if !plain_key(&key) || cell(r, Some(redist)) != "True" || cell(r, Some(down)) != "True" || !is_public_domain(&copyright) {
            continue;
        }
        let t = clean_label(&cell(r, title), MAX_TITLE);
        out.push(Entry {
            id: format!("{}:{key}", SourceId::EBible.as_str()),
            source: SourceId::EBible,
            key: key.clone(),
            kind: ModuleKind::Bible,
            title: if t.is_empty() { key.clone() } else { t },
            short: clean_label(&key, 16),
            lang: norm_lang(&cell(r, lang)),
            lang_name: clean_label(&cell(r, lang_name), 80),
            license: "Public Domain".into(),
            copyright: clean_label_multiline(&copyright, MAX_COPYRIGHT),
            description: clean_label_multiline(&[cell(r, short), cell(r, desc)].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" — "), MAX_DESCRIPTION),
            size: 0,
            version: clean_label(&cell(r, date), 32),
        });
        if out.len() > MAX_ENTRIES {
            return Err(ModuleError::new("limit", "catalogue index with too many modules"));
        }
    }
    out.sort_by(|a, b| a.id.cmp(&b.id));
    out.dedup_by(|a, b| a.id == b.id);
    Ok(out)
}
