/**
 * Command palette entries "Share: John 3:16" and "Share: current passage" (group A).
 * Registered lazily: the palette module imports the panel registry, which imports this panel.
 */
import { canonId, formatReference, parseQuery } from '../../core/bibleref';
import { translate } from '../../app/i18n';
import { useLinks, useSettings } from '../../app/store';
import type { PaletteItem } from '../../app/CommandPalette';
import { openShare } from './openShare';
import { registerPaletteSource } from '../../app/palette/sources';

const KEYWORD = /^(teilen|share|udostępnij)\s*:?\s*(.*)$/i;
const MAX_VERSES = 30;

function versesOf(from: number, to: number | undefined): number[] {
  const last = Math.min(Math.max(to ?? from, from), from + MAX_VERSES - 1);
  return Array.from({ length: last - from + 1 }, (_, i) => from + i);
}

function item(id: string, label: string, hint: string, book: number, chapter: number, verses: number[]): PaletteItem {
  const version = useSettings.getState().defaultVersion;
  return { id, label, hint, run: () => openShare({ kind: 'bible', version, book, chapter, verses }) };
}

export function shareItems(query: string): PaletteItem[] {
  const lang = useSettings.getState().uiLang;
  const q = query.trim();
  const keyword = KEYWORD.exec(q);
  const rest = (keyword ? (keyword[2] ?? '') : q).trim();
  const refLang = lang === 'de' ? 'de' : 'en';
  const hint = translate(lang, 'panel.share');
  const items: PaletteItem[] = [];
  const parsed = rest === '' ? null : parseQuery(rest, refLang, { allowTrailingText: false });
  if (parsed && parsed.verseFrom !== undefined && parsed.chapterTo === undefined) {
    const to = parsed.canonTo === parsed.canonFrom ? undefined : parsed.canonTo;
    const label = formatReference(parsed.canonFrom, to, lang, 'short');
    items.push(item('share-ref', translate(lang, 'share.cmd', { ref: label }), hint, parsed.book, parsed.chapter, versesOf(parsed.verseFrom, parsed.verseTo)));
  }
  if (keyword && rest === '') {
    const p = useLinks.getState().passage.A;
    if (p.verse !== undefined) {
      const from = canonId({ book: p.book, chapter: p.chapter, verse: p.verse });
      const to = p.verseTo !== undefined ? canonId({ book: p.book, chapter: p.chapter, verse: p.verseTo }) : undefined;
      const label = formatReference(from, to, lang, 'short');
      items.push(item('share-current', translate(lang, 'share.cmd.current', { ref: label }), hint, p.book, p.chapter, versesOf(p.verse, p.verseTo)));
    }
  }
  return items;
}

registerPaletteSource(shareItems);
