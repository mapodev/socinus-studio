import { afterEach, describe, expect, it, vi } from 'vitest';

const core = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => core);

const { errorText, formatError, isNoise } = await import('./forward');
const { invoke, setInvokeFailureHook } = await import('../../ipc/invoke');

afterEach(() => {
  setInvokeFailureHook(null);
  core.invoke.mockReset();
});

describe('error text', () => {
  it('reads errors, strings and error-like objects', () => {
    expect(errorText(new TypeError('x is undefined'))).toBe('TypeError: x is undefined');
    expect(errorText('content missing')).toBe('content missing');
    expect(errorText({ message: 'from Rust' })).toBe('from Rust');
    expect(errorText({ code: 7 })).toBe('{"code":7}');
    expect(errorText(undefined)).toBe('undefined');
  });

  it('keeps the first line and at most five cut stack frames', () => {
    const err = new Error('boom\nsecond line');
    err.stack = ['Error: boom', ...Array.from({ length: 9 }, (_, i) => `f${i}@tauri://localhost/assets/index.js:1:${i}`), `g@${'x'.repeat(400)}`].join('\n');
    const text = formatError(err).split('\n');
    expect(text[0]).toBe('Error: boom');
    expect(text.length).toBe(6);
    expect(text[1]).toBe('  f0@tauri://localhost/assets/index.js:1:0');
    const long = formatError(new Error('y'), `a@${'z'.repeat(500)}`).split('\n')[1]!;
    expect(long.length).toBeLessThan(260);
  });

  it('ignores browser noise', () => {
    expect(isNoise('ResizeObserver loop completed with undelivered notifications.')).toBe(true);
    expect(isNoise('Script error.')).toBe(true);
    expect(isNoise('TypeError: x')).toBe(false);
  });
});

describe('invoke wrapper', () => {
  it('reports a failed command by name only and passes the failure on', async () => {
    const hook = vi.fn();
    setInvokeFailureHook(hook);
    core.invoke.mockRejectedValueOnce('database locked');
    await expect(invoke('save_note', { text: 'my private note' })).rejects.toBe('database locked');
    await Promise.resolve();
    expect(hook).toHaveBeenCalledWith('save_note', 'database locked');
    expect(JSON.stringify(hook.mock.calls)).not.toContain('private');
  });

  it('never reports the log commands themselves, nor successes', async () => {
    const hook = vi.fn();
    setInvokeFailureHook(hook);
    core.invoke.mockRejectedValueOnce('x');
    await expect(invoke('log_write')).rejects.toBe('x');
    core.invoke.mockResolvedValueOnce(5);
    await expect(invoke('get_chapter')).resolves.toBe(5);
    // Test doubles that return plain values pass through.
    core.invoke.mockReturnValueOnce(undefined);
    expect(invoke('other')).toBeUndefined();
    await Promise.resolve();
    expect(hook).not.toHaveBeenCalled();
  });
});
