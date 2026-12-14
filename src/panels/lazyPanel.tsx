import { lazy, Suspense, type ComponentType, type FunctionComponent } from 'react';
import type { PanelProps } from './registry';

/**
 * Panels outside the start layout (home, reader, lexicon) load on first use: a smaller start bundle
 * and fewer modules before the first chapter is readable (cold-start budget, FEATURES D5).
 */
export function lazyPanel(load: () => Promise<{ default: ComponentType<PanelProps> }>): FunctionComponent<PanelProps> {
  const Lazy = lazy(load);
  const Panel = (props: PanelProps) => (
    <Suspense fallback={<div className="panel-loading" aria-busy="true" />}>
      <Lazy {...props} />
    </Suspense>
  );
  return Panel;
}
