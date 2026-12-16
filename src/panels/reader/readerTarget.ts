/**
 * Context-menu targets of a reader panel (right-click, Shift+F10, context-menu key): the word,
 * verse(s) or chapter under a DOM hit, and the element the keyboard opens the menu on.
 */
import type { UiLang } from '../../app/i18n';
import type { Passage } from '../../app/store';
import { detectTarget, type DomHit } from '../../app/contextmenu/detect';
import type { ReaderHost, Target, TargetVerse, VerseTarget, WordInfo as CtxWord } from '../../app/contextmenu/types';
import type { BookInfo } from '../../ipc/api';
import type { ChapterData, ReaderVerse, VersionColumn } from '../../ipc/reader';
import type { VerseToken } from '../../core/tokens';
import { safeTokens } from './ChapterView';
import { bookLong } from './PassagePicker';
import type { Mode } from './readerModel';
import type { WordEntry } from './words';

export interface TargetInput {
  mode: Mode;
  columns: VersionColumn[];
  data: ChapterData | null;
  version: string;
  passage: Passage;
  selection: ReadonlySet<number>;
  book: BookInfo | undefined;
  uiLang: UiLang;
  title: string;
  host: () => ReaderHost;
  textSelection: () => string | undefined;
  entriesOf: (row: ReaderVerse, token: VerseToken) => WordEntry[];
}

/** The context-menu target of a hit in the reader (`null` hit: the chapter); `null` without rows. */
export function readerTarget(hit: DomHit | null, { mode, columns, data, version, passage, selection, book, uiLang, title, host, textSelection, entriesOf }: TargetInput): Target | null {
  const col = mode === 'parallel' ? (columns.find((c) => c.version === hit?.version) ?? columns[0] ?? null) : null;
  if (!col && !data) return null;
  const edition = col?.version ?? data?.version ?? version;
  const prot = col ? col.protected : (data?.protected ?? false);
  const all: (TargetVerse & { chapter: number })[] = (col ? col.verses : (data?.verses ?? [])).map((v) => ({ verse: v.verse, chapter: v.chapter, canonIds: v.canonIds, text: v.text }));
  const base = { version: edition, protected: prot, book: passage.book, chapter: passage.chapter, host: host(), textSelection: prot ? undefined : textSelection() };
  const verseOf = (canon: number, withSelection: boolean): VerseTarget | null => {
    if (withSelection && selection.has(canon)) {
      const vs = all.filter((v) => v.canonIds.some((id) => selection.has(id)));
      return { ...base, kind: vs.length > 1 ? 'verses' : 'verse', canonIds: [...selection].sort((a, b) => a - b), verses: vs };
    }
    const row = all.find((v) => v.canonIds.includes(canon));
    return row ? { ...base, kind: 'verse', canonIds: [...row.canonIds].sort((a, b) => a - b), verses: [row] } : null;
  };
  if (hit?.kind === 'word' && data && !col) {
    const row = data.verses.find((v) => v.verse === hit.verse);
    const token = row ? safeTokens(row.tokensJson).find((tk) => tk.index === hit.token) : undefined;
    const verse = row ? verseOf(row.canonIds[0]!, false) : null;
    if (row && token && verse) {
      const words = entriesOf(row, token).map<CtxWord>((e) => ({
        testament: e.testament,
        strong: e.strong,
        lemma: e.lemma,
        surface: e.surface,
        translit: e.translit,
        gloss: e.gloss?.text ?? null,
        morph: e.morph,
        morphText: e.morphLabel?.text ?? null,
        srcWordId: e.srcWordId,
      }));
      return { ...base, kind: 'word', text: row.text.slice(token.start, token.end), canonId: row.canonId, token: token.index, words, verse };
    }
  }
  if ((hit?.kind === 'word' || hit?.kind === 'verse') && hit.canon != null) {
    const v = verseOf(hit.canon, true);
    if (v) return v;
  }
  const rows = all.filter((v) => v.chapter === passage.chapter);
  return { ...base, kind: 'chapter', bookName: book ? bookLong(book, uiLang) : title, verseCount: rows.length, chapterCount: book?.chapterCount ?? 0, verses: rows };
}

/** Keyboard: the focused element, else the selected or focused verse, else the chapter. */
export function keyboardHitOf(
  root: HTMLElement | null,
  { mode, columns, data, selection, focusedCanon }: { mode: Mode; columns: VersionColumn[]; data: ChapterData | null; selection: ReadonlySet<number>; focusedCanon: ReadonlySet<number> },
): DomHit | null {
  if (!root) return null;
  const active = document.activeElement;
  const fromFocus = active && active !== root && root.contains(active) ? detectTarget(active, root) : null;
  if (fromFocus && fromFocus.kind !== 'chapter') return fromFocus;
  const canon = selection.size > 0 ? Math.min(...selection) : [...focusedCanon][0];
  const verseEl =
    canon != null
      ? [...root.querySelectorAll<HTMLElement>('[data-ctx="verse"]')].find((el) => {
          const row = (mode === 'parallel' ? columns[0]?.verses : data?.verses)?.find((v) => v.canonIds[0] === Number(el.dataset.canon));
          return row?.canonIds.includes(canon) ?? false;
        })
      : undefined;
  return detectTarget(verseEl ?? root.querySelector('[data-ctx="chapter"]'), root);
}
