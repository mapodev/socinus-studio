/**
 * Outputs of a verse list (FEATURES B5) that need IPC: copy as text (chosen free edition, headings,
 * notes), send to a new sermon or Bible study, add to a book (PDF through the book builder).
 * Slides use the existing "Present" menu (`slides/PresentMenu`).
 *
 * Content protection: verse text comes only from free editions (`copyableEditions`, the loader of
 * Copy Bible Verses); work passages are copied by reference with the user's own remark and note.
 * The clipboard takes at most `CLIPBOARD_MAX_CHARS`.
 */
import { citeApi, userApi, type Anchor, type VersionInfo } from '../../ipc/api';
import { CLIPBOARD_MAX_CHARS } from '../../app/copyverses/format';
import { loadPassages, TooLongError, type LoadIo } from '../../app/copyverses/load';
import { anchorLabel } from '../../app/userData';
import type { UiLang } from '../../app/i18n';
import { openPanel } from '../../app/workspaceApi';
import { bibleRanges, renderListText, sermonFromRows, studyFromRows, type ItemText, type ListText, type Row, type TextOptions } from './model';

export { TooLongError };

/** Verse text per entry in `edition` (free editions only), within the clipboard limit. */
export async function loadItemTexts(rows: readonly Row[], edition: VersionInfo | null, uiLang: UiLang, io?: LoadIo): Promise<Map<number, ItemText>> {
  const out = new Map<number, ItemText>();
  const texts = new Map<number, string>();
  if (edition && !edition.protected) {
    let chars = 0;
    for (const r of bibleRanges(rows)) {
      const loaded = await loadPassages([{ from: r.from, to: r.to }], [edition], { headings: false }, io).catch(() => null);
      const verses = loaded?.passages[0]?.editions[0]?.verses ?? [];
      const text = verses.map((v) => v.text.trim()).join(' ');
      chars += text.length;
      if (chars > CLIPBOARD_MAX_CHARS) throw new TooLongError(chars);
      texts.set(r.id, text);
    }
  }
  for (const r of rows) {
    if (r.kind !== 'item') continue;
    const a = r.item.anchor;
    out.set(r.item.id, { ref: anchorLabel(a.type === 'bible' ? { ...a, version: null } : a, uiLang), text: texts.get(r.item.id) ?? '' });
  }
  return out;
}

/** Renders the list and puts it on the clipboard (plain text and HTML). */
export async function copyListText(title: string, rows: readonly Row[], edition: VersionInfo | null, options: TextOptions, uiLang: UiLang): Promise<ListText> {
  const texts = await loadItemTexts(rows, options.text ? edition : null, uiLang);
  const out = renderListText(title, rows, texts, options);
  if (out.plain.length > CLIPBOARD_MAX_CHARS) throw new TooLongError(out.plain.length);
  await citeApi.clipboardWrite({ plain: out.plain, html: out.html });
  return out;
}

const label = (uiLang: UiLang) => (a: Anchor) => anchorLabel(a.type === 'bible' ? { ...a, version: null } : a, uiLang);

/** A new sermon outline from the list, opened in the sermon panel. */
export async function sendToSermon(title: string, rows: readonly Row[], version: string, uiLang: UiLang): Promise<number> {
  const doc = sermonFromRows(rows, version, uiLang, label(uiLang));
  const d = await userApi.createDocument(title, doc, [], 'sermon', null);
  openPanel('sermon', { documentId: d.id, nav: Date.now() }, { reuse: true });
  return d.id;
}

/** A new Bible study from the list, opened in the study panel; null when the list has no Bible passage. */
export async function sendToStudy(title: string, rows: readonly Row[], version: string, uiLang: UiLang): Promise<number | null> {
  const doc = studyFromRows(title, rows, version, uiLang, label(uiLang));
  if (!doc) return null;
  const d = await userApi.createDocument(title, doc, [], 'study', null);
  openPanel('study', { documentId: d.id, nav: Date.now() }, { reuse: true });
  return d.id;
}
