/** Right column: generate slides from a source, choose style and format, present and export. */
import { useEffect, useState } from 'react';
import { FileDown, Images, Play } from 'lucide-react';
import { formatReference } from '../../core/bibleref';
import { useT } from '../../app/i18n';
import { useLinks, useSettings, type LinkGroup } from '../../app/store';
import { api, inTauri, type MonitorInfo, type VersionInfo } from '../../ipc/api';
import { outlineQueries, parseOutline, parsePassages, slidesFromOutline, slidesFromPassages, SLIDE_FORMATS, SLIDE_STYLES, type Slide, type PassageInput } from './deck';
import { loadPassages, loadWordSlide, refLang } from './build';
import { exportDeck, type ExportKind } from './exporter';
import { SLIDE_COLORS } from './layout';
import { slideLabels, startPresentation } from './presentation';
import { useSlides } from './store';

type SourceTab = 'passage' | 'outline' | 'word';

export function useVersions(): VersionInfo[] {
  const [versions, setVersions] = useState<VersionInfo[]>([]);
  useEffect(() => {
    if (!inTauri()) return;
    api.listVersions().then(setVersions, () => setVersions([]));
  }, []);
  return versions;
}

export function VersionSelect({ value, onChange, versions }: { value: string; onChange: (v: string) => void; versions: VersionInfo[] }) {
  const t = useT();
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={t('slides.version')}>
      {versions.length === 0 && <option value={value}>{value}</option>}
      {versions.map((v) => (
        <option key={v.code} value={v.code}>
          {v.title}
        </option>
      ))}
    </select>
  );
}

export function SourcePane({ group }: { group: LinkGroup | null }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const defaultVersion = useSettings((s) => s.defaultVersion);
  const versions = useVersions();
  const [version, setVersion] = useState(defaultVersion);
  const [tab, setTab] = useState<SourceTab>('passage');
  const [query, setQuery] = useState('');
  const [outline, setOutline] = useState('');
  const [append, setAppend] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [monitors, setMonitors] = useState<MonitorInfo[]>([]);
  const groupPassage = useLinks((s) => (group ? s.passage[group] : null));
  const groupWord = useLinks((s) => (group ? s.word[group] : null));
  const deck = useSlides((s) => s.deck);
  const setStyle = useSlides((s) => s.setStyle);
  const setFormat = useSlides((s) => s.setFormat);
  const setTitle = useSlides((s) => s.setTitle);
  const setSlides = useSlides((s) => s.setSlides);
  const monitor = useSlides((s) => s.monitor);
  const setMonitor = useSlides((s) => s.setMonitor);
  const edition = versions.find((v) => v.code === version);
  const lang = refLang(edition);
  const tauri = inTauri();

  const refreshMonitors = () => {
    if (tauri) api.slidesMonitors().then(setMonitors, () => setMonitors([]));
  };
  useEffect(refreshMonitors, [tauri]);

  const put = (slides: Slide[], title: string) => {
    if (append) {
      setSlides([...deck.slides, ...slides], deck.slides.length);
    } else {
      // Follow the new source unless the user gave the deck a title of their own.
      const first = deck.slides[0];
      const autoTitle = !deck.title || deck.slides.length === 0 || (first?.kind === 'title' && first.title === deck.title);
      setSlides(slides, 0);
      if (autoTitle) setTitle(title);
    }
  };

  const run = async (job: () => Promise<string | null>) => {
    setBusy(true);
    setMessage(null);
    try {
      setMessage(await job());
    } catch (e) {
      setMessage(String(e));
    } finally {
      setBusy(false);
    }
  };

  const fromPassage = (text: string) =>
    run(async () => {
      if (!edition) return t('content.missing');
      const ranges = parsePassages(text, lang);
      if (ranges.length === 0) return t('slides.badPassage');
      const passages = await loadPassages(ranges, edition);
      if (passages.length === 0) return t('slides.noVerses');
      const slides = slidesFromPassages(passages, { outline: t('slides.outline') });
      put(slides, slides[0]?.kind === 'title' ? slides[0].title : text);
      return null;
    });

  const fromOutline = () =>
    run(async () => {
      if (!edition) return t('content.missing');
      const doc = parseOutline(outline, lang);
      const loaded = new Map<string, PassageInput[]>();
      await Promise.all(
        outlineQueries(doc).map(async (q) => {
          loaded.set(q, await loadPassages(parsePassages(q, lang), edition));
        }),
      );
      const slides = slidesFromOutline(doc, loaded, { outline: t('slides.outline') });
      put(slides, doc.title || doc.sections[0]?.heading || '');
      return null;
    });

  const fromWord = () =>
    run(async () => {
      if (!groupWord) return t('slides.noWord');
      const slide = await loadWordSlide(groupWord, uiLang);
      if (!slide) return t('slides.noWord');
      setSlides([...deck.slides, slide], deck.slides.length);
      return null;
    });

  const groupQuery = groupPassage
    ? formatReference(
        groupPassage.book * 1_000_000 + groupPassage.chapter * 1000 + (groupPassage.verse ?? 0),
        groupPassage.book * 1_000_000 + groupPassage.chapter * 1000 + (groupPassage.verseTo ?? groupPassage.verse ?? 999),
        lang,
        'short',
      )
    : '';

  const doExport = (kind: ExportKind) =>
    run(async () => {
      const result = await exportDeck(deck, kind, slideLabels(), { creator: t('slides.wordmark') }, (i, n) =>
        setMessage(t('slides.exporting', { i: Math.min(i + 1, n), n })),
      );
      if (!result) return null;
      return [t('slides.exported', { path: result.path }), result.truncated ? t('slides.exportTruncated') : ''].filter(Boolean).join(' ');
    });

  return (
    <aside className="slides-side">
      <section>
        <h3>{t('slides.source')}</h3>
        <div className="slides-seg" role="tablist">
          {(['passage', 'outline', 'word'] as const).map((k) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>
              {t(`slides.source.${k}`)}
            </button>
          ))}
        </div>
        {tab === 'passage' && (
          <form
            className="slides-form"
            onSubmit={(e) => {
              e.preventDefault();
              void fromPassage(query);
            }}
          >
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('slides.passagePlaceholder')} aria-label={t('slides.source.passage')} />
            <VersionSelect value={version} onChange={setVersion} versions={versions} />
            {group && groupPassage ? (
              <button type="button" className="text-btn" onClick={() => void fromPassage(groupQuery)}>
                {t('slides.fromGroup', { g: group })}: {groupQuery}
              </button>
            ) : (
              <p className="slides-hint">{t('slides.noGroup')}</p>
            )}
            <div className="slides-form-row">
              <label className="slides-check">
                <input type="checkbox" checked={append} onChange={(e) => setAppend(e.target.checked)} /> {t('slides.append')}
              </label>
              <button type="submit" className="primary-btn" disabled={busy || !query.trim()}>
                {t('slides.generate')}
              </button>
            </div>
          </form>
        )}
        {tab === 'outline' && (
          <div className="slides-form">
            <textarea value={outline} onChange={(e) => setOutline(e.target.value)} placeholder={t('slides.outlinePlaceholder')} rows={8} />
            <VersionSelect value={version} onChange={setVersion} versions={versions} />
            <div className="slides-form-row">
              <label className="slides-check">
                <input type="checkbox" checked={append} onChange={(e) => setAppend(e.target.checked)} /> {t('slides.append')}
              </label>
              <button type="button" className="primary-btn" disabled={busy || !outline.trim()} onClick={() => void fromOutline()}>
                {t('slides.generate')}
              </button>
            </div>
          </div>
        )}
        {tab === 'word' && (
          <div className="slides-form">
            {group ? (
              <button type="button" className="primary-btn" disabled={busy} onClick={() => void fromWord()}>
                {t('slides.wordFromGroup', { g: group })}
              </button>
            ) : (
              <p className="slides-hint">{t('slides.noGroup')}</p>
            )}
          </div>
        )}
      </section>

      <section>
        <h3>{t('slides.style')}</h3>
        <div className="slides-styles">
          {SLIDE_STYLES.map((st) => {
            const c = SLIDE_COLORS[st];
            return (
              <button
                key={st}
                type="button"
                className={`slides-style${deck.style === st ? ' active' : ''}`}
                onClick={() => setStyle(st)}
                aria-pressed={deck.style === st}
                title={t(`slides.style.${st}`)}
              >
                <span className="slides-swatch" style={{ background: c.ground, color: c.text }}>
                  <span className="slides-swatch-text">Aa</span>
                  <span className="slides-swatch-band" style={{ background: c.band }} />
                </span>
                <span className="slides-style-name">{t(`slides.style.${st}`)}</span>
              </button>
            );
          })}
        </div>
        <h3>{t('slides.format')}</h3>
        <div className="slides-seg">
          {SLIDE_FORMATS.map((f) => (
            <button key={f} type="button" className={deck.format === f ? 'active' : ''} aria-pressed={deck.format === f} onClick={() => setFormat(f)}>
              {f}
            </button>
          ))}
        </div>
      </section>

      <section>
        <h3>{t('slides.output')}</h3>
        {!tauri && <p className="slides-hint">{t('slides.notInTauri')}</p>}
        <label className="slides-field">
          <span>{t('slides.screen')}</span>
          <select
            value={monitor === null ? 'auto' : String(monitor)}
            onFocus={refreshMonitors}
            onChange={(e) => setMonitor(e.target.value === 'auto' ? null : Number(e.target.value))}
          >
            <option value="auto">{t('slides.screenAuto')}</option>
            {monitors.map((m) => (
              <option key={m.index} value={m.index}>
                {m.name} · {m.width}×{m.height}
                {m.current ? ` · ${t('slides.screenMain')}` : ''}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="primary-btn wide" disabled={!tauri || deck.slides.length === 0} onClick={() => void run(async () => (await startPresentation(), null))}>
          <Play size={15} aria-hidden /> {t('slides.present')}
        </button>
        <div className="slides-form-row">
          <button type="button" className="secondary-btn" disabled={!tauri || busy || deck.slides.length === 0} onClick={() => void doExport('pdf')}>
            <FileDown size={14} aria-hidden /> {t('slides.exportPdf')}
          </button>
          <button type="button" className="secondary-btn" disabled={!tauri || busy || deck.slides.length === 0} onClick={() => void doExport('png')}>
            <Images size={14} aria-hidden /> {t('slides.exportPng')}
          </button>
        </div>
      </section>
      {message && <p className="slides-message" role="status">{message}</p>}
    </aside>
  );
}
