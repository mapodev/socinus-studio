//! Präsentationen (PLAN §5.9): Foliensätze im App-Datenordner, Bildschirme und Präsentationsfenster,
//! Werkzitate und Exporte über die Ausgaberegel (`crate::guard`), Überschriften für Gliederungsfolien.
//!
//! Regeln:
//! - Alle Befehle nehmen nur Aufrufe aus Arbeitsfenstern (`main`, `win-<n>`) an; das
//!   Präsentationsfenster empfängt nur Ereignisse (Capability `present`) und spricht mit dem
//!   Fenster, das es geöffnet hat (`?owner=` in seiner Adresse).
//! - Werkzitate und geschützter Bibeltext werden nie als Text gespeichert: `slides_save` entfernt sie,
//!   die Oberfläche holt sie beim Laden über `slides_quotes` bzw. die Leseabfragen neu.
//! - Exportziele wählt Rust über den Systemdialog; die Oberfläche nennt nie einen Pfad.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

use parking_lot::Mutex;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State, Webview, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::DialogExt;

use crate::commands::bible::{locate_version, version_id};
use crate::commands::guide::ref_detail;
use crate::content::{ContentError, Db, Result};
use crate::guard::{self, ExportKind, ExportRequest, ExportSource};
use crate::AppState;

/// Kennung des Präsentationsfensters (Capability `capabilities/present.json`).
pub const PRESENT_LABEL: &str = "present";
/// Title of the presentation window: the product name, the same in every UI language.
const PRESENT_TITLE: &str = "Socinus Studio";

/// The workspace window that opened the presentation window (gets its keys and the close event).
fn present_owner() -> &'static Mutex<String> {
    static OWNER: OnceLock<Mutex<String>> = OnceLock::new();
    OWNER.get_or_init(|| Mutex::new(crate::windows::MAIN_LABEL.to_string()))
}

/// Event to the presenting window: a presenter key (also sent by the tray item, `crate::quick::tray`).
pub const PRESENT_KEY_EVENT: &str = "slides:present-key";

/// The workspace window that runs the open presentation, if one is open.
pub fn presentation_owner<R: tauri::Runtime>(app: &AppHandle<R>) -> Option<String> {
    app.get_webview_window(PRESENT_LABEL)?;
    Some(present_owner().lock().clone())
}

/// Höchstens so viele Folien je Satz und so groß darf eine gespeicherte Datei werden.
const MAX_SLIDES: usize = 500;
const MAX_DECK_BYTES: usize = 4 * 1024 * 1024;
/// Längstes Werkzitat auf einer Folie (Zeichen).
pub const MAX_QUOTE_CHARS: u32 = 1200;
/// Größte Exportdatei (eine Folie als PNG bzw. das ganze PDF).
const MAX_EXPORT_BYTES: usize = 256 * 1024 * 1024;
/// Höchstens so viele Kapitel je Überschriftenabfrage.
const MAX_HEADING_CHAPTERS: i64 = 30;

fn other(msg: impl Into<String>) -> ContentError {
    ContentError::Other(msg.into())
}

pub(crate) fn tauri_err(e: tauri::Error) -> ContentError {
    other(e.to_string())
}

/// Only workspace windows may call slide commands (not the presentation window).
pub(crate) fn require_main(webview: &Webview) -> Result<()> {
    if crate::windows::is_workspace_label(webview.label()) {
        Ok(())
    } else {
        Err(other("Befehl nur in einem Arbeitsfenster erlaubt"))
    }
}

/// The two deck reads (`slides_list`, `slides_load`) are open to the Live Studio too (livestream
/// PLAN §13.3 "Decks", ADR 0013): they return the user's own deck files, which `sanitize_deck`
/// keeps free of quote text on save and again on load.
fn require_main_or_live(webview: &Webview) -> Result<()> {
    if webview.label() == crate::live::WINDOW_LABEL {
        return Ok(());
    }
    require_main(webview)
}

// ---------------------------------------------------------------------------------------------
// Foliensätze speichern und laden
// ---------------------------------------------------------------------------------------------

/// Kennung eines Foliensatzes: 1–64 Zeichen aus a–z, 0–9 und Bindestrich.
pub fn valid_deck_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// Entfernt geschützten Text aus einem Foliensatz: Werkzitate (`kind: "quote"`) und Folien mit
/// `protected: true` behalten nur ihren Verweis. Prüft Grundform und Folienzahl.
pub fn sanitize_deck(deck: &mut Value) -> Result<()> {
    let slides = deck
        .get_mut("slides")
        .and_then(Value::as_array_mut)
        .ok_or_else(|| other("Foliensatz ohne Folienliste"))?;
    if slides.len() > MAX_SLIDES {
        return Err(other(format!("höchstens {MAX_SLIDES} Folien je Satz")));
    }
    for slide in slides.iter_mut() {
        let obj = slide.as_object_mut().ok_or_else(|| other("Folie ist kein Objekt"))?;
        let is_quote = obj.get("kind").and_then(Value::as_str) == Some("quote");
        let is_protected = obj.get("protected").and_then(Value::as_bool) == Some(true);
        if is_quote || is_protected {
            obj.remove("text");
        }
        // Comparison slides: columns flagged protected keep only their reference.
        if let Some(columns) = obj.get_mut("columns").and_then(Value::as_array_mut) {
            for column in columns.iter_mut().filter_map(Value::as_object_mut) {
                if column.get("protected").and_then(Value::as_bool) == Some(true) {
                    column.remove("text");
                }
            }
        }
    }
    Ok(())
}

/// The Live Studio's deck reads (`slides_load` from its window): what it loads goes on air (since
/// S9 also a slide dragged from a deck), so verse slides and compare columns of an edition that is
/// not free (protected, or an unknown code) lose their text too, by Rust's own check
/// (`policy::version_protection`) whatever the deck file flagged, as `live::bridge` does for
/// messages (QA1-I6). Only the copy handed to the Live Studio changes: the user's file keeps its
/// text (a module removed for now would otherwise lose it on the next save).
pub fn sanitize_deck_for_air(deck: &mut Value) {
    use crate::live::bridge::{edition_of, free_edition};
    let Some(slides) = deck.get_mut("slides").and_then(Value::as_array_mut) else { return };
    for obj in slides.iter_mut().filter_map(Value::as_object_mut) {
        let kind = obj.get("kind").and_then(Value::as_str);
        let (verse, compare) = (kind == Some("verse"), kind == Some("compare"));
        // Flagged as well, so the Live Studio treats the slide as protected (text through the guard).
        if verse && !free_edition(edition_of(obj)) {
            obj.remove("text");
            obj.insert("protected".into(), Value::Bool(true));
        }
        if !compare {
            continue;
        }
        if let Some(columns) = obj.get_mut("columns").and_then(Value::as_array_mut) {
            for column in columns.iter_mut().filter_map(Value::as_object_mut) {
                if !free_edition(edition_of(column)) {
                    column.remove("text");
                    column.insert("protected".into(), Value::Bool(true));
                }
            }
        }
    }
}

pub(crate) fn decks_dir(app: &AppHandle) -> Result<PathBuf> {
    let dir = app.path().app_data_dir().map_err(tauri_err)?.join("slides");
    fs::create_dir_all(&dir).map_err(|e| other(e.to_string()))?;
    Ok(dir)
}

fn deck_path(dir: &Path, id: &str) -> Result<PathBuf> {
    if !valid_deck_id(id) {
        return Err(other("ungültige Kennung des Foliensatzes"));
    }
    Ok(dir.join(format!("{id}.json")))
}

#[derive(Serialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DeckMeta {
    pub id: String,
    pub title: String,
    pub updated_at: i64,
    pub slide_count: usize,
}

fn read_deck(path: &Path) -> Result<Value> {
    let meta = fs::metadata(path).map_err(|e| other(e.to_string()))?;
    if meta.len() as usize > MAX_DECK_BYTES {
        return Err(other("Foliensatz zu groß"));
    }
    let bytes = fs::read(path).map_err(|e| other(e.to_string()))?;
    serde_json::from_slice(&bytes).map_err(|e| other(format!("Foliensatz beschädigt: {e}")))
}

/// What the deck menu shows of a stored deck; parsed without building the slides.
#[derive(Deserialize)]
struct DeckHead {
    #[serde(default)]
    title: Value,
    #[serde(default, rename = "updatedAt")]
    updated_at: Value,
    /// Counted, never built (`IgnoredAny` takes no memory).
    #[serde(default)]
    slides: Vec<serde::de::IgnoredAny>,
}

/// Header data of a deck file, if it can be read.
fn read_head(path: &Path, id: String) -> Option<DeckMeta> {
    let meta = fs::metadata(path).ok()?;
    if meta.len() as usize > MAX_DECK_BYTES {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    let head: DeckHead = serde_json::from_slice(&bytes).ok()?;
    Some(DeckMeta {
        title: head.title.as_str().unwrap_or("").to_string(),
        updated_at: head.updated_at.as_i64().unwrap_or(0),
        slide_count: head.slides.len(),
        id,
    })
}

/// Header data by file, valid while the file's size and modification time stay the same, so
/// opening the deck menu reads only decks that changed since.
type HeadCache = Mutex<std::collections::HashMap<PathBuf, (std::time::SystemTime, u64, DeckMeta)>>;

fn head_cache() -> &'static HeadCache {
    static CACHE: OnceLock<HeadCache> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(std::collections::HashMap::new()))
}

/// Liest die Kopfdaten aller Foliensätze eines Ordners, neueste zuerst.
pub fn list_decks_in(dir: &Path) -> Vec<DeckMeta> {
    let mut out = Vec::new();
    let Ok(entries) = fs::read_dir(dir) else { return out };
    let mut cache = head_cache().lock();
    let mut seen: std::collections::HashSet<PathBuf> = std::collections::HashSet::new();
    for entry in entries.flatten().take(2000) {
        let path = entry.path();
        let Some(id) = path.file_stem().and_then(|s| s.to_str()).map(str::to_string) else { continue };
        if path.extension().and_then(|e| e.to_str()) != Some("json") || !valid_deck_id(&id) {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        let stamp = (meta.modified().unwrap_or(std::time::UNIX_EPOCH), meta.len());
        seen.insert(path.clone());
        if let Some((modified, len, head)) = cache.get(&path) {
            if (*modified, *len) == stamp {
                out.push(head.clone());
                continue;
            }
        }
        let Some(head) = read_head(&path, id) else {
            cache.remove(&path);
            continue;
        };
        cache.insert(path, (stamp.0, stamp.1, head.clone()));
        out.push(head);
    }
    // Forget decks that are gone (only those of this folder).
    cache.retain(|p, _| p.parent() != Some(dir) || seen.contains(p));
    drop(cache);
    out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    out
}

/// Schreibt einen bereinigten Foliensatz (über eine Zwischendatei, damit nie eine halbe Datei bleibt).
pub fn save_deck_in(dir: &Path, id: &str, mut deck: Value) -> Result<()> {
    let path = deck_path(dir, id)?;
    sanitize_deck(&mut deck)?;
    let bytes = serde_json::to_vec_pretty(&deck).map_err(|e| other(e.to_string()))?;
    if bytes.len() > MAX_DECK_BYTES {
        return Err(other("Foliensatz zu groß"));
    }
    let tmp = dir.join(format!(".{id}.tmp"));
    let mut file = fs::File::create(&tmp).map_err(|e| other(e.to_string()))?;
    file.write_all(&bytes).map_err(|e| other(e.to_string()))?;
    file.sync_all().map_err(|e| other(e.to_string()))?;
    fs::rename(&tmp, &path).map_err(|e| other(e.to_string()))
}

// Deck files are read, parsed and written (with `fsync`) on the blocking pool: Tauri runs plain
// commands on the main thread, where a large deck or a slow disk would freeze every window.

#[tauri::command]
pub async fn slides_list(app: AppHandle, webview: Webview) -> Result<Vec<DeckMeta>> {
    require_main_or_live(&webview)?;
    let dir = decks_dir(&app)?;
    crate::commands::blocking(move || Ok(list_decks_in(&dir))).await
}

#[tauri::command]
pub async fn slides_load(app: AppHandle, webview: Webview, id: String) -> Result<Value> {
    require_main_or_live(&webview)?;
    let for_air = webview.label() == crate::live::WINDOW_LABEL;
    let path = deck_path(&decks_dir(&app)?, &id)?;
    crate::commands::blocking(move || {
        let mut deck = read_deck(&path)?;
        sanitize_deck(&mut deck)?;
        if for_air {
            sanitize_deck_for_air(&mut deck);
        }
        Ok(deck)
    })
    .await
}

#[tauri::command]
pub async fn slides_save(app: AppHandle, webview: Webview, id: String, deck: Value) -> Result<()> {
    require_main(&webview)?;
    let dir = decks_dir(&app)?;
    crate::commands::blocking(move || save_deck_in(&dir, &id, deck)).await
}

#[tauri::command]
pub async fn slides_delete(app: AppHandle, webview: Webview, id: String) -> Result<()> {
    require_main(&webview)?;
    let path = deck_path(&decks_dir(&app)?, &id)?;
    crate::commands::blocking(move || {
        if path.exists() {
            fs::remove_file(path).map_err(|e| other(e.to_string()))?;
        }
        Ok(())
    })
    .await
}

// ---------------------------------------------------------------------------------------------
// Werkzitate und Exportprüfung (Ausgaberegel)
// ---------------------------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuoteText {
    pub text: String,
    pub work_title: String,
    pub author: Option<String>,
    pub lang: String,
    /// Die Ausgaberegel oder die Längengrenze hat gekürzt.
    pub truncated: bool,
}

/// Zeichenbereich [start, end) eines Blocks, auf `MAX_QUOTE_CHARS` begrenzt.
pub fn clamp_quote_range(len: u32, start: Option<u32>, end: Option<u32>) -> (u32, u32, bool) {
    let s = start.unwrap_or(0).min(len);
    let e = end.unwrap_or(len).min(len).max(s);
    if e - s > MAX_QUOTE_CHARS {
        (s, s + MAX_QUOTE_CHARS, true)
    } else {
        (s, e, false)
    }
}

fn char_slice(text: &str, start: u32, end: u32) -> String {
    text.chars().skip(start as usize).take((end - start) as usize).collect()
}

/// A stored quote slide whose text the panel resolves (`slides_quotes`).
#[derive(Deserialize, Debug, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub struct QuoteRef {
    pub work_id: i64,
    pub block_id: i64,
    pub start: Option<u32>,
    pub end: Option<u32>,
}

/// Texts of the quote slides of a deck, in order (`None`: not found or refused by the export rule).
/// One call per deck: all blocks on one connection, the rule per quote and one guard round for the
/// whole batch (`guard::check_exports_once`, each quote counted once per hour) instead of one IPC
/// call, one blocking thread and one state-file round under the guard lock per slide.
#[tauri::command]
pub async fn slides_quotes(state: State<'_, AppState>, webview: Webview, quotes: Vec<QuoteRef>) -> Result<Vec<Option<QuoteText>>> {
    require_main(&webview)?;
    if quotes.len() > MAX_SLIDES {
        return Err(other(format!("höchstens {MAX_SLIDES} Zitate je Abfrage")));
    }
    let store = state.store()?;
    crate::commands::blocking(move || resolve_quotes(&store, &quotes)).await
}

/// Key under which a resolved slide quote is counted once per hour.
fn quote_key(work_id: i64, block_id: i64, s: u32, e: u32) -> String {
    format!("slides:{work_id}:{block_id}:{s}-{e}")
}

/// A block of a work as a quote needs it: text, work title, author, language.
type QuoteBlock = (String, String, Option<String>, String);

const QUOTE_BLOCK_SQL: &str = "SELECT json_extract(b.json, '$.text'), w.title, w.author, w.lang
       FROM block b JOIN section s ON s.id = b.section_id JOIN work w ON w.id = s.work_id
      WHERE b.id = ?1 AND s.work_id = ?2";

fn quote_block(c: &rusqlite::Connection, work_id: i64, block_id: i64) -> rusqlite::Result<Option<QuoteBlock>> {
    c.prepare_cached(QUOTE_BLOCK_SQL)?
        .query_row(params![block_id, work_id], |r| Ok((r.get::<_, Option<String>>(0)?.unwrap_or_default(), r.get(1)?, r.get(2)?, r.get(3)?)))
        .optional()
}

/// A quote clamped to `MAX_QUOTE_CHARS`, ready for the export rule.
struct PreparedQuote {
    block: QuoteBlock,
    range: (u32, u32),
    clamped: bool,
    request: ExportRequest,
}

fn prepare_quote(kind: ExportKind, q: QuoteRef, block: QuoteBlock) -> PreparedQuote {
    let len = block.0.chars().count() as u32;
    let (s, e, clamped) = clamp_quote_range(len, q.start, q.end);
    let request = ExportRequest { kind, sources: vec![ExportSource::Work { work_id: q.work_id, blocks: vec![(q.block_id, Some((s, e)))] }] };
    PreparedQuote { block, range: (s, e), clamped, request }
}

/// Only the range the rule granted of a prepared quote.
fn granted_quote(q: QuoteRef, p: PreparedQuote, grant: &guard::ExportGrant) -> Result<QuoteText> {
    let (s, e) = p.range;
    let granted = grant.sources.iter().find_map(|src| match src {
        ExportSource::Work { work_id: w, blocks } if *w == q.work_id => {
            blocks.iter().find(|(b, _)| *b == q.block_id).map(|(_, r)| r.unwrap_or((s, e)))
        }
        _ => None,
    });
    let Some((gs, ge)) = granted else {
        return Err(other("Die Ausgaberegel erlaubt dieses Zitat nicht"));
    };
    let gs = gs.clamp(s, e);
    let ge = ge.clamp(gs, e);
    let (text, work_title, author, lang) = p.block;
    Ok(QuoteText {
        text: char_slice(&text, gs, ge).trim().to_string(),
        work_title,
        author,
        lang,
        truncated: p.clamped || grant.truncated || (gs, ge) != (s, e),
    })
}

fn resolve_quotes(store: &crate::content::ContentStore, quotes: &[QuoteRef]) -> Result<Vec<Option<QuoteText>>> {
    let blocks: Vec<Option<QuoteBlock>> =
        store.with(Db::Library, |c| quotes.iter().map(|q| quote_block(c, q.work_id, q.block_id)).collect::<rusqlite::Result<_>>().map_err(Into::into))?;
    let prepared: Vec<Option<(QuoteRef, PreparedQuote, String)>> = quotes
        .iter()
        .zip(blocks)
        .map(|(q, b)| {
            let p = prepare_quote(ExportKind::Slides, *q, b?);
            let key = quote_key(q.work_id, q.block_id, p.range.0, p.range.1);
            Some((*q, p, key))
        })
        .collect();
    let asks: Vec<(&ExportRequest, &str)> = prepared.iter().flatten().map(|(_, p, key)| (&p.request, key.as_str())).collect();
    let mut grants = guard::check_exports_once(&asks).into_iter();
    Ok(prepared
        .into_iter()
        .map(|item| {
            let (q, p, _) = item?;
            let grant = grants.next()?.ok()?;
            granted_quote(q, p, &grant).ok()
        })
        .collect())
}

/// Text of a work quote for an output of kind `kind` (live stream): first the export
/// rule (`guard::check_export`, counted every time), then only the granted range of the block.
pub(crate) fn guarded_quote(
    store: &crate::content::ContentStore,
    kind: ExportKind,
    work_id: i64,
    block_id: i64,
    start: Option<u32>,
    end: Option<u32>,
) -> Result<QuoteText> {
    let q = QuoteRef { work_id, block_id, start, end };
    let block = store.with(Db::Library, |c| quote_block(c, work_id, block_id).map_err(Into::into))?.ok_or_else(|| other("Werkstelle nicht gefunden"))?;
    let p = prepare_quote(kind, q, block);
    let grant = guard::check_export(&p.request)?;
    granted_quote(q, p, &grant)
}

/// Längstes Werkzitat, das ein Foliengenerator vorschlägt (Zeichen).
pub const QUOTE_WINDOW: usize = 420;
/// Höchstens so viele Fundstellen je Abfrage.
const MAX_WINDOWS: usize = 20;

fn utf16_to_char(text: &str, unit: usize) -> usize {
    let mut units = 0;
    for (i, c) in text.chars().enumerate() {
        if units >= unit {
            return i;
        }
        units += c.len_utf16();
    }
    text.chars().count()
}

fn sentence_end(c: char) -> bool {
    matches!(c, '.' | '!' | '?' | ';')
}

/// Zeichenbereich eines Zitats um die Fundstelle [start, end) (Zeichen): vom Satzanfang vor der
/// Stelle bis zum Satzende danach, höchstens `max` Zeichen, sonst an Wortgrenzen gekürzt.
pub fn quote_window(text: &str, start: usize, end: usize, max: usize) -> (u32, u32) {
    let chars: Vec<char> = text.chars().collect();
    let len = chars.len();
    let hs = start.min(len);
    let he = end.clamp(hs, len);
    // Back to the start of the sentence (but at most `max / 2` before the reference).
    let floor = hs.saturating_sub(max / 2);
    let mut s = hs;
    while s > floor && !(s >= 2 && sentence_end(chars[s - 2]) && chars[s - 1].is_whitespace()) {
        s -= 1;
    }
    if s == floor && s > 0 {
        // No sentence start nearby: begin at the next word.
        while s < hs && !chars[s].is_whitespace() {
            s += 1;
        }
    }
    while s < hs && chars[s].is_whitespace() {
        s += 1;
    }
    // Forward to the end of the sentence, within the budget.
    let ceiling = (s + max).min(len);
    let mut e = he;
    while e < ceiling && !sentence_end(chars[e]) {
        e += 1;
    }
    if e < ceiling {
        e += 1; // keep the full stop
    } else if e < len {
        // Budget reached inside a sentence: cut at the last word boundary after the reference.
        let mut cut = e;
        while cut > he && !chars[cut - 1].is_whitespace() {
            cut -= 1;
        }
        if cut > he {
            e = cut;
        }
    }
    while e > s && chars[e - 1].is_whitespace() {
        e -= 1;
    }
    (s as u32, e as u32)
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct QuoteWindow {
    pub ref_id: i64,
    pub work_id: i64,
    pub block_id: i64,
    pub section_id: i64,
    pub start: u32,
    pub end: u32,
    pub author: Option<String>,
    pub work_title: String,
    pub section_title: String,
}

/// Zitatbereiche für Fundstellen (Verweis-IDs aus dem Stellenführer): nur Kennungen und
/// Zeichenbereiche, kein Text. Fundstellen in Fußnoten werden übergangen (Folienzitate stammen aus
/// dem Blocktext). Den Text holt die Oberfläche danach über `slides_quotes` (Ausgaberegel).
pub fn quote_windows_in(c: &rusqlite::Connection, ref_ids: &[i64]) -> Result<Vec<QuoteWindow>> {
    let mut out = Vec::new();
    for &ref_id in ref_ids.iter().take(MAX_WINDOWS) {
        let Some(d) = ref_detail(c, ref_id)? else { continue };
        if d.host_kind == "footnote" {
            continue;
        }
        let text = guard::block_text(&d.host_json);
        let start = utf16_to_char(&text, d.char_start.max(0) as usize);
        let end = utf16_to_char(&text, d.char_end.max(0) as usize);
        let (s, e) = quote_window(&text, start, end, QUOTE_WINDOW);
        if e <= s {
            continue;
        }
        out.push(QuoteWindow {
            ref_id,
            work_id: d.work_id,
            block_id: d.block_id,
            section_id: d.section_id,
            start: s,
            end: e,
            author: d.work_author,
            work_title: d.work_title,
            section_title: d.section_title,
        });
    }
    Ok(out)
}

#[tauri::command]
pub async fn slides_quote_windows(state: State<'_, AppState>, webview: Webview, ref_ids: Vec<i64>) -> Result<Vec<QuoteWindow>> {
    require_main(&webview)?;
    let store = state.store()?;
    crate::commands::blocking(move || store.with(Db::Library, |c| quote_windows_in(c, &ref_ids))).await
}

/// The granted text of one quote of a slide export.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GrantedQuote {
    /// Exactly the granted range of the block (whitespace trimmed), with " …" when it was cut.
    pub text: String,
    pub truncated: bool,
}

/// The export rule's answer for a slide export: the grant, and for every requested work block (in
/// request order, one per quote slide) the text the export may carry, `None` if it was refused.
/// The UI puts exactly this text on the exported slides, never the text it shows on screen, so the
/// per-section and per-action limits hold for every granted range.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SlidesGrant {
    #[serde(flatten)]
    pub grant: guard::ExportGrant,
    pub quotes: Vec<Option<GrantedQuote>>,
}

/// Most work blocks one export may ask for (a deck has at most [`MAX_SLIDES`] slides; the export
/// rule grants far less anyway). Bounds the reads before the guard decides.
pub const SLIDES_MAX_QUOTE_BLOCKS: usize = 4 * MAX_SLIDES;

/// Applies the export rule (`ExportKind::Slides`) to the protected sources of a deck. The units are
/// not counted yet: the export counts them with its first written file ([`ExportCharge`]), so an
/// export that fails before anything is written costs no budget.
/// A quote without a range asks for what the slide shows (`clamp_quote_range`), not the whole block.
pub fn slides_grant(store: &crate::content::ContentStore, sources: Vec<ExportSource>) -> Result<(SlidesGrant, guard::PendingExport)> {
    let asked_blocks: usize = sources.iter().map(|s| if let ExportSource::Work { blocks, .. } = s { blocks.len() } else { 0 }).sum();
    if asked_blocks > SLIDES_MAX_QUOTE_BLOCKS {
        return Err(other("Zu viele Werkzitate für eine Ausgabe"));
    }
    let mut texts: Vec<(i64, i64, String, u32, u32)> = Vec::new();
    // All block texts in one go on one connection, released before the guard's check (which reads
    // the content itself and may wait for the shared counter file).
    let normalized = store.with(Db::Library, |c| {
        let mut normalized = Vec::with_capacity(sources.len());
        for source in sources {
            match source {
                ExportSource::Work { work_id, blocks } => {
                    let mut asked = Vec::with_capacity(blocks.len());
                    for (block_id, range) in blocks {
                        let text = block_text(c, work_id, block_id)?;
                        let len = text.chars().count() as u32;
                        let (s, e, _) = clamp_quote_range(len, range.map(|r| r.0), range.map(|r| r.1));
                        texts.push((work_id, block_id, text, s, e));
                        asked.push((block_id, Some((s, e))));
                    }
                    normalized.push(ExportSource::Work { work_id, blocks: asked });
                }
                bible => normalized.push(bible),
            }
        }
        Ok(normalized)
    })?;
    let (grant, pending) = guard::evaluate_export(&ExportRequest { kind: ExportKind::Slides, sources: normalized })?;
    Ok((SlidesGrant { quotes: granted_quotes(&grant, &texts), grant }, pending))
}

/// The text of a block of a work (`Werkstelle nicht gefunden` for a block of another work).
fn block_text(c: &rusqlite::Connection, work_id: i64, block_id: i64) -> Result<String> {
    c.prepare_cached("SELECT json_extract(b.json, '$.text') FROM block b JOIN section s ON s.id = b.section_id WHERE b.id = ?1 AND s.work_id = ?2")?
        .query_row(params![block_id, work_id], |r| r.get::<_, Option<String>>(0))
        .optional()?
        .map(Option::unwrap_or_default)
        .ok_or_else(|| other("Werkstelle nicht gefunden"))
}

/// Pairs every asked block `(work, block, text, start, end)` with its granted range (the rule keeps
/// the start and may move the end forward) and cuts the text to it.
pub fn granted_quotes(grant: &guard::ExportGrant, asked: &[(i64, i64, String, u32, u32)]) -> Vec<Option<GrantedQuote>> {
    let mut granted: Vec<(i64, i64, u32, u32)> = grant
        .sources
        .iter()
        .flat_map(|src| match src {
            ExportSource::Work { work_id, blocks } => {
                blocks.iter().filter_map(|(b, r)| r.map(|(s, e)| (*work_id, *b, s, e))).collect::<Vec<_>>()
            }
            ExportSource::Bible { .. } => Vec::new(),
        })
        .collect();
    asked
        .iter()
        .map(|(w, b, text, s, e)| {
            let i = granted.iter().position(|g| g.0 == *w && g.1 == *b && g.2 == *s)?;
            let (_, _, gs, ge) = granted.remove(i);
            let ge = ge.clamp(gs, *e);
            let cut = ge < *e;
            let kept = char_slice(text, gs, ge).trim().to_string();
            if kept.is_empty() {
                return None;
            }
            Some(GrantedQuote { text: if cut { format!("{kept} …") } else { kept }, truncated: cut })
        })
        .collect()
}

// ---------------------------------------------------------------------------------------------
// Überschriften (Gliederungsfolien)
// ---------------------------------------------------------------------------------------------

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct HeadingRow {
    pub chapter: i64,
    pub verse: i64,
    pub level: u8,
    pub text: String,
}

/// Abschnittsüberschriften einer Ausgabe für Kapitel `chapter_from..=chapter_to` (höchstens 30).
#[tauri::command]
pub async fn slides_headings(
    state: State<'_, AppState>,
    webview: Webview,
    version: String,
    book: i64,
    chapter_from: i64,
    chapter_to: i64,
) -> Result<Vec<HeadingRow>> {
    require_main(&webview)?;
    let db = locate_version(&version);
    if !matches!(db, Db::Bible | Db::Bibles) {
        return Ok(Vec::new());
    }
    let to = chapter_to.max(chapter_from).min(chapter_from + MAX_HEADING_CHAPTERS - 1);
    let store = state.store()?;
    crate::commands::blocking(move || store.with(db, |c| headings_query(c, &version, book, chapter_from, to))).await
}

pub fn headings_query(c: &rusqlite::Connection, version: &str, book: i64, from: i64, to: i64) -> Result<Vec<HeadingRow>> {
    let vid = version_id(c, version)?;
    let mut stmt = c.prepare_cached(
        "SELECT local_chapter, local_verse, kind, text FROM verse_heading
          WHERE version_id = ?1 AND local_book = ?2 AND local_chapter BETWEEN ?3 AND ?4
            AND kind IN ('ms', 's1', 's2')
          ORDER BY local_chapter, local_verse, ordinal",
    )?;
    let rows = stmt.query_map(params![vid, book, from, to], |r| {
        let kind: String = r.get(2)?;
        Ok(HeadingRow { chapter: r.get(0)?, verse: r.get(1)?, level: if kind == "s2" { 2 } else { 1 }, text: r.get(3)? })
    })?;
    Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
}

// ---------------------------------------------------------------------------------------------
// Bildschirme und Präsentationsfenster
// ---------------------------------------------------------------------------------------------

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MonitorInfo {
    pub index: usize,
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub scale: f64,
    pub primary: bool,
    /// Bildschirm des Hauptfensters.
    pub current: bool,
}

fn same_monitor(a: &tauri::Monitor, b: &tauri::Monitor) -> bool {
    a.position() == b.position() && a.size() == b.size()
}

#[tauri::command]
pub fn slides_monitors(webview: Webview) -> Result<Vec<MonitorInfo>> {
    require_main(&webview)?;
    let window = webview.window();
    let monitors = window.available_monitors().map_err(tauri_err)?;
    let primary = window.primary_monitor().map_err(tauri_err)?;
    let current = window.current_monitor().map_err(tauri_err)?;
    Ok(monitors
        .iter()
        .enumerate()
        .map(|(index, m)| MonitorInfo {
            index,
            name: m.name().cloned().unwrap_or_else(|| format!("{}", index + 1)),
            width: m.size().width,
            height: m.size().height,
            scale: m.scale_factor(),
            primary: primary.as_ref().is_some_and(|p| same_monitor(p, m)),
            current: current.as_ref().is_some_and(|c| same_monitor(c, m)),
        })
        .collect())
}

/// The screen for a full-screen window of `webview`'s window (presentation, teleprompter):
/// `monitor` (index from `slides_monitors`) when it exists, else the first screen that is not the
/// one of the calling window, else that one.
pub(crate) fn target_monitor(webview: &Webview, monitor: Option<usize>) -> Result<(usize, tauri::Monitor)> {
    let main = webview.window();
    let monitors = main.available_monitors().map_err(tauri_err)?;
    let current = main.current_monitor().map_err(tauri_err)?;
    let index = monitor
        .filter(|i| *i < monitors.len())
        .or_else(|| monitors.iter().position(|m| current.as_ref().is_none_or(|c| !same_monitor(c, m))))
        .or_else(|| current.as_ref().and_then(|c| monitors.iter().position(|m| same_monitor(c, m))))
        .unwrap_or(0);
    let target = monitors.get(index).cloned().ok_or_else(|| other("kein Bildschirm gefunden"))?;
    Ok((index, target))
}

/// Öffnet das Präsentationsfenster im Vollbild auf `monitor` (Index aus `slides_monitors`); ohne
/// Angabe auf dem ersten Bildschirm, der nicht der des Hauptfensters ist, sonst auf dem aktuellen.
#[tauri::command]
pub async fn slides_present_open(app: AppHandle, webview: Webview, monitor: Option<usize>) -> Result<usize> {
    require_main(&webview)?;
    let (index, target) = target_monitor(&webview, monitor)?;
    let scale = target.scale_factor();
    let pos = target.position().to_logical::<f64>(scale);
    let size = target.size().to_logical::<f64>(scale);

    let owner = webview.label().to_string();
    *present_owner().lock() = owner.clone();
    if let Some(existing) = app.get_webview_window(PRESENT_LABEL) {
        // Taken over by another window: the old one stops presenting, keys go to the new one.
        let mut url = existing.url().map_err(tauri_err)?;
        let previous = url.query_pairs().find(|(k, _)| k == "owner").map(|(_, v)| v.into_owned());
        if previous.as_deref() != Some(owner.as_str()) {
            if let Some(previous) = previous {
                let _ = app.emit_to(previous.as_str(), "slides:present-closed", ());
            }
            url.set_query(Some(&format!("owner={owner}")));
            existing.navigate(url).map_err(tauri_err)?;
        }
        existing.set_simple_fullscreen(false).map_err(tauri_err)?;
        existing.set_position(*target.position()).map_err(tauri_err)?;
        existing.set_size(*target.size()).map_err(tauri_err)?;
        existing.set_simple_fullscreen(true).map_err(tauri_err)?;
        existing.set_focus().map_err(tauri_err)?;
        crate::quick::tray::refresh(&app);
        return Ok(index);
    }

    let window = WebviewWindowBuilder::new(&app, PRESENT_LABEL, WebviewUrl::App(format!("present.html?owner={owner}").into()))
        .on_new_window(crate::navlock::deny_new_window)
        .title(PRESENT_TITLE)
        .decorations(false)
        .position(pos.x, pos.y)
        .inner_size(size.width, size.height)
        .background_color(tauri::window::Color(0, 0, 0, 255))
        .focused(true)
        .build()
        .map_err(tauri_err)?;
    window.set_simple_fullscreen(true).map_err(tauri_err)?;
    let handle = app.clone();
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            let owner = present_owner().lock().clone();
            let _ = handle.emit_to(owner.as_str(), "slides:present-closed", ());
            crate::quick::tray::refresh(&handle);
        }
    });
    crate::quick::tray::refresh(&app);
    Ok(index)
}

#[tauri::command]
pub fn slides_present_close(app: AppHandle, webview: Webview) -> Result<()> {
    require_main(&webview)?;
    if let Some(window) = app.get_webview_window(PRESENT_LABEL) {
        window.destroy().map_err(tauri_err)?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Export (PDF, PNG-Folge): Ziel per Systemdialog in Rust, dann Dateien als Rohdaten
// ---------------------------------------------------------------------------------------------

#[derive(Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum ExportFormat {
    Pdf,
    Png,
}

/// The export target chosen in the dialog, for one export only: the window that chose it, at most
/// `files` files (PNG: one per slide, each index once; PDF: one), then it is gone. A script in a
/// window cannot reuse an old target to write further files.
#[derive(Clone, Debug)]
struct ExportTarget {
    format: ExportFormat,
    /// PDF: die Datei; PNG: der Ordner.
    path: PathBuf,
    stem: String,
    /// Label of the window that chose the target.
    owner: String,
    /// PDF: the extension was added to the chosen name, so the file must be new.
    fresh: bool,
    /// Files this export may still write at most.
    files: u32,
    /// PNG indices already written.
    written: Vec<u32>,
    /// The export units, counted with the first file that is actually written.
    charge: Arc<Mutex<ExportCharge>>,
}

/// Counting state of one slide export ([`slides_grant`] evaluates, the first written file counts).
#[derive(Debug, Default)]
enum ExportCharge {
    /// Granted, not counted yet; dropped uncounted with the target when nothing gets written.
    Pending(guard::PendingExport),
    /// Counted (or nothing protected): further files of this export are free.
    #[default]
    Counted,
    /// Counting failed (rate limit reached meanwhile): no file of this export is written.
    Refused,
}

/// Counts the export before its file is written (`write_target`'s commit): once per export.
fn commit_charge(charge: &Mutex<ExportCharge>) -> std::result::Result<(), String> {
    let mut slot = charge.lock();
    match std::mem::take(&mut *slot) {
        ExportCharge::Pending(pending) => match pending.commit() {
            Ok(()) => Ok(()),
            Err(e) => {
                *slot = ExportCharge::Refused;
                Err(e.to_string())
            }
        },
        ExportCharge::Counted => Ok(()),
        ExportCharge::Refused => {
            *slot = ExportCharge::Refused;
            Err("[export-pause:1] the export was not counted; please export again".into())
        }
    }
}

fn export_target() -> &'static Mutex<Option<ExportTarget>> {
    static TARGET: OnceLock<Mutex<Option<ExportTarget>>> = OnceLock::new();
    TARGET.get_or_init(|| Mutex::new(None))
}

/// Takes one file of the current export for window `owner`: the path to write, whether it must be
/// new and the export's charge; the target is gone once its last file was handed out.
fn take_export_file(owner: &str, format: ExportFormat, index: u32, count: Option<u32>) -> Result<(PathBuf, bool, Arc<Mutex<ExportCharge>>)> {
    let mut slot = export_target().lock();
    let target = slot.as_mut().filter(|t| t.owner == owner).ok_or_else(|| other("kein Exportziel gewählt"))?;
    if target.format != format {
        return Err(other("Exportziel passt nicht zum Format"));
    }
    if let Some(count) = count {
        target.files = target.files.min(count.max(1));
    }
    if index == 0 || index > target.files || target.written.contains(&index) {
        return Err(other("Exportdatei außerhalb des Exports"));
    }
    target.written.push(index);
    let path = export_file_path(target, index);
    let fresh = target.fresh;
    let charge = target.charge.clone();
    if target.written.len() as u32 >= target.files {
        *slot = None;
    }
    Ok((path, fresh, charge))
}

/// Dateiname aus dem Titel: Buchstaben, Ziffern, Leerzeichen und `- _ , . – ( )`, höchstens 80
/// Zeichen; nie mit Punkt oder Bindestrich am Anfang oder Ende (keine versteckte Datei).
pub fn safe_file_stem(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| if c.is_alphanumeric() || " -_,.–()".contains(c) { c } else { '-' })
        .take(80)
        .collect();
    let mut stem = cleaned.replace("..", ".");
    loop {
        let t = stem.trim().trim_matches(|c| c == '-' || c == '.').trim().to_string();
        if t == stem {
            break;
        }
        stem = t;
    }
    if stem.is_empty() { "Folien".to_string() } else { stem }
}

/// Starts an export: asks for the target first (save dialog for PDF, folder for PNG; `None` when
/// cancelled, nothing counted), then applies the export rule to the deck's protected `sources`
/// ([`slides_grant`]; counted when the first file is written). `files` is how many files the export
/// writes at most (PNG: the slides, PDF: 1). The UI exports only what the grant carries.
#[tauri::command]
pub async fn slides_export_target(
    app: AppHandle,
    state: State<'_, AppState>,
    webview: Webview,
    format: ExportFormat,
    name: String,
    sources: Vec<ExportSource>,
    files: u32,
) -> Result<Option<SlidesGrant>> {
    require_main(&webview)?;
    let owner = webview.label().to_string();
    let stem = safe_file_stem(&name);
    let window = webview.window();
    let dialog_stem = stem.clone();
    let dialog_app = app.clone();
    *export_target().lock() = None;
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let dialog = dialog_app.dialog().file().set_parent(&window);
        match format {
            ExportFormat::Pdf => dialog.set_file_name(format!("{dialog_stem}.pdf")).add_filter("PDF", &["pdf"]).blocking_save_file(),
            ExportFormat::Png => dialog.blocking_pick_folder(),
        }
    })
    .await
    .map_err(|e| other(e.to_string()))?;
    let Some(picked) = picked else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(|e| other(e.to_string()))?;
    let (path, fresh) = match format {
        ExportFormat::Pdf => crate::commands::approved::with_extension(path, "pdf"),
        ExportFormat::Png => (path, false),
    };
    let (grant, pending) = if sources.is_empty() {
        let grant = SlidesGrant {
            grant: guard::ExportGrant { sources: Vec::new(), truncated: false, citation_required: false, citation: None, citations: Vec::new() },
            quotes: Vec::new(),
        };
        (grant, guard::PendingExport::default())
    } else {
        let store = state.store()?;
        crate::commands::blocking(move || slides_grant(&store, sources)).await?
    };
    let charge = Arc::new(Mutex::new(ExportCharge::Pending(pending)));
    let files = match format {
        ExportFormat::Pdf => 1,
        ExportFormat::Png => files.clamp(1, MAX_SLIDES as u32),
    };
    *export_target().lock() = Some(ExportTarget { format, path, stem, owner, fresh, files, written: Vec::new(), charge });
    Ok(Some(grant))
}

/// Pfad einer Exportdatei: das PDF selbst bzw. `<Titel>-<NN>.png` im Ordner.
fn export_file_path(target: &ExportTarget, index: u32) -> PathBuf {
    match target.format {
        ExportFormat::Pdf => target.path.clone(),
        ExportFormat::Png => target.path.join(format!("{}-{:02}.png", target.stem, index)),
    }
}

/// Schreibt eine PNG-Folie in den zuvor gewählten Ordner. Rohdaten im Rumpf, Kopfzeilen
/// `x-slide-index` (1-basiert) und `x-slide-count` (Folien dieses Exports). Gibt den geschriebenen
/// Pfad zur Anzeige zurück.
#[tauri::command]
pub async fn slides_export_write(webview: Webview, request: tauri::ipc::Request<'_>) -> Result<String> {
    require_main(&webview)?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(other("Export erwartet Rohdaten"));
    };
    if bytes.is_empty() || bytes.len() > MAX_EXPORT_BYTES {
        return Err(other("Exportdatei leer oder zu groß"));
    }
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err(other("Exportdaten haben nicht das erwartete Format"));
    }
    let header = |name: &str| request.headers().get(name).and_then(|v| v.to_str().ok()).and_then(|s| s.parse::<u32>().ok());
    let index = header("x-slide-index").filter(|i| (1..=999).contains(i)).unwrap_or(1);
    let (path, fresh, charge) = take_export_file(webview.label(), ExportFormat::Png, index, header("x-slide-count"))?;
    let bytes = bytes.to_vec();
    crate::commands::blocking(move || {
        crate::commands::approved::write_target(&path, fresh, &bytes, || commit_charge(&charge)).map_err(other)?;
        Ok(path.to_string_lossy().into_owned())
    })
    .await
}

/// Setzt einen Foliensatz als Vektor-PDF (Typst, eingebettete Schriften) und schreibt ihn in das
/// zuvor mit `slides_export_target` gewählte Ziel (einmal). Gibt den Pfad zur Anzeige zurück.
#[tauri::command]
pub async fn slides_export_pdf(webview: Webview, doc: crate::pdf::slides::SlidesPdf) -> Result<String> {
    require_main(&webview)?;
    let (path, fresh, charge) = take_export_file(webview.label(), ExportFormat::Pdf, 1, None)?;
    crate::commands::blocking(move || {
        let (bytes, _) = crate::pdf::slides::render(&doc)?;
        if bytes.len() > MAX_EXPORT_BYTES {
            return Err(other("Exportdatei zu groß"));
        }
        crate::commands::approved::write_target(&path, fresh, &bytes, || commit_charge(&charge)).map_err(other)?;
        Ok(path.to_string_lossy().into_owned())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// An export asking for more blocks than any deck can hold is refused before anything is read
    /// or counted (the block list comes straight from the UI).
    #[test]
    fn slides_grant_refuses_unbounded_block_lists() {
        let store = crate::content::ContentStore::from_connections(std::path::Path::new("."), Vec::new(), false);
        let blocks = (0..=SLIDES_MAX_QUOTE_BLOCKS as i64).map(|b| (b, None)).collect();
        let err = slides_grant(&store, vec![ExportSource::Work { work_id: 1, blocks }]).err().expect("refused").to_string();
        assert!(err.contains("Zu viele Werkzitate"), "{err}");
        // Within the bound it gets as far as reading (no Library here).
        let err = slides_grant(&store, vec![ExportSource::Work { work_id: 1, blocks: vec![(1, None)] }]).err().expect("no Library").to_string();
        assert!(!err.contains("Zu viele"), "{err}");
    }

    /// Tests that set the process-wide export target run one at a time.
    static EXPORT_TARGET_TESTS: Mutex<()> = Mutex::new(());

    /// A slide export counts its units with the first file actually written: a render or write
    /// that fails first costs nothing, the further PNG files of the same export are free.
    #[test]
    fn a_slide_export_is_counted_when_its_first_file_is_written() {
        let _one = EXPORT_TARGET_TESTS.lock();
        let dir = std::env::temp_dir().join(format!("sozzini-slides-charge-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("Deck-01.png"), b"old").unwrap();
        let charge = Arc::new(Mutex::new(ExportCharge::Pending(guard::PendingExport::for_test(5))));
        *export_target().lock() = Some(ExportTarget {
            format: ExportFormat::Png,
            path: dir.clone(),
            stem: "Deck".into(),
            owner: "test-charge".into(),
            fresh: true,
            files: 3,
            written: Vec::new(),
            charge,
        });
        // The first file exists already (a fresh name is never replaced): nothing counted.
        let (path, fresh, c) = take_export_file("test-charge", ExportFormat::Png, 1, None).unwrap();
        assert!(crate::commands::approved::write_target(&path, fresh, b"png", || commit_charge(&c)).is_err());
        assert_eq!(guard::export_units_recorded(), 0);
        for index in [2, 3] {
            let (path, fresh, c) = take_export_file("test-charge", ExportFormat::Png, index, None).unwrap();
            crate::commands::approved::write_target(&path, fresh, b"png", || commit_charge(&c)).unwrap();
        }
        assert_eq!(guard::export_units_recorded(), 5, "counted once, with the first written file");
        assert!(export_target().lock().as_ref().is_none_or(|t| t.owner != "test-charge"), "the target is used up");
        // A charge that failed refuses every further file of that export.
        let refused = Mutex::new(ExportCharge::Pending(guard::PendingExport::for_test(100_000)));
        assert!(commit_charge(&refused).unwrap_err().starts_with("[export-pause:"));
        assert!(commit_charge(&refused).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_presentation_window_carries_the_product_name() {
        assert_eq!(PRESENT_TITLE, "Socinus Studio");
        assert!(include_str!("../../../present.html").contains("<title>Socinus Studio</title>"));
    }

    #[test]
    fn deck_ids_are_strict() {
        assert!(valid_deck_id("deck-lx2k9-a1"));
        assert!(!valid_deck_id(""));
        assert!(!valid_deck_id("../x"));
        assert!(!valid_deck_id("Deck"));
        assert!(!valid_deck_id(&"a".repeat(65)));
    }

    #[test]
    fn sanitize_strips_protected_text() {
        let mut deck = json!({
            "title": "T",
            "slides": [
                { "kind": "quote", "text": "geheim", "quote": { "workId": 1, "blockId": 2 } },
                { "kind": "verse", "text": "RNT", "protected": true },
                { "kind": "verse", "text": "Luther" }
            ]
        });
        sanitize_deck(&mut deck).unwrap();
        let slides = deck["slides"].as_array().unwrap();
        assert!(slides[0].get("text").is_none());
        assert!(slides[1].get("text").is_none());
        assert_eq!(slides[2]["text"], "Luther");
        assert!(sanitize_deck(&mut json!({ "title": "x" })).is_err());
    }

    #[test]
    fn save_list_roundtrip() {
        let dir = std::env::temp_dir().join(format!("slides-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        save_deck_in(&dir, "a-1", json!({ "title": "Erster", "updatedAt": 5, "slides": [{ "kind": "blank" }] })).unwrap();
        save_deck_in(&dir, "b-2", json!({ "title": "Zweiter", "updatedAt": 9, "slides": [{ "kind": "quote", "text": "x" }] })).unwrap();
        assert!(save_deck_in(&dir, "../böse", json!({ "slides": [] })).is_err());
        let list = list_decks_in(&dir);
        assert_eq!(list.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["b-2", "a-1"]);
        let saved = read_deck(&dir.join("b-2.json")).unwrap();
        assert!(saved["slides"][0].get("text").is_none());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn quote_range_is_clamped() {
        assert_eq!(clamp_quote_range(100, None, None), (0, 100, false));
        assert_eq!(clamp_quote_range(100, Some(90), Some(10)), (90, 90, false));
        assert_eq!(clamp_quote_range(5000, Some(10), None), (10, 10 + MAX_QUOTE_CHARS, true));
        assert_eq!(char_slice("Gnade und Friede", 6, 9), "und");
    }

    #[test]
    fn file_stems_are_safe() {
        assert_eq!(safe_file_stem("Röm 8,28–39"), "Röm 8,28–39");
        assert_eq!(safe_file_stem("Joh 3,16–21 – Handzettel"), "Joh 3,16–21 – Handzettel");
        assert_eq!(safe_file_stem("John 3:16"), "John 3-16");
        assert_eq!(safe_file_stem("../../etc"), "etc");
        assert_eq!(safe_file_stem(".hidden."), "hidden");
        assert_eq!(safe_file_stem("///"), "Folien");
    }

    #[test]
    fn sanitize_strips_protected_comparison_columns() {
        let mut deck = json!({ "slides": [{ "kind": "compare", "columns": [
            { "version": "LUT1912", "text": "frei", "protected": false },
            { "version": "RNT1630", "text": "geschützt", "protected": true }
        ] }] });
        sanitize_deck(&mut deck).unwrap();
        assert_eq!(deck["slides"][0]["columns"][0]["text"], "frei");
        assert!(deck["slides"][0]["columns"][1].get("text").is_none());
    }

    /// QA2 (security #2): the Live Studio's deck reads decide by the edition, not by the deck's
    /// `protected` flags (a hand-edited or older deck file may lack them).
    #[test]
    fn decks_for_the_air_keep_text_of_free_editions_only() {
        let mut deck = json!({ "title": "T", "slides": [
            { "kind": "verse", "text": "In the beginning", "source": { "version": "KJV", "canonIds": [1001001] } },
            { "kind": "verse", "text": "unflagged", "source": { "version": "NO-SUCH-EDITION", "canonIds": [1001001] } },
            { "kind": "verse", "text": "no source" },
            { "kind": "compare", "columns": [
                { "version": "LUT1912", "text": "frei", "source": { "version": "LUT1912" } },
                { "version": "NO-SUCH-EDITION", "text": "unflagged column", "protected": false }
            ] },
            { "kind": "title", "text": "Own title" }
        ] });
        sanitize_deck(&mut deck).unwrap();
        // The file path trusts the flags (and keeps the user's text).
        assert_eq!(deck["slides"][1]["text"], "unflagged");
        sanitize_deck_for_air(&mut deck);
        let s = deck["slides"].as_array().unwrap();
        assert_eq!(s[0]["text"], "In the beginning");
        assert!(s[1].get("text").is_none());
        assert_eq!(s[1]["protected"], true);
        assert!(s[2].get("text").is_none());
        assert_eq!(s[3]["columns"][0]["text"], "frei");
        assert!(s[3]["columns"][1].get("text").is_none());
        assert_eq!(s[3]["columns"][1]["protected"], true);
        assert_eq!(s[4]["text"], "Own title");
        // Not a deck: nothing to do, no panic.
        sanitize_deck_for_air(&mut json!({ "title": "x" }));
    }

    #[test]
    fn quote_windows_follow_sentences_and_stay_bounded() {
        let text = "Erster Satz ohne Bezug. Also hat Gott die Welt geliebt, Joh 3,16, sagt der Text. Dritter Satz folgt hier.";
        let at = text.chars().position(|c| c == 'J').unwrap();
        let (s, e) = quote_window(text, at, at + 8, QUOTE_WINDOW);
        let got: String = text.chars().skip(s as usize).take((e - s) as usize).collect();
        assert_eq!(got, "Also hat Gott die Welt geliebt, Joh 3,16, sagt der Text.");
        // A sentence longer than the budget is cut at a word boundary after the reference.
        let long = format!("{} Joh 3,16 {}", "wort ".repeat(200), "mehr ".repeat(200));
        let at = long.find("Joh").unwrap();
        let (s, e) = quote_window(&long, at, at + 8, 120);
        assert!(e - s <= 120, "{}", e - s);
        assert!(s as usize <= at && e as usize >= at + 8);
        let chars: Vec<char> = long.chars().collect();
        assert!(!chars[e as usize - 1].is_whitespace());
        assert!(e as usize == chars.len() || chars[e as usize].is_whitespace());
    }

    fn target(format: ExportFormat, path: &str, files: u32) -> ExportTarget {
        ExportTarget {
            format,
            path: PathBuf::from(path),
            stem: "Predigt".into(),
            owner: "main".into(),
            fresh: false,
            files,
            written: Vec::new(),
            charge: Arc::default(),
        }
    }

    #[test]
    fn export_paths() {
        assert_eq!(export_file_path(&target(ExportFormat::Png, "/tmp/x", 3), 3), PathBuf::from("/tmp/x/Predigt-03.png"));
        assert_eq!(export_file_path(&target(ExportFormat::Pdf, "/tmp/x/Predigt.pdf", 1), 1), PathBuf::from("/tmp/x/Predigt.pdf"));
    }

    /// One dialog allows one export: its files once each, only from the window that chose it; then
    /// the target is gone and nothing more can be written there.
    #[test]
    fn an_export_target_is_used_once() {
        let _one = EXPORT_TARGET_TESTS.lock();
        *export_target().lock() = Some(target(ExportFormat::Png, "/tmp/x", 3));
        assert!(take_export_file("win-2", ExportFormat::Png, 1, None).is_err(), "another window");
        assert!(take_export_file("main", ExportFormat::Pdf, 1, None).is_err(), "another format");
        assert_eq!(take_export_file("main", ExportFormat::Png, 1, Some(2)).unwrap().0, PathBuf::from("/tmp/x/Predigt-01.png"));
        assert!(take_export_file("main", ExportFormat::Png, 1, None).is_err(), "each index once");
        assert!(take_export_file("main", ExportFormat::Png, 3, None).is_err(), "only the slides of this export");
        take_export_file("main", ExportFormat::Png, 2, None).unwrap();
        assert!(export_target().lock().is_none(), "the last file closes the export");
        assert!(take_export_file("main", ExportFormat::Png, 2, None).is_err());

        *export_target().lock() = Some(ExportTarget { fresh: true, ..target(ExportFormat::Pdf, "/tmp/x/Predigt.pdf", 1) });
        let (path, fresh, _) = take_export_file("main", ExportFormat::Pdf, 1, None).unwrap();
        assert_eq!((path, fresh), (PathBuf::from("/tmp/x/Predigt.pdf"), true));
        assert!(take_export_file("main", ExportFormat::Pdf, 1, None).is_err(), "a PDF target is used once");
    }

    /// The exported text of a quote is exactly the granted range: two quotes of one section get the
    /// section's limit together, the second one is cut to what the rule granted (or dropped).
    #[test]
    fn exported_quotes_carry_only_the_granted_range() {
        let text: String = (0..300).map(|i| format!("w{i:03} ")).collect();
        let grant = guard::ExportGrant {
            sources: vec![ExportSource::Work { work_id: 7, blocks: vec![(1, Some((0, 1000))), (2, Some((0, 198)))] }],
            truncated: true,
            citation_required: true,
            citation: None,
            citations: Vec::new(),
        };
        let asked = vec![(7, 1, text.clone(), 0, 1000), (7, 2, text.clone(), 0, 1000), (7, 3, text.clone(), 0, 50)];
        let quotes = granted_quotes(&grant, &asked);
        let first = quotes[0].as_ref().unwrap();
        assert_eq!((first.text.chars().count(), first.truncated), (999, false), "whitespace trimmed, nothing cut");
        let second = quotes[1].as_ref().unwrap();
        assert!(second.truncated && second.text.ends_with(" …"));
        assert!(second.text.chars().count() <= 200, "{}", second.text.chars().count());
        assert!(quotes[2].is_none(), "a refused quote is not exported");
        // The same block quoted twice: each asked range gets its own granted range.
        let twice = guard::ExportGrant {
            sources: vec![ExportSource::Work { work_id: 7, blocks: vec![(1, Some((0, 10))), (1, Some((500, 510)))] }],
            ..grant
        };
        let quotes = granted_quotes(&twice, &[(7, 1, text.clone(), 500, 510), (7, 1, text.clone(), 0, 10), (7, 1, text, 0, 10)]);
        assert_eq!(quotes[0].as_ref().unwrap().text, "w100 w101");
        assert_eq!(quotes[1].as_ref().unwrap().text, "w000 w001");
        assert!(quotes[2].is_none(), "a range granted once is exported once");
    }

    #[test]
    fn the_deck_menu_reads_headers_and_caches_them() {
        let dir = std::env::temp_dir().join(format!("slides-head-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        save_deck_in(&dir, "c-3", json!({ "title": 5, "updatedAt": "x", "slides": [{ "kind": "blank" }, { "kind": "blank" }] })).unwrap();
        let list = list_decks_in(&dir);
        assert_eq!(list, [DeckMeta { id: "c-3".into(), title: String::new(), updated_at: 0, slide_count: 2 }]);
        // A changed file is read again, a removed one forgotten.
        save_deck_in(&dir, "c-3", json!({ "title": "Neu", "updatedAt": 3, "slides": [] })).unwrap();
        assert_eq!(list_decks_in(&dir)[0].title, "Neu");
        fs::remove_file(dir.join("c-3.json")).unwrap();
        assert!(list_decks_in(&dir).is_empty());
        assert!(!head_cache().lock().keys().any(|p| p.parent() == Some(dir.as_path())));
        fs::remove_dir_all(&dir).unwrap();
    }
}

#[cfg(all(test, has_material))]
mod content_tests {
    use super::*;
    use crate::content::ContentStore;

    fn store() -> Option<ContentStore> {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../content");
        dir.join("bible.szdb").exists().then(|| ContentStore::open(&dir).expect("Paket öffnen"))
    }

    #[test]
    fn headings_of_romans_8_in_bsb() {
        let Some(store) = store() else { return };
        let rows = store.with(Db::Bible, |c| headings_query(c, "BSB", 45, 8, 8)).unwrap();
        assert!(!rows.is_empty(), "BSB hat Überschriften in Röm 8");
        assert!(rows.iter().all(|r| r.chapter == 8 && !r.text.is_empty()));
    }

    #[test]
    fn quote_query_reads_block_text() {
        let Some(store) = store() else { return };
        let (id, work): (i64, i64) = store
            .with(Db::Library, |c| {
                Ok(c.query_row(
                    "SELECT b.id, s.work_id FROM block b JOIN section s ON s.id = b.section_id WHERE b.type = 'p' LIMIT 1",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?)
            })
            .unwrap();
        let text: String = store
            .with(Db::Library, |c| {
                Ok(c.query_row(
                    "SELECT json_extract(b.json, '$.text') FROM block b JOIN section s ON s.id = b.section_id
                      WHERE b.id = ?1 AND s.work_id = ?2",
                    params![id, work],
                    |r| r.get(0),
                )?)
            })
            .unwrap();
        assert!(!text.is_empty());
    }
}
