//! PDF commands: live preview (SVG pages), saving and opening in the system viewer for printing.
//!
//! The UI passes only references (see `pdf::data::PdfData`); texts are fetched and checked by the
//! export guard in Rust. Typesetting runs on a blocking worker thread, never on the UI thread.

use std::collections::hash_map::DefaultHasher;
use std::fmt::Debug;
use std::hash::Hasher;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::Serialize;
use tauri::{AppHandle, Manager, State, Webview};
use tauri_plugin_opener::OpenerExt;

use crate::content::{ContentError, ContentStore, Result};
use crate::guard::{self, PendingExport, ReadKind};
use crate::pdf::{self, data::PdfData, Mode, PdfOptions, Template};
use crate::AppState;

/// Pages rendered for the preview at most.
const PREVIEW_PAGES: usize = 12;
/// Previews whose result is kept, and for how long (shorter than `guard::PREVIEW_RECHARGE`, so a
/// cached page never shows an excerpt the read throttle has forgotten).
const PREVIEW_CACHED: usize = 6;
const PREVIEW_KEEP: Duration = Duration::from_secs(600);
/// Callers (preview panels) whose newest request is remembered.
const PREVIEW_SLOTS: usize = 64;

/// A queued preview request: the caller's slot and the request's place in line.
pub(crate) struct PreviewTicket {
    slot: String,
    generation: u64,
}

/// Re-rendering previews (PDF panel, book builder): they are asked for again after every edit, and
/// each one typesets a whole document. Only the newest request of a caller (one panel in one
/// window, its *slot*) is typeset, older ones still waiting give up with `None`; one preview runs
/// at a time, so edits never stack compiles; and an unchanged request comes from a small cache.
pub(crate) struct PreviewQueue {
    next: AtomicU64,
    /// Newest generation per slot.
    slots: Mutex<Vec<(String, u64)>>,
    run: Mutex<()>,
    cache: Mutex<Vec<(u64, Instant, PdfPreview)>>,
}

impl PreviewQueue {
    pub(crate) const fn new() -> PreviewQueue {
        PreviewQueue { next: AtomicU64::new(0), slots: Mutex::new(Vec::new()), run: Mutex::new(()), cache: Mutex::new(Vec::new()) }
    }

    /// Takes a place in line for `slot` (window label and panel); an older request of the same
    /// slot that still waits is overtaken.
    pub(crate) fn enter(&self, window: &str, slot: &str) -> PreviewTicket {
        let generation = self.next.fetch_add(1, Ordering::SeqCst) + 1;
        let slot: String = format!("{window}\u{1f}{slot}").chars().take(160).collect();
        let mut slots = self.slots.lock();
        match slots.iter_mut().find(|(s, _)| *s == slot) {
            Some(entry) => entry.1 = generation,
            None => {
                if slots.len() >= PREVIEW_SLOTS {
                    // Forget the caller that asked longest ago.
                    if let Some(oldest) = slots.iter().enumerate().min_by_key(|(_, (_, g))| *g).map(|(i, _)| i) {
                        slots.swap_remove(oldest);
                    }
                }
                slots.push((slot.clone(), generation));
            }
        }
        PreviewTicket { slot, generation }
    }

    /// Whether no newer request of the ticket's slot came in meanwhile.
    fn newest(&self, ticket: &PreviewTicket) -> bool {
        self.slots.lock().iter().find(|(s, _)| *s == ticket.slot).is_none_or(|(_, g)| *g == ticket.generation)
    }

    /// A cached preview for `key`. The guard is asked first: once protected content is locked
    /// (debug environment), no cached page is served and the cache is emptied; the request is
    /// typeset again, where the guard decides about each protected text (free texts still show).
    fn cached(&self, key: u64) -> Option<PdfPreview> {
        let mut cache = self.cache.lock();
        if guard::check_read_seen(ReadKind::Excerpt, &[]).is_err() {
            cache.clear();
            return None;
        }
        cache.retain(|(_, at, _)| at.elapsed() < PREVIEW_KEEP);
        cache.iter().find(|(k, _, _)| *k == key).map(|(_, _, p)| p.clone())
    }

    /// Runs `render` for the ticket unless a newer request of its slot overtook it while it waited
    /// (`None`) or the same request (`key`, see [`preview_key`]) was rendered recently.
    pub(crate) fn render(&self, ticket: &PreviewTicket, key: u64, render: impl FnOnce() -> Result<PdfPreview>) -> Result<Option<PdfPreview>> {
        let _run = self.run.lock();
        if !self.newest(ticket) {
            return Ok(None);
        }
        if let Some(p) = self.cached(key) {
            return Ok(Some(p));
        }
        let preview = render()?;
        let mut cache = self.cache.lock();
        if cache.len() >= PREVIEW_CACHED {
            cache.remove(0);
        }
        cache.push((key, Instant::now(), preview.clone()));
        Ok(Some(preview))
    }

    #[cfg(test)]
    pub(crate) fn cache_len(&self) -> usize {
        self.cache.lock().len()
    }
}

/// Key of a preview request: everything it is typeset from, and the generation of the content
/// store, so a reopened (updated) content set never serves an old preview. The request's debug
/// form is streamed into the hasher, never built as a string (a whole book would be megabytes).
pub(crate) fn preview_key(generation: u64, request: impl Debug) -> u64 {
    struct Hashing(DefaultHasher);
    impl std::fmt::Write for Hashing {
        fn write_str(&mut self, s: &str) -> std::fmt::Result {
            self.0.write(s.as_bytes());
            Ok(())
        }
    }
    let mut h = Hashing(DefaultHasher::new());
    let _ = std::fmt::Write::write_fmt(&mut h, format_args!("{generation}|{request:?}"));
    h.0.finish()
}

/// PDFs written for printing (`pdf_open`, `book_open_pdf`) and book files for the personal library
/// are kept this long in the cache folder: long enough for the viewer or the import, then removed,
/// so neither the disk use nor plain copies of exported text grow with every title.
pub const PRINT_CACHE_KEEP: Duration = Duration::from_secs(24 * 3600);

/// Cache folders (below the app cache dir) that hold such files.
pub const PRINT_CACHE_DIRS: [&str; 2] = ["pdf", "bookbuilder"];

/// Removes files in `dir` not modified within `keep` (missing folder: nothing to do).
pub fn prune_cache_dir(dir: &Path, keep: Duration) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let now = std::time::SystemTime::now();
    for entry in entries.flatten() {
        let Ok(meta) = entry.metadata() else { continue };
        let old = meta.modified().ok().and_then(|m| now.duration_since(m).ok()).is_some_and(|age| age >= keep);
        if meta.is_file() && old {
            if let Err(e) = std::fs::remove_file(entry.path()) {
                log::warn!("print cache: {} not removed: {e}", entry.path().display());
            }
        }
    }
}

/// Startup: clears what earlier runs left in the print caches.
pub fn prune_print_caches(app: &AppHandle) {
    let Ok(cache) = app.path().app_cache_dir() else { return };
    for dir in PRINT_CACHE_DIRS {
        prune_cache_dir(&cache.join(dir), PRINT_CACHE_KEEP);
    }
}

/// Previews of the PDF panel.
static PDF_PREVIEWS: PreviewQueue = PreviewQueue::new();

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PdfPreview {
    pub svg_pages: Vec<String>,
    pub page_count: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfSaved {
    pub path: String,
    pub page_count: usize,
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| ContentError::Other(e.to_string()))?
}

/// Preview: the first pages as SVG plus the total page count.
pub fn render_preview(store: &ContentStore, template: Template, data: &PdfData, options: &PdfOptions, max_pages: usize) -> Result<PdfPreview> {
    let doc = pdf::data::build(store, template, data, options, Mode::Preview)?;
    let document = pdf::typeset(template, &doc)?;
    Ok(PdfPreview { svg_pages: pdf::to_svgs(&document, max_pages), page_count: document.pages().len() })
}

/// A typeset export: the PDF bytes, the page count and the export charge, which the caller
/// commits right before writing the file ([`write_pdf`]).
pub struct RenderedPdf {
    pub bytes: Vec<u8>,
    pub page_count: usize,
    pub charge: PendingExport,
}

/// Export: texts as granted by the export guard, counted only once the file is written.
pub fn render_pdf(store: &ContentStore, template: Template, data: &PdfData, options: &PdfOptions) -> Result<RenderedPdf> {
    let (doc, charge) = pdf::data::build_pending(store, template, data, options, Mode::Export)?;
    let document = pdf::typeset(template, &doc)?;
    Ok(RenderedPdf { bytes: pdf::to_pdf(&document)?, page_count: document.pages().len(), charge })
}

/// Writes a typeset PDF: the export is counted once the file is open, before its bytes go in, so
/// a failed typesetting, a full disk or a refused name costs no export budget.
pub fn write_pdf(rendered: RenderedPdf, path: &Path, fresh: bool) -> Result<PdfSaved> {
    let RenderedPdf { bytes, page_count, charge } = rendered;
    crate::commands::approved::write_target(path, fresh, &bytes, || charge.commit().map_err(|e| e.to_string()))
        .map_err(ContentError::Other)?;
    Ok(PdfSaved { path: path.to_string_lossy().into_owned(), page_count })
}

/// Preview pages of the PDF panel. `slot` names the asking panel: only its newest request is
/// typeset (`None` for one overtaken while it waited), one preview at a time, and an unchanged
/// request comes from the cache ([`PreviewQueue`]).
#[tauri::command]
pub async fn pdf_render(
    state: State<'_, AppState>,
    webview: Webview,
    template: Template,
    data: PdfData,
    options: PdfOptions,
    max_pages: Option<usize>,
    slot: Option<String>,
) -> Result<Option<PdfPreview>> {
    let template = panel_template(template)?;
    let store: Arc<ContentStore> = state.store()?;
    let max = max_pages.unwrap_or(PREVIEW_PAGES).clamp(1, PREVIEW_PAGES);
    let ticket = PDF_PREVIEWS.enter(webview.label(), slot.as_deref().unwrap_or(""));
    blocking(move || {
        let key = preview_key(store.generation, (template, &data, &options, max));
        PDF_PREVIEWS.render(&ticket, key, || render_preview(&store, template, &data, &options, max))
    })
    .await
}

/// The book template belongs to the book builder (`commands::bookbuilder`), which reads the
/// book from user.db; the PDF panel commands never typeset it.
fn panel_template(template: Template) -> Result<Template> {
    if template == Template::Book {
        return Err(ContentError::Other("the book template is only typeset by the book builder".into()));
    }
    Ok(template)
}

/// Target file chosen in the save dialog: always a `.pdf` with an absolute path; `true` when the
/// extension was added (then the file must be new, `approved::write_target`).
fn target_path(path: PathBuf) -> Result<(PathBuf, bool)> {
    if !path.is_absolute() {
        return Err(ContentError::Other("Speicherort muss ein absoluter Pfad sein".into()));
    }
    Ok(crate::commands::approved::with_extension(path, "pdf"))
}

/// The file of a save ticket ([`crate::commands::approved::save_target`]); never a path from the UI.
fn ticket_target(ticket: &str) -> Result<(PathBuf, bool)> {
    let path = crate::commands::approved::SAVE_TICKETS.redeem(ticket, "pdf").ok_or_else(|| ContentError::Other("[save-ticket] choose the file again".into()))?;
    target_path(path)
}

/// Saves the PDF to the file of a save ticket. The document is typeset first and the ticket used
/// only then, so a failed typesetting neither costs export budget nor the chosen file.
#[tauri::command]
pub async fn pdf_save(state: State<'_, AppState>, template: Template, data: PdfData, options: PdfOptions, ticket: String) -> Result<PdfSaved> {
    let template = panel_template(template)?;
    let store = state.store()?;
    blocking(move || {
        let rendered = render_pdf(&store, template, &data, &options)?;
        let (target, fresh) = ticket_target(&ticket)?;
        write_pdf(rendered, &target, fresh)
    })
    .await
}

/// File name from the document title (letters, digits, spaces, dashes).
fn file_stem(title: Option<&str>, template: Template) -> String {
    let base = title.filter(|t| !t.trim().is_empty()).unwrap_or(template.label_key());
    let stem: String = base.chars().map(|c| if c.is_alphanumeric() || c == ' ' || c == '-' { c } else { '_' }).take(80).collect();
    stem.trim().to_string()
}

/// Writes the PDF to the app's cache folder and opens it in the system viewer (print from there).
#[tauri::command]
pub async fn pdf_open(app: AppHandle, state: State<'_, AppState>, template: Template, data: PdfData, options: PdfOptions) -> Result<PdfSaved> {
    let template = panel_template(template)?;
    let store = state.store()?;
    let dir = app.path().app_cache_dir().map_err(|e| ContentError::Other(e.to_string()))?.join("pdf");
    let name = format!("{}.pdf", file_stem(data.title.as_deref(), template));
    let saved = blocking(move || {
        std::fs::create_dir_all(&dir).map_err(|e| ContentError::Other(e.to_string()))?;
        prune_cache_dir(&dir, PRINT_CACHE_KEEP);
        let rendered = render_pdf(&store, template, &data, &options)?;
        write_pdf(rendered, &dir.join(name), false)
    })
    .await?;
    app.opener().open_path(saved.path.clone(), None::<&str>).map_err(|e| ContentError::Other(e.to_string()))?;
    Ok(saved)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Print copies older than the keep time are removed, newer ones and folders stay.
    #[test]
    fn the_print_cache_forgets_old_files() {
        let dir = std::env::temp_dir().join(format!("sozzini-print-cache-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        let old = dir.join("Alt.pdf");
        std::fs::write(&old, b"%PDF").unwrap();
        let day_ago = std::time::SystemTime::now() - PRINT_CACHE_KEEP - Duration::from_secs(60);
        std::fs::File::options().write(true).open(&old).unwrap().set_modified(day_ago).unwrap();
        std::fs::write(dir.join("Neu.pdf"), b"%PDF").unwrap();
        prune_cache_dir(&dir, PRINT_CACHE_KEEP);
        assert!(!old.exists());
        assert!(dir.join("Neu.pdf").exists());
        assert!(dir.join("sub").is_dir());
        prune_cache_dir(&dir.join("missing"), PRINT_CACHE_KEEP);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The key hashes the request's debug form as a stream: the same as hashing the whole string,
    /// without building it.
    #[test]
    fn preview_keys_stream_the_request() {
        let request = ("Röm 1-16", vec![1u32, 2, 3], Some("x".repeat(10_000)));
        let mut whole = DefaultHasher::new();
        whole.write(format!("7|{request:?}").as_bytes());
        assert_eq!(preview_key(7, &request), whole.finish());
    }

    #[test]
    fn target_paths() {
        assert!(target_path(PathBuf::from("relativ.pdf")).is_err());
        // An absolute path on this platform (`/tmp` is not absolute on Windows: it has no drive).
        let dir = std::env::temp_dir();
        let (p, fresh) = target_path(dir.join("Mappe")).unwrap();
        assert_eq!((p.as_path(), fresh), (dir.join("Mappe.pdf").as_path(), true), "an added extension needs a new file");
        assert_eq!(target_path(dir.join("a.PDF")).unwrap(), (dir.join("a.PDF"), false));
    }

    #[test]
    fn stems() {
        assert_eq!(file_stem(Some("Joh 3,16: Liebe"), Template::Handout), "Joh 3_16_ Liebe");
        assert_eq!(file_stem(None, Template::WordStudy), "wordStudy");
    }

    fn page(n: usize) -> Result<PdfPreview> {
        Ok(PdfPreview { svg_pages: vec!["<svg/>".into()], page_count: n })
    }

    /// Typing in one panel queues one preview after the other: a request overtaken while it waited
    /// is never typeset, and a request of another panel (or another window) is never cancelled.
    #[test]
    fn only_the_newest_request_of_a_panel_is_typeset() {
        let queue = PreviewQueue::new();
        let first = queue.enter("main", "pdf-1");
        let other_panel = queue.enter("main", "pdf-2");
        let other_window = queue.enter("win-2", "pdf-1");
        let second = queue.enter("main", "pdf-1");
        let mut typeset = 0;
        assert!(queue.render(&first, 1, || { typeset += 1; page(1) }).unwrap().is_none(), "overtaken");
        assert_eq!(queue.render(&second, 2, || { typeset += 1; page(2) }).unwrap().map(|p| p.page_count), Some(2));
        assert_eq!(queue.render(&other_panel, 3, || { typeset += 1; page(3) }).unwrap().map(|p| p.page_count), Some(3));
        assert_eq!(queue.render(&other_window, 4, || { typeset += 1; page(4) }).unwrap().map(|p| p.page_count), Some(4));
        assert_eq!(typeset, 3);
        // The same request again comes from the cache.
        let again = queue.enter("main", "pdf-1");
        assert_eq!(queue.render(&again, 2, || panic!("typeset again")).unwrap().map(|p| p.page_count), Some(2));
    }

    #[test]
    fn a_locked_guard_serves_no_cached_preview() {
        let queue = PreviewQueue::new();
        let t = queue.enter("main", "a");
        queue.render(&t, 7, || page(1)).unwrap();
        assert_eq!(queue.cache_len(), 1);
        crate::guard::block_for_test(vec!["DYLD_INSERT_LIBRARIES".into()]);
        let t = queue.enter("main", "a");
        let fresh = queue.render(&t, 7, || page(2)).unwrap().map(|p| p.page_count);
        assert_eq!(fresh, Some(2), "typeset again (the guard decides there), never the cached page");
        let t = queue.enter("main", "a");
        let err = queue.render(&t, 7, || Err(ContentError::Other("[guard-blocked] x".into()))).unwrap_err().to_string();
        assert!(err.contains("[guard-blocked]"), "{err}");
    }

    #[test]
    fn many_callers_stay_bounded() {
        let queue = PreviewQueue::new();
        let first = queue.enter("main", "p0");
        for i in 1..=PREVIEW_SLOTS * 2 {
            queue.enter("main", &format!("p{i}"));
        }
        assert!(queue.slots.lock().len() <= PREVIEW_SLOTS);
        // A forgotten caller is no longer overtaken by anyone.
        assert!(queue.render(&first, 1, || page(1)).unwrap().is_some());
    }

    #[test]
    fn preview_key_follows_request_and_content_generation() {
        let data = PdfData::default();
        assert_eq!(preview_key(4, (&data, 3)), preview_key(4, (&data, 3)));
        assert_ne!(preview_key(4, (&data, 3)), preview_key(5, (&data, 3)));
        assert_ne!(preview_key(4, (&data, 3)), preview_key(4, (&data, 4)));
    }

    /// The PDF panel cannot typeset a book, and a book sent over IPC is dropped.
    #[test]
    fn the_book_template_is_refused() {
        assert!(panel_template(Template::Book).is_err());
        assert_eq!(panel_template(Template::Handout).unwrap(), Template::Handout);
        let data: PdfData = serde_json::from_value(serde_json::json!({ "book": { "blocks": [{ "kind": "pageBreak" }] } })).unwrap();
        assert!(data.book.is_none());
    }
}
