/**
 * Details cards for words, authors, works, Bible books and dispute dossiers (feature 08 gaps), shown by
 * the one hover host (`RefHoverCard.tsx`) with the same delay, keys and placement as the passage
 * cards. Bounded and free data only: a lexicon summary (`instant_word`), catalogue metadata of a
 * work or author (`entity_work`/`entity_author`; their verse lists and contents stay on the entity
 * page), the local book table and the app's own dossier question. No text of the protected works.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { BookOpen, ChartColumn, FileText, Gavel, Library } from 'lucide-react';
import { entityApi, instantApi, type AuthorPage, type InstantWord, type WorkPage } from '../ipc/api';
import { bookName, chapterCount } from '../core/bibleref';
import { bibleVersionForLang } from '../panels/work/refs';
import { dossierById } from '../panels/slides/dossiers';
import { strongLabel } from '../panels/reader/words';
import { addTexts, useT, type UiLang } from './i18n';
import { useLinks, useSettings } from './store';
import { openDossier, openEntity, openPanel, openWork } from './workspaceApi';
import type { InstantTarget } from './instantTargets';

addTexts({
  de: {
    'instantCard.kind.word': 'Wort',
    'instantCard.kind.author': 'Autor',
    'instantCard.kind.work': 'Werk',
    'instantCard.kind.book': 'Bibelbuch',
    'instantCard.kind.dossier': 'Streitstelle',
    'instantCard.count': '{n}× in der Bibel',
    'instantCard.works': 'Werke: {n}',
    'instantCard.refs': 'Bibelstellen: {n}',
    'instantCard.sections': 'Abschnitte: {n}',
    'instantCard.chapters': 'Kapitel: {n}',
    'instantCard.study': 'Wortstudie',
    'instantCard.page': 'Seite öffnen',
    'instantCard.openWork': 'Werk öffnen',
    'instantCard.openBook': 'Im Leser öffnen',
    'instantCard.openDossier': 'Streitstelle öffnen',
    'instantCard.none': 'Keine Angaben',
    'instantCard.keys': 'Details zum Element im Fokus zeigen',
  },
  en: {
    'instantCard.kind.word': 'Word',
    'instantCard.kind.author': 'Author',
    'instantCard.kind.work': 'Work',
    'instantCard.kind.book': 'Bible book',
    'instantCard.kind.dossier': 'Dispute dossier',
    'instantCard.count': '{n}× in the Bible',
    'instantCard.works': 'Works: {n}',
    'instantCard.refs': 'Bible references: {n}',
    'instantCard.sections': 'Sections: {n}',
    'instantCard.chapters': 'Chapters: {n}',
    'instantCard.study': 'Word study',
    'instantCard.page': 'Open page',
    'instantCard.openWork': 'Open work',
    'instantCard.openBook': 'Open in reader',
    'instantCard.openDossier': 'Open dossier',
    'instantCard.none': 'No details',
    'instantCard.keys': 'Show details of the focused item',
  },
  pl: {
    'instantCard.kind.word': 'Słowo',
    'instantCard.kind.author': 'Autor',
    'instantCard.kind.work': 'Dzieło',
    'instantCard.kind.book': 'Księga biblijna',
    'instantCard.kind.dossier': 'Miejsce sporne',
    'instantCard.count': '{n}× w Biblii',
    'instantCard.works': 'Dzieła: {n}',
    'instantCard.refs': 'Odniesienia biblijne: {n}',
    'instantCard.sections': 'Sekcje: {n}',
    'instantCard.chapters': 'Rozdziały: {n}',
    'instantCard.study': 'Studium słowa',
    'instantCard.page': 'Otwórz stronę',
    'instantCard.openWork': 'Otwórz dzieło',
    'instantCard.openBook': 'Otwórz w czytniku',
    'instantCard.openDossier': 'Otwórz miejsce sporne',
    'instantCard.none': 'Brak danych',
    'instantCard.keys': 'Pokaż szczegóły elementu z fokusem',
  },
});

/** Longest dossier question shown in a card (the dossier page has the whole). */
const QUESTION_MAX = 240;
/** Bound of the loaded-card cache (oldest out first). */
const CACHE_MAX = 200;
const cache = new Map<string, unknown>();

function remember(key: string, value: unknown): void {
  cache.set(key, value);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
}

/** Loads once per key; `undefined` while loading, `null` when it failed or there is nothing. */
function useCardData<T>(key: string | null, load: () => Promise<T | null>): T | null | undefined {
  const [value, setValue] = useState<T | null | undefined>(key && cache.has(key) ? (cache.get(key) as T | null) : undefined);
  useEffect(() => {
    if (!key) return;
    if (cache.has(key)) {
      setValue(cache.get(key) as T | null);
      return;
    }
    let alive = true;
    load()
      .then((v) => {
        remember(key, v ?? null);
        if (alive) setValue(v ?? null);
      })
      .catch(() => alive && setValue(null));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` identifies what `load` fetches
  }, [key]);
  return key ? value : null;
}

export function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

interface Action {
  icon: ReactNode;
  label: string;
  run: () => void;
}

function Shell({ kind, title, titleLang, titleClass, sub, children, actions, loading, onDone }: {
  kind: string;
  title: string;
  titleLang?: string;
  titleClass?: string;
  sub?: string | null;
  children?: ReactNode;
  actions: Action[];
  loading?: boolean;
  onDone: () => void;
}) {
  return (
    <>
      <div className="rh-head">
        <span className={`rh-ref${titleClass ? ` ${titleClass}` : ''}`} lang={titleLang}>
          {title}
        </span>
        <span className="rh-version">{kind}</span>
      </div>
      {sub && <div className="rh-sub">{sub}</div>}
      <div className="rh-text">
        {loading && <span className="rh-loading" aria-hidden="true" />}
        {children}
      </div>
      <div className="rh-actions">
        {actions.map((a) => (
          <button
            key={a.label}
            type="button"
            onClick={() => {
              a.run();
              onDone();
            }}
          >
            {a.icon} {a.label}
          </button>
        ))}
      </div>
    </>
  );
}

function WordCard({ target, onDone }: { target: Extract<InstantTarget, { kind: 'word' }>; onDone: () => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const setWord = useLinks((s) => s.setWord);
  const id = `${target.testament === 'OT' ? 'H' : 'G'}${target.number}`;
  const w = useCardData<InstantWord>(`word|${lang}|${id}`, () => instantApi.word(target.testament, target.number, null, null, lang));
  const label = strongLabel(target.testament, target.number);
  const gloss = w?.gloss?.text ?? w?.def?.text ?? null;
  return (
    <Shell
      kind={t('instantCard.kind.word')}
      title={w?.lemma ?? label}
      titleLang={target.testament === 'OT' ? 'hbo' : 'grc'}
      titleClass={target.testament === 'OT' ? 'hebrew' : undefined}
      sub={[w?.translit, label].filter(Boolean).join(' · ')}
      loading={w === undefined}
      onDone={onDone}
      actions={[
        {
          icon: <ChartColumn size={14} aria-hidden="true" />,
          label: t('instantCard.study'),
          run: () => {
            setWord('A', { testament: target.testament, strong: target.number });
            openPanel('wordstudy', { group: 'A', testament: target.testament, strong: target.number }, { reuse: true });
          },
        },
        { icon: <FileText size={14} aria-hidden="true" />, label: t('instantCard.page'), run: () => openEntity('word', id) },
      ]}
    >
      {w === null && <span className="rh-muted">{t('instantCard.none')}</span>}
      {gloss && <p>{clip(gloss, QUESTION_MAX)}</p>}
      {w?.occurrences != null && <p className="rh-muted">{t('instantCard.count', { n: w.occurrences.toLocaleString(lang) })}</p>}
    </Shell>
  );
}

function AuthorCard({ target, onDone }: { target: Extract<InstantTarget, { kind: 'author' }>; onDone: () => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const a = useCardData<AuthorPage>(`author|${target.name}`, () => entityApi.author(target.name));
  const years = a && (a.yearFrom != null || a.yearTo != null) ? `${a.yearFrom ?? '?'}–${a.yearTo ?? '?'}` : null;
  return (
    <Shell
      kind={t('instantCard.kind.author')}
      title={a?.name ?? target.name}
      sub={years}
      loading={a === undefined}
      onDone={onDone}
      actions={[{ icon: <FileText size={14} aria-hidden="true" />, label: t('instantCard.page'), run: () => openEntity('author', target.name) }]}
    >
      {a === null && <span className="rh-muted">{t('instantCard.none')}</span>}
      {a && <p className="rh-muted">{[t('instantCard.works', { n: a.works.length }), t('instantCard.refs', { n: a.totalRefs.toLocaleString(lang) })].join(' · ')}</p>}
    </Shell>
  );
}

function WorkCard({ target, onDone }: { target: Extract<InstantTarget, { kind: 'work' }>; onDone: () => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const version = bibleVersionForLang(lang);
  const w = useCardData<WorkPage>(`work|${version}|${target.id}`, () => entityApi.work(target.id, version));
  const info = w?.work;
  return (
    <Shell
      kind={t('instantCard.kind.work')}
      title={info?.title ?? `#${target.id}`}
      titleLang={info?.lang}
      sub={info ? [info.author, info.yearOrig, info.lang.toUpperCase()].filter((x) => x != null && x !== '').join(' · ') : null}
      loading={w === undefined}
      onDone={onDone}
      actions={[
        { icon: <BookOpen size={14} aria-hidden="true" />, label: t('instantCard.openWork'), run: () => openWork(target.id) },
        { icon: <FileText size={14} aria-hidden="true" />, label: t('instantCard.page'), run: () => openEntity('work', target.id) },
      ]}
    >
      {w === null && <span className="rh-muted">{t('instantCard.none')}</span>}
      {w && <p className="rh-muted">{[t('instantCard.sections', { n: w.sectionCount }), t('instantCard.refs', { n: w.totalRefs.toLocaleString(lang) })].join(' · ')}</p>}
    </Shell>
  );
}

function BookCard({ target, onDone }: { target: Extract<InstantTarget, { kind: 'book' }>; onDone: () => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const setPassage = useLinks((s) => s.setPassage);
  const name = bookName(target.book, lang) ?? String(target.book);
  return (
    <Shell
      kind={t('instantCard.kind.book')}
      title={name}
      onDone={onDone}
      actions={[
        { icon: <BookOpen size={14} aria-hidden="true" />, label: t('instantCard.openBook'), run: () => setPassage(target.group, { book: target.book, chapter: 1 }) },
        { icon: <Library size={14} aria-hidden="true" />, label: t('instantCard.page'), run: () => openEntity('book', target.book) },
      ]}
    >
      <p className="rh-muted">{t('instantCard.chapters', { n: chapterCount(target.book) })}</p>
    </Shell>
  );
}

function DossierCard({ target, onDone }: { target: Extract<InstantTarget, { kind: 'dossier' }>; onDone: () => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const d = dossierById(target.id, lang);
  return (
    <Shell
      kind={t('instantCard.kind.dossier')}
      title={d?.title ?? target.id}
      sub={d?.label}
      onDone={onDone}
      actions={[{ icon: <Gavel size={14} aria-hidden="true" />, label: t('instantCard.openDossier'), run: () => openDossier(target.id) }]}
    >
      {d ? <p>{clip(d.question, QUESTION_MAX)}</p> : <span className="rh-muted">{t('instantCard.none')}</span>}
    </Shell>
  );
}

/** Body of a details card for every kind but passages (those keep their own card). */
export function InstantCardBody({ target, onDone }: { target: Exclude<InstantTarget, { kind: 'passage' }>; onDone: () => void }) {
  switch (target.kind) {
    case 'word':
      return <WordCard target={target} onDone={onDone} />;
    case 'author':
      return <AuthorCard target={target} onDone={onDone} />;
    case 'work':
      return <WorkCard target={target} onDone={onDone} />;
    case 'book':
      return <BookCard target={target} onDone={onDone} />;
    case 'dossier':
      return <DossierCard target={target} onDone={onDone} />;
  }
}

/** Accessible name of a card (its title as far as known without loading). */
export function cardLabel(target: InstantTarget, lang: UiLang, t: (k: string) => string): string {
  switch (target.kind) {
    case 'word':
      return `${t('instantCard.kind.word')} ${strongLabel(target.testament, target.number)}`;
    case 'author':
      return `${t('instantCard.kind.author')} ${target.name}`;
    case 'work':
      return t('instantCard.kind.work');
    case 'book':
      return bookName(target.book, lang) ?? t('instantCard.kind.book');
    case 'dossier':
      return dossierById(target.id, lang)?.title ?? t('instantCard.kind.dossier');
    case 'passage':
      return '';
  }
}
