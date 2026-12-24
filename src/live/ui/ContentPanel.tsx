/**
 * Studio content on air (docs/livestream/PLAN.md §13.3, package S3): the drawer under the run sheet
 * with Back, Take, Next and Clear, the entry on air and the next one, the entry's own notes (here
 * only, never painted), and the show's look (colourway of new layers, "Apply to all layers",
 * lower thirds that hide themselves). Runs the window's content controller, the bridge receiver
 * and the state publisher (`src/live/content/`), and provides the `card` source kind.
 */
import { Eraser, PanelBottom, PanelRight, Maximize, Play, SkipBack, SkipForward, Sparkles } from 'lucide-react';
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import type { StoreApi } from 'zustand/vanilla';
import { useStore } from 'zustand';
import { addTexts, useT } from '../../app/i18n';
import { liveBridgeApi, listenHere, LIVE_ITEM, LIVE_RUN_CUE, type LiveBridgeItem, type LiveEntryEnvelope, type LiveRunCue } from '../../ipc/api';
import { cardColors } from '../../share/cardTheme';
import { lookOf, MAX_LOWER_THIRD_S, newId, VERSE_STYLES, type CardPlacement, type CardSource, type RunItem, type ShowLook, type VerseStyle } from '../scene/model';
import { nextName } from '../sources/add';
import { bibleLayersOf, runSheetOf } from '../sources/bible';
import { contentStateOf } from '../content/cards';
import { startWindowDrops } from '../content/drop';
import '../content/cardPainter';
import '../content/cards/compare';
import '../content/cards/dossier';
import '../content/cards/outline';
import '../content/cards/person';
import '../content/cards/picture';
import '../content/cards/plan';
import '../content/cards/point';
import '../content/cards/quote';
import '../content/cards/text';
import '../content/cards/timeline';
import '../content/cards/word';
import { followPrefs, setAutoTake, startFollow, type FollowPrefs } from '../content/follow';
import { contentLabel } from '../content/labels';
import { notesOf } from '../content/presenter';
import { startPublisher } from '../content/publish';
import { startReceiver } from '../content/receiver';
import { startContent, type ContentController } from '../content/run';
import { applyStyleToAll, switchCardPlacement } from '../content/slots';
import { useFail, useLive, useLiveStore, useSpeech } from '../store';
import '../texts';
import { editScenes } from './CanvasEditor';
import { provideSourceKind, provideSourceProperties, type PropertiesProps } from './SourcesPanel';
import './ContentPanel.css';

addTexts({
  de: {
    'live.content.title': 'Studio-Inhalte',
    'live.content.prev': 'Zurück',
    'live.content.take': 'Senden (nächster Eintrag)',
    'live.content.next': 'Weiter',
    'live.content.clear': 'Ausblenden',
    'live.content.onAir': 'Auf Sendung',
    'live.content.upNext': 'Als Nächstes',
    'live.content.nothing': '–',
    'live.content.notes': 'Eigene Notizen (nur hier sichtbar)',
    'live.content.look': 'Aussehen',
    'live.content.applyAll': 'Auf alle Ebenen anwenden',
    'live.content.autoHide': 'Bauchbinden ausblenden nach',
    'live.content.autoHideOff': 'nie',
    'live.content.seconds': '{n} s',
    'live.content.noCard': '„{kind}“ kann dieses Studio noch nicht zeigen.',
    'live.content.noSlot': 'Die Szene ist voll: kein Platz für eine Inhaltskarte.',
    'live.content.editionFallback': 'Die Ausgabe {code} kann nicht gesendet werden; stattdessen {fallback}.',
    'live.content.placement': 'Platz',
    'live.content.place.lowerThird': 'Bauchbinde',
    'live.content.place.side': 'Seite',
    'live.content.place.full': 'Vollbild',
    'live.content.cardHint': 'Zeigt Einträge des Ablaufplans (Punkte, Texte, Zitate …) dieses Platzes, wenn sie gesendet werden.',
    'live.content.follow': 'Der Predigt folgen',
    'live.content.followHint': 'Ein Wechsel im Teleprompter oder in den Folien macht den passenden Abschnitt hier zum nächsten Eintrag.',
    'live.content.autoTake': 'Automatisch senden: {title}',
  },
  en: {
    'live.content.title': 'Studio content',
    'live.content.prev': 'Back',
    'live.content.take': 'Take (next entry)',
    'live.content.next': 'Next',
    'live.content.clear': 'Clear',
    'live.content.onAir': 'On air',
    'live.content.upNext': 'Up next',
    'live.content.nothing': '–',
    'live.content.notes': 'Own notes (shown here only)',
    'live.content.look': 'Look',
    'live.content.applyAll': 'Apply to all layers',
    'live.content.autoHide': 'Hide lower thirds after',
    'live.content.autoHideOff': 'never',
    'live.content.seconds': '{n} s',
    'live.content.noCard': 'This studio cannot show “{kind}” yet.',
    'live.content.noSlot': 'The scene is full: no room for a content card.',
    'live.content.editionFallback': 'The edition {code} cannot go on air; using {fallback} instead.',
    'live.content.placement': 'Place',
    'live.content.place.lowerThird': 'Lower third',
    'live.content.place.side': 'Side',
    'live.content.place.full': 'Full screen',
    'live.content.cardHint': 'Shows run-sheet entries (points, texts, quotes …) of this place when they are taken.',
    'live.content.follow': 'Follow the sermon',
    'live.content.followHint': 'A move in the prompter or the slides makes the matching cue the next entry here.',
    'live.content.autoTake': 'Auto take: {title}',
  },
  pl: {
    'live.content.title': 'Treści ze Studia',
    'live.content.prev': 'Wstecz',
    'live.content.take': 'Nadaj (następna pozycja)',
    'live.content.next': 'Dalej',
    'live.content.clear': 'Ukryj',
    'live.content.onAir': 'Na antenie',
    'live.content.upNext': 'Następnie',
    'live.content.nothing': '–',
    'live.content.notes': 'Własne notatki (widoczne tylko tutaj)',
    'live.content.look': 'Wygląd',
    'live.content.applyAll': 'Zastosuj do wszystkich warstw',
    'live.content.autoHide': 'Ukrywaj belki po',
    'live.content.autoHideOff': 'nigdy',
    'live.content.seconds': '{n} s',
    'live.content.noCard': 'To studio nie potrafi jeszcze pokazać „{kind}”.',
    'live.content.noSlot': 'Scena jest pełna: brak miejsca na kartę treści.',
    'live.content.editionFallback': 'Przekładu {code} nie można nadawać; zamiast niego {fallback}.',
    'live.content.placement': 'Miejsce',
    'live.content.place.lowerThird': 'Belka dolna',
    'live.content.place.side': 'Bok',
    'live.content.place.full': 'Pełny ekran',
    'live.content.cardHint': 'Pokazuje pozycje planu (punkty, teksty, cytaty …) tego miejsca, gdy zostaną nadane.',
    'live.content.follow': 'Podążaj za kazaniem',
    'live.content.followHint': 'Zmiana w prompterze lub na slajdach ustawia tu odpowiednią część jako następną pozycję.',
    'live.content.autoTake': 'Nadawaj automatycznie: {title}',
  },
});

/** Choices of the lower thirds' own hiding time (seconds; 0 = never). */
const AUTO_HIDE = [0, 5, 8, 10, 15, 20, 30, 60].filter((s) => s <= MAX_LOWER_THIRD_S);

const PLACEMENT_ICONS: Record<CardPlacement, typeof PanelBottom> = { lowerThird: PanelBottom, side: PanelRight, full: Maximize };

// ---------------------------------------------------------------------------------------------
// The `card` source kind (package D's extension points).

provideSourceKind('card', (show, t) => ({ id: newId(), kind: 'card', name: nextName(show, 'card', t('live.kind.card')), placement: 'lowerThird', style: lookOf(show).style }));

function Swatches({ value, onChange, label }: { value: VerseStyle; onChange: (s: VerseStyle) => void; label: string }) {
  const t = useT();
  return (
    <span className="live-bible-swatches" role="radiogroup" aria-label={label}>
      {VERSE_STYLES.map((s) => (
        <button
          key={s}
          type="button"
          role="radio"
          aria-checked={value === s}
          title={t(`live.bible.style.${s}`)}
          aria-label={t(`live.bible.style.${s}`)}
          className="live-bible-swatch"
          // The colours of the painted card itself (content, not UI chrome).
          style={{ '--swatch-ground': cardColors[s].ground, '--swatch-mark': cardColors[s].rubric, '--swatch-band': cardColors[s].band } as CSSProperties}
          onClick={() => onChange(s)}
        />
      ))}
    </span>
  );
}

function CardProperties({ source }: PropertiesProps<CardSource>) {
  const t = useT();
  const store = useLiveStore();
  const setPlacement = (placement: CardPlacement) =>
    editScenes(store, (show) => switchCardPlacement(show, source.id, placement, store.getState().settings.config.destinations));
  const setStyle = (style: VerseStyle) => editScenes(store, (show) => ({ ...show, sources: show.sources.map((s) => (s.id === source.id && s.kind === 'card' ? { ...s, style } : s)) }));
  return (
    <>
      <div className="live-prop">
        <span>{t('live.content.placement')}</span>
        <span className="live-segments" role="group" aria-label={t('live.content.placement')}>
          {(['lowerThird', 'side', 'full'] as const).map((p) => {
            const Icon = PLACEMENT_ICONS[p];
            return (
              <button key={p} type="button" aria-pressed={source.placement === p} onClick={() => setPlacement(p)}>
                <Icon size={13} aria-hidden="true" /> {t(`live.content.place.${p}`)}
              </button>
            );
          })}
        </span>
      </div>
      <div className="live-prop">
        <span>{t('live.bible.style')}</span>
        <Swatches value={source.style} onChange={setStyle} label={t('live.bible.style')} />
      </div>
      <p className="live-sources-caption">{t('live.content.cardHint')}</p>
    </>
  );
}

provideSourceProperties<CardSource>('card', CardProperties);

// ---------------------------------------------------------------------------------------------
// The drawer.

export function ContentPanel() {
  const store = useLiveStore();
  const speech = useSpeech();
  const { fail } = useFail();
  const [controller, setController] = useState<ContentController | null>(null);
  const prefs = useMemo(() => followPrefs(), []);

  // One controller, receiver and publisher per studio window.
  useEffect(() => {
    const say = (key: string, vars?: Record<string, string | number>) => store.setState({ message: speech.current.t(key, vars) });
    const c = startContent(store, { say, fail, t: (k, v) => speech.current.t(k, v), uiLang: () => speech.current.uiLang });
    let ack = 0;
    const publisher = startPublisher(
      store,
      c,
      () => ack,
      () => speech.current.t,
      (state) => liveBridgeApi.publish(state),
      // A closed bridge (tests, a browser) is no error worth a message.
      () => undefined,
    );
    const receiver = startReceiver(store, c, {
      listen: (handler) => listenHere<LiveBridgeItem>(LIVE_ITEM, (e) => handler(e.payload)),
      takePending: (after) => liveBridgeApi.takePending(after),
      say,
      fail,
      applied: (seq) => {
        ack = seq;
        publisher.touch();
      },
    });
    const stopFollow = startFollow(store, c, { listen: (handler) => listenHere<LiveRunCue>(LIVE_RUN_CUE, (e) => handler(e.payload)), prefs, fail });
    // Studio content dragged onto the window from a workspace window (S9; macOS and Linux).
    const stopDrops = startWindowDrops(document, {
      apply: (verb, entries) => receiver.local({ type: 'items', verb, entries: entries as unknown as LiveEntryEnvelope[] }),
      edition: () => bibleLayersOf(store)?.state.getState().edition ?? '',
      lang: () => speech.current.uiLang,
      t: (k, v) => speech.current.t(k, v),
      say,
      fail,
    });
    setController(c);
    return () => {
      stopDrops();
      stopFollow();
      receiver.dispose();
      publisher.dispose();
      c.dispose();
      setController(null);
    };
  }, [store, speech, fail, prefs]);

  if (!controller) return null;
  return <ContentDrawer controller={controller} prefs={prefs} />;
}

/** Sermons in the run sheet (follow and auto take apply to them), in run-sheet order. */
function linkedSermons(list: readonly RunItem[]): { docId: string; title: string }[] {
  const out: { docId: string; title: string }[] = [];
  for (const r of list) {
    const g = r.group;
    if (g?.docId.startsWith('sermon:') && !out.some((d) => d.docId === g.docId)) out.push({ docId: g.docId, title: g.title || g.docId });
  }
  return out;
}

function FollowSwitches({ prefs, list }: { prefs: StoreApi<FollowPrefs>; list: readonly RunItem[] }) {
  const t = useT();
  const p = useStore(prefs);
  const sermons = linkedSermons(list);
  if (sermons.length === 0) return null;
  return (
    <div className="live-content-follow">
      <label className="live-check" title={t('live.content.followHint')}>
        <input type="checkbox" checked={p.follow} onChange={(e) => prefs.setState({ follow: e.target.checked })} /> {t('live.content.follow')}
      </label>
      {sermons.map((d) => (
        <label key={d.docId} className="live-check live-content-auto">
          <input type="checkbox" disabled={!p.follow} checked={p.auto.includes(d.docId)} onChange={(e) => setAutoTake(prefs, d.docId, e.target.checked)} /> {t('live.content.autoTake', { title: d.title })}
        </label>
      ))}
    </div>
  );
}

function ContentDrawer({ controller, prefs }: { controller: ContentController; prefs: StoreApi<FollowPrefs> }) {
  const t = useT();
  const store = useLiveStore();
  const { fail } = useFail();
  const show = useLive((s) => s.show);
  const list = runSheetOf(show);
  const state = contentStateOf(store);
  // Re-render on what decides on air and next.
  useStore(state);
  useLive((s) => s.phase);
  const [, bump] = useState(0);
  const bible = bibleLayersOf(store);
  useEffect(() => {
    // E's layers decide on air too (a verse taken from the run sheet).
    return bible?.state.subscribe((s, prev) => (s.runItem !== prev.runItem || s.shown !== prev.shown || s.quiz !== prev.quiz || s.editions !== prev.editions) && bump((n) => n + 1));
  }, [bible]);

  const label = (id: string | null): string => {
    const item = id ? list.find((r) => r.id === id) : undefined;
    return item ? entryText(item, t) : t('live.content.nothing');
  };
  const onAir = controller.onAirId();
  const nextId = controller.nextId();
  const current = list.find((r) => r.id === onAir);
  const notes = notesOf(list, current);
  const look = lookOf(show);
  const setLook = (patch: Partial<ShowLook>) => editScenes(store, (s) => ({ ...s, look: { ...lookOf(s), ...patch } }));
  const run = (p: Promise<boolean>) => void p.catch(fail);

  return (
    <section className="live-section live-bible live-content" aria-labelledby="live-content-title">
      <div className="live-bible-head">
        <h2 id="live-content-title">
          <Sparkles size={15} aria-hidden="true" /> {t('live.content.title')}
        </h2>
      </div>
      <div className="live-content-controls">
        <button type="button" className="live-bible-icon" aria-label={t('live.content.prev')} title={t('live.content.prev')} disabled={list.length === 0} onClick={() => run(controller.prev())}>
          <SkipBack size={15} />
        </button>
        <button type="button" className="live-bible-icon live-bible-primary live-content-take" title={t('live.content.take')} disabled={list.length === 0} onClick={() => run(controller.takeNext())}>
          <Play size={15} aria-hidden="true" /> {t('live.content.take')}
        </button>
        <button type="button" className="live-bible-icon" aria-label={t('live.content.next')} title={t('live.content.next')} disabled={list.length === 0} onClick={() => run(controller.next())}>
          <SkipForward size={15} />
        </button>
        <button type="button" className="live-bible-icon" aria-label={t('live.content.clear')} title={t('live.content.clear')} onClick={() => controller.clear()}>
          <Eraser size={15} />
        </button>
      </div>
      <dl className="live-content-status">
        <dt>{t('live.content.onAir')}</dt>
        <dd className={onAir ? 'is-on' : undefined}>{label(onAir)}</dd>
        <dt>{t('live.content.upNext')}</dt>
        <dd>{label(nextId)}</dd>
      </dl>
      {notes ? (
        <div className="live-content-notes">
          <span>{t('live.content.notes')}</span>
          <p>{notes}</p>
        </div>
      ) : null}
      <FollowSwitches prefs={prefs} list={list} />
      <div className="live-prop">
        <span>{t('live.content.look')}</span>
        <Swatches value={look.style} onChange={(style) => setLook({ style })} label={t('live.content.look')} />
      </div>
      <div className="live-content-row">
        <button type="button" onClick={() => editScenes(store, (s) => applyStyleToAll({ ...s, look: { ...lookOf(s) } }, look.style))}>
          {t('live.content.applyAll')}
        </button>
      </div>
      <label className="live-prop">
        <span>{t('live.content.autoHide')}</span>
        <select value={look.lowerThirdS} onChange={(e) => setLook({ lowerThirdS: Number(e.target.value) })}>
          {AUTO_HIDE.map((s) => (
            <option key={s} value={s}>
              {s === 0 ? t('live.content.autoHideOff') : t('live.content.seconds', { n: s })}
            </option>
          ))}
        </select>
      </label>
    </section>
  );
}

/** One line for an entry: its label (verses with their edition). */
function entryText(item: RunItem, t: (key: string, vars?: Record<string, string | number>) => string): string {
  const l = contentLabel(item, t);
  return item.kind === 'verse' ? `${l.text} (${item.edition})` : l.text;
}
