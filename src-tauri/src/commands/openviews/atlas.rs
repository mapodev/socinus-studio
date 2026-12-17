//! Bible atlas (V040 feature 7): the base map as SVG path data in lon/−lat units, the biblical
//! places with their verse counts, the Socinian places with notes, and the places of a passage.

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use crate::content::open::SCHEMA;
use crate::content::Result;

/// Verses listed for one place (Jerusalem has about 800).
pub const MAX_PLACE_VERSES: i64 = 3000;
/// (place, verse) pairs returned for one passage (a whole chapter of Joshua stays far below).
pub const MAX_AT: i64 = 600;

#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct BasemapPath {
    pub layer: String,
    pub path: String,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    pub id: String,
    pub name: String,
    pub types: String,
    /// `None` when the source point comes from OpenStreetMap geometry (not shipped).
    pub lon: Option<f64>,
    pub lat: Option<f64>,
    pub verses: i64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SocinianPlace {
    pub id: String,
    pub name: String,
    pub name_hist: String,
    pub lon: f64,
    pub lat: f64,
    pub note: String,
    pub source: String,
}

#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct AtlasMap {
    pub available: bool,
    pub basemap: Vec<BasemapPath>,
    pub places: Vec<Place>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PlaceDetail {
    pub id: String,
    pub name: String,
    pub types: String,
    pub lon: Option<f64>,
    pub lat: Option<f64>,
    pub url: String,
    pub canon_ids: Vec<i64>,
    /// More verses exist than were returned.
    pub more: bool,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PlaceHit {
    pub id: String,
    pub name: String,
    pub lon: Option<f64>,
    pub lat: Option<f64>,
    /// Verses of the passage that name the place.
    pub canon_ids: Vec<i64>,
}

fn lang_col(lang: &str) -> &'static str {
    match lang {
        "de" => "de",
        "pl" => "pl",
        _ => "en",
    }
}

/// The language-independent map (fixed size: ~1,000 outlines with ~1.3 MB of path data, ~1,340
/// places): the app loads it once per session, the Socinian places per language
/// ([`socinian_in`]).
pub fn map_in(c: &Connection) -> Result<AtlasMap> {
    let basemap = {
        let mut stmt = c.prepare_cached(&format!(
            "SELECT layer, path FROM {SCHEMA}.geo_basemap ORDER BY CASE layer WHEN 'land' THEN 0 WHEN 'lake' THEN 1 WHEN 'coast' THEN 2 ELSE 3 END, id"
        ))?;
        let rows = stmt.query_map([], |r| Ok(BasemapPath { layer: r.get(0)?, path: r.get(1)? }))?;
        rows.collect::<std::result::Result<Vec<_>, _>>()?
    };
    let places = {
        let mut stmt = c.prepare_cached(&format!(
            "SELECT p.id, p.name, p.types, p.lon, p.lat, (SELECT count(*) FROM {SCHEMA}.geo_place_verse v WHERE v.place_id = p.id)
               FROM {SCHEMA}.geo_place p ORDER BY p.name"
        ))?;
        let rows = stmt.query_map([], |r| Ok(Place { id: r.get(0)?, name: r.get(1)?, types: r.get(2)?, lon: r.get(3)?, lat: r.get(4)?, verses: r.get(5)? }))?;
        rows.collect::<std::result::Result<Vec<_>, _>>()?
    };
    Ok(AtlasMap { available: true, basemap, places })
}

/// The Socinian places with name and note in `lang` (21 rows; empty without the table).
pub fn socinian_in(c: &Connection, lang: &str) -> Result<Vec<SocinianPlace>> {
    let socinian = if super::has_table(c, "geo_socinian")? {
        let l = lang_col(lang);
        let mut stmt = c.prepare_cached(&format!("SELECT id, name_{l}, name_hist, lon, lat, note_{l}, source FROM {SCHEMA}.geo_socinian ORDER BY rowid"))?;
        let rows = stmt.query_map([], |r| {
            Ok(SocinianPlace { id: r.get(0)?, name: r.get(1)?, name_hist: r.get(2)?, lon: r.get(3)?, lat: r.get(4)?, note: r.get(5)?, source: r.get(6)? })
        })?;
        rows.collect::<std::result::Result<Vec<_>, _>>()?
    } else {
        Vec::new()
    };
    Ok(socinian)
}

/// One place with its verses (at most [`MAX_PLACE_VERSES`]).
pub fn place_in(c: &Connection, id: &str) -> Result<Option<PlaceDetail>> {
    let Some((name, types, lon, lat, url)) = c
        .query_row(&format!("SELECT name, types, lon, lat, url FROM {SCHEMA}.geo_place WHERE id = ?1"), [id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get(2)?, r.get(3)?, r.get::<_, String>(4)?))
        })
        .optional()?
    else {
        return Ok(None);
    };
    let mut stmt = c.prepare_cached(&format!("SELECT canon_id FROM {SCHEMA}.geo_place_verse WHERE place_id = ?1 ORDER BY canon_id LIMIT ?2"))?;
    let mut canon_ids: Vec<i64> = stmt.query_map(params![id, MAX_PLACE_VERSES + 1], |r| r.get(0))?.collect::<std::result::Result<_, _>>()?;
    let more = canon_ids.len() as i64 > MAX_PLACE_VERSES;
    canon_ids.truncate(MAX_PLACE_VERSES as usize);
    Ok(Some(PlaceDetail { id: id.to_string(), name, types, lon, lat, url, canon_ids, more }))
}

/// Places named in [from, to], in order of their first verse.
pub fn places_at(c: &Connection, from: i64, to: i64) -> Result<Vec<PlaceHit>> {
    let mut stmt = c.prepare_cached(&format!(
        "SELECT v.place_id, p.name, p.lon, p.lat, v.canon_id FROM {SCHEMA}.geo_place_verse v JOIN {SCHEMA}.geo_place p ON p.id = v.place_id
          WHERE v.canon_id BETWEEN ?1 AND ?2 ORDER BY v.canon_id, p.name LIMIT ?3"
    ))?;
    let rows = stmt.query_map(params![from, to, MAX_AT], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<f64>>(2)?, r.get::<_, Option<f64>>(3)?, r.get::<_, i64>(4)?))
    })?;
    let mut out: Vec<PlaceHit> = Vec::new();
    for row in rows {
        let (id, name, lon, lat, canon) = row?;
        match out.iter_mut().find(|p| p.id == id) {
            Some(p) => p.canon_ids.push(canon),
            None => out.push(PlaceHit { id, name, lon, lat, canon_ids: vec![canon] }),
        }
    }
    Ok(out)
}
