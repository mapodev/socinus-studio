/**
 * Instant Details (V040, Accordance top 12 #9): a dockable panel showing the word under the mouse
 * (debounced, `reader/hover.ts`) or the clicked word of any reader view — lexicon form, Strong number,
 * the form and its parsing in plain words, glosses, a short excerpt of Abbott-Smith (Greek) or BDB
 * (Hebrew), occurrences and, in the Old Testament, the Septuagint at the same verse (the data links
 * the LXX by verse only). The pin keeps the shown word while reading it. Lexicon and morphology only,
 * never passage text of the protected editions.
 */
import './instant.css';
import './texts';
import { useEffect, useState } from 'react';
import { ChartColumn, Pin, PinOff, ScanSearch } from 'lucide-react';
import { inTauri, type LText } from '../../ipc/api';
import { instantApi, type InstantWord } from '../../ipc/instant';
import { useLinks, useSettings } from '../../app/store';
import { useT } from '../../app/i18n';
import { openPanel } from '../../app/workspaceApi';
import { errorText } from '../../app/userData';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { LangBadge } from '../lexicon/LangBadge';
import { useWordHover, type HoverWord } from '../reader/hover';
import { strongLabel } from '../reader/words';
import { MAX_WORDS, Recent, requestKey, sameGloss, sortByRarity } from './model';
import { FIND_ROOT } from '../../app/find/registry';

const cache = new Recent<InstantWord | null>(200);

type Loaded = { key: string; word: InstantWord | null; error?: string };

function Field({ label, text, lang }: { label: string; text: LText | string | null | undefined; lang?: string }) {
  if (!text) return null;
  const value = typeof text === 'string' ? text : text.text;
  if (!value) return null;
  return (
    <div className="id-field">
      <span className="id-label">{label}</span>
      <span className="id-value" lang={lang}>
        {value}
        {typeof text !== 'string' && <LangBadge text={text} />}
      </span>
    </div>
  );
}

export function InstantPanel(props: PanelProps) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [group] = usePanelGroup(props);
  const setWord = useLinks((s) => s.setWord);
  const live = useWordHover((s) => s.last);
  const [pinned, setPinned] = useState<HoverWord | null>(null);
  const shown = pinned ?? live;
  const [loaded, setLoaded] = useState<Loaded[]>([]);

  const canonId = shown?.canonIds[0] ?? null;
  const requests = (shown?.words ?? []).slice(0, MAX_WORDS).map((w) => ({ w, key: requestKey(w, canonId, lang) }));
  const requestsKey = requests.map((r) => r.key).join('/');

  useEffect(() => {
    if (requests.length === 0) {
      setLoaded([]);
      return;
    }
    let alive = true;
    const cached = requests.map((r) => ({ key: r.key, word: cache.get(r.key) }));
    if (cached.every((c) => c.word !== undefined)) {
      setLoaded(cached as Loaded[]);
      return;
    }
    if (!inTauri()) return;
    Promise.all(
      requests.map(async ({ w, key }): Promise<Loaded> => {
        const hit = cache.get(key);
        if (hit !== undefined) return { key, word: hit };
        try {
          const word = await instantApi.word(w.testament, w.strong, w.srcWordId, w.testament === 'OT' ? canonId : null, lang);
          cache.set(key, word);
          return { key, word };
        } catch (e) {
          return { key, word: null, error: errorText(e, t) };
        }
      }),
    ).then((rows) => alive && setLoaded(rows));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `requestsKey` encodes the words, canonId and lang (= the language of `t`)
  }, [requestsKey]);

  // The most telling word first (a KJV token "the Word" stands for the article and the noun).
  const words = sortByRarity(requests.map((r) => loaded.find((l) => l.key === r.key)));
  const pending = requests.length > 0 && words.some((w) => w === undefined);

  const openStudy = (w: InstantWord) => {
    if (group) setWord(group, { testament: w.testament, strong: w.number, canonId: canonId ?? undefined });
    openPanel('wordstudy', { group: group ?? null, testament: w.testament, strong: w.number }, { reuse: true });
  };

  return (
    <div className="panel id-panel">
      <PanelHeader props={props}>
        <ScanSearch size={15} aria-hidden />
        <span className="panel-title">{t('panel.instant')}</span>
        <span className="id-grow" />
        <button
          type="button"
          className={`icon-btn id-pin${pinned ? ' active' : ''}`}
          onClick={() => setPinned(pinned ? null : live)}
          disabled={!pinned && !live}
          aria-pressed={pinned != null}
          aria-label={pinned ? t('instant.unpin') : t('instant.pin')}
          title={pinned ? t('instant.unpin') : t('instant.pin')}
        >
          {pinned ? <PinOff size={15} aria-hidden /> : <Pin size={15} aria-hidden />}
        </button>
      </PanelHeader>
      <div className="id-scroll" aria-live="polite" aria-busy={pending} {...FIND_ROOT}>
        {!shown && <p className="muted id-empty">{t('instant.empty')}</p>}
        {shown && pending && words.every((w) => w === undefined) && <p className="muted id-empty">{t('instant.loading')}</p>}
        {words.map((l, i) => {
          const req = requests.find((r) => r.key === l?.key) ?? requests[i]!;
          if (!l) return null;
          if (l.error) return <p key={req.key} className="error id-empty">{l.error}</p>;
          const w = l.word;
          if (!w) return <p key={req.key} className="muted id-empty">{t('instant.noEntry', { s: strongLabel(req.w.testament, req.w.strong) })}</p>;
          const script = w.testament === 'OT' ? 'hbo' : 'grc';
          return (
            <article key={req.key} className="id-word">
              <header className="id-head">
                <span className={`id-lemma${w.testament === 'OT' ? ' hebrew' : ''}`} lang={script}>
                  {w.lemma ?? strongLabel(w.testament, w.number)}
                </span>
                {w.translit && <span className="id-translit">{w.translit}</span>}
                <span className="id-strong">{strongLabel(w.testament, w.number)}</span>
                {shown?.clicked && i === 0 && !pinned && <span className="id-badge">{t('instant.clicked')}</span>}
              </header>
              {w.surface && (
                <div className="id-field">
                  <span className="id-label">{t('instant.form')}</span>
                  <span className={`id-value id-surface${w.testament === 'OT' ? ' hebrew' : ''}`} lang={script}>
                    {w.surface}
                  </span>
                  {w.morph && <span className="id-code">{w.morph}</span>}
                </div>
              )}
              <Field label={t('instant.parsing')} text={w.morphLabel} />
              <Field label={t('instant.gloss')} text={w.wordGloss ?? w.gloss} />
              {w.wordGloss && w.gloss && !sameGloss(w.wordGloss.text, w.gloss.text) && <Field label="" text={w.gloss} />}
              {w.occurrences != null && <p className="id-count">{t('instant.count', { n: w.occurrences.toLocaleString(lang), t: t(`instant.testament.${w.testament}`) })}</p>}
              {w.lexicon && (
                <section className="id-lex">
                  <h3 className="id-lex-title">
                    {w.lexicon.title} <span className="id-licence">{w.lexicon.license}</span>
                  </h3>
                  <p className="id-lex-text">{w.lexicon.text}</p>
                </section>
              )}
              {!w.lexicon && <Field label={t('instant.def')} text={w.def} />}
              {w.lxx && (
                <section className="id-lxx">
                  <h3 className="id-lex-title" title={t('instant.lxxHint')}>
                    {t('instant.lxx', { c: w.lxx.chapter, v: w.lxx.verse })} ⓘ
                  </h3>
                  <p className="id-lxx-text" lang="grc">
                    {w.lxx.text}
                  </p>
                </section>
              )}
              <div className="id-actions">
                <button type="button" className="id-btn" onClick={() => openStudy(w)}>
                  <ChartColumn size={13} aria-hidden />
                  {w.lexicon?.more ? t('instant.more') : t('instant.study')}
                </button>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
