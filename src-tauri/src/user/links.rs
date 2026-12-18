//! Links between documents (V040 §1): `[[…]]` wiki links to notes, studies, sermons, own books and
//! Bible passages, plus every Bible passage a document names (passage links, embeds, chips), as a
//! derived index for "Linked from" (backlinks) and "In your notes" at a verse.
//!
//! The index is derived from `note_document` only and can be rebuilt at any time. `doc_link_src`
//! holds the signature (`updated_at:size`) each document was indexed at; [`refresh`] re-indexes
//! the documents whose signature changed and drops those that are gone, at most [`MAX_REFRESH`]
//! per call, so it stays incremental and bounded. Whatever changed a document (an edit, undo/redo,
//! a restore, a study pack, sync), the next query follows.
//!
//! The undo journal skips both tables (`undo::EXCLUDED`): undoing an edit restores the document
//! and the index follows by itself. Sync (`.sscloud`) must
//! not capture them either; they are a cache, never user data.
//!
//! A wiki link is an inline node `wikiLink` with the attributes `target` (`doc` | `book` | `ref` |
//! `title`), `key` (document uid, book code, or the title for `title`), `from`/`to` (canon range of
//! `ref`) and `label` (the text shown). A `title` link names a document that may not exist yet
//! (Obsidian-style); it resolves by title, case-insensitively. Literal `[[…]]` text (sermon and
//! study fields, pasted text) counts too: a Bible reference becomes a passage, anything else a
//! title link.

use std::collections::{BTreeSet, HashMap};

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::Value;

use super::Result;
use crate::mcp::refs::{self, Lang};

/// Schema step (owned by this module; `schema::MIGRATIONS` lists it).
pub const MIGRATION: &[&str] = &[
    "CREATE TABLE doc_link_src (doc_id INTEGER PRIMARY KEY, sig TEXT NOT NULL) WITHOUT ROWID",
    "CREATE TABLE doc_link (
       doc_id     INTEGER NOT NULL,
       kind       TEXT NOT NULL CHECK (kind IN ('doc', 'title', 'book', 'bible')),
       key        TEXT NOT NULL,
       canon_from INTEGER NOT NULL,
       canon_to   INTEGER NOT NULL,
       context    TEXT NOT NULL DEFAULT '',
       PRIMARY KEY (doc_id, kind, key, canon_from, canon_to)) WITHOUT ROWID",
    "CREATE INDEX doc_link_target_idx ON doc_link (kind, key)",
    "CREATE INDEX doc_link_bible_idx ON doc_link (kind, canon_from, canon_to)",
];

/// Node type of a wiki link in a note document.
pub const WIKI_LINK: &str = "wikiLink";
/// Documents re-indexed per call at most (the rest follows with the next query).
pub const MAX_REFRESH: usize = 2_000;
/// Links kept per document.
pub const MAX_LINKS_PER_DOC: usize = 1_000;
/// Documents one query returns at most.
pub const MAX_RESULTS: usize = 200;
/// Characters of the context kept around a link.
const CONTEXT_CHARS: usize = 160;
/// Longest key (title, book code, uid) and label.
pub const MAX_KEY: usize = 200;
/// Longest `[[…]]` body looked at in plain text.
const MAX_WIKI_TEXT: usize = 200;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum LinkKind {
    Doc,
    Title,
    Book,
    Bible,
}

impl LinkKind {
    fn as_str(self) -> &'static str {
        match self {
            LinkKind::Doc => "doc",
            LinkKind::Title => "title",
            LinkKind::Book => "book",
            LinkKind::Bible => "bible",
        }
    }
}

/// One link of a document.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub struct Link {
    pub kind: LinkKind,
    pub key: String,
    pub from: i64,
    pub to: i64,
    pub context: String,
}

/// The key a title resolves by: Unicode NFC (a title typed or pasted in decomposed form still
/// matches), without bidi formatting characters, whitespace runs as one space, lower case, at most
/// [`MAX_KEY`] characters (cut, never marked: the same title always gives the same key, however
/// long it is or becomes in lower case).
pub fn title_key(title: &str) -> String {
    use unicode_normalization::UnicodeNormalization;
    let clean: String = title.nfc().filter(|c| !super::mirror::is_bidi_control(*c)).collect();
    clean.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase().chars().take(MAX_KEY).collect()
}

fn clip(s: &str, max: usize) -> String {
    let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if s.chars().count() <= max {
        s
    } else {
        let mut out: String = s.chars().take(max).collect();
        out.push('…');
        out
    }
}

fn valid_range(from: i64, to: i64) -> bool {
    (1_000_000..=99_999_999).contains(&from) && to >= from && to <= 99_999_999
}

/// A Bible reference in German, English or Polish form ("Joh 1,1", "John 1:1", "J 3,16").
pub fn parse_passage(text: &str) -> Option<(i64, i64)> {
    let text = text.trim();
    if text.is_empty() || !text.chars().any(|c| c.is_ascii_digit()) || text.chars().count() > 60 {
        return None;
    }
    // German and Polish write chapter and verse with a comma ("Joh 3,16"): the first comma after
    // a digit and before a digit separates them.
    let chars: Vec<char> = text.chars().collect();
    let comma = (1..chars.len().saturating_sub(1)).find(|&i| chars[i] == ',' && chars[i - 1].is_ascii_digit() && chars[i + 1].is_ascii_digit());
    let mut forms = vec![text.to_string()];
    if let Some(i) = comma {
        let mut c = chars.clone();
        c[i] = ':';
        forms.push(c.into_iter().collect());
    }
    for form in &forms {
        for lang in [Lang::De, Lang::En, Lang::Pl] {
            if let Ok(p) = refs::parse(form, lang) {
                if let (Some(first), Some(last)) = (p.first(), p.last()) {
                    let (from, to) = (first.canon_from(), last.canon_to());
                    if valid_range(from, to) && refs::book(first.book).is_some() {
                        return Some((from, to));
                    }
                }
            }
        }
    }
    None
}

/// `[[…]]` links written as plain text: `[[target]]` or `[[target|label]]`.
pub fn wiki_texts(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = text;
    while let Some(start) = rest.find("[[") {
        let after = &rest[start + 2..];
        let Some(end) = after.find("]]") else { break };
        let body = &after[..end];
        if !body.contains('\n') && !body.contains("[[") && !body.trim().is_empty() && body.chars().count() <= MAX_WIKI_TEXT {
            let target = body.split('|').next().unwrap_or("").trim();
            if !target.is_empty() {
                out.push(target.to_string());
            }
            rest = &after[end + 2..];
        } else {
            rest = &rest[start + 2..];
        }
    }
    out
}

fn text_link(target: &str, context: &str) -> Link {
    match parse_passage(target) {
        Some((from, to)) => Link { kind: LinkKind::Bible, key: String::new(), from, to, context: clip(context, CONTEXT_CHARS) },
        None => Link { kind: LinkKind::Title, key: title_key(target), from: 0, to: 0, context: clip(context, CONTEXT_CHARS) },
    }
}

/// The link a `wikiLink` node stands for (`None` when its attributes are unusable).
pub fn wiki_node_link(attrs: &Value, context: &str) -> Option<Link> {
    let s = |k: &str| attrs.get(k).and_then(Value::as_str).unwrap_or("").trim().to_string();
    let n = |k: &str| attrs.get(k).and_then(Value::as_i64).unwrap_or(0);
    let context = clip(context, CONTEXT_CHARS);
    let key = s("key");
    match s("target").as_str() {
        "doc" if super::pack::valid_uid(&key) => Some(Link { kind: LinkKind::Doc, key, from: 0, to: 0, context }),
        "book" if !key.is_empty() && key.len() <= MAX_KEY => Some(Link { kind: LinkKind::Book, key, from: 0, to: 0, context }),
        "ref" if valid_range(n("from"), n("to")) => Some(Link { kind: LinkKind::Bible, key: String::new(), from: n("from"), to: n("to"), context }),
        "title" if !title_key(&key).is_empty() => Some(Link { kind: LinkKind::Title, key: title_key(&key), from: 0, to: 0, context }),
        _ => None,
    }
}

fn label_of(attrs: &Value) -> String {
    attrs.get("label").and_then(Value::as_str).unwrap_or("").to_string()
}

/// Text of a text block as shown (wiki links by their label).
fn block_text(node: &Value) -> String {
    let mut s = String::new();
    for child in node.get("content").and_then(Value::as_array).into_iter().flatten() {
        if let Some(t) = child.get("text").and_then(Value::as_str) {
            s.push_str(t);
        } else if child.get("type").and_then(Value::as_str) == Some(WIKI_LINK) {
            s.push_str(&label_of(child.get("attrs").unwrap_or(&Value::Null)));
        } else {
            s.push(' ');
        }
    }
    s
}

fn bible_anchor(attrs: &Value) -> Option<(i64, i64)> {
    let a = attrs.get("anchor")?;
    if a.get("type").and_then(Value::as_str) != Some("bible") {
        return None;
    }
    let (from, to) = (a.get("canonFrom")?.as_i64()?, a.get("canonTo")?.as_i64()?);
    valid_range(from, to).then_some((from, to))
}

/// Links of a note document (ProseMirror JSON).
fn note_links(node: &Value, out: &mut BTreeSet<Link>, depth: usize) {
    if depth > 64 || out.len() >= MAX_LINKS_PER_DOC {
        return;
    }
    let attrs = node.get("attrs").unwrap_or(&Value::Null);
    if node.get("type").and_then(Value::as_str) == Some("verseEmbed") {
        if let Some((from, to)) = bible_anchor(attrs) {
            out.insert(Link { kind: LinkKind::Bible, key: String::new(), from, to, context: String::new() });
        }
        return;
    }
    let children = node.get("content").and_then(Value::as_array);
    let is_textblock = children.is_some_and(|c| c.iter().any(|ch| ch.get("type").and_then(Value::as_str) == Some("text") || ch.get("type").and_then(Value::as_str) == Some(WIKI_LINK)));
    if is_textblock {
        let context = block_text(node);
        for child in children.into_iter().flatten() {
            match child.get("type").and_then(Value::as_str) {
                Some(WIKI_LINK) => {
                    if let Some(l) = wiki_node_link(child.get("attrs").unwrap_or(&Value::Null), &context) {
                        out.insert(l);
                    }
                }
                Some("text") => {
                    for m in child.get("marks").and_then(Value::as_array).into_iter().flatten() {
                        if m.get("type").and_then(Value::as_str) == Some("passageLink") {
                            let a = m.get("attrs").unwrap_or(&Value::Null);
                            let (from, to) = (a.get("from").and_then(Value::as_i64).unwrap_or(0), a.get("to").and_then(Value::as_i64).unwrap_or(0));
                            if valid_range(from, to) {
                                out.insert(Link { kind: LinkKind::Bible, key: String::new(), from, to, context: clip(&context, CONTEXT_CHARS) });
                            }
                        }
                    }
                }
                _ => {}
            }
        }
        for t in wiki_texts(&context) {
            out.insert(text_link(&t, &context));
        }
    }
    for child in children.into_iter().flatten() {
        if !is_textblock {
            note_links(child, out, depth + 1);
        }
    }
}

/// Links of a Bible study or sermon (typed JSON): every `canonFrom`/`canonTo` pair, every
/// passage chip, and `[[…]]` in the text fields.
fn structured_links(node: &Value, context: &str, out: &mut BTreeSet<Link>, depth: usize) {
    if depth > 32 || out.len() >= MAX_LINKS_PER_DOC {
        return;
    }
    match node {
        Value::Object(map) => {
            if let (Some(from), Some(to)) = (map.get("canonFrom").and_then(Value::as_i64), map.get("canonTo").and_then(Value::as_i64)) {
                if valid_range(from, to) {
                    out.insert(Link { kind: LinkKind::Bible, key: String::new(), from, to, context: clip(context, CONTEXT_CHARS) });
                }
            }
            // The text of an item or question is the context of its chips.
            let own = map.get("text").and_then(Value::as_str).filter(|s| !s.trim().is_empty()).unwrap_or(context);
            for (k, v) in map {
                if k == "anchor" && v.get("type").and_then(Value::as_str) == Some("work") {
                    continue;
                }
                structured_links(v, own, out, depth + 1);
            }
        }
        Value::Array(list) => {
            for v in list {
                structured_links(v, context, out, depth + 1);
            }
        }
        Value::String(s) => {
            for t in wiki_texts(s) {
                out.insert(text_link(&t, s));
            }
        }
        _ => {}
    }
}

/// All links of a document body of `kind`.
pub fn extract(kind: &str, doc: &Value) -> Vec<Link> {
    let mut out = BTreeSet::new();
    if kind == "note" {
        note_links(doc, &mut out, 0);
    } else {
        structured_links(doc, "", &mut out, 0);
    }
    // One row per target: the first context wins.
    let mut seen = BTreeSet::new();
    out.into_iter().filter(|l| seen.insert((l.kind, l.key.clone(), l.from, l.to))).take(MAX_LINKS_PER_DOC).collect()
}

/// The signature of every document the index compares with (`id`, `updated_at:bytes`).
/// `octet_length` is answered from the record header; `length` of a TEXT would read every body
/// (megabytes for each verse change). The `b` marks the byte signature: indices of earlier builds
/// (character counts) are rebuilt once.
const SIG_SQL: &str = "SELECT id, updated_at || ':b' || octet_length(doc_json) FROM note_document";

/// What one [`refresh`] may parse while it holds `user.db`: the reader's highlight and note
/// queries wait behind it. After an upgrade, a restore or a large sync merge the index catches up
/// over several calls (the views ask again while it is incomplete).
#[derive(Debug, Clone, Copy)]
pub struct RefreshBudget {
    pub docs: usize,
    /// Bytes of document bodies read and parsed.
    pub bytes: usize,
    pub time: std::time::Duration,
}

pub const REFRESH_BUDGET: RefreshBudget = RefreshBudget { docs: MAX_REFRESH, bytes: 4 * 1024 * 1024, time: std::time::Duration::from_millis(80) };

/// Brings the index up to date within [`REFRESH_BUDGET`]; `true` when it is complete.
pub fn refresh(c: &Connection) -> Result<bool> {
    refresh_within(c, refresh_budget())
}

/// [`REFRESH_BUDGET`]; in tests with its time × the timing scale, so a slow runner indexes the few
/// documents of a test in one call as any machine does (`refresh_is_bounded_per_call`, and the
/// callers that refresh once: `backlinks`, `docs_for_passage`).
fn refresh_budget() -> RefreshBudget {
    #[cfg(test)]
    return RefreshBudget { time: crate::budget::scaled(REFRESH_BUDGET.time), ..REFRESH_BUDGET };
    #[cfg(not(test))]
    REFRESH_BUDGET
}

/// [`refresh`] with an explicit budget; at least one stale document is indexed per call.
pub fn refresh_within(c: &Connection, budget: RefreshBudget) -> Result<bool> {
    let started = std::time::Instant::now();
    let current: HashMap<i64, String> = c
        .prepare(SIG_SQL)?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let indexed: HashMap<i64, String> =
        c.prepare("SELECT doc_id, sig FROM doc_link_src")?.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
    let mut stale: Vec<i64> = current.iter().filter(|(id, sig)| indexed.get(id) != Some(sig)).map(|(id, _)| *id).collect();
    let gone: Vec<i64> = indexed.keys().filter(|id| !current.contains_key(id)).copied().collect();
    if stale.is_empty() && gone.is_empty() {
        return Ok(true);
    }
    stale.sort_unstable();
    let mut complete = stale.len() <= budget.docs;
    stale.truncate(budget.docs);
    let tx = c.unchecked_transaction()?;
    for id in gone {
        tx.execute("DELETE FROM doc_link WHERE doc_id = ?1", [id])?;
        tx.execute("DELETE FROM doc_link_src WHERE doc_id = ?1", [id])?;
    }
    {
        let mut insert = tx.prepare("INSERT OR IGNORE INTO doc_link (doc_id, kind, key, canon_from, canon_to, context) VALUES (?1, ?2, ?3, ?4, ?5, ?6)")?;
        let mut read = 0usize;
        for (n, id) in stale.into_iter().enumerate() {
            if n > 0 && (read >= budget.bytes || started.elapsed() >= budget.time) {
                complete = false;
                break;
            }
            let Some((kind, json)): Option<(String, String)> =
                tx.query_row("SELECT kind, doc_json FROM note_document WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?))).optional()?
            else {
                continue;
            };
            read += json.len();
            tx.execute("DELETE FROM doc_link WHERE doc_id = ?1", [id])?;
            // An unreadable body has no links (it is still marked as indexed).
            let doc: Value = serde_json::from_str(&json).unwrap_or(Value::Null);
            for l in extract(&kind, &doc) {
                insert.execute(params![id, l.kind.as_str(), l.key, l.from, l.to, l.context])?;
            }
            tx.execute("INSERT OR REPLACE INTO doc_link_src (doc_id, sig) VALUES (?1, ?2)", params![id, current[&id]])?;
        }
    }
    tx.commit()?;
    Ok(complete)
}

/// A document that links somewhere, with the text around the link.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedDoc {
    pub id: i64,
    pub kind: String,
    pub title: String,
    pub context: String,
    /// The linked passage (verse queries; 0 otherwise).
    pub canon_from: i64,
    pub canon_to: i64,
    pub updated_at: i64,
}

fn linked_docs(c: &Connection, sql: &str, args: &[&dyn rusqlite::ToSql]) -> Result<Vec<LinkedDoc>> {
    let mut stmt = c.prepare(sql)?;
    let rows = stmt
        .query_map(args, |r| {
            Ok(LinkedDoc {
                id: r.get(0)?,
                kind: r.get(1)?,
                title: r.get(2)?,
                context: r.get(3)?,
                canon_from: r.get(4)?,
                canon_to: r.get(5)?,
                updated_at: r.get(6)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// An answer of the index: the documents and whether the index was complete.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedDocs {
    pub docs: Vec<LinkedDoc>,
    pub complete: bool,
}

/// Documents linking to document `id` (by uid or by its title), newest first.
pub fn backlinks(c: &Connection, id: i64) -> Result<Vec<LinkedDoc>> {
    Ok(backlinks_page(c, id)?.docs)
}

/// [`backlinks`] and whether the index was complete.
pub fn backlinks_page(c: &Connection, id: i64) -> Result<LinkedDocs> {
    let complete = refresh(c)?;
    let title: String = c.query_row("SELECT title FROM note_document WHERE id = ?1", [id], |r| r.get(0)).optional()?.ok_or(super::UserError::NotFound)?;
    let key = title_key(&title);
    let docs = linked_docs(
        c,
        "SELECT d.id, d.kind, d.title, min(l.context), 0, 0, d.updated_at
           FROM doc_link l JOIN note_document d ON d.id = l.doc_id
          WHERE l.doc_id <> ?1
            AND ((l.kind = 'doc' AND l.key IN (SELECT uid FROM item_uid WHERE owner = 'document' AND owner_id = ?1))
                 OR (l.kind = 'title' AND l.key = ?2 AND ?2 <> ''))
          GROUP BY d.id ORDER BY d.updated_at DESC, d.id DESC LIMIT ?3",
        &[&id, &key, &(MAX_RESULTS as i64)],
    )?;
    Ok(LinkedDocs { docs, complete })
}

/// Documents naming a passage that overlaps `from..=to` (links, passage links, embeds, chips).
/// Ranges are looked up within the book of `from` (a range starting in an earlier book is rare).
pub fn docs_for_passage(c: &Connection, from: i64, to: i64) -> Result<LinkedDocs> {
    let complete = refresh(c)?;
    let book_start = (from / 1_000_000) * 1_000_000;
    let docs = linked_docs(
        c,
        "SELECT d.id, d.kind, d.title, l.context, l.canon_from, l.canon_to, d.updated_at
           FROM doc_link l JOIN note_document d ON d.id = l.doc_id
          WHERE l.kind = 'bible' AND l.canon_from BETWEEN ?1 AND ?3 AND l.canon_to >= ?2
          GROUP BY d.id ORDER BY d.updated_at DESC, d.id DESC LIMIT ?4",
        &[&book_start, &from, &to, &(MAX_RESULTS as i64)],
    )?;
    Ok(LinkedDocs { docs, complete })
}

/// A document a link can point to (autocomplete, title resolution).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkTarget {
    pub id: i64,
    pub kind: String,
    pub title: String,
}

/// Documents whose title contains `query` (case-insensitive): exact titles first, then titles
/// starting with it, then the rest; newest first within each. At most `limit` (≤ 50).
pub fn targets(c: &Connection, query: &str, limit: usize, exclude: Option<i64>) -> Result<Vec<LinkTarget>> {
    let q = title_key(query);
    let mut stmt = c.prepare("SELECT id, kind, title FROM note_document ORDER BY updated_at DESC, id DESC")?;
    let rows = stmt.query_map([], |r| Ok(LinkTarget { id: r.get(0)?, kind: r.get(1)?, title: r.get(2)? }))?;
    let mut ranked: Vec<(u8, usize, LinkTarget)> = Vec::new();
    for (i, t) in rows.enumerate() {
        let t = t?;
        if Some(t.id) == exclude {
            continue;
        }
        let k = title_key(&t.title);
        let rank = if q.is_empty() {
            2
        } else if k == q {
            0
        } else if k.starts_with(&q) {
            1
        } else if k.contains(&q) {
            2
        } else {
            continue;
        };
        ranked.push((rank, i, t));
    }
    ranked.sort_by_key(|(rank, i, _)| (*rank, *i));
    Ok(ranked.into_iter().take(limit.min(50)).map(|(_, _, t)| t).collect())
}

/// The document a title link names: the newest one with that title (case-insensitive).
pub fn resolve_title(c: &Connection, title: &str) -> Result<Option<LinkTarget>> {
    let key = title_key(title);
    if key.is_empty() {
        return Ok(None);
    }
    Ok(targets(c, title, 50, None)?.into_iter().find(|t| title_key(&t.title) == key))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::user::model;
    use crate::user::open_memory;
    use serde_json::json;

    fn note(text: &[Value]) -> Value {
        json!({"type":"doc","content":[{"type":"paragraph","content": text}]})
    }

    fn wiki(target: &str, key: &str, from: i64, to: i64, label: &str) -> Value {
        json!({"type":"wikiLink","attrs":{"target":target,"key":key,"from":from,"to":to,"label":label}})
    }

    #[test]
    fn parses_passages_in_three_languages() {
        assert_eq!(parse_passage("Joh 1,1"), Some((43001001, 43001001)));
        assert_eq!(parse_passage("John 1:1"), Some((43001001, 43001001)));
        assert_eq!(parse_passage("Röm 8,28-30"), Some((45008028, 45008030)));
        assert_eq!(parse_passage("Romans notes"), None);
        assert_eq!(parse_passage("Kapitel 3"), None);
    }

    #[test]
    fn finds_plain_text_wiki_links() {
        assert_eq!(wiki_texts("see [[Trinity]] and [[Joh 1,1|the Word]]; not [[ ]] or [[a\nb]]"), vec!["Trinity", "Joh 1,1"]);
        assert!(wiki_texts("[[open").is_empty());
    }

    #[test]
    fn extracts_links_of_notes_and_structured_documents() {
        let doc = note(&[
            json!({"type":"text","text":"See "}),
            wiki("doc", "0123456789abcdef", 0, 0, "Logos"),
            json!({"type":"text","text":" and Rom 8:28","marks":[{"type":"passageLink","attrs":{"from":45008028,"to":45008028,"auto":true}}]}),
            json!({"type":"text","text":" and [[Plain Title]]"}),
            wiki("ref", "", 43001001, 43001003, "John 1:1-3"),
            wiki("book", "U_abc", 0, 0, "My book"),
            wiki("doc", "BAD UID", 0, 0, "x"),
        ]);
        let links = extract("note", &doc);
        let kinds: Vec<(LinkKind, &str, i64)> = links.iter().map(|l| (l.kind, l.key.as_str(), l.from)).collect();
        assert!(kinds.contains(&(LinkKind::Doc, "0123456789abcdef", 0)));
        assert!(kinds.contains(&(LinkKind::Bible, "", 45008028)));
        assert!(kinds.contains(&(LinkKind::Bible, "", 43001001)));
        assert!(kinds.contains(&(LinkKind::Title, "plain title", 0)));
        assert!(kinds.contains(&(LinkKind::Book, "U_abc", 0)));
        assert_eq!(links.len(), 5);
        assert!(links[0].context.contains("Logos"));

        let sermon = json!({"type":"sermon","passage":{"canonFrom":43003016,"canonTo":43003016},"version":"KJV","lang":"en",
            "items":[{"id":"a","kind":"point","level":0,"text":"Love, see [[Grace]]","refs":[{"canonFrom":62004008,"canonTo":62004008}]}]});
        let links = extract("sermon", &sermon);
        assert!(links.iter().any(|l| l.kind == LinkKind::Bible && l.from == 43003016));
        assert!(links.iter().any(|l| l.kind == LinkKind::Bible && l.from == 62004008 && l.context.contains("Love")));
        assert!(links.iter().any(|l| l.kind == LinkKind::Title && l.key == "grace"));
    }

    #[test]
    fn index_follows_edits_undo_and_deletes() {
        let mut c = open_memory().unwrap();
        let target = model::create_document(&mut c, "note", None, "Trinity", &note(&[json!({"type":"text","text":"x"})]), &[]).unwrap();
        let uid = crate::user::pack::ensure_uid(&c, "document", target.id).unwrap();
        let a = model::create_document(&mut c, "note", None, "A", &note(&[wiki("doc", &uid, 0, 0, "Trinity")]), &[]).unwrap();
        let b = model::create_document(&mut c, "note", None, "B", &note(&[
            json!({"type":"text","text":"on [[trinity]] and "}),
            json!({"type":"text","text":"Joh 1,1","marks":[{"type":"passageLink","attrs":{"from":43001001,"to":43001001,"auto":true}}]}),
        ]), &[]).unwrap();
        let ids = |v: Vec<LinkedDoc>| v.into_iter().map(|d| d.id).collect::<Vec<_>>();
        let mut back = ids(backlinks(&c, target.id).unwrap());
        back.sort_unstable();
        assert_eq!(back, vec![a.id, b.id]);
        assert_eq!(ids(docs_for_passage(&c, 43001001, 43001001).unwrap().docs), vec![b.id]);
        assert!(docs_for_passage(&c, 43001002, 43001002).unwrap().docs.is_empty());

        // An undoable edit removes the link; undo brings it back (the index follows the document).
        crate::user::undo::action_mut(&mut c, crate::user::undo::Act::new("undo.doc.edit"), |c| {
            model::update_document(c, a.id, "A", &note(&[json!({"type":"text","text":"nothing"})]), &[])
        })
        .unwrap();
        assert_eq!(ids(backlinks(&c, target.id).unwrap()), vec![b.id]);
        crate::user::undo::undo_step(&mut c, None).unwrap().unwrap();
        let mut back = ids(backlinks(&c, target.id).unwrap());
        back.sort_unstable();
        assert_eq!(back, vec![a.id, b.id]);

        model::delete_document(&c, b.id).unwrap();
        assert_eq!(ids(backlinks(&c, target.id).unwrap()), vec![a.id]);
        let rows: i64 = c.query_row("SELECT count(*) FROM doc_link WHERE doc_id = ?1", [b.id], |r| r.get(0)).unwrap();
        assert_eq!(rows, 0);
    }

    #[test]
    fn index_tables_are_not_journaled() {
        let mut c = open_memory().unwrap();
        model::create_document(&mut c, "note", None, "A", &note(&[json!({"type":"text","text":"[[B]]"})]), &[]).unwrap();
        refresh(&c).unwrap();
        let journaled: i64 = c.query_row("SELECT count(*) FROM undo_change WHERE tbl LIKE 'doc_link%'", [], |r| r.get(0)).unwrap_or(0);
        assert_eq!(journaled, 0);
        let triggers: i64 = c
            .query_row("SELECT count(*) FROM temp.sqlite_master WHERE type = 'trigger' AND sql LIKE '%doc_link%'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(triggers, 0);
    }

    #[test]
    fn targets_rank_exact_then_prefix_then_contains() {
        let mut c = open_memory().unwrap();
        let empty = note(&[json!({"type":"text","text":"x"})]);
        let x = model::create_document(&mut c, "note", None, "Über die Trinität", &empty, &[]).unwrap();
        let y = model::create_document(&mut c, "sermon", None, "Trinität", &json!({"type":"sermon","items":[]}), &[]).unwrap();
        let z = model::create_document(&mut c, "note", None, "Trinitätslehre", &empty, &[]).unwrap();
        let got: Vec<i64> = targets(&c, "trinität", 10, None).unwrap().into_iter().map(|t| t.id).collect();
        assert_eq!(got, vec![y.id, z.id, x.id]);
        assert_eq!(targets(&c, "trinität", 10, Some(y.id)).unwrap().len(), 2);
        assert_eq!(resolve_title(&c, "  TRINITÄT ").unwrap().map(|t| t.id), Some(y.id));
        assert_eq!(resolve_title(&c, "nothing").unwrap(), None);
    }

    #[test]
    fn title_links_match_in_any_unicode_form_and_at_full_length() {
        let mut c = open_memory().unwrap();
        let empty = note(&[json!({"type":"text","text":"x"})]);
        // NFC title, linked in NFD (as macOS file names and some keyboards produce it)
        let uber = model::create_document(&mut c, "note", None, "\u{dc}ber Gott", &empty, &[]).unwrap();
        let a = model::create_document(&mut c, "note", None, "A", &note(&[wiki("title", "U\u{308}ber Gott", 0, 0, "über")]), &[]).unwrap();
        assert_eq!(backlinks(&c, uber.id).unwrap().iter().map(|d| d.id).collect::<Vec<_>>(), vec![a.id]);
        assert_eq!(resolve_title(&c, "U\u{308}BER gott").unwrap().map(|t| t.id), Some(uber.id));
        // A title at the length limit whose lower case is longer ('İ' lowers to two characters).
        let long_title = format!("{}\u{130}", "a".repeat(199));
        let long = model::create_document(&mut c, "note", None, &long_title, &empty, &[]).unwrap();
        let b = model::create_document(&mut c, "note", None, "B", &note(&[wiki("title", &long_title, 0, 0, "long")]), &[]).unwrap();
        assert_eq!(backlinks(&c, long.id).unwrap().iter().map(|d| d.id).collect::<Vec<_>>(), vec![b.id]);
        assert_eq!(resolve_title(&c, &long_title).unwrap().map(|t| t.id), Some(long.id));
        // the command cuts what it receives to MAX_KEY characters: still the same document
        let cut: String = long_title.chars().take(MAX_KEY).collect();
        assert_eq!(resolve_title(&c, &cut).unwrap().map(|t| t.id), Some(long.id));
    }

    #[test]
    fn the_signature_query_never_reads_the_bodies() {
        // `octet_length` of a TEXT column is answered from the record header (OPFLAG_BYTELENARG);
        // `length` would load every document body on every verse change.
        let c = open_memory().unwrap();
        let mut stmt = c.prepare(&format!("EXPLAIN {SIG_SQL}")).unwrap();
        let ops: Vec<(String, i64)> = stmt.query_map([], |r| Ok((r.get::<_, String>(1)?, r.get::<_, i64>(6)?))).unwrap().map(|r| r.unwrap()).collect();
        assert!(ops.iter().any(|(op, p5)| op == "Column" && *p5 == 0xc0), "{ops:?}");
        assert!(!ops.iter().any(|(op, p5)| op == "Column" && *p5 == 0x40), "{ops:?}");
    }

    #[test]
    fn answers_say_when_the_index_is_still_incomplete() {
        let mut c = open_memory().unwrap();
        let target = model::create_document(&mut c, "note", None, "Target", &note(&[json!({"type":"text","text":"x"})]), &[]).unwrap();
        // a large restore: more stale documents than one refresh handles
        let link = note(&[json!({"type":"text","text":"see [[Target]]"})]);
        for i in 0..(MAX_REFRESH + 5) {
            model::create_document(&mut c, "note", None, &format!("N{i}"), &link, &[]).unwrap();
        }
        let first = backlinks_page(&c, target.id).unwrap();
        assert!(!first.complete);
        // each call indexes what its budget allows (time-bounded under load); the views ask again
        let mut calls = 1;
        let last = loop {
            let page = backlinks_page(&c, target.id).unwrap();
            calls += 1;
            if page.complete {
                break page;
            }
            assert!(calls < 200, "the index never completes");
        };
        assert_eq!(last.docs.len(), MAX_RESULTS);
        assert!(docs_for_passage(&c, 43001001, 43001001).unwrap().complete);
    }

    /// Many large bodies to index (after a restore or a big merge): each call parses only its
    /// budget and says it is incomplete; repeated calls finish the index.
    #[test]
    fn a_large_backlog_is_indexed_over_several_short_calls() {
        let mut c = open_memory().unwrap();
        let long = "Lorem ipsum dolor sit amet. ".repeat(400);
        for i in 0..10 {
            let body = note(&[json!({"type":"text","text": format!("{long} [[N{}]]", (i + 1) % 10)})]);
            model::create_document(&mut c, "note", None, &format!("N{i}"), &body, &[]).unwrap();
        }
        let budget = RefreshBudget { docs: MAX_REFRESH, bytes: 25_000, time: std::time::Duration::from_secs(60) };
        let indexed = |c: &Connection| c.query_row("SELECT count(*) FROM doc_link_src", [], |r| r.get::<_, i64>(0)).unwrap();
        assert!(!refresh_within(&c, budget).unwrap(), "one call does not parse the whole backlog");
        let first = indexed(&c);
        assert!((1..10).contains(&first), "{first}");
        let mut calls = 1;
        while !refresh_within(&c, budget).unwrap() {
            calls += 1;
            assert!(calls < 20);
        }
        assert_eq!(indexed(&c), 10);
        // a body larger than the whole budget still gets indexed (one per call at least)
        let tiny = RefreshBudget { docs: MAX_REFRESH, bytes: 1, time: std::time::Duration::ZERO };
        model::create_document(&mut c, "note", None, "big", &note(&[json!({"type":"text","text": long.clone()})]), &[]).unwrap();
        assert!(refresh_within(&c, tiny).unwrap());
    }

    #[test]
    fn refresh_is_bounded_per_call() {
        let mut c = open_memory().unwrap();
        let empty = note(&[json!({"type":"text","text":"[[x]]"})]);
        for i in 0..3 {
            model::create_document(&mut c, "note", None, &format!("N{i}"), &empty, &[]).unwrap();
        }
        assert!(refresh(&c).unwrap());
        assert!(refresh(&c).unwrap());
        let src: i64 = c.query_row("SELECT count(*) FROM doc_link_src", [], |r| r.get(0)).unwrap();
        assert_eq!(src, 3);
    }
}
