/**
 * Output bar of a verse list or smart list (B5): copy as text in a chosen free edition with or
 * without headings, notes and verse text; send to a new sermon or Bible study; add to a book (the
 * book builder makes the PDF). Protected editions are not offered (`copyableEditions`).
 */
import { useEffect, useMemo, useState } from 'react';
import { ClipboardCopy, FileText, Mic } from 'lucide-react';
import { api, inTauri, type VersionInfo } from '../../ipc/api';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { errorText } from '../../app/userData';
import { copyableEditions, defaultEdition } from '../../app/copyverses/load';
import { AddToBookButton } from '../bookbuilder/AddToBook';
import { bookBlocksFromRows, DEFAULT_TEXT_OPTIONS, type Row, type TextOptions } from './model';
import { copyListText, sendToSermon, sendToStudy, TooLongError } from './output';

export function OutputBar({ title, rows }: { title: string; rows: readonly Row[] }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const defaultVersion = useSettings((s) => s.defaultVersion);
  const [versions, setVersions] = useState<VersionInfo[]>([]);
  const [code, setCode] = useState('');
  const [opts, setOpts] = useState<TextOptions>(DEFAULT_TEXT_OPTIONS);
  const [status, setStatus] = useState<{ text: string; error: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!inTauri()) return;
    api.listVersions().then(setVersions, () => setVersions([]));
  }, []);
  const editions = useMemo(() => copyableEditions(versions), [versions]);
  const edition = editions.find((e) => e.code === code) ?? editions.find((e) => e.code === defaultVersion) ?? defaultEdition(editions, uiLang) ?? null;
  const hasHeadings = rows.some((r) => r.kind === 'heading');

  const run = async (fn: () => Promise<string | null>) => {
    setBusy(true);
    setStatus(null);
    try {
      const text = await fn();
      if (text) setStatus({ text, error: false });
    } catch (e) {
      setStatus({ text: e instanceof TooLongError ? t('collections.out.tooLong', { n: e.chars }) : errorText(e, t), error: true });
    } finally {
      setBusy(false);
    }
  };

  const toggle = (k: keyof TextOptions) => setOpts((o) => ({ ...o, [k]: !o[k] }));

  return (
    <div className="collection-output" role="group" aria-label={t('collections.output')}>
      <div className="collection-output-row">
        <label className="col-small">
          {t('collections.out.edition')}{' '}
          <select value={edition?.code ?? ''} onChange={(e) => setCode(e.target.value)} aria-label={t('collections.out.edition')} disabled={!opts.text}>
            {editions.length === 0 && <option value="">{t('collections.out.noText')}</option>}
            {editions.map((e) => (
              <option key={e.code} value={e.code}>
                {e.title}
              </option>
            ))}
          </select>
        </label>
        <label className="col-small">
          <input type="checkbox" checked={opts.text} onChange={() => toggle('text')} /> {t('collections.out.text')}
        </label>
        {hasHeadings && (
          <label className="col-small">
            <input type="checkbox" checked={opts.headings} onChange={() => toggle('headings')} /> {t('collections.out.headings')}
          </label>
        )}
        <label className="col-small">
          <input type="checkbox" checked={opts.notes} onChange={() => toggle('notes')} /> {t('collections.out.notes')}
        </label>
      </div>
      <div className="collection-output-row">
        <button
          type="button"
          className="col-button collection-copy"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              const out = await copyListText(title, rows, opts.text ? edition : null, opts, uiLang);
              return t('collections.out.copied', { n: out.plain.length });
            })
          }
        >
          <ClipboardCopy size={14} /> {t('collections.out.copy')}
        </button>
        <button
          type="button"
          className="col-button collection-to-sermon"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await sendToSermon(title, rows, edition?.code ?? defaultVersion, uiLang);
              return null;
            })
          }
        >
          <Mic size={14} /> {t('collections.out.sermon')}
        </button>
        <button
          type="button"
          className="col-button collection-to-study"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              const id = await sendToStudy(title, rows, edition?.code ?? defaultVersion, uiLang);
              return id === null ? Promise.reject(new Error(t('collections.out.noPassage'))) : null;
            })
          }
        >
          <FileText size={14} /> {t('collections.out.study')}
        </button>
        <AddToBookButton className="col-icon" blocks={() => bookBlocksFromRows(title, rows, edition?.code ?? defaultVersion, opts.notes)} />
      </div>
      {status && <p className={`col-small ${status.error ? 'error' : 'muted'} collection-output-status`}>{status.text}</p>}
      <p className="muted col-small">{t('collections.out.local')}</p>
    </div>
  );
}
