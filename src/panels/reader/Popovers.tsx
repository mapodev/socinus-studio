/** Floating elements of the reader: Strong tooltip on hover and the note popover. */
import { useEffect, useImperativeHandle, useMemo, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { FLOAT_TIP, Floating, type RectLike } from '../../app/floating';
import type { VerseNote } from '../../ipc/reader';
import { useT } from '../../app/i18n';
import { noteParts } from './noteText';
import { strongLabel, type WordEntry } from './words';
import { LangBadge } from '../lexicon/LangBadge';
import { useDialogFocus } from '../../app/focusTrap';

export interface Anchor {
  left: number;
  top: number;
  bottom: number;
}

export function anchorOf(el: HTMLElement): Anchor {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, bottom: r.bottom };
}

/** Below the anchor, or above it when there is no room, inside the window (shared primitive, F14). */
function rectOf(a: Anchor): RectLike {
  return { left: a.left, right: a.left, top: a.top, bottom: a.bottom };
}

export function StrongTooltip({ anchor, entries }: { anchor: Anchor; entries: WordEntry[] }) {
  const t = useT();
  const rect = useMemo(() => rectOf(anchor), [anchor]);
  return (
    <Floating anchor={rect} zIndex={FLOAT_TIP} className="rd-tooltip" role="tooltip">
      {entries.map((e, i) => (
        <div key={i} className="rd-tip-entry">
          <div className="rd-tip-head">
            <span className={`rd-tip-lemma${e.testament === 'OT' ? ' hebrew' : ''}`}>{e.lemma ?? e.surface}</span>
            {e.strong != null && <span className="rd-tip-strong">{strongLabel(e.testament, e.strong)}</span>}
          </div>
          {e.translit && <div className="rd-tip-translit">{e.translit}</div>}
          {/* A mechanical alignment, not a reliable link: say how sure it is. */}
          {e.kind != null && e.kind !== 'sicher' && e.confidence != null && (
            <div className="rd-tip-cand">{t('reader.candidate', { p: Math.round(e.confidence * 100) })}</div>
          )}
          {e.gloss && (
            <div className="rd-tip-gloss">
              {e.gloss.text}
              <LangBadge text={e.gloss} />
            </div>
          )}
          {(e.morph || e.surface) && (
            <div className="rd-tip-morph">
              {e.surface && e.surface !== e.lemma && <span className={e.testament === 'OT' ? 'hebrew' : ''}>{e.surface} </span>}
              {e.morph && <span className="rd-tip-code">{e.morph}</span>}
              {e.morphLabel && (
                <div className="rd-tip-label">
                  {e.morphLabel.text}
                  <LangBadge text={e.morphLabel} />
                </div>
              )}
            </div>
          )}
        </div>
      ))}
    </Floating>
  );
}

export interface TooltipControl {
  show: (anchor: Anchor, entries: WordEntry[]) => void;
  hide: () => void;
}

/**
 * The word tooltip with its own state: moving the mouse across words re-renders only this, not
 * the whole reader and its context rail (two renders per word before). Portal: dock panels are
 * transformed, which would turn `position: fixed` into panel-relative.
 */
export function TooltipHost({ control }: { control: RefObject<TooltipControl | null> }) {
  const [tip, setTip] = useState<{ anchor: Anchor; entries: WordEntry[] } | null>(null);
  useImperativeHandle(control, () => ({ show: (anchor, entries) => setTip({ anchor, entries }), hide: () => setTip(null) }), []);
  return tip ? createPortal(<StrongTooltip anchor={tip.anchor} entries={tip.entries} />, document.body) : null;
}

export function NotePopover({
  anchor,
  note,
  onRef,
  onClose,
}: {
  anchor: Anchor;
  note: VerseNote;
  onRef: (canonFrom: number) => void;
  onClose: () => void;
}) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const rect = useMemo(() => rectOf(anchor), [anchor]);
  useDialogFocus(ref, true, { onClose });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onDown = (e: MouseEvent) => {
      if (!el.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [anchor, note, onClose]);
  return (
    <Floating anchor={rect} floatingRef={ref} className="rd-popover" role="dialog" aria-label={t('reader.note')}>
      {note.letter && <span className="rd-margin-letter">{note.letter}</span>}
      {noteParts(note.text, note.refsJson, note.spansJson).map((p, i) =>
        p.ref ? (
          <button key={i} type="button" className="rd-ref" onClick={() => onRef(p.ref!.from)}>
            {p.text}
          </button>
        ) : (
          <span key={i} className={p.italic ? 'it' : undefined}>
            {p.text}
          </span>
        ),
      )}
    </Floating>
  );
}
