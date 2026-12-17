/**
 * Entity pages v1 (FEATURES L48, L61, B27): one lookup page for a word, an author, a work or a Bible
 * book, built from our own data. Params `{ kind, id, nav }` (`openEntity` in `app/workspaceApi.ts`);
 * the panel keeps a small back history of the pages opened in it.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, BookOpen, ChartColumn, Library, MessageCircleQuestion } from 'lucide-react';
import { api, entityApi, type LexiconEntry, type WordStudy, type WorksResult } from '../../ipc/api';
import type { AuthorPage, BookPage, CitedVerse, WordPage, WorkPage } from '../../ipc/entity';
import { useT, type UiLang } from '../../app/i18n';
import { useLinks, useSettings, type LinkGroup } from '../../app/store';
import { openEntity, openPanel, openWork } from '../../app/workspaceApi';
import { refAttrs } from '../../app/RefHoverCard';
import { bookGroupOf, bookName } from '../../core/bibleref';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { entryText } from '../lexicon/entryText';
import { LangBadge } from '../lexicon/LangBadge';
import { BREAK, definitionRuns } from '../lexicon/lexiconMarkup';
import { bibleVersionForLang, passageOf, refLabel } from '../work/refs';
import { BookStrip } from './BookStrip';
import { AuthorFingerprint } from './AuthorFingerprint';
import { askAbout } from '../answer/askScope';
import { parseEntity, type EntityRef } from './entityRef';
import './texts';
import './entity.css';
import { errorText } from '../../app/userData';
import { FIND_ROOT } from '../../app/find/registry';
import { instantAttrs } from '../../app/instantTargets';

const HISTORY_MAX = 30;

export function EntityPanel(props: PanelProps) {
  const t = useT();
  const current = parseEntity(props.params.kind, props.params.id);
  const currentKey = current ? `${current.kind}:${current.id}` : null;
  const nav = props.params.nav;
  const history = useRef<EntityRef[]>([]);
  const last = useRef<string | null>(null);
  const [, force] = useState(0);

  // Remember where we came from whenever a new page is opened in this panel.
  useEffect(() => {
    const key = currentKey;
    if (last.current && key && last.current !== key) {
      const [kind, ...rest] = last.current.split(':');
      const prev = parseEntity(kind, rest.join(':'));
      if (prev) history.current = [...history.current, prev].slice(-HISTORY_MAX);
      force((n) => n + 1);
    }
    last.current = key;
  }, [currentKey, nav]);

  const back = () => {
    const prev = history.current.at(-1);
    if (!prev) return;
    history.current = history.current.slice(0, -1);
    last.current = `${prev.kind}:${prev.id}`;
    props.api.updateParameters({ ...props.params, kind: prev.kind, id: String(prev.id), nav: Date.now() });
  };

  return (
    <div className="panel entity">
      <PanelHeader props={props}>
        <button type="button" className="icon-btn" onClick={back} disabled={history.current.length === 0} aria-label={t('entity.back')} title={t('entity.back')}>
          <ArrowLeft size={16} />
        </button>
        {current && <span className="en-kind">{t(`entity.kind.${current.kind}`)}</span>}
      </PanelHeader>
      <div className="en-body" {...FIND_ROOT}>
        {!current && <p className="muted en-pad">{t('entity.empty')}</p>}
        {current?.kind === 'word' && <WordView testament={current.testament} number={current.number} props={props} />}
        {current?.kind === 'author' && <AuthorView name={current.id} props={props} />}
        {current?.kind === 'work' && <WorkView workId={current.number} props={props} />}
        {current?.kind === 'book' && <BookView book={current.number} props={props} />}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Shared pieces

function useLoad<T>(load: () => Promise<T>, deps: unknown[]): { data: T | null; error: string | null } {
  const t = useT();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setData(null);
    setError(null);
    load()
      .then((d) => alive && setData(d))
      .catch((e) => alive && setError(errorText(e, t)));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the caller passes the deps of `load` (useEffect-like contract)
  }, deps);
  return { data, error };
}

function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="en-stat">
      <span className="en-stat-value">{value}</span>
      <span className="en-stat-label">{label}</span>
    </div>
  );
}

function Block({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="en-block">
      <h3 className="en-block-title">{title}</h3>
      {hint && <p className="en-hint">{hint}</p>}
      {children}
    </section>
  );
}

function Status({ error }: { error: string | null }) {
  const t = useT();
  return error ? <p className="error en-pad">{error}</p> : <p className="muted en-pad">{t('entity.loading')}</p>;
}

/** Verse list with hover cards; click moves the panel's link group to the verse. */
function VerseList({ verses, props, uiLang, meta }: { verses: CitedVerse[]; props: PanelProps; uiLang: UiLang; meta: (v: CitedVerse) => string }) {
  const t = useT();
  const [group] = usePanelGroup(props);
  const setPassage = useLinks((s) => s.setPassage);
  if (verses.length === 0) return <p className="muted">{t('entity.none')}</p>;
  return (
    <ol className="en-verses">
      {verses.map((v) => (
        <li key={v.canonId}>
          <button type="button" className="en-verse" onClick={() => setPassage(group ?? 'A', passageOf(v.canonId, v.canonId))}>
            <span className="en-verse-head">
              <span className="en-verse-ref" {...refAttrs(v.canonId, v.canonId, group)}>
                {refLabel(v.canonId, v.canonId, uiLang)}
              </span>
              <span className="en-verse-meta">{meta(v)}</span>
            </span>
            <span className="en-verse-text">{v.text}</span>
          </button>
        </li>
      ))}
    </ol>
  );
}

const fmt = (n: number, ui: UiLang) => n.toLocaleString(ui === 'de' ? 'de-DE' : ui === 'pl' ? 'pl-PL' : 'en-US');

// ---------------------------------------------------------------------------------------------
// Word page: summary of the word study, top verses, Socinian discussion

function WordView({ testament, number, props }: { testament: 'OT' | 'NT'; number: number; props: PanelProps }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [group] = usePanelGroup(props);
  const setWord = useLinks((s) => s.setWord);
  const lang = uiLang === 'en' ? 'en' : 'de';
  const version = bibleVersionForLang(uiLang);
  const page = useLoad<[LexiconEntry | null, WordStudy, WordPage, WorksResult]>(
    () =>
      Promise.all([
        api.lexiconEntry(testament, number, uiLang),
        api.wordStudy(testament, number),
        entityApi.word(testament, number, lang, version),
        api.wordWorks(testament, number, lang),
      ]),
    [testament, number, lang, uiLang, version],
  );
  if (!page.data) return <Status error={page.error} />;
  const [entry, study, word, works] = page.data;
  const text = entry ? entryText(entry) : null;
  const id = `${testament === 'OT' ? 'H' : 'G'}${number}`;
  const topBooks = [...study.books].sort((a, b) => b.n - a.n).slice(0, 8);
  const study_ = () => {
    setWord(group ?? 'A', { testament, strong: number });
    openPanel('wordstudy', { group: group ?? 'A' }, { reuse: true });
  };

  return (
    <article className="en-page">
      <header className="en-title">
        <h2 className={testament === 'OT' ? 'hebrew' : undefined}>{entry?.lemma ?? id}</h2>
        <p className="en-sub">
          {entry?.translit && <em>{entry.translit}</em>} <span className="en-code">{id}</span>
        </p>
        {text?.gloss && (
          <p className="en-lead">
            {text.gloss.text}
            <LangBadge text={text.gloss} />
          </p>
        )}
      </header>
      <div className="en-stats">
        <Stat label={t('entity.occurrences')} value={fmt(study.total, uiLang)} />
        <Stat label={t('entity.verses')} value={fmt(study.verses, uiLang)} />
        <Stat label={t('entity.books')} value={study.books.length} />
        <Stat label={t('entity.works')} value={works.works.length + works.moreWorks} />
      </div>
      <div className="en-actions">
        <button type="button" className="en-btn" onClick={study_}>
          <ChartColumn size={15} aria-hidden="true" /> {t('entity.openStudy')}
        </button>
      </div>
      {text?.def && (
        <Block title={t('entity.word.meaning')}>
          {text.def.fallback && <p className="muted">{t('lexicon.fallback', { lang: t(`lexicon.lang.${text.def.lang}`) })}</p>}
          <Definition html={text.def.text} testament={testament} group={group} />
        </Block>
      )}
      <Block title={t('entity.word.books')}>
        <div className="en-chips">
          {topBooks.map((b) => (
            <button key={b.book} type="button" className="en-chip" onClick={() => openEntity('book', b.book)} {...instantAttrs('book', b.book)}>
              {bookName(b.book, uiLang)} <span className="en-chip-n">{b.n}</span>
            </button>
          ))}
        </div>
      </Block>
      <Block title={t('entity.word.topVerses')} hint={t('entity.word.topVerses.hint')}>
        <VerseList verses={word.topVerses} props={props} uiLang={uiLang} meta={(v) => t('entity.citedWorks', { n: v.refs, w: v.works })} />
      </Block>
      <Block title={t('entity.word.works')} hint={t('entity.word.works.summary', { refs: works.totalRefs, works: works.works.length + works.moreWorks })}>
        <ul className="en-works">
          {works.works.slice(0, 10).map((w) => (
            <li key={w.workId}>
              <button type="button" className="en-work" onClick={() => openEntity('work', w.workId)} {...instantAttrs('work', w.workId)}>
                <span className="en-work-title">{w.title}</span>
                <span className="en-work-meta">
                  {[w.author, w.year].filter(Boolean).join(' · ')} · {t('entity.cited', { n: w.refs })}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </Block>
    </article>
  );
}

/** Lexicon definition with clickable Strong links and hover cards on Bible references; folds when long. */
function Definition({ html, testament, group }: { html: string; testament: 'OT' | 'NT'; group: LinkGroup | null }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const runs = definitionRuns(html, testament);
  const long = html.length > 900;
  return (
    <div className={`en-def${long && !open ? ' folded' : ''}`}>
      <p>
        {runs.map((r, i) => {
          if (r.text === BREAK) return <br key={i} />;
          const cls = [r.bold && 'b', r.italic && 'it'].filter(Boolean).join(' ') || undefined;
          if (r.link?.kind === 'strong') {
            const id = `${r.link.testament === 'OT' ? 'H' : 'G'}${r.link.number}`;
            return (
              <button key={i} type="button" className="en-inline" onClick={() => openEntity('word', id)} {...instantAttrs('word', id)}>
                {r.text}
              </button>
            );
          }
          if (r.link?.kind === 'passage') {
            return (
              <span key={i} className="en-ref" {...refAttrs(r.link.canonFrom, r.link.canonTo, group)}>
                {r.text}
              </span>
            );
          }
          return (
            <span key={i} className={cls}>
              {r.text}
            </span>
          );
        })}
      </p>
      {long && (
        <button type="button" className="en-more" onClick={() => setOpen((o) => !o)}>
          {t(open ? 'entity.less' : 'entity.more')}
        </button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Author page: works, dates, citations per Bible book, citation fingerprint (B11)

function AuthorView({ name, props }: { name: string; props: PanelProps }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const page = useLoad<AuthorPage>(() => entityApi.author(name), [name]);
  if (!page.data) return <Status error={page.error} />;
  const a = page.data;
  const years = a.yearFrom != null ? (a.yearFrom === a.yearTo ? String(a.yearFrom) : `${a.yearFrom}–${a.yearTo}`) : '–';
  return (
    <article className="en-page">
      <header className="en-title">
        <h2>{a.name}</h2>
      </header>
      <div className="en-stats">
        <Stat label={t('entity.works')} value={a.works.length} />
        <Stat label={t('entity.years')} value={years} />
        <Stat label={t('entity.refs')} value={fmt(a.totalRefs, uiLang)} />
        <Stat label={t('entity.books')} value={a.books.length} />
      </div>
      <div className="en-actions">
        <button type="button" className="en-btn quiet en-ask" onClick={() => askAbout({ kind: 'author', author: a.name }, a.name)}>
          <MessageCircleQuestion size={15} aria-hidden="true" /> {t('answer.askAuthor')}
        </button>
      </div>
      <Block title={t('entity.chart.books')} hint={t('entity.chart.hint')}>
        <BookStrip books={a.books} uiLang={uiLang} onBook={(b) => openEntity('book', b)} />
      </Block>
      <Block title={t('entity.fp.title')} hint={t('entity.fp.hint')}>
        <AuthorFingerprint name={a.name} props={props} />
      </Block>
      <Block title={t('entity.author.works')}>
        <ul className="en-works">
          {a.works.map((w) => (
            <li key={w.id}>
              <button type="button" className="en-work" onClick={() => openEntity('work', w.id)} {...instantAttrs('work', w.id)}>
                <span className="en-work-title">{w.title}</span>
                <span className="en-work-meta">{[w.yearOrig, w.lang.toUpperCase(), w.edition].filter(Boolean).join(' · ')}</span>
              </button>
            </li>
          ))}
        </ul>
      </Block>
    </article>
  );
}

// ---------------------------------------------------------------------------------------------
// Work page: TOC summary, cited Bible books (B11), most cited verses

function WorkView({ workId, props }: { workId: number; props: PanelProps }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const page = useLoad<WorkPage>(() => entityApi.work(workId, bibleVersionForLang(uiLang)), [workId, uiLang]);
  if (!page.data) return <Status error={page.error} />;
  const w = page.data;
  return (
    <article className="en-page">
      <header className="en-title">
        <h2>{w.work.title}</h2>
        {w.work.author && (
          <p className="en-sub">
            <button type="button" className="en-inline" onClick={() => openEntity('author', w.work.author!)} {...instantAttrs('author', w.work.author!)}>
              {w.work.author}
            </button>
            {w.work.yearOrig != null && <> · {w.work.yearOrig}</>}
          </p>
        )}
      </header>
      <div className="en-stats">
        <Stat label={t('entity.lang')} value={w.work.lang.toUpperCase()} />
        <Stat label={t('entity.sections')} value={w.sectionCount} />
        <Stat label={t('entity.refs')} value={fmt(w.totalRefs, uiLang)} />
        <Stat label={t('entity.books')} value={w.books.length} />
      </div>
      <div className="en-actions">
        <button type="button" className="en-btn" onClick={() => openWork(w.work.id)}>
          <BookOpen size={15} aria-hidden="true" /> {t('entity.openWork')}
        </button>
        <button type="button" className="en-btn quiet en-ask" onClick={() => askAbout({ kind: 'work', workId: w.work.id }, w.work.title)}>
          <MessageCircleQuestion size={15} aria-hidden="true" /> {t('answer.askWork')}
        </button>
        {w.editions.length > 0 && (
          <span className="en-editions">
            {t('entity.work.editions')}{' '}
            {w.editions.map((e) => (
              <button key={e.id} type="button" className="en-chip small" onClick={() => openEntity('work', e.id)} title={e.title}>
                {e.lang.toUpperCase()}
              </button>
            ))}
          </span>
        )}
      </div>
      <Block title={t('entity.chart.books')} hint={t('entity.chart.hint')}>
        <BookStrip books={w.books} uiLang={uiLang} onBook={(b) => openEntity('book', b)} />
      </Block>
      <Block title={t('entity.work.topVerses')}>
        <VerseList verses={w.topVerses} props={props} uiLang={uiLang} meta={(v) => t('entity.cited', { n: v.refs })} />
      </Block>
      <Block title={t('entity.work.toc')}>
        <ol className="en-toc">
          {w.toc.map((s) => (
            <li key={s.id}>
              <button type="button" onClick={() => openPanel('work', { workId: w.work.id, sectionId: s.id, blockId: null, nav: Date.now() }, { reuse: true })}>
                {s.title || '…'}
              </button>
            </li>
          ))}
        </ol>
        {w.sectionCount > w.toc.length && <p className="en-hint">{t('entity.work.tocMore', { n: w.sectionCount })}</p>}
      </Block>
    </article>
  );
}

// ---------------------------------------------------------------------------------------------
// Book page (L61, B27): statistics, outline, characteristic words, most-cited verses and works

function BookView({ book, props }: { book: number; props: PanelProps }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [group] = usePanelGroup(props);
  const setPassage = useLinks((s) => s.setPassage);
  const lang = uiLang === 'en' ? 'en' : 'de';
  const page = useLoad<BookPage>(() => entityApi.book(book, lang, bibleVersionForLang(uiLang)), [book, lang, uiLang]);
  if (!page.data) return <Status error={page.error} />;
  const b = page.data;
  const name = bookName(book, uiLang) ?? String(book);
  const g = bookGroupOf(book);
  const outline = b.outline.items.filter((i) => i.level === 1);
  const go = (canonId: number) => setPassage(group ?? 'A', passageOf(canonId, canonId));
  return (
    <article className="en-page">
      <header className="en-title">
        <h2>{name}</h2>
        <p className="en-sub">
          {t(`entity.${book >= 40 ? 'NT' : 'OT'}`)}
          {g && <> · {t(`entity.group.${g.id}`)}</>}
        </p>
      </header>
      <div className="en-stats">
        <Stat label={t('entity.chapters')} value={b.chapters} />
        <Stat label={t('entity.verses')} value={fmt(b.verses, uiLang)} />
        <Stat label={t('entity.words')} value={fmt(b.words, uiLang)} />
        <Stat label={t('entity.refs')} value={fmt(b.totalRefs, uiLang)} />
      </div>
      <div className="en-actions">
        <button type="button" className="en-btn" onClick={() => go(book * 1_000_000 + 1001)}>
          <BookOpen size={15} aria-hidden="true" /> {t('entity.openReader')}
        </button>
        <button type="button" className="en-btn quiet" onClick={() => openPanel('explore', {}, { reuse: true })}>
          <Library size={15} aria-hidden="true" /> {t('panel.explore')}
        </button>
      </div>
      <Block title={t('entity.book.outline')} hint={b.outline.version ? t('entity.book.outline.source', { version: b.outline.version }) : undefined}>
        {outline.length === 0 && <p className="muted">{t('entity.book.outline.none')}</p>}
        <ol className="en-outline">
          {outline.map((it, i) => (
            <li key={i}>
              <button type="button" onClick={() => go(it.canonId)} {...refAttrs(it.canonId, it.canonId, group)}>
                <span className="en-ol-ref">
                  {it.chapter}
                  {uiLang === 'de' ? ',' : ':'}
                  {Math.max(1, it.verse)}
                </span>
                <span>{it.text}</span>
              </button>
            </li>
          ))}
        </ol>
      </Block>
      <Block title={t('entity.book.keywords')} hint={t('entity.book.keywords.hint')}>
        <div className="en-kws">
          {b.keywords.map((k) => (
            <button key={`${k.testament}${k.strong}`} type="button" className="en-kw" onClick={() => openEntity('word', `${k.testament === 'OT' ? 'H' : 'G'}${k.strong}`)} {...instantAttrs('word', `${k.testament === 'OT' ? 'H' : 'G'}${k.strong}`)}>
              <span className={`en-kw-lemma${k.testament === 'OT' ? ' hebrew' : ''}`}>{k.lemma ?? k.strong}</span>
              <span className="en-kw-gloss">
                {k.gloss?.text ?? ''}
                <LangBadge text={k.gloss} />
              </span>
              <span className="en-kw-meta">{t('entity.book.inBook', { n: k.inBook, total: k.total })}</span>
            </button>
          ))}
        </div>
      </Block>
      <Block title={t('entity.book.topVerses')} hint={t('entity.book.refs', { n: fmt(b.totalRefs, uiLang), lang: b.lang.toUpperCase() })}>
        <VerseList verses={b.topVerses} props={props} uiLang={uiLang} meta={(v) => t('entity.citedWorks', { n: v.refs, w: v.works })} />
      </Block>
      <Block title={t('entity.book.topWorks')}>
        <ul className="en-works">
          {b.topWorks.map((w) => (
            <li key={w.workId}>
              <button type="button" className="en-work" onClick={() => openEntity('work', w.workId)} {...instantAttrs('work', w.workId)}>
                <span className="en-work-title">{w.title}</span>
                <span className="en-work-meta">
                  {w.author ? `${w.author} · ` : ''}
                  {t('entity.cited', { n: w.refs })}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </Block>
    </article>
  );
}

