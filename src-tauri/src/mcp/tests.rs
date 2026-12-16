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
        let line = tokio::time::timeout(std::time::Duration::from_secs(60), lines.next_line()).await.expect("response in time").unwrap().expect("a line");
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

    #[test]
    fn work_excerpts_hit_the_read_throttle() {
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
        let msg = paused.expect("read pause reached");
        assert!(msg.starts_with("Reading pause"), "{msg}");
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
}
