/**
 * How show sources offer their sound to the audio mixer (package H), so the mixer needs no change
 * for a new kind of source:
 *
 * ```ts
 * const withdraw = audioOffersOf(store).offer({ sourceId, track });     // a live audio track
 * const withdraw = audioOffersOf(store).offer({ sourceId, element });   // a <video>/<audio> element
 * audioOffersOf(store).level(sourceId, muted, volume);                  // the source's own level
 * withdraw();                                                           // the sound is gone
 * ```
 *
 * The mixer shows a channel for every offered source (saved settings or defaults) and routes the
 * sound into the program mix and the monitor; the source's own level and mute act before the
 * channel's fader. An element is taken over with `createMediaElementSource`, which works once per
 * element and takes its sound away from the speakers: offer an element only after asking
 * `routesElements` (true while a mixer runs), and keep it muted otherwise.
 *
 * Package F (video files) routes its `<video>` elements through `mediaElementAudio(store)`, which
 * has the shape of its `VideoAudio` (`provideVideoAudio`); the screen source (package G) offers
 * the system-audio track of a capture where the webview gives one (Windows).
 */
import type { LiveStore } from '../store';
import type { SourceLevel } from './plan';

export interface AudioOffer {
  /** The show source the sound belongs to (one offer per source; a new offer replaces the old). */
  sourceId: string;
  /** A live audio track (screen capture), or */
  track?: MediaStreamTrack;
  /** a media element (video file); its sound then plays only through the mixer. */
  element?: HTMLMediaElement;
}

export class AudioOffers {
  private readonly offers = new Map<string, AudioOffer>();
  private readonly levels = new Map<string, SourceLevel>();
  private readonly listeners = new Set<() => void>();
  /** A mixer that can take media elements runs (set by the mixer). */
  routesElements = false;
  /** Bumped by every change (snapshot for `useSyncExternalStore`). */
  version = 0;

  /** Offers the sound of a source; returns the withdrawal (a no-op once replaced). */
  offer(o: AudioOffer): () => void {
    if (!o.track && !o.element) throw new Error('[live] audio offer without sound');
    this.offers.set(o.sourceId, o);
    this.emit();
    return () => {
      if (this.offers.get(o.sourceId) !== o) return;
      this.offers.delete(o.sourceId);
      this.levels.delete(o.sourceId);
      this.emit();
    };
  }

  /** The source's own level (0…1) and mute, applied before the channel's fader. */
  level(sourceId: string, muted: boolean, volume: number): void {
    const was = this.levels.get(sourceId);
    if (was && was.muted === muted && was.volume === volume) return;
    this.levels.set(sourceId, { muted, volume });
    this.emit();
  }

  get(sourceId: string): AudioOffer | undefined {
    return this.offers.get(sourceId);
  }

  levelOf(sourceId: string): SourceLevel | undefined {
    return this.levels.get(sourceId);
  }

  /** Source ids with sound, in the order they were offered. */
  ids(): string[] {
    return [...this.offers.keys()];
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  private emit(): void {
    this.version += 1;
    for (const l of this.listeners) l();
  }
}

const byStore = new WeakMap<LiveStore, AudioOffers>();

/** The audio offers of a studio (made on first use). */
export function audioOffersOf(store: LiveStore): AudioOffers {
  let offers = byStore.get(store);
  if (!offers) {
    offers = new AudioOffers();
    byStore.set(store, offers);
  }
  return offers;
}

/** The shape of package F's `VideoAudio`: media elements routed into the mix. */
export interface MediaElementAudio {
  /** True when the element now plays through the mixer (the caller unmutes it); once per element. */
  attach(sourceId: string, element: HTMLMediaElement): boolean;
  level(sourceId: string, muted: boolean, volume: number): void;
  detach(sourceId: string): void;
}

/** Media elements of video sources into the mix of `store` (only while a mixer runs). */
export function mediaElementAudio(store: LiveStore): MediaElementAudio {
  const offers = audioOffersOf(store);
  const withdraw = new Map<string, () => void>();
  return {
    attach(sourceId, element) {
      if (!offers.routesElements) return false;
      withdraw.get(sourceId)?.();
      withdraw.set(sourceId, offers.offer({ sourceId, element }));
      return true;
    },
    level(sourceId, muted, volume) {
      offers.level(sourceId, muted, volume);
    },
    detach(sourceId) {
      withdraw.get(sourceId)?.();
      withdraw.delete(sourceId);
    },
  };
}
