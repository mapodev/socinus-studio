// @vitest-environment happy-dom
/**
 * App audit (output): a slide export asks for the target first, so a cancelled dialog costs no
 * export budget, and it writes exactly the quote text the guard granted.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const ipc = vi.hoisted(() => ({ slidesExportTarget: vi.fn(), slidesExportWrite: vi.fn(), slidesExportPdf: vi.fn() }));
vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<typeof import('../../ipc/api')>();
  return { ...real, inTauri: () => true, api: { ...real.api, ...ipc } };
});
const png = vi.hoisted(() => vi.fn());
const layout = vi.hoisted(() => vi.fn());
vi.mock('./render', async (orig) => {
  const real = await orig<typeof import('./render')>();
  return { ...real, slideFontsReady: () => Promise.resolve(), slidePng: png, cachedLayout: layout };
});

const { exportDeck } = await import('./exporter');
const { newDeck, quoteSlide, titleSlide } = await import('./deck');

const labels = { wordmark: 'W', wordStudy: 'S', quotePending: 'P' };
let n = 0;
const id = () => `s${++n}`;

afterEach(() => vi.clearAllMocks());

describe('exportDeck', () => {
  const quote = { ...quoteSlide({ workId: 7, blockId: 1, start: 0, end: 900 }, 'A', 'W', id), text: 'x'.repeat(900) };
  const refused = { ...quoteSlide({ workId: 7, blockId: 2, start: 0, end: 50 }, 'A', 'W', id), text: 'y'.repeat(50) };
  const deck = newDeck('Predigt', [titleSlide('T', '', id), quote, refused], 1);

  it('stops after a cancelled dialog: nothing rendered, nothing written', async () => {
    ipc.slidesExportTarget.mockResolvedValue(null);
    expect(await exportDeck(deck, 'png', labels, { creator: 'c' }, () => undefined)).toBeNull();
    expect(ipc.slidesExportTarget).toHaveBeenCalledWith('png', 'Predigt', expect.any(Array), 3);
    expect(png).not.toHaveBeenCalled();
    expect(ipc.slidesExportWrite).not.toHaveBeenCalled();
  });

  it('writes the granted slides with the granted quote text, each PNG once', async () => {
    ipc.slidesExportTarget.mockResolvedValue({
      sources: [{ type: 'work', work_id: 7, blocks: [[1, [0, 400]]] }],
      truncated: true,
      citationRequired: true,
      citation: null,
      citations: [],
      quotes: [{ text: `${'x'.repeat(398)} …`, truncated: true }, null],
    });
    png.mockImplementation(async (s: { kind: string; text?: string }) => new TextEncoder().encode(s.kind === 'quote' ? (s.text ?? '') : s.kind));
    ipc.slidesExportWrite.mockImplementation(async (_b: Uint8Array, i: number) => `/tmp/Predigt-${i}.png`);
    const result = await exportDeck(deck, 'png', labels, { creator: 'c' }, () => undefined);
    expect(result).toEqual({ path: '/tmp/Predigt-2.png', truncated: true });
    expect(ipc.slidesExportWrite.mock.calls.map(([, i, count]) => [i, count])).toEqual([
      [1, 2],
      [2, 2],
    ]);
    const written = new TextDecoder().decode(ipc.slidesExportWrite.mock.calls[1]![0] as Uint8Array);
    expect(written.length).toBe(400);
  });

  it('builds the PDF from the cached slide layouts, with progress between steps', async () => {
    const slides = Array.from({ length: 45 }, (_, i) => titleSlide(`T${i}`, '', id));
    const big = newDeck('Lang', slides, 2);
    ipc.slidesExportTarget.mockResolvedValue({ sources: [], truncated: false, citationRequired: false, citation: null, citations: [], quotes: [] });
    ipc.slidesExportPdf.mockResolvedValue('/tmp/Lang.pdf');
    layout.mockReturnValue({ ops: [] });
    const progress: number[] = [];
    const result = await exportDeck(big, 'pdf', labels, { creator: 'c' }, (done) => progress.push(done));
    expect(result?.path).toBe('/tmp/Lang.pdf');
    // Every granted slide object goes through the cache (the shown slides' layouts are reused).
    const asked = new Set(layout.mock.calls.map(([s]) => s));
    for (const s of slides) expect(asked.has(s)).toBe(true);
    expect(layout.mock.calls[0]![1]).toEqual({ style: big.style, theme: big.theme, format: big.format, labels });
    expect(progress).toEqual([0, 20, 40, 45]);
    expect(ipc.slidesExportPdf.mock.calls[0]![0].slides).toHaveLength(45);
  });
});
