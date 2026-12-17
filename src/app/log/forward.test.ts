import { afterEach, describe, expect, it, vi } from 'vitest';

const core = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => core);

const { errorText, formatError, isNoise, MAX_TEXT } = await import('./forward');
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
    // Only a coarse limit for the whole text: Rust scrubs quotes first, then cuts.
    const long = formatError(new Error('y'), `a@${'z'.repeat(20_000)}`);
    expect(long.length).toBeLessThanOrEqual(MAX_TEXT + 1);
    expect(long.endsWith('…')).toBe(true);
  });

  it('keeps a long quoted value whole, so Rust can find its closing quote', () => {
    const quoted = `"${'my private note '.repeat(60)}"`;
    expect(formatError(new TypeError(`${quoted} is not a function`), "")).toBe(`TypeError: ${quoted} is not a function`);
    const json = { value: 'x'.repeat(1_000) };
    expect(errorText(json)).toBe(JSON.stringify(json));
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

describe('log throttle', () => {
  it('sends a storm of errors as a bounded number of messages and counts the rest', async () => {
    const { logThrottle } = await import('./forward');
    let t = 0;
    const th = logThrottle(20, 10_000, 5_000, () => t);
    let sent = 0;
    // one fault every frame for 5 s, each message a little different (a counter in the text)
    for (let frame = 0; frame < 300; frame++, t += 16) if (th.admit(`TypeError: x is undefined #${frame}`).send) sent++;
    expect(sent).toBe(20);
    t += 10_000;
    // the first message that passes reports what was dropped before it
    expect(th.admit('same')).toEqual({ send: true, dropped: 280 });
    // the same message again within the repeat window is dropped even with room in the bucket
    expect(th.admit('same').send).toBe(false);
    expect(th.admit('other')).toEqual({ send: true, dropped: 1 });
    expect(th.admit('third').dropped).toBe(0);
    t += 5_000;
    expect(th.admit('same').send).toBe(true);
  });
});
