/**
 * Scene collections and the media library (1.0.0 package C, docs/livestream/SHOWS.md). Runs the
 * show persistence of the window (`persist.ts`: load the last show, autosave), lists, switches,
 * creates, duplicates, renames and deletes saved shows, and imports media through the system
 * file dialog Rust opens. The window only ever sees media ids; pictures come through
 * `liveMediaUrl` (the `livemedia:` protocol of this window).
 */
import { FileAudio, Film, Image as ImageIcon, Palette, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { confirmPart, confirmStep } from '../../app/confirm';
import { addTexts, plural, useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { listenUserDataChanged, liveApi, liveMediaUrl, type LiveMediaImport, type LiveMediaItem, type LiveShowMeta } from '../../ipc/api';
import { liveErrorText } from '../errors';
import { loadMedia, startShowPersistence, type ShowPersistence } from '../persist';
import { listenerSet, useLive, useLiveStore, useSpeech } from '../store';
import { NewShowDialog } from './NewShowDialog';
import './LibraryPanel.css';

addTexts({
  de: {
    'live.library.shows': 'Szenensammlung',
    'live.library.showSelect': 'Gespeicherte Szenensammlungen',
    'live.library.name': 'Name',
    'live.library.unnamed': 'Ohne Namen',
    'live.library.newer': '{name} (neuere Version, nur lesbar)',
    'live.library.new': 'Neu …',
    'live.library.export': 'Exportieren …',
    'live.library.exported': 'Als Datei gespeichert.',
    'live.library.duplicate': 'Duplizieren',
    'live.library.delete': 'Löschen',
    'live.library.newName': 'Szenensammlung {n}',
    'live.library.copyName': '{name} (Kopie)',
    'live.library.deleteConfirm': 'Szenensammlung {name} löschen? Das lässt sich nicht rückgängig machen.',
    'live.library.loseConfirm': 'Die letzten Änderungen an der Szenensammlung {name} ließen sich nicht speichern. Trotzdem wechseln und diese Änderungen verlieren?',
    'live.library.lose': 'Wechseln',
    'live.library.offAir': 'Wechseln, Anlegen und Löschen sind während einer Sendung gesperrt.',
    'live.library.newerShow': 'Die zuletzt geöffnete Szenensammlung {name} stammt aus einer neueren Version von Socinus Studio. Sie bleibt unverändert; eine neue wurde angelegt.',
    'live.library.failed': 'Szenensammlung: {message}',
    'live.library.media': 'Medien',
    'live.library.import': 'Medien importieren …',
    'live.library.importing': 'Wird importiert …',
    'live.library.imported': 'Übernommen: {added}. Schon in der Bibliothek: {existing}.',
    'live.library.fail.unsupported': '{name}: Dieses Format wird nicht unterstützt (Bilder: PNG, JPEG, GIF, WebP; Videos: MP4, MOV, WebM; Ton: M4A, MP3, AAC, WAV, Ogg, FLAC).',
    'live.library.fail.tooLarge': '{name}: Die Datei ist zu groß (höchstens {limit}).',
    'live.library.fail.libraryFull': '{name}: Die Medienbibliothek ist voll (höchstens {limit} insgesamt).',
    'live.library.fail.tooMany': '{name}: Die Medienbibliothek ist voll (höchstens {limit} Dateien).',
    'live.library.fail.unreadable': '{name}: Die Datei konnte nicht gelesen werden.',
    'live.library.fail.damaged': '{name}: Die Datei ist beschädigt oder unvollständig (zum Beispiel abgebrochen heruntergeladen) und wurde nicht übernommen.',
    'live.library.empty': 'Noch keine Medien. Importierte Bilder, Videos und Tondateien stehen allen Szenen zur Verfügung.',
    'live.library.files.one': '{count} Datei',
    'live.library.files.few': '{count} Dateien',
    'live.library.files.many': '{count} Dateien',
    'live.library.files.other': '{count} Dateien',
    'live.library.total': '{files} · {size} von {max}',
    'live.library.mediaDelete': '{name} löschen',
    'live.library.mediaDeleteConfirm': '{name} aus der Medienbibliothek löschen?',
    'live.library.mediaInUse': '{name} wird in diesen Szenensammlungen verwendet: {shows}. Trotzdem löschen? Die Quellen zeigen dann nichts mehr an.',
    'live.library.kind.image': 'Bild',
    'live.library.kind.video': 'Videodatei',
    'live.library.kind.audio': 'Ton',
  },
  en: {
    'live.library.shows': 'Scene collection',
    'live.library.showSelect': 'Saved scene collections',
    'live.library.name': 'Name',
    'live.library.unnamed': 'Untitled',
    'live.library.newer': '{name} (newer version, read-only)',
    'live.library.new': 'New …',
    'live.library.export': 'Export …',
    'live.library.exported': 'Saved as a file.',
    'live.library.duplicate': 'Duplicate',
    'live.library.delete': 'Delete',
    'live.library.newName': 'Scene collection {n}',
    'live.library.copyName': '{name} (copy)',
    'live.library.deleteConfirm': 'Delete the scene collection {name}? This cannot be undone.',
    'live.library.loseConfirm': 'The latest changes to the scene collection {name} could not be saved. Switch anyway and lose these changes?',
    'live.library.lose': 'Switch',
    'live.library.offAir': 'Switching, creating and deleting are locked while on air.',
    'live.library.newerShow': 'The scene collection opened last, {name}, was saved by a newer version of Socinus Studio. It stays unchanged; a new one was created.',
    'live.library.failed': 'Scene collection: {message}',
    'live.library.media': 'Media',
    'live.library.import': 'Import media …',
    'live.library.importing': 'Importing …',
    'live.library.imported': 'Added: {added}. Already in the library: {existing}.',
    'live.library.fail.unsupported': '{name}: this format is not supported (pictures: PNG, JPEG, GIF, WebP; videos: MP4, MOV, WebM; audio: M4A, MP3, AAC, WAV, Ogg, FLAC).',
    'live.library.fail.tooLarge': '{name}: the file is too large (at most {limit}).',
    'live.library.fail.libraryFull': '{name}: the media library is full (at most {limit} in total).',
    'live.library.fail.tooMany': '{name}: the media library is full (at most {limit} files).',
    'live.library.fail.unreadable': '{name}: the file could not be read.',
    'live.library.fail.damaged': '{name}: the file is damaged or incomplete (a download cut short, for example) and was not added.',
    'live.library.empty': 'No media yet. Imported pictures, videos and audio files are available to every scene.',
    'live.library.files.one': '{count} file',
    'live.library.files.few': '{count} files',
    'live.library.files.many': '{count} files',
    'live.library.files.other': '{count} files',
    'live.library.total': '{files} · {size} of {max}',
    'live.library.mediaDelete': 'Delete {name}',
    'live.library.mediaDeleteConfirm': 'Delete {name} from the media library?',
    'live.library.mediaInUse': '{name} is used in these scene collections: {shows}. Delete it anyway? Their sources will then show nothing.',
    'live.library.kind.image': 'Picture',
    'live.library.kind.video': 'Video',
    'live.library.kind.audio': 'Audio',
  },
  pl: {
    'live.library.shows': 'Kolekcja scen',
    'live.library.showSelect': 'Zapisane kolekcje scen',
    'live.library.name': 'Nazwa',
    'live.library.unnamed': 'Bez nazwy',
    'live.library.newer': '{name} (nowsza wersja, tylko do odczytu)',
    'live.library.new': 'Nowa …',
    'live.library.export': 'Eksportuj …',
    'live.library.exported': 'Zapisano jako plik.',
    'live.library.duplicate': 'Duplikuj',
    'live.library.delete': 'Usuń',
    'live.library.newName': 'Kolekcja scen {n}',
    'live.library.copyName': '{name} (kopia)',
    'live.library.deleteConfirm': 'Usunąć kolekcję scen {name}? Tego nie można cofnąć.',
    'live.library.loseConfirm': 'Ostatnich zmian w kolekcji scen {name} nie udało się zapisać. Mimo to przełączyć i utracić te zmiany?',
    'live.library.lose': 'Przełącz',
    'live.library.offAir': 'Podczas transmisji nie można przełączać, tworzyć ani usuwać kolekcji.',
    'live.library.newerShow': 'Ostatnio otwarta kolekcja scen {name} została zapisana w nowszej wersji Socinus Studio. Pozostaje bez zmian; utworzono nową.',
    'live.library.failed': 'Kolekcja scen: {message}',
    'live.library.media': 'Pliki multimedialne',
    'live.library.import': 'Importuj media …',
    'live.library.importing': 'Importowanie …',
    'live.library.imported': 'Dodano: {added}. Już w bibliotece: {existing}.',
    'live.library.fail.unsupported': '{name}: ten format nie jest obsługiwany (obrazy: PNG, JPEG, GIF, WebP; wideo: MP4, MOV, WebM; dźwięk: M4A, MP3, AAC, WAV, Ogg, FLAC).',
    'live.library.fail.tooLarge': '{name}: plik jest za duży (maksymalnie {limit}).',
    'live.library.fail.libraryFull': '{name}: biblioteka mediów jest pełna (łącznie maksymalnie {limit}).',
    'live.library.fail.tooMany': '{name}: biblioteka mediów jest pełna (maksymalnie {limit} plików).',
    'live.library.fail.unreadable': '{name}: nie udało się odczytać pliku.',
    'live.library.fail.damaged': '{name}: plik jest uszkodzony lub niekompletny (na przykład przerwane pobieranie) i nie został dodany.',
    'live.library.empty': 'Brak mediów. Zaimportowane obrazy, filmy i pliki dźwiękowe są dostępne we wszystkich scenach.',
    'live.library.files.one': '{count} plik',
    'live.library.files.few': '{count} pliki',
    'live.library.files.many': '{count} plików',
    'live.library.files.other': '{count} pliku',
    'live.library.total': '{files} · {size} z {max}',
    'live.library.mediaDelete': 'Usuń {name}',
    'live.library.mediaDeleteConfirm': 'Usunąć {name} z biblioteki mediów?',
    'live.library.mediaInUse': '{name} jest używany w tych kolekcjach scen: {shows}. Mimo to usunąć? Ich źródła nie będą wtedy nic pokazywać.',
    'live.library.kind.image': 'Obraz',
    'live.library.kind.video': 'Wideo',
    'live.library.kind.audio': 'Dźwięk',
  },
});

/** "340 MB" in the UI language's number format. */
export function formatBytes(bytes: number, lang: string): string {
  const units: [number, string][] = [
    [1024 ** 3, 'GB'],
    [1024 ** 2, 'MB'],
    [1024, 'KB'],
  ];
  const [size, unit] = units.find(([s]) => bytes >= s) ?? [1, 'B'];
  return `${new Intl.NumberFormat(lang, { maximumFractionDigits: size === 1 ? 0 : 1 }).format(bytes / size)} ${unit}`;
}

/** "1:05" or "1:02:03". */
export function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  const two = (n: number) => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600);
  return h > 0 ? `${h}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
}

export function LibraryPanel() {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const store = useLiveStore();
  const speech = useSpeech();
  const showFile = useLive((s) => s.showFile);
  const media = useLive((s) => s.media);
  const offAir = useLive((s) => s.phase === 'off');
  const [persistence, setPersistence] = useState<ShowPersistence | null>(null);
  const [shows, setShows] = useState<LiveShowMeta[]>([]);
  /** Problems and results, already translated (shown under the section they belong to). */
  const [showNote, setShowNote] = useState<string | null>(null);
  const [mediaNotes, setMediaNotes] = useState<string[]>([]);
  const [importing, setImporting] = useState(false);
  const [nameInput, setNameInput] = useState('');
  const [creating, setCreating] = useState(false);

  useEffect(() => setNameInput(showFile?.name ?? ''), [showFile]);

  // One persistence per studio store: loads the last show, then autosaves every change.
  useEffect(() => {
    const sp = () => speech.current;
    const refresh = () => liveApi.showList().then(setShows, () => undefined);
    const p = startShowPersistence(store, {
      failed: (e) => setShowNote(sp().t('live.library.failed', { message: liveErrorText(e, sp().t) })),
      newerShow: (meta) => setShowNote(sp().t('live.library.newerShow', { name: meta.name || sp().t('live.library.unnamed') })),
      saved: () => setShowNote(null),
      loseChanges: () => {
        const { t } = sp();
        const name = confirmPart(store.getState().showFile?.name || t('live.library.unnamed'));
        return confirmStep(t('live.library.loseConfirm', { name }), t('live.library.lose'));
      },
    });
    setPersistence(p);
    void p.ready.then(refresh);
    // A restored complete backup may have brought shows: every restore ends with this event.
    const listeners = listenerSet();
    listenUserDataChanged((area) => void (area === 'all' && refresh())).then(listeners.keep, () => undefined);
    loadMedia(store).catch((e: unknown) => setMediaNotes([liveErrorText(e, sp().t)]));
    return () => {
      listeners.dispose();
      p.dispose();
      setPersistence(null);
    };
  }, [store, speech]);

  const run = async (action: (p: ShowPersistence) => Promise<void>) => {
    if (!persistence) return;
    await action(persistence);
    setShows(await liveApi.showList().catch(() => shows));
  };

  const label = (m: Pick<LiveShowMeta, 'name' | 'readOnly'>) => {
    const name = m.name || t('live.library.unnamed');
    return m.readOnly ? t('live.library.newer', { name }) : name;
  };

  const removeShow = async () => {
    if (!showFile) return;
    if (!(await confirmStep(t('live.library.deleteConfirm', { name: confirmPart(label({ name: showFile.name, readOnly: false })) }), t('live.library.delete')))) return;
    await run((p) => p.remove(showFile.id));
  };

  const exportShow = async () => {
    if (!showFile) return;
    try {
      if (await liveApi.showExport(showFile.name || t('live.library.unnamed'), store.getState().show)) setShowNote(t('live.library.exported'));
    } catch (e) {
      setShowNote(t('live.library.failed', { message: liveErrorText(e, t) }));
    }
  };

  const commitName = () => {
    if (showFile && nameInput.trim() !== showFile.name) void run((p) => p.rename(nameInput));
  };

  const importMedia = async () => {
    setImporting(true);
    setMediaNotes([]);
    try {
      const r: LiveMediaImport = await liveApi.mediaImport(null);
      const notes = r.failed.map((f) => {
        const limit = f.limit === null ? '' : f.reason === 'tooMany' ? String(f.limit) : formatBytes(f.limit, uiLang);
        return t(`live.library.fail.${f.reason}`, { name: f.name, limit });
      });
      if (r.added.length + r.existing.length > 0) notes.unshift(t('live.library.imported', { added: r.added.length, existing: r.existing.length }));
      setMediaNotes(notes);
      await loadMedia(store);
    } catch (e) {
      setMediaNotes([liveErrorText(e, t)]);
    } finally {
      setImporting(false);
    }
  };

  const deleteMedia = async (item: LiveMediaItem) => {
    const name = confirmPart(item.name || item.id.slice(0, 12));
    if (!(await confirmStep(t('live.library.mediaDeleteConfirm', { name }), t('live.library.delete')))) return;
    try {
      // The current show counts too: write its pending changes first.
      await persistence?.flush();
      const r = await liveApi.mediaDelete(item.id);
      if (!r.deleted && r.usedBy.length > 0) {
        const names = r.usedBy.map((s) => confirmPart(s.name || t('live.library.unnamed'))).join(', ');
        if (!(await confirmStep(t('live.library.mediaInUse', { name, shows: names }), t('live.library.delete')))) return;
        await liveApi.mediaDelete(item.id, true);
      }
      setMediaNotes([]);
      await loadMedia(store);
    } catch (e) {
      setMediaNotes([liveErrorText(e, t)]);
    }
  };

  const ready = persistence !== null && showFile !== null;
  const items = media?.items ?? [];
  return (
    <>
      <section className="live-section">
        <h2>{t('live.library.shows')}</h2>
        <label className="live-field">
          <span>{t('live.library.showSelect')}</span>
          <select value={showFile?.id ?? ''} disabled={!ready || !offAir} onChange={(e) => void run((p) => p.open(e.target.value))}>
            {shows.map((m) => (
              <option key={m.id} value={m.id} disabled={m.readOnly}>
                {label(m)}
              </option>
            ))}
          </select>
        </label>
        <label className="live-field">
          <span>{t('live.library.name')}</span>
          <input
            value={nameInput}
            disabled={!ready}
            maxLength={80}
            placeholder={t('live.library.unnamed')}
            onChange={(e) => setNameInput(e.target.value)}
            onBlur={commitName}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitName();
            }}
          />
        </label>
        <div className="live-row">
          <button type="button" disabled={!ready || !offAir} aria-haspopup="dialog" onClick={() => setCreating(true)}>
            {t('live.library.new')}
          </button>
          <button type="button" disabled={!ready || !offAir} onClick={() => void run((p) => p.duplicate(t('live.library.copyName', { name: label({ name: showFile?.name ?? '', readOnly: false }) })))}>
            {t('live.library.duplicate')}
          </button>
          <button type="button" disabled={!ready || !offAir} onClick={() => void removeShow()}>
            {t('live.library.delete')}
          </button>
          <button type="button" disabled={!ready} onClick={() => void exportShow()}>
            {t('live.library.export')}
          </button>
        </div>
        {creating && offAir ? (
          <NewShowDialog defaultName={t('live.library.newName', { n: shows.length + 1 })} onCreate={(name, show) => run((p) => p.create(name, show))} onClose={() => setCreating(false)} />
        ) : null}
        {!offAir && <p className="live-note">{t('live.library.offAir')}</p>}
        {showNote && (
          <p className="live-note live-warn" role="alert">
            {showNote}
          </p>
        )}
      </section>
      <section className="live-section">
        <h2>{t('live.library.media')}</h2>
        <div className="live-row">
          <button type="button" disabled={importing} onClick={() => void importMedia()}>
            {importing ? t('live.library.importing') : t('live.library.import')}
          </button>
        </div>
        {mediaNotes.length > 0 && (
          <div role="status" className="live-library-notes">
            {mediaNotes.map((n, i) => (
              <p key={i} className="live-note">
                {n}
              </p>
            ))}
          </div>
        )}
        {media && items.length === 0 && <p className="live-note">{t('live.library.empty')}</p>}
        {items.length > 0 && (
          <ul className="live-library-list">
            {items.map((item) => (
              <MediaRow key={item.id} item={item} lang={uiLang} onDelete={() => void deleteMedia(item)} />
            ))}
          </ul>
        )}
        {media && items.length > 0 && (
          <p className="live-note">
            {t('live.library.total', {
              files: t(plural('live.library.files', items.length, uiLang), { count: items.length }),
              size: formatBytes(media.totalBytes, uiLang),
              max: formatBytes(media.maxBytes, uiLang),
            })}
          </p>
        )}
      </section>
    </>
  );
}

function MediaRow({ item, lang, onDelete }: { item: LiveMediaItem; lang: string; onDelete: () => void }) {
  const t = useT();
  const Icon = item.kind === 'video' ? Film : item.kind === 'audio' ? FileAudio : item.kind === 'lut' ? Palette : ImageIcon;
  const details = [
    t(`live.library.kind.${item.kind}`),
    item.format.toUpperCase(),
    item.width && item.height ? `${item.width}×${item.height}` : null,
    item.durationMs !== null ? formatDuration(item.durationMs) : null,
    formatBytes(item.bytes, lang),
  ].filter(Boolean);
  const name = item.name || item.id.slice(0, 12);
  return (
    <li className="live-library-item">
      {item.thumb ? (
        <img className="live-library-thumb" src={liveMediaUrl(item.id, true)} alt="" loading="lazy" draggable={false} />
      ) : (
        <span className="live-library-thumb live-library-icon" aria-hidden="true">
          <Icon size={18} />
        </span>
      )}
      <span className="live-library-text">
        <span className="live-library-name" title={name}>
          {name}
        </span>
        <span className="live-library-meta">{details.join(' · ')}</span>
      </span>
      <button type="button" className="live-library-delete" aria-label={t('live.library.mediaDelete', { name })} title={t('live.library.mediaDelete', { name })} onClick={onDelete}>
        <Trash2 size={14} aria-hidden="true" />
      </button>
    </li>
  );
}
