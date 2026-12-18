use super::*;
use crate::user::backup::{self, ImportMode};
use crate::user::open_memory;
use crate::user::undo::{self, Act};

const GEN_1_1: i64 = 1_001_001;
const JOHN_1_1: i64 = 43_001_001;
const JOHN_1_3: i64 = 43_001_003;
const JOHN_3_16: i64 = 43_003_016;
const PHIL_2_6: i64 = 50_002_006;
const COR1_15_28: i64 = 46_015_028;

fn link(from: [i64; 2], to: [i64; 2]) -> LinkInput {
    LinkInput { from, to, kind: String::new(), label: String::new(), note: String::new() }
}

fn v(id: i64) -> [i64; 2] {
    [id, id]
}

fn chapter(book: i64, ch: i64) -> (i64, i64) {
    let base = book * 1_000_000 + ch * 1000;
    (base, base + 999)
}

fn member(id: i64, note: &str) -> MemberInput {
    MemberInput { range: v(id), note: note.into() }
}

fn chain(title: &str, ids: &[i64]) -> ChainInput {
    ChainInput { title: title.into(), intro: "Intro\nzweite Zeile".into(), members: ids.iter().map(|&i| member(i, "")).collect() }
}

#[test]
fn migration_is_step_23_and_creates_the_tables() {
    let c = open_memory().unwrap();
    let step = crate::user::schema::MIGRATIONS.iter().position(|m| *m == MIGRATION).expect("registered in schema.rs");
    assert_eq!(step + 1, 23, "own cross references and chains are user.db V23 (V22 = Bible quiz)");
    assert_eq!(crate::user::schema_version(&c).unwrap(), crate::user::schema::current_version());
    for t in ["cross_link", "chain", "chain_member"] {
        let n: i64 = c.query_row("SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = ?1", [t], |r| r.get(0)).unwrap();
        assert_eq!(n, 1, "{t}");
    }
}

#[test]
fn an_older_database_migrates_and_keeps_its_data() {
    let mut c = rusqlite::Connection::open_in_memory().unwrap();
    let step = crate::user::schema::MIGRATIONS.iter().position(|m| *m == MIGRATION).unwrap();
    let tx = c.transaction().unwrap();
    for s in &crate::user::schema::MIGRATIONS[..step] {
        for ddl in *s {
            tx.execute_batch(ddl).unwrap();
        }
    }
    tx.execute("INSERT INTO schema_version (version) VALUES (?1)", [step as i64]).unwrap();
    tx.execute("INSERT INTO tag (name, created_at) VALUES ('kept', 1)", []).unwrap();
    tx.execute("INSERT INTO topic_path (title, created_at, updated_at) VALUES ('kept', 1, 1)", []).unwrap();
    tx.commit().unwrap();
    crate::user::migrate(&mut c).unwrap();
    assert_eq!(crate::user::schema_version(&c).unwrap(), crate::user::schema::current_version());
    let kept: i64 = c.query_row("SELECT (SELECT count(*) FROM tag WHERE name = 'kept') + (SELECT count(*) FROM topic_path)", [], |r| r.get(0)).unwrap();
    assert_eq!(kept, 2);
    crate::user::undo::install(&c).unwrap();
    assert!(create_link(&c, &link(v(JOHN_1_1), v(GEN_1_1))).unwrap().created);
    assert_eq!(create_chain(&c, &chain("Kette", &[JOHN_1_1])).unwrap().members.len(), 1);
}

#[test]
fn create_get_update_delete_a_link() {
    let c = open_memory().unwrap();
    let input = LinkInput { from: [JOHN_3_16, JOHN_3_16 + 2], to: v(GEN_1_1), kind: "theme".into(), label: "  Schöpfung ".into(), note: "Zeile 1\nZeile 2".into() };
    let made = create_link(&c, &input).unwrap();
    assert!(made.created);
    let l = made.link;
    assert_eq!((l.from, l.to, l.kind.as_str(), l.label.as_str(), l.note.as_str()), ([JOHN_3_16, JOHN_3_16 + 2], v(GEN_1_1), "theme", "Schöpfung", "Zeile 1\nZeile 2"));
    assert!(l.created_at > 0 && l.updated_at > 0);
    assert_eq!(get_link(&c, l.id).unwrap(), l);

    let edited = update_link(&c, l.id, &LinkInput { kind: "contrast".into(), note: String::new(), to: v(PHIL_2_6), ..input.clone() }).unwrap();
    assert_eq!((edited.to, edited.kind.as_str(), edited.note.as_str()), (v(PHIL_2_6), "contrast", ""));
    // unchanged input changes nothing
    let same = update_link(&c, l.id, &LinkInput { kind: "contrast".into(), note: String::new(), to: v(PHIL_2_6), ..input.clone() }).unwrap();
    assert_eq!(same, edited);

    delete_link(&c, l.id).unwrap();
    assert!(matches!(get_link(&c, l.id), Err(UserError::NotFound)));
    assert!(matches!(delete_link(&c, l.id), Err(UserError::NotFound)));
    assert!(matches!(update_link(&c, l.id, &input), Err(UserError::NotFound)));
}

#[test]
fn the_same_link_is_not_added_twice_in_either_direction() {
    let c = open_memory().unwrap();
    let a = create_link(&c, &LinkInput { note: "first".into(), ..link(v(JOHN_1_1), v(GEN_1_1)) }).unwrap();
    let again = create_link(&c, &LinkInput { note: "second".into(), ..link(v(JOHN_1_1), v(GEN_1_1)) }).unwrap();
    let reverse = create_link(&c, &link(v(GEN_1_1), v(JOHN_1_1))).unwrap();
    assert!(a.created && !again.created && !reverse.created);
    assert_eq!(again.link, a.link, "the existing link is returned unchanged");
    assert_eq!(reverse.link.id, a.link.id);
    assert_eq!(link_count(&c).unwrap(), 1);
    // an edit onto another existing link is refused
    let b = create_link(&c, &link(v(JOHN_1_1), v(PHIL_2_6))).unwrap().link;
    assert!(matches!(update_link(&c, b.id, &link(v(GEN_1_1), v(JOHN_1_1))), Err(UserError::Invalid(_))));
}

#[test]
fn invalid_links_are_refused() {
    let c = open_memory().unwrap();
    let bad = [
        link(v(JOHN_1_1), v(JOHN_1_1)),                       // to itself
        link([JOHN_1_3, JOHN_1_1], v(GEN_1_1)),               // end before start
        link([JOHN_1_1, 44_001_001], v(GEN_1_1)),             // across books
        link(v(67_001_001), v(GEN_1_1)),                      // book 67
        link(v(0), v(GEN_1_1)),                               // no book
        link(v(43_151_001), v(GEN_1_1)),                      // chapter 151
        link(v(-43_001_001), v(GEN_1_1)),                     // negative
        LinkInput { kind: "sql'); DROP TABLE cross_link; --".into(), ..link(v(JOHN_1_1), v(GEN_1_1)) },
        LinkInput { label: "x".repeat(MAX_LABEL + 1), ..link(v(JOHN_1_1), v(GEN_1_1)) },
        LinkInput { label: "zwei\nZeilen".into(), ..link(v(JOHN_1_1), v(GEN_1_1)) },
        LinkInput { note: "n".repeat(MAX_NOTE + 1), ..link(v(JOHN_1_1), v(GEN_1_1)) },
        LinkInput { note: "bell\u{7}".into(), ..link(v(JOHN_1_1), v(GEN_1_1)) },
    ];
    for (i, input) in bad.iter().enumerate() {
        assert!(matches!(create_link(&c, input), Err(UserError::Invalid(_))), "case {i}");
    }
    assert_eq!(link_count(&c).unwrap(), 0);
    // unknown fields never reach the model
    assert!(serde_json::from_value::<LinkInput>(serde_json::json!({"from": [1, 1], "to": [2, 2], "text": "Werktext"})).is_err());
    // the whole-chapter form (verse 0 … 999) is a valid passage
    assert!(create_link(&c, &link([43_001_000, 43_001_999], v(GEN_1_1))).unwrap().created);
    // ids pass as parameters, never as SQL
    assert!(matches!(get_link(&c, -1), Err(UserError::NotFound)));
}

#[test]
fn a_link_shows_at_both_ends() {
    let c = open_memory().unwrap();
    let l = create_link(&c, &link([JOHN_1_1, JOHN_1_3], v(GEN_1_1))).unwrap().link;
    create_link(&c, &link(v(PHIL_2_6), v(COR1_15_28))).unwrap();
    let (john_lo, john_hi) = chapter(43, 1);
    let (gen_lo, gen_hi) = chapter(1, 1);
    assert_eq!(links_at(&c, john_lo, john_hi).unwrap().links, vec![l.clone()], "start side, whole chapter");
    assert_eq!(links_at(&c, gen_lo, gen_hi).unwrap().links, vec![l.clone()], "target side, whole chapter");
    assert_eq!(links_at(&c, 43_001_002, 43_001_002).unwrap().links, vec![l.clone()], "a verse inside the range");
    assert!(links_at(&c, 43_001_004, 43_001_004).unwrap().links.is_empty(), "the verse after the range");
    assert!(links_at(&c, GEN_1_1 + 1, GEN_1_1 + 1).unwrap().links.is_empty());
    let (ex_lo, ex_hi) = chapter(2, 1);
    assert!(links_at(&c, ex_lo, ex_hi).unwrap().links.is_empty());
    // a query passage must be valid as well
    assert!(links_at(&c, john_hi, john_lo).is_err());
    assert!(links_at(&c, GEN_1_1, JOHN_1_1).is_err(), "queries stay inside one book");
}

#[test]
fn the_lookup_per_chapter_is_bounded() {
    let c = open_memory().unwrap();
    let tx = c.unchecked_transaction().unwrap();
    for i in 0..(MAX_AT as i64 + 40) {
        // links into John 1 from all over Genesis 1-50, and links from John 1
        let other = 1_000_000 + (i % 50 + 1) * 1000 + i / 50 + 1;
        let (from, to) = if i % 2 == 0 { (v(JOHN_1_1 + i % 50), v(other)) } else { (v(other), v(JOHN_1_1 + i % 50)) };
        insert_link(&tx, &link(from, to), 1).unwrap();
    }
    tx.commit().unwrap();
    let (lo, hi) = chapter(43, 1);
    let at = links_at(&c, lo, hi).unwrap();
    assert_eq!(at.links.len(), MAX_AT);
    assert!(at.truncated);
    let one = links_at(&c, JOHN_1_1, JOHN_1_1).unwrap();
    assert!(!one.truncated && !one.links.is_empty() && one.links.len() < MAX_AT);
    assert!(one.links.iter().all(|l| l.from == v(JOHN_1_1) || l.to == v(JOHN_1_1)));
}

#[test]
fn the_number_of_links_is_bounded() {
    let c = open_memory().unwrap();
    let tx = c.unchecked_transaction().unwrap();
    let mut n = 0;
    'outer: for ch in 1..=50 {
        for vs in 1..=250 {
            if n == MAX_LINKS {
                break 'outer;
            }
            insert_link(&tx, &link(v(1_000_000 + ch * 1000 + vs), v(JOHN_1_1)), 1).unwrap();
            n += 1;
        }
    }
    tx.commit().unwrap();
    assert_eq!(link_count(&c).unwrap(), MAX_LINKS);
    assert!(matches!(create_link(&c, &link(v(PHIL_2_6), v(JOHN_1_1))), Err(UserError::Invalid(_))));
    assert_eq!(merge_link(&c, &CrossLink { id: 0, from: v(PHIL_2_6), to: v(JOHN_1_1), kind: String::new(), label: String::new(), note: String::new(), created_at: 1, updated_at: 1 }).unwrap(), Merged::Skipped);
    // an existing one is still found
    assert!(!create_link(&c, &link(v(1_001_001), v(JOHN_1_1))).unwrap().created);
}

#[test]
fn chains_keep_their_order_and_walk_from_any_member() {
    let c = open_memory().unwrap();
    let ch = create_chain(&c, &chain(" Christ's subordination to the Father ", &[JOHN_1_1, PHIL_2_6, COR1_15_28])).unwrap();
    assert_eq!(ch.title, "Christ's subordination to the Father");
    assert_eq!(ch.members.iter().map(|m| m.range[0]).collect::<Vec<_>>(), vec![JOHN_1_1, PHIL_2_6, COR1_15_28]);
    let ids: Vec<i64> = ch.members.iter().map(|m| m.id).collect();

    // insert at the front, then a reorder
    let ch = add_member(&c, ch.id, &member(JOHN_3_16, "Gesandt"), Some(0)).unwrap();
    assert_eq!(ch.members[0].range, v(JOHN_3_16));
    let new_id = ch.members[0].id;
    let order = vec![ids[2], ids[0], new_id, ids[1]];
    let ch = reorder_members(&c, ch.id, &order).unwrap();
    assert_eq!(ch.members.iter().map(|m| m.id).collect::<Vec<_>>(), order);
    // place of Phil 2:6 (last of four)
    let hits = chains_at(&c, PHIL_2_6, PHIL_2_6).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!((hits[0].chain_id, hits[0].member_id, hits[0].index, hits[0].total), (ch.id, ids[1], 3, 4));
    let (lo, hi) = chapter(46, 15);
    assert_eq!(chains_at(&c, lo, hi).unwrap()[0].index, 0, "1 Cor 15:28 is now first");
    // incomplete or foreign orders are refused
    assert!(reorder_members(&c, ch.id, &order[..3]).is_err());
    assert!(reorder_members(&c, ch.id, &[order[0], order[0], order[1], order[2]]).is_err());
    assert!(reorder_members(&c, ch.id, &[order[0], order[1], order[2], 999_999]).is_err());

    // member edit and removal renumber
    let ch = update_member(&c, ids[0], &MemberInput { range: [JOHN_1_1, JOHN_1_3], note: "Logos".into() }).unwrap();
    let m = ch.members.iter().find(|m| m.id == ids[0]).unwrap();
    assert_eq!((m.range, m.note.as_str()), ([JOHN_1_1, JOHN_1_3], "Logos"));
    let ch = delete_member(&c, ids[2]).unwrap();
    assert_eq!(ch.members.len(), 3);
    let positions: Vec<i64> = {
        let mut s = c.prepare("SELECT position FROM chain_member WHERE chain_id = ?1 ORDER BY position").unwrap();
        s.query_map([ch.id], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect()
    };
    assert_eq!(positions, vec![0, 1, 2]);
    assert_eq!(chains_at(&c, JOHN_1_3, JOHN_1_3).unwrap()[0].index, 0);

    let ch = update_chain(&c, ch.id, "Neu", "").unwrap();
    assert_eq!((ch.title.as_str(), ch.intro.as_str()), ("Neu", ""));
    assert_eq!(list_chains(&c).unwrap()[0].member_count, 3);
    delete_chain(&c, ch.id).unwrap();
    let left: i64 = c.query_row("SELECT count(*) FROM chain_member", [], |r| r.get(0)).unwrap();
    assert_eq!(left, 0, "members go with their chain");
    assert!(chains_at(&c, PHIL_2_6, PHIL_2_6).unwrap().is_empty());
}

#[test]
fn invalid_chains_are_refused_and_chains_are_bounded() {
    let c = open_memory().unwrap();
    assert!(create_chain(&c, &chain("  ", &[JOHN_1_1])).is_err());
    assert!(create_chain(&c, &chain("Tab\tim Titel", &[JOHN_1_1])).is_err());
    assert!(create_chain(&c, &chain(&"t".repeat(MAX_TITLE + 1), &[JOHN_1_1])).is_err());
    assert!(create_chain(&c, &chain("Ok", &[67_001_001])).is_err());
    assert!(create_chain(&c, &ChainInput { intro: "i".repeat(MAX_INTRO + 1), ..chain("Ok", &[]) }).is_err());
    let many: Vec<i64> = (0..=MAX_MEMBERS as i64).map(|i| 1_001_001 + i).collect();
    assert!(create_chain(&c, &chain("Zu viele", &many)).is_err());
    assert!(list_chains(&c).unwrap().is_empty());
    let full = create_chain(&c, &chain("Voll", &many[..MAX_MEMBERS])).unwrap();
    assert_eq!(full.members.len(), MAX_MEMBERS);
    assert!(add_member(&c, full.id, &member(JOHN_1_1, ""), None).is_err());
    assert!(add_member(&c, 999_999, &member(JOHN_1_1, ""), None).is_err());
    assert!(update_member(&c, 999_999, &member(JOHN_1_1, "")).is_err());
    assert!(update_member(&c, full.members[0].id, &member(JOHN_1_1, &"n".repeat(MAX_NOTE + 1))).is_err());
    for i in 1..MAX_CHAINS {
        c.execute("INSERT INTO chain (title, created_at, updated_at) VALUES (?1, 1, 1)", [format!("C{i}")]).unwrap();
    }
    assert!(matches!(create_chain(&c, &chain("Eine zu viel", &[])), Err(UserError::Invalid(_))));
    assert_eq!(list_chains(&c).unwrap().len(), MAX_CHAINS as usize);
}

#[test]
fn chain_places_per_chapter_are_bounded() {
    let c = open_memory().unwrap();
    for i in 0..(MAX_HITS / 2 + 10) {
        create_chain(&c, &chain(&format!("K{i:03}"), &[JOHN_1_1, JOHN_1_3, PHIL_2_6])).unwrap();
    }
    let (lo, hi) = chapter(43, 1);
    let hits = chains_at(&c, lo, hi).unwrap();
    assert_eq!(hits.len(), MAX_HITS);
    assert_eq!(hits[0].title, "K000");
    assert_eq!((hits[0].index, hits[1].index, hits[0].total), (0, 1, 3));
}

#[test]
fn share_file_round_trip_carries_references_and_own_text_only() {
    let c = open_memory().unwrap();
    let mut input = chain("Unterordnung", &[JOHN_1_1, PHIL_2_6]);
    input.members[1].note = "Gestalt Gottes".into();
    let ch = create_chain(&c, &input).unwrap();
    let bytes = to_file(&c, ch.id, "Socinus Studio test").unwrap();
    let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(json["format"], FILE_FORMAT);
    assert_eq!(json["chain"]["members"][1], serde_json::json!({"range": [PHIL_2_6, PHIL_2_6], "note": "Gestalt Gottes"}));
    let keys: Vec<&String> = json["chain"].as_object().unwrap().keys().collect();
    assert_eq!(keys, vec!["intro", "members", "title"]);
    let imported = from_file(&c, &bytes).unwrap();
    assert_ne!(imported.id, ch.id);
    assert_eq!((imported.title.as_str(), imported.members.len(), imported.members[1].note.as_str()), ("Unterordnung", 2, "Gestalt Gottes"));
}

#[test]
fn malicious_share_files_are_refused() {
    let ok = |chain: serde_json::Value| serde_json::to_vec(&serde_json::json!({"format": FILE_FORMAT, "version": FILE_VERSION, "chain": chain})).unwrap();
    let c = open_memory().unwrap();
    let many: Vec<serde_json::Value> = (0..=MAX_MEMBERS).map(|_| serde_json::json!({"range": [JOHN_1_1, JOHN_1_1]})).collect();
    let mut nested = String::new();
    for _ in 0..10_000 {
        nested.push('[');
    }
    let cases: Vec<(&str, Vec<u8>)> = vec![
        ("not JSON", b"\x00\xffnot json".to_vec()),
        ("deep nesting", nested.into_bytes()),
        ("other format", serde_json::to_vec(&serde_json::json!({"format": "socinus-studio-topic-path", "version": 1, "chain": {"title": "x"}})).unwrap()),
        ("newer version", serde_json::to_vec(&serde_json::json!({"format": FILE_FORMAT, "version": 2, "chain": {"title": "x"}})).unwrap()),
        ("unknown top field", serde_json::to_vec(&serde_json::json!({"format": FILE_FORMAT, "version": 1, "chain": {"title": "x"}, "sql": "DROP TABLE chain"})).unwrap()),
        ("smuggled text", ok(serde_json::json!({"title": "x", "members": [{"range": [JOHN_1_1, JOHN_1_1], "text": "Werktext"}]}))),
        ("empty title", ok(serde_json::json!({"title": " ", "members": []}))),
        ("control characters", ok(serde_json::json!({"title": "a\u{1b}[31m", "members": []}))),
        ("outside the canon", ok(serde_json::json!({"title": "x", "members": [{"range": [70_001_001, 70_001_001]}]}))),
        ("across books", ok(serde_json::json!({"title": "x", "members": [{"range": [GEN_1_1, JOHN_1_1]}]}))),
        ("huge numbers", ok(serde_json::json!({"title": "x", "members": [{"range": [i64::MAX, i64::MAX]}]}))),
        ("wrong types", ok(serde_json::json!({"title": 5, "members": "all"}))),
        ("too many members", ok(serde_json::json!({"title": "x", "members": many}))),
        ("note too long", ok(serde_json::json!({"title": "x", "members": [{"range": [JOHN_1_1, JOHN_1_1], "note": "n".repeat(MAX_NOTE + 1)}]}))),
        ("too large", vec![b' '; MAX_FILE_BYTES as usize + 1]),
    ];
    for (what, bytes) in cases {
        assert!(parse_file(&bytes).is_err(), "{what}");
        assert!(from_file(&c, &bytes).is_err(), "{what}");
    }
    assert!(list_chains(&c).unwrap().is_empty(), "nothing was stored");
}

fn snapshot(c: &Connection) -> (Vec<CrossLink>, Vec<Chain>) {
    (all_links(c).unwrap(), all_chains(c).unwrap())
}

#[test]
fn every_change_is_one_undo_step() {
    let mut c = open_memory().unwrap();
    let l = create_link(&c, &link(v(JOHN_1_1), v(GEN_1_1))).unwrap().link;
    let ch = create_chain(&c, &chain("A", &[JOHN_1_1, PHIL_2_6])).unwrap();
    let (m0, m1, cid, lid) = (ch.members[0].id, ch.members[1].id, ch.id, l.id);
    let file = serde_json::to_vec(&serde_json::json!({"format": FILE_FORMAT, "version": 1, "chain": {"title": "Import", "members": [{"range": [JOHN_3_16, JOHN_3_16]}]}})).unwrap();
    type Op = Box<dyn Fn(&Connection) -> Result<()>>;
    let ops: Vec<(&str, Op)> = vec![
        ("undo.crosslink.create", Box::new(|c| create_link(c, &link(v(PHIL_2_6), v(COR1_15_28))).map(drop))),
        ("undo.crosslink.edit", Box::new(move |c| update_link(c, lid, &LinkInput { kind: "fulfilment".into(), note: "n".into(), ..link(v(JOHN_1_1), v(GEN_1_1)) }).map(drop))),
        ("undo.crosslink.delete", Box::new(move |c| delete_link(c, lid))),
        ("undo.chain.create", Box::new(|c| create_chain(c, &chain("B", &[GEN_1_1])).map(drop))),
        ("undo.chain.edit", Box::new(move |c| update_chain(c, cid, "A2", "neu").map(drop))),
        ("undo.chain.add", Box::new(move |c| add_member(c, cid, &member(JOHN_3_16, ""), Some(1)).map(drop))),
        ("undo.chain.editMember", Box::new(move |c| update_member(c, m1, &member(PHIL_2_6, "note")).map(drop))),
        ("undo.chain.reorder", Box::new(move |c| reorder_members(c, cid, &[m1, m0]).map(drop))),
        ("undo.chain.remove", Box::new(move |c| delete_member(c, m0).map(drop))),
        ("undo.chain.import", Box::new(move |c| from_file(c, &file).map(drop))),
        ("undo.chain.delete", Box::new(move |c| delete_chain(c, cid))),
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
        assert!(undo::undo_step(&mut c, None).unwrap().is_some());
    }
}

#[test]
fn backup_round_trip_restores_links_and_chains() {
    let c = open_memory().unwrap();
    create_link(&c, &LinkInput { kind: "quotation".into(), label: "Ps 110".into(), note: "Note".into(), ..link(v(40_022_044), v(19_110_001)) }).unwrap();
    create_link(&c, &link([JOHN_1_1, JOHN_1_3], v(GEN_1_1))).unwrap();
    let mut input = chain("Kette", &[JOHN_1_1, PHIL_2_6, COR1_15_28]);
    input.members[2].note = "Ende".into();
    create_chain(&c, &input).unwrap();
    let data = backup::collect(&c).unwrap();
    assert_eq!((data.counts().cross_links, data.counts().chains), (2, 1));
    let sealed = backup::seal(&data, Some("pw"), backup::KdfParams { m: 8, t: 1, p: 1 }).unwrap();
    let opened = backup::open(&sealed, Some("pw")).unwrap();
    assert_eq!(opened, data);

    // into an empty database
    let mut fresh = open_memory().unwrap();
    let n = backup::restore(&mut fresh, &opened, ImportMode::Merge).unwrap();
    assert_eq!((n.cross_links, n.chains), (2, 1));
    let strip = |(links, chains): (Vec<CrossLink>, Vec<Chain>)| {
        (
            links.into_iter().map(|l| (l.from, l.to, l.kind, l.label, l.note, l.created_at)).collect::<Vec<_>>(),
            chains.into_iter().map(|ch| (ch.title, ch.intro, ch.created_at, ch.members.into_iter().map(|m| (m.range, m.note)).collect::<Vec<_>>())).collect::<Vec<_>>(),
        )
    };
    assert_eq!(strip(snapshot(&fresh)), strip(snapshot(&c)));
    // a second merge adds nothing
    let again = backup::restore(&mut fresh, &opened, ImportMode::Merge).unwrap();
    assert_eq!((again.cross_links, again.chains), (0, 0));
    assert_eq!(link_count(&fresh).unwrap(), 2);
    // replace: what is in the backup, nothing else
    create_link(&fresh, &link(v(PHIL_2_6), v(COR1_15_28))).unwrap();
    backup::restore(&mut fresh, &opened, ImportMode::Replace).unwrap();
    assert_eq!(strip(snapshot(&fresh)), strip(snapshot(&c)));
    // an older backup without the lists leaves them untouched on replace
    let older = backup::BackupData { cross_links: None, chains: None, ..opened.clone() };
    backup::restore(&mut fresh, &older, ImportMode::Replace).unwrap();
    assert_eq!(link_count(&fresh).unwrap(), 2);
    assert_eq!(list_chains(&fresh).unwrap().len(), 1);
}

#[test]
fn damaged_backup_entries_are_skipped() {
    let mut c = open_memory().unwrap();
    let data = backup::BackupData {
        cross_links: Some(vec![
            serde_json::json!({"from": [JOHN_1_1, JOHN_1_1], "to": [GEN_1_1, GEN_1_1], "kind": "parallel"}),
            serde_json::json!({"from": [JOHN_1_1, JOHN_1_1], "to": [JOHN_1_1, JOHN_1_1]}),
            serde_json::json!({"from": [1, 2], "to": [GEN_1_1, GEN_1_1]}),
            serde_json::json!({"from": "Joh 1,1"}),
            serde_json::json!({"from": [PHIL_2_6, PHIL_2_6], "to": [GEN_1_1, GEN_1_1], "kind": "unknown"}),
        ]),
        chains: Some(vec![
            serde_json::json!({"id": 1, "title": "Gut", "intro": "", "members": [{"id": 1, "range": [JOHN_1_1, JOHN_1_1], "note": ""}], "createdAt": 5, "updatedAt": 5}),
            serde_json::json!({"id": 2, "title": "", "intro": "", "members": [], "createdAt": 5, "updatedAt": 5}),
            serde_json::json!({"title": "kaputt"}),
        ]),
        ..Default::default()
    };
    let n = backup::restore(&mut c, &data, ImportMode::Merge).unwrap();
    assert_eq!((n.cross_links, n.chains), (1, 1));
    assert_eq!(all_links(&c).unwrap()[0].kind, "parallel");
    assert_eq!(all_chains(&c).unwrap()[0].created_at, 5, "the backup's time is kept");
}

/// QA 0.5: a backup with far more chains than the table holds is read only up to the cap, and the
/// duplicate check compares chains of the same title only.
#[test]
fn an_oversized_chain_list_in_a_backup_is_cut_at_the_cap() {
    let mut c = open_memory().unwrap();
    let many = (0..MAX_CHAINS as usize * 4)
        .map(|i| serde_json::json!({"id": i, "title": format!("K{i}"), "intro": "", "members": [{"id": 1, "range": [JOHN_1_1, JOHN_1_1], "note": ""}], "createdAt": 5, "updatedAt": 5}))
        .collect();
    let data = backup::BackupData { chains: Some(many), ..Default::default() };
    let started = std::time::Instant::now();
    let n = backup::restore(&mut c, &data, ImportMode::Merge).unwrap();
    assert_eq!(n.chains, MAX_CHAINS as usize);
    assert_eq!(list_chains(&c).unwrap().len(), MAX_CHAINS as usize);
    // the same file again: every chain is found by its title, nothing is added
    let again = backup::restore(&mut c, &data, ImportMode::Merge).unwrap();
    assert_eq!(again.chains, 0);
    assert!(started.elapsed() < crate::budget::scaled(std::time::Duration::from_secs(60)), "{:?}", started.elapsed());
}

#[test]
fn merge_fills_only_empty_fields_of_the_same_link() {
    let c = open_memory().unwrap();
    create_link(&c, &LinkInput { label: "mine".into(), ..link(v(JOHN_1_1), v(GEN_1_1)) }).unwrap();
    let incoming = CrossLink { id: 9, from: v(GEN_1_1), to: v(JOHN_1_1), kind: "theme".into(), label: "theirs".into(), note: "their note".into(), created_at: 1, updated_at: 1 };
    assert_eq!(merge_link(&c, &incoming).unwrap(), Merged::Updated);
    let l = &all_links(&c).unwrap()[0];
    assert_eq!((l.kind.as_str(), l.label.as_str(), l.note.as_str()), ("theme", "mine", "their note"));
    assert_eq!(merge_link(&c, &incoming).unwrap(), Merged::Same);
}

#[test]
fn the_apps_own_cross_references_come_in_through_its_backup_file() {
    struct NoContent;
    impl crate::user::mobile::Resolver for NoContent {
        fn work(&self, _: &str, _: &str, _: &str, _: i64, _: Option<(i64, i64)>) -> Option<(i64, i64, i64)> {
            None
        }
        fn verse_words(&self, _: &str, _: i64, _: i64, _: i64) -> Option<(i64, i64)> {
            None
        }
        fn has_version(&self, _: &str) -> bool {
            true
        }
    }
    let file = serde_json::json!({
        "formatVersion": 3,
        "exportedAt": 1_700_000_000,
        "userXrefs": [
            {"from": {"canonFrom": JOHN_1_1, "canonTo": JOHN_1_3}, "to": {"canonFrom": GEN_1_1, "canonTo": GEN_1_1}, "note": "Im Anfang\r\nzweite Zeile\u{7}", "createdAt": 1_700_000_100},
            {"from": {"canonFrom": PHIL_2_6, "canonTo": PHIL_2_6}, "to": {"canonFrom": COR1_15_28, "canonTo": COR1_15_28}, "note": "n".repeat(MAX_NOTE + 50), "createdAt": 1_700_000_200},
            {"from": {"canonFrom": JOHN_1_1, "canonTo": 44_001_001}, "to": {"canonFrom": GEN_1_1, "canonTo": GEN_1_1}},
            {"from": {"canonFrom": JOHN_1_1}, "to": {"canonFrom": GEN_1_1, "canonTo": GEN_1_1}},
            "kaputt"
        ]
    });
    let bytes = serde_json::to_vec(&file).unwrap();
    assert!(crate::user::mobile::is_mobile_backup(&bytes), "a file with only own cross references is an app backup");
    let (data, report) = crate::user::mobile::convert(&bytes, &NoContent).unwrap();
    assert_eq!(report.skipped.get("invalidEntry"), Some(&3));
    assert!(!report.ignored.contains_key("userXrefs"), "no longer ignored");
    let mut c = open_memory().unwrap();
    // the same link made in Studio already, the other way round
    create_link(&c, &link(v(COR1_15_28), v(PHIL_2_6))).unwrap();
    let n = backup::restore(&mut c, &data, ImportMode::Merge).unwrap();
    assert_eq!(n.cross_links, 1);
    let links = all_links(&c).unwrap();
    assert_eq!(links.len(), 2);
    let john = links.iter().find(|l| l.from == [JOHN_1_1, JOHN_1_3]).unwrap();
    assert_eq!((john.to, john.kind.as_str(), john.note.as_str(), john.created_at), (v(GEN_1_1), "", "Im Anfang\nzweite Zeile", 1_700_000_100_000));
    let phil = links.iter().find(|l| l.to == v(PHIL_2_6)).unwrap();
    assert_eq!(phil.note.chars().count(), MAX_NOTE, "the app's note filled the empty one, cut to Studio's bound");
}
