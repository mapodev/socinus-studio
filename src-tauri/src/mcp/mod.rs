//! MCP server (Model Context Protocol): `sozzini-studio --mcp` serves the tools in [`tools`] over
//! stdio, without a window or the Tauri event loop, so AI clients (Claude Desktop, Claude Code,
//! Cursor, VS Code …) can read Bibles, lexicon and — bounded by the guard — the works, and, with
//! the user's extra switches, change the user's own data, export PDFs and open things in the
//! running app ([`write`], [`bridge`]).
//!
//! Protocol handling (JSON-RPC 2.0, `initialize` with version negotiation, `tools/*`,
//! `resources/*`, error codes) comes from `rmcp`, the official Rust SDK. Content is opened like the
//! app does (resource directory of the installed bundle or `SOZZINI_CONTENT_DIR`), the guard state is
//! shared with the app through `guard.state` in the app data directory, and nothing works until
//! the user enables AI access in Settings (`mcp.json`).

pub mod app;
pub mod bridge;
pub mod refs;
pub mod settings;
pub mod study;
pub mod tools;
pub mod write;

use std::path::PathBuf;
use std::sync::{Arc, OnceLock};

use rmcp::model::{
    CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, Implementation, ListResourcesResult, ListToolsResult,
    PaginatedRequestParams, ReadResourceRequestParams, ReadResourceResponse, ReadResourceResult, Resource, ResourceContents,
    ServerCapabilities, ServerConfig, Tool, ToolAnnotations,
};
use rmcp::service::RequestContext;
use rmcp::{ErrorData as McpError, RoleServer, ServerHandler, ServiceExt};
use serde_json::Value;

use crate::commands::{bible, library};
use crate::content::{self, ContentStore};

/// What the tools need: the opened content (or why it is missing) and the app data directory.
pub struct Context {
    pub store: Option<Arc<ContentStore>>,
    pub content_error: String,
    pub data_dir: Option<PathBuf>,
    /// The user's home folder: `export_pdf` writes only inside it.
    pub home: Option<PathBuf>,
    /// Folder of the default export folder (`<documents>/Socinus Studio`).
    pub documents: Option<PathBuf>,
    works: OnceLock<Vec<library::WorkInfo>>,
    versions: OnceLock<Vec<bible::VersionInfo>>,
}

impl Context {
    pub fn new(store: Option<Arc<ContentStore>>, content_error: String, data_dir: Option<PathBuf>) -> Context {
        Context { store, content_error, data_dir, home: dirs::home_dir(), documents: dirs::document_dir(), works: OnceLock::new(), versions: OnceLock::new() }
    }

    /// Another home folder (tests): exports go to `<home>/Documents/Socinus Studio`.
    pub fn with_home(mut self, home: PathBuf) -> Context {
        self.documents = Some(home.join("Documents"));
        self.home = Some(home);
        self
    }

    /// Opens content and guard like the app's `setup` does.
    pub fn headless() -> Context {
        let data_dir = settings::app_data_dir();
        if let Some(dir) = &data_dir {
            crate::guard::init(dir);
        }
        let (store, error) = match content::locate_content_dir(installed_resource_dir()) {
            Some(dir) => match ContentStore::open(&dir) {
                Ok(s) => {
                    let s = Arc::new(s);
                    crate::guard::attach_content(s.clone());
                    (Some(s), String::new())
                }
                Err(e) => (None, e.to_string()),
            },
            None => (None, "content package not found".to_string()),
        };
        Context::new(store, error, data_dir)
    }

    /// Switches from Settings, read on every call so changes apply without restarting the client.
    pub fn settings(&self) -> settings::McpSettings {
        self.data_dir.as_deref().map(settings::load).unwrap_or_default()
    }

    /// The acting switches ("Allow changes to my data", "Allow controlling the app"), read on every call.
    pub fn access(&self) -> settings::McpAccess {
        self.data_dir.as_deref().map(settings::load_access).unwrap_or_default()
    }

    pub fn works(&self, store: &ContentStore) -> Result<&[library::WorkInfo], tools::ToolError> {
        if let Some(w) = self.works.get() {
            return Ok(w);
        }
        let list = library::list_works_in(store)?;
        Ok(self.works.get_or_init(|| list))
    }

    pub fn work(&self, store: &ContentStore, id: i64) -> Option<library::WorkInfo> {
        self.works(store).ok()?.iter().find(|w| w.id == id).cloned()
    }

    pub fn versions(&self, store: &ContentStore) -> Result<&[bible::VersionInfo], tools::ToolError> {
        if let Some(v) = self.versions.get() {
            return Ok(v);
        }
        let list = bible::versions_in(store)?;
        Ok(self.versions.get_or_init(|| list))
    }
}

/// Resource directory of the installed bundle, as Tauri computes it (`tauri_utils::platform::resource_dir`).
pub(crate) fn installed_resource_dir() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    // Resolve symlinks in the launch path (e.g. /var → /private/var), which Tauri's own lookup misses.
    let exe = exe.canonicalize().unwrap_or(exe);
    let dir = exe.parent()?.to_path_buf();
    if cfg!(target_os = "windows") {
        return Some(dir);
    }
    if cfg!(target_os = "macos") {
        return dir.join("../Resources").canonicalize().ok().or(Some(dir));
    }
    let product = serde_json::from_str::<Value>(include_str!("../../tauri.conf.json")).ok()?.get("productName")?.as_str()?.to_string();
    if let Ok(p) = dir.join(format!("../lib/{product}")).canonicalize() {
        return Some(p);
    }
    if let Ok(appdir) = std::env::var("APPDIR") {
        return Some(PathBuf::from(format!("{appdir}/usr/lib/{product}")));
    }
    Some(PathBuf::from(format!("/usr/lib/{product}")))
}

// ---------------------------------------------------------------------------------------------
// Server

const INSTRUCTIONS: &str = "Socinus Studio: Bible editions, Hebrew/Greek lexicon and the Socinian works (Sozzini, Crell, Schlichting, Racovian Catechism …). \
Bible references may be written in German, English or Polish (\"Joh 3,16\", \"John 3:16\", \"J 3,16\"). \
Work text is protected: tools return short excerpts with exact citations, get_quote returns at most 1,200 characters per call, and all of it is rate-limited. \
Always quote with the citation given (author, work, section, block; edition for Bible text) and never present excerpts as complete works. \
If the user allowed it in Settings, tools can also change the user's own data (highlight_verses, add_note, create_note_document, add_bookmark, create_verse_list, create_study, create_sermon, create_slide_deck, add_memory_verse, review_memory_verse, add_prayer_item, set_reading_plan_day, create_topic_path, create_quiz_draft, create_cross_reference, create_chain, mark_chapters_read …) \
and read the user's study data (verse_list, topic_paths, sermon_outline, preaching_log, quizzes, own_cross_references, reading_progress, saved_searches …), \
export PDFs (export_pdf) and show things in the running app (open_in_app). Every change is undoable in the app; call my_lists or list_highlight_colors for ids and colours first. \
A tool that answers that a switch is off names the switch: tell the user, do not retry.";

pub struct Server {
    ctx: Arc<Context>,
}

impl Server {
    pub fn new(ctx: Arc<Context>) -> Server {
        Server { ctx }
    }

    fn tool_list() -> Vec<Tool> {
        tools::definitions()
            .into_iter()
            .map(|d| {
                let schema = match d.schema {
                    Value::Object(m) => m,
                    _ => serde_json::Map::new(),
                };
                let (read_only, destructive, idempotent) = write::annotations(d.name);
                Tool::new(d.name, d.description, Arc::new(schema))
                    .with_annotations(ToolAnnotations::new().read_only(read_only).destructive(destructive).idempotent(idempotent).open_world(false))
            })
            .collect()
    }
}

/// Small catalogues offered as resources (metadata only).
const RESOURCES: [(&str, &str, &str); 4] = [
    ("socinusstudio://catalogue/editions", "editions", "Bible editions (code, title, licence, protection)"),
    ("socinusstudio://catalogue/works", "works", "Catalogue of the works (id, slug, language, title, author, year)"),
    ("socinusstudio://catalogue/authors", "authors", "Authors of the works"),
    ("socinusstudio://catalogue/dossiers", "dossiers", "Dispute dossiers (contested passages)"),
];

fn log_call(ctx: &Context, tool: &str, args: &serde_json::Map<String, Value>, result: &Result<String, tools::ToolError>, client: Option<String>) {
    let Some(dir) = &ctx.data_dir else { return };
    let args = settings::LogEntry {
        ts: crate::user::now_ms(),
        tool: tool.to_string(),
        args: crate::commands::share::cut_text(&Value::Object(args.clone()).to_string(), 200),
        ok: result.is_ok(),
        chars: result.as_ref().map(|t| t.chars().count()).unwrap_or(0),
        error: result.as_ref().err().map(|e| e.0.clone()),
        client,
    };
    settings::append_log(dir, &args);
}

impl ServerHandler for Server {
    fn get_info(&self) -> ServerConfig {
        let mut info = Implementation::new("socinus-studio", env!("CARGO_PKG_VERSION"));
        info.title = Some("Socinus Studio".into());
        ServerConfig::new(ServerCapabilities::builder().enable_tools().enable_resources().build()).with_server_info(info).with_instructions(INSTRUCTIONS)
    }

    async fn list_tools(&self, _request: Option<PaginatedRequestParams>, _context: RequestContext<RoleServer>) -> Result<ListToolsResult, McpError> {
        Ok(ListToolsResult::with_all_items(Server::tool_list()))
    }

    fn get_tool(&self, name: &str) -> Option<Tool> {
        Server::tool_list().into_iter().find(|t| t.name == name)
    }

    async fn call_tool(&self, request: CallToolRequestParams, context: RequestContext<RoleServer>) -> Result<CallToolResponse, McpError> {
        let name = request.name.to_string();
        if !tools::definitions().iter().any(|d| d.name == name) {
            return Err(McpError::invalid_params(format!("unknown tool {name}"), None));
        }
        let args = request.arguments.unwrap_or_default();
        let client = context.peer.peer_info().map(|p| p.client_info.name.clone());
        let ctx = self.ctx.clone();
        let result = tokio::task::spawn_blocking(move || {
            let r = tools::call(&ctx, &name, &args);
            log_call(&ctx, &name, &args, &r, client);
            r
        })
        .await
        .map_err(|e| McpError::internal_error(e.to_string(), None))?;
        Ok(match result {
            Ok(text) => CallToolResult::success(vec![ContentBlock::text(text)]),
            Err(e) => CallToolResult::error(vec![ContentBlock::text(e.0)]),
        }
        .into())
    }

    async fn list_resources(&self, _request: Option<PaginatedRequestParams>, _context: RequestContext<RoleServer>) -> Result<ListResourcesResult, McpError> {
        Ok(ListResourcesResult::with_all_items(
            RESOURCES.iter().map(|(uri, name, desc)| Resource::new(*uri, *name).with_description(*desc).with_mime_type("application/json")).collect(),
        ))
    }

    async fn read_resource(&self, request: ReadResourceRequestParams, _context: RequestContext<RoleServer>) -> Result<ReadResourceResponse, McpError> {
        let tool = match RESOURCES.iter().find(|(uri, ..)| *uri == request.uri) {
            Some((_, name, _)) => match *name {
                "editions" => "list_editions",
                "works" => "list_works",
                "authors" => "list_authors",
                _ => "dispute_dossier",
            },
            None => return Err(McpError::resource_not_found(format!("unknown resource {}", request.uri), None)),
        };
        let ctx = self.ctx.clone();
        let uri = request.uri.clone();
        let mut args = serde_json::Map::new();
        if tool == "list_works" {
            args.insert("limit".into(), Value::from(400));
        }
        let result = tokio::task::spawn_blocking(move || tools::call(&ctx, tool, &args)).await.map_err(|e| McpError::internal_error(e.to_string(), None))?;
        match result {
            Ok(text) => Ok(ReadResourceResult::new(vec![ResourceContents::text(text, uri).with_mime_type("application/json")]).into()),
            Err(e) => Err(McpError::invalid_request(e.0, None)),
        }
    }
}

/// Serves MCP over any byte stream pair until the client closes it.
pub async fn serve<R, W>(ctx: Arc<Context>, reader: R, writer: W) -> Result<(), String>
where
    R: tokio::io::AsyncRead + Send + Unpin + 'static,
    W: tokio::io::AsyncWrite + Send + Unpin + 'static,
{
    let running = Server::new(ctx).serve((reader, writer)).await.map_err(|e| e.to_string())?;
    running.waiting().await.map_err(|e| e.to_string())?;
    Ok(())
}

/// Entry point of `sozzini-studio --mcp`: serves stdin/stdout; returns the process exit code.
pub fn run_stdio() -> i32 {
    let runtime = match tokio::runtime::Builder::new_multi_thread().enable_all().build() {
        Ok(r) => r,
        Err(e) => {
            eprintln!("socinus-studio --mcp: {e}");
            return 1;
        }
    };
    let ctx = Arc::new(Context::headless());
    if ctx.store.is_none() {
        eprintln!("socinus-studio --mcp: {}", ctx.content_error);
    }
    let result = runtime.block_on(async move {
        let (stdin, stdout) = rmcp::transport::stdio();
        serve(ctx, stdin, stdout).await
    });
    // A blocking stdin read may still be pending; do not wait for it.
    runtime.shutdown_background();
    match result {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("socinus-studio --mcp: {e}");
            1
        }
    }
}

#[cfg(test)]
mod tests;
