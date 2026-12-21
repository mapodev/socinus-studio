/**
 * `socinusstudio://` links in the app (FEATURES N45): opening a link in the right panel, "Copy
 * link" for panels, and the inbox of links and study packs the OS hands to this window
 * (`src-tauri/src/deeplink.rs`). Parsing and formatting: `src/core/deeplink.ts`.
 *
 * Links from the OS (a browser, another app) open at once only when they load nothing protected
 * (`opensWithoutConfirm`); every other one is offered with an "Open link" button, so a page that
 * opens links in a loop cannot load works, dossiers or Racovian NT chapters and drain the read
 * budgets. Rust lets at most one link per second through and coalesces bursts; of what a window
 * takes at once, only the newest link is offered.
 *
 * Audiobook files the OS opened with the app (`.m4b`, "Open with", plan 1.0.0 AB5) go to the
 * audiobook import: its preview asks before anything is imported, and the book opens afterwards.
 */
import { formatDeepLink, isDeepLink, parseDeepLink, type DeepLink } from '../core/deeplink';
import { fromCanonId, kjvVerseCount } from '../core/bibleref';
import { api, DEEPLINK_OPEN, inTauri, linksApi, listenHere, type Incoming } from '../ipc/api';
import { dossierById } from '../panels/slides/dossiers';

import { addTexts, translate } from './i18n';
import { errorTextNow } from './userData';
import { useLinks, useSettings, type Passage } from './store';
import { useUi } from './ui';
import { openDocument, openDossier, openPanel, openWork } from './workspaceApi';
import { usePack } from './studypack/store';

addTexts({
  de: {
    'link.copy': 'Link kopieren',
    'link.copied': 'Link kopiert: {link}',
    'link.invalid': 'Dieser Link wird nicht verstanden: {link}',
    'link.workMissing': 'Das verlinkte Werk ist in diesem Inhaltspaket nicht enthalten.',
    'link.dossierMissing': 'Diese Streitstelle ist (noch) nicht verfügbar.',
    'link.noteMissing': 'Die verlinkte Notiz gibt es auf diesem Gerät nicht. Notizen reisen in Studienpaketen.',
    'link.open': 'Link öffnen',
    'link.confirm': 'Link von außen: {link}',
  },
  en: {
    'link.copy': 'Copy link',
    'link.copied': 'Link copied: {link}',
    'link.invalid': 'This link is not understood: {link}',
    'link.workMissing': 'The linked work is not part of this content package.',
    'link.dossierMissing': 'This dispute dossier is not available (yet).',
    'link.noteMissing': 'The linked note does not exist on this computer. Notes travel in study packs.',
    'link.open': 'Open link',
    'link.confirm': 'Link from outside: {link}',
  },
  pl: {
    'link.copy': 'Kopiuj link',
    'link.copied': 'Skopiowano link: {link}',
    'link.invalid': 'Ten link nie jest zrozumiały: {link}',
    'link.workMissing': 'Podlinkowane dzieło nie należy do tego pakietu treści.',
    'link.dossierMissing': 'Ten spór nie jest (jeszcze) dostępny.',
    'link.noteMissing': 'Podlinkowanej notatki nie ma na tym komputerze. Notatki przenosi się w pakietach studyjnych.',
    'link.open': 'Otwórz link',
    'link.confirm': 'Link z zewnątrz: {link}',
  },
});

const tr = (key: string, vars?: Record<string, string | number>) => translate(useSettings.getState().uiLang, key, vars);
const notice = (text: string, error = false) => useUi.getState().showNotice({ text, error });

/** The reader passage for a canon range (a whole chapter selects no verse). */
export function passageOf(from: number, to: number): Passage {
  const a = fromCanonId(from);
  const b = fromCanonId(to);
  const sameChapter = a.book === b.book && a.chapter === b.chapter;
  const wholeChapter = sameChapter && a.verse <= 1 && from !== to && b.verse >= (kjvVerseCount(a.book, a.chapter) ?? 999);
  if (wholeChapter || a.verse === 0) return { book: a.book, chapter: a.chapter };
  return { book: a.book, chapter: a.chapter, verse: a.verse, verseTo: sameChapter && b.verse > a.verse && b.verse < 999 ? b.verse : undefined };
}

/** Puts a link on the clipboard and says so. */
export async function copyLink(link: DeepLink): Promise<void> {
  try {
    const text = formatDeepLink(link);
    await navigator.clipboard.writeText(text);
    notice(tr('link.copied', { link: text }));
  } catch (e) {
    notice(errorTextNow(e), true);
  }
}

async function openWorkLink(link: Extract<DeepLink, { kind: 'work' }>): Promise<void> {
  const works = await api.listWorks();
  const uiLang = useSettings.getState().uiLang;
  const same = works.filter((w) => w.slug === link.slug);
  const order = [link.lang, uiLang, 'de', 'en', 'pl'];
  const work = link.lang ? same.find((w) => w.lang === link.lang) : order.map((l) => same.find((w) => w.lang === l)).find(Boolean) ?? same[0];
  if (!work) {
    notice(tr('link.workMissing'), true);
    return;
  }
  if (link.block) openWork(work.id, link.block);
  else openPanel('work', { workId: work.id, sectionId: link.section ?? null, blockId: null, nav: Date.now() }, { reuse: true });
}

/** Opens a link in this window. */
export async function openLink(link: DeepLink): Promise<void> {
  switch (link.kind) {
    case 'ref':
      useLinks.getState().setPassage('A', passageOf(link.from, link.to));
      openPanel('reader', link.version ? { version: link.version } : {}, { reuse: true });
      return;
    case 'word':
      useLinks.getState().setWord('A', { testament: link.testament, strong: link.number });
      openPanel('lexicon', {}, { reuse: true });
      return;
    case 'work':
      return openWorkLink(link);
    case 'dossier': {
      const d = dossierById(link.id, useSettings.getState().uiLang);
      if (!d) {
        notice(tr('link.dossierMissing'), true);
        return;
      }
      useLinks.getState().setPassage('A', passageOf(d.canonFrom, d.canonTo));
      openDossier(d.id);
      return;
    }
    case 'note': {
      const doc = inTauri() ? await linksApi.documentByUid(link.uid) : null;
      if (!doc) {
        notice(tr('link.noteMissing'), true);
        return;
      }
      openDocument(doc.id, doc.kind);
      return;
    }
    case 'search':
      openPanel('search', { query: link.q, tab: link.scope === 'works' ? 'works' : 'bible', nav: Date.now() }, { reuse: true });
      return;
  }
}

/** Opens a link given as text (inbox, one box, paste); says so when it is not understood. */
export async function openLinkText(text: string): Promise<boolean> {
  const link = parseDeepLink(text, useSettings.getState().uiLang);
  if (!link) {
    notice(tr('link.invalid', { link: text.length > 120 ? `${text.slice(0, 120)}…` : text }), true);
    return false;
  }
  try {
    await openLink(link);
  } catch (e) {
    notice(errorTextNow(e), true);
  }
  return true;
}

/** OS links that may open without a click: lexicon entries (free data). Passages may hit the
 * Racovian NT in a reader, works, dossiers, notes and searches load protected text. */
export function opensWithoutConfirm(link: DeepLink): boolean {
  return link.kind === 'word';
}

const shortLink = (text: string) => (text.length > 120 ? `${text.slice(0, 120)}…` : text);

/** A link the OS handed over: opened at once if harmless, else offered with an "Open" button. */
export async function offerLink(text: string): Promise<void> {
  const link = parseDeepLink(text, useSettings.getState().uiLang);
  if (link && opensWithoutConfirm(link)) {
    await openLinkText(text);
    return;
  }
  if (!link) {
    notice(tr('link.invalid', { link: shortLink(text) }), true);
    return;
  }
  useUi.getState().showNotice({ text: tr('link.confirm', { link: shortLink(text) }), action: { label: tr('link.open'), run: () => void openLinkText(text) } });
}

/** The audiobook files of a batch from the OS: one import for all (part files make one book). */
export function audiobookPaths(items: readonly Incoming[]): string[] {
  return [...new Set(items.flatMap((i) => (i.kind === 'audiobook' ? [i.path] : [])))];
}

async function drainInbox(): Promise<void> {
  const items = await linksApi.take();
  for (const item of items) {
    if (item.kind === 'pack') usePack.getState().openImport(item.path);
  }
  const audiobooks = audiobookPaths(items);
  // Loaded when needed: the audio import brings the player's store, which this module (imported by
  // the panels' context menus) should not pull in.
  if (audiobooks.length > 0) void import('./audio/imports').then((m) => m.requestAudioImport(audiobooks, { open: true }));
  // Only the newest link of a batch is offered (one notice at a time anyway).
  const last = items.filter((i) => i.kind === 'link').at(-1);
  if (last?.kind === 'link') await offerLink(last.url);
}

/** Takes links and packs meant for this window: those waiting now and every later one. */
export function startDeepLinks(): () => void {
  if (!inTauri()) return () => undefined;
  let off: (() => void) | null = null;
  let stopped = false;
  void drainInbox().catch(() => undefined);
  void listenHere(DEEPLINK_OPEN, () => void drainInbox().catch(() => undefined)).then((f) => {
    if (stopped) f();
    else off = f;
  });
  return () => {
    stopped = true;
    off?.();
  };
}

export { isDeepLink };
