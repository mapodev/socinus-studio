// @vitest-environment happy-dom
/** Differences in the reader (CW1b): the option, the parallel columns and the split panes against a base edition. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChapterData, ReaderVerse, VersionColumn } from '../../ipc/reader';
import { DEFAULT_OPTIONS } from '../../core/diff';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const { DIFF_LEMMA, DIFF_WORD, diffMenu, diffPatch, markedSpans, parallelMarks, readerDiff, useDiffPane, useDiffStatuses } = await import('./diffMarks');
const { ParallelView } = await import('./ParallelView');
const { paneMenu } = await import('./split/menus');
type PaneText = import('./diffMarks').PaneText;
type ReaderDiff = import('./diffMarks').ReaderDiff;

const t = (key: string, vars?: Record<string, string | number>) => (vars ? `${key} ${JSON.stringify(vars)}` : key);

// ---- the painted highlights -------------------------------------------------------------------
/** Set-like, as the CSS Custom Highlight API's `Highlight`. */
class FakeHighlight extends Set<Range> {
  priority = 0;
  constructor(...r: Range[]) {
    super(r);
  }
  get ranges(): Range[] {
    return [...this];
  }
}
const reg = new Map<string, FakeHighlight>();
const paintedText = (name: string) => (reg.get(name)?.ranges ?? []).map((r) => r.toString());
function stubHighlights() {
  vi.stubGlobal('Highlight', FakeHighlight);
  vi.stubGlobal('CSS', { escape: (s: string) => s, highlights: { set: (k: string, v: FakeHighlight) => reg.set(k, v), delete: (k: string) => reg.delete(k) } });
}

beforeEach(() => {
  reg.clear();
  stubHighlights();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the option', () => {
  it('reads the base and the options from the panel parameters', () => {
    expect(readerDiff(undefined, undefined, 'de')).toBeNull();
    expect(readerDiff('', undefined, 'de')).toBeNull();
    expect(readerDiff('x'.repeat(65), undefined, 'de')).toBeNull();
    expect(readerDiff('LUT1912', undefined, 'de')).toEqual({ base: 'LUT1912', options: DEFAULT_OPTIONS });
    // Greek and Hebrew bases ignore accents unless chosen otherwise; broken values are ignored.
    expect(readerDiff('NA28', { ignoreCase: 'yes' }, 'grc')!.options).toEqual({ ...DEFAULT_OPTIONS, ignoreAccents: true });
    expect(readerDiff('NA28', { ignoreAccents: false, byLemma: true }, 'grc')!.options).toEqual({ ...DEFAULT_OPTIONS, ignoreAccents: false, byLemma: true });
  });

  it('turns menu choices into parameters', () => {
    const diff: ReaderDiff = { base: 'LUT1912', options: DEFAULT_OPTIONS };
    expect(diffPatch(diff, { base: null })).toEqual({ diffBase: undefined });
    expect(diffPatch(null, { base: 'ELB1905' })).toEqual({ diffBase: 'ELB1905' });
    expect(diffPatch(diff, { toggle: 'ignoreCase' })).toEqual({ diffOptions: { ...DEFAULT_OPTIONS, ignoreCase: false } });
    expect(diffPatch(null, { toggle: 'ignoreCase' })).toEqual({});
  });

  it('offers the base entry and, while marking, the options', () => {
    const off = diffMenu(null, 'ELB1905', t);
    expect(off.nodes).toHaveLength(1);
    expect(off.changes.get('diff-base')).toEqual({ base: 'ELB1905' });
    const diff: ReaderDiff = { base: 'ELB1905', options: DEFAULT_OPTIONS };
    const on = diffMenu(diff, 'ELB1905', t);
    expect(on.nodes[0]).toMatchObject({ id: 'diff-base', checked: true });
    expect(on.changes.get('diff-base')).toEqual({ base: null });
    const options = on.nodes[1] as { children: { id: string; checked: boolean }[] };
    expect(options.children.map((c) => [c.id, c.checked])).toEqual([
      ['diff-ignoreCase', true],
      ['diff-ignorePunct', true],
      ['diff-ignoreAccents', false],
      ['diff-byLemma', false],
    ]);
    expect(diffMenu(diff, 'LUT1912', t).nodes[0]).toMatchObject({ checked: false });
  });

  it('puts the entries into a pane menu as split actions', () => {
    const state = { tree: { kind: 'split' as const, dir: 'row' as const, children: [{ kind: 'pane' as const, id: 'main' }, { kind: 'pane' as const, id: 'p2' }], sizes: [0.5, 0.5] }, panes: { p2: { source: 'ELB1905', mode: 'read' as const, coupled: true } } };
    const { nodes, actions } = paneMenu(state, 'p2', null, t, diffMenu({ base: 'LUT1912', options: DEFAULT_OPTIONS }, 'ELB1905', t));
    expect(nodes.some((n) => n.type === 'item' && n.id === 'diff-base')).toBe(true);
    expect(actions.get('diff-base')).toEqual({ kind: 'diff', change: { base: 'ELB1905' } });
    expect(actions.get('diff-ignoreAccents')).toEqual({ kind: 'diff', change: { toggle: 'ignoreAccents' } });
    // Without entries (a commentary pane) the menu is as before.
    expect(paneMenu(state, 'p2', null, t).actions.has('diff-base')).toBe(false);
  });

  it('joins neighbouring marked words into one span', () => {
    const words = [
      { start: 0, end: 2 },
      { start: 3, end: 9 },
      { start: 10, end: 13 },
      { start: 14, end: 17 },
    ].map((w) => ({ ...w, form: '', lemma: null }));
    expect(markedSpans(words, new Set([1, 2]))).toEqual([[3, 13]]);
    expect(markedSpans(words, new Set([0, 3]))).toEqual([
      [0, 2],
      [14, 17],
    ]);
  });
});

// ---- parallel mode ---------------------------------------------------------------------------------
const col = (version: string, lang: string, text: string, strongs?: VersionColumn['verses'][number]['strongs'], tokensJson = '[]'): VersionColumn => ({
  version,
  title: version,
  lang,
  protected: false,
  verses: [{ book: 43, chapter: 1, verse: 1, canonIds: [43_001_001], text, tokensJson, aligns: [], strongs }],
});
// "In the beginning was the Word": tokens [gap, length]; Strong rows [token, strong, hebrew, ‰].
const KJV = col('KJV', 'en', 'In the beginning was the Word', [[0, 1722, 0], [2, 746, 0], [5, 3056, 0]], '[[0,2],[1,3],[1,9],[1,3],[1,3],[1,4]]');
const BSB = col('BSB', 'en', 'In the beginning was the Word of God');
const LUT = col('LUT1912', 'de', 'Im Anfang war das Wort', [[0, 1722, 0], [1, 746, 0], [2, 2258, 0], [4, 3056, 0]], '[[0,2],[1,6],[1,3],[1,3],[1,4]]');
const PLAIN = col('XYZ', 'de', 'Im Anfang war das Wort');

describe('parallel mode', () => {
  it('marks by word in one language, by original word across languages, else not at all', () => {
    const r = parallelMarks([KJV, BSB, LUT, PLAIN], { base: 'KJV', options: DEFAULT_OPTIONS })!;
    expect(r.marks.get('KJV')!.mode).toBe('base');
    expect(r.marks.get('BSB')).toMatchObject({ mode: 'word', count: 2 });
    // "war" carries an original word (G2258) the base verse lacks.
    expect(r.marks.get('LUT1912')).toMatchObject({ mode: 'lemma', count: 1 });
    expect(r.marks.get('XYZ')!.mode).toBe('none');
    expect(parallelMarks([BSB, PLAIN], { base: 'KJV', options: DEFAULT_OPTIONS })).toBeNull();
  });

  it('paints the marks, names them in the column heads and notes unmarked columns', () => {
    const onDiffMenu = vi.fn();
    const diff: ReaderDiff = { base: 'KJV', options: DEFAULT_OPTIONS };
    const { container, rerender } = render(
      <ParallelView panelId="p" columns={[KJV, BSB, LUT, PLAIN]} chapter={1} selectedCanon={new Set()} focusedCanon={new Set()} onVerse={() => undefined} diff={diff} onDiffMenu={onDiffMenu} />,
    );
    expect(paintedText(DIFF_WORD)).toEqual(['of God']);
    expect(paintedText(DIFF_LEMMA)).toEqual(['war']);
    expect(reg.get(DIFF_WORD)!.priority).toBe(-1);
    const heads = [...container.querySelectorAll('.rd-par-head')].map((h) => h.textContent);
    expect(heads).toEqual(['KJVbase', 'BSB≠ 2', 'LUT1912≠ 1', 'XYZnot marked']);
    expect(container.querySelector('.rd-diff-note')!.textContent).toContain('XYZ');
    fireEvent.click(container.querySelectorAll('.rd-diff-btn')[1]!);
    expect(onDiffMenu).toHaveBeenCalledWith('BSB', expect.any(HTMLElement));
    // An option changes the marks: case counts now.
    rerender(
      <ParallelView panelId="p" columns={[KJV, col('BSB', 'en', 'in the beginning was the Word')]} chapter={1} selectedCanon={new Set()} focusedCanon={new Set()} onVerse={() => undefined} diff={{ base: 'KJV', options: { ...DEFAULT_OPTIONS, ignoreCase: false } }} />,
    );
    expect(paintedText(DIFF_WORD)).toEqual(['in']);
    // Off: nothing painted, no badges.
    rerender(<ParallelView panelId="p" columns={[KJV, BSB]} chapter={1} selectedCanon={new Set()} focusedCanon={new Set()} onVerse={() => undefined} diff={null} />);
    expect(reg.has(DIFF_WORD)).toBe(false);
    expect(container.querySelector('.rd-diff-badge')).toBeNull();
  });

  it('says when the base is not a column, and when the web view cannot paint', () => {
    const { container, unmount } = render(
      <ParallelView panelId="p" columns={[BSB, PLAIN]} chapter={1} selectedCanon={new Set()} focusedCanon={new Set()} onVerse={() => undefined} diff={{ base: 'KJV', options: DEFAULT_OPTIONS }} />,
    );
    expect(container.querySelector('.rd-diff-note')!.textContent).toContain('KJV is not shown');
    unmount();
    vi.unstubAllGlobals();
    vi.stubGlobal('CSS', {});
    const again = render(
      <ParallelView panelId="p" columns={[KJV, BSB]} chapter={1} selectedCanon={new Set()} focusedCanon={new Set()} onVerse={() => undefined} diff={{ base: 'KJV', options: DEFAULT_OPTIONS }} />,
    );
    expect(again.container.querySelector('.rd-diff-badge.unsupported')).not.toBeNull();
  });
});

// ---- split panes ---------------------------------------------------------------------------------
const verse = (chapter: number, n: number, text: string, tokensJson = '[]'): ReaderVerse => {
  const canonId = 43_000_000 + chapter * 1000 + n;
  return { book: 43, chapter, verse: n, canonId, canonIds: [canonId], text, tokensJson };
};
const chapter = (version: string, verses: ReaderVerse[], tokenStrongs: ChapterData['tokenStrongs'] = []): ChapterData =>
  ({ version, protected: false, verses, headings: [], layout: [], redLetters: [], notes: [], styles: [], xrefs: [], tokenStrongs, words: [], strongs: [] }) as ChapterData;
const pane = (source: string, lang: string, ...data: ChapterData[]): PaneText => ({ source, lang, sections: data.map((d) => ({ data: d })) });

function Pane({ id, text, diff }: { id: string; text: PaneText | null; diff: ReaderDiff | null }) {
  const ref = useRef<HTMLDivElement>(null);
  useDiffPane({ panelId: 'r1', paneId: id, scope: ref, text, diff });
  return (
    <div ref={ref} data-testid={id}>
      {text?.sections.flatMap((s) =>
        s.data.verses.map((v) => (
          <span key={v.canonId} data-ctx="verse" data-canon={v.canonIds[0]} data-verse={v.verse}>
            <button type="button">{v.verse}</button>
            {v.text}{' '}
          </span>
        )),
      )}
    </div>
  );
}
function Bars() {
  const statuses = useDiffStatuses('r1');
  return <output>{[...statuses].map(([id, s]) => `${id}:${s.kind}${'count' in s ? s.count : ''}`).sort().join(' ')}</output>;
}
function Split({ panes, diff }: { panes: [string, PaneText | null][]; diff: ReaderDiff | null }) {
  return (
    <>
      {panes.map(([id, text]) => (
        <Pane key={id} id={id} text={text} diff={diff} />
      ))}
      <Bars />
    </>
  );
}

const LUT1912 = pane('LUT1912', 'de', chapter('LUT1912', [verse(1, 1, 'Im Anfang war das Wort,'), verse(1, 2, 'Dasselbe war im Anfang bei Gott.')]));
const ELB1905 = pane('ELB1905', 'de', chapter('ELB1905', [verse(1, 1, 'Im Anfang war das Wort,'), verse(1, 2, 'Dieses war im Anfang bei Gott.')]), chapter('ELB1905', [verse(2, 1, 'Und am dritten Tage')]));

describe('split panes', () => {
  it('a change of one view swaps only its own ranges in the shared highlights', async () => {
    const { paintDiffs } = await import('./diffMarks');
    const range = (text: string) => {
      const r = document.createRange();
      const node = document.createTextNode(text);
      document.body.appendChild(node);
      r.selectNodeContents(node);
      return r;
    };
    const a = range('alpha');
    const b = range('beta');
    paintDiffs('qa-a', [a], []);
    paintDiffs('qa-b', [b], []);
    const h = reg.get('sz-diff-word');
    expect(paintedText('sz-diff-word')).toEqual(['alpha', 'beta']);
    const c = range('gamma');
    paintDiffs('qa-a', [c], []);
    // The same highlight object, changed in place: no rebuild of the other view's ranges.
    expect(reg.get('sz-diff-word')).toBe(h);
    expect(paintedText('sz-diff-word').sort()).toEqual(['beta', 'gamma']);
    paintDiffs('qa-a', [], []);
    paintDiffs('qa-b', [], []);
    expect(reg.has('sz-diff-word')).toBe(false);
  });

  it('marks the panes against the base pane, within the chapters the base has loaded', () => {
    const diff: ReaderDiff = { base: 'LUT1912', options: DEFAULT_OPTIONS };
    render(<Split panes={[['main', LUT1912], ['p2', ELB1905]]} diff={diff} />);
    expect(paintedText(DIFF_WORD)).toEqual(['Dieses']);
    // John 2 of the companion is not compared: the base has not loaded it.
    expect(screen.getByRole('status', { hidden: true }).textContent).toBe('main:base p2:word1');
  });

  it('follows the base to another pane, and clears everything when switched off', () => {
    const { rerender } = render(<Split panes={[['main', LUT1912], ['p2', ELB1905]]} diff={{ base: 'ELB1905', options: DEFAULT_OPTIONS }} />);
    expect(paintedText(DIFF_WORD)).toEqual(['Dasselbe']);
    expect(document.querySelector('output')!.textContent).toBe('main:word1 p2:base');
    rerender(<Split panes={[['main', LUT1912], ['p2', ELB1905]]} diff={null} />);
    expect(reg.has(DIFF_WORD)).toBe(false);
    expect(document.querySelector('output')!.textContent).toBe('');
  });

  it('marks by original word across languages, notes pairs without links and a base that is not shown', () => {
    // KJV links "In … beginning … Word"; RNT1630 links its words too, one to an original word the base lacks.
    const kjv = pane('KJV', 'en', chapter('KJV', [verse(1, 1, 'In the beginning was the Word', '[[0,2],[1,3],[1,9],[1,3],[1,3],[1,4]]')], [
      { canonId: 43_001_001, tokenIndex: 0, testament: 'NT', strong: 1722 },
      { canonId: 43_001_001, tokenIndex: 2, testament: 'NT', strong: 746 },
      { canonId: 43_001_001, tokenIndex: 5, testament: 'NT', strong: 3056 },
    ]));
    const rnt = pane('RNT1630', 'pl', chapter('RNT1630', [verse(1, 1, 'Na początku było Słowo', '[[0,2],[1,8],[1,4],[1,5]]')], [
      { canonId: 43_001_001, tokenIndex: 1, testament: 'NT', strong: 746 },
      { canonId: 43_001_001, tokenIndex: 2, testament: 'NT', strong: 2258 },
      { canonId: 43_001_001, tokenIndex: 3, testament: 'NT', strong: 3056 },
    ]));
    const plain = pane('PLBG', 'pl', chapter('PLBG', [verse(1, 1, 'Na początku było Słowo')]));
    render(<Split panes={[['main', kjv], ['p2', rnt], ['p3', plain]]} diff={{ base: 'KJV', options: DEFAULT_OPTIONS }} />);
    expect(paintedText(DIFF_LEMMA)).toEqual(['było']);
    expect(reg.has(DIFF_WORD)).toBe(false);
    expect(document.querySelector('output')!.textContent).toBe('main:base p2:lemma1 p3:none');
    cleanup();
    render(<Split panes={[['main', rnt], ['p2', plain]]} diff={{ base: 'KJV', options: DEFAULT_OPTIONS }} />);
    expect(document.querySelector('output')!.textContent).toBe('main:absent p2:absent');
  });

  it('never loops when a pane hands over new objects on every render', () => {
    const diff: ReaderDiff = { base: 'LUT1912', options: DEFAULT_OPTIONS };
    // New wrappers and even new chapter objects each render (as an unmemoised pane would make them).
    function Fresh({ id, text }: { id: string; text: PaneText }) {
      const ref = useRef<HTMLDivElement>(null);
      const fresh: PaneText = { ...text, sections: text.sections.map((x) => ({ data: { ...x.data } })) };
      useDiffPane({ panelId: 'r1', paneId: id, scope: ref, text: fresh, diff });
      return (
        <div ref={ref}>
          {text.sections.flatMap((x) =>
            x.data.verses.map((v) => (
              <span key={v.canonId} data-ctx="verse" data-canon={v.canonIds[0]} data-verse={v.verse}>
                {v.text}{' '}
              </span>
            )),
          )}
        </div>
      );
    }
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { rerender } = render(
      <>
        <Fresh id="main" text={LUT1912} />
        <Fresh id="p2" text={ELB1905} />
        <Bars />
      </>,
    );
    rerender(
      <>
        <Fresh id="main" text={LUT1912} />
        <Fresh id="p2" text={ELB1905} />
        <Bars />
      </>,
    );
    expect(paintedText(DIFF_WORD)).toEqual(['Dieses']);
    expect(document.querySelector('output')!.textContent).toBe('main:base p2:word1');
    expect(errors.mock.calls.filter((c) => /Maximum update depth|185/.test(String(c[0])))).toHaveLength(0);
    errors.mockRestore();
  });

  it('paints again when the pane redraws its text', async () => {
    const diff: ReaderDiff = { base: 'LUT1912', options: DEFAULT_OPTIONS };
    render(<Split panes={[['main', LUT1912], ['p2', ELB1905]]} diff={diff} />);
    const p2 = screen.getByTestId('p2');
    // A filter re-drawing the verse replaces its text node: the old range collapses.
    const v2 = p2.querySelector('[data-verse="2"]')!;
    act(() => {
      v2.replaceChild(document.createTextNode('Dieses war im Anfang bei Gott.'), v2.childNodes[1]!);
    });
    await act(() => new Promise((r) => requestAnimationFrame(() => r(undefined))));
    expect(paintedText(DIFF_WORD)).toEqual(['Dieses']);
    expect(reg.get(DIFF_WORD)!.ranges[0]!.startContainer.parentElement).toBe(v2);
  });
});
