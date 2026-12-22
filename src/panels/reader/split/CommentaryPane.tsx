/**
 * A commentary pane of the split view (ADR 0012 point 2, plan 1.0.0 §3.4 item 12): one imported
 * commentary module next to the Bible panes. Coupled, it follows the leader's top verse at rest
 * (`follow`, the KJV canon id the coupler settles on): it shows that verse's chapter of the module and
 * brings the comment on the verse to its top, or says "No comment on this verse". Decoupled, it keeps its
 * own chapter (`center`) and is read freely. It never leads and is not attached to the scroll coupler:
 * its entries are not verses.
 */
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api, type BookInfo } from '../../../ipc/api';
import { modulesApi, type CommentaryGroup } from '../../../ipc/modules';
import { useSettings, type LinkGroup } from '../../../app/store';
import { useT } from '../../../app/i18n';
import { errorText } from '../../../app/userData';
import { goToRange, RichText } from '../../modules/RichText';
import { commentaryRange, commentaryTarget } from '../../modules/rich';
import '../../modules/texts';
import '../../modules/modules.css';
import type { ChapterRef } from '../navigate';
import { chapterOfCanon, entryFor } from './commentary';
import { usePaneFind } from './usePaneFind';

export interface CommentaryPaneProps {
  id: string;
  panelId: string;
  moduleId: number;
  coupled: boolean;
  /** The leader's top verse at rest (KJV canon id); followed while coupled. */
  follow: number | null;
  /** Own chapter of a decoupled pane (KJV numbering). */
  center: ChapterRef | null;
  group: LinkGroup | null;
  /** Books for names and the pane's own chapter steps (KJV books). */
  onBooks: (id: string, books: BookInfo[]) => void;
  /** The scroll element, for focus and "find on page" (never attached to the coupler). */
  register: (id: string, el: HTMLDivElement | null) => void;
  /** Raised by the split view when ⌘F should open this pane's find bar. */
  findTick: number;
  ariaLabel: string;
}

const reduced = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export const CommentaryPane = memo(function CommentaryPane({ id, panelId, moduleId, coupled, follow, center, group, onBooks, register, findTick, ariaLabel }: CommentaryPaneProps) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const fontSize = useSettings((s) => s.fontSize);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [loaded, setLoaded] = useState<{ key: string; group: CommentaryGroup } | null>(null);
  // Keyed by chapter: an error of one chapter is not shown for the next one.
  const [failed, setError] = useState<{ key: string; text: string } | null>(null);

  const reportBooks = useRef(onBooks);
  reportBooks.current = onBooks;
  useEffect(() => {
    let live = true;
    api
      .listBooks('KJV')
      .then((b) => live && reportBooks.current(id, b))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [id]);

  useLayoutEffect(() => {
    register(id, scrollRef.current);
    return () => register(id, null);
  }, [id, register]);

  const chapter: ChapterRef | null = coupled ? (follow != null ? chapterOfCanon(follow) : null) : center;
  const key = chapter ? `${moduleId}|${chapter.book}|${chapter.chapter}` : null;
  useEffect(() => {
    if (!chapter || !key) return;
    let live = true;
    modulesApi
      .commentaryChapter(moduleId, chapter.book, chapter.chapter)
      .then((g) => {
        if (!live) return;
        setLoaded({ key, group: g });
        setError(null);
      })
      .catch((e: unknown) => live && setError({ key, text: errorText(e, t) }));
    return () => {
      live = false;
    };
    // `chapter` is captured by `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, moduleId]);
  const data = loaded?.key === key ? loaded.group : null;
  const error = failed?.key === key ? failed.text : null;
  const items = useMemo(() => data?.items ?? [], [data]);

  // Coupled: the comment on the leader's top verse comes to the top (once per verse and chapter).
  const entry = coupled && follow != null ? entryFor(items, follow) : null;
  const shownFor = useRef<string | null>(null);
  useLayoutEffect(() => {
    const sc = scrollRef.current;
    if (!sc || !coupled || follow == null || !data) return;
    const mark = `${key}|${follow}`;
    if (shownFor.current === mark) return;
    shownFor.current = mark;
    if (!entry) return;
    const el = sc.querySelector<HTMLElement>(`[data-entry="${entry.id}"]`);
    if (!el) return;
    const top = el.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop - 6;
    sc.scrollTo({ top, behavior: reduced() ? 'auto' : 'smooth' });
  });

  const missing = coupled && follow != null && data != null && items.length > 0 && entry == null;
  const findBar = usePaneFind(`${panelId}#${id}`, scrollRef, findTick);
  return (
    <>
      {missing && (
        <div className="sv-missing" role="status">
          {t('split.noComment')}
        </div>
      )}
      <div
        ref={scrollRef}
        className="rd-scroll sv-scroll sv-cmt"
        style={{ fontSize }}
        tabIndex={0}
        role="document"
        aria-label={ariaLabel}
        aria-busy={chapter != null && !data && !error ? true : undefined}
        data-commentary={moduleId}
      >
        {error && <p className="error rd-message">{error}</p>}
        {data && items.length === 0 && <p className="muted rd-message">{t('split.commentaryEmpty')}</p>}
        <div className="sv-cmt-page">
          {items.map((it) => (
            <article key={it.id} className={`mc-item sv-cmt-item${entry?.id === it.id ? ' focus' : ''}`} data-entry={it.id} data-from={it.canonFrom} data-to={it.canonTo}>
              <button type="button" className="mc-item-ref" onClick={() => goToRange(group, ...commentaryTarget(it.canonFrom, it.canonTo))}>
                {commentaryRange(it.canonFrom, it.canonTo, lang, t('commentary.book'))}
              </button>
              <RichText body={it.body} group={group} lang={data?.module.lang || lang} />
            </article>
          ))}
        </div>
      </div>
      {findBar}
    </>
  );
});
