/**
 * `<option>`s of a version selector, grouped by language (`<optgroup>` with the native language name).
 */
import { groupByLanguage } from '../core/editions';
import { useSettings } from './store';

interface Version {
  code: string;
  title: string;
  lang?: string;
}

export function VersionOptions<V extends Version>({ versions, label = (v) => v.title }: { versions: readonly V[]; label?: (v: V) => string }) {
  const uiLang = useSettings((s) => s.uiLang);
  const groups = groupByLanguage(versions, uiLang);
  const options = (list: readonly V[]) =>
    list.map((v) => (
      <option key={v.code} value={v.code}>
        {label(v)}
      </option>
    ));
  if (groups.length < 2) return <>{options(versions)}</>;
  return (
    <>
      {groups.map((g) => (
        <optgroup key={g.lang} label={g.name}>
          {options(g.versions)}
        </optgroup>
      ))}
    </>
  );
}
