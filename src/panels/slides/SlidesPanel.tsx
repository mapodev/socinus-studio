/**
 * Slides panel (PLAN §5.9): automatic slide decks from passages, outlines, word studies and work
 * quotes; editing, presenting on a second screen with presenter view, live mode and export.
 */
import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { FilePlus, FolderOpen, Play, Radio, Save, Trash2 } from 'lucide-react';
import { useT } from '../../app/i18n';
import { errorText } from '../../app/userData';
import { api, inTauri, type DeckMeta } from '../../ipc/api';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { deckForStorage, needsText, newDeck, parseDeck } from './deck';
import { resolveTexts } from './build';
import { LiveView } from './LiveView';
import { PresenterView } from './PresenterView';
import { initPresentation, startPresentation } from './presentation';
import { SlideCanvas } from './SlideCanvas';
import { SlideEditor } from './SlideEditor';
import { SlideList } from './SlideList';
import { SourcePane } from './SourcePane';
import { useSlides } from './store';
import './texts';
import './texts.themes';
import './palette';
import './slides.css';
import { useDialogFocus } from '../../app/focusTrap';
import { Floating } from '../../app/floating';

/** Fetches text that is never stored (work quotes, protected verses) after loading a deck. */
function useResolvedTexts(): void {
  const deck = useSlides((s) => s.deck);
  const pending = deck.slides.some(needsText);
  const running = useRef<string | null>(null);
  useEffect(() => {
    if (!pending || !inTauri() || running.current === deck.id) return;
    running.current = deck.id;
    void resolveTexts(deck.slides).then((slides) => {
      running.current = null;
      const now = useSlides.getState();
      if (now.deck.id !== deck.id) return;
      // Replace only slides that are still unresolved; edits made meanwhile stay.
      const byId = new Map(slides.map((s) => [s.id, s]));
      const merged = now.deck.slides.map((s) => (needsText(s) ? (byId.get(s.id) ?? s) : s));
      useSlides.setState({ deck: { ...now.deck, slides: merged } });
    });
  }, [deck, pending]);
}

export function DeckMenu({ id, anchor, onClose }: { id: string; anchor: RefObject<HTMLDivElement | null>; onClose: () => void }) {
  const t = useT();
  const [decks, setDecks] = useState<DeckMeta[] | null>(null);
  /** Deleting is final (no history): the first click arms the button, the second deletes. */
  const [armed, setArmed] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const setDeck = useSlides((s) => s.setDeck);
  const refresh = () => api.slidesList().then(setDecks, () => setDecks([]));
  useEffect(() => {
    void refresh();
  }, []);
  const ref = useRef<HTMLDivElement>(null);
  useDialogFocus(ref, true, { onClose });
  return (
    <Floating id={id} anchor={anchor} align="end" floatingRef={ref} className="slides-menu" role="menu">
      {decks?.length === 0 && <p className="slides-hint">{t('slides.noDecks')}</p>}
      {failed && <p className="slides-hint error">{failed}</p>}
      {decks?.map((d) => (
        <div key={d.id} className="slides-menu-row">
          <button
            type="button"
            role="menuitem"
            className="slides-menu-open"
            onClick={async () => {
              const deck = parseDeck(await api.slidesLoad(d.id));
              if (deck) setDeck(deck);
              onClose();
            }}
          >
            <span className="slides-menu-title">{d.title || t('slides.untitled')}</span>
            <span className="slides-menu-meta">
              {t('slides.slideCount', { n: d.slideCount })} · {new Date(d.updatedAt).toLocaleDateString()}
            </span>
          </button>
          {armed === d.id ? (
            <button
              type="button"
              className="slides-menu-confirm"
              onBlur={() => setArmed(null)}
              onClick={async () => {
                setArmed(null);
                setFailed(null);
                try {
                  await api.slidesDelete(d.id);
                } catch (e) {
                  setFailed(errorText(e, t));
                }
                void refresh();
              }}
            >
              {t('slides.deleteConfirm')}
            </button>
          ) : (
            <button type="button" className="icon-btn" title={t('slides.delete')} aria-label={t('slides.delete')} onClick={() => setArmed(d.id)}>
              <Trash2 size={14} />
            </button>
          )}
        </div>
      ))}
    </Floating>
  );
}

export function SlidesPanel(props: PanelProps) {
  const t = useT();
  const [group] = usePanelGroup(props);
  const deck = useSlides((s) => s.deck);
  const selected = useSlides((s) => s.selected);
  const dirty = useSlides((s) => s.dirty);
  const mode = useSlides((s) => s.mode);
  const presenting = useSlides((s) => s.presenting);
  const setMode = useSlides((s) => s.setMode);
  const setTitle = useSlides((s) => s.setTitle);
  const setDeck = useSlides((s) => s.setDeck);
  const markSaved = useSlides((s) => s.markSaved);
  const [menu, setMenu] = useState(false);
  const menuAnchor = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const [saveState, setSaveState] = useState<string | null>(null);
  const tauri = inTauri();
  const slide = deck.slides[selected] ?? null;

  useEffect(initPresentation, []);
  useResolvedTexts();

  const save = async () => {
    const stamped = { ...deck, title: deck.title || t('slides.untitled'), updatedAt: Date.now() };
    try {
      await api.slidesSave(stamped.id, deckForStorage(stamped));
      useSlides.setState({ deck: { ...deck, title: stamped.title, updatedAt: stamped.updatedAt } });
      markSaved();
      setSaveState(t('slides.saved'));
    } catch (e) {
      setSaveState(errorText(e, t));
    }
  };

  useEffect(() => {
    if (!saveState) return;
    const id = window.setTimeout(() => setSaveState(null), 2500);
    return () => window.clearTimeout(id);
  }, [saveState]);

  return (
    <div className="panel slides">
      <PanelHeader props={props}>
        <input
          className="slides-title"
          value={deck.title}
          placeholder={t('slides.untitled')}
          onChange={(e) => setTitle(e.target.value)}
          aria-label={t('slides.field.title')}
        />
        {dirty && <span className="slides-dirty" aria-hidden />}
        {saveState && <span className="slides-hint">{saveState}</span>}
        <span className="spacer" />
        <div className="slides-seg compact">
          <button type="button" className={mode !== 'live' ? 'active' : ''} aria-pressed={mode !== 'live'} onClick={() => setMode(presenting ? 'present' : 'edit')}>
            {t('slides.edit')}
          </button>
          <button type="button" className={mode === 'live' ? 'active' : ''} aria-pressed={mode === 'live'} onClick={() => setMode('live')}>
            <Radio size={13} aria-hidden /> {t('slides.live')}
          </button>
        </div>
        <button type="button" className="icon-btn" title={t('slides.new')} aria-label={t('slides.new')} onClick={() => setDeck(newDeck('', [], Date.now()))}>
          <FilePlus size={16} />
        </button>
        <div ref={menuAnchor} className="slides-menu-anchor">
          <button type="button" className="icon-btn" title={t('slides.open')} aria-label={t('slides.open')} aria-expanded={menu} aria-controls={menu ? menuId : undefined} disabled={!tauri} onClick={() => setMenu(!menu)}>
            <FolderOpen size={16} />
          </button>
          {menu && <DeckMenu id={menuId} anchor={menuAnchor} onClose={() => setMenu(false)} />}
        </div>
        <button type="button" className="icon-btn" title={t('slides.save')} aria-label={t('slides.save')} disabled={!tauri || deck.slides.length === 0} onClick={() => void save()}>
          <Save size={16} />
        </button>
        {!presenting && mode !== 'live' && (
          <button type="button" className="primary-btn small" disabled={!tauri || deck.slides.length === 0} onClick={() => void startPresentation()}>
            <Play size={13} aria-hidden /> {t('slides.present')}
          </button>
        )}
      </PanelHeader>

      {mode === 'live' ? (
        <LiveView />
      ) : presenting ? (
        <PresenterView />
      ) : (
        <div className="slides-body">
          <SlideList />
          <main className="slides-center">
            {slide ? (
              <>
                <div className="slides-stage">
                  <SlideCanvas slide={slide} style={deck.style} theme={deck.theme} format={deck.format} className="large" label={t(`slides.kind.${slide.kind}`)} />
                </div>
                <SlideEditor slide={slide} />
              </>
            ) : (
              <div className="slides-empty">{t('slides.empty')}</div>
            )}
          </main>
          <SourcePane group={group} />
        </div>
      )}
    </div>
  );
}
