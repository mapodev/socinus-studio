/**
 * Original-language section of the passage page (Exegetical Guide equivalent): every source word with
 * lemma, transliteration, gloss and morphology in plain words; repeated lemmas carry a calm colour
 * underline (B26), a selected repetition or phrase is marked. Click opens the word study.
 */
import { useMemo, useState } from 'react';
import type { UiLang } from '../../app/i18n';
import { useT } from '../../app/i18n';
import type { WordInfo, StrongBrief } from '../../ipc/reader';
import type { OriginalText } from '../../ipc/entity';
import { refAttrs } from '../../app/RefHoverCard';
import { parseMorph } from '../lexicon/morph';
import { describeMorph } from '../lexicon/morphLabels';
import { LangBadge } from '../lexicon/LangBadge';
import { lemmaKey, markedWords, repetitionSlots, wordsByVerse, type Selection } from './original';

/** Words rendered before "show all" (a long chapter has thousands). */
const FIRST_WORDS = 400;

function morphText(w: WordInfo, ui: UiLang): string {
  if (!w.morph) return '';
  try {
    return describeMorph(parseMorph(w.morph, w.testament), ui).summary;
  } catch {
    return w.morphLabel?.text ?? w.morph;
  }
}

export function OriginalWords({
  data,
  uiLang,
  selection,
  onWord,
}: {
  data: OriginalText;
  uiLang: UiLang;
  selection: Selection;
  onWord: (w: WordInfo) => void;
}) {
  const t = useT();
  const [all, setAll] = useState(false);
  const strongs = useMemo(() => new Map<string, StrongBrief>(data.strongs.map((s) => [lemmaKey(s.testament, s.number), s])), [data.strongs]);
  const slots = useMemo(() => repetitionSlots(data.repetitions), [data.repetitions]);
  const marked = useMemo(() => markedWords(data.words, data.phrases, selection), [data.words, data.phrases, selection]);
  const shown = all ? data.words : data.words.slice(0, FIRST_WORDS);
  const verses = useMemo(() => wordsByVerse(shown), [shown]);

  if (data.words.length === 0) return <p className="muted">{t('guide.original.none')}</p>;

  return (
    <div className={`gd-orig${selection ? ' selecting' : ''}`}>
      {verses.map((v) => {
        const ot = v.words[0]?.testament === 'OT';
        return (
          <div key={v.canonId} className="gd-orig-verse">
            <span className="gd-orig-ref" {...refAttrs(v.canonId)}>
              {Math.floor(v.canonId / 1000) % 1000}
              {uiLang === 'de' ? ',' : ':'}
              {v.canonId % 1000}
            </span>
            <div className={`gd-orig-words${ot ? ' hebrew' : ''}`} dir={ot ? 'rtl' : 'ltr'}>
              {v.words.map((w) => {
                const key = w.strong != null ? lemmaKey(w.testament, w.strong) : '';
                const s = strongs.get(key);
                const slot = slots.get(key);
                const glossText = w.gloss ?? s?.gloss ?? null;
                const gloss = glossText?.text ?? '';
                const morph = morphText(w, uiLang);
                return (
                  <button
                    key={w.id}
                    type="button"
                    dir="ltr"
                    className={`gd-ow${slot != null ? ` rep rep-c${slot}` : ''}${marked.has(w.id) ? ' marked' : ''}`}
                    onClick={() => onWord(w)}
                    disabled={w.strong == null}
                    title={t('guide.original.word', { lemma: s?.lemma ?? w.surface, gloss, morph })}
                  >
                    <span className="gd-ow-surface" lang={ot ? 'he' : 'grc'}>
                      {w.surface}
                    </span>
                    <span className="gd-ow-lemma">
                      {s?.translit ?? ''}
                      {w.strong != null && <span className="gd-ow-strong"> {(w.testament === 'OT' ? 'H' : 'G') + w.strong}</span>}
                    </span>
                    <span className="gd-ow-gloss">
                      {gloss}
                      <LangBadge text={glossText} />
                    </span>
                    <span className="gd-ow-morph">{morph}</span>
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
      {data.truncated && <p className="gd-note">{t('guide.original.truncated', { n: data.words.length })}</p>}
      {!all && data.words.length > FIRST_WORDS && (
        <button type="button" className="gd-btn" onClick={() => setAll(true)}>
          {t('guide.original.showAll', { n: data.words.length })}
        </button>
      )}
    </div>
  );
}
