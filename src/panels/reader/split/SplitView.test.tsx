// @vitest-environment happy-dom
/**
 * Navigation coupling of the split view: a new leader alone moves no other pane (translating a chapter
 * there and back is not the identity), a chapter change of the leader moves the coupled panes, and the
 * primary pane's own continuous scroll does not make it the leader.
 */
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { useLayoutEffect, useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../../app/store';
import type { VersionInfo } from '../../../ipc/api';
import type { ChapterRef } from '../navigate';
import type { CompanionPaneProps } from './CompanionPane';
import type { SplitHost } from './SplitView';
import type { SplitState } from './state';

/** KJV Malachi 4 is Luther's 3:19–24; every other chapter keeps its number. */
const parallel = vi.fn((versions: string[], book: number, chapter: number) => {
  const [from, to] = versions;
  const mapped = from === 'KJV' && to === 'LUT1912' && book === 39 && chapter === 4 ? 3 : chapter;
  return Promise.resolve([
    { verses: [{ book, chapter }] },
    { verses: [{ book, chapter: mapped }] },
  ]);
});
vi.mock('../../../ipc/reader', async (orig) => ({ ...(await orig<object>()), readerApi: { parallel: (v: string[], b: number, c: number) => parallel(v, b, c) } }));

/** Companion stand-in: a scroll element registered like the real pane, and its last center. */
const centers: Record<string, ChapterRef | null> = {};
const visible: Record<string, (r: ChapterRef) => void> = {};
/** Every jump (its `seq`) a stand-in was handed, per pane. */
const jumpSeqs: Record<string, number[]> = {};
/** The last jump a stand-in was handed, and how it reports coming to rest. */
const lastJump: Record<string, CompanionPaneProps['jump']> = {};
const rest: Record<string, (place: { book: number; chapter: number; verse: number }) => void> = {};
/** Renders of each stand-in (a re-render of the split view renders them all). */
const renders: Record<string, number> = {};
vi.mock('./CompanionPane', () => ({
  CompanionPane: (p: CompanionPaneProps) => {
    const ref = useRef<HTMLDivElement>(null);
    renders[p.id] = (renders[p.id] ?? 0) + 1;
    centers[p.id] = p.center;
    visible[p.id] = (r) => p.onCenter(p.id, r);
    const seqs = (jumpSeqs[p.id] ??= []);
    if (p.jump && seqs.at(-1) !== p.jump.seq) seqs.push(p.jump.seq);
    lastJump[p.id] = p.jump;
    rest[p.id] = (place) => p.onRest?.(p.id, place);
    const { id, register, onBooks, source } = p;
    // The books of the pane's edition arrive after it (re)loads, as the real pane reports them.
    useLayoutEffect(() => {
      const timer = setTimeout(() => onBooks(id, [{ book: 39, chapterCount: 4 }] as never), 0);
      return () => clearTimeout(timer);
    }, [id, onBooks, source]);
    useLayoutEffect(() => {
      register(id, ref.current);
      return () => register(id, null);
    }, [id, register]);
    return <div ref={ref} data-stub={p.id} data-find={p.findTick} tabIndex={0} />;
  },
}));
/** Commentary stand-in: what it was told to follow. */
const follows: Record<string, number | null> = {};
vi.mock('./CommentaryPane', () => ({
  CommentaryPane: (p: { id: string; follow: number | null; coupled: boolean; findTick: number }) => {
    follows[p.id] = p.coupled ? p.follow : null;
    return <div data-cmt={p.id} data-find={p.findTick} />;
  },
}));
/** Work pane stand-in (plan 1.0.0 PC4): what it was told, and it reports showing section 5. */
const works: Record<string, import('./WorkPane').WorkPaneProps> = {};
vi.mock('./WorkPane', () => ({
  WorkPane: (p: import('./WorkPane').WorkPaneProps) => {
    works[p.id] = p;
    const { id, onInfo, register } = p;
    useLayoutEffect(() => {
      onInfo(id, { section: 5, title: 'Section 5', workTitle: 'Synthetic work' });
      return () => onInfo(id, null);
    }, [id, onInfo]);
    useLayoutEffect(() => {
      register(id, null);
    }, [id, register]);
    return <div data-work={p.id} />;
  },
  WorkChooser: (p: { onPick: (w: number) => void }) => <button type="button" data-chooser onClick={() => p.onPick(12)} />,
}));
vi.mock('../../../ipc/modules', async (orig) => ({
  ...(await orig<object>()),
  modulesApi: { list: () => Promise.resolve([{ id: 7, kind: 'commentary', enabled: true, short: 'MHC', title: 'Matthew Henry' }]) },
}));

const { SplitView } = await import('./SplitView');
const { clearTranslations } = await import('./translate');

const versions = ['KJV', 'LUT1912'].map((code) => ({ code, title: code, lang: code === 'KJV' ? 'en' : 'de' })) as unknown as VersionInfo[];
const state: SplitState = {
  tree: { kind: 'split', dir: 'row', children: [{ kind: 'pane', id: 'main' }, { kind: 'pane', id: 'p2' }], sizes: [0.5, 0.5] },
  panes: { p2: { source: 'LUT1912', mode: 'read', coupled: true } },
};
const flush = () => act(async () => new Promise((r) => setTimeout(r, 30)));
const mainHost = { group: null, mode: 'read', setMode: vi.fn(), select: vi.fn(), showRail: vi.fn(), openTool: vi.fn(), message: vi.fn(), highlights: [], go: vi.fn(), pick: vi.fn() } as const;
const activePane = { current: null as string | null };
const command = { current: null as ((c: import('./actions').SplitCommand) => void) | null };

function setup(chapter: number, st: SplitState = state, diff: import('../diffMarks').ReaderDiff | null = null) {
  const scroll = document.createElement('div');
  const body = document.createElement('div');
  body.appendChild(scroll);
  document.body.appendChild(body);
  const go = vi.fn();
  // Stable like the reader's own refs.
  const scrollRef = { current: scroll };
  const bodyRef = { current: body };
  const host = (c: number): SplitHost => ({
    panelId: 'r1',
    group: null,
    scrollRef,
    bodyRef,
    version: 'KJV',
    mode: 'read',
    passage: { book: 39, chapter: c },
    versions,
    books: [],
    go,
    ownScroll,
    save: vi.fn(),
    grammarFilters: undefined,
    ctxHost: () => mainHost,
    activePane,
    command,
    diff,
    setDiff: vi.fn(),
  });
  const ownScroll = { current: null as string | null };
  const h = host(chapter);
  const view = render(<SplitView state={st} host={h} />);
  const leads = (id: string) => document.querySelector(`[data-pane="${id}"]`)!.classList.contains('sv-lead');
  return {
    go,
    ownScroll,
    leads,
    save: h.save as ReturnType<typeof vi.fn>,
    rerender: (c: number, next: SplitState = st) => view.rerender(<SplitView state={next} host={{ ...host(c), save: h.save }} />),
  };
}

beforeEach(() => {
  useSettings.getState().setUiLang('en');
  clearTranslations();
  parallel.mockClear();
});
afterEach(() => {
  cleanup();
  activePane.current = null;
  document.body.innerHTML = '';
});

describe('SplitView navigation coupling', () => {
  it('a pane whose edition is not installed says so and keeps it selectable', async () => {
    setup(4, { ...state, panes: { p2: { source: 'GONE1900', mode: 'read', coupled: true } } });
    await flush();
    const p2 = document.querySelector('[data-pane="p2"]')!;
    expect(p2.querySelector('.rd-message')?.textContent).toBe('The edition GONE1900 is not installed. Choose another edition above.');
    expect(p2.querySelector('[data-stub]')).toBeNull();
    const select = p2.querySelector('select.sv-source') as HTMLSelectElement;
    expect(select.value).toBe('GONE1900');
    expect(select.selectedOptions[0]?.textContent).toBe('GONE1900 (not installed)');
  });

  it('a decoupled pane saves the verse at its top at rest and reopens there', async () => {
    const own: SplitState = { ...state, panes: { p2: { ...state.panes.p2!, coupled: false, place: { book: 39, chapter: 2 } } } };
    const { save } = setup(4, own);
    await flush();
    act(() => rest.p2!({ book: 39, chapter: 2, verse: 7 }));
    await act(async () => new Promise((r) => setTimeout(r, 450)));
    const saved = save.mock.calls.at(-1)![0] as SplitState;
    expect(saved.panes.p2!.place).toEqual({ book: 39, chapter: 2, verse: 7 });
    // Reopened (a fresh view from the saved parameters): the pane is sent to that verse.
    cleanup();
    setup(4, saved);
    await flush();
    expect(lastJump.p2).toMatchObject({ ref: { book: 39, chapter: 2 }, verse: 7 });
  });

  it('a coupled pane coming to rest re-renders nothing, nor a decoupled one resting on the same verse (QA2 #6)', async () => {
    const three: SplitState = {
      tree: { kind: 'split', dir: 'row', children: [{ kind: 'pane', id: 'main' }, { kind: 'pane', id: 'p2' }, { kind: 'pane', id: 'p3' }], sizes: [1 / 3, 1 / 3, 1 / 3] },
      panes: { p2: { source: 'LUT1912', mode: 'read', coupled: true }, p3: { source: 'KJV', mode: 'read', coupled: false, place: { book: 39, chapter: 2 } } },
    };
    const { save } = setup(4, three);
    await flush();
    const before = renders.p2!;
    act(() => rest.p2!({ book: 39, chapter: 3, verse: 4 }));
    act(() => rest.p2!({ book: 39, chapter: 3, verse: 9 }));
    await flush();
    expect(renders.p2).toBe(before);
    // A decoupled pane's new verse is saved; the same verse again changes nothing.
    act(() => rest.p3!({ book: 39, chapter: 2, verse: 7 }));
    await act(async () => new Promise((r) => setTimeout(r, 450)));
    expect((save.mock.calls.at(-1)![0] as SplitState).panes.p3!.place).toEqual({ book: 39, chapter: 2, verse: 7 });
    const settled = renders.p2!;
    act(() => rest.p3!({ book: 39, chapter: 2, verse: 7 }));
    await flush();
    expect(renders.p2).toBe(settled);
  });

  it('a pane decoupled after resting reopens at the verse it rested on while coupled', async () => {
    const { save, rerender } = setup(4);
    await flush();
    act(() => rest.p2!({ book: 39, chapter: 3, verse: 11 }));
    act(() => command.current!({ kind: 'toggleCoupled', pane: 'p2' }));
    const next = save.mock.calls.at(-1)![0] as SplitState;
    rerender(4, next);
    await act(async () => new Promise((r) => setTimeout(r, 450)));
    expect((save.mock.calls.at(-1)![0] as SplitState).panes.p2!.place).toEqual({ book: 39, chapter: 3, verse: 11 });
  });

  it('a pane that stays mounted across an edition change still gets its next chapter jump (new seq)', async () => {
    const own: SplitState = { ...state, panes: { p2: { ...state.panes.p2!, coupled: false } } };
    const { rerender } = setup(4, own);
    await flush();
    const press = (label: string) => act(() => (document.querySelector(`[data-pane="p2"] button[aria-label="${label}"]`) as HTMLButtonElement).click());
    jumpSeqs.p2 = [];
    press('Next chapter in this pane');
    await flush();
    expect(jumpSeqs.p2).toHaveLength(1);
    // Another edition in the same (decoupled) pane: its jump entry is dropped, the pane stays mounted
    // and keeps its chapter, translated.
    rerender(4, { ...own, panes: { p2: { ...own.panes.p2!, source: 'KJV' } } });
    await flush();
    press('Previous chapter in this pane');
    await flush();
    expect(jumpSeqs.p2).toHaveLength(2);
    expect(jumpSeqs.p2![1]).not.toBe(jumpSeqs.p2![0]);
  });

  it('moves no pane when only the leader changes, and the others when its chapter changes', async () => {
    const { go, leads } = setup(4);
    await flush();
    // KJV Malachi 4 in the main pane: the Luther pane shows its chapter 3 (3:19–24).
    expect(centers.p2).toEqual({ book: 39, chapter: 3 });
    // The user scrolls the Luther pane: it leads. Luther 3 translates back to KJV 3, but the main pane's
    // Malachi 4 already starts in Luther 3, so it stays.
    act(() => {
      document.querySelector('[data-stub="p2"]')!.dispatchEvent(new WheelEvent('wheel', { deltaY: 1 }));
    });
    await flush();
    expect(leads('p2')).toBe(true);
    expect(go).not.toHaveBeenCalled();
    // The Luther pane scrolls into its chapter 2: the main pane follows to KJV 2, quietly.
    act(() => visible.p2!({ book: 39, chapter: 2 }));
    await flush();
    expect(go).toHaveBeenCalledWith({ book: 39, chapter: 2 }, false);
  });

  it('keeps the companion leading while the primary pane scrolls on by itself, not after a jump', async () => {
    const { ownScroll, leads, rerender } = setup(4);
    await flush();
    act(() => {
      document.querySelector('[data-stub="p2"]')!.dispatchEvent(new WheelEvent('wheel', { deltaY: 1 }));
    });
    await flush();
    expect(leads('p2')).toBe(true);
    // The reader reports its own continuous scroll into chapter 3 before the passage changes.
    ownScroll.current = '39:3';
    rerender(3);
    await flush();
    expect(leads('p2')).toBe(true);
    // A jump (picker, another panel): the primary pane leads.
    rerender(1);
    await flush();
    expect(leads('main')).toBe(true);
  });
});

describe('SplitView integration (plan 1.0.0 PC3)', () => {
  const three: SplitState = {
    tree: { kind: 'split', dir: 'row', children: [{ kind: 'pane', id: 'main' }, { kind: 'pane', id: 'p2' }, { kind: 'pane', id: 'p3' }], sizes: [1 / 3, 1 / 3, 1 / 3] },
    panes: { p2: { source: 'LUT1912', mode: 'read', coupled: true }, p3: { source: 'KJV', mode: 'read', coupled: true } },
  };

  it('F6 cycles the panes in reading order and marks the active one', async () => {
    setup(3, three);
    await flush();
    act(() => command.current!({ kind: 'cycle', delta: 1 }));
    expect(activePane.current).toBe('p2');
    expect(document.querySelector('[data-pane="p2"]')!.classList.contains('sv-active')).toBe(true);
    expect(document.activeElement).toBe(document.querySelector('[data-stub="p2"]'));
    act(() => command.current!({ kind: 'cycle', delta: 1 }));
    act(() => command.current!({ kind: 'cycle', delta: 1 }));
    expect(activePane.current).toBe('main');
    act(() => command.current!({ kind: 'cycle', delta: -1 }));
    expect(activePane.current).toBe('p3');
  });

  it('with a pane maximised, the cycle and ⌘F stay on it (the hidden panes are not reached)', async () => {
    const { openFindInActivePanel } = await import('../../../app/find/registry');
    setup(3, three);
    await flush();
    act(() => command.current!({ kind: 'cycle', delta: 1 }));
    expect(activePane.current).toBe('p2');
    act(() => command.current!({ kind: 'maximise', pane: 'p3' }));
    await flush();
    // The maximised pane becomes the active one; cycling cannot leave it.
    expect(activePane.current).toBe('p3');
    act(() => command.current!({ kind: 'cycle', delta: 1 }));
    expect(activePane.current).toBe('p3');
    act(() => command.current!({ kind: 'cycle', delta: -1 }));
    expect(activePane.current).toBe('p3');
    // ⌘F opens the bar of the pane on screen, not of a hidden one.
    let opened = false;
    act(() => {
      opened = openFindInActivePanel('r1');
    });
    expect(opened).toBe(true);
    await flush();
    expect(document.querySelector('[data-stub="p3"]')!.getAttribute('data-find')).toBe('1');
    expect(document.querySelector('[data-stub="p2"]')!.getAttribute('data-find')).toBe('0');
  });

  it('decoupling is saved and announced ("Pane 2 decoupled"), synchronising all panes too', async () => {
    const { save, rerender } = setup(3, three);
    await flush();
    act(() => command.current!({ kind: 'toggleCoupled', pane: 'p2' }));
    const next = save.mock.calls.at(-1)![0] as SplitState;
    expect(next.panes.p2!.coupled).toBe(false);
    rerender(3, next);
    await flush();
    const live = document.querySelector('[aria-live="polite"]')!;
    expect(live.textContent?.replace('\u200b', '')).toBe('Pane 2 decoupled');
    act(() => command.current!({ kind: 'state', action: { kind: 'syncAll' } }));
    const synced = save.mock.calls.at(-1)![0] as SplitState;
    expect(synced.panes.p2!.coupled).toBe(true);
    rerender(3, synced);
    await flush();
    expect(live.textContent?.replace('\u200b', '')).toBe('All panes synchronised');
  });

  it('the passage picker closed by a click into another field leaves the focus there; Escape gives it to the pane', async () => {
    setup(4);
    await flush();
    const place = document.querySelector<HTMLButtonElement>('[data-pane="p2"] button.sv-place')!;
    const field = document.createElement('textarea');
    document.body.appendChild(field);
    const frame = () => act(async () => new Promise((r) => requestAnimationFrame(() => r(undefined))));
    act(() => place.click());
    expect(document.querySelector('.rd-picker')).not.toBeNull();
    act(() => {
      fireEvent.mouseDown(field);
      field.focus();
    });
    await frame();
    expect(document.querySelector('.rd-picker')).toBeNull();
    expect(document.activeElement).toBe(field);
    act(() => place.click());
    const input = document.querySelector<HTMLInputElement>('.rd-picker-input')!;
    input.focus();
    act(() => {
      fireEvent.keyDown(input, { key: 'Escape' });
    });
    (document.activeElement as HTMLElement | null)?.blur();
    await frame();
    expect(document.activeElement).toBe(document.querySelector('[data-stub="p2"]'));
  });

  it('the pane label names its place, edition and coupling', async () => {
    setup(3, three);
    await flush();
    expect(document.querySelector('[data-pane="p2"]')!.getAttribute('aria-label')).toMatch(/^Pane 2 of 3, .*coupled/);
  });

  it('⌘F opens the find bar of the active companion pane, the reader’s own bar in the main pane', async () => {
    const { openFindInActivePanel } = await import('../../../app/find/registry');
    setup(3, three);
    await flush();
    expect(openFindInActivePanel('r1')).toBe(false);
    act(() => command.current!({ kind: 'cycle', delta: -1 }));
    expect(activePane.current).toBe('p3');
    let opened = false;
    act(() => {
      opened = openFindInActivePanel('r1');
    });
    expect(opened).toBe(true);
    expect(document.querySelector('[data-stub="p3"]')!.getAttribute('data-find')).toBe('1');
    expect(document.querySelector('[data-stub="p2"]')!.getAttribute('data-find')).toBe('0');
  });

  it('a commentary pane is offered as a source and follows the leader’s verse, outside the coupler', async () => {
    const withCmt: SplitState = { ...three, panes: { ...three.panes, p3: { source: 'cmt:7', mode: 'read', coupled: true } } };
    setup(3, withCmt);
    await flush();
    const select = document.querySelector<HTMLSelectElement>('[data-pane="p2"] select')!;
    expect([...select.querySelectorAll('optgroup option')].map((o) => (o as HTMLOptionElement).value)).toContain('cmt:7');
    expect(document.querySelector('[data-cmt="p3"]')).not.toBeNull();
    // Follows the main pane's passage (Malachi 3) until the coupler settles elsewhere.
    expect(follows.p3).toBe(39_003_001);
    // Its chapters are never translated through the edition mapping.
    expect(parallel.mock.calls.some((c) => (c[0] as string[]).some((v) => v.startsWith('cmt:')))).toBe(false);
    expect(document.querySelector('[data-pane="p3"]')!.getAttribute('aria-label')).toMatch(/MHC/);
  });
});

describe('SplitView work panes (plan 1.0.0 PC4)', () => {
  const withWork = (coupled = true): SplitState => ({ ...state, panes: { p2: { source: 'work:12', mode: 'read', coupled } } });

  it('offers "Work…" in the source picker; choosing a work makes the pane a following work pane', async () => {
    const { save } = setup(3);
    await flush();
    const select = document.querySelector<HTMLSelectElement>('[data-pane="p2"] select')!;
    expect([...select.querySelectorAll('option')].map((o) => o.value)).toContain('work:choose');
    act(() => {
      fireEvent.change(select, { target: { value: 'work:choose' } });
    });
    act(() => {
      document.querySelector<HTMLButtonElement>('[data-chooser]')!.click();
    });
    const next = save.mock.calls.at(-1)![0] as SplitState;
    expect(next.panes.p2).toEqual({ source: 'work:12', mode: 'read', coupled: true });
  });

  it('follows the leader at rest outside the coupler and the navigation coupling, named by its work and section', async () => {
    setup(3, withWork());
    await flush();
    expect(document.querySelector('[data-work="p2"]')).not.toBeNull();
    expect(works.p2!.rest).toEqual({ key: 39_003_001, seq: 0 });
    expect(works.p2!.resting()).toBe(true);
    expect(parallel.mock.calls.some((c) => (c[0] as string[]).some((v) => v.startsWith('work:')))).toBe(false);
    const pane = document.querySelector('[data-pane="p2"]')!;
    expect(pane.getAttribute('aria-label')).toBe('Pane 2 of 2, Synthetic work, follows the verse');
    expect(pane.querySelector('.sv-place')!.textContent).toBe('Section 5');
    expect([...pane.querySelectorAll('select option')].map((o) => o.textContent)).toContain('Synthetic work');
  });

  it('its source picker shows the work as chosen, never "work:12 (not installed)" (QA2 #2)', async () => {
    setup(3, withWork());
    await flush();
    const select = document.querySelector<HTMLSelectElement>('[data-pane="p2"] select.sv-source')!;
    expect(select.value).toBe('work:12');
    expect(select.selectedOptions[0]?.textContent).toBe('Synthetic work');
    expect([...select.querySelectorAll('option')].some((o) => /not installed/.test(o.textContent ?? ''))).toBe(false);
  });

  it('the work chooser gives the focus back to the source picker when it closes (QA2 #9)', async () => {
    setup(3);
    await flush();
    const select = document.querySelector<HTMLSelectElement>('[data-pane="p2"] select.sv-source')!;
    act(() => {
      fireEvent.change(select, { target: { value: 'work:choose' } });
    });
    const chooser = document.querySelector<HTMLButtonElement>('[data-chooser]')!;
    chooser.focus();
    act(() => chooser.click());
    (document.activeElement as HTMLElement | null)?.blur();
    await act(async () => new Promise((r) => requestAnimationFrame(() => r(undefined))));
    expect(document.activeElement).toBe(document.querySelector('[data-pane="p2"] select.sv-source'));
  });

  it('the work chooser gives the focus back within its own reader (pane ids repeat in every split view)', async () => {
    setup(3);
    setup(3);
    await flush();
    const selects = [...document.querySelectorAll<HTMLSelectElement>('[data-pane="p2"] select.sv-source')];
    expect(selects).toHaveLength(2);
    act(() => {
      fireEvent.change(selects[1]!, { target: { value: 'work:choose' } });
    });
    act(() => document.querySelector<HTMLButtonElement>('[data-chooser]')!.click());
    (document.activeElement as HTMLElement | null)?.blur();
    await act(async () => new Promise((r) => requestAnimationFrame(() => r(undefined))));
    expect(selects.indexOf(document.activeElement as HTMLSelectElement)).toBe(1);
  });

  it('reading freely keeps the section shown; ‹ › decouple a following pane and step its sections', async () => {
    const { save, rerender } = setup(3, withWork());
    await flush();
    act(() => command.current!({ kind: 'toggleCoupled', pane: 'p2' }));
    expect((save.mock.calls.at(-1)![0] as SplitState).panes.p2).toEqual({ source: 'work:12', mode: 'read', coupled: false, section: 5 });
    rerender(3, withWork());
    await flush();
    act(() => {
      document.querySelector<HTMLButtonElement>('[data-pane="p2"] [aria-label="Next section in this pane"]')!.click();
    });
    expect((save.mock.calls.at(-1)![0] as SplitState).panes.p2).toEqual({ source: 'work:12', mode: 'read', coupled: false, section: 5 });
    await flush();
    expect(works.p2!.nav).toEqual({ delta: 1, seq: 1 });
  });

  it('is not marked against a base edition ("not marked"), and its menu has no reading modes', async () => {
    const { DEFAULT_OPTIONS } = await import('../../../core/diff/words');
    setup(3, withWork(), { base: 'KJV', options: DEFAULT_OPTIONS });
    await flush();
    const badge = document.querySelector('[data-pane="p2"] .rd-diff-badge')!;
    expect(badge.textContent).toBe('not marked');
    expect(badge.getAttribute('title')).toBe('Works are not compared with the base edition.');
    const { paneMenu } = await import('./menus');
    const { nodes } = paneMenu(withWork(), 'p2', null, (k) => k);
    expect(nodes.some((n) => n.type === 'item' && n.id.startsWith('mode-'))).toBe(false);
  });
});

