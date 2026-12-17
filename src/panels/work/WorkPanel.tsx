/**
 * Reading a work (PLAN §5.6): table of contents on the left, text on the right, section by section.
 *
 * Content protection: Rust returns exactly one section per call. The DOM holds only the visible
 * section and its neighbours; scrolling adds sections and drops those far out of view.
 * No free selection, no copying, no context menu in the work text. A paragraph's menu (marker
 * button) offers highlights, copy with citation through the guard (`citeApi.workQuote`) and an
 * errata report (`ErrataDialog`). "Echoes in the library" (margin button, context menu) opens the
 * echoes panel for a paragraph (`../echoes`).
 *
 * Reading ruler (FEATURES C6): `ReadingRuler` over the text, as in the Bible reader.
 *
 * Params: `{ workId, sectionId?, blockId?, nav? }` (`openWork` in `app/workspaceApi.ts`).
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ChevronDown, ChevronUp, Flag, Library, MessageCircleQuestion, PanelLeft, Underline } from 'lucide-react';
import { api, inTauri, MARK_COLORS, readingApi, userApi, type GlossaryEntry, type Highlight, type MarkColor, type MarkStyle, type WorkBlock, type WorkFootnote, type WorkSection, type WorkToc } from '../../ipc/api';
import { usePanelVisible } from '../usePanelVisible';
import { endInView, useReadTracker } from '../progress/useReadTracker';
import { useReadSettings } from '../progress/settings';
import { undoEntry } from '../../app/undo';
import { useT } from '../../app/i18n';
import { useLinks, useSettings } from '../../app/store';
import { openPanel } from '../../app/workspaceApi';
import { errorText, useUserData } from '../../app/userData';
import { topMark, workMarks, type VerseMark } from '../reader/marks';
import '../reader/markTexts';
import '../reader/marks.css';
import { pinRefCard } from '../../app/RefHoverCard';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import { CopyLinkButton } from '../../app/CopyLinkButton';
import type { PanelProps } from '../registry';
import { SectionView, InlineText, type InlineHandlers } from './WorkText';
import { TocTree, ancestorsOf } from './TocTree';
import { RefIndex } from './RefIndex';
import { Popover, type PopoverAnchor } from './Popover';
import { ReadingRuler } from '../../app/appearance/ReadingRuler';
import { CopyMenu } from '../../app/cite/CopyMenu';
import { ErrataDialog, type ErrataTarget } from '../../app/cite/ErrataDialog';
import { workQuotable } from '../../app/cite/copy';
import { passageOf } from './refs';
import { SectionCache } from './sectionCache';
import { LoadBackoff } from './loadBackoff';
import { useColorNames } from '../highlights/labels';
import { markTitle, underlineTitle } from '../highlights/model';
import '../library/texts';
import { askAbout } from '../answer/askScope';
import { openBlockEchoes } from '../echoes/open';
import './work.css';
import { openContextMenu } from '../../app/contextmenu/open';
import './ctxItems';
import { useFindBar } from '../../app/find/FindBar';

type Pop =
  | { kind: 'footnote'; anchor: PopoverAnchor; note: WorkFootnote; number: number }
  | { kind: 'glossary'; anchor: PopoverAnchor; entry: GlossaryEntry }
  | { kind: 'mark'; anchor: PopoverAnchor; block: WorkBlock };

export function WorkPanel(props: PanelProps) {
  const t = useT();
  const colorNames = useColorNames();
  const [group] = usePanelGroup(props);
  const fontSize = useSettings((s) => s.fontSize);
  const setPassage = useLinks((s) => s.setPassage);
  const workId = typeof props.params.workId === 'number' ? props.params.workId : null;
  const nav = props.params.nav;
  const idPrefix = props.api.id;

  const [toc, setToc] = useState<WorkToc | null>(null);
  const [sections, setSections] = useState<WorkSection[]>([]);
  const [current, setCurrent] = useState<number | null>(null);
  const [target, setTarget] = useState<number | null>(null);
  const [tab, setTab] = useState<'text' | 'refs'>('text');
  const [tocOpen, setTocOpen] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pop, setPop] = useState<Pop | null>(null);
  const [errata, setErrata] = useState<ErrataTarget | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  // Find on page in the rendered sections (⌘F / Ctrl+F while this panel is active).
  const find = useFindBar(props.api.id, scrollRef, { enabled: tab === 'text' });
  const sectionsRef = useRef<WorkSection[]>([]);
  sectionsRef.current = sections;
  const loadingRef = useRef(false);
  const genRef = useRef(0);
  /** Position of a section at the top before a change, so the view does not jump. */
  const anchorRef = useRef<{ id: number; offset: number } | null>(null);
  /** Scroll target after opening. */
  const scrollToRef = useRef<{ sectionId: number; blockId: number | null } | null>(null);
  const paramsRef = useRef(props.params);
  paramsRef.current = props.params;
  /** Sections loaded before (also those dropped from view): shown again without a new request. */
  const cacheRef = useRef(new SectionCache());
  const backoffRef = useRef(new LoadBackoff());

  const byId = useMemo(() => new Map((toc?.sections ?? []).map((s) => [s.id, s])), [toc]);

  const sectionEl = (id: number) => scrollRef.current?.querySelector<HTMLElement>(`[data-section="${id}"]`) ?? null;

  // Reading progress (A2): the current section counts as read once it was open long enough and its
  // end in view (only identifiers reach Rust, which resolves the section's slug in the library).
  const visible = usePanelVisible(props.api);
  const autoRead = useReadSettings((s) => s.auto);
  const autoSeconds = useReadSettings((s) => s.seconds);
  useReadTracker({
    visitKey: visible && workId != null && current != null && tab === 'text' && inTauri() ? `${workId}|${current}` : null,
    enabled: autoRead,
    seconds: autoSeconds,
    atEnd: () => current != null && endInView(scrollRef.current, sectionEl(current)),
    onRead: () => {
      if (workId != null && current != null) void readingApi.sectionAuto(workId, current).catch(() => undefined);
    },
  });

  const captureAnchor = () => {
    const el = scrollRef.current;
    if (!el) return;
    for (const node of el.querySelectorAll<HTMLElement>('[data-section]')) {
      if (node.offsetTop + node.offsetHeight > el.scrollTop) {
        anchorRef.current = { id: Number(node.dataset.section), offset: node.offsetTop - el.scrollTop };
        return;
      }
    }
  };

  const openAt = useCallback(
    (sectionId: number | null, blockId: number | null) => {
      if (workId == null) return;
      const el = scrollRef.current;
      // Already loaded: just scroll there.
      const present = sectionId != null ? sectionsRef.current.find((s) => s.section.id === sectionId) : undefined;
      if (present && el && blockId == null) {
        const node = sectionEl(present.section.id);
        if (node) el.scrollTop = node.offsetTop;
        return;
      }
      const gen = ++genRef.current;
      setError(null);
      backoffRef.current.clear();
      const show = (sec: WorkSection) => {
        scrollToRef.current = { sectionId: sec.section.id, blockId };
        setTarget(blockId);
        setCurrent(sec.section.id);
        setSections([sec]);
      };
      const cache = cacheRef.current;
      const cached = blockId != null ? cache.withBlock(blockId) : sectionId != null ? cache.get(sectionId) : undefined;
      if (cached) {
        loadingRef.current = false;
        show(cached);
        return;
      }
      loadingRef.current = true;
      api
        .getWorkSection(workId, sectionId, blockId)
        .then((sec) => {
          if (gen !== genRef.current) return;
          cache.put(sec);
          show(sec);
        })
        .catch((e) => gen === genRef.current && setError(errorText(e, t)))
        .finally(() => {
          if (gen === genRef.current) loadingRef.current = false;
        });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `t` only formats the error; a new `openAt` would re-run the params effect and jump back to the params target
    [workId],
  );

  // Another work: its own cache.
  useEffect(() => {
    cacheRef.current.clear();
    backoffRef.current.clear();
  }, [workId]);

  // Work and jump target from the params.
  useEffect(() => {
    setPop(null);
    if (workId == null) {
      setToc(null);
      setSections([]);
      return;
    }
    const p = paramsRef.current;
    const sectionId = typeof p.sectionId === 'number' ? p.sectionId : null;
    const blockId = typeof p.blockId === 'number' ? p.blockId : null;
    setTab('text');
    openAt(sectionId, blockId);
  }, [workId, nav, openAt]);

  useEffect(() => {
    if (workId == null) return;
    let alive = true;
    api
      .getWorkToc(workId)
      .then((tc) => {
        if (!alive) return;
        setToc(tc);
        props.api.setTitle(tc.work.title);
      })
      .catch((e) => alive && setError(errorText(e, t)));
    return () => {
      alive = false;
    };
  }, [workId, props.api, t]);

  // After each change: keep the position or scroll to the target.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const goal = scrollToRef.current;
    if (goal) {
      scrollToRef.current = null;
      const node = goal.blockId != null ? document.getElementById(`${idPrefix}-b${goal.blockId}`) : sectionEl(goal.sectionId);
      el.scrollTop = node ? Math.max(0, node.offsetTop - (goal.blockId != null ? el.clientHeight / 4 : 0)) : 0;
      anchorRef.current = null;
      return;
    }
    const a = anchorRef.current;
    if (a) {
      anchorRef.current = null;
      const node = sectionEl(a.id);
      if (node) el.scrollTop = node.offsetTop - a.offset;
    }
  }, [sections, idPrefix]);

  const load = useCallback(
    (id: number, mode: 'append' | 'prepend') => {
      if (workId == null || loadingRef.current) return;
      const add = (sec: WorkSection) => {
        if (mode === 'prepend') captureAnchor();
        setSections((list) => (mode === 'append' ? [...list, sec] : [sec, ...list]));
      };
      const cached = cacheRef.current.get(id);
      if (cached) return add(cached);
      // A failed section (reading pause, …) waits before it is asked again: `check` runs per frame.
      if (backoffRef.current.blocked(id)) return;
      loadingRef.current = true;
      const gen = genRef.current;
      api
        .getWorkSection(workId, id)
        .then((sec) => {
          if (gen !== genRef.current) return;
          cacheRef.current.put(sec);
          add(sec);
        })
        .catch((e) => {
          if (gen !== genRef.current) return;
          backoffRef.current.fail(id, e);
          setError(errorText(e, t));
        })
        .finally(() => {
          if (gen === genRef.current) loadingRef.current = false;
        });
    },
    [workId, t],
  );

  /** Load more, drop what is far out of view, track the current section. */
  const check = useCallback(() => {
    const el = scrollRef.current;
    const list = sectionsRef.current;
    if (!el || list.length === 0) return;
    const vh = el.clientHeight;
    const nodes = [...el.querySelectorAll<HTMLElement>('[data-section]')];
    const top = el.scrollTop;
    const cur = nodes.find((n) => n.offsetTop + n.offsetHeight > top + 48) ?? nodes.at(-1);
    if (cur) setCurrent(Number(cur.dataset.section));
    if (loadingRef.current) return;
    const first = list[0];
    const last = list.at(-1);
    if (last && last.nextId != null && el.scrollHeight - top - vh < vh * 1.5) return load(last.nextId, 'append');
    if (first && first.prevId != null && top < vh * 0.75) return load(first.prevId, 'prepend');
    const dropTop = nodes.filter((n) => n.offsetTop + n.offsetHeight < top - vh * 2).length;
    const dropBottom = nodes.filter((n) => n.offsetTop > top + vh * 3).length;
    if (dropTop > 0 || dropBottom > 0) {
      captureAnchor();
      setSections((s) => s.slice(dropTop, s.length - dropBottom));
    }
  }, [load]);

  useEffect(() => {
    const id = requestAnimationFrame(check);
    return () => cancelAnimationFrame(id);
  }, [sections, check, tab]);

  const frame = useRef(0);
  const onScroll = () => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      check();
    });
  };

  // Remember the current section in the layout (restored after restart).
  useEffect(() => {
    if (current == null || paramsRef.current.sectionId === current) return;
    const id = setTimeout(() => props.api.updateParameters({ ...paramsRef.current, sectionId: current, blockId: null }), 400);
    return () => clearTimeout(id);
  }, [current, props.api]);

  const step = (dir: 1 | -1) => {
    const el = scrollRef.current;
    const sec = sections.find((s) => s.section.id === current);
    if (!el || !sec) return;
    const node = sectionEl(sec.section.id);
    if (dir === -1 && node && el.scrollTop > node.offsetTop + 8) {
      el.scrollTop = node.offsetTop;
      return;
    }
    const id = dir === 1 ? sec.nextId : sec.prevId;
    if (id != null) openAt(id, null);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      step(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      step(-1);
    }
  };

  const workLang = toc?.work.lang ?? 'de';
  const handlers = useMemo<InlineHandlers>(
    () => ({
      // A reference moves the link group there and pins its hover card (verse text, quick actions).
      onRef: (ref, el) => {
        if (group) setPassage(group, passageOf(ref.canonFrom, ref.canonTo));
        setPop(null);
        pinRefCard(el);
      },
      onFootnote: (note, number, el) => setPop({ kind: 'footnote', anchor: { rect: el.getBoundingClientRect() }, note, number }),
      onGlossary: (entry, el) => setPop({ kind: 'glossary', anchor: { rect: el.getBoundingClientRect() }, entry }),
    }),
    [group, setPassage],
  );
  const closePop = useCallback(() => setPop(null), []);
  const onEchoes = useCallback(
    (block: WorkBlock) => {
      if (workId != null) openBlockEchoes(workId, block.id);
    },
    [workId],
  );

  // Block highlights: stored as anchors (slug, language, block, character range), never as text.
  const slug = toc?.work.slug ?? null;
  const stored = useUserData(
    () => (slug && inTauri() ? userApi.highlightsWork(slug, workLang) : Promise.resolve([] as Highlight[])),
    ['highlights'],
    [slug, workLang],
  );
  const blockMarks = useMemo(() => (slug ? workMarks(stored.data ?? [], slug, workLang) : new Map<number, VerseMark>()), [stored.data, slug, workLang]);
  const [toast, setToast] = useState<{ text: string; error?: boolean; undo?: () => void } | null>(null);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), toast.undo ? 7000 : 3000);
    return () => clearTimeout(timer);
  }, [toast]);
  const onMarkMenu = useCallback((block: WorkBlock, el: HTMLElement) => setPop({ kind: 'mark', anchor: { rect: el.getBoundingClientRect() }, block }), []);
  const markBlock = async (block: WorkBlock, color: MarkColor, style: MarkStyle) => {
    if (!slug) return;
    setPop(null);
    try {
      const old = (stored.data ?? []).filter((h) => h.style === style && h.anchor.type === 'work' && h.anchor.blockId === block.id && h.anchor.workSlug === slug);
      await Promise.all(old.map((h) => userApi.deleteHighlight(h.id)));
      await userApi.addHighlight({ type: 'work', workSlug: slug, lang: workLang, blockId: block.id, charStart: 0, charEnd: [...block.text].length }, color, style);
    } catch (e) {
      setToast({ text: errorText(e, t), error: true });
    }
  };
  const onMarkRemove = useCallback(
    (m: VerseMark) => {
      const h = topMark(m);
      if (!h) return;
      userApi
        .deleteHighlight(h.id)
        .then((entry) => {
          setToast({
            text: t('mark.removed'),
            undo: () => {
              setToast(null);
              // Undoes exactly this deletion (same highlight, same id) or says newer changes came first.
              void undoEntry(entry);
            },
          });
        })
        .catch((e: unknown) => setToast({ text: errorText(e, t), error: true }));
    },
    [t],
  );

  const crumbs = current != null ? ancestorsOf(current, byId) : [];
  const chapter = crumbs.length > 1 ? crumbs[0] : undefined;
  const leaf = crumbs.at(-1);
  const lastSection = sections.at(-1);
  const curSection = sections.find((s) => s.section.id === current);

  if (workId == null) {
    return (
      <div className="panel work">
        <PanelHeader props={props}>
          <span className="panel-title">{t('panel.work')}</span>
        </PanelHeader>
        <div className="work-empty">
          <p className="muted">{t('work.choose')}</p>
          <button type="button" className="work-btn" onClick={() => openPanel('library', {}, { reuse: true })}>
            <Library size={16} /> {t('work.openLibrary')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="panel work">
      <PanelHeader props={props}>
        <button type="button" className={`icon-btn${tocOpen ? ' on' : ''}`} onClick={() => setTocOpen((o) => !o)} aria-label={t('work.toggleToc')} title={t('work.toggleToc')}>
          <PanelLeft size={16} />
        </button>
        <nav className="work-crumbs" aria-label={t('a11y.breadcrumb')}>
          <span className="crumb work-crumb">{toc?.work.title ?? ''}</span>
          {chapter && chapter !== leaf && (
            <>
              <span className="crumb-sep">›</span>
              <button type="button" className="crumb" onClick={() => openAt(chapter.id, null)}>
                {chapter.title}
              </button>
            </>
          )}
          {leaf && (
            <>
              <span className="crumb-sep">›</span>
              <span className="crumb crumb-leaf">{leaf.title}</span>
            </>
          )}
        </nav>
        <div className="work-tabs" role="tablist">
          {(['text', 'refs'] as const).map((k) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} className={`work-tab${tab === k ? ' active' : ''}`} onClick={() => setTab(k)}>
              {t(`work.tab.${k}`)}
            </button>
          ))}
        </div>
        {tab === 'text' && (
          <span className="toolbar-group">
            <button type="button" className="icon-btn" onClick={() => step(-1)} aria-label={t('work.prev')} title={t('work.prev')} disabled={!curSection}>
              <ChevronUp size={16} />
            </button>
            <button type="button" className="icon-btn" onClick={() => step(1)} aria-label={t('work.next')} title={t('work.next')} disabled={curSection?.nextId == null}>
              <ChevronDown size={16} />
            </button>
          </span>
        )}
        <button type="button" className="icon-btn work-ask" onClick={() => askAbout({ kind: 'work', workId }, toc?.work.title ?? null)} aria-label={t('answer.askWork')} title={t('answer.askWork')}>
          <MessageCircleQuestion size={16} />
        </button>
        {slug && <CopyLinkButton link={() => ({ kind: 'work', slug, lang: workLang, section: current ?? undefined })} />}
      </PanelHeader>
      <div className={`work-body${tocOpen ? ' with-toc' : ''}`}>
        {tocOpen && toc && (
          <div className="work-toc" aria-label={t('work.toc')}>
            <TocTree sections={toc.sections} current={current} onOpen={(id) => {
              setTab('text');
              openAt(id, null);
            }} />
          </div>
        )}
        {find.bar}
        {tab === 'text' ? (
          <div
            className="work-scroll"
            ref={scrollRef}
            onScroll={onScroll}
            onKeyDown={onKeyDown}
            tabIndex={0}
            onCopy={(e) => e.preventDefault()}
            onCut={(e) => e.preventDefault()}
            onContextMenu={(e) => {
              // Never the web view's menu (it would offer "Copy" for protected text).
              e.preventDefault();
              const row = (e.target as HTMLElement).closest<HTMLElement>('.wb-row');
              const blockId = Number(row?.id.slice(row.id.lastIndexOf('-b') + 2));
              if (!row || workId == null || !Number.isFinite(blockId)) return;
              const block = sections.flatMap((s) => s.blocks).find((b) => b.id === blockId);
              const markEl = row.firstElementChild as HTMLElement | null;
              const markable = slug != null && block != null && block.kind !== 'hr' && block.text.length > 0 && markEl != null;
              void openContextMenu(
                {
                  kind: 'workBlock',
                  workId,
                  blockId,
                  title: toc?.work.title ?? '',
                  slug,
                  lang: workLang,
                  mark: markable ? () => onMarkMenu(block, markEl) : undefined,
                  report: () => setErrata({ workId, blockId }),
                  message: (text, isError) => setToast({ text, error: isError }),
                },
                { x: e.clientX, y: e.clientY },
              );
            }}
            onDragStart={(e) => e.preventDefault()}
            lang={workLang}
            data-passage-group={group ?? undefined}
          >
            <div className="work-text" style={{ fontSize }}>
              {error && <p className="error">{error}</p>}
              {sections.map((s) => (
                <SectionView
                  key={s.section.id}
                  section={s}
                  idPrefix={idPrefix}
                  targetBlock={target}
                  handlers={handlers}
                  marks={blockMarks}
                  onMarkMenu={slug ? onMarkMenu : undefined}
                  onMarkRemove={onMarkRemove}
                  markLabel={t('mark.toolbar')}
                  onEchoes={onEchoes}
                  echoesLabel={t('echoes.action')}
                />
              ))}
              {lastSection && lastSection.nextId == null && <p className="work-end">{t('work.end')}</p>}
              {sections.length === 0 && !error && <p className="muted">{t('work.loading')}</p>}
            </div>
          </div>
        ) : (
          <div className="work-scroll work-refs">
            <RefIndex
              workId={workId}
              onJump={(sectionId, blockId) => {
                setTab('text');
                openAt(sectionId, blockId);
              }}
            />
          </div>
        )}
        {tab === 'text' && <ReadingRuler scrollRef={scrollRef} />}
      </div>
      {pop && (
        <Popover anchor={pop.anchor} onClose={closePop} label={pop.kind}>
          {pop.kind === 'footnote' && (
            <div className="pop-note">
              <div className="pop-head">
                <span className="pop-label">{t('work.footnote', { n: pop.number })}</span>
              </div>
              <p>
                <InlineText text={pop.note.text} marks={pop.note.marks} refs={pop.note.refs} glossary={new Map(sections.find((s) => s.footnotes.some((f) => f.id === pop.note.id))?.glossary.map((g) => [g.key, g]) ?? [])} handlers={handlers} />
              </p>
            </div>
          )}
          {pop.kind === 'mark' && (
            <div className="wk-marktools" role="toolbar" aria-label={t('mark.toolbar')}>
              {MARK_COLORS.map((c) => (
                <button key={c} type="button" className={`rd-swatch sw-${c}`} title={markTitle(t, c, colorNames)} aria-label={markTitle(t, c, colorNames)} onClick={() => void markBlock(pop.block, c, 'fill')} />
              ))}
              <button type="button" className="rd-mt" title={underlineTitle(t, 'blue', colorNames)} aria-label={underlineTitle(t, 'blue', colorNames)} onClick={() => void markBlock(pop.block, 'blue', 'underline')}>
                <Underline size={15} />
              </button>
              {slug && <CopyLinkButton className="rd-mt" link={{ kind: 'work', slug, lang: workLang, block: pop.block.id }} />}
              <div className="wk-cite">
                <CopyMenu load={() => workQuotable(workId, pop.block.id)} onMessage={(text, error) => setToast({ text, error })} onDone={() => setPop(null)}>
                  <button
                    type="button"
                    role="menuitem"
                    className="cite-menu-item"
                    onClick={() => {
                      setPop(null);
                      setErrata({ workId, blockId: pop.block.id });
                    }}
                  >
                    <Flag size={13} /> {t('cite.errata')}
                  </button>
                </CopyMenu>
              </div>
            </div>
          )}
          {pop.kind === 'glossary' && (
            <div className="pop-note">
              <div className="pop-head">
                <span className="pop-label">{pop.entry.name}</span>
                <span className="pop-version">{t('work.glossary')}</span>
              </div>
              <p>
                <InlineText text={pop.entry.text} marks={pop.entry.marks} refs={[]} handlers={handlers} />
              </p>
            </div>
          )}
        </Popover>
      )}
      {errata && <ErrataDialog {...errata} onClose={() => setErrata(null)} onMessage={(text, error) => setToast({ text, error })} />}
      {toast && (
        <div className={`rd-toast${toast.error ? ' error' : ''}`} role="status">
          <span>{toast.text}</span>
          {toast.undo && (
            <button type="button" onClick={toast.undo}>
              {t('mark.undo')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
