/**
 * The chosen visual filter, app-wide. It lives in the persisted settings (`sozzini.settings`, field
 * `visualFilter`) without a typed field in `app/store.ts`: the settings store persists its whole
 * state and its merge keeps unknown persisted fields, and `recordSettingsChange` diffs every data
 * field, so a change is one undoable settings step (⌘Z) like any other setting.
 */
import { useSettings } from '../../../app/store';
import { recordSettingsChange } from '../../../app/undo';
import { presetOf, type PresetId } from './presets';
import './texts';

interface WithFilter {
  visualFilter?: unknown;
}
type SettingsPatch = Partial<ReturnType<typeof useSettings.getState>>;

/** The active preset, or null when no filter is on. */
export function useVisualFilter(): PresetId | null {
  return useSettings((s) => presetOf((s as WithFilter).visualFilter));
}

export function setVisualFilter(preset: PresetId | null): void {
  // The first change needs a stored "off" to return to (an absent field would be missing from the undo patch).
  if (!('visualFilter' in useSettings.getState())) useSettings.setState({ visualFilter: null } as WithFilter as SettingsPatch);
  recordSettingsChange('undo.vfilter.set', () => useSettings.setState({ visualFilter: preset } as WithFilter as SettingsPatch));
}
