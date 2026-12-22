// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PanelProps } from '../registry';
import type { DossierPage } from '../../ipc/dossier';

// Every request of the page goes through `invoke`: read aloud must add none.
const invoke = vi.hoisted(() => vi.fn((_cmd: string, _args?: unknown): Promise<unknown> => Promise.resolve(null)));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('../../app/workspaceApi', () => ({ openDossier: vi.fn(), openPanel: vi.fn(), openEntity: vi.fn(), openDocument: vi.fn() }));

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
    spoken.push(u);
    queue.push(u);
  },
  cancel: vi.fn(() => {
    const was = queue;
    queue = [];
    for (const u of was) u.onerror?.();
  }),
  pause: vi.fn(),
  resume: vi.fn(),
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
};
Object.assign(globalThis, { SpeechSynthesisUtterance: FakeUtterance });
Object.defineProperty(window, 'speechSynthesis', { value: synthesis, configurable: true });
Element.prototype.scrollIntoView = () => undefined;

const { DossierPanel } = await import('./DossierPanel');
const { dossierSections, dossierPartElement, speechItems } = await import('./speech');
const { speakable } = await import('../../app/speech/queue');
const { claimSpeech } = await import('../../app/speech/engine');
const { useSettings } = await import('../../app/store');
const { translate } = await import('../../app/i18n');
const { dossierById } = await import('../slides/dossiers');

const finishCurrent = () =>
  act(() => {
    const u = queue.shift();
    u?.onend?.();
  });

// Made-up texts (no dossier text of the package in the public repo); the index entry is the bundled one.
const ID = 'joh-1-1';
const PAGE = (lang: string): DossierPage => {
  const index = dossierById(ID, lang)!;
  return {
    dossier: {
      id: ID,
      group: index.group,
      groupTitle: 'Group',
      lang,
      label: index.label,
      canonFrom: index.canonFrom,
      canonTo: index.canonTo,
      focus: index.canonFrom,
      title: index.title,
      question: index.question,
      keyTerms: [{ testament: 'NT', strong: 3056, note: 'Term note one.', lemma: 'λόγος', translit: 'logos', gloss: { text: 'word', lang, fallback: false } }],
      textNote: null,
      common: { summary: 'Common summary.', arguments: [{ kind: 'grammar', text: 'Common argument one.' }] },
      socinian: { summary: 'Socinian summary.', arguments: [{ kind: 'context', text: 'Socinian argument one.' }, { kind: 'parallel', text: 'Socinian argument two.' }] },
      background: 'Background text.',
      compare: [{ canonFrom: 43_010_030, canonTo: 43_010_030 }],
      related: [],
    },
    related: [],
  };
};

// A work passage on the page (protected text): it must never be read aloud.
const WORK = {
  refId: 1, workId: 1, workTitle: 'A work', workAuthor: null, workLang: 'en', sectionId: 1, sectionTitle: 'A section', blockId: 1,
  inFootnote: false, exact: true, editorial: false, raw: '', excerpt: { text: 'WORK-MARKER passage.', highlightStart: 0, highlightEnd: 4, cutStart: false, cutEnd: false },
};
/** `dossier_get` held back until `release` (the page before its text arrives). */
let held: (() => void) | null = null;

function answer(cmd: string, args?: unknown): Promise<unknown> {
  const uiLang = (args as { uiLang?: string } | undefined)?.uiLang ?? 'en';
  if (cmd === 'dossier_get') return held ? new Promise((resolve) => (held = () => resolve(PAGE(uiLang)))) : Promise.resolve(PAGE(uiLang));
  if (cmd === 'passage_text') return Promise.resolve([{ version: 'BSB', verses: [{ canonId: 43_001_001, book: 43, chapter: 1, verse: 1, text: 'Verse text ¶ one.' }] }]);
  if (cmd === 'dossier_passages') return Promise.resolve({ passages: { hits: [WORK], total: 1 }, anchors: [null], lang: uiLang, langFallback: false });
  return Promise.resolve([]);
}

const props = (): PanelProps =>
  ({
    params: { id: ID },
    api: { updateParameters: vi.fn(), id: 'p', title: 'x', onDidVisibilityChange: () => ({ dispose: () => undefined }), isVisible: true },
  }) as unknown as PanelProps;

async function openPage() {
  render(<DossierPanel {...props()} />);
  await act(async () => {
    await Promise.resolve();
  });
  await screen.findByText('Background text.');
  await screen.findByText('Verse text ¶ one.');
}

beforeEach(() => {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  voices = [{ name: 'Samantha', lang: 'en-US', voiceURI: 'samantha', localService: true, default: true }];
  queue = [];
  spoken.length = 0;
  invoke.mockReset();
  invoke.mockImplementation(answer);
  held = null;
  synthesis.cancel.mockClear();
  useSettings.setState({ uiLang: 'en' });
});
afterEach(() => {
  cleanup();
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

describe('dossier sections', () => {
  const t = (k: string) => `<${k}>`;
  it('reads the page in order and leaves out lists of links and the work passages', () => {
    const page = PAGE('en').dossier;
    const s = dossierSections({ title: 'T', question: 'Q?' }, [{ canonId: 1, text: 'V ¶' }], page, t);
    expect(s.map((x) => x.key)).toEqual(['head', 'verse', 'terms', 'common', 'socinian', 'background']);
    expect(s.find((x) => x.key === 'verse')!.parts).toEqual([{ key: 'verse.1', text: 'V', offsets: [0] }]);
    expect(s.find((x) => x.key === 'common')!.parts.map((p) => p.text)).toEqual(['<dossier.common>', 'Common summary.', '<dossier.kind.grammar>', 'Common argument one.']);
    expect(s.find((x) => x.key === 'terms')!.parts.map((p) => p.key)).toEqual(['terms.h', 'terms.0.translit', 'terms.0.gloss', 'terms.0.note']);
    expect(speechItems(s).map((i) => i.verse)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('reads only the head and the passage before the full text is there', () => {
    expect(dossierSections({ title: 'T', question: '' }, [], null, t)).toEqual([{ key: 'head', parts: [{ key: 'head.title', text: 'T', offsets: [0] }] }]);
  });
});

describe('read aloud on the dossier page', () => {
  it('speaks what the page shows, section by section, without any request', async () => {
    await openPage();
    const before = invoke.mock.calls.length;
    await act(async () => fireEvent.click(screen.getByTestId('dossier-read-aloud')));
    expect(document.querySelector('[aria-live="polite"]')!.textContent).toBe('Reading aloud');
    const head = document.querySelector('[data-speak-section="head"]')!;
    expect(head.classList.contains('is-speaking')).toBe(true);
    expect(spoken.map((u) => u.text)).toEqual([dossierById(ID, 'en')!.title]);
    expect(spoken[0]!.lang).toBe('en-US');
    await finishCurrent();
    await finishCurrent();
    expect(document.querySelector('[data-speak-section="verse"]')!.classList.contains('is-speaking')).toBe(true);
    expect(head.classList.contains('is-speaking')).toBe(false);
    expect(spoken[2]!.text).toBe('Verse text one.');
    // Next section, then stop from the bar.
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Next section' })));
    expect(document.querySelector('[data-speak-section="terms"]')!.classList.contains('is-speaking')).toBe(true);
    expect(screen.getByText('Section 3 of 6')).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Stop' })));
    expect(document.querySelector('.is-speaking')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Read aloud' })).toBeNull();
    expect(document.querySelector('[aria-live="polite"]')!.textContent).toBe('Reading stopped');
    expect(document.activeElement).toBe(screen.getByTestId('dossier-read-aloud'));
    expect(invoke.mock.calls.length).toBe(before);
  });

  it('reads the whole page but never the work passages', async () => {
    await openPage();
    await waitFor(() => expect(document.querySelector('.ds-works')!.textContent).toContain('WORK-MARKER'));
    expect(document.querySelector('.ds-works [data-speak-part], .ds-works [data-speak-section]')).toBeNull();
    await act(async () => fireEvent.click(screen.getByTestId('dossier-read-aloud')));
    for (let i = 0; i < 40 && queue.length > 0; i++) await finishCurrent();
    expect(screen.queryByRole('group', { name: 'Read aloud' })).toBeNull();
    expect(spoken.map((u) => u.text)).toContain('Background text.');
    expect(spoken.some((u) => u.text.includes('WORK-MARKER'))).toBe(false);
  });

  it('pauses and goes on with the same part', async () => {
    await openPage();
    await act(async () => fireEvent.click(screen.getByTestId('dossier-read-aloud')));
    await finishCurrent();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Pause' })));
    expect(synthesis.cancel).toHaveBeenCalled();
    const said = spoken.length;
    await act(async () => fireEvent.click(screen.getByRole('button', { name: translate('en', 'speech.play') })));
    expect(spoken.length).toBe(said + 1);
    expect(spoken[said]!.text).toBe(spoken[said - 1]!.text);
  });

  it('starts only once the page has loaded, and stops when it changes or closes', async () => {
    held = () => undefined;
    voices = [...voices, { name: 'Anna', lang: 'de-DE', voiceURI: 'anna', localService: true, default: false }];
    render(<DossierPanel {...props()} />);
    await screen.findByText('Verse text ¶ one.');
    const button = screen.getByTestId('dossier-read-aloud');
    expect(button.getAttribute('aria-disabled')).toBe('true');
    await act(async () => fireEvent.click(button));
    expect(spoken).toEqual([]);
    await act(async () => {
      const release = held!;
      held = null;
      release();
    });
    await screen.findByText('Background text.');
    expect(button.getAttribute('aria-disabled')).toBeNull();
    await act(async () => fireEvent.click(button));
    expect(spoken.length).toBe(1);
    // another language: another page
    await act(async () => useSettings.setState({ uiLang: 'de' }));
    expect(screen.queryByRole('group', { name: 'Vorlesen' })).toBeNull();
    expect(document.querySelector('.is-speaking')).toBeNull();
    await screen.findByText('Background text.');
    await act(async () => fireEvent.click(screen.getByTestId('dossier-read-aloud')));
    expect(screen.getByRole('group', { name: 'Vorlesen' })).toBeTruthy();
    synthesis.cancel.mockClear();
    cleanup();
    expect(synthesis.cancel).toHaveBeenCalled();
  });

  it('every part is the text of its element on the page (hook for word highlighting)', async () => {
    await openPage();
    const page = document.querySelector<HTMLElement>('.ds-page')!;
    const sections = dossierSections(dossierById(ID, 'en')!, [{ canonId: 43_001_001, text: 'Verse text ¶ one.' }], PAGE('en').dossier, (k, v) => translate('en', k, v));
    for (const s of sections) {
      const box = page.querySelector(`[data-speak-section="${s.key}"]`);
      expect(box, s.key).not.toBeNull();
      for (const p of s.parts) {
        const el = dossierPartElement(page, p.key);
        expect(el, p.key).not.toBeNull();
        expect(box!.contains(el), p.key).toBe(true);
        expect(speakable(el!.textContent ?? ''), p.key).toBe(p.text);
      }
    }
  });

  it('stops when another panel starts reading', async () => {
    await openPage();
    await act(async () => fireEvent.click(screen.getByTestId('dossier-read-aloud')));
    expect(screen.getByRole('group', { name: 'Read aloud' })).toBeTruthy();
    await act(async () => claimSpeech({ stop: () => undefined }));
    expect(screen.queryByRole('group', { name: 'Read aloud' })).toBeNull();
    expect(document.querySelector('.is-speaking')).toBeNull();
  });

  it('says when the language of the dossier has no voice', async () => {
    voices = [{ name: 'Anna', lang: 'de-DE', voiceURI: 'anna', localService: true, default: true }];
    await openPage();
    const b = screen.getByTestId('dossier-read-aloud');
    expect(b.getAttribute('aria-disabled')).toBe('true');
    await act(async () => fireEvent.click(b));
    expect(spoken).toEqual([]);
  });
});

describe('word highlighting on the dossier page (AB8)', () => {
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
      escape: (s: string) => s.replace(/["\\]/g, '\\$&'),
      highlights: { set: (k: string, v: { ranges: Range[] }) => painted.set(k, v), delete: (k: string) => painted.delete(k) },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  const word = () => painted.get('sz-speech-word')?.ranges[0] ?? null;
  const boundary = (charIndex: number) =>
    act(() => {
      (queue[0] as unknown as { onboundary?: (e: { name: string; charIndex: number }) => void }).onboundary?.({ name: 'word', charIndex });
    });

  it('paints the spoken word inside its part, mapped back over removed signs', async () => {
    await openPage();
    await act(async () => fireEvent.click(screen.getByTestId('dossier-read-aloud')));
    await finishCurrent();
    await finishCurrent();
    expect(spoken[2]!.text).toBe('Verse text one.');
    // "one" comes after the pilcrow, which is not spoken: the range lies in the element's own text.
    boundary(11);
    const r = word()!;
    expect(r.toString()).toBe('one');
    expect((r.startContainer.parentElement as HTMLElement).dataset.speakPart).toBe('verse.43001001');
    expect(document.querySelector('[data-speak-section="verse"]')!.classList.contains('sp-word')).toBe(true);
    await finishCurrent();
    expect(word()).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Stop' })));
    expect(document.querySelector('.sp-word')).toBeNull();
  });
});
