/**
 * Objection trainer (FEATURES N01): drill mode over the dispute dossiers. A card shows the
 * received reading's argument of a dossier verse and asks for the Socinian answer (direction `f`),
 * or the reverse (`r`); the user reveals the answer and grades himself. SM-2 schedules the cards
 * (`sm2.ts`), their state lives in user.db. Dossier texts are loaded per card through the guarded
 * `dossierApi.get` and kept for the session, so a card is never charged twice.
 */
import '../dossier/dossier.css';
import './drill.css';
import './texts';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { ArrowLeft, GraduationCap, RotateCcw } from 'lucide-react';
import { inTauri } from '../../ipc/api';
import { dossierApi, type DossierPage, type DrillCardState } from '../../ipc/dossier';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { errorText, useUserDataChanged } from '../../app/userData';
import { openDossier } from '../../app/workspaceApi';
import { PanelHeader } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { dayNumber } from '../plans/plans';
import { dossierById, dossierGroups } from '../slides/dossiers';
import { ReadingView } from '../dossier/parts';
import { buildQueue, GRADES, NEW_PER_SESSION, previewIntervals, review, splitCardId, type Direction, type Grade } from './sm2';
import { confirmStep } from '../../app/confirm';
import { FIND_ROOT } from '../../app/find/registry';

type DirChoice = Direction | 'both';

function useCards(): [Map<string, DrillCardState>, (s: DrillCardState) => void, () => void] {
  const [cards, setCards] = useState(new Map<string, DrillCardState>());
  const load = useCallback(() => {
    if (!inTauri()) return;
    dossierApi
      .drillCards()
      .then((list) => setCards(new Map(list.map((c) => [c.cardId, c]))))
      .catch(() => setCards(new Map()));
  }, []);
  useEffect(load, [load]);
  useUserDataChanged(['drill', 'all'], load);
  const put = (s: DrillCardState) => setCards((m) => new Map(m).set(s.cardId, s));
  return [cards, put, load];
}

function Session({ queue, cards, onSaved, onEnd }: { queue: string[]; cards: Map<string, DrillCardState>; onSaved: (s: DrillCardState) => void; onEnd: (n: number) => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [list, setList] = useState(queue);
  const [pos, setPos] = useState(0);
  const [shown, setShown] = useState(false);
  const [page, setPage] = useState<DossierPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reviewed, setReviewed] = useState(0);
  const cache = useRef(new Map<string, DossierPage>());
  const repeated = useRef(new Set<string>());
  const card = useRef<HTMLDivElement>(null);
  const id = list[pos];
  const parts = id ? splitCardId(id) : null;
  const dossierId = parts?.dossierId;

  useEffect(() => {
    setShown(false);
    setPage(null);
    if (dossierId == null) return;
    const key = `${dossierId}:${lang}`;
    const hit = cache.current.get(key);
    if (hit) {
      setPage(hit);
      return;
    }
    let alive = true;
    dossierApi
      .get(dossierId, lang)
      .then((p) => {
        cache.current.set(key, p);
        if (alive) (setPage(p), setError(null));
      })
      .catch((e: unknown) => alive && setError(errorText(e, t)));
    return () => {
      alive = false;
    };
  }, [id, dossierId, lang, t]);

  const grade = (g: Grade) => {
    if (!id || !shown) return;
    const next = review(cards.get(id) ?? null, id, g, dayNumber(new Date()));
    dossierApi
      .drillSave(next)
      .then((card) => (setError(null), onSaved(card)))
      .catch((e: unknown) => setError(errorText(e, t)));
    setReviewed((n) => n + 1);
    // A forgotten card comes once more at the end of the round.
    const again = g === 0 && !repeated.current.has(id);
    if (again) repeated.current.add(id);
    const nextList = again ? [...list, id] : list;
    setList(nextList);
    if (pos + 1 >= nextList.length) {
      onEnd(reviewed + 1);
      return;
    }
    // The next card may be the same one again (same id: the load effect does not re-run).
    setShown(false);
    setPos(pos + 1);
  };

  // Keys only while the card has focus, so typing in another panel never grades a card.
  const onKey = (e: ReactKeyboardEvent) => {
    if (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
    if (e.key === ' ' && !shown) {
      e.preventDefault();
      setShown(true);
    } else if (shown && ['1', '2', '3', '4'].includes(e.key)) {
      e.preventDefault();
      grade((Number(e.key) - 1) as Grade);
    }
  };
  useEffect(() => {
    if (page) card.current?.focus({ preventScroll: true });
  }, [page, pos]);

  if (!parts) return null;
  const d = page?.dossier;
  const prompt = d ? (parts.dir === 'f' ? d.common : d.socinian) : null;
  const answer = d ? (parts.dir === 'f' ? d.socinian : d.common) : null;
  const preview = previewIntervals(cards.get(id!) ?? null);
  const index = dossierById(parts.dossierId, lang);
  return (
    <div className="dr-card" ref={card} tabIndex={-1} onKeyDown={onKey}>
      <div className="dr-progress">
        <span>{t('drill.progress', { i: pos + 1, n: list.length })}</span>
        <span className="dr-bar" role="progressbar" aria-valuemin={1} aria-valuemax={list.length} aria-valuenow={pos + 1}>
          {/* Filled up to and including the current card, like the "3 / 10" next to it. */}
          <span style={{ width: `${((pos + 1) / Math.max(1, list.length)) * 100}%` }} />
        </span>
      </div>
      <p className="ds-list-label">{index?.label}</p>
      <h2 className="ds-title">{index?.title}</h2>
      <p className="ds-question">{index?.question}</p>
      {error && <p className="error">{error}</p>}
      {prompt && (
        <>
          <p className="dr-ask">{t(`drill.prompt.${parts.dir}`)}</p>
          <ReadingView reading={prompt} side={parts.dir === 'f' ? 'common' : 'socinian'} title={t(parts.dir === 'f' ? 'dossier.common' : 'dossier.socinian')} />
        </>
      )}
      {prompt && !shown && (
        <div className="dr-reveal">
          <button type="button" className="ds-btn primary" onClick={() => setShown(true)}>
            {t('drill.show')}
          </button>
          <span className="muted small">{t('drill.keys')}</span>
        </div>
      )}
      {answer && shown && (
        <>
          <ReadingView reading={answer} side={parts.dir === 'f' ? 'socinian' : 'common'} title={t(parts.dir === 'f' ? 'dossier.socinian' : 'dossier.common')} />
          <div className="dr-grades" role="group">
            {GRADES.map((g) => (
              <button key={g} type="button" className={`dr-grade g${g}`} onClick={() => grade(g)}>
                <span>{t(`drill.grade.${g}`)}</span>
                <span className="dr-ivl">{t('drill.days', { n: preview[g] })}</span>
              </button>
            ))}
          </div>
          <button type="button" className="ds-link" onClick={() => openDossier(parts.dossierId)}>
            {t('drill.openDossier')}
          </button>
        </>
      )}
    </div>
  );
}

export function DrillPanel(props: PanelProps) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const only = typeof props.params.dossier === 'string' ? props.params.dossier : null;
  const [cards, put, reload] = useCards();
  const [group, setGroup] = useState<string>('all');
  const [dir, setDir] = useState<DirChoice>('f');
  const [newLimit, setNewLimit] = useState(NEW_PER_SESSION);
  const [session, setSession] = useState<string[] | null>(null);
  const [done, setDone] = useState<number | null>(null);
  const [full, setFull] = useState<boolean | null>(null);
  const groups = useMemo(() => dossierGroups(lang), [lang]);

  useEffect(() => {
    if (!inTauri()) return;
    dossierApi
      .status()
      .then((s) => setFull(s.full))
      .catch(() => setFull(false));
  }, []);
  useEffect(() => {
    setSession(null);
    setDone(null);
  }, [only]);

  const ids = only ? [only] : groups.filter((g) => group === 'all' || g.id === group).flatMap((g) => g.dossiers.map((d) => d.id));
  const directions: Direction[] = dir === 'both' ? ['f', 'r'] : [dir];
  const today = dayNumber(new Date());
  const queue = buildQueue(cards, today, { dossiers: ids, directions, newLimit });
  const learned = [...cards.values()].filter((c) => c.reps > 0 && ids.includes(splitCardId(c.cardId)?.dossierId ?? '')).length;
  const onlyTitle = only ? dossierById(only, lang)?.title : null;

  const reset = async () => {
    if (!(await confirmStep(t('drill.reset.confirm')))) return;
    void dossierApi.drillReset(only).then(reload);
  };

  return (
    <div className="panel dossier drill">
      <PanelHeader props={props}>
        <GraduationCap size={15} aria-hidden />
        <span className="panel-title">{t('panel.drill')}</span>
      </PanelHeader>
      <div className="ds-scroll" {...FIND_ROOT}>
        <div className="ds-wrap">
          {full === false && <p className="ds-notice">{t('drill.missing')}</p>}
          {session ? (
            <>
              <button type="button" className="ds-link" onClick={() => setSession(null)}>
                <ArrowLeft size={14} /> {t('drill.back')}
              </button>
              <Session
                key={session.join(',')}
                queue={session}
                cards={cards}
                onSaved={put}
                onEnd={(n) => {
                  setSession(null);
                  setDone(n);
                }}
              />
            </>
          ) : (
            <>
              <p className="ds-intro">{t('drill.intro')}</p>
              {done != null && <p className="ds-notice">{t('drill.done', { n: done })}</p>}
              <div className="dr-options">
                <label>
                  <span>{t('drill.scope')}</span>
                  {only ? (
                    <span className="dr-only">
                      {t('drill.scope.one', { t: onlyTitle ?? only })}{' '}
                      <button type="button" className="ds-link" onClick={() => props.api.updateParameters({ ...props.params, dossier: null })}>
                        {t('drill.scope.all')}
                      </button>
                    </span>
                  ) : (
                    <select value={group} onChange={(e) => setGroup(e.target.value)}>
                      <option value="all">{t('drill.scope.all')}</option>
                      {groups.map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.title}
                        </option>
                      ))}
                    </select>
                  )}
                </label>
                <div className="dr-dir" role="group" aria-label={t('drill.dir')}>
                  {(['f', 'r', 'both'] as DirChoice[]).map((d) => (
                    <button key={d} type="button" className="ds-btn" aria-pressed={dir === d} onClick={() => setDir(d)}>
                      {t(`drill.dir.${d}`)}
                    </button>
                  ))}
                </div>
              </div>
              <div className="dr-stats">
                <span>{t('drill.due', { n: queue.due })}</span>
                <span>{t('drill.new', { n: queue.fresh })}</span>
                <span>{t('drill.learned', { n: learned })}</span>
              </div>
              {queue.waiting > 0 && <p className="muted small">{t('drill.waiting', { n: queue.waiting })}</p>}
              <div className="ds-actions">
                <button type="button" className="ds-btn primary" disabled={queue.cards.length === 0 || full === false} onClick={() => setSession(queue.cards)}>
                  {t('drill.start')}
                </button>
                {queue.waiting > 0 && (
                  <button type="button" className="ds-btn" onClick={() => setNewLimit((n) => n + NEW_PER_SESSION)}>
                    {t('drill.moreNew')}
                  </button>
                )}
                <button type="button" className="ds-btn" onClick={reset} disabled={cards.size === 0}>
                  <RotateCcw size={13} aria-hidden /> {t('drill.reset')}
                </button>
              </div>
              {queue.cards.length === 0 && <p className="muted">{t('drill.nothing')}</p>}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
