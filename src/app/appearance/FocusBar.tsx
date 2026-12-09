/**
 * The thin bar of focus mode: hidden at the top edge, it slides in when the mouse reaches the edge
 * (or a key moves focus into it) and offers text size and exit. On macOS in a window the strip
 * is as tall as the traffic lights and drags the window; on Windows and Linux it also brings back
 * the window controls (the top bar that holds them is hidden).
 */
import type { ReactNode } from 'react';
import { X } from 'lucide-react';
import { formatKeys } from '../actions';
import { useT } from '../i18n';
import { useSettings } from '../store';
import { recordSettingsChange } from '../undo';
import { exitFocus, useFocusMode } from './focusMode';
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
  if (!active) return null;
  return (
    <div className={`fm-zone${macWindowed ? ' mac' : ''}`} data-tauri-drag-region>
      <div className="fm-bar" role="toolbar" aria-label={t('focus.bar')}>
        <button type="button" className="set-step" aria-label={t('action.fontSmaller')} title={t('action.fontSmaller')} onClick={() => fontStep(-1)}>A−</button>
        <span className="fm-size">{fontSize}</span>
        <button type="button" className="set-step" aria-label={t('action.fontBigger')} title={t('action.fontBigger')} onClick={() => fontStep(1)}>A+</button>
        <button type="button" className="fm-exit" title={`${t('focus.exit')} (Esc · ${formatKeys('mod+alt+f')})`} onClick={() => void exitFocus()}>
          <X size={14} aria-hidden />
          <span>{t('focus.exit')}</span>
        </button>
      </div>
      {controls}
    </div>
  );
}
