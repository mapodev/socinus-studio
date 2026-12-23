/**
 * Explains `[live] …` errors of the Rust side (`src-tauri/src/live/mod.rs` `LiveError`) in the UI
 * language. The text after the category is technical detail (server answer, OS error); it is kept
 * in brackets so a failed connection can still be diagnosed. Stream keys never reach it: the Rust
 * side redacts them before an error leaves the session.
 */
import { addTexts } from '../app/i18n';
import { errorText } from '../app/userData';

addTexts({
  de: {
    'live.err.connection': 'Keine Verbindung zum Streaming-Server.',
    'live.err.tls': 'Die verschlüsselte Verbindung zum Streaming-Server ist fehlgeschlagen.',
    'live.err.refused': 'Der Streaming-Server hat die Sendung abgelehnt (Streamschlüssel prüfen).',
    'live.err.keyInUse': 'Der Streamschlüssel ist noch von einer früheren Sendung belegt; es wird weiter versucht, bis der Server ihn freigibt.',
    'live.err.timeout': 'Der Streaming-Server antwortet nicht.',
    'live.err.closed': 'Der Streaming-Server hat die Verbindung beendet.',
    'live.err.settings': 'Die Live-Einstellungen sind ungültig.',
    'live.err.serverUrl': 'Die Server-Adresse ist ungültig. Erwartet wird rtmps:// oder rtmp://, der Server und die Anwendung, z. B. rtmps://a.rtmps.youtube.com/live2; der Streamschlüssel gehört in das Schlüsselfeld.',
    'live.err.alreadyLive': 'Eine Sendung läuft bereits oder startet gerade.',
    'live.err.cancelled': 'Der Start wurde abgebrochen.',
    'live.err.keychain': 'Der Schlüsselbund ist nicht erreichbar.',
    'live.err.keychainRefused': 'Der Schlüsselbund hat den Streamschlüssel nicht freigegeben (Zugriff abgelehnt oder Dialog abgebrochen). Beim nächsten Start im Dialog „Immer erlauben“ wählen oder den Schlüssel in den Live-Einstellungen neu eingeben.',
    'live.err.protocol': 'Der Streaming-Server antwortet unerwartet.',
    'live.err.window': 'Diese Aktion ist nur im Live-Studio möglich.',
    'live.err.other': 'Beim Live-Streaming ist ein Fehler aufgetreten.',
    'live.err.videoEncoder': 'Der Video-Encoder ist ausgefallen.',
    'live.err.audioEncoder': 'Der Audio-Encoder ist ausgefallen.',
    'live.err.videoUnsupported': 'Dieses System kann das Video in dieser Qualität nicht kodieren.',
    'live.err.audioUnsupported': 'Dieses System kann den Ton nicht kodieren.',
    'live.err.micRate': 'Das Mikrofon läuft mit einer anderen Abtastrate als die Sendung; gesendet wird Stille.',
    'live.err.compositor': 'Die Bildverarbeitung des Live-Studios ist ausgefallen.',
    'live.err.cameraEnded': 'Die Kamera wurde getrennt; ihre Quelle zeigt das Testbild. Wieder angeschlossen, wird sie neu geöffnet.',
    'live.err.micEnded': 'Das Mikrofon wurde getrennt. Bis es wieder angeschlossen ist, bleibt sein Kanal still oder verwendet das Standardmikrofon des Systems.',
    'live.err.showDamaged': 'Diese Szenensammlung ist beschädigt und konnte nicht gelesen werden. Die Datei bleibt unverändert erhalten; das Live-Studio arbeitet mit einer anderen Sammlung weiter.',
    'live.err.engineTimeout': 'Die Bildverarbeitung des Live-Studios antwortet nicht.',
    'live.err.push': 'Die Sendedaten erreichen das Programm nicht mehr.',
    'live.err.mediaDamaged': 'Die Datei ist beschädigt und lässt sich nicht abspielen.',
    'live.err.mediaUnsupported': 'Dieses Format oder dieser Codec wird hier nicht abgespielt (am sichersten: MP4 mit H.264).',
    'live.err.mediaRead': 'Die Datei konnte nicht gelesen werden.',
    'live.err.camera.denied': 'Kein Zugriff auf die Kamera. Bitte erlauben (macOS: Systemeinstellungen › Datenschutz & Sicherheit › Kamera).',
    'live.err.camera.notFound': 'Die Kamera wurde nicht gefunden.',
    'live.err.camera.busy': 'Die Kamera wird gerade von einem anderen Programm verwendet.',
    'live.err.camera.aborted': 'Die Kamera konnte nicht gestartet werden.',
    'live.err.microphone.denied': 'Kein Zugriff auf das Mikrofon. Bitte erlauben (macOS: Systemeinstellungen › Datenschutz & Sicherheit › Mikrofon).',
    'live.err.microphone.notFound': 'Das Mikrofon wurde nicht gefunden.',
    'live.err.microphone.busy': 'Das Mikrofon wird gerade von einem anderen Programm verwendet.',
    'live.err.microphone.aborted': 'Das Mikrofon konnte nicht gestartet werden.',
    'live.err.screen.denied': 'Keine Erlaubnis für die Bildschirmaufnahme (macOS: Systemeinstellungen › Datenschutz & Sicherheit › Bildschirm- und Systemaudioaufnahme).',
    'live.err.screen.notFound': 'Kein Bildschirm zum Aufnehmen gefunden.',
    'live.err.screen.busy': 'Der Bildschirm kann gerade nicht aufgenommen werden.',
    'live.err.screen.aborted': 'Die Bildschirmaufnahme wurde abgebrochen.',
  },
  en: {
    'live.err.connection': 'No connection to the streaming server.',
    'live.err.tls': 'The encrypted connection to the streaming server failed.',
    'live.err.refused': 'The streaming server refused the stream (check the stream key).',
    'live.err.keyInUse': 'The stream key is still in use by an earlier stream; trying again until the server releases it.',
    'live.err.timeout': 'The streaming server does not answer.',
    'live.err.closed': 'The streaming server closed the connection.',
    'live.err.settings': 'The live settings are invalid.',
    'live.err.serverUrl': 'The server URL is invalid. Expected rtmps:// or rtmp://, the server and the application, e.g. rtmps://a.rtmps.youtube.com/live2; the stream key belongs in the key field.',
    'live.err.alreadyLive': 'A broadcast is already running or starting.',
    'live.err.cancelled': 'The start was cancelled.',
    'live.err.keychain': 'The keychain is not available.',
    'live.err.keychainRefused': 'The keychain did not release the stream key (access denied or dialog cancelled). Choose “Always Allow” in the dialog next time, or enter the key again in the live settings.',
    'live.err.protocol': 'The streaming server answered unexpectedly.',
    'live.err.window': 'This action is only available in the Live Studio.',
    'live.err.other': 'Live streaming ran into an error.',
    'live.err.videoEncoder': 'The video encoder failed.',
    'live.err.audioEncoder': 'The audio encoder failed.',
    'live.err.videoUnsupported': 'This system cannot encode video at this quality.',
    'live.err.audioUnsupported': 'This system cannot encode the audio.',
    'live.err.micRate': 'The microphone runs at a different sample rate than the stream; silence is sent instead.',
    'live.err.compositor': 'The picture engine of the Live Studio failed.',
    'live.err.cameraEnded': 'The camera was disconnected; its source shows the test picture. Plugged in again, it is reopened.',
    'live.err.micEnded': 'The microphone was disconnected. Until it is plugged in again, its channel is silent or uses the default microphone of the system.',
    'live.err.showDamaged': 'This scene collection is damaged and could not be read. The file is kept unchanged; the Live Studio goes on with another collection.',
    'live.err.engineTimeout': 'The picture engine of the Live Studio does not respond.',
    'live.err.push': 'The stream data no longer reaches the app.',
    'live.err.mediaDamaged': 'The file is damaged and cannot be played.',
    'live.err.mediaUnsupported': 'This format or codec is not played here (safest: MP4 with H.264).',
    'live.err.mediaRead': 'The file could not be read.',
    'live.err.camera.denied': 'No access to the camera. Please allow it (macOS: System Settings › Privacy & Security › Camera).',
    'live.err.camera.notFound': 'The camera was not found.',
    'live.err.camera.busy': 'The camera is in use by another app.',
    'live.err.camera.aborted': 'The camera could not be started.',
    'live.err.microphone.denied': 'No access to the microphone. Please allow it (macOS: System Settings › Privacy & Security › Microphone).',
    'live.err.microphone.notFound': 'The microphone was not found.',
    'live.err.microphone.busy': 'The microphone is in use by another app.',
    'live.err.microphone.aborted': 'The microphone could not be started.',
    'live.err.screen.denied': 'No permission to record the screen (macOS: System Settings › Privacy & Security › Screen & System Audio Recording).',
    'live.err.screen.notFound': 'No screen to record was found.',
    'live.err.screen.busy': 'The screen cannot be recorded right now.',
    'live.err.screen.aborted': 'Screen recording was cancelled.',
  },
  pl: {
    'live.err.connection': 'Brak połączenia z serwerem transmisji.',
    'live.err.tls': 'Szyfrowane połączenie z serwerem transmisji nie powiodło się.',
    'live.err.refused': 'Serwer transmisji odrzucił transmisję (sprawdź klucz transmisji).',
    'live.err.keyInUse': 'Klucz transmisji jest jeszcze zajęty przez wcześniejszą transmisję; próby trwają, dopóki serwer go nie zwolni.',
    'live.err.timeout': 'Serwer transmisji nie odpowiada.',
    'live.err.closed': 'Serwer transmisji zakończył połączenie.',
    'live.err.settings': 'Ustawienia transmisji są nieprawidłowe.',
    'live.err.serverUrl': 'Adres serwera jest nieprawidłowy. Oczekiwany jest rtmps:// lub rtmp://, serwer i aplikacja, np. rtmps://a.rtmps.youtube.com/live2; klucz transmisji należy wpisać w pole klucza.',
    'live.err.alreadyLive': 'Transmisja już trwa lub właśnie się rozpoczyna.',
    'live.err.cancelled': 'Rozpoczęcie zostało przerwane.',
    'live.err.keychain': 'Pęk kluczy jest niedostępny.',
    'live.err.keychainRefused': 'Pęk kluczy nie wydał klucza transmisji (odmowa dostępu lub anulowane okno). Przy następnym starcie wybierz w oknie „Zawsze pozwalaj” albo wpisz klucz ponownie w ustawieniach transmisji.',
    'live.err.protocol': 'Serwer transmisji odpowiada w nieoczekiwany sposób.',
    'live.err.window': 'Ta czynność jest dostępna tylko w Studiu na żywo.',
    'live.err.other': 'Podczas transmisji na żywo wystąpił błąd.',
    'live.err.videoEncoder': 'Koder wideo przestał działać.',
    'live.err.audioEncoder': 'Koder dźwięku przestał działać.',
    'live.err.videoUnsupported': 'Ten system nie potrafi kodować wideo w tej jakości.',
    'live.err.audioUnsupported': 'Ten system nie potrafi kodować dźwięku.',
    'live.err.micRate': 'Mikrofon działa z inną częstotliwością próbkowania niż transmisja; wysyłana jest cisza.',
    'live.err.compositor': 'Przetwarzanie obrazu w Studiu na żywo przestało działać.',
    'live.err.cameraEnded': 'Kamera została odłączona; jej źródło pokazuje obraz testowy. Po ponownym podłączeniu zostanie otwarta ponownie.',
    'live.err.micEnded': 'Mikrofon został odłączony. Do czasu ponownego podłączenia jego kanał milczy albo używa domyślnego mikrofonu systemu.',
    'live.err.showDamaged': 'Ten zestaw scen jest uszkodzony i nie dał się odczytać. Plik pozostaje bez zmian; Studio na żywo pracuje dalej z innym zestawem.',
    'live.err.engineTimeout': 'Przetwarzanie obrazu w Studiu na żywo nie odpowiada.',
    'live.err.push': 'Dane transmisji nie docierają już do aplikacji.',
    'live.err.mediaDamaged': 'Plik jest uszkodzony i nie da się go odtworzyć.',
    'live.err.mediaUnsupported': 'Ten format lub kodek nie jest tu odtwarzany (najpewniej: MP4 z H.264).',
    'live.err.mediaRead': 'Nie udało się odczytać pliku.',
    'live.err.camera.denied': 'Brak dostępu do kamery. Zezwól na dostęp (macOS: Ustawienia systemowe › Prywatność i ochrona › Kamera).',
    'live.err.camera.notFound': 'Nie znaleziono kamery.',
    'live.err.camera.busy': 'Kamera jest używana przez inny program.',
    'live.err.camera.aborted': 'Nie udało się uruchomić kamery.',
    'live.err.microphone.denied': 'Brak dostępu do mikrofonu. Zezwól na dostęp (macOS: Ustawienia systemowe › Prywatność i ochrona › Mikrofon).',
    'live.err.microphone.notFound': 'Nie znaleziono mikrofonu.',
    'live.err.microphone.busy': 'Mikrofon jest używany przez inny program.',
    'live.err.microphone.aborted': 'Nie udało się uruchomić mikrofonu.',
    'live.err.screen.denied': 'Brak zgody na nagrywanie ekranu (macOS: Ustawienia systemowe › Prywatność i ochrona › Nagrywanie ekranu i dźwięku systemowego).',
    'live.err.screen.notFound': 'Nie znaleziono ekranu do nagrania.',
    'live.err.screen.busy': 'Nie można teraz nagrać ekranu.',
    'live.err.screen.aborted': 'Nagrywanie ekranu zostało przerwane.',
  },
});

type T = (key: string, vars?: Record<string, string | number>) => string;

const CATEGORIES: [prefix: string, key: string][] = [
  ['connection:', 'live.err.connection'],
  ['TLS:', 'live.err.tls'],
  // A key still in use is retried by the session (Rust `rtmp::in_use`), not refused (QA2 Live #3).
  ['key in use:', 'live.err.keyInUse'],
  ['server refused:', 'live.err.refused'],
  ['timeout waiting for', 'live.err.timeout'],
  ['server closed the connection', 'live.err.closed'],
  ['settings: server URL:', 'live.err.serverUrl'],
  ['settings: already live', 'live.err.alreadyLive'],
  ['settings: start cancelled', 'live.err.cancelled'],
  ['settings:', 'live.err.settings'],
  ['keychain: access refused:', 'live.err.keychainRefused'],
  ['keychain:', 'live.err.keychain'],
  ['protocol:', 'live.err.protocol'],
  ['show: damaged file:', 'live.err.showDamaged'],
  ['command only in the Live Studio window', 'live.err.window'],
  // Codes of the window's own engine (`engine.ts`, `engine/worker.ts`).
  ['video encoder:', 'live.err.videoEncoder'],
  ['audio encoder:', 'live.err.audioEncoder'],
  ['video unsupported:', 'live.err.videoUnsupported'],
  ['audio unsupported:', 'live.err.audioUnsupported'],
  ['microphone rate:', 'live.err.micRate'],
  ['compositor:', 'live.err.compositor'],
  ['camera:', 'live.err.cameraEnded'],
  ['microphone:', 'live.err.micEnded'],
  ['engine timeout:', 'live.err.engineTimeout'],
  ['push:', 'live.err.push'],
  // Playback of a media file (`sources/video.ts` `mediaError`).
  ['media damaged', 'live.err.mediaDamaged'],
  ['media unsupported', 'live.err.mediaUnsupported'],
  ['media read', 'live.err.mediaRead'],
];

/** UI text for a `[live] …` error, or `null` when the message is not one. */
export function liveErrorKey(message: string): { key: string; detail: string } | null {
  const at = message.indexOf('[live]');
  if (at < 0) return null;
  const rest = message.slice(at + '[live]'.length).trim();
  for (const [prefix, key] of CATEGORIES) {
    if (rest.startsWith(prefix)) return { key, detail: rest.slice(prefix.length).trim() };
  }
  return { key: 'live.err.other', detail: rest };
}

/** Error text for the Live Studio: `[live]` errors explained, everything else via `errorText`. */
export function liveErrorText(error: unknown, t: T): string {
  const message = error instanceof Error ? error.message : String(error);
  const live = liveErrorKey(message);
  if (!live) return errorText(error, t);
  return live.detail ? `${t(live.key)} (${live.detail})` : t(live.key);
}

export type MediaDevice = 'camera' | 'microphone' | 'screen';

/** `getUserMedia`/`getDisplayMedia` failures (DOMException names) → reason part of the text key. */
const MEDIA_REASONS: Record<string, string> = {
  NotAllowedError: 'denied',
  SecurityError: 'denied',
  NotFoundError: 'notFound',
  OverconstrainedError: 'notFound',
  NotReadableError: 'busy',
  AbortError: 'aborted',
};

/**
 * Error text for a failed camera, microphone or screen request: the browser's English message
 * only as detail in brackets; anything that is not a media error goes through `liveErrorText`.
 */
export function mediaErrorText(error: unknown, device: MediaDevice, t: T): string {
  const e = typeof error === 'object' && error !== null ? (error as { name?: unknown; message?: unknown }) : null;
  const reason = typeof e?.name === 'string' ? MEDIA_REASONS[e.name] : undefined;
  if (!reason) return liveErrorText(error, t);
  const text = t(`live.err.${device}.${reason}`);
  const detail = typeof e?.message === 'string' ? e.message.trim() : '';
  return detail ? `${text} (${detail})` : text;
}
