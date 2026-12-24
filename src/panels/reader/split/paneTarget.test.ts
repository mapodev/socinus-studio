// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { detectTarget } from '../../../app/contextmenu/detect';
import type { ReaderHost, VerseTarget } from '../../../app/contextmenu/types';
import type { ChapterData } from '../../../ipc/reader';
import { paneTarget, sectionOf, type PaneSection } from './paneTarget';

const chapter = (c: number): ChapterData =>
  ({
    version: 'LUT1912',
    book: 43,
    chapter: c,
    verses: [1, 2].map((v) => ({ book: 43, chapter: c, verse: v, canonId: 43_000_000 + c * 1000 + v, canonIds: [43_000_000 + c * 1000 + v], text: `Vers ${v}`, tokensJson: '[]' })),
    tokenStrongs: [],
    words: [],
    strongs: [],
    aligns: [],
    protected: false,
  }) as unknown as ChapterData;
const sections: PaneSection[] = [3, 4].map((c) => ({ ref: { book: 43, chapter: c }, data: chapter(c) }));

function dom() {
  document.body.innerHTML = `<div id="root">${[3, 4]
    .map((c) => `<section data-cs="43:${c}">${[1, 2].map((v) => `<span data-ctx="verse" data-verse="${v}" data-canon="${43_000_000 + c * 1000 + v}">Vers ${v}</span>`).join('')}</section>`)
    .join('')}</div>`;
  return document.getElementById('root')!;
}

const pane = { n: 2, coupled: true, maximised: false, inMain: false, toggleCoupled: vi.fn(), syncThis: vi.fn(), toggleMaximise: vi.fn(), close: vi.fn() };
const host = (): ReaderHost => ({ group: 'A', mode: 'read', setMode: vi.fn(), select: vi.fn(), showRail: vi.fn(), openTool: vi.fn(), message: vi.fn(), highlights: [], go: vi.fn(), pick: vi.fn(), pane });

describe('context menu of a split-view pane', () => {
  it('finds the chapter section of the element, else the pane’s chapter', () => {
    const root = dom();
    const v4 = root.querySelector('[data-cs="43:4"] [data-verse="2"]');
    expect(sectionOf(v4, sections, { book: 43, chapter: 3 })?.ref.chapter).toBe(4);
    expect(sectionOf(root, sections, { book: 43, chapter: 3 })?.ref.chapter).toBe(3);
    expect(sectionOf(root, sections, null)).toBeNull();
  });

  it('a verse in the next chapter of the window: the menu is about that verse of the pane’s edition', () => {
    const root = dom();
    const el = root.querySelector('[data-cs="43:4"] [data-verse="2"]')!;
    const target = paneTarget(detectTarget(el, root), {
      sections,
      center: { book: 43, chapter: 3 },
      mode: 'read',
      version: 'LUT1912',
      books: [],
      uiLang: 'en',
      host,
      textSelection: () => undefined,
    });
    expect(target?.kind).toBe('verse');
    const v = target as VerseTarget;
    expect(v.canonIds).toEqual([43_004_002]);
    expect(v.version).toBe('LUT1912');
    expect(v.chapter).toBe(4);
    expect(v.host?.pane?.n).toBe(2);
  });
});
