/** Floating elements of the reader: Strong tooltip on hover and the note popover. */
import { useEffect, useRef } from 'react';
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

/** Places a floating box below the anchor, or above it when there is no room, inside the window. */
function place(a: Anchor, width: number, height: number): { left: number; top: number } {
  const left = Math.max(8, Math.min(a.left, window.innerWidth - width - 8));
  const below = a.bottom + 6;
  const top = below + height > window.innerHeight - 8 ? Math.max(8, a.top - height - 6) : below;
  return { left, top };
}

export function StrongTooltip({ anchor, entries }: { anchor: Anchor; entries: WordEntry[] }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const pos = place(anchor, el.offsetWidth, el.offsetHeight);
    el.style.left = `${pos.left}px`;
    el.style.top = `${pos.top}px`;
    el.style.visibility = 'visible';
  }, [anchor, entries]);
  return (
    <div ref={ref} className="rd-tooltip" role="tooltip" style={{ visibility: 'hidden' }}>
      {entries.map((e, i) => (
        <div key={i} className="rd-tip-entry">
          <div className="rd-tip-head">
            <span className={`rd-tip-lemma${e.testament === 'OT' ? ' hebrew' : ''}`}>{e.lemma ?? e.surface}</span>
            {e.strong != null && <span className="rd-tip-strong">{strongLabel(e.testament, e.strong)}</span>}
          </div>
          {e.translit && <div className="rd-tip-translit">{e.translit}</div>}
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
    </div>
  );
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
  useDialogFocus(ref, true, { onClose });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const pos = place(anchor, el.offsetWidth, el.offsetHeight);
    el.style.left = `${pos.left}px`;
    el.style.top = `${pos.top}px`;
    el.style.visibility = 'visible';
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
    <div ref={ref} className="rd-popover" role="dialog" aria-label={t('reader.note')} style={{ visibility: 'hidden' }}>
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
    </div>
  );
}
