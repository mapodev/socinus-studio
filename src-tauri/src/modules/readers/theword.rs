//! theWord modules: Bibles (`.ont`/`.ot`/`.nt`, one verse per line in KJV order, a `key=value`
//! block after the verses) and SQLite commentaries/dictionaries (`.cmt.twm`/`.dct.twm`: `config`,
//! `topics`, `content`, `bible_refs`). Verse tags: `<WG…>`/`<WH…>` Strong numbers after the word,
//! `<FI>…<Fi>` added words, `<FR>…<Fr>` words of Jesus, `<RF>…<Rf>` notes, `<TS>…<Ts>` titles,
//! `<CM>` paragraph end, `<CL>` line break. MySword Bibles use the same tags.

use std::collections::HashMap;
use std::io::Read;
use std::path::Path;

use rusqlite::Connection;

use super::count_rows;
use crate::modules::books::KJV_VERSE_COUNTS;
use crate::modules::markup::{collapse, decode_entities, lex, parse_strong, plain_of, Style, Tok, VerseBuilder, VerseOut};
use crate::modules::rich::{html_to_rich, rtf_to_rich, text_to_rich, Block};
use crate::modules::sniff::{columns, decode_text, open_foreign, table_name, TW_OT};
use crate::modules::writer::{CommentaryEntry, DictEntry, Meta, Sink};
use crate::modules::{canon, ModuleError, ModuleKind, Result};

/// Converts one theWord/MySword verse line.
/// The testament argument is unused: theWord tags carry it (`WH` / `WG`).
pub fn verse(raw: &str, _testament: &str) -> VerseOut {
    let mut b = VerseBuilder::new();
    let toks = lex(raw);
    let mut i = 0;
    while i < toks.len() {
        match &toks[i] {
            Tok::Text(s) => b.text(&decode_entities(s)),
            Tok::Tag { name, close, .. } => {
                let n = *name;
                let upper = n.to_ascii_uppercase();
                if !close && (upper.starts_with("WH") || upper.starts_with("WG")) && n[2..].chars().next().is_some_and(|c| c.is_ascii_digit()) {
                    let t = if upper.starts_with("WH") { "OT" } else { "NT" };
                    if let Some((t, num)) = parse_strong(&n[2..], t) {
                        b.strong_prev(&t, num);
                    }
                } else {
                    match n {
                        "FI" => b.open(Style::Italic),
                        "Fi" => b.close(Style::Italic),
                        "FR" => b.open(Style::Red),
                        "Fr" => b.close(Style::Red),
                        "FO" | "FU" | "FB" => b.open(Style::Emph),
                        "Fo" | "Fu" | "Fb" => b.close(Style::Emph),
                        "CM" => b.paragraph(),
                        "CL" | "br" => b.space(),
                        "RF" | "TS" => {
                            let close_name = if n == "RF" { "Rf" } else { "Ts" };
                            let mut j = i + 1;
                            let mut text = String::new();
                            while j < toks.len() {
                                match &toks[j] {
                                    Tok::Tag { name, .. } if *name == close_name => break,
                                    Tok::Text(s) => text.push_str(&decode_entities(s)),
                                    _ => {}
                                }
                                j += 1;
                            }
                            if n == "RF" {
                                b.note(&text);
                            } else {
                                b.heading(&text);
                            }
                            i = j + 1;
                            continue;
                        }
                        "RX" => {}
                        _ => {
                            // `<sup>` verse numbers of MySword and other tags: drop the tag, keep text.
                            if n.eq_ignore_ascii_case("sup") && !close {
                                let mut j = i + 1;
                                while j < toks.len() && !matches!(&toks[j], Tok::Tag { name, close: true, .. } if name.eq_ignore_ascii_case("sup")) {
                                    j += 1;
                                }
                                i = j + 1;
                                continue;
                            }
                        }
                    }
                }
            }
        }
        i += 1;
    }
    b.finish()
}

fn split_config(text: &str) -> (Vec<&str>, HashMap<String, String>) {
    let lines: Vec<&str> = text.lines().collect();
    let mut verses = Vec::new();
    let mut cfg = HashMap::new();
    let n = [crate::modules::sniff::TW_ALL, TW_OT, crate::modules::sniff::TW_NT].into_iter().find(|&n| lines.len() >= n && lines[n..].iter().all(|l| l.trim().is_empty() || l.contains('=') || l.trim_start().starts_with('#'))).unwrap_or(lines.len());
    for (i, l) in lines.iter().enumerate() {
        if i < n {
            verses.push(*l);
        } else if let Some((k, v)) = l.split_once('=') {
            cfg.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }
    (verses, cfg)
}

/// Largest theWord text Bible (a whole Bible with notes is about 10 MB).
const MAX_BIBLE: u64 = 128 * 1024 * 1024;

fn read_text(path: &Path) -> Result<String> {
    Ok(decode_text(&crate::modules::read_source(path, MAX_BIBLE, "theWord Bible")?))
}

pub fn probe_bible(path: &Path) -> Result<Meta> {
    let text = read_text(path)?;
    let (_, cfg) = split_config(&text);
    let get = |k: &str| cfg.get(k).cloned().unwrap_or_default();
    let license = cfg.iter().filter(|(k, _)| k.contains("copyright") || k.contains("license") || k.contains("rights")).map(|(_, v)| plain_of(v)).collect::<Vec<_>>().join("\n");
    Ok(Meta {
        title: get("title"),
        short: get("short.title"),
        lang: get("lang"),
        license,
        description: plain_of(&get("description")).chars().chain(plain_of(&get("about")).chars()).collect(),
        author: get("publisher"),
        ..Meta::default()
    })
}

pub fn read_bible(path: &Path, ot: bool, nt: bool, sink: &mut dyn Sink) -> Result<()> {
    let text = read_text(path)?;
    let (lines, _) = split_config(&text);
    let books: Vec<i64> = (1..=66).filter(|b| (ot && *b <= 39) || (nt && *b >= 40)).collect();
    let total = lines.len() as u64;
    let mut idx = 0usize;
    let mut para_next = false;
    for book in books {
        for (ci, &count) in KJV_VERSE_COUNTS[(book - 1) as usize].iter().enumerate() {
            for v in 1..=count as i64 {
                let Some(line) = lines.get(idx) else {
                    return Err(ModuleError::new("corrupt", "fewer verse lines than the theWord layout needs"));
                };
                idx += 1;
                let mut out = verse(line, canon::testament_of(book));
                // `<CM>` ends a paragraph: the next verse opens a new one.
                if std::mem::take(&mut para_next) && !out.paras.contains(&0) {
                    out.paras.insert(0, 0);
                }
                para_next = line.trim_end().ends_with("<CM>");
                sink.verse(book, ci as i64 + 1, v, out)?;
            }
        }
        sink.progress(idx as u64, total);
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// .cmt.twm / .dct.twm

fn config(c: &Connection) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let Some(t) = table_name(c, "config") else { return out };
    let cols = columns(c, &t);
    if !(cols.contains(&"name".to_string()) && cols.contains(&"value".to_string())) {
        return out;
    }
    if let Ok(mut s) = c.prepare(&format!("SELECT name, value FROM \"{t}\" LIMIT 500")) {
        if let Ok(rows) = s.query_map([], |r| Ok((r.get::<_, Option<String>>(0)?, r.get::<_, Option<String>>(1)?))) {
            for (k, v) in rows.flatten() {
                if let (Some(k), Some(v)) = (k, v) {
                    out.insert(k.to_ascii_lowercase(), v);
                }
            }
        }
    }
    out
}

pub fn probe_module(path: &Path, _kind: ModuleKind) -> Result<Meta> {
    let c = open_foreign(path)?;
    let cfg = config(&c);
    if cfg.get("secure").is_some_and(|v| v.trim() == "1") {
        return Err(ModuleError::new("encrypted", "theWord module is encrypted (secure)"));
    }
    let get = |k: &str| cfg.get(k).cloned().unwrap_or_default();
    let license = cfg.iter().filter(|(k, _)| k.contains("copyright") || k.contains("license") || k.contains("rights")).map(|(_, v)| plain_of(v)).collect::<Vec<_>>().join("\n");
    Ok(Meta {
        title: plain_of(&get("title")),
        short: plain_of(&get("abbrev")).chars().chain(plain_of(&get("short.title")).chars()).take(16).collect(),
        lang: get("lang"),
        license,
        description: plain_of(&get("description")),
        author: plain_of(&get("author")),
        ..Meta::default()
    })
}

/// theWord content: RTF, HTML or plain text, optionally zlib-compressed.
pub fn body_of(data: &[u8]) -> Vec<Block> {
    let bytes: Vec<u8> = if data.first() == Some(&0x78) && data.len() > 2 {
        let mut d = flate2::read::ZlibDecoder::new(data).take(64 * 1024 * 1024);
        let mut out = Vec::new();
        if d.read_to_end(&mut out).is_ok() {
            out
        } else {
            data.to_vec()
        }
    } else {
        data.to_vec()
    };
    let text = decode_text(&bytes);
    let t = text.trim_start();
    if t.starts_with("{\\rtf") || t.contains("\\par") {
        rtf_to_rich(&text)
    } else if t.contains('<') {
        html_to_rich(&text, &|_| None).0
    } else {
        text_to_rich(&text)
    }
}

pub fn read_module(path: &Path, kind: ModuleKind, sink: &mut dyn Sink) -> Result<()> {
    let c = open_foreign(path)?;
    let topics = table_name(&c, "topics").ok_or_else(|| ModuleError::new("corrupt", "topics table missing"))?;
    let content = table_name(&c, "content").ok_or_else(|| ModuleError::new("corrupt", "content table missing"))?;
    let tcols = columns(&c, &topics);
    let ccols = columns(&c, &content);
    if !tcols.contains(&"id".to_string()) || !tcols.contains(&"subject".to_string()) || !ccols.contains(&"topic_id".to_string()) || !ccols.contains(&"data".to_string()) {
        return Err(ModuleError::new("corrupt", "theWord tables without the expected columns"));
    }
    let total = count_rows(&c, &topics);
    // `data2` holds the zlib-compressed text when `data` is empty.
    let data2 = if ccols.contains(&"data2".to_string()) { "data2" } else { "NULL" };
    let mut text_of = c.prepare(&format!("SELECT data, {data2} FROM \"{content}\" WHERE topic_id = ?1"))?;
    let mut fetch = |id: i64| -> Vec<Block> {
        let data: Option<Vec<u8>> = text_of
            .query_row([id], |r| {
                let bytes = |i: usize| -> rusqlite::Result<Option<Vec<u8>>> {
                    Ok(match r.get_ref(i)? {
                        rusqlite::types::ValueRef::Text(t) | rusqlite::types::ValueRef::Blob(t) if !t.is_empty() => Some(t.to_vec()),
                        _ => None,
                    })
                };
                Ok(bytes(0)?.or(bytes(1)?))
            })
            .ok()
            .flatten();
        data.map(|d| body_of(&d)).unwrap_or_default()
    };
    if kind == ModuleKind::Commentary {
        let refs = table_name(&c, "bible_refs").ok_or_else(|| ModuleError::new("corrupt", "bible_refs missing"))?;
        let rcols = columns(&c, &refs);
        let has = |n: &str| rcols.iter().any(|x| x == n);
        if !(has("topic_id") && has("bi") && has("ci")) {
            return Err(ModuleError::new("corrupt", "bible_refs without the expected columns"));
        }
        let fv = if has("fvi") { "fvi" } else if has("vi") { "vi" } else { "0" };
        let tv = if has("tvi") { "tvi" } else { fv };
        let tc = if has("tci") { "tci" } else { "ci" };
        let mut stmt = c.prepare(&format!("SELECT topic_id, bi, ci, {fv}, {tc}, {tv} FROM \"{refs}\" ORDER BY bi, ci, {fv}"))?;
        let rows: Vec<(i64, i64, i64, i64, i64, i64)> = stmt
            .query_map([], |r| {
                let g = |i: usize| r.get::<_, Option<i64>>(i).map(|v| v.unwrap_or(0));
                Ok((g(0)?, g(1)?, g(2)?, g(3)?, g(4)?, g(5)?))
            })?
            .collect::<std::result::Result<_, _>>()?;
        let n = rows.len() as u64;
        for (k, (topic, bi, ci, fv, tc, tv)) in rows.into_iter().enumerate() {
            if !(1..=66).contains(&bi) {
                sink.skip(1);
                continue;
            }
            let body = fetch(topic);
            sink.commentary(CommentaryEntry { book: bi, chapter_from: ci, verse_from: fv, chapter_to: tc.max(ci), verse_to: tv, marker: None, body })?;
            if k % 500 == 0 {
                sink.progress(k as u64, n);
            }
        }
    } else {
        let mut stmt = c.prepare(&format!("SELECT id, subject FROM \"{topics}\" ORDER BY id"))?;
        let rows: Vec<(i64, String)> = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?.unwrap_or_default())))?.collect::<std::result::Result<_, _>>()?;
        for (k, (id, subject)) in rows.into_iter().enumerate() {
            let body = fetch(id);
            sink.dict(DictEntry { topic: collapse(&plain_of(&subject)), lemma: None, translit: None, body })?;
            if k % 1000 == 0 {
                sink.progress(k as u64, total);
            }
        }
    }
    Ok(())
}
