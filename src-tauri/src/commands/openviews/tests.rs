//! Study views over a fixture open package (always) and over the real prepared datasets (when
//! `SOZZINI_OPEN_DATA` points at the output of `scripts/open-data/build.py`).

use std::path::{Path, PathBuf};

use rusqlite::Connection;

use super::*;
use crate::content::{open, open_study};

fn temp_dir(tag: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("studio-openviews-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

fn write(dir: &Path, rel: &str, text: &str) {
    let p = dir.join(rel);
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(p, text).unwrap();
}

const BUILD: &str = "study-test";

/// Builds `open.sqlite` from `data` the way `studio-pack` does: every open import (pre-Nicene
/// citations, study datasets), then `finish` (licence rows, meta), the allow-list check of the builder.
fn build_open(data: &Path, dir: &Path) -> (PathBuf, Vec<(String, usize)>) {
    let open_path = dir.join(open::FILE);
    let o = Connection::open(&open_path).unwrap();
    let fathers = open::import_fathers(&o, data).unwrap();
    let mut report = open_study::import(&o, data).unwrap();
    if fathers > 0 {
        report.push((open::FATHERS_DATASET.to_string(), fathers));
    }
    open::finish(&o, BUILD, &report).unwrap();
    open::validate(&o, "main").unwrap();
    (open_path, report)
}

/// A store whose Bible connection has `open.sqlite` (built from `data`) attached as `open` through
/// the runtime path (`open::attach`: allow-list and build id).
fn store_over(data: &Path, tag: &str) -> (ContentStore, Vec<(String, usize)>) {
    let dir = temp_dir(tag);
    let (open_path, report) = build_open(data, &dir);
    let c = Connection::open_in_memory().unwrap();
    open::attach(&c, &open_path, BUILD).unwrap();
    (ContentStore::from_connections(&dir, vec![(Db::Bible, vec![c])], true), report)
}

fn sha256_hex(p: &Path) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(std::fs::read(p).unwrap()).iter().map(|b| format!("{b:02x}")).collect()
}

#[test]
fn a_package_with_study_data_passes_allow_list_and_seal() {
    let dir = temp_dir("seal");
    let (pkg, _) = build_open(&fixture(), &dir);
    // Licence rows for every study dataset present.
    let o = Connection::open(&pkg).unwrap();
    let mut stmt = o.prepare("SELECT dataset FROM license ORDER BY dataset").unwrap();
    let rows: Vec<String> = stmt.query_map([], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect();
    for d in [open_study::OPENBIBLE, open_study::NATURAL_EARTH, open_study::SOCINIAN, open_study::NAVE, open_study::ROBERTSON, open_study::CROCKETT, open_study::QUOTES, open::FATHERS_DATASET] {
        assert!(rows.iter().any(|r| r == d), "licence row {d} missing: {rows:?}");
    }
    drop(stmt);
    drop(o);
    // The seal of the package builder: the hash in `meta` of the authenticated Bible file.
    let bible = Connection::open_in_memory().unwrap();
    bible.execute_batch("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);").unwrap();
    bible.execute("INSERT INTO meta (key, value) VALUES (?1, ?2)", [open::META_SHA256, &sha256_hex(&pkg)]).unwrap();
    open::verify_hash(&bible, &pkg, None).unwrap();
    // Through the runtime path (allow-list, build id) the timeline reads the fathers' index next to the study tables.
    let c = Connection::open_in_memory().unwrap();
    open::attach(&c, &pkg, BUILD).unwrap();
    let (fathers, total) = crate::commands::timeline::fathers_on(&c, 43001001).unwrap();
    assert_eq!((total, fathers.iter().map(|f| f.author.as_str()).collect::<Vec<_>>()), (2, vec!["Irenaeus of Lyon", "Tertullian"]));
    let places: i64 = c.query_row("SELECT count(*) FROM open.geo_place", [], |r| r.get(0)).unwrap();
    assert!(places > 0);
    drop(c);
    // A study table with an extra column is refused at attach; a changed file breaks the seal.
    Connection::open(&pkg).unwrap().execute_batch("ALTER TABLE geo_place ADD COLUMN thumbnail TEXT;").unwrap();
    let err = open::attach(&Connection::open_in_memory().unwrap(), &pkg, BUILD).unwrap_err();
    assert!(err.to_string().contains("geo_place.thumbnail"), "{err}");
    assert!(open::verify_hash(&bible, &pkg, None).is_err());
    let _ = std::fs::remove_dir_all(&dir);
}

fn fixture() -> PathBuf {
    // One directory per call: tests run in parallel and `temp_dir` empties the directory first.
    static N: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let d = temp_dir(&format!("fixture-data-{}", N.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
    write(
        &d,
        "atlas/orte.tsv",
        "id\tname\ttypes\tlon\tlat\tlonlat_type\tscore_0_1000\tmodern_id\tosm_flag\tn_verses\turl\n\
         a1\tBethlehem\tsettlement\t35.2\t31.7\tpoint\t1000\tm1\t\t2\thttps://example.org/a1\n\
         a2\tJordan\triver\t35.5\t32.0\trepresentative point\t1000\tm2\t1\t1\thttps://example.org/a2\n",
    );
    write(&d, "atlas/ort-verse.tsv", "id\tosis\na1\tMic.5.2\na1\tMatt.2.6\na2\tMatt.3.6\n");
    write(
        &d,
        "atlas/socinian-places.tsv",
        "# comment\nqid\tlat\tlon\tname_hist\tname_de\tname_en\tname_pl\tnote_de\tnote_en\tnote_pl\tsource\n\
         Q1\t50.67\t21.04\tRaków\tRaków\tRaków\tRaków\tAkademie\tAcademy\tAkademia\thttps://example.org/r\n",
    );
    write(
        &d,
        "atlas/grundkarte.geojson",
        r#"{"type":"FeatureCollection","features":[{"type":"Feature","properties":{"layer":"land","name":""},"geometry":{"type":"Polygon","coordinates":[[[30,30],[40,30],[40,35],[30,30]]]}},{"type":"Feature","properties":{"layer":"road"},"geometry":{"type":"LineString","coordinates":[[1,2],[3,4]]}}]}"#,
    );
    write(
        &d,
        "harmonie/robertson.tsv",
        "section_no\tpart\tsection_title\tmt\tmk\tlk\tjn\tother\n\
         19\tPART IV\tTHE VISIT OF THE MAGI\tMatt.2.1-Matt.2.12\t\t\t\t\n\
         124\tPART X\tTHE RICH YOUNG RULER\tMatt.19.16-Matt.19.30\tMark.10.17-Mark.10.31\tLuke.18.18-Luke.18.30\t\t\n",
    );
    write(
        &d,
        "parallelen/sam-kon-chr.tsv",
        "id\ttitle\tkings_sam\tchron\tother\tsource_page\tchecked\tnotes\n\
         63(1)\tThe Battle of Mount Gilboa\t1Sam.31.1-1Sam.31.13\t1Chr.10.1-1Chr.10.14\t\t11\tyes\t\n",
    );
    write(
        &d,
        "nave/nave.jsonl",
        "{\"topic\": \"TRINITY\", \"see_also\": [\"GOD\", \"God\", \"NOWHERE\"], \"html\": \"x\"}\n\
         {\"topic\": \"GOD\", \"see_also\": [], \"html\": \"x\"}\n\
         {\"topic\": \"SHEPHERD\", \"see_also\": [], \"html\": \"x\"}\n",
    );
    write(
        &d,
        "nave/nave-stellen.tsv",
        "topic\tsubtopic\tosis\nTRINITY\t\tMatt.28.19\nTRINITY\tBaptism\tJohn.1.1\nTRINITY\tBaptism\tJohn.1.1\nGOD\tOne\tDeut.6.4\nSHEPHERD\t\tMic.5.2-Mic.5.4\nSHEPHERD\t\tJudg.5\n",
    );
    let cite = |author: &str, year: i64| {
        format!(
            r#"{{"osis": "John.1.1", "canon": 43001001, "author": "{author}", "author_dates": "", "year": {year}, "work": "W", "locus": "", "quote": "“In the beginning was the Word”", "footnote": "John i. 1.", "match": "quote", "score": 1.0, "work_note": "", "volume": 1, "source": "https://example.org/anf01", "date_source": "https://example.org/date"}}"#
        )
    };
    write(&d, open::FATHERS_FILE, &[cite("Tertullian", 205), cite("Irenaeus of Lyon", 180)].join("\n"));
    write(
        &d,
        "zitate/at-im-nt.tsv",
        "nt_osis\tot_osis\tot_mt_osis\tlxx_osis\tsource\tswete_page\tintro_formula_flag\tnotes\n\
         Matt.2.5-Matt.2.6\tMic.5.2\tMic.5.1\t\tboth\tp. 385\t\tSwete\n\
         Heb.1.6\tDeut.32.43;Ps.97.7\t\t\tswete\tp. 383\t\t\n",
    );
    d
}

#[test]
fn import_reports_every_dataset_and_skips_osm_points() {
    let (store, report) = store_over(&fixture(), "import");
    let names: Vec<&str> = report.iter().map(|(d, _)| d.as_str()).collect();
    for d in [open_study::OPENBIBLE, open_study::SOCINIAN, open_study::NATURAL_EARTH, open_study::ROBERTSON, open_study::CROCKETT, open_study::NAVE, open_study::QUOTES] {
        assert!(names.contains(&d), "{d} missing in {report:?}");
    }
    let map = with_study(&store, "geo_place", atlas::map_in).unwrap().unwrap();
    assert!(map.available);
    // Only the known layers; the polygon closed.
    assert_eq!(map.basemap.len(), 1);
    assert!(map.basemap[0].path.ends_with('Z'));
    let jordan = map.places.iter().find(|p| p.name == "Jordan").unwrap();
    assert_eq!((jordan.lon, jordan.lat), (None, None), "OpenStreetMap-derived point must not ship");
    let beth = map.places.iter().find(|p| p.name == "Bethlehem").unwrap();
    assert_eq!((beth.lon, beth.verses), (Some(35.2), 2));
    // Only the Socinian places depend on the language: the map itself is loaded once.
    let socinian = with_study(&store, "geo_place", |c| atlas::socinian_in(c, "pl")).unwrap().unwrap();
    assert_eq!(socinian[0].note, "Akademia");
}

#[test]
fn places_sections_topics_and_quotes_meet_at_a_verse() {
    let (store, _) = store_over(&fixture(), "links");
    let links = links_in(&store, 40_002_006).unwrap();
    assert!(links.available);
    assert_eq!(links.places, vec![NamedRef { id: "a1".into(), name: "Bethlehem".into() }]);
    assert_eq!(links.sections.len(), 1);
    assert_eq!(links.sections[0].no, "19");
    assert_eq!(links.quotes.len(), 1);
    assert_eq!(links.quotes[0].ot_mt, "Mic.5.1");
    // Several OT passages stay separate; the hull finds both.
    let heb = links_in(&store, 58_001_006).unwrap();
    assert_eq!(heb.quotes[0].ot_refs, vec![[5_032_043, 5_032_043], [19_097_007, 19_097_007]]);
    assert_eq!(links_in(&store, 19_097_007).unwrap().quotes.len(), 1);
    // Inside the hull but in neither passage (Joshua lies between Deuteronomy and Psalms).
    assert!(links_in(&store, 6_001_001).unwrap().quotes.is_empty());
    // The OT side of the quotation finds it too; the whole-chapter Nave reference matches any verse.
    let mic = links_in(&store, 33_005_002).unwrap();
    assert_eq!(mic.quotes.len(), 1);
    assert_eq!(mic.topics.iter().map(|t| t.topic.as_str()).collect::<Vec<_>>(), vec!["SHEPHERD"]);
    let judg = links_in(&store, 7_005_031).unwrap();
    assert_eq!(judg.topics.len(), 1);
    // A verse outside every dataset.
    let none = links_in(&store, 1_001_001).unwrap();
    assert!(none.places.is_empty() && none.sections.is_empty() && none.topics.is_empty() && none.quotes.is_empty());
}

#[test]
fn harmony_sections_keep_their_columns() {
    let (store, _) = store_over(&fixture(), "harmony");
    let s = with_study(&store, "harmony_section", |c| harmony::sections_in(c, open_study::ROBERTSON)).unwrap().unwrap();
    assert_eq!(s.len(), 2);
    let cols: Vec<&str> = s[1].refs.iter().map(|r| r.col.as_str()).collect();
    assert_eq!(cols, vec!["lk", "mk", "mt"]);
    let k = with_study(&store, "harmony_section", |c| harmony::sections_in(c, open_study::CROCKETT)).unwrap().unwrap();
    assert_eq!(k[0].refs.iter().map(|r| r.col.as_str()).collect::<Vec<_>>(), vec!["chr", "samkgs"]);
    assert!(with_study(&store, "harmony_section", |c| harmony::sections_in(c, "nope")).is_err());
}

#[test]
fn nave_topic_groups_cross_topics_and_dossiers() {
    let (store, _) = store_over(&fixture(), "nave");
    let hits = with_study(&store, "nave_topic", |c| nave::search_in(c, "go", 10)).unwrap().unwrap();
    assert_eq!(hits[0].topic, "GOD");
    assert!(with_study(&store, "nave_topic", |c| nave::search_in(c, "%", 10)).unwrap().unwrap().is_empty());
    let t = with_study(&store, "nave_topic", |c| nave::topic_in(c, 1, "de")).unwrap().unwrap().unwrap();
    assert_eq!(t.topic, "TRINITY");
    assert!(t.doctrinal);
    assert_eq!(t.groups.len(), 2);
    assert_eq!(t.groups[1].refs.len(), 1, "a reference listed twice under one subtopic shows once");
    assert!(!t.truncated, "a repeated reference does not count as cut off");
    let shown: usize = t.groups.iter().map(|g| g.refs.len()).sum();
    assert_eq!(t.total, shown as i64, "the total counts each shown reference once");
    assert_eq!(t.see_also.iter().map(|h| h.topic.as_str()).collect::<Vec<_>>(), vec!["GOD"]);
    assert_eq!(t.see_also_missing, vec!["NOWHERE".to_string()]);
    let ids: Vec<&str> = t.dossiers.iter().map(|d| d.id.as_str()).collect();
    assert!(ids.contains(&"mt-28-19") && ids.contains(&"joh-1-1"), "{ids:?}");
    let shepherd = with_study(&store, "nave_topic", |c| nave::topic_in(c, 3, "en")).unwrap().unwrap().unwrap();
    assert!(!shepherd.doctrinal);
}

#[test]
fn without_the_package_every_view_is_empty() {
    let dir = temp_dir("none");
    let store = ContentStore::from_connections(&dir, vec![(Db::Bible, vec![Connection::open_in_memory().unwrap()])], false);
    let links = links_in(&store, 43_001_001).unwrap();
    assert!(!links.available);
    assert!(check_range(0, 5).is_err());
}

/// The real datasets (`SOZZINI_OPEN_DATA=<build.py --out>`): counts, key passages and package size.
#[test]
fn real_open_data_study_tables() {
    let Some(data) = std::env::var_os("SOZZINI_OPEN_DATA").map(PathBuf::from).filter(|d| d.join("atlas/orte.tsv").exists()) else {
        return;
    };
    let (store, report) = store_over(&data, "real");
    let size = std::fs::metadata(store.dir.join("open.sqlite")).unwrap().len();
    println!("study tables: {report:?}, {:.2} MB", size as f64 / 1e6);
    let count = |d: &str| report.iter().find(|(x, _)| x == d).map(|(_, n)| *n).unwrap_or(0);
    assert_eq!(count(open_study::ROBERTSON), 185);
    assert_eq!(count(open_study::CROCKETT), 255);
    assert_eq!(count(open_study::QUOTES), 321);
    assert_eq!(count(open_study::SOCINIAN), 21);
    assert!(count(open_study::NAVE) > 5000);
    // Heb 1:6 ← Deut 32:43 (LXX) / Ps 97:7.
    let heb = links_in(&store, 58_001_006).unwrap();
    assert!(heb.quotes.iter().any(|q| q.ot_from / 1_000_000 == 5), "{:?}", heb.quotes);
    // Mark 10:18 sits in Robertson's section with Matt 19:17 and Luke 18:19.
    let mk = links_in(&store, 41_010_018).unwrap();
    let sec = mk.sections.iter().find(|s| s.harmony == open_study::ROBERTSON).expect("section of Mark 10:18");
    let all = with_study(&store, "harmony_section", |c| harmony::sections_in(c, open_study::ROBERTSON)).unwrap().unwrap();
    let full = all.iter().find(|s| s.id == sec.id).unwrap();
    assert!(full.refs.iter().any(|r| r.col == "mt" && r.from <= 40_019_017 && 40_019_017 <= r.to));
    // Bethlehem in Mic 5:2, with a coordinate; the TRINITY topic is doctrinal and links dossiers.
    let mic = links_in(&store, 33_005_002).unwrap();
    assert!(mic.places.iter().any(|p| p.name.starts_with("Bethlehem")), "{:?}", mic.places);
    let trinity = with_study(&store, "nave_topic", |c| nave::search_in(c, "TRINITY", 5)).unwrap().unwrap();
    let t = with_study(&store, "nave_topic", |c| nave::topic_in(c, trinity[0].id, "en")).unwrap().unwrap().unwrap();
    assert!(t.doctrinal && !t.dossiers.is_empty(), "{t:?}");
    // 2 Kings ↔ 2 Chronicles parallels.
    let kgs = links_in(&store, 12_018_013).unwrap();
    assert!(kgs.sections.iter().any(|s| s.harmony == open_study::CROCKETT));
}
