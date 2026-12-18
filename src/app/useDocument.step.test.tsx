// @vitest-environment happy-dom
/**
 * `useTypedDocument().step`: a tool action of an editor (move a section, mark a main point, …) is
 * one undo entry of its own without any blur — the typing before it is written and sealed first,
 * the action is written and sealed after. The order of the calls is the order on the user-db lane.
 */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

type Doc = { text: string; n: number };
const log = vi.hoisted(() => [] as string[]);
const stored = (d: Doc) => ({ id: 4, title: 'Predigt', kind: 'sermon', folderId: null, doc: d, tags: [], createdAt: 0, updatedAt: 200 });

vi.mock('../ipc/api', async (original) => ({
  ...(await original<typeof import('../ipc/api')>()),
  userApi: {
    getDocument: async () => stored({ text: '', n: 0 }),
    updateDocument: async (_id: number, _title: string, d: Doc) => {
      log.push(`save ${d.text}/${d.n}`);
      return { ...stored(d), conflictCopy: null };
    },
  },
}));
vi.mock('../ipc/undo', async (original) => {
  const mod = await original<typeof import('../ipc/undo')>();
  return {
    ...mod,
    undoApi: {
      ...mod.undoApi,
      seal: async () => {
        log.push('seal');
      },
    },
  };
});

const { useTypedDocument } = await import('./useDocument');

afterEach(() => {
  cleanup();
  log.length = 0;
});

async function open() {
  const hook = renderHook(() => useTypedDocument<Doc>(4, (v) => v as Doc));
  await act(async () => undefined);
  return hook.result;
}

describe('useTypedDocument: a tool action is its own undo entry', () => {
  it('writes and seals the typing before it, then writes and seals the action', async () => {
    const doc = await open();
    await act(async () => {
      doc.current.setDoc((d) => ({ ...d, text: 'typed' }));
      doc.current.step((d) => ({ ...d, n: 1 }));
      await vi.waitFor(() => expect(log).toHaveLength(4));
    });
    expect(log).toEqual(['save typed/0', 'seal', 'save typed/1', 'seal']);
    expect(doc.current.doc).toEqual({ text: 'typed', n: 1 });
  });

  it('also without typing before it, and typing after it starts anew', async () => {
    const doc = await open();
    await act(async () => {
      doc.current.step((d) => ({ ...d, n: 2 }));
      await vi.waitFor(() => expect(log).toHaveLength(3));
    });
    expect(log).toEqual(['seal', 'save /2', 'seal']);
    await act(async () => {
      doc.current.setDoc((d) => ({ ...d, text: 'after' }));
      await doc.current.flush();
    });
    expect(log.at(-1)).toBe('save after/2');
  });

  it('two actions in a row are two entries', async () => {
    const doc = await open();
    await act(async () => {
      doc.current.step((d) => ({ ...d, n: 1 }));
      doc.current.step((d) => ({ ...d, n: 2 }));
      await vi.waitFor(() => expect(log.filter((l) => l.startsWith('save'))).toHaveLength(2));
      await vi.waitFor(() => expect(log.at(-1)).toBe('seal'));
    });
    const saves = log.map((l, i) => [l, i] as const).filter(([l]) => l.startsWith('save'));
    // every save has a seal between it and the next one
    expect(saves.map(([l]) => l)).toEqual(['save /1', 'save /2']);
    expect(log.slice(saves[0]![1] + 1, saves[1]![1])).toContain('seal');
  });
});
