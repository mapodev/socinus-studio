/** "Did you mean …": spelling suggestion from the vocabulary of the searched text (FEATURES L21). */
import { useEffect, useState } from 'react';
import { semanticApi, type SpellTarget, type Spelling } from '../../ipc/semantic';
import { useT } from '../../app/i18n';
import './meaningTexts';

/** Asks for a suggestion while `active` (e.g. a search without hits) and offers it as a button. */
export function DidYouMean({ text, target, active, onPick }: { text: string; target: SpellTarget | null; active: boolean; onPick: (text: string) => void }) {
  const t = useT();
  const [spelling, setSpelling] = useState<Spelling | null>(null);
  const key = target ? JSON.stringify(target) : '';
  useEffect(() => {
    setSpelling(null);
    if (!active || !target || text.trim().length < 3) return;
    let alive = true;
    semanticApi
      .spellingSuggest(text, target)
      .then((s) => alive && setSpelling(s))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `target` (a new object each render) is captured by `key`
  }, [text, key, active]);
  if (!spelling) return null;
  return (
    <p className="search-dym">
      {t('meaning.didYouMean')}{' '}
      <button type="button" className="search-link" onClick={() => onPick(spelling.text)}>
        {spelling.text}
      </button>
      ?
    </p>
  );
}
