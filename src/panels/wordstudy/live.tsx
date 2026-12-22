/**
 * The word study on air (docs/livestream/PLAN.md §13.2 item 8, package S6): the panel's "On air"
 * button sends the studied word as a `word` card (lemma, transliteration, Strong number, gloss, a
 * short meaning and the licence line), resolved here from the free lexicon (`get_strong`) in the
 * interface language. Mounted with one line in the panel head.
 */
import { useEffect, useState } from 'react';
import { addTexts, translate, type UiLang } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { api, type Testament } from '../../ipc/api';
import { OnAirButton } from '../../live/content/OnAirButton';
import { wordEntry } from '../../live/content/from/word';
import type { RunItem } from '../../live/scene/model';
import { LiveDragHandle } from '../onair/DragHandle';

addTexts({
  de: { 'live.word.translated': 'deutsche Erklärung maschinell übersetzt' },
  en: { 'live.word.translated': 'explanation machine-translated' },
  pl: { 'live.word.translated': 'objaśnienie polskie przetłumaczone maszynowo' },
});

/** The word entry of a Strong number in `lang` (none when the lexicon has no lemma for it). */
export async function wordEntries(testament: Testament, strong: number, lang: UiLang, tr: (key: string) => string): Promise<RunItem[]> {
  const e = await api.getStrong(testament, strong, lang);
  if (!e) return [];
  const def = e.def;
  const entry = wordEntry({
    testament,
    strong,
    lemma: e.lemma,
    translit: e.translit,
    gloss: e.gloss?.text ?? null,
    definition: def?.text ?? null,
    // As the share card of a word says it (`share/load.ts`): German and Polish explanations are machine-translated.
    translatedNote: def && (def.lang === 'de' || def.lang === 'pl') ? tr('live.word.translated') : '',
  });
  return entry ? [entry] : [];
}

export function WordStudyOnAir({ testament, strong }: { testament: Testament | null; strong: number | null }) {
  const lang = useSettings((s) => s.uiLang);
  // The grip (S9) needs the entry when the drag starts: resolved ahead for the studied word.
  const key = testament && strong ? `${testament}:${strong}:${lang}` : '';
  const [ready, setReady] = useState<{ key: string; entries: RunItem[] }>({ key: '', entries: [] });
  useEffect(() => {
    if (!testament || !strong) return;
    let on = true;
    wordEntries(testament, strong, lang, (k) => translate(lang, k)).then(
      (entries) => on && setReady({ key: `${testament}:${strong}:${lang}`, entries }),
      () => undefined,
    );
    return () => {
      on = false;
    };
  }, [testament, strong, lang]);
  const entries = ready.key === key ? ready.entries : [];
  const first = entries[0];
  return (
    <>
      <OnAirButton
        disabled={!testament || !strong}
        build={() => (testament && strong ? wordEntries(testament, strong, lang, (k) => translate(lang, k)) : [])}
      />
      {first?.kind === 'word' ? <LiveDragHandle label={first.lemma} entries={() => entries} /> : null}
    </>
  );
}

