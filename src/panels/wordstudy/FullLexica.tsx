/**
 * Full open lexica in word study (V040 feature 5, ADR 0006): Abbott-Smith and LSJ for Greek, BDB
 * for Hebrew (the abridged Open Scriptures BDB where BDB marks no entry), keyed by Strong number,
 * with a search over all of them. Loaded lazily (own chunk, data only when the section is open);
 * entries arrive as rich text and render through `RichText`, never as HTML. Every dataset shows
 * its licence and attribution next to its entries.
 */
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Search } from 'lucide-react';
import { api, type FullLexEntry, type FullLexHit, type FullLexica as FullLexicaData, type OpenDataset, type Testament } from '../../ipc/api';
import type { LinkGroup } from '../../app/store';
import { useT } from '../../app/i18n';
import { RichText } from '../modules/RichText';
import { coverageNote, datasetShort, firstTab, parseStrong } from './fullLexicaModel';
import './fullLexicaTexts';

function langOf(dataset: string): string {
  return dataset.startsWith('bdb') ? 'he' : 'grc';
}

function Entry({ entry, group }: { entry: FullLexEntry; group: LinkGroup | null }) {
  const t = useT();
  const [shown, setShown] = useState(entry);
  const [busy, setBusy] = useState(false);
  useEffect(() => setShown(entry), [entry]);
  const whole = () => {
    setBusy(true);
    api
      .openLexiconEntry(entry.id)
      .then((e) => e && setShown(e))
      .catch(() => undefined)
      .finally(() => setBusy(false));
  };
  const hebrew = langOf(entry.dataset) === 'he';
  return (
    <article className="ws-lex-entry">
      <header className="ws-lex-head">
        <span className={`ws-lex-word ${hebrew ? 'hebrew' : 'greek'}`} lang={langOf(entry.dataset)} dir={hebrew ? 'rtl' : undefined}>
          {entry.headword}
        </span>
        {entry.translit && <span className="ws-translit">{entry.translit}</span>}
      </header>
      {/* English text with Greek/Hebrew inside; references and Strong numbers are links. */}
      <RichText body={shown.body} group={group} lang="en" className="ws-lex-body" />
      {shown.part && (
        <button type="button" className="ws-more" disabled={busy} onClick={whole}>
          {t('wordstudy.lexica.whole')}
        </button>
      )}
      {shown.truncated && <p className="ws-hint">{t('wordstudy.lexica.truncated')}</p>}
    </article>
  );
}

function Credit({ license, attribution }: { license: string; attribution: string }) {
  const t = useT();
  return (
    <p className="ws-lex-credit">
      {t('wordstudy.lexica.credit', { license })} {attribution}
    </p>
  );
}

function SearchBox({ group, onStudy }: { group: LinkGroup | null; onStudy: (testament: Testament, number: number) => void }) {
  const t = useT();
  const inputId = useId();
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<FullLexHit[] | null>(null);
  const [entry, setEntry] = useState<FullLexEntry | null>(null);
  /** A failed search or entry is an error, never "no hits". */
  const [failed, setFailed] = useState(false);
  const [licences, setLicences] = useState<OpenDataset[]>([]);
  /** Number of the latest search and entry request: a late answer to an older one is dropped. */
  const searchSeq = useRef(0);
  const entrySeq = useRef(0);
  useEffect(() => {
    api.openDataLicenses().then(setLicences).catch(() => setLicences([]));
  }, []);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const q = query.trim();
    const n = ++searchSeq.current;
    entrySeq.current++;
    setEntry(null);
    setFailed(false);
    if (!q) {
      setHits(null);
      return;
    }
    api
      .openLexicaSearch(q, 30)
      .then((h) => n === searchSeq.current && setHits(h))
      .catch(() => {
        if (n !== searchSeq.current) return;
        setHits(null);
        setFailed(true);
      });
  };
  const open = (id: number) => {
    const n = ++entrySeq.current;
    setFailed(false);
    api
      .openLexiconEntry(id)
      .then((e) => n === entrySeq.current && setEntry(e))
      .catch(() => {
        if (n !== entrySeq.current) return;
        setEntry(null);
        setFailed(true);
      });
  };
  const licence = entry ? licences.find((l) => l.dataset === entry.dataset) : undefined;
  return (
    <div className="ws-lex-search">
      <form className="ws-lex-form" role="search" onSubmit={submit}>
        <label htmlFor={inputId} className="ws-hint">
          {t('wordstudy.lexica.search')}
        </label>
        <input id={inputId} type="search" value={query} maxLength={200} placeholder={t('wordstudy.lexica.searchPlaceholder')} onChange={(e) => setQuery(e.target.value)} />
        <button type="submit" className="icon-btn" title={t('wordstudy.lexica.search')} aria-label={t('wordstudy.lexica.search')}>
          <Search size={15} aria-hidden />
        </button>
      </form>
      {failed && <p className="error">{t('wordstudy.lexica.searchError')}</p>}
      {hits && hits.length === 0 && <p className="muted">{t('wordstudy.lexica.noHits')}</p>}
      {hits && hits.length > 0 && (
        <ul className="ws-lex-hits">
          {hits.map((h) => (
            <li key={h.id}>
              <button type="button" className="ws-lex-hit" onClick={() => open(h.id)}>
                <span className={langOf(h.dataset) === 'he' ? 'hebrew' : 'greek'} lang={langOf(h.dataset)}>
                  {h.headword}
                </span>
                <span className="ws-lex-hit-src">{datasetShort(h.dataset)}</span>
              </button>
              {h.strongs.map((s) => {
                const p = parseStrong(s);
                return p ? (
                  <button key={s} type="button" className="ws-chip" title={t('wordstudy.lexica.study', { strong: s })} onClick={() => onStudy(p.testament, p.number)}>
                    {s}
                  </button>
                ) : null;
              })}
            </li>
          ))}
        </ul>
      )}
      {entry && (
        <div className="ws-lex-found">
          <Entry entry={entry} group={group} />
          {licence && <Credit license={licence.license} attribution={licence.attribution} />}
        </div>
      )}
    </div>
  );
}

export default function FullLexica({
  testament,
  strong,
  group,
  onStudy,
}: {
  testament: Testament;
  strong: number;
  group: LinkGroup | null;
  onStudy: (testament: Testament, number: number) => void;
}) {
  const t = useT();
  const [data, setData] = useState<FullLexicaData | null>(null);
  const [error, setError] = useState(false);
  const [tab, setTab] = useState<string | null>(null);
  const tabsId = useId();
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    setData(null);
    setError(false);
    let live = true;
    api
      .openLexica(testament, strong)
      .then((d) => {
        if (!live) return;
        setData(d);
        setTab(firstTab(d.datasets));
      })
      .catch(() => live && setError(true));
    return () => {
      live = false;
    };
  }, [testament, strong]);

  if (error) return <p className="muted">{t('wordstudy.lexica.error')}</p>;
  if (!data) return <p className="muted">{t('wordstudy.loading')}</p>;
  if (!data.available) return <p className="muted">{t('wordstudy.lexica.missing')}</p>;
  const label = `${testament === 'OT' ? 'H' : 'G'}${strong}`;
  const active = data.datasets.find((d) => d.dataset === tab) ?? data.datasets[0];
  const note = active ? coverageNote(active.dataset, testament) : null;
  /** Arrow keys, Home and End move between the tabs (WAI-ARIA tabs, automatic activation). */
  const onTabKey = (e: KeyboardEvent, i: number) => {
    const n = data.datasets.length;
    const to = e.key === 'ArrowRight' ? (i + 1) % n : e.key === 'ArrowLeft' ? (i + n - 1) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    setTab(data.datasets[to]!.dataset);
    tabRefs.current[to]?.focus();
  };

  return (
    <div className="ws-lexica">
      <div className="ws-lex-tabs" role="tablist" aria-label={t('wordstudy.section.lexica')}>
        {data.datasets.map((d, i) => (
          <button
            key={d.dataset}
            ref={(el) => {
              tabRefs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`${tabsId}-${d.dataset}`}
            tabIndex={d.dataset === active?.dataset ? 0 : -1}
            onKeyDown={(e) => onTabKey(e, i)}
            aria-selected={d.dataset === active?.dataset}
            aria-controls={`${tabsId}-panel`}
            className={`ws-lex-tab${d.dataset === active?.dataset ? ' on' : ''}`}
            title={d.title}
            onClick={() => setTab(d.dataset)}
          >
            {datasetShort(d.dataset)} <span className="ws-lex-n">{d.entries.length}</span>
          </button>
        ))}
      </div>
      {active && (
        <div id={`${tabsId}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${active.dataset}`}>
          <p className="ws-hint">
            {active.title}
            {note && ` · ${t(note.key, { pct: note.pct })}`}
          </p>
          {active.entries.length === 0 && <p className="muted">{t('wordstudy.lexica.none', { lexicon: datasetShort(active.dataset), strong: label })}</p>}
          {active.entries.map((e) => (
            <Entry key={e.id} entry={e} group={group} />
          ))}
          {active.more && <p className="ws-hint">{t('wordstudy.lexica.more')}</p>}
          <Credit license={active.license} attribution={active.attribution} />
        </div>
      )}
      <SearchBox group={group} onStudy={onStudy} />
    </div>
  );
}
