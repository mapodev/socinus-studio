/**
 * App actions: one id per action, shared by the menus (`src/app/menu/`), keyboard shortcuts and
 * the one box. Other modules can replace or add actions with `registerAction`
 * (e.g. the context rail registers `context-rail`). Every run also dispatches the DOM event
 * `sozzini:action` (detail = id).
 */
import { formatReference, type Ref } from '../core/bibleref';
import { inTauri, userApi } from '../ipc/api';
import { PLATFORM } from './platform';
import { translate, type UiLang } from './i18n';
import { resetLayout } from './layouts';
import { applyTemplate } from './templates/apply';
import { TEMPLATES } from './templates/builtins';
import { openTemplateGallery } from './templates/store';
import { FONT_SIZE_DEFAULT, useLinks, useSettings } from './store';
import { useUi } from './ui';
import { errorTextNow } from './userData';
import { getDockApi, openPanel } from './workspaceApi';
import { openShare } from '../panels/share/openShare';
import type { PresentSource } from '../panels/slides/gather';
import type { ColorScheme } from '../theme/theme';
import { COLOR_SCHEMES } from '../theme/colors';
import { stepZoom } from './zoom';
import { closePanel, noteClosed, snapshotPanel } from './undo/handlers/panels';
import { closeAllRecorded, replaceLayout } from './undo/handlers/layout';
import { openFindInActivePanel } from './find/registry';
import './find/texts';

export interface ActionDef {
  /** i18n key of the label. */
  labelKey: string;
  /** Shortcut as "mod+shift+n" (mod = ⌘ on macOS, Ctrl elsewhere). */
  keys?: string;
  /** Extra words for the one box. */
  keywords?: string;
  /** Not offered in the one box (e.g. until a module registers a real handler). */
  hidden?: boolean;
  run: () => void | Promise<void>;
}

const lang = (): UiLang => useSettings.getState().uiLang;
const tr = (key: string, vars?: Record<string, string | number>) => translate(lang(), key, vars);
const refLang = () => (lang() === 'en' ? 'en' : 'de'); // de/en: parsed back by the palette (`parseQuery`)

/** Group-A passage as reference text in the UI language ("Joh 3,16" / "John 3:16" / "J 3,16"; the palette reads all three back). */
export function currentPassageText(): string {
  const p = useLinks.getState().passage.A;
  const from = p.book * 1_000_000 + p.chapter * 1000 + (p.verse ?? 0);
  const to = p.verse != null ? p.book * 1_000_000 + p.chapter * 1000 + (p.verseTo ?? p.verse) : from + 999;
  return formatReference(from, to, lang(), 'short');
}

/** Creates a note document (titled after `ref` if given) and opens it in the notes panel. */
export async function newNote(ref?: Ref | null): Promise<void> {
  if (ref) useLinks.getState().setPassage('A', { book: ref.book, chapter: ref.chapter, verse: ref.verseFrom, verseTo: ref.verseTo });
  if (!inTauri()) {
    openPanel('notes', {}, { reuse: true });
    return;
  }
  const title = ref ? formatReference(ref.canonFrom, ref.canonTo, lang(), 'short') : tr('notes.untitled');
  const doc = await userApi.createDocument(title, { type: 'doc', content: [{ type: 'paragraph' }] });
  openPanel('notes', { documentId: doc.id }, { reuse: true });
}

/**
 * A new slide deck, filled from a passage ("Rom 8", "Joh 3,16-21; Röm 5,8") when given, through
 * the same generator as every „Präsentation aus …“ entry point. A new deck keeps the chosen design.
 */
export async function newSlideDeck(passage?: string): Promise<void> {
  // The deck code loads on first use (start chunk, `startChunk.lint.test.ts`); a chunk that fails
  // to load is reported, never an unhandled rejection.
  let mods;
  try {
    mods = await Promise.all([import('../panels/slides/store'), import('../panels/slides/deck'), import('../panels/slides/gather')]);
  } catch (e) {
    useUi.getState().showNotice({ text: errorTextNow(e), error: true });
    return;
  }
  const [{ useSlides }, { newDeck, parseCanonRanges }, { presentFrom }] = mods;
  const text = passage?.trim() ?? '';
  const ranges = text ? parseCanonRanges(text, refLang(), lang()) : [];
  const first = ranges[0];
  if (first && inTauri()) {
    const source: PresentSource =
      ranges.length === 1 ? { kind: 'range', from: first.from, to: first.to } : { kind: 'list', title: text, ranges };
    if ((await presentFrom(source)) === null) return;
  }
  const { theme, style, format } = useSlides.getState().deck;
  useSlides.getState().setDeck({ ...newDeck(ranges.length > 0 ? text : '', [], Date.now()), theme: theme ?? 'socinus', style, format }, false);
  openPanel('slides', {}, { reuse: true });
}

/** Opens the share panel for a passage (verse or range of one chapter). */
export function sharePassage(ref: Ref): void {
  const from = ref.verseFrom ?? 1;
  const to = ref.chapterTo && ref.chapterTo !== ref.chapter ? from : (ref.verseTo ?? from);
  const verses: number[] = [];
  for (let v = from; v <= Math.max(from, to) && verses.length < 30; v += 1) verses.push(v);
  openShare({ kind: 'bible', version: useSettings.getState().defaultVersion, book: ref.book, chapter: ref.chapter, verses });
}

/** Sets the group-A passage and opens (or reuses) a panel of `kind`. */
export function openAtPassage(kind: string, ref: Ref): void {
  useLinks.getState().setPassage('A', { book: ref.book, chapter: ref.chapter, verse: ref.verseFrom, verseTo: ref.verseTo });
  openPanel(kind, {}, { reuse: true });
}

/** Closes every open panel (L40); the workspace stays and the layout is saved as empty. */
export function closeAllPanels(): void {
  const d = getDockApi();
  if (!d) return;
  for (const panel of [...d.panels]) {
    noteClosed(snapshotPanel(d, panel));
    panel.api.close();
  }
}

const SCHEMES: readonly ColorScheme[] = COLOR_SCHEMES;

const actions = new Map<string, ActionDef>();

export function registerAction(id: string, def: ActionDef): void {
  actions.set(id, def);
}

export function actionDef(id: string): ActionDef | undefined {
  return actions.get(id);
}

export function listActions(): [string, ActionDef][] {
  return [...actions.entries()];
}

const lastRun = new Map<string, number>();

/**
 * Runs an action. The same action arriving twice within 250 ms (keydown in the web view and the
 * native menu accelerator for one key press) runs once.
 */
export function runAction(id: string): void {
  const def = actions.get(id);
  const now = performance.now();
  if (now - (lastRun.get(id) ?? -1e9) < 250) return;
  lastRun.set(id, now);
  window.dispatchEvent(new CustomEvent('sozzini:action', { detail: id }));
  if (!def) return;
  try {
    void Promise.resolve(def.run()).catch((e: unknown) => console.error(`action ${id}`, e));
  } catch (e) {
    console.error(`action ${id}`, e);
  }
}

const zoomStep = (dir: 1 | -1) => {
  const s = useSettings.getState();
  s.setZoom(stepZoom(s.zoom, dir));
};
const fontStep = (d: number) => {
  const s = useSettings.getState();
  s.setFontSize(s.fontSize + d);
};

registerAction('palette', { labelKey: 'action.palette', keys: 'mod+k', hidden: true, run: () => useUi.getState().togglePalette() });
registerAction('settings', { labelKey: 'action.settings', keys: 'mod+,', keywords: 'settings preferences einstellungen ustawienia options', run: () => useUi.getState().openSettings('general') });
registerAction('ai-settings', { labelKey: 'action.aiSettings', keywords: 'mcp ai ki claude cursor access zugang dostęp', run: () => useUi.getState().openSettings('ai') });
registerAction('about', { labelKey: 'action.about', keywords: 'about version license lizenz licencja', run: () => useUi.getState().openSettings('about') });
registerAction('shortcuts', { labelKey: 'action.shortcuts', keys: 'mod+/', keywords: 'keyboard shortcuts tastenkürzel skróty keys', run: () => useUi.getState().openSettings('shortcuts') });
registerAction('hints', { labelKey: 'action.hints', keywords: 'help hilfe pomoc tips first steps', run: () => useSettings.getState().setHintsDismissed(false) });
registerAction('new-note', { labelKey: 'action.newNote', keys: 'mod+n', keywords: 'new note neue notiz nowa notatka', run: () => newNote(null) });
registerAction('new-deck', { labelKey: 'action.newDeck', keys: 'mod+alt+n', keywords: 'new slide deck presentation folien präsentation prezentacja slajdy', run: () => newSlideDeck() });
registerAction('new-study', {
  labelKey: 'action.newStudy',
  keywords: 'bible study bibelarbeit studium biblijne hauskreis group gruppe handout',
  run: () => openPanel('study', { documentId: null, nav: Date.now() }, { reuse: true }),
});
registerAction('new-sermon', {
  labelKey: 'action.newSermon',
  keywords: 'sermon predigt kazanie outline gliederung konspekt',
  run: () => openPanel('sermon', { documentId: null, nav: Date.now() }, { reuse: true }),
});
registerAction('share', {
  labelKey: 'action.share',
  keywords: 'share teilen udostępnij image bild',
  run: () => useUi.getState().openPalette(`${tr('intent.share.prefix')} ${currentPassageText()}`),
});
// ⌘F / Ctrl+F: find on page in the active reader or work panel, elsewhere the search panel;
// the search panel itself has ⇧⌘S / Ctrl+Shift+S.
registerAction('search', { labelKey: 'action.search', keys: 'mod+shift+s', keywords: 'search find suche szukaj', run: () => openPanel('search', {}, { reuse: true }) });
registerAction('find-in-panel', {
  labelKey: 'action.findInPanel',
  keys: 'mod+f',
  keywords: 'find on page in panel chapter auf der seite im panel suchen znajdź na stronie w panelu',
  run: () => {
    if (!openFindInActivePanel()) openPanel('search', {}, { reuse: true });
  },
});
registerAction('home', { labelKey: 'action.home', keys: 'mod+shift+h', keywords: 'home start startseite', run: () => openPanel('home', {}, { reuse: true }) });
registerAction('context-rail', { labelKey: 'action.contextRail', keys: 'mod+\\', hidden: true, run: () => undefined });
registerAction('close-panel', {
  labelKey: 'action.closePanel',
  keys: 'mod+w',
  keywords: 'close schließen zamknij tab',
  run: () => closePanel(),
});
registerAction('close-all', {
  labelKey: 'action.closeAll',
  keys: 'mod+shift+w',
  keywords: 'close all panels schließen alle zamknij wszystkie tabs',
  run: () => void closeAllRecorded(closeAllPanels),
});
registerAction('layout-reset', {
  labelKey: 'action.layoutReset',
  keywords: 'reset layout zurücksetzen resetuj workspace arbeitsbereich',
  run: () => replaceLayout('undo.layout.reset', resetLayout),
});
// Workspace templates (PT2): one action per built-in template (⌘1 … ⌘7 in gallery order), the gallery.
TEMPLATES.forEach((p, i) =>
  registerAction(`layout-${p.id}`, {
    labelKey: `action.layout.${p.id}`,
    keys: i < 9 ? `mod+${i + 1}` : undefined,
    keywords: `layout ${p.id} template vorlage szablon workspace arbeitsbereich układ`,
    run: () => applyTemplate(p.id),
  }),
);
registerAction('workspace-templates', {
  labelKey: 'action.workspaceTemplates',
  keywords: 'workspace templates gallery layouts arbeitsbereich vorlagen galerie layouts szablony obszaru roboczego galeria układy',
  run: () => openTemplateGallery(),
});
registerAction('zoom-in', { labelKey: 'action.zoomIn', keys: 'mod+=', keywords: 'zoom in interface ui scale vergrößern powiększ', run: () => zoomStep(1) });
registerAction('zoom-out', { labelKey: 'action.zoomOut', keys: 'mod+-', keywords: 'zoom out interface ui scale verkleinern pomniejsz', run: () => zoomStep(-1) });
registerAction('zoom-reset', { labelKey: 'action.zoomReset', keys: 'mod+0', keywords: 'zoom reset actual size 100 interface', run: () => useSettings.getState().setZoom(1) });
registerAction('font-bigger', { labelKey: 'action.fontBigger', keys: 'mod+alt+=', keywords: 'font size bigger zoom in schrift größer większy', run: () => fontStep(1) });
registerAction('font-smaller', { labelKey: 'action.fontSmaller', keys: 'mod+alt+-', keywords: 'font size smaller zoom out schrift kleiner mniejszy', run: () => fontStep(-1) });
registerAction('font-reset', { labelKey: 'action.fontReset', keys: 'mod+alt+0', keywords: 'font size reset actual normal schriftgröße', run: () => useSettings.getState().setFontSize(FONT_SIZE_DEFAULT) });
registerAction('theme-next', {
  labelKey: 'action.themeNext',
  keys: 'mod+shift+l',
  hidden: true,
  run: () => {
    const s = useSettings.getState();
    s.setScheme(SCHEMES[(SCHEMES.indexOf(s.scheme) + 1) % SCHEMES.length]!);
  },
});
for (const scheme of [...SCHEMES, 'system', 'evening'] as const) {
  registerAction(`theme-${scheme}`, {
    labelKey: `action.theme.${scheme}`,
    keywords: 'theme appearance darstellung farben wygląd motyw dark light hell dunkel cream creme kremowy evening abend wieczór sepia',
    run: () => useSettings.getState().setThemeMode(scheme),
  });
}
for (const l of ['de', 'en', 'pl'] as const) {
  registerAction(`lang-${l}`, {
    labelKey: `action.lang.${l}`,
    keywords: 'language sprache język ui deutsch english polski',
    run: () => useSettings.getState().setUiLang(l),
  });
}
for (const [key, labelKey] of [
  ['verseNumbers', 'action.toggle.verseNumbers'],
  ['redLetters', 'action.toggle.redLetters'],
  ['paragraphs', 'action.toggle.paragraphs'],
  ['versePerLine', 'action.toggle.versePerLine'],
  ['showHighlights', 'action.toggle.highlights'],
  ['headings', 'action.toggle.headings'],
  ['notes', 'action.toggle.notes'],
  ['hebrewAccents', 'action.toggle.hebrewAccents'],
  ['hebrewVowels', 'action.toggle.hebrewVowels'],
  ['sympathetic', 'action.toggle.sympathetic'],
] as const) {
  registerAction(`toggle-${key}`, {
    labelKey,
    keywords: 'reader leser czytnik toggle',
    run: () => {
      const s = useSettings.getState();
      s.setReaderOption(key, !s[key]);
    },
  });
}

// ---------------------------------------------------------------------------------------------
// Keyboard

/** macOS conventions (⌘ shortcuts, symbols); follows `PLATFORM`, so `?platform=windows` switches too. */
export const IS_MAC = PLATFORM === 'macos';

const KEY_NAMES: Record<string, [mac: string, other: string]> = {
  arrowleft: ['←', 'Left'],
  arrowright: ['→', 'Right'],
  arrowup: ['↑', 'Up'],
  arrowdown: ['↓', 'Down'],
  tab: ['⇥', 'Tab'],
};

/**
 * "mod+shift+n" → "⇧⌘N" on macOS, "Ctrl+Shift+N" elsewhere. `ctrl` is the Control key on macOS
 * (⌃); named keys ("arrowleft", "f11") get their usual names.
 */
export function formatKeys(keys: string, mac = IS_MAC): string {
  const parts = keys.split('+').filter(Boolean);
  // "mod+=" has an empty last part after split on "+": the key itself is "=".
  const key = keys.endsWith('+') ? '+' : parts.pop()!;
  const mods = new Set(parts);
  const named = KEY_NAMES[key];
  const name = named ? named[mac ? 0 : 1] : key.length === 1 || /^f\d+$/.test(key) ? key.toUpperCase() : key;
  if (mac) return `${mods.has('ctrl') ? '⌃' : ''}${mods.has('alt') ? '⌥' : ''}${mods.has('shift') ? '⇧' : ''}${mods.has('mod') ? '⌘' : ''}${name}`;
  return [mods.has('mod') || mods.has('ctrl') ? 'Ctrl' : '', mods.has('alt') ? 'Alt' : '', mods.has('shift') ? 'Shift' : '', name].filter(Boolean).join('+');
}

/** The character a key types without modifiers on a US layout, for the keys whose code names it. */
const OWN_CHAR: Record<string, string> = { Equal: '=', Minus: '-', Comma: ',', Period: '.', Slash: '/', Backslash: '\\', BracketLeft: '[', BracketRight: ']', Semicolon: ';', Quote: "'", Backquote: '`' };

/** The key's own character: its letter, its digit, or the punctuation its code names. */
function ownChar(code: string | undefined): string | undefined {
  const m = /^(?:Key([A-Z])|(?:Digit|Numpad)(\d))$/.exec(code ?? '');
  return m ? (m[1]?.toLowerCase() ?? m[2]) : code ? OWN_CHAR[code] : undefined;
}

/**
 * AltGr on Windows and Linux (it arrives as Ctrl+Alt on Windows): the key types a character (`\`, `[`,
 * `@` on a German keyboard, `ł` on a Polish one) and is never a shortcut. Windows treats left Ctrl +
 * left Alt as AltGr on such layouts, and the web view may report AltGraph for it too: a key that types
 * no character of its own then (its own letter, digit or punctuation, or a named key such as F5) is
 * a Ctrl+Alt shortcut as before (QA2 #12).
 */
export function isAltGraph(e: { key?: string; code?: string; getModifierState?: (key: 'AltGraph') => boolean }, mac = IS_MAC): boolean {
  if (mac || typeof e.getModifierState !== 'function' || !e.getModifierState('AltGraph')) return false;
  const key = e.key ?? '';
  // Named keys ("F5", "ArrowLeft", "Dead") type no character.
  if (Array.from(key).length !== 1) return false;
  return key.toLowerCase() !== ownChar(e.code);
}

/** Whether a key event matches "mod+shift+x". */
export function matchesKeys(
  keys: string,
  e: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'> & { getModifierState?: (key: 'AltGraph') => boolean },
  mac = IS_MAC,
): boolean {
  if (isAltGraph(e, mac)) return false;
  const parts = keys.split('+');
  const key = keys.endsWith('+') ? '+' : parts[parts.length - 1]!;
  const mods = new Set(parts.slice(0, -1));
  const mod = mac ? e.metaKey : e.ctrlKey;
  if (mods.has('mod') !== mod || mods.has('shift') !== e.shiftKey || mods.has('alt') !== e.altKey) return false;
  if (mac && e.ctrlKey !== mods.has('ctrl')) return false;
  const k = e.key.toLowerCase();
  if (k === key) return true;
  // Layout-independent fallbacks for punctuation keys.
  const byCode: Record<string, string> = { '=': 'Equal', '-': 'Minus', ',': 'Comma', '/': 'Slash', '\\': 'Backslash', '0': 'Digit0', '[': 'BracketLeft', ']': 'BracketRight' };
  if (byCode[key] && e.code === byCode[key]) return true;
  // ⌥ on macOS turns letters into other characters (⌥⌘P gives "π"): match the physical key.
  if (mac && e.altKey && /^[a-z]$/.test(key) && e.code === `Key${key.toUpperCase()}`) return true;
  // ⌥1 gives "¡" on macOS, Alt+digit other characters on some layouts: match the digit key.
  if (e.altKey && /^[0-9]$/.test(key) && (e.code === `Digit${key}` || e.code === `Numpad${key}`)) return true;
  return key === '=' && k === '+';
}

/** Shortcuts that also work while typing in a text field. */
export const GLOBAL_IN_INPUTS = new Set([
  'zoom-in', 'zoom-out', 'zoom-reset', 'close-all', 'palette', 'settings', 'new-note', 'new-deck', 'search', 'shortcuts', 'home', 'close-panel', 'context-rail',
  'find-everywhere', 'find-in-panel', 'goto-passage', 'fullscreen', 'next-panel', 'prev-panel', 'print', 'ask', 'notes', 'new-window',
  // audiobook transport (function keys type nothing): notes can be taken while listening
  'audiobook-play-pause', 'audiobook-skip-back', 'audiobook-skip-forward', 'audiobook-prev-chapter', 'audiobook-next-chapter',
  // the panes of the split view (F6): a pane's edition picker keeps the focus after a choice
  'split-next-pane', 'split-prev-pane',
]);

/** Action for a key event, if any. */
export function actionForKey(e: KeyboardEvent): string | null {
  for (const [id, def] of actions) if (def.keys && matchesKeys(def.keys, e)) return id;
  return null;
}
