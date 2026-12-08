// Verhindert ein zusätzliches Konsolenfenster unter Windows im Release.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // `--mcp`: headless MCP server over stdio for AI clients (no window, no event loop).
    if std::env::args().skip(1).any(|a| a == "--mcp") {
        std::process::exit(studio_lib::mcp::run_stdio());
    }
    studio_lib::run();
}
