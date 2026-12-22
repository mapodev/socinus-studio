/**
 * The menu model: the single source of truth for the native macOS menu bar (Rust builds it from
 * `src-tauri/menu.json`, generated from this file by `npm run menu:json`), the in-app menu bar of
 * Windows and Linux (`MenuBar.tsx`), keyboard shortcuts and the shortcuts overview.
 *
 * Every entry names an action id (`src/app/actions.ts`, `menuActions.ts`). State is referenced by
 * key, not by function, so the model stays plain data: `check` (checkmark or radio dot) and
 * `enabled` are looked up in `state.ts`; `requires` hides an entry until one of the named panels
 * is registered (features other modules contribute); `dynamic` placeholders are filled at runtime
 * (editions, recent documents, saved layouts …).
 *
 * Keys use the action format: "mod+shift+n" (mod = ⌘ on macOS, Ctrl elsewhere), `ctrl` is the
 * Control key on macOS, named keys are lower case ("arrowleft", "f11"). A different shortcut per
 * platform is written `{ mac, other }`. Top-level labels carry their Alt mnemonic as `&`.
 */

import { CLEAR_MARK_KEYS, MARK_CLEAR_ID, MARK_COLOR_IDS, MARK_KEYS, MARK_UNDERLINE_ID, UNDERLINE_KEYS } from './markKeys';

/** Label in German, English and Polish. */
export type Label = readonly [de: string, en: string, pl: string];
export type Plat = 'mac' | 'other';
export type Keys = string | { readonly mac?: string; readonly other?: string };

/** Platform roles: native items on macOS; in the in-app menu bar they run `action`. */
export type Role =
  | 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'selectAll'
  | 'services' | 'hide' | 'hideOthers' | 'showAll' | 'quit'
  | 'minimize' | 'zoom' | 'fullscreen' | 'bringAllToFront';

/** Context keys for `enabled` (see `state.ts`). */
export type EnableKey = 'reader' | 'selection' | 'doc' | 'slides' | 'word' | 'back' | 'forward' | 'panel' | 'panels' | 'windows' | 'undo' | 'redo';
/** State keys for `check`. */
export type CheckKey = string;

/** Sources of runtime entries (see `dynamic.ts`). */
export type DynamicSource =
  | 'editions' | 'recentDocs' | 'savedLayouts' | 'deleteLayouts' | 'bookmarks' | 'history'
  | 'dossiers' | 'authors' | 'workLangs' | 'recentWorks' | 'openPanels' | 'allPanels' | 'windows' | 'moveTargets'
  | 'sessions' | 'linkTargets';

interface Base {
  readonly id: string;
  readonly only?: Plat;
}

export interface ItemNode extends Base {
  readonly kind: 'item';
  readonly label: Label;
  /** Action id; defaults to `id`. */
  readonly action?: string;
  readonly keys?: Keys;
  readonly check?: CheckKey;
  /** Shown as a radio dot (one of a group) instead of a checkmark. */
  readonly radio?: boolean;
  readonly enabled?: EnableKey;
  /** Hidden unless one of these panels is registered (features contributed by other modules). */
  readonly requires?: readonly string[];
}

export interface RoleNode extends Base {
  readonly kind: 'role';
  readonly role: Role;
  readonly label: Label;
  /** Action of the in-app menu bar (Windows/Linux). */
  readonly action: string;
  readonly keys?: Keys;
  /** Shortcut handled by the web view itself (copy, paste …): shown, never dispatched by us. */
  readonly native?: boolean;
}

export interface SubmenuNode extends Base {
  readonly kind: 'submenu';
  readonly label: Label;
  readonly items: readonly MenuNode[];
  readonly enabled?: EnableKey;
}

export interface DynamicNode extends Base {
  readonly kind: 'dynamic';
  readonly source: DynamicSource;
  /** Shown (disabled) when the source has no entries. */
  readonly empty: Label;
}

export interface SepNode {
  readonly kind: 'sep';
  readonly only?: Plat;
}

export type MenuNode = ItemNode | RoleNode | SubmenuNode | DynamicNode | SepNode;

export interface TopMenu {
  readonly id: string;
  readonly label: Label;
  readonly only?: Plat;
  readonly items: readonly MenuNode[];
}

const item = (id: string, label: Label, opts: Omit<ItemNode, 'kind' | 'id' | 'label'> = {}): ItemNode => ({ kind: 'item', id, label, ...opts });
const role = (id: string, r: Role, label: Label, action: string, opts: Omit<RoleNode, 'kind' | 'id' | 'role' | 'label' | 'action'> = {}): RoleNode => ({
  kind: 'role',
  id,
  role: r,
  label,
  action,
  ...opts,
});
const sub = (id: string, label: Label, items: MenuNode[], opts: Omit<SubmenuNode, 'kind' | 'id' | 'label' | 'items'> = {}): SubmenuNode => ({ kind: 'submenu', id, label, items, ...opts });
const dyn = (id: string, source: DynamicSource, empty: Label): DynamicNode => ({ kind: 'dynamic', id, source, empty });
const SEP: SepNode = { kind: 'sep' };
const sepOn = (only: Plat): SepNode => ({ kind: 'sep', only });

const NONE: Label = ['(keine)', '(none)', '(brak)'];

export const MENUS: readonly TopMenu[] = [
  {
    id: 'app',
    label: ['Socinus Studio', 'Socinus Studio', 'Socinus Studio'],
    only: 'mac',
    items: [
      item('about', ['Über Socinus Studio', 'About Socinus Studio', 'O Socinus Studio']),
      item('check-updates', ['Nach Updates suchen …', 'Check for Updates…', 'Sprawdź aktualizacje…']),
      SEP,
      item('settings', ['Einstellungen …', 'Settings…', 'Ustawienia…'], { keys: 'mod+,' }),
      item('content-check', ['Inhalte prüfen …', 'Check Content…', 'Sprawdź treści…']),
      SEP,
      role('services', 'services', ['Dienste', 'Services', 'Usługi'], 'settings'),
      SEP,
      role('hide', 'hide', ['Socinus Studio ausblenden', 'Hide Socinus Studio', 'Ukryj Socinus Studio'], 'window-minimize', { keys: 'mod+h', native: true }),
      role('hide-others', 'hideOthers', ['Andere ausblenden', 'Hide Others', 'Ukryj pozostałe'], 'window-minimize', { keys: 'mod+alt+h', native: true }),
      role('show-all', 'showAll', ['Alle einblenden', 'Show All', 'Pokaż wszystkie'], 'window-minimize'),
      SEP,
      role('quit', 'quit', ['Socinus Studio beenden', 'Quit Socinus Studio', 'Zakończ Socinus Studio'], 'quit', { keys: 'mod+q', native: true }),
    ],
  },
  {
    id: 'file',
    label: ['&Datei', '&File', '&Plik'],
    items: [
      // Sessions: a window hosts one session (⇧⌘N; ⌘N stays “New Note”).
      item('new-window', ['Neue Sitzung in neuem Fenster', 'New Session Window', 'Nowa sesja w nowym oknie'], { keys: 'mod+shift+n' }),
      item('duplicate-session', ['Sitzung in neuem Fenster duplizieren', 'Duplicate Session in New Window', 'Duplikuj sesję w nowym oknie']),
      sub('open-recent-session', ['Zuletzt verwendete Sitzung öffnen', 'Open Recent Session', 'Otwórz ostatnią sesję'], [dyn('recent-session-list', 'sessions', NONE)]),
      item('rename-session', ['Sitzung umbenennen …', 'Rename Session…', 'Zmień nazwę sesji…']),
      SEP,
      item('new-note', ['Neue Notiz', 'New Note', 'Nowa notatka'], { keys: 'mod+n' }),
      item('new-study', ['Neue Bibelarbeit', 'New Bible Study', 'Nowe studium biblijne']),
      item('new-sermon', ['Neue Predigt', 'New Sermon', 'Nowe kazanie']),
      item('new-collection', ['Neue Versliste', 'New Verse List', 'Nowa lista wersetów']),
      item('new-deck', ['Neue Präsentation', 'New Slide Deck', 'Nowa prezentacja'], { keys: 'mod+alt+n' }),
      SEP,
      sub('open-recent', ['Zuletzt geöffnet', 'Open Recent', 'Ostatnio otwierane'], [dyn('recent-docs', 'recentDocs', NONE)]),
      SEP,
      sub('import', ['Importieren', 'Import', 'Importuj'], [
        item('import-module', ['Modul importieren …', 'Import Module…', 'Importuj moduł…'], { action: 'panel-modules', requires: ['modules'] }),
        item('import-book', ['Eigenes Buch …', 'Personal Book…', 'Własna książka…'], { action: 'new-book' }),
        item('import-book-clip', ['Neues Buch aus Zwischenablage', 'New Book from Clipboard', 'Nowa książka ze schowka'], { action: 'book-from-clipboard' }),
        item('import-sb-backup', ['Socinus-Bible-Sicherung importieren …', 'Import Socinus Bible Backup…', 'Importuj kopię Socinus Bible…'], { action: 'backup-import' }),
      ]),
      sub('export', ['Exportieren', 'Export', 'Eksportuj'], [
        item('export-pdf', ['Dokument als PDF …', 'Document as PDF…', 'Dokument jako PDF…'], { enabled: 'doc' }),
        item('export-markdown', ['Dokument als Markdown …', 'Document as Markdown…', 'Dokument jako Markdown…'], { enabled: 'doc' }),
        SEP,
        item('export-slides', ['Präsentation als PDF …', 'Slides as PDF…', 'Prezentacja jako PDF…'], { enabled: 'slides' }),
        item('export-handout', ['Handzettel als PDF …', 'Handout as PDF…', 'Materiały jako PDF…'], { enabled: 'slides' }),
        SEP,
        item('export-rnt-edition', ['Rakówer NT 1630 als Leseausgabe …', 'RNT 1630 Reading Edition…', 'NT Rakowski 1630 – wydanie do czytania…']),
      ]),
      item('print', ['Drucken …', 'Print…', 'Drukuj…'], { keys: 'mod+p', enabled: 'doc' }),
      SEP,
      item('backup-export', ['Datensicherung erstellen …', 'Back Up My Data…', 'Utwórz kopię zapasową…']),
      item('backup-import', ['Datensicherung wiederherstellen …', 'Restore Backup…', 'Przywróć kopię zapasową…']),
      SEP,
      item('pack-export', ['Studienpaket exportieren …', 'Export Study Pack…', 'Eksportuj pakiet studyjny…']),
      item('pack-import', ['Studienpaket importieren …', 'Import Study Pack…', 'Importuj pakiet studyjny…']),
      SEP,
      item('close-panel', ['Panel schließen', 'Close Panel', 'Zamknij panel'], { keys: 'mod+w', enabled: 'panel' }),
      item('close-all', ['Alle Panels schließen', 'Close All Panels', 'Zamknij wszystkie panele'], { keys: 'mod+shift+w', enabled: 'panels' }),
      sepOn('other'),
      role('exit', 'quit', ['Beenden', 'Exit', 'Zakończ'], 'quit', { only: 'other', keys: 'alt+f4', native: true }),
    ],
  },
  {
    id: 'edit',
    label: ['&Bearbeiten', '&Edit', '&Edycja'],
    items: [
      // App undo (`src/app/undo`): labels name the action ("Undo Delete Highlight", `state.ts`);
      // in a focused text field they undo typing (`undo/keys.ts`).
      item('undo', ['Rückgängig', 'Undo', 'Cofnij'], { action: 'edit-undo', keys: 'mod+z', enabled: 'undo' }),
      item('redo', ['Wiederholen', 'Redo', 'Ponów'], { action: 'edit-redo', keys: { mac: 'mod+shift+z', other: 'mod+y' }, enabled: 'redo' }),
      item('undo-history', ['Verlauf …', 'History…', 'Historia…'], { action: 'panel-history', keys: 'mod+alt+z', requires: ['history'] }),
      SEP,
      role('cut', 'cut', ['Ausschneiden', 'Cut', 'Wytnij'], 'edit-cut', { keys: 'mod+x', native: true }),
      role('copy', 'copy', ['Kopieren', 'Copy', 'Kopiuj'], 'edit-copy', { keys: 'mod+c', native: true }),
      role('paste', 'paste', ['Einsetzen', 'Paste', 'Wklej'], 'edit-paste', { keys: 'mod+v', native: true }),
      item('copy-cited', ['Mit Quellenangabe kopieren', 'Copy with Citation', 'Kopiuj z odnośnikiem'], { keys: 'mod+shift+c', enabled: 'selection' }),
      item('copy-footnote', ['Als Fußnote kopieren', 'Copy as Footnote', 'Kopiuj jako przypis'], { enabled: 'selection' }),
      item('copy-verses', ['Bibelverse kopieren …', 'Copy Bible Verses…', 'Kopiuj wersety…'], { keys: 'mod+alt+c' }),
      role('select-all', 'selectAll', ['Alles auswählen', 'Select All', 'Zaznacz wszystko'], 'edit-select-all', { keys: 'mod+a', native: true }),
      // Highlight the selected verses of the active reader (keys: `markKeys.ts`).
      sub(
        'mark',
        ['Markieren', 'Highlight', 'Zaznacz'],
        [
          item(MARK_COLOR_IDS[0], ['Gelb markieren', 'Highlight Yellow', 'Zaznacz na żółto'], { keys: MARK_KEYS[0], enabled: 'selection' }),
          item(MARK_COLOR_IDS[1], ['Grün markieren', 'Highlight Green', 'Zaznacz na zielono'], { keys: MARK_KEYS[1], enabled: 'selection' }),
          item(MARK_COLOR_IDS[2], ['Türkis markieren', 'Highlight Teal', 'Zaznacz na turkusowo'], { keys: MARK_KEYS[2], enabled: 'selection' }),
          item(MARK_COLOR_IDS[3], ['Blau markieren', 'Highlight Blue', 'Zaznacz na niebiesko'], { keys: MARK_KEYS[3], enabled: 'selection' }),
          item(MARK_COLOR_IDS[4], ['Violett markieren', 'Highlight Violet', 'Zaznacz na fioletowo'], { keys: MARK_KEYS[4], enabled: 'selection' }),
          item(MARK_UNDERLINE_ID, ['Unterstreichen', 'Underline', 'Podkreśl'], { keys: UNDERLINE_KEYS, enabled: 'selection' }),
          SEP,
          item(MARK_CLEAR_ID, ['Markierungen entfernen', 'Remove Highlights', 'Usuń zaznaczenia'], { keys: CLEAR_MARK_KEYS, enabled: 'selection' }),
        ],
        { enabled: 'selection' },
      ),
      SEP,
      item('find-in-panel', ['Im Panel suchen …', 'Find in Panel…', 'Znajdź w panelu…'], { keys: 'mod+f' }),
      item('open-search', ['Suche öffnen …', 'Open Search…', 'Otwórz wyszukiwanie…'], { action: 'search', keys: 'mod+shift+s' }),
      item('find-everywhere', ['Überall suchen …', 'Find Everywhere…', 'Szukaj wszędzie…'], { keys: 'mod+shift+f' }),
    ],
  },
  {
    id: 'view',
    label: ['&Ansicht', '&View', '&Widok'],
    items: [
      sub('appearance', ['Darstellung', 'Appearance', 'Wygląd'], [
        item('theme-light', ['Hell', 'Light', 'Jasny'], { check: 'theme:light', radio: true }),
        item('theme-cream', ['Creme (Abend)', 'Cream (Evening)', 'Kremowy (wieczór)'], { check: 'theme:cream', radio: true }),
        item('theme-dark', ['Dunkel', 'Dark', 'Ciemny'], { check: 'theme:dark', radio: true }),
        item('theme-black', ['Schwarz', 'Black', 'Czarny'], { check: 'theme:black', radio: true }),
        item('theme-system', ['Automatisch (System)', 'Automatic (System)', 'Automatyczny (system)'], { check: 'theme:system', radio: true }),
        item('theme-evening', ['Automatisch (Tageszeit)', 'Automatic (Time of Day)', 'Automatyczny (pora dnia)'], { check: 'theme:evening', radio: true }),
        SEP,
        item('theme-next', ['Nächste Darstellung', 'Next Appearance', 'Następny wygląd'], { keys: 'mod+shift+l' }),
      ]),
      sub('ui-language', ['Sprache der Oberfläche', 'Interface Language', 'Język interfejsu'], [
        item('lang-de', ['Deutsch', 'Deutsch', 'Deutsch'], { check: 'lang:de', radio: true }),
        item('lang-en', ['English', 'English', 'English'], { check: 'lang:en', radio: true }),
        item('lang-pl', ['Polski', 'Polski', 'Polski'], { check: 'lang:pl', radio: true }),
      ]),
      SEP,
      item('zoom-in', ['Oberfläche vergrößern', 'Zoom In', 'Powiększ interfejs'], { keys: 'mod+=' }),
      item('zoom-out', ['Oberfläche verkleinern', 'Zoom Out', 'Pomniejsz interfejs'], { keys: 'mod+-' }),
      item('zoom-reset', ['Originalgröße', 'Actual Size', 'Rzeczywisty rozmiar'], { keys: 'mod+0' }),
      sub('text-size', ['Textgröße', 'Text Size', 'Rozmiar tekstu'], [
        item('font-bigger', ['Größer', 'Bigger', 'Większy'], { keys: 'mod+alt+=' }),
        item('font-smaller', ['Kleiner', 'Smaller', 'Mniejszy'], { keys: 'mod+alt+-' }),
        item('font-reset', ['Normalgröße', 'Normal Size', 'Normalny rozmiar'], { keys: 'mod+alt+0' }),
      ]),
      SEP,
      item('toggle-versePerLine', ['Ein Vers je Zeile', 'One Verse per Line', 'Jeden werset w wierszu'], { check: 'set:versePerLine' }),
      item('toggle-paragraphs', ['Fließtext statt Verszeilen', 'Running Text', 'Tekst ciągły'], { check: 'set:paragraphs' }),
      item('toggle-verseNumbers', ['Versnummern', 'Verse Numbers', 'Numery wersetów'], { check: 'set:verseNumbers' }),
      item('toggle-headings', ['Überschriften', 'Headings', 'Nagłówki'], { check: 'set:headings' }),
      item('toggle-notes', ['Anmerkungen', 'Notes', 'Przypisy'], { check: 'set:notes' }),
      item('toggle-redLetters', ['Worte Jesu rot', 'Words of Jesus in Red', 'Słowa Jezusa na czerwono'], { check: 'set:redLetters' }),
      item('toggle-showHighlights', ['Markierungen', 'Highlights', 'Zakreślenia'], { action: 'toggle-showHighlights', check: 'set:showHighlights' }),
      item('toggle-hebrewVowels', ['Hebräisch: Vokalzeichen', 'Hebrew: Vowel Points', 'Hebrajski: samogłoski'], { check: 'set:hebrewVowels' }),
      item('toggle-hebrewAccents', ['Hebräisch: Akzente', 'Hebrew: Cantillation', 'Hebrajski: akcenty'], { check: 'set:hebrewAccents' }),
      item('toggle-sympathetic', ['Entsprechende Wörter hervorheben', 'Highlight Corresponding Words', 'Podświetlaj odpowiadające słowa'], { check: 'set:sympathetic' }),
      item('view-interlinear', ['Interlinear', 'Interlinear', 'Interlinearny'], { action: 'reader-mode-interlinear-toggle', check: 'mode:interlinear', enabled: 'reader', keys: 'mod+shift+i' }),
      item('view-witnesses', ['Textzeugen markieren', 'Mark Text Witnesses', 'Zaznacz świadków tekstu'], { action: 'reader-witness-toggle', enabled: 'reader' }),
      // 1.0.0 features: differences in the reader (CW1b), against the primary edition; column and pane menus pick another base.
      item('view-differences', ['Unterschiede markieren', 'Mark Differences', 'Zaznacz różnice'], { action: 'reader-diff-toggle', check: 'reader:diff', enabled: 'reader' }),
      item('view-read-aloud', ['Vorlesen', 'Read Aloud', 'Czytaj na głos'], { action: 'read-aloud', enabled: 'reader', keys: 'mod+alt+r' }),
      // 1.0.0 features: split view of the reader (PC3); the active reader runs these on its active pane.
      sub('split-view', ['Geteilte Ansicht', 'Split View', 'Widok dzielony'], [
        item('split-right', ['Rechts teilen', 'Split Right', 'Podziel w prawo'], { enabled: 'reader', keys: 'mod+alt+\\' }),
        item('split-down', ['Unten teilen', 'Split Down', 'Podziel w dół'], { enabled: 'reader', keys: 'mod+alt+shift+\\' }),
        SEP,
        item('split-preset-row2', ['2 nebeneinander', '2 Side by Side', '2 obok siebie'], { enabled: 'reader' }),
        item('split-preset-row3', ['3 nebeneinander', '3 Side by Side', '3 obok siebie'], { enabled: 'reader' }),
        item('split-preset-column2', ['2 untereinander', '2 Stacked', '2 jeden pod drugim'], { enabled: 'reader' }),
        item('split-preset-grid4', ['2 × 2 Fenster', '2 × 2 Panes', '2 × 2 okna'], { enabled: 'reader' }),
        item('split-preset-oneTwo', ['1 + 2 untereinander', '1 + 2 Stacked', '1 + 2 jeden pod drugim'], { enabled: 'reader' }),
        SEP,
        item('split-next-pane', ['Nächstes Fenster', 'Next Pane', 'Następne okno'], { enabled: 'reader', keys: { mac: 'mod+alt+]', other: 'f6' } }),
        item('split-prev-pane', ['Vorheriges Fenster', 'Previous Pane', 'Poprzednie okno'], { enabled: 'reader', keys: { mac: 'mod+alt+[', other: 'shift+f6' } }),
        item('split-toggle-coupling', ['Fenster koppeln oder entkoppeln', 'Couple or Decouple Pane', 'Sprzęgnij lub odłącz okno'], { enabled: 'reader', keys: 'mod+alt+l' }),
        item('split-sync-all', ['Alle Fenster synchronisieren', 'Synchronise All Panes', 'Synchronizuj wszystkie okna'], { enabled: 'reader' }),
        item('split-maximise', ['Fenster maximieren oder wiederherstellen', 'Maximise or Restore Pane', 'Maksymalizuj lub przywróć okno'], { enabled: 'reader' }),
        item('split-rotate', ['Teilung drehen', 'Rotate Split', 'Obróć podział'], { enabled: 'reader' }),
        SEP,
        item('split-close-pane', ['Fenster schließen', 'Close Pane', 'Zamknij okno'], { enabled: 'reader' }),
        item('split-close-all', ['Geteilte Ansicht schließen', 'Close Split View', 'Zamknij widok dzielony'], { enabled: 'reader' }),
      ]),
      SEP,
      item('context-rail', ['Kontextleiste', 'Context Rail', 'Panel kontekstu'], { keys: 'mod+\\', check: 'rail' }),
      item('hint-strip', ['Hinweisleiste', 'Hint Strip', 'Pasek wskazówek'], { action: 'toggle-hints', check: 'hints' }),
      role('fullscreen', 'fullscreen', ['Vollbild', 'Full Screen', 'Pełny ekran'], 'fullscreen', { keys: { mac: 'ctrl+mod+f', other: 'f11' } }),
      item('focus-mode', ['Fokusmodus', 'Focus Mode', 'Tryb skupienia'], { keys: 'mod+alt+f' }),
      SEP,
      sub('layouts', ['Layouts', 'Layouts', 'Układy'], [
        item('layout-study', ['Studium', 'Study', 'Studium'], { keys: 'mod+1' }),
        item('layout-parallel', ['Parallel', 'Parallel', 'Równolegle'], { keys: 'mod+2' }),
        // 1.0.0 features: the other built-in workspace templates (PT2)
        item('layout-exegesis', ['Exegese', 'Exegesis', 'Egzegeza'], { keys: 'mod+3' }),
        item('layout-wordstudy', ['Wortstudie', 'Word Study', 'Studium słowa'], { keys: 'mod+4' }),
        item('layout-works', ['Werke lesen', 'Read Works', 'Czytanie dzieł'], { keys: 'mod+5' }),
        item('layout-sermon', ['Predigtvorbereitung', 'Sermon Preparation', 'Przygotowanie kazania'], { keys: 'mod+6' }),
        item('layout-live', ['Live', 'Live', 'Na żywo'], { keys: 'mod+7' }),
        SEP,
        dyn('saved-layouts', 'savedLayouts', ['(keine gespeicherten Layouts)', '(no saved layouts)', '(brak zapisanych układów)']),
        SEP,
        item('layout-save', ['Layout speichern unter …', 'Save Layout As…', 'Zapisz układ jako…']),
        sub('layout-delete', ['Gespeichertes Layout löschen', 'Delete Saved Layout', 'Usuń zapisany układ'], [dyn('delete-layouts', 'deleteLayouts', NONE)]),
        SEP,
        item('layout-reset', ['Layout zurücksetzen', 'Reset Layout', 'Resetuj układ']),
      ]),
    ],
  },
  {
    id: 'go',
    label: ['&Gehe zu', '&Go', 'P&rzejdź'],
    items: [
      item('goto-passage', ['Bibelstelle …', 'Passage…', 'Fragment…'], { keys: 'mod+l' }),
      item('palette', ['Befehlsfeld …', 'Command Box…', 'Pole poleceń…'], { keys: 'mod+k' }),
      SEP,
      item('go-back', ['Zurück', 'Back', 'Wstecz'], { keys: { mac: 'mod+[', other: 'alt+arrowleft' }, enabled: 'back' }),
      item('go-forward', ['Vorwärts', 'Forward', 'Dalej'], { keys: { mac: 'mod+]', other: 'alt+arrowright' }, enabled: 'forward' }),
      SEP,
      item('prev-chapter', ['Vorheriges Kapitel', 'Previous Chapter', 'Poprzedni rozdział'], { keys: 'mod+shift+arrowleft', enabled: 'reader' }),
      item('next-chapter', ['Nächstes Kapitel', 'Next Chapter', 'Następny rozdział'], { keys: 'mod+shift+arrowright', enabled: 'reader' }),
      item('prev-book', ['Vorheriges Buch', 'Previous Book', 'Poprzednia księga'], { keys: 'mod+shift+arrowup', enabled: 'reader' }),
      item('next-book', ['Nächstes Buch', 'Next Book', 'Następna księga'], { keys: 'mod+shift+arrowdown', enabled: 'reader' }),
      item('prev-verse', ['Vorheriger Vers', 'Previous Verse', 'Poprzedni werset'], { keys: { mac: 'mod+alt+arrowup', other: 'alt+shift+arrowup' }, enabled: 'reader' }),
      item('next-verse', ['Nächster Vers', 'Next Verse', 'Następny werset'], { keys: { mac: 'mod+alt+arrowdown', other: 'alt+shift+arrowdown' }, enabled: 'reader' }),
      SEP,
      item('add-bookmark', ['Lesezeichen setzen', 'Add Bookmark', 'Dodaj zakładkę'], { keys: 'mod+d' }),
      sub('bookmarks', ['Lesezeichen', 'Bookmarks', 'Zakładki'], [dyn('bookmark-list', 'bookmarks', NONE)]),
      item('all-bookmarks', ['Alle Lesezeichen …', 'All Bookmarks…', 'Wszystkie zakładki…']),
      sub('history', ['Zuletzt besucht', 'Recently Visited', 'Ostatnio odwiedzone'], [dyn('history-list', 'history', NONE)]),
      item('all-visited', ['Alle besuchten Stellen …', 'All Visited Places…', 'Wszystkie odwiedzone miejsca…']),
      SEP,
      item('home', ['Startseite', 'Home', 'Strona startowa'], { keys: 'mod+shift+h' }),
    ],
  },
  {
    id: 'bible',
    label: ['B&ibel', '&Bible', '&Biblia'],
    items: [
      sub('edition', ['Ausgabe', 'Edition', 'Wydanie'], [dyn('edition-list', 'editions', NONE)]),
      SEP,
      item('reader-mode-read', ['Lesen', 'Read', 'Czytanie'], { check: 'mode:read', radio: true, enabled: 'reader' }),
      item('reader-mode-parallel', ['Parallel', 'Parallel', 'Równolegle'], { check: 'mode:parallel', radio: true, enabled: 'reader' }),
      item('reader-mode-interlinear', ['Grundtext (interlinear)', 'Original Text (Interlinear)', 'Tekst oryginalny (interlinearny)'], { check: 'mode:interlinear', radio: true, enabled: 'reader' }),
      SEP,
      item('open-reader', ['Neues Bibelfenster', 'New Bible Panel', 'Nowy panel Biblii'], { keys: 'mod+shift+b' }),
      item('compare', ['Ausgaben vergleichen', 'Compare Editions', 'Porównaj wydania'], { keys: 'mod+shift+e' }),
      item('crossrefs', ['Querverweise', 'Cross References', 'Odsyłacze'], { keys: 'mod+shift+x' }),
      item('guide', ['Stellenführer', 'Passage Guide', 'Przewodnik po fragmencie'], { keys: 'mod+shift+g' }),
      item('book-page', ['Buchseite', 'Book Page', 'Strona księgi']),
      SEP,
      item('reading-plan', ['Bibelleseplan', 'Reading Plan', 'Plan czytania'], { action: 'panel-plans', requires: ['plans'] }),
      item('reading-progress', ['Lesefortschritt', 'Reading Progress', 'Postęp czytania'], { action: 'panel-progress', requires: ['progress'] }),
      item('share', ['Stelle teilen …', 'Share Passage…', 'Udostępnij fragment…']),
    ],
  },
  {
    id: 'study',
    label: ['&Studium', '&Study', '&Studium'],
    items: [
      item('word-study', ['Wortstudie', 'Word Study', 'Studium słowa'], { keys: 'mod+shift+u' }),
      item('word-list', ['Wortliste', 'Word List', 'Lista słów'], { action: 'panel-wordlist', requires: ['wordlist'] }),
      item('trainer', ['Vokabel- und Formentrainer', 'Vocabulary & Parsing Trainer', 'Trening słówek i form'], { action: 'panel-trainer', requires: ['trainer'] }),
      item('instant-details', ['Sofortdetails', 'Instant Details', 'Szczegóły od razu'], { action: 'panel-instant', requires: ['instant'] }),
      item('lexicon', ['Lexikon', 'Lexicon', 'Leksykon']),
      item('word-page', ['Nachschlageseite des Wortes', 'Word Entry Page', 'Strona hasła słowa'], { enabled: 'word' }),
      item('commentaries', ['Kommentare', 'Commentaries', 'Komentarze'], { action: 'panel-commentary', requires: ['commentary'] }),
      item('dictionaries', ['Wörterbücher', 'Dictionaries', 'Słowniki'], { action: 'panel-dictionary', requires: ['dictionary'] }),
      item('witnesses', ['Textzeugen (TR/NA)', 'Text Witnesses (TR/NA)', 'Świadkowie tekstu (TR/NA)'], { action: 'panel-witnesses', requires: ['witnesses'] }),
      item('timeline', ['Auslegungs-Zeitleiste', 'Interpretation Timeline', 'Oś czasu interpretacji'], { action: 'panel-timeline', requires: ['timeline'] }),
      item('constructions', ['Konstruktionen im Grundtext', 'Greek Constructions', 'Konstrukcje w tekście greckim'], { action: 'panel-constructions', requires: ['constructions'] }),
      item('atlas', ['Bibelatlas', 'Bible Atlas', 'Atlas biblijny'], { action: 'panel-atlas', requires: ['atlas'] }),
      item('synopsis', ['Synopse', 'Synopsis', 'Synopsa'], { action: 'panel-synopsis', requires: ['synopsis'] }),
      item('topical', ['Themen-Konkordanz (Nave)', 'Topical Concordance (Nave)', 'Konkordancja tematyczna (Nave)'], { action: 'panel-topical', requires: ['topical'] }),
      item('ot-quotes', ['AT-Zitate im NT', 'OT Quotations in the NT', 'Cytaty ze ST w NT'], { action: 'panel-quotes', requires: ['quotes'] }),
      SEP,
      item('search-panel', ['Suche', 'Search', 'Wyszukiwanie'], { action: 'search' }),
      item('meaning-search', ['Bedeutungssuche', 'Meaning Search', 'Wyszukiwanie znaczeniowe']),
      item('ask', ['Frage stellen (mit Belegen) …', 'Ask a Question (Cited)…', 'Zadaj pytanie (z odnośnikami)…'], { keys: 'mod+shift+k' }),
      SEP,
      sub('explore', ['Visuell erkunden', 'Explore Visually', 'Eksploruj wizualnie'], [
        item('explore-books', ['Bücher', 'Books', 'Księgi']),
        item('explore-intertext', ['Bezüge zwischen Büchern', 'Intertextual Links', 'Powiązania między księgami']),
        item('explore-arcs', ['Verweisbögen', 'Reference Arcs', 'Łuki odsyłaczy']),
      ]),
      sub('dossiers', ['Streitfragen (Dossiers)', 'Dispute Dossiers', 'Spory (dossier)'], [dyn('dossier-list', 'dossiers', NONE)]),
      item('topic-paths', ['Themenpfade', 'Topic Paths', 'Ścieżki tematyczne'], { action: 'panel-topics', requires: ['topics'] }),
      item('persons', ['Personen & Geschichte', 'Persons & History', 'Osoby i historia'], { action: 'panel-persons', requires: ['persons'] }),
      item('prayer-list', ['Gebetsliste', 'Prayer List', 'Lista modlitewna'], { action: 'panel-prayer', requires: ['prayer'] }),
      item('memorize', ['Auswendiglernen', 'Memorize', 'Nauka na pamięć'], { action: 'panel-memory', requires: ['memory'] }),
    ],
  },
  {
    id: 'tools',
    label: ['&Werkzeuge', '&Tools', '&Narzędzia'],
    items: [
      sub('present-from', ['Präsentation erstellen', 'Create Presentation', 'Utwórz prezentację'], [
        item('present-passage', ['Aus der aktuellen Stelle', 'From the Current Passage', 'Z bieżącego fragmentu']),
        item('present-compare', ['Aus dem Ausgabenvergleich', 'From an Edition Comparison', 'Z porównania wydań']),
        item('present-guide', ['Aus dem Stellenführer', 'From the Passage Guide', 'Z przewodnika po fragmencie']),
        item('present-word', ['Aus der Wortstudie', 'From the Word Study', 'Ze studium słowa'], { enabled: 'word' }),
        SEP,
        item('present-empty', ['Leere Präsentation', 'Empty Deck', 'Pusta prezentacja'], { action: 'new-deck' }),
      ]),
      item('present-start', ['Präsentation auf zweitem Bildschirm', 'Present on Second Screen', 'Prezentuj na drugim ekranie'], { keys: 'mod+alt+p' }),
      item('live-studio', ['Live-Studio …', 'Live Studio…', 'Studio na żywo…'], { action: 'live-studio' }),
      SEP,
      item('study-builder', ['Bibelarbeit-Baukasten', 'Bible Study Builder', 'Kreator studium biblijnego'], { action: 'panel-study' }),
      item('sermon-editor', ['Predigt-Editor', 'Sermon Editor', 'Edytor kazań'], { action: 'panel-sermon' }),
      item('teleprompter', ['Teleprompter', 'Teleprompter', 'Prompter'], { action: 'panel-prompter', requires: ['prompter'] }),
      item('preaching-log', ['Predigtbuch', 'Preaching Log', 'Dziennik kazań'], { action: 'panel-preachinglog', requires: ['preachinglog'] }),
      item('bible-quiz', ['Bibelquiz', 'Bible Quiz', 'Quiz biblijny'], { action: 'panel-quiz', requires: ['quiz'] }),
      item('pdf-templates', ['PDF-Vorlagen', 'PDF Templates', 'Szablony PDF'], { action: 'panel-pdf' }),
      item('book-builder', ['Buch-Baukasten', 'Book Builder', 'Kreator książki'], { action: 'panel-bookbuilder', requires: ['bookbuilder'] }),
      item('share-card', ['Teilen-Karte', 'Share Card', 'Karta do udostępnienia'], { action: 'panel-share' }),
      item('reference-auditor', ['Bibelstellen im Manuskript prüfen', 'Reference Auditor', 'Kontrola odnośników w rękopisie'], { action: 'panel-refaudit', requires: ['refaudit'] }),
      SEP,
      item('verse-lists', ['Verslisten', 'Verse Lists', 'Listy wersetów'], { action: 'panel-collections' }),
      item('notes', ['Notizen und Dokumente', 'Notes and Documents', 'Notatki i dokumenty'], { action: 'panel-notes', keys: 'mod+shift+o' }),
      item('all-highlights', ['Alle Markierungen', 'All Highlights', 'Wszystkie zakreślenia'], { action: 'panel-highlights' }),
      SEP,
      item('module-manager', ['Module verwalten', 'Manage Modules', 'Zarządzaj modułami'], { action: 'panel-modules', requires: ['modules'] }),
      item('mcp-settings', ['KI-Zugang (MCP)', 'AI Access (MCP)', 'Dostęp AI (MCP)'], { action: 'ai-settings' }),
      item('tools-content-check', ['Inhalte prüfen …', 'Check Content…', 'Sprawdź treści…'], { action: 'content-check', only: 'other' }),
      sepOn('other'),
      item('tools-settings', ['Einstellungen …', 'Settings…', 'Ustawienia…'], { action: 'settings', only: 'other', keys: 'mod+,' }),
    ],
  },
  {
    id: 'library',
    label: ['Bib&liothek', '&Library', 'Bibl&ioteka'],
    items: [
      item('catalogue', ['Katalog', 'Catalogue', 'Katalog'], { action: 'panel-library', keys: 'mod+shift+y' }),
      sub('works-by-author', ['Werke nach Autor', 'Works by Author', 'Dzieła według autora'], [dyn('author-list', 'authors', NONE)]),
      sub('works-by-lang', ['Werke nach Sprache', 'Works by Language', 'Dzieła według języka'], [dyn('work-lang-list', 'workLangs', NONE)]),
      SEP,
      sub('recently-read', ['Zuletzt gelesen', 'Recently Read', 'Ostatnio czytane'], [dyn('recent-work-list', 'recentWorks', NONE)]),
      item('my-books', ['Eigene Bücher', 'My Books', 'Moje książki'], { action: 'panel-mybooks', requires: ['mybooks'] }),
      item('my-books-clip', ['Neues Buch aus Zwischenablage', 'New Book from Clipboard', 'Nowa książka ze schowka'], { action: 'book-from-clipboard' }),
      item('my-modules', ['Meine Bücher und Module', 'My Books and Modules', 'Moje książki i moduły'], { action: 'panel-modules', requires: ['modules'] }),
      SEP,
      item('library-audiobooks', ['Hörbücher', 'Audiobooks', 'Audiobooki'], { action: 'panel-audiobooks', requires: ['audiobooks'] }),
      item('audiobooks-import', ['Hörbücher importieren …', 'Import Audiobooks…', 'Importuj audiobooki…']),
    ],
  },
  {
    // The audiobook player (AB3). Windows/Linux: F7–F9 as on the media row of many keyboards; macOS
    // sends that row to the system's media controls (wired in Rust), so its menu keys take ⌃⌘.
    id: 'playback',
    label: ['Wi&edergabe', '&Playback', 'O&dtwarzanie'],
    items: [
      item('audiobook-play-pause', ['Abspielen/Anhalten', 'Play/Pause', 'Odtwórz/wstrzymaj'], { keys: { mac: 'ctrl+mod+p', other: 'f8' } }),
      item('audiobook-skip-back', ['Zurückspulen', 'Skip Back', 'Przewiń do tyłu'], { keys: { mac: 'ctrl+mod+arrowleft', other: 'f7' } }),
      item('audiobook-skip-forward', ['Vorspulen', 'Skip Forward', 'Przewiń do przodu'], { keys: { mac: 'ctrl+mod+arrowright', other: 'f9' } }),
      SEP,
      item('audiobook-prev-chapter', ['Vorheriges Kapitel', 'Previous Chapter', 'Poprzedni rozdział'], { keys: { mac: 'ctrl+mod+shift+arrowleft', other: 'shift+f7' } }),
      item('audiobook-next-chapter', ['Nächstes Kapitel', 'Next Chapter', 'Następny rozdział'], { keys: { mac: 'ctrl+mod+shift+arrowright', other: 'shift+f9' } }),
      SEP,
      sub('audiobook-speed', ['Geschwindigkeit', 'Speed', 'Prędkość'], [
        item('audiobook-faster', ['Schneller', 'Faster', 'Szybciej']),
        item('audiobook-slower', ['Langsamer', 'Slower', 'Wolniej']),
        item('audiobook-normal-speed', ['Normale Geschwindigkeit', 'Normal Speed', 'Normalna prędkość']),
      ]),
      sub('audiobook-sleep', ['Schlaftimer', 'Sleep Timer', 'Wyłącznik czasowy'], [
        item('audiobook-sleep-off', ['Aus', 'Off', 'Wyłączony']),
        SEP,
        item('audiobook-sleep-5', ['5 Minuten', '5 Minutes', '5 minut']),
        item('audiobook-sleep-10', ['10 Minuten', '10 Minutes', '10 minut']),
        item('audiobook-sleep-15', ['15 Minuten', '15 Minutes', '15 minut']),
        item('audiobook-sleep-30', ['30 Minuten', '30 Minutes', '30 minut']),
        item('audiobook-sleep-45', ['45 Minuten', '45 Minutes', '45 minut']),
        item('audiobook-sleep-60', ['60 Minuten', '60 Minutes', '60 minut']),
        SEP,
        item('audiobook-sleep-chapter', ['Am Kapitelende', 'End of Chapter', 'Na końcu rozdziału']),
      ]),
      SEP,
      item('audiobook-bookmark', ['Lesezeichen setzen', 'Add Bookmark', 'Dodaj zakładkę']),
      item('audiobook-show', ['Laufendes Hörbuch anzeigen', 'Show Playing Audiobook', 'Pokaż odtwarzany audiobook']),
      item('audiobook-stop', ['Wiedergabe beenden', 'Stop Playback', 'Zakończ odtwarzanie']),
    ],
  },
  {
    id: 'window',
    label: ['&Fenster', '&Window', '&Okno'],
    items: [
      role('minimize', 'minimize', ['Minimieren', 'Minimize', 'Minimalizuj'], 'window-minimize', { keys: { mac: 'mod+m' } }),
      role('zoom', 'zoom', ['Zoomen', 'Zoom', 'Powiększ'], 'window-maximize'),
      SEP,
      item('window-new', ['Neue Sitzung in neuem Fenster', 'New Session Window', 'Nowa sesja w nowym oknie'], { action: 'new-window' }),
      sub('link-session', ['Verknüpfungsgruppen teilen mit', 'Link Groups With', 'Dziel grupy połączeń z'], [
        dyn('link-session-list', 'linkTargets', ['(keine weiteren Sitzungen)', '(no other sessions)', '(brak innych sesji)']),
      ]),
      item('move-panel-new-window', ['Panel in neues Fenster verschieben', 'Move Panel to New Window', 'Przenieś panel do nowego okna'], { enabled: 'panel' }),
      sub('move-panel-to', ['Panel in Fenster verschieben', 'Move Panel to Window', 'Przenieś panel do okna'], [
        dyn('move-target-list', 'moveTargets', ['(keine weiteren Fenster)', '(no other windows)', '(brak innych okien)']),
      ], { enabled: 'panel' }),
      item('merge-windows', ['Alle Fenster zusammenführen', 'Merge All Windows', 'Scal wszystkie okna'], { enabled: 'windows' }),
      SEP,
      item('next-panel', ['Nächstes Panel', 'Next Panel', 'Następny panel'], { keys: { mac: 'ctrl+tab', other: 'mod+tab' }, enabled: 'panels' }),
      item('prev-panel', ['Vorheriges Panel', 'Previous Panel', 'Poprzedni panel'], { keys: { mac: 'ctrl+shift+tab', other: 'mod+shift+tab' }, enabled: 'panels' }),
      sub('open-panel', ['Panel öffnen', 'Open Panel', 'Otwórz panel'], [dyn('all-panel-list', 'allPanels', NONE)]),
      // 1.0.0 features: the template gallery (PT2)
      item('workspace-templates', ['Arbeitsbereich-Vorlagen …', 'Workspace Templates…', 'Szablony obszaru roboczego…']),
      SEP,
      dyn('open-panel-list', 'openPanels', ['(keine Panels offen)', '(no open panels)', '(brak otwartych paneli)']),
      SEP,
      // The open windows (the macOS menu is rebuilt with the state, so AppKit's own list would not last).
      dyn('window-list', 'windows', ['(keine Fenster)', '(no windows)', '(brak okien)']),
      SEP,
      role('front', 'bringAllToFront', ['Alle nach vorne bringen', 'Bring All to Front', 'Przenieś wszystko na wierzch'], 'window-minimize', { only: 'mac' }),
    ],
  },
  {
    id: 'help',
    label: ['&Hilfe', '&Help', 'Po&moc'],
    items: [
      item('hints', ['Erste Schritte', 'First Steps', 'Pierwsze kroki']),
      item('shortcuts', ['Tastenkürzel', 'Keyboard Shortcuts', 'Skróty klawiszowe'], { keys: 'mod+/' }),
      item('whats-new', ['Neuigkeiten', 'What’s New', 'Co nowego']),
      SEP,
      item('show-log', ['Protokoll anzeigen …', 'Show Log…', 'Pokaż dziennik…']),
      item('report-problem', ['Problem auf GitHub melden …', 'Report a Problem on GitHub…', 'Zgłoś problem na GitHubie…']),
      item('website', ['Website socinianism.com', 'Website socinianism.com', 'Strona socinianism.com']),
      item('website-pl', ['Polnische Website socynianizm.pl', 'Polish Website socynianizm.pl', 'Strona socynianizm.pl']),
      item('forum', ['Socinus-Forum …', 'Forum…', 'Forum…']),
      SEP,
      item('licences', ['Lizenzen', 'Licences', 'Licencje']),
      item('help-check-updates', ['Nach Updates suchen …', 'Check for Updates…', 'Sprawdź aktualizacje…'], { action: 'check-updates', only: 'other' }),
      item('help-about', ['Über Socinus Studio', 'About Socinus Studio', 'O Socinus Studio'], { action: 'about', only: 'other' }),
    ],
  },
];

// ---------------------------------------------------------------------------------------------
// Helpers shared by every consumer of the model

export const LANG_INDEX = { de: 0, en: 1, pl: 2 } as const;

/** The `&` mnemonic marker: an `&` right before a letter or digit ("&Datei"); any other `&` is text
 * ("Personen & Geschichte"). `src-tauri/src/menu.rs` › `strip_mnemonic` agrees. */
const MNEMONIC = /&(?=[\p{L}\p{N}])/u;

/** Label text in a UI language, without the `&` mnemonic marker. */
export function labelText(label: Label, lang: keyof typeof LANG_INDEX): string {
  return label[LANG_INDEX[lang]].replace(MNEMONIC, '');
}

/** Alt mnemonic letter of a top-level label (lower case), or null. */
export function mnemonic(label: Label, lang: keyof typeof LANG_INDEX): string | null {
  const s = label[LANG_INDEX[lang]];
  const m = MNEMONIC.exec(s);
  return m ? s[m.index + 1]!.toLowerCase() : null;
}

export function keysFor(keys: Keys | undefined, plat: Plat): string | undefined {
  if (keys == null) return undefined;
  return typeof keys === 'string' ? keys : keys[plat];
}

export function shownOn(node: { only?: Plat }, plat: Plat): boolean {
  return node.only == null || node.only === plat;
}

/** Action id of an entry (item: `action` or its id; role: its in-app action). */
export function actionOf(node: ItemNode | RoleNode): string {
  return node.kind === 'role' ? node.action : (node.action ?? node.id);
}

/** Depth-first walk over every node of a menu tree. */
export function* walk(nodes: readonly MenuNode[]): Generator<MenuNode> {
  for (const n of nodes) {
    yield n;
    if (n.kind === 'submenu') yield* walk(n.items);
  }
}

/** Every item and role of the model (for keymaps, the shortcuts overview and tests). */
export function allEntries(plat?: Plat): { menu: TopMenu; node: ItemNode | RoleNode }[] {
  const out: { menu: TopMenu; node: ItemNode | RoleNode }[] = [];
  for (const menu of MENUS) {
    if (plat && !shownOn(menu, plat)) continue;
    for (const n of walk(menu.items)) {
      if ((n.kind === 'item' || n.kind === 'role') && (!plat || shownOn(n, plat))) out.push({ menu, node: n });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Export for the native menu (Rust reads `src-tauri/menu.json`)

const TAURI_KEYS: Record<string, string> = {
  arrowleft: 'Left',
  arrowright: 'Right',
  arrowup: 'Up',
  arrowdown: 'Down',
  tab: 'Tab',
};

/** "mod+shift+n" → "CmdOrCtrl+Shift+N" (Tauri accelerator syntax). */
export function tauriAccelerator(keys: string): string {
  const parts = keys.split('+');
  const key = keys.endsWith('+') ? '+' : parts.pop()!;
  const mods = new Set(keys.endsWith('+') ? parts.filter(Boolean) : parts);
  const out: string[] = [];
  if (mods.has('ctrl')) out.push('Ctrl');
  if (mods.has('mod')) out.push('CmdOrCtrl');
  if (mods.has('alt')) out.push('Alt');
  if (mods.has('shift')) out.push('Shift');
  out.push(TAURI_KEYS[key] ?? (/^f\d+$/.test(key) ? key.toUpperCase() : key.length === 1 ? key.toUpperCase() : key));
  return out.join('+');
}

interface JsonNode {
  kind: MenuNode['kind'];
  id?: string;
  label?: Label;
  role?: Role;
  accel?: string;
  check?: boolean;
  radio?: boolean;
  requires?: boolean;
  items?: JsonNode[];
}

/** The macOS menu as plain JSON for Rust: labels in all languages, accelerators in Tauri syntax. */
export function nativeMenuJson(): { menus: { id: string; label: Label; items: JsonNode[] }[] } {
  const conv = (nodes: readonly MenuNode[]): JsonNode[] =>
    nodes
      .filter((n) => shownOn(n, 'mac'))
      .map((n): JsonNode => {
        switch (n.kind) {
          case 'sep':
            return { kind: 'sep' };
          case 'dynamic':
            return { kind: 'dynamic', id: n.id, label: n.empty };
          case 'submenu':
            return { kind: 'submenu', id: n.id, label: n.label, items: conv(n.items) };
          case 'role': {
            const k = keysFor(n.keys, 'mac');
            return { kind: 'role', id: n.id, label: n.label, role: n.role, ...(k ? { accel: tauriAccelerator(k) } : {}) };
          }
          case 'item': {
            const k = keysFor(n.keys, 'mac');
            return {
              kind: 'item',
              id: n.id,
              label: n.label,
              ...(k ? { accel: tauriAccelerator(k) } : {}),
              ...(n.check ? { check: true } : {}),
              ...(n.radio ? { radio: true } : {}),
              ...(n.requires ? { requires: true } : {}),
            };
          }
        }
      });
  return { menus: MENUS.filter((m) => shownOn(m, 'mac')).map((m) => ({ id: m.id, label: m.label, items: conv(m.items) })) };
}
