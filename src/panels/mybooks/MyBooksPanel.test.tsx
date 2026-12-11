// @vitest-environment happy-dom
/**
 * Release 0.3.1 shipped with the shelf replaying one-shot requests it kept in its saved panel
 * parameters (`drop` = absolute paths of dropped files, `add` = open the dialog, `paste` = book
 * from the clipboard, `nav`): on every start old paths went to `books_create` again, Rust refused
 * them (`[module:pick]`), the dialog opened by itself and the clipboard became a book (ADR 0009).
 * These tests mount the real shelf; only the Tauri boundary (`invoke`, events) is replaced.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PanelParams, PanelProps } from '../registry';

type Handler = (args: Record<string, unknown> | undefined) => unknown;

const ipc = vi.hoisted(() => ({
  handlers: {} as Record<string, Handler>,
  invoke: vi.fn(),
}));
vi.mock('@tauri-apps/api/core', async (orig) => ({
  ...(await orig<typeof import('@tauri-apps/api/core')>()),
  invoke: ipc.invoke,
}));
vi.mock('@tauri-apps/api/event', async (orig) => ({
  ...(await orig<typeof import('@tauri-apps/api/event')>()),
  listen: vi.fn(async () => () => undefined),
}));
Object.assign(window, { __TAURI_INTERNALS__: {} });

const { useSettings } = await import('../../app/store');
const { setDockApi } = await import('../../app/workspaceApi');
const { translate } = await import('../../app/i18n');
const { MyBooksPanel } = await import('./MyBooksPanel');
const { requestShelf, useShelfRequests } = await import('./requests');

/** Commands that read a file, open a dialog or read the clipboard: never without a user action. */
const ONE_SHOT_COMMANDS = ['books_create', 'books_pick', 'books_pick_many', 'books_from_clipboard'];

/** The exact parameters 0.3.1 saved (ModuleDrop: `{ drop, nav: Date.now() }`, menu: `{ add }` / `{ paste }`). */
const DROPPED = '/Users/t/ARTIEKLN UND BÜCHER/Trinität/NT Die Formen des Gestzes.docx';
const LEGACY: PanelParams = { group: null, drop: [DROPPED], nav: 1765400000000, add: 1765400000001, paste: 1765400000002 };

/** Rust's wording of the shelf's duplicate error (`ModuleError` displays as `[module:{code}] {detail}`). */
const DUPLICATE_ERROR = (() => {
  const rs = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../src-tauri/src/modules/personal.rs'), 'utf8');
  const detail = /ModuleError::new\("duplicate", "([^"]+)"\)/.exec(rs)?.[1];
  if (!detail) throw new Error('personal.rs no longer raises a `duplicate` error for books');
  return `[module:duplicate] ${detail}`;
})();

let nextId = 40;
const book = (path: string) => ({ id: ++nextId, title: path.split('/').pop(), stats: { truncated: 0 } });

/** Arguments of every call of `cmd`. */
const callsOf = (cmd: string) => ipc.invoke.mock.calls.filter(([c]) => c === cmd).map(([, a]) => a as Record<string, unknown>);
const oneShotCalls = () => ipc.invoke.mock.calls.filter(([c]) => ONE_SHOT_COMMANDS.includes(c as string));

/** Lets effects, promise chains and timers of the panel run (a generous wait). */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
  }
}

/** A dockview stand-in holding one shelf panel; `openPanel` merges into its params as dockview does. */
function fakeDock(params: PanelParams = {}) {
  const shelf = {
    id: 'mybooks-1',
    params: { ...params } as PanelParams,
    api: {
      component: 'mybooks',
      updateParameters: vi.fn((p: PanelParams) => {
        shelf.params = { ...shelf.params, ...p };
      }),
      setActive: vi.fn(),
    },
  };
  const addPanel = vi.fn();
  setDockApi({ panels: [shelf], activePanel: null, addPanel } as never);
  return { shelf, addPanel };
}

function mount(params: PanelParams = { group: null }) {
  const api = { id: 'mybooks-1', title: 'My books', updateParameters: vi.fn() };
  const props = { params, api } as unknown as PanelProps;
  const view = render(<MyBooksPanel {...props} />);
  return { api, view, props };
}

beforeEach(() => {
  useSettings.setState({ uiLang: 'de' });
  useShelfRequests.getState().take();
  ipc.handlers = {
    books_list: () => [],
    books_create: (a) => book(a!.path as string),
    books_pick: () => null,
    books_pick_many: () => null,
    books_from_clipboard: () => book('/clipboard'),
  };
  ipc.invoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
    const h = ipc.handlers[cmd];
    return h ? h(args) : null;
  });
});
afterEach(() => {
  cleanup();
  setDockApi(null);
  useShelfRequests.getState().take();
  vi.clearAllMocks();
});

describe('a session saved by 0.3.1 (legacy shelf parameters)', () => {
  it('does not import old drops, open the dialog or read the clipboard when the shelf mounts', async () => {
    mount({ ...LEGACY });
    await settle();
    expect(callsOf('books_list').length).toBeGreaterThan(0);
    expect(oneShotCalls()).toEqual([]);
  });

  it('removes drop, add, paste and nav from the saved parameters', async () => {
    const { api } = mount({ ...LEGACY });
    await settle();
    expect(api.updateParameters).toHaveBeenCalledWith({ drop: undefined, add: undefined, paste: undefined, nav: undefined });
  });

  it('does not replay them on a second mount with the same saved parameters either', async () => {
    const first = mount({ ...LEGACY });
    await settle();
    first.view.unmount();
    mount({ ...LEGACY });
    await settle();
    expect(oneShotCalls()).toEqual([]);
  });

  it('leaves parameters alone that are not one-shot requests', async () => {
    const { api } = mount({ group: null, select: 7 });
    await settle();
    expect(api.updateParameters).not.toHaveBeenCalled();
  });
});

describe('requests to the shelf (requestShelf)', () => {
  const A = '/Users/t/Predigten/Sabbat.docx';
  const B = '/Users/t/Predigten/Taufe.odt';

  it('imports each requested file exactly once', async () => {
    requestShelf({ kind: 'files', paths: [A, B] });
    mount();
    await settle();
    expect(callsOf('books_create').map((a) => a.path)).toEqual([A, B]);
  });

  it('does not import the files again after the shelf is unmounted and mounted again', async () => {
    requestShelf({ kind: 'files', paths: [A, B] });
    const first = mount();
    await settle();
    first.view.unmount();
    mount();
    await settle();
    expect(callsOf('books_create').map((a) => a.path)).toEqual([A, B]);
  });

  it('does not import the files again when the shelf renders again', async () => {
    requestShelf({ kind: 'files', paths: [A] });
    const { view, props } = mount();
    await settle();
    view.rerender(<MyBooksPanel {...props} params={{ group: 'A' }} />);
    await settle();
    expect(callsOf('books_create').map((a) => a.path)).toEqual([A]);
  });

  it('handles a request that arrives while the shelf is open once', async () => {
    mount();
    await settle();
    act(() => requestShelf({ kind: 'files', paths: [B] }));
    await settle();
    act(() => requestShelf({ kind: 'pick' }));
    await settle();
    expect(callsOf('books_create').map((a) => a.path)).toEqual([B]);
    expect(callsOf('books_pick_many')).toHaveLength(1);
  });

  it('never puts the request into the panel parameters the workspace saves', async () => {
    const { shelf } = fakeDock({ group: null });
    requestShelf({ kind: 'files', paths: [A] });
    requestShelf({ kind: 'pick' });
    requestShelf({ kind: 'paste' });
    for (const [params] of shelf.api.updateParameters.mock.calls) expect(params).toEqual({ group: null });
    expect(JSON.stringify(shelf.params)).not.toContain(A);
    expect(Object.keys(shelf.params)).toEqual(['group']);
    expect(shelf.api.setActive).toHaveBeenCalledTimes(3);
  });
});

describe('a file Rust no longer knows as chosen or dropped ([module:pick], ADR 0009)', () => {
  /** Remembered from an earlier run (decomposed, as Finder names it); the dialog returns it composed. */
  const OLD = '/Users/t/Vorträge/Trinität – Vortrag.docx'.normalize('NFD');
  const CHOSEN = OLD.normalize('NFC');

  it('opens the dialog at that file, imports the chosen file and opens the new book', async () => {
    const { addPanel } = fakeDock();
    ipc.handlers.books_create = (a) => {
      if (a!.path === OLD) throw '[module:pick] choose the document again';
      return { id: 77, title: 'Vortrag', stats: { truncated: 0 } };
    };
    ipc.handlers.books_pick = () => CHOSEN;
    requestShelf({ kind: 'files', paths: [OLD] });
    mount();
    await settle();
    expect(callsOf('books_pick')).toEqual([{ name: 'Documents', hint: OLD }]);
    expect(callsOf('books_create').map((a) => a.path)).toEqual([OLD, CHOSEN]);
    expect(addPanel).toHaveBeenCalledWith(expect.objectContaining({ component: 'book', params: expect.objectContaining({ moduleId: 77 }) }));
    expect(screen.queryByText(/erneut auswählen/)).toBeNull();
  });

  it('opens the multi-file dialog in the folder of the first file when several are unknown', async () => {
    const other = '/Users/t/Vorträge/Zweiter.txt';
    ipc.handlers.books_create = () => {
      throw '[module:pick] choose the document again';
    };
    requestShelf({ kind: 'files', paths: [OLD, other] });
    mount();
    await settle();
    expect(callsOf('books_pick_many')).toEqual([{ name: 'Documents', hint: OLD }]);
  });

  it('after a cancelled dialog offers to choose the file again instead of a dead end', async () => {
    ipc.handlers.books_create = () => {
      throw '[module:pick] choose the document again';
    };
    requestShelf({ kind: 'files', paths: [OLD] });
    mount();
    await settle();
    expect(screen.getByText(`${'Trinität – Vortrag.docx'.normalize('NFD')}: ${translate('de', 'books.notAdded')}`)).toBeTruthy();
    expect(screen.queryByText(/\[module:pick\]/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: translate('de', 'books.chooseAgain') }));
    await settle();
    expect(callsOf('books_pick')).toEqual([
      { name: 'Documents', hint: OLD },
      { name: 'Documents', hint: OLD },
    ]);
  });
});

describe('a file that is already a book (QA R5-3)', () => {
  it.each(['de', 'en', 'pl'] as const)('is reported with the shelf wording in %s, not as an installed module', async (lang) => {
    useSettings.setState({ uiLang: lang });
    ipc.handlers.books_create = () => {
      throw DUPLICATE_ERROR;
    };
    requestShelf({ kind: 'files', paths: ['/Users/t/Studium Trójcy.docx'] });
    mount();
    await settle();
    const shelfText = translate(lang, 'books.err.duplicate');
    expect(shelfText).not.toBe('books.err.duplicate');
    expect(screen.getByText(`Studium Trójcy.docx: ${shelfText}`)).toBeTruthy();
    expect(screen.queryByText(new RegExp(translate(lang, 'modules.err.duplicate').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toBeNull();
    expect(screen.queryByText(/\[module:/)).toBeNull();
  });
});

describe('file names reach Rust byte for byte (ADR 0009 approval lookup)', () => {
  const NFD = [
    '/Users/t/ARTIEKLN UND BÜCHER/Trinität/NT Die Formen des Gestzes.docx'.normalize('NFD'),
    '/Users/t/Übungen – Trójca Święta/Studium Trójcy Świętej – notatki do wystąpienia.docx'.normalize('NFD'),
    '/Users/t/My Files/  two  spaces .txt',
  ];

  it('the test names really are decomposed', () => {
    expect(NFD[0]).not.toBe(NFD[0]!.normalize('NFC'));
    expect(NFD[1]).not.toBe(NFD[1]!.normalize('NFC'));
  });

  it('passes decomposed umlauts, Polish letters and spaces to books_create unchanged', async () => {
    requestShelf({ kind: 'files', paths: NFD });
    mount();
    await settle();
    expect(callsOf('books_create').map((a) => a.path)).toStrictEqual(NFD);
  });

  it('passes a decomposed name unchanged as the hint of the dialog', async () => {
    ipc.handlers.books_create = () => {
      throw '[module:pick] choose the document again';
    };
    requestShelf({ kind: 'files', paths: [NFD[1]!] });
    mount();
    await settle();
    expect(callsOf('books_pick')[0]!.hint).toBe(NFD[1]);
  });

  it('does not ask again for a file the dialog returned in composed form', async () => {
    ipc.handlers.books_create = (a) => {
      if (a!.path === NFD[1]) throw '[module:pick] choose the document again';
      return book(a!.path as string);
    };
    ipc.handlers.books_pick = () => NFD[1]!.normalize('NFC');
    requestShelf({ kind: 'files', paths: [NFD[1]!] });
    mount();
    await settle();
    expect(callsOf('books_create').map((a) => a.path)).toStrictEqual([NFD[1], NFD[1]!.normalize('NFC')]);
    expect(screen.queryByRole('button', { name: translate('de', 'books.chooseAgain') })).toBeNull();
  });
});
