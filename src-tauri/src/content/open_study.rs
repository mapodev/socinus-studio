//! Study datasets of the open data package (V040 features 7–10, ADR 0006): the Bible atlas
//! (OpenBible.info places, a Natural Earth base map, the Socinian places), the Gospel harmony of
//! A. T. Robertson and the Samuel/Kings ↔ Chronicles harmony of W. D. Crockett, Nave's Topical
//! Bible and the table of OT quotations in the NT (Swete, Toy). All are CC BY 4.0, CC0 or public
//! domain and live in `open.sqlite` next to the lexica, with a row each in its `license` table.
//!
//! The package builder reads the normalised files of `scripts/open-data/build.py`
//! (`<dir>/atlas/`, `nave/`, `harmonie/`, `parallelen/`, `zitate/`); references become canon ranges
//! (`book·10⁶ + chapter·10³ + verse`, a whole chapter = verses 1–999). No OpenStreetMap geometry
//! is taken: places whose point comes from OpenStreetMap keep their verses but no coordinate.

use std::fs;
use std::path::Path;

use rusqlite::{params, Connection};

use crate::modules::canon::{canon_id, osis_book};

/// Dataset ids (rows of the `license` table, `open::DATASETS`).
pub const OPENBIBLE: &str = "openbible-places";
pub const NATURAL_EARTH: &str = "natural-earth";
pub const SOCINIAN: &str = "socinian-places";
pub const NAVE: &str = "nave";
pub const ROBERTSON: &str = "robertson-harmony";
pub const CROCKETT: &str = "crockett-harmony";
pub const QUOTES: &str = "ot-quotations";

/// `meta` key: the longest reference span of the study tables (bounds the overlap queries).
pub const MAX_SPAN_KEY: &str = "study_max_span";

pub fn create_tables(open: &Connection) -> rusqlite::Result<()> {
    open.execute_batch(
        "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS geo_place (
            id    TEXT PRIMARY KEY,
            name  TEXT NOT NULL,
            types TEXT NOT NULL,
            lon   REAL,
            lat   REAL,
            score INTEGER,
            url   TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS geo_place_verse (
            place_id TEXT NOT NULL,
            canon_id INTEGER NOT NULL,
            PRIMARY KEY (place_id, canon_id)
         ) WITHOUT ROWID;
         CREATE INDEX IF NOT EXISTS geo_place_verse_canon_idx ON geo_place_verse (canon_id, place_id);
         CREATE TABLE IF NOT EXISTS geo_socinian (
            id        TEXT PRIMARY KEY,
            lon       REAL NOT NULL,
            lat       REAL NOT NULL,
            name_hist TEXT NOT NULL,
            name_de   TEXT NOT NULL,
            name_en   TEXT NOT NULL,
            name_pl   TEXT NOT NULL,
            note_de   TEXT NOT NULL,
            note_en   TEXT NOT NULL,
            note_pl   TEXT NOT NULL,
            source    TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS geo_basemap (
            id    INTEGER PRIMARY KEY,
            layer TEXT NOT NULL,
            name  TEXT NOT NULL,
            path  TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS harmony_section (
            id      INTEGER PRIMARY KEY,
            harmony TEXT NOT NULL,
            ord     INTEGER NOT NULL,
            no      TEXT NOT NULL,
            part    TEXT NOT NULL,
            title   TEXT NOT NULL,
            notes   TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS harmony_ref (
            section_id INTEGER NOT NULL,
            col        TEXT NOT NULL,
            ord        INTEGER NOT NULL,
            canon_from INTEGER NOT NULL,
            canon_to   INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS harmony_ref_section_idx ON harmony_ref (section_id, col, ord);
         CREATE INDEX IF NOT EXISTS harmony_ref_canon_idx ON harmony_ref (canon_from, canon_to, section_id);
         CREATE TABLE IF NOT EXISTS nave_topic (
            id       INTEGER PRIMARY KEY,
            topic    TEXT NOT NULL,
            see_also TEXT NOT NULL,
            refs     INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS nave_topic_name_idx ON nave_topic (topic COLLATE NOCASE);
         CREATE TABLE IF NOT EXISTS nave_ref (
            topic_id   INTEGER NOT NULL,
            ord        INTEGER NOT NULL,
            subtopic   TEXT NOT NULL,
            canon_from INTEGER NOT NULL,
            canon_to   INTEGER NOT NULL,
            PRIMARY KEY (topic_id, ord)
         ) WITHOUT ROWID;
         CREATE INDEX IF NOT EXISTS nave_ref_canon_idx ON nave_ref (canon_from, canon_to, topic_id);
         CREATE TABLE IF NOT EXISTS ot_quote (
            id         INTEGER PRIMARY KEY,
            nt_from    INTEGER NOT NULL,
            nt_to      INTEGER NOT NULL,
            ot_from    INTEGER NOT NULL,
            ot_to      INTEGER NOT NULL,
            nt_refs    TEXT NOT NULL,
            ot_refs    TEXT NOT NULL,
            ot_mt      TEXT NOT NULL,
            lxx        TEXT NOT NULL,
            source     TEXT NOT NULL,
            swete_page TEXT NOT NULL,
            notes      TEXT NOT NULL
         );
         CREATE INDEX IF NOT EXISTS ot_quote_nt_idx ON ot_quote (nt_from, nt_to);
         CREATE INDEX IF NOT EXISTS ot_quote_ot_idx ON ot_quote (ot_from, ot_to);",
    )
}

// ---------------------------------------------------------------------------------------------
// References

/// `Matt.1.1`, `Matt.1.1-Matt.1.17`, `Judg.5` (whole chapter), `Matt.24-Matt.25` → canon range.
pub fn osis_range(s: &str) -> Option<(i64, i64)> {
    fn point(s: &str, end: bool) -> Option<i64> {
        let mut p = s.trim().split('.');
        let book = osis_book(p.next()?)?;
        let chapter: i64 = p.next()?.parse().ok()?;
        let verse: i64 = match p.next() {
            Some(v) => v.parse().ok()?,
            None if end => 999,
            None => 1,
        };
        (chapter > 0 && verse > 0 && p.next().is_none()).then(|| canon_id(book, chapter, verse))
    }
    let (a, b) = s.split_once('-').unwrap_or((s, s));
    let from = point(a, false)?;
    let to = point(b, true)?;
    (to >= from).then_some((from, to))
}

/// Several references separated by `;` (empty parts skipped; one bad part fails the whole list).
pub fn osis_list(s: &str) -> Option<Vec<(i64, i64)>> {
    s.split(';').map(str::trim).filter(|p| !p.is_empty()).map(osis_range).collect()
}

// ---------------------------------------------------------------------------------------------
// Import

/// A TSV file without `#` comment lines: header names and rows.
fn tsv(path: &Path) -> Result<(Vec<String>, Vec<Vec<String>>), String> {
    let text = fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let mut lines = text.lines().filter(|l| !l.starts_with('#') && !l.trim().is_empty());
    let head: Vec<String> = lines.next().ok_or_else(|| format!("{}: empty", path.display()))?.split('\t').map(str::to_string).collect();
    let rows = lines.map(|l| l.split('\t').map(|c| c.trim().to_string()).collect()).collect();
    Ok((head, rows))
}

struct Cols(Vec<String>);

impl Cols {
    fn get<'a>(&self, row: &'a [String], name: &str) -> &'a str {
        self.0.iter().position(|h| h == name).and_then(|i| row.get(i)).map_or("", String::as_str)
    }
}

fn bad(path: &Path, what: &str, value: &str) -> String {
    format!("{}: bad {what} {value:?}", path.display())
}

/// Path data of a GeoJSON geometry in lon/−lat units (`M x,y L … Z`), so the map can scale it.
pub fn svg_path(geometry: &serde_json::Value) -> String {
    fn pt(p: &serde_json::Value) -> Option<(f64, f64)> {
        Some((p.get(0)?.as_f64()?, -p.get(1)?.as_f64()?))
    }
    fn line(out: &mut String, pts: &[serde_json::Value], close: bool) {
        let mut first = true;
        for (x, y) in pts.iter().filter_map(pt) {
            out.push(if first { 'M' } else { 'L' });
            out.push_str(&format!("{},{}", round2(x), round2(y)));
            first = false;
        }
        if close && !first {
            out.push('Z');
        }
    }
    let mut out = String::new();
    let coords = geometry.get("coordinates").and_then(|c| c.as_array());
    match (geometry.get("type").and_then(|t| t.as_str()), coords) {
        (Some("LineString"), Some(c)) => line(&mut out, c, false),
        (Some("MultiLineString"), Some(c)) => c.iter().filter_map(|l| l.as_array()).for_each(|l| line(&mut out, l, false)),
        (Some("Polygon"), Some(c)) => c.iter().filter_map(|r| r.as_array()).for_each(|r| line(&mut out, r, true)),
        (Some("MultiPolygon"), Some(c)) => {
            for poly in c.iter().filter_map(|p| p.as_array()) {
                poly.iter().filter_map(|r| r.as_array()).for_each(|r| line(&mut out, r, true));
            }
        }
        _ => {}
    }
    out
}

fn round2(x: f64) -> f64 {
    let r = (x * 100.0).round() / 100.0;
    if r == 0.0 {
        0.0
    } else {
        r
    }
}

fn atlas(open: &Connection, dir: &Path, report: &mut Vec<(String, usize)>) -> Result<(), String> {
    let e = |x: rusqlite::Error| x.to_string();
    let places = dir.join("atlas/orte.tsv");
    if places.exists() {
        let (head, rows) = tsv(&places)?;
        let c = Cols(head);
        let mut n = 0;
        for r in &rows {
            let id = c.get(r, "id");
            // Points that come from OpenStreetMap geometry (ODbL) are not taken: the place keeps its
            // verses but gets no coordinate.
            let osm = c.get(r, "osm_flag") == "1";
            let coord = |k: &str| (!osm).then(|| c.get(r, k).parse::<f64>().ok()).flatten();
            open.execute(
                "INSERT INTO geo_place (id, name, types, lon, lat, score, url) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![id, c.get(r, "name"), c.get(r, "types"), coord("lon"), coord("lat"), c.get(r, "score_0_1000").parse::<i64>().ok(), c.get(r, "url")],
            )
            .map_err(e)?;
            n += 1;
        }
        let verses = dir.join("atlas/ort-verse.tsv");
        let (head, rows) = tsv(&verses)?;
        let c = Cols(head);
        for r in &rows {
            let osis = c.get(r, "osis");
            let (from, to) = osis_range(osis).ok_or_else(|| bad(&verses, "reference", osis))?;
            for canon in from..=to.min(from + 200) {
                if canon % 1000 != 0 {
                    open.execute("INSERT OR IGNORE INTO geo_place_verse (place_id, canon_id) VALUES (?1, ?2)", params![c.get(r, "id"), canon]).map_err(e)?;
                }
            }
        }
        report.push((OPENBIBLE.into(), n));
    }
    let socinian = dir.join("atlas/socinian-places.tsv");
    if socinian.exists() {
        let (head, rows) = tsv(&socinian)?;
        let c = Cols(head);
        for r in &rows {
            let num = |k: &str| c.get(r, k).parse::<f64>().map_err(|_| bad(&socinian, k, c.get(r, k)));
            open.execute(
                "INSERT INTO geo_socinian (id, lon, lat, name_hist, name_de, name_en, name_pl, note_de, note_en, note_pl, source)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                params![
                    c.get(r, "qid"),
                    num("lon")?,
                    num("lat")?,
                    c.get(r, "name_hist"),
                    c.get(r, "name_de"),
                    c.get(r, "name_en"),
                    c.get(r, "name_pl"),
                    c.get(r, "note_de"),
                    c.get(r, "note_en"),
                    c.get(r, "note_pl"),
                    c.get(r, "source")
                ],
            )
            .map_err(e)?;
        }
        report.push((SOCINIAN.into(), rows.len()));
    }
    let basemap = dir.join("atlas/grundkarte.geojson");
    if basemap.exists() {
        let text = fs::read_to_string(&basemap).map_err(|x| format!("{}: {x}", basemap.display()))?;
        let v: serde_json::Value = serde_json::from_str(&text).map_err(|x| format!("{}: {x}", basemap.display()))?;
        let mut n = 0;
        for f in v.get("features").and_then(|f| f.as_array()).into_iter().flatten() {
            let props = f.get("properties");
            let layer = props.and_then(|p| p.get("layer")).and_then(|l| l.as_str()).unwrap_or("");
            if !matches!(layer, "land" | "coast" | "lake" | "river") {
                continue;
            }
            let path = svg_path(f.get("geometry").unwrap_or(&serde_json::Value::Null));
            if path.is_empty() {
                continue;
            }
            let name = props.and_then(|p| p.get("name")).and_then(|l| l.as_str()).unwrap_or("");
            open.execute("INSERT INTO geo_basemap (layer, name, path) VALUES (?1, ?2, ?3)", params![layer, name, path]).map_err(e)?;
            n += 1;
        }
        report.push((NATURAL_EARTH.into(), n));
    }
    Ok(())
}

/// One harmony table: `columns` are (file column, stored column) pairs.
fn harmony(open: &Connection, path: &Path, dataset: &str, id_col: &str, columns: &[(&str, &str)], max_span: &mut i64) -> Result<usize, String> {
    let e = |x: rusqlite::Error| x.to_string();
    let (head, rows) = tsv(path)?;
    let c = Cols(head);
    for (ord, r) in rows.iter().enumerate() {
        open.execute(
            "INSERT INTO harmony_section (harmony, ord, no, part, title, notes) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![dataset, ord as i64, c.get(r, id_col), c.get(r, "part"), c.get(r, if dataset == ROBERTSON { "section_title" } else { "title" }), c.get(r, "notes")],
        )
        .map_err(e)?;
        let section = open.last_insert_rowid();
        for (file_col, col) in columns {
            let value = c.get(r, file_col);
            for (i, (from, to)) in osis_list(value).ok_or_else(|| bad(path, file_col, value))?.into_iter().enumerate() {
                *max_span = (*max_span).max(to - from);
                open.execute(
                    "INSERT INTO harmony_ref (section_id, col, ord, canon_from, canon_to) VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![section, col, i as i64, from, to],
                )
                .map_err(e)?;
            }
        }
    }
    Ok(rows.len())
}

fn nave(open: &Connection, dir: &Path, max_span: &mut i64) -> Result<Option<usize>, String> {
    let e = |x: rusqlite::Error| x.to_string();
    let topics = dir.join("nave/nave.jsonl");
    let refs = dir.join("nave/nave-stellen.tsv");
    if !topics.exists() || !refs.exists() {
        return Ok(None);
    }
    // Topic names repeat (two entries "SIN"): rows of the TSV belong to the topic entries in file
    // order, so a repeated name continues at its next entry.
    let text = fs::read_to_string(&topics).map_err(|x| format!("{}: {x}", topics.display()))?;
    let mut entries: Vec<(String, Vec<String>)> = Vec::new();
    for (i, line) in text.lines().enumerate().filter(|(_, l)| !l.trim().is_empty()) {
        let v: serde_json::Value = serde_json::from_str(line).map_err(|x| format!("{}:{}: {x}", topics.display(), i + 1))?;
        let topic = v.get("topic").and_then(|t| t.as_str()).unwrap_or("").trim().to_string();
        let see: Vec<String> = v.get("see_also").and_then(|s| s.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default();
        if !topic.is_empty() {
            entries.push((topic, see));
        }
    }
    let (head, rows) = tsv(&refs)?;
    let c = Cols(head);
    let mut by_topic: std::collections::HashMap<&str, Vec<usize>> = std::collections::HashMap::new();
    for (i, (t, _)) in entries.iter().enumerate() {
        by_topic.entry(t.as_str()).or_default().push(i);
    }
    // Assign the reference rows: consecutive rows with the same topic name belong to one entry.
    let mut refs_of: Vec<Vec<(String, i64, i64)>> = vec![Vec::new(); entries.len()];
    let mut used: std::collections::HashMap<&str, usize> = std::collections::HashMap::new();
    let mut last: Option<(&str, usize)> = None;
    for r in &rows {
        let topic = c.get(r, "topic");
        let idx = match last {
            Some((t, i)) if t == topic => i,
            _ => {
                let Some(list) = by_topic.get(topic) else { return Err(bad(&refs, "topic", topic)) };
                let k = used.entry(topic).or_insert(0);
                let i = list[(*k).min(list.len() - 1)];
                *k += 1;
                i
            }
        };
        last = Some((topic, idx));
        let osis = c.get(r, "osis");
        let (from, to) = osis_range(osis).ok_or_else(|| bad(&refs, "reference", osis))?;
        *max_span = (*max_span).max(to - from);
        refs_of[idx].push((c.get(r, "subtopic").to_string(), from, to));
    }
    for (i, ((topic, see), list)) in entries.iter().zip(&refs_of).enumerate() {
        let id = i as i64 + 1;
        open.execute(
            "INSERT INTO nave_topic (id, topic, see_also, refs) VALUES (?1, ?2, ?3, ?4)",
            params![id, topic, serde_json::to_string(see).unwrap_or_else(|_| "[]".into()), list.len() as i64],
        )
        .map_err(e)?;
        for (ord, (sub, from, to)) in list.iter().enumerate() {
            open.execute(
                "INSERT INTO nave_ref (topic_id, ord, subtopic, canon_from, canon_to) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![id, ord as i64, sub, from, to],
            )
            .map_err(e)?;
        }
    }
    Ok(Some(entries.len()))
}

fn quotes(open: &Connection, path: &Path) -> Result<usize, String> {
    let e = |x: rusqlite::Error| x.to_string();
    let (head, rows) = tsv(path)?;
    let c = Cols(head);
    for r in &rows {
        // A side may list several passages (`Deut.6.13;Deut.6.16`): kept as a list, indexed by its hull.
        let list = |k: &str| osis_list(c.get(r, k)).filter(|l| !l.is_empty()).ok_or_else(|| bad(path, k, c.get(r, k)));
        let nt = list("nt_osis")?;
        let ot = list("ot_osis")?;
        // The Masoretic and LXX numbers only where they differ (shown as written).
        for k in ["ot_mt_osis", "lxx_osis"] {
            if !c.get(r, k).is_empty() {
                list(k)?;
            }
        }
        let hull = |l: &[(i64, i64)]| (l.iter().map(|x| x.0).min().unwrap_or(0), l.iter().map(|x| x.1).max().unwrap_or(0));
        let json = |l: &[(i64, i64)]| serde_json::to_string(&l.iter().map(|(a, b)| [*a, *b]).collect::<Vec<_>>()).unwrap_or_else(|_| "[]".into());
        let ((nt_from, nt_to), (ot_from, ot_to)) = (hull(&nt), hull(&ot));
        open.execute(
            "INSERT INTO ot_quote (nt_from, nt_to, ot_from, ot_to, nt_refs, ot_refs, ot_mt, lxx, source, swete_page, notes)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                nt_from,
                nt_to,
                ot_from,
                ot_to,
                json(&nt),
                json(&ot),
                c.get(r, "ot_mt_osis"),
                c.get(r, "lxx_osis"),
                c.get(r, "source"),
                c.get(r, "swete_page"),
                c.get(r, "notes")
            ],
        )
        .map_err(e)?;
    }
    Ok(rows.len())
}

/// Reads the study datasets found in `dir` into the package. Returns (dataset, rows) per dataset.
pub fn import(open: &Connection, dir: &Path) -> Result<Vec<(String, usize)>, String> {
    create_tables(open).map_err(|e| e.to_string())?;
    let mut report = Vec::new();
    let mut max_span = 0i64;
    open.execute_batch("BEGIN").map_err(|e| e.to_string())?;
    let result = (|| {
        atlas(open, dir, &mut report)?;
        let robertson = dir.join("harmonie/robertson.tsv");
        if robertson.exists() {
            let cols = [("mt", "mt"), ("mk", "mk"), ("lk", "lk"), ("jn", "jn"), ("other", "other")];
            report.push((ROBERTSON.into(), harmony(open, &robertson, ROBERTSON, "section_no", &cols, &mut max_span)?));
        }
        let crockett = dir.join("parallelen/sam-kon-chr.tsv");
        if crockett.exists() {
            let cols = [("kings_sam", "samkgs"), ("chron", "chr"), ("other", "other")];
            report.push((CROCKETT.into(), harmony(open, &crockett, CROCKETT, "id", &cols, &mut max_span)?));
        }
        if let Some(n) = nave(open, dir, &mut max_span)? {
            report.push((NAVE.into(), n));
        }
        let q = dir.join("zitate/at-im-nt.tsv");
        if q.exists() {
            report.push((QUOTES.into(), quotes(open, &q)?));
        }
        // Quotations are matched by their own short ranges; place verses are single verses.
        let span: i64 = open.query_row("SELECT coalesce(max(max(nt_to - nt_from, ot_to - ot_from)), 0) FROM ot_quote", [], |r| r.get(0)).map_err(|e| e.to_string())?;
        open.execute("INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)", params![MAX_SPAN_KEY, max_span.max(span).to_string()])
            .map_err(|e| e.to_string())?;
        Ok::<_, String>(())
    })();
    match result {
        Ok(()) => open.execute_batch("COMMIT").map_err(|e| e.to_string())?,
        Err(err) => {
            let _ = open.execute_batch("ROLLBACK");
            return Err(err);
        }
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn osis_ranges_cover_verses_chapters_and_lists() {
        assert_eq!(osis_range("Matt.1.1-Matt.1.17"), Some((40_001_001, 40_001_017)));
        assert_eq!(osis_range("2Kgs.5.12"), Some((12_005_012, 12_005_012)));
        assert_eq!(osis_range("Judg.5"), Some((7_005_001, 7_005_999)));
        assert_eq!(osis_range("Matt.24-Matt.25"), Some((40_024_001, 40_025_999)));
        assert_eq!(osis_range("Luke.3.23-Luke.3.38"), Some((42_003_023, 42_003_038)));
        assert_eq!(osis_range("Matt.1.5-Matt.1.2"), None);
        assert_eq!(osis_range("Xyz.1.1"), None);
        assert_eq!(osis_list("Luke.3.19-Luke.3.20;Luke.4.14"), Some(vec![(42_003_019, 42_003_020), (42_004_014, 42_004_014)]));
        assert_eq!(osis_list(""), Some(vec![]));
        assert_eq!(osis_list("Luke.3.19;Nope"), None);
    }

    #[test]
    fn basemap_paths_are_lon_minus_lat() {
        let g: serde_json::Value = serde_json::json!({"type": "MultiPolygon", "coordinates": [[[[35.0, 31.5], [35.5, 31.5], [35.5, 32.0], [35.0, 31.5]]]]});
        assert_eq!(svg_path(&g), "M35,-31.5L35.5,-31.5L35.5,-32L35,-31.5Z");
        let l: serde_json::Value = serde_json::json!({"type": "MultiLineString", "coordinates": [[[35.55, 32.7], [35.57, 31.8]]]});
        assert_eq!(svg_path(&l), "M35.55,-32.7L35.57,-31.8");
    }
}
