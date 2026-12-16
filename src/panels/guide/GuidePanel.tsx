/**
 * Passage page (PLAN §5.4, FEATURES 0.3: Passage + Exegetical Guide equivalent) for the passage of the
 * link group (verse or chapter): text in the free editions, the original-language words (lemma,
 * transliteration, gloss, plain-language morphology → word study), repetitions within the passage
 * (B26), outline from section headings (L55, L56), rare key words, cross references, "What do the
 * Socinians say?" (short excerpts only) and links on (book page, context rail). Every section folds;
 * which sections are open is remembered.
 */
import { useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from 'react';
import { BookMarked, ChevronRight, Milestone, PanelRight, Waypoints } from 'lucide-react';
import { api, entityApi, type CrossRef, type GuideHit, type Keyword, type PassageText } from '../../ipc/api';
import type { OriginalText, Outline } from '../../ipc/entity';
import type { WordInfo } from '../../ipc/reader';
import { useT } from '../../app/i18n';
import { useLinks, useSettings, type Passage } from '../../app/store';
import { openEntity, openPanel, openWork } from '../../app/workspaceApi';
import { refAttrs } from '../../app/RefHoverCard';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { WORK_LANGS } from '../library/texts';
import { bibleVersionForLang, passageOf, passageRange, refLabel } from '../work/refs';
import { LangBadge } from '../lexicon/LangBadge';
import { excerptSegments, groupByWork } from './excerpt';
import { OriginalWords } from './OriginalWords';
import { lemmaKey, repetitionSlots, type Selection } from './original';
import './texts';
import './guide.css';
import { PresentButton } from '../slides/PresentMenu';
import { errorText } from '../../app/userData';
import { FIND_ROOT } from '../../app/find/registry';
import { instantAttrs } from '../../app/instantTargets';

/** Main free versions shown in the text section. */
const MAIN_VERSIONS = ['LUT1912', 'ELB1905', 'KJV', 'BSB', 'PLBG'];
const PAGE = 40;
const OPEN_KEY = 'sozzini.guide.sections';

type Scope = 'verse' | 'chapter';
type SectionKey = 'text' | 'original' | 'repetitions' | 'outline' | 'socinians' | 'xrefs' | 'keywords';
const DEFAULT_OPEN: Record<SectionKey, boolean> = {
  text: true,
  original: true,
  repetitions: true,
  outline: true,
  socinians: true,
  xrefs: true,
  keywords: true,
};

function loadOpen(): Record<SectionKey, boolean> {
  try {
    const raw = localStorage.getItem(OPEN_KEY);
    return raw ? { ...DEFAULT_OPEN, ...(JSON.parse(raw) as Partial<Record<SectionKey, boolean>>) } : DEFAULT_OPEN;
  } catch {
    return DEFAULT_OPEN;
  }
}

function Section({ id, title, count, open, onToggle, children }: { id: SectionKey; title: string; count?: ReactNode; open: boolean; onToggle: (k: SectionKey) => void; children: ReactNode }) {
  return (
    <section className={`gd-sec${open ? ' open' : ''}`}>
      <button type="button" className="gd-sec-head" onClick={() => onToggle(id)} aria-expanded={open}>
        <ChevronRight size={15} className="gd-twisty" />
        <span className="gd-sec-title">{title}</span>
        {count != null && <span className="gd-sec-count">{count}</span>}
      </button>
      {open && <div className="gd-sec-body">{children}</div>}
    </section>
  );
}

export function GuidePanel(props: PanelProps) {
  const t = useT();
  const [group] = usePanelGroup(props);
  const uiLang = useSettings((s) => s.uiLang);
  const passage = useLinks((s) => (group ? s.passage[group] : null));
  const setPassage = useLinks((s) => s.setPassage);
  const setWord = useLinks((s) => s.setWord);

  const [scope, setScope] = useState<Scope>('verse');
  const [lang, setLang] = useState<string>(uiLang === 'en' ? 'en' : 'de');
  const [indexed, setIndexed] = useState<string[]>([]);
  const [open, setOpen] = useState<Record<SectionKey, boolean>>(loadOpen);
  const [texts, setTexts] = useState<PassageText[]>([]);
  const [hits, setHits] = useState<GuideHit[]>([]);
  const [total, setTotal] = useState(0);
  const [xrefs, setXrefs] = useState<CrossRef[]>([]);
  const [keywords, setKeywords] = useState<Keyword[]>([]);
  const [original, setOriginal] = useState<OriginalText | null>(null);
  const [outline, setOutline] = useState<Outline | null>(null);
  const [selection, setSelection] = useState<Selection>(null);
  const [error, setError] = useState<string | null>(null);
  const outlineRef = useRef<HTMLOListElement>(null);

  const effScope: Scope = passage?.verse == null ? 'chapter' : scope;
  const range = useMemo(() => (passage ? passageRange(passage, effScope) : null), [passage, effScope]);
  const [from, to] = range ?? [0, 0];
  const xrefVersion = bibleVersionForLang(uiLang);

  useEffect(() => {
    api.guideRefLangs().then(setIndexed).catch(() => setIndexed([]));
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(OPEN_KEY, JSON.stringify(open));
    } catch {
      /* storage full or unavailable: the default applies next time */
    }
  }, [open]);

  useEffect(() => {
    if (!range) return;
    let alive = true;
    setError(null);
    setSelection(null);
    const versions = effScope === 'verse' ? MAIN_VERSIONS : [bibleVersionForLang(uiLang)];
    api.passageText(versions, from, to).then((r) => alive && setTexts(r)).catch((e) => alive && setError(errorText(e, t)));
    api.guideCrossRefs(from, to, xrefVersion).then((r) => alive && setXrefs(r)).catch(() => alive && setXrefs([]));
    api.guideKeywords(from, to, uiLang).then((r) => alive && setKeywords(r)).catch(() => alive && setKeywords([]));
    entityApi.original(from, to, uiLang).then((r) => alive && setOriginal(r)).catch(() => alive && setOriginal(null));
    entityApi.outline(from, to, xrefVersion).then((r) => alive && setOutline(r)).catch(() => alive && setOutline(null));
    return () => {
      alive = false;
    };
  }, [range, from, to, effScope, uiLang, xrefVersion, t]);

  // Long book outlines scroll so that the passage's section is in view.
  useEffect(() => {
    const ol = outlineRef.current;
    const here = ol?.querySelector<HTMLElement>('.here');
    if (ol && here) ol.scrollTop = Math.max(0, here.offsetTop - ol.clientHeight / 3);
  }, [outline, open.outline]);

  const langIndexed = indexed.includes(lang);
  // Not a dependency: a UI language switch must not drop the pages already loaded.
  const showWorkRefsError = useEffectEvent((e: unknown) => setError(errorText(e, t)));
  useEffect(() => {
    setHits([]);
    setTotal(0);
    if (!range || !langIndexed) return;
    let alive = true;
    api
      .guideWorkRefs(from, to, lang, 0, PAGE)
      .then((r) => {
        if (!alive) return;
        setHits(r.hits);
        setTotal(r.total);
      })
      .catch((e) => alive && showWorkRefsError(e));
    return () => {
      alive = false;
    };
  }, [range, from, to, lang, langIndexed]);

  const more = () =>
    api
      .guideWorkRefs(from, to, lang, hits.length, PAGE)
      .then((r) => setHits((h) => [...h, ...r.hits]))
      .catch((e) => setError(errorText(e, t)));

  const toggle = (k: SectionKey) => setOpen((o) => ({ ...o, [k]: !o[k] }));
  const go = (p: Passage) => group && setPassage(group, p);
  const works = useMemo(() => groupByWork(hits), [hits]);
  const label = (a: number, b: number) => refLabel(a, b, uiLang);
  const strongs = useMemo(() => new Map((original?.strongs ?? []).map((s) => [lemmaKey(s.testament, s.number), s])), [original]);
  const slots = useMemo(() => repetitionSlots(original?.repetitions ?? []), [original]);
  const studyWord = (w: WordInfo) => {
    if (!group || w.strong == null) return;
    setWord(group, { testament: w.testament, strong: w.strong, srcWordId: w.id, canonId: w.canonId });
    openPanel('wordstudy', { group }, { reuse: true });
  };
  const pick = (s: Selection) => setSelection((cur) => (JSON.stringify(cur) === JSON.stringify(s) ? null : s));

  if (!group || !passage) {
    return (
      <div className="panel guide">
        <PanelHeader props={props}>
          <span className="panel-title">{t('panel.guide')}</span>
        </PanelHeader>
        <p className="muted gd-pad">{t('guide.unlinked')}</p>
      </div>
    );
  }

  const repCount = (original?.repetitions.length ?? 0) + (original?.phrases.length ?? 0);

  return (
    <div className="panel guide">
      <PanelHeader props={props}>
        <span className="gd-passage">{label(from, effScope === 'chapter' ? from - (from % 1000) + 999 : to)}</span>
        <div className="gd-seg" role="radiogroup">
          {(['verse', 'chapter'] as const).map((s) => (
            <button
              key={s}
              type="button"
              role="radio"
              aria-checked={effScope === s}
              className={effScope === s ? 'active' : ''}
              disabled={s === 'verse' && passage.verse == null}
              onClick={() => setScope(s)}
            >
              {t(`guide.scope.${s}`)}
            </button>
          ))}
        </div>
        <PresentButton context={from ? { kind: 'guide', from, to } : null} />
      </PanelHeader>
      <div className="gd-body" {...FIND_ROOT}>
        {error && <p className="error">{error}</p>}

        <nav className="gd-links" aria-label={t('guide.links')}>
          <button type="button" className="gd-link" onClick={() => openEntity('book', passage.book)} {...instantAttrs('book', passage.book)}>
            <BookMarked size={14} aria-hidden="true" /> {t('guide.link.book')}
          </button>
          <button type="button" className="gd-link" onClick={() => openPanel('context', { group }, { reuse: true })}>
            <PanelRight size={14} aria-hidden="true" /> {t('guide.link.context')}
          </button>
          <button type="button" className="gd-link" onClick={() => openPanel('crossrefs', { group, canonId: from % 1000 === 0 ? from + 1 : from, version: xrefVersion }, { reuse: true })}>
            <Waypoints size={14} aria-hidden="true" /> {t('guide.link.xrefs')}
          </button>
          <button type="button" className="gd-link" onClick={() => openPanel('timeline', { group, canonId: from % 1000 === 0 ? from + 1 : from }, { reuse: true })}>
            <Milestone size={14} aria-hidden="true" /> {t('timeline.open')}
          </button>
        </nav>

        <Section id="text" title={t('guide.text')} open={open.text} onToggle={toggle}>
          {texts.map((pt) => (
            <div key={pt.version} className="gd-version">
              <span className="gd-vcode">{pt.version}</span>
              <p className="gd-vtext">
                {pt.verses.map((v) => (
                  <span key={`${v.chapter}.${v.verse}`}>
                    {(effScope === 'chapter' || pt.verses.length > 1) && <sup>{v.verse}</sup>}
                    {v.text}{' '}
                  </span>
                ))}
              </p>
            </div>
          ))}
        </Section>

        <Section id="original" title={t('guide.original')} count={original?.words.length || undefined} open={open.original} onToggle={toggle}>
          <p className="gd-hint">{t('guide.original.hint')}</p>
          {original && <OriginalWords data={original} uiLang={uiLang} selection={selection} onWord={studyWord} />}
        </Section>

        <Section id="repetitions" title={t('guide.repetitions')} count={repCount || undefined} open={open.repetitions} onToggle={toggle}>
          <p className="gd-hint">{t('guide.repetitions.hint')}</p>
          {original && repCount === 0 && <p className="muted">{t('guide.repetitions.none')}</p>}
          {original && original.repetitions.length > 0 && (
            <>
              <h4 className="gd-sub">{t('guide.repetitions.lemmas')}</h4>
              <div className="gd-reps">
                {original.repetitions.map((r) => {
                  const key = lemmaKey(r.testament, r.strong);
                  const s = strongs.get(key);
                  const active = selection?.kind === 'lemma' && selection.key === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      className={`gd-rep rep-c${slots.get(key) ?? 0}${active ? ' active' : ''}`}
                      aria-pressed={active}
                      onClick={() => pick({ kind: 'lemma', key })}
                    >
                      <span className={`gd-rep-lemma${r.testament === 'OT' ? ' hebrew' : ''}`}>{s?.lemma ?? key}</span>
                      <span className="gd-rep-gloss">
                        {s?.gloss?.text ?? ''}
                        <LangBadge text={s?.gloss} />
                      </span>
                      <span className="gd-rep-count">{t('guide.repetitions.count', { n: r.count })}</span>
                    </button>
                  );
                })}
              </div>
            </>
          )}
          {original && original.phrases.length > 0 && (
            <>
              <h4 className="gd-sub">{t('guide.repetitions.phrases')}</h4>
              <div className="gd-phrases">
                {original.phrases.map((p, i) => {
                  const active = selection?.kind === 'phrase' && selection.index === i;
                  return (
                    <button key={i} type="button" className={`gd-phrase${active ? ' active' : ''}`} aria-pressed={active} onClick={() => pick({ kind: 'phrase', index: i })}>
                      <span className={`gd-phrase-text${p.testament === 'OT' ? ' hebrew' : ''}`} dir={p.testament === 'OT' ? 'rtl' : 'ltr'}>
                        {p.text}
                      </span>
                      <span className="gd-rep-gloss">
                        {p.strongs
                          .map((n) => strongs.get(lemmaKey(p.testament, n))?.gloss?.text ?? '')
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                      <span className="gd-rep-count">{t('guide.repetitions.count', { n: p.count })}</span>
                    </button>
                  );
                })}
              </div>
            </>
          )}
          {selection && (
            <button type="button" className="gd-btn gd-clear" onClick={() => setSelection(null)}>
              {t('guide.repetitions.clear')}
            </button>
          )}
        </Section>

        <Section id="outline" title={t('guide.outline')} open={open.outline} onToggle={toggle}>
          {outline && outline.items.length === 0 && <p className="muted">{t('guide.outline.none')}</p>}
          {outline && outline.items.length > 0 && (
            <>
              <p className="gd-hint">{t('guide.outline.hint', { version: outline.version })}</p>
              <ol className="gd-outline" ref={outlineRef}>
                {outline.items.map((it, i) => {
                  const here = outline.current.includes(i);
                  return (
                    <li key={i} className={`gd-ol-item level-${it.level}${here ? ' here' : ''}`}>
                      <button type="button" onClick={() => go(passageOf(it.canonId, it.canonId))} {...refAttrs(it.canonId, it.canonId, group)}>
                        <span className="gd-ol-ref">
                          {it.chapter}
                          {uiLang === 'de' ? ',' : ':'}
                          {Math.max(1, it.verse)}
                        </span>
                        <span className="gd-ol-text">{it.text}</span>
                        {here && <span className="gd-ol-here">{t('guide.outline.here')}</span>}
                      </button>
                    </li>
                  );
                })}
              </ol>
            </>
          )}
        </Section>

        <Section
          id="socinians"
          title={t('guide.socinians')}
          count={langIndexed && total > 0 ? total : undefined}
          open={open.socinians}
          onToggle={toggle}
        >
          <div className="gd-langs" role="radiogroup" aria-label={t('guide.lang')}>
            {WORK_LANGS.map((l) => {
              const ok = indexed.includes(l);
              return (
                <button
                  key={l}
                  type="button"
                  role="radio"
                  aria-checked={lang === l}
                  className={`gd-lang${lang === l ? ' active' : ''}${ok ? '' : ' pending'}`}
                  title={ok ? t(`library.lang.${l}`) : `${t(`library.lang.${l}`)} – ${t('guide.notIndexedShort')}`}
                  onClick={() => setLang(l)}
                >
                  {l.toUpperCase()}
                </button>
              );
            })}
          </div>
          {!langIndexed && indexed.length > 0 && (
            <p className="gd-note">{t('guide.notIndexed', { langs: indexed.map((l) => l.toUpperCase()).join(', ') })}</p>
          )}
          {langIndexed && total === 0 && <p className="muted">{t('guide.none')}</p>}
          {works.map((w) => (
            <div key={w.workId} className="gd-work">
              <div className="gd-work-head">
                <button type="button" className="gd-work-title" onClick={() => openEntity('work', w.workId)} {...instantAttrs('work', w.workId)}>
                  {w.title}
                </button>
                {w.author && (
                  <button type="button" className="gd-work-author" onClick={() => openEntity('author', w.author!)} {...instantAttrs('author', w.author!)}>
                    {w.author}
                  </button>
                )}
              </div>
              {w.hits.map((h) => (
                <button key={h.refId} type="button" className="gd-hit" onClick={() => openWork(h.workId, h.blockId)}>
                  <span className="gd-hit-meta">
                    <span className={`gd-tier ${h.tier}`}>{t(`guide.tier.${h.tier}`)}</span>
                    <span className="gd-raw" {...refAttrs(h.canonFrom, h.canonTo, group)}>
                      {h.raw}
                    </span>
                    {h.inFootnote && <span className="gd-fn">{t('guide.footnote')}</span>}
                    <span className="gd-sect">{h.sectionTitle}</span>
                  </span>
                  <span className="gd-excerpt" lang={h.workLang}>
                    {excerptSegments(h.excerpt).map((s, i) => (s.highlighted ? <mark key={i}>{s.text}</mark> : <span key={i}>{s.text}</span>))}
                  </span>
                </button>
              ))}
            </div>
          ))}
          {langIndexed && hits.length < total && (
            <div className="gd-more">
              <span className="muted">{t('guide.shown', { shown: hits.length, total })}</span>
              <button type="button" className="gd-btn" onClick={more}>
                {t('guide.more')}
              </button>
            </div>
          )}
        </Section>

        <Section id="xrefs" title={t('guide.xrefs')} count={xrefs.length || undefined} open={open.xrefs} onToggle={toggle}>
          {xrefs.length === 0 && <p className="muted">{t('guide.xrefs.none')}</p>}
          {xrefs.map((x) => (
            <button key={`${x.targetFrom}-${x.targetTo}`} type="button" className="gd-xref" onClick={() => go(passageOf(x.targetFrom, x.targetTo))}>
              <span className="gd-xref-head">
                <span className="gd-xref-ref" {...refAttrs(x.targetFrom, x.targetTo, group)}>
                  {label(x.targetFrom, x.targetTo)}
                </span>
                {effScope === 'chapter' && <span className="gd-xref-src">{label(x.sourceCanon, x.sourceCanon)}</span>}
              </span>
              <span className="gd-xref-text">{x.preview}</span>
            </button>
          ))}
        </Section>

        <Section id="keywords" title={t('guide.keywords')} count={keywords.length || undefined} open={open.keywords} onToggle={toggle}>
          <p className="gd-hint">{t('guide.keywords.hint')}</p>
          {keywords.length === 0 && <p className="muted">{t('guide.keywords.none')}</p>}
          <div className="gd-kws">
            {keywords.map((k) => {
              const id = `${k.testament === 'OT' ? 'H' : 'G'}${k.strong}`;
              return (
                <div key={id} className="gd-kw">
                  <button type="button" className="gd-kw-main" onClick={() => setWord(group, { testament: k.testament, strong: k.strong, canonId: from })}>
                    <span className={`gd-lemma ${k.testament === 'OT' ? 'hebrew' : ''}`}>{k.lemma ?? id}</span>
                    <span className="gd-gloss">
                      {k.gloss?.text ?? ''}
                      <LangBadge text={k.gloss} />
                    </span>
                    <span className="gd-kw-meta">
                      {id} · {t('guide.occurrences', { n: k.total })}
                    </span>
                  </button>
                  <button type="button" className="gd-kw-page" onClick={() => openEntity('word', id)} {...instantAttrs('word', id)} title={t('guide.link.word')} aria-label={t('guide.link.word')}>
                    <BookMarked size={13} aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
        </Section>
      </div>
    </div>
  );
}
