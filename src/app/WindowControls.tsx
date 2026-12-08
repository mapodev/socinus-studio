/**
 * Custom window chrome. macOS keeps its traffic lights (overlay title bar, tauri.conf.json); Windows
 * and Linux run undecorated (tauri.windows/linux.conf.json) and get these controls at the right end
 * of the top bar. Resizing at the edges of an undecorated window is handled by Tauri itself.
 */
import { useEffect, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Copy, Minus, Square, X } from 'lucide-react';
import { useT } from './i18n';

export interface WindowState {
  maximized: boolean;
  fullscreen: boolean;
}

const inTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

/** Maximized (restore icon) and fullscreen (no traffic-light inset) state of the main window. */
export function useWindowState(): WindowState {
  const [state, setState] = useState<WindowState>({ maximized: false, fullscreen: false });
  useEffect(() => {
    if (!inTauri) return;
    const win = getCurrentWindow();
    let alive = true;
    const update = async () => {
      const [maximized, fullscreen] = await Promise.all([win.isMaximized(), win.isFullscreen()]);
      if (alive) setState((s) => (s.maximized === maximized && s.fullscreen === fullscreen ? s : { maximized, fullscreen }));
    };
    void update();
    const unlisten = win.onResized(() => void update());
    return () => {
      alive = false;
      void unlisten.then((stop) => stop());
    };
  }, []);
  return state;
}

export function WindowControls({ maximized }: { maximized: boolean }) {
  const t = useT();
  if (!inTauri) return null;
  const win = getCurrentWindow();
  const toggleLabel = t(maximized ? 'window.restore' : 'window.maximize');
  return (
    <div className="window-controls">
      <button type="button" className="window-btn" onClick={() => void win.minimize()} aria-label={t('window.minimize')} title={t('window.minimize')}>
        <Minus size={16} strokeWidth={1.25} />
      </button>
      <button type="button" className="window-btn" onClick={() => void win.toggleMaximize()} aria-label={toggleLabel} title={toggleLabel}>
        {maximized ? <Copy size={13} strokeWidth={1.25} style={{ transform: 'scaleX(-1)' }} /> : <Square size={13} strokeWidth={1.25} />}
      </button>
      <button type="button" className="window-btn window-btn-close" onClick={() => void win.close()} aria-label={t('window.close')} title={t('window.close')}>
        <X size={17} strokeWidth={1.25} />
      </button>
    </div>
  );
}
