/** Logic of the meaning tab (search by meaning, verses like this) without React. */
import type { VersionInfo } from '../../ipc/api';
import type { SharedLemma } from '../../ipc/semantic';

/** Languages of the works in the semantic index. */
export const WORK_LANGS = ['de', 'en', 'es', 'fr', 'it', 'nl', 'pl'] as const;

/** Languages with verse vectors. */
const VERSE_LANGS = new Set(['de', 'en', 'pl']);

/** Free editions whose language has verse vectors (protected texts never appear in these lists). */
export function meaningVersions(versions: readonly VersionInfo[]): VersionInfo[] {
  return versions.filter((v) => !v.protected && VERSE_LANGS.has(v.lang) && !v.code.startsWith('M_'));
}

/** Edition to show verses in: the wanted one if usable, else the first of the UI language, else the first. */
export function pickVersion(usable: readonly VersionInfo[], wanted: string | null | undefined, uiLang: string): string | null {
  if (wanted && usable.some((v) => v.code === wanted)) return wanted;
  return usable.find((v) => v.lang === uiLang)?.code ?? usable[0]?.code ?? null;
}

/** Work language for a UI language. */
export function workLangFor(uiLang: string): string {
  return (WORK_LANGS as readonly string[]).includes(uiLang) ? uiLang : 'en';
}

/** "λόγος (G3056)" list of shared original-language words. */
export function sharedLabel(shared: readonly SharedLemma[]): string {
  return shared.map((l) => `${l.lemma ?? ''} (${l.testament === 'OT' ? 'H' : 'G'}${l.strong})`.trim()).join(', ');
}
