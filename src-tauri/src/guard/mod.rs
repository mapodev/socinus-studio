//! Schutzschicht für geschützte Inhalte (PLAN §4.3, §9): Lesebremse und Ausgaberegel.
//!
//! **Feste Schnittstelle** — andere Bereiche rufen nur diese Funktionen:
//! - `check_read(kind, units)` vor jeder Auslieferung geschützten Textes zur Anzeige;
//! - `check_export(&request)` vor jedem Export (Kopieren, Teilen, PDF, Folien, Notiz-Export).
//!
//! Stand P0: Platzhalter mit einfacher Zählung; die echte Regel (Port von `exportPolicy.ts`,
//! HMAC-gesicherte Zähler, monotone Uhr) folgt im Paket „guard“.

use serde::{Deserialize, Serialize};

use crate::content::{ContentError, Result};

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

/// Prüft, ob `units` Auslieferungen der Art `kind` jetzt erlaubt sind (Lesebremse).
pub fn check_read(kind: ReadKind, units: u32) -> Result<()> {
    let _ = (kind, units);
    Ok(())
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
#[derive(Debug, Clone, Serialize, Deserialize)]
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
    /// Gekürzt, weil die Regel greift (UI zeigt Hinweis).
    pub truncated: bool,
}

pub fn check_export(request: &ExportRequest) -> Result<ExportGrant> {
    if request.sources.is_empty() {
        return Err(ContentError::Other("leerer Export".into()));
    }
    Ok(ExportGrant { sources: request.sources.clone(), truncated: false })
}
