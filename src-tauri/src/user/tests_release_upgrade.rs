//! Release tests: user data of PUBLISHED versions opens in this build (docs/RELEASE.md, "Release
//! tests"). The fixtures `fixtures/user-<version>.sql` carry the schema exactly as the released
//! macOS build created it on its first start (scripts/release/capture-user-data.sh) plus rows in
//! that version's schema: notes, a study, a sermon in a folder, verse and work notes, highlights
//! (one on the protected RNT 1630), tags, a collection, bookmarks, history, plans, cards, and for
//! 0.3.x prayer, memory verses, saved searches, a custom plan and a book project; for 0.5.0 (its
//! schema compiled from the source at the tag, not captured) also a work bookmark, a list heading,
//! a smart list, a search range, preaching log, topic path, illustration, trainer, quiz, own cross
//! references and readings.
//!
//! The start path is the app's own (`safety::open_checked`, what `UserStore::open` runs): a
//! snapshot of the old file before the migration (`user-<ms>-schema<old>.db`, docs/UPDATER.md §5),
//! the migration, every row kept and readable through the normal APIs, the 0.4.0 parts (link index,
//! sync capture off, search ranges) working.
//!
//! Adding a release: capture its data folder, insert the same kind of rows, dump it next to these
//! and add a test like those below.

use std::path::{Path, PathBuf};

/// The version of this build (what `user-backups/app-version` must say after the upgrade).
const THIS: &str = env!("CARGO_PKG_VERSION");

use rusqlite::Connection;

use super::{bookmarks, highlights, links, memory, model, ranges, safety, schema, schema_version, searches, Anchor};

const V020: &str = include_str!("fixtures/user-0.2.0.sql");
const V031: &str = include_str!("fixtures/user-0.3.1.sql");
const V050: &str = include_str!("fixtures/user-0.5.0.sql");

fn dir(tag: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("sozzini-release-upgrade-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

/// Writes the fixture as `user.db` in a fresh data folder, with `user-backups/app-version` of the
/// version that wrote it (as an installed copy has it).
fn install(tag: &str, sql: &str, version: &str) -> PathBuf {
    let d = dir(tag);
    let db = d.join("user.db");
    Connection::open(&db).unwrap().execute_batch(sql).unwrap();
    std::fs::create_dir_all(safety::backup_dir(&db)).unwrap();
    std::fs::write(safety::backup_dir(&db).join("app-version"), version).unwrap();
    db
}

fn count(c: &Connection, table: &str) -> i64 {
    c.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0)).unwrap()
}

/// Row counts of tables every fixture fills alike.
const COMMON: [(&str, i64); 11] = [
    ("note_document", 3),
    ("note", 2),
    ("highlight", 4),
    ("tag", 2),
    ("tag_link", 3),
    ("collection", 1),
    ("history", 3),
    ("folder", 1),
    ("plan_state", 1),
    ("drill_card", 1),
    ("item_uid", 2),
];

fn snapshot_named(db: &Path, suffix: &str) -> Option<PathBuf> {
    safety::snapshots(db).into_iter().map(|(_, p)| p).find(|p| p.file_name().is_some_and(|n| n.to_string_lossy().ends_with(suffix)))
}

/// What every published version's data must look like after the upgrade.
fn check_common(c: &Connection) {
    // Notes and documents through the app's own readers.
    let joh = links::docs_for_passage(c, 43_003_016, 43_003_016).unwrap();
    assert!(joh.complete, "link index built for documents older than the index");
    assert_eq!(joh.docs.iter().map(|d| d.title.as_str()).collect::<Vec<_>>(), ["Alte Notiz – Johannes"]);
    let ps = links::docs_for_passage(c, 19_023_001, 19_023_001).unwrap();
    assert_eq!(ps.docs.iter().map(|d| d.title.as_str()).collect::<Vec<_>>(), ["Predigt über Psalm 23"], "a sermon in a folder keeps its links");
    let rom = links::docs_for_passage(c, 45_003_023, 45_003_023).unwrap();
    assert_eq!(rom.docs.iter().map(|d| d.title.as_str()).collect::<Vec<_>>(), ["Römerbrief-Studie"], "a study's passage is linked");
    let joh10 = links::docs_for_passage(c, 43_010_011, 43_010_011).unwrap();
    assert_eq!(joh10.docs.iter().map(|d| d.title.as_str()).collect::<Vec<_>>(), ["Predigt über Psalm 23"], "a sermon item's passage chip is linked");
    let kinds: Vec<(String, Option<i64>)> = c.prepare("SELECT kind, folder_id FROM note_document ORDER BY id").unwrap().query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().map(Result::unwrap).collect();
    assert_eq!(kinds, [("note".to_string(), None), ("study".into(), None), ("sermon".into(), Some(1))]);
    // Highlights: free and protected Bible text and a work passage, colours and styles kept.
    let page = highlights::list(c, &highlights::Filter::default(), 0, 50).unwrap();
    assert_eq!(page.total, 4);
    let mut marks: Vec<(String, String)> = page.items.iter().map(|h| (h.color.clone(), h.style.clone())).collect();
    marks.sort();
    assert_eq!(marks, [("blue".to_string(), "underline".to_string()), ("green".into(), "fill".into()), ("violet".into(), "fill".into()), ("yellow".into(), "fill".into())]);
    // Bookmarks and history.
    let marks = bookmarks::list(c, &bookmarks::BookmarkFilter::default(), bookmarks::BookmarkSort::Canon).unwrap();
    assert_eq!(marks[0].label, "Der gute Hirte", "Bible bookmarks first");
    let history = model::list_history(c, 10).unwrap();
    assert_eq!(history.len(), 3);
    assert_eq!(history[0].visited_at, 1_765_000_018_000, "newest first");
    // The new history keeps counting after the old rows (AUTOINCREMENT since V10).
    c.execute("INSERT INTO history (anchor_type, version, canon_from, canon_to, visited_at) VALUES ('bible', 'LUT1912', 1001001, 1001001, 1765000099000)", []).unwrap();
    assert_eq!(model::list_history(c, 1).unwrap()[0].visited_at, 1_765_000_099_000);
    // 0.4.0 part: sync records nothing until it is set up.
    c.execute("UPDATE note_document SET title = title || ' (bearbeitet)' WHERE id = 1", []).unwrap();
    assert!(!crate::sync::db::has_captures(c).unwrap(), "sync captures nothing before it is set up");
}

/// The user's rows of a database as text, table by table: every table and column of `like` (a
/// database of the same or an earlier schema), without the bookkeeping rebuilt at the start.
fn user_rows(c: &Connection, like: &Connection) -> Vec<(String, Vec<String>)> {
    let strings = |c: &Connection, sql: &str| -> Vec<String> { c.prepare(sql).unwrap().query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect() };
    strings(like, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('schema_version', 'sqlite_sequence', 'doc_link', 'doc_link_src') ORDER BY name")
        .into_iter()
        .map(|t| {
            let columns = strings(like, &format!("SELECT 'quote(' || name || ')' FROM pragma_table_info('{t}')")).join(" || ',' || ");
            let rows = strings(c, &format!("SELECT {columns} FROM {t} ORDER BY 1"));
            (t, rows)
        })
        .collect()
}

/// Opens `db` the way the app starts and checks schema, snapshot and app-version bookkeeping, and
/// that the snapshot and the migrated file hold the rows of [`COMMON`] and `more`.
fn upgrade(db: &Path, old_schema: i64, app: &str, more: &[(&str, i64)]) -> Connection {
    assert_eq!(schema_version(&Connection::open(db).unwrap()).unwrap(), old_schema, "fixture schema");
    let (c, recovery) = safety::open_checked(db, app).unwrap();
    assert!(recovery.is_none(), "a sound old database is never 'recovered'");
    assert_eq!(schema_version(&c).unwrap(), schema::current_version());
    // Snapshot before the migration, named after the OLD schema, itself the untouched old data.
    let snap = snapshot_named(db, &format!("-schema{old_schema}.db")).unwrap_or_else(|| panic!("no schema{old_schema} snapshot in {:?}", safety::snapshots(db)));
    let old = Connection::open(&snap).unwrap();
    assert_eq!(schema_version(&old).unwrap(), old_schema, "the snapshot keeps the old schema (a downgrade can use it)");
    for (table, n) in COMMON.iter().chain(more) {
        assert_eq!(count(&old, table), *n, "snapshot rows of {table}");
        assert_eq!(count(&c, table), *n, "rows of {table}");
    }
    assert_eq!(std::fs::read_to_string(safety::backup_dir(db).join("app-version")).unwrap(), app);
    c
}

#[test]
fn release_user_db_of_0_2_0_upgrades_with_all_data() {
    let db = install("v020", V020, "0.2.0");
    let c = upgrade(&db, 5, THIS, &[("collection_item", 2), ("bookmark", 1)]);
    check_common(&c);
    assert!(ranges::list(&c).unwrap().is_empty(), "search ranges (0.4.0) start empty");
    let marks = bookmarks::list(&c, &bookmarks::BookmarkFilter::default(), bookmarks::BookmarkSort::Canon).unwrap();
    assert_eq!(marks[0].category_id, None, "0.2.0 had no bookmark categories");
    drop(c);
    let _ = std::fs::remove_dir_all(db.parent().unwrap());
}

#[test]
fn release_user_db_of_0_3_1_upgrades_with_all_data() {
    let db = install("v031", V031, "0.3.1");
    let c = upgrade(&db, 13, THIS, &ROWS_031);
    check_common(&c);
    check_031(&c);
    assert!(ranges::list(&c).unwrap().is_empty(), "search ranges (0.4.0) start empty");
    drop(c);
    let _ = std::fs::remove_dir_all(db.parent().unwrap());
}

/// Rows of the 0.3.1 fixture besides [`COMMON`].
const ROWS_031: [(&str, i64); 12] = [
    ("collection_item", 2),
    ("bookmark", 1),
    ("bookmark_category", 1),
    ("highlight_label", 2),
    ("saved_search", 3),
    ("prayer_list", 1),
    ("prayer_item", 1),
    ("prayer_ref", 1),
    ("memory_verse", 1),
    ("custom_plan", 1),
    ("book_project", 1),
    ("book_block", 2),
];

/// What the 0.3.1 fixture and later ones hold of the parts 0.3 added.
fn check_031(c: &Connection) {
    let saved = searches::list(c).unwrap();
    assert_eq!(saved.len(), 3);
    assert!(saved.iter().any(|s| s.kind == "strong" && s.query == "H430" && s.filters["version"] == "LUT1912"));
    let marks = bookmarks::list(&c, &bookmarks::BookmarkFilter::default(), bookmarks::BookmarkSort::Canon).unwrap();
    assert_eq!((marks[0].category_id, marks[0].note.as_str()), (Some(1), "für Sonntag"));
    assert_eq!(highlights::labels(c).unwrap().len(), 2);
    let verses = memory::list(c, None).unwrap();
    assert_eq!((verses.len(), verses[0].canon_from), (1, 43_003_016));
}

/// Audit C8: the step nearly every user of 1.0.0 takes. Every row of every table is the same after
/// it, among them the places in works.
#[test]
fn release_user_db_of_0_5_0_upgrades_with_all_data() {
    let db = install("v050", V050, "0.5.0");
    let old = Connection::open_in_memory().unwrap();
    old.execute_batch(V050).unwrap();
    let more: Vec<(&str, i64)> = ROWS_031[2..]
        .iter()
        .copied()
        .chain([
            ("collection_item", 3),
            ("bookmark", 2),
            ("collection_heading", 1),
            ("smart_list", 1),
            ("search_range", 1),
            ("preaching_entry", 1),
            ("preaching_passage", 1),
            ("preaching_mark", 1),
            ("topic_path", 1),
            ("topic_station", 2),
            ("illustration", 1),
            ("illustration_passage", 1),
            ("illustration_tag", 1),
            ("trainer_card", 1),
            ("trainer_day", 1),
            ("trainer_setting", 1),
            ("quiz", 1),
            ("chain", 1),
            ("chain_member", 2),
            ("cross_link", 1),
            ("reading_log", 2),
        ])
        .collect();
    let c = upgrade(&db, 25, THIS, &more);
    assert_eq!(user_rows(&c, &old), user_rows(&old, &old), "every row as 0.5.0 left it");

    // The places in works through the app's own readers: the same block and characters.
    let work = |block_id: i64, char_start: i64, char_end: i64| Anchor::Work { work_slug: "sozzini-de-jesu-christo-servatore".into(), lang: "de".into(), block_id, char_start, char_end };
    let in_works = |a: &Anchor| matches!(a, Anchor::Work { .. });
    let marks = highlights::list(&c, &highlights::Filter::default(), 0, 50).unwrap();
    assert_eq!(marks.items.into_iter().map(|h| h.anchor).filter(in_works).collect::<Vec<_>>(), [work(12, 5, 30)]);
    let note = model::get_note(&c, 2).unwrap();
    assert_eq!((note.anchor, note.body.as_str()), (work(12, 0, 40), "Notiz zu einem Werk (Sozzini)."));
    let marks = bookmarks::list(&c, &bookmarks::BookmarkFilter::default(), bookmarks::BookmarkSort::Canon).unwrap();
    assert_eq!((marks[1].anchor.clone(), marks[1].label.as_str()), (work(57, 3, 64), "Hier weiterlesen"));
    assert_eq!(ranges::list(&c).unwrap()[0].name, "Paulusbriefe");

    check_common(&c);
    check_031(&c);
    drop(c);
    let _ = std::fs::remove_dir_all(db.parent().unwrap());
}

/// The next start of the same version takes no snapshot; a later version with the same schema
/// takes `before-<new version>` (not `schema…`), and nothing is lost on either.
#[test]
fn release_restart_and_next_version_snapshots_are_named_as_documented() {
    let db = install("restart", V031, "0.3.1");
    drop(upgrade(&db, 13, THIS, &ROWS_031));
    let after_first = safety::snapshots(&db).len();
    let (c, _) = safety::open_checked(&db, THIS).unwrap();
    drop(c);
    assert_eq!(safety::snapshots(&db).len(), after_first, "a restart of the same version takes no snapshot");
    let next = "99.0.0";
    let (c, _) = safety::open_checked(&db, next).unwrap();
    assert!(snapshot_named(&db, &format!("-before-{next}.db")).is_some(), "{:?}", safety::snapshots(&db));
    check_common(&c);
    drop(c);
    let _ = std::fs::remove_dir_all(db.parent().unwrap());
}

/// The fixtures are what they claim: the schema of the release, not today's.
#[test]
fn release_fixtures_hold_the_published_schemas() {
    for (sql, version) in [(V020, 5), (V031, 13), (V050, 25)] {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(sql).unwrap();
        assert_eq!(schema_version(&c).unwrap(), version);
        let tables: i64 = c.query_row("SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name IN ('saved_search', 'doc_link', 'sync_meta')", [], |r| r.get(0)).unwrap();
        assert_eq!(tables, match version { 5 => 0, 13 => 1, _ => 3 });
        // A shipped step never changes: today's first steps still build what that version has.
        let today = Connection::open_in_memory().unwrap();
        for ddl in schema::MIGRATIONS[..version as usize].iter().flat_map(|step| step.iter()) {
            today.execute_batch(ddl).unwrap();
        }
        let ddl = |c: &Connection| -> Vec<String> {
            c.prepare("SELECT name || ': ' || sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name").unwrap().query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect()
        };
        assert_eq!(ddl(&c), ddl(&today), "schema {version}");
    }
}
