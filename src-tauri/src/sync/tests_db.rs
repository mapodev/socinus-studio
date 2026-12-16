//! Studio against Studio through a real folder: two `user.db`s (in memory) linked to one
//! `.sscloud` file in a temporary folder, with the capture triggers, projections, conflicts,
//! encryption, provider siblings, offline edits and undo.

use std::path::PathBuf;

use rusqlite::Connection;
use serde_json::{json, Value};

use super::anchor::tests::Fake;
use super::catalogue::global;
use super::db;
use super::engine::{CycleOpts, DeviceConfig, Engine};
use super::file::{decode_file, read_header, KeySource};
use super::service;
use super::store::{FsFile, SyncFile};
use crate::user::{open_memory, undo};

pub(super) const T0: i64 = 1_796_774_400_000;

pub(super) struct Dev {
    pub(super) c: Connection,
    pub(super) e: Engine,
}

pub(super) fn dev(id: &str, pass: Option<&str>) -> Dev {
    let cfg = DeviceConfig {
        device_id: id.repeat(16)[..16].to_string(),
        name: format!("Mac {id}"),
        app: "studio".into(),
        platform: "macos".into(),
        app_version: "0.4.0".into(),
        skew_ms: 0,
        instance: id.repeat(32)[..32].to_string(),
        passphrase: pass.map(str::to_string),
        salt: pass.map(|_| "0123456789abcdef0123456789abcdef".to_string()),
        iter: 100_000,
        no_protect: false,
    };
    Dev { c: open_memory().unwrap(), e: Engine::new(&cfg, global().clone(), &Value::Null) }
}

pub(super) struct Folder(pub(super) PathBuf);

impl Folder {
    pub(super) fn new(tag: &str) -> Self {
        let d = std::env::temp_dir().join(format!("sscloud-db-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        Folder(d)
    }
    pub(super) fn file(&self) -> FsFile {
        FsFile::new(self.0.join("Socinus Sync.sscloud"))
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub(super) fn opts() -> CycleOpts {
    CycleOpts { lists_siblings: true, ..Default::default() }
}

pub(super) fn sync(d: &mut Dev, f: &FsFile, at: i64) -> super::engine::Report {
    service::cycle(&mut d.c, &mut d.e, &Fake, f, at, &opts()).unwrap()
}

pub(super) fn create(d: &mut Dev, f: &FsFile, at: i64) {
    service::link(&mut d.c, &mut d.e, &Fake, f, "66666666666666666666666666666666", None, at).unwrap();
}

pub(super) fn join(d: &mut Dev, f: &FsFile, at: i64) {
    let bytes = f.read().unwrap().unwrap();
    let dec = d.e.decode(&bytes).unwrap();
    let id = dec.header.sync_id.clone();
    service::link(&mut d.c, &mut d.e, &Fake, f, &id, Some(&dec.state), at).unwrap();
}

pub(super) fn count(c: &Connection, sql: &str) -> i64 {
    c.query_row(sql, [], |r| r.get(0)).unwrap()
}

pub(super) fn text(c: &Connection, sql: &str) -> String {
    c.query_row(sql, [], |r| r.get(0)).unwrap()
}

pub(super) const BIBLE: &str = "anchor_type, version, canon_from, canon_to, word_from, word_to";

pub(super) fn fill(c: &Connection) {
    c.execute_batch(&format!(
        "INSERT INTO bookmark_category (name, color, position, created_at, updated_at) VALUES ('Trost', 'green', 0, {T0}, {T0});
         INSERT INTO bookmark ({BIBLE}, label, created_at, category_id) VALUES ('bible', 'LUT1912', 43003016, 43003016, NULL, NULL, 'Joh 3,16', {T0}, 1);
         INSERT INTO highlight ({BIBLE}, color, style, created_at, updated_at) VALUES ('bible', 'LUT1912', 43003016, 43003016, 1, 2, 'yellow', 'fill', {T0}, {T0});
         INSERT INTO note ({BIBLE}, body, created_at, updated_at) VALUES ('bible', 'LUT1912', 43003017, 43003017, NULL, NULL, 'eins', {T0}, {T0});
         INSERT INTO tag (name, created_at) VALUES ('Gnade', {T0});
         INSERT INTO tag_link (tag_id, owner, owner_id) VALUES (1, 'note', 1);
         INSERT INTO collection (name, description, position, created_at, updated_at) VALUES ('Liste', '', 0, {T0}, {T0});
         INSERT INTO collection_item (collection_id, {BIBLE}, label, position, added_at) VALUES (1, 'bible', NULL, 43003016, 43003017, NULL, NULL, 'zwei Verse', 0, {T0});
         INSERT INTO plan_state (plan_id, start_day, active, updated_at) VALUES ('m-cheyne', 20000, 1, {T0});
         INSERT INTO plan_day (plan_id, day, completed_at) VALUES ('m-cheyne', 1, {T0});
         INSERT INTO prayer_list (name, position, created_at, updated_at) VALUES ('Familie', 0, {T0}, {T0});
         INSERT INTO prayer_item (list_id, title, position, created_at, updated_at) VALUES (1, 'Gesundheit', 0, {T0}, {T0});
         INSERT INTO prayer_ref (item_id, {BIBLE}) VALUES (1, 'bible', 'LUT1912', 43003016, 43003016, NULL, NULL);
         INSERT INTO prayer_log (item_id, day) VALUES (1, 20001);
         INSERT INTO folder (name, position, created_at, updated_at) VALUES ('Predigten', 0, {T0}, {T0});
         INSERT INTO note_document (title, doc_json, plain_text, created_at, updated_at, kind, folder_id) VALUES ('Entwurf',
           '{{\"type\":\"doc\",\"content\":[{{\"type\":\"paragraph\",\"content\":[{{\"type\":\"text\",\"text\":\"Hallo\"}}]}}]}}', 'Hallo', {T0}, {T0}, 'note', 1);
         INSERT INTO saved_search (name, kind, query, created_at, updated_at) VALUES ('Liebe', 'bible', 'Liebe', {T0}, {T0});
         INSERT INTO highlight_label (color, name, updated_at) VALUES ('green', 'Verheißung', {T0});
         INSERT INTO memory_verse ({BIBLE}, deck, due_day, created_at, updated_at) VALUES ('bible', 'LUT1912', 43003016, 43003016, NULL, NULL, 'Johannes', 20000, {T0}, {T0});
         INSERT INTO drill_card (card_id, ease, interval_days, reps, lapses, due_day, last_day, last_grade, updated_at) VALUES ('trinity-1:f', 2.5, 1, 1, 0, 20001, 20000, 2, {T0});
         INSERT INTO book_project (title, created_at, updated_at) VALUES ('Mein Buch', {T0}, {T0});
         INSERT INTO book_block (project_id, position, kind, data, created_at, updated_at) VALUES (1, 0, 'heading', '{{\"kind\":\"heading\",\"text\":\"Kapitel 1\",\"level\":1}}', {T0}, {T0});"
    ))
    .unwrap();
}

const TABLES: &[&str] = &[
    "bookmark_category", "bookmark", "highlight", "note", "tag", "tag_link", "collection", "collection_item", "plan_state", "plan_day",
    "prayer_list", "prayer_item", "prayer_ref", "prayer_log", "folder", "note_document", "saved_search", "highlight_label", "memory_verse",
    "drill_card", "book_project", "book_block",
];

fn counts(c: &Connection) -> Vec<(String, i64)> {
    TABLES.iter().map(|t| (t.to_string(), count(c, &format!("SELECT count(*) FROM {t}")))).collect()
}

#[test]
fn two_studios_sync_every_entity_through_a_folder() {
    let dir = Folder::new("all");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    fill(&a.c);
    create(&mut a, &f, T0 + 1000);
    assert!(f.read().unwrap().is_some());
    join(&mut b, &f, T0 + 2000);
    assert_eq!(counts(&b.c), counts(&a.c), "B shows everything A has");
    assert!(counts(&b.c).iter().all(|(_, n)| *n >= 1));
    // projections are exact where Studio has the data
    assert_eq!(text(&b.c, "SELECT label FROM bookmark"), "Joh 3,16");
    assert_eq!(count(&b.c, "SELECT word_to FROM highlight"), 2);
    assert_eq!(text(&b.c, "SELECT name FROM tag JOIN tag_link ON tag_link.tag_id = tag.id"), "Gnade");
    assert_eq!(text(&b.c, "SELECT b.name FROM bookmark_category b JOIN bookmark k ON k.category_id = b.id"), "Trost");
    // projections were not captured, nothing echoes: the next cycles write nothing
    assert_eq!(count(&b.c, "SELECT count(*) FROM sync_capture"), 0);
    assert!(!sync(&mut b, &f, T0 + 3000).wrote);
    assert!(!sync(&mut a, &f, T0 + 4000).wrote);
    assert!(!sync(&mut b, &f, T0 + 5000).wrote);
    // edits and deletes travel both ways
    b.c.execute("UPDATE note SET body = 'zwei', updated_at = ?1", [T0 + 6000]).unwrap();
    a.c.execute("DELETE FROM bookmark", []).unwrap();
    a.c.execute("DELETE FROM plan_day", []).unwrap();
    assert!(sync(&mut b, &f, T0 + 7000).wrote);
    assert!(sync(&mut a, &f, T0 + 8000).wrote);
    sync(&mut b, &f, T0 + 9000);
    for d in [&a, &b] {
        assert_eq!(text(&d.c, "SELECT body FROM note"), "zwei");
        assert_eq!(count(&d.c, "SELECT count(*) FROM bookmark"), 0);
        assert_eq!(count(&d.c, "SELECT count(*) FROM plan_day"), 0);
    }
    assert_eq!(counts(&a.c), counts(&b.c));
    assert!(!sync(&mut a, &f, T0 + 10_000).wrote);
    assert!(!sync(&mut b, &f, T0 + 11_000).wrote);
    assert_eq!(db::dirty_count(&a.c).unwrap(), 0);
}

#[test]
fn concurrent_note_edits_keep_both_texts() {
    let dir = Folder::new("conflict");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    fill(&a.c);
    create(&mut a, &f, T0 + 1000);
    join(&mut b, &f, T0 + 2000);
    a.c.execute("UPDATE note SET body = 'Fassung A'", []).unwrap();
    b.c.execute("UPDATE note SET body = 'Fassung B'", []).unwrap();
    sync(&mut a, &f, T0 + 3000);
    let r = sync(&mut b, &f, T0 + 4000);
    assert_eq!(r.copies.len(), 1, "one conflict copy");
    sync(&mut a, &f, T0 + 5000);
    for d in [&a, &b] {
        let mut bodies: Vec<String> = d.c.prepare("SELECT body FROM note ORDER BY body").unwrap().query_map([], |r| r.get(0)).unwrap().map(|x| x.unwrap()).collect();
        bodies.sort();
        assert_eq!(bodies, vec!["Fassung A", "Fassung B"]);
        assert_eq!(db::conflicts(&d.c, 200).unwrap().len(), 1, "the copy is marked");
    }
    // keeping the copy clears the mark everywhere
    let (e, lkey, _, _) = db::conflicts(&b.c, 1).unwrap().remove(0);
    assert!(db::dismiss_conflict(&b.c, &e, &lkey).unwrap());
    sync(&mut b, &f, T0 + 6000);
    sync(&mut a, &f, T0 + 7000);
    assert!(db::conflicts(&a.c, 200).unwrap().is_empty());
    assert_eq!(count(&a.c, "SELECT count(*) FROM note"), 2);
}

#[test]
fn offline_edits_merge_per_field() {
    let dir = Folder::new("offline");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    fill(&a.c);
    create(&mut a, &f, T0 + 1000);
    join(&mut b, &f, T0 + 2000);
    // A is offline: the file is away (renamed by the provider while downloading)
    let away = dir.0.join("away.bin");
    std::fs::rename(&f.path, &away).unwrap();
    a.c.execute("UPDATE bookmark SET label = 'von A'", []).unwrap();
    assert_eq!(sync(&mut a, &f, T0 + 3000).error, Some("E_MISSING"));
    std::fs::rename(&away, &f.path).unwrap();
    // later, B changes another field of the same bookmark and syncs
    b.c.execute("UPDATE bookmark SET note = 'von B'", []).unwrap();
    sync(&mut b, &f, T0 + 4000);
    sync(&mut a, &f, T0 + 5000);
    sync(&mut b, &f, T0 + 6000);
    for d in [&a, &b] {
        assert_eq!(text(&d.c, "SELECT label || '|' || note FROM bookmark"), "von A|von B");
    }
}

#[test]
fn encrypted_sets_need_the_passphrase() {
    let dir = Folder::new("enc");
    let f = dir.file();
    let mut a = dev("a", Some("lange Passphrase 1"));
    fill(&a.c);
    create(&mut a, &f, T0 + 1000);
    let bytes = f.read().unwrap().unwrap();
    assert!(read_header(&bytes).unwrap().enc.is_some());
    assert_eq!(decode_file(&bytes, KeySource::None).unwrap_err().code, "E_NEED_KEY");
    let wrong = dev("b", Some("eine andere Passphrase"));
    assert_eq!(wrong.e.decode(&bytes).unwrap_err().code, "E_WRONG_KEY");
    let mut b = dev("b", Some("lange Passphrase 1"));
    join(&mut b, &f, T0 + 2000);
    assert_eq!(counts(&b.c), counts(&a.c));
    // the body never appears in plain text in the file
    let raw = String::from_utf8_lossy(&f.read().unwrap().unwrap()).to_string();
    assert!(!raw.contains("Gesundheit"));
}

#[test]
fn provider_siblings_are_merged_and_retired() {
    let dir = Folder::new("siblings");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    fill(&a.c);
    create(&mut a, &f, T0 + 1000);
    join(&mut b, &f, T0 + 2000);
    let base = f.read().unwrap().unwrap();
    b.c.execute("UPDATE collection SET name = 'Neue Liste'", []).unwrap();
    sync(&mut b, &f, T0 + 3000);
    // the provider keeps B's upload as a conflicted copy and restores the older main file
    std::fs::write(dir.0.join("Socinus Sync (Marcins conflicted copy 2026-12-10).sscloud"), f.read().unwrap().unwrap()).unwrap();
    f.write(&base).unwrap();
    let r = sync(&mut a, &f, T0 + 4000);
    assert!(r.wrote && r.confirmed);
    assert_eq!(text(&a.c, "SELECT name FROM collection"), "Neue Liste");
    assert!(f.siblings().unwrap().is_empty(), "sibling retired");
    assert_eq!(f.retired().unwrap().len(), 1);
    assert!(!sync(&mut a, &f, T0 + 5000).wrote, "a retired copy is not merged again");
}

#[test]
fn protected_anchors_leave_no_text_in_the_file() {
    let dir = Folder::new("protect");
    let f = dir.file();
    let mut a = dev("a", None);
    a.c.execute_batch(&format!(
        "INSERT INTO highlight ({BIBLE}, color, style, created_at, updated_at) VALUES ('bible', 'RNT1630', 43003016, 43003016, 1, 2, 'blue', 'fill', {T0}, {T0});
         INSERT INTO note (anchor_type, work_slug, lang, block_id, char_start, char_end, body, created_at, updated_at) VALUES ('work', 'retter', 'de', 7, 2, 11, 'Gedanke', {T0}, {T0});"
    ))
    .unwrap();
    create(&mut a, &f, T0 + 1000);
    let dec = decode_file(&f.read().unwrap().unwrap(), KeySource::None).unwrap();
    let all = serde_json::to_string(&dec.state.iter().map(|(e, m)| (e.clone(), m.values().map(super::record::expanded).collect::<Vec<_>>())).collect::<Vec<_>>()).unwrap();
    for leak in ["Also hat", "Christus", "Gott"] {
        assert!(!all.contains(leak), "{leak} in the file");
    }
    let hl = dec.state["highlight"].values().next().unwrap();
    let anchor = &hl.f["anchor"].v;
    assert_eq!(anchor["r"], json!([5, 13]));
    assert!(anchor["tc"].is_string());
    let note = dec.state["note"].values().next().unwrap();
    assert_eq!(note.f["anchor"].v["sec"], json!("kap-1"));
}

#[test]
fn undo_after_a_remote_edit_is_a_conflict_not_a_loss() {
    let dir = Folder::new("undo");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    fill(&a.c);
    create(&mut a, &f, T0 + 1000);
    join(&mut b, &f, T0 + 2000);
    undo::action(&mut a.c, undo::Act::new("note.edit"), |tx| {
        tx.execute("UPDATE note SET body = 'lokal'", [])?;
        Ok(())
    })
    .unwrap();
    sync(&mut a, &f, T0 + 3000);
    sync(&mut b, &f, T0 + 4000);
    b.c.execute("UPDATE note SET body = 'entfernt'", []).unwrap();
    sync(&mut b, &f, T0 + 5000);
    let r = sync(&mut a, &f, T0 + 6000);
    assert!(r.applied > 0);
    assert_eq!(text(&a.c, "SELECT body FROM note"), "entfernt");
    // the sync's change is no undo step; undoing the own edit now meets a changed row
    let err = undo::undo_step(&mut a.c, None).unwrap_err().to_string();
    assert!(err.contains("undo.conflict"), "{err}");
    assert_eq!(text(&a.c, "SELECT body FROM note"), "entfernt");
}

#[test]
fn undo_replays_are_captured() {
    let dir = Folder::new("redo");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    fill(&a.c);
    create(&mut a, &f, T0 + 1000);
    join(&mut b, &f, T0 + 2000);
    undo::action(&mut a.c, undo::Act::new("tag.delete"), |tx| {
        tx.execute("DELETE FROM tag", [])?;
        Ok(())
    })
    .unwrap();
    sync(&mut a, &f, T0 + 3000);
    sync(&mut b, &f, T0 + 4000);
    assert_eq!(count(&b.c, "SELECT count(*) FROM tag_link"), 0);
    undo::undo_step(&mut a.c, None).unwrap();
    sync(&mut a, &f, T0 + 5000);
    sync(&mut b, &f, T0 + 6000);
    assert_eq!(text(&b.c, "SELECT name FROM tag"), "Gnade");
    assert_eq!(count(&b.c, "SELECT count(*) FROM tag_link"), 1);
}

#[test]
fn v14_databases_migrate_with_their_data() {
    let mut c = Connection::open_in_memory().unwrap();
    for step in &crate::user::schema::MIGRATIONS[..14] {
        for ddl in step.iter() {
            c.execute_batch(ddl).unwrap();
        }
    }
    c.execute("INSERT INTO schema_version (version) VALUES (14)", []).unwrap();
    fill(&c);
    let before = counts(&c);
    crate::user::migrate(&mut c).unwrap();
    undo::install(&c).unwrap();
    db::install(&c).unwrap();
    assert_eq!(crate::user::schema_version(&c).unwrap(), crate::user::schema::MIGRATIONS.len() as i64);
    assert_eq!(counts(&c), before);
    // not linked: nothing is captured
    c.execute("UPDATE note SET body = 'x'", []).unwrap();
    assert_eq!(count(&c, "SELECT count(*) FROM sync_capture"), 0);
}

#[test]
fn a_replacing_restore_rejoins_instead_of_deleting_everywhere() {
    use crate::user::backup;
    let dir = Folder::new("restore");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    fill(&a.c);
    let old = backup::collect(&a.c).unwrap();
    create(&mut a, &f, T0 + 1000);
    join(&mut b, &f, T0 + 2000);
    b.c.execute(&format!("INSERT INTO note ({BIBLE}, body, created_at, updated_at) VALUES ('bible', 'KJV', 1001001, 1001001, NULL, NULL, 'neu auf B', {T0}, {T0})"), []).unwrap();
    sync(&mut b, &f, T0 + 3000);
    // A restores an old backup: its deletions must not reach B
    backup::restore(&mut a.c, &old, backup::ImportMode::Replace).unwrap();
    assert_eq!(count(&a.c, "SELECT count(*) FROM sync_capture"), 0);
    assert!(db::meta(&a.c, "rejoin").unwrap().is_some());
    let bytes = f.read().unwrap().unwrap();
    let dec = a.e.decode(&bytes).unwrap();
    service::link(&mut a.c, &mut a.e, &Fake, &f, &dec.header.sync_id, Some(&dec.state), T0 + 4000).unwrap();
    sync(&mut b, &f, T0 + 5000);
    for d in [&a, &b] {
        assert_eq!(count(&d.c, "SELECT count(*) FROM note WHERE body = 'neu auf B'"), 1);
        assert_eq!(count(&d.c, "SELECT count(*) FROM bookmark"), 1);
        assert_eq!(count(&d.c, "SELECT count(*) FROM book_project"), 1, "identical rows are matched, not doubled");
    }
    assert_eq!(counts(&a.c), counts(&b.c));
}

#[test]
fn wiki_links_between_documents_survive_the_sync() {
    let dir = Folder::new("wiki");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    fill(&a.c);
    let target = crate::user::pack::ensure_uid(&a.c, "document", 1).unwrap();
    let doc = json!({"type": "doc", "content": [{"type": "paragraph", "content": [
        {"type": "text", "text": "siehe "}, {"type": "wikiLink", "attrs": {"target": "doc", "key": target, "label": "Entwurf"}}]}]});
    a.c.execute(
        "INSERT INTO note_document (title, doc_json, plain_text, created_at, updated_at, kind) VALUES ('Verweis', ?1, 'siehe Entwurf', ?2, ?2, 'note')",
        rusqlite::params![doc.to_string(), T0],
    )
    .unwrap();
    create(&mut a, &f, T0 + 1000);
    join(&mut b, &f, T0 + 2000);
    let on_b: i64 = b.c.query_row("SELECT id FROM note_document WHERE title = 'Entwurf'", [], |r| r.get(0)).unwrap();
    crate::user::links::refresh(&b.c).unwrap();
    let back = crate::user::links::backlinks(&b.c, on_b).unwrap();
    assert_eq!(back.len(), 1, "the link from 'Verweis' resolves on B");
}

#[test]
fn embedded_anchors_travel_in_wire_form() {
    let dir = Folder::new("embeds");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    let doc = json!({"type": "doc", "content": [
        {"type": "paragraph", "content": [{"type": "text", "text": "Meine Gedanken"}]},
        {"type": "verseEmbed", "attrs": {"anchor": {"type": "bible", "version": "LUT1912", "canonFrom": 43003016, "canonTo": 43003016}, "text": "Also hat Gott die Welt geliebt"}},
        {"type": "verseEmbed", "attrs": {"anchor": {"type": "bible", "version": "RNT1630", "canonFrom": 43003016, "canonTo": 43003016}}},
        {"type": "blockquote", "content": [
            {"type": "verseEmbed", "attrs": {"anchor": {"type": "work", "workSlug": "retter", "lang": "de", "blockId": 7, "charStart": 0, "charEnd": 6}}}]}]});
    a.c.execute(
        "INSERT INTO note_document (title, doc_json, plain_text, created_at, updated_at, kind) VALUES ('Mit Zitaten', ?1, 'Meine Gedanken', ?2, ?2, 'note')",
        rusqlite::params![doc.to_string(), T0],
    )
    .unwrap();
    let quote = json!({"kind": "quote", "anchor": {"type": "work", "workSlug": "retter", "lang": "de", "blockId": 7, "charStart": 0, "charEnd": 6}, "note": "dazu"});
    let bible = json!({"kind": "bible", "passages": [{"from": 43003016, "to": 43003017}], "versions": ["LUT1912"], "layout": "stacked", "verseNumbers": true});
    a.c.execute_batch(&format!("INSERT INTO book_project (title, created_at, updated_at) VALUES ('Buch', {T0}, {T0});")).unwrap();
    for (i, (k, d)) in [("quote", &quote), ("bible", &bible)].iter().enumerate() {
        a.c.execute(
            "INSERT INTO book_block (project_id, position, kind, data, created_at, updated_at) VALUES (1, ?1, ?2, ?3, ?4, ?4)",
            rusqlite::params![i as i64, k, d.to_string(), T0],
        )
        .unwrap();
    }
    create(&mut a, &f, T0 + 1000);
    let bytes = f.read().unwrap().unwrap();
    let wire: String = decode_file(&bytes, KeySource::None).unwrap().state.values().flat_map(|m| m.values()).map(|r| super::record::expanded(r).to_string()).collect();
    assert!(wire.contains("\"k\":\"w\"") && wire.contains("\"k\":\"v\""), "wire anchors in the file");
    assert!(!wire.contains("canonFrom") && !wire.contains("workSlug"), "Studio-shaped anchors in the file");
    assert!(!wire.contains("Christus"), "no work text in the file");
    join(&mut b, &f, T0 + 2000);
    let r = sync(&mut b, &f, T0 + 3000);
    assert_eq!(r.refused, 0);
    let got: Value = serde_json::from_str(&text(&b.c, "SELECT doc_json FROM note_document WHERE title = 'Mit Zitaten'")).unwrap();
    assert_eq!(got, doc, "B shows the same embeds");
    let blocks: Vec<(String, String)> = {
        let mut st = b.c.prepare("SELECT kind, data FROM book_block ORDER BY position").unwrap();
        st.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().map(Result::unwrap).collect()
    };
    assert_eq!(blocks.len(), 2);
    assert_eq!(serde_json::from_str::<Value>(&blocks[0].1).unwrap(), quote);
    assert_eq!(serde_json::from_str::<Value>(&blocks[1].1).unwrap(), bible);
}

#[test]
fn a_restore_stays_unlinked_until_the_rejoin_succeeds() {
    use super::engine::Inputs;
    use crate::user::backup;
    let dir = Folder::new("rejoin");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", Some("geheim1234")), dev("b", Some("geheim1234")));
    fill(&a.c);
    let old = backup::collect(&a.c).unwrap();
    create(&mut a, &f, T0 + 1000);
    join(&mut b, &f, T0 + 2000);
    backup::restore(&mut a.c, &old, backup::ImportMode::Replace).unwrap();
    let pending = |d: &Dev| db::meta(&d.c, "rejoin").unwrap().is_some() && count(&d.c, "SELECT enabled FROM sync_ctx") == 0;
    // no file yet (download pending): nothing happens, the request stays
    let none = service::rejoin(&mut a.c, &mut a.e, &Fake, &f, &Inputs::default(), T0 + 3000).unwrap();
    assert_eq!(none, Some("E_MISSING"));
    assert!(pending(&a));
    // a wrong key: the request stays
    let bytes = f.read().unwrap().unwrap();
    let good = a.e.passphrase.clone();
    a.e.passphrase = Some("falsch5678".into());
    let wrong = service::rejoin(&mut a.c, &mut a.e, &Fake, &f, &Inputs { main: Some(bytes.clone()), ..Default::default() }, T0 + 4000).unwrap();
    assert!(matches!(wrong, Some("E_WRONG_KEY") | Some("E_MAC")), "{wrong:?}");
    assert!(pending(&a));
    // a cut-off download: the request stays
    let cut = service::rejoin(&mut a.c, &mut a.e, &Fake, &f, &Inputs { main: Some(bytes[..bytes.len() / 2].to_vec()), ..Default::default() }, T0 + 4500).unwrap();
    assert!(cut.is_some());
    assert!(pending(&a));
    a.e.passphrase = good;
    let ok = service::rejoin(&mut a.c, &mut a.e, &Fake, &f, &Inputs { main: Some(bytes), ..Default::default() }, T0 + 5000).unwrap();
    assert_eq!(ok, None);
    assert!(db::meta(&a.c, "rejoin").unwrap().is_none());
    assert_eq!(count(&a.c, "SELECT enabled FROM sync_ctx"), 1, "captures again");
}

#[test]
fn joining_never_deletes_a_row_whose_id_the_file_buried() {
    let dir = Folder::new("buried");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    fill(&a.c);
    create(&mut a, &f, T0 + 1000);
    // A deletes its bookmark: the file holds a tombstone under the bookmark's seed id
    a.c.execute("DELETE FROM bookmark", []).unwrap();
    sync(&mut a, &f, T0 + 2000);
    // B has the identical bookmark and joins: it must keep it
    fill(&b.c);
    join(&mut b, &f, T0 + 3000);
    assert_eq!(count(&b.c, "SELECT count(*) FROM bookmark"), 1, "nothing is deleted by a join (§8.2)");
    sync(&mut a, &f, T0 + 4000);
    assert_eq!(count(&a.c, "SELECT count(*) FROM bookmark"), 1, "B's bookmark reaches A as a new one");
}

#[test]
fn the_join_preview_counts_children_once() {
    let dir = Folder::new("preview");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    fill(&a.c);
    fill(&b.c);
    create(&mut a, &f, T0 + 1000);
    let bytes = f.read().unwrap().unwrap();
    let dec = b.e.decode(&bytes).unwrap();
    // a stale map from an earlier link must not count either
    b.c.execute("INSERT INTO sync_map (entity, lkey, id) VALUES ('note', '1', 'ffffffffffffffffffffffffffffffff')", []).unwrap();
    let p = service::preview(&mut b.c, &mut b.e, &Fake, Some(&dec.state), T0 + 2000).unwrap();
    assert!(p.to_file.is_empty(), "identical rows, children included, are matched: {:?}", p.to_file);
    assert!(p.to_here.is_empty(), "{:?}", p.to_here);
    assert_eq!(count(&b.c, "SELECT count(*) FROM sync_map"), 1, "the preview leaves nothing behind");
}

#[test]
fn a_new_note_on_a_reused_rowid_is_no_conflict_copy() {
    let c = open_memory().unwrap();
    fill(&c);
    c.execute("INSERT INTO sync_conflict (entity, lkey, ref, created_at) VALUES ('note', '1', '{}', 0)", []).unwrap();
    c.execute("DELETE FROM note WHERE id = 1", []).unwrap();
    c.execute_batch(&format!("INSERT INTO note ({BIBLE}, body, created_at, updated_at) VALUES ('bible', 'KJV', 1001001, 1001001, NULL, NULL, 'neu', {T0}, {T0})")).unwrap();
    assert_eq!(count(&c, "SELECT id FROM note"), 1, "SQLite reuses the rowid");
    assert_eq!(count(&c, "SELECT count(*) FROM sync_conflict"), 0);
}

#[test]
fn an_editor_saving_over_a_synced_text_makes_a_conflict_copy() {
    use crate::user::{bookbuilder, model, prayer};
    let dir = Folder::new("lostupdate");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    fill(&a.c);
    create(&mut a, &f, T0 + 1000);
    join(&mut b, &f, T0 + 2000);
    let para = |s: &str| json!({"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": s}]}]});
    // A's editor shows the document and starts typing (autosave pending)
    let shown = model::get_document(&a.c, 1).unwrap();
    // meanwhile B (the phone) changes the text and A takes it over
    b.c.execute("UPDATE note_document SET doc_json = ?1, plain_text = 'vom Handy', updated_at = ?2", rusqlite::params![para("vom Handy").to_string(), T0 + 3000]).unwrap();
    sync(&mut b, &f, T0 + 3000);
    sync(&mut a, &f, T0 + 4000);
    assert!(text(&a.c, "SELECT doc_json FROM note_document WHERE id = 1").contains("vom Handy"));
    // A's pending save lands on top of the version it had shown
    let model::Saved { document: cur, conflict_copy: copy, .. } = model::save_document(&mut a.c, 1, "Entwurf", &para("vom Mac"), &[], Some(shown.updated_at)).unwrap();
    assert!(cur.doc.to_string().contains("vom Handy"), "the phone's text is not overwritten");
    let copy = copy.expect("the Mac's text becomes a conflict copy");
    assert!(copy.doc.to_string().contains("vom Mac"));
    // the editor goes on in the copy: later saves land there, never on the phone's text
    let model::Saved { document: more, conflict_copy: again, .. } = model::save_document(&mut a.c, copy.id, "Entwurf", &para("vom Mac, weiter"), &[], Some(copy.updated_at)).unwrap();
    assert!(again.is_none() && more.doc.to_string().contains("weiter"));
    assert!(text(&a.c, "SELECT doc_json FROM note_document WHERE id = 1").contains("vom Handy"));
    sync(&mut a, &f, T0 + 5000);
    sync(&mut b, &f, T0 + 6000);
    assert_eq!(count(&b.c, "SELECT count(*) FROM note_document"), 2, "both texts everywhere");
    assert_eq!(count(&b.c, "SELECT count(*) FROM sync_conflict WHERE entity = 'document'"), 1, "the copy is marked on B");
    // a save on top of the current version is a plain save
    let model::Saved { document: now, conflict_copy: none, .. } = model::save_document(&mut a.c, 1, "Entwurf", &para("weiter"), &[], Some(cur.updated_at)).unwrap();
    assert!(none.is_none() && now.doc.to_string().contains("weiter"));
    // prayer items and book blocks refuse a stale save
    let item = prayer::get_item(&a.c, 1).unwrap();
    a.c.execute("UPDATE prayer_item SET body = 'anders', updated_at = updated_at + 1 WHERE id = 1", []).unwrap();
    let input: prayer::ItemInput = serde_json::from_value(json!({"title": "Gesundheit", "body": "meins", "refs": []})).unwrap();
    assert!(matches!(prayer::update_item_from(&a.c, 1, &input, Some(item.updated_at)), Err(crate::user::UserError::ChangedElsewhere)));
    let block = bookbuilder::get_block(&a.c, 1).unwrap();
    a.c.execute("UPDATE book_block SET data = '{\"kind\":\"heading\",\"text\":\"Kapitel Eins\",\"level\":1}'", []).unwrap();
    let mine = serde_json::from_value(json!({"kind": "heading", "text": "Kapitel 1a", "level": 1})).unwrap();
    assert!(matches!(bookbuilder::update_block_from(&a.c, 1, mine, Some(block.data)), Err(crate::user::UserError::ChangedElsewhere)));
}

#[test]
fn redo_brings_the_conflict_copy_back_with_its_mark() {
    use crate::user::model;
    let dir = Folder::new("redocopy");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    fill(&a.c);
    create(&mut a, &f, T0 + 1000);
    join(&mut b, &f, T0 + 2000);
    let para = |s: &str| json!({"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": s}]}]});
    let shown = model::get_document(&a.c, 1).unwrap();
    b.c.execute("UPDATE note_document SET doc_json = ?1, plain_text = 'vom Handy', updated_at = ?2", rusqlite::params![para("vom Handy").to_string(), T0 + 3000]).unwrap();
    sync(&mut b, &f, T0 + 3000);
    sync(&mut a, &f, T0 + 4000);
    // the stale save makes a conflict copy inside one undo entry, as the editor's command does
    let model::Saved { conflict_copy: copy, .. } = undo::action_mut(&mut a.c, undo::Act::new("undo.doc.edit"), |c| model::save_document(c, 1, "Entwurf", &para("vom Mac"), &[], Some(shown.updated_at))).unwrap();
    let copy = copy.expect("conflict copy");
    let marked = |c: &Connection| count(c, &format!("SELECT count(*) FROM sync_conflict WHERE entity = 'document' AND lkey = '{}'", copy.id));
    assert_eq!(marked(&a.c), 1);
    undo::undo_step(&mut a.c, None).unwrap();
    assert_eq!(count(&a.c, &format!("SELECT count(*) FROM note_document WHERE id = {}", copy.id)), 0, "undo removes the copy");
    assert_eq!(marked(&a.c), 0);
    undo::redo_step(&mut a.c, None).unwrap();
    assert!(text(&a.c, &format!("SELECT doc_json FROM note_document WHERE id = {}", copy.id)).contains("vom Mac"));
    assert_eq!(marked(&a.c), 1, "redo brings the copy back as a conflict copy, not as a plain document");
    // undoing the deletion of the copy keeps its mark as well
    undo::action(&mut a.c, undo::Act::new("undo.doc.delete"), |tx| model::delete_document(tx, copy.id)).unwrap();
    assert_eq!(marked(&a.c), 0);
    undo::undo_step(&mut a.c, None).unwrap();
    assert_eq!(marked(&a.c), 1, "undo of the deletion restores the mark");
    sync(&mut a, &f, T0 + 5000);
    sync(&mut b, &f, T0 + 6000);
    assert_eq!(count(&b.c, "SELECT count(*) FROM sync_conflict WHERE entity = 'document'"), 1, "the copy is marked on B");
}

/// Plan §2.7 heavy user in `user.db`: link, idle cycle, one edit, join of a second device.
/// `cargo test --lib heavy_user_db -- --ignored --nocapture` (timings on stderr).
#[test]
#[ignore]
fn heavy_user_db_cycle_timings() {
    use std::time::Instant;
    let dir = Folder::new("heavy");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    let canon = |i: usize| ((1 + i / 1000) * 1_000_000 + (1 + (i / 25) % 40) * 1_000 + 1 + i % 25) as i64;
    let body: String = "Gnade und Wahrheit sind durch Jesus Christus geworden. ".repeat(8)[..400].to_string();
    let para = json!({"type": "paragraph", "content": [{"type": "text", "text": "Lorem ipsum dolor sit amet, consectetur adipiscing elit. ".repeat(10)}]});
    let doc = json!({"type": "doc", "content": vec![para; 52]}).to_string();
    let t = Instant::now();
    {
        let tx = a.c.transaction().unwrap();
        for i in 0..20_000 {
            tx.execute(&format!("INSERT INTO highlight ({BIBLE}, color, style, created_at, updated_at) VALUES ('bible', 'LUT1912', ?1, ?1, NULL, NULL, 'yellow', 'fill', ?2, ?2)"), rusqlite::params![canon(i), T0 + i as i64]).unwrap();
        }
        for i in 0..5_000 {
            tx.execute(&format!("INSERT INTO note ({BIBLE}, body, created_at, updated_at) VALUES ('bible', 'KJV', ?1, ?1, NULL, NULL, ?2, ?3, ?3)"), rusqlite::params![canon(i * 3), body, T0 + i as i64]).unwrap();
        }
        for i in 0..2_000 {
            tx.execute(&format!("INSERT INTO bookmark ({BIBLE}, label, created_at) VALUES ('bible', 'LUT1912', ?1, ?1, NULL, NULL, 'Stelle', ?2)"), rusqlite::params![canon(i * 7), T0 + i as i64]).unwrap();
        }
        for i in 0..300 {
            tx.execute(&format!("INSERT INTO memory_verse ({BIBLE}, deck, due_day, created_at, updated_at) VALUES ('bible', 'LUT1912', ?1, ?1, NULL, NULL, 'Deck', 20000, ?2, ?2)"), rusqlite::params![canon(i * 11), T0]).unwrap();
        }
        for i in 0..3_000 {
            tx.execute("INSERT INTO plan_day (plan_id, day, completed_at) VALUES (?1, ?2, ?3)", rusqlite::params![["m-cheyne", "chronological", "nt-90"][i % 3], (i / 3 + 1) as i64, T0]).unwrap();
        }
        tx.execute(&format!("INSERT INTO prayer_list (name, position, created_at, updated_at) VALUES ('Liste', 0, {T0}, {T0})"), []).unwrap();
        for i in 0..1_000 {
            tx.execute("INSERT INTO prayer_item (list_id, title, position, created_at, updated_at) VALUES (1, ?1, ?2, ?3, ?3)", rusqlite::params![format!("Anliegen {i}"), i as i64, T0 + i as i64]).unwrap();
        }
        for i in 0..60 {
            tx.execute("INSERT INTO note_document (title, doc_json, plain_text, created_at, updated_at, kind) VALUES (?1, ?2, '', ?3, ?3, 'note')", rusqlite::params![format!("Dokument {i}"), doc, T0 + i as i64]).unwrap();
        }
        tx.commit().unwrap();
    }
    eprintln!("heavy fill {} ms", t.elapsed().as_millis());
    let t = Instant::now();
    create(&mut a, &f, T0 + 100_000_000);
    let size = std::fs::metadata(&f.path).unwrap().len();
    eprintln!("heavy create (seed + first write) {} ms, file {:.2} MB", t.elapsed().as_millis(), size as f64 / 1e6);
    let t = Instant::now();
    assert!(!sync(&mut a, &f, T0 + 100_001_000).wrote);
    eprintln!("heavy idle cycle {} ms", t.elapsed().as_millis());
    a.c.execute("UPDATE note SET body = 'neu' WHERE id = 17", []).unwrap();
    // the phases as the runtime runs them, with the time `user.db` is held
    struct Timed<'a>(std::cell::RefCell<&'a mut Connection>, std::cell::Cell<std::time::Duration>);
    impl service::Db for Timed<'_> {
        fn lock<T>(&self, f: impl FnOnce(&mut Connection) -> crate::user::Result<T>) -> crate::user::Result<T> {
            let t = Instant::now();
            let r = f(&mut self.0.borrow_mut());
            self.1.set(self.1.get() + t.elapsed());
            r
        }
    }
    let t = Instant::now();
    let inputs = service::read_inputs(&f, Some(&mut Default::default()), T0 + 100_002_000).unwrap();
    a.e.predecode(&inputs);
    let t_read = t.elapsed();
    let db = Timed(std::cell::RefCell::new(&mut a.c), Default::default());
    let t = Instant::now();
    let (mut report, job) = service::apply_in(&db, &mut a.e, &Fake, &inputs, T0 + 100_002_000, &opts()).unwrap();
    let (t_apply, t_apply_lock) = (t.elapsed(), db.1.take());
    let t = Instant::now();
    let job = job.expect("one edit is written");
    let written = service::write_file(&f, &job);
    assert!(service::confirm_written(&db, &mut a.e, &Fake, &job, written, &mut report).unwrap());
    eprintln!(
        "heavy cycle with one edit: read+decode {} ms (no lock), apply {} ms ({} ms holding user.db), write+confirm {} ms ({} ms holding user.db)",
        t_read.as_millis(),
        t_apply.as_millis(),
        t_apply_lock.as_millis(),
        t.elapsed().as_millis(),
        db.1.get().as_millis()
    );
    drop(db);
    let t = Instant::now();
    join(&mut b, &f, T0 + 100_003_000);
    eprintln!("heavy join of an empty device {} ms", t.elapsed().as_millis());
    assert_eq!(counts(&a.c), counts(&b.c));
}

// ---- QA 0.4.0 hardening ---------------------------------------------------------------------------

/// Makes a folder read-only for the test's lifetime (writes into it fail, reads work).
#[cfg(unix)]
struct ReadOnly<'a>(&'a std::path::Path);

#[cfg(unix)]
impl<'a> ReadOnly<'a> {
    fn new(p: &'a std::path::Path) -> Self {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(p, std::fs::Permissions::from_mode(0o555)).unwrap();
        ReadOnly(p)
    }
}

#[cfg(unix)]
impl Drop for ReadOnly<'_> {
    fn drop(&mut self) {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(self.0, std::fs::Permissions::from_mode(0o755));
    }
}

#[cfg(unix)]
#[test]
fn a_failed_write_is_reported_not_taken_for_synced() {
    let dir = Folder::new("wfail");
    let f = dir.file();
    let mut a = dev("a", None);
    fill(&a.c);
    create(&mut a, &f, T0 + 1000);
    a.c.execute("UPDATE note SET body = 'neu'", []).unwrap();
    let r = {
        let _ro = ReadOnly::new(&dir.0);
        sync(&mut a, &f, T0 + 2000)
    };
    assert_eq!(r.error, Some("E_WRITE"), "the status shows the write error");
    assert!(!r.confirmed);
    let r = sync(&mut a, &f, T0 + 3000);
    assert!(r.wrote && r.confirmed && r.error.is_none(), "the change is written once the folder is writable again");
    let mut b = dev("b", None);
    join(&mut b, &f, T0 + 4000);
    assert_eq!(text(&b.c, "SELECT body FROM note"), "neu");
}

#[test]
fn a_link_whose_first_write_fails_leaves_nothing_linked() {
    let dir = Folder::new("lfail");
    let gone = FsFile::new(dir.0.join("gone").join("Socinus Sync.sscloud"));
    let mut a = dev("a", None);
    fill(&a.c);
    let r = service::link(&mut a.c, &mut a.e, &Fake, &gone, "66666666666666666666666666666666", None, T0 + 1000);
    assert!(r.is_err(), "creating the file failed: {r:?}");
    assert_eq!(count(&a.c, "SELECT enabled FROM sync_ctx"), 0, "no capture without a link");
    a.c.execute("UPDATE note SET body = 'danach'", []).unwrap();
    assert_eq!(count(&a.c, "SELECT count(*) FROM sync_capture"), 0, "sync_capture does not grow for nobody");
}

#[test]
fn a_cycle_after_a_replacing_restore_waits_for_the_rejoin() {
    use crate::user::backup;
    let dir = Folder::new("restore-race");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    fill(&a.c);
    let old = backup::collect(&a.c).unwrap();
    create(&mut a, &f, T0 + 1000);
    join(&mut b, &f, T0 + 2000);
    b.c.execute(&format!("INSERT INTO note ({BIBLE}, body, created_at, updated_at) VALUES ('bible', 'KJV', 1001001, 1001001, NULL, NULL, 'neu auf B', {T0}, {T0})"), []).unwrap();
    sync(&mut b, &f, T0 + 3000);
    let before = f.read().unwrap();
    // the runtime looked at the rejoin flag before the restore landed
    backup::restore(&mut a.c, &old, backup::ImportMode::Replace).unwrap();
    let r = sync(&mut a, &f, T0 + 4000);
    assert_eq!(r.error, Some("E_REJOIN"), "the cycle sees the request inside its transaction");
    assert!(!r.wrote);
    assert_eq!(f.read().unwrap(), before, "nothing of the restored state reaches the file");
    assert!(db::meta(&a.c, "rejoin").unwrap().is_some(), "the request stays");
}

/// A sync file that counts every access.
struct Probe<'a> {
    f: &'a FsFile,
    calls: std::cell::Cell<usize>,
}

impl SyncFile for Probe<'_> {
    fn name(&self) -> String {
        self.f.name()
    }
    fn stat(&self) -> std::io::Result<Option<super::store::FileStat>> {
        self.calls.set(self.calls.get() + 1);
        self.f.stat()
    }
    fn read(&self) -> std::io::Result<Option<Vec<u8>>> {
        self.calls.set(self.calls.get() + 1);
        self.f.read()
    }
    fn write(&self, bytes: &[u8]) -> std::io::Result<()> {
        self.calls.set(self.calls.get() + 1);
        self.f.write(bytes)
    }
    fn siblings(&self) -> std::io::Result<Vec<String>> {
        self.calls.set(self.calls.get() + 1);
        self.f.siblings()
    }
    fn read_sibling(&self, name: &str) -> std::io::Result<Vec<u8>> {
        self.calls.set(self.calls.get() + 1);
        self.f.read_sibling(name)
    }
    fn retire_sibling(&self, from: &str, to: &str) -> std::io::Result<()> {
        self.calls.set(self.calls.get() + 1);
        self.f.retire_sibling(from, to)
    }
    fn retired(&self) -> std::io::Result<Vec<String>> {
        self.calls.set(self.calls.get() + 1);
        self.f.retired()
    }
    fn remove_retired(&self, name: &str) -> std::io::Result<()> {
        self.calls.set(self.calls.get() + 1);
        self.f.remove_retired(name)
    }
}

#[test]
fn confirming_a_write_under_the_database_lock_does_not_touch_the_file() {
    let dir = Folder::new("confirm-io");
    let f = dir.file();
    let mut a = dev("a", None);
    fill(&a.c);
    create(&mut a, &f, T0 + 1000);
    // a provider copy beside the file: merged, then retired after the confirmed write
    std::fs::write(dir.0.join("Socinus Sync (1).sscloud"), f.read().unwrap().unwrap()).unwrap();
    a.c.execute("UPDATE note SET body = 'neu'", []).unwrap();
    let inputs = service::read_inputs(&f, Some(a.e.sibling_memo(T0 + 2000)), T0 + 2000).unwrap();
    a.e.predecode(&inputs);
    let before = a.e.mirror.clone();
    let (report, job) = service::apply(&mut a.c, &mut a.e, &Fake, &inputs, before, T0 + 2000, &opts()).unwrap();
    let job = job.expect("a write");
    assert_eq!(job.siblings.len(), 1);
    a.e.siblings.judged(&report.siblings, T0 + 2000);
    let back = service::write_file(&f, &job).unwrap();
    // confirming (under the lock) has no file to touch; retiring runs after the lock is released
    assert!(service::confirm(&mut a.c, &mut a.e, &Fake, &job, back.as_deref()).unwrap());
    a.e.siblings.confirmed(T0 + 2000);
    let probe = Probe { f: &f, calls: std::cell::Cell::new(0) };
    service::retire(&probe, &mut a.e.siblings, T0 + 2000, T0 + 2000);
    assert!(probe.calls.get() > 0);
    assert!(f.siblings().unwrap().is_empty(), "the provider copy is retired");
}

/// `user.db` behind a flag that is set while it is locked; counts the files encoded or decoded
/// while it was (compression, encryption and parsing never hold the database).
struct Watched<'a> {
    c: std::cell::RefCell<&'a mut Connection>,
    locked: &'a std::cell::Cell<bool>,
    coded: &'a std::cell::Cell<usize>,
}

impl service::Db for Watched<'_> {
    fn lock<T>(&self, f: impl FnOnce(&mut Connection) -> crate::user::Result<T>) -> crate::user::Result<T> {
        let coded = super::engine::CODED.with(|c| c.get());
        self.locked.set(true);
        let r = f(&mut self.c.borrow_mut());
        self.locked.set(false);
        self.coded.set(self.coded.get() + super::engine::CODED.with(|c| c.get()) - coded);
        r
    }
}

/// A sync file that counts accesses made while `user.db` is locked.
struct Guarded<'a> {
    f: &'a FsFile,
    locked: &'a std::cell::Cell<bool>,
    under_lock: std::cell::Cell<usize>,
    calls: std::cell::Cell<usize>,
}

impl Guarded<'_> {
    fn hit(&self) {
        self.calls.set(self.calls.get() + 1);
        if self.locked.get() {
            self.under_lock.set(self.under_lock.get() + 1);
        }
    }
}

impl SyncFile for Guarded<'_> {
    fn name(&self) -> String {
        self.f.name()
    }
    fn stat(&self) -> std::io::Result<Option<super::store::FileStat>> {
        self.hit();
        self.f.stat()
    }
    fn read(&self) -> std::io::Result<Option<Vec<u8>>> {
        self.hit();
        self.f.read()
    }
    fn write(&self, bytes: &[u8]) -> std::io::Result<()> {
        self.hit();
        self.f.write(bytes)
    }
    fn siblings(&self) -> std::io::Result<Vec<String>> {
        self.hit();
        self.f.siblings()
    }
    fn read_sibling(&self, name: &str) -> std::io::Result<Vec<u8>> {
        self.hit();
        self.f.read_sibling(name)
    }
    fn retire_sibling(&self, from: &str, to: &str) -> std::io::Result<()> {
        self.hit();
        self.f.retire_sibling(from, to)
    }
    fn retired(&self) -> std::io::Result<Vec<String>> {
        self.hit();
        self.f.retired()
    }
    fn remove_retired(&self, name: &str) -> std::io::Result<()> {
        self.hit();
        self.f.remove_retired(name)
    }
}

#[test]
fn linking_syncing_and_rejoining_never_touch_the_file_under_the_database_lock() {
    use crate::user::backup;
    let dir = Folder::new("lock-io");
    let f = dir.file();
    let locked = std::cell::Cell::new(false);
    let coded = std::cell::Cell::new(0);
    let g = Guarded { f: &f, locked: &locked, under_lock: Default::default(), calls: Default::default() };
    let mut a = dev("a", None);
    fill(&a.c);
    let old = backup::collect(&a.c).unwrap();
    {
        let db = Watched { c: std::cell::RefCell::new(&mut a.c), locked: &locked, coded: &coded };
        service::link_in(&db, &mut a.e, &Fake, &g, "66666666666666666666666666666666", None, T0 + 1000).unwrap();
    }
    std::fs::write(dir.0.join("Socinus Sync (1).sscloud"), f.read().unwrap().unwrap()).unwrap();
    a.c.execute("UPDATE note SET body = 'neu'", []).unwrap();
    {
        let db = Watched { c: std::cell::RefCell::new(&mut a.c), locked: &locked, coded: &coded };
        let before = super::engine::CODED.with(|c| c.get());
        let r = service::cycle_in(&db, &mut a.e, &Fake, &g, T0 + 2000, &opts()).unwrap();
        assert!(r.confirmed && r.wrote);
        assert!(super::engine::CODED.with(|c| c.get()) - before >= 3, "read, encode and read-back were coded");
        assert_eq!(coded.get(), 0, "a cycle encodes and decodes outside the user.db lock");
    }
    backup::restore(&mut a.c, &old, backup::ImportMode::Replace).unwrap();
    {
        let inputs = service::read_inputs(&f, Some(&mut Default::default()), T0 + 3000).unwrap();
        let db = Watched { c: std::cell::RefCell::new(&mut a.c), locked: &locked, coded: &coded };
        assert_eq!(service::rejoin_in(&db, &mut a.e, &Fake, &g, &inputs, T0 + 3000).unwrap(), None);
    }
    assert!(g.calls.get() > 5, "the file was used");
    assert_eq!(g.under_lock.get(), 0, "no file access while user.db is locked");
}

#[test]
fn a_mass_deletion_arriving_in_the_file_waits_for_the_user() {
    let dir = Folder::new("mass-delete");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    for i in 0..150 {
        a.c.execute(
            &format!("INSERT INTO note ({BIBLE}, body, created_at, updated_at) VALUES ('bible', 'KJV', ?1, ?1, NULL, NULL, ?2, {T0}, {T0})"),
            rusqlite::params![1_000_000 + (i / 30 + 1) * 1000 + i % 30 + 1, format!("Notiz {i}")],
        )
        .unwrap();
    }
    create(&mut a, &f, T0 + 1000);
    join(&mut b, &f, T0 + 2000);
    assert_eq!(count(&b.c, "SELECT count(*) FROM note"), 150);
    // a writer (a hostile one with write access to a plaintext set, or a slip on another device)
    // deletes everything: the tombstones arrive in the file
    a.c.execute("DELETE FROM note", []).unwrap();
    sync(&mut a, &f, T0 + 3000);
    assert_eq!(count(&a.c, "SELECT count(*) FROM note"), 0, "the deleting device's own deletes are its own");
    let r = sync(&mut b, &f, T0 + 4000);
    assert_eq!(count(&b.c, "SELECT count(*) FROM note"), 150, "B keeps them until the user decides");
    assert_eq!(b.e.held_deletes.len(), 150);
    assert!(r.warnings.iter().any(|w| w.starts_with("E_MASS_DELETE")));
    assert!(!r.wrote, "holding changes nothing in the file");
    let resolve = |d: &mut Dev, apply: bool, at: i64| {
        let before = d.e.mirror.clone();
        let cat = d.e.cat.clone();
        let tx = d.c.transaction().unwrap();
        let mut l = db::DbLocal::new(&tx, &Fake, &cat);
        d.e.resolve_deletes(&mut l, apply, at);
        db::save_engine(&tx, &d.e, &before).unwrap();
        tx.commit().unwrap();
    };
    // keep: the entries come back everywhere
    resolve(&mut b, false, T0 + 5000);
    assert!(sync(&mut b, &f, T0 + 6000).wrote);
    sync(&mut a, &f, T0 + 7000);
    assert_eq!(count(&a.c, "SELECT count(*) FROM note"), 150, "kept entries are restored on the deleting device");
    assert!(b.e.held_deletes.is_empty());
    // a held state survives a restart (it is stored with the engine)
    a.c.execute("DELETE FROM note", []).unwrap();
    sync(&mut a, &f, T0 + 8000);
    sync(&mut b, &f, T0 + 9000);
    let mut again = dev("b", None);
    db::load_engine(&b.c, &mut again.e).unwrap();
    assert_eq!(again.e.held_deletes.len(), 150);
    // apply: the deletes happen here too, and nothing echoes
    resolve(&mut b, true, T0 + 10_000);
    assert_eq!(count(&b.c, "SELECT count(*) FROM note"), 0);
    assert!(!sync(&mut b, &f, T0 + 11_000).wrote);
}

#[test]
fn a_rejoin_whose_first_cycle_fails_keeps_the_link_identity() {
    use super::engine::Inputs;
    use crate::user::backup;
    let dir = Folder::new("rejoin-keep");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", Some("geheim1234")), dev("b", Some("geheim1234")));
    fill(&a.c);
    let old = backup::collect(&a.c).unwrap();
    create(&mut a, &f, T0 + 1000);
    join(&mut b, &f, T0 + 2000);
    backup::restore(&mut a.c, &old, backup::ImportMode::Replace).unwrap();
    // the file was read, but the folder is gone when the re-join's first cycle runs
    let bytes = f.read().unwrap().unwrap();
    let gone = FsFile::new(dir.0.join("gone").join("Socinus Sync.sscloud"));
    let r = service::rejoin(&mut a.c, &mut a.e, &Fake, &gone, &Inputs { main: Some(bytes), ..Default::default() }, T0 + 3000).unwrap();
    assert_eq!(r, Some("E_MISSING"));
    assert!(db::meta(&a.c, "rejoin").unwrap().is_some(), "the request stays");
    assert_eq!(count(&a.c, "SELECT enabled FROM sync_ctx"), 0, "nothing is captured meanwhile");
    // after a restart the engine is still this device of this encrypted set
    let mut again = dev("z", None);
    assert!(db::load_engine(&a.c, &mut again.e).unwrap(), "the link state survives");
    assert_eq!(again.e.device_id, a.e.device_id);
    assert_eq!(again.e.sync_id, a.e.sync_id);
    assert!(matches!(again.e.enc_expected, Some(Some(_))), "a plaintext file is still refused (E_DOWNGRADE)");
}

#[test]
fn held_mass_deletes_are_not_acknowledged_and_applying_them_captures_nothing() {
    let dir = Folder::new("mass-ack");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    for i in 0..120 {
        a.c.execute(
            &format!("INSERT INTO note ({BIBLE}, body, created_at, updated_at) VALUES ('bible', 'KJV', ?1, ?1, NULL, NULL, ?2, {T0}, {T0})"),
            rusqlite::params![1_000_000 + (i / 30 + 1) * 1000 + i % 30 + 1, format!("Notiz {i}")],
        )
        .unwrap();
    }
    a.c.execute_batch("INSERT INTO tag (name, created_at) VALUES ('Gnade', 0); INSERT INTO tag_link (tag_id, owner, owner_id) SELECT 1, 'note', id FROM note").unwrap();
    create(&mut a, &f, T0 + 1000);
    join(&mut b, &f, T0 + 2000);
    a.c.execute("DELETE FROM note", []).unwrap();
    sync(&mut a, &f, T0 + 3000);
    sync(&mut b, &f, T0 + 4000);
    assert!(b.e.held_deletes.len() >= 120, "{}", b.e.held_deletes.len());
    // B still shows the rows: its acknowledgement would let the tombstones be dropped (§5.7) and
    // leave the rows here without a record
    let own = b.e.device_id.clone();
    for (e, id) in &b.e.held_deletes {
        let r = super::merge::get(&b.e.mirror, e, id).unwrap();
        assert!(!r.ak.iter().flatten().any(|d| *d == own), "held tombstone {e}:{id} acknowledged");
    }
    // applying them removes the rows as the sync does, not as own deletes of B
    let before = b.e.mirror.clone();
    let cat = b.e.cat.clone();
    let tx = b.c.transaction().unwrap();
    let mut l = db::DbLocal::new(&tx, &Fake, &cat);
    db::resolve_deletes(&mut b.e, &mut l, true, T0 + 5000).unwrap();
    db::save_engine(&tx, &b.e, &before).unwrap();
    tx.commit().unwrap();
    assert_eq!(count(&b.c, "SELECT count(*) FROM note"), 0);
    assert_eq!(count(&b.c, "SELECT count(*) FROM sync_capture"), 0, "cascades are no own changes");
    sync(&mut b, &f, T0 + 6000);
    for (e, m) in &b.e.mirror {
        for r in m.values().filter(|r| r.del.v && e == "note") {
            assert!(r.ak.iter().flatten().any(|d| *d == own), "acknowledged once applied");
        }
    }
}

#[test]
fn a_captured_change_that_cannot_be_stamped_is_shown_as_not_synced() {
    let dir = Folder::new("stamp-fail");
    let f = dir.file();
    let mut a = dev("a", None);
    fill(&a.c);
    create(&mut a, &f, T0 + 1000);
    // the note's record carries the last stamp before 2100 (§4.1): no successor exists
    let id = text(&a.c, "SELECT id FROM sync_map WHERE entity = 'note' AND lkey = '1'");
    let last = "4102444800000.ffff.bbbbbbbbbbbbbbbb";
    let r = a.e.mirror.get_mut("note").unwrap().get_mut(&id).unwrap();
    r.del.h = last.into();
    for fs in r.f.values_mut() {
        fs.h = last.into();
    }
    a.c.execute("UPDATE note SET body = 'lokal'", []).unwrap();
    sync(&mut a, &f, T0 + 2000);
    assert!(a.e.not_synced.contains(&super::engine::key("note", &id)), "the edit is not dropped silently");
}

#[test]
fn a_device_that_synced_before_joins_without_a_ghost_of_itself() {
    // The machine synced an earlier set (restore generation 9, kept outside user.db). A new link
    // starts at that generation (runtime::SyncState::new_engine), so its first cycle keeps the
    // deviceId and the file lists each device once.
    let dir = Folder::new("ghost");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    fill(&a.c);
    create(&mut a, &f, T0 + 1000);
    b.e.gen_outside = 9;
    b.e.gen = 9;
    let id = b.e.device_id.clone();
    join(&mut b, &f, T0 + 2000);
    sync(&mut b, &f, T0 + 3000);
    sync(&mut a, &f, T0 + 4000);
    assert_eq!(b.e.device_id, id, "no rotation on a fresh link");
    let dec = a.e.decode(&f.read().unwrap().unwrap()).unwrap();
    let live = dec.state.get("device").map_or(0, |d| d.values().filter(|r| !r.del.v).count());
    assert_eq!(live, 2, "one record per device");
}

#[test]
fn siblings_that_cannot_be_merged_do_not_block_the_others() {
    let dir = Folder::new("siblings-bad");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    fill(&a.c);
    create(&mut a, &f, T0 + 1000);
    join(&mut b, &f, T0 + 2000);
    let base = f.read().unwrap().unwrap();
    b.c.execute("UPDATE collection SET name = 'Neue Liste'", []).unwrap();
    sync(&mut b, &f, T0 + 3000);
    let good = f.read().unwrap().unwrap();
    f.write(&base).unwrap();
    // nine copies beside the file that are no sync file of this set; the good copy sorts last
    for i in 1..=9 {
        std::fs::write(dir.0.join(format!("Socinus Sync ({i}).sscloud")), b"not a sync file").unwrap();
    }
    std::fs::write(dir.0.join("Socinus Sync (z).sscloud"), &good).unwrap();
    for n in 0..2 {
        sync(&mut a, &f, T0 + 4000 + n * 1000);
    }
    assert_eq!(text(&a.c, "SELECT name FROM collection"), "Neue Liste", "the good copy is merged");
    assert!(!dir.0.join("Socinus Sync (z).sscloud").exists(), "and retired");
    assert_eq!(f.siblings().unwrap().len(), 9, "the others are left alone");
}

#[test]
fn bible_studies_and_sermons_sync_like_notes() {
    use crate::user::structured;
    let dir = Folder::new("study");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    create(&mut a, &f, T0 + 1000);
    join(&mut b, &f, T0 + 2000);
    let work = json!({"type": "work", "workSlug": "retter", "lang": "de", "blockId": 7, "charStart": 0, "charEnd": 6});
    let study = json!({"type": "study", "passage": {"canonFrom": 59001019, "canonTo": 59001027}, "version": "LUT1912", "lang": "de", "intro": "Hören und Tun",
        "sections": [{"kind": "catechism", "title": "Katechismus", "questions": [{"id": "k1", "text": "Christus", "answer": "meine Antwort", "label": "Vom Gehorsam", "anchor": work}]}],
        "quotes": [{"anchor": work, "label": "Sozzini", "note": "dazu"}]});
    let sermon = json!({"type": "sermon", "passage": {"canonFrom": 43003016, "canonTo": 43003016}, "version": "LUT1912", "lang": "de",
        "items": [{"id": "i1", "kind": "point", "level": 0, "text": "Gottes Liebe", "refs": [{"canonFrom": 43003016, "canonTo": 43003017}]}]});
    for (kind, raw) in [("study", &study), ("sermon", &sermon)] {
        let (doc, plain) = structured::sanitize(kind, raw).unwrap();
        a.c.execute(
            "INSERT INTO note_document (title, doc_json, plain_text, created_at, updated_at, kind) VALUES (?1, ?2, ?3, ?4, ?4, ?1)",
            rusqlite::params![kind, doc.to_string(), plain, T0],
        )
        .unwrap();
    }
    sync(&mut a, &f, T0 + 3000);
    assert!(a.e.not_synced.is_empty(), "nothing refused at fold time: {:?}", a.e.not_synced);
    let wire: String = decode_file(&f.read().unwrap().unwrap(), KeySource::None).unwrap().state.values().flat_map(|m| m.values()).map(|r| super::record::expanded(r).to_string()).collect();
    assert!(wire.contains("\"type\":\"study\"") && wire.contains("\"type\":\"sermon\""), "both in the file");
    assert!(wire.contains("\"k\":\"w\"") && !wire.contains("workSlug"), "wire anchors in the file");
    assert!(!wire.contains("Christus"), "no work text in the file");
    let r = sync(&mut b, &f, T0 + 4000);
    assert_eq!(r.refused, 0);
    for kind in ["study", "sermon"] {
        let q = format!("SELECT doc_json FROM note_document WHERE kind = '{kind}'");
        assert_eq!(serde_json::from_str::<Value>(&text(&b.c, &q)).unwrap(), serde_json::from_str::<Value>(&text(&a.c, &q)).unwrap(), "{kind} on B");
    }
}

/// A [`service::Db`] that counts its locks and safety snapshots.
struct Counting<'a> {
    c: std::cell::RefCell<&'a mut Connection>,
    locks: std::cell::Cell<usize>,
    snaps: std::cell::Cell<usize>,
}

impl<'a> Counting<'a> {
    fn new(c: &'a mut Connection) -> Self {
        Counting { c: std::cell::RefCell::new(c), locks: Default::default(), snaps: Default::default() }
    }
}

impl service::Db for Counting<'_> {
    fn lock<T>(&self, f: impl FnOnce(&mut Connection) -> crate::user::Result<T>) -> crate::user::Result<T> {
        self.locks.set(self.locks.get() + 1);
        f(&mut self.c.borrow_mut())
    }
    fn safety_snapshot(&self, _reason: &str) -> crate::user::Result<()> {
        self.snaps.set(self.snaps.get() + 1);
        Ok(())
    }
}

/// Device b, joined to an empty set, and a file in which device a added `n` highlights.
fn large_merge(tag: &str, n: i64) -> (Folder, Dev) {
    let dir = Folder::new(tag);
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    create(&mut a, &f, T0 + 1000);
    join(&mut b, &f, T0 + 2000);
    for i in 0..n {
        a.c.execute(
            &format!("INSERT INTO highlight ({BIBLE}, color, style, created_at, updated_at) VALUES ('bible', 'LUT1912', ?1, ?1, NULL, NULL, 'yellow', 'fill', {T0}, {T0})"),
            [43_003_001 + i],
        )
        .unwrap();
    }
    sync(&mut a, &f, T0 + 3000);
    (dir, b)
}

/// A first link or a phone's import (file already decoded, hundreds of new records): the safety
/// snapshot comes first, then one pass under the lock, not a thrown-away pass plus a second one.
#[test]
fn a_known_large_merge_takes_the_snapshot_first_and_runs_once() {
    let (dir, mut b) = large_merge("large-known", 250);
    let f = dir.file();
    let at = T0 + 4000;
    let inputs = service::read_inputs(&f, None, at).unwrap();
    b.e.predecode(&inputs);
    let db = Counting::new(&mut b.c);
    let (report, _) = service::apply_in(&db, &mut b.e, &Fake, &inputs, at, &opts()).unwrap();
    assert_eq!((db.snaps.get(), db.locks.get()), (1, 1));
    assert!(report.applied > service::SNAPSHOT_APPLIED && !report.needs_snapshot, "{report:?}");
    drop(db);
    assert_eq!(count(&b.c, "SELECT count(*) FROM highlight"), 250);
}

/// A large merge only the guarded pass finds (the file was not decoded before): it stops before
/// the file is encoded, keeps the decoded file for the second pass, and the snapshot is taken.
#[test]
fn a_large_merge_found_by_the_guard_stops_before_encoding() {
    let (dir, mut b) = large_merge("large-guard", 250);
    let f = dir.file();
    let at = T0 + 4000;
    let inputs = service::read_inputs(&f, None, at).unwrap();
    {
        let tx = b.c.transaction().unwrap();
        let cat = b.e.cat.clone();
        let mut local = db::DbLocal::new(&tx, &Fake, &cat);
        let guarded = CycleOpts { snapshot_above: Some(service::SNAPSHOT_APPLIED), ..opts() };
        let (r, job) = b.e.cycle(&mut local, &inputs, at, &guarded);
        assert!(r.needs_snapshot && job.is_none(), "{r:?}");
        assert!(inputs.decoded.borrow().is_some(), "the decoded file is kept for the second pass");
    }
    db::load_engine(&b.c, &mut b.e).unwrap();
    *inputs.decoded.borrow_mut() = None;
    let db = Counting::new(&mut b.c);
    let (report, _) = service::apply_in(&db, &mut b.e, &Fake, &inputs, at, &opts()).unwrap();
    assert_eq!((db.snaps.get(), db.locks.get()), (1, 2));
    assert!(report.error.is_none(), "{report:?}");
    drop(db);
    assert_eq!(count(&b.c, "SELECT count(*) FROM highlight"), 250);
}

/// A small merge: one pass, no snapshot.
#[test]
fn a_small_merge_needs_no_snapshot() {
    let (dir, mut b) = large_merge("small", 5);
    let f = dir.file();
    let at = T0 + 4000;
    let inputs = service::read_inputs(&f, None, at).unwrap();
    b.e.predecode(&inputs);
    let db = Counting::new(&mut b.c);
    service::apply_in(&db, &mut b.e, &Fake, &inputs, at, &opts()).unwrap();
    assert_eq!((db.snaps.get(), db.locks.get()), (0, 1));
    drop(db);
    assert_eq!(count(&b.c, "SELECT count(*) FROM highlight"), 5);
}

/// The stamp pass turns captures into dirty stamps and stores the clock, without touching the
/// mirror (`service::stamp` asserts that under test); the next cycle sends the change.
#[test]
fn the_stamp_pass_stamps_captures_without_the_mirror() {
    let dir = Folder::new("stamp");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    fill(&a.c);
    create(&mut a, &f, T0 + 1000);
    join(&mut b, &f, T0 + 2000);
    a.c.execute("UPDATE note SET body = 'zwei' WHERE id = 1", []).unwrap();
    assert!(count(&a.c, "SELECT count(*) FROM sync_capture") > 0);
    let clock_before = a.e.clock.l;
    assert!(service::stamp(&mut a.c, &mut a.e).unwrap() > 0);
    assert_eq!(count(&a.c, "SELECT count(*) FROM sync_capture"), 0);
    assert!(db::dirty_count(&a.c).unwrap() > 0);
    assert!(a.e.clock.l >= clock_before);
    sync(&mut a, &f, T0 + 3000);
    sync(&mut b, &f, T0 + 4000);
    assert_eq!(text(&b.c, "SELECT body FROM note WHERE id = 1"), "zwei");
}

/// A local write that fails inside the stamp pass (here: every insert into `sync_dirty`) fails
/// the pass and rolls it back: the captures stay for the next pass instead of being dropped with
/// the stamps, so the change is never shown as synced without being sent.
#[test]
fn a_failing_dirty_write_rolls_the_stamp_pass_back() {
    let dir = Folder::new("stamp-dirty-fail");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    fill(&a.c);
    create(&mut a, &f, T0 + 1000);
    join(&mut b, &f, T0 + 2000);
    a.c.execute("UPDATE note SET body = 'zwei' WHERE id = 1", []).unwrap();
    let captured = count(&a.c, "SELECT count(*) FROM sync_capture");
    assert!(captured > 0);
    a.c.execute_batch("CREATE TRIGGER fail_dirty BEFORE INSERT ON sync_dirty BEGIN SELECT RAISE(ABORT, 'forced'); END;").unwrap();
    assert!(service::stamp(&mut a.c, &mut a.e).is_err(), "a lost stamp must fail the pass");
    assert_eq!(count(&a.c, "SELECT count(*) FROM sync_capture"), captured, "the captures stay");
    assert_eq!(db::dirty_count(&a.c).unwrap(), 0);
    a.c.execute_batch("DROP TRIGGER fail_dirty").unwrap();
    assert!(service::stamp(&mut a.c, &mut a.e).unwrap() > 0);
    assert!(db::dirty_count(&a.c).unwrap() > 0);
    sync(&mut a, &f, T0 + 3000);
    sync(&mut b, &f, T0 + 4000);
    assert_eq!(text(&b.c, "SELECT body FROM note WHERE id = 1"), "zwei");
}

/// A local write that fails while a link seeds the rows (here: every insert into `sync_dirty`)
/// fails the link before anything is committed (`DbLocal::check`): nothing stays linked, and the
/// next link sends every row.
#[test]
fn a_failing_seed_write_leaves_nothing_linked() {
    let dir = Folder::new("seed-fail");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    fill(&a.c);
    a.c.execute_batch("CREATE TRIGGER fail_dirty BEFORE INSERT ON sync_dirty BEGIN SELECT RAISE(ABORT, 'forced'); END;").unwrap();
    let r = service::link(&mut a.c, &mut a.e, &Fake, &f, "66666666666666666666666666666666", None, T0 + 1000);
    assert!(r.is_err(), "a lost seed write must fail the link: {r:?}");
    assert_eq!(count(&a.c, "SELECT enabled FROM sync_ctx"), 0, "nothing linked");
    a.c.execute_batch("DROP TRIGGER fail_dirty").unwrap();
    create(&mut a, &f, T0 + 2000);
    join(&mut b, &f, T0 + 3000);
    assert_eq!(count(&b.c, "SELECT count(*) FROM note"), count(&a.c, "SELECT count(*) FROM note"));
}
