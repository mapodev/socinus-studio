/**
 * Following a wiki link (V040 §1): a document opens in its editor, a passage moves the link group,
 * a book opens in the book reader. A title link without a document creates that note (an ordinary,
 * undoable "new note") and opens it, as in Obsidian.
 */
import { linksApi, userApi } from '../../ipc/api';
import { booksApi } from '../../ipc/books';
import { linkIndexApi } from '../../ipc/notelinks';
import { passageOf } from '../../app/deeplinks';
import { translate } from '../../app/i18n';
import { useLinks, useSettings, type LinkGroup } from '../../app/store';
import { useUi } from '../../app/ui';
import { openDocument, openPanel } from '../../app/workspaceApi';
import type { WikiAttrs } from './wikiLink';
import './linkTexts';

const tr = (key: string, vars?: Record<string, string | number>) => translate(useSettings.getState().uiLang, key, vars);
const notice = (text: string) => useUi.getState().showNotice({ text, error: true });

export async function openWikiLink(a: WikiAttrs, group: LinkGroup | null): Promise<void> {
  switch (a.target) {
    case 'ref':
      if (a.from > 0) useLinks.getState().setPassage(group ?? 'A', passageOf(a.from, a.to || a.from));
      return;
    case 'doc': {
      const doc = await linksApi.documentByUid(a.key);
      if (doc) openDocument(doc.id, doc.kind);
      else notice(tr('link.noteMissing'));
      return;
    }
    case 'book': {
      const book = (await booksApi.list()).find((b) => b.code === a.key);
      if (book) openPanel('book', { moduleId: book.id, sectionId: null, nav: Date.now() }, { reuse: true });
      else notice(tr('wiki.bookMissing'));
      return;
    }
    case 'title': {
      // A second click while the first is still resolving (double click) joins it: one new note.
      const title = (a.key || a.label).trim();
      const key = title.normalize('NFC').toLowerCase();
      const running = opening.get(key);
      if (running) return running;
      const run = openTitle(title).finally(() => opening.delete(key));
      opening.set(key, run);
      return run;
    }
  }
}

/** Title links being followed (normalised title → its run). */
const opening = new Map<string, Promise<void>>();

async function openTitle(title: string): Promise<void> {
  const found = await linkIndexApi.resolveTitle(title);
  if (found) {
    openDocument(found.id, found.kind);
    return;
  }
  if (!title) return;
  const d = await userApi.createDocument(title, { type: 'doc', content: [{ type: 'paragraph' }] }, [], 'note', null);
  openDocument(d.id, 'note');
}

/** The attributes of a rendered wiki link element (click handling). */
export function wikiAttrsOf(el: HTMLElement): WikiAttrs {
  const target = (el.dataset.wikiTarget ?? 'title') as WikiAttrs['target'];
  return { target, key: el.dataset.wikiKey ?? '', from: Number(el.dataset.wikiFrom ?? 0), to: Number(el.dataset.wikiTo ?? 0), label: el.textContent ?? '' };
}
