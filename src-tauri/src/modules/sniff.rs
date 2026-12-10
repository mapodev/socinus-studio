//! Format detection by content (never by file extension alone): file header, SQLite table set,
//! XML root element, USFM markers, theWord line counts. Extensions only break ties where the
//! content is ambiguous (plain text vs. Markdown, theWord OT/NT halves).

use std::io::Read;
use std::path::Path;

use rusqlite::{Connection, OpenFlags};

use super::{ModuleError, ModuleKind, Result};

#[derive(Debug, Clone, PartialEq)]
pub enum Detected {
    MyBible(ModuleKind),
    /// e-Sword (`Details` + `Bible`/`Verses`/`Dictionary`/`Topics`), also MySword Bibles.
    ESword(ModuleKind),
    /// theWord commentary/dictionary (`.cmt.twm`, `.dct.twm`).
    TheWordModule(ModuleKind),
    /// theWord Bible: one verse per line; `ot`/`nt` tell which testaments the lines cover.
    TheWordBible { ot: bool, nt: bool },
    ZefaniaBible,
    ZefaniaDictionary,
    Osis,
    Usfm,
    Epub,
    Pdf,
    Markdown,
    Text,
    /// Word document (`word/document.xml` in a ZIP), personal books.
    Docx,
    /// OpenDocument text (`content.xml` with the ODT mimetype), personal books.
    Odt,
    /// HTML page, personal books.
    Html,
    Zip,
    /// SWORD module (found through `mods.d/*.conf` in a folder or archive).
    Sword(ModuleKind),
    /// Recognised, but not a module type we take over (MyBible plans, subheadings …).
    Unsupported(String),
}

pub const SQLITE_HEADER: &[u8] = b"SQLite format 3\0";

fn head(path: &Path, n: usize) -> Result<Vec<u8>> {
    let mut f = std::fs::File::open(path)?;
    let mut buf = vec![0u8; n];
    let mut read = 0;
    while read < n {
        let k = f.read(&mut buf[read..])?;
        if k == 0 {
            break;
        }
        read += k;
    }
    buf.truncate(read);
    Ok(buf)
}

/// Opens a foreign SQLite copy for inspection: read-only, no triggers or views trusted.
pub fn open_foreign(path: &Path) -> Result<Connection> {
    let c = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    c.execute_batch("PRAGMA query_only = ON; PRAGMA trusted_schema = OFF; PRAGMA cell_size_check = ON; PRAGMA mmap_size = 0;")
        .map_err(|_| ModuleError::new("encrypted", "the database cannot be read (encrypted or damaged)"))?;
    // A plain table read fails here for encrypted or damaged files.
    c.query_row("SELECT count(*) FROM sqlite_master", [], |r| r.get::<_, i64>(0))
        .map_err(|_| ModuleError::new("encrypted", "the database cannot be read (encrypted or damaged)"))?;
    Ok(c)
}

/// Names of the plain tables (`CREATE TABLE …`) of a foreign database, lower-cased (ASCII).
pub fn tables(c: &Connection) -> Result<Vec<String>> {
    let mut stmt = c.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table'")?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)))?;
    let mut out = Vec::new();
    for row in rows {
        let (name, sql) = row?;
        if sql.unwrap_or_default().starts_with("CREATE TABLE ") {
            out.push(name.to_ascii_lowercase());
        }
    }
    Ok(out)
}

/// Columns of a table (lower-cased), via `pragma_table_info`.
pub fn columns(c: &Connection, table: &str) -> Vec<String> {
    let Ok(mut stmt) = c.prepare("SELECT name FROM pragma_table_info(?1)") else { return vec![] };
    let Ok(rows) = stmt.query_map([table], |r| r.get::<_, String>(0)) else { return vec![] };
    rows.flatten().map(|s| s.to_ascii_lowercase()).collect()
}

/// Exact table name as stored (tables are matched case-insensitively).
pub fn table_name(c: &Connection, lower: &str) -> Option<String> {
    let mut stmt = c.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").ok()?;
    let rows = stmt.query_map([], |r| r.get::<_, String>(0)).ok()?;
    let found = rows.flatten().find(|n| n.eq_ignore_ascii_case(lower));
    found
}

fn sqlite_kind(path: &Path) -> Result<Detected> {
    let c = open_foreign(path)?;
    let t = tables(&c)?;
    let has = |n: &str| t.iter().any(|x| x == n);
    if has("info") {
        if has("verses") {
            return Ok(Detected::MyBible(ModuleKind::Bible));
        }
        if has("commentaries") {
            return Ok(Detected::MyBible(ModuleKind::Commentary));
        }
        if has("dictionary") {
            return Ok(Detected::MyBible(ModuleKind::Dictionary));
        }
        if has("cross_references") {
            return Ok(Detected::MyBible(ModuleKind::Crossrefs));
        }
        if has("devotions") {
            return Ok(Detected::MyBible(ModuleKind::Devotions));
        }
        // Word-forms dictionary (`info.is_word_forms`): only `words(standard_form, variation)`.
        if has("words") && !has("subheadings") && !has("reading_plan") {
            return Ok(Detected::MyBible(ModuleKind::Dictionary));
        }
        if has("subheadings") || has("reading_plan") {
            return Ok(Detected::Unsupported("mybible-extra".into()));
        }
    }
    if has("details") {
        if has("bible") {
            return Ok(Detected::ESword(ModuleKind::Bible));
        }
        if has("versecommentary") || has("chaptercommentary") || has("bookcommentary") || has("verses") || has("chapters") || has("books") {
            return Ok(Detected::ESword(ModuleKind::Commentary));
        }
        if has("dictionary") {
            return Ok(Detected::ESword(ModuleKind::Dictionary));
        }
        if has("topics") {
            return Ok(Detected::ESword(ModuleKind::Book));
        }
    }
    if has("config") && has("topics") && has("content") {
        let refs: i64 = if has("bible_refs") {
            c.query_row("SELECT count(*) FROM bible_refs", [], |r| r.get(0)).unwrap_or(0)
        } else {
            0
        };
        return Ok(Detected::TheWordModule(if refs > 0 { ModuleKind::Commentary } else { ModuleKind::Dictionary }));
    }
    Err(ModuleError::new("unknown-format", "SQLite database of an unknown module format"))
}

/// Decodes text content: UTF-8 (with or without BOM), UTF-16 (with BOM, or without when the zero
/// bytes show it), an encoding the text declares (`<?xml … encoding=…?>`, `charset=…`), UTF-8 with
/// a few damaged bytes (lossy), else the single-byte code page the letters fit best: Windows-1252,
/// Windows-1250 / ISO-8859-2 (Polish, Czech) or Windows-1253 (Greek).
pub fn decode_text(bytes: &[u8]) -> String {
    if let Some(rest) = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8_lossy(rest).into_owned();
    }
    if bytes.starts_with(&[0xFF, 0xFE]) || bytes.starts_with(&[0xFE, 0xFF]) {
        let le = bytes[0] == 0xFF;
        return utf16(&bytes[2..], le);
    }
    if let Some(le) = utf16_without_bom(bytes) {
        return utf16(bytes, le);
    }
    let err = match std::str::from_utf8(bytes) {
        Ok(s) => return s.to_string(),
        Err(e) => e,
    };
    // A declared single-byte encoding is taken at its word; a declared UTF-8 that is not valid is
    // judged by its bytes like an undeclared text (a stray Windows-1252 byte is common).
    if let Some(enc) = declared_encoding(bytes).filter(|e| e.is_single_byte()) {
        return enc.decode_without_bom_handling(bytes).0.into_owned();
    }
    // Only a cut character at the end, or more intact multi-byte characters than damaged bytes:
    // UTF-8 with a few bad bytes, not a legacy code page.
    if (err.valid_up_to() + 4 >= bytes.len() && err.error_len().is_none()) || mostly_utf8(bytes) {
        return String::from_utf8_lossy(bytes).into_owned();
    }
    legacy_guess(bytes).decode_without_bom_handling(bytes).0.into_owned()
}

fn utf16(bytes: &[u8], le: bool) -> String {
    let units: Vec<u16> = bytes.chunks_exact(2).map(|p| if le { u16::from_le_bytes([p[0], p[1]]) } else { u16::from_be_bytes([p[0], p[1]]) }).collect();
    String::from_utf16_lossy(&units)
}

/// UTF-16 without a byte order mark: text has zero high bytes (ASCII, spaces, punctuation) in one
/// byte position of the pairs and (almost) none in the other. `Some(true)` = little endian.
pub fn utf16_without_bom(bytes: &[u8]) -> Option<bool> {
    let sample = &bytes[..bytes.len().min(64 * 1024) & !1];
    let pairs = sample.len() / 2;
    if pairs < 2 {
        return None;
    }
    let even = sample.iter().step_by(2).filter(|&&b| b == 0).count();
    let odd = sample.iter().skip(1).step_by(2).filter(|&&b| b == 0).count();
    let both = sample.chunks_exact(2).filter(|p| p[0] == 0 && p[1] == 0).count();
    let le = if odd * 10 >= pairs && even * 4 <= odd { true } else if even * 10 >= pairs && odd * 4 <= even { false } else { return None };
    // No NUL characters and no broken surrogate pairs.
    let units = sample.chunks_exact(2).map(|p| if le { u16::from_le_bytes([p[0], p[1]]) } else { u16::from_be_bytes([p[0], p[1]]) });
    let valid = char::decode_utf16(units).take(pairs.saturating_sub(1)).all(|c| c.is_ok());
    (both == 0 && valid).then_some(le)
}

/// Charset a document names in its first bytes: an XML declaration or an HTML/CSS `charset=`.
fn declared_encoding(bytes: &[u8]) -> Option<&'static encoding_rs::Encoding> {
    let head: String = bytes[..bytes.len().min(1024)].iter().map(|&b| if b.is_ascii() { b.to_ascii_lowercase() as char } else { ' ' }).collect();
    let after = |key: &str| -> Option<String> {
        let at = head.find(key)? + key.len();
        let rest = head[at..].trim_start_matches(['"', '\'', ' ']);
        let label: String = rest.chars().take_while(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':')).collect();
        (!label.is_empty()).then_some(label)
    };
    let xml = head.trim_start().starts_with("<?xml").then(|| after("encoding=")).flatten();
    let label = xml.or_else(|| after("charset="))?;
    encoding_rs::Encoding::for_label(label.as_bytes())
}

/// More intact multi-byte UTF-8 characters than damaged bytes.
fn mostly_utf8(bytes: &[u8]) -> bool {
    let (mut multi, mut bad) = (0usize, 0usize);
    for chunk in bytes.utf8_chunks() {
        multi += chunk.valid().chars().filter(|c| !c.is_ascii()).count();
        bad += chunk.invalid().len();
    }
    multi > bad
}

/// Letters of Central European languages that Windows-1252 does not have (Polish, Czech, Slovak).
const CE_LETTERS: &str = "ąćęłńśźżĄĆĘŁŃŚŹŻčďěňřšťůžČĎĚŇŘŠŤŮŽ";

/// The single-byte code page under which the text reads most like a language: Western, Central
/// European or Greek letters, inside words of that script; C1 control characters count against a
/// code page. Ties keep Windows-1252.
fn legacy_guess(bytes: &[u8]) -> &'static encoding_rs::Encoding {
    use encoding_rs::{ISO_8859_2, WINDOWS_1250, WINDOWS_1252, WINDOWS_1253};
    let score = |enc: &'static encoding_rs::Encoding| -> i64 {
        let (text, _) = enc.decode_without_bom_handling(bytes);
        let mut total = 0i64;
        for word in text.split(|c: char| !c.is_alphabetic()) {
            let latin_word = word.chars().any(|c| c.is_ascii_alphabetic());
            total += word
                .chars()
                .filter(|&c| match enc.name() {
                    "windows-1253" => !latin_word && matches!(c, '\u{370}'..='\u{3ff}'),
                    "windows-1252" => latin_word && !c.is_ascii() && (matches!(c, '\u{c0}'..='\u{ff}') || "œŒšŠžŽŸ".contains(c)) && c != '×' && c != '÷',
                    _ => latin_word && CE_LETTERS.contains(c),
                })
                .count() as i64;
        }
        total - 2 * text.chars().filter(|c| matches!(c, '\u{80}'..='\u{9f}')).count() as i64
    };
    let mut best = (WINDOWS_1252, score(WINDOWS_1252));
    for enc in [WINDOWS_1250, ISO_8859_2, WINDOWS_1253] {
        let s = score(enc);
        if s > best.1 {
            best = (enc, s);
        }
    }
    best.0
}

/// theWord verse-line counts: whole Bible, OT, NT.
pub const TW_ALL: usize = 31_102;
pub const TW_OT: usize = 23_145;
pub const TW_NT: usize = 7_957;

fn theword_lines(text: &str) -> Option<(bool, bool)> {
    // Verse lines come first; an optional `key=value` block follows.
    let lines: Vec<&str> = text.lines().collect();
    let verse_lines = |n: usize| {
        lines.len() >= n && lines[n..].iter().all(|l| l.trim().is_empty() || l.contains('=') || l.trim_start().starts_with('#'))
    };
    if verse_lines(TW_ALL) {
        Some((true, true))
    } else if verse_lines(TW_OT) {
        Some((true, false))
    } else if verse_lines(TW_NT) {
        Some((false, true))
    } else {
        None
    }
}

/// Root element name of an XML document (prolog, comments and doctype skipped).
pub fn xml_root(text: &str) -> Option<String> {
    let mut rest = text.trim_start_matches('\u{feff}');
    loop {
        rest = rest.trim_start();
        if let Some(r) = rest.strip_prefix("<?") {
            rest = &r[r.find("?>")? + 2..];
        } else if let Some(r) = rest.strip_prefix("<!--") {
            rest = &r[r.find("-->")? + 3..];
        } else if rest.starts_with("<!") {
            return Some("!doctype".into());
        } else if let Some(r) = rest.strip_prefix('<') {
            let end = r.find(|c: char| c.is_whitespace() || c == '>' || c == '/')?;
            let name = &r[..end];
            return Some(name.rsplit(':').next().unwrap_or(name).to_ascii_lowercase());
        } else {
            return None;
        }
    }
}

/// First elements of an HTML page or a saved fragment (clipboard, notes apps).
const HTML_ROOTS: [&str; 18] = ["html", "head", "body", "meta", "title", "div", "p", "h1", "h2", "h3", "section", "article", "main", "span", "table", "ul", "ol", "style"];

/// Detects the format of one file.
pub fn detect(path: &Path) -> Result<Detected> {
    let h = head(path, 64 * 1024)?;
    if h.is_empty() {
        return Err(ModuleError::new("empty", "the file is empty"));
    }
    if h.starts_with(SQLITE_HEADER) {
        return sqlite_kind(path);
    }
    if h.starts_with(b"PK\x03\x04") || h.starts_with(b"PK\x05\x06") {
        return Ok(super::readers::office::zip_kind(path).unwrap_or(Detected::Zip));
    }
    if h.starts_with(b"%PDF-") {
        return Ok(Detected::Pdf);
    }
    if h.starts_with(&[0x1F, 0x8B]) || h.starts_with(b"BZh") || h.starts_with(&[0xFD, b'7', b'z', b'X', b'Z']) || h.starts_with(b"Rar!") || h.starts_with(b"7z\xBC\xAF") {
        return Err(ModuleError::new("unknown-format", "compressed file of an unsupported kind (use ZIP)"));
    }
    // Binary content (NUL bytes outside UTF-16) is no text module.
    let utf16 = h.starts_with(&[0xFF, 0xFE]) || h.starts_with(&[0xFE, 0xFF]) || utf16_without_bom(&h).is_some();
    if !utf16 && h.iter().take(8192).any(|&b| b == 0) {
        return Err(ModuleError::new("unknown-format", "binary file of an unknown format"));
    }
    let text = decode_text(&h);
    let start = text.trim_start_matches('\u{feff}').trim_start();
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    if start.starts_with('<') {
        // An XML prolog or comments may come before the doctype; fragments start with any tag.
        let html_doctype = start.chars().take(4096).collect::<String>().to_ascii_lowercase().contains("<!doctype html");
        let html_ext = matches!(ext.as_str(), "html" | "htm" | "xhtml");
        return match xml_root(start).as_deref() {
            Some("xmlbible") => Ok(Detected::ZefaniaBible),
            Some("dictionary") => Ok(Detected::ZefaniaDictionary),
            Some("osis") => Ok(Detected::Osis),
            Some("!doctype") if start.contains("<osis") => Ok(Detected::Osis),
            Some("!doctype") if start.contains("<XMLBIBLE") => Ok(Detected::ZefaniaBible),
            Some("!doctype") if html_doctype => Ok(Detected::Html),
            Some(root) if HTML_ROOTS.contains(&root) => Ok(Detected::Html),
            _ if html_ext => Ok(Detected::Html),
            Some(other) => Err(ModuleError::new("unknown-format", format!("XML document <{other}> is no supported module format"))),
            None => Err(ModuleError::new("unknown-format", "unreadable XML")),
        };
    }
    if start.starts_with("\\id ") || start.starts_with("\\usfm") || (start.starts_with('\\') && text.contains("\n\\id ")) {
        return Ok(Detected::Usfm);
    }
    // theWord Bibles need the whole file to count lines.
    let size = std::fs::metadata(path)?.len();
    if size < 64 * 1024 * 1024 {
        let full = decode_text(&super::read_source(path, 64 * 1024 * 1024, "text file")?);
        if let Some((ot, nt)) = theword_lines(&full) {
            return Ok(Detected::TheWordBible { ot, nt });
        }
        if ["md", "markdown"].contains(&ext.as_str()) || looks_like_markdown(&full) {
            return Ok(Detected::Markdown);
        }
    }
    Ok(Detected::Text)
}

fn looks_like_markdown(text: &str) -> bool {
    let mut hits = 0;
    for l in text.lines().take(400) {
        let t = l.trim_start();
        if t.starts_with("# ") || t.starts_with("## ") || t.starts_with("### ") || t.starts_with("- ") || t.starts_with("> ") || t.contains("**") {
            hits += 1;
        }
    }
    hits >= 2 && text.lines().take(400).any(|l| l.trim_start().starts_with('#'))
}
