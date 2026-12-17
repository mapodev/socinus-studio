/**
 * Witness view (FEATURES N11): the verses of an NT book where the Nestle-Aland text and the
 * Textus Receptus differ (STEPBible TAGNT witness codes), with filters; the Greek text of the chosen
 * chapter with every word marked by witness; and the 29 key passages (trinitarian proof texts, V040
 * feature 4) with readings, oldest witnesses, printing history, sources and unverified points.
 */
import './texts';
import './textcrit.css';
import './marks.css';
import { useEffect, useMemo, useState } from 'react';
import { BookOpen, ScrollText } from 'lucide-react';
import { inTauri } from '../../ipc/api';
import { textcritApi, type WitnessBook, type WitnessVerse, type WitnessVerseSummary } from '../../ipc/textcrit';
import { useLinks, useSettings } from '../../app/store';
import { useT } from '../../app/i18n';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { readingLabel } from '../plans/plans';
import { filterVerses, witnessClassName, type WitnessKind } from './model';
import { KEY_PASSAGES, keyPassageFor, keyPassageStats, keyPassagesInChapter } from './keyPassages';
import { KeyPassageCard } from './KeyPassageCard';
import { Attribution, NT_BOOKS, WitnessLegend, ntBookName, openVerse } from './shared';
import { errorText } from '../../app/userData';

const KINDS: WitnessKind[] = ['all', 'tr', 'na', 'diff'];

function ChapterText({ verses, selected, onVerse }: { verses: WitnessVerse[]; selected: number | null; onVerse: (canon: number) => void }) {
  const t = useT();
  return (
    <div className="tc-chapter" lang="grc">
      {verses.map((v) => (
        <p key={v.canonId} id={`tc-v${v.canonId}`} className={`tc-verse${v.canonId === selected ? ' selected' : ''}`}>
          <button type="button" className="tc-vnum" onClick={() => onVerse(v.canonId)}>
            {v.canonId % 1000}
          </button>
          {v.words.map((w) => {
            const cls = witnessClassName(w.class, w.major);
            return (
              <span key={w.id}>
                <span
                  className={`tc-word${cls ? ` ${cls}` : ''}`}
                  title={cls ? `${t(`tc.class.${w.class}`)}${w.major ? '' : ` · ${t('tc.minor')}`} · ${t('tc.code', { code: w.code })}` : undefined}
                >
                  {w.surface.replace(/¶/g, '')}
                </span>{' '}
              </span>
            );
          })}
        </p>
      ))}
    </div>
  );
}

export function WitnessPanel(props: PanelProps) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [group] = usePanelGroup(props);
  const linked = useLinks((s) => (group ? s.passage[group] : null));
  const p = props.params;
  const book = typeof p.book === 'number' ? p.book : 43;
  const kind = (KINDS.includes(p.kind as WitnessKind) ? p.kind : 'all') as WitnessKind;
  const majorOnly = p.majorOnly === true;
  const curatedOnly = p.curatedOnly === true;
  const selected = typeof p.canon === 'number' ? p.canon : null;
  const mode = p.mode === 'key' ? 'key' : 'verses';
  const setParams = (patch: Record<string, unknown>) => props.api.updateParameters({ ...props.params, ...patch });

  // Follow the link group into NT books.
  useEffect(() => {
    if (!linked || linked.book < 40 || linked.book > 66) return;
    const canon = linked.book * 1_000_000 + linked.chapter * 1000 + (linked.verse ?? 1);
    if (linked.book !== book || canon !== selected) setParams({ book: linked.book, canon });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- follow only a new linked verse, not the panel's own book/verse choice
  }, [linked?.book, linked?.chapter, linked?.verse]);

  const [books, setBooks] = useState<WitnessBook[]>([]);
  const [verses, setVerses] = useState<WitnessVerseSummary[] | null>(null);
  const [chapter, setChapter] = useState<WitnessVerse[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!inTauri()) return;
    textcritApi
      .witnessBooks()
      .then(setBooks)
      .catch((e) => setError(errorText(e, t)));
  }, [t]);
  useEffect(() => {
    if (!inTauri()) return;
    let live = true;
    setVerses(null);
    textcritApi
      .witnessVerses(book)
      .then((v) => live && setVerses(v))
      .catch((e) => live && setError(errorText(e, t)));
    return () => {
      live = false;
    };
  }, [book, t]);

  const chapterNo = selected != null && Math.floor(selected / 1_000_000) === book ? Math.floor((selected % 1_000_000) / 1000) : null;
  useEffect(() => {
    if (chapterNo == null || !inTauri()) {
      setChapter(null);
      return;
    }
    let live = true;
    textcritApi
      .witnessChapter(book, chapterNo)
      .then((c) => live && setChapter(c))
      .catch((e) => live && setError(errorText(e, t)));
    return () => {
      live = false;
    };
  }, [book, chapterNo, t]);
  useEffect(() => {
    if (selected != null) document.getElementById(`tc-v${selected}`)?.scrollIntoView({ block: 'nearest' });
  }, [chapter, selected]);

  const shown = useMemo(() => filterVerses(verses ?? [], { kind, majorOnly, curatedOnly }, (c) => !!keyPassageFor(c)), [verses, kind, majorOnly, curatedOnly]);
  const stats = useMemo(keyPassageStats, []);
  const pick = (canon: number) => {
    setParams({ canon });
    if (group) openVerse(canon, group);
  };
  const chapterPassages = chapterNo != null ? keyPassagesInChapter(book, chapterNo) : [];
  const pickPassage = (from: number) => {
    setParams({ book: Math.floor(from / 1_000_000), canon: from });
    if (group) openVerse(from, group);
  };

  return (
    <div className="panel tc-panel">
      <PanelHeader props={props}>
        <ScrollText size={15} aria-hidden />
        <span className="panel-title">{t('panel.witnesses')}</span>
        <select
          className="tc-select"
          aria-label={t('tc.book')}
          title={ntBookName(book, lang)}
          value={book}
          onChange={(e) => setParams({ book: Number(e.target.value), canon: null })}
        >
          {NT_BOOKS.map((b) => {
            const s = books.find((x) => x.book === b);
            return (
              <option key={b} value={b}>
                {ntBookName(b, lang)}
                {s ? ` (${s.verses})` : ''}
              </option>
            );
          })}
        </select>
      </PanelHeader>
      <div className="tc-toolbar">
        <div className="tc-segmented" role="group" aria-label={t('tc.kp.modeLabel')}>
          {(['verses', 'key'] as const).map((m) => (
            <button key={m} type="button" className={mode === m ? 'active' : ''} aria-pressed={mode === m} onClick={() => setParams({ mode: m })}>
              {m === 'key' ? t('tc.kp.mode.key', { n: KEY_PASSAGES.length }) : t('tc.kp.mode.verses')}
            </button>
          ))}
        </div>
        {mode === 'verses' && (
          <>
            <div className="tc-segmented" role="group">
              {KINDS.map((k) => (
                <button key={k} type="button" className={kind === k ? 'active' : ''} aria-pressed={kind === k} onClick={() => setParams({ kind: k })}>
                  {k !== 'all' && <span className={`tc-dot ${witnessClassName(k, true)}`} aria-hidden />}
                  {t(`tc.kind.${k}`)}
                </button>
              ))}
            </div>
            <label className="tc-check">
              <input type="checkbox" checked={majorOnly} onChange={(e) => setParams({ majorOnly: e.target.checked })} />
              {t('tc.majorOnly')}
            </label>
            <label className="tc-check">
              <input type="checkbox" checked={curatedOnly} onChange={(e) => setParams({ curatedOnly: e.target.checked })} />
              {t('tc.curatedOnly')}
            </label>
          </>
        )}
      </div>
      {error && <p className="error tc-message">{error}</p>}
      <div className="tc-split">
        <nav className="tc-list" aria-label={t('panel.witnesses')}>
          {mode === 'key' ? (
            <>
              <p className="muted small tc-list-head">{t('tc.kp.listHead', { n: stats.passages, u: stats.withUnverified })}</p>
              <ul>
                {KEY_PASSAGES.map((kp) => (
                  <li key={kp.osis}>
                    <button
                      type="button"
                      className={`tc-row tc-kp-row${selected != null && selected >= kp.from && selected <= kp.to ? ' active' : ''}`}
                      onClick={() => pickPassage(kp.from)}
                    >
                      <span className="tc-row-ref">{readingLabel([kp.from, kp.to], lang)}</span>
                      {kp.uncertain.length > 0 && (
                        <span
                          className="tc-kp-dot"
                          title={t('tc.kp.unverifiedCount', { n: kp.uncertain.length })}
                          aria-label={t('tc.kp.unverifiedCount', { n: kp.uncertain.length })}
                        />
                      )}
                      <span className="tc-kp-row-title">{kp.title[lang]}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <>
              <p className="muted small tc-list-head">{verses ? t('tc.versesOf', { n: shown.length, total: verses.length }) : t('tc.loading')}</p>
              {verses && shown.length === 0 && <p className="muted tc-message">{t('tc.none')}</p>}
              <ul>
                {shown.map((v) => {
                  const curated = keyPassageFor(v.canonId);
                  return (
                    <li key={v.canonId}>
                      <button type="button" className={`tc-row${v.canonId === selected ? ' active' : ''}`} onClick={() => pick(v.canonId)}>
                        <span className="tc-row-ref">{readingLabel([v.canonId, v.canonId], lang)}</span>
                        <span className="tc-row-counts">
                          {v.tr > 0 && (
                            <span className={`tc-count ${witnessClassName('tr', true)}`} title={t('tc.class.tr')}>
                              {v.tr}
                            </span>
                          )}
                          {v.na > 0 && (
                            <span className={`tc-count ${witnessClassName('na', true)}`} title={t('tc.class.na')}>
                              {v.na}
                            </span>
                          )}
                          {v.diff + v.other > 0 && (
                            <span className={`tc-count ${witnessClassName('diff', true)}`} title={t('tc.class.diff')}>
                              {v.diff + v.other}
                            </span>
                          )}
                        </span>
                        {curated && (
                          <span className="tc-star" title={t('tc.curated')}>
                            ✦
                          </span>
                        )}
                        {!v.major && (
                          <span className="tc-minor-tag" title={t('tc.minor')}>
                            ~
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </nav>
        <article className="tc-detail">
          {chapterNo == null ? (
            <p className="muted tc-message">{t('tc.pickVerse')}</p>
          ) : (
            <>
              <div className="tc-detail-head">
                <h2 className="tc-title">{t('tc.chapterTitle', { ref: `${ntBookName(book, lang)} ${chapterNo}` })}</h2>
                {selected != null && (
                  <button type="button" className="tc-link" onClick={() => openVerse(selected, group)}>
                    <BookOpen size={14} aria-hidden /> {t('tc.openReader')}
                  </button>
                )}
              </div>
              <WitnessLegend />
              {chapterPassages.map((kp) => (
                <KeyPassageCard key={kp.osis} p={kp} group={group} onOpen={pick} />
              ))}
              {chapter ? <ChapterText verses={chapter} selected={selected} onVerse={pick} /> : <p className="muted">{t('tc.loading')}</p>}
            </>
          )}
          <p className="muted small tc-summary">{t('tc.summary')}</p>
          <p className="muted small tc-summary">{t('tc.kp.method')}</p>
          <Attribution />
        </article>
      </div>
    </div>
  );
}
