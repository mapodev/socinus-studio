/**
 * The Downloads watch of the audiobooks as a window sees it (plan 1.0.0 AB5, owner decision Q7).
 * Rust watches the folder (`src-tauri/src/audiobooks/watch.rs`, off until turned on) and tells one
 * workspace window when an audiobook appeared there; this module asks "New audiobook found –
 * import?" and hands the files to the import only on that click. A window that is in the background
 * asks as soon as it gets the focus again, so the question is not missed.
 *
 * Also here: the watch's setting for the panel's settings popover, and the one-time offer after the
 * first import.
 */
import { useEffect, useState } from 'react';
import { addTexts, plural, translate } from '../i18n';
import { useSettings } from '../store';
import { useUi } from '../ui';
import { AUDIOBOOK_FOUND, audiobookShopApi, inTauri, listenHere, type AudiobookFound, type AudiobookWatchState } from '../../ipc/api';
import { requestAudioImport } from './imports';
import { audioErrorText } from './store';

addTexts({
  de: {
    'audio.watch.found': 'Neues Hörbuch gefunden – „{title}“ importieren?',
    'audio.watch.foundMany.one': '{n} neue Hörbuchdatei gefunden – importieren?',
    'audio.watch.foundMany.few': '{n} neue Hörbuchdateien gefunden – importieren?',
    'audio.watch.foundMany.many': '{n} neue Hörbuchdateien gefunden – importieren?',
    'audio.watch.foundMany.other': '{n} neue Hörbuchdateien gefunden – importieren?',
    'audio.watch.import': 'Importieren',
    'audio.watch.offer': 'Den Downloads-Ordner auf neue Hörbücher beobachten? Studio fragt vor jedem Import.',
    'audio.watch.turnOn': 'Einschalten',
    'audio.watch.on': 'Studio beobachtet jetzt den Downloads-Ordner.',
    'audiobooks.set.watch': 'Downloads-Ordner',
    'audiobooks.set.watchLabel': 'Auf neue Hörbücher achten',
    'audiobooks.set.watchHint': 'Neue M4B-Dateien und die MP3-ZIPs des Shops werden gemeldet. Studio liest nur ihre Tags und fragt vor dem Import.',
    'audiobooks.set.watchOn': 'Beobachtet',
    'audiobooks.set.watchSandbox': 'In der App-Store-Ausgabe nicht verfügbar: Sie darf den Downloads-Ordner nicht lesen. Hörbücher kommen per Import oder Ziehen ins Fenster.',
    'audiobooks.set.watchNone': 'Der Downloads-Ordner lässt sich auf diesem Rechner nicht lesen.',
  },
  en: {
    'audio.watch.found': 'New audiobook found – import “{title}”?',
    'audio.watch.foundMany.one': '{n} new audiobook file found – import?',
    'audio.watch.foundMany.few': '{n} new audiobook files found – import?',
    'audio.watch.foundMany.many': '{n} new audiobook files found – import?',
    'audio.watch.foundMany.other': '{n} new audiobook files found – import?',
    'audio.watch.import': 'Import',
    'audio.watch.offer': 'Watch the Downloads folder for new audiobooks? Studio asks before every import.',
    'audio.watch.turnOn': 'Turn on',
    'audio.watch.on': 'Studio now watches the Downloads folder.',
    'audiobooks.set.watch': 'Downloads folder',
    'audiobooks.set.watchLabel': 'Watch for new audiobooks',
    'audiobooks.set.watchHint': 'New M4B files and the shop’s MP3 ZIPs are reported. Studio reads only their tags and asks before importing.',
    'audiobooks.set.watchOn': 'Watching',
    'audiobooks.set.watchSandbox': 'Not available in the App Store edition: it may not read the Downloads folder. Import audiobooks or drag them onto the window.',
    'audiobooks.set.watchNone': 'The Downloads folder cannot be read on this computer.',
  },
  pl: {
    'audio.watch.found': 'Znaleziono nowy audiobook – zaimportować „{title}”?',
    'audio.watch.foundMany.one': 'Znaleziono {n} nowy plik audiobooka – zaimportować?',
    'audio.watch.foundMany.few': 'Znaleziono {n} nowe pliki audiobooków – zaimportować?',
    'audio.watch.foundMany.many': 'Znaleziono {n} nowych plików audiobooków – zaimportować?',
    'audio.watch.foundMany.other': 'Znaleziono {n} nowego pliku audiobooków – zaimportować?',
    'audio.watch.import': 'Importuj',
    'audio.watch.offer': 'Obserwować folder Pobrane w poszukiwaniu nowych audiobooków? Studio zapyta przed każdym importem.',
    'audio.watch.turnOn': 'Włącz',
    'audio.watch.on': 'Studio obserwuje teraz folder Pobrane.',
    'audiobooks.set.watch': 'Folder Pobrane',
    'audiobooks.set.watchLabel': 'Wypatruj nowych audiobooków',
    'audiobooks.set.watchHint': 'Zgłaszane są nowe pliki M4B i archiwa ZIP z plikami MP3 ze sklepu. Studio czyta tylko ich tagi i pyta przed importem.',
    'audiobooks.set.watchOn': 'Obserwowany',
    'audiobooks.set.watchSandbox': 'Niedostępne w edycji z App Store: nie może ona czytać folderu Pobrane. Audiobooki importuj lub przeciągnij na okno.',
    'audiobooks.set.watchNone': 'Folderu Pobrane nie da się odczytać na tym komputerze.',
  },
});

const tr = (key: string, vars?: Record<string, string | number>) => translate(useSettings.getState().uiLang, key, vars);

/** The question for what the watch found: one book by its title, several files by their number. */
export function foundText(found: readonly AudiobookFound[]): string {
  const books = new Set(found.map((f) => f.catalogId ?? f.title ?? f.path));
  const [first] = found;
  if (books.size === 1 && first) return tr('audio.watch.found', { title: first.title ?? first.name });
  return tr(plural('audio.watch.foundMany', found.length, useSettings.getState().uiLang), { n: found.length });
}

let waiting: AudiobookFound[] = [];
let armed = false;

function ask(): void {
  armed = false;
  const found = waiting;
  waiting = [];
  if (found.length === 0) return;
  const paths = found.map((f) => f.path);
  useUi.getState().showNotice({ text: foundText(found), action: { label: tr('audio.watch.import'), run: () => requestAudioImport(paths, { open: true }) } });
}

/** Asks about found audiobooks now, or when the window gets the focus back (one question for all). */
export function announceFound(found: readonly AudiobookFound[]): void {
  for (const f of found) if (!waiting.some((w) => w.path === f.path)) waiting.push(f);
  if (typeof document === 'undefined' || document.hasFocus()) ask();
  else if (!armed) {
    armed = true;
    window.addEventListener('focus', ask, { once: true });
  }
}

async function drain(): Promise<void> {
  announceFound(await audiobookShopApi.takeFound());
}

/** Takes what the watch found for this window: waiting now and every later find. */
export function startDownloadsWatch(): () => void {
  if (!inTauri()) return () => undefined;
  let off: (() => void) | null = null;
  let stopped = false;
  void drain().catch(() => undefined);
  void listenHere(AUDIOBOOK_FOUND, () => void drain().catch(() => undefined)).then((f) => {
    if (stopped) f();
    else off = f;
  });
  return () => {
    stopped = true;
    off?.();
  };
}

/** Turns the watch on or off; failures become a notice. Returns the new state. */
export async function setDownloadsWatch(enabled: boolean): Promise<AudiobookWatchState | null> {
  try {
    return await audiobookShopApi.setWatch(enabled);
  } catch (e) {
    useUi.getState().showNotice({ text: audioErrorText(e), error: true });
    return null;
  }
}

/** After the first import: offers the watch once (Rust remembers that it asked). */
export async function offerWatchOnce(): Promise<void> {
  if (!inTauri()) return;
  try {
    if (!(await audiobookShopApi.offerWatch())) return;
  } catch {
    return;
  }
  useUi.getState().showNotice({
    text: tr('audio.watch.offer'),
    action: {
      label: tr('audio.watch.turnOn'),
      run: () =>
        void setDownloadsWatch(true).then((s) => {
          if (s?.enabled) useUi.getState().showNotice({ text: tr('audio.watch.on') });
        }),
    },
  });
}

/** The watch's state for the settings (`null` until read, or outside the app). */
export function useDownloadsWatch(): [AudiobookWatchState | null, (enabled: boolean) => void] {
  const [state, setState] = useState<AudiobookWatchState | null>(null);
  useEffect(() => {
    if (!inTauri()) return;
    let alive = true;
    audiobookShopApi
      .watchState()
      .then((s) => alive && setState(s))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  const set = (enabled: boolean) => {
    setState((s) => (s ? { ...s, enabled } : s));
    void setDownloadsWatch(enabled).then((s) => {
      if (s) setState(s);
      else void audiobookShopApi.watchState().then(setState, () => undefined);
    });
  };
  return [state, set];
}
