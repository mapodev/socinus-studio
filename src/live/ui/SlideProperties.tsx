/**
 * The `slide` source kind in the sources panel (package S5): the "Add source" entry and its
 * properties. A slide source follows the presentation of the workspace, or shows a saved deck with
 * its own cursor (Back and Next here; run-sheet `slide` entries move it too). Design and portrait
 * handling are per source.
 */
import { useEffect, useState } from 'react';
import { useStore } from 'zustand';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { addTexts, useT } from '../../app/i18n';
import { api, type DeckMeta } from '../../ipc/api';
import { contentStateOf } from '../content/cards';
import { newId, type SlideSource } from '../scene/model';
import { nextName } from '../sources/add';
import { loadDeck, shownSlide, slideStateOf, stepCursor } from '../sources/slide';
import { useFail, useLiveStore } from '../store';
import { editScenes } from './CanvasEditor';
import { provideSourceKind, provideSourceProperties, type PropertiesProps } from './SourcesPanel';

addTexts({
  de: {
    'live.slide.deck': 'Foliensatz',
    'live.slide.follow': 'Der Präsentation folgen',
    'live.slide.noDecks': 'Keine gespeicherten Foliensätze',
    'live.slide.design': 'Gestaltung',
    'live.slide.design.deck': 'Wie der Foliensatz',
    'live.slide.design.theme': 'Socinus im Look der Sendung',
    'live.slide.portrait': 'Hochformat',
    'live.slide.portrait.layout': 'Hochkant setzen',
    'live.slide.portrait.letterbox': 'Ganz mit Balken',
    'live.slide.position': 'Folie {n} von {count}',
    'live.slide.waiting': 'Wartet auf die Präsentation',
    'live.slide.notShown': 'Nichts auf Sendung',
    'live.slide.back': 'Vorige Folie',
    'live.slide.next': 'Nächste Folie',
    'live.slide.hint': 'Zitatfolien holen ihren Text auf Sendung innerhalb der Exportgrenze (einmal je Zitat und Sitzung).',
  },
  en: {
    'live.slide.deck': 'Deck',
    'live.slide.follow': 'Follow the presentation',
    'live.slide.noDecks': 'No saved decks',
    'live.slide.design': 'Design',
    'live.slide.design.deck': 'As the deck',
    'live.slide.design.theme': 'Socinus in the show’s look',
    'live.slide.portrait': 'Portrait',
    'live.slide.portrait.layout': 'Portrait layout',
    'live.slide.portrait.letterbox': 'Whole, with bars',
    'live.slide.position': 'Slide {n} of {count}',
    'live.slide.waiting': 'Waiting for the presentation',
    'live.slide.notShown': 'Nothing on air',
    'live.slide.back': 'Previous slide',
    'live.slide.next': 'Next slide',
    'live.slide.hint': 'Quote slides fetch their text within the export limit when on air (once per quote and session).',
  },
  pl: {
    'live.slide.deck': 'Prezentacja',
    'live.slide.follow': 'Podążaj za prezentacją',
    'live.slide.noDecks': 'Brak zapisanych prezentacji',
    'live.slide.design': 'Wygląd',
    'live.slide.design.deck': 'Jak w prezentacji',
    'live.slide.design.theme': 'Socinus w stylu transmisji',
    'live.slide.portrait': 'Pion',
    'live.slide.portrait.layout': 'Układ pionowy',
    'live.slide.portrait.letterbox': 'Całość z pasami',
    'live.slide.position': 'Slajd {n} z {count}',
    'live.slide.waiting': 'Czeka na prezentację',
    'live.slide.notShown': 'Nic nie jest nadawane',
    'live.slide.back': 'Poprzedni slajd',
    'live.slide.next': 'Następny slajd',
    'live.slide.hint': 'Slajdy z cytatami pobierają tekst na antenie w granicach eksportu (raz na cytat i sesję).',
  },
});

provideSourceKind('slide', (show, t) => ({ id: newId(), kind: 'slide', name: nextName(show, 'slide', t('live.kind.slide')), deckId: null, follow: true }));

const FOLLOW = '';

function SlideProperties({ source }: PropertiesProps<SlideSource>) {
  const t = useT();
  const store = useLiveStore();
  const { fail } = useFail();
  const [decks, setDecks] = useState<DeckMeta[] | null>(null);
  const state = useStore(slideStateOf(store));
  const clears = useStore(contentStateOf(store), (s) => s.clears);

  useEffect(() => {
    let alive = true;
    api.slidesList().then(
      (list) => alive && setDecks(list),
      (e: unknown) => {
        if (alive) setDecks([]);
        fail(e);
      },
    );
    return () => {
      alive = false;
    };
  }, [fail]);

  // A saved deck is read when chosen (and again on every take), so Back and Next know its slides.
  useEffect(() => {
    if (source.follow || !source.deckId) return;
    loadDeck(store, source.deckId).catch(fail);
  }, [store, source.follow, source.deckId, fail]);

  const replace = (next: SlideSource) => editScenes(store, (show) => ({ ...show, sources: show.sources.map((s) => (s.id === source.id && s.kind === 'slide' ? next : s)) }));
  const { design: _d, portrait: _p, ...plain } = source;
  const setDesign = (theme: boolean) => replace({ ...plain, ...(source.portrait ? { portrait: source.portrait } : {}), ...(theme ? { design: 'theme' as const } : {}) });
  const setPortrait = (letterbox: boolean) => replace({ ...plain, ...(source.design ? { design: source.design } : {}), ...(letterbox ? { portrait: 'letterbox' as const } : {}) });

  const deckValue = source.follow ? FOLLOW : (source.deckId ?? FOLLOW);
  const chooseDeck = (v: string) => replace({ ...source, ...(v === FOLLOW ? { follow: true, deckId: null } : { follow: false, deckId: v }) });
  const shown = shownSlide(source, state, clears);
  const count = source.follow ? (state.frame?.count ?? 0) : source.deckId ? (state.decks[source.deckId]?.slides.length ?? 0) : 0;
  const at = source.follow ? (state.frame?.index ?? 0) : (state.cursors[source.id]?.index ?? 0);
  const where = shown ? t('live.slide.position', { n: Math.min(at + 1, Math.max(count, 1)), count: Math.max(count, 1) }) : t(source.follow ? 'live.slide.waiting' : 'live.slide.notShown');

  return (
    <>
      <div className="live-prop">
        <span>{t('live.slide.deck')}</span>
        <span className="live-prop-control">
          <select aria-label={t('live.slide.deck')} value={deckValue} onChange={(e) => chooseDeck(e.target.value)}>
            <option value={FOLLOW}>{t('live.slide.follow')}</option>
            {(decks ?? []).map((d) => (
              <option key={d.id} value={d.id}>
                {d.title || d.id} ({d.slideCount})
              </option>
            ))}
            {!source.follow && source.deckId && !decks?.some((d) => d.id === source.deckId) && <option value={source.deckId}>{source.deckId}</option>}
          </select>
        </span>
      </div>
      {decks && decks.length === 0 && <p className="live-sources-caption">{t('live.slide.noDecks')}</p>}
      <div className="live-prop">
        <span>{t('live.slide.design')}</span>
        <span className="live-segments" role="group" aria-label={t('live.slide.design')}>
          <button type="button" aria-pressed={source.design !== 'theme'} onClick={() => setDesign(false)}>
            {t('live.slide.design.deck')}
          </button>
          <button type="button" aria-pressed={source.design === 'theme'} onClick={() => setDesign(true)}>
            {t('live.slide.design.theme')}
          </button>
        </span>
      </div>
      <div className="live-prop">
        <span>{t('live.slide.portrait')}</span>
        <span className="live-segments" role="group" aria-label={t('live.slide.portrait')}>
          <button type="button" aria-pressed={source.portrait !== 'letterbox'} onClick={() => setPortrait(false)}>
            {t('live.slide.portrait.layout')}
          </button>
          <button type="button" aria-pressed={source.portrait === 'letterbox'} onClick={() => setPortrait(true)}>
            {t('live.slide.portrait.letterbox')}
          </button>
        </span>
      </div>
      <div className="live-prop">
        <span>{where}</span>
        {!source.follow && (
          <span className="live-prop-control">
            <button type="button" className="icon-btn" title={t('live.slide.back')} aria-label={t('live.slide.back')} disabled={!source.deckId || count === 0} onClick={() => stepCursor(store, source, -1)}>
              <ChevronLeft size={14} aria-hidden="true" />
            </button>
            <button type="button" className="icon-btn" title={t('live.slide.next')} aria-label={t('live.slide.next')} disabled={!source.deckId || count === 0} onClick={() => stepCursor(store, source, 1)}>
              <ChevronRight size={14} aria-hidden="true" />
            </button>
          </span>
        )}
      </div>
      <p className="live-sources-caption">{t('live.slide.hint')}</p>
    </>
  );
}

provideSourceProperties<SlideSource>('slide', SlideProperties);
