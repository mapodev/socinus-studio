/**
 * Word list manager (Accordance/BibleWorks "word list", V040-ACCORDANCE #2): the lemmas of the
 * linked passage, chapter, book or a typed range, with counts in the range and in the whole
 * testament, lexicon form, transliteration and gloss. Filters "at most n times in the NT/OT" and
 * "at least n times here", sorting, export as Markdown or CSV (no passage text), and a memory deck
 * of the verses where the listed words first occur (memory verses, SM-2). A click on a lemma opens
 * the word study.
 */
import './wordlist.css';
import './texts';
import { useEffect, useMemo, useState } from 'react';
import { BookA, Brain, Download } from 'lucide-react';
import { api, inTauri } from '../../ipc/api';
import { wordListApi, type WordList } from '../../ipc/wordlist';
import { memoryApi } from '../../ipc/memory';
import { useLinks, useSettings } from '../../app/store';
import { useT } from '../../app/i18n';
import { errorText } from '../../app/userData';
import { confirmStep } from '../../app/confirm';
import { openPanel } from '../../app/workspaceApi';
import { parseReferenceHits } from '../../core/bibleref/query';
import { bookName } from '../../core/bibleref';
import { refLabel } from '../crossrefs/CrossrefsPanel';
import { dayNumber } from '../plans/plans';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { csvTable, deckAnchors, filterNumber, labelBounds, deckVersion, markdownTable, SCOPES, scopeRange, sortEntries, SORT_KEYS, strongLabel, type Scope, type SortKey } from './model';
import { FIND_ROOT } from '../../app/find/registry';

/** Rows rendered at once (the list can hold thousands; the export takes all). */
const SHOWN = 500;

export function WordListPanel(props: PanelProps) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const defaultVersion = useSettings((s) => s.defaultVersion);
  const [group] = usePanelGroup(props);
  const linked = useLinks((s) => (group ? s.passage[group] : (s.passage.A ?? null)));
  const setWord = useLinks((s) => s.setWord);
  const passage = linked ?? { book: 43, chapter: 1, verse: 1 };

  const [scope, setScope] = useState<Scope>('chapter');
  const [custom, setCustom] = useState('');
  const [maxTotal, setMaxTotal] = useState('');
  const [minCount, setMinCount] = useState('');
  const [sort, setSort] = useState<SortKey>('count');
  const [format, setFormat] = useState<'md' | 'csv'>('md');
  const [list, setList] = useState<WordList | null>(null);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);

  const customRange = useMemo(() => {
    const hit = custom.trim() ? parseReferenceHits(custom, lang)[0]?.ref : null;
    return hit ? { canonFrom: hit.canonFrom, canonTo: hit.verseFrom == null ? Math.max(hit.canonTo, Math.floor(hit.canonTo / 1000) * 1000 + 999) : hit.canonTo } : null;
  }, [custom, lang]);
  const range = scopeRange(scope, passage, customRange);
  const rangeKey = range ? `${range.canonFrom}-${range.canonTo}` : '';
  const maxField = filterNumber(maxTotal);
  const minField = filterNumber(minCount);
  const max = maxField.value;
  const min = minField.value;

  useEffect(() => {
    if (!range || !inTauri()) {
      setList(null);
      setLoading(false);
      return;
    }
    let live = true;
    setLoading(true);
    const timer = window.setTimeout(() => {
      wordListApi
        .list({ canonFrom: range.canonFrom, canonTo: range.canonTo, maxTotal: max, minCount: min, lang })
        .then((l) => {
          if (!live) return;
          setList(l);
          setMessage(null);
        })
        .catch((e: unknown) => live && setMessage({ text: errorText(e, t), error: true }))
        .finally(() => live && setLoading(false));
    }, 150);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `rangeKey` covers `range` by value
  }, [rangeKey, max, min, lang, t]);

  const sorted = useMemo(() => (list ? sortEntries(list.entries, sort) : []), [list, sort]);
  const testament = sorted.length > 0 && sorted.filter((e) => e.testament === 'NT').length * 2 >= sorted.length ? 'NT' : 'OT';
  const bookTitle = bookName(passage.book, lang) ?? String(passage.book);
  const rangeLabel = !range ? '' : scope === 'book' ? bookTitle : scope === 'chapter' ? `${bookTitle} ${passage.chapter}` : refLabel(...labelBounds(range), lang);
  const filterText = [max != null && t('wordlist.filter.maxText', { n: max, t: t(`wordlist.testament.${testament}`) }), min != null && t('wordlist.filter.minText', { n: min })].filter(Boolean).join(' · ');
  const ref = (id: number) => refLabel(id, id, lang);

  const exportList = async () => {
    try {
      const title = t('wordlist.exportTitle', { range: rangeLabel });
      const target = await api.pickSaveTarget(format, `${title}.${format}`);
      if (!target) return;
      const labels = {
        title,
        subtitle: [t('wordlist.summary', { lemmas: list?.lemmas ?? 0, words: list?.words ?? 0 }), filterText].filter(Boolean).join(' · '),
        ref,
        head: {
          lemma: t('wordlist.col.lemma'),
          translit: t('wordlist.col.translit'),
          gloss: t('wordlist.col.gloss'),
          strong: 'Strong',
          count: t('wordlist.col.count'),
          total: t('wordlist.col.total', { t: t(`wordlist.testament.${testament}`) }),
          first: t('wordlist.col.first'),
        },
      };
      const path = await api.saveTextFile(target.ticket, format, format === 'md' ? markdownTable(sorted, labels) : csvTable(sorted, labels));
      setMessage({ text: t('wordlist.saved', { path }) });
    } catch (e) {
      setMessage({ text: errorText(e, t), error: true });
    }
  };

  const makeDeck = async () => {
    try {
      const words = sorted.filter((e) => e.testament === testament);
      const installed = (await api.listVersions()).map((v) => v.code);
      const version = deckVersion(words, installed, defaultVersion);
      const anchors = deckAnchors(words);
      const deck = t('wordlist.deckName', { range: rangeLabel });
      // Up to 50 verses at once: asked first (native dialog, never window.confirm).
      if (!(await confirmStep(t('wordlist.deckConfirm', { n: anchors.length, deck, version }), t('wordlist.deck')))) return;
      const day = dayNumber(new Date());
      let added = 0;
      let failure: unknown = null;
      for (const a of anchors) {
        try {
          await memoryApi.add(a, version, deck, day);
          added += 1;
        } catch (e) {
          // A verse already in the deck is skipped; the error is shown if nothing was added.
          failure = e;
        }
      }
      setMessage(added === 0 && failure ? { text: errorText(failure, t), error: true } : { text: t('wordlist.deckMade', { n: added, deck, version }) });
    } catch (e) {
      setMessage({ text: errorText(e, t), error: true });
    }
  };

  const openWord = (e: (typeof sorted)[number]) => {
    setWord(group ?? 'A', { testament: e.testament, strong: e.strong, canonId: e.first });
    openPanel('wordstudy', {}, { reuse: true });
  };

  return (
    <div className="panel wl-panel">
      <PanelHeader props={props}>
        <BookA size={15} aria-hidden />
        <span className="panel-title">{t('panel.wordlist')}</span>
        {rangeLabel && <span className="muted wl-small">{rangeLabel}</span>}
      </PanelHeader>
      <div className="wl-bar">
        <select value={scope} onChange={(e) => setScope(e.target.value as Scope)} aria-label={t('wordlist.scope')}>
          {SCOPES.map((s) => (
            <option key={s} value={s}>
              {t(`wordlist.scope.${s}`)}
            </option>
          ))}
        </select>
        {scope === 'custom' && (
          <input
            type="text"
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            placeholder={t('wordlist.customHint')}
            aria-label={t('wordlist.scope.custom')}
            aria-invalid={custom.trim() !== '' && !customRange}
          />
        )}
        <label>
          {t('wordlist.filter.max', { t: t(`wordlist.testament.${testament}`) })}
          <input type="number" min={1} value={maxTotal} onChange={(e) => setMaxTotal(e.target.value)} placeholder="∞" aria-invalid={maxField.invalid || undefined} />
        </label>
        <label>
          {t('wordlist.filter.min')}
          <input type="number" min={1} value={minCount} onChange={(e) => setMinCount(e.target.value)} placeholder="1" aria-invalid={minField.invalid || undefined} />
        </label>
        <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)} aria-label={t('wordlist.sort')}>
          {SORT_KEYS.map((k) => (
            <option key={k} value={k}>
              {t(`wordlist.sort.${k}`)}
            </option>
          ))}
        </select>
      </div>
      <div className="wl-bar">
        <span className="wl-sum" role="status">
          {list ? t('wordlist.summary', { lemmas: list.lemmas, words: list.words }) : ''}
          {list && list.entries.length !== list.lemmas ? ` · ${t('wordlist.shown', { n: list.entries.length })}` : ''}
          {loading ? ' …' : ''}
        </span>
        <span className="wl-grow" />
        <select value={format} onChange={(e) => setFormat(e.target.value as 'md' | 'csv')} aria-label={t('wordlist.format')}>
          <option value="md">Markdown</option>
          <option value="csv">CSV</option>
        </select>
        <button type="button" className="wl-btn" onClick={() => void exportList()} disabled={sorted.length === 0}>
          <Download size={14} aria-hidden /> {t('wordlist.export')}
        </button>
        <button type="button" className="wl-btn" onClick={() => void makeDeck()} disabled={sorted.length === 0} title={t('wordlist.deckHint')}>
          <Brain size={14} aria-hidden /> {t('wordlist.deck')}
        </button>
      </div>
      {(maxField.invalid || minField.invalid) && (
        <p className="wl-msg error" role="status">
          {t('wordlist.filter.invalid')}
        </p>
      )}
      {message && (
        <p className={`wl-msg${message.error ? ' error' : ''}`} role="status">
          {message.text}
        </p>
      )}
      {!inTauri() && <p className="muted wl-msg">{t('wordlist.unavailable')}</p>}
      {list && sorted.length === 0 && !loading && <p className="muted wl-msg">{t('wordlist.empty')}</p>}
      {sorted.length > 0 && (
        <div className="wl-scroll" {...FIND_ROOT}>
          <table className="wl-table">
            <thead>
              <tr>
                <th scope="col">{t('wordlist.col.lemma')}</th>
                <th scope="col">{t('wordlist.col.gloss')}</th>
                <th scope="col">Strong</th>
                <th scope="col" className="num">
                  {t('wordlist.col.count')}
                </th>
                <th scope="col" className="num">
                  {t('wordlist.col.total', { t: t(`wordlist.testament.${testament}`) })}
                </th>
                <th scope="col">{t('wordlist.col.first')}</th>
              </tr>
            </thead>
            <tbody>
              {sorted.slice(0, SHOWN).map((e) => (
                <tr key={`${e.testament}${e.strong}`}>
                  <td>
                    <button type="button" className="wl-lemma" lang={e.testament === 'NT' ? 'grc' : 'hbo'} onClick={() => openWord(e)} title={t('wordlist.open')}>
                      {e.lemma ?? strongLabel(e)}
                    </button>
                    {e.translit && <span className="wl-translit">{e.translit}</span>}
                  </td>
                  <td className={e.gloss?.fallback ? 'wl-fallback' : undefined} lang={e.gloss?.lang}>
                    {e.gloss?.text ?? ''}
                  </td>
                  <td className="wl-strong">{strongLabel(e)}</td>
                  <td className="num">{e.count}</td>
                  <td className="num">{e.total}</td>
                  <td className="wl-first">{ref(e.first)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {sorted.length > SHOWN && <p className="muted wl-msg">{t('wordlist.more', { n: sorted.length - SHOWN })}</p>}
        </div>
      )}
    </div>
  );
}
