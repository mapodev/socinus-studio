/**
 * Settings → AI access (MCP): lets AI clients (Claude Desktop, Claude Code, Cursor, VS Code …) use
 * Socinus Studio through the MCP server (`<binary> --mcp`). Off by default; a second switch allows
 * reading the user's notes and highlights, two more allow changing the user's data and controlling
 * the app (open passages, export PDFs), all off by default. Shows setup snippets, a one-click Claude Desktop entry
 * (after confirmation, with backup) and the last tool calls (local log, no returned text).
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';
import { inTauri, mcpApi, type McpAccess, type McpInstallResult, type McpLogEntry, type McpStatus } from '../ipc/api';
import { addTexts, useT } from './i18n';
import { useSettings } from './store';
import { mcpSnippets, splitAfterSeparators, type SnippetId } from './mcpSnippets';
import './mcpSettings.css';
import { useDialogFocus } from './focusTrap';
import { recordMcp, RUST_SETTINGS_CHANGED } from './undo/handlers/settings';
import { errorText } from './userData';

addTexts({
  de: {
    'settings.tab.ai': 'KI-Zugriff (MCP)',
    'mcp.intro':
      'KI-Programme wie Claude, Cursor oder VS Code können über das Model Context Protocol (MCP) in Socinus Studio nachschlagen: Bibelstellen, Lexikon, Grundtext, Suche, Werke und Zitate – immer mit genauer Quellenangabe. Das Programm startet dafür einen kleinen Dienst ohne Fenster; die Inhalte bleiben verschlüsselt auf diesem Rechner.',
    'mcp.enable': 'KI-Zugriff erlauben',
    'mcp.enableHint': 'Ausgeschaltet beantwortet der Dienst keine Anfragen. Änderungen gelten sofort, auch für laufende KI-Programme.',
    'mcp.userData': 'Notizen und Markierungen',
    'mcp.userDataHint': 'Erlaubt das Lesen Ihrer eigenen Notizen und Markierungen sowie Ihrer Studiendaten (Verslisten, Predigten, Themenpfade, Quizze, Lesefortschritt …) – nur lesen, nie ändern.',
    'mcp.write': 'Änderungen an meinen Daten erlauben',
    'mcp.writeHint': 'KI-Programme dürfen Verse markieren, Notizen, Dokumente, Bibelarbeiten, Predigten, Verslisten, Lesezeichen, Merkverse, Gebetsanliegen und Foliensätze anlegen sowie Ketten, Ablaufpläne und das Üben von Merkversen bearbeiten. Jede Änderung steht im Verlauf und lässt sich rückgängig machen; Foliensätze löschen Sie im Folien-Panel.',
    'mcp.control': 'Steuerung der App erlauben',
    'mcp.controlHint': 'KI-Programme dürfen Stellen, Suchen und Dokumente in diesem Fenster öffnen und PDFs in Ihrem Benutzerordner speichern (Ausgaberegel und Grenzen wie in der App).',
    'mcp.connect': 'Verbinden',
    'mcp.claudeDesktop': 'Claude Desktop',
    'mcp.claudeDesktopHint': 'Trägt Socinus Studio in die Einstellungen von Claude Desktop ein. Danach Claude Desktop neu starten.',
    'mcp.claudeDesktopAdd': 'Zu Claude Desktop hinzufügen',
    'mcp.claudeDesktopSandbox': 'Die Mac-App-Store-Ausgabe darf die Einstellungen anderer Programme nicht ändern. Öffnen Sie in Claude Desktop Einstellungen › Entwickler › Konfiguration bearbeiten, fügen Sie den JSON-Eintrag unten ein und starten Sie Claude Desktop neu.',
    'mcp.claudeDesktopUpdate': 'Eintrag erneuern',
    'mcp.claudeDesktopDone': 'Eingerichtet',
    'mcp.confirmTitle': 'Eintrag „socinus-studio“ schreiben?',
    'mcp.confirmText': 'Die Datei wird geändert; andere Einträge bleiben erhalten. Vorher wird eine Sicherungskopie angelegt.',
    'mcp.confirm': 'Hinzufügen',
    'mcp.cancel': 'Abbrechen',
    'mcp.installed': 'Hinzugefügt. Starten Sie Claude Desktop neu, dann steht Socinus Studio dort als Werkzeug bereit.',
    'mcp.backup': 'Sicherungskopie',
    'mcp.snippet.claudeCode': 'Claude Code (Terminal)',
    'mcp.snippet.json': 'Claude Desktop, Cursor, Windsurf und andere (JSON)',
    'mcp.snippet.vscode': 'VS Code (.vscode/mcp.json)',
    'mcp.snippet.command': 'Jedes andere MCP-Programm (stdio)',
    'mcp.copy': 'Kopieren',
    'mcp.copied': 'Kopiert',
    'mcp.access': 'Was KI-Programme sehen',
    'mcp.can': 'Können',
    'mcp.cannot': 'Können nicht',
    'mcp.can1': 'Bibeltexte der freien Ausgaben, bis zu drei Kapitel je Anfrage',
    'mcp.can2': 'Lexikon, Grundtext, Wortstudien, Querverweise, Streitstellen-Dossiers',
    'mcp.can3': 'Kurze Auszüge aus den Werken (je höchstens 300 Zeichen) und einzelne Zitate bis 1.200 Zeichen – mit Autor, Werk, Abschnitt und Absatz',
    'mcp.can4': 'Ihre Notizen und Markierungen lesen – nur mit dem zweiten Schalter',
    'mcp.can5': 'Markieren, Notizen und Dokumente anlegen, PDFs speichern, Stellen öffnen – nur mit den Schaltern dafür; alles rückgängig zu machen',
    'mcp.cannot1': 'Ganze Werke, ganze Kapitel des Rakower NT oder mehr als die Lese- und Kopiergrenzen der App (sie gelten gemeinsam für App und KI)',
    'mcp.cannot2': 'Datenbanken, Dateien, Schlüssel oder SQL',
    'mcp.cannot3': 'Etwas ändern oder die App steuern, solange die Schalter dafür aus sind; Dateien außerhalb Ihres Benutzerordners schreiben',
    'mcp.privacy': 'Was ein KI-Programm abfragt, schickt es samt Antwort an seinen Anbieter. Schalten Sie den Zugriff aus, wenn Sie das nicht möchten.',
    'mcp.log': 'Letzte Anfragen',
    'mcp.logEmpty': 'Noch keine Anfragen.',
    'mcp.logHint': 'Nur auf diesem Rechner gespeichert, ohne die zurückgegebenen Texte.',
    'mcp.clearLog': 'Leeren',
    'mcp.chars': 'Zeichen',
    'mcp.unavailable': 'Nur in der Desktop-App verfügbar.',
  },
  en: {
    'settings.tab.ai': 'AI access (MCP)',
    'mcp.intro':
      'AI apps such as Claude, Cursor or VS Code can look things up in Socinus Studio through the Model Context Protocol (MCP): Bible passages, lexicon, original text, search, works and quotes — always with an exact citation. The program runs a small service without a window for this; the content stays encrypted on this computer.',
    'mcp.enable': 'Allow AI access',
    'mcp.enableHint': 'When off, the service answers no requests. Changes apply at once, also for AI apps already running.',
    'mcp.userData': 'Notes and highlights',
    'mcp.userDataHint': 'Allows reading your own notes and highlights and your study data (verse lists, sermons, topic paths, quizzes, reading progress …) – read-only, never changed.',
    'mcp.write': 'Allow changes to my data',
    'mcp.writeHint': 'AI apps may highlight verses and create notes, documents, Bible studies, sermons, verse lists, bookmarks, memory verses, prayer entries and slide decks, and edit chains, run sheets and memory verse practice. Every change appears in the history and can be undone; slide decks are deleted in the Slides panel.',
    'mcp.control': 'Allow controlling the app',
    'mcp.controlHint': 'AI apps may open passages, searches and documents in this window and save PDFs in your home folder (export rule and limits as in the app).',
    'mcp.connect': 'Connect',
    'mcp.claudeDesktop': 'Claude Desktop',
    'mcp.claudeDesktopHint': 'Adds Socinus Studio to Claude Desktop’s configuration. Restart Claude Desktop afterwards.',
    'mcp.claudeDesktopAdd': 'Add to Claude Desktop',
    'mcp.claudeDesktopSandbox': 'The Mac App Store edition may not change other apps’ settings. In Claude Desktop open Settings › Developer › Edit Config, paste the JSON entry below and restart Claude Desktop.',
    'mcp.claudeDesktopUpdate': 'Update entry',
    'mcp.claudeDesktopDone': 'Set up',
    'mcp.confirmTitle': 'Write the “socinus-studio” entry?',
    'mcp.confirmText': 'The file is changed; other entries are kept. A backup copy is made first.',
    'mcp.confirm': 'Add',
    'mcp.cancel': 'Cancel',
    'mcp.installed': 'Added. Restart Claude Desktop and Socinus Studio is available there as a tool.',
    'mcp.backup': 'Backup',
    'mcp.snippet.claudeCode': 'Claude Code (terminal)',
    'mcp.snippet.json': 'Claude Desktop, Cursor, Windsurf and others (JSON)',
    'mcp.snippet.vscode': 'VS Code (.vscode/mcp.json)',
    'mcp.snippet.command': 'Any other MCP client (stdio)',
    'mcp.copy': 'Copy',
    'mcp.copied': 'Copied',
    'mcp.access': 'What AI apps see',
    'mcp.can': 'Can',
    'mcp.cannot': 'Cannot',
    'mcp.can1': 'Bible text of the free editions, up to three chapters per request',
    'mcp.can2': 'Lexicon, original text, word studies, cross references, dispute dossiers',
    'mcp.can3': 'Short excerpts from the works (at most 300 characters each) and single quotes up to 1,200 characters — with author, work, section and paragraph',
    'mcp.can4': 'Read your notes and highlights — only with the second switch',
    'mcp.can5': 'Highlight, create notes and documents, save PDFs, open passages — only with their switches; everything can be undone',
    'mcp.cannot1': 'Whole works, whole chapters of the Racovian NT, or more than the app’s reading and copying limits (shared by the app and AI)',
    'mcp.cannot2': 'Databases, files, keys or SQL',
    'mcp.cannot3': 'Change anything or control the app while those switches are off; write files outside your home folder',
    'mcp.privacy': 'Whatever an AI app looks up, it sends together with the answer to its provider. Switch access off if you do not want that.',
    'mcp.log': 'Recent requests',
    'mcp.logEmpty': 'No requests yet.',
    'mcp.logHint': 'Stored only on this computer, without the returned text.',
    'mcp.clearLog': 'Clear',
    'mcp.chars': 'characters',
    'mcp.unavailable': 'Only available in the desktop app.',
  },
  pl: {
    'settings.tab.ai': 'Dostęp AI (MCP)',
    'mcp.intro':
      'Programy AI, takie jak Claude, Cursor czy VS Code, mogą korzystać z Socinus Studio przez Model Context Protocol (MCP): fragmenty Biblii, leksykon, tekst oryginalny, wyszukiwanie, dzieła i cytaty — zawsze z dokładnym źródłem. Program uruchamia w tym celu małą usługę bez okna; treści pozostają zaszyfrowane na tym komputerze.',
    'mcp.enable': 'Zezwól na dostęp AI',
    'mcp.enableHint': 'Gdy wyłączone, usługa nie odpowiada na żadne zapytania. Zmiany działają od razu, także dla uruchomionych programów AI.',
    'mcp.userData': 'Notatki i zaznaczenia',
    'mcp.userDataHint': 'Pozwala odczytywać twoje notatki i zaznaczenia oraz dane studiów (listy wersetów, kazania, ścieżki tematyczne, quizy, postęp czytania …) – tylko odczyt, nigdy zmiana.',
    'mcp.write': 'Zezwól na zmiany w moich danych',
    'mcp.writeHint': 'Programy AI mogą zaznaczać wersety oraz tworzyć notatki, dokumenty, studia biblijne, kazania, listy wersetów, zakładki, wersety do zapamiętania, intencje modlitewne i zestawy slajdów, a także edytować łańcuchy, plany przebiegu i ćwiczenie wersetów do zapamiętania. Każda zmiana pojawia się w historii i można ją cofnąć; zestawy slajdów usuwasz w panelu slajdów.',
    'mcp.control': 'Zezwól na sterowanie aplikacją',
    'mcp.controlHint': 'Programy AI mogą otwierać fragmenty, wyszukiwania i dokumenty w tym oknie oraz zapisywać pliki PDF w twoim folderze domowym (zasada eksportu i limity jak w aplikacji).',
    'mcp.connect': 'Połącz',
    'mcp.claudeDesktop': 'Claude Desktop',
    'mcp.claudeDesktopHint': 'Dodaje Socinus Studio do konfiguracji Claude Desktop. Następnie uruchom ponownie Claude Desktop.',
    'mcp.claudeDesktopAdd': 'Dodaj do Claude Desktop',
    'mcp.claudeDesktopSandbox': 'Wydanie z Mac App Store nie może zmieniać ustawień innych programów. W Claude Desktop otwórz Ustawienia › Deweloper › Edytuj konfigurację, wklej poniższy wpis JSON i uruchom ponownie Claude Desktop.',
    'mcp.claudeDesktopUpdate': 'Odnów wpis',
    'mcp.claudeDesktopDone': 'Skonfigurowano',
    'mcp.confirmTitle': 'Zapisać wpis „socinus-studio”?',
    'mcp.confirmText': 'Plik zostanie zmieniony; pozostałe wpisy zostaną zachowane. Najpierw powstanie kopia zapasowa.',
    'mcp.confirm': 'Dodaj',
    'mcp.cancel': 'Anuluj',
    'mcp.installed': 'Dodano. Uruchom ponownie Claude Desktop, a Socinus Studio będzie tam dostępne jako narzędzie.',
    'mcp.backup': 'Kopia zapasowa',
    'mcp.snippet.claudeCode': 'Claude Code (terminal)',
    'mcp.snippet.json': 'Claude Desktop, Cursor, Windsurf i inne (JSON)',
    'mcp.snippet.vscode': 'VS Code (.vscode/mcp.json)',
    'mcp.snippet.command': 'Każdy inny program MCP (stdio)',
    'mcp.copy': 'Kopiuj',
    'mcp.copied': 'Skopiowano',
    'mcp.access': 'Co widzą programy AI',
    'mcp.can': 'Mogą',
    'mcp.cannot': 'Nie mogą',
    'mcp.can1': 'Tekst wolnych przekładów Biblii, do trzech rozdziałów na zapytanie',
    'mcp.can2': 'Leksykon, tekst oryginalny, studium słów, odsyłacze, dossier spornych miejsc',
    'mcp.can3': 'Krótkie fragmenty dzieł (najwyżej 300 znaków każdy) i pojedyncze cytaty do 1200 znaków — z autorem, dziełem, rozdziałem i akapitem',
    'mcp.can4': 'Odczytywać twoje notatki i zaznaczenia — tylko z drugim przełącznikiem',
    'mcp.can5': 'Zaznaczać, tworzyć notatki i dokumenty, zapisywać PDF, otwierać fragmenty — tylko z odpowiednimi przełącznikami; wszystko można cofnąć',
    'mcp.cannot1': 'Całych dzieł, całych rozdziałów Rakowskiego NT ani więcej niż limity czytania i kopiowania aplikacji (wspólne dla aplikacji i AI)',
    'mcp.cannot2': 'Baz danych, plików, kluczy ani SQL',
    'mcp.cannot3': 'Niczego zmieniać ani sterować aplikacją, gdy te przełączniki są wyłączone; zapisywać plików poza twoim folderem domowym',
    'mcp.privacy': 'To, o co pyta program AI, wysyła on wraz z odpowiedzią do swojego dostawcy. Wyłącz dostęp, jeśli tego nie chcesz.',
    'mcp.log': 'Ostatnie zapytania',
    'mcp.logEmpty': 'Brak zapytań.',
    'mcp.logHint': 'Zapisywane tylko na tym komputerze, bez zwróconych tekstów.',
    'mcp.clearLog': 'Wyczyść',
    'mcp.chars': 'znaków',
    'mcp.unavailable': 'Dostępne tylko w aplikacji desktopowej.',
  },
});

/** How often the log is refreshed while the tab is open (ms). */
const LOG_POLL_MS = 3000;

function Switch({ checked, disabled, onChange, label }: { checked: boolean; disabled?: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} className={`set-switch${checked ? ' on' : ''}`} onClick={() => onChange(!checked)}>
      <span />
    </button>
  );
}

function CopyBlock({ title, text }: { title: string; text: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };
  return (
    <div className="mcp-snippet">
      <div className="mcp-snippet-head">
        <span>{title}</span>
        <button type="button" className="mcp-copy" onClick={copy} aria-label={`${t('mcp.copy')}: ${title}`}>
          {copied ? <Check size={13} /> : <Copy size={13} />}
          {copied ? t('mcp.copied') : t('mcp.copy')}
        </button>
      </div>
      <pre>{breakAtSeparators(text)}</pre>
    </div>
  );
}

/** Line-break chances after path separators, so long paths wrap at "/" instead of mid-word. */
function breakAtSeparators(text: string): ReactNode[] {
  return splitAfterSeparators(text).flatMap((part, i) => (i === 0 ? [part] : [<wbr key={i} />, part]));
}

function LogList({ entries, lang }: { entries: McpLogEntry[]; lang: string }) {
  const t = useT();
  const time = new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  if (entries.length === 0) return <div className="set-hint mcp-empty">{t('mcp.logEmpty')}</div>;
  return (
    <ol className="mcp-log">
      {entries.map((e, i) => (
        <li key={`${e.ts}-${i}`} className={e.ok ? '' : 'err'}>
          <time>{time.format(new Date(e.ts))}</time>
          <span className="mcp-tool">{e.tool}</span>
          <code className="mcp-args" title={e.args}>{e.args === '{}' ? '' : e.args}</code>
          <span className="mcp-result" title={e.error}>
            {e.ok ? `${e.chars.toLocaleString(lang)} ${t('mcp.chars')}` : e.error}
          </span>
        </li>
      ))}
    </ol>
  );
}

export function McpSettings() {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [status, setStatus] = useState<McpStatus | null>(null);
  const [access, setAccess] = useState<McpAccess | null>(null);
  const [log, setLog] = useState<McpLogEntry[]>([]);
  const [confirming, setConfirming] = useState(false);
  const confirmRef = useRef<HTMLDivElement>(null);
  useDialogFocus(confirmRef, confirming, { onClose: () => setConfirming(false) });
  const [installed, setInstalled] = useState<McpInstallResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refreshLog = useCallback(() => {
    mcpApi.log(30).then(setLog).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!inTauri()) return;
    const load = () => {
      mcpApi.status().then(setStatus).catch((e) => setError(errorText(e, t)));
      mcpApi.access().then(setAccess).catch((e) => setError(errorText(e, t)));
    };
    load();
    refreshLog();
    const id = window.setInterval(refreshLog, LOG_POLL_MS);
    // Undo/redo of the switches.
    window.addEventListener(RUST_SETTINGS_CHANGED, load);
    return () => {
      window.clearInterval(id);
      window.removeEventListener(RUST_SETTINGS_CHANGED, load);
    };
  }, [refreshLog, t]);

  if (!inTauri()) return <p className="set-hint">{t('mcp.unavailable')}</p>;

  const update = (enabled: boolean, userData: boolean) => {
    setError(null);
    if (status) recordMcp({ enabled: status.enabled, userData: status.userData }, { enabled, userData });
    mcpApi.set(enabled, userData).then(setStatus).catch((e) => setError(errorText(e, t)));
    // Switching AI access off also switches the acting permissions off (on again only by a click).
    if (!enabled && (access?.allowWrite || access?.allowControl)) updateAccess(false, false);
  };
  const updateAccess = (write: boolean, control: boolean) => {
    setError(null);
    mcpApi.setAccess(write, control).then(setAccess).catch((e) => setError(errorText(e, t)));
  };
  const install = () => {
    setError(null);
    mcpApi
      .installClaudeDesktop()
      .then((r) => {
        setInstalled(r);
        setConfirming(false);
        return mcpApi.status().then(setStatus);
      })
      .catch((e) => {
        setConfirming(false);
        setError(errorText(e, t));
      });
  };

  const snippets = status ? mcpSnippets(status.binary, status.serverName) : [];
  const snippetTitle = (id: SnippetId) => t(`mcp.snippet.${id}`);

  return (
    <div className="mcp">
      <p className="mcp-intro">{t('mcp.intro')}</p>
      <div className="set-row">
        <div className="set-row-text">
          <div className="set-label">{t('mcp.enable')}</div>
          <div className="set-hint">{t('mcp.enableHint')}</div>
        </div>
        <div className="set-control">
          <Switch label={t('mcp.enable')} checked={!!status?.enabled} disabled={!status} onChange={(v) => update(v, v ? !!status?.userData : false)} />
        </div>
      </div>
      <div className="set-row">
        <div className="set-row-text">
          <div className="set-label">{t('mcp.userData')}</div>
          <div className="set-hint">{t('mcp.userDataHint')}</div>
        </div>
        <div className="set-control">
          <Switch label={t('mcp.userData')} checked={!!status?.userData} disabled={!status?.enabled} onChange={(v) => update(true, v)} />
        </div>
      </div>
      <div className="set-row">
        <div className="set-row-text">
          <div className="set-label">{t('mcp.write')}</div>
          <div className="set-hint">{t('mcp.writeHint')}</div>
        </div>
        <div className="set-control">
          <Switch label={t('mcp.write')} checked={!!access?.allowWrite} disabled={!status?.enabled || !access} onChange={(v) => updateAccess(v, !!access?.allowControl)} />
        </div>
      </div>
      <div className="set-row">
        <div className="set-row-text">
          <div className="set-label">{t('mcp.control')}</div>
          <div className="set-hint">{t('mcp.controlHint')}</div>
        </div>
        <div className="set-control">
          <Switch label={t('mcp.control')} checked={!!access?.allowControl} disabled={!status?.enabled || !access} onChange={(v) => updateAccess(!!access?.allowWrite, v)} />
        </div>
      </div>
      {error && <div className="mcp-error" role="alert">{error}</div>}

      <div className="set-group-title">{t('mcp.connect')}</div>
      <div className="set-row">
        <div className="set-row-text">
          <div className="set-label">
            {t('mcp.claudeDesktop')}
            {status?.claudeDesktopInstalled && (
              <span className="mcp-badge">
                <Check size={12} /> {t('mcp.claudeDesktopDone')}
              </span>
            )}
          </div>
          <div className="set-hint">{t(status?.sandboxed ? 'mcp.claudeDesktopSandbox' : 'mcp.claudeDesktopHint')}</div>
        </div>
        {!status?.sandboxed && (
          <div className="set-control">
            <button type="button" className="set-button" disabled={!status?.claudeDesktopConfig || confirming} onClick={() => setConfirming(true)}>
              {status?.claudeDesktopInstalled ? t('mcp.claudeDesktopUpdate') : t('mcp.claudeDesktopAdd')}
            </button>
          </div>
        )}
      </div>
      {confirming && status?.claudeDesktopConfig && (
        <div ref={confirmRef} className="mcp-confirm" role="dialog" aria-label={t('mcp.confirmTitle')}>
          <div className="set-label">{t('mcp.confirmTitle')}</div>
          <code>{status.claudeDesktopConfig}</code>
          <div className="set-hint">{t('mcp.confirmText')}</div>
          <div className="mcp-confirm-actions">
            <button type="button" className="set-button" onClick={() => setConfirming(false)}>{t('mcp.cancel')}</button>
            <button type="button" className="set-button mcp-primary" onClick={install}>{t('mcp.confirm')}</button>
          </div>
        </div>
      )}
      {installed && (
        <div className="mcp-done" role="status">
          <Check size={14} /> {t('mcp.installed')}
          {installed.backup && (
            <div className="set-hint">
              {t('mcp.backup')}: <code>{installed.backup}</code>
            </div>
          )}
        </div>
      )}
      <div className="mcp-snippets">
        {snippets.map((s) => (
          <CopyBlock key={s.id} title={snippetTitle(s.id)} text={s.text} />
        ))}
      </div>

      <div className="set-group-title">{t('mcp.access')}</div>
      <div className="mcp-access">
        <div>
          <div className="mcp-access-title">{t('mcp.can')}</div>
          <ul>
            {(['mcp.can1', 'mcp.can2', 'mcp.can3', 'mcp.can4', 'mcp.can5'] as const).map((k) => (
              <li key={k}>{t(k)}</li>
            ))}
          </ul>
        </div>
        <div>
          <div className="mcp-access-title">{t('mcp.cannot')}</div>
          <ul>
            {(['mcp.cannot1', 'mcp.cannot2', 'mcp.cannot3'] as const).map((k) => (
              <li key={k}>{t(k)}</li>
            ))}
          </ul>
        </div>
      </div>
      <p className="set-hint">{t('mcp.privacy')}</p>

      <div className="mcp-log-head">
        <div className="set-group-title">{t('mcp.log')}</div>
        <button type="button" className="set-button" disabled={log.length === 0} onClick={() => mcpApi.clearLog().then(refreshLog)}>
          {t('mcp.clearLog')}
        </button>
      </div>
      <div className="set-hint">{t('mcp.logHint')}</div>
      <LogList entries={log} lang={uiLang} />
    </div>
  );
}
