/** Helpers shared by the context-menu contributions of the panels. */
import { create } from 'zustand';
import { formatReference, type Lang } from '../../core/bibleref';
import type { Testament } from '../../ipc/api';
import { translate } from '../i18n';
import { LINK_GROUPS, useLinks, useSettings, type LinkGroup, type Passage } from '../store';
import { getDockApi, openPanel } from '../workspaceApi';
import type { DynamicChild, MenuNode, ReaderHost } from './types';

export function refLang(): Lang {
  return useSettings.getState().uiLang === 'en' ? 'en' : 'de';
}

/** "Joh 3,16–18" / "John 3:16–18". */
export function refText(from: number, to = from): string {
  return formatReference(from, to === from ? undefined : to, refLang(), 'short').replace(/(\d)-(\d)/g, '$1–$2');
}

/** "G26" / "H430". */
export function strongLabel(testament: Testament, strong: number): string {
  return `${testament === 'OT' ? 'H' : 'G'}${strong}`;
}

/** Writes free text to the clipboard and confirms in the reader (protected text never comes here). */
export async function copyPlain(text: string, host?: ReaderHost): Promise<void> {
  await navigator.clipboard.writeText(text);
  host?.message(translate(useSettings.getState().uiLang, 'ctx.copied'));
}

/** The passage of a canon range within one chapter. */
export function passageOf(from: number, to = from): Passage {
  const book = Math.floor(from / 1_000_000);
  const chapter = Math.floor((from % 1_000_000) / 1000);
  const verse = from % 1000 || undefined;
  const sameChapter = Math.floor(to / 1000) === Math.floor(from / 1000);
  const verseTo = sameChapter && to % 1000 > (verse ?? 0) ? to % 1000 : undefined;
  return { book, chapter, verse, verseTo };
}

/** Activates a panel of `kind` in link group `group`, or opens one. */
export function openInGroup(kind: string, group: LinkGroup, params: Record<string, unknown> = {}): void {
  const dock = getDockApi();
  const existing = dock?.panels.find((p) => p.api.component === kind && (p.params as { group?: unknown } | undefined)?.group === group);
  if (existing) {
    if (Object.keys(params).length > 0) existing.api.updateParameters({ ...(existing.params ?? {}), ...params });
    existing.api.setActive();
    return;
  }
  openPanel(kind, { ...params, group }, { reuse: false });
}

/** Sets the passage of a link group and shows a panel of `kind` that follows it. */
export function showPassageIn(kind: string, group: LinkGroup, p: Passage, params: Record<string, unknown> = {}): void {
  useLinks.getState().setPassage(group, p);
  openInGroup(kind, group, params);
}

/** Children "Group A/B/C" (the reader's own group first marked). */
export function groupChildren(current: LinkGroup | null, run: (g: LinkGroup) => void): DynamicChild[] {
  const lang = useSettings.getState().uiLang;
  return LINK_GROUPS.map((g) => ({ label: translate(lang, 'ctx.group.item', { g }), checked: g === current, run: () => run(g) }));
}

/** A resolved menu as children of another menu (e.g. the verse menu inside the word menu). */
export function asChildren(nodes: readonly MenuNode[]): DynamicChild[] {
  return nodes.map((n) => (n.type === 'separator' ? 'separator' : { label: n.label, run: n.run, enabled: n.enabled, checked: n.checked, children: n.children ? asChildren(n.children) : undefined }));
}

/** The lemma highlighted in every reader ("Highlight this lemma everywhere"). */
export const useLemmaHighlight = create<{ lemma: { testament: Testament; strong: number } | null; toggle: (testament: Testament, strong: number) => void }>()((set) => ({
  lemma: null,
  toggle: (testament, strong) => set((s) => ({ lemma: s.lemma?.testament === testament && s.lemma.strong === strong ? null : { testament, strong } })),
}));
