// @vitest-environment happy-dom
/** Settings → AI access: the acting switches ("Allow changes to my data", "Allow controlling the app"). */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { McpAccess, McpStatus } from '../ipc/api';

const state = vi.hoisted(() => ({
  status: { enabled: true, userData: false, binary: '/Applications/Socinus Studio.app/Contents/MacOS/sozzini-studio', serverName: 'socinus-studio', claudeDesktopConfig: null, claudeDesktopInstalled: false, sandboxed: false } as McpStatus,
  access: { allowWrite: false, allowControl: false } as McpAccess,
  calls: [] as string[],
}));

vi.mock('../ipc/api', async (orig) => ({
  ...(await orig<typeof import('../ipc/api')>()),
  inTauri: () => true,
  mcpApi: {
    status: async () => state.status,
    set: async (enabled: boolean, userData: boolean) => {
      state.calls.push(`set ${enabled} ${userData}`);
      state.status = { ...state.status, enabled, userData };
      return state.status;
    },
    access: async () => state.access,
    setAccess: async (write: boolean, control: boolean) => {
      state.calls.push(`access ${write} ${control}`);
      state.access = { allowWrite: write, allowControl: control };
      return state.access;
    },
    log: async () => [],
    clearLog: async () => undefined,
    installClaudeDesktop: async () => ({ path: '', backup: null, replaced: false }),
  },
}));
vi.mock('./undo/handlers/settings', () => ({ recordMcp: () => undefined, RUST_SETTINGS_CHANGED: 'rust-settings-changed' }));

const { McpSettings } = await import('./McpSettings');

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  state.status = { ...state.status, enabled: true, userData: false };
  state.access = { allowWrite: false, allowControl: false };
  state.calls = [];
});
afterEach(cleanup);

describe('McpSettings acting switches', () => {
  it('shows both switches off by default and turns each on separately', async () => {
    render(<McpSettings />);
    await flush();
    const write = screen.getByRole('switch', { name: 'Allow changes to my data' });
    const control = screen.getByRole('switch', { name: 'Allow controlling the app' });
    expect(write.getAttribute('aria-checked')).toBe('false');
    expect(control.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(write);
    await flush();
    expect(state.calls).toEqual(['access true false']);
    expect(screen.getByRole('switch', { name: 'Allow changes to my data' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('switch', { name: 'Allow controlling the app' }));
    await flush();
    expect(state.calls).toEqual(['access true false', 'access true true']);
  });

  it('switching AI access off also switches the acting permissions off', async () => {
    state.access = { allowWrite: true, allowControl: true };
    render(<McpSettings />);
    await flush();
    fireEvent.click(screen.getByRole('switch', { name: 'Allow AI access' }));
    await flush();
    expect(state.calls).toEqual(['set false false', 'access false false']);
    expect((screen.getByRole('switch', { name: 'Allow changes to my data' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('McpSettings in the App Sandbox (Mac App Store edition)', () => {
  it('offers no "Add to Claude Desktop" and explains the manual entry', async () => {
    state.status = { ...state.status, sandboxed: true, claudeDesktopConfig: null };
    render(<McpSettings />);
    await flush();
    expect(screen.queryByRole('button', { name: 'Add to Claude Desktop' })).toBeNull();
    expect(screen.getByText(/may not change other apps’ settings/)).toBeTruthy();
    state.status = { ...state.status, sandboxed: false };
  });

  it('keeps the button outside the sandbox', async () => {
    render(<McpSettings />);
    await flush();
    expect(screen.getByRole('button', { name: 'Add to Claude Desktop' })).toBeTruthy();
  });
});
