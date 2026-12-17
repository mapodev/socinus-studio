//! Book builder commands (V030-PLAN F17, `user::bookbuilder`, `pdf::data::book`). Every
//! user-initiated mutation is one undoable action (`commands::undo::undoable`, area `books`);
//! label args carry only the user's own titles and counts. Files written (PDF, Markdown) are
//! `info` entries in the undo history.
//!
//! The UI sends only references; Rust reads the book from user.db, fetches the texts and passes
//! them through the export guard while typesetting (same path as the PDF panel).

use std::path::PathBuf;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State, Webview};
use tauri_plugin_opener::OpenerExt;

use crate::commands::pdf::{preview_key, render_pdf, render_preview, write_pdf, PdfPreview, PdfSaved, PreviewQueue, RenderedPdf};
use crate::commands::undo::{undoable, UNDO_CHANGED_EVENT};
use crate::content::ContentStore;
use crate::pdf::data::book::{self, BookData};
use crate::pdf::data::PdfData;
use crate::pdf::{self, Lang, Mode, Paper, PdfOptions, Template};
use crate::user::bookbuilder::{self as model, BlockData, BookBlock, BookProject, ProjectInput};
use crate::user::undo::{self, Act};
use crate::user::{Result, UserError, UserStore};
use crate::AppState;

const AREA: &str = "books";
/// Pages of the on-screen preview at most.
const PREVIEW_PAGES: usize = 12;

/// Previews of the book builder: per panel only the newest request is typeset, one at a time,
/// unchanged book states from the cache.
static BOOK_PREVIEWS: PreviewQueue = PreviewQueue::new();

/// Label arg: the book's title (the user's own text), shortened.
fn short(s: &str) -> String {
    let s = s.trim();
    if s.chars().count() <= 60 {
        s.to_string()
    } else {
        format!("{}…", s.chars().take(59).collect::<String>())
    }
}

fn title_of(store: &UserStore, id: i64) -> Result<String> {
    store.with(|c| model::get_project(c, id)).map(|p| short(&p.settings.title))
}

// ---- projects and blocks ------------------------------------------------------------------------

#[tauri::command]
pub fn book_projects(store: State<'_, UserStore>) -> Result<Vec<BookProject>> {
    store.with(|c| model::projects(c))
}

#[tauri::command]
pub fn book_project_create(app: AppHandle, store: State<'_, UserStore>, input: ProjectInput) -> Result<BookProject> {
    let act = Act::new("undo.book.create").arg("title", short(&input.title));
    undoable(&app, &store, AREA, act, |tx| model::create_project(tx, input))
}

/// Settings of a book; quick successive edits (typing the title) become one undo entry.
#[tauri::command]
pub fn book_project_update(app: AppHandle, store: State<'_, UserStore>, id: i64, input: ProjectInput) -> Result<BookProject> {
    let act = Act::new("undo.book.edit").arg("title", short(&input.title)).coalesce(format!("book:{id}"));
    undoable(&app, &store, AREA, act, |tx| model::update_project(tx, id, input))
}

#[tauri::command]
pub fn book_project_delete(app: AppHandle, store: State<'_, UserStore>, id: i64) -> Result<()> {
    let act = Act::new("undo.book.delete").arg("title", title_of(&store, id)?);
    undoable(&app, &store, AREA, act, |tx| model::delete_project(tx, id))
}

#[tauri::command]
pub fn book_blocks(store: State<'_, UserStore>, project_id: i64) -> Result<Vec<BookBlock>> {
    store.with(|c| model::blocks(c, project_id))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Added {
    pub project: BookProject,
    pub blocks: Vec<BookBlock>,
}

/// Adds blocks at index `at` (end without) to a book — or, without `project_id`, to a new book
/// titled `new_title`; both in one undo entry ("Add to book…" from the reader, verse lists, search).
#[tauri::command]
pub fn book_blocks_add(
    app: AppHandle,
    store: State<'_, UserStore>,
    project_id: Option<i64>,
    new_title: Option<String>,
    at: Option<usize>,
    blocks: Vec<BlockData>,
) -> Result<Added> {
    let title = match (project_id, &new_title) {
        (Some(id), _) => title_of(&store, id)?,
        (None, Some(t)) => short(t),
        (None, None) => return Err(UserError::Invalid("no book chosen".into())),
    };
    let act = Act::new("undo.book.add-blocks").arg("title", title).arg("count", blocks.len());
    undoable(&app, &store, AREA, act, |tx| {
        let id = match project_id {
            Some(id) => id,
            None => model::create_project(tx, ProjectInput { title: new_title.unwrap_or_default(), ..ProjectInput::default() })?.id,
        };
        let blocks = model::add_blocks(tx, id, at, blocks)?;
        Ok(Added { project: model::get_project(tx, id)?, blocks })
    })
}

/// New content of a block; typing in one block within a short time becomes one undo entry.
#[tauri::command]
pub fn book_block_update(app: AppHandle, store: State<'_, UserStore>, id: i64, data: BlockData, base: Option<BlockData>) -> Result<BookBlock> {
    let project = store.with(|c| model::get_block(c, id))?.project_id;
    let act = Act::new("undo.book.edit-block").arg("title", title_of(&store, project)?).coalesce(format!("book-block:{id}"));
    undoable(&app, &store, AREA, act, |tx| model::update_block_from(tx, id, data, base))
}

#[tauri::command]
pub fn book_block_delete(app: AppHandle, store: State<'_, UserStore>, id: i64) -> Result<()> {
    let project = store.with(|c| model::get_block(c, id))?.project_id;
    let act = Act::new("undo.book.delete-block").arg("title", title_of(&store, project)?);
    undoable(&app, &store, AREA, act, |tx| model::delete_block(tx, id))
}

#[tauri::command]
pub fn book_blocks_reorder(app: AppHandle, store: State<'_, UserStore>, project_id: i64, ids: Vec<i64>) -> Result<()> {
    // Moving a block step by step with the keyboard is one undo entry per book.
    let act = Act::new("undo.book.move-block").arg("title", title_of(&store, project_id)?).coalesce(format!("book-move:{project_id}"));
    undoable(&app, &store, AREA, act, |tx| model::reorder_blocks(tx, project_id, &ids))
}

// ---- typesetting --------------------------------------------------------------------------------

fn lang_of(code: &str) -> Lang {
    match code {
        "en" => Lang::En,
        "pl" => Lang::Pl,
        _ => Lang::De,
    }
}

/// The typesetting request of a book: references only (`free_only`: protected texts stay
/// references, for copies that leave the guard's reach).
pub fn request(p: &BookProject, blocks: Vec<BookBlock>, free_only: bool) -> (PdfData, PdfOptions) {
    let s = &p.settings;
    let (_, _, margin, size) = book::page_metrics(&s.page_size);
    let data = PdfData {
        title: Some(s.title.clone()),
        subtitle: Some(s.subtitle.clone()).filter(|t| !t.trim().is_empty()),
        book: Some(BookData {
            author: s.author.clone(),
            page_size: s.page_size.clone(),
            font: s.font.clone(),
            cover: s.cover,
            blocks: blocks.into_iter().map(|b| b.data).collect(),
            free_only,
        }),
        ..PdfData::default()
    };
    let options = PdfOptions { paper: Paper::A4, margin_mm: margin, font_size: size, columns: 1, toc: s.toc, lang: lang_of(&s.lang) };
    (data, options)
}

fn load(store: &UserStore, id: i64, free_only: bool) -> Result<(BookProject, PdfData, PdfOptions)> {
    let (p, blocks) = store.with(|c| Ok((model::get_project(c, id)?, model::blocks(c, id)?)))?;
    let (data, options) = request(&p, blocks, free_only);
    Ok((p, data, options))
}

/// The typeset PDF of a book (texts as granted by the export guard, counted when it is written,
/// `commands::pdf::write_pdf`).
pub fn book_pdf(content: &ContentStore, data: &PdfData, options: &PdfOptions) -> Result<RenderedPdf> {
    Ok(render_pdf(content, Template::Book, data, options)?)
}

/// Markdown of a book (texts as granted by the export guard; the commands ask for `free_only`).
pub fn book_markdown(content: &ContentStore, data: &PdfData, options: &PdfOptions) -> Result<String> {
    let doc = pdf::data::build(content, Template::Book, data, options, Mode::Export)?;
    Ok(book::markdown(&doc))
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| UserError::Content(e.to_string()))?
}

/// The file of a save ticket for `ext` ([`crate::commands::approved::save_target`]); a path from the
/// UI is never written to.
fn ticket_target(ticket: &str, ext: &str) -> Result<(PathBuf, bool)> {
    let path = crate::commands::approved::SAVE_TICKETS.redeem(ticket, ext).ok_or_else(|| UserError::Invalid("[save-ticket] choose the file again".into()))?;
    target(&path.to_string_lossy(), ext)
}

/// Absolute target path with the given extension. The save dialog confirmed overwriting the chosen
/// file only; when the extension has to change, an existing file of the new name is not replaced
/// (`true`: the file must be new, written with `approved::write_target`).
fn target(path: &str, ext: &str) -> Result<(PathBuf, bool)> {
    let p = PathBuf::from(path);
    if !p.is_absolute() {
        return Err(UserError::Invalid("the target must be an absolute path".into()));
    }
    let (p, fresh) = crate::commands::approved::with_extension(p, ext);
    if fresh && p.exists() {
        return Err(UserError::Invalid(format!("[book-exists] {}", p.display())));
    }
    Ok((p, fresh))
}

/// File name from the book title (letters, digits, spaces, dashes).
fn file_stem(title: &str) -> String {
    let stem: String = title.chars().map(|c| if c.is_alphanumeric() || c == ' ' || c == '-' { c } else { '_' }).take(80).collect();
    let stem = stem.trim().to_string();
    if stem.is_empty() {
        "book".into()
    } else {
        stem
    }
}

/// History entry for a written file (never undone; guard counters are never refunded).
fn written(app: &AppHandle, store: &UserStore, title: &str, format: &str) {
    let act = Act::new("undo.book.export").arg("title", short(title)).arg("format", format);
    if let Err(e) = store.with(|c| undo::record_info(c, act)) {
        log::warn!("book export: history entry not recorded: {e}");
    }
    let _ = app.emit(UNDO_CHANGED_EVENT, ());
}

/// Preview pages of a book. `slot` names the asking panel: only its newest request is typeset
/// (`None` for one overtaken while it waited), so a book builder in another panel or window never
/// cancels this one; one preview runs at a time, and an unchanged book comes from the cache. The
/// book part of the typesetting fetches only what the first pages need (`pdf::data::book`).
///
/// The book is read from user.db on the blocking pool, like everything else here: background work
/// (sync merges, snapshots, imports) holds that connection for long stretches, and waiting for it
/// on an async worker stalled unrelated commands after every edit.
#[tauri::command]
pub async fn book_render(
    app: AppHandle,
    state: State<'_, AppState>,
    webview: Webview,
    project_id: i64,
    max_pages: Option<usize>,
    slot: Option<String>,
) -> Result<Option<PdfPreview>> {
    let ticket = BOOK_PREVIEWS.enter(webview.label(), slot.as_deref().unwrap_or(""));
    let content = state.store()?;
    let max = max_pages.unwrap_or(PREVIEW_PAGES).clamp(1, PREVIEW_PAGES);
    blocking(move || {
        let (_, data, options) = load(&app.state::<UserStore>(), project_id, false)?;
        let key = preview_key(content.generation, (&data, &options, max));
        Ok(BOOK_PREVIEWS.render(&ticket, key, || render_preview(&content, Template::Book, &data, &options, max))?)
    })
    .await
}

#[tauri::command]
pub async fn book_save_pdf(app: AppHandle, state: State<'_, AppState>, project_id: i64, ticket: String) -> Result<PdfSaved> {
    let content = state.store()?;
    blocking(move || {
        let store = app.state::<UserStore>();
        let (p, data, options) = load(&store, project_id, false)?;
        // Typeset first, then use the ticket: a failed typesetting costs neither budget nor the file.
        let rendered = book_pdf(&content, &data, &options)?;
        let (file, fresh) = ticket_target(&ticket, "pdf")?;
        let saved = write_pdf(rendered, &file, fresh)?;
        written(&app, &store, &p.settings.title, "pdf");
        Ok(saved)
    })
    .await
}

/// Writes the PDF to the cache folder and opens it in the system viewer (print from there).
#[tauri::command]
pub async fn book_open_pdf(app: AppHandle, state: State<'_, AppState>, project_id: i64) -> Result<PdfSaved> {
    let content = state.store()?;
    let dir = app.path().app_cache_dir().map_err(|e| UserError::Unavailable(e.to_string()))?.join("pdf");
    let viewer = app.clone();
    let saved = blocking(move || {
        let store = app.state::<UserStore>();
        let (p, data, options) = load(&store, project_id, false)?;
        std::fs::create_dir_all(&dir)?;
        crate::commands::pdf::prune_cache_dir(&dir, crate::commands::pdf::PRINT_CACHE_KEEP);
        let rendered = book_pdf(&content, &data, &options)?;
        let saved = write_pdf(rendered, &dir.join(format!("{}.pdf", file_stem(&p.settings.title))), false)?;
        written(&app, &store, &p.settings.title, "pdf");
        Ok(saved)
    })
    .await?;
    viewer.opener().open_path(saved.path.clone(), None::<&str>).map_err(|e| UserError::Unavailable(e.to_string()))?;
    Ok(saved)
}

/// Markdown file of a book: an editable text file, so only public-domain texts are written out;
/// protected texts (work quotes) stay references with work and section. Built first, then the
/// ticket is used: a failed build does not cost the chosen file.
#[tauri::command]
pub async fn book_save_markdown(app: AppHandle, state: State<'_, AppState>, project_id: i64, ticket: String) -> Result<String> {
    let content = state.store()?;
    blocking(move || {
        let store = app.state::<UserStore>();
        let (p, data, options) = load(&store, project_id, true)?;
        let markdown = book_markdown(&content, &data, &options)?;
        let (file, fresh) = ticket_target(&ticket, "md")?;
        crate::commands::approved::write_target(&file, fresh, markdown.as_bytes(), || Ok(())).map_err(UserError::Invalid)?;
        written(&app, &store, &p.settings.title, "md");
        Ok(file.to_string_lossy().into_owned())
    })
    .await
}

/// Markdown copy of a book for the personal library (F13 "My books"): protected texts (work quotes)
/// are left out as references, because a personal book is read without the guard.
/// Returns the path of the file in the cache folder; the UI hands it to the personal-books import.
#[tauri::command]
pub async fn book_library_file(app: AppHandle, state: State<'_, AppState>, project_id: i64) -> Result<String> {
    let content = state.store()?;
    let dir = app.path().app_cache_dir().map_err(|e| UserError::Unavailable(e.to_string()))?.join("bookbuilder");
    blocking(move || {
        let (p, data, options) = load(&app.state::<UserStore>(), project_id, true)?;
        let file = dir.join(format!("{}.md", file_stem(&p.settings.title)));
        std::fs::create_dir_all(&dir)?;
        crate::commands::pdf::prune_cache_dir(&dir, crate::commands::pdf::PRINT_CACHE_KEEP);
        let doc = pdf::data::build(&content, Template::Book, &data, &options, Mode::Export)?;
        std::fs::write(&file, book::markdown_sequential(&doc))?;
        // The UI hands this file to `books_create`, which reads approved paths only.
        crate::commands::approved::approve(std::slice::from_ref(&file));
        Ok(file.to_string_lossy().into_owned())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn targets_and_stems() {
        assert!(target("relativ.md", "md").is_err());
        // An absolute path on this platform (`/tmp` is not absolute on Windows: it has no drive).
        let dir = std::env::temp_dir();
        let path = |name: &str| dir.join(name).to_string_lossy().into_owned();
        assert_eq!(target(&path("Buch-nicht-da"), "pdf").unwrap(), (dir.join("Buch-nicht-da.pdf"), true));
        assert_eq!(target(&path("a.MD"), "md").unwrap(), (dir.join("a.MD"), false));
        assert_eq!(file_stem("Psalm 23: Der Hirte"), "Psalm 23_ Der Hirte");
        assert_eq!(file_stem("///"), "___");
        assert_eq!(file_stem("  "), "book");
    }

    #[test]
    fn requests_carry_references_and_settings() {
        let p = BookProject {
            id: 1,
            settings: ProjectInput { title: "T".into(), page_size: "6x9".into(), lang: "pl".into(), toc: false, ..ProjectInput::default() },
            block_count: 0,
            created_at: 0,
            updated_at: 0,
        };
        let (data, options) = request(&p, Vec::new(), true);
        let bk = data.book.unwrap();
        assert!(bk.free_only && bk.page_size == "6x9" && data.subtitle.is_none());
        assert_eq!((options.lang, options.toc, options.margin_mm), (Lang::Pl, false, 18.0));
    }
}
