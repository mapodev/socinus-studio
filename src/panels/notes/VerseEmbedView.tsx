/**
 * Node view of an embedded passage. Free text comes from the node (`text`); protected text is
 * resolved for display only (read throttle in Rust) and never written back into the document.
 */
import { useEffect, useState } from 'react';
import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { userApi, type Anchor, type ResolvedQuote } from '../../ipc/api';
import { useSettings } from '../../app/store';
import { useT } from '../../app/i18n';
import { anchorLabel, errorText } from '../../app/userData';
import { DossierBadges } from '../dossier/DocCheck';

export function VerseEmbedView({ node, selected }: ReactNodeViewProps) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const defaultVersion = useSettings((s) => s.defaultVersion);
  const anchor = node.attrs.anchor as Anchor | null;
  const storedText = node.attrs.text as string | null;
  const [quote, setQuote] = useState<ResolvedQuote | null>(null);
  const [error, setError] = useState<string | null>(null);

  const anchorKey = JSON.stringify(anchor);
  useEffect(() => {
    if (!anchor || storedText) return;
    let alive = true;
    userApi
      .resolveQuotes([anchor], defaultVersion)
      .then(([q]) => {
        if (!alive || !q) return;
        setQuote(q);
        setError(q.error);
      })
      .catch((e: unknown) => alive && setError(errorText(e, t)));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `anchorKey` stands for `anchor` (a new object each render)
  }, [anchorKey, storedText, defaultVersion, t]);

  if (!anchor) return <NodeViewWrapper className="verse-embed broken" />;
  const isProtected = quote?.protected ?? anchor.type === 'work';
  const parts = quote?.parts ?? [];
  const multi = parts.length > 1;

  return (
    <NodeViewWrapper className={`verse-embed${selected ? ' selected' : ''}${isProtected ? ' protected' : ''}`} data-drag-handle>
      <div className="verse-embed-ref">
        <span>{anchorLabel(anchor, uiLang)}</span>
        {anchor.type === 'bible' && <DossierBadges range={anchor} />}
        {quote && <span className="verse-embed-source">{quote.source}</span>}
      </div>
      <div className="verse-embed-text" contentEditable={false}>
        {storedText ??
          (error ? (
            <span className="error">{error}</span>
          ) : quote ? (
            parts.map((p, i) => (
              <span key={p.canonId ?? i}>
                {multi && p.canonId != null && <sup className="verse-embed-num">{p.canonId % 1000}</sup>}
                {p.text}{' '}
              </span>
            ))
          ) : (
            <span className="muted">{t('notes.loading')}</span>
          ))}
      </div>
      {isProtected && <div className="verse-embed-hint">{t('notes.embedProtected')}</div>}
    </NodeViewWrapper>
  );
}
