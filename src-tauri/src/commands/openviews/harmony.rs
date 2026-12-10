//! Gospel synopsis and OT parallel books (V040 feature 8: Robertson 1922, Crockett 1897) and the OT
//! quotations in the NT (feature 10: Swete 1900, Toy 1884). Only references leave here; the texts
//! of the columns are read per column through `lookup_verses` (protected editions guarded).

use rusqlite::{params, Connection};
use serde::Serialize;

use super::{overlap_params, overlap_where};
use crate::content::open::SCHEMA;
use crate::content::open_study::{CROCKETT, ROBERTSON};
use crate::content::{ContentError, Result};

/// Sections listed for one verse (a verse sits in one or two sections, a few in more).
pub const MAX_SECTIONS_AT: i64 = 20;
/// Quotations listed for one passage (the whole table has 321 rows).
pub const MAX_QUOTES: i64 = 400;

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SectionRef {
    /// `mt`, `mk`, `lk`, `jn`, `other` (Robertson) or `samkgs`, `chr`, `other` (Crockett).
    pub col: String,
    pub from: i64,
    pub to: i64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Section {
    pub id: i64,
    pub harmony: String,
    pub no: String,
    pub part: String,
    pub title: String,
    pub notes: String,
    pub refs: Vec<SectionRef>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SectionHit {
    pub id: i64,
    pub harmony: String,
    pub no: String,
    pub title: String,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Quote {
    pub id: i64,
    pub nt_from: i64,
    pub nt_to: i64,
    /// OT passage in English (KJV) numbering = canon positions.
    pub ot_from: i64,
    pub ot_to: i64,
    /// The passages of each side (`[from, to]` canon ranges; the fields above are their hull).
    pub nt_refs: Vec<[i64; 2]>,
    pub ot_refs: Vec<[i64; 2]>,
    /// Masoretic numbering where it differs (OSIS, as given by the table), else empty.
    pub ot_mt: String,
    /// LXX numbering where it differs (OSIS), else empty.
    pub lxx: String,
    /// `both`, `swete` or `toy`.
    pub source: String,
    pub swete_page: String,
    pub notes: String,
}

fn check_harmony(h: &str) -> Result<()> {
    if h == ROBERTSON || h == CROCKETT {
        Ok(())
    } else {
        Err(ContentError::Other(format!("unknown harmony {h}")))
    }
}

/// All sections of one harmony with their references (185 resp. 255 rows, references only).
pub fn sections_in(c: &Connection, harmony: &str) -> Result<Vec<Section>> {
    check_harmony(harmony)?;
    let mut stmt = c.prepare_cached(&format!("SELECT id, no, part, title, notes FROM {SCHEMA}.harmony_section WHERE harmony = ?1 ORDER BY ord"))?;
    let mut out: Vec<Section> = stmt
        .query_map([harmony], |r| {
            Ok(Section { id: r.get(0)?, harmony: harmony.to_string(), no: r.get(1)?, part: r.get(2)?, title: r.get(3)?, notes: r.get(4)?, refs: Vec::new() })
        })?
        .collect::<std::result::Result<_, _>>()?;
    let mut refs = c.prepare_cached(&format!(
        "SELECT r.section_id, r.col, r.canon_from, r.canon_to FROM {SCHEMA}.harmony_ref r JOIN {SCHEMA}.harmony_section s ON s.id = r.section_id
          WHERE s.harmony = ?1 ORDER BY r.section_id, r.col, r.ord"
    ))?;
    let rows = refs.query_map([harmony], |r| Ok((r.get::<_, i64>(0)?, SectionRef { col: r.get(1)?, from: r.get(2)?, to: r.get(3)? })))?;
    for row in rows {
        let (id, re) = row?;
        if let Some(s) = out.iter_mut().find(|s| s.id == id) {
            s.refs.push(re);
        }
    }
    Ok(out)
}

/// Sections of both harmonies whose passages overlap [from, to].
pub fn sections_at(c: &Connection, from: i64, to: i64) -> Result<Vec<SectionHit>> {
    let mut stmt = c.prepare_cached(&format!(
        "SELECT DISTINCT s.id, s.harmony, s.no, s.title, s.ord FROM {SCHEMA}.harmony_ref r JOIN {SCHEMA}.harmony_section s ON s.id = r.section_id
          WHERE {} ORDER BY s.harmony DESC, s.ord LIMIT ?4",
        overlap_where("r.")
    ))?;
    let [a, b, span] = overlap_params(c, from, to)?;
    let rows = stmt.query_map(params![a, b, span, MAX_SECTIONS_AT], |r| Ok(SectionHit { id: r.get(0)?, harmony: r.get(1)?, no: r.get(2)?, title: r.get(3)? }))?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

/// OT quotations whose NT or OT passage overlaps `range`; the whole table without a range.
pub fn quotes_in(c: &Connection, range: Option<(i64, i64)>) -> Result<Vec<Quote>> {
    let map = |r: &rusqlite::Row<'_>| {
        Ok(Quote {
            id: r.get(0)?,
            nt_from: r.get(1)?,
            nt_to: r.get(2)?,
            ot_from: r.get(3)?,
            ot_to: r.get(4)?,
            nt_refs: serde_json::from_str(&r.get::<_, String>(5)?).unwrap_or_default(),
            ot_refs: serde_json::from_str(&r.get::<_, String>(6)?).unwrap_or_default(),
            ot_mt: r.get(7)?,
            lxx: r.get(8)?,
            source: r.get(9)?,
            swete_page: r.get(10)?,
            notes: r.get(11)?,
        })
    };
    let cols = "id, nt_from, nt_to, ot_from, ot_to, nt_refs, ot_refs, ot_mt, lxx, source, swete_page, notes";
    // The whole table is small (321 rows): filter on the single passages, not the hulls (a hull
    // of `Deut 32:43; Ps 97:7` must not match Joshua).
    let mut stmt = c.prepare_cached(&format!("SELECT {cols} FROM {SCHEMA}.ot_quote ORDER BY nt_from, ot_from LIMIT ?1"))?;
    let rows = stmt.query_map([MAX_QUOTES], map)?;
    let all: Vec<Quote> = rows.collect::<std::result::Result<_, _>>()?;
    Ok(match range {
        Some((from, to)) => all.into_iter().filter(|q| q.nt_refs.iter().chain(&q.ot_refs).any(|[a, b]| *a <= to && *b >= from)).collect(),
        None => all,
    })
}
