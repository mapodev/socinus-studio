/**
 * Bibelleser (Grundgerüst P0): Ausgabe, Buch, Kapitel; Wörter klickbar → Lexikon der Gruppe.
 * Ausbau P1: Überschriften/Layout, Rote Buchstaben, Querverweise, Strong-Tooltip, Interlinear.
 */
import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { api, type BookInfo, type VerseRow, type VersionInfo } from '../../ipc/api';
import { decodeTokens, segmentVerse, type VerseToken } from '../../core/tokens';
import { useLinks, useSettings, type Passage } from '../../app/store';
import { useT } from '../../app/i18n';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';

export function ReaderPanel(props: PanelProps) {
  const t = useT();
  const [group] = usePanelGroup(props);
  const uiLang = useSettings((s) => s.uiLang);
  const fontSize = useSettings((s) => s.fontSize);
  const defaultVersion = useSettings((s) => s.defaultVersion);
  const version = (props.params.version as string | undefined) ?? defaultVersion;
  const linked = useLinks((s) => (group ? s.passage[group] : null));
  const setPassage = useLinks((s) => s.setPassage);
  const setWord = useLinks((s) => s.setWord);
  const [ownPassage, setOwnPassage] = useState<Passage>({ book: 43, chapter: 1 });
  const passage = linked ?? ownPassage;

  const [versions, setVersions] = useState<VersionInfo[]>([]);
  const [books, setBooks] = useState<BookInfo[]>([]);
  const [verses, setVerses] = useState<VerseRow[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.listVersions().then(setVersions).catch((e) => setError(String(e)));
  }, []);
  useEffect(() => {
    api.listBooks(version).then(setBooks).catch((e) => setError(String(e)));
  }, [version]);
  useEffect(() => {
    api
      .getChapter(version, passage.book, passage.chapter)
      .then((rows) => {
        setVerses(rows);
        setError(null);
      })
      .catch((e) => setError(String(e)));
  }, [version, passage.book, passage.chapter]);

  useEffect(() => {
    if (passage.verse == null) return;
    const el = document.getElementById(`${props.api.id}-v${passage.verse}`);
    el?.scrollIntoView({ block: 'center' });
  }, [verses, passage.verse, props.api.id]);

  const go = (p: Passage) => (group ? setPassage(group, p) : setOwnPassage(p));
  const book = books.find((b) => b.book === passage.book);
  const bookLabel = (b: BookInfo) => b.nameLocal ?? (uiLang === 'de' ? b.nameDe : b.nameEn);

  const step = (delta: number) => {
    if (!book) return;
    const idx = books.indexOf(book);
    let ch = passage.chapter + delta;
    if (ch < 1) {
      const prev = books[idx - 1];
      if (prev) go({ book: prev.book, chapter: prev.chapterCount });
      return;
    }
    if (ch > book.chapterCount) {
      const next = books[idx + 1];
      if (next) go({ book: next.book, chapter: 1 });
      return;
    }
    go({ book: book.book, chapter: ch });
  };

  const onWord = async (token: VerseToken) => {
    if (!group || token.srcWordIds.length === 0) return;
    const words = await api.getSrcWords(token.srcWordIds.slice(0, 1));
    const w = words[0];
    if (w?.strong != null) setWord(group, { testament: w.testament, strong: w.strong, srcWordId: w.id, canonId: w.canonId });
  };

  const decoded = useMemo(
    () => verses.map((v) => ({ row: v, segments: segmentVerse(v.text, safeDecode(v.tokensJson)) })),
    [verses],
  );

  return (
    <div className="panel reader">
      <PanelHeader props={props}>
        <select
          aria-label={t('reader.version')}
          value={version}
          onChange={(e) => props.api.updateParameters({ ...props.params, version: e.target.value })}
        >
          {versions.map((v) => (
            <option key={v.code} value={v.code}>
              {v.code} · {v.title}
            </option>
          ))}
        </select>
        <select aria-label="Buch" value={passage.book} onChange={(e) => go({ book: Number(e.target.value), chapter: 1 })}>
          {books.map((b) => (
            <option key={b.book} value={b.book}>
              {bookLabel(b)}
            </option>
          ))}
        </select>
        <select aria-label={t('reader.chapter')} value={passage.chapter} onChange={(e) => go({ book: passage.book, chapter: Number(e.target.value) })}>
          {Array.from({ length: book?.chapterCount ?? 0 }, (_, i) => i + 1).map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <button type="button" className="icon-btn" onClick={() => step(-1)} aria-label={t('reader.prev')}>
          <ChevronLeft size={16} />
        </button>
        <button type="button" className="icon-btn" onClick={() => step(1)} aria-label={t('reader.next')}>
          <ChevronRight size={16} />
        </button>
      </PanelHeader>
      <div className="reader-body" style={{ fontSize }}>
        {error && <p className="error">{error}</p>}
        <h1 className="chapter-title">
          {book ? bookLabel(book) : ''} {passage.chapter}
        </h1>
        {decoded.map(({ row, segments }) => (
          <span
            key={row.verse}
            id={`${props.api.id}-v${row.verse}`}
            className={`verse${passage.verse === row.verse ? ' focused' : ''}`}
          >
            <sup className="verse-num">{row.verse}</sup>
            {segments.map((s, i) =>
              s.kind === 'text' ? (
                <span key={i}>{s.text}</span>
              ) : (
                <span
                  key={i}
                  className={`w${s.token.italic ? ' italic' : ''}${s.token.srcWordIds.length ? ' linked' : ''}`}
                  onClick={() => onWord(s.token)}
                >
                  {s.text}
                </span>
              ),
            )}{' '}
          </span>
        ))}
      </div>
    </div>
  );
}

function safeDecode(json: string): VerseToken[] {
  try {
    return decodeTokens(json);
  } catch {
    return [];
  }
}
