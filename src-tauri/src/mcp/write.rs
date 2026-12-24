//! Acting tools of the MCP server: changes to the user's own data, slide decks, PDF exports and
//! control of the running app.
//!
//! # Switches
//! Every tool here needs "Allow AI access" plus one more switch from Settings → AI access
//! (`mcp.json`, read on every call, see [`Gate`]):
//! - **write** tools need "Allow changes to my data" (`allowWrite`);
//! - **control** tools (`open_in_app`, `export_pdf`) need "Allow controlling the app"
//!   (`allowControl`);
//! - the two **helper** tools that list ids for the others (`list_highlight_colors`, `my_lists`)
//!   need "Notes and highlights" or "Allow changes to my data".
//!
//! # Same path as the app
//! Writes call the same `user::*` model functions as the app's commands, inside
//! `user::undo::action` / `action_mut`, on a connection opened with `user::open_db_shared`: the same
//! validation, the same schema triggers, the TEMP triggers of the undo journal (`undo::attach`) and
//! of the sync capture (`sync::db::install`). Each write is one entry in the undo history, labelled
//! `undo.mcp.*` ("AI (MCP): …" in the UI) with the arg `origin: "mcp"`, so the user can undo it in
//! the app (Edit → Undo, History panel). The result names the rows changed and the undo entry.
//!
//! PDF exports call `pdf::data::build` in [`Mode::Export`], which counts protected text with
//! `guard::check_export(ExportKind::Pdf)` exactly like the app's PDF panel (export rule v2, hourly and
//! daily budget shared with the app through `guard.state`). Nothing here bypasses the guard.
//!
//! # Concurrency
//! The app keeps its own connection to `user.db` open. Each call here opens a short-lived second
//! connection (WAL, `synchronous = FULL`, `busy_timeout` 5 s) whose transactions begin
//! `IMMEDIATE`, so the write lock is taken (or waited for) before anything is read or journaled and
//! no write ever fails half-way on a stale snapshot. The app's connection begins `IMMEDIATE` as
//! well. Opening writes nothing (no crash cleanup, no pruning of the timeline: the app does that),
//! so transactions are one tool call long and the connection is closed afterwards. After a write the running app is told through
//! [`super::bridge`], which emits `user-data-changed` and `undo-changed` there.
//!
//! # Limits
//! At most [`MAX_VERSES`] verses per highlight call and [`MAX_ITEMS`] items (passages, ids,
//! questions, points) per call; texts up to [`MAX_TEXT`] characters.

use std::path::{Component, Path, PathBuf};

use rusqlite::{Connection, OptionalExtension, Transaction};
use serde_json::{json, Value};

use super::bridge;
use super::refs::{self, Lang, Passage};
use super::tools::{self, int_arg, lang_arg, lang_prop, need_str, object, ref_prop, str_arg, Args, Out, ToolDef, ToolError};
use super::Context;
use crate::commands::{bible, guide, slides};
use crate::content::ContentStore;
use crate::pdf::{self, data::PdfData, Mode, PdfOptions, Template};
use crate::user::undo::{self, Act};
use crate::user::{self, bookmarks, highlights, memory, model, plans, prayer, Anchor};

/// Verses one `highlight_verses` call may mark.
pub const MAX_VERSES: usize = 500;
/// Passages, ids, questions or points per call.
pub const MAX_ITEMS: usize = 50;
/// Sermon points per call (a sermon has more lines than a study has questions).
pub const MAX_POINTS: usize = 100;
/// Characters of one text argument.
pub const MAX_TEXT: usize = 50_000;
/// Chapters one passage PDF may span (the export rule allows at most 40 per action anyway).
pub const MAX_PDF_CHAPTERS: i64 = 40;
/// Verse slides one deck call may create.
pub const MAX_DECK_VERSES: usize = 150;
/// Characters of a verse slide before it is split (`MAX_SLIDE_CHARS` in `src/panels/slides/deck.ts`).
const SLIDE_CHARS: usize = 280;
/// Editions used to find the real verses of a passage (first that has the book).
const REFERENCE_EDITIONS: [&str; 3] = ["KJV", "LUT1912", "ELB1905"];
/// Arg of every undo entry made here.
const ORIGIN: &str = "mcp";

pub const WRITE_HINT: &str = "Changing your data is switched off. Allow it in Socinus Studio → Settings → AI access (MCP) → \"Allow changes to my data\" (German: \"Änderungen an meinen Daten erlauben\").";
pub const CONTROL_HINT: &str = "Controlling the app is switched off. Allow it in Socinus Studio → Settings → AI access (MCP) → \"Allow controlling the app\" (German: \"Steuerung der App erlauben\").";
pub const HELPER_HINT: &str = "Access to your own data is switched off. Allow \"Notes and highlights\" or \"Allow changes to my data\" in Socinus Studio → Settings → AI access (MCP).";
const NO_USER_DB: &str = "Socinus Studio has no user data yet. Start the app once, then try again.";
const UNDO_HINT: &str = "The user can undo this in Socinus Studio: Edit → Undo, or in the History panel (entry \"AI (MCP): …\").";
const NOT_UNDOABLE: &str = "Nothing was recorded in the undo history (nothing changed, or the change was too large to undo).";
const APP_CLOSED: &str = "Socinus Studio is not running. Ask the user to start it, then call open_in_app again.";

/// Which switch a tool needs besides "Allow AI access".
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Gate {
    Write,
    Control,
    Helper,
    /// Reading the user's own study data (`super::study`): "Notes and highlights", like `my_notes`.
    UserData,
}

pub fn gate(name: &str) -> Option<Gate> {
    match name {
        "list_highlight_colors" | "my_lists" => Some(Gate::Helper),
        "open_in_app" | "export_pdf" => Some(Gate::Control),
        n if super::study::is_read(n) => Some(Gate::UserData),
        n if super::study::is_write(n) => Some(Gate::Write),
        n if definitions().iter().any(|d| d.name == n) => Some(Gate::Write),
        _ => None,
    }
}

/// MCP tool annotations: (read-only, destructive, idempotent).
pub fn annotations(name: &str) -> (bool, bool, bool) {
    match gate(name) {
        Some(Gate::Helper | Gate::UserData) => (true, false, true),
        None => (true, false, true),
        _ if name == "remove_highlights" || super::study::is_destructive(name) => (false, true, true),
        _ if name == "set_reading_plan_day" => (false, false, true),
        _ => (false, false, false),
    }
}

// ---------------------------------------------------------------------------------------------
// Definitions

fn edition_prop() -> Value {
    json!({ "type": "string", "description": "Edition code from list_editions (e.g. LUT1912, KJV, BSB, ELB1905, PLBG, RNT1630)." })
}

fn one_ref_prop() -> Value {
    json!({ "type": "string", "description": "One Bible passage in German, English or Polish notation, e.g. \"John 3:16\", \"Joh 3,16-18\", \"Röm 8\", \"J 3,16\"." })
}

fn tags_prop() -> Value {
    json!({ "type": "array", "items": { "type": "string" }, "maxItems": 20, "description": "Tags (the user's own words, e.g. [\"sermon\", \"grace\"])." })
}

fn text_prop(what: &str) -> Value {
    json!({ "type": "string", "description": format!("{what} Plain text; at most 50,000 characters.") })
}

const DOC_TEXT: &str = "Text of the document. Lines starting with \"# \", \"## \" or \"### \" become headings, \"- \" or \"* \" bullet points, \"1. \" numbered points, \"> \" quotes; a blank line separates paragraphs. At most 50,000 characters.";

pub fn definitions() -> Vec<ToolDef> {
    vec![
        ToolDef {
            name: "list_highlight_colors",
            description: "Colours and styles available for highlight_verses, with the user's own category name for each colour (if set). Needs \"Notes and highlights\" or \"Allow changes to my data\".",
            schema: object(json!({}), &[]),
        },
        ToolDef {
            name: "my_lists",
            description: "Ids and names of the user's verse lists, prayer lists, bookmark categories, memory decks, reading plans in progress, document folders and slide decks — the ids the writing tools take. Needs \"Notes and highlights\" or \"Allow changes to my data\".",
            schema: object(json!({}), &[]),
        },
        ToolDef {
            name: "highlight_verses",
            description: "Highlights Bible passages in the user's Socinus Studio (one highlight per passage). Colours: yellow, green, teal, blue, violet (or the user's category name from list_highlight_colors); styles: fill, underline. At most 500 verses and 50 passages per call. Passages already highlighted the same way are skipped. Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(
                json!({
                    "reference": ref_prop(),
                    "color": { "type": "string", "enum": model::COLORS, "description": "Colour (default yellow)." },
                    "category": { "type": "string", "description": "The user's category name instead of a colour (see list_highlight_colors)." },
                    "style": { "type": "string", "enum": model::STYLES, "description": "fill (default) or underline." },
                    "edition": { "type": "string", "description": "Only in this edition (code from list_editions). Default: in every edition." },
                    "lang": lang_prop()
                }),
                &["reference"],
            ),
        },
        ToolDef {
            name: "remove_highlights",
            description: "Removes highlights, either by id (from my_highlights) or all highlights touching a passage, optionally only one colour. At most 50 per call. Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(
                json!({
                    "ids": { "type": "array", "items": { "type": "integer" }, "maxItems": 50, "description": "Highlight ids from my_highlights." },
                    "reference": ref_prop(),
                    "color": { "type": "string", "enum": model::COLORS, "description": "With reference: only highlights of this colour." },
                    "lang": lang_prop()
                }),
                &[],
            ),
        },
        ToolDef {
            name: "add_note",
            description: "Adds the user's note to one Bible passage (shown next to the verse in the reader and in the Notes panel). Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(
                json!({ "reference": one_ref_prop(), "text": text_prop("The note."), "tags": tags_prop(), "edition": { "type": "string", "description": "Only in this edition. Default: every edition." }, "lang": lang_prop() }),
                &["reference", "text"],
            ),
        },
        ToolDef {
            name: "update_note",
            description: "Changes a note on a passage (id from my_notes or add_note): replaces its text, or appends to it with mode \"append\"; tags are kept unless given. Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(
                json!({ "id": { "type": "integer" }, "text": text_prop("New text, or the text to append."), "mode": { "type": "string", "enum": ["replace", "append"], "description": "Default replace." }, "tags": tags_prop() }),
                &["id", "text"],
            ),
        },
        ToolDef {
            name: "create_note_document",
            description: "Creates a note document (a free-form note with headings and lists in the Notes panel). Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(json!({ "title": { "type": "string", "description": "Title, at most 200 characters." }, "text": { "type": "string", "description": DOC_TEXT }, "tags": tags_prop() }), &["title", "text"]),
        },
        ToolDef {
            name: "append_to_document",
            description: "Appends text at the end of a note document (id from my_notes or create_note_document; Bible studies and sermons are not changed by this tool). Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(json!({ "id": { "type": "integer" }, "text": { "type": "string", "description": DOC_TEXT } }), &["id", "text"]),
        },
        ToolDef {
            name: "add_bookmark",
            description: "Bookmarks one Bible passage, optionally in one of the user's bookmark categories (name or id from my_lists). Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(
                json!({ "reference": one_ref_prop(), "label": { "type": "string", "description": "Own label (optional)." }, "category": { "type": ["string", "integer"], "description": "Category name or id." }, "lang": lang_prop() }),
                &["reference"],
            ),
        },
        ToolDef {
            name: "create_verse_list",
            description: "Creates a verse list (collection of passages), optionally with up to 50 passages. Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(
                json!({ "name": { "type": "string" }, "description": { "type": "string" }, "references": ref_prop(), "lang": lang_prop() }),
                &["name"],
            ),
        },
        ToolDef {
            name: "add_to_verse_list",
            description: "Adds up to 50 passages to an existing verse list (id or exact name from my_lists). Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(
                json!({ "list": { "type": ["string", "integer"], "description": "List id or name." }, "references": ref_prop(), "label": { "type": "string", "description": "Own label for the added passages (optional)." }, "lang": lang_prop() }),
                &["list", "references"],
            ),
        },
        ToolDef {
            name: "create_study",
            description: "Creates a Bible study (Study panel) on one passage with the user's own questions, grouped into sections observe, interpret, apply and own. Printable as a handout with export_pdf. Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(
                json!({
                    "title": { "type": "string" },
                    "reference": one_ref_prop(),
                    "edition": edition_prop(),
                    "intro": { "type": "string", "description": "Introduction / notes for the leader." },
                    "questions": { "type": "array", "maxItems": 50, "items": { "type": "object", "properties": {
                        "text": { "type": "string" },
                        "answer": { "type": "string", "description": "Expected answer or leader note (only in the leader's copy)." },
                        "section": { "type": "string", "enum": ["observe", "interpret", "apply", "own"], "description": "Default own." }
                    }, "required": ["text"], "additionalProperties": false } },
                    "noteLines": { "type": "integer", "minimum": 0, "maximum": 60, "description": "Note lines in the participant's copy (default 6)." },
                    "tags": tags_prop(),
                    "lang": lang_prop()
                }),
                &["title", "reference", "questions"],
            ),
        },
        ToolDef {
            name: "create_sermon",
            description: "Creates a sermon outline (Sermon panel): main points (level 0) and sub-points (1–3), each optionally with Bible references; kinds point, passage, illustration, note. Printable with export_pdf. Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(
                json!({
                    "title": { "type": "string" },
                    "reference": { "type": "string", "description": "The sermon text, one passage (optional)." },
                    "edition": edition_prop(),
                    "points": { "type": "array", "maxItems": 100, "items": { "type": "object", "properties": {
                        "text": { "type": "string" },
                        "level": { "type": "integer", "minimum": 0, "maximum": 3 },
                        "kind": { "type": "string", "enum": ["point", "passage", "illustration", "note"] },
                        "references": { "type": "string", "description": "Bible references for this point, separated by \";\" (at most 12)." }
                    }, "required": ["text"], "additionalProperties": false } },
                    "tags": tags_prop(),
                    "lang": lang_prop()
                }),
                &["title", "points"],
            ),
        },
        ToolDef {
            name: "create_slide_deck",
            description: "Creates a slide deck (Slides panel): a title slide, an optional outline slide, and one slide per verse of a passage in a free edition (at most 3 chapters / 150 verses; long verses are split). Decks are files, not in the undo history: the user deletes a deck in the Slides panel. Needs \"Allow changes to my data\".",
            schema: object(
                json!({
                    "title": { "type": "string" },
                    "subtitle": { "type": "string" },
                    "reference": { "type": "string", "description": "Passage(s) for verse slides (optional), e.g. \"Ps 23\"." },
                    "edition": { "type": "string", "description": "Edition code from list_editions (default by lang: LUT1912, BSB, PLBG)." },
                    "outline": { "type": "array", "items": { "type": "string" }, "maxItems": 20, "description": "Points of an outline slide." },
                    "lang": lang_prop()
                }),
                &["title"],
            ),
        },
        ToolDef {
            name: "add_memory_verse",
            description: "Adds a passage (at most 30 verses) to the user's memory verses for practice, optionally in a named deck. Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(json!({ "reference": one_ref_prop(), "edition": edition_prop(), "deck": { "type": "string", "description": "Deck name (default: none)." }, "lang": lang_prop() }), &["reference"]),
        },
        ToolDef {
            name: "add_prayer_item",
            description: "Adds an entry to the user's prayer list (list id or name from my_lists; a new name creates the list; default: the first list). Schedule: none, daily, weekdays:<mask 1–127, Mon=1 … Sun=64>, monthly:<day 1–31>. Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(
                json!({
                    "title": { "type": "string" },
                    "text": { "type": "string" },
                    "list": { "type": ["string", "integer"], "description": "Prayer list id or name." },
                    "schedule": { "type": "string", "description": "none (default), daily, weekdays:31, monthly:1 …" },
                    "references": { "type": "string", "description": "Bible references, separated by \";\" (at most 30)." },
                    "lang": lang_prop()
                }),
                &["title"],
            ),
        },
        ToolDef {
            name: "set_reading_plan_day",
            description: "Marks a day of a reading plan the user has started (plan id from my_lists) as read, or unread with done=false; the chapters the day finishes count in the reading progress, as in the app (bundled and custom plans). Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(json!({ "plan": { "type": "string" }, "day": { "type": "integer", "minimum": 1 }, "done": { "type": "boolean", "description": "Default true." } }), &["plan", "day"]),
        },
        ToolDef {
            name: "open_in_app",
            description: "Shows something in the running Socinus Studio window: a Bible passage in the reader (reference, edition), a lexicon entry (strong, e.g. G26), a work (work slug or id, block), a dispute dossier (dossier id), one of the user's documents (documentId) or a search (search, scope bible|works). Give exactly one target. Passages and works may first show an \"Open\" button in the app. Needs \"Allow controlling the app\".",
            schema: object(
                json!({
                    "reference": one_ref_prop(),
                    "edition": edition_prop(),
                    "strong": { "type": "string", "description": "Strong number, e.g. G26 or H430." },
                    "work": { "type": ["string", "integer"], "description": "Work slug or id (see list_works)." },
                    "block": { "type": "integer", "description": "Block id within the work (from search_works/get_quote)." },
                    "dossier": { "type": "string", "description": "Dossier id (see dispute_dossier)." },
                    "documentId": { "type": "integer", "description": "Id of a note document, study or sermon (see my_notes)." },
                    "search": { "type": "string", "description": "Search query." },
                    "scope": { "type": "string", "enum": ["bible", "works"] },
                    "lang": lang_prop()
                }),
                &[],
            ),
        },
        ToolDef {
            name: "export_pdf",
            description: "Typesets a PDF file on this computer, like the app's PDF export: either Bible passages (reference; one edition, or 2–3 editions side by side; at most 40 chapters) or one of the user's documents (documentId: note document, Bible study as handout, sermon outline). Saved to ~/Documents/Socinus Studio/ or to `path` inside the user's home folder; existing files are never overwritten. Protected text (works quoted in documents) is counted and limited by the app's export rule and may be cut. Returns the file path. Needs \"Allow controlling the app\".",
            schema: object(
                json!({
                    "reference": ref_prop(),
                    "editions": { "type": "array", "items": { "type": "string" }, "maxItems": 3, "description": "Edition codes (default by lang: LUT1912, BSB, PLBG)." },
                    "documentId": { "type": "integer" },
                    "leader": { "type": "boolean", "description": "Bible study: leader's copy with answers (default true) or participant's copy." },
                    "crossReferences": { "type": "boolean", "description": "Passages: add cross references (default false)." },
                    "title": { "type": "string", "description": "Document title (passages; default: the references)." },
                    "path": { "type": "string", "description": "Target file or folder inside the home folder, e.g. \"~/Desktop/Romans 8.pdf\". Relative paths are inside ~/Documents/Socinus Studio/." },
                    "paper": { "type": "string", "enum": ["a4", "a5", "letter"] },
                    "lang": lang_prop()
                }),
                &[],
            ),
        },
    ]
}

// ---------------------------------------------------------------------------------------------
// Helpers

pub(super) fn sql(e: rusqlite::Error) -> ToolError {
    ToolError::new(e.to_string())
}

pub(super) fn data_dir(ctx: &Context) -> Result<&Path, ToolError> {
    ctx.data_dir.as_deref().ok_or_else(|| ToolError::new("no app data directory"))
}

/// A read-write connection to `user.db` for one call (see the module docs, "Concurrency").
pub(super) fn open_rw(dir: &Path) -> Result<Connection, ToolError> {
    let path = dir.join("user.db");
    if !path.exists() {
        return Err(ToolError::new(NO_USER_DB));
    }
    let c = user::open_db_shared(&path)?;
    c.execute_batch("PRAGMA busy_timeout = 5000;").map_err(sql)?;
    Ok(c)
}

fn open_ro(dir: &Path) -> Result<Connection, ToolError> {
    tools::open_user_db(dir)?.ok_or_else(|| ToolError::new(NO_USER_DB))
}

fn recorded() -> Option<i64> {
    undo::take_recorded().filter(|r| !r.too_large).map(|r| r.id)
}

/// One undoable action (model functions on a transaction).
pub(super) fn journaled<T>(c: &mut Connection, act: Act, f: impl FnOnce(&Transaction<'_>) -> user::Result<T>) -> Result<(T, Option<i64>), ToolError> {
    let v = undo::action(c, act.arg("origin", ORIGIN), f)?;
    Ok((v, recorded()))
}

/// One undoable action (model functions that open their own transaction).
pub(super) fn journaled_mut<T>(c: &mut Connection, act: Act, f: impl FnOnce(&mut Connection) -> user::Result<T>) -> Result<(T, Option<i64>), ToolError> {
    let v = undo::action_mut(c, act.arg("origin", ORIGIN), f)?;
    Ok((v, recorded()))
}

/// Adds the undo entry and whether the running app was told, then announces the change.
pub(super) fn finish(dir: &Path, areas: &[&str], mut out: Value, undo_id: Option<i64>) -> Value {
    let refreshed = bridge::notify_changed(dir, areas);
    if let Value::Object(m) = &mut out {
        m.insert("undoEntry".into(), json!(undo_id));
        m.insert("undo".into(), json!(if undo_id.is_some() { UNDO_HINT } else { NOT_UNDOABLE }));
        m.insert("appRefreshed".into(), json!(refreshed));
    }
    out
}

pub(super) fn short(s: &str, max: usize) -> String {
    s.trim().chars().take(max).collect()
}

pub(super) fn text_arg(args: &Args, key: &str) -> Result<String, ToolError> {
    let t = need_str(args, key)?;
    if t.chars().count() > MAX_TEXT {
        return Err(ToolError::new(format!("\"{key}\" is longer than {MAX_TEXT} characters")));
    }
    Ok(t)
}

pub(super) fn opt_text(args: &Args, key: &str) -> Result<String, ToolError> {
    match str_arg(args, key) {
        Some(_) => text_arg(args, key),
        None => Ok(String::new()),
    }
}

pub(super) fn tags_arg(args: &Args) -> Option<Vec<String>> {
    let list = args.get("tags")?.as_array()?;
    Some(list.iter().filter_map(Value::as_str).map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).take(20).collect())
}

pub(super) fn bool_arg(args: &Args, key: &str, default: bool) -> bool {
    match args.get(key) {
        Some(Value::Bool(b)) => *b,
        Some(Value::String(s)) => matches!(s.trim(), "true" | "yes" | "1"),
        _ => default,
    }
}

pub(super) fn parse_refs(args: &Args, key: &str, lang: Lang) -> Result<Vec<Passage>, ToolError> {
    let list = refs::parse(&need_str(args, key)?, lang)?;
    if list.len() > MAX_ITEMS {
        return Err(ToolError::new(format!("at most {MAX_ITEMS} passages per call")));
    }
    Ok(list)
}

pub(super) fn one_ref(args: &Args, key: &str, lang: Lang) -> Result<Passage, ToolError> {
    let list = parse_refs(args, key, lang)?;
    match list.as_slice() {
        [p] => Ok(*p),
        _ => Err(ToolError::new(format!("\"{key}\" must be one passage (e.g. \"John 3:16-18\"), not several"))),
    }
}

/// A passage resolved to its real first and last verse, with the number of verses.
#[derive(Debug, Clone, Copy)]
pub(super) struct Span {
    pub(super) from: i64,
    pub(super) to: i64,
    pub(super) verses: usize,
}

/// Real verse bounds of `p` from a free reference edition (a whole chapter becomes its first to its
/// last verse); without content, the parsed bounds and an estimate of 30 verses per chapter.
pub(super) fn span_of(ctx: &Context, p: &Passage, max: usize) -> Span {
    let (from, to) = (p.canon_from(), p.canon_to());
    if let (Some(a), Some(b), true) = (p.verse_from, p.verse_to, p.chapter_from == p.chapter_to) {
        return Span { from, to, verses: (b - a + 1).max(1) as usize };
    }
    if let Some(store) = ctx.store.as_deref() {
        for code in REFERENCE_EDITIONS {
            let rows = store.with(bible::locate_version(code), |c| guide::verses_in(c, code, from, to, max + 1)).unwrap_or_default();
            if let (Some(a), Some(b)) = (rows.first(), rows.last()) {
                return Span { from: a.canon_id, to: b.canon_id, verses: rows.len() };
            }
        }
    }
    Span { from, to, verses: p.chapter_count().max(1) as usize * 30 }
}

pub(super) fn bible_anchor(version: Option<String>, s: Span) -> Anchor {
    Anchor::Bible { version, canon_from: s.from, canon_to: s.to, word_from: None, word_to: None }
}

pub(super) fn label(from: i64, to: i64, lang: Lang) -> String {
    refs::from_canon_range(from, to).label(lang)
}

/// `edition` as a known code (checked against the packages when they are open).
pub(super) fn edition_code(ctx: &Context, code: &str) -> Result<String, ToolError> {
    match ctx.store.as_deref() {
        Some(store) => Ok(tools::edition(ctx, store, code)?.code.clone()),
        None if !code.is_empty() && code.len() <= 32 && code.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') => Ok(code.to_string()),
        None => Err(ToolError::new(format!("unknown edition {code}"))),
    }
}

pub(super) fn opt_edition(ctx: &Context, args: &Args) -> Result<Option<String>, ToolError> {
    str_arg(args, "edition").map(|e| edition_code(ctx, &e)).transpose()
}

pub(super) fn edition_or_default(ctx: &Context, args: &Args, lang: Lang) -> Result<String, ToolError> {
    Ok(opt_edition(ctx, args)?.unwrap_or_else(|| tools::default_edition(lang).to_string()))
}

pub(super) fn store(ctx: &Context) -> Result<&ContentStore, ToolError> {
    ctx.store.as_deref().ok_or_else(|| ToolError::new(format!("Socinus Studio content is not available: {}", ctx.content_error)))
}

/// An id (number) or a name (string) from `args[key]`.
pub(super) enum IdOrName {
    Id(i64),
    Name(String),
}

pub(super) fn id_or_name(args: &Args, key: &str) -> Option<IdOrName> {
    match args.get(key)? {
        Value::Number(n) => n.as_i64().map(IdOrName::Id),
        Value::String(s) if s.trim().parse::<i64>().is_ok() => s.trim().parse().ok().map(IdOrName::Id),
        Value::String(s) if !s.trim().is_empty() => Some(IdOrName::Name(s.trim().to_string())),
        _ => None,
    }
}

/// Today as the app counts days (local calendar day since 1970-01-01, `dayNumber` in the UI).
pub(super) fn local_day() -> i64 {
    let now = user::now_ms().div_euclid(1000);
    (now + local_offset(now)).div_euclid(86_400)
}

#[cfg(unix)]
pub(super) fn local_offset(t: i64) -> i64 {
    let tt = t as libc::time_t;
    // SAFETY: `localtime_r` writes only into the `tm` we own; a null result is handled.
    unsafe {
        let mut tm: libc::tm = std::mem::zeroed();
        if libc::localtime_r(&tt, &mut tm).is_null() {
            0
        } else {
            tm.tm_gmtoff as i64
        }
    }
}

#[cfg(not(unix))]
pub(super) fn local_offset(_t: i64) -> i64 {
    0
}

// ---------------------------------------------------------------------------------------------
// Note documents: text ↔ ProseMirror

fn text_node(s: &str) -> Value {
    json!({ "type": "text", "text": s })
}

fn paragraph(s: &str) -> Value {
    if s.is_empty() {
        json!({ "type": "paragraph" })
    } else {
        json!({ "type": "paragraph", "content": [text_node(s)] })
    }
}

/// Note-document blocks from plain text with a few Markdown-like line marks (see [`DOC_TEXT`]).
fn blocks_from_text(text: &str) -> Vec<Value> {
    enum List {
        None,
        Bullet(Vec<Value>),
        Ordered(Vec<Value>),
    }
    let mut out = Vec::new();
    let mut para: Vec<String> = Vec::new();
    let mut list = List::None;
    let flush_para = |para: &mut Vec<String>, out: &mut Vec<Value>| {
        if !para.is_empty() {
            out.push(paragraph(&para.join(" ")));
            para.clear();
        }
    };
    let flush_list = |list: &mut List, out: &mut Vec<Value>| match std::mem::replace(list, List::None) {
        List::Bullet(items) => out.push(json!({ "type": "bulletList", "content": items })),
        List::Ordered(items) => out.push(json!({ "type": "orderedList", "attrs": { "start": 1 }, "content": items })),
        List::None => {}
    };
    let item = |s: &str| json!({ "type": "listItem", "content": [paragraph(s)] });
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() {
            flush_para(&mut para, &mut out);
            flush_list(&mut list, &mut out);
            continue;
        }
        let heading = ["### ", "## ", "# "].iter().position(|m| line.starts_with(m));
        if let Some(i) = heading {
            flush_para(&mut para, &mut out);
            flush_list(&mut list, &mut out);
            let level = 3 - i;
            out.push(json!({ "type": "heading", "attrs": { "level": level }, "content": [text_node(line[level + 1..].trim())] }));
            continue;
        }
        if let Some(rest) = line.strip_prefix("- ").or_else(|| line.strip_prefix("* ")) {
            flush_para(&mut para, &mut out);
            if !matches!(list, List::Bullet(_)) {
                flush_list(&mut list, &mut out);
                list = List::Bullet(Vec::new());
            }
            if let List::Bullet(items) = &mut list {
                items.push(item(rest.trim()));
            }
            continue;
        }
        let numbered = line.split_once(". ").filter(|(n, _)| !n.is_empty() && n.len() <= 3 && n.bytes().all(|b| b.is_ascii_digit())).map(|(_, r)| r);
        if let Some(rest) = numbered {
            flush_para(&mut para, &mut out);
            if !matches!(list, List::Ordered(_)) {
                flush_list(&mut list, &mut out);
                list = List::Ordered(Vec::new());
            }
            if let List::Ordered(items) = &mut list {
                items.push(item(rest.trim()));
            }
            continue;
        }
        if let Some(rest) = line.strip_prefix("> ").or_else(|| line.strip_prefix('>')) {
            flush_para(&mut para, &mut out);
            flush_list(&mut list, &mut out);
            out.push(json!({ "type": "blockquote", "content": [paragraph(rest.trim())] }));
            continue;
        }
        flush_list(&mut list, &mut out);
        para.push(line.to_string());
    }
    flush_para(&mut para, &mut out);
    flush_list(&mut list, &mut out);
    out
}

fn children(n: &Value) -> &[Value] {
    n.get("content").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[])
}

fn inline(n: &Value, out: &mut String) {
    match n.get("type").and_then(Value::as_str) {
        Some("text") => out.push_str(n.get("text").and_then(Value::as_str).unwrap_or("")),
        Some("hardBreak") => out.push('\n'),
        Some(t) if t == user::links::WIKI_LINK => out.push_str(n.get("attrs").and_then(|a| a.get("label")).and_then(Value::as_str).unwrap_or("")),
        _ => children(n).iter().for_each(|c| inline(c, out)),
    }
}

fn inline_text(n: &Value) -> String {
    let mut s = String::new();
    children(n).iter().for_each(|c| inline(c, &mut s));
    s
}

/// The blocks of the `document` PDF template (`notePdfBlocks` in `src/panels/notes/noteExport.ts`;
/// embedded dossiers are left out here).
fn pdf_blocks(n: &Value, depth: u8, quote: bool, out: &mut Vec<Value>) {
    match n.get("type").and_then(Value::as_str).unwrap_or("") {
        "heading" => {
            let level = n.get("attrs").and_then(|a| a.get("level")).and_then(Value::as_u64).unwrap_or(1);
            out.push(json!({ "kind": "heading", "level": level, "text": inline_text(n) }));
        }
        "paragraph" => out.push(json!({ "kind": if quote { "quote" } else { "paragraph" }, "level": 0, "text": inline_text(n) })),
        "blockquote" => children(n).iter().for_each(|c| pdf_blocks(c, depth, true, out)),
        kind @ ("bulletList" | "orderedList") => {
            let mut i = n.get("attrs").and_then(|a| a.get("start")).and_then(Value::as_u64).unwrap_or(1);
            for item in children(n) {
                let parts = children(item);
                let first_para = parts.first().filter(|f| f.get("type").and_then(Value::as_str) == Some("paragraph"));
                let text = first_para.map(inline_text).unwrap_or_default();
                if kind == "bulletList" {
                    out.push(json!({ "kind": "bullet", "level": depth + 1, "text": text }));
                } else {
                    out.push(json!({ "kind": "ordered", "level": depth + 1, "text": format!("{i}. {text}") }));
                }
                i += 1;
                let rest = if first_para.is_some() { &parts[1..] } else { parts };
                rest.iter().for_each(|r| pdf_blocks(r, depth + 1, quote, out));
            }
        }
        "verseEmbed" => {
            if let Some(a) = n.get("attrs").and_then(|a| a.get("anchor")).and_then(|a| serde_json::from_value::<Anchor>(a.clone()).ok()) {
                out.push(json!({ "kind": "embed", "level": 0, "text": "", "anchor": a }));
            }
        }
        "dossierEmbed" => {}
        _ => children(n).iter().for_each(|c| pdf_blocks(c, depth, quote, out)),
    }
}

// ---------------------------------------------------------------------------------------------
// Helper tools

fn list_highlight_colors(dir: &Path) -> Out {
    let labels = match tools::open_user_db(dir)? {
        Some(c) => highlights::labels(&c)?,
        None => Vec::new(),
    };
    let colors: Vec<Value> = model::COLORS
        .iter()
        .map(|c| json!({ "color": c, "category": labels.iter().find(|l| l.color == *c).map(|l| l.name.clone()) }))
        .collect();
    Ok(json!({ "colors": colors, "styles": model::STYLES, "default": { "color": "yellow", "style": "fill" } }))
}

fn my_lists(dir: &Path) -> Out {
    let decks: Vec<Value> = slides::list_decks_in(&dir.join("slides"))
        .into_iter()
        .take(100)
        .map(|d| json!({ "id": d.id, "title": d.title, "slides": d.slide_count }))
        .collect();
    let Some(c) = tools::open_user_db(dir)? else { return Ok(json!({ "slideDecks": decks, "note": "No user data yet." })) };
    let lists: Vec<Value> = model::list_collections(&c)?.iter().take(200).map(|l| json!({ "id": l.id, "name": l.name, "items": l.item_count })).collect();
    let prayer: Vec<Value> = prayer::lists(&c)?.iter().map(|l| json!({ "id": l.id, "name": l.name, "open": l.open_count, "items": l.item_count })).collect();
    let cats: Vec<Value> = bookmarks::categories(&c)?.iter().map(|b| json!({ "id": b.id, "name": b.name, "color": b.color })).collect();
    let mut decks_mem: std::collections::BTreeMap<String, usize> = Default::default();
    for v in memory::list(&c, None)? {
        *decks_mem.entry(v.deck).or_default() += 1;
    }
    let plans: Vec<Value> = plans::list(&c)?.iter().map(|p| json!({ "planId": p.plan_id, "active": p.active, "startDay": p.start_day, "daysDone": p.completed.len() })).collect();
    let folders: Vec<Value> = model::list_folders(&c)?.iter().map(|f| json!({ "id": f.id, "name": f.name, "documents": f.document_count })).collect();
    Ok(json!({
        "verseLists": lists,
        "prayerLists": prayer,
        "bookmarkCategories": cats,
        "memoryDecks": decks_mem.into_iter().map(|(d, n)| json!({ "deck": d, "verses": n })).collect::<Vec<_>>(),
        "readingPlans": plans,
        "documentFolders": folders,
        "slideDecks": decks,
    }))
}

// ---------------------------------------------------------------------------------------------
// Write tools

fn pick_color(c: &Connection, args: &Args) -> Result<(String, Option<String>), ToolError> {
    if let Some(color) = str_arg(args, "color") {
        let color = color.to_lowercase();
        if !model::COLORS.contains(&color.as_str()) {
            return Err(ToolError::new(format!("unknown colour {color}; use one of {}", model::COLORS.join(", "))));
        }
        return Ok((color, None));
    }
    if let Some(name) = str_arg(args, "category") {
        let labels = highlights::labels(c)?;
        return match labels.iter().find(|l| l.name.trim().eq_ignore_ascii_case(&name)) {
            Some(l) => Ok((l.color.clone(), Some(l.name.clone()))),
            None => {
                let known: Vec<String> = labels.iter().map(|l| format!("{} ({})", l.name, l.color)).collect();
                Err(ToolError::new(format!("no highlight category \"{name}\"; the user's categories: {}", if known.is_empty() { "none".into() } else { known.join(", ") })))
            }
        };
    }
    Ok(("yellow".into(), None))
}

fn highlight_verses(ctx: &Context, dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let list = parse_refs(args, "reference", lang)?;
    let version = opt_edition(ctx, args)?;
    let style = str_arg(args, "style").map(|s| s.to_lowercase()).unwrap_or_else(|| "fill".into());
    if !model::STYLES.contains(&style.as_str()) {
        return Err(ToolError::new("style must be fill or underline"));
    }
    let mut spans = Vec::new();
    let mut verses = 0usize;
    for p in &list {
        let s = span_of(ctx, p, MAX_VERSES);
        verses += s.verses;
        if verses > MAX_VERSES {
            return Err(ToolError::new(format!("at most {MAX_VERSES} verses per call; split the request")));
        }
        spans.push(s);
    }
    let mut c = open_rw(dir)?;
    let (color, category) = pick_color(&c, args)?;
    let mut todo = Vec::new();
    for s in &spans {
        let anchor = bible_anchor(version.clone(), *s);
        let same = model::highlights_bible(&c, s.from, s.to, &version)?.iter().any(|h| h.anchor == anchor && h.color == color && h.style == style);
        if !same && !todo.iter().any(|a: &Anchor| *a == anchor) {
            todo.push(anchor);
        }
    }
    if todo.is_empty() {
        return Ok(json!({ "created": [], "skippedExisting": spans.len(), "note": "Everything was already highlighted this way; nothing changed." }));
    }
    let act = match todo.as_slice() {
        [one] => Act::new("undo.mcp.highlight").anchor(one),
        many => Act::new("undo.mcp.highlights").arg("n", many.len()),
    };
    let (created, undo_id) = journaled(&mut c, act, |tx| todo.iter().map(|a| model::add_highlight(tx, a, &color, &style)).collect::<user::Result<Vec<_>>>())?;
    let out: Vec<Value> = created
        .iter()
        .map(|h| {
            let (from, to) = match &h.anchor {
                Anchor::Bible { canon_from, canon_to, .. } => (*canon_from, *canon_to),
                _ => (0, 0),
            };
            json!({ "id": h.id, "reference": label(from, to, lang), "edition": version, "color": h.color, "style": h.style })
        })
        .collect();
    Ok(finish(dir, &["highlights"], json!({ "created": out, "verses": verses, "skippedExisting": spans.len() - created.len(), "category": category }), undo_id))
}

fn remove_highlights(ctx: &Context, dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let c_ro = open_rw(dir)?;
    let mut targets: Vec<model::Highlight> = Vec::new();
    if let Some(ids) = args.get("ids").and_then(Value::as_array) {
        if ids.len() > MAX_ITEMS {
            return Err(ToolError::new(format!("at most {MAX_ITEMS} ids per call")));
        }
        for id in ids.iter().filter_map(Value::as_i64) {
            match model::get_highlight(&c_ro, id) {
                Ok(h) => targets.push(h),
                Err(user::UserError::NotFound) => return Err(ToolError::new(format!("no highlight with id {id}"))),
                Err(e) => return Err(e.into()),
            }
        }
    } else if args.contains_key("reference") {
        let color = str_arg(args, "color").map(|s| s.to_lowercase());
        for p in parse_refs(args, "reference", lang)? {
            let s = span_of(ctx, &p, MAX_VERSES);
            for h in model::highlights_bible(&c_ro, s.from.min(p.canon_from()), s.to.max(p.canon_to()), &None)? {
                if color.as_ref().is_none_or(|c| &h.color == c) && !targets.iter().any(|t| t.id == h.id) {
                    targets.push(h);
                }
            }
        }
    } else {
        return Err(ToolError::new("give \"ids\" (from my_highlights) or a \"reference\""));
    }
    if targets.is_empty() {
        return Ok(json!({ "removed": [], "note": "No matching highlight; nothing changed." }));
    }
    if targets.len() > MAX_ITEMS {
        return Err(ToolError::new(format!("{} highlights match; at most {MAX_ITEMS} per call. Narrow the passage or give a colour.", targets.len())));
    }
    let mut c = c_ro;
    let ids: Vec<i64> = targets.iter().map(|h| h.id).collect();
    let (_, undo_id) = journaled(&mut c, Act::new("undo.mcp.unhighlight").arg("n", ids.len()), |tx| ids.iter().try_for_each(|id| model::delete_highlight(tx, *id)))?;
    let removed: Vec<Value> = targets
        .iter()
        .map(|h| {
            let reference = match &h.anchor {
                Anchor::Bible { canon_from, canon_to, .. } => Some(label(*canon_from, *canon_to, lang)),
                _ => None,
            };
            json!({ "id": h.id, "reference": reference, "color": h.color })
        })
        .collect();
    Ok(finish(dir, &["highlights"], json!({ "removed": removed }), undo_id))
}

fn add_note(ctx: &Context, dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let p = one_ref(args, "reference", lang)?;
    let text = text_arg(args, "text")?;
    let tags = tags_arg(args).unwrap_or_default();
    let anchor = bible_anchor(opt_edition(ctx, args)?, span_of(ctx, &p, MAX_VERSES));
    let mut c = open_rw(dir)?;
    let (note, undo_id) = journaled_mut(&mut c, Act::new("undo.mcp.note-add").anchor(&anchor), |c| model::add_note(c, &anchor, &text, &tags))?;
    let reference = tools::anchor_json(ctx, ctx.store.as_deref(), &note.anchor, lang);
    Ok(finish(dir, &["notes", "tags"], json!({ "created": { "noteId": note.id, "anchor": reference, "tags": note.tags } }), undo_id))
}

fn update_note(ctx: &Context, dir: &Path, args: &Args) -> Out {
    let id = int_arg(args, "id").ok_or_else(|| ToolError::new("argument \"id\" is required"))?;
    let text = text_arg(args, "text")?;
    let mut c = open_rw(dir)?;
    let note = model::get_note(&c, id).map_err(|_| ToolError::new(format!("no note with id {id} (see my_notes)")))?;
    let body = match str_arg(args, "mode").as_deref() {
        Some("append") => format!("{}\n\n{text}", note.body.trim_end()),
        None | Some("replace") => text,
        Some(m) => return Err(ToolError::new(format!("unknown mode {m}; use replace or append"))),
    };
    if body.chars().count() > MAX_TEXT * 2 {
        return Err(ToolError::new("the note would become too long"));
    }
    let tags = tags_arg(args).unwrap_or_else(|| note.tags.clone());
    let (n, undo_id) = journaled_mut(&mut c, Act::new("undo.mcp.note-edit").anchor(&note.anchor), |c| model::update_note(c, id, &body, &tags))?;
    let anchor = tools::anchor_json(ctx, ctx.store.as_deref(), &n.anchor, Lang::En);
    Ok(finish(dir, &["notes", "tags"], json!({ "updated": { "noteId": n.id, "anchor": anchor, "chars": n.body.chars().count(), "tags": n.tags } }), undo_id))
}

fn create_note_document(dir: &Path, args: &Args) -> Out {
    let title = short(&need_str(args, "title")?, 200);
    let text = text_arg(args, "text")?;
    let tags = tags_arg(args).unwrap_or_default();
    let doc = json!({ "type": "doc", "content": blocks_from_text(&text) });
    let mut c = open_rw(dir)?;
    let (d, undo_id) = journaled_mut(&mut c, Act::new("undo.mcp.doc-create").arg("title", title.clone()), |c| model::create_document(c, "note", None, &title, &doc, &tags))?;
    Ok(finish(dir, &["documents", "tags"], json!({ "created": { "documentId": d.id, "title": d.title, "kind": d.kind, "blocks": children(&d.doc).len() } }), undo_id))
}

fn append_to_document(dir: &Path, args: &Args) -> Out {
    let id = int_arg(args, "id").ok_or_else(|| ToolError::new("argument \"id\" is required"))?;
    let text = text_arg(args, "text")?;
    let mut c = open_rw(dir)?;
    let d = model::get_document(&c, id).map_err(|_| ToolError::new(format!("no document with id {id} (see my_notes)")))?;
    if d.kind != "note" {
        return Err(ToolError::new(format!("document {id} is a {}; this tool only appends to note documents", d.kind)));
    }
    let mut doc = d.doc.clone();
    let added = blocks_from_text(&text);
    let n = added.len();
    match doc.get_mut("content").and_then(Value::as_array_mut) {
        Some(list) => list.extend(added),
        None => doc["content"] = Value::Array(added),
    }
    let (saved, undo_id) = journaled_mut(&mut c, Act::new("undo.mcp.doc-append").arg("title", short(&d.title, 80)), |c| model::update_document(c, id, &d.title, &doc, &d.tags))?;
    Ok(finish(dir, &["documents", "tags"], json!({ "updated": { "documentId": saved.id, "title": saved.title, "blocksAdded": n } }), undo_id))
}

fn add_bookmark(ctx: &Context, dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let p = one_ref(args, "reference", lang)?;
    let anchor = bible_anchor(None, span_of(ctx, &p, MAX_VERSES));
    let label_text = str_arg(args, "label").map(|l| short(&l, 200)).unwrap_or_default();
    let mut c = open_rw(dir)?;
    let category = match id_or_name(args, "category") {
        None => None,
        Some(sel) => {
            let cats = bookmarks::categories(&c)?;
            let found = cats.iter().find(|k| match &sel {
                IdOrName::Id(id) => k.id == *id,
                IdOrName::Name(n) => k.name.trim().eq_ignore_ascii_case(n),
            });
            match found {
                Some(k) => Some(Some(k.id)),
                None => {
                    let names: Vec<&str> = cats.iter().map(|k| k.name.as_str()).collect();
                    return Err(ToolError::new(format!("no bookmark category like that; the user's categories: {}", if names.is_empty() { "none".into() } else { names.join(", ") })));
                }
            }
        }
    };
    let (added, undo_id) = journaled(&mut c, Act::new("undo.mcp.bookmark").anchor(&anchor), |tx| bookmarks::add_to(tx, &anchor, &label_text, category))?;
    let out = json!({ "bookmarkId": added.bookmark.id, "reference": label(p.canon_from(), p.canon_to(), lang), "outcome": added.outcome });
    Ok(finish(dir, &["bookmarks"], out, undo_id))
}

fn anchors_of(ctx: &Context, args: &Args, key: &str, lang: Lang) -> Result<Vec<Anchor>, ToolError> {
    Ok(parse_refs(args, key, lang)?.iter().map(|p| bible_anchor(None, span_of(ctx, p, MAX_VERSES))).collect())
}

fn create_verse_list(ctx: &Context, dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let name = short(&need_str(args, "name")?, 200);
    let description = str_arg(args, "description").map(|d| short(&d, 2000)).unwrap_or_default();
    let anchors = if args.contains_key("references") { anchors_of(ctx, args, "references", lang)? } else { Vec::new() };
    let mut c = open_rw(dir)?;
    let (list, undo_id) = journaled(&mut c, Act::new("undo.mcp.list-create").arg("name", name.clone()), |tx| model::create_collection_with_items(tx, &name, &description, &anchors))?;
    Ok(finish(dir, &["collections"], json!({ "created": { "listId": list.id, "name": list.name, "items": anchors.len() } }), undo_id))
}

fn add_to_verse_list(ctx: &Context, dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let sel = id_or_name(args, "list").ok_or_else(|| ToolError::new("argument \"list\" (id or name) is required"))?;
    let anchors = anchors_of(ctx, args, "references", lang)?;
    let item_label = str_arg(args, "label").map(|l| short(&l, 200)).unwrap_or_default();
    let mut c = open_rw(dir)?;
    let lists = model::list_collections(&c)?;
    let list = lists
        .iter()
        .find(|l| match &sel {
            IdOrName::Id(id) => l.id == *id,
            IdOrName::Name(n) => l.name.trim().eq_ignore_ascii_case(n),
        })
        .ok_or_else(|| ToolError::new("no verse list like that; see my_lists, or create one with create_verse_list"))?
        .clone();
    let act = Act::new("undo.mcp.list-add").arg("name", short(&list.name, 80)).arg("n", anchors.len());
    let (items, undo_id) = journaled(&mut c, act, |tx| anchors.iter().map(|a| model::add_item(tx, list.id, a, &item_label)).collect::<user::Result<Vec<_>>>())?;
    Ok(finish(dir, &["collections"], json!({ "listId": list.id, "name": list.name, "addedItemIds": items.iter().map(|i| i.id).collect::<Vec<_>>() }), undo_id))
}

const SECTIONS: [&str; 4] = ["observe", "interpret", "apply", "own"];

fn section_title(kind: &str, lang: Lang) -> &'static str {
    match (kind, lang) {
        ("observe", Lang::De) => "Beobachten",
        ("interpret", Lang::De) => "Deuten",
        ("apply", Lang::De) => "Anwenden",
        (_, Lang::De) => "Eigene Fragen",
        ("observe", Lang::Pl) => "Obserwacja",
        ("interpret", Lang::Pl) => "Interpretacja",
        ("apply", Lang::Pl) => "Zastosowanie",
        (_, Lang::Pl) => "Własne pytania",
        ("observe", _) => "Observe",
        ("interpret", _) => "Interpret",
        ("apply", _) => "Apply",
        _ => "Own Questions",
    }
}

fn create_study(ctx: &Context, dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let title = short(&need_str(args, "title")?, 200);
    let p = one_ref(args, "reference", lang)?;
    let s = span_of(ctx, &p, 2000);
    let version = edition_or_default(ctx, args, lang)?;
    let questions = args.get("questions").and_then(Value::as_array).cloned().unwrap_or_default();
    if questions.len() > MAX_ITEMS {
        return Err(ToolError::new(format!("at most {MAX_ITEMS} questions per call")));
    }
    let mut sections: Vec<Value> = Vec::new();
    for kind in SECTIONS {
        let qs: Vec<Value> = questions
            .iter()
            .enumerate()
            .filter(|(_, q)| q.get("section").and_then(Value::as_str).filter(|k| SECTIONS.contains(k)).unwrap_or("own") == kind)
            .filter_map(|(i, q)| {
                let text = q.get("text").and_then(Value::as_str)?.trim();
                (!text.is_empty()).then(|| json!({ "id": format!("mcp{}", i + 1), "text": text, "answer": q.get("answer").and_then(Value::as_str).unwrap_or("").trim(), "label": "" }))
            })
            .collect();
        if !qs.is_empty() {
            sections.push(json!({ "kind": kind, "title": section_title(kind, lang), "questions": qs }));
        }
    }
    if sections.is_empty() {
        return Err(ToolError::new("give at least one question with text"));
    }
    let doc = json!({
        "type": "study",
        "passage": { "canonFrom": s.from, "canonTo": s.to },
        "version": version,
        "lang": lang.code(),
        "intro": opt_text(args, "intro")?,
        "sections": sections,
        "quotes": [],
        "noteLines": int_arg(args, "noteLines").unwrap_or(6).clamp(0, 60),
    });
    let tags = tags_arg(args).unwrap_or_default();
    let mut c = open_rw(dir)?;
    let (d, undo_id) = journaled_mut(&mut c, Act::new("undo.mcp.study").arg("title", title.clone()), |c| model::create_document(c, "study", None, &title, &doc, &tags))?;
    let n: usize = sections.iter().map(|s| s["questions"].as_array().map_or(0, Vec::len)).sum();
    Ok(finish(dir, &["documents", "tags"], json!({ "created": { "documentId": d.id, "kind": "study", "title": d.title, "passage": label(s.from, s.to, lang), "edition": version, "questions": n } }), undo_id))
}

fn create_sermon(ctx: &Context, dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let title = short(&need_str(args, "title")?, 200);
    let passage = match str_arg(args, "reference") {
        Some(_) => Some(span_of(ctx, &one_ref(args, "reference", lang)?, 2000)),
        None => None,
    };
    let version = match (opt_edition(ctx, args)?, passage) {
        (Some(v), _) => v,
        (None, Some(_)) => tools::default_edition(lang).to_string(),
        (None, None) => String::new(),
    };
    let points = args.get("points").and_then(Value::as_array).cloned().unwrap_or_default();
    if points.is_empty() || points.len() > MAX_POINTS {
        return Err(ToolError::new(format!("give 1 to {MAX_POINTS} points")));
    }
    let mut items = Vec::new();
    for (i, p) in points.iter().enumerate() {
        let text = p.get("text").and_then(Value::as_str).unwrap_or("").trim().to_string();
        let kind = p.get("kind").and_then(Value::as_str).filter(|k| ["point", "passage", "illustration", "note"].contains(k)).unwrap_or("point");
        let level = p.get("level").and_then(Value::as_u64).unwrap_or(0).min(3);
        let mut ranges = Vec::new();
        if let Some(r) = p.get("references").and_then(Value::as_str).filter(|r| !r.trim().is_empty()) {
            for q in refs::parse(r, lang)?.iter().take(12) {
                let s = span_of(ctx, q, 2000);
                ranges.push(json!({ "canonFrom": s.from, "canonTo": s.to }));
            }
        }
        items.push(json!({ "id": format!("mcp{}", i + 1), "kind": kind, "level": level, "text": text, "refs": ranges }));
    }
    let doc = json!({
        "type": "sermon",
        "passage": passage.map(|s| json!({ "canonFrom": s.from, "canonTo": s.to })),
        "version": version,
        "lang": lang.code(),
        "items": items,
    });
    let tags = tags_arg(args).unwrap_or_default();
    let mut c = open_rw(dir)?;
    let (d, undo_id) = journaled_mut(&mut c, Act::new("undo.mcp.sermon").arg("title", title.clone()), |c| model::create_document(c, "sermon", None, &title, &doc, &tags))?;
    Ok(finish(dir, &["documents", "tags"], json!({ "created": { "documentId": d.id, "kind": "sermon", "title": d.title, "points": items.len(), "passage": passage.map(|s| label(s.from, s.to, lang)) } }), undo_id))
}

/// Splits a verse for slides at sentence ends, then at spaces (`splitLongText` in `deck.ts`).
fn split_slide_text(text: &str) -> Vec<String> {
    let text = text.trim();
    if text.chars().count() <= SLIDE_CHARS {
        return vec![text.to_string()];
    }
    let mut pieces: Vec<String> = Vec::new();
    let mut cur = String::new();
    for word in text.split_whitespace() {
        cur.push_str(word);
        cur.push(' ');
        if word.ends_with(['.', '!', '?', ';', ':']) {
            pieces.push(cur.trim().to_string());
            cur.clear();
        }
    }
    if !cur.trim().is_empty() {
        pieces.push(cur.trim().to_string());
    }
    let mut out: Vec<String> = Vec::new();
    let mut acc = String::new();
    let push_word = |acc: &mut String, out: &mut Vec<String>, w: &str| {
        if !acc.is_empty() && acc.chars().count() + 1 + w.chars().count() > SLIDE_CHARS {
            out.push(std::mem::take(acc));
        }
        if !acc.is_empty() {
            acc.push(' ');
        }
        acc.push_str(w);
    };
    for piece in pieces {
        if !acc.is_empty() && acc.chars().count() + 1 + piece.chars().count() <= SLIDE_CHARS {
            acc.push(' ');
            acc.push_str(&piece);
        } else if piece.chars().count() <= SLIDE_CHARS {
            if !acc.is_empty() {
                out.push(std::mem::take(&mut acc));
            }
            acc = piece;
        } else {
            for w in piece.split_whitespace() {
                push_word(&mut acc, &mut out, w);
            }
        }
    }
    if !acc.is_empty() {
        out.push(acc);
    }
    out
}

fn create_slide_deck(ctx: &Context, dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let title = short(&need_str(args, "title")?, 200);
    let subtitle = str_arg(args, "subtitle").map(|s| short(&s, 300)).unwrap_or_default();
    let now = user::now_ms();
    let mut n = 0u64;
    let mut id = || {
        n += 1;
        format!("mcp-{now:x}-{n}")
    };
    let mut slides_out = vec![json!({ "id": id(), "kind": "title", "notes": "", "title": title, "subtitle": subtitle })];
    if let Some(points) = args.get("outline").and_then(Value::as_array) {
        let items: Vec<String> = points.iter().filter_map(Value::as_str).map(|s| short(s, 200)).filter(|s| !s.is_empty()).take(20).collect();
        if !items.is_empty() {
            let heading = match lang {
                Lang::De => "Gliederung",
                Lang::Pl => "Plan",
                _ => "Outline",
            };
            slides_out.push(json!({ "id": id(), "kind": "outline", "notes": "", "title": heading, "items": items, "active": null, "numbered": true }));
        }
    }
    let mut verse_count = 0usize;
    if str_arg(args, "reference").is_some() {
        let store = store(ctx)?;
        let list = parse_refs(args, "reference", lang)?;
        let chapters: i64 = list.iter().map(Passage::chapter_count).sum();
        if chapters > tools::MAX_CHAPTERS {
            return Err(ToolError::new(format!("at most {} chapters of verse slides per deck", tools::MAX_CHAPTERS)));
        }
        let code = edition_or_default(ctx, args, lang)?;
        let info = tools::edition(ctx, store, &code)?.clone();
        for p in &list {
            let rows = store.with(bible::locate_version(&info.code), |c| guide::verses_in(c, &info.code, p.canon_from(), p.canon_to(), MAX_DECK_VERSES + 1))?;
            for v in rows {
                verse_count += 1;
                if verse_count > MAX_DECK_VERSES {
                    return Err(ToolError::new(format!("at most {MAX_DECK_VERSES} verses per deck")));
                }
                let multi = p.chapter_from != p.chapter_to;
                let parts = split_slide_text(&v.text);
                let count = parts.len();
                for (i, text) in parts.into_iter().enumerate() {
                    slides_out.push(json!({
                        "id": id(),
                        "kind": "verse",
                        "notes": "",
                        "text": text,
                        "reference": label(v.canon_id, v.canon_id, lang),
                        "edition": info.title,
                        "verseLabel": if multi { format!("{}{}{}", v.chapter, if matches!(lang, Lang::En) { ':' } else { ',' }, v.verse) } else { v.verse.to_string() },
                        "source": { "version": info.code, "canonIds": [v.canon_id], "book": v.book, "chapter": v.chapter, "verse": v.verse },
                        "part": if count > 1 { json!({ "index": i + 1, "count": count }) } else { Value::Null },
                        "protected": false,
                    }));
                }
            }
        }
    }
    let deck_id = format!("deck-mcp-{now:x}");
    let deck = json!({ "version": 1, "id": deck_id, "title": title, "style": "paper", "theme": "socinus", "format": "16:9", "slides": slides_out, "createdAt": now, "updatedAt": now });
    let decks = dir.join("slides");
    std::fs::create_dir_all(&decks).map_err(|e| ToolError::new(e.to_string()))?;
    slides::save_deck_in(&decks, &deck_id, deck)?;
    Ok(json!({
        "created": { "deckId": deck_id, "title": title, "slides": slides_out.len(), "verses": verse_count },
        "undo": "Slide decks are files, not entries of the undo history: the user can delete this deck in the Slides panel.",
        "note": "Open the Slides panel in Socinus Studio to see the deck (it is listed when the panel loads its decks)."
    }))
}

fn add_memory_verse(ctx: &Context, dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let p = one_ref(args, "reference", lang)?;
    let s = span_of(ctx, &p, MAX_VERSES);
    let version = edition_or_default(ctx, args, lang)?;
    let deck = str_arg(args, "deck").map(|d| short(&d, memory::MAX_DECK)).unwrap_or_default();
    let anchor = bible_anchor(None, s);
    let shown = bible_anchor(Some(version.clone()), s);
    let mut c = open_rw(dir)?;
    let (v, undo_id) = journaled(&mut c, Act::new("undo.mcp.memory").anchor(&shown).arg("deck", deck.clone()), |tx| memory::add(tx, &anchor, &version, &deck, local_day()))?;
    Ok(finish(dir, &["memory"], json!({ "memoryVerseId": v.id, "reference": label(v.canon_from, v.canon_to, lang), "edition": v.version, "deck": v.deck }), undo_id))
}

fn add_prayer_item(ctx: &Context, dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let title = short(&need_str(args, "title")?, 200);
    let body = opt_text(args, "text")?;
    let schedule = str_arg(args, "schedule").unwrap_or_else(|| "none".into());
    let refs_list = if str_arg(args, "references").is_some() { anchors_of(ctx, args, "references", lang)? } else { Vec::new() };
    if refs_list.len() > prayer::MAX_REFS {
        return Err(ToolError::new(format!("at most {} references per entry", prayer::MAX_REFS)));
    }
    let mut c = open_rw(dir)?;
    let lists = prayer::lists(&c)?;
    // Some(id) = existing list, None = create one named `new_name`.
    let (list_id, new_name) = match id_or_name(args, "list") {
        Some(IdOrName::Id(id)) => (Some(lists.iter().find(|l| l.id == id).ok_or_else(|| ToolError::new(format!("no prayer list with id {id} (see my_lists)")))?.id), None),
        Some(IdOrName::Name(n)) => match lists.iter().find(|l| l.name.trim().eq_ignore_ascii_case(&n)) {
            Some(l) => (Some(l.id), None),
            None => (None, Some(short(&n, 200))),
        },
        None => match lists.first() {
            Some(l) => (Some(l.id), None),
            None => (None, Some(match lang { Lang::De => "Gebetsliste", Lang::Pl => "Lista modlitewna", _ => "Prayer list" }.to_string())),
        },
    };
    let input = prayer::ItemInput { title: title.clone(), body, schedule, refs: refs_list };
    let (item, undo_id) = journaled(&mut c, Act::new("undo.mcp.prayer").arg("title", short(&title, 80)), |tx| {
        let id = match (list_id, &new_name) {
            (Some(id), _) => id,
            (None, Some(name)) => prayer::create_list(tx, name)?.id,
            (None, None) => unreachable!("a list is chosen or named above"),
        };
        prayer::create_item(tx, id, &input)
    })?;
    Ok(finish(dir, &["prayer"], json!({ "prayerItemId": item.id, "listId": item.list_id, "createdList": new_name, "title": item.title, "schedule": item.schedule }), undo_id))
}

fn set_reading_plan_day(dir: &Path, args: &Args) -> Out {
    let plan = need_str(args, "plan")?;
    let day = int_arg(args, "day").ok_or_else(|| ToolError::new("argument \"day\" is required"))?;
    if day < 1 || day > plans::MAX_DAY {
        return Err(ToolError::new(format!("day must be between 1 and {}", plans::MAX_DAY)));
    }
    let done = bool_arg(args, "done", true);
    let mut c = open_rw(dir)?;
    plans::get(&c, &plan).map_err(|_| ToolError::new(format!("the plan \"{plan}\" is not started; my_lists shows the plans in progress")))?;
    // The chapters the day finishes count in the reading progress, in the same undo step, as when
    // the user ticks the day (`user_plan_mark`); a custom plan's days come from its spec.
    let chapters = super::study::plan_day_chapters(&c, &plan, day);
    let act = Act::new(if done { "undo.mcp.plan-mark" } else { "undo.mcp.plan-unmark" }).arg("plan", plan.clone()).arg("day", day);
    let ((p, counted), undo_id) = journaled(&mut c, act, |tx| {
        let p = plans::set_day(tx, &plan, day, done)?;
        let n = user::reading::plan_day(tx, &plan, day, done, chapters.as_deref().unwrap_or_default())?;
        Ok((p, n))
    })?;
    let mut out = json!({ "planId": p.plan_id, "day": day, "done": done, "daysDone": p.completed.len() });
    match (&chapters, done) {
        (_, false) => out["readingsRemoved"] = json!(counted),
        (Some(list), true) => out["chaptersCounted"] = json!({ "chapters": list.len(), "readingsAdded": counted }),
        (None, true) => out["note"] = json!("This day has no chapters this version can count (a plan of a newer version); they count when the day is ticked in the app."),
    }
    Ok(finish(dir, &["plans", "reading"], out, undo_id))
}

// ---------------------------------------------------------------------------------------------
// Control tools

/// Percent-encodes everything but unreserved characters (query values of a link).
fn pct(s: &str) -> String {
    s.bytes()
        .map(|b| if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

fn open_link(ctx: &Context, dir: &Path, args: &Args) -> Result<String, ToolError> {
    let lang = lang_arg(args);
    let given: Vec<&str> = ["reference", "strong", "work", "dossier", "documentId", "search"].into_iter().filter(|k| args.get(*k).is_some_and(|v| !v.is_null())).collect();
    if given.len() != 1 {
        return Err(ToolError::new("give exactly one of reference, strong, work, dossier, documentId or search"));
    }
    Ok(match given[0] {
        "reference" => {
            let p = one_ref(args, "reference", lang)?;
            let s = span_of(ctx, &p, 2000);
            let link = refs::from_canon_range(s.from, s.to).link();
            match opt_edition(ctx, args)? {
                Some(v) => format!("{link}?v={}", pct(&v)),
                None => link,
            }
        }
        "strong" => {
            let (testament, n) = tools::parse_strong(&need_str(args, "strong")?).ok_or_else(|| ToolError::new("strong must look like G26 or H430"))?;
            format!("socinusstudio://word/{}{n}", if testament == "OT" { "H" } else { "G" })
        }
        "work" => {
            let (slug, wlang) = match id_or_name(args, "work") {
                Some(IdOrName::Id(id)) => {
                    let w = ctx.work(store(ctx)?, id).ok_or_else(|| ToolError::new(format!("no work with id {id} (see list_works)")))?;
                    (w.slug, Some(w.lang))
                }
                Some(IdOrName::Name(slug)) => (slug, str_arg(args, "lang")),
                None => return Err(ToolError::new("work must be a slug or an id")),
            };
            if !slug.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') || slug.len() > 200 {
                return Err(ToolError::new("invalid work slug (see list_works)"));
            }
            let mut link = format!("socinusstudio://work/{slug}");
            if let Some(l) = wlang {
                link.push_str(&format!("?lang={}", pct(&l)));
            }
            if let Some(b) = int_arg(args, "block").filter(|b| *b > 0) {
                link.push_str(&format!("#b{b}"));
            }
            link
        }
        "dossier" => {
            let id = need_str(args, "dossier")?;
            if id.len() > 64 || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
                return Err(ToolError::new("invalid dossier id (see dispute_dossier)"));
            }
            format!("socinusstudio://dossier/{id}")
        }
        "documentId" => {
            let id = int_arg(args, "documentId").ok_or_else(|| ToolError::new("documentId must be a number"))?;
            let c = open_ro(dir)?;
            model::get_document(&c, id).map_err(|_| ToolError::new(format!("no document with id {id} (see my_notes)")))?;
            let uid: Option<String> =
                c.query_row("SELECT uid FROM item_uid WHERE owner = 'document' AND owner_id = ?1", [id], |r| r.get(0)).optional().map_err(sql)?;
            let uid = match uid {
                Some(u) => u,
                // The same stable id the app's own document links create.
                None => user::pack::ensure_uid(&open_rw(dir)?, "document", id)?,
            };
            format!("socinusstudio://note/{uid}")
        }
        _ => {
            let q = need_str(args, "search")?;
            if q.chars().count() > 200 {
                return Err(ToolError::new("the search query is too long (at most 200 characters)"));
            }
            let scope = match str_arg(args, "scope").as_deref() {
                Some("works") => "&in=works",
                Some("bible") => "&in=bible",
                _ => "",
            };
            format!("socinusstudio://search?q={}{scope}", pct(&q))
        }
    })
}

fn open_in_app(ctx: &Context, dir: &Path, args: &Args) -> Out {
    let url = open_link(ctx, dir, args)?;
    if !bridge::app_running(dir) {
        return Err(ToolError::new(APP_CLOSED));
    }
    if !bridge::send(dir, &bridge::Request::Open { url: url.clone() }).map_err(|e| ToolError::new(e.to_string()))? {
        return Err(ToolError::new(APP_CLOSED));
    }
    Ok(json!({ "sent": url, "note": "Socinus Studio shows it in its front window within a second. Passages and works may first show an \"Open\" button there: the app asks before it loads protected text." }))
}

/// File name from a title (as `fileName` in `src/app/docExport.ts`).
fn file_name(title: &str) -> String {
    let stem: String = title.chars().map(|c| if c.is_alphanumeric() || c == ' ' || c == '-' { c } else { '_' }).take(80).collect();
    let stem = stem.trim();
    format!("{}.pdf", if stem.is_empty() { "Socinus-Studio" } else { stem })
}

/// Where `export_pdf` writes: inside the home folder only, never over an existing file.
fn export_target(ctx: &Context, wanted: Option<String>, title: &str) -> Result<PathBuf, ToolError> {
    let home = ctx.home.clone().ok_or_else(|| ToolError::new("no home folder"))?;
    let home = home.canonicalize().unwrap_or(home);
    let base = ctx.documents.clone().unwrap_or_else(|| home.join("Documents")).join("Socinus Studio");
    let mut path = match wanted {
        None => base.join(file_name(title)),
        Some(w) => {
            // Checked on the string as given: joined to a verbatim home folder (`\\?\C:\…`, what
            // `canonicalize` returns on Windows) `..` is resolved instead of kept as a component.
            if w.split(['/', '\\']).any(|c| c == "..") {
                return Err(ToolError::new("the path must not contain \"..\""));
            }
            let p = match w.strip_prefix("~/").or_else(|| w.strip_prefix("~\\")) {
                Some(rest) => home.join(rest),
                None if w == "~" => home.clone(),
                None => PathBuf::from(&w),
            };
            let p = if p.is_relative() { base.join(p) } else { p };
            if p.components().any(|c| matches!(c, Component::ParentDir)) {
                return Err(ToolError::new("the path must not contain \"..\""));
            }
            // A network share (`\\server\share`, also behind `~/`) is refused before the file
            // system is asked anything: on Windows merely looking at it opens a session with the
            // user's credentials, to a server the caller names.
            if !crate::commands::approved::local(&p) && !p.starts_with(&home) && !p.starts_with(&base) {
                return Err(ToolError::new(format!("PDFs can only be saved inside the home folder ({})", home.display())));
            }
            if p.is_dir() || w.ends_with('/') || w.ends_with('\\') {
                p.join(file_name(title))
            } else {
                p
            }
        }
    };
    match path.extension().and_then(|e| e.to_str()) {
        Some(e) if e.eq_ignore_ascii_case("pdf") => {}
        None => {
            path.set_extension("pdf");
        }
        Some(_) => return Err(ToolError::new("the file must end in .pdf")),
    }
    let parent = path.parent().ok_or_else(|| ToolError::new("invalid path"))?.to_path_buf();
    // The nearest existing folder must lie inside the home folder before anything is created.
    let mut probe = parent.clone();
    while !probe.exists() {
        probe = probe.parent().ok_or_else(|| ToolError::new("invalid path"))?.to_path_buf();
    }
    let inside = |p: &Path| p.canonicalize().is_ok_and(|c| c.starts_with(&home));
    if !inside(&probe) {
        return Err(ToolError::new(format!("PDFs can only be saved inside the home folder ({})", home.display())));
    }
    std::fs::create_dir_all(&parent).map_err(|e| ToolError::new(e.to_string()))?;
    if !inside(&parent) {
        return Err(ToolError::new(format!("PDFs can only be saved inside the home folder ({})", home.display())));
    }
    if let Some(data) = &ctx.data_dir {
        if parent.canonicalize().ok().zip(data.canonicalize().ok()).is_some_and(|(p, d)| p.starts_with(d)) {
            return Err(ToolError::new("PDFs are not saved into the app's data folder"));
        }
    }
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("Socinus-Studio").to_string();
    let parent = parent.canonicalize().unwrap_or(parent);
    let mut target = parent.join(format!("{stem}.pdf"));
    let mut n = 2;
    while target.exists() {
        if n > 99 {
            return Err(ToolError::new("too many files with this name; give another path"));
        }
        target = parent.join(format!("{stem} ({n}).pdf"));
        n += 1;
    }
    Ok(target)
}

fn pdf_lang(lang: Lang) -> &'static str {
    lang.code()
}

fn export_pdf(ctx: &Context, dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let content = store(ctx)?;
    let has_ref = args.get("reference").is_some_and(|v| !v.is_null());
    let has_doc = args.get("documentId").is_some_and(|v| !v.is_null());
    if has_ref == has_doc {
        return Err(ToolError::new("give either \"reference\" or \"documentId\""));
    }
    let paper = str_arg(args, "paper").unwrap_or_else(|| "a4".into()).to_lowercase();
    if !["a4", "a5", "letter"].contains(&paper.as_str()) {
        return Err(ToolError::new("paper must be a4, a5 or letter"));
    }
    let options: PdfOptions =
        serde_json::from_value(json!({ "paper": paper, "marginMm": 22.0, "fontSize": 10.5, "columns": 1, "toc": false, "lang": pdf_lang(lang) })).map_err(|e| ToolError::new(e.to_string()))?;
    let (template, data, title): (Template, Value, String) = if has_ref {
        let list = parse_refs(args, "reference", lang)?;
        let chapters: i64 = list.iter().map(Passage::chapter_count).sum();
        if chapters > MAX_PDF_CHAPTERS {
            return Err(ToolError::new(format!("at most {MAX_PDF_CHAPTERS} chapters per PDF")));
        }
        let mut editions: Vec<String> = match args.get("editions").and_then(Value::as_array) {
            Some(list) => list.iter().filter_map(Value::as_str).map(|e| edition_code(ctx, e)).collect::<Result<_, _>>()?,
            None => vec![edition_or_default(ctx, args, lang)?],
        };
        editions.dedup();
        if editions.is_empty() || editions.len() > 3 {
            return Err(ToolError::new("give 1 to 3 editions"));
        }
        let passages: Vec<Value> = list.iter().map(|p| json!({ "from": p.canon_from(), "to": p.canon_to() })).collect();
        let title = str_arg(args, "title").map(|t| short(&t, 200)).unwrap_or_else(|| list.iter().take(3).map(|p| p.label(lang)).collect::<Vec<_>>().join("; "));
        let template = if editions.len() > 1 { Template::Comparison } else { Template::StudyFolder };
        let data = json!({ "title": title, "passages": passages, "versions": editions, "crossRefs": bool_arg(args, "crossReferences", false), "workQuotes": false });
        (template, data, title)
    } else {
        let id = int_arg(args, "documentId").ok_or_else(|| ToolError::new("documentId must be a number"))?;
        let c = open_ro(dir)?;
        let d = model::get_document(&c, id).map_err(|_| ToolError::new(format!("no document with id {id} (see my_notes)")))?;
        let data = match d.kind.as_str() {
            "study" => {
                let s = &d.doc;
                let asked = |q: &&Value| q.get("anchor").is_some_and(|a| !a.is_null()) || q.get("text").and_then(Value::as_str).is_some_and(|t| !t.trim().is_empty());
                let sections: Vec<Value> = s["sections"]
                    .as_array()
                    .map(Vec::as_slice)
                    .unwrap_or(&[])
                    .iter()
                    .map(|sec| {
                        let qs: Vec<Value> = sec["questions"].as_array().map(Vec::as_slice).unwrap_or(&[]).iter().filter(asked).map(|q| json!({ "text": q["text"], "answer": q["answer"], "anchor": q["anchor"], "label": q["label"] })).collect();
                        json!({ "title": sec["title"], "questions": qs })
                    })
                    .filter(|sec| sec["questions"].as_array().is_some_and(|q| !q.is_empty()))
                    .collect();
                json!({
                    "title": d.title,
                    "passages": [{ "from": s["passage"]["canonFrom"], "to": s["passage"]["canonTo"] }],
                    "versions": [s["version"]],
                    "noteLines": s["noteLines"],
                    "study": { "leader": bool_arg(args, "leader", true), "intro": s["intro"], "sections": sections, "quotes": s["quotes"] },
                })
            }
            "sermon" => {
                let s = &d.doc;
                let outline: Vec<Value> = s["items"]
                    .as_array()
                    .map(Vec::as_slice)
                    .unwrap_or(&[])
                    .iter()
                    .filter(|i| i["text"].as_str().is_some_and(|t| !t.trim().is_empty()) || i["refs"].as_array().is_some_and(|r| !r.is_empty()))
                    .map(|i| {
                        let refs: Vec<Value> = i["refs"].as_array().map(Vec::as_slice).unwrap_or(&[]).iter().map(|r| json!({ "from": r["canonFrom"], "to": r["canonTo"] })).collect();
                        json!({ "text": i["text"], "level": i["level"], "kind": i["kind"], "refs": refs })
                    })
                    .collect();
                let passages: Vec<Value> = s["passage"].as_object().map(|p| vec![json!({ "from": p["canonFrom"], "to": p["canonTo"] })]).unwrap_or_default();
                let versions: Vec<Value> = s["version"].as_str().filter(|v| !v.is_empty()).map(|v| vec![json!(v)]).unwrap_or_default();
                json!({ "title": d.title, "passages": passages, "versions": versions, "outline": outline, "noteLines": 4 })
            }
            _ => {
                let mut blocks = Vec::new();
                pdf_blocks(&d.doc, 0, false, &mut blocks);
                json!({ "title": d.title, "passages": [], "versions": [], "blocks": blocks })
            }
        };
        let template = match d.kind.as_str() {
            "study" => Template::Handout,
            "sermon" => Template::Sermon,
            _ => Template::Document,
        };
        (template, data, d.title)
    };
    let data: PdfData = serde_json::from_value(data).map_err(|e| ToolError::new(format!("PDF data: {e}")))?;
    let target = export_target(ctx, str_arg(args, "path"), &title)?;
    // Counted by the export rule like the app's PDF export (`ExportKind::Pdf`).
    let doc = pdf::data::build(content, template, &data, &options, Mode::Export)?;
    let typeset = pdf::typeset(template, &doc)?;
    let bytes = pdf::to_pdf(&typeset)?;
    let mut file = std::fs::OpenOptions::new().write(true).create_new(true).open(&target).map_err(|e| ToolError::new(format!("{}: {e}", target.display())))?;
    std::io::Write::write_all(&mut file, &bytes).map_err(|e| ToolError::new(e.to_string()))?;
    let truncated = doc["truncated"].as_bool().unwrap_or(false);
    let limited = doc["limited"].as_bool().unwrap_or(false);
    let mut out = json!({
        "path": target.to_string_lossy(),
        "pages": typeset.pages().len(),
        "bytes": bytes.len(),
        "template": template.label_key(),
        "truncated": truncated,
        "limited": limited,
    });
    if truncated || limited {
        out["note"] = json!("Protected text was shortened by the app's export rule (at most 40 chapters, 30,000 characters and 25 % of a work per export, with an hourly and daily budget shared with the app). The PDF says so and cites the full passage.");
    }
    Ok(out)
}

// ---------------------------------------------------------------------------------------------
// Dispatch

/// Runs one acting tool; the switches were checked by `tools::call`.
pub fn call(ctx: &Context, name: &str, args: &Args) -> Out {
    let dir = data_dir(ctx)?;
    match name {
        "list_highlight_colors" => list_highlight_colors(dir),
        "my_lists" => my_lists(dir),
        "highlight_verses" => highlight_verses(ctx, dir, args),
        "remove_highlights" => remove_highlights(ctx, dir, args),
        "add_note" => add_note(ctx, dir, args),
        "update_note" => update_note(ctx, dir, args),
        "create_note_document" => create_note_document(dir, args),
        "append_to_document" => append_to_document(dir, args),
        "add_bookmark" => add_bookmark(ctx, dir, args),
        "create_verse_list" => create_verse_list(ctx, dir, args),
        "add_to_verse_list" => add_to_verse_list(ctx, dir, args),
        "create_study" => create_study(ctx, dir, args),
        "create_sermon" => create_sermon(ctx, dir, args),
        "create_slide_deck" => create_slide_deck(ctx, dir, args),
        "add_memory_verse" => add_memory_verse(ctx, dir, args),
        "add_prayer_item" => add_prayer_item(ctx, dir, args),
        "set_reading_plan_day" => set_reading_plan_day(dir, args),
        "open_in_app" => open_in_app(ctx, dir, args),
        "export_pdf" => export_pdf(ctx, dir, args),
        other => Err(ToolError::new(format!("unknown tool {other}"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_becomes_note_blocks() {
        let blocks = blocks_from_text("# Grace\nFirst line\nsame paragraph\n\n- one\n- two\n1. first\n2. second\n> quoted\n## Sub");
        let kinds: Vec<&str> = blocks.iter().map(|b| b["type"].as_str().unwrap()).collect();
        assert_eq!(kinds, vec!["heading", "paragraph", "bulletList", "orderedList", "blockquote", "heading"]);
        assert_eq!(blocks[0]["attrs"]["level"], 1);
        assert_eq!(blocks[1]["content"][0]["text"], "First line same paragraph");
        assert_eq!(blocks[2]["content"].as_array().unwrap().len(), 2);
        assert_eq!(blocks[5]["attrs"]["level"], 2);
        // The sanitizer of the app accepts it unchanged.
        let doc = json!({ "type": "doc", "content": blocks });
        assert_eq!(crate::user::doc::sanitize(&doc).unwrap().0, doc);
        let mut pdf = Vec::new();
        pdf_blocks(&doc, 0, false, &mut pdf);
        let kinds: Vec<&str> = pdf.iter().map(|b| b["kind"].as_str().unwrap()).collect();
        assert_eq!(kinds, vec!["heading", "paragraph", "bullet", "bullet", "ordered", "ordered", "quote", "heading"]);
        assert_eq!(pdf[5]["text"], "2. second");
    }

    #[test]
    fn long_verses_are_split_for_slides() {
        assert_eq!(split_slide_text("Short."), vec!["Short."]);
        let long = "In the beginning was the Word, and the Word was with God, and the Word was God. ".repeat(6);
        let parts = split_slide_text(&long);
        assert!(parts.len() > 1);
        assert!(parts.iter().all(|p| p.chars().count() <= SLIDE_CHARS), "{parts:?}");
        assert_eq!(parts.join(" ").split_whitespace().count(), long.split_whitespace().count());
    }

    #[test]
    fn query_values_are_percent_encoded() {
        assert_eq!(pct("Gott & Welt?"), "Gott%20%26%20Welt%3F");
        assert_eq!(file_name("Römer 8: Gnade/Recht"), "Römer 8_ Gnade_Recht.pdf");
    }

    /// `export_pdf` writes inside the home folder only, in any spelling of it (Windows: another
    /// case, backslashes), and never asks the file system about a network share.
    #[test]
    fn export_targets_stay_inside_the_home_folder() {
        let root = std::env::temp_dir().join(format!("sozzini-export-target-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let home = root.join("Home");
        std::fs::create_dir_all(home.join("Desktop")).unwrap();
        let ctx = Context::new(None, String::new(), Some(root.join("data"))).with_home(home.clone());
        let canonical = home.canonicalize().unwrap();
        let target = |w: &str| export_target(&ctx, Some(w.to_string()), "Grace");
        let refused = |w: &str| {
            let e = target(w).unwrap_err().0;
            assert!(e.contains("home folder"), "{w}: {e}");
        };
        assert_eq!(target("~/Desktop/").unwrap(), canonical.join("Desktop").join("Grace.pdf"));
        assert_eq!(target("~/Desktop/x").unwrap(), canonical.join("Desktop").join("x.pdf"));
        assert_eq!(export_target(&ctx, None, "Grace").unwrap(), canonical.join("Documents").join("Socinus Studio").join("Grace.pdf"));
        let inside = home.join("Desktop").join("y.pdf");
        assert_eq!(target(inside.to_str().unwrap()).unwrap(), canonical.join("Desktop").join("y.pdf"));
        refused(root.join("elsewhere.pdf").to_str().unwrap());
        refused("//server/share/x.pdf");
        // `..` in any spelling, also where joining to the canonical home would resolve it.
        for w in ["~/../x.pdf", "~\\..\\x.pdf", "~/Desktop/../../x.pdf", "../x.pdf"] {
            assert!(target(w).unwrap_err().0.contains(".."), "{w}");
        }
        #[cfg(windows)]
        {
            refused("\\\\server\\share\\x.pdf");
            // Another case and separator of the home folder is the home folder (NTFS ignores case).
            let upper = inside.to_str().unwrap().to_uppercase().replace('\\', "/");
            assert_eq!(target(&upper).unwrap(), canonical.join("Desktop").join("Y.pdf"));
            // A share named behind `~/` or as a device path is refused, too.
            refused("~/\\\\server\\share\\x.pdf");
            refused("\\\\?\\UNC\\server\\share\\x.pdf");
            refused("C:\\Windows\\x.pdf");
        }
        let _ = std::fs::remove_dir_all(&root);
    }
}
