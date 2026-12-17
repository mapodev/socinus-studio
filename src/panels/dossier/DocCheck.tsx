/**
 * "Check against dossiers" (FEATURES N02 badges, B11) for notes, studies and sermons, and the
 * dossier badge of a passage chip.
 *
 * The check sends only the passages the document cites (`dossier_check`): the answer carries the
 * dossiers' index data (title, label), the identity of their key terms and how the Greek editions
 * differ, never dossier text. The key terms count against the dossier read pot per dossier (like
 * opening it); when the pot is used up they are left out and the result says why (`termsPaused`). A badge shows the dossier title only; a click opens the dossier page,
 * which reads the full text through the guard.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { Scale, ShieldQuestion, X } from 'lucide-react';
import { dossierApi, inTauri, type CheckEntry, type DossierCheck } from '../../ipc/api';
import { plural, useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { errorText } from '../../app/userData';
import { rangeLabel, type CanonRange } from '../../app/docTitle';
import { Floating } from '../../app/floating';
import { openDossier } from '../../app/workspaceApi';
import { termLabel } from './terms';
import { checkSummary, chipDossiers } from './docCheckRanges';
import type { KeyPassage } from '../textcrit/keyPassages';
import './texts';
import './checkTexts';
import './docCheck.css';

/** Dossier badges of one passage chip (title only); nothing when the passage has no dossier. */
export function DossierBadges({ range, className }: { range: CanonRange; className?: string }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const found = chipDossiers(range, uiLang);
  if (found.length === 0) return null;
  return (
    <span className={`dossier-badges${className ? ` ${className}` : ''}`} contentEditable={false}>
      {found.map((d) => (
        <button
          key={d.id}
          type="button"
          className="dossier-badge"
          data-dossier-id={d.id}
          title={t('dossier.badge', { t: d.title })}
          aria-label={t('dossier.badge', { t: d.title })}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.stopPropagation();
            openDossier(d.id);
          }}
        >
          <Scale aria-hidden />
        </button>
      ))}
    </span>
  );
}

/** Key passages of the witness view (readings and editions), loaded with the first result. */
type KeyPassageModule = typeof import('../textcrit/keyPassages');
let keyPassages: Promise<KeyPassageModule> | null = null;
function loadKeyPassages(): Promise<KeyPassageModule> {
  keyPassages ??= import('../textcrit/keyPassages');
  return keyPassages;
}

function Readings({ entry }: { entry: CheckEntry }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [kp, setKp] = useState<{ p: KeyPassage; label: (c: string) => string } | null>(null);
  useEffect(() => {
    let alive = true;
    void loadKeyPassages().then((m) => {
      if (!alive) return;
      const found = m.KEY_PASSAGES.find((p) => p.from <= entry.canonTo && entry.canonFrom <= p.to);
      setKp(found ? { p: found, label: m.editionLabel } : null);
    });
    return () => {
      alive = false;
    };
  }, [entry.canonFrom, entry.canonTo]);
  if (!kp) return null;
  return (
    <div className="dc-readings">
      <span className="dc-h">{t('doccheck.readings')}</span> {kp.p.title[uiLang]}:
      <ul>
        {kp.p.readings.map((r) => (
          <li key={r.id}>
            <span className="dc-greek">{r.greek}</span> <span className="muted">– {r.in_text_of.slice(0, 4).map(kp.label).join(', ')}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Entry({ entry }: { entry: CheckEntry }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const d = entry.differences;
  return (
    <li className="dc-entry">
      <div className="dc-entry-head">
        <span className="dc-ref">{rangeLabel(entry, uiLang)}</span>
        {entry.dossiers.map((x) => (
          <button key={x.id} type="button" className="dc-dossier" title={t('dossier.badge', { t: x.title })} onClick={() => openDossier(x.id)}>
            <Scale size={12} aria-hidden /> {x.title}
          </button>
        ))}
        {entry.moreDossiers > 0 && <span className="muted small">{t('doccheck.more', { n: entry.moreDossiers })}</span>}
      </div>
      {entry.terms.length > 0 && (
        <div className="dc-terms">
          <span className="dc-h">{t('doccheck.terms')}</span> {entry.terms.map((k) => termLabel(k)).join(' · ')}
        </div>
      )}
      {d && (
        <div className={`dc-diff${d.major ? ' major' : ''}`}>
          <span className="dc-h">{t('doccheck.editions')}</span> {t('doccheck.diff', { tr: d.tr, na: d.na, diff: d.diff })}
          {d.major && <span className="dc-major"> · {t('doccheck.major')}</span>}
        </div>
      )}
      <Readings entry={entry} />
    </li>
  );
}

/** The result of one check: summary line, notes, disputed passages. */
export function DocCheckResult({ result }: { result: DossierCheck }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const { disputed, checked } = checkSummary(result);
  if (checked === 0) return <p className="muted dc-summary">{t('doccheck.noPassages')}</p>;
  return (
    <div className="dc-result">
      <p className="dc-summary">{t(plural('doccheck.summary', disputed, uiLang), { n: disputed, m: checked })}</p>
      {result.truncated && <p className="muted small">{t('doccheck.truncated', { n: checked })}</p>}
      {result.dossiersMissing && disputed > 0 && <p className="muted small">{t('doccheck.missing')}</p>}
      {result.termsPaused && (
        <p className="muted small dc-terms-paused">
          {t('doccheck.termsPaused')} {errorText(result.termsPaused, t)}
        </p>
      )}
      {disputed === 0 ? (
        <p className="muted small">{t('doccheck.none')}</p>
      ) : (
        <ul className="dc-entries">
          {result.entries.map((e) => (
            <Entry key={`${e.canonFrom}-${e.canonTo}`} entry={e} />
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Toolbar button "Check against dossiers" with its result popover. `ranges` is read on click (the
 * passages the document cites at that moment).
 */
export function DocCheckButton({ ranges, className }: { ranges: () => CanonRange[]; className?: string }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<DossierCheck | null>(null);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLSpanElement>(null);
  const popId = useId();

  const run = async () => {
    setOpen(true);
    setError(null);
    const list = ranges();
    if (list.length === 0) {
      setResult({ checked: 0, disputed: 0, entries: [], truncated: false, dossiersMissing: false, termsPaused: null });
      return;
    }
    if (!inTauri()) return;
    setBusy(true);
    try {
      setResult(await dossierApi.check(list, uiLang));
    } catch (e) {
      setResult(null);
      setError(errorText(e, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <span ref={box} className="dc-anchor">
      <button
        type="button"
        className={`note-tool dc-button${open ? ' active' : ''}${className ? ` ${className}` : ''}`}
        title={t('doccheck.hint')}
        aria-label={t('doccheck.button')}
        aria-expanded={open}
        aria-controls={open ? popId : undefined}
        onClick={() => (open ? setOpen(false) : void run())}
      >
        <ShieldQuestion size={16} aria-hidden /> <span className="dc-button-label">{t('doccheck.button')}</span>
      </button>
      {open && (
        <Floating
          id={popId}
          anchor={box}
          className="dc-popover"
          role="dialog"
          aria-label={t('doccheck.button')}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setOpen(false);
          }}
        >
          <div className="dc-popover-head">
            <strong>{t('doccheck.button')}</strong>
            <button type="button" className="icon-btn" title={t('doccheck.close')} aria-label={t('doccheck.close')} onClick={() => setOpen(false)}>
              <X size={14} />
            </button>
          </div>
          {busy && <p className="muted small">{t('doccheck.checking')}</p>}
          {error && <p className="error small">{error}</p>}
          {!busy && result && <DocCheckResult result={result} />}
        </Floating>
      )}
    </span>
  );
}
