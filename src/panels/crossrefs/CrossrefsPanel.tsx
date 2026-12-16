/**
 * Cross references (TSK, table `xref`) of the group's verse, grouped by anchor word, with a text
 * preview of the targets in the chosen version. Clicking a reference moves the group there. Above
 * them the user's own cross references (feature A1, marked "Mine", both directions) with
 * "Link to…"; the second tab holds the chains (`params.tab = 'chains'`, `params.chain` = open chain).
 */
import './crossrefs.css';
import '../reader/texts';
import '../modules/texts';
import { versionOption } from '../../ipc/modules';
import { CitedInBooks } from '../modules/CitedIn';
import { useEffect, useMemo, useState } from 'react';
import { api, type VersionInfo } from '../../ipc/api';
import { VersionOptions } from '../../app/VersionOptions';
import { readerApi, type Crossref } from '../../ipc/reader';
import { formatReference } from '../../core/bibleref';
import { useLinks, useSettings } from '../../app/store';
import { useT } from '../../app/i18n';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { errorText } from '../../app/userData';
import { useSettledValue } from '../../app/useSettled';
import { usePanelVisible } from '../usePanelVisible';
import { FIND_ROOT } from '../../app/find/registry';
import { refAttrs } from '../../app/RefHoverCard';
import { OwnLinks } from '../../app/crosslinks/OwnLinks';
import { ChainsView } from '../../app/crosslinks/ChainsView';
import { pairOfPassage } from '../../app/crosslinks/model';

/** Verse steps (held arrow key) settle this long before the references and previews load. */
const SETTLE_MS = 120;

export function refLabel(from: number, to: number, lang: string): string {
  try {
    return formatReference(from, to === from ? undefined : to, lang === 'en' || lang === 'pl' ? lang : 'de', 'short');
  } catch {
    return String(from);
  }
}

export function CrossrefsPanel(props: PanelProps) {
  const t = useT();
  const [group] = usePanelGroup(props);
  const lang = useSettings((s) => s.uiLang);
  const defaultVersion = useSettings((s) => s.defaultVersion);
  const version = (props.params.version as string | undefined) ?? defaultVersion;
  const passage = useLinks((s) => (group ? s.passage[group] : null));
  const setPassage = useLinks((s) => s.setPassage);
  const liveCanon = passage
    ? passage.book * 1_000_000 + passage.chapter * 1000 + (passage.verse ?? 1)
    : ((props.params.canonId as number | undefined) ?? 43001001);
  // Up to 400 previews per verse: a background tab keeps its verse until shown again, and verse
  // steps load once they stop.
  const visible = usePanelVisible(props.api);
  const canon = useSettledValue(liveCanon, SETTLE_MS, !visible);
  const tab = props.params.tab === 'chains' ? 'chains' : 'refs';
  const openChain = (props.params.chain as number | null | undefined) ?? null;
  // own links of the selected range (a verse range of the group, else the verse)
  const own = passage && passage.verse != null && passage.verseTo != null && liveCanon === canon ? pairOfPassage(passage) : ([canon, canon] as [number, number]);

  const [versions, setVersions] = useState<VersionInfo[]>([]);
  const [refs, setRefs] = useState<Crossref[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.listVersions().then(setVersions).catch(() => setVersions([]));
  }, []);
  useEffect(() => {
    let live = true;
    readerApi
      .crossrefs(canon, version, lang)
      .then((r) => {
        if (!live) return;
        setRefs(r);
        setError(null);
      })
      .catch((e) => live && setError(errorText(e, t)));
    return () => {
      live = false;
    };
  }, [canon, version, lang, t]);

  const groups = useMemo(() => {
    // TSK groups by anchor word; imported modules form one group each, labelled with their source.
    const out: { ordinal: number; anchor: string; local: string; en: boolean; source: string | null; items: Crossref[] }[] = [];
    for (const r of refs ?? []) {
      const last = out.at(-1);
      if (last && last.ordinal === r.anchorOrdinal && last.anchor === r.anchorWord && last.source === r.source) last.items.push(r);
      else out.push({ ordinal: r.anchorOrdinal, anchor: r.anchorWord, local: r.anchorLocal, en: r.anchorKind === 'en', source: r.source, items: [r] });
    }
    return out;
  }, [refs]);

  const go = (r: Crossref) => {
    if (!group) return;
    const b = Math.floor(r.targetFrom / 1_000_000);
    const c = Math.floor((r.targetFrom % 1_000_000) / 1000);
    const v = r.targetFrom % 1000;
    const vt = r.targetTo % 1000;
    const sameChapter = Math.floor(r.targetTo / 1000) === Math.floor(r.targetFrom / 1000);
    setPassage(group, { book: b, chapter: c, verse: v, verseTo: sameChapter && vt > v ? vt : undefined });
  };

  return (
    <div className="panel crossrefs">
      <PanelHeader props={props}>
        <span className="panel-title">{t('panel.crossrefs')}</span>
        <select
          className="rd-version"
          aria-label={t('reader.version')}
          title={versions.find((v) => v.code === version)?.title}
          value={version}
          onChange={(e) => props.api.updateParameters({ ...props.params, version: e.target.value })}
        >
          <VersionOptions versions={versions} label={(v) => versionOption(v, t('modules.badge'))} />
        </select>
      </PanelHeader>
      <div className="xr-body" {...FIND_ROOT}>
        <div className="xr-tabs" role="tablist" aria-label={t('panel.crossrefs')}>
          {(['refs', 'chains'] as const).map((k) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} className={`xr-tab-${k}`} onClick={() => props.api.updateParameters({ ...props.params, tab: k })}>
              {t(`chain.tab.${k}`)}
            </button>
          ))}
        </div>
        {tab === 'chains' ? (
          <ChainsView current={own} group={group} chainId={openChain} onOpen={(id) => props.api.updateParameters({ ...props.params, tab: 'chains', chain: id })} />
        ) : (
          <>
            <div className="xr-head">{refLabel(own[0], own[1], lang)}</div>
            <OwnLinks from={own[0]} to={own[1]} group={group} />
            <div className="xr-sub">{refs ? t('crossrefs.count', { n: refs.length }) : t('reader.loading')}</div>
            {error && <p className="error">{error}</p>}
            {refs && refs.length === 0 && <p className="muted">{t('crossrefs.empty')}</p>}
            {groups.map((g, gi) => (
              <div key={gi} className="xr-group">
                {g.source != null ? (
                  <div className="xr-anchor">{t('xref.source', { source: g.source })}</div>
                ) : (
                  <div className="xr-anchor" lang={g.en ? 'en' : undefined} title={g.local !== g.anchor ? g.anchor : undefined}>
                    “{g.local}”
                    {g.en && <span className="xr-ver">EN</span>}
                  </div>
                )}
                {g.items.map((r, i) => (
                  <button key={i} type="button" className="xr-item" onClick={() => go(r)} {...refAttrs(r.targetFrom, r.targetTo, group)}>
                    <span className="xr-ref">{refLabel(r.targetFrom, r.targetTo, lang)}</span>
                    {r.previewVersion !== version && <span className="xr-ver">{r.previewVersion}</span>}
                    <div className="xr-preview">{r.preview}</div>
                  </button>
                ))}
              </div>
            ))}
            <CitedInBooks canonId={canon} className="xr-cited" />
            {refs && refs.some((r) => r.source == null) && <p className="xr-credit">{t('crossrefs.credit')}</p>}
          </>
        )}
      </div>
    </div>
  );
}
