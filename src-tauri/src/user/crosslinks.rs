//! Own cross references and chains (feature A1).
//!
//! **Own cross references** (`cross_link`): the user links passage A to passage B (a verse or a
//! range, each inside one book) with an optional type (parallel, contrast, fulfilment, quotation,
//! theme), a short label and a note. A link is shown at both ends ([`links_at`] reads both
//! directions); A→B and B→A are the same link, so a second one in either direction is not added.
//!
//! **Chains** (`chain`, `chain_member`; Thompson-style chain references): an ordered list of
//! passages under a title, each with an optional note. Any member can be the starting point of a
//! walk forward or back ([`chains_at`] tells which chains a passage belongs to and where). A chain
//! travels as a small share file (`.szchain`, [`to_file`] / [`parse_file`]): references and the
//! user's own text only.
//!
//! Content protection: only canon ids (KJV numbering, as every Bible anchor) and the user's own
//! text are stored — never text of an edition or a work. Every read is bounded
//! ([`MAX_AT`] links and [`MAX_HITS`] chain hits per passage, [`MAX_CHAINS`] chains,
//! [`MAX_MEMBERS`] members each). Every user-initiated change is one undoable action
//! (`commands::crosslinks`); the undo journal covers the tables through its triggers.
//!
//! Sync: local. The shared catalogue (`docs/sync/catalogue.json`) has the Socinus Bible app's own
//! cross references as entity `userXref` with sync class **A** (only the app projects it; Studio
//! keeps the records in its mirror untouched). Projecting it here needs a catalogue change (class
//! B, and fields for type and label) agreed with the app; until then the app's links come in
//! through its backup file (`user::mobile`, list `userXrefs`). Both kinds travel in `.szbackup`
//! (`crossLinks`, `chains`).

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

use super::{now_ms, Result, UserError};

/// Schema step (appended to `schema::MIGRATIONS`; its number is its position: V23, after the
/// Bible quiz's V22).
pub const MIGRATION: &[&str] = &[
    "CREATE TABLE cross_link (
       id             INTEGER PRIMARY KEY,
       from_canon     INTEGER NOT NULL,
       from_canon_end INTEGER NOT NULL,
       to_canon       INTEGER NOT NULL,
       to_canon_end   INTEGER NOT NULL,
       kind           TEXT NOT NULL DEFAULT '' CHECK (kind IN ('', 'parallel', 'contrast', 'fulfilment', 'quotation', 'theme')),
       label          TEXT NOT NULL DEFAULT '' CHECK (length(label) <= 200),
       note           TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 2000),
       created_at     INTEGER NOT NULL,
       updated_at     INTEGER NOT NULL,
       CHECK (from_canon_end >= from_canon AND to_canon_end >= to_canon))",
    "CREATE INDEX cross_link_from_idx ON cross_link (from_canon, from_canon_end)",
    "CREATE INDEX cross_link_to_idx ON cross_link (to_canon, to_canon_end)",
    "CREATE TABLE chain (
       id         INTEGER PRIMARY KEY,
       title      TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
       intro      TEXT NOT NULL DEFAULT '' CHECK (length(intro) <= 4000),
       created_at INTEGER NOT NULL,
       updated_at INTEGER NOT NULL)",
    "CREATE TABLE chain_member (
       id         INTEGER PRIMARY KEY,
       chain_id   INTEGER NOT NULL,
       position   INTEGER NOT NULL,
       canon_from INTEGER NOT NULL,
       canon_to   INTEGER NOT NULL,
       note       TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 2000),
       CHECK (canon_to >= canon_from))",
    "CREATE INDEX chain_member_chain_idx ON chain_member (chain_id, position)",
    "CREATE INDEX chain_member_canon_idx ON chain_member (canon_from, canon_to)",
    "CREATE TRIGGER chain_delete_members AFTER DELETE ON chain
     BEGIN DELETE FROM chain_member WHERE chain_id = OLD.id; END",
];

/// Most own cross references (as the Socinus Bible app, `USER_XREFS_LIMIT`).
pub const MAX_LINKS: i64 = 10_000;
/// Most links returned for one passage or chapter (both directions); more are marked `truncated`.
pub const MAX_AT: usize = 500;
/// Most chains.
pub const MAX_CHAINS: i64 = 500;
/// Most members of one chain.
pub const MAX_MEMBERS: usize = 300;
/// Most chain memberships returned for one passage or chapter.
pub const MAX_HITS: usize = 200;
pub const MAX_LABEL: usize = 200;
/// Longest note of a link or member (as the app, `USER_XREF_NOTE_LIMIT`).
pub const MAX_NOTE: usize = 2_000;
pub const MAX_TITLE: usize = 200;
pub const MAX_INTRO: usize = 4_000;
/// Largest `.szchain` file that is read (300 members with the longest notes fit).
pub const MAX_FILE_BYTES: u64 = 1024 * 1024;
pub const FILE_FORMAT: &str = "socinus-studio-chain";
pub const FILE_VERSION: u32 = 1;
pub const EXTENSION: &str = "szchain";
/// Types of a link; `""` = no type.
pub const KINDS: &[&str] = &["", "parallel", "contrast", "fulfilment", "quotation", "theme"];

fn invalid(msg: &str) -> UserError {
    UserError::Invalid(msg.into())
}

/// Whether `id` is a canon id of books 1–66 (chapter 1–150, verse 0–999; verse 0 and 999 stand
/// for the start and end of a whole chapter).
pub fn is_canon(id: i64) -> bool {
    let (book, chapter) = (id / 1_000_000, id / 1000 % 1000);
    (1..=66).contains(&book) && (1..=150).contains(&chapter) && id >= 0
}

/// A passage: two canon ids of one book, end not before start.
pub fn check_range(r: &[i64; 2]) -> Result<()> {
    let [a, b] = *r;
    if !is_canon(a) || !is_canon(b) || a > b || a / 1_000_000 != b / 1_000_000 {
        return Err(invalid("invalid passage"));
    }
    Ok(())
}

/// Own text: trimmed, at most `max` characters, no control characters (line breaks and tabs only
/// where `multiline`).
fn clean_text(s: &str, max: usize, what: &str, required: bool, multiline: bool) -> Result<String> {
    let s = s.trim();
    let bad = |c: char| c.is_control() && !(multiline && (c == '\n' || c == '\t'));
    if (required && s.is_empty()) || s.chars().count() > max || s.chars().any(bad) {
        return Err(invalid(what));
    }
    Ok(s.to_string())
}

// ---- own cross references -----------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CrossLink {
    #[serde(default)]
    pub id: i64,
    pub from: [i64; 2],
    pub to: [i64; 2],
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
}

/// A new or edited link from the UI.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LinkInput {
    pub from: [i64; 2],
    pub to: [i64; 2],
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub note: String,
}

/// Result of [`create`]: the link, and whether it is new (`false`: the same link existed, in either
/// direction, and was left as it was).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Created {
    pub link: CrossLink,
    pub created: bool,
}

/// Links of a passage, both directions, at most [`MAX_AT`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinksAt {
    pub links: Vec<CrossLink>,
    pub truncated: bool,
}

/// A checked input: both passages valid, not the same passage, known type, clean text.
fn check_link(i: &LinkInput) -> Result<LinkInput> {
    check_range(&i.from)?;
    check_range(&i.to)?;
    if i.from == i.to {
        return Err(invalid("a passage cannot link to itself"));
    }
    if !KINDS.contains(&i.kind.as_str()) {
        return Err(invalid("unknown link type"));
    }
    Ok(LinkInput {
        from: i.from,
        to: i.to,
        kind: i.kind.clone(),
        label: clean_text(&i.label, MAX_LABEL, "invalid label", false, false)?,
        note: clean_text(&i.note, MAX_NOTE, "invalid note", false, true)?,
    })
}

const LINK_SELECT: &str = "SELECT id, from_canon, from_canon_end, to_canon, to_canon_end, kind, label, note, created_at, updated_at FROM cross_link";

fn link_row(r: &Row<'_>) -> rusqlite::Result<CrossLink> {
    Ok(CrossLink {
        id: r.get(0)?,
        from: [r.get(1)?, r.get(2)?],
        to: [r.get(3)?, r.get(4)?],
        kind: r.get(5)?,
        label: r.get(6)?,
        note: r.get(7)?,
        created_at: r.get(8)?,
        updated_at: r.get(9)?,
    })
}

pub fn get_link(c: &Connection, id: i64) -> Result<CrossLink> {
    c.query_row(&format!("{LINK_SELECT} WHERE id = ?1"), [id], link_row).optional()?.ok_or(UserError::NotFound)
}

/// The link between the two passages, in either direction.
fn find_link(c: &Connection, a: [i64; 2], b: [i64; 2]) -> Result<Option<CrossLink>> {
    Ok(c.query_row(
        &format!(
            "{LINK_SELECT} WHERE (from_canon = ?1 AND from_canon_end = ?2 AND to_canon = ?3 AND to_canon_end = ?4)
                OR (from_canon = ?3 AND from_canon_end = ?4 AND to_canon = ?1 AND to_canon_end = ?2) ORDER BY id LIMIT 1"
        ),
        params![a[0], a[1], b[0], b[1]],
        link_row,
    )
    .optional()?)
}

pub fn link_count(c: &Connection) -> Result<i64> {
    Ok(c.query_row("SELECT count(*) FROM cross_link", [], |r| r.get(0))?)
}

fn insert_link(c: &Connection, i: &LinkInput, created_at: i64) -> Result<i64> {
    c.execute(
        "INSERT INTO cross_link (from_canon, from_canon_end, to_canon, to_canon_end, kind, label, note, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![i.from[0], i.from[1], i.to[0], i.to[1], i.kind, i.label, i.note, created_at, now_ms()],
    )?;
    Ok(c.last_insert_rowid())
}

/// A new link. The same link (either direction) is not added twice: it is returned unchanged with
/// `created: false`.
pub fn create_link(c: &Connection, input: &LinkInput) -> Result<Created> {
    let i = check_link(input)?;
    if let Some(link) = find_link(c, i.from, i.to)? {
        return Ok(Created { link, created: false });
    }
    if link_count(c)? >= MAX_LINKS {
        return Err(invalid("too many cross references"));
    }
    let id = insert_link(c, &i, now_ms())?;
    Ok(Created { link: get_link(c, id)?, created: true })
}

/// Changes both passages, type, label and note. Refused when the new passages are another link.
pub fn update_link(c: &Connection, id: i64, input: &LinkInput) -> Result<CrossLink> {
    let current = get_link(c, id)?;
    let i = check_link(input)?;
    if find_link(c, i.from, i.to)?.is_some_and(|other| other.id != id) {
        return Err(invalid("this cross reference exists already"));
    }
    if current.from == i.from && current.to == i.to && current.kind == i.kind && current.label == i.label && current.note == i.note {
        return Ok(current);
    }
    c.execute(
        "UPDATE cross_link SET from_canon = ?2, from_canon_end = ?3, to_canon = ?4, to_canon_end = ?5, kind = ?6, label = ?7, note = ?8, updated_at = ?9
          WHERE id = ?1",
        params![id, i.from[0], i.from[1], i.to[0], i.to[1], i.kind, i.label, i.note, now_ms()],
    )?;
    get_link(c, id)
}

pub fn delete_link(c: &Connection, id: i64) -> Result<()> {
    if c.execute("DELETE FROM cross_link WHERE id = ?1", [id])? == 0 {
        return Err(UserError::NotFound);
    }
    Ok(())
}

/// Lower bound of the canon ids a passage touching `[lo, hi]` can start at: a passage stays in one
/// book, so the index is read from the start of `lo`'s book only (not every link before it).
fn book_start(lo: i64) -> i64 {
    lo / 1_000_000 * 1_000_000
}

/// The query range `[lo, hi]` (a verse, a range or a whole chapter `…000`–`…999`).
fn check_query(lo: i64, hi: i64) -> Result<()> {
    check_range(&[lo, hi])
}

/// Links whose start or target touches `[lo, hi]`, ordered by start and target, at most [`MAX_AT`].
pub fn links_at(c: &Connection, lo: i64, hi: i64) -> Result<LinksAt> {
    check_query(lo, hi)?;
    let mut stmt = c.prepare_cached(&format!(
        "{LINK_SELECT} WHERE id IN (
            SELECT id FROM cross_link WHERE from_canon >= ?1 AND from_canon <= ?3 AND from_canon_end >= ?2
            UNION SELECT id FROM cross_link WHERE to_canon >= ?1 AND to_canon <= ?3 AND to_canon_end >= ?2)
         ORDER BY from_canon, from_canon_end, to_canon, to_canon_end, id LIMIT ?4"
    ))?;
    let mut links = stmt.query_map(params![book_start(lo), lo, hi, MAX_AT as i64 + 1], link_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    let truncated = links.len() > MAX_AT;
    links.truncate(MAX_AT);
    Ok(LinksAt { links, truncated })
}

/// Every link (backup; at most [`MAX_LINKS`] exist).
pub fn all_links(c: &Connection) -> Result<Vec<CrossLink>> {
    let mut stmt = c.prepare(&format!("{LINK_SELECT} ORDER BY from_canon, from_canon_end, to_canon, to_canon_end, id LIMIT ?1"))?;
    let rows = stmt.query_map([MAX_LINKS], link_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// What a merge of one link did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Merged {
    Added,
    /// The same link existed; an empty type, label or note took the backup's.
    Updated,
    Same,
    /// Invalid or no room.
    Skipped,
}

/// Backup restore or app import of one link: an invalid one or one past [`MAX_LINKS`] is skipped;
/// the same link (either direction) keeps what it has and only fills an empty type, label or note.
pub fn merge_link(c: &Connection, l: &CrossLink) -> Result<Merged> {
    let input = LinkInput { from: l.from, to: l.to, kind: l.kind.clone(), label: l.label.clone(), note: l.note.clone() };
    let Ok(i) = check_link(&input) else { return Ok(Merged::Skipped) };
    if let Some(existing) = find_link(c, i.from, i.to)? {
        let kind = if existing.kind.is_empty() { i.kind.clone() } else { existing.kind.clone() };
        let label = if existing.label.is_empty() { i.label.clone() } else { existing.label.clone() };
        let note = if existing.note.is_empty() { i.note.clone() } else { existing.note.clone() };
        if kind == existing.kind && label == existing.label && note == existing.note {
            return Ok(Merged::Same);
        }
        c.execute("UPDATE cross_link SET kind = ?2, label = ?3, note = ?4, updated_at = ?5 WHERE id = ?1", params![existing.id, kind, label, note, now_ms()])?;
        return Ok(Merged::Updated);
    }
    if link_count(c)? >= MAX_LINKS {
        return Ok(Merged::Skipped);
    }
    let created_at = if l.created_at > 0 { l.created_at } else { now_ms() };
    insert_link(c, &i, created_at)?;
    Ok(Merged::Added)
}

// ---- chains -------------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChainMember {
    pub id: i64,
    pub range: [i64; 2],
    pub note: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Chain {
    pub id: i64,
    pub title: String,
    pub intro: String,
    pub members: Vec<ChainMember>,
    pub created_at: i64,
    pub updated_at: i64,
}

/// A chain in the list (no members).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChainSummary {
    pub id: i64,
    pub title: String,
    pub intro: String,
    pub member_count: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MemberInput {
    pub range: [i64; 2],
    #[serde(default)]
    pub note: String,
}

/// A new chain (from the UI, a share file or a backup).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChainInput {
    pub title: String,
    #[serde(default)]
    pub intro: String,
    #[serde(default)]
    pub members: Vec<MemberInput>,
}

/// Where a passage stands in a chain: member `index` (from 0) of `total`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChainHit {
    pub chain_id: i64,
    pub title: String,
    pub member_id: i64,
    pub range: [i64; 2],
    pub index: i64,
    pub total: i64,
}

fn check_member(m: &MemberInput) -> Result<MemberInput> {
    check_range(&m.range)?;
    Ok(MemberInput { range: m.range, note: clean_text(&m.note, MAX_NOTE, "invalid note", false, true)? })
}

fn members(c: &Connection, chain_id: i64) -> Result<Vec<ChainMember>> {
    let mut stmt = c.prepare_cached("SELECT id, canon_from, canon_to, note FROM chain_member WHERE chain_id = ?1 ORDER BY position, id LIMIT ?2")?;
    let rows = stmt
        .query_map(params![chain_id, MAX_MEMBERS as i64], |r| Ok(ChainMember { id: r.get(0)?, range: [r.get(1)?, r.get(2)?], note: r.get(3)? }))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// One chain with its members in order.
pub fn get_chain(c: &Connection, id: i64) -> Result<Chain> {
    let mut chain = c
        .query_row("SELECT id, title, intro, created_at, updated_at FROM chain WHERE id = ?1", [id], |r| {
            Ok(Chain { id: r.get(0)?, title: r.get(1)?, intro: r.get(2)?, created_at: r.get(3)?, updated_at: r.get(4)?, members: Vec::new() })
        })
        .optional()?
        .ok_or(UserError::NotFound)?;
    chain.members = members(c, id)?;
    Ok(chain)
}

/// All chains by title (at most [`MAX_CHAINS`] exist).
pub fn list_chains(c: &Connection) -> Result<Vec<ChainSummary>> {
    let mut stmt = c.prepare(
        "SELECT id, title, intro, updated_at, (SELECT count(*) FROM chain_member m WHERE m.chain_id = chain.id)
           FROM chain ORDER BY title COLLATE NOCASE, id LIMIT ?1",
    )?;
    let rows = stmt
        .query_map([MAX_CHAINS], |r| Ok(ChainSummary { id: r.get(0)?, title: r.get(1)?, intro: r.get(2)?, updated_at: r.get(3)?, member_count: r.get(4)? }))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn touch(c: &Connection, id: i64) -> Result<()> {
    if c.execute("UPDATE chain SET updated_at = ?2 WHERE id = ?1", params![id, now_ms()])? == 0 {
        return Err(UserError::NotFound);
    }
    Ok(())
}

fn renumber(c: &Connection, chain_id: i64, ids: &[i64]) -> Result<()> {
    let mut stmt = c.prepare_cached("UPDATE chain_member SET position = ?3 WHERE id = ?1 AND chain_id = ?2 AND position IS NOT ?3")?;
    for (i, id) in ids.iter().enumerate() {
        stmt.execute(params![id, chain_id, i as i64])?;
    }
    Ok(())
}

fn insert_member(c: &Connection, chain_id: i64, position: i64, m: &MemberInput) -> Result<i64> {
    c.execute(
        "INSERT INTO chain_member (chain_id, position, canon_from, canon_to, note) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![chain_id, position, m.range[0], m.range[1], m.note],
    )?;
    Ok(c.last_insert_rowid())
}

/// A checked chain input (title, introduction, every member, bounds).
fn check_chain(input: &ChainInput) -> Result<ChainInput> {
    if input.members.len() > MAX_MEMBERS {
        return Err(invalid("too many passages in the chain"));
    }
    Ok(ChainInput {
        title: clean_text(&input.title, MAX_TITLE, "invalid title", true, false)?,
        intro: clean_text(&input.intro, MAX_INTRO, "invalid introduction", false, true)?,
        members: input.members.iter().map(check_member).collect::<Result<Vec<_>>>()?,
    })
}

pub fn create_chain(c: &Connection, input: &ChainInput) -> Result<Chain> {
    let input = check_chain(input)?;
    let count: i64 = c.query_row("SELECT count(*) FROM chain", [], |r| r.get(0))?;
    if count >= MAX_CHAINS {
        return Err(invalid("too many chains"));
    }
    let now = now_ms();
    c.execute("INSERT INTO chain (title, intro, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)", params![input.title, input.intro, now])?;
    let id = c.last_insert_rowid();
    for (i, m) in input.members.iter().enumerate() {
        insert_member(c, id, i as i64, m)?;
    }
    get_chain(c, id)
}

/// Title and introduction.
pub fn update_chain(c: &Connection, id: i64, title: &str, intro: &str) -> Result<Chain> {
    let current = get_chain(c, id)?;
    let title = clean_text(title, MAX_TITLE, "invalid title", true, false)?;
    let intro = clean_text(intro, MAX_INTRO, "invalid introduction", false, true)?;
    if title == current.title && intro == current.intro {
        return Ok(current);
    }
    c.execute("UPDATE chain SET title = ?2, intro = ?3, updated_at = ?4 WHERE id = ?1", params![id, title, intro, now_ms()])?;
    get_chain(c, id)
}

pub fn delete_chain(c: &Connection, id: i64) -> Result<()> {
    if c.execute("DELETE FROM chain WHERE id = ?1", [id])? == 0 {
        return Err(UserError::NotFound);
    }
    Ok(())
}

/// Adds a passage at `at` (end when `None` or past the end).
pub fn add_member(c: &Connection, chain_id: i64, m: &MemberInput, at: Option<usize>) -> Result<Chain> {
    let current = get_chain(c, chain_id)?;
    if current.members.len() >= MAX_MEMBERS {
        return Err(invalid("too many passages in the chain"));
    }
    let m = check_member(m)?;
    let at = at.unwrap_or(usize::MAX).min(current.members.len());
    let id = insert_member(c, chain_id, at as i64, &m)?;
    let mut ids: Vec<i64> = current.members.iter().map(|x| x.id).collect();
    ids.insert(at, id);
    renumber(c, chain_id, &ids)?;
    touch(c, chain_id)?;
    get_chain(c, chain_id)
}

fn chain_of_member(c: &Connection, member_id: i64) -> Result<i64> {
    c.query_row("SELECT chain_id FROM chain_member WHERE id = ?1", [member_id], |r| r.get(0)).optional()?.ok_or(UserError::NotFound)
}

/// Passage and note of a member.
pub fn update_member(c: &Connection, member_id: i64, m: &MemberInput) -> Result<Chain> {
    let chain_id = chain_of_member(c, member_id)?;
    let m = check_member(m)?;
    let changed = c.execute(
        "UPDATE chain_member SET canon_from = ?2, canon_to = ?3, note = ?4
          WHERE id = ?1 AND (canon_from IS NOT ?2 OR canon_to IS NOT ?3 OR note IS NOT ?4)",
        params![member_id, m.range[0], m.range[1], m.note],
    )?;
    if changed > 0 {
        touch(c, chain_id)?;
    }
    get_chain(c, chain_id)
}

pub fn delete_member(c: &Connection, member_id: i64) -> Result<Chain> {
    let chain_id = chain_of_member(c, member_id)?;
    c.execute("DELETE FROM chain_member WHERE id = ?1", [member_id])?;
    let ids: Vec<i64> = members(c, chain_id)?.iter().map(|m| m.id).collect();
    renumber(c, chain_id, &ids)?;
    touch(c, chain_id)?;
    get_chain(c, chain_id)
}

/// New order of the members: `ids` must be exactly the chain's members.
pub fn reorder_members(c: &Connection, chain_id: i64, ids: &[i64]) -> Result<Chain> {
    let current = get_chain(c, chain_id)?;
    let mut have: Vec<i64> = current.members.iter().map(|m| m.id).collect();
    let mut want = ids.to_vec();
    have.sort_unstable();
    want.sort_unstable();
    if have != want {
        return Err(invalid("the order must name every passage of the chain once"));
    }
    if current.members.iter().map(|m| m.id).eq(ids.iter().copied()) {
        return Ok(current);
    }
    renumber(c, chain_id, ids)?;
    touch(c, chain_id)?;
    get_chain(c, chain_id)
}

/// The chains whose members touch `[lo, hi]`, with each member's place (`index` of `total`), by
/// chain title and place, at most [`MAX_HITS`].
pub fn chains_at(c: &Connection, lo: i64, hi: i64) -> Result<Vec<ChainHit>> {
    check_query(lo, hi)?;
    let mut stmt = c.prepare_cached(
        "SELECT m.chain_id, ch.title, m.id, m.canon_from, m.canon_to,
                (SELECT count(*) FROM chain_member o WHERE o.chain_id = m.chain_id AND (o.position < m.position OR (o.position = m.position AND o.id < m.id))),
                (SELECT count(*) FROM chain_member o WHERE o.chain_id = m.chain_id)
           FROM chain_member m JOIN chain ch ON ch.id = m.chain_id
          WHERE m.canon_from >= ?1 AND m.canon_from <= ?3 AND m.canon_to >= ?2
          ORDER BY ch.title COLLATE NOCASE, m.chain_id, m.position, m.id LIMIT ?4",
    )?;
    let rows = stmt
        .query_map(params![book_start(lo), lo, hi, MAX_HITS as i64], |r| {
            Ok(ChainHit { chain_id: r.get(0)?, title: r.get(1)?, member_id: r.get(2)?, range: [r.get(3)?, r.get(4)?], index: r.get(5)?, total: r.get(6)? })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// Every chain with members (backup).
pub fn all_chains(c: &Connection) -> Result<Vec<Chain>> {
    let ids: Vec<i64> = {
        let mut stmt = c.prepare("SELECT id FROM chain ORDER BY created_at, id LIMIT ?1")?;
        let rows = stmt.query_map([MAX_CHAINS], |r| r.get(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        rows
    };
    ids.into_iter().map(|id| get_chain(c, id)).collect()
}

fn inputs_of(chain: &Chain) -> Vec<MemberInput> {
    chain.members.iter().map(|m| MemberInput { range: m.range, note: m.note.clone() }).collect()
}

/// Backup restore of one chain: the same chain (title and members) is not added again (`Same`); an
/// invalid one, or one past [`MAX_CHAINS`], is skipped.
pub fn merge_chain(c: &Connection, chain: &Chain) -> Result<Merged> {
    let input = ChainInput { title: chain.title.clone(), intro: chain.intro.clone(), members: inputs_of(chain) };
    let Ok(checked) = check_chain(&input) else { return Ok(Merged::Skipped) };
    // Only chains with the same title are compared (not every chain once per backup entry).
    let same_title: Vec<i64> = {
        let mut stmt = c.prepare("SELECT id FROM chain WHERE title = ?1")?;
        let rows = stmt.query_map([&checked.title], |r| r.get(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        rows
    };
    for id in same_title {
        if inputs_of(&get_chain(c, id)?) == checked.members {
            return Ok(Merged::Same);
        }
    }
    match create_chain(c, &checked) {
        Ok(created) => {
            if chain.created_at > 0 {
                c.execute("UPDATE chain SET created_at = ?2 WHERE id = ?1", params![created.id, chain.created_at])?;
            }
            Ok(Merged::Added)
        }
        Err(UserError::Invalid(_)) => Ok(Merged::Skipped),
        Err(other) => Err(other),
    }
}

// ---- share file (.szchain) ----------------------------------------------------------------------

/// The share file: references and own text only.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChainFile {
    pub format: String,
    pub version: u32,
    #[serde(default)]
    pub generator: String,
    #[serde(default)]
    pub created_at: i64,
    pub chain: ChainInput,
}

pub fn to_file(c: &Connection, id: i64, generator: &str) -> Result<Vec<u8>> {
    let chain = get_chain(c, id)?;
    let file = ChainFile {
        format: FILE_FORMAT.into(),
        version: FILE_VERSION,
        generator: generator.chars().take(80).collect(),
        created_at: now_ms(),
        chain: ChainInput { title: chain.title.clone(), intro: chain.intro.clone(), members: inputs_of(&chain) },
    };
    serde_json::to_vec_pretty(&file).map_err(|e| UserError::Format(e.to_string()))
}

/// Reads and checks a share file (size, format, version, every bound; unknown fields refused).
pub fn parse_file(bytes: &[u8]) -> Result<ChainInput> {
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return Err(invalid("the chain file is too large"));
    }
    let file: ChainFile = serde_json::from_slice(bytes).map_err(|e| UserError::Format(format!("not a chain file: {e}")))?;
    if file.format != FILE_FORMAT {
        return Err(UserError::Format("not a chain file".into()));
    }
    if file.version != FILE_VERSION {
        return Err(UserError::Format(format!("unsupported chain file version {}", file.version)));
    }
    check_chain(&file.chain)
}

/// Imports a share file as a new chain (call inside one undo action).
pub fn from_file(c: &Connection, bytes: &[u8]) -> Result<Chain> {
    let input = parse_file(bytes)?;
    create_chain(c, &input)
}

#[cfg(test)]
mod tests;
