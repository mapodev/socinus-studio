/**
 * Settings of the automatic reading marks (FEATURES A2): on or off, and how long a chapter or work
 * section must be open (besides being scrolled to its end) before it counts as read. Kept in the
 * local storage next to the other `sozzini.*` settings, so a complete backup carries them; other
 * windows pick a change up through the `storage` event.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export const READ_SETTINGS_KEY = 'sozzini.readingProgress';
export const MIN_SECONDS = 10;
export const MAX_SECONDS = 600;
export const DEFAULT_SECONDS = 60;

export interface ReadSettings {
  /** Mark chapters and sections automatically. */
  auto: boolean;
  /** Seconds a chapter must be open. */
  seconds: number;
  setAuto: (on: boolean) => void;
  setSeconds: (s: number) => void;
}

export function clampSeconds(s: number): number {
  return Number.isFinite(s) ? Math.max(MIN_SECONDS, Math.min(MAX_SECONDS, Math.round(s))) : DEFAULT_SECONDS;
}

export const useReadSettings = create<ReadSettings>()(
  persist(
    (set) => ({
      auto: true,
      seconds: DEFAULT_SECONDS,
      setAuto: (auto) => set({ auto }),
      setSeconds: (s) => set({ seconds: clampSeconds(s) }),
    }),
    {
      name: READ_SETTINGS_KEY,
      partialize: (s) => ({ auto: s.auto, seconds: s.seconds }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<ReadSettings>;
        return { ...current, auto: typeof p.auto === 'boolean' ? p.auto : current.auto, seconds: clampSeconds(p.seconds ?? current.seconds) };
      },
    },
  ),
);

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === READ_SETTINGS_KEY) void useReadSettings.persist.rehydrate();
  });
}
