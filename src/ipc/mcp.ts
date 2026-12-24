/**
 * Settings → AI access (`commands/mcp.rs`). Part of the IPC layer; `api.ts` re-exports everything.
 */
import { invoke } from './invoke';

/** Settings → AI access (MCP); the server runs as `<binary> --mcp` in its own process. */
export interface McpStatus {
  enabled: boolean;
  userData: boolean;
  /** Absolute path of the program; MCP clients start it with `--mcp`. */
  binary: string;
  serverName: string;
  claudeDesktopConfig: string | null;
  claudeDesktopInstalled: boolean;
  /** App Sandbox (Mac App Store edition): Claude Desktop is set up by hand with the JSON snippet. */
  sandboxed: boolean;
}

export interface McpLogEntry {
  ts: number;
  tool: string;
  args: string;
  ok: boolean;
  chars: number;
  error?: string;
  client?: string;
}

export interface McpInstallResult {
  path: string;
  backup: string | null;
  replaced: boolean;
}

/** The acting switches of Settings → AI access (`mcp.json`, both off by default). */
export interface McpAccess {
  /** "Allow changes to my data": the write tools (highlights, notes, documents, lists …). */
  allowWrite: boolean;
  /** "Allow controlling the app": `open_in_app` and `export_pdf`. */
  allowControl: boolean;
}

export const mcpApi = {
  status: () => invoke<McpStatus>('mcp_status'),
  set: (enabled: boolean, userData: boolean) => invoke<McpStatus>('mcp_set', { enabled, userData }),
  access: () => invoke<McpAccess>('mcp_access'),
  setAccess: (write: boolean, control: boolean) => invoke<McpAccess>('mcp_set_access', { write, control }),
  log: (limit?: number) => invoke<McpLogEntry[]>('mcp_log', { limit }),
  clearLog: () => invoke<void>('mcp_clear_log'),
  /** Adds or replaces the `socinus-studio` entry in Claude Desktop's configuration (backup first). */
  installClaudeDesktop: () => invoke<McpInstallResult>('mcp_install_claude_desktop'),
};
