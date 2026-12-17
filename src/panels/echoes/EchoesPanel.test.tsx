// @vitest-environment happy-dom
/**
 * Echoes panel (FEATURES B21b): asks for a paragraph or a note selection, groups the echoes by
 * author, switches to the timeline, opens an echo in a work panel beside the source, pages with
 * "more", and speaks German, English and Polish. Entry points: the work reader's margin button and
 * context-menu item, the note editor's selection.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../app/store';
import type { PanelProps } from '../registry';
import type { Echo } from '../../ipc/echoes';

const h = vi.hoisted(() => ({
  calls: [] as { cmd: string; args: Record<string, unknown> }[],
  opened: [] as { kind: string; params: Record<string, unknown>; opts: unknown }[],
  beside: [] as unknown[][],
}));
const echo = (blockId: number, author: string | null, year: number | null, score: number): Echo => ({
  workId: blockId * 10,
  workTitle: `Work ${blockId}`,
  author,
  year,
  lang: 'en',
  sectionId: blockId,
  sectionTitle: `Chapter ${blockId}`,
  blockId,
  excerpt: { text: `Excerpt ${blockId}`, highlightStart: 0, highlightEnd: 7, cutStart: true, cutEnd: true },
  score,
  sharedRefs: blockId === 1 ? [{ canonFrom: 43001001, canonTo: 43001001 }] : [],
  sharedTerms: blockId === 1 ? ['satisfaction'] : [],
});
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, args: Record<string, unknown>) => {
    h.calls.push({ cmd, args });
    if (cmd === 'work_echoes' || cmd === 'text_echoes') {
      const cursor = args.cursor as number;
      const echoes = cursor === 0 ? [echo(1, 'Johann Crell', 1631, 0.81), echo(2, 'Fausto Sozzini', 1594, 0.9), echo(3, 'Johann Crell', 1650, 0.7)] : [echo(4, null, null, 0.5)];
      return {
        source: cmd === 'work_echoes' ? { workId: 7, workTitle: 'Racovian Catechism', author: 'Valentin Smalcius', year: 1609, sectionId: 70, blockId: 700 } : null,
        lang: 'en',
        scopeWorks: (args.scope as { kind: string }).kind === 'all' ? null : 1,
        noMeaning: false,
        echoes,
        next: cursor === 0 ? 3 : null,
        ms: 1,
      };
    }
    return null;
  },
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => undefined }));
vi.mock('../../app/workspaceApi', async (orig) => ({
  ...(await orig<typeof import('../../app/workspaceApi')>()),
  openPanel: (kind: string, params: Record<string, unknown>, opts: unknown) => h.opened.push({ kind, params, opts }),
  openWorkBeside: (...args: unknown[]) => {
    h.beside.push(args);
    return 'work-beside';
  },
}));
Object.assign(window, { __TAURI_INTERNALS__: {} });

const { EchoesPanel } = await import('./EchoesPanel');
const { openBlockEchoes, openTextEchoes } = await import('./open');
const props = (params: Record<string, unknown>, updateParameters = vi.fn()) =>
  ({ params, api: { id: 'e', title: 'e', updateParameters, onDidParametersChange: () => ({ dispose() {} }) } }) as unknown as PanelProps;
const echoCalls = () => h.calls.filter((c) => c.cmd === 'work_echoes' || c.cmd === 'text_echoes');
const authors = () => [...document.querySelectorAll('.ech-author-name')].map((n) => n.firstChild?.textContent);

beforeEach(() => {
  h.calls = [];
  h.opened = [];
  h.beside = [];
  useSettings.setState({ uiLang: 'en' });
});
afterEach(() => cleanup());

describe('echoes panel', () => {
  it('asks for the paragraph and groups the echoes by author, best first', async () => {
    render(<EchoesPanel {...props({ workId: 7, blockId: 700, group: 'A' })} />);
    await waitFor(() => expect(document.querySelectorAll('.ech-card')).toHaveLength(3));
    expect(echoCalls()).toEqual([{ cmd: 'work_echoes', args: { workId: 7, blockId: 700, scope: { kind: 'all' }, sameAuthor: false, cursor: 0, limit: 10 } }]);
    expect(screen.getByText('Racovian Catechism')).toBeTruthy();
    expect(authors()).toEqual(['Fausto Sozzini', 'Johann Crell']);
    // Why: shared references and terms; similarity; the excerpt is shown cut.
    expect(screen.getByText('John 1:1')).toBeTruthy();
    expect(screen.getByText('satisfaction')).toBeTruthy();
    expect(screen.getByText('81% similar')).toBeTruthy();
    expect(document.querySelector('.ech-card[data-block="1"] .ech-excerpt')?.textContent).toBe('…Excerpt 1…');
  });

  it('orders on the timeline: before and after the source work', async () => {
    const update = vi.fn();
    const { rerender } = render(<EchoesPanel {...props({ workId: 7, blockId: 700 }, update)} />);
    await waitFor(() => expect(document.querySelectorAll('.ech-card')).toHaveLength(3));
    fireEvent.click(screen.getByRole('radio', { name: 'Timeline' }));
    expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ order: 'timeline' }));
    rerender(<EchoesPanel {...props({ workId: 7, blockId: 700, order: 'timeline' }, update)} />);
    expect([...document.querySelectorAll('.ech-era')].map((e) => (e as HTMLElement).dataset.era)).toEqual(['before', 'after']);
    expect(screen.getByText('Before – earlier than 1609')).toBeTruthy();
    expect(screen.getByText('After – later than 1609')).toBeTruthy();
    // A new order does not ask again.
    expect(echoCalls()).toHaveLength(1);
  });

  it('includes the same author on request and asks again', async () => {
    const update = vi.fn();
    const { rerender } = render(<EchoesPanel {...props({ workId: 7, blockId: 700 }, update)} />);
    await waitFor(() => expect(echoCalls()).toHaveLength(1));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Include other works by the same author' }));
    expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ sameAuthor: true }));
    rerender(<EchoesPanel {...props({ workId: 7, blockId: 700, sameAuthor: true }, update)} />);
    await waitFor(() => expect(echoCalls()).toHaveLength(2));
    expect(echoCalls()[1]!.args.sameAuthor).toBe(true);
  });

  it('opens an echo in a work panel beside the source and keeps using it', async () => {
    const update = vi.fn();
    render(<EchoesPanel {...props({ workId: 7, blockId: 700, group: 'B' }, update)} />);
    await waitFor(() => expect(document.querySelectorAll('.ech-card')).toHaveLength(3));
    const sources = [...document.querySelectorAll<HTMLButtonElement>('.ech-source')];
    expect(sources[0]!.title).toBe('Open the work at this paragraph');
    fireEvent.click(sources[0]!);
    expect(h.beside[0]).toEqual([null, 20, 2, 'B']);
    expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ linked: 'work-beside' }));
    fireEvent.click(sources[1]!);
    expect(h.beside[1]![0]).toBe('work-beside');
  });

  it('"more" asks from the cursor and appends', async () => {
    render(<EchoesPanel {...props({ workId: 7, blockId: 700 })} />);
    fireEvent.click(await screen.findByRole('button', { name: 'More echoes' }));
    await waitFor(() => expect(document.querySelectorAll('.ech-card')).toHaveLength(4));
    expect(echoCalls()[1]!.args.cursor).toBe(3);
    expect(screen.queryByRole('button', { name: 'More echoes' })).toBeNull();
    expect(screen.getByText('Unknown author')).toBeTruthy();
  });

  it('a note selection asks with its text and language; no author choice', async () => {
    render(<EchoesPanel {...props({ text: 'Christ died for us', lang: 'de', scope: { kind: 'work', workId: 3 }, scopeLabel: 'Third' })} />);
    await waitFor(() => expect(document.querySelectorAll('.ech-card')).toHaveLength(3));
    expect(echoCalls()[0]).toEqual({ cmd: 'text_echoes', args: { text: 'Christ died for us', lang: 'de', scope: { kind: 'work', workId: 3 }, cursor: 0, limit: 10 } });
    expect(screen.getByText('Christ died for us')).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByText('Third', { selector: '.ech-chip-text' })).toBeTruthy();
  });

  it('without a source it explains and asks nothing', () => {
    render(<EchoesPanel {...props({})} />);
    expect(screen.getByText(/Choose a paragraph in a work/)).toBeTruthy();
    expect(echoCalls()).toEqual([]);
  });

  it.each([
    ['de', 'Anklänge', 'Zeitleiste', 'Weitere Anklänge', '81 % ähnlich'],
    ['en', 'Echoes', 'Timeline', 'More echoes', '81% similar'],
    ['pl', 'Echa', 'Oś czasu', 'Więcej ech', 'Podobieństwo 81%'],
  ] as const)('speaks %s', async (lang, title, timeline, more, score) => {
    useSettings.setState({ uiLang: lang });
    render(<EchoesPanel {...props({ workId: 7, blockId: 700 })} />);
    await waitFor(() => expect(document.querySelectorAll('.ech-card')).toHaveLength(3));
    expect(screen.getByText(title, { selector: '.panel-title' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: timeline })).toBeTruthy();
    expect(screen.getByRole('button', { name: more })).toBeTruthy();
    expect(screen.getByText(score)).toBeTruthy();
  });
});

describe('entry points', () => {
  it('a paragraph and a note selection open (or reuse) the echoes panel', () => {
    openBlockEchoes(7, 700);
    expect(h.opened[0]).toMatchObject({ kind: 'echoes', params: { workId: 7, blockId: 700, text: null }, opts: { reuse: true } });
    openTextEchoes('  grace  ', 'pl');
    expect(h.opened[1]).toMatchObject({ kind: 'echoes', params: { workId: null, blockId: null, text: 'grace', lang: 'pl', cut: false } });
    openTextEchoes('x'.repeat(2500), 'en');
    expect((h.opened[2]!.params.text as string).length).toBe(2000);
    expect(h.opened[2]!.params.cut).toBe(true);
    // A blank selection opens nothing.
    openTextEchoes('   ', 'en');
    expect(h.opened).toHaveLength(3);
  });

  it('the work reader offers echoes in the paragraph menu and as a margin button', async () => {
    await import('../work/ctxItems');
    const { itemsFor } = await import('../../app/contextmenu/registry');
    const target = { kind: 'workBlock' as const, workId: 7, blockId: 700, title: 'Racovian Catechism' };
    const item = itemsFor(target, undefined).find((i) => i.id === 'workBlock.echoes');
    expect(item?.label).toBe('ctx.work.echoes');
    (item!.run as (t: typeof target) => void)(target);
    expect(h.opened.at(-1)).toMatchObject({ kind: 'echoes', params: { workId: 7, blockId: 700 } });

    const { SectionView } = await import('../work/WorkText');
    const onEchoes = vi.fn();
    const block = (id: number, kind: string, text: string) => ({ id, kind, level: null, text, marks: [], refs: [], ordinal: id });
    const section = { section: { id: 1, parentId: null, ordinal: 1, level: 1, title: 'One' }, prevId: null, nextId: null, blocks: [block(1, 'h', 'Heading'), block(2, 'p', 'A paragraph.')], footnotes: [], glossary: [] };
    render(<SectionView section={section as never} idPrefix="w" targetBlock={null} handlers={{} as never} onEchoes={onEchoes} echoesLabel="Echoes in the library" />);
    const buttons = screen.getAllByRole('button', { name: 'Echoes in the library' });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]!);
    expect(onEchoes).toHaveBeenCalledWith(expect.objectContaining({ id: 2 }));
  });
});
