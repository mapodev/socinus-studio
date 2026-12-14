//! Präsentationen (PLAN §5.9): Foliensätze im App-Datenordner, Bildschirme und Präsentationsfenster,
//! Werkzitate und Exporte über die Ausgaberegel (`crate::guard`), Überschriften für Gliederungsfolien.
//!
//! Regeln:
//! - Alle Befehle nehmen nur Aufrufe aus Arbeitsfenstern (`main`, `win-<n>`) an; das
//!   Präsentationsfenster empfängt nur Ereignisse (Capability `present`) und spricht mit dem
//!   Fenster, das es geöffnet hat (`?owner=` in seiner Adresse).
//! - Werkzitate und geschützter Bibeltext werden nie als Text gespeichert: `slides_save` entfernt sie,
//!   die Oberfläche holt sie beim Laden über `slides_quote` bzw. die Leseabfragen neu.
//! - Exportziele wählt Rust über den Systemdialog; die Oberfläche nennt nie einen Pfad.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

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

fn tauri_err(e: tauri::Error) -> ContentError {
    other(e.to_string())
}

/// Only workspace windows may call slide commands (not the presentation window).
fn require_main(webview: &Webview) -> Result<()> {
    if crate::windows::is_workspace_label(webview.label()) {
        Ok(())
    } else {
        Err(other("Befehl nur in einem Arbeitsfenster erlaubt"))
    }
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

#[derive(Serialize, Debug, PartialEq)]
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

/// Liest die Kopfdaten aller Foliensätze eines Ordners, neueste zuerst.
pub fn list_decks_in(dir: &Path) -> Vec<DeckMeta> {
    let mut out = Vec::new();
    let Ok(entries) = fs::read_dir(dir) else { return out };
    for entry in entries.flatten().take(2000) {
        let path = entry.path();
        let Some(id) = path.file_stem().and_then(|s| s.to_str()).map(str::to_string) else { continue };
        if path.extension().and_then(|e| e.to_str()) != Some("json") || !valid_deck_id(&id) {
            continue;
        }
        let Ok(deck) = read_deck(&path) else { continue };
        out.push(DeckMeta {
            title: deck.get("title").and_then(Value::as_str).unwrap_or("").to_string(),
            updated_at: deck.get("updatedAt").and_then(Value::as_i64).unwrap_or(0),
            slide_count: deck.get("slides").and_then(Value::as_array).map_or(0, Vec::len),
            id,
        });
    }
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

#[tauri::command]
pub fn slides_list(app: AppHandle, webview: Webview) -> Result<Vec<DeckMeta>> {
    require_main(&webview)?;
    Ok(list_decks_in(&decks_dir(&app)?))
}

#[tauri::command]
pub fn slides_load(app: AppHandle, webview: Webview, id: String) -> Result<Value> {
    require_main(&webview)?;
    let mut deck = read_deck(&deck_path(&decks_dir(&app)?, &id)?)?;
    sanitize_deck(&mut deck)?;
    Ok(deck)
}

#[tauri::command]
pub fn slides_save(app: AppHandle, webview: Webview, id: String, deck: Value) -> Result<()> {
    require_main(&webview)?;
    save_deck_in(&decks_dir(&app)?, &id, deck)
}

#[tauri::command]
pub fn slides_delete(app: AppHandle, webview: Webview, id: String) -> Result<()> {
    require_main(&webview)?;
    let path = deck_path(&decks_dir(&app)?, &id)?;
    if path.exists() {
        fs::remove_file(path).map_err(|e| other(e.to_string()))?;
    }
    Ok(())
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

/// Text eines Werkzitats: erst die Ausgaberegel (`ExportKind::Slides`), dann nur der erlaubte Bereich.
#[tauri::command]
pub async fn slides_quote(
    state: State<'_, AppState>,
    webview: Webview,
    work_id: i64,
    block_id: i64,
    start: Option<u32>,
    end: Option<u32>,
) -> Result<QuoteText> {
    require_main(&webview)?;
    let store = state.store()?;
    crate::commands::blocking(move || guarded_quote(&store, ExportKind::Slides, work_id, block_id, start, end)).await
}

/// Text of a work quote for an output of kind `kind` (slides, live stream): first the export
/// rule (`guard::check_export`), then only the granted range of the block.
pub(crate) fn guarded_quote(
    store: &crate::content::ContentStore,
    kind: ExportKind,
    work_id: i64,
    block_id: i64,
    start: Option<u32>,
    end: Option<u32>,
) -> Result<QuoteText> {
    {
        let (text, work_title, author, lang): (String, String, Option<String>, String) = store.with(Db::Library, |c| {
            c.query_row(
                "SELECT json_extract(b.json, '$.text'), w.title, w.author, w.lang
                   FROM block b JOIN section s ON s.id = b.section_id JOIN work w ON w.id = s.work_id
                  WHERE b.id = ?1 AND s.work_id = ?2",
                params![block_id, work_id],
                |r| Ok((r.get::<_, Option<String>>(0)?.unwrap_or_default(), r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?
            .ok_or_else(|| other("Werkstelle nicht gefunden"))
        })?;
        let len = text.chars().count() as u32;
        let (s, e, clamped) = clamp_quote_range(len, start, end);
        let grant = guard::check_export(&ExportRequest {
            kind,
            sources: vec![ExportSource::Work { work_id, blocks: vec![(block_id, Some((s, e)))] }],
        })?;
        let granted = grant.sources.iter().find_map(|src| match src {
            ExportSource::Work { work_id: w, blocks } if *w == work_id => {
                blocks.iter().find(|(b, _)| *b == block_id).map(|(_, r)| r.unwrap_or((s, e)))
            }
            _ => None,
        });
        let Some((gs, ge)) = granted else {
            return Err(other("Die Ausgaberegel erlaubt dieses Zitat nicht"));
        };
        let gs = gs.clamp(s, e);
        let ge = ge.clamp(gs, e);
        Ok(QuoteText {
            text: char_slice(&text, gs, ge).trim().to_string(),
            work_title,
            author,
            lang,
            truncated: clamped || grant.truncated || (gs, ge) != (s, e),
        })
    }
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
/// dem Blocktext). Den Text holt die Oberfläche danach über `slides_quote` (Ausgaberegel).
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

/// Prüft einen Folienexport (PDF, PNG-Folge) gegen die Ausgaberegel; die Oberfläche exportiert nur,
/// was zurückkommt.
#[tauri::command]
pub fn slides_check_export(webview: Webview, sources: Vec<ExportSource>) -> Result<guard::ExportGrant> {
    require_main(&webview)?;
    guard::check_export(&ExportRequest { kind: ExportKind::Slides, sources })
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

/// Öffnet das Präsentationsfenster im Vollbild auf `monitor` (Index aus `slides_monitors`); ohne
/// Angabe auf dem ersten Bildschirm, der nicht der des Hauptfensters ist, sonst auf dem aktuellen.
#[tauri::command]
pub async fn slides_present_open(app: AppHandle, webview: Webview, monitor: Option<usize>) -> Result<usize> {
    require_main(&webview)?;
    let main = webview.window();
    let monitors = main.available_monitors().map_err(tauri_err)?;
    let current = main.current_monitor().map_err(tauri_err)?;
    let index = monitor
        .filter(|i| *i < monitors.len())
        .or_else(|| monitors.iter().position(|m| current.as_ref().is_none_or(|c| !same_monitor(c, m))))
        .or_else(|| current.as_ref().and_then(|c| monitors.iter().position(|m| same_monitor(c, m))))
        .unwrap_or(0);
    let target = monitors.get(index).cloned().ok_or_else(|| other("kein Bildschirm gefunden"))?;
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

#[derive(Clone, Debug)]
struct ExportTarget {
    format: ExportFormat,
    /// PDF: die Datei; PNG: der Ordner.
    path: PathBuf,
    stem: String,
}

fn export_target() -> &'static Mutex<Option<ExportTarget>> {
    static TARGET: OnceLock<Mutex<Option<ExportTarget>>> = OnceLock::new();
    TARGET.get_or_init(|| Mutex::new(None))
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

/// Fragt das Exportziel ab (Sichern-Dialog für PDF, Ordnerwahl für PNG). `false` bei Abbruch.
#[tauri::command]
pub async fn slides_export_target(app: AppHandle, webview: Webview, format: ExportFormat, name: String) -> Result<bool> {
    require_main(&webview)?;
    let stem = safe_file_stem(&name);
    let window = webview.window();
    let dialog_stem = stem.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let dialog = app.dialog().file().set_parent(&window);
        match format {
            ExportFormat::Pdf => dialog.set_file_name(format!("{dialog_stem}.pdf")).add_filter("PDF", &["pdf"]).blocking_save_file(),
            ExportFormat::Png => dialog.blocking_pick_folder(),
        }
    })
    .await
    .map_err(|e| other(e.to_string()))?;
    let Some(picked) = picked else {
        *export_target().lock() = None;
        return Ok(false);
    };
    let path = picked.into_path().map_err(|e| other(e.to_string()))?;
    *export_target().lock() = Some(ExportTarget { format, path, stem });
    Ok(true)
}

/// Pfad einer Exportdatei: das PDF selbst bzw. `<Titel>-<NN>.png` im Ordner.
fn export_file_path(target: &ExportTarget, index: u32) -> PathBuf {
    match target.format {
        ExportFormat::Pdf => {
            let mut p = target.path.clone();
            if p.extension().is_none() {
                p.set_extension("pdf");
            }
            p
        }
        ExportFormat::Png => target.path.join(format!("{}-{:02}.png", target.stem, index)),
    }
}

/// Schreibt eine Exportdatei in das zuvor gewählte Ziel. Rohdaten im Rumpf, Kopfzeile
/// `x-slide-index` (1-basiert) bei PNG. Gibt den geschriebenen Pfad zur Anzeige zurück.
#[tauri::command]
pub async fn slides_export_write(webview: Webview, request: tauri::ipc::Request<'_>) -> Result<String> {
    require_main(&webview)?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(other("Export erwartet Rohdaten"));
    };
    if bytes.is_empty() || bytes.len() > MAX_EXPORT_BYTES {
        return Err(other("Exportdatei leer oder zu groß"));
    }
    let index = request
        .headers()
        .get("x-slide-index")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<u32>().ok())
        .filter(|i| (1..=999).contains(i))
        .unwrap_or(1);
    let target = export_target().lock().clone().ok_or_else(|| other("kein Exportziel gewählt"))?;
    let expected: &[u8] = match target.format {
        ExportFormat::Pdf => b"%PDF-",
        ExportFormat::Png => b"\x89PNG\r\n\x1a\n",
    };
    if !bytes.starts_with(expected) {
        return Err(other("Exportdaten haben nicht das erwartete Format"));
    }
    let path = export_file_path(&target, index);
    let bytes = bytes.to_vec();
    crate::commands::blocking(move || {
        fs::write(&path, bytes).map_err(|e| other(e.to_string()))?;
        Ok(path.to_string_lossy().into_owned())
    })
    .await
}

/// Setzt einen Foliensatz als Vektor-PDF (Typst, eingebettete Schriften) und schreibt ihn in das
/// zuvor mit `slides_export_target` gewählte Ziel. Gibt den Pfad zur Anzeige zurück.
#[tauri::command]
pub async fn slides_export_pdf(webview: Webview, doc: crate::pdf::slides::SlidesPdf) -> Result<String> {
    require_main(&webview)?;
    let target = export_target().lock().clone().ok_or_else(|| other("kein Exportziel gewählt"))?;
    if target.format != ExportFormat::Pdf {
        return Err(other("Exportziel ist kein PDF"));
    }
    let path = export_file_path(&target, 1);
    let (bytes, _) = tauri::async_runtime::spawn_blocking(move || crate::pdf::slides::render(&doc))
        .await
        .map_err(|e| other(e.to_string()))??;
    if bytes.len() > MAX_EXPORT_BYTES {
        return Err(other("Exportdatei zu groß"));
    }
    fs::write(&path, bytes).map_err(|e| other(e.to_string()))?;
    Ok(path.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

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

    #[test]
    fn export_paths() {
        let png = ExportTarget { format: ExportFormat::Png, path: PathBuf::from("/tmp/x"), stem: "Predigt".into() };
        assert_eq!(export_file_path(&png, 3), PathBuf::from("/tmp/x/Predigt-03.png"));
        let pdf = ExportTarget { format: ExportFormat::Pdf, path: PathBuf::from("/tmp/x/Predigt"), stem: "Predigt".into() };
        assert_eq!(export_file_path(&pdf, 1), PathBuf::from("/tmp/x/Predigt.pdf"));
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
