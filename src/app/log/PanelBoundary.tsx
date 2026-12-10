/**
 * Error boundary around every panel (V031-PLAN P1): a panel that throws while rendering shows a
 * short notice with "Show Log" and "Try Again" instead of taking the whole window down, and the
 * error goes to the app log (message and component frames, no props or state).
 */
import { Component, type ErrorInfo, type FunctionComponent, type ReactNode } from 'react';
import { useT } from '../i18n';
import { logUiError } from './forward';
import { showLog } from './report';
import './log.css';

function Crashed({ onRetry }: { onRetry: () => void }) {
  const t = useT();
  return (
    <div className="panel panel-crashed" role="alert">
      <p className="panel-crashed-title">{t('log.panelCrashed')}</p>
      <p className="panel-crashed-hint">{t('log.panelCrashedHint')}</p>
      <div className="panel-crashed-actions">
        <button type="button" onClick={showLog}>
          {t('log.hint.show')}
        </button>
        <button type="button" className="primary" onClick={onRetry}>
          {t('log.panelRetry')}
        </button>
      </div>
    </div>
  );
}

export class PanelBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // The first code frames, then the first components (which panel).
    const code = (error.stack ?? '').split('\n').filter((l) => l.trim() && !l.includes(error.message)).slice(0, 3);
    const components = (info.componentStack ?? '').split('\n').filter((l) => l.trim()).slice(0, 2);
    logUiError('react', error, [...code, ...components].join('\n'));
  }

  render(): ReactNode {
    return this.state.failed ? <Crashed onRetry={() => this.setState({ failed: false })} /> : this.props.children;
  }
}

/** `Panel` wrapped in a [`PanelBoundary`]. */
export function withBoundary<P extends object>(Panel: FunctionComponent<P>): FunctionComponent<P> {
  const Wrapped = (props: P) => (
    <PanelBoundary>
      <Panel {...props} />
    </PanelBoundary>
  );
  Wrapped.displayName = `Boundary(${Panel.displayName ?? Panel.name})`;
  return Wrapped;
}
