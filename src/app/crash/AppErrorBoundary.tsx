/**
 * The window's last line of defence: an error that escapes every panel boundary (the shell itself)
 * shows "Reload window" and "Send crash report …" instead of a blank window. The error and its
 * component frames go to the app log and, only when the user asks, into a crash report.
 */
import { Component, useState, type ErrorInfo, type ReactNode } from 'react';
import { useT } from '../i18n';
import { logUiError } from '../log/forward';
import { CrashReportDialog } from './CrashReportDialog';
import './texts';
import './crash.css';

interface Caught {
  message: string;
  stack: string;
  componentStack: string;
}

function Fallback({ caught, canReport }: { caught: Caught; canReport: boolean }) {
  const t = useT();
  const [report, setReport] = useState(false);
  return (
    <div className="app-crashed" role="alert">
      <p className="app-crashed-title">{t('crash.app.title')}</p>
      <p className="app-crashed-hint">{t('crash.app.hint')}</p>
      <div className="app-crashed-actions">
        {canReport && (
          <button type="button" onClick={() => setReport(true)}>
            {t('crash.send')}
          </button>
        )}
        <button type="button" className="primary" onClick={() => window.location.reload()}>
          {t('crash.app.reload')}
        </button>
      </div>
      {report && (
        <CrashReportDialog input={{ kind: 'ui', message: caught.message, stack: caught.stack, componentStack: caught.componentStack }} onClose={() => setReport(false)} />
      )}
    </div>
  );
}

/**
 * `canReport={false}` in windows whose command allowlist has no crash-report commands (Live
 * Studio, quick-lookup popup): they offer only "Reload window".
 */
export class AppErrorBoundary extends Component<{ children: ReactNode; canReport?: boolean }, { caught: Caught | null }> {
  state: { caught: Caught | null } = { caught: null };

  static getDerivedStateFromError(error: unknown): { caught: Caught } {
    const e = error instanceof Error ? error : new Error(String(error));
    return { caught: { message: e.message, stack: e.stack ?? '', componentStack: '' } };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    const componentStack = info.componentStack ?? '';
    this.setState((s) => (s.caught ? { caught: { ...s.caught, componentStack } } : s));
    logUiError('react', error, componentStack.split('\n').filter((l) => l.trim()).slice(0, 4).join('\n'));
  }

  render(): ReactNode {
    return this.state.caught ? <Fallback caught={this.state.caught} canReport={this.props.canReport ?? true} /> : this.props.children;
  }
}
