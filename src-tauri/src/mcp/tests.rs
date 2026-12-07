//! Protocol round trips over an in-memory pipe, switches, and (with real packages) every tool and
//! the guard limits as seen through MCP.

use std::path::PathBuf;
use std::sync::Arc;

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

use super::settings::{self, McpSettings};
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
        assert!(v["editions"].as_array().unwrap().iter().any(|e| e["code"] == "RNT1630" && e["protected"] == true));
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
    }

    #[test]
    fn protected_rnt_is_limited_and_rate_limited_through_mcp() {
        let Some(ctx) = enabled("rnt") else { return };
        let v = run(&ctx, "bible_passage", json!({ "reference": "Joh 1", "edition": "RNT1630", "lang": "de" }));
        let verses = v["verses"].as_array().unwrap();
        assert!(!verses.is_empty());
        assert!(verses.len() <= crate::commands::share::SHARE_RNT_MAX_VERSES);
        let chars: usize = verses.iter().map(|x| x["text"].as_str().unwrap().chars().count()).sum();
        assert!(chars <= crate::commands::share::SHARE_RNT_MAX_CHARS + 2);
        assert_eq!(v["truncated"], true);
        assert!(tools::call(&ctx, "bible_passage", json!({ "reference": "Joh 1-2", "edition": "RNT1630" }).as_object().unwrap()).is_err());
        // The hourly export budget (`throttle::EXPORT_WINDOWS`) runs out: the AI client gets the pause message.
        let budget = crate::guard::throttle::EXPORT_WINDOWS[0].limit as usize;
        let mut paused = None;
        for _ in 0..=budget {
            if let Err(e) = tools::call(&ctx, "bible_passage", json!({ "reference": "Joh 1", "edition": "RNT1630" }).as_object().unwrap()) {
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
}
