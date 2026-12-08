/** Appearance switch of the top bar: light, cream (evening), dark, black. */
import { Circle, Moon, Sun, Sunset } from 'lucide-react';
import type { ReactNode } from 'react';
import type { ColorScheme } from '../theme/theme';
import { COLOR_SCHEMES } from '../theme/colors';
import { useT } from './i18n';
import { useSettings } from './store';

const ICONS: Record<ColorScheme, ReactNode> = {
  light: <Sun size={14} />,
  cream: <Sunset size={14} />,
  dark: <Moon size={14} />,
  black: <Circle size={13} fill="currentColor" />,
};
const ORDER: readonly ColorScheme[] = COLOR_SCHEMES;

export function ThemeSwitch() {
  const t = useT();
  const scheme = useSettings((s) => s.scheme);
  const mode = useSettings((s) => s.themeMode);
  const setScheme = useSettings((s) => s.setScheme);
  return (
    <div className="theme-switch" role="radiogroup" aria-label={t('settings.theme')}>
      {ORDER.map((c) => (
        <button
          key={c}
          type="button"
          role="radio"
          aria-checked={c === scheme}
          title={`${t(`app.theme.${c}`)}${(mode === 'system' || mode === 'evening') && c === scheme ? ` · ${t(`app.theme.${mode}`)}` : ''}`}
          aria-label={t(`app.theme.${c}`)}
          onClick={() => setScheme(c)}
        >
          {ICONS[c]}
        </button>
      ))}
    </div>
  );
}
