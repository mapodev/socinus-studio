//! e-Sword modules (SQLite with RTF fragments): Bibles (`.bblx`, table `Bible`), commentaries
//! (`.cmtx`: `VerseCommentary`/`ChapterCommentary`/`BookCommentary`, older `Verses`/`Chapters`/
//! `Books`), dictionaries (`.dctx`, `Dictionary`; MySword `.dct.mybible`: `word`/`data` in HTML)
//! and topic notes (`.topx`, `Topics`, imported as a personal book). MySword Bibles share the
//! `Details`/`Bible` layout with GBF-like tags.
//!
//! Strong numbers in e-Sword Bible text are superscript codes after the word (`H7225`, `G3056`);
//! every whole token of that shape is taken as the number of the word before it.

use std::path::Path;

use rusqlite::Connection;

use super::{bible_link, count_rows};
use crate::modules::markup::{plain_of, Style, VerseBuilder, VerseOut};
use crate::modules::rich::{html_to_rich, rtf_walk, rtf_to_rich, text_to_rich, Block, Link, RtfEvent};
use crate::modules::sniff::{columns, open_foreign, table_name};
use crate::modules::writer::{strong_topic, CommentaryEntry, DictEntry, Meta, SectionEntry, Sink};
use crate::modules::{canon, ModuleError, ModuleKind, Result};

fn details(c: &Connection) -> std::collections::HashMap<String, String> {
    let mut out = std::collections::HashMap::new();
    let Some(t) = table_name(c, "details") else { return out };
    let cols = columns(c, &t);
    if cols.is_empty() {
        return out;
    }
    let list = cols.iter().map(|c| format!("\"{}\"", c.replace('"', ""))).collect::<Vec<_>>().join(", ");
    if let Ok(mut s) = c.prepare(&format!("SELECT {list} FROM \"{t}\" LIMIT 1")) {
        let _ = s.query_row([], |r| {
            for (i, col) in cols.iter().enumerate() {
                let v = match r.get_ref(i)? {
                    rusqlite::types::ValueRef::Text(t) => String::from_utf8_lossy(t).into_owned(),
                    rusqlite::types::ValueRef::Integer(n) => n.to_string(),
                    _ => String::new(),
                };
                out.insert(col.clone(), v.chars().take(65_536).collect());
            }
            Ok(())
        });
    }
    out
}

/// Converts e-Sword rich text (RTF, sometimes HTML or plain) to blocks.
pub fn body_of(text: &str) -> Vec<Block> {
    let t = text.trim_start();
    if t.starts_with("{\\rtf") || t.contains("\\par") || t.contains("\\b ") || t.contains("\\i ") || t.contains("{\\") {
        rtf_to_rich(text)
    } else if t.contains('<') {
        html_to_rich(text, &|_| None).0
    } else {
        text_to_rich(text)
    }
}

fn plain_rtf(text: &str) -> String {
    plain_of(&crate::modules::rich::plain(&body_of(text)))
}

pub fn probe(path: &Path, _kind: ModuleKind) -> Result<Meta> {
    let c = open_foreign(path)?;
    let d = details(&c);
    let get = |k: &str| d.get(k).cloned().unwrap_or_default();
    let title = if get("title").is_empty() { get("description") } else { get("title") };
    let comments = plain_rtf(&get("comments"));
    Ok(Meta {
        title: plain_rtf(&title),
        short: plain_of(&get("abbreviation")),
        lang: get("language"),
        license: comments.clone(),
        description: comments,
        author: plain_of(&get("author")),
        ..Meta::default()
    })
}

pub fn read(path: &Path, kind: ModuleKind, sink: &mut dyn Sink) -> Result<()> {
    let c = open_foreign(path)?;
    match kind {
        ModuleKind::Bible => read_bible(&c, sink),
        ModuleKind::Commentary => read_commentary(&c, sink),
        ModuleKind::Dictionary => read_dictionary(&c, sink),
        ModuleKind::Book => read_topics(&c, sink),
        _ => Err(ModuleError::new("unsupported", "e-Sword module type")),
    }
}

fn is_strong_token(w: &str) -> bool {
    let mut ch = w.chars();
    matches!(ch.next(), Some('H' | 'G')) && {
        let rest: String = ch.collect();
        let digits = rest.chars().take_while(|c| c.is_ascii_digit()).count();
        (1..=5).contains(&digits) && rest.len() - digits <= 1
    }
}

/// e-Sword verse: RTF with italics (added words) and superscript Strong codes.
pub fn verse(raw: &str, testament: &str) -> VerseOut {
    if raw.contains("<W") || raw.contains("<FI>") || raw.contains("<FR>") || raw.contains("<CM>") {
        return super::theword::verse(raw, testament);
    }
    let mut b = VerseBuilder::new();
    let mut italic = false;
    rtf_walk(raw, &mut |ev| match ev {
        RtfEvent::Text(t) => {
            // Split into words and Strong codes.
            let mut buf = String::new();
            for part in t.split_inclusive(char::is_whitespace) {
                let w = part.trim();
                if is_strong_token(w) {
                    if !buf.is_empty() {
                        b.text(&buf);
                        buf.clear();
                    }
                    if let Some((t, n)) = crate::modules::markup::parse_strong(w, testament) {
                        b.strong_prev(&t, n);
                    }
                    b.space();
                } else {
                    buf.push_str(part);
                }
            }
            if !buf.is_empty() {
                b.text(&buf);
            }
        }
        RtfEvent::Italic(on) => {
            if on && !italic {
                b.open(Style::Italic);
            } else if !on && italic {
                b.close(Style::Italic);
            }
            italic = on;
        }
        RtfEvent::GroupEnd(f) => {
            if italic && !f.i {
                b.close(Style::Italic);
                italic = false;
            } else if !italic && f.i {
                b.open(Style::Italic);
                italic = true;
            }
        }
        RtfEvent::Par => b.paragraph(),
        _ => {}
    });
    b.finish()
}

fn read_bible(c: &Connection, sink: &mut dyn Sink) -> Result<()> {
    let t = table_name(c, "bible").ok_or_else(|| ModuleError::new("corrupt", "Bible table missing"))?;
    let cols = columns(c, &t);
    for need in ["book", "chapter", "verse", "scripture"] {
        if !cols.iter().any(|x| x == need) {
            return Err(ModuleError::new("corrupt", format!("Bible.{need} missing")));
        }
    }
    let total = count_rows(c, &t);
    let mut stmt = c.prepare(&format!("SELECT Book, Chapter, Verse, Scripture FROM \"{t}\" ORDER BY Book, Chapter, Verse"))?;
    let mut rows = stmt.query([])?;
    let mut done = 0u64;
    while let Some(r) = rows.next()? {
        done += 1;
        if done % 2000 == 0 {
            sink.progress(done, total);
        }
        let g = |i: usize| r.get::<_, Option<i64>>(i).ok().flatten();
        let (Some(book), Some(ch), Some(v)) = (g(0), g(1), g(2)) else {
            sink.skip(1);
            continue;
        };
        if !(1..=66).contains(&book) {
            sink.skip(1);
            continue;
        }
        let text: String = r.get::<_, Option<String>>(3).ok().flatten().unwrap_or_default();
        sink.verse(book, ch, v, verse(&text, canon::testament_of(book)))?;
    }
    Ok(())
}

fn read_commentary(c: &Connection, sink: &mut dyn Sink) -> Result<()> {
    let mut any = false;
    // (table, chapter-begin, verse-begin, chapter-end, verse-end) column sets of both generations.
    let layouts: [(&str, &[&str]); 6] = [
        ("versecommentary", &["book", "chapterbegin", "versebegin", "chapterend", "verseend", "comments"]),
        ("verses", &["book", "chapterbegin", "versebegin", "chapterend", "verseend", "comments"]),
        ("chaptercommentary", &["book", "chapter", "comments"]),
        ("chapters", &["book", "chapter", "comments"]),
        ("bookcommentary", &["book", "comments"]),
        ("books", &["book", "comments"]),
    ];
    for (table, cols_needed) in layouts {
        let Some(t) = table_name(c, table) else { continue };
        let cols = columns(c, &t);
        if !cols_needed.iter().all(|n| cols.iter().any(|x| x == n)) {
            continue;
        }
        any = true;
        let sql = match cols_needed.len() {
            6 => format!("SELECT Book, ChapterBegin, VerseBegin, ChapterEnd, VerseEnd, Comments FROM \"{t}\""),
            3 => format!("SELECT Book, Chapter, 0, Chapter, 0, Comments FROM \"{t}\""),
            _ => format!("SELECT Book, 0, 0, 0, 0, Comments FROM \"{t}\""),
        };
        let total = count_rows(c, &t);
        let mut stmt = c.prepare(&sql)?;
        let mut rows = stmt.query([])?;
        let mut done = 0u64;
        while let Some(r) = rows.next()? {
            done += 1;
            if done % 500 == 0 {
                sink.progress(done, total);
            }
            let g = |i: usize| r.get::<_, Option<i64>>(i).ok().flatten().unwrap_or(0);
            let book = g(0);
            if !(1..=66).contains(&book) {
                sink.skip(1);
                continue;
            }
            let text: String = r.get::<_, Option<String>>(5).ok().flatten().unwrap_or_default();
            sink.commentary(CommentaryEntry { book, chapter_from: g(1), verse_from: g(2), chapter_to: g(3), verse_to: g(4), marker: None, body: body_of(&text) })?;
        }
    }
    if !any {
        return Err(ModuleError::new("corrupt", "no commentary table"));
    }
    Ok(())
}

fn read_dictionary(c: &Connection, sink: &mut dyn Sink) -> Result<()> {
    let t = table_name(c, "dictionary").ok_or_else(|| ModuleError::new("corrupt", "Dictionary table missing"))?;
    let cols = columns(c, &t);
    let has = |n: &str| cols.iter().any(|x| x == n);
    // e-Sword: `Topic, Definition` (RTF); MySword `.dct.mybible`: `word, data` (HTML).
    let (topic, def, mysword) = if has("topic") && has("definition") {
        ("Topic", "Definition", false)
    } else if has("word") && has("data") {
        ("word", "data", true)
    } else {
        return Err(ModuleError::new("corrupt", "Dictionary columns missing"));
    };
    let total = count_rows(c, &t);
    let mut stmt = c.prepare(&format!("SELECT CAST({topic} AS TEXT), CAST({def} AS TEXT) FROM \"{t}\""))?;
    let mut rows = stmt.query([])?;
    let mut done = 0u64;
    while let Some(r) = rows.next()? {
        done += 1;
        if done % 1000 == 0 {
            sink.progress(done, total);
        }
        let topic: String = r.get::<_, Option<String>>(0).ok().flatten().unwrap_or_default();
        let def: String = r.get::<_, Option<String>>(1).ok().flatten().unwrap_or_default();
        let body = if mysword && !def.trim_start().starts_with("{\\rtf") { html_to_rich(&def, &mysword_link).0 } else { body_of(&def) };
        sink.dict(DictEntry { topic: plain_of(&topic), lemma: None, translit: None, body })?;
    }
    Ok(())
}

/// MySword links: `#b43.3.16` (Bible, books 1–66), `#sG25` (Strong), `#dH430` (dictionary
/// topic; linked only when it is a Strong number).
pub(crate) fn mysword_link(href: &str) -> Option<Link> {
    let h = href.trim();
    if h.starts_with("#b") {
        return bible_link(h, |n| (1..=66).contains(&n).then_some(n));
    }
    let topic = h.strip_prefix("#s").or_else(|| h.strip_prefix("#d"))?;
    strong_topic(topic).map(|(t, n)| Link::Strong(format!("{}{n}", if t == "OT" { 'H' } else { 'G' })))
}

fn read_topics(c: &Connection, sink: &mut dyn Sink) -> Result<()> {
    let t = table_name(c, "topics").ok_or_else(|| ModuleError::new("corrupt", "Topics table missing"))?;
    let cols = columns(c, &t);
    if !(cols.iter().any(|x| x == "title") && cols.iter().any(|x| x == "notes")) {
        return Err(ModuleError::new("corrupt", "Topics columns missing"));
    }
    let mut stmt = c.prepare(&format!("SELECT Title, Notes FROM \"{t}\" ORDER BY rowid"))?;
    let rows: Vec<(String, String)> = stmt.query_map([], |r| Ok((r.get::<_, Option<String>>(0)?.unwrap_or_default(), r.get::<_, Option<String>>(1)?.unwrap_or_default())))?.collect::<std::result::Result<_, _>>()?;
    for (title, notes) in rows {
        let title = plain_of(&title);
        let id = sink.section(SectionEntry { level: 1, title: title.clone(), anchor: None, page: None, body: body_of(&notes) })?;
        sink.toc(1, &title, id, None);
    }
    Ok(())
}
