import { describe, expect, it, vi } from 'vitest';
import type { LiveSettings } from '../../ipc/api';
import { createLiveStore as makeStore } from '../store';
import { AudioOffers, audioOffersOf, mediaElementAudio } from './inputs';

const settings: LiveSettings = { config: { destinations: [], video: '720p30' }, keys: [], presets: [], platform: { supported: true, reason: null, os: 'macos', version: '15.0' }, movedKeys: [] };
const createLiveStore = () => makeStore(settings);
const element = () => new EventTarget() as unknown as HTMLMediaElement;

describe('audio offers', () => {
  it('keeps one offer per source; an old withdrawal does not remove a newer offer', () => {
    const offers = new AudioOffers();
    const changed = vi.fn();
    offers.subscribe(changed);
    const first = offers.offer({ sourceId: 'a', element: element() });
    const second = { sourceId: 'a', element: element() };
    offers.offer(second);
    first();
    expect(offers.get('a')).toBe(second);
    expect(offers.ids()).toEqual(['a']);
    expect(changed).toHaveBeenCalledTimes(2);
    expect(() => offers.offer({ sourceId: 'b' })).toThrow(/without sound/);
  });

  it('reports a level change once and forgets it with the offer', () => {
    const offers = new AudioOffers();
    const withdraw = offers.offer({ sourceId: 'a', element: element() });
    const v = offers.version;
    offers.level('a', false, 0.5);
    offers.level('a', false, 0.5);
    expect(offers.version).toBe(v + 1);
    expect(offers.levelOf('a')).toEqual({ muted: false, volume: 0.5 });
    withdraw();
    expect(offers.levelOf('a')).toBeUndefined();
    expect(offers.ids()).toEqual([]);
  });

  it('belong to their studio', () => {
    const a = createLiveStore();
    expect(audioOffersOf(a)).toBe(audioOffersOf(a));
    expect(audioOffersOf(a)).not.toBe(audioOffersOf(createLiveStore()));
  });
});

describe('media elements of video sources (package F)', () => {
  it('route only while a mixer runs; detach withdraws', () => {
    const store = createLiveStore();
    const routes = mediaElementAudio(store);
    const offers = audioOffersOf(store);
    const el = element();
    expect(routes.attach('v', el)).toBe(false);
    expect(offers.get('v')).toBeUndefined();
    offers.routesElements = true;
    expect(routes.attach('v', el)).toBe(true);
    expect(offers.get('v')?.element).toBe(el);
    routes.level('v', true, 1);
    expect(offers.levelOf('v')).toEqual({ muted: true, volume: 1 });
    routes.detach('v');
    expect(offers.get('v')).toBeUndefined();
  });
});
