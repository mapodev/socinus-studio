// Verhindert ein zusätzliches Konsolenfenster unter Windows im Release.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // `--pdf-text <mode> <first page> <path>`: the PDF text reader in its own process (ADR 0008).
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) == Some(studio_lib::modules::readers::pdf::child::ARG) {
        std::process::exit(studio_lib::modules::readers::pdf::child::main(&args[2..]));
    }
    // `--mcp`: headless MCP server over stdio for AI clients (no window, no event loop).
    if std::env::args().skip(1).any(|a| a == "--mcp") {
        std::process::exit(studio_lib::mcp::run_stdio());
    }
    studio_lib::run();
}
