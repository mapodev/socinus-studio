/**
 * Synopsis (V040 feature 8): the Gospels in Robertson's 185 sections (1922) or Samuel/Kings and
 * Chronicles in Crockett's 255 (1897), the parallels side by side in one edition, words found in
 * no other column marked, and a switch for the curated Christological differences. Follows the
 * link group: the reader's verse selects its section.
 */
import '../openviews/texts';
import '../openviews/openviews.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Columns3 } from 'lucide-react';
import { inTauri } from '../../ipc/api';
import { openViewsApi, type HarmonyId, type HarmonySection } from '../../ipc/openviews';
import { useLinks, useSettings } from '../../app/store';
import { useT } from '../../app/i18n';
import { errorText } from '../../app/userData';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { christologicalNote, sectionColumns, sectionHas, uniqueStems } from '../openviews/model';
import { Attribution, ColumnVerses, Missing, RefLink, columnTokens, useColumns, useFiltered, useVersions, type ColumnSpec } from '../openviews/shared';
import { FIND_ROOT } from '../../app/find/registry';

const HARMONIES: HarmonyId[] = ['robertson-harmony', 'crockett-harmony'];

export function SynopsisPanel(props: PanelProps) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const defaultVersion = useSettings((s) => s.defaultVersion);
  const [group] = usePanelGroup(props);
  const linked = useLinks((s) => (group ? s.passage[group] : null));
  const p = props.params;
  const harmony: HarmonyId = HARMONIES.includes(p.harmony as HarmonyId) ? (p.harmony as HarmonyId) : 'robertson-harmony';
  const version = typeof p.version === 'string' ? p.version : defaultVersion;
  const marks = p.marks !== false;
  const christology = p.christology === true;
  const selectedId = typeof p.section === 'number' ? p.section : null;
  const setParams = (patch: Record<string, unknown>) => props.api.updateParameters({ ...props.params, ...patch });

  const versions = useVersions();
  const [sections, setSections] = useState<HarmonySection[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');

  useEffect(() => {
    if (!inTauri()) return;
    let live = true;
    setSections(null);
    openViewsApi
      .harmonySections(harmony)
      .then((s) => live && setSections(s))
      .catch((e: unknown) => live && setError(errorText(e, t)));
    return () => {
      live = false;
    };
  }, [harmony, t]);

  // The reader's verse selects its section (the other harmony when the book belongs there).
  const canon = linked?.verse ? linked.book * 1_000_000 + linked.chapter * 1000 + linked.verse : null;
  // The harmony follows the verse only when the verse changes: a harmony the user picked stays
  // (its sections loading must not switch back to the one of the linked verse).
  const followed = useRef<number | null>(null);
  useEffect(() => {
    if (canon == null) return;
    const book = Math.floor(canon / 1_000_000);
    const want: HarmonyId | null = book >= 40 && book <= 43 ? 'robertson-harmony' : book >= 9 && book <= 14 ? 'crockett-harmony' : null;
    const moved = followed.current !== canon;
    followed.current = canon;
    if (moved && want && want !== harmony) {
      setParams({ harmony: want, section: null });
      return;
    }
    const hit = sections?.find((s) => sectionHas(s.refs, canon));
    if (hit && hit.id !== selectedId) setParams({ section: hit.id });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- follow only a new verse or loaded sections, not a harmony or section the user picked
  }, [canon, sections]);

  const list = useMemo(() => (sections ?? []).filter((s) => !christology || christologicalNote(s.refs)), [sections, christology]);
  const shown = useFiltered(list, filter, (s) => `${s.no} ${s.title}`);
  const section = sections?.find((s) => s.id === selectedId) ?? null;
  const cols = section ? sectionColumns(harmony, section.refs) : [];
  const specs: ColumnSpec[] = cols.map((c) => ({ key: c.col, version, ranges: c.ranges }));
  const texts = useColumns(specs);
  const tokens = cols.map((c) => columnTokens(texts[c.col]));
  const unique = useMemo(() => uniqueStems(tokens.map((v) => v.flat())), [texts]); // eslint-disable-line react-hooks/exhaustive-deps -- `tokens` is rebuilt every render from `texts`
  const note = section ? christologicalNote(section.refs) : null;
  const vlang = versions.find((v) => v.code === version)?.lang ?? lang;
  const noteLang = lang === 'de' || lang === 'pl' ? lang : 'en';

  return (
    <div className="panel ov-panel">
      <PanelHeader props={props}>
        <Columns3 size={15} aria-hidden />
        <span className="panel-title">{t('panel.synopsis')}</span>
        <div className="ov-segmented" role="group">
          {HARMONIES.map((h) => (
            <button key={h} type="button" className={harmony === h ? 'active' : ''} aria-pressed={harmony === h} onClick={() => setParams({ harmony: h, section: null })}>
              {t(h === 'robertson-harmony' ? 'syn.gospels' : 'syn.kings')}
            </button>
          ))}
        </div>
        <select className="ov-select" aria-label={t('ov.edition')} title={t('ov.edition')} value={version} onChange={(e) => setParams({ version: e.target.value })}>
          {versions
            .filter((v) => !v.module || v.code === version)
            .map((v) => (
              <option key={v.code} value={v.code}>
                {v.short || v.code} · {v.title}
              </option>
            ))}
          {!versions.some((v) => v.code === version) && <option value={version}>{version}</option>}
        </select>
      </PanelHeader>
      <div className="ov-toolbar">
        <label className="ov-check" title={t('ov.marksHint')}>
          <input type="checkbox" checked={marks} onChange={(e) => setParams({ marks: e.target.checked })} />
          {t('ov.marks')}
        </label>
        {harmony === 'robertson-harmony' && (
          <label className="ov-check" title={t('syn.christologyHint')}>
            <input type="checkbox" checked={christology} onChange={(e) => setParams({ christology: e.target.checked })} />
            {t('syn.christology')}
          </label>
        )}
      </div>
      {error && <p className="error ov-message">{error}</p>}
      {sections && sections.length === 0 ? (
        <Missing />
      ) : (
        <div className="ov-split" {...FIND_ROOT}>
          <nav className="ov-nav" aria-label={t('panel.synopsis')}>
            <input className="ov-search wide" type="search" value={filter} placeholder={t('ov.filter')} aria-label={t('ov.filter')} onChange={(e) => setFilter(e.target.value)} />
            {!sections && <p className="muted ov-message">{t('ov.loading')}</p>}
            <ul className="ov-list">
              {shown.map((s, i) => (
                <li key={s.id}>
                  {s.part && s.part !== shown[i - 1]?.part && <p className="ov-part">{s.part}</p>}
                  <button type="button" className={`ov-row${s.id === selectedId ? ' active' : ''}`} onClick={() => setParams({ section: s.id })}>
                    <span className="ov-row-no">{s.no}</span>
                    <span className="ov-row-main">{s.title}</span>
                    {harmony === 'robertson-harmony' && christologicalNote(s.refs) && (
                      <span className="ov-star" title={t('syn.christology')}>
                        ✦
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </nav>
          <article className="ov-detail">
            {!section ? (
              <p className="muted ov-message">{t('syn.pick')}</p>
            ) : (
              <>
                <h2 className="ov-title">
                  {t('syn.section', { no: section.no })} · {section.title}
                </h2>
                {section.notes && <p className="muted small">{t('syn.notes', { notes: section.notes })}</p>}
                {note && <p className="ov-christology">✦ {note.note[noteLang]}</p>}
                <div className="ov-columns" style={{ gridTemplateColumns: `repeat(${Math.max(cols.length, 1)}, minmax(180px, 1fr))` }}>
                  {cols.map((c, i) => (
                    <section key={c.col} className="ov-column">
                      <header className="ov-column-head">
                        <strong>{t(`syn.col.${c.col}`)}</strong>
                        <span className="ov-column-refs">
                          {c.ranges.map(([a, b]) => (
                            <RefLink key={`${a}-${b}`} from={a} to={b} group={group} />
                          ))}
                        </span>
                      </header>
                      <ColumnVerses column={texts[c.col]} tokens={tokens[i] ?? []} marked={marks ? (unique[i] ?? null) : null} lang={vlang} emphasis={christology ? note?.verses : undefined} />
                    </section>
                  ))}
                </div>
              </>
            )}
            <Attribution text={t(harmony === 'robertson-harmony' ? 'syn.attribution.robertson' : 'syn.attribution.crockett')} />
          </article>
        </div>
      )}
    </div>
  );
}
