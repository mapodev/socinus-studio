/**
 * Text differences report of the compare panel (lazy-loaded): two editions of the chapter (or of the
 * linked passage) verse by verse, with the differing words marked inline, options to ignore case,
 * punctuation and accents or to compare by lemma, and an export as Markdown or CSV. The chapters
 * load through `readerApi.chapter` (read guard as in the reader); text of an edition flagged `protected`
 * goes into the export file only as far as the export guard grants it (`userApi.exportQuotes`), the
 * rest stays a reference.
 */
import { useEffect, useMemo, useState } from 'react';
import { ArrowLeftRight, Download } from 'lucide-react';
import { api, readerApi, userApi, type Anchor } from '../../ipc/api';
import type { ChapterData } from '../../ipc/reader';
import { bookName } from '../../core/bibleref';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { errorText } from '../../app/userData';
import { refLabel } from '../crossrefs/CrossrefsPanel';
import { compareVerses, DEFAULT_OPTIONS, kindOf, pieces, reportCsv, reportMarkdown, wordsOf, type DiffKind, type DiffOptions, type LemmaOf, type ReportMeta, type ReportVerse } from './textDiff';
import './reportTexts';

export interface Edition {
  version: string;
  title: string;
  lang: string;
  protected: boolean;
}

interface Props {
  editions: readonly Edition[];
  book: number;
  chapter: number;
  /** The linked passage (canon ids). */
  from: number;
  to: number;
}

/** Lemma keys of the tokens of a chapter: linked original words first, else the edition's own numbers. */
export function lemmaLookup(data: Pick<ChapterData, 'words' | 'tokenStrongs'>): LemmaOf | null {
  if (data.words.length === 0 && data.tokenStrongs.length === 0) return null;
  const words = new Map(data.words.filter((w) => w.strong != null).map((w) => [w.id, `${w.testament}${w.strong}`]));
  const own = new Map<string, string>();
  for (const t of data.tokenStrongs) {
    const k = `${t.canonId}:${t.tokenIndex}`;
    if (!own.has(k)) own.set(k, `${t.testament}${t.strong}`);
  }
  return (canonId, token) => {
    for (const id of token.srcWordIds) {
      const l = words.get(id);
      if (l) return l;
    }
    return own.get(`${canonId}:${token.index}`) ?? null;
  };
}

function reportVerses(data: ChapterData): { verses: ReportVerse[]; lemmas: boolean } {
  const lemmaOf = lemmaLookup(data);
  // Verse 0 is a book or psalm title some editions carry: not a verse to compare.
  const verses = data.verses.filter((v) => v.canonId % 1000 !== 0).map((v) => ({ canonId: v.canonId, chapter: v.chapter, verse: v.verse, text: v.text, words: wordsOf(v.text, v.tokensJson, v.canonId, lemmaOf ?? undefined) }));
  return { verses, lemmas: verses.some((v) => v.words.some((w) => w.lemma)) };
}

/** Second edition by default: the next one in the same language, else the next one. */
function partner(editions: readonly Edition[], a: string): string {
  const lang = editions.find((e) => e.version === a)?.lang;
  return (editions.find((e) => e.version !== a && e.lang === lang) ?? editions.find((e) => e.version !== a))?.version ?? a;
}

/** Protected verses one export asks the guard for (`user_export_quotes` takes at most 50). */
const QUOTE_BATCH = 50;

export default function DiffReport({ editions, book, chapter, from, to }: Props) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [a, setA] = useState(() => editions[0]?.version ?? '');
  const [b, setB] = useState(() => partner(editions, editions[0]?.version ?? ''));
  const [opts, setOpts] = useState<DiffOptions>(DEFAULT_OPTIONS);
  const [scope, setScope] = useState<'chapter' | 'passage'>('chapter');
  const [data, setData] = useState<{ key: string; a: ChapterData; b: ChapterData } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [format, setFormat] = useState<'md' | 'csv'>('md');
  const key = `${a}|${b}|${book}|${chapter}`;

  useEffect(() => {
    if (!a || !b || a === b) return;
    let live = true;
    setError(null);
    Promise.all([readerApi.chapter(a, book, chapter, lang), readerApi.chapter(b, book, chapter, lang)])
      .then(([da, db]) => live && setData({ key, a: da, b: db }))
      .catch((e: unknown) => live && setError(errorText(e, t)));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, lang]);

  const sides = useMemo(() => {
    if (!data || data.key !== key) return null;
    const inScope = (v: ReportVerse) => scope === 'chapter' || (v.canonId >= from && v.canonId <= to);
    const ra = reportVerses(data.a);
    const rb = reportVerses(data.b);
    return { a: ra.verses.filter(inScope), b: rb.verses.filter(inScope), lemmas: ra.lemmas && rb.lemmas };
  }, [data, key, scope, from, to]);
  const effective: DiffOptions = { ...opts, byLemma: opts.byLemma && !!sides?.lemmas };
  const rows = useMemo(() => (sides ? compareVerses(sides.a, sides.b, effective) : []), [sides, effective.ignoreCase, effective.ignorePunct, effective.ignoreAccents, effective.byLemma]); // eslint-disable-line react-hooks/exhaustive-deps
  const total = sides ? new Set([...sides.a, ...sides.b].map((v) => v.canonId)).size : 0;

  const edA = editions.find((e) => e.version === a);
  const edB = editions.find((e) => e.version === b);
  const ref = (id: number) => refLabel(id, id, lang);
  const kindLabel = (k: DiffKind) => t(`cmpReport.kind.${k}`, { a, b });
  const optionText = [opts.ignoreCase && t('cmpReport.ignoreCase'), opts.ignorePunct && t('cmpReport.ignorePunct'), opts.ignoreAccents && t('cmpReport.ignoreAccents'), effective.byLemma && t('cmpReport.byLemma')]
    .filter(Boolean)
    .join(' · ');

  const toggle = (k: keyof DiffOptions) => setOpts((o) => ({ ...o, [k]: !o[k] }));

  /**
   * Verses of a protected edition the export guard grants: one `exportQuotes` call (one action of
   * the export rule) for at most 50 differing verses; the rest, and everything after a refusal,
   * stays a reference.
   */
  const granted = async (): Promise<{ allowed: Set<string>; held: number }> => {
    const allowed = new Set<string>();
    let held = 0;
    for (const ed of [edA, edB]) {
      if (!ed?.protected) continue;
      const ids = rows.filter((d) => (ed.version === a ? d.a : d.b)).map((d) => d.canonId);
      const once = ids.slice(0, QUOTE_BATCH);
      held += ids.length - once.length;
      const anchors: Anchor[] = once.map((id) => ({ type: 'bible', version: ed.version, canonFrom: id, canonTo: id }));
      try {
        const qs = await userApi.exportQuotes(anchors, ed.version);
        once.forEach((id, j) => (qs[j]?.text ? allowed.add(`${ed.version}:${id}`) : (held += 1)));
      } catch {
        held += once.length;
      }
    }
    return { allowed, held };
  };

  const exportReport = async () => {
    try {
      const scopeLabel = scope === 'chapter' ? `${bookName(book, lang) ?? book} ${chapter}` : refLabel(from, to, lang);
      const title = t('cmpReport.title');
      const target = await api.pickSaveTarget(format, `${title} ${scopeLabel} ${a}-${b}.${format}`);
      if (!target) return;
      const g = await granted();
      const meta: ReportMeta = {
        title,
        scope: scopeLabel,
        a: { code: a, title: edA?.title ?? a },
        b: { code: b, title: edB?.title ?? b },
        options: optionText || t('cmpReport.exact'),
        ref,
        allowed: (code, id) => !editions.find((e) => e.version === code)?.protected || g.allowed.has(`${code}:${id}`),
        kind: kindLabel,
        withheld: t('cmpReport.withheld'),
      };
      const path = await api.saveTextFile(target.ticket, format, format === 'md' ? reportMarkdown(rows, meta) : reportCsv(rows, meta));
      setMessage({ text: [t('cmpReport.saved', { path }), g.held > 0 ? t('cmpReport.heldBack', { n: g.held }) : ''].filter(Boolean).join(' ') });
    } catch (e) {
      setMessage({ text: errorText(e, t), error: true });
    }
  };

  const select = (value: string, set: (v: string) => void, label: string) => (
    <select value={value} onChange={(e) => set(e.target.value)} aria-label={label}>
      {editions.map((e) => (
        <option key={e.version} value={e.version}>
          {e.version} · {e.title}
        </option>
      ))}
    </select>
  );

  const line = (code: string, v: ReportVerse | null, marks: ReadonlySet<number>, side: 'a' | 'b') => {
    const ed = editions.find((e) => e.version === code);
    return (
      <div className="cmp-rep-line">
        <span className="cmp-rep-code">{code}</span>
        <span
          className={`cmp-text${ed?.protected ? ' protected' : ''}`}
          lang={ed?.lang}
          onCopy={ed?.protected ? (e) => e.preventDefault() : undefined}
          onContextMenu={ed?.protected ? (e) => e.preventDefault() : undefined}
        >
          {v ? (
            pieces(v, marks).map((p, i) =>
              p.mark ? (
                <span key={i} className={`cmp-diff cmp-rep-${side}`}>
                  {p.text}
                </span>
              ) : (
                p.text
              ),
            )
          ) : (
            <em className="muted">{t('cmpReport.missing')}</em>
          )}
        </span>
      </div>
    );
  };

  return (
    <section className="cmp-report" aria-label={t('cmpReport.title')}>
      <div className="cmp-rep-bar">
        {select(a, setA, t('cmpReport.editionA'))}
        <button
          type="button"
          className="cmp-rep-btn"
          title={t('cmpReport.swap')}
          aria-label={t('cmpReport.swap')}
          onClick={() => {
            setA(b);
            setB(a);
          }}
        >
          <ArrowLeftRight size={14} aria-hidden />
        </button>
        {select(b, setB, t('cmpReport.editionB'))}
        <select value={scope} onChange={(e) => setScope(e.target.value as 'chapter' | 'passage')} aria-label={t('cmpReport.scope')}>
          <option value="chapter">{t('cmpReport.scope.chapter')}</option>
          <option value="passage">{t('cmpReport.scope.passage')}</option>
        </select>
      </div>
      <div className="cmp-rep-bar">
        {(['ignoreCase', 'ignorePunct', 'ignoreAccents'] as const).map((k) => (
          <label key={k}>
            <input type="checkbox" checked={opts[k]} onChange={() => toggle(k)} /> {t(`cmpReport.${k}`)}
          </label>
        ))}
        <label title={sides && !sides.lemmas ? t('cmpReport.noLemmas') : t('cmpReport.byLemmaHint')}>
          <input type="checkbox" checked={effective.byLemma} disabled={!!sides && !sides.lemmas} onChange={() => toggle('byLemma')} /> {t('cmpReport.byLemma')}
        </label>
        <span className="cmp-rep-grow" />
        <select value={format} onChange={(e) => setFormat(e.target.value as 'md' | 'csv')} aria-label={t('cmpReport.format')}>
          <option value="md">Markdown</option>
          <option value="csv">CSV</option>
        </select>
        <button type="button" className="cmp-rep-btn" onClick={() => void exportReport()} disabled={rows.length === 0}>
          <Download size={14} aria-hidden /> {t('cmpReport.export')}
        </button>
      </div>
      {a === b && <p className="muted">{t('cmpReport.same')}</p>}
      {error && <p className="error">{error}</p>}
      {message && (
        <p className={message.error ? 'error' : 'muted'} role="status">
          {message.text}
        </p>
      )}
      {sides && a !== b && (
        <>
          <p className="cmp-rep-sum" role="status">
            {t('cmpReport.summary', { n: rows.length, total })}
          </p>
          <ol className="cmp-rep-list">
            {rows.map((d) => (
              <li key={d.canonId} className="cmp-rep-item">
                <div className="cmp-rep-ref">
                  {ref(d.canonId)}
                  {kindOf(d) !== 'changed' && <span className="cmp-rep-kind">{kindLabel(kindOf(d))}</span>}
                </div>
                {line(a, d.a, d.marksA, 'a')}
                {line(b, d.b, d.marksB, 'b')}
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}
