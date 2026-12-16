/**
 * Bars of the reader panel below its header: the parallel editions (chips), the text-witness
 * legend (N11) and the toast with its Undo button.
 */
import { X } from 'lucide-react';
import type { VersionInfo } from '../../ipc/api';
import { versionLabel } from '../../ipc/modules';
import { useT } from '../../app/i18n';
import type { LinkGroup } from '../../app/store';
import { openPanel } from '../../app/workspaceApi';
import { VersionOptions } from '../../app/VersionOptions';
import { WitnessLegend } from '../textcrit/shared';
import type { WitnessKind } from '../textcrit/model';
import { MAX_PARALLEL } from './readerModel';

type SetParams = (patch: Record<string, unknown>) => void;

/** Parallel mode: the editions shown, each removable, and the select that adds one. */
export function ParallelChips({ versions, parallelVersions, setParams }: { versions: VersionInfo[]; parallelVersions: string[]; setParams: SetParams }) {
  const t = useT();
  return (
    <div className="rd-chips">
      {parallelVersions.map((code) => (
        <span key={code} className="rd-chip" title={versions.find((v) => v.code === code)?.title}>
          {code}
          {parallelVersions.length > 1 && (
            <button type="button" aria-label={t('reader.removeVersion')} onClick={() => setParams({ parallel: parallelVersions.filter((c) => c !== code) })}>
              <X size={12} />
            </button>
          )}
        </span>
      ))}
      {parallelVersions.length < MAX_PARALLEL && (
        // The native select sits invisibly over the label: its own width (longest option) and
        // arrow would stretch the row.
        <span className="rd-add">
          {t('reader.addVersion')}
          <select
            value=""
            aria-label={t('reader.addVersion')}
            onChange={(e) => e.target.value && setParams({ parallel: [...parallelVersions, e.target.value] })}
          >
            <option value="">{t('reader.addVersion')}</option>
            <VersionOptions
              versions={versions.filter((v) => !parallelVersions.includes(v.code))}
              label={(v) => `${versionLabel(v)} · ${v.title}${v.module ? ` · ${t('modules.badge')}` : ''}`}
            />
          </select>
        </span>
      )}
    </div>
  );
}

/** Text-witness marks (N11): which marks are shown, the legend and the way to the witnesses panel. */
export function WitnessBar({ witnessKind, group, book, setParams }: { witnessKind: WitnessKind | null; group: LinkGroup | null; book: number; setParams: SetParams }) {
  const t = useT();
  return (
    <div className="rd-wit-legend">
      <label>
        {t('tc.readerShow')}{' '}
        <select value={witnessKind ?? 'all'} onChange={(e) => setParams({ witness: e.target.value })}>
          {(['all', 'tr', 'na', 'diff'] as const).map((k) => (
            <option key={k} value={k}>
              {t(`tc.kind.${k}`)}
            </option>
          ))}
        </select>
      </label>
      <WitnessLegend minor={false} />
      <button type="button" onClick={() => openPanel('witnesses', { group, book }, { reuse: true })}>
        {t('tc.openPanel')}
      </button>
      <span title={t('tc.readerHint')}>ⓘ</span>
    </div>
  );
}

export interface Toast {
  text: string;
  error?: boolean;
  undo?: () => void;
}

/** A short message of the reader; removals offer Undo (B07). */
export function ReaderToast({ toast }: { toast: Toast }) {
  const t = useT();
  return (
    <div className={`rd-toast${toast.error ? ' error' : ''}`} role="status">
      <span>{toast.text}</span>
      {toast.undo && (
        <button type="button" onClick={toast.undo}>
          {t('mark.undo')}
        </button>
      )}
    </div>
  );
}
