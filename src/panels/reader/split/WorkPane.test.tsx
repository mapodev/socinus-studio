// @vitest-environment happy-dom
/**
 * Work pane (plan 1.0.0 PC4, §3.4 item 13), fixture-driven with a synthetic work (no work text in the
 * repository): "follow verse" reads at most one section per rest and shows passages it has already
 * read without a new request, scrolling never reads, the citations strip steps through the other
 * passages, a pane read freely keeps its own section, and copying goes through the export guard only
 * (`cite_work_quote`), never through the web view.
 */
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../../app/store';
import type { WorkRefEntry, WorkSection, WorkToc } from '../../../ipc/api';
import { FOLLOW_SPACING_MS, followBudget } from './work';

const ROM = 45_000_000;
const v = (chapter: number, verse: number) => ROM + chapter * 1000 + verse;
const WORK = 7;

const toc: WorkToc = {
  work: { id: WORK, slug: 'synthetic-work', lang: 'en', title: 'Synthetic work on Romans', author: 'Test Author', yearOrig: 1600, edition: null, status: 'done' },
  sections: [1, 2, 3, 4].map((id) => ({ id, parentId: null, ordinal: id, level: 1, title: `Section ${id}` })),
};
const section = (id: number): WorkSection => ({
  workId: WORK,
  section: toc.sections[id - 1]!,
  prevId: id > 1 ? id - 1 : null,
  nextId: id < 4 ? id + 1 : null,
  blocks: [1, 2, 3].map((i) => ({
    id: id * 10 + i,
    sectionId: id,
    ordinal: i,
    kind: 'p',
    text: `Synthetic paragraph ${i} of section ${id}.`,
    marks: [],
    level: null,
    // Paragraph 32 names Romans 3:24 in its text (a reference span over "Synthetic").
    refs: id * 10 + i === 32 ? [{ start: 0, end: 9, canonFrom: v(3, 24), canonTo: v(3, 24) }] : [],
  })),
  footnotes: [],
  glossary: [],
});
const index: WorkRefEntry[] = [
  { canonFrom: v(3, 24), canonTo: v(3, 24), locations: [{ sectionId: 2, blockId: 21 }, { sectionId: 4, blockId: 41 }] },
  { canonFrom: v(3, 25), canonTo: v(3, 25), locations: [{ sectionId: 2, blockId: 22 }] },
  { canonFrom: v(5, 1), canonTo: v(5, 1), locations: [{ sectionId: 3, blockId: 31 }] },
  { canonFrom: v(7, 1), canonTo: v(7, 1), locations: [{ sectionId: 1, blockId: 11 }] },
];

const getWorkSection = vi.fn((_work: number, id?: number | null) => Promise.resolve(section(id ?? 1)));
const workQuote = vi.fn((_work: number, blockId: number) =>
  Promise.resolve({
    work: { id: WORK, slug: toc.work.slug, lang: 'en', title: toc.work.title, author: toc.work.author, yearOrig: 1600, sourceCommit: null },
    section: { id: 2, title: 'Section 2' },
    blockId,
    text: 'Synthetic paragraph 1 of section 2.',
    truncated: false,
  }),
);
const clipboardWrite = vi.fn((_data: unknown) => Promise.resolve(['text']));
vi.mock('../../../ipc/api', async (orig) => ({
  ...(await orig<object>()),
  api: {
    getWorkToc: () => Promise.resolve(toc),
    getWorkRefIndex: () => Promise.resolve(index),
    getWorkSection: (w: number, id?: number | null) => getWorkSection(w, id),
    listWorks: () => Promise.resolve([toc.work, { ...toc.work, id: 8, slug: 'other', lang: 'de', title: 'Anderes Werk', author: 'Autor' }]),
  },
  citeApi: { workQuote: (w: number, b: number) => workQuote(w, b), clipboardWrite: (d: unknown) => clipboardWrite(d) },
}));
const openContextMenu = vi.fn((_target: unknown, _at: unknown) => Promise.resolve(true));
vi.mock('../../../app/contextmenu/open', async (orig) => ({ ...(await orig<object>()), openContextMenu: (t: unknown, at: unknown) => openContextMenu(t, at) }));

const { WorkPane, WorkChooser } = await import('./WorkPane');
type Props = import('./WorkPane').WorkPaneProps;

const flush = (ms = 5) => act(async () => {
  await vi.advanceTimersByTimeAsync(ms);
});
let resting = true;
function pane(over: Partial<Props> = {}) {
  const props: Props = {
    id: 'p2',
    panelId: 'r1',
    workId: WORK,
    coupled: true,
    rest: { key: v(3, 24), seq: 1 },
    resting: () => resting,
    section: null,
    nav: null,
    picking: false,
    openPicker: vi.fn(),
    onClosePicker: vi.fn(),
    onFree: vi.fn(),
    onInfo: vi.fn(),
    go: vi.fn(),
    register: vi.fn(),
    findTick: 0,
    ariaLabel: 'Pane 2 of 2, Synthetic work on Romans, follows the verse',
    ...over,
  };
  return { props, el: <WorkPane {...props} /> };
}
const reads = () => getWorkSection.mock.calls.map((c) => c[1]);
const target = () => document.querySelector('.wb-row.target')?.id.replace(/^.*-b/, '') ?? null;
const strip = () => document.querySelector('.sv-work-cite-text')?.textContent ?? '';

beforeEach(() => {
  vi.useFakeTimers();
  useSettings.getState().setUiLang('en');
  getWorkSection.mockClear();
  workQuote.mockClear();
  clipboardWrite.mockClear();
  openContextMenu.mockClear();
  resting = true;
  // The caps all following panes share (QA2 #7) start empty in every test.
  followBudget.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('WorkPane, follow verse', () => {
  it('reads the section that cites the leader’s verse once, and shows passages of a section it has without a read', async () => {
    const { el, props } = pane();
    const view = render(el);
    await flush();
    expect(reads()).toEqual([2]);
    expect(target()).toBe('21');
    expect(strip()).toContain('passage 1 of 2');
    expect(props.onInfo).toHaveBeenLastCalledWith('p2', { section: 2, title: 'Section 2', workTitle: toc.work.title });
    // The same verse again (another rest): nothing.
    view.rerender(<WorkPane {...props} rest={{ key: v(3, 24), seq: 2 }} />);
    await flush(FOLLOW_SPACING_MS * 2);
    expect(reads()).toEqual([2]);
    // A verse cited in the section shown: the paragraph moves, no read.
    view.rerender(<WorkPane {...props} rest={{ key: v(3, 25), seq: 3 }} />);
    await flush();
    expect(reads()).toEqual([2]);
    expect(target()).toBe('22');
  });

  it('keeps the spacing between reads and drops a waiting read once the leader scrolls again', async () => {
    const { el, props } = pane();
    const view = render(el);
    await flush();
    view.rerender(<WorkPane {...props} rest={{ key: v(5, 1), seq: 2 }} />);
    await flush();
    expect(reads()).toEqual([2]);
    await flush(FOLLOW_SPACING_MS);
    expect(reads()).toEqual([2, 3]);
    expect(target()).toBe('31');
    // Back to Romans 3:24 at once (section 2 was read before: no request), then 3:24's other passage by hand.
    view.rerender(<WorkPane {...props} rest={{ key: v(3, 24), seq: 3 }} />);
    await flush();
    expect(reads()).toEqual([2, 3]);
    expect(target()).toBe('21');
    // A verse in a section not read yet, within the spacing: it waits; the leader scrolls before the
    // wait is over, so the read is dropped (the next rest decides).
    view.rerender(<WorkPane {...props} rest={{ key: v(7, 1), seq: 4 }} />);
    await flush();
    resting = false;
    await flush(FOLLOW_SPACING_MS);
    expect(reads()).toEqual([2, 3]);
    expect(target()).toBe('21');
    resting = true;
    view.rerender(<WorkPane {...props} rest={{ key: v(7, 1), seq: 5 }} />);
    await flush();
    expect(reads()).toEqual([2, 3, 1]);
    expect(target()).toBe('11');
  });

  it('never reads while scrolling: neither its own scrolling nor anything but a rest', async () => {
    const { el } = pane();
    render(el);
    await flush();
    const sc = document.querySelector<HTMLElement>('.sv-work-scroll')!;
    for (let i = 0; i < 50; i++) {
      sc.scrollTop = i * 20;
      fireEvent.scroll(sc);
      fireEvent.wheel(sc, { deltaY: 20 });
      await flush(16);
    }
    expect(reads()).toEqual([2]);
  });

  it('says when no passage cites the verse and keeps what it shows; the strip opens the other passages', async () => {
    const { el, props } = pane();
    const view = render(el);
    await flush();
    view.rerender(<WorkPane {...props} rest={{ key: v(6, 1), seq: 2 }} />);
    await flush();
    expect(strip()).toContain('No passage of this work cites');
    expect(target()).toBeNull();
    expect(document.querySelector('[data-section="2"]')).not.toBeNull();
    view.rerender(<WorkPane {...props} rest={{ key: v(3, 24), seq: 3 }} />);
    await flush(FOLLOW_SPACING_MS);
    fireEvent.click(document.querySelector('[aria-label="Next passage on this verse"]')!);
    await flush();
    expect(reads()).toEqual([2, 4]);
    expect(target()).toBe('41');
    expect(strip()).toContain('passage 2 of 2');
  });

  it('a passage opened in the strip is not replaced by the read still waiting for the verse', async () => {
    const { el, props } = pane({ rest: { key: v(5, 1), seq: 1 } });
    const view = render(el);
    await flush();
    expect(reads()).toEqual([3]);
    // Romans 3:24 within the spacing: its first passage (section 2) waits, the user takes the second.
    view.rerender(<WorkPane {...props} rest={{ key: v(3, 24), seq: 2 }} />);
    await flush();
    expect(reads()).toEqual([3]);
    fireEvent.click(document.querySelector('[aria-label="Next passage on this verse"]')!);
    await flush();
    expect(reads()).toEqual([3, 4]);
    await flush(FOLLOW_SPACING_MS * 3);
    expect(reads()).toEqual([3, 4]);
    expect(target()).toBe('41');
    expect(strip()).toContain('passage 2 of 2');
  });

  it('a Bible reference clicked in the pane drops the read still waiting', async () => {
    const { el, props } = pane({ rest: { key: v(5, 1), seq: 1 } });
    const view = render(el);
    await flush();
    // Romans 7:1 (section 1) waits; the user clicks Romans 3:24 in the paragraphs of section 3.
    view.rerender(<WorkPane {...props} rest={{ key: v(7, 1), seq: 2 }} />);
    await flush();
    fireEvent.click(document.querySelector('#r1-p2w-b32 .bref')!);
    // The reader still loads the chapter: nothing is read meanwhile, nor after its rest there.
    await flush(FOLLOW_SPACING_MS * 2);
    expect(reads()).toEqual([3]);
    view.rerender(<WorkPane {...props} rest={{ key: v(3, 24), seq: 3 }} />);
    await flush(FOLLOW_SPACING_MS * 2);
    expect(reads()).toEqual([3]);
    expect(document.querySelector('[data-section="3"]')).not.toBeNull();
  });

  it('a read still under way does not replace the passage a later rest shows at once (QA2 #4)', async () => {
    const { el, props } = pane();
    const view = render(el);
    await flush();
    expect(reads()).toEqual([2]);
    // Romans 5:1 is cited in section 3: its read starts and takes its time.
    let answer: (s: WorkSection) => void = () => undefined;
    getWorkSection.mockImplementationOnce(() => new Promise<WorkSection>((r) => (answer = r)));
    view.rerender(<WorkPane {...props} rest={{ key: v(5, 1), seq: 2 }} />);
    await flush(FOLLOW_SPACING_MS);
    expect(reads()).toEqual([2, 3]);
    // The reader goes on to Romans 3:25, cited in section 2 (shown): shown at once.
    view.rerender(<WorkPane {...props} rest={{ key: v(3, 25), seq: 3 }} />);
    await flush();
    expect(target()).toBe('22');
    // Section 3 arrives late: kept for later, not shown.
    await act(async () => answer(section(3)));
    await flush();
    expect(document.querySelector('[data-section="3"]')).toBeNull();
    expect(target()).toBe('22');
    expect(document.querySelector('.sv-work-scroll')!.getAttribute('aria-busy')).toBeNull();
  });

  it('after the guard’s reading pause it follows again by itself and the notice goes (QA2 #8)', async () => {
    getWorkSection.mockImplementationOnce(() => Promise.reject(new Error('[read-pause:2] reading paused')));
    const { el } = pane();
    render(el);
    await flush();
    expect(document.querySelector('.sv-work-notice')?.textContent).toMatch(/2 min/);
    await flush(2 * 60_000);
    expect(reads()).toEqual([2, 2]);
    expect(target()).toBe('21');
    expect(document.querySelector('.sv-work-notice')).toBeNull();
  });

  it('the contents take the focus on the current section; Escape closes them (QA2 #9)', async () => {
    const { el, props } = pane();
    const view = render(el);
    await flush();
    view.rerender(<WorkPane {...props} picking />);
    await flush(100);
    expect(document.activeElement?.textContent).toBe('Section 2');
    expect(document.activeElement?.closest('.sv-work-toc')).not.toBeNull();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(props.onClosePicker).toHaveBeenCalledTimes(1);
  });

  it('opens a section from the contents and reads freely from there', async () => {
    const { el, props } = pane();
    const view = render(el);
    await flush();
    view.rerender(<WorkPane {...props} picking />);
    await flush();
    const title = [...document.querySelectorAll<HTMLButtonElement>('.sv-work-toc .toc-title')].find((b) => b.textContent === 'Section 3');
    expect(title).toBeDefined();
    fireEvent.click(title!);
    await flush();
    expect(props.onClosePicker).toHaveBeenCalled();
    expect(props.onFree).toHaveBeenCalledWith('p2', 3);
    expect(reads()).toEqual([2, 3]);
  });
});

describe('WorkPane, read freely', () => {
  it('opens its saved section once and steps with the bar’s ‹ ›', async () => {
    const { el, props } = pane({ coupled: false, section: 3, rest: { key: v(3, 24), seq: 1 } });
    const view = render(el);
    await flush();
    expect(reads()).toEqual([3]);
    expect(document.querySelector('.sv-work-cite')).toBeNull();
    // Rests of the leader do nothing while it reads freely.
    view.rerender(<WorkPane {...props} rest={{ key: v(5, 1), seq: 2 }} />);
    await flush(FOLLOW_SPACING_MS);
    expect(reads()).toEqual([3]);
    view.rerender(<WorkPane {...props} rest={{ key: v(5, 1), seq: 2 }} nav={{ delta: 1, seq: 1 }} />);
    await flush();
    expect(reads()).toEqual([3, 4]);
    view.rerender(<WorkPane {...props} rest={{ key: v(5, 1), seq: 2 }} nav={{ delta: -1, seq: 2 }} />);
    await flush();
    // Section 3 was read before: shown again without a request.
    expect(reads()).toEqual([3, 4]);
    expect(document.querySelector('[data-section="3"]')).not.toBeNull();
  });
});

describe('WorkPane, protected text', () => {
  it('copies only through the export guard: no native copy, the paragraph tools load the quote through cite_work_quote', async () => {
    const { el } = pane();
    render(el);
    await flush();
    const sc = document.querySelector<HTMLElement>('.sv-work-scroll')!;
    for (const type of ['copy', 'cut', 'dragstart'] as const) {
      const ev = new Event(type, { bubbles: true, cancelable: true });
      document.querySelector('.wb-row')!.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(true);
    }
    expect(sc.classList.contains('protected')).toBe(true);
    // The paragraph's tools: copy with citation loads the quote through the guard, only when chosen.
    fireEvent.click(document.querySelector('#r1-p2w-b21 .wb-mark-btn')!);
    await flush();
    expect(workQuote).not.toHaveBeenCalled();
    fireEvent.click([...document.querySelectorAll<HTMLButtonElement>('.cite-menu-item')].find((b) => b.textContent === 'With citation')!);
    await flush();
    expect(workQuote).toHaveBeenCalledWith(WORK, 21);
    expect(clipboardWrite).toHaveBeenCalledTimes(1);
  });

  it('opens the work paragraph menu (copy entries load through the guard) instead of the web view’s menu', async () => {
    const { el } = pane();
    render(el);
    await flush();
    const row = document.querySelector('#r1-p2w-b22')!;
    const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 6 });
    row.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    // The work panel's paragraph entries load on first use.
    await vi.waitFor(() => expect(openContextMenu).toHaveBeenCalledTimes(1));
    expect(openContextMenu.mock.calls[0]![0]).toMatchObject({ kind: 'workBlock', workId: WORK, blockId: 22, slug: 'synthetic-work', lang: 'en' });
  });

  it('a Bible reference moves the reader, and the rest it causes keeps the pane on its paragraph', async () => {
    const { el, props } = pane({ rest: { key: v(5, 1), seq: 1 } });
    const view = render(el);
    await flush();
    expect(reads()).toEqual([3]);
    // Paragraph 32 cites Romans 3:24 in its text; clicking the reference moves the reader there.
    fireEvent.click(document.querySelector('#r1-p2w-b32 .bref')!);
    expect(props.go).toHaveBeenCalledWith({ book: 45, chapter: 3, verse: 24 });
    view.rerender(<WorkPane {...props} rest={{ key: v(3, 24), seq: 2 }} />);
    await flush(FOLLOW_SPACING_MS * 2);
    expect(reads()).toEqual([3]);
    expect(target()).toBe('31');
    // The next verse elsewhere is followed again.
    view.rerender(<WorkPane {...props} rest={{ key: v(3, 25), seq: 3 }} />);
    await flush(FOLLOW_SPACING_MS);
    expect(reads()).toEqual([3, 2]);
    expect(target()).toBe('22');
  });
});

describe('WorkChooser', () => {
  it('lists the works in the interface language first and picks with Enter', async () => {
    const onPick = vi.fn();
    render(<WorkChooser current={null} n={2} onPick={onPick} onClose={vi.fn()} />);
    await flush();
    const titles = () => [...document.querySelectorAll('.sv-work-title')].map((e) => e.textContent);
    expect(titles()).toEqual(['Synthetic work on Romans']);
    fireEvent.click([...document.querySelectorAll<HTMLButtonElement>('.sv-work-lang')].find((b) => b.textContent === 'All')!);
    expect(titles()).toEqual(['Anderes Werk', 'Synthetic work on Romans']);
    fireEvent.change(document.querySelector('.sv-work-chooser input')!, { target: { value: 'autor' } });
    expect(titles()).toEqual(['Anderes Werk']);
    fireEvent.keyDown(document.querySelector('.sv-work-chooser input')!, { key: 'Enter' });
    expect(onPick).toHaveBeenCalledWith(8);
  });
});
