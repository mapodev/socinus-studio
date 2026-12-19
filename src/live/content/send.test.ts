/** Workspace side of studio content (package S3): entries cleaned before they travel, verse pairs. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveMessage } from '../../ipc/api';

const sent = vi.hoisted(() => ({ messages: [] as { message: LiveMessage; open: boolean }[], state: null as unknown }));

vi.mock('../../ipc/api', async (original) => {
  const real = await original<typeof import('../../ipc/api')>();
  return {
    ...real,
    liveBridgeApi: {
      ...real.liveBridgeApi,
      send: async (message: LiveMessage, open: boolean) => {
        sent.messages.push({ message, open });
        return { seq: sent.messages.length, windowOpen: true };
      },
      state: async () => sent.state,
    },
  };
});

const { canonIdPairs, sendToLive, verseEntry } = await import('./send');
const { queueVerses } = await import('./ctx');
const { liveControl } = await import('./palette');
const { useUi } = await import('../../app/ui');

beforeEach(() => {
  sent.messages = [];
  sent.state = null;
  useUi.getState().showNotice(null);
});

describe('sendToLive', () => {
  it('cleans entries before they travel: no quote text, no unknown fields, no broken entries', async () => {
    await sendToLive({
      type: 'items',
      verb: 'queue',
      entries: [
        { id: 'q1', kind: 'quote', workId: 3, blockId: 9, start: 0, end: 40, author: 'Socinus', work: 'Praelectiones', text: 'PROTECTED' } as never,
        { id: 'x1', kind: 'point', number: '1', title: 'T', sub: '', extra: '<script>' } as never,
        { id: 'BAD ID', kind: 'point', number: '1', title: 'T', sub: '' },
      ],
    });
    const payload = JSON.stringify(sent.messages[0]!.message);
    expect(payload).not.toContain('PROTECTED');
    expect(payload).not.toContain('<script>');
    expect(sent.messages[0]!.message).toEqual({
      type: 'items',
      verb: 'queue',
      entries: [
        { id: 'q1', kind: 'quote', workId: 3, blockId: 9, start: 0, end: 40, author: 'Socinus', work: 'Praelectiones' },
        { id: 'x1', kind: 'point', number: '1', title: 'T', sub: '' },
      ],
    });
  });

  it('groups canon ids into pairs per chapter', () => {
    expect(canonIdPairs([43003018, 43003016, 43003017, 43003017, 43004001, 45008028])).toEqual([
      [43003016, 43003018],
      [43004001, 43004001],
      [45008028, 45008028],
    ]);
    expect(verseEntry('KJV', [1001001])).toMatchObject({ kind: 'verse', edition: 'KJV', ranges: [[1001001, 1001001]] });
  });

  it('"Add to run sheet" queues a verse entry and opens a closed Live Studio', async () => {
    await queueVerses('LUT1912', [43003016, 43003017]);
    expect(sent.messages).toHaveLength(1);
    expect(sent.messages[0]!.open).toBe(true);
    expect(sent.messages[0]!.message).toMatchObject({ type: 'items', verb: 'queue', entries: [{ kind: 'verse', edition: 'LUT1912', ranges: [[43003016, 43003017]] }] });
    expect(useUi.getState().notice?.text).toBeTruthy();
  });

  it('palette controls reach an open Live Studio only', async () => {
    await liveControl('next');
    expect(sent.messages).toHaveLength(0);
    expect(useUi.getState().notice?.text).toBeTruthy();
    sent.state = { phase: 'off', ack: 0, onAir: null, next: null, entries: [] };
    await liveControl('clear');
    expect(sent.messages[0]).toEqual({ message: { type: 'control', action: 'clear' }, open: false });
  });
});
