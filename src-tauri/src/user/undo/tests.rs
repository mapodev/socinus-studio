use super::*;
use crate::user::drill::{self, DrillCard};
use crate::user::{backup, model, open_db, open_memory, pack, plans, safety};

fn bible() -> Anchor {
    Anchor::Bible { version: None, canon_from: 45_008_028, canon_to: 45_008_028, word_from: None, word_to: None }
}

fn verse(n: i64) -> Anchor {
    Anchor::Bible { version: None, canon_from: 43_003_000 + n, canon_to: 43_003_000 + n, word_from: None, word_to: None }
}

fn highlights(c: &Connection) -> i64 {
    count(c, "SELECT count(*) FROM highlight")
}

fn count(c: &Connection, sql: &str) -> i64 {
    c.query_row(sql, [], |r| r.get(0)).unwrap()
}

/// Every journaled row of the database (with its rowid), for before/after comparisons.
fn dump(c: &Connection) -> Vec<String> {
    let mut out = Vec::new();
    for t in journaled_tables(c).unwrap() {
        let info = table_info(c, &t).unwrap();
        let sql = format!("SELECT rowid, {} FROM main.{} ORDER BY rowid", row_json(&info.cols, ""), ident(&t));
        let mut stmt = c.prepare(&sql).unwrap();
        let rows = stmt.query_map([], |r| Ok(format!("{t}#{}:{}", r.get::<_, i64>(0)?, r.get::<_, String>(1)?))).unwrap();
        out.extend(rows.map(|r| r.unwrap()));
    }
    out
}

/// Runs one action, then checks that undo restores the rows exactly (same rowids) and redo
/// brings the change back.
fn round_trip<R>(c: &mut Connection, label: &'static str, run: impl FnOnce(&mut Connection) -> R) {
    let before = dump(c);
    run(c);
    let after = dump(c);
    assert_ne!(before, after, "{label} changed nothing");
    let step = undo_step(c, None).unwrap().expect(label);
    assert_eq!(step.entry.label_key, label);
    assert_eq!(dump(c), before, "undo {label}");
    let step = redo_step(c, None).unwrap().expect(label);
    assert_eq!(step.direction, Direction::Redo);
    assert_eq!(dump(c), after, "redo {label}");
}

fn act<T>(c: &mut Connection, label: &'static str, f: impl FnOnce(&Transaction<'_>) -> Result<T>) -> T {
    action(c, Act::new(label), f).unwrap()
}

fn act_mut<T>(c: &mut Connection, label: &'static str, f: impl FnOnce(&mut Connection) -> Result<T>) -> T {
    action_mut(c, Act::new(label), f).unwrap()
}

fn ui(kind: &str, scope: &str, undo: i64, redo: i64, coalesce: Option<&str>) -> UiEntry {
    serde_json::from_value(serde_json::json!({
        "type": kind, "labelKey": "undo.settings.change", "scope": scope, "undo": undo, "redo": redo, "coalesceKey": coalesce
    }))
    .unwrap()
}

#[test]
fn action_runs_the_closure_and_commits() {
    let mut c = open_memory().unwrap();
    let act = Act::new("undo.highlight.add").anchor(&bible());
    let h = action(&mut c, act, |tx| model::add_highlight(tx, &bible(), "yellow", "fill")).unwrap();
    assert!(h.id > 0);
    assert_eq!(highlights(&c), 1);
    let s = state(&c, None).unwrap();
    assert!(s.can_undo);
    assert_eq!(s.undo.unwrap().label_args["anchor"]["canonFrom"], 45_008_028);
}

#[test]
fn failing_action_rolls_back_and_leaves_no_journal() {
    let mut c = open_memory().unwrap();
    let r: Result<()> = action(&mut c, Act::new("undo.highlight.add"), |tx| {
        model::add_highlight(tx, &bible(), "yellow", "fill")?;
        Err(UserError::Invalid("boom".into()))
    });
    assert!(r.is_err());
    assert_eq!(highlights(&c), 0);
    // A model function that fails inside its own transaction.
    assert!(action_mut(&mut c, Act::new("undo.note.edit"), |c| model::update_note(c, 99, "x", &[])).is_err());
    assert_eq!(count(&c, "SELECT count(*) FROM undo_action"), 0);
    assert_eq!(count(&c, "SELECT count(*) FROM undo_change"), 0);
    assert_eq!(count(&c, "SELECT count(*) FROM temp.undo_ctx"), 0);
    // The next action is journaled normally.
    act(&mut c, "undo.highlight.add", |tx| model::add_highlight(tx, &bible(), "yellow", "fill"));
    assert_eq!(count(&c, "SELECT count(*) FROM undo_change"), 1);
}

#[test]
fn an_action_that_changes_nothing_is_not_recorded() {
    let mut c = open_memory().unwrap();
    let h = act(&mut c, "undo.highlight.add", |tx| model::add_highlight(tx, &bible(), "yellow", "fill"));
    // The row is written but does not change.
    act(&mut c, "undo.highlight.change", |tx| Ok(tx.execute("UPDATE highlight SET color = color WHERE id = ?1", [h.id])?));
    assert_eq!(count(&c, "SELECT count(*) FROM undo_action"), 1);
}

#[test]
fn every_kind_of_user_data_round_trips() {
    let mut c = open_memory().unwrap();
    // highlights
    let h = act(&mut c, "undo.highlight.add", |tx| model::add_highlight(tx, &bible(), "yellow", "fill"));
    round_trip(&mut c, "undo.highlight.change", |c| {
        act(c, "undo.highlight.change", |tx| model::update_highlight(tx, h.id, "green", "underline"));
    });
    round_trip(&mut c, "undo.highlight.delete", |c| act(c, "undo.highlight.delete", |tx| model::delete_highlight(tx, h.id)));
    // notes with tags
    round_trip(&mut c, "undo.note.add", |c| {
        act_mut(c, "undo.note.add", |c| model::add_note(c, &verse(16), "Love", &["grace".into(), "John".into()]));
    });
    let note: i64 = c.query_row("SELECT max(id) FROM note", [], |r| r.get(0)).unwrap();
    round_trip(&mut c, "undo.note.edit", |c| {
        act_mut(c, "undo.note.edit", |c| model::update_note(c, note, "Love of God", &["grace".into(), "faith".into()]));
    });
    round_trip(&mut c, "undo.note.delete", |c| act(c, "undo.note.delete", |tx| model::delete_note(tx, note)));
    // folders and documents
    let f = act(&mut c, "undo.folder.create", |tx| model::create_folder(tx, "Romans"));
    round_trip(&mut c, "undo.folder.rename", |c| {
        act(c, "undo.folder.rename", |tx| model::rename_folder(tx, f.id, "Römer"));
    });
    let doc = serde_json::json!({ "type": "doc", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "Grace" }] }] });
    round_trip(&mut c, "undo.doc.create", |c| {
        act_mut(c, "undo.doc.create", |c| model::create_document(c, "note", Some(f.id), "Grace", &doc, &["grace".into()]));
    });
    let d: i64 = c.query_row("SELECT max(id) FROM note_document", [], |r| r.get(0)).unwrap();
    round_trip(&mut c, "undo.doc.move", |c| act(c, "undo.doc.move", |tx| model::move_document(tx, d, None)));
    round_trip(&mut c, "undo.folder.delete", |c| act(c, "undo.folder.delete", |tx| model::delete_folder(tx, f.id)));
    // tags
    let tag: i64 = c.query_row("SELECT id FROM tag WHERE name = 'grace'", [], |r| r.get(0)).unwrap();
    round_trip(&mut c, "undo.tag.rename", |c| act_mut(c, "undo.tag.rename", |c| model::rename_tag(c, tag, "Gnade")));
    round_trip(&mut c, "undo.tag.delete", |c| act(c, "undo.tag.delete", |tx| model::delete_tag(tx, tag)));
    // verse lists
    let col = act(&mut c, "undo.list.create", |tx| model::create_collection(tx, "Love", ""));
    let a = act(&mut c, "undo.list.add-item", |tx| model::add_item(tx, col.id, &verse(16), "a"));
    let b = act(&mut c, "undo.list.add-item", |tx| model::add_item(tx, col.id, &verse(17), "b"));
    round_trip(&mut c, "undo.list.edit", |c| {
        act(c, "undo.list.edit", |tx| model::update_collection(tx, col.id, "Liebe", "1 Joh 4"));
    });
    round_trip(&mut c, "undo.list.reorder-items", |c| {
        act_mut(c, "undo.list.reorder-items", |c| model::reorder_items(c, col.id, &[b.id, a.id]));
    });
    round_trip(&mut c, "undo.list.edit-item", |c| act(c, "undo.list.edit-item", |tx| model::update_item(tx, a.id, "first")));
    round_trip(&mut c, "undo.list.remove-item", |c| act(c, "undo.list.remove-item", |tx| model::remove_item(tx, a.id)));
    act(&mut c, "undo.list.create", |tx| model::create_collection(tx, "Faith", ""));
    let ids: Vec<i64> = c.prepare("SELECT id FROM collection ORDER BY id DESC").unwrap().query_map([], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect();
    round_trip(&mut c, "undo.list.reorder", |c| act_mut(c, "undo.list.reorder", |c| model::reorder_collections(c, &ids)));
    round_trip(&mut c, "undo.list.delete", |c| act(c, "undo.list.delete", |tx| model::delete_collection(tx, col.id)));
    // bookmarks and visited passages
    let bm = act(&mut c, "undo.bookmark.add", |tx| model::add_bookmark(tx, &verse(3), "x"));
    round_trip(&mut c, "undo.bookmark.delete", |c| act(c, "undo.bookmark.delete", |tx| model::delete_bookmark(tx, bm.id)));
    for n in 1..=3 {
        model::add_history(&c, &verse(n)).unwrap();
    }
    round_trip(&mut c, "undo.history.clear", |c| act(c, "undo.history.clear", |tx| model::clear_history(tx)));
    // reading plans (text primary keys, implicit rowids)
    round_trip(&mut c, "undo.plan.start", |c| {
        act(c, "undo.plan.start", |tx| plans::start(tx, "nt-90", 20_000));
    });
    round_trip(&mut c, "undo.plan.mark", |c| {
        act(c, "undo.plan.mark", |tx| plans::set_day(tx, "nt-90", 2, true));
    });
    round_trip(&mut c, "undo.plan.pause", |c| {
        act(c, "undo.plan.pause", |tx| plans::set_active(tx, "nt-90", false));
    });
    round_trip(&mut c, "undo.plan.remove", |c| act(c, "undo.plan.remove", |tx| plans::remove(tx, "nt-90")));
    // objection trainer (REAL column)
    let card = DrillCard {
        card_id: "trinity:f".into(),
        ease: 2.36,
        interval: 3,
        reps: 1,
        lapses: 0,
        due_day: 20_003,
        last_day: 20_000,
        last_grade: 2,
        updated_at: 0,
    };
    round_trip(&mut c, "undo.drill.practice", |c| {
        act(c, "undo.drill.practice", |tx| drill::save(tx, &card));
    });
    round_trip(&mut c, "undo.drill.reset", |c| {
        act(c, "undo.drill.reset", |tx| drill::reset(tx, None));
    });
}

#[test]
fn deleting_a_document_comes_back_with_tags_folder_and_uid() {
    let mut c = open_memory().unwrap();
    let f = model::create_folder(&c, "Romans").unwrap();
    let doc = serde_json::json!({ "type": "doc", "content": [] });
    let d = model::create_document(&mut c, "note", Some(f.id), "Grace", &doc, &["grace".into(), "faith".into()]).unwrap();
    let uid = pack::ensure_uid(&c, pack::OWNER_DOCUMENT, d.id).unwrap();
    let links = |c: &Connection| count(c, &format!("SELECT count(*) FROM tag_link WHERE owner = 'document' AND owner_id = {}", d.id));
    let uids = |c: &Connection| count(c, &format!("SELECT count(*) FROM item_uid WHERE owner = 'document' AND owner_id = {}", d.id));
    let before = dump(&c);
    act(&mut c, "undo.doc.delete", |tx| model::delete_document(tx, d.id));
    assert_eq!((links(&c), uids(&c), count(&c, "SELECT count(*) FROM tag")), (0, 0, 0));
    let step = undo_step(&mut c, None).unwrap().unwrap();
    assert_eq!(step.entry.changes, 6); // document, 2 links, uid, 2 orphaned tags
    assert_eq!(dump(&c), before);
    let back = model::get_document(&c, d.id).unwrap();
    assert_eq!((back.folder_id, back.tags.len()), (Some(f.id), 2));
    assert_eq!(pack::find_uid(&c, pack::OWNER_DOCUMENT, &uid).unwrap(), Some(d.id));
    redo_step(&mut c, None).unwrap().unwrap();
    assert_eq!((links(&c), uids(&c)), (0, 0));
    assert!(model::get_document(&c, d.id).is_err());
}

#[test]
fn replace_deletions_are_journaled() {
    let mut c = open_memory().unwrap();
    c.execute("INSERT INTO item_uid (owner, uid, owner_id) VALUES ('note', 'abcdef0123', 1)", []).unwrap();
    let before = dump(&c);
    act(&mut c, "undo.pack.import", |tx| {
        Ok(tx.execute("INSERT OR REPLACE INTO item_uid (owner, uid, owner_id) VALUES ('note', 'abcdef0123', 2)", [])?)
    });
    undo_step(&mut c, None).unwrap().unwrap();
    assert_eq!(dump(&c), before);
}

#[test]
fn a_new_action_clears_the_redo_branch_of_its_scope_only() {
    let mut c = open_memory().unwrap();
    act(&mut c, "undo.highlight.add", |tx| model::add_highlight(tx, &verse(1), "yellow", "fill"));
    let s = record_ui(&c, &ui("settings.patch", "settings", 1, 2, None)).unwrap();
    assert_eq!(undo_step(&mut c, None).unwrap().unwrap().entry.id, s);
    assert_eq!(undo_step(&mut c, None).unwrap().unwrap().entry.label_key, "undo.highlight.add");
    assert_eq!(highlights(&c), 0);
    // New data action: the undone highlight can no longer be redone, the setting can.
    act(&mut c, "undo.bookmark.add", |tx| model::add_bookmark(tx, &verse(2), ""));
    let redo = redo_step(&mut c, None).unwrap().unwrap();
    assert_eq!(redo.entry.id, s);
    assert_eq!(redo.ui.unwrap().payload, 2);
    assert!(redo_step(&mut c, None).unwrap().is_none());
    assert_eq!(count(&c, "SELECT count(*) FROM undo_action WHERE label_key = 'undo.highlight.add'"), 0);
    // An info entry (a file was written) keeps the redo branch.
    undo_step(&mut c, None).unwrap().unwrap();
    record_info(&c, Act::new("undo.export.pdf").scope(Scope::Settings)).unwrap();
    assert!(state(&c, None).unwrap().can_redo);
}

#[test]
fn fifty_autosaves_become_one_entry_with_the_first_old_row() {
    let mut c = open_memory().unwrap();
    let text = |s: &str| serde_json::json!({ "type": "doc", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": s }] }] });
    let d = model::create_document(&mut c, "note", None, "Romans", &text("start"), &["tag".into()]).unwrap();
    let save = |c: &mut Connection, s: String| {
        let act = Act::new("undo.doc.edit").arg("title", "Romans").coalesce(format!("doc:{}", d.id));
        action_mut(c, act, |c| model::update_document(c, d.id, "Romans", &text(&s), &["tag".into()])).unwrap();
    };
    for i in 0..50 {
        save(&mut c, format!("typing {i}"));
    }
    assert_eq!(count(&c, "SELECT count(*) FROM undo_action"), 1);
    assert_eq!(count(&c, "SELECT count(*) FROM undo_change"), 1);
    let old: String = c.query_row("SELECT old_row FROM undo_change", [], |r| r.get(0)).unwrap();
    assert!(old.contains("start") && !old.contains("typing"));
    undo_step(&mut c, None).unwrap().unwrap();
    assert_eq!(model::get_document(&c, d.id).unwrap().doc, text("start"));
    redo_step(&mut c, None).unwrap().unwrap();
    assert_eq!(model::get_document(&c, d.id).unwrap().doc, text("typing 49"));
    // After a step, after `seal` (editor blur) and after the time window a new entry starts.
    save(&mut c, "a".into());
    assert_eq!(count(&c, "SELECT count(*) FROM undo_action"), 2);
    seal(&c).unwrap();
    save(&mut c, "b".into());
    assert_eq!(count(&c, "SELECT count(*) FROM undo_action"), 3);
    c.execute("UPDATE undo_action SET updated_at = updated_at - ?1", [COALESCE_MS + 1]).unwrap();
    save(&mut c, "c".into());
    assert_eq!(count(&c, "SELECT count(*) FROM undo_action"), 4);
    save(&mut c, "d".into());
    assert_eq!(count(&c, "SELECT count(*) FROM undo_action"), 4);
}

#[test]
fn autosave_of_a_200_kb_document_stays_fast() {
    let mut c = open_memory().unwrap();
    let big = |i: usize| {
        let para = format!("{i} Lorem ipsum dolor sit amet, \"quoted\" text ünd Umlaute. ");
        let text: String = para.repeat(200_000 / para.len());
        serde_json::json!({ "type": "doc", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": text }] }] })
    };
    let d = model::create_document(&mut c, "note", None, "Big", &big(0), &[]).unwrap();
    let docs: Vec<Value> = (1..=41).map(big).collect();
    let time = |c: &mut Connection, journal: bool, docs: &[Value]| {
        let mut ms: Vec<f64> = Vec::new();
        for doc in docs {
            let t = std::time::Instant::now();
            if journal {
                let act = Act::new("undo.doc.edit").arg("title", "Big").coalesce(format!("doc:{}", d.id));
                action_mut(c, act, |c| model::update_document(c, d.id, "Big", doc, &[])).unwrap();
            } else {
                model::update_document(c, d.id, "Big", doc, &[]).unwrap();
            }
            ms.push(t.elapsed().as_secs_f64() * 1000.0);
        }
        ms.sort_by(f64::total_cmp);
        ms[ms.len() / 2]
    };
    let plain = time(&mut c, false, &docs[..20]);
    let journaled = time(&mut c, true, &docs[20..]);
    eprintln!("200 KB autosave: plain {plain:.2} ms, journaled {journaled:.2} ms (median)");
    // Debug builds are several times slower than the release app; the budget is for release.
    let budget = if cfg!(debug_assertions) { 25.0 } else { 5.0 } * crate::budget::timing_scale();
    assert!(journaled - plain <= budget, "journal adds {:.2} ms", journaled - plain);
    assert_eq!(count(&c, "SELECT count(*) FROM undo_change"), 1);
}

#[test]
fn an_oversized_action_is_kept_as_info() {
    let mut c = open_memory().unwrap();
    TEST_CAPS.with(|caps| caps.set(Some((5, MAX_ACTION_BYTES))));
    act(&mut c, "undo.backup.import", |tx| {
        for n in 1..=10 {
            model::add_bookmark(tx, &verse(n), "")?;
        }
        Ok(())
    });
    TEST_CAPS.with(|caps| caps.set(None));
    let rec = take_recorded().unwrap();
    assert!(rec.too_large);
    let e = list(&c, None, None, 10).unwrap().remove(0);
    // The triggers stopped journaling right after the cap (5 + 1 rows), not after 10.
    assert_eq!((e.id, e.kind, e.changes), (rec.id, EntryKind::Info, 6));
    assert_eq!(e.label_args["tooLarge"], true);
    assert_eq!(count(&c, "SELECT count(*) FROM undo_change"), 0);
    assert!(!state(&c, None).unwrap().can_undo);
    assert_eq!(count(&c, "SELECT count(*) FROM bookmark"), 10);
    // The cap holds for a coalescing key as a whole.
    TEST_CAPS.with(|caps| caps.set(Some((3, MAX_ACTION_BYTES))));
    for n in 20..23 {
        action(&mut c, Act::new("undo.bookmark.add").coalesce("k"), |tx| model::add_bookmark(tx, &verse(n), "")).unwrap();
    }
    assert_eq!(list(&c, None, None, 1).unwrap()[0].kind, EntryKind::Db);
    action(&mut c, Act::new("undo.bookmark.add").coalesce("k"), |tx| model::add_bookmark(tx, &verse(30), "")).unwrap();
    TEST_CAPS.with(|caps| caps.set(None));
    assert_eq!(list(&c, None, None, 1).unwrap()[0].kind, EntryKind::Info);
}

#[test]
fn failures_name_the_entry_and_it_can_be_skipped() {
    let mut c = open_memory().unwrap();
    act(&mut c, "undo.bookmark.add", |tx| model::add_bookmark(tx, &verse(1), ""));
    let id = record_ui(&c, &ui("layout.close", "app", 1, 2, None)).unwrap();
    c.execute("UPDATE undo_action SET payload = '{' WHERE id = ?1", [id]).unwrap();
    let err = undo_step(&mut c, None).unwrap_err().to_string();
    assert_eq!(err, format!("{FAILED}:{id}"));
    // Nothing moved: the same entry stays on top until it is skipped.
    assert_eq!(state(&c, None).unwrap().undo.unwrap().id, id);
    skip(&c, id).unwrap();
    undo_step(&mut c, None).unwrap().unwrap();
    assert_eq!(count(&c, "SELECT count(*) FROM bookmark"), 0);
    // A jump stops at the failing step and names it; the steps before it stay done.
    redo_step(&mut c, None).unwrap().unwrap();
    let bad = record_ui(&c, &ui("layout.close", "app", 1, 2, None)).unwrap();
    act(&mut c, "undo.bookmark.add", |tx| model::add_bookmark(tx, &verse(2), ""));
    c.execute("UPDATE undo_action SET payload = 'x' WHERE id = ?1", [bad]).unwrap();
    let first = list(&c, None, None, 10).unwrap().into_iter().find(|e| e.label_key == "undo.bookmark.add" && e.id < bad).unwrap();
    let j = jump(&mut c, None, first.id).unwrap();
    assert_eq!(j.steps.len(), 1);
    assert_eq!(j.failed, Some(Failure { id: bad, conflict: false }));
    assert_eq!(count(&c, "SELECT count(*) FROM bookmark"), 1);
}

#[test]
fn replay_side_effects_join_the_entry() {
    let mut c = open_memory().unwrap();
    let doc = serde_json::json!({ "type": "doc", "content": [] });
    let d = act_mut(&mut c, "undo.doc.create", |c| model::create_document(c, "note", None, "Grace", &doc, &[]));
    // A uid made outside any action (copying a note link) is deleted by the undo's cascade ...
    let uid = crate::user::pack::ensure_uid(&c, "document", d.id).unwrap();
    undo_step(&mut c, None).unwrap().unwrap();
    assert_eq!(count(&c, "SELECT count(*) FROM item_uid"), 0);
    // ... and comes back with the redo, then goes again with the next undo.
    redo_step(&mut c, None).unwrap().unwrap();
    let back: String = c.query_row("SELECT uid FROM item_uid WHERE owner = 'document' AND owner_id = ?1", [d.id], |r| r.get(0)).unwrap();
    assert_eq!(back, uid);
    // Seen while redoing a delete: the next undo restores it.
    act(&mut c, "undo.doc.delete", |tx| model::delete_document(tx, d.id));
    undo_step(&mut c, None).unwrap().unwrap();
    assert_eq!(count(&c, "SELECT count(*) FROM item_uid"), 1);
    redo_step(&mut c, None).unwrap().unwrap();
    assert_eq!(count(&c, "SELECT count(*) FROM item_uid"), 0);
    undo_step(&mut c, None).unwrap().unwrap();
    assert_eq!(count(&c, "SELECT count(*) FROM item_uid"), 1);
}

#[test]
fn a_reused_implicit_rowid_does_not_block_the_way_back() {
    let mut c = open_memory().unwrap();
    let d = act_mut(&mut c, "undo.doc.create", |c| model::create_document(c, "note", None, "Grace", &serde_json::json!({ "type": "doc", "content": [] }), &[]));
    crate::user::pack::ensure_uid(&c, "document", d.id).unwrap();
    let rid: i64 = c.query_row("SELECT rowid FROM item_uid", [], |r| r.get(0)).unwrap();
    act(&mut c, "undo.doc.delete", |tx| model::delete_document(tx, d.id));
    // Another uid made outside the journal takes the freed rowid.
    let other = act(&mut c, "undo.highlight.add", |tx| model::add_highlight(tx, &bible(), "yellow", "fill"));
    crate::user::pack::ensure_uid(&c, "highlight", other.id).unwrap();
    assert_eq!(c.query_row::<i64, _, _>("SELECT rowid FROM item_uid", [], |r| r.get(0)).unwrap(), rid);
    // The highlight stays (its entry is skipped), so its uid keeps the rowid.
    let top = state(&c, None).unwrap().undo.unwrap();
    skip(&c, top.id).unwrap();
    undo_step(&mut c, None).unwrap().unwrap();
    assert_eq!(count(&c, "SELECT count(*) FROM item_uid"), 2);
    redo_step(&mut c, None).unwrap().unwrap();
    assert_eq!(count(&c, "SELECT count(*) FROM item_uid WHERE owner = 'highlight'"), 1);
    assert_eq!(count(&c, "SELECT count(*) FROM item_uid WHERE owner = 'document'"), 0);
    undo_step(&mut c, None).unwrap().unwrap();
    assert_eq!(count(&c, "SELECT count(*) FROM item_uid"), 2);
}

#[test]
fn redo_takes_the_most_recently_undone_entry() {
    let mut c = open_memory().unwrap();
    act(&mut c, "undo.bookmark.add", |tx| model::add_bookmark(tx, &verse(1), ""));
    let b = record_ui(&c, &ui("layout.close", "session:b", 1, 2, None)).unwrap();
    let a = record_ui(&c, &ui("layout.close", "session:a", 1, 2, None)).unwrap();
    assert_eq!(undo_step(&mut c, Some("a")).unwrap().unwrap().entry.id, a);
    undo_step(&mut c, Some("a")).unwrap().unwrap(); // the bookmark
    assert_eq!(undo_step(&mut c, Some("b")).unwrap().unwrap().entry.id, b);
    // Window b redoes its own last undo first, not the older bookmark.
    assert_eq!(redo_step(&mut c, Some("b")).unwrap().unwrap().entry.id, b);
}

#[test]
fn undo_entry_takes_only_the_entry_on_top() {
    let mut c = open_memory().unwrap();
    act(&mut c, "undo.bookmark.add", |tx| model::add_bookmark(tx, &verse(1), ""));
    let first = state(&c, None).unwrap().undo.unwrap().id;
    act(&mut c, "undo.bookmark.add", |tx| model::add_bookmark(tx, &verse(2), ""));
    assert!(undo_entry(&mut c, None, first).unwrap().is_none());
    assert_eq!(count(&c, "SELECT count(*) FROM bookmark"), 2);
    let top = state(&c, None).unwrap().undo.unwrap().id;
    assert_eq!(undo_entry(&mut c, None, top).unwrap().unwrap().entry.id, top);
    assert_eq!(count(&c, "SELECT count(*) FROM bookmark"), 1);
}

#[test]
fn every_user_table_is_journaled() {
    let c = open_memory().unwrap();
    let journaled = journaled_tables(&c).unwrap();
    let mut stmt = c.prepare("SELECT name, coalesce(sql, '') FROM main.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'").unwrap();
    let all: Vec<(String, String)> = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().map(|r| r.unwrap()).collect();
    let virtuals: Vec<&String> = all.iter().filter(|(_, sql)| sql.to_ascii_uppercase().starts_with("CREATE VIRTUAL")).map(|(n, _)| n).collect();
    for (name, _) in &all {
        let derived = virtuals.contains(&name) || virtuals.iter().any(|v| name.starts_with(&format!("{v}_")));
        // A WITHOUT ROWID table would silently drop out here: it needs journal support first.
        assert!(journaled.contains(name) || EXCLUDED.contains(&name.as_str()) || derived, "table {name} is not journaled");
    }
}

#[test]
fn a_failing_journal_does_not_fail_the_change() {
    let mut c = open_memory().unwrap();
    // Label args over the limit fail the bookkeeping (validation), never the change.
    let b = action(&mut c, Act::new("undo.bookmark.add").arg("x", "y".repeat(MAX_ARGS_BYTES + 1)), |tx| model::add_bookmark(tx, &verse(1), ""));
    assert!(b.is_ok());
    assert_eq!(count(&c, "SELECT count(*) FROM bookmark"), 1);
    assert_eq!(count(&c, "SELECT count(*) FROM temp.undo_ctx"), 0);
}

#[test]
fn pruning_by_count_age_and_size() {
    let c = open_memory().unwrap();
    for _ in 0..MAX_ACTIONS + 5 {
        record_info(&c, Act::new("undo.export.pdf")).unwrap();
    }
    assert_eq!(count(&c, "SELECT count(*) FROM undo_action"), MAX_ACTIONS as i64);
    assert_eq!(count(&c, "SELECT min(id) FROM undo_action"), 6);
    // Age: the two oldest are older than 90 days.
    let now = now_ms();
    c.execute("UPDATE undo_action SET updated_at = ?1 WHERE id IN (6, 7)", [now - MAX_AGE_MS - 1]).unwrap();
    prune(&c, now).unwrap();
    assert_eq!(count(&c, "SELECT min(id) FROM undo_action"), 8);
    // Size: two large entries overflow the journal; the older one and everything before it go.
    c.execute("UPDATE undo_action SET bytes = ?1 WHERE id IN (500, 900)", [MAX_JOURNAL_BYTES / 2 + 1]).unwrap();
    prune(&c, now).unwrap();
    assert_eq!(count(&c, "SELECT min(id) FROM undo_action"), 501);
}

#[test]
fn rows_changed_outside_the_journal_are_a_conflict() {
    let mut c = open_memory().unwrap();
    let h = act(&mut c, "undo.highlight.add", |tx| model::add_highlight(tx, &bible(), "yellow", "fill"));
    c.execute("UPDATE highlight SET color = 'green' WHERE id = ?1", [h.id]).unwrap();
    let top = state(&c, None).unwrap().undo.unwrap();
    let err = undo_step(&mut c, None).unwrap_err();
    assert_eq!(err.to_string(), format!("{CONFLICT}:{}", top.id));
    assert_eq!(highlights(&c), 1);
    skip(&c, top.id).unwrap();
    assert!(!state(&c, None).unwrap().can_undo);
    assert_eq!(list(&c, None, None, 5).unwrap()[0].label_args["skipped"], true);
}

#[test]
fn the_replay_uses_only_column_names_from_the_schema() {
    let mut c = open_memory().unwrap();
    act(&mut c, "undo.highlight.add", |tx| model::add_highlight(tx, &bible(), "yellow", "fill"));
    // Keys that are no columns are ignored; they never reach SQL.
    let row: String = c.query_row("SELECT new_row FROM undo_change", [], |r| r.get(0)).unwrap();
    let mut row: serde_json::Map<String, Value> = serde_json::from_str(&row).unwrap();
    row.insert("color\" = 1; DROP TABLE note; --".into(), Value::from(1));
    c.execute("UPDATE undo_change SET new_row = ?1", [Value::Object(row).to_string()]).unwrap();
    undo_step(&mut c, None).unwrap().unwrap();
    redo_step(&mut c, None).unwrap().unwrap();
    assert_eq!(highlights(&c), 1);
    assert_eq!(count(&c, "SELECT count(*) FROM note"), 0);
    // A table that is not journaled is refused.
    c.execute("UPDATE undo_change SET tbl = 'schema_version'", []).unwrap();
    assert!(undo_step(&mut c, None).unwrap_err().to_string().starts_with(&format!("{CONFLICT}:")));
    assert_eq!(count(&c, "SELECT count(*) FROM schema_version"), 1);
}

#[test]
fn each_window_sees_its_own_session_and_the_shared_scopes() {
    let mut c = open_memory().unwrap();
    let a = record_ui(&c, &ui("layout.close", "session:a", 1, 2, None)).unwrap();
    let b = record_ui(&c, &ui("layout.close", "session:b", 3, 4, None)).unwrap();
    assert_eq!(state(&c, Some("a")).unwrap().undo.unwrap().id, a);
    assert_eq!(state(&c, Some("b")).unwrap().undo.unwrap().id, b);
    assert!(!state(&c, None).unwrap().can_undo);
    let data = act(&mut c, "undo.highlight.add", |tx| model::add_highlight(tx, &bible(), "yellow", "fill"));
    assert!(data.id > 0);
    // Window a undoes the shared data entry, then its own layout entry, never b's.
    assert_eq!(undo_step(&mut c, Some("a")).unwrap().unwrap().entry.label_key, "undo.highlight.add");
    let step = undo_step(&mut c, Some("a")).unwrap().unwrap();
    assert_eq!((step.entry.id, step.ui.unwrap().payload), (a, Value::from(1)));
    assert!(undo_step(&mut c, Some("a")).unwrap().is_none());
    assert_eq!(state(&c, Some("b")).unwrap().undo.unwrap().id, b);
    // A failing UI handler is reverted with `mark`; data entries cannot be marked.
    mark(&c, a, EntryState::Done).unwrap();
    assert_eq!(state(&c, Some("a")).unwrap().undo.unwrap().id, a);
    let data_entry = list(&c, None, None, 10).unwrap().into_iter().find(|e| e.kind == EntryKind::Db).unwrap();
    assert!(mark(&c, data_entry.id, EntryState::Done).is_err());
}

#[test]
fn ui_entries_coalesce_keeping_the_first_undo_payload() {
    let mut c = open_memory().unwrap();
    for v in 2..=6 {
        record_ui(&c, &ui("settings.patch", "settings", v - 1, v, Some("setting:zoom"))).unwrap();
    }
    assert_eq!(count(&c, "SELECT count(*) FROM undo_action"), 1);
    assert_eq!(undo_step(&mut c, None).unwrap().unwrap().ui.unwrap().payload, 1);
    assert_eq!(redo_step(&mut c, None).unwrap().unwrap().ui.unwrap().payload, 6);
}

#[test]
fn a_slow_practice_session_stays_one_entry() {
    let mut c = open_memory().unwrap();
    let card = |id: &str, day: i64| DrillCard {
        card_id: format!("{id}:f"),
        ease: 2.5,
        interval: 1,
        reps: 1,
        lapses: 0,
        due_day: day + 1,
        last_day: day,
        last_grade: 2,
        updated_at: 0,
    };
    let practice = |c: &mut Connection, key: &str, id: &str| {
        let card = card(id, 20_000);
        action(c, Act::new("undo.drill.practice").coalesce(key), |tx| drill::save(tx, &card)).unwrap();
        // Every answer comes much later than the coalescing window; an editor blur seals too.
        c.execute("UPDATE undo_action SET updated_at = updated_at - ?1", [10 * COALESCE_MS]).unwrap();
        seal(c).unwrap();
    };
    for id in ["trinity", "atonement", "baptism"] {
        practice(&mut c, "practice:drill:20000", id);
    }
    assert_eq!(count(&c, "SELECT count(*) FROM undo_action"), 1);
    // A new session (another key) is a new entry; a non-practice key still uses the window.
    practice(&mut c, "practice:memory:1765000000000", "election");
    assert_eq!(count(&c, "SELECT count(*) FROM undo_action"), 2);
    let doc = |c: &mut Connection, id: &str| {
        let card = card(id, 20_000);
        action(c, Act::new("undo.drill.practice").coalesce("drill:other"), |tx| drill::save(tx, &card)).unwrap();
        c.execute("UPDATE undo_action SET updated_at = updated_at - ?1", [COALESCE_MS + 1]).unwrap();
    };
    doc(&mut c, "a");
    doc(&mut c, "b");
    assert_eq!(count(&c, "SELECT count(*) FROM undo_action"), 4);
    // Undo of the merged session takes all three answers back.
    for _ in 0..3 {
        undo_step(&mut c, None).unwrap().unwrap();
    }
    let first = undo_step(&mut c, None).unwrap().unwrap();
    assert_eq!(first.entry.changes, 3);
    assert_eq!(count(&c, "SELECT count(*) FROM drill_card"), 0);
}

#[test]
fn jump_goes_back_and_forth_several_steps() {
    let mut c = open_memory().unwrap();
    let ids: Vec<i64> = (1..=5)
        .map(|n| {
            act(&mut c, "undo.bookmark.add", |tx| model::add_bookmark(tx, &verse(n), ""));
            state(&c, None).unwrap().undo.unwrap().id
        })
        .collect();
    let steps = jump(&mut c, None, ids[1]).unwrap().steps;
    assert_eq!(steps.iter().map(|s| s.entry.id).collect::<Vec<_>>(), vec![ids[4], ids[3], ids[2]]);
    assert_eq!(count(&c, "SELECT count(*) FROM bookmark"), 2);
    let steps = jump(&mut c, None, ids[3]).unwrap().steps;
    assert_eq!(steps.len(), 2);
    assert!(steps.iter().all(|s| s.direction == Direction::Redo));
    assert_eq!(count(&c, "SELECT count(*) FROM bookmark"), 4);
    // The target is never undone: jumping to the newest entry changes nothing.
    assert!(jump(&mut c, None, ids[3]).unwrap().steps.is_empty());
    // An info entry is a valid target; only its position counts.
    let info = record_info(&c, Act::new("undo.export.pdf")).unwrap();
    act(&mut c, "undo.bookmark.add", |tx| model::add_bookmark(tx, &verse(9), ""));
    let steps = jump(&mut c, None, info).unwrap().steps;
    assert_eq!((steps.len(), count(&c, "SELECT count(*) FROM bookmark")), (1, 4));
    // Entries of another session are not touched.
    let other = record_ui(&c, &ui("layout.close", "session:b", 1, 2, None)).unwrap();
    assert!(jump(&mut c, Some("a"), other).is_err());
    assert!(jump(&mut c, Some("a"), ids[0]).unwrap().steps.iter().all(|s| s.entry.id != other));
    assert_eq!(state(&c, Some("b")).unwrap().undo.unwrap().id, other);
}

/// Schema triggers that delete children (e.g. a prayer item's sub-items, a tree deleting itself
/// recursively) replay without conflicts: rows the cascade already removed count as done.
#[test]
fn cascading_deletes_undo_and_redo_cleanly() {
    let mut c = open_memory().unwrap();
    c.execute_batch(
        "CREATE TABLE par (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
             CREATE TABLE kid (id INTEGER PRIMARY KEY, par_id INTEGER NOT NULL, t TEXT);
             CREATE TABLE node (id INTEGER PRIMARY KEY, parent INTEGER, t TEXT);
             CREATE TRIGGER par_delete_kids AFTER DELETE ON par BEGIN DELETE FROM kid WHERE par_id = old.id; END;
             CREATE TRIGGER node_delete_children AFTER DELETE ON node BEGIN DELETE FROM node WHERE parent = old.id; END;
             INSERT INTO par VALUES (1, 'p'), (2, 'q');
             INSERT INTO kid VALUES (1, 1, 'a'), (2, 1, 'b'), (3, 2, 'c');
             INSERT INTO node VALUES (1, NULL, 'root'), (2, 1, 'x'), (3, 2, 'y'), (4, 3, 'z'), (5, NULL, 'other');",
    )
    .unwrap();
    install(&c).unwrap();
    let before = dump(&c);
    act(&mut c, "undo.prayer.delete", |tx| Ok(tx.execute("DELETE FROM par WHERE id = 1", [])?));
    act(&mut c, "undo.prayer.delete", |tx| Ok(tx.execute("DELETE FROM node WHERE id = 1", [])?));
    assert_eq!(count(&c, "SELECT count(*) FROM node"), 1);
    assert_eq!(count(&c, "SELECT count(*) FROM undo_change"), 3 + 4);
    let after = dump(&c);
    for _ in 0..2 {
        undo_step(&mut c, None).unwrap().unwrap();
        undo_step(&mut c, None).unwrap().unwrap();
        assert_eq!(dump(&c), before);
        redo_step(&mut c, None).unwrap().unwrap();
        redo_step(&mut c, None).unwrap().unwrap();
        assert_eq!(dump(&c), after);
    }
}

#[test]
fn custom_ops_fail_on_unreadable_payloads() {
    let c = open_memory().unwrap();
    assert!(custom_ops(&c).unwrap().is_empty());
    c.execute("INSERT INTO undo_action (scope, kind, label_key, label_args, state, payload, created_at, updated_at) VALUES ('app', 'custom', 'undo.module.delete', '{}', 'done', '{\"op\":\"gone\"}', 0, 0)", [])
        .unwrap();
    assert!(custom_ops(&c).is_err());
}

#[test]
fn writes_outside_actions_are_not_journaled() {
    let mut c = open_memory().unwrap();
    model::add_history(&c, &bible()).unwrap();
    model::add_highlight(&c, &bible(), "yellow", "fill").unwrap();
    assert_eq!(count(&c, "SELECT count(*) FROM undo_change"), 0);
    assert!(!state(&c, None).unwrap().can_undo);
    // A table without rowid is left alone (not journaled, no error).
    c.execute_batch("CREATE TABLE wr (k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID").unwrap();
    install(&c).unwrap();
    assert!(!journaled_tables(&c).unwrap().contains(&"wr".to_string()));
    act(&mut c, "undo.highlight.add", |tx| Ok(tx.execute("INSERT INTO wr VALUES ('a', 'b')", [])?));
    assert_eq!(count(&c, "SELECT count(*) FROM undo_action"), 0);
}

#[test]
fn backups_and_study_packs_hold_no_journal() {
    let mut c = open_memory().unwrap();
    let note = act_mut(&mut c, "undo.note.add", |c| model::add_note(c, &bible(), "secret old text", &[]));
    act_mut(&mut c, "undo.note.edit", |c| model::update_note(c, note.id, "new", &[]));
    let backup = serde_json::to_string(&backup::collect(&c).unwrap()).unwrap();
    assert!(!backup.contains("secret old text") && !backup.contains("undo"));
    let sel = pack::Selection { title: "t".into(), documents: vec![], notes: vec![note.id], highlights: vec![], collections: vec![], decks: vec![] };
    let p = pack::build(&c, &sel, vec![], "test").unwrap();
    let bytes = String::from_utf8_lossy(&pack::to_bytes(&p).unwrap()).into_owned();
    assert!(!bytes.contains("secret old text") && !bytes.contains("undo_"));
    // Importing a backup does not touch the timeline of the target.
    let mut other = open_memory().unwrap();
    backup::restore(&mut other, &backup::collect(&c).unwrap(), backup::ImportMode::Merge).unwrap();
    assert_eq!(count(&other, "SELECT count(*) FROM undo_action"), 0);
}

#[test]
fn the_timeline_survives_a_restart() {
    let dir = std::env::temp_dir().join(format!("sozzini-undo-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let path = dir.join("user.db");
    {
        let mut c = open_db(&path).unwrap();
        act(&mut c, "undo.highlight.add", |tx| model::add_highlight(tx, &bible(), "yellow", "fill"));
    }
    let (mut c, _) = safety::open_checked(&path, "test").unwrap();
    assert_eq!(state(&c, None).unwrap().undo.unwrap().label_key, "undo.highlight.add");
    undo_step(&mut c, None).unwrap().unwrap();
    assert_eq!(highlights(&c), 0);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn every_way_to_open_user_data_installs_the_journal() {
    let triggers = |c: &Connection| count(c, "SELECT count(*) FROM temp.sqlite_master WHERE type = 'trigger' AND name LIKE 'undo\\_%' ESCAPE '\\'");
    let tables = |c: &Connection| journaled_tables(c).unwrap().len() as i64;
    let dir = std::env::temp_dir().join(format!("sozzini-undo-open-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let mem = open_memory().unwrap();
    let disk = open_db(&dir.join("a.db")).unwrap();
    let (checked, _) = safety::open_checked(&dir.join("b.db"), "test").unwrap();
    for c in [&mem, &disk, &checked] {
        assert!(tables(c) >= 14);
        assert_eq!(triggers(c), 4 * tables(c));
        assert_eq!(count(c, "PRAGMA recursive_triggers"), 1);
    }
    // Installing twice replaces the triggers.
    install(&mem).unwrap();
    assert_eq!(triggers(&mem), 4 * tables(&mem));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn clear_empties_the_timeline() {
    let mut c = open_memory().unwrap();
    act(&mut c, "undo.highlight.add", |tx| model::add_highlight(tx, &bible(), "yellow", "fill"));
    record_ui(&c, &ui("settings.patch", "settings", 1, 2, None)).unwrap();
    clear(&c).unwrap();
    assert_eq!(count(&c, "SELECT count(*) FROM undo_action") + count(&c, "SELECT count(*) FROM undo_change"), 0);
    assert_eq!(highlights(&c), 1);
}

#[test]
fn act_builder_and_scope_wire_form() {
    let act = Act::new(String::from("undo.doc.edit")).arg("title", "Romans").arg("n", 3).coalesce("doc:7").scope(Scope::Session("s1".into()));
    assert_eq!(act.label_key(), "undo.doc.edit");
    assert_eq!(act.args()["n"], 3);
    assert_eq!(act.coalesce_key(), Some("doc:7"));
    assert!(act.validate().is_ok());
    assert_eq!(serde_json::to_value(act.scope_ref()).unwrap(), "session:s1");
    for s in ["data", "settings", "app", "session:abc"] {
        let scope: Scope = serde_json::from_value(Value::from(s)).unwrap();
        assert_eq!(scope.as_string(), s);
    }
    assert!(serde_json::from_value::<Scope>(Value::from("session:")).is_err());
    assert!(serde_json::from_value::<Scope>(Value::from("window")).is_err());
    assert!(valid_label_key("DROP TABLE x;").is_err());
}

#[test]
fn ui_entries_reject_the_data_scope() {
    let c = open_memory().unwrap();
    let mut e: UiEntry = serde_json::from_value(serde_json::json!({
        "type": "settings.patch", "labelKey": "undo.settings.change", "scope": "settings", "undo": {"zoom": 1}, "redo": {"zoom": 1.2}
    }))
    .unwrap();
    assert!(record_ui(&c, &e).unwrap() > 0);
    e.scope = Scope::Data;
    assert!(record_ui(&c, &e).is_err());
}
