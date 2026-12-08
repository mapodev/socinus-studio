/**
 * Imported content shown in other panels: "My books" in the library and the devotions of the day
 * on the home page.
 */
import './modules.css';
import './texts';
import { useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { openPanel } from '../../app/workspaceApi';
import { inTauri } from '../../ipc/api';
import { modulesApi, parseRich, type Devotion, type ModuleInfo } from '../../ipc/modules';
import { useModuleImport } from './importStore';
import { RichText } from './RichText';
import { dayOfYear, opensWithTitle } from './rich';

/** Case- and accent-insensitive form for the library filter. */
function folded(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/** "My books" section of the library: imported EPUB/PDF/Markdown/text books, plus "add". */
export function MyBooks({ query }: { query: string }) {
  const t = useT();
  const revision = useModuleImport((s) => s.revision);
  const [books, setBooks] = useState<ModuleInfo[]>([]);
  useEffect(() => {
    if (!inTauri()) return;
    modulesApi
      .list()
      .then((l) => setBooks(l.filter((m) => m.kind === 'book' && m.enabled)))
      .catch(() => setBooks([]));
  }, [revision]);

  const q = folded(query.trim());
  const shown = q ? books.filter((b) => folded(`${b.title} ${b.author}`).includes(q)) : books;
  if (!inTauri() || (q && shown.length === 0)) return null;

  const add = async () => {
    const paths = await modulesApi.pickFiles();
    if (!paths || paths.length === 0) return;
    useModuleImport.getState().enqueue(paths);
    openPanel('modules', {}, { reuse: true });
  };

  return (
    <section className="lib-group">
      <h2 className="lib-author">{t('book.mine')}</h2>
      <div className="lib-grid">
        {shown.map((b) => (
          <button key={b.id} type="button" className="lib-card" onClick={() => openPanel('book', { moduleId: b.id, nav: Date.now() }, { reuse: true })} lang={b.lang || undefined}>
            <span className="lib-title">{b.title}</span>
            <span className="lib-meta">
              <span className="lib-lang">{b.format.toUpperCase()}</span>
              {b.author && <span>{b.author}</span>}
            </span>
          </button>
        ))}
        {!q && (
          <button type="button" className="lib-card my-book-add" onClick={() => void add()}>
            <span className="lib-title">
              <Plus size={14} aria-hidden /> {t('book.add')}
            </span>
            <span className="lib-meta">EPUB · PDF · Markdown · TXT</span>
          </button>
        )}
      </div>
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
