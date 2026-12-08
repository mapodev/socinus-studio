/**
 * Copyable setup snippets for MCP clients (Settings → AI access). The server is this program
 * started with `--mcp` over stdio; every client needs only the absolute path of the binary.
 */

export const MCP_SERVER_NAME = 'socinus-studio';

export type SnippetId = 'claudeCode' | 'json' | 'vscode' | 'command';

export interface Snippet {
  id: SnippetId;
  text: string;
}

/** Quotes a path for a shell: double quotes; on POSIX also escapes `" \ $ \``. Windows paths stay as they are. */
export function shellQuote(path: string): string {
  if (/^[A-Za-z]:\\/.test(path) || path.startsWith('\\\\')) return `"${path}"`;
  return `"${path.replace(/(["\\$`])/g, '\\$1')}"`;
}

/** Snippets for Claude Code, JSON-configured clients (Claude Desktop, Cursor, Windsurf …), VS Code and any other client. */
export function mcpSnippets(binary: string, name = MCP_SERVER_NAME): Snippet[] {
  const entry = { command: binary, args: ['--mcp'] };
  return [
    { id: 'claudeCode', text: `claude mcp add ${name} -- ${shellQuote(binary)} --mcp` },
    { id: 'json', text: JSON.stringify({ mcpServers: { [name]: entry } }, null, 2) },
    { id: 'vscode', text: JSON.stringify({ servers: { [name]: { type: 'stdio', ...entry } } }, null, 2) },
    { id: 'command', text: `${shellQuote(binary)} --mcp` },
  ];
}

/** Pieces of a snippet that end at a path separator ("/" or "\\"); joined, they give the text back. */
export function splitAfterSeparators(text: string): string[] {
  return text.split(/(?<=[/\\])/);
}
