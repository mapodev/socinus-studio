/**
 * Settings (⌘,): language, appearance, text size, default Bible per UI language, reader options,
 * layout reset, keyboard shortcuts and the About box (version, content build, licences).
 * Every change applies at once and persists in the settings store; there is no "Save".
 */
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { version as APP_VERSION } from '../../package.json';
import licensingEn from '../../LICENSING.md?raw';
import licensingDe from '../../LICENSING.de.md?raw';
import changelog from '../../CHANGELOG.md?raw';
import { ShortcutList } from '../panels/shortcuts/ShortcutsPanel';
import { api, inTauri, type ContentStatus, type VersionInfo } from '../ipc/api';
import { groupByLanguage } from '../core/editions';
import { VersionOptions } from './VersionOptions';
import { McpSettings } from './McpSettings';
import { QuickSettingsSection } from '../quick/QuickSettings';
import { CiteSettings } from './cite/CiteSettings';
import { SpeechSettings } from './speech/SpeechSettings';
import { ReadingAppearance } from './appearance/ReadingAppearance';
import { UpdateSettings } from './updates/UpdateSettings';
import { MirrorSettings } from './mirror/MirrorSettings';
import { reportProblem, showLog } from './log/report';
import { COLOR_SCHEMES } from '../theme/colors';
import { clockMinutes, clockText } from '../theme/theme';
import { sortEditions } from '../ipc/api';
import { ZOOM_MAX, ZOOM_MIN, ZOOM_STEP, zoomLabel } from './zoom';
import { runAction } from './actions';
import { DEFAULT_BIBLE } from './firstRun';
import { addTexts, UI_LANGS, useT, type UiLang } from './i18n';
import { FONT_SIZE_DEFAULT, useSettings } from './store';
import { useUi, type SettingsTab } from './ui';
import './settings.css';
import { ModuleLicenses } from '../panels/modules/ModulesPanel';
import { OpenDataLicenses } from './OpenDataLicenses';
import { useDialogFocus } from './focusTrap';
import '../panels/textcrit/texts';
import { STEPBIBLE_ATTRIBUTION } from '../panels/textcrit/model';
import { PanelBoundary } from './log/PanelBoundary';

addTexts({
  de: {
    'settings.title': 'Einstellungen',
    'settings.tab.general': 'Allgemein',
    'settings.tab.reader': 'Lesen',
    'settings.tab.shortcuts': 'Tastenkürzel',
    'settings.tab.sync': 'Synchronisierung',
    'settings.tab.about': 'Über',
    'settings.news.englishOnly': 'Die Änderungsliste wird nur auf Englisch geführt. Kurz zu 0.4.0: Synchronisierung über einen Cloud-Ordner, Grammatiksuche mit Suchbereichen und Trefferanalyse, Wortliste, Bibelatlas, Synopse, Themenkonkordanz, ausführliche Lexika und offene Daten mit Lizenzangaben.',
    'settings.language': 'Sprache der Oberfläche',
    'settings.theme': 'Darstellung',
    'settings.themeAuto': 'Automatisch wechseln',
    'settings.themeAutoOff': 'Aus',
    'settings.themeAutoSystem': 'Wie das System',
    'settings.themeAutoEvening': 'Nach Tageszeit',
    'settings.themeAutoHint': 'Nach Tageszeit: tagsüber Hell, abends die gewählte Darstellung (Uhrzeit dieses Rechners).',
    'settings.evening': 'Abends',
    'settings.eveningFrom': 'von',
    'settings.eveningTo': 'bis',
    'settings.fontSize': 'Schriftgröße',
    'settings.zoom': 'Zoom der Oberfläche',
    'settings.zoomHint': '⌘+ / ⌘− / ⌘0 skalieren die ganze Oberfläche.',
    'settings.editions': 'Reihenfolge der Ausgaben',
    'settings.editionsHint': 'So erscheinen Bibelausgaben in den Auswahllisten; gilt für neu geöffnete Panels.',
    'settings.up': 'Nach oben',
    'settings.down': 'Nach unten',
    'settings.bible': 'Standardbibel',
    'settings.bibleHint': 'Je Sprache gemerkt: Beim Sprachwechsel wechselt auch die Bibel.',
    'settings.layout': 'Arbeitsbereich',
    'settings.layoutReset': 'Layout zurücksetzen',
    'settings.layoutHint': 'Öffnet wieder das Studium-Layout mit Startseite, Bibel und Lexikon.',
    'settings.hints': 'Erste Schritte wieder zeigen',
    'settings.verseNumbers': 'Versnummern',
    'settings.redLetters': 'Worte Jesu in Rot',
    'settings.paragraphs': 'Fließtext statt Vers je Zeile',
    'settings.paragraphsHint': 'Gilt für Ausgaben ohne eigene Absatzgliederung (Luther 1912, KJV, Elberfelder …).',
    'settings.preview': 'Im Anfang war das Wort, und das Wort war bei Gott, und Gott war das Wort.',
    'settings.about.version': 'Version',
    'settings.about.build': 'Inhaltspaket',
    'settings.about.noContent': 'nicht geladen',
    'settings.about.editions': 'Bibelausgaben',
    'settings.about.licensing': 'Lizenzen und Nachweise',
    'settings.about.tagline': 'Bibel und sozinianische Werke studieren – ruhig, schnell, ohne Einrichtung.',
  },
  en: {
    'settings.title': 'Settings',
    'settings.tab.general': 'General',
    'settings.tab.reader': 'Reading',
    'settings.tab.shortcuts': 'Shortcuts',
    'settings.tab.sync': 'Sync',
    'settings.tab.about': 'About',
    'settings.news.englishOnly': 'The change log is kept in English.',
    'settings.language': 'Interface language',
    'settings.theme': 'Appearance',
    'settings.themeAuto': 'Switch automatically',
    'settings.themeAutoOff': 'Off',
    'settings.themeAutoSystem': 'Like the system',
    'settings.themeAutoEvening': 'By time of day',
    'settings.themeAutoHint': 'By time of day: light during the day, the chosen appearance in the evening (this computer’s clock).',
    'settings.evening': 'In the evening',
    'settings.eveningFrom': 'from',
    'settings.eveningTo': 'to',
    'settings.fontSize': 'Text size',
    'settings.zoom': 'Interface zoom',
    'settings.zoomHint': '⌘+ / ⌘− / ⌘0 scale the whole interface.',
    'settings.editions': 'Edition order',
    'settings.editionsHint': 'How Bible editions are listed in version selectors; applies to newly opened panels.',
    'settings.up': 'Move up',
    'settings.down': 'Move down',
    'settings.bible': 'Default Bible',
    'settings.bibleHint': 'Remembered per language: switching the language switches the Bible too.',
    'settings.layout': 'Workspace',
    'settings.layoutReset': 'Reset layout',
    'settings.layoutHint': 'Reopens the study layout with home, Bible and lexicon.',
    'settings.hints': 'Show first steps again',
    'settings.verseNumbers': 'Verse numbers',
    'settings.redLetters': 'Words of Jesus in red',
    'settings.paragraphs': 'Running text instead of verse per line',
    'settings.paragraphsHint': 'Applies to editions without their own paragraphs (Luther 1912, KJV, Elberfelder …).',
    'settings.preview': 'In the beginning was the Word, and the Word was with God, and the Word was God.',
    'settings.about.version': 'Version',
    'settings.about.build': 'Content package',
    'settings.about.noContent': 'not loaded',
    'settings.about.editions': 'Bible editions',
    'settings.about.licensing': 'Licences and attributions',
    'settings.about.tagline': 'Study the Bible and the Socinian works — calm, fast, nothing to set up.',
  },
  pl: {
    'settings.title': 'Ustawienia',
    'settings.tab.general': 'Ogólne',
    'settings.tab.reader': 'Czytanie',
    'settings.tab.shortcuts': 'Skróty',
    'settings.tab.sync': 'Synchronizacja',
    'settings.tab.about': 'O programie',
    'settings.news.englishOnly': 'Lista zmian jest prowadzona tylko po angielsku. W skrócie 0.4.0: synchronizacja przez folder w chmurze, wyszukiwanie gramatyczne z zakresami i analizą trafień, lista słów, atlas biblijny, synopsa, konkordancja tematyczna, pełne leksykony i otwarte dane z licencjami.',
    'settings.language': 'Język interfejsu',
    'settings.theme': 'Wygląd',
    'settings.themeAuto': 'Przełączaj automatycznie',
    'settings.themeAutoOff': 'Wyłączone',
    'settings.themeAutoSystem': 'Jak system',
    'settings.themeAutoEvening': 'Według pory dnia',
    'settings.themeAutoHint': 'Według pory dnia: w dzień jasny, wieczorem wybrany wygląd (zegar tego komputera).',
    'settings.evening': 'Wieczorem',
    'settings.eveningFrom': 'od',
    'settings.eveningTo': 'do',
    'settings.fontSize': 'Rozmiar tekstu',
    'settings.zoom': 'Powiększenie interfejsu',
    'settings.zoomHint': '⌘+ / ⌘− / ⌘0 skalują cały interfejs.',
    'settings.editions': 'Kolejność przekładów',
    'settings.editionsHint': 'Tak przekłady Biblii są wymienione na listach wyboru; dotyczy nowo otwartych paneli.',
    'settings.up': 'W górę',
    'settings.down': 'W dół',
    'settings.bible': 'Domyślna Biblia',
    'settings.bibleHint': 'Zapamiętywana dla każdego języka: zmiana języka zmienia też Biblię.',
    'settings.layout': 'Obszar roboczy',
    'settings.layoutReset': 'Resetuj układ',
    'settings.layoutHint': 'Ponownie otwiera układ Studium ze stroną startową, Biblią i leksykonem.',
    'settings.hints': 'Pokaż ponownie pierwsze kroki',
    'settings.verseNumbers': 'Numery wersetów',
    'settings.redLetters': 'Słowa Jezusa na czerwono',
    'settings.paragraphs': 'Tekst ciągły zamiast wersetu w wierszu',
    'settings.paragraphsHint': 'Dotyczy przekładów bez własnego podziału na akapity (Luter 1912, KJV, Elberfelder …).',
    'settings.preview': 'Na początku było Słowo, a ono Słowo było u Boga, a Bogiem było ono Słowo.',
    'settings.about.version': 'Wersja',
    'settings.about.build': 'Pakiet treści',
    'settings.about.noContent': 'nie wczytano',
    'settings.about.editions': 'Wydania Biblii',
    'settings.about.licensing': 'Licencje i podziękowania',
    'settings.about.tagline': 'Studiuj Biblię i dzieła socyniańskie — spokojnie, szybko, bez konfiguracji.',
  },
});

const LANG_NAMES: Record<UiLang, string> = { de: 'Deutsch', en: 'English', pl: 'Polski' };
const TABS: readonly SettingsTab[] = ['general', 'reader', 'shortcuts', 'sync', 'ai', 'news', 'about'];
/** Settings › Sync, loaded on first open (0.4.0). */
const SyncSettings = lazy(() => import('./sync/SyncSettings'));
const FALLBACK_BIBLES = ['LUT1912', 'ELB1905', 'KJV', 'BSB', 'PLBG'];

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="set-row">
      <div className="set-row-text">
        <div className="set-label">{label}</div>
        {hint && <div className="set-hint">{hint}</div>}
      </div>
      <div className="set-control">{children}</div>
    </div>
  );
}

function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: readonly { value: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="set-seg" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} className={o.value === value ? 'on' : ''} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} className={`set-switch${checked ? ' on' : ''}`} onClick={() => onChange(!checked)}>
      <span />
    </button>
  );
}

function useVersions(): VersionInfo[] {
  const [versions, setVersions] = useState<VersionInfo[]>([]);
  useEffect(() => {
    if (inTauri()) api.listVersions().then(setVersions).catch(() => setVersions([]));
  }, []);
  return versions;
}

function EditionOrder({ bibles, order, onChange }: { bibles: { code: string; title: string }[]; order: string[]; onChange: (codes: string[]) => void }) {
  const t = useT();
  const sorted = sortEditions(bibles, order);
  const move = (i: number, d: -1 | 1) => {
    const codes = sorted.map((b) => b.code);
    const j = i + d;
    if (j < 0 || j >= codes.length) return;
    [codes[i], codes[j]] = [codes[j]!, codes[i]!];
    onChange(codes);
  };
  return (
    <ol className="set-order">
      {sorted.map((b, i) => (
        <li key={b.code}>
          <span>{b.title}</span>
          <button type="button" className="set-step" aria-label={`${t('settings.up')}: ${b.title}`} disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
          <button type="button" className="set-step" aria-label={`${t('settings.down')}: ${b.title}`} disabled={i === sorted.length - 1} onClick={() => move(i, 1)}>↓</button>
        </li>
      ))}
    </ol>
  );
}

const AUTO_LABEL = { off: 'settings.themeAutoOff', system: 'settings.themeAutoSystem', evening: 'settings.themeAutoEvening' } as const;

function General({ versions }: { versions: VersionInfo[] }) {
  const t = useT();
  const s = useSettings(useShallow((st) => ({ defaultVersion: st.defaultVersion, editionOrder: st.editionOrder, evening: st.evening, fontSize: st.fontSize, hintsDismissed: st.hintsDismissed, scheme: st.scheme, setDefaultVersion: st.setDefaultVersion, setEditionOrder: st.setEditionOrder, setEvening: st.setEvening, setFontSize: st.setFontSize, setHintsDismissed: st.setHintsDismissed, setScheme: st.setScheme, setThemeMode: st.setThemeMode, setUiLang: st.setUiLang, setZoom: st.setZoom, themeMode: st.themeMode, uiLang: st.uiLang, zoom: st.zoom })));
  const bibles = versions.length > 0 ? versions.filter((v) => !v.protected && !v.module && !v.code.startsWith('M_')) : FALLBACK_BIBLES.map((code) => ({ code, title: code }) as VersionInfo);
  return (
    <>
      <Row label={t('settings.language')}>
        <Segmented label={t('settings.language')} value={s.uiLang} options={UI_LANGS.map((l) => ({ value: l, label: LANG_NAMES[l] }))} onChange={s.setUiLang} />
      </Row>
      <Row label={t('settings.theme')}>
        <Segmented label={t('settings.theme')} value={s.scheme} options={COLOR_SCHEMES.map((c) => ({ value: c, label: t(`app.theme.${c}`) }))} onChange={s.setScheme} />
      </Row>
      <Row label={t('settings.themeAuto')} hint={t('settings.themeAutoHint')}>
        <Segmented
          label={t('settings.themeAuto')}
          value={s.themeMode === 'system' || s.themeMode === 'evening' ? s.themeMode : 'off'}
          options={(['off', 'system', 'evening'] as const).map((m) => ({ value: m, label: t(AUTO_LABEL[m]) }))}
          onChange={(m) => s.setThemeMode(m === 'off' ? s.scheme : m)}
        />
      </Row>
      {s.themeMode === 'evening' && (
        <Row label={t('settings.evening')}>
          <div className="set-evening">
            <Segmented
              label={t('settings.evening')}
              value={s.evening.scheme}
              options={COLOR_SCHEMES.filter((c) => c !== 'light').map((c) => ({ value: c, label: t(`app.theme.${c}`) }))}
              onChange={(scheme) => s.setEvening({ scheme })}
            />
            <label>
              {t('settings.eveningFrom')}{' '}
              <input type="time" value={clockText(s.evening.start)} onChange={(e) => { const m = clockMinutes(e.target.value); if (m != null) s.setEvening({ start: m }); }} />
            </label>
            <label>
              {t('settings.eveningTo')}{' '}
              <input type="time" value={clockText(s.evening.end)} onChange={(e) => { const m = clockMinutes(e.target.value); if (m != null) s.setEvening({ end: m }); }} />
            </label>
          </div>
        </Row>
      )}
      <Row label={t('settings.zoom')} hint={t('settings.zoomHint')}>
        <div className="set-font">
          <input type="range" min={ZOOM_MIN} max={ZOOM_MAX} step={ZOOM_STEP} value={s.zoom} aria-label={t('settings.zoom')} onChange={(e) => s.setZoom(Number(e.target.value))} />
          <button type="button" className="set-num" title={t('action.zoomReset')} onClick={() => s.setZoom(1)}>{zoomLabel(s.zoom)}</button>
        </div>
      </Row>
      <Row label={t('settings.fontSize')}>
        <div className="set-font">
          <button type="button" className="set-step" aria-label={t('action.fontSmaller')} onClick={() => s.setFontSize(s.fontSize - 1)}>A−</button>
          <input type="range" min={12} max={32} value={s.fontSize} aria-label={t('settings.fontSize')} onChange={(e) => s.setFontSize(Number(e.target.value))} />
          <button type="button" className="set-step" aria-label={t('action.fontBigger')} onClick={() => s.setFontSize(s.fontSize + 1)}>A+</button>
          <button type="button" className="set-num" title={t('action.fontReset')} onClick={() => s.setFontSize(FONT_SIZE_DEFAULT)}>{s.fontSize}</button>
        </div>
      </Row>
      <Row label={t('settings.bible')} hint={t('settings.bibleHint')}>
        <select value={s.defaultVersion} aria-label={t('settings.bible')} onChange={(e) => s.setDefaultVersion(e.target.value)}>
          <VersionOptions versions={bibles} label={(v) => `${v.title}${v.code === DEFAULT_BIBLE[s.uiLang] ? ' ★' : ''}`} />
        </select>
      </Row>
      <Row label={t('settings.editions')} hint={t('settings.editionsHint')}>
        <EditionOrder bibles={bibles} order={s.editionOrder} onChange={s.setEditionOrder} />
      </Row>
      <Row label={t('panel.modules')} hint={t('modules.settingsHint')}>
        <button type="button" className="set-button" onClick={() => runAction('modules')}>{t('modules.manage')}</button>
      </Row>
      <div className="set-group-title">{t('settings.layout')}</div>
      <Row label={t('settings.layoutReset')} hint={t('settings.layoutHint')}>
        <button type="button" className="set-button" onClick={() => runAction('layout-reset')}>{t('settings.layoutReset')}</button>
      </Row>
      <Row label={t('settings.hints')}>
        <button type="button" className="set-button" onClick={() => s.setHintsDismissed(false)} disabled={!s.hintsDismissed}>{t('action.hints')}</button>
      </Row>
      <QuickSettingsSection />
      <MirrorSettings />
    </>
  );
}

function Reader() {
  const t = useT();
  const s = useSettings(useShallow((st) => ({ fontSize: st.fontSize, paragraphs: st.paragraphs, redLetters: st.redLetters, setReaderOption: st.setReaderOption, sympathetic: st.sympathetic, verseNumbers: st.verseNumbers })));
  return (
    <>
      <Row label={t('settings.verseNumbers')}>
        <Toggle label={t('settings.verseNumbers')} checked={s.verseNumbers} onChange={(v) => s.setReaderOption('verseNumbers', v)} />
      </Row>
      <Row label={t('settings.redLetters')}>
        <Toggle label={t('settings.redLetters')} checked={s.redLetters} onChange={(v) => s.setReaderOption('redLetters', v)} />
      </Row>
      <Row label={t('settings.sympathetic')} hint={t('settings.sympatheticHint')}>
        <Toggle label={t('settings.sympathetic')} checked={s.sympathetic} onChange={(v) => s.setReaderOption('sympathetic', v)} />
      </Row>
      <Row label={t('settings.paragraphs')} hint={t('settings.paragraphsHint')}>
        <Toggle label={t('settings.paragraphs')} checked={s.paragraphs} onChange={(v) => s.setReaderOption('paragraphs', v)} />
      </Row>
      <div className="set-preview" style={{ fontSize: s.fontSize }}>
        {s.verseNumbers && <sup>1</sup>}
        {t('settings.preview')}
      </div>
      <ReadingAppearance />
      <CiteSettings />
      <SpeechSettings />
    </>
  );
}

function Shortcuts() {
  return <ShortcutList />;
}

/** Inline markdown: **bold**, `code`, [text](link) → text. */
function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /\*\*(.+?)\*\*|`([^`]+)`|\[([^\]]+)\]\([^)]*\)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1]) out.push(<strong key={m.index}>{m[1]}</strong>);
    else if (m[2]) out.push(<code key={m.index}>{m[2]}</code>);
    else out.push(m[3]);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Minimal markdown for LICENSING.md: headings, paragraphs, lists, tables, quotes. */
export function Markdown({ source }: { source: string }) {
  const blocks: ReactNode[] = [];
  const lines = source.split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i += 1;
      continue;
    }
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    if (h) {
      const level = h[1]!.length;
      blocks.push(level === 1 ? <h3 key={i}>{inline(h[2]!)}</h3> : <h4 key={i}>{inline(h[2]!)}</h4>);
      i += 1;
    } else if (line.startsWith('|')) {
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.startsWith('|')) {
        if (!/^\|[\s:|-]+\|$/.test(lines[i]!.trim())) rows.push(lines[i]!.split('|').slice(1, -1).map((c) => c.trim()));
        i += 1;
      }
      blocks.push(
        <table key={i}>
          <tbody>
            {rows.map((r, n) => (
              <tr key={n}>{r.map((c, k) => (n === 0 ? <th key={k}>{inline(c)}</th> : <td key={k}>{inline(c)}</td>))}</tr>
            ))}
          </tbody>
        </table>,
      );
    } else if (/^[-*]\s/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s/.test(lines[i]!)) items.push(lines[i++]!.replace(/^[-*]\s+/, ''));
      blocks.push(
        <ul key={i}>
          {items.map((it, n) => (
            <li key={n}>{inline(it)}</li>
          ))}
        </ul>,
      );
    } else {
      const para: string[] = [];
      while (i < lines.length && lines[i]!.trim() && !/^(#|\||[-*]\s)/.test(lines[i]!)) para.push(lines[i++]!.replace(/^>\s?/, ''));
      const text = para.join(' ');
      // A paragraph that is only a link ("[Deutsch](LICENSING.de.md)") points to the other language.
      if (!/^\[[^\]]+\]\([^)]*\)$/.test(text.trim())) blocks.push(<p key={i}>{inline(text)}</p>);
    }
  }
  return <div className="set-md">{blocks}</div>;
}

/** The CHANGELOG is kept in English: in DE/PL a short note in the UI language comes first. */
export function News() {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  return (
    <>
      {uiLang !== 'en' && (
        <p className="set-hint" role="note">
          {t('settings.news.englishOnly')}
        </p>
      )}
      <div lang="en">
        <Markdown source={changelog} />
      </div>
    </>
  );
}

function About({ versions }: { versions: VersionInfo[] }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [status, setStatus] = useState<ContentStatus | null>(null);
  useEffect(() => {
    if (inTauri()) api.contentStatus().then(setStatus).catch(() => setStatus(null));
  }, []);
  return (
    <div className="set-about">
      <div className="set-about-head">
        <span className="set-about-band" aria-hidden />
        <div>
          <div className="set-about-name">{t('app.name')}</div>
          <div className="set-hint">{t('settings.about.tagline')}</div>
        </div>
      </div>
      <dl className="set-facts">
        <dt>{t('settings.about.version')}</dt>
        <dd>{APP_VERSION}</dd>
        <dt>{t('settings.about.build')}</dt>
        <dd>{status?.ok && status.buildId ? <code>{status.buildId}</code> : t('settings.about.noContent')}</dd>
      </dl>
      {status?.openData === 'pending' && <p className="set-hint">{t('content.openPending')}</p>}
      {status?.openData === 'unavailable' && (
        <p className="set-hint" role="status">
          {t('content.openUnavailable')}
          {status.openDataError ? <code className="set-about-reason">{status.openDataError}</code> : null}
        </p>
      )}
      <UpdateSettings />
      <div className="set-group-title">{t('log.about.title')}</div>
      <div className="set-row">
        <div className="set-row-text">
          <div className="set-hint">{t('log.about.hint')}</div>
        </div>
        <div className="set-control set-actions">
          <button type="button" className="set-button" onClick={showLog}>
            {t('log.hint.show')}
          </button>
          <button type="button" className="set-button" disabled={!inTauri()} onClick={() => void reportProblem()}>
            {t('log.report')}
          </button>
        </div>
      </div>
      {versions.length > 0 && (
        <>
          <div className="set-group-title">{t('settings.about.editions')}</div>
          <table className="set-editions">
            {groupByLanguage(versions.filter((v) => !v.module), uiLang).map((g) => (
              <tbody key={g.lang}>
                <tr className="set-editions-lang">
                  <th colSpan={2}>{g.name}</th>
                </tr>
                {g.versions.map((v) => (
                  <tr key={v.code}>
                    <th>
                      {v.title}
                      <div className="set-hint">{v.code}</div>
                    </th>
                    <td>
                      {v.license}
                      {v.attribution && v.attribution !== v.license ? <div className="set-hint">{v.attribution}</div> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </>
      )}
      <ModuleLicenses />
      <div className="set-group-title">{t('tc.attribution')}: STEPBible</div>
      <p className="set-hint">{STEPBIBLE_ATTRIBUTION[uiLang]}</p>
      <OpenDataLicenses />
      <div className="set-group-title">{t('settings.about.licensing')}</div>
      <Markdown source={uiLang === 'de' ? licensingDe : licensingEn} />
    </div>
  );
}

export function SettingsDialog() {
  const t = useT();
  const tab = useUi((s) => s.settings);
  const open = useUi((s) => s.openSettings);
  const close = useUi((s) => s.closeSettings);
  const versions = useVersions();
  const dialog = useRef<HTMLDivElement>(null);
  useDialogFocus(dialog, !!tab, { onClose: close, modal: true });

  useEffect(() => {
    if (!tab) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tab, close]);

  if (!tab) return null;
  return (
    // a11y-ignore: backdrop click closes; Esc does the same by keyboard
    <div className="set-backdrop" onMouseDown={close}>
      <div ref={dialog} className="set-dialog" role="dialog" aria-modal="true" aria-label={t('settings.title')} onMouseDown={(e) => e.stopPropagation()}>
        <nav className="set-nav" aria-label={t('settings.title')}>
          <div className="set-nav-title">{t('settings.title')}</div>
          {TABS.map((id) => (
            <button key={id} type="button" className={id === tab ? 'on' : ''} aria-current={id === tab} onClick={() => open(id)}>
              {t(`settings.tab.${id}`)}
            </button>
          ))}
        </nav>
        <section className="set-body">
          <header className="set-head">
            <h2>{t(`settings.tab.${tab}`)}</h2>
            <button type="button" className="icon-btn" aria-label={t('app.close')} title={`${t('app.close')} (Esc)`} onClick={close}>
              <X size={16} />
            </button>
          </header>
          <div className="set-scroll">
            <PanelBoundary key={tab}>
            {tab === 'general' && <General versions={versions} />}
            {tab === 'reader' && <Reader />}
            {tab === 'shortcuts' && <Shortcuts />}
            {tab === 'sync' && (
              <Suspense fallback={null}>
                <SyncSettings />
              </Suspense>
            )}
            {tab === 'ai' && <McpSettings />}
            {tab === 'news' && <News />}
            {tab === 'about' && <About versions={versions} />}
            </PanelBoundary>
          </div>
        </section>
      </div>
    </div>
  );
}
