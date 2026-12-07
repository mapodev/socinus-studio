/**
 * Small language mark ("EN") after a word-information field that is not in the interface language
 * (`LText.fallback`). Shown only where a gap remains; translated fields carry no mark.
 */
import type { LText } from '../../ipc/api';
import { useT } from '../../app/i18n';
import './texts';

export function LangBadge({ text }: { text: LText | null | undefined }) {
  const t = useT();
  if (!text?.fallback) return null;
  const title = t('lexicon.fallback', { lang: t(`lexicon.lang.${text.lang}`) });
  return (
    <span className="lang-badge" lang="en" title={title} aria-label={title}>
      {text.lang.toUpperCase()}
    </span>
  );
}

/** Text of an optional field ("" when missing). */
export function ltext(text: LText | null | undefined): string {
  return text?.text ?? '';
}
