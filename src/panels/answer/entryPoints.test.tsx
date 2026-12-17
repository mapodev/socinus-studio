// @vitest-environment happy-dom
/** Entry points "Ask this author / this work / these works" open the answer panel scoped. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../app/store';
import type { PanelProps } from '../registry';
import type { WorkInfo } from '../../ipc/api';

const h = vi.hoisted(() => ({ opened: [] as { kind: string; params: Record<string, unknown>; opts: unknown }[] }));
const work = (id: number, author: string | null, lang = 'en', title = `Work ${id}`, yearOrig: number | null = 1600 + id): WorkInfo => ({
  id,
  slug: `w${id}`,
  lang,
  title,
  author,
  yearOrig,
  edition: null,
  status: 'fertig',
});
const WORKS = [work(1, 'Fausto Sozzini', 'en', 'De Jesu Christo servatore'), work(2, 'Fausto Sozzini'), work(3, 'Johann Crell'), work(4, null)];

vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, args: Record<string, unknown>) => {
    if (cmd === 'list_works') return WORKS;
    if (cmd === 'entity_author') return { name: args.name, works: WORKS.filter((w) => w.author === args.name), yearFrom: 1601, yearTo: 1602, books: [], totalRefs: 0 };
    if (cmd === 'entity_work') return { work: WORKS[0], sectionCount: 3, toc: [], books: [], totalRefs: 0, topVerses: [], editions: [] };
    // Lists everywhere else (module shelf, catalogues).
    return [];
  },
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => undefined }));
vi.mock('../../app/workspaceApi', async (orig) => ({
  ...(await orig<typeof import('../../app/workspaceApi')>()),
  openPanel: (kind: string, params: Record<string, unknown>, opts: unknown) => h.opened.push({ kind, params, opts }),
}));
Object.assign(window, { __TAURI_INTERNALS__: {} });

const { askAbout } = await import('./askScope');
const { LibraryPanel } = await import('../library/LibraryPanel');
const { EntityPanel } = await import('../entity/EntityPanel');
const props = (params: Record<string, unknown>) => ({ params, api: { id: 'p', title: 'p', updateParameters: vi.fn(), onDidParametersChange: () => ({ dispose() {} }) } }) as unknown as PanelProps;
const answers = () => h.opened.filter((o) => o.kind === 'answer');

beforeEach(() => {
  h.opened = [];
  useSettings.setState({ uiLang: 'en' });
});
afterEach(() => cleanup());

describe('askAbout', () => {
  it('opens (or reuses) the answer panel with the scope and its chip label', () => {
    askAbout({ kind: 'work', workId: 3 }, 'Third');
    expect(answers()).toHaveLength(1);
    const { params, opts } = answers()[0]!;
    expect(params).toMatchObject({ scope: { kind: 'work', workId: 3 }, scopeLabel: 'Third' });
    expect(typeof params.nav).toBe('number');
    expect(opts).toEqual({ reuse: true });
  });
});

describe('library', () => {
  it('"Ask this author" on an author group', async () => {
    render(<LibraryPanel {...props({ lang: '' })} />);
    const buttons = await screen.findAllByRole('button', { name: 'Ask this author' });
    // Anonymous works have no author button.
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[0]!);
    expect(answers().at(-1)!.params).toMatchObject({ scope: { kind: 'author', author: 'Fausto Sozzini' }, scopeLabel: 'Fausto Sozzini' });
  });

  it('"Ask these works" only for a narrowing filter, scoped to the works shown', async () => {
    render(<LibraryPanel {...props({ lang: '', author: 'Fausto Sozzini', nav: 1 })} />);
    const ask = await screen.findByRole('button', { name: 'Ask these works' });
    fireEvent.click(ask);
    expect(answers().at(-1)!.params).toMatchObject({ scope: { kind: 'works', workIds: [1, 2] } });
    cleanup();
    render(<LibraryPanel {...props({ lang: '' })} />);
    await screen.findAllByRole('button', { name: 'Ask this author' });
    expect(screen.queryByRole('button', { name: 'Ask these works' })).toBeNull();
  });
});

describe('entity pages', () => {
  it('"Ask this author" on the author page', async () => {
    render(<EntityPanel {...props({ kind: 'author', id: 'Johann Crell' })} />);
    fireEvent.click(await screen.findByRole('button', { name: /Ask this author/ }));
    expect(answers().at(-1)!.params).toMatchObject({ scope: { kind: 'author', author: 'Johann Crell' }, scopeLabel: 'Johann Crell' });
  });

  it('"Ask this work" on the work page', async () => {
    render(<EntityPanel {...props({ kind: 'work', id: '1' })} />);
    fireEvent.click(await screen.findByRole('button', { name: /Ask this work/ }));
    await waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0]!.params).toMatchObject({ scope: { kind: 'work', workId: 1 }, scopeLabel: 'De Jesu Christo servatore' });
  });
});

describe('palette', () => {
  it('asks the whole library (drops the scope of a reused panel)', async () => {
    const { askItems } = await import('./palette');
    askItems('ask: is Christ God')[0]!.run();
    expect(answers().at(-1)!.params).toMatchObject({ question: 'is Christ God', scope: null, scopeLabel: null });
  });
});
