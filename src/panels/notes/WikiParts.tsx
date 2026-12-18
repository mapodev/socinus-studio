/**
 * The visible parts of wiki links (V040 §1): the `[[` autocomplete of the note editor and the
 * "Linked from" column of a document (backlinks, derived in Rust from the documents' links).
 */
import { useEffect, useId, useRef, useState, type MutableRefObject } from 'react';
import { BookOpen, BookMarked, FilePlus2, FileText, Link2, Mic, ScrollText } from 'lucide-react';
import type { Editor } from '@tiptap/react';
import { linksApi, type DocumentKind } from '../../ipc/api';
import { booksApi } from '../../ipc/books';
import type { PersonalBook } from '../../ipc/books';
import { linkIndexApi } from '../../ipc/notelinks';
import { plural, useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { Floating } from '../../app/floating';
import { LIST_DELAY_MS, changeDeletes, errorText, isDocumentEdit, useUserData } from '../../app/userData';
import type { UserDataChange } from '../../ipc/api';
import { openDocument } from '../../app/workspaceApi';
import { formatReference } from '../../core/bibleref';
import type { WikiQueryState } from './wikiLink';
import { parsePassageQuery, RETRY_MS, WIKI_LINK, type WikiAttrs } from './wikiShared';
import { LinkedDocItem } from './LinkedDocItem';
import './linkTexts';

/** One entry of the autocomplete. */
export interface WikiOption {
  id: string;
  kind: DocumentKind | 'book' | 'ref' | 'new';
  label: string;
  /** Builds the link (documents fetch their uid first). */
  attrs: () => Promise<WikiAttrs>;
}

const DOC_LIMIT = 8;
const BOOK_LIMIT = 4;

/** Options for a query: the passage it names, matching documents and books, then "new note". */
export function wikiOptions(
  query: string,
  lang: 'de' | 'en' | 'pl',
  docs: readonly { id: number; kind: DocumentKind; title: string }[],
  books: readonly Pick<PersonalBook, 'id' | 'code' | 'title'>[],
  uidOf: (id: number) => Promise<string>,
): WikiOption[] {
  const out: WikiOption[] = [];
  const q = query.trim();
  const p = q ? parsePassageQuery(q, lang) : null;
  if (p) {
    const label = formatReference(p.from, p.to, lang, 'short');
    out.push({ id: `ref-${p.from}-${p.to}`, kind: 'ref', label, attrs: async () => ({ target: 'ref', key: '', from: p.from, to: p.to, label }) });
  }
  for (const d of docs.slice(0, DOC_LIMIT)) {
    out.push({ id: `doc-${d.id}`, kind: d.kind, label: d.title, attrs: async () => ({ target: 'doc', key: await uidOf(d.id), from: 0, to: 0, label: d.title }) });
  }
  const lower = q.toLowerCase();
  for (const b of books.filter((b) => !lower || b.title.toLowerCase().includes(lower)).slice(0, BOOK_LIMIT)) {
    out.push({ id: `book-${b.code}`, kind: 'book', label: b.title, attrs: async () => ({ target: 'book', key: b.code, from: 0, to: 0, label: b.title }) });
  }
  const exact = docs.some((d) => d.title.trim().toLowerCase() === lower);
  if (q && !p && !exact) out.push({ id: 'new', kind: 'new', label: q, attrs: async () => ({ target: 'title', key: q, from: 0, to: 0, label: q }) });
  return out;
}

const ICONS = { note: FileText, study: BookMarked, sermon: Mic, book: BookOpen, ref: ScrollText, new: FilePlus2 } as const;

/**
 * The `[[` autocomplete. `state` comes from the `WikiSuggest` plugin; `keys` receives the key
 * handler the plugin calls while a query is open.
 */
export function WikiSuggestPopup({
  editor,
  state,
  documentId,
  keys,
  onClose,
}: {
  editor: Editor;
  state: WikiQueryState;
  documentId: number;
  keys: MutableRefObject<(e: KeyboardEvent) => boolean>;
  onClose: () => void;
}) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [options, setOptions] = useState<WikiOption[]>([]);
  const [active, setActive] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const books = useRef<PersonalBook[] | null>(null);
  const listId = useId();
  /** The query as it is now: a choice completes after an await, the user may have typed on. */
  const current = useRef(state);
  current.current = state;
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  // Combobox pattern on the editor: screen readers follow the active suggestion.
  const dom = editor.view.dom;
  const activeId = options.length > 0 ? `${listId}-${Math.min(active, options.length - 1)}` : null;
  useEffect(() => {
    dom.setAttribute('aria-autocomplete', 'list');
    dom.setAttribute('aria-expanded', 'true');
    dom.setAttribute('aria-controls', listId);
    return () => {
      dom.setAttribute('aria-expanded', 'false');
      dom.removeAttribute('aria-controls');
      dom.removeAttribute('aria-activedescendant');
      dom.removeAttribute('aria-autocomplete');
    };
  }, [dom, listId]);
  useEffect(() => {
    if (activeId) dom.setAttribute('aria-activedescendant', activeId);
    else dom.removeAttribute('aria-activedescendant');
  }, [dom, activeId]);

  useEffect(() => {
    let alive = true;
    const timer = window.setTimeout(() => {
      const loadBooks = books.current ? Promise.resolve(books.current) : booksApi.list().catch(() => [] as PersonalBook[]);
      Promise.all([linkIndexApi.targets(state.query, DOC_LIMIT, documentId), loadBooks])
        .then(([docs, bs]) => {
          books.current = bs;
          if (!alive) return;
          setOptions(wikiOptions(state.query, uiLang, docs, bs, (id) => linksApi.documentUid(id)));
          setActive(0);
          setError(null);
        })
        .catch((e: unknown) => alive && setError(errorText(e, t)));
    }, 100);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [state.query, documentId, uiLang, t]);

  const choose = async (o: WikiOption | undefined) => {
    if (!o) return;
    try {
      const attrs = await o.attrs();
      if (!mounted.current) return;
      const { from, to } = current.current;
      editor
        .chain()
        .focus()
        .insertContentAt({ from, to }, [{ type: WIKI_LINK, attrs }, { type: 'text', text: ' ' }])
        .run();
      onClose();
    } catch (e) {
      setError(errorText(e, t));
    }
  };

  keys.current = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (options.length === 0) return false;
      setActive((a) => (a + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length);
      return true;
    }
    if ((e.key === 'Enter' || e.key === 'Tab') && options.length > 0) {
      void choose(options[active]);
      return true;
    }
    if (e.key === 'Escape') {
      onClose();
      return true;
    }
    return false;
  };

  const optionLabel = (o: WikiOption) => (o.kind === 'new' ? t('wiki.newNote', { title: o.label }) : o.label);
  const kindLabel = (k: WikiOption['kind']) =>
    k === 'ref' ? t('wiki.passage') : k === 'book' ? t('wiki.book') : k === 'new' ? '' : t(`doc.kind.${k}`);

  return (
    <Floating anchor={() => state.rect} className="wiki-suggest" role="dialog" aria-label={t('wiki.suggest')}>
      <ul id={listId} role="listbox" aria-label={t('wiki.suggest')} className="wiki-suggest-list">
        {options.map((o, i) => {
          const Icon = ICONS[o.kind];
          return (
            <li key={o.id} id={`${listId}-${i}`} role="option" aria-selected={i === active}>
              <button
                type="button"
                className={`wiki-option${i === active ? ' active' : ''}`}
                tabIndex={-1}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActive(i)}
                onClick={() => void choose(o)}
              >
                <Icon size={14} aria-hidden />
                <span className="wiki-option-label">{optionLabel(o)}</span>
                <span className="wiki-option-kind">{kindLabel(o.kind)}</span>
              </button>
            </li>
          );
        })}
      </ul>
      <p role="status" className="sr-only">
        {activeId ? t(plural('wiki.announce', options.length, uiLang), { n: options.length, label: optionLabel(options[Math.min(active, options.length - 1)]!) }) : ''}
      </p>
      {options.length === 0 && !error && <p className="wiki-suggest-empty">{t('wiki.none')}</p>}
      {error && <p className="error small">{error}</p>}
    </Floating>
  );
}

/**
 * Whether a change can alter the backlinks of `documentId`: typing in that document itself cannot
 * (who links to it is decided by the other documents), every other document change can.
 */
export function affectsBacklinks(change: UserDataChange, documentId: number): boolean {
  // a deleted document has no backlinks to ask for (its panel leaves it)
  if (changeDeletes(change, documentId)) return false;
  return !(isDocumentEdit(change) && change.ids?.length === 1 && change.ids[0] === documentId);
}

/**
 * "Linked from": the documents that link to this one (by uid or by title). Reloads coalesced like
 * the document lists, not while its tab is hidden, and not for edits of the document itself.
 */
export function Backlinks({ documentId, className, visible = true }: { documentId: number; className?: string; visible?: boolean }) {
  const t = useT();
  const back = useUserData(() => linkIndexApi.backlinks(documentId), ['documents'], [documentId], {
    delayMs: LIST_DELAY_MS,
    visible,
    ignore: (change) => !affectsBacklinks(change, documentId),
  });
  const list = back.data?.docs ?? [];
  const incomplete = back.data?.complete === false;
  // The index catches up a bounded number of documents per query: ask again until it is complete.
  const { reload } = back;
  useEffect(() => {
    if (!incomplete) return;
    const timer = window.setTimeout(reload, RETRY_MS);
    return () => window.clearTimeout(timer);
  }, [incomplete, back.data, reload]);
  return (
    <aside className={`backlinks ${className ?? ''}`} aria-label={t('backlinks.title')}>
      <h3 className="backlinks-title">
        <Link2 size={13} aria-hidden /> {t('backlinks.title')} {list.length > 0 && <span className="muted">{list.length}</span>}
      </h3>
      {back.error != null && <p className="error small">{errorText(back.error, t)}</p>}
      {list.map((d) => (
        <LinkedDocItem key={d.id} d={d} onOpen={(x) => openDocument(x.id, x.kind)} />
      ))}
      {incomplete && <p className="muted small">{t('backlinks.incomplete')}</p>}
      {back.data && !incomplete && list.length === 0 && (
        <p className="muted small">
          {t('backlinks.none')} {t('wiki.hint')}
        </p>
      )}
    </aside>
  );
}
