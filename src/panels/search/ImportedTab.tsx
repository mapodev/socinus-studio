/**
 * Search tab "Imported" (F18): one full-text search over all imported modules (or one) — verses of
 * imported Bibles, sections of books, commentary, dictionary and devotional entries. With one
 * imported Bible chosen and a single word typed, the tab shows that Bible's concordance: verse
 * count, distribution over the books and the Strong numbers behind the word.
 */
import '../modules/texts';
import '../modules/indexTexts';
import { useEffect, useEffectEvent, useMemo, useState } from 'react';
import { Search, X } from 'lucide-react';
import { useT } from '../../app/i18n';
import { useLinks, useSettings } from '../../app/store';
import { openPanel } from '../../app/workspaceApi';
import { passageOf } from '../../app/contextmenu/common';
import { refAttrs } from '../../app/RefHoverCard';
import { formatReference, type DisplayLang } from '../../core/bibleref';
import { inTauri } from '../../ipc/api';
import { modulesApi, type EntryHit, type ModuleInfo } from '../../ipc/modules';
import { modIndexApi, type Concordance, type ImportedHits, type VerseHit } from '../../ipc/modindex';
import { goToRange, goToStrong } from '../modules/RichText';
import { usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { errorText } from '../../app/userData';

/**
 * One word (letters only; no operators, hyphens or apostrophes, which the index splits into
 * several terms): the concordance applies, else the tab runs a normal search.
 */
export function concordanceWord(q: string): string | null {
  const w = q.trim();
  return /^[\p{L}\p{M}]{2,60}$/u.test(w) ? w : null;
}

/** Book labels have Polish forms; anything else shows in English. */
const refLang = (lang: string): DisplayLang => (lang === 'de' || lang === 'pl' ? lang : 'en');

function bookLabel(book: number, lang: string): string {
  try {
    return formatReference(book * 1_000_000 + 1001, undefined, refLang(lang), 'short').replace(/\s*\d+[,:]\d+$/, '');
  } catch {
    return String(book);
  }
}

function verseLabel(h: VerseHit, lang: string): string {
  try {
    return formatReference(h.canonId, undefined, refLang(lang), 'short');
  } catch {
    return `${h.book} ${h.chapter}:${h.verse}`;
  }
}

export function ImportedTab({ props }: { props: PanelProps }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [group] = usePanelGroup(props);
  const [mods, setMods] = useState<ModuleInfo[] | null>(null);
  const [moduleId, setModuleId] = useState<number | null>((props.params.moduleId as number | undefined) ?? null);
  const [input, setInput] = useState((props.params.query as string | undefined) ?? '');
  const [query, setQuery] = useState(input.trim());
  const [hits, setHits] = useState<ImportedHits | null>(null);
  const [conc, setConc] = useState<Concordance | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const id = props.params.moduleId as number | undefined;
    if (id != null) setModuleId(id);
  }, [props.params.moduleId, props.params.nav]);
  useEffect(() => {
    if (!inTauri()) return setMods([]);
    modulesApi
      .list()
      .then((l) => setMods(l.filter((m) => m.enabled && m.kind !== 'crossrefs')))
      .catch(() => setMods([]));
  }, []);
  useEffect(() => {
    const id = setTimeout(() => setQuery(input.trim()), 220);
    return () => clearTimeout(id);
  }, [input]);

  const picked = mods?.find((m) => m.id === moduleId) ?? null;
  const word = picked?.kind === 'bible' ? concordanceWord(query) : null;

  // Errors are worded in the current UI language without searching again on a language switch.
  const searchError = useEffectEvent((e: unknown) => setError(errorText(e, t)));
  useEffect(() => {
    setError(null);
    if (!query || !inTauri()) {
      setHits(null);
      setConc(null);
      return;
    }
    let live = true;
    if (word && picked) {
      setHits(null);
      modIndexApi
        .concordance(picked.id, word, 200)
        .then((c) => live && setConc(c))
        .catch((e) => live && searchError(e));
    } else {
      setConc(null);
      modIndexApi
        .searchAll(query, moduleId, 80)
        .then((h) => live && setHits(h))
        .catch((e) => live && searchError(e));
    }
    return () => {
      live = false;
    };
  }, [query, moduleId, word, picked]);

  const openVerse = (h: VerseHit) => {
    const g = group ?? 'A';
    // Link groups carry canonical (KJV) numbers, like every other verse link.
    useLinks.getState().setPassage(g, passageOf(h.canonId));
    openPanel('reader', { version: h.module.code, group: g }, { reuse: true });
  };
  const openEntry = (h: EntryHit) => {
    if (h.kind === 'book') openPanel('book', { moduleId: h.module.id, sectionId: h.id, nav: Date.now() }, { reuse: true });
    else if (h.kind === 'commentary' && h.canonFrom != null) goToRange(group, h.canonFrom, h.canonTo ?? h.canonFrom);
    else if (h.kind === 'dictionary') openPanel('dictionary', { moduleId: h.module.id }, { reuse: true });
    else openPanel('home', {}, { reuse: true });
  };
  const maxBook = useMemo(() => Math.max(1, ...(conc?.byBook.map((b) => b[1]) ?? [1])), [conc]);

  const verseList = (list: VerseHit[]) =>
    list.map((h, i) => (
      <button key={`${h.module.id}-${h.canonId}-${i}`} type="button" className="search-hit" onClick={() => openVerse(h)} {...refAttrs(h.canonId, h.canonId, group)}>
        <span className="ref">
          {verseLabel(h, lang)}
          {moduleId == null && ` · ${h.module.short || h.module.title}`}
        </span>
        <span className="txt" lang={h.module.lang || undefined}>
          {h.snippet}
        </span>
      </button>
    ));

  return (
    <>
      <div className="search-input-wrap">
        <div className="search-input">
          <Search size={15} />
          <input
            autoFocus
            value={input}
            placeholder={t('search.placeholder.imported')}
            aria-label={t('search.placeholder.imported')}
            spellCheck={false}
            onChange={(e) => setInput(e.target.value)}
          />
          {input && (
            <button type="button" className="icon-btn" onClick={() => setInput('')} aria-label={t('search.clear')} title={t('search.clear')}>
              <X size={14} />
            </button>
          )}
        </div>
      </div>
      <div className="search-filters">
        <select aria-label={t('search.imported.all')} value={moduleId ?? ''} onChange={(e) => setModuleId(e.target.value ? Number(e.target.value) : null)}>
          <option value="">{t('search.imported.all')}</option>
          {(mods ?? []).map((m) => (
            <option key={m.id} value={m.id}>
              {m.short ? `${m.short} · ` : ''}
              {m.title} ({t(`modules.kind.${m.kind}`)})
            </option>
          ))}
        </select>
      </div>
      {mods && mods.length === 0 && <p className="muted search-empty">{t('search.imported.noModules')}</p>}
      {picked?.kind === 'bible' && !word && <p className="muted search-imp-hint">{t('search.imported.concHint')}</p>}
      {error && <p className="error">{error}</p>}
      <div className="search-imp">
        {conc && (
          <section className="search-conc" aria-label={t('search.conc.title', { word: word ?? conc.word, n: conc.total })}>
            <h4>{t('search.conc.title', { word: word ?? conc.word, n: conc.total.toLocaleString(lang) })}</h4>
            {conc.byBook.length > 0 && (
              <div className="search-conc-books" aria-label={t('search.conc.byBook')}>
                {conc.byBook.map(([book, n]) => (
                  <div key={book} className="search-conc-book" title={`${bookLabel(book, lang)}: ${n}`}>
                    <span className="name">{bookLabel(book, lang)}</span>
                    <span className="bar">
                      <span style={{ width: `${Math.max(2, (n / maxBook) * 100)}%` }} />
                    </span>
                    <span className="n">{n}</span>
                  </div>
                ))}
              </div>
            )}
            {conc.strongs.length > 0 && (
              <div className="search-conc-strongs" aria-label={t('search.conc.strongs')}>
                <span className="muted">{t('search.conc.strongs')}:</span>
                {conc.strongs.map((s) => (
                  <button key={s.strong} type="button" className="search-conc-strong" onClick={() => goToStrong(group, s.strong)}>
                    {s.strong} <span className="muted">{s.count}</span>
                  </button>
                ))}
              </div>
            )}
            {conc.hits.length < conc.total && <p className="muted">{t('search.conc.more', { n: conc.hits.length, total: conc.total })}</p>}
            {verseList(conc.hits)}
          </section>
        )}
        {hits && (
          <>
            {hits.verses.length === 0 && hits.entries.length === 0 && <p className="muted search-empty">{t('search.imported.none')}</p>}
            {hits.verses.length > 0 && (
              <section>
                <h4>{t('search.imported.verses', { n: hits.verses.length })}</h4>
                {verseList(hits.verses)}
              </section>
            )}
            {hits.entries.length > 0 && (
              <section>
                <h4>{t('search.imported.entries', { n: hits.entries.length })}</h4>
                {hits.entries.map((h) => (
                  <button key={`${h.module.id}-${h.id}`} type="button" className="search-hit" onClick={() => openEntry(h)}>
                    <span className="ref">
                      {h.title || (h.canonFrom != null ? formatReference(h.canonFrom, h.canonTo ?? undefined, refLang(lang), 'short') : '')}
                      {` · ${h.module.short || h.module.title}`}
                    </span>
                    <span className="txt" lang={h.module.lang || undefined}>
                      {h.snippet}
                    </span>
                  </button>
                ))}
              </section>
            )}
          </>
        )}
      </div>
    </>
  );
}
