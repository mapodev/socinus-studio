/**
 * The thin bar of focus mode: hidden at the top edge, it slides in when the mouse reaches the edge
 * (or a key moves focus into it) and offers text size and exit. On macOS in a window the strip
 * is as tall as the traffic lights and drags the window; on Windows and Linux it also brings back
 * the window controls (the top bar that holds them is hidden). "Reading" opens the menu of reading
 * aids (FocusMenu: continuous scroll, reading ruler, typography presets); the bar stays out while
 * it is open.
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { BookOpenText, X } from 'lucide-react';
import { formatKeys } from '../actions';
import { useT } from '../i18n';
import { useSettings } from '../store';
import { recordSettingsChange } from '../undo';
import { exitFocus, useFocusMode } from './focusMode';
import { FocusMenu } from './FocusMenu';
import './texts';
import './appearance.css';

const fontStep = (d: number) =>
  recordSettingsChange('undo.appearance.fontSize', () => {
    const s = useSettings.getState();
    s.setFontSize(s.fontSize + d);
  }, 'setting:fontSize');

export function FocusBar({ macWindowed, controls }: { macWindowed: boolean; controls?: ReactNode }) {
  const t = useT();
  const active = useFocusMode((s) => s.active);
  const fontSize = useSettings((s) => s.fontSize);
  const [menu, setMenu] = useState(false);
  const closeMenu = useCallback(() => setMenu(false), []);
  // Focus mode left with the menu open: it starts closed next time.
  useEffect(() => {
    if (!active) setMenu(false);
  }, [active]);
  if (!active) return null;
  return (
    <div className={`fm-zone${macWindowed ? ' mac' : ''}${menu ? ' open' : ''}`} data-tauri-drag-region>
      <div className="fm-bar" role="toolbar" aria-label={t('focus.bar')}>
        <button type="button" className="set-step" aria-label={t('action.fontSmaller')} title={t('action.fontSmaller')} onClick={() => fontStep(-1)}>A−</button>
        <span className="fm-size">{fontSize}</span>
        <button type="button" className="set-step" aria-label={t('action.fontBigger')} title={t('action.fontBigger')} onClick={() => fontStep(1)}>A+</button>
        <button type="button" className="fm-menu-btn" aria-haspopup="dialog" aria-expanded={menu} title={t('focus.aids')} onClick={() => setMenu((m) => !m)}>
          <BookOpenText size={14} aria-hidden />
          <span>{t('focus.reading')}</span>
        </button>
        <button type="button" className="fm-exit" title={`${t('focus.exit')} (Esc · ${formatKeys('mod+alt+f')})`} onClick={() => void exitFocus()}>
          <X size={14} aria-hidden />
          <span>{t('focus.exit')}</span>
        </button>
        {menu && <FocusMenu onClose={closeMenu} />}
      </div>
      {controls}
    </div>
  );
}
