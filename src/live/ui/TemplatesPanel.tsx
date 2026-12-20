/**
 * Templates in the Live Studio (1.0.0 package N, `src/live/templates/`): the side section adds a
 * scene from the gallery (every template sketched in 16:9 and 9:16, filtered by format) or from
 * the user's own templates, and saves the edited scene or the whole show as an own template. New
 * shows from templates: `NewShowDialog`.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { LayoutTemplate, Trash2, X } from 'lucide-react';
import { confirmPart, confirmStep } from '../../app/confirm';
import { addTexts, useT } from '../../app/i18n';
import { SHOW_SCHEMA, studioOf, type CanvasFormat, type LiveShow, type Scene, type Source } from '../scene/model';
import { editedScene } from '../scene/edit';
import { useLive, useLiveStore, type LiveStore } from '../store';
import { selectScene, takeScene } from '../studio';
import { addOwnScene, loadOwn, ownSceneOf, ownShowOf, saveOwn, withOwn, withoutOwn, type OwnScene, type OwnTemplates } from '../templates/own';
import { addSceneTemplate, SCENE_TEMPLATES, type SceneTemplate, type TemplateFormat } from '../templates/scenes';
import { editScenes } from './CanvasEditor';
import { sceneLabel } from './ScenesPanel';
import { TemplatePreview } from './TemplatePreview';
import './TemplatesPanel.css';

addTexts({
  de: {
    'live.templates.title': 'Vorlagen',
    'live.templates.addScene': 'Szene aus Vorlage …',
    'live.templates.saveScene': 'Szene als Vorlage',
    'live.templates.saveShow': 'Sammlung als Vorlage',
    'live.templates.saveName': 'Name der Vorlage',
    'live.templates.save': 'Speichern',
    'live.templates.cancel': 'Abbrechen',
    'live.templates.saved': 'Als Vorlage „{name}“ gespeichert.',
    'live.templates.saveFailed': 'Die Vorlage ist zu groß für den Speicher dieses Fensters.',
    'live.templates.gallery': 'Szenenvorlagen',
    'live.templates.filter': 'Format',
    'live.templates.filter.all': 'Alle',
    'live.templates.filter.landscape': '16:9',
    'live.templates.filter.portrait': '9:16',
    'live.templates.add': '„{name}“ hinzufügen',
    'live.templates.added': 'Szene „{name}“ hinzugefügt.',
    'live.templates.full': 'Die Szenensammlung ist voll.',
    'live.templates.own': 'Eigene Vorlagen',
    'live.templates.ownNone': 'Noch keine eigenen Szenenvorlagen.',
    'live.templates.remove': 'Vorlage „{name}“ löschen',
    'live.templates.removeConfirm': 'Vorlage „{name}“ löschen?',
    'live.templates.close': 'Schließen',
    'live.templates.hint': 'Jede Vorlage ist für 16:9 und 9:16 angelegt; rot: was TikTok, Shorts und Reels verdecken.',
    'live.templates.preview.verse': 'Joh 3,16',
    'live.templates.preview.landscape': '{name} in 16:9',
    'live.templates.preview.portrait': '{name} in 9:16',
  },
  en: {
    'live.templates.title': 'Templates',
    'live.templates.addScene': 'Scene from a template …',
    'live.templates.saveScene': 'Scene as a template',
    'live.templates.saveShow': 'Collection as a template',
    'live.templates.saveName': 'Template name',
    'live.templates.save': 'Save',
    'live.templates.cancel': 'Cancel',
    'live.templates.saved': 'Saved as the template “{name}”.',
    'live.templates.saveFailed': 'The template is too large for this window’s storage.',
    'live.templates.gallery': 'Scene templates',
    'live.templates.filter': 'Format',
    'live.templates.filter.all': 'All',
    'live.templates.filter.landscape': '16:9',
    'live.templates.filter.portrait': '9:16',
    'live.templates.add': 'Add “{name}”',
    'live.templates.added': 'Scene “{name}” added.',
    'live.templates.full': 'The scene collection is full.',
    'live.templates.own': 'Own templates',
    'live.templates.ownNone': 'No scene templates of your own yet.',
    'live.templates.remove': 'Delete the template “{name}”',
    'live.templates.removeConfirm': 'Delete the template “{name}”?',
    'live.templates.close': 'Close',
    'live.templates.hint': 'Every template is laid out for 16:9 and 9:16; red: what TikTok, Shorts and Reels cover.',
    'live.templates.preview.verse': 'John 3:16',
    'live.templates.preview.landscape': '{name} in 16:9',
    'live.templates.preview.portrait': '{name} in 9:16',
  },
  pl: {
    'live.templates.title': 'Szablony',
    'live.templates.addScene': 'Scena z szablonu …',
    'live.templates.saveScene': 'Scena jako szablon',
    'live.templates.saveShow': 'Kolekcja jako szablon',
    'live.templates.saveName': 'Nazwa szablonu',
    'live.templates.save': 'Zapisz',
    'live.templates.cancel': 'Anuluj',
    'live.templates.saved': 'Zapisano jako szablon „{name}”.',
    'live.templates.saveFailed': 'Szablon jest za duży dla pamięci tego okna.',
    'live.templates.gallery': 'Szablony scen',
    'live.templates.filter': 'Format',
    'live.templates.filter.all': 'Wszystkie',
    'live.templates.filter.landscape': '16:9',
    'live.templates.filter.portrait': '9:16',
    'live.templates.add': 'Dodaj „{name}”',
    'live.templates.added': 'Dodano scenę „{name}”.',
    'live.templates.full': 'Kolekcja scen jest pełna.',
    'live.templates.own': 'Własne szablony',
    'live.templates.ownNone': 'Brak własnych szablonów scen.',
    'live.templates.remove': 'Usuń szablon „{name}”',
    'live.templates.removeConfirm': 'Usunąć szablon „{name}”?',
    'live.templates.close': 'Zamknij',
    'live.templates.hint': 'Każdy szablon jest ułożony dla 16:9 i 9:16; na czerwono: to, co zasłaniają TikTok, Shorts i Reels.',
    'live.templates.preview.verse': 'J 3,16',
    'live.templates.preview.landscape': '{name} w 16:9',
    'live.templates.preview.portrait': '{name} w 9:16',
  },
});

type T = (key: string, vars?: Record<string, string | number>) => string;

const storage = (): Storage | null => (typeof localStorage === 'undefined' ? null : localStorage);

/** 16:9 and 9:16 frames the galleries sketch in. */
export const PREVIEW_FORMATS: readonly Pick<CanvasFormat, 'id' | 'base'>[] = [
  { id: 'landscape', base: { w: 1920, h: 1080 } },
  { id: 'portrait', base: { w: 1080, h: 1920 } },
];

/** A scratch show of the two preview formats with one camera. */
function previewShow(): LiveShow {
  return {
    schema: SHOW_SCHEMA,
    formats: PREVIEW_FORMATS.map((f) => ({ ...f, name: '', output: f.base, fps: 30, videoKbps: 6000, active: true })),
    sources: [{ id: 'camera', kind: 'camera', name: '', deviceId: '', mirror: true }],
    scenes: [],
    programSceneId: '',
  };
}

/** Every scene template as a scene of the scratch show (for the sketches). */
export function useTemplateScenes(): Map<string, { scene: Scene; sources: Source[] }> {
  const t = useT();
  return useMemo(() => {
    const out = new Map<string, { scene: Scene; sources: Source[] }>();
    let n = 0;
    for (const tpl of SCENE_TEMPLATES) {
      const added = addSceneTemplate(previewShow(), tpl, t, { makeId: () => `p${++n}` });
      if (added) out.set(tpl.id, { scene: added.show.scenes.at(-1)!, sources: added.show.sources });
    }
    return out;
  }, [t]);
}

/** Puts a new scene where the user works on it: cued in studio mode, on program while off air. */
function showNewScene(store: LiveStore, sceneId: string): void {
  const { show, phase } = store.getState();
  if (studioOf(show).on) selectScene(store, sceneId);
  else if (phase === 'off') takeScene(store, sceneId, { ...studioOf(show).transition, kind: 'cut' });
}

export function TemplatesPanel() {
  const t = useT();
  const store = useLiveStore();
  const show = useLive((s) => s.show);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState<'scene' | 'show' | null>(null);
  const [name, setName] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const [own, setOwnState] = useState<OwnTemplates>(() => loadOwn(storage()));

  const setOwn = (next: OwnTemplates): boolean => {
    if (!saveOwn(storage(), next)) {
      setNote(t('live.templates.saveFailed'));
      return false;
    }
    setOwnState(next);
    return true;
  };

  const startSave = (kind: 'scene' | 'show') => {
    setSaving(kind);
    setNote(null);
    setName(kind === 'scene' ? sceneLabel(editedScene(show), show, t) : (store.getState().showFile?.name ?? ''));
  };

  const save = () => {
    const label = name.trim();
    if (!saving || !label) return;
    const s = store.getState().show;
    const entry = saving === 'scene' ? ownSceneOf(s, editedScene(s).id, label) : ownShowOf(s, label);
    if (!entry) return;
    const next = saving === 'scene' ? withOwn(own, 'scenes', entry as OwnScene) : withOwn(own, 'shows', entry as ReturnType<typeof ownShowOf>);
    if (setOwn(next)) {
      setNote(t('live.templates.saved', { name: label }));
      setSaving(null);
    }
  };

  return (
    <section className="live-section live-templates" aria-labelledby="live-templates-title">
      <div className="live-row">
        <h2 id="live-templates-title">{t('live.templates.title')}</h2>
        <button type="button" className="live-primary-soft" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <LayoutTemplate size={14} aria-hidden />
          {t('live.templates.addScene')}
        </button>
      </div>
      <div className="live-row">
        <button type="button" aria-pressed={saving === 'scene'} onClick={() => startSave('scene')}>
          {t('live.templates.saveScene')}
        </button>
        <button type="button" aria-pressed={saving === 'show'} onClick={() => startSave('show')}>
          {t('live.templates.saveShow')}
        </button>
      </div>
      {saving ? (
        <form
          className="live-row"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <input aria-label={t('live.templates.saveName')} placeholder={t('live.templates.saveName')} value={name} maxLength={80} autoFocus onChange={(e) => setName(e.target.value)} />
          <button type="submit" disabled={!name.trim()}>
            {t('live.templates.save')}
          </button>
          <button type="button" onClick={() => setSaving(null)}>
            {t('live.templates.cancel')}
          </button>
        </form>
      ) : null}
      {note ? (
        <p className="live-note" role="status">
          {note}
        </p>
      ) : null}
      {open ? <SceneGallery own={own} setOwn={setOwn} onNote={setNote} onClose={() => setOpen(false)} /> : null}
    </section>
  );
}

function SceneGallery({ own, setOwn, onNote, onClose }: { own: OwnTemplates; setOwn: (o: OwnTemplates) => boolean; onNote: (n: string) => void; onClose: () => void }) {
  const t = useT();
  const store = useLiveStore();
  const destinations = useLive((s) => s.settings.config.destinations);
  const scenes = useTemplateScenes();
  const [filter, setFilter] = useState<'all' | Exclude<TemplateFormat, 'both'>>('all');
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

  const addWith = (make: (show: LiveShow) => { show: LiveShow; sceneId: string } | null, label: string) => {
    const made: { id: string | null } = { id: null };
    editScenes(store, (show) => {
      const r = make(show);
      if (!r) return show;
      made.id = r.sceneId;
      return r.show;
    });
    if (!made.id) return onNote(t('live.templates.full'));
    showNewScene(store, made.id);
    onNote(t('live.templates.added', { name: label }));
  };
  const addTemplate = (tpl: SceneTemplate) => addWith((show) => addSceneTemplate(show, tpl, t, { destinations }), t(`live.templates.scene.${tpl.id}`));
  const addOwn = (o: OwnScene) => addWith((show) => addOwnScene(show, o), o.name);

  const removeOwn = async (o: OwnScene) => {
    if (!(await confirmStep(t('live.templates.removeConfirm', { name: confirmPart(o.name) })))) return;
    setOwn(withoutOwn(own, 'scenes', o.id));
  };

  const shown = SCENE_TEMPLATES.filter((tpl) => filter === 'all' || tpl.best === 'both' || tpl.best === filter);
  return (
    <div ref={ref} className="live-templates-sheet" role="dialog" aria-label={t('live.templates.gallery')} tabIndex={-1}>
      <div className="live-templates-sheet-head">
        <h3>{t('live.templates.gallery')}</h3>
        <span className="live-segments" role="group" aria-label={t('live.templates.filter')}>
          {(['all', 'landscape', 'portrait'] as const).map((f) => (
            <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {t(`live.templates.filter.${f}`)}
            </button>
          ))}
        </span>
        <button type="button" aria-label={t('live.templates.close')} title={t('live.templates.close')} onClick={onClose}>
          <X size={15} />
        </button>
      </div>
      <div className="live-templates-sheet-body">
        <p className="live-templates-hint">{t('live.templates.hint')}</p>
        <ul className="live-templates-grid">
          {shown.map((tpl) => {
            const sketch = scenes.get(tpl.id);
            const label = t(`live.templates.scene.${tpl.id}`);
            return (
              <li key={tpl.id}>
                <button type="button" className="live-template-card" aria-label={t('live.templates.add', { name: label })} onClick={() => addTemplate(tpl)}>
                  {sketch ? <Sketches name={label} scene={sketch.scene} sources={sketch.sources} formats={PREVIEW_FORMATS} t={t} /> : null}
                  <span className="live-template-name">{label}</span>
                  <span className="live-template-desc">{t(`live.templates.scene.${tpl.id}.desc`)}</span>
                </button>
              </li>
            );
          })}
        </ul>
        <h4>{t('live.templates.own')}</h4>
        {own.scenes.length === 0 ? <p className="live-templates-hint">{t('live.templates.ownNone')}</p> : null}
        <ul className="live-templates-grid">
          {own.scenes.map((o) => (
            <li key={o.id} className="live-template-own">
              <button type="button" className="live-template-card" aria-label={t('live.templates.add', { name: o.name })} onClick={() => addOwn(o)}>
                <Sketches name={o.name} scene={o.scene} sources={o.sources} formats={o.formats} t={t} />
                <span className="live-template-name">{o.name}</span>
              </button>
              <button type="button" className="live-template-remove" aria-label={t('live.templates.remove', { name: o.name })} title={t('live.templates.remove', { name: o.name })} onClick={() => void removeOwn(o)}>
                <Trash2 size={13} />
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** The scene sketched in its first 16:9 and first 9:16 format. */
export function Sketches({ name, scene, sources, formats, t }: { name: string; scene: Scene; sources: readonly Source[]; formats: readonly Pick<CanvasFormat, 'id' | 'base'>[]; t: T }) {
  const wide = formats.find((f) => f.base.w > f.base.h);
  const tall = formats.find((f) => f.base.h > f.base.w);
  return (
    <span className="live-template-sketches">
      {wide ? <TemplatePreview scene={scene} sources={sources} format={wide} label={t('live.templates.preview.landscape', { name })} /> : null}
      {tall ? <TemplatePreview scene={scene} sources={sources} format={tall} label={t('live.templates.preview.portrait', { name })} /> : null}
    </span>
  );
}
