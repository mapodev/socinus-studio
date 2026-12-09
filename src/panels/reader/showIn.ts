/**
 * "Show in …" (F11): one click shows the same passage in another edition, typically another
 * language (Luther 1912 → Biblia Warszawska). The chosen edition is remembered in the settings
 * (`targetEdition`, undoable through `recordSettingsChange`); the edition a reader came from is
 * kept in its panel parameters (`showInFrom`) so that the same button leads back.
 */
import type { VersionInfo } from '../../ipc/api';
import type { UiLang } from '../../app/i18n';
import { useLinks, useSettings, type LinkGroup, type Passage } from '../../app/store';
import { recordSettingsChange } from '../../app/undo';
import { getDockApi, openPanel } from '../../app/workspaceApi';

type Edition = Pick<VersionInfo, 'code' | 'lang' | 'protected'>;

/**
 * The edition the button offers while `current` is shown: the remembered target, the edition the
 * reader came from (while it shows the target), else a default Bible of another language (UI
 * language first), else any free edition of another language. Null if there is none.
 */
export function showInOffer(
  current: string,
  target: string,
  from: string | undefined,
  versions: readonly Edition[],
  defaults: readonly string[],
): string | null {
  const byCode = new Map(versions.map((v) => [v.code, v]));
  const usable = (code: string | undefined): code is string => !!code && code !== current && byCode.has(code);
  if (usable(target)) return target;
  if (usable(from)) return from;
  const lang = byCode.get(current)?.lang;
  for (const code of defaults) if (usable(code) && byCode.get(code)!.lang !== lang) return code;
  return versions.find((v) => v.code !== current && v.lang !== lang && !v.protected)?.code ?? null;
}

/** Default Bibles to offer, the UI language's first. */
export function defaultOffers(uiLang: UiLang, bibleByLang: Readonly<Record<UiLang, string>>): string[] {
  return [...new Set([bibleByLang[uiLang], bibleByLang.de, bibleByLang.pl, bibleByLang.en])];
}

/** Remembers `code` as the "show in" edition (one undo step; repeated changes coalesce). */
export function rememberTarget(code: string): void {
  if (useSettings.getState().targetEdition === code) return;
  recordSettingsChange('undo.lookup.target', () => useSettings.getState().setTargetEdition(code), 'lookup.target');
}

/**
 * Shows `passage` in `version` in the reader of `group` (the first reader if none is linked to
 * it; a new one if there is no reader).
 */
export function openInReader(version: string, passage: Passage, group: LinkGroup | null): void {
  if (group) useLinks.getState().setPassage(group, passage);
  const readers = getDockApi()?.panels.filter((p) => p.api.component === 'reader') ?? [];
  const reader = readers.find((p) => (p.params?.group ?? null) === group) ?? readers[0];
  if (reader) {
    reader.api.updateParameters({ ...(reader.params ?? {}), version, mode: 'read', ...(group ? {} : { passage }) });
    reader.api.setActive();
  } else {
    openPanel('reader', group ? { version, group } : { version, group: null, passage });
  }
}
