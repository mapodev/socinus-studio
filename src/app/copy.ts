/**
 * Copy with citation (L17) for free texts: Bible editions without protection, own notes, search
 * excerpts. Panels call `copyWithCitation`; protected text (RNT1630, works, footnotes) never goes
 * through here but through the guard (`guard::check_export`), so this helper refuses it.
 */
import type { UiLang } from './i18n';

export type CitationStyle = 'after' | 'before' | 'plain';

export interface CopyRequest {
  /** The text as selected (verses may be joined by line breaks). */
  text: string;
  /** Source line: "Joh 3,16 (Luther 1912)" or "John 3:16 (KJV)". */
  citation: string;
  /** Language of the quotation marks. */
  lang: UiLang;
  /** `after` (default): “text” (citation); `before`: citation: “text”; `plain`: text, newline, citation. */
  style?: CitationStyle;
  /** The text comes from a protected source: refused, use the guarded export. */
  protected?: boolean;
}

const QUOTES: Record<UiLang, [string, string]> = { de: ['„', '“'], en: ['“', '”'], pl: ['„', '”'] };

/** Single-line text: verse numbers and line breaks are not part of a quotation. */
function tidy(text: string): string {
  return text.replace(/\s*\n\s*/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

/** The string that goes on the clipboard. */
export function formatCitedText({ text, citation, lang, style = 'after' }: Pick<CopyRequest, 'text' | 'citation' | 'lang' | 'style'>): string {
  const body = tidy(text);
  const cite = citation.trim();
  if (!cite) return body;
  const [open, close] = QUOTES[lang];
  switch (style) {
    case 'before':
      return `${cite}: ${open}${body}${close}`;
    case 'plain':
      return `${body}\n${cite}`;
    default:
      return `${open}${body}${close} (${cite})`;
  }
}

/** Puts text with its citation on the clipboard and returns it. Throws for protected sources. */
export async function copyWithCitation(req: CopyRequest): Promise<string> {
  if (req.protected) throw new Error('protected text is copied through the guard, not through copyWithCitation');
  const out = formatCitedText(req);
  await navigator.clipboard.writeText(out);
  return out;
}
