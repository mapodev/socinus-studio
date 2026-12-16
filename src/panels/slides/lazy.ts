/**
 * What the shell needs of the slides before the slides panel is opened: the deck builder, the
 * exporter and the slides store load on first use, so none of them is in the start chunk. A failed
 * load rejects like any other lazy chunk (logged as an unhandled rejection or shown by the caller).
 */
import { create } from 'zustand';
import type { PresentSource } from './gather';

/** Builds a deck from a source and opens it in the slides panel (`gather.presentFrom`). */
export async function presentFrom(source: PresentSource, opts: { append?: boolean } = {}): Promise<string | null> {
  return (await import('./gather')).presentFrom(source, opts);
}

/** The slides store, loaded on first use. */
export async function loadSlidesStore() {
  return (await import('./store')).useSlides;
}

/**
 * Mirror of `useSlides().presenting` for the shell (the report hint), kept by the slides store once
 * it is loaded; before that nothing can be presenting.
 */
export const useSlidesPresenting = create<{ presenting: boolean }>(() => ({ presenting: false }));
