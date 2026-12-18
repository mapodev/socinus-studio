/**
 * User data in React: `useUserData` loads data through `userApi` and reloads whenever the Rust
 * side announces a change (`user-data-changed`) in one of the given areas. Readers and work views
 * use it to redraw highlights and notes, e.g.
 *
 *   const { data } = useUserData(() => userApi.highlightsBible(from, to, version), ['highlights'], [from, to, version]);
 *
 * Also: `errorText` turns errors (including guard pauses) into localized UI text, and
 * anchor helpers shared by the notes and collections panels.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type DependencyList } from 'react';
import { createAutosave } from './autosave';
import { inTauri, listenUserDataChanged, parseGuardError, type Anchor, type UserDataArea, type UserDataChange } from '../ipc/api';
import { bookAbbr, formatReference, fromCanonIdExtended } from '../core/bibleref';
import { extendedBookOf } from '../core/bibleref/books.extended';
import { useSettings, type Passage } from './store';
import { addTexts, translate, type UiLang } from './i18n';

addTexts({
  de: {
    'guard.readPause': 'Lesepause: In kurzer Zeit wurde sehr viel geschützter Text geöffnet. Bitte in {n} Min. weiterlesen.',
    'guard.exportPause': 'Ausgabepause: In kurzer Zeit wurde viel geschützter Text kopiert oder geteilt. Bitte in {n} Min. erneut versuchen.',
    'guard.blocked': 'Geschützte Inhalte sind gesperrt, weil Entwicklerwerkzeuge oder fremder Code erkannt wurden. Bitte das Programm normal neu starten.',
    'guard.unsaved': 'Geschützte Inhalte sind angehalten: Die Lesezähler lassen sich nicht speichern (Speicher voll oder Programmdaten-Ordner schreibgeschützt). Bitte Platz schaffen bzw. Schreibrechte wiederherstellen.',
    'userdata.unavailable': 'Nutzerdaten nicht verfügbar',
    'userdata.conflict': 'Während du bearbeitest, wurde dies anderswo geändert (anderes Gerät, Fenster oder Rückgängig). Nichts wurde überschrieben.',
    'userdata.conflictCurrent': 'Aktuell:',
    'userdata.conflictMine': 'Deine Fassung:',
    'userdata.keepMine': 'Meine behalten',
    'userdata.takeCurrent': 'Aktuelle übernehmen',
    'userdata.changedElsewhere': 'Inzwischen anderswo geändert (anderes Gerät, anderes Fenster oder Rückgängig). Nichts wurde überschrieben; bitte die aktuelle Fassung ansehen und erneut ändern.',
    'userdata.saveTicket': 'Die gewählte Datei ist nicht mehr zum Speichern freigegeben. Bitte die Datei noch einmal auswählen.',
    'userdata.task': 'Die Aufgabe wurde im Hintergrund unerwartet abgebrochen. Bitte noch einmal versuchen.',
    'userdata.internal': 'Ein interner Fehler hat diesen Schritt abgebrochen. Bitte noch einmal versuchen; tritt er wieder auf, hilft ein Fehlerbericht.',
    'userdata.fileExists': 'Die Datei {path} gibt es schon. Bitte beim Speichern einen anderen Namen wählen oder die Endung mit angeben.',
    'userdata.editionMatter': 'Vorwort und Titelblatt dieser Ausgabe dürfen nicht mit ausgegeben werden. Bitte ohne Vorwort speichern.',
    'userdata.unreadTooLarge': 'Die Sicherung enthält zu viele Einträge einer neueren Version, die diese Version nicht lesen kann. Nichts wurde wiederhergestellt; bitte Socinus Studio aktualisieren.',
  },
  en: {
    'guard.readPause': 'Reading pause: a lot of protected text was opened in a short time. Please continue in {n} min.',
    'guard.exportPause': 'Export pause: a lot of protected text was copied or shared in a short time. Please try again in {n} min.',
    'guard.blocked': 'Protected content is locked because developer tools or injected code were detected. Please restart the program normally.',
    'guard.unsaved': 'Protected content is paused: the reading counters cannot be saved (disk full or the app data folder is read-only). Please free up space or restore write access.',
    'userdata.unavailable': 'User data unavailable',
    'userdata.conflict': 'This was changed elsewhere while you were editing (another device, window or undo). Nothing was overwritten.',
    'userdata.conflictCurrent': 'Current:',
    'userdata.conflictMine': 'Yours:',
    'userdata.keepMine': 'Keep mine',
    'userdata.takeCurrent': 'Take the current one',
    'userdata.changedElsewhere': 'Changed elsewhere in the meantime (another device, another window or undo). Nothing was overwritten; please look at the current version and edit again.',
    'userdata.saveTicket': 'The chosen file is no longer approved for saving. Please choose the file again.',
    'userdata.task': 'The task stopped unexpectedly in the background. Please try again.',
    'userdata.internal': 'An internal error stopped this step. Please try again; if it happens again, an error report helps.',
    'userdata.fileExists': 'The file {path} already exists. Please choose another name when saving, or type the file extension as well.',
    'userdata.editionMatter': 'The preface and title page of this edition may not be exported. Please save without the preface.',
    'userdata.unreadTooLarge': 'The backup holds too many entries from a newer version that this version cannot read. Nothing was restored; please update Socinus Studio.',
  },
  pl: {
    'guard.readPause': 'Przerwa w czytaniu: w krótkim czasie otwarto bardzo dużo chronionego tekstu. Czytaj dalej za {n} min.',
    'guard.exportPause': 'Przerwa w eksporcie: w krótkim czasie skopiowano lub udostępniono dużo chronionego tekstu. Spróbuj ponownie za {n} min.',
    'guard.blocked': 'Chronione treści są zablokowane, ponieważ wykryto narzędzia deweloperskie lub obcy kod. Uruchom program ponownie w zwykły sposób.',
    'guard.unsaved': 'Chronione treści są wstrzymane: nie można zapisać liczników czytania (pełny dysk lub folder danych programu tylko do odczytu). Zwolnij miejsce lub przywróć prawo zapisu.',
    'userdata.unavailable': 'Dane użytkownika niedostępne',
    'userdata.conflict': 'Podczas edycji zmieniono to gdzie indziej (inne urządzenie, okno lub cofnięcie). Nic nie zostało nadpisane.',
    'userdata.conflictCurrent': 'Aktualnie:',
    'userdata.conflictMine': 'Twoja wersja:',
    'userdata.keepMine': 'Zachowaj moją',
    'userdata.takeCurrent': 'Weź aktualną',
    'userdata.changedElsewhere': 'W międzyczasie zmieniono gdzie indziej (inne urządzenie, inne okno lub cofnięcie). Nic nie zostało nadpisane; sprawdź aktualną wersję i zmień ponownie.',
    'userdata.saveTicket': 'Wybrany plik nie jest już zatwierdzony do zapisu. Wybierz plik ponownie.',
    'userdata.task': 'Zadanie w tle zostało nieoczekiwanie przerwane. Spróbuj ponownie.',
    'userdata.internal': 'Błąd wewnętrzny przerwał ten krok. Spróbuj ponownie; jeśli się powtórzy, pomoże raport o błędzie.',
    'userdata.fileExists': 'Plik {path} już istnieje. Przy zapisie wybierz inną nazwę albo podaj też rozszerzenie pliku.',
    'userdata.editionMatter': 'Przedmowy i strony tytułowej tego wydania nie wolno eksportować. Zapisz bez przedmowy.',
    'userdata.unreadTooLarge': 'Kopia zawiera zbyt wiele wpisów z nowszej wersji, których ta wersja nie potrafi odczytać. Niczego nie przywrócono; zaktualizuj Socinus Studio.',
  },
});

type Listener = (change: UserDataChange) => void;
const listeners = new Set<Listener>();
let subscribed = false;

/** One Tauri listener for the whole app, fanned out to all subscribers. */
function subscribe(fn: Listener): () => void {
  listeners.add(fn);
  if (!subscribed && inTauri()) {
    subscribed = true;
    void listenUserDataChanged((area, change) => {
      const c: UserDataChange = change ?? { area };
      for (const l of [...listeners]) l(c);
    }).catch(() => {
      subscribed = false;
    });
  }
  return () => {
    listeners.delete(fn);
  };
}

/**
 * Calls `fn` whenever user data in one of `areas` changes (`all` always matches). `change` carries
 * the documents a document command touched (`ids`) and whether it only edited them (`edit`).
 */
export function useUserDataChanged(areas: readonly UserDataArea[], fn: (area: UserDataArea, change: UserDataChange) => void): void {
  const ref = useRef(fn);
  ref.current = fn;
  const key = areas.join(',');
  useEffect(() => {
    const wanted = key.split(',');
    return subscribe((change) => {
      if (change.area === 'all' || wanted.includes(change.area)) ref.current(change.area, change);
    });
  }, [key]);
}

/**
 * Whether a change can concern document `id`: changes without `ids` (other areas, folders, undo,
 * sync, restore) always can; document commands only when they name it.
 */
export function changeTouches(change: UserDataChange, ...docIds: (number | null | undefined)[]): boolean {
  if (!change.ids?.length) return true;
  return docIds.some((d) => d != null && change.ids!.includes(d));
}

/** Whether the change deleted document `id` (a known delete; undo, sync and restore name no ids). */
export function changeDeletes(change: UserDataChange, id: number | null | undefined): boolean {
  return id != null && !!change.deleted?.includes(id);
}

/** Only an edit of the title, body or tags of documents: no document came, went or moved. */
export function isDocumentEdit(change: UserDataChange): boolean {
  return change.area === 'documents' && change.edit === true;
}

export interface UserDataState<T> {
  data: T | undefined;
  error: unknown;
  loading: boolean;
  reload: () => void;
}

/** `delayMs` for lists that follow edits (document lists while a note is typed). */
export const LIST_DELAY_MS = 1000;

export interface UserDataOptions {
  /**
   * Coalesces bursts of change events (autosave writes every < 1 s while typing): a change after
   * this long a quiet spell reloads at once; the following ones of a burst reload this long after
   * the last of them, at the latest three times as long after the first.
   */
  delayMs?: number;
  /** While false (hidden dock tab), changes only mark the data stale; it reloads when shown again. */
  visible?: boolean;
  /** Changes this returns true for cannot affect the data and are ignored. */
  ignore?: (change: UserDataChange) => boolean;
}

/** Loads data with `load` (again when `deps` change or the given areas change). */
/**
 * Calls `reload` after user-data changes in `areas`: bursts are coalesced (`delayMs`: a change
 * after a quiet spell reloads at once, the rest of a burst once after it), and while `visible` is
 * false a change only marks the data stale, reloaded once when shown again. Returns `markFresh`,
 * which clears that mark (call it when loading anyway).
 */
export function useChangeReload(areas: readonly UserDataArea[], reload: () => void, options: UserDataOptions = {}): () => void {
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  const visible = options.visible ?? true;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  /** A change came while hidden: reload when shown. */
  const stale = useRef(false);
  const delay = options.delayMs ?? 0;
  // the autosave timer doubles as the coalescing timer (debounce with a maximum wait)
  const coalesce = useMemo(() => {
    if (delay <= 0) return null;
    const fire = () => {
      if (visibleRef.current) reloadRef.current();
      else stale.current = true;
    };
    return createAutosave(fire, undefined, delay, delay * 3);
  }, [delay]);
  useEffect(() => () => coalesce?.cancel(), [coalesce]);
  const lastChange = useRef(-Infinity);
  const ignoreRef = useRef(options.ignore);
  ignoreRef.current = options.ignore;
  useUserDataChanged(areas, (_area, change) => {
    if (ignoreRef.current?.(change)) return;
    const now = Date.now();
    const quiet = now - lastChange.current >= delay;
    lastChange.current = now;
    if (!visibleRef.current) stale.current = true;
    else if (coalesce && (!quiet || coalesce.pending())) coalesce.touch();
    else reloadRef.current();
  });
  useEffect(() => {
    if (visible && stale.current) {
      stale.current = false;
      reloadRef.current();
    }
  }, [visible]);
  return useCallback(() => {
    stale.current = false;
  }, []);
}

export function useUserData<T>(load: () => Promise<T>, areas: readonly UserDataArea[], deps: DependencyList, options: UserDataOptions = {}): UserDataState<T> {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;

  const reload = useCallback(() => setTick((n) => n + 1), []);
  const markFresh = useChangeReload(areas, reload, options);

  useEffect(() => {
    let alive = true;
    markFresh();
    setLoading(true);
    loadRef
      .current()
      .then((d) => {
        if (!alive) return;
        setData(d);
        setError(null);
      })
      .catch((e: unknown) => {
        if (alive) setError(e);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- caller-supplied deps (as in useEffect); `markFresh` is stable, `load` is read from a ref
  }, [tick, ...deps]);

  return { data, error, loading, reload };
}

/**
 * `user.db` was held by another process (the MCP server writing for the AI) longer than the
 * connection waits: nothing was written, and the same save can simply be tried again.
 */
export function isBusyError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /database is (locked|busy)/i.test(message);
}

/** Localized text for an error; guard pauses get their own wording. */
export function errorText(error: unknown, t: (key: string, vars?: Record<string, string | number>) => string): string {
  const g = parseGuardError(error);
  if (g?.kind === 'readPause') return t('guard.readPause', { n: g.minutes });
  if (g?.kind === 'exportPause') return t('guard.exportPause', { n: g.minutes });
  if (g?.kind === 'blocked') return t('guard.blocked');
  if (g?.kind === 'unsaved') return t('guard.unsaved');
  if (String(error) === 'changed elsewhere') return t('userdata.changedElsewhere');
  // Save tickets expire or are used once (`commands::approved`): the file has to be chosen again.
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes('[save-ticket]')) return t('userdata.saveTicket');
  // An extension the save dialog dropped was added, and a file of that name exists already: never
  // replaced, because the dialog confirmed overwriting only the name without the extension.
  const exists = /\[file-exists\]\s*(.*)$/.exec(message);
  if (exists) return t('userdata.fileExists', { path: exists[1]?.trim() || '' });
  // The front matter of a protected edition was asked for in an edition export (`guard::check_edition_matter`).
  if (message.includes('[edition-matter-protected]')) return t('userdata.editionMatter');
  // A backup from a newer version whose unreadable entries exceed what is kept (`user::unread`).
  if (message.includes('[backup-unread-too-large]')) return t('userdata.unreadTooLarge');
  // A background task of an async command failed to finish (`commands::blocking`).
  if (message.includes('[task]')) return t('userdata.task');
  // A command panicked and was answered instead of hanging (`commands::dispatch`).
  if (message.includes('[internal]')) return t('userdata.internal');
  return String(error);
}

/** `errorText` in the current UI language, for code outside components (stores, actions, effects). */
export function errorTextNow(error: unknown): string {
  return errorText(error, (key, vars) => translate(useSettings.getState().uiLang, key, vars));
}

/** Bible anchor for a passage of a link group (whole chapter if no verse). */
export function passageAnchor(p: Passage, version?: string | null): Anchor {
  const base = p.book * 1_000_000 + p.chapter * 1_000;
  // Whole chapter = verse 0 … 999, as `formatReference` expects.
  const from = p.verse != null ? base + p.verse : base;
  const to = p.verse != null ? base + (p.verseTo ?? p.verse) : base + 999;
  return { type: 'bible', version: version ?? null, canonFrom: from, canonTo: to };
}

/** Passage of a link group for a Bible anchor (books 1–86, the deuterocanonical 67–86 included). */
export function anchorPassage(a: Extract<Anchor, { type: 'bible' }>): Passage {
  const from = fromCanonIdExtended(a.canonFrom);
  const to = fromCanonIdExtended(a.canonTo);
  const sameChapter = from.book === to.book && from.chapter === to.chapter;
  return {
    book: from.book,
    chapter: from.chapter,
    verse: from.verse > 0 ? from.verse : undefined,
    verseTo: sameChapter && to.verse !== from.verse && to.verse < 999 ? to.verse : undefined,
  };
}

const CHAPTER_END = 999;

/**
 * Short reference of a canon range. `formatReference` knows the books 1–66 only (it throws for
 * others), so the deuterocanonical books 67–86 are formatted here with their own abbreviations
 * ("Sir 3,5", "Sir 3:5"); an id outside 1–86 shows as the plain number.
 */
export function refOf(canonFrom: number, canonTo: number, lang: UiLang): string {
  const fromBook = Math.floor(canonFrom / 1_000_000);
  const toBook = Math.floor(canonTo / 1_000_000);
  if (!extendedBookOf(fromBook) && !extendedBookOf(toBook)) {
    try {
      return formatReference(canonFrom, canonTo, lang, 'short');
    } catch {
      return String(canonFrom);
    }
  }
  try {
    const from = fromCanonIdExtended(canonFrom);
    const to = fromCanonIdExtended(canonTo);
    const sep = lang === 'en' ? ':' : ',';
    const abbr = (book: number) => {
      const ext = extendedBookOf(book);
      return ext ? (lang === 'de' ? ext.abbrDe : ext.abbrEn) : (bookAbbr(book, lang) ?? String(book));
    };
    const at = (chapter: number, verse: number) => (verse === 0 ? `${chapter}` : `${chapter}${sep}${verse}`);
    const left = `${abbr(from.book)} ${at(from.chapter, from.verse)}`;
    const end = to.verse >= CHAPTER_END ? `${to.chapter}` : at(to.chapter, to.verse);
    if (from.book !== to.book) return `${left}-${abbr(to.book)} ${end}`;
    if (from.chapter === to.chapter) {
      if (from.verse === 0 && to.verse >= CHAPTER_END) return `${abbr(from.book)} ${from.chapter}`;
      return from.verse === to.verse ? left : `${left}-${to.verse}`;
    }
    return `${left}-${end}`;
  } catch {
    return String(canonFrom);
  }
}

/** Short label of an anchor ("Joh 3,16" or "work · § block"). */
export function anchorLabel(a: Anchor, lang: UiLang): string {
  if (a.type === 'work') return `${a.workSlug} (${a.lang})`;
  const ref = refOf(a.canonFrom, a.canonTo, lang);
  return a.version ? `${ref} ${a.version}` : ref;
}
