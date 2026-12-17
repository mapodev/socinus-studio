/**
 * Duplicate-passage warning (N20): "Römer 8 was already used on 3.11.2026: “Advent”." Shown in the
 * sermon editor for the sermon text and in the Live Studio for the loaded passage. Asks Rust for the
 * newest earlier entries with an overlapping passage (bounded); silent when there are none or the
 * log cannot be read.
 */
import { useEffect, useState } from 'react';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { inTauri, preachingApi, type CanonSpan, type EarlierUse } from '../../ipc/api';
import { dateLabel, passageLabel } from './chapters';
import './texts';
import './preachinglog.css';

/** Earlier uses shown in full; more are counted. */
const SHOWN = 2;
/** Asked for at most (to count "and n more times"). */
const ASKED = 20;

export function earlierLine(u: EarlierUse, lang: Parameters<typeof dateLabel>[1], t: (key: string, vars?: Record<string, string | number>) => string): string {
  const vars = { ref: passageLabel(u.asked, lang), date: dateLabel(u.heldAt, lang), title: u.title, place: u.place };
  return t(u.place ? 'preaching.earlierPlace' : 'preaching.earlier', vars);
}

export function RepeatHint({ ranges, exclude = null, className = '' }: { ranges: readonly CanonSpan[]; exclude?: number | null; className?: string }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [uses, setUses] = useState<EarlierUse[]>([]);
  // The ranges as a value: a new array with the same passages must not ask again. A whole chapter
  // may end in verse 0 ("Röm 8" = 45008000–45008000): it ends in verse 999 here.
  const key = ranges.map(([a, b]) => `${a}-${b % 1000 === 0 ? b + 999 : b}`).join(',');

  useEffect(() => {
    if (!key || !inTauri()) {
      setUses([]);
      return;
    }
    let alive = true;
    const spans = key.split(',').map((s) => s.split('-').map(Number) as CanonSpan);
    preachingApi
      .earlier(spans, exclude, ASKED)
      .then((u) => alive && setUses(u))
      .catch(() => alive && setUses([]));
    return () => {
      alive = false;
    };
  }, [key, exclude]);

  if (uses.length === 0) return null;
  return (
    <div className={`pl-repeat ${className}`.trim()} role="note">
      {uses.slice(0, SHOWN).map((u) => (
        <p key={u.entryId}>{earlierLine(u, lang, t)}</p>
      ))}
      {uses.length > SHOWN && <p className="pl-muted">{t('preaching.earlierMore', { n: uses.length - SHOWN })}</p>}
    </div>
  );
}
