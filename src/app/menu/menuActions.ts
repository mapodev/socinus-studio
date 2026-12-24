/**
 * Actions behind the menus that `src/app/actions.ts` does not already provide. Labels for the one
 * box come from the menu model itself (`menu.<item id>` texts), so a menu entry and its command
 * read the same. Reader-specific entries (chapter navigation, modes, copy with citation) are
 * handled by the active reader, which listens to `sozzini:action`; here they only need to exist.
 */
import { getCurrentWindow } from '@tauri-apps/api/window';
import { addTexts, translate, type UiLang } from '../i18n';
import { actionDef, currentPassageText, newSlideDeck, openAtPassage, registerAction, runAction } from '../actions';
import { listSaved } from '../layouts';
import { changeSaved } from '../undo/handlers/layout';
import { useLinks, useSettings } from '../store';
import { useUi } from '../ui';
import { getDockApi, openEntity, openPanel } from '../workspaceApi';
import { requestShelf } from '../../panels/mybooks/requests';
import { mergeAllWindows, movePanelToNewWindow, newWindow } from '../windows/workspace';
import { duplicateSession, promptRename } from '../sessions/sessions';
import { errorTextNow, passageAnchor, anchorLabel } from '../userData';
import { api, inTauri, openAppLink, userApi, windowsApi } from '../../ipc/api';
import { PANELS } from '../../panels/registry';
import { editBookmark, installBookmarkActions } from '../../panels/bookmarks/ctxItems';
import { installTopicPathActions } from '../../panels/topics/ctxItems';
import { installAudiobookActions } from '../../panels/audiobooks/actions';
import { SPLIT_ACTION_IDS } from '../../panels/reader/split/actions';
import { loadSlidesStore, presentFrom } from '../../panels/slides/lazy';
import { runReadAloud } from '../../panels/reader/ReadAloud';
import { usePack } from '../studypack/store';
import { openRntEdition } from '../rntedition/store';
import { routeUndo } from '../undo/keys';
import '../copyverses/ctxItems'; // registers `copy-verses` (Edit › Copy Bible Verses…)
import '../../live/action'; // registers `live-studio` (one box: Open Live Studio)
import { allEntries, keysFor, labelText, MENUS, walk, type Plat } from './model';
import { currentCanon, runDynamic } from './dynamic';
import { isEnabled } from './state';
import { menuEnv } from './env';
import { reportProblem, showLog } from '../log/report';
import { openForum } from '../forum/forum';
import './texts';
import { MARK_CLEAR_ID, MARK_COLOR_IDS, MARK_UNDERLINE_ID } from './markKeys';
// Actions of menu entries that live in their own feature modules.
import '../updates/actions';

const lang = (): UiLang => useSettings.getState().uiLang;
const tr = (key: string, vars?: Record<string, string | number>) => translate(lang(), key, vars);
const notice = (text: string, error = false) => useUi.getState().showNotice({ text, error });

/** `menu.<id>` texts from the model labels (one box and shortcuts overview use them). */
function addModelTexts(): void {
  const texts: Record<UiLang, Record<string, string>> = { de: {}, en: {}, pl: {} };
  for (const m of MENUS) {
    for (const l of ['de', 'en', 'pl'] as const) texts[l][`menu.${m.id}`] = labelText(m.label, l);
    for (const n of walk(m.items)) {
      if (n.kind === 'sep' || n.kind === 'dynamic') continue;
      for (const l of ['de', 'en', 'pl'] as const) texts[l][`menu.${n.id}`] = labelText(n.label, l).replace(/\s*…$/, '');
    }
  }
  addTexts(texts);
}

/** Registers an action whose label is the menu entry `itemId`. */
function menuAction(id: string, run: () => void | Promise<void>, opts: { item?: string; keywords?: string; hidden?: boolean } = {}): void {
  registerAction(id, { labelKey: `menu.${opts.item ?? id}`, keywords: opts.keywords, hidden: opts.hidden, run });
}

// --- Editing in the in-app menu bar (macOS uses the native roles) -----------------------------

function exec(command: 'cut' | 'copy' | 'selectAll'): void {
  // execCommand is deprecated but the only way to drive the web view's own editing commands.
  document.execCommand(command);
}

async function paste(): Promise<void> {
  const text = await navigator.clipboard.readText();
  if (text) document.execCommand('insertText', false, text);
}

// --- Window ------------------------------------------------------------------------------------

async function toggleFullscreen(): Promise<void> {
  if (inTauri()) {
    const w = getCurrentWindow();
    await w.setFullscreen(!(await w.isFullscreen()));
  } else if (document.fullscreenElement) await document.exitFullscreen();
  else await document.documentElement.requestFullscreen();
}

function cyclePanel(dir: 1 | -1): void {
  const d = getDockApi();
  if (!d || d.panels.length === 0) return;
  const i = d.panels.findIndex((p) => p.id === d.activePanel?.id);
  d.panels[(i + dir + d.panels.length) % d.panels.length]!.api.setActive();
}

// --- Content ----------------------------------------------------------------------------------

async function contentCheck(): Promise<void> {
  if (!inTauri()) return;
  const s = await api.contentStatus();
  if (s.ok) notice(tr('menu.contentOk', { n: s.files.length, build: s.buildId ?? '–' }));
  else notice(tr('menu.contentBad', { error: s.error ?? '' }), true);
}

async function exportSlides(handout: boolean): Promise<void> {
  try {
    // A chunk that fails to load is reported like a failed export, never an unhandled rejection.
    const s = (await loadSlidesStore()).getState();
    if (s.deck.slides.length === 0) {
      notice(tr('menu.slidesEmpty'), true);
      return;
    }
    const layout = handout ? (s.handout > 0 ? s.handout : 4) : 0;
    const [{ exportDeck }, { slideLabels }] = await Promise.all([import('../../panels/slides/exporter'), import('../../panels/slides/presentation')]);
    const r = await exportDeck(s.deck, 'pdf', slideLabels(), { creator: tr('slides.wordmark') }, () => undefined, {
      handout: layout,
      lang: lang(),
      handoutLabel: tr('slides.handout'),
    });
    if (r) notice(tr('slides.exported', { path: r.path }));
  } catch (e) {
    notice(errorTextNow(e), true);
  }
}

function newCollection(): void {
  useUi.getState().openPrompt({
    title: tr('menu.new-collection'),
    value: '',
    onSubmit: (name) => {
      if (!inTauri()) return;
      void userApi
        .createCollection(name)
        .then((c) => openPanel('collections', { collectionId: c.id }, { reuse: true }))
        .catch((e: unknown) => notice(errorTextNow(e), true));
    },
  });
}

function saveLayout(): void {
  const d = getDockApi();
  if (!d) return;
  useUi.getState().openPrompt({
    title: tr('menu.layout-save'),
    value: tr('menu.layoutDefaultName', { n: listSaved().length + 1 }),
    onSubmit: (name) => changeSaved(name, { name, json: d.toJSON() }),
  });
}

async function addBookmark(): Promise<void> {
  if (!inTauri()) return;
  const p = useLinks.getState().passage.A;
  const anchor = passageAnchor({ book: p.book, chapter: p.chapter, verse: p.verse ?? 1, verseTo: p.verseTo }, null);
  const b = await userApi.addBookmark(anchor, '');
  // F1: ⌘D files without category; the toast offers to choose one.
  useUi.getState().showNotice({ text: tr('menu.bookmarked', { ref: anchorLabel(anchor, lang()) }), action: { label: tr('bookmarks.chooseCategory'), run: () => editBookmark(b.id) } });
}

function presentCurrent(kind: 'range' | 'compare' | 'guide'): void {
  const p = useLinks.getState().passage.A;
  const base = p.book * 1_000_000 + p.chapter * 1000;
  const from = base + (p.verse ?? 1);
  const to = p.verse != null ? base + (p.verseTo ?? p.verse) : base + 999;
  if (kind === 'range') void presentFrom({ kind: 'range', from, to });
  else void presentFrom({ kind, from, to });
}

function wordFocus() {
  return useLinks.getState().word.A;
}

/** Website of the UI language (German, English or Polish site). */
function website(): void {
  const l = lang();
  void openAppLink(l === 'de' ? 'website-de' : l === 'pl' ? 'website-pl' : 'website-en');
}

let installed = false;

/** Registers every menu action once (idempotent). */
export function installMenuActions(): void {
  if (installed) return;
  installed = true;
  addModelTexts();

  // A panel action for every registered panel: menu entries of features that other modules
  // contribute (`requires` in the model) appear as soon as their panel is registered.
  for (const p of PANELS) {
    if (!actionDef(`panel-${p.id}`)) menuAction(`panel-${p.id}`, () => openPanel(p.id, {}, { reuse: true }), { hidden: true });
  }

  // App and help
  menuAction('content-check', contentCheck, { keywords: 'content check inhalte prüfen treści build package paket' });
  menuAction('whats-new', () => useUi.getState().openSettings('news'), { keywords: 'news changelog neuigkeiten änderungen co nowego' });
  menuAction('licences', () => useUi.getState().openSettings('about'), { keywords: 'licence license lizenz licencja' });
  // App log and problem reports (V031 P1/P2).
  menuAction('show-log', showLog, { keywords: 'log protokoll dziennik error fehler błąd diagnostics diagnose' });
  menuAction('report-problem', () => void reportProblem(), { keywords: 'bug problem fehler błąd report melden zgłoś github issue' });
  menuAction('website', website, { keywords: 'website internet socinianism' });
  menuAction('website-pl', () => void openAppLink('website-pl'), { keywords: 'website socynianizm polski' });
  // The Studio subforum of the UI language (`src/app/forum/forum.ts`).
  menuAction('forum', () => void openForum(lang()), { keywords: 'forum community gemeinschaft społeczność discussion diskussion dyskusja questions fragen pytania feedback' });
  // Quits the app with all its windows (they reopen on the next start).
  menuAction('quit', () => (inTauri() ? void windowsApi.quit() : undefined), { item: 'exit', hidden: true });
  registerAction('shortcuts', { labelKey: 'action.shortcuts', keywords: 'keyboard shortcuts tastenkürzel skróty keys', run: () => openPanel('shortcuts', {}, { reuse: true }) });

  // File
  menuAction('new-collection', newCollection, { keywords: 'verse list versliste lista wersetów collection' });
  menuAction('backup-export', () => useUi.getState().openBackup('export'), { keywords: 'backup sicherung kopia export' });
  menuAction('backup-import', () => useUi.getState().openBackup('import'), { keywords: 'restore import wiederherstellen przywróć socinus bible backup' });
  menuAction('pack-export', () => usePack.getState().openExport(), { keywords: 'study pack studienpaket pakiet share teilen sstudy export class kurs' });
  // RNT 1630 reading edition as PDF or EPUB (FEATURES B31b).
  menuAction('export-rnt-edition', () => openRntEdition(), { keywords: 'racovian rakow raków rnt 1630 reading edition leseausgabe wydanie epub ebook e-book pdf print drucken druk new testament' });
  menuAction('pack-import', () => usePack.getState().openImport(), { keywords: 'study pack studienpaket pakiet import sstudy merge' });
  // Personal books (F13): pick a file → book in one step; the clipboard (web page or text) → book.
  menuAction('new-book', () => requestShelf({ kind: 'pick' }), { item: 'import-book', keywords: 'personal book eigenes buch własna książka docx odt word markdown html pdf epub' });
  menuAction('book-from-clipboard', () => requestShelf({ kind: 'paste' }), { item: 'import-book-clip', keywords: 'paste clipboard einfügen zwischenablage schowek wklej web page webseite personal book eigenes buch' });
  for (const id of ['export-pdf', 'export-markdown', 'print'] as const) menuAction(id, () => undefined, { hidden: true }); // handled by the active document panel
  menuAction('export-slides', () => exportSlides(false), { hidden: true });
  menuAction('export-handout', () => exportSlides(true), { hidden: true });

  // Edit
  // Undo/Redo: a focused field or editor undoes its typing, otherwise the app timeline (`undo/keys.ts`).
  menuAction('edit-undo', () => routeUndo('undo'), { item: 'undo', hidden: true });
  menuAction('edit-redo', () => routeUndo('redo'), { item: 'redo', hidden: true });
  menuAction('edit-cut', () => exec('cut'), { item: 'cut', hidden: true });
  menuAction('edit-copy', () => exec('copy'), { item: 'copy', hidden: true });
  menuAction('edit-paste', paste, { item: 'paste', hidden: true });
  menuAction('edit-select-all', () => exec('selectAll'), { item: 'select-all', hidden: true });
  for (const id of ['copy-cited', 'copy-footnote'] as const) menuAction(id, () => undefined, { hidden: true }); // the active reader copies its selection
  for (const id of [...MARK_COLOR_IDS, MARK_UNDERLINE_ID, MARK_CLEAR_ID]) menuAction(id, () => undefined, { hidden: true }); // the active reader highlights its selection
  menuAction('find-everywhere', () => useUi.getState().openPalette(), { keywords: 'find everywhere überall suchen szukaj wszędzie' });

  // View
  menuAction('toggle-hints', () => {
    const s = useSettings.getState();
    s.setHintsDismissed(!s.hintsDismissed);
  }, { item: 'hint-strip' });
  menuAction('fullscreen', toggleFullscreen, { keywords: 'full screen vollbild pełny ekran' });
  menuAction('layout-save', saveLayout, { keywords: 'save layout speichern zapisz układ workspace' });
  for (const m of ['read', 'parallel', 'interlinear'] as const) menuAction(`reader-mode-${m}`, () => undefined, { hidden: true });
  menuAction('reader-mode-interlinear-toggle', () => undefined, { item: 'view-interlinear', hidden: true });
  menuAction('reader-witness-toggle', () => undefined, { item: 'view-witnesses', hidden: true });
  // 1.0.0 features: differences in the reader (CW1b); the active reader toggles them (`panels/reader/diffMarks.ts`).
  menuAction('reader-diff-toggle', () => undefined, { item: 'view-differences', keywords: 'differences compare diff unterschiede vergleich abweichungen różnice porównanie parallel split' });
  // Read aloud (V030 F3): runs in the active reader (`panels/reader/ReadAloud.tsx`).
  menuAction('read-aloud', runReadAloud, { item: 'view-read-aloud', keywords: 'read aloud tts speech vorlesen sprechen czytaj na głos mowa' });
  // 1.0.0 features: split view (PC3); the active reader runs them on its active pane (`panels/reader/split/useSplitHost.tsx`).
  for (const id of SPLIT_ACTION_IDS) menuAction(id, () => undefined, { keywords: 'split view pane panes geteilte ansicht fenster widok dzielony okno okna parallel' });

  // Go
  menuAction('goto-passage', () => {
    // The active reader opens its passage grid (it listens for this action); elsewhere the one box.
    const kind = getDockApi()?.activePanel?.api.component;
    if (kind !== 'reader') useUi.getState().openPalette();
  });
  for (const id of ['go-back', 'go-forward', 'prev-chapter', 'next-chapter', 'prev-book', 'next-book', 'prev-verse', 'next-verse'] as const) menuAction(id, () => undefined, { hidden: true });
  menuAction('add-bookmark', addBookmark, { keywords: 'bookmark lesezeichen zakładka favourite' });
  installBookmarkActions(); // all-bookmarks, all-visited
  installTopicPathActions(); // topicpath-add-here (palette)
  installAudiobookActions(); // Playback menu, F7–F9, Library › Import Audiobooks (AB3)

  // Bible
  menuAction('open-reader', () => openPanel('reader', {}), { keywords: 'new bible panel bibel neues fenster' });
  const at = (kind: string) => () => {
    const p = useLinks.getState().passage.A;
    openAtPassage(kind, { book: p.book, chapter: p.chapter, verseFrom: p.verse, verseTo: p.verseTo } as Parameters<typeof openAtPassage>[1]);
  };
  menuAction('compare', at('compare'), { keywords: 'compare vergleich porównaj editions' });
  menuAction('crossrefs', () => openPanel('crossrefs', { canonId: currentCanon(), nav: Date.now() }, { reuse: true }), { keywords: 'cross references querverweise odsyłacze' });
  menuAction('guide', at('guide'), { keywords: 'passage guide stellenführer przewodnik' });
  menuAction('book-page', () => openEntity('book', useLinks.getState().passage.A.book), { keywords: 'book page buchseite strona księgi' });

  // Study
  menuAction('word-study', () => openPanel('wordstudy', {}, { reuse: true }), { keywords: 'word study wortstudie' });
  menuAction('lexicon', () => openPanel('lexicon', {}, { reuse: true }), { keywords: 'lexicon lexikon strong' });
  menuAction('word-page', () => {
    const w = wordFocus();
    if (w) openEntity('word', `${w.testament === 'OT' ? 'H' : 'G'}${w.strong}`);
  });
  menuAction('meaning-search', () => openPanel('search', { tab: 'meaning' }, { reuse: true }), { keywords: 'meaning semantic bedeutung znaczenie' });
  menuAction('ask', () => useUi.getState().openPalette(`${tr('menu.askPrefix')} `), { keywords: 'ask question frage pytanie answer' });
  for (const tab of ['books', 'intertext', 'arcs'] as const) {
    menuAction(`explore-${tab}`, () => openPanel('explore', { tab }, { reuse: true }), { keywords: 'explore visual überblick' });
  }

  // Tools
  menuAction('present-passage', () => presentCurrent('range'), { keywords: 'presentation slides präsentation' });
  menuAction('present-compare', () => presentCurrent('compare'), { keywords: 'presentation slides compare' });
  menuAction('present-guide', () => presentCurrent('guide'), { keywords: 'presentation slides guide' });
  menuAction('present-word', () => {
    const w = wordFocus();
    if (w) void presentFrom({ kind: 'word', testament: w.testament, number: w.strong, canonId: w.canonId ?? null });
  });
  menuAction('present-start', async () => {
    try {
      if ((await loadSlidesStore()).getState().deck.slides.length === 0) await newSlideDeck(currentPassageText());
      openPanel('slides', {}, { reuse: true });
      await (await import('../../panels/slides/presentation')).presentOrNotify();
    } catch (e) {
      notice(errorTextNow(e), true);
    }
  }, { keywords: 'present second screen zweiter bildschirm prezentuj beamer' });

  // Window
  menuAction('window-minimize', () => (inTauri() ? void getCurrentWindow().minimize() : undefined), { item: 'minimize', hidden: true });
  menuAction('window-maximize', () => (inTauri() ? void getCurrentWindow().toggleMaximize() : undefined), { item: 'zoom', hidden: true });
  menuAction('new-window', newWindow, { keywords: 'new window session neues fenster sitzung nowe okno sesja browser' });
  menuAction('duplicate-session', duplicateSession, { keywords: 'duplicate session copy sitzung duplizieren kopie duplikuj sesja' });
  menuAction('rename-session', () => promptRename(), { keywords: 'rename session name sitzung umbenennen zmień nazwę sesja' });
  menuAction('move-panel-new-window', () => movePanelToNewWindow(), { keywords: 'detach panel window fenster abdocken okno odłącz' });
  menuAction('merge-windows', mergeAllWindows, { keywords: 'merge windows fenster zusammenführen scal okna' });
  menuAction('next-panel', () => cyclePanel(1));
  menuAction('prev-panel', () => cyclePanel(-1));

  syncModelKeys();
}

/**
 * The model is the source of shortcuts: actions take the keys of their menu entry on this
 * platform (the one box shows them, `actionForKey` dispatches them). Entries whose shortcut the
 * web view handles itself (copy, paste …) are left out.
 */
export function syncModelKeys(plat: Plat = platformKey()): void {
  for (const { node } of allEntries(plat)) {
    if (node.kind === 'role' && node.native) continue;
    const keys = keysFor(node.keys, plat);
    const action = node.kind === 'role' ? node.action : (node.action ?? node.id);
    const def = actionDef(action);
    if (def && keys && def.keys !== keys) registerAction(action, { ...def, keys });
  }
}

function platformKey(): Plat {
  return menuEnv().plat;
}

/** Runs an entry chosen in a menu: a model action or a runtime entry ("edition:KJV" …). */
export function runMenuEntry(entry: { action: string; dynamic?: boolean; id: string }): void {
  if (entry.dynamic) {
    window.dispatchEvent(new CustomEvent('sozzini:action', { detail: entry.id }));
    runDynamic(entry.id);
    return;
  }
  runAction(entry.action);
}

/** Runs a native menu event (payload = item id of the model or a runtime id). */
export function runNativeMenuId(id: string): void {
  if (id.includes(':')) {
    runMenuEntry({ id, action: id, dynamic: true });
    return;
  }
  for (const { node } of allEntries('mac')) {
    if (node.id !== id) continue;
    if (node.kind === 'item' && !isEnabled(node.enabled, menuEnv().env)) return;
    runAction(node.kind === 'role' ? node.action : (node.action ?? node.id));
    return;
  }
}
