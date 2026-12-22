/** Left column: slide thumbnails; drag to reorder, duplicate, delete, add title or blank slides. */
import { memo, useMemo, useRef, useState, type DragEvent } from 'react';
import { Copy, Flag, Heading, Plus, Square, Trash2, Type } from 'lucide-react';
import { useT } from '../../app/i18n';
import {
  blankSlide,
  closingSlide,
  duplicateSlide,
  MAX_SLIDES,
  moveSlide,
  removeSlide,
  sectionSlide,
  SLIDES_NEAR_LIMIT,
  titleSlide,
  type Slide,
  type SlideFormat,
  type SlideStyle,
} from './deck';
import type { ThemeId } from './themes';
import { SlideCanvas } from './SlideCanvas';
import { LiveDragHandle } from '../onair/DragHandle';
import { newId } from '../../live/scene/model';
import { useSlides } from './store';
import './texts.themes';

interface ItemProps {
  slide: Slide;
  index: number;
  count: number;
  selected: boolean;
  dropBefore: boolean;
  dropAfter: boolean;
  style: SlideStyle;
  theme: ThemeId | undefined;
  format: SlideFormat;
  actions: ItemActions;
}

interface ItemActions {
  select: (index: number) => void;
  duplicate: (index: number) => void;
  remove: (index: number) => void;
  dragStart: (index: number, e: DragEvent<HTMLLIElement>) => void;
  dragOver: (index: number, e: DragEvent<HTMLLIElement>) => void;
  drop: (e: DragEvent) => void;
  dragEnd: () => void;
}

/** One thumbnail; re-renders only when its own slide, place or the deck design changes. */
const SlideItem = memo(function SlideItem({ slide: s, index: i, count, selected, dropBefore, dropAfter, style, theme, format, actions }: ItemProps) {
  const t = useT();
  return (
    <li
      role="option"
      aria-selected={selected}
      aria-label={`${i + 1}: ${t(`slides.kind.${s.kind}`)}`}
      tabIndex={selected ? 0 : -1}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        const to = e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? count - 1 : -1;
        if (to < 0 || to >= count) return;
        e.preventDefault();
        actions.select(to);
        const next = e.currentTarget.parentElement?.children[to];
        if (next instanceof HTMLElement) next.focus();
      }}
      className={`slides-item${selected ? ' selected' : ''}${dropBefore ? ' drop-before' : ''}${dropAfter ? ' drop-after' : ''}`}
      draggable
      onDragStart={(e) => {
        // A live grip's drag (S9) is not a reorder.
        if (e.target instanceof Element && e.target.closest('.live-drag-handle')) return;
        actions.dragStart(i, e);
      }}
      onDragOver={(e) => actions.dragOver(i, e)}
      onDrop={actions.drop}
      onDragEnd={actions.dragEnd}
      onClick={() => actions.select(i)}
    >
      <span className="slides-item-no">{i + 1}</span>
      <div className="slides-item-thumb">
        <SlideCanvas slide={s} style={style} theme={theme} format={format} label={t(`slides.kind.${s.kind}`)} lazy />
        <div className="slides-item-actions">
          {/* Onto "On air" or the Live Studio (S9): the saved deck's slide. */}
          <LiveDragHandle
            className="is-raised"
            label={t('onair.slideN', { n: i + 1 })}
            entries={() => [{ id: newId(), kind: 'slide', deckId: useSlides.getState().deck.id, index: i }]}
            hint={() => (useSlides.getState().dirty ? 'saveDeck' : null)}
          />
          <button
            type="button"
            className="icon-btn"
            title={t('slides.duplicate')}
            aria-label={t('slides.duplicate')}
            onClick={(e) => {
              e.stopPropagation();
              actions.duplicate(i);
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
              actions.remove(i);
            }}
          >
            <Trash2 size={14} />
          </button>
        </div>
      </div>
    </li>
  );
});

export function SlideList() {
  const t = useT();
  const deck = useSlides((s) => s.deck);
  const selected = useSlides((s) => s.selected);
  const setSlides = useSlides((s) => s.setSlides);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const dragFrom = useRef<number | null>(null);
  const dropTarget = useRef<number | null>(null);
  dropTarget.current = dropAt;

  // Stable handlers that read the current deck from the store, so thumbnails stay memoized.
  const actions = useMemo<ItemActions>(() => {
    const store = () => useSlides.getState();
    const endDrag = () => {
      dragFrom.current = null;
      setDropAt(null);
    };
    return {
      select: (i) => store().select(i),
      duplicate: (i) => store().setSlides(duplicateSlide(store().deck.slides, i), i + 1),
      remove: (i) => {
        const s = store();
        s.setSlides(removeSlide(s.deck.slides, i), i >= s.selected ? s.selected : s.selected - 1);
      },
      dragStart: (i, e) => {
        dragFrom.current = i;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(i));
      },
      dragOver: (i, e) => {
        if (dragFrom.current === null) return;
        e.preventDefault();
        const rect = e.currentTarget.getBoundingClientRect();
        setDropAt(e.clientY < rect.top + rect.height / 2 ? i : i + 1);
      },
      drop: (e) => {
        e.preventDefault();
        const from = dragFrom.current;
        const at = dropTarget.current;
        if (from !== null && at !== null) {
          const to = at > from ? at - 1 : at;
          if (to !== from) store().setSlides(moveSlide(store().deck.slides, from, to), to);
        }
        endDrag();
      },
      dragEnd: endDrag,
    };
  }, []);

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
  const count = deck.slides.length;
  const full = count >= MAX_SLIDES;

  return (
    <div className="slides-list">
      <ol role="listbox" aria-label={t('slides.list')} onDragLeave={(e) => e.currentTarget === e.target && setDropAt(null)}>
        {deck.slides.map((s, i) => (
          <SlideItem
            key={s.id}
            slide={s}
            index={i}
            count={count}
            selected={i === selected}
            dropBefore={dropAt === i}
            dropAfter={dropAt === i + 1 && i === count - 1}
            style={deck.style}
            theme={deck.theme}
            format={deck.format}
            actions={actions}
          />
        ))}
      </ol>
      {count >= SLIDES_NEAR_LIMIT && (
        <p className={`slides-hint slides-count${full ? ' error' : ''}`} role="status">
          {t(full ? 'slides.limitReached' : 'slides.nearLimit', { n: count, max: MAX_SLIDES })}
        </p>
      )}
      <div className="slides-list-add">
        <Plus size={14} aria-hidden />
        <button type="button" className="text-btn" disabled={full} onClick={() => add('title')}>
          <Type size={13} aria-hidden /> {t('slides.add.title')}
        </button>
        <button type="button" className="text-btn" disabled={full} onClick={() => add('blank')}>
          <Square size={13} aria-hidden /> {t('slides.add.blank')}
        </button>
        <button type="button" className="text-btn" disabled={full} onClick={() => add('section')}>
          <Heading size={13} aria-hidden /> {t('slides.add.section')}
        </button>
        <button type="button" className="text-btn" disabled={full} onClick={() => add('closing')}>
          <Flag size={13} aria-hidden /> {t('slides.add.closing')}
        </button>
      </div>
    </div>
  );
}
