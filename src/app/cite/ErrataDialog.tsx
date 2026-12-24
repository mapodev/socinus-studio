/**
 * Errata report (N35) for one paragraph of a work: the reader names the wrong words, Studio shows
 * at most 200 characters of context around them (granted by the guard in Rust), the reader adds a
 * proposed fix and a comment and sends the report by e-mail or saves it as a file.
 */
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Mail, Save, Search, X } from 'lucide-react';
import { version as APP_VERSION } from '../../../package.json';
import { citeApi, type ErrataContext } from '../../ipc/api';
import {
  ERRATA_COMMENT_MAX,
  ERRATA_FIX_MAX,
  ERRATA_QUOTED_MAX,
  errataFileName,
  errataJson,
  errataMailto,
  errataReport,
  errataText,
  type ErrataReport,
} from '../../core/cite/errata';
import { citeLangOf } from '../../core/cite/styles';
import { useT } from '../i18n';
import { useSettings } from '../store';
import { errorText } from '../userData';
import { useCiteSettings } from './settings';
import './texts';
import './cite.css';

export interface ErrataTarget {
  workId: number;
  blockId: number;
}

interface Props extends ErrataTarget {
  onClose: () => void;
  onMessage: (text: string, error?: boolean) => void;
}

export function ErrataDialog({ workId, blockId, onClose, onMessage }: Props) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const address = useCiteSettings((s) => s.errataAddress);
  const [needle, setNeedle] = useState('');
  const [searched, setSearched] = useState<string | null>(null);
  const [ctx, setCtx] = useState<ErrataContext | null>(null);
  const [fix, setFix] = useState('');
  const [comment, setComment] = useState('');
  const [error, setError] = useState<string | null>(null);
  const first = useRef<HTMLInputElement>(null);

  const load = (words: string | null) => {
    setError(null);
    citeApi
      .errataContext(workId, blockId, words)
      .then((c) => {
        setCtx(c);
        setSearched(words);
      })
      .catch((e: unknown) => setError(errorText(e, t)));
  };

  const openParagraph = useEffectEvent(() => {
    load(null);
    first.current?.focus();
  });
  // Only when the paragraph changes.
  useEffect(() => openParagraph(), [workId, blockId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const report = (): ErrataReport | null =>
    ctx &&
    errataReport({
      anchor: ctx,
      context: ctx.context,
      cutBefore: ctx.cutBefore,
      cutAfter: ctx.cutAfter,
      start: ctx.start,
      end: ctx.end,
      quoted: needle,
      fix,
      comment,
      appVersion: APP_VERSION,
      createdAt: new Date().toISOString(),
    });

  const lang = citeLangOf(uiLang);
  const mail = async () => {
    const r = report();
    if (!r) return;
    try {
      await citeApi.openMail(errataMailto(address, r, lang));
      onMessage(t('errata.mailOpened'));
      onClose();
    } catch (e) {
      setError(errorText(e, t));
    }
  };
  const save = async (kind: 'json' | 'txt') => {
    const r = report();
    if (!r) return;
    try {
      const path = await citeApi.saveFile(kind, errataFileName(r), kind === 'json' ? errataJson(r) : errataText(r, lang));
      if (path) {
        onMessage(t('cite.saved', { path }));
        onClose();
      }
    } catch (e) {
      setError(errorText(e, t));
    }
  };

  const notFound = searched !== null && searched.trim() !== '' && ctx?.start == null;
  const hs = ctx?.contextStart ?? null;
  const he = ctx?.contextEnd ?? null;
  const chars = ctx ? [...ctx.context] : [];

  // In `document.body`: a dock panel is the containing block of fixed elements and cuts them.
  return createPortal(
    // a11y-ignore: backdrop click closes; Esc does the same by keyboard
    <div className="errata-backdrop" onMouseDown={onClose}>
      <div className="errata-dialog" role="dialog" aria-modal="true" aria-label={t('errata.title')} onMouseDown={(e) => e.stopPropagation()}>
        <header className="errata-head">
          <h2>{t('errata.title')}</h2>
          <button type="button" className="icon-btn" aria-label={t('errata.cancel')} onClick={onClose}>
            <X size={16} />
          </button>
        </header>
        <p className="errata-intro">{t('errata.intro')}</p>
        {ctx && (
          <dl className="errata-meta">
            <dt>{t('errata.work')}</dt>
            <dd>
              {ctx.work.author ? `${ctx.work.author}, ` : ''}
              <i>{ctx.work.title}</i>
              {ctx.section.title ? ` – ${ctx.section.title}` : ''} · #{ctx.blockId}
            </dd>
            <dt>{t('errata.revision')}</dt>
            <dd className="errata-rev">{ctx.work.sourceCommit?.slice(0, 12) ?? '–'}</dd>
          </dl>
        )}
        <label className="errata-field">
          <span>{t('errata.quoted')}</span>
          <div className="errata-find">
            <input
              ref={first}
              value={needle}
              maxLength={ERRATA_QUOTED_MAX}
              onChange={(e) => setNeedle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  load(needle.trim() === '' ? null : needle);
                }
              }}
            />
            <button type="button" className="errata-btn" aria-label={t('errata.find')} onClick={() => load(needle.trim() === '' ? null : needle)} title={t('errata.find')}>
              <Search size={14} /> {t('errata.find')}
            </button>
          </div>
          <small>{notFound ? t('errata.notFound') : t('errata.quotedHint')}</small>
        </label>
        <div className="errata-field">
          <span>{t('errata.context')}</span>
          <blockquote className="errata-context" lang={ctx?.work.lang}>
            {ctx?.cutBefore && '…'}
            {hs !== null && he !== null ? (
              <>
                {chars.slice(0, hs).join('')}
                <mark>{chars.slice(hs, he).join('')}</mark>
                {chars.slice(he).join('')}
              </>
            ) : (
              ctx?.context
            )}
            {ctx?.cutAfter && '…'}
          </blockquote>
        </div>
        <label className="errata-field">
          <span>{t('errata.fix')}</span>
          <textarea rows={2} value={fix} maxLength={ERRATA_FIX_MAX} onChange={(e) => setFix(e.target.value)} />
        </label>
        <label className="errata-field">
          <span>{t('errata.comment')}</span>
          <textarea rows={3} value={comment} maxLength={ERRATA_COMMENT_MAX} onChange={(e) => setComment(e.target.value)} />
        </label>
        {error && <p className="errata-error">{error}</p>}
        <footer className="errata-actions">
          <span className="errata-to">{t('errata.to', { address })}</span>
          <button type="button" className="errata-btn" disabled={!ctx} onClick={() => void save('txt')}>
            <Save size={14} /> {t('errata.saveTxt')}
          </button>
          <button type="button" className="errata-btn" disabled={!ctx} onClick={() => void save('json')}>
            <Save size={14} /> {t('errata.saveJson')}
          </button>
          <button type="button" className="errata-btn primary" disabled={!ctx} onClick={() => void mail()}>
            <Mail size={14} /> {t('errata.mail')}
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
