/**
 * Bible quiz panel (FEATURES N25/A9): the list of quizzes, the builder (questions of six kinds,
 * drafts generated from a passage or a verse list in a free edition), the presenter (countdown,
 * reveal with the verse, score board of the teams, keyboard; full screen on a second screen through
 * the slides' presentation window, and the Live Studio's lower third) and the printable quiz sheet
 * and answer key.
 *
 * Params: `quizId` (+ `nav`) opens that quiz in the builder.
 *
 * The builder saves on "Save" only (no autosave, owner decision 2026-12-17): with unsaved changes,
 * quitting, closing the window or the panel and going back to the list ask first (`app/unsaved.ts`).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useT, type UiLang } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { errorText, useUserData } from '../../app/userData';
import { FIND_ROOT } from '../../app/find/registry';
import { confirmDiscard, registerUnsaved } from '../../app/unsaved';
import {
  api,
  QUIZ_GEN_KINDS,
  QUIZ_KINDS,
  QUIZ_LIMITS,
  quizApi,
  userApi,
  type Quiz,
  type QuizBody,
  type QuizGenKind,
  type QuizKind,
  type QuizQuestion,
  type VersionInfo,
} from '../../ipc/api';
import { pdfOptions } from '../../app/docExport';
import { PanelHeader } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { passageLabel } from '../preachinglog/chapters';
import { addOption, cleanBody, cleanTeams, emptyBody, freshId, letter, move, newQuestion, questionProblem, removeOption, withKind } from './model';
import { genRequest, mergeDrafts, rangesOf, rangesOfAnchors } from './generator';
import { Presenter } from './Presenter';
import { quizPdfData, type PrintKind } from './print';
import { initQuizSession, useQuizSession } from './session';
import './texts';
import './quiz.css';

type Say = (text: string, error?: boolean) => void;

/** Editions a quiz can quote and generate from: the full free Bibles (no modules, no Septuagint). */
export function quizEditions(all: readonly VersionInfo[]): VersionInfo[] {
  return all.filter((v) => !v.module && !v.protected && !v.code.startsWith('M_') && !v.code.startsWith('U_'));
}

export function QuizPanel(props: PanelProps) {
  const t = useT();
  const paramId = typeof props.params.quizId === 'number' ? props.params.quizId : null;
  const nav = props.params.nav as number | undefined;
  const [id, setIdState] = useState<number | null>(paramId);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  useEffect(() => setIdState(paramId), [paramId, nav]);
  useEffect(() => initQuizSession(), []);
  const setId = (quizId: number | null) => {
    setIdState(quizId);
    setMessage(null);
    props.api.updateParameters({ ...props.params, quizId });
  };
  const say: Say = (text, error = false) => setMessage({ text, error });
  const lang = useSettings((s) => s.uiLang);
  const version = useSettings((s) => s.defaultVersion);

  const create = () =>
    quizApi.create({ title: t('quiz.newTitle'), body: emptyBody(lang, '') }).then(
      (q) => setId(q.id),
      (e: unknown) => say(errorText(e, t), true),
    );

  return (
    <div className="panel quiz-panel">
      <PanelHeader props={props}>
        <span className="panel-title">{t('panel.quiz')}</span>
        {id == null && (
          <button type="button" className="quiz-primary quiz-new" onClick={create}>
            {t('quiz.new')}
          </button>
        )}
      </PanelHeader>
      <div className="quiz-body" {...FIND_ROOT}>
        {message && (
          <p className={message.error ? 'quiz-status quiz-error' : 'quiz-status'} role={message.error ? 'alert' : 'status'}>
            {message.text}
          </p>
        )}
        {id == null ? (
          <QuizList onOpen={setId} say={say} />
        ) : (
          <QuizEditor key={id} id={id} panelId={props.api.id} lang={lang} defaultVersion={version} onBack={() => setId(null)} say={say} />
        )}
      </div>
    </div>
  );
}

function QuizList({ onOpen, say }: { onOpen: (id: number) => void; say: Say }) {
  const t = useT();
  const res = useUserData(() => quizApi.list(), ['quizzes'], []);
  const [confirm, setConfirm] = useState<number | null>(null);
  const list = res.data ?? [];
  return (
    <>
      <p className="quiz-muted">{t('quiz.intro')}</p>
      {res.error != null && <p className="quiz-error">{errorText(res.error, t)}</p>}
      {res.data && list.length === 0 && <p className="quiz-muted">{t('quiz.empty')}</p>}
      <ul className="quiz-list">
        {list.map((q) => (
          <li key={q.id} data-quiz={q.id}>
            <button type="button" className="quiz-link" onClick={() => onOpen(q.id)}>
              {q.title}
            </button>
            <span className="quiz-muted">{t('quiz.questions', { n: q.questions })}</span>
            {confirm === q.id ? (
              <span className="quiz-confirm">
                {t('quiz.deleteConfirm', { title: q.title })}
                <button type="button" className="quiz-danger" onClick={() => quizApi.delete(q.id).then(() => setConfirm(null), (e: unknown) => say(errorText(e, t), true))}>
                  {t('quiz.delete')}
                </button>
                <button type="button" onClick={() => setConfirm(null)}>
                  {t('quiz.cancel')}
                </button>
              </span>
            ) : (
              <button type="button" className="quiz-delete" onClick={() => setConfirm(q.id)}>
                {t('quiz.delete')}
              </button>
            )}
          </li>
        ))}
      </ul>
      <p className="quiz-muted">{t('quiz.local')}</p>
    </>
  );
}

interface EditorProps {
  id: number;
  /** The dockview panel: closing it with unsaved changes asks first. */
  panelId?: string;
  lang: UiLang;
  defaultVersion: string;
  onBack: () => void;
  say: Say;
}

function QuizEditor({ id, panelId, lang, defaultVersion, onBack, say }: EditorProps) {
  const t = useT();
  const res = useUserData(() => quizApi.get(id), ['quizzes'], [id]);
  const versions = useUserData(() => api.listVersions(), [], []);
  const editions = useMemo(() => quizEditions(versions.data ?? []), [versions.data]);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState<QuizBody | null>(null);
  const [teamsText, setTeamsText] = useState('');
  const [dirty, setDirty] = useState(false);
  const session = useQuizSession();
  const quiz = res.data;

  // Unsaved changes are announced to quit, window close and panel close (no autosave).
  const unsaved = useRef<{ dirty: boolean; title: string }>({ dirty: false, title: '' });
  unsaved.current = { dirty, title: title || quiz?.title || '' };
  useEffect(
    () => registerUnsaved(() => (unsaved.current.dirty ? { title: t('quiz.unsavedItem', { title: unsaved.current.title }), panelId } : null)),
    [panelId, t],
  );
  const back = () => {
    if (!dirty) return onBack();
    void confirmDiscard([{ title: t('quiz.unsavedItem', { title }) }], 'leave').then((ok) => ok && onBack());
  };

  // Stored state comes in (first load, undo, another window) while nothing is being edited.
  useEffect(() => {
    if (!quiz || dirty) return;
    setTitle(quiz.title);
    setBody(quiz.body);
    setTeamsText(quiz.body.teams.join('\n'));
  }, [quiz, dirty]);

  if (!quiz || !body) return res.error ? <p className="quiz-error">{errorText(res.error, t)}</p> : null;
  const fail = (e: unknown) => say(errorText(e, t), true);
  const edit = (patch: Partial<QuizBody>) => {
    setBody((b) => (b ? { ...b, ...patch } : b));
    setDirty(true);
  };
  const editQuestion = (i: number, q: QuizQuestion) => edit({ questions: body.questions.map((x, j) => (j === i ? q : x)) });
  const current = (): { title: string; body: QuizBody } => ({ title, body: cleanBody({ ...body, teams: cleanTeams(teamsText.split('\n')) }) });

  const problem = (b: QuizBody): string | null => {
    for (const [i, q] of b.questions.entries()) {
      const p = questionProblem(q);
      if (p) return t('quiz.problem', { n: i + 1, problem: t(`quiz.problem.${p}`) });
    }
    return null;
  };
  const save = async (next = current()): Promise<Quiz | null> => {
    const p = problem(next.body);
    if (p) {
      say(p, true);
      return null;
    }
    try {
      const saved = await quizApi.update(id, next);
      setDirty(false);
      setTitle(saved.title);
      setBody(saved.body);
      setTeamsText(saved.body.teams.join('\n'));
      if (useQuizSession.getState().quiz?.id === id) useQuizSession.getState().setQuiz(saved);
      return saved;
    } catch (e) {
      fail(e);
      return null;
    }
  };

  const presenting = session.quiz?.id === id && session.state != null;
  if (presenting) return <Presenter onClose={() => useQuizSession.getState().close()} say={say} />;

  const present = async () => {
    const saved = dirty ? await save() : quiz;
    if (saved) useQuizSession.getState().open(saved);
  };
  const print = async (kind: PrintKind, toFile: boolean) => {
    const saved = dirty ? await save() : quiz;
    if (!saved) return;
    const data = quizPdfData(saved, kind, lang);
    try {
      if (!toFile) {
        await api.pdfOpen('document', data, pdfOptions(lang));
        return;
      }
      const target = await api.pickSaveTarget('pdf', `${(data.title ?? 'Quiz').replace(/[^\p{L}\p{N} -]/gu, '_').slice(0, 80).trim() || 'Quiz'}.pdf`);
      if (!target) return;
      const done = await api.pdfSave('document', data, pdfOptions(lang), target.ticket);
      say(t('quiz.print.exported', { path: done.path }));
    } catch (e) {
      fail(e);
    }
  };

  return (
    <div className="quiz-editor" data-quiz-id={id}>
      <div className="quiz-row">
        <button type="button" className="quiz-link" onClick={back}>
          ← {t('quiz.back')}
        </button>
        <span className="quiz-spacer" />
        {dirty && <span className="quiz-muted quiz-dirty">{t('quiz.unsaved')}</span>}
        <button type="button" className="quiz-primary quiz-save" disabled={!dirty} onClick={() => void save()}>
          {t('quiz.save')}
        </button>
        <button type="button" className="quiz-present" disabled={body.questions.length === 0} onClick={() => void present()}>
          {t('quiz.present')}
        </button>
      </div>
      <div className="quiz-row">
        <label className="quiz-field quiz-grow">
          <span>{t('quiz.title')}</span>
          <input
            className="quiz-title-input"
            value={title}
            maxLength={QUIZ_LIMITS.title}
            onChange={(e) => {
              setTitle(e.target.value);
              setDirty(true);
            }}
          />
        </label>
        <label className="quiz-field">
          <span>{t('quiz.edition')}</span>
          <select className="quiz-edition" value={body.version} onChange={(e) => edit({ version: e.target.value })}>
            <option value="">{t('quiz.noEdition')}</option>
            {editions.map((v) => (
              <option key={v.code} value={v.code}>
                {v.title}
              </option>
            ))}
            {body.version && !editions.some((v) => v.code === body.version) && <option value={body.version}>{body.version}</option>}
          </select>
        </label>
        <label className="quiz-field quiz-narrow">
          <span>{t('quiz.seconds')}</span>
          <input className="quiz-seconds" type="number" min={0} max={QUIZ_LIMITS.maxSeconds} value={body.seconds} onChange={(e) => edit({ seconds: Number(e.target.value) || 0 })} />
        </label>
      </div>
      <label className="quiz-field">
        <span>{t('quiz.teams')}</span>
        <textarea
          className="quiz-teams"
          rows={2}
          value={teamsText}
          onChange={(e) => {
            setTeamsText(e.target.value);
            setDirty(true);
          }}
        />
      </label>

      <Generator
        quizVersion={body.version}
        hasQuestions={body.questions.length > 0}
        editions={editions}
        defaultVersion={defaultVersion}
        lang={lang}
        say={say}
        onDrafts={(drafts, version) => {
          const merged = mergeDrafts(current().body, drafts, version);
          if (merged.added === 0) return say(t('quiz.gen.nothing'), true);
          void save({ title, body: merged.body }).then((saved) => saved && say(t('quiz.gen.added', { n: merged.added })));
        }}
      />

      <ol className="quiz-questions">
        {body.questions.map((q, i) => (
          <QuestionEditor
            key={q.id}
            q={q}
            index={i}
            count={body.questions.length}
            hasEdition={body.version !== ''}
            lang={(body.lang || lang) as UiLang}
            onChange={(next) => editQuestion(i, next)}
            onMove={(delta) => edit({ questions: move(body.questions, i, delta) })}
            onRemove={() => edit({ questions: body.questions.filter((_, j) => j !== i) })}
          />
        ))}
      </ol>
      <div className="quiz-row">
        <AddQuestion
          disabled={body.questions.length >= QUIZ_LIMITS.questions}
          onAdd={(kind) => edit({ questions: [...body.questions, newQuestion(kind, freshId(body.questions.map((q) => q.id)))] })}
        />
      </div>
      <div className="quiz-row quiz-print">
        <button type="button" className="quiz-print-sheet" disabled={body.questions.length === 0} onClick={() => void print('sheet', false)}>
          {t('quiz.print.sheet')}
        </button>
        <button type="button" className="quiz-print-key" disabled={body.questions.length === 0} onClick={() => void print('key', false)}>
          {t('quiz.print.key')}
        </button>
        <button type="button" disabled={body.questions.length === 0} onClick={() => void print('sheet', true)}>
          {t('quiz.print.saveSheet')}
        </button>
        <button type="button" disabled={body.questions.length === 0} onClick={() => void print('key', true)}>
          {t('quiz.print.saveKey')}
        </button>
      </div>
    </div>
  );
}

function AddQuestion({ disabled, onAdd }: { disabled: boolean; onAdd: (kind: QuizKind) => void }) {
  const t = useT();
  const [kind, setKind] = useState<QuizKind>('choice');
  return (
    <span className="quiz-add">
      <select aria-label={t('quiz.kindLabel')} value={kind} onChange={(e) => setKind(e.target.value as QuizKind)}>
        {QUIZ_KINDS.map((k) => (
          <option key={k} value={k}>
            {t(`quiz.kind.${k}`)}
          </option>
        ))}
      </select>
      <button type="button" className="quiz-add-question" disabled={disabled} onClick={() => onAdd(kind)}>
        {t('quiz.add')}
      </button>
    </span>
  );
}

interface QuestionProps {
  q: QuizQuestion;
  index: number;
  count: number;
  hasEdition: boolean;
  lang: UiLang;
  onChange: (q: QuizQuestion) => void;
  onMove: (delta: number) => void;
  onRemove: () => void;
}

function QuestionEditor({ q, index, count, hasEdition, lang, onChange, onMove, onRemove }: QuestionProps) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [refText, setRefText] = useState(q.range ? passageLabel(q.range, lang) : '');
  const [refError, setRefError] = useState(false);
  const problem = questionProblem(q);
  const labels = q.kind === 'trueFalse' ? [t('quiz.true'), t('quiz.false')] : q.options;
  const setRef = () => {
    if (!refText.trim()) {
      setRefError(false);
      return onChange({ ...q, range: null });
    }
    const r = rangesOf(refText, uiLang)[0];
    setRefError(!r);
    if (r) onChange({ ...q, range: r });
  };
  return (
    <li className="quiz-question" data-question={q.id} data-kind={q.kind}>
      <div className="quiz-row">
        <strong>{index + 1}.</strong>
        <select aria-label={t('quiz.kindLabel')} value={q.kind} onChange={(e) => onChange(withKind(q, e.target.value as QuizKind))}>
          {QUIZ_KINDS.map((k) => (
            <option key={k} value={k}>
              {t(`quiz.kind.${k}`)}
            </option>
          ))}
        </select>
        <label className="quiz-inline">
          {t('quiz.points')}
          <input type="number" className="quiz-points" min={1} max={QUIZ_LIMITS.points} value={q.points} onChange={(e) => onChange({ ...q, points: Number(e.target.value) || 1 })} />
        </label>
        <span className="quiz-spacer" />
        <button type="button" aria-label={t('quiz.moveUp')} title={t('quiz.moveUp')} disabled={index === 0} onClick={() => onMove(-1)}>
          ↑
        </button>
        <button type="button" aria-label={t('quiz.moveDown')} title={t('quiz.moveDown')} disabled={index === count - 1} onClick={() => onMove(1)}>
          ↓
        </button>
        <button type="button" className="quiz-remove" aria-label={t('quiz.remove')} title={t('quiz.remove')} onClick={onRemove}>
          ×
        </button>
      </div>
      <label className="quiz-field">
        <span>{t('quiz.prompt')}</span>
        <textarea className="quiz-prompt" rows={2} maxLength={QUIZ_LIMITS.prompt} value={q.prompt} onChange={(e) => onChange({ ...q, prompt: e.target.value })} />
      </label>
      <div className="quiz-options" role="radiogroup" aria-label={t('quiz.right')}>
        {labels.map((o, j) => (
          <div key={j} className="quiz-option">
            <label className="quiz-inline">
              <input type="radio" name={`right-${q.id}`} checked={q.answer === j} onChange={() => onChange({ ...q, answer: j })} />
              {q.kind === 'trueFalse' ? o : letter(j)}
            </label>
            {q.kind !== 'trueFalse' && (
              <>
                <input
                  className="quiz-option-input"
                  aria-label={t('quiz.option', { letter: letter(j) })}
                  value={o}
                  maxLength={QUIZ_LIMITS.option}
                  onChange={(e) => onChange({ ...q, options: q.options.map((x, k) => (k === j ? e.target.value : x)) })}
                />
                <button
                  type="button"
                  aria-label={t('quiz.removeOption', { letter: letter(j) })}
                  title={t('quiz.removeOption', { letter: letter(j) })}
                  disabled={q.options.length <= QUIZ_LIMITS.minOptions}
                  onClick={() => onChange(removeOption(q, j))}
                >
                  ×
                </button>
              </>
            )}
          </div>
        ))}
        {q.kind !== 'trueFalse' && (
          <button type="button" className="quiz-add-option" disabled={q.options.length >= QUIZ_LIMITS.maxOptions} onClick={() => onChange(addOption(q))}>
            {t('quiz.addOption')}
          </button>
        )}
      </div>
      <div className="quiz-row">
        <label className="quiz-field quiz-grow">
          <span>{t('quiz.passage')}</span>
          <input className="quiz-ref" value={refText} onChange={(e) => setRefText(e.target.value)} onBlur={setRef} />
        </label>
      </div>
      {refError && <p className="quiz-error">{t('quiz.badPassage')}</p>}
      <label className="quiz-field">
        <span>{t('quiz.verse')}</span>
        <textarea className="quiz-verse" rows={2} disabled={!hasEdition} maxLength={QUIZ_LIMITS.verse} value={q.verse} onChange={(e) => onChange({ ...q, verse: e.target.value })} />
      </label>
      {!hasEdition && q.verse && <p className="quiz-muted">{t('quiz.verseNeedsEdition')}</p>}
      <label className="quiz-field">
        <span>{t('quiz.note')}</span>
        <input className="quiz-note" value={q.note} maxLength={QUIZ_LIMITS.note} onChange={(e) => onChange({ ...q, note: e.target.value })} />
      </label>
      {problem && <p className="quiz-muted quiz-problem">{t(`quiz.problem.${problem}`)}</p>}
    </li>
  );
}

interface GeneratorProps {
  quizVersion: string;
  hasQuestions: boolean;
  editions: readonly VersionInfo[];
  defaultVersion: string;
  lang: UiLang;
  say: Say;
  onDrafts: (drafts: QuizQuestion[], version: string) => void;
}

function Generator({ quizVersion, hasQuestions, editions, defaultVersion, lang, say, onDrafts }: GeneratorProps) {
  const t = useT();
  const [passage, setPassage] = useState('');
  const [listId, setListId] = useState<number | null>(null);
  const [count, setCount] = useState(10);
  const [kinds, setKinds] = useState<QuizGenKind[]>([...QUIZ_GEN_KINDS]);
  const [busy, setBusy] = useState(false);
  const lists = useUserData(() => userApi.listCollections(), ['collections'], []);
  const fallback = editions.some((e) => e.code === defaultVersion) ? defaultVersion : (editions[0]?.code ?? '');
  const [version, setVersion] = useState('');
  const chosen = quizVersion || version || fallback;

  const run = async () => {
    setBusy(true);
    try {
      const ranges = listId != null ? rangesOfAnchors((await userApi.collectionItems(listId)).map((i) => i.anchor)) : rangesOf(passage, lang);
      const r = genRequest({ ranges, version: chosen, kinds, count, lang, seed: Date.now(), quizVersion, hasQuestions });
      if ('problem' in r) return say(t(`quiz.gen.problem.${r.problem}`, { code: quizVersion }), true);
      const drafts = await quizApi.generate(r.request);
      if (drafts.length === 0) return say(t('quiz.gen.nothing'), true);
      onDrafts(drafts, r.request.version);
    } catch (e) {
      say(errorText(e, t), true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="quiz-generator"
      onSubmit={(e) => {
        e.preventDefault();
        void run();
      }}
    >
      <h3>{t('quiz.gen.title')}</h3>
      <div className="quiz-row">
        <input className="quiz-gen-passage quiz-grow" value={passage} placeholder={t('quiz.gen.passage')} aria-label={t('quiz.gen.passage')} onChange={(e) => setPassage(e.target.value)} />
        <label className="quiz-inline">
          {t('quiz.gen.list')}
          <select className="quiz-gen-list" value={listId ?? ''} onChange={(e) => setListId(e.target.value ? Number(e.target.value) : null)}>
            <option value="">{t('quiz.gen.noList')}</option>
            {(lists.data ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="quiz-row">
        {!quizVersion && (
          <select className="quiz-gen-edition" aria-label={t('quiz.edition')} value={chosen} onChange={(e) => setVersion(e.target.value)}>
            {editions.map((v) => (
              <option key={v.code} value={v.code}>
                {v.title}
              </option>
            ))}
          </select>
        )}
        <label className="quiz-inline">
          {t('quiz.gen.count')}
          <input type="number" className="quiz-gen-count" min={1} max={QUIZ_LIMITS.genCount} value={count} onChange={(e) => setCount(Number(e.target.value) || 1)} />
        </label>
        <fieldset className="quiz-gen-kinds">
          <legend>{t('quiz.gen.kinds')}</legend>
          {QUIZ_GEN_KINDS.map((k) => (
            <label key={k} className="quiz-inline">
              <input type="checkbox" checked={kinds.includes(k)} onChange={(e) => setKinds((ks) => (e.target.checked ? [...ks, k] : ks.filter((x) => x !== k)))} />
              {t(`quiz.kind.${k}`)}
            </label>
          ))}
        </fieldset>
        <button type="submit" className="quiz-primary quiz-gen-run" disabled={busy}>
          {t('quiz.gen.run')}
        </button>
      </div>
      <p className="quiz-muted">{t('quiz.gen.free')}</p>
    </form>
  );
}
