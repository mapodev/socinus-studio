/**
 * Whether a dock panel is on screen. Background tabs stay mounted; heavy panels use this to skip
 * loads while hidden and catch up when shown again.
 */
import { useEffect, useState } from 'react';
import type { DockviewPanelApi } from 'dockview-react';

type VisibilityApi = Pick<DockviewPanelApi, 'isVisible' | 'onDidVisibilityChange'>;

// Partial api objects (tests, previews) count as visible.
const isShown = (api: VisibilityApi) => api.isVisible !== false;

export function usePanelVisible(api: VisibilityApi): boolean {
  const [visible, setVisible] = useState(() => isShown(api));
  useEffect(() => {
    setVisible(isShown(api));
    const d = api.onDidVisibilityChange?.((e) => setVisible(e.isVisible));
    return () => d?.dispose();
  }, [api]);
  return visible;
}
