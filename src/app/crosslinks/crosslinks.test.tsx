// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { translate, type UiLang } from '../i18n';
import { useLinks, useSettings, type Passage } from '../store';
import { useUi } from '../ui';
import type { Chain, ChainHit, ChainInput, CrossLink, LinkInput, MemberInput } from '../../ipc/api';

const JOHN_1_1 = 43_001_001;
const GEN_1_1 = 1_001_001;
const PHIL_2_6 = 50_002_006;

const LINKS: CrossLink[] = [
  { id: 1, from: [JOHN_1_1, JOHN_1_1], to: [GEN_1_1, GEN_1_1], kind: 'theme', label: 'Im Anfang', note: '', createdAt: 0, updatedAt: 0 },
  { id: 2, from: [PHIL_2_6, PHIL_2_6], to: [JOHN_1_1, JOHN_1_1], kind: '', label: '', note: 'Gestalt Gottes', createdAt: 0, updatedAt: 0 },
];
let CHAIN: Chain;
const hitsOf = (from: number, to: number): ChainHit[] =>
  CHAIN.members.flatMap((m, index) => (m.range[0] <= to && m.range[1] >= from ? [{ chainId: CHAIN.id, title: CHAIN.title, memberId: m.id, range: m.range, index, total: CHAIN.members.length }] : []));

const { calls, log } = vi.hoisted(() => {
  const calls: { fn: string; args: unknown[] }[] = [];
  const log =
    <T,>(fn: string, result: (...args: never[]) => T) =>
    (...args: unknown[]) => {
      calls.push({ fn, args });
      return Promise.resolve(result(...(args as never[])));
    };
  return { calls, log };
});

vi.mock('../../ipc/api', async (orig) => ({
  ...(await orig<typeof import('../../ipc/api')>()),
  inTauri: () => true,
  crosslinksApi: {
    at: (from: number, to: number) => Promise.resolve({ links: LINKS.filter((l) => (l.from[0] <= to && l.from[1] >= from) || (l.to[0] <= to && l.to[1] >= from)), truncated: false }),
    chainsAt: (from: number, to: number) => Promise.resolve(hitsOf(from, to)),
    create: log('create', (input: LinkInput) => ({ link: { ...LINKS[0]!, ...input, id: 9 }, created: input.to[0] !== GEN_1_1 })),
    update: log('update', (_id: number, input: LinkInput) => ({ ...LINKS[0]!, ...input })),
    delete: log('delete', () => undefined),
    chains: () => Promise.resolve([{ id: CHAIN.id, title: CHAIN.title, intro: '', memberCount: CHAIN.members.length, updatedAt: 0 }]),
    chain: () => Promise.resolve(CHAIN),
    createChain: log('createChain', (input: ChainInput) => ({ ...CHAIN, id: 5, title: input.title })),
    addMember: log('addMember', (_id: number, _m: MemberInput) => CHAIN),
    updateMember: log('updateMember', () => CHAIN),
    deleteMember: log('deleteMember', () => CHAIN),
    reorder: log('reorder', () => CHAIN),
    updateChain: log('updateChain', () => CHAIN),
    exportChain: log('exportChain', () => '/tmp/Kette.szchain'),
  },
}));

const { LinkDialog } = await import('./LinkDialog');
const { openLinkDialog, useChainWalk, useLinkDialog } = await import('./store');
const { OwnLinks, OwnLinksCard } = await import('./OwnLinks');
const { ChainsView } = await import('./ChainsView');
const { ChainBar } = await import('./ChainBar');

const tr = (lang: UiLang, key: string, vars?: Record<string, string | number>) => translate(lang, key, vars);
const LANGS: UiLang[] = ['de', 'en', 'pl'];

beforeEach(() => {
  calls.length = 0;
  CHAIN = {
    id: 3,
    title: 'Unterordnung',
    intro: '',
    createdAt: 0,
    updatedAt: 0,
    members: [
      { id: 30, range: [JOHN_1_1, JOHN_1_1], note: '' },
      { id: 31, range: [PHIL_2_6, PHIL_2_6], note: 'Gestalt' },
      { id: 32, range: [46_015_028, 46_015_028], note: '' },
    ],
  };
  useSettings.setState({ uiLang: 'de' });
  useLinkDialog.setState({ request: null });
  useChainWalk.setState({ chainId: null });
  useUi.setState({ notice: null });
});
afterEach(cleanup);

describe('"Link to…" dialog', () => {
  it('links a typed passage in DE, EN and PL', async () => {
    const typed: Record<UiLang, string> = { de: 'Joh 1,1-3', en: 'John 1:1-3', pl: 'J 1,1-3' };
    for (const lang of LANGS) {
      calls.length = 0;
      useSettings.setState({ uiLang: lang });
      act(() => openLinkDialog({ from: [PHIL_2_6, PHIL_2_6] }));
      render(createElement(LinkDialog));
      expect(screen.getByRole('dialog', { name: tr(lang, 'xlink.linkToTitle') })).toBeTruthy();
      fireEvent.change(screen.getByPlaceholderText(tr(lang, 'xlink.toHint')), { target: { value: typed[lang] } });
      fireEvent.change(screen.getByRole('combobox'), { target: { value: 'fulfilment' } });
      fireEvent.change(screen.getByLabelText(tr(lang, 'xlink.label')), { target: { value: ' Logos ' } });
      fireEvent.click(screen.getByRole('button', { name: tr(lang, 'xlink.save') }));
      await waitFor(() => expect(calls.find((c) => c.fn === 'create')).toBeTruthy());
      expect(calls.find((c) => c.fn === 'create')!.args[0]).toEqual({ from: [PHIL_2_6, PHIL_2_6], to: [JOHN_1_1, 43_001_003], kind: 'fulfilment', label: 'Logos', note: '' });
      await waitFor(() => expect(useLinkDialog.getState().request).toBeNull());
      expect(useUi.getState().notice?.text).toBe(tr(lang, 'xlink.saved'));
      cleanup();
    }
  });

  it('refuses a missing or the same passage and reports an existing link', async () => {
    act(() => openLinkDialog({ from: [JOHN_1_1, JOHN_1_1] }));
    render(createElement(LinkDialog));
    const input = screen.getByPlaceholderText(tr('de', 'xlink.toHint'));
    fireEvent.change(input, { target: { value: 'irgendwas' } });
    fireEvent.click(screen.getByRole('button', { name: tr('de', 'xlink.save') }));
    expect(await screen.findByText(tr('de', 'xlink.badTarget'))).toBeTruthy();
    fireEvent.change(input, { target: { value: 'Joh 1,1' } });
    fireEvent.click(screen.getByRole('button', { name: tr('de', 'xlink.save') }));
    expect(await screen.findByText(tr('de', 'xlink.same'))).toBeTruthy();
    expect(calls).toEqual([]);
    fireEvent.change(input, { target: { value: '1Mo 1,1' } });
    fireEvent.click(screen.getByRole('button', { name: tr('de', 'xlink.save') }));
    await waitFor(() => expect(useUi.getState().notice?.text).toBe(tr('de', 'xlink.exists')));
  });

  it('takes the target from a verse clicked in another reader', async () => {
    useLinks.getState().setPassage('B', { book: 1, chapter: 2 });
    act(() => openLinkDialog({ from: [JOHN_1_1, JOHN_1_1] }));
    render(createElement(LinkDialog));
    fireEvent.click(screen.getByRole('button', { name: tr('de', 'xlink.pick') }));
    expect(screen.getByText(tr('de', 'xlink.picking'))).toBeTruthy();
    act(() => useLinks.getState().setPassage('B', { book: 1, chapter: 1, verse: 1 } as Passage));
    await waitFor(() => expect((screen.getByPlaceholderText(tr('de', 'xlink.toHint')) as HTMLInputElement).value).not.toBe(''));
    expect(screen.queryByText(tr('de', 'xlink.picking'))).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: tr('de', 'xlink.save') }));
    await waitFor(() => expect(calls.find((c) => c.fn === 'create')?.args[0]).toMatchObject({ to: [GEN_1_1, GEN_1_1] }));
  });

  it('keeps what is typed until a new request starts it over', async () => {
    act(() => openLinkDialog({ from: [JOHN_1_1, JOHN_1_1] }));
    const { container } = render(createElement(LinkDialog));
    const label = () => screen.getByLabelText(tr('de', 'xlink.label')) as HTMLInputElement;
    const target = () => screen.getByPlaceholderText(tr('de', 'xlink.toHint')) as HTMLInputElement;
    fireEvent.change(target(), { target: { value: '1Mo 1,1' } });
    fireEvent.change(label(), { target: { value: 'Anfang' } });
    // other state of the app changes: the dialog stays as typed
    act(() => useSettings.setState({ fontSize: (useSettings.getState().fontSize ?? 16) + 1 }));
    expect([target().value, label().value]).toEqual(['1Mo 1,1', 'Anfang']);
    act(() => openLinkDialog({ from: LINKS[0]!.from, editing: LINKS[0]! }));
    expect(container.querySelector('.xl-from')?.textContent).toBe('Joh 1,1');
    expect([target().value, label().value]).toEqual(['1Mo 1,1', 'Im Anfang']);
    act(() => openLinkDialog({ from: [PHIL_2_6, PHIL_2_6] }));
    expect([target().value, label().value]).toEqual(['', '']);
  });

  it('edits an existing link', async () => {
    act(() => openLinkDialog({ from: LINKS[0]!.from, editing: LINKS[0]! }));
    render(createElement(LinkDialog));
    expect(screen.getByRole('dialog', { name: tr('de', 'xlink.editTitle') })).toBeTruthy();
    expect((screen.getByLabelText(tr('de', 'xlink.label')) as HTMLInputElement).value).toBe('Im Anfang');
    fireEvent.change(screen.getByLabelText(tr('de', 'xlink.note')), { target: { value: 'neu' } });
    fireEvent.click(screen.getByRole('button', { name: tr('de', 'xlink.save') }));
    await waitFor(() => expect(calls.find((c) => c.fn === 'update')?.args).toEqual([1, { from: [JOHN_1_1, JOHN_1_1], to: [GEN_1_1, GEN_1_1], kind: 'theme', label: 'Im Anfang', note: 'neu' }]));
  });
});

describe('"Mine" in the cross-references panel', () => {
  it('lists own links at both ends with the chain place, in DE, EN and PL', async () => {
    for (const lang of LANGS) {
      useSettings.setState({ uiLang: lang });
      const { container } = render(createElement(OwnLinks, { from: JOHN_1_1, to: JOHN_1_1, group: 'A' }));
      expect(screen.getByText(tr(lang, 'xlink.mine'))).toBeTruthy();
      await waitFor(() => expect(container.querySelectorAll('.xl-item').length).toBe(2));
      expect(screen.getByText(tr(lang, 'xlink.kind.theme'))).toBeTruthy();
      expect(screen.getByText(tr(lang, 'xlink.incoming'))).toBeTruthy();
      expect(await screen.findByText(tr(lang, 'chain.position', { n: 1, m: 3 }))).toBeTruthy();
      cleanup();
    }
  });

  it('goes to the other end, deletes, opens the dialog and walks the chain', async () => {
    const { container } = render(createElement(OwnLinks, { from: JOHN_1_1, to: JOHN_1_1, group: 'A' }));
    await waitFor(() => expect(container.querySelectorAll('.xl-item').length).toBe(2));
    fireEvent.click(container.querySelector('[data-xlink="2"] .xl-go')!);
    expect(useLinks.getState().passage.A).toEqual({ book: 50, chapter: 2, verse: 6 });
    fireEvent.click(container.querySelector('[data-xlink="1"] .xl-delete')!);
    await waitFor(() => expect(calls.find((c) => c.fn === 'delete')?.args).toEqual([1]));
    fireEvent.click(screen.getByRole('button', { name: tr('de', 'xlink.linkTo') }));
    expect(useLinkDialog.getState().request?.from).toEqual([JOHN_1_1, JOHN_1_1]);
    fireEvent.click(await screen.findByRole('button', { name: tr('de', 'chain.next') }));
    await waitFor(() => expect(useLinks.getState().passage.A).toEqual({ book: 50, chapter: 2, verse: 6 }));
    expect(useChainWalk.getState().chainId).toBe(3);
  });
});

describe('chains view', () => {
  it('creates, edits, reorders and appends', async () => {
    let open: number | null = null;
    const view = (id: number | null) => createElement(ChainsView, { current: [JOHN_1_1, JOHN_1_1], group: 'A', chainId: id, onOpen: (x: number | null) => (open = x) });
    const { rerender, container } = render(view(null));
    expect(await screen.findByText(CHAIN.title)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(tr('de', 'chain.newTitle')), { target: { value: 'Neue Kette' } });
    fireEvent.click(screen.getByRole('button', { name: tr('de', 'chain.create') }));
    await waitFor(() => expect(open).toBe(5));
    expect(calls.find((c) => c.fn === 'createChain')?.args).toEqual([{ title: 'Neue Kette' }]);

    rerender(view(3));
    await waitFor(() => expect(container.querySelectorAll('.ch-member').length).toBe(3));
    fireEvent.click(container.querySelector('[data-member="30"] .ch-down')!);
    await waitFor(() => expect(calls.find((c) => c.fn === 'reorder')?.args).toEqual([3, [31, 30, 32]]));
    fireEvent.change(screen.getByLabelText(tr('de', 'chain.addTyped')), { target: { value: 'Joh 3,16' } });
    fireEvent.click(screen.getByRole('button', { name: tr('de', 'chain.addTyped') }));
    await waitFor(() => expect(calls.find((c) => c.fn === 'addMember')?.args).toEqual([3, { range: [43_003_016, 43_003_016] }]));
    const note = container.querySelector('[data-member="31"] .ch-note') as HTMLTextAreaElement;
    fireEvent.change(note, { target: { value: 'Gestalt Gottes' } });
    fireEvent.blur(note);
    await waitFor(() => expect(calls.find((c) => c.fn === 'updateMember')?.args).toEqual([31, { range: [PHIL_2_6, PHIL_2_6], note: 'Gestalt Gottes' }]));
    fireEvent.click(screen.getByRole('button', { name: tr('de', 'chain.walk') }));
    expect(useLinks.getState().passage.A).toEqual({ book: 43, chapter: 1, verse: 1 });
    fireEvent.click(screen.getByRole('button', { name: tr('de', 'chain.export') }));
    expect(await screen.findByText(tr('de', 'chain.exported', { path: '/tmp/Kette.szchain' }))).toBeTruthy();
  });
});

describe('chain bar of the reader', () => {
  it('shows "n of m" in DE, EN and PL and steps to the next passage', async () => {
    for (const lang of LANGS) {
      useSettings.setState({ uiLang: lang });
      const go = vi.fn();
      render(createElement(ChainBar, { passage: { book: 50, chapter: 2, verse: 6 }, go }));
      expect(await screen.findByText(tr(lang, 'chain.position', { n: 2, m: 3 }))).toBeTruthy();
      expect(screen.getByText(CHAIN.title)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: tr(lang, 'chain.next') }));
      await waitFor(() => expect(go).toHaveBeenCalledWith({ book: 46, chapter: 15, verse: 28 }));
      fireEvent.click(screen.getByRole('button', { name: tr(lang, 'chain.prev') }));
      await waitFor(() => expect(go).toHaveBeenCalledWith({ book: 43, chapter: 1, verse: 1 }));
      cleanup();
    }
  });

  it('stays hidden outside a chain and for a whole chapter', async () => {
    const { container, rerender } = render(createElement(ChainBar, { passage: { book: 1, chapter: 1, verse: 1 }, go: vi.fn() }));
    await new Promise((r) => setTimeout(r, 20));
    expect(container.querySelector('.rd-chainbar')).toBeNull();
    rerender(createElement(ChainBar, { passage: { book: 50, chapter: 2 }, go: vi.fn() }));
    await new Promise((r) => setTimeout(r, 20));
    expect(container.querySelector('.rd-chainbar')).toBeNull();
  });
});

describe('hover card of a passage', () => {
  it('lists own links and the chain place in DE, EN and PL', async () => {
    for (const lang of LANGS) {
      useSettings.setState({ uiLang: lang });
      const { container } = render(createElement(OwnLinksCard, { from: JOHN_1_1, to: JOHN_1_1, group: 'A' }));
      expect(await screen.findByText(tr(lang, 'xlink.card'))).toBeTruthy();
      expect(container.querySelectorAll('.xl-card-row').length).toBe(2);
      expect(await screen.findByText(tr(lang, 'chain.position', { n: 1, m: 3 }))).toBeTruthy();
      cleanup();
    }
  });

  it('shows nothing for a passage without own links, or across books', async () => {
    const { container, rerender } = render(createElement(OwnLinksCard, { from: 19_023_001, to: 19_023_001, group: 'A' }));
    await new Promise((r) => setTimeout(r, 20));
    expect(container.innerHTML).toBe('');
    rerender(createElement(OwnLinksCard, { from: GEN_1_1, to: JOHN_1_1, group: 'A' }));
    await new Promise((r) => setTimeout(r, 20));
    expect(container.innerHTML).toBe('');
  });
});
