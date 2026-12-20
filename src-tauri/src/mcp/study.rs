//! MCP tools for the study features of 0.4/0.5 (FEATURES B7 of the feature queue): verse lists with
//! notes, headings and smart lists, own topic paths, the illustration library, sermon outlines and
//! run sheets, the preaching log, the vocabulary trainer, Bible quizzes, own cross references and
//! chains, reading progress, and echoes in the library.
//!
//! # Switches
//! - **Reading** the user's own study data needs "Allow AI access" plus "Notes and highlights"
//!   (`userData`), like `my_notes` ([`is_read`]; gate `Gate::UserData`).
//! - **Writing** needs "Allow changes to my data" (`allowWrite`), like every other write tool
//!   ([`is_write`]; gate `Gate::Write`).
//! - `library_echoes` reads the library only (no user data): "Allow AI access" is enough, as for
//!   `cited_answer`.
//!
//! # Same path as the app
//! Every tool calls the same model functions as the app's commands (`user::lists`,
//! `user::topicpaths`, `user::illustrations`, `user::preaching`, `user::trainer`, `user::quiz`,
//! `user::crosslinks`, `user::reading`, `commands::quiz::generate`, `commands::echoes::*_in`), on the
//! connections of [`super::write`]: writes run inside `undo::action` (one entry "AI (MCP): …" in the
//! history, arg `origin: "mcp"`), with the app's validation, the undo journal and the sync capture;
//! the running app is told through the bridge.
//!
//! # Bounds and protection
//! Every input is checked against the tool's JSON schema first ([`validate`]: unknown fields,
//! types, lengths, ranges and list sizes); no tool takes SQL or a file path. Every list result is
//! paged (at most [`MAX_PAGE`] rows) and long own texts are cut, so a result stays far below
//! `tools::MAX_OUTPUT_CHARS`. No result contains protected text: user data holds references and the
//! user's own words, quiz verses come from free editions only (`quiz::free_edition`), and echoes go
//! through `commands::echoes` exactly as in the app (excerpts ≤ 300 characters, ≤ 20 per call, ≤ 30
//! per source, every excerpt charged to `guard::check_read(Excerpt)` there). Work excerpts of
//! `saved_searches` and `library_echoes` are also charged to the export budget
//! (`tools::charge_excerpts`), like those of `search_works`.

use std::collections::HashMap;
use std::path::Path;
use std::sync::OnceLock;

use rusqlite::{Connection, OptionalExtension};
use serde_json::{json, Value};

use super::refs::{self, Lang, Passage};
use super::tools::{self, cap, int_arg, lang_arg, lang_prop, need_str, object, str_arg, Args, Out, ToolDef, ToolError};
use super::write::{self, bible_anchor, finish, journaled, journaled_mut, open_rw, short, span_of, IdOrName};
use super::Context;
use crate::commands::{echoes, quiz as quizgen, search, semantic};
use crate::content::{ContentStore, Db};
use crate::user::undo::Act;
use crate::user::{self, crosslinks as xl, illustrations, lists, memory, model, preaching, quiz, reading, searches, structured, topicpaths, trainer, Anchor};

/// Rows of one page of any list result.
pub const MAX_PAGE: usize = 50;
/// Characters of a long own text (notes, comments, bodies) in a list row.
const ROW_TEXT: usize = 600;
/// Characters of a long own text when one item is read.
const ITEM_TEXT: usize = 4_000;
/// Highest `offset` of a paged call.
const MAX_OFFSET: i64 = 100_000;
/// Passages of a reference argument of these tools.
const MAX_REFS: usize = 50;
/// Stations one `create_topic_path` call may add.
const MAX_STATIONS: usize = 50;
/// Verse references of one page of a saved Bible or Strong search.
const MAX_SEARCH_PAGE: usize = 50;
/// Hits of one page of a saved works or meaning search (short cited excerpts, as `search_works`).
const MAX_SEARCH_EXCERPTS: usize = 8;
/// Hits fetched per search call while a search smart list is evaluated (the app's page size).
const SMART_SEARCH_PAGE: i64 = 100;
const GRAMMAR_IN_APP: &str = "a grammar search runs in the app's Search panel only (its query builder lives there); open it there";
/// Passages one `create_chain` call may add.
const MAX_CHAIN_PASSAGES: usize = 50;
/// Memory verses one `remove_memory_verses` call may remove.
const MAX_MEMORY_REMOVE: usize = 100;
/// Interval from which a memory verse counts as learned (`statusOf` in `src/panels/memory/practice.ts`).
const LEARNED_DAYS: i64 = 21;
/// Run sheet cues (as `src/panels/sermon/runsheet.ts`, checked again by `user::structured`):
/// longest title and notes, most passages, the kinds and their default length in seconds.
const CUE_TITLE: usize = 300;
const CUE_NOTES: usize = 4_000;
const CUE_REFS: usize = 12;
const CUE_KINDS: [&str; 6] = ["song", "prayer", "reading", "point", "illustration", "announcement"];
const CUE_DEFAULT_S: [u32; 6] = [240, 120, 90, 300, 90, 120];
/// Quiz questions per call (`commands::quiz::MAX_GEN_COUNT`).
const MAX_QUIZ: u32 = quizgen::MAX_GEN_COUNT;
const NO_UPDATE: &str = "Socinus Studio has to update your data first. Start the app once, then try again.";

/// Tools that read the user's own study data ("Notes and highlights").
const READ_TOOLS: [&str; 12] = [
    "verse_list",
    "topic_paths",
    "illustrations",
    "sermon_outline",
    "preaching_log",
    "trainer_stats",
    "quizzes",
    "own_cross_references",
    "chain",
    "reading_progress",
    "saved_searches",
    "memory_verses",
];
/// Tools that change the user's data ("Allow changes to my data").
const WRITE_TOOLS: [&str; 24] = [
    "set_verse_list_note",
    "add_verse_list_heading",
    "create_smart_list",
    "create_topic_path",
    "add_topic_path_station",
    "create_illustration",
    "add_preaching_log_entry",
    "create_quiz_draft",
    "create_cross_reference",
    "delete_cross_reference",
    "mark_chapters_read",
    "unmark_chapters_read",
    "create_chain",
    "update_chain",
    "delete_chain",
    "add_chain_passage",
    "update_chain_passage",
    "remove_chain_passage",
    "reorder_chain",
    "review_memory_verse",
    "remove_memory_verses",
    "add_run_sheet_cue",
    "update_run_sheet_cue",
    "remove_run_sheet_cue",
];

pub fn is_read(name: &str) -> bool {
    READ_TOOLS.contains(&name)
}

pub fn is_write(name: &str) -> bool {
    WRITE_TOOLS.contains(&name)
}

/// Every tool of this module (reading, writing and `library_echoes`).
pub fn is_study_tool(name: &str) -> bool {
    is_read(name) || is_write(name) || name == "library_echoes"
}

/// Tools that remove the user's data (`destructiveHint`).
pub fn is_destructive(name: &str) -> bool {
    matches!(name, "delete_cross_reference" | "unmark_chapters_read" | "delete_chain" | "remove_chain_passage" | "remove_memory_verses" | "remove_run_sheet_cue")
}

// ---------------------------------------------------------------------------------------------
// Definitions

fn s(max: usize, description: &str) -> Value {
    json!({ "type": "string", "maxLength": max, "description": description })
}

fn id(description: &str) -> Value {
    json!({ "type": "integer", "minimum": 1, "description": description })
}

fn id_or_name(description: &str) -> Value {
    json!({ "type": ["integer", "string"], "maxLength": 200, "minimum": 1, "description": description })
}

fn offset() -> Value {
    json!({ "type": "integer", "minimum": 0, "maximum": MAX_OFFSET, "description": "Rows to skip (paging; `next` of the previous result)." })
}

fn limit(max: usize) -> Value {
    json!({ "type": "integer", "minimum": 1, "maximum": max, "description": format!("Rows per call (at most {max}).") })
}

fn refs_prop(what: &str) -> Value {
    s(2_000, &format!("{what} Bible references in German, English or Polish notation, separated by \";\" (at most {MAX_REFS}), e.g. \"John 3:16; Rom 8\"."))
}

fn one_ref_prop(what: &str) -> Value {
    s(200, &format!("{what} One Bible passage, e.g. \"John 3:16-18\", \"Joh 3,16\", \"Ps 23\"."))
}

fn station_prop() -> Value {
    json!({
        "type": "object",
        "description": "One station: exactly one of reference, dossier or strong, plus own text.",
        "properties": {
            "reference": one_ref_prop("A Bible passage."),
            "dossier": s(64, "A dispute dossier id (see dispute_dossier)."),
            "strong": s(8, "A Strong number for a word station, e.g. G26 or H430."),
            "title": s(topicpaths::MAX_TITLE, "Own title (optional)."),
            "comment": s(topicpaths::MAX_COMMENT, "Own commentary (optional)."),
            "question": s(topicpaths::MAX_QUESTION, "A question for the group (optional).")
        },
        "additionalProperties": false
    })
}

pub fn definitions() -> Vec<ToolDef> {
    vec![
        // ---- reading the user's study data ----
        ToolDef {
            name: "verse_list",
            description: "One of the user's verse lists in display order: section headings and entries with reference, short label and longer note (list id or name from my_lists), or the passages of a smart list (smartList id; highlight, tag and author rules). Paged. Needs \"Notes and highlights\".",
            schema: object(
                json!({ "list": id_or_name("Verse list id or exact name."), "smartList": id("Smart list id (from create_smart_list)."), "offset": offset(), "limit": limit(MAX_PAGE * 2), "lang": lang_prop() }),
                &[],
            ),
        },
        ToolDef {
            name: "topic_paths",
            description: "The user's own topic paths: without id the list, with id one path with its stations in order (passages, dossiers, words, own commentary and questions). Paged. Needs \"Notes and highlights\".",
            schema: object(json!({ "id": id("Topic path id."), "offset": offset(), "limit": limit(MAX_PAGE), "lang": lang_prop() }), &[]),
        },
        ToolDef {
            name: "illustrations",
            description: "The user's illustration library (illustrations, stories, quotes for sermons): search by text, tag or passage, or one by id. Paged (at most 20). Needs \"Notes and highlights\".",
            schema: object(
                json!({ "id": id("Illustration id."), "query": s(illustrations::MAX_QUERY, "Text in title, body, source or tags."), "tag": s(illustrations::MAX_TAG, "One tag, exactly."), "reference": refs_prop("Only illustrations on these passages:"), "offset": offset(), "limit": limit(20), "lang": lang_prop() }),
                &[],
            ),
        },
        ToolDef {
            name: "sermon_outline",
            description: "A sermon of the user (documentId from my_notes): the outline (points with level, kind and references) or the run sheet of the service (cues with kind, title and planned minutes). Paged. Needs \"Notes and highlights\".",
            schema: object(
                json!({ "documentId": id("Sermon document id."), "part": { "type": "string", "enum": ["outline", "runSheet"], "description": "Default outline." }, "offset": offset(), "limit": limit(MAX_PAGE), "lang": lang_prop() }),
                &["documentId"],
            ),
        },
        ToolDef {
            name: "preaching_log",
            description: "The user's preaching log (sermons, studies, streams, presentations held, with date, place and passages), newest first, optionally only entries on a passage; or one entry with its time marks. Paged. Needs \"Notes and highlights\".",
            schema: object(json!({ "id": id("Entry id."), "reference": refs_prop("Only entries using these passages:"), "offset": offset(), "limit": limit(MAX_PAGE), "lang": lang_prop() }), &[]),
        },
        ToolDef {
            name: "trainer_stats",
            description: "The user's vocabulary and parsing trainer (Greek/Hebrew): decks with their source, review statistics (cards, due today, learned, lapses), practice of the last 60 days, parsing results per category and the daily goal. Needs \"Notes and highlights\".",
            schema: object(json!({}), &[]),
        },
        ToolDef {
            name: "quizzes",
            description: "The user's Bible quizzes: without id the list, with id one quiz with its questions (prompt, options, right answer, reference). Paged (at most 20 questions). Needs \"Notes and highlights\".",
            schema: object(json!({ "id": id("Quiz id."), "offset": offset(), "limit": limit(20), "lang": lang_prop() }), &[]),
        },
        ToolDef {
            name: "own_cross_references",
            description: "The user's own cross references (with type, label and note) and chains that touch a passage, in both directions. Needs \"Notes and highlights\".",
            schema: object(json!({ "reference": one_ref_prop("The passage."), "limit": limit(100), "lang": lang_prop() }), &["reference"]),
        },
        ToolDef {
            name: "chain",
            description: "The user's chains of passages: without id the list, with id one chain walked step by step (passage and own note per step). Paged. Needs \"Notes and highlights\".",
            schema: object(json!({ "id": id("Chain id."), "offset": offset(), "limit": limit(100), "lang": lang_prop() }), &[]),
        },
        ToolDef {
            name: "reading_progress",
            description: "The user's reading progress: chapters read of 1,189 (Old and New Testament, per book), readings, reading days, streaks and read works; with `book` the chapters of that book with read counts. Period all, year (this calendar year) or 30days. Needs \"Notes and highlights\".",
            schema: object(
                json!({ "book": s(60, "A book, e.g. \"John\", \"Röm\", \"Ps\" (optional)."), "period": { "type": "string", "enum": ["all", "year", "30days"], "description": "Default all." }, "edition": s(32, "Only readings in this edition (code)."), "lang": lang_prop() }),
                &[],
            ),
        },
        ToolDef {
            name: "saved_searches",
            description: "The user's saved searches (Search panel): without id the list (name, search tab, query, filters); with id the search run now. Bible and Strong searches return verse references in pages (no verse text; bible_passage gives the text), works and meaning searches short cited excerpts (≤ 300 characters, at most 8 per call, counted by the reading limit like in the app). Grammar searches run in the app only. Needs \"Notes and highlights\".",
            schema: object(json!({ "id": id("Saved search id."), "offset": offset(), "limit": limit(MAX_SEARCH_PAGE), "lang": lang_prop() }), &[]),
        },
        ToolDef {
            name: "memory_verses",
            description: "The user's memory verses (passages learnt by heart in the Memory Verses panel), due first: reference, edition, deck, status (new, due, learning, learned), next due date and practice counts — no verse text (bible_passage gives it). Optionally one deck or only those to practise today. Paged. Needs \"Notes and highlights\".",
            schema: object(
                json!({ "deck": s(memory::MAX_DECK, "Only this deck (exact name; empty = no deck)."), "due": { "type": "boolean", "description": "Only verses to practise today (due or new)." }, "offset": offset(), "limit": limit(MAX_PAGE), "lang": lang_prop() }),
                &[],
            ),
        },
        // ---- the library ----
        ToolDef {
            name: "library_echoes",
            description: "Echoes in the library: paragraphs of other authors' works similar to one paragraph of a work (work id + block, from search_works or get_quote) or to a text of the user (at most 2,000 characters). Short cited excerpts (≤ 300 characters), at most 20 per call and 30 per source (use `cursor`), counted by the reading limit like in the app. Optional `scope` as in cited_answer.",
            schema: object(
                json!({
                    "work": id("Work id (list_works, search_works)."),
                    "block": id("Block id within the work."),
                    "text": s(echoes::SELECTION_MAX_CHARS, "A text of the user instead of a work paragraph."),
                    "sameAuthor": { "type": "boolean", "description": "Also other works of the same author (default false)." },
                    "scope": tools::scope_prop(),
                    "cursor": { "type": "integer", "minimum": 0, "maximum": echoes::ECHO_MAX_SHOWN, "description": "`nextCursor` of the previous call." },
                    "limit": limit(echoes::ECHO_MAX_PAGE),
                    "lang": lang_prop()
                }),
                &[],
            ),
        },
        // ---- changes ----
        ToolDef {
            name: "set_verse_list_note",
            description: "Sets the longer note of one verse list entry (itemId from verse_list; empty text removes it). Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(json!({ "itemId": id("Entry id."), "note": s(lists::MAX_NOTE, "Multi-line plain text (at most 4,000 characters).") }), &["itemId", "note"]),
        },
        ToolDef {
            name: "add_verse_list_heading",
            description: "Adds a section heading to a verse list (id or exact name), at the end or before the row at `before` (0-based display position). Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(
                json!({ "list": id_or_name("Verse list id or exact name."), "title": s(lists::MAX_TITLE, "Heading text."), "before": { "type": "integer", "minimum": 0, "maximum": 10_000 } }),
                &["list", "title"],
            ),
        },
        ToolDef {
            name: "create_smart_list",
            description: "Creates a smart list: a saved rule evaluated whenever the list is opened — verses highlighted in chosen colours, verses of notes with a tag, or verses cited by an author's works (name as in list_authors). Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(
                json!({
                    "name": s(lists::MAX_TITLE, "Name of the list."),
                    "rule": {
                        "type": "object",
                        "properties": {
                            "kind": { "type": "string", "enum": ["highlight", "tag", "author"] },
                            "colors": { "type": "array", "items": { "type": "string", "enum": model::COLORS }, "minItems": 1, "maxItems": model::COLORS.len() },
                            "tag": s(lists::MAX_RULE_TEXT, "Note tag (kind tag)."),
                            "author": s(lists::MAX_RULE_TEXT, "Author (kind author).")
                        },
                        "required": ["kind"],
                        "additionalProperties": false
                    }
                }),
                &["name", "rule"],
            ),
        },
        ToolDef {
            name: "create_topic_path",
            description: "Creates an own topic path: an ordered list of stations (Bible passages, dispute dossiers, words) with own commentary and questions, at most 50 stations per call. Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(
                json!({
                    "title": s(topicpaths::MAX_TITLE, "Title."),
                    "intro": s(topicpaths::MAX_INTRO, "Introduction (optional)."),
                    "stations": { "type": "array", "items": station_prop(), "maxItems": MAX_STATIONS },
                    "lang": lang_prop()
                }),
                &["title"],
            ),
        },
        ToolDef {
            name: "add_topic_path_station",
            description: "Adds one station to an own topic path (id from topic_paths), at the end or at `position` (0-based). Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(
                json!({ "path": id("Topic path id."), "station": station_prop(), "position": { "type": "integer", "minimum": 0, "maximum": topicpaths::MAX_STATIONS }, "lang": lang_prop() }),
                &["path", "station"],
            ),
        },
        ToolDef {
            name: "create_illustration",
            description: "Adds an illustration, story or quote to the user's illustration library (for sermons), with tags and passages. Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(
                json!({
                    "kind": { "type": "string", "enum": ["illustration", "story", "quote"], "description": "Default illustration." },
                    "title": s(illustrations::MAX_TITLE, "Title."),
                    "body": s(illustrations::MAX_BODY, "Text (the user's own words)."),
                    "source": s(illustrations::MAX_SOURCE, "Where it comes from (optional)."),
                    "tags": { "type": "array", "items": { "type": "string", "maxLength": illustrations::MAX_TAG }, "maxItems": illustrations::MAX_TAGS },
                    "references": s(1_000, "Passages it fits, separated by \";\" (at most 20)."),
                    "lang": lang_prop()
                }),
                &["title"],
            ),
        },
        ToolDef {
            name: "add_preaching_log_entry",
            description: "Adds an entry to the user's preaching log (a sermon or study held): date, title, place and passages. Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(
                json!({
                    "title": s(preaching::MAX_TITLE, "Title."),
                    "date": { "type": "string", "maxLength": 10, "pattern": "^[0-9]{4}-[0-9]{2}-[0-9]{2}$", "description": "Day held, YYYY-MM-DD." },
                    "place": s(preaching::MAX_PLACE, "Place (optional)."),
                    "references": refs_prop("Passages preached on:"),
                    "lang": lang_prop()
                }),
                &["title", "date"],
            ),
        },
        ToolDef {
            name: "create_quiz_draft",
            description: "Creates a Bible quiz draft from passages in a free edition with the app's generator (fill the missing word, true/false, which reference?, which book?), at most 50 questions. The user reviews it in Tools › Bible Quiz. Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(
                json!({
                    "title": s(quiz::MAX_TITLE, "Title."),
                    "reference": s(1_000, "Passages, separated by \";\" (at most 20), e.g. \"John 3; Rom 8\"."),
                    "edition": s(32, "Free edition code (default by lang: LUT1912, BSB, PLBG)."),
                    "kinds": { "type": "array", "items": { "type": "string", "enum": ["gap", "trueFalse", "reference", "book"] }, "minItems": 1, "maxItems": 4, "description": "Question kinds in turn (default all four)." },
                    "count": { "type": "integer", "minimum": 1, "maximum": MAX_QUIZ, "description": "Questions (default 10)." },
                    "lang": lang_prop()
                }),
                &["title", "reference"],
            ),
        },
        ToolDef {
            name: "create_cross_reference",
            description: "Links one passage to another as the user's own cross reference (shown in the reader and the cross-references panel), with an optional type, label and note. The same link in either direction is not added twice. Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(
                json!({
                    "from": one_ref_prop("Start passage."),
                    "to": one_ref_prop("Target passage."),
                    "kind": { "type": "string", "enum": ["parallel", "contrast", "fulfilment", "quotation", "theme"] },
                    "label": s(xl::MAX_LABEL, "Short label (optional)."),
                    "note": s(xl::MAX_NOTE, "Note (optional)."),
                    "lang": lang_prop()
                }),
                &["from", "to"],
            ),
        },
        ToolDef {
            name: "delete_cross_reference",
            description: "Deletes one of the user's own cross references (id from own_cross_references). Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(json!({ "id": id("Cross reference id."), "lang": lang_prop() }), &["id"]),
        },
        ToolDef {
            name: "mark_chapters_read",
            description: "Marks the chapters of passages as read now in the user's reading progress (e.g. \"Gen 1-11; Ps 23\"; whole chapters, at most 1,189). Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(json!({ "reference": refs_prop("Chapters read:"), "edition": s(32, "Edition read (optional)."), "lang": lang_prop() }), &["reference"]),
        },
        ToolDef {
            name: "unmark_chapters_read",
            description: "Removes every reading of the chapters of passages from the user's reading progress. Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(json!({ "reference": refs_prop("Chapters:"), "lang": lang_prop() }), &["reference"]),
        },
        ToolDef {
            name: "create_chain",
            description: "Creates a chain of passages (a guided path such as \"Christ's subordination to the Father\") with a title, an optional introduction and up to 50 passages with own notes, in order. Shown in the reader and the cross-references panel. Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(
                json!({
                    "title": s(xl::MAX_TITLE, "Title."),
                    "intro": s(xl::MAX_INTRO, "Introduction (optional)."),
                    "passages": {
                        "type": "array",
                        "maxItems": MAX_CHAIN_PASSAGES,
                        "items": { "type": "object", "properties": { "reference": one_ref_prop("The passage."), "note": s(xl::MAX_NOTE, "Own note (optional).") }, "required": ["reference"], "additionalProperties": false }
                    },
                    "lang": lang_prop()
                }),
                &["title"],
            ),
        },
        ToolDef {
            name: "update_chain",
            description: "Renames a chain or changes its introduction (id from chain). Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(json!({ "id": id("Chain id."), "title": s(xl::MAX_TITLE, "New title."), "intro": s(xl::MAX_INTRO, "New introduction (empty removes it).") }), &["id"]),
        },
        ToolDef {
            name: "delete_chain",
            description: "Deletes one of the user's chains with its passages (id from chain). Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(json!({ "id": id("Chain id.") }), &["id"]),
        },
        ToolDef {
            name: "add_chain_passage",
            description: "Adds a passage with an optional note to a chain, at the end or at `position` (0-based step). Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(
                json!({ "chain": id("Chain id."), "reference": one_ref_prop("The passage."), "note": s(xl::MAX_NOTE, "Own note (optional)."), "position": { "type": "integer", "minimum": 0, "maximum": xl::MAX_MEMBERS }, "lang": lang_prop() }),
                &["chain", "reference"],
            ),
        },
        ToolDef {
            name: "update_chain_passage",
            description: "Changes the passage or the note of one step of a chain (memberId from chain). Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(json!({ "memberId": id("Step id (memberId)."), "reference": one_ref_prop("New passage."), "note": s(xl::MAX_NOTE, "New note (empty removes it)."), "lang": lang_prop() }), &["memberId"]),
        },
        ToolDef {
            name: "remove_chain_passage",
            description: "Removes one step from a chain (memberId from chain). Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(json!({ "memberId": id("Step id (memberId)."), "lang": lang_prop() }), &["memberId"]),
        },
        ToolDef {
            name: "reorder_chain",
            description: "Puts the steps of a chain in a new order: `memberIds` names every step of the chain once (memberId from chain). Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(
                json!({ "chain": id("Chain id."), "memberIds": { "type": "array", "items": id("Step id."), "minItems": 1, "maxItems": xl::MAX_MEMBERS } }),
                &["chain", "memberIds"],
            ),
        },
        ToolDef {
            name: "review_memory_verse",
            description: "Records one practice of a memory verse (id from memory_verses) with how well the user knew it — again, hard, good or easy — and schedules the next review with the app's spaced repetition (SM-2), as the Memory Verses panel does. Use it after the user recited the verse to you. Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(json!({ "id": id("Memory verse id."), "grade": { "type": "string", "enum": ["again", "hard", "good", "easy"] }, "lang": lang_prop() }), &["id", "grade"]),
        },
        ToolDef {
            name: "remove_memory_verses",
            description: "Removes memory verses (ids from memory_verses, at most 100) with their practice state. Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(json!({ "ids": { "type": "array", "items": id("Memory verse id."), "minItems": 1, "maxItems": MAX_MEMORY_REMOVE } }), &["ids"]),
        },
        ToolDef {
            name: "add_run_sheet_cue",
            description: "Adds a cue to the run sheet of one of the user's sermons (documentId from my_notes; the order of the service with planned times, shown in the sermon editor and the prompter): a song, prayer, reading, point, illustration or announcement with a title, planned seconds (default by kind), own notes for the prompter and passages, at the end or at `position` (0-based). A sermon without a run sheet gets one. Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(
                json!({
                    "documentId": id("Sermon document id."),
                    "kind": { "type": "string", "enum": CUE_KINDS },
                    "title": s(CUE_TITLE, "Title, e.g. a hymn's name."),
                    "plannedSeconds": { "type": "integer", "minimum": 0, "maximum": structured::MAX_CUE_S, "description": "Planned length (default by kind: song 240, prayer 120, reading 90, point 300, illustration 90, announcement 120)." },
                    "notes": s(CUE_NOTES, "Own notes for the prompter (optional)."),
                    "references": s(1_000, "Passages read in this cue, separated by \";\" (at most 12)."),
                    "position": { "type": "integer", "minimum": 0, "maximum": structured::MAX_CUES },
                    "lang": lang_prop()
                }),
                &["documentId", "kind", "title"],
            ),
        },
        ToolDef {
            name: "update_run_sheet_cue",
            description: "Changes one cue of a sermon's run sheet (cueId from sermon_outline with part runSheet): kind, title, planned seconds (then kept when the app rebuilds the sheet), notes, passages, or its place (`position`, 0-based). Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(
                json!({
                    "documentId": id("Sermon document id."),
                    "cueId": s(64, "Cue id."),
                    "kind": { "type": "string", "enum": CUE_KINDS },
                    "title": s(CUE_TITLE, "New title."),
                    "plannedSeconds": { "type": "integer", "minimum": 0, "maximum": structured::MAX_CUE_S },
                    "notes": s(CUE_NOTES, "New notes (empty removes them)."),
                    "references": s(1_000, "New passages, separated by \";\" (at most 12; empty removes them)."),
                    "position": { "type": "integer", "minimum": 0, "maximum": structured::MAX_CUES },
                    "lang": lang_prop()
                }),
                &["documentId", "cueId"],
            ),
        },
        ToolDef {
            name: "remove_run_sheet_cue",
            description: "Removes one cue from a sermon's run sheet (cueId from sermon_outline with part runSheet). Needs \"Allow changes to my data\"; undoable in the app.",
            schema: object(json!({ "documentId": id("Sermon document id."), "cueId": s(64, "Cue id.") }), &["documentId", "cueId"]),
        },
    ]
}

// ---------------------------------------------------------------------------------------------
// Schema validation

fn type_ok(t: &str, v: &Value) -> bool {
    match t {
        "string" => v.is_string(),
        "integer" => v.as_i64().is_some(),
        "number" => v.is_number(),
        "boolean" => v.is_boolean(),
        "array" => v.is_array(),
        "object" => v.is_object(),
        _ => false,
    }
}

fn check_value(path: &str, schema: &Value, v: &Value) -> Result<(), ToolError> {
    let bad = |what: String| Err(ToolError::new(format!("argument \"{path}\": {what}")));
    let types: Vec<&str> = match &schema["type"] {
        Value::String(t) => vec![t.as_str()],
        Value::Array(list) => list.iter().filter_map(Value::as_str).collect(),
        _ => Vec::new(),
    };
    if !types.is_empty() && !types.iter().any(|t| type_ok(t, v)) {
        return bad(format!("must be {}", types.join(" or ")));
    }
    if let Some(options) = schema["enum"].as_array() {
        if !options.contains(v) {
            let names: Vec<String> = options.iter().map(|o| o.as_str().map(str::to_string).unwrap_or_else(|| o.to_string())).collect();
            return bad(format!("must be one of {}", names.join(", ")));
        }
    }
    match v {
        Value::String(text) => {
            if let Some(max) = schema["maxLength"].as_u64() {
                if text.chars().count() as u64 > max {
                    return bad(format!("at most {max} characters"));
                }
            }
            if schema["pattern"].is_string() && !date_ok(text) {
                return bad("must be a date YYYY-MM-DD".into());
            }
        }
        Value::Number(n) => {
            let x = n.as_f64().unwrap_or(f64::NAN);
            if schema["minimum"].as_f64().is_some_and(|m| !(x >= m)) || schema["maximum"].as_f64().is_some_and(|m| !(x <= m)) {
                let (lo, hi) = (schema["minimum"].to_string(), schema["maximum"].to_string());
                return bad(format!("out of range ({lo} … {hi})"));
            }
        }
        Value::Array(items) => {
            if schema["maxItems"].as_u64().is_some_and(|m| items.len() as u64 > m) || schema["minItems"].as_u64().is_some_and(|m| (items.len() as u64) < m) {
                return bad(format!("{} to {} items", schema["minItems"].as_u64().unwrap_or(0), schema["maxItems"]));
            }
            if schema["items"].is_object() {
                for (i, item) in items.iter().enumerate() {
                    check_value(&format!("{path}[{i}]"), &schema["items"], item)?;
                }
            }
        }
        Value::Object(map) => check_object(path, schema, map)?,
        _ => {}
    }
    Ok(())
}

fn check_object(path: &str, schema: &Value, map: &serde_json::Map<String, Value>) -> Result<(), ToolError> {
    let props = schema["properties"].as_object();
    let prefix = if path.is_empty() { String::new() } else { format!("{path}.") };
    for (key, value) in map {
        let Some(prop) = props.and_then(|p| p.get(key)) else {
            return Err(ToolError::new(format!("unknown argument \"{prefix}{key}\"")));
        };
        // An optional argument sent as null counts as absent.
        if value.is_null() {
            continue;
        }
        check_value(&format!("{prefix}{key}"), prop, value)?;
    }
    for req in schema["required"].as_array().into_iter().flatten().filter_map(Value::as_str) {
        if map.get(req).is_none_or(Value::is_null) {
            return Err(ToolError::new(format!("argument \"{prefix}{req}\" is required")));
        }
    }
    Ok(())
}

/// Checks `args` against the input schema of tool `name` (only the tools of this module).
pub fn validate(name: &str, args: &Args) -> Result<(), ToolError> {
    let defs = definitions();
    let Some(def) = defs.iter().find(|d| d.name == name) else { return Ok(()) };
    check_object("", &def.schema, args)
}

// ---------------------------------------------------------------------------------------------
// Helpers

/// A read-only connection to `user.db` with the current schema (the app migrates it on start).
fn open_read(dir: &Path) -> Result<Connection, ToolError> {
    let c = tools::open_user_db(dir)?.ok_or_else(|| ToolError::new("Socinus Studio has no user data yet. Start the app once, then try again."))?;
    if user::schema_version(&c)? < user::schema::current_version() {
        return Err(ToolError::new(NO_UPDATE));
    }
    Ok(c)
}

fn page_args(args: &Args, default: usize, max: usize) -> (usize, usize) {
    let offset = int_arg(args, "offset").unwrap_or(0).clamp(0, MAX_OFFSET) as usize;
    let limit = int_arg(args, "limit").unwrap_or(default as i64).clamp(1, max as i64) as usize;
    (offset, limit)
}

/// Characters the rows of one page may take: with the frame of the result it stays below
/// `tools::MAX_OUTPUT_CHARS` even when every row carries the longest texts its caps allow.
const PAGE_CHARS: usize = 30_000;

/// The rows of a page (from [`page`], starting at `offset`) as JSON, cut before the row that would
/// pass [`PAGE_CHARS`] (one row at least); `next` then points at the first row left out. A row
/// `to_json` maps to `None` (an inconsistent entry) is passed over.
fn fit<T>(rows: &[T], offset: usize, next: Option<usize>, to_json: impl Fn(usize, &T) -> Option<Value>) -> (Vec<Value>, Option<usize>) {
    let mut out = Vec::new();
    let mut used = 0;
    for (i, row) in rows.iter().enumerate() {
        let Some(v) = to_json(i, row) else { continue };
        used += v.to_string().chars().count() + 1;
        if used > PAGE_CHARS && !out.is_empty() {
            return (out, Some(offset + i));
        }
        out.push(v);
    }
    (out, next)
}

/// One page of `rows` with the cursor of the next.
fn page<T>(rows: &[T], offset: usize, limit: usize) -> (&[T], Option<usize>) {
    let start = offset.min(rows.len());
    let end = (start + limit).min(rows.len());
    (&rows[start..end], (end < rows.len()).then_some(end))
}

fn range_label(r: [i64; 2], lang: Lang) -> String {
    refs::from_canon_range(r[0], r[1]).label(lang)
}

fn range_json(r: [i64; 2], lang: Lang) -> Value {
    let p = refs::from_canon_range(r[0], r[1]);
    json!({ "reference": p.label(lang), "link": p.link() })
}

/// Passages of `args[key]` (at most [`MAX_REFS`]).
fn passages(args: &Args, key: &str, lang: Lang, max: usize) -> Result<Vec<Passage>, ToolError> {
    let list = refs::parse(&need_str(args, key)?, lang)?;
    if list.len() > max {
        return Err(ToolError::new(format!("at most {max} passages per call")));
    }
    Ok(list)
}

/// Passages as canon ranges of their real verses.
fn ranges(ctx: &Context, list: &[Passage]) -> Vec<[i64; 2]> {
    list.iter()
        .map(|p| {
            let s = span_of(ctx, p, write::MAX_VERSES);
            [s.from, s.to]
        })
        .collect()
}

fn one_range(ctx: &Context, args: &Args, key: &str, lang: Lang) -> Result<[i64; 2], ToolError> {
    let list = passages(args, key, lang, 1)?;
    Ok(ranges(ctx, &list)[0])
}

fn not_found(what: &str, id: i64, hint: &str) -> ToolError {
    ToolError::new(format!("no {what} with id {id}{hint}"))
}

/// Maps "not found" of a model function to a readable error.
fn found<T>(r: user::Result<T>, what: &str, id: i64, hint: &str) -> Result<T, ToolError> {
    match r {
        Err(user::UserError::NotFound) => Err(not_found(what, id, hint)),
        other => Ok(other?),
    }
}

/// Days since 1970-01-01 of a civil date (proleptic Gregorian).
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// Civil date of days since 1970-01-01.
fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

/// `YYYY-MM-DD` as days since 1970-01-01, if it is a real date.
fn parse_date(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    let (y, m, d): (i64, i64, i64) = (s[0..4].parse().ok()?, s[5..7].parse().ok()?, s[8..10].parse().ok()?);
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    let days = days_from_civil(y, m, d);
    (civil_from_days(days) == (y, m, d)).then_some(days)
}

fn date_ok(s: &str) -> bool {
    parse_date(s).is_some()
}

/// A calendar day number as `YYYY-MM-DD`.
fn day_label(day: i64) -> String {
    let (y, m, d) = civil_from_days(day);
    format!("{y:04}-{m:02}-{d:02}")
}

/// A time (Unix ms) as the user's calendar date.
fn date_of(ms: i64) -> String {
    let secs = ms.div_euclid(1000);
    day_label((secs + write::local_offset(secs)).div_euclid(86_400))
}

fn anchor_label(a: &Anchor, ctx: &Context, lang: Lang) -> Value {
    tools::anchor_json(ctx, ctx.store.as_deref(), a, lang)
}

// ---------------------------------------------------------------------------------------------
// Reading tools

fn find_list(c: &Connection, sel: &IdOrName) -> Result<model::Collection, ToolError> {
    model::list_collections(c)?
        .into_iter()
        .find(|l| match sel {
            IdOrName::Id(id) => l.id == *id,
            IdOrName::Name(n) => l.name.trim().eq_ignore_ascii_case(n),
        })
        .ok_or_else(|| ToolError::new("no verse list like that; see my_lists"))
}

fn verse_list(ctx: &Context, dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let (offset, limit) = page_args(args, MAX_PAGE, MAX_PAGE * 2);
    let c = open_read(dir)?;
    if let Some(id) = int_arg(args, "smartList") {
        if args.contains_key("list") {
            return Err(ToolError::new("give either \"list\" or \"smartList\""));
        }
        let smart = found(lists::get_smart(&c, id), "smart list", id, "")?;
        let mut edition = None;
        let items = match &smart.rule {
            lists::Rule::Author { author } => {
                let store = write::store(ctx)?;
                let (r, more) = store.with(Db::Library, |lib| Ok(crate::commands::lists::author_ranges(lib, author.trim())?))?;
                lists::verse_anchors(r, more)
            }
            lists::Rule::Search { search } => {
                let vs = verse_search(ctx, write::store(ctx)?, &search.kind, &search.query, &search.filters, lang)?;
                let items = smart_search_items(write::store(ctx)?, &vs)?;
                edition = Some(vs.edition);
                items
            }
            rule => lists::evaluate_user(&c, rule)?.ok_or_else(|| ToolError::new("this rule runs in the app"))?,
        };
        let (rows, next) = page(&items.anchors, offset, limit);
        let mut out = json!({
            "smartListId": smart.id, "name": smart.name, "rule": smart.rule, "total": items.anchors.len(), "truncated": items.truncated,
            "references": rows.iter().map(|a| anchor_label(a, ctx, lang)).collect::<Vec<_>>(), "next": next,
        });
        if let Some(e) = edition {
            out["edition"] = json!(e);
        }
        return Ok(out);
    }
    let sel = write::id_or_name(args, "list").ok_or_else(|| ToolError::new("give \"list\" (id or name) or \"smartList\""))?;
    let list = find_list(&c, &sel)?;
    let items: HashMap<i64, model::CollectionItem> = model::list_items(&c, list.id)?.into_iter().map(|i| (i.id, i)).collect();
    let headings: HashMap<i64, lists::Heading> = lists::headings(&c, list.id)?.into_iter().map(|h| (h.id, h)).collect();
    let order = lists::entries(&c, list.id)?;
    let (rows, next) = page(&order, offset, limit);
    let (rows, next) = fit(rows, offset, next, |_, e| match e {
        lists::EntryRef::Heading { id } => headings.get(id).map(|h| json!({ "type": "heading", "headingId": h.id, "title": h.title })),
        lists::EntryRef::Item { id } => items.get(id).map(|i| {
            json!({ "type": "entry", "itemId": i.id, "passage": anchor_label(&i.anchor, ctx, lang), "label": i.label, "note": cap(&i.note, ROW_TEXT) })
        }),
    });
    Ok(json!({ "listId": list.id, "name": list.name, "description": cap(&list.description, ROW_TEXT), "total": order.len(), "rows": rows, "next": next }))
}

fn station_json(st: &topicpaths::Station, lang: Lang) -> Value {
    let mut v = json!({
        "stationId": st.id, "kind": st.kind, "title": st.title, "comment": cap(&st.comment, ROW_TEXT * 2), "question": cap(&st.question, ROW_TEXT),
    });
    if let Some(r) = st.range {
        v["passage"] = range_json(r, lang);
    }
    if let Some(w) = &st.work {
        v["work"] = json!({ "slug": w.work_slug, "lang": w.lang, "block": w.block_id, "link": format!("socinusstudio://work/{}?lang={}#block-{}", w.work_slug, w.lang, w.block_id) });
    }
    if !st.target.is_empty() {
        v["target"] = json!(st.target);
    }
    v
}

fn topic_paths(dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let (offset, limit) = page_args(args, MAX_PAGE, MAX_PAGE);
    let c = open_read(dir)?;
    let Some(id) = int_arg(args, "id") else {
        let all = topicpaths::list(&c)?;
        let (rows, next) = page(&all, offset, limit);
        let rows: Vec<Value> = rows.iter().map(|p| json!({ "id": p.id, "title": p.title, "intro": cap(&p.intro, 300), "stations": p.station_count, "updatedAt": p.updated_at })).collect();
        return Ok(json!({ "total": all.len(), "paths": rows, "next": next }));
    };
    let p = found(topicpaths::get(&c, id), "topic path", id, " (see topic_paths)")?;
    let (rows, next) = page(&p.stations, offset, limit);
    let (rows, next) = fit(rows, offset, next, |_, s| Some(station_json(s, lang)));
    Ok(json!({
        "id": p.id, "title": p.title, "intro": cap(&p.intro, ITEM_TEXT), "origin": p.origin, "total": p.stations.len(),
        "stations": rows, "next": next,
    }))
}

fn illustration_json(it: &illustrations::Illustration, lang: Lang, body: usize) -> Value {
    json!({
        "id": it.id, "kind": it.kind, "title": it.title, "body": cap(&it.body, body), "source": it.source, "tags": it.tags,
        "passages": it.passages.iter().map(|r| range_label(*r, lang)).collect::<Vec<_>>(), "updatedAt": it.updated_at,
    })
}

fn illustrations_tool(ctx: &Context, dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let c = open_read(dir)?;
    if let Some(id) = int_arg(args, "id") {
        let it = found(illustrations::get(&c, id), "illustration", id, "")?;
        return Ok(illustration_json(&it, lang, ITEM_TEXT));
    }
    let (offset, limit) = page_args(args, 10, 20);
    let ranges = if args.contains_key("reference") { ranges(ctx, &passages(args, "reference", lang, illustrations::MAX_PASSAGES)?) } else { Vec::new() };
    let q = illustrations::Query { text: str_arg(args, "query").unwrap_or_default(), tag: str_arg(args, "tag"), ranges, limit: limit as u32, offset: offset as u32 };
    let p = illustrations::search(&c, &q)?;
    let next = ((offset + p.items.len()) < p.total as usize && !p.items.is_empty()).then_some(offset + p.items.len());
    Ok(json!({ "total": p.total, "items": p.items.iter().map(|i| illustration_json(i, lang, ROW_TEXT)).collect::<Vec<_>>(), "next": next }))
}

fn sermon_outline(dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let id = int_arg(args, "documentId").ok_or_else(|| ToolError::new("argument \"documentId\" is required"))?;
    let (offset, limit) = page_args(args, MAX_PAGE, MAX_PAGE);
    let c = open_read(dir)?;
    let d = found(model::get_document(&c, id), "document", id, " (see my_notes)")?;
    if d.kind != "sermon" {
        return Err(ToolError::new(format!("document {id} is a {}, not a sermon", d.kind)));
    }
    let doc: structured::SermonDoc = serde_json::from_value(d.doc.clone()).map_err(|e| ToolError::new(format!("unreadable sermon: {e}")))?;
    let mut out = json!({
        "documentId": d.id, "title": d.title, "passage": doc.passage.as_ref().map(|r| range_label([r.canon_from, r.canon_to], lang)),
        "edition": doc.version, "targetMinutes": doc.target_min, "wordsPerMinute": doc.wpm,
    });
    if str_arg(args, "part").as_deref() == Some("runSheet") {
        let sheet = doc.run_sheet.unwrap_or_default();
        let (rows, next) = page(&sheet.cues, offset, limit);
        let (rows, next) = fit(rows, offset, next, |_, c| {
            Some(json!({
                "cueId": c.id, "kind": c.kind, "title": c.title, "plannedSeconds": c.planned_s, "main": c.main,
                "passages": c.refs.iter().map(|r| range_label([r.canon_from, r.canon_to], lang)).collect::<Vec<_>>(), "notes": cap(&c.notes, ROW_TEXT),
            }))
        });
        let planned: u32 = sheet.cues.iter().map(|c| c.planned_s).sum();
        out["runSheet"] = json!({
            "start": sheet.start, "cues": sheet.cues.len(), "plannedMinutes": (f64::from(planned) / 60.0 * 10.0).round() / 10.0,
            "rows": rows,
            "next": next,
        });
    } else {
        let (rows, next) = page(&doc.items, offset, limit);
        let (rows, next) = fit(rows, offset, next, |_, i| {
            Some(json!({
                "itemId": i.id, "kind": i.kind, "level": i.level, "main": i.main, "text": cap(&i.text, ROW_TEXT),
                "passages": i.refs.iter().map(|r| range_label([r.canon_from, r.canon_to], lang)).collect::<Vec<_>>(),
            }))
        });
        out["outline"] = json!({
            "items": doc.items.len(),
            "rows": rows,
            "next": next,
        });
    }
    Ok(out)
}

fn preaching_json(e: &preaching::Entry, lang: Lang, passages: usize) -> Value {
    json!({
        "id": e.id, "date": date_of(e.held_at), "kind": e.kind, "title": e.title, "place": e.place, "durationMinutes": e.duration_s / 60,
        "passages": e.passages.iter().take(passages).map(|r| range_label(*r, lang)).collect::<Vec<_>>(), "passageCount": e.passages.len(), "marks": e.mark_count,
    })
}

fn preaching_log(ctx: &Context, dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let (offset, limit) = page_args(args, 20, MAX_PAGE);
    let c = open_read(dir)?;
    if let Some(id) = int_arg(args, "id") {
        let e = found(preaching::get(&c, id), "preaching log entry", id, "")?;
        let mut v = preaching_json(&e, lang, 100);
        let (marks, next) = page(&e.marks, offset, limit.max(MAX_PAGE));
        v["timeMarks"] = json!(marks
            .iter()
            .map(|m| json!({ "offsetSeconds": m.offset_s, "passage": m.range.map(|r| range_label(r, lang)), "label": cap(&m.label, 200) }))
            .collect::<Vec<_>>());
        v["next"] = json!(next);
        return Ok(v);
    }
    let ranges = if args.contains_key("reference") { ranges(ctx, &passages(args, "reference", lang, preaching::MAX_QUERY_RANGES)?) } else { Vec::new() };
    let p = preaching::list(&c, &ranges, limit as u32, offset as u32)?;
    let next = ((offset + p.entries.len()) < p.total as usize && !p.entries.is_empty()).then_some(offset + p.entries.len());
    Ok(json!({ "total": p.total, "entries": p.entries.iter().map(|e| preaching_json(e, lang, 20)).collect::<Vec<_>>(), "next": next }))
}

fn trainer_stats(dir: &Path) -> Out {
    let c = open_read(dir)?;
    let today = write::local_day();
    let st = trainer::state(&c, today)?;
    let due = st.cards.iter().filter(|k| k.due_day <= today).count();
    let learned = st.cards.iter().filter(|k| k.interval >= 21).count();
    let lapses: i64 = st.cards.iter().map(|k| k.lapses).sum();
    let per_testament = |t: &str| st.cards.iter().filter(|k| k.testament == t).count();
    let days: Vec<Value> = st.days.iter().map(|d| json!({ "date": day_label(d.day), "kind": d.kind, "reviews": d.reviews, "correct": d.correct })).collect();
    let today_reviews: i64 = st.days.iter().filter(|d| d.day == today).map(|d| d.reviews).sum();
    Ok(json!({
        "decks": st.decks.iter().take(100).map(|d| json!({ "id": d.id, "name": d.name, "source": d.spec })).collect::<Vec<_>>(),
        "cards": { "total": st.cards.len(), "greek": per_testament("NT"), "hebrew": per_testament("OT"), "dueToday": due, "learned": learned, "lapses": lapses },
        "goal": st.goal, "reviewsToday": today_reviews, "lookups": st.lookups,
        "practice": days.into_iter().rev().take(60).collect::<Vec<_>>(),
        "parsing": st.parse.iter().take(100).map(|p| json!({ "testament": p.testament, "category": p.category, "attempts": p.attempts, "correct": p.correct })).collect::<Vec<_>>(),
        "note": "Learned = interval of at least 21 days. Practice days are the last 60, newest first.",
    }))
}

fn quizzes(dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let c = open_read(dir)?;
    let Some(id) = int_arg(args, "id") else {
        let (offset, limit) = page_args(args, MAX_PAGE, MAX_PAGE);
        let all = quiz::list(&c)?;
        let (rows, next) = page(&all, offset, limit);
        return Ok(json!({ "total": all.len(), "quizzes": rows.iter().map(|q| json!({ "id": q.id, "title": q.title, "questions": q.questions, "updatedAt": q.updated_at })).collect::<Vec<_>>(), "next": next }));
    };
    let (offset, limit) = page_args(args, 20, 20);
    let q = found(quiz::get(&c, id), "quiz", id, " (see quizzes)")?;
    let (rows, next) = page(&q.body.questions, offset, limit);
    let (rows, next) = fit(rows, offset, next, |_, x| {
        Some(json!({
            "id": x.id, "kind": x.kind, "prompt": cap(&x.prompt, ROW_TEXT), "options": x.options.iter().map(|o| cap(o, 200)).collect::<Vec<_>>(),
            "answer": x.answer, "passage": x.range.map(|r| range_label(r, lang)), "verse": cap(&x.verse, ROW_TEXT), "points": x.points, "note": cap(&x.note, 300),
        }))
    });
    Ok(json!({
        "id": q.id, "title": q.title, "edition": q.body.version, "lang": q.body.lang, "secondsPerQuestion": q.body.seconds, "teams": q.body.teams,
        "total": q.body.questions.len(), "questions": rows, "next": next,
        "note": "answer is the index of the right option; true/false: 0 = true, 1 = false.",
    }))
}

fn link_json(l: &xl::CrossLink, lang: Lang) -> Value {
    json!({ "id": l.id, "from": range_json(l.from, lang), "to": range_json(l.to, lang), "kind": l.kind, "label": l.label, "note": cap(&l.note, ROW_TEXT) })
}

fn own_cross_references(ctx: &Context, dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let limit = int_arg(args, "limit").unwrap_or(50).clamp(1, 100) as usize;
    let [from, to] = one_range(ctx, args, "reference", lang)?;
    let c = open_read(dir)?;
    let at = xl::links_at(&c, from, to)?;
    let chains = xl::chains_at(&c, from, to)?;
    let shown = &at.links[..at.links.len().min(limit)];
    let (links, cut) = fit(shown, 0, None, |_, l| Some(link_json(l, lang)));
    Ok(json!({
        "passage": range_label([from, to], lang),
        "total": at.links.len(), "truncated": at.truncated || at.links.len() > limit || cut.is_some(),
        "links": links,
        "chains": chains.iter().take(limit).map(|h| json!({ "chainId": h.chain_id, "title": h.title, "step": h.index + 1, "of": h.total, "passage": range_label(h.range, lang) })).collect::<Vec<_>>(),
    }))
}

fn chain(dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let (offset, limit) = page_args(args, MAX_PAGE, 100);
    let c = open_read(dir)?;
    let Some(id) = int_arg(args, "id") else {
        let all = xl::list_chains(&c)?;
        let (rows, next) = page(&all, offset, limit);
        return Ok(json!({ "total": all.len(), "chains": rows.iter().map(|k| json!({ "id": k.id, "title": k.title, "intro": cap(&k.intro, 300), "passages": k.member_count })).collect::<Vec<_>>(), "next": next }));
    };
    let k = found(xl::get_chain(&c, id), "chain", id, " (see chain)")?;
    let (rows, next) = page(&k.members, offset, limit);
    let (steps, next) = fit(rows, offset, next, |i, m| {
        let mut v = range_json(m.range, lang);
        v["step"] = json!(offset + i + 1);
        v["memberId"] = json!(m.id);
        v["note"] = json!(cap(&m.note, ROW_TEXT));
        Some(v)
    });
    Ok(json!({ "id": k.id, "title": k.title, "intro": cap(&k.intro, ITEM_TEXT), "total": k.members.len(), "steps": steps, "next": next }))
}

/// Testament of a book (KJV order: 1–39 OT).
fn is_ot(book: i64) -> bool {
    book <= 39
}

fn reading_progress(ctx: &Context, dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let now = user::now_ms();
    let secs = now.div_euclid(1000);
    let offset_s = write::local_offset(secs);
    let today = (secs + offset_s).div_euclid(86_400);
    let from = match str_arg(args, "period").as_deref() {
        None | Some("all") => None,
        Some("year") => Some((days_from_civil(civil_from_days(today).0, 1, 1) * 86_400 - offset_s) * 1000),
        Some("30days") => Some(((today - 29) * 86_400 - offset_s) * 1000),
        Some(p) => return Err(ToolError::new(format!("unknown period {p}; use all, year or 30days"))),
    };
    let version = str_arg(args, "edition");
    let book = match str_arg(args, "book") {
        Some(b) => Some(
            refs::parse(&format!("{b} 1"), lang)
                .ok()
                .and_then(|l| l.first().map(|p| p.book))
                .ok_or_else(|| ToolError::new(format!("unknown book {b}")))?,
        ),
        None => None,
    };
    let c = open_read(dir)?;
    let q = reading::Query { from, to: None, version, tz_offset_min: offset_s / 60 };
    let cov = reading::coverage(&c, &q, now)?;
    let mut per_book = [0i64; 66];
    for ch in &cov.chapters {
        if (1..=66).contains(&ch.book) {
            per_book[(ch.book - 1) as usize] += 1;
        }
    }
    let total = |range: std::ops::RangeInclusive<i64>| range.map(reading::chapters_of).sum::<i64>();
    let read = |range: std::ops::RangeInclusive<i64>| range.map(|b| per_book[(b - 1) as usize]).sum::<i64>();
    let books: Vec<Value> = (1..=66)
        .filter(|b| per_book[(*b - 1) as usize] > 0)
        .map(|b| json!({ "book": refs::from_canon_range(b * 1_000_000 + 1000, b * 1_000_000 + 1999).label(lang).trim_end_matches(" 1").to_string(), "read": per_book[(b - 1) as usize], "of": reading::chapters_of(b) }))
        .collect();
    let works: Vec<Value> = cov
        .works
        .iter()
        .take(20)
        .map(|w| {
            let title = ctx.store.as_deref().and_then(|s| ctx.works(s).ok()).and_then(|ws| ws.iter().find(|x| x.slug == w.work && x.lang == w.lang).map(|x| x.title.clone()));
            json!({ "work": w.work, "lang": w.lang, "title": title, "sections": w.sections, "readings": w.count, "lastRead": date_of(w.last_at) })
        })
        .collect();
    let mut out = json!({
        "period": str_arg(args, "period").unwrap_or_else(|| "all".into()), "edition": q.version,
        "chaptersRead": cov.chapters.len(), "of": total(1..=66),
        "oldTestament": { "read": read(1..=39), "of": total(1..=39) }, "newTestament": { "read": read(40..=66), "of": total(40..=66) },
        "readings": cov.readings, "readingDays": cov.active_days, "streak": { "current": cov.streak.current, "longest": cov.streak.longest },
        "books": books, "works": works, "worksTotal": cov.works.len(), "editions": cov.editions,
    });
    if let Some(b) = book {
        let chapters: Vec<Value> = cov.chapters.iter().filter(|ch| ch.book == b).map(|ch| json!({ "chapter": ch.chapter, "readings": ch.count, "lastRead": date_of(ch.last_at) })).collect();
        out["book"] = json!({ "testament": if is_ot(b) { "OT" } else { "NT" }, "chapters": reading::chapters_of(b), "read": chapters });
    }
    Ok(out)
}

/// Status of a memory verse on `today` (`statusOf` in `src/panels/memory/practice.ts`).
fn memory_status(v: &memory::MemoryVerse, today: i64) -> &'static str {
    match v.last_day {
        None => "new",
        Some(_) if v.due_day <= today => "due",
        Some(_) if v.interval >= LEARNED_DAYS => "learned",
        Some(_) => "learning",
    }
}

fn memory_json(v: &memory::MemoryVerse, today: i64, lang: Lang) -> Value {
    json!({
        "id": v.id, "reference": range_label([v.canon_from, v.canon_to], lang), "edition": v.version, "deck": v.deck,
        "status": memory_status(v, today), "due": day_label(v.due_day), "intervalDays": v.interval, "reviews": v.reps, "lapses": v.lapses,
        "lastPractised": v.last_day.map(day_label),
    })
}

fn memory_verses(dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let (offset, limit) = page_args(args, MAX_PAGE, MAX_PAGE);
    let c = open_read(dir)?;
    let today = write::local_day();
    let deck = str_arg(args, "deck").map(|d| d.trim().to_string());
    let all = if write::bool_arg(args, "due", false) { memory::due(&c, today, deck.as_deref())? } else { memory::list(&c, deck.as_deref())? };
    let count = |st: &str| all.iter().filter(|v| memory_status(v, today) == st).count();
    let (rows, next) = page(&all, offset, limit);
    Ok(json!({
        "total": all.len(), "dueToday": count("due") + count("new"), "new": count("new"), "learned": count("learned"),
        "verses": rows.iter().map(|v| memory_json(v, today, lang)).collect::<Vec<_>>(), "next": next,
        "note": "Learned = an interval of 21 days or more. New verses are practised first when the user starts.",
    }))
}

// ---------------------------------------------------------------------------------------------
// Saved searches

/// What a saved Bible or Strong search looks for.
enum VerseQuery {
    Text(search::SearchQuery),
    Strong(String, i64),
}

/// A saved Bible or Strong search ready to run: edition, scope and query, read from the saved
/// filters as the app's smart lists read them (`runSearch` in `src/panels/collections/smart.ts`:
/// `filters.version`, `filters.scope`, `filters.strong`).
struct VerseSearch {
    edition: String,
    scope: search::Scope,
    query: VerseQuery,
}

fn verse_search(ctx: &Context, store: &ContentStore, kind: &str, query: &str, filters: &serde_json::Map<String, Value>, lang: Lang) -> Result<VerseSearch, ToolError> {
    let code = filters.get("version").and_then(Value::as_str).map(str::trim).filter(|v| !v.is_empty()).map_or_else(|| tools::default_edition(lang).to_string(), str::to_string);
    let edition = tools::edition(ctx, store, &code)?.code.clone();
    // A scope this version cannot read searches the whole edition, as an empty scope in the app.
    let scope: search::Scope = filters.get("scope").cloned().and_then(|v| serde_json::from_value(v).ok()).unwrap_or_default();
    let query = match kind {
        "bible" => {
            let q = tools::search_query(query);
            if q.all.is_empty() {
                return Err(ToolError::new("the saved query has no search words"));
            }
            VerseQuery::Text(q)
        }
        "strong" => {
            let picked = filters.get("strong").and_then(|s| Some((s.get("testament")?.as_str()?.to_string(), s.get("number")?.as_i64()?)));
            let (testament, n) = picked.filter(|(t, n)| (t == "OT" || t == "NT") && *n > 0).or_else(|| tools::parse_strong(query)).ok_or_else(|| ToolError::new("the saved search names no Strong number"))?;
            VerseQuery::Strong(testament, n)
        }
        "grammar" => return Err(ToolError::new(GRAMMAR_IN_APP)),
        other => return Err(ToolError::new(format!("a saved {other} search does not yield verses"))),
    };
    Ok(VerseSearch { edition, scope, query })
}

fn verse_page(store: &ContentStore, vs: &VerseSearch, offset: i64, limit: i64) -> Result<search::BibleSearchPage, ToolError> {
    Ok(match &vs.query {
        VerseQuery::Text(q) => search::bible_search(store, &vs.edition, q, &vs.scope, offset, limit, offset == 0)?,
        VerseQuery::Strong(t, n) => search::strong_search(store, &vs.edition, t, *n, &vs.scope, offset, limit, offset == 0)?,
    })
}

/// The verses of a search smart list: pages of the search up to `lists::MAX_SMART_ITEMS` verses,
/// deduplicated in canon order (`evaluateRule` / `verseItems` in `smart.ts`). References only.
fn smart_search_items(store: &ContentStore, vs: &VerseSearch) -> Result<lists::SmartItems, ToolError> {
    let mut ids: Vec<(i64, i64)> = Vec::new();
    let mut more = true;
    let mut offset = 0;
    while more && ids.len() < lists::MAX_SMART_ITEMS {
        let p = verse_page(store, vs, offset, SMART_SEARCH_PAGE)?;
        ids.extend(p.hits.iter().map(|h| (h.canon_id, h.canon_id)));
        more = p.more && !p.hits.is_empty();
        offset += SMART_SEARCH_PAGE;
    }
    Ok(lists::verse_anchors(ids, more))
}

fn saved_json(s: &searches::SavedSearch) -> Value {
    let f = &s.filters;
    let mut filters = serde_json::Map::new();
    for key in ["version", "range", "area", "lang", "author", "basis"] {
        if let Some(v) = f.get(key).filter(|v| v.is_string()) {
            filters.insert(key.into(), json!(cap(v.as_str().unwrap_or(""), 120)));
        }
    }
    if let Some(w) = f.get("work").and_then(|w| w.get("title")).and_then(Value::as_str) {
        filters.insert("work".into(), json!(cap(w, 200)));
    }
    if f.get("scope").is_some_and(|v| v.as_object().is_some_and(|o| !o.is_empty())) {
        filters.insert("scope".into(), json!(true));
    }
    let runs = match s.kind.as_str() {
        "bible" | "strong" => "references",
        "works" | "meaning" => "excerpts",
        "grammar" => "in the app only",
        _ => "not in this version",
    };
    json!({ "id": s.id, "name": s.name, "kind": s.kind, "query": cap(&s.query, 300), "filters": filters, "runs": runs, "updatedAt": s.updated_at })
}

/// The saved searches, or one of them run now: verse searches as references in pages, works and
/// meaning searches as short excerpts through the same search functions as the app, whose
/// `guard::check_read(Excerpt)` counts every excerpt; the excerpts are also charged to the export
/// budget (`tools::charge_excerpts`), like those of `search_works`.
fn saved_searches(ctx: &Context, dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let c = open_read(dir)?;
    let Some(id) = int_arg(args, "id") else {
        let (offset, limit) = page_args(args, MAX_SEARCH_PAGE, MAX_SEARCH_PAGE);
        let all = searches::list(&c)?;
        let (rows, next) = page(&all, offset, limit);
        return Ok(json!({ "total": all.len(), "searches": rows.iter().map(saved_json).collect::<Vec<_>>(), "next": next }));
    };
    let s = found(searches::get(&c, id), "saved search", id, " (see saved_searches)")?;
    drop(c);
    let store = write::store(ctx)?;
    let mut out = json!({ "id": s.id, "name": s.name, "kind": s.kind, "query": cap(&s.query, 300) });
    match s.kind.as_str() {
        "bible" | "strong" | "grammar" => {
            let (offset, limit) = page_args(args, 20, MAX_SEARCH_PAGE);
            let vs = verse_search(ctx, store, &s.kind, &s.query, &s.filters, lang)?;
            let p = verse_page(store, &vs, offset as i64, limit as i64)?;
            out["edition"] = json!(vs.edition);
            if offset == 0 {
                out["total"] = json!(p.total);
            }
            out["references"] = json!(p
                .hits
                .iter()
                .map(|h| {
                    let r = refs::from_canon(h.canon_id);
                    json!({ "reference": r.label(lang), "canonId": h.canon_id, "link": format!("{}?edition={}", r.link(), vs.edition) })
                })
                .collect::<Vec<_>>());
            out["next"] = json!((p.more && !p.hits.is_empty()).then_some(offset + p.hits.len()));
        }
        "works" => {
            let (offset, limit) = page_args(args, tools::MAX_EXCERPTS, MAX_SEARCH_EXCERPTS);
            let q = tools::search_query(&s.query);
            if q.all.is_empty() {
                return Err(ToolError::new("the saved query has no search words"));
            }
            let text = |k: &str| s.filters.get(k).and_then(Value::as_str).map(str::trim).filter(|v| !v.is_empty()).map(str::to_string);
            let work_id = s.filters.get("work").and_then(|w| {
                let (slug, wl) = (w.get("slug")?.as_str()?, w.get("lang")?.as_str()?);
                ctx.works(store).ok()?.iter().find(|x| x.slug == slug && x.lang == wl).map(|x| x.id)
            });
            if s.filters.get("work").is_some() && work_id.is_none() {
                return Err(ToolError::new("the work of this saved search is not in the installed library"));
            }
            let filter = search::WorkFilter { lang: text("lang").map(|l| l.to_lowercase()), author: text("author"), work_id };
            let p = search::work_search(store, &q, &filter, offset as i64, limit as i64)?;
            if offset == 0 {
                out["total"] = json!(p.total);
            }
            out["hits"] = json!(p
                .hits
                .iter()
                .map(|h| {
                    let t: String = h.segs.iter().map(|x| x.t.as_str()).collect();
                    json!({ "citation": tools::work_citation(ctx, store, h.work_id, h.section_id, h.section_title.as_deref(), h.block_id), "kind": h.kind, "excerpt": cap(t.trim(), tools::EXCERPT_CHARS) })
                })
                .collect::<Vec<_>>());
            tools::charge_excerpts(tools::excerpt_chars(&out["hits"]))?;
            out["next"] = json!((p.more && !p.hits.is_empty()).then_some(offset + p.hits.len()));
            out["note"] = json!("Protected text: short excerpts only, counted by the reading and export limits; quote them with their citations (get_quote for more).");
        }
        "meaning" => {
            let limit = int_arg(args, "limit").unwrap_or(MAX_SEARCH_EXCERPTS as i64).clamp(1, MAX_SEARCH_EXCERPTS as i64) as usize;
            let area = match s.filters.get("area").and_then(Value::as_str) {
                Some("bible") => semantic::ConceptScope::Bible,
                Some("works") => semantic::ConceptScope::Works,
                _ => semantic::ConceptScope::All,
            };
            let wlang = s.filters.get("lang").and_then(Value::as_str).filter(|l| l.len() <= 8).unwrap_or(lang.code()).to_string();
            let version = s.filters.get("version").and_then(Value::as_str).filter(|v| !v.trim().is_empty()).map(str::to_string);
            let r = semantic::concept_search_in(store, &s.query, area, &wlang, version.as_deref(), limit)?;
            out["edition"] = json!(r.version);
            out["verses"] = json!(r
                .verses
                .iter()
                .map(|v| {
                    let p = refs::from_canon(v.canon_id);
                    json!({ "reference": p.label(lang), "text": cap(&v.text, ROW_TEXT), "link": format!("{}?edition={}", p.link(), r.version) })
                })
                .collect::<Vec<_>>());
            out["works"] = json!(r
                .works
                .iter()
                .take(MAX_SEARCH_EXCERPTS)
                .map(|w| json!({ "citation": tools::work_citation(ctx, store, w.work_id, w.section_id, w.section_title.as_deref(), w.block_id), "excerpt": tools::excerpt_text(&w.excerpt) }))
                .collect::<Vec<_>>());
            tools::charge_excerpts(tools::excerpt_chars(&out["works"]))?;
            out["noMeaning"] = json!(r.no_meaning);
        }
        other => return Err(ToolError::new(format!("a saved {other} search comes from a newer version of Socinus Studio and does not run here"))),
    }
    Ok(out)
}

// ---------------------------------------------------------------------------------------------
// The library

/// Echoes of a work paragraph or a text: `commands::echoes` exactly as the app calls it, so its
/// bounds and the read throttle (`guard::check_read(Excerpt)` per excerpt) apply unchanged; the
/// excerpts are also charged to the export budget (`tools::charge_excerpts`).
pub fn library_echoes(ctx: &Context, store: &ContentStore, args: &Args) -> Out {
    let lang = lang_arg(args);
    let scope = tools::scope_arg(args)?;
    let cursor = int_arg(args, "cursor").unwrap_or(0).clamp(0, echoes::ECHO_MAX_SHOWN as i64) as usize;
    let limit = int_arg(args, "limit").unwrap_or(echoes::ECHO_PAGE as i64).clamp(1, echoes::ECHO_MAX_PAGE as i64) as usize;
    let r = match (int_arg(args, "work"), int_arg(args, "block"), str_arg(args, "text")) {
        (Some(work), Some(block), None) => echoes::work_echoes_in(store, work, block, &scope, write::bool_arg(args, "sameAuthor", false), cursor, limit)?,
        (None, None, Some(text)) => echoes::text_echoes_in(store, &text, lang.code(), &scope, cursor, limit)?,
        _ => return Err(ToolError::new("give \"work\" and \"block\" (a paragraph of a work) or \"text\"")),
    };
    let echo_rows: Vec<Value> = r
        .echoes
        .iter()
        .map(|e| {
            json!({
                "citation": tools::work_citation(ctx, store, e.work_id, e.section_id, e.section_title.as_deref(), e.block_id),
                "excerpt": tools::excerpt_text(&e.excerpt),
                "similarity": (f64::from(e.score) * 1000.0).round() / 1000.0,
                "sharedReferences": e.shared_refs.iter().map(|s| range_label([s.canon_from, s.canon_to], lang)).collect::<Vec<_>>(),
                "sharedWords": e.shared_terms,
            })
        })
        .collect();
    tools::charge_excerpts(echo_rows.iter().map(tools::excerpt_chars).sum())?;
    Ok(json!({
        "source": r.source.as_ref().map(|s| tools::work_citation(ctx, store, s.work_id, s.section_id, None, s.block_id)),
        "lang": r.lang, "scopeWorks": r.scope_works, "noMeaning": r.no_meaning, "echoes": echo_rows, "nextCursor": r.next,
        "note": "Verbatim excerpts only; quote them with their citations.",
    }))
}

// ---------------------------------------------------------------------------------------------
// Writing tools

fn set_verse_list_note(dir: &Path, args: &Args) -> Out {
    let id = int_arg(args, "itemId").ok_or_else(|| ToolError::new("argument \"itemId\" is required"))?;
    let note = args.get("note").and_then(Value::as_str).unwrap_or("").to_string();
    let mut c = open_rw(dir)?;
    let item = found(model::get_item(&c, id), "verse list entry", id, " (see verse_list)")?;
    let list = model::get_collection(&c, item.collection_id)?;
    let act = Act::new("undo.mcp.list-note").arg("name", short(&list.name, 80));
    let (saved, undo_id) = journaled(&mut c, act, |tx| lists::set_item_note(tx, id, &note))?;
    Ok(finish(dir, &["collections"], json!({ "updated": { "itemId": saved.id, "listId": list.id, "noteChars": saved.note.chars().count() } }), undo_id))
}

fn add_verse_list_heading(dir: &Path, args: &Args) -> Out {
    let sel = write::id_or_name(args, "list").ok_or_else(|| ToolError::new("argument \"list\" (id or name) is required"))?;
    let title = need_str(args, "title")?;
    let before = int_arg(args, "before").map(|b| b.clamp(0, 10_000) as usize);
    let mut c = open_rw(dir)?;
    let list = find_list(&c, &sel)?;
    let act = Act::new("undo.mcp.list-heading").arg("title", short(&title, 80)).arg("name", short(&list.name, 80));
    let (h, undo_id) = journaled(&mut c, act, |tx| lists::add_heading(tx, list.id, &title, before))?;
    Ok(finish(dir, &["collections"], json!({ "created": { "headingId": h.id, "listId": list.id, "title": h.title } }), undo_id))
}

fn create_smart_list(dir: &Path, args: &Args) -> Out {
    let name = need_str(args, "name")?;
    let rule = args.get("rule").cloned().unwrap_or(Value::Null);
    let text = |k: &str| rule.get(k).and_then(Value::as_str).map(str::trim).unwrap_or("").to_string();
    let rule = match rule["kind"].as_str() {
        Some("highlight") => lists::Rule::Highlight {
            colors: rule["colors"].as_array().map(|l| l.iter().filter_map(Value::as_str).map(str::to_string).collect()).unwrap_or_default(),
        },
        Some("tag") => lists::Rule::Tag { tag: text("tag") },
        Some("author") => lists::Rule::Author { author: text("author") },
        _ => return Err(ToolError::new("rule.kind must be highlight, tag or author")),
    };
    rule.validate()?;
    let mut c = open_rw(dir)?;
    let (sl, undo_id) = journaled(&mut c, Act::new("undo.mcp.smart-create").arg("name", short(&name, 80)), |tx| lists::create_smart(tx, &name, &rule))?;
    Ok(finish(dir, &["collections"], json!({ "created": { "smartListId": sl.id, "name": sl.name, "rule": sl.rule } }), undo_id))
}

/// A station of `create_topic_path` / `add_topic_path_station` as the model's input.
fn station_input(ctx: &Context, v: &Value, lang: Lang) -> Result<topicpaths::StationInput, ToolError> {
    let text = |k: &str| v.get(k).and_then(Value::as_str).map(str::trim).unwrap_or("").to_string();
    let targets = ["reference", "dossier", "strong"].iter().filter(|k| !text(k).is_empty()).count();
    if targets != 1 {
        return Err(ToolError::new("a station needs exactly one of reference, dossier or strong"));
    }
    let (kind, range, target) = if !text("reference").is_empty() {
        let list = refs::parse(&text("reference"), lang)?;
        let [p] = list.as_slice() else { return Err(ToolError::new("a station is one passage")) };
        let s = span_of(ctx, p, write::MAX_VERSES);
        (topicpaths::Kind::Bible, Some([s.from, s.to]), String::new())
    } else if !text("dossier").is_empty() {
        (topicpaths::Kind::Dossier, None, text("dossier"))
    } else {
        let (testament, n) = tools::parse_strong(&text("strong")).ok_or_else(|| ToolError::new("invalid Strong number (e.g. G26, H430)"))?;
        (topicpaths::Kind::Entity, None, format!("word:{}{n}", if testament == "NT" { 'G' } else { 'H' }))
    };
    Ok(topicpaths::StationInput { kind, range, work: None, target, title: text("title"), comment: text("comment"), question: text("question") })
}

fn create_topic_path(ctx: &Context, dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let title = need_str(args, "title")?;
    let stations = args.get("stations").and_then(Value::as_array).cloned().unwrap_or_default();
    if stations.len() > MAX_STATIONS {
        return Err(ToolError::new(format!("at most {MAX_STATIONS} stations per call")));
    }
    let stations = stations.iter().map(|s| station_input(ctx, s, lang)).collect::<Result<Vec<_>, _>>()?;
    let input = topicpaths::PathInput { title: title.clone(), intro: str_arg(args, "intro").unwrap_or_default(), origin: String::new(), stations };
    let mut c = open_rw(dir)?;
    let (p, undo_id) = journaled(&mut c, Act::new("undo.mcp.topicpath-create").arg("title", short(&title, 80)), |tx| topicpaths::create(tx, &input))?;
    Ok(finish(dir, &["topicpaths"], json!({ "created": { "topicPathId": p.id, "title": p.title, "stations": p.stations.len() } }), undo_id))
}

fn add_topic_path_station(ctx: &Context, dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let id = int_arg(args, "path").ok_or_else(|| ToolError::new("argument \"path\" is required"))?;
    let station = station_input(ctx, args.get("station").unwrap_or(&Value::Null), lang)?;
    let at = int_arg(args, "position").map(|p| p.clamp(0, topicpaths::MAX_STATIONS as i64) as usize);
    let mut c = open_rw(dir)?;
    let p = found(topicpaths::get(&c, id), "topic path", id, " (see topic_paths)")?;
    let act = Act::new("undo.mcp.topicpath-station").arg("title", short(&p.title, 80));
    let (p, undo_id) = journaled(&mut c, act, |tx| topicpaths::add_station(tx, id, &station, at))?;
    Ok(finish(dir, &["topicpaths"], json!({ "updated": { "topicPathId": p.id, "title": p.title, "stations": p.stations.len() } }), undo_id))
}

fn create_illustration(ctx: &Context, dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let title = need_str(args, "title")?;
    let kind = match str_arg(args, "kind").as_deref() {
        None | Some("illustration") => illustrations::Kind::Illustration,
        Some("story") => illustrations::Kind::Story,
        Some("quote") => illustrations::Kind::Quote,
        Some(k) => return Err(ToolError::new(format!("unknown kind {k}"))),
    };
    let passages_list = if str_arg(args, "references").is_some() { ranges(ctx, &passages(args, "references", lang, illustrations::MAX_PASSAGES)?) } else { Vec::new() };
    let tags: Vec<String> = args.get("tags").and_then(Value::as_array).map(|l| l.iter().filter_map(Value::as_str).map(|t| t.trim().to_string()).filter(|t| !t.is_empty()).collect()).unwrap_or_default();
    let input = illustrations::Input {
        kind,
        title: title.clone(),
        body: args.get("body").and_then(Value::as_str).unwrap_or("").to_string(),
        source: str_arg(args, "source").unwrap_or_default(),
        tags,
        passages: passages_list,
    };
    let mut c = open_rw(dir)?;
    let (it, undo_id) = journaled(&mut c, Act::new("undo.mcp.illustration").arg("title", short(&title, 80)), |tx| illustrations::create(tx, &input))?;
    Ok(finish(dir, &["illustrations"], json!({ "created": { "illustrationId": it.id, "kind": it.kind, "title": it.title, "tags": it.tags, "passages": it.passages.len() } }), undo_id))
}

fn add_preaching_log_entry(ctx: &Context, dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let title = need_str(args, "title")?;
    let date = need_str(args, "date")?;
    let day = parse_date(&date).ok_or_else(|| ToolError::new("\"date\" must be a date YYYY-MM-DD"))?;
    // Noon of that day in the user's zone, as the app stores a date picked by hand.
    let noon = day * 86_400 + 43_200;
    let held_at = (noon - write::local_offset(noon)) * 1000;
    let passages_list = if str_arg(args, "references").is_some() { ranges(ctx, &passages(args, "references", lang, MAX_REFS)?) } else { Vec::new() };
    let input = preaching::EntryInput {
        held_at,
        duration_s: 0,
        kind: preaching::Kind::Manual,
        title: title.clone(),
        place: str_arg(args, "place").unwrap_or_default(),
        passages: passages_list,
        marks: Vec::new(),
    };
    let mut c = open_rw(dir)?;
    let (e, undo_id) = journaled(&mut c, Act::new("undo.mcp.preaching").arg("title", short(&title, 80)), |tx| preaching::create(tx, &input))?;
    Ok(finish(dir, &["preaching"], json!({ "created": { "entryId": e.id, "date": date_of(e.held_at), "title": e.title, "passages": e.passages.len() } }), undo_id))
}

fn create_quiz_draft(ctx: &Context, dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let title = need_str(args, "title")?;
    let version = write::edition_or_default(ctx, args, lang)?;
    let store = write::store(ctx)?;
    let list = passages(args, "reference", lang, quizgen::MAX_GEN_RANGES)?;
    let kinds: Vec<quiz::Kind> = match args.get("kinds").and_then(Value::as_array) {
        Some(l) => l.iter().map(|k| serde_json::from_value(k.clone()).map_err(|_| ToolError::new(format!("unknown question kind {k}")))).collect::<Result<_, _>>()?,
        None => vec![quiz::Kind::Gap, quiz::Kind::TrueFalse, quiz::Kind::Reference, quiz::Kind::Book],
    };
    let request = quizgen::GenRequest {
        version: version.clone(),
        ranges: list.iter().map(|p| [p.canon_from(), p.canon_to()]).collect(),
        kinds,
        count: int_arg(args, "count").unwrap_or(10).clamp(1, i64::from(MAX_QUIZ)) as u32,
        lang: lang.code().to_string(),
        seed: user::now_ms() as u64,
    };
    quizgen::check_request(&request)?;
    let questions = store.with(crate::commands::bible::locate_version(&request.version), |c| quizgen::generate(c, &request))?;
    if questions.is_empty() {
        return Err(ToolError::new("no questions could be made from these passages; try a longer passage"));
    }
    let input = quiz::Input { title: title.clone(), body: quiz::Body { version: version.clone(), lang: lang.code().to_string(), seconds: 0, teams: Vec::new(), questions } };
    let mut c = open_rw(dir)?;
    let (q, undo_id) = journaled(&mut c, Act::new("undo.mcp.quiz").arg("title", short(&title, 80)), |tx| quiz::create(tx, &input))?;
    let kinds: Vec<Value> = q.body.questions.iter().map(|x| json!(x.kind)).collect();
    Ok(finish(dir, &["quizzes"], json!({ "created": { "quizId": q.id, "title": q.title, "edition": version, "questions": q.body.questions.len(), "kinds": kinds } }), undo_id))
}

fn create_cross_reference(ctx: &Context, dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let from = one_range(ctx, args, "from", lang)?;
    let to = one_range(ctx, args, "to", lang)?;
    let input = xl::LinkInput {
        from,
        to,
        kind: str_arg(args, "kind").unwrap_or_default(),
        label: str_arg(args, "label").unwrap_or_default(),
        note: args.get("note").and_then(Value::as_str).unwrap_or("").to_string(),
    };
    let anchor = bible_anchor(None, write::Span { from: from[0], to: from[1], verses: 1 });
    let mut c = open_rw(dir)?;
    let (r, undo_id) = journaled(&mut c, Act::new("undo.mcp.crosslink").anchor(&anchor), |tx| xl::create_link(tx, &input))?;
    let mut out = json!({ "crossReference": link_json(&r.link, lang), "created": r.created });
    if !r.created {
        out["note"] = json!("This link already existed (in either direction); nothing changed.");
    }
    Ok(finish(dir, &["crosslinks"], out, undo_id))
}

fn delete_cross_reference(dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let id = int_arg(args, "id").ok_or_else(|| ToolError::new("argument \"id\" is required"))?;
    let mut c = open_rw(dir)?;
    let l = found(xl::get_link(&c, id), "own cross reference", id, " (see own_cross_references)")?;
    let anchor = bible_anchor(None, write::Span { from: l.from[0], to: l.from[1], verses: 1 });
    let (_, undo_id) = journaled(&mut c, Act::new("undo.mcp.crosslink-delete").anchor(&anchor), |tx| xl::delete_link(tx, id))?;
    Ok(finish(dir, &["crosslinks"], json!({ "deleted": link_json(&l, lang) }), undo_id))
}

// ---- chains ----

fn chain_json(k: &xl::Chain) -> Value {
    json!({ "chainId": k.id, "title": k.title, "passages": k.members.len() })
}

/// The undo label arg of a chain: its title, shortened.
fn chain_act(key: &'static str, title: &str) -> Act {
    Act::new(key).arg("title", short(title, 80))
}

fn member_input(ctx: &Context, args: &Args, lang: Lang, note: String) -> Result<xl::MemberInput, ToolError> {
    Ok(xl::MemberInput { range: one_range(ctx, args, "reference", lang)?, note })
}

fn create_chain(ctx: &Context, dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let title = need_str(args, "title")?;
    let list = args.get("passages").and_then(Value::as_array).cloned().unwrap_or_default();
    if list.len() > MAX_CHAIN_PASSAGES {
        return Err(ToolError::new(format!("at most {MAX_CHAIN_PASSAGES} passages per call")));
    }
    let members = list
        .iter()
        .map(|m| {
            let a = m.as_object().cloned().unwrap_or_default();
            member_input(ctx, &a, lang, a.get("note").and_then(Value::as_str).unwrap_or("").to_string())
        })
        .collect::<Result<Vec<_>, _>>()?;
    let input = xl::ChainInput { title: title.clone(), intro: args.get("intro").and_then(Value::as_str).unwrap_or("").to_string(), members };
    let mut c = open_rw(dir)?;
    let (k, undo_id) = journaled(&mut c, chain_act("undo.mcp.chain-create", &title), |tx| xl::create_chain(tx, &input))?;
    Ok(finish(dir, &["crosslinks"], json!({ "created": chain_json(&k), "memberIds": k.members.iter().map(|m| m.id).collect::<Vec<_>>() }), undo_id))
}

fn update_chain(dir: &Path, args: &Args) -> Out {
    let id = int_arg(args, "id").ok_or_else(|| ToolError::new("argument \"id\" is required"))?;
    let title = args.get("title").and_then(Value::as_str);
    let intro = args.get("intro").and_then(Value::as_str);
    if title.is_none() && intro.is_none() {
        return Err(ToolError::new("give \"title\" or \"intro\""));
    }
    let mut c = open_rw(dir)?;
    let k = found(xl::get_chain(&c, id), "chain", id, " (see chain)")?;
    let (title, intro) = (title.unwrap_or(&k.title).to_string(), intro.unwrap_or(&k.intro).to_string());
    let (k, undo_id) = journaled(&mut c, chain_act("undo.mcp.chain-edit", &k.title), |tx| xl::update_chain(tx, id, &title, &intro))?;
    Ok(finish(dir, &["crosslinks"], json!({ "updated": chain_json(&k) }), undo_id))
}

fn delete_chain(dir: &Path, args: &Args) -> Out {
    let id = int_arg(args, "id").ok_or_else(|| ToolError::new("argument \"id\" is required"))?;
    let mut c = open_rw(dir)?;
    let k = found(xl::get_chain(&c, id), "chain", id, " (see chain)")?;
    let (_, undo_id) = journaled(&mut c, chain_act("undo.mcp.chain-delete", &k.title), |tx| xl::delete_chain(tx, id))?;
    Ok(finish(dir, &["crosslinks"], json!({ "deleted": chain_json(&k) }), undo_id))
}

/// The chain of a step, for its title in the undo label.
fn chain_of_member(c: &Connection, member_id: i64) -> Result<xl::Chain, ToolError> {
    let chain_id: Option<i64> = c.query_row("SELECT chain_id FROM chain_member WHERE id = ?1", [member_id], |r| r.get(0)).optional().map_err(write::sql)?;
    let chain_id = chain_id.ok_or_else(|| not_found("chain step", member_id, " (see chain)"))?;
    Ok(xl::get_chain(c, chain_id)?)
}

fn add_chain_passage(ctx: &Context, dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let id = int_arg(args, "chain").ok_or_else(|| ToolError::new("argument \"chain\" is required"))?;
    let m = member_input(ctx, args, lang, args.get("note").and_then(Value::as_str).unwrap_or("").to_string())?;
    let at = int_arg(args, "position").map(|p| p.clamp(0, xl::MAX_MEMBERS as i64) as usize);
    let anchor = bible_anchor(None, write::Span { from: m.range[0], to: m.range[1], verses: 1 });
    let mut c = open_rw(dir)?;
    let k = found(xl::get_chain(&c, id), "chain", id, " (see chain)")?;
    let before: Vec<i64> = k.members.iter().map(|x| x.id).collect();
    let (k, undo_id) = journaled(&mut c, chain_act("undo.mcp.chain-add", &k.title).anchor(&anchor), |tx| xl::add_member(tx, id, &m, at))?;
    let (step, member) = k.members.iter().enumerate().find(|(_, x)| !before.contains(&x.id)).map(|(i, x)| (i + 1, x.id)).unwrap_or((0, 0));
    Ok(finish(dir, &["crosslinks"], json!({ "updated": chain_json(&k), "added": { "memberId": member, "step": step, "reference": range_label(m.range, lang) } }), undo_id))
}

fn update_chain_passage(ctx: &Context, dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let id = int_arg(args, "memberId").ok_or_else(|| ToolError::new("argument \"memberId\" is required"))?;
    if !args.contains_key("reference") && !args.contains_key("note") {
        return Err(ToolError::new("give \"reference\" or \"note\""));
    }
    let range = if args.contains_key("reference") { Some(one_range(ctx, args, "reference", lang)?) } else { None };
    let mut c = open_rw(dir)?;
    let k = chain_of_member(&c, id)?;
    let current = k.members.iter().find(|m| m.id == id).ok_or_else(|| not_found("chain step", id, " (see chain)"))?;
    let m = xl::MemberInput { range: range.unwrap_or(current.range), note: args.get("note").and_then(Value::as_str).map_or_else(|| current.note.clone(), str::to_string) };
    let (k, undo_id) = journaled(&mut c, chain_act("undo.mcp.chain-step", &k.title), |tx| xl::update_member(tx, id, &m))?;
    Ok(finish(dir, &["crosslinks"], json!({ "updated": chain_json(&k), "memberId": id, "reference": range_label(m.range, lang) }), undo_id))
}

fn remove_chain_passage(dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let id = int_arg(args, "memberId").ok_or_else(|| ToolError::new("argument \"memberId\" is required"))?;
    let mut c = open_rw(dir)?;
    let k = chain_of_member(&c, id)?;
    let gone = k.members.iter().find(|m| m.id == id).map(|m| range_label(m.range, lang));
    let (k, undo_id) = journaled(&mut c, chain_act("undo.mcp.chain-remove", &k.title), |tx| xl::delete_member(tx, id))?;
    Ok(finish(dir, &["crosslinks"], json!({ "updated": chain_json(&k), "removed": { "memberId": id, "reference": gone } }), undo_id))
}

fn reorder_chain(dir: &Path, args: &Args) -> Out {
    let id = int_arg(args, "chain").ok_or_else(|| ToolError::new("argument \"chain\" is required"))?;
    let ids: Vec<i64> = args.get("memberIds").and_then(Value::as_array).map(|l| l.iter().filter_map(Value::as_i64).collect()).unwrap_or_default();
    if ids.is_empty() || ids.len() > xl::MAX_MEMBERS {
        return Err(ToolError::new(format!("give 1 to {} step ids", xl::MAX_MEMBERS)));
    }
    let mut c = open_rw(dir)?;
    let k = found(xl::get_chain(&c, id), "chain", id, " (see chain)")?;
    let (k, undo_id) = journaled(&mut c, chain_act("undo.mcp.chain-reorder", &k.title), |tx| xl::reorder_members(tx, id, &ids))?;
    Ok(finish(dir, &["crosslinks"], json!({ "updated": chain_json(&k), "memberIds": k.members.iter().map(|m| m.id).collect::<Vec<_>>() }), undo_id))
}

// ---- memory verses ----

fn review_memory_verse(dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let id = int_arg(args, "id").ok_or_else(|| ToolError::new("argument \"id\" is required"))?;
    let grade = match str_arg(args, "grade").as_deref() {
        Some("again") => 0,
        Some("hard") => 1,
        Some("good") => 2,
        Some("easy") => 3,
        _ => return Err(ToolError::new("grade must be again, hard, good or easy")),
    };
    let today = write::local_day();
    let mut c = open_rw(dir)?;
    let v = found(memory::get(&c, id), "memory verse", id, " (see memory_verses)")?;
    let r = memory::review(&v, grade, today)?;
    let anchor = bible_anchor(Some(v.version.clone()), write::Span { from: v.canon_from, to: v.canon_to, verses: 1 });
    let (saved, undo_id) = journaled(&mut c, Act::new("undo.mcp.memory-review").anchor(&anchor), |tx| memory::grade(tx, id, &r))?;
    Ok(finish(dir, &["memory"], json!({ "reviewed": memory_json(&saved, today, lang), "grade": str_arg(args, "grade") }), undo_id))
}

fn remove_memory_verses(dir: &Path, args: &Args) -> Out {
    let mut ids: Vec<i64> = args.get("ids").and_then(Value::as_array).map(|l| l.iter().filter_map(Value::as_i64).collect()).unwrap_or_default();
    ids.sort_unstable();
    ids.dedup();
    if ids.is_empty() || ids.len() > MAX_MEMORY_REMOVE {
        return Err(ToolError::new(format!("give 1 to {MAX_MEMORY_REMOVE} ids")));
    }
    let mut c = open_rw(dir)?;
    let known: Vec<i64> = ids.iter().copied().filter(|id| memory::get(&c, *id).is_ok()).collect();
    if known.is_empty() {
        return Err(ToolError::new("none of these ids is a memory verse (see memory_verses)"));
    }
    let (n, undo_id) = journaled(&mut c, Act::new("undo.mcp.memory-remove").arg("n", known.len()), |tx| memory::remove(tx, &known))?;
    let unknown: Vec<i64> = ids.into_iter().filter(|id| !known.contains(id)).collect();
    Ok(finish(dir, &["memory"], json!({ "removed": n, "unknownIds": unknown }), undo_id))
}

// ---- run sheets ----

/// A sermon document and its run sheet (empty when it has none).
fn sermon_sheet(c: &Connection, id: i64) -> Result<(model::NoteDocument, structured::RunSheet), ToolError> {
    let d = found(model::get_document(c, id), "document", id, " (see my_notes)")?;
    if d.kind != "sermon" {
        return Err(ToolError::new(format!("document {id} is a {}, not a sermon", d.kind)));
    }
    let sheet = match d.doc.get("runSheet") {
        Some(v) if !v.is_null() => serde_json::from_value(v.clone()).map_err(|e| ToolError::new(format!("unreadable run sheet: {e}")))?,
        _ => structured::RunSheet::default(),
    };
    Ok((d, sheet))
}

/// Stores `sheet` in the sermon as the sermon editor does (the whole document through
/// `model::update_document`, which checks the sheet again with `user::structured`): one undo entry.
fn save_sheet(mut c: Connection, d: &model::NoteDocument, sheet: &structured::RunSheet, key: &'static str) -> Result<Option<i64>, ToolError> {
    let mut doc = d.doc.clone();
    doc["runSheet"] = serde_json::to_value(sheet).map_err(|e| ToolError::new(e.to_string()))?;
    let act = Act::new(key).arg("title", short(&d.title, 80));
    let (_, undo_id) = journaled_mut(&mut c, act, |c| model::update_document(c, d.id, &d.title, &doc, &d.tags))?;
    Ok(undo_id)
}

/// Passages of a cue (at most [`CUE_REFS`]); an empty text gives none.
fn cue_refs(ctx: &Context, args: &Args, lang: Lang) -> Result<Vec<structured::Range>, ToolError> {
    if str_arg(args, "references").is_none_or(|t| t.trim().is_empty()) {
        return Ok(Vec::new());
    }
    Ok(ranges(ctx, &passages(args, "references", lang, CUE_REFS)?).into_iter().map(|[a, b]| structured::Range { canon_from: a, canon_to: b }).collect())
}

fn cue_kind(args: &Args) -> Result<Option<(structured::CueKind, u32)>, ToolError> {
    let Some(k) = str_arg(args, "kind") else { return Ok(None) };
    let i = CUE_KINDS.iter().position(|x| *x == k).ok_or_else(|| ToolError::new(format!("unknown cue kind {k}")))?;
    let kind = serde_json::from_value(json!(k)).map_err(|_| ToolError::new(format!("unknown cue kind {k}")))?;
    Ok(Some((kind, CUE_DEFAULT_S[i])))
}

/// A new cue id in the style of the editor's (`randomId`), unique in the sheet.
fn new_cue_id(sheet: &structured::RunSheet) -> String {
    let base = user::now_ms();
    (0u32..)
        .map(|n| format!("mcp-{}-{n}", radix36(base as u64)))
        .find(|id| !sheet.cues.iter().any(|c| &c.id == id))
        .unwrap_or_default()
}

fn radix36(mut n: u64) -> String {
    let digits = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut out = Vec::new();
    loop {
        out.push(digits[(n % 36) as usize]);
        n /= 36;
        if n == 0 {
            break;
        }
    }
    out.reverse();
    String::from_utf8(out).unwrap_or_default()
}

fn cue_json(c: &structured::Cue, at: usize, lang: Lang) -> Value {
    json!({
        "cueId": c.id, "position": at, "kind": c.kind, "title": c.title, "plannedSeconds": c.planned_s, "fixed": c.fixed,
        "passages": c.refs.iter().map(|r| range_label([r.canon_from, r.canon_to], lang)).collect::<Vec<_>>(), "notes": cap(&c.notes, ROW_TEXT),
    })
}

fn add_run_sheet_cue(ctx: &Context, dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let id = int_arg(args, "documentId").ok_or_else(|| ToolError::new("argument \"documentId\" is required"))?;
    let (kind, default_s) = cue_kind(args)?.ok_or_else(|| ToolError::new("argument \"kind\" is required"))?;
    let title = need_str(args, "title")?;
    let refs = cue_refs(ctx, args, lang)?;
    let c = open_rw(dir)?;
    let (d, mut sheet) = sermon_sheet(&c, id)?;
    if sheet.cues.len() >= structured::MAX_CUES {
        return Err(ToolError::new(format!("the run sheet has the most cues it can hold ({})", structured::MAX_CUES)));
    }
    let planned = int_arg(args, "plannedSeconds").map(|p| p.clamp(0, i64::from(structured::MAX_CUE_S)) as u32);
    let cue = structured::Cue {
        id: new_cue_id(&sheet),
        kind,
        title: title.trim().chars().take(CUE_TITLE).collect(),
        planned_s: planned.unwrap_or(default_s),
        refs,
        notes: args.get("notes").and_then(Value::as_str).unwrap_or("").to_string(),
        fixed: planned.is_some(),
        ..Default::default()
    };
    let at = int_arg(args, "position").map_or(sheet.cues.len(), |p| (p.max(0) as usize).min(sheet.cues.len()));
    sheet.cues.insert(at, cue.clone());
    let undo_id = save_sheet(c, &d, &sheet, "undo.mcp.cue-add")?;
    Ok(finish(dir, &["documents"], json!({ "created": cue_json(&cue, at, lang), "documentId": id, "cues": sheet.cues.len() }), undo_id))
}

fn find_cue(sheet: &structured::RunSheet, args: &Args) -> Result<usize, ToolError> {
    let cue = need_str(args, "cueId")?;
    sheet.cues.iter().position(|c| c.id == cue).ok_or_else(|| ToolError::new(format!("no cue \"{}\" in this run sheet (see sermon_outline with part runSheet)", short(&cue, 64))))
}

fn update_run_sheet_cue(ctx: &Context, dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let id = int_arg(args, "documentId").ok_or_else(|| ToolError::new("argument \"documentId\" is required"))?;
    if !["kind", "title", "plannedSeconds", "notes", "references", "position"].iter().any(|k| args.get(*k).is_some_and(|v| !v.is_null())) {
        return Err(ToolError::new("give at least one of kind, title, plannedSeconds, notes, references, position"));
    }
    let kind = cue_kind(args)?;
    let refs = if args.contains_key("references") { Some(cue_refs(ctx, args, lang)?) } else { None };
    let c = open_rw(dir)?;
    let (d, mut sheet) = sermon_sheet(&c, id)?;
    let i = find_cue(&sheet, args)?;
    let mut cue = sheet.cues.remove(i);
    if let Some((k, _)) = kind {
        cue.kind = k;
    }
    if let Some(t) = str_arg(args, "title") {
        cue.title = t.trim().chars().take(CUE_TITLE).collect();
    }
    if let Some(p) = int_arg(args, "plannedSeconds") {
        // A length set by hand is kept when the app rebuilds the sheet (`updateCue`).
        cue.planned_s = p.clamp(0, i64::from(structured::MAX_CUE_S)) as u32;
        cue.fixed = true;
    }
    if let Some(n) = args.get("notes").and_then(Value::as_str) {
        cue.notes = n.to_string();
    }
    if let Some(r) = refs {
        cue.refs = r;
    }
    let at = int_arg(args, "position").map_or(i, |p| (p.max(0) as usize).min(sheet.cues.len()));
    sheet.cues.insert(at, cue.clone());
    let undo_id = save_sheet(c, &d, &sheet, "undo.mcp.cue-edit")?;
    Ok(finish(dir, &["documents"], json!({ "updated": cue_json(&cue, at, lang), "documentId": id }), undo_id))
}

fn remove_run_sheet_cue(dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let id = int_arg(args, "documentId").ok_or_else(|| ToolError::new("argument \"documentId\" is required"))?;
    let c = open_rw(dir)?;
    let (d, mut sheet) = sermon_sheet(&c, id)?;
    let i = find_cue(&sheet, args)?;
    let cue = sheet.cues.remove(i);
    let undo_id = save_sheet(c, &d, &sheet, "undo.mcp.cue-remove")?;
    Ok(finish(dir, &["documents"], json!({ "removed": cue_json(&cue, i, lang), "documentId": id, "cues": sheet.cues.len() }), undo_id))
}

/// Chapters (KJV) the passages touch, each once, in canon order.
fn chapters_of_passages(list: &[Passage]) -> Result<Vec<reading::ChapterRef>, ToolError> {
    let mut out: Vec<reading::ChapterRef> = Vec::new();
    for p in list {
        for ch in p.chapter_from..=p.chapter_to {
            if out.len() > reading::MAX_MARK {
                return Err(ToolError::new(format!("at most {} chapters per call", reading::MAX_MARK)));
            }
            out.push(reading::ChapterRef { book: p.book, chapter: ch });
        }
    }
    out.sort_unstable();
    out.dedup();
    for ch in &out {
        let name = refs::from_canon_range(ch.book * 1_000_000 + ch.chapter * 1000, ch.book * 1_000_000 + ch.chapter * 1000 + 999).label(Lang::En);
        reading::check_chapter(*ch).map_err(|_| ToolError::new(format!("{name} is not a chapter in KJV numbering")))?;
    }
    if out.is_empty() || out.len() > reading::MAX_MARK {
        return Err(ToolError::new(format!("give 1 to {} chapters", reading::MAX_MARK)));
    }
    Ok(out)
}

fn mark_chapters(ctx: &Context, dir: &Path, args: &Args, read: bool) -> Out {
    let lang = lang_arg(args);
    let chapters = chapters_of_passages(&passages(args, "reference", lang, MAX_REFS)?)?;
    let version = if read { write::opt_edition(ctx, args)? } else { None };
    if let Some(v) = &version {
        reading::check_version(v)?;
    }
    let n = chapters.len();
    let mut c = open_rw(dir)?;
    let (rows, undo_id) = if read {
        journaled(&mut c, Act::new("undo.mcp.reading-mark").arg("n", n), |tx| reading::mark(tx, &chapters, version.as_deref(), user::now_ms()))?
    } else {
        journaled(&mut c, Act::new("undo.mcp.reading-unmark").arg("n", n), |tx| reading::unmark(tx, &chapters))?
    };
    let key = if read { "readingsAdded" } else { "readingsRemoved" };
    Ok(finish(dir, &["reading"], json!({ "chapters": n, key: rows, "edition": version }), undo_id))
}

// ---------------------------------------------------------------------------------------------
// Reading plan days → chapters (for `set_reading_plan_day`)

/// Days of the bundled plans (`src/panels/plans/plans.json`): per plan id, per day its canon ranges.
fn bundled_plans() -> &'static HashMap<String, Vec<Vec<[i64; 2]>>> {
    static PLANS: OnceLock<HashMap<String, Vec<Vec<[i64; 2]>>>> = OnceLock::new();
    PLANS.get_or_init(|| {
        let data: Value = serde_json::from_str(include_str!("../../../src/panels/plans/plans.json")).unwrap_or(Value::Null);
        let mut out = HashMap::new();
        for p in data["plans"].as_array().into_iter().flatten() {
            let Some(id) = p["id"].as_str() else { continue };
            let days = p["days"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|d| d["r"].as_array().into_iter().flatten().filter_map(|r| Some([r.get(0)?.as_i64()?, r.get(1)?.as_i64()?])).collect())
                .collect();
            out.insert(id.to_string(), days);
        }
        out
    })
}

/// Chapters a plan reading finishes: every chapter it reads to its last verse (`chaptersOfReading`
/// in `src/panels/progress/planChapters.ts`).
fn chapters_of_reading([from, to]: [i64; 2]) -> Vec<reading::ChapterRef> {
    let book = from / 1_000_000;
    let first = from / 1000 % 1000;
    let last = to / 1000 % 1000;
    let mut out = Vec::new();
    for c in first.max(1)..=last {
        if c == last {
            let verse = to % 1000;
            let count = usize::try_from(book - 1)
                .ok()
                .and_then(|b| crate::modules::books::KJV_VERSE_COUNTS.get(b))
                .and_then(|counts| usize::try_from(c - 1).ok().and_then(|i| counts.get(i)))
                .map(|n| i64::from(*n));
            if count.is_none_or(|n| verse < n) {
                continue;
            }
        }
        if c <= reading::chapters_of(book) {
            out.push(reading::ChapterRef { book, chapter: c });
        }
    }
    out
}

/// Chapters a day of a plan finishes, as the plans panel passes them to `user_plan_mark`
/// (`chaptersOfDay`): a bundled plan's day from `plans.json`, a custom plan's (`u-…`) from its spec
/// with the UI's generator (`custom_plans::generate_days`, the port of `generate.ts`), a synced
/// plan of Socinus Bible's from its readings (`custom_plans::app`). `None` for an unknown plan or
/// day, or a custom spec this version cannot read.
pub fn plan_day_chapters(c: &Connection, plan_id: &str, day: i64) -> Option<Vec<reading::ChapterRef>> {
    let i = usize::try_from(day - 1).ok()?;
    let readings: Vec<[i64; 2]> = if plan_id.starts_with("u-") {
        let plan = user::custom_plans::get(c, plan_id).ok()?;
        user::custom_plans::generate_days(&plan.spec).into_iter().nth(i)?.readings
    } else if let Some(days) = bundled_plans().get(plan_id) {
        days.get(i)?.clone()
    } else {
        user::custom_plans::app::days(c, plan_id)?.into_iter().nth(i)?.readings
    };
    let mut out: Vec<reading::ChapterRef> = Vec::new();
    for r in readings {
        for c in chapters_of_reading(r) {
            if !out.contains(&c) {
                out.push(c);
            }
        }
    }
    out.truncate(reading::MAX_PLAN_DAY_CHAPTERS);
    Some(out)
}

// ---------------------------------------------------------------------------------------------
// Dispatch

/// Runs one tool of this module that reads or changes the user's data; the switches and the schema
/// were checked by `tools::call`.
pub fn call(ctx: &Context, name: &str, args: &Args) -> Out {
    let dir = write::data_dir(ctx)?;
    match name {
        "verse_list" => verse_list(ctx, dir, args),
        "topic_paths" => topic_paths(dir, args),
        "illustrations" => illustrations_tool(ctx, dir, args),
        "sermon_outline" => sermon_outline(dir, args),
        "preaching_log" => preaching_log(ctx, dir, args),
        "trainer_stats" => trainer_stats(dir),
        "quizzes" => quizzes(dir, args),
        "own_cross_references" => own_cross_references(ctx, dir, args),
        "chain" => chain(dir, args),
        "reading_progress" => reading_progress(ctx, dir, args),
        "saved_searches" => saved_searches(ctx, dir, args),
        "memory_verses" => memory_verses(dir, args),
        "review_memory_verse" => review_memory_verse(dir, args),
        "remove_memory_verses" => remove_memory_verses(dir, args),
        "add_run_sheet_cue" => add_run_sheet_cue(ctx, dir, args),
        "update_run_sheet_cue" => update_run_sheet_cue(ctx, dir, args),
        "remove_run_sheet_cue" => remove_run_sheet_cue(dir, args),
        "set_verse_list_note" => set_verse_list_note(dir, args),
        "add_verse_list_heading" => add_verse_list_heading(dir, args),
        "create_smart_list" => create_smart_list(dir, args),
        "create_topic_path" => create_topic_path(ctx, dir, args),
        "add_topic_path_station" => add_topic_path_station(ctx, dir, args),
        "create_illustration" => create_illustration(ctx, dir, args),
        "add_preaching_log_entry" => add_preaching_log_entry(ctx, dir, args),
        "create_quiz_draft" => create_quiz_draft(ctx, dir, args),
        "create_cross_reference" => create_cross_reference(ctx, dir, args),
        "delete_cross_reference" => delete_cross_reference(dir, args),
        "mark_chapters_read" => mark_chapters(ctx, dir, args, true),
        "unmark_chapters_read" => mark_chapters(ctx, dir, args, false),
        "create_chain" => create_chain(ctx, dir, args),
        "update_chain" => update_chain(dir, args),
        "delete_chain" => delete_chain(dir, args),
        "add_chain_passage" => add_chain_passage(ctx, dir, args),
        "update_chain_passage" => update_chain_passage(ctx, dir, args),
        "remove_chain_passage" => remove_chain_passage(dir, args),
        "reorder_chain" => reorder_chain(dir, args),
        other => Err(ToolError::new(format!("unknown tool {other}"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_schema_is_closed_and_bounded() {
        fn walk(path: &str, v: &Value) {
            match v["type"].as_str() {
                Some("object") => {
                    assert_eq!(v["additionalProperties"], false, "{path}: closed");
                    for (k, p) in v["properties"].as_object().unwrap() {
                        // "path" is only ever a topic path id, never a file path.
                        assert!(k != "path" || p["type"] == "integer", "{path}: no file paths");
                        assert!(!k.to_lowercase().contains("sql") && !k.to_lowercase().contains("file"), "{path}.{k}");
                        walk(&format!("{path}.{k}"), p);
                    }
                }
                Some("array") => {
                    assert!(v["maxItems"].as_u64().is_some(), "{path}: maxItems");
                    walk(&format!("{path}[]"), &v["items"]);
                }
                Some("string") => assert!(v["maxLength"].as_u64().is_some() || v["enum"].is_array(), "{path}: maxLength"),
                Some("integer") => assert!(v["minimum"].is_number(), "{path}: minimum"),
                _ => {
                    if v["type"].is_array() {
                        assert!(v["maxLength"].is_number(), "{path}: maxLength");
                    }
                }
            }
        }
        for d in definitions() {
            assert!(is_study_tool(d.name), "{}", d.name);
            assert!(d.description.chars().count() > 40, "{}", d.name);
            let mut schema = d.schema.clone();
            if d.name == "library_echoes" {
                // `scope` is the shared scope of cited_answer (closed, bounded lists; checked again by
                // `semantic::scope_works`).
                assert_eq!(schema["properties"]["scope"]["additionalProperties"], false);
                schema["properties"].as_object_mut().unwrap().remove("scope");
            }
            walk(d.name, &schema);
        }
        assert_eq!(definitions().len(), READ_TOOLS.len() + WRITE_TOOLS.len() + 1);
    }

    #[test]
    fn validation_refuses_unknown_fields_wrong_types_and_oversize_input() {
        let a = |v: Value| v.as_object().unwrap().clone();
        assert!(validate("verse_list", &a(json!({ "list": 3, "limit": 10 }))).is_ok());
        assert!(validate("verse_list", &a(json!({ "list": "Grace", "offset": null }))).is_ok());
        let e = validate("verse_list", &a(json!({ "list": 3, "sql": "SELECT * FROM note" }))).unwrap_err().0;
        assert!(e.contains("unknown argument \"sql\""), "{e}");
        assert!(validate("verse_list", &a(json!({ "list": 3, "path": "../../etc/passwd" }))).unwrap_err().0.contains("unknown argument"));
        assert!(validate("verse_list", &a(json!({ "limit": 1000 }))).unwrap_err().0.contains("out of range"));
        assert!(validate("verse_list", &a(json!({ "list": "x".repeat(201) }))).unwrap_err().0.contains("at most 200"));
        assert!(validate("chain", &a(json!({ "id": "1 OR 1=1" }))).unwrap_err().0.contains("must be integer"));
        assert!(validate("set_verse_list_note", &a(json!({ "itemId": 1 }))).unwrap_err().0.contains("\"note\" is required"));
        assert!(validate("set_verse_list_note", &a(json!({ "itemId": 1, "note": "x".repeat(lists::MAX_NOTE + 1) }))).is_err());
        assert!(validate("create_smart_list", &a(json!({ "name": "x", "rule": { "kind": "search", "query": "x" } }))).is_err());
        assert!(validate("create_smart_list", &a(json!({ "name": "x", "rule": { "kind": "highlight", "colors": ["red"] } }))).unwrap_err().0.contains("rule.colors[0]"));
        assert!(validate("create_smart_list", &a(json!({ "name": "x", "rule": { "kind": "tag", "tag": "t", "sql": "1" } }))).unwrap_err().0.contains("rule.sql"));
        let stations: Vec<Value> = (0..=MAX_STATIONS).map(|_| json!({ "reference": "John 1:1" })).collect();
        assert!(validate("create_topic_path", &a(json!({ "title": "x", "stations": stations }))).is_err());
        assert!(validate("create_topic_path", &a(json!({ "title": "x", "stations": [{ "reference": "John 1:1", "file": "/etc/passwd" }] }))).unwrap_err().0.contains("stations[0].file"));
        assert!(validate("add_preaching_log_entry", &a(json!({ "title": "x", "date": "2026-02-30" }))).unwrap_err().0.contains("YYYY-MM-DD"));
        assert!(validate("add_preaching_log_entry", &a(json!({ "title": "x", "date": "2026-02-28" }))).is_ok());
        assert!(validate("create_quiz_draft", &a(json!({ "title": "x", "reference": "John 3", "count": 51 }))).is_err());
        assert!(validate("library_echoes", &a(json!({ "text": "x".repeat(echoes::SELECTION_MAX_CHARS + 1) }))).is_err());
        assert!(validate("library_echoes", &a(json!({ "work": 1, "block": 2, "limit": 21 }))).is_err());
        assert!(validate("library_echoes", &a(json!({ "work": 1, "block": 2, "scope": { "kind": "works", "workIds": (1..=51).collect::<Vec<_>>() } }))).is_err());
        // Tools of other modules are not checked here.
        assert!(validate("bible_passage", &a(json!({ "anything": 1 }))).is_ok());
    }

    #[test]
    fn dates_round_trip() {
        assert_eq!(days_from_civil(1970, 1, 1), 0);
        assert_eq!(civil_from_days(days_from_civil(2026, 12, 17)), (2026, 12, 17));
        assert_eq!(civil_from_days(days_from_civil(2024, 2, 29)), (2024, 2, 29));
        assert_eq!(parse_date("2025-02-29"), None);
        assert_eq!(parse_date("2026-13-01"), None);
        assert_eq!(parse_date("26-1-1"), None);
        assert_eq!(parse_date("2026-12-17"), Some(days_from_civil(2026, 12, 17)));
    }

    /// The same chapters as `chaptersOfDay` in `src/panels/progress/planChapters.ts` (its test,
    /// `planChapters.test.ts`, checks the same days).
    #[test]
    fn plan_days_count_the_chapters_they_finish() {
        let ch = |b: i64, c: i64| reading::ChapterRef { book: b, chapter: c };
        // A whole chapter, a chapter read only in part, and the part that finishes it.
        assert_eq!(chapters_of_reading([43_003_000, 43_003_999]), vec![ch(43, 3)]);
        assert_eq!(chapters_of_reading([19_119_001, 19_119_088]), vec![]);
        assert_eq!(chapters_of_reading([19_119_089, 19_119_176]), vec![ch(19, 119)]);
        assert_eq!(chapters_of_reading([1_001_000, 1_003_999]), vec![ch(1, 1), ch(1, 2), ch(1, 3)]);
        // Bundled plans: day 1 of "bible-year" reads Genesis 1–3; unknown plans and days have none.
        let c = user::open_memory().unwrap();
        assert_eq!(plan_day_chapters(&c, "bible-year", 1), Some(vec![ch(1, 1), ch(1, 2), ch(1, 3)]));
        assert!(!plan_day_chapters(&c, "bible-year", 187).unwrap().contains(&ch(19, 119)));
        assert!(plan_day_chapters(&c, "bible-year", 188).unwrap().contains(&ch(19, 119)));
        assert!(plan_day_chapters(&c, "nt-90", 1).is_some_and(|c| !c.is_empty() && c.iter().all(|x| x.book >= 40)));
        assert_eq!(plan_day_chapters(&c, "bible-year", 0), None);
        assert_eq!(plan_day_chapters(&c, "bible-year", 100_000), None);
        assert_eq!(plan_day_chapters(&c, "u-custom", 1), None, "no such custom plan");
        // A custom plan: its days come from the spec, as the UI computes them. Romans in 16 days of
        // whole chapters: day 1 is Romans 1.
        let spec = user::custom_plans::PlanSpec {
            v: 1,
            scope: user::custom_plans::PlanScope::Books { books: vec![45] },
            pace: user::custom_plans::PlanPace::Days { days: 16 },
            weekdays: 127,
            start_day: 20_822,
            split_long: false,
            keep: None,
        };
        let p = user::custom_plans::create(&c, "Romans", &spec, false).unwrap();
        assert_eq!(plan_day_chapters(&c, &p.id, 1), Some(vec![ch(45, 1)]));
        assert_eq!(plan_day_chapters(&c, &p.id, 16), Some(vec![ch(45, 16)]));
        assert_eq!(plan_day_chapters(&c, &p.id, 17), None);
        // A day that ends inside a chapter counts only the chapters it finishes.
        let split = user::custom_plans::PlanSpec { scope: user::custom_plans::PlanScope::Books { books: vec![19] }, pace: user::custom_plans::PlanPace::Days { days: 200 }, ..spec };
        let p = user::custom_plans::create(&c, "Psalms", &split, false).unwrap();
        let days = user::custom_plans::generate_days(&split);
        let inside = days.iter().position(|d| d.readings.last().is_some_and(|r| r[1] / 1000 % 1000 == 119 && r[1] % 1000 < 176)).expect("a day ends inside Ps 119");
        assert!(!plan_day_chapters(&c, &p.id, inside as i64 + 1).unwrap().contains(&ch(19, 119)));
        let end = days.iter().position(|d| d.readings.iter().any(|r| r[1] == 19_119_176 || r[1] == 19_119_999)).expect("a day finishes Ps 119");
        assert!(plan_day_chapters(&c, &p.id, end as i64 + 1).unwrap().contains(&ch(19, 119)));
        // A plan of Socinus Bible (synced, read-only): its days from the app's readings, evening too.
        let app_plan = user::custom_plans::app::StoredPlan {
            plan_id: "custom:0123456789abcdef".into(),
            name: "Psalmen".into(),
            abbreviation: String::new(),
            origin: "custom".into(),
            readings: serde_json::json!([{"morning": [{"canonFrom": 19_001_000, "canonTo": 19_002_999}], "evening": [{"canonFrom": 20_001_000, "canonTo": 20_001_999}]}]),
            source_label: None,
            created_at: 1,
        };
        user::custom_plans::app::put(&c, &app_plan, 1).unwrap();
        assert_eq!(plan_day_chapters(&c, "custom:0123456789abcdef", 1), Some(vec![ch(19, 1), ch(19, 2), ch(20, 1)]));
        assert_eq!(plan_day_chapters(&c, "custom:0123456789abcdef", 2), None);
    }
}
