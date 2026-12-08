/**
 * "Copy as…" list shared by the reader's selection toolbar, the work reader's block menu and the
 * lexicon: copy with citation, Word footnote, LaTeX, biblatex, Markdown, the BibTeX entry, and
 * saving the `.bib` file. The quote is loaded only when an entry is chosen (guarded sources count
 * against the export limit only then).
 */
import type { ReactNode } from 'react';
import { COPY_FORMATS, type CopyFormat } from '../../core/cite/formats';
import { CITE_STYLE_NAMES } from '../../core/cite/styles';
import { useT } from '../i18n';
import { errorText } from '../userData';
import { copyQuotable, saveBib, type Quotable } from './copy';
import { useCiteSettings } from './settings';
import './texts';
import './cite.css';

export interface CopyMenuProps {
  load: () => Promise<Quotable>;
  onMessage: (text: string, error?: boolean) => void;
  /** Called after an entry was chosen (closes the surrounding popup). */
  onDone?: () => void;
  /** Extra entries below the formats (e.g. "Report an error…"). */
  children?: ReactNode;
}

/** Runs one copy with the default style and reports the result as a message. */
export function useCopyRunner(onMessage: CopyMenuProps['onMessage']) {
  const t = useT();
  return async (load: () => Promise<Quotable>, format: CopyFormat) => {
    try {
      const q = await load();
      const r = await copyQuotable(q, format);
      const msg = format === 'cited' ? t('cite.copied') : t('cite.copiedAs', { format: t(`cite.format.${format}`) });
      onMessage(r.truncated ? `${msg} ${t('cite.truncated')}` : msg);
    } catch (e) {
      onMessage(errorText(e, t), true);
    }
  };
}

export function CopyMenu({ load, onMessage, onDone, children }: CopyMenuProps) {
  const t = useT();
  const style = useCiteSettings((s) => s.style);
  const run = useCopyRunner(onMessage);
  const pick = (format: CopyFormat) => {
    onDone?.();
    void run(load, format);
  };
  const bib = async () => {
    onDone?.();
    try {
      const path = await saveBib(await load());
      if (path) onMessage(t('cite.saved', { path }));
    } catch (e) {
      onMessage(errorText(e, t), true);
    }
  };
  return (
    <div className="cite-menu" role="menu" aria-label={t('cite.copyAs')}>
      <div className="cite-menu-head">
        {t('cite.copyAs')} <span className="cite-menu-style">{CITE_STYLE_NAMES[style]}</span>
      </div>
      {COPY_FORMATS.map((f) => (
        <button key={f} type="button" role="menuitem" className="cite-menu-item" onClick={() => pick(f)}>
          {t(`cite.format.${f}`)}
        </button>
      ))}
      <button type="button" role="menuitem" className="cite-menu-item" onClick={() => void bib()}>
        {t('cite.saveBib')}
      </button>
      {children && <div className="cite-menu-sep" />}
      {children}
    </div>
  );
}
