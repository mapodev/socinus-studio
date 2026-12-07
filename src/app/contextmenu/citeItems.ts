/**
 * "Copy as …" submenu of the citations pack for any quotable source (verses, work blocks, lexicon
 * entries). The quote is loaded only when an entry is chosen, so guarded sources count against the
 * export limit only then (same rule as `CopyMenu`).
 */
import { COPY_FORMATS, type CopyFormat } from '../../core/cite/formats';
import { copyQuotable, saveBib, type Quotable } from '../cite/copy';
import '../cite/texts';
import { translate } from '../i18n';
import { useSettings } from '../store';
import type { DynamicChild } from './types';

const tr = (key: string, vars?: Record<string, string | number>) => translate(useSettings.getState().uiLang, key, vars);

/** Copies a quotable in a format; resolves to the confirmation text. */
export async function copyAs(load: () => Promise<Quotable>, format: CopyFormat): Promise<string> {
  const r = await copyQuotable(await load(), format);
  const msg = format === 'cited' ? tr('cite.copied') : tr('cite.copiedAs', { format: tr(`cite.format.${format}`) });
  return r.truncated ? `${msg} ${tr('cite.truncated')}` : msg;
}

export function citeChildren(load: () => Promise<Quotable>, message?: (text: string, error?: boolean) => void): DynamicChild[] {
  return [
    ...COPY_FORMATS.map((f) => ({ label: tr(`cite.format.${f}`), run: async () => message?.(await copyAs(load, f)) })),
    'separator' as const,
    {
      label: tr('cite.saveBib'),
      run: async () => {
        const path = await saveBib(await load());
        if (path) message?.(tr('cite.saved', { path }));
      },
    },
  ];
}
