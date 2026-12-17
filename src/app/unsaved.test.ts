/**
 * Owner decision 2026-12-17 (quiz builder, no autosave): unsaved changes are registered by the
 * editor; quitting, closing the window or the panel ask before they are dropped.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAutosave, flushOnHide } from './autosave';
import { saveForQuit, type QuitAsk } from './quitSave';
import { registerUnsaved, unsavedQuestion, unsavedWork, UNSAVED_NAMED, type UnsavedWork } from './unsaved';

const stops: (() => void)[] = [];
afterEach(() => {
  for (const s of stops.splice(0)) s();
});

function register(work: UnsavedWork | null): { set: (w: UnsavedWork | null) => void } {
  let current = work;
  stops.push(registerUnsaved(() => current));
  return { set: (w) => void (current = w) };
}

function ask(answer: boolean): QuitAsk & { log: string[] } {
  const log: string[] = [];
  return {
    log,
    hold: async () => void log.push('hold'),
    cancel: async () => void log.push('cancel'),
    confirm: async (work, action) => {
      log.push(`confirm ${action} ${work.map((w) => w.title).join('|')}`);
      return answer;
    },
  };
}

describe('unsaved work', () => {
  it('lists only editors that hold changes, per window or per panel', () => {
    const a = register({ title: 'Quiz A', panelId: 'p1' });
    register(null);
    register({ title: 'Quiz B', panelId: 'p2' });
    stops.push(
      registerUnsaved(() => {
        throw new Error('broken editor');
      }),
    );
    expect(unsavedWork().map((w) => w.title)).toEqual(['Quiz A', 'Quiz B']);
    expect(unsavedWork('p2').map((w) => w.title)).toEqual(['Quiz B']);
    expect(unsavedWork('p3')).toEqual([]);
    a.set(null);
    expect(unsavedWork().map((w) => w.title)).toEqual(['Quiz B']);
    for (const s of stops.splice(0)) s();
    expect(unsavedWork()).toEqual([]);
  });

  it.each([
    ['de', 'quit', 'Nicht gespeicherte Änderungen: Quiz A.', 'Beenden ohne Speichern'],
    ['en', 'close', 'Unsaved changes: Quiz A.', 'Close Without Saving'],
    ['pl', 'closePanel', 'Niezapisane zmiany: Quiz A.', 'Zamknij bez zapisywania'],
    ['en', 'leave', 'Unsaved changes: Quiz A.', 'Discard'],
  ] as const)('asks in %s before %s', (lang, action, head, ok) => {
    const q = unsavedQuestion([{ title: 'Quiz A' }], action, lang);
    expect(q.message.startsWith(head)).toBe(true);
    expect(q.message).toMatch(/\n\n\S/);
    expect(q.ok).toBe(ok);
  });

  it('names a few titles, one line each, and counts the rest', () => {
    const many = Array.from({ length: UNSAVED_NAMED + 2 }, (_, i) => ({ title: `Quiz\n${i}` }));
    const q = unsavedQuestion(many, 'quit', 'en');
    expect(q.message.split('\n\n')[0]).toBe('Unsaved changes: Quiz 0, Quiz 1, Quiz 2 (+2).');
  });
});

describe('quit and close with unsaved changes', () => {
  it('asks, and "Cancel" calls the quit off without answering or saving', async () => {
    register({ title: 'Quiz A' });
    const saved: string[] = [];
    const save = createAutosave(async () => void saved.push('note'), { set: () => 0, clear: () => undefined, now: () => 0 });
    stops.push(flushOnHide(save));
    save.touch();
    const a = ask(false);
    let ready = 0;
    expect(await saveForQuit(async () => void ready++, 'quit', a)).toBe(false);
    expect(a.log).toEqual(['hold', 'confirm quit Quiz A', 'cancel']);
    expect(ready).toBe(0);
    expect(saved).toEqual([]);
  });

  it('quits (closes) without saving when the user agrees, after the autosaves are written', async () => {
    register({ title: 'Quiz A' });
    const saved: string[] = [];
    const save = createAutosave(async () => void saved.push('note'), { set: () => 0, clear: () => undefined, now: () => 0 });
    stops.push(flushOnHide(save));
    save.touch();
    const a = ask(true);
    const order: string[] = [];
    expect(await saveForQuit(async () => void order.push('ready'), 'close', a)).toBe(true);
    expect(a.log).toEqual(['hold', 'confirm close Quiz A']);
    expect(saved).toEqual(['note']);
    expect(order).toEqual(['ready']);
  });

  it('does not ask when nothing is unsaved', async () => {
    register(null);
    const a = ask(false);
    const ready = vi.fn(async () => undefined);
    expect(await saveForQuit(ready, 'quit', a)).toBe(true);
    expect(a.log).toEqual([]);
    expect(ready).toHaveBeenCalledOnce();
  });

  it('a failing question keeps the changes (treated as "Cancel")', async () => {
    register({ title: 'Quiz A' });
    const a = ask(true);
    a.confirm = async () => {
      throw new Error('dialog failed');
    };
    const ready = vi.fn(async () => undefined);
    expect(await saveForQuit(ready, 'quit', a)).toBe(false);
    expect(ready).not.toHaveBeenCalled();
    expect(a.log).toEqual(['hold', 'cancel']);
  });
});
