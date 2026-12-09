/**
 * Wizard for a custom reading plan (V030-PLAN F7): scope (whole Bible, OT, NT, books, typed
 * passages), pace (days, end date, chapters per day), reading days and start, and a preview of every
 * day, balanced by verse count. Editing a running plan keeps the days up to the last one read exactly
 * as they were and spreads the rest anew from the chosen day; a rename alone leaves the days and the
 * start untouched. Create, edit and delete are undoable (Rust side).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { inTauri, type PlanProgress } from '../../../ipc/api';
import { plansApi, type PlanPace, type PlanScope, type PlanSpec } from '../../../ipc/plans';
import { bookAbbr, bookName, formatReference } from '../../../core/bibleref';
import { useT } from '../../../app/i18n';
import { useSettings } from '../../../app/store';
import { errorText } from '../../../app/userData';
import { MeasuredList } from '../../../app/virtual/MeasuredList';
import { dateOfDay, dayLabel, type ReadingPlan } from '../plans';
import { ALL_WEEKDAYS, MAX_PER_DAY, MAX_PLAN_DAYS, WORKDAYS, checkSpec, generateDays, nthReadingDay, weekdayOf } from './generate';
import { parseRanges } from './parseRanges';
import { scopeLabel } from './useCustomPlans';
import './texts';
import './builder.css';

type ScopeKind = PlanScope['kind'];
type PaceKind = PlanPace['kind'];

const DAY_MS = 86_400_000;
/** "2027-01-04" ↔ days since 1970-01-01. */
const dayOfInput = (v: string) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? Math.round(Date.parse(`${v}T00:00:00Z`) / DAY_MS) : NaN);
const inputOfDay = (d: number) => new Date(d * DAY_MS).toISOString().slice(0, 10);
const isReading = (day: number, mask: number) => (mask & (1 << weekdayOf(day))) !== 0;

/** Start day such that day `kept + 1` is the first reading day on or after `from`. */
function shiftedStart(from: number, mask: number, kept: number): number {
  let day = nthReadingDay(from, mask, 1);
  for (let n = 0; n < kept; ) {
    day -= 1;
    if (isReading(day, mask)) n += 1;
  }
  return day;
}

const SCOPES: ScopeKind[] = ['bible', 'ot', 'nt', 'books', 'ranges'];
/** The preview follows the form after this pause (typing a number or a passage). */
const PREVIEW_DELAY_MS = 150;
const PACES: PaceKind[] = ['days', 'until', 'chapters'];

interface Props {
  /** The custom plan to edit; a new plan if absent. */
  plan?: ReadingPlan;
  progress?: PlanProgress;
  today: number;
  /** Called with the plan id after saving, or `null` on cancel. */
  onDone: (id: string | null) => void;
}

export function PlanBuilder({ plan, progress, today, onDone }: Props) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const refLang = lang === 'en' ? 'en' : 'de';
  const old = plan?.custom?.spec;
  /** Days already read stay exactly as they are (all days up to the last one marked). */
  const kept = plan && progress ? Math.min(plan.days.length, Math.max(0, ...progress.completed.map((c) => c.day))) : 0;
  const keep = useMemo(() => (plan ? plan.days.slice(0, kept).map((d) => d.verses) : []), [plan, kept]);

  const [name, setName] = useState(plan?.custom?.name ?? '');
  const [scopeKind, setScopeKind] = useState<ScopeKind>(old?.scope.kind ?? 'nt');
  const [books, setBooks] = useState<number[]>(old?.scope.kind === 'books' ? old.scope.books : []);
  const [rangesText, setRangesText] = useState(
    old?.scope.kind === 'ranges' ? old.scope.ranges.map(([f, to]) => formatReference(f, to, refLang, 'short')).join('; ') : '',
  );
  const [paceKind, setPaceKind] = useState<PaceKind>(old?.pace.kind ?? 'days');
  const [days, setDays] = useState(old?.pace.kind === 'days' ? old.pace.days : 90);
  const [endInput, setEndInput] = useState(inputOfDay(old?.pace.kind === 'until' ? old.pace.endDay : today + 89));
  const [perDay, setPerDay] = useState(old?.pace.kind === 'chapters' ? old.pace.perDay : 3);
  const [weekdays, setWeekdays] = useState(old?.weekdays ?? ALL_WEEKDAYS);
  const [startInput, setStartInput] = useState(inputOfDay(progress ? today : (old?.startDay ?? today)));
  const [splitLong, setSplitLong] = useState(old?.splitLong ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const parsed = useMemo(() => parseRanges(rangesText, lang), [rangesText, lang]);
  const scope: PlanScope =
    scopeKind === 'books' ? { kind: 'books', books: [...books].sort((a, b) => a - b) } : scopeKind === 'ranges' ? { kind: 'ranges', ranges: parsed.ranges } : { kind: scopeKind };
  const from = dayOfInput(startInput);
  const startDay = Number.isFinite(from) ? (kept > 0 ? shiftedStart(from, weekdays || ALL_WEEKDAYS, kept) : from) : today;
  const end = dayOfInput(endInput);
  const pace: PlanPace =
    paceKind === 'days' ? { kind: 'days', days } : paceKind === 'until' ? { kind: 'until', endDay: Number.isFinite(end) ? end : startDay } : { kind: 'chapters', perDay };
  const spec: PlanSpec = { v: 1, scope, pace, weekdays, startDay, splitLong, ...(kept > 0 ? { keep } : {}) };
  const specKey = JSON.stringify(spec);
  // Check and preview follow the form after a short pause.
  const [shownKey, setShownKey] = useState(specKey);
  useEffect(() => {
    const id = window.setTimeout(() => setShownKey(specKey), PREVIEW_DELAY_MS);
    return () => window.clearTimeout(id);
  }, [specKey]);
  const shown = useMemo(() => JSON.parse(shownKey) as PlanSpec, [shownKey]);
  const check = useMemo(() => checkSpec(shown), [shown]);
  const preview = useMemo(() => (check.ok ? generateDays(shown) : []), [shown, check.ok]);
  const pending = shownKey !== specKey;
  const dateOf = (day: number) => nthReadingDay(shown.startDay, shown.weekdays, day);
  /** Only the name changed: the stored spec and the start stay as they are. */
  const formKey = JSON.stringify([scopeKind, books, rangesText, paceKind, days, endInput, perDay, weekdays, startInput, splitLong]);
  const initialForm = useRef(formKey);
  const renameOnly = plan?.custom !== undefined && formKey === initialForm.current;
  const canSave = !busy && inTauri() && (renameOnly || (check.ok && !pending));

  const dateFmt = new Intl.DateTimeFormat(lang, { weekday: 'short', day: 'numeric', month: 'short' });
  const longFmt = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'long', year: 'numeric' });
  const weekdayFmt = new Intl.DateTimeFormat(lang, { weekday: 'short' });
  const autoName = check.ok ? t('plans.builder.autoName', { scope: scopeLabel(shown.scope, t, lang), n: preview.length }) : '';
  const finalName = (name.trim() || autoName).slice(0, 80);
  const verses = preview.map((d) => d.verses);
  const mean = verses.length ? Math.round(verses.reduce((s, v) => s + v, 0) / verses.length) : 0;

  const save = async (start: boolean) => {
    if (!canSave || !finalName) return;
    setBusy(true);
    setError(null);
    try {
      const saved = plan?.custom
        ? renameOnly
          ? await plansApi.customUpdate(plan.custom.id, finalName, plan.custom.spec, null)
          : await plansApi.customUpdate(plan.custom.id, finalName, spec, progress ? startDay : null)
        : await plansApi.customCreate(finalName, spec, start);
      onDone(saved.id);
    } catch (e) {
      setError(errorText(e, t));
      setBusy(false);
    }
  };

  const bookChip = (b: number) => (
    <button
      key={b}
      type="button"
      className="pb-chip"
      aria-pressed={books.includes(b)}
      title={bookName(b, refLang)}
      onClick={() => setBooks(books.includes(b) ? books.filter((x) => x !== b) : [...books, b])}
    >
      {bookAbbr(b, refLang)}
    </button>
  );

  return (
    <div className="plan-builder">
      <button type="button" className="plan-link plan-back" onClick={() => onDone(null)}>
        <ArrowLeft size={14} /> {t('plans.back')}
      </button>
      <h2 className="plan-title">{t(plan ? 'plans.builder.titleEdit' : 'plans.builder.titleNew')}</h2>

      <label className="pb-field">
        <span className="pb-label">{t('plans.builder.name')}</span>
        <input type="text" value={name} maxLength={80} placeholder={autoName} onChange={(e) => setName(e.target.value)} />
      </label>

      <fieldset className="pb-group" disabled={kept > 0}>
        <legend className="pb-label">{t('plans.builder.scope')}</legend>
        <div
          className="pb-seg"
          role="radiogroup"
          aria-label={t('plans.builder.scope')}
          onKeyDown={(e) => {
            const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
            if (!step) return;
            e.preventDefault();
            const i = (SCOPES.indexOf(scopeKind) + step + SCOPES.length) % SCOPES.length;
            setScopeKind(SCOPES[i]!);
            (e.currentTarget.children[i] as HTMLElement | undefined)?.focus();
          }}
        >
          {SCOPES.map((k) => (
            <button key={k} type="button" role="radio" aria-checked={scopeKind === k} tabIndex={scopeKind === k ? 0 : -1} onClick={() => setScopeKind(k)}>
              {t(`plans.builder.scope.${k}`)}
            </button>
          ))}
        </div>
        {scopeKind === 'books' && (
          <div className="pb-books">
            <span className="pb-testament">{t('plans.builder.ot')}</span>
            <div className="pb-chips">{Array.from({ length: 39 }, (_, i) => bookChip(i + 1))}</div>
            <span className="pb-testament">{t('plans.builder.nt')}</span>
            <div className="pb-chips">{Array.from({ length: 27 }, (_, i) => bookChip(i + 40))}</div>
          </div>
        )}
        {scopeKind === 'ranges' && (
          <div className="pb-ranges">
            <input type="text" value={rangesText} placeholder={t('plans.builder.rangesHint')} aria-label={t('plans.builder.scope.ranges')} onChange={(e) => setRangesText(e.target.value)} />
            {parsed.ranges.length > 0 && <span className="muted small">{parsed.ranges.map(([f, to]) => formatReference(f, to, refLang, 'short')).join('; ')}</span>}
            {parsed.bad.length > 0 && <span className="error small">{t('plans.builder.rangesBad', { parts: parsed.bad.join('; ') })}</span>}
          </div>
        )}
        {kept > 0 && <p className="muted small">{t('plans.builder.scopeLocked')}</p>}
      </fieldset>

      <fieldset className="pb-group">
        <legend className="pb-label">{t('plans.builder.pace')}</legend>
        <div className="pb-paces">
          {PACES.map((k) => (
            <label key={k} className="pb-pace">
              <input type="radio" name="pb-pace" checked={paceKind === k} onChange={() => setPaceKind(k)} />
              <span>{t(`plans.builder.pace.${k}`)}</span>
              {k === 'days' && (
                <input type="number" min={1} max={MAX_PLAN_DAYS} value={days} disabled={paceKind !== k} onChange={(e) => setDays(Math.round(Number(e.target.value)) || 0)} />
              )}
              {k === 'until' && <input type="date" value={endInput} disabled={paceKind !== k} onChange={(e) => setEndInput(e.target.value)} />}
              {k === 'chapters' && (
                <input type="number" min={1} max={MAX_PER_DAY} value={perDay} disabled={paceKind !== k} onChange={(e) => setPerDay(Math.round(Number(e.target.value)) || 0)} />
              )}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="pb-group">
        <legend className="pb-label">{t('plans.builder.weekdays')}</legend>
        <div className="pb-chips">
          {Array.from({ length: 7 }, (_, w) => (
            <button key={w} type="button" className="pb-chip pb-weekday" aria-pressed={(weekdays & (1 << w)) !== 0} onClick={() => setWeekdays(weekdays ^ (1 << w))}>
              {/* 2027-01-04 (day 20,822) is a Monday. */}
              {weekdayFmt.format(dateOfDay(20_822 + w))}
            </button>
          ))}
          <button type="button" className="plan-link pb-preset" onClick={() => setWeekdays(weekdays === WORKDAYS ? ALL_WEEKDAYS : WORKDAYS)}>
            {weekdayFmt.format(dateOfDay(20_822))}–{weekdayFmt.format(dateOfDay(weekdays === WORKDAYS ? 20_828 : 20_826))}
          </button>
        </div>
        <label className="pb-field pb-inline">
          <span className="pb-label">{t(kept > 0 ? 'plans.builder.respreadFrom' : 'plans.builder.start')}</span>
          <input type="date" value={startInput} onChange={(e) => setStartInput(e.target.value)} />
        </label>
        <label className="pb-check">
          <input type="checkbox" checked={splitLong} disabled={kept > 0} onChange={(e) => setSplitLong(e.target.checked)} />
          <span>{t('plans.builder.split')}</span>
          <span className="muted small">{t('plans.builder.splitHint')}</span>
        </label>
      </fieldset>

      <section className="pb-preview">
        <h3 className="plans-h">{t('plans.builder.preview')}</h3>
        {!check.ok && <p className="error small">{t(check.error)}</p>}
        {check.ok && preview.length > 0 && (
          <>
            <p className="muted small">
              {t('plans.builder.summary', {
                days: preview.length,
                mean,
                min: Math.min(...verses),
                max: Math.max(...verses),
                end: longFmt.format(dateOfDay(dateOf(preview.length))),
              })}
            </p>
            {kept > 0 && <p className="muted small">{t('plans.builder.keepNote', { days: kept })}</p>}
            <MeasuredList
              as="ol"
              className="plan-days pb-days"
              scroll="parent"
              count={preview.length}
              estimate={34}
              resetKey={specKey}
              itemKey={(i) => i}
              render={(i) => {
                const day = preview[i]!;
                return (
                  <div className={`plan-day pb-day${day.day <= kept ? ' done' : ''}`}>
                    <div className="plan-day-row">
                      <span className="plan-day-no">{t('plans.day', { day: day.day })}</span>
                      <span className="pb-date muted small">{dateFmt.format(dateOfDay(dateOf(day.day)))}</span>
                      <span className="pb-readings">{dayLabel(day, lang)}</span>
                      <span className="plan-day-meta muted small">{t('plans.verses', { n: day.verses })}</span>
                    </div>
                  </div>
                );
              }}
            />
          </>
        )}
      </section>

      {error && <p className="error small">{error}</p>}
      <div className="pb-actions">
        {plan ? (
          <button type="button" className="plan-btn primary" disabled={!canSave} onClick={() => void save(false)}>
            {t('plans.builder.save')}
          </button>
        ) : (
          <>
            <button type="button" className="plan-btn primary" disabled={!canSave} onClick={() => void save(true)}>
              {t('plans.builder.createStart')}
            </button>
            <button type="button" className="plan-btn" disabled={!canSave} onClick={() => void save(false)}>
              {t('plans.builder.createOnly')}
            </button>
          </>
        )}
        <button type="button" className="plan-btn" onClick={() => onDone(null)}>
          {t('plans.builder.cancel')}
        </button>
      </div>
    </div>
  );
}
