// @vitest-environment happy-dom
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../app/store';
import { translate, type UiLang } from '../../app/i18n';
import type { Anchor, NoteDocument } from '../../ipc/api';
import type { PanelProps } from '../registry';
import type { SermonDoc } from '../sermon/model';
import { IDLE_CLOCK, DEFAULT_SETTINGS } from './model';
import { useRun } from './run';

const calls: { fn: string; args: unknown[] }[] = [];
let stored: SermonDoc;
/** Changes the run sheet made as tool actions (`step`, one undo entry each), not typing. */
let steps = 0;

const SERMON = (): SermonDoc => ({
  type: 'sermon',
  passage: { canonFrom: 45_008_028, canonTo: 45_008_028 },
  version: 'KJV',
  lang: 'en',
  items: [
    { id: 'a', kind: 'point', level: 0, text: 'All things for good', refs: [] },
    { id: 'b', kind: 'point', level: 1, text: 'even suffering', refs: [] },
    { id: 'e', kind: 'point', level: 0, text: 'Nothing can separate us', refs: [] },
  ],
});

vi.mock('../../ipc/api', async (orig) => ({
  ...(await orig<typeof import('../../ipc/api')>()),
  inTauri: () => true,
  listenUserDataChanged: () => Promise.resolve(() => undefined),
  userApi: {
    listDocuments: () => Promise.resolve([{ id: 5, title: 'Rom 8 sermon', kind: 'sermon', folderId: null, tags: [], snippet: '', createdAt: 0, updatedAt: 0 }]),
    getDocument: (id: number) => Promise.resolve({ id, title: 'Rom 8 sermon', kind: 'sermon', folderId: null, doc: stored, tags: [], createdAt: 0, updatedAt: 0 } as unknown as NoteDocument),
    resolveQuotes: (anchors: Anchor[]) => {
      calls.push({ fn: 'resolveQuotes', args: [anchors] });
      return Promise.resolve(anchors.map(() => ({ parts: [{ canonId: 45_008_028, text: 'And we know that all things work together' }], source: 'KJV', protected: false, error: null })));
    },
  },
  sermonApi: {
    passageWords: (version: string, ranges: [number, number][]) => {
      calls.push({ fn: 'passageWords', args: [version, ranges] });
      return Promise.resolve(ranges.map(() => 120));
    },
  },
}));
vi.mock('../../app/workspaceApi', async (orig) => ({
  ...(await orig<typeof import('../../app/workspaceApi')>()),
  openPanel: (...args: unknown[]) => calls.push({ fn: 'openPanel', args }),
}));

const { PrompterPanel } = await import('./PrompterPanel');
const { PrompterView } = await import('./PrompterView');
const { RunSheetPane } = await import('../sermon/RunSheetPane');

const LANGS: UiLang[] = ['de', 'en', 'pl'];
const tr = (l: UiLang) => (key: string, vars?: Record<string, string | number>) => translate(l, key, vars);

function props(params: Record<string, unknown> = {}): PanelProps {
  return { params, api: { updateParameters: vi.fn(), id: 'p', title: 'x', onDidVisibilityChange: () => ({ dispose: () => undefined }), isVisible: true } as unknown } as unknown as PanelProps;
}

beforeEach(() => {
  calls.length = 0;
  stored = SERMON();
  useRun.setState({ docId: null, blocks: [], current: 0, jump: 0, playing: false, clock: IDLE_CLOCK, deckId: null, cueOf: {}, screen: false, settings: DEFAULT_SETTINGS });
});
afterEach(cleanup);

describe.each(LANGS)('PrompterPanel (%s)', (l) => {
  const t = tr(l);
  beforeEach(() => useSettings.setState({ uiLang: l }));

  it('shows the sermon as cue blocks with the passage text, a cue list and its controls', async () => {
    const { container } = render(<PrompterPanel {...props({ documentId: 5 })} />);
    await waitFor(() => expect(container.querySelectorAll('section.prompter-block')).toHaveLength(3));
    expect(screen.getByText(t('prompter.noSheet'))).toBeTruthy();
    const list = screen.getByRole('list', { name: t('prompter.cues') });
    expect(within(list).getAllByRole('button').map((b) => b.textContent)).toEqual([
      expect.stringContaining(t('runsheet.kind.reading')),
      expect.stringContaining('All things for good'),
      expect.stringContaining('Nothing can separate us'),
    ]);
    // the passage text comes through the read throttle (user_resolve_quotes)
    await waitFor(() => expect(container.querySelector('.prompter-p.verse')?.textContent).toContain('And we know'));
    expect(calls.find((c) => c.fn === 'resolveQuotes')!.args[0]).toEqual([{ type: 'bible', version: 'KJV', canonFrom: 45_008_028, canonTo: 45_008_028 }]);
    for (const key of ['prompter.prev', 'prompter.play', 'prompter.next', 'prompter.faster', 'prompter.slower', 'prompter.mirror', 'prompter.bigger', 'prompter.smaller', 'prompter.resetRun']) {
      expect(screen.getByRole('button', { name: t(key) }), key).toBeTruthy();
    }
    expect(screen.getByRole('button', { name: new RegExp(t('prompter.startRun')) })).toBeTruthy();
    expect(screen.getByText(t('prompter.keys'))).toBeTruthy();
    expect(screen.getByRole('document', { name: t('prompter.stage') })).toBeTruthy();
  });

  it('answers the keys of a remote or foot pedal and highlights the current cue', async () => {
    const { container } = render(<PrompterPanel {...props({ documentId: 5 })} />);
    await waitFor(() => expect(container.querySelectorAll('section.prompter-block')).toHaveLength(3));
    const root = screen.getByTestId('prompter-root');
    fireEvent.keyDown(root, { key: 'PageDown' });
    expect(useRun.getState().current).toBe(1);
    await waitFor(() => expect(container.querySelector('section.prompter-block.current')?.textContent).toContain('All things for good'));
    fireEvent.keyDown(root, { key: ' ' });
    expect(useRun.getState().playing).toBe(true);
    expect(screen.getByRole('button', { name: t('prompter.pause') })).toBeTruthy();
    fireEvent.keyDown(root, { key: ' ' });
    fireEvent.keyDown(root, { key: 'ArrowDown' });
    expect(useRun.getState().settings.speed).toBe(DEFAULT_SETTINGS.speed + 1);
    fireEvent.keyDown(root, { key: 'm' });
    await waitFor(() => expect(container.querySelector('.prompter.mirrored')).toBeTruthy());
    fireEvent.keyDown(root, { key: 'ArrowLeft' });
    expect(useRun.getState().current).toBe(0);
    // a click in the cue list goes there too
    fireEvent.click(within(screen.getByRole('list', { name: t('prompter.cues') })).getAllByRole('button')[2]!);
    expect(useRun.getState().current).toBe(2);
  });

  it('uses the stored run sheet with its own cues and starts the run clock', async () => {
    stored = { ...SERMON(), runSheet: { cues: [{ id: 'song', kind: 'song', title: '', plannedS: 240, notes: 'Hymn 12' }, { id: 'p', kind: 'point', title: 'All things for good', plannedS: 300, src: 'a' }] } };
    const { container } = render(<PrompterPanel {...props({ documentId: 5 })} />);
    await waitFor(() => expect(container.querySelectorAll('section.prompter-block')).toHaveLength(2));
    expect(screen.queryByText(t('prompter.noSheet'))).toBeNull();
    expect(container.querySelector('.prompter-p.cue')?.textContent).toBe('Hymn 12');
    fireEvent.click(screen.getByRole('button', { name: new RegExp(t('prompter.startRun')) }));
    expect(useRun.getState().clock.startedAt).not.toBeNull();
    await waitFor(() => expect(container.querySelector('.prompter-hud-time')?.textContent).toBe(t('prompter.elapsed', { e: '0:00', p: '4:00' })));
    expect(screen.getByRole('button', { name: new RegExp(t('prompter.stopRun')) })).toBeTruthy();
  });
});

describe.each(LANGS)('PrompterView over time (%s)', (l) => {
  it('turns the cue clock gently warm near the end and says how far over it is', () => {
    const t = tr(l);
    const blocks = [{ cueId: 'a', kind: 'prayer' as const, title: 'Opening prayer', plannedS: 100, main: false, paragraphs: [{ kind: 'cue' as const, text: 'Thanks' }] }];
    const now = Date.now();
    const view = (spentMs: number) => (
      <PrompterView blocks={blocks} current={0} jump={0} playing={false} settings={DEFAULT_SETTINGS} clock={{ startedAt: now - spentMs, cue: 'a', since: now - spentMs, spent: {} }} t={t} />
    );
    const { container, rerender } = render(view(90_000));
    expect(container.querySelector('.prompter-hud-time')!.getAttribute('data-status')).toBe('near');
    rerender(view(130_000));
    const time = container.querySelector('.prompter-hud-time')!;
    expect(time.getAttribute('data-status')).toBe('over');
    expect(time.textContent).toBe(t('prompter.over', { t: '0:30' }));
    expect(container.querySelector('.prompter-hud-cue')!.textContent).toContain(t('runsheet.kind.prayer'));
  });
});

describe.each(LANGS)('RunSheetPane (%s)', (l) => {
  const t = tr(l);
  beforeEach(() => useSettings.setState({ uiLang: l }));

  function Harness({ initial }: { initial: SermonDoc }) {
    const [doc, setDoc] = useState(initial);
    stored = doc;
    return (
      <RunSheetPane
        doc={doc}
        title="Rom 8 sermon"
        docId={5}
        wpm={120}
        words={new Map([['45008028-45008028', 240]])}
        versions={[]}
        group={null}
        setDoc={(fn) => setDoc((d) => fn(d))}
        step={(fn) => {
          steps++;
          setDoc((d) => fn(d));
        }}
        flush={() => Promise.resolve()}
        onClose={() => undefined}
      />
    );
  }

  it('builds the run sheet from the sermon in one click and edits it', async () => {
    render(<Harness initial={SERMON()} />);
    expect(screen.getByText(t('runsheet.empty'))).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: new RegExp(t('runsheet.build')) }));
    const rows = () => [...document.querySelectorAll('li.runsheet-cue')];
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(stored.runSheet!.cues.map((c) => c.kind)).toEqual(['reading', 'point', 'point']);
    const built = steps;
    expect(built).toBeGreaterThan(0);
    // sermon text 240 words at 120 wpm = 2:00, running clock 0:00 / 2:00 …
    expect(rows().map((r) => r.querySelector('.runsheet-at')!.textContent)).toEqual(['0:00', '2:00', '2:03']);
    expect(screen.getByText(t('runsheet.total', { t: clock(stored) }))).toBeTruthy();
    // a duration typed by hand is kept as fixed
    const duration = rows()[1]!.querySelector('input.runsheet-duration') as HTMLInputElement;
    expect(duration.getAttribute('aria-label')).toBe(t('runsheet.duration'));
    fireEvent.change(duration, { target: { value: '5:30' } });
    fireEvent.keyDown(duration, { key: 'Enter' });
    await waitFor(() => expect(stored.runSheet!.cues[1]).toMatchObject({ plannedS: 330, fixed: true }));
    expect(steps).toBe(built);
    fireEvent.change(duration, { target: { value: 'soon' } });
    fireEvent.blur(duration);
    expect(duration.getAttribute('aria-invalid')).toBe('true');
    // an own cue at the end with its kind as title, the start time gives times of day
    fireEvent.change(screen.getByRole('combobox', { name: t('runsheet.addKind') }), { target: { value: 'prayer' } });
    fireEvent.click(screen.getByRole('button', { name: new RegExp(t('runsheet.add')) }));
    await waitFor(() => expect(rows()).toHaveLength(4));
    expect(steps).toBe(built + 1);
    expect(stored.runSheet!.cues[3]).toMatchObject({ kind: 'prayer', title: t('runsheet.kind.prayer'), plannedS: 120 });
    const start = document.querySelector('input.runsheet-start') as HTMLInputElement;
    fireEvent.change(start, { target: { value: '10:00' } });
    fireEvent.keyDown(start, { key: 'Enter' });
    await waitFor(() => expect(rows()[1]!.querySelector('.runsheet-at')!.textContent).toBe('10:02'));
    // moving and removing
    fireEvent.click(within(rows()[3] as HTMLElement).getByRole('button', { name: t('runsheet.up') }));
    await waitFor(() => expect(stored.runSheet!.cues[2]!.kind).toBe('prayer'));
    fireEvent.click(within(rows()[2] as HTMLElement).getByRole('button', { name: t('runsheet.remove') }));
    await waitFor(() => expect(rows()).toHaveLength(3));
    // the teleprompter opens for this sermon
    await act(async () => fireEvent.click(screen.getByRole('button', { name: new RegExp(t('runsheet.openPrompter')) })));
    expect(calls.find((c) => c.fn === 'openPanel')!.args.slice(0, 1)).toEqual(['prompter']);
  });
});

function clock(doc: SermonDoc): string {
  const total = doc.runSheet!.cues.reduce((n, c) => n + c.plannedS, 0);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}
