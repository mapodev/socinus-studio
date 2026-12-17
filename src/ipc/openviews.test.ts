/** The atlas map (1.3 MB of outlines) is asked for once and shared; unavailable or failed answers are not kept. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

describe('openViewsApi.atlasMap', () => {
  beforeEach(() => {
    invoke.mockReset();
    vi.resetModules();
  });

  it('asks once and shares the answer between panels', async () => {
    const { openViewsApi } = await import('./openviews');
    invoke.mockResolvedValue({ available: true, basemap: [], places: [] });
    const [a, b] = await Promise.all([openViewsApi.atlasMap(), openViewsApi.atlasMap()]);
    await openViewsApi.atlasMap();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke.mock.calls[0]![0]).toBe('atlas_map');
    expect(a).toBe(b);
  });

  it('asks again after an answer without the open data package or a failure', async () => {
    const { openViewsApi } = await import('./openviews');
    invoke.mockResolvedValueOnce({ available: false, basemap: [], places: [] }).mockRejectedValueOnce(new Error('busy')).mockResolvedValue({ available: true, basemap: [], places: [] });
    expect((await openViewsApi.atlasMap()).available).toBe(false);
    await expect(openViewsApi.atlasMap()).rejects.toThrow('busy');
    expect((await openViewsApi.atlasMap()).available).toBe(true);
    await openViewsApi.atlasMap();
    expect(invoke).toHaveBeenCalledTimes(3);
  });
});
