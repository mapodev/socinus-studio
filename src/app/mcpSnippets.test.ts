import { describe, expect, it } from 'vitest';
import { mcpSnippets, shellQuote, splitAfterSeparators } from './mcpSnippets';

const MAC = '/Applications/Socinus Studio.app/Contents/MacOS/sozzini-studio';
const WIN = 'C:\\Program Files\\Socinus Studio\\sozzini-studio.exe';

describe('mcpSnippets', () => {
  it('builds the Claude Code command with a quoted path', () => {
    const cc = mcpSnippets(MAC).find((s) => s.id === 'claudeCode')!;
    expect(cc.text).toBe(`claude mcp add socinus-studio -- "${MAC}" --mcp`);
  });

  it('builds JSON for mcpServers clients and VS Code', () => {
    const [, json, vscode] = mcpSnippets(WIN);
    expect(JSON.parse(json!.text)).toEqual({ mcpServers: { 'socinus-studio': { command: WIN, args: ['--mcp'] } } });
    expect(JSON.parse(vscode!.text)).toEqual({ servers: { 'socinus-studio': { type: 'stdio', command: WIN, args: ['--mcp'] } } });
  });

  it('quotes POSIX and Windows paths', () => {
    expect(shellQuote('/a b/c')).toBe('"/a b/c"');
    expect(shellQuote('/a"b$c')).toBe('"/a\\"b\\$c"');
    expect(shellQuote(WIN)).toBe(`"${WIN}"`);
  });
});

describe('splitAfterSeparators', () => {
  it('cuts after each path separator and keeps the text', () => {
    const cmd = 'claude mcp add x -- "/Applications/Socinus Studio.app/Contents/MacOS/sozzini-studio" --mcp';
    const parts = splitAfterSeparators(cmd);
    expect(parts.join('')).toBe(cmd);
    expect(parts).toContain('Contents/');
    expect(splitAfterSeparators('C:\\Program Files\\Socinus')).toEqual(['C:\\', 'Program Files\\', 'Socinus']);
  });
});
