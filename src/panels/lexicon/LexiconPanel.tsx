/**
 * Lexicon: Strong entry of the word chosen in the link group — lemma, transliteration,
 * pronunciation, gloss and meaning in the interface language (field-level fallback marked), source, the
 * morphology of the clicked word in plain words, clickable references, and the word-study switch.
 */
import { Fragment, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChartColumn, Copy, Quote } from 'lucide-react';
import { CopyMenu, useCopyRunner } from '../../app/cite/CopyMenu';
import { lexiconQuotable } from '../../app/cite/copy';
import { api, type LexiconEntry, type SrcWord } from '../../ipc/api';
import { useLinks, useSettings, type LinkGroup, type WordFocus } from '../../app/store';
import { useT } from '../../app/i18n';
import { Floating, insideAny } from '../../app/floating';
import { openPanel } from '../../app/workspaceApi';
import { formatReference, fromCanonId } from '../../core/bibleref';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import { CopyLinkButton } from '../../app/CopyLinkButton';
import type { PanelProps } from '../registry';
import { usePanelVisible } from '../usePanelVisible';
import { useFollowWhileVisible } from '../useFollowWhileVisible';
import { definitionRuns, type RunLink } from './lexiconMarkup';
import { openContextMenu } from '../../app/contextmenu/open';
import '../search/ctxItems';
import { entryText } from './entryText';
import { LangBadge } from './LangBadge';
import { parseMorph } from './morph';
import { describeMorph } from './morphLabels';
import './texts';
import './lexicon.css';
import { ModuleStrongEntries } from '../modules/DictionaryPanel';

export function strongLabel(testament: 'OT' | 'NT', number: number): string {
  return `${testament === 'OT' ? 'H' : 'G'}${number}`;
}

/** Follows a link from a definition: passages go to the group, Strong numbers become the group word. */
export function followLink(group: LinkGroup | null, link: RunLink): void {
  if (!group) return;
  const links = useLinks.getState();
  if (link.kind === 'passage') {
    const ref = fromCanonId(link.canonFrom);
    links.setPassage(group, { book: ref.book, chapter: ref.chapter, verse: ref.verse });
  } else {
    links.setWord(group, { testament: link.testament, strong: link.number });
  }
}

/** A clicked word: its entry and, for the morphology, the clicked source word. */
const focusKey = (w: WordFocus | null) => (w ? `${w.testament}${w.strong}:${w.srcWordId ?? ''}:${w.canonId ?? ''}` : '');

export function LexiconPanel(props: PanelProps) {
  const t = useT();
  const [group] = usePanelGroup(props);
  const uiLang = useSettings((s) => s.uiLang);
  const linked = useLinks((s) => (group ? s.word[group] : null));
  // A hidden tab keeps its entry; a visible one follows the word the user stops at.
  const word = useFollowWhileVisible<WordFocus | null>(linked, usePanelVisible(props.api), { key: focusKey, idle: null });
  const [entry, setEntry] = useState<LexiconEntry | null>(null);
  const [missing, setMissing] = useState(false);
  const [src, setSrc] = useState<SrcWord | null>(null);

  useEffect(() => {
    if (!word) return;
    let live = true;
    api
      .lexiconEntry(word.testament, word.strong, uiLang)
      .then((e) => {
        if (!live) return;
        setEntry(e);
        setMissing(e === null);
      })
      .catch(() => live && (setEntry(null), setMissing(true)));
    return () => {
      live = false;
    };
  }, [word, uiLang]);

  useEffect(() => {
    setSrc(null);
    if (!word?.srcWordId) return;
    let live = true;
    api
      .getSrcWords([word.srcWordId], uiLang)
      .then((rows) => live && setSrc(rows[0] ?? null))
      .catch(() => live && setSrc(null));
    return () => {
      live = false;
    };
  }, [word, uiLang]);

  const text = entry ? entryText(entry) : null;
  const hebrew = entry?.testament === 'OT';
  const openStudy = () => openPanel('wordstudy', { group }, { reuse: true });

  return (
    <div className="panel lexicon">
      <PanelHeader props={props}>
        <span className="panel-title">{t('panel.lexicon')}</span>
        {entry && <LexiconCopy entry={entry} />}
        {entry && (
          <button type="button" className="lx-study-btn" onClick={openStudy} title={t('lexicon.openStudy')}>
            <ChartColumn size={15} aria-hidden />
            <span>{t('lexicon.openStudy')}</span>
          </button>
        )}
        {entry && <CopyLinkButton link={{ kind: 'word', testament: entry.testament, number: entry.number }} />}
      </PanelHeader>
      <div className="lexicon-body lx-body">
        {!word && <p className="muted">{t('lexicon.empty')}</p>}
        {word && missing && <p className="muted">{t('lexicon.notFound', { strong: strongLabel(word.testament, word.strong) })}</p>}
        {entry && text && (
          <article
            aria-labelledby={`${props.api.id}-lemma`}
            onContextMenu={(e) => {
              if (!word) return;
              e.preventDefault();
              const sel = window.getSelection();
              const textSelection = sel && !sel.isCollapsed && sel.anchorNode && e.currentTarget.contains(sel.anchorNode) ? sel.toString().trim() || undefined : undefined;
              void openContextMenu(
                { kind: 'lexiconEntry', testament: word.testament, strong: word.strong, lemma: entry.lemma ?? null, group, textSelection, quote: async () => lexiconQuotable(entry, uiLang) },
                { x: e.clientX, y: e.clientY },
              );
            }}
          >
            <h2 id={`${props.api.id}-lemma`} className={`lx-lemma ${hebrew ? 'hebrew' : 'greek'}`} lang={hebrew ? 'he' : 'grc'}>
              {entry.lemma}
            </h2>
            <div className="lx-meta">
              <span className="strong-no">{strongLabel(entry.testament, entry.number)}</span>
              {entry.translit && <span className="lx-translit">{entry.translit}</span>}
              {entry.pronunciation && (
                <span className="lx-pron" title={t('lexicon.pronunciation')}>
                  /{entry.pronunciation}/
                </span>
              )}
              {entry.headClass && entry.headClass !== 'inhalt' && <span className="lx-tag">{t(`lexicon.class.${entry.headClass}`)}</span>}
            </div>
            {text.gloss && (
              <p className="lx-gloss">
                {text.gloss.text}
                <LangBadge text={text.gloss} />
              </p>
            )}

            {src && word && <MorphHere src={src} word={word} />}

            {text.def && (
              <section className="lx-section">
                <h3 className="lx-heading">{t('lexicon.definition')}</h3>
                {text.def.fallback && <p className="lx-note">{t('lexicon.fallback', { lang: t(`lexicon.lang.${text.def.lang}`) })}</p>}
                <Definition html={text.def.text} testament={entry.testament} group={group} />
              </section>
            )}
            {text.sourceKey && <p className="lx-source">{t('lexicon.source', { source: t(text.sourceKey) })}</p>}
            <button type="button" className="lx-study-wide" onClick={openStudy}>
              <ChartColumn size={16} aria-hidden /> {t('lexicon.openStudy')}
            </button>
          </article>
        )}
        {word && <ModuleStrongEntries testament={word.testament} number={word.strong} group={group} sectionClass="lx-section" headingClass="lx-heading" />}
      </div>
    </div>
  );
}

/** Copy the entry with its citation, or as a footnote / BibTeX entry (L17, N32). */
function LexiconCopy({ entry }: { entry: LexiconEntry }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [open, setOpen] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const popId = useId();
  useEffect(() => {
    if (!msg) return;
    const timer = setTimeout(() => setMsg(null), 3000);
    return () => clearTimeout(timer);
  }, [msg]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => box.current && !insideAny(e.target, box.current, pop.current) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);
  const onMessage = (text: string, error?: boolean) => setMsg({ text, error });
  const run = useCopyRunner(onMessage);
  const load = async () => lexiconQuotable(entry, uiLang);
  return (
    <div className="lx-cite" ref={box}>
      <button type="button" className="icon-btn" title={t('cite.format.cited')} aria-label={t('cite.format.cited')} onClick={() => void run(load, 'cited')}>
        <Copy size={15} />
      </button>
      <button type="button" className={`icon-btn${open ? ' on' : ''}`} title={t('cite.copyAs')} aria-label={t('cite.copyAs')} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? popId : undefined} onClick={() => setOpen((o) => !o)}>
        <Quote size={15} />
      </button>
      {open && (
        <Floating id={popId} anchor={box} align="end" floatingRef={pop} className="cite-pop">
          <CopyMenu load={load} onMessage={onMessage} onDone={() => setOpen(false)} />
        </Floating>
      )}
      {msg && (
        <Floating anchor={box} align="end" className={`cite-status${msg.error ? ' error' : ''}`} role="status">
          {msg.text}
        </Floating>
      )}
    </div>
  );
}

/** Morphology of the clicked source word, explained. */
function MorphHere({ src, word }: { src: SrcWord; word: WordFocus }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const desc = useMemo(() => (src.morph ? describeMorph(parseMorph(src.morph, src.testament), uiLang) : null), [src, uiLang]);
  if (src.strong !== word.strong) return null;
  const hebrew = src.testament === 'OT';
  return (
    <section className="lx-section lx-here">
      <h3 className="lx-heading">{t('lexicon.here')}</h3>
      <div className="lx-here-word">
        <span className={hebrew ? 'hebrew' : 'greek'} lang={hebrew ? 'he' : 'grc'} dir={hebrew ? 'rtl' : 'ltr'}>
          {src.surface.replace(/[/\\]/g, '')}
        </span>
        {src.gloss && (
          <span className="lx-here-gloss">
            „{src.gloss.text}“
            <LangBadge text={src.gloss} />
          </span>
        )}
      </div>
      {desc && (
        <>
          <p className="lx-morph">{desc.summary}</p>
          {desc.parts.length > 1 && (
            <dl className="lx-parts" aria-label={t('lexicon.parts')}>
              {desc.parts.map((p, i) => (
                <Fragment key={i}>
                  <dt>{p.strong ? `${p.role} G${p.strong}` : p.role}</dt>
                  <dd>{p.terms.join(', ')}</dd>
                </Fragment>
              ))}
            </dl>
          )}
          <p className="lx-code">
            {t('lexicon.morphCode')}: <code>{src.morph}</code>
          </p>
        </>
      )}
    </section>
  );
}

/** Definition with styles and clickable references (never raw HTML). */
function Definition({ html, testament, group }: { html: string; testament: 'OT' | 'NT'; group: LinkGroup | null }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const runs = useMemo(() => definitionRuns(html, testament), [html, testament]);
  const refLang = uiLang;
  return (
    <div className="definition lx-def">
      {runs.map((r, i) => {
        const cls = `${r.bold ? 'b' : ''}${r.italic ? ' i' : ''}`.trim() || undefined;
        if (!r.link || !group) {
          return (
            <span key={i} className={cls}>
              {r.text}
            </span>
          );
        }
        const link = r.link;
        const label =
          link.kind === 'passage'
            ? t('lexicon.goPassage', { ref: formatReference(link.canonFrom, link.canonTo, refLang, 'short'), group })
            : t('lexicon.goStrong', { strong: strongLabel(link.testament, link.number) });
        return (
          <button
            key={i}
            type="button"
            className={`lx-link ${link.kind}${cls ? ` ${cls}` : ''}`}
            title={label}
            aria-label={label}
            onClick={() => followLink(group, link)}
          >
            {r.text}
          </button>
        );
      })}
    </div>
  );
}
