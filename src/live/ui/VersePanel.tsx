/**
 * Verse box: edition and passage, pages like slides, show/hide on the lower third. Also takes
 * verses from "Show on stream" in a workspace window (`live:cue`, and a cue waiting when the
 * window opened) and the card of a running Bible quiz, which takes the lower third while it sends.
 * While live, every verse shown becomes a time mark of the session log.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { api, listenHere, liveApi, LIVE_CUE, LIVE_QUIZ, type LiveCue, type VersionInfo } from '../../ipc/api';
import { RepeatHint } from '../../panels/preachinglog/RepeatHint';
import { spanOf, spansOf } from '../../panels/preachinglog/recorder';
import { refLang } from '../../panels/slides/build';
import { parsePassages } from '../../panels/slides/deck';
import type { LowerThird } from '../overlay';
import { listenerSet, useFail, useLive, useLiveStore } from '../store';
import { cuePages, loadPages, lowerThirdOf, quizCardOf, type LivePage } from '../verses';

export function VersePanel() {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const store = useLiveStore();
  const { fail } = useFail();
  const engineGen = useLive((s) => s.engineGen);
  const phase = useLive((s) => s.phase);

  const [editions, setEditions] = useState<VersionInfo[]>([]);
  const [edition, setEdition] = useState<string>('');
  const [passage, setPassage] = useState('');
  const [pages, setPages] = useState<LivePage[]>([]);
  const [page, setPage] = useState(0);
  const [shown, setShown] = useState(false);
  /** Bumped by every cue and passage load: a slower, older one never overwrites a newer one. */
  const versesSeq = useRef(0);
  const setMessage = useCallback((message: string | null) => store.setState({ message }), [store]);

  // Editions for the verse box (every Bible edition is free to show).
  useEffect(() => {
    api
      .listVersions()
      .then((v) => {
        setEditions(v);
        const preferred = useSettings.getState().defaultVersion;
        setEdition((cur) => cur || (v.some((e) => e.code === preferred) ? preferred : (v[0]?.code ?? '')));
      })
      .catch((e: unknown) => fail(e));
  }, [fail]);

  // Lower third follows page and visibility.
  const current = pages[page] ?? null;
  // A running Bible quiz ("show on stream" in its presenter) takes the lower third while it sends.
  const [quizCard, setQuizCard] = useState<LowerThird | null>(null);
  const onAir = useMemo(() => quizCard ?? (shown && current ? lowerThirdOf(current) : null), [quizCard, shown, current]);
  useEffect(() => {
    if (engineGen === 0) return;
    store
      .getState()
      .engine?.setLowerThird(onAir)
      .catch((e: unknown) => fail(e));
  }, [onAir, engineGen, store, fail]);

  // Session log: a verse on the lower third while live is one time mark (the parts of a long
  // verse are one mark; the recorder drops repeats).
  useEffect(() => {
    if (phase !== 'live' || !shown || !current) return;
    const range = spanOf(current.canonIds);
    store.getState().recorder?.mark(Date.now(), range ? { range } : { label: current.reference });
  }, [phase, shown, current, store]);
  // The passages loaded in the verse box, for the duplicate-passage hint.
  const loadedSpans = useMemo(() => spansOf(pages.flatMap((p) => p.canonIds)), [pages]);

  const showCue = useCallback(
    async (cue: LiveCue) => {
      const seq = ++versesSeq.current;
      const result = await cuePages(cue, editions.length > 0 ? editions : await api.listVersions());
      if (seq !== versesSeq.current) return;
      if (!result) return setMessage(t('live.editionMissing', { code: cue.version }));
      if (result.pages.length === 0) return setMessage(t('live.noVerses'));
      setMessage(null);
      setEdition(result.edition.code);
      setPages(result.pages);
      setPage(0);
      setShown(true);
    },
    [editions, t, setMessage],
  );

  // Listeners are registered once; the handler reads the latest callback through a ref.
  const showCueRef = useRef(showCue);
  showCueRef.current = showCue;

  useEffect(() => {
    let disposed = false;
    const listeners = listenerSet();
    void listenHere<LiveCue>(LIVE_CUE, (e) => void showCueRef.current(e.payload).catch(fail)).then(listeners.keep, fail);
    // The quiz sends its card again every few seconds: keep the same object while it is unchanged.
    void listenHere<unknown>(LIVE_QUIZ, (e) => {
      const card = quizCardOf(e.payload);
      setQuizCard((prev) => (prev && card && prev.reference === card.reference && prev.text === card.text && prev.edition === card.edition ? prev : card));
    }).then(listeners.keep, fail);
    void liveApi
      .takeCue()
      .then((cue) => (cue && !disposed ? showCueRef.current(cue) : undefined))
      .catch(fail);
    return () => {
      disposed = true;
      listeners.dispose();
    };
  }, [fail]);

  const loadPassage = async () => {
    const ed = editions.find((v) => v.code === edition);
    if (!ed) return setMessage(t('live.editionMissing', { code: edition }));
    const ranges = parsePassages(passage, refLang(ed), uiLang);
    if (ranges.length === 0) return setMessage(t('live.badPassage'));
    const seq = ++versesSeq.current;
    try {
      const loaded = await loadPages(ranges, ed);
      if (seq !== versesSeq.current) return;
      if (loaded.length === 0) return setMessage(t('live.noVerses'));
      setMessage(null);
      setPages(loaded);
      setPage(0);
      setShown(true);
    } catch (e) {
      fail(e);
    }
  };

  return (
    <section className="live-section">
      <h2>{t('live.verse')}</h2>
      <label className="live-field">
        <span>{t('live.edition')}</span>
        <select value={edition} onChange={(e) => setEdition(e.target.value)}>
          {editions.map((v) => (
            <option key={v.code} value={v.code}>
              {v.module && v.short ? v.short : v.title}
            </option>
          ))}
        </select>
      </label>
      <form
        className="live-row"
        onSubmit={(e) => {
          e.preventDefault();
          void loadPassage();
        }}
      >
        <input value={passage} onChange={(e) => setPassage(e.target.value)} placeholder={t('live.passagePlaceholder')} aria-label={t('live.verse')} />
        <button type="submit">{t('live.load')}</button>
      </form>
      {quizCard && (
        <div className="live-verse-preview live-quiz-card" role="status">
          <strong>{t('live.quizOnAir')}</strong> <span className="live-note">{quizCard.reference}</span>
        </div>
      )}
      {current && (
        <div className="live-verse-preview">
          <strong>{current.reference}</strong> <span className="live-note">{current.edition}</span>
          <p>{current.text}</p>
        </div>
      )}
      <RepeatHint ranges={loadedSpans} />
      <div className="live-row">
        <button type="button" disabled={page <= 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>
          {t('live.prev')}
        </button>
        <span className="live-note">{pages.length > 0 ? t('live.page', { n: page + 1, count: pages.length }) : ''}</span>
        <button type="button" disabled={page >= pages.length - 1} onClick={() => setPage((p) => Math.min(pages.length - 1, p + 1))}>
          {t('live.next')}
        </button>
        <button type="button" className="live-primary-soft" disabled={!current} onClick={() => setShown((s) => !s)}>
          {shown ? t('live.hide') : t('live.show')}
        </button>
      </div>
    </section>
  );
}
