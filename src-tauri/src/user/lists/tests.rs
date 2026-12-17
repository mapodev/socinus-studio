use super::*;
use crate::user::backup::{self, ImportMode};
use crate::user::open_memory;
use crate::user::undo::{self, Act};

fn verse(from: i64, to: i64) -> Anchor {
    Anchor::Bible { version: None, canon_from: from, canon_to: to, word_from: None, word_to: None }
}

/// Display order as text: `#title` for headings, the canon start for entries.
fn shown(c: &Connection, list: i64) -> Vec<String> {
    let items = model::list_items(c, list).unwrap();
    let heads = headings(c, list).unwrap();
    entries(c, list)
        .unwrap()
        .into_iter()
        .map(|e| match e {
            EntryRef::Item { id } => match items.iter().find(|i| i.id == id).unwrap().anchor {
                Anchor::Bible { canon_from, .. } => canon_from.to_string(),
                Anchor::Work { .. } => "work".into(),
            },
            EntryRef::Heading { id } => format!("#{}", heads.iter().find(|h| h.id == id).unwrap().title),
        })
        .collect()
}

#[test]
fn migration_adds_the_column_and_tables_and_keeps_older_lists() {
    let c = open_memory().unwrap();
    assert_eq!(crate::user::schema_version(&c).unwrap(), crate::user::schema::current_version());
    assert!(crate::user::schema::MIGRATIONS.contains(&MIGRATION));
    for t in ["collection_heading", "smart_list"] {
        let n: i64 = c.query_row("SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = ?1", [t], |r| r.get(0)).unwrap();
        assert_eq!(n, 1, "{t}");
    }

    // a database one step before this one: its lists and entries survive, with an empty note
    let step = crate::user::schema::MIGRATIONS.iter().position(|m| *m == MIGRATION).unwrap();
    let mut old = rusqlite::Connection::open_in_memory().unwrap();
    let tx = old.transaction().unwrap();
    for s in &crate::user::schema::MIGRATIONS[..step] {
        for ddl in *s {
            tx.execute_batch(ddl).unwrap();
        }
    }
    tx.execute("INSERT INTO schema_version (version) VALUES (?1)", [step as i64]).unwrap();
    tx.execute("INSERT INTO collection (name, description, position, created_at, updated_at) VALUES ('Alt', '', 0, 1, 1)", []).unwrap();
    tx.execute(
        "INSERT INTO collection_item (collection_id, anchor_type, canon_from, canon_to, label, position, added_at) VALUES (1, 'bible', 43003016, 43003016, 'L', 0, 1)",
        [],
    )
    .unwrap();
    tx.commit().unwrap();
    crate::user::migrate(&mut old).unwrap();
    crate::user::undo::install(&old).unwrap();
    let items = model::list_items(&old, 1).unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!((items[0].label.as_str(), items[0].note.as_str()), ("L", ""));
    assert!(headings(&old, 1).unwrap().is_empty());
}

#[test]
fn notes_are_bounded_and_kept() {
    let c = open_memory().unwrap();
    let l = model::create_collection(&c, "Liebe", "").unwrap();
    let i = model::add_item(&c, l.id, &verse(43_003_016, 43_003_016), "").unwrap();
    let edited = set_item_note(&c, i.id, "Zeile 1\nZeile 2").unwrap();
    assert_eq!(edited.note, "Zeile 1\nZeile 2");
    assert_eq!(model::list_items(&c, l.id).unwrap()[0].note, "Zeile 1\nZeile 2");
    assert!(set_item_note(&c, i.id, &"x".repeat(MAX_NOTE + 1)).is_err());
    assert!(set_item_note(&c, i.id + 99, "x").is_err());
}

#[test]
fn headings_share_the_order_with_entries() {
    let mut c = open_memory().unwrap();
    let l = model::create_collection(&c, "Römer", "").unwrap();
    model::add_item(&c, l.id, &verse(45_001_016, 45_001_017), "").unwrap();
    add_heading(&c, l.id, "  Gnade  ", None).unwrap();
    let b = model::add_item(&c, l.id, &verse(45_003_023, 45_003_024), "").unwrap();
    model::add_item(&c, l.id, &verse(45_005_008, 45_005_008), "").unwrap();
    assert_eq!(shown(&c, l.id), ["45001016", "#Gnade", "45003023", "45005008"]);
    // before the first row
    let first = add_heading(&c, l.id, "Sünde", Some(0)).unwrap();
    assert_eq!(first.title, "Sünde");
    assert_eq!(shown(&c, l.id), ["#Sünde", "45001016", "#Gnade", "45003023", "45005008"]);
    assert!(add_heading(&c, l.id, "   ", None).is_err());
    assert!(add_heading(&c, l.id, &"x".repeat(MAX_TITLE + 1), None).is_err());
    assert!(add_heading(&c, 999, "x", None).is_err());

    // drag: a complete order of both kinds
    let mut order = entries(&c, l.id).unwrap();
    order.swap(0, 1);
    reorder_entries(&c, l.id, &order).unwrap();
    assert_eq!(shown(&c, l.id), ["45001016", "#Sünde", "#Gnade", "45003023", "45005008"]);
    assert!(reorder_entries(&c, l.id, &order[1..]).is_err(), "incomplete");
    let mut twice = order.clone();
    twice[0] = twice[1];
    assert!(reorder_entries(&c, l.id, &twice).is_err(), "duplicate");
    let mut foreign = order.clone();
    foreign[0] = EntryRef::Item { id: 9999 };
    assert!(reorder_entries(&c, l.id, &foreign).is_err(), "foreign id");

    // the older entries-only reorder keeps the headings in their places
    let items: Vec<i64> = model::list_items(&c, l.id).unwrap().iter().map(|i| i.id).rev().collect();
    model::reorder_items(&mut c, l.id, &items).unwrap();
    assert_eq!(shown(&c, l.id), ["45005008", "#Sünde", "#Gnade", "45003023", "45001016"]);

    // a new entry goes after a heading at the end
    add_heading(&c, l.id, "Schluss", None).unwrap();
    model::add_item(&c, l.id, &verse(45_008_028, 45_008_028), "").unwrap();
    assert_eq!(shown(&c, l.id).last().unwrap(), "45008028");

    // rename, delete; deleting the list deletes its headings
    let g = headings(&c, l.id).unwrap().into_iter().find(|h| h.title == "Gnade").unwrap();
    assert_eq!(rename_heading(&c, g.id, "Gnade allein").unwrap().title, "Gnade allein");
    delete_heading(&c, g.id).unwrap();
    assert!(delete_heading(&c, g.id).is_err());
    let _ = b;
    model::delete_collection(&c, l.id).unwrap();
    let left: i64 = c.query_row("SELECT count(*) FROM collection_heading", [], |r| r.get(0)).unwrap();
    assert_eq!(left, 0);
}

#[test]
fn equal_positions_from_another_device_put_headings_first() {
    let c = open_memory().unwrap();
    let l = model::create_collection(&c, "Sync", "").unwrap();
    let a = model::add_item(&c, l.id, &verse(1_001_001, 1_001_001), "").unwrap();
    let h = add_heading(&c, l.id, "Anfang", None).unwrap();
    // the phone renumbered the entries from 0
    c.execute("UPDATE collection_item SET position = 1 WHERE id = ?1", [a.id]).unwrap();
    c.execute("UPDATE collection_heading SET position = 1 WHERE id = ?1", [h.id]).unwrap();
    assert_eq!(shown(&c, l.id), ["#Anfang", "1001001"]);
}

#[test]
fn headings_are_bounded_per_list() {
    let c = open_memory().unwrap();
    let l = model::create_collection(&c, "Viele", "").unwrap();
    for i in 0..MAX_HEADINGS {
        add_heading(&c, l.id, &format!("H{i}"), None).unwrap();
    }
    assert!(add_heading(&c, l.id, "zu viel", None).is_err());
}

#[test]
fn rules_are_validated_and_bounded() {
    let ok = [
        Rule::Highlight { colors: vec!["yellow".into(), "blue".into()] },
        Rule::Tag { tag: "Trinität".into() },
        Rule::Author { author: "Faustus Socinus".into() },
        Rule::Search { search: RuleSearch { kind: "bible".into(), query: "Liebe".into(), filters: Map::new() } },
        Rule::Search { search: RuleSearch { kind: "grammar".into(), query: String::new(), filters: Map::new() } },
    ];
    for r in &ok {
        r.validate().unwrap_or_else(|e| panic!("{r:?}: {e}"));
    }
    let mut big = Map::new();
    big.insert("x".into(), Value::String("y".repeat(MAX_RULE_FILTERS)));
    let bad = [
        Rule::Highlight { colors: vec![] },
        Rule::Highlight { colors: vec!["red".into()] },
        Rule::Highlight { colors: vec!["yellow".into(); 6] },
        Rule::Tag { tag: " ".into() },
        Rule::Tag { tag: "t".repeat(MAX_RULE_TEXT + 1) },
        Rule::Author { author: String::new() },
        Rule::Search { search: RuleSearch { kind: "works".into(), query: "x".into(), filters: Map::new() } },
        Rule::Search { search: RuleSearch { kind: "bible".into(), query: "  ".into(), filters: Map::new() } },
        Rule::Search { search: RuleSearch { kind: "bible".into(), query: "q".repeat(MAX_RULE_QUERY + 1), filters: Map::new() } },
        Rule::Search { search: RuleSearch { kind: "bible".into(), query: "x".into(), filters: big } },
    ];
    for r in &bad {
        assert!(r.validate().is_err(), "{r:?}");
    }
    // the wire form is a closed, tagged enum: no SQL or unknown kinds get in
    assert!(serde_json::from_str::<Rule>(r#"{"kind":"sql","query":"SELECT 1"}"#).is_err());
    let parsed: Rule = serde_json::from_str(r#"{"kind":"highlight","colors":["teal"]}"#).unwrap();
    assert_eq!(parsed, Rule::Highlight { colors: vec!["teal".into()] });
}

#[test]
fn smart_lists_crud_and_limit() {
    let c = open_memory().unwrap();
    let s = create_smart(&c, " Gelb ", &Rule::Highlight { colors: vec!["yellow".into()] }).unwrap();
    assert_eq!(s.name, "Gelb");
    assert!(create_smart(&c, "x", &Rule::Tag { tag: "".into() }).is_err());
    assert!(create_smart(&c, " ", &Rule::Tag { tag: "a".into() }).is_err());
    let u = update_smart(&c, s.id, "Grün", &Rule::Highlight { colors: vec!["green".into()] }).unwrap();
    assert_eq!((u.name.as_str(), &u.rule), ("Grün", &Rule::Highlight { colors: vec!["green".into()] }));
    assert_eq!(smart_lists(&c).unwrap().len(), 1);
    // a rule a newer version wrote is left out, not an error
    c.execute("INSERT INTO smart_list (name, rule_json, position, created_at, updated_at) VALUES ('neu', '{\"kind\":\"future\"}', 9, 1, 1)", []).unwrap();
    assert_eq!(smart_lists(&c).unwrap().len(), 1);
    delete_smart(&c, s.id).unwrap();
    assert!(get_smart(&c, s.id).is_err());
    c.execute("DELETE FROM smart_list", []).unwrap();
    for i in 0..MAX_SMART_LISTS {
        create_smart(&c, &format!("S{i}"), &Rule::Tag { tag: "a".into() }).unwrap();
    }
    assert!(create_smart(&c, "zu viel", &Rule::Tag { tag: "a".into() }).is_err());
}

#[test]
fn user_rules_collect_verses_once_in_canon_order() {
    let mut c = open_memory().unwrap();
    model::add_highlight(&c, &verse(45_008_028, 45_008_028), "yellow", "fill").unwrap();
    model::add_highlight(&c, &verse(43_003_016, 43_003_016), "yellow", "underline").unwrap();
    model::add_highlight(&c, &verse(43_003_016, 43_003_016), "blue", "fill").unwrap();
    model::add_highlight(&c, &verse(1_001_001, 1_001_001), "green", "fill").unwrap();
    let r = evaluate_user(&c, &Rule::Highlight { colors: vec!["yellow".into(), "blue".into()] }).unwrap().unwrap();
    assert_eq!(r.anchors, vec![verse(43_003_016, 43_003_016), verse(45_008_028, 45_008_028)]);
    assert!(!r.truncated);

    model::add_note(&mut c, &verse(19_023_001, 19_023_001), "Hirte", &["Trost".into()]).unwrap();
    model::add_note(&mut c, &verse(40_005_003, 40_005_004), "Selig", &["trost".into(), "Bergpredigt".into()]).unwrap();
    model::add_note(&mut c, &verse(40_006_009, 40_006_009), "Vaterunser", &["Gebet".into()]).unwrap();
    let t = evaluate_user(&c, &Rule::Tag { tag: "TROST".into() }).unwrap().unwrap();
    assert_eq!(t.anchors, vec![verse(19_023_001, 19_023_001), verse(40_005_003, 40_005_004)]);

    assert!(evaluate_user(&c, &Rule::Author { author: "A".into() }).unwrap().is_none());
    assert!(evaluate_user(&c, &Rule::Highlight { colors: vec!["red".into()] }).is_err());
}

#[test]
fn user_rules_are_cut_at_the_bound() {
    let c = open_memory().unwrap();
    for i in 0..(MAX_SMART_ITEMS as i64 + 5) {
        model::add_highlight(&c, &verse(1_001_001 + i, 1_001_001 + i), "violet", "fill").unwrap();
    }
    let r = evaluate_user(&c, &Rule::Highlight { colors: vec!["violet".into()] }).unwrap().unwrap();
    assert_eq!(r.anchors.len(), MAX_SMART_ITEMS);
    assert!(r.truncated);
}

#[test]
fn freezing_makes_a_normal_list_and_removes_the_smart_one() {
    let mut c = open_memory().unwrap();
    let s = create_smart(&c, "Gelbe Verse", &Rule::Highlight { colors: vec!["yellow".into()] }).unwrap();
    let anchors = [verse(43_003_016, 43_003_016), verse(45_008_028, 45_008_030)];
    let list = undo::action(&mut c, Act::new("undo.smart.freeze"), |tx| freeze_smart(tx, s.id, &anchors)).unwrap();
    assert_eq!(list.name, "Gelbe Verse");
    assert_eq!(model::list_items(&c, list.id).unwrap().iter().map(|i| i.anchor.clone()).collect::<Vec<_>>(), anchors);
    assert!(smart_lists(&c).unwrap().is_empty());
    // one step back brings the smart list back and removes the frozen list
    undo::undo_step(&mut c, None).unwrap().unwrap();
    assert_eq!(smart_lists(&c).unwrap().len(), 1);
    assert!(model::list_collections(&c).unwrap().is_empty());
    let too_many: Vec<Anchor> = (0..MAX_SMART_ITEMS as i64 + 1).map(|i| verse(1_001_001 + i, 1_001_001 + i)).collect();
    assert!(freeze_smart(&c, s.id, &too_many).is_err());
}

#[test]
fn every_edit_is_one_undo_step() {
    let mut c = open_memory().unwrap();
    let l = model::create_collection(&c, "Undo", "").unwrap();
    let i = model::add_item(&c, l.id, &verse(43_001_001, 43_001_001), "").unwrap();
    model::add_item(&c, l.id, &verse(43_001_014, 43_001_014), "").unwrap();
    let h = add_heading(&c, l.id, "Prolog", Some(0)).unwrap();
    let s = create_smart(&c, "Smart", &Rule::Tag { tag: "a".into() }).unwrap();
    let snapshot = |c: &Connection| -> (Vec<String>, Vec<model::CollectionItem>, Vec<Heading>, Vec<SmartList>) {
        (shown(c, l.id), model::list_items(c, l.id).unwrap(), headings(c, l.id).unwrap(), smart_lists(c).unwrap())
    };
    let reversed: Vec<EntryRef> = entries(&c, l.id).unwrap().into_iter().rev().collect();
    type Op = Box<dyn Fn(&Connection) -> Result<()>>;
    let ops: Vec<(&str, Op)> = vec![
        ("undo.list.note", Box::new(move |c| set_item_note(c, i.id, "Logos").map(drop))),
        ("undo.list.heading-add", Box::new(move |c| add_heading(c, l.id, "Mitte", Some(2)).map(drop))),
        ("undo.list.heading-edit", Box::new(move |c| rename_heading(c, h.id, "Anfang").map(drop))),
        ("undo.list.heading-delete", Box::new(move |c| delete_heading(c, h.id))),
        ("undo.list.reorder-items", Box::new(move |c| reorder_entries(c, l.id, &reversed))),
        ("undo.smart.create", Box::new(|c| create_smart(c, "Neu", &Rule::Author { author: "X".into() }).map(drop))),
        ("undo.smart.edit", Box::new(move |c| update_smart(c, s.id, "Smart 2", &Rule::Tag { tag: "b".into() }).map(drop))),
        ("undo.smart.delete", Box::new(move |c| delete_smart(c, s.id))),
    ];
    for (key, op) in ops {
        let before = snapshot(&c);
        undo::action(&mut c, Act::new(key), |tx| op(tx)).unwrap();
        let after = snapshot(&c);
        assert_ne!(before, after, "{key}");
        assert!(undo::undo_step(&mut c, None).unwrap().is_some());
        assert_eq!(snapshot(&c), before, "{key} undone");
        assert!(undo::redo_step(&mut c, None).unwrap().is_some());
        assert_eq!(snapshot(&c), after, "{key} redone");
        undo::undo_step(&mut c, None).unwrap();
    }
}

#[test]
fn backup_round_trip_keeps_notes_headings_order_and_smart_lists() {
    let mut a = open_memory().unwrap();
    let l = model::create_collection(&a, "Johannes", "").unwrap();
    let i1 = model::add_item(&a, l.id, &verse(43_001_001, 43_001_003), "Prolog").unwrap();
    add_heading(&a, l.id, "Zeichen", None).unwrap();
    model::add_item(&a, l.id, &verse(43_002_001, 43_002_011), "").unwrap();
    set_item_note(&a, i1.id, "Logos\nWort").unwrap();
    add_heading(&a, l.id, "Anfang", Some(0)).unwrap();
    create_smart(&a, "Gelb", &Rule::Highlight { colors: vec!["yellow".into()] }).unwrap();
    let data = backup::collect(&a).unwrap();
    assert_eq!(data.counts().collection_headings, 2);
    assert_eq!(data.counts().smart_lists, 1);

    // through the file format (JSON) and into a fresh database
    let bytes = backup::seal(&data, None, backup::DEFAULT_KDF).unwrap();
    let read = backup::open(&bytes, None).unwrap();
    let mut b = open_memory().unwrap();
    let n = backup::restore(&mut b, &read, ImportMode::Merge).unwrap();
    assert_eq!((n.collection_headings, n.smart_lists), (2, 1));
    let lb = model::list_collections(&b).unwrap()[0].id;
    assert_eq!(shown(&b, lb), ["#Anfang", "43001001", "#Zeichen", "43002001"]);
    assert_eq!(model::list_items(&b, lb).unwrap()[0].note, "Logos\nWort");
    assert_eq!(smart_lists(&b).unwrap()[0].name, "Gelb");

    // merging the same backup again adds nothing
    let again = backup::restore(&mut b, &read, ImportMode::Merge).unwrap();
    assert_eq!((again.collection_items, again.collection_headings, again.smart_lists), (0, 0, 0));
    assert_eq!(shown(&b, lb).len(), 4);

    // replace restores the same state
    let r = backup::restore(&mut a, &read, ImportMode::Replace).unwrap();
    assert_eq!(r.collection_headings, 2);
    let la = model::list_collections(&a).unwrap()[0].id;
    assert_eq!(shown(&a, la), ["#Anfang", "43001001", "#Zeichen", "43002001"]);
    assert_eq!(smart_lists(&a).unwrap().len(), 1);

    // an older backup (no headings, no smart lists, items without note) still restores
    let mut old: serde_json::Value = serde_json::to_value(&data).unwrap();
    old.as_object_mut().unwrap().remove("collectionHeadings");
    old.as_object_mut().unwrap().remove("smartLists");
    for item in old["collectionItems"].as_array_mut().unwrap() {
        item.as_object_mut().unwrap().remove("note");
    }
    let old: backup::BackupData = serde_json::from_value(old).unwrap();
    let mut d = open_memory().unwrap();
    backup::restore(&mut d, &old, ImportMode::Merge).unwrap();
    let ld = model::list_collections(&d).unwrap()[0].id;
    assert_eq!(shown(&d, ld), ["43001001", "43002001"]);
}

#[test]
fn merging_into_a_list_whose_entries_came_by_sync_keeps_headings_in_place_and_notes() {
    let mut a = open_memory().unwrap();
    let l = model::create_collection(&a, "Johannes", "").unwrap();
    let i1 = model::add_item(&a, l.id, &verse(43_001_001, 43_001_003), "").unwrap();
    add_heading(&a, l.id, "Zeichen", None).unwrap();
    model::add_item(&a, l.id, &verse(43_002_001, 43_002_011), "").unwrap();
    set_item_note(&a, i1.id, "Logos").unwrap();
    add_heading(&a, l.id, "Anfang", Some(0)).unwrap();
    let data = backup::collect(&a).unwrap();

    // Device B has the list and its entries (synced), but not the local headings and notes.
    let mut b = open_memory().unwrap();
    let lb = model::create_collection(&b, "Johannes", "").unwrap().id;
    model::add_item(&b, lb, &verse(43_001_001, 43_001_003), "").unwrap();
    model::add_item(&b, lb, &verse(43_002_001, 43_002_011), "").unwrap();
    let n = backup::restore(&mut b, &data, ImportMode::Merge).unwrap();
    assert_eq!((n.collection_items, n.collection_headings), (0, 2));
    assert_eq!(shown(&b, lb), ["#Anfang", "43001001", "#Zeichen", "43002001"], "headings between the entries, not after them");
    assert_eq!(model::list_items(&b, lb).unwrap()[0].note, "Logos", "the empty note takes the backup's");

    // a second merge changes nothing; a note written here meanwhile stays
    let first = model::list_items(&b, lb).unwrap()[0].id;
    set_item_note(&b, first, "eigene").unwrap();
    backup::restore(&mut b, &data, ImportMode::Merge).unwrap();
    assert_eq!(shown(&b, lb), ["#Anfang", "43001001", "#Zeichen", "43002001"]);
    assert_eq!(model::list_items(&b, lb).unwrap()[0].note, "eigene");
}

#[test]
fn notes_and_headings_stay_local_while_entries_sync() {
    let c = open_memory().unwrap();
    crate::sync::db::set_enabled(&c, true).unwrap();
    let l = model::create_collection(&c, "Sync", "").unwrap();
    let i = model::add_item(&c, l.id, &verse(43_003_016, 43_003_016), "").unwrap();
    let captured = |c: &Connection| -> i64 { c.query_row("SELECT count(*) FROM sync_capture", [], |r| r.get(0)).unwrap() };
    let before = captured(&c);
    assert!(before > 0, "the list and its entry are captured");
    set_item_note(&c, i.id, "nur lokal").unwrap();
    add_heading(&c, l.id, "lokal", None).unwrap();
    create_smart(&c, "lokal", &Rule::Tag { tag: "a".into() }).unwrap();
    assert_eq!(captured(&c), before, "notes, headings and smart lists are not synced");
}
