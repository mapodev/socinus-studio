//! PDF commands: live preview (SVG pages), saving and opening in the system viewer for printing.
//!
//! The UI passes only references (see `pdf::data::PdfData`); texts are fetched and checked by the
//! export guard in Rust. Typesetting runs on a blocking worker thread, never on the UI thread.

use std::path::PathBuf;
use std::sync::Arc;

use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_opener::OpenerExt;

use crate::content::{ContentError, ContentStore, Result};
use crate::pdf::{self, data::PdfData, Mode, PdfOptions, Template};
use crate::AppState;

/// Pages rendered for the preview at most.
const PREVIEW_PAGES: usize = 12;

#[derive(Serialize, Clone)]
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

fn typeset(store: &ContentStore, template: Template, data: &PdfData, options: &PdfOptions, mode: Mode) -> Result<typst_layout::PagedDocument> {
    let doc = pdf::data::build(store, template, data, options, mode)?;
    pdf::typeset(template, &doc)
}

/// Preview: the first pages as SVG plus the total page count.
pub fn render_preview(store: &ContentStore, template: Template, data: &PdfData, options: &PdfOptions, max_pages: usize) -> Result<PdfPreview> {
    let document = typeset(store, template, data, options, Mode::Preview)?;
    Ok(PdfPreview { svg_pages: pdf::to_svgs(&document, max_pages), page_count: document.pages().len() })
}

/// Export: PDF bytes and page count (texts as granted by the export guard).
pub fn render_pdf(store: &ContentStore, template: Template, data: &PdfData, options: &PdfOptions) -> Result<(Vec<u8>, usize)> {
    let document = typeset(store, template, data, options, Mode::Export)?;
    Ok((pdf::to_pdf(&document)?, document.pages().len()))
}

#[tauri::command]
pub async fn pdf_render(
    state: State<'_, AppState>,
    template: Template,
    data: PdfData,
    options: PdfOptions,
    max_pages: Option<usize>,
) -> Result<PdfPreview> {
    let template = panel_template(template)?;
    let store: Arc<ContentStore> = state.store()?;
    let max = max_pages.unwrap_or(PREVIEW_PAGES).clamp(1, PREVIEW_PAGES);
    blocking(move || render_preview(&store, template, &data, &options, max)).await
}

/// The book template belongs to the book builder (`commands::bookbuilder`), which reads the
/// book from user.db; the PDF panel commands never typeset it.
fn panel_template(template: Template) -> Result<Template> {
    if template == Template::Book {
        return Err(ContentError::Other("the book template is only typeset by the book builder".into()));
    }
    Ok(template)
}

/// Target file chosen in the save dialog; always a `.pdf` with an absolute path.
fn target_path(path: &str) -> Result<PathBuf> {
    let mut p = PathBuf::from(path);
    if !p.is_absolute() {
        return Err(ContentError::Other("Speicherort muss ein absoluter Pfad sein".into()));
    }
    if p.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case("pdf")) != Some(true) {
        p.set_extension("pdf");
    }
    Ok(p)
}

/// The file of a save ticket ([`crate::commands::approved::save_target`]); never a path from the UI.
fn ticket_target(ticket: &str) -> Result<PathBuf> {
    let path = crate::commands::approved::SAVE_TICKETS.redeem(ticket, "pdf").ok_or_else(|| ContentError::Other("[save-ticket] choose the file again".into()))?;
    target_path(&path.to_string_lossy())
}

#[tauri::command]
pub async fn pdf_save(state: State<'_, AppState>, template: Template, data: PdfData, options: PdfOptions, ticket: String) -> Result<PdfSaved> {
    let template = panel_template(template)?;
    let store = state.store()?;
    let target = ticket_target(&ticket)?;
    blocking(move || {
        let (bytes, page_count) = render_pdf(&store, template, &data, &options)?;
        std::fs::write(&target, bytes).map_err(|e| ContentError::Other(format!("PDF nicht gespeichert: {e}")))?;
        Ok(PdfSaved { path: target.to_string_lossy().into_owned(), page_count })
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
        let (bytes, page_count) = render_pdf(&store, template, &data, &options)?;
        let target = dir.join(name);
        std::fs::write(&target, bytes).map_err(|e| ContentError::Other(format!("PDF nicht gespeichert: {e}")))?;
        Ok(PdfSaved { path: target.to_string_lossy().into_owned(), page_count })
    })
    .await?;
    app.opener().open_path(saved.path.clone(), None::<&str>).map_err(|e| ContentError::Other(e.to_string()))?;
    Ok(saved)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn target_paths() {
        assert!(target_path("relativ.pdf").is_err());
        let p = target_path("/tmp/Mappe").unwrap();
        assert_eq!(p, Path::new("/tmp/Mappe.pdf"));
        assert_eq!(target_path("/tmp/a.PDF").unwrap(), Path::new("/tmp/a.PDF"));
    }

    #[test]
    fn stems() {
        assert_eq!(file_stem(Some("Joh 3,16: Liebe"), Template::Handout), "Joh 3_16_ Liebe");
        assert_eq!(file_stem(None, Template::WordStudy), "wordStudy");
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
