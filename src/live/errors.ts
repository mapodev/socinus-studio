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
    'live.err.timeout': 'Der Streaming-Server antwortet nicht.',
    'live.err.closed': 'Der Streaming-Server hat die Verbindung beendet.',
    'live.err.settings': 'Die Live-Einstellungen sind ungültig.',
    'live.err.serverUrl': 'Die Server-Adresse ist ungültig. Erwartet wird rtmps:// oder rtmp://, der Server und die Anwendung, z. B. rtmps://a.rtmps.youtube.com/live2; der Streamschlüssel gehört in das Schlüsselfeld.',
    'live.err.alreadyLive': 'Eine Sendung läuft bereits oder startet gerade.',
    'live.err.cancelled': 'Der Start wurde abgebrochen.',
    'live.err.keychain': 'Der Schlüsselbund ist nicht erreichbar.',
    'live.err.protocol': 'Der Streaming-Server antwortet unerwartet.',
    'live.err.window': 'Diese Aktion ist nur im Live-Studio möglich.',
    'live.err.other': 'Beim Live-Streaming ist ein Fehler aufgetreten.',
  },
  en: {
    'live.err.connection': 'No connection to the streaming server.',
    'live.err.tls': 'The encrypted connection to the streaming server failed.',
    'live.err.refused': 'The streaming server refused the stream (check the stream key).',
    'live.err.timeout': 'The streaming server does not answer.',
    'live.err.closed': 'The streaming server closed the connection.',
    'live.err.settings': 'The live settings are invalid.',
    'live.err.serverUrl': 'The server URL is invalid. Expected rtmps:// or rtmp://, the server and the application, e.g. rtmps://a.rtmps.youtube.com/live2; the stream key belongs in the key field.',
    'live.err.alreadyLive': 'A broadcast is already running or starting.',
    'live.err.cancelled': 'The start was cancelled.',
    'live.err.keychain': 'The keychain is not available.',
    'live.err.protocol': 'The streaming server answered unexpectedly.',
    'live.err.window': 'This action is only available in the Live Studio.',
    'live.err.other': 'Live streaming ran into an error.',
  },
  pl: {
    'live.err.connection': 'Brak połączenia z serwerem transmisji.',
    'live.err.tls': 'Szyfrowane połączenie z serwerem transmisji nie powiodło się.',
    'live.err.refused': 'Serwer transmisji odrzucił transmisję (sprawdź klucz transmisji).',
    'live.err.timeout': 'Serwer transmisji nie odpowiada.',
    'live.err.closed': 'Serwer transmisji zakończył połączenie.',
    'live.err.settings': 'Ustawienia transmisji są nieprawidłowe.',
    'live.err.serverUrl': 'Adres serwera jest nieprawidłowy. Oczekiwany jest rtmps:// lub rtmp://, serwer i aplikacja, np. rtmps://a.rtmps.youtube.com/live2; klucz transmisji należy wpisać w pole klucza.',
    'live.err.alreadyLive': 'Transmisja już trwa lub właśnie się rozpoczyna.',
    'live.err.cancelled': 'Rozpoczęcie zostało przerwane.',
    'live.err.keychain': 'Pęk kluczy jest niedostępny.',
    'live.err.protocol': 'Serwer transmisji odpowiada w nieoczekiwany sposób.',
    'live.err.window': 'Ta czynność jest dostępna tylko w Studiu na żywo.',
    'live.err.other': 'Podczas transmisji na żywo wystąpił błąd.',
  },
});

type T = (key: string, vars?: Record<string, string | number>) => string;

const CATEGORIES: [prefix: string, key: string][] = [
  ['connection:', 'live.err.connection'],
  ['TLS:', 'live.err.tls'],
  ['server refused:', 'live.err.refused'],
  ['timeout waiting for', 'live.err.timeout'],
  ['server closed the connection', 'live.err.closed'],
  ['settings: server URL:', 'live.err.serverUrl'],
  ['settings: already live', 'live.err.alreadyLive'],
  ['settings: start cancelled', 'live.err.cancelled'],
  ['settings:', 'live.err.settings'],
  ['keychain:', 'live.err.keychain'],
  ['protocol:', 'live.err.protocol'],
  ['command only in the Live Studio window', 'live.err.window'],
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
