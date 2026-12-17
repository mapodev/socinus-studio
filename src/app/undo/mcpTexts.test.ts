import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const { entryLabel } = await import('./index');
import type { UndoEntry } from '../../ipc/undo';

/** Every undo label key the MCP server writes (`src-tauri/src/mcp/write.rs`, `study.rs`). */
const rust = ['write.rs', 'study.rs'].map((f) => readFileSync(new URL(`../../../src-tauri/src/mcp/${f}`, import.meta.url), 'utf8')).join('\n');
const keys = [...new Set([...rust.matchAll(/"(undo\.mcp\.[a-z-]+)"/g)].map((m) => m[1] ?? ''))].sort();

const entry = (labelKey: string): UndoEntry => ({
  id: 1,
  scope: 'data',
  kind: 'db',
  labelKey,
  labelArgs: { origin: 'mcp', title: 'Grace', name: 'Promises', n: 3, day: 2, anchor: { type: 'bible', canonFrom: 43003016, canonTo: 43003016 } },
  state: 'done',
  changes: 1,
  createdAt: 0,
  updatedAt: 0,
});

describe('undo labels of AI (MCP) changes', () => {
  it('finds the keys of the server', () => {
    expect(keys.length).toBeGreaterThan(25);
    expect(keys).toContain('undo.mcp.reading-mark');
  });

  it('names every change in all three languages, marked as coming from the AI', () => {
    for (const key of keys) {
      expect(entryLabel(entry(key), 'de'), key).toMatch(/^KI \(MCP\): \S/);
      expect(entryLabel(entry(key), 'en'), key).toMatch(/^AI \(MCP\): \S/);
      expect(entryLabel(entry(key), 'pl'), key).toMatch(/^AI \(MCP\): \S/);
      for (const lang of ['de', 'en', 'pl'] as const) expect(entryLabel(entry(key), lang), `${key} ${lang}`).not.toMatch(/[{}]/);
    }
  });
});
