/**
 * A grip that drags studio content onto the "On air" dock or the Live Studio window (package S9):
 * an HTML5 drag on macOS and Linux, a pointer drag on Windows (`live/content/drag.ts`). A click
 * (or Enter) adds the entries to the end of the run sheet instead, so the handle works without a
 * mouse too. Panels mount it next to the thing it carries:
 *
 *     <LiveDragHandle label={word.lemma} entries={() => [wordEntry(word)]} />
 */
import { GripVertical } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { translate, useT } from '../../app/i18n';
import { PLATFORM } from '../../app/platform';
import { useSettings } from '../../app/store';
import { useUi } from '../../app/ui';
import { startLiveDrag, startPointerDrag, type DragHint } from '../../live/content/drag';
import '../../live/content/drop';
import { sendToLive } from '../../live/content/send';
import type { RunItem } from '../../live/scene/model';
import './texts';

export interface LiveDragHandleProps {
  /** The entries it carries, read when a drag starts or it is clicked. */
  entries: () => readonly RunItem[];
  /** Shown on the chip that follows the drag and in the confirmation. */
  label: string;
  /** Why it carries nothing right now (an unsaved deck). */
  hint?: () => DragHint | null;
  className?: string;
}

/** Adds entries to the end of the Live Studio's run sheet (opening it), with a notice. */
async function queueEntries(entries: readonly RunItem[], label: string, hint: DragHint | null): Promise<void> {
  const lang = useSettings.getState().uiLang;
  const notice = (text: string, error = false) => useUi.getState().showNotice({ text, error });
  if (hint) return notice(translate(lang, `onair.drop.${hint}`), true);
  if (entries.length === 0) return;
  try {
    await sendToLive({ type: 'items', verb: 'queue', entries: [...entries] }, true);
    notice(translate(lang, 'onair.drop.addedOne', { label }));
  } catch (e) {
    notice(translate(lang, 'onair.error', { reason: e instanceof Error ? e.message : String(e) }), true);
  }
}

export function LiveDragHandle({ entries, label, hint, className }: LiveDragHandleProps) {
  const t = useT();
  const pointer = PLATFORM === 'windows';
  const stop = useRef<(() => void) | null>(null);
  /**
   * A pointer drag ran: the click that ends it adds nothing. A drag that ends elsewhere brings no
   * click here, so Enter and Space (`detail` 0) never count as its end.
   */
  const dragged = useRef(false);
  useEffect(() => () => stop.current?.(), []);
  const title = t(pointer ? 'onair.drag.handlePointer' : 'onair.drag.handle');

  return (
    <button
      type="button"
      className={`live-drag-handle${className ? ` ${className}` : ''}`}
      draggable={!pointer}
      aria-label={`${title}: ${label}`}
      title={title}
      onDragStart={(e) => {
        // The event goes on (the dock watches drags in its window): a draggable row around the
        // handle skips drags that start in `.live-drag-handle` (SlideList).
        if (!startLiveDrag(e.nativeEvent, entries(), label, hint?.() ?? null)) e.preventDefault();
      }}
      onPointerDown={
        pointer
          ? (e) => {
              if (e.button !== 0) return;
              e.stopPropagation();
              dragged.current = false;
              stop.current?.();
              stop.current = startPointerDrag(e.nativeEvent, { entries, label, hint, onStart: () => (dragged.current = true) });
            }
          : undefined
      }
      onClick={(e) => {
        e.stopPropagation();
        const endsDrag = dragged.current && e.detail !== 0;
        dragged.current = false;
        if (endsDrag) return;
        void queueEntries(entries(), label, hint?.() ?? null);
      }}
    >
      <GripVertical size={14} aria-hidden="true" />
      <span className="live-drag-handle-dot" aria-hidden="true" />
    </button>
  );
}
