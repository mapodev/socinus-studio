// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChapterData, ReaderVerse } from '../../ipc/reader';

vi.mock('@tauri-apps/api/core', () => ({ invoke: () => Promise.resolve(null) }));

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
