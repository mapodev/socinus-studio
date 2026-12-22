import { describe, expect, it, vi } from 'vitest';

const invoke = vi.hoisted(() => vi.fn((_cmd: string, _args?: unknown): Promise<unknown> => Promise.resolve(null)));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
const listen = vi.hoisted(() => vi.fn((..._a: unknown[]) => Promise.resolve(() => undefined)));
vi.mock('@tauri-apps/api/event', () => ({ listen, emit: vi.fn(), emitTo: vi.fn() }));

const { audiobookPlayerApi, audiobookErrorKey, AUDIOBOOK_SLEEP_MINUTES, listenAudiobookState, listenAudiobookPosition, listenAudioOwner } = await import('./audiobooks');
const { translate } = await import('../app/i18n');
await import('../panels/audiobooks/texts');

describe('audiobook player commands (plan 1.0.0 AB2)', () => {
  it('pass whole, non-negative milliseconds and the arguments Rust names', async () => {
    invoke.mockClear();
    await audiobookPlayerApi.play('0123456789abcdef0123456789abcdef', 1234.6);
    await audiobookPlayerApi.play();
    await audiobookPlayerApi.seek(-5);
    await audiobookPlayerApi.skip(-15_000.4);
    await audiobookPlayerApi.chapterStep(false);
    await audiobookPlayerApi.rate(1.25);
    await audiobookPlayerApi.sleep({ kind: 'minutes', minutes: AUDIOBOOK_SLEEP_MINUTES[0] ?? 5 });
    await audiobookPlayerApi.pause();
    expect(invoke.mock.calls).toEqual([
      ['audiobook_play', { id: '0123456789abcdef0123456789abcdef', at: 1235 }],
      ['audiobook_play', { id: null, at: null }],
      ['audiobook_seek', { positionMs: 0 }],
      ['audiobook_skip', { deltaMs: -15_000 }],
      ['audiobook_chapter_step', { forward: false }],
      ['audiobook_rate', { rate: 1.25 }],
      ['audiobook_sleep', { option: { kind: 'minutes', minutes: 5 } }],
      ['audiobook_pause'],
    ]);
  });

  it("explain why playback stopped in every language (the player's `error`)", () => {
    for (const code of ['missing', 'unreadable', 'no-output', 'device-lost', 'not-loaded', 'busy']) {
      const key = audiobookErrorKey(`[audiobook:${code}] detail`);
      expect(key).toBe(`audiobooks.err.${code}`);
      const texts = (['de', 'en', 'pl'] as const).map((lang) => translate(lang, key ?? ''));
      expect(new Set(texts).size, code).toBe(3);
      for (const t of texts) expect(t).not.toContain('audiobooks.err');
    }
  });
});

describe('audiobook player events', () => {
  it('are heard in this window only: the player sends each window its own copy', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: { metadata: { currentWindow: { label: 'w2' } } } });
    try {
      listen.mockClear();
      await listenAudiobookState(() => undefined);
      await listenAudiobookPosition(() => undefined);
      await listenAudioOwner(() => undefined);
      const here = { target: { kind: 'WebviewWindow', label: 'w2' } };
      expect(listen.mock.calls.map((c) => [c[0], c[2]])).toEqual([
        ['audiobooks://state', here],
        ['audiobooks://position', here],
        ['audio-owner', here],
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
