/**
 * Entry of the presentation window (`present.html`): one full-window canvas. Receives frames from
 * the workspace window that opened it (`?owner=` in the address) and reports keys back; it calls
 * no content commands.
 */
import { emitTo, listen } from '@tauri-apps/api/event';
import '../../../theme/fonts.css';
import './present.css';
import { BLACKOUT_COLOR } from '../layout';
import { paintCanvas, slideFontsReady } from '../render';
import { EV_FRAME, EV_KEY, EV_READY, presentOwner, type PresentFrame } from '../sync';

document.body.style.background = BLACKOUT_COLOR;
const OWNER = presentOwner(window.location.search);
const canvas = document.getElementById('slide') as HTMLCanvasElement;
let frame: PresentFrame | null = null;

function paint(): void {
  if (!frame) {
    paintCanvas(canvas, null, { style: 'paper', format: '16:9', labels: { wordmark: '', wordStudy: '', quotePending: '' }, blackout: true });
    return;
  }
  paintCanvas(canvas, frame.slide, { style: frame.style, theme: frame.theme, format: frame.format, labels: frame.labels, blackout: frame.blackout });
}

paint();
void slideFontsReady().then(paint);
new ResizeObserver(paint).observe(canvas);

void listen<PresentFrame>(EV_FRAME, (e) => {
  frame = e.payload;
  paint();
}).then(() => emitTo(OWNER, EV_READY));

window.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  e.preventDefault();
  void emitTo(OWNER, EV_KEY, e.key);
});

// A click advances like a presenter's button; the context menu stays closed.
window.addEventListener('click', () => void emitTo(OWNER, EV_KEY, 'ArrowRight'));
window.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  void emitTo(OWNER, EV_KEY, 'ArrowLeft');
});
