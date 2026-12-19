/** Calls of the bridge for studio content on air: command names, arguments, raw picture bodies. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { liveBridgeApi, LIVE_ITEM, LIVE_STATE } from './liveBridge';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

describe('liveBridgeApi', () => {
  beforeEach(() => {
    invoke.mockReset();
    invoke.mockResolvedValue(null);
  });

  it('names the events and the commands', async () => {
    expect([LIVE_ITEM, LIVE_STATE]).toEqual(['live:item', 'live:state']);
    await liveBridgeApi.send({ type: 'control', action: 'next' });
    await liveBridgeApi.send({ type: 'items', verb: 'queue', entries: [{ id: 'a', kind: 'point', title: 'One' }] }, true);
    await liveBridgeApi.takePending();
    await liveBridgeApi.takePending(7);
    await liveBridgeApi.publish({ phase: 'off', ack: 7, onAir: null, next: 'a', entries: [] });
    await liveBridgeApi.state();
    await liveBridgeApi.qaGuardUnits();
    expect(invoke.mock.calls).toEqual([
      ['live_send', { message: { type: 'control', action: 'next' }, open: false }],
      ['live_send', { message: { type: 'items', verb: 'queue', entries: [{ id: 'a', kind: 'point', title: 'One' }] }, open: true }],
      ['live_take_pending', { after: 0 }],
      ['live_take_pending', { after: 7 }],
      ['live_publish', { state: { phase: 'off', ack: 7, onAir: null, next: 'a', entries: [] } }],
      ['live_state'],
      ['qa_guard_units'],
    ]);
  });

  it('puts a picture as a raw body with its name URI-encoded in a header', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    await liveBridgeApi.mediaPut(png, 'Atlas – Raków');
    await liveBridgeApi.mediaPut(png);
    expect(invoke.mock.calls[0]).toEqual(['live_media_put', png, { headers: { 'x-media-name': 'Atlas%20%E2%80%93%20Rak%C3%B3w' } }]);
    expect(invoke.mock.calls[1]![2]).toEqual({ headers: { 'x-media-name': '' } });
  });
});
