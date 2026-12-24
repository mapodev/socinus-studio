// @vitest-environment happy-dom
/**
 * Recording (package K) through the studio: record-only starts the Rust session before the
 * encoders and stops both; stream and recording start and stop independently; a recording Rust
 * stops by itself (disk full) ends with its reason; a refused start says how much space is free;
 * an output the worker stops while recording off air shows in the panel with "Resume output".
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveRecordStatus, LiveSettings } from '../ipc/api';

const state = vi.hoisted(() => ({
  calls: [] as string[],
  status: null as LiveRecordStatus | null,
  startError: null as string | null,
  /** The engine's event callbacks (the preview panel's), to report an output the worker stopped. */
  events: null as null | { degraded: (d: { format: string; action: 'stopped'; reason: 'lag'; width: number; height: number }) => void },
}));

const settings = (): LiveSettings => ({
  config: {
    destinations: [{ id: 'd1', name: 'YouTube', preset: 'youtube', server: 'rtmps://a.rtmp.youtube.com/live2', output: 'landscape', enabled: true }],
    video: '720p30',
  },
  keys: ['d1'],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '15.0' },
  movedKeys: [],
});

const recordStatus = (s: Partial<LiveRecordStatus> = {}): LiveRecordStatus => ({
  state: 'recording',
  reason: null,
  error: null,
  elapsedMs: 65_000,
  bytes: 12 * 1024 ** 2,
  freeBytes: 200 * 1024 ** 3,
  remainingS: 4 * 3600 + 20 * 60,
  lowDisk: false,
  droppedFragments: 0,
  folder: '~/Movies/Socinus Studio',
  files: [],
  ...s,
});

const info = () => ({ folder: '~/Movies/Socinus Studio', folderIsDefault: true, freeBytes: 200 * 1024 ** 3, startMinBytes: 2 * 1024 ** 3, lowBytes: 5 * 1024 ** 3, stopBytes: 1024 ** 3, recent: [] });

vi.mock('../ipc/api', async (original) => ({
  ...(await original<typeof import('../ipc/api')>()),
  inTauri: () => true,
  listenHere: async () => () => undefined,
  api: { listVersions: async () => [] },
  preachingApi: { save: async () => ({ id: 's1' }) },
  liveApi: {
    settings: async () => settings(),
    takeCue: async () => null,
    status: async () => null,
    showLoad: async () => null,
    showSave: async (id: string) => ({ id, name: '', updatedAt: 0, scenes: 1, readOnly: false }),
    showList: async () => [],
    mediaList: async () => ({ items: [], totalBytes: 0, maxBytes: 0, maxItems: 0 }),
    start: async (req: { outputs: { width: number }[]; destinations: string[] }) => void state.calls.push(`start ${req.outputs[0]!.width} ${req.destinations.join(',')}`),
    stop: async () => void state.calls.push('stop'),
  },
  liveRecordApi: {
    info: async () => info(),
    pickFolder: async () => null,
    resetFolder: async () => info(),
    start: async (req: { formats: string[]; outputs: { width: number }[] }) => {
      state.calls.push(`recordStart ${req.formats.join(',')} ${req.outputs[0]!.width}`);
      if (state.startError) throw new Error(state.startError);
      return recordStatus({ state: 'waiting', elapsedMs: 0, bytes: 0 });
    },
    stop: async () => {
      state.calls.push('recordStop');
      return { files: [{ id: 'f1', name: '2026-12-19 18-30-00 Show.mp4', format: 'landscape', bytes: 12 * 1024 ** 2, durationMs: 65_000 }], sessionEnded: true };
    },
    pause: async (paused: boolean) => void state.calls.push(`pause ${paused}`),
    status: async () => state.status,
    reveal: async (id: string) => void state.calls.push(`reveal ${id}`),
  },
}));

vi.mock('./support', () => ({
  probeEnvironment: async () => ({}),
  supportOf: () => ({ ok: true }),
}));

vi.mock('./engine', () => ({
  PUSH_BACKLOG_WARN: 100,
  LiveEngine: class {
    constructor(_canvas: unknown, _video: unknown, _label: unknown, events: typeof state.events) {
      state.events = events;
    }
    sampleRate = 48_000;
    closed = false;
    setMicrophone = async () => undefined;
    setLowerThird = async () => undefined;
    // The show changed (the recording choice): the compositor follows it.
    setComposition = () => undefined;
    requestKeyFrame = () => undefined;
    startEncoding = async (outputs: { width: number }[]) => void state.calls.push(`encode ${outputs[0]!.width}`);
    stopEncoding = async () => void state.calls.push('stopEncoding');
    resumeOutput = async (format: string) => {
      state.calls.push(`resume ${format}`);
      return { ok: true, error: null };
    };
    dispose = () => undefined;
  },
}));

const { LiveStudio } = await import('./LiveStudio');
const { useSettings } = await import('../app/store');
await import('./texts');

beforeEach(() => {
  useSettings.setState({ uiLang: 'en' });
  state.calls = [];
  state.status = recordStatus();
  state.startError = null;
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { enumerateDevices: async () => [], addEventListener: () => undefined, removeEventListener: () => undefined },
  });
});
afterEach(cleanup);

async function settle() {
  for (let i = 0; i < 20; i++) await act(async () => undefined);
}

async function click(name: string) {
  await act(async () => void fireEvent.click(screen.getByRole('button', { name })));
  await settle();
}

async function studio() {
  render(<LiveStudio />);
  await settle();
  // The recording dock shares its group with the other setup docks (package P): bring it to the front.
  await act(async () => void fireEvent.pointerDown(screen.getByRole('tab', { name: 'Recording' })));
  await settle();
}

/** The studio's message line (dockview's announcements are a second, empty alert region). */
const messageLine = () => screen.getAllByRole('alert').find((e) => e.classList.contains('live-message'))!;

describe('Live Studio recording', () => {
  it('records without a stream: Rust session first, then the encoders; Stop ends both', async () => {
    await studio();
    await click('Start recording');
    expect(state.calls).toEqual(['recordStart landscape 1280', 'encode 1280']);
    // The first status poll: REC with the time, size, free space and time left.
    expect(screen.getByText('REC')).toBeTruthy();
    // The recording dock and the record button of the controls dock (package P) show the time.
    expect(screen.getAllByText('1:05')).toHaveLength(2);
    expect(screen.getByText('Room for about 4 h 20 min')).toBeTruthy();
    expect(screen.getByText('Recording only, not on air')).toBeTruthy();
    expect(screen.getAllByRole('status')[0]!.textContent).toBe('Off air');
    await click('Stop recording');
    expect(state.calls.slice(2)).toEqual(['stopEncoding', 'recordStop']);
    await click('Show in Finder');
    expect(state.calls.at(-1)).toBe('reveal f1');
    expect(screen.getByRole('button', { name: 'Start recording' })).toBeTruthy();
  });

  it('goes live while recording without starting the encoders again, and ends the stream alone', async () => {
    await studio();
    await click('Start recording');
    await click('Go live');
    expect(state.calls).toEqual(['recordStart landscape 1280', 'encode 1280', 'start 1280 d1']);
    expect(screen.getAllByRole('status')[0]!.textContent).toBe('On air');
    await click('End stream');
    // The encoders and the recording go on.
    expect(state.calls.slice(3)).toEqual(['stop']);
    expect(screen.getByRole('button', { name: 'Stop recording' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Go live' })).toBeTruthy();
    await click('Stop recording');
    expect(state.calls.slice(4)).toEqual(['stopEncoding', 'recordStop']);
  });

  it('records while live and stops the recording without ending the stream', async () => {
    await studio();
    await click('Go live');
    await click('Start recording');
    expect(state.calls).toEqual(['start 1280 d1', 'encode 1280', 'recordStart landscape 1280']);
    await click('Pause');
    expect(state.calls.at(-1)).toBe('pause true');
    await click('Stop recording');
    expect(state.calls.at(-1)).toBe('recordStop');
    expect(screen.getAllByRole('status')[0]!.textContent).toBe('On air');
    await click('End stream');
    expect(state.calls.slice(-2)).toEqual(['stopEncoding', 'stop']);
  });

  it('ends a recording Rust stopped at the disk mark and says the file is complete', async () => {
    state.status = recordStatus({ state: 'stopped', reason: 'diskFull' });
    await studio();
    await click('Start recording');
    expect(state.calls).toEqual(['recordStart landscape 1280', 'encode 1280', 'stopEncoding', 'recordStop']);
    expect(messageLine().textContent).toMatch(/disk is almost full\. The file is saved completely/);
    expect(screen.getByRole('button', { name: 'Start recording' })).toBeTruthy();
  });

  it('refuses to start with too little space and says how much is free', async () => {
    state.startError = '[live] record: low disk space: 1073741824';
    await studio();
    await click('Start recording');
    expect(state.calls).toEqual(['recordStart landscape 1280']);
    expect(messageLine().textContent).toBe('Not enough disk space to record (1 GB free). Please free some space or choose another folder.');
    expect(screen.getByRole('button', { name: 'Go live' })).toBeTruthy();
  });

  it('saves the choice of formats with the show', async () => {
    await studio();
    await act(async () => void fireEvent.change(screen.getByRole('combobox', { name: 'Record' }), { target: { value: 'both' } }));
    await settle();
    expect(screen.getByText('Only one format is active: one file.')).toBeTruthy();
  });

  it('shows an output the worker stopped while recording off air and resumes it', async () => {
    await studio();
    await click('Start recording');
    await act(async () => state.events!.degraded({ format: 'landscape', action: 'stopped', reason: 'lag', width: 1280, height: 720 }));
    await settle();
    expect(screen.getByText(/stopped: its recording has sound only until it is resumed\./)).toBeTruthy();
    await click('Resume output');
    expect(state.calls.slice(-1)).toEqual(['resume landscape']);
    expect(screen.queryByRole('button', { name: 'Resume output' })).toBeNull();
  });
});
