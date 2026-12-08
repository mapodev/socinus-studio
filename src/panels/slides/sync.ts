/**
 * Events between a workspace window and the presentation window (label `present`). The presentation
 * window only listens for frames and reports keys; it has no content commands (capability
 * `present`). Remote presenters send arrow/page keys, which arrive at whichever window has focus,
 * so both windows feed the same key handler.
 */
import type { Slide, SlideFormat, SlideStyle } from './deck';
import type { LayoutLabels } from './layout';
import type { ThemeId } from './themes';

export const PRESENT_WINDOW = 'present';
export const MAIN_WINDOW = 'main';

/** The workspace window that opened the presentation (`?owner=win-2`); `main` if missing or invalid. */
export function presentOwner(search: string): string {
  const owner = new URLSearchParams(search).get('owner');
  return owner && /^(main|win-\d{1,9})$/.test(owner) ? owner : MAIN_WINDOW;
}
export const EV_FRAME = 'slides:frame';
export const EV_READY = 'slides:present-ready';
export const EV_KEY = 'slides:present-key';
export const EV_CLOSED = 'slides:present-closed';

/** Everything the presentation window needs to draw one picture. */
export interface PresentFrame {
  slide: Slide | null;
  style: SlideStyle;
  theme?: ThemeId;
  format: SlideFormat;
  labels: LayoutLabels;
  blackout: boolean;
}

export type PresentAction = 'next' | 'prev' | 'first' | 'last' | 'blackout' | 'end';

/** Maps a key (KeyboardEvent.key) to a presentation action; presenters send these keys. */
export function keyAction(key: string): PresentAction | null {
  switch (key) {
    case 'ArrowRight':
    case 'ArrowDown':
    case 'PageDown':
    case ' ':
    case 'Enter':
    case 'n':
    case 'N':
      return 'next';
    case 'ArrowLeft':
    case 'ArrowUp':
    case 'PageUp':
    case 'Backspace':
    case 'p':
    case 'P':
      return 'prev';
    case 'Home':
      return 'first';
    case 'End':
      return 'last';
    case 'b':
    case 'B':
    case '.':
      return 'blackout';
    case 'Escape':
      return 'end';
    default:
      return null;
  }
}
