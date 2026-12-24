// @vitest-environment happy-dom
/**
 * The "On air" dock (package S9): mirrors `live:state` (closed, program, preview, the run), drives
 * the run sheet through bridge controls, and sends what is dropped or typed to the Live Studio
 * with the verb of the target (HTML5 drops and pointer drops alike).
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveBridgeState, LiveMessage } from '../../ipc/api';
import type { PanelProps } from '../registry';

const bridge = vi.hoisted(() => ({
  state: null as unknown,
  onState: null as ((e: { payload: unknown }) => void) | null,
  sent: [] as { message: LiveMessage; open: boolean }[],
  opened: 0,
  fail: null as string | null,
}));

vi.mock('../../ipc/api', async (original) => {
  const real = await original<typeof import('../../ipc/api')>();
  return {
    ...real,
    inTauri: () => true,
    listenHere: async (event: string, cb: (e: { payload: unknown }) => void) => {
      if (event === real.LIVE_STATE) bridge.onState = cb;
      return () => undefined;
    },
    liveBridgeApi: {
      ...real.liveBridgeApi,
      state: async () => bridge.state,
      send: async (message: LiveMessage, open: boolean) => {
        if (bridge.fail) throw new Error(bridge.fail);
        bridge.sent.push({ message, open });
        return { seq: bridge.sent.length, windowOpen: true };
      },
    },
    liveApi: { ...real.liveApi, open: async () => void bridge.opened++ },
  };
});

const { OnAirPanel } = await import('./OnAirPanel');
const { useSettings } = await import('../../app/store');
const { LIVE_DROP_EVENT, LIVE_ITEM_MIME, encodeLiveDrag } = await import('../../live/content/drag');

const props = { params: {}, api: { id: 'onair-1', title: 'On air', updateParameters: vi.fn() } } as unknown as PanelProps;
const flush = () => act(async () => undefined);

const STATE: LiveBridgeState = {
  phase: 'live',
  ack: 3,
  onAir: 'b',
  next: 'c',
  entries: [
    { id: 'a', kind: 'point', label: 'I Introduction', group: { docId: 'sermon:1', cueId: 'c1', title: 'Easter sermon', plannedS: 60 } },
    { id: 'b', kind: 'verse', label: 'John 3:16 (KJV)', group: { docId: 'sermon:1', cueId: 'c1', title: 'Easter sermon', plannedS: 60 } },
    { id: 'c', kind: 'slide', label: 'Slide 2', group: null },
  ],
};

function transfer(data: Record<string, string>) {
  const map = new Map(Object.entries(data));
  return { types: [...map.keys()], getData: (t: string) => map.get(t) ?? '', dropEffect: 'none' };
}
function drag(target: Element, type: string, dt: ReturnType<typeof transfer>) {
  const e = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'dataTransfer', { value: dt });
  act(() => void target.dispatchEvent(e));
}

beforeEach(() => {
  bridge.state = null;
  bridge.onState = null;
  bridge.sent = [];
  bridge.opened = 0;
  bridge.fail = null;
  useSettings.setState({ uiLang: 'en', defaultVersion: 'KJV' });
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((fn) => {
    fn(0);
    return 0;
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('OnAirPanel', () => {
  it('says the Live Studio is closed and opens it', async () => {
    render(<OnAirPanel {...props} />);
    await flush();
    expect(screen.getByText('The Live Studio is not open')).toBeTruthy();
    expect(screen.getByRole('status', { name: 'Live Studio: Closed' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open Live Studio' }));
    await flush();
    expect(bridge.opened).toBe(1);
  });

  it('mirrors the state: program, preview, the run with its place, live phase; labels as text', async () => {
    bridge.state = STATE;
    const { container } = render(<OnAirPanel {...props} />);
    await flush();
    const program = container.querySelector('.onair-monitor.is-program')!;
    expect(program.classList.contains('is-live')).toBe(true);
    expect(program.querySelector('.onair-monitor-label')?.textContent).toBe('John 3:16 (KJV)');
    expect(program.querySelector('.onair-monitor-pos')?.textContent).toBe('2 of 3');
    expect(container.querySelector('.onair-monitor.is-preview .onair-monitor-label')?.textContent).toBe('Slide 2');
    expect([...container.querySelectorAll('.onair-row')].map((r) => r.className.replace('onair-row is-', ''))).toEqual(['past', 'onAir', 'next']);
    expect(container.querySelector('.onair-group')?.textContent).toBe('Easter sermon');
    expect(screen.getByRole('status', { name: 'Live Studio: Live' })).toBeTruthy();
    // A new state arrives as an event (the Live Studio took the next entry), then it closes.
    await act(async () => bridge.onState?.({ payload: { ...STATE, onAir: 'c', next: null, entries: [...STATE.entries, { id: 'd', kind: 'text', label: '<b>bold</b>', group: null }] } }));
    expect(container.querySelector('.onair-monitor.is-program .onair-monitor-label')?.textContent).toBe('Slide 2');
    expect(container.querySelector('.onair-monitor.is-preview .onair-monitor-none')?.textContent).toBe('End of the run sheet');
    expect(screen.getByText('<b>bold</b>')).toBeTruthy();
    expect(container.querySelector('.onair-row b')).toBeNull();
    await act(async () => bridge.onState?.({ payload: null }));
    expect(screen.getByText('The Live Studio is not open')).toBeTruthy();
  });

  it('drives the run sheet with Back, Take, Next and Clear', async () => {
    bridge.state = STATE;
    render(<OnAirPanel {...props} />);
    await flush();
    for (const name of ['Back', 'Take', 'Next', 'Clear']) {
      fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${name}:`) }));
      await flush();
    }
    expect(bridge.sent.map((s) => [s.message, s.open])).toEqual([
      [{ type: 'control', action: 'prev' }, false],
      [{ type: 'control', action: 'take' }, false],
      [{ type: 'control', action: 'next' }, false],
      [{ type: 'control', action: 'clear' }, false],
    ]);
  });

  it('sends an HTML5 drop with the verb of the target it fell on, and confirms it', async () => {
    bridge.state = STATE;
    const { container } = render(<OnAirPanel {...props} />);
    await flush();
    const body = container.querySelector('[data-live-drop="dock"]')!;
    const dt = transfer({ [LIVE_ITEM_MIME]: encodeLiveDrag([{ id: 's1', kind: 'slide', deckId: 'deck-1', index: 3 }])! });
    drag(body, 'dragenter', dt);
    const zones = [...container.querySelectorAll<HTMLElement>('.live-drop-zone')];
    expect(zones.map((z) => z.dataset.liveVerb)).toEqual(['show', 'next', 'queue']);
    drag(zones[0]!, 'dragover', dt);
    expect(zones[0]!.classList.contains('is-over')).toBe(true);
    drag(zones[0]!, 'drop', dt);
    await flush();
    expect(bridge.sent).toEqual([{ message: { type: 'items', verb: 'show', entries: [{ id: 's1', kind: 'slide', deckId: 'deck-1', index: 3 }] }, open: true }]);
    expect(container.querySelector('.onair-flash')?.textContent).toBe('On air: Slide 4');
    expect(container.querySelector('.sr-only[role="status"]')?.textContent).toBe('On air: Slide 4');
    expect(container.querySelector('.live-drop-zone')).toBeNull();
  });

  it('refuses text without a payload that is no passage, and says why', async () => {
    bridge.state = STATE;
    const { container } = render(<OnAirPanel {...props} />);
    await flush();
    const body = container.querySelector('[data-live-drop="dock"]')!;
    drag(body, 'drop', transfer({ 'text/plain': 'An excerpt shown by a panel' }));
    await flush();
    expect(bridge.sent).toEqual([]);
    expect(container.querySelector('.onair-flash.is-error')).toBeTruthy();
    expect(container.querySelector('.sr-only[role="status"]')?.getAttribute('aria-live')).toBe('assertive');
    // A passage dropped as text queues verses.
    drag(body, 'drop', transfer({ 'text/plain': 'John 3:16' }));
    await flush();
    expect(bridge.sent.map((s) => (s.message.type === 'items' ? s.message.entries.map((e) => e.kind) : null))).toEqual([['verse']]);
  });

  it('takes a pointer drop (Windows) on a target', async () => {
    const { container } = render(<OnAirPanel {...props} />);
    await flush();
    const body = container.querySelector<HTMLElement>('[data-live-drop="dock"]')!;
    const word = { id: 'w1', kind: 'word' as const, lemma: 'λόγος', hebrew: false, translit: 'logos', strong: 'G3056', gloss: 'word', meaning: '', licence: 'STEPBible CC BY 4.0' };
    act(() => void body.dispatchEvent(new CustomEvent(LIVE_DROP_EVENT, { detail: { phase: 'enter', el: body } })));
    const next = container.querySelector<HTMLElement>('[data-live-verb="next"]')!;
    act(() => void body.dispatchEvent(new CustomEvent(LIVE_DROP_EVENT, { detail: { phase: 'move', el: next } })));
    expect(next.classList.contains('is-over')).toBe(true);
    act(() => void body.dispatchEvent(new CustomEvent(LIVE_DROP_EVENT, { detail: { phase: 'drop', el: next, drag: { entries: [word], hint: null } } })));
    await flush();
    expect(bridge.sent).toEqual([{ message: { type: 'items', verb: 'next', entries: [word] }, open: true }]);
    expect(container.querySelector('.onair-flash')?.textContent).toBe('Next: λόγος');
  });

  it('adds a typed passage as verses and other text as a text card; reports a refusal', async () => {
    bridge.state = STATE;
    const { container } = render(<OnAirPanel {...props} />);
    await flush();
    const input = screen.getByRole('textbox', { name: 'Add a passage or text' });
    fireEvent.change(input, { target: { value: 'John 3:16; Rom 5:8' } });
    fireEvent.submit(input.closest('form')!);
    await flush();
    fireEvent.change(input, { target: { value: 'Welcome to our service' } });
    fireEvent.submit(input.closest('form')!);
    await flush();
    expect(bridge.sent.map((s) => (s.message.type === 'items' ? [s.message.verb, s.message.entries.map((e) => e.kind)] : null))).toEqual([
      ['queue', ['verse', 'verse']],
      ['queue', ['text']],
    ]);
    expect((input as HTMLInputElement).value).toBe('');
    bridge.fail = 'too large';
    fireEvent.change(input, { target: { value: 'Hello' } });
    fireEvent.submit(input.closest('form')!);
    await flush();
    expect(container.querySelector('.onair-flash.is-error')?.textContent).toBe('The Live Studio did not answer: too large');
  });

  it('gives typed text back when it could not be sent, unless something else was typed meanwhile', async () => {
    bridge.state = STATE;
    render(<OnAirPanel {...props} />);
    await flush();
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Add a passage or text' });
    bridge.fail = 'not open';
    fireEvent.change(input, { target: { value: 'A longer announcement' } });
    fireEvent.submit(input.closest('form')!);
    // A second Enter while it is under way sends nothing twice.
    expect(input.value).toBe('');
    fireEvent.submit(input.closest('form')!);
    await flush();
    expect(input.value).toBe('A longer announcement');
    fireEvent.submit(input.closest('form')!);
    fireEvent.change(input, { target: { value: 'Next one' } });
    await flush();
    expect(input.value).toBe('Next one');
    bridge.fail = null;
    fireEvent.submit(input.closest('form')!);
    await flush();
    expect(input.value).toBe('');
    expect(bridge.sent).toHaveLength(1);
  });
});
