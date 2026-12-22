// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChapterData, ReaderVerse } from '../../ipc/reader';

const invoke = vi.hoisted(() => vi.fn((_cmd: string, _args?: unknown): Promise<unknown> => Promise.resolve(null)));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

// ---- a fake web speech API (no audio) ------------------------------------------------------------

class FakeUtterance {
  lang = '';
  voice: unknown = null;
  rate = 1;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public text: string) {}
}
let voices: { name: string; lang: string; voiceURI: string; localService: boolean; default: boolean }[] = [];
let queue: FakeUtterance[] = [];
const spoken: FakeUtterance[] = [];
const synthesis = {
  paused: false,
  getVoices: () => voices,
  speak: (u: FakeUtterance) => {
    // A paused engine keeps new utterances silent (WebKit after cancel while paused).
    if (synthesis.paused) return;
    spoken.push(u);
    queue.push(u);
  },
  cancel: vi.fn(() => {
    const was = queue;
    queue = [];
    for (const u of was) u.onerror?.();
  }),
  pause: vi.fn(() => {
    synthesis.paused = true;
  }),
  resume: vi.fn(() => {
    synthesis.paused = false;
  }),
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
};
Object.assign(globalThis, { SpeechSynthesisUtterance: FakeUtterance });
Object.defineProperty(window, 'speechSynthesis', { value: synthesis, configurable: true });
Element.prototype.scrollIntoView = () => undefined;

const { CONTINUE_TIMEOUT_MS, runReadAloud, useReadAloud } = await import('./ReadAloud');
const { SPEECH_DEFAULTS, useSpeech } = await import('../../app/speech/store');
const { claimSpeech } = await import('../../app/speech/engine');
const { useUi } = await import('../../app/ui');
const { useSettings } = await import('../../app/store');

const finishCurrent = () =>
  act(() => {
    const u = queue.shift();
    u?.onend?.();
  });

const row = (chapter: number, n: number, text: string): ReaderVerse => ({ book: 43, chapter, verse: n, canonId: 43000000 + chapter * 1000 + n, canonIds: [43000000 + chapter * 1000 + n], text, tokensJson: '[]' });
const chapterData = (chapter: number, texts: string[], version = 'LUT1912'): ChapterData => ({
  version,
  protected: false,
  verses: texts.map((t, i) => row(chapter, i + 1, t)),
  headings: [],
  layout: [],
  redLetters: [],
  notes: [],
  styles: [],
  xrefs: [],
  tokenStrongs: [],
  words: [],
  strongs: [],
});

interface HarnessProps {
  data: ChapterData | null;
  chapter: number;
  lang?: string;
  version?: string;
  selected?: Set<number>;
  goTo?: (p: { book: number; chapter: number }) => void;
  announce?: (s: string) => void;
  active?: boolean;
}

function Harness({ data, chapter, lang = 'de', version = 'LUT1912', selected = new Set(), goTo = () => undefined, announce = () => undefined, active = true }: HarnessProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const aloud = useReadAloud({
    panelId: 'p1',
    isActive: () => active,
    data,
    lang,
    version,
    book: 43,
    chapter,
    scrollRef,
    selected,
    next: { book: 43, chapter: chapter + 1 },
    goTo,
    announce,
  });
  return (
    <div>
      <div data-testid="header">{aloud.button}</div>
      <div ref={scrollRef}>
        {data?.verses.map((v) => (
          <span key={v.verse} id={`p1-v${v.verse}`} data-verse={v.verse} className="rd-verse" data-testid={`v${v.verse}`}>
            {v.text}
          </span>
        ))}
      </div>
      {aloud.bar}
    </div>
  );
}

beforeEach(() => {
  invoke.mockReset();
  invoke.mockImplementation(() => Promise.resolve(null));
  voices = [
    { name: 'Anna', lang: 'de-DE', voiceURI: 'anna', localService: true, default: false },
    { name: 'Katja Online (Natural)', lang: 'de-DE', voiceURI: 'katja', localService: false, default: true },
  ];
  queue = [];
  spoken.length = 0;
  synthesis.paused = false;
  synthesis.cancel.mockClear();
  useSpeech.setState({ ...SPEECH_DEFAULTS });
  useSettings.setState({ uiLang: 'de' });
  useUi.setState({ notice: null });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const button = () => screen.queryByRole('button', { name: 'Vorlesen' });
const bar = () => screen.queryByRole('group', { name: 'Vorlesen' });
const settle = () => act(async () => undefined);

describe('read aloud in the reader', () => {
  it('is hidden when the system has no local voice; the menu entry says why', async () => {
    voices = [{ name: 'Online', lang: 'de-DE', voiceURI: 'o', localService: false, default: true }];
    render(<Harness data={chapterData(1, ['a'])} chapter={1} />);
    await settle();
    expect(button()).toBeNull();
    act(() => runReadAloud());
    expect(useUi.getState().notice?.text).toMatch(/keine Systemstimmen/);
  });

  it('is unavailable with a reason when the edition language has no voice', async () => {
    render(<Harness data={chapterData(1, ['ἐν ἀρχῇ'], 'LXX')} chapter={1} lang="grc" version="LXX" />);
    await settle();
    const b = button()!;
    expect(b.getAttribute('aria-disabled')).toBe('true');
    expect(b.getAttribute('title')).toMatch(/Griechisch|Greek/i);
    const describedBy = b.getAttribute('aria-describedby');
    expect(describedBy && document.getElementById(describedBy)?.textContent).toMatch(/Griechisch|Greek/i);
    fireEvent.click(b);
    expect(spoken).toHaveLength(0);
    expect(useUi.getState().notice?.text).toMatch(/Griechisch|Greek/i);
  });

  it('the menu entry without an active reader says so', async () => {
    render(<Harness data={chapterData(1, ['a'])} chapter={1} active={false} />);
    await settle();
    act(() => runReadAloud());
    expect(spoken).toHaveLength(0);
    expect(useUi.getState().notice?.text).toMatch(/Bibel öffnen/);
  });

  it('reads from the selected verse with a local voice, marks it and announces start and stop', async () => {
    const announce = vi.fn();
    render(<Harness data={chapterData(1, ['Im Anfang war das Wort.', 'Dasselbe war im Anfang bei Gott.', 'Alle Dinge sind durch dasselbe gemacht.'])} chapter={1} selected={new Set([2])} announce={announce} />);
    await settle();
    fireEvent.click(button()!);
    expect(spoken.map((u) => u.text)).toEqual(['Dasselbe war im Anfang bei Gott.']);
    expect((spoken[0]!.voice as { voiceURI: string }).voiceURI).toBe('anna');
    expect(screen.getByTestId('v2').classList.contains('is-speaking')).toBe(true);
    expect(announce).toHaveBeenLastCalledWith('Vorlesen gestartet');
    expect(button()).toBeNull();
    expect(screen.getByRole('button', { name: 'Vorlesen beenden' }).hasAttribute('aria-pressed')).toBe(false);
    finishCurrent();
    expect(spoken.at(-1)!.text).toBe('Alle Dinge sind durch dasselbe gemacht.');
    expect(screen.getByTestId('v3').classList.contains('is-speaking')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Beenden' }));
    expect(announce).toHaveBeenLastCalledWith('Vorlesen beendet');
    expect(document.activeElement).toBe(button());
  });

  it('paused → stopped → started again speaks (also when the engine was left paused)', async () => {
    render(<Harness data={chapterData(1, ['eins', 'zwei'])} chapter={1} />);
    await settle();
    fireEvent.click(button()!);
    fireEvent.click(screen.getByRole('button', { name: 'Anhalten' }));
    expect(screen.getByRole('button', { name: 'Weiter vorlesen' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Beenden' }));
    synthesis.paused = true; // e.g. paused by another page
    fireEvent.click(button()!);
    expect(spoken.at(-1)!.text).toBe('eins');
    expect(spoken).toHaveLength(2);
    expect(synthesis.resume).toHaveBeenCalled();
  });

  it('pause and resume speak the current verse again', async () => {
    render(<Harness data={chapterData(1, ['eins', 'zwei'])} chapter={1} />);
    await settle();
    fireEvent.click(button()!);
    finishCurrent();
    fireEvent.click(screen.getByRole('button', { name: 'Anhalten' }));
    expect(queue).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Weiter vorlesen' }));
    expect(spoken.map((u) => u.text)).toEqual(['eins', 'zwei', 'zwei']);
  });

  it('never speaks with a voice that is no longer local (checked right before speaking)', async () => {
    render(<Harness data={chapterData(1, ['eins', 'zwei'])} chapter={1} />);
    await settle();
    fireEvent.click(button()!);
    voices = [{ name: 'Anna', lang: 'de-DE', voiceURI: 'anna', localService: false, default: false }];
    finishCurrent();
    expect(spoken).toHaveLength(1);
    expect(bar()).toBeNull();
  });

  it('another speaker stops this reader', async () => {
    render(<Harness data={chapterData(1, ['eins'])} chapter={1} />);
    await settle();
    fireEvent.click(button()!);
    act(() => claimSpeech({ stop: () => undefined }));
    expect(bar()).toBeNull();
  });

  it('stops when the user navigates to another chapter', async () => {
    const data = chapterData(1, ['a', 'b']);
    const { rerender } = render(<Harness data={data} chapter={1} />);
    await settle();
    fireEvent.click(button()!);
    expect(bar()).toBeTruthy();
    rerender(<Harness data={data} chapter={5} />);
    expect(synthesis.cancel).toHaveBeenCalled();
    expect(bar()).toBeNull();
    expect(document.querySelector('.is-speaking')).toBeNull();
  });

  it('continues with the next chapter at the end of a chapter, without a history entry', async () => {
    const goTo = vi.fn();
    const announce = vi.fn();
    const { rerender } = render(<Harness data={chapterData(1, ['eins'])} chapter={1} goTo={goTo} announce={announce} />);
    await settle();
    fireEvent.click(button()!);
    finishCurrent();
    expect(goTo).toHaveBeenCalledWith({ book: 43, chapter: 2 });
    rerender(<Harness data={chapterData(1, ['eins'])} chapter={2} goTo={goTo} announce={announce} />);
    expect(bar()).toBeTruthy();
    rerender(<Harness data={chapterData(2, ['zwei'])} chapter={2} goTo={goTo} announce={announce} />);
    expect(spoken.at(-1)!.text).toBe('zwei');
    expect(announce).toHaveBeenCalledWith('Weiter mit Kapitel 2');
  });

  it('an empty next chapter counts as read: on to the one after', async () => {
    const goTo = vi.fn();
    const { rerender } = render(<Harness data={chapterData(1, ['eins'])} chapter={1} goTo={goTo} />);
    await settle();
    fireEvent.click(button()!);
    finishCurrent();
    rerender(<Harness data={chapterData(1, ['eins'])} chapter={2} goTo={goTo} />);
    rerender(<Harness data={chapterData(2, [])} chapter={2} goTo={goTo} />);
    expect(goTo).toHaveBeenLastCalledWith({ book: 43, chapter: 3 });
    expect(bar()).toBeTruthy();
  });

  it('gives up when the next chapter does not come, and does not read a chapter opened later', async () => {
    vi.useFakeTimers();
    const goTo = vi.fn();
    const { rerender } = render(<Harness data={chapterData(1, ['eins'])} chapter={1} goTo={goTo} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    fireEvent.click(button()!);
    finishCurrent();
    expect(goTo).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(CONTINUE_TIMEOUT_MS + 10);
    });
    expect(bar()).toBeNull();
    // The user opens the chapter much later: nothing is read.
    rerender(<Harness data={chapterData(2, ['zwei'])} chapter={2} goTo={goTo} />);
    expect(spoken.map((u) => u.text)).toEqual(['eins']);
  });

  it('a different place than the awaited chapter stops (e.g. parallel view or other edition)', async () => {
    const goTo = vi.fn();
    const { rerender } = render(<Harness data={chapterData(1, ['eins'])} chapter={1} goTo={goTo} />);
    await settle();
    fireEvent.click(button()!);
    finishCurrent();
    rerender(<Harness data={null} chapter={2} goTo={goTo} />);
    expect(bar()).toBeNull();
    rerender(<Harness data={chapterData(2, ['zwei'])} chapter={2} goTo={goTo} />);
    expect(spoken.map((u) => u.text)).toEqual(['eins']);
  });

  it('does not continue when the option is off', async () => {
    useSpeech.setState({ continueChapters: false });
    const goTo = vi.fn();
    render(<Harness data={chapterData(1, ['eins'])} chapter={1} goTo={goTo} />);
    await settle();
    fireEvent.click(button()!);
    finishCurrent();
    expect(goTo).not.toHaveBeenCalled();
    expect(bar()).toBeNull();
  });
});

describe('read aloud of a protected edition', () => {
  const rnt = (chapter: number, texts: string[]): ChapterData => ({ ...chapterData(chapter, texts, 'PROTECTED_TEST'), protected: true });
  const charges = () => invoke.mock.calls.filter(([cmd]) => cmd === 'speech_charge').map(([, args]) => args);
  /** The guard grants `n` verses from the start verse of a chapter with `total` verses. */
  const grantUpTo = (n: number, total: number) =>
    invoke.mockImplementation((cmd: string, args?: unknown) => {
      if (cmd !== 'speech_charge') return Promise.resolve(null);
      const from = (args as { fromVerse: number }).fromVerse;
      const last = Math.min(total, from + n - 1);
      return Promise.resolve({ verses: Array.from({ length: last - from + 1 }, (_, i) => from + i), truncated: last < total });
    });

  it('charges the export rule first, speaks only the granted verses and goes on from the next verse on a new start', async () => {
    grantUpTo(2, 3);
    const goTo = vi.fn();
    render(<Harness data={rnt(1, ['eins', 'zwei', 'drei'])} chapter={1} version="PROTECTED_TEST" goTo={goTo} />);
    await settle();
    fireEvent.click(button()!);
    expect(spoken).toHaveLength(0);
    await settle();
    expect(charges()).toEqual([{ version: 'PROTECTED_TEST', book: 43, chapter: 1, fromVerse: 1 }]);
    expect(spoken.map((u) => u.text)).toEqual(['eins']);
    finishCurrent();
    finishCurrent();
    expect(spoken.map((u) => u.text)).toEqual(['eins', 'zwei']);
    expect(bar()).toBeNull();
    expect(useUi.getState().notice?.text).toMatch(/Vers 3/);
    fireEvent.click(button()!);
    await settle();
    expect(charges().at(-1)).toEqual({ version: 'PROTECTED_TEST', book: 43, chapter: 1, fromVerse: 3 });
    expect(spoken.at(-1)!.text).toBe('drei');
    finishCurrent();
    expect(goTo).not.toHaveBeenCalled();
    expect(bar()).toBeNull();
    expect(useUi.getState().notice?.text).toMatch(/Kapitelende/);
  });

  it('never continues into the next chapter, whatever the option says', async () => {
    grantUpTo(12, 1);
    const goTo = vi.fn();
    render(<Harness data={rnt(1, ['eins'])} chapter={1} version="PROTECTED_TEST" goTo={goTo} />);
    await settle();
    fireEvent.click(button()!);
    await settle();
    finishCurrent();
    expect(useSpeech.getState().continueChapters).toBe(true);
    expect(goTo).not.toHaveBeenCalled();
    expect(charges()).toHaveLength(1);
  });

  it('a refused charge shows the guard message and speaks nothing', async () => {
    invoke.mockImplementation((cmd: string) =>
      cmd === 'speech_charge' ? Promise.reject(new Error('[export-pause:7] Export pause')) : Promise.resolve(null),
    );
    render(<Harness data={rnt(1, ['eins'])} chapter={1} version="PROTECTED_TEST" />);
    await settle();
    fireEvent.click(button()!);
    await settle();
    expect(spoken).toHaveLength(0);
    expect(bar()).toBeNull();
    expect(useUi.getState().notice?.text).toMatch(/7/);
  });

  it('a grant that arrives after the user moved on is dropped', async () => {
    let resolve: (g: unknown) => void = () => undefined;
    invoke.mockImplementation((cmd: string) => (cmd === 'speech_charge' ? new Promise((r) => (resolve = r)) : Promise.resolve(null)));
    const { rerender } = render(<Harness data={rnt(1, ['eins'])} chapter={1} version="PROTECTED_TEST" />);
    await settle();
    fireEvent.click(button()!);
    rerender(<Harness data={rnt(2, ['zwei'])} chapter={2} version="PROTECTED_TEST" />);
    await act(async () => resolve({ verses: [1], truncated: false }));
    expect(spoken).toHaveLength(0);
  });

  it('never speaks a protected chapter still on screen after switching to a free edition', async () => {
    grantUpTo(12, 1);
    render(<Harness data={rnt(1, ['eins'])} chapter={1} version="LUT1912" />);
    await settle();
    fireEvent.click(button()!);
    await settle();
    expect(spoken).toHaveLength(0);
    expect(charges()).toHaveLength(0);
    expect(useUi.getState().notice?.text).toMatch(/noch geladen/);
  });

  it('never speaks chapter N while the reader shows chapter N+1', async () => {
    grantUpTo(12, 1);
    render(<Harness data={rnt(1, ['eins'])} chapter={2} version="PROTECTED_TEST" />);
    await settle();
    fireEvent.click(button()!);
    await settle();
    expect(spoken).toHaveLength(0);
    expect(charges()).toHaveLength(0);
  });

  it('charges the edition of the chapter spoken and drops a grant once the reader switched edition', async () => {
    let resolve: (g: unknown) => void = () => undefined;
    invoke.mockImplementation((cmd: string) => (cmd === 'speech_charge' ? new Promise((r) => (resolve = r)) : Promise.resolve(null)));
    const data = rnt(1, ['eins']);
    const { rerender } = render(<Harness data={data} chapter={1} version="PROTECTED_TEST" />);
    await settle();
    fireEvent.click(button()!);
    expect(charges()).toEqual([{ version: 'PROTECTED_TEST', book: 43, chapter: 1, fromVerse: 1 }]);
    rerender(<Harness data={data} chapter={1} version="LUT1912" />);
    await act(async () => resolve({ verses: [1], truncated: false }));
    expect(spoken).toHaveLength(0);
  });

  it('says so when the rule grants nothing', async () => {
    invoke.mockImplementation((cmd: string) => Promise.resolve(cmd === 'speech_charge' ? { verses: [], truncated: true } : null));
    render(<Harness data={rnt(1, ['eins'])} chapter={1} version="PROTECTED_TEST" />);
    await settle();
    fireEvent.click(button()!);
    await settle();
    expect(spoken).toHaveLength(0);
    expect(useUi.getState().notice?.text).toMatch(/Ausgaberegel/);
  });

  it('free editions are never charged', async () => {
    render(<Harness data={chapterData(1, ['eins'])} chapter={1} />);
    await settle();
    fireEvent.click(button()!);
    expect(spoken).toHaveLength(1);
    expect(charges()).toHaveLength(0);
  });

  it('the Racovian NT 1630 is free like LUT1912: spoken without a charge (ADR 0010)', async () => {
    render(<Harness data={chapterData(1, ['eins'], 'RNT1630')} chapter={1} version="RNT1630" />);
    await settle();
    fireEvent.click(button()!);
    expect(spoken).toHaveLength(1);
    expect(charges()).toHaveLength(0);
  });
});

// ---- word highlighting (AB8) ---------------------------------------------------------------------

describe('word highlighting', () => {
  const painted = new Map<string, { ranges: Range[] }>();
  class FakeHighlight {
    ranges: Range[];
    constructor(...r: Range[]) {
      this.ranges = r;
    }
    add(r: Range) {
      this.ranges.push(r);
    }
  }
  beforeEach(() => {
    painted.clear();
    vi.stubGlobal('Highlight', FakeHighlight);
    vi.stubGlobal('CSS', {
      escape: (s: string) => s,
      highlights: { set: (k: string, v: { ranges: Range[] }) => painted.set(k, v), delete: (k: string) => painted.delete(k) },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  const word = () => painted.get('sz-speech-word')?.ranges[0]?.toString() ?? null;
  const boundary = (charIndex: number) =>
    act(() => {
      (queue[0] as unknown as { onboundary?: (e: { name: string; charIndex: number }) => void }).onboundary?.({ name: 'word', charIndex });
    });

  /** The reader's pages: the current chapter and, in continuous scroll, its neighbour with the same verse numbers. */
  function Pages({ data, neighbour, shown }: { data: ChapterData; neighbour?: ChapterData; shown?: (text: string) => string }) {
    const scrollRef = useRef<HTMLDivElement>(null);
    const aloud = useReadAloud({ panelId: 'p1', isActive: () => true, data, lang: 'de', version: 'LUT1912', book: 43, chapter: 1, scrollRef, selected: new Set(), next: null, goTo: () => undefined, announce: () => undefined });
    return (
      <div>
        <div data-testid="header">{aloud.button}</div>
        <div ref={scrollRef}>
          <article>
            {data.verses.map((v) => (
              <span key={v.verse} id={`p1-v${v.verse}`} data-verse={v.verse} className="rd-verse" data-testid={`v${v.verse}`}>
                <button className="rd-vnum">{v.verse}</button>
                {shown ? shown(v.text) : v.text}{' '}
              </span>
            ))}
          </article>
          {neighbour && (
            <article>
              {neighbour.verses.map((v) => (
                <span key={v.verse} id={`p1-c43-2-v${v.verse}`} data-verse={v.verse} className="rd-verse" data-testid={`n${v.verse}`}>
                  {v.text}{' '}
                </span>
              ))}
            </article>
          )}
        </div>
        {aloud.bar}
      </div>
    );
  }

  it('paints the word the voice reports, in the verse on screen, and steps the verse marking back', async () => {
    render(<Pages data={chapterData(1, ['Im  Anfang war ¶ das Wort.', 'Dasselbe war im Anfang bei Gott.'])} neighbour={chapterData(2, ['Andere Worte.'])} />);
    await settle();
    fireEvent.click(button()!);
    expect(spoken[0]!.text).toBe('Im Anfang war das Wort.');
    boundary(3);
    expect(word()).toBe('Anfang');
    expect(screen.getByTestId('v1').classList.contains('sp-word')).toBe(true);
    boundary(14);
    expect(word()).toBe('das');
    // The neighbouring chapter's verse 1 is a different verse: never marked.
    expect(screen.getByTestId('n1').classList.contains('is-speaking')).toBe(false);
    finishCurrent();
    expect(word()).toBeNull();
    expect(screen.getByTestId('v2').classList.contains('is-speaking')).toBe(true);
    expect(screen.getByTestId('v1').classList.contains('sp-word')).toBe(false);
    boundary(9);
    expect(word()).toBe('war');
    fireEvent.click(screen.getByRole('button', { name: 'Beenden' }));
    expect(word()).toBeNull();
    expect(screen.getByTestId('v2').classList.contains('sp-word')).toBe(false);
  });

  it('a render while the same word is spoken repaints it without walking the text or measuring again', async () => {
    const data = chapterData(1, ['Im Anfang war das Wort.']);
    const view = render(<Pages data={data} />);
    await settle();
    fireEvent.click(button()!);
    boundary(3);
    expect(word()).toBe('Anfang');
    const walk = vi.spyOn(document, 'createTreeWalker');
    view.rerender(<Pages data={data} />);
    view.rerender(<Pages data={data} />);
    expect(walk).not.toHaveBeenCalled();
    expect(word()).toBe('Anfang');
    expect(screen.getByTestId('v1').classList.contains('sp-word')).toBe(true);
    // The next word is walked to and painted.
    boundary(10);
    expect(walk).toHaveBeenCalled();
    expect(word()).toBe('war');
    walk.mockRestore();
  });

  it('a text node changed in place under the spoken word is walked again, not kept (QA2 #13)', async () => {
    const data = chapterData(1, ['Im Anfang war das Wort.']);
    const view = render(<Pages data={data} />);
    await settle();
    fireEvent.click(button()!);
    boundary(3);
    expect(word()).toBe('Anfang');
    // The display changes the verse's text node in place (as toggling Hebrew vowels does): the same
    // word, now further on in the node.
    view.rerender(<Pages data={data} shown={(t) => t.replace('Im ', 'Im •• ')} />);
    expect(screen.getByTestId('v1').textContent).toContain('Im •• Anfang');
    expect(word()).toBe('Anfang');
  });

  it('marks only the verse when the setting is off, and paints again when it is turned on', async () => {
    useSpeech.setState({ highlightWords: false });
    render(<Pages data={chapterData(1, ['Im Anfang war das Wort.'])} />);
    await settle();
    fireEvent.click(button()!);
    boundary(3);
    expect(word()).toBeNull();
    expect(screen.getByTestId('v1').classList.contains('is-speaking')).toBe(true);
    act(() => useSpeech.setState({ highlightWords: true }));
    expect(word()).toBe('Anfang');
  });

  it('another speaker taking over clears the word', async () => {
    render(<Pages data={chapterData(1, ['Im Anfang war das Wort.'])} />);
    await settle();
    fireEvent.click(button()!);
    boundary(0);
    expect(word()).toBe('Im');
    act(() => claimSpeech({ stop: () => undefined }));
    expect(word()).toBeNull();
  });
});
