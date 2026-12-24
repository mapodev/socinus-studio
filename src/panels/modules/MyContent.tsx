/**
 * Imported content shown in other panels: "My books" in the library and the devotions of the day
 * on the home page.
 */
import './modules.css';
import './texts';
import { useEffect, useState } from 'react';
import { ArrowRight, Plus } from 'lucide-react';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { openPanel } from '../../app/workspaceApi';
import { requestShelf } from '../mybooks/requests';
import { inTauri } from '../../ipc/api';
import { BOOK_FORMATS_LABEL } from '../../ipc/books';
import { modulesApi, parseRich, type Devotion, type EntryHit } from '../../ipc/modules';
import { filterShelf } from '../mybooks/model';
import '../mybooks/texts';
import { useShelf } from '../mybooks/useShelf';
import { useModuleImport } from './importStore';
import { RichText } from './RichText';
import { dayOfYear, opensWithTitle } from './rich';

/**
 * "My books" shelf at the top of the library (F13): the user's own books, "new book", the way to
 * the shelf panel, and — while filtering — hits in the text of the books.
 */
export function MyBooks({ query }: { query: string }) {
  const t = useT();
  const { books } = useShelf();
  const [hits, setHits] = useState<EntryHit[]>([]);
  const q = query.trim();
  useEffect(() => {
    if (!inTauri() || q.length < 2 || books.length === 0) {
      setHits([]);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      modulesApi
        .search(q, { kinds: ['book'], limit: 12 })
        .then((h) => live && setHits(h))
        .catch(() => live && setHits([]));
    }, 220);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q, books.length]);

  const shown = q ? filterShelf(books, q) : books;
  if (!inTauri() || (q && shown.length === 0 && hits.length === 0)) return null;

  return (
    <section className="lib-group my-books">
      <h2 className="lib-author my-books-head">
        <span>{t('book.mine')}</span>
        <button type="button" className="my-books-all" onClick={() => openPanel('mybooks', {}, { reuse: true })}>
          {t('panel.mybooks')} <ArrowRight size={13} aria-hidden />
        </button>
      </h2>
      <div className="lib-grid">
        {shown.map((b) => (
          <button key={b.id} type="button" className="lib-card" onClick={() => openPanel('book', { moduleId: b.id, nav: Date.now() }, { reuse: true })} lang={b.lang || undefined}>
            <span className="lib-title">{b.title}</span>
            <span className="lib-meta">
              <span className="lib-lang">{b.format.toUpperCase()}</span>
              {b.author && <span>{b.author}</span>}
              {b.bookType && <span>{t(`books.type.${b.bookType}`)}</span>}
            </span>
          </button>
        ))}
        {!q && (
          <button type="button" className="lib-card my-book-add" onClick={() => requestShelf({ kind: 'pick' })}>
            <span className="lib-title">
              <Plus size={14} aria-hidden /> {t('modules.book.add')}
            </span>
            <span className="lib-meta">{BOOK_FORMATS_LABEL}</span>
          </button>
        )}
      </div>
      {hits.length > 0 && (
        <ul className="my-books-hits" aria-label={t('books.textHits')}>
          {hits.map((h) => (
            <li key={`${h.module.id}-${h.id}`}>
              <button type="button" onClick={() => openPanel('book', { moduleId: h.module.id, sectionId: h.id, nav: Date.now() }, { reuse: true })}>
                <span className="my-books-hit-book">
                  {h.module.title} · {h.title}
                </span>
                <span className="my-books-hit-snippet">{h.snippet}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Devotions of the day from imported devotional modules (home "Today" card). */
export function TodayDevotions() {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const revision = useModuleImport((s) => s.revision);
  const [items, setItems] = useState<Devotion[]>([]);
  useEffect(() => {
    if (!inTauri()) return;
    let live = true;
    modulesApi
      .devotions(dayOfYear(new Date()))
      .then((d) => live && setItems(d))
      .catch(() => live && setItems([]));
    return () => {
      live = false;
    };
  }, [revision]);
  if (items.length === 0) return null;
  return (
    <>
      {items.map((d) => (
        <figure key={d.module.id} className="today-excerpt dev-card">
          <figcaption className="today-label">
            {t('devotion.title')} · {d.module.short || d.module.title}
          </figcaption>
          {d.title && !opensWithTitle(parseRich(d.body), d.title) && <h3 className="dev-title">{d.title}</h3>}
          <RichText body={d.body} group="A" lang={d.module.lang || uiLang} />
        </figure>
      ))}
    </>
  );
}
