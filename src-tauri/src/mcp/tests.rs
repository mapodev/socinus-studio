//! Protocol round trips over an in-memory pipe, switches, and (with real packages) every tool and
//! the guard limits as seen through MCP.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

use super::settings::{self, McpAccess, McpSettings};
use super::{tools, Context};

fn tmpdir(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("sozzini-mcp-test-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

fn context_without_content(dir: PathBuf) -> Arc<Context> {
    Arc::new(Context::new(None, "content package not found".into(), Some(dir)))
}

/// Sends JSON-RPC lines over a duplex pipe and collects one response per request id.
async fn exchange(ctx: Arc<Context>, messages: Vec<Value>) -> Vec<Value> {
    let (client, server) = tokio::io::duplex(1 << 20);
    let (server_read, server_write) = tokio::io::split(server);
    let task = tokio::spawn(super::serve(ctx, server_read, server_write));
    let (client_read, mut client_write) = tokio::io::split(client);
    let mut lines = BufReader::new(client_read).lines();
    let mut out = Vec::new();
    for m in messages {
        client_write.write_all(format!("{m}\n").as_bytes()).await.unwrap();
        client_write.flush().await.unwrap();
        if m.get("id").is_none() {
            continue;
        }
        let line = tokio::time::timeout(crate::budget::scaled(std::time::Duration::from_secs(60)), lines.next_line()).await.expect("response in time").unwrap().expect("a line");
        out.push(serde_json::from_str(&line).unwrap());
    }
    drop(client_write);
    drop(lines);
    let _ = tokio::time::timeout(std::time::Duration::from_secs(5), task).await;
    out
}

fn initialize(id: i64) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "method": "initialize", "params": {
        "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "test-client", "version": "1" } } })
}

fn initialized() -> Value {
    json!({ "jsonrpc": "2.0", "method": "notifications/initialized" })
}

fn call(id: i64, name: &str, args: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "method": "tools/call", "params": { "name": name, "arguments": args } })
}

fn tool_text(response: &Value) -> (bool, String) {
    let r = &response["result"];
    (r["isError"].as_bool().unwrap_or(false), r["content"][0]["text"].as_str().unwrap_or_default().to_string())
}

#[tokio::test]
async fn round_trip_initialize_list_and_disabled_call() {
    let dir = tmpdir("roundtrip");
    let responses = exchange(
        context_without_content(dir.clone()),
        vec![
            initialize(1),
            initialized(),
            json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }),
            call(3, "bible_passage", json!({ "reference": "John 3:16" })),
            json!({ "jsonrpc": "2.0", "id": 4, "method": "resources/list" }),
            call(5, "no_such_tool", json!({})),
            json!({ "jsonrpc": "2.0", "id": 6, "method": "no/such/method" }),
            json!({ "jsonrpc": "2.0", "id": 7, "method": "ping" }),
        ],
    )
    .await;
    let init = &responses[0]["result"];
    assert_eq!(init["protocolVersion"], "2025-06-18", "negotiates the client's version");
    assert_eq!(init["serverInfo"]["name"], "socinus-studio");
    assert!(init["capabilities"]["tools"].is_object());
    assert!(init["instructions"].as_str().unwrap().contains("citation"));

    let tools = responses[1]["result"]["tools"].as_array().unwrap();
    assert_eq!(tools.len(), tools::definitions().len());
    let passage = tools.iter().find(|t| t["name"] == "bible_passage").unwrap();
    assert_eq!(passage["inputSchema"]["required"][0], "reference");
    assert_eq!(passage["annotations"]["readOnlyHint"], true);

    // Off by default: a clear tool error, not a protocol error.
    let (is_error, text) = tool_text(&responses[2]);
    assert!(is_error);
    assert!(text.contains("Settings"), "{text}");

    assert_eq!(responses[3]["result"]["resources"].as_array().unwrap().len(), 4);
    assert!(responses[4]["error"].is_object(), "unknown tool is a protocol error: {}", responses[4]);
    assert_eq!(responses[5]["error"]["code"], -32601, "method not found");
    assert!(responses[6]["result"].is_object());

    // The call was logged locally.
    let log = settings::read_log(&dir, 10);
    assert_eq!(log[0].tool, "bible_passage");
    assert!(!log[0].ok);
    assert_eq!(log[0].client.as_deref(), Some("test-client"));
}

#[tokio::test]
async fn newer_and_unknown_protocol_versions_are_negotiated() {
    let dir = tmpdir("versions");
    let mut init = initialize(1);
    init["params"]["protocolVersion"] = json!("1999-01-01");
    let responses = exchange(context_without_content(dir), vec![init]).await;
    let v = responses[0]["result"]["protocolVersion"].as_str().unwrap_or_default().to_string();
    assert!(v.starts_with("20"), "server answers with a version it supports: {}", responses[0]);
}

#[test]
fn enabled_without_content_explains_the_problem() {
    let dir = tmpdir("nocontent");
    settings::save(&dir, &McpSettings { enabled: true, user_data: false }).unwrap();
    let ctx = Context::new(None, "content package not found".into(), Some(dir));
    let err = tools::call(&ctx, "list_editions", &Default::default()).unwrap_err();
    assert!(err.0.contains("content package not found"), "{}", err.0);
    let err = tools::call(&ctx, "my_notes", &Default::default()).unwrap_err();
    assert!(err.0.contains("notes and highlights"), "{}", err.0);
}

#[test]
fn user_data_tools_read_the_users_notes_only_when_allowed() {
    let dir = tmpdir("userdata");
    {
        let mut c = crate::user::open_db(&dir.join("user.db")).unwrap();
        let anchor = crate::user::Anchor::Bible { version: None, canon_from: 43_003_016, canon_to: 43_003_016, word_from: None, word_to: None };
        crate::user::model::add_note(&mut c, &anchor, "God so loved — my sermon idea", &["sermon".into()]).unwrap();
        crate::user::model::add_highlight(&c, &anchor, "yellow", "fill").unwrap();
    }
    settings::save(&dir, &McpSettings { enabled: true, user_data: false }).unwrap();
    let ctx = Context::new(None, String::new(), Some(dir.clone()));
    assert!(tools::call(&ctx, "my_notes", &Default::default()).is_err());
    settings::save(&dir, &McpSettings { enabled: true, user_data: true }).unwrap();
    let notes: Value = serde_json::from_str(&tools::call(&ctx, "my_notes", &Default::default()).unwrap()).unwrap();
    assert_eq!(notes["notes"][0]["body"], "God so loved — my sermon idea");
    assert_eq!(notes["notes"][0]["anchor"]["reference"], "John 3:16");
    let args = json!({ "query": "sermon" }).as_object().unwrap().clone();
    let found: Value = serde_json::from_str(&tools::call(&ctx, "my_notes", &args).unwrap()).unwrap();
    assert_eq!(found["total"], 1);
    let args = json!({ "reference": "Joh 3", "lang": "de" }).as_object().unwrap().clone();
    let hl: Value = serde_json::from_str(&tools::call(&ctx, "my_highlights", &args).unwrap()).unwrap();
    assert_eq!(hl["highlights"][0]["anchor"]["reference"], "Johannes 3,16");
    assert_eq!(hl["highlights"][0]["color"], "yellow");
}

// ---------------------------------------------------------------------------------------------
// Acting tools (`super::write`) without content packages

fn args(v: Value) -> serde_json::Map<String, Value> {
    v.as_object().unwrap().clone()
}

/// A data directory with a fresh `user.db`, AI access on and the two acting switches as given.
fn acting(name: &str, write: bool, control: bool) -> (PathBuf, Context) {
    let dir = tmpdir(name);
    crate::user::open_db(&dir.join("user.db")).unwrap();
    settings::save(&dir, &McpSettings { enabled: true, user_data: false }).unwrap();
    settings::save_access(&dir, &McpAccess { write, control }).unwrap();
    let ctx = Context::new(None, "no content in this test".into(), Some(dir.clone())).with_home(tmpdir(&format!("{name}-home")));
    (dir, ctx)
}

fn ok(ctx: &Context, name: &str, a: Value) -> Value {
    let text = tools::call(ctx, name, &args(a.clone())).unwrap_or_else(|e| panic!("{name} {a}: {}", e.0));
    serde_json::from_str(&text).unwrap()
}

fn err(ctx: &Context, name: &str, a: Value) -> String {
    tools::call(ctx, name, &args(a)).expect_err("refused").0
}

fn db(dir: &std::path::Path) -> rusqlite::Connection {
    crate::user::open_db(&dir.join("user.db")).unwrap()
}

fn count(c: &rusqlite::Connection, table: &str) -> i64 {
    c.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0)).unwrap()
}

/// Label key and args of an undo entry.
fn undo_entry(c: &rusqlite::Connection, id: i64) -> (String, Value) {
    let (key, args): (String, String) = c.query_row("SELECT label_key, label_args FROM undo_action WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
    (key, serde_json::from_str(&args).unwrap())
}

/// The result names an undo entry of the app's journal, labelled `key` and marked as from MCP.
fn assert_undoable(dir: &std::path::Path, v: &Value, key: &str) -> i64 {
    let id = v["undoEntry"].as_i64().unwrap_or_else(|| panic!("no undo entry: {v}"));
    let (label, args) = undo_entry(&db(dir), id);
    assert_eq!(label, key);
    assert_eq!(args["origin"], "mcp");
    id
}

#[test]
fn acting_tools_are_listed_but_refused_until_their_switch_is_on() {
    let names: Vec<&str> = tools::definitions().iter().map(|d| d.name).collect();
    for n in ["highlight_verses", "remove_highlights", "add_note", "create_note_document", "export_pdf", "open_in_app", "my_lists"] {
        assert!(names.contains(&n), "{n} listed");
    }
    let (dir, ctx) = acting("refused", false, false);
    assert!(err(&ctx, "highlight_verses", json!({ "reference": "John 3:16" })).contains("Allow changes to my data"));
    assert!(err(&ctx, "create_study", json!({ "title": "x", "reference": "Jak 1", "questions": [{ "text": "?" }] })).contains("Allow changes to my data"));
    assert!(err(&ctx, "open_in_app", json!({ "reference": "John 3:16" })).contains("Allow controlling the app"));
    assert!(err(&ctx, "export_pdf", json!({ "reference": "John 3" })).contains("Allow controlling the app"));
    assert!(err(&ctx, "my_lists", json!({})).contains("Notes and highlights"));
    assert_eq!(count(&db(&dir), "highlight"), 0, "nothing written");
    // The write switch does not open the control tools, and nothing works without AI access.
    settings::save_access(&dir, &McpAccess { write: true, control: false }).unwrap();
    assert!(err(&ctx, "open_in_app", json!({ "reference": "John 3:16" })).contains("Allow controlling the app"));
    settings::save(&dir, &McpSettings { enabled: false, user_data: false }).unwrap();
    assert!(err(&ctx, "highlight_verses", json!({ "reference": "John 3:16" })).contains("AI access is switched off"));
}

#[tokio::test]
async fn acting_calls_go_through_the_protocol_with_annotations_and_the_call_log() {
    let (dir, ctx) = acting("protocol-write", true, false);
    let responses = exchange(
        Arc::new(ctx),
        vec![
            initialize(1),
            initialized(),
            json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }),
            call(3, "highlight_verses", json!({ "reference": "John 3:16", "color": "blue" })),
            call(4, "open_in_app", json!({ "reference": "John 3:16" })),
        ],
    )
    .await;
    let tools = responses[1]["result"]["tools"].as_array().unwrap();
    let ann = |n: &str| tools.iter().find(|t| t["name"] == n).unwrap()["annotations"].clone();
    assert_eq!(ann("highlight_verses")["readOnlyHint"], false);
    assert_eq!(ann("remove_highlights")["destructiveHint"], true);
    assert_eq!(ann("bible_passage")["readOnlyHint"], true);
    let (is_error, text) = tool_text(&responses[2]);
    assert!(!is_error, "{text}");
    assert!(text.contains("undoEntry"));
    let (is_error, text) = tool_text(&responses[3]);
    assert!(is_error && text.contains("Allow controlling the app"), "{text}");
    let log = settings::read_log(&dir, 10);
    assert_eq!(log[0].tool, "open_in_app");
    assert!(!log[0].ok);
    assert_eq!(log[1].tool, "highlight_verses");
    assert!(log[1].ok);
    assert!(log[1].args.contains("John 3:16"));
}

#[test]
fn highlight_verses_is_one_undoable_action_that_sync_captures() {
    let (dir, ctx) = acting("highlight", true, false);
    db(&dir).execute("UPDATE sync_ctx SET enabled = 1", []).unwrap();
    let v = ok(&ctx, "highlight_verses", json!({ "reference": "Joh 3,16-18; Röm 8,28", "color": "green", "lang": "de" }));
    let created = v["created"].as_array().unwrap();
    assert_eq!(created.len(), 2);
    assert_eq!(created[0]["reference"], "Johannes 3,16–18");
    assert_eq!(v["verses"], 4);
    let undo_id = assert_undoable(&dir, &v, "undo.mcp.highlights");
    let c = db(&dir);
    let rows: Vec<(i64, i64, String)> = c
        .prepare("SELECT canon_from, canon_to, color FROM highlight ORDER BY canon_from")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(rows, vec![(43_003_016, 43_003_018, "green".to_string()), (45_008_028, 45_008_028, "green".to_string())]);
    let captured: i64 = c.query_row("SELECT count(*) FROM sync_capture WHERE tbl = 'highlight'", [], |r| r.get(0)).unwrap();
    assert!(captured >= 2, "the sync capture saw the new rows");
    // The same highlight again changes nothing.
    let again = ok(&ctx, "highlight_verses", json!({ "reference": "John 3:16-18", "color": "green" }));
    assert_eq!(again["created"].as_array().unwrap().len(), 0);
    assert_eq!(again["skippedExisting"], 1);
    // One undo step in the app removes both.
    let mut c = db(&dir);
    let step = crate::user::undo::undo_step(&mut c, None).unwrap().expect("a step");
    assert_eq!(step.entry.id, undo_id);
    assert_eq!(count(&c, "highlight"), 0);
    // Limits: verses, passages, colours.
    assert!(err(&ctx, "highlight_verses", json!({ "reference": "Gen 1-17" })).contains("500 verses"));
    let many = (1..=51).map(|v| format!("John 1:{v}")).collect::<Vec<_>>().join("; ");
    assert!(err(&ctx, "highlight_verses", json!({ "reference": many })).contains("50 passages"));
    assert!(err(&ctx, "highlight_verses", json!({ "reference": "John 1:1", "color": "red" })).contains("unknown colour"));
    assert!(err(&ctx, "highlight_verses", json!({ "reference": "John 1:1", "category": "Promises" })).contains("no highlight category"));
}

#[test]
fn highlight_categories_and_removal() {
    let (dir, ctx) = acting("unhighlight", true, false);
    crate::user::highlights::set_label(&db(&dir), "violet", "Promises").unwrap();
    let colors = ok(&ctx, "list_highlight_colors", json!({}));
    assert!(colors["colors"].as_array().unwrap().iter().any(|c| c["color"] == "violet" && c["category"] == "Promises"));
    let v = ok(&ctx, "highlight_verses", json!({ "reference": "Rom 8:28", "category": "promises" }));
    assert_eq!(v["created"][0]["color"], "violet");
    assert_undoable(&dir, &v, "undo.mcp.highlight");
    ok(&ctx, "highlight_verses", json!({ "reference": "Rom 8:31", "color": "yellow" }));
    // By passage and colour, then by id.
    let r = ok(&ctx, "remove_highlights", json!({ "reference": "Rom 8", "color": "violet" }));
    assert_eq!(r["removed"].as_array().unwrap().len(), 1);
    assert_undoable(&dir, &r, "undo.mcp.unhighlight");
    let left: i64 = db(&dir).query_row("SELECT id FROM highlight", [], |r| r.get(0)).unwrap();
    let r = ok(&ctx, "remove_highlights", json!({ "ids": [left] }));
    assert_eq!(r["removed"][0]["id"], left);
    assert_eq!(count(&db(&dir), "highlight"), 0);
    assert!(err(&ctx, "remove_highlights", json!({ "ids": [999] })).contains("no highlight"));
    assert!(err(&ctx, "remove_highlights", json!({})).contains("ids"));
}

#[test]
fn notes_and_note_documents() {
    let (dir, ctx) = acting("notes", true, false);
    let v = ok(&ctx, "add_note", json!({ "reference": "John 3:16", "text": "God's love is the start.", "tags": ["love"] }));
    let note_id = v["created"]["noteId"].as_i64().unwrap();
    assert_eq!(v["created"]["anchor"]["reference"], "John 3:16");
    assert_undoable(&dir, &v, "undo.mcp.note-add");
    let v = ok(&ctx, "update_note", json!({ "id": note_id, "text": "And it is for the world.", "mode": "append" }));
    assert_undoable(&dir, &v, "undo.mcp.note-edit");
    let note = crate::user::model::get_note(&db(&dir), note_id).unwrap();
    assert_eq!(note.body, "God's love is the start.\n\nAnd it is for the world.");
    assert_eq!(note.tags, vec!["love".to_string()], "tags kept");
    assert!(err(&ctx, "add_note", json!({ "reference": "John 3:16; Rom 5:8", "text": "x" })).contains("one passage"));

    let v = ok(&ctx, "create_note_document", json!({ "title": "Grace", "text": "# Grace\nIt is free.\n\n- in Paul\n- in John", "tags": ["study"] }));
    let doc_id = v["created"]["documentId"].as_i64().unwrap();
    assert_undoable(&dir, &v, "undo.mcp.doc-create");
    let v = ok(&ctx, "append_to_document", json!({ "id": doc_id, "text": "## More\nSee Rom 3." }));
    assert_eq!(v["updated"]["blocksAdded"], 2);
    assert_undoable(&dir, &v, "undo.mcp.doc-append");
    let d = crate::user::model::get_document(&db(&dir), doc_id).unwrap();
    assert_eq!(d.doc["content"][0]["type"], "heading");
    assert_eq!(d.doc["content"].as_array().unwrap().len(), 5);
    let found = crate::user::model::search(&db(&dir), "free").unwrap();
    assert!(found.iter().any(|h| h.id == doc_id), "the plain text is indexed like the app's own documents");
}

#[test]
fn studies_sermons_lists_bookmarks_memory_prayer_and_plans() {
    let (dir, ctx) = acting("organizers", true, false);
    let v = ok(&ctx, "create_study", json!({ "title": "Hearing and doing", "reference": "Jak 1,19-27", "edition": "LUT1912", "lang": "de",
        "questions": [{ "text": "Wozu ruft Jakobus auf?", "section": "observe", "answer": "Hören und tun" }, { "text": "Was heißt das für mich?", "section": "apply" }] }));
    assert_undoable(&dir, &v, "undo.mcp.study");
    let study = crate::user::model::get_document(&db(&dir), v["created"]["documentId"].as_i64().unwrap()).unwrap();
    assert_eq!(study.kind, "study");
    assert_eq!(study.doc["sections"][0]["title"], "Beobachten");
    assert_eq!(study.doc["sections"][1]["kind"], "apply");

    let v = ok(&ctx, "create_sermon", json!({ "title": "Swift to hear", "reference": "James 1:19", "points": [{ "text": "Hear", "references": "Prov 18:13" }, { "text": "Two ears", "kind": "illustration", "level": 1 }] }));
    assert_undoable(&dir, &v, "undo.mcp.sermon");
    let sermon = crate::user::model::get_document(&db(&dir), v["created"]["documentId"].as_i64().unwrap()).unwrap();
    assert_eq!(sermon.doc["items"][0]["refs"][0]["canonFrom"], 20_018_013);
    assert_eq!(sermon.doc["version"], "BSB", "default edition for en");

    let v = ok(&ctx, "create_verse_list", json!({ "name": "Grace", "references": "Eph 2:8-9; Rom 3:24" }));
    assert_eq!(v["created"]["items"], 2);
    assert_undoable(&dir, &v, "undo.mcp.list-create");
    let v = ok(&ctx, "add_to_verse_list", json!({ "list": "grace", "references": "Tit 2:11" }));
    assert_eq!(v["addedItemIds"].as_array().unwrap().len(), 1);
    assert_undoable(&dir, &v, "undo.mcp.list-add");

    let v = ok(&ctx, "add_bookmark", json!({ "reference": "Ps 23", "label": "Shepherd" }));
    assert_undoable(&dir, &v, "undo.mcp.bookmark");
    assert!(err(&ctx, "add_bookmark", json!({ "reference": "Ps 1", "category": "Nope" })).contains("category"));

    let v = ok(&ctx, "add_memory_verse", json!({ "reference": "John 3:16", "edition": "KJV", "deck": "Gospel" }));
    assert_eq!(v["deck"], "Gospel");
    assert_undoable(&dir, &v, "undo.mcp.memory");

    let v = ok(&ctx, "add_prayer_item", json!({ "title": "Anna", "list": "Family", "schedule": "daily", "references": "Phil 4:6" }));
    assert_eq!(v["createdList"], "Family");
    assert_undoable(&dir, &v, "undo.mcp.prayer");
    let again = ok(&ctx, "add_prayer_item", json!({ "title": "Ben" }));
    assert_eq!(again["listId"], v["listId"], "default: the first list");
    assert!(err(&ctx, "add_prayer_item", json!({ "title": "x", "schedule": "weekly" })).contains("prayer schedule"));

    assert!(err(&ctx, "set_reading_plan_day", json!({ "plan": "nt-90", "day": 1 })).contains("not started"));
    crate::user::plans::start(&db(&dir), "nt-90", 20_000).unwrap();
    let v = ok(&ctx, "set_reading_plan_day", json!({ "plan": "nt-90", "day": 3 }));
    assert_eq!(v["daysDone"], 1);
    assert_undoable(&dir, &v, "undo.mcp.plan-mark");

    settings::save_access(&dir, &McpAccess { write: false, control: false }).unwrap();
    settings::save(&dir, &McpSettings { enabled: true, user_data: true }).unwrap();
    let lists = ok(&ctx, "my_lists", json!({}));
    assert_eq!(lists["verseLists"][0]["items"], 3);
    assert_eq!(lists["prayerLists"][0]["name"], "Family");
    assert_eq!(lists["memoryDecks"][0]["deck"], "Gospel");
    assert_eq!(lists["readingPlans"][0]["planId"], "nt-90");
}

#[test]
fn the_running_app_is_told_about_changes_and_links() {
    let (dir, ctx) = acting("bridge", true, true);
    // Without the app nothing is queued, and open_in_app says so.
    let v = ok(&ctx, "highlight_verses", json!({ "reference": "John 1:1" }));
    assert_eq!(v["appRefreshed"], false);
    assert!(err(&ctx, "open_in_app", json!({ "reference": "John 1:1" })).contains("not running"));
    // A running app holds the bridge lock (`bridge::start`).
    std::fs::create_dir_all(super::bridge::dir(&dir)).unwrap();
    let lock = std::fs::File::options().create(true).truncate(false).write(true).open(super::bridge::dir(&dir).join("app.lock")).unwrap();
    lock.try_lock().unwrap();
    let v = ok(&ctx, "add_note", json!({ "reference": "John 1:1", "text": "Logos" }));
    assert_eq!(v["appRefreshed"], true);
    ok(&ctx, "open_in_app", json!({ "reference": "Joh 3,16", "edition": "LUT1912", "lang": "de" }));
    ok(&ctx, "open_in_app", json!({ "search": "Gnade & Wahrheit", "scope": "bible" }));
    ok(&ctx, "open_in_app", json!({ "strong": "G26" }));
    let (areas, links) = super::bridge::plan(super::bridge::take_requests(&dir));
    assert_eq!(areas, vec!["notes".to_string(), "tags".to_string()]);
    assert_eq!(links, vec![
        "socinusstudio://ref/John.3.16?v=LUT1912".to_string(),
        "socinusstudio://search?q=Gnade%20%26%20Wahrheit&in=bible".to_string(),
        "socinusstudio://word/G26".to_string(),
    ]);
    assert!(err(&ctx, "open_in_app", json!({ "reference": "John 1:1", "strong": "G26" })).contains("exactly one"));
    // A note document opens by its stable link id.
    let d = ok(&ctx, "create_note_document", json!({ "title": "Logos", "text": "In the beginning" }));
    ok(&ctx, "open_in_app", json!({ "documentId": d["created"]["documentId"] }));
    let (_, links) = super::bridge::plan(super::bridge::take_requests(&dir));
    assert!(links[0].starts_with("socinusstudio://note/"), "{links:?}");
    drop(lock);
}

#[test]
fn export_needs_content_and_the_control_switch() {
    let (_dir, ctx) = acting("export-nocontent", false, true);
    assert!(err(&ctx, "export_pdf", json!({ "reference": "John 3" })).contains("content is not available"));
}

// ---------------------------------------------------------------------------------------------
// Study features (`super::study`, FEATURES B7) without content packages

/// As [`acting`], with "Notes and highlights" on as well (the reading tools of `super::study`).
fn studying(name: &str) -> (PathBuf, Context) {
    let (dir, ctx) = acting(name, true, false);
    settings::save(&dir, &McpSettings { enabled: true, user_data: true }).unwrap();
    (dir, ctx)
}

/// Undoes the newest entry in the app's journal and checks it is `id`.
fn undo_last(dir: &Path, id: i64) {
    let mut c = db(dir);
    let step = crate::user::undo::undo_step(&mut c, None).unwrap().expect("a step");
    assert_eq!(step.entry.id, id);
}

const STUDY_READS: [(&str, &str); 12] = [
    ("verse_list", r#"{"list": 1}"#),
    ("topic_paths", "{}"),
    ("illustrations", "{}"),
    ("sermon_outline", r#"{"documentId": 1}"#),
    ("preaching_log", "{}"),
    ("trainer_stats", "{}"),
    ("quizzes", "{}"),
    ("own_cross_references", r#"{"reference": "John 3:16"}"#),
    ("chain", "{}"),
    ("reading_progress", "{}"),
    ("saved_searches", "{}"),
    ("memory_verses", "{}"),
];

const STUDY_WRITES: [(&str, &str); 24] = [
    ("set_verse_list_note", r#"{"itemId": 1, "note": "x"}"#),
    ("add_verse_list_heading", r#"{"list": 1, "title": "x"}"#),
    ("create_smart_list", r#"{"name": "x", "rule": {"kind": "tag", "tag": "x"}}"#),
    ("create_topic_path", r#"{"title": "x"}"#),
    ("add_topic_path_station", r#"{"path": 1, "station": {"reference": "John 1:1"}}"#),
    ("create_illustration", r#"{"title": "x"}"#),
    ("add_preaching_log_entry", r#"{"title": "x", "date": "2026-12-06"}"#),
    ("create_quiz_draft", r#"{"title": "x", "reference": "John 3"}"#),
    ("create_cross_reference", r#"{"from": "John 3:16", "to": "Rom 5:8"}"#),
    ("delete_cross_reference", r#"{"id": 1}"#),
    ("mark_chapters_read", r#"{"reference": "John 3"}"#),
    ("unmark_chapters_read", r#"{"reference": "John 3"}"#),
    ("create_chain", r#"{"title": "x"}"#),
    ("update_chain", r#"{"id": 1, "title": "x"}"#),
    ("delete_chain", r#"{"id": 1}"#),
    ("add_chain_passage", r#"{"chain": 1, "reference": "John 1:1"}"#),
    ("update_chain_passage", r#"{"memberId": 1, "note": "x"}"#),
    ("remove_chain_passage", r#"{"memberId": 1}"#),
    ("reorder_chain", r#"{"chain": 1, "memberIds": [1]}"#),
    ("review_memory_verse", r#"{"id": 1, "grade": "good"}"#),
    ("remove_memory_verses", r#"{"ids": [1]}"#),
    ("add_run_sheet_cue", r#"{"documentId": 1, "kind": "song", "title": "x"}"#),
    ("update_run_sheet_cue", r#"{"documentId": 1, "cueId": "c1", "title": "x"}"#),
    ("remove_run_sheet_cue", r#"{"documentId": 1, "cueId": "c1"}"#),
];

/// Reading needs "Notes and highlights" (as `my_notes`), writing "Allow changes to my data"; one
/// switch does not open the other, nothing works without AI access, and nothing is written while
/// refused.
#[test]
fn study_tools_are_gated_like_the_others() {
    let names: Vec<&str> = tools::definitions().iter().map(|d| d.name).collect();
    for (n, _) in STUDY_READS.iter().chain(STUDY_WRITES.iter()) {
        assert!(names.contains(n), "{n} listed");
    }
    assert!(names.contains(&"library_echoes"));
    let (dir, ctx) = acting("study-gates", false, false);
    let parse = |a: &str| serde_json::from_str::<Value>(a).unwrap();
    for (n, a) in STUDY_READS {
        assert!(err(&ctx, n, parse(a)).contains("Notes and highlights"), "{n}");
    }
    for (n, a) in STUDY_WRITES {
        assert!(err(&ctx, n, parse(a)).contains("Allow changes to my data"), "{n}");
    }
    // Writing does not open reading, reading does not open writing.
    settings::save_access(&dir, &McpAccess { write: true, control: false }).unwrap();
    for (n, a) in STUDY_READS {
        assert!(err(&ctx, n, parse(a)).contains("Notes and highlights"), "{n} with only the write switch");
    }
    settings::save_access(&dir, &McpAccess { write: false, control: true }).unwrap();
    settings::save(&dir, &McpSettings { enabled: true, user_data: true }).unwrap();
    for (n, a) in STUDY_WRITES {
        assert!(err(&ctx, n, parse(a)).contains("Allow changes to my data"), "{n} with notes and control on");
    }
    settings::save(&dir, &McpSettings { enabled: false, user_data: true }).unwrap();
    assert!(err(&ctx, "trainer_stats", json!({})).contains("AI access is switched off"));
    assert!(err(&ctx, "library_echoes", json!({ "text": "Gnade" })).contains("AI access is switched off"));
    let c = db(&dir);
    for t in ["collection_heading", "smart_list", "topic_path", "illustration", "preaching_entry", "quiz", "cross_link", "reading_log", "chain", "chain_member"] {
        assert_eq!(count(&c, t), 0, "{t}: nothing written");
    }
    // The echoes read the library: without content they say so.
    settings::save(&dir, &McpSettings { enabled: true, user_data: false }).unwrap();
    assert!(err(&ctx, "library_echoes", json!({ "text": "Gnade" })).contains("content is not available"));
}

/// Unknown fields, SQL in place of an id, file paths and oversize input are refused before anything
/// is read or written; SQL-looking text is stored as plain text.
#[test]
fn study_inputs_are_checked_against_their_schemas() {
    let (dir, ctx) = studying("study-schema");
    assert!(err(&ctx, "verse_list", json!({ "list": 1, "query": "SELECT * FROM note" })).contains("unknown argument \"query\""));
    assert!(err(&ctx, "chain", json!({ "id": "1; DROP TABLE chain" })).contains("must be integer"));
    assert!(err(&ctx, "create_topic_path", json!({ "title": "x", "path": "C:\\Windows\\x" })).contains("unknown argument \"path\""));
    assert!(err(&ctx, "create_topic_path", json!({ "title": "x", "stations": [{ "reference": "John 1:1", "file": "../../x" }] })).contains("unknown argument"));
    assert!(err(&ctx, "create_illustration", json!({ "title": "x", "body": "y".repeat(crate::user::illustrations::MAX_BODY + 1) })).contains("at most"));
    assert!(err(&ctx, "mark_chapters_read", json!({ "reference": "John 3", "edition": "x".repeat(33) })).contains("at most 32"));
    assert!(err(&ctx, "own_cross_references", json!({ "reference": "John 3:16", "limit": 101 })).contains("out of range"));
    assert!(err(&ctx, "own_cross_references", json!({})).contains("\"reference\" is required"));
    let v = ok(&ctx, "create_illustration", json!({ "title": "'; DROP TABLE illustration; --", "tags": ["x' OR '1'='1"] }));
    assert_undoable(&dir, &v, "undo.mcp.illustration");
    let c = db(&dir);
    assert_eq!(count(&c, "illustration"), 1, "stored as text, the table is still there");
    let title: String = c.query_row("SELECT title FROM illustration", [], |r| r.get(0)).unwrap();
    assert_eq!(title, "'; DROP TABLE illustration; --");
    assert!(err(&ctx, "verse_list", json!({ "list": "' OR 1=1 --" })).contains("no verse list"));
}

#[test]
fn verse_list_notes_headings_and_smart_lists() {
    let (dir, ctx) = studying("study-lists");
    let list = ok(&ctx, "create_verse_list", json!({ "name": "Grace", "references": "Eph 2:8-9; Rom 3:24; Tit 2:11" }))["created"]["listId"].as_i64().unwrap();
    let v = ok(&ctx, "verse_list", json!({ "list": "grace" }));
    assert_eq!(v["total"], 3);
    let item = v["rows"][1]["itemId"].as_i64().unwrap();
    assert_eq!(v["rows"][1]["passage"]["reference"], "Romans 3:24");

    let n = ok(&ctx, "set_verse_list_note", json!({ "itemId": item, "note": "Justified freely.\nBy grace." }));
    let undo_note = assert_undoable(&dir, &n, "undo.mcp.list-note");
    assert_eq!(undo_entry(&db(&dir), undo_note).1["name"], "Grace");
    let h = ok(&ctx, "add_verse_list_heading", json!({ "list": list, "title": "Paul", "before": 0 }));
    let undo_heading = assert_undoable(&dir, &h, "undo.mcp.list-heading");
    let v = ok(&ctx, "verse_list", json!({ "list": list, "limit": 2 }));
    assert_eq!(v["total"], 4);
    assert_eq!(v["rows"][0]["type"], "heading");
    assert_eq!(v["rows"][0]["title"], "Paul");
    assert_eq!(v["next"], 2);
    let rest = ok(&ctx, "verse_list", json!({ "list": list, "offset": 2 }));
    assert_eq!(rest["rows"][0]["note"], "Justified freely.\nBy grace.");
    assert!(rest["next"].is_null());
    // Each change is its own step in the app's history.
    undo_last(&dir, undo_heading);
    assert_eq!(count(&db(&dir), "collection_heading"), 0);
    undo_last(&dir, undo_note);
    assert_eq!(crate::user::model::get_item(&db(&dir), item).unwrap().note, "");
    assert!(err(&ctx, "set_verse_list_note", json!({ "itemId": 999_999, "note": "x" })).contains("no verse list entry"));
    assert!(err(&ctx, "add_verse_list_heading", json!({ "list": "Nope", "title": "x" })).contains("no verse list"));

    // Smart lists: highlight and tag rules evaluated over the user's data, references only.
    ok(&ctx, "highlight_verses", json!({ "reference": "John 3:16; Rom 8:28", "color": "blue" }));
    let s = ok(&ctx, "create_smart_list", json!({ "name": "Blue", "rule": { "kind": "highlight", "colors": ["blue"] } }));
    let sid = s["created"]["smartListId"].as_i64().unwrap();
    assert_undoable(&dir, &s, "undo.mcp.smart-create");
    let items = ok(&ctx, "verse_list", json!({ "smartList": sid }));
    assert_eq!(items["total"], 2);
    assert_eq!(items["references"][0]["reference"], "John 3:16");
    assert!(err(&ctx, "create_smart_list", json!({ "name": "x", "rule": { "kind": "tag", "tag": " " } })).contains("tag missing"));
    assert!(err(&ctx, "create_smart_list", json!({ "name": "x", "rule": { "kind": "search" } })).contains("must be one of"));
    // A saved search as a smart list runs the edition's search: it needs the content packages.
    let search = crate::user::lists::Rule::Search { search: crate::user::lists::RuleSearch { kind: "bible".into(), query: "Gnade".into(), filters: Default::default() } };
    let saved = crate::user::lists::create_smart(&db(&dir), "Search", &search).unwrap();
    assert!(err(&ctx, "verse_list", json!({ "smartList": saved.id })).contains("content is not available"));
    // An author rule needs the library.
    let author = crate::user::lists::Rule::Author { author: "Faustus Socinus".into() };
    let saved = crate::user::lists::create_smart(&db(&dir), "Socinus", &author).unwrap();
    assert!(err(&ctx, "verse_list", json!({ "smartList": saved.id })).contains("content is not available"));
    assert!(err(&ctx, "verse_list", json!({ "list": list, "smartList": sid })).contains("either"));
}

/// Saved searches are listed with their filters (no SQL, own input only) and paged; running one
/// needs the content packages (`with_content::saved_searches_run_like_the_apps_search`).
#[test]
fn saved_searches_are_listed_and_need_the_library_to_run() {
    let (dir, ctx) = studying("study-searches");
    assert_eq!(ok(&ctx, "saved_searches", json!({}))["total"], 0);
    let save = |name: &str, kind: &str, query: &str, filters: Value| {
        let input = crate::user::searches::SavedSearchInput { name: name.into(), kind: kind.into(), query: query.into(), filters: filters.as_object().unwrap().clone() };
        crate::user::searches::create(&db(&dir), &input).unwrap().search.id
    };
    let love = save("Love", "bible", "love", json!({ "version": "KJV", "scope": { "testament": "NT" } }));
    save("Elohim", "strong", "H430", json!({ "strong": { "testament": "OT", "number": 430 } }));
    save("Grace in the works", "works", "Gnade", json!({ "author": "Faustus Socinus", "lang": "de" }));
    for i in 0..3 {
        save(&format!("Search {i}"), "bible", &format!("word{i}"), json!({}));
    }
    let all = ok(&ctx, "saved_searches", json!({ "limit": 2 }));
    assert_eq!(all["total"], 6);
    assert_eq!(all["searches"].as_array().unwrap().len(), 2);
    assert_eq!(all["next"], 2);
    assert_eq!(all["searches"][0]["name"], "Elohim");
    assert_eq!(all["searches"][0]["runs"], "references");
    assert_eq!(all["searches"][1]["name"], "Grace in the works");
    assert_eq!(all["searches"][1]["runs"], "excerpts");
    assert_eq!(all["searches"][1]["filters"]["author"], "Faustus Socinus");
    let love_row = ok(&ctx, "saved_searches", json!({ "offset": 2, "limit": 1 }));
    assert_eq!(love_row["searches"][0]["id"], love);
    assert_eq!(love_row["searches"][0]["filters"], json!({ "version": "KJV", "scope": true }));
    assert!(err(&ctx, "saved_searches", json!({ "id": love })).contains("content is not available"));
    assert!(err(&ctx, "saved_searches", json!({ "id": 999_999 })).contains("no saved search with id 999999"));
    assert!(err(&ctx, "saved_searches", json!({ "id": "1 OR 1=1" })).contains("must be integer"));
    assert!(err(&ctx, "saved_searches", json!({ "query": "SELECT * FROM saved_search" })).contains("unknown argument"));
    assert!(err(&ctx, "saved_searches", json!({ "limit": 51 })).contains("out of range"));
}

#[test]
fn topic_paths_illustrations_and_the_preaching_log() {
    let (dir, ctx) = studying("study-paths");
    let p = ok(&ctx, "create_topic_path", json!({ "title": "The Son", "intro": "From promise to exaltation.", "lang": "de", "stations": [
        { "reference": "Joh 1,14", "comment": "Das Wort wird Fleisch." },
        { "dossier": "joh-1-1", "question": "Was heißt „Gott“ hier?" },
        { "strong": "G3056", "title": "Logos" }
    ] }));
    let pid = p["created"]["topicPathId"].as_i64().unwrap();
    assert_eq!(p["created"]["stations"], 3);
    assert_undoable(&dir, &p, "undo.mcp.topicpath-create");
    let s = ok(&ctx, "add_topic_path_station", json!({ "path": pid, "station": { "reference": "Phil 2:9-11" }, "position": 1 }));
    assert_undoable(&dir, &s, "undo.mcp.topicpath-station");
    let path = ok(&ctx, "topic_paths", json!({ "id": pid }));
    let kinds: Vec<&str> = path["stations"].as_array().unwrap().iter().map(|s| s["kind"].as_str().unwrap()).collect();
    assert_eq!(kinds, vec!["bible", "bible", "dossier", "entity"]);
    assert_eq!(path["stations"][1]["passage"]["reference"], "Philippians 2:9–11");
    assert_eq!(path["stations"][3]["target"], "word:G3056");
    assert_eq!(ok(&ctx, "topic_paths", json!({}))["paths"][0]["stations"], 4);
    assert!(err(&ctx, "create_topic_path", json!({ "title": "x", "stations": [{ "reference": "John 1:1", "dossier": "joh-1-1" }] })).contains("exactly one"));
    assert!(err(&ctx, "create_topic_path", json!({ "title": "x", "stations": [{ "strong": "love" }] })).contains("Strong"));
    assert!(err(&ctx, "add_topic_path_station", json!({ "path": 999_999, "station": { "reference": "John 1:1" } })).contains("no topic path"));

    let i = ok(&ctx, "create_illustration", json!({ "kind": "story", "title": "The prodigal", "body": "A son comes home.", "tags": ["grace", "home"], "references": "Luke 15:11-32" }));
    assert_undoable(&dir, &i, "undo.mcp.illustration");
    assert_eq!(ok(&ctx, "illustrations", json!({ "tag": "grace" }))["total"], 1);
    assert_eq!(ok(&ctx, "illustrations", json!({ "reference": "Lk 15,20", "lang": "de" }))["items"][0]["title"], "The prodigal");
    assert_eq!(ok(&ctx, "illustrations", json!({ "query": "nothing like it" }))["total"], 0);
    let one = ok(&ctx, "illustrations", json!({ "id": i["created"]["illustrationId"] }));
    assert_eq!(one["passages"][0], "Luke 15:11–32");
    assert!(err(&ctx, "illustrations", json!({ "id": 999_999 })).contains("no illustration"));

    let e = ok(&ctx, "add_preaching_log_entry", json!({ "title": "Swift to hear", "date": "2026-12-06", "place": "Kraków", "references": "Jas 1:19-27" }));
    assert_eq!(e["created"]["date"], "2026-12-06");
    assert_undoable(&dir, &e, "undo.mcp.preaching");
    let log = ok(&ctx, "preaching_log", json!({ "reference": "Jas 1:22" }));
    assert_eq!(log["total"], 1);
    assert_eq!(log["entries"][0]["place"], "Kraków");
    assert_eq!(log["entries"][0]["passages"][0], "James 1:19–27");
    assert_eq!(ok(&ctx, "preaching_log", json!({ "reference": "Gen 1" }))["total"], 0);
    let one = ok(&ctx, "preaching_log", json!({ "id": e["created"]["entryId"] }));
    assert_eq!(one["title"], "Swift to hear");
    assert!(err(&ctx, "add_preaching_log_entry", json!({ "title": "x", "date": "1066-10-14" })).contains("invalid date"));
}

#[test]
fn sermons_quizzes_and_trainer_statistics_are_read_in_pages() {
    let (dir, ctx) = studying("study-sermon");
    let points: Vec<Value> = (1..=60).map(|i| json!({ "text": format!("Point {i}"), "level": i % 2, "references": "Jas 1:19" })).collect();
    let d = ok(&ctx, "create_sermon", json!({ "title": "Hear", "reference": "Jas 1:19-27", "points": points }));
    let id = d["created"]["documentId"].as_i64().unwrap();
    let v = ok(&ctx, "sermon_outline", json!({ "documentId": id }));
    assert_eq!(v["outline"]["items"], 60);
    assert_eq!(v["outline"]["rows"].as_array().unwrap().len(), 50);
    assert_eq!(v["outline"]["next"], 50);
    assert_eq!(v["outline"]["rows"][0]["passages"][0], "James 1:19");
    // A run sheet made in the app.
    {
        let mut c = db(&dir);
        let mut doc = crate::user::model::get_document(&c, id).unwrap().doc;
        doc["runSheet"] = json!({ "start": "10:00", "cues": [
            { "id": "c1", "kind": "song", "title": "Opening hymn", "plannedS": 240 },
            { "id": "c2", "kind": "reading", "title": "James 1", "plannedS": 120, "refs": [{ "canonFrom": 59_001_019, "canonTo": 59_001_027 }] }
        ] });
        crate::user::model::update_document(&mut c, id, "Hear", &doc, &[]).unwrap();
    }
    let v = ok(&ctx, "sermon_outline", json!({ "documentId": id, "part": "runSheet" }));
    assert_eq!(v["runSheet"]["start"], "10:00");
    assert_eq!(v["runSheet"]["plannedMinutes"], 6.0);
    assert_eq!(v["runSheet"]["rows"][1]["passages"][0], "James 1:19–27");
    let note = ok(&ctx, "create_note_document", json!({ "title": "n", "text": "x" }))["created"]["documentId"].clone();
    assert!(err(&ctx, "sermon_outline", json!({ "documentId": note })).contains("not a sermon"));
    assert!(err(&ctx, "sermon_outline", json!({ "documentId": id, "part": "slides" })).contains("must be one of"));

    // Quizzes made in the app.
    assert_eq!(ok(&ctx, "quizzes", json!({}))["total"], 0);
    let questions: Vec<crate::user::quiz::Question> = (0..30)
        .map(|i| crate::user::quiz::Question {
            id: format!("q{i}"),
            kind: crate::user::quiz::Kind::TrueFalse,
            prompt: format!("Statement {i}"),
            options: Vec::new(),
            answer: 0,
            range: Some([43_003_016, 43_003_016]),
            verse: String::new(),
            points: 1,
            note: String::new(),
        })
        .collect();
    let body = crate::user::quiz::Body { version: String::new(), lang: "en".into(), seconds: 30, teams: vec!["A".into()], questions };
    let q = crate::user::quiz::create(&db(&dir), &crate::user::quiz::Input { title: "John 3".into(), body }).unwrap();
    let v = ok(&ctx, "quizzes", json!({ "id": q.id }));
    assert_eq!(v["total"], 30);
    assert_eq!(v["questions"].as_array().unwrap().len(), 20);
    assert_eq!(v["questions"][0]["passage"], "John 3:16");
    assert_eq!(v["next"], 20);
    assert!(err(&ctx, "quizzes", json!({ "id": q.id, "limit": 21 })).contains("out of range"));
    // The generator needs the content packages.
    assert!(err(&ctx, "create_quiz_draft", json!({ "title": "x", "reference": "John 3" })).contains("content is not available"));

    // Trainer statistics.
    let empty = ok(&ctx, "trainer_stats", json!({}));
    assert_eq!(empty["cards"]["total"], 0);
    let spec = crate::user::trainer::DeckSpec::Frequency { testament: "NT".into(), min_total: 50, max_total: None };
    crate::user::trainer::save_deck(&db(&dir), "NT 50+", &spec, None).unwrap();
    let v = ok(&ctx, "trainer_stats", json!({}));
    assert_eq!(v["decks"][0]["name"], "NT 50+");
    assert_eq!(v["decks"][0]["source"]["kind"], "frequency");
}

/// QA 0.5: a page whose rows carry the longest texts the caps allow is cut to fit the result limit
/// (with the cursor at the first step left out) instead of failing as "too large".
#[test]
fn long_notes_shorten_the_page_instead_of_failing() {
    let (dir, ctx) = studying("study-fit");
    let members = (1..=100)
        .map(|v| crate::user::crosslinks::MemberInput { range: [45_001_000 + v, 45_001_000 + v], note: "Gnade und Wahrheit ".repeat(100) })
        .collect();
    let chain = crate::user::crosslinks::create_chain(&db(&dir), &crate::user::crosslinks::ChainInput { title: "Lang".into(), intro: String::new(), members }).unwrap();
    let walk = ok(&ctx, "chain", json!({ "id": chain.id, "limit": 100 }));
    let steps = walk["steps"].as_array().unwrap().len();
    assert!(steps > 0 && steps < 100, "{steps} steps");
    assert_eq!(walk["next"], steps, "the next page starts at the first step left out");
    let rest = ok(&ctx, "chain", json!({ "id": chain.id, "offset": steps, "limit": 100 }));
    assert_eq!(rest["steps"][0]["step"], steps + 1);

    let c = db(&dir);
    for v in 1..=100 {
        let to = [43_001_000 + v, 43_001_000 + v];
        crate::user::crosslinks::create_link(
            &c,
            &crate::user::crosslinks::LinkInput { from: [45_005_008, 45_005_008], to, kind: "theme".into(), label: "L".repeat(150), note: "n".repeat(2_000) },
        )
        .unwrap();
    }
    let at = ok(&ctx, "own_cross_references", json!({ "reference": "Rom 5:8", "limit": 100 }));
    assert_eq!(at["total"], 100);
    assert_eq!(at["truncated"], true);
    assert!(at["links"].as_array().unwrap().len() < 100);
}

#[test]
fn own_cross_references_chains_and_reading_progress() {
    let (dir, ctx) = studying("study-xref");
    let v = ok(&ctx, "create_cross_reference", json!({ "from": "John 3:16", "to": "Rom 5:8", "kind": "parallel", "label": "God's love" }));
    let id = v["crossReference"]["id"].as_i64().unwrap();
    assert_eq!(v["created"], true);
    let undo_link = assert_undoable(&dir, &v, "undo.mcp.crosslink");
    // The same link the other way round is not added twice, and nothing is journaled.
    let again = ok(&ctx, "create_cross_reference", json!({ "from": "Rom 5:8", "to": "John 3:16" }));
    assert_eq!(again["created"], false);
    assert!(again["undoEntry"].is_null());
    let at = ok(&ctx, "own_cross_references", json!({ "reference": "Röm 5", "lang": "de" }));
    assert_eq!(at["total"], 1);
    assert_eq!(at["links"][0]["from"]["reference"], "Johannes 3,16");
    assert!(err(&ctx, "create_cross_reference", json!({ "from": "John 3:16", "to": "John 3:16" })).contains("itself"));
    assert!(err(&ctx, "create_cross_reference", json!({ "from": "John 3:16; Rom 1:1", "to": "Rom 5:8" })).contains("at most 1"));
    let d = ok(&ctx, "delete_cross_reference", json!({ "id": id }));
    let undo_delete = assert_undoable(&dir, &d, "undo.mcp.crosslink-delete");
    assert_eq!(count(&db(&dir), "cross_link"), 0);
    undo_last(&dir, undo_delete);
    assert_eq!(count(&db(&dir), "cross_link"), 1, "undo brings the link back");
    undo_last(&dir, undo_link);
    assert_eq!(count(&db(&dir), "cross_link"), 0);
    assert!(err(&ctx, "delete_cross_reference", json!({ "id": id })).contains("no own cross reference"));

    // A chain made in the app, walked step by step.
    let members = (1..=5).map(|v| crate::user::crosslinks::MemberInput { range: [45_001_000 + v, 45_001_000 + v], note: format!("step {v}") }).collect();
    let chain = crate::user::crosslinks::create_chain(&db(&dir), &crate::user::crosslinks::ChainInput { title: "Romans road".into(), intro: String::new(), members }).unwrap();
    assert_eq!(ok(&ctx, "chain", json!({}))["chains"][0]["passages"], 5);
    let walk = ok(&ctx, "chain", json!({ "id": chain.id, "offset": 2, "limit": 2 }));
    assert_eq!(walk["steps"][0]["step"], 3);
    assert_eq!(walk["steps"][0]["reference"], "Romans 1:3");
    assert_eq!(walk["next"], 4);
    assert_eq!(ok(&ctx, "own_cross_references", json!({ "reference": "Rom 1:4" }))["chains"][0]["step"], 4);

    // Reading progress: mark, read, unmark, undo.
    let m = ok(&ctx, "mark_chapters_read", json!({ "reference": "Gen 1-3; Joh 3", "lang": "de", "edition": "LUT1912" }));
    assert_eq!(m["chapters"], 4);
    let undo_mark = assert_undoable(&dir, &m, "undo.mcp.reading-mark");
    let p = ok(&ctx, "reading_progress", json!({ "book": "Gen" }));
    assert_eq!(p["chaptersRead"], 4);
    assert_eq!(p["of"], 1189);
    assert_eq!(p["oldTestament"], json!({ "read": 3, "of": 929 }));
    assert_eq!(p["newTestament"], json!({ "read": 1, "of": 260 }));
    assert_eq!(p["book"]["read"].as_array().unwrap().len(), 3);
    assert_eq!(p["editions"], json!(["LUT1912"]));
    assert_eq!(ok(&ctx, "reading_progress", json!({ "period": "30days", "edition": "KJV" }))["chaptersRead"], 0);
    let u = ok(&ctx, "unmark_chapters_read", json!({ "reference": "Gen 2" }));
    assert_eq!(u["readingsRemoved"], 1);
    assert_undoable(&dir, &u, "undo.mcp.reading-unmark");
    err(&ctx, "mark_chapters_read", json!({ "reference": "Ps 151" }));
    assert!(err(&ctx, "reading_progress", json!({ "book": "Nobook" })).contains("unknown book"));
    let mut c = db(&dir);
    crate::user::undo::undo_step(&mut c, None).unwrap();
    crate::user::undo::undo_step(&mut c, None).unwrap().filter(|s| s.entry.id == undo_mark).expect("the mark");
    assert_eq!(count(&c, "reading_log"), 0);

    // A ticked reading plan day counts its chapters in the same undo step, as in the app.
    crate::user::plans::start(&c, "bible-year", 20_000).unwrap();
    let v = ok(&ctx, "set_reading_plan_day", json!({ "plan": "bible-year", "day": 1 }));
    assert_eq!(v["chaptersCounted"]["chapters"], 3);
    let undo_day = assert_undoable(&dir, &v, "undo.mcp.plan-mark");
    let rows: Vec<(i64, i64, String)> = db(&dir)
        .prepare("SELECT book, chapter, source FROM reading_log ORDER BY book, chapter")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(rows, vec![(1, 1, "plan".to_string()), (1, 2, "plan".to_string()), (1, 3, "plan".to_string())]);
    let off = ok(&ctx, "set_reading_plan_day", json!({ "plan": "bible-year", "day": 1, "done": false }));
    assert_eq!(off["readingsRemoved"], 3);
    undo_last(&dir, off["undoEntry"].as_i64().unwrap());
    assert_eq!(count(&db(&dir), "reading_log"), 3);
    undo_last(&dir, undo_day);
    assert_eq!(count(&db(&dir), "reading_log"), 0, "one undo step removes the tick and its chapters");
}

/// Chains through MCP: create, rename, add, edit, reorder, remove and delete, each one undo entry
/// through `user::crosslinks` on the sync-captured connection, so the sync sees the change like
/// one made in the app; every input is checked and nothing is written when refused.
#[test]
fn chains_are_changed_through_the_apps_model_and_sync_sees_it() {
    let (dir, ctx) = studying("study-chains");
    db(&dir).execute("UPDATE sync_ctx SET enabled = 1", []).unwrap();
    let captured = |tbl: &str| -> i64 { db(&dir).query_row("SELECT count(*) FROM sync_capture WHERE tbl = ?1", [tbl], |r| r.get(0)).unwrap() };
    let v = ok(&ctx, "create_chain", json!({ "title": "Romans road", "intro": "Four steps.", "passages": [
        { "reference": "Rom 3:23", "note": "All have sinned." }, { "reference": "Rom 6:23" }, { "reference": "Röm 5,8" , "note": "Love." }
    ], "lang": "de" }));
    let undo_create = assert_undoable(&dir, &v, "undo.mcp.chain-create");
    assert_eq!(undo_entry(&db(&dir), undo_create).1["title"], "Romans road");
    let id = v["created"]["chainId"].as_i64().unwrap();
    assert_eq!(v["created"]["passages"], 3);
    let members: Vec<i64> = v["memberIds"].as_array().unwrap().iter().map(|m| m.as_i64().unwrap()).collect();
    assert!(captured("chain") >= 1 && captured("chain_member") >= 3, "the sync capture saw the new chain");
    let walk = ok(&ctx, "chain", json!({ "id": id }));
    assert_eq!(walk["steps"][2]["reference"], "Romans 5:8");
    assert_eq!(walk["steps"][0]["note"], "All have sinned.");

    let r = ok(&ctx, "update_chain", json!({ "id": id, "title": "The Romans road" }));
    assert_undoable(&dir, &r, "undo.mcp.chain-edit");
    let k = crate::user::crosslinks::get_chain(&db(&dir), id).unwrap();
    assert_eq!((k.title.as_str(), k.intro.as_str()), ("The Romans road", "Four steps."), "the introduction stays");
    let a = ok(&ctx, "add_chain_passage", json!({ "chain": id, "reference": "Rom 10:9-10", "note": "Confess.", "position": 1 }));
    let undo_add = assert_undoable(&dir, &a, "undo.mcp.chain-add");
    assert_eq!(undo_entry(&db(&dir), undo_add).1["anchor"]["canonFrom"], 45_010_009);
    assert_eq!(a["added"]["step"], 2);
    let added = a["added"]["memberId"].as_i64().unwrap();
    let e = ok(&ctx, "update_chain_passage", json!({ "memberId": added, "note": "Confess and believe." }));
    assert_undoable(&dir, &e, "undo.mcp.chain-step");
    assert_eq!(crate::user::crosslinks::get_chain(&db(&dir), id).unwrap().members[1].note, "Confess and believe.");
    assert_eq!(crate::user::crosslinks::get_chain(&db(&dir), id).unwrap().members[1].range, [45_010_009, 45_010_010], "the passage stays");
    let order = vec![members[2], members[0], added, members[1]];
    let o = ok(&ctx, "reorder_chain", json!({ "chain": id, "memberIds": order }));
    let undo_order = assert_undoable(&dir, &o, "undo.mcp.chain-reorder");
    assert_eq!(o["memberIds"], json!(order));
    assert!(err(&ctx, "reorder_chain", json!({ "chain": id, "memberIds": [members[0]] })).contains("every passage"));
    let rm = ok(&ctx, "remove_chain_passage", json!({ "memberId": members[1] }));
    assert_undoable(&dir, &rm, "undo.mcp.chain-remove");
    assert_eq!(rm["removed"]["reference"], "Romans 6:23");
    assert_eq!(rm["updated"]["passages"], 3);
    // Undo in the app: the step comes back, then the old order.
    let mut c = db(&dir);
    crate::user::undo::undo_step(&mut c, None).unwrap().expect("undo remove");
    crate::user::undo::undo_step(&mut c, None).unwrap().filter(|s| s.entry.id == undo_order).expect("undo reorder");
    let back: Vec<i64> = crate::user::crosslinks::get_chain(&c, id).unwrap().members.iter().map(|m| m.id).collect();
    assert_eq!(back, vec![members[0], added, members[1], members[2]]);

    // Refused input writes nothing.
    let before = count(&db(&dir), "undo_action");
    assert!(err(&ctx, "update_chain", json!({ "id": id })).contains("give"));
    assert!(err(&ctx, "update_chain", json!({ "id": 999_999, "title": "x" })).contains("no chain with id 999999"));
    assert!(err(&ctx, "add_chain_passage", json!({ "chain": id, "reference": "John 3:16; Rom 1:1" })).contains("at most 1"));
    assert!(err(&ctx, "add_chain_passage", json!({ "chain": id, "reference": "Xyz 9" })).len() > 3);
    assert!(err(&ctx, "update_chain_passage", json!({ "memberId": 999_999, "note": "x" })).contains("no chain step"));
    assert!(err(&ctx, "remove_chain_passage", json!({ "memberId": "1 OR 1=1" })).contains("must be integer"));
    assert!(err(&ctx, "create_chain", json!({ "title": " " })).contains("title"));
    assert!(err(&ctx, "create_chain", json!({ "title": "x", "passages": [{ "reference": "John 1:1", "sql": "1" }] })).contains("unknown argument \"passages[0].sql\""));
    let many: Vec<Value> = (0..=50).map(|_| json!({ "reference": "John 1:1" })).collect();
    assert!(err(&ctx, "create_chain", json!({ "title": "x", "passages": many })).contains("passages"));
    assert!(err(&ctx, "reorder_chain", json!({ "chain": id, "memberIds": (1..=301).collect::<Vec<i64>>() })).contains("memberIds"));
    assert_eq!(count(&db(&dir), "undo_action"), before, "nothing journaled");

    let d = ok(&ctx, "delete_chain", json!({ "id": id }));
    let undo_delete = assert_undoable(&dir, &d, "undo.mcp.chain-delete");
    assert_eq!(count(&db(&dir), "chain"), 0);
    assert_eq!(count(&db(&dir), "chain_member"), 0);
    undo_last(&dir, undo_delete);
    assert_eq!(crate::user::crosslinks::get_chain(&db(&dir), id).unwrap().members.len(), 4, "undo brings the chain back with its steps");
    assert!(super::write::annotations("delete_chain").1 && super::write::annotations("remove_chain_passage").1 && !super::write::annotations("add_chain_passage").1);
}

/// Memory verses: listed with their state (references only), a review recorded with the app's SM-2
/// schedule (`memory::review`, the port of `sm2.ts`) as one undo entry, removal undoable.
#[test]
fn memory_verses_are_practised_and_removed() {
    let (dir, ctx) = studying("study-memory");
    let a = ok(&ctx, "add_memory_verse", json!({ "reference": "John 3:16", "edition": "KJV", "deck": "Gospel" }))["memoryVerseId"].as_i64().unwrap();
    let b = ok(&ctx, "add_memory_verse", json!({ "reference": "Rom 8:28", "edition": "KJV" }))["memoryVerseId"].as_i64().unwrap();
    let list = ok(&ctx, "memory_verses", json!({}));
    assert_eq!(list["total"], 2);
    assert_eq!(list["new"], 2);
    assert_eq!(list["dueToday"], 2);
    assert_eq!(list["verses"][0]["status"], "new");
    assert!(list["verses"][0].get("text").is_none(), "no verse text");
    assert_eq!(ok(&ctx, "memory_verses", json!({ "deck": "Gospel" }))["verses"][0]["reference"], "John 3:16");

    let today = super::write::local_day();
    let r = ok(&ctx, "review_memory_verse", json!({ "id": a, "grade": "good" }));
    let undo_review = assert_undoable(&dir, &r, "undo.mcp.memory-review");
    assert_eq!(undo_entry(&db(&dir), undo_review).1["anchor"]["version"], "KJV");
    let v = crate::user::memory::get(&db(&dir), a).unwrap();
    assert_eq!((v.interval, v.reps, v.due_day, v.last_day, v.last_grade), (1, 1, today + 1, Some(today), Some(2)), "SM-2 as in the panel");
    assert_eq!(r["reviewed"]["status"], "learning");
    assert_eq!(ok(&ctx, "memory_verses", json!({ "due": true }))["total"], 1, "only the new verse is still to practise today");
    let again = ok(&ctx, "review_memory_verse", json!({ "id": a, "grade": "again" }));
    assert_eq!(again["reviewed"]["lapses"], 1);
    undo_last(&dir, again["undoEntry"].as_i64().unwrap());
    undo_last(&dir, undo_review);
    let v = crate::user::memory::get(&db(&dir), a).unwrap();
    assert!(v.last_day.is_none() && v.reps == 0, "undo makes it new again");

    let before = count(&db(&dir), "undo_action");
    assert!(err(&ctx, "review_memory_verse", json!({ "id": a, "grade": "perfect" })).contains("must be one of"));
    assert!(err(&ctx, "review_memory_verse", json!({ "id": 999_999, "grade": "good" })).contains("no memory verse with id 999999"));
    assert!(err(&ctx, "remove_memory_verses", json!({ "ids": [] })).contains("ids"));
    assert!(err(&ctx, "remove_memory_verses", json!({ "ids": (1..=101).collect::<Vec<i64>>() })).contains("ids"));
    assert!(err(&ctx, "remove_memory_verses", json!({ "ids": [999_999] })).contains("none of these ids"));
    assert!(err(&ctx, "memory_verses", json!({ "deck": "x".repeat(81) })).contains("at most 80"));
    assert_eq!(count(&db(&dir), "undo_action"), before, "nothing journaled");

    let rm = ok(&ctx, "remove_memory_verses", json!({ "ids": [a, b, 999_999] }));
    let undo_rm = assert_undoable(&dir, &rm, "undo.mcp.memory-remove");
    assert_eq!(rm["removed"], 2);
    assert_eq!(rm["unknownIds"], json!([999_999]));
    assert_eq!(count(&db(&dir), "memory_verse"), 0);
    undo_last(&dir, undo_rm);
    assert_eq!(count(&db(&dir), "memory_verse"), 2);
    assert!(super::write::annotations("remove_memory_verses").1 && !super::write::annotations("review_memory_verse").1);
}

/// Run sheet cues: added, changed, moved and removed in the sermon document through
/// `model::update_document` (checked again by `user::structured`), one undo entry each.
#[test]
fn run_sheet_cues_are_added_changed_and_removed() {
    let (dir, ctx) = studying("study-runsheet");
    let d = ok(&ctx, "create_sermon", json!({ "title": "Hear", "reference": "Jas 1:19-27", "points": [{ "text": "Swift to hear" }] }));
    let id = d["created"]["documentId"].as_i64().unwrap();
    let sheet = |dir: &Path| crate::user::model::get_document(&db(dir), id).unwrap().doc["runSheet"].clone();
    assert!(sheet(&dir).is_null(), "no run sheet yet");

    let song = ok(&ctx, "add_run_sheet_cue", json!({ "documentId": id, "kind": "song", "title": "Opening hymn", "notes": "No. 12, verses 1–3" }));
    let undo_song = assert_undoable(&dir, &song, "undo.mcp.cue-add");
    assert_eq!(undo_entry(&db(&dir), undo_song).1["title"], "Hear");
    assert_eq!(song["created"]["plannedSeconds"], 240, "default length of a song");
    assert_eq!(song["created"]["fixed"], false);
    let reading = ok(&ctx, "add_run_sheet_cue", json!({ "documentId": id, "kind": "reading", "title": "James 1", "plannedSeconds": 150, "references": "Jas 1:19-27", "position": 0 }));
    assert_eq!(reading["created"]["position"], 0);
    assert_eq!(reading["created"]["fixed"], true);
    let s = sheet(&dir);
    assert_eq!(s["cues"][0]["refs"][0], json!({ "canonFrom": 59_001_019, "canonTo": 59_001_027 }));
    assert_eq!(s["cues"][1]["title"], "Opening hymn");
    let read = ok(&ctx, "sermon_outline", json!({ "documentId": id, "part": "runSheet" }));
    assert_eq!(read["runSheet"]["cues"], 2);
    let song_id = song["created"]["cueId"].as_str().unwrap().to_string();
    assert_eq!(read["runSheet"]["rows"][1]["cueId"], song_id);

    let e = ok(&ctx, "update_run_sheet_cue", json!({ "documentId": id, "cueId": song_id, "title": "Hymn", "plannedSeconds": 180, "position": 0 }));
    let undo_edit = assert_undoable(&dir, &e, "undo.mcp.cue-edit");
    let s = sheet(&dir);
    assert_eq!((s["cues"][0]["title"].as_str(), s["cues"][0]["plannedS"].as_i64(), s["cues"][0]["fixed"].as_bool()), (Some("Hymn"), Some(180), Some(true)));
    assert_eq!(s["cues"][0]["notes"], "No. 12, verses 1–3", "fields not given stay");
    undo_last(&dir, undo_edit);
    assert_eq!(sheet(&dir)["cues"][1]["title"], "Opening hymn", "undo brings the old cue back");

    let note = ok(&ctx, "create_note_document", json!({ "title": "n", "text": "x" }))["created"]["documentId"].as_i64().unwrap();
    let before = count(&db(&dir), "undo_action");
    assert!(err(&ctx, "update_run_sheet_cue", json!({ "documentId": id, "cueId": song_id })).contains("give at least one"));
    assert!(err(&ctx, "update_run_sheet_cue", json!({ "documentId": id, "cueId": "nope", "title": "x" })).contains("no cue"));
    assert!(err(&ctx, "add_run_sheet_cue", json!({ "documentId": id, "kind": "dance", "title": "x" })).contains("must be one of"));
    assert!(err(&ctx, "add_run_sheet_cue", json!({ "documentId": id, "kind": "song", "title": "x", "plannedSeconds": 4 * 3600 + 1 })).contains("out of range"));
    assert!(err(&ctx, "add_run_sheet_cue", json!({ "documentId": id, "kind": "song", "title": "x", "script": "<x>" })).contains("unknown argument"));
    let many = (1..=13).map(|c| format!("Ps {c}")).collect::<Vec<_>>().join("; ");
    assert!(err(&ctx, "add_run_sheet_cue", json!({ "documentId": id, "kind": "reading", "title": "x", "references": many })).contains("at most 12"));
    assert!(err(&ctx, "add_run_sheet_cue", json!({ "documentId": note, "kind": "song", "title": "x" })).contains("not a sermon"));
    assert!(err(&ctx, "remove_run_sheet_cue", json!({ "documentId": 999_999, "cueId": "x" })).contains("no document"));
    assert_eq!(count(&db(&dir), "undo_action"), before, "nothing journaled");

    let r = ok(&ctx, "remove_run_sheet_cue", json!({ "documentId": id, "cueId": song_id }));
    let undo_rm = assert_undoable(&dir, &r, "undo.mcp.cue-remove");
    assert_eq!(r["cues"], 1);
    undo_last(&dir, undo_rm);
    assert_eq!(sheet(&dir)["cues"].as_array().unwrap().len(), 2);
    assert!(super::write::annotations("remove_run_sheet_cue").1);
}

/// A ticked day of a custom plan counts its chapters like a bundled plan's: the days come from the
/// stored spec through the port of the UI's generator, in the same undo step as the tick.
#[test]
fn custom_plan_days_count_their_chapters() {
    let (dir, ctx) = studying("study-custom-plan");
    let spec = crate::user::custom_plans::PlanSpec {
        v: 1,
        scope: crate::user::custom_plans::PlanScope::Books { books: vec![45] },
        pace: crate::user::custom_plans::PlanPace::Chapters { per_day: 2 },
        weekdays: 127,
        start_day: 20_822,
        split_long: false,
        keep: None,
    };
    let plan = crate::user::custom_plans::create(&db(&dir), "Romans", &spec, true).unwrap();
    // Day 2 of the generated days (whole chapters, balanced by verse count).
    let day2 = &crate::user::custom_plans::generate_days(&spec)[1];
    let expected: Vec<(i64, i64, String)> = day2.readings.iter().flat_map(|r| (r[0] / 1000 % 1000..=r[1] / 1000 % 1000).map(|c| (45, c, "plan".to_string()))).collect();
    assert!(!expected.is_empty() && day2.readings.iter().all(|r| r[0] % 1000 == 0 && r[1] % 1000 == 999));
    let v = ok(&ctx, "set_reading_plan_day", json!({ "plan": plan.id, "day": 2 }));
    assert_eq!(v["chaptersCounted"]["chapters"], expected.len());
    let undo_day = assert_undoable(&dir, &v, "undo.mcp.plan-mark");
    let rows: Vec<(i64, i64, String)> = db(&dir)
        .prepare("SELECT book, chapter, source FROM reading_log ORDER BY chapter")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(rows, expected);
    let off = ok(&ctx, "set_reading_plan_day", json!({ "plan": plan.id, "day": 2, "done": false }));
    assert_eq!(off["readingsRemoved"], expected.len());
    undo_last(&dir, off["undoEntry"].as_i64().unwrap());
    undo_last(&dir, undo_day);
    assert_eq!(count(&db(&dir), "reading_log"), 0, "one undo step removes the tick and its chapters");
    // A spec this version cannot read: the tick is stored, the chapters wait for the app.
    db(&dir).execute("UPDATE custom_plan SET spec_json = '{\"v\":9}' WHERE id = ?1", [&plan.id]).unwrap();
    let v = ok(&ctx, "set_reading_plan_day", json!({ "plan": plan.id, "day": 3 }));
    assert!(v["note"].as_str().unwrap().contains("ticked in the app"));
    assert_eq!(count(&db(&dir), "reading_log"), 0);
}

#[cfg(has_material)]
mod with_content {
    use super::*;
    use crate::content::ContentStore;

    fn store() -> Option<Arc<ContentStore>> {
        let dir = crate::content::locate_content_dir(None)?;
        let s = Arc::new(ContentStore::open(&dir).ok()?);
        crate::guard::attach_content(s.clone());
        Some(s)
    }

    fn enabled(name: &str) -> Option<Context> {
        let store = store()?;
        let dir = tmpdir(name);
        settings::save(&dir, &McpSettings { enabled: true, user_data: false }).unwrap();
        Some(Context::new(Some(store), String::new(), Some(dir)))
    }

    fn run(ctx: &Context, name: &str, args: Value) -> Value {
        let text = tools::call(ctx, name, args.as_object().unwrap()).unwrap_or_else(|e| panic!("{name} {args}: {}", e.0));
        assert!(text.chars().count() <= tools::MAX_OUTPUT_CHARS);
        serde_json::from_str(&text).unwrap()
    }

    #[test]
    fn bible_tools() {
        let Some(ctx) = enabled("bible") else { return };
        let v = run(&ctx, "bible_passage", json!({ "reference": "Joh 3,16", "lang": "de" }));
        assert_eq!(v["edition"], "LUT1912");
        assert!(v["verses"][0]["text"].as_str().unwrap().starts_with("Also hat Gott die Welt geliebt"));
        assert_eq!(v["citation"].as_str().unwrap(), "Johannes 3,16 (LUT1912, Luther 1912)".replace("Luther 1912", v["editionTitle"].as_str().unwrap()));
        assert!(v["link"].as_str().unwrap().starts_with("socinusstudio://ref/John.3.16"));

        let v = run(&ctx, "bible_passage", json!({ "reference": "J 3,16", "lang": "pl" }));
        assert_eq!(v["edition"], "PLBG");
        assert!(!v["verses"][0]["text"].as_str().unwrap().is_empty());

        // Three chapters are fine, four are not.
        let v = run(&ctx, "bible_passage", json!({ "reference": "Ps 117-119", "edition": "KJV" }));
        assert!(v["verses"].as_array().unwrap().len() > 170);
        assert!(tools::call(&ctx, "bible_passage", json!({ "reference": "Gen 1-4" }).as_object().unwrap()).is_err());

        let v = run(&ctx, "compare_editions", json!({ "reference": "John 1:1", "editions": ["KJV", "LUT1912", "M_LXXE"] }));
        assert_eq!(v["editions"][0]["verses"][0]["text"].as_str().unwrap(), "In the beginning was the Word, and the Word was with God, and the Word was God.");
        let v = run(&ctx, "bible_search", json!({ "query": "\"only begotten\"", "edition": "KJV" }));
        assert!(v["total"].as_i64().unwrap() >= 5);
        let v = run(&ctx, "list_editions", json!({}));
        assert!(v["editions"].as_array().unwrap().iter().any(|e| e["code"] == "RNT1630" && e["protected"] == false));
        let v = run(&ctx, "cross_references", json!({ "reference": "John 3:16" }));
        assert!(!v["crossReferences"].as_array().unwrap().is_empty());
    }

    #[test]
    fn word_tools() {
        let Some(ctx) = enabled("words") else { return };
        let v = run(&ctx, "lexicon_entry", json!({ "strong": "G26", "lang": "pl" }));
        assert_eq!(v["strong"], "G26");
        assert!(v["gloss"].is_string());
        let v = run(&ctx, "word_study", json!({ "strong": "G26", "lang": "en" }));
        assert!(v["occurrences"].as_i64().unwrap() > 100);
        let v = run(&ctx, "word_study", json!({ "lemma": "agape" }));
        assert!(v["strong"].as_str().unwrap().starts_with('G'));
        let v = run(&ctx, "original_text", json!({ "reference": "John 1:1", "lang": "de" }));
        let words = v["words"].as_array().unwrap();
        assert!(words.iter().any(|w| w["strong"] == "G3056"), "logos in John 1:1");
        assert!(words[0]["gloss"].is_string());
    }

    #[test]
    fn work_tools_return_short_cited_excerpts() {
        let Some(ctx) = enabled("works") else { return };
        let v = run(&ctx, "search_works", json!({ "query": "Rechtfertigung", "lang": "de" }));
        let hits = v["hits"].as_array().unwrap();
        assert!(!hits.is_empty() && hits.len() <= 8);
        for h in hits {
            assert!(h["excerpt"].as_str().unwrap().chars().count() <= tools::EXCERPT_CHARS);
            assert!(h["citation"]["text"].as_str().unwrap().len() > 5);
            assert!(h["citation"]["link"].as_str().unwrap().starts_with("socinusstudio://work/"));
        }
        let c = &hits[0]["citation"];
        let q = run(&ctx, "get_quote", json!({ "work": c["workId"], "section": c["sectionId"], "block": c["block"], "following": 5 }));
        assert!(q["text"].as_str().unwrap().chars().count() <= crate::commands::share::SHARE_WORK_MAX_CHARS + 2);
        assert_eq!(q["citation"]["block"], c["block"]);

        let v = run(&ctx, "socinians_on_verse", json!({ "reference": "John 1:1", "lang": "en" }));
        assert!(v["total"].as_u64().unwrap() > 5);
        assert!(v["passages"].as_array().unwrap().len() <= tools::MAX_EXCERPTS);
        let v = run(&ctx, "passage_guide", json!({ "reference": "John 1:1-3", "lang": "de" }));
        assert!(v["dossiers"].as_array().unwrap().iter().any(|d| d["id"] == "joh-1-1"));
        let v = run(&ctx, "dispute_dossier", json!({ "id": "joh-1-1", "lang": "en" }));
        assert_eq!(v["dossier"]["reference"], "John 1:1");
        let v = run(&ctx, "dispute_dossier", json!({}));
        assert_eq!(v["dossiers"].as_array().unwrap().len(), crate::commands::context::dossier_count());
        let v = run(&ctx, "catechism_on_verse", json!({ "reference": "John 1:1", "lang": "de" }));
        assert!(v["total"].as_u64().is_some());
        let v = run(&ctx, "list_works", json!({ "lang": "de" }));
        assert!(v["total"].as_u64().unwrap() > 20);
        let v = run(&ctx, "list_authors", json!({}));
        assert!(v["authors"].as_array().unwrap().len() > 3);
        let v = run(&ctx, "meaning_search", json!({ "query": "Der Sohn empfängt alles vom Vater", "lang": "de", "limit": 5 }));
        assert!(!v["verses"].as_array().unwrap().is_empty());
        let v = run(&ctx, "cited_answer", json!({ "question": "Ist Christus der höchste Gott?", "lang": "de" }));
        for e in v["excerpts"].as_array().unwrap() {
            assert!(e["excerpt"].as_str().unwrap().chars().count() <= tools::EXCERPT_CHARS);
        }
        assert!(v["scopeWorks"].is_null(), "the whole library by default");
        // "Ask this work": the same bounds, excerpts of that work only.
        let work = v["excerpts"][0]["citation"]["workId"].as_i64().expect("an excerpt");
        let w = run(&ctx, "cited_answer", json!({ "question": "Ist Christus der höchste Gott?", "lang": "de", "scope": { "kind": "work", "workId": work } }));
        assert_eq!(w["scopeWorks"], 1);
        let excerpts = w["excerpts"].as_array().unwrap();
        assert!(!excerpts.is_empty() && excerpts.len() <= crate::commands::semantic::ANSWER_EXCERPTS);
        for e in excerpts {
            assert_eq!(e["citation"]["workId"].as_i64(), Some(work));
            assert!(e["excerpt"].as_str().unwrap().chars().count() <= tools::EXCERPT_CHARS);
        }
        for bad in [
            json!({ "kind": "work", "workId": 999_999_999 }),
            json!({ "kind": "works", "workIds": [] }),
            json!({ "kind": "years", "from": 1700, "to": 1600 }),
            json!({ "kind": "author", "author": "No Such Author" }),
            json!({ "kind": "everything" }),
            json!("all"),
        ] {
            let e = tools::call(&ctx, "cited_answer", &args(json!({ "question": "Ist Christus Gott?", "scope": bad }))).expect_err("refused");
            assert!(!e.0.is_empty());
        }
    }

    /// The Racovian NT 1630 is free through MCP like LUT1912 (ADR 0010): whole chapters, several
    /// chapters, never paused. Work quotes still are: the hourly export budget
    /// (`throttle::EXPORT_WINDOWS`) runs out and the AI client gets the pause message.
    #[test]
    fn rnt_is_free_and_work_quotes_are_rate_limited_through_mcp() {
        let Some(ctx) = enabled("rnt") else { return };
        let v = run(&ctx, "bible_passage", json!({ "reference": "Joh 1", "edition": "RNT1630", "lang": "de" }));
        assert!(v["verses"].as_array().unwrap().len() >= 40, "the whole chapter");
        assert_eq!(v["truncated"], false);
        assert_eq!(v["protected"], false);
        let v = run(&ctx, "bible_passage", json!({ "reference": "Joh 1-2", "edition": "RNT1630" }));
        assert!(v["verses"].as_array().unwrap().len() > 60);
        let budget = crate::guard::throttle::EXPORT_WINDOWS[0].limit as usize;
        for _ in 0..=budget {
            run(&ctx, "bible_passage", json!({ "reference": "Joh 1", "edition": "RNT1630" }));
        }

        let hit = run(&ctx, "search_works", json!({ "query": "Rechtfertigung", "lang": "de" }))["hits"][0]["citation"].clone();
        let quote = json!({ "work": hit["workId"], "section": hit["sectionId"], "block": hit["block"], "following": 5 });
        let mut paused = None;
        for _ in 0..=budget {
            if let Err(e) = tools::call(&ctx, "get_quote", quote.as_object().unwrap()) {
                paused = Some(e.0);
                break;
            }
        }
        let msg = paused.expect("export pause reached");
        assert!(msg.starts_with("Export pause"), "{msg}");
    }

    /// Paging through work excerpts ends in a pause: the export budget (every excerpt handed to
    /// the AI client) or the read throttle, whichever runs out first.
    #[test]
    fn work_excerpts_are_rate_limited() {
        let Some(ctx) = enabled("throttle") else { return };
        let mut paused = None;
        for _ in 0..400 {
            match tools::call(&ctx, "socinians_on_verse", json!({ "reference": "John 1:1" }).as_object().unwrap()) {
                Ok(_) => {}
                Err(e) => {
                    paused = Some(e.0);
                    break;
                }
            }
        }
        let msg = paused.expect("pause reached");
        assert!(msg.starts_with("Export pause") || msg.starts_with("Reading pause"), "{msg}");
    }

    /// Protected excerpts (work excerpts, catechism questions, echoes) count on the export budget
    /// like quotes: the read throttle alone let a script page out works through search excerpts.
    /// Bible search hits are free (RNT1630 too, ADR 0010).
    #[test]
    fn protected_excerpts_are_charged_as_exports() {
        let Some(ctx) = enabled("excerpt-export") else { return };
        let charged = |name: &str, args: Value| {
            let before = crate::guard::export_units_recorded();
            run(&ctx, name, args);
            crate::guard::export_units_recorded() - before
        };
        assert_eq!(charged("bible_search", json!({ "query": "Christus", "edition": "RNT1630" })), 0, "the RNT is free (ADR 0010)");
        assert_eq!(charged("bible_search", json!({ "query": "only begotten", "edition": "KJV" })), 0, "free editions cost nothing");
        assert!(charged("search_works", json!({ "query": "Rechtfertigung", "lang": "de" })) > 0, "work excerpts");
        assert!(charged("socinians_on_verse", json!({ "reference": "John 1:1", "lang": "en" })) > 0, "passages on a verse");
        assert!(charged("passage_guide", json!({ "reference": "John 1:1-3", "lang": "de" })) > 0, "passages in the guide");
        assert!(charged("cited_answer", json!({ "question": "Ist Christus der höchste Gott?", "lang": "de" })) > 0, "cited excerpts");
        assert!(charged("library_echoes", json!({ "text": "Christus ist nicht von Natur Gott, sondern ein wahrer Mensch.", "lang": "de", "limit": 3 })) > 0, "echoes");

        // Once the hourly export budget is used up (by quotes, shares or excerpts alike), protected
        // excerpts stop; Bible search keeps working, the RNT too.
        let budget = crate::guard::throttle::EXPORT_WINDOWS[0].limit;
        let left = budget - crate::guard::export_units_recorded();
        crate::guard::check_export_chars(left as usize * crate::guard::EXPORT_UNIT_CHARS).unwrap();
        let msg = tools::call(&ctx, "search_works", json!({ "query": "Rechtfertigung", "lang": "de" }).as_object().unwrap()).unwrap_err().0;
        assert!(msg.starts_with("Export pause"), "{msg}");
        run(&ctx, "bible_search", json!({ "query": "only begotten", "edition": "KJV" }));
        run(&ctx, "bible_search", json!({ "query": "Christus", "edition": "RNT1630" }));
    }

    #[tokio::test]
    async fn round_trip_with_content() {
        let Some(ctx) = enabled("roundtrip-content") else { return };
        let responses = exchange(
            Arc::new(ctx),
            vec![
                initialize(1),
                initialized(),
                call(2, "bible_passage", json!({ "reference": "John 3:16", "edition": "KJV" })),
                json!({ "jsonrpc": "2.0", "id": 3, "method": "resources/read", "params": { "uri": "socinusstudio://catalogue/editions" } }),
            ],
        )
        .await;
        let (is_error, text) = tool_text(&responses[1]);
        assert!(!is_error, "{text}");
        let v: Value = serde_json::from_str(&text).unwrap();
        assert!(v["verses"][0]["text"].as_str().unwrap().starts_with("For God so loved the world"));
        assert!(responses[2]["result"]["contents"][0]["text"].as_str().unwrap().contains("RNT1630"));
    }

    fn acting_with_content(name: &str) -> Option<(PathBuf, Context)> {
        let store = store()?;
        let dir = tmpdir(name);
        crate::user::open_db(&dir.join("user.db")).unwrap();
        settings::save(&dir, &McpSettings { enabled: true, user_data: false }).unwrap();
        settings::save_access(&dir, &McpAccess { write: true, control: true }).unwrap();
        let ctx = Context::new(Some(store), String::new(), Some(dir.clone())).with_home(tmpdir(&format!("{name}-home")));
        Some((dir, ctx))
    }

    /// The export ran, or the shared export budget is used up by other tests (also the guard at work).
    fn exported(ctx: &Context, a: Value) -> Option<Value> {
        match tools::call(ctx, "export_pdf", a.as_object().unwrap()) {
            Ok(t) => Some(serde_json::from_str(&t).unwrap()),
            Err(e) if e.0.starts_with("Export pause") => None,
            Err(e) => panic!("export_pdf {a}: {}", e.0),
        }
    }

    #[test]
    fn export_pdf_writes_inside_home_and_counts_protected_text() {
        let Some((_dir, ctx)) = acting_with_content("export") else { return };
        let home = ctx.home.clone().unwrap().canonicalize().unwrap();
        if let Some(v) = exported(&ctx, json!({ "reference": "Joh 3,16-21", "lang": "de" })) {
            let path = PathBuf::from(v["path"].as_str().unwrap());
            assert!(path.starts_with(home.join("Documents").join("Socinus Studio")), "{path:?}");
            assert!(std::fs::read(&path).unwrap().starts_with(b"%PDF"));
            assert!(v["pages"].as_u64().unwrap() >= 1);
            // Never over an existing file.
            let again = exported(&ctx, json!({ "reference": "Joh 3,16-21", "lang": "de" })).unwrap();
            assert_ne!(again["path"], v["path"]);
        }
        let outside = std::env::temp_dir().join("out.pdf");
        assert!(tools::call(&ctx, "export_pdf", json!({ "reference": "John 3", "path": outside }).as_object().unwrap()).unwrap_err().0.contains("home folder"));
        assert!(tools::call(&ctx, "export_pdf", json!({ "reference": "John 3", "path": "~/../x.pdf" }).as_object().unwrap()).unwrap_err().0.contains(".."));
        assert!(tools::call(&ctx, "export_pdf", json!({ "reference": "Gen 1-41" }).as_object().unwrap()).unwrap_err().0.contains("40 chapters"));
        // The Racovian NT is free (ADR 0010): the Sermon on the Mount (111 verses) goes out uncut,
        // no export-rule note (it used to be 12 verses per chapter).
        if let Some(v) = exported(&ctx, json!({ "reference": "Mt 5-7", "editions": ["RNT1630"], "path": "~/rnt" })) {
            assert_eq!(v["truncated"], false, "{v}");
            assert_eq!(v["limited"], false, "{v}");
            assert!(v.get("note").is_none(), "{v}");
        }
        // A note document as PDF.
        let d = run(&ctx, "create_note_document", json!({ "title": "Grace", "text": "# Grace\nIt is free.\n- in Paul" }));
        if let Some(v) = exported(&ctx, json!({ "documentId": d["created"]["documentId"], "path": "~/Desktop/" })) {
            assert_eq!(v["template"], "document");
            assert!(Path::new(v["path"].as_str().unwrap()).ends_with(Path::new("Desktop").join("Grace.pdf")), "{v}");
        }
        // A Bible study as handout (participant's copy) and a sermon outline.
        let study = run(&ctx, "create_study", json!({ "title": "Doers", "reference": "Jas 1:22-25", "edition": "KJV", "questions": [{ "text": "What does James ask?", "answer": "Do it", "section": "observe" }] }));
        if let Some(v) = exported(&ctx, json!({ "documentId": study["created"]["documentId"], "leader": false })) {
            assert_eq!(v["template"], "handout");
        }
        let sermon = run(&ctx, "create_sermon", json!({ "title": "Hear", "reference": "Jas 1:19", "points": [{ "text": "Swift to hear", "references": "Prov 18:13" }] }));
        if let Some(v) = exported(&ctx, json!({ "documentId": sermon["created"]["documentId"] })) {
            assert_eq!(v["template"], "sermon");
        }
    }

    #[test]
    fn slide_decks_take_bible_text_and_highlights_use_real_verses() {
        let Some((dir, ctx)) = acting_with_content("slides") else { return };
        let v = run(&ctx, "create_slide_deck", json!({ "title": "The Shepherd", "reference": "Ps 23", "edition": "KJV", "outline": ["Rest", "Table"] }));
        // Six verses, plus the superscription where the edition counts it as verse 0.
        assert!(matches!(v["created"]["verses"].as_u64(), Some(6 | 7)), "{v}");
        let id = v["created"]["deckId"].as_str().unwrap();
        let deck: Value = serde_json::from_str(&std::fs::read_to_string(dir.join("slides").join(format!("{id}.json"))).unwrap()).unwrap();
        assert_eq!(deck["slides"][0]["kind"], "title");
        assert_eq!(deck["slides"][1]["kind"], "outline");
        let slides = deck["slides"].as_array().unwrap();
        assert!(slides.iter().any(|s| s["kind"] == "verse" && s["text"].as_str().unwrap().starts_with("The LORD is my shepherd")));
        assert!(slides.iter().filter(|s| s["kind"] == "verse").all(|s| s["source"]["version"] == "KJV" && s["protected"] == false));
        // The Racovian NT is free: its verses go into a deck like any other edition's.
        let v = run(&ctx, "create_slide_deck", json!({ "title": "x", "reference": "Mt 5:1-3", "edition": "RNT1630" }));
        assert!(v["created"]["verses"].as_u64().unwrap() >= 3, "{v}");
        // A whole chapter is highlighted from its first to its last verse.
        run(&ctx, "highlight_verses", json!({ "reference": "Ps 23" }));
        let (from, to): (i64, i64) = db(&dir).query_row("SELECT canon_from, canon_to FROM highlight", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert!(from == 19_023_000 || from == 19_023_001, "{from}");
        assert_eq!(to, 19_023_006, "the real last verse, not the open chapter end");
        assert!(tools::call(&ctx, "highlight_verses", json!({ "reference": "Ps 119; Ps 78; Ps 18; Ps 89; Ps 37; Ps 106; Ps 105; Ps 104" }).as_object().unwrap()).unwrap_err().0.contains("500 verses"));
    }

    /// `library_echoes` is `commands::echoes` as the app calls it: the same echoes, and exactly the
    /// same number of excerpts charged to the read throttle; refused input charges nothing.
    #[test]
    fn library_echoes_charge_the_read_throttle_like_the_app() {
        use crate::guard::{read_units_recorded, ReadKind};
        let Some(ctx) = enabled("echoes") else { return };
        let store = ctx.store.clone().unwrap();
        let (work, block): (i64, i64) = store
            .with(crate::content::Db::Library, |c| {
                Ok(c.query_row(
                    "SELECT w.id, b.id FROM block b JOIN section s ON s.id = b.section_id JOIN work w ON w.id = s.work_id
                      WHERE w.lang = 'de' AND w.author IS NOT NULL AND b.type = 'p' AND length(b.json) > 1200 ORDER BY w.id, b.id LIMIT 1",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?)
            })
            .unwrap();
        let all = crate::commands::semantic::AnswerScope::All;
        let before = read_units_recorded(ReadKind::Excerpt);
        let app = crate::commands::echoes::work_echoes_in(&store, work, block, &all, false, 0, 5).unwrap();
        let app_charged = read_units_recorded(ReadKind::Excerpt) - before;
        let before = read_units_recorded(ReadKind::Excerpt);
        let v = run(&ctx, "library_echoes", json!({ "work": work, "block": block, "limit": 5 }));
        let mcp_charged = read_units_recorded(ReadKind::Excerpt) - before;
        let echoes = v["echoes"].as_array().unwrap();
        assert!(!echoes.is_empty());
        assert_eq!(mcp_charged, app_charged, "the same accounting as the app");
        assert_eq!(mcp_charged as usize, echoes.len(), "every excerpt shown is charged once");
        assert_eq!(echoes.iter().map(|e| e["citation"]["block"].as_i64().unwrap()).collect::<Vec<_>>(), app.echoes.iter().map(|e| e.block_id).collect::<Vec<_>>());
        assert!(echoes.iter().all(|e| e["excerpt"].as_str().unwrap().chars().count() <= tools::EXCERPT_CHARS + 4));
        assert_eq!(v["source"]["workId"], work);
        // Past the 30 echoes of a source: nothing, nothing charged. Over 20 per call: refused.
        let before = read_units_recorded(ReadKind::Excerpt);
        let end = run(&ctx, "library_echoes", json!({ "work": work, "block": block, "cursor": crate::commands::echoes::ECHO_MAX_SHOWN }));
        assert!(end["echoes"].as_array().unwrap().is_empty() && end["nextCursor"].is_null());
        assert!(tools::call(&ctx, "library_echoes", &args(json!({ "work": work, "block": block, "limit": 21 }))).is_err());
        assert!(tools::call(&ctx, "library_echoes", &args(json!({ "work": work, "block": i64::MAX }))).is_err());
        assert!(tools::call(&ctx, "library_echoes", &args(json!({ "work": work }))).unwrap_err().0.contains("give"));
        assert!(tools::call(&ctx, "library_echoes", &args(json!({ "text": "Gnade ".repeat(400) }))).is_err());
        assert_eq!(read_units_recorded(ReadKind::Excerpt), before);
        // A text of the user, in a scope.
        let t = run(&ctx, "library_echoes", json!({ "text": "Christus ist nicht von Natur Gott, sondern ein wahrer Mensch, den Gott von den Toten auferweckt hat.", "lang": "de", "limit": 3 }));
        assert!(t["source"].is_null() && t["echoes"].as_array().unwrap().len() <= 3);
    }

    #[test]
    fn quiz_drafts_come_from_the_apps_generator() {
        let Some((dir, ctx)) = acting_with_content("quiz") else { return };
        let v = run(&ctx, "create_quiz_draft", json!({ "title": "John 3", "reference": "John 3", "edition": "KJV", "count": 8, "kinds": ["gap", "trueFalse"] }));
        let id = v["created"]["quizId"].as_i64().unwrap();
        assert_undoable(&dir, &v, "undo.mcp.quiz");
        let q = crate::user::quiz::get(&db(&dir), id).unwrap();
        assert_eq!(q.body.version, "KJV");
        assert!(!q.body.questions.is_empty() && q.body.questions.len() <= 8);
        assert!(q.body.questions.iter().all(|x| matches!(x.kind, crate::user::quiz::Kind::Gap | crate::user::quiz::Kind::TrueFalse)));
        assert!(q.body.questions.iter().all(|x| x.range.is_some_and(|[a, b]| a >= 43_003_000 && b <= 43_003_999)));
        assert!(tools::call(&ctx, "create_quiz_draft", &args(json!({ "title": "x", "reference": "John 3", "edition": "NOPE" }))).unwrap_err().0.contains("unknown edition"));
        assert!(tools::call(&ctx, "create_quiz_draft", &args(json!({ "title": "x", "reference": "John 3", "kinds": ["speaker"] }))).is_err());
        let many = (1..=21).map(|c| format!("Ps {c}")).collect::<Vec<_>>().join("; ");
        assert!(tools::call(&ctx, "create_quiz_draft", &args(json!({ "title": "x", "reference": many }))).unwrap_err().0.contains("at most 20"));
        // Read back in pages.
        settings::save(&dir, &McpSettings { enabled: true, user_data: true }).unwrap();
        let read = run(&ctx, "quizzes", json!({ "id": id }));
        assert_eq!(read["edition"], "KJV");
        assert_eq!(read["total"].as_u64().unwrap() as usize, q.body.questions.len());
    }

    /// A saved Bible or Strong search runs through the app's search functions (references only,
    /// paged); as a smart list it yields the same verses as the app's evaluation (≤ 500, canon
    /// order). A works search returns short excerpts, each charged to the read throttle and the
    /// export budget.
    #[test]
    fn saved_searches_run_like_the_apps_search() {
        use crate::guard::{read_units_recorded, ReadKind};
        let Some(store) = store() else { return };
        let dir = tmpdir("saved-search-content");
        crate::user::open_db(&dir.join("user.db")).unwrap();
        settings::save(&dir, &McpSettings { enabled: true, user_data: true }).unwrap();
        let ctx = Context::new(Some(store.clone()), String::new(), Some(dir.clone()));
        let save = |name: &str, kind: &str, query: &str, filters: Value| {
            let input = crate::user::searches::SavedSearchInput { name: name.into(), kind: kind.into(), query: query.into(), filters: filters.as_object().unwrap().clone() };
            crate::user::searches::create(&db(&dir), &input).unwrap().search.id
        };
        let scope = json!({ "testament": "NT" });
        let love = save("Love", "bible", "love", json!({ "version": "KJV", "scope": scope }));
        let v = run(&ctx, "saved_searches", json!({ "id": love, "limit": 10 }));
        let q = tools::search_query("love");
        let app = crate::commands::search::bible_search(&store, "KJV", &q, &serde_json::from_value(scope.clone()).unwrap(), 0, 10, true).unwrap();
        assert_eq!(v["edition"], "KJV");
        assert_eq!(v["total"], app.total);
        let ids: Vec<i64> = v["references"].as_array().unwrap().iter().map(|r| r["canonId"].as_i64().unwrap()).collect();
        assert_eq!(ids, app.hits.iter().map(|h| h.canon_id).collect::<Vec<_>>());
        assert!(ids.iter().all(|id| *id >= 40_000_000), "the saved scope (NT) applies");
        assert!(v["references"][0].get("text").is_none(), "references only");
        assert_eq!(v["next"], 10);
        let next = run(&ctx, "saved_searches", json!({ "id": love, "offset": 10, "limit": 10 }));
        assert_eq!(next["references"][0]["canonId"], app_page(&store, &q, 10)[0]);

        let elohim = save("Elohim", "strong", "H430", json!({ "version": "KJV" }));
        let e = run(&ctx, "saved_searches", json!({ "id": elohim }));
        assert!(e["total"].as_i64().unwrap() > 1000, "{}", e["total"]);
        assert!(e["references"].as_array().unwrap().iter().all(|r| r["canonId"].as_i64().unwrap() < 40_000_000));

        // The same search as a smart list.
        let rule = crate::user::lists::Rule::Search { search: crate::user::lists::RuleSearch { kind: "bible".into(), query: "love".into(), filters: json!({ "version": "KJV", "scope": scope }).as_object().unwrap().clone() } };
        let smart = crate::user::lists::create_smart(&db(&dir), "Love", &rule).unwrap();
        let l = run(&ctx, "verse_list", json!({ "smartList": smart.id, "limit": 100 }));
        assert_eq!(l["edition"], "KJV");
        assert_eq!(l["total"].as_i64().unwrap(), app.total.min(crate::user::lists::MAX_SMART_ITEMS as i64));
        assert_eq!(l["truncated"], app.total > crate::user::lists::MAX_SMART_ITEMS as i64);
        assert_eq!(l["references"][0]["reference"], crate::mcp::refs::from_canon(app.hits[0].canon_id).label(crate::mcp::refs::Lang::En));
        let grammar = crate::user::lists::Rule::Search { search: crate::user::lists::RuleSearch { kind: "grammar".into(), query: String::new(), filters: Default::default() } };
        let g = crate::user::lists::create_smart(&db(&dir), "Grammar", &grammar).unwrap();
        assert!(tools::call(&ctx, "verse_list", &args(json!({ "smartList": g.id }))).unwrap_err().0.contains("grammar search runs in the app"));

        // A works search: short excerpts, every one charged like in the app's search.
        let works = save("Grace", "works", "Gnade", json!({ "lang": "de" }));
        let (before, exported) = (read_units_recorded(ReadKind::Excerpt), crate::guard::export_units_recorded());
        let w = run(&ctx, "saved_searches", json!({ "id": works, "limit": 8 }));
        let hits = w["hits"].as_array().unwrap();
        assert!(!hits.is_empty() && hits.len() <= 8);
        assert_eq!((read_units_recorded(ReadKind::Excerpt) - before) as usize, hits.len(), "every excerpt is charged");
        assert!(crate::guard::export_units_recorded() > exported, "and counts on the export budget like search_works");
        assert!(hits.iter().all(|h| h["excerpt"].as_str().unwrap().chars().count() <= tools::EXCERPT_CHARS + 2 && h["citation"]["workId"].is_i64()));
        assert!(tools::call(&ctx, "saved_searches", &args(json!({ "id": works, "limit": 51 }))).is_err());
        let gone = save("Old edition", "bible", "x", json!({ "version": "NOPE" }));
        assert!(tools::call(&ctx, "saved_searches", &args(json!({ "id": gone }))).unwrap_err().0.contains("unknown edition"));
    }

    fn app_page(store: &ContentStore, q: &crate::commands::search::SearchQuery, offset: i64) -> Vec<i64> {
        let scope: crate::commands::search::Scope = serde_json::from_value(json!({ "testament": "NT" })).unwrap();
        crate::commands::search::bible_search(store, "KJV", q, &scope, offset, 10, false).unwrap().hits.iter().map(|h| h.canon_id).collect()
    }
}
