/**
 * Hover cards for Bible references (FEATURES L52): hovering (or focusing) any element that carries
 * `data-passage-from`/`data-passage-to` shows a small card with the verse text in the free edition
 * of the UI language and quick actions. One host (`RefHoverHost`, mounted once in the shell) listens
 * on the document, so panels only add the attributes (`refAttrs`); note links already carry them.
 * `pinRefCard` opens the card at once (click on a reference in a work).
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { BookOpen, Compass, Library } from 'lucide-react';
import { create } from 'zustand';
import { api, type PassageText } from '../ipc/api';
import { bibleVersionForLang, passageOf, refLabel } from '../panels/work/refs';
import { FLOAT_TIP, Floating } from './floating';
import { addTexts, useT } from './i18n';
import { LINK_GROUPS, useLinks, useSettings, type LinkGroup } from './store';
import { openEntity, openPanel } from './workspaceApi';
import './refHover.css';

addTexts({
  de: {
    'hover.open': 'Im Leser öffnen',
    'hover.guide': 'Stellenseite',
    'hover.book': 'Buchseite',
    'hover.more': 'weitere Verse …',
    'hover.error': 'Text nicht verfügbar',
  },
  en: {
    'hover.open': 'Open in reader',
    'hover.guide': 'Passage page',
    'hover.book': 'Book page',
    'hover.more': 'more verses …',
    'hover.error': 'Text not available',
  },
  pl: {
    'hover.open': 'Otwórz w czytniku',
    'hover.guide': 'Strona fragmentu',
    'hover.book': 'Strona księgi',
    'hover.more': 'dalsze wersety …',
    'hover.error': 'Tekst niedostępny',
  },
});

const SHOW_DELAY = 380;
const HIDE_DELAY = 220;
const CARD_VERSES = 4;

/** Attributes that make an element show a hover card for a canon range. */
export function refAttrs(from: number, to: number = from, group?: LinkGroup | null): Record<string, string> {
  return { 'data-passage-from': String(from), 'data-passage-to': String(to), ...(group ? { 'data-passage-group': group } : {}) };
}

interface Target {
  from: number;
  to: number;
  group: LinkGroup;
  /** The reference element: the card follows it (layout change, resize) and hides with it. */
  el: Element;
  /** Distinguishes two cards for the same range (another link, shown again). */
  seq: number;
}

let seq = 0;

const useCard = create<{ target: Target | null; set: (t: Target | null) => void }>((set) => ({ target: null, set: (target) => set({ target }) }));

function targetOf(el: Element): Target | null {
  const from = Number(el.getAttribute('data-passage-from'));
  const to = Number(el.getAttribute('data-passage-to') ?? from);
  if (!Number.isFinite(from) || from <= 0) return null;
  // The group may sit on the element or on a container (a whole work text).
  const g = el.closest('[data-passage-group]')?.getAttribute('data-passage-group') as LinkGroup | null | undefined;
  return { from, to: Number.isFinite(to) && to >= from ? to : from, group: g && LINK_GROUPS.includes(g) ? g : 'A', el, seq: ++seq };
}

/** Shows the card for an element with `refAttrs` immediately. */
export function pinRefCard(el: Element): void {
  const t = targetOf(el);
  if (t) useCard.getState().set(t);
}

const cache = new Map<string, PassageText | null>();
/** Bound of `cache` (oldest out first). */
const CACHE_MAX = 300;

export function RefHoverHost() {
  const target = useCard((s) => s.target);
  const setTarget = useCard((s) => s.set);
  const showTimer = useRef<number | undefined>(undefined);
  const hideTimer = useRef<number | undefined>(undefined);
  const cardRef = useRef<HTMLDivElement>(null);

  const clearTimers = () => {
    window.clearTimeout(showTimer.current);
    window.clearTimeout(hideTimer.current);
  };
  const scheduleHide = useCallback(() => {
    window.clearTimeout(showTimer.current);
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setTarget(null), HIDE_DELAY);
  }, [setTarget]);

  useEffect(() => {
    const enter = (e: Event) => {
      const el = (e.target as Element | null)?.closest?.('[data-passage-from]');
      if (!el || cardRef.current?.contains(el)) return;
      clearTimers();
      showTimer.current = window.setTimeout(() => {
        const t = targetOf(el);
        if (t && el.isConnected) setTarget(t);
      }, SHOW_DELAY);
    };
    const leave = (e: Event) => {
      const el = (e.target as Element | null)?.closest?.('[data-passage-from]');
      if (!el || cardRef.current?.contains(el)) return;
      const next = (e as PointerEvent).relatedTarget as Node | null;
      if (next && (el.contains(next) || cardRef.current?.contains(next))) return;
      scheduleHide();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        clearTimers();
        setTarget(null);
      }
    };
    // Scrolling anything but the card (wheel, scrollbar, keys, a jump to a section) closes it.
    const scroll = (e: Event) => {
      if (cardRef.current?.contains(e.target as Node)) return;
      clearTimers();
      if (useCard.getState().target) setTarget(null);
    };
    document.addEventListener('pointerover', enter);
    document.addEventListener('pointerout', leave);
    document.addEventListener('focusin', enter);
    document.addEventListener('focusout', leave);
    document.addEventListener('keydown', key);
    document.addEventListener('wheel', scroll, { passive: true });
    document.addEventListener('scroll', scroll, { capture: true, passive: true });
    return () => {
      clearTimers();
      document.removeEventListener('pointerover', enter);
      document.removeEventListener('pointerout', leave);
      document.removeEventListener('focusin', enter);
      document.removeEventListener('focusout', leave);
      document.removeEventListener('keydown', key);
      document.removeEventListener('wheel', scroll);
      document.removeEventListener('scroll', scroll, { capture: true });
    };
  }, [setTarget, scheduleHide]);

  if (!target) return null;
  return (
    <Card
      key={`${target.from}-${target.to}-${target.seq}`}
      target={target}
      cardRef={cardRef}
      onEnter={clearTimers}
      onLeave={scheduleHide}
      onClose={() => setTarget(null)}
    />
  );
}

function Card({ target, cardRef, onEnter, onLeave, onClose }: { target: Target; cardRef: RefObject<HTMLDivElement | null>; onEnter: () => void; onLeave: () => void; onClose: () => void }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const setPassage = useLinks((s) => s.setPassage);
  const version = bibleVersionForLang(uiLang);
  const key = `${version}:${target.from}-${target.to}`;
  const [text, setText] = useState<PassageText | null | undefined>(cache.get(key));

  useEffect(() => {
    if (cache.has(key)) return;
    let alive = true;
    api
      .passageText([version], target.from, target.to)
      .then((r) => {
        cache.set(key, r[0] ?? null);
        if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
        if (alive) setText(r[0] ?? null);
      })
      .catch(() => alive && setText(null));
    return () => {
      alive = false;
    };
  }, [key, version, target.from, target.to]);

  const passage = passageOf(target.from, target.to);
  const book = Math.floor(target.from / 1_000_000);
  const act = (fn: () => void) => () => {
    fn();
    onClose();
  };

  return (
    <Floating
      anchor={target.el}
      floatingRef={cardRef}
      zIndex={FLOAT_TIP}
      className="rh-card"
      role="dialog"
      aria-label={refLabel(target.from, target.to, uiLang)}
      onPointerEnter={onEnter}
      onPointerLeave={onLeave}
    >
      <div className="rh-head">
        <span className="rh-ref">{refLabel(target.from, target.to, uiLang)}</span>
        <span className="rh-version">{version}</span>
      </div>
      <div className="rh-text">
        {text === undefined && <span className="rh-loading" aria-hidden="true" />}
        {text === null && <span className="rh-muted">{t('hover.error')}</span>}
        {text?.verses.slice(0, CARD_VERSES).map((v) => (
          <p key={v.canonId}>
            {text.verses.length > 1 && <sup>{v.verse}</sup>}
            {v.text}
          </p>
        ))}
        {text && text.verses.length > CARD_VERSES && <p className="rh-muted">{t('hover.more')}</p>}
      </div>
      <div className="rh-actions">
        <button type="button" onClick={act(() => setPassage(target.group, passage))}>
          <BookOpen size={14} aria-hidden="true" /> {t('hover.open')}
        </button>
        <button
          type="button"
          onClick={act(() => {
            setPassage(target.group, passage);
            openPanel('guide', { group: target.group }, { reuse: true });
          })}
        >
          <Compass size={14} aria-hidden="true" /> {t('hover.guide')}
        </button>
        <button type="button" onClick={act(() => openEntity('book', book))}>
          <Library size={14} aria-hidden="true" /> {t('hover.book')}
        </button>
      </div>
    </Floating>
  );
}
