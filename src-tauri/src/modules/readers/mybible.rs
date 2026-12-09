//! MyBible modules (SQLite): Bibles (`verses`), commentaries (`commentaries`), dictionaries and
//! lexicons (`dictionary`, or only word forms in `words`), cross references (`cross_references`)
//! and devotionals (`devotions`), each with an `info` table. Spec rev. 2025-06-15 plus the
//! deviations real modules show (NULL texts, missing columns, NUMERIC columns, old book numbers,
//! unbalanced tags).

use std::collections::HashMap;
use std::path::Path;

use rusqlite::{Connection, OptionalExtension};

use super::{bible_link, count_rows};
use crate::modules::canon;
use crate::modules::markup::{self, plain_of};
use crate::modules::rich::{html_to_rich, text_to_rich, Link};
use crate::modules::sniff::{columns, open_foreign, table_name};
use crate::modules::writer::{CommentaryEntry, DevotionEntry, DictEntry, Meta, Sink, XrefEntry};
use crate::modules::{ModuleError, ModuleKind, Result};

fn info(c: &Connection) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let Some(t) = table_name(c, "info") else { return out };
    let cols = columns(c, &t);
    if !cols.contains(&"name".to_string()) || !cols.contains(&"value".to_string()) {
        return out;
    }
    if let Ok(mut stmt) = c.prepare(&format!("SELECT name, value FROM \"{t}\" LIMIT 500")) {
        if let Ok(rows) = stmt.query_map([], |r| Ok((r.get::<_, Option<String>>(0)?, r.get::<_, Option<String>>(1)?))) {
            for (k, v) in rows.flatten() {
                if let (Some(k), Some(v)) = (k, v) {
                    out.insert(k.to_ascii_lowercase(), v.chars().take(65_536).collect());
                }
            }
        }
    }
    out
}

fn truthy(v: Option<&String>) -> bool {
    v.is_some_and(|s| matches!(s.trim().to_ascii_lowercase().as_str(), "true" | "1" | "yes"))
}

pub fn probe(path: &Path, _kind: ModuleKind) -> Result<Meta> {
    let c = open_foreign(path)?;
    let i = info(&c);
    let get = |k: &str| i.get(k).cloned().unwrap_or_default();
    let mut license = plain_of(&get("detailed_info"));
    if license.is_empty() {
        license = plain_of(&get("origin"));
    }
    Ok(Meta {
        title: plain_of(&get("description")),
        lang: get("language"),
        license,
        description: plain_of(&get("detailed_info")),
        author: plain_of(&get("origin")),
        lxx_hint: truthy(i.get("russian_numbering")),
        ..Meta::default()
    })
}

pub fn read(path: &Path, kind: ModuleKind, sink: &mut dyn Sink) -> Result<()> {
    let c = open_foreign(path)?;
    match kind {
        ModuleKind::Bible => read_bible(&c, sink),
        ModuleKind::Commentary => read_commentary(&c, sink),
        ModuleKind::Dictionary => read_dictionary(&c, sink),
        ModuleKind::Crossrefs => read_crossrefs(&c, sink),
        ModuleKind::Devotions => read_devotions(&c, sink),
        ModuleKind::Book => Err(ModuleError::new("unsupported", "MyBible book")),
    }
}

fn need(c: &Connection, table: &str, cols: &[&str]) -> Result<String> {
    let t = table_name(c, table).ok_or_else(|| ModuleError::new("corrupt", format!("table {table} missing")))?;
    let have = columns(c, &t);
    for col in cols {
        if !have.iter().any(|h| h == col) {
            return Err(ModuleError::new("corrupt", format!("column {table}.{col} missing")));
        }
    }
    Ok(t)
}

fn read_bible(c: &Connection, sink: &mut dyn Sink) -> Result<()> {
    let i = info(c);
    let prefix = i.get("strong_numbers_prefix").map(|s| s.trim().to_ascii_uppercase());
    // Book names in the module's language.
    for table in ["books_all", "books"] {
        let Some(t) = table_name(c, table) else { continue };
        let cols = columns(c, &t);
        if !(cols.contains(&"book_number".into()) && cols.contains(&"long_name".into())) {
            continue;
        }
        let short = if cols.contains(&"short_name".into()) { "short_name" } else { "long_name" };
        let mut stmt = c.prepare(&format!("SELECT book_number, long_name, {short} FROM \"{t}\""))?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, Option<i64>>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, Option<String>>(2)?)))?;
        for (n, long, short) in rows.flatten() {
            if let (Some(n), Some(long)) = (n, long) {
                if let Some(book) = canon::mybible_book(n) {
                    sink.book_name(book, &plain_of(&long), &plain_of(&short.unwrap_or_default()));
                }
            }
        }
        break;
    }
    let t = need(c, "verses", &["book_number", "chapter", "verse", "text"])?;
    let total = count_rows(c, &t);
    let mut stmt = c.prepare(&format!("SELECT book_number, chapter, verse, text FROM \"{t}\" ORDER BY book_number, chapter, verse"))?;
    let mut rows = stmt.query([])?;
    let mut done = 0u64;
    let mut unknown_books = 0i64;
    while let Some(r) = rows.next()? {
        done += 1;
        if done % 2000 == 0 {
            sink.progress(done, total);
        }
        let (Some(n), Some(ch), Some(v)) = (r.get::<_, Option<i64>>(0).ok().flatten(), r.get::<_, Option<f64>>(1).ok().flatten(), r.get::<_, Option<f64>>(2).ok().flatten()) else {
            sink.skip(1);
            continue;
        };
        let Some(book) = canon::mybible_book(n) else {
            unknown_books += 1;
            continue;
        };
        if ch.fract() != 0.0 || v.fract() != 0.0 {
            sink.skip(1);
            continue;
        }
        let text: String = r.get::<_, Option<String>>(3).ok().flatten().unwrap_or_default();
        let testament = match prefix.as_deref() {
            Some("H") => "OT",
            Some("G") => "NT",
            _ => canon::testament_of(book),
        };
        let out = markup::mybible_verse(&text, testament);
        sink.verse(book, ch as i64, v as i64, out)?;
    }
    sink.skip(unknown_books);
    Ok(())
}

fn link(href: &str) -> Option<Link> {
    bible_link(href, canon::mybible_book)
}

fn read_commentary(c: &Connection, sink: &mut dyn Sink) -> Result<()> {
    let t = need(c, "commentaries", &["book_number", "chapter_number_from", "verse_number_from", "text"])?;
    let cols = columns(c, &t);
    let has = |n: &str| cols.iter().any(|x| x == n);
    let ct = if has("chapter_number_to") { "chapter_number_to" } else { "chapter_number_from" };
    let vt = if has("verse_number_to") { "verse_number_to" } else { "verse_number_from" };
    let marker = if has("marker") { "marker" } else { "NULL" };
    let total = count_rows(c, &t);
    let mut stmt = c.prepare(&format!(
        "SELECT book_number, chapter_number_from, verse_number_from, {ct}, {vt}, {marker}, text FROM \"{t}\" ORDER BY book_number, chapter_number_from, verse_number_from"
    ))?;
    let mut rows = stmt.query([])?;
    let mut done = 0u64;
    while let Some(r) = rows.next()? {
        done += 1;
        if done % 500 == 0 {
            sink.progress(done, total);
        }
        let n: Option<i64> = r.get(0).ok().flatten();
        let Some(book) = n.and_then(canon::mybible_book) else {
            sink.skip(1);
            continue;
        };
        let num = |i: usize| r.get::<_, Option<i64>>(i).ok().flatten().unwrap_or(0);
        let text: String = r.get::<_, Option<String>>(6).ok().flatten().unwrap_or_default();
        let (body, truncated) = html_to_rich(&text, &link);
        if truncated {
            sink.truncated();
        }
        sink.commentary(CommentaryEntry {
            book,
            chapter_from: num(1),
            verse_from: num(2),
            chapter_to: num(3),
            verse_to: num(4),
            marker: r.get::<_, Option<String>>(5).ok().flatten(),
            body,
        })?;
    }
    Ok(())
}

fn read_dictionary(c: &Connection, sink: &mut dyn Sink) -> Result<()> {
    if table_name(c, "dictionary").is_none() && table_name(c, "words").is_some() {
        return read_word_forms(c, sink);
    }
    let t = need(c, "dictionary", &["topic", "definition"])?;
    let cols = columns(c, &t);
    let lemma = if cols.iter().any(|x| x == "lexeme") { "CAST(lexeme AS TEXT)".to_string() } else { "NULL".to_string() };
    // Localised lexicons name it `transliterationPL` and the like.
    let translit = ["transliteration".to_string()]
        .into_iter()
        .chain(cols.iter().filter(|x| x.starts_with("transliteration")).cloned())
        .find(|x| cols.contains(x))
        .map(|x| format!("CAST(\"{}\" AS TEXT)", x.replace('"', "")))
        .unwrap_or_else(|| "NULL".to_string());
    let total = count_rows(c, &t);
    // CAST: columns declared NUMERIC return digit-only texts as numbers.
    let mut stmt = c.prepare(&format!("SELECT CAST(topic AS TEXT), CAST(definition AS TEXT), {lemma}, {translit} FROM \"{t}\""))?;
    let mut rows = stmt.query([])?;
    let mut done = 0u64;
    while let Some(r) = rows.next()? {
        done += 1;
        if done % 1000 == 0 {
            sink.progress(done, total);
        }
        let topic: String = r.get::<_, Option<String>>(0).ok().flatten().unwrap_or_default();
        let def: String = r.get::<_, Option<String>>(1).ok().flatten().unwrap_or_default();
        let (body, truncated) = html_to_rich(&def, &link);
        if truncated {
            sink.truncated();
        }
        sink.dict(DictEntry {
            topic: plain_of(&topic),
            lemma: r.get::<_, Option<String>>(2).ok().flatten().map(|s| plain_of(&s)).filter(|s| !s.is_empty()),
            translit: r.get::<_, Option<String>>(3).ok().flatten().map(|s| plain_of(&s)).filter(|s| !s.is_empty()),
            body,
        })?;
    }
    Ok(())
}

/// Most forms kept per word (real files list up to ~40).
const MAX_FORMS: usize = 200;

/// MyBible word-forms dictionary (`info.is_word_forms`): no articles, only `words(standard_form,
/// variation)` — one row per form, or (as published) the forms of a word joined with `|`. Every
/// base word becomes an entry listing its forms, so the search finds it from any form.
fn read_word_forms(c: &Connection, sink: &mut dyn Sink) -> Result<()> {
    let t = need(c, "words", &["standard_form", "variation"])?;
    let total = count_rows(c, &t);
    let mut stmt = c.prepare(&format!("SELECT CAST(standard_form AS TEXT), CAST(variation AS TEXT) FROM \"{t}\" ORDER BY standard_form"))?;
    let mut rows = stmt.query([])?;
    let mut current: Option<(String, Vec<String>)> = None;
    let flush = |entry: Option<(String, Vec<String>)>, sink: &mut dyn Sink| -> Result<()> {
        let Some((topic, forms)) = entry else { return Ok(()) };
        sink.dict(DictEntry { topic, lemma: None, translit: None, body: text_to_rich(&forms.join(", ")) })
    };
    let mut done = 0u64;
    while let Some(r) = rows.next()? {
        done += 1;
        if done % 2000 == 0 {
            sink.progress(done, total);
        }
        let base = plain_of(&r.get::<_, Option<String>>(0).ok().flatten().unwrap_or_default());
        let variation = r.get::<_, Option<String>>(1).ok().flatten().unwrap_or_default();
        if base.is_empty() {
            sink.skip(1);
            continue;
        }
        if current.as_ref().is_none_or(|(b, _)| *b != base) {
            flush(current.take(), sink)?;
            current = Some((base, Vec::new()));
        }
        let Some((_, forms)) = current.as_mut() else { continue };
        for form in variation.split('|').map(plain_of).filter(|f| !f.is_empty()) {
            if forms.len() < MAX_FORMS && !forms.contains(&form) {
                forms.push(form);
            }
        }
    }
    flush(current, sink)
}

fn read_crossrefs(c: &Connection, sink: &mut dyn Sink) -> Result<()> {
    let t = need(c, "cross_references", &["book", "chapter", "verse", "book_to", "chapter_to", "verse_to_start"])?;
    let cols = columns(c, &t);
    let has = |n: &str| cols.iter().any(|x| x == n);
    let verse_end = if has("verse_end") { "verse_end" } else { "verse" };
    let to_end = if has("verse_to_end") { "verse_to_end" } else { "verse_to_start" };
    let votes = if has("votes") { "votes" } else { "0" };
    let total = count_rows(c, &t);
    let mut stmt = c.prepare(&format!("SELECT book, chapter, verse, {verse_end}, book_to, chapter_to, verse_to_start, {to_end}, {votes} FROM \"{t}\""))?;
    let mut rows = stmt.query([])?;
    let mut done = 0u64;
    while let Some(r) = rows.next()? {
        done += 1;
        if done % 5000 == 0 {
            sink.progress(done, total);
        }
        let n = |i: usize| r.get::<_, Option<i64>>(i).ok().flatten().unwrap_or(0);
        let (Some(b1), Some(b2)) = (canon::mybible_book(n(0)), canon::mybible_book(n(4))) else {
            sink.skip(1);
            continue;
        };
        let from = canon::canon_id(b1, n(1), n(2));
        let from_to = canon::canon_id(b1, n(1), n(3).max(n(2)));
        let target_from = canon::canon_id(b2, n(5), n(6));
        let target_to = canon::canon_id(b2, n(5), n(7).max(n(6)));
        sink.xref(XrefEntry { from, from_to, target_from, target_to, votes: n(8) })?;
    }
    Ok(())
}

fn read_devotions(c: &Connection, sink: &mut dyn Sink) -> Result<()> {
    let t = need(c, "devotions", &["day", "devotion"])?;
    let mut stmt = c.prepare(&format!("SELECT day, devotion FROM \"{t}\" ORDER BY day"))?;
    let mut rows = stmt.query([])?;
    while let Some(r) = rows.next()? {
        let day: i64 = r.get::<_, Option<i64>>(0).ok().flatten().unwrap_or(0);
        let text: String = r.get::<_, Option<String>>(1).ok().flatten().unwrap_or_default();
        let (body, _) = html_to_rich(&text, &link);
        // Title: first heading or first line.
        let title = body.iter().find(|b| b.k.starts_with('h')).or(body.first()).map(|b| b.s.iter().map(|s| s.t.as_str()).collect::<String>()).unwrap_or_default();
        sink.devotion(DevotionEntry { day, title: title.chars().take(120).collect(), body })?;
    }
    Ok(())
}

/// `info.description` of a MyBible file (used in tests and diagnostics).
pub fn description(c: &Connection) -> Option<String> {
    let t = table_name(c, "info")?;
    c.query_row(&format!("SELECT value FROM \"{t}\" WHERE name = 'description'"), [], |r| r.get(0)).optional().ok().flatten()
}
