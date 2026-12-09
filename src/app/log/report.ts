/**
 * "Copy the log" and "Report a problem on GitHub" (V031-PLAN P1/P2): Rust builds the Markdown
 * diagnostics block (version, OS, architecture, UI language, install kind, editions, log lines),
 * redacts it and puts it on the clipboard; for a report it then opens the GitHub bug form.
 */
import { api, inTauri } from '../../ipc/api';
import { logApi, type ReportContext } from '../../ipc/log';
import { modulesApi } from '../../ipc/modules';
import { translate } from '../i18n';
import { useSettings } from '../store';
import { useUi } from '../ui';
import { openPanel } from '../workspaceApi';
import '../../panels/log/texts';

const tr = (key: string, vars?: Record<string, string | number>) => translate(useSettings.getState().uiLang, key, vars);

export async function reportContext(): Promise<ReportContext> {
  const [versions, installed] = await Promise.all([api.listVersions().catch(() => []), modulesApi.list().catch(() => null)]);
  const bibles = versions.filter((v) => v.module).length;
  // Every imported module (dictionaries, commentaries and books too, not only Bibles).
  return { lang: useSettings.getState().uiLang, editions: versions.length - bibles, modules: installed?.length ?? bibles };
}

/** Copies the diagnostics block with all entries or the selected ones. */
export async function copyLog(seqs?: number[]): Promise<void> {
  if (!inTauri()) return;
  try {
    const n = await logApi.copy(await reportContext(), seqs);
    useUi.getState().showNotice({ text: tr('log.copied', { n }) });
  } catch {
    useUi.getState().showNotice({ text: tr('log.copyFailed'), error: true });
  }
}

/** Copies the diagnostics block and opens the GitHub bug form. */
export async function reportProblem(): Promise<void> {
  if (!inTauri()) return;
  try {
    await logApi.reportIssue(await reportContext());
    useUi.getState().showNotice({ text: tr('log.reportCopied') });
  } catch {
    useUi.getState().showNotice({ text: tr('log.reportFailed'), error: true });
  }
}

export function showLog(): void {
  useUi.getState().closeSettings();
  openPanel('log', {}, { reuse: true });
}
