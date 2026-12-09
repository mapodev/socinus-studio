//! Reverse index of Bible references in imported books: which passages a book cites, so the
//! Cross-references/Context panel can show "Cited in your imported books" for a verse (F18).
//!
//! Detection is [`super::reflink`] (the reference auditor's scanner, DE/EN/PL/LA): it marks every
//! reference in the section bodies as a link span (`r` = KJV canon range). This module only reads
//! those spans and keeps one row per reference in the module file's `ref_index` table: range,
//! section, block, label and the reference's position in the block. The context snippet is cut
//! from the section body at query time, so the table stays small.
//!
//! API (shared with personal books, F13):
//! - [`DDL`] creates the table (an additive table; module files keep format 1).
//! - [`index_book`] links the references of a book module and rebuilds its index inside the
//!   caller's transaction (or autocommit); returns the number of indexed references.
//! - [`index_book_in_batches`] does the same in short transactions of its own, cancellable between
//!   sections (the background indexer uses it on modules that are open for reading).
//! - [`build`] / [`build_until`] rebuild the index from links that are already in the bodies.
//! - [`cited_in`] lists, over all enabled book modules, the passages citing a verse (bounded).
//!
//! When a book has more than [`MAX_ROWS`] references, the first ones are kept and
//! `meta.refs_truncated` is `1`.

use std::collections::hash_map::Entry;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use super::canon::RefEdition;
use super::query::ModuleRef;
use super::rich::Block;
use super::{ModuleError, ModuleKind, ModuleStore, Result};

/// Table of the references in a book module (one row per linked reference; `pos`/`len` = byte
/// range of the reference in the block's text).
pub const DDL: &str = "
CREATE TABLE IF NOT EXISTS ref_index (
  canon_from INTEGER NOT NULL,
  canon_to   INTEGER NOT NULL,
  section_id INTEGER NOT NULL,
  block      INTEGER NOT NULL,
  label      TEXT NOT NULL,
  pos        INTEGER NOT NULL,
  len        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ref_index_canon ON ref_index(canon_from, canon_to);
";

/// Characters of context around a reference in a snippet.
const SNIPPET_CHARS: usize = 220;
/// Most rows one module keeps (a long commentary-like book has a few ten thousand).
pub const MAX_ROWS: i64 = 200_000;
/// Sections linked per transaction in [`index_book_in_batches`] (short commits: readers of the
/// module wait at most for one batch).
const BATCH: usize = 40;

fn cancelled() -> ModuleError {
    ModuleError::new("cancelled", "indexing cancelled")
}

/// Excerpt of `text` around the byte range `start..end`, at most [`SNIPPET_CHARS`] characters,
/// whitespace collapsed.
pub fn snippet_around(text: &str, start: usize, end: usize) -> String {
    let chars: Vec<(usize, char)> = text.char_indices().collect();
    let at = chars.iter().position(|(b, _)| *b >= start).unwrap_or(chars.len());
    let to = chars.iter().position(|(b, _)| *b >= end).unwrap_or(chars.len()).max(at);
    let len = to - at;
    let room = SNIPPET_CHARS.saturating_sub(len);
    let mut from = at.saturating_sub(room / 3);
    let until = (to + room - (at - from)).min(chars.len());
    if until == chars.len() {
        from = until.saturating_sub(SNIPPET_CHARS).min(from);
    }
    let mut s: String = chars[from..until].iter().map(|(_, c)| *c).collect();
    s = normalize_space(&s);
    if from > 0 {
        s.insert(0, '…');
    }
    if until < chars.len() {
        s.push('…');
    }
    s
}

/// Whitespace runs (including no-break spaces and line breaks) become one space; trimmed.
pub fn normalize_space(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// References of one block: (range, label as written, byte start, byte end); neighbouring
/// spans with the same range (a reference cut by formatting) form one reference.
pub fn block_refs(block: &Block) -> Vec<([i64; 2], String, usize, usize)> {
    let mut out: Vec<([i64; 2], String, usize, usize)> = Vec::new();
    let mut at = 0;
    let mut prev_linked = false;
    for s in &block.s {
        let end = at + s.t.len();
        match s.r {
            Some(r) => {
                match out.last_mut() {
                    Some(last) if prev_linked && last.0 == r && last.3 == at => {
                        last.1.push_str(&s.t);
                        last.3 = end;
                    }
                    _ => out.push((r, s.t.clone(), at, end)),
                }
                prev_linked = true;
            }
            None => prev_linked = false,
        }
        at = end;
    }
    out
}

/// Rebuilds `ref_index` from the linked references in the section bodies; returns the row count.
pub fn build(conn: &Connection) -> Result<i64> {
    build_until(conn, &AtomicBool::new(false))
}

/// [`build`] that stops with the error code `cancelled` once `cancel` is set (checked per
/// section). Run it inside a transaction so a cancelled build leaves the old index.
pub fn build_until(conn: &Connection, cancel: &AtomicBool) -> Result<i64> {
    conn.execute_batch(DDL)?;
    conn.execute("DELETE FROM ref_index", [])?;
    let ids: Vec<i64> = {
        let mut stmt = conn.prepare("SELECT id FROM section ORDER BY ordinal")?;
        let rows = stmt.query_map([], |r| r.get(0))?;
        rows.collect::<std::result::Result<_, _>>()?
    };
    let mut body_of = conn.prepare("SELECT body FROM section WHERE id = ?1")?;
    let mut ins = conn.prepare("INSERT INTO ref_index (canon_from, canon_to, section_id, block, label, pos, len) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)")?;
    let mut n = 0i64;
    let mut truncated = false;
    'all: for id in ids {
        if cancel.load(Ordering::Relaxed) {
            return Err(cancelled());
        }
        let body: String = body_of.query_row([id], |r| r.get(0))?;
        if !body.contains("\"r\":") {
            continue;
        }
        let Ok(blocks) = serde_json::from_str::<Vec<Block>>(&body) else { continue };
        for (bi, b) in blocks.iter().enumerate() {
            for (r, label, start, end) in block_refs(b) {
                if n >= MAX_ROWS {
                    truncated = true;
                    break 'all;
                }
                let label: String = normalize_space(&label).chars().take(80).collect();
                ins.execute(params![r[0], r[1].max(r[0]), id, bi as i64, label, start as i64, (end - start) as i64])?;
                n += 1;
            }
        }
    }
    if truncated {
        conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('refs_truncated', '1')", [])?;
    } else {
        conn.execute("DELETE FROM meta WHERE key = 'refs_truncated'", [])?;
    }
    Ok(n)
}

/// Links the references of a book module ([`super::reflink::link_book`]) and rebuilds its
/// index. Returns the number of indexed references.
pub fn index_book(conn: &Connection, refs: &[RefEdition]) -> Result<i64> {
    super::reflink::link_book(conn, refs)?;
    build(conn)
}

/// Result of [`index_book_in_batches`].
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BookIndex {
    /// Rows of the reverse index.
    pub refs: i64,
    /// Every section body could be read (and was linked); false when some were skipped.
    pub complete: bool,
}

/// [`index_book`] on an autocommit connection: links [`BATCH`] sections per transaction and
/// rebuilds the index in one more; `cancel` is checked before every section. A cancelled run
/// keeps the links made so far (linking is idempotent) and the previous index.
pub fn index_book_in_batches(conn: &Connection, refs: &[RefEdition], cancel: &AtomicBool) -> Result<BookIndex> {
    use crate::audit::check::Context;
    use crate::audit::PsalmNumbering;
    let lang: String = conn.query_row("SELECT value FROM meta WHERE key = 'lang'", [], |r| r.get(0)).optional()?.unwrap_or_default();
    let sample: String = {
        let mut stmt = conn.prepare("SELECT plain FROM section ORDER BY ordinal LIMIT 12")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        rows.flatten().collect::<Vec<_>>().join("\n")
    };
    // Same set-up as `reflink::link_book`.
    let dl = super::reflink::doc_lang(&lang, &sample);
    let ctx = Context::new(dl, PsalmNumbering::Hebrew, refs, crate::mcp::refs::Lang::En);
    let tables = dl.tables();
    let ids: Vec<i64> = {
        let mut stmt = conn.prepare("SELECT id FROM section ORDER BY id")?;
        let rows = stmt.query_map([], |r| r.get(0))?;
        rows.collect::<std::result::Result<_, _>>()?
    };
    let mut complete = true;
    for chunk in ids.chunks(BATCH) {
        let tx = conn.unchecked_transaction()?;
        {
            let mut body_of = tx.prepare_cached("SELECT body FROM section WHERE id = ?1")?;
            let mut upd = tx.prepare_cached("UPDATE section SET body = ?2 WHERE id = ?1")?;
            for id in chunk {
                if cancel.load(Ordering::Relaxed) {
                    return Err(cancelled());
                }
                let body: String = body_of.query_row([id], |r| r.get(0))?;
                let Ok(mut blocks) = serde_json::from_str::<Vec<Block>>(&body) else {
                    complete = false;
                    continue;
                };
                let n: usize = blocks.iter_mut().map(|b| super::reflink::link_block(b, &ctx, tables)).sum();
                if n > 0 {
                    upd.execute(params![id, super::rich::to_json(&blocks)])?;
                }
            }
        }
        tx.commit()?;
        // Leave the disk and the readers of this module some room.
        std::thread::sleep(std::time::Duration::from_millis(2));
    }
    let tx = conn.unchecked_transaction()?;
    let n = build_until(&tx, cancel)?;
    tx.commit()?;
    Ok(BookIndex { refs: n, complete })
}

/// One place in an imported book that cites a verse.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CitedIn {
    pub module: ModuleRef,
    pub section_id: i64,
    pub section_title: String,
    /// Block index inside the section (for scrolling).
    pub block: i64,
    /// The reference as written in the book (whitespace collapsed).
    pub label: String,
    pub canon_from: i64,
    pub canon_to: i64,
    /// Context around the reference (whitespace collapsed, at most about 220 characters).
    pub snippet: String,
}

/// section id, section title, block, label, canon from, canon to, pos, len
type Row = (i64, String, i64, String, i64, i64, i64, i64);

/// Places in enabled book modules that cite `canon_id` (narrowest ranges first), at most `limit`.
pub fn cited_in(store: &ModuleStore, canon_id: i64, limit: usize) -> Vec<CitedIn> {
    let limit = limit.clamp(1, 200);
    let book_start = canon_id / 1_000_000 * 1_000_000;
    let mut out = Vec::new();
    for m in store.enabled(ModuleKind::Book) {
        let left = limit.saturating_sub(out.len());
        if left == 0 {
            break;
        }
        // Module files without the table (not indexed yet) simply contribute nothing.
        let rows = store.with(m.id, |c| {
            let mut s = c.prepare(
                "SELECT r.section_id, s.title, r.block, r.label, r.canon_from, r.canon_to, r.pos, r.len
                 FROM ref_index r JOIN section s ON s.id = r.section_id
                 WHERE r.canon_from BETWEEN ?1 AND ?2 AND r.canon_to >= ?2
                 ORDER BY (r.canon_to - r.canon_from), s.ordinal, r.block LIMIT ?3",
            )?;
            let rows: Vec<Row> = s
                .query_map(params![book_start, canon_id, left as i64], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?))
                })?
                .collect::<std::result::Result<_, _>>()?;
            // Snippets from the section bodies (each body parsed once).
            let mut bodies: HashMap<i64, Vec<Block>> = HashMap::new();
            let mut body_of = c.prepare("SELECT body FROM section WHERE id = ?1")?;
            let mut snippets = Vec::with_capacity(rows.len());
            for row in &rows {
                let blocks = match bodies.entry(row.0) {
                    Entry::Occupied(e) => e.into_mut(),
                    Entry::Vacant(e) => {
                        let body: String = body_of.query_row([row.0], |r| r.get(0)).optional()?.unwrap_or_default();
                        e.insert(serde_json::from_str(&body).unwrap_or_default())
                    }
                };
                // Note markers as spaces (same length): "Kol 2,16¹ dass" reads "Kol 2,16 dass".
                let text: String = blocks
                    .get(row.2 as usize)
                    .map(|b| b.s.iter().map(|s| if super::rich::is_note_marker(s) { " ".repeat(s.t.len()) } else { s.t.clone() }).collect())
                    .unwrap_or_default();
                let (pos, len) = (row.6.max(0) as usize, row.7.max(0) as usize);
                snippets.push(snippet_around(&text, pos, pos + len));
            }
            Ok(rows.into_iter().zip(snippets).collect::<Vec<_>>())
        });
        for ((section_id, section_title, block, label, canon_from, canon_to, _, _), snippet) in rows.unwrap_or_default() {
            out.push(CitedIn { module: ModuleRef::from(&m), section_id, section_title, block, label, canon_from, canon_to, snippet });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::modules::rich::Span;

    #[test]
    fn refs_of_a_block_join_cut_spans() {
        let r = Some([51_002_016, 51_002_017]);
        let b = Block {
            k: "p".into(),
            s: vec![
                Span { t: "Vgl. ".into(), ..Span::default() },
                Span { t: "Kol 2".into(), b: true, r, ..Span::default() },
                Span { t: ",16-17".into(), r, ..Span::default() },
                Span { t: " und ".into(), ..Span::default() },
                Span { t: "Röm 14,5".into(), r: Some([45_014_005, 45_014_005]), ..Span::default() },
            ],
            ids: vec![],
        };
        let refs = block_refs(&b);
        assert_eq!(refs.len(), 2);
        assert_eq!(refs[0].1, "Kol 2,16-17");
        assert_eq!((refs[0].2, refs[0].3), (5, 16));
        assert_eq!(refs[1].0, [45_014_005, 45_014_005]);
    }

    #[test]
    fn snippets_are_bounded_and_keep_the_reference() {
        let long = format!("{} Joh 3,16 {}", "a ".repeat(400), "b ".repeat(400));
        let at = long.find("Joh").unwrap();
        let s = snippet_around(&long, at, at + 8);
        assert!(s.contains("Joh 3,16"), "{s}");
        assert!(s.chars().count() <= SNIPPET_CHARS + 2);
        assert!(s.starts_with('…') && s.ends_with('…'));
        assert_eq!(snippet_around("Röm 5,8", 0, 8), "Röm 5,8");
        assert_eq!(normalize_space(" Joh\u{a0}3,16\n"), "Joh 3,16");
    }
}
