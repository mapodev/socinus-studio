//! Nave's Topical Bible (V040 feature 9): topic search, one topic with its references grouped by
//! sub-topic, and the topics of a passage. Doctrinal topics carry a flag (the UI shows "the
//! editor's view of 1896") and every topic lists the dispute dossiers on its verses.

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use super::{overlap_params, overlap_where};
use crate::commands::context::{all_dossiers, DossierLink};
use crate::content::open::SCHEMA;
use crate::content::Result;

/// References of one topic (the largest, JESUS, THE CHRIST, has about 2,000).
pub const MAX_REFS: i64 = 4000;
/// Search hits at most.
pub const MAX_HITS: i64 = 50;
/// Topics of one passage at most.
pub const MAX_AT: i64 = 40;

/// Topics on doctrines where the Socinian reading differs from the editor's (Nave 1896): shown with
/// the notice "the editor's view" and the dossier links.
pub const DOCTRINAL: &[&str] = &[
    "TRINITY",
    "ANGEL (HOLY TRINITY)",
    "DIVINITY OF CHRIST",
    "JESUS, THE CHRIST",
    "CHRIST",
    "NAMES OF JESUS",
    "INCARNATION",
    "MESSIAH",
    "GOD",
    "HOLY SPIRIT",
    "ATONEMENT",
    "REDEMPTION",
    "PLAN OF SALVATION",
    "SALVATION",
    "JUSTIFICATION",
    "REGENERATION",
    "PREDESTINATION",
    "ELECTION",
    "CHOSEN, OR ELECTED",
    "AGENCY, FREE MORAL",
    "FREE-WILL",
    "SIN",
    "SOUL",
    "IMMORTALITY",
    "HELL",
    "BAPTISM",
    "LORD'S SUPPER",
    "EUCHARIST (THE LORD'S SUPPER)",
    "WORD OF GOD",
];

pub fn is_doctrinal(topic: &str) -> bool {
    DOCTRINAL.contains(&topic.trim())
}

#[derive(Serialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TopicHit {
    pub id: i64,
    pub topic: String,
    pub refs: i64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RefGroup {
    /// The editor's sub-heading (empty for references directly under the topic).
    pub subtopic: String,
    /// `[from, to]` canon ranges.
    pub refs: Vec<[i64; 2]>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Topic {
    pub id: i64,
    pub topic: String,
    pub see_also: Vec<TopicHit>,
    /// Names of cross-topics not found as entries.
    pub see_also_missing: Vec<String>,
    pub groups: Vec<RefGroup>,
    pub total: i64,
    pub truncated: bool,
    pub doctrinal: bool,
    /// Dispute dossiers on verses of the topic.
    pub dossiers: Vec<DossierLink>,
}

/// Topics by name: prefix matches first, then contained matches (case-insensitive).
pub fn search_in(c: &Connection, query: &str, limit: i64) -> Result<Vec<TopicHit>> {
    let q = query.trim().replace(['%', '_', '\\'], " ");
    let q = q.trim();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    let limit = limit.clamp(1, MAX_HITS);
    let mut stmt = c.prepare_cached(&format!(
        "SELECT id, topic, refs FROM {SCHEMA}.nave_topic WHERE topic LIKE ?1 OR topic LIKE ?2
          ORDER BY CASE WHEN topic LIKE ?1 THEN 0 ELSE 1 END, refs = 0, topic COLLATE NOCASE LIMIT ?3"
    ))?;
    let rows = stmt.query_map(params![format!("{q}%"), format!("%{q}%"), limit], |r| Ok(TopicHit { id: r.get(0)?, topic: r.get(1)?, refs: r.get(2)? }))?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

/// One topic with its references (at most [`MAX_REFS`]), cross-topics and dossiers.
pub fn topic_in(c: &Connection, id: i64, ui_lang: &str) -> Result<Option<Topic>> {
    let Some((topic, see, total)) = c
        .query_row(&format!("SELECT topic, see_also, refs FROM {SCHEMA}.nave_topic WHERE id = ?1"), [id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?))
        })
        .optional()?
    else {
        return Ok(None);
    };
    let mut groups: Vec<RefGroup> = Vec::new();
    let mut read: i64 = 0;
    // Repeated rows Nave lists twice under one subtopic: not shown, so not counted either.
    let mut repeats: i64 = 0;
    {
        let mut stmt = c.prepare_cached(&format!("SELECT subtopic, canon_from, canon_to FROM {SCHEMA}.nave_ref WHERE topic_id = ?1 ORDER BY ord LIMIT ?2"))?;
        let rows = stmt.query_map(params![id, MAX_REFS], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?)))?;
        for row in rows {
            let (sub, from, to) = row?;
            read += 1;
            match groups.last_mut() {
                // Nave repeats a few references under the same subtopic (Acts 3:23): shown once.
                Some(g) if g.subtopic == sub => {
                    if g.refs.contains(&[from, to]) {
                        repeats += 1;
                    } else {
                        g.refs.push([from, to]);
                    }
                }
                _ => groups.push(RefGroup { subtopic: sub, refs: vec![[from, to]] }),
            }
        }
    }
    let names: Vec<String> = serde_json::from_str(&see).unwrap_or_default();
    let mut see_also = Vec::new();
    let mut see_also_missing = Vec::new();
    {
        let mut stmt = c.prepare_cached(&format!("SELECT id, topic, refs FROM {SCHEMA}.nave_topic WHERE topic = ?1 COLLATE NOCASE ORDER BY id LIMIT 1"))?;
        for n in names.iter().take(60) {
            match stmt.query_row([n.trim()], |r| Ok(TopicHit { id: r.get(0)?, topic: r.get(1)?, refs: r.get(2)? })).optional()? {
                // Nave spells some cross references twice ("FAITH", "Faith"): one chip per topic.
                Some(h) if h.id != id && !see_also.iter().any(|s: &TopicHit| s.id == h.id) => see_also.push(h),
                Some(_) => {}
                None => see_also_missing.push(n.clone()),
            }
        }
    }
    let dossiers = all_dossiers(ui_lang)
        .into_iter()
        .filter(|d| groups.iter().flat_map(|g| g.refs.iter()).any(|[a, b]| *a <= d.canon_to && *b >= d.canon_from))
        .collect();
    let truncated = read < total;
    // `refs` of the topic row counts raw rows; the total shown leaves out the repeats read.
    let total = total - repeats;
    Ok(Some(Topic { id, doctrinal: is_doctrinal(&topic), topic, see_also, see_also_missing, groups, total, truncated, dossiers }))
}

/// Topics whose references overlap [from, to], the most specific (fewest references) first.
pub fn topics_at(c: &Connection, from: i64, to: i64, limit: i64) -> Result<Vec<TopicHit>> {
    let mut stmt = c.prepare_cached(&format!(
        "SELECT t.id, t.topic, t.refs FROM {SCHEMA}.nave_topic t
          WHERE t.id IN (SELECT r.topic_id FROM {SCHEMA}.nave_ref r WHERE {})
          ORDER BY t.refs, t.topic LIMIT ?4",
        overlap_where("r.")
    ))?;
    let [a, b, span] = overlap_params(c, from, to)?;
    let rows = stmt.query_map(params![a, b, span, limit.clamp(1, MAX_AT)], |r| Ok(TopicHit { id: r.get(0)?, topic: r.get(1)?, refs: r.get(2)? }))?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}
