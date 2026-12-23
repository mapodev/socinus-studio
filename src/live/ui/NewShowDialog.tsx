/**
 * "New" scene collection (1.0.0 package N): a blank one, a platform setup from the show templates
 * (formats, encoder settings, destinations without keys, scenes), one of the user's own show
 * templates, or a show read from a file ("Import …"). The new show is saved at once and opened.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { FileUp, X } from 'lucide-react';
import { addTexts, useT } from '../../app/i18n';
import { liveApi, type LivePreset } from '../../ipc/api';
import { liveErrorText } from '../errors';
import { platformName, platformOf } from '../platforms';
import { checkShow, type LiveShow } from '../scene/model';
import { changeConfig } from '../settingsQueue';
import { useLiveStore } from '../store';
import { loadOwn, saveOwn, withoutOwn, type OwnShow, type OwnTemplates } from '../templates/own';
import { buildShowTemplate, formatsLabel, planDestinations, SHOW_TEMPLATES, type ShowTemplate } from '../templates/shows';
import { Sketches } from './TemplatesPanel';
import './TemplatesPanel.css';

addTexts({
  de: {
    'live.newShow.title': 'Neue Szenensammlung',
    'live.newShow.name': 'Name',
    'live.newShow.blank': 'Leer',
    'live.newShow.blank.desc': 'Kamera und Bibelvers, wie bisher.',
    'live.newShow.templates': 'Vorlagen für Plattformen',
    'live.newShow.own': 'Eigene Vorlagen',
    'live.newShow.streamsTo': 'Sendet an: {list}',
    'live.newShow.destinations': 'Ziele einrichten ({list}); die Streamschlüssel tragen Sie danach unter „Ziele“ ein.',
    'live.newShow.create': 'Anlegen',
    'live.newShow.cancel': 'Abbrechen',
    'live.newShow.import': 'Aus Datei …',
    'live.newShow.importNote': 'Aus der Datei gelesen; in der Mediathek fehlende Bilder und Videos bleiben leer, bis Sie sie importieren.',
    'live.newShow.added': 'Ziele angelegt: {list}. Bitte die Streamschlüssel unter „Ziele“ eintragen.',
    'live.newShow.removeOwn': 'Vorlage „{name}“ löschen',
    'live.newShow.scenes': '{n} Szenen',
  },
  en: {
    'live.newShow.title': 'New scene collection',
    'live.newShow.name': 'Name',
    'live.newShow.blank': 'Blank',
    'live.newShow.blank.desc': 'Camera and Bible verse, as before.',
    'live.newShow.templates': 'Templates for platforms',
    'live.newShow.own': 'Own templates',
    'live.newShow.streamsTo': 'Streams to: {list}',
    'live.newShow.destinations': 'Set up destinations ({list}); enter their stream keys under “Destinations” afterwards.',
    'live.newShow.create': 'Create',
    'live.newShow.cancel': 'Cancel',
    'live.newShow.import': 'From a file …',
    'live.newShow.importNote': 'Read from the file; pictures and videos missing from the media library stay empty until you import them.',
    'live.newShow.added': 'Destinations added: {list}. Please enter their stream keys under “Destinations”.',
    'live.newShow.removeOwn': 'Delete the template “{name}”',
    'live.newShow.scenes': '{n} scenes',
  },
  pl: {
    'live.newShow.title': 'Nowa kolekcja scen',
    'live.newShow.name': 'Nazwa',
    'live.newShow.blank': 'Pusta',
    'live.newShow.blank.desc': 'Kamera i werset, jak dotąd.',
    'live.newShow.templates': 'Szablony dla platform',
    'live.newShow.own': 'Własne szablony',
    'live.newShow.streamsTo': 'Nadaje do: {list}',
    'live.newShow.destinations': 'Skonfiguruj miejsca docelowe ({list}); klucze transmisji wpisz potem w „Miejscach docelowych”.',
    'live.newShow.create': 'Utwórz',
    'live.newShow.cancel': 'Anuluj',
    'live.newShow.import': 'Z pliku …',
    'live.newShow.importNote': 'Wczytano z pliku; obrazy i filmy, których brak w bibliotece mediów, pozostaną puste, dopóki ich nie zaimportujesz.',
    'live.newShow.added': 'Dodano miejsca docelowe: {list}. Wpisz ich klucze transmisji w „Miejscach docelowych”.',
    'live.newShow.removeOwn': 'Usuń szablon „{name}”',
    'live.newShow.scenes': 'Sceny: {n}',
  },
});

type Choice = { kind: 'blank' } | { kind: 'template'; tpl: ShowTemplate } | { kind: 'own'; own: OwnShow };

const storage = (): Storage | null => (typeof localStorage === 'undefined' ? null : localStorage);

/** `onCreate` saves and opens the new show (the library's persistence); `onClose` closes the dialog. */
export function NewShowDialog({ defaultName, onCreate, onClose }: { defaultName: string; onCreate: (name: string, show?: LiveShow) => Promise<void>; onClose: () => void }) {
  const t = useT();
  const store = useLiveStore();
  const [name, setName] = useState(defaultName);
  const [choice, setChoice] = useState<Choice>({ kind: 'blank' });
  const [withDestinations, setWithDestinations] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [own, setOwn] = useState<OwnTemplates>(() => loadOwn(storage()));
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) close.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // The templates as shows (for their sketches and to create one).
  const built = useMemo(() => new Map(SHOW_TEMPLATES.map((tpl) => [tpl.id, buildShowTemplate(tpl, t)])), [t]);
  const platforms = (tpl: ShowTemplate) => tpl.destinations.map((d) => platformName(platformOf(d.preset), t)).join(', ');

  const create = async (show: LiveShow | undefined, label: string) => {
    setBusy(true);
    setError(null);
    try {
      await onCreate(label, show);
      onClose();
    } catch (e) {
      setError(liveErrorText(e, t));
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    const label = name.trim() || defaultName;
    if (choice.kind === 'blank') return create(undefined, label);
    if (choice.kind === 'own') return create(choice.own.show, label);
    const show = buildShowTemplate(choice.tpl, t);
    if (withDestinations) {
      try {
        let added: LivePreset[] = [];
        await changeConfig(store, (config) => {
          const plan = planDestinations(choice.tpl, config, show.formats);
          added = plan.added;
          return plan.added.length > 0 || plan.rerouted.length > 0 ? plan.config : config;
        });
        if (added.length > 0) store.setState({ message: t('live.newShow.added', { list: added.map((p) => platformName(platformOf(p), t)).join(', ') }) });
      } catch (e) {
        setError(liveErrorText(e, t));
        return;
      }
    }
    return create(show, label);
  };

  const importFile = async () => {
    setError(null);
    try {
      const file = await liveApi.showImport();
      if (!file) return;
      const checked = checkShow(file.show);
      if (!checked.ok) throw new Error(checked.reason === 'newerSchema' ? '[live] show: written by a newer version of Socinus Studio' : '[live] show: damaged file: not a show');
      await create(checked.show, file.name || name.trim() || defaultName);
      store.setState({ message: t('live.newShow.importNote') });
    } catch (e) {
      setError(liveErrorText(e, t));
    }
  };

  const removeOwn = (o: OwnShow) => {
    const next = withoutOwn(own, 'shows', o.id);
    if (saveOwn(storage(), next)) setOwn(next);
    if (choice.kind === 'own' && choice.own.id === o.id) setChoice({ kind: 'blank' });
  };

  const selected = (c: Choice) =>
    c.kind === choice.kind && (c.kind === 'blank' || (c.kind === 'template' && choice.kind === 'template' && c.tpl.id === choice.tpl.id) || (c.kind === 'own' && choice.kind === 'own' && c.own.id === choice.own.id));

  return (
    <div className="live-newshow-backdrop" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} className="live-newshow" role="dialog" aria-modal="true" aria-label={t('live.newShow.title')} tabIndex={-1}>
        <div className="live-templates-sheet-head">
          <h3>{t('live.newShow.title')}</h3>
          <button type="button" aria-label={t('live.newShow.cancel')} title={t('live.newShow.cancel')} onClick={onClose}>
            <X size={15} />
          </button>
        </div>
        <div className="live-templates-sheet-body">
          <label className="live-field">
            <span>{t('live.newShow.name')}</span>
            <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          </label>
          <ul className="live-templates-grid" role="radiogroup" aria-label={t('live.newShow.title')}>
            <li>
              <button type="button" role="radio" aria-checked={selected({ kind: 'blank' })} className="live-template-card" onClick={() => setChoice({ kind: 'blank' })}>
                <span className="live-template-name">{t('live.newShow.blank')}</span>
                <span className="live-template-desc">{t('live.newShow.blank.desc')}</span>
              </button>
            </li>
            <li>
              <button type="button" className="live-template-card" onClick={() => void importFile()}>
                <span className="live-template-name">
                  <FileUp size={13} aria-hidden /> {t('live.newShow.import')}
                </span>
              </button>
            </li>
          </ul>
          <h4>{t('live.newShow.templates')}</h4>
          <ul className="live-templates-grid" role="radiogroup" aria-label={t('live.newShow.templates')}>
            {SHOW_TEMPLATES.map((tpl) => {
              const show = built.get(tpl.id)!;
              const main = show.scenes.find((s) => s.id === show.studio?.previewSceneId) ?? show.scenes[0]!;
              const label = t(`live.templates.show.${tpl.id}`);
              return (
                <li key={tpl.id}>
                  <button type="button" role="radio" aria-checked={selected({ kind: 'template', tpl })} className="live-template-card" onClick={() => setChoice({ kind: 'template', tpl })}>
                    <Sketches name={label} scene={main} sources={show.sources} formats={show.formats.filter((f) => f.active)} t={t} />
                    <span className="live-template-name">
                      {label} <span className="live-template-badge">{formatsLabel(tpl)}</span>
                    </span>
                    <span className="live-template-desc">{t(`live.templates.show.${tpl.id}.desc`)}</span>
                    <span className="live-template-desc">{t('live.newShow.streamsTo', { list: platforms(tpl) })}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          {own.shows.length > 0 ? (
            <>
              <h4>{t('live.newShow.own')}</h4>
              <ul className="live-templates-grid" role="radiogroup" aria-label={t('live.newShow.own')}>
                {own.shows.map((o) => {
                  const main = o.show.scenes.find((s) => s.id === o.show.programSceneId) ?? o.show.scenes[0]!;
                  return (
                    <li key={o.id} className="live-template-own">
                      <button type="button" role="radio" aria-checked={selected({ kind: 'own', own: o })} className="live-template-card" onClick={() => setChoice({ kind: 'own', own: o })}>
                        <Sketches name={o.name} scene={main} sources={o.show.sources} formats={o.show.formats} t={t} />
                        <span className="live-template-name">{o.name}</span>
                        <span className="live-template-desc">{t('live.newShow.scenes', { n: o.show.scenes.length })}</span>
                      </button>
                      <button type="button" className="live-template-remove" aria-label={t('live.newShow.removeOwn', { name: o.name })} title={t('live.newShow.removeOwn', { name: o.name })} onClick={() => removeOwn(o)}>
                        <X size={13} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          ) : null}
        </div>
        <div className="live-newshow-foot">
          {choice.kind === 'template' ? (
            <label className="live-check">
              <input type="checkbox" checked={withDestinations} onChange={(e) => setWithDestinations(e.target.checked)} />
              {t('live.newShow.destinations', { list: platforms(choice.tpl) })}
            </label>
          ) : null}
          {error ? (
            <p className="live-message" role="alert">
              {error}
            </p>
          ) : null}
          <div className="live-row">
            <button type="button" className="live-primary-soft" disabled={busy} onClick={() => void submit()}>
              {t('live.newShow.create')}
            </button>
            <button type="button" onClick={onClose}>
              {t('live.newShow.cancel')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
