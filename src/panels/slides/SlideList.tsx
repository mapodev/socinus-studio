/** Left column: slide thumbnails; drag to reorder, duplicate, delete, add title or blank slides. */
import { useState, type DragEvent } from 'react';
import { Copy, Plus, Square, Trash2, Type } from 'lucide-react';
import { useT } from '../../app/i18n';
import { blankSlide, duplicateSlide, moveSlide, removeSlide, titleSlide } from './deck';
import { SlideCanvas } from './SlideCanvas';
import { useSlides } from './store';

export function SlideList() {
  const t = useT();
  const deck = useSlides((s) => s.deck);
  const selected = useSlides((s) => s.selected);
  const select = useSlides((s) => s.select);
  const setSlides = useSlides((s) => s.setSlides);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);

  const onDragOver = (e: DragEvent<HTMLLIElement>, index: number) => {
    if (dragFrom === null) return;
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    setDropAt(e.clientY < rect.top + rect.height / 2 ? index : index + 1);
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    if (dragFrom !== null && dropAt !== null) {
      const to = dropAt > dragFrom ? dropAt - 1 : dropAt;
      if (to !== dragFrom) setSlides(moveSlide(deck.slides, dragFrom, to), to);
    }
    setDragFrom(null);
    setDropAt(null);
  };

  const add = (kind: 'title' | 'blank') => {
    const slide = kind === 'title' ? titleSlide(t('slides.field.title'), '') : blankSlide();
    const at = deck.slides.length === 0 ? 0 : selected + 1;
    setSlides([...deck.slides.slice(0, at), slide, ...deck.slides.slice(at)], at);
  };

  return (
    <div className="slides-list">
      <ol onDragLeave={(e) => e.currentTarget === e.target && setDropAt(null)}>
        {deck.slides.map((s, i) => (
          <li
            key={s.id}
            className={`slides-item${i === selected ? ' selected' : ''}${dropAt === i ? ' drop-before' : ''}${dropAt === i + 1 && i === deck.slides.length - 1 ? ' drop-after' : ''}`}
            draggable
            onDragStart={(e) => {
              setDragFrom(i);
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', String(i));
            }}
            onDragOver={(e) => onDragOver(e, i)}
            onDrop={onDrop}
            onDragEnd={() => {
              setDragFrom(null);
              setDropAt(null);
            }}
            onClick={() => select(i)}
          >
            <span className="slides-item-no">{i + 1}</span>
            <div className="slides-item-thumb">
              <SlideCanvas slide={s} style={deck.style} format={deck.format} label={t(`slides.kind.${s.kind}`)} />
              <div className="slides-item-actions">
                <button
                  type="button"
                  className="icon-btn"
                  title={t('slides.duplicate')}
                  aria-label={t('slides.duplicate')}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSlides(duplicateSlide(deck.slides, i), i + 1);
                  }}
                >
                  <Copy size={14} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  title={t('slides.remove')}
                  aria-label={t('slides.remove')}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSlides(removeSlide(deck.slides, i), i >= selected ? selected : selected - 1);
                  }}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            </div>
          </li>
        ))}
      </ol>
      <div className="slides-list-add">
        <Plus size={14} aria-hidden />
        <button type="button" className="text-btn" onClick={() => add('title')}>
          <Type size={13} aria-hidden /> {t('slides.add.title')}
        </button>
        <button type="button" className="text-btn" onClick={() => add('blank')}>
          <Square size={13} aria-hidden /> {t('slides.add.blank')}
        </button>
      </div>
    </div>
  );
}
