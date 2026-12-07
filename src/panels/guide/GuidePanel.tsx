/**
 * Passage guide (PLAN §5.4) for the passage of the link group (verse or chapter): text in the main
 * versions, "What do the Socinians say?" (passages in the works from the reference index, grouped
 * by work, short excerpts only), cross references with preview, and rare original-language words.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { api, type CrossRef, type GuideHit, type Keyword, type PassageText } from '../../ipc/api';
import { useT } from '../../app/i18n';
import { useLinks, useSettings, type Passage } from '../../app/store';
import { openWork } from '../../app/workspaceApi';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { WORK_LANGS } from '../library/texts';
import { bibleVersionForLang, passageOf, passageRange, refLabel } from '../work/refs';
import { excerptSegments, groupByWork } from './excerpt';
import './guide.css';

/** Main free versions shown in the text section. */
const MAIN_VERSIONS = ['LUT1912', 'ELB1905', 'KJV', 'BSB', 'PLBG'];
const PAGE = 40;

type Scope = 'verse' | 'chapter';
type SectionKey = 'text' | 'socinians' | 'xrefs' | 'keywords';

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
  const [open, setOpen] = useState<Record<SectionKey, boolean>>({ text: true, socinians: true, xrefs: true, keywords: true });
  const [texts, setTexts] = useState<PassageText[]>([]);
  const [hits, setHits] = useState<GuideHit[]>([]);
  const [total, setTotal] = useState(0);
  const [xrefs, setXrefs] = useState<CrossRef[]>([]);
  const [keywords, setKeywords] = useState<Keyword[]>([]);
  const [error, setError] = useState<string | null>(null);

  const effScope: Scope = passage?.verse == null ? 'chapter' : scope;
  const range = useMemo(() => (passage ? passageRange(passage, effScope) : null), [passage, effScope]);
  const [from, to] = range ?? [0, 0];
  const xrefVersion = bibleVersionForLang(uiLang);

  useEffect(() => {
    api.guideRefLangs().then(setIndexed).catch(() => setIndexed([]));
  }, []);

  useEffect(() => {
    if (!range) return;
    setError(null);
    const versions = effScope === 'verse' ? MAIN_VERSIONS : [bibleVersionForLang(uiLang)];
    api.passageText(versions, from, to).then(setTexts).catch((e) => setError(String(e)));
    api.guideCrossRefs(from, to, xrefVersion).then(setXrefs).catch(() => setXrefs([]));
    api.guideKeywords(from, to).then(setKeywords).catch(() => setKeywords([]));
  }, [range, from, to, effScope, uiLang, xrefVersion]);

  const langIndexed = indexed.includes(lang);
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
      .catch((e) => alive && setError(String(e)));
    return () => {
      alive = false;
    };
  }, [range, from, to, lang, langIndexed]);

  const more = () =>
    api
      .guideWorkRefs(from, to, lang, hits.length, PAGE)
      .then((r) => setHits((h) => [...h, ...r.hits]))
      .catch((e) => setError(String(e)));

  const toggle = (k: SectionKey) => setOpen((o) => ({ ...o, [k]: !o[k] }));
  const go = (p: Passage) => group && setPassage(group, p);
  const works = useMemo(() => groupByWork(hits), [hits]);
  const label = (a: number, b: number) => refLabel(a, b, uiLang);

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
      </PanelHeader>
      <div className="gd-body">
        {error && <p className="error">{error}</p>}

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
                <span className="gd-work-title">{w.title}</span>
                {w.author && <span className="gd-work-author">{w.author}</span>}
              </div>
              {w.hits.map((h) => (
                <button key={h.refId} type="button" className="gd-hit" onClick={() => openWork(h.workId, h.blockId)}>
                  <span className="gd-hit-meta">
                    <span className={`gd-tier ${h.tier}`}>{t(`guide.tier.${h.tier}`)}</span>
                    <span className="gd-raw">{h.raw}</span>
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
                <span className="gd-xref-ref">{label(x.targetFrom, x.targetTo)}</span>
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
            {keywords.map((k) => (
              <button
                key={`${k.testament}${k.strong}`}
                type="button"
                className="gd-kw"
                onClick={() => setWord(group, { testament: k.testament, strong: k.strong, canonId: from })}
              >
                <span className={`gd-lemma ${k.testament === 'OT' ? 'hebrew' : ''}`}>{k.lemma ?? `${k.testament === 'OT' ? 'H' : 'G'}${k.strong}`}</span>
                <span className="gd-gloss">{(uiLang === 'de' ? k.glossDe : null) ?? k.glossEn ?? ''}</span>
                <span className="gd-kw-meta">
                  {k.testament === 'OT' ? 'H' : 'G'}
                  {k.strong} · {t('guide.occurrences', { n: k.total })}
                </span>
              </button>
            ))}
          </div>
        </Section>
      </div>
    </div>
  );
}
