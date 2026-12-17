//! Commands of the RNT 1630 reading edition (FEATURES B31b): the dialog's book list, the export
//! to a file of a save ticket (PDF or EPUB 3) with progress events, and cancelling it.
//!
//! The UI sends book numbers and layout options only; the texts are read and granted in Rust
//! (`crate::rntedition`). One export runs at a time.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::commands::approved::{with_extension, write_target, SAVE_TICKETS};
use crate::commands::blocking;
use crate::content::{ContentError, ContentStore, Result};
use crate::guard::PendingExport;
use crate::pdf::Lang;
use crate::rntedition::{self, EditionInfo, EditionRequest, Format};
use crate::AppState;

/// Progress event: `{ phase, done, total }` (`load` per chapter, `typeset`, `pack` per file, `write`).
pub const PROGRESS_EVENT: &str = "rnt-edition-progress";
const BUSY_ERROR: &str = "[rnt-edition-busy] an export is already running";

static BUSY: AtomicBool = AtomicBool::new(false);
static CANCEL: AtomicBool = AtomicBool::new(false);

/// One export at a time; released on drop.
struct Busy;

impl Busy {
    fn take() -> Result<Busy> {
        if BUSY.swap(true, Ordering::SeqCst) {
            return Err(ContentError::Other(BUSY_ERROR.into()));
        }
        CANCEL.store(false, Ordering::SeqCst);
        Ok(Busy)
    }
}

impl Drop for Busy {
    fn drop(&mut self) {
        BUSY.store(false, Ordering::SeqCst);
    }
}

/// A finished export before it is written.
pub struct Rendered {
    pub bytes: Vec<u8>,
    pub pages: Option<usize>,
    pub books: usize,
    pub verses: usize,
    pub charge: PendingExport,
}

/// Loads, typesets or packs the edition. `progress` may cancel between chapters and files; the
/// typesetting itself runs to its end, the cancel is then honoured before anything is written.
pub fn render(store: &ContentStore, request: &EditionRequest, progress: &mut rntedition::Progress<'_>) -> Result<Rendered> {
    let edition = rntedition::load(store, request, progress)?;
    let (bytes, pages) = match request.format {
        Format::Pdf => {
            if !progress("typeset", 0, 1) {
                return Err(ContentError::Other(rntedition::CANCELLED.into()));
            }
            let document = rntedition::pdf::typeset(&edition)?;
            let bytes = crate::pdf::to_pdf(&document)?;
            if !progress("typeset", 1, 1) {
                return Err(ContentError::Other(rntedition::CANCELLED.into()));
            }
            (bytes, Some(document.pages().len()))
        }
        Format::Epub => (rntedition::epub::write(&edition, progress)?, None),
    };
    Ok(Rendered { bytes, pages, books: edition.books.len(), verses: edition.verse_count, charge: edition.charge })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RntEditionSaved {
    pub path: String,
    pub format: Format,
    pub pages: Option<usize>,
    pub books: usize,
    pub verses: usize,
    pub bytes: usize,
}

/// Writes a rendered export to `path` (a save-dialog file): counted with the guard once the file
/// is open (free text: nothing is counted), never when cancelled before.
pub fn write(rendered: Rendered, path: PathBuf, fresh: bool, format: Format) -> Result<RntEditionSaved> {
    let Rendered { bytes, pages, books, verses, charge } = rendered;
    write_target(&path, fresh, &bytes, || charge.commit().map_err(|e| e.to_string())).map_err(ContentError::Other)?;
    Ok(RntEditionSaved { path: path.to_string_lossy().into_owned(), format, pages, books, verses, bytes: bytes.len() })
}

#[derive(Clone, Serialize)]
struct ProgressPayload {
    phase: &'static str,
    done: u64,
    total: u64,
}

/// The books of the edition with sizes and the parts the data has.
#[tauri::command]
pub async fn rnt_edition_info(state: State<'_, AppState>, lang: Option<Lang>) -> Result<EditionInfo> {
    let store = state.store()?;
    blocking(move || rntedition::info(&store, lang.unwrap_or_default())).await
}

/// Exports the reading edition to the file of a save ticket (`save_target` of kind `pdf` or
/// `epub`, matching the format). Emits [`PROGRESS_EVENT`]; [`rnt_edition_cancel`] stops it.
#[tauri::command]
pub async fn rnt_edition_export(app: AppHandle, state: State<'_, AppState>, request: EditionRequest, ticket: String) -> Result<RntEditionSaved> {
    let store = state.store()?;
    let busy = Busy::take()?;
    blocking(move || {
        let _busy = busy;
        let mut last: Option<Instant> = None;
        let mut progress = |phase: &'static str, done: u64, total: u64| {
            if last.is_none_or(|t| t.elapsed() >= Duration::from_millis(100)) || done == total {
                last = Some(Instant::now());
                let _ = app.emit(PROGRESS_EVENT, ProgressPayload { phase, done, total });
            }
            !CANCEL.load(Ordering::SeqCst)
        };
        let rendered = render(&store, &request, &mut progress)?;
        if CANCEL.load(Ordering::SeqCst) {
            return Err(ContentError::Other(rntedition::CANCELLED.into()));
        }
        let kind = request.format.kind();
        let path = SAVE_TICKETS.redeem(&ticket, kind).ok_or_else(|| ContentError::Other("[save-ticket] choose the file again".into()))?;
        if !path.is_absolute() {
            return Err(ContentError::Other("the target must be an absolute path".into()));
        }
        let (path, fresh) = with_extension(path, kind);
        progress("write", 0, 1);
        let saved = write(rendered, path, fresh, request.format)?;
        progress("write", 1, 1);
        Ok(saved)
    })
    .await
}

/// Asks a running export to stop (nothing is written).
#[tauri::command]
pub fn rnt_edition_cancel() {
    CANCEL.store(true, Ordering::SeqCst);
}
