/**
 * Screen and window sources of the show (package G; file and name kept from the W0 probe it
 * replaces): add one through the system picker, pick another surface while live, stop or remove
 * it, frame rate and size caps, pointer and picker hint. The captures live in `sources/screen.ts`,
 * one set per studio, stopped when the panel goes.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { addTexts, useT } from '../../app/i18n';
import { mediaErrorText } from '../errors';
import { SCREEN_MAX_HEIGHTS, SCREEN_SURFACES, type ScreenSource, type ScreenSurface } from '../scene/model';
import { nextName } from '../sources/add';
import { NEW_SOURCE, newScreenSource, PICK_TIMEOUT, SHOW_FULL, ScreenCaptures, screenCapturesOf, type ScreenStatus } from '../sources/screen';
import { useLive, useLiveStore } from '../store';
import { provideSourceKind, provideSourceProperties, type PropertiesProps } from './SourcesPanel';
import './ScreenProbePanel.css';

type T = ReturnType<typeof useT>;

addTexts({
  de: {
    'live.screen.title': 'Bildschirmaufnahme',
    'live.screen.add': 'Bildschirm oder Fenster hinzufügen …',
    'live.screen.picking': 'Bildschirm oder Fenster in der Systemauswahl wählen …',
    'live.screen.unsupported': 'Die Web-Engine dieses Systems kann keinen Bildschirm aufnehmen (getDisplayMedia fehlt).',
    'live.screen.empty': 'Noch keine Bildschirmquelle. Auch Fenster von Socinus Studio lassen sich aufnehmen – wie bei jedem Bildschirmfoto.',
    'live.screen.state.idle': 'Nicht gewählt',
    'live.screen.state.picking': 'Auswahl offen',
    'live.screen.state.live': 'Nimmt auf',
    'live.screen.state.ended': 'Beendet',
    'live.screen.surface.monitor': 'Bildschirm',
    'live.screen.surface.window': 'Fenster',
    'live.screen.surface.browser': 'Browser-Tab',
    'live.screen.meta': '{w}×{h} · {fps} B/s',
    'live.screen.pick': 'Auswählen …',
    'live.screen.repick': 'Anderes wählen …',
    'live.screen.stop': 'Beenden',
    'live.screen.remove': 'Entfernen',
    'live.screen.idleNote': 'Bildschirme und Fenster werden in jeder Sitzung neu gewählt; bis dahin zeigt die Ebene das Testbild.',
    'live.screen.ended': 'Die Freigabe wurde beendet (Fenster geschlossen, im System gestoppt oder Erlaubnis entzogen). Neu wählen oder beenden.',
    'live.screen.endedNamed': 'Die Freigabe von „{label}“ wurde beendet (Fenster geschlossen, im System gestoppt oder Erlaubnis entzogen). Neu wählen oder beenden.',
    'live.screen.muted': 'Das System liefert gerade keine Bilder (Fenster minimiert, auf einem anderen Schreibtisch oder Bildschirm gesperrt).',
    'live.screen.frames': 'Die Bilder laufen über das Fenster (langsamer als direkt).',
    'live.screen.denied': 'Nichts freigegeben: in der Auswahl abgebrochen oder nicht erlaubt (macOS: Systemeinstellungen › Datenschutz & Sicherheit › Bildschirm- und Systemaudioaufnahme).',
    'live.screen.timeout': 'Eine Minute lang wurde nichts gewählt, die Anfrage ist abgelaufen. Ist die Systemauswahl noch zu sehen, dort auf „Abbrechen“ klicken und dann neu wählen.',
    'live.screen.gesture': 'Die Systemauswahl öffnet sich nur nach einem Klick in das sichtbare Live-Studio-Fenster.',
    'live.screen.full': 'Szene oder Szenensammlung ist voll; nichts hinzugefügt.',
    'live.screen.options': 'Optionen',
    'live.screen.surface': 'Zuerst anbieten',
    'live.screen.surface.any': 'Bildschirm oder Fenster',
    'live.screen.surface.monitorOnly': 'Ganzer Bildschirm',
    'live.screen.surface.windowOnly': 'Einzelnes Fenster',
    'live.screen.fps': 'Bildrate höchstens',
    'live.screen.fpsValue': '{n} B/s',
    'live.screen.size': 'Größe höchstens',
    'live.screen.sizeNative': 'Originalgröße',
    'live.screen.cursor': 'Mauszeiger zeigen',
    'live.screen.cursorSystem': 'Ob der Mauszeiger zu sehen ist, entscheidet hier das System (macOS: immer sichtbar).',
    'live.screen.cursorIgnored': 'Dieses System zeigt den Mauszeiger trotzdem.',
    'live.screen.nextPick': 'Zeiger und erstes Angebot gelten ab der nächsten Auswahl.',
  },
  en: {
    'live.screen.title': 'Screen capture',
    'live.screen.add': 'Add screen or window …',
    'live.screen.picking': 'Choose a screen or window in the system picker …',
    'live.screen.unsupported': 'The web engine of this system cannot capture the screen (getDisplayMedia is missing).',
    'live.screen.empty': 'No screen source yet. Windows of Socinus Studio can be captured too, as in any screenshot.',
    'live.screen.state.idle': 'Not picked',
    'live.screen.state.picking': 'Picker open',
    'live.screen.state.live': 'Capturing',
    'live.screen.state.ended': 'Ended',
    'live.screen.surface.monitor': 'Screen',
    'live.screen.surface.window': 'Window',
    'live.screen.surface.browser': 'Browser tab',
    'live.screen.meta': '{w}×{h} · {fps} fps',
    'live.screen.pick': 'Pick …',
    'live.screen.repick': 'Pick another …',
    'live.screen.stop': 'Stop',
    'live.screen.remove': 'Remove',
    'live.screen.idleNote': 'Screens and windows are picked again in every session; until then the layer shows the test picture.',
    'live.screen.ended': 'Sharing ended (window closed, stopped in the system, or permission withdrawn). Pick again or stop.',
    'live.screen.endedNamed': 'Sharing “{label}” ended (window closed, stopped in the system, or permission withdrawn). Pick again or stop.',
    'live.screen.muted': 'The system sends no pictures right now (window minimised, on another desktop, or the screen is locked).',
    'live.screen.frames': 'Frames go through the window (slower than directly).',
    'live.screen.denied': 'Nothing shared: cancelled in the picker or not allowed (macOS: System Settings › Privacy & Security › Screen & System Audio Recording).',
    'live.screen.timeout': 'Nothing was chosen within a minute, so the request expired. If the system picker is still showing, press “Cancel” there, then pick again.',
    'live.screen.gesture': 'The system picker opens only after a click in the visible Live Studio window.',
    'live.screen.full': 'The scene or the scene collection is full; nothing was added.',
    'live.screen.options': 'Options',
    'live.screen.surface': 'Offer first',
    'live.screen.surface.any': 'Screen or window',
    'live.screen.surface.monitorOnly': 'Whole screen',
    'live.screen.surface.windowOnly': 'Single window',
    'live.screen.fps': 'Frame rate at most',
    'live.screen.fpsValue': '{n} fps',
    'live.screen.size': 'Size at most',
    'live.screen.sizeNative': 'Original size',
    'live.screen.cursor': 'Show mouse pointer',
    'live.screen.cursorSystem': 'Here the system decides whether the pointer shows (macOS: always).',
    'live.screen.cursorIgnored': 'This system shows the pointer anyway.',
    'live.screen.nextPick': 'Pointer and “offer first” apply from the next pick.',
  },
  pl: {
    'live.screen.title': 'Przechwytywanie ekranu',
    'live.screen.add': 'Dodaj ekran lub okno …',
    'live.screen.picking': 'Wybierz ekran lub okno w systemowym oknie wyboru …',
    'live.screen.unsupported': 'Silnik WWW tego systemu nie potrafi przechwytywać ekranu (brak getDisplayMedia).',
    'live.screen.empty': 'Brak źródła ekranu. Okna Socinus Studio też można przechwycić – jak na każdym zrzucie ekranu.',
    'live.screen.state.idle': 'Nie wybrano',
    'live.screen.state.picking': 'Wybór otwarty',
    'live.screen.state.live': 'Przechwytuje',
    'live.screen.state.ended': 'Zakończono',
    'live.screen.surface.monitor': 'Ekran',
    'live.screen.surface.window': 'Okno',
    'live.screen.surface.browser': 'Karta przeglądarki',
    'live.screen.meta': '{w}×{h} · {fps} kl./s',
    'live.screen.pick': 'Wybierz …',
    'live.screen.repick': 'Wybierz inne …',
    'live.screen.stop': 'Zatrzymaj',
    'live.screen.remove': 'Usuń',
    'live.screen.idleNote': 'Ekrany i okna wybiera się od nowa w każdej sesji; do tego czasu warstwa pokazuje obraz testowy.',
    'live.screen.ended': 'Udostępnianie zakończone (okno zamknięte, zatrzymane w systemie lub cofnięto zgodę). Wybierz ponownie lub zatrzymaj.',
    'live.screen.endedNamed': 'Udostępnianie „{label}” zakończone (okno zamknięte, zatrzymane w systemie lub cofnięto zgodę). Wybierz ponownie lub zatrzymaj.',
    'live.screen.muted': 'System nie dostarcza teraz obrazu (okno zminimalizowane, na innym biurku lub ekran zablokowany).',
    'live.screen.frames': 'Klatki przechodzą przez okno (wolniej niż bezpośrednio).',
    'live.screen.denied': 'Nic nie udostępniono: anulowano wybór lub brak zgody (macOS: Ustawienia systemowe › Prywatność i ochrona › Nagrywanie ekranu i dźwięku systemowego).',
    'live.screen.timeout': 'Przez minutę nic nie wybrano, więc prośba wygasła. Jeśli systemowe okno wyboru jest nadal widoczne, kliknij w nim „Anuluj” i wybierz ponownie.',
    'live.screen.gesture': 'Systemowe okno wyboru otwiera się tylko po kliknięciu w widocznym oknie Studia na żywo.',
    'live.screen.full': 'Scena lub kolekcja scen jest pełna; nic nie dodano.',
    'live.screen.options': 'Opcje',
    'live.screen.surface': 'Najpierw proponuj',
    'live.screen.surface.any': 'Ekran lub okno',
    'live.screen.surface.monitorOnly': 'Cały ekran',
    'live.screen.surface.windowOnly': 'Pojedyncze okno',
    'live.screen.fps': 'Maks. liczba klatek',
    'live.screen.fpsValue': '{n} kl./s',
    'live.screen.size': 'Maks. rozmiar',
    'live.screen.sizeNative': 'Rozmiar oryginalny',
    'live.screen.cursor': 'Pokazuj kursor myszy',
    'live.screen.cursorSystem': 'Tutaj o widoczności kursora decyduje system (macOS: zawsze widoczny).',
    'live.screen.cursorIgnored': 'Ten system i tak pokazuje kursor.',
    'live.screen.nextPick': 'Kursor i „najpierw proponuj” obowiązują od następnego wyboru.',
  },
});

const FPS_CHOICES = [5, 10, 15, 24, 30, 60];
const SURFACE_TEXT: Record<ScreenSurface, string> = { any: 'live.screen.surface.any', monitor: 'live.screen.surface.monitorOnly', window: 'live.screen.surface.windowOnly' };

/** Translated reason of a failed pick or option change. */
export function screenErrorText(error: unknown, t: T): string {
  if (error === SHOW_FULL) return t('live.screen.full');
  if (error === PICK_TIMEOUT) return t('live.screen.timeout');
  const name = (error as { name?: unknown } | null)?.name;
  if (name === 'NotAllowedError') return t('live.screen.denied');
  // WebKit: not from a click, or the window is hidden.
  if (name === 'InvalidStateError') return t('live.screen.gesture');
  return mediaErrorText(error, 'screen', t);
}

function stateKey(st: ScreenStatus): string {
  if (st.picking) return 'live.screen.state.picking';
  if (st.capture) return 'live.screen.state.live';
  return st.ended ? 'live.screen.state.ended' : 'live.screen.state.idle';
}

export function ScreenProbePanel() {
  const t = useT();
  const store = useLiveStore();
  const [captures, setCaptures] = useState<ScreenCaptures | null>(null);
  useEffect(() => {
    const c = new ScreenCaptures(store);
    setCaptures(c);
    // The "Add source" menu of the layer list adds a screen layer and opens the picker for it.
    if (c.supported)
      provideSourceKind('screen', (show, tr) => {
        const source = newScreenSource(nextName(show, 'screen', tr('live.kind.screen')));
        void c.pickSource(source);
        return source;
      });
    return () => {
      provideSourceKind('screen', null);
      c.dispose();
      setCaptures(null);
    };
  }, [store]);
  const subscribe = useMemo(() => captures?.subscribe ?? (() => () => undefined), [captures]);
  useSyncExternalStore(subscribe, () => captures?.version ?? 0);
  const allSources = useLive((s) => s.show.sources);
  const sources = useMemo(() => allSources.filter((s): s is ScreenSource => s.kind === 'screen'), [allSources]);

  if (!captures) return null;
  const busy = captures.busy;
  const adding = captures.statusOf(NEW_SOURCE);

  // Each pick must start inside the click (user gesture): no await before `pick`/`pickNew`.
  const add = () => void captures.pickNew(nextName(store.getState().show, 'screen', t('live.kind.screen')));

  return (
    <section className="live-section live-screen" aria-labelledby="live-screen-title">
      <h2 id="live-screen-title">{t('live.screen.title')}</h2>
      {!captures.supported ? (
        <p className="live-note">{t('live.screen.unsupported')}</p>
      ) : (
        <>
          <div className="live-row">
            <button type="button" disabled={busy} onClick={add}>
              {t('live.screen.add')}
            </button>
          </div>
          {adding.picking && (
            <p className="live-note" role="status">
              {t('live.screen.picking')}
            </p>
          )}
          {adding.error !== null && (
            <p className="live-note live-warn" role="alert">
              {screenErrorText(adding.error, t)}
            </p>
          )}
          {sources.length === 0 ? (
            <p className="live-note">{t('live.screen.empty')}</p>
          ) : (
            <ul className="live-screen-list">
              {sources.map((source) => (
                <ScreenRow key={source.id} source={source} status={captures.statusOf(source.id)} captures={captures} busy={busy} t={t} />
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

/** Properties of a selected screen layer (the sources panel): the same controls as its row here. */
function ScreenProperties({ source }: PropertiesProps<ScreenSource>) {
  const t = useT();
  const captures = screenCapturesOf(useLiveStore());
  const subscribe = useMemo(() => captures?.subscribe ?? (() => () => undefined), [captures]);
  useSyncExternalStore(subscribe, () => captures?.version ?? 0);
  if (!captures) return null;
  if (!captures.supported) return <p className="live-note">{t('live.screen.unsupported')}</p>;
  return (
    <ul className="live-screen-list">
      <ScreenRow source={source} status={captures.statusOf(source.id)} captures={captures} busy={captures.busy} t={t} />
    </ul>
  );
}

provideSourceProperties<ScreenSource>('screen', ScreenProperties);

function ScreenRow({ source, status, captures, busy, t }: { source: ScreenSource; status: ScreenStatus; captures: ScreenCaptures; busy: boolean; t: T }) {
  const c = status.capture;
  const name = source.name || t('live.kind.screen');
  const surface = c?.surface ? t(`live.screen.surface.${c.surface}`) : null;
  const cursorAsked = captures.cursorConstraint;
  return (
    <li className="live-screen-item" data-state={status.picking ? 'picking' : c ? 'live' : status.ended ? 'ended' : 'idle'}>
      <div className="live-screen-head">
        <span className="live-screen-name">{name}</span>
        <span className="live-screen-state">{t(stateKey(status))}</span>
      </div>
      {c && (
        <p className="live-screen-meta" title={c.label}>
          {[surface, c.label].filter(Boolean).join(': ')}
          {c.width > 0 && ` · ${t('live.screen.meta', { w: c.width, h: c.height, fps: c.fps === null ? '–' : Math.round(c.fps) })}`}
        </p>
      )}
      <div className="live-row">
        <button type="button" disabled={busy} onClick={() => void captures.pick(source.id)}>
          {c || status.ended ? t('live.screen.repick') : t('live.screen.pick')}
        </button>
        <button type="button" disabled={!c && !status.ended} onClick={() => captures.stop(source.id)}>
          {t('live.screen.stop')}
        </button>
        <button type="button" onClick={() => captures.remove(source.id)}>
          {t('live.screen.remove')}
        </button>
      </div>
      {status.picking && (
        <p className="live-note" role="status">
          {t('live.screen.picking')}
        </p>
      )}
      {!c && !status.ended && !status.picking && status.error === null && <p className="live-note">{t('live.screen.idleNote')}</p>}
      {status.ended && (
        <p className="live-note live-warn" role="alert">
          {status.endedLabel ? t('live.screen.endedNamed', { label: status.endedLabel }) : t('live.screen.ended')}
        </p>
      )}
      {c?.muted && (
        <p className="live-note live-warn" role="status">
          {t('live.screen.muted')}
        </p>
      )}
      {c?.via === 'frames' && <p className="live-note">{t('live.screen.frames')}</p>}
      {status.error !== null && (
        <p className="live-note live-warn" role="alert">
          {screenErrorText(status.error, t)}
        </p>
      )}
      <details className="live-screen-options">
        <summary>{t('live.screen.options')}</summary>
        <label className="live-field">
          <span>{t('live.screen.surface')}</span>
          <select value={source.surface} onChange={(e) => captures.setOptions(source.id, { surface: e.target.value as ScreenSurface })}>
            {SCREEN_SURFACES.map((s) => (
              <option key={s} value={s}>
                {t(SURFACE_TEXT[s])}
              </option>
            ))}
          </select>
        </label>
        <label className="live-field">
          <span>{t('live.screen.fps')}</span>
          <select value={source.fps} onChange={(e) => captures.setOptions(source.id, { fps: Number(e.target.value) })}>
            {(FPS_CHOICES.includes(source.fps) ? FPS_CHOICES : [...FPS_CHOICES, source.fps].sort((a, b) => a - b)).map((n) => (
              <option key={n} value={n}>
                {t('live.screen.fpsValue', { n })}
              </option>
            ))}
          </select>
        </label>
        <label className="live-field">
          <span>{t('live.screen.size')}</span>
          <select value={source.maxHeight} onChange={(e) => captures.setOptions(source.id, { maxHeight: Number(e.target.value) })}>
            {SCREEN_MAX_HEIGHTS.map((h) => (
              <option key={h} value={h}>
                {h === 0 ? t('live.screen.sizeNative') : `${h}p`}
              </option>
            ))}
          </select>
        </label>
        <label className="live-check">
          <input type="checkbox" checked={cursorAsked ? source.cursor : true} disabled={!cursorAsked} onChange={(e) => captures.setOptions(source.id, { cursor: e.target.checked })} />
          <span>{t('live.screen.cursor')}</span>
        </label>
        {!cursorAsked && <p className="live-note">{t('live.screen.cursorSystem')}</p>}
        {cursorAsked && c && !source.cursor && c.cursor === 'shown' && <p className="live-note">{t('live.screen.cursorIgnored')}</p>}
        {c && <p className="live-note">{t('live.screen.nextPick')}</p>}
      </details>
    </li>
  );
}
