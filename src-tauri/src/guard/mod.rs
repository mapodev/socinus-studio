//! Schutzschicht für geschützte Inhalte (PLAN §4.3, §9): Lesebremse und Ausgaberegel.
//!
//! **Feste Schnittstelle** — andere Bereiche rufen nur diese Funktionen:
//! - `check_read(kind, units)` vor jeder Auslieferung geschützten Textes zur Anzeige;
//! - `check_export(&request)` vor jedem Export (Kopieren, Teilen, PDF, Folien, Notiz-Export).
//!
//! Aufbau:
//! - [`policy`]: Ausgaberegel (Port von `exportPolicy.ts`): ein Kapitel bzw. Abschnitt je Aktion,
//!   Vers-/Zeichengrenzen, Kürzung an Wortgrenzen, Quelle immer angehängt.
//! - [`throttle`]: Lese- und Mengenbremse über monotoner Uhr, HMAC-gesicherte Ablage `guard.state`
//!   im App-Datenordner; Manipulation → strengster Zustand.
//! - [`startup`]: Release-Bauten sperren geschützte Inhalte, wenn Debug-Umgebungen erkannt werden.
//!
//! Das Programm ruft beim Start [`init`] (Datenordner) und nach dem Öffnen der Inhalte
//! [`attach_content`] auf.

pub mod policy;
pub mod startup;
pub mod throttle;

use std::path::Path;
use std::sync::{Arc, LazyLock};
use std::time::{Duration, Instant, SystemTime};

use parking_lot::{Mutex, RwLock};
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};

use crate::content::{ContentError, ContentStore, Db, Result};

pub use policy::{BlockInfo, Lookup, EXPORT_UNIT_CHARS, PROTECTED_QUOTE_LIMIT, RNT_CHAR_LIMIT, RNT_VERSE_LIMIT};

/// Art einer lesenden Auslieferung geschützten Textes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ReadKind {
    /// Ein Abschnitt (section) eines Werks.
    WorkSection,
    /// Ein Kapitel des Rakower NT.
    RntChapter,
    /// Fußnoten/Glossar zu einem Abschnitt.
    Apparatus,
    /// Ein Auszug (Trefferliste, Stellenführer), höchstens ein Absatz.
    Excerpt,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExportKind {
    Copy,
    Share,
    Pdf,
    Slides,
    NoteExport,
}

/// Quelle eines Exports.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ExportSource {
    /// Bibeltext; `canon_ids` die Verse.
    Bible { version: String, canon_ids: Vec<i64> },
    /// Werktext; Blöcke mit optionalem Zeichenbereich [start, end).
    Work { work_id: i64, blocks: Vec<(i64, Option<(u32, u32)>)> },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    pub kind: ExportKind,
    pub sources: Vec<ExportSource>,
}

/// Ergebnis: erlaubter Umfang; der Aufrufer exportiert nur das, was hier zurückkommt.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportGrant {
    pub sources: Vec<ExportSource>,
    /// Gekürzt, weil die Regel greift (UI zeigt Hinweis; bei gekürztem Werkzitat „ …“ anhängen).
    pub truncated: bool,
    /// Die Quelle muss am exportierten Text hängen, gleich was das Kopierformat sagt.
    pub citation_required: bool,
    /// Quellenangabe für geschützten Text und Module („Autor, Titel – Abschnitt“ bzw. Ausgabe).
    pub citation: Option<String>,
}

// ---------------------------------------------------------------------------------------------
// Zustand

struct GuardState {
    counters: throttle::Counters,
    store: Option<throttle::Store>,
    /// Gefundene Debug-Hinweise (Release); nicht leer → geschützte Inhalte gesperrt.
    blocked: Vec<String>,
}

static STATE: LazyLock<Mutex<GuardState>> =
    LazyLock::new(|| Mutex::new(GuardState { counters: throttle::Counters::default(), store: None, blocked: Vec::new() }));

static CONTENT: RwLock<Option<Arc<ContentStore>>> = RwLock::new(None);

/// Startet die Schutzschicht: prüft die Umgebung und lädt die Zähler aus `app_data_dir/guard.state`.
pub fn init(app_data_dir: &Path) -> throttle::LoadOutcome {
    let (key, build) = throttle::store_key();
    let store = throttle::Store::new(throttle::state_path(app_data_dir), key, &build);
    let mut st = STATE.lock();
    st.blocked = startup::check_environment();
    if !st.blocked.is_empty() {
        log::warn!("Schutzschicht: Debug-Umgebung erkannt: {:?}", st.blocked);
    }
    let now = Instant::now();
    let outcome = store.load(&mut st.counters, now, SystemTime::now());
    if outcome == throttle::LoadOutcome::Tampered {
        log::warn!("Schutzschicht: Zählerdatei verändert, strengster Zustand");
        let _ = store.save(&st.counters, now, SystemTime::now());
    }
    st.store = Some(store);
    outcome
}

/// Gibt der Ausgaberegel Zugriff auf die geöffneten Inhalte (Verslängen, Blöcke, Quellen).
pub fn attach_content(store: Arc<ContentStore>) {
    *CONTENT.write() = Some(store);
}

fn minutes(wait: Duration) -> u64 {
    wait.as_secs().div_ceil(60).max(1)
}

fn minutes_text(wait: Duration) -> String {
    match minutes(wait) {
        1 => "1 Minute".into(),
        n => format!("{n} Minuten"),
    }
}

fn blocked_error(found: &[String]) -> ContentError {
    ContentError::Other(format!(
        "Geschützte Inhalte sind gesperrt: Entwicklerwerkzeuge oder fremder Code am Programm erkannt ({}). Bitte das Programm ohne diese Einstellungen neu starten.",
        found.join(", ")
    ))
}

fn persist(st: &GuardState) {
    if let Some(store) = &st.store {
        if let Err(e) = store.save(&st.counters, Instant::now(), SystemTime::now()) {
            log::warn!("Schutzschicht: Zähler nicht gespeichert: {e}");
        }
    }
}

/// Prüft, ob `units` Auslieferungen der Art `kind` jetzt erlaubt sind (Lesebremse), und zählt sie.
pub fn check_read(kind: ReadKind, units: u32) -> Result<()> {
    let mut st = STATE.lock();
    if !st.blocked.is_empty() {
        return Err(blocked_error(&st.blocked));
    }
    let now = Instant::now();
    let bucket = st.counters.read_bucket(kind);
    if let Err(wait) = bucket.check(now, units) {
        return Err(ContentError::Other(format!(
            "Lesepause: In kurzer Zeit wurde sehr viel geschützter Text geöffnet. Bitte in {} weiterlesen.",
            minutes_text(wait)
        )));
    }
    bucket.record(now, units);
    persist(&st);
    Ok(())
}

/// Wendet Ausgaberegel und Mengenbremse an. Freie Texte zählen nicht.
pub fn check_export(request: &ExportRequest) -> Result<ExportGrant> {
    let content = CONTENT.read().clone();
    let eval = match &content {
        Some(store) => policy::evaluate(request, store.as_ref())?,
        None => policy::evaluate(request, &NoContent)?,
    };
    if !eval.has_protected {
        return Ok(eval.grant);
    }
    let mut st = STATE.lock();
    if !st.blocked.is_empty() {
        return Err(blocked_error(&st.blocked));
    }
    let now = Instant::now();
    let units = eval.units();
    if let Err(wait) = st.counters.export.check(now, units) {
        return Err(ContentError::Other(format!(
            "Ausgabepause: In kurzer Zeit wurde viel geschützter Text kopiert oder geteilt. Bitte in {} erneut versuchen.",
            minutes_text(wait)
        )));
    }
    st.counters.export.record(now, units);
    persist(&st);
    Ok(eval.grant)
}

// ---------------------------------------------------------------------------------------------
// Inhaltszugriff der Regel

/// Ohne geöffnete Inhalte: nichts Geschütztes auffindbar.
struct NoContent;

impl Lookup for NoContent {
    fn verse_len(&self, _: &str, _: i64) -> Option<usize> {
        None
    }
    fn block(&self, _: i64, _: i64) -> Option<BlockInfo> {
        None
    }
    fn work_citation(&self, _: i64, _: i64) -> Option<String> {
        None
    }
    fn version_title(&self, _: &str) -> Option<String> {
        None
    }
}

/// Text eines Blocks aus seinem JSON (`{"text": …}`).
pub fn block_text(json: &str) -> String {
    serde_json::from_str::<serde_json::Value>(json)
        .ok()
        .and_then(|v| v.get("text").and_then(|t| t.as_str()).map(str::to_string))
        .unwrap_or_default()
}

fn version_db(code: &str) -> Db {
    crate::commands::bible::locate_version(code)
}

impl Lookup for ContentStore {
    fn verse_len(&self, version: &str, canon_id: i64) -> Option<usize> {
        self.with(version_db(version), |c| {
            Ok(c.query_row(
                "SELECT v.text FROM verse v JOIN version x ON x.id = v.version_id WHERE x.code = ?1 AND v.canon_id = ?2",
                rusqlite::params![version, canon_id],
                |r| r.get::<_, String>(0),
            )
            .optional()?)
        })
        .ok()
        .flatten()
        .map(|t| t.chars().count())
    }

    fn block(&self, work_id: i64, block_id: i64) -> Option<BlockInfo> {
        self.with(Db::Library, |c| {
            Ok(c.query_row(
                "SELECT b.section_id, b.json FROM block b JOIN section s ON s.id = b.section_id WHERE b.id = ?2 AND s.work_id = ?1",
                rusqlite::params![work_id, block_id],
                |r| Ok(BlockInfo { section_id: r.get(0)?, text: block_text(&r.get::<_, String>(1)?) }),
            )
            .optional()?)
        })
        .ok()
        .flatten()
    }

    fn work_citation(&self, work_id: i64, section_id: i64) -> Option<String> {
        self.with(Db::Library, |c| {
            Ok(c.query_row(
                "SELECT w.author, w.title, s.title FROM work w JOIN section s ON s.work_id = w.id WHERE w.id = ?1 AND s.id = ?2",
                rusqlite::params![work_id, section_id],
                |r| {
                    let author: Option<String> = r.get(0)?;
                    let title: String = r.get(1)?;
                    let section: Option<String> = r.get(2)?;
                    let mut s = match author {
                        Some(a) if !a.trim().is_empty() => format!("{a}, {title}"),
                        _ => title,
                    };
                    if let Some(sec) = section.filter(|t| !t.trim().is_empty()) {
                        s.push_str(" – ");
                        s.push_str(&sec);
                    }
                    Ok(s)
                },
            )
            .optional()?)
        })
        .ok()
        .flatten()
    }

    fn version_title(&self, code: &str) -> Option<String> {
        self.with(version_db(code), |c| {
            Ok(c.query_row("SELECT title FROM version WHERE code = ?1", [code], |r| r.get(0)).optional()?)
        })
        .ok()
        .flatten()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grant_serializes_for_the_ui() {
        let g = ExportGrant {
            sources: vec![ExportSource::Work { work_id: 1, blocks: vec![(2, Some((0, 5)))] }],
            truncated: true,
            citation_required: true,
            citation: Some("X".into()),
        };
        let v = serde_json::to_value(&g).unwrap();
        assert_eq!(v["truncated"], true);
        assert_eq!(v["citationRequired"], true);
        assert_eq!(v["sources"][0]["type"], "work");
    }

    #[test]
    fn free_export_without_content_passes() {
        let req = ExportRequest {
            kind: ExportKind::Copy,
            sources: vec![ExportSource::Bible { version: "KJV".into(), canon_ids: vec![43_003_016] }],
        };
        let g = check_export(&req).unwrap();
        assert!(!g.truncated);
        assert!(!g.citation_required);
    }

    #[test]
    fn block_text_reads_json() {
        assert_eq!(block_text(r#"{"text":"Hallo","marks":[]}"#), "Hallo");
        assert_eq!(block_text("kaputt"), "");
    }

    #[test]
    fn release_build_has_no_devtools_feature() {
        let manifest = include_str!("../../Cargo.toml");
        let tauri_line = manifest.lines().find(|l| l.trim_start().starts_with("tauri =")).expect("tauri-Abhängigkeit");
        assert!(!tauri_line.contains("devtools"), "Cargo-Feature devtools darf nicht aktiv sein: {tauri_line}");
    }

    #[test]
    fn capabilities_limit_ipc_to_main_window_and_local_origin() {
        let caps: serde_json::Value = serde_json::from_str(include_str!("../../capabilities/default.json")).unwrap();
        assert_eq!(caps["windows"], serde_json::json!(["main"]));
        assert_eq!(caps["local"], true);
        assert!(caps.get("remote").is_none(), "keine fremden Ursprünge");
    }
}
