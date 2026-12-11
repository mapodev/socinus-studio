//! The MCP tools: definitions (name, description, JSON schema) and their implementations.
//!
//! Every tool calls the same `*_in(store, …)` functions as the app's commands, so the guard
//! applies unchanged: work excerpts pass `guard::check_read(Excerpt)` inside those functions,
//! work quotes pass `guard::check_export` with [`ExportKind::Ai`] (one section, 1,200 characters,
//! hourly/daily export budget shared with the app through `guard.state`). Bible editions are all
//! free (the Racovian NT 1630 too, ADR 0010) and returned per passage, at most [`MAX_CHAPTERS`]
//! chapters per call. No tool
//! returns more than [`MAX_OUTPUT_CHARS`] characters.
//!
//! The acting tools (changes to the user's data, PDF export, `open_in_app`) live in
//! [`super::write`]; [`call`] checks their extra switches before it runs them.

use std::collections::{BTreeMap, HashMap};
use std::path::Path;

use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde_json::{json, Map, Value};

use super::refs::{self, Lang, Passage};
use super::Context;
use crate::commands::wordstudy::text::{lang_of, LText, WordText};
use crate::commands::{bible, context, guide, library, search, semantic, share, wordstudy};
use crate::content::{ContentError, ContentStore, Db};
use crate::guard::{self, ExportGrant, ExportKind, ExportRequest};

/// Free Bible text: chapters per call.
pub const MAX_CHAPTERS: i64 = 3;
/// Free Bible text: characters of verse text per call.
pub const MAX_PASSAGE_CHARS: usize = 24_000;
/// Hard limit of one tool result (serialized JSON).
pub const MAX_OUTPUT_CHARS: usize = 40_000;
/// Work excerpts: characters each.
pub const EXCERPT_CHARS: usize = 300;
/// Work excerpts per call.
pub const MAX_EXCERPTS: usize = 5;
/// Editions per `compare_editions` call and verses per edition there.
pub const MAX_COMPARE: usize = 6;
pub const MAX_COMPARE_VERSES: usize = 40;
/// Following blocks `get_quote` may add after the requested one (still one section, ≤ 1,200 chars).
pub const MAX_FOLLOWING: i64 = 5;

/// Error shown to the AI client (and its user) as the tool result.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToolError(pub String);

impl ToolError {
    pub(super) fn new(msg: impl Into<String>) -> ToolError {
        ToolError(msg.into())
    }
}

impl From<ContentError> for ToolError {
    fn from(e: ContentError) -> Self {
        // Guard messages start with a marker for the app UI ("[read-pause:3] …"); drop it here.
        let text = e.to_string();
        let text = match text.strip_prefix('[').and_then(|t| t.split_once("] ")) {
            Some((_, rest)) => rest.to_string(),
            None => text,
        };
        ToolError(text)
    }
}

impl From<refs::RefError> for ToolError {
    fn from(e: refs::RefError) -> Self {
        ToolError(format!("{e}. Examples: \"John 3:16\", \"Joh 3,16-18\", \"1 Kor 13\", \"J 3,16\" (Polish), \"Rom 3:21-4:8\"."))
    }
}

impl From<crate::user::UserError> for ToolError {
    fn from(e: crate::user::UserError) -> Self {
        ToolError(e.to_string())
    }
}

pub(super) type Args = Map<String, Value>;
pub(super) type Out = Result<Value, ToolError>;

pub const ENABLE_HINT: &str =
    "AI access is switched off. Enable it in Socinus Studio → Settings → AI access (MCP) (German: Einstellungen → KI-Zugriff (MCP)).";
pub const USER_DATA_HINT: &str = "Access to your notes and highlights is switched off. Allow it in Socinus Studio → Settings → AI access (MCP) → \"Notes and highlights\".";

// ---------------------------------------------------------------------------------------------
// Definitions

/// One tool: name, description and input schema (JSON Schema object).
pub struct ToolDef {
    pub name: &'static str,
    pub description: &'static str,
    pub schema: Value,
}

pub(super) fn lang_prop() -> Value {
    json!({ "type": "string", "enum": ["de", "en", "pl"], "description": "Language of names, labels and work editions: de, en or pl (default en)." })
}

pub(super) fn ref_prop() -> Value {
    json!({ "type": "string", "description": "Bible reference in German, English or Polish notation, e.g. \"John 3:16-18\", \"Joh 3,16\", \"1 Kor 13\", \"J 3,16\", \"Ps 23\". Several references separated by \";\"." })
}

/// Scope of `cited_answer` (`semantic::AnswerScope`): the same shape the app sends.
pub(super) fn scope_prop() -> Value {
    json!({
        "type": "object",
        "description": "Where the excerpts come from (default: the whole library). {\"kind\": \"author\", \"author\": name as in list_authors}, {\"kind\": \"work\", \"workId\": id as in list_works}, {\"kind\": \"works\", \"workIds\": [ids]} or {\"kind\": \"years\", \"from\": year, \"to\": year} (year of the original edition).",
        "properties": {
            "kind": { "type": "string", "enum": ["all", "author", "work", "works", "years"] },
            "author": { "type": "string", "maxLength": semantic::SCOPE_MAX_AUTHOR },
            "workId": { "type": "integer" },
            "workIds": { "type": "array", "items": { "type": "integer" }, "minItems": 1, "maxItems": semantic::SCOPE_MAX_WORKS },
            "from": { "type": "integer", "minimum": semantic::SCOPE_YEARS.0, "maximum": semantic::SCOPE_YEARS.1 },
            "to": { "type": "integer", "minimum": semantic::SCOPE_YEARS.0, "maximum": semantic::SCOPE_YEARS.1 }
        },
        "required": ["kind"],
        "additionalProperties": false
    })
}

/// The optional `scope` of `cited_answer`; checked again (and resolved) by `semantic::scope_works`.
pub(super) fn scope_arg(args: &Args) -> Result<semantic::AnswerScope, ToolError> {
    match args.get("scope") {
        None | Some(Value::Null) => Ok(semantic::AnswerScope::All),
        Some(v) => serde_json::from_value(v.clone()).map_err(|e| ToolError::new(format!("invalid scope: {e}"))),
    }
}

pub(super) fn object(props: Value, required: &[&str]) -> Value {
    json!({ "type": "object", "properties": props, "required": required, "additionalProperties": false })
}

pub fn definitions() -> Vec<ToolDef> {
    let mut defs = vec![
        ToolDef {
            name: "bible_passage",
            description: "Text of a Bible passage in one edition, with exact citation and a socinusstudio:// link. Every edition (Luther 1912, the Racovian New Testament 1630, KJV, BSB, Elberfelder 1905, Biblia Gdańska, Septuagint and further public-domain editions) is free: up to 3 chapters per call.",
            schema: object(
                json!({ "reference": ref_prop(), "edition": { "type": "string", "description": "Edition code from list_editions (e.g. KJV, BSB, LUT1912, ELB1905, PLBG, M_LXXG, RNT1630). Default: LUT1912 for de, BSB for en, PLBG for pl." }, "lang": lang_prop() }),
                &["reference"],
            ),
        },
        ToolDef {
            name: "bible_search",
            description: "Full-text search in one Bible edition. Words are combined with AND; \"quoted phrase\", prefix*, -excluded, a OR b. Returns verse references with text.",
            schema: object(
                json!({ "query": { "type": "string" }, "edition": { "type": "string", "description": "Edition code (default by lang)." }, "limit": { "type": "integer", "minimum": 1, "maximum": 30, "description": "Hits (default 10)." }, "lang": lang_prop() }),
                &["query"],
            ),
        },
        ToolDef {
            name: "compare_editions",
            description: "The same passage (at most one chapter, 40 verses) side by side in up to 6 editions.",
            schema: object(
                json!({ "reference": ref_prop(), "editions": { "type": "array", "items": { "type": "string" }, "maxItems": 6, "description": "Edition codes; default KJV, BSB, LUT1912, ELB1905." }, "lang": lang_prop() }),
                &["reference"],
            ),
        },
        ToolDef {
            name: "list_editions",
            description: "All Bible editions in the installed packages: code, title, language, licence and testaments (all free to read and quote).",
            schema: object(json!({}), &[]),
        },
        ToolDef {
            name: "word_study",
            description: "Word study of a Hebrew/Greek word by Strong number (G26, H430) or lemma/transliteration (agapē, ἀγάπη, love): lexicon summary, occurrences, books, renderings per edition, morphology, and the works that discuss verses with this word (titles and links).",
            schema: object(
                json!({ "strong": { "type": "string", "description": "Strong number such as G26 or H430." }, "lemma": { "type": "string", "description": "Lemma, transliteration or gloss when the Strong number is unknown." }, "lang": lang_prop() }),
                &[],
            ),
        },
        ToolDef {
            name: "lexicon_entry",
            description: "Full lexicon entry (lemma, transliteration, pronunciation, gloss and definition in de/en/pl) for a Strong number.",
            schema: object(json!({ "strong": { "type": "string", "description": "G26, H430 …" }, "lang": lang_prop() }), &["strong"]),
        },
        ToolDef {
            name: "original_text",
            description: "Original-language words of a passage (Hebrew OT, Greek NT Textus Receptus) with Strong number, lemma, transliteration, gloss (de/en/pl) and morphology in plain words. At most one chapter.",
            schema: object(json!({ "reference": ref_prop(), "lang": lang_prop() }), &["reference"]),
        },
        ToolDef {
            name: "cross_references",
            description: "Cross references (Treasury of Scripture Knowledge) of a passage with a short preview of each target in a free edition.",
            schema: object(json!({ "reference": ref_prop(), "edition": { "type": "string", "description": "Free edition for the previews (default by lang)." }, "lang": lang_prop() }), &["reference"]),
        },
        ToolDef {
            name: "passage_guide",
            description: "Study guide for a passage: outline position, rare key words, repeated words and phrases in the original, dispute dossiers, and the Socinian works that discuss it (titles, citations and a few short excerpts).",
            schema: object(json!({ "reference": ref_prop(), "lang": lang_prop() }), &["reference"]),
        },
        ToolDef {
            name: "search_works",
            description: "Full-text search in the Socinian works (Sozzini, Crell, Schlichting, Racovian Catechism …). Returns at most 8 short excerpts (≤ 300 characters) with exact citations (author, work, section, block) and links; use get_quote for a longer quote. Protected text: rate-limited.",
            schema: object(
                json!({ "query": { "type": "string", "description": "Words (AND), \"phrase\", prefix*, -excluded, a OR b." }, "lang": { "type": "string", "description": "Work language: de, en, pl, es, fr, it, nl." }, "author": { "type": "string", "description": "Author name as in list_authors." }, "limit": { "type": "integer", "minimum": 1, "maximum": 8 } }),
                &["query"],
            ),
        },
        ToolDef {
            name: "get_quote",
            description: "One quote from a work, given work (id or slug), section id and block id as returned by the other tools; optionally the following blocks of the same section. At most 1,200 characters per call (export rule of the app), always with citation; rate-limited together with copying in the app.",
            schema: object(
                json!({ "work": { "type": ["integer", "string"], "description": "Work id or slug." }, "section": { "type": "integer", "description": "Section id (checked if given)." }, "block": { "type": "integer", "description": "Block id." }, "following": { "type": "integer", "minimum": 0, "maximum": 5, "description": "Following blocks of the same section to include." }, "lang": { "type": "string", "description": "Edition language when `work` is a slug." } }),
                &["work", "block"],
            ),
        },
        ToolDef {
            name: "meaning_search",
            description: "Search by meaning (not only by words): verses and work paragraphs closest to a concept or sentence, e.g. \"the Son receives everything from the Father\". Work paragraphs come as short excerpts with citations.",
            schema: object(
                json!({ "query": { "type": "string" }, "scope": { "type": "string", "enum": ["bible", "works", "all"], "description": "Default all." }, "lang": lang_prop(), "limit": { "type": "integer", "minimum": 1, "maximum": 10 } }),
                &["query"],
            ),
        },
        ToolDef {
            name: "cited_answer",
            description: "Extractive answer to a question from the works: up to 3 verbatim excerpts (≤ 300 characters each) with exact citations, plus related verses. No generated text. Use `cursor` from the previous answer for more. Optional `scope` limits the excerpts to one author, one work, a few works or a time range (same limits per answer).",
            schema: object(json!({ "question": { "type": "string" }, "lang": lang_prop(), "cursor": { "type": "integer", "minimum": 0 }, "scope": scope_prop() }), &["question"]),
        },
        ToolDef {
            name: "socinians_on_verse",
            description: "What the Socinian works say about a verse or passage: citing passages ranked by relevance, as short excerpts with citations (5 per call; `offset` for more).",
            schema: object(json!({ "reference": ref_prop(), "lang": lang_prop(), "offset": { "type": "integer", "minimum": 0 } }), &["reference"]),
        },
        ToolDef {
            name: "dispute_dossier",
            description: "Dispute dossiers (63 contested passages such as John 1:1, John 8:58): by id or by reference; without arguments the list of all dossiers. A dossier comes with its question, the works discussing the passage (excerpts) and Racovian Catechism questions.",
            schema: object(json!({ "id": { "type": "string", "description": "Dossier id, e.g. joh-1-1." }, "reference": ref_prop(), "lang": lang_prop() }), &[]),
        },
        ToolDef {
            name: "catechism_on_verse",
            description: "Questions of the Racovian Catechism that cite a verse or passage, with citation; read the answer with get_quote (block of the question, following 1–3).",
            schema: object(json!({ "reference": ref_prop(), "lang": lang_prop() }), &["reference"]),
        },
        ToolDef {
            name: "list_works",
            description: "Catalogue of the works (id, slug, language, title, author, year). Metadata only.",
            schema: object(
                json!({ "lang": { "type": "string", "description": "Work language filter." }, "author": { "type": "string", "description": "Part of the author name." }, "limit": { "type": "integer", "minimum": 1, "maximum": 400 } }),
                &[],
            ),
        },
        ToolDef { name: "list_authors", description: "Authors of the works with the number of works and their languages.", schema: object(json!({}), &[]) },
        ToolDef {
            name: "my_notes",
            description: "The user's own notes and note documents (read-only; only if the user allowed it in Settings). With `query`: matching notes and documents; without: the most recent ones.",
            schema: object(json!({ "query": { "type": "string" }, "limit": { "type": "integer", "minimum": 1, "maximum": 50 }, "lang": lang_prop() }), &[]),
        },
        ToolDef {
            name: "my_highlights",
            description: "The user's highlights (read-only; only if allowed in Settings), optionally only those touching a passage. Returns references and colours, no protected text.",
            schema: object(json!({ "reference": ref_prop(), "limit": { "type": "integer", "minimum": 1, "maximum": 200 }, "lang": lang_prop() }), &[]),
        },
    ];
    // Acting tools (`super::write`): listed always, usable only with their switches.
    defs.extend(super::write::definitions());
    // Study features (`super::study`): reading and changing the user's study data, echoes.
    defs.extend(super::study::definitions());
    defs
}

/// Tools that read the user's own data (second switch).
pub fn is_user_tool(name: &str) -> bool {
    matches!(name, "my_notes" | "my_highlights")
}

// ---------------------------------------------------------------------------------------------
// Arguments

pub(super) fn str_arg(args: &Args, key: &str) -> Option<String> {
    match args.get(key)? {
        Value::String(s) if !s.trim().is_empty() => Some(s.trim().to_string()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

pub(super) fn need_str(args: &Args, key: &str) -> Result<String, ToolError> {
    str_arg(args, key).ok_or_else(|| ToolError::new(format!("argument \"{key}\" is required")))
}

pub(super) fn int_arg(args: &Args, key: &str) -> Option<i64> {
    match args.get(key)? {
        Value::Number(n) => n.as_i64(),
        Value::String(s) => s.trim().parse().ok(),
        _ => None,
    }
}

pub(super) fn limit_arg(args: &Args, default: i64, max: i64) -> i64 {
    int_arg(args, "limit").unwrap_or(default).clamp(1, max)
}

pub(super) fn lang_arg(args: &Args) -> Lang {
    str_arg(args, "lang").map(|l| Lang::parse(&l)).unwrap_or(Lang::En)
}

/// The language of lexicon and original-word texts (glosses, definitions, morphology labels).
fn text_lang(lang: Lang) -> wordstudy::text::Lang {
    lang_of(lang.code())
}

pub(super) fn passages(args: &Args, lang: Lang) -> Result<Vec<Passage>, ToolError> {
    Ok(refs::parse(&need_str(args, "reference")?, lang)?)
}

/// The whole span of the passages (first to last canon ID) when they lie in one book.
fn span(list: &[Passage]) -> Result<(i64, i64), ToolError> {
    let from = list.iter().map(Passage::canon_from).min().unwrap_or(0);
    let to = list.iter().map(Passage::canon_to).max().unwrap_or(0);
    if from / 1_000_000 != to / 1_000_000 {
        return Err(ToolError::new("please ask for one book at a time"));
    }
    Ok((from, to))
}

/// "G26" / "H430" / "g0026" → ("NT", 26).
pub fn parse_strong(text: &str) -> Option<(String, i64)> {
    let t = text.trim();
    let (head, num) = t.split_at(t.find(|c: char| c.is_ascii_digit())?);
    let testament = match head.trim().to_ascii_uppercase().as_str() {
        "G" => "NT",
        "H" => "OT",
        _ => return None,
    };
    let n: i64 = num.trim_end_matches(|c: char| c.is_ascii_alphabetic()).parse().ok()?;
    (n > 0).then(|| (testament.to_string(), n))
}

fn strong_label(testament: &str, n: i64) -> String {
    format!("{}{n}", if testament == "OT" { "H" } else { "G" })
}

/// A free-text query in the syntax of the app's search field, reduced to what agents type.
pub fn search_query(text: &str) -> search::SearchQuery {
    use search::{Alt, AltKind};
    let mut q = search::SearchQuery::default();
    let mut words: Vec<(bool, Alt)> = Vec::new();
    let mut rest = text.trim();
    while !rest.is_empty() {
        let negated = rest.starts_with('-');
        if negated {
            rest = &rest[1..];
        }
        let (word, kind, next) = if let Some(inner) = rest.strip_prefix('"') {
            let end = inner.find('"').unwrap_or(inner.len());
            (inner[..end].to_string(), AltKind::Phrase, inner.get(end + 1..).unwrap_or(""))
        } else {
            let end = rest.find(char::is_whitespace).unwrap_or(rest.len());
            let w = &rest[..end];
            match w.strip_suffix('*') {
                Some(stem) => (stem.to_string(), AltKind::Prefix, &rest[end..]),
                None => (w.to_string(), AltKind::Term, &rest[end..]),
            }
        };
        rest = next.trim_start();
        if !word.trim().is_empty() {
            words.push((negated, Alt { kind, text: word.trim().to_string() }));
        }
    }
    let mut i = 0;
    while i < words.len() {
        let (neg, alt) = words[i].clone();
        if neg {
            q.not.push(alt);
            i += 1;
            continue;
        }
        if alt.kind == AltKind::Term && alt.text == "OR" {
            i += 1;
            continue;
        }
        // "a OR b" joins b into the group of a.
        let joins = i > 0 && words[i - 1].1.kind == AltKind::Term && words[i - 1].1.text == "OR" && !q.all.is_empty();
        if joins {
            q.all.last_mut().expect("group exists").push(alt);
        } else {
            q.all.push(vec![alt]);
        }
        i += 1;
    }
    q
}

// ---------------------------------------------------------------------------------------------
// Shared pieces

pub(super) fn excerpt_text(e: &guide::Excerpt) -> String {
    let mut t = e.text.trim().to_string();
    if e.cut_start {
        t = format!("… {t}");
    }
    if e.cut_end {
        t.push_str(" …");
    }
    cap(&t, EXCERPT_CHARS)
}

pub(super) fn cap(text: &str, max: usize) -> String {
    share::cut_text(text, max)
}

fn work_link(slug: &str, lang: &str, section: i64, block: i64) -> String {
    format!("socinusstudio://work/{slug}?lang={lang}&section={section}#block-{block}")
}

/// Exact citation of a work passage: author, title, section, block, link.
pub(super) fn work_citation(ctx: &Context, store: &ContentStore, work_id: i64, section_id: i64, section_title: Option<&str>, block_id: i64) -> Value {
    let w = ctx.work(store, work_id);
    let (title, author, slug, lang, year) = match &w {
        Some(w) => (w.title.clone(), w.author.clone(), w.slug.clone(), w.lang.clone(), w.year_orig),
        None => (format!("work {work_id}"), None, String::new(), String::new(), None),
    };
    let section = section_title.map(str::trim).filter(|s| !s.is_empty());
    let mut text = match &author {
        Some(a) if !a.trim().is_empty() => format!("{a}, {title}"),
        _ => title.clone(),
    };
    if let Some(s) = section {
        text.push_str(" – ");
        text.push_str(s);
    }
    json!({
        "text": text,
        "author": author,
        "work": title,
        "workId": work_id,
        "slug": slug,
        "lang": lang,
        "year": year,
        "section": section,
        "sectionId": section_id,
        "block": block_id,
        "link": work_link(&slug, &lang, section_id, block_id),
    })
}

/// Edition metadata from the opened packages.
pub(super) fn edition<'a>(ctx: &'a Context, store: &ContentStore, code: &str) -> Result<&'a bible::VersionInfo, ToolError> {
    ctx.versions(store)?
        .iter()
        .find(|v| v.code.eq_ignore_ascii_case(code))
        .ok_or_else(|| ToolError::new(format!("unknown edition {code}; call list_editions for the codes")))
}

pub(super) fn default_edition(lang: Lang) -> &'static str {
    semantic::default_version(lang.code())
}

/// Characters of protected text in a tool result: every `excerpt` and `question` string (work
/// excerpts, catechism questions) at any depth. Citations, titles and links are not text of a work.
pub(super) fn excerpt_chars(v: &Value) -> usize {
    match v {
        Value::Object(o) => o
            .iter()
            .map(|(k, x)| match (k.as_str(), x) {
                ("excerpt" | "question", Value::String(s)) => s.chars().count(),
                _ => excerpt_chars(x),
            })
            .sum(),
        Value::Array(a) => a.iter().map(excerpt_chars).sum(),
        _ => 0,
    }
}

/// Charges protected excerpts handed to the AI client to the export budget the app shares
/// (`guard::check_export_chars`), as `get_quote` is. The read throttle alone let a script page out
/// works through search excerpts ten times faster than quotes.
pub(super) fn charge_excerpts(chars: usize) -> Result<(), ToolError> {
    guard::check_export_chars(chars).map_err(ToolError::from)
}

/// The guard's export check, counted as text handed to an AI client.
fn ai_check(req: &ExportRequest) -> crate::content::Result<ExportGrant> {
    let mut req = req.clone();
    req.kind = ExportKind::Ai;
    guard::check_export(&req)
}

fn verse_label(lang: Lang, chapter: i64, verse: i64) -> String {
    format!("{chapter}{}{verse}", if lang == Lang::En { ':' } else { ',' })
}

/// Verses of one edition for the passages, within `max_chars` and `max_verses`.
fn edition_verses(ctx: &Context, store: &ContentStore, code: &str, list: &[Passage], lang: Lang, max_chars: usize, max_verses: usize) -> Out {
    let info = edition(ctx, store, code)?;
    let code = info.code.clone();
    let db = bible::locate_version(&code);
    let mut out = Vec::new();
    let mut truncated = false;
    let mut chars = 0usize;
    'outer: for p in list {
        let rows = store.with(db, |c| guide::verses_in(c, &code, p.canon_from(), p.canon_to(), max_verses))?;
        for r in rows {
            if out.len() >= max_verses || chars + r.text.chars().count() > max_chars {
                truncated = true;
                break 'outer;
            }
            chars += r.text.chars().count();
            out.push(json!({ "verse": verse_label(lang, r.chapter, r.verse), "canonId": r.canon_id, "text": r.text }));
        }
    }
    let label = list.iter().map(|p| p.label(lang)).collect::<Vec<_>>().join("; ");
    Ok(json!({
        "edition": code,
        "editionTitle": info.title,
        "license": info.license,
        "protected": info.protected,
        "citation": format!("{label} ({}, {})", info.code, info.title),
        "link": format!("{}?edition={}", list[0].link(), info.code),
        "verses": out,
        "truncated": truncated,
    }))
}

// ---------------------------------------------------------------------------------------------
// Bible

fn bible_passage(ctx: &Context, store: &ContentStore, args: &Args) -> Out {
    let lang = lang_arg(args);
    let list = passages(args, lang)?;
    let chapters: i64 = list.iter().map(Passage::chapter_count).sum();
    if chapters > MAX_CHAPTERS {
        return Err(ToolError::new(format!("at most {MAX_CHAPTERS} chapters per call; split the request")));
    }
    let code = str_arg(args, "edition").unwrap_or_else(|| default_edition(lang).to_string());
    let mut v = edition_verses(ctx, store, &code, &list, lang, MAX_PASSAGE_CHARS, 600)?;
    v["reference"] = json!(list.iter().map(|p| p.label(lang)).collect::<Vec<_>>().join("; "));
    if v["verses"].as_array().is_some_and(|a| a.is_empty()) {
        v["note"] = json!("No verses found for this reference in this edition (it may not contain this book).");
    }
    Ok(v)
}

fn bible_search_tool(ctx: &Context, store: &ContentStore, args: &Args) -> Out {
    let lang = lang_arg(args);
    let query = need_str(args, "query")?;
    let info = edition(ctx, store, &str_arg(args, "edition").unwrap_or_else(|| default_edition(lang).to_string()))?.clone();
    let limit = limit_arg(args, 10, 30);
    let q = search_query(&query);
    if q.all.is_empty() {
        return Err(ToolError::new("the query has no search words"));
    }
    let page = search::bible_search(store, &info.code, &q, &search::Scope::default(), 0, limit, true)?;
    let hits: Vec<Value> = page
        .hits
        .iter()
        .map(|h| {
            let text: String = h.segs.iter().map(|s| s.t.as_str()).collect();
            let p = refs::from_canon(h.canon_id);
            json!({
                "reference": p.label(lang),
                "canonId": h.canon_id,
                "text": text,
                "matches": h.segs.iter().filter(|s| s.h).map(|s| s.t.clone()).collect::<Vec<_>>(),
                "link": format!("{}?edition={}", p.link(), info.code),
            })
        })
        .collect();
    Ok(json!({ "edition": info.code, "editionTitle": info.title, "total": page.total, "more": page.more, "hits": hits }))
}

fn compare_editions(ctx: &Context, store: &ContentStore, args: &Args) -> Out {
    let lang = lang_arg(args);
    let list = passages(args, lang)?;
    if list.iter().map(Passage::chapter_count).sum::<i64>() > 1 {
        return Err(ToolError::new("compare_editions takes at most one chapter; use bible_passage for longer passages"));
    }
    let codes: Vec<String> = match args.get("editions") {
        Some(Value::Array(a)) => a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect(),
        Some(Value::String(s)) => s.split([',', ' ']).filter(|s| !s.is_empty()).map(str::to_string).collect(),
        _ => vec!["KJV".into(), "BSB".into(), "LUT1912".into(), "ELB1905".into()],
    };
    if codes.is_empty() || codes.len() > MAX_COMPARE {
        return Err(ToolError::new(format!("give 1 to {MAX_COMPARE} editions")));
    }
    let mut columns = Vec::new();
    for code in &codes {
        match edition_verses(ctx, store, code, &list, lang, MAX_PASSAGE_CHARS / MAX_COMPARE, MAX_COMPARE_VERSES) {
            Ok(v) => columns.push(v),
            Err(e) => columns.push(json!({ "edition": code, "error": e.0 })),
        }
    }
    Ok(json!({ "reference": list.iter().map(|p| p.label(lang)).collect::<Vec<_>>().join("; "), "editions": columns }))
}

fn list_editions(ctx: &Context, store: &ContentStore) -> Out {
    let list: Vec<Value> = ctx
        .versions(store)?
        .iter()
        .map(|v| {
            json!({
                "code": v.code, "title": v.title, "lang": v.lang, "license": v.license, "testaments": v.testaments,
                "protected": v.protected,
            })
        })
        .collect();
    Ok(json!({ "editions": list }))
}

// ---------------------------------------------------------------------------------------------
// Words

/// Gloss and definition in the entry's language (own language, else English).
fn gloss_def(e: &wordstudy::LexiconEntry) -> (Option<String>, Option<String>) {
    (e.gloss.as_ref().map(|g| g.text.clone()), e.def.as_ref().map(|d| d.text.clone()))
}

fn resolve_strong(store: &ContentStore, args: &Args) -> Result<((String, i64), Vec<Value>), ToolError> {
    if let Some(s) = str_arg(args, "strong") {
        return parse_strong(&s).map(|k| (k, Vec::new())).ok_or_else(|| ToolError::new(format!("\"{s}\" is not a Strong number (G26, H430)")));
    }
    let lemma = str_arg(args, "lemma").ok_or_else(|| ToolError::new("give \"strong\" (G26, H430) or \"lemma\""))?;
    if let Some(k) = parse_strong(&lemma) {
        return Ok((k, Vec::new()));
    }
    let ui = text_lang(lang_arg(args));
    let mut hits = search::strong_entries(store, &lemma, 6, ui)?;
    if hits.is_empty() {
        hits = translit_matches(store, &lemma, ui)?;
    }
    let first = hits.first().ok_or_else(|| ToolError::new(format!("no lexicon entry matches \"{lemma}\"")))?;
    let others = hits
        .iter()
        .skip(1)
        .map(|h| json!({ "strong": strong_label(&h.testament, h.number), "lemma": h.lemma, "translit": h.translit, "gloss": h.gloss.as_ref().map(|g| &g.text) }))
        .collect();
    Ok(((first.testament.clone(), first.number), others))
}

/// Lemmas whose transliteration or lemma matches without diacritics ("agape" → agapē, G26).
fn translit_matches(store: &ContentStore, word: &str, ui: wordstudy::text::Lang) -> Result<Vec<search::StrongHit>, ToolError> {
    let key = refs::fold(word);
    if key.is_empty() {
        return Ok(Vec::new());
    }
    let mut hits: Vec<(bool, search::StrongHit)> = store.with(Db::Bible, |c| {
        let mut stmt = c.prepare("SELECT testament, number, lemma, translit FROM strong")?;
        let rows = stmt.query_map([], |r| {
            Ok(search::StrongHit { testament: r.get(0)?, number: r.get(1)?, lemma: r.get(2)?, translit: r.get(3)?, gloss: None::<LText> })
        })?;
        let mut out = Vec::new();
        for row in rows {
            let h = row?;
            let forms = [h.translit.as_deref(), h.lemma.as_deref()].into_iter().flatten().map(refs::fold).collect::<Vec<_>>();
            if forms.iter().any(|f| f == &key) {
                out.push((true, h));
            } else if forms.iter().any(|f| f.starts_with(&key)) {
                out.push((false, h));
            }
        }
        Ok(out)
    })?;
    hits.sort_by_key(|(exact, h)| (!*exact, h.number));
    hits.truncate(6);
    store.with(Db::Bible, |c| {
        let mut text = WordText::new(c, ui);
        for (_, h) in hits.iter_mut() {
            h.gloss = text.strong_gloss(&h.testament, h.number)?;
        }
        Ok(())
    })?;
    Ok(hits.into_iter().map(|(_, h)| h).collect())
}

fn lexicon_entry(store: &ContentStore, args: &Args) -> Out {
    let lang = lang_arg(args);
    let s = need_str(args, "strong")?;
    let (t, n) = parse_strong(&s).ok_or_else(|| ToolError::new(format!("\"{s}\" is not a Strong number (G26, H430)")))?;
    let e = wordstudy::lexicon_entry_in(store, &t, n, text_lang(lang))?.ok_or_else(|| ToolError::new(format!("no lexicon entry {s}")))?;
    let (gloss, def) = gloss_def(&e);
    Ok(json!({
        "strong": strong_label(&t, n), "lemma": e.lemma, "translit": e.translit, "pronunciation": e.pronunciation,
        "gloss": gloss, "definition": def.map(|d| cap(&d, 8000)),
        "source": match lang { Lang::De => e.def_de_source.clone(), Lang::Pl => e.pl_source.clone(), Lang::En => None },
        "link": format!("socinusstudio://word/{}", strong_label(&t, n)),
    }))
}

fn word_study(store: &ContentStore, args: &Args) -> Out {
    let lang = lang_arg(args);
    let ((t, n), alternatives) = resolve_strong(store, args)?;
    let label = strong_label(&t, n);
    let entry = wordstudy::lexicon_entry_in(store, &t, n, text_lang(lang))?;
    let study = wordstudy::word_study_in(store, &t, n)?;
    let wlang = context::resolve_lang(context::indexed_langs(store)?, lang.code());
    let works = wordstudy::word_works_in(store, &t, n, &wlang)?;
    let (gloss, def) = entry.as_ref().map(gloss_def).unwrap_or((None, None));
    let books: Vec<Value> = study
        .books
        .iter()
        .take(12)
        .map(|b| json!({ "book": refs::book(b.book).map(|x| if lang == Lang::De { x.name_de.clone() } else { x.name_en.clone() }), "count": b.n }))
        .collect();
    let renderings: Vec<Value> = study
        .renderings
        .iter()
        .map(|r| json!({ "edition": r.version, "total": r.total, "renderings": r.items.iter().take(8).map(|c| json!({ "text": c.key, "count": c.n })).collect::<Vec<_>>() }))
        .collect();
    let morph: Vec<Value> = study
        .morph
        .iter()
        .map(|d| json!({ "dimension": d.dim, "values": d.values.iter().take(8).map(|c| json!({ "value": c.key, "count": c.n })).collect::<Vec<_>>() }))
        .collect();
    let work_list: Vec<Value> = works
        .works
        .iter()
        .take(8)
        .map(|w| {
            let first = w.sections.first();
            json!({
                "work": w.title, "author": w.author, "year": w.year, "workId": w.work_id, "references": w.refs,
                "sections": w.sections.iter().take(3).map(|s| json!({ "section": s.title, "sectionId": s.section_id, "block": s.block_id })).collect::<Vec<_>>(),
                "firstBlock": first.map(|s| s.block_id),
            })
        })
        .collect();
    Ok(json!({
        "strong": label, "lemma": entry.as_ref().and_then(|e| e.lemma.clone()), "translit": entry.as_ref().and_then(|e| e.translit.clone()),
        "gloss": gloss, "definition": def.map(|d| cap(&d, 1500)),
        "occurrences": study.total, "verses": study.verses, "books": books, "renderings": renderings, "morphology": morph,
        "forms": study.forms.iter().take(12).map(|c| json!({ "form": c.key, "count": c.n })).collect::<Vec<_>>(),
        "works": { "lang": works.lang, "references": works.total_refs, "list": work_list },
        "otherMatches": alternatives,
        "link": format!("socinusstudio://word/{label}"),
    }))
}

fn original_text(store: &ContentStore, args: &Args) -> Out {
    let lang = lang_arg(args);
    let list = passages(args, lang)?;
    if list.iter().map(Passage::chapter_count).sum::<i64>() > 1 {
        return Err(ToolError::new("original_text takes at most one chapter"));
    }
    let (from, to) = span(&list)?;
    let orig = guide::original_text_in(store, from, to, text_lang(lang))?;
    let briefs: HashMap<(String, i64), &crate::commands::reader::StrongBrief> = orig.strongs.iter().map(|s| ((s.testament.clone(), s.number), s)).collect();
    let mut words = Vec::new();
    for w in orig.words.iter().take(700) {
        let key = w.strong.map(|n| (w.testament.clone(), n));
        let brief = key.as_ref().and_then(|k| briefs.get(k));
        let gloss = w.gloss.as_ref().or_else(|| brief.and_then(|b| b.gloss.as_ref())).map(|g| g.text.clone());
        let p = refs::from_canon(w.canon_id);
        words.push(json!({
            "verse": verse_label(lang, p.chapter_from, p.verse_from.unwrap_or(0)),
            "word": w.surface,
            "strong": w.strong.map(|n| strong_label(&w.testament, n)),
            "lemma": brief.and_then(|b| b.lemma.clone()),
            "translit": brief.and_then(|b| b.translit.clone()),
            "gloss": gloss,
            "morph": w.morph,
            "morphText": w.morph_label.as_ref().map(|m| m.text.clone()),
        }));
    }
    let text = if list[0].book >= 40 { "Greek New Testament (Textus Receptus)" } else { "Hebrew Old Testament" };
    Ok(json!({
        "reference": list.iter().map(|p| p.label(lang)).collect::<Vec<_>>().join("; "),
        "text": text,
        "words": words,
        "truncated": orig.truncated || orig.words.len() > 700,
        "repetitions": orig.repetitions.iter().take(10).map(|r| json!({ "strong": strong_label(&r.testament, r.strong), "count": r.count })).collect::<Vec<_>>(),
    }))
}

fn cross_references(ctx: &Context, store: &ContentStore, args: &Args) -> Out {
    let lang = lang_arg(args);
    let list = passages(args, lang)?;
    let (from, to) = span(&list)?;
    if (to / 1000) - (from / 1000) > 2 {
        return Err(ToolError::new("cross_references takes at most 3 chapters"));
    }
    let code = str_arg(args, "edition").unwrap_or_else(|| default_edition(lang).to_string());
    let info = edition(ctx, store, &code)?;
    if !bible::is_free_bible(&info.code) {
        return Err(ToolError::new(format!("previews need a free full Bible; {} is not one", info.code)));
    }
    let xs = guide::cross_refs_in(store, from, to, &info.code)?;
    let list: Vec<Value> = xs
        .iter()
        .take(60)
        .map(|x| {
            let target = refs::from_canon_range(x.target_from, x.target_to);
            json!({
                "from": refs::from_canon(x.source_canon).label(lang), "word": x.anchor_word,
                "target": target.label(lang), "preview": x.preview, "link": target.link(),
            })
        })
        .collect();
    Ok(json!({ "edition": info.code, "total": xs.len(), "crossReferences": list }))
}

// ---------------------------------------------------------------------------------------------
// Works

fn hit_json(ctx: &Context, store: &ContentStore, h: &context::ContextHit) -> Value {
    json!({
        "citation": work_citation(ctx, store, h.work_id, h.section_id, Some(&h.section_title), h.block_id),
        "excerpt": excerpt_text(&h.excerpt),
        "cites": h.raw,
        "inFootnote": h.in_footnote,
        "editorial": h.editorial,
    })
}

fn work_lang_for(store: &ContentStore, lang: Lang) -> Result<String, ToolError> {
    Ok(context::resolve_lang(context::indexed_langs(store)?, lang.code()))
}

fn socinians_on_verse(ctx: &Context, store: &ContentStore, args: &Args) -> Out {
    let lang = lang_arg(args);
    let list = passages(args, lang)?;
    let (from, to) = span(&list)?;
    let wlang = work_lang_for(store, lang)?;
    let offset = int_arg(args, "offset").unwrap_or(0).clamp(0, 10_000) as usize;
    let page = context::range_passages_in(store, from, to, &wlang, offset, MAX_EXCERPTS)?;
    let next = offset + page.hits.len();
    let passages = Value::Array(page.hits.iter().map(|h| hit_json(ctx, store, h)).collect());
    charge_excerpts(excerpt_chars(&passages))?;
    Ok(json!({
        "reference": list.iter().map(|p| p.label(lang)).collect::<Vec<_>>().join("; "),
        "lang": wlang,
        "total": page.total,
        "works": page.works,
        "passages": passages,
        "nextOffset": if (next as u32) < page.total { Some(next) } else { None },
        "hint": "Excerpts are short by design; use get_quote with workId, sectionId and block for a longer quote.",
    }))
}

fn catechism_questions(ctx: &Context, store: &ContentStore, from: i64, to: i64, wlang: &str) -> Result<Value, ToolError> {
    let cat = context::catechism_range_in(store, from, to, wlang)?;
    let qs: Vec<Value> = cat
        .questions
        .iter()
        .map(|q| {
            json!({
                "question": q.question.as_ref().map(excerpt_text),
                "citation": work_citation(ctx, store, q.work_id, q.section_id, Some(&q.section_title), q.block_id),
                "inFootnote": q.in_footnote,
            })
        })
        .collect();
    Ok(json!({ "total": cat.total, "questions": qs }))
}

fn catechism_on_verse(ctx: &Context, store: &ContentStore, args: &Args) -> Out {
    let lang = lang_arg(args);
    let list = passages(args, lang)?;
    let (from, to) = span(&list)?;
    let wlang = work_lang_for(store, lang)?;
    let mut v = catechism_questions(ctx, store, from, to, &wlang)?;
    charge_excerpts(excerpt_chars(&v))?;
    v["reference"] = json!(list.iter().map(|p| p.label(lang)).collect::<Vec<_>>().join("; "));
    v["lang"] = json!(wlang);
    v["hint"] = json!("Read a question with its answer: get_quote(work = workId, block = block, following = 2).");
    Ok(v)
}

fn dossier_json(d: &context::DossierLink, lang: Lang) -> Value {
    json!({
        "id": d.id, "group": d.group_title, "label": d.label, "title": d.title, "question": d.question,
        "reference": refs::from_canon_range(d.canon_from, d.canon_to).label(lang),
        "link": format!("socinusstudio://dossier/{}", d.id),
    })
}

fn dispute_dossier(ctx: &Context, store: &ContentStore, args: &Args) -> Out {
    let lang = lang_arg(args);
    let all = context::all_dossiers(lang.code());
    let chosen: Vec<&context::DossierLink> = if let Some(id) = str_arg(args, "id") {
        let d = all.iter().find(|d| d.id.eq_ignore_ascii_case(&id)).ok_or_else(|| ToolError::new(format!("no dossier {id}; call dispute_dossier without arguments for the list")))?;
        vec![d]
    } else if args.contains_key("reference") {
        let (from, to) = span(&passages(args, lang)?)?;
        all.iter().filter(|d| d.canon_from <= to && from <= d.canon_to).collect()
    } else {
        return Ok(json!({ "dossiers": all.iter().map(|d| dossier_json(d, lang)).collect::<Vec<_>>() }));
    };
    let Some(first) = chosen.first() else {
        return Ok(json!({ "dossiers": [], "note": "No dispute dossier covers this passage." }));
    };
    let wlang = work_lang_for(store, lang)?;
    let page = context::range_passages_in(store, first.canon_from, first.canon_to, &wlang, 0, 3)?;
    let mut detail = dossier_json(first, lang);
    detail["works"] = json!({ "total": page.total, "passages": page.hits.iter().map(|h| hit_json(ctx, store, h)).collect::<Vec<_>>() });
    detail["catechism"] = catechism_questions(ctx, store, first.canon_from, first.canon_to, &wlang)?;
    // only the excerpts: the dossier's own `question` is index text (`data/dossiers.json`)
    charge_excerpts(excerpt_chars(&detail["works"]) + excerpt_chars(&detail["catechism"]))?;
    Ok(json!({ "dossier": detail, "others": chosen.iter().skip(1).map(|d| dossier_json(d, lang)).collect::<Vec<_>>() }))
}

fn passage_guide(ctx: &Context, store: &ContentStore, args: &Args) -> Out {
    let lang = lang_arg(args);
    let list = passages(args, lang)?;
    let (from, to) = span(&list)?;
    if (to / 1000) - (from / 1000) > 2 {
        return Err(ToolError::new("passage_guide takes at most 3 chapters"));
    }
    let outline = guide::outline_in(store, from, to, default_edition(lang))?;
    let current: Vec<Value> = outline
        .current
        .iter()
        .filter_map(|&i| outline.items.get(i))
        .map(|h| json!({ "heading": h.text, "at": refs::from_canon(h.canon_id).label(lang), "level": h.level }))
        .collect();
    let keywords: Vec<Value> = guide::keywords_in(store, from, to, text_lang(lang))?
        .iter()
        .take(10)
        .map(|k| {
            json!({
                "strong": strong_label(&k.testament, k.strong), "lemma": k.lemma, "translit": k.translit,
                "gloss": k.gloss.as_ref().map(|g| &g.text),
                "inPassage": k.in_passage, "inBible": k.total,
            })
        })
        .collect();
    let (repetitions, phrases) = if (to / 1000) == (from / 1000) {
        let orig = guide::original_text_in(store, from, to, text_lang(lang))?;
        let lemmas: HashMap<(String, i64), Option<String>> = orig.strongs.iter().map(|s| ((s.testament.clone(), s.number), s.lemma.clone())).collect();
        (
            orig.repetitions
                .iter()
                .take(8)
                .map(|r| json!({ "strong": strong_label(&r.testament, r.strong), "lemma": lemmas.get(&(r.testament.clone(), r.strong)).cloned().flatten(), "count": r.count }))
                .collect::<Vec<_>>(),
            orig.phrases.iter().take(5).map(|p| json!({ "text": p.text, "count": p.count })).collect::<Vec<_>>(),
        )
    } else {
        (Vec::new(), Vec::new())
    };
    let wlang = work_lang_for(store, lang)?;
    let works = context::range_passages_in(store, from, to, &wlang, 0, 3)?;
    let dossiers: Vec<Value> = context::all_dossiers(lang.code()).iter().filter(|d| d.canon_from <= to && from <= d.canon_to).map(|d| dossier_json(d, lang)).collect();
    let xrefs: i64 = store.with(Db::Bible, |c| Ok(c.query_row("SELECT count(*) FROM xref WHERE canon_id BETWEEN ?1 AND ?2", params![from, to], |r| r.get(0))?))?;
    let work_passages = Value::Array(works.hits.iter().map(|h| hit_json(ctx, store, h)).collect());
    charge_excerpts(excerpt_chars(&work_passages))?;
    Ok(json!({
        "reference": list.iter().map(|p| p.label(lang)).collect::<Vec<_>>().join("; "),
        "link": list[0].link(),
        "outline": { "edition": outline.version, "current": current },
        "keyWords": keywords,
        "repeatedWords": repetitions,
        "repeatedPhrases": phrases,
        "dossiers": dossiers,
        "crossReferenceCount": xrefs,
        "works": { "lang": wlang, "total": works.total, "distinctWorks": works.works, "passages": work_passages },
        "more": "socinians_on_verse for more work passages, catechism_on_verse, cross_references, original_text.",
    }))
}

fn search_works(ctx: &Context, store: &ContentStore, args: &Args) -> Out {
    let query = need_str(args, "query")?;
    let q = search_query(&query);
    if q.all.is_empty() {
        return Err(ToolError::new("the query has no search words"));
    }
    let filter = search::WorkFilter { lang: str_arg(args, "lang").map(|l| l.to_lowercase()), author: str_arg(args, "author"), work_id: None };
    let limit = limit_arg(args, MAX_EXCERPTS as i64, 8);
    let page = search::work_search(store, &q, &filter, 0, limit)?;
    let hits: Vec<Value> = page
        .hits
        .iter()
        .map(|h| {
            let text: String = h.segs.iter().map(|s| s.t.as_str()).collect();
            json!({ "citation": work_citation(ctx, store, h.work_id, h.section_id, h.section_title.as_deref(), h.block_id), "kind": h.kind, "excerpt": cap(text.trim(), EXCERPT_CHARS) })
        })
        .collect();
    charge_excerpts(hits.iter().map(excerpt_chars).sum())?;
    let works: Vec<Value> = page.works.iter().take(12).map(|w| json!({ "workId": w.work_id, "work": w.title, "author": w.author, "lang": w.lang, "hits": w.count })).collect();
    Ok(json!({ "total": page.total, "hits": hits, "hitsPerWork": works, "hint": "Use get_quote(work, section, block) for a longer quote (≤ 1,200 characters)." }))
}

fn resolve_work(ctx: &Context, store: &ContentStore, args: &Args) -> Result<library::WorkInfo, ToolError> {
    let works = ctx.works(store)?;
    let key = need_str(args, "work")?;
    if let Ok(id) = key.parse::<i64>() {
        return works.iter().find(|w| w.id == id).cloned().ok_or_else(|| ToolError::new(format!("no work {id}")));
    }
    let lang = str_arg(args, "lang").map(|l| l.to_lowercase());
    let mut found: Vec<&library::WorkInfo> = works.iter().filter(|w| w.slug.eq_ignore_ascii_case(&key)).collect();
    if let Some(l) = &lang {
        found.retain(|w| &w.lang == l);
    }
    match found.as_slice() {
        [w] => Ok((*w).clone()),
        [] => Err(ToolError::new(format!("no work \"{key}\"; use list_works for ids and slugs"))),
        many => Err(ToolError::new(format!(
            "\"{key}\" exists in several languages ({}); add \"lang\"",
            many.iter().map(|w| w.lang.as_str()).collect::<Vec<_>>().join(", ")
        ))),
    }
}

fn get_quote(ctx: &Context, store: &ContentStore, args: &Args) -> Out {
    let work = resolve_work(ctx, store, args)?;
    let block = int_arg(args, "block").ok_or_else(|| ToolError::new("argument \"block\" is required"))?;
    let following = int_arg(args, "following").unwrap_or(0).clamp(0, MAX_FOLLOWING);
    let (section_id, section_title, blocks) = store.with(Db::Library, |c| {
        let row: Option<(i64, i64, Option<String>)> = c
            .query_row(
                "SELECT b.section_id, b.ordinal, s.title FROM block b JOIN section s ON s.id = b.section_id WHERE b.id = ?1 AND s.work_id = ?2",
                params![block, work.id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let Some((section_id, ordinal, title)) = row else { return Ok(None) };
        let mut stmt = c.prepare("SELECT id FROM block WHERE section_id = ?1 AND ordinal > ?2 ORDER BY ordinal LIMIT ?3")?;
        let mut ids = vec![block];
        ids.extend(stmt.query_map(params![section_id, ordinal, following], |r| r.get::<_, i64>(0))?.collect::<std::result::Result<Vec<_>, _>>()?);
        Ok(Some((section_id, title, ids)))
    })?
    .ok_or_else(|| ToolError::new(format!("block {block} is not part of work {} ({})", work.id, work.slug)))?;
    if let Some(s) = int_arg(args, "section") {
        if s != section_id {
            return Err(ToolError::new(format!("block {block} belongs to section {section_id}, not {s}")));
        }
    }
    let refs: Vec<share::WorkBlockRef> = blocks.iter().map(|&b| share::WorkBlockRef { block_id: b, start: None, end: None }).collect();
    let shared = share::share_work(store, work.id, &refs, &ai_check)
        .map_err(|e| match e {
            ContentError::Other(m) if m == "nichts zu teilen" => ToolError::new("this block holds no quotable text (heading or empty); try the next block"),
            other => other.into(),
        })?;
    let text = shared.parts.iter().map(|p| p.text.as_str()).collect::<Vec<_>>().join("\n\n");
    Ok(json!({
        "text": text,
        "citation": work_citation(ctx, store, work.id, section_id, section_title.as_deref(), block),
        "blocks": blocks,
        "truncated": shared.truncated,
        "note": "Protected text: at most 1,200 characters per call and rate-limited; always quote with this citation.",
    }))
}

fn meaning_search(ctx: &Context, store: &ContentStore, args: &Args) -> Out {
    let lang = lang_arg(args);
    let query = need_str(args, "query")?;
    let scope = match str_arg(args, "scope").as_deref().map(str::to_lowercase).as_deref() {
        Some("bible") => semantic::ConceptScope::Bible,
        Some("works") => semantic::ConceptScope::Works,
        None | Some("all") => semantic::ConceptScope::All,
        Some(other) => return Err(ToolError::new(format!("scope must be bible, works or all, not {other}"))),
    };
    let limit = limit_arg(args, 8, 10) as usize;
    let r = semantic::concept_search_in(store, &query, scope, lang.code(), None, limit)?;
    let verses: Vec<Value> = r
        .verses
        .iter()
        .map(|v| {
            let p = refs::from_canon(v.canon_id);
            json!({ "reference": p.label(lang), "text": v.text, "heading": v.heading, "citedByWorks": v.cited, "link": format!("{}?edition={}", p.link(), r.version) })
        })
        .collect();
    let works: Vec<Value> = r
        .works
        .iter()
        .take(MAX_EXCERPTS)
        .map(|w| json!({ "citation": work_citation(ctx, store, w.work_id, w.section_id, w.section_title.as_deref(), w.block_id), "excerpt": excerpt_text(&w.excerpt) }))
        .collect();
    charge_excerpts(works.iter().map(excerpt_chars).sum())?;
    Ok(json!({ "edition": r.version, "workLang": r.work_lang, "noMeaning": r.no_meaning, "verses": verses, "works": works }))
}

fn cited_answer(ctx: &Context, store: &ContentStore, args: &Args) -> Out {
    let lang = lang_arg(args);
    let question = need_str(args, "question")?;
    let cursor = int_arg(args, "cursor").unwrap_or(0).max(0) as usize;
    let scope = scope_arg(args)?;
    let a = semantic::cited_answer_in(store, &question, lang.code(), None, cursor, &scope)?;
    let excerpts: Vec<Value> = a
        .excerpts
        .iter()
        .map(|e| {
            json!({
                "citation": work_citation(ctx, store, e.work_id, e.section_id, e.section_title.as_deref(), e.block_id),
                "question": e.question.as_deref().map(|q| cap(q, EXCERPT_CHARS)),
                "excerpt": excerpt_text(&e.excerpt),
            })
        })
        .collect();
    charge_excerpts(excerpts.iter().map(excerpt_chars).sum())?;
    let verses: Vec<Value> = a
        .verses
        .iter()
        .map(|v| json!({ "reference": refs::from_canon(v.canon_id).label(lang), "text": v.text, "link": refs::from_canon(v.canon_id).link() }))
        .collect();
    Ok(json!({
        "lang": a.lang, "edition": a.version, "scopeWorks": a.scope_works, "noMeaning": a.no_meaning, "excerpts": excerpts, "verses": verses, "nextCursor": a.next,
        "note": "Verbatim excerpts only; quote them with their citations. No generated answer.",
    }))
}

fn list_works(ctx: &Context, store: &ContentStore, args: &Args) -> Out {
    let lang = str_arg(args, "lang").map(|l| l.to_lowercase());
    let author = str_arg(args, "author").map(|a| a.to_lowercase());
    let limit = limit_arg(args, 150, 400) as usize;
    let all = ctx.works(store)?;
    let filtered: Vec<&library::WorkInfo> = all
        .iter()
        .filter(|w| lang.as_ref().is_none_or(|l| &w.lang == l))
        .filter(|w| author.as_ref().is_none_or(|a| w.author.as_deref().unwrap_or("").to_lowercase().contains(a.as_str())))
        .collect();
    let list: Vec<Value> = filtered
        .iter()
        .take(limit)
        .map(|w| json!({ "workId": w.id, "slug": w.slug, "lang": w.lang, "title": w.title, "author": w.author, "year": w.year_orig, "link": format!("socinusstudio://work/{}?lang={}", w.slug, w.lang) }))
        .collect();
    Ok(json!({ "total": filtered.len(), "works": list }))
}

fn list_authors(ctx: &Context, store: &ContentStore) -> Out {
    let mut by: BTreeMap<String, (usize, std::collections::BTreeSet<String>)> = BTreeMap::new();
    for w in ctx.works(store)? {
        let a = w.author.clone().filter(|a| !a.trim().is_empty()).unwrap_or_else(|| "(anonymous)".into());
        let e = by.entry(a).or_default();
        e.0 += 1;
        e.1.insert(w.lang.clone());
    }
    Ok(json!({ "authors": by.into_iter().map(|(a, (n, l))| json!({ "author": a, "works": n, "langs": l })).collect::<Vec<_>>() }))
}

// ---------------------------------------------------------------------------------------------
// User data (read-only)

pub(super) fn open_user_db(data_dir: &Path) -> Result<Option<Connection>, ToolError> {
    let path = data_dir.join("user.db");
    if !path.exists() {
        return Ok(None);
    }
    let c = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX).map_err(|e| ToolError::new(e.to_string()))?;
    c.execute_batch("PRAGMA busy_timeout = 3000; PRAGMA query_only = 1;").map_err(|e| ToolError::new(e.to_string()))?;
    Ok(Some(c))
}

pub(super) fn anchor_json(ctx: &Context, store: Option<&ContentStore>, a: &crate::user::Anchor, lang: Lang) -> Value {
    match a {
        crate::user::Anchor::Bible { version, canon_from, canon_to, .. } => {
            let p = refs::from_canon_range(*canon_from, *canon_to);
            json!({ "type": "bible", "reference": p.label(lang), "edition": version, "link": p.link() })
        }
        crate::user::Anchor::Work { work_slug, lang: wl, block_id, .. } => {
            let title = store.and_then(|s| ctx.works(s).ok()).and_then(|ws| ws.iter().find(|w| &w.slug == work_slug && &w.lang == wl).map(|w| w.title.clone()));
            json!({ "type": "work", "work": title, "slug": work_slug, "lang": wl, "block": block_id, "link": format!("socinusstudio://work/{work_slug}?lang={wl}#block-{block_id}") })
        }
    }
}

fn my_notes(ctx: &Context, store: Option<&ContentStore>, data_dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let limit = limit_arg(args, 20, 50) as usize;
    let Some(c) = open_user_db(data_dir)? else { return Ok(json!({ "notes": [], "note": "No user data yet." })) };
    if let Some(q) = str_arg(args, "query") {
        let hits = crate::user::model::search(&c, &q)?;
        let list: Vec<Value> = hits
            .iter()
            .take(limit)
            .map(|h| json!({ "kind": h.kind, "id": h.id, "title": h.title, "snippet": h.snippet, "tags": h.tags, "anchor": h.anchor.as_ref().map(|a| anchor_json(ctx, store, a, lang)), "updatedAt": h.updated_at }))
            .collect();
        return Ok(json!({ "query": q, "total": hits.len(), "results": list }));
    }
    let mut notes = crate::user::model::all_notes(&c)?;
    notes.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    let notes: Vec<Value> = notes
        .iter()
        .take(limit)
        .map(|n| json!({ "id": n.id, "anchor": anchor_json(ctx, store, &n.anchor, lang), "body": cap(&n.body, 2000), "tags": n.tags, "updatedAt": n.updated_at }))
        .collect();
    let mut docs = crate::user::model::all_documents(&c)?;
    docs.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    let docs: Vec<Value> = docs
        .iter()
        .take(limit.min(10))
        .map(|d| {
            let plain = crate::user::doc::sanitize(&d.doc).map(|(_, t)| t).unwrap_or_default();
            json!({ "id": d.id, "title": d.title, "kind": d.kind, "text": cap(&plain, 1500), "tags": d.tags, "updatedAt": d.updated_at })
        })
        .collect();
    Ok(json!({ "notes": notes, "documents": docs }))
}

fn my_highlights(ctx: &Context, store: Option<&ContentStore>, data_dir: &Path, args: &Args) -> Out {
    let lang = lang_arg(args);
    let limit = limit_arg(args, 50, 200) as usize;
    let Some(c) = open_user_db(data_dir)? else { return Ok(json!({ "highlights": [] })) };
    let mut list = if args.contains_key("reference") {
        let (from, to) = span(&passages(args, lang)?)?;
        crate::user::model::highlights_bible(&c, from, to, &None)?
    } else {
        crate::user::model::all_highlights(&c)?
    };
    list.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    let total = list.len();
    let out: Vec<Value> = list.iter().take(limit).map(|h| json!({ "id": h.id, "anchor": anchor_json(ctx, store, &h.anchor, lang), "color": h.color, "style": h.style, "updatedAt": h.updated_at })).collect();
    Ok(json!({ "total": total, "highlights": out }))
}

// ---------------------------------------------------------------------------------------------
// Dispatch

/// Runs one tool. Checks the switches, then the content; the result is capped at [`MAX_OUTPUT_CHARS`].
pub fn call(ctx: &Context, name: &str, args: &Args) -> Result<String, ToolError> {
    if !definitions().iter().any(|d| d.name == name) {
        return Err(ToolError::new(format!("unknown tool {name}")));
    }
    let settings = ctx.settings();
    if !settings.enabled {
        return Err(ToolError::new(ENABLE_HINT));
    }
    let value = if let Some(gate) = super::write::gate(name) {
        let access = ctx.access();
        let allowed = match gate {
            super::write::Gate::Write => access.write,
            super::write::Gate::Control => access.control,
            super::write::Gate::Helper => settings.user_data || access.write,
            super::write::Gate::UserData => settings.user_data,
        };
        if !allowed {
            return Err(ToolError::new(match gate {
                super::write::Gate::Write => super::write::WRITE_HINT,
                super::write::Gate::Control => super::write::CONTROL_HINT,
                super::write::Gate::Helper => super::write::HELPER_HINT,
                super::write::Gate::UserData => USER_DATA_HINT,
            }));
        }
        if super::study::is_study_tool(name) {
            super::study::validate(name, args)?;
            super::study::call(ctx, name, args)?
        } else {
            super::write::call(ctx, name, args)?
        }
    } else if is_user_tool(name) {
        if !settings.user_data {
            return Err(ToolError::new(USER_DATA_HINT));
        }
        let dir = ctx.data_dir.as_deref().ok_or_else(|| ToolError::new("no app data directory"))?;
        let store = ctx.store.as_deref();
        match name {
            "my_notes" => my_notes(ctx, store, dir, args)?,
            _ => my_highlights(ctx, store, dir, args)?,
        }
    } else {
        let store = ctx.store.as_deref().ok_or_else(|| ToolError::new(format!("Socinus Studio content is not available: {}", ctx.content_error)))?;
        match name {
            "bible_passage" => bible_passage(ctx, store, args)?,
            "bible_search" => bible_search_tool(ctx, store, args)?,
            "compare_editions" => compare_editions(ctx, store, args)?,
            "list_editions" => list_editions(ctx, store)?,
            "word_study" => word_study(store, args)?,
            "lexicon_entry" => lexicon_entry(store, args)?,
            "original_text" => original_text(store, args)?,
            "cross_references" => cross_references(ctx, store, args)?,
            "passage_guide" => passage_guide(ctx, store, args)?,
            "search_works" => search_works(ctx, store, args)?,
            "get_quote" => get_quote(ctx, store, args)?,
            "meaning_search" => meaning_search(ctx, store, args)?,
            "cited_answer" => cited_answer(ctx, store, args)?,
            "socinians_on_verse" => socinians_on_verse(ctx, store, args)?,
            "dispute_dossier" => dispute_dossier(ctx, store, args)?,
            "catechism_on_verse" => catechism_on_verse(ctx, store, args)?,
            "list_works" => list_works(ctx, store, args)?,
            "list_authors" => list_authors(ctx, store)?,
            "library_echoes" => {
                super::study::validate(name, args)?;
                super::study::library_echoes(ctx, store, args)?
            }
            other => return Err(ToolError::new(format!("unknown tool {other}"))),
        }
    };
    let text = serde_json::to_string(&value).map_err(|e| ToolError::new(e.to_string()))?;
    if text.chars().count() > MAX_OUTPUT_CHARS {
        return Err(ToolError::new("the result is too large; ask for a shorter passage or fewer results"));
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn excerpt_chars_count_work_text_only() {
        let v = json!({
            "citation": { "text": "Crell, Ethica 1,2", "link": "socinusstudio://work/1" },
            "passages": [
                { "excerpt": "äöü", "citation": { "text": "long citation text" } },
                { "question": "Wer?", "excerpt": "ab", "detail": { "excerpt": "c" } },
                { "question": null, "excerpt": 7 },
            ],
        });
        assert_eq!(excerpt_chars(&v), 3 + 4 + 2 + 1);
        assert_eq!(excerpt_chars(&json!([])), 0);
    }

    #[test]
    fn strong_numbers() {
        assert_eq!(parse_strong("G26"), Some(("NT".into(), 26)));
        assert_eq!(parse_strong("h0430"), Some(("OT".into(), 430)));
        assert_eq!(parse_strong("G 2316"), Some(("NT".into(), 2316)));
        assert_eq!(parse_strong("love"), None);
        assert_eq!(parse_strong("X12"), None);
    }

    #[test]
    fn query_syntax() {
        use search::AltKind;
        let q = search_query("Gott \"im Anfang\" lieb* -Welt Sohn OR Vater");
        assert_eq!(q.all.len(), 4);
        assert_eq!(q.all[1][0].kind, AltKind::Phrase);
        assert_eq!(q.all[1][0].text, "im Anfang");
        assert_eq!(q.all[2][0].kind, AltKind::Prefix);
        assert_eq!(q.all[3].iter().map(|a| a.text.as_str()).collect::<Vec<_>>(), vec!["Sohn", "Vater"]);
        assert_eq!(q.not[0].text, "Welt");
        assert!(search_query("  ").all.is_empty());
    }

    #[test]
    fn definitions_are_well_formed() {
        let defs = definitions();
        assert_eq!(defs.len(), 76);
        let mut names: Vec<&str> = defs.iter().map(|d| d.name).collect();
        names.sort();
        names.dedup();
        assert_eq!(names.len(), defs.len(), "unique names");
        for d in &defs {
            assert!(d.name.chars().all(|c| c.is_ascii_lowercase() || c == '_'), "{}", d.name);
            assert_eq!(d.schema["type"], "object");
            assert!(d.description.len() > 40);
        }
    }

    #[test]
    fn guard_markers_are_dropped_from_errors() {
        let e: ToolError = ContentError::Other("[read-pause:3] Reading pause: wait.".into()).into();
        assert_eq!(e.0, "Reading pause: wait.");
    }
}
