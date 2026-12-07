/** Left column: slide thumbnails; drag to reorder, duplicate, delete, add title or blank slides. */
import { useState, type DragEvent } from 'react';
import { Copy, Flag, Heading, Plus, Square, Trash2, Type } from 'lucide-react';
import { useT } from '../../app/i18n';
import { blankSlide, closingSlide, duplicateSlide, moveSlide, removeSlide, sectionSlide, titleSlide, type Slide } from './deck';
import { SlideCanvas } from './SlideCanvas';
import { useSlides } from './store';
import './texts.themes';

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

  const closingUrl = useSlides((s) => s.closingUrl);
  const add = (kind: 'title' | 'blank' | 'section' | 'closing') => {
    const sections = deck.slides.filter((s) => s.kind === 'section').length;
    const slide: Slide =
      kind === 'title'
        ? titleSlide(t('slides.field.title'), '')
        : kind === 'section'
          ? sectionSlide(String(sections + 1), t('slides.field.title'))
          : kind === 'closing'
            ? closingSlide(deck.title || t('slides.field.title'), '', closingUrl)
            : blankSlide();
    const at = deck.slides.length === 0 ? 0 : selected + 1;
    setSlides([...deck.slides.slice(0, at), slide, ...deck.slides.slice(at)], at);
  };

  return (
    <div className="slides-list">
      <ol role="listbox" aria-label={t('slides.list')} onDragLeave={(e) => e.currentTarget === e.target && setDropAt(null)}>
        {deck.slides.map((s, i) => (
          <li
            key={s.id}
            role="option"
            aria-selected={i === selected}
            aria-label={`${i + 1}: ${t(`slides.kind.${s.kind}`)}`}
            tabIndex={i === selected ? 0 : -1}
            onKeyDown={(e) => {
              if (e.target !== e.currentTarget) return;
              const to = e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? deck.slides.length - 1 : -1;
              if (to < 0 || to >= deck.slides.length) return;
              e.preventDefault();
              select(to);
              const next = e.currentTarget.parentElement?.children[to];
              if (next instanceof HTMLElement) next.focus();
            }}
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
              <SlideCanvas slide={s} style={deck.style} theme={deck.theme} format={deck.format} label={t(`slides.kind.${s.kind}`)} />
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
        <button type="button" className="text-btn" onClick={() => add('section')}>
          <Heading size={13} aria-hidden /> {t('slides.add.section')}
        </button>
        <button type="button" className="text-btn" onClick={() => add('closing')}>
          <Flag size={13} aria-hidden /> {t('slides.add.closing')}
        </button>
      </div>
    </div>
  );
}
