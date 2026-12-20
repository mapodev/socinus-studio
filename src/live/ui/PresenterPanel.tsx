/**
 * The presenter dock (docs/livestream/PLAN.md §13.3 "Presenter", package S8): on air and next, the
 * current entry's notes, the run clock of its group against the planned time (the overrun in
 * carmine) and big Back, Next and Blank buttons. For the speaker's eyes only: nothing here is a
 * source (do not capture the Live Studio window either, `SHOWS.md`).
 */
import { useEffect, useState } from 'react';
import { useStore } from 'zustand';
import { ChevronLeft, ChevronRight, Eye, EyeOff, Presentation } from 'lucide-react';
import { addTexts, useT } from '../../app/i18n';
import { clock as fmt } from '../../panels/sermon/timing';
import { contentStateOf } from '../content/cards';
import { contentLabel } from '../content/labels';
import { blank, blankOf, isBlanked, presenterClockOf, presenterView, tickClock } from '../content/presenter';
import { contentControllerOf } from '../content/run';
import { ariaKeys, hotkeysOf, keyLabel, keysOf } from '../hotkeys';
import { bibleLayersOf, runSheetOf } from '../sources/bible';
import { useFail, useLive, useLiveStore } from '../store';
import './PresenterPanel.css';

addTexts({
  de: {
    'live.presenter.title': 'Vortrag',
    'live.presenter.onAir': 'Auf Sendung',
    'live.presenter.next': 'Als Nächstes',
    'live.presenter.nothing': '–',
    'live.presenter.notes': 'Notizen',
    'live.presenter.noNotes': 'Keine Notizen',
    'live.presenter.clock': 'Laufzeit',
    'live.presenter.of': '{e} von {p}',
    'live.presenter.over': '+{t} über der Zeit',
    'live.presenter.back': 'Zurück',
    'live.presenter.forward': 'Weiter',
    'live.presenter.blank': 'Ausblenden',
    'live.presenter.restore': 'Wieder einblenden',
    'live.presenter.keyTitle': 'Tasten: {keys}',
    'live.presenter.keys': 'Tasten ohne Befehls-, Strg- oder Wahltaste wirken nur, wenn das Live-Studio den Fokus hat. Ändern unter „Tastenkürzel“.',
  },
  en: {
    'live.presenter.title': 'Presenter',
    'live.presenter.onAir': 'On air',
    'live.presenter.next': 'Up next',
    'live.presenter.nothing': '–',
    'live.presenter.notes': 'Notes',
    'live.presenter.noNotes': 'No notes',
    'live.presenter.clock': 'Run time',
    'live.presenter.of': '{e} of {p}',
    'live.presenter.over': '+{t} over time',
    'live.presenter.back': 'Back',
    'live.presenter.forward': 'Next',
    'live.presenter.blank': 'Blank',
    'live.presenter.restore': 'Restore',
    'live.presenter.keyTitle': 'Keys: {keys}',
    'live.presenter.keys': 'Keys without Command, Ctrl or Option act only while the Live Studio has the focus. Change them under “Hotkeys”.',
  },
  pl: {
    'live.presenter.title': 'Prezenter',
    'live.presenter.onAir': 'Na antenie',
    'live.presenter.next': 'Następnie',
    'live.presenter.nothing': '–',
    'live.presenter.notes': 'Notatki',
    'live.presenter.noNotes': 'Brak notatek',
    'live.presenter.clock': 'Czas',
    'live.presenter.of': '{e} z {p}',
    'live.presenter.over': '+{t} ponad czas',
    'live.presenter.back': 'Wstecz',
    'live.presenter.forward': 'Dalej',
    'live.presenter.blank': 'Ukryj',
    'live.presenter.restore': 'Przywróć',
    'live.presenter.keyTitle': 'Klawisze: {keys}',
    'live.presenter.keys': 'Klawisze bez Command, Ctrl lub Option działają tylko, gdy Studio na żywo ma fokus. Zmiana w „Skrótach klawiszowych”.',
  },
});

export function PresenterPanel() {
  const t = useT();
  const store = useLiveStore();
  const { fail } = useFail();
  const show = useLive((s) => s.show);
  const list = runSheetOf(show);
  useStore(contentStateOf(store));
  const clock = useStore(presenterClockOf(store));
  const was = useStore(blankOf(store), (s) => s.was);
  const map = useStore(hotkeysOf(store), (s) => s.map);
  const [now, setNow] = useState(() => Date.now());
  const [, bump] = useState(0);
  const bible = bibleLayersOf(store);
  // Looked up on every render: the content panel starts the controller in an effect after the
  // first render, and a new one when it mounts again (the old one is disposed).
  const controller = contentControllerOf(store);
  useEffect(() => {
    if (controller) return;
    const id = setInterval(() => contentControllerOf(store) && bump((n) => n + 1), 250);
    return () => clearInterval(id);
  }, [controller, store]);

  // E's layers decide on air too (a verse taken from the run sheet, a passage loading).
  useEffect(
    () => bible?.state.subscribe((s, prev) => (s.runItem !== prev.runItem || s.shown !== prev.shown || s.quiz !== prev.quiz || s.loading !== prev.loading) && bump((n) => n + 1)),
    [bible],
  );
  // The clock follows what is on air.
  useEffect(() => {
    if (controller) tickClock(store, controller, list);
  });
  // It ticks while a group has run.
  useEffect(() => {
    if (clock.since === null) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [clock.since]);

  if (!controller || list.length === 0) return null;
  const view = presenterView(list, controller.onAirId(), controller.nextId(), clock, now, bible?.state.getState().runItem ?? null);
  const label = (item: typeof view.onAir) => (item ? contentLabel(item, t).text : t('live.presenter.nothing'));
  const run = (p: Promise<boolean>) => void p.catch(fail);
  const blanked = isBlanked(store, was);
  /** The keys of an action (the user's map): for the button's tooltip and `aria-keyshortcuts`. */
  const keys = (action: string) => {
    const bound = keysOf(map, action);
    return bound.length === 0 ? {} : { title: t('live.presenter.keyTitle', { keys: bound.map((b) => keyLabel(b.key)).join(', ') }), 'aria-keyshortcuts': bound.map((b) => ariaKeys(b.key)).join(' ') };
  };

  return (
    <section className="live-section live-presenter" aria-labelledby="live-presenter-title">
      <h2 id="live-presenter-title">
        <Presentation size={15} aria-hidden="true" /> {t('live.presenter.title')}
      </h2>
      <dl className="live-presenter-status">
        <dt>{t('live.presenter.onAir')}</dt>
        <dd className={view.onAir ? 'is-on' : undefined}>{label(view.onAir)}</dd>
        <dt>{t('live.presenter.next')}</dt>
        <dd>{label(view.next)}</dd>
      </dl>
      {view.elapsedS !== null && (
        <p className={`live-presenter-clock${view.over ? ' is-over' : ''}`} aria-live="off">
          <span>{t('live.presenter.clock')}</span>{' '}
          {view.plannedS ? (view.over ? t('live.presenter.over', { t: fmt(view.elapsedS - view.plannedS) }) : t('live.presenter.of', { e: fmt(view.elapsedS), p: fmt(view.plannedS) })) : fmt(view.elapsedS)}
          {view.group?.title ? <span className="live-presenter-group"> · {view.group.title}</span> : null}
        </p>
      )}
      <div className="live-presenter-notes">
        <span id="live-presenter-notes">{t('live.presenter.notes')}</span>
        {/* Focusable: long notes scroll with the keyboard too. */}
        <p tabIndex={0} role="region" aria-labelledby="live-presenter-notes">
          {view.notes || t('live.presenter.noNotes')}
        </p>
      </div>
      <div className="live-presenter-buttons">
        <button type="button" onClick={() => run(controller.prev())} {...keys('run-prev')}>
          <ChevronLeft size={22} aria-hidden="true" /> {t('live.presenter.back')}
        </button>
        <button type="button" className="is-primary" onClick={() => run(controller.next())} {...keys('run-next')}>
          {t('live.presenter.forward')} <ChevronRight size={22} aria-hidden="true" />
        </button>
        <button type="button" aria-pressed={blanked} className={blanked ? 'is-blanked' : undefined} onClick={() => run(blank(store))} {...keys('presenter-blank')}>
          {blanked ? <Eye size={20} aria-hidden="true" /> : <EyeOff size={20} aria-hidden="true" />} {t(blanked ? 'live.presenter.restore' : 'live.presenter.blank')}
        </button>
      </div>
      <p className="live-presenter-caption">{t('live.presenter.keys')}</p>
    </section>
  );
}
