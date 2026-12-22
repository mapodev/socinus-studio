// @vitest-environment happy-dom
/**
 * Drops of studio content (package S9): what a drop carries (payloads; plain text only as
 * passages), the drag watcher's enter/leave bookkeeping, and the Live Studio window's drop target
 * with its three targets.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RunItem } from '../scene/model';
import { encodeLiveDrag, LIVE_ITEM_MIME } from './drag';
import { canDrop, readDrop, startWindowDrops, verbAt, watchHtmlDrops, type HtmlDropState } from './drop';

function transfer(data: Record<string, string>) {
  const map = new Map(Object.entries(data));
  return { types: [...map.keys()], getData: (t: string) => map.get(t) ?? '', dropEffect: 'none' };
}

function fire(target: EventTarget, type: string, dt: ReturnType<typeof transfer>): Event {
  const e = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'dataTransfer', { value: dt });
  target.dispatchEvent(e);
  return e;
}

const ctx = { lang: 'en' as const, edition: 'KJV' };
const slide: RunItem = { id: 's1', kind: 'slide', deckId: 'deck-1', index: 0 };

afterEach(() => {
  document.body.innerHTML = '';
});

describe('readDrop', () => {
  it('takes a payload, cleaned again', () => {
    const json = JSON.stringify({ v: 1, entries: [{ ...slide, group: { docId: 'deck:deck-1', cueId: '', title: 'D', plannedS: null } }, { id: 'q', kind: 'quote', workId: 2, blockId: 3, start: null, end: null, author: 'A', work: 'W', text: 'PROTECTED' }] });
    const r = readDrop(transfer({ [LIVE_ITEM_MIME]: json, 'text/plain': 'Slide 1' }), ctx);
    expect(r).toEqual({ entries: [slide, { id: 'q', kind: 'quote', workId: 2, blockId: 3, start: null, end: null, author: 'A', work: 'W' }] });
    expect(JSON.stringify(r)).not.toContain('PROTECTED');
  });

  it('says why a payload carries nothing', () => {
    expect(readDrop(transfer({ [LIVE_ITEM_MIME]: encodeLiveDrag([], 'saveDeck')! }), ctx)).toEqual({ refused: 'saveDeck' });
    expect(readDrop(transfer({ [LIVE_ITEM_MIME]: 'garbage' }), ctx)).toEqual({ refused: 'notHere' });
  });

  it('takes plain text without a payload only as passages (it cannot tell where the text came from)', () => {
    const verses = readDrop(transfer({ 'text/plain': 'John 3:16; Rom 5:8' }), ctx);
    expect('entries' in verses && verses.entries.map((e) => [e.kind, (e as { edition: string }).edition])).toEqual([
      ['verse', 'KJV'],
      ['verse', 'KJV'],
    ]);
    // An excerpt of a work, the prompter's verse text, another app's text: never a text card.
    expect(readDrop(transfer({ 'text/plain': 'An excerpt of a protected work' }), ctx)).toEqual({ refused: 'notHere' });
    expect(readDrop(transfer({ 'text/html': '<p>x</p>', 'text/plain': 'Welcome to our service' }), ctx)).toEqual({ refused: 'notHere' });
    expect(readDrop(transfer({ 'text/uri-list': 'https://example.org' }), ctx)).toEqual({ refused: 'notHere' });
  });

  it('knows which drags it can take and which target is under the pointer', () => {
    expect(canDrop([LIVE_ITEM_MIME])).toBe(true);
    expect(canDrop(['text/plain'])).toBe(true);
    expect(canDrop(['Files'])).toBe(false);
    expect(canDrop(null)).toBe(false);
    document.body.innerHTML = '<div data-live-verb="next"><span><b id="in">x</b></span></div><div data-live-verb="bogus" id="bad"></div>';
    expect(verbAt(document.getElementById('in'))).toBe('next');
    expect(verbAt(document.getElementById('bad'))).toBeNull();
    expect(verbAt(null)).toBeNull();
  });
});

describe('watchHtmlDrops', () => {
  it('counts enter and leave, reports the target and the drop', () => {
    document.body.innerHTML = '<div id="root"><div data-live-verb="show" id="show"></div><div data-live-verb="queue" id="queue"></div></div>';
    const root = document.getElementById('root')!;
    const states: HtmlDropState[] = [];
    const drops: (string | null)[] = [];
    const stop = watchHtmlDrops(root, { onState: (s) => states.push(s), onDrop: (_dt, verb) => drops.push(verb) });
    const dt = transfer({ [LIVE_ITEM_MIME]: '{}' });
    const show = document.getElementById('show')!;
    const queue = document.getElementById('queue')!;
    expect(fire(root, 'dragenter', dt).defaultPrevented).toBe(true);
    fire(show, 'dragenter', dt);
    fire(root, 'dragleave', dt);
    const over = fire(show, 'dragover', dt);
    expect(over.defaultPrevented).toBe(true);
    expect(dt.dropEffect).toBe('copy');
    fire(queue, 'dragenter', dt);
    fire(show, 'dragleave', dt);
    fire(queue, 'dragover', dt);
    expect(states.at(-1)).toEqual({ active: true, verb: 'queue' });
    fire(queue, 'drop', dt);
    expect(drops).toEqual(['queue']);
    expect(states.at(-1)).toEqual({ active: false, verb: null });
    // A drop beside the targets queues, whatever target the pointer crossed last.
    fire(show, 'dragenter', dt);
    fire(show, 'dragover', dt);
    fire(root, 'drop', dt);
    expect(drops).toEqual(['queue', null]);
    // A drag that leaves for good.
    fire(root, 'dragenter', dt);
    fire(root, 'dragleave', dt);
    expect(states.at(-1)).toEqual({ active: false, verb: null });
    stop();
    fire(root, 'dragenter', dt);
    expect(states.at(-1)).toEqual({ active: false, verb: null });
  });

  it('leaves drops into a field or an editor to them', () => {
    document.body.innerHTML = '<div id="root"><input id="field"><div contenteditable="true" id="ed"></div></div>';
    const root = document.getElementById('root')!;
    const drops: (string | null)[] = [];
    watchHtmlDrops(root, { onState: () => undefined, onDrop: (_dt, verb) => drops.push(verb) });
    const dt = transfer({ [LIVE_ITEM_MIME]: '{}', 'text/plain': 'moved words' });
    for (const id of ['field', 'ed']) {
      const el = document.getElementById(id)!;
      expect(fire(el, 'dragover', dt).defaultPrevented).toBe(false);
      expect(fire(el, 'drop', dt).defaultPrevented).toBe(false);
    }
    expect(drops).toEqual([]);
  });

  it('lets other drags through and recovers from a lost leave', () => {
    document.body.innerHTML = '<div id="root"></div>';
    const root = document.getElementById('root')!;
    const timers: (() => void)[] = [];
    const states: HtmlDropState[] = [];
    watchHtmlDrops(root, { onState: (s) => states.push(s), onDrop: () => undefined, setTimer: (fn) => timers.push(fn), clearTimer: () => undefined });
    expect(fire(root, 'dragenter', transfer({ Files: '' })).defaultPrevented).toBe(false);
    expect(states).toEqual([]);
    fire(root, 'dragenter', transfer({ 'text/plain': 'x' }));
    expect(states.at(-1)?.active).toBe(true);
    timers.at(-1)!();
    expect(states.at(-1)?.active).toBe(false);
  });
});

describe('the Live Studio window', () => {
  const t = (k: string) => k;

  it('shows the three targets while a workspace drag is over it and applies a drop with its verb', async () => {
    const applied: [string, RunItem[]][] = [];
    const said: string[] = [];
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((fn) => {
      fn(0);
      return 0;
    });
    const stop = startWindowDrops(document, { apply: (verb, entries) => void applied.push([verb, entries]), edition: () => 'KJV', lang: () => 'en', t, say: (k) => said.push(k), fail: () => undefined });
    const dt = transfer({ [LIVE_ITEM_MIME]: encodeLiveDrag([slide])! });
    fire(document.body, 'dragenter', dt);
    const zones = [...document.querySelectorAll<HTMLElement>('.live-drop-veil.is-on [data-live-verb]')];
    expect(zones.map((z) => z.dataset.liveVerb)).toEqual(['show', 'next', 'queue']);
    expect(zones.map((z) => z.querySelector('strong')?.textContent)).toEqual(['onair.verb.show', 'onair.verb.next', 'onair.verb.queue']);
    fire(zones[1]!, 'dragover', dt);
    expect(zones[1]!.classList.contains('is-over')).toBe(true);
    fire(zones[1]!, 'drop', dt);
    await Promise.resolve();
    await Promise.resolve();
    expect(applied).toEqual([['next', [slide]]]);
    expect(said).toEqual(['onair.drop.one']);
    expect(document.querySelector('.live-drop-veil.is-on')).toBeNull();
    stop();
    raf.mockRestore();
  });

  it('reports a failed drop instead of confirming it', async () => {
    const said: string[] = [];
    const failed: unknown[] = [];
    const stop = startWindowDrops(document, { apply: () => Promise.reject(new Error('closed')), edition: () => 'KJV', lang: () => 'en', t, say: (k) => said.push(k), fail: (e) => failed.push(e) });
    fire(document.body, 'drop', transfer({ [LIVE_ITEM_MIME]: encodeLiveDrag([slide])! }));
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(said).toEqual([]);
    expect(failed).toHaveLength(1);
    stop();
  });

  it('takes passages from outside the app in the studio’s edition, refuses text, ignores its own drags', async () => {
    const applied: [string, RunItem[]][] = [];
    const said: string[] = [];
    const stop = startWindowDrops(document, { apply: (verb, entries) => void applied.push([verb, entries]), edition: () => 'KJV', lang: () => 'en', t, say: (k) => said.push(k), fail: () => undefined });
    fire(document.body, 'drop', transfer({ 'text/plain': 'John 3:16' }));
    fire(document.body, 'drop', transfer({ 'text/plain': 'Some words' }));
    await Promise.resolve();
    await Promise.resolve();
    expect(applied).toEqual([['queue', [{ id: expect.any(String), kind: 'verse', ranges: [[43003016, 43003016]], edition: 'KJV' }]]]);
    expect(said).toEqual(['onair.drop.notHere', 'onair.drop.one']);
    // A drag of the Live Studio's own (a list row) is none of its business.
    document.body.dispatchEvent(new Event('dragstart', { bubbles: true }));
    expect(fire(document.body, 'dragover', transfer({ 'text/plain': 'John 3:16' })).defaultPrevented).toBe(false);
    document.body.dispatchEvent(new Event('dragend', { bubbles: true }));
    expect(fire(document.body, 'dragover', transfer({ 'text/plain': 'John 3:16' })).defaultPrevented).toBe(true);
    // A source removed during its own drag sends no dragend: the next move without a button ends it.
    document.body.dispatchEvent(new Event('dragstart', { bubbles: true }));
    expect(fire(document.body, 'dragover', transfer({ 'text/plain': 'John 3:16' })).defaultPrevented).toBe(false);
    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, buttons: 0 }));
    expect(fire(document.body, 'dragover', transfer({ 'text/plain': 'John 3:16' })).defaultPrevented).toBe(true);
    stop();
  });
});
