//! Import matrix (docs/import-matrix.md): real documents through the "My books" import, measured
//! against hand-made expectations. Manual (needs the documents, which stay out of the repo):
//!
//! `IMPORT_MATRIX_DIR=<folder> [IMPORT_MATRIX_OUT=<report.json>] [SOZZINI_CONTENT_DIR=<content>]
//! cargo test --lib modules::tests::matrix -- --ignored --nocapture`
//!
//! Every `<name>.<ext>` with a `<name>.expected.json` next to it (or `<stem>.expected.json` for
//! `<stem> <anything>.<ext>`) is imported as a personal book with the reference editions of the
//! content package (when `SOZZINI_CONTENT_DIR` holds one). The expectation lists every reference
//! as written with its OSIS range; the report counts how many were linked to exactly that range,
//! lists the missing ones and the linked spans nobody expected, and records title, TOC, footnotes,
//! search and the reverse index ("Cited in").

use std::path::{Path, PathBuf};
use std::time::Instant;

use serde::Deserialize;
use serde_json::{json, Value};
use unicode_normalization::UnicodeNormalization;

use super::*;
use crate::audit::check::Context;
use crate::audit::PsalmNumbering;
use crate::mcp::refs::{Lang, Passage};
use crate::modules::personal::{self, BookMeta};
use crate::modules::rich::{plain, Block};
use crate::modules::{explore, refindex, reflink};

/// OSIS book codes in canon order (book number = index + 1).
const OSIS: [&str; 66] = [
    "Gen", "Exod", "Lev", "Num", "Deut", "Josh", "Judg", "Ruth", "1Sam", "2Sam", "1Kgs", "2Kgs", "1Chr", "2Chr", "Ezra", "Neh", "Esth", "Job", "Ps", "Prov", "Eccl", "Song",
    "Isa", "Jer", "Lam", "Ezek", "Dan", "Hos", "Joel", "Amos", "Obad", "Jonah", "Mic", "Nah", "Hab", "Zeph", "Hag", "Zech", "Mal", "Matt", "Mark", "Luke", "John", "Acts",
    "Rom", "1Cor", "2Cor", "Gal", "Eph", "Phil", "Col", "1Thess", "2Thess", "1Tim", "2Tim", "Titus", "Phlm", "Heb", "Jas", "1Pet", "2Pet", "1John", "2John", "3John", "Jude", "Rev",
];

#[derive(Debug, Deserialize)]
struct Expected {
    text: String,
    #[serde(default)]
    r#where: String,
    osis: String,
    #[serde(default)]
    note: String,
    /// Other correct readings (OSIS), e.g. "5f." as one verse or two.
    #[serde(default)]
    accept: Vec<String>,
    /// A linker may skip it ("Kapitel 2–3" without a book); linking it right is still correct.
    #[serde(default)]
    optional: bool,
}

/// What an expected reference must be linked to.
#[derive(Debug, Clone, Copy)]
enum Want {
    /// Exactly this range.
    Range([i64; 2]),
    /// Starts at this verse (ff., "n", f.).
    From(i64),
    /// A whole chapter or chapters (from the first verse of `ch1` to anywhere in `ch2`).
    Chapters(i64, i64),
}

fn book_no(code: &str) -> Option<i64> {
    OSIS.iter().position(|b| b.eq_ignore_ascii_case(code)).map(|i| i as i64 + 1)
}

/// `Book.ch.v`, `Book.ch` → (book, ch, Option<v>).
fn point(s: &str) -> Option<(i64, i64, Option<i64>)> {
    let mut it = s.split('.');
    let book = book_no(it.next()?)?;
    let ch = it.next()?.parse().ok()?;
    let v = it.next().map(|v| v.parse().ok()).unwrap_or(None);
    Some((book, ch, v))
}

/// Every reading that counts as correct: the OSIS and its accepted alternatives. The numbers are
/// as written, in the document's numbering (German "Ps 22,6" counts the psalm's title as verse 1);
/// they are mapped to the canon through the same reference versification the linker uses, so
/// the matrix measures recognition, and the numbering tables are tested on their own.
fn wants(e: &Expected, ctx: &Context<'_>) -> Option<Vec<Want>> {
    let mut all = vec![want_in(ctx, &e.osis, &e.note)?];
    all.extend(e.accept.iter().filter_map(|o| want_in(ctx, o, "")));
    Some(all)
}

/// The passage an OSIS reference names, in the document's numbering.
fn passage(osis: &str) -> Option<Passage> {
    let (a, b) = match osis.split_once('-') {
        Some((a, b)) => (point(a)?, Some(point(b)?)),
        None => (point(osis)?, None),
    };
    let (chapter_to, verse_to) = b.map(|(_, c, v)| (c, v)).unwrap_or((a.1, a.2));
    Some(Passage { book: a.0, chapter_from: a.1, verse_from: a.2, chapter_to, verse_to })
}

fn want_in(ctx: &Context<'_>, osis: &str, note: &str) -> Option<Want> {
    let ff = note.split([',', ' ', ';']).any(|w| w == "ff");
    if let Some(r) = passage(osis).and_then(|p| ctx.resolve(&[p])).and_then(|r| r.first().copied()) {
        let verse = point(osis.split('-').next().unwrap_or(osis)).is_some_and(|p| p.2.is_some());
        return Some(if ff && verse { Want::From(r[0]) } else { Want::Range(r) });
    }
    want_osis(osis, note)
}

fn want_osis(osis: &str, note: &str) -> Option<Want> {
    let (a, b) = match osis.split_once('-') {
        Some((a, b)) => (point(a)?, Some(point(b)?)),
        None => (point(osis)?, None),
    };
    let id = |(bk, ch, v): (i64, i64, Option<i64>)| bk * 1_000_000 + ch * 1000 + v.unwrap_or(0);
    let ff = note.split([',', ' ', ';']).any(|w| w == "ff");
    Some(match (a, b) {
        ((_, _, Some(_)), _) if ff => Want::From(id(a)),
        ((_, ch, None), None) => Want::Chapters(a.0 * 1_000_000 + ch * 1000, a.0 * 1_000_000 + ch * 1000),
        ((_, ch1, None), Some((_, ch2, None))) => Want::Chapters(a.0 * 1_000_000 + ch1 * 1000, a.0 * 1_000_000 + ch2 * 1000),
        ((_, _, Some(_)), None) => Want::Range([id(a), id(a)]),
        (_, Some(b)) => Want::Range([id(a), id(b)]),
    })
}

fn matches(w: Want, r: [i64; 2]) -> bool {
    match w {
        Want::Range(x) => x == r,
        Want::From(from) => r[0] == from,
        Want::Chapters(c1, c2) => r[0] / 1000 == c1 / 1000 && r[0] % 1000 <= 1 && r[1] / 1000 == c2 / 1000,
    }
}

fn verse_name(id: i64) -> String {
    let (b, c, v) = (id / 1_000_000, id / 1000 % 1000, id % 1000);
    format!("{}.{c}.{v}", OSIS.get((b - 1).max(0) as usize).unwrap_or(&"?"))
}

fn range_name(r: [i64; 2]) -> String {
    if r[0] == r[1] {
        verse_name(r[0])
    } else {
        format!("{}-{}", verse_name(r[0]), verse_name(r[1]))
    }
}

/// Sections of a book: (title, anchor, blocks).
fn sections(store: &ModuleStore, id: i64) -> Vec<(String, Option<String>, Vec<Block>)> {
    store
        .with(id, |c| {
            let mut s = c.prepare("SELECT title, anchor, body FROM section ORDER BY ordinal")?;
            let rows = s.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, String>(2)?)))?;
            Ok(rows.map(|r| r.map(|(t, a, b)| (t, a, serde_json::from_str::<Vec<Block>>(&b).unwrap_or_default()))).collect::<std::result::Result<Vec<_>, _>>()?)
        })
        .unwrap_or_default()
}

/// The expectation of a document: next to it, else in one of the other matrix folders `dirs` (a
/// tester's document shares the expectation of its text version in `formats`).
fn expectation_for(doc: &Path, dirs: &[PathBuf]) -> Option<PathBuf> {
    let name = doc.file_name()?.to_str()?;
    let stem = doc.file_stem()?.to_str()?;
    // "VORTRAGSTEXT Sauber ohne format.docx" → "VORTRAGSTEXT.expected.json"
    let first = name.split([' ', '.']).next()?;
    let own = doc.parent()?.to_path_buf();
    std::iter::once(&own)
        .chain(dirs.iter())
        .flat_map(|d| [d.join(format!("{stem}.expected.json")), d.join(format!("{first}.expected.json"))])
        .find(|p| p.exists())
}

/// A block with its links shown inline: "Vgl. [Röm 3,23→Rom.3.23]; [5,8→Rom.5.8]".
fn annotated(b: &Block) -> String {
    b.s.iter().map(|s| match s.r { Some(r) => format!("[{}→{}]", s.t, range_name(r)), None => s.t.clone() }).collect()
}

/// Up to `n` chars around the first place `needle` (or its first word) stands in `text`.
fn around(text: &str, needle: &str, n: usize) -> String {
    let word = needle.split([' ', '\u{a0}']).next().unwrap_or(needle);
    let at = text.find(needle).or_else(|| text.find(word)).unwrap_or(0);
    let chars: Vec<(usize, char)> = text.char_indices().collect();
    let i = chars.iter().position(|(b, _)| *b >= at).unwrap_or(0);
    let from = i.saturating_sub(n / 2);
    chars[from..chars.len().min(from + n)].iter().map(|(_, c)| *c).collect::<String>().replace('\n', " / ")
}

/// HTML, text and Markdown can also come from the clipboard ("New book from clipboard").
fn pasteable(doc: &Path) -> bool {
    doc.extension().and_then(|e| e.to_str()).is_some_and(|e| ["html", "htm", "txt", "md"].contains(&e.to_ascii_lowercase().as_str()))
}

/// Imports `doc` as the shelf does (`personal::create`) or, with `paste`, its content as the
/// clipboard holds it (`personal::create_from_paste`: HTML as the HTML flavour, else plain text).
fn measure(store: &ModuleStore, refs: &[canon::RefEdition], doc: &Path, expected: &[Expected], paste: bool) -> Value {
    let name = doc.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let name = if paste { format!("{name} (pasted)") } else { name };
    let started = Instant::now();
    let created = if paste {
        let raw = std::fs::read_to_string(doc).unwrap_or_default();
        let html = doc.extension().is_some_and(|e| e.eq_ignore_ascii_case("html") || e.eq_ignore_ascii_case("htm"));
        personal::create_from_paste(store, if html { "" } else { &raw }, html.then_some(raw.as_str()), "Pasted", refs, Arc::new(|_| {}))
    } else {
        personal::create(store, doc, &BookMeta::default(), refs, Arc::new(|_| {}))
    };
    let ms = started.elapsed().as_millis() as u64;
    let (info, _) = match created {
        Ok(x) => x,
        Err(e) => return json!({ "file": name, "ok": false, "error": e.to_string(), "ms": ms }),
    };
    let toc = query::book_toc(store, info.id).unwrap_or_default();
    let secs = sections(store, info.id);
    let blocks: Vec<&Block> = secs.iter().flat_map(|s| s.2.iter()).collect();
    let sample: String = secs.iter().take(12).map(|s| plain(&s.2)).collect::<Vec<_>>().join("\n");
    let ctx = Context::new(reflink::doc_lang(&info.lang, &sample), PsalmNumbering::Hebrew, refs, Lang::En);
    let show = std::env::var("IMPORT_MATRIX_SHOW").is_ok();
    let linked: Vec<([i64; 2], String)> = blocks.iter().flat_map(|b| refindex::block_refs(b)).map(|(r, label, _, _)| (r, label)).collect();
    // Footnote markers that link to a note, and note blocks (with ids) they point to.
    let markers = blocks.iter().flat_map(|b| b.s.iter()).filter(|s| s.sup && s.a.as_deref().is_some_and(|a| a.contains("#fn"))).count();
    let notes = blocks.iter().filter(|b| b.ids.iter().any(|i| i.starts_with("fn") && !i.starts_with("fnref"))).count();
    // Greedy match in document order: each linked span counts once.
    let mut used = vec![false; linked.len()];
    let mut found = 0usize;
    let (mut optional_found, mut optional_missed) = (0usize, 0usize);
    let mut missing = Vec::new();
    // Required references first, so an optional one never takes a span a required one needs.
    let mut order: Vec<&Expected> = expected.iter().filter(|e| !e.optional).collect();
    order.extend(expected.iter().filter(|e| e.optional));
    // A span with the expected text first (so a miss is reported where it happens), then any
    // span with the expected range.
    let squash = |t: &str| t.replace(['\u{a0}', '\u{202f}'], " ").trim_end_matches(['.', ',', ';', ':', ' ']).to_string();
    let wanted: Vec<Option<Vec<Want>>> = order.iter().map(|e| wants(e, &ctx)).collect();
    let mut hits: Vec<Option<usize>> = vec![None; order.len()];
    for (k, e) in order.iter().enumerate() {
        let Some(ws) = &wanted[k] else { continue };
        let text = squash(&e.text);
        if let Some(i) = linked.iter().enumerate().position(|(i, (r, l))| !used[i] && squash(l) == text && ws.iter().any(|w| matches(*w, *r))) {
            used[i] = true;
            hits[k] = Some(i);
        }
    }
    for (k, e) in order.iter().enumerate() {
        let Some(ws) = &wanted[k] else {
            missing.push(json!({ "text": e.text, "osis": e.osis, "why": "bad osis in expectation" }));
            continue;
        };
        let hit = hits[k].or_else(|| linked.iter().enumerate().position(|(i, (r, _))| !used[i] && ws.iter().any(|w| matches(*w, *r))));
        match hit {
            Some(i) => {
                used[i] = true;
                if e.optional {
                    optional_found += 1;
                } else {
                    found += 1;
                }
            }
            None if e.optional => optional_missed += 1,
            None => {
                let near: Vec<String> = linked.iter().filter(|(_, l)| l.contains(e.text.split([' ', '\u{a0}']).next().unwrap_or(""))).take(3).map(|(r, l)| format!("{l} → {}", range_name(*r))).collect();
                let context: Vec<String> = if show {
                    let flat = |b: &&Block| plain(std::slice::from_ref(*b)).replace(['\u{a0}', '\u{202f}'], " ");
                    let needle = e.text.replace(['\u{a0}', '\u{202f}'], " ");
                    let linked_here = format!("[{}→", e.text);
                    let all: Vec<&&Block> = blocks.iter().filter(|b| flat(b).contains(&needle)).collect();
                    let open: Vec<&&Block> = all.iter().copied().filter(|b| !annotated(b).contains(&linked_here)).collect();
                    (if open.is_empty() { all } else { open }).into_iter().take(2).map(|b| around(&annotated(b), &e.text, 240)).collect()
                } else {
                    Vec::new()
                };
                missing.push(json!({ "text": e.text, "where": e.r#where, "osis": e.osis, "note": e.note, "linked_like_it": near, "context": context }));
            }
        }
    }
    let extra: Vec<String> = linked.iter().enumerate().filter(|(i, _)| !used[*i]).map(|(_, (r, l))| format!("{l} → {}", range_name(*r))).collect();
    // Search: a word of the first linked block's text (or of the title).
    let probe = blocks.iter().flat_map(|b| b.s.iter()).flat_map(|s| s.t.split_whitespace()).map(|w| w.trim_matches(|c: char| !c.is_alphanumeric())).find(|w| w.chars().count() >= 7 && w.chars().all(char::is_alphabetic)).unwrap_or("").to_string();
    let search_hits = if probe.is_empty() { 0 } else { explore::search_all(store, &probe, Some(info.id), 10).entries.len() };
    // Reverse index for the first linked reference.
    let cited = linked.first().map(|(r, _)| refindex::cited_in(store, r[0], 50).iter().filter(|c| c.module.id == info.id).count()).unwrap_or(0);
    json!({
        "file": name,
        "ok": true,
        "ms": ms,
        "title": info.title,
        "author": info.author,
        "lang": info.lang,
        "format": info.format,
        "sections": secs.len(),
        "toc": toc.iter().map(|t| format!("{}:{}", t.level, t.title)).collect::<Vec<_>>(),
        "note_markers": markers,
        "note_blocks": notes,
        "linked": linked.len(),
        "expected": expected.iter().filter(|e| !e.optional).count(),
        "found": found,
        "optional": format!("{optional_found}/{}", optional_found + optional_missed),
        "missing": missing,
        "unexpected": extra,
        "search_probe": probe,
        "search_hits": search_hits,
        "cited_in_first": cited,
        "truncated": info.stats.truncated,
    })
}

/// Imports every document of the folders `dirs` (file and, where it can be pasted, clipboard) and
/// measures it against its expectation.
fn run_matrix(dirs: &[PathBuf], print: bool) -> Vec<Value> {
    // The same package the release tests check (`SOZZINI_CONTENT_DIR`, else the checkout's).
    let refs = crate::release_tests::ref_editions();
    if print {
        println!("reference editions: {}", refs.iter().map(|r| r.code.as_str()).collect::<Vec<_>>().join(", "));
    }
    let work = std::env::temp_dir().join(format!("import-matrix-{}-{}", std::process::id(), print as u8));
    let _ = std::fs::remove_dir_all(&work);
    let store = ModuleStore::open(&work.join("modules")).unwrap();
    // Pasted content goes to a store of its own: the same content twice is a duplicate.
    let pasted = ModuleStore::open(&work.join("pasted")).unwrap();
    let only = std::env::var("IMPORT_MATRIX_ONLY").ok();
    let mut docs: Vec<PathBuf> = dirs.iter().flat_map(|d| std::fs::read_dir(d).unwrap_or_else(|e| panic!("{}: {e}", d.display())).flatten().map(|e| e.path())).filter(|p| personal::is_book_file(p)).collect();
    docs.sort();
    let mut report = Vec::new();
    for doc in docs {
        if only.as_deref().is_some_and(|o| !doc.to_string_lossy().contains(o)) {
            continue;
        }
        let expected: Vec<Expected> = expectation_for(&doc, dirs).and_then(|p| serde_json::from_str(&std::fs::read_to_string(p).ok()?).ok()).unwrap_or_default();
        let mut rows = vec![measure(&store, &refs, &doc, &expected, false)];
        if pasteable(&doc) {
            rows.push(measure(&pasted, &refs, &doc, &expected, true));
        }
        for r in rows {
            if print {
                println!(
                    "{:<48} ok={} {:>6} ms  refs {}/{} (optional {}) linked={} notes={}/{} toc={} search={} cited={}",
                    r["file"].as_str().unwrap_or("?"),
                    r["ok"],
                    r["ms"],
                    r["found"],
                    r["expected"],
                    r["optional"].as_str().unwrap_or("-"),
                    r["linked"],
                    r["note_markers"],
                    r["note_blocks"],
                    r["toc"].as_array().map(|a| a.len()).unwrap_or(0),
                    r["search_hits"],
                    r["cited_in_first"]
                );
                if let Some(e) = r.get("error") {
                    println!("    error: {e}");
                }
                for m in r["missing"].as_array().into_iter().flatten() {
                    println!("    missing: {m}");
                }
                for x in r["unexpected"].as_array().into_iter().flatten() {
                    println!("    unexpected: {x}");
                }
            }
            report.push(r);
        }
    }
    let _ = std::fs::remove_dir_all(&work);
    report
}

#[test]
#[ignore = "manual: needs IMPORT_MATRIX_DIR"]
fn import_matrix() {
    let Ok(dir) = std::env::var("IMPORT_MATRIX_DIR") else { return };
    let report = run_matrix(&std::env::split_paths(&dir).collect::<Vec<_>>(), true);
    if let Ok(out) = std::env::var("IMPORT_MATRIX_OUT") {
        std::fs::write(out, serde_json::to_string_pretty(&report).unwrap()).unwrap();
    }
}

/// Release test (`node scripts/release-tests.mjs source`, docs/RELEASE.md): the import matrix as a
/// golden test. Every document of `import_matrix.golden.json` must be in one of the folders of
/// `IMPORT_MATRIX_DIR` (a path list; the private documents stay out of the repo), import
/// without error, link at least as many expected references as recorded and NOTHING unexpected
/// (0 false links), keep its TOC, title and footnotes exactly, and be found by search and in the
/// reverse index. A better linker raises `found`: update the golden file then.
#[test]
#[ignore = "release: needs IMPORT_MATRIX_DIR and the content package"]
fn release_import_matrix_golden() {
    let dir = std::env::var("IMPORT_MATRIX_DIR").expect("IMPORT_MATRIX_DIR: the folder with the matrix documents");
    assert!(crate::release_tests::content().is_some(), "the matrix needs the reference editions of the content package");
    let golden: serde_json::Map<String, Value> = serde_json::from_str(include_str!("import_matrix.golden.json")).unwrap();
    let report = run_matrix(&std::env::split_paths(&dir).collect::<Vec<_>>(), false);
    let mut problems = Vec::new();
    for (file, want) in &golden {
        let Some(got) = report.iter().find(|r| r["file"].as_str().map(|f| f.nfc().collect::<String>()) == Some(file.nfc().collect::<String>())) else {
            problems.push(format!("{file}: not in {dir}"));
            continue;
        };
        if got["ok"] != true {
            problems.push(format!("{file}: import failed: {}", got["error"]));
            continue;
        }
        let n = |v: &Value, k: &str| v[k].as_u64().unwrap_or(0);
        if n(got, "found") < n(want, "found") || n(got, "expected") != n(want, "expected") {
            problems.push(format!("{file}: references {}/{} (golden {}/{}), missing {}", n(got, "found"), n(got, "expected"), n(want, "found"), n(want, "expected"), got["missing"]));
        }
        if !got["unexpected"].as_array().is_some_and(|a| a.is_empty()) {
            problems.push(format!("{file}: false links {}", got["unexpected"]));
        }
        let toc = got["toc"].as_array().map(|a| a.len() as u64).unwrap_or(0);
        for (k, v) in [("toc", toc), ("note_markers", n(got, "note_markers")), ("note_blocks", n(got, "note_blocks"))] {
            if v != n(want, k) {
                problems.push(format!("{file}: {k} {v}, golden {}", n(want, k)));
            }
        }
        if title_hash(got) != want["title_sha256"] {
            problems.push(format!("{file}: title {} changed", got["title"]));
        }
        if n(got, "search_hits") == 0 || n(got, "cited_in_first") == 0 {
            problems.push(format!("{file}: search {} / cited in {}", got["search_hits"], got["cited_in_first"]));
        }
    }
    // A document without a golden entry would go unchecked: record it first (write_import_matrix_golden).
    for r in &report {
        let file: String = r["file"].as_str().unwrap_or_default().nfc().collect();
        if !golden.contains_key(&file) {
            problems.push(format!("{file}: not in import_matrix.golden.json"));
        }
    }
    assert!(problems.is_empty(), "import matrix regressed:\n  {}", problems.join("\n  "));
}

/// The book title as a SHA-256 (the golden file is public; the tester's manuscript is not).
fn title_hash(r: &Value) -> Value {
    use sha2::Digest;
    Value::String(hex::encode(sha2::Sha256::digest(r["title"].as_str().unwrap_or_default().as_bytes())))
}

/// Writes the golden file from a run (`IMPORT_MATRIX_DIR=… IMPORT_MATRIX_GOLDEN=<path> cargo test
/// --lib write_import_matrix_golden -- --ignored`); review the diff before committing it.
#[test]
#[ignore = "manual: writes the golden file"]
fn write_import_matrix_golden() {
    let (Ok(dir), Ok(out)) = (std::env::var("IMPORT_MATRIX_DIR"), std::env::var("IMPORT_MATRIX_GOLDEN")) else { return };
    let mut golden = serde_json::Map::new();
    for r in run_matrix(&std::env::split_paths(&dir).collect::<Vec<_>>(), false) {
        let file: String = r["file"].as_str().unwrap_or_default().nfc().collect();
        golden.insert(
            file,
            json!({ "title_sha256": title_hash(&r), "expected": r["expected"], "found": r["found"], "toc": r["toc"].as_array().map(|a| a.len()).unwrap_or(0), "note_markers": r["note_markers"], "note_blocks": r["note_blocks"] }),
        );
    }
    std::fs::write(out, serde_json::to_string_pretty(&golden).unwrap() + "\n").unwrap();
}

/// Links single lines (`<lang>|<text>` per line, one block each) and prints the links:
/// `PROBE_LINES=<file> cargo test --lib modules::tests::matrix::probe_lines -- --ignored --nocapture`.
#[test]
#[ignore = "manual: needs PROBE_LINES"]
fn probe_lines() {
    let Ok(file) = std::env::var("PROBE_LINES") else { return };
    let refs = std::env::var("SOZZINI_CONTENT_DIR")
        .ok()
        .and_then(|d| crate::content::ContentStore::open(Path::new(&d)).ok())
        .map(|s| canon::load_ref_editions(&s))
        .unwrap_or_default();
    let mut trail = reflink::Trail::default();
    for line in std::fs::read_to_string(file).unwrap().lines() {
        let (lang, text) = line.split_once('|').unwrap_or(("de", line));
        if text.trim().is_empty() {
            trail = reflink::Trail::default();
            continue;
        }
        let text = text.replace("\\u00a0", "\u{a0}");
        let dl = reflink::doc_lang(lang, &text);
        let ctx = Context::new(dl, PsalmNumbering::Hebrew, &refs, Lang::En);
        let mut b = Block { k: "p".into(), s: vec![crate::modules::rich::Span { t: text.clone(), ..Default::default() }], ids: vec![] };
        reflink::link_block(&mut b, &ctx, dl.tables(), &mut trail);
        println!("{lang}| {}", annotated(&b));
    }
}
