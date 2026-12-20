/**
 * Slides panel (PLAN §5.9): automatic slide decks from passages, outlines, word studies and work
 * quotes; editing, presenting on a second screen with presenter view, live mode and export.
 */
import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { FilePlus, FolderOpen, ListPlus, Play, Radio, Save, Trash2 } from 'lucide-react';
import { useT } from '../../app/i18n';
import { errorText } from '../../app/userData';
import { api, inTauri, type DeckMeta } from '../../ipc/api';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { needsText, newDeck, parseDeck, type Slide } from './deck';
import { resolveTexts } from './build';
import { LiveView } from './LiveView';
import { PresenterView } from './PresenterView';
import { initPresentation, presentOrNotify } from './presentation';
import { SlideCanvas } from './SlideCanvas';
import { SlideEditor } from './SlideEditor';
import { SlideList } from './SlideList';
import { SourcePane } from './SourcePane';
import { saveDeck, useSlides } from './store';
import './texts';
import './texts.themes';
import './palette';
import './slides.css';
import '../../live/content/sendTexts';
import { useDialogFocus } from '../../app/focusTrap';
import { Floating } from '../../app/floating';

/**
 * Fetches text that is never stored (work quotes, protected verses) after loading a deck. Each slide
 * object is tried once: a slide that cannot be resolved (the guard refused or paused, the work or
 * edition is gone) keeps its placeholder and is not asked for again on every render; a reloaded
 * deck or an edited slide (a new object) is tried again. The store changes only when text arrived.
 */
export function useResolvedTexts(): void {
  const deck = useSlides((s) => s.deck);
  const tried = useRef(new WeakSet<Slide>());
  useEffect(() => {
    if (!inTauri()) return;
    const batch = deck.slides.filter((s) => needsText(s) && !tried.current.has(s));
    if (batch.length === 0) return;
    for (const s of batch) tried.current.add(s);
    const deckId = deck.id;
    void resolveTexts(batch).then((slides) => {
      const now = useSlides.getState();
      if (now.deck.id !== deckId) return;
      const resolved = new Map(slides.filter((s) => !needsText(s)).map((s) => [s.id, s]));
      if (resolved.size === 0) return;
      // Replace only slides that are still unresolved; edits made meanwhile stay.
      const merged = now.deck.slides.map((s) => (needsText(s) ? (resolved.get(s.id) ?? s) : s));
      useSlides.setState({ deck: { ...now.deck, slides: merged } });
    });
  }, [deck]);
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
              setFailed(null);
              try {
                const deck = parseDeck(await api.slidesLoad(d.id));
                if (!deck) {
                  setFailed(t('slides.deckBroken'));
                  return;
                }
                setDeck(deck);
                onClose();
              } catch (e) {
                // A damaged or oversized deck file: say so, keep the menu open.
                setFailed(errorText(e, t));
              }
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
  const [menu, setMenu] = useState(false);
  const menuAnchor = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const [saveState, setSaveState] = useState<string | null>(null);
  const tauri = inTauri();
  const slide = deck.slides[selected] ?? null;

  useEffect(initPresentation, []);
  useResolvedTexts();

  const save = async () => {
    try {
      await saveDeck(t('slides.untitled'));
      setSaveState(t('slides.saved'));
    } catch (e) {
      setSaveState(errorText(e, t));
    }
  };

  const toLive = () =>
    import('../../live/content/sendDocs')
      .then((m) =>
        m.deckToLive({
          get: () => useSlides.getState(),
          save: () => saveDeck(t('slides.untitled')),
          savedIds: async () => (await api.slidesList()).map((d) => d.id),
        }),
      )
      .catch((e: unknown) => setSaveState(errorText(e, t)));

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
        <button type="button" className="icon-btn" title={t('live.send.deck')} aria-label={t('live.send.deck')} disabled={!tauri || deck.slides.length === 0} onClick={() => void toLive()}>
          <ListPlus size={16} />
        </button>
        {!presenting && mode !== 'live' && (
          <button type="button" className="primary-btn small" disabled={!tauri || deck.slides.length === 0} onClick={() => void presentOrNotify()}>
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
