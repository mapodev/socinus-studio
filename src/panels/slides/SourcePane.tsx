/**
 * Right column: „Präsentation aus …“ (generators), design (live theme switch with thumbnails),
 * format, presenting and export (vector PDF, handout, PNG).
 */
import { useEffect, useMemo, useState } from 'react';
import { FileDown, Images, Play } from 'lucide-react';
import { formatReference } from '../../core/bibleref';
import { useT } from '../../app/i18n';
import { errorText } from '../../app/userData';
import { useLinks, useSettings, type LinkGroup } from '../../app/store';
import { api, inTauri, userApi, type Collection, type MonitorInfo, type VersionInfo } from '../../ipc/api';
import { VersionOptions } from '../../app/VersionOptions';
import { parseStrong } from '../search/query';
import { outlineQueries, parseCanonRanges, parseOutline, parsePassages, slidesFromOutline, SLIDE_FORMATS, SLIDE_STYLES, type PassageInput, type Slide } from './deck';
import { loadPassages, refLang } from './build';
import { dossierGroups } from './dossiers';
import { exportDeck, type ExportKind } from './exporter';
import { presentFrom, type PresentSource } from './gather';
import { HANDOUT_LAYOUTS, type HandoutLayout } from './pdf';
import { slideLabels, startPresentation } from './presentation';
import { SlideCanvas } from './SlideCanvas';
import { useSlides } from './store';
import { SLIDE_COLORS, THEME_IDS } from './themes';
import './texts.themes';

type GenKind = 'range' | 'compare' | 'guide' | 'topic' | 'word' | 'search' | 'collection' | 'outline';
const GEN_KINDS: readonly GenKind[] = ['range', 'compare', 'guide', 'topic', 'word', 'search', 'collection', 'outline'];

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
      <VersionOptions versions={versions} label={(v) => (v.module ? `${v.title} · ${t('modules.badge')}` : v.title)} />
    </select>
  );
}

/** Thumbnails of all themes with the selected slide (or a title slide), click switches live. */
function ThemePicker({ sample }: { sample: Slide }) {
  const t = useT();
  const deck = useSlides((s) => s.deck);
  const setTheme = useSlides((s) => s.setTheme);
  const setStyle = useSlides((s) => s.setStyle);
  const current = deck.theme ?? 'socinus';
  return (
    <>
      <div className="slides-themes" role="radiogroup" aria-label={t('slides.theme')}>
        {THEME_IDS.map((id) => (
          <button key={id} type="button" role="radio" aria-checked={current === id} className={`slides-theme${current === id ? ' active' : ''}`} onClick={() => setTheme(id)}>
            <SlideCanvas slide={sample} style={deck.style} theme={id} format={deck.format} label={t(`slides.theme.${id}`)} />
            <span className="slides-theme-name">{t(`slides.theme.${id}`)}</span>
          </button>
        ))}
      </div>
      {current === 'socinus' && (
        <div className="slides-colourways" role="radiogroup" aria-label={t('slides.colourway')}>
          <span className="slides-colourways-label">{t('slides.colourway')}</span>
          {SLIDE_STYLES.map((st) => {
            const c = SLIDE_COLORS[st];
            return (
              <button
                key={st}
                type="button"
                role="radio"
                aria-checked={deck.style === st}
                className={`slides-colourway${deck.style === st ? ' active' : ''}`}
                onClick={() => setStyle(st)}
                title={t(`slides.style.${st}`)}
                aria-label={t(`slides.style.${st}`)}
                style={{ background: c.ground, borderRightColor: c.band }}
              />
            );
          })}
        </div>
      )}
    </>
  );
}

export function SourcePane({ group }: { group: LinkGroup | null }) {
  const t = useT();
  const defaultVersion = useSettings((s) => s.defaultVersion);
  const uiLang = useSettings((s) => s.uiLang);
  const versions = useVersions();
  const [version, setVersion] = useState(defaultVersion);
  const [kind, setKind] = useState<GenKind>('range');
  const [query, setQuery] = useState('');
  const [outline, setOutline] = useState('');
  const [topicFilter, setTopicFilter] = useState('');
  const [compareVersions, setCompareVersions] = useState<string[]>([]);
  const [collections, setCollections] = useState<Collection[] | null>(null);
  const [collectionId, setCollectionId] = useState<number | null>(null);
  const [append, setAppend] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [monitors, setMonitors] = useState<MonitorInfo[]>([]);
  const groupPassage = useLinks((s) => (group ? s.passage[group] : null));
  const groupWord = useLinks((s) => (group ? s.word[group] : null));
  const deck = useSlides((s) => s.deck);
  const selected = useSlides((s) => s.selected);
  const setFormat = useSlides((s) => s.setFormat);
  const setTitle = useSlides((s) => s.setTitle);
  const setSlides = useSlides((s) => s.setSlides);
  const monitor = useSlides((s) => s.monitor);
  const setMonitor = useSlides((s) => s.setMonitor);
  const closingUrl = useSlides((s) => s.closingUrl);
  const setClosingUrl = useSlides((s) => s.setClosingUrl);
  const handout = useSlides((s) => s.handout);
  const setHandout = useSlides((s) => s.setHandout);
  const edition = versions.find((v) => v.code === version);
  const lang = refLang(edition);
  const tauri = inTauri();

  const refreshMonitors = () => {
    if (tauri) api.slidesMonitors().then(setMonitors, () => setMonitors([]));
  };
  useEffect(refreshMonitors, [tauri]);

  useEffect(() => {
    if (kind !== 'collection' || collections !== null || !tauri) return;
    userApi.listCollections().then(
      (c) => {
        setCollections(c);
        setCollectionId((id) => id ?? c[0]?.id ?? null);
      },
      () => setCollections([]),
    );
  }, [kind, collections, tauri]);

  const groupQuery = groupPassage
    ? formatReference(
        groupPassage.book * 1_000_000 + groupPassage.chapter * 1000 + (groupPassage.verse ?? 0),
        groupPassage.book * 1_000_000 + groupPassage.chapter * 1000 + (groupPassage.verseTo ?? groupPassage.verse ?? 999),
        lang,
        'short',
      )
    : '';

  const run = async (job: () => Promise<string | null>) => {
    setBusy(true);
    setMessage(t('slides.building'));
    try {
      setMessage(await job());
    } catch (e) {
      setMessage(errorText(e, t));
    } finally {
      setBusy(false);
    }
  };

  const generate = (source: PresentSource | null) => run(async () => (source ? presentFrom(source, { append }) : t('slides.badPassage')));

  const passageSource = (text: string, k: 'range' | 'compare' | 'guide'): PresentSource | null => {
    const ranges = parseCanonRanges(text, lang, uiLang);
    const first = ranges[0];
    if (!first) return null;
    if (k === 'compare') return { kind: 'compare', from: first.from, to: ranges.at(-1)?.to ?? first.to, versions: compareVersions.length >= 2 ? compareVersions : undefined };
    if (k === 'guide') return { kind: 'guide', from: first.from, to: first.to, version };
    return ranges.length === 1 ? { kind: 'range', from: first.from, to: first.to, version } : { kind: 'list', title: text.trim(), ranges, version };
  };

  const fromOutline = () =>
    run(async () => {
      if (!edition) return t('content.missing');
      const doc = parseOutline(outline, lang);
      const loaded = new Map<string, PassageInput[]>();
      await Promise.all(
        outlineQueries(doc).map(async (q) => {
          loaded.set(q, await loadPassages(parsePassages(q, lang, uiLang), edition));
        }),
      );
      const slides = slidesFromOutline(doc, loaded, { outline: t('slides.outline') });
      if (append) setSlides([...deck.slides, ...slides], deck.slides.length);
      else {
        setSlides(slides, 0);
        setTitle(doc.title || doc.sections[0]?.heading || '');
      }
      return null;
    });

  const doExport = (k: ExportKind, layout: HandoutLayout = 0) =>
    run(async () => {
      const result = await exportDeck(deck, k, slideLabels(), { creator: t('slides.wordmark') }, (i, n) => setMessage(t('slides.exporting', { i: Math.min(i + 1, n), n })), {
        handout: layout,
        lang: uiLang,
        handoutLabel: t('slides.handout'),
      });
      if (!result) return null;
      return [t('slides.exported', { path: result.path }), result.truncated ? t('slides.exportTruncated') : ''].filter(Boolean).join(' ');
    });

  const groups = useMemo(() => dossierGroups(uiLang), [uiLang]);
  const filter = topicFilter.trim().toLowerCase();
  const shownGroups = groups
    .map((g) => ({ ...g, dossiers: filter ? g.dossiers.filter((d) => `${d.title} ${d.label}`.toLowerCase().includes(filter)) : g.dossiers }))
    .filter((g) => !filter || g.dossiers.length > 0 || g.title.toLowerCase().includes(filter));

  const sample: Slide = deck.slides[selected] && deck.slides[selected]?.kind !== 'blank'
    ? (deck.slides[selected] as Slide)
    : { id: 'sample', kind: 'title', notes: '', title: deck.title || t(`slides.theme`), subtitle: t('slides.wordmark') };

  const passageForm = (k: 'range' | 'compare' | 'guide') => (
    <form
      className="slides-form"
      onSubmit={(e) => {
        e.preventDefault();
        void generate(passageSource(query, k));
      }}
    >
      <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('slides.passagePlaceholder')} aria-label={t(`slides.from.${k}`)} />
      {k === 'compare' ? (
        <div className="slides-versions">
          {versions.map((v) => {
            const on = compareVersions.includes(v.code);
            return (
              <label key={v.code} className="slides-check">
                <input
                  type="checkbox"
                  checked={on}
                  disabled={!on && compareVersions.length >= 3}
                  onChange={() => setCompareVersions(on ? compareVersions.filter((c) => c !== v.code) : [...compareVersions, v.code])}
                />{' '}
                {v.title}
              </label>
            );
          })}
          <p className="slides-hint">{t('slides.versionsMax')}</p>
        </div>
      ) : (
        <VersionSelect value={version} onChange={setVersion} versions={versions} />
      )}
      {group && groupPassage && (
        <button type="button" className="text-btn" onClick={() => void generate(passageSource(groupQuery, k))}>
          {t('slides.fromGroup', { g: group })}: {groupQuery}
        </button>
      )}
      <p className="slides-hint">{t(`slides.from.${k}.hint`)}</p>
      <div className="slides-form-row">
        <label className="slides-check">
          <input type="checkbox" checked={append} onChange={(e) => setAppend(e.target.checked)} /> {t('slides.append')}
        </label>
        <button type="submit" className="primary-btn" disabled={busy || !query.trim()}>
          {t('slides.generate')}
        </button>
      </div>
    </form>
  );

  const strong = parseStrong(query);

  return (
    <aside className="slides-side">
      <section>
        <h3>{t('slides.from')}</h3>
        <div className="slides-gen" role="tablist">
          {GEN_KINDS.map((k) => (
            <button key={k} type="button" role="tab" aria-selected={kind === k} className={kind === k ? 'active' : ''} onClick={() => setKind(k)}>
              {t(`slides.from.${k}`)}
            </button>
          ))}
        </div>
        {(kind === 'range' || kind === 'compare' || kind === 'guide') && passageForm(kind)}
        {kind === 'topic' && (
          <div className="slides-form">
            <input value={topicFilter} onChange={(e) => setTopicFilter(e.target.value)} placeholder={t('slides.topicFilter')} aria-label={t('slides.from.topic')} />
            <div className="slides-topics">
              {shownGroups.map((g) => (
                <div key={g.id} className="slides-topic-group">
                  <button type="button" className="slides-topic-path" disabled={busy} onClick={() => void generate({ kind: 'topic', groupId: g.id })}>
                    <span className="slides-topic-kicker">{t('slides.topicPath')}</span>
                    {g.title}
                  </button>
                  {g.dossiers.map((d) => (
                    <button key={d.id} type="button" className="slides-topic-item" disabled={busy} onClick={() => void generate({ kind: 'dossier', id: d.id })}>
                      <span className="slides-topic-ref">{d.label}</span> {d.title}
                    </button>
                  ))}
                </div>
              ))}
            </div>
            <label className="slides-check">
              <input type="checkbox" checked={append} onChange={(e) => setAppend(e.target.checked)} /> {t('slides.append')}
            </label>
          </div>
        )}
        {kind === 'word' && (
          <form
            className="slides-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (strong) void generate({ kind: 'word', testament: strong.testament, number: strong.number });
            }}
          >
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('slides.wordPlaceholder')} aria-label={t('slides.from.word')} />
            {group && groupWord && (
              <button type="button" className="text-btn" onClick={() => void generate({ kind: 'word', testament: groupWord.testament, number: groupWord.strong, canonId: groupWord.canonId ?? null })}>
                {t('slides.wordFromGroup', { g: group })}
              </button>
            )}
            <p className="slides-hint">{t('slides.from.word.hint')}</p>
            <div className="slides-form-row">
              <label className="slides-check">
                <input type="checkbox" checked={append} onChange={(e) => setAppend(e.target.checked)} /> {t('slides.append')}
              </label>
              <button type="submit" className="primary-btn" disabled={busy || !strong}>
                {t('slides.generate')}
              </button>
            </div>
          </form>
        )}
        {kind === 'search' && (
          <form
            className="slides-form"
            onSubmit={(e) => {
              e.preventDefault();
              void generate({ kind: 'search', query: query.trim(), version });
            }}
          >
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('slides.searchPlaceholder')} aria-label={t('slides.from.search')} />
            <VersionSelect value={version} onChange={setVersion} versions={versions} />
            <p className="slides-hint">{t('slides.from.search.hint')}</p>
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
        {kind === 'collection' && (
          <div className="slides-form">
            {collections?.length === 0 ? (
              <p className="slides-hint">{t('slides.noCollections')}</p>
            ) : (
              <select value={collectionId ?? ''} onChange={(e) => setCollectionId(Number(e.target.value))} aria-label={t('slides.collectionPick')}>
                {(collections ?? []).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.itemCount})
                  </option>
                ))}
              </select>
            )}
            <div className="slides-form-row">
              <label className="slides-check">
                <input type="checkbox" checked={append} onChange={(e) => setAppend(e.target.checked)} /> {t('slides.append')}
              </label>
              <button
                type="button"
                className="primary-btn"
                disabled={busy || collectionId === null}
                onClick={() => {
                  const c = collections?.find((x) => x.id === collectionId);
                  if (c) void generate({ kind: 'collection', id: c.id, title: c.name });
                }}
              >
                {t('slides.generate')}
              </button>
            </div>
          </div>
        )}
        {kind === 'outline' && (
          <div className="slides-form">
            <textarea value={outline} onChange={(e) => setOutline(e.target.value)} placeholder={t('slides.outlinePlaceholder')} aria-label={t('slides.outlinePlaceholder')} rows={8} />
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
      </section>

      <section>
        <h3>{t('slides.theme')}</h3>
        <ThemePicker sample={sample} />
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
        <label className="slides-field">
          <span>{t('slides.closingUrl')}</span>
          <input value={closingUrl} onChange={(e) => setClosingUrl(e.target.value)} placeholder={t('slides.closingUrlPlaceholder')} inputMode="url" />
        </label>
        <label className="slides-field">
          <span>{t('slides.handout')}</span>
          <select value={handout} onChange={(e) => setHandout(Number(e.target.value) as HandoutLayout)}>
            <option value={0}>{t('slides.handout.none')}</option>
            {HANDOUT_LAYOUTS.map((n) => (
              <option key={n} value={n}>
                {t('slides.handout.n', { n })}
              </option>
            ))}
          </select>
        </label>
        <div className="slides-form-row">
          <button type="button" className="secondary-btn" disabled={!tauri || busy || deck.slides.length === 0} onClick={() => void doExport('pdf', handout)}>
            <FileDown size={14} aria-hidden /> {handout > 0 ? t('slides.exportPdfHandout') : t('slides.exportPdf')}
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
