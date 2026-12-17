/**
 * Own topic paths (A7) in the topics panel: the list ("My topic paths", new, import), the path page
 * (title, introduction, stations with the user's commentary and question; reorder, edit, remove,
 * add; walk, share as `.szpath`, print/PDF outline, delete) and the "Add … to:" bar of the palette
 * action. Every change is one undoable action in Rust; references and own text only.
 */
import { useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, FileDown, FileUp, Footprints, Pencil, Plus, Printer, Share2, Trash2 } from 'lucide-react';
import { useT, type UiLang } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { useUi } from '../../app/ui';
import { errorText, useUserData } from '../../app/userData';
import { pdfOptions } from '../../app/docExport';
import { api, inTauri, topicPathsApi, userApi, type OwnTopicPath, type Station, type StationInput, type StationKind, type WorkInfo } from '../../ipc/api';
import { bookName } from '../../core/bibleref/books';
import { parseSpans } from '../preachinglog/passages';
import { dossiers } from '../slides/dossiers';
import { showTarget } from './follow';
import { kindKey, moved, outlineBlocks, stationTarget, targetLabel, type LabelContext } from './own';
import { pathById } from './topics';
import './ownTexts';

type Say = (text: string, error?: boolean) => void;

/** Works, note documents and verse lists for labels and opening (loaded once per panel). */
export function useLabelContext(): LabelContext {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [works, setWorks] = useState<WorkInfo[]>([]);
  useEffect(() => {
    if (!inTauri()) return;
    let alive = true;
    void api
      .listWorks()
      .then((w) => alive && setWorks(w))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  const docs = useUserData(() => (inTauri() ? userApi.listDocuments() : Promise.resolve([])), ['documents'], []);
  const cols = useUserData(() => (inTauri() ? userApi.listCollections() : Promise.resolve([])), ['collections'], []);
  return useMemo(
    () => ({
      lang,
      t,
      works,
      notes: new Map((docs.data ?? []).map((d) => [d.id, { title: d.title, kind: d.kind }])),
      lists: new Map((cols.data ?? []).map((c) => [c.id, c.name])),
    }),
    [lang, t, works, docs.data, cols.data],
  );
}

/** "My topic paths": new, import, the list. */
export function OwnList({ onOpen, say }: { onOpen: (id: number) => void; say: Say }) {
  const t = useT();
  const paths = useUserData(() => topicPathsApi.list(), ['topicpaths'], []);
  const create = () =>
    useUi.getState().openPrompt({
      title: t('topics.own.newPrompt'),
      onSubmit: (value) => {
        const title = value.trim().slice(0, 200);
        if (!title) return;
        topicPathsApi.create({ title }).then((p) => onOpen(p.id), (e: unknown) => say(errorText(e, t), true));
      },
    });
  const importFile = () =>
    topicPathsApi.importFile().then(
      (p) => {
        if (!p) return;
        say(t('topics.own.imported', { title: p.title }));
        onOpen(p.id);
      },
      (e: unknown) => say(errorText(e, t), true),
    );
  const list = paths.data ?? [];
  return (
    <section className="topic-own" aria-labelledby="topic-own-heading">
      <div className="topic-own-head">
        <h2 id="topic-own-heading" className="topic-own-heading">
          {t('topics.own.heading')}
        </h2>
        <button type="button" className="topic-btn topic-primary topic-own-new" onClick={create}>
          <Plus size={14} aria-hidden /> {t('topics.own.new')}
        </button>
        <button type="button" className="topic-btn topic-own-import" onClick={() => void importFile()}>
          <FileUp size={14} aria-hidden /> {t('topics.own.import')}
        </button>
      </div>
      {list.length === 0 && !paths.loading ? (
        <p className="muted small topic-own-empty">{t('topics.own.empty')}</p>
      ) : (
        <ul className="topic-list topic-own-list">
          {list.map((p) => (
            <li key={p.id} data-own={p.id}>
              <button type="button" onClick={() => onOpen(p.id)}>
                <span className="topic-list-title">{p.title}</span>
                {p.intro && <span className="topic-list-question">{p.intro.split('\n')[0]}</span>}
                <span className="muted small">{t('topics.stations', { n: p.stationCount })}</span>
                <ArrowRight size={15} className="topic-go" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="muted small topic-own-local">{t('topics.own.local')}</p>
    </section>
  );
}

const KINDS: StationKind[] = ['bible', 'dossier', 'entity', 'note', 'list', 'work'];

/** The form "Add station": Bible passage, dossier, entity, note or verse list (work passages come from the work's context menu). */
function AddStation({ pathId, ctx, say }: { pathId: number; ctx: LabelContext; say: Say }) {
  const t = useT();
  const lang = ctx.lang;
  const [kind, setKind] = useState<StationKind>('bible');
  const [value, setValue] = useState('');
  const [entityKind, setEntityKind] = useState<'word' | 'author' | 'book'>('word');
  const [error, setError] = useState<string | null>(null);
  const allDossiers = useMemo(() => dossiers(lang), [lang]);
  const authors = useMemo(() => [...new Set(ctx.works.map((w) => w.author).filter((a): a is string => !!a))].sort((a, b) => a.localeCompare(b, lang)), [ctx.works, lang]);

  const station = (): StationInput | string => {
    const v = value.trim();
    switch (kind) {
      case 'bible': {
        const span = parseSpans(v, lang)[0];
        return span ? { kind: 'bible', range: span } : t('topics.own.badPassage');
      }
      case 'entity':
        if (entityKind === 'word') return /^[GH][1-9]\d{0,4}$/i.test(v) ? { kind: 'entity', target: `word:${v.toUpperCase()}` } : t('topics.own.badEntity');
        return v ? { kind: 'entity', target: `${entityKind}:${v}` } : t('topics.own.choose');
      case 'note':
        return v ? { kind: 'note', target: v, title: ctx.notes.get(Number(v))?.title.slice(0, 200) ?? '' } : t('topics.own.choose');
      default:
        return v ? { kind, target: v } : t('topics.own.choose');
    }
  };
  const submit = () => {
    const s = station();
    if (typeof s === 'string') {
      setError(s);
      return;
    }
    setError(null);
    topicPathsApi.addStation(pathId, s).then(
      () => setValue(''),
      (e: unknown) => say(errorText(e, t), true),
    );
  };
  return (
    <form
      className="topic-form topic-add"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <h3 className="topic-form-title">{t('topics.own.addStation')}</h3>
      <label className="topic-field">
        <span>{t('topics.own.kindLabel')}</span>
        <select
          value={kind}
          onChange={(e) => {
            setKind(e.target.value as StationKind);
            setValue('');
            setError(null);
          }}
        >
          {KINDS.map((k) => (
            <option key={k} value={k}>
              {t(kindKey(k))}
            </option>
          ))}
        </select>
      </label>
      {kind === 'bible' && (
        <label className="topic-field">
          <span>{t('topics.own.passage')}</span>
          <input value={value} onChange={(e) => setValue(e.target.value)} />
        </label>
      )}
      {kind === 'dossier' && (
        <select aria-label={t('topics.own.kind.dossier')} value={value} onChange={(e) => setValue(e.target.value)}>
          <option value="">{t('topics.own.choose')}</option>
          {allDossiers.map((d) => (
            <option key={d.id} value={d.id}>
              {d.label} – {d.title}
            </option>
          ))}
        </select>
      )}
      {kind === 'entity' && (
        <div className="topic-row">
          <select aria-label={t('topics.own.kind.entity')} value={entityKind} onChange={(e) => (setEntityKind(e.target.value as 'word' | 'author' | 'book'), setValue(''))}>
            {(['word', 'author', 'book'] as const).map((k) => (
              <option key={k} value={k}>
                {t(`topics.own.entity.${k}`)}
              </option>
            ))}
          </select>
          {entityKind === 'word' && <input aria-label={t('topics.own.entity.word')} value={value} onChange={(e) => setValue(e.target.value)} placeholder="G3056" />}
          {entityKind === 'author' && (
            <select aria-label={t('topics.own.entity.author')} value={value} onChange={(e) => setValue(e.target.value)}>
              <option value="">{t('topics.own.choose')}</option>
              {authors.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
          )}
          {entityKind === 'book' && (
            <select aria-label={t('topics.own.entity.book')} value={value} onChange={(e) => setValue(e.target.value)}>
              <option value="">{t('topics.own.choose')}</option>
              {Array.from({ length: 66 }, (_, i) => i + 1).map((b) => (
                <option key={b} value={String(b)}>
                  {bookName(b, lang)}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
      {(kind === 'note' || kind === 'list') && (
        <select aria-label={t(kindKey(kind))} value={value} onChange={(e) => setValue(e.target.value)}>
          <option value="">{t('topics.own.choose')}</option>
          {[...(kind === 'note' ? [...ctx.notes].map(([id, d]) => [id, d.title] as const) : [...ctx.lists])].map(([id, name]) => (
            <option key={id} value={String(id)}>
              {name}
            </option>
          ))}
        </select>
      )}
      {kind === 'work' ? (
        <p className="muted small">{t('topics.own.workHint')}</p>
      ) : (
        <button type="submit" className="topic-btn topic-primary">
          <Plus size={14} aria-hidden /> {t('topics.own.add')}
        </button>
      )}
      {error && (
        <p className="topic-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

/** One station: what it points to, the user's text; move, edit, remove. */
function StationRow({ station, index, count, ctx, onMove, say }: { station: Station; index: number; count: number; ctx: LabelContext; onMove: (delta: -1 | 1) => void; say: Say }) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(station.title);
  const [comment, setComment] = useState(station.comment);
  const [question, setQuestion] = useState(station.question);
  const target = stationTarget(station);
  const label = target ? targetLabel(target, ctx) : t('topics.own.notHere');
  const save = () =>
    topicPathsApi.updateStation(station.id, { title, comment, question }).then(
      () => setEditing(false),
      (e: unknown) => say(errorText(e, t), true),
    );
  return (
    <li className="topic-station topic-own-station" data-station={station.id} data-kind={station.kind}>
      <span className="topic-station-no" aria-label={t('topics.station', { n: index + 1 })}>
        {index + 1}
      </span>
      <div className="topic-station-body">
        {station.title && <h3 className="topic-walk-station-title">{station.title}</h3>}
        <div className="topic-refs">
          <span className="muted small">{t(kindKey(station.kind))}</span>
          <button type="button" className="plan-ref topic-target" disabled={!target} onClick={() => target && showTarget(target, ctx)}>
            {label}
          </button>
        </div>
        {editing ? (
          <form
            className="topic-form"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <label className="topic-field">
              <span>{t('topics.own.stationTitle')}</span>
              <input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
            </label>
            <label className="topic-field">
              <span>{t('topics.own.comment')}</span>
              <textarea value={comment} maxLength={4000} rows={4} onChange={(e) => setComment(e.target.value)} />
            </label>
            <label className="topic-field">
              <span>{t('topics.own.question')}</span>
              <textarea value={question} maxLength={1000} rows={2} onChange={(e) => setQuestion(e.target.value)} />
            </label>
            <div className="topic-row">
              <button type="submit" className="topic-btn topic-primary">
                {t('topics.own.save')}
              </button>
              <button type="button" className="topic-btn" onClick={() => setEditing(false)}>
                {t('topics.own.cancel')}
              </button>
            </div>
          </form>
        ) : (
          <>
            {station.comment && <p className="topic-why">{station.comment}</p>}
            {station.question && (
              <p className="topic-question-box">
                <span className="topic-question-label">{t('topics.own.question')}</span> {station.question}
              </p>
            )}
          </>
        )}
      </div>
      <div className="topic-station-tools">
        <button type="button" className="icon-btn" aria-label={t('topics.own.up')} title={t('topics.own.up')} disabled={index === 0} onClick={() => onMove(-1)}>
          <ArrowUp size={14} />
        </button>
        <button type="button" className="icon-btn" aria-label={t('topics.own.down')} title={t('topics.own.down')} disabled={index === count - 1} onClick={() => onMove(1)}>
          <ArrowDown size={14} />
        </button>
        <button
          type="button"
          className="icon-btn topic-edit-station"
          aria-label={t('topics.own.editStation')}
          title={t('topics.own.editStation')}
          onClick={() => {
            setTitle(station.title);
            setComment(station.comment);
            setQuestion(station.question);
            setEditing(true);
          }}
        >
          <Pencil size={14} />
        </button>
        <button
          type="button"
          className="icon-btn topic-remove-station"
          aria-label={t('topics.own.remove')}
          title={t('topics.own.remove')}
          onClick={() => topicPathsApi.deleteStation(station.id).catch((e: unknown) => say(errorText(e, t), true))}
        >
          <Trash2 size={14} />
        </button>
      </div>
    </li>
  );
}

function fileTitle(title: string): string {
  return `${title.replace(/[^\p{L}\p{N} -]/gu, '_').slice(0, 80)}.pdf`;
}

/** The page of an own path. */
export function OwnPathView({ id, ctx, onBack, onWalk, say }: { id: number; ctx: LabelContext; onBack: () => void; onWalk: () => void; say: Say }) {
  const t = useT();
  const res = useUserData(() => topicPathsApi.get(id), ['topicpaths', 'documents', 'collections'], [id]);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState('');
  const [intro, setIntro] = useState('');
  const [confirm, setConfirm] = useState(false);
  const path = res.data;
  if (!path) return res.error ? <p className="topic-error">{errorText(res.error, t)}</p> : null;
  const fail = (e: unknown) => say(errorText(e, t), true);
  const ids = path.stations.map((s) => s.id);
  const origin = path.origin ? pathById(path.origin) : undefined;
  const pdfData = (p: OwnTopicPath) => ({ title: p.title, passages: [], versions: [], blocks: outlineBlocks(p, ctx) });
  const print = () => api.pdfOpen('document', pdfData(path), pdfOptions(ctx.lang as UiLang)).catch(fail);
  const savePdf = async () => {
    try {
      const target = await api.pickSaveTarget('pdf', fileTitle(path.title));
      if (!target) return;
      const saved = await api.pdfSave('document', pdfData(path), pdfOptions(ctx.lang as UiLang), target.ticket);
      say(t('topics.own.exported', { path: saved.path }));
    } catch (e) {
      fail(e);
    }
  };
  return (
    <article className="topic-path topic-own-path" data-own={path.id}>
      <button type="button" className="topic-link" onClick={onBack}>
        <ArrowLeft size={14} /> {t('topics.back')}
      </button>
      {editing ? (
        <form
          className="topic-form topic-own-edit"
          onSubmit={(e) => {
            e.preventDefault();
            topicPathsApi.update(path.id, title, intro).then(() => setEditing(false), fail);
          }}
        >
          <label className="topic-field">
            <span>{t('topics.own.title')}</span>
            <input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label className="topic-field">
            <span>{t('topics.own.intro')}</span>
            <textarea value={intro} maxLength={4000} rows={4} onChange={(e) => setIntro(e.target.value)} />
          </label>
          <div className="topic-row">
            <button type="submit" className="topic-btn topic-primary">
              {t('topics.own.save')}
            </button>
            <button type="button" className="topic-btn" onClick={() => setEditing(false)}>
              {t('topics.own.cancel')}
            </button>
          </div>
        </form>
      ) : (
        <>
          <h2 className="topic-title">{path.title}</h2>
          {origin && <p className="muted small">{t('topics.own.from', { title: origin.title[ctx.lang] })}</p>}
          {path.intro && <p className="topic-intro topic-own-intro">{path.intro}</p>}
        </>
      )}
      <div className="topic-toolbar">
        <button type="button" className="topic-btn topic-primary topic-walk-start" disabled={path.stations.length === 0} onClick={onWalk}>
          <Footprints size={14} aria-hidden /> {t('topics.own.walk')}
        </button>
        <button
          type="button"
          className="topic-btn topic-own-edit-btn"
          onClick={() => {
            setTitle(path.title);
            setIntro(path.intro);
            setEditing(true);
          }}
        >
          <Pencil size={14} aria-hidden /> {t('topics.own.edit')}
        </button>
        <button
          type="button"
          className="topic-btn topic-own-export"
          onClick={() => topicPathsApi.exportFile(path.id).then((p) => p && say(t('topics.own.exported', { path: p })), fail)}
        >
          <Share2 size={14} aria-hidden /> {t('topics.own.export')}
        </button>
        <button type="button" className="topic-btn" onClick={() => void print()}>
          <Printer size={14} aria-hidden /> {t('topics.own.print')}
        </button>
        <button type="button" className="topic-btn" onClick={() => void savePdf()}>
          <FileDown size={14} aria-hidden /> {t('topics.own.pdf')}
        </button>
        <button type="button" className="topic-btn topic-own-delete" onClick={() => setConfirm(true)}>
          <Trash2 size={14} aria-hidden /> {t('topics.own.delete')}
        </button>
      </div>
      {confirm && (
        <div className="topic-confirm" role="alertdialog" aria-label={t('topics.own.delete')}>
          <span>{t('topics.own.confirmDelete', { title: path.title })}</span>
          <button type="button" className="topic-btn topic-danger" onClick={() => topicPathsApi.delete(path.id).then(onBack, fail)}>
            {t('topics.own.delete')}
          </button>
          <button type="button" className="topic-btn" onClick={() => setConfirm(false)}>
            {t('topics.own.cancel')}
          </button>
        </div>
      )}
      {path.stations.length === 0 ? (
        <p className="muted small">{t('topics.own.noStations')}</p>
      ) : (
        <ol className="topic-stations">
          {path.stations.map((s, i) => (
            <StationRow key={s.id} station={s} index={i} count={path.stations.length} ctx={ctx} say={say} onMove={(d) => topicPathsApi.reorder(path.id, moved(ids, i, d)).catch(fail)} />
          ))}
        </ol>
      )}
      <AddStation pathId={path.id} ctx={ctx} say={say} />
    </article>
  );
}

/** "Add … to:" bar of the palette action: pick an own path or create one. */
export function PendingAdd({ station, ctx, onDone, say }: { station: StationInput; ctx: LabelContext; onDone: (pathId: number | null) => void; say: Say }) {
  const t = useT();
  const paths = useUserData(() => topicPathsApi.list(), ['topicpaths'], []);
  const [choice, setChoice] = useState<string>('');
  const target = stationTarget({ kind: station.kind, range: station.range ?? null, work: station.work ?? null, target: station.target ?? '' });
  const label = target ? targetLabel(target, ctx) : t(kindKey(station.kind));
  const withTitle: StationInput = station.kind === 'note' && !station.title ? { ...station, title: label.slice(0, 200) } : station;
  const fail = (e: unknown) => say(errorText(e, t), true);
  const add = () => {
    if (choice === 'new') {
      useUi.getState().openPrompt({
        title: t('topics.own.newPrompt'),
        onSubmit: (value) => {
          const title = value.trim().slice(0, 200);
          if (title) topicPathsApi.create({ title, stations: [withTitle] }).then((p) => onDone(p.id), fail);
        },
      });
      return;
    }
    const id = Number(choice);
    if (!id) return;
    topicPathsApi.addStation(id, withTitle).then((p) => {
      say(t('topics.ctx.added', { ref: label, title: p.title }));
      onDone(p.id);
    }, fail);
  };
  return (
    <div className="topic-pending" role="group" aria-label={t('topics.action.addHere')}>
      <span>{t('topics.pending', { label })}</span>
      <select aria-label={t('topics.own.heading')} value={choice} onChange={(e) => setChoice(e.target.value)}>
        <option value="">{t('topics.own.choose')}</option>
        {(paths.data ?? []).map((p) => (
          <option key={p.id} value={String(p.id)}>
            {p.title}
          </option>
        ))}
        <option value="new">{t('topics.ctx.newPath')}</option>
      </select>
      <button type="button" className="topic-btn topic-primary" disabled={!choice} onClick={add}>
        {t('topics.own.add')}
      </button>
      <button type="button" className="topic-btn" onClick={() => onDone(null)}>
        {t('topics.own.cancel')}
      </button>
    </div>
  );
}
