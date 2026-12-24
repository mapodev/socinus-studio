/**
 * Destinations of the Live Studio (1.0.0 package J, docs/livestream/PLAN.md §12): up to
 * `MAX_DESTINATIONS`, each with a platform preset (`platforms.ts`), server, a write-only key and a
 * route to a canvas format (`LiveDestination.output`). Pure helpers for the destination panel,
 * going live and the health line: new destinations, routes, which destinations go out, turning
 * one off while live, and the health of all together.
 */
import type { LiveConfig, LiveDestination, LiveDestStatus, LivePreset } from '../ipc/api';
import { platformOf } from './platforms';
import { MAX_ACTIVE_FORMATS, orientationOf, validFormatId, type CanvasFormat } from './scene/model';

/** Rust keeps at most this many (`live::config::MAX_DESTINATIONS`). */
export const MAX_DESTINATIONS = 16;

export type Route = LiveDestination['output'];

/** Whether Rust can stream a canvas format of this id (any valid format id since package M). */
export function isRoute(id: string): id is Route {
  return validFormatId(id);
}

/** Formats a destination can be routed to, in the show's order. */
export function routeOptions(formats: readonly CanvasFormat[]): CanvasFormat[] {
  return formats.filter((f) => isRoute(f.id));
}

/**
 * The route for a platform: a format of the platform's orientation (an active one first), else
 * `current` when it still exists, else the first routable format.
 */
export function routeFor(preset: LivePreset, formats: readonly CanvasFormat[], current: Route | null = null): Route {
  const options = routeOptions(formats);
  const want = platformOf(preset).orientation;
  const fitting = want ? options.filter((f) => orientationOf(f.output) === want) : [];
  const pick = fitting.find((f) => f.active) ?? fitting[0] ?? options.find((f) => f.id === current) ?? options[0];
  return pick && isRoute(pick.id) ? pick.id : (current ?? 'landscape');
}

/** A destination id for a preset that is not taken yet (`[a-z0-9-]`, also the keychain entry name). */
export function destinationId(preset: LivePreset, taken: readonly string[]): string {
  const base = preset.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
  if (!taken.includes(base)) return base;
  for (let n = 2; ; n++) if (!taken.includes(`${base}-${n}`)) return `${base}-${n}`;
}

/** A new destination of `preset`, enabled, with the platform's server and route. */
export function newDestination(preset: LivePreset, name: string, config: LiveConfig, formats: readonly CanvasFormat[]): LiveDestination {
  return {
    id: destinationId(preset, config.destinations.map((d) => d.id)),
    name,
    preset,
    server: platformOf(preset).server,
    output: routeFor(preset, formats),
    enabled: true,
  };
}

/** A server URL and a stored key: the destination can connect. */
export function isReady(d: LiveDestination, keys: readonly string[]): boolean {
  return d.server !== '' && keys.includes(d.id);
}

/**
 * The canvas formats a broadcast started now encodes: those that enabled, ready destinations are
 * routed to, in the show's order, at most `MAX_ACTIVE_FORMATS` (the destinations of a format past
 * the limit stay off; the formats panel says so).
 */
export function goLiveFormats(config: LiveConfig, keys: readonly string[], formats: readonly CanvasFormat[]): string[] {
  const routed = new Set(config.destinations.filter((d) => d.enabled && isReady(d, keys)).map((d) => d.output));
  return formats.filter((f) => routed.has(f.id)).slice(0, MAX_ACTIVE_FORMATS).map((f) => f.id);
}

/** Ids of the destinations going live: enabled, ready, and routed to a format of `outputs`. */
export function goLiveIds(config: LiveConfig, keys: readonly string[], outputs: readonly string[]): string[] {
  return config.destinations.filter((d) => d.enabled && isReady(d, keys) && outputs.includes(d.output)).map((d) => d.id);
}

const ACTIVE = new Set(['connecting', 'live', 'reconnecting']);

/** Connecting, live or reconnecting (not given up, not turned off). */
export function isActive(s: LiveDestStatus | undefined): boolean {
  return !!s && ACTIVE.has(s.state);
}

/** Turning `id` off would leave no destination on air (the user ends the stream instead). */
export function isLastActive(id: string, status: readonly LiveDestStatus[]): boolean {
  const active = status.filter(isActive);
  return active.length === 1 && active[0]!.id === id;
}

/** No destination is on air any more: every one gave up or was turned off. */
export function broadcastOver(status: readonly LiveDestStatus[]): boolean {
  return status.length > 0 && !status.some(isActive);
}

/** Traffic light of the stream: all live, some (re)connecting, some gave up, none running. */
export type HealthLevel = 'ok' | 'warn' | 'bad' | 'idle';

export interface Health {
  level: HealthLevel;
  /** Destinations live now / in the session and not turned off. */
  live: number;
  total: number;
  /** Bitrate going out to all destinations together. */
  kbps: number;
  dropped: number;
  reconnects: number;
  /** Longest queue of any destination. */
  queueMs: number;
}

export function health(status: readonly LiveDestStatus[]): Health {
  const on = status.filter((d) => d.state !== 'off');
  const live = on.filter((d) => d.state === 'live').length;
  const level: HealthLevel = on.length === 0 ? 'idle' : on.some((d) => d.state === 'stopped') ? 'bad' : live < on.length ? 'warn' : 'ok';
  return {
    level,
    live,
    total: on.length,
    kbps: on.reduce((n, d) => n + d.kbps, 0),
    dropped: status.reduce((n, d) => n + d.dropped, 0),
    reconnects: status.reduce((n, d) => n + d.reconnects, 0),
    queueMs: status.reduce((n, d) => Math.max(n, d.queueMs), 0),
  };
}
