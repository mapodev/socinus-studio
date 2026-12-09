/** Labels and opening of bookmark and visit anchors (shared by both tabs of the panel). */
import { useEffect, useState } from 'react';
import { api, inTauri, type Anchor, type VersionInfo, type WorkInfo } from '../../ipc/api';
import type { UiLang } from '../../app/i18n';
import type { LinkGroup } from '../../app/store';
import { useLinks } from '../../app/store';
import { anchorLabel, anchorPassage } from '../../app/userData';
import { openPanel, openWork } from '../../app/workspaceApi';

export interface Catalog {
  works: WorkInfo[];
  versions: VersionInfo[];
}

/** Works and editions (for work titles and the protection of previews); loaded once per panel. */
export function useCatalog(): Catalog {
  const [catalog, setCatalog] = useState<Catalog>({ works: [], versions: [] });
  useEffect(() => {
    if (!inTauri()) return;
    let alive = true;
    void Promise.all([api.listWorks().catch(() => []), api.listVersions().catch(() => [])]).then(([works, versions]) => {
      if (alive) setCatalog({ works, versions });
    });
    return () => {
      alive = false;
    };
  }, []);
  return catalog;
}

/** Reference as shown: Bible reference in the UI language, or the work title. */
export function anchorTitle(a: Anchor, lang: UiLang, works: readonly WorkInfo[]): string {
  if (a.type === 'work') {
    const w = works.find((x) => x.slug === a.workSlug && x.lang === a.lang);
    if (w) return w.title;
  }
  return anchorLabel(a, lang);
}

/** A preview may be resolved only for free Bible text (protected anchors show the reference only). */
export function previewable(a: Anchor, defaultVersion: string, versions: readonly VersionInfo[]): boolean {
  if (a.type !== 'bible') return false;
  const v = versions.find((x) => x.code === (a.version ?? defaultVersion));
  return v != null && !v.protected;
}

/** Shows the anchor in the linked reader (Bible) or the work reader. */
export function openAnchor(a: Anchor, group: LinkGroup | null, works: readonly WorkInfo[]): void {
  if (a.type === 'bible') {
    useLinks.getState().setPassage(group ?? 'A', anchorPassage(a));
    openPanel('reader', a.version ? { version: a.version } : {}, { reuse: true });
    return;
  }
  const w = works.find((x) => x.slug === a.workSlug && x.lang === a.lang);
  if (w) openWork(w.id, a.blockId);
}
