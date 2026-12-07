/** Three-way appearance switch of the top bar: light, dark, black (like the Socinus Bible). */
import { Circle, Moon, Sun } from 'lucide-react';
import type { ReactNode } from 'react';
import type { ColorScheme } from '../theme/theme';
import { useT } from './i18n';
import { useSettings } from './store';

const ICONS: Record<ColorScheme, ReactNode> = {
  light: <Sun size={14} />,
  dark: <Moon size={14} />,
  black: <Circle size={13} fill="currentColor" />,
};
const ORDER: readonly ColorScheme[] = ['light', 'dark', 'black'];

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
          title={`${t(`app.theme.${c}`)}${mode === 'system' && c === scheme ? ` · ${t('app.theme.system')}` : ''}`}
          aria-label={t(`app.theme.${c}`)}
          onClick={() => setScheme(c)}
        >
          {ICONS[c]}
        </button>
      ))}
    </div>
  );
}
